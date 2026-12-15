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

        fn decode<const FATAL: bool>(&self, bytes: &[u8], keep_bom: bool) -> Option<Vec<u16>> {
            let bytes = self.input(bytes, keep_bom);
            let Some(little) = self.utf16_little_endian else {
                if bytes.is_ascii() {
                    return Some(bytes.iter().copied().map(u16::from).collect());
                }
                if FATAL {
                    return ::core::str::from_utf8(bytes).ok().map(|text| text.encode_utf16().collect());
                }
                return Some(::std::string::String::from_utf8_lossy(bytes).encode_utf16().collect());
            };

            let (pairs, remainder) = bytes.as_chunks::<2>();
            if FATAL && !remainder.is_empty() {
                return None;
            }
            // Convert in bulk so the common path can use a copy or byte swap.
            let mut out: Vec<u16> = if little {
                pairs.iter().copied().map(u16::from_le_bytes).collect()
            } else {
                pairs.iter().copied().map(u16::from_be_bytes).collect()
            };
            if ::core::char::decode_utf16(out.iter().copied()).all(|unit| unit.is_ok()) {
                if !remainder.is_empty() {
                    out.push(0xfffd);
                }
                return Some(out);
            }
            if FATAL {
                return None;
            }
            let mut i = 0;
            while i < out.len() {
                let unit = out[i];
                if unit & 0xf800 != 0xd800 {
                    i += 1;
                    continue;
                }
                let high = unit < 0xdc00;
                if high && matches!(out.get(i + 1), Some(0xdc00..=0xdfff)) {
                    i += 2;
                    continue;
                }
                out[i] = 0xfffd;
                i += 1;
                // A dangling high surrogate and an odd final byte together
                // produce only one replacement character.
                if high && i == out.len() {
                    return Some(out);
                }
            }
            if !remainder.is_empty() {
                out.push(0xfffd);
            }
            Some(out)
        }
    }

    // @helper fatal_decode
    pub(super) fn fatal(
        bytes: &[u8],
        encoding: Encoding,
        keep_bom: bool,
    ) -> Result<Vec<u16>, TextDecodeError> {
        encoding.decode::<true>(bytes, keep_bom).ok_or(TextDecodeError)
    }

    // @end-helper
    // @helper replacement_decode
    pub(super) fn replacement(bytes: &[u8], encoding: Encoding, keep_bom: bool) -> Vec<u16> {
        encoding.decode::<false>(bytes, keep_bom).expect("replacement decoding always succeeds")
    }
    // @end-helper
}
