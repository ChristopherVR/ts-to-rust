---
title: Semantics and limitations
---

# Semantics and limitations

The compiler's contract is that a converted program behaves as it does in Node.js. This page collects the places where that contract has deliberate edges, and the features that are not supported yet.

## Status by area

| Area | Status |
|---|---|
| Numbers, `bigint`, `Math`, integer operators | Supported |
| Strings, template literals, regular expressions | Supported, UTF-16 exact; literal patterns only |
| Arrays, tuples, records, dictionaries, `Map`, `Set` | Supported as values, and as shared handles where the program aliases a collection it changes |
| `WeakMap`, `WeakSet`, `WeakRef`, `FinalizationRegistry` | Support class instances, object types with identity, `object` keys and non-registered symbols. Map values that are collections must be readonly |
| `Uint8Array` and the other integer typed arrays, `Float16Array`/`Float32Array`/`Float64Array`, `DataView`, `TextEncoder`/`TextDecoder` | Streaming decode for supported encodings, no shared `ArrayBuffer`s |
| Functions, closures, owned function values, generics, rest parameters | Supported |
| Classes, inheritance, accessors, `Error` subclasses | Supported, also generic classes, classes extending `Array`, static blocks, module-level class expressions, classes in functions, decorators (standard and `experimentalDecorators`), `accessor` fields and mixins; reference cycles are collected |
| `throw`, `try`/`catch`/`finally` | Supported |
| `async`/`await`, promises, `setTimeout`, `setInterval`, `queueMicrotask` | Supported with Node's job order, including [async generators and `for await`](language/async.md#async-generators-and-for-await) and `process.nextTick` |
| `Date` | UTC and local time, ISO and legacy parsing, UTC and ISO formatting, selected locale formats |
| Modules, path aliases, package exports, import cycles, default exports | [Static and constant-path dynamic imports](modules/resolution.md), namespace access, source locations and deterministic top-level `await` |
| TypeScript packages from source (`--package-source`) | [Package graphs](modules/typescript-packages.md) with explicit package selection |
| JavaScript packages from source (`--compile-package`) | CommonJS packages including [xmldom’s parser, DOM and serializer](modules/javascript-packages.md) |
| Interop mode (`--interop-package`) | Synchronous APIs and [promise results](modules/interop.md#promises-and-the-event-loop) |
| Host APIs | Selected [host APIs](language/host-apis.md) including file I/O, paths, URLs and Web Crypto |

The construct-by-construct reference, including every case that fails at conversion, is in [Language support](language/index.md).

## Where compiled code differs from Node

These are known, documented differences. Each is either unobservable to a well-typed program or rejected where a program could observe it.

| Area | Node.js | Compiled code | Details |
|---|---|---|---|
| Host globals | `process`, `window`, `fetch`, `crypto`, ... exist | `globalThis` holds only ECMAScript built-ins; feature detection takes the fallback path | [Host feature detection](language/control-flow.md#host-feature-detection) |
| Failed non-null assertion | Continues with `undefined` (or throws `TypeError` on a property read) | Panics | Rejected inside `try` with `catch`. [Non-null assertions](language/control-flow.md#non-null-assertions) |
| Trusted field narrowing | A call may reset a narrowed field and the read continues with `undefined` | The read panics | [Classes](language/classes.md#narrowing-of-fields) |
| Built-in RangeErrors | Throw | Panic, unless the module has a `try` statement | [Errors](language/errors.md#built-in-rangeerrors) |
| `Math.random` | V8's xorshift128+ with a random seed | The same generator with its own random seed; sequences differ, as between Node runs | [Numbers](language/numbers.md#math) |
| `**`, `Math.pow` | The C library's `pow` that Node.js was built with (statically linked on Windows) | The C library's `pow` the program is linked with; on Windows about 2 in 10,000 random operand pairs differ from Node.js in the last bit | [Exponentiation](language/numbers.md#exponentiation) |
| Reference cycles through promises or generators | Collected by the GC | Leak (cycles through fields, arrays, records, dictionaries, `Map` values and function values are collected) | [Classes](language/classes.md#reference-cycles) |
| `WeakRef.deref()`, `FinalizationRegistry` cleanups | V8 may collect unreachable objects and fresh symbols. Cleanups run later or never | Objects die with their last handle or when the cycle collector reclaims them after the job that kept them. Cleanups run as the next host tasks. Symbol targets stay live indefinitely | [Weak collections](language/records.md#weak-collections-and-references) |
| NaN bits written by `setFloat32`/`setFloat64` | A NaN's own bits; a signaling NaN stored in a number array is quieted; some arithmetic NaNs depend on the JIT tier | The NaN's own bits; arrays keep a signaling NaN | [Bytes](language/bytes.md#over-owned-bytes) |
| Dates in local time | ICU time zone data | The host zone and bundled IANA data can differ from ICU for historical dates and aliases | [Dates](language/dates.md#local-time) |
| Unhandled rejections, uncaught errors in callbacks | Print the throw site, the stack and the Node.js version; exit code 1 | Print the first line for an error or the reason for a primitive rejection and exit with code 1 | [Async](language/async.md#unhandled-rejections-and-uncaught-errors) |
| Timer wake-ups | libuv's poll timeout (about 15 ms coarse on Windows) | The thread sleeps until the timer is due. Timers that come due within one coarse wake-up of each other can run in another order (a late wake-up runs a whole list before a list that came due in between), as between Node.js runs | [Async](language/async.md#timers) |
| Timer delay warnings | `(node:pid) TimeoutOverflowWarning: ...` and a `--trace-warnings` hint | `(program:pid) TimeoutOverflowWarning: ...`, no hint | [Async](language/async.md#timers) |
| Module load order | Modules initialize at load | Module data is built lazily on first use; code whose result could depend on the difference is rejected | [Module data](language/module-data.md) |

## Not supported yet

Unsupported TypeScript fails at conversion; an unsupported type names the part that fails it, down to a method's parameter or result (`Store (method find: (path: string | readonly string[]) => number (parameter path: string | readonly string[]))`). Among the larger gaps:

- Mixed `then` getters with incompatible callable signatures or storage of handlers mixed with unsupported objects such as `DataView`, thenables declared without a compiled implementation or interop binding, and stateful thenable literals with runtime-dependent keys, accessor keys that cannot be resolved to one identifier or methods spread from objects outside the same block. See [Async](language/async.md#not-supported).
- Throwing or rejecting with functions or non-error class instances, and preserving custom prototypes, accessors or symbol keys on thrown objects across [interop](modules/interop.md) boundaries. See [Errors](language/errors.md#the-catch-binding).
- Escaping namespace objects, runtime import paths, arbitrary import promise consumers, loader-dependent `import.meta` fields, top-level suspension involving host effects, and cycles that read uninitialized bindings. See [Module resolution](modules/resolution.md).
- Class decorators returning a class not written in the decorator, [local decorators](language/classes.md#decorators-on-local-classes) that use factories with mutable or non-primitive parameters, replace classes, inherit static accessors from another local class, or register instance initializers on classes with constructor parameter properties, mixins with observable constructor identity or runtime-dependent bases, and subclassing built-ins other than `Error` and `Array`. [Classes in functions](language/classes.md#classes-in-functions) cannot be used as values or capture variables that change. Local subclasses inherit static fields and methods. Static blocks can call methods and write through `super` once all fields have initialized.
- [Date formatting](language/dates.md#locale-formatting) requires literals or finite unions of locale strings with a guaranteed match on the compiler’s Node.js installation and a [supported calendar](language/dates.md#calendars). Local date strings use English zone names and fail at runtime with unsupported system locales or unknown zone labels.
- [Records with an open symbol index](language/records.md#dictionaries) require compatible declared field types. Spreads with collection fields, dynamic boxing of these records and some well-known symbol protocols remain unsupported. See [Symbols](language/control-flow.md#symbols) for the supported keys and hooks.
- JavaScript packages beyond the patterns the [JavaScript lane](modules/javascript-packages.md) handles. Package initialization that reads environment variables is evaluated with them unset, and the program fails at start if one is set (a run with `NODE_DEBUG` set does not work yet); other state of the machine the program runs on (`process.platform`, `argv`) fails closed at load time. In the DOCX example, the compiler infers the input to `JSZip.loadAsync` and separates the lookup and insertion calls to `file`. It recognizes the built-in promise constructor in the CRC check. It follows the compression handlers selected by `compressions[method]` in `lib/zipEntry.js`. It also follows the promise returned by `utils.prepareContent` into the first `then` callback in `lib/load.js`. The compiler specializes calls to `newBufferFrom` by argument type. It dispatches mixed string and byte inputs to `Buffer.from` and preserves empty `resolve()` calls in the CRC check. It recognizes the modern Node Buffer feature checks in `lib/nodejsUtils.js` and keeps strings, Buffers and Uint8Arrays distinct in the promise returned by `generateAsync`. The compiler now follows the two-key conversion table and infers the possible stream chunk types. It tracks the Blob feature flag and constructs Blobs from mixed parts. It handles the browser-only `BlobBuilder` fallback and the variadic defaults loop. The compiler follows the argument list forwarded by stream listeners into `utils.delay` and the zero-argument worker methods passed with their receivers. It infers the `decodeFileName` callback and the settings exported by `lib/defaults.js`. Stream metadata can contain both numeric counters and file records. The compiler follows the listener dictionary through its reset to an empty array and tracks the reader returned by the CommonJS factory. The compiler follows the computed pako constructor and the installed `onData` callback. It tracks pako’s private initialization flag and infers `ZStream.state` separately for deflate and inflate, so each sees only its own state class or `null`. Reader arithmetic now distinguishes string concatenation from numeric addition at runtime. It matches reader methods with their overrides even when the base method declares no arguments. It follows the selected `arraySet` and `flattenChunks` exports and tracks the assignments to the bit accumulator and counters before the decode loop. It resolves pako’s typed array constructors, specializes the options merge and follows numeric lookup tables and configuration callbacks. It narrows numeric loop indexes and preserves updates to pako’s shared lookup arrays. The compiler follows the promise into `DataWorker` after the `instanceof` tests in `zipObject.js`. It infers the byte windows returned by `Uint8ArrayReader.readData` and dispatches `slice`, `substring`, `toString` and `charCodeAt` on mixed reader fields. It follows `StringReader` signature searches and mixed numeric, string and missing indexes in lookup tables. Typed array writes preserve the assigned value, including missing source elements, and evaluate the key and value before throwing on a missing receiver. Typed array increments and numeric compound updates preserve index and operand order. The compiler handles mixed inputs to typed array constructors, pako’s chunk copy with `set`, numeric offset expressions on mixed sources, and `String.fromCharCode.apply` in both packages. Optional numeric counter updates in pako loops now type-check. Numeric indexed assignments to mixed reader fields preserve the original value and update aliased storage. Updates through possibly missing dictionary keys still need support. It also infers the worker, compressed content and promise alternatives of `ZipObject._data`. The `interop-docx` example now passes package inference, including the omitted `onUpdate` callback. Direct compilation still fails TypeScript checking across JSZip and pako. The base64 encoder and decoder now pass type checking, and derived workers resolve methods from their imported base classes. The compiler preserves the TypeError from pako’s gzip header checks when the header is always null. The compression worker and filename codec calls now pass type checking with checks for missing functions. The compiler retains the `fileAdd` helper used only by the insertion overload. Inside `fileAdd`, the compiler distinguishes string length from an absent property on compressed data and narrows the subsequent class tests. The compiler handles mixed primitive and record metadata in ZIP headers, byte counts and CRC calculations. Remaining errors include callback receivers, shared array access and optional indexes. Use interop to run JSZip.
- The DOM, `fetch`, workers, streams (including `DecompressionStream` and `CompressionStream`) and [other unsupported host APIs](language/host-apis.md#what-fails-closed).

Each language page ends with the cases in its area that fail at conversion.

## Trust

- The compiler never runs the program it converts, with two exceptions. Module data computed at compile time runs in a fresh, deterministic Node `vm` context, which is not a security boundary (Node's `vm` module does not isolate untrusted code). The initialization of packages compiled from JavaScript is interpreted by the compiler's own evaluator (`src/js-eval.mjs`), which accepts only a deterministic subset without I/O. Compile only sources you trust, as you would when running their build scripts.
- The compiler does not run project build scripts, bundler configuration, plugins or package managers.

## Performance

Native performance depends on the workload. The [checksums example](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples/checksums) includes a benchmark against Node.js.
