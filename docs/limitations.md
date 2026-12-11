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
| `WeakMap`, `WeakSet`, `WeakRef`, `FinalizationRegistry` | Supported over class instances, object types with identity and `object` keys; map values that are collections must be readonly |
| `Uint8Array` and the other integer typed arrays, `Float32Array`/`Float64Array`, `DataView`, `TextEncoder`/`TextDecoder` | Supported (no shared `ArrayBuffer`s, no streaming decode) |
| Functions, closures, owned function values, generics, rest parameters | Supported |
| Classes, inheritance, accessors, `Error` subclasses | Supported, also generic classes, classes extending `Array`, static blocks, module-level class expressions, classes in functions, decorators (standard and `experimentalDecorators`), `accessor` fields and mixins; reference cycles are collected |
| `throw`, `try`/`catch`/`finally` | Supported |
| `async`/`await`, promises, `setTimeout`, `setInterval`, `queueMicrotask` | Supported with Node's job order, including [async generators and `for await`](language/async.md#async-generators-and-for-await) and `process.nextTick` |
| `Date` | UTC and local time, ISO parsing with or without an offset, ISO and UTC formatting |
| Modules, path aliases, package exports, import cycles, default exports, `import()` of a literal specifier | Supported (`import()` settles as in Node 24; top-level `await` as `const name = await value;`; no namespace objects as values or `import.meta`) |
| TypeScript packages from source (`--package-source`) | Supported; packages cannot yet import other packages |
| JavaScript packages from source (`--compile-package`) | CommonJS packages; xmldom's DOM and serializer compile, its `DOMParser` does not yet |
| Interop mode (`--interop-package`) | Supported for synchronous APIs; no `Promise` results yet |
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
| `WeakRef.deref()`, `FinalizationRegistry` cleanups | The target dies when V8 collects it; cleanups run later or never | The target dies with its last handle or when the cycle collector reclaims it (after the job that kept it); cleanups run as the next host tasks | [Weak collections](language/records.md#weak-collections-and-references) |
| NaN bits written by `setFloat32`/`setFloat64` | A NaN's own bits; a signaling NaN stored in a number array is quieted; some arithmetic NaNs depend on the JIT tier | The NaN's own bits; arrays keep a signaling NaN | [Bytes](language/bytes.md#over-owned-bytes) |
| Dates in local time | ICU time zone data | The host zone and bundled IANA data can differ from ICU for historical dates and aliases | [Dates](language/dates.md#local-time) |
| Unhandled rejections, uncaught errors in callbacks | Print the throw site, the stack and the Node.js version; exit code 1 | Print the stack's first line (`Error: message`); exit code 1 | [Async](language/async.md#unhandled-rejections-and-uncaught-errors) |
| Timer wake-ups | libuv's poll timeout (about 15 ms coarse on Windows) | The thread sleeps until the timer is due. Timers that come due within one coarse wake-up of each other can run in another order (a late wake-up runs a whole list before a list that came due in between), as between Node.js runs | [Async](language/async.md#timers) |
| Timer delay warnings | `(node:pid) TimeoutOverflowWarning: ...` and a `--trace-warnings` hint | `(program:pid) TimeoutOverflowWarning: ...`, no hint | [Async](language/async.md#timers) |
| Module load order | Modules initialize at load | Module data is built lazily on first use; code whose result could depend on the difference is rejected | [Module data](language/module-data.md) |

## Not supported yet

Unsupported TypeScript fails at conversion; an unsupported type names the part that fails it, down to a method's parameter or result (`Store (method find: (path: string | readonly string[]) => number (parameter path: string | readonly string[]))`). Among the larger gaps:

- Handwritten async iterator object literals, `Promise.allSettled`, and spread arguments to `process.nextTick`. See [Async](language/async.md#not-supported).
- Module namespace objects as values, namespace re-exports, `import()` of a computed specifier or with its promise used other than by `await`, `import.meta`, other top-level `await`, anonymous default-exported classes, and cycles of modules that read each other while loading.
- Class decorators returning a class not written in the decorator, decorators on classes in functions, mixins applied other than in an `extends` clause or a module-level `const` (inside functions, or as values), classes in functions used as values, capturing variables that change, or with static state, subclassing built-ins other than `Error` and `Array` (see [Classes](language/classes.md#decorators)).
- Locale-dependent [Date](language/dates.md) formatting, `Date.prototype.toString()`, `toTimeString()` and direct `toJSON()` calls. Inputs requiring the legacy non-ISO parser panic at run time.
- Symbol keys chosen at run time or created inside functions, keys from `Symbol.for`, and well-known symbols other than `iterator`, `asyncIterator`, `toPrimitive`, `toStringTag` and `hasInstance` class members.
- JavaScript packages beyond the patterns the [JavaScript lane](modules/javascript-packages.md) handles (`@xmldom/xmldom`'s `DOMParser` does not compile yet; it runs through interop mode). Package initialization that reads environment variables is evaluated with them unset, and the program fails at start if one is set (a run with `NODE_DEBUG` set does not work yet); other state of the machine the program runs on (`process.platform`, `argv`) fails closed at load time. `jszip` stops at methods defined in other modules (`JSZip.prototype.loadAsync = require('./load')`).
- The DOM, `fetch`, workers, streams (including `DecompressionStream` and `CompressionStream`) and [other unsupported host APIs](language/host-apis.md#what-fails-closed).

Each language page ends with the cases in its area that fail at conversion.

## Trust

- The compiler never runs the program it converts, with two exceptions. Module data computed at compile time runs in a fresh, deterministic Node `vm` context, which is not a security boundary (Node's `vm` module does not isolate untrusted code). The initialization of packages compiled from JavaScript is interpreted by the compiler's own evaluator (`src/js-eval.mjs`), which accepts only a deterministic subset without I/O. Compile only sources you trust, as you would when running their build scripts.
- The compiler does not run project build scripts, bundler configuration, plugins or package managers.

## Performance

Native performance depends on the workload. The [checksums example](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples/checksums) includes a benchmark against Node.js.
