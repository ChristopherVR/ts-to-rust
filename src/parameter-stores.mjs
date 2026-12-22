// A borrowed collection parameter that a function stores (`this.items = items`), returns inside a
// value or captures in a closure that outlives the call: the stored value is a copy, and every
// caller passes a value nothing else holds. The copy is exact only when the function does not
// also use the parameter where a later change of the stored value could be seen: by storing it
// again, keeping it under another name, or reading it after code that may have changed it.
import ts from 'typescript';

const K = ts.SyntaxKind;
// Methods that read an array, Map, Set or typed array, returning something else.
const READS = new Set(['slice', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at', 'every', 'some', 'find', 'findIndex',
  'findLast', 'findLastIndex', 'reduce', 'reduceRight', 'forEach', 'map', 'filter', 'flatMap', 'flat', 'concat', 'toString',
  'get', 'has', 'keys', 'values', 'entries', 'toSorted', 'toReversed', 'toSpliced', 'with']);

// The symbol a parameter's uses in the body name (a parameter property declares two).
export function parameterSymbol(checker, parameter) {
  return ts.isParameterPropertyDeclaration(parameter, parameter.parent)
    ? checker.getSymbolsOfParameterPropertyDeclaration(parameter, parameter.name.text).find(symbol => !(symbol.flags & ts.SymbolFlags.Property))
    : checker.getSymbolAtLocation(parameter.name);
}

function outer(node) {
  while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent) || ts.isAsExpression(node.parent)
      || ts.isSatisfiesExpression(node.parent)) node = node.parent;
  return node;
}

// Whether `use` only reads the collection, giving it no other name.
function reads(use) {
  const node = outer(use);
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    const access = outer(parent);
    if (ts.isCallExpression(access.parent) && access.parent.expression === access) return READS.has(parent.name.text);
    return ['length', 'size', 'byteLength', 'byteOffset'].includes(parent.name.text);
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return true;
  if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.expression === node) return true;
  if (ts.isSpreadElement(parent) || ts.isTypeOfExpression(parent)) return true;
  if (ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken) return true;
  if (ts.isIfStatement(parent) || ts.isConditionalExpression(parent) && parent.condition === node) return true;
  if (ts.isBinaryExpression(parent)) {
    const other = outer(parent.left === node ? parent.right : parent.left);
    return [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken]
      .includes(parent.operatorToken.kind) && (other.kind === K.NullKeyword || ts.isIdentifier(other) && other.text === 'undefined');
  }
  return false;
}

/** Whether `store` (a node of the body of `parameter`'s function, or the name of a parameter
 * property) is the only use of the parameter that could see, or make, a change. */
export function storesOnce(checker, store, parameter) {
  const fn = parameter.parent;
  const symbol = parameterSymbol(checker, parameter);
  for (let node = store.parent; node && node !== fn; node = node.parent) {
    if (ts.isIterationStatement(node, false) || ts.isFunctionLike(node)) return false;
  }
  const names = node => (ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
    ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)) === symbol;
  let once = true;
  let last;
  (function scan(node) {
    if (!once || node === store || node === parameter.name) return;
    if (ts.isIdentifier(node) && names(node)) {
      let owner = node.parent;
      while (!ts.isFunctionLike(owner)) owner = owner.parent;
      if (owner !== fn || !reads(node)) once = false;
      else if (node.pos > store.pos) last = node;
    }
    ts.forEachChild(node, scan);
  })(fn);
  if (!once || !last) return once;
  // Reads after the store: nothing in between may change the stored value.
  (function scan(node) {
    if (!once || node.pos >= last.end || node.end <= store.end) return;
    const inside = node.pos >= store.pos;
    if (inside && (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node))) {
      const callee = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : undefined;
      const own = callee && ts.isIdentifier(outerless(callee)) && names(outerless(callee));
      if (!own || node.arguments.some(argument => !ts.isLiteralExpression(argument) && !ts.isIdentifier(argument))) once = false;
    }
    if (inside && (ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isDeleteExpression(node))) once = false;
    const target = ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment
      ? node.left : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) ? node.operand : undefined;
    if (target && target.end > store.end && !ts.isIdentifier(target)) {
      const property = ts.isPropertyAccessExpression(target) && checker.getSymbolAtLocation(target.name);
      if (!property || property.flags & ts.SymbolFlags.Accessor
          || target.name.text === 'length' && checker.isArrayType(checker.getTypeAtLocation(target.expression))) once = false;
    }
    ts.forEachChild(node, scan);
  })(fn);
  return once;
}

function outerless(node) {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  return node;
}
