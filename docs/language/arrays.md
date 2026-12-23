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

JavaScript reference identity must never become observable with copies: where a program aliases an array it changes (or compares arrays with `===`), arrays of that kind become [shared handles](sharing.md) instead, and so does an array changed while `for...of` or a callback method iterates it, which is then [read live](sharing.md#representation) as JavaScript reads it. A result `a ?? b` or `t ? a : b` of two fresh arrays (literals, call results, copies) is itself fresh.

- A `let` array, typed array, dictionary, `Map` or `Set` assigned again (`chunk = new Uint8Array(n)`) takes the new value whole: a fresh value, or a local at its last use. Assigning one that an alias, a view (`subarray`), a closure or a `for...of` loop still refers to fails at conversion (in JavaScript they would keep the old value).
- A collection `let` declared without a value (`let co: Uint16Array;`) is assigned before every read, as the checker requires.
- A local closure that assigns a collection local of its function (`buf = nbuf`, also an optional one) takes it as a leading parameter it changes, lent at each call, so the closure and the function see one current array. The closure must only be called directly (not passed or stored), and the lent local cannot also appear in the call's arguments; otherwise conversion fails.

- `const view = items` names a collection local (or parameter) a second time: reads through either name see the same array, as in JavaScript; changing, storing or returning it through the alias fails at conversion.
- `const row = TABLE[i]!` copies an array out of module data into a local that cannot change.
- `for...of` binds a name, a tuple pattern (`const [a, b]`) or a record pattern (`const { name, size }`), also with `let`, to each element, or assigns an existing name, field, element or pattern (`for (x of xs)`); a binding the body never reads (`for (const _ of items)`) copies no element; `for (const [index, item] of items.entries())`, `for (const index of items.keys())` and `for (const item of items.values())` also count the index. An array passed where an `Iterable` is expected is iterated through a copy (see [Generators and iteration](generators.md#copies-and-sharing)).

Tuples with optional or rest elements are arrays too; see [Tuples](records.md#optional-and-rest-elements).

## Supported operations

- Array literals and spreads (`[a, ...xs]`), `.length`, destructuring.
- `Array.of(a, ...xs, b)` creates a new array, retaining references to the supplied objects. A single numeric argument is an element, so `Array.of(3)` produces `[3]`.
- Element writes `xs[i] = value` that the program shows land inside the array or just at its end (see [Writes past the end](#writes-past-the-end)); other writes make a local an array with [holes](#holes), are written with a test of the index first (see [Any index](#any-index)) or fail at conversion.
- `push`, `pop`, `splice` and `slice` on local arrays and array parameters. `push` returns the new length. `splice` takes relative and clamped positions and returns the removed items. Both `push(...items)` and `splice(start, deleteCount, ...items)` accept spread insertions. All arguments run before insertion. A spread captures the items at that point, even if a later argument changes the source array. An array held in a field or static field takes `push(...items)` and `unshift(...items)` too.
- `join` of string, number, boolean and [Date](dates.md#strings-with-time-zone-names) arrays. A missing or `undefined` separator defaults to a comma. The separator is evaluated before reading the elements and formatting dates. Missing or null strings, numbers and booleans produce empty fields. An array of arrays of these (at any depth) joins each element as its own `join()` does (`[[1, 2], [3]].join(' - ')` is `1,2 - 3`), with a string literal separator or none. So does an array of class instances, each converted as `String()` converts it (`toString`, else `[object Object]`).
- A tuple of strings, numbers, booleans (`undefined` and `null` among them) and arrays of these converts to a string as an array does: `String(t)`, a template, `t.join(separator)`, `t.toString()`, and `first?.join()` of an optional tuple.
- `at(index)`: an integer index (truncated; NaN is 0) counted from the end when negative, `undefined` outside the array (also on typed arrays).
- `flat(depth?)`: flattens nested arrays by a numeric literal depth (default 1) or `Infinity`. Elements that are tuples, or only sometimes arrays (`(number | number[])[]`, `(T[] | undefined)[]`), fail at conversion.
- `toReversed()`, `toSorted(compare?)`, `toSpliced(start, deleteCount?, ...items)` and `with(index, value)` return a modified copy without changing the source array (`toReversed`, `toSorted` and `with` also work on typed arrays; out-of-range `with` indexes throw a catchable `RangeError`).
- `console.log(xs)` shows an array of strings, numbers, booleans or symbols as `util.inspect` does (see [`console`](host-apis.md#console)).
- `includes(x, fromIndex?)` uses SameValueZero, so it finds NaN and treats `-0` and `0` as equal. `indexOf(x, fromIndex?)` and `lastIndexOf(x, fromIndex?)` use strict equality. All three search arrays of numbers, strings, booleans, symbols and unions of numbers, strings and booleans (`(string | number)[]`), and arrays of objects, which they find by identity (records, class instances, arrays, dictionaries, `Map`s, `Set`s, `Date`s, functions and `Error`s; see [Map and Set](records.md#map-and-set)). Negative indices count from the end. Omitting the index starts `lastIndexOf` at the end, while explicitly passing `undefined` starts at zero.
- `for (const x of xs)` (also over a `Uint8Array`, and over a string by code point, as are `[...text]` and `Array.from(text)`: a surrogate pair is one element, a lone surrogate its own).
- The callback methods `map`, `filter`, `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`, `reduce`, `reduceRight`, `flatMap` and `forEach`. A callback parameter (other than `reduce`/`reduceRight`'s accumulator) may be a destructuring pattern, unpacked at the start of the body as a `const` declaration would be: `forEach(([key, value], i) => ...)` over tuples or arrays, `map(({ x, y: why }) => ...)` over records; the same holds for `sort` comparators. Nested patterns and defaults fail at conversion, as in declarations, and so do patterns in async callbacks. A `forEach` callback may change the local array or parameter it iterates when its elements are numbers, booleans or strings (`xs.forEach((x, i) => { xs[i] = x * 2; })`, or a `push` or `pop`): as in JavaScript, the length is read once and each element when its turn comes, and indices the array no longer has are skipped. Changing the array from the callback of another method, from a callback that takes the array as its third parameter, or when the elements are arrays, records or objects, fails at conversion.
- Over an array of a union (`(string | number)[]`, `(string | Box)[]`), `find` and `filter` with a type predicate, written (`(x): x is string => ...`) or inferred by TypeScript (`x => typeof x === 'string'`, `x => x instanceof Box`), give the member the predicate proves: `find` a `string | undefined`, `filter` a `string[]`. A predicate proving several members (`typeof x !== 'boolean'` or `(x): x is string | number => ...` over `(string | number | boolean)[]`) gives the smaller union: `find` a `string | number | undefined`, `filter` a `(string | number)[]`.
- Array callbacks can read their source array as the third argument, or the fourth for `reduce`. For example, `xs.filter((x, i, all) => i === 0 || x !== all[i - 1])` removes consecutive duplicates. A callback that changes the array it iterates reads it [live](sharing.md#representation); typed arrays and dynamic snapshots do not expose this argument.
- A named mapper can take `unknown` or a direct type parameter, as in `function identity<T>(item: T): T { return item; }`. The compiler specializes it for each element type used in `items.map(identity)`. A type parameter appearing only inside another type still needs an explicit call in an arrow function.
- `Array.from({ length }, (_, index) => ...)` (the element parameter must go unused) and `new Array(length).fill(value)` (or `Array(length).fill(value)`) of numbers, booleans or strings, or of `null` or `undefined` for elements that admit them, build arrays, including in module data. TypeScript types an unannotated `new Array(n).fill(0)` as `any[]`; where that alone would refuse the program and it still type-checks as `new Array<number>(n)` (likewise for strings and booleans), it is converted as that. Invalid lengths raise a catchable `RangeError` before the fill argument or mapping callback runs. `Array.from` truncates fractions and treats a negative length or NaN as zero.
- `const items: T[] = new Array(n)` (or `Array(n)`) directly followed by `for (let i = 0; i < n; i++) { ...; items[i] = value; }`, where `n` is a number literal, a name or `name.length`, the write is the last statement of the loop, nothing else in the loop uses `items` or changes `i` or the array behind `n`, and there is no `break` or `continue`: the array is never seen with holes, so it is built element by element. Other uses of `new Array(n)` make an array with [holes](#holes).
- `[...x]` and `Array.from(x)` of arrays, Sets, Maps, their keys, values or entries, and typed arrays.
- `Array.from(x, (value, index) => ...)` accepts arrays, strings (by code point), Sets, Maps, their keys, values or entries, typed arrays, `URLSearchParams`, synchronous generators and supported custom iterators. Each iterator step runs just before its mapper call. If the mapper throws, the iterator's `return()` runs when present and the original error propagates. A Set or Map (or their keys, values or entries) read from a field or element needs a mapper that changes nothing: no assignment, and no calls but methods of numbers, strings and booleans, `Math`, `String` and `Number`, given primitives.
- A mapping function that changes the array it reads, or that names a Set, Map or typed array it reads (those are read from a copy), fails at conversion. A `thisArg` is unsupported.
- For numbers, `map`, `reduce` with an initial value and `Array.from` accept [Math methods](numbers.md) directly. A binary method uses the element and index in `xs.map(Math.pow)`, and the accumulator and element in `xs.reduce(Math.pow, 2)`. Numeric typed arrays support these reducers and direct Math mappers in `map` and `from`. The destination type converts each result, as in `Uint8Array.from(xs, Math.floor)`.

## Sorting and reversing

`sort(compare?)` and `reverse()` change the array in place and return it, so they apply to a fresh array (`[...xs].sort(...)`, a literal or a call result), as a statement to a local array the function owns, or as a value to a local array used no more (`groups.push(ids.sort(compare))` moves the sorted array out of `ids`). Sorting a parameter, an array held in a field (`this.items.sort(compare)`), or another array that other references hold, sorts a [shared handle](sharing.md).

Sorting is stable and takes O(n log n) comparisons. With a comparator it is V8's TimSort, so the comparator is called with the same arguments in the same order as in Node. A NaN result counts as zero. Without a comparator, elements compare as strings by UTF-16 code units (string, number and boolean arrays only).

A comparator can use other locals. It can access the array being sorted through a shared handle or a [module-level constant](module-data.md#module-level-collections). If it throws, the sort stops before writing back the sorted elements. The error reaches the surrounding `catch` and `finally` blocks.

## Element reads

Index reads of number and string arrays follow `noUncheckedIndexedAccess`: `xs[i]` is a Rust `Option`, present only for an integral in-bounds index (negative zero reads index 0; NaN, fractions and infinities read nothing). Optional values support `??`, `=== undefined` / `!== undefined`, truthiness, and TypeScript flow narrowing; a non-null assertion (`xs[i]!`) unwraps and panics where JavaScript would continue with `undefined` (see [non-null assertions](control-flow.md#non-null-assertions)).

With `noUncheckedIndexedAccess` off, an element or key read is typed as defined, but the compiled read still yields `undefined` past the end: it is never unwrapped on the strength of its type. This holds after the read is stored: TypeScript narrows `u` in `let u: number | undefined; u = v[5];` (or `const x: number | undefined = v[i]`, or a field `this.f = v[i]`) to `number`, but later reads of `u` keep `undefined` until a check proves it defined (`if (u === undefined) return;`). Using it where a defined value is needed fails at conversion, and says so; a destructured array element without a default must then be a required tuple element. A destructuring assignment (`[a, b] = xs`) from an array that may be shorter needs targets whose type admits `undefined`, or defaults, whatever the option: TypeScript checks it as if each element were there.

## Arrays of optional elements

For `(T | null)[]`, an indexed read, `at`, `find` or `pop` can return either a stored `null` or `undefined` when there is no element. For example, `[null].at(0)` returns `null` and `[null].at(1)` returns `undefined`. Reading the result of `shift()` or `pop()` on an initialized array field preserves this distinction too.

Arrays of `T | undefined` and `T | null | undefined` elements (such as `NodeList.filter` results in compiled packages): element reads, `pop` and `find` flatten the missing-element and stored-`undefined` cases, which read the same in JavaScript; `join` writes `null`/`undefined` as empty strings; sorting them and destructuring fail at conversion.

## Holes

An array the program may leave with holes is held as a `Vec<Option<T>>` whose `None` elements are the holes; every other array keeps the dense representation. Such an array can be a local (below), a class field or module data (see [Fields and module data](#fields-and-module-data)). Everywhere else (records, aliased, passed on, returned and copied arrays), [Arrays other code holds](#arrays-other-code-holds) says what holds the gaps. Where this section and the next two say that a form fails at conversion because of holes, the program is first converted that way, and fails only if a use is outside it too. A local array may have holes when it is declared with `const` or `let` in a function and made by:

- an array literal with elisions (`[1, , 3]`);
- `new Array(n)` or `Array(n)` without a fill (an invalid length throws a catchable `RangeError`);
- or, later, a write past its end (`a[a.length + 2] = x`, or a literal index beyond a literal's length) or a write that may land past its end (see [Writes past the end](#writes-past-the-end)), `a.length = n` (truncating, or growing with holes; a length that is not a whole number below 2^32 throws `RangeError: Invalid array length`), or `delete a[i]`;
- the `map` of such an array (which keeps the holes), or a `map` over a shared array its callback changes (see [Sharing](sharing.md#representation));
- or a call of a function of the program that returns such an array;
- or a call that lends it to a function that may leave holes in it (see below).

The holes also reach the functions such an array is passed to and returned from:

- A parameter of a function the program declares at module level holds holes when a call passes it such an array (or passes on such a parameter). A function that only reads it can use it as the local could; other calls pass dense arrays as a copy with no holes.
- A function may also change the array: when it leaves holes in its parameter (`delete a[i]`, a length change, `a[a.length + k] = x`), or changes (writes an element, `push`, `pop`, `shift`, `sort`, `reverse`) a parameter some call gives holes, the callers lend it their array, as with any [parameter a function changes](#ownership). Every such call must then pass a local that can hold holes (a `const` or `let` local made by the forms above, which now holds holes because of the call) or a parameter of a function that may also leave them; module data, fields and other values fail at conversion. Such a function can `sort` or `reverse` the parameter only as a statement.
- A function can return a parameter given holes, whether it changes it or not: the result is a copy that holds the holes, so each call must pass a new array or a local used no more after the call (outside loops and nested functions), and nothing can tell the copy from the array. A parameter that stores `undefined` alongside holes cannot be returned.
- A function returns such an array when it returns such a local or parameter (directly, or as an arm of `c ? x : y`) or the result of such a call. Its result can initialize a `const` or `let` local of a function (which then holds holes), be returned, or be passed to such a parameter; for other uses of it (`f().join()`, module data), see [Arrays other code holds](#arrays-other-code-holds).
- Such a function must be synchronous, not generic, have one implementation, not be an entry point (Rust callers pass and receive dense arrays), and always be called directly (not used as a value).

As in JavaScript, a hole reads as `undefined` (`a[i]`, `at`, `pop`, `for...of`, `keys`, `entries`, spreads, `Array.from`, `find`, `findIndex`), `join` writes it as an empty string, `JSON.stringify` as `null` and `console.log` as `<n empty items>`, and `i in a` and `Object.hasOwn(a, i)` are false for it. `forEach`, `map` (whose result keeps the hole), `filter`, `some`, `every`, `reduce`, `reduceRight`, `flatMap`, `indexOf` and `lastIndexOf` (also with a start index) skip holes; `includes` reads them as `undefined`; `sort` (as a statement, with or without a comparator) never passes a hole to the comparator and moves the holes after the sorted elements. `push`, `pop` and `shift` work as on other arrays (the holes after a shifted element move down with the elements), and `reverse` reverses the holes with the elements. `sort` and `reverse` can also be used as values read at once: `a.sort().join()`, with `join`, `indexOf`, `lastIndexOf`, `includes`, `at`, `length`, `JSON.stringify`, a spread or `Array.from`. Their result can also initialize a `const` or `let` local (`const b = a.sort()`, not in a loop) when the array is used no more after it, or when neither the array (after the statement) nor the local changes, and `for...of` can iterate it when nothing in the loop changes the array (`for (const x of a.reverse())`); the two names would share one array, which nothing then tells from a copy. The index of a write must be shown to be an array index, as for [writes past the end](#writes-past-the-end) (an integer that cannot be negative); otherwise (`a[-1] = x`, where JavaScript sets a plain property) the write is made under a test of the index where [Any index](#any-index) allows, and conversion fails where it does not.

A compound write of a number element (`a[i] += 1`, `a[i] |= 0`, `a[i]++`) reads a hole as `undefined`, so the result is `NaN` (`0` for the bitwise operators); like `=`, it grows the array past its end. `a.length++`, `a.length += n` and the other arithmetic compound updates of the length read the length first and then set it as `a.length = n` does. A callback can take the array itself as its last argument: it reads the same array, with its holes (`all[i]`, `all.length`, `i in all`, its methods), and cannot change it.

### Holes and stored `undefined`

An array whose elements admit `undefined` can store `undefined` alongside its holes: a literal such as `[1, , undefined]`, an element write or `push` of a value that may be `undefined`, the `map` of an array with holes whose callback may return `undefined`, or a function result or parameter given such an array. It is held as a `Vec<Option<Option<T>>>`: `None` is a hole and `Some(None)` a stored `undefined`. An array with holes that never stores `undefined` keeps the `Vec<Option<T>>` above.

The two read the same where JavaScript reads them the same: `a[i]`, `at`, `pop`, `shift`, `for...of`, `keys`, `entries`, `values`, spreads, `Array.from`, the find family, `join` (an empty string), `slice` and `JSON.stringify` (`null`). They differ where JavaScript tells them apart:

- `i in a` and `Object.hasOwn(a, i)` are true for a stored `undefined`.
- `forEach`, `map`, `filter`, `some`, `every`, `reduce`, `reduceRight` and `flatMap` skip only the holes; their callbacks receive a stored `undefined`.
- `includes(undefined)` finds a hole or a stored `undefined`; `indexOf(undefined)` and `lastIndexOf(undefined)` find only a stored `undefined` (in an array without stored `undefined`, they return -1).
- `sort` puts the defined elements first, sorted, then the stored `undefined` elements, then the holes, and passes neither to the comparator.
- `console.log` and `util.inspect` show `undefined` for a stored `undefined` and `<n empty items>` for the holes.

An array with holes that never stores `undefined`, passed to a parameter or returned as a result that holds both, keeps its holes as holes. A find callback of such an array cannot take the array itself as an argument.

### Fields and module data

A class field (instance or static) or module data (a module-level `const` or `let` made by an array literal) holds holes when the program may leave them in it: it is made by an array literal with elisions or `new Array(n)` without a fill, given one later (`this.items = new Array(n)`), or a write anywhere in the program may leave holes in it (a write that may land past its end, `delete`, or a length change that may grow it). Then it is a `Vec<Option<T>>` wherever it is used, and the uses are checked as a local's are:

- Element writes, compound writes of numbers, increments, `delete` and `length` changes are statements; each changes the field in place (its operands evaluated first, which must not be able to replace the array). The index of a write must be shown to be an array index, as for locals.
- `push`, `pop`, `shift`, `sort` (as a statement, with or without a comparator: the holes go last) and `reverse` (as a statement) change it in place.
- It can be indexed, measured, iterated, spread, given to `Array.from`, `JSON.stringify`, `console.log` or `util.inspect` (also inside the object that holds it: `console.log(box)` shows the holes), tested with `in` and `Object.hasOwn`, and used with the read methods above, which read it as a local's do.
- It can be given a new array literal (without spreads) or `new Array(n)`, as a statement or as its initializer.
- In a constructor, before the object exists, the field is a local: writes, `delete` and length changes work on it as on a local.
- Top-level code may leave holes in module data too (it runs at conversion, as other top-level code does).

Its elements cannot be `null`-able and it cannot store `undefined`. Storing it elsewhere, aliasing it, passing it to a function, returning it, destructuring it (`const { items } = box`), reading it through optional chaining (`box?.items`), `splice` and the other changing methods, and `sort` or `reverse` as values fail at conversion. A field or module data that the program never leaves with holes keeps the dense `Vec<T>` and its writes are checked as described in [Writes past the end](#writes-past-the-end).

### Limits

The analysis keeps this exact by confining such an array to where it is declared. A program outside these limits is converted as [Arrays other code holds](#arrays-other-code-holds) describes if it can be, and otherwise fails:

- Its elements cannot be `null`-able (`null` would be stored as a hole is).
- It can be indexed, measured, iterated (`for...of`), spread, given to `Array.from`, `JSON.stringify`, `console.log` or `util.inspect`, tested with `in` and `Object.hasOwn`, used with the methods above and `slice`, and passed to and returned from functions as described above; storing it in a field, a record or module data, aliasing it, capturing it by value or assigning it again fails at conversion. Element writes, compound element writes, `delete` and `length` changes are statements. Compound writes of elements that are not numbers, `**=` of an element, and the logical assignments (`??=`, `||=`, `&&=`) fail at conversion.
- The find family visits holes as `undefined`, so its callback's element parameter must accept `undefined` (`(x: number | undefined) => ...`, as it is for a literal with holes).
- `sort` and `reverse` as values kept in other ways (`const b = a.sort()` when `a` or `b` changes afterwards, or in a loop; `for (const x of a.reverse())` whose body changes `a`; any use of `a` in a nested function) fail at conversion: the result is the array itself, which `a` would share. `String` of such an array is unsupported, as for other arrays.
- Records (object types and interfaces), shared arrays (handles) and other values cannot hold holes in this form. A write that always goes past the end of such an array (a record field, a value read from another collection, a call result) needs the other form: `a[a.length + k] = x` with a literal `k` of at least 1, `a.length++`, `a.length += k` and `a.length = a.length + k`. So does any other write or length change of such an array that the program does not show stays inside it (see below).

## Writes past the end

An array that cannot have holes is a dense `Vec<T>`. It cannot hold the holes a write past its end leaves in JavaScript, nor the plain property a write of an index that is not an array index (`a[-1]`, `a[1.5]`) sets. So each element write of such an array (`a[i] = x`, compound writes, increments, destructuring targets) must be shown, from the program's text, to land inside the array or just at its end, where the dense array replaces or appends the element as JavaScript does:

- `a[a.length] = x` and `a[a.length++] = x` append.
- Index `0`, which is never past the end.
- A literal index (or a call of a function of the program that returns only such literals) no greater than the length the array has by then: the length it is made with (`[x, y]`, `new Array(n).fill(v)`, `Array.from({ length: n }, f)`), plus the elements `push` statements and writes at such indexes added before the write in the same function. A constant alias (`const b = a`) counts as the array. For a `const` array that no code in the program can shorten or hand on, the made length counts everywhere (module data too).
- An index the program tests against the length: `for (let i = 0; i < a.length; i++)`, `while (i < a.length)`, `if (i < a.length)` or `if (i <= a.length)` (also `i <= a.length - 1`, `a.length > i`, an `else` of `i >= a.length` and the right side of `&&` or `||`), an early exit such as `if (i >= a.length) return;`, a loop before the write that ends only when its test is false (`while (a.length <= i) a.push(0); a[i] = x;`), `if (a.length > 0) a[0] = x`, a descending `for (let i = a.length - 1; i >= 0; i--)`, a length kept in a constant (`const n = a.length`), or the length a local is made with (`new Array(n).fill(0)` tested with `i < n`).
- An index counted from the end, `a.length - k` (or `n - k` with `const n = a.length`), where the array is shown to have at least `k` elements: after `push` statements or a non-empty literal, inside `if (a.length > 0)`, `if (a.length)`, `if (a.length >= k)`, `if (a.length !== 0)` or a loop such as `for (let i = 0; i < a.length; i++)` (a non-negative `i` below the length means the array is not empty), or past an early exit such as `if (a.length === 0) return;`. Also `a.length - 1 - i` with `i` an index shown to be inside the array (`i < a.length`, not `<=`).
- A remainder by the length, `x % a.length` (or `% n` with `const n = a.length`, or `% k` with `k` a literal no greater than the length a local is made with), for a ring buffer: the array must be shown not to be empty as above (`x % 0` is NaN, which JavaScript stores as a plain property), and `x` must be a finite integer that is never negative (see below).
- An `indexOf`, `lastIndexOf`, `findIndex` or `findLastIndex` result of the same array tested `>= 0` or `!== -1` (or an early exit on `< 0` or `=== -1`), the index parameter of an iteration callback of the array (`a.forEach((x, i) => ...)`, `map`, `filter`, `some`, `every`, the find family, `flatMap`, `reduce`), or the index of `a.entries()` or `a.keys()` in `for...of`.
- A length made from a sum of values that never change (constants, parameters and `readonly` fields never assigned again, string lengths): `new Array(n + 1)` written under `i <= n`, `Array(b.length + 1)` under `j <= b.length`, and `i + 1` under `i <= n` of `new Array(n + 2)`.
- An appending loop: `for (let i = s; ...; i++) { ...; out[i + d] = v; ... }`, where the write is a statement of the loop's body that no `continue` skips and `s + d` is from 0 to the length `out` has when the loop starts. For `s + d` of 0, nothing may shorten `out` in the loop (this covers rows, `id[i] = []; for (...) id[i][j] = v`, and field paths); otherwise `out` is a local made by an array literal in the same block, only appended to before the loop (`dp[0] = 1; dp[1] = 1; for (let i = 2; ...)`), and only read in the loop besides the write.

A non-null assertion on an element proves it too, since compiled code panics where the element is missing (see [non-null assertions](control-flow.md#non-null-assertions)):

- After `a[e]!` has run (in an earlier statement, a test around the write, or the value the write stores), a write at `e` or at `e + 1` lands inside the array or at its end: swaps (`const t = a[i]!; a[i] = a[j]!; a[j] = t;`, `[a[i], a[j]] = [a[j]!, a[i]!]`), in-place updates (`this.cells[i] = this.cells[i]! * 2`) and tables (`dp[i] = dp[i - 1]! + dp[i - 2]!`). The index is made of names, integer literals, `+` and `-`; the names must not change between the read and the write, nothing may shorten the array in between, the read cannot be conditional (a branch, the right side of `&&`, `||` or `??`) or inside a `try` block with a `catch` clause, and its value must be used where compiled code unwraps it (not only compared with `===`, defaulted with `??` or turned into text).
- A test that shows an element is not `undefined` proves its index the same way, with no assertion: `if (a[i] === undefined) return;`, `const v = a[i]; if (v !== undefined) ...`, `if (a[i])`, `a[i] != null` or `a[i] === 'x'` (a dense array holds a value only at an index inside it).
- A compound write or increment of an asserted element (`counts[d]!++`, `totals[i]! += x`). For an array that can hold holes and an index that is known to be an integer from 0, such a write keeps the exact array with holes.

Without such a proof, an index must also be an integer that cannot be negative: an integer literal, a length, a counter that only counts up from 0 (or one counted down and tested `i >= 0`), an iteration index, integer arithmetic of these, a count decremented only after a test that it is not 0 (`if (this.top === 0) return; this.data[--this.top]`, `while (n > 0) n--`, with no call or other write between the test and the decrement), `i++` or `--i` of such a variable, `Math.floor`, `Math.ceil`, `Math.round` or `Math.trunc` of finite values (`Math.floor(Math.random() * n)`), a function of the program that returns only such literals, or a variable tested `i >= 0` and, unless it is computed from integers, `Number.isInteger(i)`. What a variable holds is shown from its first value and every write of it (`i = i + 1`, `head = (head + 1) % buf.length`). The same holds for:

- a parameter of a function declaration that is not exported, or of a `#private` method, when every call passes such a value (`function set(xs: number[], i: number) { if (i < xs.length) xs[i] = v; }` called as `set(a, 2)` or `set(a, k)` with `k` a loop counter);
- a `#private` field, or a `private` one of a class that extends no other, made with such a value and only ever written with such values (`this.#head++`). A `private` field also needs that no field made before it runs the program's code, that nothing reads its class's instances by a computed name (`obj[key]`), and that the program never calls `Object.assign`, `Object.defineProperty`, `Object.defineProperties`, `Object.setPrototypeOf` or `Reflect.set`.

A value is finite where it is built only from such values with `+`, `-`, `%` by a divisor that cannot be 0, bitwise operators, `Math` rounding of finite values, and repeated steps of a finite size (`i++`, `i += a.length`): a value that may grow by multiplication (`i *= 2`) may reach an infinity, and is not. A value that may be NaN (`o.length` of an object that is not an array) passes a test only where the test reads as true: an early exit `if (i >= a.length) return;` lets NaN through, so the index must then also be finite or tested `Number.isInteger(i)`.

An index whose only guard is `i < a.length` of a parameter that callers outside the program reach (an exported function, a public method), or that a call passes a fraction or a negative number, proves nothing: JavaScript stores `a[1.5] = x` and `a[-1] = x` as plain properties that later reads (`a[1.5]`), `console.log`, `Object.keys`, `for...in` and spreads see, which a dense array cannot hold. Test `Number.isInteger(i) && i >= 0` as well to keep the array dense.

A two-dimensional write `grid[y][x] = v` (or `grid[y]![x]`) counts `grid[y]` as the array, with `y` a name or a literal: `x < grid[y].length` tested proves it, as long as `y` does not change and nothing between the test and the write replaces a row (`grid[k] = row`) or moves the rows (`sort`, `reverse`, `fill`, `copyWithin`, `unshift`, `shift`, `splice`, `pop` of any array). Writing an element of an array read from another array makes arrays of that kind [shared handles](sharing.md), as JavaScript shares the row.

Rows of a fixed length prove the write with no test, as in a board or a table: a `const` array of arrays made by `Array.from({ length: rows }, () => new Array(cols).fill(0))` (or `.map` to such rows, a literal of rows, or `[]` filled by `grid.push(new Array(cols).fill(0))`) takes `grid[r]![c] = v` for `c < cols`. Nothing may shorten or replace a row: the grid and its rows are only indexed, measured, iterated, joined, printed or passed to functions of the program that do the same.

An index `i++` reads `i`, as JavaScript does. Between the test (or the making of the array) and the write, nothing may shorten the array: no `pop`, `shift`, `splice`, length change or reassignment of it, no use that hands it to other code (storing it, passing it to a function that may change it; a parameter typed `readonly T[]`, or one its function only reads, does not count), and, unless it is a local or parameter that only its own function names, no call of the program's own functions, getters or setters, `await` or `yield`.

A length change of such an array must keep a valid length no greater than the array's: `a.length = 0`, a length the array had before (`const mark = a.length; ...; a.length = mark`, with nothing shortening it in between), `Math.min(a.length, n)` of a non-negative integer `n`, `a.length = n` with `n` an integer shown to be from 0 to the length (`if (Number.isInteger(n) && n >= 0 && n < a.length)`), or `a.length--`, `a.length -= k` and `a.length = a.length - k` (`k` a literal) of an array shown to have at least `k` elements as for writes from the end. A length change of a field or a parameter makes arrays of its kind [shared handles](sharing.md); on a `const` or `let` local, any length change makes it an array with [holes](#holes).

A write that the program does not show this for makes a `const` or `let` local made by an array literal, `new Array(n)` or `map` an array with [holes](#holes), which is exact for every index from 0, and so does a write to a parameter of a module function that its callers lend such locals, to a class field, or to module data made by an array literal (see [Fields and module data](#fields-and-module-data)). On other arrays it is written with a test of the index where [Any index](#any-index) allows, and otherwise (a record field, a parameter of a method, a value read from another collection) as [Arrays other code holds](#arrays-other-code-holds) describes, or fails at conversion. No element write shown here panics at run time.

## Any index

`items[i] = v` with `i` known only at run time sets an element when `i` is an array index (an integer from 0) and a plain property otherwise (`items[-1]`, `items[1.5]`, `items[NaN]`). A program that the rules above would refuse for such a write is converted with the write made under a test, when the array is a class field, a `const` local of a function or a module's own (not exported) `const`:

- An array index takes the element write. It appends or replaces where it is shown to be in the array or at its end; otherwise the array is one with [holes](#holes) (numbers, booleans, strings, records and other elements that cannot be `null`-able).
- Elements that admit `undefined` (and not `null`) can stay dense: a write past the end first fills the gap with `undefined`. This applies when nothing tells a hole from a stored `undefined`: no method that skips holes or keeps them (`forEach`, `map`, `filter`, `indexOf`, `slice`, `splice`, `keys` and the like), and no console output or inspection of an object holding the field. `new Array(n)` without a fill is then filled with `undefined`.
- Another index writes a dictionary beside the array, and a read at an index that may not be an array index reads it there, so `items[-1]` reads what `items[-1] = v` stored. `length`, iteration and `JSON.stringify` do not see these properties, as in JavaScript.

The write must be a statement `array[index] = value;` with a number index that reads the same however often it runs (or `i++`, `--i`). The array may only be indexed, measured, iterated, spread, given to `Array.from` or `JSON.stringify`, changed by the array methods that do not hand it to other code, or given a new array (which has no properties). Passing, returning, storing or destructuring it, `in`, `Object.keys`, and console output or inspection of it or of an object holding it could see the properties, so such a program is converted as below.

## Arrays other code holds

A write whose index is not shown to be in bounds can also reach an array held by a record or interface object, passed to a function, returned, copied (`const items = s.items.slice(); items[i] = v; return { ...s, items };`), aliased, or read from another collection (`grid[y]![x] = v`):

```ts
interface Board { scores: number[] }
function setScore(b: Board, i: number, v: number): void { b.scores[i] = v; }
```

The compiler then gives the elements a type that includes the gap, in every declaration the array flows through: fields, parameters, results, locals and other arrays. In Rust, `scores` is a `Vec<Option<f64>>` whose `None` elements are the gaps, also in the signatures of exported functions and in public structs. A program whose writes are all shown to be in bounds is not touched: its arrays stay `Vec<f64>`, and its loops are as fast as before.

- The write replaces an element, appends one, or leaves a gap before it. A length change that may grow the array does the same, and an invalid length throws the `RangeError`. The array and the index are evaluated once, before the value.
- `a[i]`, `at`, `for...of`, `keys`, `entries`, spreads, `Array.from` and `includes` read a gap as `undefined`. `forEach`, `map` (which keeps the gap), `filter`, `some`, `every`, `reduce`, `reduceRight`, `flatMap` and `indexOf` skip it. `push`, `pop`, `shift`, `unshift`, `splice`, `slice` and `fill` work as in JavaScript. `sort` moves a gap to the end without calling the comparator, `join` writes an empty string and `JSON.stringify` writes `null`.
- An `undefined` read where the program computes gives `NaN`, in text it gives `undefined`, and a property read of it throws JavaScript's `TypeError`, which a `catch` sees. Elsewhere, an asserted element (`a[i]!`) that is missing follows the rule for [non-null assertions](control-flow.md#non-null-assertions).
- `console.log`, `util.inspect` and `util.format` show gaps and plain properties as Node.js does (`[ 1, <1 empty item>, 3, '-1': 5 ]`), also inside records, class instances, Maps and other arrays. `String(a)`, templates and `toString` join the elements.
- `Object.keys`, `Object.values`, `Object.entries`, `Object.hasOwn`, `in` (with a number) and `for...in` see the elements that are there, then the plain properties in the order they were made.
- `concat` (on either side) and `copyWithin` keep gaps; `toReversed`, `toSorted` and `with` store `undefined` for them; `flat` leaves them out. `structuredClone` copies gaps and properties, and an array held twice stays one array in the copy.
- A write is a value (`return cache[n] = v`, `groups[k] ?? (groups[k] = [])`, `a[i]++`), `a[i] ||= v` and `a[i] &&= v` read and write one element, and `const [first, second = 0, ...rest] = a` reads elements by position, also in a parameter, a `for...of` variable or a nested pattern.
- Elements can have a type declared inside a function, or a type parameter's type: `function put<T>(xs: T[], i: number, v: T) { xs[i] = v; }` and `class Grid<T>` leave gaps as JavaScript does.
- When the program stores `undefined` in such an array (a spread copy `[...a]` has `undefined` where `a` had a gap), and uses it in a way that tells the two apart, those positions are remembered beside the array.
- When a write's index may be negative, fractional or `NaN` and the program may read such an index, the write sets a plain property, held beside the array. It does not count for `length`, iteration or `JSON.stringify`, and a copy does not have it, as in JavaScript.
- Elements can be numbers, booleans, strings, records, class instances, other arrays, and values that may be `null` (a board of `string | null` cells).

The whole program must use such arrays in ways that stay exact. It is refused, with the message for the write, when it:

- stores one, or an object holding one, in a place that takes a dynamic value (`unknown`, `any`). Passing one to a function whose `unknown` parameter is only shown, serialized or tested works;
- passes a type that may be `undefined` to generic code that writes such arrays (`put<number | undefined>(xs, i, v)`), as generic code could not tell its stored `undefined` from a gap;
- sorts one whose elements may be `null`, or calls a method such as `forEach` or `sort` on one whose own elements may be `undefined`;
- joins arrays with spread arguments (`a.concat(...rows)`) or a value that may or may not be an array, or turns one of objects into text;
- loops with `for...in` over one while the loop calls functions or methods that may take elements out;
- takes elements apart by position with a default that runs code inside a parameter or a nested pattern, or in a declaration of several variables;
- uses `a[i] &&= v`, or a compound write whose array or index runs code, as a value;
- without `noUncheckedIndexedAccess`, uses an element that may be a gap where a value is needed (check it, or use `??` or `!`).

Prove the index, copy with `Array.from({ length: n }, (_, i) => a[i] ?? 0)`, or fill the array first (`while (a.length <= i) a.push(0)`) to keep such an array dense.

## Arrays in fields and closures

- Reading an array held in a class field copies it; see [Classes](classes.md#collections-in-fields) for when that is allowed.
- Closures, async callbacks and stored function values have their own rules about the arrays they capture; see [Functions](functions.md) and [Async](async.md#captures).
- Storing a capturing closure in an array fails at conversion; arrays of module functions and non-capturing arrows are `fn` pointers.

## Typed arrays

`Uint8Array`, the other integer typed arrays, `Float32Array` and `Float64Array` are covered under [Bytes and binary data](bytes.md).
