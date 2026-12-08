# ts-to-rust

A compiler for a deliberately small, checked TypeScript subset. The output is native Rust with no JavaScript runtime or generated compatibility layer. The first consumer is the OOXML Rust downsync, starting with document unit constants and DrawingML extent rounding.

## Run

Requires Node.js 22 or newer. Tests also require `rustc` on PATH.

```sh
npm ci
npm test
node bin/ts-to-rust.mjs --input ../ooxml/src/core/docx/drawing-units.ts --output drawing_units.rs
```

Pass `--project path/to/tsconfig.json` if module resolution needs it. Supply one TypeScript source and one Rust output per call. The output's parent directory must exist. A type or translation error reports the source file and position and leaves any previous output unchanged. Successful output is UTF-8 with LF line endings, contains neither machine-specific paths nor timestamps, and is independent of the checkout path.

## Contract

- Exported literal number/boolean constants and named functions with explicitly typed scalar parameters and return types.
- Local immutable scalar bindings, conditional branches, explicit returns, scalar arithmetic/comparisons and boolean operators, and calls to the module's functions.
- Named relative value imports of scalar literals from modules with only literal constant declarations. These imports are inlined after checking the resolved declaration and the imported module's complete body for side effects.
- TypeScript `number` maps to `f64`, including signed zero, infinities and NaN from runtime arithmetic. Booleans do not coerce into numbers. Supported built-in math functions are `abs`, `ceil`, `floor`, `sqrt` and `trunc`.
- The official TypeScript compiler API parses and type-checks the input and its imports. It never evaluates the module or its imports. The generator maintains its own narrower type/behavior checks and refuses unsupported constructs instead of silently generating stubs.
- There is no support yet for object graphs, strings, arrays, mutation, loops, callbacks, exceptions, generics, general imports/packages, DOM/Node APIs, I/O or async. This is not a general TypeScript-to-Rust compiler or OOXML parity. Native-OOXML performance has not been benchmarked.

Tests compile emitted Rust and compare rounding results with JavaScript on boundaries, negative values, signed zero, infinities and NaN. They also check deterministic output and reject unsupported input without replacing a valid artifact. Expand coverage by adding upstream-shaped fixtures and native comparisons before accepting more syntax.
