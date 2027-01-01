---
title: Classes
---

# Classes

## Representation

Instances are objects with JavaScript identity. Every class of one hierarchy has the Rust type of its root, `Root = Handle<RootTsrObject>`, a shared `Arc<RwLock<..>>` handle that is `Send + Sync`, freed by reference counting and, for objects that can form cycles, by a [cycle collector](#reference-cycles). Copying a handle aliases the object (as in JavaScript), so instances can be locals, parameters, results, record fields, array elements and Map values, and `===` compares identity. The object is an enum with one variant per concrete class holding the fields of its whole chain. Methods are module functions taking `this: &Root`.

Assignments to number, boolean and string instance fields can be used as values. For example, `resolve(this.count += step)` passes the new count to `resolve`. The receiver is evaluated once. A compound assignment reads the original value before evaluating its right-hand side, even if that expression changes the same field or suspends. If it throws, the assignment skips its final write.

The object can be any expression: `m.get(key)!.n += 1`, `rows[i()].n++`, `next().count -= step()`, `this.state.total **= 2` and `find(id).label ??= name()` evaluate the object and its key once, read the field, run the right-hand side (only when a logical assignment assigns) and write to that same object, even when the right-hand side replaces the entry or assigns the variable that named the object (`o.n += (o = other, 1)`). The same holds for chains such as `tail.next = tail = node`. All of these work as statements; on number, boolean, string and bigint fields the compound assignments also give their value, as do `++` and `--` on number fields and logical assignments to fields that hold no collection or function. Where the object is missing inside a `try` block with a `catch` clause, they throw JavaScript's `TypeError` ([non-null assertions](control-flow.md#non-null-assertions)). Compound assignments, `++`, `--` and logical assignments through a getter and setter pair call the getter once, then the setter (only when a logical assignment assigns), also as values. A compound assignment to an optional field asserted inside such a block (`o.count! += 1`) fails at conversion.

A lock is held only while a field is read, written or changed in place: arguments and values are evaluated into temporaries first, so no lock is held across a call and re-entrant methods cannot deadlock.

## Supported

- Fields with initializers, optional, `readonly`, `#private`, `private` and `protected` fields, parameter properties.
- Constructors, methods, getters and setters, also `#private` ones.
- Static fields (lazily initialized shared cells), static methods and static accessors, also `#private` ones. A static field whose initializer creates objects or calls a function or static method of the program (`static main = new Registry()`, `static zero = Money.of(0)`) holds what it has once the modules have loaded (see [Objects made while the modules load](#objects-made-while-the-modules-load)). `Registry.count++` (and `--`) of a static number field works as a value.
- `this` in a static method or accessor (and arrows inside it) of a class that nothing extends and that the program uses only through its name (reading and calling its statics, `new`, `instanceof`, its type): `this.count`, `this.make()` and `new this(...)` name the class, which is the only `this` such a method can run with. In class hierarchies, `this` is the class each call names: the inherited `Child.create()` runs with `new this()` making a `Child` and `this.name`, `this.kind` and `this.label()` naming `Child`'s (also through `super.method()`). This needs every use of those members to name the class (`Child.create()`, not a variable holding the class), and a subclass writing an inherited static field through `this` (which would give the subclass a field of its own) fails at conversion. A static method may declare the class it is called on as a `this` parameter (`static create<T extends Animal>(this: new (name: string) => T, name: string): T { return new this(name); }`): each call runs it with the class it names, and the parameter's type argument is that class. Calls of such a method cannot pass type arguments, and its class cannot be generic.
- Overload signatures of functions, methods and static methods (`function pad(s: string): string; function pad(s: string, n: number): string; function pad(...) { ... }`): calls run the implementation. An overload may return the type the implementation returns, or a member of the union it returns (`function parse(x: string): number; function parse(x: number): string; function parse(x: string | number): number | string`), also a smaller union of its members or the type without `undefined`: a call TypeScript types by that overload narrows the implementation's result, as `as` does. An implementation that returns a value of another member, contradicting its overloads, ends the program with a panic, where JavaScript would go on with the value. A call of an overload removing `undefined` inside a `try` block with a `catch` clause fails at conversion, as a non-null assertion there does. Generic overloads work where each call's type is one the implementation's instance can give (the same type, or a member of its union), and an implementation returning `unknown` has its result asserted to each call's type, as `as` does. Other overload types fail at conversion.
- A field redeclared in a subclass with an initializer of the same or a narrower type (`override kind = 'circle'`, `override value: number = 1` over `number | string`, `override shape: Circle` over `Shape`): one property, which the subclass's initializer sets when its fields initialize, in declaration order with its own fields; the property keeps its place in the object. A `declare` field restating or narrowing the type of an inherited field (`declare kind: 'b' | 'c'`) defines nothing, as in JavaScript; so does one that inherits no field and only carries a type (`declare readonly _type?: T`), which the program cannot read. TypeScript lets base class code store a wider value in a narrowed field; reading it through the subclass then panics, where JavaScript would go on with the value.
- Static initialization blocks (see [Static blocks](#static-blocks)).
- Abstract classes, methods and properties. A concrete subclass implements an abstract property with a getter (and setter), a field or a parameter property; a field implementing a writable property must have the property's type.
- `extends` with `super(...)`, `super.method()`, and `super.x` / `super.x = v` of a base class's accessor (called on this object without dispatch, as JavaScript looks it up from the base prototype).
- Generic classes and generic methods (see [Generic classes](#generic-classes)).
- Classes extending `Array<T>` (see [Classes extending Array](#classes-extending-array)), `Map<K, V>` and `Set<T>` (see [Classes extending Map and Set](#classes-extending-map-and-set)) and `Promise<T>` (see [Classes extending Promise](#classes-extending-promise)).
- Class instances as `Map` keys and `Set` elements, compared by identity (see [Map and Set](records.md#map-and-set)).
- Module constants holding objects (`const registry = new Registry()`).
- Class expressions held by a module-level `const` (`const Point = class { ... }`), or a `let` that no code assigns again: the class is named by the binding, and can be extended and tested with `instanceof`.
- Class expressions where they stand: constructed (`new (class { ... })()`), passed, listed in an array or given to a property of an object literal (`{ csv: class { ... } }`, whose `name` is `csv`). One with static members or blocks, decorators, computed names or a computed base may stand there only where the statement evaluates nothing that does anything before it.
- Classes declared in functions, including ones using the function's variables and ones returned or kept as values (see [Classes in functions](#classes-in-functions)).
- Decorators, both TC39 standard decorators and `experimentalDecorators` (see [Decorators](#decorators)), and `accessor` fields (see [Accessor fields](#accessor-fields)).
- Mixins: functions returning a class expression that extends their parameter (see [Mixins](#mixins)).
- Overriding with dynamic dispatch through base-typed handles (closed-world: a dispatcher function tests the object's class, deepest override first).
- `instanceof` across the hierarchy.
- `x.constructor.name` and `x.constructor === C` (or `!==`, or compared with another object's `constructor`) of class instances: the object's own class, as in JavaScript.
- Classes imported as types only (`import type { C }`): the class's module is compiled with the program, since its instances' methods and accessors live there.
- `this` in methods, accessors, constructors and arrow functions inside them.
- `JSON.stringify`, `Object.keys`, `Object.values`, `Object.entries` and `'key' in object` of class instances (see [Own properties](#own-properties)).
- `object.n++` (and `--`, prefix or postfix) of a number field as a value.
- Fields holding function values (owned function values, see [functions](functions.md#owned-function-values)): called directly, after a test (`b.onClick ? b.onClick() : x`, `if (b.onClick) b.onClick()`) or with `?.()`, and holding a module function that changes an array, dictionary, `Map` or `Set` parameter in place (`step: Step = push`), which callers lend their collection to as for function-typed parameters. A closure that changes a parameter in place, and function types taking functions, fail at conversion.
- `new C(args)`.
- One numeric index signature `[index: number]: T | undefined` per hierarchy, stored as a dictionary keyed by the index converted to a property name, read and written with `object[i]`; `delete list[i]` removes the key.
- Interface members declared as methods, implemented by a class instance (`implements` or structurally), when an instance is passed, stored or returned as the interface: a record whose function values call the instance's methods, sharing the instance. Any expression of the class works: a name is captured as is, and another value (`new Square(2)`, a call's result) is evaluated once and passed to a generated helper that builds the record. The record has the interface's members alone, so `'side' in shape` for a member the interface lacks, and `Object.hasOwn(shape, 'area')`, fail at conversion. See [owned function values](functions.md#owned-function-values).
- Interfaces with data members or generic methods (the visitor pattern's `accept<R>(v: Visitor<R>): R`) that classes declare with `implements`: where the program passes an instance of such a class as the interface, and makes no object literal or `as` assertion of it, the interface is compiled as the union of the classes that implement it. Its values are the instances themselves, so a write through the interface or through the class shows through both, `===` compares them and `instanceof` narrows them (see [Unions of classes](#unions-of-classes)). This applies to non-generic interfaces without `extends`, implemented by module-level classes and class expressions.
- `obj.method.call(obj, a)`, `obj.method.apply(obj, [a, b])` and, in a method, `super.method.call(this, a)` and `super.method.bind(this)` (the base class's method, not an override).
- `instanceof` of a program class or of `Error` on an `unknown` parameter (`equals(other: unknown)`), and on any other `unknown` value: see [objects of the program](dynamic-values.md#objects-of-the-program).
- Arrays of objects convert to strings (`join`, templates, `map(String)`) through their classes' `toString` and `valueOf`.

## Own properties

An object's own properties are the fields its class and base classes declare, in the order JavaScript defines them: each class's parameter properties, then its declared fields, base classes first. `private` and `protected` fields are ordinary properties; `#private` fields, methods, accessors and static members are not.

- `JSON.stringify` writes them, leaving out functions, symbols and `undefined`, for the object's class at run time. A class with a `toJSON` method is written as what the method returns. A structure holding itself throws V8's `TypeError`.
- `Object.keys`, `Object.values` and `Object.entries` list every declared field, also one holding `undefined`. TypeScript types the values of a class instance `any`: they are the fields' own types, or a union of them.
- `{ ...object }` copies these properties into a record, sharing the object's collections. It fails at conversion where the record's type leaves one out (a `private` or `protected` field that no later property replaces), and where the classes of a hierarchy have different fields. A getter is not copied.
- `'key' in object` with a literal key finds fields, methods, accessors and the names every object inherits from `Object.prototype`.
- An `Error` subclass lists what Node.js lists: its fields, and `name` or `message` where a constructor assigns one (`message` given to `super` is not enumerable).

Fail at conversion: these operations on a class with an index signature, a computed field name, or objects that stand for classes; a `toJSON` that takes a parameter, is not a method, may return `undefined`, `null`, a `Date` or a class instance, or assigns a property or changes a collection it did not make (the value being written could change under it); `toJSON` that can throw; and `Object.values` or `entries` where a field holds an array, `Map`, `Set`, dictionary or function, which the list would have to share.

### Copies that keep the class

`Object.assign(Object.create(Object.getPrototypeOf(item)), item)` makes an object of the class `item` has when it runs, with the values of its own fields: its methods are the class's, and the constructor does not run. A third argument written as an object literal (`{ name, size: 3 }`) assigns its properties afterwards, through a setter where the class has one. `item` is a name, or `this` (a `clone()` method). The two objects share their collections, as in JavaScript.

A class with `#private` names (which JavaScript leaves out, so methods of the copy would throw), one with a built-in base class, and other uses of `Object.create` and `Object.getPrototypeOf` fail at conversion.

## Generic classes

A generic class is compiled once per distinct list of type arguments, like a generic function: `Box<number>` and `Box<string>` are the classes `BoxOfF64` and `BoxOfText`, each with its own fields, methods and constructor. Instantiations are found where the program names them with concrete types (`new Box(1)`, `Box<string>` in a signature, `extends Converter<number>`) and inside generic code as each instance of the generic function or class is lowered. A generic class can extend a class or `Error`, and a class can extend an instantiation of a generic class (`class NumberConverter extends Converter<number>`), so overriding and dispatch work as for other classes. As with generic functions, the instantiations of an exported generic class are not exposed.

Generic methods (`nest<T>(parse: () => T): T`, also static ones) are compiled once per distinct set of argument types used at their calls, like generic functions, inside the class instance they belong to. A generic method of a class cannot override or be overridden.

A generic method that an interface, an object type or an abstract class declares (a visitor's `accept<R>(visitor: Visitor<R>): R`) is written as one member per list of type arguments the program calls it with, in the declaring type, in every implementation (classes and object literals) and at each call. A call inside an implementation may pass the method's own type parameter on. This needs every use of the member to be a call, at most 16 lists and, when there is more than one list, no `in` test on such a value and no printing or enumeration of an object literal that implements it; otherwise the generic member fails at conversion. A recursive interface of methods (`accept(visitor)` whose visitor takes the interface again) can be implemented by classes unless the program compares such values by identity (or has generic code comparing values, or keeping them in a `Set` or as `Map` keys, that could be given one).

A class may make itself at another type (`optional(): Schema<T | undefined>`, `list(): Parser<T[]>`): a method that would give ever larger types is compiled only for the types it is called at. An object seen with other type arguments (`Token<T>` kept as `Token<unknown>`, `Ok<number>` as `Result<number | string, E>`), also inside arrays, Maps and fields, stays the same object: the class is then compiled once with that parameter held as a [dynamic value](dynamic-values.md).

`x instanceof Box` is true for every instantiation of `Box` in `x`'s hierarchy (in JavaScript there is one class `Box`); it tests each of them, so with more than one the operand must be a name or other pure expression.

Static members of a generic class (their types cannot name its type parameters) belong to the class, which every instantiation shares as in JavaScript: they are compiled once.

Fail at conversion: more than 32 instantiations of one class, and a generic class that belongs to a hierarchy (it extends a class other than `Error`, or another class extends it) instantiated only inside generic code (dispatch is decided as calls are lowered, so every class of a hierarchy must be known before).

## Static blocks

A static initialization block on a module-level class runs while the modules load, so it runs at compile time like [top-level code filling module data](module-data.md): the modules are evaluated in a deterministic context, and each static field of the class takes the value it has once they have loaded (a number, string, boolean, array, record, dictionary, `Map` or `Set` value). The block may only use module classes (and `this`), module constants and functions, and its own locals; it may change its locals, module data and static fields. Top-level statements may likewise call static methods and change static fields (`Registry.handlers.set('a', new Handler())`). A `#private` static field of such a class cannot be read from outside the class at compile time and fails, as does a static field holding objects. [Classes in functions](#classes-in-functions) run their static blocks at runtime.

## Construction

`new C(...)` as a statement makes the object (its constructor runs) and drops it.

`return;` in a constructor leaves it with the object as it is: the statements after `super(...)` (all of them in a base class) run as a labeled block that the `return` leaves, which runs a `finally` around it as JavaScript does. A constructor of a class that no class extends may return an object of its class (`if (Registry.instance) return Registry.instance;`, or `return this`), which is then what `new` gives. Other returned values, and a `return` before `super(...)`, fail at conversion.

Constructors build the fields of the whole chain as locals (base constructor bodies run inline, as `super(...)` does) and create the object at the end, or before the first statement of the class's own constructor that uses `this` other than to read and assign fields; that needs every field assigned first. An arrow function in a statement that uses `this` counts as such a use (`p.then(v => { this.x = v; })` may run after the constructor returns, so it writes the object), unless it is passed straight to an array method that calls it at once (`items.forEach(i => { this.total += i; })`) or to `forEach` of a `Map` or `Set`.

A base class constructor may use `this` while a subclass is being constructed (`this.init()`, `registry.add(this)`): the object is made there, and the subclasses' field initializers then set their fields, resetting one declared without an initializer to `undefined`, as JavaScript does. Where the subclasses have fields, the use must be calls of methods and accessors that, following the overrides of the class being made, read and write only fields of the base classes, or assign subclass fields with `=` (which the initializers overwrite); anything that could see a subclass field before it is set (passing `this` on, an override reading one) fails at conversion, where JavaScript would read `undefined`.

A field may get an arrow function using `this` before the object exists (`onClick = (e: Event) => this.handle(e);`, `this.onClick = this.click.bind(this);`): the function is made as soon as the object is, which nothing can observe, and a constructor statement that reads or assigns that field makes the object first. Other field initializers that use `this` fail at conversion.

A constructor whose `this` escapes before every field is assigned (xmldom's `Document` stores `this.ownerDocument = this` first) creates the object at that point with placeholder values (`0`, `false`, `''`, empty arrays) in the fields still unassigned. That is exact only when no one can see a placeholder, so the compiler proves it: until each such field is assigned, `this` may only be stored into one of its own fields, read through fields already assigned, have fields assigned, or call its own methods and accessors that (with what they call) read none of the unassigned fields (`this.byteIn();` before `this.a = 0x8000;`). `const self = this;` may come first when `self` is not used until every field is assigned. Other calls taking `this`, closures over it, reads of unassigned fields and reads of the object back through the field holding it fail at conversion.

## Collections in fields

An indexed assignment to an instance field such as `this.cells[i] = value` can replace or append a number, boolean or string. As with local arrays, use an existing index or the current length. Writes in a caught block and writes whose operands could replace the array are unsupported.

Reading an array, dictionary, Map or Set held in a field copies it. Where that copy could be observed (the surrounding statement, a whole `for...of` or a callback, may change the field in place, or the read is stored or returned), the program holds collections of that kind as [shared handles](sharing.md) instead, which loops and callback methods read live; a read that still cannot be reproduced fails at conversion. A read consumed at once by an element read or by `join`, `slice`, `indexOf`, `lastIndexOf`, `includes` or `at` only needs its index or arguments not to change the field. `size`, `length`, and a Map's or Set's `get` and `has` copy nothing: the key is evaluated first, then the lookup runs on the stored collection under the object's lock (no program code runs while it is held), so `this.counts.get(word)` in a hot loop costs a hash lookup, not a copy of the map.

A method returning an array field (`guides(): string[] { return this.lines; }`) returns a copy when the sharing cannot be observed: the class is not exported and has no base or subclass, its instances are only receivers, arguments of compiled functions and `const` locals holding a `new` object (never stored, returned or aliased), and every call is the last use of such a local in its function, outside closures and outside any loop that does not also create it.

Consecutive statements that write fields of one local object (`this.words++; this.counts.set(word, (this.counts.get(word) ?? 0) + 1);`) take its lock once, when their values are built only from locals, literals, operators and that object's own fields. A value that calls a function or method, or reads another object, ends the run, so a method that changes the same object sees every earlier write. `map.set(key, f(map.get(key)))` on a field, with the same local key in both, looks the key up once. Optional-chain and truthiness tests of a field (`!!this.prefix`, `node.prefix?.length`) and comparisons of a string field with a local or literal read the field under the lock instead of copying it. A record bound from an array field (`const ns = this.items[i]`) and then only read for its fields, by statements that call nothing and write nothing (`if (ns.prefix === prefix) return ns.namespace;`), is not copied out: each field read looks at the element in place under the array's lock.

(In packages compiled from source, collections whose sharing can be observed become shared handles instead; see [shared collections](../modules/javascript-packages.md#shared-collections). Reads of a collection field such as `length`, element and key reads, `has`, `Object.keys`/`values`, `join` and `slice` then run under the object's lock on the stored collection instead of copying it out.)

## Classes extending Array

`class AttrList extends Array<Attr>` declares methods (and getters, fields and a constructor) for arrays of `Attr`. Its instances are objects like other class instances, shared and compared by identity, holding their elements in an array field:

- `list.length`, `list[i]`, `for (const a of list)`, `[...list]`, `Array.from(list)` and Array's other reading methods (`map`, `some`, `join`, ...) read the elements, as a read of an array field: a copy, exact while the surrounding statement does not change the list (else conversion fails, as for [collections in fields](#collections-in-fields)). In methods, `this.length` and `this[i]` read the object's own elements.
- `push` and `unshift` return the new length. `pop` and `shift` return the removed element or `undefined`. `splice(start, count?, ...items)` returns the removed elements as a new array, subject to the species limits below.
- `fill(value, start?, end?)`, `copyWithin(target, start, end?)`, `sort(compare?)` and `reverse()` change the list and return the same instance. Chain them or keep the result in a `const`. Overlapping copies preserve the original source elements. Sorting works on a snapshot and writes the result back, so a comparator can read the list during the sort.
- `list[i] = value` replaces an element or appends at the end. `list.length = n` shortens the list. Elements and length support compound assignments and prefix and postfix updates. Calls to `push` and `unshift` accept spread arguments, including the list itself. Writing beyond the end or increasing the length leaves holes, as in JavaScript: the field then holds optional elements (see [Fields and module data](arrays.md#fields-and-module-data) and [Arrays other code holds](arrays.md#arrays-other-code-holds)), or the program fails at conversion where a use of it could not be exact.
- The class may have fields and its own constructor, which calls `super()` without arguments before using `this` (`this.push(...)` in the constructor works); `new Stack('s')` passes its arguments to that constructor. Without a constructor, `new AttrList()` is an empty list.
- `list instanceof AttrList` and `list instanceof Array` are true.

`map`, `filter`, `slice` and the other methods making a new array create it with the class's constructor in JavaScript (`Symbol.species`). Here their results are plain arrays: exact when that construction cannot be observed (TypeScript types the results as plain arrays, and `instanceof AttrList` of one fails at conversion since it requires an object of a compiled class). A subclass can explicitly request plain results with `static get [Symbol.species]() { return Array; }`. In that case, methods like `map`, `filter`, `slice` and `splice` skip the subclass constructor and its field initializers. Other species getters are unsupported. With the inherited species, an explicit constructor or an effectful field initializer prevents using the result of these methods. Copy the elements first with `[...list].map(...)`. Also failing at conversion: index signatures in such a class, arguments to `new AttrList(...)` without a constructor of its own, `super(...)` with arguments, a class extending it, generic classes extending Array, and passing a list where an array is expected (copy it with `[...list]`).

## Classes extending Map and Set

`class Registry extends Map<string, Entry[]>`, `class Tags extends Set<string>` and generic classes such as `class DefaultMap<K, V> extends Map<K, V>` add fields, methods, accessors and a constructor to a Map or Set. The compiler writes the built-in as a class of its own next to the subclass, which the subclass extends instead, so instances are class objects (shared, compared by identity) and overriding, `super.set(...)`, dispatch, `instanceof` and further subclasses work as for any hierarchy:

- `size`, `get`, `set` (returning the instance), `has`, `delete`, `clear`, `add`, `forEach` (whose third argument is the instance), `keys`, `values`, `entries`, `for...of`, spread, `Array.from` and `new Map(registry)` behave as the built-in's: insertion order, SameValueZero keys (`NaN` is one key, `-0` is stored as `0`), and a deleted and re-added key moves to the end. `String(registry)` is `"[object Map]"` unless the class defines `toString`.
- Iteration is live, as in JavaScript: a `for...of`, an iterator from `keys()`, `values()` or `entries()`, and `forEach` see entries added while they run and skip entries deleted before they reach them, even through `clear()`. Overriding `entries` or `values` does not change what `for...of` iterates, as the built-in's `[Symbol.iterator]` is its own function.
- `new Registry(entries)` and `super(entries)` take an array of entries, `null` or `undefined`; another iterable is first spread into an array. JavaScript's constructor adds the entries with `this.set` (`this.add` for a Set): when a class overrides it, `new Tags(['A'])` calls the override, which works when no class of its chain has a constructor or an instance field (the override would run before they are initialized in JavaScript).
- A generic class (`class Bag<T> extends Set<T>`, `class Counter<K> extends Map<K, number>`) extends a generic generated class, compiled per instantiation as other [generic classes](#generic-classes) are; a class can also extend one of its instantiations (`class Words extends Counter<string>`).
- A `get` of the class extending Map may narrow its result, as a default map's does: `get(key: K): V { let v = super.get(key); if (v === undefined) { v = this.make(key); this.set(key, v); } return v; }`.
- The ES2025 Set methods (`union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`, `isSupersetOf`, `isDisjointFrom`) take a built-in Set and return a built-in Set (not an instance of the class), as in JavaScript, including the order of `intersection`'s result (it iterates the smaller side).
- `forEach(callback, thisArg)` takes a thisArg when the callback is an arrow function (which has no `this` of its own) or a callback parameter passed on, and the thisArg a variable, `this` or a literal. An override may declare it: `override forEach(callback: (value: V, key: K, map: Map<K, V>) => void, thisArg?: unknown): void { ...; super.forEach(callback, thisArg); }`. `keys`, `values`, `entries` and `[Symbol.iterator]` can be overridden too, returning `MapIterator` or `SetIterator`.
- `x instanceof Map` (or `Set`) is true for an instance, also of a class declared in another module, which the test imports.
- `class Labels extends WeakMap<Node, string>` and `class Seen extends WeakSet<Node>` work the same way, with `get`, `set`, `has`, `delete` and `add` and the constructor's entries (also through an overridden `set` or `add`).
- A module constant holding an instance (`const registry = new Registry()`) holds its entries as they are once the modules have loaded (see [Objects made while the modules load](#objects-made-while-the-modules-load)).

An instance can be passed for a `Map`, `ReadonlyMap`, `Set` or `ReadonlySet` parameter of a function declared at module level in the same module (`fill(registry)` for `function fill(m: Map<string, number>)`). The call runs a copy of the function whose parameter has the instance's class, so the function changes the same object the caller holds, and its calls (`m.set(...)`, overrides included), iteration and spreads are the class's, as in JavaScript. The function may use that parameter only for its members, `for...of` and spreads.

An instance can also be stored where a `Map`, `ReadonlyMap`, `Set`, `ReadonlySet`, `WeakMap` or `WeakSet` type is declared: a property, a variable, a parameter, what a function returns (or its promise gives), a type alias:

```ts
interface ContentTypes { overrides: Map<string, string> }
const indexed: ContentTypes = { overrides: new IndexedMap() };
const plain: ContentTypes = { overrides: new Map() };
for (const types of [indexed, plain]) {
  types.overrides.set('a', 'b');                                  // IndexedMap's override, where it is one
  if (types.overrides instanceof IndexedMap) types.overrides.lookup('A');
}
```

The place is typed with the generated class, and so is every place its values come from or go to (`src/builtin-slots.mjs` follows them through the program), where `new Map(...)` makes an object of the generated class. Rust sees that class in the type of an exported function or record holding such a place. Several classes of one module extending the same built-in with the same types can share a place, and a `get` narrowing its result is still the class's own where the instance is used as one. Such a place fails at conversion when its values also reach something that must be a built-in: an element of an array or tuple, a type parameter of a class (`Box<Map<string, number>>`), a parameter of a built-in function, a Map declared with other types, `unknown`.

The instances are not built-in Maps or Sets themselves, so these fail at conversion too: printing one with `console.log` or `util.inspect`, passing one to a Set method of another Set, other built-in members (`Map.groupBy` through the subclass), `forEach`'s `thisArg` with a `function` callback or an argument that has effects, type arguments naming types declared in a function, a `get` override narrowing its result in a class below the one extending Map, `super(entries)` in a constructor of a hierarchy that overrides `set` or `add`, construction through an override when a class of the chain has a constructor or an instance field (JavaScript would run the override before they are initialized), and a module constant holding an instance of a class extending `WeakMap` or `WeakSet` (a WeakMap's entries cannot be listed to rebuild it). Class instances and Maps cannot become `unknown` or `object` values, so `instanceof Map` of such a value never meets an instance. Subclassing other built-ins than these and `Promise` fails.

## Classes extending Promise

`class Tracked<T> extends Promise<T>` adds fields, methods and a constructor to a promise. Node.js constructs the subclass for every `then`, `catch` and `finally` on its objects (the species constructor), and awaiting an object of it, returning one from an async function, resolving a promise with one, `Promise.resolve` and the combinators call its `then` in a job, which constructs it again: two jobs more than for a built-in promise. The compiler writes the class as a class around a compiled promise, so the same constructions and jobs happen in the same order:

- `then` forwards to the inner promise after constructing the class, so `await`, async returns, resolving functions and combinators treat an object as a [class thenable](async.md#custom-thenables) and take Node.js's jobs.
- `p.then(f)`, `p.then(f, r)`, `p.catch(r)` and `p.finally(f)` construct the class (its constructor runs, with its side effects) and then register the callbacks, as Node.js does. A callback returning a promise or an object of the class is adopted through its `then`. `finally` constructs the class twice more when it settles, as the spec's thenFinally and catchFinally do.
- `Tracked.resolve(value)` returns an object of the class unchanged and otherwise constructs and settles one; `Tracked.reject(reason)` constructs one and rejects it.
- `Tracked.all(items)`, `Tracked.allSettled(items)`, `Tracked.race(items)` and `Tracked.any(items)` of an array run as the spec runs them with the class as `this`: they construct the class for the result, then for each item construct it again to resolve the item (unless the item is an object of the class) and once more for the item's `then`. The array must hold only objects of the class, only built-in promises, or only values that are not thenables, each kind with one value type. The result of `all` and `allSettled` is an object of the class holding an array; since the class's resolving function then stores arrays, the program keeps arrays of that type as [shared handles](sharing.md). TypeScript types these results as `Promise`, so leave them unannotated.
- `const { promise, resolve, reject } = Tracked.withResolvers<T>()` constructs the class once, as Node.js does, and `promise` is an object of the class. The call must initialize a destructuring declaration without a type annotation; bind any of the three names, each once.
- `Tracked.try(callback, ...args)` constructs the class, then calls the callback and settles the object with its result or throw, as `Promise.try` does. Its arguments must be functions written there, literals or consts, since the class is constructed after they are evaluated.
- `finally` works in the class's own methods too.
- `static get [Symbol.species]() { return Promise; }` makes `then`, `catch` and `finally` return built-in promises. The static methods above still construct the class itself, as in Node.js; `all`, `allSettled`, `race` and `any` then call each item's `then`, which makes a built-in promise.
- `String(p)` is `"[object Promise]"`, and `p instanceof Tracked` and `p instanceof Promise` are true.

A class can extend a class extending Promise (`class Retry<T> extends Tracked<T>`, `class Fixed extends Retry<number>`, or `class M extends N` of a class `N` naming its value type). Its `then`, `catch` and `finally`, its statics and `await` construct it, as its species, unless it or a class above declares the species getter returning `Promise` (or one of the classes it is or extends). Its constructor runs its statements before `super(executor)`, then the constructors and field initializers of the classes above it, then its own field initializers and the rest. It inherits their methods, accessors and fields, and its own members override theirs. `sub instanceof Tracked` is true. The compiler writes such a class with the members of the classes it extends rather than as their subclass, so these fail at conversion: an object of the class where an object of a class above it is expected (a `Tracked<T>` parameter or variable: type it as the class itself or as `PromiseLike`), `super.member` in its members, static members of a class above it written through it, or a static method using `this` or `super` called through it (read them through the class that declares them; a static field read or a call of a static method using neither works through it when the declaring class's name means that class where it is read), a class extending another in a function or another module, a private `#name` that a class above declares too, declarations in the constructor of any class of the chain, and a species of `Promise` in one class but not in the class it extends.

The class must be generic in its value (`class Tracked<T> extends Promise<T>`), or name one value type (`class Job extends Promise<number>`), since `then` constructs it for the value its callbacks return. A class naming its value type is compiled as `Job<T = number>`: `Job` still names objects holding numbers, and `job.then(v => String(v))` makes a `Job` holding a string, as in JavaScript. In its own methods the value is of that hidden type, so code there that needs a number fails to type-check at conversion. `Tracked<undefined>` and `Tracked<void>` hold no value, as `Promise<void>` does, and their executor's `resolve` can be called without an argument. Its constructor, if it has one, takes the executor alone and passes it unchanged to `super(executor)`, and may use `this` only to read and write fields; field initializers cannot use `this`. The executor's `resolve` takes a value of the class's type (not another promise), and `reject` takes a reason. The value can be an array, `Map`, `Set` or dictionary (`new Task<number[]>(resolve => resolve([1, 2]))`): the promise keeps it as JavaScript does, so the executor must call its `resolve` directly, and an array it is given that the program changes afterwards is shared through a handle. TypeScript types the results of `then`, `catch` and `finally` as `Promise`; leave them unannotated (or annotate them as the class or `PromiseLike`), since they hold objects of the class.

Fail at conversion: an object of the class where a built-in `Promise` is expected (a `Promise<T>` parameter, variable or result), `instanceof Promise` of a value that may also be something else (narrow it first), printing one, overriding `then`, `catch` or `finally`, static members of `Promise` through the class used other than by calling them, `withResolvers` other than in a destructuring declaration, `try` with an argument other than a function, literal or const, the combinators of an array mixing objects of the class with other values, `resolve` of an object of another class extending Promise, `catch`, `finally` and two-callback `then` on a call result (keep the object in a variable or field first), a one-callback `then` on a call result whose callback returns a promise, `finally` with a callback returning a promise, and objects of the class made while the modules load.

## Objects made while the modules load

Code running while the modules load may change static fields and module data, at top level or through the functions, constructors and methods it runs (`const first = new Counter()` whose constructor does `Counter.count++`, `const id = register(registry, 'a')`): the changed fields and data, and the constants and static fields that code makes, then hold what the whole loading leaves, computed at compile time like the objects below. Where that cannot be computed (the code reads the clock, `node:fs` or the like), the conversion fails at the change.

A module constant made with `new` (`const registry = new Registry()`), and a static field whose initializer creates objects (`static all = [new Counter('a')]`), hold the objects as they are once the modules have loaded: the modules are evaluated at compile time ([as for module data](module-data.md)), and each object is rebuilt from its fields' values, with the class it was made with. Functions then change these objects in place like any other. An object reached from two constants or fields (`static b = [Pins.a, new Pin('b')]`, or `static x = sharedPin` for a module constant `sharedPin`) is rebuilt once and shared, so `Pins.b[0] === Pins.a` holds and a change through one shows through the other. An exported `const` holding an object exports that object (a static the Rust side reads with `with`), since its binding never changes. A class's `static #x` fields filled by its static blocks are read through a reader the compile-time evaluator adds to the class. Fail at conversion: an object that reaches itself (a cycle of objects made while the modules load), objects with `#private` instance fields, `Error` objects and fields holding function values.

## Decorators

Both kinds of decorators TypeScript compiles are supported, chosen by the project's tsconfig as tsc chooses: TC39 standard decorators (TypeScript 5's default) and, with `experimentalDecorators`, the legacy ones (`emitDecoratorMetadata` fails at conversion: it needs the `reflect-metadata` polyfill). Node runs no decorators itself; the reference is tsc's output for the project's options, run in Node.

A decorated module-level class is defined while its module loads, and modules load at compile time ([as for module data](module-data.md)): the compiler loads them as tsc emits them, decorators included, in the deterministic compile-time context. So every decorator expression and decorator call, every initializer a class or static decorator adds with `addInitializer`, and every change they make to module data and static fields happens in exactly the order tsc's output runs it, and the program sees the result (a registry a class decorator fills, a trace of the decorators' order, a static field a decorator initialized). Like other code that runs as modules load, decorators may not use `console`, `Date`, `Math.random` or I/O there.

What decorators leave on the class for run time is compiled into it. Each function a decorator returns or adds must be a function written in the compiled modules (a function expression, an arrow, a function declaration or an object literal method), and the compiler writes the class again with it as a member:

- A method, getter or setter a decorator replaces (`@logged greet(...)`, the TC39 example with `target.call(this, ...args)`; or with `experimentalDecorators`, `descriptor.value = function (...) { ... original.apply(this, args) }`) becomes the member under its name; the original keeps its body under a generated name, and each `.call(this, ...)` or `.apply(this, args)` of the original (or of the previous replacement, when decorators stack) calls it. Static methods and accessors and `#private` methods work alike.
- A field decorator's initializer function (`(initial) => initial * 2`) is applied to the field's initial value, in the order tsc applies them. On static fields, it ran at compile time.
- An `accessor` field's decorator may replace its getter and setter and transform its initial value (`{ get, set, init }`). On a `static accessor`, the initial value is set at compile time and the decorator may replace both its getter and setter (replacing the getter requires a plain value once the modules load).
- Initializers decorators add with `addInitializer` for each instance run as the object is made, in tsc's order: those of method and accessor decorators first (after `super(...)` in a subclass), before any field is initialized; those of a field's or an `accessor` field's decorators right after that field has its value, before the next field. An initializer that runs before a field initializer cannot use `this` (the compiled object does not exist yet); one that runs after the last field initializer can.
- `context.addInitializer(f)` in a function a decorator returns throws a `TypeError` ("Cannot add initializers after decoration has completed"), as tsc's output does once the class is defined.
- `context.access.get(object)`, `context.access.set(object, value)` and `context.access.has(object)` in the functions decorators return or add read, write and test the member itself (including decorated fields). `context.metadata` is `undefined`, as with tsc's output on Node (which defines no `Symbol.metadata`).
- A class decorator may replace the class with a subclass of it, when the decorator (or a decorator factory's result) is a [mixin](#mixins): `function sealed<T extends Constructor>(target: T, context: ClassDecoratorContext) { return class extends target { ... }; }`. The class as written takes a generated name and the decorator's class, extending it, takes the class's name, so `new`, the class's own static methods and every other reference see the replacement, as in JavaScript (its `name` is the decorator's class's own name, `''` for an anonymous one); stacked replacing decorators apply from the last written. A factory's arguments must be literals, and the decorator's class may not use the context. A decorator may also return a class not extending the decorated one (`return class { ... }`), which then replaces it outright (the decorated class may have no static fields then). A decorator applying a mixin of one parameter to its target (`function wrapped(target: T, context: ClassDecoratorContext) { return wrap(target); }`) replaces the class as the mixin would. A static field of a replaced class that code writes through the class's name (`Widget.made += 1` in its constructor) is, as in JavaScript, defined on the replacement by the write; the replacement holds its own copy of it from the start, which reads the same, since nothing can change the decorated class's field once the replacement exists.
- A class decorator may return another module-level class declaration without class decorators (`return Fallback;`, also from a factory or after a test, and with `experimentalDecorators`). As in JavaScript, the decorated class's name then holds that class everywhere, its own body included: `new Real()` makes a `Fallback`, `Real.name` is `'Fallback'` and `instanceof Real` tests for `Fallback`. When several class decorators return classes, the last one applied wins. The class as written takes a generated name and is no longer reachable, so it may have no static fields or static blocks, and it may not be generic. An exported class is exported as the other class under its name.
- The variables the function captures from the decorator take the values they have once the modules have loaded: `context.name` (also `kind`, `static`, `private`), a factory's arguments and other primitives become literals, arrays of primitives become array literals, and a captured variable the functions change (a call counter) becomes module state, one per decorator call that created it (two functions share it when JavaScript shares it).
- Names the function uses from its own module are imported into the class's module (a function the decorators' module does not export is exported for it, unless that module is the entry).

Functions used only as decorators on module-level classes run only at compile time and are not compiled.

Decorated classes may be generic, and a class expression a module-level `const` holds (`const Shape = @sealed class { ... }`) may be decorated.

Fail at conversion: a class decorator returning a class other than one written in the decorator, a mixin's application to it or a module-level class declaration (such as a class expression a const holds, or a class a function makes), replacing a generic class or a class with static fields by another class, a decorator returning a function not written in the compiled modules (`.bind(...)`), arrow functions using `this` as replacements, a field initializer function using `this`, an initializer for each instance using `this` that runs before a field initializer, capturing objects other than arrays of primitives and the context (`context.addInitializer` other than called as a statement), calling the original member other than with `.call`/`.apply` on a receiver, a legacy property decorator returning a value, and replacements whose types the class's members cannot have (the rewritten class must type-check; TypeScript reports where it does not).

## Accessor fields

`accessor x = 1` (also `static`, `#private`, decorated or not) is a private field with a getter and a setter, as JavaScript defines it.

## Mixins

A mixin is a function returning a class expression that extends its parameter:

```ts
type Constructor<T = {}> = new (...args: any[]) => T;
function Timestamped<TBase extends Constructor>(Base: TBase) {
  return class extends Base {
    stamp = Date.now();
  };
}
class User { constructor(public name: string) {} }
class Admin extends Timestamped(Tagged(User, 'admin')) {}
const StampedUser = Timestamped(User);
```

Each call makes a new class in JavaScript, so each application in the program (in a class's `extends` clause, as a module-level `const`, or as the base of another application) becomes a class of its own, and two applications are different classes (`Tagged(User) === Tagged(User)` is `false`, and an object of one is not an instance of the other): the class expression's members, with the base parameter replaced by the class passed, the mixin's other parameters by the arguments and its type parameter by the base's type. An argument other than a literal (a `const`, an object or array literal, or arithmetic of those) is evaluated once, where the call is, into a module-level constant the class reads. A mixin constructor `constructor(...args: any[]) { super(...args); ... }` takes the base constructor's parameters. The mixin's static fields belong to each application, as in JavaScript. A module-level `const Stamped = Timestamped(User)` holds the mixin's class, not a class named `Stamped`: `Stamped.name` is the class expression's own name (`''` for an anonymous `return class extends Base`), and `console.log` shows its objects with the name of the nearest named class of the chain (`User { ... }`), as Node.js does. `A === B` of two such names is known when the program is compiled. Such a name can also be passed and stored as a [class value](#constructor-values) (`register(Stamped)`, `[Stamped, User]`) inside functions; module-level data holding one (`const all = [Stamped]`) fails at conversion. `instanceof`, overriding, `super` calls and dispatch then work through the chain as for any hierarchy. A class expression may also be returned as `class Mixed extends Base { ... } return Mixed;`.

Inside a function, a stateless mixin can be constructed directly or bound to a local `const` used only with `new` in that function.

```ts
function make(name: string) {
  const Local = Timestamped(User);
  const first = new Local(name);
  const second = new (Timestamped(User))(name);
  return first.stamp + second.stamp;
}
```

The compiler generates one class per application site. Instance fields and constructors still run for each object. The base must name a module-level class or another supported mixin application. Other arguments may be literals, the function's `const`s, locals and parameters, and object and array literals and arithmetic of them: an application with one that is not a literal is a [class in the function](#classes-in-functions), declared where the call is, and its arguments are evaluated there, once per run, into locals the class reads (`const T = Tagged(Base, prefix + n)`). A local or parameter its statement assigns (inside a larger expression, one its function assigns) fails at conversion. Local applications cannot use static members, computed names, `#private` names, decorators, or references to the mixin class itself.

An application in a function that is used as a value (`const Local = Stamped(User); return Local;`, `return Stamped(User);`, `o instanceof Local`) becomes a [class in the function](#classes-in-functions), declared where the call is: each run of the function makes a new class, as each call does in JavaScript, so `make() === make()` is `false` and `instanceof` is true only for objects of the same run. Its `name` is the class expression's own name (`''` for `return class extends Base`). The uses [classes as values](#classes-as-values) allow work on it.

A function returning a class expression that extends a module-level class of its module, rather than a parameter (`function make(suffix: string) { return class extends Animal { ... }; }`), is applied the same way when every use of it is the base of a module-level class (`class Loud extends make('!')`): each application is a class of its own, with the function's parameters replaced by the arguments. Used otherwise, the function is a [class in a function](#classes-in-functions).

Other unsupported cases include arguments with calls or other effects, generic or decorated mixin classes, a base with overloaded or rest constructor parameters when the mixin has a constructor, and a mixin's use of locals of the function other than its parameters.

## Classes in functions

A class declared in a function (`class Point { ... }` or `const Point = class { ... }`) is a new class each time the declaration runs in JavaScript, closing over the function's variables:

```ts
function kennel(suffix: string) {
  class Dog extends Animal {
    speak(): string { return `${this.name}${suffix} barks`; }
  }
  return { make: (name: string) => new Dog(name), isDog: (a: Animal) => a instanceof Dog };
}
```

The class compiles once, at module level. What differs between the classes one declaration makes is an environment object made each time the declaration runs: the values of the function's variables the class uses, and the environments of the other classes of the function it constructs, tests or extends. Each object keeps its class's environment, so methods read the variables from it, and `a instanceof Dog` is true only for objects made by the same run of the declaration (or of a subclass declared with it), as in JavaScript: `kennel('!').isDog(kennel('?').make('rex'))` is `false`.

Local classes can have initialized static fields and static blocks. Each run of the declaration evaluates the initializers and blocks once in source order. All instances and static methods from that run share the fields, even after the function returns. A later call starts with fresh state.

```ts
function sequence(start: number) {
  class Counter {
    static count = start;
    static next() { return ++Counter.count; }
  }
  return () => Counter.next();
}
```

Initializers and blocks can use `this.count` or `Counter.count` to read and update earlier fields. Each static block has its own local scope. A block after the last field can also call static methods. Before that point, constructing the class, testing `instanceof`, calling its methods or capturing static state in a closure fails at conversion. Static fields need identifier names. Static accessors and `#private` static names are unsupported.

When one local class extends another, `Child.count` follows changes to `Base.count` until the child declares or writes its own field. Even assigning `undefined` creates a separate value. A further subclass follows the nearest value in the chain.

Static initializers and methods can read `super.count`. Static methods and blocks after the last field can also write through `super`. A statement such as `super.count += 2` reads the base value and writes the sum to the child, even when the child already has its own value. Numeric `++` and `--` support prefix and postfix results. Logical assignments (`??=`, `||=`, `&&=`) skip both the right operand and the write when their condition fails.

Static methods can be inherited and overridden. In `Child.next()`, an inherited method sees `Child` as `this`, so `this.count` uses the child's field and `this.label()` calls its override. An explicit `Base.count` still reads the base field. In an override, `super.next()` selects the parent implementation and keeps the current receiver. A static block can make this call after the last field initializes. Call the methods directly, since detaching a method from its class is unsupported.

Inherited static getters and setters keep the same receiver. In `Child.value += rhs()`, the getter runs first, followed by `rhs()` and the setter. If the getter throws, both later steps are skipped. In an override, `super.value` selects the parent accessor with the current class as `this`. Static blocks can use these accessors once all static fields have initialized.

For a `static accessor` field, TypeScript keeps the backing value on the declaring class. A write through a subclass updates that shared value. Decorator wrappers still see the subclass as `this`. For ES2022 and newer targets, give a class expression with a static auto-accessor an inner name, as in `const Cell = class Inner { static accessor value = 1; };`. TypeScript can emit an unbound reference to the backing storage for an anonymous class.

In `const Cell = class Inner { ... }`, use `Inner` inside methods that run during static initialization. The outer `Cell` binding becomes available only after the class expression finishes. An early read throws a `ReferenceError` in JavaScript, so the compiler rejects initialization paths that reference the outer binding.

Captured variables must be declared before the class. They may hold any value whose type can be written outside the function (not one naming its type parameters or types declared in it): primitives, objects, collections and functions, also `const` arrow functions and function declarations of the function (not generic, overloaded or generator ones). The class uses the same array or object as the function, and sees what either changes in it (`xs.push(5)` in a method). Constructors, field initializers, static and instance methods and accessors can use captures, including in arrow functions. Inherited methods keep the captures of the class that declared them. An instance field that reads a capture and subsequent initialized fields need identifier names. Their initializers run in order before the constructor body, after `super()` in a subclass. A constructor local that would shadow a name there fails at conversion. Local classes cannot be generic. The function can construct the class, extend it with another local class, test `instanceof` on a variable, `this` or a property of them, access static members or use the class as a type.

A `let` variable or a parameter the class uses may change after the class is declared, by the function, its closures or the class's own methods: as in JavaScript, they all share the variable, so each sees the others' changes.

```ts
function sequence(start: number) {
  class Step { next(): number { return start++; } }
  start += 100;
  return Step;
}
```

Such a variable is held in a cell (an object of a generated class) shared by everything that uses it. It can be assigned with `=`, an operator assignment (`+=`, `??=`, ...) or `++`/`--`. A `let` declared without an initializer can be such a variable when its type includes `undefined` (`let last: Point | undefined;`), its value until the first assignment.

A variable written only before the declaration runs needs no cell: the class keeps its value. A write counts as before when it comes earlier in the function's own code (not in a closure), outside any loop that also runs the declaration again for the same variable. That includes a loop's own variable: in `for (let i = 0; i < n; i++) { class Row { get index() { return i; } } ... }` each iteration has its own `i`, and the `i++` in the head changes the next iteration's copy, so each class keeps its iteration's value, as in JavaScript. A `let` without an initializer assigned before the class (`let label: string; if (c) label = 'a'; else label = 'b';`) works the same way. A loop's own variable that the body or the class changes after the declaration fails at conversion (each iteration's copy would need a cell of its own).

### Classes as values

A class in a function can be a value: returned (`return Dog`, `return class { ... }`, `(...) => class { ... }`), kept in a variable, put in an object literal (`return { Item }`) and compared (`===`, `!==`). Each run of the declaration makes a new class, so the value is the environment of that run: `new Made(...)` makes an object of the class that run made, `x instanceof Made` is true only for its objects (and its subclasses'), `Made.count` and `Made.next()` use that run's static state, and `kennel('!') === kennel('!')` is `false`, as in JavaScript:

```ts
function kennel(suffix: string) {
  return class extends Animal {
    speak(): string { return `${this.name}${suffix} barks`; }
  };
}
const Loud = kennel('!');
const rex = new Loud('rex');
rex instanceof Loud; // true; false for kennel('?')
```

A value of such a class can only be constructed, tested with `instanceof` (both operands a variable, `this` or a property of them), read for its static members, kept, returned, put in an object literal or compared, in the module declaring it. `C.name` and `typeof C` of a value held by a variable, `this` or a property of them, or returned by a call (`kennel('!').name`, which runs the call first), read the declaration's name (`''` for an anonymous `return class { ... }`, the variable's name for `const Point = class { ... }`) and `'function'`, the same for every class the declaration makes.

A class in a function can also be given where a [constructor type](#constructor-values) is expected (`register(Dog)` for `register(c: new (name: string) => Animal)`, an element of a `(new () => Shape)[]`), and returned from a function declared to return one (`function kennel(): new (name: string) => Animal { return class extends Animal { ... }; }`, also as an arrow's body). The object standing for the class is made next to its declaration, once per run of it, so `named('x') === named('x')` is `false` and `instanceof` through the value is true only for objects of that run's class, as in JavaScript. Its instance type must be a class declared at module level (the class's base). Reading other properties, converting it to a string, extending a class value (other than a [factory](#mixins) used only in `extends` clauses), using a `typeof` value of it in another module, and using it inside a class in a function fail at conversion.

## Classes used before their declaration

Code that runs while the modules load can reach a class before its declaration has run: a static initializer of `M` calls a function outside the class that uses `M`, an earlier constant does, or another module of an import cycle. JavaScript throws a `ReferenceError` for every such use (`new M()`, `M.count`, `x instanceof M`, `M` as a value), and so does the compiled program, with the same message. The same holds for `let` and `const`, and a static field read before its initializer has run is `undefined`.

```ts
class Config {
  static early = attempt(); // "Cannot access 'Config' before initialization"
  size = 1;
}
function attempt(): string {
  try { return String(new Config().size); } catch (error) { return (error as Error).message; }
}
```

Where the program goes on after such a use, the constants and static fields hold what the modules' loading leaves, which the compiler computes by [evaluating the modules](module-data.md).

Fail at conversion:

- An error that nothing catches. Node.js throws it as the modules load, so the program never runs.
- Initializers that may use a binding too early when the compiler cannot evaluate them: they read a file, the time or other state of the machine, or leave a value that module data cannot hold (a function).
- A class in a function extending a module's class (`class Sub extends M`), where the function may run before `M` is declared, in some programs that also pass classes as values or whose modules import each other.
- An import cycle where one module names an export in several ways (by its name and through a namespace) and uses it too early, since the message depends on which one it uses.

## Constructor values

A class can be passed, stored and returned where a constructor type is expected, as in JavaScript, where a class is a value:

```ts
type AnimalCtor = new (name: string) => Animal;
function make<T>(ctor: new (name: string) => T, name: string): T { return new ctor(name); }
function isA(x: Animal, ctor: AnimalCtor): boolean { return x instanceof ctor; }
function describe(c: typeof Animal): string { return `${c.name} ${c.kind} ${c.create('x').speak()}`; }
const registry: Record<string, AnimalCtor> = { dog: Dog, cat: Cat };
const shapes: (new () => Shape)[] = [Square, Circle];
```

Each class given for a constructor type is an object of a generated class standing for the class (one per class and constructor type, made once, so `registry.dog === Dog` holds through either name). Through such a value:

- `new ctor(...)` constructs the class (passing only as many arguments as its constructor takes), `x instanceof ctor` tests it (its right operand a variable, `this` or a property of them), `ctor.name` is the class's name, `typeof ctor` is `'function'`, and `===` compares classes.
- With a `typeof Animal` type, static fields, getters and methods are read, assigned and called through the value (`c.kind`, `c.kind = 'x'`, `c.count += 1`, `c.create('x')`), dispatched to the class given (an inherited static reads the base's).
- Constructor types can be parameters (also of generic functions, `new () => T`), variables, fields, results, elements of arrays, `Map` keys and values, `Set` elements, `WeakMap` keys and `WeakSet` elements, record values and optional (`ctor?: new () => T`). `abstract new () => Shape` takes abstract classes too. Maps and Sets compare classes by identity, keeping insertion order (`new Set([Dog, Cat, Dog]).size` is `2`), also with the type arguments TypeScript infers.
- Where TypeScript infers the type from the classes, no constructor type needs declaring: `const list = [Dog, Cat]`, `const C = flag ? Dog : Cat` and `for (const c of [Dog, Cat])` hold values of the union TypeScript infers (`typeof Dog | typeof Cat`). Through such a union, `new` takes the arguments every class in it takes, and `name`, `instanceof` and `===` work as above. A union of constructor types written out (`(new () => Dog) | (new () => Cat)`, `typeof Dog | typeof Cat`) works the same way.
- `typeof Named` of a class expression a module-level `const` holds (`const Named = class Foo {}`) is a type like `typeof` of a declared class, also as a type argument (`count<typeof Named>(list)`), and `new () => T` given `Named` makes objects of it.
- `Dog.name` is the class's name, and `console.log(Dog)` prints `[class Dog]` or `[class Dog extends Animal]`, as Node.js does, for a class without static fields. Inside an array, a Map or another value (`console.log([Dog, Cat])`, `console.log([kennel('!'), Dog])` of a class a function returns, `util.inspect(registry)`) a class prints the same way (`[class (anonymous)]` for an anonymous one), and `%j` writes it as JSON does a function.
- An object literal holding classes needs no constructor type where the program constructs one through its property: with `const registry = { M, Other: N, nested: { P } }` (also `as const`, `Object.freeze` or `satisfies`), `new registry.M()` and `new registry.nested.P(1)` construct the classes, and `registry.M` is a value of type `typeof M`.
- `registry.M = Sub` changes such an object where a module-level `const` holds it (or an object inside it), when its fields are classes, strings, numbers, booleans or such objects. The change shows through every name of the object (an alias, a parameter).
- `new registry[key]()` constructs the class a varying key chooses, where the key's type names the properties (`key: 'M' | 'Other'`, `keyof typeof registry`) and the object is a variable or a property of one, as is the key, or the key is a call (`new registry[pick()]()`) with the object in a `const`. A key that names no property (`text as keyof typeof registry`) throws the `TypeError` JavaScript throws.
- A generic class in a module-level object (`const registry = { Box }`) is constructed through its property as by its name: `new registry.Box(4)` is a `Box<number>`, and `x instanceof registry.Box` and `registry.Box.name` work. The program may use the object only to read its properties, unless `Object.freeze` made it.
- A generic class can be given for a constructor type naming its type arguments (`Box` for `new (label: string) => Box<number>`): the value constructs `Box<number>`.
- `new (...args: any[]) => T` takes the arguments the `new` expressions on such values pass. They must all pass the same types, and each class given must accept them.
- A constructor type's parameters can be object types written in it (`new (room: string, options: { password?: string }) => Link`). Function types there fail at conversion.
- A constructor type with several construct signatures (`{ new (): Shape; new (size: number): Shape }`) constructs through the one TypeScript chose for each `new`.
- The classes may be declared in other modules than the functions taking them, also in modules that import each other: the generated classes are declared next to the classes, and the generic classes they extend in the module whose body runs first as the modules load.

Fail at conversion:

- Converting a class to a string (`String(Dog)`, `` `${Dog}` ``, `Dog + ''`). The result is the class's source text, which depends on how TypeScript is compiled to JavaScript: tsc, esbuild and Node.js's type stripping each print it differently. Use `Dog.name`.
- Printing a class with static fields (Node.js lists them after the name), a class whose base is not a named class, or a class after a string that may be a format string. Inside another value: a class with static fields, `%s` of a class value and `%d`, `%i` or `%f` of one or of an array holding one (its source text), and `%o` or the `showHidden` option (which list `length`, `name` and `prototype`).
- `typeof Box` of a generic class (its static side has no one instance type; declare a constructor type naming the type arguments). A generic class given for a constructor type whose instance type is another class.
- `new (...args: any[]) => T` values constructed with different argument types in different places, with spread arguments or `any` arguments, or given a class whose constructor does not take those arguments. Declare the constructor parameters instead.
- Constructor type parameters whose types use type parameters, overloads making different instance types, and an instance type other than a class or an interface the class implements. `instanceof` of a class value whose instance type is an interface fails too (the interface's values need not be objects of classes), and a constructor type with `...args: never[]` serves only `instanceof`: `new` through it fails.
- A class not extending the instance type. TypeScript can type classes that look alike as one another: `[Dog, Cat]` is `(typeof Dog)[]` when `Cat` has exactly `Dog`'s members, and then `Cat` is not a `Dog`. A declaration without a type (`const list = [Dog, Cat]`, `const C = flag ? Dog : Cat`) is given the type naming every class it holds; elsewhere declare the constructor type.
- Static members read through a union of classes, and assigning a static through a value that may be a class inheriting it (JavaScript would give that class a property of its own).
- Changing such an object literal with `Object.assign` or through `any`.
- Choosing a class by a key that a call makes from an object a variable or field could replace, or with `await` or `yield` among the arguments (hold the key in a `const`), from a name that is no identifier in a module-level object (`'my-class'`), or where the key may choose a generic class, a class with an overloaded constructor or a class declared in a function. Keeping the class a varying key chooses (`const C = registry[key]`; declare a `Record` type).
- A generic class in an object that a function makes, that the program passes on or whose property it assigns. Keeping it (`const B = registry.Box`) or reading its static members through the property.
- Extending a class of such an object (`extends registry.M`), and `InstanceType<typeof registry.M>`.
- Converting a value between two different constructor types (`typeof Dog` to `new (name: string) => Animal`), since each is a different object standing for the class.

### Decorators on local classes

Standard decorators on classes in functions run each time execution reaches the declaration. For example, every call to `make` below records the class name once and applies the field initializer to both instances.

```ts
const names: string[] = [];
function record(_value: unknown, context: ClassDecoratorContext): void {
  names.push(String(context.name));
}
function double(_value: undefined, _context: ClassFieldDecoratorContext) {
  return (n: number) => n * 2;
}
function make(): number {
  @record class Item { @double value = 5; }
  return new Item().value + new Item().value;
}
```

Use a module-level function declaration, either in the same file or imported by name. Its expression statements can read `context.kind`, `context.name` and, on members, `context.static` and `context.private`. `context.metadata` is `undefined`, as with tsc's output on Node.js, which defines no `Symbol.metadata`; reading a property of it fails at conversion, since JavaScript would throw. Decorated members need identifier or `#private` names. A class decorator can register a synchronous parameterless arrow or anonymous function with `context.addInitializer` to run after the static fields and blocks. In an ordinary function, `this` is the class and can read and write static properties or call static methods. An arrow cannot use `this` here.

A decorator on an initialized field can return an arrow or anonymous function of one explicitly typed parameter. Stacked decorators apply bottom to top, and field initializers run top to bottom.

A module-level factory can take explicit `number`, `string`, `boolean` or `bigint` arguments, or arrays, tuples and object types of them (`names: string[]`, `range: { min: number; max: number }`), run expression statements and return an anonymous function or arrow. Its parameters must keep their values. An array or object argument is the same array or object the caller holds, so later changes to it show through the decorator, as in JavaScript. A factory cannot declare variables its decorator keeps (`let calls = 0;`). Factory calls run in source order before any decorator applies. Each call to `makeScaled` below evaluates `scale` once and each new object uses that call's factor.

```ts
function scale(factor: number) {
  return (_value: undefined, _context: ClassFieldDecoratorContext) =>
    (n: number) => n * factor;
}
function makeScaled(k: number): number {
  class Item { @scale(k + 1) value = 5; }
  return new Item().value + new Item().value;
}
```

A local method decorator can return an anonymous function that calls the original method on `this`. For example, `new Item().price(4)` in `total` below returns `10`.

```ts
function twice(method: (n: number) => number) {
  return function (this: unknown, n: number): number {
    return 2 * method.call(this, n);
  };
}
function total(): number {
  class Item {
    extra = 1;
    @twice price(n: number): number { return n + this.extra; }
  }
  return new Item().price(4);
}
```

Static and instance methods can be wrapped, including overrides. Each wrapper calls the next through `method.call(this, ...)` or `method.apply(this, args)`. A wrapper with a single rest parameter can forward it or read its length or elements at fixed indices. The original method must be synchronous and non-generic, with a fixed number of required parameters. A replacement arrow cannot use `this`.

Decorators on instance or static getters and setters can wrap each side independently with the same calling conventions as methods. An initialized `accessor` field has storage for each object, or for each run of the class declaration if static. Its decorator can return an object literal with any combination of `get`, `set` and `init` functions. For example, `new Item().price` in `total` below reads `11`.

```ts
function adjusted(original: ClassAccessorDecoratorTarget<unknown, number>) {
  return {
    init(n: number) { return n * 2; },
    get(this: unknown) { return original.get.call(this) + 1; },
    set(this: unknown, n: number) { original.set.call(this, Math.max(0, n)); },
  };
}
function total(): number {
  class Item { @adjusted accessor price = 5; }
  return new Item().price;
}
```

An `init` function receives the field's initial value. Stacked initializers run top to bottom at the field's position in construction or static initialization. Ordinary functions that initialize fields or auto-accessors can read earlier initialized data fields on the same receiver, such as `return value + this.base`. A static initializer reads earlier static fields and an instance initializer reads earlier instance fields. Writing those fields, calling receiver methods or using the receiver as a value during field initialization fails at conversion.

Reading or assigning the property runs the outermost getter or setter first. Each wrapper can call the previous pair through `original.get.call(this)` and `original.set.call(this, value)`.

The functions a local member decorator returns or adds can use `context.access.get(object)` and, as a statement, `context.access.set(object, value)` on public fields, accessors, getters and setters; they read and write the member itself. `context.access.has(this)` works on instance methods, getters, setters and accessors, where it is `true`. `context.access.get` of a method, `has` of a field, and `access` on `#private` members fail at conversion.

A member decorator can call `context.addInitializer` as a statement with a synchronous parameterless arrow or anonymous function. The registered functions run in registration order. An ordinary function receives the instance or class as `this`. An arrow cannot use `this` here.

- Method, getter and setter initializers run before the first field. Instance initializers in a subclass run after `super()`.
- Field and auto-accessor initializers registered with `addInitializer` run after that member receives its value and before the next field or static block. Static initializers run once per declaration. Instance initializers run once per object, before the constructor's own statements.
- Before the last field is ready, the initializer can read and write initialized data fields directly. It cannot call receiver methods, pass the receiver as a value or return early. After all fields are ready it can use the receiver normally. Throwing stops later initializers, as in JavaScript.

Constructor parameter properties such as `constructor(public count: number)` follow TypeScript's initialization order. Method initializers run before the argument is copied to `this.count`. With native class fields (ES2022 or newer with `useDefineForClassFields` enabled), defining the property clears any earlier write. Field initializers then see `undefined` until another initializer writes the property. TypeScript copies the argument after the last initializer, before the constructor body.

With downlevel fields, TypeScript copies the argument before the first ordinary field. When the last instance field is decorated, TypeScript repeats the copy after that field's initializers. Otherwise writes by field initializers survive into the constructor body. An exception skips all remaining copies and constructor statements.

For example, each instance below records `6` in `copy` because the initializer updates `count` before the next field runs.

```ts
function bump(_value: undefined, context: ClassFieldDecoratorContext<{ count: number }, number>) {
  context.addInitializer(function () { this.count += 1; });
}
function read(): number {
  class Item { @bump count = 5; copy = this.count; }
  return new Item().copy;
}
```

Local decorators cannot replace a class, use the decorated value outside the supported method and accessor calls, or use legacy `experimentalDecorators`. Static `#private` members of a class in a function are unsupported, decorated or not. For classes with parameter properties, use direct field access in instance initializers and avoid early returns, even on the last field. The other restrictions on local classes still apply.

## Error classes

Classes extending `Error`, `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError` or `URIError` share a root holding `name` (that of the built-in type the class extends, `"Error"` for `Error`, unless the class sets it) and `message`. `throw new MyError(...)` returns an `Err` whose `Display` matches `Error.prototype.toString`, and the error carries the thrown object (`error.value`, an `Arc<dyn Any + Send + Sync>`). See [Errors and exceptions](errors.md#classes-extending-the-built-in-errors).

## Unions of classes

A union of classes from different hierarchies (`type Entry = Storage | Stream`, written in a type annotation, an alias or a conditional value) gives those hierarchies one synthetic abstract root, so every value of the union is one handle type: `instanceof`, narrowing by a discriminant field (`entry.kind === 'storage'`) and `===` work as within one hierarchy. A field, accessor or method that every class of the union has is read or called by testing the class (`entry instanceof Storage ? ... : ...`); where its types differ, a read or a call gives the union of them, and a written value must fit each. An object the program computes (`pick().area()`, `pick().size = 2`) is evaluated once. Assignments to shared member names also dispatch by class. You can assign to a field or setter, use compound assignment on a field, and increment or decrement a numeric field in a statement. The right-hand side runs once. Classes of one hierarchy that each declare a member of the same name, `Error` classes among them (`Invalid | Missing`), are read and called the same way. A union of `Error` classes with classes outside them still fails at conversion.

A record type in a union with a class (`type Figure = Shape | Circle`, with `interface Circle { kind: 'circle'; radius: number }`) joins the union's root: its objects are shared objects of a synthetic class, with identity as JavaScript objects have, so a change through one name shows through the others.
- **Narrowing:** `instanceof` of the class, a discriminant field every member has, and `'radius' in figure` all narrow the union.
- **How `in` is compiled:** it tests the classes of the root that have the member. An optional field of a record type is there once it is written, `undefined` or not; an optional field of a class fails at conversion, because a missing field and one holding `undefined` are one compiled value.
- **Restrictions:** the record must be a plain record type, not a union of records or a tuple, and it must belong to one such union.

## Narrowing of fields

TypeScript keeps the narrowing of a field (or of a variable that a closure or another function assigns) across a call that assigns it again. Where the value is observed, the compiled program reads what is stored: a comparison (`===`, `!==`, `==`, `!=`), `typeof`, a test (`if (p.next)`, `!p.next`, `while`, `?:`), `??`, `||`, `&&`, `?.`, `String(x)`, a template literal span, `instanceof`, `ArrayBuffer.isView` and `Object.prototype.toString.call` of a union of ArrayBuffers and typed arrays, and a place whose type takes every declared value (`return p.next` from a function returning `Node | undefined`). So `p.next = q; p.clear(); p.next === undefined` is `true`, as in JavaScript. A use that needs the narrowed type (`use(this.x)` after `if (this.x !== undefined)`) trusts the narrowing: if a call in between reset the field, the read panics where JavaScript would continue with `undefined`. Increments of optional number fields the checker narrows are supported.

## Reference cycles

Objects are freed by reference counting when their last handle goes away, and reference cycles (parent pointers, objects that refer to each other through fields, arrays, records, `Map` values, dictionaries or the values of promises) are reclaimed by a cycle collector, as JavaScript's garbage collector would. Only `WeakRef` and `FinalizationRegistry` observe when an unreachable object is reclaimed: a target the collector reclaims is dead to `deref()` from then on, and its cleanup runs as a host task after the next microtask checkpoint, as for an object freed with its last handle (see [Weak collections and references](records.md#weak-collections-and-references)).

The compiler decides per hierarchy whether its objects can be part of a cycle: when the fields of its classes can hold, directly or through arrays, optionals, records, dictionaries, `Map` values and promises, a handle of a hierarchy whose fields lead back to it. Only those hierarchies pay for the collector (`const CYCLIC: bool = true` in their `impl Object`), and a collection only follows the fields that can lead back.

The collector is a synchronous trial deletion in the style of Bacon and Rajan, in the `__tsr_object` runtime:

- Dropping a handle of a cyclic hierarchy that is not the object's last makes the object a candidate: it is buffered once, as a weak reference, in a buffer of the current thread.
- Creating an object of a cyclic hierarchy runs a collection when the buffer reaches its threshold. The next threshold is the number of objects visited plus the number still alive, with a minimum of 1,024. This reduces repeated scans of a growing live graph. `__tsr_object::collect()` runs a collection immediately. One collection runs at a time across threads.
- The collector follows fields, including dictionary entries with numeric or string keys, and counts references between the objects it can write-lock. An object stays alive if it has an outside reference, another live object reaches it, or its lock is busy. The collector drops unreachable values under the locks and retries busy objects in a later collection.

Cycles through function values are reclaimed too (`button.onClick = () => button.label`). When some class's fields can hold function values (directly or through arrays, optionals, records, dictionaries and `Map` values), a function value can lead back to any object, so the hierarchies whose fields lead to function values are on a cycle with them. Then a closure capturing values that can hold such objects or function values keeps them in an environment object (an object of the collector, like a class instance) instead of in the Rust closure: the function value holds a handle to the environment, which the collector traces like a field, and the closure reads the values through a weak reference each time it is called. A local the closure shares with its function (a cell: a loop's `const`, or a `let` the closure changes) that holds such values is an object of the collector as well. Closures capturing nothing traced, and programs whose classes hold no function values, are compiled as before.

Cycles through promises are reclaimed too (`loader.cache.set(url, Promise.resolve(new Doc(loader)))`, `this.ready = Promise.resolve(this)`, or a cache holding an async function's result). A promise a traced value holds is a node of the collection, like an object: the collector locks its state, counts the handles to it (a local, a resolving function, an `await` or a reaction of another promise holding it counts as a reference from outside) and follows its fulfilled value. A dropped handle to a promise the collector has traced buffers it as a candidate, as for an object.

Cycles through suspended computations are reclaimed too: through a pending promise's reactions (`this.ready.then(() => this.render())`, an async method waiting in `await this.ready`) and through a generator or async generator object whose body is suspended (`this.walker = this.walk()`, a generator method that captured `this`). A promise or a generator object can lead back to any object (through what its suspended computations captured), so the hierarchies whose fields can hold promises or generator objects are on a cycle with them. Then a `then`, `catch` or `finally` callback, an async function, and a generator or async generator function whose body captures values that can hold objects of those hierarchies keep the values in a frame (`__tsr_object::Frame`) instead of in the Rust closure or future: the body reads them through a borrow of the frame, so the handles they hold are the frame's own, and what holds the suspended body traces the frame:

- A pending promise traces the frames of its `then`, `catch` and `finally` callbacks, the promise each `then` settles, and the async function or async generator each `await` on it resumes (its reaction holds it through the waker the body was polled with).
- A waiting async function is a node of the collection, like a promise: it traces its frame and the promise it settles.
- A generator or async generator object a traced value holds is a node too: it traces its frame while its body has not finished. A finished generator, async generator or async function drops its frame.

A suspended body's own locals are reclaimed too. Before an `await` or a `yield`, the body moves the locals it declared that can hold objects of those hierarchies (handles, and arrays, optionals, records, dictionaries and `Map` values of them) into its frame (`Frame::spill`), and takes them back as soon as it resumes; the frame's holder traces them while the body waits. This covers a `for...of` loop's copy and element: such a loop iterates a copy of the array by index, so `for (const c of [...this.children]) await c.ready` keeps nothing outside the frame. It also covers a local an `if` condition tests (the condition is done before its branches run) and the delegate of a `yield*`, which moves into the frame with the locals each time the body suspends. A body that captured nothing traced gets a frame for its locals. A generator's bound value goes in its frame.

A `const` holding an object that a nested function captures (`const kid = new Node(); const size = () => kid.label.length; await this.ready`) cannot move, since the function borrows it. The body keeps it in a cell instead (`Frame::local`): the body owns the cell, the frame traces it while the body is its only holder, and the body and its functions read the object through a borrow of the cell.

Other values held across a suspension are traced too:

- The reactions of `Promise.all`, `Promise.allSettled`, `Promise.race` and `Promise.any` are traced like a `then` reaction: a pending input traces the promise the combinator settles. That promise traces the values `Promise.all` and `Promise.allSettled` gathered before the other inputs settle.
- A waiting request in an async generator's queue (`gen.next()` called while the body waits) traces the promise it settles, whose reactions can hold the async function or generator awaiting it.
- A rejected promise traces the class instance it was rejected with (an `Error` subclass or another class), and those of its `cause` and aggregated errors, while only the promise holds the error. A reaction that receives a copy of the error holds the object until it has run; then the promise is a candidate again.
- The adapter a generator becomes where an iterator returning and sent nothing is expected (`const it: Iterator<string> = this.counted()`) traces the generator it forwards to.

Some things stay untraced: a local a nested function captures that is reassigned or does not hold a class handle, a local the statement around the `await` uses unless the `await` is the statement's whole value (`const v = await p`, `x = await p`, `total += await p`, `await p;`), a local a loop iterates in place (a `Map` in `for...of`), loop elements the emitter moves out, any local while a field lock or an element alias is active at the `await`, a frame held more often than its holder accounts for, the values an async generator's pending requests send (`gen.next(node)`), and an error held elsewhere too (a `catch` that stored it). Handles held only through values the collector does not trace keep their objects alive, so a cycle through such a value is not reclaimed. The collector stays exact for them by counting every handle they hold as a reference from outside, so it never frees an object they reach; such a cycle lasts until the reaction runs or the body moves on, and leaks if that never happens (a promise nobody settles, a generator abandoned before it finishes). A promise something can still settle (a resolving function, a timer or a host operation holds it) is held from outside, so the objects its reactions captured stay alive until they run. A candidate buffered by a thread is collected by that thread. Debug builds count live objects (`__tsr_object::live_objects()`), which the tests use to check that cycles built in loops are reclaimed.

Cost: a hierarchy that cannot be part of a cycle has none. For a cyclic one, the hot paths (`with`, `with_mut`, cloning) are unchanged, dropping a non-last handle checks a flag, and reclaiming a garbage cycle costs about 0.2 µs per object on top of freeing it.

## Casts between classes

`animal as Dog`, `animals as Dog[]` and type predicates are trusted, as TypeScript does. Where a program has one that TypeScript cannot check, the methods and accessors of classes that extend another test their object first, and the program stops when it is of another class (JavaScript throws a `TypeError` for a method and reads `undefined` for an accessor). Members the object's own class has work through such a cast unless the claimed class declares them itself. Reading a field of another class stops the program as well.

## Not supported

Class expressions other than one a module-level binding holds, a mixin returns, a function declares or returns as above, or one constructed, passed, listed or given to an object literal's property where it stands (in a statement outside a loop's head; with static members or blocks, decorators, computed member names or a computed base, only where nothing the statement evaluates before it does anything), the decorator, mixin and class-in-function cases listed above, `extends` of other values, subclassing built-ins other than `Error` (and `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError`, `URIError`), `Array`, [`Date`](dates.md#classes-extending-date), `Map`, `Set`, `WeakMap`, `WeakSet` and `Promise`, index signatures other than the one numeric signature above, computed member names other than literals, `const`s and enum members of one string, and computed member access other than by a literal or constant key (`p["x"]`, `p[KEY]`: read, written, updated and called) or by a key of a few names (`this[k]` with `k: 'x' | 'y'`, where the object and the key are names: reads, calls, and assignments and updates that are statements), `declare` fields other than one restating or narrowing an inherited field's type, overloads returning other types than their implementation, members of the union it returns or (of an implementation returning `unknown`) any type, methods used as values other than [bound](functions.md#bound-methods), [passed as callbacks](functions.md#methods-as-callbacks) or kept in a `const` that is only called, `this` in static members of a class hierarchy that writes an inherited static through it or is reached through a value holding the class, or of a class used as a value, `super.method` as a value other than with `.call(this, ...)` or `.bind(this)`, fields redeclared in subclasses without an initializer or with a type stored another way (an interface or record type narrowing another), a field implementing a writable abstract property with another type, constructors returning a value other than an object of their own class that nothing extends and a base constructor using `this` where a subclass's fields could be seen before they are set fail at conversion.
