---
title: Getting started
---

# Getting started

## Requirements

| Tool | Version | Used for |
|---|---|---|
| Rust toolchain | 1.99.0 or newer (the repository pins 1.99.0 in `rust-toolchain.toml`) | Installing the compiler and compiling generated code |
| Node.js | 22 or newer, at conversion time only | Running the TypeScript front end, which uses the official compiler API |
| TypeScript | 5.9.x (tested with 5.9.3), installed in the project you convert | The checker the front end runs |
| C compiler | Only for [interop mode](modules/interop.md), which builds QuickJS through the `cc` crate | The `rquickjs` dependency of generated code that keeps packages as JavaScript |

Generated code needs neither Node.js nor TypeScript.

::: info Windows
On Windows, Rust links with the MSVC toolchain: install the Visual Studio Build Tools with the "Desktop development with C++" workload, and run `cargo`, `rustc` and `npm test` from a shell where the MSVC environment is loaded (a "Developer Command Prompt", or after calling `vcvars64.bat`). Without it, linking fails with `LNK1104: cannot open file 'msvcrt.lib'`.
:::

## Install

```sh
cargo install ts-to-rust
```

(Add `--locked` to build with the exact dependency versions the release was tested with.) This installs the `ts-to-rust` command (plus `ts-to-rust-emit` and `ts-to-rust-graph`, the [emitter](configuration.md#ts-to-rust-emit-native-emitter) and [graph tool](native-frontend.md) on their own). The JavaScript front end is built into the binary; it runs on the Node.js found on the `PATH` and loads the TypeScript compiler installed in your project, so add it there if it is not already a dependency:

```sh
npm install --save-dev typescript@5.9.3
```

TypeScript is found like any package the project imports: from the directory of `--project` (or of `--input` without it) upward through `node_modules`. A missing TypeScript, or a version outside 5.9.x, stops the conversion with a message saying what to install. [The installed binary](configuration.md#the-installed-binary) lists the environment variables that choose another Node.js or TypeScript.

### From source

To work on the compiler, or to run it without installing, clone the repository and install its Node dependencies:

```sh
git clone https://github.com/ChristopherVR/ts-to-rust.git
cd ts-to-rust
npm ci
```

`npm ci` installs the TypeScript compiler the front end uses, plus the bundlers and packages the tests compare against. `node bin/ts-to-rust.mjs` then takes the same arguments as `ts-to-rust`; its first run builds the native emitter with `cargo run --locked` (into `target/`). To skip that step, build the emitter once and pass it with `--emitter`:

```sh
cargo build --locked --release --bin ts-to-rust-emit
node bin/ts-to-rust.mjs --emitter target/release/ts-to-rust-emit --input example.ts --output example.rs
```

## Convert a file

Save this as `example.ts` (the repository has it at its root):

```ts
export function fahrenheit(celsius: number): number {
  return (celsius * 9) / 5 + 32;
}
```

Convert it:

```sh
ts-to-rust --input example.ts --output example.rs
```

The result:

```rust
// Converted from TypeScript by ts-to-rust.

pub fn fahrenheit(celsius: f64) -> f64 {
    ((celsius * 9_f64) / 5_f64) + 32_f64
}
```

## Use a tsconfig

Pass `--project` when module resolution or compiler options matter (path aliases, package exports, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`):

```sh
ts-to-rust --project tsconfig.json --input src/entry.ts --output generated/entry.rs
```

The checker always runs in strict mode; see [Configuration reference](configuration.md#compiler-options) for which options the compiler overrides.

## What a call does

- One call converts one TypeScript entry (`.ts`, `.mts` or `.cts`, not a declaration file) and everything it imports into one Rust module (`.rs`).
- The output's parent directory must exist.
- A type error or an unsupported construct prints the source file and position with a reason, exits with status 1, and leaves any previous output file unchanged (the output is written to a temporary file and renamed only on success).
- Successful output is UTF-8 with LF line endings, contains neither machine-specific paths nor timestamps, and does not depend on where the compiler is checked out.

For example, [Date locale formatting](language/dates.md#locale-formatting) requires an explicit supported locale. Omitting it gives a diagnostic at the call site.

```ts
export function currentTime(d: Date): string {
  return d.toLocaleTimeString();
}
```

```text
.../current-time.ts:2:10: Date locale formatting requires a literal locale or a nonempty list of literal locales
```

## A slightly larger example

The source, and the public surface of the generated module:

::: code-group

```ts [example.ts]
export class Counter {
  private count = 0;
  increment(): number {
    this.count++;
    return this.count;
  }
}

export function parsePercent(text: string): number {
  const value = Number(text);
  if (Number.isNaN(value) || value < 0 || value > 100) {
    throw new RangeError(`not a percentage: ${text}`);
  }
  return value / 100;
}

export function total(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}
```

```rust [example.rs (public surface)]
pub type Counter = self::__tsr_object::Handle<CounterTsrObject>;   // Arc<RwLock<..>>
pub fn counter_new() -> Counter;
pub fn counter_increment(this: &Counter) -> f64;
pub fn parse_percent(text: Vec<u16>) -> Result<f64, self::__tsr_error::Error>;
pub use self::parse_percent as parsePercent;
pub fn total(values: &[f64]) -> f64;
```

:::

Strings are UTF-16 code units (`Vec<u16>`), arrays passed in are borrowed slices, a function that can throw returns `Result`, and a class instance is a shared handle. [How it works](how-it-works.md) explains each of these choices, and [Generated code and embedding](generated-code.md) shows how to call the module from Rust.

## Next steps

- [Language support](language/index.md): what compiles, and what fails at conversion.
- [Modules and packages](modules/index.md): imports, `node_modules` packages, and interop mode.
- [Configuration reference](configuration.md): every flag of every command.
