---
title: Examples
---

# Examples

The [`examples/`](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples) directory holds
complete programs written as ordinary TypeScript, converted to Rust, and run both ways. Each one
commits the generated module next to its source, so you can read exactly what the compiler produced.

1. TOC

## The examples

| Example | Shows |
|---|---|
| [text-stats](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples/text-stats) | Word and line statistics of a file: a class holding a `Map`, `matchAll` over a regex, `split`, `sort` with a comparator, padding |
| [checksums](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples/checksums) | CRC-32, Adler-32 and base64 over `Uint8Array`, with a benchmark against Node |
| [inventory](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples/inventory) | Class inheritance and overrides, `Error` subclasses as `Result`, UTC dates, records |
| [async-pipeline](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples/async-pipeline) | `async`/`await`, `Promise.all`/`race`, `setTimeout` and microtasks in Node's exact order |
| [xml-build](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples/xml-build) | OOXML package parts built with `@xmldom/xmldom`, compiled from its JavaScript source |
| [parallel](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples/parallel) | A compiled renderer called from every core with `std::thread::scope` |

## Layout

Every example has the same shape:

```text
examples/<name>/
  ts/<program>.ts      the TypeScript that is compiled
  ts/main.ts           a Node driver: reads input, calls the program, prints
  tsconfig.json        the project the compiler reads
  generated/<name>.rs  the Rust ts-to-rust wrote (committed, never edited)
  rust/                a host crate whose main.rs does what ts/main.ts does
  README.md            the TypeScript, the Rust and the output
```

The host crate includes the generated module with a `#[path]` attribute, so it needs no build
script and no dependencies:

```rust
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/text_stats.rs"]
mod text_stats;
```

## Running them

From the repository root, with the [requirements](getting-started.md#requirements) installed and
`npm ci` run (on Windows, in a shell with the MSVC environment loaded):

```sh
node examples/run.mjs                          # every example
node examples/run.mjs inventory xml-build      # some of them
node examples/run.mjs checksums parallel --bench
```

For each example, `run.mjs`:

1. converts `ts/<program>.ts` to `generated/` (with `--verify`, converts to a temporary file and
   requires it to equal the committed module instead);
2. builds the host crate in release mode into the shared `examples/target`;
3. bundles `ts/main.ts` with esbuild and runs it with Node, and runs the Rust executable, with the
   same arguments;
4. fails unless both print exactly the same standard output. With `--bench`, timings go to
   standard error and are printed side by side.

`npm test` runs the same check for every example (`test/examples.test.mjs`).

## Performance

The two benchmarks were measured with release builds on an AMD Ryzen 7 9800X3D (8 cores,
16 threads), Windows 11, Rust 1.99.0 and Node 24.14.1, on a machine that was also running other
work. Each example's README has the full table.

| Workload | Node | Generated Rust |
|---|---|---|
| Mandelbrot 1920x1080, 2,000 iterations, 1 thread | 2.6-3.2 s | 2.4-3.6 s |
| Same, Rust on 16 threads | - | 0.24-0.48 s (about 6-11x faster than Node) |
| CRC-32 over 64 MiB | 110-125 ms | 680-770 ms (about 6x slower) |
| Adler-32 over 64 MiB | 40-45 ms | 195-205 ms (about 5x slower) |

Floating-point code compiles to the same arithmetic V8 runs, and the `Send + Sync` output then
scales across cores. Integer-heavy loops are slower than V8 today: a `number` is always an `f64`
in the generated code, so each bitwise operator converts to a 32-bit integer and back and each
element read checks its `f64` index, where V8's JIT keeps such loops in integer registers.
Reading a `Map` or array held in a class field also copies it (see
[Classes](language/classes.md#collections-in-fields)), which can dominate a program that does so
in a hot loop, as the text-stats README notes.
