---
title: Records and collections
---

# Records and collections

## Records

Interfaces, type aliases, inferred object types and intersections of them (`Entry & { category: Id }`), and the library's `Partial`, `Required`, `Readonly`, `Pick` and `Omit` of them with supported fields become Rust structs (records), including optional fields, object literals, shorthand properties and object spreads (also conditional `...(c ? {a} : {})`).

- Records are values; sharing that would make object identity observable fails at conversion.
- A record local holding a fresh object literal of the function may change its fields (`info.xf = 1`, `info.row += 2`, `info.count++`, `info['name'] = s`, and `p[key] = v` with a key typed as a union of field names of one type) while nothing else refers to the object: every other use of the local (storing, passing or returning it) must come after its last change and outside any loop that repeats a change, and no closure may use it. A function that changes fields of a record parameter (directly, or by passing it on to such a function) takes it by `&mut`, as with arrays: callers pass such a record local, a record field of one (`walk(limits.budget)`, changed in place), or a fresh object literal (whose changes are lost with it, as in JavaScript), and inside the function the parameter may only have its fields read and written or be passed on to be changed. Changing a record read from elsewhere (a field, an element, module data) or a parameter of a method fails at conversion (JavaScript would change a shared object).
- A field named by a Rust keyword (`type`, `self`) is the struct field `type_`.
- `const { a, b: c } = record` destructures fields.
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

Records whose fields code changes (`name.localSheet = itab - 1`, `group.count++`, `group.titles.push(t)`, `target.titles = [...]`, `ctx.map.set(k, v)`, anywhere in the program) are objects with identity instead of values: JavaScript shares an object with every reference to it, so a copy would show. Such a record lowers like a class without methods (a shared `Arc<RwLock<..>>` handle, see [Classes](./classes.md)): its object literals create objects, every reference (locals, parameters, array elements, Map values, fields of other records) aliases the object, `===` compares identity, and its fields are read, written, incremented and changed in place under the object's lock, with the class field rules (a collection field read that the surrounding statement may change, or that is stored or returned, fails at conversion).

Spreading such an object copies its fields when every field is required and none is a collection (JavaScript would share the collection and skip a missing field); destructuring reads its fields except collections. Union records, tuples, module data and records converted from class instances cannot change; changing them fails at conversion. A field of an optional object changes in place once the checker proves it present (`if (previous) previous.items.push(x)`).

## Tuples

- A tuple of one element type (`readonly [number, number]`, also with element names) is an array of that type.
- A tuple of different element types (`[string, number]`) is a record with fields `_0`, `_1`, ... (immutable, like other records).
- Tuple literals, `as const` tuples, reads by a literal index of a required element (typed exactly, not optional), and destructuring in declarations and `for (const [a, b] of pairs)` are supported.
- Optional and rest elements, reads by a computed index of a mixed tuple, `pop` of a tuple and `let` destructuring in `for...of` fail at conversion.

## Dictionaries

`Record<string, T>` dictionaries keep JavaScript property order (array-index keys ascending, then insertion order).

- `Record<number, T>` (and `{ [key: number]: T }`) is the same dictionary, read and written with the number converted to a property name as JavaScript does (`d[-0]` is `d['0']`, `d[0.1 + 0.2]` is `d['0.30000000000000004']`, numeric literal keys such as `0x10` are `'16'`).
- Reading an inherited `Object.prototype` name panics.
- `Object.create(null)` typed as a dictionary is an empty one.
- `Record<K, V>` (also `Readonly<...>`) keyed by a union of string literals whose keys or values a struct cannot hold (`'SHA-1'`, function values) is a dictionary in which every key of the union is present: reading it by a key of the union gives the value itself, and module data can hold such tables of `fn` pointers (`TABLE[name](data)`).
- Module data may spread dictionaries (`{ ...CORE, ...EXTENDED }`); it is computed at compile time.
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

Like arrays, a local owns its collection, parameters borrow it (`&mut` when the function changes it) and module-level collections are read-only data.

### The grouping idiom

`const list = m.get(k) ?? []; list.push(x); m.set(k, list);` (also with `new Map()` or `new Set()` as the fallback) changes a copy that the `set` stores back. It is accepted only when:

- `m` is a local, and `k` is a `const` name or a property chain on one;
- the statements in between use `list` only through its members and `for...of`, mention neither `m` nor any other function, write no property and cannot leave early;
- `list` is not used after the `set`;

so nothing can observe that JavaScript changed the stored array itself.

### Not supported

Changing a collection while it is iterated, object keys (reference identity), `[key, value]` tuples outside `for...of`, iterator objects (other than reading a Map's or Set's first entry, `map.keys().next()`; see [Generators and iteration](generators.md)), changing a Map or Set read out of another value, and `WeakMap`/`WeakSet` fail at conversion. A Map or Set type with an unsupported key or value names it in the error.
