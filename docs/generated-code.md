---
title: Generated code and embedding
---

# Generated code and embedding

## What the output is

One call produces one Rust module (`entry.rs`): the entry's exports as public items, everything it imports (from relative modules and compiled packages) as private items, and the runtime submodules it needs (`__tsr_object`, `__tsr_error`, `__tsr_async`, ...; see [How it works](how-it-works.md#embedded-runtimes)). It starts with `// Converted from TypeScript by ts-to-rust.` and depends only on `std`, except for the crates its [host APIs or interop mode](#cargo-dependencies) need. The code uses no `unsafe`, and the test suite builds every generated module with `clippy-driver --edition=2024 -Dwarnings`.

The module is written as files that mirror the TypeScript:

| File | What is in it |
|---|---|
| `orders.rs` | What `orders.ts`, the entry, declares, and types that belong to no one file (`[string, number]`) |
| `orders/stock/item.rs` | What `stock/item.ts` declares. A compiled package's files are below `orders/packages/` |
| `orders/runtime/*.rs` | What the program needs of JavaScript: text, numbers, dates, objects, promises |

`orders.rs` names the others with `#[path]`, so a crate declares one module, `mod orders;`. Keep the files together. Each source file sees what the others declare (`use super::*`), and the crate sees the same public items as with one file. Converting again replaces these files and removes those no longer needed; it refuses to write over a file it did not write. `--single-file` puts everything into `orders.rs`.

Nothing in the files is tied to ts-to-rust: when you go on in Rust, they are yours to change. `rustfmt` has set their lines (`--no-format` leaves that out), so `cargo fmt` changes nothing in them.

The code keeps the shape of its source (a dead store, `x !== x`, an `if` that only returns a boolean), which some lints report although the program behaves as it does under Node.js; a function with such a shape allows those lints.

## Reading it

- **Comments** come along. `/** */` documentation of a function, class, type or field becomes `///` documentation, with `@param` and `@returns` as a list. Other comments stand before the statement they stood at or in, and what opens the TypeScript file opens the Rust one. Comments for JavaScript tools, such as `eslint-disable`, are left out.
- **Text** is `js!("unknown SKU ")`: the UTF-16 units of the literal as a `&'static [u16]`, worked out when the program is compiled. `.to_vec()` makes a string (`Vec<u16>`) of it. A literal with half of a surrogate pair, which is no Rust text, is a list of numbers.
- **Joined text**, a template or a `+` of strings, is `join_text!(first, second, third)`.
- **Names** are those of the program where they can be. A function `total` of `prices.ts` is `total`, or `prices_total` where something else is called `total` too, and `__tsr_m2_total` if that is taken as well. A name with `__tsr_` is the compiler's. Names every Rust module knows are short (`Vec`, `Option`, `Ok`), and so are the runtime's common types (`Error`, `Date`, `Map`), unless the program has a type of that name.
- **Numbers** are `3.0`. `3_f64` stands where Rust could not tell the type otherwise.
- **Fields** of an object are methods of its handle: `item.quantity()` reads one, and `item.set_quantity(2.0)` writes it. Reading gives a copy; for objects and shared arrays that is the same object. A field called what every handle has a method for is `get_text()`. Only the methods the program uses are written. `item.with(|o| o.ref_quantity())` and `with_mut` reach every field, and hold the object's lock while the closure runs: nothing in it may use the same object.
- **Arrays several variables share** are a `SharedArray1`, with `at(0.0)` (an `Option`), `item(0.0)`, `len()`, `is_empty()` and `push(..)`. The array itself is its field `items`. A shared dictionary, `Map` or `Set` has `get(..)`, `has(..)`, `set(..)`, `add(..)`, `delete(..)` and `size()` as far as the program calls them, and its field is `entries`. `set_ref` and `add_ref` take a borrowed key and copy it only if it is new.
- **Values that may be missing** are an `Option`, taken by a pattern where the TypeScript tests them: `let Some(item) = item else { return .. };`, `if let Some(item) = &item`, or `?`. `.expect("value is not undefined")` stands where the TypeScript says `!`, or where only its type checker knows that the value is there.
- **`map`, `filter`, `some`, `reduce` and the like** are iterator chains. A callback that changes a variable outside it, or that gives arrays with gaps, is a loop.
- **Loops that count** are `for i in 0..items.len() as i64` where nothing in them changes the array's length or the counter, and `while` loops otherwise.
- **Constructors** make the object in one expression where the TypeScript gives each field one value. A `field_name` variable holds a field that is changed, or read, before the object is there.

The compiler does not generate a crate or `Cargo.toml`: add the module to a crate of your own.

```rust
// src/main.rs (or lib.rs) of your crate, edition 2024
#[allow(dead_code)]
mod generated;   // src/generated.rs, written by ts-to-rust
```

`#[allow(dead_code)]` keeps the compiler quiet about runtime helpers your crate does not call.

## Naming

Exported functions get a snake_case Rust name, and a `pub use` re-export under their TypeScript name when that differs (`parse_percent` and `parsePercent`). Classes become a type alias of the root handle (`pub type Counter = ...`), a constructor function `counter_new(...)` and one function per method taking the handle first (`counter_increment(this: &Counter)`). Records become structs; a field named by a Rust keyword gets a trailing underscore (`type_`).

## Calling conventions

| TypeScript | Rust signature |
|---|---|
| `number`, `boolean` | `f64`, `bool` |
| `string` | `Vec<u16>` (UTF-16; build one with `"text".encode_utf16().collect()`, read one with `String::from_utf16_lossy`) |
| An [enum](language/enums.md) type | `f64`, `Vec<u16>` or a Rust enum (next row), or the union enum of both |
| A union of strings (`'up' \| 'down'`) or a string enum | a Rust enum, `Dir::Up`, whose `text()` is the string; `Vec<u16>` where the value may be another string, is optional or an element of a collection, or its object is shared, printed or given to `JSON.stringify` |
| A union of objects told apart by a string or boolean | a Rust enum, `Shape::Circle { r }`; a struct where it is shared, printed or given to `JSON.stringify` |
| An exported enum | a `pub static` dictionary of its object: members by name, numbers by value |
| `readonly T[]` parameter | `&[T]` |
| `T[]` result | `Vec<T>` |
| `Uint8Array` parameter | `&[u8]` (or `&mut Vec<u8>` when the function writes into it) |
| Function that can throw | returns `Result<T, Error>`; `Error`'s `Display` matches JavaScript's `Error.prototype.toString` |
| Exported async function | a synchronous `fn f(..) -> Result<T, Error>` that runs the event loop to completion |
| Synchronous function that starts [asynchronous work](language/async.md#running-a-program) | its usual signature; the call returns once that work is done |
| Function-typed parameter | `&mut dyn FnMut(..) -> R` |
| Returned closure | an owned function value: a `Func` newtype over `Arc<dyn Fn(..) -> Result<R, Error> + Send + Sync>`, called as `f()` |
| Module namespace (`typeof lib`) | the generated `Namespace` enum (see [Module namespaces](#module-namespaces)); `Option<Namespace>` when it may be `undefined`, and `Vec<Namespace>` for an array result |
| Exported `let` (or a module object that code changes) | a getter function of the export's name, `fn count() -> f64`, returning a copy of the value it holds now |

An example, using the `counter` and an async function: the TypeScript compiles to `generated.rs`, which a Rust program uses as a module.

::: code-group

```ts [generated.ts]
export function counter(): () => number {
  let count = 0;
  return () => ++count;
}

export async function delayed(value: number): Promise<number> {
  await new Promise<void>((resolve) => setTimeout(() => resolve(), 10));
  return value * 2;
}
```

```rust [main.rs]
#[allow(dead_code)]
mod generated;

fn main() {
    let next = generated::counter();
    next().unwrap();
    println!("{}", next().unwrap());                 // 2
    println!("{}", generated::delayed(21.0).unwrap());   // 42, after 10 ms
}
```

:::

## Module code and `init()`

Most programs have no module code to run: their module data is computed while converting or built on first use, and the module has only the exports. A program whose module code does something that cannot be computed ahead ([Module code that runs in `init()`](language/module-data.md#module-code-that-runs-in-init)) also has a public function `init()`, which runs the top-level code of every module once, in the order Node.js evaluates them:

```rust
mod generated;

fn main() {
    generated::init();             // what `import` does in Node.js
    println!("{}", generated::run());
}
```

- Calling `init()` is optional. Every export (functions, classes, and the `static`s of exported values) runs it before its own code (a constant of a literal value is a plain `const`, which reading does not run it), so the module code has always run when the program's values are used. Call it to choose when that happens, as `import` does in Node.js.
- It runs once per process. A later call returns at once, and a call made by the module code itself (an export the loading calls) goes on without waiting. Other threads wait until the first run ends.
- When the module code can throw, or has a top-level `await`, it is `init() -> Result<(), Error>`. A failed load is kept: `init()` and every export return the same error, as every importer of a failed module does in Node.js. Exports of such a program return `Result`. Node.js ends its process after such an error, so a host that does the same ends as it would ([Module code that fails](language/module-data.md#module-code-that-fails)).
- A top-level `await` that nothing settles ends the process with status 13, as Node.js does.
- When an export is itself named `init`, the function is `init_modules()` (then `init_program()`).

A program with no exports is a script: `init()` runs it. Variables that only its top-level code uses are plain locals there; one that a function, a class or an export also uses is a `static`.

## Module namespaces

An exported function can take or return a module namespace object (`import * as lib`). The module then has a public enum with one variant per module whose namespace the program uses as a value, named after its path from the entry module's folder (`lib.ts` is `Lib`, `util/text.ts` is `UtilText`):

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Namespace {
    Lib,
    UtilText,
}
```

A parameter typed `typeof lib` (or a union of namespace types) takes a `Namespace`, an optional one (`typeof lib | undefined`, or `m?: typeof lib`) an `Option<Namespace>`. A result is a `Namespace`, an `Option<Namespace>` or, for an array of namespaces, a `Vec<Namespace>`. The function works on the module itself, with its live bindings, as a JavaScript caller passing the namespace would. Passing a module whose namespace the parameter's type does not allow (TypeScript's assignability, so a module with the same exports is allowed) panics with a message naming the type. Other places for a namespace in an entry point's signature (an array parameter, a record or tuple field, an async function's result) fail at conversion.

::: code-group

```ts [generated.ts]
import * as lib from './lib.js';
import * as other from './other.js';

export function describe(m: typeof lib | typeof other): string { return m.label; }
export function pick(n: number): typeof lib | typeof other { return n === 0 ? lib : other; }
```

```rust [main.rs]
use generated::Namespace;
println!("{}", String::from_utf16_lossy(&generated::describe(Namespace::Other)));
assert_eq!(generated::pick(0.0), Namespace::Lib);
```

:::

## Sharing types with a TypeScript front end

When only the back end of an application moves to Rust, the front end can keep the TypeScript types it has: the generated
structs hold the same fields. Converted calls of `JSON.stringify` also write the text Node.js writes, so what goes over the
wire does not change.

Once the Rust is the version you maintain, the types can come from it instead. Give what crosses the wire a type of its own,
with [`serde`](https://crates.io/crates/serde) and [`ts-rs`](https://crates.io/crates/ts-rs) deriving the JSON and the
TypeScript from it:

```rust
#[derive(serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UserJson {
    pub id: f64,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub email: Option<String>,
}

impl From<&User> for UserJson {
    fn from(user: &User) -> Self {
        let text = |units: &Vec<u16>| String::from_utf16_lossy(units);
        Self {
            id: user.id,
            display_name: text(&user.display_name),
            email: user.email.as_ref().map(text),
        }
    }
}
```

Do not derive them on the generated structs themselves. Their strings are `Vec<u16>`, which `serde` writes as a list of
numbers and `ts-rs` types as `Array<number>`, and their field names are in snake case. Two differences from
`JSON.stringify` remain: `serde_json` writes the `f64` 3 as `3.0`, which parses to the same number, and half of a surrogate
pair becomes the replacement character.

## Threading

Generated values are `Send + Sync`:

- class instances and `Date`s are `Arc<RwLock<..>>` handles; module state and shared cells are `Arc<Mutex<..>>` or `LazyLock` statics;
- owned function values are `Send + Sync` closures;
- promises are `Send + Sync` handles, but each thread has its own event loop: a run happens on the thread that calls the export. Independent programs can run on separate threads;
- locks are held only for one field or cell access, never across a call, so re-entrant code cannot deadlock. Concurrent use from several threads is data-race free, but compound JavaScript operations (such as `this.count++`) are not atomic across threads: a read and the following write are separate lock acquisitions.

Reference cycles between class instances are not collected yet (see [Classes](language/classes.md#reference-cycles)).

## WebAssembly

The same generated module builds for `wasm32-unknown-unknown`, to run in a browser, a worker or Node.js through [wasm-bindgen](https://github.com/wasm-bindgen/wasm-bindgen). Nothing changes in the TypeScript or the command line; the runtime switches on `cfg(target_arch = "wasm32")`:

- **The clock, `Math.random` and the console** come from the JavaScript host (`performance.now()`, `Date.now()`, `Math.random` for the seed, `console.log` and `console.error`), because `wasm32-unknown-unknown`'s `std` has no clock and discards standard output. Uncaught errors go to `console.error` and stop the instance with a panic; `process.exit` panics.
- **Async exports return a future.** On other targets an exported async function runs the event loop until no job, timer or host operation is left and returns the result. On `wasm32` the loop cannot block (a browser's main thread never may), so the export returns `__tsr_async::Run<T>`, a future of the same `Result`. Calling it runs the function at once up to its first wait, as the native wrapper does. Waiting yields to the host, and a host timer or host completion resumes the loop. The future is ready as soon as the function's promise settles, as a JavaScript caller sees it. The loop goes on with the timers left, as Node.js's does, and the order of jobs, timers and host tasks is Node.js's.
- **Synchronous exports** that start asynchronous work run what is ready and return; the host's event loop runs the timers and host operations left, as in JavaScript. A `Run` future of a promise nothing settles is never ready.
- **Host operations that use a thread elsewhere** run at once on `wasm32`, which has no threads, and still settle in a host task.
- **Web Crypto's random source** (`crypto.getRandomValues`, `crypto.randomUUID` and the keys `crypto.subtle.generateKey` makes) is the host's `crypto.getRandomValues`, in Node.js, a browser or a worker, instead of `getrandom`, which `wasm32-unknown-unknown` cannot use without extra configuration.
- **File I/O** (`node:fs` and `node:fs/promises`) calls Node.js's own `node:fs`, which the module finds with `process.getBuiltinModule('node:fs')` (Node.js 22.3 or later) when the instance runs in Node.js. Results and error messages are Node.js's. A browser has no file system: converting with `--target browser` rejects `node:fs`, and a Node.js-target build that calls it in a browser stops the instance with a panic that says the host has no file system.

A browser crate exposes the exports with `wasm-bindgen`; `wasm-bindgen-futures` turns the future into a JavaScript promise:

```rust
mod generated;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub async fn run_pipeline() -> Result<String, JsValue> {
    match generated::run_pipeline().await {
        Ok(text) => Ok(String::from_utf16_lossy(&text)),
        Err(error) => Err(JsValue::from_str(&error.to_string())),
    }
}
```

Build it with `cargo build --target wasm32-unknown-unknown --release` and `wasm-bindgen --target web` (or `--target nodejs`). `test/wasm.test.mjs` runs compiled programs this way in Node.js and in Chromium and compares their output with Node.js's. Set `TS_TO_RUST_HEADED=1` to watch the Chromium runs.

## Cargo dependencies

Two features make the generated module depend on crates besides `std`:

- **Host APIs** ([Host APIs](language/host-apis.md)): Web Crypto needs RustCrypto crates and `getrandom`. Each host runtime fragment names the crates it needs, so only the APIs the program uses add crates (`atob`, `btoa` and `structuredClone` need none). [`Intl.Collator` and `Intl.Segmenter`](language/strings.md#intlcollator-and-intlsegmenter) need ICU4X: `icu_locale_core` and `icu_provider` 2.4.0, with `icu_collator` 2.4.1 and `icu_normalizer` 2.4.0 for a collator and `icu_segmenter` 2.4.0 for a segmenter. Their data is not a crate: the module holds the data of the locales the program names (`__tsr_host_icu_data`), under the Unicode license (see THIRD_PARTY_NOTICES.md). `localeCompare` is a collator, so it needs these too (and, without a locale, `current_locale` on Windows to read the default locale, as `toLocaleUpperCase()` and `toLocaleLowerCase()` without a locale do). Local time (and a `timeZone` given at run time) needs `jiff` and `jiff-tzdb` with the IANA database, and, outside `wasm32`, `windows-registry` to find the Windows time zone.
- **Interop mode** ([interop mode](modules/interop.md)): keeping packages as JavaScript needs `rquickjs`.

The module names each crate in a `// Cargo dependency: ...` line after its first line, sorted, with an exact version, and the compiler writes the same list beside the output as `entry.deps.toml`. For a program that calls `crypto.subtle.digest`:

```toml
# Cargo dependencies of entry.rs.
[dependencies]
aes = "=0.8.4"
cbc = { version = "=0.1.2", features = ["alloc"] }
hmac = "=0.12.1"
sha1 = "=0.10.7"
sha2 = "=0.10.9"
sha3 = "=0.10.8"
```

A crate only `wasm32` needs is listed as `// Cargo dependency (wasm32): ...` and goes in a target section, as do crates only other targets need (`(not wasm32)`, and `(unix)` and `(windows)` for [signal listeners](language/host-apis.md#signals)). A program that uses timers, `console` or `Date.now` lists `wasm-bindgen`, for the [WebAssembly](#webassembly) host bridge:

```toml
[target.'cfg(target_arch = "wasm32")'.dependencies]
wasm-bindgen = "=0.2.130"
```

Copy the `[dependencies]` entries into your crate's `Cargo.toml` (they are exact, so your `Cargo.lock` resolves them to the versions the compiler was tested with). A module that needs no crate has no such lines, and a stale `entry.deps.toml` is removed. Two kinds of program build C code, so a C compiler must be available for them (on Windows, MSVC, which the `cc` crate finds through Visual Studio's installer; on Linux and macOS, `cc`): in interop mode, QuickJS, built by the `cc` crate, whose JavaScript engine starts on its own thread on first use; and a program that uses Zstandard (`zstdCompressSync` and the other `node:zlib` Zstandard functions), whose `zstd-sys` crate builds Node.js's zstd library. Their `wasm32` builds compile no C: Zstandard calls Node.js's own `node:zlib` there.

Host operations that run on other threads deliver their results through the event loop of the thread that runs the program, so the module stays `Send + Sync` and needs no async runtime crate.

## Determinism

The output is byte-identical for the same input on any machine: UTF-8, LF line endings, no timestamps, no absolute paths. It is safe to commit generated modules and diff them in review.

## Performance

Native performance depends on the workload. The [examples](examples.md#performance) include two benchmarks against Node: floating-point code runs at V8's speed on one thread and scales across cores, while tight integer loops are currently slower than V8.

### Allocator

A generated module never sets `#[global_allocator]`: the allocator belongs to the program that embeds it. Code that builds many short strings and objects (DOM building, parsing, serializing) spends much of its time in the allocator, and the platform allocator is slow at that, especially on Windows. A faster general-purpose allocator such as [mimalloc](https://crates.io/crates/mimalloc) is the recommended choice for such programs:

```toml
[dependencies]
mimalloc = { version = "0.1", default-features = false }
```

```rust
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
```

The example host crates do this behind a default `mimalloc` feature; `node examples/run.mjs --bench --system-alloc` builds them with the system allocator for comparison. On the xml-build benchmark (20,000-paragraph `document.xml`, Windows 11) mimalloc cuts the Rust time from 1.64-1.67 s to 0.78-0.94 s; on text-stats, from 125-134 ms to 95-100 ms.
