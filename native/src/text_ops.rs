#[allow(dead_code)]
mod __tsr_text_ops {
    use ::core::primitive::{f64, u16};
    use ::std::vec::Vec;

    fn integer(index: f64) -> f64 {
        if index.is_nan() { 0.0 } else { index.trunc() }
    }

    fn at(text: &[u16], index: f64) -> Option<u16> {
        let index = integer(index);
        if index < 0.0 || index >= text.len() as f64 {
            return None;
        }
        text.get(index as usize).copied()
    }

    pub(super) fn char_at(text: &[u16], index: f64) -> Vec<u16> {
        at(text, index).into_iter().collect()
    }

    pub(super) fn char_code_at(text: &[u16], index: f64) -> f64 {
        at(text, index).map_or(f64::NAN, f64::from)
    }

    fn relative(length: usize, position: f64) -> usize {
        let position = integer(position);
        if position < 0.0 {
            length.saturating_sub((-position) as usize)
        } else {
            (position as usize).min(length)
        }
    }

    pub(super) fn slice(text: &[u16], start: f64, end: f64) -> Vec<u16> {
        let start = relative(text.len(), start);
        let end = relative(text.len(), end).max(start);
        text[start..end].to_vec()
    }

    pub(super) fn from_codes(values: &[f64]) -> Vec<u16> {
        values
            .iter()
            .map(|value| value.trunc().rem_euclid(65536.0) as u16)
            .collect()
    }

    pub(super) fn concat(mut left: Vec<u16>, right: &[u16]) -> Vec<u16> {
        left.extend_from_slice(right);
        left
    }
}
