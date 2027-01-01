// Part of the ts-to-rust runtime that mandelbrot.rs uses; converting the program again replaces it.

use ::std::vec::Vec;

/// `text[index]`: the code unit at an integral index inside the string, as a string
/// (`undefined` otherwise, as the index names no property).
pub(super) fn index_at(text: &[u16], index: f64) -> Option<Vec<u16>> {
    if index >= 0.0 && index.fract() == 0.0 && index < text.len() as f64 {
        Some(::std::vec![text[index as usize]])
    } else {
        None
    }
}

/// ECMAScript WhiteSpace and LineTerminator, as `trim` and `parseInt` skip them.
fn is_space(unit: u16) -> bool {
    matches!(
        unit,
        0x09..=0x0D
            | 0x20
            | 0xA0
            | 0x1680
            | 0x2000..=0x200A
            | 0x2028
            | 0x2029
            | 0x202F
            | 0x205F
            | 0x3000
            | 0xFEFF
    )
}

pub(super) fn trim(text: &[u16], start: bool, end: bool) -> Vec<u16> {
    trimmed(text, start, end).to_vec()
}

/// The part of `text` that `trim` / `trimStart` / `trimEnd` keeps, borrowed.
pub(super) fn trimmed(text: &[u16], start: bool, end: bool) -> &[u16] {
    let mut from = 0;
    let mut to = text.len();
    if start {
        while from < to && is_space(text[from]) {
            from += 1;
        }
    }
    if end {
        while to > from && is_space(text[to - 1]) {
            to -= 1;
        }
    }
    &text[from..to]
}
