// A logical assignment used as a value (`(groups[k] ??= []).push(x)`) runs as a statement of its
// own, and its target is read again for the value. This says where the second read gives the
// value of the assignment.
import ts from 'typescript';

const K = ts.SyntaxKind;
const isFunctionLike = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node)
  || ts.isSetAccessorDeclaration(node);
const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};

// Whether reading `target` after `target ??= right` gives the value of the assignment: `right`
// does not change what the target's path goes through (`memo` and `k` of `memo[k]`), and the
// place keeps values as they are (an element of a typed array converts them). `held(key)`: the key is read only once.
export function readsBack(context, target, right, held = () => false) {
  const { checker } = context;
  while (ts.isNonNullExpression(target) || ts.isParenthesizedExpression(target)) target = target.expression;
  if (ts.isIdentifier(target) || quiet(context, right)) return !convertsElements(target, checker);
  return !convertsElements(target, checker) && fixed(target.expression)
    && (!ts.isElementAccessExpression(target) || held(target.argumentExpression) || fixed(target.argumentExpression));
  function fixed(node) {
    while (ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
    if (node.kind === K.ThisKeyword || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return true;
    const names = assignedNames(context.files, checker);
    if (ts.isIdentifier(node)) return !names.symbols.has(checker.getSymbolAtLocation(node));
    return ts.isPropertyAccessExpression(node) && !names.any && !names.fields.has(node.name.text) && fixed(node.expression);
  }
}
function convertsElements(node, checker) {
  if (!ts.isElementAccessExpression(node)) return false;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
  return (type.isUnion() ? type.types : [type]).some(part => /^(?:Uint|Int|Float|BigInt|BigUint)\d+(?:Clamped)?Array$|^Buffer$/u.test(part.symbol?.name ?? ''));
}
// Whether evaluating `node` runs no code of the program and assigns nothing.
function quiet({ checker, isLibrary }, node) {
  let ok = true;
  (function visit(child) {
    if (!ok || isFunctionLike(child)) return;
    const collection = ts.isNewExpression(child) && ts.isIdentifier(child.expression)
      && ['Array', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date'].includes(child.expression.text)
      && checker.getSymbolAtLocation(child.expression)?.declarations?.every(d => isLibrary(d.getSourceFile()));
    if (ts.isNewExpression(child) && !collection || ts.isCallExpression(child) || ts.isTaggedTemplateExpression(child)
        || ts.isClassExpression(child) || ts.isAwaitExpression(child) || ts.isYieldExpression(child) || ts.isDeleteExpression(child)
        || ts.isSpreadElement(child) || ts.isTemplateExpression(child)
        || ts.isPropertyAccessExpression(child) && checker.getSymbolAtLocation(child.name)?.flags & ts.SymbolFlags.Accessor
        || ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind)
        || (ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child))
          && (child.operator === K.PlusPlusToken || child.operator === K.MinusMinusToken)) ok = false;
    else ts.forEachChild(child, visit);
  })(node);
  return ok;
}
// What the program assigns after it is made: the names (as symbols), the fields (by name, other
// than `this.name = ...` in a constructor), and whether `Object.assign` may assign any field.
const assigned = new WeakMap();
function assignedNames(files, checker) {
  if (assigned.has(files)) return assigned.get(files);
  const symbols = new Set();
  const fields = new Set();
  let any = false;
  const inConstructor = node => {
    let at = node.parent;
    while (at && !isFunctionLike(at)) at = at.parent;
    return Boolean(at) && ts.isConstructorDeclaration(at);
  };
  const assign = (target, node) => {
    target = strip(target);
    while (ts.isNonNullExpression(target)) target = strip(target.expression);
    if (ts.isArrayLiteralExpression(target)) for (const item of target.elements) assign(ts.isSpreadElement(item) ? item.expression : item, node);
    else if (ts.isObjectLiteralExpression(target)) {
      for (const item of target.properties) {
        if (ts.isShorthandPropertyAssignment(item)) symbols.add(checker.getShorthandAssignmentValueSymbol(item));
        else assign(ts.isPropertyAssignment(item) ? item.initializer : item.expression, node);
      }
    } else if (ts.isBinaryExpression(target)) assign(target.left, node); // (a default)
    else if (ts.isIdentifier(target)) symbols.add(checker.getSymbolAtLocation(target));
    else if (ts.isPropertyAccessExpression(target)) {
      if (target.expression.kind !== K.ThisKeyword || !inConstructor(node)) fields.add(target.name.text);
    } else if (ts.isElementAccessExpression(target)) {
      const type = checker.getTypeAtLocation(target.argumentExpression);
      if (type.isStringLiteral()) fields.add(type.value);
      else if (!(type.flags & ts.TypeFlags.NumberLike) && !checker.getIndexInfoOfType(checker.getTypeAtLocation(target.expression), ts.IndexKind.String)) any = true;
    }
  };
  for (const file of files) {
    (function scan(node) {
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) assign(node.left, node);
      else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) assign(node.operand, node);
      else if (ts.isDeleteExpression(node)) assign(node.expression, node);
      else if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) assign(node.initializer, node);
      else if (ts.isVariableDeclaration(node) && !node.initializer && ts.isIdentifier(node.name)) symbols.add(checker.getSymbolAtLocation(node.name));
      else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['assign', 'defineProperty', 'defineProperties', 'set'].includes(node.expression.name.text)
        && ts.isIdentifier(node.expression.expression) && ['Object', 'Reflect'].includes(node.expression.expression.text)) any = true;
      ts.forEachChild(node, scan);
    })(file);
  }
  const result = { symbols, fields, any };
  assigned.set(files, result);
  return result;
}
