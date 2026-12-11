---
title: Interop mode
---

# Interop mode: packages kept as JavaScript

`--interop-package NAME` (repeatable) keeps an installed package as JavaScript: the program's own TypeScript compiles to Rust as usual, and the package runs at run time in a QuickJS engine embedded in the generated code. It is opt in per package; compiling a package from source (`--compile-package`, `--package-source`) stays the default, and one package cannot be selected both ways.

```sh
node bin/ts-to-rust.mjs --project tsconfig.json --interop-package @xmldom/xmldom --input entry.ts --output entry.rs
```

## The `rquickjs` dependency

The generated module then needs the `rquickjs` crate (QuickJS is C, built by the `cc` crate, so a C compiler must be available; on Windows the MSVC environment). Its first lines name the dependency, and the compiler writes it beside the output as `entry.deps.toml`, to add to the crate's `Cargo.toml`:

```toml
[dependencies]
rquickjs = { version = "=0.15.0", features = ["loader"] }
```

A module without interop imports does not need it (and no `.deps.toml` is written).

## Bundling

The package's JavaScript is found by Node's resolution from the importing file (`exports` with the `import`, `node` and `default` conditions, else `main`), and every file it loads is embedded in the generated module as a string, so the binary is self-contained. A CommonJS file reaches others through static `require('...')` calls, resolved as Node's `require` does (relative files, JSON files and other installed packages); a small CommonJS loader provides `require`, `module`, `exports`, `__filename` and `__dirname`. An ES module reaches others through static `import`/`export ... from` and is loaded by QuickJS's own module loader. Module ids are the owning package's name and the path inside it, so the output has no machine-specific paths. A non-literal `require`, dynamic `import()`, an ES module importing CommonJS and `require` of an ES module fail when bundling. A package is loaded when the program first uses it, not at startup.

## Node.js built-ins

A package gets small shims of the Node.js (v24) built-ins packages commonly need, written to behave as Node's own do:

- `events`: `EventEmitter` (listeners, `once`, `prepend*`, `off`, `removeAllListeners`, `listeners`/`rawListeners`, `listenerCount`, `eventNames`, max listeners with Node's warning, `errorMonitor`, the `'error'` event and `ERR_UNHANDLED_ERROR`).
- `util`: `inherits`, `deprecate`, `debuglog` (silent unless `NODE_DEBUG` names the section), `format` (`%s %d %i %f %j %%` and primitives), `promisify`, `_extend`, `isArray`.
- `buffer` and the global `Buffer`: a `Uint8Array` subclass with `from`, `alloc`, `allocUnsafe`, `concat`, `byteLength`, `compare`, `isBuffer`, `isEncoding`; `toString`/`write` in `utf8`, `utf16le`, `latin1`, `ascii`, `base64`, `base64url` and `hex` (decoding as Node does: maximal-subpart replacement for UTF-8, lenient base64); `slice`/`subarray`, `equals`, `compare`, `copy`, `fill`, `indexOf`/`lastIndexOf`/`includes`, `toJSON`, the integer and float `read*`/`write*` methods with Node's range errors, and `swap16/32/64`.
- `timers` and the globals `setTimeout`, `setInterval`, `setImmediate` and their `clear*` (with `ref`/`unref`/`hasRef`), and `process.nextTick`.
- `process`: `version` (`v24.14.1`), `versions.node`, `platform`, `arch`, `pid`, `env`, `cwd()`, `nextTick`, `emitWarning` (printed as Node prints it), `stdout.write` and `stderr.write`.
- `stream`: the legacy `Stream` class (an `EventEmitter`), so packages that bundle their own stream implementation (`readable-stream`) load.
- The globals `TextEncoder` and `TextDecoder` (UTF-8, with `fatal` and `ignoreBOM`), `global`, and `console`: `log`, `info` and `debug` (standard output) and `warn` and `error` (standard error) format their arguments as `util.format` does.

Everything else fails closed with the module and member named: any other built-in module (`require('fs')` succeeds, and touching it fails with `Node.js built-in module 'fs' is not available in interop mode (fs.readFileSync)`), and every other export of a shimmed module (`util.inspect`, `stream.Readable`, `process.on`, `util.format` of an object, a streaming `TextDecoder` or one for another encoding).

## The boundary

The boundary is typed by the package's declaration files under the program's checker:

- Named, default and namespace imports (`import * as ns`) of functions, classes and constants. A call uses the signature the checker resolves (overloads resolve statically; a generic signature must be instantiated with concrete types at the call). `new C(...)`, methods, property reads and writes (`obj.p = v`) and static members of classes work on objects of the package. A default import of CommonJS is `module.exports` (its `default` when it was compiled from an ES module), as with esbuild and TypeScript's `esModuleInterop`.
- Numbers, strings (as UTF-16, lone surrogates included), booleans, `null`/`undefined` (`T | null`, `T | undefined`, `T | null | undefined`), arrays and plain records (interfaces and object types without methods) are copied at each call, in both directions. A record's optional field that is `undefined` in Rust is left out of the JavaScript object.
- Class instances and other objects with methods or accessors stay in JavaScript. Rust holds a handle (`__tsr_js::Object`, `Send + Sync`, cheap to clone); handles to one object are equal, so `===` across the boundary is JavaScript identity, exactly. A handle is released when its last Rust copy is dropped.
- `any`, `unknown`, `object` and `{}`: a value of the package is held as a handle (`__tsr_js::Object`) whatever it is, primitives included, and passed back unchanged; a program value passed for such a parameter crosses by its own type. `bigint` crosses as `bigint` (the compiler's 128-bit integer). String enums cross as their strings. Typed arrays (`Uint8Array`, Node's `Buffer`, `Int8Array`, `Uint16Array`, `Int16Array`, `Uint32Array`, `Int32Array`) are copied.
- Tuples are copied as the program's tuples (as arrays when all elements have one type); dictionaries (`Record<string, T>`, `{ [key: string]: T }`) are copied with JavaScript's key order (integer keys first). A union of a number, a string, a boolean and one array type picks its member by the value's JavaScript type, as the program's unions are kept; other unions fail at compile time.
- Optional parameters may be left out; a rest parameter takes each argument by its element type, and one spread argument (`f(a, ...rest)`) for it. Overloads resolve statically to the declaration the checker picks.
- A Rust closure or function passed for a parameter of a function type is a callback: JavaScript calls it with arguments checked against the declared parameter types (optional ones included), and its result goes back. A callback can call into the package again. A callback that changes none of the locals it captures is an owned function value: the package may keep it and call it at any time (an `EventEmitter` listener, a callback called from a timer), and it is released when JavaScript collects it. One that changes a captured local borrows it for the call: a package that calls it after the call returned gets a `TypeError`. An `async` arrow is an owned function returning a promise.
- A program record passed for an options interface of the package (one whose only methods are optional, such as jszip's `JSZipGeneratorOptions`) crosses as a plain object with the record's fields.
- A thrown JavaScript error becomes the compiler's error value with its `name` and `message` (`catch (error)` sees them, and a function that calls into the package returns `Result`). An error a Rust callback throws reaches the JavaScript caller as an `Error` of the same name and message.
- Every value JavaScript returns is checked against its declared type at the boundary; a value of another type is a `TypeError` naming the operation (`interop boundary: the result of counter-kit.lie must be a number, got a string`), never coerced. A result typed as a class of the package must be an instance of it.

## Promises and the event loop

A declared `Promise<T>` crosses both ways while still pending. A promise of the package becomes the program's `Promise<T>`, settled (with the value checked against `T`, or with the rejection as an error) in the microtask JavaScript settles it in; a program promise passed to the package becomes a JavaScript promise that settles when it does. An `async` export that awaits the package, and a package that awaits the program, interleave as one program would in Node.

There is one job queue. While the program's event loop runs (an `async` export, or the run a call starts), the program's microtasks are queued as QuickJS jobs, so promise jobs of the package and of the program, and `process.nextTick` callbacks, run in Node's order: next ticks first, then promise jobs in the order they were queued, at each microtask checkpoint. The package's timers and immediates are the program's timers on the same virtual clock, so `setTimeout`, `setImmediate` and `setInterval` run in Node's phase order (timers, then immediates, with microtasks after each callback); a timer `unref`ed does not keep the loop alive. A rejection of the package that nothing handles by the end of the checkpoint ends the program with the error, as Node does; so does an error thrown from a timer callback. A timer the package sets when no event loop is running (in a synchronous export) fails with an error saying so.

## Threading

The engine runs on its own thread, started on first use. Each operation is a message to it; the calling thread blocks on the reply and, while it waits, runs the callbacks JavaScript calls (the JavaScript thread waits for each callback's result in turn, serving any calls the callback makes), so Rust -> JavaScript -> Rust -> JavaScript re-entrancy does not deadlock and the Rust side stays `Send + Sync`. Calls from several Rust threads are served one at a time, as JavaScript is single-threaded (a call from another thread may run while a callback is pending, as at an `await`).

## Fails closed

Interop fails closed at compile time with the reason: boundary types the boundary cannot express (`symbol`, numeric enums, tuples with a rest element, unions it cannot tell apart at run time such as two record types, built-in objects such as `Date` or `Map`, thenables that are not native promises, uninstantiated generics), function values other than callback arguments (an imported function or class used as a value, a function returned by JavaScript, a callback with a rest parameter), more than one spread argument, computed member access (`obj[key]`), `instanceof` with a package class, compound assignment to a property, re-exporting the package, `import = require` and side-effect-only imports, and module-level values computed by the package (create them in a function). A promise where another value is declared fails at run time at the boundary.

## Trade-offs

Interop trades the compiled lane's guarantees for coverage: the package runs unmodified with JavaScript semantics, but in an interpreter (slower than compiled code), with a C dependency, copying data at every crossing, and type errors that the compiled lane finds at compile time surface at run time at the boundary. Compiling from source gives native code with no engine and no copies, for the subset of JavaScript the compiler supports.

See [Generated code and embedding](../generated-code.md#cargo-dependencies) for adding the dependency to a crate, and the [FAQ](../faq.md) for when to choose interop over compiling from source.
