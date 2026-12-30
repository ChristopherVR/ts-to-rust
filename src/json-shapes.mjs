// The `JSON.stringify` shape of a union value (native/src/emitter/json.rs). A union of numbers,
// strings and booleans (and module namespaces) needs no more than its members' Rust types. A
// union holding an object needs each member's own shape, in the order of the union type's
// members, so `number | number[]` writes its array as an array. A function is left out of an object
// and `null` in an array; `JSON.stringify` of one itself is not a string (`inside`).

const PLAIN = new Set(['f64', 'bool', 'text']);

export function unionShape({ ts, checker, unionOf, valueType, heldMember, rooted, variants, jsonShape, inside, unsupported }, type, irType, node) {
  const members = unionOf(irType);
  if (members.every(member => PLAIN.has(member))) return { t: 'union' };
  const F = ts.TypeFlags;
  const parts = (type.isUnion() ? type.types : [type])
    .filter(part => !(part.flags & (F.Null | F.Undefined | F.Void)));
  const memberOf = part => part.flags & F.BooleanLiteral ? 'bool' : rooted(heldMember(valueType(part)));
  return { t: 'union', members: members.map(member => {
    if (member === 'f64') return { t: 'number' };
    if (PLAIN.has(member)) return { t: member };
    if (member.startsWith('func<') && inside) return { t: 'function' };
    // JSON.stringify throws for a bigint and leaves a symbol or a function out.
    if (member === 'bigint' || member === 'symbol' || member.startsWith('func<')) unsupported(`a union holding a ${member.startsWith('func<') ? 'function' : member}`);
    const matching = parts.filter(part => memberOf(part) === rooted(member));
    // Object types held as objects of classes under one root: each class by its own shape.
    const objects = variants(member, matching);
    if (objects) return objects;
    const shapes = matching.map(part => jsonShape(part, member, node));
    if (!shapes.length || shapes.some(shape => JSON.stringify(shape) !== JSON.stringify(shapes[0]))) unsupported('this union');
    return shapes[0];
  }) };
}
