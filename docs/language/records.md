---
title: Records and collections
---

# Records and collections

## Records

Interfaces, type aliases, inferred object types and intersections of them (`Entry & { category: Id }`), and the library's `Partial`, `Required`, `Readonly`, `Pick` and `Omit` of them with supported fields become Rust structs (records), including optional fields, object literals, shorthand properties and object spreads (also conditional `...(c ? {a} : {})`).

- Records are immutable values; sharing that would make object identity observable fails at conversion.
- A field named by a Rust keyword (`type`, `self`) is the struct field `type_`.
- `const { a, b: c, d = 1, e: { f } } = record` destructures fields, with defaults (taken when the field is `undefined`) and nested patterns; object rest (`...rest`) is a new record of the remaining fields (a shallow copy, as JavaScript makes), unless the object's fields change.
- A `const` local bound to an array or typed array read from a record (`const xs = r.xs`, `const { xs } = r`) owns a copy: neither the record nor the local may change, so the copy cannot be told apart from the shared array, and changing the local (`push`, element writes, `sort`, `fill`, passing it to a function that changes it) fails at conversion; `let` destructuring of a collection field fails.
- `record[key]` where the key's type is a union of the record's field names (`TABLE[key]` with `key: keyof typeof TABLE` over an `as const` object) reads the field the key names; the record and the key must be pure reads.
- Discriminated unions of records are told apart by a string, number or boolean literal property (see [Values and control flow](control-flow.md#locals-and-statements)).

### Optional fields and spreads

A record field that may be empty is one Rust `Option` for both a missing field and an explicit `undefined`. A spread copies an explicit `undefined` and skips a missing field, so every record the program creates (in any module or package unit, and module data computed at compile time) records which of the two each optional field may be. A spread of an optional property:

- keeps the earlier value when the field is never an explicit `undefined`;
- copies it when it is never missing;
- fails at conversion when it may be either.

A required property (`a: T | undefined`) is always present, and its spread copies it.

With `exactOptionalPropertyTypes` off an optional field may hold an explicit `undefined`; the rule above still decides spreads from the whole program's records, so the lowering keeps JavaScript's semantics under either setting.


## Records whose fields change

Records whose fields code changes (`name.localSheet = itab - 1`, `group.count++`, `group.titles.push(t)`, `target.titles = [...]`, `ctx.map.set(k, v)`, anywhere in the program) are objects with identity instead of values: JavaScript shares an object with every reference to it, so a copy would show. Such a record lowers like a class without methods (a shared `Arc<RwLock<..>>` handle, see [Classes](./classes.md)): its object literals create objects, every reference (locals, parameters, array elements, Map values, fields of other records) aliases the object, `===` compares identity, and its fields are read, written, incremented and changed in place under the object's lock (also through a literal key, `info['name'] = s`, or a key typed as a union of field names of one type, `p[key] = v`), with the class field rules (a collection field read that the surrounding statement may change, or that is stored or returned, fails at conversion).

Spreading such an object copies its fields when every field is required and none is a collection (JavaScript would share the collection and skip a missing field); destructuring reads its fields, and a `const` binding of a collection field is a copy when nothing in its scope can change that field (see [Shared collections](sharing.md#copies-that-need-no-handle)). Union records, tuples, module data and records converted from class instances cannot change; changing them fails at conversion. A field of an optional object changes in place once the checker proves it present (`if (previous) previous.items.push(x)`). `o.f ??= v` sets a missing field of such an object (or of a class instance) held by a name, also as a value (`const b = (o.f ??= {})`, `(o.f ??= {})[key] = x`); other logical assignments fail at conversion.

A record whose fields hold records of its own type, directly or through other records (`interface Node { l?: Node; r?: Node }`), is such an object as well, since a Rust struct cannot contain itself.

## Tuples

- A tuple of one element type (`readonly [number, number]`, also with element names) is an array of that type.
- A tuple of different element types (`[string, number]`) is a record with fields `_0`, `_1`, ... (immutable, like other records).
- Tuple literals, `as const` tuples, reads by a literal index of a required element (typed exactly, not optional), and destructuring in declarations and `for (const [a, b] of pairs)` are supported.
- Optional and rest elements, reads by a computed index of a mixed tuple, `pop` of a tuple and `let` destructuring in `for...of` fail at conversion.

## Dictionaries

`Record<string, T>` dictionaries keep JavaScript property order (array-index keys ascending, then insertion order). Array-index keys (`"0"` to `"4294967294"`) are kept apart, ordered by number, so writing or reading one by a number (`list[i] = node`) formats no string.

- `Record<number, T>` (and `{ [key: number]: T }`) is the same dictionary, read and written with the number converted to a property name as JavaScript does (`d[-0]` is `d['0']`, `d[0.1 + 0.2]` is `d['0.30000000000000004']`, numeric literal keys such as `0x10` are `'16'`).
- Reading an inherited `Object.prototype` name panics.
- `Object.create(null)` typed as a dictionary is an empty one.
- `Record<K, V>` (also `Readonly<...>`) keyed by a union of string literals whose keys or values a struct cannot hold (`'SHA-1'`, function values) is a dictionary in which every key of the union is present: reading it by a key of the union gives the value itself, and module data can hold such tables of `fn` pointers (`TABLE[name](data)`).
- Module data may spread dictionaries (`{ ...CORE, ...EXTENDED }`); it is computed at compile time.
- `Object.keys`, `Object.values` and `Object.entries` (`[key, value]` pairs) of a dictionary list its properties in that order.
- `Object.hasOwn(dict, key)` tests for an own key; `key in dict` also finds the names every object inherits from `Object.prototype`.
- `Object.prototype.hasOwnProperty.call(x, k)` works on dictionaries, array-like indexes and records.
- `delete dict[k]` on a dictionary local or field removes the key, so a later write re-adds it last, as JavaScript orders it.
- `for (const key in dict)` visits the keys present when the loop starts, in JavaScript's order, skipping a key deleted before the loop reaches it.

## `Map` and `Set`

`Map<K, V>`, `ReadonlyMap`, `Set<K>` and `ReadonlySet` with number, string or boolean keys (any supported value type) use the embedded `__tsr_map` runtime: hashed, insertion-ordered, SameValueZero keys (NaN is one key, `-0` is stored as `+0`); re-setting a key keeps its position and delete-then-add moves it to the end.

Supported:

- `new Map()`, `new Map([[k, v], ...])`, `new Map(map)`, `new Set()`, `new Set(iterable)`.
- `new Map(pairs)` also takes an array of `[key, value]` tuples (for example `new Map(NAMES.map((name) => [name.toLowerCase(), name]))`), including in module data, where `map`, `filter`, `flatMap` and similar array and string methods over other data are allowed. Pairs whose types differ from the Map fail at conversion.
- `get`, `has`, `size`, `set`/`add` (statements, chainable), `delete`, `clear`.
- `for (const [k, v] of map)`, `keys()`/`values()`/`entries()` loops, `for (const v of set)`, `forEach`.
- `[...x]` or `Array.from(x)` of Sets and Map keys or values.

Like arrays, a local owns its collection, parameters borrow it (`&mut` when the function changes it) and module-level collections are read-only data; a kind of collection the program aliases and changes is a [shared handle](sharing.md).

### The grouping idiom

`const list = m.get(k) ?? []; list.push(x); m.set(k, list);` (also with `new Map()` or `new Set()` as the fallback) changes a copy that the `set` stores back. It is accepted only when:

- `m` is a local, and `k` is a `const` name or a property chain on one;
- the statements in between use `list` only through its members and `for...of`, mention neither `m` nor any other function, write no property and cannot leave early;
- `list` is not used after the `set`;

so nothing can observe that JavaScript changed the stored array itself.

### Not supported

Changing a collection while it is iterated, object keys (reference identity), `[key, value]` tuples outside `for...of`, iterator objects (other than reading a Map's or Set's first entry, `map.keys().next()`; see [Generators and iteration](generators.md)), and changing a Map or Set read out of another value fail at conversion. A Map or Set type with an unsupported key or value names it in the error.

## Weak collections and references

`WeakMap`, `WeakSet`, `WeakRef` and `FinalizationRegistry` work on objects with identity: class instances, and object types (interfaces, type aliases) used as their keys or targets, which become objects with identity as [records whose fields change](#records-whose-fields-change) do. Each is itself an object (a shared handle, `self::__tsr_weak::*`): copies alias it, `===` compares identity, and it may be a local, a field, module data (`const cache = new WeakMap<Node, Layout>()`), an array element or a value of another collection.

- `new WeakMap()`, `map.get(key)`, `map.has(key)`, `map.set(key, value)` (a statement), `map.delete(key)`; `new WeakSet()`, `add` (a statement), `has`, `delete`. `new WeakMap([[key, value], ..])` and `new WeakSet([key, ..])` take an array literal of entries: every entry is evaluated, then they are added in order (a repeated key keeps the last value). Keys compare by identity (the object's address, which no other object can take while the entry exists). An entry holds its key weakly: when the last handle to the key goes, the entry's value is dropped the next time the collection grows past twice its size at its last sweep. Weak collections cannot be iterated or sized, so this is unobservable.
- `new WeakRef(target)`, `ref.deref()`. `deref()` returns the target while any handle to it exists, and also until the end of the current job when the WeakRef was made or dereferenced in it (the specification's kept objects, released after each microtask checkpoint of the event loop; code that never runs the event loop keeps them).
- `new FinalizationRegistry(cleanup)`, `registry.register(target, held)` (a statement), `registry.register(target, held, token)`, `registry.unregister(token)`. After a microtask checkpoint finds a registered target dead, the cleanup runs with its held value as a host task of the event loop, before timers that are not yet due; it never runs inside synchronous code. An exception it throws is uncaught (the program panics, as Node exits). A registry belongs to the thread that made it, and only that thread's event loop runs its cleanups; without an event loop they never run, which JavaScript also allows.

JavaScript leaves the timing of collection to the engine, and compiled code differs from V8 there: an object dies as soon as its last handle goes (reference counting; a reference cycle when the cycle collector reclaims it), while V8 collects at a time of its choosing and may never run a cleanup. So after the job that last kept it, `deref()` returns `undefined` and a cleanup runs promptly in compiled code where Node usually still returns the target and runs the cleanup later or not at all. A value held by a `WeakMap` entry keeps its key alive if it refers back to it (JavaScript's ephemerons would not); nothing can observe that except a `WeakRef` or registry on the key.

`WeakMap<object, V>` and `WeakSet<object>` take any object with identity as a key: instances of different classes and records with identity share one map. A function parameter typed `object` (or `object | undefined`) takes the type of each call's argument, as a type parameter does (`function envOf(target: object | undefined)` is compiled once for each class it is called with); given anything else (`undefined` alone, a dynamic value) it takes a [dynamic value](dynamic-values.md), which cannot be a weak key yet.

A `WeakMap` value may be an array, `Map` or `Set` when its type is readonly all the way down (`readonly Guide[]`, `ReadonlyMap<string, readonly number[]>`; records inside are fine): neither the map nor its readers can change it, so the copy `get` returns cannot be told from the stored array. A value stored from a local follows the rules of [array ownership](arrays.md#ownership).

Not supported (failing at conversion): `symbol` keys and targets, a `WeakRef<object>` (`deref()` would have no type), tuples and unions of object types as keys, `WeakMap` values that are changeable arrays, Maps, Sets, dictionaries or typed arrays (JavaScript would share them with the map), held values that are collections, entries that are not an array literal (`new WeakMap(pairs)`), and `set`, `add` or `register` used as a value.
