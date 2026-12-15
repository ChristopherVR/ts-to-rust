---
title: Performance
---

# Performance

Measure conversion time and execution time separately. Faster conversion helps during a build. Faster generated code matters each time the application calls it.

## Compare generated code

Install the [build prerequisites](getting-started.md), run `npm ci` and install the Wasm target with `rustup target add wasm32-unknown-unknown`. From this checkout, run the same benchmark driver against both compiler revisions. Replace `../baseline` with another checkout that has its own dependencies installed.

```sh
node scripts/bench.mjs --compiler ../baseline --save before --rounds 1 byteSum
node scripts/bench.mjs --compare before --save current --rounds 9
```

The first command builds all baseline workloads and times just one as a smoke test. The second reruns both sets of binaries alongside the TypeScript compiled to JavaScript by esbuild and run by Node. The driver checks that both builds used the same inputs, Rust version, size and SIMD setting. It prints median microseconds per call and stores the individual samples in `target/bench/current/timings.json`.

The 32 workloads cover checksums, hashing, typed arrays, text search, replacement, maps and XML decoding. To narrow a run, append workload names such as `crc32 pipeline foldAscii`. Try `--size 256` for small calls, `--size 1048576` for larger buffers or `--simd` for Wasm SIMD. Apply the same settings to both commands and use distinct output directories.

Each run has a warmup followed by timed rounds in alternating order. The default input size is 65,536 bytes or UTF-16 units. The UTF-16 decoder reads two bytes per unit and the entry name decoder reads up to 128 bytes. The driver compares numeric results and hashes of complete strings and digests. During timed string calls it samples the length and a character to avoid timing a second full scan.

Rust uses `rustc -O` with one code generation unit. The Wasm module runs in Node with inputs already in its memory. The Rust driver copies owned string arguments and borrows byte slices. Download, instantiation and copying a result into JavaScript are outside the measurement. In a browser, measure those costs alongside actual application work and rendering.

### Example result

In a separate check of the OOXML ASCII case conversion function, a 65,536-unit XML string took 206 µs in native Rust and 203 µs in Wasm with compiler `355ddf6`. With `fb8dd4b` the same calls took 114 µs and 85 µs respectively. Node took 911 µs. These are medians over 11 rounds on Windows x64 with Rust 1.99.0 and Node 24.14.1 under shared machine load.

This function scans to the first uppercase letter and resumes in a second loop. The compiler can prove that the first character read after each loop test is in bounds. The bundled `foldAscii` workload uses a simpler single loop. Measure your own workload before extrapolating from either case.

## Compare conversion time

Install dependencies for the [examples](examples.md) before running the compiler benchmark.

```sh
node scripts/bench-compiler.mjs --compiler ../baseline --rounds 5
```

The driver builds release emitters before timing. Each conversion starts a fresh Node process, checks the project and writes Rust. The driver verifies that repeated conversions with each compiler produce identical output. It reports median milliseconds and saves the samples in `target/bench/compiler/timings.json`. Compiling the generated Rust is a separate build step.
