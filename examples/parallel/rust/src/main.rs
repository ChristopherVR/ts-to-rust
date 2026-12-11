// Rust host: renders the rows with the function generated from ts/mandelbrot.ts, first on one
// thread, then on every core. Generated code is Send + Sync, so the threads share the `View`
// and call `render_row` concurrently with no wrapper and no copying of the module.
// Generated code: keep it as emitted, and allow the runtime helpers and TypeScript-named
// re-exports this host does not use.
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/mandelbrot.rs"]
mod mandelbrot;

use mandelbrot::View;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::Instant;

fn render(view: &View, threads: usize) -> Vec<Vec<u8>> {
    let height = view.height as usize;
    let next = AtomicUsize::new(0);
    let mut rows = vec![Vec::new(); height];
    let rendered: Vec<Vec<(usize, Vec<u8>)>> = thread::scope(|scope| {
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
        workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect()
    });
    for (row, pixels) in rendered.into_iter().flatten() {
        rows[row] = pixels;
    }
    rows
}

fn fnv1a(rows: &[Vec<u8>]) -> u32 {
    rows.iter().flatten().fold(0x811c_9dc5, |hash, &value| {
        (hash ^ u32::from(value)).wrapping_mul(0x0100_0193)
    })
}

fn main() {
    let bench = std::env::args().any(|arg| arg == "--bench");
    let preview = View {
        center_x: -0.75,
        center_y: 0.0,
        span: 3.0,
        width: 76.0,
        height: 26.0,
        max_iterations: 60.0,
    };
    let image = if bench {
        View {
            center_x: -0.6,
            center_y: 0.0,
            span: 3.2,
            width: 1920.0,
            height: 1080.0,
            max_iterations: 2000.0,
        }
    } else {
        View {
            center_x: -0.6,
            center_y: 0.0,
            span: 3.2,
            width: 320.0,
            height: 180.0,
            max_iterations: 300.0,
        }
    };

    println!(
        "{}",
        String::from_utf16_lossy(&mandelbrot::ascii_art(&preview))
    );

    let cores = thread::available_parallelism().map_or(1, |n| n.get());
    // Best of three runs when benchmarking.
    let timed = |threads: usize| {
        let mut best = f64::INFINITY;
        let mut rows = Vec::new();
        for _ in 0..if bench { 3 } else { 1 } {
            let start = Instant::now();
            rows = render(&image, threads);
            best = best.min(start.elapsed().as_secs_f64() * 1000.0);
        }
        (rows, best)
    };
    let (single, single_ms) = timed(1);
    let (multi, multi_ms) = timed(cores);
    assert_eq!(
        single, multi,
        "rendering on {cores} threads changed the image"
    );

    println!(
        "{}x{}, {} iterations: fnv1a={:08x}",
        image.width,
        image.height,
        image.max_iterations,
        fnv1a(&multi)
    );
    eprintln!("rust, 1 thread: {single_ms:.0} ms");
    eprintln!(
        "rust, {cores} threads: {multi_ms:.0} ms ({:.1}x over 1 thread)",
        single_ms / multi_ms
    );
}

// The embedding program chooses the allocator: mimalloc by default (the `mimalloc` feature),
// the system allocator with `--no-default-features`.
#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
