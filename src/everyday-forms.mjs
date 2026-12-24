// Expressions written another way before the program is lowered, each with a form that does the same
// in JavaScript and that the lowering takes:
//
//   for (const x of set ?? []) ...        for (const x of set ?? new Set<string>()) ...
//   const [a, ...rest] = iterable;        const [a, ...rest] = [...iterable];
//   Promise.race(running.values())        Promise.race([...running.values()])
//   Array.from({ length: n }, worker)     Array.from({ length: n }, () => worker())
//   function* g(n: number) { n = f(n); }  function* g(p: number) { let n: typeof p = p; n = f(n); }
//   for (const { a } of map.values()) f(a);  for (const v of map.values()) { const { a } = v; f(a); }
//   constructor(now = Date.now) {}        constructor(now = () => Date.now()) {}
//   const [a, b] = this.f as [T, T];      const a = this.f[0]!, b = this.f[1]!;
//   interface P { a: X; [k: string]: unknown }  interface P { a: X }, where nothing uses the rest
//
// The program written must check as TypeScript; a form that does not is left as it was.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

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

const FORMS = [emptyDefaults, iterableTargets, promiseLists, namedMakers, generatorParameters, loopPatterns, clockValues, openShapes, tupleViews];

export function rewriteEverydayForms(program, entry, host, errorsOf, forms = FORMS) {
  let current;
  for (const form of forms) {
    const base = current ?? program;
    const checker = base.getTypeChecker();
    // Whether the program has code that runs with an error it caught.
    const catches = () => base.getSourceFiles().some(file => !file.isDeclarationFile
      && /\bcatch\b|\ballSettled\b|\.then\s*\(|\bPromise\.any\b|\buncaughtException\b|\bunhandledRejection\b/u.test(file.text));
    const context = { checker, catches, isLibrary: file => base.isSourceFileDefaultLibrary(file) };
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
      return errorsOf(next).length ? undefined : next;
    };
    if (!places.length) continue;
    // Where one place does not check, the others may.
    current = written(places) ?? (places.length > 1 && places.length <= 16
      ? (kept => kept.length ? written(kept) : undefined)(places.filter(place => written([place]))) : undefined) ?? current;
  }
  return current;
}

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

// An object type with members of its own and an index signature for any others: where the program
// still checks without the signature, nothing reads, writes or gives it another property.
function openShapes(node, list) {
  if (!ts.isInterfaceDeclaration(node) && !ts.isTypeLiteralNode(node)) return;
  const [index, ...others] = node.members.filter(ts.isIndexSignatureDeclaration);
  if (!index || others.length || node.members.length < 2 || index.parameters[0]?.type?.kind !== K.StringKeyword) return;
  list.push({ start: index.getStart(), end: index.end, text: '' });
}

// An array taken apart as the tuple TypeScript is told it is.
function tupleViews(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || !ts.isArrayBindingPattern(node.name) || node.type || !node.initializer) return;
  const cast = bare(node.initializer);
  if (!ts.isAsExpression(cast) || !ts.isTupleTypeNode(cast.type)) return;
  const source = bare(cast.expression);
  let root = source;
  while (ts.isPropertyAccessExpression(root) && !root.questionDotToken) root = root.expression;
  if (!ts.isIdentifier(root) && root.kind !== K.ThisKeyword || !checker.isArrayType(checker.getTypeAtLocation(source))) return;
  const parts = [];
  for (const [index, element] of node.name.elements.entries()) {
    if (ts.isOmittedExpression(element)) continue;
    if (!ts.isIdentifier(element.name) || element.initializer || element.dotDotDotToken) return;
    parts.push(`${element.name.text} = ${source.getText()}[${index}]!`);
  }
  if (parts.length) list.push({ start: node.getStart(), end: node.end, text: parts.join(', ') });
}
