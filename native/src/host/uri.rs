/// `encodeURIComponent`, `encodeURI`, `decodeURIComponent` and `decodeURI`, embedded in generated
/// code that uses them (see docs/language/host-apis.md).
///
/// ECMAScript's Encode and Decode over strings of UTF-16 code units: a lone surrogate, a broken
/// escape or escapes that are not one well-formed UTF-8 sequence throw V8's
/// `URIError: URI malformed`. Std only.
pub mod __tsr_host_uri {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::vec::Vec;

    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    /// The characters `encodeURI` keeps besides `encodeURIComponent`'s, and `decodeURI` keeps
    /// escaped.
    const RESERVED: &[u8] = b";/?:@&=+$,#";

    fn malformed() -> Error {
        Error::new("URIError", "URI malformed".encode_utf16().collect())
    }

    fn unreserved(unit: u16) -> bool {
        u8::try_from(unit)
            .is_ok_and(|byte| byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte))
    }

    fn encode(text: &[u16], keep: &[u8]) -> Result<Vec<u16>, Error> {
        let mut out = Vec::with_capacity(text.len());
        let mut index = 0;
        while index < text.len() {
            let unit = text[index];
            if unreserved(unit) || u8::try_from(unit).is_ok_and(|byte| keep.contains(&byte)) {
                out.push(unit);
                index += 1;
                continue;
            }
            let code = match unit {
                0xD800..=0xDBFF => match text.get(index + 1) {
                    Some(&low @ 0xDC00..=0xDFFF) => {
                        index += 1;
                        0x10000 + ((u32::from(unit) - 0xD800) << 10) + (u32::from(low) - 0xDC00)
                    }
                    _ => return Err(malformed()),
                },
                0xDC00..=0xDFFF => return Err(malformed()),
                _ => u32::from(unit),
            };
            index += 1;
            let character = char::from_u32(code).ok_or_else(malformed)?;
            let mut bytes = [0_u8; 4];
            for &byte in character.encode_utf8(&mut bytes).as_bytes() {
                out.extend_from_slice(&[
                    u16::from(b'%'),
                    u16::from(HEX[usize::from(byte >> 4)]),
                    u16::from(HEX[usize::from(byte & 15)]),
                ]);
            }
        }
        Ok(out)
    }

    fn hex_digit(unit: u16) -> Option<u8> {
        let byte = u8::try_from(unit).ok()?;
        (byte as char).to_digit(16).map(|digit| digit as u8)
    }

    /// The byte escaped at `text[at..at + 3]` (`%XX`).
    fn escaped(text: &[u16], at: usize) -> Result<u8, Error> {
        if text.get(at) != Some(&u16::from(b'%')) {
            return Err(malformed());
        }
        match (
            text.get(at + 1).copied().and_then(hex_digit),
            text.get(at + 2).copied().and_then(hex_digit),
        ) {
            (Some(high), Some(low)) => Ok(high << 4 | low),
            _ => Err(malformed()),
        }
    }

    fn decode(text: &[u16], keep: &[u8]) -> Result<Vec<u16>, Error> {
        let mut out = Vec::with_capacity(text.len());
        let mut index = 0;
        while index < text.len() {
            if text[index] != u16::from(b'%') {
                out.push(text[index]);
                index += 1;
                continue;
            }
            let start = index;
            let lead = escaped(text, index)?;
            index += 3;
            if lead < 0x80 {
                if keep.contains(&lead) {
                    out.extend_from_slice(&text[start..index]);
                } else {
                    out.push(u16::from(lead));
                }
                continue;
            }
            let length = lead.leading_ones() as usize;
            if !(2..=4).contains(&length) {
                return Err(malformed());
            }
            let mut octets = ::std::vec![lead];
            for _ in 1..length {
                octets.push(escaped(text, index)?);
                index += 3;
            }
            let decoded = ::core::str::from_utf8(&octets).map_err(|_| malformed())?;
            let mut units = [0_u16; 2];
            for character in decoded.chars() {
                out.extend_from_slice(character.encode_utf16(&mut units));
            }
        }
        Ok(out)
    }

    /// `encodeURIComponent(text)`.
    pub fn encode_uri_component(text: &[u16]) -> Result<Vec<u16>, Error> {
        encode(text, b"")
    }

    /// `encodeURI(text)`: also keeps `;/?:@&=+$,#`.
    pub fn encode_uri(text: &[u16]) -> Result<Vec<u16>, Error> {
        encode(text, RESERVED)
    }

    /// `decodeURIComponent(text)`.
    pub fn decode_uri_component(text: &[u16]) -> Result<Vec<u16>, Error> {
        decode(text, b"")
    }

    /// `decodeURI(text)`: escapes of `;/?:@&=+$,#` stay escaped.
    pub fn decode_uri(text: &[u16]) -> Result<Vec<u16>, Error> {
        decode(text, RESERVED)
    }
}
