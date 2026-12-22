// Statements and reads Error subclass constructors use whose value the compiler knows:
// `Object.setPrototypeOf(this, new.target.prototype)` (or `C.prototype`), which changes nothing
// where it leaves the object with its class's prototype; `Error.captureStackTrace(this, ...)`,
// which only rewrites a stack that compiled programs cannot read (src/error-stack.mjs); and
// `this.constructor.name` or `new.target.name`, the name of the class being constructed.
import ts from 'typescript';

const K = ts.SyntaxKind;

function bare(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  return node;
}

const isNewTarget = node => ts.isMetaProperty(node) && node.keywordToken === K.NewKeyword && node.name.text === 'target';

// The function whose `this` and `new.target` a node in a constructor reads: arrows share it.
function thisOwner(node) {
  return ts.findAncestor(node.parent, parent => ts.isFunctionLike(parent) && !ts.isArrowFunction(parent));
}

const inConstructor = node => {
  const owner = thisOwner(node);
  return Boolean(owner) && ts.isConstructorDeclaration(owner);
};

function globalCall(statement, object, method) {
  if (!ts.isExpressionStatement(statement)) return undefined;
  const call = bare(statement.expression);
  if (!ts.isCallExpression(call)) return undefined;
  const callee = bare(call.expression);
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === object
    && callee.name.text === method ? call : undefined;
}

// `Object.setPrototypeOf(this, X.prototype)` as a statement of a constructor: `'new.target'`, or
// the expression naming the class X.
export function prototypeReset(statement) {
  const call = globalCall(statement, 'Object', 'setPrototypeOf');
  if (!call || call.arguments.length !== 2 || bare(call.arguments[0]).kind !== K.ThisKeyword || !inConstructor(statement)) {
    return undefined;
  }
  const prototype = bare(call.arguments[1]);
  if (!ts.isPropertyAccessExpression(prototype) || prototype.name.text !== 'prototype') return undefined;
  const owner = bare(prototype.expression);
  if (isNewTarget(owner)) return 'new.target';
  return ts.isIdentifier(owner) ? owner : undefined;
}

// `Error.captureStackTrace(this, ...)` (or `?.`) as a statement of a constructor.
export function stackCapture(statement) {
  const call = globalCall(statement, 'Error', 'captureStackTrace');
  return Boolean(call) && call.arguments.length >= 1 && bare(call.arguments[0]).kind === K.ThisKeyword && inConstructor(statement);
}

// `this.constructor.name` or `new.target.name` in a constructor.
export function constructedName(node) {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'name' || node.questionDotToken) return false;
  const base = bare(node.expression);
  const named = isNewTarget(base) || ts.isPropertyAccessExpression(base) && base.name.text === 'constructor'
    && !base.questionDotToken && bare(base.expression).kind === K.ThisKeyword;
  return named && inConstructor(node);
}

// Whether `access`, a use of `this`, only reads the constructed class's name.
export function namesConstructor(access) {
  let parent = access.parent;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return ts.isPropertyAccessExpression(access) && access.name.text === 'constructor' && ts.isPropertyAccessExpression(parent)
    && constructedName(parent);
}
