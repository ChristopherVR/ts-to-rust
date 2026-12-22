// `e.errors` of an AggregateError whose elements TypeScript leaves as `any`: the elements of a
// caught one (`e.errors` of an `any` binding, or `any[]` after `instanceof AggregateError`) are
// given the type `Error` where the program leaves it out, so that callbacks and reads of them
// compile. That type is a claim the lowering checks: it refuses the program when the errors
// listed may be other values.
import ts from 'typescript';

const CALLBACKS = new Set(['map', 'forEach', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every',
  'flatMap']);

export function hasErrorsRead(text) {
  return /\.\s*errors\b/u.test(text);
}

export function annotateAggregateErrors({ checker, files, edits }) {
  let changed = false;
  for (const file of files) {
    (function visit(node) {
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'errors' && !node.questionDotToken && annotate(node, file)) {
        changed = true;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return changed;

  function annotate(node, file) {
    const receiver = checker.getTypeAtLocation(node.expression);
    const caughtAny = receiver.flags & ts.TypeFlags.Any && reasonBinding(node.expression);
    if (!caughtAny && receiver.symbol?.name !== 'AggregateError') return false;
    // Only `any` elements: a declared element type is the program's own claim.
    const element = checker.getIndexTypeOfType(checker.getTypeAtLocation(node), ts.IndexKind.Number);
    if (element && !(element.flags & ts.TypeFlags.Any)) return false;
    let changed = false;
    const list = edits.get(file);
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node && CALLBACKS.has(parent.name.text)
        && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) {
      const callback = parent.parent.arguments[0];
      const parameter = callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && callback.parameters[0];
      if (parameter && !parameter.type && ts.isIdentifier(parameter.name)) {
        // `x => ...` needs parentheses around an annotated parameter.
        const bare = ts.isArrowFunction(callback) && !callback.getChildren(file).some(child => child.kind === ts.SyntaxKind.OpenParenToken);
        list.push({ start: parameter.getStart(file), end: parameter.end,
          text: bare ? `(${parameter.name.text}: Error)` : `${parameter.name.text}: Error` });
        changed = true;
      }
    }
    // The errors themselves are typed (`as Error[]`), unless an assertion already types them.
    if (ts.isIdentifier(node.expression) && !element?.symbol && !ts.isAsExpression(parent)
        && (ts.isPropertyAccessExpression(parent) && parent.expression === node
          || ts.isForOfStatement(parent) && parent.expression === node
          || readElement(node))) {
      list.push({ start: node.getStart(file), end: node.getStart(file), text: '(', order: -1 });
      list.push({ start: node.end, end: node.end, text: ' as Error[])' });
      // An element whose member is read: where there is none, JavaScript throws there too.
      if (readElement(node)) list.push({ start: parent.end, end: parent.end, text: '!' });
      changed = true;
    }
    return changed;
  }

  // Whether `node` is indexed and a member of the element is read (`e.errors[0].message`).
  function readElement(node) {
    let child = node.parent;
    if (!ts.isElementAccessExpression(child) || child.expression !== node || child.questionDotToken) return false;
    while (ts.isParenthesizedExpression(child.parent) || ts.isAsExpression(child.parent)) child = child.parent;
    return ts.isPropertyAccessExpression(child.parent) && child.parent.expression === child && !child.parent.questionDotToken;
  }

  // Whether `node` names a catch binding or a rejection handler's parameter.
  function reasonBinding(node) {
    if (!ts.isIdentifier(node)) return false;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!declaration) return false;
    if (ts.isVariableDeclaration(declaration)) return ts.isCatchClause(declaration.parent);
    if (!ts.isParameter(declaration)) return false;
    const handler = declaration.parent;
    const call = handler.parent;
    return Boolean(call) && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
      && (call.expression.name.text === 'catch' && call.arguments[0] === handler
        || call.expression.name.text === 'then' && call.arguments[1] === handler);
  }
}
