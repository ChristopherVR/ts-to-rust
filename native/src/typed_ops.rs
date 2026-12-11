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
    /// `new Uint8Array(length)`: ECMAScript ToIndex, zero-filled. A length that is negative or
    /// beyond 2^53 - 1, or that cannot be allocated, is a RangeError (a panic here).
    pub(super) fn zeroed<T: ::core::clone::Clone + ::core::default::Default>(
        length: f64,
    ) -> ::std::vec::Vec<T> {
        zeroed_as(length, false)
    }

    /// `new ArrayBuffer(length)` (`buffer`) or `new Uint8Array(length)`: the RangeError names
    /// what is made.
    pub(super) fn zeroed_as<T: ::core::clone::Clone + ::core::default::Default>(
        length: f64,
        buffer: bool,
    ) -> ::std::vec::Vec<T> {
        let length = if length.is_nan() { 0.0 } else { length.trunc() };
        if !(0.0..=9_007_199_254_740_991.0).contains(&length) {
            if buffer {
                ::core::panic!("RangeError: Invalid array buffer length");
            }
            ::core::panic!("RangeError: Invalid typed array length: {length}");
        }
        let mut items = ::std::vec::Vec::new();
        if items.try_reserve_exact(length as usize).is_err() {
            ::core::panic!("RangeError: Array buffer allocation failed");
        }
        items.resize(length as usize, T::default());
        items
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
    /// source that does not fit, is a RangeError (a panic here).
    pub(super) fn copy<T: ::core::marker::Copy>(target: &mut [T], source: &[T], offset: f64) {
        let offset = if offset.is_nan() { 0.0 } else { offset.trunc() };
        if offset < 0.0 {
            ::core::panic!("RangeError: offset is out of bounds");
        }
        if offset + source.len() as f64 > target.len() as f64 {
            ::core::panic!("RangeError: offset is out of bounds");
        }
        let start = offset as usize;
        target[start..start + source.len()].copy_from_slice(source);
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
    // @helper bigint_from
    /// `BigInt(number)`: a RangeError (a panic here) unless the number is an integer; integers
    /// beyond the range of `i128` are unsupported (a panic).
    pub(super) fn bigint(value: f64) -> i128 {
        if !value.is_finite() || value.fract() != 0.0 {
            ::core::panic!("RangeError: The number {value} cannot be converted to a BigInt because it is not an integer");
        }
        if value.abs() >= 170_141_183_460_469_231_731_687_303_715_884_105_728.0 {
            ::core::panic!("BigInt value outside the supported 128-bit range");
        }
        value as i128
    }

    // @end-helper
    // @helper bigint_add
    /// Checked `bigint` arithmetic: JavaScript's results are exact, so a result beyond `i128`
    /// panics instead of wrapping.
    pub(super) fn add(left: i128, right: i128) -> i128 {
        left.checked_add(right)
            .unwrap_or_else(|| ::core::panic!("BigInt value outside the supported 128-bit range"))
    }

    // @end-helper
    // @helper bigint_sub
    pub(super) fn sub(left: i128, right: i128) -> i128 {
        left.checked_sub(right)
            .unwrap_or_else(|| ::core::panic!("BigInt value outside the supported 128-bit range"))
    }

    // @end-helper
    // @helper bigint_mul
    pub(super) fn mul(left: i128, right: i128) -> i128 {
        left.checked_mul(right)
            .unwrap_or_else(|| ::core::panic!("BigInt value outside the supported 128-bit range"))
    }

    // @end-helper
    // @helper bigint_div
    /// Truncating division; division by zero is a RangeError (a panic here).
    pub(super) fn div(left: i128, right: i128) -> i128 {
        if right == 0 {
            ::core::panic!("RangeError: Division by zero");
        }
        left.checked_div(right)
            .unwrap_or_else(|| ::core::panic!("BigInt value outside the supported 128-bit range"))
    }

    // @end-helper
    // @helper bigint_rem
    /// The remainder takes the sign of the dividend, as Rust's does.
    pub(super) fn rem(left: i128, right: i128) -> i128 {
        if right == 0 {
            ::core::panic!("RangeError: Division by zero");
        }
        left.checked_rem(right).unwrap_or(0)
    }

    // @end-helper
}
