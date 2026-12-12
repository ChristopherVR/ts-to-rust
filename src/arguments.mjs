import ts from 'typescript';

export function argumentReader(checker) {
  // A fixed position in the implicit arguments object has the same value
  // as its parameter, even for a missing argument, until either is written.
  const positionalReads = new WeakMap();
  function argumentParameter(node) {
    if (!ts.isElementAccessExpression(node) || !ts.isIdentifier(node.expression)
        || node.expression.text !== 'arguments' || checker.getSymbolAtLocation(node.expression)?.valueDeclaration
        || !ts.isNumericLiteral(node.argumentExpression)) return;
    const fn = ts.findAncestor(node, n => ts.isFunctionLike(n) && !ts.isArrowFunction(n));
    const parameter = fn?.parameters[Number(node.argumentExpression.text)];
    if (!parameter || fn.parameters.some(p => p.initializer || p.dotDotDotToken || !ts.isIdentifier(p.name) || p.name.text === 'this')) return;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    if (symbol?.declarations?.length !== 1 || checker.resolveName(parameter.name.text, node, ts.SymbolFlags.Value, false) !== symbol) return;
    if (!positionalReads.has(parameter)) {
      function unsafe(child) {
        if (ts.isIdentifier(child) && child.text === parameter.name.text && ts.isAssignmentTarget(child)
            && checker.getSymbolAtLocation(child) === symbol) return true;
        if (ts.isIdentifier(child) && child.text === 'arguments' && !checker.getSymbolAtLocation(child)?.valueDeclaration) {
          const access = child.parent;
          if (access.expression !== child || !(ts.isElementAccessExpression(access)
              || ts.isPropertyAccessExpression(access) && access.name.text === 'length')) return true;
          let target = access;
          while (ts.isParenthesizedExpression(target.parent) || ts.isAsExpression(target.parent)
              || ts.isNonNullExpression(target.parent) || ts.isTypeAssertionExpression(target.parent)) target = target.parent;
          if (ts.isAssignmentTarget(target) || ts.isDeleteExpression(target.parent)
              || ts.isCallExpression(target.parent) && target.parent.expression === target
              || ts.isTaggedTemplateExpression(target.parent) && target.parent.tag === target) return true;
        }
        return ts.forEachChild(child, unsafe);
      }
      positionalReads.set(parameter, !unsafe(fn.body));
    }
    if (positionalReads.get(parameter)) return parameter;
  }
  return argumentParameter;
}
