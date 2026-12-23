---
title: How it works
---

# How it works

## The pipeline

<PipelineDiagram />

With the package lanes and the native frontend:

```mermaid
flowchart LR
    subgraph Node["Node.js front end (src/)"]
        TS["TypeScript program<br/>(official checker, strict)"] --> T["src/transpile.mjs<br/>lowering"]
        JS["Untyped JS package<br/>--compile-package"] --> Lane["JS lane: js-packages, js-model,<br/>js-eval, infer, js-emit"]
        Lane -->|"typed TypeScript modules"| TS
        Units["--package-source units<br/>(own tsconfig each)"] --> TS
        Interop["--interop-package<br/>src/interop.mjs"] --> T
    end
    T -->|"JSON IR (version 1, stdin)"| E["native/ emitter<br/>ts-to-rust-emit"]
    E -->|"Rust source (stdout)"| Out["entry.rs<br/>+ embedded runtimes"]
    Interop -.->|"bundled JS + QuickJS boundary"| Out
    Out -.->|"host APIs, interop"| Deps["entry.deps.toml"]
    G["ts-to-rust-graph<br/>(Tree-sitter, no Node)"] -->|"scalar subset"| Out
```

1. **Parse and check.** The official TypeScript compiler API (`typescript` 5.9.3) parses and type-checks the entry and everything it imports, in strict mode. It never evaluates them. Any type error stops the conversion with TypeScript's diagnostic.
2. **Lower to IR.** `src/transpile.mjs` walks the checked program and lowers every supported construct to a versioned, typed intermediate representation (a JSON document, `version: 1`). Unsupported constructs fail here, at their source position, without generating stubs. Module discovery (`src/modules.mjs`), package resolution (`src/package-resolution.mjs`), regular expressions (`src/regex.mjs`), promises (`src/promises.mjs`) and compile-time evaluation of module data (`src/const-eval.mjs`) are separate modules of the front end. Decorated classes, `accessor` fields, mixins and classes declared in functions are first written another way (`src/class-rewrite.mjs`, `src/decorators.mjs`, `src/mixins.mjs`, `src/local-classes.mjs`): the decorators run at compile time as the modules load, the functions they leave on classes become members, and the checker checks the rewritten program, whose diagnostics point at the source as written. Methods passed as callbacks without their object, and the `name` and `length` of declared functions, are rewritten the same way (`src/method-values.mjs`).
3. **Emit Rust.** The IR is piped to the native emitter (`ts-to-rust-emit`, `native/src/`) on standard input. The emitter validates it (version, shape, types; `native/src/ir.rs`, `native/src/types.rs`), computes which functions can fail (`native/src/effects.rs`), and writes Rust source to standard output. The front end writes that to the output file atomically.

The IR is limited to 16 MiB and the emitter to 120 seconds per call. The [installed binary](configuration.md#the-installed-binary) serves as its own emitter (`ts-to-rust emit`); run from a checkout without `--emitter`, the front end runs the emitter with `cargo run --quiet --locked --bin ts-to-rust-emit` from the repository (target directory `target/`).

## Embedded runtimes

The generated module is self-contained: the parts of the runtime a program uses are emitted into it as private submodules, so the output needs no crate besides `std` (host APIs such as Web Crypto add vetted crates, and interop mode adds `rquickjs`; see [Cargo dependencies](generated-code.md#cargo-dependencies)). Among them:

| Submodule | What it provides | Source |
|---|---|---|
| `__tsr_object` | `Handle<T>`, the `Arc<RwLock<T>>` behind class instances, and their cycle collector | `native/src/object_runtime.rs` |
| `__tsr_error` | The `Error` value thrown and caught (`name`, `message`, thrown object) | `native/src/emitter/errors.rs` |
| `__tsr_text_ops` | UTF-16 string operations, `Number(text)` | `native/src/text_ops.rs` |
| `__tsr_array_ops`, `__tsr_typed_ops`, `__tsr_int_ops` | Array indexing, typed array conversions (ToUint8...), integer operators (ToInt32...) | `native/src/array_ops.rs`, `typed_ops.rs`, `int_ops.rs` |
| `__tsr_math_ops` | V8's fdlibm `Math` functions, `Math.hypot`, `Math.random` | `native/src/math_ops.rs` |
| `__tsr_map`, `__tsr_dict` | Insertion-ordered `Map`/`Set` and string-keyed dictionaries | `native/src/map.rs`, `dict.rs` |
| `__tsr_regex` | A backtracking ECMAScript regex matcher over UTF-16 | `native/src/regex.rs` |
| `__tsr_data_view`, `__tsr_decode_text` | `DataView` reads, `TextDecoder` | `native/src/data_view.rs`, `text_decode.rs` |
| `__tsr_async` | Promises, microtasks, timers and the event loop | `native/src/async_runtime.rs` |
| `__tsr_gen` | Generator objects: resumable bodies, `next()`, `return()` | `native/src/generator_runtime.rs` |
| `__tsr_date` | `Date` objects with V8's UTC semantics and ISO parsing | `native/src/date.rs` |
| `__tsr_weak` | `WeakMap`, `WeakSet`, `WeakRef`, `FinalizationRegistry` over object handles and non-registered symbols | `native/src/weak.rs`, `native/src/weak_symbol.rs` |
| `__tsr_func` | Owned function values (`Func`) and shared cells (`Cell`) | `native/src/emitter.rs` |
| `__tsr_js` | The QuickJS interop runtime (interop mode only) | `native/src/emitter/interop_runtime.rs` |
| `__tsr_host_*` | The host platform layer: `atob`/`btoa`, Web Crypto, ... ([Host APIs](language/host-apis.md)) | `native/src/host/*.rs` |

Only the runtime parts a program uses are emitted, and within them only the helpers it calls (each runtime file marks its helpers with `@helper` comments).

## The value model

TypeScript types decide the Rust representation. The rule throughout: JavaScript semantics must be reproduced exactly, so when a cheaper representation would make a difference observable, the compiler either proves the difference cannot be observed or rejects the code.

| TypeScript | Rust | Notes |
|---|---|---|
| `number` | `f64` | Signed zero, NaN and infinities behave as in JavaScript. |
| `boolean` | `bool` | No coercion into numbers. |
| `string` | `Vec<u16>` | UTF-16 code units, lone surrogates included. |
| `bigint` | an arbitrary-precision integer (a sign and 32-bit limbs) | Exact at any size. |
| `T \| undefined`, `T \| null` | `Option<T>` | The checked type says which empty value `None` is. |
| `T \| null \| undefined` | `Option<Option<T>>` | `None` is `undefined`, `Some(None)` is `null`. |
| `number \| string` (and other primitive unions) | A generated enum | `typeof` narrows exactly. |
| `T[]` parameter / local or result | `&[T]` / `Vec<T>` | `&mut Vec<T>` when the function changes it. |
| Interface, object type, tuple of mixed types | A struct (record) | Immutable value. |
| `Record<string, T>` | An insertion-ordered dictionary | JavaScript property order. |
| `Record<string, unknown>`, `unknown`, `object`, `JSON.parse` results | `__tsr_dyn::Value` | A tagged value; arrays and objects are `Arc<RwLock<..>>` handles with JavaScript property order. See [dynamically typed values](language/dynamic-values.md). |
| `Map<K, V>`, `Set<K>` | `__tsr_map` | Insertion-ordered, SameValueZero keys. |
| Class instance | `Handle<RootTsrObject>` = `Arc<RwLock<..>>` | JavaScript identity; `===` compares identity; cycles are collected. |
| Function-typed parameter | `&mut dyn FnMut(..) -> R` | Borrowed closure. |
| Stored or returned function value | `Func<dyn Fn(..) -> Result<R, Error> + Send + Sync>`, a newtype over `Arc` | "Owned function value". |
| `Date` | `Arc<RwLock<f64>>` handle | Identity and a mutable time value. |
| `WeakMap<K, V>`, `WeakSet<K>`, `WeakRef<K>`, `FinalizationRegistry<H>` | `Arc<Mutex<..>>` handles | Keys and targets held through weak handles. |
| `Promise<T>` | `Arc<Mutex<..>>` promise handle | Driven by the embedded event loop. |
| `Generator<T>`, `Iterable<T>` | `Arc<Mutex<..>>` generator handle | An `async` block polled once per `next()`. |
| `throw` | `Result<T, Error>` | Callers propagate with `?`. |
| Return type `never` | `Result<Infallible, Error>` (`!` when it cannot throw) | A call diverges. |
| `undefined` or `null` alone | `()` | Nothing is stored. |

### Values and handles

Arrays, records, dictionaries, `Map`s and `Set`s are **values**: a parameter borrows (`&[T]`), a local or result owns (`Vec<T>`), and a function that changes a parameter takes `&mut`, found by a fixpoint over the call graph. This keeps generated code fast and `Send`, but JavaScript shares these objects by reference. Where a program could observe that sharing (aliasing a local array and changing it, changing an array read from a `Map`, returning a field), the collection kind becomes a shared handle, found by a whole-program fixpoint over the value model's ownership checks (see [Shared collections](language/sharing.md)); what a handle cannot reproduce either (changing an array while iterating it) fails at conversion. In packages compiled from source, a collection kind whose sharing can be observed lowers to a shared handle instead (see [JavaScript packages](modules/javascript-packages.md#shared-collections)).

**Class instances** have identity, so they are always handles: `Handle<T>` wraps an `Arc<RwLock<T>>`, copying a handle aliases the object, and `===` compares identity. Every class of a hierarchy has the Rust type of its root; the object is an enum with one variant per concrete class. A lock is held only while one field is read, written or changed in place: operands are evaluated into temporaries first, so no lock is held across a call and re-entrant code cannot deadlock.

### Shared cells and owned functions

A closure that outlives the call that created it (stored in a field, returned, or used as a value) is an **owned function value**, an `Arc<dyn Fn(..) -> Result<R, Error> + Send + Sync>` (wrapped in a `Func` newtype). A local such a closure changes, or one assigned after the closure is made, becomes a **shared cell** (`Cell<T>`, an `Arc<Mutex<T>>`) that the function and every closure read and write in place, so `let count = 0; return () => ++count;` keeps counting. Mutable module-level state uses the same idea: a private `static` cell (`LazyLock<Static<T>>`, an `RwLock`). See [Functions and closures](language/functions.md) and [Module data and state](language/module-data.md).

### Errors as `Result`

`throw new Error(message)` (and the other built-in error constructors, and classes extending `Error`) makes the function return `Result<T, Error>`; callers propagate with `?`. Fallibility is computed by a fixpoint over functions, closures and `try` blocks, so a function whose every failure is caught does not return `Result`. A `try` block is a labeled Rust block, and `finally` replays the recorded completion. See [Errors and exceptions](language/errors.md).

Some JavaScript behaviour that a `catch` could observe cannot be reproduced as an error value (for example, a non-null assertion that JavaScript would have let through as `undefined` panics in Rust). Such code is accepted outside `try` blocks and fails at conversion inside a `try` block with a `catch` clause.

### Async

Async functions are Rust `async` blocks run by an embedded, thread-local event loop that reproduces Node's job ordering exactly (microtasks before timers, the extra ticks of resolving with a promise). Exported async functions, and synchronous exports that can start asynchronous work, get a synchronous wrapper that runs the loop to completion. (To find the latter, `emitter/event_loop.rs` reads the emitted module and follows its calls; the module is then emitted a second time with the wrappers.) See [Async functions and promises](language/async.md).

## The JavaScript lane

`--compile-package NAME` compiles an untyped CommonJS or ES module package from its own JavaScript (`src/js-lane.mjs`):

1. `src/js-packages.mjs` loads the package's module graph (static `require` calls: relative files, and the installed packages it depends on, compiled with it).
2. `src/js-model.mjs` reads modules, exports, functions and constructor functions (which become classes).
3. `src/js-eval.mjs` evaluates the modules' initialization at compile time, in Node's order, over a deterministic subset of JavaScript, and reads the final heap.
4. `src/infer.mjs` infers a type for every binding, parameter, property and result by a whole-program fixpoint.
5. `src/js-emit.mjs` lowers each module to a typed TypeScript module, keeping the original function bodies.

The compiler host then serves those typed modules in place of the JavaScript, so the TypeScript checker verifies every inferred type and the normal lowering compiles the package like the rest of the program. Details: [JavaScript packages compiled from source](modules/javascript-packages.md).

## TypeScript packages as units

`--package-source NAME=DIR` makes a TypeScript package a compilation unit of its own (`src/package-units.mjs`), checked under its own `tsconfig.json`. The program sees it through emitted declaration files, as a consumer of the published package would, and each question about a node is answered by the checker of the unit that owns it. Details: [TypeScript packages compiled from source](modules/typescript-packages.md).

## The interop lane

`--interop-package NAME` keeps a package as JavaScript. `src/interop.mjs` bundles the package's files into the IR and lowers each use of an import into a typed boundary operation; the emitter (`native/src/emitter/interop.rs`) generates wrappers that call an embedded QuickJS engine (`rquickjs`) running on its own thread. Details: [Interop mode](modules/interop.md).

## The native frontend

`ts-to-rust-graph` is a separate Rust binary that discovers a project's source graph with Tree-sitter, without Node, and can type-check and emit a narrow scalar subset by itself. It is not a replacement for the Node front end. Details: [Native frontend and discovery](native-frontend.md).

## Determinism

Nothing in the output depends on the machine: no timestamps, no absolute paths (bundled interop files are keyed by package name and path inside the package), UTF-8 with LF line endings. Compile-time evaluation runs in a fresh, deterministic context without `Math.random`, `Date`, `Intl` or I/O, so module data computed at compile time is the same on every machine.
