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
