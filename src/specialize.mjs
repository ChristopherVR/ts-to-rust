// Generic functions and classes written out for the types the program uses them with. The
// lowering instantiates generics itself, but refuses some types built over a type parameter
// (`Record<K, V>` where `K` stands for a few names, `keyof T & string`, `Partial<T>`, `T[keyof T]`).
// Of a program refused as written, each such declaration is written with the types in place of its
// parameters:
//
//   function sum<K extends string>(t: Record<K, number>, k: K) {...}   sum(t, 'a')
//   function sum(t: Record<"a" | "b", number>, k: "a" | "b") {...}     sum(t, 'a')
//
// A function written for any function (`F extends (...args: any[]) => any`) passes on the arguments
// of the one it is given: `(...args: any[]) => fn(...args)` is `(...args: [a: number]) => fn(...args)`.
//
// A function called with several lists of types is written once per list (`sum_tsrv0`, ...). A
// class must have one list, as its objects print and compare by their class. The lists of code
// inside generic code are known once that code is written out, so the rewrite repeats.
//
// Where that is not enough, code over the keys of an object type is written out too
// (`keys`; src/specialize-keys.mjs). A call's list names all the keys its arguments have, also
// where TypeScript infers fewer.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { applyEdits } from './source-edits.mjs';
import { keyPlans, widerKeys } from './specialize-keys.mjs';

const ROUNDS = 12;
const COPIES = 8;
const KEY_ROUNDS = 40;

export function specializeGenerics(program, entry, host, errorsOf, keys = false, classNames = undefined) {
  let current;
  // Declarations whose rewrite does not check, by name and file.
  const refused = new Set();
  // A plan marked `tentative` that does not check on its own may once others follow (a class whose
  // methods need a copy per key): `{ id, from, errors, refused }`, given up when none is left.
  let trial;
  for (let round = 0; round < (keys ? KEY_ROUNDS : ROUNDS); round++) {
    const base = current ?? program;
    const plans = plansOf(base, base.getSourceFile(entry.fileName), keys, refused, classNames)
      .filter(plan => !refused.has(plan.id) && !trial?.refused.has(plan.id));
    if (!plans.length) {
      if (!trial) break;
      current = trial.from;
      refused.add(trial.id);
      trial = undefined;
      continue;
    }
    const written = chosen => {
      const edits = new Map();
      for (const plan of chosen) for (const { file, ...edit } of plan.edits) edits.set(file, [...edits.get(file) ?? [], edit]);
      const evaluated = new Map(evaluatedTextsOf(base) ?? []);
      for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
      let next = rebuild(base, host, edits, evaluated);
      // (Only a trial counts them all.)
      const counted = trial || chosen[0].tentative;
      let errors = errorsOf(next, counted ? [] : edits.keys());
      if (!counted && errors.length && unreachedReads(next, errors)) errors = errorsOf(next);
      const unreached = errors.length && unreachedReads(next, errors);
      if (unreached) {
        const without = rebuild(next, host, unreached, evaluated);
        const left = errorsOf(without);
        if (!left.length) [next, errors] = [without, left];
      }
      if (errors.length && process.env.TS_TO_RUST_TRACE_GAPS) {
        console.error(`specialized (${chosen.map(plan => plan.id.split('\0').slice(1).join(' ')).join(', ')}): ${ts.flattenDiagnosticMessageText(errors[0].messageText, ' ')}`);
      }
      return { next, errors: errors.length, files: new Set(errors.map(({ file }) => file?.fileName)) };
    };
    // Those whose edits stand apart, together.
    const chosen = [];
    for (const plan of plans) if (!chosen.some(other => overlap(plan, other))) chosen.push(plan);
    const allowed = trial?.errors ?? 0;
    let result = written(chosen);
    if (result.errors > allowed && !trial && !chosen[0].tentative) {
      // Those of the files that have errors wait for a round of their own.
      for (let rest = chosen; result.errors && rest.length;) {
        const left = rest.filter(plan => !plan.edits.some(({ file }) => result.files.has(file.fileName)));
        if (left.length === rest.length) break;
        rest = left;
        if (rest.length) result = written(rest);
      }
    }
    if (result.errors > allowed && chosen.length > 1) result = written(chosen.slice(0, 1));
    if (result.errors <= allowed) {
      current = result.next;
      if (trial) trial = result.errors ? { ...trial, errors: result.errors } : undefined;
    } else if (trial) trial.refused.add(chosen[0].id);
    else if (chosen[0].tentative) {
      trial = { id: chosen[0].id, from: current, errors: result.errors, refused: new Set() };
      current = result.next;
    } else refused.add(chosen[0].id);
  }
  return trial ? trial.from : current;
}

// With a type in place of a parameter, a branch for another type has nothing left to read from
// (`typeof entry === 'string' ? entry : entry.phrase` for strings), which TypeScript reports. Such
// reads never run: they are written as a throw. Returns undefined when there are other errors.
function unreachedReads(program, errors) {
  const edits = new Map();
  for (const error of errors) {
    if (error.code !== 2339 || !error.file || !/'never'\.$/u.test(ts.flattenDiagnosticMessageText(error.messageText, ' '))) return undefined;
    let node = ts.getTokenAtPosition(error.file, error.start).parent;
    if (!ts.isPropertyAccessExpression(node) || node.name.getStart() !== error.start) return undefined;
    while ((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent) || ts.isCallExpression(node.parent)
        || ts.isNonNullExpression(node.parent)) && node.parent.expression === node) node = node.parent;
    const file = edits.get(error.file) ?? [];
    edits.set(error.file, file);
    const edit = { start: node.getStart(), end: node.end, text: "((): never => { throw new TypeError('unreachable'); })()" };
    if (!file.some(other => other.start < edit.end && edit.start < other.end)) file.push(edit);
  }
  return edits;
}

const overlap = (a, b) => a.edits.some(x => b.edits.some(y => x.file === y.file && x.start < y.end && y.start < x.end
  || x.file === y.file && x.start === y.start));

function plansOf(program, entry, keys, refused, classNames) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, entry)];
  const symbolOf = node => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const walk = (node, visit) => { if (visit(node) !== false) ts.forEachChild(node, child => walk(child, visit)); };

  const found = new Map();
  for (const file of files) {
    walk(file, node => {
      const holder = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !node.type
        && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) ? node.initializer : node;
      if (!(holder !== node || ts.isFunctionDeclaration(node) && node.body || ts.isClassDeclaration(node))) return;
      if (!holder.typeParameters?.length || !node.name) return;
      const symbol = checker.getSymbolAtLocation(node.name);
      if (!symbol || symbol.declarations?.length !== 1) return;
      const statement = holder === node ? node : node.parent.parent;
      const exported = statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
      // What the entry module exports is the generated crate's interface.
      if (exported && file === entry) return;
      found.set(symbol, { node, holder, statement, file, exported, uses: [], broken: false, name: node.name.text,
        parameters: holder.typeParameters.map(parameter => checker.getTypeAtLocation(parameter)) });
    });
  }
  const plans = keys ? keyPlans(program, files, entry, type => !holdsParameter(type, checker), classNames) : [];
  if (!found.size) return plans;
  for (const file of files) {
    walk(file, node => {
      if (!ts.isIdentifier(node)) return;
      const parent = node.parent;
      if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) return;
      if (ts.isExportSpecifier(parent)) {
        const item = found.get(symbolOf(node));
        if (item) item.broken = true;
        return;
      }
      const item = found.get(symbolOf(node));
      if (!item || item.node.name === node) return;
      const args = argumentsAt(node, item);
      if (args === 'none') return;
      if (!args) item.broken = true;
      else item.uses.push({ node, file, ...args });
    });
  }

  // The type arguments of one use, with the list written there, if any.
  function argumentsAt(node, item) {
    const parent = node.parent;
    if (ts.isClassDeclaration(item.node)) {
      if (ts.isNewExpression(parent) && parent.expression === node) {
        return { types: checker.getTypeArguments(checker.getTypeAtLocation(parent)), written: parent.typeArguments, at: parent };
      }
      if (ts.isTypeReferenceNode(parent)) {
        return { types: checker.getTypeArguments(checker.getTypeFromTypeNode(parent)), written: parent.typeArguments, at: parent };
      }
      if (ts.isExpressionWithTypeArguments(parent)) {
        return parent.typeArguments && { types: parent.typeArguments.map(arg => checker.getTypeFromTypeNode(arg)), written: parent.typeArguments, at: parent };
      }
      return ts.isTypeQueryNode(parent) ? undefined : 'none';
    }
    if (!ts.isCallExpression(parent) || parent.expression !== node) return undefined;
    const signature = checker.getResolvedSignature(parent);
    const types = signature && checker.getTypeArgumentsForResolvedSignature?.(signature);
    return types && { types: [...types], written: parent.typeArguments, at: parent };
  }

  for (const item of found.values()) {
    if (item.broken || !item.uses.length) continue;
    const id = `${item.file.fileName}\0${item.name}`;
    const wide = !ts.isClassDeclaration(item.node) && !refused.has(`${id}\0wider`)
      ? widerKeys(item.uses.map(use => use.at), item.holder, checker) : undefined;
    const own = types => types.length >= item.parameters.length && item.parameters.every((parameter, index) => types[index] === parameter);
    const lists = new Map();
    let open = false;
    for (const use of item.uses) {
      use.types = use.types.slice(0, item.parameters.length);
      if (own(use.types)) { use.own = true; continue; }
      if (use.types.length !== item.parameters.length || use.types.some(type => holdsParameter(type, checker))) { open = true; break; }
      const texts = use.types.map((type, index) => wide?.get(use.at)?.[index] ?? checker.typeToString(type, item.node,
        ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType));
      use.key = texts.join('\0');
      lists.set(use.key, texts);
    }
    if (open || !lists.size) continue;
    const planId = wide ? `${id}\0wider` : id;
    const symbols = new Map(item.holder.typeParameters.map((parameter, index) => [checker.getSymbolAtLocation(parameter.name), index]));
    const text = item.file.text;
    const angle = list => ({ start: list.pos - 1, end: text.indexOf('>', list.end) + 1, text: '' });
    // The declaration with one list of types written in.
    const inside = (texts, name) => {
      const functions = item.uses.find(use => use.key === texts.join('\0'))?.types;
      const edits = [angle(item.holder.typeParameters)];
      if (name) edits.push({ start: item.node.name.getStart(), end: item.node.name.end, text: name });
      walk(item.statement, node => {
        if (node === item.holder) {
          ts.forEachChild(node, child => { if (!item.holder.typeParameters.includes(child)) walk(child, visit); });
          return false;
        }
        return undefined;
      });
      function visit(node) {
        const passed = passedArguments(node, functions);
        if (passed) edits.push({ start: node.type.getStart(), end: node.type.end, text: passed });
        const use = item.uses.find(use => use.at === node);
        if (use) {
          if (name) edits.push({ start: use.node.getStart(), end: use.node.end, text: name });
          if (use.written) {
            edits.push({ start: use.written.pos - 1, end: text.indexOf('>', use.written.end) + 1, text: '' });
            ts.forEachChild(node, child => { if (!use.written.includes(child)) walk(child, visit); });
            return false;
          }
        }
        if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && symbols.has(checker.getSymbolAtLocation(node.typeName))) {
          const text = texts[symbols.get(checker.getSymbolAtLocation(node.typeName))];
          // (`(value: T): (Slots) => value` would read as a function type.)
          const result = ts.isArrowFunction(node.parent) && node.parent.type === node && !text.includes('=>');
          edits.push({ start: node.getStart(), end: node.end, text: result ? text : `(${text})` });
          return false;
        }
        return undefined;
      }
      return edits;
    };
    // The parameters of the function a list of arguments of any type is passed on to, as a tuple.
    const signatureOf = type => {
      const signatures = type?.getCallSignatures() ?? [];
      return signatures.length === 1 && !signatures[0].typeParameters?.length ? signatures[0] : undefined;
    };
    const passedArguments = (node, functions) => {
      if (!ts.isParameter(node) || !node.dotDotDotToken || !ts.isIdentifier(node.name) || !node.type || !node.parent.body) return undefined;
      const list = checker.getTypeFromTypeNode(node.type);
      if (!checker.isArrayType(list) || !(checker.getTypeArguments(list)[0].flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) return undefined;
      const symbol = checker.getSymbolAtLocation(node.name);
      let taker;
      walk(node.parent.body, child => {
        if (taker || !ts.isCallExpression(child) || child.arguments.length !== 1 || !ts.isSpreadElement(child.arguments[0])) return;
        if (!ts.isIdentifier(child.arguments[0].expression) || checker.getSymbolAtLocation(child.arguments[0].expression) !== symbol) return;
        const type = checker.getNonNullableType(checker.getTypeAtLocation(child.expression));
        const index = type.flags & ts.TypeFlags.TypeParameter ? item.parameters.indexOf(type) : -1;
        if (index >= 0) taker = index;
      });
      const given = taker === undefined ? undefined : signatureOf(functions?.[taker]);
      if (!given) return undefined;
      return `[${given.parameters.map(parameter => {
        const declaration = parameter.valueDeclaration;
        const rest = declaration && ts.isParameter(declaration) && declaration.dotDotDotToken;
        const optional = declaration && ts.isParameter(declaration) && (declaration.questionToken || declaration.initializer);
        const type = checker.typeToString(checker.getTypeOfSymbol(parameter), item.node, ts.TypeFormatFlags.NoTruncation);
        return `${rest ? '...' : ''}${/^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(parameter.name) ? parameter.name : 'value'}${optional ? '?' : ''}: ${type}`;
      }).join(', ')}]`;
    };
    const within = use => use.file === item.file && use.node.pos >= item.statement.pos && use.node.end <= item.statement.end;
    const outside = item.uses.filter(use => !within(use));
    const unwritten = use => use.written ? [{ file: use.file, start: use.written.pos - 1,
      end: use.file.text.indexOf('>', use.written.end) + 1, text: '' }] : [];
    if (lists.size === 1) {
      const [texts] = lists.values();
      plans.push({ id: planId, edits: [...inside(texts).map(edit => ({ file: item.file, ...edit })), ...outside.flatMap(unwritten)] });
      continue;
    }
    // One copy per list, of a function every caller of which is in its module.
    if (ts.isClassDeclaration(item.node) || lists.size > COPIES || item.exported || item.uses.some(use => use.file !== item.file)
        || item.uses.some(use => within(use) && !use.own) || !ts.isFunctionDeclaration(item.node) && item.node.parent.declarations.length !== 1) continue;
    const start = item.statement.getStart(), end = item.statement.end;
    const names = new Map([...lists.keys()].map((key, index) => [key, `${item.name}_tsrv${index}`]));
    const copies = [...lists].map(([key, texts]) => applyEdits(text.slice(start, end),
      inside(texts, names.get(key)).map(edit => ({ ...edit, start: edit.start - start, end: edit.end - start }))).text);
    plans.push({ id: planId, edits: [{ file: item.file, start, end, text: copies.join('\n') }, ...outside.flatMap(use => [
      { file: use.file, start: use.node.getStart(), end: use.node.end, text: names.get(use.key) }, ...unwritten(use)])] });
  }
  return plans;
}

// Whether a type is built over a type parameter.
function holdsParameter(type, checker, seen = new Set()) {
  if (!type || seen.has(type)) return false;
  seen.add(type);
  const F = ts.TypeFlags;
  if (type.flags & (F.TypeParameter | F.IndexedAccess | F.Conditional | F.Substitution | F.Index)) return true;
  const any = types => Boolean(types?.some(part => holdsParameter(part, checker, seen)));
  if (type.isUnionOrIntersection()) return any(type.types);
  if (any(type.aliasTypeArguments)) return true;
  if (!(type.flags & F.Object)) return false;
  if (type.objectFlags & ts.ObjectFlags.Reference) return any(checker.getTypeArguments(type));
  if (!(type.objectFlags & (ts.ObjectFlags.Anonymous | ts.ObjectFlags.Mapped))) return false;
  if (type.symbol?.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Function)) return false;
  return any(checker.getPropertiesOfType(type).map(property => checker.getTypeOfSymbol(property)))
    || any(checker.getIndexInfosOfType(type).map(info => info.type))
    || type.getCallSignatures().some(signature => any([checker.getReturnTypeOfSignature(signature),
      ...signature.parameters.map(parameter => checker.getTypeOfSymbol(parameter))]));
}
