// A record passed to an `unknown` parameter becomes a dynamic object, which is a copy of it.
// JavaScript shares the object, so the copy is exact when nothing can tell them apart: the
// record cannot change (a record whose fields change is refused elsewhere), and the function only
// reads what it is given. It may inspect it (`typeof`, `in`, property reads, loops over it),
// serialize or print it and hand it to other such functions, but never keep it, return it,
// compare it by identity or change it.
import ts from 'typescript';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const PRIMITIVE = F.StringLike | F.NumberLike | F.BooleanLike | F.BigIntLike | F.ESSymbolLike | F.Undefined | F.Null | F.Void | F.Never;
// Methods of a dynamic string, number or array that hand back no object of the value.
const PRIMITIVE_METHODS = new Set(['toString', 'hasOwnProperty', 'join', 'includes', 'indexOf', 'lastIndexOf', 'toUpperCase',
  'toLowerCase', 'trim', 'startsWith', 'endsWith', 'toFixed', 'charCodeAt', 'codePointAt', 'split', 'localeCompare']);
// Array methods whose inline callback gets the elements.
const CALLBACKS = new Set(['forEach', 'some', 'every', 'map', 'filter', 'find', 'findIndex']);
// Of those, the ones whose result holds no element of the array.
const PLAIN_RESULT = new Set(['forEach', 'some', 'every', 'findIndex']);
const COMPARISONS = [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken];

export function createReadOnlyUnknown({ checker, builtin }) {
  const known = new Map();

  const primitive = type => (type.isUnion() ? type.types : [type]).every(part => part.flags & PRIMITIVE);
  const wraps = node => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
    || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node);

  // The declared `unknown` parameter that `call` gives its argument `argument` to.
  function parameterOf(call, argument) {
    const index = call.arguments.indexOf(argument);
    const declaration = index >= 0 && checker.getResolvedSignature(call)?.declaration;
    const parameter = declaration && declaration.body && !declaration.getSourceFile().isDeclarationFile
      && declaration.parameters[index];
    return parameter && !parameter.dotDotDotToken && ts.isIdentifier(parameter.name)
      && checker.getTypeAtLocation(parameter).flags & F.Unknown ? parameter : undefined;
  }

  function readOnlyParameter(parameter) {
    let result = known.get(parameter);
    if (result !== undefined) return result;
    // A cycle of such functions passes the value on without keeping it.
    known.set(parameter, true);
    result = readOnlyName(parameter.name, parameter.parent);
    known.set(parameter, result);
    return result;
  }

  // Whether every use of the variable declared at `name`, within `scope`, only reads it.
  function readOnlyName(name, scope) {
    if (!ts.isIdentifier(name)) return readOnlyPattern(name, scope);
    const symbol = checker.getSymbolAtLocation(name);
    let all = true;
    (function scan(node) {
      if (!all) return;
      if (ts.isIdentifier(node) && node !== name) {
        if (ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node) {
          if (checker.getShorthandAssignmentValueSymbol(node.parent) === symbol) all = readOnlyUse(node.parent.parent, scope);
        } else if (checker.getSymbolAtLocation(node) === symbol) all = readOnlyUse(node, scope);
      }
      ts.forEachChild(node, scan);
    })(scope);
    return all;
  }

  function readOnlyPattern(pattern, scope) {
    return pattern.elements.every(element => ts.isOmittedExpression(element)
      || !element.initializer && readOnlyName(element.name, scope));
  }

  // Whether the use of `node`, whose value is the object or a part of it, only reads it.
  function readOnlyUse(node, scope) {
    const parent = node.parent;
    if (wraps(parent)) return readOnlyUse(parent, scope);
    if (ts.isTypeOfExpression(parent) || ts.isTemplateSpan(parent) || ts.isExpressionStatement(parent)
        || ts.isTypeQueryNode(parent)) return true;
    if (ts.isPrefixUnaryExpression(parent)) return parent.operator === K.ExclamationToken;
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return true;
    if (ts.isForStatement(parent)) return parent.condition === node;
    if (ts.isConditionalExpression(parent)) return parent.condition === node || readOnlyUse(parent, scope);
    if (ts.isForInStatement(parent)) return parent.expression === node;
    if (ts.isForOfStatement(parent)) {
      return parent.expression === node && !parent.awaitModifier && ts.isVariableDeclarationList(parent.initializer)
        && readOnlyName(parent.initializer.declarations[0].name, parent);
    }
    if (ts.isVariableDeclaration(parent)) {
      return parent.initializer === node && Boolean(parent.parent.flags & ts.NodeFlags.Const)
        && readOnlyName(parent.name, scope);
    }
    if (ts.isBinaryExpression(parent)) {
      const operator = parent.operatorToken.kind;
      const other = parent.left === node ? parent.right : parent.left;
      if (COMPARISONS.includes(operator)) return primitive(checker.getTypeAtLocation(other));
      if (operator === K.InKeyword || operator === K.InstanceOfKeyword || operator === K.PlusToken) return true;
      if (operator === K.AmpersandAmpersandToken || operator === K.BarBarToken || operator === K.QuestionQuestionToken) {
        return readOnlyUse(parent, scope);
      }
      if (operator === K.CommaToken) return parent.left === node || readOnlyUse(parent, scope);
      return false;
    }
    if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
      // A key: converted to a property name.
      if (parent.expression !== node) return true;
      if (ts.isAssignmentTarget(parent) || ts.isDeleteExpression(parent.parent)) return false;
      const call = parent.parent;
      if (ts.isCallExpression(call) && call.expression === parent) return readOnlyMethod(call, parent, scope);
      return primitive(checker.getTypeAtLocation(parent)) || readOnlyUse(parent, scope);
    }
    // Held in a new object or array, which must itself only be read.
    if (ts.isPropertyAssignment(parent)) return parent.initializer === node && readOnlyUse(parent.parent, scope);
    if (ts.isArrayLiteralExpression(parent)) return readOnlyUse(parent, scope);
    if (ts.isCallExpression(parent)) return readOnlyArgument(parent, node, scope);
    return false;
  }

  function readOnlyMethod(call, access, scope) {
    const method = ts.isPropertyAccessExpression(access) ? access.name.text : undefined;
    if (method === undefined) return false;
    if (PRIMITIVE_METHODS.has(method)) return true;
    const callback = call.arguments[0];
    if (!CALLBACKS.has(method) || call.arguments.length !== 1 || !ts.isArrowFunction(callback)) return false;
    const [element] = callback.parameters;
    if (element && !readOnlyName(element.name, callback)) return false;
    if (PLAIN_RESULT.has(method)) return true;
    // What the callback returns (`map`), or the elements themselves, stay in the result.
    const signature = checker.getSignatureFromDeclaration(callback);
    if (method === 'map' && signature && primitive(checker.getReturnTypeOfSignature(signature))) return true;
    return readOnlyUse(call, scope);
  }

  function readOnlyArgument(call, node, scope) {
    const callee = call.expression;
    const index = call.arguments.indexOf(node);
    if (index < 0) return false;
    if (ts.isIdentifier(callee) && builtin(callee)) {
      return ['String', 'Number', 'Boolean', 'isNaN', 'isFinite', 'parseInt', 'parseFloat'].includes(callee.text);
    }
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && builtin(callee.expression)) {
      const owner = callee.expression.text;
      const method = callee.name.text;
      if (owner === 'console') return true;
      if (owner === 'JSON' && method === 'stringify') {
        const replacer = call.arguments[1];
        return index === 0 && (!replacer || replacer.kind === K.NullKeyword
          || ts.isIdentifier(replacer) && replacer.text === 'undefined' || ts.isArrayLiteralExpression(replacer));
      }
      if (owner === 'Array' && method === 'isArray') return true;
      if (owner === 'Object') {
        if (method === 'keys' || method === 'hasOwn') return true;
        // The values are parts of the object.
        return (method === 'values' || method === 'entries') && readOnlyUse(call, scope);
      }
      return false;
    }
    const parameter = parameterOf(call, node);
    return Boolean(parameter) && readOnlyParameter(parameter);
  }

  const staticKnown = new Map();
  // Whether the function only serializes, prints or tests what it is given, which its static
  // type supports as a dynamic value would: it can then take the record itself (with any Date,
  // Map or Set it holds) instead of a dynamic copy.
  function staticParameter(parameter) {
    let result = staticKnown.get(parameter);
    if (result !== undefined) return result;
    staticKnown.set(parameter, true);
    const symbol = checker.getSymbolAtLocation(parameter.name);
    result = Boolean(symbol);
    (function scan(node) {
      if (!result) return;
      if (ts.isIdentifier(node) && node !== parameter.name && checker.getSymbolAtLocation(node) === symbol) result = staticUse(node);
      else if (ts.isShorthandPropertyAssignment(node) && checker.getShorthandAssignmentValueSymbol(node) === symbol) result = false;
      ts.forEachChild(node, scan);
    })(parameter.parent);
    staticKnown.set(parameter, result);
    return result;
  }

  function staticUse(node) {
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const parent = node.parent;
    if (ts.isTypeOfExpression(parent)) return true;
    if (!ts.isCallExpression(parent)) return false;
    const callee = parent.expression;
    const index = parent.arguments.indexOf(node);
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && builtin(callee.expression)) {
      if (callee.expression.text === 'console') return index >= 0;
      return callee.expression.text === 'JSON' && callee.name.text === 'stringify' && index === 0
        && (!parent.arguments[1] || parent.arguments[1].kind === K.NullKeyword
          || ts.isIdentifier(parent.arguments[1]) && parent.arguments[1].text === 'undefined');
    }
    // (Handed on, the callee is compiled for the checked type, `unknown`: the dynamic copy.)
    return false;
  }

  // Whether `node` is (held in a literal that is) an argument a function of the program only
  // reads.
  function readOnlyArgumentOf(node) {
    while (wraps(node.parent) || ts.isArrayLiteralExpression(node.parent) || ts.isObjectLiteralExpression(node.parent)
        || ts.isPropertyAssignment(node.parent) && node.parent.initializer === node
        || ts.isShorthandPropertyAssignment(node.parent)) node = node.parent;
    const call = node.parent;
    if (!ts.isCallExpression(call)) return false;
    const parameter = parameterOf(call, node);
    return Boolean(parameter) && readOnlyParameter(parameter);
  }

  return { readOnlyArgumentOf, staticParameter };
}
