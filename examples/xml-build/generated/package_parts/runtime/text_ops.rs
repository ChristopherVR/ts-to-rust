// Part of the ts-to-rust runtime that package_parts.rs uses; converting the program again replaces it.

use ::std::vec::Vec;

fn integer(index: f64) -> f64 {
    if index.is_nan() { 0.0 } else { index.trunc() }
}

pub(super) fn at(text: &[u16], index: f64) -> Option<u16> {
    let index = integer(index);
    if index < 0.0 || index >= text.len() as f64 {
        return None;
    }
    text.get(index as usize).copied()
}

/// `text[index]`: the code unit at an integral index inside the string, as a string
/// (`undefined` otherwise, as the index names no property).
pub(super) fn index_at(text: &[u16], index: f64) -> Option<Vec<u16>> {
    if index >= 0.0 && index.fract() == 0.0 && index < text.len() as f64 {
        Some(::std::vec![text[index as usize]])
    } else {
        None
    }
}

fn clamped(text: &[u16], position: f64) -> usize {
    (integer(position) as usize).min(text.len())
}

fn find_units(remaining: &[u16], needle: &[u16]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    if needle.len() > remaining.len() {
        return None;
    }
    if let [unit] = needle {
        return remaining.iter().position(|value| value == unit);
    }
    // Common short separators and tags need no prefix allocation. Bound
    // the amount of work per position even on repeated prefixes.
    if needle.len() <= 16 {
        return remaining
            .windows(needle.len())
            .position(|part| part[0] == needle[0] && part == needle);
    }
    // A prefix table lets mismatches reuse matching units instead of rescanning the haystack.
    let mut prefix = ::std::vec![0_usize; needle.len()];
    let mut matched = 0;
    for (index, unit) in needle.iter().enumerate().skip(1) {
        while matched > 0 && needle[matched] != *unit {
            matched = prefix[matched - 1];
        }
        if needle[matched] == *unit {
            matched += 1;
        }
        prefix[index] = matched;
    }
    matched = 0;
    for (index, unit) in remaining.iter().enumerate() {
        while matched > 0 && needle[matched] != *unit {
            matched = prefix[matched - 1];
        }
        if needle[matched] == *unit {
            matched += 1;
            if matched == needle.len() {
                return Some(index + 1 - matched);
            }
        }
    }
    None
}

pub(super) fn index_of(text: &[u16], needle: &[u16], position: f64) -> f64 {
    let start = clamped(text, position);
    find_units(&text[start..], needle).map_or(-1.0, |index| (start + index) as f64)
}

pub(super) fn rejoin(mut text: &[u16], separator: &[u16], replacement: &[u16]) -> Vec<u16> {
    if separator == replacement {
        return text.to_vec();
    }
    let mut output = Vec::with_capacity(text.len());
    if separator.is_empty() {
        if let Some((first, rest)) = text.split_first() {
            output.push(*first);
            for unit in rest {
                output.extend_from_slice(replacement);
                output.push(*unit);
            }
        }
        return output;
    }
    if let [unit] = separator {
        let mut parts = text.split(|item| item == unit);
        if let Some(first) = parts.next() {
            output.extend_from_slice(first);
        }
        for part in parts {
            output.extend_from_slice(replacement);
            output.extend_from_slice(part);
        }
        return output;
    }
    // Each match consumes its full separator. Do not search overlapping matches or create an
    // intermediate array. Empty pieces are retained by writing one replacement per match.
    while let Some(index) = find_units(text, separator) {
        output.extend_from_slice(&text[..index]);
        output.extend_from_slice(replacement);
        text = &text[index + separator.len()..];
    }
    output.extend_from_slice(text);
    output
}

pub(super) fn char_code_at(text: &[u16], index: f64) -> f64 {
    at(text, index).map_or(::core::primitive::f64::NAN, ::core::primitive::f64::from)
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

pub(super) fn substring(text: &[u16], start: f64, end: f64) -> Vec<u16> {
    let a = clamped(text, start.max(0.0));
    let b = clamped(text, end.max(0.0));
    text[a.min(b)..a.max(b)].to_vec()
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
