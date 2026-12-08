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
    fn at(text: &[u16], index: f64) -> Option<u16> {
        let index = integer(index);
        if index < 0.0 || index >= text.len() as f64 {
            return None;
        }
        text.get(index as usize).copied()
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
        let mut output = Vec::new();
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
    // @helper from_codes
    pub(super) fn from_codes(values: &[f64]) -> Vec<u16> {
        values
            .iter()
            .map(|value| value.trunc().rem_euclid(65536.0) as u16)
            .collect()
    }

    // @end-helper
    // @helper concat
    pub(super) fn concat(mut left: Vec<u16>, right: &[u16]) -> Vec<u16> {
        left.extend_from_slice(right);
        left
    }
    // @end-helper
}
