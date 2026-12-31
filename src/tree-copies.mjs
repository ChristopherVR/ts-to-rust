// Calls of a function that copies plain data with everything in it:
//
//   function clonePlain<T>(value: T): T {
//     if (typeof value !== 'object' || value === null) return value;
//     if (Array.isArray(value)) return value.map(item => clonePlain(item)) as T;
//     const copy: Record<string, unknown> = {};
//     for (const key of Object.keys(value)) copy[key] = clonePlain((value as Record<string, unknown>)[key]);
//     return copy as T;
//   }
//
// It works on data of every type, so compiled as written it would make each value a dynamic one.
// Where a call passes data whose type says it is plain, it is `structuredClone` of that value, but
// that an object reached twice is copied twice (`TREE`; `clone_call` in native/src/emitter/clones.rs).
// The function is known by its statements, not by its name. One without a way out for objects that
// are not plain (`if (Object.getPrototypeOf(value) !== Object.prototype) return structuredClone(value)`)
// makes `{}` of a Date, so what it is passed may not have any.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
// Written between `structuredClone` and its arguments.
export const TREE = '/*tsr:tree*/';

export function rewriteTreeCopies(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const known = new Map();
  const edits = new Map();
  for (const file of projectModules(program, checker, program.getSourceFile(entry.fileName))) {
    const list = [];
    (function visit(node) {
      ts.forEachChild(node, visit);
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.questionDotToken || node.arguments.length !== 1
          || ts.isSpreadElement(node.arguments[0])) return;
      let symbol = checker.getSymbolAtLocation(node.expression);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      if (!symbol) return;
      if (!known.has(symbol)) known.set(symbol, copiesTrees(symbol, checker));
      const found = known.get(symbol);
      if (!found || !plain(checker.getTypeAtLocation(node.arguments[0]), checker, found, at => program.isSourceFileDefaultLibrary(at))
          || checker.resolveName('structuredClone', node, ts.SymbolFlags.Value, false)?.declarations?.some(at => !at.getSourceFile().isDeclarationFile)) return;
      list.push({ start: node.expression.getStart(file), end: node.expression.end, text: `structuredClone${TREE}` });
      if (node.typeArguments) list.push({ start: node.typeArguments.pos - 1, end: file.text.indexOf('>', node.typeArguments.end) + 1, text: '' });
    })(file);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

// Whether a type says that its values are plain data all through: primitives, arrays and objects
// without methods. `takes.others`: or a Date, or a Map or a Set of such data; `takes.any`: or a
// value of any kind.
function plain(type, checker, takes, library, seen = new Set()) {
  if (seen.has(type)) return true;
  seen.add(type);
  if (type.flags & (F.StringLike | F.NumberLike | F.BooleanLike | F.BigIntLike | F.Null | F.Undefined | F.Void)) return true;
  const inner = part => plain(part, checker, takes, library, seen);
  // `number & { readonly [brand]: 'twips' }` is a number.
  if (type.isIntersection() && type.types.some(part => part.flags & (F.StringLike | F.NumberLike | F.BooleanLike | F.BigIntLike))) return true;
  if (type.isUnionOrIntersection()) return type.types.every(inner);
  if (type.flags & F.Unknown) return takes.any;
  if (!(type.flags & F.Object) || type.getCallSignatures().length || type.getConstructSignatures().length) return false;
  if (checker.isArrayType(type) || checker.isTupleType(type)) return checker.getTypeArguments(type).every(inner);
  const symbol = type.getSymbol();
  if (symbol?.flags & ts.SymbolFlags.Class) return false;
  const builtin = symbol?.declarations?.some(at => library(at.getSourceFile()));
  if (builtin && !(symbol.flags & ts.SymbolFlags.TypeLiteral)) {
    return takes.others && (symbol.name === 'Date' || ['Map', 'ReadonlyMap', 'Set', 'ReadonlySet'].includes(symbol.name) && checker.getTypeArguments(type).every(inner));
  }
  return checker.getPropertiesOfType(type).every(property => !(property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor))
      && !property.escapedName.toString().startsWith('__@') && inner(checker.getTypeOfSymbol(property)))
    && checker.getIndexInfosOfType(type).every(info => !(info.keyType.flags & F.ESSymbolLike) && inner(info.type));
}

const bare = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
    || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};
const statementsOf = node => ts.isBlock(node) ? [...node.statements] : [node];

// `{ others, any }` where the function `symbol` copies plain data with all in it and does nothing else;
// `others`: whether it leaves objects that are not plain to `structuredClone`; `any`: whether it
// copies every other value as `tree_clone` in native/src/dyn_value.rs does.
function copiesTrees(symbol, checker) {
  const declaration = symbol.declarations?.length === 1 && symbol.declarations[0];
  const fn = !declaration ? undefined : ts.isFunctionDeclaration(declaration) ? declaration
    : ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const && declaration.initializer
      && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)) ? declaration.initializer : undefined;
  if (!fn?.body || !ts.isBlock(fn.body) || fn.asteriskToken || fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)
      || fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name) || fn.parameters[0].initializer || fn.parameters[0].dotDotDotToken) return undefined;
  const symbolAt = node => node && ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
  const value = symbolAt(fn.parameters[0].name);
  const isValue = node => symbolAt(bare(node)) === value;
  const is = (node, text) => bare(node).getText().replace(/\s/gu, '') === text;
  // `Array.isArray(value)`, `Object.keys(value)`
  const called = (node, name) => { node = bare(node); return ts.isCallExpression(node) && is(node.expression, name) && node.arguments.length === 1 && isValue(node.arguments[0]); };
  // `clonePlain(item)`
  const copied = (node, isItem) => {
    node = bare(node);
    return ts.isCallExpression(node) && symbolAt(node.expression) === symbol && node.arguments.length === 1 && isItem(bare(node.arguments[0]));
  };
  const compares = (node, operator, one, other) => {
    node = bare(node);
    return ts.isBinaryExpression(node) && node.operatorToken.kind === operator && (one(bare(node.left)) && other(bare(node.right)) || other(bare(node.left)) && one(bare(node.right)));
  };
  const isNull = node => node.kind === K.NullKeyword;
  const kind = node => ts.isTypeOfExpression(node) && isValue(node.expression);
  const either = (node, operator, one, other) => {
    node = bare(node);
    return ts.isBinaryExpression(node) && node.operatorToken.kind === operator && (one(node.left) && other(node.right) || other(node.left) && one(node.right));
  };
  // `const name = ...`, of one name
  const constant = statement => {
    const [found, more] = statement && ts.isVariableStatement(statement) ? statement.declarationList.declarations : [];
    return found && !more && statement.declarationList.flags & ts.NodeFlags.Const && ts.isIdentifier(found.name) && found.initializer ? found : undefined;
  };
  const returned = statement => statement && ts.isReturnStatement(statement) && statement.expression ? bare(statement.expression) : undefined;
  const only = node => { const list = statementsOf(node); return list.length === 1 ? returned(list[0]) : undefined; };
  // `value[key]`
  const itemOf = isKey => node => ts.isElementAccessExpression(node) && !node.questionDotToken && isValue(node.expression) && isKey(bare(node.argumentExpression));
  // `copy[key] = clonePlain(value[key])`
  const writes = (statement, copy, isKey, isItem) => {
    if (!statement || !ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) return false;
    const { left, operatorToken, right } = statement.expression;
    return operatorToken.kind === K.EqualsToken && ts.isElementAccessExpression(left) && symbolAt(bare(left.expression)) === copy
      && isKey(bare(left.argumentExpression)) && copied(right, isItem);
  };

  const statements = [...fn.body.statements];
  // `if (typeof value !== 'object' || value === null) return value;`
  const first = statements.shift();
  if (!first || !ts.isIfStatement(first) || first.elseStatement || !(node => node && isValue(node))(only(first.thenStatement))
      || !either(first.expression, K.BarBarToken, node => compares(node, K.ExclamationEqualsEqualsToken, kind, side => ts.isStringLiteral(side) && side.text === 'object'),
        node => compares(node, K.EqualsEqualsEqualsToken, isValue, isNull))) return undefined;
  // `if (Array.isArray(value)) { ... }`
  const array = statements.shift();
  if (!array || !ts.isIfStatement(array) || array.elseStatement || !called(array.expression, 'Array.isArray') || !copiesArray(statementsOf(array.thenStatement))) return undefined;
  // `const prototype = Object.getPrototypeOf(value); if (prototype !== Object.prototype && prototype !== null) return structuredClone(value);`
  let others = false, prototype;
  // (`map` keeps the gaps of an array, which an `unknown` value may have.)
  const fills = statementsOf(array.thenStatement).length > 1;
  const proto = constant(statements[0]);
  if (proto && called(proto.initializer, 'Object.getPrototypeOf')) {
    prototype = symbolAt(proto.name);
    statements.shift();
  }
  const isPrototype = node => prototype && symbolAt(bare(node)) === prototype || called(node, 'Object.getPrototypeOf');
  const objects = node => compares(node, K.ExclamationEqualsEqualsToken, isPrototype, side => is(side, 'Object.prototype'));
  if (statements[0] && ts.isIfStatement(statements[0])) {
    const way = statements.shift();
    if (way.elseStatement || !called(only(way.thenStatement) ?? way, 'structuredClone')) return undefined;
    if (!objects(way.expression) && !either(way.expression, K.AmpersandAmpersandToken, objects, node => compares(node, K.ExclamationEqualsEqualsToken, isPrototype, isNull))) return undefined;
    others = true;
  }
  return copiesObject(statements) ? { others, any: others && fills } : undefined;

  function copiesArray(list) {
    // `return value.map(clonePlain)`, `return value.map(item => clonePlain(item))`
    const mapped = list.length === 1 && returned(list[0]);
    if (mapped) {
      if (!ts.isCallExpression(mapped) || !ts.isPropertyAccessExpression(mapped.expression) || mapped.expression.name.text !== 'map'
          || !isValue(mapped.expression.expression) || mapped.arguments.length !== 1) return false;
      const callback = bare(mapped.arguments[0]);
      return ts.isArrowFunction(callback) && !callback.modifiers && callback.parameters.length === 1 && !ts.isBlock(callback.body)
        && copied(callback.body, node => symbolAt(node) === symbolAt(callback.parameters[0].name)) || symbolAt(callback) === symbol;
    }
    const made = constant(list[0]), copy = made && symbolAt(made.name);
    if (list.length !== 3 || !copy || symbolAt(returned(list[2])) !== copy) return false;
    const initial = bare(made.initializer), loop = list[1];
    const empty = ts.isArrayLiteralExpression(initial) && !initial.elements.length
      || ts.isNewExpression(initial) && is(initial.expression, 'Array') && (!initial.arguments?.length || initial.arguments.length === 1 && lengthOf(initial.arguments[0]));
    if (!empty) return false;
    if (ts.isForOfStatement(loop)) {
      // `for (const item of value) copy.push(clonePlain(item))`
      if (loop.awaitModifier || !isValue(loop.expression) || !ts.isArrayLiteralExpression(initial) || !ts.isVariableDeclarationList(loop.initializer)) return false;
      const item = symbolAt(loop.initializer.declarations[0].name), [push, more] = statementsOf(loop.statement);
      return Boolean(item) && !more && ts.isExpressionStatement(push) && ts.isCallExpression(push.expression) && ts.isPropertyAccessExpression(push.expression.expression)
        && push.expression.expression.name.text === 'push' && symbolAt(push.expression.expression.expression) === copy && push.expression.arguments.length === 1
        && copied(push.expression.arguments[0], node => symbolAt(node) === item);
    }
    // `for (let i = 0; i < value.length; i++) copy[i] = clonePlain(value[i])`
    if (!ts.isForStatement(loop) || !loop.initializer || !ts.isVariableDeclarationList(loop.initializer) || loop.initializer.declarations.length !== 1
        || !loop.condition || !loop.incrementor) return false;
    const [counter] = loop.initializer.declarations, index = symbolAt(counter.name), isIndex = node => symbolAt(node) === index;
    const condition = bare(loop.condition), step = bare(loop.incrementor), body = statementsOf(loop.statement);
    return Boolean(index) && counter.initializer && is(counter.initializer, '0') && ts.isBinaryExpression(condition) && condition.operatorToken.kind === K.LessThanToken
      && isIndex(bare(condition.left)) && lengthOf(condition.right) && (ts.isPostfixUnaryExpression(step) || ts.isPrefixUnaryExpression(step))
      && step.operator === K.PlusPlusToken && isIndex(step.operand) && body.length === 1 && writes(body[0], copy, isIndex, itemOf(isIndex));
  }
  function lengthOf(node) {
    node = bare(node);
    return ts.isPropertyAccessExpression(node) && node.name.text === 'length' && isValue(node.expression);
  }
  function copiesObject(list) {
    const made = constant(list[0]), copy = made && symbolAt(made.name);
    if (list.length !== 3 || !copy || symbolAt(returned(list[2])) !== copy) return false;
    const fresh = node => ts.isObjectLiteralExpression(bare(node)) && !bare(node).properties.length;
    const initial = bare(made.initializer), loop = list[1];
    // (`prototype === null ? Object.create(null) : {}`: no difference to plain data.)
    if (!fresh(initial) && !(ts.isConditionalExpression(initial) && compares(initial.condition, K.EqualsEqualsEqualsToken, isPrototype, isNull)
        && is(initial.whenTrue, 'Object.create(null)') && fresh(initial.whenFalse))) return false;
    if (!ts.isForOfStatement(loop) || loop.awaitModifier || !ts.isVariableDeclarationList(loop.initializer)) return false;
    const { name } = loop.initializer.declarations[0], body = statementsOf(loop.statement);
    if (body.length !== 1) return false;
    if (ts.isIdentifier(name)) {
      const key = symbolAt(name), isKey = node => symbolAt(node) === key;
      return called(loop.expression, 'Object.keys') && writes(body[0], copy, isKey, itemOf(isKey));
    }
    if (!called(loop.expression, 'Object.entries') || !ts.isArrayBindingPattern(name) || name.elements.length !== 2
        || name.elements.some(element => !ts.isBindingElement(element) || element.initializer || element.dotDotDotToken)) return false;
    const [key, item] = name.elements.map(element => symbolAt(element.name));
    return Boolean(key && item) && writes(body[0], copy, node => symbolAt(node) === key, node => symbolAt(node) === item);
  }
}
