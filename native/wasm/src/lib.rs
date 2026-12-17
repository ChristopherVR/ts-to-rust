//! The ts-to-rust emitter as a WebAssembly module (wasm32-unknown-unknown, no imports), for the
//! playground on the documentation site.
//!
//! The protocol, for the JavaScript that loads it (scripts/playground/emitter.mjs):
//!
//! 1. `tsr_alloc(len)` reserves `len` bytes and returns their address; the caller writes the IR
//!    (UTF-8 JSON) there.
//! 2. `tsr_emit(ptr, len)` takes those bytes back, emits, and returns 0 when the output is Rust
//!    source, 1 when it is the error message ([`ts_to_rust::CompileError`]'s text).
//! 3. `tsr_output_ptr()` and `tsr_output_len()` locate the output (UTF-8), valid until the next
//!    call.
//!
//! A panic (a bug in the emitter) aborts the call with a trap; its message is the output then,
//! and the caller discards the instance.

use std::sync::Mutex;

/// The last call's output: Rust source, an error message or a panic message.
static OUTPUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

fn set_output(bytes: Vec<u8>) {
    match OUTPUT.lock() {
        Ok(mut output) => *output = bytes,
        Err(poisoned) => *poisoned.into_inner() = bytes,
    }
}

/// Reserves `len` bytes for the caller to write the IR into.
#[unsafe(no_mangle)]
pub extern "C" fn tsr_alloc(len: usize) -> *mut u8 {
    let mut buffer = std::mem::ManuallyDrop::new(Vec::<u8>::with_capacity(len));
    buffer.as_mut_ptr()
}

/// Emits the Rust source of the IR at `ptr` (`len` bytes, from [`tsr_alloc`], which this frees).
///
/// # Safety
///
/// `ptr` must come from `tsr_alloc(len)`, with all `len` bytes written, and not be used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tsr_emit(ptr: *mut u8, len: usize) -> u32 {
    std::panic::set_hook(Box::new(|info| {
        set_output(format!("the emitter panicked: {info}").into_bytes());
    }));
    // SAFETY: the caller passes a buffer of `len` initialized bytes and capacity `len` from
    // `tsr_alloc`, and gives up its ownership.
    let input = unsafe { Vec::from_raw_parts(ptr, len, len) };
    let (status, output) = match ts_to_rust::compile(&input) {
        Ok(rust) => (0, rust),
        Err(error) => (1, error.to_string()),
    };
    drop(input);
    set_output(output.into_bytes());
    status
}

/// The address of the last call's output.
#[unsafe(no_mangle)]
pub extern "C" fn tsr_output_ptr() -> *const u8 {
    match OUTPUT.lock() {
        Ok(output) => output.as_ptr(),
        Err(poisoned) => poisoned.into_inner().as_ptr(),
    }
}

/// The length in bytes of the last call's output.
#[unsafe(no_mangle)]
pub extern "C" fn tsr_output_len() -> usize {
    match OUTPUT.lock() {
        Ok(output) => output.len(),
        Err(poisoned) => poisoned.into_inner().len(),
    }
}
