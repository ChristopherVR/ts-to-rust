// Assignments written another way before the program is lowered (see src/everyday-forms.mjs):
//
//   x = y = 3;                              y = 3; x = 3;
//   const t = a[0] = b[2] = f();            const t = f(); b[2] = t; a[0] = t;
//   Object.assign(d, a, b);                 for (const [k, v] of Object.entries(a)) d[k] = v; ..., of dictionaries
//   (groups[k] ||= []).push(v);             groups[k] ||= []; groups[k]!.push(v);
//   ok<T>(v: T): Result<T, never>           ok<T>(v: T): { ok: true; value: T }, the members an object can have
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

// `(groups[k] ||= []).push(v)` as a statement: the entry is given its value first, then used.
export function filledEntries(node, list, { checker }) {
  const call = ts.isExpressionStatement(node) && strip(node.expression);
  if (!call || !ts.isCallExpression(call) || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression)
      || call.expression.questionDotToken) return;
  const given = strip(call.expression.expression);
  if (!ts.isBinaryExpression(given) || ![K.BarBarEqualsToken, K.QuestionQuestionEqualsToken].includes(given.operatorToken.kind)) return;
  const target = targetOf(given.left, checker);
  const value = strip(given.right);
  const fresh = ts.isArrayLiteralExpression(value) && !value.elements.length
    || ts.isObjectLiteralExpression(value) && !value.properties.length
    || ts.isNewExpression(value) && ts.isIdentifier(value.expression) && ['Map', 'Set'].includes(value.expression.text) && !value.arguments?.length;
  if (!target || ts.isIdentifier(target.node) || !fresh) return;
  const place = target.node.getText();
  const text = `${place} ${given.operatorToken.getText()} ${given.right.getText()}; ${place}!.${call.expression.name.text}`
    + `${node.getSourceFile().text.slice(call.expression.end, call.end)};`;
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
