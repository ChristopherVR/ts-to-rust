pub mod __tsr_data_view {
    use ::core::fmt::{self, Display, Formatter};

    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    pub enum ReadError {
        DataViewRange,
    // @helper data_view_malformed_text
        MalformedText,
    // @end-helper
    }

    impl Display for ReadError {
        fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
            f.write_str(match self {
                Self::DataViewRange => "Offset is outside the DataView",
    // @helper data_view_malformed_text
                Self::MalformedText => "Malformed text for the declared encoding",
    // @end-helper
            })
        }
    }

    impl ::std::error::Error for ReadError {}

    // @helper data_view_read
    pub(super) fn read<const N: usize>(
        bytes: &[u8],
        index: f64,
        little: bool,
        signed: bool,
    ) -> Result<f64, ReadError> {
        let index = if index.is_nan() { 0.0 } else { index.trunc() };
        if !(0.0..=9_007_199_254_740_991.0).contains(&index) {
            return Err(ReadError::DataViewRange);
        }
        let offset = index as usize;
        let input = bytes
            .get(offset..)
            .and_then(|rest| rest.first_chunk::<N>())
            .ok_or(ReadError::DataViewRange)?;
        let mut aligned = [0_u8; 4];
        if little {
            for (out, byte) in aligned.iter_mut().rev().zip(input) {
                *out = *byte;
            }
        } else {
            aligned[4 - N..].copy_from_slice(input);
        }
        let raw = u32::from_be_bytes(aligned);
        if signed {
            let shift = (4 - N) * 8;
            Ok(f64::from(((raw << shift) as i32) >> shift))
        } else {
            Ok(f64::from(raw))
        }
    }
    // @end-helper
    // @helper data_view_write
    /// A DataView integer write of the low `N` bytes of `value`: the offset is ToIndex, and a
    /// write outside the bytes is a range error.
    pub(super) fn write<const N: usize>(
        bytes: &mut [u8],
        index: f64,
        value: u64,
        little: bool,
    ) -> Result<(), ReadError> {
        let index = if index.is_nan() { 0.0 } else { index.trunc() };
        if !(0.0..=9_007_199_254_740_991.0).contains(&index) {
            return Err(ReadError::DataViewRange);
        }
        let offset = index as usize;
        let output = bytes
            .get_mut(offset..)
            .and_then(|rest| rest.first_chunk_mut::<N>())
            .ok_or(ReadError::DataViewRange)?;
        let raw = value.to_be_bytes();
        let raw = &raw[8 - N..];
        if little {
            for (out, byte) in output.iter_mut().zip(raw.iter().rev()) {
                *out = *byte;
            }
        } else {
            output.copy_from_slice(raw);
        }
        Ok(())
    }
    // @end-helper
    // @helper data_view_read_float
    /// A DataView `getFloat32` or `getFloat64`: the offset is ToIndex, and a read outside the
    /// bytes is a range error.
    pub(super) fn read_float<const N: usize>(
        bytes: &[u8],
        index: f64,
        little: bool,
    ) -> Result<f64, ReadError> {
        let index = if index.is_nan() { 0.0 } else { index.trunc() };
        if !(0.0..=9_007_199_254_740_991.0).contains(&index) {
            return Err(ReadError::DataViewRange);
        }
        let offset = index as usize;
        let input = bytes
            .get(offset..)
            .and_then(|rest| rest.first_chunk::<N>())
            .ok_or(ReadError::DataViewRange)?;
        let mut raw = [0_u8; 8];
        raw[8 - N..].copy_from_slice(input);
        if little {
            raw[8 - N..].reverse();
        }
        let bits = u64::from_be_bytes(raw);
        Ok(if N == 4 {
            let single = f32::from_bits(bits as u32);
            if single.is_nan() {
                // A float32 NaN widens as the hardware widens it (and V8 with it): the sign,
                // the payload in the top bits, quieted.
                let bits = bits as u32;
                f64::from_bits(
                    (u64::from(bits >> 31) << 63)
                        | 0x7FF8_0000_0000_0000
                        | (u64::from(bits & 0x003F_FFFF) << 29),
                )
            } else {
                f64::from(single)
            }
        } else {
            f64::from_bits(bits)
        })
    }
    // @end-helper
    // @helper data_view_float_bits
    /// The IEEE 754 bits a DataView `setFloat32` (rounded to nearest, ties to even) or
    /// `setFloat64` writes. V8 writes a NaN's own bits (it does not canonicalize them), so a
    /// NaN keeps its sign and payload: `setFloat64` writes them as they are, and `setFloat32`
    /// narrows them as the hardware does (the sign, the top 22 payload bits, quieted).
    pub(super) fn float_bits<const N: usize>(value: f64) -> u64 {
        let bits = value.to_bits();
        if N == 8 {
            bits
        } else if value.is_nan() {
            ((bits >> 32) & 0x8000_0000) | 0x7FC0_0000 | ((bits >> 29) & 0x003F_FFFF)
        } else {
            u64::from((value as f32).to_bits())
        }
    }
    // @end-helper
    // @helper data_view_bits
    /// ECMAScript ToUint32 of a number written by a DataView integer setter.
    pub(super) fn bits(value: f64) -> u64 {
        if value.is_finite() {
            value.trunc().rem_euclid(4_294_967_296.0) as u64
        } else {
            0
        }
    }
    // @end-helper
}
