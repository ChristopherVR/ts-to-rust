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
    // @helper array_at_relative
    /// `items.at(index)`: ToIntegerOrInfinity of the index, counted from the end when negative.
    pub(super) fn at_relative<T: ::core::clone::Clone>(items: &[T], index: f64) -> Option<T> {
        let index = if index.is_nan() { 0.0 } else { index.trunc() };
        let index = if index < 0.0 { index + items.len() as f64 } else { index };
        if index >= 0.0 && index < items.len() as f64 {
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
    // @helper array_splice
    /// `items.splice(start, count, ...inserted)`: removes `count` elements at the relative index
    /// `start` (all from `start` when `count` is absent, none when `start` is), inserts the new
    /// elements there and returns the removed ones.
    pub(super) fn splice<T>(
        items: &mut ::std::vec::Vec<T>,
        start: ::core::option::Option<f64>,
        count: ::core::option::Option<f64>,
        inserted: ::std::vec::Vec<T>,
    ) -> ::std::vec::Vec<T> {
        let integer = |value: f64| if value.is_nan() { 0.0 } else { value.trunc() };
        let length = items.len();
        let at = match start {
            ::core::option::Option::None => 0,
            ::core::option::Option::Some(start) => {
                let start = integer(start);
                if start < 0.0 {
                    length.saturating_sub((-start).min(usize::MAX as f64) as usize)
                } else {
                    (start.min(usize::MAX as f64) as usize).min(length)
                }
            }
        };
        let removed = match (start, count) {
            (::core::option::Option::None, _) => 0,
            (::core::option::Option::Some(_), ::core::option::Option::None) => length - at,
            (::core::option::Option::Some(_), ::core::option::Option::Some(count)) => {
                integer(count).clamp(0.0, (length - at) as f64) as usize
            }
        };
        items.splice(at..at + removed, inserted).collect()
    }

    // @end-helper
    // @helper array_search
    /// `items.includes(needle)` (SameValueZero: NaN finds NaN; `same_nan` is false for
    /// values that are never NaN) and `items.indexOf(needle)` / `lastIndexOf` (strict
    /// equality), over numbers, strings and booleans.
    pub(super) fn includes<T: PartialEq<N>, N>(
        items: &[T],
        needle: N,
        same_nan: impl Fn(&T, &N) -> bool,
    ) -> bool {
        items
            .iter()
            .any(|item| *item == needle || same_nan(item, &needle))
    }

    pub(super) fn index_of<T: PartialEq<N>, N>(items: &[T], needle: N, last: bool) -> f64 {
        let found = if last {
            items.iter().rposition(|item| *item == needle)
        } else {
            items.iter().position(|item| *item == needle)
        };
        found.map_or(-1.0, |index| index as f64)
    }

    // @end-helper
    // @helper array_fill
    /// `new Array(length).fill(value)`: the length must be a valid array length.
    pub(super) fn filled<T: Clone>(length: f64, value: T) -> ::std::vec::Vec<T> {
        if !(0.0..4_294_967_296.0).contains(&length) || length.fract() != 0.0 {
            panic!("RangeError: Invalid array length");
        }
        ::std::vec![value; length as usize]
    }

    // @end-helper
    // @helper array_range
    /// The indexes of `Array.from({ length })`: ToLength, then a valid array length.
    pub(super) fn range(length: f64) -> ::std::vec::Vec<f64> {
        let length = if length.is_nan() || length <= 0.0 { 0.0 } else { length.trunc() };
        if length >= 4_294_967_296.0 {
            panic!("RangeError: Invalid array length");
        }
        (0..length as u32).map(f64::from).collect()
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
