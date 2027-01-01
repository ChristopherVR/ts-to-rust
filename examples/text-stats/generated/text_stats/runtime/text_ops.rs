// Part of the ts-to-rust runtime that text_stats.rs uses; converting the program again replaces it.

use ::std::vec::Vec;

fn integer(index: f64) -> f64 {
    if index.is_nan() { 0.0 } else { index.trunc() }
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

/// `toUpperCase` / `toLowerCase`: full Unicode mappings (including final sigma, which
/// Rust's `to_lowercase` applies), with lone surrogates left as they are.
pub(super) fn change_case(text: &[u16], upper: bool) -> Vec<u16> {
    if text.iter().all(|unit| *unit < 0x80) {
        return text
            .iter()
            .map(|&unit| {
                let byte = unit as u8;
                u16::from(if upper {
                    byte.to_ascii_uppercase()
                } else {
                    byte.to_ascii_lowercase()
                })
            })
            .collect();
    }
    let mut output = Vec::with_capacity(text.len());
    let mut run = ::std::string::String::new();
    let flush = |run: &mut ::std::string::String, output: &mut Vec<u16>| {
        let mapped = if upper {
            run.to_uppercase()
        } else {
            run.to_lowercase()
        };
        output.extend(mapped.encode_utf16());
        run.clear();
    };
    for decoded in ::core::char::decode_utf16(text.iter().copied()) {
        match decoded {
            Ok(c) => run.push(c),
            Err(error) => {
                flush(&mut run, &mut output);
                output.push(error.unpaired_surrogate());
            }
        }
    }
    flush(&mut run, &mut output);
    output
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

// Split at a single unit, omitting an optional prefix only when a delimiter
// follows. The last piece keeps a trailing prefix and may itself be empty.
pub(super) fn split_prefixed(
    text: &[u16],
    prefix: u16,
    delimiter: u16,
) -> impl Iterator<Item = &[u16]> {
    let mut remaining = text.len();
    text.split(move |&unit| unit == delimiter).map(move |part| {
        if part.len() == remaining {
            return part;
        }
        remaining -= part.len() + 1;
        part.strip_suffix(&[prefix]).unwrap_or(part)
    })
}
