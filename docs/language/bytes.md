---
title: Bytes and binary data
---

# Bytes and binary data

## Borrowed `Uint8Array` parameters

After a null or undefined guard, a local holding an optional `Uint8Array` can pass its bytes to a function that changes them in place. The caller observes those writes through the same local.

Required parameters typed as the built-in `Uint8Array` accept Rust byte slices (`&[u8]`). A parameter typed as `Uint8Array | Uint8ClampedArray` now takes a Rust enum with a separate variant for each kind. This preserves the runtime tag for `instanceof` and `Object.prototype.toString`.

- Supported: read-only length, numeric indexing, relative read-only subarray windows, and fixed-position `const` destructuring of a byte binding.
- Missing bytes compare as JavaScript `undefined` against numeric values or other byte reads, and work with numeric `??` defaults.
- Inputs are plain byte sequences, without JavaScript subclassing, custom iteration, resizing or detachment.
- Comparing by identity, and returning a parameter the function changes, use [shared ArrayBuffers](#shared-arraybuffers), as the owned model cannot express them.
- A parameter the body assigns (`dat = withDictionary`) owns a copy of the bytes it was given, so it can hold the new array.

## Unions of typed arrays

All ten numeric typed array kinds can appear together. For example, a parameter typed as `Int8Array | Uint16Array | Float32Array` supports numeric indexing, `.length`, `.byteLength`, `for...of`, spread, `Array.from`, numeric typed array constructors and their `from` methods. Each read uses the selected array’s element type. A `Float16Array` still counts two bytes per element when the same union also admits a `Float32Array`. Comparing two such unions with `===` compares identity: the program then uses [views of shared ArrayBuffers](#unions-of-views-and-buffers).

A union can also mix a `Uint8Array`, a `Buffer`, an array of numbers, a string, `null` and `undefined` (`string | Uint8Array | Buffer | null`). `.length`, element reads and writes, `Buffer.isBuffer`, `instanceof`, truthiness, `new Uint8Array(x)`, `target.set(x, at)`, `Buffer.concat(list)`, `join` of a list of them and conversion to a string each act on the member the value is. Where the program [shares memory between views](#views-that-share-their-typed-array), the `Uint8Array` member is such a view.

## Owned typed arrays

`Uint8Array` locals, results and record fields, and `Uint8ClampedArray`/`Int8Array`/`Uint16Array`/`Int16Array`/`Uint32Array`/`Int32Array`/`Float32Array`/`Float64Array` parameters, locals, results and record fields are Rust `Vec<u8>`/`Vec<u8>`/`Vec<i8>`/`Vec<u16>`/`Vec<i16>`/`Vec<u32>`/`Vec<i32>`/`Vec<f32>`/`Vec<f64>`. A `Uint8ClampedArray` stores a number clamped to 0 to 255 and rounded to the nearest integer, ties to even (NaN is 0). A `Float64Array` keeps every number as it is (NaN, `-0`, infinities, subnormals); a `Float32Array` stores the nearest single-precision number (ties to even, as `Math.fround`), keeping NaN and `-0`.

`BigInt64Array` and `BigUint64Array` are `Vec<i64>` and `Vec<u64>`. A stored bigint keeps its low 64 bits (as `BigInt.asIntN(64, v)` / `BigInt.asUintN(64, v)`), and an element read is a `bigint` (`undefined` outside the array). They support `new BigInt64Array(length | bigintArray | sameKindArray)`, `BigInt64Array.from(iterable, mapFn?)` and `of(...)`, element reads and writes, compound element assignment (`a[i] += 1n`, `a[i]++`; past the end the element reads as `undefined` and the operator throws Node's `TypeError: Cannot mix BigInt and other types, use explicit conversions`, which fails at conversion inside a `try` block with a `catch` clause), `length`, `byteLength`, `for...of`, `slice`, `set` (from bigints or the other 64-bit kind, same bits), `fill`, `join`, `indexOf`/`lastIndexOf`/`includes`, `at`, `sort`/`reverse` as statements, `toSorted()`/`toReversed()`/`with`, the callback methods (`map` and `filter` make a new array of the same kind), `subarray` views (see [Views that share their typed array](#views-that-share-their-typed-array)), string conversion (the elements joined with commas), `JSON.stringify` (`{}` when empty, else the `TypeError: Do not know how to serialize a BigInt` JavaScript throws), console output (`BigInt64Array(2) [ 1n, 2n ]`), `structuredClone`, passing and returning, record fields and `crypto.getRandomValues`. A `DataView` over one's `buffer` makes them [views of a shared buffer](#shared-arraybuffers). An alias that changes the array (`const b = a; b[0] = 1n`) makes them views of a shared buffer.

`Float16Array` uses `Vec<f32>` with every element rounded directly from a JavaScript number to binary16 on assignment. Rust can represent each resulting value exactly in an `f32`. JavaScript `byteLength` counts two bytes per element. A Rust caller supplying an array should pass binary16-rounded values. Include `esnext.float16` in the TypeScript libraries for this type and the corresponding DataView methods.

- `new Uint8Array(length | numberArray | typedArray)`. Lengths use ToIndex. NaN becomes zero and fractions truncate toward zero. Negative integers, infinities and values above the maximum safe integer raise a catchable `RangeError`.
- Numeric typed arrays support `of(a, ...values, b)`. Arguments are evaluated in order, then each number is converted to the destination element type.
- `Uint8Array.from(source, mapFn?)` and the other numeric typed array constructors accept ordinary arrays, typed arrays, Sets, Map keys or values and generators. A mapper can also read a string by Unicode code point. The iterable is exhausted before `mapFn(value, index)` runs. The mapper must return numbers. Passing a `thisArg` is unsupported.
- `.length`, `.byteLength`, element reads (`undefined` when out of range).
- Element writes, `x[i] = f(x[i])` and `x[i]++`/`x[i]--` statements (also on number arrays, where they are `x[i] += 1`) with ToUint8/ToInt8/ToUint16/ToInt16/ToUint32/ToInt32 wrapping (writes outside the array are ignored, as in JavaScript).
- `.set(source, offset?)` (a catchable `RangeError` before any writes when the source does not fit), `.fill(value, start?, end?)`, `.slice` (a copy), `.subarray` (a borrowed window), `for...of` and returning.
- `copyWithin(target, start, end?)` moves elements in place, including overlapping ranges. Negative positions count from the end and an omitted or undefined end means the array length. The receiver and arguments run once in order. Using the result keeps the same array identity.
- A read-only local such as `const part = makeBytes().subarray(start, end)` keeps the temporary byte array alive. The receiver runs once before the bounds, including for nested windows.
- Read-only windows of other numeric typed arrays preserve their element kind. For example, `words.subarray(-2)` on a `Uint16Array` selects up to two elements. The compiler can copy the window when no writes, identity comparisons, byte offsets or backing buffer reads can reveal the copy.
- For inline and local read-only windows over a whole `Uint8Array`, `part.byteLength` measures the window and `part.buffer.byteLength` measures the original array. A borrowed slice passed into a function carries only the bytes visible to that function. Its length cannot account for a larger buffer in the caller.
- A returned `subarray` of a typed array local the function owns (also as a field of a returned object literal), when the return names the array nowhere else except for `.length` and element reads: nothing else can see the buffer afterwards, so the window is copied out.
- `.join(separator?)`, `.indexOf(x, fromIndex?)`, `.lastIndexOf(x, fromIndex?)` and `.includes(x, fromIndex?)`, as on a number array of the elements (also on borrowed `Uint8Array`s).
- `.reverse()` and `.sort()` (numeric order; for float arrays `-0` before `+0` and every NaN last) as statements on a local or a parameter the function changes; using their result (the receiver itself) makes the kind [a view of a shared buffer](#shared-arraybuffers). `sort(compare)` and `toSorted(compare)` call `compare` in the order of V8's merge sort for typed arrays, on owned arrays, shared handles and views.
- `new Int32Array(n).fill(value)` (any typed array) as a value: a new array of the value converted to the element type.
- `some`, `every`, `find`, `findIndex`, `reduce` and `forEach` over a typed array (or its `subarray`) held by a name, as over a number array; the callback may not use that array.
- `[...bytes]` and `Array.from(bytes)` of a `Uint8Array`, `Uint32Array` or `Int32Array` give a number array.
- `keys()`, `values()` and `entries()` of a typed array (any kind, bigint arrays too) spread, go to `Array.from`, drive `for...of` and are iterators: the indexes, the elements as numbers or bigints, and `[index, element]` pairs.
- `map` and `filter` make a new typed array of the same kind (the callback may take the element and index, not the array). `String(x)` and templates join the elements with commas; `console.log(x)` shows the array as `util.inspect` does.
- `x.set(x)` and `x.set(x.subarray(...))` read the source in full before writing, as JavaScript does when source and target share a buffer.
- `for (const e of x)` over a typed array local the body changes (or a view of it) reads the current element at each step, as JavaScript's iterator does (a typed array's length never changes).

### Ownership rules

- A function that writes into a `Uint8Array` parameter takes `&mut Vec<u8>` and callers pass a local they own.
- Because a subarray shares memory in JavaScript, a window of an owned array is only allowed when the array does not change afterwards in the function, as a [view that shares it](#views-that-share-their-typed-array), or, for `const w = o.subarray(a, b)` written through (element writes, `set`, `fill`, passed to a function that changes it), when `o` is not used at all until `w`'s last use and is a local the function owns (not a parameter, closure capture or loop borrow): then `w` is a mutable window of `o` (`&mut o[a..b]`, the writes land in `o`). Otherwise it fails closed; an argument may read a typed array lent mutably to the same call only through a copy (`f(x, x.slice())`).
- Owned `Uint8Array`s are also class fields (`private chunks: Uint8Array[] = []`), elements of arrays, Map and dictionary values and tuple elements; an array parameter of them (`readonly Uint8Array[]`) borrows a slice of owned arrays.
- A value that keeps a borrowed `Uint8Array` parameter (pushing it into a field, storing it in a record) holds a copy, which is unobservable only when no other reference to those bytes survives. So every caller must pass fresh bytes (a `new` or literal, or a call result other than `subarray`, `fill`, `set`, `sort`, `reverse` or `copyWithin`, which return a view of or the receiver itself), or a local at its last use (no later use of it or of a local initialized from it, such as a `DataView` over its buffer, no closure using it, and not inside a loop it outlives). A parameter passed on as it is makes the same demand of its own callers.
- An optional `Uint8Array` (`data?: Uint8Array`, `Uint8Array | undefined`) is owned and passed by value, like other optional collections.
- A `const` local bound to a typed array read from a record owns a copy; see [Records](records.md#records).

### Stored views

A view (`bytes.subarray(...)`, or one of a whole `ArrayBuffer`) shares its source's bytes in JavaScript. Storing a view as owned bytes copies it: returning it, keeping it in a record or class field, or pushing it into an array. The copy is exact when no code writes those bytes while both can be read, because reading the copy and reading the source then see the same bytes. A whole-program analysis proves this (`src/aliases.mjs`, which does the same for [other collections](sharing.md#copies-that-need-no-handle)):

- **Memories:** every byte value gets the set of places that may have made its bytes. Those places are a `new`, a `slice`, a host result, or a parameter of a function called from outside the program. A view has the same set as its source.
- **Flows it follows:** locals, parameters (calls to the program's own functions and methods), returns, record fields (one per field name), and containers (array, Map and Set elements, and values passed to or returned from function values, which share one summary).
- **Writes it looks for:** element writes and increments; `set`, `fill`, `copyWithin`, `sort` and `reverse`; DataView setters; `crypto.getRandomValues` and `encodeInto`; and host functions given the bytes.
- **Fills that do not count:** writes that fill a fresh local typed array (`const out = new Uint8Array(n)`) before anything else can see it. That means before it is returned, stored, passed or viewed, and not in a loop that also does one of those.

If a write may reach a stored view's bytes, conversion fails with "the program may write them". Store a `slice` (a copy in JavaScript as well) instead.

The same analysis lets an owned `Uint8Array` local be stored and still used afterwards (`concatBytes([typeBytes, data])` and later `concatBytes([length, typeBytes, data, crc])`), or stored on each pass of a loop it was declared outside: it is stored as a copy when nothing writes its bytes; otherwise conversion fails as for any array stored in a value and used again.

### Views that share their typed array

`const v = x.subarray(a, b)` of a typed array local `x` the function owns (a `const`, not a parameter, closure capture or value read from another collection) shares `x`'s elements as in JavaScript when `x` stays in use while `v` is (or is used in a loop that also uses `v`), when `v.byteOffset` or `v.buffer.byteLength` is read, or when `x` is a `BigInt64Array` or `BigUint64Array`. The bounds are resolved when the view is made, as `subarray` resolves them (a typed array never changes length), and each use of `v` borrows that window of `x` afresh, so writes through `x` show through `v` and writes through `v` land in `x`. `v.byteOffset` is the window's start in bytes and `v.buffer.byteLength` is `x`'s byte length.

`v` may be indexed and written, measured, read and changed by the typed array methods (`set`, `fill`, `sort`, `join`, `indexOf`, `reduce`, `map`, ...), iterated, converted to a string, logged, filled by `crypto.getRandomValues`, used as the source of a `set` and passed to the program's own functions. Storing or returning it, capturing it in a closure, using it in an async function or generator, putting `x` into another value while `v` is in use, and a call that names both `x` and `v` (other than `set`) fail at conversion or fall back to the rules below.

### Typed arrays held by other values

A typed array read from an array (`rows[0]!`, a `for...of` element) is a copy until something changes it. An element write through it (`rows[0]![i] = v`, `rows[0]![i]! += v`, `rows[0]![i]!++`), or `crypto.getRandomValues(rows[0]!)`, changes the typed array the outer array holds in JavaScript, so its kind becomes a [shared handle](sharing.md#representation) and the change lands there. A typed array class field is written in place under the object's lock (`this.words[i] = v`, `this.words.fill(0)`, `crypto.getRandomValues(this.words)`).

### Writable windows

`const w = o.subarray(a, b)` of an owned local `o` (a `Uint8Array` or another numeric typed array) can also be written through: element writes, `set` and `fill`, or passing `w` to a function that changes its parameter (fflate's deflate writes its output this way). `w` is then a mutable borrow of `o`'s window (`&mut o[a..b]`), so every write lands in `o` at once, as through a JavaScript view; a `break`, `continue`, `return` or throw leaves nothing to write back. The compiler requires:
- `o` is a local the function owns (not a parameter, closure capture or loop borrow), and it is not read, written or captured by a closure from the window's start through its last use, nor used in a loop that also uses `w` when `w` is declared outside it;
- `w` is only indexed, measured, read (`slice`, `indexOf`, `join`, ...), written or passed to calls: it is not stored, returned, viewed again or captured;
- no `await` or `yield` comes between the window's start and its last use.

The start of the window is resolved as `subarray` resolves it, so negative bounds count from the end and bounds are clamped.

### `ArrayBuffer`

An `ArrayBuffer` is its bytes: owned bytes (`Vec<u8>`) where a value keeps it (locals, results, fields), a borrowed read-only slice as a parameter, like a `Uint8Array`. A program that does more with its buffers, such as typed arrays of other kinds over them, views of part of a buffer or `transfer`, uses [shared ArrayBuffers](#shared-arraybuffers) instead. In this owned model, the one detaching operation is [`structuredClone(x, { transfer: [x.buffer] })`](host-apis.md#structuredclone) of a typed array local nothing else holds.

- `new ArrayBuffer(length)` (zero-filled, with the same length conversion as typed arrays and the `ArrayBuffer` range error message), `byteLength` and `slice(start?, end?)` (a copy).
- `new Uint8Array(buffer)` and `new DataView(buffer)` view the whole buffer and share its bytes. A `const` view of a `const` buffer local (or a parameter) is the buffer under another name: writes through any view show through the others and the buffer, as in JavaScript (`const out = new ArrayBuffer(n); const view = new DataView(out); const bytes = new Uint8Array(out); ...; return out;`). Elsewhere the view takes the buffer: a fresh buffer (`new Uint8Array(build())`), or a local at its last use.
- `const view = new DataView(new ArrayBuffer(n))` owns its fresh buffer.
- `new Uint8Array(values).buffer` and `Uint8Array.of(...values).buffer` transfer the whole backing store. A `const` local initialized by either constructor can transfer its buffer at its last use. Borrowed windows may hide bytes outside the view, so they cannot transfer their buffer.
- `x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength)` is a copy of the bytes `x` views.
- A type assertion of owned bytes (`as ArrayBuffer`, `as Uint8Array`) keeps them owned.

`ArrayBuffer | Uint8Array` uses a tagged union with owned bytes. `instanceof`, `ArrayBuffer.isView` and `Object.prototype.toString.call` distinguish the two members. Both support `byteLength`. Use `x instanceof Uint8Array ? x : new Uint8Array(x)` to read either as bytes. Where this is not enough (the union is kept and its bytes change, or it is compared by identity), and for unions with other typed arrays or a `DataView`, the program uses shared ArrayBuffers, whose [unions](#unions-of-views-and-buffers) hold handles.

Passing two views of one buffer to a call that changes them, and keeping a view of a buffer that is used again beyond the [views that share their typed array](#views-that-share-their-typed-array), are beyond this owned model, so such a program uses [shared ArrayBuffers](#shared-arraybuffers).

### Shared ArrayBuffers

JavaScript's full buffer model is used when a program needs it. In that model an `ArrayBuffer` is a handle to its bytes and a detached flag. A typed array or `DataView` is a handle to a buffer, a byte offset, a length and an element kind (`native/src/host/views.rs`, after Boa's `ArrayBuffer` and typed arrays). An element is the native-endian bytes at `byteOffset + index * size`, so every view of a buffer sees what every other view wrote, as in Node.js on a little-endian machine.

Like [shared collections](sharing.md#which-collections-are-shared), this is decided for the whole program, per typed array kind. A kind becomes a view kind when the program does something the owned model cannot follow:

- a typed array of another kind over a buffer (`new Float32Array(bytes.buffer)`, `new Uint16Array(buffer)`, `new DataView(floats.buffer)`, `new BigInt64Array(buffer)`);
- a typed array over part of a buffer (`new Uint16Array(buffer, 4, 3)`);
- `buffer.transfer(length?)`, `buffer.transferToFixedLength(length?)` or `buffer.detached`;
- a resizable buffer (`new ArrayBuffer(n, { maxByteLength })`, `resize`, `resizable`, `maxByteLength`);
- a `SharedArrayBuffer`, or `Atomics` on a typed array;
- the `buffer` of a typed array whose kind is not yet a view kind, in a program that already has view kinds;
- anything else the owned model cannot express: a `DataView` write over borrowed bytes or a window, a view or window kept while its source is written or read, a `DataView` of given bytes kept in a field (`this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)`), identity (`===`), a parameter the function changes and returns, an alias that changes the array, an `ArrayBuffer` viewed more than once, `crypto.getRandomValues` of an element, and the failures of the [shared handles](sharing.md). Where the views cannot express the program either, the owned model's error is reported.

The program is then lowered again with those kinds as views. Every `ArrayBuffer` becomes a handle, and `Uint8Array` and `DataView` become view kinds as well, because the owned model's buffer idioms are built on them. Every other kind stays owned. A program that does none of these things compiles exactly as before. `TS_TO_RUST_TRACE_SHARING=1` prints each kind made a view kind, and why.

Supported on views:

- `new XArray(length | numbers | typedArray | buffer, byteOffset?, length?)`, `new DataView(buffer, byteOffset?, byteLength?)` and `new ArrayBuffer(length, { maxByteLength }?)`, with Node.js's `RangeError`s (`start offset of Float32Array should be a multiple of 4`, `Invalid typed array length: 3`, `Start offset 12 is outside the bounds of the buffer`, `Invalid DataView length 7`, `Invalid array buffer max length`, ...) and `TypeError`s for detached buffers.
- `BigInt64Array` and `BigUint64Array` views. Their elements are bigints: a write keeps the value's low 64 bits, and a read gives them back signed or unsigned. They support the same operations as the other kinds, from bigints or another 64-bit view. A compound write past the end (`a[9]! += 1n`) throws Node's `TypeError`, which fails at conversion inside a `try` block with a `catch` clause. The `DataView` methods `getBigInt64`, `getBigUint64`, `setBigInt64` and `setBigUint64` take either byte order.
- `length`, `byteLength`, `byteOffset`, `buffer` and `BYTES_PER_ELEMENT`.
- Element reads (`undefined` outside the view), writes (converted as for owned arrays: modular integers, clamped bytes, binary16 and binary32 rounding) and compound writes, `fill(value, start?, end?)`, `set` from numbers or another view (read in full before any write, even over the same buffer), `subarray` (a view of the same buffer), `slice` (a view of a new one), `copyWithin(target, start, end?)`, `reverse()` and `sort()` (numeric order; in float arrays `-0` before `+0` and every NaN last, as in Node.js).
- The `DataView` number methods (`getInt8` to `getFloat64`, `getFloat16`, and the matching setters) with either byte order.
- Reading methods (`join`, `indexOf`, `at`, `includes`, `toString`, `toSorted`, `with`, ...), the callback methods (`map`, `filter`, `forEach`, `reduce`, `find`, ...), `for...of`, spreads, `Array.from`, `String(x)`, templates and `console.log`. See [reading a view while it changes](#reading-a-view-while-it-changes).
- `buffer.byteLength`, `slice`, `transfer`, `transferToFixedLength` and `detached`. A transfer moves the bytes into a new buffer and detaches the old one. `transfer` keeps a resizable buffer resizable, with the same `maxByteLength`.
- Views and buffers kept in fields, arrays and results, passed to functions and compared with `===`, also when one side may be `undefined` (`h.views[0] === first`): they are handles, so every holder sees the same bytes.
- `Object.prototype.toString.call(x)` of a view or buffer gives its tag (`[object SharedArrayBuffer]` for a shared one).
- Host functions that read bytes (`TextDecoder.decode`, `crypto.subtle.digest`, ...) get a copy of a view's or a buffer's bytes, when nothing else in the call can write them first.

#### Unions of views and buffers

A union of views and buffers (`Uint8Array | ArrayBuffer`, `DataView | Float32Array`, also with `null`, `undefined`, strings, numbers, booleans, arrays or class instances) holds the handle itself, in parameters, locals, fields, array elements, Map values and results. A write through the value is seen by every other view of the buffer.

- `x instanceof Uint8Array` (or another typed array, `DataView`, `ArrayBuffer`, `SharedArrayBuffer`), `ArrayBuffer.isView(x)`, `typeof x`, truthiness and `Object.prototype.toString.call(x)` test the value held.
- `x.byteLength`, `x.byteOffset`, `x.buffer`, `x.length` and `x[i]` read the member held, where every member TypeScript leaves has the property. `x?.byteLength` works too.
- `===`, `!==` and `Object.is` compare the handles, also with a value of one member type or of another such union.
- `new Uint8Array(x)` views an `ArrayBuffer` and copies a typed array.
- `for...of` over a union of typed arrays and arrays of numbers reads the elements before the first step, so conversion fails when the body may write one, awaits, yields or calls the program's own functions.
- Host functions that read bytes take the union like its members.

These fail at conversion: writing an element of the union or calling a method of it before narrowing it, converting it to a string, `console.log` and `JSON.stringify` of it, `indexOf` and `includes` in an array of them, such a union as a Map or Set key, a `Date` in the union, and passing it as `unknown`. Narrow it with `instanceof` first.

#### Resizable buffers and views out of bounds

`new ArrayBuffer(n, { maxByteLength })` makes a resizable buffer. `resize(length)` cuts it or extends it with zeros, up to `maxByteLength`. A view made without a length (`new Uint8Array(rab)`, `new DataView(rab, 2)`, or `subarray(start)` of such a view) tracks the buffer's length: its `length` is the whole elements that fit after its offset. The rules follow ECMAScript's IsTypedArrayOutOfBounds, as Boa and V8 implement them. A view is out of bounds when its buffer is detached, when the buffer is shorter than its offset, or, for a view with a fixed length, when it no longer reaches the view's end. An out-of-bounds typed array has `length`, `byteLength` and `byteOffset` 0. It reads `undefined` and ignores writes. Its methods throw Node's `TypeError` (`Cannot perform %TypedArray%.prototype.join on a detached ArrayBuffer`), and `console.log` shows it empty. An out-of-bounds `DataView` throws on `byteLength`, `byteOffset` and every get and set, as in Node.js.

#### Reading a view while it changes

`for (const x of view)` reads the view live, as JavaScript's array iterator does. At each step it reads the view's length, then the element at the index. A view that goes out of bounds during the loop throws `Cannot perform Array Iterator.prototype.next on a detached ArrayBuffer`. The body can write the view, resize its buffer or call the program's own functions.

A callback method reads its length once, then each element when the callback's turn comes, so a callback that writes the view sees its own writes. A program that can detach or shrink a buffer (`transfer`, `resize`, `structuredClone` with a transfer list) could leave a callback an index the view no longer has. JavaScript passes `undefined` for such an index, so such a callback method fails at conversion when its callback may write.

Spreads, templates and `String(x)` read the view where they stand, so a later write in the same expression does not change what they read. A view given to a built-in function (`console.log(view, ...)`, `Array.from(view)`) and the arguments of a reading method (`view.indexOf(x, from)`) are read once all the arguments have run. Conversion fails when a later argument may write the view.

#### SharedArrayBuffer and Atomics

A compiled program has one thread, so a `SharedArrayBuffer` is an ArrayBuffer that is never detached. It is not resized but grown: `new SharedArrayBuffer(n, { maxByteLength })`, `grow`, `growable`, `maxByteLength`. `slice` gives a new `SharedArrayBuffer`. Typed arrays and DataViews over it behave as over an ArrayBuffer.

`Atomics.load`, `store`, `add`, `sub`, `and`, `or`, `xor`, `exchange` and `compareExchange` work on integer typed arrays over either kind of buffer. With no other thread, each one is the plain read and write, which is exact. They check the view and the index as Node.js does (`Invalid atomic access index`). `store` returns its value as an integer, and the others return the old element. `Atomics.notify` returns 0, because no thread waits. `Atomics.isLockFree(n)` is true for 1, 2, 4 and 8, also in a program with no typed array over a buffer. `Atomics.wait(view, index, value, timeout?)` on an `Int32Array` or `BigInt64Array` over a `SharedArrayBuffer` answers as Node.js's main thread does when no other thread exists: `"not-equal"` when the element differs from the value, else `"timed-out"` after blocking for the timeout (a negative timeout waits 0 ms; no timeout, or `NaN`, blocks for ever, as in Node.js). A view over an `ArrayBuffer` throws V8's `TypeError` (`[object Int32Array] is not a shared typed array.`), and an index out of range its `RangeError`. These fail at conversion:

- `Atomics.wait` on a typed array of another kind (a `TypeError` in Node.js).
- `Atomics.waitAsync`. Node.js settles its promise from tasks of V8's platform. With no other thread, measured with Node.js 24: through its timeout, a task whose libuv timer starts when the loop's poll phase first runs, so its order among timers of the same delay depends on how long Node.js took to start; or through `Atomics.notify` on the same thread, a task the poll phase runs (after due timers, before immediates), an order that is fixed but not implemented. A pending wait does not keep Node.js running.
- `structuredClone` of a `SharedArrayBuffer`, which shares its memory with the clone.
- Console output of a buffer handle.

### The buffer of a returned window

A streaming buffer often grows inside a function that returns a window of it, and the caller then widens the window back to the whole buffer (fflate's `Inflate`):

```ts
function inflt(dat: Uint8Array, st: State, buf: Uint8Array): Uint8Array {
  // ... writes into buf, or into a larger copy it assigns to buf ...
  return buf.subarray(0, st.b);
}
const dt = inflt(this.p, this.s, this.o);
this.ondata(slc(dt, bts, this.s.b));
this.o = new Uint8Array(dt.buffer, dt.byteOffset); // the whole (possibly grown) buffer
```

`new Uint8Array(dt.buffer, dt.byteOffset)` and `new Uint8Array(dt.buffer)` are the whole buffer, sharing its bytes as in JavaScript, when:

- `dt` is a `const` local bound to a call of a function whose every `return` (each arm of a conditional) is `buf.subarray(0, end?)` (also `subarray()`) or a whole Uint8Array, of bytes that start their buffer and cover it.
- The compiler proves that the bytes start and cover their buffer. It follows each value back to where the value was made, through locals and parameters (every call site of a function that is only called by name), and through class fields (the initializer and every write). The value must come from `new Uint8Array(length | values | typedArray | buffer)`, `slice`, `Uint8Array.of`/`from`, a function whose results all qualify, or this constructor itself.
- `dt` is only read (elements, `length`, `byteLength`, `byteOffset`, `slice` and other reading methods, arguments of parameters that only read). It is not captured by a closure, and it is not used after the constructor. The constructor is in the block that declares `dt`, outside loops and functions within that block.

Such a function returns its bytes with the window's end, resolved as `subarray` resolves it, and makes `Uint8Array`s [shared handles](sharing.md#representation). `dt` holds a copy of the window, as for other calls of the function. The constructor gives back the function's bytes. `dt.byteOffset` is 0. Anything else fails at conversion and names the rule it breaks: a window that may start after its buffer's first byte, an offset other than `dt.byteOffset`, `dt` written, viewed again or read after the constructor, or a constructor inside a loop.

A read-only `const w = bytes.subarray(a, b)` of shared bytes is exact as a copy when nothing can write bytes before its last use. Its uses follow it in its block. Each use reads it, or is the source of the `set` call that is its last use. `set` reads all of its source before it writes, even within one buffer. Nothing from the declaration up to that `set` calls code, writes elements, or allocates other than a typed array from a length: fflate's rolling window `const w = this.o.subarray(b - 32768, b); if (this.o.length > n) this.o = new Uint8Array(m); this.o.set(w);`.

### Not supported

A callback over an array of owned `Uint8Array`s (`chunks.map((chunk: Uint8Array) => chunk.length)`) may declare its parameter `Uint8Array`: it borrows the element.

Typed arrays over part of a buffer and typed arrays of other kinds over an `ArrayBuffer` use [shared ArrayBuffers](#shared-arraybuffers). Using the result of `sort`/`reverse` or aliasing a typed array makes the kind a view. Operations that panic on a RangeError fail at conversion inside a `try` block with a `catch` clause.

## `DataView`

### Over owned bytes

`new DataView(bytes.buffer)` over an owned `Uint8Array` supports, through a `const` view or inline:

- integer reads and writes from 8 through 32 bits, plus signed and unsigned 64-bit BigInts using `getBigInt64`, `getBigUint64`, `setBigInt64` and `setBigUint64`.
- floating-point reads and writes at 16, 32 and 64 bits. Writes to smaller formats round directly to nearest with ties to even.

Returning such a view returns the bytes.

**NaN.** `getFloat16` preserves the sign and payload and sets the quiet bit. `setFloat16` canonicalizes the payload and preserves the sign. For wider formats the following rules apply.

- a NaN constant (`NaN`, a failed `Number(..)` parse and the like) is the quiet NaN `7FF8000000000000`, which `setFloat32` writes as `7FC00000`;
- a NaN read with `getFloat64` keeps its sign and payload, even a signaling one, when written back with `setFloat64`. (V8 sets the quiet bit of a NaN it stores in a number array, so a signaling NaN, which only a read produces, that passes through an array is written quieted in Node.js and unchanged by compiled code.)
- `getFloat32` widens a NaN, and `setFloat32` narrows one, as the hardware does and V8 with it: the sign and the payload's top bits, with the quiet bit set (`FF812345` reads as `FFF82468A0000000`; `7FF01234DEADBEEF` writes as `7FC091A6`).

A NaN that arithmetic produced (`0 / 0`, `Infinity - Infinity`, `Math.sqrt(-1)`) has the bits the hardware gives it, in V8's interpreter as in compiled code (on x86-64 `FFF8000000000000`, with the sign bit set). V8's optimizing compiler folds some such operations to `7FF8000000000000`, so Node.js itself can write either for the same expression, depending on how hot the code is; Rust's optimizer can likewise fold a NaN whose operands are constants.

### Borrowed views

Built-in `DataView` parameters are borrowed byte slices covering only the view's visible bytes. Use `view.byteLength` to read the size of that slice. The full backing size (`view.buffer.byteLength`) is unavailable through a borrowed parameter. A checked constructor also accepts the exact idiom `new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)` for one `Uint8Array` binding.

`new DataView(buffer, offset, length?)` reads a window of an `ArrayBuffer` binding. For a `Uint8Array`, use `new DataView(bytes.buffer, bytes.byteOffset + offset, length?)`. Owned bytes also allow `new DataView(bytes.buffer, offset, length?)`. Offsets and lengths use ToIndex. A window outside a known complete buffer raises a catchable `RangeError`. A window past the end of a borrowed `Uint8Array` can panic because JavaScript may have access to more bytes in its backing buffer.

- Integer, BigInt and floating-point reads support numeric offsets and little-endian flags (default big endian).
- Out-of-window reads return a typed error. A module with these reads uses a shared `ReadError` for propagated range and strict text decode errors.
- `DataView` writes over borrowed bytes or a window, and view identity, make the program use [shared ArrayBuffers](#shared-arraybuffers).

In a program with a `try` statement or async code, `DataView` range errors are catchable, with JavaScript's names and messages (see [Errors](errors.md#built-in-rangeerrors)).

## Text encoding

### `TextEncoder`

`new TextEncoder().encode(text)` (inline or through a `TextEncoder` constant, also one imported from another module) returns UTF-8 bytes with lone surrogates replaced by U+FFFD.

### `TextDecoder`

One-shot built-in `TextDecoder.decode(bytes)` supports replacement and fatal UTF-8, UTF-16LE and UTF-16BE with literal constructor options and optional BOM preservation. Every other WHATWG label, the single-byte legacy encodings (`windows-1252`, `latin1`, `iso-8859-2`, ...), labels computed at run time and decoders stored as values come from the [host platform layer](host-apis.md#textdecoder).

- Its input is a `Uint8Array` parameter, window or owned value (such as `Uint8Array.from(...)`).
- Construct the decoder inline or bind it at module scope with a `const`, optionally annotated as `TextDecoder`. An exported one is a single object its importers share, a value of the [host decoder](host-apis.md#textdecoder); an entry module cannot export a `TextEncoder`. Literal labels and options can use `as const`. An explicit `undefined` label selects UTF-8, as in `const decoder: TextDecoder = new TextDecoder(undefined, { fatal: true })`.
- A function that can throw from fatal decoding, directly or through a checked call, returns Rust `Result<T, TextDecodeError>` unless the module also needs the shared `ReadError` for `DataView`. Other signatures remain infallible.
- In a module that throws its own errors, the error is the shared `Error` (a `TypeError`); with a `try` statement in the module, its message names the encoding as in JavaScript, and fatal decoding errors are catchable.
- For incremental decoding, pass `{ stream: true }` with each chunk and finish with `decode()` or a final `decode(bytes)`. The [host decoder](host-apis.md#textdecoder) retains incomplete sequences and BOM state between calls.
