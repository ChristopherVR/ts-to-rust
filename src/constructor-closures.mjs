// An arrow function using `this` that a field initializer or a constructor statement stores in a
// field of the object (`handler = (e) => this.on(e);`, `this.onClick = this.click.bind(this);`)
// before the compiled object exists. Making a function has no effects and nothing can call it
// before something else reaches the object, so it is made as soon as the object is: until then
// the field holds a function that is never called. A constructor statement that reads or assigns
// the field counts as a use of `this`, which makes the object (and the function) first.
import ts from 'typescript';

const K = ts.SyntaxKind;

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};

// The arrow function `node` is, when it uses `this` (its own, lexically).
export function thisArrow(node) {
  const arrow = node && strip(node);
  if (!arrow || !ts.isArrowFunction(arrow)) return undefined;
  let uses = false;
  (function scan(child) {
    if (child.kind === K.ThisKeyword) uses = true;
    else if (!ts.isFunctionExpression(child) && !ts.isFunctionDeclaration(child) && !ts.isClassLike(child)) {
      ts.forEachChild(child, scan);
    }
  })(arrow);
  return uses ? arrow : undefined;
}

// The value a field holds until the function is made: a function that stops the program if it
// were called. An optional field simply starts empty. Undefined for another type of field.
export function placeholderFunction(type, { funcOf, definedOf, fnOf }) {
  if (definedOf(type)) return { kind: 'undefined', type };
  const fn = funcOf(type) && fnOf('fn<' + type.slice(5));
  if (!fn) return undefined;
  return { kind: 'func', type, value: { kind: 'closure', type: 'fn<' + type.slice(5),
    params: fn.params.map((_, index) => ({ name: '_tsr_unmade' + index })), body: [{ kind: 'unreachable' }] } };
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
