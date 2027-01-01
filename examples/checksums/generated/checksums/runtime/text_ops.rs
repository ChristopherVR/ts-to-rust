// Part of the ts-to-rust runtime that checksums.rs uses; converting the program again replaces it.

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

/// `Number.prototype.toString(radix)` for radix 2..=36 other than 10, following V8's
/// DoubleToRadixCString: fractional digits only up to the double's own precision, rounded
/// to even.
pub(super) fn radix_text(value: f64, radix: f64) -> Vec<u16> {
    let radix = integer(radix);
    if !(2.0..=36.0).contains(&radix) {
        super::__tsr_uncaught::fail(format_args!(
            "RangeError: toString() radix argument must be between 2 and 36"
        ));
    }
    let radix = radix as u32;
    if value.is_nan() {
        return "NaN".encode_utf16().collect();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }
            .encode_utf16()
            .collect();
    }
    let digit = |d: u32| ::core::char::from_digit(d, radix).expect("digit below radix") as u8;
    let negative = value < 0.0;
    let value = value.abs();
    let mut integer_part = value.floor();
    let mut fraction = value - integer_part;
    let next_up = f64::from_bits(value.to_bits() + 1);
    let mut delta = (0.5 * (next_up - value)).max(f64::from_bits(1));
    let mut fraction_digits: Vec<u8> = Vec::new();
    if fraction >= delta {
        loop {
            fraction *= f64::from(radix);
            delta *= f64::from(radix);
            let d = fraction as u32;
            fraction_digits.push(digit(d));
            fraction -= f64::from(d);
            if (fraction > 0.5 || (fraction == 0.5 && (d & 1) == 1)) && fraction + delta > 1.0 {
                // Round up, carrying through written digits.
                loop {
                    match fraction_digits.pop() {
                        None => {
                            integer_part += 1.0;
                            break;
                        }
                        Some(c) => {
                            let d = (c as char).to_digit(radix).expect("written digit");
                            if d + 1 < radix {
                                fraction_digits.push(digit(d + 1));
                                break;
                            }
                        }
                    }
                }
                break;
            }
            if fraction < delta {
                break;
            }
        }
    }
    let mut integer_digits: Vec<u8> = Vec::new();
    // Digits below the double's precision are zeros.
    while (integer_part / f64::from(radix)) >= 9_007_199_254_740_992.0 {
        integer_part /= f64::from(radix);
        integer_digits.push(b'0');
    }
    loop {
        let remainder = integer_part % f64::from(radix);
        integer_digits.push(digit(remainder as u32));
        integer_part = (integer_part - remainder) / f64::from(radix);
        if integer_part <= 0.0 {
            break;
        }
    }
    let mut text = Vec::new();
    if negative {
        text.push(u16::from(b'-'));
    }
    text.extend(integer_digits.iter().rev().map(|&b| u16::from(b)));
    if !fraction_digits.is_empty() {
        text.push(u16::from(b'.'));
        text.extend(fraction_digits.iter().map(|&b| u16::from(b)));
    }
    text
}
