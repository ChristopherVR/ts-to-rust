mod __tsr_int_ops {
    // @helper uint32
    /// ECMAScript ToUint32: NaN and infinities become zero, other values truncate toward zero
    /// and wrap modulo 2^32. `rem_euclid` on binary64 is exact, so no precision is lost.
    fn to_uint32(value: f64) -> u32 {
        if !value.is_finite() {
            return 0;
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
}
