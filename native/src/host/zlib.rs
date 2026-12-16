/// `node:zlib`: decompression (`inflateSync`, `inflateRawSync`, `gunzipSync`, `unzipSync`,
/// `brotliDecompressSync` and their callback forms) and `crc32`, embedded in generated code that
/// uses them (see docs/language/host-apis.md).
///
/// Decompressed bytes are defined by the input, so any correct inflater produces Node.js's.
/// Errors are zlib's own messages (zlib-rs ports zlib's inflate, through flate2), decided as
/// Node.js decides them: a stream that ends early is `unexpected end of file`, a stream that needs
/// a dictionary `Missing dictionary`, and `gunzipSync` decodes further gzip members unless the
/// bytes after one start with a zero byte. Brotli is brotli-decompressor's port of Google's decoder,
/// with Node.js's messages. Compression is not provided (see the docs).
pub mod __tsr_host_zlib {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use super::__tsr_host_node_buffer::{self as buffer, Buffer};
    use ::std::vec::Vec;

    fn failure(message: &str) -> Error {
        Error::new("Error", message.encode_utf16().collect())
    }

    /// Node.js's asynchronous decompressions write the whole input to a stream, which works on
    /// the thread pool in passes: each pass fills at most one 16 KiB output chunk, and once the
    /// input is used up a last pass finishes the stream (the one that reports a stream cut
    /// short). An error from the data ends it at the pass that met it; input left after the end
    /// of the stream ends it without the finishing pass. The callback runs after the last pass.
    fn passes(produced: usize, finishing: bool) -> usize {
        produced / 16_384 + 1 + usize::from(finishing)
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
        inflate(mode, input).0.map(buffer::from_bytes)
    }

    /// The decompressed bytes (or the error) and the number of passes Node.js's thread pool
    /// makes before the callback of `inflate(data, callback)` runs (see `passes`).
    pub fn inflate(mode: u32, input: &[u8]) -> (Result<Vec<u8>, Error>, usize) {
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
            let status =
                match inflater.decompress_vec(rest, &mut out, ::flate2::FlushDecompress::Finish) {
                    Ok(status) => status,
                    Err(error) => {
                        let error = if error.needs_dictionary().is_some() {
                            failure("Missing dictionary")
                        } else {
                            failure(error.message().unwrap_or("Zlib error"))
                        };
                        return (Err(error), passes(out.len(), false));
                    }
                };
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
                return (
                    Err(failure("unexpected end of file")),
                    passes(out.len(), true),
                );
            }
        }
        // Input left after the end ends Node.js's stream early, without the finishing pass.
        let finishing = rest.is_empty();
        let count = passes(out.len(), finishing);
        (Ok(out), count)
    }
    // @end-helper

    // @helper host_zlib_callback
    /// Runs `deliver` as Node.js runs the callback of an asynchronous decompression that takes
    /// `passes` passes: each pass completes in a host task (Node.js's poll phase), the next one
    /// starting from it and completing in a later turn of the loop; after the last one the
    /// callback runs in a `process.nextTick` callback (Node.js emits the stream's `end` or
    /// `error` event from one), so ticks and microtasks it queues run before the next host task.
    fn schedule(passes: usize, deliver: Box<dyn FnOnce() -> Result<(), Error> + Send>) {
        super::__tsr_async::host_ready(Ok(())).observe(move |_| {
            if passes > 1 {
                super::__tsr_async::set_immediate(Box::new(move || schedule(passes - 1, deliver)));
            } else {
                super::__tsr_async::next_tick(deliver);
            }
        });
    }

    /// The callback of `inflate(data, callback)` and the other asynchronous decompressions.
    pub type Callback =
        super::__tsr_func::Func<dyn Fn(Option<Error>, Buffer) -> Result<(), Error> + Send + Sync>;
    /// A callback whose result parameter is optional (`undefined` when the error is set).
    pub type OptionalCallback = super::__tsr_func::Func<
        dyn Fn(Option<Error>, Option<Buffer>) -> Result<(), Error> + Send + Sync,
    >;

    /// Calls `callback` with the outcome after `passes` passes. The front end allows a
    /// non-optional result parameter only where the program reads it after testing the
    /// error, so the empty buffer passed with an error is never read.
    fn call_back(outcome: (Result<Vec<u8>, Error>, usize), callback: Callback) {
        let (result, count) = outcome;
        schedule(
            count,
            Box::new(move || match result {
                Ok(bytes) => (callback.0)(None, buffer::from_bytes(bytes)),
                Err(error) => (callback.0)(Some(error), buffer::from_bytes(Vec::new())),
            }),
        );
    }

    fn call_back_optional(outcome: (Result<Vec<u8>, Error>, usize), callback: OptionalCallback) {
        let (result, count) = outcome;
        schedule(
            count,
            Box::new(move || match result {
                Ok(bytes) => (callback.0)(None, Some(buffer::from_bytes(bytes))),
                Err(error) => (callback.0)(Some(error), None),
            }),
        );
    }
    // @end-helper

    // @helper host_zlib_inflate_callback
    /// `inflate(data, callback)`, `inflateRaw`, `gunzip` and `unzip`.
    pub fn inflate_callback(mode: u32, input: &[u8], callback: Callback) {
        call_back(inflate(mode, input), callback);
    }

    pub fn inflate_callback_optional(mode: u32, input: &[u8], callback: OptionalCallback) {
        call_back_optional(inflate(mode, input), callback);
    }
    // @end-helper

    // @helper host_brotli
    /// `brotliDecompressSync(data)`.
    pub fn brotli_decompress(input: &[u8]) -> Result<Buffer, Error> {
        brotli(input).0.map(buffer::from_bytes)
    }

    /// Brotli decompression as Node.js's stream runs it: the input in one write, decoded into
    /// 16 KiB output chunks, then a finishing pass. A decoding error is `Decompression failed`;
    /// a stream still waiting for input when it finishes is `unexpected end of file`. Bytes
    /// after the end of the stream are ignored. Also returns the number of passes (see
    /// `passes`).
    pub fn brotli(input: &[u8]) -> (Result<Vec<u8>, Error>, usize) {
        use ::brotli_decompressor::{
            BrotliDecompressStream, BrotliResult, BrotliState, StandardAlloc,
        };
        const CHUNK: usize = 16_384;
        // Strict: no large window streams, as Node.js's decoder (without its large window option).
        let mut state = BrotliState::new_strict(
            StandardAlloc::default(),
            StandardAlloc::default(),
            StandardAlloc::default(),
        );
        let mut out: Vec<u8> = Vec::new();
        let mut available_in = input.len();
        let mut input_offset = 0;
        let mut total_out = 0;
        let mut count = 0;
        let mut chunk = ::std::vec![0u8; CHUNK];
        let mut result;
        loop {
            count += 1;
            let mut available_out = CHUNK;
            let mut output_offset = 0;
            result = BrotliDecompressStream(
                &mut available_in,
                &mut input_offset,
                input,
                &mut available_out,
                &mut output_offset,
                &mut chunk,
                &mut total_out,
                &mut state,
            );
            out.extend_from_slice(&chunk[..output_offset]);
            if let BrotliResult::ResultFailure = result {
                return (Err(failure("Decompression failed")), count);
            }
            // A full chunk: Node.js makes another pass.
            if available_out == 0 {
                continue;
            }
            if let BrotliResult::ResultSuccess = result
                && available_in > 0
            {
                // Bytes after the end: the stream ends without the finishing pass.
                return (Ok(out), count);
            }
            break;
        }
        count += 1;
        match result {
            BrotliResult::ResultSuccess => (Ok(out), count),
            _ => (Err(failure("unexpected end of file")), count),
        }
    }
    // @end-helper

    // @helper host_brotli_callback
    /// `brotliDecompress(data, callback)`.
    pub fn brotli_callback(input: &[u8], callback: Callback) {
        call_back(brotli(input), callback);
    }

    pub fn brotli_callback_optional(input: &[u8], callback: OptionalCallback) {
        call_back_optional(brotli(input), callback);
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
