//! <a href="https://christophervr.github.io/ts-to-rust/">
//!   <picture>
//!     <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ChristopherVR/ts-to-rust/main/.github/coast-dark.png">
//!     <img src="https://raw.githubusercontent.com/ChristopherVR/ts-to-rust/main/.github/coast-light.png" width="100%" alt="ts-to-rust: TypeScript to native Rust">
//!   </picture>
//! </a>
//!
//! **Turn a TypeScript program into a Rust module you can call from your own crate.** The official
//! TypeScript checker reads your code, and what comes out is safe Rust that runs without Node.js.
//!
//! [Guide](https://christophervr.github.io/ts-to-rust/) ·
//! [Playground](https://christophervr.github.io/ts-to-rust/playground) ·
//! [Examples](https://github.com/ChristopherVR/ts-to-rust/tree/main/examples) ·
//! [Language support](https://christophervr.github.io/ts-to-rust/language/) ·
//! [Limitations](https://christophervr.github.io/ts-to-rust/limitations)
//!
//! <a href="https://christophervr.github.io/ts-to-rust/getting-started">
//!   <picture>
//!     <source media="(max-width: 760px)" srcset="https://raw.githubusercontent.com/ChristopherVR/ts-to-rust/main/.github/example-mobile.png">
//!     <img src="https://raw.githubusercontent.com/ChristopherVR/ts-to-rust/main/.github/example.png" width="100%" alt="The TypeScript fahrenheit function compiles to a public Rust function, with number mapped to f64.">
//!   </picture>
//! </a>
//!
//! # Convert your first file
//!
//! You need Rust 1.99 or newer, and for the conversion itself Node.js 22 or newer and TypeScript 5.9.
//!
//! ```sh
//! cargo install ts-to-rust
//! npm install --save-dev typescript@5.9.3
//! ts-to-rust --input example.ts --output src/temperature.rs
//! ```
//!
//! This TypeScript:
//!
//! ```ts
//! export function fahrenheit(celsius: number): number {
//!   return (celsius * 9) / 5 + 32;
//! }
//! ```
//!
//! becomes this Rust:
//!
//! ```
//! pub fn fahrenheit(celsius: f64) -> f64 {
//!     ((celsius * 9_f64) / 5_f64) + 32_f64
//! }
//! # assert_eq!(fahrenheit(20.0), 68.0);
//! ```
//!
//! # What to expect
//!
//! - **The same behaviour.** Signed zero, UTF-16 strings, property order and the order of async jobs
//!   are kept as Node.js has them.
//! - **No silent guesses.** Code that cannot be converted exactly is refused, with the file, line,
//!   column and reason.
//! - **No engine to ship.** The output needs only `std`, plus the crates its leading
//!   `// Cargo dependency:` lines name. (A package can be kept in JavaScript, in an embedded QuickJS,
//!   if you [ask for it](https://christophervr.github.io/ts-to-rust/modules/interop).)
//!
//! | TypeScript | Rust |
//! | --- | --- |
//! | `number` | `f64` |
//! | `string` | UTF-16 code units, `Vec<u16>` |
//! | `readonly number[]` parameter | `&[f64]` |
//! | `T \| undefined` | `Option<T>` |
//! | A function that can throw | `Result<T, Error>` |
//! | A class instance | A shared handle, `Arc<RwLock<…>>` |
//!
//! The project is young and supports a
//! [subset of TypeScript](https://christophervr.github.io/ts-to-rust/limitations#status-by-area).
//! Start with one function or module.
//!
//! # Using this library
//!
//! Most people want the `ts-to-rust` command above. This library is its second half, for build
//! scripts and tools.
//!
//! Conversion has two steps. The front end, which runs on Node.js because the TypeScript checker
//! does, lowers a program to a typed description in JSON: the intermediate representation (IR).
//! [`emit`] turns that IR into one Rust source file. It checks the IR and never runs it, and the same
//! IR always gives the same Rust.
//!
//! ```no_run
//! let ir = std::fs::read_to_string("module.ir.json")?;
//! let rust = ts_to_rust::emit(&ir)?;
//! std::fs::write("module.rs", rust)?;
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```
//!
//! The [library guide](https://christophervr.github.io/ts-to-rust/rust-api) explains how to get IR.
//! Its format belongs to one release: use IR only with the version of this crate that made it.
//!
//! # License
//!
//! The compiler is GPL-3.0-only. The Rust it generates is yours to license as you choose, under the
//! [output exception](https://christophervr.github.io/ts-to-rust/license).
#![doc(
    html_logo_url = "https://christophervr.github.io/ts-to-rust/crab.svg",
    html_favicon_url = "https://christophervr.github.io/ts-to-rust/crab.svg"
)]

mod comments;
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
    let mut module: ir::Module =
        serde::Deserialize::deserialize(&mut deserializer).map_err(CompileError::InvalidInput)?;
    module.comments = comments::take();
    deserializer.end().map_err(CompileError::InvalidInput)?;
    if module.version != IR_VERSION {
        return Err(CompileError::UnsupportedVersion(module.version));
    }
    emitter::Emitter::compile(&module)
}
