mod dom_tests;
mod effects;
mod emitter;
mod ir;
mod types;

use std::{error::Error, fmt};

pub const IR_VERSION: u32 = 1;
pub const MAX_INPUT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug)]
pub enum CompileError {
    InputTooLarge,
    InvalidInput(serde_json::Error),
    UnsupportedVersion(u32),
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

/// Validates a versioned scalar module and emits native Rust source without evaluating it.
///
/// # Errors
///
/// Returns an error on oversized, malformed, unsupported or semantically invalid IR.
pub fn compile(input: &[u8]) -> Result<String, CompileError> {
    if input.len() > MAX_INPUT_BYTES {
        return Err(CompileError::InputTooLarge);
    }
    let module: ir::Module = serde_json::from_slice(input).map_err(CompileError::InvalidInput)?;
    if module.version != IR_VERSION {
        return Err(CompileError::UnsupportedVersion(module.version));
    }
    emitter::Emitter::compile(&module)
}
