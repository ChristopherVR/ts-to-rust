#[allow(dead_code)]
pub mod __tsr_decode_text {
    use ::core::fmt::{self, Display, Formatter};
    use ::std::vec::Vec;

    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    pub struct TextDecodeError;

    impl Display for TextDecodeError {
        fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
            f.write_str("Malformed text for the declared encoding")
        }
    }

    impl ::std::error::Error for TextDecodeError {}

    #[derive(Clone, Copy, PartialEq, Eq)]
    pub(super) enum Encoding {
        Utf8,
        Utf16Le,
        Utf16Be,
    }

    impl Encoding {
        fn input(self, bytes: &[u8], keep_bom: bool) -> &[u8] {
            if keep_bom {
                return bytes;
            }
            let bom: &[u8] = match self {
                Self::Utf8 => &[0xef, 0xbb, 0xbf],
                Self::Utf16Le => &[0xff, 0xfe],
                Self::Utf16Be => &[0xfe, 0xff],
            };
            bytes.strip_prefix(bom).unwrap_or(bytes)
        }

        fn unit(self, bytes: [u8; 2]) -> u16 {
            if self == Self::Utf16Le {
                u16::from_le_bytes(bytes)
            } else {
                u16::from_be_bytes(bytes)
            }
        }
    }

    pub(super) fn fatal(
        bytes: &[u8],
        encoding: Encoding,
        keep_bom: bool,
    ) -> Result<Vec<u16>, TextDecodeError> {
        let bytes = encoding.input(bytes, keep_bom);
        if encoding == Encoding::Utf8 {
            return ::core::str::from_utf8(bytes)
                .map(|text| text.encode_utf16().collect())
                .map_err(|_| TextDecodeError);
        }
        let (pairs, remainder) = bytes.as_chunks::<2>();
        if !remainder.is_empty() {
            return Err(TextDecodeError);
        }
        let units: Vec<_> = pairs.iter().map(|pair| encoding.unit(*pair)).collect();
        if ::core::char::decode_utf16(units.iter().copied()).all(|unit| unit.is_ok()) {
            Ok(units)
        } else {
            Err(TextDecodeError)
        }
    }

    pub(super) fn replacement(bytes: &[u8], encoding: Encoding, keep_bom: bool) -> Vec<u16> {
        let bytes = encoding.input(bytes, keep_bom);
        if encoding == Encoding::Utf8 {
            return ::std::string::String::from_utf8_lossy(bytes)
                .encode_utf16()
                .collect();
        }

        let (pairs, remainder) = bytes.as_chunks::<2>();
        let mut output = Vec::with_capacity(bytes.len().div_ceil(2));
        let mut pending_high = None;
        for pair in pairs {
            let unit = encoding.unit(*pair);
            if let Some(high) = pending_high.take() {
                if (0xdc00..=0xdfff).contains(&unit) {
                    output.extend_from_slice(&[high, unit]);
                    continue;
                }
                output.push(0xfffd);
            }
            if (0xd800..=0xdbff).contains(&unit) {
                pending_high = Some(unit);
            } else if (0xdc00..=0xdfff).contains(&unit) {
                output.push(0xfffd);
            } else {
                output.push(unit);
            }
        }
        // WHATWG replacement consumes a pending high surrogate and a final odd byte together.
        if !remainder.is_empty() || pending_high.is_some() {
            output.push(0xfffd);
        }
        output
    }
}
