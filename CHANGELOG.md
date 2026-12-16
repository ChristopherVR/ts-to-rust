# Changelog

All notable changes to ts-to-rust are listed here. Each release has a `## X.Y.Z` section; the
release workflow uses it as the GitHub release notes.

## 0.1.97

- Regenerate the front-end bundle (da9a528)
- Merge branch 'worktree-agent-a7c1de9dba8538353' into integrate-unsupported (e2ca208)
- Support classes in functions as values and using changing variables (439b402)
- Fix the host type count after merging, regenerate the examples and the front-end bundle (5ecd140)
- Merge branch 'worktree-agent-a56ec4487cf0f2d60' into integrate-unsupported (7b9c8d4)
- Merge branch 'worktree-agent-a0aeb36f3420895af' into integrate-unsupported (3fa111f)
- Merge branch 'worktree-agent-afd2a6b0adb2f0385' into integrate-unsupported (14af66a)
- Merge branch 'worktree-agent-ad1f0cc08125335a1' into integrate-unsupported (daf3bc4)
- Merge branch 'worktree-agent-a0be472c126dc1521' into integrate-unsupported (cd315dd)
- Merge branch 'worktree-agent-ab78f806dd5c3174c' into integrate-unsupported (e945f57)
- Merge branch 'worktree-agent-aba28b78385285327' into integrate-unsupported (1d072a2)
- Collect cycles through promises, iterate changing shared arrays live, and catch built-in RangeErrors in async programs (b438008)
- Support namespaces as values, import.meta.main and cycles reading initialized bindings (e3b4087)
- Regenerate the examples for the instance and function reasons runtime (21ce677)
- Support the wasm host random source and node:fs, the default Date locale and Intl.DateTimeFormat format (29a4cac)
- Support node:crypto hashing, node:zlib decompression, GBK/gb18030 TextDecoder and onabort (725ebeb)
- Support asymmetric Web Crypto, spki/pkcs8/jwk key formats, float getRandomValues and structuredClone options (0daf4b5)
- Support record disposers, narrower declared symbol fields, and changeable WeakMap values (ccbd96d)
- Support classes extending Map and Set (ffff2f9)
- Support stateful thenable literals across scopes, in arrow bodies and with lexical this (d23fa67)
- Support throwing and rejecting with class instances and functions (b087592)

Built from main commit da9a528d6e4a6de117943da8803cee508b3b2914.

## Unreleased

- Stateful thenable literals can spread a source `const` from an enclosing block or function
  (loop bodies, nested callbacks), appear in concise arrow bodies, and use a `then` arrow that
  reads the enclosing method's `this`.
- Records and the library's `Disposable` type work with `using` and `await using`: an object
  literal with a `[Symbol.dispose]` or `[Symbol.asyncDispose]` method or function, and class
  instances passed as `Disposable`.
- A declared symbol field of a record with an open symbol index can be one member of a union
  index value type (`{ [tag]: number; [key: symbol]: number | string }`).
- `WeakMap` values can be changeable arrays, Maps, Sets, dictionaries and typed arrays. They are
  shared with the map, as in JavaScript.
- Web Crypto: ECDSA and ECDH (P-256, P-384, P-521), Ed25519, X25519, RSA-OAEP, RSA-PSS and
  RSASSA-PKCS1-v1_5 keys (import, export, generation, signing, encryption and key agreement);
  the `spki`, `pkcs8` and `jwk` key formats; `CryptoKeyPair`; algorithm members read through
  casts (`namedCurve`, `length`, `modulusLength`, `publicExponent`, `hash.name`); hashes and
  curves computed at run time and `const` algorithm objects. New crates for programs that use
  them: `p256`, `p384`, `p521`, `ed25519-dalek`, `x25519-dalek`, `rsa`, `pkcs8`, `spki`,
  `rand_core`.
- `crypto.getRandomValues` of a float array throws Node.js's `TypeMismatchError`.
- `structuredClone(value, options)` with options that transfer nothing.
Host APIs:

- `node:crypto`: `createHash`, `createHmac` (MD5, SHA-1, SHA-2, SHA-3 and RIPEMD-160, with
  OpenSSL's aliases), `hash`, `randomBytes`, `randomUUID` and `timingSafeEqual`.
- `node:zlib`: `inflateSync`, `inflateRawSync`, `gunzipSync`, `unzipSync` (with Node.js's error
  messages for damaged input) and `crc32`.
- `TextDecoder` for GBK and gb18030 (encoding_rs; Node.js's ICU decodes them alike).
- `signal.onabort` handlers on an `AbortSignal`.
- WebAssembly: Web Crypto's random source (`crypto.getRandomValues`, `crypto.randomUUID`,
  `crypto.subtle.generateKey`) is the JavaScript host's `crypto.getRandomValues`, and
  `node:fs`/`node:fs/promises` call Node.js's own `node:fs` (`process.getBuiltinModule`), with
  Node.js's results and error messages. `--target browser` rejects `node:fs`.
- Dates: the locale methods accept no locale (omitted, `undefined` or `[]`) for the host's
  default locale, compiled for `en-US` and stopping on another default.
  `Intl.DateTimeFormat(...).format(date)` formats as the locale methods do, bound to a `const`
  or written in one expression.
- `throw` and promise rejections accept objects of classes that do not extend `Error`, and
  functions. A catch clause narrows the object with `instanceof`, and the object keeps its
  identity. Reads of caught values that are not narrowed fail at conversion when they could
  differ from Node.js. See [Errors](https://christophervr.github.io/ts-to-rust/language/errors#class-instances-and-functions).
- Modules: a namespace can be passed to functions called directly (it stays a live view of the
  module passed), read with a runtime key typed as a finite union of export names, and listed
  with `Object.keys(ns)` and `key in ns`. `import.meta.main` compiles (as `false`) in modules the
  entry imports. Import cycles may read, while loading, bindings of modules Node.js evaluates
  first; reads Node would reject with a TDZ error still fail at conversion.
- Reference cycles through promises' fulfilled values (a cache of promises whose values point
  back to their owner, a promise of the object holding it) are reclaimed by the cycle collector,
  which now traces promises held by traced values.
- `for...of` over a shared array whose body changes arrays of its kind reads the array live, as
  JavaScript's array iterator does, instead of failing at conversion.
- Built-in RangeErrors are catchable errors in programs with async code (rejections that
  `.catch`, `.then` and `Promise.allSettled` observe), not only in programs with a `try`
  statement.
- Classes can extend `Map` and `Set`: overriding, `super` calls, live iteration while entries
  change, construction through an overridden `set`/`add`, `instanceof Map` and module constants
  holding instances behave as in Node.js.
- Classes in functions can be returned and kept as values (`return class { ... }`; each run of
  the declaration is a distinct class for `new`, `instanceof` and static members) and can use
  variables that change after they are declared.

## 0.1.0

The first release on crates.io. ts-to-rust is in early development: it compiles an explicitly
documented subset of TypeScript, and anything outside it stops the conversion with the source
position and a reason instead of producing approximate code.

Installing and running:

- `cargo install ts-to-rust` installs the `ts-to-rust` command, with the native emitter linked in
  and the JavaScript front end built in. Converting needs Node.js 22 or newer and TypeScript
  5.9.x installed in the converted project; generated code needs neither.
- Commands: convert one entry and its imports to one Rust module, `project` (audit a whole
  project), `infer` (inference coverage of a JavaScript package) and `emit` (the emitter alone).
- The `ts-to-rust` library exposes the emitter: `emit` and `compile` turn the front end's JSON
  IR into Rust source.

What compiles:

- Numbers with JavaScript's exact `f64` semantics, `bigint`, `Math` (bit-identical to V8 where
  supported), integer and comparison operators.
- UTF-16 strings, string methods, template literals and regular expressions with literal
  patterns.
- Arrays, tuples, records, dictionaries, `Map` and `Set` as Rust values, with observable aliasing
  rejected; `Uint8Array` and other typed arrays, `DataView`, `TextEncoder` and `TextDecoder`.
- Functions, closures, owned function values, generics and rest parameters.
- Classes with inheritance and accessors (as thread-safe shared handles), `Error` subclasses,
  `throw` and `try`/`catch`/`finally` (as `Result`).
- `async`/`await`, promises, `setTimeout` and `queueMicrotask`, in Node's job order.
- Generators, `yield` and `for...of` over iterators.
- `Date` with UTC semantics and ISO parsing.
- Module data computed at compile time, and mutable module state.
- Host APIs: `atob`/`btoa`, `structuredClone`, and Web Crypto (`crypto.getRandomValues`,
  `crypto.subtle`).

Modules and packages:

- Relative imports, tsconfig path aliases, package exports and import cycles.
- TypeScript packages compiled with the program (`--allow-package`) or under their own
  `tsconfig.json` (`--package-source`).
- Untyped CommonJS packages compiled from their JavaScript with inferred types
  (`--compile-package`); `@xmldom/xmldom`'s DOM and serializer compile this way.
- Opt-in interop mode (`--interop-package`), which keeps a package as JavaScript run by QuickJS
  embedded in the generated code.

Generated code is deterministic, free of `unsafe`, `Send + Sync`, and depends only on `std`
unless it uses host APIs or interop mode (it then lists its crates in a `.deps.toml` file).
Known differences from Node.js and missing features are listed in
[Semantics and limitations](https://christophervr.github.io/ts-to-rust/limitations).
