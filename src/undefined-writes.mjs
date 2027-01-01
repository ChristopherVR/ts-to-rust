// The fields of objects that the compiled functions may set to `undefined`. A spread of an object
// copies a property that is there, `undefined` or not, and leaves out a missing one:
//
//   parsed.top = twips;            // `top` is there with a value, or missing
//   parsed.top = maybe;            // `top` may be there and `undefined`
//
// Every change of a field is a `store` (or a `mutate` that assigns), and a value written to an
// optional field is a `some`. A write to a local of a known type counts for that type; any other
// counts for every field of its name.

// A test of whether the field `field` of the objects `type` names may be set to `undefined`.
// `removals` are the writes of `delete object.key`: the property is missing after them. `known`
// says whether a name is a type of objects, which nothing but those of that type have, and
// `optional` whether a value of a type may be `undefined`.
export function writesOfUndefined(functions, removals, known, optional) {
  const found = new Set();
  for (const item of functions) {
    const { defined, types } = localsOf(item, optional);
    (function visit(node, tested) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        // (What the test before them says holds for the first statement alone.)
        node.forEach((part, index) => visit(part, index ? undefined : tested));
        return;
      }
      if (node.target?.kind === 'field' && !removals.has(node)) {
        const value = node.kind === 'store' ? node.value : node.kind === 'mutate' && node.op === 'assign' ? node.args.at(-1) : undefined;
        if (value && !isDefined(value, defined) && !(tested && JSON.stringify(value) === tested)) {
          const { object } = node.target;
          const type = object?.kind === 'variable' ? /^class<(\w+)>$/u.exec(types.get(object.name) ?? '')?.[1] : undefined;
          found.add(`${type && known(type) ? type : '*'}.${node.target.field}`);
        }
      }
      if (node.kind === 'if' && node.test?.kind === 'isundefined') {
        const value = JSON.stringify(node.test.value);
        visit(node.test.value);
        visit(node.yes, node.test.negate ? value : undefined);
        visit(node.no, node.test.negate ? undefined : value);
        return;
      }
      for (const part of Object.values(node)) visit(part);
    })(item);
  }
  return (type, field) => found.has(`${type}.${field}`) || found.has(`*.${field}`);
}

function isDefined(value, locals) {
  switch (value?.kind) {
    case 'some': case 'literal': case 'textliteral': return true;
    case 'conditional': return isDefined(value.yes, locals) && isDefined(value.no, locals);
    case 'bind': return isDefined(value.then, locals);
    case 'variable': return locals.get(value.name) === true;
    default: return false;
  }
}

// The constant locals of a function that are not `undefined`, and the types of its locals. A name declared
// more than once counts only where its declarations agree.
function localsOf(item, optional) {
  const defined = new Map(), types = new Map();
  (function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node.name === 'string' && !USES.has(node.kind)) {
      const { name, type } = node;
      defined.set(name, defined.get(name) !== false && node.kind === 'let' && (!optional(node.type) || !node.mutable && node.value?.kind === 'some'));
      const declared = node.kind === 'let' || node.kind === undefined ? type : undefined;
      types.set(name, types.has(name) && types.get(name) !== declared ? undefined : declared);
    }
    Object.values(node).forEach(visit);
  })(item);
  return { defined, types };
}
// The kinds whose `name` is not one they declare.
const USES = new Set(['variable', 'field', 'call', 'fnref', 'static']);
