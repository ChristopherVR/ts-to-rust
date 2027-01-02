// Expressions written another way before the program is lowered, each with a form that does the same
// in JavaScript and that the lowering takes:
//
//   for (const x of set ?? []) ...        for (const x of set ?? new Set<string>()) ...
//   const [a, ...rest] = iterable;        const [a, ...rest] = [...iterable];
//   Promise.race(running.values())        Promise.race([...running.values()])
//   Array.from<number>({ length: n }).fill(0)  Array.from({ length: n }, () => 0)
//   (c ? set : map).has(k)                (c ? set.has(k) : map.has(k))
//   { ...{ a, b }, c }                    { a, b, c }
//   { ...(options ?? {}), c }             { ...options, c }
//   const xs = c ? [] : list();           const xs = c ? [] as T[] : list();
//   Array.from({ length: n }, worker)     Array.from({ length: n }, () => worker())
//   function* g(n: number) { n = f(n); }  function* g(p: number) { let n: typeof p = p; n = f(n); }
//   for (const { a } of map.values()) f(a);  for (const v of map.values()) { const { a } = v; f(a); }
//   for (const [i, [x, y]] of ps.entries()) f(x);  for (const [i, p] of ps.entries()) { const [x, y] = p; f(x); }
//   const [first, last] = [xs[0], xs.at(-1)];  const first = xs[0], last = xs.at(-1);
//   Object.assign(o, { a: f(), b });       { const v = f(); o.a = v; o.b = b; }
//   for (const k of ks) Object.assign(o, { [k]: p[k] });  for (const k of ks) if (k === 'a') o[k] = p[k]; else o[k] = p[k];
//   m = { ...m, [k]: v };                 m = k === 'a' ? { ...m, a: v } : { ...m, b: v };
//   constructor(now = Date.now) {}        constructor(now = () => Date.now()) {}
//   const [a, b] = this.f as [T, T];      const a = this.f[0]!, b = this.f[1]!;
//   const [a, b] = s.split('=') as [T, U];  const t = s.split('='), a: T = t[0]!, b: U = t[1]!;
//   interface P { a: X; [k: string]: unknown }  interface P { a: X }, where nothing uses the rest
//   type P = Record<string, X | Y> & { a?: X }  type P = Record<string, X | Y>, reading `p.a as X`
//   const { a, ...rest } = dictionary;    const d = dictionary, a = d['a'], rest = { ...d }; delete rest['a'];
//   const { a: _a, ...rest } = o.t ?? {}; o.t = rest;  const rest: T = { ...(o.t ?? {}) }; delete rest.a; o.t = rest;
//   for (const key in object) f(key);     for (const key of Object.keys(object)) f(key);
//   list.forEach((x, i) => (out[i] = x))  list.forEach((x, i) => { out[i] = x; })
//   delete dictionary.key                 delete dictionary['key']
//   Object.values(slots)                  (Object.values(slots) as Slot[]), which TypeScript types any[] of an interface
//   const v = o as unknown as Record<string, unknown>; v[k] = w[k];  const v = o; if (k === 'a') v['a'] = w['a']; else v['b'] = w['b'];
//   Object.fromEntries(Object.entries(o)    m(o), of a function that copies o and changes each property
//     .map(([k, v]) => [k, f(v)])) as T
//   f(++o[k])                               f((k === 'a' ? ++o.a : ++o.b))
//   new Set(maybe)                          new Set((maybe) ?? [])
//   typeof Intl.X === 'function' ? a : b  a
//   const { a, b: c = d } = o ?? {};      const a = o?.a, c = o?.b ?? d;
//   Object.assign({}, a, b)                 ({ ...a, ...b })
//   callback: Function                      callback: (...args: any[]) => any
//   row.when.getTime()                      (row.when as Date).getTime(), of an `any` value
//   const limit: any = 5;                   const limit = 5;
//   const sum: (...n: number[]) => number = (...n) => f(n);  const sum = (...n: number[]): number => f(n);
//   const mix = []; mix.push(1, 'a');       const mix: (number | string)[] = []; mix.push(1, 'a');
//   xs.map(this.show, this)                 xs.map((v) => this.show(v))
//   xs.forEach(function (x) { this.f(x) }, this)  xs.forEach((x) => { this.f(x) })
//   if (Array.isArray(xs)) xs.map(f)        if (Array.isArray(xs)) (xs as readonly T[]).map(f), which TypeScript types any[]
//   const s: { f(x: T): U } = new Intl.X()  const s = new Intl.X()
//
// The program written must check as TypeScript; a form that does not is left as it was.
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { applyEdits } from './source-edits.mjs';
import { copiedInstances } from './instance-copies.mjs';
import { constantBindings, writtenKeyCalls } from './key-forms.mjs';
import { assignedArguments, chainedAssignments, constantKeys, dictionarySources, filledEntries, filledMembers, givenWhereMissing, mixedOrder, namedEntries, possibleMembers } from './assignment-forms.mjs';

const K = ts.SyntaxKind;
const bare = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
const outermost = node => {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};

const FORMS = [copiedInstances, groupedKeys, siblingLists, widerRests, objectKeyLoops, checkedLists, missingObjects, mappedProperties, mappedProperties, mappedProperties, listedProperties, recordViews, absentSources, keyedUpdates, emptyDefaults, iterableTargets, promiseLists, namedMakers, generatorParameters, loopPatterns, entryPatterns, listedValues, clockValues, builtinFunctionValues, openShapes, tupleViews, dictionaryMembers, dictionaryRests, statementCallbacks, dottedDeletes, filledLists, chosenReceivers, literalSpreads, emptySpreads, emptyArms, assignedCopies, anyFunctions, anyDates, plainConstants, restConstants, mixedLists, thisArguments, keyBranches, namedLiterals, namedLiterals, keyBranches, assignedLiterals, chainedAssignments, dictionarySources, filledEntries, filledMembers, constantKeys, possibleMembers, mixedOrder, givenWhereMissing, namedEntries, assignedArguments, writtenKeyCalls, constantBindings, intlTests, intlShapes];

// Those for a program refused for something else, whose unions of objects nothing stands for.
export const UNION_FORMS = [unionRests];
// Those for a program refused because of an object the console shows.
export const SHOWN_FORMS = [shownArguments];
// Those that types written in place of a type parameter can call for (src/specialize.mjs).
export const SPECIALIZED_FORMS = [constantBindings, mappedProperties, mappedProperties, mappedProperties, listedProperties, keyBranches];

export function rewriteEverydayForms(program, entry, host, errorsOf, forms = FORMS) {
  let current;
  for (const form of forms) {
    const base = current ?? program;
    const checker = base.getTypeChecker();
    // Whether the program has code that runs with an error it caught.
    const catches = () => base.getSourceFiles().some(file => !file.isDeclarationFile
      && /\bcatch\b|\ballSettled\b|\.then\s*\(|\bPromise\.any\b|\buncaughtException\b|\bunhandledRejection\b/u.test(file.text));
    const context = { checker, catches, isLibrary: file => base.isSourceFileDefaultLibrary(file),
      exact: base.getCompilerOptions().exactOptionalPropertyTypes };
    // Whether the program gives a member this name.
    let members;
    context.declares = name => {
      if (!members) {
        members = new Set();
        const scan = node => {
          if ((ts.isClassElement(node) || ts.isTypeElement(node) || ts.isObjectLiteralElement(node)) && node.name) members.add(node.name.text ?? node.name.getText());
          if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left)) members.add(node.left.name.text);
          ts.forEachChild(node, scan);
        };
        for (const file of base.getSourceFiles()) if (!file.isDeclarationFile) scan(file);
      }
      return members.has(name);
    };
    // The edits of each expression.
    const places = [];
    for (const file of projectModules(base, checker, base.getSourceFile(entry.fileName))) {
      (function visit(node) {
        const list = [];
        form(node, list, context);
        if (list.length) places.push({ file, list });
        ts.forEachChild(node, visit);
      })(file);
    }
    const written = chosen => {
      const edits = new Map();
      for (const { file, list } of chosen) edits.set(file, [...edits.get(file) ?? [], ...list]);
      const evaluated = new Map(evaluatedTextsOf(base) ?? []);
      for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
      const next = rebuild(base, host, edits, evaluated);
      const errors = errorsOf(next, edits.keys());
      if (errors.length && process.env.TS_TO_RUST_TRACE_GAPS) {
        console.error(`${form.name}: ${ts.flattenDiagnosticMessageText(errors[0].messageText, ' ')}`);
      }
      return errors.length ? undefined : next;
    };
    if (!places.length) continue;
    // Where one place does not check, the others may.
    current = written(places) ?? (places.length > 1 && places.length <= 16
      ? (kept => kept.length ? written(kept) : undefined)(places.filter(place => written([place]))) : undefined) ?? current;
  }
  return current;
}

// The text of a type, the files it imports from named as the file it is written in names them.
export const importedFrom = (file, text) => text.replace(/import\("([^"]+)"\)/gu, (_, path) => {
  const from = /^(?:[a-z]:)?\//iu.test(path) ? relative(dirname(resolve(file.fileName)), resolve(path)).replace(/\\/gu, '/') + '.js' : path;
  return `import(${JSON.stringify(from === path || from.startsWith('.') ? from : './' + from)})`;
});

// The library collection (`Map`, `Set`) a type is, or undefined.
function collectionOf(type, { isLibrary }) {
  const name = type?.symbol?.name;
  return ['Map', 'Set', 'ReadonlyMap', 'ReadonlySet'].includes(name) && isLibrary(type.symbol.declarations[0].getSourceFile())
    ? name.replace('Readonly', '') : undefined;
}
const isEmptyArray = node => ts.isArrayLiteralExpression(node) && !node.elements.length;

// Whether an expression is only iterated: the head of `for...of`, a spread into an array, or the
// argument of `Array.from`, `new Set` or `new Map`.
function iterated(node) {
  const at = outermost(node), parent = at.parent;
  if (ts.isForOfStatement(parent)) return parent.expression === at;
  if (ts.isSpreadElement(parent)) return true;
  if (ts.isNewExpression(parent)) return parent.arguments?.[0] === at && ts.isIdentifier(parent.expression) && ['Set', 'Map'].includes(parent.expression.text);
  return ts.isCallExpression(parent) && parent.arguments[0] === at && parent.expression.getText() === 'Array.from';
}

// `const { kind, value = '' } = color ?? {}`: each name is the property of an object that may be
// missing. (A default replaces `undefined` only, so a property that may be `null` keeps the pattern.)
function missingObjects(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || node.type || !ts.isObjectBindingPattern(node.name) || !node.initializer || !node.name.elements.length
      || !(node.parent.flags & ts.NodeFlags.BlockScoped) || !ts.isVariableStatement(node.parent.parent)) return;
  const value = strip(node.initializer);
  if (!ts.isBinaryExpression(value) || value.operatorToken.kind !== K.QuestionQuestionToken || !ts.isIdentifier(strip(value.left))) return;
  const empty = strip(value.right);
  if (!ts.isObjectLiteralExpression(empty) || empty.properties.length) return;
  const source = strip(value.left);
  const symbol = checker.getSymbolAtLocation(source);
  const type = checker.getNonNullableType(checker.getTypeAtLocation(source));
  if (!symbol || type.isUnion() || !(type.flags & ts.TypeFlags.Object) || checker.getIndexInfosOfType(type).length) return;
  const names = [];
  for (const element of node.name.elements) {
    const key = element.propertyName ?? element.name;
    if (element.dotDotDotToken || !ts.isIdentifier(element.name) || !ts.isIdentifier(key)) return;
    const property = checker.getPropertyOfType(type, key.text);
    if (!property) return;
    // (A default that runs code could give the name of the object another one.)
    if (element.initializer && (function runs(at) {
      return ts.isCallExpression(at) || ts.isNewExpression(at) || ts.isAwaitExpression(at) || ts.isYieldExpression(at) || ts.isTaggedTemplateExpression(at)
        || ts.isBinaryExpression(at) && ts.isAssignmentOperator(at.operatorToken.kind) || ts.forEachChild(at, runs) || false;
    })(element.initializer)) return;
    const held = checker.getTypeOfSymbol(property);
    const parts = held.isUnion() ? held.types : [held];
    if (element.initializer && parts.some(part => part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Any | ts.TypeFlags.Unknown))) return;
    names.push(`${element.name.text} = ${source.text}?.${key.text}${element.initializer ? ` ?? (${element.initializer.getText()})` : ''}`);
  }
  list.push({ start: node.getStart(), end: node.end, text: names.join(', ') });
}

// `if (Array.isArray(items)) items.map(item => f(item))` of `items: readonly T[] | undefined`: TypeScript
// narrows it to `any[]`, though it is the array it was declared as.
const LISTED = new Set(['map', 'filter', 'flatMap', 'forEach', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'reduce', 'reduceRight', 'slice', 'at', 'toSorted', 'toReversed']);
function checkedLists(node, list, { checker, isLibrary }) {
  const receiver = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken
    && LISTED.has(node.expression.name.text) ? node.expression.expression
    : ts.isForOfStatement(node) && !node.awaitModifier ? node.expression : undefined;
  if (!receiver) return;
  const symbol = ts.isIdentifier(receiver) ? checker.getSymbolAtLocation(receiver)
    : ts.isPropertyAccessExpression(receiver) ? checker.getSymbolAtLocation(receiver.name) : undefined;
  if (!symbol) return;
  const itemOf = type => ['Array', 'ReadonlyArray'].includes(type.symbol?.name) && isLibrary(type.symbol.declarations[0].getSourceFile())
    ? checker.getTypeArguments(type)[0] : undefined;
  const isAny = type => Boolean(type && type.flags & ts.TypeFlags.Any);
  const seen = checker.getTypeAtLocation(receiver);
  if (!(seen.isIntersection() ? seen.types : [seen]).some(part => isAny(itemOf(part)))) return;
  const declared = checker.getTypeOfSymbol(symbol);
  const own = (declared.isUnion() ? declared.types : [declared]).filter(itemOf);
  if (own.length !== 1 || isAny(itemOf(own[0]))) return;
  const text = checker.typeToString(own[0], node, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType);
  list.push({ start: receiver.getStart(), end: receiver.getStart(), text: '(' }, { start: receiver.end, end: receiver.end, text: ` as ${text})` });
}

// `Object.groupBy(users, user => user.role)` by a union of strings: TypeScript types the groups as an
// object of optional properties. They are a dictionary, which has them in the order they were met.
function groupedKeys(node, list, { checker, isLibrary }) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'groupBy'
      || !ts.isIdentifier(node.expression.expression) || node.expression.expression.text !== 'Object'
      || !checker.getSymbolAtLocation(node.expression.expression)?.declarations?.some(item => isLibrary(item.getSourceFile()))) return;
  const type = checker.getTypeAtLocation(node), properties = checker.getPropertiesOfType(type);
  if (!properties.length || checker.getIndexInfosOfType(type).length || !properties.every(item => item.flags & ts.SymbolFlags.Optional)) return;
  const group = checker.getNonNullableType(checker.getTypeOfSymbol(properties[0]));
  list.push({ start: node.getStart(), end: node.getStart(), text: '(' },
    { start: node.end, end: node.end, text: ` as { [key: string]: ${checker.typeToString(group, node, ts.TypeFormatFlags.NoTruncation)} })` });
}

// `[{ next: [2] }, { next: [] }]` with nothing that says what the objects are: TypeScript gives the
// empty array the type `never[]`. It is written `[] as number[]`, as the property is in the other objects.
function siblingLists(node, list, { checker }) {
  const objects = ts.isArrayLiteralExpression(node) ? node.elements : ts.isConditionalExpression(node) ? [node.whenTrue, node.whenFalse] : [];
  if (objects.length < 2 || checker.getContextualType(node)) return;
  (function visit(group) {
    const members = new Map();
    for (const object of group) {
      const literal = ts.skipParentheses(object);
      if (!ts.isObjectLiteralExpression(literal)) return;
      for (const property of literal.properties) {
        if (!property.name || ts.isComputedPropertyName(property.name)) continue;
        const name = property.name.text;
        if (!members.has(name)) members.set(name, []);
        members.get(name).push(ts.isPropertyAssignment(property) ? property.initializer : property.name);
      }
    }
    for (const values of members.values()) {
      const empty = values.filter(isEmptyArray), others = values.filter(value => !isEmptyArray(value));
      if (!others.length) continue;
      if (!empty.length) {
        visit(values);
        continue;
      }
      const types = new Set(others.map(value => {
        const type = checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(value));
        return checker.isArrayType(type) ? checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation) : undefined;
      }));
      const [type] = types;
      if (types.size !== 1 || !type || /^(?:any|never)\[\]$/u.test(type)) continue;
      for (const value of empty) list.push({ start: value.end, end: value.end, text: ` as ${type}` });
    }
  })(objects);
}

// The one object type that has the properties of every member of a union, those only some have
// being optional; undefined where a member is no plain object type.
function joinedMembers(type, node, checker) {
  if (!type.isUnion() || type.types.some(part => !(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) || part.getCallSignatures().length
      || part.getConstructSignatures().length || checker.getIndexInfosOfType(part).length || checker.isArrayLikeType(part) || part.symbol?.flags & ts.SymbolFlags.Class)) return undefined;
  const members = new Map();
  for (const part of type.types) for (const property of checker.getPropertiesOfType(part)) {
    if (property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor) || property.name.startsWith('__@')) return undefined;
    if (!members.has(property.name)) members.set(property.name, { count: 0, optional: false, types: new Set() });
    const member = members.get(property.name), own = checker.getTypeOfSymbol(property);
    const optional = Boolean(property.flags & ts.SymbolFlags.Optional);
    member.count++;
    member.optional ||= optional;
    for (const item of own.isUnion() && !(own.flags & ts.TypeFlags.Boolean) ? own.types : [own]) {
      if (optional && item.flags & ts.TypeFlags.Undefined && !namesUndefined(property, checker)) continue;
      const text = checker.typeToString(item, node, ts.TypeFormatFlags.NoTruncation);
      member.types.add(item.getCallSignatures().length ? `(${text})` : text);
    }
  }
  return `{ ${[...members].map(([name, { count, optional, types }]) =>
    `${JSON.stringify(name)}${optional || count < type.types.length ? '?' : ''}: ${[...types].join(' | ') || 'undefined'}`).join('; ')} }`;
}

// `const { type, ...rest } = event` and `for (const key in event)` of a union of objects: what is
// left over is one object whose properties are those the member has.
function unionRests(node, list, { checker }) {
  if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && !node.type && node.name.elements.at(-1)?.dotDotDotToken) {
    const text = joinedMembers(checker.getTypeAtLocation(node.initializer), node, checker);
    if (text) list.push({ start: node.name.end, end: node.name.end, text: `: ${text}` });
  } else if (ts.isForInStatement(node)) {
    const text = joinedMembers(checker.getTypeAtLocation(node.expression), node, checker);
    if (text) list.push({ start: node.expression.getStart(), end: node.expression.end, text: `(${node.expression.getText()} as ${text})` });
  }
}

// Whether the type a property is declared with names `undefined`, or is not written.
function namesUndefined(property, checker) {
  const node = property.valueDeclaration?.type;
  if (!node) return true;
  const type = checker.getTypeFromTypeNode(node);
  return (type.isUnion() ? type.types : [type]).some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Unknown | ts.TypeFlags.Any));
}

// `Object.values(slots)` and `Object.entries(slots)` of an interface, whose lists TypeScript gives `any`
// values: they are of the types its properties have. (Under `exactOptionalPropertyTypes` a property that
// is there holds no `undefined` its type does not name.)
function listedProperties(node, list, { checker, isLibrary, exact }) {
  if (!ts.isCallExpression(node) || node.arguments.length !== 1 || !ts.isPropertyAccessExpression(node.expression)
      || node.typeArguments || !['values', 'entries'].includes(node.expression.name.text)
      || !ts.isIdentifier(node.expression.expression) || node.expression.expression.text !== 'Object') return;
  if (!checker.getSymbolAtLocation(node.expression.expression)?.declarations?.some(declaration => isLibrary(declaration.getSourceFile()))) return;
  const listed = checker.getTypeArguments(checker.getTypeAtLocation(node))?.[0];
  const values = node.expression.name.text === 'values' ? listed : listed && checker.isTupleType(listed) && checker.getTypeArguments(listed)[1];
  if (!values || !(values.flags & ts.TypeFlags.Any)) return;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(node.arguments[0]));
  const parts = type.isUnion() ? type.types : [type];
  if (!parts.every(part => part.flags & ts.TypeFlags.Object && !part.isClass() && !checker.getIndexInfosOfType(part).length
      && !part.getCallSignatures().length && !checker.isArrayLikeType(part))) return;
  // (`typeof slots` names the types of its properties also where their own names are not in scope.)
  let source = strip(node.arguments[0]);
  if (ts.isBinaryExpression(source) && source.operatorToken.kind === K.QuestionQuestionToken
      && ts.isObjectLiteralExpression(strip(source.right)) && !strip(source.right).properties.length) source = strip(source.left);
  const entity = item => ts.isIdentifier(item) || ts.isPropertyAccessExpression(item) && !item.questionDotToken && ts.isIdentifier(item.name) && entity(item.expression);
  const query = entity(source) && parts.filter(part => checker.getPropertiesOfType(part).length).length === 1 && `NonNullable<typeof ${source.getText()}>`;
  const names = new Set();
  for (const property of parts.flatMap(part => checker.getPropertiesOfType(part))) {
    const optional = property.flags & ts.SymbolFlags.Optional;
    if (property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor) || property.name.startsWith('__@')) return;
    const own = checker.getTypeOfSymbol(property);
    const written = property.valueDeclaration?.type && checker.getTypeFromTypeNode(property.valueDeclaration.type);
    if (own.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
    const present = optional && exact && written && !namesUndefined(property, checker);
    if (query) {
      const item = `${query}[${JSON.stringify(property.name)}]`;
      names.add(present ? `Exclude<${item}, undefined>` : item);
      continue;
    }
    for (const part of own.isUnion() && present ? [checker.getNonNullableType(own), ...own.types.filter(part => part.flags & ts.TypeFlags.Null)] : [own]) {
      names.add(checker.typeToString(part, node, ts.TypeFormatFlags.NoTruncation));
    }
  }
  if (!names.size) return;
  const element = importedFrom(node.getSourceFile(), `(${[...names].join(' | ')})`);
  list.push({ start: node.getStart(), end: node.getStart(), text: '(' },
    { start: node.end, end: node.end, text: ` as ${node.expression.name.text === 'values' ? element : `[string, ${element}]`}[])` });
}

// `new Set(ids)` where `ids` may be missing: `new Set(ids ?? [])`, which is empty as JavaScript's is.
function absentSources(node, list, { checker }) {
  if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.arguments?.length !== 1
      || !['Map', 'Set'].includes(node.expression.text) || ts.isSpreadElement(node.arguments[0])) return;
  const symbol = checker.getSymbolAtLocation(node.expression);
  if (!symbol?.declarations?.every(declaration => declaration.getSourceFile().isDeclarationFile)) return;
  const [source] = node.arguments;
  const type = checker.getTypeAtLocation(source);
  const missing = part => Boolean(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null));
  // (An array that may be missing is lowered as it is written.)
  if (!type.isUnion() || !type.types.some(missing) || type.types.every(missing)
      || node.expression.text === 'Set' && checker.isArrayType(checker.getNonNullableType(type))) return;
  list.push({ start: source.getStart(), end: source.end, text: `(${source.getText()}) ?? []` });
}

// `++counts[kind]` used as a value, where the key is one of the names of declared properties: the
// update of each property.
function keyedUpdates(node, list, { checker }) {
  const step = (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
    && [K.PlusPlusToken, K.MinusMinusToken].includes(node.operator);
  if (!step && !(ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind))) return;
  const target = strip(step ? node.operand : node.left);
  if (!ts.isElementAccessExpression(target)) return;
  let use = node;
  while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
  if (ts.isExpressionStatement(use.parent) || ts.isForStatement(use.parent) || ts.isVoidExpression(use.parent)) return;
  const owner = strip(target.expression), key = strip(target.argumentExpression);
  if (owner.kind !== K.ThisKeyword && !(ts.isIdentifier(owner) && constantName(owner, checker))) return;
  if (!ts.isIdentifier(key) || !constantName(key, checker)) return;
  const names = literalKeys(key, checker);
  const type = checker.getTypeAtLocation(owner);
  if (!names || names.length > KEY_BRANCHES || node.getText().length * names.length > BRANCH_TEXT || type.isUnion()
      || checker.isArrayLikeType(type) || !names.every(name => /^[A-Za-z_$][\w$]*$/u.test(name)
        && checker.getPropertyOfType(type, name)?.flags & ts.SymbolFlags.Property)) return;
  const from = node.getStart();
  const update = name => applyEdits(node.getText(), [{ start: target.getStart() - from, end: target.end - from, text: `${owner.getText()}.${name}` }]).text;
  list.push({ start: from, end: node.end, text: `(${names.map((name, index) =>
    `${index < names.length - 1 ? `${key.text} === '${name}' ? ` : ''}${step ? update(name) : `(${update(name)})`}`).join(' : ')})` });
}

// The type expected of a value, also in a literal that is spread into another
// (`{ ...model, ...(notes ? { notes: value } : {}) }`), which TypeScript expects nothing of.
function expectedType(node, checker) {
  const expected = checker.getContextualType(node);
  if (expected) return expected;
  const at = outermost(node), property = at.parent;
  if (!ts.isPropertyAssignment(property) || property.initializer !== at || !ts.isIdentifier(property.name)) return undefined;
  let spread = outermost(property.parent);
  while (ts.isConditionalExpression(spread.parent) && spread.parent.condition !== spread
      || ts.isBinaryExpression(spread.parent) && spread.parent.operatorToken.kind === K.AmpersandAmpersandToken && spread.parent.right === spread) {
    spread = outermost(spread.parent);
  }
  if (!ts.isSpreadAssignment(spread.parent)) return undefined;
  const outer = expectedType(spread.parent.parent, checker);
  const member = outer && checker.getPropertyOfType(checker.getNonNullableType(outer), property.name.text);
  return member && checker.getTypeOfSymbolAtLocation(member, node);
}

// `Object.fromEntries(Object.entries(slots).map(([key, value]) => [key, change(value)])) as Slots` of an
// object of declared properties: a copy of it, whose own properties are changed in their order.
function mappedProperties(node, list, context) {
  const { checker, isLibrary } = context;
  const called = (call, owner, name) => ts.isCallExpression(call) && call.arguments.length === 1 && !call.typeArguments
    && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === name && (owner === undefined
      || ts.isIdentifier(call.expression.expression) && call.expression.expression.text === owner
        && checker.getSymbolAtLocation(call.expression.expression)?.declarations?.some(declaration => isLibrary(declaration.getSourceFile())));
  if (!called(node, 'Object', 'fromEntries')) return;
  const map = strip(node.arguments[0]);
  if (!called(map, undefined, 'map') || !called(strip(map.expression.expression), 'Object', 'entries')) return;
  const callback = strip(map.arguments[0]);
  // (What an assertion says of the object is not needed: its own type is known.)
  let source = strip(strip(map.expression.expression).arguments[0]);
  while (ts.isAsExpression(source)) source = strip(source.expression);
  if (!ts.isArrowFunction(callback) || ts.isBlock(callback.body) || callback.modifiers?.length || callback.parameters.length !== 1) return;
  const pattern = callback.parameters[0].name;
  const pair = strip(callback.body);
  if (!ts.isArrayBindingPattern(pattern) || pattern.elements.length !== 2 || !ts.isArrayLiteralExpression(pair) || pair.elements.length !== 2
      || !pattern.elements.every(element => ts.isBindingElement(element) && ts.isIdentifier(element.name) && !element.initializer && !element.dotDotDotToken)) return;
  const [key, held] = pattern.elements.map(element => element.name);
  if (!ts.isIdentifier(pair.elements[0]) || checker.getSymbolAtLocation(pair.elements[0]) !== checker.getSymbolAtLocation(key)
      || ts.isSpreadElement(pair.elements[1])) return;
  let waits = false;
  (function scan(child) {
    if (ts.isAwaitExpression(child) || ts.isYieldExpression(child)) waits = true;
    ts.forEachChild(child, scan);
  })(callback.body);
  // The object, and what the result is taken for: one type of declared properties.
  const declared = type => type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) && !checker.getIndexInfosOfType(type).length
    && !checker.isArrayLikeType(type) && !type.getCallSignatures().length && checker.getPropertiesOfType(type).length > 0
    && checker.getPropertiesOfType(type).every(property => property.flags & ts.SymbolFlags.Property && !/^(?:\d|__@)/u.test(property.name));
  const type = checker.getNonNullableType(checker.getTypeAtLocation(source));
  const at = outermost(node);
  const asserted = ts.isAsExpression(at) ? at : ts.isAsExpression(at.parent) && at.parent.expression === at ? at.parent : undefined;
  const wanted = asserted ? checker.getTypeAtLocation(asserted.type) : expectedType(node, checker);
  const result = wanted && checker.getNonNullableType(wanted);
  if (waits || !result || !declared(type) || !declared(result)
      || !checker.isTypeAssignableTo(type, result) || !checker.isTypeAssignableTo(result, type)) return;
  // The function that makes it stands before the statement, where all that the callback names is known.
  let place = node;
  const alone = part => ts.isIterationStatement(part.parent, false) || ts.isIfStatement(part.parent);
  while (!(ts.isStatement(place) && (ts.isBlock(place.parent) || ts.isSourceFile(place.parent) || ts.isCaseOrDefaultClause(place.parent) || alone(place)))) {
    if (ts.isArrowFunction(place.parent) && place.parent.body === place) break;
    place = place.parent;
    // (A loop declares names that mean something else before it.)
    if (!place || ts.isClassElement(place) || ts.isParameter(place) || ts.isIterationStatement(place, false)) return;
  }
  // (One at a time before one statement: the next pass takes another.)
  context.hoisted ??= new Set();
  if (context.hoisted.has(place)) return;
  context.hoisted.add(place);
  const path = part => ts.isIdentifier(part) || ts.isPropertyAccessExpression(part) && ts.isIdentifier(part.name) && path(part.expression);
  const from = path(source) ? `NonNullable<typeof ${source.getText()}>` : printed(checker, type, node);
  let name = `__mapped${node.getStart()}`;
  while (node.getSourceFile().text.includes(name)) name += '_';
  const value = pair.elements[1];
  const present = checker.getTypeAtLocation(held);
  // (Under `exactOptionalPropertyTypes` a property that is there holds no `undefined` its type does not name.)
  const named = type => (type.isUnion() ? type.types : [type]).some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Unknown | ts.TypeFlags.Any));
  const mayMiss = named(present) && !(context.exact && present.flags & ts.TypeFlags.Any && checker.getPropertiesOfType(type).every(property =>
    !named(checker.getTypeOfSymbol(property)) || property.flags & ts.SymbolFlags.Optional && !namesUndefined(property, checker)));
  // (TypeScript has no type for a property of one of several names that is given the value of that
  // name; the lowering checks each.)
  // (Object.entries reads every value before the callback runs, as the copy does.)
  const maker = [{ text: `const ${name} = (__from: ${from}) => { const __to = { ...__from }; for (const ${key.text} of Object.keys(__to) as (keyof typeof __to)[]) { `
    + `const ${held.text} = __to[${key.text}]${mayMiss ? '' : '!'}; const __made: (typeof __to)[keyof typeof __to] | undefined = ` },
    { text: value.getText(), origin: value.getStart(), verbatim: true }, { text: `;\n// @ts-ignore\n__to[${key.text}] = __made; } return __to; };\n` }];
  if (ts.isStatement(place) && alone(place)) list.push({ start: place.getStart(), end: place.getStart(), parts: [{ text: '{ ' }, ...maker] }, { start: place.end, end: place.end, text: ' }' });
  else if (ts.isStatement(place)) list.push({ start: place.getStart(), end: place.getStart(), parts: maker });
  else list.push({ start: place.getStart(), end: place.getStart(), parts: [{ text: '{ ' }, ...maker, { text: 'return ' }] }, { start: place.end, end: place.end, text: '; }' });
  list.push({ start: node.getStart(), end: node.end, text: `${name}(${source.getText()})` });
}

// `const view = item as unknown as Record<string, unknown>` in a list of statements, where every use reads
// or writes a property `item` declares, by its name or by a key of known names (`view[key] = other[key]`):
// `item` itself, with a branch for each key. The view is the object, so it is seen to change through both.
function recordViews(node, list, { checker }) {
  if (!ts.isBlock(node) && !ts.isSourceFile(node) && !ts.isCaseOrDefaultClause(node)) return;
  const views = new Map();
  for (const statement of node.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)
        || statement.modifiers?.length) continue;
    for (const declaration of statement.declarationList.declarations) {
      let value = declaration.initializer && strip(declaration.initializer);
      if (!value || !ts.isIdentifier(declaration.name) || declaration.type || !ts.isAsExpression(value)) continue;
      const type = checker.getTypeAtLocation(declaration.name);
      const index = checker.getIndexInfoOfType(type, ts.IndexKind.String);
      if (!index || !(index.type.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) || checker.getPropertiesOfType(type).length) continue;
      while (ts.isAsExpression(value) || ts.isParenthesizedExpression(value)) value = value.expression;
      const own = checker.getTypeAtLocation(value);
      const parts = own.isUnion() ? own.types : [own];
      if (!parts.every(part => part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) && !checker.getIndexInfosOfType(part).length
          && !checker.isArrayLikeType(part) && !part.getCallSignatures().length)) continue;
      const symbol = checker.getSymbolAtLocation(declaration.name);
      views.set(symbol, { declaration, value, uses: [],
        names: new Set(checker.getPropertiesOfType(own).filter(property => !(property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor))).map(property => property.name)) });
    }
  }
  if (!views.size) return;
  (function scan(child) {
    const view = ts.isIdentifier(child) && views.get(ts.isShorthandPropertyAssignment(child.parent) ? checker.getShorthandAssignmentValueSymbol(child.parent) : checker.getSymbolAtLocation(child));
    if (view && child !== view.declaration.name) view.uses.push(child);
    ts.forEachChild(child, scan);
  })(node);
  // Each use, with the names its key can have.
  const read = (view, use) => {
    const access = use.parent;
    if (ts.isPropertyAccessExpression(access) && access.expression === use) return view.names.has(access.name.text) ? { access } : undefined;
    if (!ts.isElementAccessExpression(access) || access.expression !== use) return undefined;
    const key = strip(access.argumentExpression);
    if (ts.isStringLiteralLike(key)) return view.names.has(key.text) ? { access, names: [key.text] } : undefined;
    const names = ts.isIdentifier(key) && constantName(key, checker) && literalKeys(key, checker);
    return names?.length && names.every(name => view.names.has(name)) ? { access, key, names } : undefined;
  };
  for (const [symbol, view] of views) {
    view.uses = view.uses.map(use => read(view, use));
    if (!view.uses.every(Boolean)) views.delete(symbol);
  }
  const outermost = use => {
    let outer;
    for (let at = use.access; at !== node; at = at.parent) if (wholes.has(at)) outer = at;
    return outer;
  };
  // The statements that read by a key, the outer ones of those inside each other.
  const wholes = new Map();
  const keyed = [...views.values()].flatMap(view => view.uses.filter(use => use.key));
  const loops = new Map();
  for (const use of keyed) {
    let at = use.access;
    while (!ts.isStatement(at)) at = at.parent;
    // (Where several statements of a loop use its key, a branch has them all: a test in one tells
    // the next what the property holds.)
    const list = checker.getSymbolAtLocation(use.key)?.valueDeclaration?.parent;
    const loop = list && ts.isVariableDeclarationList(list) && ts.isForOfStatement(list.parent) && list.parent.statement;
    if (loop) {
      if (loops.has(loop) && loops.get(loop) !== at) wholes.set(loop, []);
      loops.set(loop, at);
    }
    wholes.set(at, []);
  }
  for (const use of keyed) {
    wholes.get(outermost(use)).push(use);
  }
  const edits = [...views.values()].map(({ declaration, value }) => ({ start: declaration.initializer.getStart(), end: declaration.initializer.end, text: value.getText() }));
  const literal = [...views.values()].flatMap(view => view.uses.filter(use => use.names && !use.key));
  const named = (access, name, from) => ({ start: access.expression.end - from, end: access.end - from,
    text: /^[\w$]+$/u.test(name) && !/^\d/u.test(name) ? '.' + name : `[${JSON.stringify(name)}]` });
  for (const use of literal) if (!outermost(use)) edits.push(named(use.access, use.names[0], 0));
  for (const [whole, uses] of wholes) {
    if (!uses.length) continue;
    const inside = literal.filter(use => outermost(use) === whole);
    const key = checker.getSymbolAtLocation(uses[0].key);
    const declared = key?.valueDeclaration;
    if (uses.some(use => checker.getSymbolAtLocation(use.key) !== key) || declared.pos >= whole.pos && declared.end <= whole.end) return;
    if (ts.isVariableStatement(whole) || [...views.values()].some(view => view.declaration.pos >= whole.pos && view.declaration.end <= whole.end)) return;
    const names = [...new Set(uses.flatMap(use => use.names))];
    const from = whole.getStart();
    const branch = name => applyEdits(whole.getText(), [...uses.map(use => named(use.access, name, from)),
      ...inside.map(use => named(use.access, use.names[0], from))]).text;
    if (names.length > VIEW_KEYS || whole.getText().length * names.length > BRANCH_TEXT) return;
    edits.push({ start: from, end: whole.end,
      text: names.map((name, index) => `${index < names.length - 1 ? `if (${uses[0].key.text} === ${JSON.stringify(name)}) ` : ''}{ ${branch(name)} }`).join(' else ') });
  }
  list.push(...edits);
}

// `set ?? []` where it is iterated: the empty collection of the same kind gives as little.
function emptyDefaults(node, list, context) {
  if (!ts.isBinaryExpression(node) || ![K.QuestionQuestionToken, K.BarBarToken].includes(node.operatorToken.kind)
      || !isEmptyArray(strip(node.right)) || !iterated(node)) return;
  const { checker } = context;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(node.left));
  const kind = collectionOf(type, context);
  if (!kind) return;
  const types = checker.getTypeArguments(type).map(part => checker.typeToString(part, node, ts.TypeFormatFlags.NoTruncation));
  list.push({ start: node.right.getStart(), end: node.right.end, text: `new ${kind}<${types.join(', ')}>()` });
}

// `const [first, ...rest] = list` of an iterable of the program: a pattern with a rest element runs
// the iterator to its end, as a spread does.
function iterableTargets(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || !ts.isArrayBindingPattern(node.name) || !node.initializer || node.type
      || !node.name.elements.at(-1)?.dotDotDotToken) return;
  const type = checker.getTypeAtLocation(node.initializer);
  // (A regular expression match is an array of its own type.)
  if (type.flags & ts.TypeFlags.Any || checker.isArrayLikeType(type) || checker.isArrayType(type) || checker.isTupleType(type) || type.flags & ts.TypeFlags.StringLike
      || ts.isArrayLiteralExpression(strip(node.initializer))) return;
  list.push({ start: node.initializer.getStart(), end: node.initializer.getStart(), text: '[...' },
    { start: node.initializer.end, end: node.initializer.end, text: ']' });
}

// `Promise.all(map.values())`: the promises of a library collection, listed first.
function promiseLists(node, list, context) {
  if (!ts.isCallExpression(node) || node.arguments.length !== 1 || !ts.isPropertyAccessExpression(node.expression)
      || node.expression.expression.getText() !== 'Promise' || !['all', 'race', 'any', 'allSettled'].includes(node.expression.name.text)) return;
  const { checker } = context;
  const promise = checker.getSymbolAtLocation(node.expression.expression);
  if (!promise?.declarations?.some(declaration => context.isLibrary(declaration.getSourceFile()))) return;
  const argument = strip(node.arguments[0]);
  const collection = ts.isCallExpression(argument) && ts.isPropertyAccessExpression(argument.expression)
    && ['values', 'keys'].includes(argument.expression.name.text) ? argument.expression.expression : argument;
  if (!collectionOf(checker.getTypeAtLocation(collection), context)) return;
  list.push({ start: argument.getStart(), end: argument.getStart(), text: '[...' }, { start: argument.end, end: argument.end, text: ']' });
}

// `Array.from({ length: n }, make)`: a function given by its name is called by an arrow function
// with the arguments it takes (the element, `undefined`, and the index).
function namedMakers(node, list, { checker }) {
  if (!ts.isCallExpression(node) || node.arguments.length !== 2 || node.expression.getText() !== 'Array.from'
      || !ts.isObjectLiteralExpression(strip(node.arguments[0]))) return;
  const maker = strip(node.arguments[1]);
  if (!ts.isIdentifier(maker)) return;
  let symbol = checker.getSymbolAtLocation(maker);
  if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  const fixed = declaration && (ts.isFunctionDeclaration(declaration)
    || ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);
  const signatures = checker.getSignaturesOfType(checker.getTypeAtLocation(maker), ts.SignatureKind.Call);
  if (!fixed || signatures.length !== 1) return;
  const taken = signatures[0].parameters.length;
  if (taken > 2 || signatures[0].parameters.some(parameter => parameter.valueDeclaration?.dotDotDotToken)) return;
  const names = ['__tsr_item', '__tsr_index'].slice(0, taken).join(', ');
  list.push({ start: node.arguments[1].getStart(), end: node.arguments[1].end, text: `(${names}) => ${maker.text}(${names})` });
}

// A generator's parameter its body assigns: a local that starts with it.
function generatorParameters(node, list, { checker }) {
  if (!node.asteriskToken || !node.body || !node.parameters?.length) return;
  const file = node.getSourceFile();
  const lets = [];
  for (const parameter of node.parameters) {
    if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.modifiers?.length) continue;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    let assigned = false;
    (function visit(at) {
      const target = ts.isBinaryExpression(at) && ts.isAssignmentOperator(at.operatorToken.kind) ? at.left
        : (ts.isPrefixUnaryExpression(at) || ts.isPostfixUnaryExpression(at)) && [K.PlusPlusToken, K.MinusMinusToken].includes(at.operator) ? at.operand
        : undefined;
      if (target) (function names(part) {
        if (ts.isIdentifier(part) && checker.getSymbolAtLocation(part) === symbol) assigned = true;
        if (ts.isPropertyAccessExpression(part) || ts.isElementAccessExpression(part)) return;
        ts.forEachChild(part, names);
      })(target);
      ts.forEachChild(at, visit);
    })(node.body);
    // (Other parameters' defaults see the parameter itself.)
    if (!assigned || node.parameters.some(other => other.initializer?.getText().match(/[\w$]+/gu)?.includes(parameter.name.text))) continue;
    let name = `__tsr_${parameter.name.text}`;
    while (file.identifiers?.has(name)) name += '_';
    list.push({ start: parameter.name.getStart(), end: parameter.name.end, text: name });
    lets.push(`let ${parameter.name.text}: typeof ${name} = ${name};`);
  }
  if (lets.length) list.push({ start: node.body.getStart() + 1, end: node.body.getStart() + 1, text: ' ' + lets.join(' ') });
}

// A pattern naming the parts of a collection's values: of a name for the value.
function loopPatterns(node, list, context) {
  if (!ts.isForOfStatement(node) || !ts.isVariableDeclarationList(node.initializer)) return;
  const [declaration] = node.initializer.declarations;
  if (ts.isIdentifier(declaration.name)) return;
  const { checker } = context;
  const source = strip(node.expression);
  const method = ts.isCallExpression(source) && ts.isPropertyAccessExpression(source.expression) && source.expression;
  const kind = collectionOf(checker.getNonNullableType(checker.getTypeAtLocation(method ? method.expression : source)), context);
  if (!kind || (method ? !(method.name.text === 'values' || method.name.text === 'keys') : kind !== 'Set')) return;
  const file = node.getSourceFile();
  let name = '__tsr_of' + node.getStart();
  while (file.identifiers?.has(name)) name += '_';
  const keyword = node.initializer.getText().slice(0, declaration.getStart() - node.initializer.getStart());
  list.push({ start: declaration.name.getStart(), end: declaration.name.end, text: name },
    { start: node.statement.getStart(), end: node.statement.getStart(), text: `{ ${keyword}${declaration.name.getText()} = ${name}; ` },
    { start: node.statement.end, end: node.statement.end, text: ' }' });
}

// `for (const [index, { x, y }] of list.entries())`: a name for the element, taken apart in the body.
function entryPatterns(node, list, { checker }) {
  if (!ts.isForOfStatement(node) || !ts.isVariableDeclarationList(node.initializer)) return;
  const [declaration] = node.initializer.declarations;
  const source = strip(node.expression);
  if (declaration.type || !ts.isCallExpression(source)
      || !ts.isPropertyAccessExpression(source.expression) || source.expression.name.text !== 'entries' || source.arguments.length) return;
  const type = checker.getTypeAtLocation(source.expression.expression);
  if (!checker.isArrayType(type) && !checker.isTupleType(type)) return;
  const file = node.getSourceFile();
  const fresh = prefix => {
    let name = prefix + node.getStart();
    while (file.identifiers?.has(name)) name += '_';
    return name;
  };
  const keyword = node.initializer.getText().slice(0, declaration.getStart() - node.initializer.getStart());
  const inBody = text => list.push({ start: node.statement.getStart(), end: node.statement.getStart(), text: `{ ${keyword}${text}; ` },
    { start: node.statement.end, end: node.statement.end, text: ' }' });
  // `for (const entry of list.entries())`: the pair is a new array each turn.
  if (ts.isIdentifier(declaration.name)) {
    const at = fresh('__tsr_at'), value = fresh('__tsr_of');
    list.push({ start: declaration.name.getStart(), end: declaration.name.end, text: `[${at}, ${value}]` });
    return inBody(`${declaration.name.text} = [${at}, ${value}] as [number, typeof ${value}]`);
  }
  if (!ts.isArrayBindingPattern(declaration.name) || declaration.name.elements.length !== 2) return;
  const [index, element] = declaration.name.elements;
  const named = part => ts.isBindingElement(part) && ts.isIdentifier(part.name) && !part.initializer && !part.dotDotDotToken;
  if (!ts.isOmittedExpression(index) && !named(index) || ts.isOmittedExpression(element) || element.dotDotDotToken) return;
  const pattern = !named(element);
  if (!pattern && !ts.isOmittedExpression(index)) return;
  const value = pattern ? fresh('__tsr_of') : element.name.text;
  list.push({ start: declaration.name.getStart(), end: declaration.name.end,
    text: `[${ts.isOmittedExpression(index) ? fresh('__tsr_at') : index.name.text}, ${value}]` });
  // (The default of the element itself is that of a variable holding `undefined`.)
  if (pattern) inBody(element.initializer ? `[${element.getText()}] = [${value}]` : `${element.name.getText()} = ${value}`);
}

// `const [a, b] = [f(), g()]` where an element may be `undefined`: a variable for each, declared
// in the order the elements run (none can name the variables, which have no value before).
function listedValues(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || !ts.isArrayBindingPattern(node.name) || !node.initializer || !ts.isVariableDeclarationList(node.parent)) return;
  const source = strip(node.initializer);
  if (!ts.isArrayLiteralExpression(source)) return;
  const names = node.name.elements, values = source.elements;
  if (!names.length || names.length !== values.length || values.some(value => ts.isSpreadElement(value) || ts.isOmittedExpression(value))
      || names.some(name => ts.isOmittedExpression(name) || !ts.isIdentifier(name.name) || name.initializer || name.dotDotDotToken)) return;
  if (node.type && !(ts.isTupleTypeNode(node.type) && node.type.elements.length === names.length
      && !node.type.elements.some(type => ts.isNamedTupleMember(type) || ts.isOptionalTypeNode(type) || ts.isRestTypeNode(type)))) return;
  const absent = value => {
    const type = checker.getTypeAtLocation(value);
    return (type.isUnion() ? type.types : [type]).some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null));
  };
  if (!values.some(absent)) return;
  // The declared types stay the pattern's: `let [a] = [undefined]` and widened literals differ.
  const constant = Boolean(node.parent.flags & ts.NodeFlags.Const);
  const parts = names.map((name, index) => {
    const type = node.type ? node.type.elements[index].getText()
      : constant ? undefined : checker.typeToString(checker.getTypeAtLocation(name.name), node, ts.TypeFormatFlags.NoTruncation);
    return `${name.name.text}${type ? `: ${type}` : ''} = ${values[index].getText()}`;
  });
  list.push({ start: node.getStart(), end: node.end, text: parts.join(', ') });
}

// `Date.now` and `performance.now` as a value: a function that calls it.
function clockValues(node, list, { checker, isLibrary }) {
  if (!ts.isPropertyAccessExpression(node) || !['Date.now', 'performance.now'].includes(node.getText())) return;
  const at = outermost(node), parent = at.parent;
  const given = (ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent))
      && parent.initializer === at || (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && Boolean(parent.arguments?.includes(at))
    || ts.isBinaryExpression(parent) && parent.right === at && [K.QuestionQuestionToken, K.BarBarToken, K.EqualsToken].includes(parent.operatorToken.kind);
  if (!given || !checker.getSymbolAtLocation(node.expression)?.declarations?.some(declaration => isLibrary(declaration.getSourceFile()))) return;
  list.push({ start: at.getStart(), end: at.end, text: `(() => ${node.getText()}())` });
}

// The constructor `Intl.X` a node names, if it is one Node.js has.
function intlConstructor(node, { checker, isLibrary }) {
  node = strip(node);
  return ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression) && node.expression.text === 'Intl'
    && checker.getSymbolAtLocation(node.expression)?.declarations?.some(declaration => isLibrary(declaration.getSourceFile()))
    && typeof Intl[node.name.text] === 'function' ? node.name.text : undefined;
}

// `typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(...) : fallback`: Node.js has it.
function intlTests(node, list, context) {
  if (!ts.isConditionalExpression(node)) return;
  const test = strip(node.condition);
  if (!ts.isBinaryExpression(test) || !ts.isTypeOfExpression(strip(test.left)) || !ts.isStringLiteral(strip(test.right))
      || !intlConstructor(strip(test.left).expression, context)) return;
  const equal = [K.EqualsEqualsToken, K.EqualsEqualsEqualsToken].includes(test.operatorToken.kind);
  if (!equal && ![K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken].includes(test.operatorToken.kind)) return;
  const branch = (strip(test.right).text === 'function') === equal ? node.whenTrue : node.whenFalse;
  list.push({ start: node.getStart(), end: branch.getStart(), text: '(' }, { start: branch.end, end: node.end, text: ')' });
}

// A const typed with the members of an Intl object the program uses is that object.
function intlShapes(node, list, context) {
  if (!ts.isVariableDeclaration(node) || !node.type || !node.initializer || !ts.isIdentifier(node.name)
      || !(node.parent.flags & ts.NodeFlags.Const) || !ts.isNewExpression(strip(node.initializer))
      || !intlConstructor(strip(node.initializer).expression, context)) return;
  const declared = context.checker.getTypeFromTypeNode(node.type).symbol;
  if (!declared || declared.declarations.some(declaration => context.isLibrary(declaration.getSourceFile()))) return;
  list.push({ start: node.name.end, end: node.type.end, text: '' });
}

const BUILTIN_FUNCTIONS = new Set(['String', 'Number', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite']);

// `String`, `Number`, `Boolean`, `parseInt`, `parseFloat`, `isNaN` and `isFinite` passed as a
// function value: a wrapper arrow with the contextual signature's parameter count.
function builtinFunctionValues(node, list, { checker, isLibrary }) {
  if (!ts.isIdentifier(node) || !BUILTIN_FUNCTIONS.has(node.text)) return;
  const at = outermost(node), parent = at.parent;
  const given = (ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent))
      && parent.initializer === at
    || (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && Boolean(parent.arguments?.includes(at))
    || ts.isArrayLiteralExpression(parent)
    || ts.isReturnStatement(parent) && parent.expression === at
    || ts.isBinaryExpression(parent) && parent.right === at && [K.QuestionQuestionToken, K.BarBarToken, K.EqualsToken].includes(parent.operatorToken.kind);
  if (!given || ts.isTypeNode(parent) || ts.isPropertyAccessExpression(parent) && parent.name === at) return;
  const symbol = checker.getSymbolAtLocation(node);
  if (!symbol?.declarations?.length || !symbol.declarations.every(declaration => isLibrary(declaration.getSourceFile()))) return;
  const contextual = checker.getContextualType(at);
  const signatures = contextual?.getCallSignatures();
  if (!signatures || signatures.length !== 1) return;
  const params = signatures[0].getParameters();
  const arity = node.text === 'parseInt' ? Math.min(params.length, 2) : Math.min(params.length, 1);
  const firstType = params[0] && checker.getTypeOfSymbolAtLocation(params[0], at);
  const needsString = (node.text === 'parseInt' || node.text === 'parseFloat')
    && Boolean(firstType && (firstType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)));
  const firstArg = needsString ? 'String(__tsr_v)' : '__tsr_v';
  const secondType = params[1] && checker.getTypeOfSymbolAtLocation(params[1], at);
  const needsNumber = node.text === 'parseInt'
    && Boolean(secondType && (secondType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)));
  const secondArg = needsNumber ? '(__tsr_r === undefined ? undefined : Number(__tsr_r))' : '__tsr_r';
  const wrapped = arity === 0 ? `(() => ${node.text}())`
    : arity === 1 ? `((__tsr_v) => ${node.text}(${firstArg}))`
    : `((__tsr_v, __tsr_r) => ${node.text}(${firstArg}, ${secondArg}))`;
  list.push({ start: at.getStart(), end: at.end, text: wrapped });
}

// An object type with members of its own and an index signature for any others: where the program
// still checks without the signature, nothing reads, writes or gives it another property.
function openShapes(node, list) {
  if (!ts.isInterfaceDeclaration(node) && !ts.isTypeLiteralNode(node)) return;
  const [index, ...others] = node.members.filter(ts.isIndexSignatureDeclaration);
  if (!index || others.length || node.members.length < 2 || index.parameters[0]?.type?.kind !== K.StringKeyword) return;
  list.push({ start: index.getStart(), end: index.end, text: '' });
}

// `let [name, value] = text.split('=') as [string, string | undefined]`: the array in a name of its
// own, whose elements are read as the types given (one said to be there stops the program if it is
// not). A tuple of one type is an array already.
function madeTuple(node, cast, source, list, checker) {
  const types = cast.type.elements;
  const compiled = types.map(type => checker.getTypeFromTypeNode(type));
  if (compiled.every(type => type === compiled[0]) || types.some(type => ts.isRestTypeNode(type) || ts.isOptionalTypeNode(type)
      || ts.isNamedTupleMember(type)) || !ts.isVariableStatement(node.parent.parent)) return;
  let name = '__tsr_tuple' + node.getStart();
  while (node.getSourceFile().identifiers?.has(name)) name += '_';
  const parts = [`${name} = ${source.getText()}`];
  for (const [index, element] of node.name.elements.entries()) {
    if (ts.isOmittedExpression(element)) continue;
    if (!ts.isIdentifier(element.name) || element.initializer || element.dotDotDotToken || !types[index]) return;
    const absent = compiled[index].flags & ts.TypeFlags.Undefined || compiled[index].isUnion() && compiled[index].types.some(part => part.flags & ts.TypeFlags.Undefined);
    parts.push(`${element.name.text}: ${types[index].getText()} = ${name}[${index}]${absent ? '' : '!'}`);
  }
  list.push({ start: node.getStart(), end: node.end, text: parts.join(', ') });
}

// An array taken apart as the tuple TypeScript is told it is.
function tupleViews(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || !ts.isArrayBindingPattern(node.name) || node.type || !node.initializer) return;
  const cast = bare(node.initializer);
  if (!ts.isAsExpression(cast) || !ts.isTupleTypeNode(cast.type)) return;
  const source = bare(cast.expression);
  let root = source;
  while (ts.isPropertyAccessExpression(root) && !root.questionDotToken) root = root.expression;
  if (!checker.isArrayType(checker.getTypeAtLocation(source))) return;
  if (!ts.isIdentifier(root) && root.kind !== K.ThisKeyword) return madeTuple(node, cast, source, list, checker);
  const parts = [];
  for (const [index, element] of node.name.elements.entries()) {
    if (ts.isOmittedExpression(element)) continue;
    if (!ts.isIdentifier(element.name) || element.initializer || element.dotDotDotToken) return;
    parts.push(`${element.name.text} = ${source.getText()}[${index}]!`);
  }
  if (parts.length) list.push({ start: node.getStart(), end: node.end, text: parts.join(', ') });
}

// Whether a type is a dictionary: a string index signature and nothing else.
const isDictionary = (checker, type) => Boolean(type.flags & ts.TypeFlags.Object && !checker.getPropertiesOfType(type).length
  && !type.getCallSignatures().length && !type.getConstructSignatures().length
  && checker.getIndexInfosOfType(type).length === 1 && checker.getIndexTypeOfType(type, ts.IndexKind.String));

// The dictionary of an intersection of one with optional members it could hold anyway
// (`Record<string, string | number> & { key?: string }`), or undefined.
function dictionaryOf(checker, type) {
  if (!type.isIntersection()) return undefined;
  const [dictionary, ...others] = type.types.filter(part => isDictionary(checker, part));
  if (!dictionary || others.length) return undefined;
  const held = checker.getIndexTypeOfType(dictionary, ts.IndexKind.String);
  const members = type.types.filter(part => part !== dictionary);
  return members.every(part => part.flags & ts.TypeFlags.Object && checker.getPropertiesOfType(part).length
    && !part.getCallSignatures().length && !part.getConstructSignatures().length && !checker.getIndexInfosOfType(part).length
    && checker.getPropertiesOfType(part).every(member => member.flags & ts.SymbolFlags.Optional && !(member.flags & ts.SymbolFlags.Method)
      && checker.isTypeAssignableTo(checker.getNonNullableType(checker.getTypeOfSymbol(member)), held))) ? dictionary : undefined;
}
const printed = (checker, type, node) => checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);

// The members only say which of the dictionary's values some keys have: the type is the
// dictionary, and reading such a key asserts it (a value of another type stops the program).
function dictionaryMembers(file, list, { checker }) {
  if (!ts.isSourceFile(file)) return;
  const edits = [];
  let known = true, typed = false;
  const shaped = node => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    return (type.isUnion() ? type.types : [type]).some(part => dictionaryOf(checker, part));
  };
  (function visit(node) {
    if (ts.isIntersectionTypeNode(node)) {
      const type = checker.getTypeFromTypeNode(node);
      const dictionary = dictionaryOf(checker, type);
      const written = dictionary && node.types.find(part => checker.getTypeFromTypeNode(part) === dictionary);
      if (written) {
        edits.push({ start: node.getStart(), end: node.end, text: written.getText() });
        typed = true;
        return;
      }
    }
    if (ts.isPropertyAccessExpression(node) && shaped(node.expression)) {
      const type = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
      if (checker.getPropertyOfType(type, node.name.text)) {
        const parent = node.parent;
        const target = ts.isAssignmentTarget(node) || ts.isDeleteExpression(parent)
          || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator);
        if (node.flags & ts.NodeFlags.OptionalChain && (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)
            || ts.isCallExpression(parent)) && parent.expression === node) known = false;
        // (An index names a dictionary's key wherever a property could.)
        edits.push({ start: node.expression.end, end: node.end,
          text: `${node.questionDotToken ? '?.' : ''}[${JSON.stringify(node.name.text)}]` });
        if (!target) {
          // (After `delete` it reads as `undefined`, which the compiled dictionary finds out.)
          const seen = checker.getTypeAtLocation(node);
          const read = seen.flags & ts.TypeFlags.Undefined ? checker.getTypeOfSymbol(checker.getPropertyOfType(type, node.name.text)) : seen;
          const text = printed(checker, read, node) + (read === seen ? '' : ' | undefined');
          edits.push({ start: node.getStart(), end: node.getStart(), text: '(' },
            { start: node.end, end: node.end, text: ` as ${text})` });
        }
      }
    }
    ts.forEachChild(node, visit);
    // (A pattern that names such a member and takes the rest: see `dictionaryRests`.)
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && !node.type && shaped(node.initializer)) {
      const parts = restParts(node, checker);
      if (parts) edits.push(...parts);
      else known = false;
    }
  })(file);
  if (known && typed) list.push(...edits);
}

// The reads and deletes that take a dictionary apart from `sourceName` one key at a time.
function dictPatternParts(pattern, type, sourceName, checker, node) {
  const shapes = (type.isUnion() ? type.types : [type]).filter(part => checker.getPropertiesOfType(part).length
    || checker.getIndexInfosOfType(part).length);
  // (`{ [key: string]: number; total: number }` too: what it leaves over has the index alone.)
  const withNames = part => checker.getIndexInfosOfType(part).length === 1 && !part.getCallSignatures().length && !part.getConstructSignatures().length
    && !checker.isArrayLikeType(part) && checker.getIndexTypeOfType(part, ts.IndexKind.String)
    && checker.getPropertiesOfType(part).every(property => !property.name.startsWith('__@') && !(property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)));
  const [dictionary, ...others] = new Set(shapes.map(part => isDictionary(checker, part) ? part : dictionaryOf(checker, part) ?? (withNames(part) ? part : undefined)));
  if (!dictionary || others.length) return undefined;
  const text = printed(checker, dictionary, node);
  const left = isDictionary(checker, dictionary) ? text : `{ [key: string]: ${printed(checker, checker.getIndexTypeOfType(dictionary, ts.IndexKind.String), node)} }`;
  const reads = [], keys = [];
  let rest = '';
  const isPath = key => ts.isIdentifier(key) || ts.isPropertyAccessExpression(key) && !key.questionDotToken && isPath(key.expression);
  for (const element of pattern.elements) {
    const computed = element.propertyName && ts.isComputedPropertyName(element.propertyName) && element.propertyName.expression;
    if (!ts.isIdentifier(element.name) || element.propertyName && !computed && !ts.isIdentifier(element.propertyName) && !ts.isStringLiteral(element.propertyName)) return undefined;
    if (computed) {
      // `{ [item.id]: gone, ...rest }`: the key is read once, before the entry is.
      const type = checker.getTypeAtLocation(computed);
      if (!isPath(computed) || element.initializer || !(type.isUnion() ? type.types : [type]).every(part => part.flags & ts.TypeFlags.StringLike)) return undefined;
      const key = `${sourceName}_key${keys.length}`;
      reads.push(`${key} = ${computed.getText()}`, `${element.name.text} = ${sourceName}[${key}]`);
      keys.push(key);
      continue;
    }
    if (element.dotDotDotToken) {
      reads.push(`${element.name.text}: ${left} = { ...${sourceName} }`);
      rest = element.name.text;
      continue;
    }
    const key = JSON.stringify((element.propertyName ?? element.name).text);
    const read = checker.getTypeAtLocation(element.name);
    const named = shapes.some(part => checker.getPropertyOfType(part, JSON.parse(key)));
    if (element.initializer) {
      if (named) return undefined;
      reads.push(`${element.name.text} = ${sourceName}[${key}] === undefined ? (${element.initializer.getText()}) : ${sourceName}[${key}]`);
    } else reads.push(`${element.name.text} = ${sourceName}[${key}]${named ? ` as ${printed(checker, read, node)}` : ''}`);
    keys.push(key);
  }
  const deletes = rest ? keys.map(key => ` delete ${rest}[${key}];`).join('') : '';
  return { text, reads, deletes };
}

// The edits that take a dictionary apart one read at a time.
function restParts(node, checker) {
  const statement = node.parent.parent;
  if (!ts.isVariableStatement(statement) || statement.modifiers?.length || node.parent.declarations.length !== 1
      || !(ts.isBlock(statement.parent) || ts.isSourceFile(statement.parent) || ts.isCaseOrDefaultClause(statement.parent))) return undefined;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(node.initializer));
  const name = `__tsr_dict${node.getStart()}`;
  const parts = dictPatternParts(node.name, type, name, checker, node);
  if (!parts) return undefined;
  const list = statement.declarationList;
  const keyword = list.getText().slice(0, node.getStart() - list.getStart());
  return [{ start: list.getStart(), end: node.initializer.getStart(), text: `const ${name}: ${parts.text} = ` },
    { start: statement.end, end: statement.end, text: `${statement.getText().endsWith(';') ? '' : ';'} ${keyword}${parts.reads.join(', ')};${parts.deletes}` }];
}

// `for...in` over an object of declared properties: the names it has when the loop starts. One that
// the body may have deleted by its turn is left out.
function objectKeyLoops(node, list, { checker, isLibrary }) {
  if (!ts.isForInStatement(node) || !ts.isVariableDeclarationList(node.initializer) || !(node.initializer.flags & ts.NodeFlags.BlockScoped)) return;
  const source = bare(node.expression);
  if (!ts.isIdentifier(source) && !(ts.isPropertyAccessExpression(source) && !source.questionDotToken && ts.isIdentifier(source.expression))) return;
  const given = checker.getTypeAtLocation(source);
  const type = checker.getNonNullableType(given);
  if (!(type.flags & ts.TypeFlags.Object) || checker.isArrayLikeType(type) || checker.getIndexInfosOfType(type).length || type.getCallSignatures().length
      || type.symbol?.flags & ts.SymbolFlags.Class || !checker.getPropertiesOfType(type).length
      || type.symbol?.declarations?.some(declaration => isLibrary(declaration.getSourceFile()) && !ts.isMappedTypeNode(declaration))) return;
  const text = source.getText();
  const name = node.initializer.declarations[0].name.getText();
  // (A call could reach the object too, other than one of a built-in function that calls nothing back.)
  const quiet = call => {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    return Boolean(declaration) && isLibrary(declaration.getSourceFile()) && !/^(?:Reflect|Object)\b/u.test(call.expression.getText())
      && call.arguments.every(argument => !checker.getTypeAtLocation(argument).getCallSignatures().length);
  };
  let deletes = false;
  (function visit(child) {
    if (ts.isDeleteExpression(child) || ts.isCallExpression(child) && !quiet(child)) deletes = true;
    else ts.forEachChild(child, visit);
  })(node.statement);
  const anywhere = deletes && /\bdelete\b|\bReflect\b/u.test(node.getSourceFile().text);
  const [inWord] = node.getChildren().filter(child => child.kind === K.InKeyword);
  list.push({ start: inWord.getStart(), end: node.expression.end, text: `of Object.keys(${text}${given === type ? '' : ' ?? {}'})` });
  if (anywhere) {
    const test = `if (!(${name} in ${text}${given === type ? '' : '!'})) continue;`;
    list.push(ts.isBlock(node.statement) ? { start: node.statement.getStart() + 1, end: node.statement.getStart() + 1, text: ` ${test}` }
      : { start: node.statement.getStart(), end: node.statement.getStart(), text: `{ ${test} ` });
    if (!ts.isBlock(node.statement)) list.push({ start: node.statement.end, end: node.statement.end, text: ' }' });
  }
}

// The rest of an object given where one of the wider type is expected, in a program that deletes
// properties of such objects: a copy of the object, from which the named properties are deleted.
// (The object then has one type wherever it is held.)
function widerRests(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || !ts.isObjectBindingPattern(node.name) || !node.initializer || node.type
      || !node.name.elements.at(-1)?.dotDotDotToken || node.name.elements.length < 2) return;
  const statement = node.parent.parent;
  if (!ts.isVariableStatement(statement) || statement.modifiers?.length || node.parent.declarations.length !== 1
      || !(ts.isBlock(statement.parent) || ts.isSourceFile(statement.parent))) return;
  const named = node.name.elements.slice(0, -1);
  const rest = node.name.elements.at(-1).name;
  if (named.some(element => !ts.isIdentifier(element.name) || element.initializer || element.propertyName && !ts.isIdentifier(element.propertyName))) return;
  const symbols = new Set(named.map(element => checker.getSymbolAtLocation(element.name)));
  const kept = checker.getSymbolAtLocation(rest);
  let used = false;
  const wanted = new Set();
  (function visit(child) {
    if (ts.isIdentifier(child) && child.parent.parent !== node.name) {
      const symbol = checker.getSymbolAtLocation(child);
      if (symbols.has(symbol)) used = true;
      const given = symbol === kept && ts.isExpression(child) && checker.getContextualType(child);
      if (given) wanted.add(checker.getNonNullableType(given));
    }
    ts.forEachChild(child, visit);
  })(statement.parent);
  const deleted = deletedFrom(node.getSourceFile(), checker);
  const [type, ...others] = [...wanted].filter(type => deleted.has(propertyNames(type, checker)));
  if (used || !type || others.length || type === checker.getTypeAtLocation(rest)) return;
  const names = named.map(element => (element.propertyName ?? element.name).text);
  if (!names.every(name => checker.getPropertyOfType(type, name)?.flags & ts.SymbolFlags.Optional)) return;
  list.push({ start: node.name.getStart(), end: node.initializer.getStart(), text: `${rest.text}: ${printed(checker, type, node)} = { ...(` },
    { start: node.initializer.end, end: node.initializer.end, text: ') }' },
    { start: statement.end, end: statement.end, text: `${statement.getText().endsWith(';') ? '' : ';'}${names.map(name => ` delete ${rest.text}.${name};`).join('')}` });
}

const propertyNames = (type, checker) => checker.getPropertiesOfType(type).map(property => property.name).sort().join();

// The objects that a file deletes properties of, by the names of their properties (`theme` of
// `const theme = { ...prior, ...own }; delete theme.cs; result.theme = theme;` has a type of its own).
const DELETED = new WeakMap();
function deletedFrom(file, checker) {
  let types = DELETED.get(file);
  if (types?.checker === checker) return types.found;
  types = { checker, found: new Set() };
  if (file.text.includes('delete ')) {
    (function visit(node) {
      const target = ts.isDeleteExpression(node) && bare(node.expression);
      if (target && ts.isPropertyAccessExpression(target)) {
        types.found.add(propertyNames(checker.getNonNullableType(checker.getTypeAtLocation(target.expression)), checker));
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  DELETED.set(file, types);
  return types.found;
}

// An assignment as the whole body of an arrow `forEach` calls: its value goes nowhere, so it is a
// statement.
function statementCallbacks(node, list, { checker, isLibrary }) {
  if (!ts.isArrowFunction(node) || ts.isBlock(node.body) || node.modifiers?.length) return;
  const body = bare(node.body);
  const changes = ts.isBinaryExpression(body) && ts.isAssignmentOperator(body.operatorToken.kind)
    || ts.isPrefixUnaryExpression(body) && (body.operator === K.PlusPlusToken || body.operator === K.MinusMinusToken)
    || ts.isPostfixUnaryExpression(body) || ts.isDeleteExpression(body);
  const at = outermost(node);
  const call = at.parent;
  if (!changes || !ts.isCallExpression(call) || call.arguments[0] !== at || !ts.isPropertyAccessExpression(call.expression)
    || call.expression.name.text !== 'forEach') return;
  const declarations = checker.getSymbolAtLocation(call.expression.name)?.declarations;
  if (!declarations?.length || !declarations.every(declaration => isLibrary(declaration.getSourceFile()))) return;
  list.push({ start: node.body.getStart(), end: node.body.end, parts: [{ text: '{ ' },
    { text: body.getText(), origin: body.getStart(), verbatim: true }, { text: '; }' }] });
}

// A dictionary's key deleted by its name.
function dottedDeletes(node, list, { checker }) {
  if (!ts.isDeleteExpression(node)) return;
  const target = bare(node.expression);
  if (!ts.isPropertyAccessExpression(target) || target.questionDotToken || !ts.isIdentifier(target.name)) return;
  const type = checker.getTypeAtLocation(target.expression);
  if (type.isUnion() || !checker.getIndexInfoOfType(type, ts.IndexKind.String) || checker.getPropertyOfType(type, target.name.text)) return;
  list.push({ start: target.expression.end, end: target.name.end, text: `[${JSON.stringify(target.name.text)}]` });
}

// A dictionary's other entries: a copy of it without the keys the pattern names,
// in variable declarations, function parameters and `for...of` heads.
function dictionaryRests(node, list, { checker }) {
  if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && !node.type && node.name.elements.length) {
    list.push(...restParts(node, checker) ?? []);
    return;
  }
  if (ts.isParameter(node) && ts.isObjectBindingPattern(node.name) && !node.initializer && node.name.elements.length) {
    const fn = node.parent;
    if (!ts.isFunctionLike(fn) || !fn.body) return;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    const name = `__tsr_dict${node.getStart()}`;
    const parts = dictPatternParts(node.name, type, name, checker, node);
    if (!parts) return;
    const setup = `const ${parts.reads.join(', ')};${parts.deletes}`;
    if (ts.isBlock(fn.body)) {
      list.push({ start: node.name.getStart(), end: node.name.end, text: name },
        { start: fn.body.getStart() + 1, end: fn.body.getStart() + 1, text: ` ${setup} ` });
    } else if (ts.isArrowFunction(fn)) {
      list.push({ start: node.name.getStart(), end: node.name.end, text: name },
        { start: fn.body.getStart(), end: fn.body.getStart(), text: `{ ${setup} return (` },
        { start: fn.body.end, end: fn.body.end, text: '); }' });
    }
    return;
  }
  if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)
      && node.initializer.declarations.length === 1) {
    const [decl] = node.initializer.declarations;
    if (!ts.isObjectBindingPattern(decl.name) || !decl.name.elements.length) return;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(decl.name));
    const name = `__tsr_dict${decl.getStart()}`;
    const parts = dictPatternParts(decl.name, type, name, checker, decl);
    if (!parts) return;
    const keyword = node.initializer.getText().slice(0, decl.getStart() - node.initializer.getStart());
    const setup = `${keyword}${parts.reads.join(', ')};${parts.deletes}`;
    list.push({ start: decl.name.getStart(), end: decl.name.end, text: name },
      { start: node.statement.getStart(), end: node.statement.getStart(), text: `{ ${setup} ` },
      { start: node.statement.end, end: node.statement.end, text: ' }' });
  }
}

const quotedKey = text => `'${JSON.stringify(text).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
const KEY_BRANCHES = 16;
const VIEW_KEYS = 64;
const BRANCH_TEXT = 40_000;

// The parts of `Object.assign(target, { a: v, [key]: w })` as a statement: properties whose names
// run no code, given to an object (not one of an unknown type, whose properties are its own).
function assignedParts(node, { checker, isLibrary }) {
  if (!ts.isExpressionStatement(node)) return undefined;
  const call = strip(node.expression);
  if (!ts.isCallExpression(call) || call.arguments.length !== 2 || call.arguments.some(ts.isSpreadElement)
      || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'assign' || call.expression.questionDotToken
      || !ts.isIdentifier(call.expression.expression) || call.expression.expression.text !== 'Object') return undefined;
  if (!checker.getSymbolAtLocation(call.expression.expression)?.declarations?.some(declaration => isLibrary(declaration.getSourceFile()))) return undefined;
  const [target, literal] = call.arguments;
  const source = strip(literal);
  if (!ts.isObjectLiteralExpression(source) || !source.properties.length) return undefined;
  const type = checker.getTypeAtLocation(target);
  if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Union | ts.TypeFlags.Intersection)) || checker.getSignaturesOfType(type, ts.SignatureKind.Call).length) return undefined;
  const parts = [];
  for (const property of source.properties) {
    if (ts.isShorthandPropertyAssignment(property)) {
      parts.push({ name: property.name.text, value: property.name });
      continue;
    }
    if (!ts.isPropertyAssignment(property)) return undefined;
    const name = property.name;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
      // (`{ __proto__: v }` sets the prototype of the literal.)
      if (name.text === '__proto__') return undefined;
      parts.push({ name: name.text, value: property.initializer });
      continue;
    }
    const key = ts.isComputedPropertyName(name) && strip(name.expression);
    if (!key || !(ts.isIdentifier(key) && constantName(key, checker) || ts.isStringLiteralLike(key))) return undefined;
    parts.push({ key, value: property.initializer });
  }
  return { target, parts };
}

// Whether a name is a `const`, or a parameter nothing assigns.
function constantName(node, checker) {
  let declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
  while (declaration && ts.isBindingElement(declaration)) declaration = declaration.parent.parent;
  if (!declaration) return false;
  if (ts.isVariableDeclaration(declaration)) return Boolean(declaration.parent.flags & ts.NodeFlags.Const);
  if (!ts.isParameter(declaration)) return false;
  const symbol = checker.getSymbolAtLocation(node);
  return !(function assigned(child) {
    if (ts.isIdentifier(child) && child.parent !== declaration && checker.getSymbolAtLocation(child) === symbol && ts.isAssignmentTarget(child)) return true;
    return Boolean(ts.forEachChild(child, assigned));
  })(declaration.parent);
}

const literalKeys = (key, checker, type = checker.getTypeAtLocation(key)) => {
  const parts = type.isUnion() ? type.types : [type];
  return parts.every(part => part.isStringLiteral()) ? parts.map(part => part.value) : undefined;
};

// `{ ...o, [key]: value }` where a record is expected and the key names one of several of its
// properties: a literal per key. (The key is a constant, so reading it again has no effect.)
function namedLiterals(node, list, context) {
  const { checker } = context;
  if (ts.isComputedPropertyName(node) && ts.isPropertyAssignment(node.parent)) {
    // `{ ['a']: value }` is `{ 'a': value }` (but for `__proto__`, which would set the prototype).
    const text = strip(node.expression);
    if (ts.isStringLiteral(text) && text.text !== '__proto__') list.push({ start: node.getStart(), end: node.end, text: text.getText() });
    return;
  }
  if (!ts.isObjectLiteralExpression(node) || ts.isAssignmentTarget(node)) return;
  const computed = node.properties.filter(property => property.name && ts.isComputedPropertyName(property.name));
  if (computed.length !== 1 || !ts.isPropertyAssignment(computed[0])) return;
  const { name } = computed[0];
  const key = strip(name.expression);
  if (!ts.isIdentifier(key) || !constantName(key, checker)) return;
  const names = literalKeys(key, checker);
  if (!names || names.length < 2 || names.length > KEY_BRANCHES || names.includes('__proto__')) return;
  const contextual = checker.getContextualType(node);
  const expected = contextual && checker.getNonNullableType(contextual);
  if (!expected || expected.isUnion() || checker.getIndexInfosOfType(expected).length || !names.every(item => checker.getPropertyOfType(expected, item))) return;
  const text = node.getText();
  if (text.length * names.length > BRANCH_TEXT) return;
  // (One inside another is written by the next pass.)
  context.named ??= new Set();
  if (node.properties.some(property => property.name && ts.isComputedPropertyName(property.name) && ts.isStringLiteral(strip(property.name.expression)))) return;
  for (let at = node.parent; at; at = at.parent) if (context.named.has(at)) return;
  context.named.add(node);
  const from = node.getStart();
  const literal = item => text.slice(0, name.getStart() - from) + JSON.stringify(item) + text.slice(name.end - from);
  list.push({ start: from, end: node.end, text: `(${names.slice(0, -1).map(item => `${key.text} === ${JSON.stringify(item)} ? ${literal(item)} : `).join('')}${literal(names.at(-1))})` });
}

// `Object.assign(o, { [key]: p[key] })` where the key names one of several properties: a branch per
// key, in each of which the key and what is read by it have one type. The branches hold the
// statement, or the loop's body where that reads by the key as well (`const v = p[key]`).
function keyBranches(node, list, context) {
  const { checker } = context;
  const parts = assignedParts(node, context)?.parts;
  const split = parts?.filter(part => part.key && literalKeys(part.key, checker)?.length > 1);
  if (split?.length !== 1) return;
  const [{ key }] = split;
  const symbol = checker.getSymbolAtLocation(key);
  let declaration = symbol.valueDeclaration;
  while (ts.isBindingElement(declaration)) declaration = declaration.parent.parent;
  const loop = ts.isVariableDeclaration(declaration) && ts.isForOfStatement(declaration.parent.parent) ? declaration.parent.parent : undefined;
  const inside = (outer, item) => item && item.getSourceFile() === outer.getSourceFile() && item.pos >= outer.pos && item.end <= outer.end;
  let earlier = false;
  if (loop) (function scan(child) {
    // (So does another read by the key, whose values would have several types.)
    if (child === node) return;
    if (ts.isElementAccessExpression(child) && checker.getSymbolAtLocation(strip(child.argumentExpression)) === symbol) earlier = true;
    ts.forEachChild(child, scan);
  })(loop.statement);
  if (loop) (function scan(child) {
    if (ts.isIdentifier(child) && checker.getSymbolAtLocation(child) !== symbol) {
      const own = checker.getSymbolAtLocation(child)?.valueDeclaration;
      if (inside(loop.statement, own) && !inside(node, own)) earlier = true;
    }
    ts.forEachChild(child, scan);
  })(node);
  const whole = earlier ? loop.statement : node;
  // (The loop may have left out some keys by the statement.)
  const names = literalKeys(key, checker, earlier ? checker.getTypeOfSymbol(symbol) : undefined);
  if (!names || names.length > KEY_BRANCHES) return;
  // (Another assignment of the same body is in its branches already.)
  context.branched ??= new Set();
  for (let at = node; at; at = at.parent) if (context.branched.has(at)) return;
  // (A test of the key is still written in each branch, where it may be known to fail.)
  const from = whole.getStart(), widened = [];
  (function scan(child) {
    const isKey = item => ts.isIdentifier(strip(item)) && checker.getSymbolAtLocation(strip(item)) === symbol;
    const tested = ts.isSwitchStatement(child) && isKey(child.expression) ? child.expression
      : ts.isBinaryExpression(child) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(child.operatorToken.kind)
        ? [child.left, child.right].find(isKey) : undefined;
    if (tested) widened.push({ start: tested.getStart() - from, end: tested.end - from, text: `(${key.text} as string)` });
    ts.forEachChild(child, scan);
  })(whole);
  const text = applyEdits(whole.getText(), widened).text;
  if (text.length * names.length > BRANCH_TEXT) return;
  context.branched.add(whole);
  list.push({ start: whole.getStart(), end: whole.end,
    text: `{ ${names.map((name, index) => `${index < names.length - 1 ? `if (${key.text} === ${quotedKey(name)}) ` : ''}{ ${text} }`).join(' else ')} }` });
}

// `Object.assign(o, { a: f(), b })` as a statement: the target and the values run in order, then
// each property is assigned (as `Object.assign` does, through a setter where there is one).
function assignedLiterals(node, list, context) {
  const found = assignedParts(node, context);
  if (!found) return;
  const { checker } = context;
  const { target, parts } = found;
  // Whether a value is the same wherever it is written among the assignments.
  const settled = value => {
    value = strip(value);
    if (ts.isIdentifier(value)) return value.text === 'undefined' || constantName(value, checker);
    if (ts.isArrayLiteralExpression(value)) return value.elements.every(element => !ts.isSpreadElement(element) && settled(element));
    if (ts.isObjectLiteralExpression(value)) {
      return value.properties.every(property => ts.isShorthandPropertyAssignment(property) ? settled(property.name)
        : ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) && settled(property.initializer));
    }
    return ts.isLiteralExpression(value) || ts.isArrowFunction(value) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(value.kind)
      || ts.isPrefixUnaryExpression(value) && ts.isNumericLiteral(value.operand);
  };
  const at = node.getStart();
  const lines = [];
  let holder = strip(target).getText();
  if (!ts.isIdentifier(strip(target)) && strip(target).kind !== K.ThisKeyword
      || ts.isIdentifier(strip(target)) && !constantName(strip(target), checker) && !parts.every(part => settled(part.value))) {
    holder = `__tsr_target${at}`;
    lines.push(`const ${holder} = ${target.getText()};`);
  }
  // (The first value runs before any assignment where it is, if those after it do nothing.)
  const inPlace = parts.slice(1).every(part => settled(part.value));
  const values = parts.map((part, index) => {
    if (settled(part.value) || inPlace) return part.value.getText();
    lines.push(`const __tsr_value${at}_${index} = ${part.value.getText()};`);
    return `__tsr_value${at}_${index}`;
  });
  for (const [index, part] of parts.entries()) {
    const access = part.key ? `[${part.key.getText()}]` : /^[A-Za-z_$][\w$]*$/u.test(part.name) && checker.getPropertyOfType(checker.getTypeAtLocation(target), part.name) ? `.${part.name}` : `[${quotedKey(part.name)}]`;
    lines.push(`${holder}${access} = ${values[index]};`);
  }
  list.push({ start: at, end: node.end, text: `{ ${lines.join(' ')} }` });
}

// `Array.from<number>({ length: n }).fill(0)`: the filled list, where the value is one that runs
// no code (every element of the list `Array.from` makes is replaced).
function filledLists(node, list, { checker, isLibrary }) {
  if (!ts.isCallExpression(node) || node.arguments.length !== 1 || !ts.isPropertyAccessExpression(node.expression)
      || node.expression.name.text !== 'fill' || node.expression.questionDotToken) return;
  const made = strip(node.expression.expression), [value] = node.arguments;
  if (!ts.isCallExpression(made) || made.arguments.length !== 1 || made.expression.getText() !== 'Array.from') return;
  if (!checker.getSymbolAtLocation(made.expression.expression)?.declarations?.some(declaration => isLibrary(declaration.getSourceFile()))) return;
  const source = strip(made.arguments[0]);
  if (!ts.isObjectLiteralExpression(source) || source.properties.length !== 1 || source.properties[0].name?.getText() !== 'length') return;
  const settled = strip(value);
  if (!(ts.isLiteralExpression(settled) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(settled.kind)
      || ts.isIdentifier(settled) && constantName(settled, checker) || ts.isPrefixUnaryExpression(settled) && ts.isNumericLiteral(settled.operand))) return;
  const type = checker.getIndexTypeOfType(checker.getTypeAtLocation(node), ts.IndexKind.Number);
  if (!type) return;
  list.push({ start: node.getStart(), end: node.end, text: `Array.from(${source.getText()}, (): ${checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation)} => ${value.getText()})` });
}

// `(test ? set : map).has(key)` of library collections: each branch calls its own.
function chosenReceivers(node, list, context) {
  const access = ts.isCallExpression(node) && !node.questionDotToken ? node.expression : node;
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken || access === node && access.name.text !== 'size') return;
  const chosen = strip(access.expression);
  if (!ts.isConditionalExpression(chosen) || !ts.isParenthesizedExpression(access.expression)) return;
  const { checker } = context;
  const arms = [chosen.whenTrue, chosen.whenFalse];
  if (!arms.every(arm => collectionOf(checker.getTypeAtLocation(arm), context))) return;
  const call = node.getSourceFile().text.slice(access.expression.end, node.end);
  if (call.length > 2_000) return;
  const [yes, no] = arms.map(arm => `(${arm.getText()})${call}`);
  list.push({ start: node.getStart(), end: node.end, text: `(${chosen.condition.getText()} ? ${yes} : ${no})` });
}

// `{ ...{ a: 1, b }, c }`: a literal spread into another lists its properties there.
function literalSpreads(node, list) {
  if (!ts.isSpreadAssignment(node)) return;
  const literal = strip(node.expression);
  if (!ts.isObjectLiteralExpression(literal) || !literal.properties.length
      || !literal.properties.every(property => ts.isShorthandPropertyAssignment(property) || ts.isSpreadAssignment(property)
        || ts.isPropertyAssignment(property) && property.name.text !== '__proto__')) return;
  list.push({ start: node.getStart(), end: literal.properties[0].getStart(), text: '' },
    { start: literal.properties.at(-1).end, end: node.end, text: '' });
}

// `{ ...(options ?? {}) }`, `{ ...(options || {}) }`: spreading an object that is not there copies nothing either.
function emptySpreads(node, list, { checker }) {
  if (!ts.isSpreadAssignment(node)) return;
  const choice = strip(node.expression);
  if (!ts.isBinaryExpression(choice) || ![K.QuestionQuestionToken, K.BarBarToken].includes(choice.operatorToken.kind)) return;
  const other = strip(choice.right);
  if (!ts.isObjectLiteralExpression(other) || other.properties.length) return;
  const type = checker.getTypeAtLocation(choice.left);
  const parts = type.isUnion() ? type.types : [type];
  if (!parts.every(part => part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Undefined | ts.TypeFlags.Null))
      || !parts.some(part => part.flags & ts.TypeFlags.Object)) return;
  list.push({ start: node.expression.getStart(), end: node.expression.end, text: choice.left.getText() });
}

// `test ? [] : list()`: an empty array nothing gives a type is one of the kind beside it.
function emptyArms(node, list, { checker }) {
  if (!isEmptyArray(node) || !ts.isArrayLiteralExpression(node)) return;
  const at = outermost(node), parent = at.parent;
  if (!ts.isConditionalExpression(parent) || parent.condition === at || checker.getContextualType(node)) return;
  const other = checker.getNonNullableType(checker.getTypeAtLocation(parent.whenTrue === at ? parent.whenFalse : parent.whenTrue));
  if (!checker.isArrayType(other) || isEmptyArray(strip(parent.whenTrue === at ? parent.whenFalse : parent.whenTrue))) return;
  list.push({ start: node.getStart(), end: node.end, text: `([] as ${checker.typeToString(other, node, ts.TypeFormatFlags.NoTruncation)})` });
}

// `console.log(list, change())` shows the list after the change: the arguments are evaluated in
// order into locals, then shown.
//
//   console.log('now', list, change());     { const a = list, b = change(); console.log('now', a, b); }
function shownArguments(node, list, { checker }) {
  if (!ts.isCallExpression(node) || !/^console\.\w+$/u.test(node.expression.getText()) || node.arguments.length < 2
      || node.arguments.some(ts.isSpreadElement)) return;
  const arrow = ts.isArrowFunction(node.parent) && node.parent.body === node;
  if (!arrow && !ts.isExpressionStatement(node.parent)) return;
  const primitive = argument => {
    const type = checker.getTypeAtLocation(argument);
    return (type.isUnion() ? type.types : [type]).every(part => !(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection | ts.TypeFlags.NonPrimitive
      | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)));
  };
  const runs = argument => {
    let found = false;
    (function visit(at) {
      if (ts.isFunctionLike(at)) return;
      if (ts.isCallExpression(at) || ts.isNewExpression(at) || ts.isTemplateExpression(at) || ts.isAwaitExpression(at) || ts.isDeleteExpression(at)
        || ts.isSpreadAssignment(at) || ts.isSpreadElement(at)
        || ts.isPropertyAccessExpression(at) && checker.getSymbolAtLocation(at.name)?.flags & ts.SymbolFlags.Accessor
        || ts.isBinaryExpression(at) && ts.isAssignmentOperator(at.operatorToken.kind)
        || (ts.isPrefixUnaryExpression(at) || ts.isPostfixUnaryExpression(at)) && [K.PlusPlusToken, K.MinusMinusToken].includes(at.operator)) found = true;
      ts.forEachChild(at, visit);
    })(argument);
    return found;
  };
  const args = [...node.arguments];
  // (Also of an object read after the code that ran.)
  if (!args.some((argument, index) => !primitive(argument) && args.some((other, at) => at !== index && runs(other)))) return;
  const kept = argument => ts.isLiteralExpression(argument) || ts.isFunctionLike(argument)
    || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(argument.kind) || argument.getText() === 'undefined';
  const end = arrow ? node : node.parent;
  const names = args.map((argument, index) => (kept(argument) ? argument.getText() : `__tsr_shown${index}`));
  // (Each argument stays where it stands, so that an error in it names its place.)
  const bound = args.map((argument, index) => ({ argument, index })).filter(({ argument }) => !kept(argument));
  let from = node.getStart();
  for (const { argument, index } of bound) {
    list.push({ start: from, end: argument.getStart(), text: `${from === node.getStart() ? '{ ' : '; '}const __tsr_shown${index} = ` });
    from = argument.end;
  }
  list.push({ start: from, end: end.end, text: `; ${node.expression.getText()}(${names.join(', ')}); }` });
}

// `Object.assign({}, a, b)`: the properties of both in a new object, and those a literal writes
// (`Object.assign({ retries: 3 }, options)`).
function assignedCopies(node, list, { checker, isLibrary }) {
  if (!ts.isCallExpression(node) || node.expression.getText() !== 'Object.assign' || node.arguments.length < 2
      || node.arguments.some(ts.isSpreadElement) || ts.isExpressionStatement(node.parent)) return;
  const declarations = checker.getSymbolAtLocation(node.expression.name)?.declarations;
  if (!declarations?.length || !declarations.every(declaration => isLibrary(declaration.getSourceFile()))) return;
  const written = argument => {
    const literal = strip(argument);
    return ts.isObjectLiteralExpression(literal) && literal.properties.every(property => ts.isSpreadAssignment(property)
      || (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && !ts.isComputedPropertyName(property.name))
      ? literal.properties : undefined;
  };
  if (!written(node.arguments[0])) return;
  const names = argument => checker.getPropertiesOfType(checker.getTypeAtLocation(argument)).map(property => property.name);
  const parts = node.arguments.flatMap((argument, index) => {
    const properties = written(argument);
    if (!properties) return [`...(${argument.getText()})`];
    // (TypeScript refuses a property written out that what follows always replaces.)
    const later = new Set(node.arguments.slice(index + 1).flatMap(names));
    return properties.some(property => property.name && later.has(property.name.text)) ? [`...(${strip(argument).getText()})`]
      : properties.map(property => property.getText());
  });
  list.push({ start: node.getStart(), end: node.end, text: `({ ${parts.join(', ')} })` });
}

// The library's `Function`, a function called with any arguments.
function anyFunctions(node, list, { checker, isLibrary }) {
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName) || node.typeName.text !== 'Function') return;
  const declarations = checker.getSymbolAtLocation(node.typeName)?.declarations;
  if (!declarations?.length || !declarations.every(declaration => isLibrary(declaration.getSourceFile()))) return;
  list.push({ start: node.getStart(), end: node.end, text: '((...args: any[]) => any)' });
}

// A method only Dates have, called on an `any` value: the value is one, or the call fails.
const DATE_METHODS = new Set(Object.getOwnPropertyNames(Date.prototype).filter(name => /^(?:[gs]et|to(?:ISO|UTC|Date|Time|LocaleDate|LocaleTime)|toGMT)/u.test(name)));
function anyDates(node, list, { checker, declares }) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.questionDotToken
      || !DATE_METHODS.has(node.expression.name.text) || declares(node.expression.name.text)) return;
  const receiver = node.expression.expression;
  if (!(checker.getTypeAtLocation(receiver).flags & ts.TypeFlags.Any) || strip(receiver) !== receiver) return;
  list.push({ start: receiver.getStart(), end: receiver.getStart(), text: '(' }, { start: receiver.end, end: receiver.end, text: ' as Date)' });
}

// A constant of type `any` given a string, number or boolean is one.
function plainConstants(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || node.type?.kind !== K.AnyKeyword || !ts.isIdentifier(node.name) || !node.initializer
      || !(ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const)) return;
  const type = checker.getTypeAtLocation(node.initializer);
  if (!(type.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike))) return;
  const wide = checker.typeToString(checker.getBaseTypeOfLiteralType(type));
  list.push({ start: node.type.getStart(), end: node.type.end, text: wide });
}

// A function constant of a module whose type ends with a rest parameter: its own parameters say
// so, those it does not name included.
function restConstants(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || !node.type || !ts.isIdentifier(node.name) || !node.initializer
      || !ts.isVariableStatement(node.parent.parent) || !ts.isSourceFile(node.parent.parent.parent)
      || !(ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const)) return;
  const arrow = strip(node.initializer);
  if (!ts.isArrowFunction(arrow) || arrow.typeParameters?.length || arrow.parameters.some(parameter => parameter.initializer || parameter.questionToken)) return;
  const signatures = checker.getTypeFromTypeNode(node.type).getCallSignatures();
  if (signatures.length !== 1 || signatures[0].typeParameters?.length) return;
  const last = signatures[0].parameters.at(-1)?.valueDeclaration;
  if (!last || !ts.isParameter(last) || !last.dotDotDotToken) return;
  const fixed = signatures[0].parameters.length - 1;
  const written = type => checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);
  const rest = checker.getTypeOfSymbol(signatures[0].parameters.at(-1));
  if (!checker.isArrayType(rest)) return;
  const typed = parameter => (parameter.type ? parameter.getText() : `${parameter.getText()}: ${written(checker.getTypeAtLocation(parameter))}`);
  const parameters = arrow.parameters.slice(0, fixed).map(typed);
  signatures[0].parameters.slice(parameters.length, fixed)
    .forEach((parameter, index) => parameters.push(`_unused${index}: ${written(checker.getTypeOfSymbol(parameter))}`));
  // The parameters in the place of the rest parameter: itself, or names for its first elements.
  const named = arrow.parameters.slice(fixed);
  if (arrow.parameters.slice(0, fixed).some(parameter => parameter.dotDotDotToken)) return;
  const itself = named.length === 1 && named[0].dotDotDotToken;
  if (!itself && named.some(parameter => !ts.isIdentifier(parameter.name))) return;
  parameters.push(itself ? typed(named[0]) : `...${named.length ? '__tsr_rest' : '_rest'}: ${written(rest)}`);
  const result = arrow.type?.getText() ?? written(checker.getReturnTypeOfSignature(signatures[0]));
  const start = (arrow.getChildren().find(child => child.kind === K.OpenParenToken) ?? arrow.parameters[0]).getStart();
  list.push({ start, end: arrow.equalsGreaterThanToken.getStart(), text: `(${parameters.join(', ')}): ${result} ` });
  if (!itself && named.length) {
    const reads = named.map((parameter, index) => (parameter.dotDotDotToken ? `const ${parameter.name.text} = __tsr_rest.slice(${index}); `
      : `let ${parameter.name.text} = __tsr_rest[${index}]!; `)).join('');
    if (ts.isBlock(arrow.body)) list.push({ start: arrow.body.getStart() + 1, end: arrow.body.getStart() + 1, text: ` ${reads}` });
    else {
      const gives = checker.getReturnTypeOfSignature(signatures[0]).flags & ts.TypeFlags.Void ? '' : 'return ';
      list.push({ start: arrow.body.getStart(), end: arrow.body.getStart(), text: `{ ${reads}${gives}` }, { start: arrow.body.end, end: arrow.body.end, text: '; }' });
    }
  }
  list.push({ start: node.name.end, end: node.type.end, text: '' });
}

// `const mix = []` that gets values of several types: TypeScript works the type of its elements out
// from what is added, and gives it where the list is read.
function mixedLists(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || node.type || !ts.isIdentifier(node.name) || !node.initializer
      || !isEmptyArray(strip(node.initializer))) return;
  const symbol = checker.getSymbolAtLocation(node.name);
  const scope = ts.findAncestor(node, at => ts.isFunctionLike(at) || ts.isSourceFile(at));
  const parts = new Map();
  (function visit(at) {
    if (ts.isIdentifier(at) && at !== node.name && at.text === node.name.text && checker.getSymbolAtLocation(at) === symbol) {
      const type = checker.getTypeAtLocation(at);
      const element = checker.isArrayType(type) && checker.getTypeArguments(type)[0];
      if (element && !(element.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never))) {
        for (const part of element.isUnion() && !(element.flags & ts.TypeFlags.Boolean) ? element.types : [element]) {
          const text = checker.typeToString(checker.getBaseTypeOfLiteralType(part), node, ts.TypeFormatFlags.NoTruncation);
          parts.set(text, /=>|^new /u.test(text) ? `(${text})` : text);
        }
      }
    }
    ts.forEachChild(at, visit);
  })(scope);
  if (parts.size === 1) return;
  // (One nothing is added to, which is only looked at.)
  const element = parts.size ? `(${[...parts.values()].join(' | ')})` : 'unknown';
  list.push({ start: node.name.end, end: node.name.end, text: `: ${element}[]` });
}

// The `this` a callback of an array method is given: `xs.map(o.show, o)` calls the method on `o`,
// and a function that reads `this` is an arrow function where the value is the `this` around it.
const WITH_THIS = new Set(['map', 'filter', 'forEach', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap']);
function thisArguments(node, list, { checker, isLibrary }) {
  if (!ts.isCallExpression(node) || node.arguments.length !== 2 || !ts.isPropertyAccessExpression(node.expression)
      || !WITH_THIS.has(node.expression.name.text)) return;
  const declarations = checker.getSymbolAtLocation(node.expression.name)?.declarations;
  if (!declarations?.length || !declarations.every(declaration => isLibrary(declaration.getSourceFile()))) return;
  const receiver = checker.getNonNullableType(checker.getTypeAtLocation(node.expression.expression));
  if (!checker.isArrayType(receiver) && !checker.isTupleType(receiver)) return;
  const given = strip(node.arguments[1]), callback = strip(node.arguments[0]);
  // (A value that nothing evaluated in between changes: `this`, or a constant.)
  const constant = ts.isIdentifier(given) && checker.getSymbolAtLocation(given)?.declarations?.every(declaration =>
    ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);
  if (given.kind !== K.ThisKeyword && !constant) return;
  const rest = { start: node.arguments[0].end, end: node.arguments[1].end, text: '' };
  if (ts.isArrowFunction(callback)) return void list.push(rest);
  if (ts.isPropertyAccessExpression(callback) && callback.expression.getText() === given.getText()) {
    const method = checker.getSymbolAtLocation(callback.name)?.valueDeclaration;
    const signatures = checker.getSignaturesOfType(checker.getTypeAtLocation(callback), ts.SignatureKind.Call);
    if (!method || !ts.isMethodDeclaration(method) || signatures.length !== 1) return;
    const spread = signatures[0].parameters.some(parameter => parameter.valueDeclaration?.dotDotDotToken);
    const names = ['__tsr_item', '__tsr_index', '__tsr_list'].slice(0, spread ? 3 : signatures[0].parameters.length).join(', ');
    list.push({ start: callback.end, end: callback.end, text: `(${names})` },
      { start: callback.getStart(), end: callback.getStart(), text: `(${names}) => ` }, rest);
    return;
  }
  if (!ts.isFunctionExpression(callback) || callback.asteriskToken || callback.modifiers?.length || callback.name) return;
  // Every `this` of its own (not of a function or class within it), and no `arguments`.
  const reads = [];
  let other = false;
  (function visit(at) {
    if (ts.isIdentifier(at) && (at.text === 'arguments' || at.text === given.text && given.kind !== K.ThisKeyword
        && checker.getSymbolAtLocation(at) !== checker.getSymbolAtLocation(given))) other = true;
    if (at.kind === K.ThisKeyword) reads.push(at);
    if (ts.isClassLike(at) || ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at) || ts.isMethodDeclaration(at) || ts.isAccessor(at)) return;
    ts.forEachChild(at, visit);
  })(callback.body);
  if (other) return;
  const [self, next] = callback.parameters;
  if (self?.name.getText() === 'this') {
    list.push({ start: self.getFullStart(), end: next ? next.getStart() : self.end, text: '' });
  }
  const open = callback.getChildren().find(child => child.kind === K.OpenParenToken);
  list.push({ start: callback.getStart(), end: open.getStart(), text: '' },
    { start: callback.body.getStart(), end: callback.body.getStart(), text: '=> ' },
    ...given.kind === K.ThisKeyword ? [] : reads.map(at => ({ start: at.getStart(), end: at.end, text: given.text })), rest);
}
