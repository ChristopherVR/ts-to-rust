mod __tsr_int_ops {
    // @helper xor_table
    pub(super) type BytePowers = ::std::sync::OnceLock<Option<::std::vec::Vec<[u32; 256]>>>;

    /// Slicing by eight for h = T[(h ^ x) & 255] ^ (h >>> 8). For an
    /// XOR-linear T each input bit contributes independently. Check all
    /// 256 values against their constituent bits before using this property.
    pub(super) fn xor_table(mut h: u32, mut data: &[u8], t: &[u32], cache: &BytePowers) -> i32 {
        if data.len() >= 4096 && let Some(rows) = cache.get_or_init(|| {
            if t.len() < 256 || t[0] != 0
                || (1..256usize).any(|i| t[i] != t[i & (i - 1)] ^ t[i.isolate_lowest_one()])
            {
                return None;
            }
            // Row j is T followed by j + 1 updates with a zero byte.
            let mut rows = ::std::vec![[0u32; 256]; 7];
            for i in 0..256 {
                let mut c = t[i];
                for row in &mut rows {
                    c = (c >> 8) ^ t[c as u8 as usize];
                    row[i] = c;
                }
            }
            Some(rows)
        }) {
            let (groups, tail) = data.as_chunks::<8>();
            for &[a, b, c, d, e, f, g, k] in groups {
                let [x, y, z, w] = h.to_le_bytes();
                h = rows[6][(x ^ a) as usize] ^ rows[5][(y ^ b) as usize]
                    ^ rows[4][(z ^ c) as usize] ^ rows[3][(w ^ d) as usize]
                    ^ rows[2][e as usize] ^ rows[1][f as usize]
                    ^ rows[0][g as usize] ^ t[k as usize];
            }
            data = tail;
        }
        // Small inputs, short or nonlinear tables, and the last partial group.
        for &byte in data {
            let key = (h as u8 ^ byte) as usize;
            h = t.get(key).copied().expect("value is not undefined") ^ (h >> 8);
        }
        h as i32
    }

    // @end-helper
    // @helper prefix_sums
    /// `a += x; b += a` for each byte. Small integral seeds and at most
    /// 2^20 bytes bound |a| below 2^33 and |b| below 2^53 throughout.
    pub(super) fn prefix_sums(input: &[u8], start: i64, end: i64, mut a: f64, mut b: f64) -> (f64, f64) {
        if start >= end {
            return (a, b);
        }
        let index = |i| usize::try_from(i).expect("value is not undefined");
        let input = input.get(index(start)..index(end)).expect("value is not undefined");
        let exact = |v: f64| v.abs() <= f64::from(u32::MAX) && v.trunc() == v;
        if input.len() > 1 << 20 || !exact(a) || !exact(b) {
            for &x in input {
                a += f64::from(x);
                b += a;
            }
        } else if cfg!(all(target_arch = "wasm32", not(target_feature = "simd128"))) {
            let (mut sum, mut total) = (a as i64, b as i64);
            for &x in input {
                sum += i64::from(x);
                total += sum;
            }
            return (sum as f64, total as f64);
        } else {
            // Sum independent columns. Each byte in column j contributes
            // W-j times in its row and W times in each following row.
            // At most 4096 rows keep even the prefix sums within u32.
            const W: usize = if cfg!(target_arch = "wasm32") { 32 } else { 8 };
            for block in input.chunks(W * 4096) {
                let (rows, tail) = block.as_chunks::<W>();
                let mut sums = [0u32; W];
                let mut prior = [0u32; W];
                for row in rows {
                    for j in 0..W {
                        prior[j] += sums[j];
                        sums[j] += u32::from(row[j]);
                    }
                }
                let mut delta = 0u64;
                for j in 0..W {
                    delta += u64::from(prior[j]) * W as u64 + u64::from(sums[j]) * (W - j) as u64;
                }
                b += a * (W * rows.len()) as f64 + delta as f64;
                a += f64::from(sums.iter().sum::<u32>());
                for &x in tail {
                    a += f64::from(x);
                    b += a;
                }
            }
        }
        (a, b)
    }

    // @end-helper
    // @helper polynomial
    /// Four steps of h = h * K + x, evaluated modulo 2^32. The independent
    /// products shorten the chain of multiplies that depend on the last h.
    pub(super) fn polynomial<const K: u32, T: Copy + Into<u32>>(mut h: u32, input: &[T]) -> u32 {
        let k2 = K.wrapping_mul(K);
        let k3 = k2.wrapping_mul(K);
        let k4 = k3.wrapping_mul(K);
        let (groups, tail) = input.as_chunks::<4>();
        for &[a, b, c, d] in groups {
            let term = a.into().wrapping_mul(k3)
                .wrapping_add(b.into().wrapping_mul(k2))
                .wrapping_add(c.into().wrapping_mul(K))
                .wrapping_add(d.into());
            h = h.wrapping_mul(k4).wrapping_add(term);
        }
        for &unit in tail {
            h = h.wrapping_mul(K).wrapping_add(unit.into());
        }
        h
    }

    // @end-helper
    // @helper sum_bytes
    pub(super) fn sum_bytes(input: &[u8]) -> f64 {
        if input.len() <= (u32::MAX / u32::from(u8::MAX)) as usize {
            return f64::from(input.iter().copied().map(u32::from).sum::<u32>());
        }
        input.iter().fold(0.0, |total, &byte| total + f64::from(byte))
    }

    // @end-helper
    // @helper uint32
    /// ECMAScript ToUint32: NaN and infinities become zero, other values truncate toward zero
    /// and wrap modulo 2^32. `rem_euclid` on binary64 is exact, so no precision is lost.
    fn to_uint32(value: f64) -> u32 {
        if !value.is_finite() {
            return 0;
        }
        // Below 2^63 in magnitude, `as i64` is the exact integer part, and its low 32 bits are
        // that integer modulo 2^32: the same result without a floating-point remainder.
        if value.abs() < 9_223_372_036_854_775_808.0 {
            return value as i64 as u32;
        }
        value.trunc().rem_euclid(4_294_967_296.0) as u32
    }

    // @end-helper
    // @helper int32
    /// ECMAScript ToInt32: ToUint32 reinterpreted as two's complement.
    fn to_int32(value: f64) -> i32 {
        to_uint32(value) as i32
    }

    // @end-helper
    // @helper int32_value
    /// ToInt32 of a number used as an integer operand.
    pub(super) fn int32_value(value: f64) -> i32 {
        to_int32(value)
    }

    // @end-helper
    // @helper uint32_value
    /// ToUint32 of a number used as an integer operand.
    pub(super) fn uint32_value(value: f64) -> u32 {
        to_uint32(value)
    }

    // @end-helper
    // @helper int_and
    pub(super) fn and(left: f64, right: f64) -> f64 {
        f64::from(to_int32(left) & to_int32(right))
    }

    // @end-helper
    // @helper int_or
    pub(super) fn or(left: f64, right: f64) -> f64 {
        f64::from(to_int32(left) | to_int32(right))
    }

    // @end-helper
    // @helper int_xor
    pub(super) fn xor(left: f64, right: f64) -> f64 {
        f64::from(to_int32(left) ^ to_int32(right))
    }

    // @end-helper
    // @helper int_shl
    pub(super) fn shl(left: f64, right: f64) -> f64 {
        f64::from(to_int32(left).wrapping_shl(to_uint32(right) & 31))
    }

    // @end-helper
    // @helper int_shr
    pub(super) fn shr(left: f64, right: f64) -> f64 {
        f64::from(to_int32(left) >> (to_uint32(right) & 31))
    }

    // @end-helper
    // @helper int_ushr
    pub(super) fn ushr(left: f64, right: f64) -> f64 {
        f64::from(to_uint32(left) >> (to_uint32(right) & 31))
    }

    // @end-helper
    // @helper relative_index
    /// A relative index into `len` elements (`splice`'s start, `fill`'s bounds): ToIntegerOrInfinity,
    /// counted from the end when negative, clamped to `0..=len`.
    pub(super) fn relative_index(value: f64, len: usize) -> usize {
        let whole = if value.is_nan() { 0.0 } else { value.trunc() };
        let length = len as f64;
        let index = if whole < 0.0 { (length + whole).max(0.0) } else { whole.min(length) };
        index as usize
    }

    // @end-helper
    // @helper typed_copy_within
    /// Move elements without converting them to numbers or allocating a temporary array.
    pub(super) fn typed_copy_within<T: ::core::marker::Copy>(items: &mut [T], target: f64, start: f64, end: f64) {
        let target = relative_index(target, items.len());
        let start = relative_index(start, items.len());
        let end = relative_index(end, items.len());
        let count = end.saturating_sub(start).min(items.len() - target);
        items.copy_within(start..start + count, target);
    }

    // @end-helper
    // @helper clamped_count
    /// A count (`splice`'s delete count): ToIntegerOrInfinity clamped to `0..=most`.
    pub(super) fn clamped_count(value: f64, most: usize) -> usize {
        let whole = if value.is_nan() { 0.0 } else { value.trunc() };
        whole.max(0.0).min(most as f64) as usize
    }

    // @end-helper
    // @helper truthy
    /// ECMAScript ToBoolean for numbers: false for both zeros and NaN.
    pub(super) fn truthy(value: f64) -> bool {
        value != 0.0 && !value.is_nan()
    }

    // @end-helper
    // @helper int_not
    pub(super) fn not(value: f64) -> f64 {
        f64::from(!to_int32(value))
    }

    // @end-helper
    // @helper number_text
    /// ECMAScript Number::toString(10) as UTF-16. Rust's `{:e}` gives the shortest digits that
    /// round-trip (the closest such when several qualify), which is the digit string ECMAScript
    /// requires; only the layout below differs.
    /// ECMAScript picks the even last digit when the value lies exactly halfway between two
    /// shortest candidates; Rust may pick the odd one. Only long digit strings can tie, so the
    /// exact expansion (at most 767 significant digits) is checked only for those.
    fn even_tie(value: f64, digits: &mut ::std::string::String, exponent: i32) {
        let last = digits.as_bytes()[digits.len() - 1] - b'0';
        if digits.len() < 15 || last & 1 == 0 {
            return;
        }
        let exact = ::std::format!("{value:.800e}");
        let (exact, exact_exponent) = exact.split_once('e').expect("LowerExp writes an exponent");
        if exact_exponent.parse::<i32>().ok() != Some(exponent) {
            return;
        }
        let exact: ::std::string::String = exact.chars().filter(|c| *c != '.').collect();
        let exact = exact.trim_end_matches('0');
        let prefix = &digits[..digits.len() - 1];
        for neighbour in [last.wrapping_sub(1), last + 1] {
            if neighbour > 9 {
                continue;
            }
            let low = neighbour.min(last);
            if exact == ::std::format!("{prefix}{low}5") {
                let candidate = ::std::format!("{prefix}{neighbour}");
                let parsed: f64 = ::std::format!("{}.{}e{exponent}", &candidate[..1], &candidate[1..])
                    .parse()
                    .expect("digits parse as a number");
                if parsed == value {
                    *digits = candidate;
                }
                return;
            }
        }
    }

    /// The shortest round-tripping decimal digits of a finite nonzero `|value|` and the decimal
    /// exponent of the first digit.
    fn shortest(value: f64) -> (::std::string::String, i32) {
        let scientific = ::std::format!("{:e}", value.abs());
        let (mantissa, exponent) = scientific
            .split_once('e')
            .expect("LowerExp always writes an exponent");
        let mut digits: ::std::string::String = mantissa.chars().filter(|c| *c != '.').collect();
        let exponent: i32 = exponent.parse().expect("LowerExp writes a decimal exponent");
        even_tie(value.abs(), &mut digits, exponent);
        (digits, exponent)
    }

    pub(super) fn number_text(value: f64) -> ::std::vec::Vec<u16> {
        let text = if value.is_nan() {
            ::std::string::String::from("NaN")
        } else if value == 0.0 {
            ::std::string::String::from("0")
        } else if value.is_infinite() {
            ::std::string::String::from(if value > 0.0 { "Infinity" } else { "-Infinity" })
        } else {
            let (digits, exponent) = shortest(value);
            let k = digits.len() as i32;
            let n = exponent + 1;
            let body = if k <= n && n <= 21 {
                digits + &"0".repeat((n - k) as usize)
            } else if 0 < n && n <= 21 {
                ::std::format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
            } else if -6 < n && n <= 0 {
                ::std::format!("0.{}{digits}", "0".repeat((-n) as usize))
            } else {
                let sign = if n - 1 < 0 { '-' } else { '+' };
                let (first, rest) = digits.split_at(1);
                let point = if rest.is_empty() { "" } else { "." };
                ::std::format!("{first}{point}{rest}e{sign}{}", (n - 1).abs())
            };
            if value < 0.0 { ::std::format!("-{body}") } else { body }
        };
        text.encode_utf16().collect()
    }

    // @end-helper
    // @helper safe_integer
    pub(super) fn safe_integer(value: f64) -> bool {
        value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0
    }

    // @end-helper
    // @helper same_value
    /// `Object.is` of numbers (SameValue): NaN is itself, and +0 is not -0.
    pub(super) fn same_value(left: f64, right: f64) -> bool {
        if left.is_nan() {
            right.is_nan()
        } else {
            left == right && left.is_sign_negative() == right.is_sign_negative()
        }
    }

    // @end-helper
    // @helper round
    /// `Math.round`: a half goes up, and what rounds to zero from below is -0.
    pub(super) fn round(value: f64) -> f64 {
        if !value.is_finite() || value == 0.0 {
            value
        } else if (-0.5..0.0).contains(&value) {
            -0.0
        } else {
            // (Adding 0.5 first would round the sum.)
            let floor = value.floor();
            if value - floor < 0.5 { floor } else { floor + 1.0 }
        }
    }

    // @end-helper
    // @helper max
    /// `Math.max`: NaN if any value is NaN, and 0 is more than -0. (`f64::max` ignores NaN.)
    #[inline]
    pub(super) fn max(values: impl IntoIterator<Item = f64>) -> f64 {
        values.into_iter().fold(f64::NEG_INFINITY, |result, value| {
            if result.is_nan() || value.is_nan() {
                f64::NAN
            } else if value > result
                || (value == 0.0 && result == 0.0 && value.is_sign_positive())
            {
                value
            } else {
                result
            }
        })
    }

    // @end-helper
    // @helper min
    /// `Math.min`: NaN if any value is NaN, and -0 is less than 0. (`f64::min` ignores NaN.)
    #[inline]
    pub(super) fn min(values: impl IntoIterator<Item = f64>) -> f64 {
        values.into_iter().fold(f64::INFINITY, |result, value| {
            if result.is_nan() || value.is_nan() {
                f64::NAN
            } else if value < result
                || (value == 0.0 && result == 0.0 && value.is_sign_negative())
            {
                value
            } else {
                result
            }
        })
    }

    // @end-helper
    // @helper increment
    /// `i++` / `i--` (the old value) and `++i` / `--i` (the new value) as expressions.
    pub(super) fn increment(place: &mut f64, delta: f64, prefix: bool) -> f64 {
        let old = *place;
        *place = old + delta;
        if prefix { *place } else { old }
    }

    // @end-helper
    // @helper number_digits
    /// ToIntegerOrInfinity of a digits argument.
    fn digits_argument(digits: f64) -> f64 {
        if digits.is_nan() { 0.0 } else { digits.trunc() }
    }

    /// The exact decimal expansion of a finite nonzero `|value|` (at most 767 significant
    /// digits, as ASCII) and the decimal exponent of its first digit.
    fn exact_digits(value: f64) -> (::std::vec::Vec<u8>, i32) {
        let exact = ::std::format!("{:.800e}", value.abs());
        let (mantissa, exponent) = exact.split_once('e').expect("LowerExp writes an exponent");
        let exponent: i32 = exponent.parse().expect("LowerExp writes a decimal exponent");
        (mantissa.bytes().filter(|b| *b != b'.').collect(), exponent)
    }

    /// The first `count` digits of an exact expansion rounded as toFixed, toExponential and
    /// toPrecision require: of two equally close results, the larger. Since the expansion is
    /// exact, the first digit dropped alone decides. A carry out of the first digit gives one
    /// more digit (a one followed by `count` zeros) and raises the exponent.
    fn round_digits(all: &[u8], mut exponent: i32, count: i32) -> (::std::vec::Vec<u8>, i32) {
        if count < 0 {
            return (::std::vec::Vec::new(), exponent);
        }
        let count = count as usize;
        let mut digits = all[..count.min(all.len())].to_vec();
        digits.resize(count, b'0');
        if all.get(count).is_some_and(|next| *next >= b'5') {
            let mut position = count;
            loop {
                if position == 0 {
                    digits.insert(0, b'1');
                    exponent += 1;
                    break;
                }
                position -= 1;
                if digits[position] == b'9' {
                    digits[position] = b'0';
                } else {
                    digits[position] += 1;
                    break;
                }
            }
        }
        (digits, exponent)
    }

    /// `|value|` rounded to `count` significant digits, and the exponent of the first.
    fn significant_digits(value: f64, count: i32) -> (::std::vec::Vec<u8>, i32) {
        let (all, exponent) = exact_digits(value);
        let (mut digits, exponent) = round_digits(&all, exponent, count);
        digits.truncate(count as usize);
        (digits, exponent)
    }

    fn ascii(text: &str) -> ::std::vec::Vec<u16> {
        text.encode_utf16().collect()
    }

    // @end-helper
    // @helper number_fixed
    /// `Number.prototype.toFixed`; `None` is the RangeError of digits outside 0..=100.
    pub(super) fn number_fixed(value: f64, digits: f64) -> ::core::option::Option<::std::vec::Vec<u16>> {
        let digits = digits_argument(digits);
        if !(0.0..=100.0).contains(&digits) {
            return ::core::option::Option::None;
        }
        if !value.is_finite() || value.abs() >= 1e21 {
            return ::core::option::Option::Some(number_text(value));
        }
        let fraction = digits as i32;
        let mut text = ::std::string::String::new();
        if value < 0.0 {
            text.push('-');
        }
        // The integer n closest to |value| * 10^fraction, as decimal digits: the expansion
        // rounded at the place of 10^-fraction.
        let mut n = if value == 0.0 {
            ::std::vec::Vec::new()
        } else {
            let (all, exponent) = exact_digits(value);
            round_digits(&all, exponent, exponent + 1 + fraction).0
        };
        while n.len() <= fraction as usize {
            n.insert(0, b'0');
        }
        let point = n.len() - fraction as usize;
        text.push_str(::core::str::from_utf8(&n[..point]).expect("ASCII digits"));
        if fraction > 0 {
            text.push('.');
            text.push_str(::core::str::from_utf8(&n[point..]).expect("ASCII digits"));
        }
        ::core::option::Option::Some(ascii(&text))
    }

    // @end-helper
    // @helper number_exponential
    /// `Number.prototype.toExponential`; `digits` is `None` for an omitted argument (as many
    /// digits as needed). `None` is the RangeError of digits outside 0..=100.
    pub(super) fn number_exponential(
        value: f64,
        digits: ::core::option::Option<f64>,
    ) -> ::core::option::Option<::std::vec::Vec<u16>> {
        let digits = digits.map(digits_argument);
        if !value.is_finite() {
            return ::core::option::Option::Some(number_text(value));
        }
        if digits.is_some_and(|digits| !(0.0..=100.0).contains(&digits)) {
            return ::core::option::Option::None;
        }
        let (kept, exponent) = match digits {
            _ if value == 0.0 => (::std::vec![b'0'; digits.map_or(1, |digits| digits as usize + 1)], 0),
            ::core::option::Option::Some(digits) => significant_digits(value, digits as i32 + 1),
            ::core::option::Option::None => {
                let (digits, exponent) = shortest(value);
                (digits.into_bytes(), exponent)
            }
        };
        let mut text = ::std::string::String::new();
        if value < 0.0 {
            text.push('-');
        }
        text.push(kept[0] as char);
        if kept.len() > 1 {
            text.push('.');
            text.push_str(::core::str::from_utf8(&kept[1..]).expect("ASCII digits"));
        }
        text.push_str(&::std::format!("e{}{}", if exponent < 0 { '-' } else { '+' }, exponent.abs()));
        ::core::option::Option::Some(ascii(&text))
    }

    // @end-helper
    // @helper number_precision
    /// `Number.prototype.toPrecision` with a precision argument; `None` is the RangeError of a
    /// precision outside 1..=100.
    pub(super) fn number_precision(value: f64, precision: f64) -> ::core::option::Option<::std::vec::Vec<u16>> {
        let precision = digits_argument(precision);
        if !value.is_finite() {
            return ::core::option::Option::Some(number_text(value));
        }
        if !(1.0..=100.0).contains(&precision) {
            return ::core::option::Option::None;
        }
        let p = precision as i32;
        let (kept, exponent) = if value == 0.0 {
            (::std::vec![b'0'; p as usize], 0)
        } else {
            significant_digits(value, p)
        };
        let digits = ::core::str::from_utf8(&kept).expect("ASCII digits");
        let mut text = ::std::string::String::new();
        if value < 0.0 {
            text.push('-');
        }
        if exponent < -6 || exponent >= p {
            text.push_str(&digits[..1]);
            if p > 1 {
                text.push('.');
                text.push_str(&digits[1..]);
            }
            text.push_str(&::std::format!("e{}{}", if exponent < 0 { '-' } else { '+' }, exponent.abs()));
        } else if exponent == p - 1 {
            text.push_str(digits);
        } else if exponent >= 0 {
            let point = exponent as usize + 1;
            text.push_str(&::std::format!("{}.{}", &digits[..point], &digits[point..]));
        } else {
            text.push_str(&::std::format!("0.{}{digits}", "0".repeat((-(exponent + 1)) as usize)));
        }
        ::core::option::Option::Some(ascii(&text))
    }

    // @end-helper
}
