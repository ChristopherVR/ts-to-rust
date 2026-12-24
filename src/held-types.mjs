// Object types whose values are kept as dynamic values (src/dynamic.mjs), for programs that are
// refused with them as records:
//
//   const config = JSON.parse(text) as Config;  start(config);
//   function merge<T>(base: T, over: Partial<T>): T { ... return out as T; }
//
// What a dynamic value is told to be stays a view of the object it is, which only locals and
// property reads can hold: a function taking a `Config` takes a record. Where a program passes or
// returns one, or makes a dynamic value of a record it goes on using, the lowering starts again with
// every value of that type dynamic, so that all of them are the same objects, as in JavaScript. The
// types are found one failure at a time (`heldTypes` of the error).
import ts from 'typescript';

export function createHeldTypes({ types, closed }) {
  // The checked types compiled to each record.
  const named = new Map();
  return {
    holds: type => types.size > 0 && Boolean(type?.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection | ts.TypeFlags.UnionOrIntersection
      | ts.TypeFlags.TypeVariable)) && (types.has(type) || types.has(closed(type))),
    note(record, type) {
      const known = closed(type) ?? type;
      if (named.has(record)) named.get(record).add(known);
      else named.set(record, new Set([known]));
    },
    // Runs `work`; a failure in it names the types of the records in the compiled type `held`.
    needing(held, work) {
      try {
        return work();
      } catch (error) {
        if (error instanceof Error && !error.shareKind && !error.heldTypes) {
          const found = [...held?.matchAll(/record<([A-Za-z0-9_]+)>/gu) ?? []].flatMap(([, name]) => [...named.get(name) ?? []]);
          if (found.length) error.heldTypes = found.flatMap(type => type.isUnion() ? [type, ...type.types] : [type]);
        }
        throw error;
      }
    },
  };
}
