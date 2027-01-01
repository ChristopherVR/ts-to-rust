// Part of the ts-to-rust runtime that mandelbrot.rs uses; converting the program again replaces it.

/// ECMAScript ToUint8: the integer part modulo 2^8 (NaN and infinities are 0).
pub(super) fn to_u8(value: f64) -> u8 {
    if value.is_finite() {
        value.trunc().rem_euclid(256.0) as u8
    } else {
        0
    }
}

/// ToIndex truncates toward zero. Keep the original number for the exception.
pub(super) fn zeroed<T: ::core::clone::Clone + ::core::default::Default>(
    value: f64,
) -> ::core::result::Result<::std::vec::Vec<T>, ::core::option::Option<f64>> {
    let length = if value.is_nan() { 0.0 } else { value.trunc() };
    if !(0.0..=9_007_199_254_740_991.0).contains(&length) {
        return Err(Some(value));
    }
    let mut items = ::std::vec::Vec::new();
    let size =
        <usize as ::core::convert::TryFrom<u64>>::try_from(length as u64).map_err(|_| None)?;
    items.try_reserve_exact(size).map_err(|_| None)?;
    items.resize(size, T::default());
    Ok(items)
}

pub(super) fn zeroed_or_panic<T: ::core::clone::Clone + ::core::default::Default>(
    value: f64,
    buffer: bool,
) -> ::std::vec::Vec<T> {
    zeroed(value).unwrap_or_else(|reason| match reason {
        Some(_) if buffer => {
            super::__tsr_uncaught::fail(format_args!("RangeError: Invalid array buffer length"))
        }
        Some(n) => {
            super::__tsr_uncaught::fail(format_args!("RangeError: Invalid typed array length: {n}"))
        }
        None => {
            super::__tsr_uncaught::fail(format_args!("RangeError: Array buffer allocation failed"))
        }
    })
}

/// A typed array element write: only an integral index inside the array names an element;
/// any other index writes nothing. Negative zero is index 0.
pub(super) fn set<T>(items: &mut [T], index: f64, value: T) {
    if index >= 0.0 && index.fract() == 0.0 && index < items.len() as f64 {
        items[index as usize] = value;
    }
}
