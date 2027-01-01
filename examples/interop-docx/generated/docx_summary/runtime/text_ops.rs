// Part of the ts-to-rust runtime that docx_summary.rs uses; converting the program again replaces it.

use ::std::vec::Vec;

/// A string's iteration: its code points, a surrogate pair as one element and a lone
/// surrogate as another.
pub(super) fn code_points(text: &[u16]) -> Vec<Vec<u16>> {
    let mut points = Vec::new();
    let mut index = 0;
    while index < text.len() {
        let pair = (0xD800..0xDC00).contains(&text[index])
            && text
                .get(index + 1)
                .is_some_and(|next| (0xDC00..0xE000).contains(next));
        let end = index + if pair { 2 } else { 1 };
        points.push(text[index..end].to_vec());
        index = end;
    }
    points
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

/// `parseInt(text, radix)`.
pub(super) fn parse_int(text: &[u16], radix: f64) -> f64 {
    let mut i = 0;
    while i < text.len() && is_space(text[i]) {
        i += 1;
    }
    let mut sign = 1.0;
    if i < text.len() && (text[i] == u16::from(b'-') || text[i] == u16::from(b'+')) {
        if text[i] == u16::from(b'-') {
            sign = -1.0;
        }
        i += 1;
    }
    let radix = if radix.is_finite() {
        radix.trunc().rem_euclid(4_294_967_296.0) as u32 as i32
    } else {
        0
    };
    let mut radix = radix as u32;
    let mut strip_prefix = true;
    if radix != 0 {
        if !(2..=36).contains(&radix) {
            return f64::NAN;
        }
        if radix != 16 {
            strip_prefix = false;
        }
    } else {
        radix = 10;
    }
    if strip_prefix
        && i + 1 < text.len()
        && text[i] == u16::from(b'0')
        && (text[i + 1] == u16::from(b'x') || text[i + 1] == u16::from(b'X'))
    {
        i += 2;
        radix = 16;
    }
    let digits: Vec<u32> = text[i..]
        .iter()
        .map_while(|&unit| ::core::char::from_u32(u32::from(unit))?.to_digit(radix))
        .collect();
    if digits.is_empty() {
        return f64::NAN;
    }
    let value = if radix == 10 {
        // Decimal digits convert with correct rounding, as engines do.
        let text: ::std::string::String = digits
            .iter()
            .map(|digit| char::from(b'0' + *digit as u8))
            .collect();
        text.parse::<f64>().expect("decimal digits parse")
    } else if !radix.is_power_of_two() {
        // The specification allows an approximation here; V8 multiplies and adds in parts
        // that keep the multiplier within 32 bits, then folds each part into a double.
        let mut result = 0.0_f64;
        let mut index = 0;
        while index < digits.len() {
            let (mut part, mut multiplier) = (0_u32, 1_u32);
            while index < digits.len() {
                let next = multiplier * radix;
                if next > u32::MAX / 36 {
                    break;
                }
                part = part * radix + digits[index];
                multiplier = next;
                index += 1;
            }
            result = result * f64::from(multiplier) + f64::from(part);
        }
        result
    } else {
        // Exact accumulation, rounded once at the end.
        let mut exact: u128 = 0;
        let mut overflow = false;
        for &digit in &digits {
            match exact
                .checked_mul(u128::from(radix))
                .and_then(|value| value.checked_add(u128::from(digit)))
            {
                Some(value) => exact = value,
                None => {
                    overflow = true;
                    break;
                }
            }
        }
        if overflow {
            digits.iter().fold(0.0, |value, digit| {
                value * f64::from(radix) + f64::from(*digit)
            })
        } else {
            exact as f64
        }
    };
    sign * value
}

/// `Number(text)`: ECMAScript StringToNumber. Surrounding white space is ignored, the
/// empty string is 0, `0x`/`0o`/`0b` integers (unsigned) round once to the nearest double,
/// `Infinity` takes a sign, and anything else must be a whole decimal literal (else NaN).
pub(super) fn to_number(text: &[u16]) -> f64 {
    let mut start = 0;
    let mut end = text.len();
    while start < end && is_space(text[start]) {
        start += 1;
    }
    while end > start && is_space(text[end - 1]) {
        end -= 1;
    }
    let Some(body) = text[start..end]
        .iter()
        .map(|&unit| u8::try_from(unit).ok().filter(u8::is_ascii))
        .collect::<Option<::std::vec::Vec<u8>>>()
    else {
        return f64::NAN;
    };
    if body.is_empty() {
        return 0.0;
    }
    if body.len() > 2 && body[0] == b'0' {
        let radix = match body[1] {
            b'x' | b'X' => 16,
            b'o' | b'O' => 8,
            b'b' | b'B' => 2,
            _ => 0,
        };
        if radix != 0 {
            let Some(digits) = body[2..]
                .iter()
                .map(|&byte| char::from(byte).to_digit(radix))
                .collect::<Option<::std::vec::Vec<u32>>>()
            else {
                return f64::NAN;
            };
            // The top 64 significant bits, a sticky bit for any further nonzero bit, and
            // the count of bits below them: one rounding, to nearest even.
            let width = radix.trailing_zeros();
            let (mut top, mut sticky, mut shifted) = (0_u64, false, 0_i32);
            for digit in digits {
                for bit in (0..width).rev() {
                    let one = (digit >> bit) & 1 == 1;
                    if top >> 63 == 1 {
                        sticky |= one;
                        shifted += 1;
                    } else {
                        top = (top << 1) | u64::from(one);
                    }
                }
            }
            let value = (top | u64::from(sticky)) as f64;
            return if shifted > 1100 {
                f64::INFINITY
            } else {
                value * 2_f64.powi(shifted)
            };
        }
    }
    let unsigned = match body[0] {
        b'+' | b'-' => &body[1..],
        _ => &body[..],
    };
    if unsigned == b"Infinity" {
        return if body[0] == b'-' {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let mut i = 0;
    let mut digits = 0;
    while i < unsigned.len() && unsigned[i].is_ascii_digit() {
        i += 1;
        digits += 1;
    }
    if i < unsigned.len() && unsigned[i] == b'.' {
        i += 1;
        while i < unsigned.len() && unsigned[i].is_ascii_digit() {
            i += 1;
            digits += 1;
        }
    }
    if digits == 0 {
        return f64::NAN;
    }
    if i < unsigned.len() && (unsigned[i] == b'e' || unsigned[i] == b'E') {
        i += 1;
        if i < unsigned.len() && (unsigned[i] == b'+' || unsigned[i] == b'-') {
            i += 1;
        }
        let exponent = i;
        while i < unsigned.len() && unsigned[i].is_ascii_digit() {
            i += 1;
        }
        if i == exponent {
            return f64::NAN;
        }
    }
    if i != unsigned.len() {
        return f64::NAN;
    }
    // A validated decimal literal: Rust's parser rounds correctly, as engines do.
    ::core::str::from_utf8(&body)
        .ok()
        .and_then(|literal| literal.parse::<f64>().ok())
        .unwrap_or(f64::NAN)
}

/// `parseFloat(text)`: the longest prefix that is a decimal literal.
pub(super) fn parse_float(text: &[u16]) -> f64 {
    let mut i = 0;
    while i < text.len() && is_space(text[i]) {
        i += 1;
    }
    let rest: ::std::string::String = text[i..]
        .iter()
        .map_while(|&unit| {
            let c = ::core::char::from_u32(u32::from(unit))?;
            c.is_ascii().then_some(c)
        })
        .collect();
    let bytes = rest.as_bytes();
    let mut end = 0;
    if end < bytes.len() && (bytes[end] == b'+' || bytes[end] == b'-') {
        end += 1;
    }
    if rest[end..].starts_with("Infinity") {
        return if bytes.first() == Some(&b'-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let digits_from = end;
    while end < bytes.len() && bytes[end].is_ascii_digit() {
        end += 1;
    }
    let mut mantissa_digits = end - digits_from;
    if end < bytes.len() && bytes[end] == b'.' {
        let dot = end;
        end += 1;
        while end < bytes.len() && bytes[end].is_ascii_digit() {
            end += 1;
        }
        mantissa_digits += end - dot - 1;
        if end - dot == 1 && mantissa_digits == 0 {
            end = dot;
        }
    }
    if mantissa_digits == 0 {
        return f64::NAN;
    }
    if end < bytes.len() && (bytes[end] == b'e' || bytes[end] == b'E') {
        let mut exponent_end = end + 1;
        if exponent_end < bytes.len()
            && (bytes[exponent_end] == b'+' || bytes[exponent_end] == b'-')
        {
            exponent_end += 1;
        }
        let digits = exponent_end;
        while exponent_end < bytes.len() && bytes[exponent_end].is_ascii_digit() {
            exponent_end += 1;
        }
        if exponent_end > digits {
            end = exponent_end;
        }
    }
    let literal = rest[..end].trim_end_matches('.');
    literal.parse::<f64>().unwrap_or(f64::NAN)
}

/// JSON.stringify's QuoteJSONString: `"` and `\` escaped, the short escapes and `\u00XX`
/// for other control characters, and `\uXXXX` (lowercase) for lone surrogates.
pub(super) fn json_quote(out: &mut Vec<u16>, text: &[u16]) {
    fn hex(out: &mut Vec<u16>, unit: u16) {
        out.extend_from_slice(&[92, 117]);
        for shift in [12, 8, 4, 0] {
            let digit = (unit >> shift) & 15;
            out.push(if digit < 10 { 48 + digit } else { 87 + digit });
        }
    }
    out.push(34);
    let mut index = 0;
    while index < text.len() {
        let unit = text[index];
        match unit {
            0x22 => out.extend_from_slice(&[92, 34]),
            0x5C => out.extend_from_slice(&[92, 92]),
            0x08 => out.extend_from_slice(&[92, 98]),
            0x0C => out.extend_from_slice(&[92, 102]),
            0x0A => out.extend_from_slice(&[92, 110]),
            0x0D => out.extend_from_slice(&[92, 114]),
            0x09 => out.extend_from_slice(&[92, 116]),
            0..=0x1F => hex(out, unit),
            0xD800..=0xDBFF
                if text
                    .get(index + 1)
                    .is_some_and(|next| (0xDC00..0xE000).contains(next)) =>
            {
                out.extend_from_slice(&text[index..index + 2]);
                index += 1;
            }
            0xD800..=0xDFFF => hex(out, unit),
            _ => out.push(unit),
        }
        index += 1;
    }
    out.push(34);
}
