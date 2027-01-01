// Part of the ts-to-rust runtime that text_stats.rs uses; converting the program again replaces it.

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
    let exponent: i32 = exponent
        .parse()
        .expect("LowerExp writes a decimal exponent");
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
        if value < 0.0 {
            ::std::format!("-{body}")
        } else {
            body
        }
    };
    text.encode_utf16().collect()
}

/// `Math.round`: a half goes up, and what rounds to zero from below is -0.
pub(super) fn round(value: f64) -> f64 {
    if !value.is_finite() || value == 0.0 {
        value
    } else if (-0.5..0.0).contains(&value) {
        -0.0
    } else {
        // (Adding 0.5 first would round the sum.)
        let floor = value.floor();
        if value - floor < 0.5 {
            floor
        } else {
            floor + 1.0
        }
    }
}

/// `Math.max`: NaN if any value is NaN, and 0 is more than -0. (`f64::max` ignores NaN.)
#[inline]
pub(super) fn max(values: impl IntoIterator<Item = f64>) -> f64 {
    values.into_iter().fold(f64::NEG_INFINITY, |result, value| {
        if result.is_nan() || value.is_nan() {
            f64::NAN
        } else if value > result || (value == 0.0 && result == 0.0 && value.is_sign_positive()) {
            value
        } else {
            result
        }
    })
}
