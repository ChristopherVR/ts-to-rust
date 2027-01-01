---
title: Shared collections
---

# Shared collections

Arrays, dictionaries, `Map`s and `Set`s are [values](arrays.md#ownership) in compiled code: a local owns its collection, a parameter borrows it. JavaScript shares a collection with every reference to it instead, so a program in which two references to one collection are alive while one of them changes it, or compares them with `===`, would behave differently with copies. Such collections become **shared handles**, and everything else keeps the owned, copy-free representation.

## Which collections are shared

Sharing is decided for the whole program, per collection kind: the compiler type of the collection, such as `array<f64>` (every `number[]`), `map<text,array<record<Entry>>>`, or `typed<u8>` (every `Uint8Array`).

1. The program is lowered with every collection as a value. Each place where the value model would have to copy a collection JavaScript shares names the kind of that collection: a local that aliases another value (`const aug = onA ? augA : augB`), an array read from a `Map` and then changed (`byEdge.get(i)!.sort(...)`), a collection read from a field and returned or stored, a value read from another collection that changes, a collection that a loop or callback changes while iterating it, and so on.
2. Each kind so named becomes shared, and the program is lowered again, until no more kinds are named (at most eight).
3. A failure that names no kind, or a kind already shared, stands, with its message. When kinds were shared before it, the message also says why each was: often the change to make is at that place.

A program that never aliases a collection it changes is lowered once, exactly as without sharing, so it pays nothing. The analysis is flow-insensitive per kind: once a kind is shared, every collection of that kind is a handle, including ones a finer analysis would prove unshared. That costs a lock per access, never exactness.

Set `TS_TO_RUST_TRACE_SHARING=1` to print each kind the compiler shares and the place that made it share it.

## Representation

A shared collection is an object with one field, `items`, holding the collection: the same `Handle<T>` (`Arc<RwLock<T>>`) as a [class instance](classes.md#representation), so it is `Send + Sync`, copying the handle aliases the collection, and `===` compares identity.

- **Making one.** A new collection (a literal, `new Map()`, a call result, `map`/`filter`/`slice` results) stored where a handle is expected (a local, a field, a `Map` value, an argument, a result) is put in a new handle at that point. A local whose own collection moves into a handle is used no more.
- **In signatures.** A parameter, field or result of a shared kind has the handle type (a `pub type SharedArray1 = Handle<...>` and so on), in exported functions too: a Rust caller makes one with `SharedArray1::of(vec![...])`, passes the handle and sees the callee's changes, as a JavaScript caller does.
- **Changing one.** `push`, `pop`, `shift`, `unshift`, `splice` (every form), `fill`, `copyWithin`, element writes `xs[i] = v` and compound element writes (`+=`, `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `<<=`, `>>=`, `>>>=`, `**=`), `set`, `add`, `delete`, `clear`, keyed writes `d[k] = v`, `delete d[k]`, `sort` and `reverse` change the collection the handle holds, under its lock, after their operands are evaluated; every reference sees the change. A compound write evaluates the array and the index once. `sort`, `reverse`, `fill` and `copyWithin` used as values are the same array (`xs.sort() === xs`). An owned array that uses `shift`, `unshift`, `splice`, `fill` or `copyWithin` makes its kind shared.
- **Inserting elements.** `push` and `unshift` return the new length. Both accept spread arguments, as does `splice` after its start and delete count. Each spread captures its elements before the next argument runs. If an argument throws, earlier side effects remain and the outer call inserts nothing.
- **Sorting.** `sort` and `reverse` operate on a copy and write the result back over the first positions. Sorting uses V8's TimSort and treats a `NaN` comparison result as zero. A comparator may read and change the array. Elements it appends beyond the original length stay after the sorted ones. If it throws, its changes remain and the sort skips the write back. Owned arrays use the same TimSort.
- **Typed arrays.** A `Uint8Array` (or other typed array) two references hold while one writes it is a `SharedTyped` handle. Element writes (including compound writes), `set`, `fill`, `copyWithin`, `sort` (default numeric order or comparator) and `reverse` change it under the lock (`sort`, `reverse`, `fill` and `copyWithin` used as values return the same handle); reads, and arguments of built-in functions, read it in place. A view of shared bytes (`subarray`, or bytes the program writes given where a `Uint8Array` is kept) is exact only while nothing writes them: otherwise it fails at conversion with a hint to copy with `slice`.
- **Module data.** A module-level `const` of a shared kind is a handle created when it is first used; every function that changes it changes the one collection, as in JavaScript.
- **Reading one.** Element and key reads, `length`, `size`, `get`, `has`, `join`, `slice` and similar run on the stored collection under the lock without copying it. Other reads (iteration, callback methods, spreads, built-in functions such as `Array.from`) work on a copy, which is exact only while nothing changes the collection. `new Set(xs)`, `new Map(xs)`, `[...xs]` and `Array.from(xs)`, also of `xs ?? []`, take the copy at once, so the rest of their statement may change it. As for [collection fields](classes.md#collections-in-fields), a read whose surrounding statement (a callback, a spread) may change a collection of the same kind, directly or through any function it calls, fails at conversion, unless it is one of the loops and callback methods below, which read the collection live.
- **As an array of a wider type.** A `number[]` or an array of objects given where a `readonly (number | string)[]` or `readonly (T | undefined)[]` is expected is copied with its items converted. That is exact where no code changes the array while both are in use or compares it by identity; otherwise conversion fails (`expected array<...>`).
- **Iterating one the loop changes.** A loop or callback method over a shared collection that may change collections of its kind (`for (const x of a) b.push(x)` where `b` may be `a`) reads it live, as JavaScript does. The handle is evaluated once, before the loop, and each step reads under the lock:
  - `for...of` over an array, or its `entries()`, `keys()` or `values()`, compares the index with the current length and reads the current element, so elements the body appends are visited and removing earlier ones skips later ones.
  - `for...of` over a `Map` (`[key, value]` entries, `keys()`, `values()`) or a `Set`, and their `forEach`, read the next entry through a cursor. Entries added during the loop are visited and deleted ones are skipped. After `clear`, the loop continues with the entries added next. Re-setting a key keeps its position and changes the value later steps read. While a cursor is open, deleted entries are not compacted.
  - `forEach`, `filter`, `some`, `every`, `reduce`, `reduceRight` and `flatMap` of an array read the length once, then each element when its turn comes, skipping indices the array no longer has, as the specification's `HasProperty` check does.

  - `map`, `find`, `findIndex`, `findLast` and `findLastIndex` read the length once and each element when its turn comes, without skipping: `map` leaves a hole in its result for each index the array no longer has, which a local it initializes can hold ([holes](arrays.md#holes)). Used in any other place (returned, a property, an argument), the result cannot hold them: a callback that adds or replaces elements gives JavaScript's result, and one that removed elements `map` has yet to reach stops the program with `the callback of map removed elements of the array it reads`; the find family passes `undefined` for a removed element, which a callback whose element parameter accepts it receives (`(x: number | undefined) => ...`). Any other callback stops the program there; inside `try` with `catch`, a callback written in the call must accept it.
  - A callback that changes the array can take it as its third argument when a `const` local names the array: the argument is the same handle, so reads through it are live too.

  A whole `Map` entry bound to one name (`for (const entry of map)`) and `for (const entry of set.entries())` read live too, each step giving a new pair. A `const` local holding a new collection that is only read, changed through its own name, returned or passed to parameters that only read it, is checked more precisely: only changes made through that name count.

A callback that runs later (`then`, `catch`, `finally`, `setTimeout`, `setInterval`, `queueMicrotask`) captures shared collections by handle, so it sees changes made in the meantime. A `for (let ...)` variable is a new binding on each iteration, so a callback created in the body captures that iteration's value, as in JavaScript.

```ts
const byEdge = new Map<number, Entry[]>();
for (const inter of intersections) {
  const list = byEdge.get(inter.edge) ?? [];  // the stored array, or a new one
  list.push({ pt: inter.pt, t: inter.t });    // changes the array byEdge holds
  byEdge.set(inter.edge, list);
}
const edge = byEdge.get(0);
edge?.sort((a, b) => a.t - b.t);              // byEdge.get(0) is sorted too
```

## Copies that need no handle

Several cases JavaScript shares are exact as copies, because no program can tell the difference. They keep the owned representation:

- A collection whose elements, keys and values are numbers, strings or booleans, where a whole-program alias analysis (`src/aliases.mjs`, the one that proves [stored byte views](bytes.md#stored-views) exact) shows that no code changes or compares by identity anything it may be: stored and still used (`groups.push(xs)` and then `xs.length`), chosen by an alias (`const aug = onA ? augA : augB`), read from a field and stored or returned, or passed to a callee that keeps it. It is copied there, so its kind is not shared. The analysis follows every collection value through locals, parameters, returns, fields (one summary per field name) and containers (one summary for all elements), and counts element and keyed writes, `delete`, `push`, `set`, `add`, `sort`, `fill` and the other in-place methods, `Object.assign` targets, `===`, `Object.is`, Map keys, Set elements and `includes`/`indexOf` arguments.
- `sort()` and `reverse()` of a local used no more (`groups.push(ids.sort(compare))`) return the local's own array, moved out.
- A `const` local bound to module data read on either side of a conditional (`flag ? TABLE['a']! : TABLE['b']!`), or to a record's array or a fresh one (`report.details ?? []`), owns a copy it cannot change.
- An array a `flatMap` callback returns is read for its elements at once, so returning a field (`groups.flatMap((g) => g.titles)`) is exact.
- Destructuring an array another value holds (`const [x, y] = table[key] ?? [0, 0]`) reads its elements from a copy, unless a default could run code in between.
- A `const` binding destructured from a collection field of an [object whose fields change](records.md#records-whose-fields-change) (`for (const { kind, values } of tokens)`) is a copy when nothing in its scope (the loop body, or the rest of the block, and every function they call) changes that field and no closure there reads the binding; it cannot be stored or returned.
- `await f()` of an `async` function: the promise is new and only this `await` reads it, so the value may change.
- A function returning a parameter (`return poly`, also as an arm of `c ? [...poly].reverse() : poly`) returns a copy; every call must pass a fresh value or the last use of a local, which the call sites check. An exported function, whose callers are outside the program, shares the kind instead, so it returns the caller's own array.
- An array of `T` given where an array of `T | undefined` is expected (`labels(names: readonly (string | undefined)[] = NAMES)`) is a converted copy when the array is a literal or a call result, or module data given as a parameter default (a defaulted parameter is never changed in place).

## Not supported yet

- Shared collections crossing into packages kept as JavaScript.
- Element writes that may land past the end of a shared array, where a use of it could show the gaps JavaScript leaves (`console.log`, `Object.keys`, `in`). Otherwise the array's elements become optional and the write is exact (see [Arrays other code holds](arrays.md#arrays-other-code-holds)); where that is not possible, a write that would leave a gap stops the program.
- Views (`subarray`) of typed arrays the program shares and writes. Views over a buffer, of any kind, use [shared ArrayBuffers](bytes.md#shared-arraybuffers), a separate per-kind decision made the same way.
- A kind is shared program-wide; a finer, per-value analysis would keep more collections owned.
