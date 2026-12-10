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
import { JsError, jsFail, strip, SymbolMap } from './js-model.mjs';

const K = ts.SyntaxKind;
const isFunctionNode = node => ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);

export function virtualPath(file) {
  return file.replace(/\.c?js$/u, '') + '.ts';
}

function specifierFrom(fromFile, toFile) {
  let path = relative(dirname(fromFile), toFile).replaceAll('\\', '/').replace(/\.c?js$/u, '.js');
  if (!path.startsWith('.')) path = './' + path;
  return path;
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
export function emitPackage(model, types, rootNames, { errors, memberNames } = {}) {
  const { checker } = model;
  const entry = model.modules.get(model.pkg.entry);

  // ---- Reachability from the names the program imports ----
  // A class member is kept when its name occurs in the program or in reachable package code
  // (a conservative, name-based closure: a call through any handle may dispatch to it).
  // Compiled code never converts objects to primitives implicitly, so `toString` is no exception.
  const reachable = new Set();
  const queue = [];
  const names = memberNames === undefined ? undefined : new Set(memberNames);
  const liveMember = key => names === undefined || names.has(key);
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
    if (exported.constant) return exported.constant.symbol;
    const value = exported.value;
    return model.resolve(ts.isPropertyAccessExpression(value) ? checker.getSymbolAtLocation(value.name)
      : checker.getSymbolAtLocation(value));
  }
  const roots = rootNames === undefined ? [...entry.exports.keys()] : [...rootNames];
  for (const name of roots) {
    if (!entry.exports.has(name)) throw new Error(`${model.pkg.name} does not export ${name}`);
    mark(exportedSymbol(entry, name));
  }
  // A member name is used by a property access whose receiver may be a package object, or by
  // a string literal (a computed key).
  function use(name) {
    if (!names || names.has(name)) return;
    names.add(name);
    // A newly used name makes the members of that name in reachable classes live.
    for (const declaration of reachable) if (declaration.kind === 'class') queue.push(declaration);
  }
  function scan(node) {
    (function visit(child) {
      if (ts.isIdentifier(child)) {
        const symbol = checker.getSymbolAtLocation(child);
        if (symbol) mark(model.resolve(symbol));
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
      if (!liveMember(key) || scannedMembers.has(member)) continue;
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

  const files = new Map();
  for (const module of model.modules.values()) files.set(module.file, emitModule(module));
  return files;

  function emitModule(module) {
    const source = module.source;
    const out = new Output(source);
    const classRef = info => info.module === module ? info.name
      : `import('${specifierFrom(module.file, info.module.file)}').${info.name}`;
    const typed = (result, node, what) => {
      if (result.error) jsFail(node, `cannot infer the type of ${what}: ${result.error}`);
      return result.text;
    };

    // Imports used by reachable code.
    const used = new SymbolMap();
    for (const declaration of module.declarations) {
      if (!reachable.has(declaration)) continue;
      const node = declaration.kind === 'variable' ? declaration.info.init : declaration.info.decl;
      const nodes = node && !declaration.info.constant ? [node] : [];
      if (declaration.kind === 'class') {
        for (const [key, member] of [...declaration.info.members, ...declaration.info.statics]) {
          if (!liveMember(key)) continue;
          nodes.push(...[member.fn, member.init, member.get, member.set].filter(Boolean));
        }
      }
      for (const root of nodes) {
        (function visit(child) {
          if (ts.isIdentifier(child)) used.set(checker.getSymbolAtLocation(child), true);
          ts.forEachChild(child, visit);
        })(root);
      }
    }
    // Exports another module or the program uses: those whose declaration is reachable.
    const exportsUsed = [...module.exports.values()].filter(exported => module === entry ? roots.includes(exported.name)
      : reachable.has(declarationOf.get(exportedSymbol(module, exported.name))));
    for (const namespace of module.namespaces.values()) {
      if (!used.has(namespace.symbol)) continue;
      if (!namespace.target) jsFail(namespace.declaration, 'unresolved require');
      out.add(`import * as ${namespace.name} from '${specifierFrom(module.file, namespace.target)}';\n`);
    }
    for (const named of module.named.values()) {
      if (!used.has(named.symbol)) continue;
      const target = named.namespace?.target ?? named.target;
      const alias = named.imported === named.name ? named.name : `${named.imported} as ${named.name}`;
      out.add(`import { ${alias} } from '${specifierFrom(module.file, target)}';\n`);
    }

    for (const declaration of module.declarations) {
      if (!reachable.has(declaration)) continue;
      // With `errors`, a declaration that cannot be lowered is recorded and left out.
      const target = errors ? new Output(source) : out;
      try {
        emitDeclaration(declaration, target);
      } catch (error) {
        if (!errors || !(error instanceof JsError)) throw error;
        errors.push(error.message);
        continue;
      }
      if (target !== out) out.append(target);
    }
    function emitDeclaration(declaration, out) {
      if (declaration.kind === 'function') emitFunction(declaration.info.decl, out, classRef, typed);
      else if (declaration.kind === 'variable') {
        const { info } = declaration;
        if (info.failure) jsFail(info.declaration, info.failure);
        if (info.constant) {
          // A value computed at load time, as a literal.
          const inferred = types.binding(info, classRef);
          const value = info.constant.value;
          const annotation = inferred.error && (value instanceof RegExp || typeof value === 'object' && value !== null && !Array.isArray(value))
            ? '' : ': ' + typed(inferred, info.declaration, info.name);
          out.add(`export const ${info.name}${annotation} = ${info.constant.text};\n`, info.declaration.getStart(source));
          return;
        }
        // An object literal or regular expression literal constant takes the checker's type.
        const inferred = types.variable(info.declaration, classRef);
        const annotation = inferred.error && (ts.isObjectLiteralExpression(info.init) || ts.isRegularExpressionLiteral(info.init)) ? ''
          : ': ' + typed(inferred, info.declaration, info.name);
        out.add(`export const ${info.name}${annotation} = `, info.declaration.getStart(source));
        const edits = [];
        collectEdits(info.init, edits, classRef, typed);
        out.slice(info.init.getStart(source), info.init.end, edits);
        out.add(';\n');
      } else emitClass(declaration.info, out, classRef, typed);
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
      if (declaration.info.module === module) {
        if (declaration.info.name !== exported.name) {
          out.add(`export { ${declaration.info.name} as ${exported.name} };\n`, exported.node.getStart(source));
        }
        continue;
      }
      const name = declaration.info.name;
      out.add(`export { ${name === exported.name ? name : name + ' as ' + exported.name} } from '${specifierFrom(module.file, declaration.info.module.file)}';\n`,
        exported.node.getStart(source));
    }
    return { path: virtualPath(module.file), origin: module.file, text: out.text, map: out.map, source };
  }

  // ---- Functions ----
  function signature(fn, classRef, typed, { result = true } = {}) {
    const parts = [];
    let trailingOptional = true;
    const params = [...fn.parameters].reverse().map(parameter => {
      if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) jsFail(parameter, 'only plain named parameters are supported');
      const inferred = types.parameter(parameter, classRef);
      const type = typed(inferred, parameter, 'parameter ' + parameter.name.text);
      const optional = trailingOptional && (inferred.nullable === 'undefined' || inferred.nullable === 'both') && !parameter.initializer;
      trailingOptional &&= optional;
      return { parameter, type, optional };
    }).reverse();
    for (const { parameter, type, optional } of params) {
      const name = parameter.name.text;
      parts.push(optional ? `${name}?: ${type.replace(/ \| undefined$/u, '')}` : `${name}: ${type}`);
    }
    let returns = '';
    if (result) {
      const inferred = types.result(fn, classRef);
      returns = inferred.error === 'no evidence' ? 'void' : typed(inferred, fn, 'the result');
      if (returns === 'undefined') returns = 'void';
    }
    return { params: parts, returns };
  }

  function bodyText(fn, out, classRef, typed, extraEdits = []) {
    const edits = [...extraEdits];
    collectEdits(fn.body, edits, classRef, typed);
    out.slice(fn.body.getStart(fn.getSourceFile()), fn.body.end, edits);
  }

  function emitFunction(fn, out, classRef, typed) {
    const info = model.functions.get(checker.getSymbolAtLocation(fn.name));
    if (info?.properties) {
      jsFail(fn, `function ${fn.name.text} is given properties at load time (${info.properties.join(', ')}); functions with properties are unsupported`);
    }
    const { params, returns } = signature(fn, classRef, typed);
    out.add(`export function ${fn.name.text}(${params.join(', ')}): ${returns} `, fn.getStart(fn.getSourceFile()));
    bodyText(fn, out, classRef, typed);
    out.add('\n');
  }

  // ---- Classes ----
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
    if (info.failures?.length) jsFail(info.failures[0].node, info.failures[0].message);
    const at = node => (node.getSourceFile() === source ? node : info.decl).getStart(source);
    const heritage = info.base ? ' extends ' + classRef(info.base) : info.extendsError ? ' extends Error' : '';
    out.add(`export class ${info.name}${heritage} {\n`, info.decl.getStart(source));
    const assigned = types.definitelyAssigned(info);
    for (const key of types.ownProperties(info)) {
      if (info.members.get(key)?.kind === 'data') continue;
      const inferred = types.property(info, key, classRef);
      const type = typed(inferred, info.decl, `property ${info.name}.${key}`);
      out.add(assigned.has(key) ? `  ${key}: ${type};\n` : `  ${key}: ${type} = undefined;\n`, info.decl.getStart(source));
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
      emitInitializer(`  ${member.readonly ? 'readonly ' : ''}${key}: ${type} = `, member);
    }
    for (const [key, member] of info.statics) {
      if (member.kind === 'method' || !liveMember(key)) continue;
      const type = typed(types.staticProperty(info, key, classRef), member.node, `static ${info.name}.${key}`);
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
    if (info.extendsError && !info.base) {
      edits.push({ pos: ctor.body.getStart(source) + 1, end: ctor.body.getStart(source) + 1, text: ' super();' });
    }
    if (info.base && !info.superCall) {
      if (!skipsBase(info)) {
        edits.push({ pos: ctor.body.getStart(source) + 1, end: ctor.body.getStart(source) + 1, text: ' super();' });
      } else {
        // JavaScript never runs the base constructor here: the base skips its own body.
        if (info.base.base || info.base.extendsError || basePrologue(info.base)) {
          jsFail(ctor, 'a derived constructor function must call its base constructor (Base.call(this, ...))');
        }
        const args = [...info.base.decl.parameters.map(() => 'undefined'), 'true'];
        edits.push({ pos: ctor.body.getStart(source) + 1, end: ctor.body.getStart(source) + 1, text: ` super(${args.join(', ')});` });
      }
    }
    // A base constructor that a subclass skips takes a flag that skips its body.
    if ([...model.classes.values()].some(sub => sub.base === info && skipsBase(sub))) {
      const statements = ctor.body.statements;
      if (statements.length === 1 && ts.isIfStatement(statements[0]) && !statements[0].elseStatement) {
        // One `if` without `else`: conjoin its condition rather than nest it.
        const condition = statements[0].expression;
        edits.push({ pos: condition.getStart(source), end: condition.getStart(source), text: '__tsr_skipBody === undefined && (' });
        edits.push({ pos: condition.end, end: condition.end, text: ')', after: true });
      } else {
        edits.push({ pos: ctor.body.getStart(source) + 1, end: ctor.body.getStart(source) + 1, text: ' if (__tsr_skipBody === undefined) {', after: true });
        edits.push({ pos: ctor.body.end - 1, end: ctor.body.end - 1, text: '}' });
      }
      params.push('__tsr_skipBody?: boolean');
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
    out.add(`  constructor(${params.join(', ')}) `, ctor.getStart(source));
    bodyText(ctor, out, classRef, typed, edits);
    out.add('\n');
    for (const [key, member] of info.members) {
      if (!liveMember(key)) continue;
      if (member.kind === 'method') emitMethod(key, member.fn, out, classRef, typed, '');
      if (member.kind === 'accessor') {
        if (member.get) emitAccessor(key, member.get, 'get', out, classRef, typed);
        if (member.set) emitAccessor(key, member.set, 'set', out, classRef, typed);
      }
    }
    for (const [key, member] of info.statics) {
      if (member.kind === 'method' && liveMember(key)) emitMethod(key, member.fn, out, classRef, typed, 'static ');
    }
    out.add('}\n');
  }

  function emitMethod(key, fn, out, classRef, typed, prefix) {
    if (ts.isArrowFunction(fn) || !ts.isBlock(fn.body)) jsFail(fn, 'prototype methods must be function expressions');
    const { params, returns } = signature(fn, classRef, typed);
    out.add(`  ${prefix}${key}(${params.join(', ')}): ${returns} `, fn.getStart(fn.getSourceFile()));
    bodyText(fn, out, classRef, typed);
    out.add('\n');
  }

  function emitAccessor(key, fn, which, out, classRef, typed) {
    const { params, returns } = signature(fn, classRef, typed, { result: which === 'get' });
    out.add(which === 'get' ? `  get ${key}(): ${returns} ` : `  set ${key}(${params.join(', ')}) `, fn.getStart(fn.getSourceFile()));
    bodyText(fn, out, classRef, typed);
    out.add('\n');
  }

  // ---- Edits inside function bodies ----
  function collectEdits(root, edits, classRef, typed) {
    const source = root.getSourceFile();
    (function visit(node) {
      if (isFunctionNode(node) && node !== root) {
        // Nested functions and callbacks: annotate their parameters; results are inferred
        // by the checker from the annotated body.
        for (const parameter of node.parameters) {
          if (!ts.isIdentifier(parameter.name)) jsFail(parameter, 'only plain named parameters are supported');
          const type = typed(types.parameter(parameter, classRef), parameter, 'parameter ' + parameter.name.text);
          edits.push({ pos: parameter.name.end, end: parameter.name.end, text: ': ' + type });
        }
        if (ts.isArrowFunction(node) && node.parameters.length === 1 && !node.getChildren().some(child => child.kind === K.OpenParenToken)) {
          const parameter = node.parameters[0];
          edits.push({ pos: parameter.getStart(source), end: parameter.getStart(source), text: '(' });
          edits.push({ pos: parameter.name.end, end: parameter.name.end, text: ')', after: true });
        }
      }
      if (ts.isBlock(node) && isFunctionNode(node.parent) && node.parent.body === node && hoistedVars(node.parent).length) {
        const declared = hoistedVars(node.parent).map(declaration => {
          const inferred = types.variable(declaration, classRef);
          const type = typed(inferred, declaration, 'variable ' + declaration.name.text);
          // Not yet assigned is `undefined`; a type without it relies on the checker's
          // definite assignment analysis.
          const empty = inferred.nullable === 'undefined' || inferred.nullable === 'both';
          return `${declaration.name.text}: ${type}${empty ? ' = undefined' : ''}`;
        });
        const at = node.getStart(source) + 1;
        edits.push({ pos: at, end: at, text: ` let ${declared.join(', ')};`, after: true });
      }
      if (ts.isVariableDeclarationList(node)) varList(node, edits, classRef, typed);
      // A read proved to be inside its array (see inBounds) is never `undefined`.
      if (ts.isElementAccessExpression(node) && !isWriteTarget(node) && model.inBounds(node)) {
        edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      }
      // A hoisted field read through a handle whose every instance has assigned it.
      if (ts.isPropertyAccessExpression(node) && !isWriteTarget(node) && types.definiteReads.has(node)) {
        edits.push({ pos: node.end, end: node.end, text: '!', after: true });
      }
      if (ts.isIdentifier(node) && node.text === 'arguments' && !checker.getSymbolAtLocation(node)?.valueDeclaration) {
        jsFail(node, '`arguments` is unsupported');
      }
      ts.forEachChild(node, visit);
    })(root);
    // Two insertions at one position keep their order: the parameter type before `)`.
    edits.sort((a, b) => a.pos - b.pos || (a.after ? 1 : 0) - (b.after ? 1 : 0));
  }

  // Why a `var` cannot become a block-scoped `let`/`const` in place: a use outside the block
  // that declares it, or a loop variable captured by a closure (each iteration would get its
  // own binding).
  function varProblem(symbol, fn) {
    const source = fn.getSourceFile();
    const scopeOf = declarationList => {
      const parent = declarationList.parent;
      if (ts.isForStatement(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent;
      const statement = parent;
      if (ts.isCaseClause(statement.parent) || ts.isDefaultClause(statement.parent)) return statement.parent.parent;
      return statement.parent;
    };
    const declarations = symbol.declarations.filter(ts.isVariableDeclaration);
    let problem;
    (function visit(node) {
      if (problem) return;
      if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol
          && !declarations.some(decl => decl.name === node)) {
        const ok = declarations.some(decl => {
          const scope = scopeOf(decl.parent);
          return node.pos >= decl.pos && node.end <= scope.end;
        });
        if (!ok) problem = { node, message: `var ${symbol.name} is used outside the block that declares it` };
        const closure = ts.findAncestor(node, isFunctionNode);
        const loop = declarations.map(decl => scopeOf(decl.parent)).find(scope => ts.isIterationStatement(scope, false)
          && node.pos >= scope.pos && node.end <= scope.end);
        if (!problem && closure && closure !== fn && loop && closure.pos > loop.pos) {
          problem = { node, message: `loop variable ${symbol.name} is captured by a closure` };
        }
      }
      ts.forEachChild(node, visit);
    })(fn === source ? source : fn);
    return problem;
  }

  // The `var`s of a function, when one of them cannot become block-scoped: then every `var`
  // of the function is declared with `let` at the top of its body, as JavaScript hoists it,
  // and each declaration becomes an assignment.
  function hoistedVars(fn) {
    if (hoistedCache.has(fn)) return hoistedCache.get(fn);
    const found = new Map();
    (function visit(node) {
      if (node !== fn && isFunctionNode(node)) return;
      if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
        for (const declaration of node.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const symbol = checker.getSymbolAtLocation(declaration.name);
          if (!found.has(symbol)) found.set(symbol, declaration);
        }
      }
      ts.forEachChild(node, visit);
    })(fn);
    const hoist = [...found.keys()].some(symbol => varProblem(symbol, fn)) ? [...found.values()] : [];
    hoistedCache.set(fn, hoist);
    return hoist;
  }

  function varList(list, edits, classRef, typed) {
    const source = list.getSourceFile();
    const flags = list.flags & ts.NodeFlags.BlockScoped;
    const fn = ts.findAncestor(list, isFunctionNode) ?? source;
    if (flags === 0 && fn !== source && hoistedVars(fn).length) {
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
        const problem = varProblem(symbol, fn);
        if (problem) jsFail(problem.node, problem.message);
      }
      const writes = (() => {
        let found = false;
        (function visit(node) {
          if (found) return;
          if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
              && ts.isIdentifier(strip(node.left)) && checker.getSymbolAtLocation(strip(node.left)) === symbol) found = true;
          if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
              && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)
              && ts.isIdentifier(strip(node.operand)) && checker.getSymbolAtLocation(strip(node.operand)) === symbol) found = true;
          ts.forEachChild(node, visit);
        })(fn);
        return found || symbol.declarations.length > 1;
      })();
      const inLoopHead = ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent);
      // A for-in/of head binds a fresh constant each iteration unless the body changes it.
      if (writes || !declaration.initializer && !inLoopHead) constant = false;
      const inferred = types.variable(declaration, classRef);
      const type = typed(inferred, declaration, 'variable ' + symbol.name);
      edits.push({ pos: declaration.name.end, end: declaration.name.end,
        text: inLoopHead ? '' : ': ' + type + (declaration.initializer ? '' : ' = undefined') });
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
