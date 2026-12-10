mod __tsr_array_ops {
    // @helper array_at
    /// A JavaScript array index read: only an integral, in-bounds number names an element.
    /// Negative zero reads index 0, as `ToString(-0)` is `"0"`.
    pub(super) fn at<T: ::core::clone::Clone>(items: &[T], index: f64) -> Option<T> {
        if index >= 0.0 && index.fract() == 0.0 && index < items.len() as f64 {
            items.get(index as usize).cloned()
        } else {
            None
        }
    }

    // @end-helper
    // @helper array_slice
    /// `items.slice(start, end)`: relative indices (negative counts from the end), clamped.
    pub(super) fn slice<T: ::core::clone::Clone>(
        items: &[T],
        start: f64,
        end: f64,
    ) -> ::std::vec::Vec<T> {
        let relative = |position: f64| {
            let position = if position.is_nan() {
                0.0
            } else {
                position.trunc()
            };
            if position < 0.0 {
                items.len().saturating_sub((-position).min(usize::MAX as f64) as usize)
            } else {
                (position.min(usize::MAX as f64) as usize).min(items.len())
            }
        };
        let start = relative(start);
        let end = relative(end).max(start);
        items[start..end].to_vec()
    }

    // @end-helper
    // @helper array_set
    /// A JavaScript array element write: an index inside the array replaces the element and
    /// the index at its end appends. Any other index would make a hole or a plain property,
    /// which compiled arrays cannot hold, so it panics.
    pub(super) fn set<T>(items: &mut ::std::vec::Vec<T>, index: f64, value: T) {
        if index >= 0.0 && index.fract() == 0.0 && index < items.len() as f64 {
            items[index as usize] = value;
        } else if index == items.len() as f64 && index < 4_294_967_295.0 {
            items.push(value);
        } else {
            ::core::panic!("array index {index} is neither inside the array nor at its end");
        }
    }

    // @end-helper
}
