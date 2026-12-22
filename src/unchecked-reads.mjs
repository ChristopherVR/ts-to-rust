// A non-null assertion inside a `try` block with a `catch` clause: `xs[i]!` of an element
// JavaScript would read as `undefined` must not panic where the clause could have run. It is
// compiled where the read is proved to find a value, or where `undefined` gives what compiled
// code computes (NaN in arithmetic, the text "undefined" in a template or `String`).
import ts from 'typescript';
import { createBounds } from './array-bounds.mjs';

const K = ts.SyntaxKind;
// Operators that convert both operands with ToNumber: `undefined` is NaN there. (`+` only with a
// number on the other side, and the strict equalities only against a value that cannot be
// `undefined`.)
const ARITHMETIC = new Set([K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.AsteriskAsteriskToken,
  K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken, K.AmpersandToken, K.BarToken,
  K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken]);
const COMPOUND = new Set([K.PlusEqualsToken, K.MinusEqualsToken, K.AsteriskEqualsToken, K.SlashEqualsToken,
  K.PercentEqualsToken, K.AsteriskAsteriskEqualsToken]);
const EQUALITY = new Set([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken]);

export function createUncheckedReads({ checker, isLibrary, sourceFiles, holey }) {
  const bounds = createBounds({ checker, isLibrary, sourceFiles });
  const numberLike = node => {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).every(part => part.flags & ts.TypeFlags.NumberLike);
  };
  const stringLike = node => {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).every(part => part.flags & ts.TypeFlags.StringLike);
  };
  // The node a use stands as, past parentheses.
  const site = node => {
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    return node;
  };
  const bare = node => {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  };

  // Whether the value `node` asserts is converted with ToNumber where it is used.
  function numeric(node) {
    const use = site(node);
    const parent = use.parent;
    if (ts.isPrefixUnaryExpression(parent)) return [K.MinusToken, K.PlusToken, K.TildeToken].includes(parent.operator);
    if (ts.isCallExpression(parent) && parent.arguments.includes(use) && ts.isPropertyAccessExpression(parent.expression)
        && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'Math') return true;
    if (!ts.isBinaryExpression(parent)) return false;
    const kind = parent.operatorToken.kind;
    const other = parent.left === use ? parent.right : parent.left;
    if (ARITHMETIC.has(kind)) return true;
    if (kind === K.PlusToken) return numberLike(other);
    if (EQUALITY.has(kind)) return numberLike(other) && !ts.isNonNullExpression(bare(other));
    return COMPOUND.has(kind) && parent.right === use && numberLike(parent.left);
  }

  // Whether the value `node` asserts is converted to text where it is used.
  function textual(node) {
    const use = site(node);
    const parent = use.parent;
    if (ts.isTemplateSpan(parent)) return true;
    if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'String'
        && parent.arguments[0] === use) return true;
    return ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.PlusToken
      && stringLike(parent.left === use ? parent.right : parent.left);
  }

  // `m.get(k)` or `m.has(k)` of a name and a name or literal key.
  function mapCall(node, method) {
    const call = bare(node);
    if (!ts.isCallExpression(call) || call.arguments.length !== 1 || !ts.isPropertyAccessExpression(call.expression)
        || call.expression.name.text !== method || !ts.isIdentifier(call.expression.expression)) return undefined;
    const map = call.expression.expression;
    const key = bare(call.arguments[0]);
    if (!ts.isIdentifier(key) && !ts.isStringLiteral(key) && !ts.isNumericLiteral(key)) return undefined;
    return { map: checker.getSymbolAtLocation(map), key: ts.isIdentifier(key) ? checker.getSymbolAtLocation(key) : key.text };
  }

  // Whether every part of the type of `node` is a primitive, whose conversions run no code.
  const primitive = node => {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).every(part => part.flags
      & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
        | ts.TypeFlags.Undefined | ts.TypeFlags.Null));
  };

  // Whether running `region` leaves the entry `has` found: nothing in it may run other code of
  // the program (a call, a getter, a conversion of an object, an iteration), which could delete
  // it, or assigns the map or the key.
  function keeps(region, has) {
    let kept = true;
    (function scan(node) {
      if (!kept) return;
      if (ts.isCallExpression(node)) {
        const callee = bare(node.expression);
        const ofMap = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
          && checker.getSymbolAtLocation(callee.expression) === has.map && ['get', 'has', 'set'].includes(callee.name.text);
        const converts = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
          && (callee.expression.text === 'Math' || callee.expression.text === 'console')
          || ts.isIdentifier(callee) && ['String', 'Number', 'Boolean'].includes(callee.text);
        if (!ofMap && !(converts && node.arguments.every(primitive))) kept = false;
      } else if (ts.isNewExpression(node) || ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isForOfStatement(node)
          || ts.isForInStatement(node) || ts.isSpreadElement(node) || ts.isSpreadAssignment(node) || ts.isDeleteExpression(node)
          || ts.isArrayBindingPattern(node) || ts.isTaggedTemplateExpression(node)) kept = false;
      else if (ts.isTemplateSpan(node) && !primitive(node.expression)) kept = false;
      else if (ts.isPropertyAccessExpression(node)
          && checker.getSymbolAtLocation(node)?.flags & ts.SymbolFlags.Accessor) kept = false;
      else if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) && ts.isIdentifier(bare(node.left))) {
        const written = checker.getSymbolAtLocation(bare(node.left));
        if (written === has.map || written === has.key) kept = false;
      } else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && ts.isIdentifier(node.operand)
          && [K.PlusPlusToken, K.MinusMinusToken].includes(node.operator) && checker.getSymbolAtLocation(node.operand) === has.key) {
        kept = false;
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken
          && !(primitive(node.left) && primitive(node.right))) kept = false;
      ts.forEachChild(node, scan);
    })(region);
    return kept;
  }

  const leaves = statement => ts.isReturnStatement(statement) || ts.isThrowStatement(statement)
    || ts.isContinueStatement(statement) || ts.isBreakStatement(statement)
    || ts.isBlock(statement) && statement.statements.length > 0 && leaves(statement.statements.at(-1));

  // `m.get(k)!` where an `m.has(k)` test made sure of the entry: inside `if (m.has(k))`, or
  // after `if (!m.has(k))` leaving the block.
  function guardedGet(node) {
    const get = mapCall(node, 'get');
    if (!get) return false;
    const call = bare(node);
    const type = checker.getTypeAtLocation(call.expression.expression);
    const value = type.symbol?.name === 'Map' || type.symbol?.name === 'ReadonlyMap'
      ? checker.getTypeArguments(type)[1] : undefined;
    if (!value || (value.isUnion() ? value.types : [value]).some(part => part.flags
        & (ts.TypeFlags.Undefined | ts.TypeFlags.Unknown | ts.TypeFlags.Any))) return false;
    const same = has => has && has.map === get.map && has.key === get.key;
    const tests = test => {
      const inner = bare(test);
      return ts.isBinaryExpression(inner) && inner.operatorToken.kind === K.AmpersandAmpersandToken
        ? tests(inner.left) || tests(inner.right) : same(mapCall(inner, 'has'));
    };
    const absent = test => {
      const inner = bare(test);
      return ts.isPrefixUnaryExpression(inner) && inner.operator === K.ExclamationToken && same(mapCall(inner.operand, 'has'));
    };
    for (let child = node; child.parent && !ts.isFunctionLike(child); child = child.parent) {
      const parent = child.parent;
      if (ts.isIfStatement(parent) && parent.thenStatement === child && tests(parent.expression)
          && keeps(parent.expression, get) && keeps(child, get)) return true;
      if (ts.isConditionalExpression(parent) && parent.whenTrue === child && tests(parent.condition)
          && keeps(parent.condition, get) && keeps(child, get)) return true;
      if (!ts.isBlock(parent)) continue;
      const at = parent.statements.indexOf(child);
      for (let index = at - 1; index >= 0; index--) {
        const statement = parent.statements[index];
        if (ts.isIfStatement(statement) && !statement.elseStatement && absent(statement.expression) && leaves(statement.thenStatement)) {
          if (parent.statements.slice(index + 1, at + 1).every(between => keeps(between, get))) return true;
        }
      }
    }
    return false;
  }

  // Whether the read `node` finds a value: a map entry a test found, or an element of an array
  // with no holes whose elements cannot be `undefined` themselves, at an index proved in bounds.
  function proven(node) {
    if (guardedGet(node)) return true;
    const read = bare(node);
    if (!ts.isElementAccessExpression(read) || read.questionDotToken) return false;
    const array = checker.getNonNullableType(checker.getTypeAtLocation(read.expression));
    const element = checker.isArrayType(array) || checker.isTupleType(array) ? array.getNumberIndexType()
      : array.flags & ts.TypeFlags.StringLike ? checker.getStringType() : array.getNumberIndexType();
    if (!element || (element.isUnion() ? element.types : [element]).some(part => part.flags
        & (ts.TypeFlags.Undefined | ts.TypeFlags.Unknown | ts.TypeFlags.Any))) return false;
    return !holey(read.expression) && bounds.reads(read);
  }

  return { numeric, textual, proven };
}
