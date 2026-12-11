mod __tsr_int_ops {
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

    pub(super) fn number_text(value: f64) -> ::std::vec::Vec<u16> {
        let text = if value.is_nan() {
            ::std::string::String::from("NaN")
        } else if value == 0.0 {
            ::std::string::String::from("0")
        } else if value.is_infinite() {
            ::std::string::String::from(if value > 0.0 { "Infinity" } else { "-Infinity" })
        } else {
            let scientific = ::std::format!("{:e}", value.abs());
            let (mantissa, exponent) = scientific
                .split_once('e')
                .expect("LowerExp always writes an exponent");
            let mut digits: ::std::string::String =
                mantissa.chars().filter(|c| *c != '.').collect();
            let exponent: i32 = exponent.parse().expect("LowerExp writes a decimal exponent");
            even_tie(value.abs(), &mut digits, exponent);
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
    // @helper increment
    /// `i++` / `i--` (the old value) and `++i` / `--i` (the new value) as expressions.
    pub(super) fn increment(place: &mut f64, delta: f64, prefix: bool) -> f64 {
        let old = *place;
        *place = old + delta;
        if prefix { *place } else { old }
    }

    // @end-helper
}
