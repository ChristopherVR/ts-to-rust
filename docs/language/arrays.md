---
title: Arrays
---

# Arrays

A numeric index can read a union such as `number[] | Uint16Array | Int32Array` or `Buffer | Uint8Array | number[]` directly. The compiler evaluates the receiver and index once and returns `undefined` for a missing element. Use `Array.isArray` to narrow to the ordinary array and `instanceof` to select a typed array kind.

## Ownership

Arrays (`T[]`, `readonly T[]`, `Array<T>`, `ReadonlyArray<T>`) of supported value types, including nested arrays and records, use value ownership instead of a JavaScript heap:

- Parameters borrow a read-only Rust slice (`&[T]`); locals and results own a `Vec<T>`.
- A function that changes a parameter (with `push`, a keyed write, or by passing it on to such a function) takes `&mut`, found by a fixpoint over the call graph; callers must pass a local.
- Exported functions copy their inputs in.

JavaScript reference identity must never become observable with copies: where a program aliases an array it changes (or compares arrays with `===`), arrays of that kind become [shared handles](sharing.md) instead, and changing an array while `for...of` iterates it fails at conversion. A result `a ?? b` or `t ? a : b` of two fresh arrays (literals, call results, copies) is itself fresh.

- A `let` array, typed array, dictionary, `Map` or `Set` assigned again (`chunk = new Uint8Array(n)`) takes the new value whole: a fresh value, or a local at its last use. Assigning one that an alias, a view (`subarray`), a closure or a `for...of` loop still refers to fails at conversion (in JavaScript they would keep the old value).
- A collection `let` declared without a value (`let co: Uint16Array;`) is assigned before every read, as the checker requires.
- A local closure that assigns a collection local of its function (`buf = nbuf`, also an optional one) takes it as a leading parameter it changes, lent at each call, so the closure and the function see one current array. The closure must only be called directly (not passed or stored), and the lent local cannot also appear in the call's arguments; otherwise conversion fails.

- `const view = items` names a collection local (or parameter) a second time: reads through either name see the same array, as in JavaScript; changing, storing or returning it through the alias fails at conversion.
- `const row = TABLE[i]!` copies an array out of module data into a local that cannot change.
- `for...of` binds a name, a tuple pattern (`const [a, b]`) or a record pattern (`const { name, size }`) to each element, or assigns an existing name, field, element or pattern (`for (x of xs)`); a binding the body never reads (`for (const _ of items)`) copies no element; `for (const [index, item] of items.entries())`, `for (const index of items.keys())` and `for (const item of items.values())` also count the index. An array passed where an `Iterable` is expected is iterated through a copy (see [Generators and iteration](generators.md#copies-and-sharing)).

## Supported operations

- Array literals and spreads (`[a, ...xs]`), `.length`, destructuring.
- `Array.of(a, ...xs, b)` creates a new array, retaining references to the supplied objects. A single numeric argument is an element, so `Array.of(3)` produces `[3]`.
- Element writes `xs[i] = value` (inside the array or just past its end; other indexes would leave holes or set properties, and panic).
- `push`, `pop`, `splice` and `slice` on local arrays and array parameters. `push` returns the new length. `splice` takes relative and clamped positions and returns the removed items. Both `push(...items)` and `splice(start, deleteCount, ...items)` accept spread insertions. All arguments run before insertion. A spread captures the items at that point, even if a later argument changes the source array.
- `join` of string, number, boolean and [Date](dates.md#strings-with-time-zone-names) arrays. A missing or `undefined` separator defaults to a comma. The separator is evaluated before reading the elements and formatting dates. Missing or null strings, numbers and booleans produce empty fields.
- `at(index)`: an integer index (truncated; NaN is 0) counted from the end when negative, `undefined` outside the array (also on typed arrays).
- `flat(depth?)`: flattens nested arrays by a numeric literal depth (default 1) or `Infinity`.
- `toReversed()`, `toSorted(compare?)`, `toSpliced(start, deleteCount?, ...items)` and `with(index, value)` return a modified copy without changing the source array (`toReversed`, `toSorted` and `with` also work on typed arrays; out-of-range `with` indexes throw a catchable `RangeError`).
- `includes(x, fromIndex?)` uses SameValueZero, so it finds NaN and treats `-0` and `0` as equal. `indexOf(x, fromIndex?)` and `lastIndexOf(x, fromIndex?)` use strict equality. All three search arrays of numbers, strings, booleans and symbols. Negative indices count from the end. Omitting the index starts `lastIndexOf` at the end, while explicitly passing `undefined` starts at zero.
- `for (const x of xs)` (also over a `Uint8Array`, and over a string by code point, as are `[...text]` and `Array.from(text)`: a surrogate pair is one element, a lone surrogate its own).
- The callback methods `map`, `filter`, `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`, `reduce`, `reduceRight`, `flatMap` and `forEach`. A callback parameter (other than `reduce`/`reduceRight`'s accumulator) may be a destructuring pattern, unpacked at the start of the body as a `const` declaration would be: `forEach(([key, value], i) => ...)` over tuples or arrays, `map(({ x, y: why }) => ...)` over records; the same holds for `sort` comparators. Nested patterns and defaults fail at conversion, as in declarations, and so do patterns in async callbacks.
- Array callbacks can read their source array as the third argument, or the fourth for `reduce`. For example, `xs.filter((x, i, all) => i === 0 || x !== all[i - 1])` removes consecutive duplicates. Changing the array during iteration fails at conversion. Typed arrays and dynamic snapshots do not expose this argument.
- A named mapper can take `unknown` or a direct type parameter, as in `function identity<T>(item: T): T { return item; }`. The compiler specializes it for each element type used in `items.map(identity)`. A type parameter appearing only inside another type still needs an explicit call in an arrow function.
- `Array.from({ length }, (_, index) => ...)` (the element parameter must go unused) and `new Array(length).fill(value)` of numbers, booleans or strings build arrays, including in module data. Invalid lengths raise a catchable `RangeError` before the fill argument or mapping callback runs. `Array.from` truncates fractions and treats a negative length or NaN as zero.
- `const items: T[] = new Array(n)` (or `Array(n)`) directly followed by `for (let i = 0; i < n; i++) { ...; items[i] = value; }`, where `n` is a number literal, a name or `name.length`, the write is the last statement of the loop, nothing else in the loop uses `items` or changes `i` or the array behind `n`, and there is no `break` or `continue`: the array is never seen with holes, so it is built element by element. Other uses of `new Array(n)` fail at conversion (holes are not modelled).
- `[...x]` and `Array.from(x)` of arrays, Sets, Maps, their keys, values or entries, and typed arrays.
- `Array.from(x, (value, index) => ...)` accepts arrays, strings (by code point), Sets, Maps, their keys, values or entries, typed arrays, `URLSearchParams`, synchronous generators and supported custom iterators. Each iterator step runs just before its mapper call. If the mapper throws, the iterator's `return()` runs when present and the original error propagates.
- A mapping function that changes the array it reads, or that names a Set, Map or typed array it reads (those are read from a copy), fails at conversion. A `thisArg` is unsupported.
- For numbers, `map`, `reduce` with an initial value and `Array.from` accept [Math methods](numbers.md) directly. A binary method uses the element and index in `xs.map(Math.pow)`, and the accumulator and element in `xs.reduce(Math.pow, 2)`. Numeric typed arrays support these reducers and direct Math mappers in `map` and `from`. The destination type converts each result, as in `Uint8Array.from(xs, Math.floor)`.

## Sorting and reversing

`sort(compare?)` and `reverse()` change the array in place and return it, so they apply to a fresh array (`[...xs].sort(...)`, a literal or a call result), as a statement to a local array the function owns, or as a value to a local array used no more (`groups.push(ids.sort(compare))` moves the sorted array out of `ids`). Sorting a parameter, or another array that other references hold, sorts a [shared handle](sharing.md).

Sorting is stable and takes O(n log n) comparisons. With a comparator it is V8's TimSort, so the comparator is called with the same arguments in the same order as in Node. A NaN result counts as zero. Without a comparator, elements compare as strings by UTF-16 code units (string, number and boolean arrays only).

A comparator can use other locals. It can access the array being sorted through a shared handle or a [module-level constant](module-data.md#module-level-collections). If it throws, the sort stops before writing back the sorted elements. The error reaches the surrounding `catch` and `finally` blocks.

## Element reads

Index reads of number and string arrays follow `noUncheckedIndexedAccess`: `xs[i]` is a Rust `Option`, present only for an integral in-bounds index (negative zero reads index 0; NaN, fractions and infinities read nothing). Optional values support `??`, `=== undefined` / `!== undefined`, truthiness, and TypeScript flow narrowing; a non-null assertion (`xs[i]!`) unwraps and panics where JavaScript would continue with `undefined` (see [non-null assertions](control-flow.md#non-null-assertions)).

With `noUncheckedIndexedAccess` off, an element or key read is typed as defined, but the compiled read still yields `undefined` past the end: it is never unwrapped on the strength of its type. Using it where a defined value is needed fails at conversion, and says so; a destructured array element without a default must then be a required tuple element.

## Arrays of optional elements

For `(T | null)[]`, an indexed read, `at`, `find` or `pop` can return either a stored `null` or `undefined` when there is no element. For example, `[null].at(0)` returns `null` and `[null].at(1)` returns `undefined`. Reading the result of `shift()` or `pop()` on an initialized array field preserves this distinction too.

Arrays of `T | undefined` and `T | null | undefined` elements (such as `NodeList.filter` results in compiled packages): element reads, `pop` and `find` flatten the missing-element and stored-`undefined` cases, which read the same in JavaScript; `join` writes `null`/`undefined` as empty strings; sorting them and destructuring fail at conversion.

## Arrays in fields and closures

- Reading an array held in a class field copies it; see [Classes](classes.md#collections-in-fields) for when that is allowed.
- Closures, async callbacks and stored function values have their own rules about the arrays they capture; see [Functions](functions.md) and [Async](async.md#captures).
- Storing a capturing closure in an array fails at conversion; arrays of module functions and non-capturing arrows are `fn` pointers.

## Typed arrays

`Uint8Array`, the other integer typed arrays, `Float32Array` and `Float64Array` are covered under [Bytes and binary data](bytes.md).
