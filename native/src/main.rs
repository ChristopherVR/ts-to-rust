use std::io::{self, Read, Write};
use std::process::ExitCode;
use ts_to_rust::{MAX_INPUT_BYTES, compile_nested};

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut message = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_INPUT_BYTES as u64 + 1)
        .read_to_end(&mut message)?;
    let output = compile_nested(&message)?;
    io::stdout().lock().write_all(output.as_bytes())?;
    Ok(())
}

fn main() -> ExitCode {
    // Expressions nest as deeply as the source does (long `+` chains, callbacks inside
    // callbacks), and the emitter recurses over them: give it a generous stack.
    let outcome = std::thread::Builder::new()
        .stack_size(ts_to_rust::EMITTER_STACK_BYTES)
        .spawn(|| run().map_err(|error| error.to_string()))
        .expect("spawning the emitter thread")
        .join()
        .unwrap_or_else(|panic| std::panic::resume_unwind(panic));
    if let Err(error) = outcome {
        eprintln!("ts-to-rust-emit: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
