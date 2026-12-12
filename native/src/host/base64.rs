/// `atob` and `btoa`, embedded in generated code that uses them (see docs/language/host-apis.md).
///
/// HTML's forgiving-base64 decode and base64 encode over strings of Latin-1 code units, with
/// Node.js's `InvalidCharacterError` messages. Std only.
pub mod __tsr_host_base64 {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::vec::Vec;

    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    fn invalid(message: &str) -> Error {
        Error::dom_exception("InvalidCharacterError", message.encode_utf16().collect())
    }

    /// `btoa(data)`: the base64 encoding of a string of code units up to U+00FF.
    pub fn btoa(data: &[u16]) -> Result<Vec<u16>, Error> {
        let mut bytes = Vec::with_capacity(data.len());
        for &unit in data {
            bytes.push(u8::try_from(unit).map_err(|_| invalid("Invalid character"))?);
        }
        let mut out = Vec::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let b = [
                chunk[0],
                chunk.get(1).copied().unwrap_or(0),
                chunk.get(2).copied().unwrap_or(0),
            ];
            let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
            for (index, shift) in [18, 12, 6, 0].into_iter().enumerate() {
                out.push(if index <= chunk.len() {
                    u16::from(ALPHABET[((n >> shift) & 63) as usize])
                } else {
                    u16::from(b'=')
                });
            }
        }
        Ok(out)
    }

    fn sextet(unit: u16) -> Option<u32> {
        Some(match unit {
            0x41..=0x5A => u32::from(unit) - 0x41,
            0x61..=0x7A => u32::from(unit) - 0x61 + 26,
            0x30..=0x39 => u32::from(unit) - 0x30 + 52,
            0x2B => 62,
            0x2F => 63,
            _ => return None,
        })
    }

    /// `atob(data)`: forgiving-base64 decode. ASCII whitespace is ignored, padding is optional
    /// but must be complete when present, and leftover bits are dropped.
    pub fn atob(data: &[u16]) -> Result<Vec<u16>, Error> {
        let kept: Vec<u16> = data
            .iter()
            .copied()
            .filter(|unit| !matches!(unit, 0x09 | 0x0A | 0x0C | 0x0D | 0x20))
            .collect();
        let padding = kept.iter().rev().take_while(|&&unit| unit == 0x3D).count();
        let body = &kept[..kept.len() - padding];
        if body.iter().any(|&unit| sextet(unit).is_none()) || padding > 2 {
            return Err(invalid("Invalid character"));
        }
        if body.len() % 4 == 1 {
            return Err(invalid(
                "The string to be decoded is not correctly encoded.",
            ));
        }
        if padding > 0 && !kept.len().is_multiple_of(4) {
            return Err(invalid("Invalid character"));
        }
        let mut out = Vec::with_capacity(body.len() / 4 * 3 + 2);
        for chunk in body.chunks(4) {
            let mut n = 0_u32;
            for &unit in chunk {
                n = (n << 6) | sextet(unit).unwrap_or(0);
            }
            n <<= 6 * (4 - chunk.len() as u32);
            for index in 0..chunk.len() - 1 {
                out.push(((n >> (16 - 8 * index)) & 0xFF) as u16);
            }
        }
        Ok(out)
    }
}
