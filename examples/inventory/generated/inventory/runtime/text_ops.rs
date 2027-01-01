// Part of the ts-to-rust runtime that inventory.rs uses; converting the program again replaces it.

use ::std::vec::Vec;

fn integer(index: f64) -> f64 {
    if index.is_nan() { 0.0 } else { index.trunc() }
}

fn relative(length: usize, position: f64) -> usize {
    let position = integer(position);
    if position < 0.0 {
        length.saturating_sub((-position) as usize)
    } else {
        (position as usize).min(length)
    }
}

fn window<T>(input: &[T], start: f64, end: f64) -> &[T] {
    let start = relative(input.len(), start);
    let end = relative(input.len(), end).max(start);
    &input[start..end]
}

pub(super) fn slice(text: &[u16], start: f64, end: f64) -> Vec<u16> {
    window(text, start, end).to_vec()
}

/// `padStart` / `padEnd`: the fill repeats and is cut to the missing length.
pub(super) fn pad(text: &[u16], length: f64, fill: &[u16], start: bool) -> Vec<u16> {
    let length = integer(length);
    if length <= text.len() as f64 || fill.is_empty() {
        return text.to_vec();
    }
    // V8's maximum string length; JavaScript throws beyond it.
    if length > 536_870_888.0 {
        super::__tsr_uncaught::fail(format_args!("RangeError: Invalid string length"));
    }
    let missing = length as usize - text.len();
    let padding: Vec<u16> = fill.iter().copied().cycle().take(missing).collect();
    if start {
        [padding.as_slice(), text].concat()
    } else {
        [text, padding.as_slice()].concat()
    }
}
