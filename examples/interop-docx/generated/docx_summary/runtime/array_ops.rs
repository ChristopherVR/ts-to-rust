// Part of the ts-to-rust runtime that docx_summary.rs uses; converting the program again replaces it.

/// A JavaScript array index read: only an integral, in-bounds number names an element.
/// Negative zero reads index 0, as `ToString(-0)` is `"0"`.
pub(super) fn at<T: ::core::clone::Clone>(items: &[T], index: f64) -> Option<T> {
    if index >= 0.0 && index.fract() == 0.0 && index < items.len() as f64 {
        items.get(index as usize).cloned()
    } else {
        None
    }
}
