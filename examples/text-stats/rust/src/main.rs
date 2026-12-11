// Rust host: reads the file and calls the module ts-to-rust generated from ts/text-stats.ts.
// Generated code: keep it as emitted, and allow the runtime helpers and TypeScript-named
// re-exports this host does not use.
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/text_stats.rs"]
mod text_stats;

fn main() {
    let path = std::env::args().nth(1).expect("usage: text-stats <file>");
    let text = std::fs::read_to_string(path).expect("readable UTF-8 file");
    // TypeScript strings are UTF-16 code units.
    let report = text_stats::analyze(text.encode_utf16().collect(), 10.0);
    println!("{}", String::from_utf16_lossy(&report));
}
