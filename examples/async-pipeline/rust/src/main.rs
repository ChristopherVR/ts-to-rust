// Rust host: the generated `run_pipeline` is synchronous. It starts the async function and runs
// the embedded event loop (microtasks, then timers on a virtual clock) until nothing is left.
// Generated code: keep it as emitted, and allow the runtime helpers and TypeScript-named
// re-exports this host does not use.
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/pipeline.rs"]
mod pipeline;

fn main() {
    match pipeline::run_pipeline() {
        Ok(report) => println!("{}", String::from_utf16_lossy(&report)),
        Err(error) => eprintln!("pipeline failed: {error}"),
    }
}

// The embedding program chooses the allocator: mimalloc by default (the `mimalloc` feature),
// the system allocator with `--no-default-features`.
#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
