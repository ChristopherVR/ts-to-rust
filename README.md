# ts-to-rust

A domain-independent TypeScript-to-Rust compiler. It emits native Rust from a checked subset of TypeScript, with no JavaScript runtime or generated compatibility layer. Features are reusable across projects; the compiler has no project-specific presets or transformations.

## Run

Requires Node.js 22 or newer. Tests also require `rustc` on PATH.

```sh
npm ci
npm test
node bin/ts-to-rust.mjs --input example.ts --output example.rs
```

Pass `--project path/to/tsconfig.json` if module resolution needs it. Supply one TypeScript source and one Rust output per call. The output's parent directory must exist. A type or translation error reports the source file and position and leaves any previous output unchanged. Successful output is UTF-8 with LF line endings, contains neither machine-specific paths nor timestamps, and is independent of the checkout path.

## Contract

- Exported literal number/boolean constants and named functions with explicitly typed scalar parameters and return types.
- Local scalar constants and mutable bindings, assignment, conditional branches, boolean-controlled while loops, unlabelled break/continue, explicit returns, scalar operators, and calls to the module's functions.
- Named relative value imports of scalar literals from modules with only literal constant declarations. These imports are inlined after checking the resolved declaration and the imported module's complete body for side effects.
- TypeScript `number` maps to `f64`, including signed zero, infinities and NaN from runtime arithmetic. Booleans do not coerce into numbers. Supported built-in math functions are `abs`, `ceil`, `floor`, `sqrt` and `trunc`.
- The official TypeScript compiler API parses and type-checks the input and its imports. It never evaluates the module or its imports. The generator maintains its own narrower type/behavior checks and refuses unsupported constructs instead of silently generating stubs.
- There is no support yet for strings, arrays, object graphs, other loop forms, callbacks, exceptions, generics, general imports/packages, DOM/Node APIs, I/O or async. Unsupported TypeScript fails at conversion. Native performance depends on the workload and has not been benchmarked.

Tests compile emitted Rust and compare its behavior across signal quantization, finance and eligibility rules, including floating-point boundaries and rejected coercions. They also check deterministic output and reject unsupported input without replacing a valid artifact.

## How to extend it

Add checked source constructs to the front end and lower them to an explicit Rust representation. Keep TypeScript module resolution and the Rust backend separate from the build tools that call them. Before supporting a new construct, add cross-language tests for normal results and boundary behavior. Major next steps are typed cross-module functions, value types and collections, then ownership-aware records and string semantics. Platform APIs and dynamic JavaScript behavior need explicit, documented support rather than guessed mappings.
