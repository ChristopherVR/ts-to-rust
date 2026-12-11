/// `new Uint8Array(buffer, offset, length?)` over the `ArrayBuffer` a host operation returned,
/// embedded in generated code that uses it (see docs/language/host-apis.md).
///
/// The front end allows it only where the buffer has no other reference, so the view's bytes
/// can be a copy. An offset or length outside the buffer panics with V8's `RangeError` message
/// (and fails at conversion inside a `try` block with a `catch` clause). Std only.
pub mod __tsr_host_buffer {
    #![allow(dead_code)]

    use ::std::vec::Vec;

    /// ToIndex of an argument that is in range: NaN is 0, fractions are truncated.
    fn index(value: f64) -> Option<usize> {
        let value = if value.is_nan() { 0.0 } else { value.trunc() };
        (0.0..=9_007_199_254_740_991.0)
            .contains(&value)
            .then_some(value as usize)
    }

    /// `new Uint8Array(buffer)`: the buffer's bytes.
    pub fn all(bytes: Vec<u8>) -> Vec<u8> {
        bytes
    }

    /// `new Uint8Array(buffer, offset)`.
    pub fn slice_from(mut bytes: Vec<u8>, offset: f64) -> Vec<u8> {
        match index(offset).filter(|&start| start <= bytes.len()) {
            Some(start) => bytes.split_off(start),
            None => ::std::panic!(
                "RangeError: Start offset {offset} is outside the bounds of the buffer"
            ),
        }
    }

    /// `new Uint8Array(buffer, offset, length)`.
    pub fn slice_range(bytes: Vec<u8>, offset: f64, length: f64) -> Vec<u8> {
        let rest = slice_from(bytes, offset);
        match index(length).filter(|&length| length <= rest.len()) {
            Some(length) => rest[..length].to_vec(),
            None => ::std::panic!("RangeError: Invalid typed array length: {length}"),
        }
    }
}
