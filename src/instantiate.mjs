// A checked type with its type parameters replaced, as TypeScript itself does it. The checker
// has no public call for that, but gives the result type of a signature made from another one
// with a mapper (what it makes of `f<string>`), which is the type wanted when the first signature
// returns the generic type.
//
// `map` gives the types by type parameter. Returns undefined where the TypeScript in use does not
// answer as expected; callers then treat the type as one they do not know.
export function instantiateType(checker, type, map) {
  if (!type || !map?.size || !checker.createSignature) return type;
  try {
    const generic = checker.createSignature(undefined, undefined, undefined, [], type, undefined, 0, 0);
    const made = checker.createSignature(undefined, undefined, undefined, [], undefined, undefined, 0, 0);
    made.target = generic;
    // (An array mapper: `TypeMapKind.Array`.)
    made.mapper = { kind: 1, sources: [...map.keys()], targets: [...map.values()] };
    return checker.getReturnTypeOfSignature(made);
  } catch {
    return undefined;
  }
}
