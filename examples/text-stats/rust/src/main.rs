// Rust host: reads the file and calls the module ts-to-rust generated from ts/text-stats.ts.
// Generated code: keep it as emitted, and allow the runtime helpers and TypeScript-named
// re-exports this host does not use.
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/text_stats.rs"]
mod text_stats;

use std::time::Instant;

fn main() {
    let path = std::env::args().nth(1).expect("usage: text-stats <file> [--bench]");
    let text = std::fs::read_to_string(path).expect("readable UTF-8 file");
    // TypeScript strings are UTF-16 code units.
    let units: Vec<u16> = text.encode_utf16().collect();
    let report = text_stats::analyze(units.clone(), 10.0);
    println!("{}", String::from_utf16_lossy(&report));

    if std::env::args().any(|arg| arg == "--bench") {
        // The sample repeated to about 4.4 MB; best of ten analyses.
        let big = vec![units; 3000].join(&[10][..]);
        let mut fastest = f64::INFINITY;
        let mut report = Vec::new();
        for _ in 0..10 {
            // The copy passed in is made before the clock starts: Node shares the string.
            let input = big.clone();
            let start = Instant::now();
            report = text_stats::analyze(input, 10.0);
            fastest = fastest.min(start.elapsed().as_secs_f64() * 1000.0);
        }
        println!("{}", String::from_utf16_lossy(&report));
        eprintln!("analyze {:.1} MB {fastest:>7.1} ms", big.len() as f64 / 1e6);
    }
}

// The embedding program chooses the allocator: mimalloc by default (the `mimalloc` feature),
// the system allocator with `--no-default-features`.
#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
