mod __tsr_typed_ops {
    // @helper typed_u8
    /// ECMAScript ToUint8: the integer part modulo 2^8 (NaN and infinities are 0).
    pub(super) fn to_u8(value: f64) -> u8 {
        if value.is_finite() {
            value.trunc().rem_euclid(256.0) as u8
        } else {
            0
        }
    }

    // @end-helper
    // @helper typed_u8_clamped
    /// ECMAScript ToUint8Clamp: NaN is 0, the value is clamped to 0..=255 and rounded to the
    /// nearest integer, ties to even.
    pub(super) fn to_u8_clamped(value: f64) -> u8 {
        if value.is_nan() || value <= 0.0 {
            0
        } else if value >= 255.0 {
            255
        } else {
            value.round_ties_even() as u8
        }
    }

    // @end-helper
    // @helper typed_i8
    /// ECMAScript ToInt8: the integer part modulo 2^8, reinterpreted as signed.
    pub(super) fn to_i8(value: f64) -> i8 {
        if value.is_finite() {
            value.trunc().rem_euclid(256.0) as u8 as i8
        } else {
            0
        }
    }

    // @end-helper
    // @helper typed_u16
    /// ECMAScript ToUint16: the integer part modulo 2^16 (NaN and infinities are 0).
    pub(super) fn to_u16(value: f64) -> u16 {
        if value.is_finite() {
            value.trunc().rem_euclid(65_536.0) as u16
        } else {
            0
        }
    }

    // @end-helper
    // @helper typed_i16
    /// ECMAScript ToInt16: ToUint16 reinterpreted as a signed 16-bit integer.
    pub(super) fn to_i16(value: f64) -> i16 {
        if value.is_finite() {
            value.trunc().rem_euclid(65_536.0) as u16 as i16
        } else {
            0
        }
    }

    // @end-helper
    // @helper typed_u32
    /// ECMAScript ToUint32: the integer part modulo 2^32 (NaN and infinities are 0).
    pub(super) fn to_u32(value: f64) -> u32 {
        if value.abs() < 9_223_372_036_854_775_808.0 {
            // The exact integer part; its low 32 bits are that integer modulo 2^32.
            value as i64 as u32
        } else if value.is_finite() {
            value.trunc().rem_euclid(4_294_967_296.0) as u32
        } else {
            0
        }
    }

    // @end-helper
    // @helper typed_i32
    /// ECMAScript ToInt32: ToUint32 reinterpreted as a signed 32-bit integer.
    pub(super) fn to_i32(value: f64) -> i32 {
        if value.abs() < 9_223_372_036_854_775_808.0 {
            // The exact integer part; its low 32 bits are that integer modulo 2^32.
            value as i64 as i32
        } else if value.is_finite() {
            value.trunc().rem_euclid(4_294_967_296.0) as u32 as i32
        } else {
            0
        }
    }

    // @end-helper
    // @helper typed_new
    /// ToIndex truncates toward zero. Keep the original number for the exception.
    pub(super) fn zeroed<T: ::core::clone::Clone + ::core::default::Default>(
        value: f64,
    ) -> ::core::result::Result<::std::vec::Vec<T>, ::core::option::Option<f64>> {
        let length = if value.is_nan() { 0.0 } else { value.trunc() };
        if !(0.0..=9_007_199_254_740_991.0).contains(&length) {
            return Err(Some(value));
        }
        let mut items = ::std::vec::Vec::new();
        let size = <usize as ::core::convert::TryFrom<u64>>::try_from(length as u64).map_err(|_| None)?;
        items.try_reserve_exact(size).map_err(|_| None)?;
        items.resize(size, T::default());
        Ok(items)
    }

    // @end-helper
    // @helper typed_zeroed
    pub(super) fn zeroed_or_panic<T: ::core::clone::Clone + ::core::default::Default>(
        value: f64, buffer: bool,
    ) -> ::std::vec::Vec<T> {
        zeroed(value).unwrap_or_else(|reason| match reason {
            Some(_) if buffer => super::__tsr_uncaught::fail(format_args!(
                "RangeError: Invalid array buffer length"
            )),
            Some(n) => super::__tsr_uncaught::fail(format_args!(
                "RangeError: Invalid typed array length: {n}"
            )),
            None => super::__tsr_uncaught::fail(format_args!(
                "RangeError: Array buffer allocation failed"
            )),
        })
    }

    // @end-helper
    // @helper typed_set
    /// A typed array element write: only an integral index inside the array names an element;
    /// any other index writes nothing. Negative zero is index 0.
    pub(super) fn set<T>(items: &mut [T], index: f64, value: T) {
        if index >= 0.0 && index.fract() == 0.0 && index < items.len() as f64 {
            items[index as usize] = value;
        }
    }

    // @end-helper
    // @helper typed_copy
    /// `target.set(source, offset)`: the offset is ToIntegerOrInfinity; a negative offset, or a
    /// source that does not fit, is a RangeError. Check before modifying the target.
    pub(super) fn copy<T: ::core::marker::Copy>(target: &mut [T], source: &[T], offset: f64) -> ::core::result::Result<(), ()> {
        let offset = if offset.is_nan() { 0.0 } else { offset.trunc() };
        if offset < 0.0 || offset + source.len() as f64 > target.len() as f64 {
            return Err(());
        }
        let start = offset as usize;
        target[start..start + source.len()].copy_from_slice(source);
        Ok(())
    }

    // @end-helper
    // @helper typed_fill
    /// `items.fill(value, start, end)`: relative bounds (negative counts from the end), clamped.
    pub(super) fn fill<T: ::core::marker::Copy>(items: &mut [T], value: T, start: f64, end: f64) {
        let length = items.len();
        let relative = |position: f64| {
            let position = if position.is_nan() {
                0.0
            } else {
                position.trunc()
            };
            if position < 0.0 {
                length.saturating_sub((-position).min(usize::MAX as f64) as usize)
            } else {
                (position.min(usize::MAX as f64) as usize).min(length)
            }
        };
        let start = relative(start);
        let end = relative(end).max(start);
        items[start..end].fill(value);
    }

    // @end-helper
    // @helper text_encode
    /// `TextEncoder.encode`: UTF-8 of UTF-16 code units, each unpaired surrogate as U+FFFD.
    pub(super) fn encode(units: &[u16]) -> ::std::vec::Vec<u8> {
        let mut bytes = ::std::vec::Vec::with_capacity(units.len());
        let mut buffer = [0_u8; 4];
        for decoded in ::core::char::decode_utf16(units.iter().copied()) {
            let character = decoded.unwrap_or(::core::char::REPLACEMENT_CHARACTER);
            bytes.extend_from_slice(character.encode_utf8(&mut buffer).as_bytes());
        }
        bytes
    }

    // @end-helper
}
