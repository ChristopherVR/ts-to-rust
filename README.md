<a href="https://christophervr.github.io/ts-to-rust/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/coast-dark.png">
    <img src=".github/coast-light.png" width="100%" alt="ts-to-rust — TypeScript to native Rust">
  </picture>
</a>

<div align="center">

[**Documentation**](https://christophervr.github.io/ts-to-rust/) ·
[Quick start](#quick-start) ·
[Playground](https://christophervr.github.io/ts-to-rust/playground) ·
[Examples](#examples) ·
[Language support](https://christophervr.github.io/ts-to-rust/language/) ·
[Contributing](https://christophervr.github.io/ts-to-rust/contributing)

[![Compiler CI](https://github.com/ChristopherVR/ts-to-rust/actions/workflows/compiler.yml/badge.svg)](https://github.com/ChristopherVR/ts-to-rust/actions/workflows/compiler.yml)
[![Docs](https://github.com/ChristopherVR/ts-to-rust/actions/workflows/docs.yml/badge.svg)](https://github.com/ChristopherVR/ts-to-rust/actions/workflows/docs.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-blue.svg)](#license)

</div>

**ts-to-rust** compiles a checked TypeScript program into a Rust module you can call from your own crate. The compiler uses the official TypeScript checker. The resulting native code runs without Node.js or a JavaScript engine.

<a href="#quick-start">
  <picture>
    <source media="(max-width: 760px)" srcset=".github/example-mobile.png">
    <img src=".github/example.png" width="100%" alt="The TypeScript fahrenheit function compiles to a public Rust function, with number mapped to f64. Jump to the runnable example.">
  </picture>
</a>

The goal is to preserve JavaScript behaviour down to signed zero, UTF-16 strings and the order of async jobs. When the compiler can’t preserve that behaviour, it reports the file, line, column and reason, leaving your last successful build intact.

> [!NOTE]
> **Early development.** The compiler supports a [subset of TypeScript](https://christophervr.github.io/ts-to-rust/limitations#status-by-area). Start with one function or module and check its dependencies before converting a larger project.

## Quick start

You’ll need **Rust 1.99.0 or newer**, **Node.js 22 or newer** and **TypeScript 5.9.x**. Node.js and TypeScript are only needed during conversion. See the [setup guide](https://christophervr.github.io/ts-to-rust/getting-started) for Windows prerequisites and instructions for building from source.

```sh
cargo install ts-to-rust
cargo new --bin temperature
cd temperature
npm install --save-dev typescript@5.9.3
```

Save [`example.ts`](example.ts) next to `Cargo.toml` in the new project.

```ts
export function fahrenheit(celsius: number): number {
  return (celsius * 9) / 5 + 32;
}
```

Compile the file directly into your crate.

```sh
ts-to-rust --input example.ts --output src/temperature.rs
```

The generated `src/temperature.rs` contains a public function. TypeScript’s `number` maps to Rust’s `f64`.

```rust
pub fn fahrenheit(celsius: f64) -> f64 {
    ((celsius * 9_f64) / 5_f64) + 32_f64
}
```

Replace `src/main.rs` with the following code and run `cargo run --quiet`. It prints `68`.

```rust
mod temperature;

fn main() {
    println!("{}", temperature::fahrenheit(20.0));
}
```

## How the code fits together

Each conversion follows imports from one entry point and writes a single Rust module. Exported functions become public Rust items. The compiler includes the runtime helpers the program uses.

| TypeScript | Rust |
| --- | --- |
| `readonly number[]` parameter | A borrowed slice, `&[f64]` |
| `string` | A vector of UTF-16 code units, `Vec<u16>` |
| A function that can throw | A function returning `Result<T, Error>` |
| Objects with shared identity | Thread-safe handles backed by `Arc<RwLock<…>>` |

The compiler can compile TypeScript packages and supported CommonJS dependencies from source. If a package needs to stay in JavaScript, [interop mode](https://christophervr.github.io/ts-to-rust/modules/interop) lets you opt into an embedded QuickJS engine.

For a library with independent exports, use `--isolated-exports` with an entry such as `export { read } from "./library"`. The compiler checks the original modules, follows the selected declarations and checks the reduced program again. Use this option only when the selected code works without unrelated top-level initialization or side-effect imports.

## Examples

Each example pairs the TypeScript source with its generated Rust module and a host crate.

| Example | What to look for |
| --- | --- |
| [Word statistics](examples/text-stats/) | Count words with a `Map`, regular expressions and a custom sort order. |
| [Checksums](examples/checksums/) | Compute CRC-32, Adler-32 and base64 over a `Uint8Array`. |
| [Inventory](examples/inventory/) | See class inheritance, dates and thrown errors translated into Rust. |
| [Async pipeline](examples/async-pipeline/) | Compare how promises, timers and microtasks run in Node.js and Rust. |
| [XML generation](examples/xml-build/) | Build Office Open XML parts with `@xmldom/xmldom` compiled from source. |
| [Parallel rendering](examples/parallel/) | Call a compiled Mandelbrot renderer from multiple Rust threads. |
| [DOCX reader](examples/interop-docx/) | Run `jszip` and `@xmldom/xmldom` in QuickJS through interop mode. |

To compare the two implementations from a repository checkout, run these commands at the repository root. The [example runner](https://christophervr.github.io/ts-to-rust/examples#running-them) checks the generated code and compares the programs’ output.

```sh
npm ci
node examples/run.mjs inventory xml-build --verify
```

## Documentation

- [How it works](https://christophervr.github.io/ts-to-rust/how-it-works) follows a program from type checking to Rust source.
- The [playground](https://christophervr.github.io/ts-to-rust/playground) converts TypeScript in the browser and shows each stage's output.
- [Language support](https://christophervr.github.io/ts-to-rust/language/) and [limitations](https://christophervr.github.io/ts-to-rust/limitations) cover supported constructs and differences from Node.js.
- [Modules and packages](https://christophervr.github.io/ts-to-rust/modules/) explains how imports and dependencies are resolved.
- [Configuration](https://christophervr.github.io/ts-to-rust/configuration) lists CLI flags and project options.
- [Generated code](https://christophervr.github.io/ts-to-rust/generated-code) covers calling conventions and embedding the output in a crate.
- [Rust library API](https://christophervr.github.io/ts-to-rust/rust-api) and [docs.rs](https://docs.rs/ts-to-rust) cover using the emitter directly.

## License

The compiler is licensed under [GPL-3.0-only](LICENSE). The [output exception](LICENSE-EXCEPTION.md) lets you distribute generated code, including the compiler’s embedded runtime helpers, under terms you choose. Third-party code retains its own licences.
