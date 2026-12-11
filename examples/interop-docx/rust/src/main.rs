// Rust host: the generated `summarize` is synchronous. It starts the async function and runs the
// event loop, which also runs the promise jobs and timers of jszip and xmldom inside QuickJS,
// until nothing is left.
// Generated code: keep it as emitted, and allow the runtime helpers and TypeScript-named
// re-exports this host does not use.
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/docx_summary.rs"]
mod docx_summary;

fn main() {
    let path: Vec<u16> = "chart.docx".encode_utf16().collect();
    match docx_summary::summarize(path) {
        Ok(summary) => println!("{}", String::from_utf16_lossy(&summary)),
        Err(error) => {
            eprintln!("summarize failed: {error}");
            std::process::exit(1);
        }
    }
}
