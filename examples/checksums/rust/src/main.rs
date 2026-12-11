// Rust host: the same program as ts/main.ts, calling the module generated from ts/checksums.ts.
// Generated code: keep it as emitted, and allow the runtime helpers and TypeScript-named
// re-exports this host does not use.
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/checksums.rs"]
mod checksums;

use std::time::Instant;

const SAMPLES: [&str; 6] = [
    "",
    "a",
    "abc",
    "Wikipedia",
    "The quick brown fox jumps over the lazy dog",
    "naïve café ☕",
];

fn pattern(length: usize) -> Vec<u8> {
    (0..length)
        .map(|i| ((i as u32).wrapping_mul(0x9e37_79b1) >> 24) as u8)
        .collect()
}

fn hex32(value: f64) -> String {
    String::from_utf16_lossy(&checksums::hex32(value))
}

fn line(label: &str, bytes: &[u8]) -> String {
    let encoded = String::from_utf16_lossy(&checksums::base64(bytes));
    let shown = if encoded.len() > 24 {
        format!("{}... ({} chars)", &encoded[..24], encoded.len())
    } else {
        encoded
    };
    format!(
        "{label:<46} crc32={} adler32={} base64={shown}",
        hex32(checksums::crc32(bytes)),
        hex32(checksums::adler32(bytes)),
    )
}

fn best<T>(mut run: impl FnMut() -> T) -> (T, f64) {
    let mut fastest = f64::INFINITY;
    let mut result = None;
    for _ in 0..5 {
        let start = Instant::now();
        result = Some(run());
        fastest = fastest.min(start.elapsed().as_secs_f64() * 1000.0);
    }
    (result.unwrap(), fastest)
}

fn main() {
    for sample in SAMPLES {
        println!("{}", line(&format!("{sample:?}"), sample.as_bytes()));
    }
    println!("{}", line("1 MiB pattern", &pattern(1 << 20)));

    if std::env::args().any(|arg| arg == "--bench") {
        let big = pattern(64 << 20);
        let (crc, crc_ms) = best(|| checksums::crc32(&big));
        let (adler, adler_ms) = best(|| checksums::adler32(&big));
        let (length, base64_ms) = best(|| checksums::base64(&big[..16 << 20]).len());
        println!(
            "64 MiB: crc32={} adler32={}; base64 of 16 MiB: {length} chars",
            hex32(crc),
            hex32(adler)
        );
        let mbps = |mib: f64, ms: f64| format!("{ms:>7.1} ms  {:>5.0} MiB/s", mib / ms * 1000.0);
        eprintln!("crc32   64 MiB {}", mbps(64.0, crc_ms));
        eprintln!("adler32 64 MiB {}", mbps(64.0, adler_ms));
        eprintln!("base64  16 MiB {}", mbps(16.0, base64_ms));
    }
}

// The embedding program chooses the allocator: mimalloc by default (the `mimalloc` feature),
// the system allocator with `--no-default-features`.
#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
