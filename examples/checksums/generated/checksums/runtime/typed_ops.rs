// Part of the ts-to-rust runtime that checksums.rs uses; converting the program again replaces it.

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
