pub mod __tsr_decode_text {
    // @helper fatal_decode
    use ::core::fmt::{self, Display, Formatter};
    // @end-helper
    use ::std::vec::Vec;

    // @helper fatal_decode
    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    pub struct TextDecodeError;

    impl Display for TextDecodeError {
        fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
            f.write_str("Malformed text for the declared encoding")
        }
    }

    impl ::std::error::Error for TextDecodeError {}

    // @end-helper
    pub(super) struct Encoding {
        bom: &'static [u8],
        utf16_little_endian: Option<bool>,
    }

    impl Encoding {
        // @helper UTF8
        pub(super) const UTF8: Self = Self {
            bom: &[0xef, 0xbb, 0xbf],
            utf16_little_endian: None,
        };
        // @end-helper
        // @helper UTF16_LE
        pub(super) const UTF16_LE: Self = Self {
            bom: &[0xff, 0xfe],
            utf16_little_endian: Some(true),
        };
        // @end-helper
        // @helper UTF16_BE
        pub(super) const UTF16_BE: Self = Self {
            bom: &[0xfe, 0xff],
            utf16_little_endian: Some(false),
        };
        // @end-helper

        fn input<'a>(&self, bytes: &'a [u8], keep_bom: bool) -> &'a [u8] {
            if keep_bom { bytes } else { bytes.strip_prefix(self.bom).unwrap_or(bytes) }
        }

        fn unit(&self, bytes: [u8; 2]) -> u16 {
            if self.utf16_little_endian == Some(true) {
                u16::from_le_bytes(bytes)
            } else {
                u16::from_be_bytes(bytes)
            }
        }
    }

    // @helper fatal_decode
    pub(super) fn fatal(
        bytes: &[u8],
        encoding: Encoding,
        keep_bom: bool,
    ) -> Result<Vec<u16>, TextDecodeError> {
        let bytes = encoding.input(bytes, keep_bom);
        if encoding.utf16_little_endian.is_none() {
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

    // @end-helper
    // @helper replacement_decode
    pub(super) fn replacement(bytes: &[u8], encoding: Encoding, keep_bom: bool) -> Vec<u16> {
        let bytes = encoding.input(bytes, keep_bom);
        if encoding.utf16_little_endian.is_none() {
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
    // @end-helper
}
