// Values JavaScript compares by identity: Map and Set keys, `===`, `includes` and `indexOf`.
// Objects written as records (interfaces and object types) are copied values unless something
// needs their identity, and whether something does is often only known while lowering (inside a
// generic function's instance, at a class field's type). The lowering then notes what it needs
// (a record type, or a collection kind to share) and, when it fails, the program is lowered again
// with those held as objects with identity.
export function createIdentityRequests({ known, wanted, recordOf, definedOf, nullishOf, shareableKind,
  isShared, isValue, recordsByType, substituted, safeValueType, share }) {
  const defined = type => definedOf(type) ?? nullishOf(type) ?? type;
  // The record `type` names, when its objects have no identity yet and can be given one.
  const unshared = type => {
    const name = type && recordOf(defined(type));
    return name && !isShared(name) && !isValue(name) ? name : undefined;
  };
  // The TypeScript type a compiled record was made from.
  const source = name => {
    for (const [type, compiled] of recordsByType) if (compiled === `record<${name}>`) return type;
    return undefined;
  };
  return {
    // A value of the compiled type `type` (TypeScript type `declared`) is compared by identity.
    // Whether that asks for something this lowering does not have.
    want(type, declared) {
      const name = unshared(type);
      if (name) {
        const origin = source(name) ?? (declared && substituted(declared));
        if (origin && !known.has(origin)) wanted.add(origin);
        return true;
      }
      const kind = type && shareableKind(defined(type));
      if (kind) wanted.add(kind);
      return Boolean(kind);
    },
    // A record got its identity after code was lowered with it as a copied value (a later type holds
    // it in a union: `Run | Run[]`). Whether the program can be lowered again with it from the start.
    late(name) {
      const origin = source(name);
      if (!origin || known.has(origin)) return false;
      wanted.add(origin);
      return true;
    },
    // The TypeScript type the record type `type` was made from.
    source: type => source(recordOf(defined(type))),
    // Whether `type` is a record that has no identity yet.
    needed: type => Boolean(unshared(type)),
    // Gives the records asked for by earlier lowerings their identity, before any code is
    // lowered. (Collection kinds are shared from the start: see `sharedCollections`.)
    apply() {
      for (const type of known) {
        if (typeof type === 'string') continue;
        const name = unshared(safeValueType(type));
        if (name) share(name);
      }
    },
  };
}
