// Part of the ts-to-rust runtime that pipeline.rs uses; converting the program again replaces it.

use ::std::vec::Vec;

fn integer(index: f64) -> f64 {
    if index.is_nan() { 0.0 } else { index.trunc() }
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

/// `text.split(separator, limit)` with a string separator.
pub(super) fn split(text: &[u16], separator: &[u16], limit: Option<f64>) -> Vec<Vec<u16>> {
    let limit = match limit {
        Some(limit) if limit.is_finite() => limit.trunc().rem_euclid(4_294_967_296.0) as usize,
        Some(_) => 0,
        None => u32::MAX as usize,
    };
    let mut parts = Vec::new();
    if limit == 0 {
        return parts;
    }
    if separator.is_empty() {
        return text.iter().take(limit).map(|unit| vec![*unit]).collect();
    }
    let mut start = 0;
    let mut index = 0;
    while index + separator.len() <= text.len() {
        if text[index..].starts_with(separator) {
            parts.push(text[start..index].to_vec());
            if parts.len() == limit {
                return parts;
            }
            index += separator.len();
            start = index;
        } else {
            index += 1;
        }
    }
    parts.push(text[start..].to_vec());
    parts
}
