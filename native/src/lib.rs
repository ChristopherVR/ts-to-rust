//! The native back end of [ts-to-rust](https://christophervr.github.io/ts-to-rust/), a compiler
//! from a typed subset of TypeScript to safe Rust.
//!
//! Conversion has two halves. The front end (JavaScript, run by Node.js with the TypeScript
//! checker) reads a TypeScript program and lowers it to a versioned JSON intermediate
//! representation (IR). This crate turns that IR into one self-contained Rust source file. The
//! `ts-to-rust` binary of this crate runs both halves; this library exposes the second, for
//! build scripts and tools that already have IR (for example from `ts-to-rust` itself, saved
//! with a custom `--emitter`).
//!
//! ```no_run
//! let ir = std::fs::read_to_string("module.ir.json")?;
//! let rust = ts_to_rust::emit(&ir)?;
//! std::fs::write("module.rs", rust)?;
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```
//!
//! The emitter validates the IR and never evaluates it. The generated source needs no crates
//! beyond `std`, except the ones its leading `// Cargo dependency:` lines name (host APIs and
//! JavaScript interop).

mod effects;
mod emitter;
mod ir;
mod types;

use std::{error::Error, fmt};

/// The IR version this emitter accepts; IR of any other version is rejected.
pub const IR_VERSION: u32 = 1;
/// The largest IR document, in bytes, the emitter accepts.
pub const MAX_INPUT_BYTES: usize = 16 * 1024 * 1024;
/// The stack [`emit`] gives the emitter: expressions nest as deeply as the source does.
pub const EMITTER_STACK_BYTES: usize = 1024 * 1024 * 1024;
/// How deeply the IR's JSON arrays and objects may nest for [`compile_nested`] and [`emit`].
/// Deeper than `serde_json`'s default limit of 128: a choice among many cases (a union of a few
/// hundred `Intl` locales) is a chain of conditionals, one level deeper for each case, and a
/// long `+` chain or `else if` ladder in the source nests one or two levels for each link. An
/// [`EMITTER_STACK_BYTES`] stack holds this, also in a debug build.
pub const MAX_IR_DEPTH: usize = 4096;

/// Why IR could not be turned into Rust.
#[derive(Debug)]
#[non_exhaustive]
pub enum CompileError {
    /// The IR is larger than [`MAX_INPUT_BYTES`].
    InputTooLarge,
    /// The IR is not well-formed JSON of the expected shape.
    InvalidInput(serde_json::Error),
    /// The IR declares a version other than [`IR_VERSION`].
    UnsupportedVersion(u32),
    /// The IR is well-formed but describes a program the emitter rejects.
    InvalidIr(String),
}

impl fmt::Display for CompileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InputTooLarge => write!(f, "input exceeds {MAX_INPUT_BYTES} bytes"),
            Self::InvalidInput(error) => write!(f, "invalid compiler IR: {error}"),
            Self::UnsupportedVersion(version) => write!(
                f,
                "unsupported compiler IR version {version}; expected {IR_VERSION}"
            ),
            Self::InvalidIr(error) => write!(f, "invalid compiler IR: {error}"),
        }
    }
}

impl Error for CompileError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::InvalidInput(error) => Some(error),
            _ => None,
        }
    }
}

/// Emits the Rust source of one IR module (JSON text, as the front end writes it).
///
/// The work runs on a dedicated thread with an [`EMITTER_STACK_BYTES`] stack, because the
/// emitter recurses as deeply as the source program's expressions nest; use [`compile`] to run
/// on the calling thread instead.
///
/// # Errors
///
/// Returns an error on oversized, malformed, unsupported or semantically invalid IR.
///
/// # Panics
///
/// Re-raises a panic of the emitter (a bug in this crate).
pub fn emit(ir_json: &str) -> Result<String, CompileError> {
    std::thread::scope(|scope| {
        match std::thread::Builder::new()
            .name("ts-to-rust-emitter".into())
            .stack_size(EMITTER_STACK_BYTES)
            .spawn_scoped(scope, || compile_nested(ir_json.as_bytes()))
        {
            Ok(thread) => thread
                .join()
                .unwrap_or_else(|panic| std::panic::resume_unwind(panic)),
            // No thread to be had: the calling thread's stack is the remaining option.
            Err(_) => compile(ir_json.as_bytes()),
        }
    })
}

/// The deepest nesting of arrays and objects in JSON text (outside strings).
fn json_depth(input: &[u8]) -> usize {
    let (mut depth, mut deepest, mut string, mut escaped) = (0usize, 0usize, false, false);
    for &byte in input {
        if string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                string = false;
            }
            continue;
        }
        match byte {
            b'"' => string = true,
            b'[' | b'{' => {
                depth += 1;
                deepest = deepest.max(depth);
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    deepest
}

/// Validates a versioned IR module and emits native Rust source without evaluating it, on the
/// calling thread (see [`emit`] for the stack it may need). The IR may nest 128 levels, as
/// `serde_json` allows by default; [`compile_nested`] takes deeper IR on a larger stack.
///
/// # Errors
///
/// Returns an error on oversized, malformed, unsupported or semantically invalid IR.
pub fn compile(input: &[u8]) -> Result<String, CompileError> {
    compile_at_depth(input, false)
}

/// As [`compile`], for IR nested up to [`MAX_IR_DEPTH`] levels, on a thread with an
/// [`EMITTER_STACK_BYTES`] stack ([`emit`] makes one).
///
/// # Errors
///
/// Returns an error on oversized, malformed, unsupported or semantically invalid IR.
pub fn compile_nested(input: &[u8]) -> Result<String, CompileError> {
    compile_at_depth(input, true)
}

fn compile_at_depth(input: &[u8], nested: bool) -> Result<String, CompileError> {
    if input.len() > MAX_INPUT_BYTES {
        return Err(CompileError::InputTooLarge);
    }
    let mut deserializer = serde_json::Deserializer::from_slice(input);
    if nested {
        let depth = json_depth(input);
        if depth > MAX_IR_DEPTH {
            return Err(CompileError::InvalidIr(format!(
                "the IR nests {depth} levels deep, more than {MAX_IR_DEPTH}"
            )));
        }
        // The depth is bounded above instead.
        deserializer.disable_recursion_limit();
    }
    let module: ir::Module =
        serde::Deserialize::deserialize(&mut deserializer).map_err(CompileError::InvalidInput)?;
    deserializer.end().map_err(CompileError::InvalidInput)?;
    if module.version != IR_VERSION {
        return Err(CompileError::UnsupportedVersion(module.version));
    }
    emitter::Emitter::compile(&module)
}
