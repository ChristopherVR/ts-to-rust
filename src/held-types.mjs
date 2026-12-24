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

export function createHeldTypes({ types, closed, erased }) {
  // The checked types compiled to each record, array and dictionary.
  const named = new Map();
  const known = kind => [...named.get(kind) ?? []].flatMap(type => type.isUnion() ? [type, ...type.types] : [type]);
  return {
    holds: type => types.size > 0 && Boolean(type?.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection | ts.TypeFlags.UnionOrIntersection
      | ts.TypeFlags.TypeVariable)) && (types.has(type) || types.has(closed(type))),
    note(kind, type) {
      const given = closed(type) ?? type;
      if (named.has(kind)) named.get(kind).add(given);
      else named.set(kind, new Set([given]));
    },
    // Runs `work`; a failure in it names the types of the records in the compiled types `kinds`, or
    // the types of arrays and dictionaries without records.
    needing(kinds, work) {
      try {
        return work();
      } catch (error) {
        if (error instanceof Error && !error.shareKind && !error.heldTypes) {
          const found = kinds.flatMap(kind => {
            const records = [...kind?.matchAll(/record<([A-Za-z0-9_]+)>/gu) ?? []].flatMap(([, name]) => known(name));
            return records.length ? records : known(/^optional<(.*)>$/u.exec(kind)?.[1] ?? kind);
          });
          if (found.length) error.heldTypes = found;
          // (Tried first; see src/erased-generics.mjs.)
          const generics = erased.meeting(found);
          if (generics.length) error.erasedTypes = generics;
        }
        throw error;
      }
    },
  };
}
