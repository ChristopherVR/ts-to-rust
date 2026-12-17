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

    /// Node.js's zlib error: zlib's message, with zlib's error number and its name as `errno`
    /// and `code`.
    fn coded_failure(message: &str, errno: f64, code: &str) -> Error {
        use super::__tsr_error::Property;
        let properties = ::std::vec![
            ("errno", Property::Number(errno)),
            ("code", Property::Text(code.encode_utf16().collect())),
        ];
        Error::system("Error", message.encode_utf16().collect(), code, false, properties)
    }

    /// A damaged stream (`Z_DATA_ERROR`), or one that needs a preset dictionary (`Z_NEED_DICT`).
    fn failure(message: &str) -> Error {
        match message {
            "Missing dictionary" => coded_failure(message, 2.0, "Z_NEED_DICT"),
            "unexpected end of file" => coded_failure(message, -5.0, "Z_BUF_ERROR"),
            _ => coded_failure(message, -3.0, "Z_DATA_ERROR"),
        }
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
            Box::new(move || match (result, &callback) {
                (Ok(bytes), callback) => (callback.0)(None, buffer::from_bytes(bytes)),
                (Err(error), callback) => (callback.0)(Some(error), buffer::from_bytes(Vec::new())),
            }),
        );
    }

    fn call_back_optional(outcome: (Result<Vec<u8>, Error>, usize), callback: OptionalCallback) {
        let (result, count) = outcome;
        schedule(
            count,
            Box::new(move || match (result, &callback) {
                (Ok(bytes), callback) => (callback.0)(None, Some(buffer::from_bytes(bytes))),
                (Err(error), callback) => (callback.0)(Some(error), None),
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

    // @helper host_zlib_inflater
    /// The inflaters of `DecompressionStream` (src/streams-runtime.ts), by number. Each is
    /// Node.js's zlib stream with `rejectGarbageAfterEnd`: a write is decoded in passes into its
    /// 16 KiB output buffer, every pass pushing the bytes it produced as one chunk; the buffer is
    /// replaced once full (so chunk boundaries carry over from one write to the next).
    struct Inflater {
        mode: u32,
        decoder: ::flate2::Decompress,
        /// The bytes used of the current output buffer.
        offset: usize,
        ended: bool,
        chunks: ::std::collections::VecDeque<Vec<u8>>,
    }

    static INFLATERS: ::std::sync::Mutex<::std::collections::BTreeMap<u64, Inflater>> =
        ::std::sync::Mutex::new(::std::collections::BTreeMap::new());
    static NEXT_INFLATER: ::std::sync::atomic::AtomicU64 = ::std::sync::atomic::AtomicU64::new(1);

    fn inflaters() -> ::std::sync::MutexGuard<'static, ::std::collections::BTreeMap<u64, Inflater>>
    {
        INFLATERS
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// A new inflater for `deflate` (0), `deflate-raw` (1) or `gzip` (2).
    pub fn inflater_open(mode: f64) -> f64 {
        let mode = if mode == 1.0 {
            INFLATE_RAW
        } else if mode == 2.0 {
            GUNZIP
        } else {
            INFLATE
        };
        let id = NEXT_INFLATER.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
        let inflater = Inflater {
            mode,
            decoder: decoder(mode),
            offset: 0,
            ended: false,
            chunks: ::std::collections::VecDeque::new(),
        };
        inflaters().insert(id, inflater);
        id as f64
    }

    /// Decodes `input` as one write of Node.js's stream (`finish`: its finishing write),
    /// queueing a chunk per pass.
    fn run(inflater: &mut Inflater, input: &[u8], finish: bool) -> Result<(), Error> {
        const CHUNK: usize = 16_384;
        let flush = if finish {
            ::flate2::FlushDecompress::Finish
        } else {
            ::flate2::FlushDecompress::None
        };
        let mut rest = input;
        loop {
            // A pass: zlib fills what is left of the output buffer. Node.js's gunzip starts the
            // next member within the pass when bytes follow the end of one and the first is not
            // zero.
            let room = CHUNK - inflater.offset;
            let mut out: Vec<u8> = Vec::with_capacity(room);
            let mut ended = false;
            loop {
                if inflater.ended {
                    if inflater.mode == GUNZIP && rest.first().is_some_and(|&byte| byte != 0) {
                        inflater.decoder = decoder(GUNZIP);
                        inflater.ended = false;
                    } else {
                        ended = true;
                        break;
                    }
                }
                let read = inflater.decoder.total_in();
                let status = match inflater.decoder.decompress_vec(rest, &mut out, flush) {
                    Ok(status) => status,
                    Err(error) if error.needs_dictionary().is_some() => {
                        return Err(failure("Missing dictionary"));
                    }
                    Err(error) => return Err(failure(error.message().unwrap_or("Zlib error"))),
                };
                let consumed =
                    usize::try_from(inflater.decoder.total_in() - read).expect("a consumed length");
                rest = &rest[consumed..];
                if status != ::flate2::Status::StreamEnd {
                    break;
                }
                inflater.ended = true;
                if out.len() == room {
                    break;
                }
            }
            let have = out.len();
            if have > 0 {
                inflater.chunks.push_back(out);
            }
            inflater.offset += have;
            let full = have == room;
            if full || inflater.offset >= CHUNK {
                inflater.offset = 0;
            }
            if full {
                continue;
            }
            if ended || inflater.ended {
                // Input after the end: Node.js's stream with `rejectGarbageAfterEnd` fails (the
                // raw stream has none, and ignores it).
                if !rest.is_empty() && inflater.mode != INFLATE_RAW {
                    return Err(Error::coded(
                        "TypeError",
                        "ERR_TRAILING_JUNK_AFTER_STREAM_END",
                        "Trailing junk found after the end of the compressed stream"
                            .encode_utf16()
                            .collect(),
                    ));
                }
                return Ok(());
            }
            if finish {
                return Err(failure("unexpected end of file"));
            }
            return Ok(());
        }
    }

    /// Node.js's adapter turns a zlib error into a `TypeError` without a message, caused by it.
    fn adapted(error: Error) -> Error {
        if error.name == "Error".encode_utf16().collect::<Vec<u16>>() {
            Error::new("TypeError", Vec::new()).with_cause(error)
        } else {
            error
        }
    }

    fn step(id: f64, input: &[u8], finish: bool) -> Result<f64, Error> {
        let mut all = inflaters();
        let Some(inflater) = all.get_mut(&(id as u64)) else {
            return Ok(0.0);
        };
        match run(inflater, input, finish) {
            Ok(()) => Ok(inflater.chunks.len() as f64),
            // The chunks of the passes before the error are still pushed (`inflater_chunk`).
            Err(error) => Err(adapted(error)),
        }
    }

    /// One write: the number of chunks now queued.
    pub fn inflater_write(id: f64, input: &[u8]) -> Result<f64, Error> {
        step(id, input, false)
    }

    /// The end of the input (Node.js's finishing pass): the number of chunks now queued.
    pub fn inflater_finish(id: f64) -> Result<f64, Error> {
        step(id, &[], true)
    }

    /// The next queued chunk (empty when none is left: a pass pushes only bytes it produced).
    pub fn inflater_chunk(id: f64) -> Vec<u8> {
        inflaters()
            .get_mut(&(id as u64))
            .and_then(|inflater| inflater.chunks.pop_front())
            .unwrap_or_default()
    }

    pub fn inflater_close(id: f64) {
        inflaters().remove(&(id as u64));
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
                // Node.js's code is `ERR_` and the decoder's name of the error
                // (`_ERROR_FORMAT_PADDING_2`), its errno the decoder's number.
                let error = state.error_code;
                let name = ::std::format!("{error:?}");
                let code = ::std::format!("ERR_{}", name.strip_prefix("BROTLI_DECODER").unwrap_or(&name));
                return (Err(coded_failure("Decompression failed", f64::from(error as i32), &code)), count);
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
            return Err(Error::coded(
                "RangeError",
                "ERR_OUT_OF_RANGE",
                ::std::format!(
                    "The value of \"value\" is out of range. It must be an integer. Received {}",
                    received(value)
                )
                .encode_utf16()
                .collect(),
            ));
        }
        if !(0.0..=4_294_967_295.0).contains(&value) {
            return Err(Error::coded(
                "RangeError",
                "ERR_OUT_OF_RANGE",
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
