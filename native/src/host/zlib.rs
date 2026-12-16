/// `node:zlib`: synchronous decompression (`inflateSync`, `inflateRawSync`, `gunzipSync`,
/// `unzipSync`) and `crc32`, embedded in generated code that uses them (see
/// docs/language/host-apis.md).
///
/// Decompressed bytes are defined by the input, so any correct inflater produces Node.js's.
/// Errors are zlib's own messages (zlib-rs ports zlib's inflate, through flate2), decided as
/// Node.js decides them: a stream that ends early is `unexpected end of file`, a stream that needs
/// a dictionary `Missing dictionary`, and `gunzipSync` decodes further gzip members unless the
/// bytes after one start with a zero byte. Compression is not provided (see the docs).
pub mod __tsr_host_zlib {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use super::__tsr_host_node_buffer::{self as buffer, Buffer};
    use ::std::vec::Vec;

    fn failure(message: &str) -> Error {
        Error::new("Error", message.encode_utf16().collect())
    }

    // @helper host_zlib_inflate
    /// Modes, as the front end numbers them.
    const INFLATE: u32 = 0;
    const INFLATE_RAW: u32 = 1;
    const GUNZIP: u32 = 2;
    const UNZIP: u32 = 3;

    fn decoder(mode: u32) -> ::flate2::Decompress {
        match mode {
            INFLATE => ::flate2::Decompress::new(true),
            INFLATE_RAW => ::flate2::Decompress::new(false),
            _ => ::flate2::Decompress::new_gzip(15),
        }
    }

    /// `inflateSync(data)` and the other decompressions of a whole input.
    pub fn decompress(mode: u32, input: &[u8]) -> Result<Buffer, Error> {
        // `unzipSync` decodes gzip when the input starts with its magic bytes, else zlib.
        let mode = match mode {
            UNZIP if input.starts_with(&[0x1F, 0x8B]) => GUNZIP,
            UNZIP => INFLATE,
            mode => mode,
        };
        let mut inflater = decoder(mode);
        let mut rest = input;
        let mut out: Vec<u8> = Vec::new();
        loop {
            if out.capacity() - out.len() < 16_384 {
                out.reserve(out.len().max(16_384));
            }
            let read = inflater.total_in();
            let status = inflater
                .decompress_vec(rest, &mut out, ::flate2::FlushDecompress::Finish)
                .map_err(|error| {
                    if error.needs_dictionary().is_some() {
                        failure("Missing dictionary")
                    } else {
                        failure(error.message().unwrap_or("Zlib error"))
                    }
                })?;
            let consumed = usize::try_from(inflater.total_in() - read).expect("a consumed length");
            rest = &rest[consumed..];
            if status == ::flate2::Status::StreamEnd {
                // Another gzip member, unless the rest is padding that starts with a zero byte.
                if mode == GUNZIP && rest.first().is_some_and(|&byte| byte != 0) {
                    inflater = decoder(GUNZIP);
                    continue;
                }
                break;
            }
            // Without the end of the stream, output room left means the input ran out.
            if out.len() < out.capacity() {
                return Err(failure("unexpected end of file"));
            }
        }
        Ok(buffer::from_bytes(out))
    }
    // @end-helper

    /// The UTF-8 bytes of a string (a lone surrogate is U+FFFD).
    pub fn utf8(text: &[u16]) -> Vec<u8> {
        ::std::string::String::from_utf16_lossy(text).into_bytes()
    }

    fn received(value: f64) -> ::std::string::String {
        if value.is_nan() {
            return "NaN".into();
        }
        if value.is_infinite() {
            return if value < 0.0 { "-Infinity" } else { "Infinity" }.into();
        }
        let mut text = if value.abs() >= 1e21 {
            ::std::format!("{value:e}").replace('e', "e+")
        } else if value != 0.0 && value.abs() < 1e-6 {
            ::std::format!("{value:e}")
        } else {
            value.to_string()
        };
        if value.abs() > 4_294_967_296.0 && value.fract() == 0.0 {
            let start = usize::from(text.starts_with('-'));
            let mut i = text.len();
            while i > start + 3 {
                i -= 3;
                text.insert(i, '_');
            }
        }
        text
    }

    /// `crc32(data, value)`: the CRC-32 of the bytes, continuing from `value`.
    pub fn crc32(data: &[u8], value: f64) -> Result<f64, Error> {
        if value.fract() != 0.0 || value.is_nan() || value.is_infinite() {
            return Err(Error::new(
                "RangeError",
                ::std::format!(
                    "The value of \"value\" is out of range. It must be an integer. Received {}",
                    received(value)
                )
                .encode_utf16()
                .collect(),
            ));
        }
        if !(0.0..=4_294_967_295.0).contains(&value) {
            return Err(Error::new(
                "RangeError",
                ::std::format!(
                    "The value of \"value\" is out of range. It must be >= 0 && <= 4294967295. Received {}",
                    received(value)
                )
                .encode_utf16()
                .collect(),
            ));
        }
        let mut crc = !(value as u32);
        for &byte in data {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    (crc >> 1) ^ 0xEDB8_8320
                } else {
                    crc >> 1
                };
            }
        }
        Ok(f64::from(!crc))
    }
}
