// Class fields initialized with an arrow function that uses `this` (`handle = () => this.name`).
// JavaScript creates the object before its field initializers run; compiled code holds the
// fields in locals until the object is allocated. Making an arrow function has no effects and
// nothing can call it before the field holds it, so such a field is assigned just after the
// allocation instead.
import ts from 'typescript';

const K = ts.SyntaxKind;

// The arrow function a field initializer is, when it uses `this`.
export function thisArrow(initializer) {
  let node = initializer;
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  if (!ts.isArrowFunction(node)) return undefined;
  let uses = false;
  (function scan(child) {
    if (child.kind === K.ThisKeyword) uses = true;
    // Other functions and classes have a `this` of their own.
    else if (!(ts.isFunctionLike(child) && !ts.isArrowFunction(child)) && !ts.isClassLike(child)) ts.forEachChild(child, scan);
  })(node);
  return uses ? node : undefined;
}

// Whether `node` reads or writes `this.<name>` for one of `names`.
export function mentionsThisField(node, names) {
  let found = false;
  (function scan(child) {
    if (found) return;
    if (ts.isPropertyAccessExpression(child) && child.expression.kind === K.ThisKeyword && names.has(child.name.text)) found = true;
    else if (ts.isElementAccessExpression(child) && child.expression.kind === K.ThisKeyword
        && ts.isStringLiteralLike(child.argumentExpression) && names.has(child.argumentExpression.text)) found = true;
    else ts.forEachChild(child, scan);
  })(node);
  return found;
}
