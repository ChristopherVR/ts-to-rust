# Changelog

All notable changes to ts-to-rust are listed here. Each release has a `## X.Y.Z` section; the
release workflow uses it as the GitHub release notes.

## 0.1.86

- Document compiler and Wasm measurements, numeric reductions and collection behavior (88c1189)
- Merge URL and iterator updates through bf9f522 into the compiler performance work (4849c3d)
- Prove leading index reads when a while loop resumes after a break (fb8dd4b)
- Group linear byte updates and allocate exact-length character loops once (d391734)
- Benchmark document decoding and record searches with full string hash verification (7ec0adc)
- Preserve direct literal byte reads in both front ends (d80fef2)
- Integrate main through 355ddf6 and regenerate the compiler bundle and examples (78c7732)
- Exercise a base-class test inside a grouped predicate (bb0f489)
- Back off cycle scans in proportion to the surviving objects (b5d197b)
- Widen ASCII directly and decode UTF-16 in bulk with in-place replacement of invalid units (de2d867)
- Avoid rechecking standard declarations for isolated ES2022 modules with bundled host types (42ed196)
- Measure repeated fresh-process CLI conversions and check output stability (7c8b184)
- Avoid redundant floating-point index tests and conditional character buffers (458c9bd)
- Fuse pure numeric filter, map and reduction while keeping stateful callbacks ordered (517476f)
- Keep integer arguments across consecutive typed-array writer calls (0543a84)
- Compute paired byte sums in exact batches and preserve JS rounding otherwise (09b5d9e)
- Regenerate examples with text, map and loop optimizations (14c1a0b)
- Reject stale performance baselines when workload sources or toolchains change (fdf6e90)
- Keep small length-indexed typed arrays fixed independently in each function (b10f53f)
- Process complete records, byte iterations and exact polynomial recurrences in groups (4d506ce)
- Stream split and replacement loops, borrow map keys and avoid repeated character and capture allocations (535f29e)
- Extend paired benchmarks to text, binary, array and Map operations at selectable sizes (429ef68)
- Refresh generated runtimes and bundled inference code (d76dce8)
- Reuse binding and control-flow analysis within a package inference run (e5eee4c)
- Share read locks for pure object guards and fold immutable class constants (fd5c241)
- Trace numeric dictionary keys during cycle collection and scan object graphs once (29923b9)
- Refresh embedded front end and generated examples for integer code generation (9da32bf)
- Keep bounded numeric loops, private scratch arrays and UTF-16 reads in native representations (8d3b91d)
- Compare generated native and Wasm loops against the same TypeScript workloads (f114e96)

Built from main commit 88c11893d9218caf9a556591537d1304be1d5da8.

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
