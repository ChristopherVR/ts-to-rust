---
title: Rust library API
---

# Rust library API

The `ts-to-rust` crate is also a library: the native emitter, which turns the front end's JSON intermediate representation (IR) into Rust source. Use it from a build script or a tool that already has IR; converting TypeScript itself needs the front end, which is JavaScript and runs on Node.js (the [installed binary](configuration.md#the-installed-binary) does both). The API reference is on [docs.rs](https://docs.rs/ts-to-rust).

```toml
[dependencies]
ts-to-rust = "0.1"
```

```rust
let ir = std::fs::read_to_string("module.ir.json")?;
let rust = ts_to_rust::emit(&ir)?;
std::fs::write("module.rs", rust)?;
```

| Item | Meaning |
|---|---|
| `emit(ir_json: &str) -> Result<String, CompileError>` | Emits one IR module as Rust source. Runs on its own thread with a 1 GiB stack (`EMITTER_STACK_BYTES`; only the pages it touches are used), because the emitter recurses as deeply as the source's expressions nest. |
| `compile(input: &[u8]) -> Result<String, CompileError>` | The same on the calling thread, from bytes. |
| `CompileError` | `InputTooLarge` (over `MAX_INPUT_BYTES`, 16 MiB), `InvalidInput` (not JSON of the IR's shape), `UnsupportedVersion` (IR of a version other than `IR_VERSION`), `InvalidIr` (a program the emitter rejects). Implements `std::error::Error`. |
| `IR_VERSION` | The IR version the emitter accepts (currently 1). |

The emitter validates the IR and never evaluates it. Output is deterministic: the same IR gives byte-identical Rust.

The default `graph` feature adds the Tree-sitter project graph behind `ts-to-rust-graph` (see [Native frontend and discovery](native-frontend.md)) and its dependencies, which the library does not use. Without it the crate builds for more targets, `wasm32-unknown-unknown` included (the [playground](playground.md) runs the emitter that way):

```toml
[dependencies]
ts-to-rust = { version = "0.1", default-features = false }
```

## Getting IR

The IR is the JSON the front end writes to the emitter's standard input. To keep it, point `--emitter` at a program that saves its standard input and then runs the real emitter (`ts-to-rust emit`, which reads IR on standard input and writes Rust to standard output). The IR format is internal: it changes with the compiler, and only IR from the same release of `ts-to-rust` is guaranteed to be accepted.

## Licensing

The crate is the compiler itself, so it is licensed under GPL-3.0-only: a tool that incorporates it falls under the license's terms. The Rust it emits is output, exempt under the [output exception](license.md); the crate's package includes both `LICENSE` and `LICENSE-EXCEPTION.md`.
