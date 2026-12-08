use std::io::{self, Read, Write};
use std::process::ExitCode;
use ts_to_rust_emit::{MAX_INPUT_BYTES, compile};

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut message = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_INPUT_BYTES as u64 + 1)
        .read_to_end(&mut message)?;
    let output = compile(&message)?;
    io::stdout().lock().write_all(output.as_bytes())?;
    Ok(())
}

fn main() -> ExitCode {
    if let Err(error) = run() {
        eprintln!("ts-to-rust-emit: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
