// Assignments written another way before the program is lowered (see src/everyday-forms.mjs):
//
//   x = y = 3;                              y = 3; x = 3;
//   const t = a[0] = b[2] = f();            const t = f(); b[2] = t; a[0] = t;
//   Object.assign(d, a, b);                 for (const [k, v] of Object.entries(a)) d[k] = v; ..., of dictionaries
//   (groups[k] ||= []).push(v);             groups[k] ||= []; groups[k]!.push(v);
//   (out[s] ??= {})[k] = v;                 out[s] ??= {}; out[s]![k] = v;
//   a.key < b.key  (string | number)        typeof a.key === 'string' && typeof b.key === 'string'
//                                             ? a.key < b.key : Number(a.key) < Number(b.key)
//   ok<T>(v: T): Result<T, never>           ok<T>(v: T): { ok: true; value: T }, the members an object can have
//   hooks[n] ?? (hooks[n] = [])            hooks[n] ??= []
//   const list = hooks[n] ??= [];          hooks[n] ??= []; const list = hooks[n]!;
//   seen.set(k, list = []);                 list = []; seen.set(k, list);
//   { [Level.High]: 'h' }                   { 'HIGH': 'h' }, of an enum's member or another constant
import ts from 'typescript';

const K = ts.SyntaxKind;
const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
const statementPlace = node => ts.isBlock(node.parent) || ts.isSourceFile(node.parent) || ts.isCaseOrDefaultClause(node.parent)
  || ts.isModuleBlock(node.parent);
const isLiteral = node => ts.isNumericLiteral(node) || ts.isStringLiteralLike(node) || [K.TrueKeyword, K.FalseKeyword].includes(node.kind)
  || ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && ts.isNumericLiteral(node.operand);
const symbolOf = (node, checker) => checker.getSymbolAtLocation(node);

// Whether a name is a `const`, or `this`.
function fixedName(node, checker) {
  if (node.kind === K.ThisKeyword) return true;
  const declaration = ts.isIdentifier(node) && symbolOf(node, checker)?.valueDeclaration;
  return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);
}

// Whether evaluating `node` runs no code of the program: names, literals and arithmetic on them.
function runsNothing(node) {
  node = strip(node);
  if (ts.isIdentifier(node) || isLiteral(node)) return true;
  if (ts.isPrefixUnaryExpression(node)) return ![K.PlusPlusToken, K.MinusMinusToken].includes(node.operator) && runsNothing(node.operand);
  return ts.isBinaryExpression(node) && !ts.isAssignmentOperator(node.operatorToken.kind) && runsNothing(node.left) && runsNothing(node.right);
}

// What an assignment's target reads before the value: `{ names, fixed }`, or undefined for a
// target that may run code. `fixed` when nothing the value runs can change what it names.
function targetOf(node, checker) {
  node = strip(node);
  if (ts.isIdentifier(node)) return { node, names: [], fixed: true };
  const names = [];
  let depth = 0, fixed = true;
  // (A getter or a setter is the program's own code.)
  const plain = access => !(symbolOf(access.name, checker)?.flags & ts.SymbolFlags.Accessor);
  const reads = at => {
    at = strip(at);
    if (ts.isIdentifier(at) || at.kind === K.ThisKeyword) {
      if (ts.isIdentifier(at)) names.push(symbolOf(at, checker));
      fixed &&= fixedName(at, checker);
      return true;
    }
    depth++;
    return ts.isPropertyAccessExpression(at) && !at.questionDotToken && plain(at) && reads(at.expression);
  };
  if (ts.isPropertyAccessExpression(node)) {
    if (!plain(node) || !reads(node.expression)) return undefined;
  } else if (ts.isElementAccessExpression(node)) {
    const index = strip(node.argumentExpression);
    if (!reads(node.expression)) return undefined;
    if (ts.isIdentifier(index)) {
      names.push(symbolOf(index, checker));
      fixed &&= fixedName(index, checker);
    } else if (!isLiteral(index)) return undefined;
  } else return undefined;
  return { node, names, fixed: fixed && !depth };
}

// `a = b = v`, whose value is a number, a string or a boolean: one assignment each, the last
// target first.
export function chainedAssignments(node, list, { checker }) {
  let first, declaration;
  if (ts.isExpressionStatement(node)) first = strip(node.expression);
  else if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1 && !node.modifiers?.length && statementPlace(node)
      && !(ts.getCombinedNodeFlags(node.declarationList) & ts.NodeFlags.Using)) {
    [declaration] = node.declarationList.declarations;
    if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return;
    first = strip(declaration.initializer);
  } else return;
  const targets = [];
  let value = first;
  for (; ts.isBinaryExpression(value) && value.operatorToken.kind === K.EqualsToken; value = strip(value.right)) {
    const target = targetOf(value.left, checker);
    if (!target) return;
    targets.push(target);
  }
  if (targets.length + (declaration ? 1 : 0) < 2) return;
  if (!(checker.getTypeAtLocation(value).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike))) return;
  if (!runsNothing(value) && !targets.every(target => target.fixed)) return;
  const assigned = new Set(targets.filter(target => ts.isIdentifier(target.node)).map(target => symbolOf(target.node, checker)));
  if (targets.some(target => target.names.some(name => !name || assigned.has(name)))) return;
  const lines = [];
  let text = value.getText();
  if (declaration) {
    lines.push(`${node.declarationList.getFirstToken().getText()} ${declaration.name.text}${declaration.type ? `: ${declaration.type.getText()}` : ''} = ${text};`);
    if (!isLiteral(value)) text = declaration.name.text;
  } else if (!isLiteral(value)) {
    lines.push(`const __tsr_assigned${node.getStart()} = ${text};`);
    text = `__tsr_assigned${node.getStart()}`;
  }
  for (const target of targets.reverse()) lines.push(`${target.node.getText()} = ${text};`);
  const plain = statementPlace(node);
  list.push({ start: node.getStart(), end: node.end, text: plain ? lines.join(' ') : `{ ${lines.join(' ')} }` });
}

// `Object.assign(d, a, b);` of dictionaries: the entries of each, in order.
export function dictionarySources(node, list, { checker, isLibrary }) {
  const call = ts.isExpressionStatement(node) && strip(node.expression);
  if (!call || !ts.isCallExpression(call) || call.arguments.length < 2 || call.arguments.some(ts.isSpreadElement)
      || call.expression.getText() !== 'Object.assign') return;
  const declarations = symbolOf(call.expression.name, checker)?.declarations;
  if (!declarations?.length || !declarations.every(declaration => isLibrary(declaration.getSourceFile()))) return;
  const isDictionary = type => Boolean(checker.getIndexInfoOfType(type, ts.IndexKind.String)) && !checker.getPropertiesOfType(type).length
    && !(type.flags & ts.TypeFlags.Any) && !type.symbol?.declarations?.some(ts.isClassLike);
  const args = call.arguments.map(strip);
  const declared = args.map(argument => checker.getTypeAtLocation(argument));
  if (!isDictionary(declared[0]) || !args.every(argument => ts.isIdentifier(argument) || argument.kind === K.ThisKeyword
    || ts.isPropertyAccessExpression(argument) && targetOf(argument, checker))) return;
  if (!declared.slice(1).every(type => isDictionary(checker.getNonNullableType(type)))) return;
  const [target, ...sources] = args.map(argument => argument.getText());
  const at = node.getStart();
  const lines = sources.map((source, index) => {
    const [key, value] = [`__tsr_key${at}_${index}`, `__tsr_value${at}_${index}`];
    const missing = checker.getNonNullableType(declared[index + 1]) !== declared[index + 1];
    return `for (const [${key}, ${value}] of Object.entries(${missing ? `${source} ?? {}` : source})) ${target}[${key}] = ${value};`;
  });
  list.push({ start: at, end: node.end, text: lines.length === 1 || statementPlace(node) ? lines.join(' ') : `{ ${lines.join(' ')} }` });
}

// `[]`, `{}`, `new Map()` and `new Set()`.
function isEmptyCollection(node) {
  const value = strip(node);
  return ts.isArrayLiteralExpression(value) && !value.elements.length
    || ts.isObjectLiteralExpression(value) && !value.properties.length
    || ts.isNewExpression(value) && ts.isIdentifier(value.expression) && ['Map', 'Set'].includes(value.expression.text) && !value.arguments?.length;
}

// `(groups[k] ||= []).push(v)` as a statement: the entry is given its value first, then used.
export function filledEntries(node, list, { checker }) {
  const call = ts.isExpressionStatement(node) && strip(node.expression);
  if (!call || !ts.isCallExpression(call) || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression)
      || call.expression.questionDotToken) return;
  const given = strip(call.expression.expression);
  if (!ts.isBinaryExpression(given) || ![K.BarBarEqualsToken, K.QuestionQuestionEqualsToken].includes(given.operatorToken.kind)) return;
  const target = targetOf(given.left, checker);
  if (!target || ts.isIdentifier(target.node) || !isEmptyCollection(given.right)) return;
  const place = target.node.getText();
  const text = `${place} ${given.operatorToken.getText()} ${given.right.getText()}; ${place}!.${call.expression.name.text}`
    + `${node.getSourceFile().text.slice(call.expression.end, call.end)};`;
  list.push({ start: node.getStart(), end: node.end, text: statementPlace(node) ? text : `{ ${text} }` });
}

// `(out[section] ??= {})[key] = value;`: the same, where neither the key nor the value runs code (they are read after the entry is there).
export function filledMembers(node, list, { checker }) {
  const set = ts.isExpressionStatement(node) && strip(node.expression);
  if (!set || !ts.isBinaryExpression(set) || set.operatorToken.kind !== K.EqualsToken || !ts.isElementAccessExpression(strip(set.left))) return;
  const entry = strip(set.left), given = strip(entry.expression);
  if (entry.questionDotToken || !ts.isBinaryExpression(given) || ![K.BarBarEqualsToken, K.QuestionQuestionEqualsToken].includes(given.operatorToken.kind)) return;
  const target = targetOf(given.left, checker);
  if (!target || ts.isIdentifier(target.node) || !isEmptyCollection(given.right)) return;
  const place = target.node.getText();
  // (JavaScript takes the entry once, before the key and the value are read: they must leave it there.)
  let root = target.node;
  while (!ts.isIdentifier(root) && root.expression) root = root.expression;
  const holder = root.text;
  const names = at => ts.isIdentifier(at) && at.text === holder || ts.isFunctionLike(at) || at.kind === K.ThisKeyword || Boolean(ts.forEachChild(at, child => names(child) || undefined));
  const calls = at => ts.isNewExpression(at) || ts.isAwaitExpression(at) || ts.isYieldExpression(at)
    || ts.isCallExpression(at) && !(ts.isPropertyAccessExpression(at.expression) && checker.getTypeAtLocation(at.expression.expression).flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike))
      && !(ts.isPropertyAccessExpression(at.expression) && checker.isArrayType(checker.getTypeAtLocation(at.expression.expression)) && ['slice', 'join'].includes(at.expression.name.text))
    || Boolean(ts.forEachChild(at, child => calls(child) || undefined));
  if ([entry.argumentExpression, set.right].some(at => names(at) || calls(at))) return;
  const text = `${place} ${given.operatorToken.getText()} ${given.right.getText()}; ${place}![${entry.argumentExpression.getText()}] = ${set.right.getText()};`;
  list.push({ start: node.getStart(), end: node.end, text: statementPlace(node) ? text : `{ ${text} }` });
}

// `{ [Level.High]: 'h' }`: the key an enum's member or a constant names, written out.
export function constantKeys(node, list, { checker }) {
  if (!ts.isComputedPropertyName(node) || !ts.isObjectLiteralExpression(node.parent.parent)) return;
  const name = strip(node.expression);
  const member = ts.isPropertyAccessExpression(name) && ts.isIdentifier(name.expression)
    && symbolOf(name, checker)?.flags & ts.SymbolFlags.EnumMember;
  if (!member) return;
  const type = checker.getTypeAtLocation(name);
  if (type.isStringLiteral() && type.value !== '__proto__') list.push({ start: node.getStart(), end: node.end, text: JSON.stringify(type.value) });
  else if (type.isNumberLiteral() && type.value >= 0) list.push({ start: node.getStart(), end: node.end, text: String(type.value) });
}

// `Result<T, never>`: the members of the union that an object can have (none has a property of
// type `never`).
export function possibleMembers(node, list, { checker }) {
  if (!ts.isTypeReferenceNode(node) || !node.typeArguments?.some(argument => argument.kind === K.NeverKeyword)) return;
  const type = checker.getTypeFromTypeNode(node);
  if (!type.isUnion() || !type.types.every(part => part.flags & ts.TypeFlags.Object)) return;
  const possible = type.types.filter(part => !checker.getPropertiesOfType(part).some(property =>
    !(property.flags & ts.SymbolFlags.Optional) && checker.getTypeOfSymbol(property).flags & ts.TypeFlags.Never));
  if (!possible.length || possible.length === type.types.length) return;
  const text = possible.map(part => checker.typeToString(part, node, ts.TypeFormatFlags.NoTruncation)).join(' | ');
  if (text.includes('import(')) return;
  list.push({ start: node.getStart(), end: node.end, text: possible.length > 1 && !ts.isTypeAliasDeclaration(node.parent) ? `(${text})` : text });
}

// `x < y` of values that are each a string or a number: two strings compare as text, and anything
// else as numbers.
export function mixedOrder(node, list, { checker }) {
  if (!ts.isBinaryExpression(node) || ![K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken]
    .includes(node.operatorToken.kind)) return;
  const sides = [strip(node.left), strip(node.right)];
  const plain = side => ts.isIdentifier(side) || side.kind === K.ThisKeyword || ts.isPropertyAccessExpression(side) && !side.questionDotToken
    && !(symbolOf(side, checker)?.flags & ts.SymbolFlags.Accessor) && plain(strip(side.expression));
  const kinds = sides.map(side => {
    const type = checker.getTypeAtLocation(side);
    const parts = type.isUnion() ? type.types : [type];
    return { text: parts.some(part => part.flags & ts.TypeFlags.StringLike), number: parts.some(part => part.flags & ts.TypeFlags.NumberLike),
      only: parts.every(part => part.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike)) };
  });
  if (!sides.every(plain) || !kinds.every(kind => kind.only) || !kinds.some(kind => kind.text && kind.number) || !kinds.every(kind => kind.text)) return;
  const [left, right] = sides.map(side => side.getText());
  const operator = node.operatorToken.getText();
  const texts = [left, right].filter((_, index) => kinds[index].number).map(side => `typeof ${side} === 'string'`).join(' && ');
  list.push({ start: node.getStart(), end: node.end,
    text: `(${texts} ? ${left} ${operator} ${right} : Number(${left}) ${operator} Number(${right}))` });
}

// `hooks[n] ?? (hooks[n] = [])` is `hooks[n] ??= []`, and so with `||`.
export function givenWhereMissing(node, list, { checker }) {
  if (!ts.isBinaryExpression(node) || ![K.QuestionQuestionToken, K.BarBarToken].includes(node.operatorToken.kind)) return;
  const given = strip(node.right);
  if (!ts.isBinaryExpression(given) || given.operatorToken.kind !== K.EqualsToken) return;
  const target = targetOf(given.left, checker);
  if (!target || target.node.getText() !== strip(node.left).getText()) return;
  list.push({ start: node.getStart(), end: node.end, text: `(${target.node.getText()} ${node.operatorToken.getText()}= ${given.right.getText()})` });
}

// `const list = hooks[n] ??= [];`: the entry is given its value first, then named.
export function namedEntries(node, list, { checker }) {
  if (!ts.isVariableStatement(node) || node.modifiers?.length || node.declarationList.declarations.length !== 1 || !statementPlace(node)
      || !(node.declarationList.flags & ts.NodeFlags.BlockScoped) || ts.getCombinedNodeFlags(node.declarationList) & ts.NodeFlags.Using) return;
  const { initializer } = node.declarationList.declarations[0];
  const given = initializer && strip(initializer);
  if (!given || !ts.isBinaryExpression(given) || ![K.BarBarEqualsToken, K.QuestionQuestionEqualsToken].includes(given.operatorToken.kind)
      || !isEmptyCollection(given.right)) return;
  const target = targetOf(given.left, checker);
  if (!target || !ts.isElementAccessExpression(target.node)) return;
  const place = target.node.getText();
  list.push({ start: node.getStart(), end: node.getStart(), text: `${place} ${given.operatorToken.getText()} ${given.right.getText()}; ` });
  list.push({ start: initializer.getStart(), end: initializer.end, text: `${place}!` });
}

// `seen.set(k, list = []);`: the variable is given the new list first, where nothing before it reads it.
export function assignedArguments(node, list, { checker }) {
  const call = ts.isExpressionStatement(node) && strip(node.expression);
  if (!call || !ts.isCallExpression(call) || call.questionDotToken || !call.arguments.length) return;
  const last = strip(call.arguments.at(-1));
  if (!ts.isBinaryExpression(last) || last.operatorToken.kind !== K.EqualsToken || !ts.isIdentifier(strip(last.left)) || !isEmptyCollection(last.right)) return;
  const name = strip(last.left), symbol = symbolOf(name, checker);
  const before = [call.expression, ...call.arguments.slice(0, -1)].map(at => strip(at));
  const reads = at => ts.isIdentifier(at) && symbolOf(at, checker) === symbol || Boolean(ts.forEachChild(at, child => reads(child) || undefined));
  const callee = before[0];
  if (!(ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && targetOf(callee.expression, checker))
      || !before.slice(1).every(at => runsNothing(at) || targetOf(at, checker)) || before.some(reads)) return;
  const text = `${name.text} = ${last.right.getText()}; ${node.getSourceFile().text.slice(call.getStart(), call.arguments.at(-1).getStart())}${name.text}`
    + `${node.getSourceFile().text.slice(call.arguments.at(-1).end, call.end)};`;
  list.push({ start: node.getStart(), end: node.end, text: statementPlace(node) ? text : `{ ${text} }` });
}
