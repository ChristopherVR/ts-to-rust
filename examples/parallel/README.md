# parallel

The payoff of `Send + Sync` output: a Mandelbrot renderer written in plain TypeScript, compiled to
Rust, then called from every core at once by a 60-line Rust host using `std::thread::scope`. No
locks, wrappers or copies of the module are needed: the generated functions are ordinary Rust
functions over `f64` and a borrowed `&View`.

| File | What it is |
|---|---|
| [`ts/mandelbrot.ts`](ts/mandelbrot.ts) | The program (compiled) |
| [`ts/main.ts`](ts/main.ts) | Node driver (single-threaded) |
| [`generated/mandelbrot.rs`](generated/mandelbrot.rs) | What ts-to-rust generated (committed) |
| [`rust/src/main.rs`](rust/src/main.rs) | Rust host crate (1 thread, then all cores) |

## TypeScript

```ts
export function escapeTime(cx: number, cy: number, maxIterations: number): number {
  let x = 0;
  let y = 0;
  let iteration = 0;
  while (iteration < maxIterations && x * x + y * y <= 4) {
    const nextX = x * x - y * y + cx;
    y = 2 * x * y + cy;
    x = nextX;
    iteration++;
  }
  return iteration;
}

/** Escape times of one row, scaled to 0..255 (255 = inside the set). */
export function renderRow(view: View, row: number): Uint8Array { /* ... */ }
```

## Rust

The generated code is what you would write by hand:

```rust
pub fn escape_time(cx: f64, cy: f64, max_iterations: f64) -> f64 {
    let mut x: f64 = 0_f64;
    let mut y: f64 = 0_f64;
    let mut iteration: f64 = 0_f64;
    while (iteration < max_iterations) && (((x * x) + (y * y)) <= 4_f64) {
        let next_x: f64 = ((x * x) - (y * y)) + cx;
        y = ((2_f64 * x) * y) + cy;
        x = next_x;
        iteration += 1_f64;
    }
    iteration
}

pub fn render_row(view: &View, row: f64) -> Vec<u8>;
```

The host hands rows out to worker threads:

```rust
let workers: Vec<_> = (0..threads)
    .map(|_| {
        scope.spawn(|| {
            // Each worker takes the next unrendered row until none are left.
            let mut done = Vec::new();
            loop {
                let row = next.fetch_add(1, Ordering::Relaxed);
                if row >= height {
                    return done;
                }
                done.push((row, mandelbrot::render_row(view, row as f64)));
            }
        })
    })
    .collect();
```

## Output

`node examples/run.mjs parallel` prints a text preview (from the compiled `asciiArt`) and an
FNV-1a hash of the full image; Node, Rust on one thread and Rust on all cores must agree:

```text
                                                    ..:.+.
                                                  ...:::..
                                                 ..+-@@@:-.
                                               ...:@@@@@@+...
                                         ...:..=:.::+@@@::..........
                                        ...-@#:+@@@@@@@@@@@@@::.+-:.
                                       ....:@@@@@@@@@@@@@@@@@@@@@@-.
                        ..          ....=@@@@@@@@@@@@@@@@@@@@@@@@=:..
                        .:.....:.......@@@@@@@@@@@@@@@@@@@@@@@@@@@=@-.
                        ...:*::@@:=....*@@@@@@@@@@@@@@@@@@@@@@@@@@@+.
                      ....:-@@@@@@@@=::@@@@@@@@@@@@@@@@@@@@@@@@@@@@@.
                   ......=%@@@@@@@@@@@=@@@@@@@@@@@@@@@@@@@@@@@@@@@@.
           ..........::@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@*..
           ...
320x180, 300 iterations: fnv1a=e9bcd1f6
```

## Benchmark

`node examples/run.mjs parallel --bench` renders 1920x1080 at 2,000 iterations, best of three runs
(release build, Rust 1.99.0, Node 24.14.1, AMD Ryzen 7 9800X3D, 8 cores / 16 threads, Windows 11):

| | Time | vs Node |
|---|---|---|
| Node, 1 thread | 2.6-3.2 s | 1x |
| Rust (generated), 1 thread | 2.4-3.6 s | about 1x |
| Rust (generated), 16 threads | 0.24-0.48 s | **about 6-11x faster** |

The ranges are across five runs on a machine that was busy with other work, which mostly affects
the 16-thread figure (10.4x over one thread on the quietest run, 5-8x on the others). Single-threaded,
floating-point code like this runs at the same speed as V8; the gain comes from using every core,
which a Node program could only do with worker threads and message passing. Integer-heavy loops are
a different story today: see [checksums](../checksums).
