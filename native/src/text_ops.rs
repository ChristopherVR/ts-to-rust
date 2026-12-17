mod __tsr_text_ops {
    // @helper text_vec
    use ::std::vec::Vec;

    // @end-helper
    // @helper text_integer
    fn integer(index: f64) -> f64 {
        if index.is_nan() { 0.0 } else { index.trunc() }
    }

    // @end-helper
    // @helper text_at
    pub(super) fn at(text: &[u16], index: f64) -> Option<u16> {
        let index = integer(index);
        if index < 0.0 || index >= text.len() as f64 {
            return None;
        }
        text.get(index as usize).copied()
    }

    // @end-helper
    // @helper code_points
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

    // @end-helper
    // @helper text_index
    /// `text[index]`: the code unit at an integral index inside the string, as a string
    /// (`undefined` otherwise, as the index names no property).
    pub(super) fn index_at(text: &[u16], index: f64) -> Option<Vec<u16>> {
        if index >= 0.0 && index.fract() == 0.0 && index < text.len() as f64 {
            Some(::std::vec![text[index as usize]])
        } else {
            None
        }
    }

    // @end-helper
    // @helper relative_at
    /// `text.at(index)`: the code unit at an index counted from the end when negative, as a
    /// string, or `undefined` outside the string.
    pub(super) fn relative_at(text: &[u16], index: f64) -> Option<Vec<u16>> {
        let index = integer(index);
        let index = if index < 0.0 { index + text.len() as f64 } else { index };
        if index < 0.0 || index >= text.len() as f64 {
            return None;
        }
        Some(::std::vec![text[index as usize]])
    }

    // @end-helper
    // @helper text_clamped
    fn clamped(text: &[u16], position: f64) -> usize {
        (integer(position) as usize).min(text.len())
    }

    // @end-helper
    // @helper starts_with
    pub(super) fn starts_with(text: &[u16], needle: &[u16], position: f64) -> bool {
        text[clamped(text, position)..].starts_with(needle)
    }

    // @end-helper
    // @helper ends_with
    pub(super) fn ends_with(text: &[u16], needle: &[u16], position: f64) -> bool {
        text[..clamped(text, position)].ends_with(needle)
    }

    // @end-helper
    // @helper find_units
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
            return remaining.windows(needle.len()).position(|part| {
                part[0] == needle[0] && part == needle
            });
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

    // @end-helper
    // @helper index_of
    pub(super) fn index_of(text: &[u16], needle: &[u16], position: f64) -> f64 {
        let start = clamped(text, position);
        find_units(&text[start..], needle).map_or(-1.0, |index| (start + index) as f64)
    }

    // @end-helper
    // @helper rejoin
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

    // @end-helper
    // @helper includes
    pub(super) fn includes(text: &[u16], needle: &[u16], position: f64) -> bool {
        index_of(text, needle, position) >= 0.0
    }

    // @end-helper
    // @helper char_at
    pub(super) fn char_at(text: &[u16], index: f64) -> Vec<u16> {
        at(text, index).into_iter().collect()
    }

    // @end-helper
    // @helper char_code_at
    pub(super) fn char_code_at(text: &[u16], index: f64) -> f64 {
        at(text, index).map_or(::core::primitive::f64::NAN, ::core::primitive::f64::from)
    }

    // @end-helper
    // @helper code_point_at
    pub(super) fn code_point_at(text: &[u16], index: f64) -> ::core::option::Option<f64> {
        let lead = at(text, index)?;
        if (0xD800..0xDC00).contains(&lead)
            && let ::core::option::Option::Some(trail) = at(text, integer(index) + 1.0)
            && (0xDC00..0xE000).contains(&trail)
        {
            let point = 0x10000 + ((u32::from(lead) - 0xD800) << 10) + (u32::from(trail) - 0xDC00);
            return ::core::option::Option::Some(f64::from(point));
        }
        ::core::option::Option::Some(f64::from(lead))
    }

    // @end-helper
    // @helper text_window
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

    // @end-helper
    // @helper slice
    pub(super) fn slice(text: &[u16], start: f64, end: f64) -> Vec<u16> {
        window(text, start, end).to_vec()
    }

    // @end-helper
    // @helper subarray
    pub(super) fn subarray(bytes: &[u8], start: f64, end: f64) -> &[u8] {
        window(bytes, start, end)
    }

    // @end-helper
    // @helper subarray_mut
    pub(super) fn subarray_mut<T>(input: &mut [T], start: f64, end: f64) -> &mut [T] {
        let start = relative(input.len(), start);
        let end = relative(input.len(), end).max(start);
        &mut input[start..end]
    }

    // @end-helper
    // @helper window_span
    /// The bounds of `o.subarray(start, end)` in an array of `length` elements, resolved as
    /// `subarray` resolves them.
    pub(super) fn window_bounds(length: usize, start: f64, end: f64) -> (usize, usize) {
        let start = relative(length, start);
        (start, relative(length, end).max(start))
    }

    /// The window `start..end` of `input`, borrowed for one use of a view that shares it.
    pub(super) fn span<T>(input: &mut [T], start: usize, end: usize) -> &mut [T] {
        &mut input[start..end]
    }

    // @end-helper
    // @helper view_window
    /// `new DataView(x.buffer, x.byteOffset + offset, length?)`: the bytes from `offset`
    /// (ECMAScript ToIndex), `length` of them or the rest. An offset or length outside the
    /// buffer is a RangeError; a window past the end of `x` that its buffer may still hold
    /// (JavaScript would read the other bytes) panics, as compiled code only has `x`'s bytes.
    pub(super) fn view_window(bytes: &[u8], offset: f64, length: Option<f64>, whole: bool) -> Result<&[u8], (bool, f64)> {
        let index = |value: f64| if value.is_nan() { 0.0 } else { value.trunc() };
        let start = index(offset);
        if !(0.0..=9_007_199_254_740_991.0).contains(&start) || whole && start > bytes.len() as f64 {
            return Err((true, start));
        }
        if start > bytes.len() as f64 {
            panic!("a DataView window past the end of its Uint8Array is unsupported");
        }
        let start = start as usize;
        let remaining = &bytes[start..];
        let Some(length) = length else { return Ok(remaining); };
        let length = index(length);
        if !(0.0..=9_007_199_254_740_991.0).contains(&length) || whole && length > remaining.len() as f64 {
            return Err((false, length));
        }
        Ok(remaining.get(..length as usize).expect("a DataView window past the end of its Uint8Array is unsupported"))
    }

    // @end-helper
    // @helper from_codes
    pub(super) fn from_codes(values: &[f64]) -> Vec<u16> {
        values
            .iter()
            .map(|value| value.trunc().rem_euclid(65536.0) as u16)
            .collect()
    }

    // @end-helper
    // @helper from_points
    /// `String.fromCodePoint(...)`: UTF-16 for each code point; a value that is not an
    /// integer from 0 to 0x10FFFF is a RangeError.
    pub(super) fn from_points(values: &[f64]) -> ::core::result::Result<Vec<u16>, f64> {
        let mut units = Vec::with_capacity(values.len());
        for &value in values {
            if value.fract() != 0.0 || !(0.0..=1_114_111.0).contains(&value) {
                return Err(value);
            }
            let point = value as u32;
            if point < 0x1_0000 {
                units.push(point as u16);
            } else {
                let offset = point - 0x1_0000;
                units.push(0xD800 + (offset >> 10) as u16);
                units.push(0xDC00 + (offset & 0x3FF) as u16);
            }
        }
        Ok(units)
    }

    // @end-helper
    // @helper concat
    pub(super) fn concat(mut left: Vec<u16>, right: &[u16]) -> Vec<u16> {
        left.extend_from_slice(right);
        left
    }
    // @end-helper
    // @helper text_space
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

    // @end-helper
    // @helper trim
    pub(super) fn trim(text: &[u16], start: bool, end: bool) -> Vec<u16> {
        trimmed(text, start, end).to_vec()
    }

    // @end-helper
    // @helper trimmed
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

    // @end-helper
    // @helper change_case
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

    // @end-helper
    // @helper locale_case
    /// `toLocaleUpperCase()` / `toLocaleLowerCase()` with the host's default locale, which
    /// compiled code does not know. Every locale maps case as `toUpperCase` / `toLowerCase`
    /// do except Turkish, Azerbaijani and Lithuanian, which differ only for the characters
    /// below; text holding one of them panics instead of guessing the locale.
    pub(super) fn locale_case(text: &[u16], upper: bool) -> Vec<u16> {
        // I, J, Ì, Í, Ĩ, Į, İ and the combining dot above (lower); i and the dot (upper).
        let sensitive: &[u16] = if upper {
            &[0x69, 0x307]
        } else {
            &[0x49, 0x4a, 0xcc, 0xcd, 0x128, 0x12e, 0x130, 0x307]
        };
        if text.iter().any(|unit| sensitive.contains(unit)) {
            ::core::panic!(
                "toLocale{}Case depends on the host locale for this text; use to{}Case or pass a locale",
                if upper { "Upper" } else { "Lower" },
                if upper { "Upper" } else { "Lower" }
            );
        }
        change_case(text, upper)
    }

    // @end-helper
    // @helper substring
    pub(super) fn substring(text: &[u16], start: f64, end: f64) -> Vec<u16> {
        let a = clamped(text, start.max(0.0));
        let b = clamped(text, end.max(0.0));
        text[a.min(b)..a.max(b)].to_vec()
    }

    // @end-helper
    // @helper substr
    /// `substr(start, length)` (Annex B): a negative start counts from the end.
    pub(super) fn substr(text: &[u16], start: f64, length: f64) -> Vec<u16> {
        let size = text.len() as f64;
        let start = integer(start);
        let start = if start < 0.0 { (size + start).max(0.0) } else { start.min(size) };
        let end = (start + integer(length).clamp(0.0, size)).min(size);
        if start >= end {
            return Vec::new();
        }
        text[start as usize..end as usize].to_vec()
    }

    // @end-helper
    // @helper pad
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

    // @end-helper
    // @helper repeat
    /// `repeat` where no `catch` can observe its RangeErrors, which end the program.
    pub(super) fn repeat(text: &[u16], count: f64) -> Vec<u16> {
        let times = integer(count);
        if times < 0.0 || times == f64::INFINITY {
            // The count as JavaScript writes it: a negative number or an infinity.
            let shown = if count.is_infinite() {
                ::std::string::String::from(if count > 0.0 { "Infinity" } else { "-Infinity" })
            } else if count.abs() >= 1e21 {
                ::std::format!("{count:e}").replacen('e', "e+", 1)
            } else {
                ::std::format!("{count}")
            };
            super::__tsr_uncaught::fail(format_args!("RangeError: Invalid count value: {shown}"));
        }
        if text.is_empty() || times == 0.0 {
            return Vec::new();
        }
        if text.len() as f64 * times > 536_870_888.0 {
            super::__tsr_uncaught::fail(format_args!("RangeError: Invalid string length"));
        }
        text.repeat(times as usize)
    }

    // @end-helper
    // @helper repeat_checked
    /// `repeat` with JavaScript's RangeErrors: `Err(Some(count))` for a negative or infinite
    /// count, `Err(None)` for a result longer than V8's maximum string length.
    pub(super) fn repeat_checked(text: &[u16], count: f64) -> Result<Vec<u16>, Option<f64>> {
        let times = integer(count);
        if times < 0.0 || times == f64::INFINITY {
            return Err(Some(count));
        }
        if text.is_empty() || times == 0.0 {
            return Ok(Vec::new());
        }
        if text.len() as f64 * times > 536_870_888.0 {
            return Err(None);
        }
        Ok(text.repeat(times as usize))
    }

    // @end-helper
    // @helper pad_checked
    /// `padStart` / `padEnd` with JavaScript's RangeError for a result longer than V8's maximum
    /// string length.
    pub(super) fn pad_checked(
        text: &[u16],
        length: f64,
        fill: &[u16],
        start: bool,
    ) -> Result<Vec<u16>, Option<f64>> {
        let length = integer(length);
        if length <= text.len() as f64 || fill.is_empty() {
            return Ok(text.to_vec());
        }
        if length > 536_870_888.0 {
            return Err(None);
        }
        let missing = length as usize - text.len();
        let padding: Vec<u16> = fill.iter().copied().cycle().take(missing).collect();
        Ok(if start {
            [padding.as_slice(), text].concat()
        } else {
            [text, padding.as_slice()].concat()
        })
    }

    // @end-helper
    // @helper last_index_of
    pub(super) fn last_index_of(text: &[u16], needle: &[u16], position: f64) -> f64 {
        let position = if position.is_nan() {
            text.len()
        } else {
            clamped(text, position.max(0.0))
        };
        let last = position.min(text.len().saturating_sub(needle.len()));
        if needle.len() > text.len() {
            return -1.0;
        }
        (0..=last)
            .rev()
            .find(|&index| text[index..].starts_with(needle))
            .map_or(-1.0, |index| index as f64)
    }

    // @end-helper
    // @helper split_prefixed
    // Split at a single unit, omitting an optional prefix only when a delimiter
    // follows. The last piece keeps a trailing prefix and may itself be empty.
    pub(super) fn split_prefixed(text: &[u16], prefix: u16, delimiter: u16) -> impl Iterator<Item = &[u16]> {
        let mut remaining = text.len();
        text.split(move |&unit| unit == delimiter).map(move |part| {
            if part.len() == remaining {
                return part;
            }
            remaining -= part.len() + 1;
            part.strip_suffix(&[prefix]).unwrap_or(part)
        })
    }

    // @end-helper
    // @helper split_text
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

    // @end-helper
    // @helper parse_int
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
                digits
                    .iter()
                    .fold(0.0, |value, digit| value * f64::from(radix) + f64::from(*digit))
            } else {
                exact as f64
            }
        };
        sign * value
    }

    // @end-helper
    // @helper to_number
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

    // @end-helper
    // @helper parse_float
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
            if exponent_end < bytes.len() && (bytes[exponent_end] == b'+' || bytes[exponent_end] == b'-') {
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

    // @end-helper
    // @helper radix_text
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
            return if value > 0.0 { "Infinity" } else { "-Infinity" }.encode_utf16().collect();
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

    // @end-helper
    // @helper json_quote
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
                0xD800..=0xDBFF if text.get(index + 1).is_some_and(|next| (0xDC00..0xE000).contains(next)) => {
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

    // @end-helper
    // @helper json_indent
    /// JSON.stringify's layout with a gap, applied to its compact output: each member on its
    /// own line, indented by the gap once per level, `": "` after keys; empty objects and arrays
    /// stay `{}` and `[]`.
    pub(super) fn json_indent(compact: &[u16], gap: &[u16]) -> Vec<u16> {
        if gap.is_empty() {
            return compact.to_vec();
        }
        let newline = |out: &mut Vec<u16>, depth: usize| {
            out.push(10);
            for _ in 0..depth {
                out.extend_from_slice(gap);
            }
        };
        let mut out = Vec::with_capacity(compact.len() * 2);
        let mut depth = 0_usize;
        let mut in_string = false;
        let mut escaped = false;
        let mut index = 0;
        while index < compact.len() {
            let unit = compact[index];
            if in_string {
                out.push(unit);
                if escaped {
                    escaped = false;
                } else if unit == 92 {
                    escaped = true;
                } else if unit == 34 {
                    in_string = false;
                }
            } else {
                match unit {
                    34 => {
                        in_string = true;
                        out.push(unit);
                    }
                    123 | 91 => {
                        let close = if unit == 123 { 125 } else { 93 };
                        out.push(unit);
                        if compact.get(index + 1) == Some(&close) {
                            out.push(close);
                            index += 1;
                        } else {
                            depth += 1;
                            newline(&mut out, depth);
                        }
                    }
                    125 | 93 => {
                        depth -= 1;
                        newline(&mut out, depth);
                        out.push(unit);
                    }
                    44 => {
                        out.push(44);
                        newline(&mut out, depth);
                    }
                    58 => out.extend_from_slice(&[58, 32]),
                    _ => out.push(unit),
                }
            }
            index += 1;
        }
        out
    }

    // @end-helper
    // @helper json_gap_number
    /// The gap of a numeric `space`: that many spaces, at most 10.
    pub(super) fn json_gap_number(space: f64) -> Vec<u16> {
        let count = if space.is_nan() { 0.0 } else { space.trunc().min(10.0) };
        if count < 1.0 { Vec::new() } else { ::std::vec![32; count as usize] }
    }

    // @end-helper
    // @helper json_gap_text
    /// The gap of a string `space`: its first 10 code units.
    pub(super) fn json_gap_text(space: &[u16]) -> Vec<u16> {
        space[..space.len().min(10)].to_vec()
    }

    // @end-helper
    // @helper locale_compare
    /// `a.localeCompare(b)` without locales or options: ICU's root collation (CLDR root, the
    /// default tertiary strength, punctuation not ignored), implemented for ASCII text only.
    /// Each character's primary weight is its rank below (0: ignorable control characters);
    /// strings compare by primary weights, then by case (lowercase first). Secondary weights
    /// of ASCII characters are all equal. Other text panics: its collation is not implemented.
    pub(super) fn locale_compare(a: &[u16], b: &[u16]) -> f64 {
        const PRIMARY: [u8; 128] = [
            0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6, 12, 16, 28, 38, 29, 27, 15, 17, 18, 24, 32, 9, 8, 14, 25, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 11, 10, 33, 34, 35, 13, 23, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 19, 26, 20, 31, 7, 30, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 21, 36, 22, 37, 0
        ];
        fn weights(text: &[u16]) -> (Vec<u8>, Vec<bool>) {
            let mut primary = Vec::with_capacity(text.len());
            let mut upper = Vec::with_capacity(text.len());
            for &unit in text {
                assert!(
                    unit < 128,
                    "localeCompare is only supported for ASCII strings (ICU collation of other characters is not implemented)"
                );
                let weight = PRIMARY[usize::from(unit)];
                if weight != 0 {
                    primary.push(weight);
                    upper.push((65..=90).contains(&unit));
                }
            }
            (primary, upper)
        }
        let (a_primary, a_upper) = weights(a);
        let (b_primary, b_upper) = weights(b);
        match a_primary.cmp(&b_primary).then_with(|| a_upper.cmp(&b_upper)) {
            ::core::cmp::Ordering::Less => -1.0,
            ::core::cmp::Ordering::Equal => 0.0,
            ::core::cmp::Ordering::Greater => 1.0,
        }
    }

    // @end-helper
    // @helper is_well_formed
    /// `text.isWellFormed()`: true iff `text` contains no lone UTF-16 surrogates.
    pub(super) fn is_well_formed(text: &[u16]) -> bool {
        let mut index = 0;
        while index < text.len() {
            let unit = text[index];
            if (0xD800..0xDC00).contains(&unit) {
                if !text
                    .get(index + 1)
                    .is_some_and(|next| (0xDC00..0xE000).contains(next))
                {
                    return false;
                }
                index += 2;
            } else if (0xDC00..0xE000).contains(&unit) {
                return false;
            } else {
                index += 1;
            }
        }
        true
    }

    // @end-helper
    // @helper to_well_formed
    /// `text.toWellFormed()`: replaces every lone UTF-16 surrogate with U+FFFD.
    pub(super) fn to_well_formed(text: &[u16]) -> Vec<u16> {
        let mut out = Vec::with_capacity(text.len());
        let mut index = 0;
        while index < text.len() {
            let unit = text[index];
            if (0xD800..0xDC00).contains(&unit) {
                if let Some(&next) = text.get(index + 1)
                    && (0xDC00..0xE000).contains(&next)
                {
                    out.push(unit);
                    out.push(next);
                    index += 2;
                    continue;
                }
                out.push(0xFFFD);
                index += 1;
            } else if (0xDC00..0xE000).contains(&unit) {
                out.push(0xFFFD);
                index += 1;
            } else {
                out.push(unit);
                index += 1;
            }
        }
        out
    }

    // @end-helper
    // @helper find_positions
    /// Match ranges `(start, end)` for string `replace` / `replaceAll`.
    pub(super) fn find_positions(text: &[u16], needle: &[u16], all: bool) -> Vec<(usize, usize)> {
        let mut positions = Vec::new();
        if needle.is_empty() {
            if all {
                for index in 0..=text.len() {
                    positions.push((index, index));
                }
            } else {
                positions.push((0, 0));
            }
            return positions;
        }
        let mut pos = 0;
        while pos <= text.len() {
            let Some(offset) = find_units(&text[pos..], needle) else {
                break;
            };
            let start = pos + offset;
            let end = start + needle.len();
            positions.push((start, end));
            if !all {
                break;
            }
            pos = end;
        }
        positions
    }

    // @end-helper
    // @helper replace_text
    /// `text.replace(needle, replacement)` and `text.replaceAll(needle, replacement)` with a
    /// runtime string pattern and ECMAScript `$` substitution syntax (`$$`, `$&`, `` $` ``, `$'`).
    pub(super) fn replace_text(text: &[u16], needle: &[u16], replacement: &[u16], all: bool) -> Vec<u16> {
        let positions = find_positions(text, needle, all);
        if positions.is_empty() {
            return text.to_vec();
        }
        let mut out = Vec::with_capacity(text.len());
        let mut copied = 0usize;
        for (start, end) in positions {
            out.extend_from_slice(&text[copied..start]);
            let mut i = 0;
            while i < replacement.len() {
                if replacement[i] == 36 && i + 1 < replacement.len() {
                    match replacement[i + 1] {
                        36 => {
                            out.push(36);
                            i += 2;
                            continue;
                        }
                        38 => {
                            out.extend_from_slice(&text[start..end]);
                            i += 2;
                            continue;
                        }
                        96 => {
                            out.extend_from_slice(&text[..start]);
                            i += 2;
                            continue;
                        }
                        39 => {
                            out.extend_from_slice(&text[end..]);
                            i += 2;
                            continue;
                        }
                        _ => {}
                    }
                }
                out.push(replacement[i]);
                i += 1;
            }
            copied = end;
        }
        out.extend_from_slice(&text[copied..]);
        out
    }

    // @end-helper
    // @helper regexp_escape
    /// `RegExp.escape(text)`: ECMAScript 2025 escaping over UTF-16 code units.
    pub(super) fn regexp_escape(text: &[u16]) -> Vec<u16> {
        let mut out = Vec::with_capacity(text.len());
        let mut i = 0;
        let hex = |n: u16| -> u16 { if n < 10 { 48 + n } else { 87 + n } };
        while i < text.len() {
            let unit = text[i];
            let first = i == 0;
            // Surrogate pair: supplementary code point >= U+10000, emitted unchanged.
            if (0xD800..0xDC00).contains(&unit)
                && text.get(i + 1).is_some_and(|next| (0xDC00..0xE000).contains(next))
            {
                out.push(unit);
                out.push(text[i + 1]);
                i += 2;
                continue;
            }
            if first && matches!(unit, 48..=57 | 65..=90 | 97..=122) {
                out.extend_from_slice(&[92, 120, hex(unit >> 4), hex(unit & 0xF)]);
            } else if matches!(
                unit,
                94 | 36 | 92 | 46 | 42 | 43 | 63 | 40 | 41 | 91 | 93 | 123 | 125 | 124 | 47
            ) {
                out.push(92);
                out.push(unit);
            } else if let Some(ctrl) = match unit {
                9 => Some(116_u16),  // \t
                10 => Some(110_u16), // \n
                11 => Some(118_u16), // \v
                12 => Some(102_u16), // \f
                13 => Some(114_u16), // \r
                _ => None,
            } {
                out.push(92);
                out.push(ctrl);
            } else if matches!(
                unit,
                32 | 33 | 34 | 35 | 37 | 38 | 39 | 44 | 45 | 58 | 59 | 60 | 61 | 62 | 64 | 96 | 126 | 0x00A0
            ) {
                out.extend_from_slice(&[92, 120, hex(unit >> 4), hex(unit & 0xF)]);
            } else if matches!(
                unit,
                0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF | 0xD800..=0xDFFF
            ) {
                out.extend_from_slice(&[
                    92,
                    117,
                    hex((unit >> 12) & 0xF),
                    hex((unit >> 8) & 0xF),
                    hex((unit >> 4) & 0xF),
                    hex(unit & 0xF),
                ]);
            } else {
                out.push(unit);
            }
            i += 1;
        }
        out
    }

    // @end-helper
}
