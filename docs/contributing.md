---
title: Contributing and testing
nav_order: 11
---

# Contributing and testing
{: .no_toc }

1. TOC
{:toc}

## Repository layout

| Path | Contents |
|---|---|
| `bin/ts-to-rust.mjs` | The command line: conversion, `project` and `infer`. |
| `src/` | The Node front end: `transpile.mjs` (lowering to IR), `modules.mjs`, `package-resolution.mjs`, `package-units.mjs`, `project.mjs` (audit), `regex.mjs`, `promises.mjs`, `const-eval.mjs`, the JavaScript lane (`js-lane.mjs`, `js-packages.mjs`, `js-model.mjs`, `js-eval.mjs`, `infer.mjs`, `js-emit.mjs`) and `interop.mjs`. |
| `native/src/` | The Rust crate `ts-to-rust-emit`: the emitter (`emitter.rs`, `emitter/`), IR and types (`ir.rs`, `types.rs`), fallibility analysis (`effects.rs`), the runtimes embedded into generated code (`*_ops.rs`, `map.rs`, `dict.rs`, `regex.rs`, `date.rs`, `async_runtime.rs`, ...), and the native graph tool (`project_graph*.rs`). `unsafe` code is forbidden by a crate lint. |
| `native/tests/` | Rust integration tests: `backend.rs` (emitter, runtimes, async and interop boundary) and `project_graph.rs`. |
| `test/*.test.mjs` | Node test files (`node:test`), one per feature area. |
| `test/support/` | Shared harnesses: `compare.mjs` (compile with esbuild and with ts-to-rust, run both, compare) and `interop.mjs`. |
| `test/fixtures/` | TypeScript fixtures (signal quantization, finance and eligibility rules, SHA digests, dates, xmldom parts), plus small JavaScript packages for the JavaScript lane and interop tests. |
| `docs/` | This site. |

## Running the tests

```sh
npm ci
cargo test --locked
npm test
```

`npm test` runs `node --test --test-concurrency=1 "test/*.test.mjs"`. The tests invoke `rustc` and `clippy-driver`, so a Rust toolchain must be on the `PATH`. Node.js 22.12 or later is needed for the bundled Vite fixture. Set `TS_TO_RUST_TEST_EMITTER` to a prebuilt `ts-to-rust-emit` to skip `cargo run` in each test.

{: .note }
> **Windows.** Load the MSVC environment before running `cargo` or `npm test` (for example, call `vcvars64.bat` from the Visual Studio Build Tools in the same `cmd` session). Without it, linking fails with `LNK1104: cannot open file 'msvcrt.lib'`. If esbuild fails because of the system temporary directory, point `TMP` and `TEMP` at a short local folder.

## What the tests check

Tests compile emitted Rust and compare its behavior with Node's, across signal quantization, finance and eligibility rules, including exhaustive two-byte prefixes, floating-point boundaries and rejected coercions. The usual pattern (`compareStrings` in `test/support/compare.mjs`):

1. Bundle the TypeScript with esbuild and run each named export in Node.
2. Convert the same source with ts-to-rust (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
3. Build the generated Rust with `clippy-driver --edition=2024 -Dwarnings` and run it.
4. Require identical output, line by line.

Rejection tests (`rejects`) require each unsupported case to fail with a given message and to leave earlier output in place. Other tests check deterministic output, bundler parity (esbuild, webpack and Vite builds of the same fixtures; see [Module resolution](modules/resolution.md#what-the-tests-prove)), compile-time evaluation against what Node builds, and interop results against Node running the real package.

## Continuous integration

[`.github/workflows/compiler.yml`](https://github.com/ChristopherVR/ts-to-rust/blob/main/.github/workflows/compiler.yml) runs on pushes to `main`, pull requests and manual dispatch, on `ubuntu-24.04` and `windows-2025`, with Node.js 24.14.1 and a 45-minute timeout:

```sh
rustup show active-toolchain
cargo fmt --all --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
npm ci --ignore-scripts
npm test
```

## Adding a construct

Add checked source constructs to the front end and lower them to an explicit Rust representation. Keep TypeScript module resolution and the Rust backend separate from the build tools that call them.

Before supporting a new construct, add cross-language tests for normal results and boundary behavior, and rejection tests for the cases the lowering cannot reproduce exactly. Platform APIs and dynamic JavaScript behavior need explicit, documented support rather than guessed mappings. When a construct lands, document it on the matching [language page](language/index.md), including what fails at conversion.

Major next steps are richer cross-module types, value types and collections, ownership-aware records and string semantics, and the host platform layer for I/O APIs.

## Debugging inference

Set `TSR_TRACE` to a regular expression of slot labels to print where facts enter matching inference slots, and `TSR_STACK=1` to add a short stack to each line. `node bin/ts-to-rust.mjs infer --package NAME` reports inference coverage for a whole package.

## License of contributions

The compiler is licensed under GPL-3.0-only; see [License](license.md).
