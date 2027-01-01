---
title: Records and collections
---

# Records and collections

## Records

Interfaces, type aliases, inferred object types and intersections of them (`Entry & { category: Id }`), and the library's `Partial`, `Required`, `Readonly`, `Pick` and `Omit` of them (or of a `Record` with finitely many literal keys, `Partial<Record<'hue' | 'amount', number>>`) with supported fields become Rust structs (records), including optional fields, object literals, shorthand properties and object spreads (also conditional `...(c ? {a} : {})`, `...(c && { a })`, `...(c ? first : second)` and `...(c ? row : undefined)`).

- Records are immutable values; sharing that would make object identity observable fails at conversion.
- A field named by a Rust keyword (`type`, `self`) is the struct field `type_`. Functions, constants, parameters and locals named by one (`export function unsafe()`) get the trailing `_` too.
- `Object.getOwnPropertySymbols(record)` lists present [symbol keys](control-flow.md#symbols) in insertion order. It includes keys set to `undefined` and preserves identity when two symbols have the same description. Reassigning a key keeps its position. Two records of the same type can have different symbol orders. For example, `swap ? { [a]: 1, [b]: 2 } : { [b]: 2, [a]: 1 }` enumerates as `[a, b]` or `[b, a]` according to the chosen branch. Leading spreads and object rest preserve the copied order. Conversion fails when the compiler cannot track the order, including conflicting orders inside a conditional spread, a later spread with uncertain order, or a copy whose later initializer could change the shared source before its positions are read.
- `Object.assign(d, a, b)` as a statement, where all are dictionaries, writes the entries of each in turn.
- `Object.keys`, `Object.values` and `Object.entries` enumerate present named fields in JavaScript creation order. They skip [symbol keys](control-flow.md#symbols), including when the record has only symbol keys. The argument runs once, including any effects in symbol initializers. For example, given `const key = Symbol(); const row = { b: 2, [key]: 'hidden', a: 1 };`, `Object.entries(row)` returns `[['b', 2], ['a', 1]]`. Each object keeps its own order, even when two literals of the same type list fields differently. Spreads and object rest preserve that order: a key stays where it was first written, whichever spread brought it. Adding an optional named field to a shared record places it last. Updating an existing field keeps its position. `delete item.note` and `delete item[key]` (a key typed as a union of field names) remove an optional field as statements: it is then missing for `in`, `Object.keys`, spreads and `JSON.stringify`, and writing it again places it last. `Object.assign(item, { note: 'x', [key]: value })` as a statement assigns an object literal's properties in order, after all its values ran; a computed key is a `const`, and one that names several fields gives a branch per key (up to 16). Other sources of `Object.assign` into a record fail at conversion. A later spread that only brings keys the object already has (`{ ...item, ...patch }`, `{ a: 1, b: 2, ...options }`) keeps the order too. Values and entries also need a supported array element type; arrays, dictionaries, `Map`s and `Set`s the object holds are listed as [shared handles](sharing.md).
- TypeScript types the values that `Object.values(x)` and `Object.entries(x)` give for an interface `any`. They have the declared types of its properties here, so `Object.values(slots ?? {}).flatMap(slot => slot.items)` compiles, and the values are the object's own, not copies.
- `Object.fromEntries(Object.entries(slots).map(([key, item]) => [key, change(item)])) as Slots` of an object of declared properties of one type, taken for that type again, is a copy with its own properties changed in their order. Every value is read before the callback first runs. A property that may hold `undefined` where the callback needs a value is an error, as `Object.entries` can give it: declare the project with `exactOptionalPropertyTypes`, or test it.
- Numeric literal fields and quoted digit strings are supported. Canonical array indices from `0` to `4294967294` come first in ascending order, even when added later. For example, `Object.keys` on a record created as `{ z: 1, 10: 2, '01': 3, 2: 4, '4294967295': 5 }` returns `['2', '10', 'z', '01', '4294967295']`. The same order applies to values, entries and `JSON.stringify`.
- `Object.assign({}, a, b)` and `Object.assign({ retries: 3 }, options)` used as a value are the new object `{ ...a, ...b }` and `{ retries: 3, ...options }`.
- `const { a, b = 1 } = record ?? {}` of a name that may hold `undefined` or `null` gives `undefined` (or the default) for each field of a missing record. Nested patterns and rest elements there, and defaults of a field that may be `null`, fail at conversion.
- `const { a, b: c, d = 1, e: { f } } = record` destructures fields, with defaults (taken when the field is `undefined`) and nested patterns; object rest (`...rest`) is a new record of the remaining fields (a shallow copy, as JavaScript makes). Class instances destructure the same way in functions, `for...of` heads and parameters (`const { name, area } = shape`), each field or getter read in order (not in a parameter of a generator, or before a parameter whose default runs code); a `for...of` head also takes object patterns inside a `Map` entry (`for (const [id, { score = 0 }] of players)`).
- A `const` local bound to an array or typed array read from a record (`const xs = r.xs`, `const { xs } = r`) owns a copy: neither the record nor the local may change, so the copy cannot be told apart from the shared array, and changing the local (`push`, element writes, `sort`, `fill`, passing it to a function that changes it) fails at conversion; `let` destructuring of a collection field fails.
- Destructuring a record nothing else holds, such as a call's result or an awaited value (`const { done, value } = await reader.read()`, `const { items, tags } = make()`), moves its array, typed array, Map and Set fields into the bindings, also when a field is optional. Records never change their collections, so while the bindings do not change them either (they can be read, passed, stored and reassigned with `let`), holding them alone reads as sharing them. Changing such a binding in place, and binding one field twice, fail at conversion.
- The values of a literal run in source order, also those of a conditional spread (`...(on ? { b: g() } : {})`). Two literals of one conditional spread that compute the same properties in different orders fail at conversion.
- `record[key]` where the key's type is a union of the record's field names (`TABLE[key]` with `key: keyof typeof TABLE` over an `as const` object) reads the field the key names. A key the program only claims to be one (`name as keyof T`, `Object.keys(row) as (keyof T)[]`) and that names no field of the type stops the program.
- `Pick<Service, 'flush' | 'dirty'>` naming a method or accessor of a class of the program is an instance of that class, the same object; of an interface it is a record of the members named, methods included. An object literal given where a `Pick` of such a class is expected fails at conversion.
- `{ b: 6, ...source }` keeps the `6` where `source` has no `b`, and takes `null` or `undefined` where it has one.
- A union of object types is one record holding every member's fields; a field only some members have is optional in it, and missing where the value is of another member. Members are told apart by a string, number or boolean literal property (see [Values and control flow](control-flow.md#locals-and-statements)) or, without one, by `in` (`'radius' in shape`); `Object.keys`, `values` and `entries`, `JSON.stringify` and console output show only the fields the value has. A value of one member (`const circle: Circle`) can be given where the union is expected. The union is held as [objects](#unions-whose-objects-change) instead where the program changes its objects, passes a narrowed one as the member's own type, or where two members give a field types that fit no one field. A member may be an intersection of object types, as TypeScript distributes `(A | B) & { sourceXml?: string }`. `T | undefined` holds the same record as `T`, and a member that a narrowing predicate gives (`effects.find(e => e.kind === 'alpha')`) is a value of the union's record.

### Properties beyond the declared type

An object keeps the properties it has beyond the type it is used as, and the program sees them through the narrower type where JavaScript shows them: `JSON.stringify`, `Object.keys`, `Object.values` and `Object.entries`, `in` and `Object.hasOwn`, spreads, object rest, console output and conversion to a dynamic value.

```ts
type Point = { x: number };
function make(): Point { const p = { x: 1, label: 'a' }; return p; }
JSON.stringify(make());          // {"x":1,"label":"a"}
JSON.stringify({ ...make(), y: 2 }); // {"x":1,"label":"a","y":2}
```

The record of the narrower type then carries the property as a further optional field, which its Rust struct shows. A record whose extra properties nothing observes has its declared fields only. These cases fail at conversion: comparing such objects with `util.isDeepStrictEqual`, `Object.values` where the property's type does not fit the result's element type or may be `null` or `undefined`, a spread that would replace an earlier property with a value of another type, and properties of different types in different objects that no supported union holds.

### Optional fields and spreads

`{ ...(options ?? {}), id }` and `{ ...(options || {}), id }` convert as `{ ...options, id }`: spreading an object that is not there copies nothing.

A spread skips a missing field and copies an explicit `undefined`. The compiler checks how each field is initialized across modules, package units and module constants. If a program needs to distinguish the two states, the generated Rust record carries a boolean alongside the optional value. This also works across packages with different `exactOptionalPropertyTypes` settings. A literal spread into another (`{ ...{ a, b }, c }`) lists its properties there. The source is any expression that gives a record, such as a call, at any position of the literal: the properties and spreads run in the order they are written, each once, also when a later one replaces its value. A source that may be `undefined` or `null` (`{ ...defaults, ...options.style }`) copies nothing when it is. The keys are in JavaScript's order, also where conditional, optional or later spreads bring keys the types do not fix: the object then carries the position of each. A field that a later property of the literal replaces is not copied, so the replacement may have another type (`{ ...state, seen: [...state.seen] }` turns a Map field into an array of entries).

A function that copies an object without the properties that are `undefined` (a `for...in`, `Object.keys` or `Object.entries` loop, or `Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined))`) is written as a conditional spread per property where a call passes an object literal, so the copy shares the literal's arrays and objects. Passed any other object, it copies through [dynamic values](dynamic-values.md).

```ts
type Options = { count?: number | undefined };
function merge(patch: Options): Options {
  const defaults: Options = { count: 4 };
  return { ...defaults, ...patch };
}
merge({});                   // { count: 4 }
merge({ count: undefined }); // { count: undefined }
```

`Object.hasOwn`, `Object.prototype.hasOwnProperty.call`, `in` and enumeration observe the difference. For example, `Object.keys({ count: undefined })` includes `"count"`. A required property such as `count: number | undefined` is always present. For a shared mutable record, the compiler tracks the insertion order of optional fields under the same lock as writes. Reassigning a field leaves its position unchanged.


## Records whose fields change

Records whose fields code changes (`name.localSheet = itab - 1`, `group.count++`, `group.titles.push(t)`, `target.titles = [...]`, `ctx.map.set(k, v)`, anywhere in the program) are objects with identity instead of values: JavaScript shares an object with every reference to it, so a copy would show. Such a record lowers like a class without methods (a shared `Arc<RwLock<..>>` handle, see [Classes](./classes.md)): its object literals create objects, every reference (locals, parameters, array elements, Map values, fields of other records) aliases the object, `===` compares identity, and its fields are read, written, incremented and changed in place under the object's lock (also through a literal key, `info['name'] = s`, or a key typed as a union of field names of one type, `p[key] = v`), with the class field rules (a collection field read that the surrounding statement may change, or that is stored or returned, fails at conversion).

Spreading such an object copies the fields present at that point, and the copy shares its arrays, dictionaries, Maps, Sets and objects, as in JavaScript (the collections become [shared](sharing.md)). Destructuring reads its fields; a `const` binding of a collection field is a plain copy when nothing in its scope can change that field (see [Shared collections](sharing.md#copies-that-need-no-handle)) and otherwise shares it too. Tuples, module data computed while converting and records converted from class instances cannot change; changing them fails at conversion. (Where module data would hold a copy of an object whose fields change, such as a list built from a module constant that a function updates, the module code runs in [`init()`](module-data.md#module-code-that-runs-in-init) instead, which shares the object as JavaScript does.) A field of an optional object changes in place once the checker proves it present (`if (previous) previous.items.push(x)`). `o.f ??= v`, `o.f ||= v` and `o.f &&= v` conditionally update a field of such an object (or of a class instance) held by a name with short-circuiting, also as a value (`const b = (o.f ??= {})`, `(o.f ??= {})[key] = x`).

A record whose fields hold records of its own type, directly or through other records (`interface Node { l?: Node; r?: Node }`), is such an object as well, since a Rust struct cannot contain itself.

`JSON.stringify`, `console.log` and `util.inspect` write such an object's fields in the order it holds them (a property added later goes last), with the shared arrays, dictionaries, Maps and Sets it holds. `util.inspect` shows an object holding itself as Node.js does (`<ref *1>`, `[Circular *1]`). `JSON.stringify` of a circular structure throws V8's `TypeError`, with its path from the object that starts the circle, as for [a dynamic value](dynamic-values.md); a program without a `try` statement stops there. Converting one to a dynamic value fails at conversion.

## Unions whose objects change

A union of object types (`type Block = Paragraph | Table`) is one record, a value, while nothing changes its objects. Each member is an object with identity instead, of a class of its own under one root, where the program

- writes a field of one, through the union or through a narrowed member (`if (block.type === 'table') block.look = {}`), or changes an array one holds,
- passes or stores a narrowed value as the member's own type (`function render(p: Paragraph)`),
- or has members that give one field types no single field can hold (`ref?: RefSpec` in one and `ref: StructuredRef` in another), or a union of several object types with primitives and arrays (`string | number | { error: string } | Block[]`).

```ts
type Block = { type: 'text'; id: string; runs: string[] } | { type: 'table'; id: string; rows: Block[][]; look?: string };

export function rename(blocks: Block[]): void {
  for (const block of blocks) {
    block.id += '!';
    if (block.type === 'text') block.runs.push('.');
    else block.rows.forEach(rename);
  }
}
```

A member can hold the union again, unions that share a member are one, and an object type with the same fields as a member (`{ ...block }`) makes objects of it. Reads, writes, destructuring, `in` with a literal key, `Object.keys`, `values` and `entries`, spreads (`{ ...block, id }` makes an object of the member the source is), `JSON.stringify`, `structuredClone` and console output follow the member the object is. A property that members give different types reads as the union of them.

A key that names one of several properties reads and writes them where every member has each with one type (`block[SIDE[edge]]`). `delete block.look` deletes an optional property of the members that declare it. Several such objects can be spread in one literal (`{ ...base, ...own }`), also one that may be `undefined`; the literal is then made for each combination of their members, up to 16. An object given as a `Pick`, `Omit` or `Partial` of its type stays the same object, and `structuredClone` copies objects of a union as the members they are.

`const view = item as unknown as Record<string, unknown>` of a record or of a member of such a union is the object itself where every use reads or writes a property its type declares, by name or by a key of known names (`for (const key of KEYS) if (from[key] !== undefined) to[key] = from[key];`): the statement is compiled once for each name (up to 64). Any other use makes it a [dynamic value](dynamic-values.md#objects-of-the-program), which members of a union cannot become.

An object keeps the properties it was made with, whatever TypeScript takes it for. A type guard (`(o: More | Limits): o is Limits => 'max' in o` is false for `{}`, whichever member that was made as), a type assertion, a changed discriminant, or an array or function seen as one of the wider type can give an object of one member where another is expected: reading a property it lacks gives `undefined`, and writing one adds it. An object of a member can also be given where an object type it extends is expected (`function parse(options: Parse)` given a `More`), and stays the same object.

Object rest (`const { id, ...rest } = block`) gives an object of the remaining properties of the member the source is, which can be asserted to be of the union again (`rest as Block`) or spread into one.

A type assertion to a member (`line as Extract<Piece, { kind: 'line' }>`) whose object may be of another one is tested when it runs, where the program then reads a property that other member lacks: the program stops if the object is of another member, as it does for a failed non-null assertion (Node.js continues with `undefined`).

Fail at conversion: reading a property that the member TypeScript sees always has from an object that may be of a member without it, because of a type guard, a changed discriminant, or an assertion that a `catch` clause could see fail (the message names it), reading one it never has (`picture?: never`) from an object that may have it all the same, and an object of it held by a value that becomes dynamic (`unknown`).

## Object literals with getters and setters

An object literal with a `get` or `set` accessor is one object with identity, in a function or at module level. So is one whose methods use `this` where `JSON.stringify` or a console method is given the object (directly or in an array), where one of those methods is `toString`, `toJSON` or `valueOf`, or in a generic function whose type parameters they name (other [methods using `this`](./functions.md#owned-function-values) are closures over their object):

```ts
interface Cart { items: number[]; readonly total: number; add(n: number): void }
function createCart(): Cart {
  return {
    items: [],
    get total() { return this.items.reduce((a, b) => a + b, 0); },
    add(n) { this.items.push(n); },
  };
}
```

It compiles as a [class](./classes.md) of one object, so `this`, `return this`, captured variables, aliasing, `===`, `Map` keys and `Set` members work as for class instances, and the property values are evaluated in the literal's order. An interface or object type alias that names such objects, where the literal is written or where its value goes, becomes [the union of their classes](./classes.md#unions-of-classes); its other literals become objects of classes too. An interface can extend other interfaces, the literal can be asserted as it (`as Cart`), and an object type written for a parameter, variable or result (`(o: { total: number })`) works as a named one does.

A literal in a generic function whose members name its type parameters is a generic class, and a generic interface naming it (`function createStack<T>(): Stack<T>`) is that class. It can read the factory's locals that never change, and changes a `let` only it uses (`let value = initial;` read and written by its getter and setter).

The literal can spread an object whose keys the program fixes: a constant written as an object literal of data properties (`{ ...defaults, get total() { ... } }`), or a parameter every call gives such objects with the same keys in the same order. Its keys are those Node.js gives (V8 defines the accessors written after a leading spread after the other properties there). A key can be computed from a constant string (`[KEY]: 0`), and `for (const key in object)` visits the keys.

The object stays a plain object: every property is its own, in the literal's order. `Object.keys` lists them all; `Object.values`, `Object.entries` and `JSON.stringify` call the getters (`JSON.stringify` leaves methods out and calls `toJSON`); `console.log` and `util.inspect` show `[Getter]`, `[Setter]`, `[Getter/Setter]` and `[Function: name]`; `in` and `Object.hasOwn` find every property; and `...cart` or `const { total, ...rest } = cart` of a variable holding an object with only data and getters copies the values the getters return.

These fail at conversion:

- other spreads (conditional ones, of a parameter some call gives other keys, of an object with methods), and computed keys that are not a constant string or a constant naming several of the record's properties, symbol keys among them;
- a generic literal reading a local that changes and other code uses, and a generic interface naming two literals;
- copying its methods or a setter without a getter (a spread, `Object.values`), and storing an object with accessors or methods in a dynamic value (`unknown` in an array, say);
- deep equality (`util.isDeepStrictEqual`, `assert.deepStrictEqual`) and `structuredClone`;
- console output of a module constant whose getter takes the place of a property it spreads (`{ ...base, get id() { ... } }` where `base` has `id`), and `%j` or `console.table` of one with getters, `%o` or `showHidden` of one with methods, and `JSON.stringify` of one whose getter can throw.

## Tuples

- A tuple of one element type (`readonly [number, number]`, also with element names) is an array of that type. An element is written at a literal index (`pair[0] += 1`), and every name of the tuple sees it.
- A tuple of different element types (`[string, number]`) is a record with fields `_0`, `_1`, ... (immutable, like other records). Where the program writes an element of a tuple with those element types (`entry[1] += 2`, `entry[0]++`), such tuples are [arrays](arrays.md) of the union of their element types instead, and every name of one sees the write.
- A tuple of required elements can be given where a tuple with optional or rest elements is expected (`[number, number]` as `[number, number?]`); it is then held as that array, so both names see writes.
- Tuple literals, `as const` tuples, reads by a literal index of a required element (typed exactly, not optional), the `length` of a tuple of fixed length, and destructuring in declarations (also a rest element, `const [head, ...tail] = row`) and `for (const [a, b] of pairs)` are supported.
- An `as const` array of object literals (also frozen with `Object.freeze`) is an array of one record type holding every element's fields, so `find`, `map`, `for...of`, an index and a pattern all give that record (`STYLES.find(item => item.label === name)`).
- Reads by a computed index of a tuple of mixed required elements and `pop` of such a tuple fail at conversion. `for (let [a, b] of pairs)` gives each turn bindings of its own. A `for...of` head assigning existing names (`for ([k, v] of pairs)`) and destructuring assignments (`[a, b] = pair`) are supported (see [Values and control flow](control-flow.md#locals-and-statements)).

### Optional and rest elements

A tuple with optional elements (`[start: number, end?: number]`), a tuple with a rest element beside other types (`[string, ...number[]]`) and a union of tuples of different shapes (`[ok: true, value: number] | [ok: false, error: string]`), `readonly` or not, is an [array](arrays.md) of the union of its element types. So it behaves as in JavaScript: its `length` counts the elements it has, an element it lacks differs from one holding `undefined` (in `length`, `JSON.stringify` and printing), and aliases see its writes.

- Reads by a literal index, destructuring (with defaults, holes, rest and nested patterns, in declarations, parameters, callbacks and `for...of`) and narrowing by a discriminating element take the type TypeScript gives each position.
- `length`, `for...of`, `includes`, `indexOf`, `map`, `filter`, `find`, `join`, `String`, `JSON.stringify`, `console.log`, spreads into arrays, and spreads into parameters (positions past the end are passed as `undefined`, which defaults take) work as they do on arrays.
- They can be parameters (also `...args: [name: string, count?: number]`), results, locals, fields, and elements of arrays and `Map` values.
- An element is written at a literal index no further than the required elements (`p[1] = 2` of `[string, number?]`); a compound assignment, `++` or `--` of one works where its value is not used and the tuple is a name or a property (`p[0] += 1;`). A tuple of one element type can also `push` and `unshift`.
- A tuple with a rest element spreads into parameters before a rest parameter (`emit(...entry)` for `emit(level, message, ...tags)`), when its required elements fill them.
- Elements are numbers, strings, booleans, `bigint`s and other types a [union](dynamic-values.md) can hold, or all of one type.

Fails at conversion: `pop`, `shift`, `splice`, `sort`, `reverse`, `fill`, `copyWithin`, setting `length` and `delete` (also `push` and `unshift` of mixed elements), which would move elements away from their positions' types; writes at a computed index or further along; a compound assignment of a tuple element whose value is used (`const n = p[0]++`); passing one where an array another function could change is expected (`(string | number)[]`: declare it `readonly`, or pass `[...tuple]`); a default for an element that may be `null`; and a spread of a tuple with a rest element into parameters before a rest parameter when its required elements do not fill them, or when it is not a name or a property.

## Dictionaries

A `for…in` loop over a dictionary field such as `this.entries` snapshots the keys, then checks each key before entering the body. Deleting an unvisited entry skips it. New keys are not added to the current iteration. The field must remain bound to the same dictionary.

`delete dictionary.key` is `delete dictionary['key']`.

For a dictionary or `Map` storing `T | null`, a missing key reads as `undefined`. A key set to `null` still exists and reads as `null`. Strict comparisons and string conversion distinguish these cases.

`Record<string, T>` dictionaries keep JavaScript property order (array-index keys ascending, then insertion order). Array-index keys (`"0"` to `"4294967294"`) are kept apart, ordered by number, so writing or reading one by a number (`list[i] = node`) formats no string.

- `Record<number, T>` (and `{ [key: number]: T }`) is the same dictionary, read and written with the number converted to a property name as JavaScript does (`d[-0]` is `d['0']`, `d[0.1 + 0.2]` is `d['0.30000000000000004']`, numeric literal keys such as `0x10` are `'16'`).
- `Record<string, X> & { key?: Y }`, where `Y` is one of the dictionary's value types, is the dictionary: `props.key` reads the entry as `Y`, and a value of another type stops the program. `const { key, ...rest } = props` copies the other entries.
- An entry may be missing whatever its type says (`{} as Record<Day, string[]>` has no key yet). A test or a fallback sees that: `if (!groups[day]) groups[day] = []`, `groups[day] || []`, `groups[day] === undefined`, `typeof groups[day]`. Anything else that reads a missing entry TypeScript calls present stops the program.
- Entries take compound assignments, increments and logical assignments as statements (`counts[word]! += 1`, `totals.all!++`, `groups[key] ??= 0`), wherever the dictionary is held (a local, a field, module state, or a [shared handle](sharing.md)). As in JavaScript, the key runs once, the entry is read, then the value runs (only when a logical assignment assigns) and the entry is written; a missing entry reads as `undefined` (`NaN` in arithmetic). Elements of number and string arrays held in class fields take the same compound writes. Where the dictionary's field or module `let` is assigned somewhere outside its constructor, the key and value must not run code. Element writes of array fields (`this.todos[i] = todo`, of records, arrays or class instances too) follow the same rule: their index and value may call functions where the field is never assigned outside its constructor. `??=` and `||=` also work as values where the target is read without running code (a name, or properties and elements with names or literals as keys, no accessor): `(groups[key] ??= []).push(x)`, `const list = (cache.list ||= [])` and `return (memo[n] ??= []);`.
- `Record<symbol, T>` and `{ [key: symbol]: T }` hold only [symbol](control-flow.md#symbols) properties. Use computed literals such as `{ [Symbol.for(name)]: value }`, indexed reads and assignments, `delete d[key]` as a statement, `key in d`, `Object.hasOwn(d, key)` or `Object.prototype.hasOwnProperty.call(d, key)`. Missing keys read as `undefined`. `Object.getOwnPropertySymbols(d)` lists the keys in insertion order. `Object.keys(d)` returns an empty array and `JSON.stringify(d)` returns `"{}"`.
- A record can combine named fields with one open symbol index, for example `type Row = { title: string; [key: symbol]: number }` or `{ title: string } & Record<symbol, number>`. You can initialize it with `const row: Row = { title: 'one', [key]: 1 }`. Aliases see symbol insertions, replacements and deletions. Replacing a value keeps its position. Deleting and reinserting the key moves it to the end. Membership tests distinguish a missing property from a present `undefined`.
- Entries of a dictionary held by a local, module state or a field take `??=`, `||=` and `&&=`, as statements or as the value of a declaration, a `return`, a concise arrow body, or the first thing a call statement evaluates (`log(String(memo[k] ??= 4))`), also awaited (`return await (cache[id] ??= load(id))`), so a memo of promises works: the key runs once, the entry is read, and the value runs and is stored only when the assignment assigns. The same operators give values for locals, module state and fields anywhere (`const p = (pending ??= load())`).
- Entries of these records and of symbol dictionaries take compound assignment statements such as `row[key]! += 2`, `row[key]!++` and `row[key] ??= 0`, which evaluate the receiver and key once, and give their values to a declaration, an assignment or a `return` (`const old = row[key]!++`; see [Symbols](control-flow.md#symbols)).
- An entry holding an array can be changed in place: `row[key]!.push(x)`, `.pop()`, `.shift()`, `.unshift(x)`, `.splice(...)`, as a statement or a value. Every other reference to that array sees the change, as in `row[key] = shared; row[key]!.push(1)`. The receiver, the key and the entry are read before the arguments run. A missing entry throws a `TypeError` inside a `try` block with a `catch` clause and otherwise ends the program, like other [non-null assertions](control-flow.md#non-null-assertions).
- On these records, `Object.keys`, `Object.values`, `Object.entries` and supported `JSON.stringify` calls see only named fields. `JSON.stringify` of an object whose fields change writes its named fields. The same type can declare symbol fields, for example `type Tagged = { title: string; [tag]: number; [key: symbol]: number }`. The declared value type must match the index value type, allowing an optional property to be absent, or be one member or a narrower union of the members of a union index value type. For example, `{ [tag]: number; [key: symbol]: number | string }` stores `row[tag]` in the index and reads it back as a number, and `[tag]: number | boolean` under `[key: symbol]: number | string | boolean` reads it back as a number or a boolean.
- A spread into a record with an open symbol index copies the entries at that point in evaluation. For example, `const copy: Tagged = { ...first, [tag]: 2, ...(useSecond ? second : {}) }` evaluates the test once and copies `second` only when selected. Each key keeps its first position and its last assigned value. Replacing or deleting a source property later leaves the copy alone. Multiple sources can include standalone symbol dictionaries with the same index value type.
- Object rest such as `const { [tag]: value, ...rest } = row` copies all other entries in order. Computed keys run once. When no named fields remain, rest can produce a standalone symbol dictionary.
- Spread and rest are shallow. Named fields and symbol entries can hold shareable arrays, typed arrays, dictionaries, Maps and Sets. For example, after `const copy: Row = { ...row }`, `copy.items.push(1)` also updates `row.items`. Replacing `copy.items` gives the copy its own value. The same rule applies to a collection read through `copy[key]`.
- Use matching symbol index value types. A field introduced by a conditional literal spread needs to be optional or already initialized. A conditional choice between two records of the same type can also initialize required fields.
- A fresh record with an open symbol index holding primitive values can become a [dynamic object](dynamic-values.md#records-as-dynamic-values), including inside plain object and array literals. Local `const` bindings initialized with a literal and their `const` aliases can stay live as typed views. Changes through any view preserve symbol identities, insertion order and present `undefined` values. Collection-valued symbol entries are unsupported in this conversion.
- Reading an inherited `Object.prototype` name panics.
- `Object.create(null)` typed as a dictionary is an empty one. Typed as a tree of objects (`interface Tree { [name: string]: Tree | string }`) or `any` it is a [dynamic object](dynamic-values.md) without a prototype: `__proto__` and `constructor` are ordinary keys, `toString` is missing, converting it to a string throws and `console.log` shows `[Object: null prototype]`.
- A standalone symbol dictionary can combine spreads with computed entries, such as `{ ...first, [key]: value, ...second }`. Sources must be symbol dictionaries with the same value type. The copy preserves symbol identity, insertion order and references to nested collections.
- `Record<K, V>` (also `Readonly<...>`) keyed by a union of string literals whose keys or values a struct cannot hold (`'SHA-1'`, function values) is a dictionary in which every key of the union is present: reading it by a key of the union gives the value itself, and module data can hold such tables of `fn` pointers (`TABLE[name](data)`).
- Module data may spread dictionaries (`{ ...CORE, ...EXTENDED }`); it is computed at compile time.
- A dictionary that may be `undefined` or `null` can be spread into a dictionary (`{ ...choices }`): it adds nothing where it is missing.
- Arrays held in dictionaries and Maps can be changed through their entries: `d[key]!.push(x)`, `d.key!.pop()`, `map.get(key)!.push(x)`. Every other reference to the array sees the change.
- `Object.keys`, `Object.values` and `Object.entries` (`[key, value]` pairs) of a dictionary list its properties in that order. `Object.fromEntries(entries)` builds a dictionary from `[string, value]` pairs, `Object.assign({}, ...dicts)` merges dictionaries of the same value type, and `Object.groupBy(items, keySelector)` groups an iterable into a dictionary of arrays.
- `Object.hasOwn(dict, key)` tests for an own key; `key in dict` also finds the names every object inherits from `Object.prototype`.
- `Object.prototype.hasOwnProperty.call(x, k)` works on dictionaries, array-like indexes and records.
- `delete dict[k]` on a dictionary local or field removes the key, so a later write re-adds it last, as JavaScript orders it. As a value (`return k in held && delete held[k]`) it is `true`. `delete` of an object's optional property is a statement only.
- A `Record<string, T>` can be given where a `Record<string, T | undefined>` is expected, and the other way round: both are then one `Dict<T>`, and a missing key reads as `undefined`. Storing `undefined` under a key of such a dictionary fails at conversion.
- `for (const key in dict)` visits the keys present when the loop starts, in JavaScript's order, skipping a key deleted before the loop reaches it.

## `Map` and `Set`

`Map<K, V>`, `ReadonlyMap`, `Set<K>` and `ReadonlySet` support number, string, boolean and symbol keys, unions of numbers, strings and booleans (also where `undefined` or `null` is a member: `Map<string | number, V>`, `Set<boolean | null>`), unions of those with one object type (`Set<Part | string>`), objects (class instances, [classes](classes.md#constructor-values), [function values](functions.md#function-identity), records, arrays, dictionaries, Maps, Sets, Dates and `Error`s), with any supported value type. The embedded `__tsr_map` runtime preserves insertion order and uses SameValueZero equality. NaN is one key, `-0` is stored as `+0`, and symbols, class instances and classes compare by identity: an object key is hashed by its address, which stays unique while the map holds it, so maps with primitive keys pay nothing for it. A record type used as a key has identity (like a [record whose fields change](#records-whose-fields-change)), and an array, dictionary, Map or Set used as one makes its kind a [shared handle](sharing.md). The cycle collector follows object keys as it follows values. Re-setting a key keeps its position and delete-then-add moves it to the end.

The same identity decides `===`, `!==`, `includes`, `indexOf` and `lastIndexOf`: two structurally equal records are two objects, and one record reached by two names is one. A record type gets identity where the program uses it (also where only a generic function's instance or a generic class does), as a key, in a comparison of two objects or in a search, and its objects are then shared handles everywhere. An `Error` is one object however it is reached, including an instance of a class extending `Error` held as `Error`. An object is compared as the record type it was made as: passing a `User` where a `Named` with identity is expected would need a second object, so it fails at conversion.

Supported:

- `new Map()`, `new Map([[k, v], ...])`, `new Map(map)`, `new Set()`, `new Set(iterable)`.
- `new Map(pairs)` also takes an array of `[key, value]` tuples (for example `new Map(NAMES.map((name) => [name.toLowerCase(), name]))`), including in module data, where `map`, `filter`, `flatMap` and similar array and string methods over other data are allowed. Pairs whose types differ from the Map fail at conversion.
- `(useIds ? ids : names).has(key)`: a collection chosen by a condition, for a call or `size`.
- `get`, `has`, `size`, `set`/`add` (statements, chainable), `delete`, `clear`.
- ES2025 `Set` methods: `union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`, `isSupersetOf` and `isDisjointFrom`, and `Map.groupBy(items, keySelector)`.
- `for (const [k, v] of map)`, `for (const pair of map)`, `keys()`/`values()`/`entries()` loops, `for (const v of set)`, `forEach`.
- `map.forEach((value, key, map) => ...)` and `set.forEach((value, key, set) => ...)` pass the collection as the third argument. In a Set, the key and value are the same. The callback can read the collection, including its size and membership.
- `[...map]` and `Array.from(map)` produce fresh `[key, value]` pairs in insertion order. `Array.from(map, ([k, v], i) => ...)` maps those pairs. Spread and `Array.from` also accept Sets and the collections' keys, values and entries.

Like arrays, a local owns its collection, parameters borrow it (`&mut` when the function changes it) and module-level collections are read-only data; a kind of collection the program aliases and changes is a [shared handle](sharing.md).

### The grouping idiom

`const list = m.get(k) ?? []; list.push(x); m.set(k, list);` (also with `new Map()` or `new Set()` as the fallback) changes a copy that the `set` stores back. It is accepted only when:

- `m` is a local, and `k` is a `const` name or a property chain on one;
- the statements in between use `list` only through its members and `for...of`, mention neither `m` nor any other function, write no property and cannot leave early;
- `list` is not used after the `set`;

so nothing can observe that JavaScript changed the stored array itself.

### Not supported

A collection a loop or callback changes while iterating it is a [shared handle](sharing.md#representation), read live as JavaScript reads it. Keys that are tuples of mixed types, unions of record types, unions of objects and primitives, unions holding `bigint` or symbols, `object` or `unknown` values, regular expressions, promises or typed arrays fail at conversion, as do `Error` keys and targets of the [weak collections](#weak-collections-and-references). Printing a Map or Set whose keys are classes fails too (Node.js prints `[class Dog]`). Stored [iterators](generators.md) require a collection that stays unchanged. A Map or Set type with an unsupported key or value names it in the error.

## Weak collections and references

`WeakMap`, `WeakSet`, `WeakRef` and `FinalizationRegistry` work on objects with identity: class instances, and object types (interfaces, type aliases) used as their keys or targets, which become objects with identity as [records whose fields change](#records-whose-fields-change) do, and arrays, which become [shared handles](sharing.md). Each is itself an object (a shared handle, `self::__tsr_weak::*`): copies alias it, `===` compares identity, and it may be a local, a field, module data (`const cache = new WeakMap<Node, Layout>()`), an array element or a value of another collection.

- `new WeakMap()`, `map.get(key)`, `map.has(key)`, `map.set(key, value)` (chainable), `map.delete(key)`; `new WeakSet()`, `add` (chainable), `has`, `delete`. `new WeakMap([[key, value], ..])` and `new WeakSet([key, ..])` take an array literal of entries: every entry is evaluated, then they are added in order (a repeated key keeps the last value). Both also take entries built elsewhere (`new WeakMap(pairs)`, `new WeakSet(nodes)`, or from a `Map` or `Set`) of object keys, not symbol ones. Keys compare by identity (the object's address, which no other object can take while the entry exists). An entry holds its key weakly: when the last handle to the key goes, the entry's value is dropped the next time the collection grows past twice its size at its last sweep. Weak collections cannot be iterated or sized, so this is unobservable.
- `new WeakRef(target)`, `ref.deref()`. `deref()` returns the target while any handle to it exists, and also until the end of the current job when the WeakRef was made or dereferenced in it (the specification's kept objects, released after each microtask checkpoint of the event loop; code that never runs the event loop keeps them).
- `new FinalizationRegistry(cleanup)`, `registry.register(target, held)` (a statement), `registry.register(target, held, token)`, `registry.unregister(token)`. After a microtask checkpoint finds a registered target dead, the cleanup runs with its held value as a host task of the event loop, before timers that are not yet due; it never runs inside synchronous code. An exception it throws is uncaught (the program panics, as Node exits). A registry belongs to the thread that made it, and only that thread's event loop runs its cleanups; without an event loop they never run, which JavaScript also allows.

JavaScript leaves the timing of collection to the engine, and compiled code differs from V8 there: an object dies as soon as its last handle goes (reference counting; a reference cycle when the cycle collector reclaims it), while V8 collects at a time of its choosing and may never run a cleanup. So after the job that last kept it, `deref()` returns `undefined` and a cleanup runs promptly in compiled code where Node usually still returns the target and runs the cleanup later or not at all. A value held by a `WeakMap` entry keeps its key alive if it refers back to it (JavaScript's ephemerons would not); nothing can observe that except a `WeakRef` or registry on the key.

`Map<object, V>` and `Set<object>` take objects of any kind as keys too: class instances, records, arrays, dictionaries, `Map`s, `Set`s, and dynamic values holding an object. Records and collections used so get an identity, as for `WeakMap`. The Map can be copied, iterated in order, shared and cleared. A key read back from it (`for (const [key, value] of map)`, `forEach`, `keys()`) is known by its identity alone: it can be compared with `===`, tested with `typeof`, and given to such a Map or Set; keeping it in an array or a variable of type `object` fails at conversion. A primitive that a cast passes off as an object stops the program.

`WeakMap<object, V>` and `WeakSet<object>` take any object with identity as a key: instances of different classes and records with identity share one map. A function parameter typed `object` (or `object | undefined`) takes the type of each call's argument, as a type parameter does (`function envOf(target: object | undefined)` is compiled once for each class it is called with); given anything else (`undefined` alone, a dynamic value), and in a method, it takes a [dynamic value](dynamic-values.md).

A dynamic value is a key of `WeakMap<object, V>` and `WeakSet<object>` by the identity of what it holds: a plain object, an array, an object of the program (the same key as through its static type), an `Error` or a `Date` (kept alive by its entry). One holding a primitive is never found, and adding it throws V8's `TypeError`. Object types that are dynamic values themselves (`{ [key: string]: unknown }`) are keys the same way. Arrays, dictionaries, Maps, Sets and typed arrays used as keys become [shared handles](sharing.md). A dynamic value cannot be a `WeakRef` or `FinalizationRegistry` target. A `WeakMap` value may be a function.

A `WeakMap` value may be an array, `Map`, `Set`, dictionary or typed array. When its type is readonly all the way down (`readonly Guide[]`, `ReadonlyMap<string, readonly number[]>`; records inside are fine), neither the map nor its readers can change it, so the copy `get` returns cannot be told from the stored array. A changeable collection (`WeakMap<Node, Node[]>`) becomes a [shared handle](sharing.md), as it does in a `Map`: `map.get(node)!.push(child)` changes the stored array, and a local the program stored with `set` sees the change too.

### Symbol keys and targets

With the TypeScript `ES2023.Collection` library, `WeakMap<symbol, V>`, `WeakSet<symbol>`, `WeakRef<symbol>` and registry targets and unregister tokens accept fresh symbols and well-known symbols such as `Symbol.iterator`. Symbols with identical descriptions remain distinct. A registered symbol from `Symbol.for()` throws a `TypeError` on insertion, reference construction, registration or use as an unregister token. Looking it up with `get` returns `undefined`, and `has` and `delete` return `false`. A registry also rejects a symbol used as both target and held value.

Use `WeakKey` (the TypeScript alias for `object | symbol`) to mix both kinds in one collection or select a target at runtime. More specific unions such as `Box | symbol` also work for classes and records with identity. A mixed key retains the underlying object or symbol identity across function calls, registry tokens and `WeakRef.deref()`. Use `typeof` and `===` to inspect it. For access to class or record fields, keep a reference with the concrete type.

~~~ts
class Box { value = 1; }
export function lookup(useTag: boolean): string {
  const cache = new WeakMap<WeakKey, string>();
  const box = new Box();
  const tag = Symbol('tag');
  cache.set(box, 'object');
  cache.set(tag, 'symbol');
  const ref = new WeakRef<WeakKey>(useTag ? tag : box);
  const key = ref.deref();
  return key === undefined ? 'missing' : cache.get(key) ?? 'missing';
}
~~~

**Symbol lifetime differs from object lifetime.** Compiled code keeps symbol IDs valid for the entire program. A symbol reference continues to return the symbol across jobs. Entries keyed by symbols keep their values until deletion or until the collection is dropped. A registry never schedules cleanup for a symbol target, so its held value remains until unregistration or until the registry is dropped. Node may collect fresh symbols once they become unreachable.

Unsupported cases include a `WeakRef<object>` (`deref()` would have no concrete type), tuples and unions of unrelated object types as keys, held values that are typed arrays (other collections a registry holds become [shared](sharing.md)), symbol keys built from entries that are not an array literal, and `register` used as a value.
