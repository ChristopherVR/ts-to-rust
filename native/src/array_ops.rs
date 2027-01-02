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
    // @helper array_at_ref
    /// `at` without the copy: the element read in place.
    pub(super) fn at_ref<T>(items: &[T], index: f64) -> Option<&T> {
        if index >= 0.0 && index.fract() == 0.0 && index < items.len() as f64 {
            items.get(index as usize)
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
    // Forward searches use the first index to visit. Reverse searches use an
    // exclusive end, so that an index below -length yields an empty range.
    fn search_bound(len: usize, start: f64, last: bool) -> usize {
        let index = if start.is_nan() { 0.0 } else { start.trunc() };
        let index = if index < 0.0 { len as f64 + index } else { index };
        ((index + if last { 1.0 } else { 0.0 }) as usize).min(len)
    }

    /// `items.includes(needle)` (SameValueZero: NaN finds NaN; `same_nan` is false for
    /// values that are never NaN) and `items.indexOf(needle)` / `lastIndexOf` (strict
    /// equality), over numbers, strings and booleans.
    pub(super) fn includes<T: PartialEq<N>, N>(
        items: &[T],
        needle: N,
        start: f64,
        same_nan: impl Fn(&T, &N) -> bool,
    ) -> bool {
        items[search_bound(items.len(), start, false)..]
            .iter()
            .any(|item| *item == needle || same_nan(item, &needle))
    }

    /// `index_of` (or, from a test against -1, `includes`) of items compared by `same`.
    pub(super) fn index_same<T>(items: &[T], start: f64, last: bool, same: impl Fn(&T) -> bool) -> f64 {
        let bound = search_bound(items.len(), start, last);
        let found = if last {
            items[..bound].iter().rposition(&same)
        } else {
            items[bound..].iter().position(&same).map(|i| i + bound)
        };
        found.map_or(-1.0, |index| index as f64)
    }

    pub(super) fn index_of<T: PartialEq<N>, N>(items: &[T], needle: N, start: f64, last: bool) -> f64 {
        let bound = search_bound(items.len(), start, last);
        let found = if last {
            items[..bound].iter().rposition(|item| *item == needle)
        } else {
            items[bound..].iter().position(|item| *item == needle).map(|i| i + bound)
        };
        found.map_or(-1.0, |index| index as f64)
    }

    // @end-helper
    // @helper array_length
    /// Array.from applies ToLength first. The single-number Array constructor
    /// requires an integer length directly.
    pub(super) fn array_length(value: f64, from: bool) -> ::core::result::Result<usize, ()> {
        let length = if from { value.max(0.0).trunc() } else { value };
        if (0.0..4_294_967_296.0).contains(&length) && length.fract() == 0.0 {
            Ok(length as usize)
        } else {
            Err(())
        }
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
    // @helper array_merge_sort
    /// V8's `%TypedArray%.prototype.sort` and `toSorted` with a comparator
    /// (third_party/v8/builtins/typed-array-sort.tq): a top-down merge sort over the positions
    /// `0..length`, calling `compare(x, y)` (two element positions) in exactly the order V8
    /// calls the comparator, with a NaN result counting as 0. The result is the sorted order of
    /// the positions. An error from the comparator stops the sort.
    pub(super) fn merge_sort<E>(
        length: usize,
        compare: &mut dyn FnMut(usize, usize) -> ::core::result::Result<f64, E>,
    ) -> ::core::result::Result<::std::vec::Vec<usize>, E> {
        fn sort<E>(
            source: &mut [usize],
            target: &mut [usize],
            compare: &mut dyn FnMut(usize, usize) -> ::core::result::Result<f64, E>,
        ) -> ::core::result::Result<(), E> {
            let middle = source.len() / 2;
            let (left, right) = source.split_at_mut(middle);
            let (low, high) = target.split_at_mut(middle);
            if left.len() > 1 {
                sort(low, left, compare)?;
            }
            if right.len() > 1 {
                sort(high, right, compare)?;
            }
            let (mut first, mut second) = (0, 0);
            for slot in target {
                let take_first = match (left.get(first), right.get(second)) {
                    (::core::option::Option::Some(&x), ::core::option::Option::Some(&y)) => {
                        let order = compare(x, y)?;
                        order <= 0.0 || order.is_nan()
                    }
                    (next, _) => next.is_some(),
                };
                if take_first {
                    *slot = left[first];
                    first += 1;
                } else {
                    *slot = right[second];
                    second += 1;
                }
            }
            ::core::result::Result::Ok(())
        }
        let mut order: ::std::vec::Vec<usize> = (0..length).collect();
        if length > 1 {
            let mut work = order.clone();
            sort(&mut work, &mut order, compare)?;
        }
        ::core::result::Result::Ok(order)
    }

    // @end-helper
    // @helper array_try_sorted_by
    /// `sort` with a comparator that may throw, which stops the sort with its error.
    pub(super) fn try_sorted_by<T, E>(
        items: ::std::vec::Vec<T>,
        mut compare: impl FnMut(&T, &T) -> ::core::result::Result<f64, E>,
    ) -> ::core::result::Result<::std::vec::Vec<T>, E> {
        let order = timsort(items.len(), &mut |left: usize, right: usize| compare(&items[left], &items[right]))?;
        let mut items: ::std::vec::Vec<::core::option::Option<T>> = items.into_iter().map(::core::option::Option::Some).collect();
        ::core::result::Result::Ok(order.iter().map(|&position| items[position].take().expect("each position appears once")).collect())
    }

    // @end-helper
    // @helper array_sorted_by
    /// `sort` with a comparator: `items` in the order JavaScript puts them, also for a comparator that gives
    /// no consistent order.
    pub(super) fn sorted_by<T>(items: ::std::vec::Vec<T>, mut compare: impl FnMut(&T, &T) -> f64) -> ::std::vec::Vec<T> {
        match try_sorted_by(items, |left, right| ::core::result::Result::Ok::<f64, ::core::convert::Infallible>(compare(left, right))) {
            ::core::result::Result::Ok(sorted) => sorted,
            ::core::result::Result::Err(never) => match never {},
        }
    }

    // @end-helper
    // @helper array_try_merge_sorted_by
    /// `sort` of a typed array with a comparator that may throw, which stops the sort with its error.
    pub(super) fn try_merge_sorted_by<T, E>(
        items: ::std::vec::Vec<T>,
        mut compare: impl FnMut(&T, &T) -> ::core::result::Result<f64, E>,
    ) -> ::core::result::Result<::std::vec::Vec<T>, E> {
        let order = merge_sort(items.len(), &mut |left: usize, right: usize| compare(&items[left], &items[right]))?;
        let mut items: ::std::vec::Vec<::core::option::Option<T>> = items.into_iter().map(::core::option::Option::Some).collect();
        ::core::result::Result::Ok(order.iter().map(|&position| items[position].take().expect("each position appears once")).collect())
    }

    // @end-helper
    // @helper array_merge_sorted_by
    /// `sort` of a typed array with a comparator: `items` in the order JavaScript puts them, also for a comparator that gives
    /// no consistent order.
    pub(super) fn merge_sorted_by<T>(items: ::std::vec::Vec<T>, mut compare: impl FnMut(&T, &T) -> f64) -> ::std::vec::Vec<T> {
        match try_merge_sorted_by(items, |left, right| ::core::result::Result::Ok::<f64, ::core::convert::Infallible>(compare(left, right))) {
            ::core::result::Result::Ok(sorted) => sorted,
            ::core::result::Result::Err(never) => match never {},
        }
    }

    // @end-helper
    // @helper array_timsort
    /// V8's `Array.prototype.sort` (third_party/v8/builtins/array-sort.tq): a TimSort over the
    /// positions `0..length`, calling `compare(x, y)` (two element positions) in exactly the
    /// order V8 calls the comparator, with a NaN result counting as 0. The result is the sorted
    /// order of the positions. An error from the comparator stops the sort.
    pub(super) fn timsort<E>(
        length: usize,
        compare: &mut dyn FnMut(usize, usize) -> ::core::result::Result<f64, E>,
    ) -> ::core::result::Result<::std::vec::Vec<usize>, E> {
        let mut sort = TimSort { work: (0..length).collect(), runs: ::std::vec::Vec::new(), min_gallop: 7, compare };
        if length < 2 {
            return Ok(sort.work);
        }
        let mut remaining = length;
        let mut low = 0;
        let min_run = min_run_length(remaining);
        while remaining != 0 {
            let mut run = sort.count_and_make_run(low, low + remaining)?;
            if run < min_run {
                let forced = min_run.min(remaining);
                sort.binary_insertion_sort(low, low + run, low + forced)?;
                run = forced;
            }
            sort.runs.push((low, run));
            sort.merge_collapse()?;
            low += run;
            remaining -= run;
        }
        sort.merge_force_collapse()?;
        Ok(sort.work)
    }

    fn min_run_length(mut n: usize) -> usize {
        let mut r = 0;
        while n >= 64 {
            r |= n & 1;
            n >>= 1;
        }
        n + r
    }

    const MIN_GALLOP_WINS: usize = 7;

    struct TimSort<'c, E> {
        work: ::std::vec::Vec<usize>,
        runs: ::std::vec::Vec<(usize, usize)>,
        min_gallop: usize,
        compare: &'c mut dyn FnMut(usize, usize) -> ::core::result::Result<f64, E>,
    }

    impl<E> TimSort<'_, E> {
        fn order(&mut self, x: usize, y: usize) -> ::core::result::Result<f64, E> {
            let value = (self.compare)(x, y)?;
            Ok(if value.is_nan() { 0.0 } else { value })
        }

        fn count_and_make_run(&mut self, low: usize, high: usize) -> ::core::result::Result<usize, E> {
            if low + 1 == high {
                return Ok(1);
            }
            let mut run = 2;
            let element_low = self.work[low];
            let element_low_pre = self.work[low + 1];
            let order = self.order(element_low_pre, element_low)?;
            let descending = order < 0.0;
            let mut previous = element_low_pre;
            for index in low + 2..high {
                let current = self.work[index];
                let order = self.order(current, previous)?;
                if descending {
                    if order >= 0.0 {
                        break;
                    }
                } else if order < 0.0 {
                    break;
                }
                previous = current;
                run += 1;
            }
            if descending {
                self.work[low..low + run].reverse();
            }
            Ok(run)
        }

        fn binary_insertion_sort(&mut self, low: usize, start: usize, high: usize) -> ::core::result::Result<(), E> {
            let mut start = if low == start { start + 1 } else { start };
            while start < high {
                let mut left = low;
                let mut right = start;
                let pivot = self.work[start];
                while left < right {
                    let middle = left + ((right - left) >> 1);
                    let order = self.order(pivot, self.work[middle])?;
                    if order < 0.0 {
                        right = middle;
                    } else {
                        left = middle + 1;
                    }
                }
                self.work.copy_within(left..start, left + 1);
                self.work[left] = pivot;
                start += 1;
            }
            Ok(())
        }

        fn established(&self, n: usize) -> bool {
            if n < 2 {
                return true;
            }
            self.runs[n - 2].1 > self.runs[n - 1].1 + self.runs[n].1
        }

        fn merge_collapse(&mut self) -> ::core::result::Result<(), E> {
            while self.runs.len() > 1 {
                let mut n = self.runs.len() - 2;
                if !self.established(n + 1) || !self.established(n) {
                    if self.runs[n - 1].1 < self.runs[n + 1].1 {
                        n -= 1;
                    }
                    self.merge_at(n)?;
                } else if self.runs[n].1 <= self.runs[n + 1].1 {
                    self.merge_at(n)?;
                } else {
                    break;
                }
            }
            Ok(())
        }

        fn merge_force_collapse(&mut self) -> ::core::result::Result<(), E> {
            while self.runs.len() > 1 {
                let mut n = self.runs.len() - 2;
                if n > 0 && self.runs[n - 1].1 < self.runs[n + 1].1 {
                    n -= 1;
                }
                self.merge_at(n)?;
            }
            Ok(())
        }

        fn merge_at(&mut self, i: usize) -> ::core::result::Result<(), E> {
            let (mut base_a, mut length_a) = self.runs[i];
            let (base_b, mut length_b) = self.runs[i + 1];
            self.runs[i].1 = length_a + length_b;
            self.runs.remove(i + 1);
            let key_right = self.work[base_b];
            let k = self.gallop_right_in(None, key_right, base_a, length_a, 0)?;
            base_a += k;
            length_a -= k;
            if length_a == 0 {
                return Ok(());
            }
            let key_left = self.work[base_a + length_a - 1];
            length_b = self.gallop_left_in(None, key_left, base_b, length_b, length_b - 1)?;
            if length_b == 0 {
                return Ok(());
            }
            if length_a <= length_b {
                self.merge_low(base_a, length_a, base_b, length_b)
            } else {
                self.merge_high(base_a, length_a, base_b, length_b)
            }
        }

        // `temp` selects the array searched: the temporary run of a merge, or the work array.
        fn at(&self, temp: Option<&[usize]>, index: usize) -> usize {
            match temp {
                Some(temp) => temp[index],
                None => self.work[index],
            }
        }

        fn gallop_left_in(
            &mut self,
            temp: Option<&[usize]>,
            key: usize,
            base: usize,
            length: usize,
            hint: usize,
        ) -> ::core::result::Result<usize, E> {
            let mut last = 0_usize;
            let mut offset = 1_usize;
            let hinted = self.at(temp, base + hint);
            let mut order = self.order(hinted, key)?;
            if order < 0.0 {
                let max = length - hint;
                while offset < max {
                    let element = self.at(temp, base + hint + offset);
                    order = self.order(element, key)?;
                    if order >= 0.0 {
                        break;
                    }
                    last = offset;
                    offset = (offset << 1) + 1;
                }
                if offset > max {
                    offset = max;
                }
                last += hint;
                offset += hint;
            } else {
                let max = hint + 1;
                while offset < max {
                    let element = self.at(temp, base + hint - offset);
                    order = self.order(element, key)?;
                    if order < 0.0 {
                        break;
                    }
                    last = offset;
                    offset = (offset << 1) + 1;
                }
                if offset > max {
                    offset = max;
                }
                let previous = last;
                // `hint - offset` may be -1 (then `last + 1` below is 0).
                last = (hint + 1).wrapping_sub(offset).wrapping_sub(1);
                offset = hint - previous;
            }
            last = last.wrapping_add(1);
            while last < offset {
                let middle = last + ((offset - last) >> 1);
                let element = self.at(temp, base + middle);
                order = self.order(element, key)?;
                if order < 0.0 {
                    last = middle + 1;
                } else {
                    offset = middle;
                }
            }
            Ok(offset)
        }

        fn gallop_right_in(
            &mut self,
            temp: Option<&[usize]>,
            key: usize,
            base: usize,
            length: usize,
            hint: usize,
        ) -> ::core::result::Result<usize, E> {
            let mut last = 0_usize;
            let mut offset = 1_usize;
            let hinted = self.at(temp, base + hint);
            let mut order = self.order(key, hinted)?;
            if order < 0.0 {
                let max = hint + 1;
                while offset < max {
                    let element = self.at(temp, base + hint - offset);
                    order = self.order(key, element)?;
                    if order >= 0.0 {
                        break;
                    }
                    last = offset;
                    offset = (offset << 1) + 1;
                }
                if offset > max {
                    offset = max;
                }
                let previous = last;
                last = (hint + 1).wrapping_sub(offset).wrapping_sub(1);
                offset = hint - previous;
            } else {
                let max = length - hint;
                while offset < max {
                    let element = self.at(temp, base + hint + offset);
                    order = self.order(key, element)?;
                    if order < 0.0 {
                        break;
                    }
                    last = offset;
                    offset = (offset << 1) + 1;
                }
                if offset > max {
                    offset = max;
                }
                last += hint;
                offset += hint;
            }
            last = last.wrapping_add(1);
            while last < offset {
                let middle = last + ((offset - last) >> 1);
                let element = self.at(temp, base + middle);
                order = self.order(key, element)?;
                if order < 0.0 {
                    offset = middle;
                } else {
                    last = middle + 1;
                }
            }
            Ok(offset)
        }

        fn merge_low(&mut self, base_a: usize, mut length_a: usize, base_b: usize, mut length_b: usize) -> ::core::result::Result<(), E> {
            let temp: ::std::vec::Vec<usize> = self.work[base_a..base_a + length_a].to_vec();
            let mut dest = base_a;
            let mut cursor_temp = 0;
            let mut cursor_b = base_b;
            self.work[dest] = self.work[cursor_b];
            dest += 1;
            cursor_b += 1;
            length_b -= 1;
            // Ok(true): copy B then the last of A; Ok(false): copy the rest of A.
            let copy_b = 'merge: {
                if length_b == 0 {
                    break 'merge false;
                }
                if length_a == 1 {
                    break 'merge true;
                }
                let mut min_gallop = self.min_gallop;
                loop {
                    let mut wins_a = 0_usize;
                    let mut wins_b = 0_usize;
                    loop {
                        let order = self.order(self.work[cursor_b], temp[cursor_temp])?;
                        if order < 0.0 {
                            self.work[dest] = self.work[cursor_b];
                            dest += 1;
                            cursor_b += 1;
                            wins_b += 1;
                            length_b -= 1;
                            wins_a = 0;
                            if length_b == 0 {
                                break 'merge false;
                            }
                            if wins_b >= min_gallop {
                                break;
                            }
                        } else {
                            self.work[dest] = temp[cursor_temp];
                            dest += 1;
                            cursor_temp += 1;
                            wins_a += 1;
                            length_a -= 1;
                            wins_b = 0;
                            if length_a == 1 {
                                break 'merge true;
                            }
                            if wins_a >= min_gallop {
                                break;
                            }
                        }
                    }
                    min_gallop += 1;
                    let mut first = true;
                    while wins_a >= MIN_GALLOP_WINS || wins_b >= MIN_GALLOP_WINS || first {
                        first = false;
                        min_gallop = (min_gallop - 1).max(1);
                        self.min_gallop = min_gallop;
                        let key = self.work[cursor_b];
                        wins_a = self.gallop_right_in(Some(&temp), key, cursor_temp, length_a, 0)?;
                        if wins_a > 0 {
                            self.work[dest..dest + wins_a].copy_from_slice(&temp[cursor_temp..cursor_temp + wins_a]);
                            dest += wins_a;
                            cursor_temp += wins_a;
                            length_a -= wins_a;
                            if length_a == 1 {
                                break 'merge true;
                            }
                            if length_a == 0 {
                                break 'merge false;
                            }
                        }
                        self.work[dest] = self.work[cursor_b];
                        dest += 1;
                        cursor_b += 1;
                        length_b -= 1;
                        if length_b == 0 {
                            break 'merge false;
                        }
                        let key = temp[cursor_temp];
                        wins_b = self.gallop_left_in(None, key, cursor_b, length_b, 0)?;
                        if wins_b > 0 {
                            self.work.copy_within(cursor_b..cursor_b + wins_b, dest);
                            dest += wins_b;
                            cursor_b += wins_b;
                            length_b -= wins_b;
                            if length_b == 0 {
                                break 'merge false;
                            }
                        }
                        self.work[dest] = temp[cursor_temp];
                        dest += 1;
                        cursor_temp += 1;
                        length_a -= 1;
                        if length_a == 1 {
                            break 'merge true;
                        }
                    }
                    min_gallop += 1;
                    self.min_gallop = min_gallop;
                }
            };
            if copy_b {
                self.work.copy_within(cursor_b..cursor_b + length_b, dest);
                self.work[dest + length_b] = temp[cursor_temp];
            } else if length_a > 0 {
                self.work[dest..dest + length_a].copy_from_slice(&temp[cursor_temp..cursor_temp + length_a]);
            }
            Ok(())
        }

        fn merge_high(&mut self, base_a: usize, mut length_a: usize, base_b: usize, mut length_b: usize) -> ::core::result::Result<(), E> {
            let temp: ::std::vec::Vec<usize> = self.work[base_b..base_b + length_b].to_vec();
            // Cursors are one past the position they name, so they never go below zero.
            let mut dest = base_b + length_b;
            let mut cursor_temp = length_b;
            let mut cursor_a = base_a + length_a;
            self.work[dest - 1] = self.work[cursor_a - 1];
            dest -= 1;
            cursor_a -= 1;
            length_a -= 1;
            let copy_a = 'merge: {
                if length_a == 0 {
                    break 'merge false;
                }
                if length_b == 1 {
                    break 'merge true;
                }
                let mut min_gallop = self.min_gallop;
                loop {
                    let mut wins_a = 0_usize;
                    let mut wins_b = 0_usize;
                    loop {
                        let order = self.order(temp[cursor_temp - 1], self.work[cursor_a - 1])?;
                        if order < 0.0 {
                            self.work[dest - 1] = self.work[cursor_a - 1];
                            dest -= 1;
                            cursor_a -= 1;
                            wins_a += 1;
                            length_a -= 1;
                            wins_b = 0;
                            if length_a == 0 {
                                break 'merge false;
                            }
                            if wins_a >= min_gallop {
                                break;
                            }
                        } else {
                            self.work[dest - 1] = temp[cursor_temp - 1];
                            dest -= 1;
                            cursor_temp -= 1;
                            wins_b += 1;
                            length_b -= 1;
                            wins_a = 0;
                            if length_b == 1 {
                                break 'merge true;
                            }
                            if wins_b >= min_gallop {
                                break;
                            }
                        }
                    }
                    min_gallop += 1;
                    let mut first = true;
                    while wins_a >= MIN_GALLOP_WINS || wins_b >= MIN_GALLOP_WINS || first {
                        first = false;
                        min_gallop = (min_gallop - 1).max(1);
                        self.min_gallop = min_gallop;
                        let key = temp[cursor_temp - 1];
                        let k = self.gallop_right_in(None, key, base_a, length_a, length_a - 1)?;
                        wins_a = length_a - k;
                        if wins_a > 0 {
                            dest -= wins_a;
                            cursor_a -= wins_a;
                            self.work.copy_within(cursor_a..cursor_a + wins_a, dest);
                            length_a -= wins_a;
                            if length_a == 0 {
                                break 'merge false;
                            }
                        }
                        self.work[dest - 1] = temp[cursor_temp - 1];
                        dest -= 1;
                        cursor_temp -= 1;
                        length_b -= 1;
                        if length_b == 1 {
                            break 'merge true;
                        }
                        let key = self.work[cursor_a - 1];
                        let k = self.gallop_left_in(Some(&temp), key, 0, length_b, length_b - 1)?;
                        wins_b = length_b - k;
                        if wins_b > 0 {
                            dest -= wins_b;
                            cursor_temp -= wins_b;
                            self.work[dest..dest + wins_b].copy_from_slice(&temp[cursor_temp..cursor_temp + wins_b]);
                            length_b -= wins_b;
                            if length_b == 1 {
                                break 'merge true;
                            }
                            if length_b == 0 {
                                break 'merge false;
                            }
                        }
                        self.work[dest - 1] = self.work[cursor_a - 1];
                        dest -= 1;
                        cursor_a -= 1;
                        length_a -= 1;
                        if length_a == 0 {
                            break 'merge false;
                        }
                    }
                    min_gallop += 1;
                    self.min_gallop = min_gallop;
                }
            };
            if copy_a {
                // The first element of run B belongs at the front of the merge.
                dest -= length_a;
                cursor_a -= length_a;
                self.work.copy_within(cursor_a..cursor_a + length_a, dest);
                self.work[dest - 1] = temp[cursor_temp - 1];
            } else if length_b > 0 {
                self.work[dest - length_b..dest].copy_from_slice(&temp[..length_b]);
            }
            Ok(())
        }
    }

    // @end-helper
}
