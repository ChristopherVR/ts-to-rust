// Records that become dynamic values while something else may still hold them (`ctx.body =
// users.get(id)`). JavaScript shares the object; a record without identity is copied into the
// dynamic value. Nothing changes such a record through its static type (one whose fields change
// has identity from the start: see `findSharedRecords`), so only an operation on a dynamic value
// can tell the copy from the object: one that changes an object or compares two of them. Once
// everything is lowered, a program without any keeps the copies; for another the lowering starts
// again with those records held as objects with identity (src/identity-keys.mjs).
import ts from 'typescript';

// Operations that change an array or object, which is their first operand.
const CHANGES = new Set(['set', 'setat', 'delete', 'push', 'pushmany', 'pop', 'shift', 'unshift', 'reverse', 'fill', 'copywithin', 'splice']);
// Operations that compare values by identity, and where the value they look for is.
const COMPARISONS = new Set(['equals', 'looseequals', 'indexof', 'lastindexof', 'includes']);
// Operations that read a value, make a new one or convert it: none can tell a copy apart.
const READS = new Set(['box', 'unbox', 'ishost', 'undefined', 'null', 'typeof', 'typeis', 'isarray', 'isnullish', 'truthy', 'get',
  'getat', 'has', 'hasown', 'keys', 'values', 'entries', 'hasownproperty', 'calltostring', 'constructoris', 'constructorname',
  'callmissing', 'method', 'expectarray', 'expecttext', 'expectnumber', 'expectsequence', 'add', 'compare', 'numeric', 'snapshot', 'iterate',
  'join', 'slice', 'at', 'concat', 'text', 'number', 'isfinite', 'isinteger', 'issafeinteger', 'isnan', 'array', 'object', 'hole',
  'spread', 'parse', 'coalesce', 'or', 'and', 'fromoptional', 'done', 'item']);
// Collections keyed by dynamic values, which look an object up by its identity.
const KEYED = /\b(?:map|set|weak\w*)<(?:optional<|nullish<)?(?:dyn|error)\b/u;

const children = node => Object.values(node).filter(value => value && typeof value === 'object');

// The locals of a lowered function that hold a new array or object of the program for good: what
// changes one of them changes no record.
function ownContainers(item) {
  const made = new Set();
  const other = new Set();
  (function scan(node) {
    if (Array.isArray(node)) return node.forEach(scan);
    if (typeof node.name === 'string' && node.kind !== 'variable') {
      const own = node.kind === 'let' && !node.mutable && node.value?.kind === 'dyn' && ['array', 'object'].includes(node.value.op);
      (own && !made.has(node.name) ? made : other).add(node.name);
    }
    for (const value of Object.values(node)) {
      if (typeof value === 'string' && value !== node.name && node.kind !== 'variable' && node.kind !== 'textliteral') other.add(value);
    }
    children(node).forEach(scan);
  })(item);
  for (const name of other) made.delete(name);
  return made;
}

// Whether the lowered program does anything to a dynamic value that could tell an object from
// a copy of it. `primitive` says whether an operand is a primitive value made dynamic.
export function tellsCopies(items, primitive) {
  const seen = new Set();
  const visit = (node, own) => {
    if (typeof node === 'string') return KEYED.test(node);
    if (!node || typeof node !== 'object') return false;
    if (node.kind === 'dyn') {
      const [target, value] = node.args;
      if (CHANGES.has(node.op)) {
        if (!(target.kind === 'variable' && own.has(target.name))) return true;
      } else if (COMPARISONS.has(node.op)) {
        const sides = node.op.endsWith('equals') ? [target, value] : [value];
        if (!sides.some(primitive)) return true;
      } else if (!READS.has(node.op)) return true;
    }
    return (Array.isArray(node) ? node : Object.values(node)).some(value => visit(value, own));
  };
  return items.some(item => !seen.has(item) && seen.add(item) && visit(item, ownContainers(item)));
}

// Whether the lowered program reads one of the named properties of a dynamic value.
export function readsKeys(items, names) {
  const texts = new Set([...names].map(name => JSON.stringify(Array.from({ length: name.length }, (_, index) => name.charCodeAt(index)))));
  let found = false;
  JSON.stringify(items, (_, node) => {
    if (node?.kind === 'dyn' && node.op === 'get' && texts.has(JSON.stringify(node.args[1]?.units))) found = true;
    return found ? undefined : node;
  });
  return found;
}

export function createMadeHere({ checker, stripParens, holds, flat, currentFunction }) {
  // (`holds`: whether an expression's value holds records; `flat`: whether it is a record none of
  // whose fields does, so that a spread of it copies none.)
  // The expressions a function returns, when it has a body.
  function results(fn) {
    if (!fn?.body || fn.asteriskToken) return undefined;
    if (!ts.isBlock(fn.body)) return [fn.body];
    const found = [];
    (function scan(node) {
      if (ts.isReturnStatement(node)) found.push(node.expression);
      else if (!ts.isFunctionLike(node)) ts.forEachChild(node, scan);
    })(fn.body);
    return found.filter(Boolean);
  }
  // A local of the running function that holds what it made, and whose object nothing else was
  // given: the program only reads its properties, or gives it away once (at `use`).
  function soleLocal(use, seen) {
    const symbol = checker.getSymbolAtLocation(use);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || seen.has(declaration) || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)
        || !declaration.initializer || !(declaration.parent.flags & ts.NodeFlags.Const)
        || !ts.findAncestor(declaration, node => node === currentFunction())) return false;
    seen.add(declaration);
    const only = node => {
      if (ts.isIdentifier(node) && node !== use && node !== declaration.name && node.text === use.text) {
        const parent = node.parent;
        const read = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
        const named = ts.isPropertyAccessExpression(parent) && parent.name === node || ts.isPropertyAssignment(parent) && parent.name === node;
        if (!named && !(read && !holds(parent))) return false;
      }
      return !ts.forEachChild(node, child => !only(child));
    };
    return only(currentFunction()) && made(declaration.initializer, seen);
  }
  // Whether every record in the value of an expression was made by it, so that nothing else can
  // hold one of them.
  function made(node, seen) {
    node = stripParens(node);
    if (ts.isPropertyAssignment(node)) return made(node.initializer, seen);
    if (ts.isSatisfiesExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node)) {
      return made(node.expression, seen);
    }
    if (!holds(node)) return true;
    if (ts.isConditionalExpression(node)) return made(node.whenTrue, seen) && made(node.whenFalse, seen);
    if (ts.isArrayLiteralExpression(node)) return node.elements.every(item => !ts.isSpreadElement(item) && made(item, seen));
    if (ts.isIdentifier(node)) return soleLocal(node, seen);
    if (ts.isCallExpression(node)) {
      // A function that makes what it returns, or `items.map(item => ({ ... }))`.
      const callee = stripParens(node.expression);
      const mapped = ts.isPropertyAccessExpression(callee) && callee.name.text === 'map' && node.arguments.length === 1
        && checker.isArrayType(checker.getTypeAtLocation(callee.expression)) && stripParens(node.arguments[0]);
      const fn = mapped || (ts.isIdentifier(callee) ? checker.getResolvedSignature(node)?.declaration : undefined);
      if (!fn || !ts.isFunctionLike(fn) || seen.has(fn)) return false;
      const values = results(fn);
      // (A local of another function is not followed: its closures may hold it.)
      const inside = new Set([...seen, fn]);
      return Boolean(values) && values.every(value => !ts.isIdentifier(stripParens(value)) && made(value, inside));
    }
    return ts.isObjectLiteralExpression(node) && node.properties.every(property => ts.isPropertyAssignment(property)
      ? made(property.initializer, seen)
      : ts.isShorthandPropertyAssignment(property) ? !holds(property.name)
        : ts.isSpreadAssignment(property) && flat(property.expression));
  }
  return node => made(node, new Set());
}
