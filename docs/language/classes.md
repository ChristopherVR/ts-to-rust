---
title: Classes
---

# Classes

## Representation

Instances are objects with JavaScript identity. Every class of one hierarchy has the Rust type of its root, `Root = Handle<RootTsrObject>`, a shared `Arc<RwLock<..>>` handle that is `Send + Sync`. Copying a handle aliases the object (as in JavaScript), so instances can be locals, parameters, results, record fields, array elements and Map values, and `===` compares identity. The object is an enum with one variant per concrete class holding the fields of its whole chain. Methods are module functions taking `this: &Root`.

A lock is held only while a field is read, written or changed in place: arguments and values are evaluated into temporaries first, so no lock is held across a call and re-entrant methods cannot deadlock.

## Supported

- Fields with initializers, optional, `readonly`, `#private`, `private` and `protected` fields, parameter properties.
- Constructors, methods, getters and setters.
- Static fields (lazily initialized shared cells) and static methods.
- Abstract classes and methods; abstract `readonly` properties (an abstract getter: each concrete subclass implements it with `get`; a subclass field of that name fails).
- `extends` with `super(...)` and `super.method()`.
- Overriding with dynamic dispatch through base-typed handles (closed-world: a dispatcher function tests the object's class, deepest override first).
- `instanceof` across the hierarchy.
- Classes imported as types only (`import type { C }`): the class's module is compiled with the program, since its instances' methods and accessors live there.
- `this` in methods, accessors, constructors and arrow functions inside them.
- `object.n++` (and `--`, prefix or postfix) of a number field as a value.
- `new C(args)`.
- One numeric index signature `[index: number]: T | undefined` per hierarchy, stored as a dictionary keyed by the index converted to a property name, read and written with `object[i]`; `delete list[i]` removes the key.
- Interface members declared as methods, implemented by a class instance: see [owned function values](functions.md#owned-function-values).

## Construction

Constructors build the fields of the whole chain as locals (base constructor bodies run inline, as `super(...)` does) and create the object at the end, or before the first statement of the class's own constructor that uses `this` other than to read and assign fields; that needs every field assigned first.

A constructor whose `this` escapes before every field is assigned (xmldom's `Document` stores `this.ownerDocument = this` first) creates the object at that point with placeholder values (`0`, `false`, `''`, empty arrays) in the fields still unassigned. That is exact only when no one can see a placeholder, so the compiler proves it: until each such field is assigned, `this` may only be stored into one of its own fields, read through fields already assigned, or have fields assigned. Calls taking `this`, closures over it, reads of unassigned fields and reads of the object back through the field holding it fail at conversion.

## Collections in fields

Reading an array, dictionary, Map or Set held in a field copies it, so a read that the surrounding statement (a whole `for...of`, or a callback) may change in place, and storing or returning such a read (JavaScript would share it), fail at conversion. A read consumed at once by an element read or by `join`, `slice`, `indexOf`, `lastIndexOf`, `includes` or `at` only needs its index or arguments not to change the field. `size`, `length`, and a Map's or Set's `get` and `has` copy nothing: the key is evaluated first, then the lookup runs on the stored collection under the object's lock (no program code runs while it is held), so `this.counts.get(word)` in a hot loop costs a hash lookup, not a copy of the map.

A method returning an array field (`guides(): string[] { return this.lines; }`) returns a copy when the sharing cannot be observed: the class is not exported and has no base or subclass, its instances are only receivers, arguments of compiled functions and `const` locals holding a `new` object (never stored, returned or aliased), and every call is the last use of such a local in its function, outside closures and outside any loop that does not also create it.

(In packages compiled from source, collections whose sharing can be observed become shared handles instead; see [shared collections](../modules/javascript-packages.md#shared-collections). Reads of a collection field such as `length`, element and key reads, `has`, `Object.keys`/`values`, `join` and `slice` then run under the object's lock on the stored collection instead of copying it out.)

## Error classes

Classes extending `Error` share a root holding `name` (`"Error"` unless the class sets it) and `message`. `throw new MyError(...)` returns an `Err` whose `Display` matches `toString`, and the error carries the thrown object (`error.value`, an `Arc<dyn Any + Send + Sync>`). See [Errors and exceptions](errors.md).

## Unions of classes

A union of classes from different hierarchies (`type Entry = Storage | Stream`, written in a type annotation, an alias or a conditional value) gives those hierarchies one synthetic abstract root, so every value of the union is one handle type: `instanceof`, narrowing by a discriminant field (`entry.kind === 'storage'`) and `===` work as within one hierarchy. A field, accessor or method that every class of the union has is read or called by testing the class (`entry instanceof Storage ? ... : ...`); its types must agree in every class, and the object must be held by a name (a pure expression). Writing a member through the union, and unions with `Error` classes, fail at conversion.

A record type in a union with a class (`type Figure = Shape | Circle`, with `interface Circle { kind: 'circle'; radius: number }`) joins the union's root: its objects are shared objects of a synthetic class, with identity as JavaScript objects have, so a change through one name shows through the others.
- **Narrowing:** `instanceof` of the class, a discriminant field every member has, and `'radius' in figure` all narrow the union.
- **How `in` is compiled:** it tests the classes of the root that have the member. If that member is an optional field, it fails at conversion, because a missing field and one holding `undefined` are one compiled value.
- **Restrictions:** the record must be a plain record type, not a union of records or a tuple, and it must belong to one such union.

## Narrowing of fields

TypeScript's narrowing of an optional field (`if (this.x !== undefined) use(this.x)`) is trusted: if a call in between resets the field, the read panics where JavaScript would continue with `undefined`. Increments of optional number fields the checker narrows are supported.

## Reference cycles

Reference cycles between objects (such as parent pointers) are not collected yet and leak until a cycle collector lands; `Handle::downgrade` is the hook for weak back-references.

## Not supported

Class expressions, decorators, generic classes, mixins and `extends` of other values, subclassing built-ins other than `Error`, index signatures other than the one numeric signature above, computed member names and other computed member access, static blocks, `accessor` and `declare` fields, overloads, methods used as values, `this` in static methods, `super.property`, fields redeclared in subclasses (other than `Error`'s `name` and `message`), `return` in constructors, a base constructor using `this` other than for its fields, and methods changing collection parameters in place fail at conversion.
