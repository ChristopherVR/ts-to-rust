// A base class constructor that uses `this` (`this.init()`, `registry.add(this)`) while a class
// below it is being constructed: the object is made there, its subclasses' fields holding
// placeholders until their initializers run after `super(...)`. That is exact only when nothing
// sees those fields first: always when the subclasses add none, and otherwise when the use is
// calls of methods and accessors that (following their overrides for the class being made)
// touch only fields that have their values.
import ts from 'typescript';

const K = ts.SyntaxKind;

// Whether `node` (a constructor statement) can only read and write fields outside `later`
// through `this`. `lookup(name)` gives the member of the class being made by that name, and
// `closures` the arrow functions using `this` that fields hold (see src/constructor-closures.mjs).
export function seesNoneOf(node, later, lookup, above, closures) {
  if (!later.size) return true;
  const seen = new Set();
  const member = (found, write) => {
    if (!found) return false;
    // A subclass field's initializer or constructor overwrites what a method stores in it.
    if (found.kind === 'field') {
      if (write === K.EqualsToken) return true;
      if (later.has(found)) return false;
      const held = closures.get(found);
      if (!held || seen.has(held)) return true;
      seen.add(held);
      return scan(held);
    }
    const bodies = found.kind === 'method' ? [found.decl] : [write ? found.set : found.get, found.get];
    return bodies.every(decl => {
      if (!decl?.body) return found.kind === 'accessor' && !write ? true : false;
      if (seen.has(decl)) return true;
      seen.add(decl);
      return scan(decl.body) && decl.parameters.every(parameter => scan(parameter));
    });
  };
  const scan = child => {
    if (child.kind === K.ThisKeyword || child.kind === K.SuperKeyword) {
      let use = child;
      while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
      const access = use.parent;
      // `this` handed on as a value: anything may read the object.
      if (!ts.isPropertyAccessExpression(access) || access.expression !== use) {
        return child.kind === K.SuperKeyword && ts.isCallExpression(access);
      }
      const assignment = ts.isBinaryExpression(access.parent) && access.parent.left === access
        && access.parent.operatorToken.kind >= K.FirstAssignment && access.parent.operatorToken.kind <= K.LastAssignment;
      const write = assignment ? access.parent.operatorToken.kind : undefined;
      const found = child.kind === K.SuperKeyword ? above(child, access.name.text) : lookup(access.name.text);
      return member(found, write);
    }
    if (ts.isFunctionExpression(child) || ts.isFunctionDeclaration(child) || ts.isClassLike(child)) return true;
    return !ts.forEachChild(child, next => !scan(next));
  };
  return scan(node);
}
