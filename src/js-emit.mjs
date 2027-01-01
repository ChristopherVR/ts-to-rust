// Lower a JavaScript package's modules to typed TypeScript modules that the rest of the
// compiler checks and compiles like any other source. The original text of every function
// body is kept; the lowering only
//   - turns `require()` bindings and `exports` into ESM imports and exports,
//   - turns constructor functions and their prototypes into class declarations,
//   - adds the inferred type of every parameter, result, local and property,
//   - turns `var` into block-scoped `let`/`const` where that cannot change behavior.
// Each output position maps back to its JavaScript source for diagnostics.
import { dirname, relative } from 'node:path';
import ts from 'typescript';
import { JsError, jsFail, ownersOf, shuffledBinding, shuffledParameters, shuffledPrologue, splitVarDeclaration, strip, SymbolMap, varProblem, hoistedVarSymbols } from './js-model.mjs';
import { arrayPrototypeCall, isObjectCreate, isObjectCreateNull } from './infer.mjs';
import { JsFunction } from './js-eval.mjs';
import { NamesWith } from './js-liveness.mjs';

// The mark of a field that only some objects of its class have (its initializer is not JavaScript's).
export const SET_LATER = '/*set later*/';

const K = ts.SyntaxKind;
const isFunctionNode = node => ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);

export function virtualPath(file) {
  return file.replace(/\.c?js$/u, '') + '.ts';
}

function specifierFrom(fromFile, toFile) {
  // A JSON module's typed module is `data.json.ts`, and an `.mjs` module's `lib.mjs.ts`.
  let path = relative(dirname(fromFile), toFile).replaceAll('\\', '/').replace(/\.c?js$/u, '.js').replace(/\.(json|mjs)$/u, '.$1.js');
  if (!path.startsWith('.')) path = './' + path;
  return path;
}

// How many times the code names each identifier.
function identifiersOf(text) {
  const counts = new Map();
  (function visit(node) {
    if (ts.isIdentifier(node)) counts.set(node.text, (counts.get(node.text) ?? 0) + 1);
    ts.forEachChild(node, visit);
  })(ts.createSourceFile('module.ts', text, ts.ScriptTarget.ES2022, false));
  return counts;
}

class Output {
  constructor(source) {
    this.source = source;
    this.text = '';
    this.map = [];
  }
  append(other) {
    for (const chunk of other.map) this.map.push({ ...chunk, at: chunk.at + this.text.length });
    this.text += other.text;
  }
  add(text, origin) {
    if (!text) return;
    this.map.push({ at: this.text.length, origin: origin ?? this.map.at(-1)?.origin ?? 0, mapped: origin !== undefined });
    this.text += text;
  }
  // Put `text` in place of the text at [start, start + length), which one `add` wrote.
  replace(start, length, text) {
    this.text = this.text.slice(0, start) + text + this.text.slice(start + length);
    for (const chunk of this.map) if (chunk.at > start) chunk.at += text.length - length;
  }
  // Original text in [start, end) with the edits inside it applied.
  slice(start, end, edits) {
    const inside = edits.filter(edit => edit.pos >= start && edit.end <= end).sort((a, b) => a.pos - b.pos || a.end - b.end);
    let cursor = start;
    for (const edit of inside) {
      if (edit.pos < cursor) continue;
      this.add(this.source.text.slice(cursor, edit.pos), cursor);
      this.add(edit.text, edit.pos);
      cursor = edit.end;
    }
    this.add(this.source.text.slice(cursor, end), cursor);
  }
}

// `rootNames`: the exports the program imports (undefined: every export). `memberNames`: the
// identifiers the program uses; class members are then tree-shaken by name (undefined: keep
// every member of a reachable class).
export function emitPackage(model, types, rootNames, { errors, memberNames, readNames, extraClasses = [] } = {}) {
  const { checker } = model;
  const referencesTo = new Map();
  for (const module of model.modules.values()) {
    (function visit(node) {
      if (ts.isIdentifier(node)) {
        const decl = model.valueAt(node)?.valueDeclaration;
        if (decl && ts.isFunctionDeclaration(decl) && decl.name !== node) {
          if (!referencesTo.has(decl)) referencesTo.set(decl, []);
          referencesTo.get(decl).push(node);
        }
      }
      ts.forEachChild(node, visit);
    })(module.source);
  }
  const splitCache = new Map();

  // ---- Regular expressions built at run time ----
  // `new RegExp(source, flags)` and calls of package functions returning a regular expression
  // (`g.reg('^', g.QName_group, g.S_OPT, '$')`) whose operands are known at compile time are
  // evaluated then (src/js-eval.mjs, on the load-time heap) and lower as regular expression
  // literals: both create a fresh object on every evaluation. The evaluation may read module
  // bindings and properties that no run-time code writes, may not change any load-time object,
  // and reads a regular expression only through its immutable `source` and flags. A local it
  // reads must be assigned once, by a declaration whose initializer folds the same way; a
  // parameter of a nested function must receive only arguments that fold, from calls in the
  // package: the expression then folds once per argument and selects the result by the
  // argument's `source` and `flags`.
  let runtimeWrites;
  function writtenAtRunTime() {
    if (runtimeWrites) return runtimeWrites;
    runtimeWrites = { names: new Set(), keys: new Set(), symbols: new Set() };
    for (const module of model.modules.values()) {
      (function visit(node, inside) {
        let target;
        if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) target = strip(node.left);
        if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
            && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target = strip(node.operand);
        if (ts.isDeleteExpression(node)) target = strip(node.expression);
        if (target && ts.isIdentifier(target)) {
          runtimeWrites.symbols.add(checker.getSymbolAtLocation(target));
          if (inside) runtimeWrites.names.add(target.text);
        }
        if (inside && target && ts.isPropertyAccessExpression(target)) runtimeWrites.keys.add(target.name.text);
        if (inside && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && /^define(Property|Properties)$|^assign$/u.test(node.expression.name.text)) runtimeWrites.keys.add('*');
        ts.forEachChild(node, child => visit(child, inside || isFunctionNode(child)));
      })(module.source, false);
    }
    return runtimeWrites;
  }
  const IMMUTABLE_REGEXP = new Set(['source', 'flags', 'global', 'ignoreCase', 'multiline', 'sticky', 'unicode', 'unicodeSets', 'dotAll', 'hasIndices']);
  function regexBuilder(node) {
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const callee = strip(node.expression);
      if (ts.isIdentifier(callee) && callee.text === 'RegExp' && !checker.getSymbolAtLocation(callee)?.declarations?.some(decl => !decl.getSourceFile().isDeclarationFile)) return true;
      if (ts.isCallExpression(node) && (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee))) {
        const decl = model.valueAt(callee)?.valueDeclaration;
        // A package function: when the call folds to a fresh regular expression.
        if (decl && ts.isFunctionDeclaration(decl) && model.functions.has(model.resolve(checker.getSymbolAtLocation(decl.name)))) return true;
      }
    }
    return false;
  }
  const folds = new Map();
  // { text } (the literal, or a selection over a parameter), or { error }.
  function foldRegex(node) {
    if (!foldsReady) settleFolds();
    return folds.get(node) ?? { error: 'not a fold' };
  }
  let foldsReady = false, exportFilesCache;
  function exportFiles() {
    if (!exportFilesCache) {
      exportFilesCache = new Map();
      for (const file of model.modules.keys()) {
        const value = model.exportsOf(file);
        if (value !== null && typeof value === 'object' && !exportFilesCache.has(value)) exportFilesCache.set(value, file);
      }
    }
    return exportFilesCache;
  }
  // The exports object of a module is stable when run-time code (outside the folds) only reads
  // its properties, and calls through it only functions that do not use `this`: nothing can
  // change it then. Each fold that read one unstable is undone, which can make more unstable.
  function settleFolds() {
    foldsReady = true;
    for (const module of model.modules.values()) {
      (function visit(node) {
        // Load-time code was evaluated already.
        if (regexBuilder(node) && ts.findAncestor(node.parent, isFunctionNode)) folds.set(node, computeFold(node));
        ts.forEachChild(node, visit);
      })(module.source);
    }
    const unstable = new Set();
    for (;;) {
      const live = [...folds].filter(([, fold]) => !fold.error);
      const folded = new Set(live.map(([node]) => node));
      const found = unstableExports(folded);
      const added = [...found].filter(file => !unstable.has(file));
      if (!added.length) break;
      for (const file of added) unstable.add(file);
      for (const [node, fold] of live) {
        if ([...fold.dependsOn].some(file => unstable.has(file))) folds.set(node, { error: 'a module it reads may change at run time' });
      }
    }
  }
  function usesThis(fn) {
    let found = false;
    (function visit(node) {
      if (node.kind === K.ThisKeyword) found = true;
      if (!found && (!isFunctionNode(node) || node === fn || ts.isArrowFunction(node))) ts.forEachChild(node, visit);
    })(fn);
    return found;
  }
  function unstableExports(folded, runtime) {
    const unstable = new Set();
    for (const module of model.modules.values()) {
      (function visit(node, inside) {
        if (folded.has(node)) return;
        if (inside && ts.isIdentifier(node) && (!runtime || runtime.has(node))) {
          const symbol = checker.getSymbolAtLocation(node);
          const namespace = symbol && module.namespaces.get(symbol);
          if (namespace && namespace.declaration.name !== node) {
            const access = node.parent;
            let ok = ts.isPropertyAccessExpression(access) && access.expression === node && !isWriteTarget(access)
              && !ts.isDeleteExpression(access.parent);
            if (ok && ts.isCallExpression(access.parent) && access.parent.expression === access) {
              const value = runtime && namespace.target && model.exportsOf(namespace.target)?.props?.get(access.name.text)?.value;
              const decl = value instanceof JsFunction ? value.node : model.valueAt(access)?.valueDeclaration;
              ok = Boolean(decl) && isFunctionNode(decl) && !usesThis(decl);
            }
            if (!ok) unstable.add(namespace.target);
          }
          if ((node.text === 'exports' || node.text === 'module') && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
              && !symbol?.declarations?.some(decl => ts.isVariableDeclaration(decl) || ts.isParameter(decl) || ts.isFunctionDeclaration(decl))) unstable.add(module.file);
        }
        ts.forEachChild(node, child => visit(child, inside || isFunctionNode(child)));
      })(module.source, false);
    }
    return unstable;
  }
  // The values an expression can have at compile time: [{ value, when }] where `when` names the
  // parameter value it holds for ({ parameter, value }), or { error }.
  function foldValues(node, depth = 0) {
    if (depth > 8) return { error: 'too deep' };
    const free = [];
    (function visit(child) {
      if (ts.isIdentifier(child) && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child)) {
        const symbol = checker.getSymbolAtLocation(child);
        const decl = symbol?.valueDeclaration;
        if (decl && ts.findAncestor(decl.parent, isFunctionNode)) {
          if (!free.some(item => item.symbol === symbol)) free.push({ symbol, decl, name: child.text, uses: [] });
          free.find(item => item.symbol === symbol).uses.push(child);
        }
      }
      if (isFunctionNode(child)) return;
      ts.forEachChild(child, visit);
    })(node);
    // Each local: its possible values.
    const options = [];
    const dependsOn = new Set();
    // A read the declaration runs before: later in its block, in the same function.
    const after = (decl, use) => {
      const statement = ts.isVariableDeclarationList(decl.parent) && ts.isVariableStatement(decl.parent.parent) ? decl.parent.parent : undefined;
      return Boolean(statement) && use.pos >= statement.end && use.end <= statement.parent.end
        && ts.findAncestor(use.parent, isFunctionNode) === ts.findAncestor(decl.parent, isFunctionNode);
    };
    for (const { symbol, decl, name, uses } of free) {
      if (ts.isVariableDeclaration(decl) && decl.initializer && symbol.declarations.length === 1
          && !writtenAtRunTime().symbols.has(symbol) && uses.every(use => after(decl, use))) {
        const inner = foldValues(decl.initializer, depth + 1);
        if (inner.error) return inner;
        for (const file of inner.dependsOn) dependsOn.add(file);
        if (inner.length !== 1) return { error: `${name} has several values` };
        options.push({ name, values: [{ value: inner[0].value }] });
      } else if (ts.isParameter(decl) && ts.isIdentifier(decl.name) && !writtenAtRunTime().symbols.has(symbol)
          && !ts.isSourceFile(decl.parent.parent)) {
        const sources = types.argumentsOf(decl);
        if (!sources) return { error: `parameter ${name} takes values from outside the package's calls` };
        const values = [];
        for (const source of sources) {
          if (source === 'missing') {
            values.push({ value: undefined });
            continue;
          }
          const inner = foldValues(source, depth + 1);
          if (inner.error) return inner;
          for (const file of inner.dependsOn) dependsOn.add(file);
          for (const item of inner) if (!values.some(other => other.value === item.value)) values.push({ value: item.value });
        }
        options.push({ name, values, parameter: decl });
      } else return { error: `${name} is not a constant` };
    }
    if (options.filter(option => option.values.length > 1).length > 1) return { error: 'more than one varying parameter' };
    const varying = options.find(option => option.values.length > 1);
    const results = [];
    results.dependsOn = dependsOn;
    for (const choice of varying ? varying.values : [undefined]) {
      const bindings = new Map(options.map(option => [option.name, option === varying ? choice.value : option.values[0].value]));
      const result = model.fold(node, bindings);
      if (result.error) return { error: result.error };
      const writes = writtenAtRunTime();
      for (const name of result.names) if (writes.names.has(name)) return { error: `${name} changes at run time` };
      for (const { object, key } of result.reads) {
        if (model.isBuiltin(object)) continue;
        if (object instanceof RegExp) {
          if (!IMMUTABLE_REGEXP.has(key)) return { error: `a regular expression's ${key} may change at run time` };
          continue;
        }
        const exported = exportFiles().get(object);
        if (exported) {
          dependsOn.add(exported);
          continue;
        }
        // A function object: only a write of that name could change it.
        if (object instanceof JsFunction && !writes.keys.has(key) && !writes.keys.has('*')) continue;
        return { error: `property ${key} may change at run time` };
      }
      results.push({ value: result.value, fresh: result.fresh, when: varying && { parameter: varying.parameter, name: varying.name, value: choice.value } });
    }
    return results;
  }
  // The local a value is stored into whose `false` is `null`.
  function falseIsNullSink(node) {
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const parent = node.parent;
    let decl;
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) decl = parent;
    else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.right === node && ts.isIdentifier(strip(parent.left))) {
      decl = checker.getSymbolAtLocation(strip(parent.left))?.valueDeclaration;
    }
    return Boolean(decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && types.falseIsNull(decl, env.s));
  }
  const regexText = value => `/${value.source}/${value.flags}`;
  function computeFold(node) {
    const results = foldValues(node);
    if (results.error) return results;
    if (!results.every(({ value }) => value instanceof RegExp && value.lastIndex === 0)) return { error: 'not a regular expression' };
    if (!results.every(({ fresh }) => fresh)) return { error: 'the value exists at load time' };
    if (results.length === 1) return { text: regexText(results[0].value), dependsOn: results.dependsOn };
    // Selected by the parameter's source and flags (all the evaluation read of it).
    const { name, parameter } = results[0].when;
    const arms = [];
    for (const { value, when } of results) {
      if (!(when.value instanceof RegExp)) return { error: `parameter ${name} holds a value other than a regular expression` };
      const key = regexText(when.value);
      const existing = arms.find(arm => arm.key === key);
      if (existing && existing.text !== regexText(value)) return { error: `the result depends on more than ${name}'s source and flags` };
      if (!existing) arms.push({ key, source: when.value.source, flags: when.value.flags, text: regexText(value) });
    }
    return { select: { parameter, name, arms }, dependsOn: results.dependsOn };
  }
  // The text of a fold: a literal, or a selection over the parameter's value (its key when the
  // parameter is keyed, see keyedParameters; otherwise its source and flags).
  function foldText(fold) {
    if (!fold.select) return fold.text;
    const { parameter, name, arms } = fold.select;
    const keyed = keyedParameters().has(parameter);
    const test = arm => keyed ? `${name} === ${JSON.stringify(arm.key)}`
      : `${name}.source === ${JSON.stringify(arm.source)} && ${name}.flags === ${JSON.stringify(arm.flags)}`;
    return '(' + arms.slice(0, -1).map(arm => `${test(arm)} ? ${arm.text} : `).join('') + arms.at(-1).text + ')';
  }
  // A parameter whose every argument is a regular expression constant (`p.getMatch(g.Comment)`)
  // and that its function reads only inside folds selecting by it is lowered as a key: the
  // constant's `/source/flags` text, which each call passes instead. Nothing else can observe
  // the object (the folds read only its immutable source and flags), and the argument
  // expressions fold, so leaving them out has no effect. The regular expressions stay compiled
  // at compile time. Other parameters holding regular expressions stay `RegExp` values.
  let keyedCache;
  function keyedParameters() {
    if (keyedCache) return keyedCache;
    keyedCache = new Map();
    if (!foldsReady) settleFolds();
    const foldsOf = new Map();
    for (const [node, fold] of folds) {
      if (fold.error || !fold.select) continue;
      if (!foldsOf.has(fold.select.parameter)) foldsOf.set(fold.select.parameter, []);
      foldsOf.get(fold.select.parameter).push(node);
    }
    for (const [parameter, nodes] of foldsOf) {
      if (!parameter || !ts.isParameter(parameter) || !ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken) continue;
      const symbol = checker.getSymbolAtLocation(parameter.name);
      let inside = true;
      (function visit(node) {
        if (!inside) return;
        if (ts.isIdentifier(node) && node !== parameter.name && checker.getSymbolAtLocation(node) === symbol
            && !nodes.some(fold => fold.pos <= node.pos && node.end <= fold.end)) inside = false;
        ts.forEachChild(node, visit);
      })(parameter.parent);
      const sources = inside && types.argumentsOf(parameter);
      if (!sources || sources.includes('missing')) continue;
      const keys = new Map();
      for (const source of sources) {
        const values = foldValues(source);
        if (values.error || values.length !== 1 || !(values[0].value instanceof RegExp)) break;
        if (types.argumentTargets(source).some(other => other !== parameter)) break;
        keys.set(source, regexText(values[0].value));
      }
      if (keys.size !== sources.length) continue;
      keyedCache.set(parameter, keys);
      types.keyParameter(parameter);
    }
    return keyedCache;
  }
  const keyedArgument = node => {
    for (const keys of keyedParameters().values()) if (keys.has(node)) return keys.get(node);
    return undefined;
  };
  const exportNodes = new Set([...model.modules.values()].flatMap(module => [...module.exports.values()].map(exported => exported.node)));
  const entry = model.modules.get(model.pkg.entry);

  // ---- Reachability from the names the program imports ----
  // A class member is kept when its name occurs in the program or in reachable package code
  // (a conservative, name-based closure: a call through any handle may dispatch to it).
  // Compiled code never converts objects to primitives implicitly, so `toString` is no exception.
  const reachable = new Set();
  const arrayAliases = new SymbolMap();
  const tables = new Set();
  const tableHandlers = new Set();
  const foldedTables = new Set([...model.tables.keys(), ...model.constructorTables.keys()]);
  const unstableTables = foldedTables.size ? unstableExports(foldedTables) : new Set();
  function useTable(node, table) {
    const description = table.ns.target ? 'CommonJS export table' : 'local handler table';
    if (table.ns.target && unstableTables.has(table.ns.target)) jsFail(node, 'the CommonJS export table may change at runtime');
    let access = node;
    while ((ts.isElementAccessExpression(access.parent) || ts.isPropertyAccessExpression(access.parent)
        || ts.isParenthesizedExpression(access.parent)) && access.parent.expression === access) access = access.parent;
    if (isWriteTarget(access) || ts.isDeleteExpression(access.parent)) jsFail(node, 'writing a ' + description + ' is unsupported');
    if (tables.has(table)) return;
    if (types.tableMutated(table)) jsFail(node, 'writing a ' + description + ' through an alias is unsupported');
    tables.add(table);
    for (const handler of table.handlers) {
      if (tableHandlers.has(handler)) continue;
      tableHandlers.add(handler);
      if (!types.uncalledHandler(handler.fn)) scan(handler.fn);
    }
  }
  const runtimeNames = types.constructorAliases.size ? new Set() : undefined;
  const usedConstructors = new Set();
  const queue = [];
  const names = memberNames === undefined ? undefined : new NamesWith(memberNames);
  // The member names reachable package code uses (`names` also holds the program's).
  const packageNames = new Set();
  function liveMember(key, member) {
    if (member?.fn && types.neverRuns(member.fn)) return false;
    if (conversions.has(member)) return true;
    // A method only names keep (a function, a record field or an array method of the same name)
    // that no call passes anything has nothing to type its parameters with: nothing in the
    // package calls it, and a program call would have given evidence.
    if (names?.has(key) && member?.fn && member.kind === 'method' && types.neverCalled(member.fn)) return false;
    if (!names || names.has(key)) return true;
    if (!member?.fn) return false;
    const copies = types.consumerCopies(member.fn)?.copies ?? types.methodCopies(member.fn);
    return copies && [...copies.values()].some(copy => names.has(copy.key));
  }
  // (Conversions to strings and numbers call these without naming them.)
  const conversions = new Set();
  for (const info of names ? model.classes.values() : []) {
    for (const key of ['toString', 'valueOf']) if (info.members.has(key) && types.converts(info)) conversions.add(info.members.get(key));
  }
  const omittedConversions = new Map();
  const scannedMembers = new Set();
  const hoistedCache = new Map();
  const declarationOf = new SymbolMap();
  for (const module of model.modules.values()) {
    for (const declaration of module.declarations) declarationOf.set(declaration.info.symbol, declaration);
  }
  function mark(symbol) {
    const declaration = symbol && declarationOf.get(symbol);
    if (!declaration || reachable.has(declaration)) return;
    reachable.add(declaration);
    queue.push(declaration);
  }
  function exportedSymbol(module, name) {
    const exported = module.exports.get(name);
    if (!exported) return undefined;
    if (exported.symbol) return exported.symbol;
    const value = exported.value;
    return model.resolve(ts.isPropertyAccessExpression(value) ? checker.getSymbolAtLocation(value.name)
      : checker.getSymbolAtLocation(value));
  }
  const roots = rootNames === undefined ? [...entry.exports.keys()] : [...rootNames];
  for (const name of roots) {
    if (!entry.exports.has(name)) throw new Error(`${model.pkg.name} does not export ${name}`);
    mark(exportedSymbol(entry, name));
  }
  // Classes that inferred types name (a parameter typed `DocumentType`) are declared too.
  for (const info of extraClasses) mark(info.symbol);
  const missingClasses = new Set();
  // A member name is used by a property access whose receiver may be a package object, or by
  // a string literal (a computed key).
  function use(name) {
    if (!names || packageNames.has(name)) return;
    packageNames.add(name);
    names.add(name);
    // A newly used name makes the members of that name in reachable classes live (those liveMember
    // left out too, where the program uses the name as well).
    for (const declaration of reachable) if (declaration.kind === 'class') queue.push(declaration);
  }
  function omittedStatement(node) {
    return ts.isStatement(node) && (types.isDeadEverywhere(node) || types.isBuiltinDefault(node) || types.referenceError(node));
  }
  function scan(node) {
    (function visit(child) {
      if (types.constructorAliases.has(child)) {
        usedConstructors.add(child);
        return;
      }
      const constructors = model.constructorTables.get(child);
      if (constructors) {
        if (unstableTables.has(constructors.ns.target)) jsFail(child, 'the CommonJS constructor table may change at runtime');
        for (const info of constructors.choices.values()) mark(info.symbol);
        return;
      }
      if (model.tables.has(child)) return useTable(child, model.tables.get(child));
      // Statements dead in every copy (and the opening default of an unpassed parameter) lower
      // to nothing: what only they name is not reachable.
      if (omittedStatement(child)) return;
      if (ts.isForInStatement(child) && types.scalarCopy(child)) return;
      if (regexBuilder(child) && !foldRegex(child).error) return;
      if (ts.isIdentifier(child)) {
        runtimeNames?.add(child);
        const symbol = model.valueAt(child);
        if (symbol) mark(symbol);
        if (ts.isPropertyAccessExpression(child.parent) && child.parent.name === child && types.mayReachMember(child.parent)) {
          use(child.text);
        }
      }
      if (ts.isStringLiteral(child)) use(child.text);
      ts.forEachChild(child, visit);
    })(node);
  }
  function scanMembers(info) {
    for (const [key, member] of [...info.members, ...info.statics]) {
      if (!liveMember(key, member) || scannedMembers.has(member)) continue;
      scannedMembers.add(member);
      for (const part of [member.fn, member.init, member.get, member.set]) if (part) scan(part);
    }
  }
  while (queue.length) {
    const declaration = queue.pop();
    if (declaration.kind === 'class') {
      const info = declaration.info;
      if (!scannedMembers.has(info)) {
        scannedMembers.add(info);
        if (info.base) mark(info.base.symbol);
        scan(info.decl);
      }
      scanMembers(info);
    } else if (declaration.kind === 'function') scan(declaration.info.decl);
    else if (declaration.info.init && !declaration.info.constant) scan(declaration.info.init);
  }

  // A selector can write exports during initialization. Only code still
  // reachable at run time can invalidate the evaluated constructor.
  if (usedConstructors.size) {
    const unstable = unstableExports(foldedTables, runtimeNames);
    for (const node of usedConstructors) {
      const { target, name } = types.constructorAliases.get(node);
      if (unstable.has(target)) jsFail(node, `the package can change its ${name} constructor`);
      if (checker.resolveName(name, node, ts.SymbolFlags.Value, false)?.valueDeclaration?.getSourceFile() === node.getSourceFile()) {
        jsFail(node, `${name} is shadowed where its alias is used`);
      }
    }
  }
  // A Node.js built-in read at load time, or mutable module state, used by reachable code fails
  // here, before the inference of the code using it is reported.
  for (const declaration of reachable) {
    if (!errors && declaration.kind === 'variable' && declaration.info.failure
        && (declaration.info.nodeBuiltin || declaration.info.mutableState)) {
      jsFail(declaration.info.declaration, declaration.info.failure);
    }
  }

  const nodeKey = node => node.getSourceFile().fileName + ':' + node.pos;
  const owners = ownersOf(model);
  // The non-arrow function whose `this` a `this` keyword reads.
  const ownThisScope = node => ts.findAncestor(node.parent, ancestor => isFunctionNode(ancestor) && !ts.isArrowFunction(ancestor));
  function readsThis(fn) {
    let found = false;
    (function visit(node) {
      if (found) return;
      if (node.kind === K.ThisKeyword && ownThisScope(node) === fn) found = true;
      ts.forEachChild(node, visit);
    })(fn);
    return found;
  }
  // ---- Specialized copies of top-level functions ----
  // Inference analyzes a top-level function once per tuple of argument kinds (src/infer.mjs).
  // Every copy that reachable code runs is lowered; copies with the same typed text are one
  // function, and each further distinct copy is emitted as `name_2`, `name_3`, ... with its
  // call sites renamed, like a generic function instantiated per use.
  const specializedAt = node => {
    const decl = model.functions.get(model.valueAt(node))?.decl;
    return decl && types.specializable(decl) && decl.name !== node ? decl : undefined;
  };
  // The call whose callee is this identifier (directly or as `ns.name`).
  function callOf(identifier) {
    let node = identifier;
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) node = node.parent;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    // `f.apply(this, arguments)` lowered as `f(a, b, c)`.
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && ts.isCallExpression(node.parent.parent)
        && node.parent.parent.expression === node.parent && types.forwardedArguments(node.parent.parent)) return node.parent.parent;
    // `f.call(x, ...)` of a function no class holds runs the copy for its receiver.
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && node.parent.name.text === 'call'
        && ts.isCallExpression(node.parent.parent) && node.parent.parent.expression === node.parent
        && node.parent.parent.arguments.length && types.freeThis(model.valueAt(identifier)?.valueDeclaration)) return node.parent.parent;
    return ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;
  }
  // `F.key` read of a constant property of a top-level function: its function's info.
  function constantRead(node) {
    if (!node || !ts.isPropertyAccessExpression(node) || !ts.isIdentifier(strip(node.expression))) return undefined;
    const info = model.functions.get(model.valueAt(strip(node.expression)));
    return info?.constants?.has(node.name.text) ? info : undefined;
  }
  const constantName = (info, key) => `${info.name}_${key}`;
  const moduleOf = decl => [...model.modules.values()].find(module => module.source === decl.getSourceFile());
  // Handle classes of shared collections that the lowered code names.
  const usedWrappers = new Set();
  // `Array.prototype.filter/indexOf.call(list, ...)` over an array-like class: the built-in's
  // algorithm over that class (its `length`, the indexes it has, `===`), by helper name.
  const arrayLikeHelpers = new Map();
  const classRefIn = module => info => {
    if (info.wrapper) usedWrappers.add(info);
    else if (!reachable.has(declarationOf.get(info.symbol))) missingClasses.add(info);
    return info.module === module ? info.name : `import('${specifierFrom(module.file, info.module.file)}').${info.name}`;
  };
  // A type-only import expression would be a dynamic import at runtime.
  // Track reachability as for annotations, then use a static value binding.
  function classValue(info, classRef) {
    const typeName = classRef(info);
    return env.classValue ? env.classValue(info) : typeName;
  }
  const typed = (result, node, what) => {
    if (result.error) jsFail(node, `cannot infer the type of ${what}: ${result.error}`);
    return result.text;
  };
  // The lowering environment: the copy being lowered (`s`) and how its calls name the copies
  // they run (`name`).
  let env = { s: '', name: (decl, s) => nameOf(decl, s), constant: (info, key) => constantName(info, key) };
  // The typed text of one copy, with the copies it calls named by their own keys.
  const keys = new Map();
  const pending = new Set();
  function keyOf(decl, s) {
    const id = nodeKey(decl) + s;
    if (keys.has(id)) return keys.get(id);
    if (pending.has(id)) return `${model.functionNames.get(decl)}${s}`;
    pending.add(id);
    const saved = env;
    env = { s, name: (callee, calleeSuffix) => `${model.functionNames.get(callee)}#${keyOf(callee, calleeSuffix)}`, constant: (info, key) => constantName(info, key) };
    let key;
    try {
      const out = new Output(decl.getSourceFile());
      emitFunction(decl, out, classRefIn(moduleOf(decl)), typed, '_');
      key = out.text;
    } catch (error) {
      if (!(error instanceof JsError)) throw error;
      key = 'error';
    } finally {
      env = saved;
      pending.delete(id);
    }
    keys.set(id, key);
    return key;
  }
  const needed = new Map();
  const foldedHelpers = new Set();
  const work = [];
  function need(decl, s) {
    if (!needed.has(decl)) needed.set(decl, new Set());
    if (needed.get(decl).has(s)) return;
    needed.get(decl).add(s);
    work.push([decl, s]);
  }
  function scanCalls(root, s) {
    if (types.defaultsBody(root, s)) {
      // The own-key predicate in the original loop is replaced by
      // field reads. Other callers can still require their own copies.
      (function visit(node) {
        if (ts.isIdentifier(node)) {
          const helper = specializedAt(node);
          if (helper) foldedHelpers.add(helper);
        }
        ts.forEachChild(node, visit);
      })(root.body);
      return;
    }
    (function visit(node) {
      if (types.isTagTest(node, s) || types.isAbsentMethodTest(node, s)) {
        foldedHelpers.add(specializedAt(node.expression));
        return;
      }
      // Dead statements lower to nothing and run no copies.
      if (ts.isStatement(node) && (ts.isBlock(node.parent) || ts.isIfStatement(node.parent) && node !== node.parent.expression)
          && (types.isDead(node, s) || types.isBuiltinDefault(node))) return;
      if ((ts.isCaseClause(node) || ts.isConditionalExpression(node.parent)) && types.isDead(node, s) || ts.isStatement(node) && ts.isCaseOrDefaultClause(node.parent)
          && types.isDead(node, s)) return;
      if (ts.isForInStatement(node) && types.scalarCopy(node, s)) return;
      if (ts.isIdentifier(node) && !constantRead(node.parent)) {
        const decl = specializedAt(node);
        if (decl) {
          const call = callOf(node);
          const variant = call ? (types.calleeVariant(call, s) ?? (types.copiesOf(decl).length === 1 ? types.copiesOf(decl)[0] : '')) : '';
          need(decl, variant);
        }
      }
      ts.forEachChild(node, visit);
    })(root);
  }
  for (const name of roots) {
    const decl = model.functions.get(exportedSymbol(entry, name))?.decl;
    if (decl && types.specializable(decl)) need(decl, '');
  }
  for (const declaration of reachable) {
    if (declaration.kind === 'class') {
      const info = declaration.info;
      scanCalls(info.decl, '');
      for (const [key, member] of [...info.members, ...info.statics]) {
        if (!liveMember(key, member)) continue;
        for (const part of [member.fn, member.init, member.get, member.set]) {
          if (!part) continue;
          const formats = types.consumerCopies(part);
          const copies = formats?.copies ?? types.methodCopies(part);
          if (!copies || formats && liveMember(key)) scanCalls(part, '');
          if (copies) for (const copy of copies.values()) scanCalls(part, copy.suffix);
        }
      }
    } else if (declaration.kind === 'variable' && declaration.info.init && !declaration.info.constant) {
      scanCalls(declaration.info.init, '');
    }
  }
  for (const handler of tableHandlers) if (!types.uncalledHandler(handler.fn)) scanCalls(handler.fn, '');
  while (work.length) {
    const [decl, s] = work.pop();
    scanCalls(decl, s);
  }
  // The copies of a function in emission order: the shared copy first, then by discovery.
  const order = suffixes => [...suffixes].sort((a, b) => (a === '' ? -1 : Number(a.slice(1))) - (b === '' ? -1 : Number(b.slice(1))));
  // decl -> [{ name, s }] (one per distinct copy); `${decl}${s}` -> name.
  const copies = new Map();
  for (const decl of foldedHelpers) {
    if (decl && !needed.has(decl)) copies.set(decl, []);
  }
  // A function only code that never runs names.
  for (const declaration of reachable) {
    const { decl } = declaration.info;
    if (declaration.kind === 'function' && types.specializable(decl) && !needed.has(decl)) copies.set(decl, []);
  }
  const copyName = new Map();
  for (const [decl, suffixes] of needed) {
    const distinct = new Map();
    for (const s of order(suffixes)) {
      const key = keyOf(decl, s);
      if (!distinct.has(key)) {
        const name = distinct.size === 0 ? model.functionNames.get(decl) : copyNameFor(decl, distinct.size + 1);
        distinct.set(key, { name, s });
      }
      copyName.set(nodeKey(decl) + s, distinct.get(key).name);
    }
    copies.set(decl, [...distinct.values()]);
  }
  // keyOf lowers provisional copies before a module's value imports are
  // known. Rebuild helpers for the surviving copies with real import bindings.
  arrayLikeHelpers.clear();
  const nameOf = (decl, s) => copyName.get(nodeKey(decl) + s) ?? model.functionNames.get(decl);
  // `name_2`, `name_3`, ...: a further copy, named apart from the module's own top-level names.
  function copyNameFor(decl, index) {
    const taken = new Set(decl.getSourceFile().statements.flatMap(statement => ts.isFunctionDeclaration(statement) && statement.name
      ? [statement.name.text]
      : ts.isVariableStatement(statement) ? statement.declarationList.declarations.map(item => item.name.getText()) : []));
    for (const exported of moduleOf(decl).exports.keys()) taken.add(exported);
    let name = `${model.functionNames.get(decl)}_${index}`;
    while (taken.has(name)) name = `${name}_`;
    return name;
  }
  function moduleEnv(module, imports) {
    const factories = new Map();
    const classNames = new Map();
    const names = new Set();
    function fresh(base) {
      let name = base;
      while (names.has(name) || module.source.identifiers.has(name)) name += '_';
      names.add(name);
      return name;
    }
    return {
      s: '',
      factories,
      // A helper takes the key and arguments once, in source order. Import
      // the actual constructor, even when its exported key is an alias.
      factory(node, table, params) {
        const id = JSON.stringify([node.pos, params]);
        if (factories.has(id)) return factories.get(id).name;
        const name = fresh('tsrConstruct' + factories.size);
        const values = params.map((_, i) => 'arg' + i).join(', ');
        const targets = new Map();
        for (const info of new Set(table.choices.values())) {
          const local = info.module === module ? info.name : fresh(name + '_' + info.name);
          if (info.module !== module) imports.add(JSON.stringify([info.module.file, info.name, local]));
          targets.set(info, local);
        }
        const returns = [...targets.values()].join(' | ');
        let text = `function ${name}(${['key: string', ...params].join(', ')}): ${returns} {\n`;
        for (const [tag, info] of table.choices) {
          text += `  if (key === ${JSON.stringify(tag)}) return new ${targets.get(info)}(${values});\n`;
        }
        text += '  throw new TypeError("Unknown constructor");\n}\n';
        factories.set(id, { name, text });
        return name;
      },
      cloneFactory(node, clone, params) {
        const id = JSON.stringify(['clone', node.pos, params]);
        if (factories.has(id)) return factories.get(id).name;
        const name = fresh('tsrCloneCtor' + factories.size);
        const values = params.map((_, i) => 'arg' + i).join(', ');
        const baseName = this.classValue(clone.base);
        const active = clone.classes.filter(cls => cls === clone.base || reachable.has(declarationOf.get(cls.symbol)));
        let text = `function ${name}(${['src: ' + baseName, ...params].join(', ')}): ${baseName} {\n`;
        for (const cls of active) {
          if (cls === clone.base) continue;
          const clsName = this.classValue(cls);
          text += `  if (src instanceof ${clsName}) return new ${clsName}(${values});\n`;
        }
        text += `  return new ${baseName}(${values});\n}\n`;
        factories.set(id, { name, text });
        return name;
      },
      narrowOrHelper(sub, base) {
        const id = JSON.stringify(['narrowOr', sub.order, base.order]);
        if (factories.has(id)) return factories.get(id).name;
        const name = fresh('tsrNarrowOr' + factories.size);
        const subName = this.classValue(sub);
        const baseName = this.classValue(base);
        const text = `function ${name}(a: ${subName} | null | undefined, b: ${baseName}): ${subName} {\n`
          + `  if (a) return a;\n  if (b instanceof ${subName}) return b;\n  throw new TypeError("Unexpected receiver");\n}\n`;
        factories.set(id, { name, text });
        return name;
      },
      importMethod(method) {
        imports.add(JSON.stringify([method.module.file, method.name, method.name]));
      },
      classValue(info) {
        if (info.module === module) return info.name;
        if (!classNames.has(info)) {
          const local = fresh('tsrClass_' + info.name);
          imports.add(JSON.stringify([info.module.file, info.name, local]));
          classNames.set(info, local);
        }
        return classNames.get(info);
      },
      // A constant property of a function declared in another module is imported.
      constant(info, key, base) {
        const name = constantName(info, key);
        if (info.module === module) return name;
        const named = module.named.get(checker.getSymbolAtLocation(base));
        if (!named) jsFail(base, `constant property ${key} of function ${info.name} read through a namespace`);
        imports.add(JSON.stringify([named.namespace?.target ?? named.target, name, name]));
        return name;
      },
      // A callee named through an import gets the import of its copy.
      name(decl, s, target) {
        const name = nameOf(decl, s);
        if (ts.isIdentifier(target) && !ts.isPropertyAccessExpression(target.parent) && decl.getSourceFile() !== module.source) {
          const named = module.named.get(checker.getSymbolAtLocation(target));
          if (named?.callable && name === model.functionNames.get(decl)) return named.name;
          if (named && name !== model.functionNames.get(decl)) {
            const local = target.text + name.slice(model.functionNames.get(decl).length);
            imports.add(JSON.stringify([named.namespace?.target ?? named.target, name, local]));
            return local;
          }
        }
        return name;
      },
    };
  }

  // A prototype method supplied by require() runs in its defining module.
  // Keep the body there so its imports and closed-over module names retain
  // their meanings, and forward the receiver from the class.
  const foreignMethods = new Map();
  for (const declaration of reachable) {
    if (declaration.kind !== 'class') continue;
    const info = declaration.info;
    for (const [key, member] of info.members) {
      if (member.kind !== 'method' || !liveMember(key, member) || member.fn.getSourceFile() === info.module.source) continue;
      const fn = member.fn;
      if (foreignMethods.has(fn)) continue;
      const module = moduleOf(fn);
      if (!module) jsFail(fn, 'prototype method outside the compiled package');
      let name = 'tsrPrototypeMethod' + foreignMethods.size;
      while ([...model.modules.values()].some(unit => unit.source.identifiers.has(name))) name += '_';
      foreignMethods.set(fn, { module, name });
    }
  }
  const declaredWrappers = new Set();
  const arrayOwners = new Map();
  // Multiple names for one evaluated array must use the same handle.
  for (const declaration of reachable) {
    const { info } = declaration;
    if (declaration.kind !== 'variable' || !Array.isArray(info.constant?.value)
        || !types.sharedAllocation(info.declaration, '')) continue;
    const owner = arrayOwners.get(info.constant.value);
    if (!owner) arrayOwners.set(info.constant.value, info);
    else if (owner.module !== info.module) jsFail(info.declaration, 'a shared array materialized in multiple modules is unsupported');
    else arrayAliases.set(info.symbol, owner);
  }
  const files = new Map();
  // Settled before any type is written: a keyed parameter is typed `string`.
  keyedParameters();
  for (const module of model.modules.values()) files.set(module.file, emitModule(module));
  // A shared collection kind is a handle: a class holding the array or dictionary, declared by
  // the module that creates its values.
  // After the imports: code that runs while the module loads may make one.
  const declare = (file, wrapper, text) => {
    for (const entry of file.map) if (entry.at >= file.start) entry.at += text.length;
    file.map.splice(file.map.filter(entry => entry.at < file.start).length, 0,
      { at: file.start, origin: wrapper.module.source.getStart?.() ?? 0, mapped: false });
    file.text = file.text.slice(0, file.start) + text + file.text.slice(file.start);
    file.start += text.length;
  };
  for (let added = true; added;) {
    added = false;
    for (const wrapper of [...usedWrappers]) {
      if (declaredWrappers.has(wrapper)) continue;
      declaredWrappers.add(wrapper);
      added = true;
      const file = files.get(wrapper.module.file);
      const classRef = classRefIn(wrapper.module);
      if (wrapper.recursive) {
        const body = types.recordBody(wrapper, classRef);
        if (body.error) jsFail(wrapper.module.source, `cannot infer the type of a recursive record: ${body.error}`);
        declare(file, wrapper, `export interface ${wrapper.name} ${body.text}\n`);
        continue;
      }
      if (wrapper.error) {
        const fields = types.errorFields(wrapper, classRef);
        if (fields.error) jsFail(wrapper.module.source, `cannot infer the type of an error's properties: ${fields.error}`);
        declare(file, wrapper, `export class ${wrapper.name} extends ${wrapper.base} {
${fields.map(field => `  ${field.key}: ${field.type} = undefined;\n`).join('')}}
`);
        continue;
      }
      const items = types.wrapperItems(wrapper, classRef);
      if (items.error) jsFail(wrapper.module.source, `cannot infer the type of a shared ${wrapper.array ? 'array' : 'dictionary'}: ${items.error}`);
      if (wrapper.inherits) {
        // A dictionary with a prototype (`Object.create(proto)`): reads walk the chain with
        // own-key tests, and `for...in` lists own keys, then each prototype's keys not yet
        // seen (V8's order).
        const name = wrapper.name;
        declare(file, wrapper, `export class ${name} {
  items: ${items.text};
  parent: ${name} | null;
  constructor(items: ${items.text}, parent: ${name} | null) {
    this.items = items;
    this.parent = parent;
  }
  get(key: string): ${items.entry} {
    let current: ${name} | null = this;
    while (current !== null) {
      if (Object.prototype.hasOwnProperty.call(current.items, key)) return current.items[key];
      current = current.parent;
    }
    return undefined;
  }
  keys(): string[] {
    const seen: string[] = [];
    let current: ${name} | null = this;
    while (current !== null) {
      for (const key in current.items) {
        if (!seen.includes(key)) seen.push(key);
      }
      current = current.parent;
    }
    return seen;
  }
  static proto(parent: ${name} | null | undefined): ${name} | null {
    if (parent === undefined) throw new TypeError('Object prototype may only be an Object or null: undefined');
    return parent;
  }
}
`);
      } else {
        declare(file, wrapper, collectionWrapper(wrapper, items));
      }
    }
  }
  for (const helper of arrayLikeHelpers.values()) {
    const file = files.get(helper.module.file);
    file.map.push({ at: file.text.length, origin: helper.module.source.getStart?.() ?? 0, mapped: false });
    file.text += helper.text;
  }
  if (missingClasses.size) {
    if (errors) errors.length = 0;
    return emitPackage(model, types, rootNames, { errors, memberNames, readNames, extraClasses: [...extraClasses, ...missingClasses] });
  }
  return files;

  function collectionWrapper(wrapper, items) {
    // (An array converts to a string as its elements joined, where they convert as they are.)
    const text = wrapper.array && /^\(?(?:string|number|boolean|null|undefined)(?: \| (?:string|number|boolean|null|undefined))*\)?\[\]$/u.test(items.text)
      ? '  toString(): string { return this.items.join(","); }\n' : '';
    return `export class ${wrapper.name} {
  items: ${items.text};
  constructor(items: ${items.text}) { this.items = items; }
${text}}
`;
  }

  function emitModule(module) {
    const source = module.source;
    const out = new Output(source);
    const classRef = classRefIn(module);
    // Imports of specialized copies, recorded while the declarations are lowered.
    const imports = new Set();
    const body = new Output(source);
    const moduleScope = moduleEnv(module, imports);

    // Imports used by reachable code.
    const used = new SymbolMap();
    for (const [fn, method] of [...foreignMethods, ...[...tableHandlers].map(handler => [handler.fn, handler])]) {
      if (method.module !== module) continue;
      (function visit(node) {
        if (types.constructorAliases.has(node) || foldedTables.has(node)) return;
        if (ts.isIdentifier(node)) used.set(checker.getSymbolAtLocation(node), true);
        ts.forEachChild(node, visit);
      })(fn);
    }
    for (const declaration of module.declarations) {
      if (!reachable.has(declaration)) continue;
      const node = declaration.kind === 'variable' ? declaration.info.init : declaration.info.decl;
      const nodes = node && !declaration.info.constant ? [node] : [];
      if (declaration.kind === 'class') {
        for (const [key, member] of [...declaration.info.members, ...declaration.info.statics]) {
          if (!liveMember(key, member)) continue;
          nodes.push(...[member.fn, member.init, member.get, member.set].filter(Boolean));
        }
      }
      for (const root of nodes) {
        (function visit(child) {
          if (types.constructorAliases.has(child) || foldedTables.has(child) || omittedStatement(child)) return;
          if (ts.isIdentifier(child)) used.set(checker.getSymbolAtLocation(child), true);
          ts.forEachChild(child, visit);
        })(root);
      }
    }
    // Exports another module or the program uses: those whose declaration is reachable.
    const exportsUsed = [...module.exports.values()].filter(exported => module === entry ? roots.includes(exported.name)
      : reachable.has(declarationOf.get(exportedSymbol(module, exported.name))));
    const imported = [];
    for (const namespace of module.namespaces.values()) {
      if (!used.has(namespace.symbol) || namespace.callable) continue;
      if (!namespace.target) {
        jsFail(namespace.declaration, namespace.builtin ? `the Node.js built-in module ${namespace.builtin} is not available in compiled code`
          : 'unresolved require');
      }
      imported.push({ name: namespace.name, from: specifierFrom(module.file, namespace.target), at: out.text.length });
      out.add(`import * as ${namespace.name} from '${specifierFrom(module.file, namespace.target)}';\n`);
    }
    for (const named of module.named.values()) {
      if (!used.has(named.symbol)) continue;
      const target = named.namespace?.target ?? named.target;
      const alias = named.imported === named.name ? named.name : `${named.imported} as ${named.name}`;
      out.add(`import { ${alias} } from '${specifierFrom(module.file, target)}';\n`);
    }

    // (Written last: only functions read a table, and it may name any function and constant.)
    const tableText = new Output(source);
    for (const table of tables) {
      if (table.module !== module) continue;
      for (const handler of table.handlers) if (handler.module !== module) moduleScope.importMethod(handler);
      const type = typed(types.tableType(table, classRef), table.ns.declaration, table.ns.target ? 'CommonJS export table' : 'local handler table');
      tableText.add(`const ${table.name}: ${type} = ${table.text};\n`, table.ns.declaration.getStart(source));
    }
    for (const handler of tableHandlers) {
      if (handler.module !== module) continue;
      env = moduleScope;
      if (types.uncalledHandler(handler.fn)) {
        const params = handler.fn.parameters.map(parameter => parameter.name.text + ': undefined').join(', ');
        const result = types.result(handler.fn, classRef, '');
        body.add(`export function ${handler.name}(${params}): ${result.error ? 'void' : result.text} { throw new Error('a function nothing calls'); }\n`,
          handler.fn.getStart(source));
        continue;
      }
      emitFunction(handler.fn, body, classRef, typed, handler.name);
    }
    for (const declaration of module.declarations) {
      if (!reachable.has(declaration)) continue;
      // With `errors`, a declaration that cannot be lowered is recorded and left out.
      const target = errors ? new Output(source) : body;
      env = moduleScope;
      try {
        emitDeclaration(declaration, target);
      } catch (error) {
        if (!errors || !(error instanceof JsError)) throw error;
        errors.push(error.message);
        continue;
      } finally {
        env = moduleScope;
      }
      if (target !== body) body.append(target);
    }
    function emitDeclaration(declaration, out) {
      if (declaration.kind === 'function') {
        const decl = declaration.info.decl;
        if (declaration.info.constantFailure) jsFail(decl, declaration.info.constantFailure);
        // With `errors`, a copy that cannot be lowered is recorded and left out on its own.
        for (const { name, s } of copies.get(decl) ?? [{ name: declaration.info.name, s: '' }]) {
          env = { ...moduleScope, s };
          const target = errors ? new Output(source) : out;
          try {
            // CommonJS exports and lexical bindings live in separate namespaces.
            // A public alias may reuse a private function's name.
            const visible = !exportsUsed.some(item => item.name === name
              && declarationOf.get(exportedSymbol(module, name)) !== declaration);
            emitFunction(decl, target, classRef, typed, name, visible);
          } catch (error) {
            if (!errors || !(error instanceof JsError)) throw error;
            if (!errors.includes(error.message)) errors.push(error.message);
            continue;
          }
          if (target !== out) out.append(target);
        }
        // Its constant properties, as module constants.
        for (const [key, { value, text }] of declaration.info.constants ?? []) {
          const type = value === null ? 'null' : ['number', 'string', 'boolean', 'symbol', 'undefined'].includes(typeof value) ? typeof value : undefined;
          out.add(`export const ${constantName(declaration.info, key)}${type ? ': ' + type : ''} = ${text};\n`, decl.getStart(source));
        }
      } else if (declaration.kind === 'variable') {
        const { info } = declaration;
        // A computed export can have the same name as an unrelated local.
        const privateName = exportsUsed.some(item => item.name === info.name && item.derived && item.symbol && item.symbol !== info.symbol);
        if (info.failure) jsFail(info.declaration, info.failure);
        if (info.builtinAlias) return; // (its uses name the global)
        if (info.constant) {
          // A value computed at load time, as a literal.
          const inferred = types.binding(info, classRef);
          const value = info.constant.value;
          // A text codec is the module's own (the compiled lane keeps codecs private and typed by
          // their constructor).
          if (/^new Text(En|De)coder\(/u.test(info.constant.text)) {
            if (exportsUsed.some(exported => declarationOf.get(exportedSymbol(module, exported.name)) === declaration)) {
              jsFail(info.declaration, 'a text codec cannot be exported');
            }
            out.add(`const ${info.name} = ${info.constant.text};\n`, info.declaration.getStart(source));
            return;
          }
          const annotation = inferred.error && (value instanceof RegExp || typeof value === 'object' && value !== null && !Array.isArray(value))
            ? '' : ': ' + typed(inferred, info.declaration, info.name);
          const binding = info.mutableState ? 'let' : privateName ? 'const' : 'export const';
          const owner = arrayAliases.get(info.symbol);
          if (owner) {
            out.add(`export { ${owner.name} as ${info.name} };\n`, info.declaration.getStart(source));
            return;
          }
          const wrapper = types.sharedAllocation(info.declaration, '');
          if (wrapper && wrapper.module === module && !declaredWrappers.has(wrapper)) {
            const items = types.wrapperItems(wrapper, classRef);
            if (items.error) jsFail(info.declaration, 'cannot infer the type of a shared array: ' + items.error);
            out.add(collectionWrapper(wrapper, items));
            declaredWrappers.add(wrapper);
          }
          const init = wrapper ? `new ${classValue(wrapper, classRef)}(${info.constant.text})` : info.constant.text;
          out.add(`${binding} ${info.name}${annotation} = ${init};\n`, info.declaration.getStart(source));
          return;
        }
        // An object literal or regular expression literal constant takes the checker's type.
        const inferred = types.variable(info.declaration, classRef);
        const annotation = inferred.error && (ts.isObjectLiteralExpression(info.init) || ts.isRegularExpressionLiteral(info.init)) ? ''
          : ': ' + typed(inferred, info.declaration, info.name);
        out.add(`${privateName ? '' : 'export '}const ${info.name}${annotation} = `, info.declaration.getStart(source));
        const edits = [];
        collectEdits(info.init, edits, classRef, typed);
        out.slice(info.init.getStart(source), info.init.end, edits);
        out.add(';\n');
      } else {
        emitClass(declaration.info, out, classRef, typed);
        // The types the program names through the class (`Zip.Entry`), as the classes they stand for.
        const named = types.namespaceTypes(declaration.info).filter(([name]) => memberNames?.has(name));
        if (named.length) {
          // (Aliased outside it: inside, the name is the one declared there.)
          const aliases = named.map(([name, info]) => [`TsrNamed_${declaration.info.name}_${name}`, classRef(info)]);
          // (The type parameters it is declared with, which the class does not have.)
          const generic = count => count ? `<${Array.from({ length: count }, (_, i) => `_T${i} = unknown`).join(', ')}>` : '';
          out.add(aliases.map(([alias, type]) => `type ${alias} = ${type};\n`).join('')
            + `export declare namespace ${declaration.info.name} { ${named.map(([name, , count], i) => `export type ${name}${generic(count)} = ${aliases[i][0]};`).join(' ')} }\n`,
          declaration.info.decl.getStart(source));
        }
      }
    }

    // Exports: `exports.name = local` and `exports.name = namespace.member`. Declarations are
    // exported under their own name already.
    for (const exported of exportsUsed) {
      const value = strip(exported.value);
      const symbol = exportedSymbol(module, exported.name);
      const declaration = declarationOf.get(symbol);
      if (!declaration) {
        if (errors) continue;
        jsFail(value, 'exports must name a function, constructor function or constant of the package');
      }
      // (A function no code that runs calls has no copy to export.)
      if (declaration.kind === 'function' && copies.get(declaration.info.decl)?.length === 0) continue;
      if (declaration.info.module === module) {
        if (declaration.info.name !== exported.name) {
          body.add(`export { ${declaration.info.name} as ${exported.name} };\n`, exported.node.getStart(source));
        }
        continue;
      }
      const name = declaration.info.name;
      body.add(`export { ${name === exported.name ? name : name + ' as ' + exported.name} } from '${specifierFrom(module.file, declaration.info.module.file)}';\n`,
        exported.node.getStart(source));
    }
    for (const [fn, method] of foreignMethods) {
      if (module !== method.module) continue;
      env = moduleScope;
      try {
        forEachMethod(fn, copy => emitFunction(fn, body, classRef, typed, helperName(method, copy)));
      } catch (error) {
        if (!errors || !(error instanceof JsError)) throw error;
        errors.push(error.message);
      }
    }
    for (const factory of moduleScope.factories.values()) body.add(factory.text);
    for (const entry of [...imports].sort()) {
      const [from, name, local] = JSON.parse(entry);
      out.add(`import { ${name === local ? name : `${name} as ${local}`} } from '${specifierFrom(module.file, from)}';\n`);
    }
    let start = out.text.length;
    out.append(body);
    out.append(tableText);
    // A module only folded code names (`extend(options, defaults)`) still loads, which an import
    // whose name is unused would not do.
    const named = identifiersOf(out.text);
    for (const { name, from, at } of imported.reverse()) {
      if (named.get(name) !== 1) continue;
      const length = out.text.length;
      out.replace(at, `import * as ${name} from '${from}';`.length, `import '${from}';`);
      start += out.text.length - length;
    }
    // A module whose every export folded away is still a module its importers name.
    if (!/^(export|import) /mu.test(out.text)) out.add('export {};\n');
    return { path: virtualPath(module.file), origin: module.file, text: out.text, map: out.map, source, start, omitted: omittedConversions.get(module) };
  }

  // ---- Records of callbacks passed field by field ----
  // A parameter of a top-level function that holds a plain record of function values, read
  // only as `p.key(...)` calls and `p.key` tests, where every call passes an object literal of
  // function expressions: each field is its own parameter (`p_key`), and calls pass the
  // literal's values in field order (a missing field is `undefined`). The record never escapes,
  // so its identity cannot be observed, and evaluating function expressions has no effect, so
  // their order does not matter. Callbacks not using `this` cannot see the record either.
  function splitParameter(parameter, s, classRef) {
    const key = nodeKey(parameter) + s;
    if (splitCache.has(key)) return splitCache.get(key);
    splitCache.set(key, undefined);
    const fn = parameter.parent;
    const index = fn.parameters.indexOf(parameter);
    if (!ts.isFunctionDeclaration(fn) || !types.specializable(fn) || types.usedAsValue(fn) || !ts.isIdentifier(parameter.name)
        || s === '' && types.exported(fn)) return undefined;
    const fields = types.functionRecord(parameter, classRef, s);
    if (!fields) return undefined;
    const keys = new Set(fields.map(field => field.key));
    const symbol = checker.getSymbolAtLocation(parameter.name);
    let ok = true;
    (function visit(node) {
      if (!ok) return;
      if (ts.isIdentifier(node) && node !== parameter.name && checker.getSymbolAtLocation(node) === symbol) {
        const access = node.parent;
        const use = access && ts.isPropertyAccessExpression(access) && access.expression === node && keys.has(access.name.text) ? access.parent : undefined;
        const tested = use && (ts.isIfStatement(use) && use.expression === access || ts.isPrefixUnaryExpression(use) && use.operator === K.ExclamationToken
          || ts.isBinaryExpression(use) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(use.operatorToken.kind)
          || ts.isConditionalExpression(use) && use.condition === access);
        if (!(use && (ts.isCallExpression(use) && use.expression === access || tested))) ok = false;
      }
      ts.forEachChild(node, visit);
    })(fn.body);
    for (const reference of referencesTo.get(fn) ?? []) {
      // `walkDOM.STOP` and `exports.walkDOM = walkDOM` (the program's copy is checked above).
      if (constantRead(reference.parent) || ts.findAncestor(reference, node => exportNodes.has(node))) continue;
      const call = callOf(reference);
      const argument = call && call.expression === reference && call.arguments[index];
      if (!argument || !ts.isObjectLiteralExpression(argument) || !argument.properties.every(property => ts.isPropertyAssignment(property)
          && ts.isIdentifier(property.name) && keys.has(property.name.text)
          && (ts.isFunctionExpression(strip(property.initializer)) || ts.isArrowFunction(strip(property.initializer))))) ok = false;
    }
    if (!ok) return undefined;
    const taken = new Set();
    (function visit(node) {
      if (ts.isIdentifier(node)) taken.add(node.text);
      ts.forEachChild(node, visit);
    })(fn);
    const split = fields.map(field => {
      let name = `${parameter.name.text}_${field.key}`;
      while (taken.has(name)) name += '_';
      taken.add(name);
      return { ...field, name };
    });
    splitCache.set(key, split);
    return split;
  }

  // ---- Functions ----
  // Its last statement throws or returns, and what it returns is only ever the result of a
  // function that always throws. `s`: the copy (see calleeVariant).
  function alwaysThrows(fn, s, seen = new Set()) {
    if (seen.has(fn) || !fn.body || !ts.isBlock(fn.body) || fn.modifiers?.some(m => m.kind === K.AsyncKeyword)) return false;
    const last = fn.body.statements.at(-1);
    if (!last || !ts.isThrowStatement(last) && !ts.isReturnStatement(last)) return false;
    seen = new Set([...seen, fn]);
    const throwing = node => {
      node = node && strip(node);
      if (!node) return false;
      if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].every(part => types.isDead(part, s) || throwing(part));
      if (!ts.isCallExpression(node)) return false;
      const targets = types.directTargets(node, s);
      return Boolean(targets) && targets.every(target => alwaysThrows(target, types.calleeVariant(node, s) ?? '', seen));
    };
    let returns = false;
    (function visit(node) {
      if (returns || ts.isStatement(node) && types.isDead(node, s)) return;
      if (ts.isReturnStatement(node)) returns = !throwing(node.expression);
      else if (node === fn.body || !isFunctionNode(node)) ts.forEachChild(node, visit);
    })(fn.body);
    return !returns;
  }
  // Whether `node` names a parameter that is neither `null` nor `undefined` in this copy (it is
  // in another one): an element write through it needs no assertion.
  function neverEmpty(node, classRef) {
    node = strip(node);
    const parameter = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!parameter || !ts.isParameter(parameter) || !ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.initializer
        || shuffled(parameter)) return false;
    const inferred = types.parameter(parameter, classRef, env.s);
    return !inferred.error && !inferred.nullable;
  }
  function signature(fn, classRef, typed, { result = true } = {}) {
    const parts = [];
    // (Copies by argument count take that many; copies by tag take what the method takes.)
    let trailingOptional = !env.copy || env.copy.tag !== undefined;
    const relay = types.methodRelay(env.s);
    const parameters = env.copy ? fn.parameters : types.methodParameters(fn);
    const params = parameters.slice(relay?.fn === fn ? 2 : 0, env.copy?.count).reverse().map(parameter => {
      if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) jsFail(parameter, 'only plain named parameters are supported');
      const split = ts.isFunctionDeclaration(fn) && splitParameter(parameter, env.s, classRef);
      if (split) {
        trailingOptional = false;
        return { parameter, split };
      }
      const inferred = types.parameter(parameter, classRef, env.s);
      if (inferred.error && shuffled(parameter) && parameter.parent === fn) {
        jsFail(parameter, `cannot infer the type of parameter ${parameter.name.text}: ${inferred.error}`
          + ` (the calls pass it values the opening typeof test tells apart; one copy of the function takes one type per parameter)`);
      }
      const type = typed(inferred, parameter, 'parameter ' + parameter.name.text);
      const optional = trailingOptional && (inferred.nullable === 'undefined' || inferred.nullable === 'both') && !parameter.initializer;
      // A parameter with a default may be omitted too.
      trailingOptional &&= optional || Boolean(parameter.initializer);
      return { parameter, type, optional };
    }).reverse();
    for (const { parameter, type, optional, split } of params) {
      if (split) {
        for (const field of split) parts.push(`${field.name}: ${field.type}`);
        continue;
      }
      let name = shuffled(parameter) && parameter.parent === fn ? argumentName(parameter) : parameter.name.text;
      if (parameter.parent !== fn) {
        name = 'tsrIgnored' + parts.length;
        while (fn.getSourceFile().identifiers.has(name)) name += 'X';
      }
      const optType = /(?:^|\| )undefined(?:$| \|)/u.test(type) ? type : `${type} | undefined`;
      if (parameter.initializer && parameter.parent === fn) {
        // The default replaces `undefined`, so the parameter's own type does not hold it.
        parts.push(`${name}: ${withoutUndefined(type)} = ${defaultText(parameter, classRef, typed)}`);
      } else parts.push(optional ? `${name}?: ${optType}` : `${name}: ${type}`);
    }
    let returns = '';
    if (result) {
      const inferred = types.result(fn, classRef, env.s);
      // A function that never returns (it ends with `throw` and has no `return`) is `never`.
      returns = inferred.error === 'no evidence' ? (alwaysThrows(fn, env.s) ? 'never' : 'void') : typed(inferred, fn, 'the result');
      if (returns === 'undefined') returns = 'void';
      // A guard whose test implies the class of a parameter is a type predicate.
      const guard = returns === 'boolean' && types.guardClass(fn, env.s);
      if (guard) returns = `${guard.parameter.name.text} is ${classRef(guard.info)}`;
    }
    return { params: parts, returns };
  }

  // The written type `type` without its `undefined` member, or as it is when it is not a union.
  function withoutUndefined(type) {
    const members = [];
    let depth = 0, start = 0;
    for (let i = 0; i < type.length; i++) {
      if (type[i] === '=' && type[i + 1] === '>') {
        if (!depth) return type;
        i++;
      } else if ('([{<'.includes(type[i])) depth++;
      else if (')]}>'.includes(type[i])) depth--;
      else if (!depth && type.startsWith(' | ', i)) {
        members.push(type.slice(start, i));
        start = i + 3;
      }
    }
    members.push(type.slice(start));
    return members.filter(member => member !== 'undefined').join(' | ') || type;
  }

  // A default value, with the edits the rest of the module's code gets. JavaScript evaluates it
  // when the argument is `undefined`, as TypeScript's parameter default does.
  function defaultText(parameter, classRef, typed) {
    const source = parameter.getSourceFile();
    const edits = [];
    collectEdits(parameter.initializer, edits, classRef, typed);
    const out = new Output(source);
    out.slice(parameter.initializer.getStart(source), parameter.initializer.end, edits);
    return out.text;
  }

  // `returns`: the declared result. Falling off the end returns `undefined`; when the result
  // also has other types, the end says so explicitly (TypeScript needs a reachable return).
  function bodyText(fn, out, classRef, typed, extraEdits = [], returns = undefined) {
    const edits = [...extraEdits];
    if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) {
      collectEdits(fn.body, edits, classRef, typed);
      out.add('{ return ');
      out.slice(fn.body.getStart(fn.getSourceFile()), fn.body.end, edits);
      out.add('; }');
      return;
    }
    if (env.copy) {
      const pos = fn.body.getStart(fn.getSourceFile()) + 1;
      for (const param of fn.parameters.slice(env.copy.count)) {
        const type = typed(types.parameter(param, classRef, env.s), param, 'omitted parameter ' + param.name.text);
        const value = param.initializer ? defaultText(param, classRef, typed) : 'undefined';
        edits.push({ pos, end: pos, text: `let ${shuffled(param) ? argumentName(param) : param.name.text}: ${type} = ${value};\n` });
      }
    }
    const last = fn.body.statements?.at(-1);
    if (returns && /\| undefined$/u.test(returns) && !(last && (ts.isReturnStatement(last) || ts.isThrowStatement(last)))) {
      edits.push({ pos: fn.body.end - 1, end: fn.body.end - 1, text: 'return undefined;\n', after: true });
    }
    const snapshots = new Map();
    const relay = types.methodRelay(env.s);
    if (relay?.fn === fn) {
      // The original method lookup throws synchronously, even when the
      // helper schedules the actual invocation for a later job.
      const { nullable } = types.parameter(relay.receiver, classRef, env.s);
      const pos = fn.body.getStart(fn.getSourceFile()) + 1;
      const name = relay.receiver.name.text;
      for (const empty of ['undefined', 'null']) {
        if (nullable !== empty && nullable !== 'both') continue;
        const message = JSON.stringify(`Cannot read properties of ${empty} (reading '${relay.key}')`);
        edits.push({ pos, end: pos, text: `if (${name} === ${empty}) throw new TypeError(${message});\n` });
      }
    }
    const previous = env.snapshots;
    env.snapshots = snapshots;
    collectEdits(fn.body, edits, classRef, typed);
    env.snapshots = previous;
    if (snapshots.size) {
      const pos = fn.body.getStart(fn.getSourceFile()) + 1;
      const text = [...snapshots].map(([read, name]) => `const ${name} = ${read};\n`).join('');
      edits.push({ pos, end: pos, text });
    }
    out.slice(fn.body.getStart(fn.getSourceFile()), fn.body.end, edits);
  }

  // A top-level function using `this` (a method shared with a prototype, called as
  // `f.call(node, ...)`) takes it as an explicit first parameter `__this`, typed by the classes
  // whose prototypes hold it; `f.call(x, ...)` becomes `f(x, ...)`.
  function thisClassOf(fn) {
    if (!readsThis(fn) || types.freeThis(fn)) return undefined;
    const chains = (owners.get(fn) ?? []).filter(owner => owner.role === 'method').map(owner => {
      const list = [];
      for (let info = owner.info; info; info = info.base) list.unshift(info);
      return list;
    });
    if (!chains.length) jsFail(fn, '`this` in a function that no prototype holds');
    let common;
    for (let depth = 0; chains.every(chain => chain[depth] && chain[depth] === chains[0][depth]); depth++) common = chains[0][depth];
    if (!common) jsFail(fn, '`this` in a function held by unrelated prototypes');
    return common;
  }
  // How `this` of a top-level function no class holds lowers in its copy `s`, from the receivers
  // its calls pass (src/infer.mjs, freeThis): `undefined` when every call passes `undefined`;
  // `module` when every call passes one module's exports object (`g.reg(...)`), which compiled
  // code cannot hold, so `this` may only be compared with `undefined` or `null` (inference folds
  // the comparison), directly or through a `var self = this` alias; `param` for values (passed
  // with `f.call(x, ...)`), an explicit first parameter `__this`.
  function receiverMode(fn, s) {
    if (!readsThis(fn) || !types.freeThis(fn)) return undefined;
    const facts = types.receiverFacts(fn, s);
    if (!facts.length) jsFail(fn, '`this` in a function that no prototype holds, used as a value: its receiver depends on how each call makes it');
    if (facts.includes('global')) jsFail(fn, '`this` of a sloppy-mode function called without a receiver is the global object');
    const module = types.moduleOfFunction(fn);
    if (!module.strict && facts.some(fact => !/^(class|record|array|module):/u.test(fact))) {
      jsFail(fn, '`this` of a sloppy-mode function given a primitive, `null` or `undefined` receiver is the global object or a wrapper');
    }
    if (facts.every(fact => fact === 'undefined')) return 'undefined';
    if (facts.every(fact => fact === facts[0] && fact.startsWith('module:'))) return 'module';
    if (facts.some(fact => fact.startsWith('module:'))) jsFail(fn, '`this` may be a module\'s exports object or another value');
    return 'param';
  }
  // The `var x = this;` statements of `fn` whose alias `x` is never assigned again: with a
  // module receiver they are left out, and a read of `x` that is not a folded comparison fails.
  function receiverAliases(fn) {
    const aliases = new Map();
    (function visit(node) {
      if (node !== fn && isFunctionNode(node) && !ts.isArrowFunction(node)) return;
      if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
        const [declaration] = node.declarationList.declarations;
        const symbol = ts.isIdentifier(declaration.name) && checker.getSymbolAtLocation(declaration.name);
        if (symbol && declaration.initializer && strip(declaration.initializer).kind === K.ThisKeyword
            && symbol.declarations.length === 1 && !writesSymbol(fn, symbol)) aliases.set(symbol, node);
      }
      ts.forEachChild(node, visit);
    })(fn);
    return aliases;
  }
  function writesSymbol(fn, symbol) {
    let found = false;
    (function visit(node) {
      if (found) return;
      const target = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) ? node.left
        : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) ? node.operand : undefined;
      if (target && ts.isIdentifier(strip(target)) && checker.getSymbolAtLocation(strip(target)) === symbol) found = true;
      ts.forEachChild(node, visit);
    })(fn);
    return found;
  }
  function asyncPrefix(fn) {
    return fn.modifiers?.some(m => m.kind === K.AsyncKeyword) ? 'async ' : '';
  }
  function emitFunction(fn, out, classRef, typed, name = fn.name.text, visible = true) {
    const prefix = visible ? 'export ' : '';
    const defaults = types.defaultsCopy(fn, env.s, classRef);
    if (defaults) {
      const params = defaults.params.map((type, i) => `arg${i}: ${type ? typed(type, fn, 'defaults argument') : 'boolean'}`);
      const result = typed(types.result(fn, classRef, env.s), fn, 'defaults result');
      const checks = [], entries = [];
      for (const [key, sources] of defaults.fields) {
        if (defaults.assign) {
          // A present undefined overwrites an earlier field. Only absence
          // falls back to the previous source.
          let value, present;
          for (const { index, optional } of sources) {
            const read = `arg${index}.${key}`;
            const own = `Object.prototype.hasOwnProperty.call(arg${index}, ${JSON.stringify(key)})`;
            value = optional && value ? `${own} ? ${read} : ${value}` : read;
            present = !optional || present === true ? true : present ? `${present} || ${own}` : own;
          }
          const entry = `${key}: ${value}`;
          entries.push(present === true ? entry : `...(${present} ? { ${entry} } : {})`);
          continue;
        }
        const values = [];
        for (const { index, maybe } of sources) {
          values.push(`arg${index}.${key}`);
          if (!maybe) break;
        }
        // Null, false, zero and the empty string all stop the search.
        const value = values.reduceRight((fallback, read) => `${read} !== undefined ? ${read} : ${fallback}`);
        const entry = `${key}: ${value}`;
        if (sources.some(source => !source.optional)) entries.push(entry);
        else {
          const flag = 'present' + checks.length;
          const tests = sources.map(({ index }) => `Object.prototype.hasOwnProperty.call(arg${index}, ${JSON.stringify(key)})`);
          checks.push(`const ${flag} = ${tests.join(' || ')};`);
          entries.push(`...(${flag} ? { ${entry} } : {})`);
        }
      }
      out.add(`${prefix}function ${name}(${params.join(', ')}): ${result} { ${checks.join(' ')} return { ${entries.join(', ')} }; }\n`,
        fn.getStart(fn.getSourceFile()));
      return;
    }
    const self = thisClassOf(fn);
    const mode = self ? 'param' : receiverMode(fn, env.s);
    const { params, returns } = signature(fn, classRef, typed);
    if (self) params.unshift(`__this: ${classRef(self)}`);
    else if (mode === 'param') params.unshift(`__this: ${typed(types.receiverType(fn, classRef, env.s), fn, 'the receiver this')}`);
    out.add(`${prefix}${asyncPrefix(fn)}function ${name}(${params.join(', ')}): ${returns} `, fn.getStart(fn.getSourceFile()));
    const saved = env;
    env = { ...env, thisOf: mode ? fn : undefined, thisMode: mode, thisAliases: mode === 'module' ? receiverAliases(fn) : undefined };
    try {
      bodyText(fn, out, classRef, typed, [], returns);
    } finally {
      env = saved;
    }
    out.add('\n');
  }

  // ---- Classes ----
  // The field lists of the object literals that are instances of a class, in source order; the
  // class has one factory per list.
  function recordFactories(info) {
    const factories = recordFactories.cache ??= new Map();
    if (!factories.has(info)) {
      const lists = [];
      for (const module of model.modules.values()) {
        (function visit(node) {
          if (ts.isObjectLiteralExpression(node) && types.recordClass(node) === info) {
            const keys = node.properties.map(property => property.name.text).join(',');
            if (!lists.includes(keys)) lists.push(keys);
          }
          ts.forEachChild(node, visit);
        })(module.source);
      }
      factories.set(info, lists.map(keys => keys ? keys.split(',') : []));
    }
    return factories.get(info);
  }
  function recordFactory(info, node) {
    return `__tsr_record${recordFactories(info).findIndex(keys => keys.join(',') === node.properties.map(property => property.name.text).join(','))}`;
  }

  // A derived constructor function that never calls its non-trivial base constructor.
  function skipsBase(info) {
    if (!info.base || info.superCall) return false;
    for (let current = info.base; current; current = current.base) {
      if (current.decl.parameters.length || current.decl.body.statements.length) return true;
    }
    return false;
  }
  // Whether a class's constructor assigns prototype data of fields moved onto a base.
  function basePrologue(info) {
    return [...info.members].some(([key, member]) => member.kind === 'data'
      && types.declaringClass(info, key) !== info && types.isHoisted(types.declaringClass(info, key), key));
  }
  function emitClass(info, out, classRef, typed) {
    const source = info.decl.getSourceFile();
    // Static values are initialized by the package evaluator. A value it
    // cannot materialize matters only if reachable code reads that property (for the program, by
    // a name that is not one of its own variables or members: `readNames`).
    const failure = info.failures?.find(item => item.staticKey === undefined || liveMember(item.staticKey)
      && (!readNames || packageNames.has(item.staticKey) || readNames.has(item.staticKey)));
    if (failure) jsFail(failure.node, failure.message);
    const at = node => (node.getSourceFile() === source ? node : info.decl).getStart(source);
    const heritage = info.base ? ' extends ' + classValue(info.base, classRef) : info.extendsError ? ' extends Error' : '';
    out.add(`export class ${info.name}${heritage} {\n`, info.decl.getStart(source));
    const assigned = types.definitelyAssigned(info);
    for (const { name, field } of types.indexFields(info)) {
      out.add(`  ${name}Missing: number | undefined = undefined;\n` + indexOperations(name, undefined, field));
    }
    // An array-like hierarchy (`this[i] = node`): numeric index storage, where an index never
    // written reads `undefined`.
    const index = types.indexType(info, classRef);
    if (index) {
      const type = typed(index, info.decl, `index storage of ${info.name}`);
      out.add(`  [index: number]: ${/\bundefined$/u.test(type) ? type : type + ' | undefined'};\n`, info.decl.getStart(source));
    }
    const inherits = (sub, base) => {
      for (let up = sub.base; up; up = up.base) if (up === base) return true;
      return false;
    };
    // A subclass defining a property as an accessor (`Object.defineProperty(Sub.prototype,
    // 'data', { get, set })`) overrides it: the base declares an accessor pair over its own
    // storage, which reads and writes exactly like the field (TypeScript cannot override a field
    // with an accessor).
    const ERROR_MEMBERS = new Set(['name', 'message', 'stack', 'cause']);
    const hasBaseMember = key => {
      for (let up = info.base; up; up = up.base) {
        if (up.members.has(key) || types.ownProperties(up).includes(key)) return true;
        if (up.extendsError && ERROR_MEMBERS.has(key)) return true;
      }
      return Boolean(info.extendsError && ERROR_MEMBERS.has(key));
    };
    const ov = key => hasBaseMember(key) ? 'override ' : '';
    const overridden = key => [...model.classes.values()].some(sub => sub !== info
      && sub.members.get(key)?.kind === 'accessor' && liveMember(key) && inherits(sub, info));
    const accessors = (key, type) => `  ${ov(key)}get ${key}(): ${type} { return this.__tsr_${key}; }\n`
      + `  ${ov(key)}set ${key}(value: ${typed(types.stored(info, key, classRef), info.decl, `property ${info.name}.${key}`)}) `
      + `{ this.__tsr_${key} = value; }\n`;
    for (const { key, field, lookup, params } of types.methodOverrides.get(info) ?? []) {
      if (!liveMember(key)) continue;
      const type = typed(types.property(info, key, classRef), info.decl, 'instance callback ' + key);
      const optType = /(?:^|\| )undefined(?:$| \|)/u.test(type) ? type : `${type} | undefined`;
      const args = params.map((_, i) => 'arg' + i).join(', ');
      out.add(`  ${field}?: ${optType};\n`
        + `  ${lookup}(): ${type} {\n`
        + `    const callback = this.${field};\n`
        + `    if (callback) return callback;\n`
        + `    return (${args}) => this.${key}(${args});\n  }\n`);
    }
    for (const key of types.ownProperties(info)) {
      if (info.members.get(key)?.kind === 'data' || types.isConstructorProperty(info, key)) continue;
      const inferred = types.property(info, key, classRef);
      const type = typed(inferred, info.decl, `property ${info.name}.${key}`);
      if (!assigned.has(key) && overridden(key)) {
        out.add(`  __tsr_${key}: ${type} = undefined ${SET_LATER};\n` + accessors(key, type), info.decl.getStart(source));
        continue;
      }
      out.add(assigned.has(key) ? `  ${ov(key)}${key}: ${type};\n`
        : `  ${ov(key)}${key}: ${type} = ${type === 'number' ? '0' : `undefined ${SET_LATER}`};\n`, info.decl.getStart(source));
    }
    // Prototype data of a field hoisted onto a base class is assigned by the constructor instead
    // (TypeScript classes cannot redeclare the field). That is the same value as long as no base
    // constructor can read it first.
    const prologue = [];
    const movedUp = key => types.declaringClass(info, key) !== info && types.isHoisted(types.declaringClass(info, key), key);
    for (const [key, member] of info.members) {
      if (member.kind !== 'data' || !movedUp(key) || !liveMember(key)) continue;
      for (let up = info.base; up; up = up.base) {
        let reads = false;
        (function visit(node) {
          if (ts.isPropertyAccessExpression(node) && node.name.text === key || node.kind === K.ThisKeyword
              && !(ts.isPropertyAccessExpression(node.parent) && ts.isBinaryExpression(node.parent.parent)
                && node.parent.parent.left === node.parent && node.parent.parent.operatorToken.kind === K.EqualsToken)) reads = true;
          ts.forEachChild(node, visit);
        })(up.decl.body);
        if (reads) jsFail(member.node, `${key} moves to a constructor field, but the base constructor ${up.name} may read it first`);
      }
      let value = member.constant?.text;
      if (value === undefined) {
        const edits = [];
        collectEdits(member.init, edits, classRef, typed);
        const text = new Output(source);
        text.slice(member.init.getStart(source), member.init.end, edits);
        value = text.text;
      }
      prologue.push(` this.${key} = ${value};`);
    }
    for (const [key, member] of info.members) {
      if (member.kind !== 'data' || movedUp(key) || !liveMember(key)) continue;
      const type = typed(types.property(info, key, classRef), member.node, `property ${info.name}.${key}`);
      if (!member.readonly && overridden(key)) {
        emitInitializer(`  __tsr_${key}: ${type} = `, member);
        out.add(accessors(key, type));
        continue;
      }
      emitInitializer(`  ${ov(key)}${member.readonly ? 'readonly ' : ''}${key}: ${type} = `, member);
    }
    for (const [key, member] of info.statics) {
      if (member.kind === 'method' || !liveMember(key)) continue;
      const inferred = types.staticProperty(info, key, classRef);
      // (Kept for its name only, `contentTypes.defaults` of the program: a read of this one would
      // not find it, and fail.)
      if (inferred.error === 'no evidence' && names) continue;
      const type = typed(inferred, member.node, `static ${info.name}.${key}`);
      emitInitializer(`  static ${member.readonly ? 'readonly ' : ''}${key}: ${type} = `, member);
    }
    function emitInitializer(head, member) {
      out.add(head, at(member.node));
      if (member.constant) {
        out.add(member.constant.text + ';\n');
        return;
      }
      const edits = [];
      collectEdits(member.init, edits, classRef, typed);
      out.slice(member.init.getStart(source), member.init.end, edits);
      out.add(';\n');
    }
    // Constructor.
    const ctor = info.decl;
    const { params } = signature(ctor, classRef, typed, { result: false });
    const edits = [];
    // The guard for calls without `new`, which no construction takes (see js-model).
    if (info.factoryGuard) edits.push({ pos: info.factoryGuard.getStart(source), end: info.factoryGuard.end, text: '' });
    if (info.extendsError && !info.base) {
      edits.push({ pos: ctor.body.getStart(source) + 1, end: ctor.body.getStart(source) + 1, text: ' super();' });
    }
    if (info.base && !info.superCall) {
      if (!skipsBase(info)) {
        edits.push({ pos: ctor.body.getStart(source) + 1, end: ctor.body.getStart(source) + 1, text: ' super();' });
      } else {
        // JavaScript never runs the base constructor here: the base skips its own body. A base's
        // prologue (prototype data of fields moved onto a base) still runs: those values are what
        // the instance reads through its prototype chain unless a class below overrides them,
        // whose own prologue then runs later.
        if (info.base.superCall || info.base.extendsError) {
          jsFail(ctor, 'a derived constructor function must call its base constructor (Base.call(this, ...))');
        }
        const args = [...info.base.decl.parameters.map(() => 'undefined'), 'true'];
        edits.push({ pos: ctor.body.getStart(source) + 1, end: ctor.body.getStart(source) + 1, text: ` super(${args.join(', ')});` });
      }
    }
    // A base constructor that a subclass skips takes a flag that skips its body (after the
    // prologue below).
    const skipEdits = [];
    if ([...model.classes.values()].some(sub => sub.base === info && skipsBase(sub))) {
      const statements = ctor.body.statements;
      if (!statements.length) {
        // Nothing to skip.
      } else if (statements.length === 1 && ts.isIfStatement(statements[0]) && !statements[0].elseStatement) {
        // One `if` without `else`: conjoin its condition rather than nest it.
        const condition = statements[0].expression;
        skipEdits.push({ pos: condition.getStart(source), end: condition.getStart(source), text: '__tsr_skipBody === undefined && (' });
        skipEdits.push({ pos: condition.end, end: condition.end, text: ')', after: true });
      } else {
        skipEdits.push({ pos: ctor.body.getStart(source) + 1, end: ctor.body.getStart(source) + 1, text: ' if (__tsr_skipBody === undefined) {', after: true });
        skipEdits.push({ pos: ctor.body.end - 1, end: ctor.body.end - 1, text: '}' });
      }
      params.push('__tsr_skipBody?: boolean | undefined');
    }
    if (info.superCall) {
      const call = info.superCall.call;
      const end = call.arguments.length > 1 ? call.arguments[1].getStart(source) : call.arguments[0].end;
      edits.push({ pos: call.getStart(source), end, text: 'super(' });
    }
    if (prologue.length) {
      const at = info.superCall ? info.superCall.statement.end : ctor.body.getStart(source) + 1;
      edits.push({ pos: at, end: at, text: prologue.join(''), after: true });
    }
    edits.push(...skipEdits);
    out.add(`  constructor(${params.join(', ')}) `, ctor.getStart(source));
    bodyText(ctor, out, classRef, typed, edits);
    out.add('\n');
    for (const [key, member] of info.members) {
      if (!liveMember(key, member)) {
        if (['toString', 'valueOf'].includes(key)) omittedConversions.set(info.module, [...(omittedConversions.get(info.module) ?? []), `${info.name}.${key}`]);
        continue;
      }
      if (member.kind === 'method') emitMethod(key, member.fn, out, classRef, typed, ov(key));
      if (member.kind === 'accessor') {
        // A setter overriding a base class's property takes what the property stores; a getter
        // may narrow its type.
        const owner = info.base && types.declaringClass(info.base, key);
        const overrides = owner && (types.ownProperties(owner).includes(key) || owner.members.get(key)?.kind === 'data');
        const where = owner && [member.node, `property ${owner.name}.${key}`];
        if (member.get) emitAccessor(key, member.get, 'get', out, classRef, typed, undefined, ov(key));
        if (member.set) emitAccessor(key, member.set, 'set', out, classRef, typed, overrides && typed(types.stored(owner, key, classRef), ...where), ov(key));
        else if (member.get && overrides) {
          // A getter alone hides the inherited property's writes: an assignment throws in strict
          // code and does nothing in sloppy code, as JavaScript's [[Set]] finds no setter.
          const strict = moduleOf(member.get).strict || !!ts.findAncestor(member.get.parent, scope => {
            if (!ts.isFunctionLike(scope) || !scope.body || !ts.isBlock(scope.body)) return false;
            for (const statement of scope.body.statements) {
              if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
              if (statement.expression.text === 'use strict') return true;
            }
            return false;
          });
          const type = typed(types.stored(owner, key, classRef), ...where);
          out.add(`  ${ov(key)}set ${key}(_value: ${type}) {${strict
            ? ` throw new TypeError(${JSON.stringify(`Cannot set property ${key} of #<${info.name}> which has only a getter`)}); `
            : ''}}\n`);
        }
      }
    }
    for (const [key, member] of info.statics) {
      if (member.kind === 'method' && liveMember(key, member)) emitMethod(key, member.fn, out, classRef, typed, 'static ');
    }
    // Object literals that are instances of this class: a fresh instance with their fields.
    for (const [index, keys] of recordFactories(info).entries()) {
      const params = keys.map(key => {
        const owner = types.declaringClass(info, key);
        return `${key}: ${typed(types.property(owner, key, classRef), info.decl, `property ${owner.name}.${key}`)}`;
      });
      out.add(`  static __tsr_record${index}(${params.join(', ')}): ${info.name} { const self = new ${info.name}();`
        + keys.map(key => ` self.${key} = ${key};`).join('') + ' return self; }\n', info.decl.getStart(source));
    }
    out.add('}\n');
  }

  function forEachMethod(fn, emit) {
    const formats = types.consumerCopies(fn);
    const copies = formats?.copies ?? types.methodCopies(fn);
    if (!copies) return emit();
    if (formats && liveMember(formats.key)) emit();
    const saved = env;
    try {
      for (const copy of copies.values()) {
        env = { ...saved, s: copy.suffix, copy, method: fn };
        emit(copy);
      }
    } finally {
      env = saved;
    }
  }
  function helperName(method, copy) {
    return copy ? method.name + (copy.tag === undefined ? 'AtArity' + copy.count + (copy.object ?? '') : 'AtTag' + copy.index) : method.name;
  }
  function emitMethod(key, fn, out, classRef, typed, prefix) {
    forEachMethod(fn, copy => emitMethodBody(copy?.key ?? key, fn, out, classRef, typed, prefix));
  }
  function emitMethodBody(key, fn, out, classRef, typed, prefix) {
    if (ts.isArrowFunction(fn) || !ts.isBlock(fn.body)) jsFail(fn, 'prototype methods must be function expressions');
    const { params, returns } = signature(fn, classRef, typed);
    const method = foreignMethods.get(fn);
    if (method && out.source !== fn.getSourceFile()) {
      const args = fn.parameters.slice(0, env.copy?.count).map(parameter => parameter.name.text);
      if (thisClassOf(fn)) args.unshift('this');
      const name = helperName(method, env.copy);
      env.importMethod({ ...method, name });
      out.add(`  ${prefix}${key}(${params.join(', ')}): ${returns} { return ${name}(${args.join(', ')}); }\n`);
      return;
    }
    out.add(`  ${prefix}${asyncPrefix(fn)}${key}(${params.join(', ')}): ${returns} `, fn.getStart(fn.getSourceFile()));
    bodyText(fn, out, classRef, typed, [], returns);
    out.add('\n');
  }

  function emitAccessor(key, fn, which, out, classRef, typed, type, prefix = '') {
    const { params, returns } = signature(fn, classRef, typed, { result: which === 'get' && !type });
    // A setter's parameter is never optional.
    const parameter = fn.parameters[0] && (type ? `${fn.parameters[0].name.text}: ${type}`
      : params[0].replace(/^(\w+)\?: (.*)$/u, '$1: $2 | undefined'));
    out.add(which === 'get' ? `  ${prefix}get ${key}(): ${type ?? returns} ` : `  ${prefix}set ${key}(${parameter ?? ''}) `, fn.getStart(fn.getSourceFile()));
    bodyText(fn, out, classRef, typed);
    out.add('\n');
  }

  // ---- Edits inside function bodies ----
  // The helper running `Array.prototype.filter.call(list, predicate)` or
  // `Array.prototype.indexOf.call(list, item)` on instances of one array-like class hierarchy
  // declared in this module. The predicate or item is a parameter, whose type the helper takes;
  // a predicate declared with one parameter ignores the index and list JavaScript also passes.
  // Whether an array literal initializes a variable used only as `name[index]` reads.
  function onlyElementReads(literal) {
    let holder = literal;
    while (ts.isParenthesizedExpression(holder.parent)) holder = holder.parent;
    const declaration = holder.parent;
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== holder || !ts.isIdentifier(declaration.name)) return false;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    let only = true;
    const scan = node => {
      if (!only) return;
      if (ts.isIdentifier(node) && node !== declaration.name && checker.getSymbolAtLocation(node) === symbol) {
        const read = ts.isElementAccessExpression(node.parent) && node.parent.expression === node && !isWriteTarget(node.parent);
        if (!read) only = false;
      }
      ts.forEachChild(node, scan);
    };
    // Code that is lowered: the reachable declarations of every module.
    for (const module of model.modules.values()) {
      for (const item of module.declarations) {
        if (!reachable.has(item)) continue;
        const nodes = item.kind === 'variable' ? [item.info.init] : [item.info.decl];
        if (item.kind === 'class') {
          for (const member of [...item.info.members.values(), ...item.info.statics.values()]) nodes.push(member.fn, member.init, member.get, member.set);
        }
        for (const node of nodes) if (node) scan(node);
      }
    }
    return only;
  }
  // A module's helper: `String.fromCharCode(...list)` of a typed array of one kind.
  function fromCharCodesHelper(node, kind) {
    const module = [...model.modules.values()].find(candidate => candidate.source === node.getSourceFile());
    const key = JSON.stringify([module.file, 'fromCharCodes', kind]);
    if (!arrayLikeHelpers.has(key)) {
      const name = `fromCharCodes${kind}Builtin${arrayLikeHelpers.size}`;
      arrayLikeHelpers.set(key, { name, module, text: `export function ${name}(list: ${kind === 'Array' ? 'number[]' : kind}): string {
  let text: string = '';
  for (let index: number = 0; index < list.length; index++) text += String.fromCharCode(list[index]!);
  return text;
}
` });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // Function.prototype.apply treats nullish arguments as an empty list,
  // but a primitive string is not an object and cannot supply arguments.
  function codeListHelper(node, spec) {
    const module = moduleOf(node);
    const { array, views, empty, text, shared, convert } = spec;
    const key = JSON.stringify([module.file, 'codeList', spec]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrCodeList' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      for (const global of ['String', ...views, ...(text ? ['TypeError'] : []), ...(convert ? ['Number'] : [])]) {
        const symbol = checker.resolveName(global, module.source, ts.SymbolFlags.Value, false);
        if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, global + ' is shadowed in String.fromCharCode.apply');
      }
      const input = [array, ...views, text && 'string', ...empty].filter(Boolean).join(' | ');
      let code = `function ${name}(value: ${input}): string {\n`;
      const arms = empty.map(base => [`value === ${base}`, 'return ""']);
      if (text) arms.push(['typeof value === "string"', 'throw new TypeError("CreateListFromArrayLike called on non-object")']);
      for (const view of views) {
        const test = view === 'Buffer' ? 'Buffer.isBuffer(value!)' : 'value instanceof ' + view;
        arms.push([test, `return ${fromCharCodesHelper(node, view)}(value)`]);
      }
      if (array) {
        const items = shared ? '.items.slice()' : '';
        const numbers = convert ? '.map(item => Number(item))' : '';
        arms.push([undefined, `return ${fromCharCodesHelper(node, 'Array')}(value${items}${numbers})`]);
      }
      const [, last] = arms.pop();
      for (const [test, action] of arms) code += `  if (${test}) ${action};\n`;
      arrayLikeHelpers.set(key, { module, name, text: code + `  ${last};\n}\n` });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // `target = nothing[k];`, of a value always `undefined` (or `null`), with a target of names only:
  // evaluating the target has no effect, so the statement is the throw.
  function throwsInstead(assignment, s) {
    const pure = target => ts.isIdentifier(target) || ts.isPropertyAccessExpression(target) && pure(strip(target.expression))
      || ts.isElementAccessExpression(target) && pure(strip(target.expression))
        && (ts.isIdentifier(strip(target.argumentExpression)) || ts.isLiteralExpression(strip(target.argumentExpression)))
      || ts.isNonNullExpression(target) && pure(strip(target.expression));
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== K.EqualsToken
        || !ts.isExpressionStatement(assignment.parent) || !pure(strip(assignment.left))) return false;
    const value = strip(assignment.right);
    return ts.isElementAccessExpression(value) && Boolean(types.nothingRead(value, s));
  }
  // A module's helper throwing the TypeError of reading an element of `undefined` or `null`.
  function nothingReadHelper(node, base, statement = false) {
    const module = [...model.modules.values()].find(candidate => candidate.source === node.getSourceFile());
    const key = JSON.stringify([module.file, 'nothingRead', base, statement]);
    if (!arrayLikeHelpers.has(key)) {
      const name = `read${base === 'null' ? 'Null' : 'Undefined'}Builtin${arrayLikeHelpers.size}`;
      arrayLikeHelpers.set(key, { name, module, text: `export function ${name}(key: number | string): ${statement ? 'void' : 'never'} {
  throw new TypeError("Cannot read properties of ${base} (reading '" + String(key) + "')");
}
` });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // A missing callee throws only after all supplied arguments have run. Pass
  // the function value first so an argument cannot replace it before the call.
  function checkedCallHelper(node, ref, classRef, arity) {
    const { node: fn, s, missing } = ref;
    if (arity !== fn.parameters.length || fn.parameters.some(p => p.dotDotDotToken)) return;
    const params = fn.parameters.map(p => types.parameter(p, classRef, s));
    const result = types.result(fn, classRef, s);
    if (params.some(p => p.error) || result.error && result.error !== 'no evidence') return;
    const returns = result.error || result.text === 'undefined' ? 'void' : result.text;
    const args = params.map((_, i) => 'arg' + i);
    const signature = params.map((p, i) => args[i] + ': ' + p.text).join(', ');
    const module = moduleOf(node);
    const label = node.expression.getText();
    const key = JSON.stringify([module.file, 'checkedCall', label, signature, returns, missing]);
    if (!arrayLikeHelpers.has(key)) {
      const symbol = checker.resolveName('TypeError', module.source, ts.SymbolFlags.Value, false);
      if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, 'TypeError is shadowed in a checked call');
      let name = 'tsrCall' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      const type = '((' + signature + ') => ' + returns + ') | ' + missing.join(' | ');
      const text = `function ${name}(fn: ${type}${signature ? ', ' + signature : ''}): ${returns} {
  if (fn == null) throw new TypeError(${JSON.stringify(label + ' is not a function')});
  ${returns === 'void' ? '' : 'return '}fn(${args.join(', ')});
}
`;
      arrayLikeHelpers.set(key, { name, module, text });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // Accessing .call on a missing listener throws before even the first
  // argument runs. Return the checked function, keeping it across argument effects.
  function listenerHelper(node, signature, missing) {
    const module = moduleOf(node);
    const key = JSON.stringify([module.file, 'listener', signature, missing]);
    if (!arrayLikeHelpers.has(key)) {
      const symbol = checker.resolveName('TypeError', module.source, ts.SymbolFlags.Value, false);
      if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, 'TypeError is shadowed in a listener call');
      let name = 'tsrListener' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      let text = `function ${name}(fn: ${signature} | ${missing.join(' | ')}): ${signature} {\n`;
      for (const base of missing) {
        text += `  if (fn === ${base}) throw new TypeError("Cannot read properties of ${base} (reading 'call')");\n`;
      }
      arrayLikeHelpers.set(key, { name, module, text: text + '  return fn;\n}\n' });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function primitiveHelper(node, spec) {
    const module = moduleOf(node);
    const { left, right, operator } = spec;
    const key = JSON.stringify([module.file, 'primitive', spec]);
    if (!arrayLikeHelpers.has(key)) {
      const symbol = checker.resolveName('Number', module.source, ts.SymbolFlags.Value, false);
      if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, 'Number is shadowed in primitive arithmetic');
      let name = 'tsrPrimitive' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      const add = operator === '+';
      const result = add ? 'string | number' : 'boolean';
      let text = `function ${name}(a: ${left.join(' | ')}, b: ${right.join(' | ')}): ${result} {\n`;
      if (add) text += '  if (typeof a === "string" || typeof b === "string") return "" + a + b;\n';
      else if (left.includes('string') && right.includes('string')) {
        text += `  if (typeof a === "string" && typeof b === "string") return a ${operator} b;\n`;
      }
      text += `  return Number(a) ${operator} Number(b);\n}\n`;
      arrayLikeHelpers.set(key, { name, module, text });
    }
    return arrayLikeHelpers.get(key).name;
  }

  // Validate the actual chunks before handing the narrowed list to the host.
  // With inferred totalLength Node reads every length before checking types.
  function flattenHelper(node, spec, typed, classRef) {
    const module = moduleOf(node);
    const item = typed(spec.item, node, 'concat.apply input');
    const result = typed(spec.result, node, 'concat.apply result');
    const row = spec.row && spec.scalar ? classValue(spec.row, classRef) : undefined;
    const key = JSON.stringify([module.file, 'flatten', item, result, row]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrFlatten' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      const append = 'for (const value of part' + (spec.row ? '.items' : '') + ') output.push(value);';
      const test = row ? 'part instanceof ' + row : 'Array.isArray(part)';
      const body = !spec.array ? 'output.push(part);' : !spec.scalar ? append
        : 'if (' + test + ') { ' + append + ' } else output.push(part);';
      const text = `function ${name}(list: Array<${item}>): Array<${result}> {
  const output: Array<${result}> = [];
  for (const part of list) { ${body} }
  return output;
}
`;
      arrayLikeHelpers.set(key, { name, module, text });
    }
    return arrayLikeHelpers.get(key).name;
  }

  function concatHelper(node, spec, typed) {
    const module = moduleOf(node);
    const input = typed(spec.item, node, 'Buffer.concat element');
    const key = JSON.stringify([module.file, 'concat', input, spec.length, spec.wrapper]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrConcat' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      for (const global of ['Buffer', 'Uint8Array', 'TypeError', 'String']) {
        if (checker.resolveName(global, module.source, ts.SymbolFlags.Value, false)?.valueDeclaration?.getSourceFile() === module.source) {
          jsFail(node, global + ' is shadowed in Buffer.concat');
        }
      }
      const checked = spec.views.join(' | ');
      const length = spec.length ? ', total: number | undefined' : '';
      const param = spec.wrapper ? `chunks: ${spec.wrapper}` : `list: Array<${input}>`;
      let code = `function ${name}(${param}${length}): Buffer {\n`;
      if (spec.wrapper) code += '  const list = chunks.items.slice();\n';
      if (spec.bytesOnly) {
        code += '  return Buffer.concat(list, total);\n}\n';
        arrayLikeHelpers.set(key, { module, name, text: code });
        return name;
      }
      if (spec.empty.length) {
        code += '  ' + (spec.length ? 'if (total === undefined) ' : '') + 'for (const part of list) {\n';
        for (const base of spec.empty) {
          code += `    if (part === ${base}) throw new TypeError("Cannot read properties of ${base} (reading 'length')");\n`;
        }
        code += '  }\n';
      }
      code += `  const valid: Array<${checked}> = [];
  let index = 0;
  for (const part of list) {
    const message = 'The "list[' + String(index) + ']" argument must be an instance of Buffer or Uint8Array. Received ';
`;
      for (const base of spec.empty) code += `    if (part === ${base}) throw new TypeError(message + "${base}");\n`;
      if (spec.text) code += `    if (typeof part === "string") {
      const short = part.length > 28 ? part.slice(0, 25) + "..." : part;
      const quoted = short.includes("'") ? '"' + short.replaceAll('"', '\\\\"') + '"' : "'" + short + "'";
      throw new TypeError(message + "type string (" + quoted + ")");
    }
`;
      if (spec.number) code += `    if (typeof part === "number") throw new TypeError(message + "type number (" + (Object.is(part, -0) ? "-0" : String(part)) + ")");\n`;
      if (spec.boolean) code += `    if (typeof part === "boolean") throw new TypeError(message + "type boolean (" + String(part) + ")");\n`;
      const branches = spec.views.map(view => view === 'Buffer' ? 'Buffer.isBuffer(part!)' : 'part! instanceof Uint8Array');
      code += '    ' + branches.map(test => `if (${test}) valid.push(part!);`).join(' else ');
      if (spec.array) code += ' else throw new TypeError(message + "an instance of Array");';
      code += `
    index++;
  }
  return Buffer.concat(valid${spec.length ? ', total' : ''});
}\n`;
      arrayLikeHelpers.set(key, { module, name, text: code });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // Convert non-byte parts only after all parts and the options have
  // evaluated. An option expression can still change a shared source.
  function blobHelper(node, parts, options, typed) {
    const module = moduleOf(node);
    const key = JSON.stringify([module.file, 'blob', parts, options]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrBlob' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name) || parts.some((_, i) => module.source.identifiers.has(name + 'Part' + i))) name += '_';
      let code = '';
      const params = [];
      const values = parts.map((part, i) => {
        const type = typed(part.type, node, 'Blob part');
        const param = 'part' + i;
        params.push(param + ': ' + type);
        const helper = name + 'Part' + i;
        const { empty, primitives, views, array, shared } = part;
        if (!array && !empty.length && !primitives.length && views.length === 1 && ['Blob', 'ArrayBuffer'].includes(views[0])) return param;
        const result = views.length ? 'Uint8Array<ArrayBuffer> | string' : 'string';
        code += `function ${helper}(value: ${type}): ${result} {\n`;
        const arms = empty.map(base => [`value === ${base}`, JSON.stringify(base)]);
        for (const tag of primitives) arms.push([`typeof value === "${tag}"`, tag === 'string' ? 'value' : 'String(value)']);
        for (const view of views) {
          if (view === 'Blob') jsFail(node, 'a Blob part needs a distinct type');
          arms.push([view === 'Buffer' ? 'Buffer.isBuffer(value)' : 'value instanceof ' + view, 'new Uint8Array(value)']);
        }
        if (array) arms.push([undefined, 'value' + (shared ? '.items' : '') + '.join(",")']);
        const [, last] = arms.pop();
        for (const [test, value] of arms) code += `  if (${test}) return ${value};\n`;
        code += `  return ${last};\n}\n`;
        return helper + '(' + param + ')';
      });
      for (const field of options) params.push(field + ': ' + (field === 'type' ? 'string | null | undefined' : 'string | undefined'));
      const config = options.length ? ', { ' + options.map(field => field === 'type' ? 'type: type === undefined ? "" : type === null ? "null" : type' : 'endings: (endings ?? "transparent") as "native" | "transparent"').join(', ') + ' }' : '';
      code += `function ${name}(${params.join(', ')}): Blob {\n  return new Blob([${values.join(', ')}]${config});\n}\n`;
      arrayLikeHelpers.set(key, { module, name, text: code });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // Array indexes are canonical decimal property names. Number(" ") and
  // Number("01") would otherwise incorrectly select elements zero and one.
  function mixedIndexHelper(node) {
    const module = moduleOf(node);
    const key = JSON.stringify([module.file, 'mixedIndex']);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrArrayIndex';
      while (module.source.identifiers.has(name)) name += '_';
      for (const global of ['Number', 'String', 'NaN']) {
        const symbol = checker.resolveName(global, module.source, ts.SymbolFlags.Value, false);
        if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, global + ' is shadowed at a mixed array index');
      }
      const text = `function ${name}(key: number | string | undefined): number {
  if (typeof key === "number") return key;
  if (key === undefined) return NaN;
  const n = Number(key);
  return String(n) === key ? n : NaN;
}
`;
      arrayLikeHelpers.set(key, { module, name, text });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // Evaluate arguments once before dispatch. Buffer.from uses an encoding
  // for strings, while a typed array constructor reads them as lengths.
  function copyInputHelper(node, spec) {
    const module = moduleOf(node);
    const key = JSON.stringify([module.file, 'copyInput', spec]);
    if (!arrayLikeHelpers.has(key)) {
      const { typed, array, views, text, empty, encoding } = spec;
      const copy = typed ? 'new ' + typed : 'Buffer.from';
      let name = 'tsrCopyBytes' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name) || module.source.identifiers.has(name + 'At')) name += '_';
      for (const global of [typed ?? 'Buffer', ...views, ...((!typed || spec.set) && empty.length ? ['TypeError'] : []),
        ...(typed && text && !spec.set || spec.offset ? ['RangeError'] : []), ...(spec.convert || typed && (text || spec.boolean) ? ['Number'] : [])]) {
        const symbol = checker.resolveName(global, module.source, ts.SymbolFlags.Value, false);
        if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, global + ' is shadowed in ' + copy);
      }
      const input = [array, ...views, text && 'string', spec.number && 'number', spec.boolean && 'boolean', ...empty].filter(Boolean).join(' | ');
      const param = encoding ? ', encoding: string | undefined' : spec.offset ? ', offset: number' : '';
      let code = `function ${name}(value: ${input}${param}): ${typed ?? 'Buffer'} {\n`;
      if (spec.offset) code += '  if (offset <= -1) throw new RangeError("offset is out of bounds");\n';
      const arms = [];
      for (const base of empty) {
        if (spec.set) arms.push([`value === ${base}`, 'throw new TypeError("Cannot convert undefined or null to object")']);
        else arms.push([`value === ${base}`, typed ? `return ${copy}(0)` : `throw new TypeError("The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. Received ${base}")`]);
      }
      // Node declarations narrow encoding labels, while host-node.d.ts accepts
      // strings. Use the same encoding parameter as the non-overloaded
      // byteLength and leave validation to Buffer.from at runtime.
      if (spec.set && text) {
        // set() treats a string as an array-like sequence of UTF-16 units.
        arms.push(['typeof value === "string"', `const result = ${copy}(value.length);
    for (let i = 0; i < value.length; i++) result[i] = Number(value.charAt(i));
    return result`]);
      } else if (text && typed) {
        // V8's RangeError names the original string, including leading zeros.
        arms.push(['typeof value === "string"', `const length = Number(value);
    if (length <= -1 || length > 9007199254740991) throw new RangeError("Invalid typed array length: " + value);
    return ${copy}(length)`]);
      } else if (text) arms.push(['typeof value === "string"', `return Buffer.from(value${encoding ? ', encoding as Parameters<typeof Buffer.byteLength>[1]' : ''})`]);
      if (spec.number) arms.push(['typeof value === "number"', `return ${copy}(value)`]);
      if (spec.boolean) arms.push(['typeof value === "boolean"', `return ${copy}(Number(value))`]);
      for (const view of views) {
        arms.push([view === 'Buffer' ? 'Buffer.isBuffer(value!)' : 'value instanceof ' + view, `return ${copy}(value)`]);
      }
      if (array) {
        const items = spec.shared ? '.items.slice()' : '';
        const convert = spec.convert ? '.map(item => Number(item))' : '';
        arms.push([undefined, `return ${copy}(value${items}${convert})`]);
      }
      const [, last] = arms.pop();
      for (const [test, action] of arms) code += `  if (${test}) { ${action}; }\n`;
      code += `  ${last};\n}\n`;
      if (spec.passTarget) {
        // The offset may mutate the source. Pass all three arguments before
        // making a snapshot, and use the same offset for validation and set.
        code += `function ${name}At(target: ${typed}, value: ${input}, offset: number): void {
  target.set(${name}(value${spec.offset ? ', offset' : ''}), offset);
}\n`;
      }
      arrayLikeHelpers.set(key, { module, name, text: code });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function recordOperandHelper(node, spec, typed) {
    const module = moduleOf(node);
    const input = typed(spec.input, node, 'mixed record operand');
    const key = JSON.stringify([module.file, 'recordOperand', input, spec.number]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrRecordOperand' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      for (const global of spec.number ? ['Number', 'NaN'] : []) {
        const symbol = checker.resolveName(global, module.source, ts.SymbolFlags.Value, false);
        if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, global + ' is shadowed at a numeric conversion');
      }
      const output = spec.number ? 'number' : [...new Set(['string', ...spec.primitives, ...spec.empty])].join(' | ');
      let code = `function ${name}(value: ${input}): ${output} {\n`;
      for (const base of spec.empty) {
        if (!spec.number && base === 'undefined') continue;
        const result = spec.number ? base === 'null' ? '0' : 'NaN' : base;
        code += `  if (value === ${base}) return ${result};\n`;
      }
      for (const type of spec.primitives) {
        code += `  if (typeof value === "${type}") return ${spec.number ? 'Number(value)' : 'value'};\n`;
      }
      code += spec.number ? '  return NaN;\n' : spec.empty.includes('undefined')
        ? '  return value === undefined ? undefined : "[object Object]";\n' : '  return "[object Object]";\n';
      arrayLikeHelpers.set(key, { module, name, text: code + '}\n' });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function mixedFieldHelper(node, spec, typed) {
    const module = moduleOf(node);
    const field = node.name.text;
    const input = typed(spec.input, node, 'mixed record receiver');
    const output = typed(spec.output, node, 'mixed record field');
    const key = JSON.stringify([module.file, 'mixedField', field, input, output]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrReadField' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      let code = `function ${name}(value: ${input}): ${output} {\n`;
      if (spec.empty.length && checker.resolveName('TypeError', module.source, ts.SymbolFlags.Value, false)
          ?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, 'TypeError is shadowed in a mixed record read');
      for (const base of spec.empty) {
        code += `  if (value === ${base}) throw new TypeError("Cannot read properties of ${base} (reading '${field}')");\n`;
      }
      code += `  return typeof value === "object" ? value.${field} : undefined;\n}\n`;
      arrayLikeHelpers.set(key, { module, name, text: code });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // The ordinary array is a shared handle. Read its storage only after
  // evaluating the index, since the index expression can mutate an alias.
  function mixedReadHelper(node, spec) {
    const module = moduleOf(node);
    const { array, views, text, indexed, empty } = spec;
    const key = JSON.stringify([module.file, 'mixedRead', spec]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrReadArray' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      const input = [...(array ? [array] : []), ...views, ...(text ? ['string'] : []), ...empty].join(' | ');
      const read = indexed ? '[index]' : spec.byteLength ? '.byteLength' : '.length';
      const result = spec.byteLength ? 'number | undefined' : indexed ? spec.result : 'number';
      let code = `function ${name}(value: ${input}${indexed ? ', index: number' : ''}): ${result} {\n`;
      const globals = [...views, ...(empty.length ? ['TypeError', ...(indexed ? ['String'] : [])] : [])];
      for (const global of globals) {
        const symbol = checker.resolveName(global, module.source, ts.SymbolFlags.Value, false);
        if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, global + ' is shadowed in a mixed array read');
      }
      for (const base of empty) {
        const key = indexed ? '" + String(index) + "' : read.slice(1);
        code += `  if (value === ${base}) throw new TypeError("Cannot read properties of ${base} (reading '${key}')");\n`;
      }
      if (text) code += `  if (typeof value === "string") return ${spec.byteLength ? 'undefined' : 'value' + read};\n`;
      for (const view of array ? views : views.slice(0, -1)) {
        const test = view === 'Buffer' ? 'Buffer.isBuffer(value)' : 'value instanceof ' + view;
        code += `  if (${test}) return value${read};\n`;
      }
      const fallback = spec.byteLength ? 'undefined' : `value${spec.shared ? '.items' : ''}${read}`;
      arrayLikeHelpers.set(key, { module, name, text: code + `  return ${fallback};\n}\n` });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function mixedStoreHelper(node, spec) {
    const module = moduleOf(node);
    const { array, views, text, empty } = spec;
    const strict = module.strict || !!ts.findAncestor(node, scope => {
      if (ts.isClassLike(scope)) return true;
      if (!ts.isFunctionLike(scope) || !scope.body || !ts.isBlock(scope.body)) return false;
      for (const statement of scope.body.statements) {
        if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
        if (statement.expression.text === 'use strict') return true;
      }
      return false;
    });
    const key = JSON.stringify([module.file, 'mixedStore', spec, strict]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrStoreArray' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      for (const global of [...views, 'String', 'TypeError', 'Number']) {
        const symbol = checker.resolveName(global, module.source, ts.SymbolFlags.Value, false);
        if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, global + ' is shadowed in a mixed array write');
      }
      const input = [...(array ? [array] : []), ...views, ...(text ? ['string'] : []), ...empty].join(' | ');
      let code = `function ${name}(value: ${input}, index: number, item: number): number {\n`;
      for (const base of empty) {
        code += `  if (value === ${base}) throw new TypeError("Cannot set properties of ${base} (setting '" + String(index) + "')");\n`;
      }
      if (text) code += strict ? `  if (typeof value === "string") {
    if (Number.isInteger(index) && index >= 0 && index < value.length) {
      throw new TypeError("Cannot assign to read only property '" + String(index) + "' of string '" + value + "'");
    }
    throw new TypeError("Cannot create property '" + String(index) + "' on string '" + value + "'");
  }
` : '  if (typeof value === "string") return item;\n';
      for (const view of array ? views : views.slice(0, -1)) {
        const test = view === 'Buffer' ? 'Buffer.isBuffer(value)' : 'value instanceof ' + view;
        code += `  if (${test}) { value[index] = item; return item; }\n`;
      }
      code += `  value${spec.shared ? '.items' : ''}[index] = item;\n  return item;\n}\n`;
      arrayLikeHelpers.set(key, { module, name, text: code });
    }
    return arrayLikeHelpers.get(key).name;
  }
  // Property lookup on a nullish receiver fails before argument evaluation.
  // Calling an absent method on a present receiver fails afterwards.
  function readerHelper(node, spec, typed, classRef) {
    const module = moduleOf(node);
    const { key: method, views, empty, array, wrapper, bounds, search, stringElements } = spec;
    // A Buffer also passes instanceof Uint8Array, so dispatch it first.
    const typedViews = views.filter(view => view !== 'Buffer');
    const input = typed(spec.input, node, method + ' receiver');
    const arity = node.arguments.length;
    const label = strip(node.expression).getText();
    const key = JSON.stringify([module.file, method, input, empty, bounds, label]);
    if (!arrayLikeHelpers.has(key)) {
      const slice = method === 'slice';
      const stringOnly = method === 'charCodeAt' || method === 'substring';
      const checked = !slice && (stringOnly ? array || views.length : array || spec.text);
      const globals = [...views, ...(checked || empty.length ? ['TypeError'] : [])];
      if (!search && method !== 'toString' && bounds.some(types => types.some(t => t !== 'number'))) globals.push('Number');
      for (const global of globals) {
        const symbol = checker.resolveName(global, module.source, ts.SymbolFlags.Value, false);
        if (symbol?.valueDeclaration?.getSourceFile() === module.source) {
          jsFail(node, global + ' is shadowed where a mixed ' + method + ' call needs the built-in');
        }
      }
      let name = 'tsrReader' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name) || module.source.identifiers.has(name + 'Receiver')) name += '_';
      const present = empty.length ? name + 'Receiver' : undefined;
      let text = '';
      if (present) {
        text += `function ${present}(value: ${[input, ...empty].join(' | ')}): ${input} {\n`;
        for (const base of empty) {
          text += `  if (value === ${base}) throw new TypeError("Cannot read properties of ${base} (reading '${method}')");\n`;
        }
        text += '  return value;\n}\n';
      }
      if (method === 'toString') {
        // String and array receivers ignore all arguments. A Buffer uses
        // the encoding and byte range after evaluating every argument.
        const args = ['encoding', 'start', 'end'].slice(0, arity);
        const params = args.map((arg, i) => arg + ': ' + bounds[i].join(' | '));
        text += `function ${name}(${['value: ' + input, ...params].join(', ')}): string {\n`;
        const arms = [];
        if (spec.text) arms.push(['typeof value === "string"', 'value']);
        if (views.includes('Buffer')) {
          if (args.length) args[0] = 'encoding as Parameters<typeof Buffer.byteLength>[1]';
          arms.push(['Buffer.isBuffer(value)', `value.toString(${args.join(', ')})`]);
        }
        for (const view of typedViews) arms.push(['value instanceof ' + view, 'value.join(",")']);
        if (array) arms.push([undefined, wrapper ? 'value.items.join(",")' : 'value.join(",")']);
        const [, last] = arms.pop();
        for (const [test, result] of arms) text += `  if (${test}) return ${result};\n`;
        const helper = { name, module, present, text: text + `  return ${last};\n}\n` };
        arrayLikeHelpers.set(key, helper);
        return helper;
      }
      if (search) {
        const result = method === 'includes' ? 'boolean' : 'number';
        const miss = result === 'boolean' ? 'false' : '-1';
        const invoke = '.' + method + '(needle)';
        text += `function ${name}(value: ${input}, needle: string): ${result} {\n`;
        text += `  if (typeof value === "string") return value${invoke};\n`;
        if (views.includes('Buffer')) text += `  if (Buffer.isBuffer(value)) return value${invoke};\n`;
        // A string cannot match a numeric typed array element. Buffer
        // instead searches a UTF-8 byte sequence and returns byte offsets.
        if (stringElements) {
          for (const view of typedViews) text += `  if (value instanceof ${view}) return ${miss};\n`;
          text += `  return value${wrapper ? '.items' : ''}${invoke};\n`;
        } else text += `  return ${miss};\n`;
        const helper = { name, module, present, text: text + '}\n' };
        arrayLikeHelpers.set(key, helper);
        return helper;
      }
      const args = ['start', 'end'].slice(0, arity);
      const params = ['value: ' + input, ...args.map((arg, i) => arg + ': ' + bounds[i].join(' | '))];
      const result = slice ? input : stringOnly ? method === 'charCodeAt' ? 'number' : 'string' : views.join(' | ');
      text += `function ${name}(${params.join(', ')}): ${result} {\n`;
      // Keep the arguments as values until after lookup. An undefined
      // end means the full length, while null converts to zero.
      const invoke = receiver => '.' + method + '(' + args.map((arg, i) => {
        const types = bounds[i];
        if (types.length === 1 && types[0] === 'number') return arg;
        if (i === 1 && types.includes('undefined')) {
          return types.length === 1 ? receiver + '.length' : 'end === undefined ? ' + receiver + '.length : Number(end)';
        }
        return 'Number(' + arg + ')';
      }).join(', ') + ')';
      const call = 'return value' + invoke('value') + ';\n';
      if (spec.text && (slice || stringOnly) && (array || views.length)) text += '  if (typeof value === "string") ' + call;
      if (!stringOnly) {
        if (views.includes('Buffer') && (views.length > 1 || checked || array)) text += '  if (Buffer.isBuffer(value)) ' + call;
        for (const view of checked || array ? typedViews : typedViews.slice(0, -1)) {
          text += `  if (value instanceof ${view}) ` + call;
        }
      }
      if (checked) text += '  throw new TypeError(' + JSON.stringify(label + ' is not a function') + ');\n';
      else if (slice && wrapper) text += `  return new ${classValue(wrapper, classRef)}(value.items${invoke('value.items')});\n`;
      else text += '  ' + call;
      arrayLikeHelpers.set(key, { name, module, present, text: text + '}\n' });
    }
    return arrayLikeHelpers.get(key);
  }
  // Retain the original view, key and value across evaluation of the RHS.
  function compoundHelper(node, kind, op) {
    const module = moduleOf(node);
    const key = JSON.stringify([module.file, 'compound', kind, op]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrUpdate' + kind + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name) || module.source.identifiers.has(name + 'Read')) name += '_';
      const snapshot = `{ list: ${kind}, index: number, old: number }`;
      arrayLikeHelpers.set(key, { name, module, text: `function ${name}Read(list: ${kind}, index: number): ${snapshot} {
  return { list, index, old: list[index] ?? NaN };
}
function ${name}(target: ${snapshot}, rhs: number): number {
  const result = target.old ${op} rhs;
  target.list[target.index] = result;
  return result;
}
` });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function previousNumberHelper(node) {
    const module = moduleOf(node);
    const key = JSON.stringify([module.file, 'previousNumber']);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrPreviousNumber' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      arrayLikeHelpers.set(key, { name, module, text:
        `function ${name}(old: number, _next: number | undefined): number { return old; }\n` });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function indexOperations(name, kind, field) {
    const prefix = field ? '  ' : '';
    const define = field ? name : 'function ' + name;
    const state = field ? '' : `state: ${name}, `;
    const param = field ? '' : `, list: ${kind}`;
    const list = field ? 'this.' + field : 'list';
    const missing = field ? 'this.' + name + 'Missing' : 'state.missing';
    const update = field ? 'this.' + name : name;
    const args = field ? '' : 'state, ';
    const tail = field ? '' : ', list';
    return `${define}Read(${state}key: number | undefined${param}): number | undefined {
  return key === undefined ? ${missing} : ${list}[key];
}
${define}Write(${state}key: number | undefined, value: number${param}): number {
  if (key === undefined) ${missing} = value;
  else ${list}[key] = value;
  return value;
}
${define}Step(${state}key: number | undefined, delta: number, prefix: boolean${param}): number {
  const old = ${update}Read(${args}key${tail}) ?? NaN;
  ${update}Write(${args}key, old + delta${tail});
  return prefix ? old + delta : old;
}`.replace(/^/gmu, prefix) + '\n';
  }
  // A private numeric array with arbitrary keys can grow past its end.
  // Track holes by absence and keep named properties out of the length.
  function numericTable({ decl, sized }) {
    const module = moduleOf(decl);
    const key = JSON.stringify([module.file, 'numericTable', sized]);
    if (!arrayLikeHelpers.has(key)) {
      for (const global of ['String', 'Object', 'RangeError', 'NaN']) {
        if (checker.resolveName(global, module.source, ts.SymbolFlags.Value, false)?.valueDeclaration?.getSourceFile() === module.source) {
          jsFail(decl, global + ' is shadowed in a numeric array update');
        }
      }
      let name = 'tsrNumericTable' + arrayLikeHelpers.size;
      while (module.source.identifiers.has(name)) name += '_';
      const init = sized ? `constructor(size: number) {
    if (size !== (size >>> 0)) throw new RangeError("Invalid array length");
    this.length = size >>> 0;
  }` : `constructor(values: number[]) {
    this.length = values.length;
    for (let i = 0; i < values.length; i++) this.items[String(i)] = values[i]!;
  }`;
      const text = `class ${name} {
  items: Record<string, number> = Object.create(null);
  length: number;
  ${init}
  Read(key: number | undefined): number | undefined {
    return this.items[String(key)];
  }
  Write(key: number | undefined, value: number): number {
    this.items[String(key)] = value;
    if (key !== undefined && key >= this.length && key < 4294967295 && key === (key >>> 0)) this.length = key + 1;
    return value;
  }
  Step(key: number | undefined, delta: number, prefix: boolean): number {
    const old = this.Read(key) ?? NaN;
    this.Write(key, old + delta);
    return prefix ? old + delta : old;
  }
}
`;
      arrayLikeHelpers.set(key, { name, module, text });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function indexHelper(spec) {
    const { decl, kind } = spec;
    const module = moduleOf(decl);
    const key = JSON.stringify([module.file, 'optionalIndex', decl.pos, kind]);
    if (!arrayLikeHelpers.has(key)) {
      let name = 'tsrIndex' + arrayLikeHelpers.size;
      while (['', 'State', 'Read', 'Write', 'Step'].some(s => module.source.identifiers.has(name + s))) name += '_';
      const text = `class ${name} { missing: number | undefined = undefined; }\n` + indexOperations(name, kind);
      arrayLikeHelpers.set(key, { name, module, text });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function incrementHelper(node, kind) {
    const module = [...model.modules.values()].find(candidate => candidate.source === node.getSourceFile());
    const key = JSON.stringify([module.file, 'increment', kind]);
    if (!arrayLikeHelpers.has(key)) {
      const name = `increment${kind}Builtin${arrayLikeHelpers.size}`;
      arrayLikeHelpers.set(key, { name, module, text: `export function ${name}(list: ${kind}, index: number, delta: number, prefix: boolean): number {
  const old: number = list[index] ?? NaN;
  list[index] = old + delta;
  return prefix ? old + delta : old;
}
` });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function storeHelper(node, { kind, missing, type = 'number' }) {
    const module = [...model.modules.values()].find(candidate => candidate.source === node.getSourceFile());
    const key = JSON.stringify([module.file, 'store', kind, missing, type]);
    if (!arrayLikeHelpers.has(key)) {
      let name = `store${kind}Builtin${arrayLikeHelpers.size}`;
      while (module.source.identifiers.has(name)) name += '_';
      const receiver = [kind, ...missing].join(' | ');
      const convert = type !== 'number';
      for (const global of [...(convert ? ['Number'] : []), ...(missing.length ? ['TypeError', 'String'] : [])]) {
        const symbol = checker.resolveName(global, module.source, ts.SymbolFlags.Value, false);
        if (symbol?.valueDeclaration?.getSourceFile() === module.source) jsFail(node, global + ' is shadowed in a typed array write');
      }
      const checks = missing.map(base =>
        `  if (list === ${base}) throw new TypeError("Cannot set properties of ${base} (setting '" + String(index) + "')");\n`).join('');
      arrayLikeHelpers.set(key, { name, module, text: `export function ${name}(list: ${receiver}, index: number, value: ${type}): ${type} {
${checks}  list[index] = ${convert ? 'Number(value)' : 'value'};
  return value;
}
` });
    }
    return arrayLikeHelpers.get(key).name;
  }
  function arrayLikeHelper(node, classRef, typed) {
    const method = arrayPrototypeCall(node, types.builtinAlias);
    if (method !== 'filter' && method !== 'indexOf' && method !== 'find' || node.arguments.length !== 2) return undefined;
    const roots = types.arrayLikeCall(node, env.s);
    if (roots?.length !== 1) return undefined;
    const [root] = roots;
    // The helper goes into the calling module, naming the class as that module does.
    const module = [...model.modules.values()].find(candidate => candidate.source === node.getSourceFile());
    const rootName = classRef(root);
    const argument = strip(node.arguments[1]);
    const parameter = ts.isIdentifier(argument) && model.valueAt(argument)?.valueDeclaration;
    if (!parameter || !ts.isParameter(parameter)) return undefined;
    const inferred = types.indexType(root, classRef);
    if (!inferred) return undefined;
    const element = typed(inferred, node, `index storage of ${root.name}`);
    const given = typed(types.parameter(parameter, classRef, env.s), parameter, 'parameter ' + parameter.name.getText());
    const name = `${method}${root.name}Builtin${arrayLikeHelpers.size}`;
    const listType = rootName;
    const elements = element.includes('|') ? `(${element})[]` : `${element}[]`;
    const read = /\bundefined$/u.test(element) ? 'list[index]' : 'list[index]!';
    // `find` reads every index below `length` (a missing one is \`undefined\`, which the read asserts).
    const text = method === 'find' ? `export function ${name}(list: ${listType}, predicate: ${given}): ${element} | undefined {
  const length = list.length ?? 0;
  for (let index = 0; index < length; index++) {
    const value: ${element} = ${read};
    if (predicate(value)) return value;
  }
  return undefined;
}
` : method === 'filter' ? `export function ${name}(list: ${listType}, predicate: ${given}): ${elements} {
  const found: ${elements} = [];
  const length = list.length ?? 0;
  for (let index = 0; index < length; index++) {
    if (index in list) {
      const value: ${element} = ${read};
      if (predicate(value)) found.push(value);
    }
  }
  return found;
}
` : `export function ${name}(list: ${listType}, item: ${given}): number {
  const length = list.length ?? 0;
  for (let index = 0; index < length; index++) {
    if (index in list && list[index] === item) return index;
  }
  return -1;
}
`;
    const key = `${module.file}|${root.name}|${method}|${given}`;
    if (!arrayLikeHelpers.has(key)) arrayLikeHelpers.set(key, { name, module, text });
    return arrayLikeHelpers.get(key).name;
  }

  // Names, `this`, property reads and `||` / `&&` of them: evaluating it has no effect.
  function isPureRead(node) {
    node = strip(node);
    if (ts.isIdentifier(node) || node.kind === K.ThisKeyword) return true;
    if (ts.isPropertyAccessExpression(node)) return isPureRead(node.expression);
    return ts.isBinaryExpression(node) && [K.BarBarToken, K.AmpersandAmpersandToken].includes(node.operatorToken.kind)
      && isPureRead(node.left) && isPureRead(node.right);
  }
  function readsArguments(fn) {
    let found = false;
    (function visit(node) {
      if (ts.isIdentifier(node) && node.text === 'arguments') found = true;
      if (node === fn || !isFunctionNode(node) || ts.isArrowFunction(node)) ts.forEachChild(node, visit);
    })(fn);
    return found;
  }
  function extraArgumentName(fn, i) {
    let name = '__arg' + i;
    while (fn.getText().includes(name)) name = '_' + name;
    return name;
  }
  // Effect free, or a read of a property that no package class member (accessor) can serve.
  function readOnly(node) {
    node = strip(node);
    if (ts.isPropertyAccessExpression(node)) return !node.questionDotToken && !types.mayReachMember(node) && readOnly(node.expression);
    return effectFree(node);
  }
  function impliedComparison(node) {
    const strict = [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind);
    for (const [access, other] of [[strip(node.left), strip(node.right)], [strip(node.right), strip(node.left)]]) {
      if (!ts.isPropertyAccessExpression(access) || !ts.isIdentifier(access.expression) || access.questionDotToken) continue;
      if (!(ts.isLiteralExpression(other) || ts.isIdentifier(other) || ts.isPropertyAccessExpression(other))) continue;
      const constant = types.constantValue(other);
      if (!constant) continue;
      const { value } = constant;
      const info = types.impliedClass(access, value, strict, env.s);
      if (info) return { access, info };
    }
    return undefined;
  }
  // An expression whose evaluation has no effect and cannot throw: names, literals, `typeof`,
  // `!`, `&&`, `||` and strict comparisons of such, and `==` / `!=` with a string literal
  // operand that is compared with a `typeof`.
  function effectFree(node) {
    node = strip(node);
    if (ts.isIdentifier(node) || ts.isLiteralExpression(node) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(node.kind)) return true;
    if (ts.isTypeOfExpression(node)) return ts.isIdentifier(strip(node.expression));
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) return effectFree(node.operand);
    if (!ts.isBinaryExpression(node)) return false;
    const kind = node.operatorToken.kind;
    if ([K.AmpersandAmpersandToken, K.BarBarToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(kind)) {
      return effectFree(node.left) && effectFree(node.right);
    }
    if (kind === K.EqualsEqualsToken || kind === K.ExclamationEqualsToken) {
      const [a, b] = [strip(node.left), strip(node.right)];
      return ts.isTypeOfExpression(a) && ts.isStringLiteral(b) || ts.isTypeOfExpression(b) && ts.isStringLiteral(a) ? effectFree(a) && effectFree(b) : false;
    }
    return false;
  }
  // A local variable of a function named like a module-level variable of its file (fflate's
  // `fl` of `zlh` and its table `fl`): the compiler rejects the shadowing (Rust would read
  // the name in a pattern as the module constant), so the local gets a fresh name.
  var topNames, localNames;
  function localName(symbol) {
    topNames ??= new Map();
    localNames ??= new Map();
    if (!symbol) return undefined;
    if (localNames.has(symbol)) return localNames.get(symbol);
    let renamed;
    const declaration = symbol.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
        && ts.findAncestor(declaration.parent, isFunctionNode)) {
      const file = declaration.getSourceFile();
      if (!topNames.has(file)) {
        const names = new Set();
        for (const statement of file.statements) {
          if (ts.isVariableStatement(statement)) {
            for (const item of statement.declarationList.declarations) if (ts.isIdentifier(item.name)) names.add(item.name.text);
          }
        }
        topNames.set(file, names);
      }
      const names = topNames.get(file);
      const name = declaration.name.text;
      if (names.has(name)) {
        const fn = ts.findAncestor(declaration.parent, isFunctionNode);
        const used = new Set();
        (function visit(node) {
          if (ts.isIdentifier(node)) used.add(node.text);
          ts.forEachChild(node, visit);
        })(fn);
        let index = 1;
        while (names.has(`${name}_${index}`) || used.has(`${name}_${index}`)) index++;
        renamed = `${name}_${index}`;
      }
    }
    localNames.set(symbol, renamed);
    return renamed;
  }
  // The parameter name of the argument a shuffling prologue retypes (see shuffledParameters),
  // free in its file.
  var argumentNames;
  function argumentName(parameter) {
    argumentNames ??= new Map();
    if (!argumentNames.has(parameter)) {
      const used = parameter.getSourceFile().identifiers;
      let name = parameter.name.text + 'Argument';
      while (used.has(name)) name += 'X';
      argumentNames.set(parameter, name);
    }
    return argumentNames.get(parameter);
  }
  function shuffled(parameter) {
    return ts.isParameter(parameter) && ts.isIdentifier(parameter.name) && shuffledParameters(checker, parameter.parent).has(parameter);
  }
  // A read of the argument itself (in the prologue) names it.
  function shuffledArgument(symbol, node) {
    const parameter = symbol?.valueDeclaration;
    if (!parameter || !shuffled(parameter) || node === parameter.name || shuffledBinding(checker, symbol, node)) return undefined;
    return argumentName(parameter);
  }
  // Whether the value of `node` is only tested for truthiness: a condition, an operand of `!`,
  // or an operand of `&&` / `||` that is itself tested.
  function inTest(node) {
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    if (ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken) return true;
    if ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === outer) return true;
    if ((ts.isConditionalExpression(parent) || ts.isForStatement(parent)) && parent.condition === outer) return true;
    if (ts.isBinaryExpression(parent) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(parent.operatorToken.kind)) {
      return parent.left === outer && parent.operatorToken.kind === K.AmpersandAmpersandToken || inTest(parent);
    }
    return false;
  }
  function collectEdits(root, edits, classRef, typed) {
    const source = root.getSourceFile();
    const chained = [];
    const localChains = [];
    const splitArguments = [];
    const mixedReceivers = new Set();
    function receiverName(fn) {
      let name = 'tsrCallbackThis' + fn.pos;
      while (source.identifiers.has(name)) name += '_';
      return name;
    }
    (function visit(node) {
      if (model.loadedValues.has(node)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: model.loadedValues.get(node) });
        return;
      }
      // JS can return a void call on one path and a value on another.
      // Make the undefined result explicit without discarding the call.
      if (ts.isReturnStatement(node) && types.isVoidReturn(node, env.s)) {
        const pos = node.expression.getStart(source);
        edits.push({ pos, end: pos, text: 'void ' });
      }
      // A void call tested for truthiness (`callback(n) ? a : b`) always evaluates to undefined (falsy).
      if (ts.isCallExpression(node) && inTest(node) && types.isVoidCall(node, env.s)) {
        const start = node.getStart(source);
        edits.push({ pos: start, end: start, text: '(' });
        edits.push({ pos: node.end, end: node.end, text: ', false)', after: true, outermost: true });
      }
      // A computed class property write whose key resolves to a single identifier (`object['$$' + key] = value`).
      if (ts.isElementAccessExpression(node) && types.fixedPropertyKey(node, env.s)) {
        const key = types.fixedPropertyKey(node, env.s);
        visit(node.expression);
        edits.push({ pos: node.expression.end, end: node.end, text: '.' + key });
        return;
      }
      const operand = ts.isExpression(node) && types.recordOperand(node, env.s, classRef);
      if (operand) {
        const helper = recordOperandHelper(node, operand, typed);
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: helper + '(' });
        edits.push({ pos: node.end, end: node.end, text: ')', after: true, outermost: true });
      }
      const parts = ts.isNewExpression(node) && types.blobParts(node, env.s, classRef);
      if (parts) {
        const [list, options] = node.arguments;
        const fields = options ? strip(options).properties : [];
        if (fields && fields.every(p => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && ts.isIdentifier(p.name)
            && ['type', 'endings'].includes(p.name.text))) {
          const helper = blobHelper(node, parts, fields.map(p => p.name.text), typed);
          const inputs = [...strip(list).elements, ...fields.map(p => p.initializer ?? p.name)];
          let pos = node.getStart(source);
          for (const [i, input] of inputs.entries()) {
            edits.push({ pos, end: input.getStart(source), text: i ? ', ' : helper + '(', after: i > 0 });
            mixedReceivers.add(input);
            visit(input);
            pos = input.end;
          }
          edits.push({ pos, end: node.end, text: ')', after: true });
          return;
        }
      }
      const reader = ts.isCallExpression(node) && types.readerCall(node, env.s, classRef);
      if (reader) {
        const { name, present } = readerHelper(node, reader, typed, classRef);
        const receiver = strip(node.expression).expression;
        edits.push({ pos: node.getStart(source), end: receiver.getStart(source), text: name + '(' + (present ? present + '(' : '') });
        visit(receiver);
        const args = node.arguments;
        edits.push({ pos: receiver.end, end: args.length ? args[0].getStart(source) : node.end,
          text: (present ? ')' : '') + (args.length ? ', ' : ')'), after: true });
        for (const argument of args) visit(argument);
        return;
      }
      const override = types.overrideAccess.get(node);
      if (override) {
        edits.push({ pos: node.name.getStart(source), end: node.name.end, text: override });
      }
      // (A handle stands for the array or object it holds.)
      const kind = ts.isCallExpression(node) && types.kindTest(node, env.s);
      if (kind) {
        const arg = strip(node.arguments[0]);
        if (!ts.isIdentifier(arg)) jsFail(arg, 'the kind of a value that may be a shared array or something else can only be read from a name');
        const held = `${arg.text} instanceof ${classValue(kind.wrapper, classRef)}`;
        if (kind.listTest) edits.push({ pos: node.getStart(source), end: node.end, text: `(${kind.array ? held : 'false'})` });
        else {
          edits.push({ pos: node.getStart(source), end: node.getStart(source), text: `(${held} ? "[object ${kind.array ? 'Array' : 'Object'}]" : ` });
          edits.push({ pos: node.end, end: node.end, text: ')', after: true });
          mixedReceivers.add(node.arguments[0]);
          mixedReceivers.add(arg);
          visit(node.expression);
        }
        return;
      }
      if (types.emptied.has(node)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: '{}' });
        return;
      }
      if (types.resetValues.has(node)) {
        const pos = node.getStart(source);
        if (ts.isArrayLiteralExpression(node)) {
          edits.push({ pos, end: node.end, text: '{ array: true, entries: {} }' });
          return;
        }
        edits.push({ pos, end: pos, text: '{ array: false, entries: ' });
        edits.push({ pos: node.end, end: node.end, text: ' }', after: true });
      }
      if (types.resetReads.has(node)) {
        edits.push({ pos: node.end, end: node.end, text: '.entries', after: true });
      }
      if (types.resetTests.has(node)) {
        const field = node.arguments[0];
        edits.push({ pos: node.getStart(source), end: field.getStart(source), text: '' });
        edits.push({ pos: field.end, end: node.end, text: '.array' });
        visit(field);
        return;
      }
      // JavaScript catch parameters can be read without an instanceof
      // guard. Keep their dynamic type when checking the generated module.
      if (ts.isCatchClause(node) && node.variableDeclaration && ts.isIdentifier(node.variableDeclaration.name)) {
        const pos = node.variableDeclaration.name.end;
        edits.push({ pos, end: pos, text: ': any', after: true });
      }
      const missing = types.referenceError(node);
      if (missing && !types.isDead(node, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.end,
          text: `throw new ReferenceError(${JSON.stringify(missing + ' is not defined')});` });
        return;
      }
      if (ts.isTypeOfExpression(node) && types.missingHostGlobal(strip(node.expression))) {
        edits.push({ pos: node.getStart(source), end: node.end, text: '"undefined"' });
        return;
      }
      const table = model.tables.get(node);
      if (table) {
        edits.push({ pos: node.getStart(source), end: node.end, text: table.name });
        return;
      }
      if (types.constructorAliases.has(node)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: types.constructorAliases.get(node).name });
        return;
      }
      if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
        const flatten = ts.isCallExpression(node) && types.flattenInput(node, env.s, classRef);
        if (flatten) {
          const list = node.arguments[1];
          const helper = flattenHelper(node, flatten, typed, classRef);
          const wrapper = types.sharedAllocation(node, env.s);
          const prefix = wrapper ? 'new ' + classValue(wrapper, classRef) + '(' : '';
          edits.push({ pos: node.getStart(source), end: list.getStart(source), text: prefix + helper + '(' });
          if (wrapper) edits.push({ pos: node.end, end: node.end, text: ')', after: true });
          visit(list);
          return;
        }
        const concat = ts.isCallExpression(node) && types.concatInput(node, env.s, classRef);
        if (concat) {
          edits.push({ pos: node.expression.getStart(source), end: node.expression.end, text: concatHelper(node, concat, typed) });
          const [list, limit] = node.arguments;
          if (concat.wrapper) mixedReceivers.add(list);
          for (const argument of node.arguments) visit(argument);
          if (!concat.wrapper && (!limit || ts.isIdentifier(strip(limit)) || ts.isNumericLiteral(strip(limit)))) {
            edits.push({ pos: list.end, end: list.end, text: '.slice()', after: true });
          }
          return;
        }
        const input = types.copyInput(node, env.s, classRef);
        if (input?.codes) {
          const list = node.arguments[1];
          mixedReceivers.add(list);
          edits.push({ pos: node.getStart(source), end: list.getStart(source), text: codeListHelper(node, input) + '(' });
          visit(list);
          return;
        }
        if (input) {
          mixedReceivers.add(node.arguments[0]);
          const helper = copyInputHelper(node, input);
          if (input.set) {
            const receiver = strip(node.expression).expression;
            if (input.missing.length) {
              const name = localName(checker.getSymbolAtLocation(receiver)) ?? receiver.text;
              if (checker.resolveName('TypeError', node, ts.SymbolFlags.Value, false)?.valueDeclaration?.getSourceFile() === source) {
                jsFail(node, 'TypeError is shadowed at a nullable typed array set');
              }
              const checks = input.missing.map(base =>
                `if (${name} === ${base}) throw new TypeError("Cannot read properties of ${base} (reading 'set')"); `).join('');
              edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '{ ' + checks });
              edits.push({ pos: node.end, end: node.parent.end, text: '; }', after: true, outermost: true });
            }
            const argument = node.arguments[0];
            if (input.passTarget) {
              edits.push({ pos: node.getStart(source), end: receiver.getStart(source), text: helper + 'At(' });
              visit(receiver);
              edits.push({ pos: receiver.end, end: argument.getStart(source), text: ', ', after: true });
            } else {
              // Fields must be mutated in place. Only simple offsets are safe
              // here because the source copy precedes the final offset read.
              const offset = node.arguments[1] && strip(node.arguments[1]);
              if (offset && !ts.isNumericLiteral(offset) && !ts.isIdentifier(offset)) {
                jsFail(offset, 'a mixed typed array set on a field needs a literal or local offset');
              }
              const end = input.offset ? ', ' + (localName(checker.getSymbolAtLocation(offset)) ?? offset.text) + ')' : ')';
              visit(node.expression);
              edits.push({ pos: argument.getStart(source), end: argument.getStart(source), text: helper + '(' });
              edits.push({ pos: argument.end, end: argument.end, text: end, after: true });
            }
          } else edits.push({ pos: node.getStart(source), end: node.expression.end, text: helper });
          for (const arg of node.arguments) visit(arg);
          return;
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.BarBarToken) {
        const narrowed = types.narrowedOr(node, env.s);
        if (narrowed) {
          const name = env.narrowOrHelper?.(narrowed.sub, narrowed.base) ?? 'tsrNarrowOr' + node.pos;
          edits.push({ pos: node.getStart(source), end: node.getStart(source), text: name + '(' });
          edits.push({ pos: node.left.end, end: node.right.getStart(source), text: ', ', after: true });
          edits.push({ pos: node.end, end: node.end, text: ')', after: true, outermost: true });
          visit(node.left);
          visit(node.right);
          return;
        }
      }
      // A clause no value of the `switch` selects or falls into.
      if (ts.isCaseClause(node) && types.isDead(node, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: '' });
        return;
      }
      if (ts.isCaseClause(node) && node.statements.length > 0 && ts.isBreakStatement(node.statements.at(-1))
          && ts.isCaseBlock(node.parent) && ts.isSwitchStatement(node.parent.parent)) {
        const clauses = node.parent.clauses;
        const prev = clauses[clauses.indexOf(node) - 1];
        const fallsThrough = prev && (!prev.statements.length
          || ![K.BreakStatement, K.ReturnStatement, K.ThrowStatement].includes(prev.statements.at(-1).kind));
        const disc = !fallsThrough && strip(node.parent.parent.expression);
        if (disc && ts.isPropertyAccessExpression(disc) && !disc.questionDotToken && ts.isIdentifier(strip(disc.expression))) {
          const constant = types.constantValue(strip(node.expression));
          const info = constant && types.impliedClass(disc, constant.value, true, env.s);
          const body = node.statements.filter(s => !ts.isBreakStatement(s));
          if (info && body.length) {
            const recv = strip(disc.expression);
            const recvName = localName(checker.getSymbolAtLocation(recv)) ?? recv.text;
            const clsName = classValue(info, classRef);
            const firstPos = body[0].getStart(source);
            const lastEnd = body.at(-1).end;
            edits.push({ pos: firstPos, end: firstPos, text: `if (${recvName} instanceof ${clsName}) { ` });
            edits.push({ pos: lastEnd, end: lastEnd, text: ' }', after: true });
          }
        }
      }
      if (ts.isNewExpression(node)) {
        const table = ts.isElementAccessExpression(node.expression) && model.constructorTables.get(node.expression.expression);
        if (table) {
          const key = node.expression.argumentExpression;
          const args = types.constructorArguments(node, table, classRef, env.s);
          if (!args) jsFail(key, 'cannot prove that the computed name selects a known constructor');
          const params = args.map((arg, i) => 'arg' + i + ': ' + typed(arg, node, 'constructor argument'));
          const name = env.factory?.(node, table, params) ?? 'tsrConstruct' + node.pos;
          edits.push({ pos: node.getStart(source), end: key.getStart(source), text: name + '(' });
          edits.push({ pos: key.end, end: node.arguments?.[0]?.getStart(source) ?? node.end,
            text: args.length ? ', ' : ')' });
          visit(key);
          for (const arg of node.arguments ?? []) visit(arg);
          return;
        }
        const clone = types.constructorClone(node, classRef, env.s);
        if (clone && ts.isPropertyAccessExpression(strip(node.expression))) {
          const recv = strip(node.expression).expression;
          const params = clone.args.map((arg, i) => 'arg' + i + ': ' + typed(arg, node, 'constructor argument'));
          const name = env.cloneFactory?.(node, clone, params) ?? 'tsrCloneCtor' + node.pos;
          edits.push({ pos: node.getStart(source), end: recv.getStart(source), text: name + '(' });
          edits.push({ pos: recv.end, end: node.arguments?.[0]?.getStart(source) ?? node.end,
            text: (clone.nullable ? '!' : '') + (params.length ? ', ' : ')') });
          visit(recv);
          for (const arg of node.arguments ?? []) visit(arg);
          return;
        }
        const element = types.arrayElementType(node, classRef, env.s);
        if (element) {
          const type = typed(element, node, 'the array element');
          // (`new Array(0)` has no element, so no hole.)
          const [size, ...more] = node.arguments ?? [];
          if (size && !more.length && ts.isNumericLiteral(size) && Number(size.text) === 0
              && !ts.isPropertyAccessExpression(node.parent) && !ts.isElementAccessExpression(node.parent)
              && !ts.isVariableDeclaration(node.parent)) {
            edits.push({ pos: node.getStart(source), end: node.end, text: '[]' });
          } else edits.push({ pos: node.expression.end, end: node.expression.end, text: '<' + type + '>', after: true });
        }
        const value = types.promiseValue(node, classRef, env.s);
        if (value) {
          const type = typed(value, node, 'Promise fulfillment');
          edits.push({ pos: node.expression.end, end: node.expression.end, text: '<' + (type === 'undefined' ? 'void' : type) + '>', after: true });
        }
      }
      if (ts.isCallExpression(node)) {
        // A resolver shared by valued and empty settlements takes an
        // explicit undefined in TypeScript even when JavaScript omits it.
        if (!node.arguments.length && types.needsExplicitUndefined(node, env.s)) {
          edits.push({ pos: node.arguments.pos, end: node.arguments.pos, text: 'void 0' });
        }
        const key = types.methodCall(node, env.s);
        const target = strip(node.expression);
        if (key && ts.isPropertyAccessExpression(target) && key !== target.name.text) {
          edits.push({ pos: target.name.getStart(source), end: target.name.end, text: key });
        }
      }
      // Keep the count for the TypeScript call lowering unless this
      // translation changes the parameter list.
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'length'
          && ts.isIdentifier(node.expression) && node.expression.text === 'arguments'
          && !checker.getSymbolAtLocation(node.expression)?.valueDeclaration && !isWriteTarget(node)) {
        const fn = ts.findAncestor(node, n => isFunctionNode(n) && !ts.isArrowFunction(n));
        const width = fn && types.callbackWidth(fn, env.s);
        if (width !== undefined) {
          edits.push({ pos: node.getStart(source), end: node.end, text: String(width) });
          return;
        }
        if (env.copy && fn === env.method) {
          edits.push({ pos: node.getStart(source), end: node.end, text: String(env.copy.count) });
          return;
        }
        if (fn && !types.freeThis(fn) && !(ts.isFunctionDeclaration(fn)
            && fn.parameters.some(p => splitParameter(p, env.s, classRef)))) return;
      }
      if (model.methodInitializers.has(node)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: '' });
        return;
      }
      if (isFunctionNode(node) && node !== root && !types.contextualCallbacks.has(node)) {
        // Nested functions and callbacks: annotate their parameters; results are inferred
        // by the checker from the annotated body.
        for (const parameter of node.parameters) {
          if (!ts.isIdentifier(parameter.name)) jsFail(parameter, 'only plain named parameters are supported');
          const type = typed(types.parameter(parameter, classRef, env.s), parameter, 'parameter ' + parameter.name.text);
          edits.push({ pos: parameter.name.end, end: parameter.name.end, text: ': ' + type });
        }
        if (ts.isArrowFunction(node) && node.parameters.length === 1 && !node.getChildren().some(child => child.kind === K.OpenParenToken)) {
          const parameter = node.parameters[0];
          edits.push({ pos: parameter.getStart(source), end: parameter.getStart(source), text: '(' });
          edits.push({ pos: parameter.name.end, end: parameter.name.end, text: ')', after: true });
        }
        const width = types.callbackWidth(node, env.s);
        const receiver = types.callbackReceiver(node, env.s, classRef);
        if (receiver) {
          const pos = node.parameters[0]?.getStart(source) ?? node.parameters.pos;
          const type = typed(receiver, node, 'callback receiver');
          edits.push({ pos, end: pos, text: receiverName(node) + ': ' + type + (node.parameters.length || width ? ', ' : '') });
        }
        if (width > node.parameters.length && ts.isFunctionExpression(node)) {
          const extra = [];
          for (let i = node.parameters.length; i < width; i++) {
            const type = typed(types.callbackArgument(node, env.s, i, classRef), node, 'callback argument');
            extra.push(extraArgumentName(node, i) + ': ' + type);
          }
          const pos = node.parameters.end;
          const comma = node.parameters.length && !node.parameters.hasTrailingComma ? ', ' : '';
          edits.push({ pos, end: pos, text: comma + extra.join(', '), after: true });
        }
      }
      // `var self = this;` of a module receiver: left out (its reads are folded comparisons).
      if (ts.isVariableStatement(node) && [...env.thisAliases?.values() ?? []].includes(node)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: '' });
        return;
      }
      const aliased = declaration => env.thisAliases?.has(checker.getSymbolAtLocation(declaration.name));
      if (ts.isBlock(node) && isFunctionNode(node.parent) && node.parent.body === node && hoistedVars(node.parent).some(d => !aliased(d))) {
        const declared = hoistedVars(node.parent).filter(declaration => !aliased(declaration)).map(declaration => {
          const inferred = types.variable(declaration, classRef, env.s);
          const type = typed(inferred, declaration, 'variable ' + declaration.name.text);
          // Not yet assigned is `undefined`; a type without it relies on the checker's
          // definite assignment analysis.
          const empty = inferred.nullable === 'undefined' || inferred.nullable === 'both';
          // A var proved assigned before every read (where the checker's analysis, which takes
          // any statement of a `try` block to throw, may not see it) starts with a placeholder
          // no read observes. So does one a closure reads: inference types its reads as seeing
          // assigned values (the checker does not analyze closures either).
          // (`x!: T`, a definite assignment assertion, which the Rust lane gives a placeholder.)
          const placeholder = !empty && ['number', 'string', 'boolean'].includes(type)
            && (types.isProvedAssigned(declaration) || closureRead(declaration, node.parent));
          return `${localName(checker.getSymbolAtLocation(declaration.name)) ?? declaration.name.text}${placeholder ? '!' : ''}: ${type}${empty ? ' = undefined' : ''}`;
        });
        const at = node.getStart(source) + 1;
        edits.push({ pos: at, end: at, text: ` let ${declared.join(', ')};`, after: true });
      }
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
          && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) {
        const shorthand = ts.isShorthandPropertyAssignment(node.parent);
        const symbol = shorthand ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        const owner = arrayAliases.get(symbol);
        if (owner && checker.resolveName(owner.name, node, ts.SymbolFlags.Value, false) !== owner.symbol) {
          jsFail(node, 'the shared array ' + owner.name + ' is shadowed where its alias is used');
        }
        const renamed = owner?.name ?? localName(symbol) ?? shuffledArgument(symbol, node);
        if (renamed) edits.push({ pos: node.getStart(source), end: node.end, text: shorthand ? `${node.text}: ${renamed}` : renamed });
      }
      // A use of an alias of a built-in global (`new u8(n)`) names the global.
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const alias = model.variables.get(model.resolve(checker.getSymbolAtLocation(node)))?.builtinAlias;
        if (alias && node !== model.variables.get(model.resolve(checker.getSymbolAtLocation(node))).declaration.name) {
          if (ts.isShorthandPropertyAssignment(node.parent)) jsFail(node, `a shorthand property of the alias ${node.text} of ${alias} is unsupported`);
          if (checker.resolveName(alias.split('.')[0], node, ts.SymbolFlags.Value, false)?.valueDeclaration?.getSourceFile() === source) {
            jsFail(node, `${alias} is shadowed where its alias ${node.text} is used`);
          }
          edits.push({ pos: node.getStart(source), end: node.end, text: alias });
          return;
        }
      }
      // A read of a primitive union that inference narrowed further than TypeScript can (a
      // guard call proved by constant arguments) asserts the narrower type.
      if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && !isWriteTarget(node)
          && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const narrowed = types.narrowedType(node, env.s, classRef);
        if (narrowed) {
          edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
          edits.push({ pos: node.end, end: node.end, text: ` as ${narrowed})`, after: true });
        }
      }
      // A property a built-in global lacks in ECMAScript reads `undefined`.
      if (ts.isPropertyAccessExpression(node) && types.isAbsentBuiltin(node)) {
        // Tested for truthiness by an `if`, it is `false`.
        let outer = node;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        const tested = ts.isIfStatement(outer.parent) && outer.parent.expression === outer;
        edits.push({ pos: node.getStart(source), end: node.end, text: tested ? 'false' : 'undefined' });
        return;
      }
      // A property that only ever holds one constructor is not stored: `this.p = a || C;` of a
      // pure value is left out, and a read names the class.
      if (ts.isExpressionStatement(node) && ts.isBinaryExpression(strip(node.expression))
          && strip(node.expression).operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(strip(strip(node.expression).left))
          && types.constructorProperty(strip(strip(node.expression).left))) {
        if (!isPureRead(strip(node.expression).right)) jsFail(node, 'a constructor stored in a property must be a plain read');
        edits.push({ pos: node.getStart(source), end: node.end, text: '' });
        return;
      }
      const requiredClass = model.requiredInstanceClass(node);
      if (requiredClass) {
        edits.push({ pos: node.right.getStart(source), end: node.right.end, text: classValue(requiredClass, classRef) });
        visit(node.left);
        return;
      }
      if (ts.isPropertyAccessExpression(node) && !isWriteTarget(node) && types.constructorProperty(node)) {
        if (!isPureRead(node.expression)) jsFail(node, 'a constructor read from a property needs a plain receiver');
        edits.push({ pos: node.getStart(source), end: node.end, text: classValue(types.constructorProperty(node), classRef) });
        return;
      }
      const relay = types.methodRelay(env.s);
      if (relay?.applications.has(node)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: `${relay.receiver.name.text}.${relay.key}()` });
        return;
      }
      const application = ts.isCallExpression(node) && types.tupleApplication(node, env.s);
      if (application) {
        const parameter = checker.getSymbolAtLocation(application.source)?.valueDeclaration;
        const args = Array.from({ length: application.width }, (_, i) => {
          const read = `${application.source.text}[${i}]`;
          if (!env.snapshots || !types.privateList(parameter, env.s)) return read;
          if (!env.snapshots.has(read)) {
            const name = extraArgumentName(parameter.parent, 'List' + env.snapshots.size);
            env.snapshots.set(read, name);
          }
          return env.snapshots.get(read);
        });
        edits.push({ pos: node.expression.expression.end, end: node.end, text: `(${args.join(', ')})` });
        visit(node.expression.expression);
        return;
      }
      // `f.apply(this, arguments)` forwarding exactly the parameters: `f(a, b, c)`.
      if (ts.isCallExpression(node) && types.forwardedArguments(node)) {
        const callee = strip(node.expression);
        const names = types.forwardedArguments(node).parameters.map(parameter => parameter.name.text);
        edits.push({ pos: callee.expression.end, end: node.end, text: `(${names.join(', ')})` });
        visit(callee.expression);
        return;
      }
      // `text.replace(pattern, fn)` with a nested function declaration: an arrow forwarding the
      // arguments it declares (it ignores the others JavaScript passes).
      if (ts.isCallExpression(node) && node.arguments.length === 2 && ts.isPropertyAccessExpression(node.expression)
          && ['replace', 'replaceAll'].includes(node.expression.name.text) && types.isStringReceiver(node.expression)
          && ts.isIdentifier(strip(node.arguments[1]))) {
        const target = model.valueAt(strip(node.arguments[1]))?.valueDeclaration;
        if (target && ts.isFunctionDeclaration(target) && !ts.isSourceFile(target.parent) && target.parameters.every(p => ts.isIdentifier(p.name))) {
          const params = target.parameters.map(parameter => parameter.name.text);
          const typedParams = target.parameters.map(parameter => `${parameter.name.text}: `
            + typed(types.parameter(parameter, classRef, env.s), parameter, 'parameter ' + parameter.name.text));
          const name = strip(node.arguments[1]);
          edits.push({ pos: name.getStart(source), end: name.end, text: `(${typedParams.join(', ')}) => ${name.text}(${params.join(', ')})` });
        }
      }
      // A regular expression built at run time from values known at compile time: a literal.
      if (regexBuilder(node)) {
        const folded = foldRegex(node);
        if (!folded.error) {
          edits.push({ pos: node.getStart(source), end: node.end, text: foldText(folded) });
          return;
        }
      }
      // An argument of a keyed parameter: the key of its constant.
      if (ts.isExpression(node) && ts.isCallExpression(node.parent) && node.parent.arguments.includes(node)) {
        const key = keyedArgument(node);
        if (key !== undefined) {
          edits.push({ pos: node.getStart(source), end: node.end, text: JSON.stringify(key) });
          return;
        }
      }
      // `false` stored in a local whose `false` is `null` (see infer's falseAsNull).
      // `a && b` with a boolean `a` is `a ? b : null` there.
      const booleanOnly = operand => {
        const type = checker.getTypeAtLocation(operand);
        return (type.isUnion() ? type.types : [type]).every(part => part.flags & ts.TypeFlags.BooleanLike);
      };
      if ((node.kind === K.FalseKeyword || ts.isBinaryExpression(node) && node.operatorToken.kind === K.AmpersandAmpersandToken && booleanOnly(node.left))
          && falseIsNullSink(node)) {
        if (node.kind === K.FalseKeyword) {
          edits.push({ pos: node.getStart(source), end: node.end, text: 'null' });
          return;
        }
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
        edits.push({ pos: node.operatorToken.getStart(source), end: node.operatorToken.end, text: '?' });
        edits.push({ pos: node.end, end: node.end, text: ' : null)', after: true });
        visit(node.left);
        visit(node.right);
        return;
      }
      // A fresh {} has no fields or effects. Keep its argument position
      // without having to infer a record type with no fields.
      if (types.emptyCopyArgument(node, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: 'false' });
        return;
      }
      // An object literal that is an instance of a class: the class's factory for its fields.
      if (ts.isObjectLiteralExpression(node) && types.recordClass(node)) {
        const info = types.recordClass(node);
        const values = node.properties.map(property => ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer);
        const name = `${classValue(info, classRef)}.${recordFactory(info, node)}(`;
        if (!values.length) {
          edits.push({ pos: node.getStart(source), end: node.end, text: name + ')' });
          return;
        }
        edits.push({ pos: node.getStart(source), end: values[0].getStart(source), text: name });
        for (let index = 1; index < values.length; index++) {
          edits.push({ pos: values[index - 1].end, end: values[index].getStart(source), text: ', ' });
        }
        edits.push({ pos: values.at(-1).end, end: node.end, text: ')' });
        for (const value of values) visit(value);
        return;
      }
      // A nullable ordinary array has no subarray method. Its truthy
      // branch is unreachable but the lookup can still throw, including
      // when an earlier operand decides whether the lookup runs.
      // An argument-shuffling prologue (see shuffledParameters): the argument keeps a fresh
      // parameter name, and the parameter's own name is a local declared before the `if`, which
      // the argument fills when the test fails.
      const prologue = ts.isIfStatement(node) && shuffledPrologue(checker, node);
      if (prologue) {
        const name = prologue.parameter.name.text;
        const type = typed(types.shuffled(prologue, classRef, env.s), prologue.parameter, 'parameter ' + name);
        // The argument when the test fails: an empty value inference proves it is there is
        // written as that value (the lowering does not narrow a function type by `typeof`).
        const incoming = types.shuffledEmpty(prologue, env.s) ?? argumentName(prologue.parameter);
        const start = node.getStart(source);
        const line = source.text.slice(source.text.lastIndexOf('\n', start - 1) + 1, start);
        const indent = /^\s*$/u.test(line) ? line : '';
        if (types.isDead(node.thenStatement, env.s)) {
          edits.push({ pos: start, end: node.end, text: `let ${name}: ${type} = ${incoming};` });
          return;
        }
        edits.push({ pos: start, end: start, text: `let ${name}: ${type};\n${indent}` });
        const branch = node.thenStatement;
        if (types.isAlwaysTaken(node, env.s)) {
          // Only assignments: the branch's statements stand in for the `if`.
          const [from, to] = ts.isBlock(branch) ? [branch.statements[0].getStart(source), branch.statements.at(-1).end]
            : [branch.getStart(source), branch.end];
          edits.push({ pos: start, end: from, text: '' });
          if (to < node.end) edits.push({ pos: to, end: node.end, text: '' });
          visit(branch);
          return;
        }
        visit(node.expression);
        visit(branch);
        edits.push({ pos: node.end, end: node.end, text: ` else ${name} = ${incoming};`, after: true });
        return;
      }
      const failed = ts.isIfStatement(node) && types.failedCondition(node, env.s);
      let guard;
      if (ts.isIfStatement(node) && types.isDead(node.thenStatement, env.s)) {
        const test = strip(node.expression);
        const tail = ts.isBinaryExpression(test) && test.operatorToken.kind === K.AmpersandAmpersandToken
          ? strip(test.right) : test;
        if (types.viewTest(tail, env.s)?.present === false) guard = tail;
      }
      if (failed || guard) {
        for (const global of guard ? ['TypeError'] : ['String', 'TypeError']) {
          const symbol = checker.resolveName(global, node, ts.SymbolFlags.Value, false);
          if (symbol?.valueDeclaration?.getSourceFile() === source) {
            jsFail(node, global + ' is shadowed where a nullish lookup throws');
          }
        }
        if (guard) {
          const test = strip(node.expression);
          if (test !== guard) visit(test.left);
          const name = localName(checker.getSymbolAtLocation(guard.expression)) || guard.expression.text;
          const missing = types.viewTest(guard, env.s).missing;
          const label = missing.length === 1 ? JSON.stringify(missing[0]) : `(${name} === null ? "null" : "undefined")`;
          edits.push({ pos: guard.getStart(source), end: guard.end, text: '(' + name + ' == null)' });
          edits.push({ pos: node.thenStatement.getStart(source), end: node.thenStatement.end,
            text: `{ throw new TypeError("Cannot read properties of " + ${label} + " (reading 'subarray')"); }` });
          if (node.elseStatement) visit(node.elseStatement);
          return;
        }
        const receiver = failed.expression;
        edits.push({ pos: node.getStart(source), end: receiver.getStart(source),
          text: 'throw new TypeError("Cannot read properties of " + String(' });
        visit(receiver);
        edits.push({ pos: receiver.end, end: node.end, after: true,
          text: ') + ' + JSON.stringify(" (reading '" + failed.name.text + "')") + ');' });
        return;
      }
      // An `if` with a condition free of effects whose other branch inference proves
      // unreachable is the live branch (so the checker sees that it always runs): its
      // statements in place, when they declare nothing block-scoped.
      if (ts.isIfStatement(node) && node.elseStatement && ts.isBlock(node.parent) && effectFree(node.expression)
          && types.isDead(node.thenStatement, env.s) !== types.isDead(node.elseStatement, env.s)) {
        const live = types.isDead(node.thenStatement, env.s) ? node.elseStatement : node.thenStatement;
        const statements = ts.isBlock(live) ? live.statements : [live];
        const scoped = statement => ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.BlockScoped
          || ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement);
        if (!statements.some(scoped)) {
          const from = statements.length ? statements[0].getStart(source) : live.end;
          const to = statements.length ? statements.at(-1).end : live.end;
          edits.push({ pos: node.getStart(source), end: from, text: '' });
          edits.push({ pos: to, end: node.end, text: '' });
          for (const statement of statements) visit(statement);
          return;
        }
      }
      // The guard itself is false, but a preceding call in a conjunction
      // must still run. Keep that expression instead of emitting an empty if.
      if (ts.isIfStatement(node) && !node.elseStatement && types.isDead(node.thenStatement, env.s)) {
        const test = strip(node.expression);
        if (ts.isBinaryExpression(test) && test.operatorToken.kind === K.AmpersandAmpersandToken && !types.isPureCondition(test.left, env.s)
            && (types.isAbsentMethodTest(strip(test.right), env.s) || types.viewTest(strip(test.right), env.s) === false)) {
          edits.push({ pos: node.getStart(source), end: test.left.getStart(source), text: '' });
          edits.push({ pos: test.left.end, end: node.end, text: ';' });
          visit(test.left);
          return;
        }
      }
      // A branch inference proves unreachable is an empty block.
      // An `if` with a pure condition and an unreachable branch is its other branch (so
      // TypeScript sees, for one, that a function ends in its `return`).
      if (ts.isIfStatement(node) && types.isPureCondition(node.expression, env.s)) {
        const live = types.isDead(node.thenStatement, env.s) ? node.elseStatement
          : node.elseStatement && types.isDead(node.elseStatement, env.s) || types.isAlwaysTaken(node, env.s) ? node.thenStatement : undefined;
        // A block branch stands in for the `if` when nothing in it is block-scoped (the compiled
        // lane has no bare blocks).
        const lexical = statement => ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.BlockScoped
          || ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement);
        const inList = ts.isBlock(node.parent) || ts.isSourceFile(node.parent) || ts.isCaseOrDefaultClause(node.parent);
        const flat = live && (!ts.isBlock(live) || !live.statements.some(lexical) && (inList || live.statements.length === 1));
        if (flat || types.isDead(node.thenStatement, env.s) && !node.elseStatement) {
          if (!live) {
            edits.push({ pos: node.getStart(source), end: node.end, text: ';' });
            return;
          }
          const [start, end] = ts.isBlock(live) ? [live.getStart(source) + 1, live.end - 1] : [live.getStart(source), live.end];
          edits.push({ pos: node.getStart(source), end: start, text: '' });
          edits.push({ pos: end, end: node.end, text: '' });
          visit(live);
          return;
        }
      }
      if (ts.isStatement(node) && ts.isIfStatement(node.parent) && node !== node.parent.expression && types.isDead(node, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: '{}' });
        return;
      }
      // The rest of a block after an `if` that always leaves it, and the opening
      // `if (p === undefined) p = Array.prototype;` of a parameter no call passes, are left out.
      if (ts.isStatement(node) && ts.isBlock(node.parent) && (types.isDead(node, env.s) || types.isBuiltinDefault(node))) {
        edits.push({ pos: node.getStart(source), end: node.end, text: '' });
        return;
      }
      // `typeof ac.find === 'function'` where `ac` stands for `Array.prototype`: constant.
      if (ts.isBinaryExpression(node) || ts.isPropertyAccessExpression(node)) {
        const feature = types.bufferFeature(node);
        if (feature !== undefined) {
          edits.push({ pos: node.getStart(source), end: node.end, text: String(feature) });
          return;
        }
      }
      if (ts.isBinaryExpression(node) && types.builtinTypeof(node) !== undefined) {
        edits.push({ pos: node.getStart(source), end: node.end, text: String(types.builtinTypeof(node)) });
        return;
      }
      // `list || []` whose `[]` is an empty instance of the array-like class `list` holds.
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.BarBarToken && types.emptyFallback(node, env.s)) {
        edits.push({ pos: node.right.getStart(source), end: node.right.end, text: `new ${classValue(types.emptyFallback(node, env.s), classRef)}()` });
        visit(node.left);
        return;
      }
      // A conditional with an unreachable arm (its condition is pure) is its other arm.
      if (ts.isConditionalExpression(node) && (types.isDead(node.whenTrue, env.s) || types.isDead(node.whenFalse, env.s))) {
        const live = types.isDead(node.whenTrue, env.s) ? node.whenFalse : node.whenTrue;
        edits.push({ pos: node.getStart(source), end: live.getStart(source), text: '(' });
        edits.push({ pos: live.end, end: node.end, text: ')' });
        visit(live);
        return;
      }
      // A call of a function value with more arguments than any function it may call declares:
      // the extra arguments, when evaluating them has no effect, are left out.
      if (ts.isCallExpression(node) && !node.arguments.some(ts.isSpreadElement)) {
        // A nested function declaration called by name.
        const callee = strip(node.expression);
        const declared = ts.isIdentifier(callee) ? model.valueAt(callee)?.valueDeclaration : undefined;
        const nested = declared && ts.isFunctionDeclaration(declared) && !ts.isSourceFile(declared.parent) && !readsArguments(declared)
          && !declared.parameters.some(parameter => parameter.dotDotDotToken) ? declared.parameters.length : undefined;
        const arity = nested ?? types.valueCallArity(node, env.s);
        // Indexed handler tables have their own checked dispatch, including
        // the distinct failure at each missing intermediate row.
        let base = callee;
        while (ts.isElementAccessExpression(base)) base = strip(base.expression);
        const checked = !ts.isOptionalChain(node) && !model.tables.has(base) && types.nullableCall(node, env.s);
        if (checked && arity === node.arguments.length) {
          const name = checkedCallHelper(node, checked, classRef, arity);
          if (name) {
            edits.push({ pos: node.getStart(source), end: node.getStart(source), text: name + '(' });
            visit(node.expression);
            edits.push({ pos: node.expression.end, end: node.arguments.pos, after: true, text: arity ? ', ' : '' });
            for (const arg of node.arguments) visit(arg);
            return;
          }
        }
        // Fewer arguments: the missing ones are passed as `undefined` (function types have no
        // optional parameters).
        if (arity !== undefined && arity > node.arguments.length) {
          const missing = Array.from({ length: arity - node.arguments.length }, () => 'undefined');
          const at = node.arguments.length ? node.arguments.at(-1).end : node.end - 1;
          edits.push({ pos: at, end: at, text: (node.arguments.length ? ', ' : '') + missing.join(', '), after: true });
        }
        if (arity !== undefined && arity < node.arguments.length && node.arguments.slice(arity).every(readOnly)) {
          const from = arity ? node.arguments[arity - 1].end : node.arguments[0].getStart(source);
          edits.push({ pos: from, end: node.arguments.at(-1).end, text: '' });
          visit(node.expression);
          for (const argument of node.arguments.slice(0, arity)) visit(argument);
          return;
        }
      }
      // `x.nodeType === TEXT_NODE` that implies the class of `x` (see infer's impliedClass) also
      // tests it, so the checker narrows `x`: `(x.k === c && x instanceof C)` (for `!==`,
      // `(x.k !== c || !(x instanceof C))`). The test cannot fail where the comparison holds.
      if (ts.isBinaryExpression(node) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken,
        K.ExclamationEqualsToken].includes(node.operatorToken.kind)) {
        const implied = impliedComparison(node);
        if (implied) {
          const negated = [K.ExclamationEqualsEqualsToken, K.ExclamationEqualsToken].includes(node.operatorToken.kind);
          const name = implied.access.expression.text;
          edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
          edits.push({ pos: node.end, end: node.end, after: true,
            text: negated ? ` || !(${name} instanceof ${classValue(implied.info, classRef)}))` : ` && ${name} instanceof ${classValue(implied.info, classRef)})` });
        }
      }
      // `if (isElement(x))` of a guard that may also give `x` itself back when it is empty
      // (`return node && node.nodeType === ELEMENT_NODE`), so it is no type predicate.
      if (ts.isCallExpression(node) && inTest(node)) {
        const guarded = types.guardedArgument(node, env.s);
        if (guarded) {
          const name = localName(checker.getSymbolAtLocation(guarded.name)) ?? guarded.name.text;
          edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
          edits.push({ pos: node.end, end: node.end, text: ` && ${name} instanceof ${classValue(guarded.info, classRef)})`, after: true, outermost: 0.25 });
        }
      }
      // `a && b` whose `a` is always falsy is `a`: `b` never runs.
      // `a || b` of an object or nothing: `(a) ?? (b)` (parenthesized, as `??` cannot mix with
      // `||` and `&&`).
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.BarBarToken && types.isNullishOr(node, env.s)
          && !types.isDead(node.left, env.s) && !types.isDead(node.right, env.s) && !types.emptyFallback(node, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.left.getStart(source), text: '((' });
        edits.push({ pos: node.left.end, end: node.right.getStart(source), text: ') ?? (' });
        edits.push({ pos: node.right.end, end: node.end, text: '))', after: true });
        visit(node.left);
        visit(node.right);
        return;
      }
      if (ts.isBinaryExpression(node) && [K.BarBarToken, K.AmpersandAmpersandToken].includes(node.operatorToken.kind) && types.isDead(node.left, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.right.getStart(source), text: '(' });
        edits.push({ pos: node.right.end, end: node.end, text: ')' });
        visit(node.right);
        return;
      }
      if (ts.isBinaryExpression(node) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(node.operatorToken.kind) && types.isDead(node.right, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.left.getStart(source), text: '(' });
        edits.push({ pos: node.left.end, end: node.end, text: ')' });
        visit(node.left);
        return;
      }
      // `a === b` of pure operands that never share a type is always false (`!==` true).
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'subarray') {
        const test = types.viewTest(node, env.s);
        if (test !== undefined) {
          const present = test.present ?? test;
          if (present === 'mixed') {
            const symbol = checker.resolveName('Uint8Array', node, ts.SymbolFlags.Value, false);
            if (symbol?.valueDeclaration?.getSourceFile() === source) jsFail(node, 'Uint8Array is shadowed at a subarray test');
          }
          const name = localName(checker.getSymbolAtLocation(node.expression)) || node.expression.text;
          let text = present === 'mixed' ? 'true' : String(present);
          for (const missing of test.missing ?? []) {
            const fail = nothingReadHelper(node, missing);
            text = `(${name} === ${missing} ? ${fail}("subarray") : ${text})`;
          }
          if (present === 'mixed') {
            const check = test.missing ? text + ' && ' : '';
            text = '(' + check + name + ' instanceof Uint8Array)';
          }
          edits.push({ pos: node.getStart(source), end: node.end, text });
          return;
        }
      }
      if (types.isAbsentMethodTest(node, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: 'false' });
        return;
      }
      if (ts.isBinaryExpression(node) && types.impossibleInstance(node, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: 'false' });
        return;
      }
      const fieldRead = ts.isPropertyAccessExpression(node) && types.mixedField(node, env.s, classRef);
      if (fieldRead) {
        const helper = mixedFieldHelper(node, fieldRead, typed);
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: helper + '(' });
        visit(node.expression);
        edits.push({ pos: node.expression.end, end: node.end, text: ')', after: true });
        return;
      }
      if (ts.isPropertyAccessExpression(node) && types.viewBuffer(node, env.s) && !isWriteTarget(node)) {
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
        edits.push({ pos: node.end, end: node.end, text: ' as ArrayBuffer)', after: true });
      }
      const measured = ts.isPropertyAccessExpression(node) && types.textLength(node, env.s);
      if (measured) {
        const name = localName(checker.getSymbolAtLocation(node.expression)) || node.expression.text;
        edits.push({ pos: node.getStart(source), end: node.end,
          text: `(${[...measured.text ? [`typeof ${name} === "string"`] : [], ...measured.views.map(view => `${name} instanceof ${view}`)]
            .map(test => `${test} ? ${name}.length : `).join('')}undefined)` });
        return;
      }
      if (ts.isBinaryExpression(node) && types.isFoldedComparison(node, env.s)) {
        const value = node.operatorToken.kind === K.EqualsEqualsEqualsToken ? 'false' : 'true';
        edits.push({ pos: node.getStart(source), end: node.end, text: value });
        return;
      }
      // `s.charCodeAt()` and friends: a missing position is 0.
      if (ts.isCallExpression(node) && !node.arguments.length && ts.isPropertyAccessExpression(strip(node.expression))
          && ['charCodeAt', 'charAt', 'codePointAt'].includes(strip(node.expression).name.text)
          && types.isStringReceiver(strip(node.expression))) {
        const close = node.end - 1;
        edits.push({ pos: close, end: close, text: '0' });
      }
      // A numeric operand that may be `undefined` is NaN (ToNumber), and an argument a built-in
      // rejects when it is `undefined` is asserted.
      // `return a, b, c;` (minified code): `{ a; b; return c; }`.
      if (ts.isReturnStatement(node) && node.expression && ts.isBinaryExpression(node.expression)
          && node.expression.operatorToken.kind === K.CommaToken) {
        const commas = [];
        let last = node.expression;
        while (ts.isBinaryExpression(last) && last.operatorToken.kind === K.CommaToken) {
          commas.push(last.operatorToken);
          last = last.left;
        }
        // (Braces only where one statement is expected: the compiler takes no nested blocks.)
        const braces = !ts.isBlock(node.parent) && !ts.isCaseOrDefaultClause(node.parent);
        edits.push({ pos: node.getStart(source), end: node.expression.getStart(source), text: braces ? '{ ' : '' });
        // An operand that only reads (`n`, `c[0]`) has no effect: it is left out.
        const pure = operand => isPureRead(operand) || ts.isElementAccessExpression(strip(operand))
          && isPureRead(strip(operand).expression) && (ts.isIdentifier(strip(strip(operand).argumentExpression))
            || ts.isNumericLiteral(strip(strip(operand).argumentExpression)));
        for (const comma of commas.reverse()) {
          const operand = comma.parent.left;
          const first = !(ts.isBinaryExpression(operand) && operand.operatorToken.kind === K.CommaToken);
          if (first && pure(operand)) edits.push({ pos: operand.getStart(source), end: comma.end, text: '' });
          else if (!first && pure(operand.right)) edits.push({ pos: operand.operatorToken.end, end: comma.end, text: '' });
          else edits.push({ pos: comma.getStart(source), end: comma.end, text: ';' });
        }
        edits.push({ pos: node.expression.right.getStart(source), end: node.expression.right.getStart(source), text: 'return ' });
        if (braces) edits.push({ pos: node.end, end: node.end, text: ' }', after: true });
      }
      // `a && b` of an object-or-undefined `a` used as a value (`opts && opts.out`): `b` or
      // `undefined`, which `(a ? b : undefined)` says in types the compiler takes. (As a
      // statement, `a && f()`, its value is unused.)
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.AmpersandAmpersandToken
          && types.emptyAnd(node, env.s) === 'undefined' && !inTest(node) && !ts.isExpressionStatement(node.parent) && !(() => {
            for (let at = node; ; at = at.parent) {
              if (types.isNanOperand(at, env.s)) return true;
              if (!ts.isParenthesizedExpression(at.parent)) return false;
            }
          })()) {
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
        edits.push({ pos: node.operatorToken.getStart(source), end: node.operatorToken.end, text: '?' });
        // (After what the right operand adds at its own end, before what encloses the whole.)
        edits.push({ pos: node.end, end: node.end, text: ' : undefined)', after: true, outermost: 0.5 });
      }
      if (ts.isExpression(node) && types.isNanOperand(node, env.s)) {
        // `a && b` of an object-or-empty `a` (`o.dictionary && 32`): `(a ? b : NaN)`, an empty
        // `a` as its number (`undefined` NaN, `null` 0).
        const logical = ts.isBinaryExpression(strip(node)) && strip(node).operatorToken.kind === K.AmpersandAmpersandToken;
        const empty = logical && types.emptyAnd(strip(node), env.s);
        if (logical && empty && empty !== 'both') {
          const and = strip(node);
          edits.push({ pos: and.getStart(source), end: and.getStart(source), text: '(' });
          edits.push({ pos: and.operatorToken.getStart(source), end: and.operatorToken.end, text: '?' });
          edits.push({ pos: and.end, end: and.end, text: ` : ${empty === 'null' ? '0' : 'NaN'})`, after: true, outermost: 0.5 });
        } else {
          edits.push({ pos: node.getStart(source), end: node.getStart(source), text: logical ? 'Number(' : '(' });
          edits.push({ pos: node.end, end: node.end, text: logical ? ')' : ' ?? NaN)', after: true });
        }
      }
      if (ts.isVariableDeclaration(node)) {
        const spec = types.indexStorage(node, env.s);
        if (spec?.sparse) {
          const init = strip(node.initializer);
          const value = spec.sized ? init.arguments[0] : init;
          visit(node.name);
          edits.push({ pos: init.getStart(source), end: value.getStart(source), text: 'new ' + numericTable(spec) + '(' });
          visit(value);
          edits.push({ pos: value.end, end: init.end, text: ')', after: true });
          return;
        }
      }
      if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          const spec = types.indexStorage(decl, env.s);
          if (!spec || spec.sparse) continue;
          const name = indexHelper(spec);
          const pos = node.getStart(source);
          edits.push({ pos, end: pos, text: `const ${name}State = new ${name}();\n` });
        }
      }
      // The local binding is stable. Evaluate the key and the RHS once
      // before borrowing the list, since either can update its elements.
      const indexed = ts.isElementAccessExpression(node) && !isWriteTarget(node) ? node
        : ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken ? node.left
        : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) ? node.operand : undefined;
      const storage = indexed && ts.isElementAccessExpression(indexed) && types.indexStorage(indexed, env.s);
      if (storage) {
        const key = indexed.argumentExpression;
        const op = indexed === node ? 'read' : ts.isBinaryExpression(node) ? 'write' : 'step';
        const name = storage.sparse ? '' : storage.name ?? indexHelper(storage);
        const fn = name + op[0].toUpperCase() + op.slice(1);
        let tail = '';
        if (storage.field || storage.sparse) {
          const owner = storage.sparse ? indexed.expression : indexed.expression.expression;
          edits.push({ pos: node.getStart(source), end: owner.getStart(source), text: '' });
          visit(owner);
          edits.push({ pos: owner.end, end: key.getStart(source), text: '.' + fn + '(', after: true });
        } else {
          tail = ', ' + (localName(checker.getSymbolAtLocation(indexed.expression)) ?? indexed.expression.text);
          edits.push({ pos: node.getStart(source), end: key.getStart(source), text: fn + '(' + name + 'State, ' });
        }
        visit(key);
        if (op === 'write') {
          edits.push({ pos: key.end, end: node.right.getStart(source), text: ', ', after: true });
          visit(node.right);
          edits.push({ pos: node.end, end: node.end, text: tail + ')', after: true });
        } else {
          const args = op === 'step' ? `, ${node.operator === K.PlusPlusToken ? 1 : -1}, ${ts.isPrefixUnaryExpression(node)}` : '';
          edits.push({ pos: key.end, end: node.end, text: args + tail + ')', after: true });
        }
        return;
      }
      // Evaluate the receiver and key once. Delay the RHS until after the read,
      // and return the numeric result before typed storage wraps or rounds it.
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstCompoundAssignment
          && node.operatorToken.kind <= K.LastCompoundAssignment && ts.isElementAccessExpression(strip(node.left))
          && ![K.BarBarEqualsToken, K.QuestionQuestionEqualsToken, K.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind)) {
        const target = strip(node.left);
        const kind = types.typedElementKind(target, env.s);
        if (kind) {
          const op = node.operatorToken.getText(source).slice(0, -1);
          const recv = strip(target.expression);
          if (ts.isExpressionStatement(node.parent) && ts.isIdentifier(recv)) {
            const sym = checker.getSymbolAtLocation(recv);
            let reassigned = false;
            (function scan(n) {
              if (reassigned || !n) return;
              if (ts.isBinaryExpression(n) && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment
                  && ts.isIdentifier(strip(n.left)) && checker.getSymbolAtLocation(strip(n.left)) === sym) {
                reassigned = true;
                return;
              }
              ts.forEachChild(n, scan);
            })(target.argumentExpression);
            (function scan(n) {
              if (reassigned || !n) return;
              if (ts.isBinaryExpression(n) && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment
                  && ts.isIdentifier(strip(n.left)) && checker.getSymbolAtLocation(strip(n.left)) === sym) {
                reassigned = true;
                return;
              }
              ts.forEachChild(n, scan);
            })(node.right);
            if (!reassigned) {
              const recvName = localName(sym) ?? recv.text;
              const idxVar = '__tsr_ci' + node.pos;
              const oldVar = '__tsr_co' + node.pos;
              edits.push({ pos: node.getStart(source), end: target.argumentExpression.getStart(source), text: `{ const ${idxVar} = ` });
              visit(target.argumentExpression);
              edits.push({ pos: target.argumentExpression.end, end: node.right.getStart(source), text: `; const ${oldVar} = ${recvName}[${idxVar}] ?? NaN; ${recvName}[${idxVar}] = ${oldVar} ${op} (`, after: true });
              visit(node.right);
              edits.push({ pos: node.end, end: node.parent.end, text: '); }', after: true });
              return;
            }
          }
          const name = compoundHelper(node, kind, op);
          edits.push({ pos: node.getStart(source), end: target.getStart(source), text: name + '(' + name + 'Read(' });
          visit(target.expression);
          edits.push({ pos: target.expression.end, end: target.argumentExpression.getStart(source), text: ', ', after: true });
          visit(target.argumentExpression);
          edits.push({ pos: target.argumentExpression.end, end: node.right.getStart(source), text: '), (', after: true });
          visit(node.right);
          edits.push({ pos: node.end, end: node.end, text: '))', after: true });
          return;
        }
      }
      // Prefix and postfix typed updates share the same checked read and store.
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)
          && ts.isElementAccessExpression(strip(node.operand)) && types.typedElementKind(strip(node.operand), env.s)) {
        const target = strip(node.operand);
        const kind = types.typedElementKind(target, env.s);
        const delta = node.operator === K.PlusPlusToken ? '1' : '-1';
        const name = incrementHelper(node, kind);
        edits.push({ pos: node.getStart(source), end: target.getStart(source), text: `${name}(` });
        visit(target.expression);
        edits.push({ pos: target.expression.end, end: target.argumentExpression.getStart(source), text: ', ', after: true });
        visit(target.argumentExpression);
        edits.push({ pos: target.argumentExpression.end, end: node.end, text: `, ${delta}, ${ts.isPrefixUnaryExpression(node)})`, after: true });
        return;
      }
      const copy = ts.isForInStatement(node) && types.instanceCopy(node, env.s);
      if (copy) {
        const assignments = copy.fields.map(key => `${copy.target.text}.${key} = this.${key};`);
        edits.push({ pos: node.getStart(source), end: node.end, text: '{ ' + assignments.join(' ') + ' }' });
        return;
      }
      const scalarCopy = ts.isForInStatement(node) && types.scalarCopy(node, env.s);
      if (scalarCopy) {
        const srcExpr = localName(checker.getSymbolAtLocation(scalarCopy.source)) ?? scalarCopy.source.text;
        const dst = localName(checker.getSymbolAtLocation(scalarCopy.target)) ?? scalarCopy.target.text;
        const src = '__tsr_src';
        const parts = [`const ${src} = ${srcExpr}!;`];
        for (const { cls, fields } of scalarCopy.entries) {
          if (cls !== scalarCopy.base && !reachable.has(declarationOf.get(cls.symbol))) continue;
          const liveFields = fields.filter(({ key }) => !cls.members.has(key) || liveMember(key));
          if (!liveFields.length) continue;
          const assigns = liveFields.map(({ key, nullable }) => nullable
            ? `if (${src}.${key} !== null && ${src}.${key} !== ${dst}.${key}) ${dst}.${key} = ${src}.${key};`
            : `if (${src}.${key} !== ${dst}.${key}) ${dst}.${key} = ${src}.${key};`).join(' ');
          if (cls === scalarCopy.base) parts.push(assigns);
          else {
            const clsName = classValue(cls, classRef);
            parts.push(`if (${src} instanceof ${clsName} && ${dst} instanceof ${clsName}) { ${assigns} }`);
          }
        }
        edits.push({ pos: node.getStart(source), end: node.end, text: '{ ' + parts.join(' ') + ' }' });
        return;
      }
      // `for (var k in a) o[k] = a[k];` of an array: its indexes, counted.
      const indexCopy = ts.isForInStatement(node) && types.indexCopy(node, env.s);
      if (indexCopy) {
        const key = indexCopy.key.text;
        edits.push({ pos: node.getStart(source), end: node.expression.getStart(source), text: `for (let ${key} = 0; ${key} < ` });
        visit(node.expression);
        edits.push({ pos: node.expression.end, end: indexCopy.body.getStart(source), text: `.length; ${key}++) `, after: true });
        visit(indexCopy.body);
        edits.push({ pos: indexCopy.body.end, end: node.end, text: '', after: true });
        return;
      }
      // `for (var k in a) o[k] = a[k];` over records: `o = { ...o, ...a };`.
      if (ts.isForInStatement(node) && types.isCopyLoop(node, env.s)) {
        const { target, source: from } = types.copyLoop(node);
        const guard = types.copyLoopMayBeEmpty(node, env.s) ? `if (${from.text}) ` : '';
        edits.push({ pos: node.getStart(source), end: node.end, text: `${guard}${target.text} = { ...${target.text}, ...${from.text} };` });
        return;
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && ts.isElementAccessExpression(node.left)) {
        const target = node.left;
        const store = types.mixedArrayAccess(target, env.s, classRef, node);
        if (store) {
          const name = mixedStoreHelper(node, store);
          const receiver = target.expression;
          const index = target.argumentExpression;
          mixedReceivers.add(receiver);
          const start = receiver.getStart(source);
          edits.push({ pos: start, end: start, text: name + '(' });
          visit(receiver);
          edits.push({ pos: receiver.end, end: index.getStart(source), text: ', ', after: true });
          visit(index);
          edits.push({ pos: index.end, end: node.right.getStart(source), text: ', ', after: true });
          visit(node.right);
          edits.push({ pos: node.end, end: node.end, text: ')', after: true, outermost: true });
          return;
        }
      }
      // `(list[i] = v)` of a typed array whose value is used: a helper that stores `v` and returns
      // it (the assigned number, not the element it converts to).
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && ts.isElementAccessExpression(strip(node.left))
          && types.typedStore(strip(node.left), env.s)) {
        // Unused: a statement, a `for` head, or a comma operand whose value is unused.
        const unusedValue = expression => {
          let outer = expression;
          while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
          const parent = outer.parent;
          return ts.isExpressionStatement(parent) || ts.isForStatement(parent) && (parent.incrementor === outer || parent.initializer === outer)
            || ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.CommaToken && (parent.left === outer || unusedValue(parent));
        };
        const target = strip(node.left);
        const store = types.typedStore(target, env.s);
        if (!throwsInstead(node, env.s) && (store.missing.length || (store.type && store.type !== 'number') || !unusedValue(node))) {
          const name = storeHelper(node, store);
          edits.push({ pos: node.getStart(source), end: target.getStart(source), text: `${name}(` });
          visit(target.expression);
          edits.push({ pos: target.expression.end, end: target.argumentExpression.getStart(source), text: ', ' });
          visit(target.argumentExpression);
          edits.push({ pos: target.argumentExpression.end, end: node.right.getStart(source), text: ', ' });
          visit(node.right);
          edits.push({ pos: node.right.end, end: node.end, text: ')', after: true });
          return;
        }
      }
      // A typed array element read not proved inside the array, whose value is used other than
      // as an operand (where outside the array it is NaN, see isNanOperand) or in an equality
      // test: asserted, so a read outside the array stops the program rather than continuing
      // differently.
      if (ts.isElementAccessExpression(node) && types.isUncheckedElement(node, env.s) && !types.isNanOperand(node, env.s)
          && !types.isStoredElement(node, env.s)
          && !isWriteTarget(node) && !(ts.isBinaryExpression(node.parent) && [K.QuestionQuestionToken, K.EqualsEqualsEqualsToken,
            K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken].includes(node.parent.operatorToken.kind))
          && !ts.isTypeOfExpression(node.parent) && !(model.inBounds(node) || types.isEvidenceInBounds(node, env.s))) {
        // As a condition, NaN is falsy as `undefined` is.
        let outer = node;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        const parent = outer.parent;
        const condition = ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken
          || (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === outer
          || (ts.isConditionalExpression(parent) || ts.isForStatement(parent)) && parent.condition === outer
          || (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === outer
          || ts.isForStatement(parent) && parent.condition === outer;
        const topBodyDecl = ts.isVariableDeclaration(parent) && parent.initializer === outer && ts.isIdentifier(parent.name)
          && ts.isVariableDeclarationList(parent.parent) && ts.isVariableStatement(parent.parent.parent)
          && ts.isBlock(parent.parent.parent.parent) && ts.isFunctionLike(parent.parent.parent.parent.parent);
        const varInfo = topBodyDecl ? types.variable(parent, classRef, env.s) : undefined;
        const optionalInit = Boolean(varInfo && (varInfo.nullable === 'undefined' || varInfo.nullable === 'both'));
        const callArg = ts.isCallExpression(parent) && parent.arguments.includes(outer);
        if (optionalInit) {
          // The variable already accepts `undefined` (e.g. `var cln = c[0]` in fflate);
          // keep the unchecked read optional rather than panicking on an empty typed array.
        } else if (condition || callArg) {
          edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
          edits.push({ pos: node.end, end: node.end, text: ' ?? NaN)', after: true });
        } else edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      }
      // `{ ...(value || {}) }`: spreading an object that is not there copies nothing either.
      if (ts.isSpreadAssignment(node) && types.needlessDefault(node, env.s)) {
        const choice = strip(node.expression);
        visit(choice.left);
        edits.push({ pos: choice.left.end, end: choice.end, text: '', after: true });
        return;
      }
      // `nothing[k]` of a value always `undefined` (or `null`): JavaScript's TypeError, thrown
      // after the key is evaluated.
      if (ts.isElementAccessExpression(node) && types.nothingRead(node, env.s)) {
        const name = nothingReadHelper(node, types.nothingRead(node, env.s));
        let value = node;
        while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
        const assignment = value.parent;
        if (throwsInstead(assignment, env.s)) {
          // (A statement helper returns `void`: code after it stays reachable to the compiler.)
          const statement = nothingReadHelper(node, types.nothingRead(node, env.s), true);
          edits.push({ pos: assignment.getStart(source), end: node.argumentExpression.getStart(source), text: `${statement}(` });
          edits.push({ pos: node.argumentExpression.end, end: assignment.end, text: ')', after: true });
          visit(node.argumentExpression);
          return;
        }
        edits.push({ pos: node.getStart(source), end: node.argumentExpression.getStart(source), text: `${name}(` });
        edits.push({ pos: node.argumentExpression.end, end: node.end, text: ')', after: true });
        visit(node.argumentExpression);
        return;
      }
      // A hole of an array literal held by a variable whose every use reads an element: reads of
      // a hole and of `undefined` agree (only `in`, own keys and iteration tell them apart).
      if (ts.isOmittedExpression(node) && ts.isArrayLiteralExpression(node.parent) && onlyElementReads(node.parent)) {
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: 'undefined' });
        return;
      }
      if (ts.isExpression(node) && types.isMixedIndexKey(node, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: mixedIndexHelper(node) + '(' });
        edits.push({ pos: node.end, end: node.end, text: ')', after: true, outermost: true });
      }
      const convertUpdate = ts.isBinaryExpression(node) && types.convertsUpdate(node, env.s);
      const convertOperand = ts.isExpression(node) && types.isNumberOperand(node, env.s);
      if (convertOperand || convertUpdate) {
        const number = checker.resolveName('Number', node, ts.SymbolFlags.Value, false);
        if (number?.valueDeclaration?.getSourceFile() === source) jsFail(node, 'Number is shadowed at a numeric conversion');
      }
      if (convertOperand) {
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: 'Number(' });
        // (It wraps every edit inside the operand: its parenthesis closes last.)
        edits.push({ pos: node.end, end: node.end, text: ')', after: true, outermost: true });
      }
      const operation = ts.isBinaryExpression(node) && types.primitiveOperation(node, env.s);
      // Capture a nested receiver before reading its field. The RHS can
      // replace the receiver or mutate that field before the write.
      if (ts.isBinaryExpression(node) && ts.isExpressionStatement(node.parent)
          && ts.isPropertyAccessExpression(node.left)
          && (convertUpdate || operation && node.operatorToken.kind === K.PlusEqualsToken
            || types.updatesOptionalNumber(node, env.s)
              && !ts.isIdentifier(node.left.expression) && node.left.expression.kind !== K.ThisKeyword)) {
        const receiver = node.left.expression;
        let base = 'tsrUpdateTarget';
        while (source.identifiers.has(base)) base += '_';
        const field = base + '.' + node.left.name.text;
        const op = node.operatorToken.getText(source).slice(0, -1);
        const read = operation ? primitiveHelper(node, operation) + '(' + field + ','
          : (convertUpdate ? 'Number(' + field + ')' : '(' + field + ' ?? NaN)') + ' ' + op + ' (';
        const pos = node.getStart(source);
        edits.push({ pos, end: pos, text: '{ const ' + base + ' = ' });
        visit(receiver);
        edits.push({ pos: receiver.end, end: node.operatorToken.end, after: true,
          text: (types.mayBeEmpty(node.left) ? '!' : '') + '; ' + field + ' = ' + read });
        visit(node.right);
        edits.push({ pos: node.end, end: node.parent.end, text: '); }', after: true, outermost: true });
        return;
      }
      if (operation) {
        const name = primitiveHelper(node, operation);
        const assign = node.operatorToken.kind === K.PlusEqualsToken;
        const target = strip(node.left);
        if (assign && !ts.isIdentifier(target) && !(ts.isPropertyAccessExpression(target)
            && target.expression.kind === K.ThisKeyword)) jsFail(node, 'mixed += needs a local or a field of this');
        const start = node.getStart(source);
        const renamed = assign && ts.isIdentifier(target) && localName(checker.getSymbolAtLocation(target));
        const prefix = assign ? (renamed || target.getText(source)) + ' = ' : '';
        edits.push({ pos: start, end: start, text: prefix + name + '(' });
        visit(node.left);
        edits.push({ pos: node.operatorToken.getStart(source), end: node.operatorToken.end, text: ',' });
        visit(node.right);
        edits.push({ pos: node.end, end: node.end, text: ')', after: true, outermost: true });
        return;
      }
      // `String.fromCharCode.apply(null, list)` of a built-in that ignores its receiver, over an
      // array or typed array: `String.fromCharCode(...list)` reads the same elements.
      if (ts.isCallExpression(node) && node.arguments.length === 2 && ts.isPropertyAccessExpression(strip(node.expression))
          && strip(node.expression).name.text === 'apply' && [K.NullKeyword].includes(strip(node.arguments[0]).kind)
          && ['String.fromCharCode', 'String.fromCodePoint', 'Math.max', 'Math.min'].includes(strip(strip(node.expression).expression).getText(source))
          && types.isListArgument(node.arguments[1], env.s)) {
        const callee = strip(node.expression);
        const kind = types.listArgumentKind(node.arguments[1], env.s);
        if (callee.expression.getText(source) === 'String.fromCharCode' && kind !== 'array') {
          // Over a typed array: a helper adding one code unit per element (the same string).
          const name = fromCharCodesHelper(node, kind);
          edits.push({ pos: node.getStart(source), end: node.arguments[1].getStart(source), text: `${name}(` });
          visit(node.arguments[1]);
          return;
        }
        edits.push({ pos: callee.expression.end, end: node.arguments[1].getStart(source), text: '(...' });
        visit(node.arguments[1]);
        return;
      }
      if (ts.isExpression(node) && types.assertsArgument(node, env.s)) edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      // With noUncheckedIndexedAccess off, the checker would narrow a
      // local to the element type as soon as this read initializes it.
      if (ts.isElementAccessExpression(node) && types.isNanOperand(node.argumentExpression, env.s)) {
        let outer = node;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        const parent = outer.parent;
        const declaration = ts.isVariableDeclaration(parent) && parent.initializer === outer ? parent
          : ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.right === outer
            && ts.isIdentifier(parent.left) && checker.getSymbolAtLocation(parent.left)?.valueDeclaration;
        if (declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
          const inferred = types.variable(declaration, classRef, env.s);
          if (inferred.nullable === 'undefined' || inferred.nullable === 'both') {
            edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
            edits.push({ pos: node.end, end: node.end, text: ' as ' + inferred.text + ')', after: true, outermost: true });
          }
        }
      }
      // An array-like element write whose index may be `undefined` asserts it.
      if (ts.isElementAccessExpression(node) && types.assertsIndex(node, env.s)) {
        edits.push({ pos: node.argumentExpression.end, end: node.argumentExpression.end, text: '!', after: true });
      }
      if (ts.isVariableDeclarationList(node)) varList(node, edits, classRef, typed);
      // A read proved to be inside its array (see inBounds) is never `undefined`.
      if (ts.isElementAccessExpression(node) && !isWriteTarget(node) && (model.inBounds(node) || types.isEvidenceInBounds(node, env.s))
        && !types.holdsEmptyElements(node, env.s)) {
        edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      }
      const mixed = (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node) && ['length', 'byteLength'].includes(node.name.text))
        && !node.questionDotToken && !isWriteTarget(node) && !ts.isDeleteExpression(node.parent)
        && types.mixedArrayAccess(node, env.s, classRef);
      if (mixed) {
        const name = mixedReadHelper(node, mixed);
        const receiver = node.expression;
        mixedReceivers.add(receiver);
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: name + '(' });
        visit(receiver);
        if (mixed.indexed) {
          const index = node.argumentExpression;
          edits.push({ pos: receiver.end, end: index.getStart(source), text: ', ', after: true });
          visit(index);
          edits.push({ pos: index.end, end: node.end, text: ')', after: true });
        } else edits.push({ pos: receiver.end, end: node.end, text: ')', after: true });
        return;
      }
      // A member access on a value that may be `null` or `undefined` throws a TypeError in
      // JavaScript; the access asserts its receiver (the native code panics, and a catch clause
      // around it fails closed).
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && !node.questionDotToken
          && types.mayBeEmpty(node) && !(ts.isElementAccessExpression(node) && isWriteTarget(node) && neverEmpty(node.expression, classRef))
          && !(ts.isPropertyAccessExpression(strip(node.expression)) && !isAssignmentTarget(strip(node.expression))
            && types.isDefiniteRead(strip(node.expression), env.s))) {
        edits.push({ pos: node.expression.end, end: node.expression.end, text: '!', after: true });
      }
      // Non-string primitive dictionary keys use JavaScript's property name conversion.
      if (ts.isElementAccessExpression(node) && types.convertsKey(node, env.s)) {
        const key = node.argumentExpression;
        edits.push({ pos: key.getStart(source), end: key.getStart(source), text: 'String(' });
        edits.push({ pos: key.end, end: key.end, text: ')', after: true });
      }
      const arrayLike = arrayLikeHelper(node, classRef, typed);
      if (arrayLike) edits.push({ pos: node.expression.getStart(source), end: node.expression.end, text: arrayLike });
      // A regular expression's `test`/`exec` argument, or a `hasOwnProperty.call` key, that may be
      // `null` or `undefined`.
      for (const argument of ts.isCallExpression(node) ? node.arguments : []) {
        if (!types.convertsKey(argument, env.s)) continue;
        edits.push({ pos: argument.getStart(source), end: argument.getStart(source), text: 'String(' });
        edits.push({ pos: argument.end, end: argument.end, text: ')', after: true });
      }
      // `for (k in x)` over a local that may be null or undefined runs no iteration then: the
      // loop is guarded (not where the guard would take an enclosing `if`'s `else`, or a label).
      if (ts.isForInStatement(node) && ts.isIdentifier(node.expression) && !ts.isLabeledStatement(node.parent)
          && !(ts.isIfStatement(node.parent) && node.parent.thenStatement === node && node.parent.elseStatement)
          && types.mayBeEmptyRead(node.expression, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: `if (${node.expression.text} != null) ` });
      }
      // `a.indexOf(x)` for an `x` that may be null or undefined, which no element is: nothing is
      // found then (`-1`, or `false` for `includes`).
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.arguments.length === 1
          && ts.isIdentifier(node.arguments[0]) && types.searchesAbsent(node, env.s)) {
        const missing = node.expression.name.text === 'includes' ? 'false' : '-1';
        edits.push({ pos: node.getStart(source), end: node.getStart(source), text: `(${node.arguments[0].text} == null ? ${missing} : ` });
        edits.push({ pos: node.end, end: node.end, text: ')', after: true });
      }
      // A local that closures assign is read at its declared type (`(o as Leaf | null)`): the
      // checker's narrowing ignores that a call in between may run such a closure, and would
      // carry that into copies (`const after = o`).
      if (ts.isIdentifier(node) && !isAssignmentTarget(node) && !ts.isShorthandPropertyAssignment(node.parent)
          && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node) && !(ts.isParameter(node.parent) && node.parent.name === node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const declaration = symbol?.valueDeclaration;
        if (declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
            && ts.findAncestor(declaration, isFunctionNode) && types.changedByClosure(symbol)) {
          const inferred = types.variable(declaration, classRef, env.s);
          if (!inferred.error && inferred.nullable) {
            edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
            // (Before any assertion of the read itself, which then applies to the cast.)
            edits.push({ pos: node.end, end: node.end, text: ` as ${typed(inferred, declaration, 'variable ' + declaration.name.text)})` });
          }
        }
      }
      // An optional numeric compound assignment reads the old value before
      // evaluating its right operand. Only repeat a stable reference base.
      if (ts.isBinaryExpression(node) && (convertUpdate || types.updatesOptionalNumber(node, env.s))) {
        const target = strip(node.left);
        const receiver = ts.isPropertyAccessExpression(target) && strip(target.expression);
        const stableChain = expr => {
          if (!expr) return false;
          if (expr.kind === K.ThisKeyword) return true;
          if (ts.isIdentifier(expr)) return !types.changedByClosure(checker.getSymbolAtLocation(expr));
          if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken) return stableChain(strip(expr.expression));
          return false;
        };
        if (ts.isIdentifier(target) || stableChain(receiver)) {
          const name = ts.isIdentifier(target) ? localName(checker.getSymbolAtLocation(target)) ?? target.text
            : receiver.getText(source) + (types.mayBeEmpty(target) ? '!' : '') + '.' + target.name.text;
          visit(node.left);
          const op = node.operatorToken.getText(source).slice(0, -1);
          edits.push({ pos: node.operatorToken.getStart(source), end: node.operatorToken.end,
            text: '= ' + (convertUpdate ? 'Number(' + name + ')' : '(' + name + ' ?? NaN)') + ' ' + op + ' (' });
          visit(node.right);
          edits.push({ pos: node.end, end: node.end, text: ')', after: true });
          return;
        }
      }
      // Prefix yields the new number. For postfix, save the old number before
      // assigning, since reversing the arithmetic loses precision and -0.
      if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)
          && ts.isIdentifier(strip(node.operand)) && types.updatesOptionalNumber(node, env.s)
          && !ts.isExpressionStatement(node.parent) && !(ts.isForStatement(node.parent) && node.parent.incrementor === node)) {
        const operand = strip(node.operand);
        const name = localName(checker.getSymbolAtLocation(operand)) ?? operand.text;
        const op = node.operator === K.PlusPlusToken ? '+' : '-';
        const write = `${name} = (${name} ?? NaN) ${op} 1`;
        if (ts.isPrefixUnaryExpression(node)
            && checker.resolveName('Number', node, ts.SymbolFlags.Value, false)?.valueDeclaration?.getSourceFile() === source) {
          jsFail(node, 'Number is shadowed at a prefix update');
        }
        const text = ts.isPostfixUnaryExpression(node) ? `${previousNumberHelper(node)}(${name} ?? NaN, ${write})` : `Number(${write})`;
        edits.push({ pos: node.getStart(source), end: node.end, text });
        return;
      }
      // `i++` or `o.f++` (as a statement) of a number or `undefined`:
      // `o.f = (o.f ?? NaN) + 1`, as JavaScript converts `undefined` to `NaN`.
      if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)
          && (ts.isExpressionStatement(node.parent) || ts.isForStatement(node.parent) && node.parent.incrementor === node)
          && types.updatesOptionalNumber(node, env.s)) {
        const operand = strip(node.operand);
        const indexed = ts.isElementAccessExpression(operand) && ts.isNumericLiteral(operand.argumentExpression);
        const receiver = (ts.isPropertyAccessExpression(operand) || indexed) && !operand.questionDotToken ? strip(operand.expression) : undefined;
        const plainReceiver = receiver && (receiver.kind === K.ThisKeyword
          || ts.isIdentifier(receiver) && !types.changedByClosure(checker.getSymbolAtLocation(receiver)));
        // (One Get and one Set, as the update does, so an accessor sees the same calls.)
        if (!ts.isIdentifier(operand) && !plainReceiver) jsFail(node, 'an optional numeric update needs a binding or a field of a name or `this`');
        const member = indexed
          ? (types.sharedUse(operand.expression, env.s) ? '.items[' : '[') + operand.argumentExpression.getText() + ']'
          : '.' + (operand.name?.text ?? '');
        const copy = ts.isIdentifier(operand) ? localName(checker.getSymbolAtLocation(operand)) ?? operand.text
          : `${receiver.kind === K.ThisKeyword ? 'this' : receiver.text}${types.mayBeEmpty(operand) ? '!' : ''}${member}`;
        const step = node.operator === K.PlusPlusToken ? '+' : '-';
        const update = ` = (${copy} ?? NaN) ${step} 1`;
        if (ts.isPrefixUnaryExpression(node)) {
          edits.push({ pos: node.getStart(source), end: node.operand.getStart(source), text: '' });
          edits.push({ pos: node.operand.end, end: node.operand.end, text: update, after: true });
        } else edits.push({ pos: node.operand.end, end: node.end, text: update });
      }
      // `s.match(re)` of a regular expression known at compile time without the `g` flag is
      // `re.exec(s)` (String.prototype.match then runs RegExpExec): its result is an exec
      // array. `re` is a name or property path whose value folds (no read in it can run code
      // or change), so evaluating it before `s` changes nothing.
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'match'
          && !node.expression.questionDotToken && node.arguments.length === 1) {
        const pattern = strip(node.arguments[0]);
        const path = expression => ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression) && !expression.questionDotToken && path(strip(expression.expression));
        if (path(pattern)) {
          const values = foldValues(pattern);
          if (!values.error && values.length && values.every(({ value }) => value instanceof RegExp && !value.global)) {
            edits.push({ pos: node.getStart(source), end: node.expression.expression.getStart(source), text: `${pattern.getText(source)}.exec(` });
            edits.push({ pos: node.expression.expression.end, end: node.end, text: ')' });
          }
        }
      }
      // A dictionary read of a key an own-key test just proved present.
      if (ts.isElementAccessExpression(node) && !isAssignmentTarget(node) && types.isPresentRead(node, env.s)) {
        edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      }
      if (ts.isCallExpression(node) && !node.questionDotToken && ts.isElementAccessExpression(node.expression)) {
        let base = node.expression;
        while (ts.isElementAccessExpression(base)) base = strip(base.expression);
        if (model.tables.has(base) && !types.isPresentRead(node.expression, env.s)) {
          edits.push({ pos: node.expression.end, end: node.expression.end, text: '!', after: true });
        }
      }
      // The object a `for...in` iterates, read in its body, is neither null nor undefined.
      if (ts.isIdentifier(node) && !isAssignmentTarget(node) && !ts.isShorthandPropertyAssignment(node.parent)
          && types.isIteratedObjectRead(node)) {
        edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      }
      // A hoisted field read through a handle whose every instance has assigned it.
      // An update (`x.n++`, `x.n += 1`) reads it first.
      if (ts.isPropertyAccessExpression(node) && !isAssignmentTarget(node) && types.isDefiniteRead(node, env.s)) {
        // A field that stores `null` too only loses `undefined`: `(x.f as T | null)` (a
        // receiver of a member read asserts both: reading a member of null throws).
        const receiver = (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && node.parent.expression === node;
        const stored = !receiver && types.definiteReadType(node, classRef, env.s);
        if (stored && !stored.error && stored.nullable === 'null') {
          edits.push({ pos: node.getStart(source), end: node.getStart(source), text: '(' });
          edits.push({ pos: node.end, end: node.end, text: ` as ${typed(stored, node, 'property ' + node.name.text)})`, after: true });
        } else edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      } else if ((ts.isPropertyAccessExpression(node) || ts.isIdentifier(node)) && !isAssignmentTarget(node)
          && !ts.isShorthandPropertyAssignment(node.parent) && types.isDereferencedRead(node, env.s)) {
        // Read after a statement that read one of its members (see infer's dereferences).
        edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      }
      // `this` of a top-level function is its `__this` parameter, or `undefined` when every
      // call of the copy passes that. A module receiver is only compared (see receiverMode).
      if (node.kind === K.ThisKeyword) {
        const scope = ownThisScope(node);
        if (scope && types.callbackReceiver(scope, env.s, classRef)) {
          edits.push({ pos: node.getStart(source), end: node.end, text: receiverName(scope) });
          return;
        }
      }
      if (node.kind === K.ThisKeyword && env.thisOf && ownThisScope(node) === env.thisOf) {
        if (env.thisMode === 'module') jsFail(node, '`this` here is a module\'s exports object, which compiled code cannot hold; only comparing it with undefined or null is supported');
        edits.push({ pos: node.getStart(source), end: node.end, text: env.thisMode === 'undefined' ? 'undefined' : '__this' });
      }
      if (ts.isIdentifier(node) && env.thisAliases?.size && !ts.isVariableDeclaration(node.parent)
          && env.thisAliases.has(checker.getSymbolAtLocation(node))) {
        jsFail(node, `${node.text} holds a module's exports object (this), which compiled code cannot hold; only comparing it with undefined or null is supported`);
      }
      const listener = ts.isCallExpression(node) && types.callsWithReceiver(node, env.s, classRef);
      if (listener) {
        const callee = strip(node.expression);
        if (listener.ignoresReceiver) {
          const [receiver, next] = node.arguments;
          if (listener.signature) {
            const helper = listenerHelper(node, typed(listener.signature, node, 'listener'), listener.missing);
            const pos = callee.expression.getStart(source);
            edits.push({ pos, end: pos, text: helper + '(' });
          }
          edits.push({ pos: callee.expression.end, end: callee.end, text: listener.signature ? ')' : '', after: true });
          visit(callee.expression);
          // Arguments none of the functions take, when evaluating them has no effect.
          const surplus = node.arguments.slice(1 + listener.takes);
          const kept = surplus.length && surplus.every(arg => ts.isIdentifier(strip(arg)) && effectFree(arg)) ? listener.takes : node.arguments.length - 1;
          const end = kept ? next.getStart(source) : node.arguments.end;
          edits.push({ pos: receiver.getStart(source), end: next ? end : receiver.end, text: '' });
          for (const argument of node.arguments.slice(1, 1 + kept)) visit(argument);
          if (kept && kept < node.arguments.length - 1) edits.push({ pos: node.arguments[kept].end, end: node.arguments.end, text: '', after: true });
          return;
        }
        if (listener.signature) {
          const helper = listenerHelper(node, typed(listener.signature, node, 'listener'), listener.missing);
          const pos = callee.expression.getStart(source);
          edits.push({ pos, end: pos, text: helper + '(' });
        }
        edits.push({ pos: callee.expression.end, end: callee.end, text: listener.signature ? ')' : '', after: true });
        visit(callee.expression);
        for (const arg of node.arguments) visit(arg);
        return;
      }
      // `Base.prototype.m.call(this, ...)` of an overridden method.
      const inherited = ts.isCallExpression(node) && types.inheritedCall(node);
      if (inherited) {
        const [receiver, next] = node.arguments;
        edits.push({ pos: node.getStart(source), end: next ? next.getStart(source) : receiver.end, text: `super.${inherited}(` });
        for (const argument of node.arguments.slice(1)) visit(argument);
        return;
      }
      // `f.call(x, ...)` of a top-level function taking `__this`.
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(strip(node.expression)) && strip(node.expression).name.text === 'call') {
        const callee = strip(node.expression);
        const target = strip(callee.expression);
        const decl = (ts.isIdentifier(target) || ts.isPropertyAccessExpression(target)) && model.valueAt(target)?.valueDeclaration;
        const calleeS = decl && types.freeThis(decl) ? types.calleeVariant(node, env.s) : undefined;
        if (calleeS !== undefined) {
          // A function no class holds: its copy for this receiver, which it takes as `__this`
          // or (a constant receiver) not at all, when evaluating it has no effect.
          const name = env.name(decl, calleeS, ts.isIdentifier(target) ? target : target.name);
          const named = ts.isIdentifier(target) ? target : target.name;
          if (name !== named.text) edits.push({ pos: named.getStart(source), end: named.end, text: name });
          edits.push({ pos: callee.expression.end, end: callee.end, text: '' });
          if (receiverMode(decl, calleeS) !== 'param') {
            const [receiver, next] = node.arguments;
            const plain = strip(receiver);
            const pure = ts.isIdentifier(plain) || plain.kind === K.ThisKeyword || plain.kind === K.NullKeyword || ts.isLiteralExpression(plain);
            if (!pure) jsFail(receiver, 'a receiver the function does not take must be a name or a literal (evaluating it must have no effect)');
            edits.push({ pos: receiver.getStart(source), end: next ? next.getStart(source) : receiver.end, text: '' });
            for (const argument of node.arguments.slice(1)) visit(argument);
            return;
          }
        } else if (decl && types.specializable(decl) && readsThis(decl)) {
          if (!node.arguments.length) jsFail(node, 'call() of a function using `this` needs a receiver');
          edits.push({ pos: callee.expression.end, end: callee.end, text: '' });
        }
      }
      // A constant property of a function is a module constant.
      const owner = constantRead(node);
      if (owner) {
        if (isWriteTarget(node)) jsFail(node, `assignment to the constant property ${node.name.text} of function ${owner.name}`);
        const base = strip(node.expression);
        edits.push({ pos: node.getStart(source), end: node.end, text: env.constant(owner, node.name.text, base) });
        return;
      }
      // A call of a top-level function names the copy for its instantiation.
      if (ts.isCallExpression(node)) {
        const callee = strip(node.expression);
        const target = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : undefined;
        const decl = target && specializedAt(target);
        if (decl) {
          const copies = types.copiesOf(decl);
          const variant = types.calleeVariant(node, env.s) ?? (copies.length === 1 ? copies[0] : '');
          const name = env.name(decl, variant, target);
          // A directly exported local function is emitted as a declaration.
          // Its CommonJS exports object no longer exists in the typed module.
          const localExport = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
            && callee.expression.text === 'exports' && decl.getSourceFile() === source
            && moduleOf(decl).exports.get(target.text)?.value === decl && !usesThis(decl);
          if (localExport) edits.push({ pos: callee.getStart(source), end: callee.end, text: name });
          else if (name !== target.text) edits.push({ pos: target.getStart(source), end: target.end, text: name });
          if (types.methodRelay(types.calleeVariant(node, env.s))) {
            edits.push({ pos: node.arguments[0].getStart(source), end: node.arguments[2].getStart(source), text: '' });
            visit(node.arguments[2]);
            return;
          }
        }
      }
      const position = types.argumentParameter(node);
      if (position && !(ts.isFunctionDeclaration(position.parent) && splitParameter(position, env.s, classRef))) {
        edits.push({ pos: node.getStart(source), end: node.end, text: position.name.text });
        return;
      }
      const unnamed = types.unnamedPosition(node);
      if (unnamed && unnamed.index < types.callbackWidth(unnamed.fn, env.s)) {
        edits.push({ pos: node.getStart(source), end: node.end, text: extraArgumentName(unnamed.fn, unnamed.index) });
        return;
      }
      if (ts.isIdentifier(node) && node.text === 'arguments' && !checker.getSymbolAtLocation(node)?.valueDeclaration) {
        const owner = types.argumentList(node);
        const width = owner && types.callbackWidth(owner, env.s);
        if (width) {
          const values = Array.from({ length: width }, (_, i) => extraArgumentName(owner, i));
          edits.push({ pos: node.getStart(source), end: node.end, text: '[' + values.join(', ') + ']' });
          return;
        }
        jsFail(node, '`arguments` is unsupported');
      }
      // A record of callbacks passed field by field: `p.key` is the parameter `p_key`.
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        const decl = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
        const split = decl && ts.isParameter(decl) && ts.isFunctionDeclaration(decl.parent) && splitParameter(decl, env.s, classRef);
        const field = split && split.find(item => item.key === node.name.text);
        if (field) {
          edits.push({ pos: node.getStart(source), end: node.end, text: field.name });
          return;
        }
      }
      if (ts.isCallExpression(node)) {
        const callee = strip(node.expression);
        const decl = ts.isIdentifier(callee) ? specializedAt(callee) : undefined;
        if (decl) {
          const calleeS = types.calleeVariant(node, env.s) ?? '';
          decl.parameters.forEach((parameter, index) => {
            const split = splitParameter(parameter, calleeS, classRef);
            if (split && node.arguments[index]) splitArguments.push({ literal: node.arguments[index], split });
          });
        }
      }
      // An error given its own properties is an instance of a subclass declaring them.
      if (ts.isNewExpression(node)) {
        const errorClass = types.errorAllocation(node, classRef, env.s);
        if (errorClass?.error) jsFail(node, `cannot infer the type of the error: ${errorClass.error}`);
        if (errorClass && errorClass.text !== strip(node.expression).text) {
          edits.push({ pos: node.expression.getStart(source), end: node.expression.end, text: errorClass.text });
        }
      }
      // A shared array or dictionary is a handle: a literal creating one is wrapped, and a use of
      // the collection itself goes through the handle's `items`.
      if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node) || ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const wrapper = types.sharedAllocation(node, env.s);
        if (wrapper) {
          const name = classValue(wrapper, classRef);
          if (wrapper.inherits && isObjectCreate(node) && !isObjectCreateNull(node)) {
            // `Object.create(proto)`: an empty dictionary whose prototype is `proto`.
            const proto = node.arguments[0];
            const check = types.createsFromUndefined(node, env.s);
            edits.push({ pos: node.getStart(source), end: proto.getStart(source), text: `new ${name}(Object.create(null), ${check ? name + '.proto(' : ''}` });
            edits.push({ pos: proto.end, end: node.end, text: check ? '))' : ')' });
          } else {
            edits.push({ pos: node.getStart(source), end: node.getStart(source), text: `new ${name}(` });
            edits.push({ pos: node.end, end: node.end, text: wrapper.inherits ? ', null)' : ')', after: true });
          }
        }
      }
      if (ts.isExpression(node) && !(ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent)
          || ts.isNonNullExpression(node.parent)) && !mixedReceivers.has(node) && types.sharedUse(node, env.s)) {
        const wrapper = types.sharedUse(node, env.s);
        const parent = node.parent;
        const read = (ts.isElementAccessExpression(parent) || ts.isPropertyAccessExpression(parent)) && parent.expression === node
          && !isAssignmentTarget(parent) && !(ts.isDeleteExpression(parent.parent) && strip(parent.parent.expression) === parent);
        let target = parent;
        while (ts.isParenthesizedExpression(target.parent)) target = target.parent;
        const updated = (ts.isPrefixUnaryExpression(target.parent) || ts.isPostfixUnaryExpression(target.parent))
            && (target.parent.operator === K.PlusPlusToken || target.parent.operator === K.MinusMinusToken)
          || ts.isBinaryExpression(target.parent) && target.parent.left === target
            && target.parent.operatorToken.kind >= K.FirstCompoundAssignment && target.parent.operatorToken.kind <= K.LastCompoundAssignment;
        if (wrapper.inherits && parent.expression === node && updated) {
          // Reads through the chain, writes an own entry.
          jsFail(parent, 'an update of an entry of a dictionary with a prototype (Object.create) is unsupported');
        }
        if (wrapper.inherits && read) {
          // A read of a dictionary with a prototype walks the chain: `d.get(k)`.
          if (ts.isElementAccessExpression(parent)) {
            edits.push({ pos: node.end, end: parent.argumentExpression.getStart(source), text: '.get(' });
            edits.push({ pos: parent.argumentExpression.end, end: parent.end, text: ')' });
          } else {
            edits.push({ pos: node.end, end: parent.end, text: `.get(${JSON.stringify(parent.name.text)})` });
          }
        } else if (wrapper.inherits && ts.isForInStatement(parent) && parent.expression === node) {
          // `for (k in d)` also lists inherited keys: `for (k of d.keys())`.
          edits.push({ pos: parent.initializer.end, end: node.getStart(source), text: ' of ' });
          edits.push({ pos: node.end, end: node.end, text: '.keys()', after: true });
        } else if (wrapper.inherits && ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InKeyword) {
          jsFail(parent, '`in` of a dictionary with a prototype (Object.create) is unsupported');
        } else {
          edits.push({ pos: node.end, end: node.end, text: '.items', after: true });
        }
      }
      // `t.f = x += v` (also `=` inside) as a statement or an item of a comma list of one, with
      // `x` a local and `t.f` a chain of names not naming `x`: `x += v, t.f = x`. The target's
      // names are read after the inner assignment instead of before; it does not change them.
      if (ts.isExpressionStatement(node) || ts.isForStatement(node) && node.incrementor) {
        const items = [];
        (function flatten(expression) {
          if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === K.CommaToken) {
            flatten(expression.left);
            flatten(expression.right);
          } else items.push(expression);
        })(ts.isExpressionStatement(node) ? node.expression : node.incrementor);
        const names = expression => ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression) && names(expression.expression);
        for (const item of items) {
          if (!ts.isBinaryExpression(item) || item.operatorToken.kind !== K.EqualsToken || !names(item.left)) continue;
          const inner = strip(item.right);
          if (!ts.isBinaryExpression(inner) || !ts.isAssignmentOperator(inner.operatorToken.kind) || !ts.isIdentifier(strip(inner.left))) continue;
          const local = strip(inner.left).text;
          let mentions = false;
          (function scan(child) {
            if (ts.isIdentifier(child) && child.text === local) mentions = true;
            ts.forEachChild(child, scan);
          })(item.left);
          if (!mentions) localChains.push({ outer: item, inner, local });
        }
      }
      // `a = d[k] = v;` storing into a dictionary: `d[k] = v; a = d[k];`. Reading the entry back
      // gives the value just written (a dictionary has no accessors), and the receiver and key
      // are names, so evaluating them again has no effect.
      if (ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression) && node.expression.operatorToken.kind === K.EqualsToken
          && ts.isIdentifier(node.expression.left)) {
        const inner = strip(node.expression.right);
        const name = expression => ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression) && name(expression.expression)
          || expression.kind === K.ThisKeyword;
        if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === K.EqualsToken && ts.isElementAccessExpression(inner.left)
            && types.writesDictionary(inner.left, env.s) && name(inner.left.expression)
            && (ts.isIdentifier(inner.left.argumentExpression) || ts.isStringLiteral(inner.left.argumentExpression))) {
          chained.push({ statement: node, outer: node.expression, inner });
        }
      }
      // A direct function or method may receive surplus arguments. Keep
      // every argument observable by an override, rest parameter or arguments.
      if (ts.isCallExpression(node) && node.arguments.length && !node.arguments.some(ts.isSpreadElement)) {
        const targets = types.directTargets(node, env.s);
        if (targets?.length && targets.every(fn => fn.parameters.length < node.arguments.length
            && !fn.parameters.some(p => p.dotDotDotToken) && !readsArguments(fn))) {
          const count = Math.max(...targets.map(fn => fn.parameters.length));
          const unbound = child => ts.isIdentifier(child)
            ? !checker.getSymbolAtLocation(child)?.valueDeclaration
            : ts.forEachChild(child, unbound);
          if (node.arguments.slice(count).every(arg => effectFree(arg) && !unbound(arg))) {
            visit(node.expression);
            for (const arg of node.arguments.slice(0, count)) visit(arg);
            const pos = count ? node.arguments[count - 1].end : node.arguments.pos;
            edits.push({ pos, end: node.arguments.end, text: '', after: true });
            return;
          }
        }
      }
      ts.forEachChild(node, visit);
    })(root);
    for (const { literal, split } of splitArguments.reverse()) {
      const values = split.map(field => {
        const property = literal.properties.find(item => item.name.text === field.key);
        if (!property) return 'undefined';
        const value = property.initializer;
        const inside = edits.filter(edit => edit.pos >= value.getStart(source) && edit.end <= value.end);
        const text = new Output(source);
        text.slice(value.getStart(source), value.end, inside);
        return text.text;
      });
      edits.push({ pos: literal.getStart(source), end: literal.end, text: values.join(', ') });
    }
    for (const { outer, inner, local } of localChains) {
      const target = outer.left;
      const inside = edits.filter(edit => edit.pos >= target.getStart(source) && edit.end <= target.end);
      const text = new Output(source);
      text.slice(target.getStart(source), target.end, inside);
      for (const edit of inside) edits.splice(edits.indexOf(edit), 1);
      edits.push({ pos: outer.getStart(source), end: inner.getStart(source), text: '' });
      edits.push({ pos: inner.end, end: outer.end, text: `, ${text.text} = ${local}`, after: true });
    }
    for (const { statement, outer, inner } of chained) {
      const target = inner.left;
      const inside = edits.filter(edit => edit.pos >= target.getStart(source) && edit.end <= target.end);
      const text = new Output(source);
      text.slice(target.getStart(source), target.end, inside);
      // Braces only where one statement is expected (an `if` or loop body).
      const braces = !ts.isBlock(statement.parent) && !ts.isSourceFile(statement.parent) && !ts.isCaseClause(statement.parent)
        && !ts.isDefaultClause(statement.parent) && !ts.isModuleBlock(statement.parent);
      edits.push({ pos: outer.getStart(source), end: inner.getStart(source), text: braces ? '{ ' : '' });
      edits.push({ pos: inner.end, end: outer.end, text: `; ${outer.left.text} = ${text.text}${statement.getText(source).endsWith(';') ? '' : ';'}`, after: true });
      if (braces) edits.push({ pos: statement.end, end: statement.end, text: ' }', after: true });
    }
    // Two insertions at one position keep their order: the parameter type before `)`.
    edits.sort((a, b) => a.pos - b.pos || (a.after ? 1 : 0) - (b.after ? 1 : 0) || Number(a.outermost ?? 0) - Number(b.outermost ?? 0));
  }

  // The `var`s of a function that cannot become block-scoped: each is declared with `let` at
  // the top of its body, as JavaScript hoists it, and its declarations become assignments. A
  // declaration list naming one of them is hoisted whole; the other `var`s stay in place, where
  // a block-scoped `let` behaves as the `var` does.
  function hoistedVars(fn) {
    if (hoistedCache.has(fn)) return hoistedCache.get(fn);
    const found = new Map();
    (function visit(node) {
      if (node !== fn && isFunctionNode(node)) return;
      if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
        for (const declaration of node.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const symbol = checker.getSymbolAtLocation(declaration.name);
          // `var x` redeclaring a parameter is the parameter.
          if (symbol?.declarations?.some(ts.isParameter)) continue;
          if (!found.has(symbol)) found.set(symbol, declaration);
        }
      }
      ts.forEachChild(node, visit);
    })(fn);
    const hoisted = hoistedVarSymbols(checker, fn);
    const hoist = [...found].filter(([symbol]) => hoisted.has(symbol)).map(([, declaration]) => declaration);
    hoistedCache.set(fn, hoist);
    return hoist;
  }

  // Whether a function nested in `fn` reads the variable `declaration` declares.
  function closureRead(declaration, fn) {
    const symbol = checker.getSymbolAtLocation(declaration.name);
    let found = false;
    (function visit(node, nested) {
      if (found) return;
      if (nested && ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) found = true;
      ts.forEachChild(node, child => visit(child, nested || node !== fn && isFunctionNode(node)));
    })(fn, false);
    return found;
  }

  // Whether a `var` declaration list is hoisted (see hoistedVars).
  function hoistedList(list, fn) {
    const hoisted = new Set(hoistedVars(fn).map(declaration => checker.getSymbolAtLocation(declaration.name)));
    return list.declarations.some(declaration => ts.isIdentifier(declaration.name)
      && hoisted.has(checker.getSymbolAtLocation(declaration.name)));
  }

  function varList(list, edits, classRef, typed) {
    const source = list.getSourceFile();
    const flags = list.flags & ts.NodeFlags.BlockScoped;
    const fn = ts.findAncestor(list, isFunctionNode) ?? source;
    // `var x` redeclaring a parameter `x` is the parameter.
    const redeclares = declaration => ts.isIdentifier(declaration.name)
      && checker.getSymbolAtLocation(declaration.name)?.declarations?.some(ts.isParameter);
    if (flags === 0 && fn !== source && (hoistedList(list, fn) || list.declarations.every(redeclares))) {
      // Declared at the top of the function: the declaration list becomes assignments.
      const keyword = list.getFirstToken(source);
      const kept = list.declarations.filter(declaration => declaration.initializer
        || ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent));
      if (!kept.length) {
        edits.push({ pos: keyword.getStart(source), end: list.end, text: '' });
        if (ts.isVariableStatement(list.parent) && !list.parent.getText(source).endsWith(';')) {
          edits.push({ pos: list.end, end: list.end, text: ';', after: true });
        }
        return;
      }
      edits.push({ pos: keyword.getStart(source), end: list.declarations[0].getStart(source), text: '' });
      list.declarations.forEach((declaration, index) => {
        if (kept.includes(declaration)) return;
        const next = list.declarations[index + 1];
        const end = next ? next.getStart(source) : declaration.end;
        let pos = declaration.getStart(source);
        // Dropping the last kept-adjacent declaration also drops the comma before it.
        if (!next && index > 0) pos = list.declarations[index - 1].end;
        edits.push({ pos, end, text: '' });
      });
      return;
    }
    let constant = true;
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name)) jsFail(declaration, 'destructuring declarations are unsupported');
      const symbol = checker.getSymbolAtLocation(declaration.name);
      if (flags === 0) {
        const problem = varProblem(checker, symbol, fn);
        if (problem) jsFail(problem.node, problem.message);
      }
      const split = flags === 0 && splitVarDeclaration(checker, symbol, declaration) === declaration;
      const writes = (() => {
        let found = false;
        (function visit(node) {
          if (found) return;
          // Unreachable code lowers to nothing.
          if (types.isDead(node, env.s)) return;
          // A `var` declared again in another block is one binding per declaration (see
          // splitVarDeclaration): only writes to this one count.
          const ours = target => ts.isIdentifier(target) && checker.getSymbolAtLocation(target) === symbol
            && (!split || splitVarDeclaration(checker, symbol, target) === declaration);
          if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) && ours(strip(node.left))) found = true;
          // A for...in copy into it becomes an assignment of a spread (see types.copyLoop).
          if (ts.isForInStatement(node) && types.isCopyLoop(node, env.s) && ours(types.copyLoop(node).target)) found = true;
          if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
              && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) && ours(strip(node.operand))) found = true;
          ts.forEachChild(node, visit);
        })(fn);
        return found || !split && symbol.declarations.length > 1;
      })();
      const inLoopHead = ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent);
      // A for-in/of head binds a fresh constant each iteration unless the body changes it.
      if (writes || !declaration.initializer && !inLoopHead) constant = false;
      const inferred = types.variable(declaration, classRef, env.s);
      const spec = types.indexStorage(declaration, env.s);
      const type = spec?.sparse ? numericTable(spec) : typed(inferred, declaration, 'variable ' + symbol.name);
      edits.push({ pos: declaration.name.end, end: declaration.name.end,
        text: inLoopHead ? '' : ': ' + type + (declaration.initializer || types.assignedBeforeUse(declaration, symbol) ? '' : ' = undefined') });
    }
    if (flags === 0) {
      const keyword = list.getFirstToken(source);
      edits.push({ pos: keyword.getStart(source), end: keyword.end, text: constant ? 'const' : 'let' });
    }
  }
}

function isWriteTarget(node) {
  let current = node;
  while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
  const parent = current.parent;
  return ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.left === current
    || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken);
}

// The target of a plain `=` assignment (not read first).
function isAssignmentTarget(node) {
  let current = node;
  while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
  const parent = current.parent;
  return ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.left === current;
}

export function mapPosition(file, position) {
  const map = file.map;
  let low = 0;
  let high = map.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (map[middle].at <= position) low = middle;
    else high = middle - 1;
  }
  const chunk = map[low];
  if (!chunk) return 0;
  return chunk.mapped ? chunk.origin + (position - chunk.at) : chunk.origin;
}
