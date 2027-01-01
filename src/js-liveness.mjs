import ts from 'typescript';

// Methods JavaScript calls without naming them.
const IMPLICIT = new Set(['constructor', 'toString', 'valueOf', 'toJSON', 'toLocaleString', 'then', 'next', 'return', 'throw',
  'handleEvent', 'inspect', 'length', 'name', 'message']);

// The names of `base`, of which only `has` is used, with those added to them.
export class NamesWith {
  constructor(base, added = []) {
    this.base = base;
    this.added = new Set(added);
  }
  has(name) { return this.added.has(name) || this.base.has(name); }
  add(name) { this.added.add(name); }
}

// The methods of a package's classes that nothing can call: neither the program (`programNames`,
// every name and string in it) nor the package code that can run says their name. A loader the
// program never uses would otherwise pass on every kind of input its declaration allows.
// By name only, so it keeps more than what runs. Every function that is not a method counts as run.
export function deadMethods(model, programNames) {
  const methods = new Map();
  for (const info of model.classes.values()) {
    for (const [key, member] of [...info.members, ...info.statics]) {
      if (member.kind !== 'method' || !member.fn || typeof key !== 'string' || model.functionNames.has(member.fn)) continue;
      if (!methods.has(member.fn)) methods.set(member.fn, new Set());
      methods.get(member.fn).add(key);
    }
  }
  const names = new NamesWith(programNames, IMPLICIT);
  const scan = root => (function visit(node) {
    if (node !== root && methods.has(node)) return;
    // `Name.prototype.key = function () {}` and `{ key: function () {} }` define, not call.
    const assigned = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isPropertyAccessExpression(node.left) && [...methods.values()].some(keys => keys.has(node.left.name.text)) ? node.left : undefined;
    if (assigned) {
      visit(assigned.expression);
      visit(node.right);
      return;
    }
    if ((ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) && ts.isIdentifier(node.name)
        && methods.has(ts.isMethodDeclaration(node) ? node : ts.skipParentheses(node.initializer))) return;
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  })(root);
  for (const { source } of model.modules.values()) scan(source);
  const waiting = new Map(methods);
  for (let found = true; found;) {
    found = false;
    for (const [fn, keys] of waiting) {
      if (![...keys].some(key => names.has(key))) continue;
      waiting.delete(fn);
      ts.forEachChild(fn, scan);
      found = true;
    }
  }
  return new Set(waiting.keys());
}
