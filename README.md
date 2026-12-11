<div align="center">

# ts-to-rust

### A TypeScript-to-Rust compiler with exact JavaScript semantics

**Compile checked TypeScript to native, thread-safe Rust that behaves exactly as it does in Node.js, or get a precise error explaining why it cannot.**

[![Compiler CI](https://github.com/ChristopherVR/ts-to-rust/actions/workflows/compiler.yml/badge.svg)](https://github.com/ChristopherVR/ts-to-rust/actions/workflows/compiler.yml)
[![Rust](https://img.shields.io/badge/rust-1.99.0%20(2024)-orange.svg)](rust-toolchain.toml)
[![Node](https://img.shields.io/badge/node-%3E%3D22-green.svg)](#requirements)
[![TypeScript](https://img.shields.io/badge/typescript-5.9.3-blue.svg)](package.json)
[![Platforms](https://img.shields.io/badge/platforms-Linux%20%7C%20Windows-lightgrey.svg)](#ci)
[![License](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](#license)

<p>
<a href="https://christophervr.github.io/ts-to-rust/"><b>Documentation</b></a> ·
<a href="#quick-start"><b>Quick Start</b></a> ·
<a href="#project-status"><b>Status</b></a> ·
<a href="#requirements"><b>Requirements</b></a> ·
<a href="#cli-reference"><b>CLI Reference</b></a> ·
<a href="https://christophervr.github.io/ts-to-rust/language/"><b>Language Support</b></a> ·
<a href="#architecture"><b>Architecture</b></a>
</p>

</div>

> [!WARNING]
> **Early development.** ts-to-rust supports a growing, explicitly documented subset of TypeScript. Code outside that subset is rejected at conversion, never approximated, so expect to meet unsupported constructs in real code bases.

---

`ts-to-rust` is a deterministic, domain-independent compiler from TypeScript to native Rust. The official TypeScript checker reads the program; the compiler lowers it to a typed intermediate representation, and a Rust backend emits a self-contained Rust module. The compiled lane has no JavaScript engine, no garbage collector and no generated compatibility layer.

The rule is **exact or nothing**: every supported construct reproduces JavaScript's behavior, edge cases included (negative zero, NaN, UTF-16 strings, property order, microtask order), and is tested against Node.js. Anything the compiler cannot reproduce exactly **fails closed** with the source position and a reason. Generated values are `Send + Sync`, so compiled code can be shared across threads.

The driving workload is an OOXML (Office Open XML) library written in TypeScript: the goal is to compile that library and its dependencies, such as `@xmldom/xmldom`, from their own source to a Rust crate, for native performance and multithreading. Every feature is still a general language rule; the compiler has no project-specific presets or transformations.

## Contents

- [Features](#features): What the compiler does
- [Project Status](#project-status): What compiles today
- [Requirements](#requirements): What you need installed
- [Quick Start](#quick-start): Convert a first file
- [CLI Reference](#cli-reference): Every command and flag
- [Architecture](#architecture): How the pieces fit together
- [Benchmarks](#benchmarks): Performance numbers
- [CI](#ci): What runs on every push
- [Documentation](#documentation): The full reference
- [License](#license): GPL-3.0-only, with an exception for generated code

---

## Features

- **Exact JavaScript semantics**: numbers are `f64` with JavaScript's signed zero and NaN, strings are UTF-16 code units, `Math` functions match V8 bit for bit (ports of V8's fdlibm code), dictionaries keep JavaScript property order, regular expressions follow ECMAScript (Unicode properties, lookbehind, named groups), and async code runs with Node's exact job ordering.
- **Fails closed**: unsupported constructs, and supported ones whose exactness the compiler cannot prove (for example, observable sharing of an array), stop the conversion with file, line, column and reason. A failed conversion leaves the previous output untouched.
- **Native, thread-safe output**: values are Rust values where JavaScript sharing cannot be observed (borrowed slices, owned `Vec`s, structs), objects with identity are `Arc<RwLock<..>>` handles, `throw` becomes `Result`, `never` becomes `Infallible`, unions of primitives become enums. Everything generated is `Send + Sync`.
- **Self-contained modules**: the runtime parts a program uses (maps, regex matcher, async event loop, dates, ...) are embedded in the generated module, which depends only on `std`.
- **Dependencies compiled from source**: TypeScript packages under their own compiler options (`--package-source`), and untyped CommonJS JavaScript packages through whole-program type inference and compile-time evaluation of their initialization (`--compile-package`). `@xmldom/xmldom`'s DOM building and serializer compile from unmodified source.
- **Opt-in interop mode**: `--interop-package` keeps a package as JavaScript, run by QuickJS embedded in the generated code behind a boundary typed by the package's `.d.ts` files.
- **Deterministic**: byte-identical output for the same input on any machine; no timestamps, no absolute paths.
- **Bundler parity**: module resolution is tested against esbuild, webpack and Vite builds of the same fixtures.

---

## Project Status

| Area | Status |
|---|---|
| Numbers, `bigint`, `Math`, integer operators | Supported (`cbrt`, `imul`, `fround`, `clz32` not yet) |
| Strings, template literals, regular expressions | Supported, UTF-16 exact; literal patterns only |
| Arrays, tuples, records, dictionaries, `Map`, `Set` | Supported as values; observable aliasing is rejected; no `WeakMap`/`WeakSet` |
| `Uint8Array`/`Uint32Array`/`Int32Array`, `DataView`, `TextEncoder`/`TextDecoder` | Supported (no shared `ArrayBuffer`s, no streaming decode) |
| Functions, closures, owned function values, generics, rest parameters | Supported |
| Classes, inheritance, accessors, `Error` subclasses | Supported (no generic classes, decorators or mixins; reference cycles leak for now) |
| `throw`, `try`/`catch`/`finally` | Supported |
| `async`/`await`, promises, `setTimeout`, `queueMicrotask` | Supported with Node's job order (no async generators, `for await`, `setInterval`) |
| `Date` | UTC semantics and ISO parsing; local time fails at conversion |
| Modules, path aliases, package exports, import cycles | Supported (no default imports/exports, no dynamic `import()`) |
| TypeScript packages from source (`--package-source`) | Supported; packages cannot yet import other packages |
| JavaScript packages from source (`--compile-package`) | CommonJS packages; xmldom's DOM and serializer compile, its `DOMParser` does not yet |
| Interop mode (`--interop-package`) | Supported for synchronous APIs; no `Promise` results yet |
| Host APIs (`fetch`, `fs`, workers, `crypto.subtle`, streams) | Not yet: needs a host platform layer |

The full, construct-by-construct reference, including every case that fails at conversion, is in the [Language support](https://christophervr.github.io/ts-to-rust/language/) section of the documentation.

---

## Requirements

- **Node.js 22 or newer** for the TypeScript front end (22.12 or newer to run the test suite's Vite fixture).
- **Rust toolchain**: the channel pinned in [`rust-toolchain.toml`](rust-toolchain.toml) (1.99.0 with `rustfmt` and `clippy`); `rustup` installs it automatically.
- **Windows**: the MSVC build tools ("Desktop development with C++"); run `cargo` and `npm test` with the MSVC environment loaded (`vcvars64.bat`), otherwise linking fails with `LNK1104`.
- **C compiler**: only for interop mode, whose generated code builds QuickJS through the `cc` crate.

---

## Quick Start

```sh
git clone https://github.com/ChristopherVR/ts-to-rust.git
cd ts-to-rust
npm ci
node bin/ts-to-rust.mjs --input example.ts --output example.rs
```

The first run builds the native emitter with Cargo. `example.ts`:

```ts
export function fahrenheit(celsius: number): number {
  return (celsius * 9) / 5 + 32;
}
```

becomes `example.rs`:

```rust
// @generated by ts-to-rust. Do not edit.

pub fn fahrenheit(celsius: f64) -> f64 {
    ((celsius * 9_f64) / 5_f64) + 32_f64
}
```

For real projects, pass the tsconfig, and select the packages to compile:

```sh
node bin/ts-to-rust.mjs --project tsconfig.json --input src/entry.ts --output generated/entry.rs
```

Add the generated module to a crate of your own (`mod entry;`). See [Getting started](https://christophervr.github.io/ts-to-rust/getting-started/) and [Generated code and embedding](https://christophervr.github.io/ts-to-rust/generated-code/).

---

## CLI Reference

```text
ts-to-rust --input <file.ts|.mts|.cts> --output <file.rs>   Convert one entry and its imports to one Rust module
  --project <tsconfig.json>                                  Compiler options and module resolution context
  --emitter <path>                                           Use a prebuilt ts-to-rust-emit instead of `cargo run`
  --allow-package <name>...                                  Include an installed package's TypeScript source
  --package-source <name>=<dir>...                           Compile a TypeScript package under its own tsconfig
  --compile-package <name>...                                Compile an untyped CommonJS package from its JavaScript
  --interop-package <name>...                                Keep a package as JavaScript (embedded QuickJS; writes .deps.toml)

ts-to-rust project --project <tsconfig.json>... --report <report.json>
  [--root <dir> --inventory <sources.json>] [--emitter <path>] [--allow-package <name>...]
                                                             Audit every implementation of one or more projects

ts-to-rust infer --package <name> [--from <dir>] [--report <report.json>]
                                                             Report type inference coverage of a JavaScript package

ts-to-rust-graph --root <dir> --project <tsconfig>... [--report <new.json>]
                                                             Discover a project's source graph without Node (Tree-sitter)
ts-to-rust-graph --root <dir> --project <tsconfig> --entry <file.ts> [--output <new.rs>]
                                                             Compile a scalar subset without Node

ts-to-rust-emit                                              Native emitter: JSON IR on stdin, Rust on stdout
```

`ts-to-rust` is `node bin/ts-to-rust.mjs`; the native binaries build with `cargo build --locked --bin <name>`. Every command takes `--help`. The [configuration reference](https://christophervr.github.io/ts-to-rust/configuration/) covers each flag, the tsconfig options the compiler honours or overrides, exit codes and environment variables.

---

## Architecture

```mermaid
flowchart LR
    subgraph Front["Node.js front end (src/)"]
        Prog["TypeScript program<br/>official checker, strict"] --> Lower["src/transpile.mjs<br/>lowering"]
        Units["--package-source<br/>units (own tsconfig)"] --> Prog
        subgraph JSLane["JS lane: --compile-package"]
            Model["js-model"] --> Eval["js-eval<br/>(load-time evaluation)"] --> Infer["infer<br/>(whole-program types)"] --> JSEmit["js-emit<br/>(typed TS modules)"]
        end
        JSEmit --> Prog
        Interop["src/interop.mjs<br/>--interop-package"] --> Lower
    end
    Lower -->|"JSON IR v1 (stdin)"| Emit["native/ emitter<br/>ts-to-rust-emit"]
    Emit -->|"Rust (stdout)"| Out["generated .rs<br/>+ embedded runtimes"]
    Interop -.->|"bundled JS, typed boundary"| Out
    Out -.-> QJS["QuickJS thread<br/>(rquickjs, interop only)"]
    Graph["ts-to-rust-graph<br/>Tree-sitter, no Node"] -->|"scalar subset"| Out
```

1. The official TypeScript compiler API parses and type-checks the entry and its imports in strict mode. It never evaluates them.
2. `src/transpile.mjs` lowers supported constructs to a versioned, typed IR; unsupported ones fail here.
3. The native emitter (`native/src/`) validates the IR, computes which functions can fail, and writes the Rust module with the runtime parts it uses.

Untyped JavaScript packages enter through the JS lane, which models, evaluates and type-infers the package and hands typed TypeScript modules back to the checker. TypeScript packages compile as separate units under their own options. Interop packages are bundled into the output and run on a dedicated QuickJS thread. See [How it works](https://christophervr.github.io/ts-to-rust/how-it-works/).

---

## Benchmarks

Measurements are pending: neither the compiler nor the generated code has been benchmarked yet, and native performance will depend on the workload.

---

## CI

[`.github/workflows/compiler.yml`](.github/workflows/compiler.yml) runs on every push to `main` and every pull request, on `ubuntu-24.04` and `windows-2025` with Node.js 24: `cargo fmt --check`, `cargo clippy --all-targets -D warnings`, `cargo test --locked`, and `npm test`. The Node tests convert TypeScript fixtures, build the generated Rust with `clippy-driver -Dwarnings`, run it, and require the same output as Node running the same source; they also check rejections, deterministic output and bundler parity. See [Contributing and testing](https://christophervr.github.io/ts-to-rust/contributing/).

---

## Documentation

The documentation site, <https://christophervr.github.io/ts-to-rust/>, is built from [`docs/`](docs) by GitHub Pages:

| Page | Covers |
|---|---|
| [Getting started](https://christophervr.github.io/ts-to-rust/getting-started/) | Install, first conversion, what a call does |
| [How it works](https://christophervr.github.io/ts-to-rust/how-it-works/) | Pipeline, IR, value model, embedded runtimes |
| [Language support](https://christophervr.github.io/ts-to-rust/language/) | Every supported construct and what fails at conversion |
| [Modules and packages](https://christophervr.github.io/ts-to-rust/modules/) | Resolution, JavaScript and TypeScript packages, interop mode |
| [Configuration reference](https://christophervr.github.io/ts-to-rust/configuration/) | Flags, tsconfig options, environment variables |
| [Generated code and embedding](https://christophervr.github.io/ts-to-rust/generated-code/) | Using the output from Rust, threading, `.deps.toml` |
| [Semantics and limitations](https://christophervr.github.io/ts-to-rust/limitations/) | Where compiled code differs from Node, and what is missing |
| [FAQ](https://christophervr.github.io/ts-to-rust/faq/) | Common questions |

---

## License

ts-to-rust is licensed under **GPL-3.0-only** ([LICENSE](LICENSE)): forks and redistributions of the compiler must stay open source under the same license.

Everything the compiler **generates**, including the runtime code it embeds in its output and the `.deps.toml` manifests it writes, is exempt under the [output exception](LICENSE-EXCEPTION.md). You can compile your own code and ship the result under any license, including a proprietary one. See [License](https://christophervr.github.io/ts-to-rust/license/) for a summary.
