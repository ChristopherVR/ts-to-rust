/// `node:zlib`: decompression (`inflateSync`, `inflateRawSync`, `gunzipSync`, `unzipSync`,
/// `brotliDecompressSync` and their callback forms), compression and `crc32`, embedded in
/// generated code that uses them (see docs/language/host-apis.md).
///
/// Decompressed bytes are defined by the input, so any correct inflater produces Node.js's.
/// Errors are zlib's own messages (zlib-rs ports zlib's inflate, through flate2), decided as
/// Node.js decides them: a stream that ends early is `unexpected end of file`, a stream that needs
/// a dictionary `Missing dictionary`, and `gunzipSync` decodes further gzip members unless the
/// bytes after one start with a zero byte. Brotli is brotli-decompressor's port of Google's decoder,
/// with Node.js's messages. Compression (`deflateSync`, `deflateRawSync`, `gzipSync`, their
/// callback forms and `CompressionStream`) ports the deflate of Node.js's bundled zlib
/// (`deflater`); Brotli compression (`brotliCompressSync`, `brotliCompress` and
/// `CompressionStream('brotli')`) ports the encoder of Node.js's bundled Brotli
/// (`brotli_encoder`).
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

    /// Node.js's webstreams adapter turns a zlib error (one whose code is a zlib error code:
    /// `Z_DATA_ERROR`, `Z_BUF_ERROR`, `Z_NEED_DICT`, ...) into a `TypeError` without a message,
    /// caused by it and with its code (not shown in its string); other errors (the Brotli
    /// decoder's `ERR__ERROR_...`, trailing junk) pass unchanged.
    fn adapted(error: Error) -> Error {
        use super::__tsr_error::Property;
        let code: Vec<u16> = "code".encode_utf16().collect();
        let zlib = match error.own_property(&code) {
            Some(Property::Text(text)) => {
                let text = ::std::string::String::from_utf16_lossy(text);
                matches!(
                    text.as_str(),
                    "Z_ERRNO"
                        | "Z_STREAM_ERROR"
                        | "Z_DATA_ERROR"
                        | "Z_MEM_ERROR"
                        | "Z_BUF_ERROR"
                        | "Z_VERSION_ERROR"
                        | "Z_NEED_DICT"
                )
                .then_some(text)
            }
            _ => None,
        };
        match zlib {
            Some(text) => Error::coded_plain("TypeError", &text, Vec::new()).with_cause(error),
            None => error,
        }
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

    /// `handleKnownInternalErrors` of Node.js's webstreams adapters (`CompressionStream` and
    /// `DecompressionStream` over a zlib stream; see src/streams-runtime.ts): a premature close
    /// becomes an `AbortError` caused by it, a zlib error a `TypeError` (see `adapted`).
    pub fn web_adapted(error: Error) -> Error {
        use super::__tsr_error::Property;
        let code: Vec<u16> = "code".encode_utf16().collect();
        let premature = matches!(
            error.own_property(&code),
            Some(Property::Text(text)) if *text == "ERR_STREAM_PREMATURE_CLOSE".encode_utf16().collect::<Vec<u16>>()
        );
        if premature {
            return abort_error().with_cause(error);
        }
        adapted(error)
    }

    /// Whether the reason a `CompressionStream` or `DecompressionStream` is cancelled or aborted
    /// with is truthy (Node.js's `destroyer` makes a falsy one an `AbortError`).
    pub fn reason_truthy(reason: Error) -> bool {
        use super::__tsr_error::Primitive;
        match reason.reason() {
            Some(Primitive::Null | Primitive::Undefined) => false,
            Some(Primitive::Boolean(value)) => *value,
            Some(Primitive::Number(value)) => *value != 0.0 && !value.is_nan(),
            Some(Primitive::String) => !reason.message.is_empty(),
            Some(Primitive::BigInt) => reason.message != [u16::from(b'0')],
            _ => true,
        }
    }

    /// The reason itself, which the zlib stream is destroyed with (any value).
    pub fn reason_error(reason: Error) -> Error {
        reason
    }

    /// Node.js's `AbortError` (`internal/errors`), without a cause.
    pub fn abort_error() -> Error {
        Error::coded_plain(
            "AbortError",
            "ABORT_ERR",
            "The operation was aborted".encode_utf16().collect(),
        )
    }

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

    // @helper host_brotli_decoder
    /// The Brotli decoders of `DecompressionStream('brotli')` (src/streams-runtime.ts), by
    /// number: Node.js's `BrotliDecompress` stream, which decodes a write in passes into its
    /// 16 KiB output buffer, every pass pushing the bytes it produced as one chunk, as the
    /// inflaters do. A decoding error is `Decompression failed` with the decoder's code; a stream
    /// still waiting for input when the writable side closes `unexpected end of file`
    /// (`Z_BUF_ERROR`). Neither pass pushes the bytes it produced (Node.js checks the error first).
    /// Bytes after the end of the stream are ignored.
    struct BrotliDecoder {
        state: ::brotli_decompressor::BrotliState<
            ::brotli_decompressor::StandardAlloc,
            ::brotli_decompressor::StandardAlloc,
            ::brotli_decompressor::StandardAlloc,
        >,
        offset: usize,
        chunks: ::std::collections::VecDeque<Vec<u8>>,
    }

    static BROTLI_DECODERS: ::std::sync::Mutex<
        ::std::collections::BTreeMap<u64, ::std::boxed::Box<BrotliDecoder>>,
    > = ::std::sync::Mutex::new(::std::collections::BTreeMap::new());
    static NEXT_BROTLI_DECODER: ::std::sync::atomic::AtomicU64 =
        ::std::sync::atomic::AtomicU64::new(1);

    fn brotli_decoders() -> ::std::sync::MutexGuard<
        'static,
        ::std::collections::BTreeMap<u64, ::std::boxed::Box<BrotliDecoder>>,
    > {
        BROTLI_DECODERS
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// A new decoder for `'brotli'` (format 3, the only one).
    pub fn brotli_decoder_open(_format: f64) -> f64 {
        use ::brotli_decompressor::{BrotliState, StandardAlloc};
        let id = NEXT_BROTLI_DECODER.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
        let decoder = BrotliDecoder {
            state: BrotliState::new_strict(
                StandardAlloc::default(),
                StandardAlloc::default(),
                StandardAlloc::default(),
            ),
            offset: 0,
            chunks: ::std::collections::VecDeque::new(),
        };
        brotli_decoders().insert(id, ::std::boxed::Box::new(decoder));
        id as f64
    }

    /// Decodes `input` as one write of Node.js's stream (`finish`: its finishing write),
    /// queueing a chunk per pass.
    fn brotli_run(decoder: &mut BrotliDecoder, input: &[u8], finish: bool) -> Result<(), Error> {
        use ::brotli_decompressor::{BrotliDecompressStream, BrotliResult};
        const CHUNK: usize = 16_384;
        let mut available_in = input.len();
        let mut input_offset = 0;
        let mut total_out = 0;
        loop {
            let room = CHUNK - decoder.offset;
            let mut out = ::std::vec![0u8; room];
            let mut available_out = room;
            let mut output_offset = 0;
            let result = BrotliDecompressStream(
                &mut available_in,
                &mut input_offset,
                input,
                &mut available_out,
                &mut output_offset,
                &mut out,
                &mut total_out,
                &mut decoder.state,
            );
            if let BrotliResult::ResultFailure = result {
                let error = decoder.state.error_code;
                let name = ::std::format!("{error:?}");
                let code = ::std::format!(
                    "ERR_{}",
                    name.strip_prefix("BROTLI_DECODER").unwrap_or(&name)
                );
                return Err(coded_failure(
                    "Decompression failed",
                    f64::from(error as i32),
                    &code,
                ));
            }
            if finish && matches!(result, BrotliResult::NeedsMoreInput) {
                return Err(failure("unexpected end of file"));
            }
            out.truncate(output_offset);
            if output_offset > 0 {
                decoder.chunks.push_back(out);
            }
            decoder.offset += output_offset;
            let full = available_out == 0;
            if full || decoder.offset >= CHUNK {
                decoder.offset = 0;
            }
            if !full {
                return Ok(());
            }
        }
    }

    fn brotli_decoder_step(id: f64, input: &[u8], finish: bool) -> Result<f64, Error> {
        let mut all = brotli_decoders();
        let Some(decoder) = all.get_mut(&(id as u64)) else {
            return Ok(0.0);
        };
        match brotli_run(decoder, input, finish) {
            Ok(()) => Ok(decoder.chunks.len() as f64),
            // The chunks of the passes before the error are still pushed.
            Err(error) => Err(adapted(error)),
        }
    }

    /// One write: the number of chunks now queued.
    pub fn brotli_decoder_write(id: f64, input: &[u8]) -> Result<f64, Error> {
        brotli_decoder_step(id, input, false)
    }

    /// The end of the input (Node.js's finishing pass): the number of chunks now queued.
    pub fn brotli_decoder_finish(id: f64) -> Result<f64, Error> {
        brotli_decoder_step(id, &[], true)
    }

    /// The next queued chunk (empty when none is left).
    pub fn brotli_decoder_chunk(id: f64) -> Vec<u8> {
        brotli_decoders()
            .get_mut(&(id as u64))
            .and_then(|decoder| decoder.chunks.pop_front())
            .unwrap_or_default()
    }

    pub fn brotli_decoder_close(id: f64) {
        brotli_decoders().remove(&(id as u64));
    }
    // @end-helper

    // @helper host_brotli_encode
    /// Node.js's Brotli compressor (`brotli_encoder`).
    pub mod brotli_encoder {
        // A port of the encoder of Google's Brotli 1.2.0 (`c/enc`), the one Node.js bundles
        // (`deps/brotli`, `process.versions.brotli`), so the compressed bytes are Node.js's. Each
        // function follows its C counterpart statement for statement (index arithmetic, loop order,
        // float and double operations kept as they are, so it can be checked against the C line by
        // line); the static dictionary is brotli-decompressor's copy of the same data, and the tables
        // the C builds at start-up are built the same way. Checked against Node.js on generated
        // inputs over every quality, window, block size, mode, size hint and distance parameter
        // (test/zlib-compress.test.mjs, scripts/brotli-compare.mjs).
        #![allow(clippy::all, dead_code, unused_parens, non_upper_case_globals)]

        // Tables extracted from brotli 1.2.0.
        pub static CONTEXT_LOOKUP: [u8; 2048] = [
            0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
            25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47,
            48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 0, 1, 2, 3, 4, 5, 6, 7, 8,
            9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
            32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54,
            55, 56, 57, 58, 59, 60, 61, 62, 63, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
            16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
            39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61,
            62, 63, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
            23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45,
            46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4,
            5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7, 8, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 11, 11, 11, 11,
            12, 12, 12, 12, 13, 13, 13, 13, 14, 14, 14, 14, 15, 15, 15, 15, 16, 16, 16, 16, 17, 17, 17,
            17, 18, 18, 18, 18, 19, 19, 19, 19, 20, 20, 20, 20, 21, 21, 21, 21, 22, 22, 22, 22, 23, 23,
            23, 23, 24, 24, 24, 24, 25, 25, 25, 25, 26, 26, 26, 26, 27, 27, 27, 27, 28, 28, 28, 28, 29,
            29, 29, 29, 30, 30, 30, 30, 31, 31, 31, 31, 32, 32, 32, 32, 33, 33, 33, 33, 34, 34, 34, 34,
            35, 35, 35, 35, 36, 36, 36, 36, 37, 37, 37, 37, 38, 38, 38, 38, 39, 39, 39, 39, 40, 40, 40,
            40, 41, 41, 41, 41, 42, 42, 42, 42, 43, 43, 43, 43, 44, 44, 44, 44, 45, 45, 45, 45, 46, 46,
            46, 46, 47, 47, 47, 47, 48, 48, 48, 48, 49, 49, 49, 49, 50, 50, 50, 50, 51, 51, 51, 51, 52,
            52, 52, 52, 53, 53, 53, 53, 54, 54, 54, 54, 55, 55, 55, 55, 56, 56, 56, 56, 57, 57, 57, 57,
            58, 58, 58, 58, 59, 59, 59, 59, 60, 60, 60, 60, 61, 61, 61, 61, 62, 62, 62, 62, 63, 63, 63,
            63, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 0, 0,
            4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 12, 16, 12, 12, 20, 12, 16, 24,
            28, 12, 12, 32, 12, 36, 12, 44, 44, 44, 44, 44, 44, 44, 44, 44, 44, 32, 32, 24, 40, 28, 12,
            12, 48, 52, 52, 52, 48, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48, 52,
            52, 52, 52, 52, 24, 12, 28, 12, 12, 12, 56, 60, 60, 60, 56, 60, 60, 60, 56, 60, 60, 60, 60,
            60, 56, 60, 60, 60, 60, 60, 56, 60, 60, 60, 60, 60, 24, 12, 28, 12, 0, 0, 1, 0, 1, 0, 1, 0,
            1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0,
            1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 2, 3, 2,
            3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2,
            3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2,
            3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1,
            1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
            2, 2, 1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
            3, 3, 3, 3, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
            2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
            8, 8, 8, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16,
            16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16,
            16, 16, 16, 16, 16, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
            24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
            24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
            32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32,
            32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32,
            32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 40, 40, 40, 40, 40,
            40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40,
            40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 48, 48, 48,
            48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 56, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
            1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
            2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3,
            3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
            3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4,
            4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
            4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5,
            5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
            5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
            6, 6, 7,
        ];

        pub static STATIC_COMMAND_CODE_DEPTH: [u8; 704] = [
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
            9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
            11,
        ];

        pub static STATIC_COMMAND_CODE_BITS: [u16; 704] = [
            0, 256, 128, 384, 64, 320, 192, 448, 32, 288, 160, 416, 96, 352, 224, 480, 16, 272, 144,
            400, 80, 336, 208, 464, 48, 304, 176, 432, 112, 368, 240, 496, 8, 264, 136, 392, 72, 328,
            200, 456, 40, 296, 168, 424, 104, 360, 232, 488, 24, 280, 152, 408, 88, 344, 216, 472, 56,
            312, 184, 440, 120, 376, 248, 504, 4, 260, 132, 388, 68, 324, 196, 452, 36, 292, 164, 420,
            100, 356, 228, 484, 20, 276, 148, 404, 84, 340, 212, 468, 52, 308, 180, 436, 116, 372, 244,
            500, 12, 268, 140, 396, 76, 332, 204, 460, 44, 300, 172, 428, 108, 364, 236, 492, 28, 284,
            156, 412, 92, 348, 220, 476, 60, 316, 188, 444, 124, 380, 252, 508, 2, 258, 130, 386, 66,
            322, 194, 450, 34, 290, 162, 418, 98, 354, 226, 482, 18, 274, 146, 402, 82, 338, 210, 466,
            50, 306, 178, 434, 114, 370, 242, 498, 10, 266, 138, 394, 74, 330, 202, 458, 42, 298, 170,
            426, 106, 362, 234, 490, 26, 282, 154, 410, 90, 346, 218, 474, 58, 314, 186, 442, 122, 378,
            250, 506, 6, 262, 134, 390, 70, 326, 198, 454, 38, 294, 166, 422, 102, 358, 230, 486, 22,
            278, 150, 406, 86, 342, 214, 470, 54, 310, 182, 438, 118, 374, 246, 502, 14, 270, 142, 398,
            78, 334, 206, 462, 46, 302, 174, 430, 110, 366, 238, 494, 30, 286, 158, 414, 94, 350, 222,
            478, 62, 318, 190, 446, 126, 382, 254, 510, 1, 257, 129, 385, 65, 321, 193, 449, 33, 289,
            161, 417, 97, 353, 225, 481, 17, 273, 145, 401, 81, 337, 209, 465, 49, 305, 177, 433, 113,
            369, 241, 497, 9, 265, 137, 393, 73, 329, 201, 457, 41, 297, 169, 425, 105, 361, 233, 489,
            25, 281, 153, 409, 89, 345, 217, 473, 57, 313, 185, 441, 121, 377, 249, 505, 5, 261, 133,
            389, 69, 325, 197, 453, 37, 293, 165, 421, 101, 357, 229, 485, 21, 277, 149, 405, 85, 341,
            213, 469, 53, 309, 181, 437, 117, 373, 245, 501, 13, 269, 141, 397, 77, 333, 205, 461, 45,
            301, 173, 429, 109, 365, 237, 493, 29, 285, 157, 413, 93, 349, 221, 477, 61, 317, 189, 445,
            125, 381, 253, 509, 3, 259, 131, 387, 67, 323, 195, 451, 35, 291, 163, 419, 99, 355, 227,
            483, 19, 275, 147, 403, 83, 339, 211, 467, 51, 307, 179, 435, 115, 371, 243, 499, 11, 267,
            139, 395, 75, 331, 203, 459, 43, 299, 171, 427, 107, 363, 235, 491, 27, 283, 155, 411, 91,
            347, 219, 475, 59, 315, 187, 443, 123, 379, 251, 507, 7, 1031, 519, 1543, 263, 1287, 775,
            1799, 135, 1159, 647, 1671, 391, 1415, 903, 1927, 71, 1095, 583, 1607, 327, 1351, 839,
            1863, 199, 1223, 711, 1735, 455, 1479, 967, 1991, 39, 1063, 551, 1575, 295, 1319, 807,
            1831, 167, 1191, 679, 1703, 423, 1447, 935, 1959, 103, 1127, 615, 1639, 359, 1383, 871,
            1895, 231, 1255, 743, 1767, 487, 1511, 999, 2023, 23, 1047, 535, 1559, 279, 1303, 791,
            1815, 151, 1175, 663, 1687, 407, 1431, 919, 1943, 87, 1111, 599, 1623, 343, 1367, 855,
            1879, 215, 1239, 727, 1751, 471, 1495, 983, 2007, 55, 1079, 567, 1591, 311, 1335, 823,
            1847, 183, 1207, 695, 1719, 439, 1463, 951, 1975, 119, 1143, 631, 1655, 375, 1399, 887,
            1911, 247, 1271, 759, 1783, 503, 1527, 1015, 2039, 15, 1039, 527, 1551, 271, 1295, 783,
            1807, 143, 1167, 655, 1679, 399, 1423, 911, 1935, 79, 1103, 591, 1615, 335, 1359, 847,
            1871, 207, 1231, 719, 1743, 463, 1487, 975, 1999, 47, 1071, 559, 1583, 303, 1327, 815,
            1839, 175, 1199, 687, 1711, 431, 1455, 943, 1967, 111, 1135, 623, 1647, 367, 1391, 879,
            1903, 239, 1263, 751, 1775, 495, 1519, 1007, 2031, 31, 1055, 543, 1567, 287, 1311, 799,
            1823, 159, 1183, 671, 1695, 415, 1439, 927, 1951, 95, 1119, 607, 1631, 351, 1375, 863,
            1887, 223, 1247, 735, 1759, 479, 1503, 991, 2015, 63, 1087, 575, 1599, 319, 1343, 831,
            1855, 191, 1215, 703, 1727, 447, 1471, 959, 1983, 127, 1151, 639, 1663, 383, 1407, 895,
            1919, 255, 1279, 767, 1791, 511, 1535, 1023, 2047,
        ];

        pub static STATIC_DISTANCE_CODE_DEPTH: [u8; 64] = [
            6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
            6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
            6, 6, 6, 6,
        ];

        pub static STATIC_DISTANCE_CODE_BITS: [u16; 64] = [
            0, 32, 16, 48, 8, 40, 24, 56, 4, 36, 20, 52, 12, 44, 28, 60, 2, 34, 18, 50, 10, 42, 26, 58,
            6, 38, 22, 54, 14, 46, 30, 62, 1, 33, 17, 49, 9, 41, 25, 57, 5, 37, 21, 53, 13, 45, 29, 61,
            3, 35, 19, 51, 11, 43, 27, 59, 7, 39, 23, 55, 15, 47, 31, 63,
        ];

        pub static DICT_HASH_FROZEN_IDX: [u8; 1688] = [
            0, 0, 8, 164, 32, 56, 31, 191, 36, 4, 128, 81, 68, 132, 145, 129, 0, 0, 0, 28, 0, 8, 1, 1,
            64, 3, 1, 0, 0, 0, 0, 0, 4, 64, 1, 2, 128, 0, 132, 49, 0, 0, 0, 0, 0, 0, 0, 0, 17, 0, 0, 0,
            1, 0, 36, 152, 0, 0, 0, 0, 128, 8, 0, 0, 128, 0, 0, 8, 0, 0, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            8, 0, 0, 0, 1, 0, 64, 133, 0, 32, 0, 0, 128, 1, 0, 0, 0, 0, 4, 4, 4, 32, 16, 130, 0, 128,
            8, 0, 0, 0, 0, 0, 64, 0, 64, 0, 160, 0, 148, 53, 0, 0, 0, 0, 0, 128, 0, 130, 0, 0, 0, 8, 0,
            0, 0, 0, 0, 48, 0, 0, 0, 0, 0, 0, 32, 1, 32, 129, 0, 12, 0, 1, 0, 0, 0, 0, 0, 0, 0, 16, 0,
            0, 0, 16, 32, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 8, 0, 0, 2, 0, 0, 0, 0, 0, 32, 0, 0, 0, 2,
            66, 128, 0, 0, 16, 0, 0, 0, 0, 64, 1, 6, 128, 8, 0, 192, 24, 32, 0, 0, 8, 4, 128, 128, 2,
            160, 0, 160, 0, 64, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 32, 1, 0, 0, 64, 0, 0, 0, 0, 0, 0,
            32, 0, 66, 0, 2, 0, 4, 0, 8, 0, 2, 0, 0, 33, 8, 0, 0, 0, 8, 0, 128, 162, 4, 128, 0, 2, 33,
            0, 160, 0, 8, 0, 64, 0, 160, 0, 129, 4, 0, 0, 32, 0, 0, 32, 0, 2, 0, 0, 0, 0, 0, 0, 128, 0,
            0, 0, 0, 0, 64, 10, 0, 0, 0, 0, 32, 64, 0, 0, 0, 0, 0, 16, 0, 16, 16, 0, 0, 80, 2, 0, 0, 0,
            0, 8, 0, 0, 16, 0, 8, 0, 0, 0, 8, 64, 128, 0, 0, 0, 8, 208, 0, 0, 0, 0, 0, 0, 0, 32, 0, 0,
            0, 0, 0, 0, 32, 0, 8, 0, 128, 0, 0, 0, 1, 0, 0, 0, 16, 8, 1, 136, 0, 0, 36, 0, 64, 9, 0, 1,
            32, 8, 0, 64, 64, 131, 16, 224, 32, 4, 0, 4, 5, 160, 0, 131, 0, 4, 96, 0, 0, 184, 192, 0,
            177, 205, 96, 0, 0, 0, 0, 2, 0, 32, 0, 0, 0, 0, 0, 0, 0, 0, 64, 0, 0, 128, 0, 0, 8, 0, 0,
            0, 0, 1, 4, 0, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 4, 0, 0, 64, 69, 0, 0, 8, 2, 66, 32, 64, 0,
            0, 0, 0, 0, 1, 0, 128, 17, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12, 0, 16, 0, 0, 4, 128, 64, 0, 0,
            0, 0, 0, 0, 0, 0, 224, 0, 8, 0, 0, 130, 16, 64, 128, 2, 64, 0, 0, 0, 128, 2, 192, 64, 0,
            65, 0, 0, 0, 16, 0, 0, 0, 32, 4, 2, 2, 76, 0, 0, 0, 4, 72, 52, 131, 44, 76, 0, 0, 0, 0, 64,
            1, 16, 148, 4, 0, 16, 10, 64, 0, 2, 0, 1, 0, 128, 64, 68, 0, 0, 0, 0, 0, 64, 144, 0, 8, 0,
            2, 0, 0, 0, 0, 0, 0, 3, 64, 0, 0, 0, 0, 1, 128, 0, 0, 32, 66, 0, 0, 0, 40, 0, 18, 0, 0, 0,
            0, 0, 33, 0, 0, 32, 0, 0, 32, 0, 128, 4, 64, 145, 140, 0, 0, 0, 128, 0, 2, 0, 0, 20, 0, 80,
            38, 0, 0, 32, 0, 32, 64, 4, 4, 0, 4, 0, 0, 0, 129, 4, 0, 0, 144, 17, 32, 130, 16, 132, 24,
            134, 0, 0, 64, 2, 5, 50, 8, 194, 33, 1, 68, 117, 1, 8, 32, 161, 54, 0, 130, 34, 0, 0, 0,
            64, 128, 0, 0, 2, 0, 0, 0, 0, 32, 1, 0, 0, 0, 3, 14, 0, 0, 0, 0, 0, 16, 4, 0, 0, 0, 0, 0,
            0, 0, 0, 96, 1, 24, 18, 0, 1, 128, 24, 0, 64, 0, 4, 0, 16, 128, 0, 64, 0, 0, 0, 64, 0, 8,
            0, 0, 0, 0, 0, 66, 128, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 16, 0, 64, 2, 0, 0, 0,
            0, 6, 0, 8, 8, 2, 0, 64, 0, 0, 0, 0, 128, 2, 2, 12, 64, 0, 64, 0, 8, 0, 128, 32, 0, 0, 10,
            0, 0, 32, 0, 128, 32, 33, 8, 136, 0, 96, 64, 0, 0, 0, 0, 0, 64, 4, 16, 4, 8, 0, 0, 0, 16,
            0, 2, 0, 0, 1, 128, 0, 64, 16, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 2, 0, 16, 0, 4, 0, 8, 0, 0,
            0, 0, 0, 20, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 136, 0, 0, 0, 0, 0, 8, 0,
            0, 0, 0, 0, 2, 0, 0, 0, 64, 0, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 128, 0, 0, 0, 0, 4,
            0, 0, 0, 0, 65, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 128,
            0, 0, 0, 8, 2, 0, 0, 128, 0, 16, 2, 0, 0, 4, 0, 32, 0, 0, 1, 4, 64, 64, 0, 4, 0, 1, 0, 16,
            0, 32, 68, 4, 4, 65, 10, 0, 20, 37, 18, 1, 148, 0, 32, 128, 3, 8, 0, 64, 0, 0, 0, 0, 0, 0,
            4, 0, 16, 1, 128, 0, 0, 0, 128, 16, 0, 0, 0, 0, 1, 128, 0, 0, 128, 64, 128, 64, 0, 130, 0,
            164, 8, 0, 0, 1, 64, 128, 0, 18, 0, 2, 150, 0, 8, 0, 0, 64, 0, 81, 0, 0, 16, 128, 2, 8, 36,
            32, 129, 4, 144, 13, 0, 0, 3, 8, 1, 0, 2, 0, 0, 64, 0, 5, 0, 1, 34, 1, 32, 2, 16, 128, 128,
            128, 0, 0, 0, 2, 0, 4, 18, 8, 12, 34, 32, 192, 6, 64, 224, 33, 0, 0, 137, 72, 64, 0, 24, 8,
            128, 128, 0, 16, 0, 32, 128, 128, 132, 8, 0, 0, 16, 0, 64, 0, 0, 4, 0, 0, 16, 0, 4, 128,
            64, 0, 0, 1, 0, 4, 64, 32, 144, 130, 2, 128, 0, 192, 0, 64, 82, 64, 1, 32, 128, 128, 2, 0,
            84, 0, 32, 0, 44, 24, 72, 80, 32, 16, 0, 0, 44, 16, 96, 64, 1, 72, 131, 0, 0, 0, 16, 0, 0,
            165, 0, 129, 2, 49, 48, 64, 64, 12, 64, 176, 64, 84, 8, 128, 20, 64, 213, 136, 104, 1, 41,
            15, 83, 170, 0, 0, 41, 1, 64, 64, 0, 193, 64, 64, 8, 0, 128, 0, 0, 64, 8, 64, 8, 1, 16, 0,
            8, 0, 0, 2, 1, 128, 28, 84, 141, 97, 0, 0, 68, 0, 0, 129, 8, 0, 16, 8, 32, 0, 64, 0, 0, 0,
            24, 0, 0, 0, 192, 0, 8, 128, 0, 0, 0, 0, 0, 64, 0, 1, 0, 0, 0, 0, 40, 1, 128, 64, 0, 4, 2,
            32, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 128, 32, 8, 0, 32, 0, 0, 0, 16, 17, 0, 2, 4, 0, 0,
            33, 128, 2, 0, 0, 0, 0, 129, 0, 2, 0, 0, 0, 36, 0, 32, 2, 0, 0, 0, 0, 0, 0, 32, 0, 0, 0, 0,
            4, 0, 0, 0, 0, 0, 0, 0, 4, 32, 64, 0, 0, 0, 0, 0, 0, 32, 0, 0, 32, 128, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 128, 16, 0, 0, 0, 0, 0, 0, 0, 1, 0, 136, 0, 0, 24, 192, 128, 3, 0, 17, 18, 2,
            0, 66, 0, 4, 24, 0, 9, 208, 167, 0, 144, 20, 64, 0, 130, 64, 0, 2, 16, 136, 8, 74, 32, 0,
            168, 0, 65, 32, 8, 12, 1, 3, 1, 64, 180, 3, 0, 64, 0, 8, 0, 0, 32, 65, 0, 4, 16, 4, 16, 68,
            32, 64, 36, 32, 24, 33, 1, 128, 0, 0, 8, 0, 32, 64, 81, 0, 1, 10, 19, 8, 0, 0, 4, 5, 144,
            0, 0, 8, 128, 0, 0, 4, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 8, 0, 0, 0, 0, 0, 80, 1, 0, 0, 33, 0,
            32, 66, 4, 2, 0, 1, 43, 2, 0, 0, 4, 32, 16, 0, 64, 0, 3, 32, 0, 2, 64, 64, 116, 0, 65, 52,
            64, 0, 17, 64, 192, 96, 8, 10, 8, 2, 4, 0, 17, 64, 0, 4, 0, 0, 4, 128, 0, 0, 9, 0, 0, 130,
            2, 0, 192, 0, 48, 128, 64, 0, 96, 0, 64, 0, 1, 16, 32, 0, 1, 32, 6, 128, 2, 32, 0, 12, 0,
            0, 48, 32, 8, 0, 0, 128, 0, 18, 0, 0, 28, 24, 41, 16, 5, 32, 0, 0, 0, 0, 0, 0, 0, 16, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 16, 0, 0, 0, 0, 64, 0, 0, 0, 0, 8, 0, 0, 0,
            0, 16, 128, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 33, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];

        // ---- common: constants, bit writer, logarithms, Huffman trees (entropy_encode.c,
        // brotli_bit_stream.c, fast_log.c, bit_cost.c) ----

        pub const NUM_LITERAL_SYMBOLS: usize = 256;
        pub const NUM_COMMAND_SYMBOLS: usize = 704;
        pub const NUM_BLOCK_LEN_SYMBOLS: usize = 26;
        pub const MAX_NUMBER_OF_BLOCK_TYPES: usize = 256;
        pub const MAX_BLOCK_TYPE_SYMBOLS: usize = MAX_NUMBER_OF_BLOCK_TYPES + 2;
        pub const MAX_CONTEXT_MAP_SYMBOLS: usize = MAX_NUMBER_OF_BLOCK_TYPES + 16;
        pub const REPEAT_PREVIOUS_CODE_LENGTH: u8 = 16;
        pub const REPEAT_ZERO_CODE_LENGTH: u8 = 17;
        pub const CODE_LENGTH_CODES: usize = 18;
        pub const INITIAL_REPEATED_CODE_LENGTH: u8 = 8;
        pub const WINDOW_GAP: usize = 16;
        pub const NUM_DISTANCE_SHORT_CODES: u32 = 16;
        pub const MAX_NPOSTFIX: u32 = 3;
        pub const MAX_NDIRECT: u32 = 120;
        pub const MAX_DISTANCE_BITS: u32 = 24;
        pub const LARGE_MAX_DISTANCE_BITS: u32 = 62;
        pub const MAX_DISTANCE: usize = 0x3FFFFFC;
        pub const MAX_ALLOWED_DISTANCE: usize = 0x7FFFFFFC;
        pub const LITERAL_CONTEXT_BITS: usize = 6;
        pub const DISTANCE_CONTEXT_BITS: usize = 2;
        pub const MIN_WINDOW_BITS: i32 = 10;
        pub const MAX_WINDOW_BITS: i32 = 24;
        pub const LARGE_MAX_WINDOW_BITS: i32 = 30;
        pub const MIN_INPUT_BLOCK_BITS: i32 = 16;
        pub const MAX_INPUT_BLOCK_BITS: i32 = 24;
        pub const HASH_MUL32: u32 = 0x1E35A7BD;
        pub const HASH_MUL64: u64 = 0x1FE35A7BD3579BD3;

        pub const fn distance_alphabet_size(npostfix: u32, ndirect: u32, maxnbits: u32) -> u32 {
            NUM_DISTANCE_SHORT_CODES + ndirect + (maxnbits << (npostfix + 1))
        }

        pub const fn max_backward_limit(w: i32) -> usize {
            (1usize << w) - WINDOW_GAP
        }

        /// (offset, nbits) of the block length prefix codes.
        pub const PREFIX_CODE_RANGES: [(u32, u32); NUM_BLOCK_LEN_SYMBOLS] = [
            (1, 2),
            (5, 2),
            (9, 2),
            (13, 2),
            (17, 3),
            (25, 3),
            (33, 3),
            (41, 3),
            (49, 4),
            (65, 4),
            (81, 4),
            (97, 4),
            (113, 5),
            (145, 5),
            (177, 5),
            (209, 5),
            (241, 6),
            (305, 6),
            (369, 7),
            (497, 8),
            (753, 9),
            (1265, 10),
            (2289, 11),
            (4337, 12),
            (8433, 13),
            (16625, 24),
        ];

        #[inline(always)]
        pub fn load64(data: &[u8], at: usize) -> u64 {
            u64::from_le_bytes(data[at..at + 8].try_into().unwrap())
        }

        #[inline(always)]
        pub fn load32(data: &[u8], at: usize) -> u32 {
            u32::from_le_bytes(data[at..at + 4].try_into().unwrap())
        }

        /// `BrotliWriteBits`, little-endian form: ORs the bits in and stores eight bytes, so the bytes
        /// after the position are cleared.
        #[inline(always)]
        pub fn write_bits(n_bits: usize, bits: u64, pos: &mut usize, array: &mut [u8]) {
            let p = *pos >> 3;
            let mut v = array[p] as u64;
            v |= bits << (*pos & 7);
            array[p..p + 8].copy_from_slice(&v.to_le_bytes());
            *pos += n_bits;
        }

        #[inline(always)]
        pub fn write_bits_prepare_storage(pos: usize, array: &mut [u8]) {
            array[pos >> 3] = 0;
        }

        #[inline(always)]
        pub fn log2_floor_non_zero(n: usize) -> u32 {
            (usize::BITS - 1) - n.leading_zeros()
        }

        /// `kBrotliLog2Table`: float literals, read as doubles.
        fn log2_table() -> &'static [f64; 256] {
            static TABLE: ::std::sync::OnceLock<[f64; 256]> = ::std::sync::OnceLock::new();
            TABLE.get_or_init(|| {
                let mut table = [0.0f64; 256];
                for (i, v) in table.iter_mut().enumerate().skip(1) {
                    *v = (i as f64).log2() as f32 as f64;
                }
                table
            })
        }

        #[inline(always)]
        pub fn fast_log2(v: usize) -> f64 {
            if v < 256 {
                return log2_table()[v];
            }
            (v as f64).log2()
        }

        /// `BrotliBitsEntropy`.
        pub fn bits_entropy(population: &[u32]) -> f64 {
            let mut sum: usize = 0;
            let mut retval = 0.0f64;
            for &p in population {
                let p = p as usize;
                sum += p;
                retval -= p as f64 * fast_log2(p);
            }
            if sum != 0 {
                retval += sum as f64 * fast_log2(sum);
            }
            if retval < sum as f64 {
                retval = sum as f64;
            }
            retval
        }

        #[derive(Clone, Copy, Default)]
        pub struct HuffmanTree {
            pub total_count: u32,
            pub index_left: i16,
            pub index_right_or_value: i16,
        }

        #[inline(always)]
        fn huffman_tree(count: u32, left: i16, right: i16) -> HuffmanTree {
            HuffmanTree {
                total_count: count,
                index_left: left,
                index_right_or_value: right,
            }
        }

        pub fn set_depth(p0: i32, pool: &[HuffmanTree], depth: &mut [u8], max_depth: i32) -> bool {
            let mut stack = [0i32; 16];
            let mut level: i32 = 0;
            let mut p = p0;
            stack[0] = -1;
            loop {
                if pool[p as usize].index_left >= 0 {
                    level += 1;
                    if level > max_depth {
                        return false;
                    }
                    stack[level as usize] = pool[p as usize].index_right_or_value as i32;
                    p = pool[p as usize].index_left as i32;
                    continue;
                } else {
                    depth[pool[p as usize].index_right_or_value as usize] = level as u8;
                }
                while level >= 0 && stack[level as usize] == -1 {
                    level -= 1;
                }
                if level < 0 {
                    return true;
                }
                p = stack[level as usize];
                stack[level as usize] = -1;
            }
        }

        const SHELL_GAPS: [usize; 6] = [132, 57, 23, 10, 4, 1];

        fn sort_huffman_tree_items(
            items: &mut [HuffmanTree],
            n: usize,
            comparator: fn(&HuffmanTree, &HuffmanTree) -> bool,
        ) {
            if n < 13 {
                for i in 1..n {
                    let tmp = items[i];
                    let mut k = i;
                    let mut j = i - 1;
                    while comparator(&tmp, &items[j]) {
                        items[k] = items[j];
                        k = j;
                        if j == 0 {
                            break;
                        }
                        j -= 1;
                    }
                    items[k] = tmp;
                }
            } else {
                let start = if n < 57 { 2 } else { 0 };
                for &gap in &SHELL_GAPS[start..] {
                    let mut i = gap;
                    while i < n {
                        let mut j = i;
                        let tmp = items[i];
                        while j >= gap && comparator(&tmp, &items[j - gap]) {
                            items[j] = items[j - gap];
                            j -= gap;
                        }
                        items[j] = tmp;
                        i += 1;
                    }
                }
            }
        }

        fn sort_huffman_tree_full(v0: &HuffmanTree, v1: &HuffmanTree) -> bool {
            if v0.total_count != v1.total_count {
                return v0.total_count < v1.total_count;
            }
            v0.index_right_or_value > v1.index_right_or_value
        }

        fn sort_huffman_tree_fast(v0: &HuffmanTree, v1: &HuffmanTree) -> bool {
            v0.total_count < v1.total_count
        }

        /// `BrotliCreateHuffmanTree`: `tree` holds at least 2 * length + 1 nodes.
        pub fn create_huffman_tree(
            data: &[u32],
            length: usize,
            tree_limit: i32,
            tree: &mut [HuffmanTree],
            depth: &mut [u8],
        ) {
            let sentinel = huffman_tree(u32::MAX, -1, -1);
            let mut count_limit: u32 = 1;
            loop {
                let mut n = 0usize;
                let mut i = length;
                while i != 0 {
                    i -= 1;
                    if data[i] != 0 {
                        let count = data[i].max(count_limit);
                        tree[n] = huffman_tree(count, -1, i as i16);
                        n += 1;
                    }
                }
                if n == 1 {
                    depth[tree[0].index_right_or_value as usize] = 1;
                    break;
                }
                sort_huffman_tree_items(tree, n, sort_huffman_tree_full);
                tree[n] = sentinel;
                tree[n + 1] = sentinel;
                let mut i = 0usize;
                let mut j = n + 1;
                let mut k = n - 1;
                while k != 0 {
                    let left;
                    let right;
                    if tree[i].total_count <= tree[j].total_count {
                        left = i;
                        i += 1;
                    } else {
                        left = j;
                        j += 1;
                    }
                    if tree[i].total_count <= tree[j].total_count {
                        right = i;
                        i += 1;
                    } else {
                        right = j;
                        j += 1;
                    }
                    let j_end = 2 * n - k;
                    tree[j_end].total_count =
                        tree[left].total_count.wrapping_add(tree[right].total_count);
                    tree[j_end].index_left = left as i16;
                    tree[j_end].index_right_or_value = right as i16;
                    tree[j_end + 1] = sentinel;
                    k -= 1;
                }
                if set_depth((2 * n - 1) as i32, tree, depth, tree_limit) {
                    break;
                }
                count_limit = count_limit.wrapping_mul(2);
            }
        }

        fn reverse(v: &mut [u8], start: usize, end: usize) {
            v[start..end].reverse();
        }

        fn write_huffman_tree_repetitions(
            previous_value: u8,
            value: u8,
            mut repetitions: usize,
            tree_size: &mut usize,
            tree: &mut [u8],
            extra_bits_data: &mut [u8],
        ) {
            if previous_value != value {
                tree[*tree_size] = value;
                extra_bits_data[*tree_size] = 0;
                *tree_size += 1;
                repetitions -= 1;
            }
            if repetitions == 7 {
                tree[*tree_size] = value;
                extra_bits_data[*tree_size] = 0;
                *tree_size += 1;
                repetitions -= 1;
            }
            if repetitions < 3 {
                for _ in 0..repetitions {
                    tree[*tree_size] = value;
                    extra_bits_data[*tree_size] = 0;
                    *tree_size += 1;
                }
            } else {
                let start = *tree_size;
                repetitions -= 3;
                loop {
                    tree[*tree_size] = REPEAT_PREVIOUS_CODE_LENGTH;
                    extra_bits_data[*tree_size] = (repetitions & 0x3) as u8;
                    *tree_size += 1;
                    repetitions >>= 2;
                    if repetitions == 0 {
                        break;
                    }
                    repetitions -= 1;
                }
                reverse(tree, start, *tree_size);
                reverse(extra_bits_data, start, *tree_size);
            }
        }

        fn write_huffman_tree_repetitions_zeros(
            mut repetitions: usize,
            tree_size: &mut usize,
            tree: &mut [u8],
            extra_bits_data: &mut [u8],
        ) {
            if repetitions == 11 {
                tree[*tree_size] = 0;
                extra_bits_data[*tree_size] = 0;
                *tree_size += 1;
                repetitions -= 1;
            }
            if repetitions < 3 {
                for _ in 0..repetitions {
                    tree[*tree_size] = 0;
                    extra_bits_data[*tree_size] = 0;
                    *tree_size += 1;
                }
            } else {
                let start = *tree_size;
                repetitions -= 3;
                loop {
                    tree[*tree_size] = REPEAT_ZERO_CODE_LENGTH;
                    extra_bits_data[*tree_size] = (repetitions & 0x7) as u8;
                    *tree_size += 1;
                    repetitions >>= 3;
                    if repetitions == 0 {
                        break;
                    }
                    repetitions -= 1;
                }
                reverse(tree, start, *tree_size);
                reverse(extra_bits_data, start, *tree_size);
            }
        }

        /// `BrotliOptimizeHuffmanCountsForRle`.
        pub fn optimize_huffman_counts_for_rle(
            mut length: usize,
            counts: &mut [u32],
            good_for_rle: &mut [u8],
        ) {
            let mut nonzero_count = 0usize;
            let streak_limit: usize = 1240;
            for i in 0..length {
                if counts[i] != 0 {
                    nonzero_count += 1;
                }
            }
            if nonzero_count < 16 {
                return;
            }
            while length != 0 && counts[length - 1] == 0 {
                length -= 1;
            }
            if length == 0 {
                return;
            }
            {
                let mut nonzeros = 0usize;
                let mut smallest_nonzero: u32 = 1 << 30;
                for i in 0..length {
                    if counts[i] != 0 {
                        nonzeros += 1;
                        if smallest_nonzero > counts[i] {
                            smallest_nonzero = counts[i];
                        }
                    }
                }
                if nonzeros < 5 {
                    return;
                }
                if smallest_nonzero < 4 {
                    let zeros = length - nonzeros;
                    if zeros < 6 {
                        for i in 1..length - 1 {
                            if counts[i - 1] != 0 && counts[i] == 0 && counts[i + 1] != 0 {
                                counts[i] = 1;
                            }
                        }
                    }
                }
                if nonzeros < 28 {
                    return;
                }
            }
            for v in good_for_rle[..length].iter_mut() {
                *v = 0;
            }
            {
                let mut symbol = counts[0];
                let mut step = 0usize;
                for i in 0..=length {
                    if i == length || counts[i] != symbol {
                        if (symbol == 0 && step >= 5) || (symbol != 0 && step >= 7) {
                            for k in 0..step {
                                good_for_rle[i - k - 1] = 1;
                            }
                        }
                        step = 1;
                        if i != length {
                            symbol = counts[i];
                        }
                    } else {
                        step += 1;
                    }
                }
            }
            let mut stride: usize = 0;
            let mut limit: usize =
                256 * (counts[0] as usize + counts[1] as usize + counts[2] as usize) / 3 + 420;
            let mut sum: usize = 0;
            for i in 0..=length {
                if i == length
                    || good_for_rle[i] != 0
                    || (i != 0 && good_for_rle[i - 1] != 0)
                    || (256usize
                        .wrapping_mul(counts[i] as usize)
                        .wrapping_sub(limit)
                        .wrapping_add(streak_limit))
                        >= 2 * streak_limit
                {
                    if stride >= 4 || (stride >= 3 && sum == 0) {
                        let mut count = (sum + stride / 2) / stride;
                        if count == 0 {
                            count = 1;
                        }
                        if sum == 0 {
                            count = 0;
                        }
                        for k in 0..stride {
                            counts[i - k - 1] = count as u32;
                        }
                    }
                    stride = 0;
                    sum = 0;
                    if i + 2 < length {
                        limit = 256
                            * (counts[i] as usize + counts[i + 1] as usize + counts[i + 2] as usize)
                            / 3
                            + 420;
                    } else if i < length {
                        limit = 256 * counts[i] as usize;
                    } else {
                        limit = 0;
                    }
                }
                stride += 1;
                if i != length {
                    sum += counts[i] as usize;
                    if stride >= 4 {
                        limit = (256 * sum + stride / 2) / stride;
                    }
                    if stride == 4 {
                        limit += 120;
                    }
                }
            }
        }

        fn decide_over_rle_use(depth: &[u8], length: usize) -> (bool, bool) {
            let mut total_reps_zero = 0usize;
            let mut total_reps_non_zero = 0usize;
            let mut count_reps_zero = 1usize;
            let mut count_reps_non_zero = 1usize;
            let mut i = 0;
            while i < length {
                let value = depth[i];
                let mut reps = 1;
                let mut k = i + 1;
                while k < length && depth[k] == value {
                    reps += 1;
                    k += 1;
                }
                if reps >= 3 && value == 0 {
                    total_reps_zero += reps;
                    count_reps_zero += 1;
                }
                if reps >= 4 && value != 0 {
                    total_reps_non_zero += reps;
                    count_reps_non_zero += 1;
                }
                i += reps;
            }
            (
                total_reps_non_zero > count_reps_non_zero * 2,
                total_reps_zero > count_reps_zero * 2,
            )
        }

        /// `BrotliWriteHuffmanTree`.
        pub fn write_huffman_tree(
            depth: &[u8],
            length: usize,
            tree_size: &mut usize,
            tree: &mut [u8],
            extra_bits_data: &mut [u8],
        ) {
            let mut previous_value = INITIAL_REPEATED_CODE_LENGTH;
            let mut use_rle_for_non_zero = false;
            let mut use_rle_for_zero = false;
            let mut new_length = length;
            for i in 0..length {
                if depth[length - i - 1] == 0 {
                    new_length -= 1;
                } else {
                    break;
                }
            }
            if length > 50 {
                let (a, b) = decide_over_rle_use(depth, new_length);
                use_rle_for_non_zero = a;
                use_rle_for_zero = b;
            }
            let mut i = 0;
            while i < new_length {
                let value = depth[i];
                let mut reps = 1;
                if (value != 0 && use_rle_for_non_zero) || (value == 0 && use_rle_for_zero) {
                    let mut k = i + 1;
                    while k < new_length && depth[k] == value {
                        reps += 1;
                        k += 1;
                    }
                }
                if value == 0 {
                    write_huffman_tree_repetitions_zeros(reps, tree_size, tree, extra_bits_data);
                } else {
                    write_huffman_tree_repetitions(
                        previous_value,
                        value,
                        reps,
                        tree_size,
                        tree,
                        extra_bits_data,
                    );
                    previous_value = value;
                }
                i += reps;
            }
        }

        fn reverse_bits(num_bits: usize, mut bits: u16) -> u16 {
            const LUT: [usize; 16] = [
                0x00, 0x08, 0x04, 0x0C, 0x02, 0x0A, 0x06, 0x0E, 0x01, 0x09, 0x05, 0x0D, 0x03, 0x0B,
                0x07, 0x0F,
            ];
            let mut retval = LUT[(bits & 0x0F) as usize];
            let mut i = 4;
            while i < num_bits {
                retval <<= 4;
                bits >>= 4;
                retval |= LUT[(bits & 0x0F) as usize];
                i += 4;
            }
            retval >>= 0usize.wrapping_sub(num_bits) & 0x03;
            retval as u16
        }

        /// `BrotliConvertBitDepthsToSymbols`.
        pub fn convert_bit_depths_to_symbols(depth: &[u8], len: usize, bits: &mut [u16]) {
            let mut bl_count = [0u16; 16];
            let mut next_code = [0u16; 16];
            for i in 0..len {
                bl_count[depth[i] as usize] += 1;
            }
            bl_count[0] = 0;
            next_code[0] = 0;
            let mut code: i32 = 0;
            for i in 1..16 {
                code = (code + bl_count[i - 1] as i32) << 1;
                next_code[i] = code as u16;
            }
            for i in 0..len {
                if depth[i] != 0 {
                    bits[i] = reverse_bits(depth[i] as usize, next_code[depth[i] as usize]);
                    next_code[depth[i] as usize] = next_code[depth[i] as usize].wrapping_add(1);
                }
            }
        }

        const STORAGE_ORDER: [u8; CODE_LENGTH_CODES] =
            [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15];

        fn store_huffman_tree_of_huffman_tree_to_bit_mask(
            num_codes: i32,
            code_length_bitdepth: &[u8],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            const SYMBOLS: [u8; 6] = [0, 7, 3, 2, 1, 15];
            const BIT_LENGTHS: [u8; 6] = [2, 4, 3, 2, 2, 4];
            let mut skip_some = 0usize;
            let mut codes_to_store = CODE_LENGTH_CODES;
            if num_codes > 1 {
                while codes_to_store > 0 {
                    if code_length_bitdepth[STORAGE_ORDER[codes_to_store - 1] as usize] != 0 {
                        break;
                    }
                    codes_to_store -= 1;
                }
            }
            if code_length_bitdepth[STORAGE_ORDER[0] as usize] == 0
                && code_length_bitdepth[STORAGE_ORDER[1] as usize] == 0
            {
                skip_some = 2;
                if code_length_bitdepth[STORAGE_ORDER[2] as usize] == 0 {
                    skip_some = 3;
                }
            }
            write_bits(2, skip_some as u64, storage_ix, storage);
            for i in skip_some..codes_to_store {
                let l = code_length_bitdepth[STORAGE_ORDER[i] as usize] as usize;
                write_bits(
                    BIT_LENGTHS[l] as usize,
                    SYMBOLS[l] as u64,
                    storage_ix,
                    storage,
                );
            }
        }

        fn store_huffman_tree_to_bit_mask(
            huffman_tree_size: usize,
            huffman_tree: &[u8],
            huffman_tree_extra_bits: &[u8],
            code_length_bitdepth: &[u8],
            code_length_bitdepth_symbols: &[u16],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            for i in 0..huffman_tree_size {
                let ix = huffman_tree[i] as usize;
                write_bits(
                    code_length_bitdepth[ix] as usize,
                    code_length_bitdepth_symbols[ix] as u64,
                    storage_ix,
                    storage,
                );
                match ix as u8 {
                    REPEAT_PREVIOUS_CODE_LENGTH => {
                        write_bits(2, huffman_tree_extra_bits[i] as u64, storage_ix, storage)
                    }
                    REPEAT_ZERO_CODE_LENGTH => {
                        write_bits(3, huffman_tree_extra_bits[i] as u64, storage_ix, storage)
                    }
                    _ => {}
                }
            }
        }

        fn store_simple_huffman_tree(
            depths: &[u8],
            symbols: &mut [usize; 4],
            num_symbols: usize,
            max_bits: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            write_bits(2, 1, storage_ix, storage);
            write_bits(2, (num_symbols - 1) as u64, storage_ix, storage);
            for i in 0..num_symbols {
                for j in i + 1..num_symbols {
                    if depths[symbols[j]] < depths[symbols[i]] {
                        symbols.swap(j, i);
                    }
                }
            }
            if num_symbols == 2 {
                write_bits(max_bits, symbols[0] as u64, storage_ix, storage);
                write_bits(max_bits, symbols[1] as u64, storage_ix, storage);
            } else if num_symbols == 3 {
                write_bits(max_bits, symbols[0] as u64, storage_ix, storage);
                write_bits(max_bits, symbols[1] as u64, storage_ix, storage);
                write_bits(max_bits, symbols[2] as u64, storage_ix, storage);
            } else {
                write_bits(max_bits, symbols[0] as u64, storage_ix, storage);
                write_bits(max_bits, symbols[1] as u64, storage_ix, storage);
                write_bits(max_bits, symbols[2] as u64, storage_ix, storage);
                write_bits(max_bits, symbols[3] as u64, storage_ix, storage);
                write_bits(
                    1,
                    if depths[symbols[0]] == 1 { 1 } else { 0 },
                    storage_ix,
                    storage,
                );
            }
        }

        /// `BrotliStoreHuffmanTree`.
        pub fn store_huffman_tree(
            depths: &[u8],
            num: usize,
            tree: &mut [HuffmanTree],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut huffman_tree = [0u8; NUM_COMMAND_SYMBOLS];
            let mut huffman_tree_extra_bits = [0u8; NUM_COMMAND_SYMBOLS];
            let mut huffman_tree_size = 0usize;
            let mut code_length_bitdepth = [0u8; CODE_LENGTH_CODES];
            let mut code_length_bitdepth_symbols = [0u16; CODE_LENGTH_CODES];
            let mut huffman_tree_histogram = [0u32; CODE_LENGTH_CODES];
            let mut num_codes = 0i32;
            let mut code = 0usize;
            write_huffman_tree(
                depths,
                num,
                &mut huffman_tree_size,
                &mut huffman_tree,
                &mut huffman_tree_extra_bits,
            );
            for i in 0..huffman_tree_size {
                huffman_tree_histogram[huffman_tree[i] as usize] += 1;
            }
            for i in 0..CODE_LENGTH_CODES {
                if huffman_tree_histogram[i] != 0 {
                    if num_codes == 0 {
                        code = i;
                        num_codes = 1;
                    } else if num_codes == 1 {
                        num_codes = 2;
                        break;
                    }
                }
            }
            create_huffman_tree(
                &huffman_tree_histogram,
                CODE_LENGTH_CODES,
                5,
                tree,
                &mut code_length_bitdepth,
            );
            convert_bit_depths_to_symbols(
                &code_length_bitdepth,
                CODE_LENGTH_CODES,
                &mut code_length_bitdepth_symbols,
            );
            store_huffman_tree_of_huffman_tree_to_bit_mask(
                num_codes,
                &code_length_bitdepth,
                storage_ix,
                storage,
            );
            if num_codes == 1 {
                code_length_bitdepth[code] = 0;
            }
            store_huffman_tree_to_bit_mask(
                huffman_tree_size,
                &huffman_tree,
                &huffman_tree_extra_bits,
                &code_length_bitdepth,
                &code_length_bitdepth_symbols,
                storage_ix,
                storage,
            );
        }

        /// `BuildAndStoreHuffmanTree`.
        pub fn build_and_store_huffman_tree(
            histogram: &[u32],
            histogram_length: usize,
            alphabet_size: usize,
            tree: &mut [HuffmanTree],
            depth: &mut [u8],
            bits: &mut [u16],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut count = 0usize;
            let mut s4 = [0usize; 4];
            let mut max_bits = 0usize;
            for i in 0..histogram_length {
                if histogram[i] != 0 {
                    if count < 4 {
                        s4[count] = i;
                    } else if count > 4 {
                        break;
                    }
                    count += 1;
                }
            }
            {
                let mut max_bits_counter = alphabet_size - 1;
                while max_bits_counter != 0 {
                    max_bits_counter >>= 1;
                    max_bits += 1;
                }
            }
            if count <= 1 {
                write_bits(4, 1, storage_ix, storage);
                write_bits(max_bits, s4[0] as u64, storage_ix, storage);
                depth[s4[0]] = 0;
                bits[s4[0]] = 0;
                return;
            }
            for v in depth[..histogram_length].iter_mut() {
                *v = 0;
            }
            create_huffman_tree(histogram, histogram_length, 15, tree, depth);
            convert_bit_depths_to_symbols(depth, histogram_length, bits);
            if count <= 4 {
                store_simple_huffman_tree(depth, &mut s4, count, max_bits, storage_ix, storage);
            } else {
                store_huffman_tree(depth, histogram_length, tree, storage_ix, storage);
            }
        }

        const CODE_LENGTH_DEPTH: [u8; 18] = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 0, 4, 4];
        const CODE_LENGTH_BITS: [u32; 18] =
            [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 15, 31, 0, 11, 7];

        /// `kZeroRepsBits`/`Depth` and `kNonZeroRepsBits`/`Depth` (entropy_encode_static.h): the code
        /// length codes of a run, written with the static code length code.
        struct RepsTables {
            zero_bits: [u64; NUM_COMMAND_SYMBOLS],
            zero_depth: [u32; NUM_COMMAND_SYMBOLS],
            non_zero_bits: [u64; NUM_COMMAND_SYMBOLS],
            non_zero_depth: [u32; NUM_COMMAND_SYMBOLS],
        }

        fn reps_tables() -> &'static RepsTables {
            static TABLES: ::std::sync::OnceLock<Box<RepsTables>> = ::std::sync::OnceLock::new();
            TABLES.get_or_init(|| {
                let mut t = Box::new(RepsTables {
                    zero_bits: [0; NUM_COMMAND_SYMBOLS],
                    zero_depth: [0; NUM_COMMAND_SYMBOLS],
                    non_zero_bits: [0; NUM_COMMAND_SYMBOLS],
                    non_zero_depth: [0; NUM_COMMAND_SYMBOLS],
                });
                // A run is coded as the codes (with extra bits) BrotliWriteHuffmanTree emits for it.
                let code = |symbols: &[u8], extra: &[u8]| -> (u64, u32) {
                    let mut bits = 0u64;
                    let mut depth = 0u32;
                    for (&s, &e) in symbols.iter().zip(extra) {
                        bits |= (CODE_LENGTH_BITS[s as usize] as u64) << depth;
                        depth += CODE_LENGTH_DEPTH[s as usize] as u32;
                        let n = match s {
                            REPEAT_PREVIOUS_CODE_LENGTH => 2,
                            REPEAT_ZERO_CODE_LENGTH => 3,
                            _ => 0,
                        };
                        bits |= (e as u64) << depth;
                        depth += n;
                    }
                    (bits, depth)
                };
                for reps in 0..NUM_COMMAND_SYMBOLS {
                    let mut tree = [0u8; 64];
                    let mut extra = [0u8; 64];
                    let mut size = 0;
                    if reps >= 3 || reps == 1 || reps == 2 {
                        write_huffman_tree_repetitions_zeros(reps, &mut size, &mut tree, &mut extra);
                    }
                    let (b, d) = code(&tree[..size], &extra[..size]);
                    t.zero_bits[reps] = b;
                    t.zero_depth[reps] = d;
                    // Non-zero runs: reps + 3 repetitions of the value just written, in repeat codes only.
                    let mut size = 0;
                    let mut r = reps;
                    loop {
                        tree[size] = REPEAT_PREVIOUS_CODE_LENGTH;
                        extra[size] = (r & 3) as u8;
                        size += 1;
                        r >>= 2;
                        if r == 0 {
                            break;
                        }
                        r -= 1;
                    }
                    tree[..size].reverse();
                    extra[..size].reverse();
                    let (b, d) = code(&tree[..size], &extra[..size]);
                    t.non_zero_bits[reps] = b;
                    t.non_zero_depth[reps] = d;
                }
                t
            })
        }

        fn store_static_code_length_code(storage_ix: &mut usize, storage: &mut [u8]) {
            write_bits(40, 0x0000FF_55555554u64, storage_ix, storage);
        }

        /// `BrotliBuildAndStoreHuffmanTreeFast`.
        pub fn build_and_store_huffman_tree_fast(
            tree: &mut [HuffmanTree],
            histogram: &[u32],
            histogram_total: usize,
            max_bits: usize,
            depth: &mut [u8],
            bits: &mut [u16],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut count = 0usize;
            let mut symbols = [0usize; 4];
            let mut length = 0usize;
            let mut total = histogram_total;
            while total != 0 {
                if histogram[length] != 0 {
                    if count < 4 {
                        symbols[count] = length;
                    }
                    count += 1;
                    total -= histogram[length] as usize;
                }
                length += 1;
            }
            if count <= 1 {
                write_bits(4, 1, storage_ix, storage);
                write_bits(max_bits, symbols[0] as u64, storage_ix, storage);
                depth[symbols[0]] = 0;
                bits[symbols[0]] = 0;
                return;
            }
            for v in depth[..length].iter_mut() {
                *v = 0;
            }
            {
                let mut count_limit: u32 = 1;
                loop {
                    let mut node = 0usize;
                    let mut l = length;
                    while l != 0 {
                        l -= 1;
                        if histogram[l] != 0 {
                            if histogram[l] >= count_limit {
                                tree[node] = huffman_tree(histogram[l], -1, l as i16);
                            } else {
                                tree[node] = huffman_tree(count_limit, -1, l as i16);
                            }
                            node += 1;
                        }
                    }
                    let n = node as i32;
                    let mut i: i32 = 0;
                    let mut j: i32 = n + 1;
                    sort_huffman_tree_items(tree, n as usize, sort_huffman_tree_fast);
                    let sentinel = huffman_tree(u32::MAX, -1, -1);
                    tree[node] = sentinel;
                    node += 1;
                    tree[node] = sentinel;
                    node += 1;
                    let mut k = n - 1;
                    while k > 0 {
                        let left;
                        let right;
                        if tree[i as usize].total_count <= tree[j as usize].total_count {
                            left = i;
                            i += 1;
                        } else {
                            left = j;
                            j += 1;
                        }
                        if tree[i as usize].total_count <= tree[j as usize].total_count {
                            right = i;
                            i += 1;
                        } else {
                            right = j;
                            j += 1;
                        }
                        tree[node - 1].total_count = tree[left as usize]
                            .total_count
                            .wrapping_add(tree[right as usize].total_count);
                        tree[node - 1].index_left = left as i16;
                        tree[node - 1].index_right_or_value = right as i16;
                        tree[node] = sentinel;
                        node += 1;
                        k -= 1;
                    }
                    if set_depth(2 * n - 1, tree, depth, 14) {
                        break;
                    }
                    count_limit = count_limit.wrapping_mul(2);
                }
            }
            convert_bit_depths_to_symbols(depth, length, bits);
            if count <= 4 {
                write_bits(2, 1, storage_ix, storage);
                write_bits(2, (count - 1) as u64, storage_ix, storage);
                for i in 0..count {
                    for j in i + 1..count {
                        if depth[symbols[j]] < depth[symbols[i]] {
                            symbols.swap(j, i);
                        }
                    }
                }
                if count == 2 {
                    write_bits(max_bits, symbols[0] as u64, storage_ix, storage);
                    write_bits(max_bits, symbols[1] as u64, storage_ix, storage);
                } else if count == 3 {
                    write_bits(max_bits, symbols[0] as u64, storage_ix, storage);
                    write_bits(max_bits, symbols[1] as u64, storage_ix, storage);
                    write_bits(max_bits, symbols[2] as u64, storage_ix, storage);
                } else {
                    write_bits(max_bits, symbols[0] as u64, storage_ix, storage);
                    write_bits(max_bits, symbols[1] as u64, storage_ix, storage);
                    write_bits(max_bits, symbols[2] as u64, storage_ix, storage);
                    write_bits(max_bits, symbols[3] as u64, storage_ix, storage);
                    write_bits(
                        1,
                        if depth[symbols[0]] == 1 { 1 } else { 0 },
                        storage_ix,
                        storage,
                    );
                }
            } else {
                let reps_tables = reps_tables();
                let mut previous_value: u8 = 8;
                store_static_code_length_code(storage_ix, storage);
                let mut i = 0;
                while i < length {
                    let value = depth[i];
                    let mut reps = 1usize;
                    let mut k = i + 1;
                    while k < length && depth[k] == value {
                        reps += 1;
                        k += 1;
                    }
                    i += reps;
                    if value == 0 {
                        write_bits(
                            reps_tables.zero_depth[reps] as usize,
                            reps_tables.zero_bits[reps],
                            storage_ix,
                            storage,
                        );
                    } else {
                        if previous_value != value {
                            write_bits(
                                CODE_LENGTH_DEPTH[value as usize] as usize,
                                CODE_LENGTH_BITS[value as usize] as u64,
                                storage_ix,
                                storage,
                            );
                            reps -= 1;
                        }
                        if reps < 3 {
                            while reps != 0 {
                                reps -= 1;
                                write_bits(
                                    CODE_LENGTH_DEPTH[value as usize] as usize,
                                    CODE_LENGTH_BITS[value as usize] as u64,
                                    storage_ix,
                                    storage,
                                );
                            }
                        } else {
                            reps -= 3;
                            write_bits(
                                reps_tables.non_zero_depth[reps] as usize,
                                reps_tables.non_zero_bits[reps],
                                storage_ix,
                                storage,
                            );
                        }
                        previous_value = value;
                    }
                }
            }
        }

        // ---- qualities 0 and 1: compress_fragment.c and compress_fragment_two_pass.c ----

        const FRAGMENT_MAX_DISTANCE: isize = max_backward_limit(18) as isize;

        pub struct OnePassArena {
            lit_depth: [u8; 256],
            lit_bits: [u16; 256],
            cmd_depth: [u8; 128],
            cmd_bits: [u16; 128],
            cmd_histo: [u32; 128],
            cmd_code: [u8; 512],
            cmd_code_numbits: usize,
            tree: [HuffmanTree; 2 * NUM_LITERAL_SYMBOLS + 1],
            histogram: [u32; 256],
            tmp_depth: [u8; NUM_COMMAND_SYMBOLS],
            tmp_bits: [u16; 64],
        }

        impl OnePassArena {
            /// `InitCommandPrefixCodes`.
            pub fn new() -> Box<OnePassArena> {
                const DEPTHS: [u8; 124] = [
                    0, 4, 4, 5, 6, 6, 7, 7, 7, 7, 7, 8, 8, 8, 8, 8, 0, 0, 0, 4, 4, 4, 4, 4, 5, 5, 6, 6,
                    6, 6, 7, 7, 7, 7, 10, 10, 10, 10, 10, 10, 0, 4, 4, 5, 5, 5, 6, 6, 7, 8, 8, 9, 10,
                    10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                    0, 0, 0, 6, 6, 6, 6, 6, 6, 5, 5, 5, 5, 5, 5, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5,
                    6, 6, 7, 7, 7, 8, 10, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12,
                ];
                const BITS: [u16; 124] = [
                    0, 0, 8, 9, 3, 35, 7, 71, 39, 103, 23, 47, 175, 111, 239, 31, 0, 0, 0, 4, 12, 2,
                    10, 6, 13, 29, 11, 43, 27, 59, 87, 55, 15, 79, 319, 831, 191, 703, 447, 959, 0, 14,
                    1, 25, 5, 21, 19, 51, 119, 159, 95, 223, 479, 991, 63, 575, 127, 639, 383, 895,
                    255, 767, 511, 1023, 14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 27, 59, 7,
                    39, 23, 55, 30, 1, 17, 9, 25, 5, 0, 8, 4, 12, 2, 10, 6, 21, 13, 29, 3, 19, 11, 15,
                    47, 31, 95, 63, 127, 255, 767, 2815, 1791, 3839, 511, 2559, 1535, 3583, 1023, 3071,
                    2047, 4095,
                ];
                const CODE: [u8; 57] = [
                    0xff, 0x77, 0xd5, 0xbf, 0xe7, 0xde, 0xea, 0x9e, 0x51, 0x5d, 0xde, 0xc6, 0x70, 0x57,
                    0xbc, 0x58, 0x58, 0x58, 0xd8, 0xd8, 0x58, 0xd5, 0xcb, 0x8c, 0xea, 0xe0, 0xc3, 0x87,
                    0x1f, 0x83, 0xc1, 0x60, 0x1c, 0x67, 0xb2, 0xaa, 0x06, 0x83, 0xc1, 0x60, 0x30, 0x18,
                    0xcc, 0xa1, 0xce, 0x88, 0x54, 0x94, 0x46, 0xe1, 0xb0, 0xd0, 0x4e, 0xb2, 0xf7, 0x04,
                    0x00,
                ];
                let mut arena = Box::new(OnePassArena {
                    lit_depth: [0; 256],
                    lit_bits: [0; 256],
                    cmd_depth: [0; 128],
                    cmd_bits: [0; 128],
                    cmd_histo: [0; 128],
                    cmd_code: [0; 512],
                    cmd_code_numbits: 448,
                    tree: [HuffmanTree::default(); 2 * NUM_LITERAL_SYMBOLS + 1],
                    histogram: [0; 256],
                    tmp_depth: [0; NUM_COMMAND_SYMBOLS],
                    tmp_bits: [0; 64],
                });
                arena.cmd_code[..CODE.len()].copy_from_slice(&CODE);
                arena.cmd_depth[..DEPTHS.len()].copy_from_slice(&DEPTHS);
                arena.cmd_bits[..BITS.len()].copy_from_slice(&BITS);
                arena
            }
        }

        #[inline(always)]
        fn fragment_hash(data: &[u8], p: usize, shift: usize) -> u32 {
            let h = (load64(data, p) << 24).wrapping_mul(HASH_MUL32 as u64);
            (h >> shift) as u32
        }

        #[inline(always)]
        fn hash_bytes_at_offset(v: u64, offset: usize, shift: usize) -> u32 {
            let h = ((v >> (8 * offset)) << 24).wrapping_mul(HASH_MUL32 as u64);
            (h >> shift) as u32
        }

        #[inline(always)]
        fn is_match5(data: &[u8], p1: usize, p2: usize) -> bool {
            load32(data, p1) == load32(data, p2) && data[p1 + 4] == data[p2 + 4]
        }

        /// `FindMatchLengthWithLimit`.
        #[inline(always)]
        pub fn find_match_length_with_limit(
            data1: &[u8],
            s1: usize,
            data2: &[u8],
            s2: usize,
            limit: usize,
        ) -> usize {
            let mut matched = 0;
            let mut limit = limit;
            while limit >= 8 {
                let x = load64(data2, s2 + matched) ^ load64(data1, s1 + matched);
                if x != 0 {
                    return matched + (x.trailing_zeros() as usize >> 3);
                }
                matched += 8;
                limit -= 8;
            }
            while limit != 0 && data1[s1 + matched] == data2[s2 + matched] {
                limit -= 1;
                matched += 1;
            }
            matched
        }

        fn build_and_store_literal_prefix_code(
            s: &mut OnePassArena,
            input: &[u8],
            input_size: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) -> usize {
            let histogram = &mut s.histogram;
            *histogram = [0; 256];
            let mut histogram_total;
            if input_size < (1 << 15) {
                for &b in &input[..input_size] {
                    histogram[b as usize] += 1;
                }
                histogram_total = input_size;
                for h in histogram.iter_mut() {
                    let adjust = 2 * (*h).min(11);
                    *h += adjust;
                    histogram_total += adjust as usize;
                }
            } else {
                const SAMPLE_RATE: usize = 29;
                let mut i = 0;
                while i < input_size {
                    histogram[input[i] as usize] += 1;
                    i += SAMPLE_RATE;
                }
                histogram_total = (input_size + SAMPLE_RATE - 1) / SAMPLE_RATE;
                for h in histogram.iter_mut() {
                    let adjust = 1 + 2 * (*h).min(11);
                    *h += adjust;
                    histogram_total += adjust as usize;
                }
            }
            build_and_store_huffman_tree_fast(
                &mut s.tree,
                &s.histogram,
                histogram_total,
                8,
                &mut s.lit_depth,
                &mut s.lit_bits,
                storage_ix,
                storage,
            );
            let mut literal_ratio = 0usize;
            for i in 0..256 {
                if s.histogram[i] != 0 {
                    literal_ratio += s.histogram[i] as usize * s.lit_depth[i] as usize;
                }
            }
            (literal_ratio * 125) / histogram_total
        }

        fn build_and_store_command_prefix_code_one_pass(
            s: &mut OnePassArena,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let depth = &mut s.cmd_depth;
            let bits = &mut s.cmd_bits;
            let tmp_depth = &mut s.tmp_depth;
            let tmp_bits = &mut s.tmp_bits;
            *tmp_depth = [0; NUM_COMMAND_SYMBOLS];
            create_huffman_tree(&s.cmd_histo, 64, 15, &mut s.tree, &mut depth[..]);
            create_huffman_tree(&s.cmd_histo[64..], 64, 14, &mut s.tree, &mut depth[64..]);
            tmp_depth[..24].copy_from_slice(&depth[..24]);
            tmp_depth[24..32].copy_from_slice(&depth[40..48]);
            tmp_depth[32..40].copy_from_slice(&depth[24..32]);
            tmp_depth[40..48].copy_from_slice(&depth[48..56]);
            tmp_depth[48..56].copy_from_slice(&depth[32..40]);
            tmp_depth[56..64].copy_from_slice(&depth[56..64]);
            convert_bit_depths_to_symbols(&tmp_depth[..], 64, &mut tmp_bits[..]);
            bits[..24].copy_from_slice(&tmp_bits[..24]);
            bits[24..32].copy_from_slice(&tmp_bits[32..40]);
            bits[32..40].copy_from_slice(&tmp_bits[48..56]);
            bits[40..48].copy_from_slice(&tmp_bits[24..32]);
            bits[48..56].copy_from_slice(&tmp_bits[40..48]);
            bits[56..64].copy_from_slice(&tmp_bits[56..64]);
            convert_bit_depths_to_symbols(&depth[64..], 64, &mut bits[64..]);
            {
                for v in tmp_depth[..64].iter_mut() {
                    *v = 0;
                }
                tmp_depth[..8].copy_from_slice(&depth[..8]);
                tmp_depth[64..72].copy_from_slice(&depth[8..16]);
                tmp_depth[128..136].copy_from_slice(&depth[16..24]);
                tmp_depth[192..200].copy_from_slice(&depth[24..32]);
                tmp_depth[384..392].copy_from_slice(&depth[32..40]);
                for i in 0..8 {
                    tmp_depth[128 + 8 * i] = depth[40 + i];
                    tmp_depth[256 + 8 * i] = depth[48 + i];
                    tmp_depth[448 + 8 * i] = depth[56 + i];
                }
                store_huffman_tree(
                    &tmp_depth[..],
                    NUM_COMMAND_SYMBOLS,
                    &mut s.tree,
                    storage_ix,
                    storage,
                );
            }
            store_huffman_tree(&depth[64..], 64, &mut s.tree, storage_ix, storage);
        }

        #[inline(always)]
        fn emit_insert_len_one_pass(
            insertlen: usize,
            depth: &[u8],
            bits: &[u16],
            histo: &mut [u32],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            if insertlen < 6 {
                let code = insertlen + 40;
                write_bits(depth[code] as usize, bits[code] as u64, storage_ix, storage);
                histo[code] += 1;
            } else if insertlen < 130 {
                let tail = insertlen - 2;
                let nbits = log2_floor_non_zero(tail) - 1;
                let prefix = tail >> nbits;
                let inscode = ((nbits as usize) << 1) + prefix + 42;
                write_bits(
                    depth[inscode] as usize,
                    bits[inscode] as u64,
                    storage_ix,
                    storage,
                );
                write_bits(
                    nbits as usize,
                    (tail - (prefix << nbits)) as u64,
                    storage_ix,
                    storage,
                );
                histo[inscode] += 1;
            } else if insertlen < 2114 {
                let tail = insertlen - 66;
                let nbits = log2_floor_non_zero(tail);
                let code = nbits as usize + 50;
                write_bits(depth[code] as usize, bits[code] as u64, storage_ix, storage);
                write_bits(
                    nbits as usize,
                    (tail - (1 << nbits)) as u64,
                    storage_ix,
                    storage,
                );
                histo[code] += 1;
            } else {
                write_bits(depth[61] as usize, bits[61] as u64, storage_ix, storage);
                write_bits(12, (insertlen - 2114) as u64, storage_ix, storage);
                histo[61] += 1;
            }
        }

        #[inline(always)]
        fn emit_long_insert_len(
            insertlen: usize,
            depth: &[u8],
            bits: &[u16],
            histo: &mut [u32],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            if insertlen < 22594 {
                write_bits(depth[62] as usize, bits[62] as u64, storage_ix, storage);
                write_bits(14, (insertlen - 6210) as u64, storage_ix, storage);
                histo[62] += 1;
            } else {
                write_bits(depth[63] as usize, bits[63] as u64, storage_ix, storage);
                write_bits(24, (insertlen - 22594) as u64, storage_ix, storage);
                histo[63] += 1;
            }
        }

        #[inline(always)]
        fn emit_copy_len_one_pass(
            copylen: usize,
            depth: &[u8],
            bits: &[u16],
            histo: &mut [u32],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            if copylen < 10 {
                write_bits(
                    depth[copylen + 14] as usize,
                    bits[copylen + 14] as u64,
                    storage_ix,
                    storage,
                );
                histo[copylen + 14] += 1;
            } else if copylen < 134 {
                let tail = copylen - 6;
                let nbits = log2_floor_non_zero(tail) - 1;
                let prefix = tail >> nbits;
                let code = ((nbits as usize) << 1) + prefix + 20;
                write_bits(depth[code] as usize, bits[code] as u64, storage_ix, storage);
                write_bits(
                    nbits as usize,
                    (tail - (prefix << nbits)) as u64,
                    storage_ix,
                    storage,
                );
                histo[code] += 1;
            } else if copylen < 2118 {
                let tail = copylen - 70;
                let nbits = log2_floor_non_zero(tail);
                let code = nbits as usize + 28;
                write_bits(depth[code] as usize, bits[code] as u64, storage_ix, storage);
                write_bits(
                    nbits as usize,
                    (tail - (1 << nbits)) as u64,
                    storage_ix,
                    storage,
                );
                histo[code] += 1;
            } else {
                write_bits(depth[39] as usize, bits[39] as u64, storage_ix, storage);
                write_bits(24, (copylen - 2118) as u64, storage_ix, storage);
                histo[39] += 1;
            }
        }

        #[inline(always)]
        fn emit_copy_len_last_distance_one_pass(
            copylen: usize,
            depth: &[u8],
            bits: &[u16],
            histo: &mut [u32],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            if copylen < 12 {
                write_bits(
                    depth[copylen - 4] as usize,
                    bits[copylen - 4] as u64,
                    storage_ix,
                    storage,
                );
                histo[copylen - 4] += 1;
            } else if copylen < 72 {
                let tail = copylen - 8;
                let nbits = log2_floor_non_zero(tail) - 1;
                let prefix = tail >> nbits;
                let code = ((nbits as usize) << 1) + prefix + 4;
                write_bits(depth[code] as usize, bits[code] as u64, storage_ix, storage);
                write_bits(
                    nbits as usize,
                    (tail - (prefix << nbits)) as u64,
                    storage_ix,
                    storage,
                );
                histo[code] += 1;
            } else if copylen < 136 {
                let tail = copylen - 8;
                let code = (tail >> 5) + 30;
                write_bits(depth[code] as usize, bits[code] as u64, storage_ix, storage);
                write_bits(5, (tail & 31) as u64, storage_ix, storage);
                write_bits(depth[64] as usize, bits[64] as u64, storage_ix, storage);
                histo[code] += 1;
                histo[64] += 1;
            } else if copylen < 2120 {
                let tail = copylen - 72;
                let nbits = log2_floor_non_zero(tail);
                let code = nbits as usize + 28;
                write_bits(depth[code] as usize, bits[code] as u64, storage_ix, storage);
                write_bits(
                    nbits as usize,
                    (tail - (1 << nbits)) as u64,
                    storage_ix,
                    storage,
                );
                write_bits(depth[64] as usize, bits[64] as u64, storage_ix, storage);
                histo[code] += 1;
                histo[64] += 1;
            } else {
                write_bits(depth[39] as usize, bits[39] as u64, storage_ix, storage);
                write_bits(24, (copylen - 2120) as u64, storage_ix, storage);
                write_bits(depth[64] as usize, bits[64] as u64, storage_ix, storage);
                histo[39] += 1;
                histo[64] += 1;
            }
        }

        #[inline(always)]
        fn emit_distance_one_pass(
            distance: usize,
            depth: &[u8],
            bits: &[u16],
            histo: &mut [u32],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let d = distance + 3;
            let nbits = log2_floor_non_zero(d) - 1;
            let prefix = (d >> nbits) & 1;
            let offset = (2 + prefix) << nbits;
            let distcode = 2 * (nbits as usize - 1) + prefix + 80;
            write_bits(
                depth[distcode] as usize,
                bits[distcode] as u64,
                storage_ix,
                storage,
            );
            write_bits(nbits as usize, (d - offset) as u64, storage_ix, storage);
            histo[distcode] += 1;
        }

        #[inline(always)]
        fn emit_literals(
            input: &[u8],
            len: usize,
            depth: &[u8],
            bits: &[u16],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            for &lit in &input[..len] {
                write_bits(
                    depth[lit as usize] as usize,
                    bits[lit as usize] as u64,
                    storage_ix,
                    storage,
                );
            }
        }

        fn store_meta_block_header_fragment(
            len: usize,
            is_uncompressed: bool,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut nibbles = 6;
            write_bits(1, 0, storage_ix, storage);
            if len <= 1 << 16 {
                nibbles = 4;
            } else if len <= 1 << 20 {
                nibbles = 5;
            }
            write_bits(2, nibbles - 4, storage_ix, storage);
            write_bits(nibbles as usize * 4, (len - 1) as u64, storage_ix, storage);
            write_bits(1, is_uncompressed as u64, storage_ix, storage);
        }

        fn update_bits(mut n_bits: usize, mut bits: u32, mut pos: usize, array: &mut [u8]) {
            while n_bits > 0 {
                let byte_pos = pos >> 3;
                let n_unchanged_bits = pos & 7;
                let n_changed_bits = n_bits.min(8 - n_unchanged_bits);
                let total_bits = n_unchanged_bits + n_changed_bits;
                let mask: u32 = (!((1u32 << total_bits) - 1)) | ((1u32 << n_unchanged_bits) - 1);
                let unchanged_bits = array[byte_pos] as u32 & mask;
                let changed_bits = bits & ((1u32 << n_changed_bits) - 1);
                array[byte_pos] = ((changed_bits << n_unchanged_bits) | unchanged_bits) as u8;
                n_bits -= n_changed_bits;
                bits >>= n_changed_bits;
                pos += n_changed_bits;
            }
        }

        fn rewind_bit_position(new_storage_ix: usize, storage_ix: &mut usize, storage: &mut [u8]) {
            let bitpos = new_storage_ix & 7;
            let mask = (1u32 << bitpos) - 1;
            storage[new_storage_ix >> 3] &= mask as u8;
            *storage_ix = new_storage_ix;
        }

        fn should_merge_block(s: &mut OnePassArena, data: &[u8], len: usize, depths: &[u8]) -> bool {
            const SAMPLE_RATE: usize = 43;
            let histo = &mut s.histogram;
            *histo = [0; 256];
            let mut i = 0;
            while i < len {
                histo[data[i] as usize] += 1;
                i += SAMPLE_RATE;
            }
            let total = (len + SAMPLE_RATE - 1) / SAMPLE_RATE;
            let mut r = (fast_log2(total) + 0.5) * total as f64 + 200.0;
            for i in 0..256 {
                r -= histo[i] as f64 * (depths[i] as f64 + fast_log2(histo[i] as usize));
            }
            r >= 0.0
        }

        #[inline(always)]
        fn should_use_uncompressed_mode(
            metablock_start: usize,
            next_emit: usize,
            insertlen: usize,
            literal_ratio: usize,
        ) -> bool {
            let compressed = next_emit - metablock_start;
            if compressed * 50 > insertlen {
                false
            } else {
                literal_ratio > 980
            }
        }

        fn emit_uncompressed_meta_block_one_pass(
            data: &[u8],
            begin: usize,
            end: usize,
            storage_ix_start: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let len = end - begin;
            rewind_bit_position(storage_ix_start, storage_ix, storage);
            store_meta_block_header_fragment(len, true, storage_ix, storage);
            *storage_ix = (*storage_ix + 7) & !7;
            let at = *storage_ix >> 3;
            storage[at..at + len].copy_from_slice(&data[begin..end]);
            *storage_ix += len << 3;
            storage[*storage_ix >> 3] = 0;
        }

        const CMD_HISTO_SEED: [u32; 128] = [
            0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
            1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
            1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
            1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
            1, 1, 1, 1, 0, 0, 0, 0,
        ];

        /// `BrotliCompressFragmentFastImpl`. `data[base..base + input_size]` is the input; positions are
        /// indices into `data`.
        fn compress_fragment_fast_impl(
            s: &mut OnePassArena,
            data: &[u8],
            base: usize,
            mut input_size: usize,
            is_last: bool,
            table: &mut [i32],
            table_bits: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            const FIRST_BLOCK_SIZE: usize = 3 << 15;
            const MERGE_BLOCK_SIZE: usize = 1 << 16;
            let input_margin_bytes = WINDOW_GAP;
            let min_match_len = 5;
            let mut input = base;
            let mut next_emit = input;
            let base_ip = input;
            let mut metablock_start = input;
            let mut block_size = input_size.min(FIRST_BLOCK_SIZE);
            let mut total_block_size = block_size;
            let mut mlen_storage_ix = *storage_ix + 3;
            let mut ip;
            let mut ip_end;
            let mut last_distance: i32;
            let shift = 64 - table_bits;

            store_meta_block_header_fragment(block_size, false, storage_ix, storage);
            write_bits(13, 0, storage_ix, storage);
            let mut literal_ratio =
                build_and_store_literal_prefix_code(s, &data[input..], block_size, storage_ix, storage);
            {
                let mut i = 0;
                while i + 7 < s.cmd_code_numbits {
                    write_bits(8, s.cmd_code[i >> 3] as u64, storage_ix, storage);
                    i += 8;
                }
            }
            write_bits(
                s.cmd_code_numbits & 7,
                s.cmd_code[s.cmd_code_numbits >> 3] as u64,
                storage_ix,
                storage,
            );

            'emit_commands: loop {
                s.cmd_histo = CMD_HISTO_SEED;
                ip = input;
                last_distance = -1;
                ip_end = input + block_size;

                'emit_remainder: {
                    if block_size >= input_margin_bytes {
                        let len_limit =
                            (block_size - min_match_len).min(input_size - input_margin_bytes);
                        let ip_limit = input + len_limit;
                        ip += 1;
                        let mut next_hash = fragment_hash(data, ip, shift);
                        loop {
                            let mut skip: u32 = 32;
                            let mut next_ip = ip;
                            let mut candidate;
                            'trawl: loop {
                                loop {
                                    let hash = next_hash;
                                    let bytes_between_hash_lookups = skip >> 5;
                                    skip += 1;
                                    ip = next_ip;
                                    next_ip = ip + bytes_between_hash_lookups as usize;
                                    if next_ip > ip_limit {
                                        break 'emit_remainder;
                                    }
                                    next_hash = fragment_hash(data, next_ip, shift);
                                    candidate = (ip as isize - last_distance as isize) as usize;
                                    if is_match5(data, ip, candidate) && candidate < ip {
                                        table[hash as usize] = (ip - base_ip) as i32;
                                        break;
                                    }
                                    candidate = base_ip + table[hash as usize] as usize;
                                    table[hash as usize] = (ip - base_ip) as i32;
                                    if is_match5(data, ip, candidate) {
                                        break;
                                    }
                                }
                                if (ip - candidate) as isize > FRAGMENT_MAX_DISTANCE {
                                    continue 'trawl;
                                }
                                break;
                            }
                            {
                                let base = ip;
                                let matched = 5 + find_match_length_with_limit(
                                    data,
                                    candidate + 5,
                                    data,
                                    ip + 5,
                                    ip_end - ip - 5,
                                );
                                let distance = (base - candidate) as i32;
                                let insert = base - next_emit;
                                ip += matched;
                                if insert < 6210 {
                                    emit_insert_len_one_pass(
                                        insert,
                                        &s.cmd_depth,
                                        &s.cmd_bits,
                                        &mut s.cmd_histo,
                                        storage_ix,
                                        storage,
                                    );
                                } else if should_use_uncompressed_mode(
                                    metablock_start,
                                    next_emit,
                                    insert,
                                    literal_ratio,
                                ) {
                                    emit_uncompressed_meta_block_one_pass(
                                        data,
                                        metablock_start,
                                        base,
                                        mlen_storage_ix - 3,
                                        storage_ix,
                                        storage,
                                    );
                                    input_size -= base - input;
                                    input = base;
                                    next_emit = input;
                                    // goto next_block
                                    if input_size > 0 {
                                        metablock_start = input;
                                        block_size = input_size.min(FIRST_BLOCK_SIZE);
                                        total_block_size = block_size;
                                        mlen_storage_ix = *storage_ix + 3;
                                        store_meta_block_header_fragment(
                                            block_size, false, storage_ix, storage,
                                        );
                                        write_bits(13, 0, storage_ix, storage);
                                        literal_ratio = build_and_store_literal_prefix_code(
                                            s,
                                            &data[input..],
                                            block_size,
                                            storage_ix,
                                            storage,
                                        );
                                        build_and_store_command_prefix_code_one_pass(
                                            s, storage_ix, storage,
                                        );
                                        continue 'emit_commands;
                                    }
                                    break 'emit_commands;
                                } else {
                                    emit_long_insert_len(
                                        insert,
                                        &s.cmd_depth,
                                        &s.cmd_bits,
                                        &mut s.cmd_histo,
                                        storage_ix,
                                        storage,
                                    );
                                }
                                emit_literals(
                                    &data[next_emit..],
                                    insert,
                                    &s.lit_depth,
                                    &s.lit_bits,
                                    storage_ix,
                                    storage,
                                );
                                if distance == last_distance {
                                    write_bits(
                                        s.cmd_depth[64] as usize,
                                        s.cmd_bits[64] as u64,
                                        storage_ix,
                                        storage,
                                    );
                                    s.cmd_histo[64] += 1;
                                } else {
                                    emit_distance_one_pass(
                                        distance as usize,
                                        &s.cmd_depth,
                                        &s.cmd_bits,
                                        &mut s.cmd_histo,
                                        storage_ix,
                                        storage,
                                    );
                                    last_distance = distance;
                                }
                                emit_copy_len_last_distance_one_pass(
                                    matched,
                                    &s.cmd_depth,
                                    &s.cmd_bits,
                                    &mut s.cmd_histo,
                                    storage_ix,
                                    storage,
                                );
                                next_emit = ip;
                                if ip >= ip_limit {
                                    break 'emit_remainder;
                                }
                                {
                                    let input_bytes = load64(data, ip - 3);
                                    let mut prev_hash = hash_bytes_at_offset(input_bytes, 0, shift);
                                    let cur_hash = hash_bytes_at_offset(input_bytes, 3, shift);
                                    table[prev_hash as usize] = (ip - base_ip - 3) as i32;
                                    prev_hash = hash_bytes_at_offset(input_bytes, 1, shift);
                                    table[prev_hash as usize] = (ip - base_ip - 2) as i32;
                                    prev_hash = hash_bytes_at_offset(input_bytes, 2, shift);
                                    table[prev_hash as usize] = (ip - base_ip - 1) as i32;
                                    candidate = base_ip + table[cur_hash as usize] as usize;
                                    table[cur_hash as usize] = (ip - base_ip) as i32;
                                }
                            }
                            while is_match5(data, ip, candidate) {
                                let base = ip;
                                let matched = 5 + find_match_length_with_limit(
                                    data,
                                    candidate + 5,
                                    data,
                                    ip + 5,
                                    ip_end - ip - 5,
                                );
                                if (ip - candidate) as isize > FRAGMENT_MAX_DISTANCE {
                                    break;
                                }
                                ip += matched;
                                last_distance = (base - candidate) as i32;
                                emit_copy_len_one_pass(
                                    matched,
                                    &s.cmd_depth,
                                    &s.cmd_bits,
                                    &mut s.cmd_histo,
                                    storage_ix,
                                    storage,
                                );
                                emit_distance_one_pass(
                                    last_distance as usize,
                                    &s.cmd_depth,
                                    &s.cmd_bits,
                                    &mut s.cmd_histo,
                                    storage_ix,
                                    storage,
                                );
                                next_emit = ip;
                                if ip >= ip_limit {
                                    break 'emit_remainder;
                                }
                                {
                                    let input_bytes = load64(data, ip - 3);
                                    let mut prev_hash = hash_bytes_at_offset(input_bytes, 0, shift);
                                    let cur_hash = hash_bytes_at_offset(input_bytes, 3, shift);
                                    table[prev_hash as usize] = (ip - base_ip - 3) as i32;
                                    prev_hash = hash_bytes_at_offset(input_bytes, 1, shift);
                                    table[prev_hash as usize] = (ip - base_ip - 2) as i32;
                                    prev_hash = hash_bytes_at_offset(input_bytes, 2, shift);
                                    table[prev_hash as usize] = (ip - base_ip - 1) as i32;
                                    candidate = base_ip + table[cur_hash as usize] as usize;
                                    table[cur_hash as usize] = (ip - base_ip) as i32;
                                }
                            }
                            ip += 1;
                            next_hash = fragment_hash(data, ip, shift);
                        }
                    }
                }
                // emit_remainder:
                input += block_size;
                input_size -= block_size;
                block_size = input_size.min(MERGE_BLOCK_SIZE);
                if input_size > 0
                    && total_block_size + block_size <= (1 << 20)
                    && should_merge_block(s, &data[input..], block_size, &s.lit_depth.clone())
                {
                    total_block_size += block_size;
                    update_bits(20, (total_block_size - 1) as u32, mlen_storage_ix, storage);
                    continue 'emit_commands;
                }
                if next_emit < ip_end {
                    let insert = ip_end - next_emit;
                    if insert < 6210 {
                        emit_insert_len_one_pass(
                            insert,
                            &s.cmd_depth,
                            &s.cmd_bits,
                            &mut s.cmd_histo,
                            storage_ix,
                            storage,
                        );
                        emit_literals(
                            &data[next_emit..],
                            insert,
                            &s.lit_depth,
                            &s.lit_bits,
                            storage_ix,
                            storage,
                        );
                    } else if should_use_uncompressed_mode(
                        metablock_start,
                        next_emit,
                        insert,
                        literal_ratio,
                    ) {
                        emit_uncompressed_meta_block_one_pass(
                            data,
                            metablock_start,
                            ip_end,
                            mlen_storage_ix - 3,
                            storage_ix,
                            storage,
                        );
                    } else {
                        emit_long_insert_len(
                            insert,
                            &s.cmd_depth,
                            &s.cmd_bits,
                            &mut s.cmd_histo,
                            storage_ix,
                            storage,
                        );
                        emit_literals(
                            &data[next_emit..],
                            insert,
                            &s.lit_depth,
                            &s.lit_bits,
                            storage_ix,
                            storage,
                        );
                    }
                }
                next_emit = ip_end;
                // next_block:
                if input_size > 0 {
                    metablock_start = input;
                    block_size = input_size.min(FIRST_BLOCK_SIZE);
                    total_block_size = block_size;
                    mlen_storage_ix = *storage_ix + 3;
                    store_meta_block_header_fragment(block_size, false, storage_ix, storage);
                    write_bits(13, 0, storage_ix, storage);
                    literal_ratio = build_and_store_literal_prefix_code(
                        s,
                        &data[input..],
                        block_size,
                        storage_ix,
                        storage,
                    );
                    build_and_store_command_prefix_code_one_pass(s, storage_ix, storage);
                    continue 'emit_commands;
                }
                break;
            }
            let _ = next_emit;
            if !is_last {
                let mut code = [0u8; 512];
                let mut numbits = 0usize;
                build_and_store_command_prefix_code_one_pass(s, &mut numbits, &mut code);
                s.cmd_code = code;
                s.cmd_code_numbits = numbits;
            }
        }

        /// `BrotliCompressFragmentFast`.
        pub fn compress_fragment_fast(
            s: &mut OnePassArena,
            data: &[u8],
            base: usize,
            input_size: usize,
            is_last: bool,
            table: &mut [i32],
            table_size: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let initial_storage_ix = *storage_ix;
            let table_bits = log2_floor_non_zero(table_size) as usize;
            if input_size == 0 {
                write_bits(1, 1, storage_ix, storage);
                write_bits(1, 1, storage_ix, storage);
                *storage_ix = (*storage_ix + 7) & !7;
                return;
            }
            compress_fragment_fast_impl(
                s, data, base, input_size, is_last, table, table_bits, storage_ix, storage,
            );
            if *storage_ix - initial_storage_ix > 31 + (input_size << 3) {
                emit_uncompressed_meta_block_one_pass(
                    data,
                    base,
                    base + input_size,
                    initial_storage_ix,
                    storage_ix,
                    storage,
                );
            }
            if is_last {
                write_bits(1, 1, storage_ix, storage);
                write_bits(1, 1, storage_ix, storage);
                *storage_ix = (*storage_ix + 7) & !7;
            }
        }

        // ---- two pass ----

        pub const COMPRESS_FRAGMENT_TWO_PASS_BLOCK_SIZE: usize = 1 << 17;

        pub struct TwoPassArena {
            lit_histo: [u32; 256],
            lit_depth: [u8; 256],
            lit_bits: [u16; 256],
            cmd_histo: [u32; 128],
            cmd_depth: [u8; 128],
            cmd_bits: [u16; 128],
            tmp_tree: [HuffmanTree; 2 * NUM_LITERAL_SYMBOLS + 1],
            tmp_depth: [u8; NUM_COMMAND_SYMBOLS],
            tmp_bits: [u16; 64],
        }

        impl TwoPassArena {
            pub fn new() -> Box<TwoPassArena> {
                Box::new(TwoPassArena {
                    lit_histo: [0; 256],
                    lit_depth: [0; 256],
                    lit_bits: [0; 256],
                    cmd_histo: [0; 128],
                    cmd_depth: [0; 128],
                    cmd_bits: [0; 128],
                    tmp_tree: [HuffmanTree::default(); 2 * NUM_LITERAL_SYMBOLS + 1],
                    tmp_depth: [0; NUM_COMMAND_SYMBOLS],
                    tmp_bits: [0; 64],
                })
            }
        }

        #[inline(always)]
        fn two_pass_hash(data: &[u8], p: usize, shift: usize, length: usize) -> u32 {
            let h = (load64(data, p) << ((8 - length) * 8)).wrapping_mul(HASH_MUL32 as u64);
            (h >> shift) as u32
        }

        #[inline(always)]
        fn two_pass_hash_bytes_at_offset(v: u64, offset: usize, shift: usize, length: usize) -> u32 {
            let h = ((v >> (8 * offset)) << ((8 - length) * 8)).wrapping_mul(HASH_MUL32 as u64);
            (h >> shift) as u32
        }

        #[inline(always)]
        fn two_pass_is_match(data: &[u8], p1: usize, p2: usize, length: usize) -> bool {
            if load32(data, p1) == load32(data, p2) {
                if length == 4 {
                    return true;
                }
                return data[p1 + 4] == data[p2 + 4] && data[p1 + 5] == data[p2 + 5];
            }
            false
        }

        fn build_and_store_command_prefix_code_two_pass(
            s: &mut TwoPassArena,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            s.tmp_depth = [0; NUM_COMMAND_SYMBOLS];
            create_huffman_tree(&s.cmd_histo, 64, 15, &mut s.tmp_tree, &mut s.cmd_depth);
            create_huffman_tree(
                &s.cmd_histo[64..],
                64,
                14,
                &mut s.tmp_tree,
                &mut s.cmd_depth[64..],
            );
            let depth = &s.cmd_depth;
            let tmp_depth = &mut s.tmp_depth;
            tmp_depth[..24].copy_from_slice(&depth[24..48]);
            tmp_depth[24..32].copy_from_slice(&depth[..8]);
            tmp_depth[32..40].copy_from_slice(&depth[48..56]);
            tmp_depth[40..48].copy_from_slice(&depth[8..16]);
            tmp_depth[48..56].copy_from_slice(&depth[56..64]);
            tmp_depth[56..64].copy_from_slice(&depth[16..24]);
            convert_bit_depths_to_symbols(&tmp_depth[..], 64, &mut s.tmp_bits);
            let bits = &mut s.cmd_bits;
            let tmp_bits = &s.tmp_bits;
            bits[..8].copy_from_slice(&tmp_bits[24..32]);
            bits[8..16].copy_from_slice(&tmp_bits[40..48]);
            bits[16..24].copy_from_slice(&tmp_bits[56..64]);
            bits[24..48].copy_from_slice(&tmp_bits[..24]);
            bits[48..56].copy_from_slice(&tmp_bits[32..40]);
            bits[56..64].copy_from_slice(&tmp_bits[48..56]);
            convert_bit_depths_to_symbols(&depth[64..], 64, &mut bits[64..]);
            {
                for v in tmp_depth[..64].iter_mut() {
                    *v = 0;
                }
                tmp_depth[..8].copy_from_slice(&depth[24..32]);
                tmp_depth[64..72].copy_from_slice(&depth[32..40]);
                tmp_depth[128..136].copy_from_slice(&depth[40..48]);
                tmp_depth[192..200].copy_from_slice(&depth[48..56]);
                tmp_depth[384..392].copy_from_slice(&depth[56..64]);
                for i in 0..8 {
                    tmp_depth[128 + 8 * i] = depth[i];
                    tmp_depth[256 + 8 * i] = depth[8 + i];
                    tmp_depth[448 + 8 * i] = depth[16 + i];
                }
                store_huffman_tree(
                    &tmp_depth[..],
                    NUM_COMMAND_SYMBOLS,
                    &mut s.tmp_tree,
                    storage_ix,
                    storage,
                );
            }
            store_huffman_tree(&depth[64..], 64, &mut s.tmp_tree, storage_ix, storage);
        }

        #[inline(always)]
        fn emit_insert_len_two_pass(insertlen: u32, commands: &mut [u32], n: &mut usize) {
            let v = if insertlen < 6 {
                insertlen
            } else if insertlen < 130 {
                let tail = insertlen - 2;
                let nbits = log2_floor_non_zero(tail as usize) - 1;
                let prefix = tail >> nbits;
                let inscode = (nbits << 1) + prefix + 2;
                let extra = tail - (prefix << nbits);
                inscode | (extra << 8)
            } else if insertlen < 2114 {
                let tail = insertlen - 66;
                let nbits = log2_floor_non_zero(tail as usize);
                let code = nbits + 10;
                let extra = tail - (1 << nbits);
                code | (extra << 8)
            } else if insertlen < 6210 {
                21 | ((insertlen - 2114) << 8)
            } else if insertlen < 22594 {
                22 | ((insertlen - 6210) << 8)
            } else {
                23 | ((insertlen - 22594) << 8)
            };
            commands[*n] = v;
            *n += 1;
        }

        #[inline(always)]
        fn emit_copy_len_two_pass(copylen: usize, commands: &mut [u32], n: &mut usize) {
            let v = if copylen < 10 {
                (copylen + 38) as u32
            } else if copylen < 134 {
                let tail = copylen - 6;
                let nbits = log2_floor_non_zero(tail) as usize - 1;
                let prefix = tail >> nbits;
                let code = (nbits << 1) + prefix + 44;
                let extra = tail - (prefix << nbits);
                (code | (extra << 8)) as u32
            } else if copylen < 2118 {
                let tail = copylen - 70;
                let nbits = log2_floor_non_zero(tail) as usize;
                let code = nbits + 52;
                let extra = tail - (1 << nbits);
                (code | (extra << 8)) as u32
            } else {
                (63 | ((copylen - 2118) << 8)) as u32
            };
            commands[*n] = v;
            *n += 1;
        }

        #[inline(always)]
        fn emit_copy_len_last_distance_two_pass(copylen: usize, commands: &mut [u32], n: &mut usize) {
            if copylen < 12 {
                commands[*n] = (copylen + 20) as u32;
                *n += 1;
            } else if copylen < 72 {
                let tail = copylen - 8;
                let nbits = log2_floor_non_zero(tail) as usize - 1;
                let prefix = tail >> nbits;
                let code = (nbits << 1) + prefix + 28;
                let extra = tail - (prefix << nbits);
                commands[*n] = (code | (extra << 8)) as u32;
                *n += 1;
            } else if copylen < 136 {
                let tail = copylen - 8;
                let code = (tail >> 5) + 54;
                let extra = tail & 31;
                commands[*n] = (code | (extra << 8)) as u32;
                *n += 1;
                commands[*n] = 64;
                *n += 1;
            } else if copylen < 2120 {
                let tail = copylen - 72;
                let nbits = log2_floor_non_zero(tail) as usize;
                let code = nbits + 52;
                let extra = tail - (1 << nbits);
                commands[*n] = (code | (extra << 8)) as u32;
                *n += 1;
                commands[*n] = 64;
                *n += 1;
            } else {
                let extra = copylen - 2120;
                commands[*n] = (63 | (extra << 8)) as u32;
                *n += 1;
                commands[*n] = 64;
                *n += 1;
            }
        }

        #[inline(always)]
        fn emit_distance_two_pass(distance: u32, commands: &mut [u32], n: &mut usize) {
            let d = distance + 3;
            let nbits = log2_floor_non_zero(d as usize) - 1;
            let prefix = (d >> nbits) & 1;
            let offset = (2 + prefix) << nbits;
            let distcode = 2 * (nbits - 1) + prefix + 80;
            let extra = d - offset;
            commands[*n] = distcode | (extra << 8);
            *n += 1;
        }

        #[inline(always)]
        /// `last_offset` is the offset hashed for `ip - 1` with 4-byte matches: 0 after a copy with
        /// literals, 2 after a copy without (as Brotli does).
        fn update_table_after_copy(
            data: &[u8],
            ip: usize,
            base_ip: usize,
            table: &mut [i32],
            shift: usize,
            min_match: usize,
            last_offset: usize,
        ) -> u32 {
            let cur_hash;
            if min_match == 4 {
                let input_bytes = load64(data, ip - 3);
                cur_hash = two_pass_hash_bytes_at_offset(input_bytes, 3, shift, min_match);
                let mut prev_hash = two_pass_hash_bytes_at_offset(input_bytes, 0, shift, min_match);
                table[prev_hash as usize] = (ip - base_ip - 3) as i32;
                prev_hash = two_pass_hash_bytes_at_offset(input_bytes, 1, shift, min_match);
                table[prev_hash as usize] = (ip - base_ip - 2) as i32;
                prev_hash = two_pass_hash_bytes_at_offset(input_bytes, last_offset, shift, min_match);
                table[prev_hash as usize] = (ip - base_ip - 1) as i32;
            } else {
                let mut input_bytes = load64(data, ip - 5);
                let mut prev_hash = two_pass_hash_bytes_at_offset(input_bytes, 0, shift, min_match);
                table[prev_hash as usize] = (ip - base_ip - 5) as i32;
                prev_hash = two_pass_hash_bytes_at_offset(input_bytes, 1, shift, min_match);
                table[prev_hash as usize] = (ip - base_ip - 4) as i32;
                prev_hash = two_pass_hash_bytes_at_offset(input_bytes, 2, shift, min_match);
                table[prev_hash as usize] = (ip - base_ip - 3) as i32;
                input_bytes = load64(data, ip - 2);
                cur_hash = two_pass_hash_bytes_at_offset(input_bytes, 2, shift, min_match);
                prev_hash = two_pass_hash_bytes_at_offset(input_bytes, 0, shift, min_match);
                table[prev_hash as usize] = (ip - base_ip - 2) as i32;
                prev_hash = two_pass_hash_bytes_at_offset(input_bytes, 1, shift, min_match);
                table[prev_hash as usize] = (ip - base_ip - 1) as i32;
            }
            cur_hash
        }

        /// `CreateCommands`: returns the numbers of literals and commands.
        fn create_commands(
            data: &[u8],
            input: usize,
            block_size: usize,
            input_size: usize,
            base_ip: usize,
            table: &mut [i32],
            table_bits: usize,
            min_match: usize,
            literals: &mut [u8],
            commands: &mut [u32],
        ) -> (usize, usize) {
            let mut nl = 0usize;
            let mut nc = 0usize;
            let mut ip = input;
            let shift = 64 - table_bits;
            let ip_end = input + block_size;
            let mut next_emit = input;
            let mut last_distance: i32 = -1;
            let input_margin_bytes = WINDOW_GAP;

            'emit_remainder: {
                if block_size >= input_margin_bytes {
                    let len_limit = (block_size - min_match).min(input_size - input_margin_bytes);
                    let ip_limit = input + len_limit;
                    ip += 1;
                    let mut next_hash = two_pass_hash(data, ip, shift, min_match);
                    loop {
                        let mut skip: u32 = 32;
                        let mut next_ip = ip;
                        let mut candidate;
                        'trawl: loop {
                            loop {
                                let hash = next_hash;
                                let bytes_between_hash_lookups = skip >> 5;
                                skip += 1;
                                ip = next_ip;
                                next_ip = ip + bytes_between_hash_lookups as usize;
                                if next_ip > ip_limit {
                                    break 'emit_remainder;
                                }
                                next_hash = two_pass_hash(data, next_ip, shift, min_match);
                                candidate = (ip as isize - last_distance as isize) as usize;
                                if two_pass_is_match(data, ip, candidate, min_match) && candidate < ip {
                                    table[hash as usize] = (ip - base_ip) as i32;
                                    break;
                                }
                                candidate = base_ip + table[hash as usize] as usize;
                                table[hash as usize] = (ip - base_ip) as i32;
                                if two_pass_is_match(data, ip, candidate, min_match) {
                                    break;
                                }
                            }
                            if (ip - candidate) as isize > FRAGMENT_MAX_DISTANCE {
                                continue 'trawl;
                            }
                            break;
                        }
                        {
                            let base = ip;
                            let matched = min_match
                                + find_match_length_with_limit(
                                    data,
                                    candidate + min_match,
                                    data,
                                    ip + min_match,
                                    ip_end - ip - min_match,
                                );
                            let distance = (base - candidate) as i32;
                            let insert = (base - next_emit) as i32;
                            ip += matched;
                            emit_insert_len_two_pass(insert as u32, commands, &mut nc);
                            literals[nl..nl + insert as usize]
                                .copy_from_slice(&data[next_emit..next_emit + insert as usize]);
                            nl += insert as usize;
                            if distance == last_distance {
                                commands[nc] = 64;
                                nc += 1;
                            } else {
                                emit_distance_two_pass(distance as u32, commands, &mut nc);
                                last_distance = distance;
                            }
                            emit_copy_len_last_distance_two_pass(matched, commands, &mut nc);
                            next_emit = ip;
                            if ip >= ip_limit {
                                break 'emit_remainder;
                            }
                            let cur_hash =
                                update_table_after_copy(data, ip, base_ip, table, shift, min_match, 0);
                            candidate = base_ip + table[cur_hash as usize] as usize;
                            table[cur_hash as usize] = (ip - base_ip) as i32;
                        }
                        while (ip - candidate) as isize <= FRAGMENT_MAX_DISTANCE
                            && two_pass_is_match(data, ip, candidate, min_match)
                        {
                            let base = ip;
                            let matched = min_match
                                + find_match_length_with_limit(
                                    data,
                                    candidate + min_match,
                                    data,
                                    ip + min_match,
                                    ip_end - ip - min_match,
                                );
                            ip += matched;
                            last_distance = (base - candidate) as i32;
                            emit_copy_len_two_pass(matched, commands, &mut nc);
                            emit_distance_two_pass(last_distance as u32, commands, &mut nc);
                            next_emit = ip;
                            if ip >= ip_limit {
                                break 'emit_remainder;
                            }
                            let cur_hash =
                                update_table_after_copy(data, ip, base_ip, table, shift, min_match, 2);
                            candidate = base_ip + table[cur_hash as usize] as usize;
                            table[cur_hash as usize] = (ip - base_ip) as i32;
                        }
                        ip += 1;
                        next_hash = two_pass_hash(data, ip, shift, min_match);
                    }
                }
            }
            if next_emit < ip_end {
                let insert = (ip_end - next_emit) as u32;
                emit_insert_len_two_pass(insert, commands, &mut nc);
                literals[nl..nl + insert as usize].copy_from_slice(&data[next_emit..ip_end]);
                nl += insert as usize;
            }
            (nl, nc)
        }

        fn store_commands(
            s: &mut TwoPassArena,
            literals: &[u8],
            num_literals: usize,
            commands: &[u32],
            num_commands: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            const NUM_EXTRA_BITS: [u32; 128] = [
                0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24, 0, 0, 0, 0,
                0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5,
                5, 6, 7, 8, 9, 10, 24, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3,
                3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15,
                16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22, 22, 23, 23, 24, 24,
            ];
            const INSERT_OFFSET: [u32; 24] = [
                0, 1, 2, 3, 4, 5, 6, 8, 10, 14, 18, 26, 34, 50, 66, 98, 130, 194, 322, 578, 1090, 2114,
                6210, 22594,
            ];
            s.lit_histo = [0; 256];
            s.cmd_depth = [0; 128];
            s.cmd_bits = [0; 128];
            s.cmd_histo = [0; 128];
            for &l in &literals[..num_literals] {
                s.lit_histo[l as usize] += 1;
            }
            build_and_store_huffman_tree_fast(
                &mut s.tmp_tree,
                &s.lit_histo,
                num_literals,
                8,
                &mut s.lit_depth,
                &mut s.lit_bits,
                storage_ix,
                storage,
            );
            for &c in &commands[..num_commands] {
                s.cmd_histo[(c & 0xFF) as usize] += 1;
            }
            s.cmd_histo[1] += 1;
            s.cmd_histo[2] += 1;
            s.cmd_histo[64] += 1;
            s.cmd_histo[84] += 1;
            build_and_store_command_prefix_code_two_pass(s, storage_ix, storage);
            let mut lit = 0usize;
            for &cmd in &commands[..num_commands] {
                let code = (cmd & 0xFF) as usize;
                let extra = cmd >> 8;
                write_bits(
                    s.cmd_depth[code] as usize,
                    s.cmd_bits[code] as u64,
                    storage_ix,
                    storage,
                );
                write_bits(
                    NUM_EXTRA_BITS[code] as usize,
                    extra as u64,
                    storage_ix,
                    storage,
                );
                if code < 24 {
                    let insert = INSERT_OFFSET[code] + extra;
                    for _ in 0..insert {
                        let l = literals[lit] as usize;
                        write_bits(
                            s.lit_depth[l] as usize,
                            s.lit_bits[l] as u64,
                            storage_ix,
                            storage,
                        );
                        lit += 1;
                    }
                }
            }
        }

        fn should_compress_two_pass(
            s: &mut TwoPassArena,
            input: &[u8],
            input_size: usize,
            num_literals: usize,
        ) -> bool {
            let corpus_size = input_size as f64;
            if (num_literals as f64) < 0.98 * corpus_size {
                true
            } else {
                let max_total_bit_cost = corpus_size * 8.0 * 0.98 / 43.0;
                s.lit_histo = [0; 256];
                let mut i = 0;
                while i < input_size {
                    s.lit_histo[input[i] as usize] += 1;
                    i += 43;
                }
                bits_entropy(&s.lit_histo) < max_total_bit_cost
            }
        }

        fn emit_uncompressed_meta_block_two_pass(
            input: &[u8],
            input_size: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            store_meta_block_header_fragment(input_size, true, storage_ix, storage);
            *storage_ix = (*storage_ix + 7) & !7;
            let at = *storage_ix >> 3;
            storage[at..at + input_size].copy_from_slice(&input[..input_size]);
            *storage_ix += input_size << 3;
            storage[*storage_ix >> 3] = 0;
        }

        /// `BrotliCompressFragmentTwoPass`.
        pub fn compress_fragment_two_pass(
            s: &mut TwoPassArena,
            data: &[u8],
            base: usize,
            input_size: usize,
            is_last: bool,
            command_buf: &mut [u32],
            literal_buf: &mut [u8],
            table: &mut [i32],
            table_size: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let initial_storage_ix = *storage_ix;
            let table_bits = log2_floor_non_zero(table_size) as usize;
            let min_match = if table_bits <= 15 { 4 } else { 6 };
            {
                let base_ip = base;
                let mut input = base;
                let mut remaining = input_size;
                while remaining > 0 {
                    let block_size = remaining.min(COMPRESS_FRAGMENT_TWO_PASS_BLOCK_SIZE);
                    let (num_literals, num_commands) = create_commands(
                        data,
                        input,
                        block_size,
                        remaining,
                        base_ip,
                        table,
                        table_bits,
                        min_match,
                        literal_buf,
                        command_buf,
                    );
                    if should_compress_two_pass(s, &data[input..], block_size, num_literals) {
                        store_meta_block_header_fragment(block_size, false, storage_ix, storage);
                        write_bits(13, 0, storage_ix, storage);
                        store_commands(
                            s,
                            literal_buf,
                            num_literals,
                            command_buf,
                            num_commands,
                            storage_ix,
                            storage,
                        );
                    } else {
                        emit_uncompressed_meta_block_two_pass(
                            &data[input..],
                            block_size,
                            storage_ix,
                            storage,
                        );
                    }
                    input += block_size;
                    remaining -= block_size;
                }
            }
            if *storage_ix - initial_storage_ix > 31 + (input_size << 3) {
                rewind_bit_position(initial_storage_ix, storage_ix, storage);
                emit_uncompressed_meta_block_two_pass(&data[base..], input_size, storage_ix, storage);
            }
            if is_last {
                write_bits(1, 1, storage_ix, storage);
                write_bits(1, 1, storage_ix, storage);
                *storage_ix = (*storage_ix + 7) & !7;
            }
        }

        // ---- the stream encoder: encode.c ----

        pub const OPERATION_PROCESS: u32 = 0;
        pub const OPERATION_FLUSH: u32 = 1;
        pub const OPERATION_FINISH: u32 = 2;

        pub const PARAM_MODE: u32 = 0;
        pub const PARAM_QUALITY: u32 = 1;
        pub const PARAM_LGWIN: u32 = 2;
        pub const PARAM_LGBLOCK: u32 = 3;
        pub const PARAM_DISABLE_LITERAL_CONTEXT_MODELING: u32 = 4;
        pub const PARAM_SIZE_HINT: u32 = 5;
        pub const PARAM_LARGE_WINDOW: u32 = 6;
        pub const PARAM_NPOSTFIX: u32 = 7;
        pub const PARAM_NDIRECT: u32 = 8;

        const MODE_FONT: u32 = 2;

        const FAST_ONE_PASS_COMPRESSION_QUALITY: i32 = 0;
        const FAST_TWO_PASS_COMPRESSION_QUALITY: i32 = 1;
        const ZOPFLIFICATION_QUALITY: i32 = 10;
        const HQ_ZOPFLIFICATION_QUALITY: i32 = 11;
        const MAX_QUALITY_FOR_STATIC_ENTROPY_CODES: i32 = 2;
        const MIN_QUALITY_FOR_BLOCK_SPLIT: i32 = 4;
        const MIN_QUALITY_FOR_NONZERO_DISTANCE_PARAMS: i32 = 4;
        const MIN_QUALITY_FOR_OPTIMIZE_HISTOGRAMS: i32 = 4;
        const MIN_QUALITY_FOR_EXTENSIVE_REFERENCE_SEARCH: i32 = 5;
        const MIN_QUALITY_FOR_CONTEXT_MODELING: i32 = 5;
        const MIN_QUALITY_FOR_HQ_CONTEXT_MODELING: i32 = 7;
        const MIN_QUALITY_FOR_HQ_BLOCK_SPLITTING: i32 = 10;
        const MAX_NUM_DELAYED_SYMBOLS: usize = 0x2FFF;

        #[derive(Clone, Copy, Default)]
        pub struct DistanceParams {
            pub distance_postfix_bits: u32,
            pub num_direct_distance_codes: u32,
            pub alphabet_size_max: u32,
            pub alphabet_size_limit: u32,
            pub max_distance: usize,
        }

        #[derive(Clone, Copy, Default)]
        pub struct HasherParams {
            pub type_: i32,
            pub bucket_bits: i32,
            pub block_bits: i32,
            pub num_last_distances_to_check: i32,
        }

        #[derive(Clone, Copy)]
        pub struct Params {
            pub mode: u32,
            pub quality: i32,
            pub lgwin: i32,
            pub lgblock: i32,
            pub stream_offset: usize,
            pub size_hint: usize,
            pub disable_literal_context_modeling: bool,
            pub large_window: bool,
            pub hasher: HasherParams,
            pub dist: DistanceParams,
        }

        impl Params {
            fn new() -> Params {
                Params {
                    mode: 0,
                    quality: 11,
                    lgwin: 22,
                    lgblock: 0,
                    stream_offset: 0,
                    size_hint: 0,
                    disable_literal_context_modeling: false,
                    large_window: false,
                    hasher: HasherParams::default(),
                    dist: DistanceParams {
                        distance_postfix_bits: 0,
                        num_direct_distance_codes: 0,
                        alphabet_size_max: distance_alphabet_size(0, 0, MAX_DISTANCE_BITS),
                        alphabet_size_limit: distance_alphabet_size(0, 0, MAX_DISTANCE_BITS),
                        max_distance: MAX_DISTANCE,
                    },
                }
            }
        }

        fn sanitize_params(params: &mut Params) {
            params.quality = params.quality.max(0).min(11);
            if params.quality <= MAX_QUALITY_FOR_STATIC_ENTROPY_CODES {
                params.large_window = false;
            }
            if params.lgwin < MIN_WINDOW_BITS {
                params.lgwin = MIN_WINDOW_BITS;
            } else {
                let max_lgwin = if params.large_window {
                    LARGE_MAX_WINDOW_BITS
                } else {
                    MAX_WINDOW_BITS
                };
                if params.lgwin > max_lgwin {
                    params.lgwin = max_lgwin;
                }
            }
        }

        fn compute_lg_block(params: &Params) -> i32 {
            let mut lgblock = params.lgblock;
            if params.quality == FAST_ONE_PASS_COMPRESSION_QUALITY
                || params.quality == FAST_TWO_PASS_COMPRESSION_QUALITY
            {
                lgblock = params.lgwin;
            } else if params.quality < MIN_QUALITY_FOR_BLOCK_SPLIT {
                lgblock = 14;
            } else if lgblock == 0 {
                lgblock = 16;
                if params.quality >= 9 && params.lgwin > lgblock {
                    lgblock = 18.min(params.lgwin);
                }
            } else {
                lgblock = MAX_INPUT_BLOCK_BITS.min(MIN_INPUT_BLOCK_BITS.max(lgblock));
            }
            lgblock
        }

        fn compute_rb_bits(params: &Params) -> i32 {
            1 + params.lgwin.max(params.lgblock)
        }

        fn max_metablock_size(params: &Params) -> usize {
            let bits = compute_rb_bits(params).min(MAX_INPUT_BLOCK_BITS);
            1usize << bits
        }

        /// `BrotliInitDistanceParams`.
        pub fn init_distance_params(
            dist: &mut DistanceParams,
            npostfix: u32,
            ndirect: u32,
            large_window: bool,
        ) {
            dist.distance_postfix_bits = npostfix;
            dist.num_direct_distance_codes = ndirect;
            let mut alphabet_size_max = distance_alphabet_size(npostfix, ndirect, MAX_DISTANCE_BITS);
            let mut alphabet_size_limit = alphabet_size_max;
            let mut max_distance = ndirect as usize + (1usize << (MAX_DISTANCE_BITS + npostfix + 2))
                - (1usize << (npostfix + 2));
            if large_window {
                let bound = distance_alphabet_size_limit_large(ndirect, npostfix);
                alphabet_size_max = distance_alphabet_size(npostfix, ndirect, LARGE_MAX_DISTANCE_BITS);
                alphabet_size_limit = bound.0;
                max_distance = bound.1;
            }
            dist.alphabet_size_max = alphabet_size_max;
            dist.alphabet_size_limit = alphabet_size_limit;
            dist.max_distance = max_distance;
        }

        /// `BrotliCalculateDistanceCodeLimit(BROTLI_MAX_ALLOWED_DISTANCE, npostfix, ndirect)`.
        fn distance_alphabet_size_limit_large(ndirect: u32, npostfix: u32) -> (u32, usize) {
            let max_distance = MAX_ALLOWED_DISTANCE as u32;
            if max_distance <= ndirect {
                (
                    max_distance + NUM_DISTANCE_SHORT_CODES,
                    max_distance as usize,
                )
            } else {
                let forbidden_distance = max_distance + 1;
                let mut offset = forbidden_distance - ndirect - 1;
                let mut ndistbits = 0u32;
                let postfix = (1u32 << npostfix) - 1;
                offset = (offset >> npostfix) + 4;
                let mut tmp = offset / 2;
                while tmp != 0 {
                    ndistbits += 1;
                    tmp >>= 1;
                }
                ndistbits -= 1;
                let half = (offset >> ndistbits) & 1;
                let mut group = ((ndistbits - 1) << 1) | half;
                if group == 0 {
                    return (ndirect + NUM_DISTANCE_SHORT_CODES, ndirect as usize);
                }
                group -= 1;
                ndistbits = (group >> 1) + 1;
                let extra = (1u32 << ndistbits) - 1;
                let mut start = (1u32 << (ndistbits + 1)) - 4;
                start += (group & 1) << ndistbits;
                (
                    ((group << npostfix) | postfix) + ndirect + NUM_DISTANCE_SHORT_CODES + 1,
                    (((start + extra) << npostfix) + postfix + ndirect + 1) as usize,
                )
            }
        }

        fn choose_distance_params(params: &mut Params) {
            let mut distance_postfix_bits = 0u32;
            let mut num_direct_distance_codes = 0u32;
            if params.quality >= MIN_QUALITY_FOR_NONZERO_DISTANCE_PARAMS {
                if params.mode == MODE_FONT {
                    distance_postfix_bits = 1;
                    num_direct_distance_codes = 12;
                } else {
                    distance_postfix_bits = params.dist.distance_postfix_bits;
                    num_direct_distance_codes = params.dist.num_direct_distance_codes;
                }
                let ndirect_msb = (num_direct_distance_codes >> (distance_postfix_bits & 31)) & 0x0F;
                if distance_postfix_bits > MAX_NPOSTFIX
                    || num_direct_distance_codes > MAX_NDIRECT
                    || (ndirect_msb << distance_postfix_bits) != num_direct_distance_codes
                {
                    distance_postfix_bits = 0;
                    num_direct_distance_codes = 0;
                }
            }
            init_distance_params(
                &mut params.dist,
                distance_postfix_bits,
                num_direct_distance_codes,
                params.large_window,
            );
        }

        fn encode_window_bits(lgwin: i32, large_window: bool) -> (u16, u8) {
            if large_window {
                ((((lgwin & 0x3F) << 8) | 0x11) as u16, 14)
            } else if lgwin == 16 {
                (0, 1)
            } else if lgwin == 17 {
                (1, 7)
            } else if lgwin > 17 {
                ((((lgwin - 17) << 1) | 0x01) as u16, 4)
            } else {
                ((((lgwin - 8) << 4) | 0x01) as u16, 7)
            }
        }

        #[derive(Clone, Copy, PartialEq, Eq)]
        enum StreamState {
            Processing,
            FlushRequested,
            Finished,
        }

        pub struct Encoder {
            pub params: Params,
            is_initialized: bool,
            stream_state: StreamState,
            last_bytes: u16,
            last_bytes_bits: u8,
            /// Pending output not yet handed out (the C `next_out_`/`available_out_`).
            pending: Vec<u8>,
            table: Vec<i32>,
            one_pass_arena: Option<Box<OnePassArena>>,
            two_pass_arena: Option<Box<TwoPassArena>>,
            command_buf: Vec<u32>,
            literal_buf: Vec<u8>,
            storage: Vec<u8>,
            pub core: Option<Box<Core>>,
        }

        impl Encoder {
            pub fn new() -> Encoder {
                Encoder {
                    params: Params::new(),
                    is_initialized: false,
                    stream_state: StreamState::Processing,
                    last_bytes: 0,
                    last_bytes_bits: 0,
                    pending: Vec::new(),
                    table: Vec::new(),
                    one_pass_arena: None,
                    two_pass_arena: None,
                    command_buf: Vec::new(),
                    literal_buf: Vec::new(),
                    storage: Vec::new(),
                    core: None,
                }
            }

            /// `BrotliEncoderSetParameter`.
            pub fn set_parameter(&mut self, p: u32, value: u32) -> bool {
                if self.is_initialized {
                    return false;
                }
                match p {
                    PARAM_MODE => self.params.mode = value,
                    PARAM_QUALITY => self.params.quality = value as i32,
                    PARAM_LGWIN => self.params.lgwin = value as i32,
                    PARAM_LGBLOCK => self.params.lgblock = value as i32,
                    PARAM_DISABLE_LITERAL_CONTEXT_MODELING => {
                        if value != 0 && value != 1 {
                            return false;
                        }
                        self.params.disable_literal_context_modeling = value != 0;
                    }
                    PARAM_SIZE_HINT => self.params.size_hint = value as usize,
                    PARAM_LARGE_WINDOW => self.params.large_window = value != 0,
                    PARAM_NPOSTFIX => self.params.dist.distance_postfix_bits = value,
                    PARAM_NDIRECT => self.params.dist.num_direct_distance_codes = value,
                    _ => return false,
                }
                true
            }

            fn ensure_initialized(&mut self) {
                if self.is_initialized {
                    return;
                }
                self.last_bytes_bits = 0;
                self.last_bytes = 0;
                sanitize_params(&mut self.params);
                self.params.lgblock = compute_lg_block(&self.params);
                choose_distance_params(&mut self.params);
                let mut lgwin = self.params.lgwin;
                if self.params.quality == FAST_ONE_PASS_COMPRESSION_QUALITY
                    || self.params.quality == FAST_TWO_PASS_COMPRESSION_QUALITY
                {
                    lgwin = lgwin.max(18);
                }
                let (last_bytes, last_bytes_bits) = encode_window_bits(lgwin, self.params.large_window);
                self.last_bytes = last_bytes;
                self.last_bytes_bits = last_bytes_bits;
                if self.params.quality == FAST_ONE_PASS_COMPRESSION_QUALITY {
                    self.one_pass_arena = Some(OnePassArena::new());
                } else if self.params.quality == FAST_TWO_PASS_COMPRESSION_QUALITY {
                    self.two_pass_arena = Some(TwoPassArena::new());
                } else {
                    self.core = Some(Core::new(&self.params));
                }
                self.is_initialized = true;
            }

            /// `GetHashTable`.
            fn hash_table_size(quality: i32, input_size: usize) -> usize {
                let max_table_size: usize = if quality == FAST_ONE_PASS_COMPRESSION_QUALITY {
                    1 << 15
                } else {
                    1 << 17
                };
                let mut htsize = 256usize;
                while htsize < max_table_size && htsize < input_size {
                    htsize <<= 1;
                }
                if quality == FAST_ONE_PASS_COMPRESSION_QUALITY && (htsize & 0xAAAAA) == 0 {
                    htsize <<= 1;
                }
                htsize
            }

            /// `InjectBytePaddingBlock`.
            fn inject_byte_padding_block(&mut self) {
                let mut seal = self.last_bytes as u32;
                let mut seal_bits = self.last_bytes_bits as usize;
                self.last_bytes = 0;
                self.last_bytes_bits = 0;
                seal |= 0x6 << seal_bits;
                seal_bits += 6;
                self.pending.push(seal as u8);
                if seal_bits > 8 {
                    self.pending.push((seal >> 8) as u8);
                }
                if seal_bits > 16 {
                    self.pending.push((seal >> 16) as u8);
                }
            }

            /// `InjectFlushOrPushOutput` with room for any output: returns true if it did something.
            fn inject_flush_or_push_output(&mut self, out: &mut Vec<u8>) -> bool {
                if self.stream_state == StreamState::FlushRequested && self.last_bytes_bits != 0 {
                    self.inject_byte_padding_block();
                    return true;
                }
                if !self.pending.is_empty() {
                    out.append(&mut self.pending);
                    return true;
                }
                false
            }

            fn check_flush_complete(&mut self) {
                if self.stream_state == StreamState::FlushRequested && self.pending.is_empty() {
                    self.stream_state = StreamState::Processing;
                }
            }

            /// `BrotliEncoderCompressStream` with all of `input` available and room for any output
            /// (the bytes do not depend on how the output is taken). Returns false on failure.
            pub fn compress_stream(&mut self, op: u32, input: &[u8], out: &mut Vec<u8>) -> bool {
                self.ensure_initialized();
                if self.stream_state != StreamState::Processing && !input.is_empty() {
                    return false;
                }
                if self.params.quality == FAST_ONE_PASS_COMPRESSION_QUALITY
                    || self.params.quality == FAST_TWO_PASS_COMPRESSION_QUALITY
                {
                    return self.compress_stream_fast(op, input, out);
                }
                let mut next_in = 0usize;
                loop {
                    let core = self.core.as_mut().unwrap();
                    let remaining_block_size = core.remaining_input_block_size();
                    let available_in = input.len() - next_in;
                    if remaining_block_size != 0 && available_in != 0 {
                        let copy_input_size = remaining_block_size.min(available_in);
                        core.copy_input_to_ring_buffer(&input[next_in..next_in + copy_input_size]);
                        next_in += copy_input_size;
                        continue;
                    }
                    if self.inject_flush_or_push_output(out) {
                        continue;
                    }
                    if self.pending.is_empty() && self.stream_state == StreamState::Processing {
                        if remaining_block_size == 0 || op != OPERATION_PROCESS {
                            let is_last = available_in == 0 && op == OPERATION_FINISH;
                            let force_flush = available_in == 0 && op == OPERATION_FLUSH;
                            let core = self.core.as_mut().unwrap();
                            core.update_size_hint(&mut self.params, available_in);
                            let mut storage_ix = self.last_bytes_bits as usize;
                            let first = [self.last_bytes as u8, (self.last_bytes >> 8) as u8];
                            let result = core.encode_data(
                                &mut self.params,
                                is_last,
                                force_flush,
                                first,
                                &mut storage_ix,
                                &mut self.storage,
                            );
                            match result {
                                None => return false,
                                Some(EncodeResult::Nothing) => {}
                                Some(EncodeResult::Empty) => {
                                    // The complete stream of no input: the header and ISLAST, ISEMPTY.
                                    self.last_bytes |= 3u16 << self.last_bytes_bits;
                                    self.last_bytes_bits += 2;
                                    let n = (self.last_bytes_bits as usize + 7) >> 3;
                                    self.pending
                                        .extend_from_slice(&self.last_bytes.to_le_bytes()[..n]);
                                }
                                Some(EncodeResult::Written) => {
                                    self.last_bytes = self.storage[storage_ix >> 3] as u16;
                                    self.last_bytes_bits = (storage_ix & 7) as u8;
                                    self.pending
                                        .extend_from_slice(&self.storage[..storage_ix >> 3]);
                                }
                            }
                            if force_flush {
                                self.stream_state = StreamState::FlushRequested;
                            }
                            if is_last {
                                self.stream_state = StreamState::Finished;
                            }
                            continue;
                        }
                    }
                    break;
                }
                self.check_flush_complete();
                true
            }

            /// `BrotliEncoderCompressStreamFast`.
            fn compress_stream_fast(&mut self, op: u32, input: &[u8], out: &mut Vec<u8>) -> bool {
                let block_size_limit = 1usize << self.params.lgwin;
                let mut next_in = 0usize;
                let buf_size =
                    COMPRESS_FRAGMENT_TWO_PASS_BLOCK_SIZE.min(input.len().min(block_size_limit));
                let mut tmp_command_buf = Vec::new();
                let mut tmp_literal_buf = Vec::new();
                if self.params.quality == FAST_TWO_PASS_COMPRESSION_QUALITY {
                    if self.command_buf.is_empty() && buf_size == COMPRESS_FRAGMENT_TWO_PASS_BLOCK_SIZE
                    {
                        self.command_buf = vec![0; COMPRESS_FRAGMENT_TWO_PASS_BLOCK_SIZE];
                        self.literal_buf = vec![0; COMPRESS_FRAGMENT_TWO_PASS_BLOCK_SIZE];
                    }
                    if self.command_buf.is_empty() {
                        tmp_command_buf = vec![0u32; buf_size];
                        tmp_literal_buf = vec![0u8; buf_size];
                    }
                }
                loop {
                    if self.inject_flush_or_push_output(out) {
                        continue;
                    }
                    let available_in = input.len() - next_in;
                    if self.pending.is_empty()
                        && self.stream_state == StreamState::Processing
                        && (available_in != 0 || op != OPERATION_PROCESS)
                    {
                        let block_size = block_size_limit.min(available_in);
                        let is_last = available_in == block_size && op == OPERATION_FINISH;
                        let force_flush = available_in == block_size && op == OPERATION_FLUSH;
                        let max_out_size = 2 * block_size + 503;
                        if force_flush && block_size == 0 {
                            self.stream_state = StreamState::FlushRequested;
                            continue;
                        }
                        let mut storage = vec![0u8; max_out_size + 16];
                        let mut storage_ix = self.last_bytes_bits as usize;
                        storage[0] = self.last_bytes as u8;
                        storage[1] = (self.last_bytes >> 8) as u8;
                        let table_size = Self::hash_table_size(self.params.quality, block_size);
                        self.table.clear();
                        self.table.resize(table_size, 0);
                        if self.params.quality == FAST_ONE_PASS_COMPRESSION_QUALITY {
                            compress_fragment_fast(
                                self.one_pass_arena.as_mut().unwrap(),
                                input,
                                next_in,
                                block_size,
                                is_last,
                                &mut self.table,
                                table_size,
                                &mut storage_ix,
                                &mut storage,
                            );
                        } else {
                            let (command_buf, literal_buf) = if self.command_buf.is_empty() {
                                (&mut tmp_command_buf, &mut tmp_literal_buf)
                            } else {
                                (&mut self.command_buf, &mut self.literal_buf)
                            };
                            compress_fragment_two_pass(
                                self.two_pass_arena.as_mut().unwrap(),
                                input,
                                next_in,
                                block_size,
                                is_last,
                                command_buf,
                                literal_buf,
                                &mut self.table,
                                table_size,
                                &mut storage_ix,
                                &mut storage,
                            );
                        }
                        next_in += block_size;
                        out.extend_from_slice(&storage[..storage_ix >> 3]);
                        self.last_bytes = storage[storage_ix >> 3] as u16;
                        self.last_bytes_bits = (storage_ix & 7) as u8;
                        if force_flush {
                            self.stream_state = StreamState::FlushRequested;
                        }
                        if is_last {
                            self.stream_state = StreamState::Finished;
                        }
                        continue;
                    }
                    break;
                }
                self.check_flush_complete();
                true
            }
        }

        pub enum EncodeResult {
            /// No output (the data waits for more input).
            Nothing,
            /// The stream had no input: emit the finished empty stream.
            Empty,
            /// `storage[..storage_ix]` holds output bits.
            Written,
        }

        /// Compresses `input` as Node.js's `brotliCompressSync` does: one encoder with the given
        /// parameters, all input written with `BROTLI_OPERATION_FINISH`.
        pub fn compress(params: &[(u32, u32)], input: &[u8]) -> Option<Vec<u8>> {
            let mut encoder = Encoder::new();
            for &(key, value) in params {
                if !encoder.set_parameter(key, value) {
                    return None;
                }
            }
            let mut out = Vec::new();
            if !encoder.compress_stream(OPERATION_FINISH, input, &mut out) {
                return None;
            }
            Some(out)
        }

        /// Node.js's zlib stream's output buffer (`chunkSize`).
        pub const STREAM_CHUNK: usize = 16_384;

        /// One write of Node.js's Brotli stream with `op`: the encoder runs in passes, each filling what
        /// is left of the 16 KiB output buffer (`offset` bytes of it are used) and pushing what it
        /// produced, until one leaves room. The bytes do not depend on the passes, so they are encoded at
        /// once and then cut as the passes cut them. Returns the number of passes, or `None` if the
        /// encoder failed.
        pub fn write_passes(
            encoder: &mut Encoder,
            offset: &mut usize,
            input: &[u8],
            op: u32,
            chunks: &mut ::std::collections::VecDeque<Vec<u8>>,
        ) -> Option<usize> {
            let mut all = Vec::new();
            if !encoder.compress_stream(op, input, &mut all) {
                return None;
            }
            let mut at = 0;
            let mut count = 0;
            loop {
                let room = STREAM_CHUNK - *offset;
                let have = room.min(all.len() - at);
                count += 1;
                if have > 0 {
                    chunks.push_back(all[at..at + have].to_vec());
                }
                at += have;
                *offset += have;
                if have == room || *offset >= STREAM_CHUNK {
                    *offset = 0;
                }
                if have != room {
                    return Some(count);
                }
            }
        }

        // ---- qualities 2 to 11: ring buffer, hashers, backward references, meta-blocks ----

        /// `BROTLI_MAX_SIMD_QUALITY` (common/platform.h): 7 where `_M_X64` is defined (Node.js for
        /// Windows x64), 6 for Node.js's other (64-bit) builds. A `wasm32` build takes 6.
        #[cfg(all(windows, target_arch = "x86_64"))]
        const MAX_SIMD_QUALITY: i32 = 7;
        #[cfg(not(all(windows, target_arch = "x86_64")))]
        const MAX_SIMD_QUALITY: i32 = 6;

        const CONTEXT_LSB6: usize = 0;
        const CONTEXT_UTF8: usize = 2;
        const CONTEXT_SIGNED: usize = 3;

        #[inline(always)]
        fn context_of(p1: u8, p2: u8, mode: usize) -> usize {
            let base = mode << 9;
            (CONTEXT_LOOKUP[base + p1 as usize] | CONTEXT_LOOKUP[base + 256 + p2 as usize]) as usize
        }

        #[inline(always)]
        fn wrap_position(position: u64) -> u32 {
            let mut result = position as u32;
            let gb = position >> 30;
            if gb > 2 {
                result = (result & ((1u32 << 30) - 1)) | ((((gb - 1) & 1) as u32) + 1) << 30;
            }
            result
        }

        // ---- ring buffer (ringbuffer.h) ----

        const SLACK_FOR_EIGHT_BYTE_HASHING: usize = 7;

        struct RingBuffer {
            size: u32,
            mask: u32,
            tail_size: u32,
            total_size: u32,
            cur_size: u32,
            pos: u32,
            /// `data_`: two bytes before `buffer_`, then the buffer and its slack.
            data: Vec<u8>,
        }

        impl RingBuffer {
            fn new(params: &Params) -> RingBuffer {
                let window_bits = compute_rb_bits(params);
                let tail_bits = params.lgblock;
                let size = 1u32 << window_bits;
                let tail_size = 1u32 << tail_bits;
                RingBuffer {
                    size,
                    mask: size - 1,
                    tail_size,
                    total_size: size + tail_size,
                    cur_size: 0,
                    pos: 0,
                    data: Vec::new(),
                }
            }

            #[inline(always)]
            fn buffer(&self) -> &[u8] {
                &self.data[2..]
            }

            fn init_buffer(&mut self, buflen: u32) {
                let mut new_data = vec![0u8; 2 + buflen as usize + SLACK_FOR_EIGHT_BYTE_HASHING];
                if !self.data.is_empty() {
                    let n = 2 + self.cur_size as usize + SLACK_FOR_EIGHT_BYTE_HASHING;
                    new_data[..n].copy_from_slice(&self.data[..n]);
                }
                self.data = new_data;
                self.cur_size = buflen;
                self.data[0] = 0;
                self.data[1] = 0;
                for i in 0..SLACK_FOR_EIGHT_BYTE_HASHING {
                    self.data[2 + self.cur_size as usize + i] = 0;
                }
            }

            fn write_tail(&mut self, bytes: &[u8]) {
                let masked_pos = (self.pos & self.mask) as usize;
                if masked_pos < self.tail_size as usize {
                    let p = self.size as usize + masked_pos;
                    let n = bytes.len().min(self.tail_size as usize - masked_pos);
                    self.data[2 + p..2 + p + n].copy_from_slice(&bytes[..n]);
                }
            }

            fn write(&mut self, bytes: &[u8]) {
                let n = bytes.len();
                if self.pos == 0 && n < self.tail_size as usize {
                    self.pos = n as u32;
                    self.init_buffer(self.pos);
                    self.data[2..2 + n].copy_from_slice(bytes);
                    return;
                }
                if self.cur_size < self.total_size {
                    self.init_buffer(self.total_size);
                    let size = self.size as usize;
                    self.data[2 + size - 2] = 0;
                    self.data[2 + size - 1] = 0;
                    self.data[2 + size] = 241;
                }
                {
                    let masked_pos = (self.pos & self.mask) as usize;
                    self.write_tail(bytes);
                    let size = self.size as usize;
                    if masked_pos + n <= size {
                        self.data[2 + masked_pos..2 + masked_pos + n].copy_from_slice(bytes);
                    } else {
                        let n1 = n.min(self.total_size as usize - masked_pos);
                        self.data[2 + masked_pos..2 + masked_pos + n1].copy_from_slice(&bytes[..n1]);
                        let start = size - masked_pos;
                        self.data[2..2 + (n - start)].copy_from_slice(&bytes[start..]);
                    }
                }
                {
                    let not_first_lap = (self.pos & (1u32 << 31)) != 0;
                    let rb_pos_mask = (1u32 << 31) - 1;
                    let size = self.size as usize;
                    self.data[0] = self.data[2 + size - 2];
                    self.data[1] = self.data[2 + size - 1];
                    self.pos = (self.pos & rb_pos_mask).wrapping_add((n as u32) & rb_pos_mask);
                    if not_first_lap {
                        self.pos |= 1u32 << 31;
                    }
                }
            }
        }

        // ---- static dictionary (dictionary_hash.c, encoder_dict.c) ----

        use ::brotli_decompressor::dictionary::{
            kBrotliDictionary as DICTIONARY, kBrotliDictionaryOffsetsByLength as DICT_OFFSETS,
            kBrotliDictionarySizeBitsByLength as DICT_SIZE_BITS,
        };

        const CUTOFF_TRANSFORMS_COUNT: usize = 10;
        const CUTOFF_TRANSFORMS: u64 = 0x071B520ADA2D3200;

        #[inline(always)]
        fn hash14(data: &[u8], at: usize) -> usize {
            (load32(data, at).wrapping_mul(HASH_MUL32) >> (32 - 14)) as usize
        }

        #[inline(always)]
        fn hash15(data: &[u8], at: usize) -> usize {
            (load32(data, at).wrapping_mul(HASH_MUL32) >> (32 - 15)) as usize
        }

        pub struct EncoderDictionary {
            pub hash_words: Vec<u16>,
            pub hash_lengths: Vec<u8>,
        }

        /// `BrotliEncoderInitDictionaryHash`: the 4-byte prefix hash of the static dictionary words.
        fn init_dictionary_hash() -> EncoderDictionary {
            let mut words = vec![0u16; 32768];
            let mut lengths = vec![0u8; 32768];
            let mut global_idx = 0usize;
            for len in (4usize..=24).rev() {
                let length_lt_8 = if len < 8 { 1 } else { 0 };
                let n = 1usize << DICT_SIZE_BITS[len];
                let base = DICT_OFFSETS[len] as usize;
                for i in 0..n {
                    let j = n - 1 - i;
                    let key = hash14(&DICTIONARY, base + len * j);
                    let idx = (key << 1) + length_lt_8;
                    if (lengths[idx] & 0x80) == 0 {
                        let is_final =
                            (DICT_HASH_FROZEN_IDX[global_idx / 8] & (1u8 << (global_idx % 8))) != 0;
                        words[idx] = j as u16;
                        lengths[idx] = (len + if is_final { 0x80 } else { 0 }) as u8;
                    }
                    global_idx += 1;
                }
            }
            for l in lengths.iter_mut() {
                *l &= 0x7F;
            }
            EncoderDictionary {
                hash_words: words,
                hash_lengths: lengths,
            }
        }

        pub fn encoder_dictionary() -> &'static EncoderDictionary {
            static DICT: ::std::sync::OnceLock<EncoderDictionary> = ::std::sync::OnceLock::new();
            DICT.get_or_init(init_dictionary_hash)
        }

        // ---- hashers (hash.h and the hash_*_inc.h templates) ----

        const LITERAL_BYTE_SCORE: usize = 135;
        const DISTANCE_BIT_PENALTY: usize = 30;
        /// `BROTLI_SCORE_BASE`: `sizeof(size_t)` is 8 in every Node.js build, so on any target.
        const SCORE_BASE: usize = DISTANCE_BIT_PENALTY * 8 * 8;

        #[derive(Clone, Copy, Default)]
        pub struct SearchResult {
            pub len: usize,
            pub distance: usize,
            pub score: usize,
            pub len_code_delta: i32,
        }

        #[inline(always)]
        fn backward_reference_score(copy_length: usize, backward_reference_offset: usize) -> usize {
            SCORE_BASE + LITERAL_BYTE_SCORE * copy_length
                - DISTANCE_BIT_PENALTY * log2_floor_non_zero(backward_reference_offset) as usize
        }

        #[inline(always)]
        fn backward_reference_score_using_last_distance(copy_length: usize) -> usize {
            LITERAL_BYTE_SCORE * copy_length + SCORE_BASE + 15
        }

        #[inline(always)]
        fn backward_reference_penalty_using_last_distance(distance_short_code: usize) -> usize {
            39 + ((0x1CA10 >> (distance_short_code & 0xE)) & 0xE)
        }

        fn prepare_distance_cache(distance_cache: &mut [i32; 16], num_distances: i32) {
            if num_distances > 4 {
                let last_distance = distance_cache[0];
                distance_cache[4] = last_distance - 1;
                distance_cache[5] = last_distance + 1;
                distance_cache[6] = last_distance - 2;
                distance_cache[7] = last_distance + 2;
                distance_cache[8] = last_distance - 3;
                distance_cache[9] = last_distance + 3;
                if num_distances > 10 {
                    let next_last_distance = distance_cache[1];
                    distance_cache[10] = next_last_distance - 1;
                    distance_cache[11] = next_last_distance + 1;
                    distance_cache[12] = next_last_distance - 2;
                    distance_cache[13] = next_last_distance + 2;
                    distance_cache[14] = next_last_distance - 3;
                    distance_cache[15] = next_last_distance + 3;
                }
            }
        }

        #[derive(Default)]
        pub struct HasherCommon {
            pub dict_num_lookups: usize,
            pub dict_num_matches: usize,
        }

        #[allow(clippy::too_many_arguments)]
        fn test_static_dictionary_item(
            len: usize,
            word_idx: usize,
            data: &[u8],
            at: usize,
            max_length: usize,
            max_backward: usize,
            max_distance: usize,
            out: &mut SearchResult,
        ) -> bool {
            let offset = DICT_OFFSETS[len] as usize + len * word_idx;
            if len > max_length {
                return false;
            }
            let matchlen = find_match_length_with_limit(data, at, &DICTIONARY, offset, len);
            if matchlen + CUTOFF_TRANSFORMS_COUNT <= len || matchlen == 0 {
                return false;
            }
            let backward;
            {
                let cut = len - matchlen;
                let transform_id = (cut << 2) + ((CUTOFF_TRANSFORMS >> (cut * 6)) & 0x3F) as usize;
                backward = max_backward + 1 + word_idx + (transform_id << DICT_SIZE_BITS[len]);
            }
            if backward > max_distance {
                return false;
            }
            let score = backward_reference_score(matchlen, backward);
            if score < out.score {
                return false;
            }
            out.len = matchlen;
            out.len_code_delta = len as i32 - matchlen as i32;
            out.distance = backward;
            out.score = score;
            true
        }

        #[allow(clippy::too_many_arguments)]
        fn search_in_static_dictionary(
            common: &mut HasherCommon,
            data: &[u8],
            at: usize,
            max_length: usize,
            max_backward: usize,
            max_distance: usize,
            out: &mut SearchResult,
            shallow: bool,
        ) {
            if common.dict_num_matches < (common.dict_num_lookups >> 7) {
                return;
            }
            let dict = encoder_dictionary();
            let mut key = hash14(data, at) << 1;
            let n = if shallow { 1 } else { 2 };
            for _ in 0..n {
                common.dict_num_lookups += 1;
                let l = dict.hash_lengths[key];
                if l != 0 {
                    let item_matches = test_static_dictionary_item(
                        l as usize,
                        dict.hash_words[key] as usize,
                        data,
                        at,
                        max_length,
                        max_backward,
                        max_distance,
                        out,
                    );
                    if item_matches {
                        common.dict_num_matches += 1;
                    }
                }
                key += 1;
            }
        }

        pub trait Hasher {
            fn hash_type_length(&self) -> usize;
            fn store_lookahead(&self) -> usize;
            fn prepare(&mut self, one_shot: bool, input_size: usize, data: &[u8]);
            fn store(&mut self, data: &[u8], mask: usize, ix: usize);
            fn store_range(&mut self, data: &[u8], mask: usize, ix_start: usize, ix_end: usize) {
                for i in ix_start..ix_end {
                    self.store(data, mask, i);
                }
            }
            fn stitch_to_previous_block(
                &mut self,
                num_bytes: usize,
                position: usize,
                ringbuffer: &[u8],
                ringbuffer_mask: usize,
            ) {
                if num_bytes >= self.hash_type_length() - 1 && position >= 3 {
                    self.store(ringbuffer, ringbuffer_mask, position - 3);
                    self.store(ringbuffer, ringbuffer_mask, position - 2);
                    self.store(ringbuffer, ringbuffer_mask, position - 1);
                }
            }
            fn prepare_distance_cache(&self, distance_cache: &mut [i32; 16]);
            #[allow(clippy::too_many_arguments)]
            fn find_longest_match(
                &mut self,
                data: &[u8],
                ring_buffer_mask: usize,
                distance_cache: &[i32; 16],
                cur_ix: usize,
                max_length: usize,
                max_backward: usize,
                dictionary_distance: usize,
                max_distance: usize,
                out: &mut SearchResult,
            );
        }

        /// `HashLongestMatchQuickly` (H2, H3, H4, H54).
        pub struct HashQuickly<
            const BUCKET_BITS: u32,
            const SWEEP_BITS: u32,
            const HASH_LEN: u32,
            const USE_DICTIONARY: bool,
        > {
            common: HasherCommon,
            buckets: Vec<u32>,
        }

        impl<
            const BUCKET_BITS: u32,
            const SWEEP_BITS: u32,
            const HASH_LEN: u32,
            const USE_DICTIONARY: bool,
        > HashQuickly<BUCKET_BITS, SWEEP_BITS, HASH_LEN, USE_DICTIONARY>
        {
            const BUCKET_SIZE: usize = 1 << BUCKET_BITS;
            const BUCKET_MASK: usize = Self::BUCKET_SIZE - 1;
            const BUCKET_SWEEP: usize = 1 << SWEEP_BITS;
            const BUCKET_SWEEP_MASK: usize = (Self::BUCKET_SWEEP - 1) << 3;

            fn new() -> Self {
                HashQuickly {
                    common: HasherCommon::default(),
                    buckets: vec![0u32; Self::BUCKET_SIZE],
                }
            }

            #[inline(always)]
            fn hash_bytes(data: &[u8], at: usize) -> usize {
                let h = (load64(data, at) << (64 - 8 * HASH_LEN)).wrapping_mul(HASH_MUL64);
                (h >> (64 - BUCKET_BITS)) as u32 as usize
            }
        }

        impl<
            const BUCKET_BITS: u32,
            const SWEEP_BITS: u32,
            const HASH_LEN: u32,
            const USE_DICTIONARY: bool,
        > Hasher for HashQuickly<BUCKET_BITS, SWEEP_BITS, HASH_LEN, USE_DICTIONARY>
        {
            fn hash_type_length(&self) -> usize {
                8
            }
            fn store_lookahead(&self) -> usize {
                8
            }
            fn prepare(&mut self, one_shot: bool, input_size: usize, data: &[u8]) {
                let partial_prepare_threshold = Self::BUCKET_SIZE >> 5;
                if one_shot && input_size <= partial_prepare_threshold {
                    for i in 0..input_size {
                        let key = Self::hash_bytes(data, i);
                        if Self::BUCKET_SWEEP == 1 {
                            self.buckets[key] = 0;
                        } else {
                            for j in 0..Self::BUCKET_SWEEP {
                                self.buckets[(key + (j << 3)) & Self::BUCKET_MASK] = 0;
                            }
                        }
                    }
                } else {
                    for b in self.buckets.iter_mut() {
                        *b = 0;
                    }
                }
            }
            #[inline(always)]
            fn store(&mut self, data: &[u8], mask: usize, ix: usize) {
                let key = Self::hash_bytes(data, ix & mask);
                if Self::BUCKET_SWEEP == 1 {
                    self.buckets[key] = ix as u32;
                } else {
                    let off = ix & Self::BUCKET_SWEEP_MASK;
                    self.buckets[(key + off) & Self::BUCKET_MASK] = ix as u32;
                }
            }
            fn prepare_distance_cache(&self, _distance_cache: &mut [i32; 16]) {}
            fn find_longest_match(
                &mut self,
                data: &[u8],
                ring_buffer_mask: usize,
                distance_cache: &[i32; 16],
                cur_ix: usize,
                max_length: usize,
                max_backward: usize,
                dictionary_distance: usize,
                max_distance: usize,
                out: &mut SearchResult,
            ) {
                let best_len_in = out.len;
                let cur_ix_masked = cur_ix & ring_buffer_mask;
                let mut compare_char = data[cur_ix_masked + best_len_in];
                let key = Self::hash_bytes(data, cur_ix_masked);
                let mut key_out = 0usize;
                let min_score = out.score;
                let mut best_score = out.score;
                let mut best_len = best_len_in;
                let cached_backward = distance_cache[0] as isize as usize;
                let mut prev_ix = cur_ix.wrapping_sub(cached_backward);
                out.len_code_delta = 0;
                if prev_ix < cur_ix {
                    prev_ix &= ring_buffer_mask as u32 as usize;
                    if compare_char == data[prev_ix + best_len] {
                        let len = find_match_length_with_limit(
                            data,
                            prev_ix,
                            data,
                            cur_ix_masked,
                            max_length,
                        );
                        if len >= 4 {
                            let score = backward_reference_score_using_last_distance(len);
                            if best_score < score {
                                out.len = len;
                                out.distance = cached_backward;
                                out.score = score;
                                if Self::BUCKET_SWEEP == 1 {
                                    self.buckets[key] = cur_ix as u32;
                                    return;
                                } else {
                                    best_len = len;
                                    best_score = score;
                                    compare_char = data[cur_ix_masked + len];
                                }
                            }
                        }
                    }
                }
                if Self::BUCKET_SWEEP == 1 {
                    prev_ix = self.buckets[key] as usize;
                    self.buckets[key] = cur_ix as u32;
                    let backward = cur_ix.wrapping_sub(prev_ix);
                    prev_ix &= ring_buffer_mask as u32 as usize;
                    if compare_char != data[prev_ix + best_len_in] {
                        return;
                    }
                    if backward == 0 || backward > max_backward {
                        return;
                    }
                    let len =
                        find_match_length_with_limit(data, prev_ix, data, cur_ix_masked, max_length);
                    if len >= 4 {
                        let score = backward_reference_score(len, backward);
                        if best_score < score {
                            out.len = len;
                            out.distance = backward;
                            out.score = score;
                            return;
                        }
                    }
                } else {
                    let mut keys = [0usize; 4];
                    for i in 0..Self::BUCKET_SWEEP {
                        keys[i] = (key + (i << 3)) & Self::BUCKET_MASK;
                    }
                    key_out = keys[(cur_ix & Self::BUCKET_SWEEP_MASK) >> 3];
                    for i in 0..Self::BUCKET_SWEEP {
                        prev_ix = self.buckets[keys[i]] as usize;
                        let backward = cur_ix.wrapping_sub(prev_ix);
                        prev_ix &= ring_buffer_mask as u32 as usize;
                        if compare_char != data[prev_ix + best_len] {
                            continue;
                        }
                        if backward == 0 || backward > max_backward {
                            continue;
                        }
                        let len = find_match_length_with_limit(
                            data,
                            prev_ix,
                            data,
                            cur_ix_masked,
                            max_length,
                        );
                        if len >= 4 {
                            let score = backward_reference_score(len, backward);
                            if best_score < score {
                                best_len = len;
                                out.len = len;
                                compare_char = data[cur_ix_masked + len];
                                best_score = score;
                                out.score = score;
                                out.distance = backward;
                            }
                        }
                    }
                }
                if USE_DICTIONARY && min_score == out.score {
                    search_in_static_dictionary(
                        &mut self.common,
                        data,
                        cur_ix_masked,
                        max_length,
                        dictionary_distance,
                        max_distance,
                        out,
                        true,
                    );
                }
                if Self::BUCKET_SWEEP != 1 {
                    self.buckets[key_out] = cur_ix as u32;
                }
            }
        }

        /// `HashLongestMatch` (H5) and `HashLongestMatch64` (H6, `WIDE`).
        pub struct HashLongestMatch<const WIDE: bool> {
            common: HasherCommon,
            bucket_size: usize,
            block_size: usize,
            hash_shift: u32,
            hash_mul: u64,
            block_mask: u32,
            block_bits: u32,
            num_last_distances_to_check: i32,
            num: Vec<u16>,
            buckets: Vec<u32>,
        }

        impl<const WIDE: bool> HashLongestMatch<WIDE> {
            fn new(hp: &HasherParams) -> Self {
                let bucket_size = 1usize << hp.bucket_bits;
                let block_size = 1usize << hp.block_bits;
                HashLongestMatch {
                    common: HasherCommon::default(),
                    bucket_size,
                    block_size,
                    hash_shift: (32 - hp.bucket_bits) as u32,
                    hash_mul: HASH_MUL64 << (64 - 5 * 8),
                    block_mask: (block_size - 1) as u32,
                    block_bits: hp.block_bits as u32,
                    num_last_distances_to_check: hp.num_last_distances_to_check,
                    num: vec![0u16; bucket_size],
                    buckets: vec![0u32; bucket_size * block_size],
                }
            }

            #[inline(always)]
            fn hash_bytes(&self, data: &[u8], at: usize) -> usize {
                if WIDE {
                    (load64(data, at).wrapping_mul(self.hash_mul) >> (64 - 15)) as usize
                } else {
                    (load32(data, at).wrapping_mul(HASH_MUL32) >> self.hash_shift) as usize
                }
            }
        }

        impl<const WIDE: bool> Hasher for HashLongestMatch<WIDE> {
            fn hash_type_length(&self) -> usize {
                if WIDE { 8 } else { 4 }
            }
            fn store_lookahead(&self) -> usize {
                if WIDE { 8 } else { 4 }
            }
            fn prepare(&mut self, one_shot: bool, input_size: usize, data: &[u8]) {
                let partial_prepare_threshold = self.bucket_size >> 6;
                if one_shot && input_size <= partial_prepare_threshold {
                    for i in 0..input_size {
                        let key = self.hash_bytes(data, i);
                        self.num[key] = 0;
                    }
                } else {
                    for v in self.num.iter_mut() {
                        *v = 0;
                    }
                }
            }
            #[inline(always)]
            fn store(&mut self, data: &[u8], mask: usize, ix: usize) {
                let key = self.hash_bytes(data, ix & mask);
                let minor_ix = (self.num[key] as u32 & self.block_mask) as usize;
                let offset = minor_ix + (key << self.block_bits);
                self.num[key] = self.num[key].wrapping_add(1);
                self.buckets[offset] = ix as u32;
            }
            fn prepare_distance_cache(&self, distance_cache: &mut [i32; 16]) {
                prepare_distance_cache(distance_cache, self.num_last_distances_to_check);
            }
            fn find_longest_match(
                &mut self,
                data: &[u8],
                ring_buffer_mask: usize,
                distance_cache: &[i32; 16],
                cur_ix: usize,
                max_length: usize,
                max_backward: usize,
                dictionary_distance: usize,
                max_distance: usize,
                out: &mut SearchResult,
            ) {
                let cur_ix_masked = cur_ix & ring_buffer_mask;
                let min_score = out.score;
                let mut best_score = out.score;
                let mut best_len = out.len;
                let key = self.hash_bytes(data, cur_ix_masked);
                let bucket_start = key << self.block_bits;
                out.len = 0;
                out.len_code_delta = 0;
                for i in 0..self.num_last_distances_to_check as usize {
                    let backward = distance_cache[i] as isize as usize;
                    let mut prev_ix = cur_ix.wrapping_sub(backward);
                    if prev_ix >= cur_ix {
                        continue;
                    }
                    if backward > max_backward {
                        continue;
                    }
                    prev_ix &= ring_buffer_mask;
                    if cur_ix_masked + best_len > ring_buffer_mask {
                        break;
                    }
                    if prev_ix + best_len > ring_buffer_mask
                        || data[cur_ix_masked + best_len] != data[prev_ix + best_len]
                    {
                        continue;
                    }
                    let len =
                        find_match_length_with_limit(data, prev_ix, data, cur_ix_masked, max_length);
                    if len >= 3 || (len == 2 && i < 2) {
                        let mut score = backward_reference_score_using_last_distance(len);
                        if best_score < score {
                            if i != 0 {
                                score -= backward_reference_penalty_using_last_distance(i);
                            }
                            if best_score < score {
                                best_score = score;
                                best_len = len;
                                out.len = best_len;
                                out.distance = backward;
                                out.score = best_score;
                            }
                        }
                    }
                }
                if best_len < 3 {
                    best_len = 3;
                }
                {
                    let num_key = self.num[key] as usize;
                    let down = if num_key > self.block_size {
                        num_key - self.block_size
                    } else {
                        0
                    };
                    let first4 = load32(data, cur_ix_masked);
                    let mut i = num_key;
                    while i > down {
                        i -= 1;
                        let mut prev_ix =
                            self.buckets[bucket_start + (i & self.block_mask as usize)] as usize;
                        let backward = cur_ix.wrapping_sub(prev_ix);
                        if backward > max_backward {
                            break;
                        }
                        prev_ix &= ring_buffer_mask;
                        if cur_ix_masked + best_len > ring_buffer_mask {
                            break;
                        }
                        if prev_ix + best_len > ring_buffer_mask
                            || load32(data, cur_ix_masked + best_len - 3)
                                != load32(data, prev_ix + best_len - 3)
                        {
                            continue;
                        }
                        if WIDE {
                            let current4 = load32(data, prev_ix);
                            if first4 != current4 {
                                continue;
                            }
                            let len = find_match_length_with_limit(
                                data,
                                prev_ix + 4,
                                data,
                                cur_ix_masked + 4,
                                max_length - 4,
                            ) + 4;
                            let score = backward_reference_score(len, backward);
                            if best_score < score {
                                best_score = score;
                                best_len = len;
                                out.len = best_len;
                                out.distance = backward;
                                out.score = best_score;
                            }
                        } else {
                            let len = find_match_length_with_limit(
                                data,
                                prev_ix,
                                data,
                                cur_ix_masked,
                                max_length,
                            );
                            if len >= 4 {
                                let score = backward_reference_score(len, backward);
                                if best_score < score {
                                    best_score = score;
                                    best_len = len;
                                    out.len = best_len;
                                    out.distance = backward;
                                    out.score = best_score;
                                }
                            }
                        }
                    }
                    self.buckets[bucket_start + (num_key & self.block_mask as usize)] = cur_ix as u32;
                    self.num[key] = self.num[key].wrapping_add(1);
                }
                if min_score == out.score {
                    search_in_static_dictionary(
                        &mut self.common,
                        data,
                        cur_ix_masked,
                        max_length,
                        dictionary_distance,
                        max_distance,
                        out,
                        false,
                    );
                }
            }
        }

        const TAG_HASH_BITS: u32 = 8;
        const TAG_HASH_MASK: usize = (1 << TAG_HASH_BITS) - 1;

        /// `HashLongestMatchSimd` (H58) and `HashLongestMatch64Simd` (H68, `WIDE`).
        pub struct HashLongestMatchSimd<const WIDE: bool> {
            common: HasherCommon,
            bucket_size: usize,
            block_size: usize,
            hash_shift: u32,
            hash_mul: u64,
            block_mask: u32,
            block_bits: u32,
            num_last_distances_to_check: i32,
            num: Vec<u16>,
            tags: Vec<u8>,
            buckets: Vec<u32>,
        }

        impl<const WIDE: bool> HashLongestMatchSimd<WIDE> {
            fn new(hp: &HasherParams) -> Self {
                let bucket_size = 1usize << hp.bucket_bits;
                let block_size = 1usize << hp.block_bits;
                HashLongestMatchSimd {
                    common: HasherCommon::default(),
                    bucket_size,
                    block_size,
                    hash_shift: (32 - hp.bucket_bits) as u32 - TAG_HASH_BITS,
                    hash_mul: HASH_MUL64 << (64 - 5 * 8),
                    block_mask: (block_size - 1) as u32,
                    block_bits: hp.block_bits as u32,
                    num_last_distances_to_check: hp.num_last_distances_to_check,
                    num: vec![0u16; bucket_size],
                    tags: vec![0u8; bucket_size * block_size],
                    buckets: vec![0u32; bucket_size * block_size],
                }
            }

            #[inline(always)]
            fn hash_bytes(&self, data: &[u8], at: usize) -> usize {
                if WIDE {
                    (load64(data, at).wrapping_mul(self.hash_mul) >> (64 - 15 - TAG_HASH_BITS)) as usize
                } else {
                    (load32(data, at).wrapping_mul(HASH_MUL32) >> self.hash_shift) as usize
                }
            }

            /// `GetMatchingTagMask`: bit `j` is set when `tag_bucket[j] == tag`, for the first
            /// `min(chunk_count, 4) * 16` slots, then rotated right by `head` in the bucket's width.
            #[inline(always)]
            fn matching_tag_mask(&self, tag: u8, tag_start: usize, head: usize) -> u64 {
                let chunk_count = self.block_size / 16;
                let n = chunk_count.min(4) * 16;
                let mut matches = 0u64;
                let bucket = &self.tags[tag_start..tag_start + n];
                for (j, &t) in bucket.iter().enumerate() {
                    if t == tag {
                        matches |= 1u64 << j;
                    }
                }
                if chunk_count == 1 {
                    return (matches as u16).rotate_right((head & 0x0F) as u32) as u64;
                }
                if chunk_count == 2 {
                    return (matches as u32).rotate_right((head & 0x1F) as u32) as u64;
                }
                matches.rotate_right((head & 0x3F) as u32)
            }
        }

        impl<const WIDE: bool> Hasher for HashLongestMatchSimd<WIDE> {
            fn hash_type_length(&self) -> usize {
                if WIDE { 8 } else { 4 }
            }
            fn store_lookahead(&self) -> usize {
                if WIDE { 8 } else { 4 }
            }
            fn prepare(&mut self, one_shot: bool, input_size: usize, data: &[u8]) {
                let partial_prepare_threshold = self.bucket_size >> 6;
                if one_shot && input_size <= partial_prepare_threshold {
                    for i in 0..input_size {
                        let hash = self.hash_bytes(data, i);
                        let key = hash >> TAG_HASH_BITS;
                        self.num[key] = 65535;
                    }
                } else {
                    for v in self.num.iter_mut() {
                        *v = 65535;
                    }
                }
            }
            #[inline(always)]
            fn store(&mut self, data: &[u8], mask: usize, ix: usize) {
                let hash = self.hash_bytes(data, ix & mask);
                let key = hash >> TAG_HASH_BITS;
                let tag = (hash & TAG_HASH_MASK) as u8;
                let minor_ix = (self.num[key] as u32 & self.block_mask) as usize;
                let offset = minor_ix + (key << self.block_bits);
                self.num[key] = self.num[key].wrapping_sub(1);
                self.buckets[offset] = ix as u32;
                self.tags[offset] = tag;
            }
            fn prepare_distance_cache(&self, distance_cache: &mut [i32; 16]) {
                prepare_distance_cache(distance_cache, self.num_last_distances_to_check);
            }
            fn find_longest_match(
                &mut self,
                data: &[u8],
                ring_buffer_mask: usize,
                distance_cache: &[i32; 16],
                cur_ix: usize,
                max_length: usize,
                max_backward: usize,
                dictionary_distance: usize,
                max_distance: usize,
                out: &mut SearchResult,
            ) {
                let cur_ix_masked = cur_ix & ring_buffer_mask;
                let min_score = out.score;
                let mut best_score = out.score;
                let mut best_len = out.len;
                let hash = self.hash_bytes(data, cur_ix_masked);
                let key = hash >> TAG_HASH_BITS;
                let bucket_start = key << self.block_bits;
                out.len = 0;
                out.len_code_delta = 0;
                for i in 0..self.num_last_distances_to_check as usize {
                    let backward = distance_cache[i] as isize as usize;
                    let mut prev_ix = cur_ix.wrapping_sub(backward);
                    if prev_ix >= cur_ix {
                        continue;
                    }
                    if backward > max_backward {
                        continue;
                    }
                    prev_ix &= ring_buffer_mask;
                    if cur_ix_masked + best_len > ring_buffer_mask {
                        break;
                    }
                    if prev_ix + best_len > ring_buffer_mask
                        || data[cur_ix_masked + best_len] != data[prev_ix + best_len]
                    {
                        continue;
                    }
                    let len =
                        find_match_length_with_limit(data, prev_ix, data, cur_ix_masked, max_length);
                    if len >= 3 || (len == 2 && i < 2) {
                        let mut score = backward_reference_score_using_last_distance(len);
                        if best_score < score {
                            if i != 0 {
                                score -= backward_reference_penalty_using_last_distance(i);
                            }
                            if best_score < score {
                                best_score = score;
                                best_len = len;
                                out.len = best_len;
                                out.distance = backward;
                                out.score = best_score;
                            }
                        }
                    }
                }
                if best_len < 3 {
                    best_len = 3;
                }
                {
                    let tag = (hash & TAG_HASH_MASK) as u8;
                    let head = (self.num[key] as usize + 1) & self.block_mask as usize;
                    let mut matches = self.matching_tag_mask(tag, bucket_start, head);
                    let n: u16 = 65535 - self.num[key];
                    let block_has_unused_slots: u64 = (self.block_size > n as usize) as u64;
                    let mask: u64 = (block_has_unused_slots << (n & 63)).wrapping_sub(1);
                    matches &= mask;
                    let first4 = load32(data, cur_ix_masked);
                    while matches > 0 {
                        let rb_index =
                            (head + matches.trailing_zeros() as usize) & self.block_mask as usize;
                        matches &= matches - 1;
                        let mut prev_ix = self.buckets[bucket_start + rb_index] as usize;
                        let backward = cur_ix.wrapping_sub(prev_ix);
                        if backward > max_backward {
                            break;
                        }
                        prev_ix &= ring_buffer_mask;
                        if cur_ix_masked + best_len > ring_buffer_mask {
                            break;
                        }
                        if prev_ix + best_len > ring_buffer_mask
                            || load32(data, cur_ix_masked + best_len - 3)
                                != load32(data, prev_ix + best_len - 3)
                        {
                            continue;
                        }
                        if WIDE {
                            let current4 = load32(data, prev_ix);
                            if first4 != current4 {
                                continue;
                            }
                            let len = find_match_length_with_limit(
                                data,
                                prev_ix + 4,
                                data,
                                cur_ix_masked + 4,
                                max_length - 4,
                            ) + 4;
                            let score = backward_reference_score(len, backward);
                            if best_score < score {
                                best_score = score;
                                best_len = len;
                                out.len = best_len;
                                out.distance = backward;
                                out.score = best_score;
                            }
                        } else {
                            let len = find_match_length_with_limit(
                                data,
                                prev_ix,
                                data,
                                cur_ix_masked,
                                max_length,
                            );
                            if len >= 4 {
                                let score = backward_reference_score(len, backward);
                                if best_score < score {
                                    best_score = score;
                                    best_len = len;
                                    out.len = best_len;
                                    out.distance = backward;
                                    out.score = best_score;
                                }
                            }
                        }
                    }
                    let slot = bucket_start + (self.num[key] as u32 & self.block_mask) as usize;
                    self.buckets[slot] = cur_ix as u32;
                    self.tags[slot] = tag;
                    self.num[key] = self.num[key].wrapping_sub(1);
                }
                if min_score == out.score {
                    search_in_static_dictionary(
                        &mut self.common,
                        data,
                        cur_ix_masked,
                        max_length,
                        dictionary_distance,
                        max_distance,
                        out,
                        false,
                    );
                }
            }
        }

        /// `HashForgetfulChain` (H40, H41, H42), with 15 bucket bits.
        pub struct HashForgetfulChain<
            const NUM_BANKS: usize,
            const BANK_BITS: u32,
            const NUM_LAST: usize,
        > {
            common: HasherCommon,
            free_slot_idx: Vec<u16>,
            max_hops: usize,
            addr: Vec<u32>,
            head: Vec<u16>,
            tiny_hash: Vec<u8>,
            /// `banks[bank].slots[idx]` as (delta, next).
            slots: Vec<(u16, u16)>,
        }

        const FORGETFUL_BUCKET_BITS: u32 = 15;
        const FORGETFUL_BUCKET_SIZE: usize = 1 << FORGETFUL_BUCKET_BITS;

        impl<const NUM_BANKS: usize, const BANK_BITS: u32, const NUM_LAST: usize>
            HashForgetfulChain<NUM_BANKS, BANK_BITS, NUM_LAST>
        {
            const BANK_SIZE: usize = 1 << BANK_BITS;

            fn new(quality: i32) -> Self {
                HashForgetfulChain {
                    common: HasherCommon::default(),
                    free_slot_idx: vec![0u16; NUM_BANKS],
                    max_hops: (if quality > 6 { 7usize } else { 8 }) << (quality - 4),
                    addr: vec![0u32; FORGETFUL_BUCKET_SIZE],
                    head: vec![0u16; FORGETFUL_BUCKET_SIZE],
                    tiny_hash: vec![0u8; 65536],
                    slots: vec![(0u16, 0u16); NUM_BANKS * Self::BANK_SIZE],
                }
            }

            #[inline(always)]
            fn hash_bytes(data: &[u8], at: usize) -> usize {
                (load32(data, at).wrapping_mul(HASH_MUL32) >> (32 - FORGETFUL_BUCKET_BITS)) as usize
            }
        }

        impl<const NUM_BANKS: usize, const BANK_BITS: u32, const NUM_LAST: usize> Hasher
            for HashForgetfulChain<NUM_BANKS, BANK_BITS, NUM_LAST>
        {
            fn hash_type_length(&self) -> usize {
                4
            }
            fn store_lookahead(&self) -> usize {
                4
            }
            fn prepare(&mut self, one_shot: bool, input_size: usize, data: &[u8]) {
                let partial_prepare_threshold = FORGETFUL_BUCKET_SIZE >> 6;
                if one_shot && input_size <= partial_prepare_threshold {
                    for i in 0..input_size {
                        let bucket = Self::hash_bytes(data, i);
                        self.addr[bucket] = 0xCCCCCCCC;
                        self.head[bucket] = 0xCCCC;
                    }
                } else {
                    for v in self.addr.iter_mut() {
                        *v = 0xCCCCCCCC;
                    }
                    for v in self.head.iter_mut() {
                        *v = 0;
                    }
                }
                for v in self.tiny_hash.iter_mut() {
                    *v = 0;
                }
                for v in self.free_slot_idx.iter_mut() {
                    *v = 0;
                }
            }
            #[inline(always)]
            fn store(&mut self, data: &[u8], mask: usize, ix: usize) {
                let key = Self::hash_bytes(data, ix & mask);
                let bank = key & (NUM_BANKS - 1);
                let idx = self.free_slot_idx[bank] as usize & (Self::BANK_SIZE - 1);
                self.free_slot_idx[bank] = self.free_slot_idx[bank].wrapping_add(1);
                let mut delta = ix.wrapping_sub(self.addr[key] as usize);
                self.tiny_hash[ix as u16 as usize] = key as u8;
                if delta > 0xFFFF {
                    delta = 0xFFFF;
                }
                self.slots[bank * Self::BANK_SIZE + idx] = (delta as u16, self.head[key]);
                self.addr[key] = ix as u32;
                self.head[key] = idx as u16;
            }
            fn prepare_distance_cache(&self, distance_cache: &mut [i32; 16]) {
                prepare_distance_cache(distance_cache, NUM_LAST as i32);
            }
            fn find_longest_match(
                &mut self,
                data: &[u8],
                ring_buffer_mask: usize,
                distance_cache: &[i32; 16],
                cur_ix: usize,
                max_length: usize,
                max_backward: usize,
                dictionary_distance: usize,
                max_distance: usize,
                out: &mut SearchResult,
            ) {
                let cur_ix_masked = cur_ix & ring_buffer_mask;
                let min_score = out.score;
                let mut best_score = out.score;
                let mut best_len = out.len;
                let key = Self::hash_bytes(data, cur_ix_masked);
                let tiny_hash = key as u8;
                out.len = 0;
                out.len_code_delta = 0;
                for i in 0..NUM_LAST {
                    let backward = distance_cache[i] as isize as usize;
                    let mut prev_ix = cur_ix.wrapping_sub(backward);
                    if i > 0 && self.tiny_hash[prev_ix as u16 as usize] != tiny_hash {
                        continue;
                    }
                    if prev_ix >= cur_ix || backward > max_backward {
                        continue;
                    }
                    prev_ix &= ring_buffer_mask;
                    let len =
                        find_match_length_with_limit(data, prev_ix, data, cur_ix_masked, max_length);
                    if len >= 2 {
                        let mut score = backward_reference_score_using_last_distance(len);
                        if best_score < score {
                            if i != 0 {
                                score -= backward_reference_penalty_using_last_distance(i);
                            }
                            if best_score < score {
                                best_score = score;
                                best_len = len;
                                out.len = best_len;
                                out.distance = backward;
                                out.score = best_score;
                            }
                        }
                    }
                }
                if best_len < 3 {
                    best_len = 3;
                }
                {
                    let bank = key & (NUM_BANKS - 1);
                    let mut backward = 0usize;
                    let mut hops = self.max_hops;
                    let mut delta = cur_ix.wrapping_sub(self.addr[key] as usize);
                    let mut slot = self.head[key] as usize;
                    while hops > 0 {
                        hops -= 1;
                        let last = slot;
                        backward = backward.wrapping_add(delta);
                        if backward > max_backward {
                            break;
                        }
                        let prev_ix = cur_ix.wrapping_sub(backward) & ring_buffer_mask;
                        let (d, next) = self.slots[bank * Self::BANK_SIZE + last];
                        slot = next as usize;
                        delta = d as usize;
                        if cur_ix_masked + best_len > ring_buffer_mask
                            || prev_ix + best_len > ring_buffer_mask
                            || load32(data, cur_ix_masked + best_len - 3)
                                != load32(data, prev_ix + best_len - 3)
                        {
                            continue;
                        }
                        let len = find_match_length_with_limit(
                            data,
                            prev_ix,
                            data,
                            cur_ix_masked,
                            max_length,
                        );
                        if len >= 4 {
                            let score = backward_reference_score(len, backward);
                            if best_score < score {
                                best_score = score;
                                best_len = len;
                                out.len = best_len;
                                out.distance = backward;
                                out.score = best_score;
                            }
                        }
                    }
                    self.store(data, ring_buffer_mask, cur_ix);
                }
                if out.score == min_score {
                    search_in_static_dictionary(
                        &mut self.common,
                        data,
                        cur_ix_masked,
                        max_length,
                        dictionary_distance,
                        max_distance,
                        out,
                        false,
                    );
                }
            }
        }

        /// `HashRolling` (hash_rolling_inc.h): `HROLLING_FAST` (`JUMP` 4) and `HROLLING`
        /// (`JUMP` 1), the long distance hashers of the large window composites. One position per
        /// bucket, keyed by a rolling hash of the 32 bytes that start there.
        pub struct HashRolling<const JUMP: usize> {
            state: u32,
            table: Vec<u32>,
            next_ix: usize,
            factor: u32,
            factor_remove: u32,
        }

        const ROLLING_CHUNKLEN: usize = 32;
        const ROLLING_NUMBUCKETS: usize = 16777216;
        const ROLLING_MASK: u32 = ((ROLLING_NUMBUCKETS * 64) - 1) as u32;
        const ROLLING_HASH_MUL32: u32 = 69069;
        const ROLLING_INVALID_POS: u32 = 0xffffffff;

        impl<const JUMP: usize> HashRolling<JUMP> {
            /// `Initialize`.
            fn new() -> Self {
                let factor = ROLLING_HASH_MUL32;
                // factor**steps modulo 2^32 (the multiplications rely on 32-bit overflow).
                let mut factor_remove: u32 = 1;
                let mut i = 0;
                while i < ROLLING_CHUNKLEN {
                    factor_remove = factor_remove.wrapping_mul(factor);
                    i += JUMP;
                }
                HashRolling {
                    state: 0,
                    table: vec![ROLLING_INVALID_POS; ROLLING_NUMBUCKETS],
                    next_ix: 0,
                    factor,
                    factor_remove,
                }
            }

            #[inline(always)]
            fn hash_byte(byte: u8) -> u32 {
                byte as u32 + 1
            }

            #[inline(always)]
            fn hash_rolling_function_initial(state: u32, add: u8, factor: u32) -> u32 {
                factor.wrapping_mul(state).wrapping_add(Self::hash_byte(add))
            }

            #[inline(always)]
            fn hash_rolling_function(
                state: u32,
                add: u8,
                rem: u8,
                factor: u32,
                factor_remove: u32,
            ) -> u32 {
                factor
                    .wrapping_mul(state)
                    .wrapping_add(Self::hash_byte(add))
                    .wrapping_sub(factor_remove.wrapping_mul(Self::hash_byte(rem)))
            }

            /// `Prepare` with its data at `data[start..]`.
            fn prepare_at(&mut self, input_size: usize, data: &[u8], start: usize) {
                // Too small size, cannot use this hasher.
                if input_size < ROLLING_CHUNKLEN {
                    return;
                }
                self.state = 0;
                let mut i = 0;
                while i < ROLLING_CHUNKLEN {
                    self.state =
                        Self::hash_rolling_function_initial(self.state, data[start + i], self.factor);
                    i += JUMP;
                }
            }
        }

        impl<const JUMP: usize> Hasher for HashRolling<JUMP> {
            fn hash_type_length(&self) -> usize {
                4
            }
            fn store_lookahead(&self) -> usize {
                4
            }
            fn prepare(&mut self, _one_shot: bool, input_size: usize, data: &[u8]) {
                self.prepare_at(input_size, data, 0);
            }
            fn store(&mut self, _data: &[u8], _mask: usize, _ix: usize) {}
            fn store_range(&mut self, _data: &[u8], _mask: usize, _ix_start: usize, _ix_end: usize) {}
            fn stitch_to_previous_block(
                &mut self,
                num_bytes: usize,
                mut position: usize,
                ringbuffer: &[u8],
                ring_buffer_mask: usize,
            ) {
                // In this case we must re-initialize the hasher from scratch from the current
                // position.
                let mut available = num_bytes;
                if (position & (JUMP - 1)) != 0 {
                    let diff = JUMP - (position & (JUMP - 1));
                    available = if diff > available { 0 } else { available - diff };
                    position += diff;
                }
                let position_masked = position & ring_buffer_mask;
                // Wrapping around the ring buffer is not handled.
                if available > ring_buffer_mask - position_masked {
                    available = ring_buffer_mask - position_masked;
                }
                self.prepare_at(available, ringbuffer, position & ring_buffer_mask);
                self.next_ix = position;
            }
            fn prepare_distance_cache(&self, _distance_cache: &mut [i32; 16]) {}
            fn find_longest_match(
                &mut self,
                data: &[u8],
                ring_buffer_mask: usize,
                _distance_cache: &[i32; 16],
                cur_ix: usize,
                max_length: usize,
                max_backward: usize,
                _dictionary_distance: usize,
                _max_distance: usize,
                out: &mut SearchResult,
            ) {
                let cur_ix_masked = cur_ix & ring_buffer_mask;
                if (cur_ix & (JUMP - 1)) != 0 {
                    return;
                }
                // Not enough lookahead.
                if max_length < ROLLING_CHUNKLEN {
                    return;
                }
                let mut pos = self.next_ix;
                while pos <= cur_ix {
                    let code = self.state & ROLLING_MASK;
                    let rem = data[pos & ring_buffer_mask];
                    let add = data[(pos + ROLLING_CHUNKLEN) & ring_buffer_mask];
                    self.state = Self::hash_rolling_function(
                        self.state,
                        add,
                        rem,
                        self.factor,
                        self.factor_remove,
                    );
                    if (code as usize) < ROLLING_NUMBUCKETS {
                        let found_ix = self.table[code as usize];
                        self.table[code as usize] = pos as u32;
                        if pos == cur_ix && found_ix != ROLLING_INVALID_POS {
                            // The cast to 32 bits makes backward distances up to 4 GB work even
                            // if cur_ix is above 4 GB.
                            let backward = cur_ix.wrapping_sub(found_ix as usize) as u32 as usize;
                            if backward <= max_backward {
                                let found_ix_masked = found_ix as usize & ring_buffer_mask;
                                let len = find_match_length_with_limit(
                                    data,
                                    found_ix_masked,
                                    data,
                                    cur_ix_masked,
                                    max_length,
                                );
                                if len >= 4 && len > out.len {
                                    let score = backward_reference_score(len, backward);
                                    if score > out.score {
                                        out.len = len;
                                        out.distance = backward;
                                        out.score = score;
                                        out.len_code_delta = 0;
                                    }
                                }
                            }
                        }
                    }
                    pos += JUMP;
                }
                self.next_ix = cur_ix + JUMP;
            }
        }

        /// `HashComposite` (hash_composite_inc.h): H35 (H3 and `HROLLING_FAST`), H55 (H54 and
        /// `HROLLING_FAST`) and H65 (H6 and `HROLLING`), the hashers of windows over 24 bits.
        pub struct HashComposite<A: Hasher, B: Hasher> {
            ha: A,
            hb: B,
        }

        impl<A: Hasher, B: Hasher> Hasher for HashComposite<A, B> {
            fn hash_type_length(&self) -> usize {
                self.ha.hash_type_length().max(self.hb.hash_type_length())
            }
            fn store_lookahead(&self) -> usize {
                self.ha.store_lookahead().max(self.hb.store_lookahead())
            }
            fn prepare(&mut self, one_shot: bool, input_size: usize, data: &[u8]) {
                self.ha.prepare(one_shot, input_size, data);
                self.hb.prepare(one_shot, input_size, data);
            }
            fn store(&mut self, data: &[u8], mask: usize, ix: usize) {
                self.ha.store(data, mask, ix);
                self.hb.store(data, mask, ix);
            }
            fn store_range(&mut self, data: &[u8], mask: usize, ix_start: usize, ix_end: usize) {
                self.ha.store_range(data, mask, ix_start, ix_end);
                self.hb.store_range(data, mask, ix_start, ix_end);
            }
            fn stitch_to_previous_block(
                &mut self,
                num_bytes: usize,
                position: usize,
                ringbuffer: &[u8],
                ring_buffer_mask: usize,
            ) {
                self.ha.stitch_to_previous_block(num_bytes, position, ringbuffer, ring_buffer_mask);
                self.hb.stitch_to_previous_block(num_bytes, position, ringbuffer, ring_buffer_mask);
            }
            fn prepare_distance_cache(&self, distance_cache: &mut [i32; 16]) {
                self.ha.prepare_distance_cache(distance_cache);
                self.hb.prepare_distance_cache(distance_cache);
            }
            fn find_longest_match(
                &mut self,
                data: &[u8],
                ring_buffer_mask: usize,
                distance_cache: &[i32; 16],
                cur_ix: usize,
                max_length: usize,
                max_backward: usize,
                dictionary_distance: usize,
                max_distance: usize,
                out: &mut SearchResult,
            ) {
                self.ha.find_longest_match(
                    data,
                    ring_buffer_mask,
                    distance_cache,
                    cur_ix,
                    max_length,
                    max_backward,
                    dictionary_distance,
                    max_distance,
                    out,
                );
                self.hb.find_longest_match(
                    data,
                    ring_buffer_mask,
                    distance_cache,
                    cur_ix,
                    max_length,
                    max_backward,
                    dictionary_distance,
                    max_distance,
                    out,
                );
            }
        }

        pub enum AnyHasher {
            H2(Box<HashQuickly<16, 0, 5, true>>),
            H3(Box<HashQuickly<16, 1, 5, false>>),
            H4(Box<HashQuickly<17, 2, 5, true>>),
            H54(Box<HashQuickly<20, 2, 7, false>>),
            H5(Box<HashLongestMatch<false>>),
            H6(Box<HashLongestMatch<true>>),
            H58(Box<HashLongestMatchSimd<false>>),
            H68(Box<HashLongestMatchSimd<true>>),
            H40(Box<HashForgetfulChain<1, 16, 4>>),
            H41(Box<HashForgetfulChain<1, 16, 10>>),
            H42(Box<HashForgetfulChain<512, 9, 16>>),
            H10(Box<H10>),
            H35(Box<HashComposite<HashQuickly<16, 1, 5, false>, HashRolling<4>>>),
            H55(Box<HashComposite<HashQuickly<20, 2, 7, false>, HashRolling<4>>>),
            H65(Box<HashComposite<HashLongestMatch<true>, HashRolling<1>>>),
        }

        macro_rules! with_hasher {
            ($h:expr, $v:ident => $body:expr) => {
                match $h {
                    AnyHasher::H2($v) => $body,
                    AnyHasher::H3($v) => $body,
                    AnyHasher::H4($v) => $body,
                    AnyHasher::H54($v) => $body,
                    AnyHasher::H5($v) => $body,
                    AnyHasher::H6($v) => $body,
                    AnyHasher::H58($v) => $body,
                    AnyHasher::H68($v) => $body,
                    AnyHasher::H40($v) => $body,
                    AnyHasher::H41($v) => $body,
                    AnyHasher::H42($v) => $body,
                    AnyHasher::H10($v) => $body,
                    AnyHasher::H35($v) => $body,
                    AnyHasher::H55($v) => $body,
                    AnyHasher::H65($v) => $body,
                }
            };
        }

        /// `ChooseHasher` (quality.h).
        fn choose_hasher(params: &Params, hparams: &mut HasherParams) {
            if params.quality > 9 {
                hparams.type_ = 10;
            } else if params.quality == 4 && params.size_hint >= (1 << 20) {
                hparams.type_ = 54;
            } else if params.quality < 5 {
                hparams.type_ = params.quality;
            } else if params.lgwin <= 16 {
                hparams.type_ = if params.quality < 7 {
                    40
                } else if params.quality < 9 {
                    41
                } else {
                    42
                };
            } else if params.size_hint >= (1 << 20) && params.lgwin >= 19 {
                hparams.type_ = if params.quality <= MAX_SIMD_QUALITY {
                    68
                } else {
                    6
                };
                hparams.block_bits = params.quality - 1;
                hparams.bucket_bits = 15;
                hparams.num_last_distances_to_check = if params.quality < 7 {
                    4
                } else if params.quality < 9 {
                    10
                } else {
                    16
                };
            } else {
                hparams.type_ = if params.quality <= MAX_SIMD_QUALITY {
                    58
                } else {
                    5
                };
                hparams.block_bits = params.quality - 1;
                hparams.bucket_bits = if params.quality < 7 { 14 } else { 15 };
                hparams.num_last_distances_to_check = if params.quality < 7 {
                    4
                } else if params.quality < 9 {
                    10
                } else {
                    16
                };
            }
            if params.lgwin > 24 {
                // Different hashers for large window brotli: H3 becomes H35, H54 H55 and H6 or
                // H68 H65 (not qualities up to 2 or from 10).
                if hparams.type_ == 3 {
                    hparams.type_ = 35;
                }
                if hparams.type_ == 54 {
                    hparams.type_ = 55;
                }
                if hparams.type_ == 6 || hparams.type_ == 68 {
                    hparams.type_ = 65;
                }
            }
        }

        fn new_hasher(params: &Params) -> AnyHasher {
            let hp = &params.hasher;
            match hp.type_ {
                2 => AnyHasher::H2(Box::new(HashQuickly::new())),
                3 => AnyHasher::H3(Box::new(HashQuickly::new())),
                4 => AnyHasher::H4(Box::new(HashQuickly::new())),
                54 => AnyHasher::H54(Box::new(HashQuickly::new())),
                5 => AnyHasher::H5(Box::new(HashLongestMatch::new(hp))),
                6 => AnyHasher::H6(Box::new(HashLongestMatch::new(hp))),
                58 => AnyHasher::H58(Box::new(HashLongestMatchSimd::new(hp))),
                68 => AnyHasher::H68(Box::new(HashLongestMatchSimd::new(hp))),
                40 => AnyHasher::H40(Box::new(HashForgetfulChain::new(params.quality))),
                41 => AnyHasher::H41(Box::new(HashForgetfulChain::new(params.quality))),
                42 => AnyHasher::H42(Box::new(HashForgetfulChain::new(params.quality))),
                10 => AnyHasher::H10(Box::new(H10::new(params))),
                35 => AnyHasher::H35(Box::new(HashComposite {
                    ha: HashQuickly::new(),
                    hb: HashRolling::new(),
                })),
                55 => AnyHasher::H55(Box::new(HashComposite {
                    ha: HashQuickly::new(),
                    hb: HashRolling::new(),
                })),
                65 => AnyHasher::H65(Box::new(HashComposite {
                    ha: HashLongestMatch::new(hp),
                    hb: HashRolling::new(),
                })),
                _ => unreachable!(),
            }
        }

        // ---- commands (command.h, prefix.h) ----

        const INS_BASE: [u32; 24] = [
            0, 1, 2, 3, 4, 5, 6, 8, 10, 14, 18, 26, 34, 50, 66, 98, 130, 194, 322, 578, 1090, 2114,
            6210, 22594,
        ];
        const INS_EXTRA: [u32; 24] = [
            0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24,
        ];
        const COPY_BASE: [u32; 24] = [
            2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 18, 22, 30, 38, 54, 70, 102, 134, 198, 326, 582, 1094,
            2118,
        ];
        const COPY_EXTRA: [u32; 24] = [
            0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 24,
        ];

        #[inline(always)]
        fn get_insert_length_code(insertlen: usize) -> u16 {
            if insertlen < 6 {
                insertlen as u16
            } else if insertlen < 130 {
                let nbits = log2_floor_non_zero(insertlen - 2) - 1;
                ((nbits << 1) as usize + ((insertlen - 2) >> nbits) + 2) as u16
            } else if insertlen < 2114 {
                (log2_floor_non_zero(insertlen - 66) + 10) as u16
            } else if insertlen < 6210 {
                21
            } else if insertlen < 22594 {
                22
            } else {
                23
            }
        }

        #[inline(always)]
        fn get_copy_length_code(copylen: usize) -> u16 {
            if copylen < 10 {
                (copylen - 2) as u16
            } else if copylen < 134 {
                let nbits = log2_floor_non_zero(copylen - 6) - 1;
                ((nbits << 1) as usize + ((copylen - 6) >> nbits) + 4) as u16
            } else if copylen < 2118 {
                (log2_floor_non_zero(copylen - 70) + 12) as u16
            } else {
                23
            }
        }

        #[inline(always)]
        fn combine_length_codes(inscode: u16, copycode: u16, use_last_distance: bool) -> u16 {
            let bits64 = (copycode & 0x7) | ((inscode & 0x7) << 3);
            if use_last_distance && inscode < 8 && copycode < 16 {
                if copycode < 8 { bits64 } else { bits64 | 64 }
            } else {
                let mut offset: u32 = 2 * ((copycode as u32 >> 3) + 3 * (inscode as u32 >> 3));
                offset = (offset << 5) + 0x40 + ((0x520D40u32 >> offset) & 0xC0);
                (offset as u16) | bits64
            }
        }

        #[inline(always)]
        fn get_length_code(insertlen: usize, copylen: usize, use_last_distance: bool) -> u16 {
            combine_length_codes(
                get_insert_length_code(insertlen),
                get_copy_length_code(copylen),
                use_last_distance,
            )
        }

        #[derive(Clone, Copy, Default)]
        pub struct Command {
            pub insert_len: u32,
            pub copy_len: u32,
            pub dist_extra: u32,
            pub cmd_prefix: u16,
            pub dist_prefix: u16,
        }

        #[inline(always)]
        fn prefix_encode_copy_distance(
            distance_code: usize,
            num_direct_codes: usize,
            postfix_bits: usize,
        ) -> (u16, u32) {
            if distance_code < NUM_DISTANCE_SHORT_CODES as usize + num_direct_codes {
                (distance_code as u16, 0)
            } else {
                let dist = (1usize << (postfix_bits + 2))
                    + (distance_code - NUM_DISTANCE_SHORT_CODES as usize - num_direct_codes);
                let bucket = log2_floor_non_zero(dist) as usize - 1;
                let postfix_mask = (1usize << postfix_bits) - 1;
                let postfix = dist & postfix_mask;
                let prefix = (dist >> bucket) & 1;
                let offset = (2 + prefix) << bucket;
                let nbits = bucket - postfix_bits;
                let code = ((nbits << 10)
                    | (NUM_DISTANCE_SHORT_CODES as usize
                        + num_direct_codes
                        + ((2 * (nbits - 1) + prefix) << postfix_bits)
                        + postfix)) as u16;
                (code, ((dist - offset) >> postfix_bits) as u32)
            }
        }

        impl Command {
            #[inline(always)]
            fn new(
                dist: &DistanceParams,
                insertlen: usize,
                copylen: usize,
                copylen_code_delta: i32,
                distance_code: usize,
            ) -> Command {
                let delta = (copylen_code_delta as i8) as u8 as u32;
                let (dist_prefix, dist_extra) = prefix_encode_copy_distance(
                    distance_code,
                    dist.num_direct_distance_codes as usize,
                    dist.distance_postfix_bits as usize,
                );
                let cmd_prefix = get_length_code(
                    insertlen,
                    (copylen as i32 + copylen_code_delta) as usize,
                    (dist_prefix & 0x3FF) == 0,
                );
                Command {
                    insert_len: insertlen as u32,
                    copy_len: (copylen as u32) | (delta << 25),
                    dist_extra,
                    cmd_prefix,
                    dist_prefix,
                }
            }

            fn new_insert(insertlen: usize) -> Command {
                Command {
                    insert_len: insertlen as u32,
                    copy_len: 4 << 25,
                    dist_extra: 0,
                    dist_prefix: NUM_DISTANCE_SHORT_CODES as u16,
                    cmd_prefix: get_length_code(insertlen, 4, false),
                }
            }

            #[inline(always)]
            fn restore_distance_code(&self, dist: &DistanceParams) -> u32 {
                if ((self.dist_prefix & 0x3FF) as u32)
                    < NUM_DISTANCE_SHORT_CODES + dist.num_direct_distance_codes
                {
                    (self.dist_prefix & 0x3FF) as u32
                } else {
                    let dcode = (self.dist_prefix & 0x3FF) as u32;
                    let nbits = (self.dist_prefix >> 10) as u32;
                    let extra = self.dist_extra;
                    let postfix_mask = (1u32 << dist.distance_postfix_bits) - 1;
                    let hcode = (dcode - dist.num_direct_distance_codes - NUM_DISTANCE_SHORT_CODES)
                        >> dist.distance_postfix_bits;
                    let lcode = (dcode - dist.num_direct_distance_codes - NUM_DISTANCE_SHORT_CODES)
                        & postfix_mask;
                    let offset = ((2 + (hcode & 1)) << nbits).wrapping_sub(4);
                    (offset.wrapping_add(extra) << dist.distance_postfix_bits)
                        + lcode
                        + dist.num_direct_distance_codes
                        + NUM_DISTANCE_SHORT_CODES
                }
            }

            #[inline(always)]
            fn distance_context(&self) -> u32 {
                let r = (self.cmd_prefix >> 6) as u32;
                let c = (self.cmd_prefix & 7) as u32;
                if (r == 0 || r == 2 || r == 4 || r == 7) && c <= 2 {
                    return c;
                }
                3
            }

            #[inline(always)]
            fn copy_len(&self) -> u32 {
                self.copy_len & 0x1FFFFFF
            }

            #[inline(always)]
            fn copy_len_code(&self) -> u32 {
                let modifier = self.copy_len >> 25;
                let delta = ((modifier | ((modifier & 0x40) << 1)) as u8) as i8 as i32;
                ((self.copy_len & 0x1FFFFFF) as i32 + delta) as u32
            }
        }

        // ---- backward references (backward_references_inc.h) ----

        fn compute_distance_code(
            distance: usize,
            max_distance: usize,
            dist_cache: &[i32; 16],
        ) -> usize {
            if distance <= max_distance {
                let distance_plus_3 = distance + 3;
                let offset0 = distance_plus_3.wrapping_sub(dist_cache[0] as isize as usize);
                let offset1 = distance_plus_3.wrapping_sub(dist_cache[1] as isize as usize);
                if distance == dist_cache[0] as isize as usize {
                    return 0;
                } else if distance == dist_cache[1] as isize as usize {
                    return 1;
                } else if offset0 < 7 {
                    return (0x9750468 >> (4 * offset0)) & 0xF;
                } else if offset1 < 7 {
                    return (0xFDB1ACE >> (4 * offset1)) & 0xF;
                } else if distance == dist_cache[2] as isize as usize {
                    return 2;
                } else if distance == dist_cache[3] as isize as usize {
                    return 3;
                }
            }
            distance + NUM_DISTANCE_SHORT_CODES as usize - 1
        }

        #[allow(clippy::too_many_arguments)]
        fn create_backward_references<H: Hasher>(
            num_bytes: usize,
            mut position: usize,
            ringbuffer: &[u8],
            ringbuffer_mask: usize,
            params: &Params,
            hasher: &mut H,
            dist_cache: &mut [i32; 16],
            last_insert_len: &mut usize,
            commands: &mut Vec<Command>,
            num_literals: &mut usize,
        ) {
            let max_backward_limit = max_backward_limit(params.lgwin);
            let position_offset = params.stream_offset;
            let mut insert_length = *last_insert_len;
            let pos_end = position + num_bytes;
            let store_end = if num_bytes >= hasher.store_lookahead() {
                position + num_bytes - hasher.store_lookahead() + 1
            } else {
                position
            };
            let random_heuristics_window_size: usize = if params.quality < 9 { 64 } else { 512 };
            let mut apply_random_heuristics = position + random_heuristics_window_size;
            let gap = 0usize;
            let min_score = SCORE_BASE + 100;
            let htl = hasher.hash_type_length();

            hasher.prepare_distance_cache(dist_cache);

            while position + htl < pos_end {
                let mut max_length = pos_end - position;
                let mut max_distance = position.min(max_backward_limit);
                let mut dictionary_start = (position + position_offset).min(max_backward_limit);
                let mut sr = SearchResult {
                    len: 0,
                    len_code_delta: 0,
                    distance: 0,
                    score: min_score,
                };
                hasher.find_longest_match(
                    ringbuffer,
                    ringbuffer_mask,
                    dist_cache,
                    position,
                    max_length,
                    max_distance,
                    dictionary_start + gap,
                    params.dist.max_distance,
                    &mut sr,
                );
                if sr.score > min_score {
                    let mut delayed_backward_references_in_row = 0;
                    max_length -= 1;
                    loop {
                        let cost_diff_lazy = 175;
                        let mut sr2 = SearchResult {
                            len: if params.quality < MIN_QUALITY_FOR_EXTENSIVE_REFERENCE_SEARCH {
                                (sr.len - 1).min(max_length)
                            } else {
                                0
                            },
                            len_code_delta: 0,
                            distance: 0,
                            score: min_score,
                        };
                        max_distance = (position + 1).min(max_backward_limit);
                        dictionary_start = (position + 1 + position_offset).min(max_backward_limit);
                        hasher.find_longest_match(
                            ringbuffer,
                            ringbuffer_mask,
                            dist_cache,
                            position + 1,
                            max_length,
                            max_distance,
                            dictionary_start + gap,
                            params.dist.max_distance,
                            &mut sr2,
                        );
                        if sr2.score >= sr.score + cost_diff_lazy {
                            position += 1;
                            insert_length += 1;
                            sr = sr2;
                            delayed_backward_references_in_row += 1;
                            if delayed_backward_references_in_row < 4 && position + htl < pos_end {
                                max_length -= 1;
                                continue;
                            }
                        }
                        break;
                    }
                    apply_random_heuristics = position + 2 * sr.len + random_heuristics_window_size;
                    dictionary_start = (position + position_offset).min(max_backward_limit);
                    {
                        let distance_code =
                            compute_distance_code(sr.distance, dictionary_start + gap, dist_cache);
                        if sr.distance <= dictionary_start + gap && distance_code > 0 {
                            dist_cache[3] = dist_cache[2];
                            dist_cache[2] = dist_cache[1];
                            dist_cache[1] = dist_cache[0];
                            dist_cache[0] = sr.distance as i32;
                            hasher.prepare_distance_cache(dist_cache);
                        }
                        commands.push(Command::new(
                            &params.dist,
                            insert_length,
                            sr.len,
                            sr.len_code_delta,
                            distance_code,
                        ));
                    }
                    *num_literals += insert_length;
                    insert_length = 0;
                    {
                        let mut range_start = position + 2;
                        let range_end = (position + sr.len).min(store_end);
                        if sr.distance < (sr.len >> 2) {
                            range_start =
                                range_end.min(range_start.max(position + sr.len - (sr.distance << 2)));
                        }
                        hasher.store_range(ringbuffer, ringbuffer_mask, range_start, range_end);
                    }
                    position += sr.len;
                } else {
                    insert_length += 1;
                    position += 1;
                    if position > apply_random_heuristics {
                        if position > apply_random_heuristics + 4 * random_heuristics_window_size {
                            let margin = (hasher.store_lookahead() - 1).max(4);
                            let pos_jump = (position + 16).min(pos_end - margin);
                            while position < pos_jump {
                                hasher.store(ringbuffer, ringbuffer_mask, position);
                                insert_length += 4;
                                position += 4;
                            }
                        } else {
                            let margin = (hasher.store_lookahead() - 1).max(2);
                            let pos_jump = (position + 8).min(pos_end - margin);
                            while position < pos_jump {
                                hasher.store(ringbuffer, ringbuffer_mask, position);
                                insert_length += 2;
                                position += 2;
                            }
                        }
                    }
                }
            }
            insert_length += pos_end - position;
            *last_insert_len = insert_length;
        }

        // ---- histograms (histogram_inc.h) ----

        const NUM_HISTOGRAM_DISTANCE_SYMBOLS: usize = 544;
        const MAX_STATIC_CONTEXTS: usize = 13;

        #[derive(Clone)]
        pub struct Histogram<const N: usize> {
            pub data: [u32; N],
            pub total_count: usize,
            pub bit_cost: f64,
        }

        impl<const N: usize> Histogram<N> {
            fn new() -> Self {
                Histogram {
                    data: [0u32; N],
                    total_count: 0,
                    bit_cost: f64::INFINITY,
                }
            }
            #[inline(always)]
            fn clear(&mut self) {
                self.data = [0u32; N];
                self.total_count = 0;
                self.bit_cost = f64::INFINITY;
            }
            #[inline(always)]
            fn add(&mut self, val: usize) {
                self.data[val] += 1;
                self.total_count += 1;
            }
            #[inline(always)]
            fn add_histogram(&mut self, v: &Self) {
                self.total_count += v.total_count;
                for i in 0..N {
                    self.data[i] = self.data[i].wrapping_add(v.data[i]);
                }
            }
        }

        pub type HistogramLiteral = Histogram<256>;
        pub type HistogramCommand = Histogram<704>;
        pub type HistogramDistance = Histogram<NUM_HISTOGRAM_DISTANCE_SYMBOLS>;

        #[derive(Default, Clone)]
        pub struct BlockSplit {
            pub num_types: usize,
            pub num_blocks: usize,
            pub types: Vec<u8>,
            pub lengths: Vec<u32>,
        }

        #[derive(Default)]
        pub struct MetaBlockSplit {
            pub literal_split: BlockSplit,
            pub command_split: BlockSplit,
            pub distance_split: BlockSplit,
            pub literal_context_map: Vec<u32>,
            pub distance_context_map: Vec<u32>,
            pub literal_histograms: Vec<HistogramLiteral>,
            pub command_histograms: Vec<HistogramCommand>,
            pub distance_histograms: Vec<HistogramDistance>,
        }

        // ---- greedy meta-block splitting (metablock.c, metablock_inc.h) ----

        struct BlockSplitter<const N: usize> {
            alphabet_size: usize,
            min_block_size: usize,
            split_threshold: f64,
            num_blocks: usize,
            histograms: Vec<Histogram<N>>,
            histograms_size: usize,
            target_block_size: usize,
            block_size: usize,
            curr_histogram_ix: usize,
            last_histogram_ix: [usize; 2],
            last_entropy: [f64; 2],
            merge_last_count: usize,
        }

        impl<const N: usize> BlockSplitter<N> {
            fn new(
                alphabet_size: usize,
                min_block_size: usize,
                split_threshold: f64,
                num_symbols: usize,
                split: &mut BlockSplit,
            ) -> Self {
                let max_num_blocks = num_symbols / min_block_size + 1;
                let max_num_types = max_num_blocks.min(MAX_NUMBER_OF_BLOCK_TYPES + 1);
                if split.types.len() < max_num_blocks {
                    split.types.resize(max_num_blocks, 0);
                }
                if split.lengths.len() < max_num_blocks {
                    split.lengths.resize(max_num_blocks, 0);
                }
                split.num_blocks = max_num_blocks;
                let mut histograms = Vec::with_capacity(max_num_types);
                for _ in 0..max_num_types {
                    histograms.push(Histogram::new());
                }
                BlockSplitter {
                    alphabet_size,
                    min_block_size,
                    split_threshold,
                    num_blocks: 0,
                    histograms,
                    histograms_size: max_num_types,
                    target_block_size: min_block_size,
                    block_size: 0,
                    curr_histogram_ix: 0,
                    last_histogram_ix: [0, 0],
                    last_entropy: [0.0, 0.0],
                    merge_last_count: 0,
                }
            }

            fn finish_block(&mut self, split: &mut BlockSplit, is_final: bool) {
                self.block_size = self.block_size.max(self.min_block_size);
                if self.num_blocks == 0 {
                    split.lengths[0] = self.block_size as u32;
                    split.types[0] = 0;
                    self.last_entropy[0] = bits_entropy(&self.histograms[0].data[..self.alphabet_size]);
                    self.last_entropy[1] = self.last_entropy[0];
                    self.num_blocks += 1;
                    split.num_types += 1;
                    self.curr_histogram_ix += 1;
                    if self.curr_histogram_ix < self.histograms_size {
                        self.histograms[self.curr_histogram_ix].clear();
                    }
                    self.block_size = 0;
                } else if self.block_size > 0 {
                    let entropy = bits_entropy(
                        &self.histograms[self.curr_histogram_ix].data[..self.alphabet_size],
                    );
                    let mut combined_histo: [Histogram<N>; 2] = [
                        self.histograms[self.curr_histogram_ix].clone(),
                        self.histograms[self.curr_histogram_ix].clone(),
                    ];
                    let mut combined_entropy = [0.0f64; 2];
                    let mut diff = [0.0f64; 2];
                    for j in 0..2 {
                        let last_histogram_ix = self.last_histogram_ix[j];
                        combined_histo[j].add_histogram(&self.histograms[last_histogram_ix]);
                        combined_entropy[j] =
                            bits_entropy(&combined_histo[j].data[..self.alphabet_size]);
                        diff[j] = combined_entropy[j] - entropy - self.last_entropy[j];
                    }
                    if split.num_types < MAX_NUMBER_OF_BLOCK_TYPES
                        && diff[0] > self.split_threshold
                        && diff[1] > self.split_threshold
                    {
                        split.lengths[self.num_blocks] = self.block_size as u32;
                        split.types[self.num_blocks] = split.num_types as u8;
                        self.last_histogram_ix[1] = self.last_histogram_ix[0];
                        self.last_histogram_ix[0] = split.num_types as u8 as usize;
                        self.last_entropy[1] = self.last_entropy[0];
                        self.last_entropy[0] = entropy;
                        self.num_blocks += 1;
                        split.num_types += 1;
                        self.curr_histogram_ix += 1;
                        if self.curr_histogram_ix < self.histograms_size {
                            self.histograms[self.curr_histogram_ix].clear();
                        }
                        self.block_size = 0;
                        self.merge_last_count = 0;
                        self.target_block_size = self.min_block_size;
                    } else if diff[1] < diff[0] - 20.0 {
                        split.lengths[self.num_blocks] = self.block_size as u32;
                        split.types[self.num_blocks] = split.types[self.num_blocks - 2];
                        self.last_histogram_ix.swap(0, 1);
                        let [_, c1] = combined_histo;
                        self.histograms[self.last_histogram_ix[0]] = c1;
                        self.last_entropy[1] = self.last_entropy[0];
                        self.last_entropy[0] = combined_entropy[1];
                        self.num_blocks += 1;
                        self.block_size = 0;
                        self.histograms[self.curr_histogram_ix].clear();
                        self.merge_last_count = 0;
                        self.target_block_size = self.min_block_size;
                    } else {
                        split.lengths[self.num_blocks - 1] += self.block_size as u32;
                        let [c0, _] = combined_histo;
                        self.histograms[self.last_histogram_ix[0]] = c0;
                        self.last_entropy[0] = combined_entropy[0];
                        if split.num_types == 1 {
                            self.last_entropy[1] = self.last_entropy[0];
                        }
                        self.block_size = 0;
                        self.histograms[self.curr_histogram_ix].clear();
                        self.merge_last_count += 1;
                        if self.merge_last_count > 1 {
                            self.target_block_size += self.min_block_size;
                        }
                    }
                }
                if is_final {
                    self.histograms_size = split.num_types;
                    split.num_blocks = self.num_blocks;
                }
            }

            #[inline(always)]
            fn add_symbol(&mut self, split: &mut BlockSplit, symbol: usize) {
                self.histograms[self.curr_histogram_ix].add(symbol);
                self.block_size += 1;
                if self.block_size == self.target_block_size {
                    self.finish_block(split, false);
                }
            }

            fn into_histograms(mut self) -> Vec<Histogram<N>> {
                self.histograms.truncate(self.histograms_size);
                self.histograms
            }
        }

        struct ContextBlockSplitter {
            alphabet_size: usize,
            num_contexts: usize,
            max_block_types: usize,
            min_block_size: usize,
            split_threshold: f64,
            num_blocks: usize,
            histograms: Vec<HistogramLiteral>,
            histograms_size: usize,
            target_block_size: usize,
            block_size: usize,
            curr_histogram_ix: usize,
            last_histogram_ix: [usize; 2],
            last_entropy: [f64; 2 * MAX_STATIC_CONTEXTS],
            merge_last_count: usize,
        }

        impl ContextBlockSplitter {
            fn new(
                alphabet_size: usize,
                num_contexts: usize,
                min_block_size: usize,
                split_threshold: f64,
                num_symbols: usize,
                split: &mut BlockSplit,
            ) -> Self {
                let max_num_blocks = num_symbols / min_block_size + 1;
                let max_block_types = MAX_NUMBER_OF_BLOCK_TYPES / num_contexts;
                let max_num_types = max_num_blocks.min(max_block_types + 1);
                if split.types.len() < max_num_blocks {
                    split.types.resize(max_num_blocks, 0);
                }
                if split.lengths.len() < max_num_blocks {
                    split.lengths.resize(max_num_blocks, 0);
                }
                split.num_blocks = max_num_blocks;
                let histograms_size = max_num_types * num_contexts;
                let mut histograms = Vec::with_capacity(histograms_size);
                for _ in 0..histograms_size {
                    histograms.push(Histogram::new());
                }
                ContextBlockSplitter {
                    alphabet_size,
                    num_contexts,
                    max_block_types,
                    min_block_size,
                    split_threshold,
                    num_blocks: 0,
                    histograms,
                    histograms_size,
                    target_block_size: min_block_size,
                    block_size: 0,
                    curr_histogram_ix: 0,
                    last_histogram_ix: [0, 0],
                    last_entropy: [0.0; 2 * MAX_STATIC_CONTEXTS],
                    merge_last_count: 0,
                }
            }

            fn finish_block(&mut self, split: &mut BlockSplit, is_final: bool) {
                let num_contexts = self.num_contexts;
                if self.block_size < self.min_block_size {
                    self.block_size = self.min_block_size;
                }
                if self.num_blocks == 0 {
                    split.lengths[0] = self.block_size as u32;
                    split.types[0] = 0;
                    for i in 0..num_contexts {
                        self.last_entropy[i] =
                            bits_entropy(&self.histograms[i].data[..self.alphabet_size]);
                        self.last_entropy[num_contexts + i] = self.last_entropy[i];
                    }
                    self.num_blocks += 1;
                    split.num_types += 1;
                    self.curr_histogram_ix += num_contexts;
                    if self.curr_histogram_ix < self.histograms_size {
                        for k in 0..num_contexts {
                            self.histograms[self.curr_histogram_ix + k].clear();
                        }
                    }
                    self.block_size = 0;
                } else if self.block_size > 0 {
                    let mut entropy = [0.0f64; MAX_STATIC_CONTEXTS];
                    let mut combined_histo: Vec<HistogramLiteral> =
                        Vec::with_capacity(2 * num_contexts);
                    let mut combined_entropy = [0.0f64; 2 * MAX_STATIC_CONTEXTS];
                    let mut diff = [0.0f64; 2];
                    for _ in 0..2 * num_contexts {
                        combined_histo.push(Histogram::new());
                    }
                    for i in 0..num_contexts {
                        let curr_histo_ix = self.curr_histogram_ix + i;
                        entropy[i] =
                            bits_entropy(&self.histograms[curr_histo_ix].data[..self.alphabet_size]);
                        for j in 0..2 {
                            let jx = j * num_contexts + i;
                            let last_histogram_ix = self.last_histogram_ix[j] + i;
                            combined_histo[jx] = self.histograms[curr_histo_ix].clone();
                            combined_histo[jx].add_histogram(&self.histograms[last_histogram_ix]);
                            combined_entropy[jx] =
                                bits_entropy(&combined_histo[jx].data[..self.alphabet_size]);
                            diff[j] += combined_entropy[jx] - entropy[i] - self.last_entropy[jx];
                        }
                    }
                    if split.num_types < self.max_block_types
                        && diff[0] > self.split_threshold
                        && diff[1] > self.split_threshold
                    {
                        split.lengths[self.num_blocks] = self.block_size as u32;
                        split.types[self.num_blocks] = split.num_types as u8;
                        self.last_histogram_ix[1] = self.last_histogram_ix[0];
                        self.last_histogram_ix[0] = split.num_types * num_contexts;
                        for i in 0..num_contexts {
                            self.last_entropy[num_contexts + i] = self.last_entropy[i];
                            self.last_entropy[i] = entropy[i];
                        }
                        self.num_blocks += 1;
                        split.num_types += 1;
                        self.curr_histogram_ix += num_contexts;
                        if self.curr_histogram_ix < self.histograms_size {
                            for k in 0..num_contexts {
                                self.histograms[self.curr_histogram_ix + k].clear();
                            }
                        }
                        self.block_size = 0;
                        self.merge_last_count = 0;
                        self.target_block_size = self.min_block_size;
                    } else if diff[1] < diff[0] - 20.0 {
                        split.lengths[self.num_blocks] = self.block_size as u32;
                        split.types[self.num_blocks] = split.types[self.num_blocks - 2];
                        self.last_histogram_ix.swap(0, 1);
                        for i in 0..num_contexts {
                            self.histograms[self.last_histogram_ix[0] + i] =
                                combined_histo[num_contexts + i].clone();
                            self.last_entropy[num_contexts + i] = self.last_entropy[i];
                            self.last_entropy[i] = combined_entropy[num_contexts + i];
                            self.histograms[self.curr_histogram_ix + i].clear();
                        }
                        self.num_blocks += 1;
                        self.block_size = 0;
                        self.merge_last_count = 0;
                        self.target_block_size = self.min_block_size;
                    } else {
                        split.lengths[self.num_blocks - 1] += self.block_size as u32;
                        for i in 0..num_contexts {
                            self.histograms[self.last_histogram_ix[0] + i] = combined_histo[i].clone();
                            self.last_entropy[i] = combined_entropy[i];
                            if split.num_types == 1 {
                                self.last_entropy[num_contexts + i] = self.last_entropy[i];
                            }
                            self.histograms[self.curr_histogram_ix + i].clear();
                        }
                        self.block_size = 0;
                        self.merge_last_count += 1;
                        if self.merge_last_count > 1 {
                            self.target_block_size += self.min_block_size;
                        }
                    }
                }
                if is_final {
                    self.histograms_size = split.num_types * num_contexts;
                    split.num_blocks = self.num_blocks;
                }
            }

            #[inline(always)]
            fn add_symbol(&mut self, split: &mut BlockSplit, symbol: usize, context: usize) {
                self.histograms[self.curr_histogram_ix + context].add(symbol);
                self.block_size += 1;
                if self.block_size == self.target_block_size {
                    self.finish_block(split, false);
                }
            }
        }

        const STATIC_CONTEXT_MAP_CONTINUATION: [u32; 64] = {
            let mut t = [0u32; 64];
            t[0] = 1;
            t[1] = 1;
            t[2] = 2;
            t[3] = 2;
            t
        };
        const STATIC_CONTEXT_MAP_SIMPLE_UTF8: [u32; 64] = {
            let mut t = [0u32; 64];
            t[2] = 1;
            t[3] = 1;
            t
        };
        const STATIC_CONTEXT_MAP_COMPLEX_UTF8: [u32; 64] = [
            11, 11, 12, 12, 0, 0, 0, 0, 1, 1, 9, 9, 2, 2, 2, 2, 1, 1, 1, 1, 8, 3, 3, 3, 1, 1, 1, 1, 2,
            2, 2, 2, 8, 4, 4, 4, 8, 7, 4, 4, 8, 0, 0, 0, 3, 3, 3, 3, 5, 5, 10, 5, 5, 5, 10, 5, 6, 6, 6,
            6, 6, 6, 6, 6,
        ];

        #[allow(clippy::too_many_arguments)]
        fn build_meta_block_greedy(
            ringbuffer: &[u8],
            mut pos: usize,
            mask: usize,
            mut prev_byte: u8,
            mut prev_byte2: u8,
            literal_context_mode: usize,
            num_contexts: usize,
            static_context_map: &[u32; 64],
            commands: &[Command],
            mb: &mut MetaBlockSplit,
        ) {
            let mut num_literals = 0usize;
            for c in commands {
                num_literals += c.insert_len as usize;
            }
            let mut lit_plain: Option<BlockSplitter<256>> = None;
            let mut lit_ctx: Option<ContextBlockSplitter> = None;
            if num_contexts == 1 {
                lit_plain = Some(BlockSplitter::new(
                    256,
                    512,
                    400.0,
                    num_literals,
                    &mut mb.literal_split,
                ));
            } else {
                lit_ctx = Some(ContextBlockSplitter::new(
                    256,
                    num_contexts,
                    512,
                    400.0,
                    num_literals,
                    &mut mb.literal_split,
                ));
            }
            let mut cmd_blocks: BlockSplitter<704> = BlockSplitter::new(
                NUM_COMMAND_SYMBOLS,
                1024,
                500.0,
                commands.len(),
                &mut mb.command_split,
            );
            let mut dist_blocks: BlockSplitter<NUM_HISTOGRAM_DISTANCE_SYMBOLS> =
                BlockSplitter::new(64, 512, 100.0, commands.len(), &mut mb.distance_split);

            for cmd in commands {
                cmd_blocks.add_symbol(&mut mb.command_split, cmd.cmd_prefix as usize);
                for _ in 0..cmd.insert_len {
                    let literal = ringbuffer[pos & mask];
                    if let Some(ref mut b) = lit_plain {
                        b.add_symbol(&mut mb.literal_split, literal as usize);
                    } else {
                        let context = context_of(prev_byte, prev_byte2, literal_context_mode);
                        lit_ctx.as_mut().unwrap().add_symbol(
                            &mut mb.literal_split,
                            literal as usize,
                            static_context_map[context] as usize,
                        );
                    }
                    prev_byte2 = prev_byte;
                    prev_byte = literal;
                    pos += 1;
                }
                pos += cmd.copy_len() as usize;
                if cmd.copy_len() != 0 {
                    prev_byte2 = ringbuffer[(pos - 2) & mask];
                    prev_byte = ringbuffer[(pos - 1) & mask];
                    if cmd.cmd_prefix >= 128 {
                        dist_blocks
                            .add_symbol(&mut mb.distance_split, (cmd.dist_prefix & 0x3FF) as usize);
                    }
                }
            }

            if let Some(mut b) = lit_plain {
                b.finish_block(&mut mb.literal_split, true);
                mb.literal_histograms = b.into_histograms();
            } else {
                let mut b = lit_ctx.unwrap();
                b.finish_block(&mut mb.literal_split, true);
                b.histograms.truncate(b.histograms_size);
                mb.literal_histograms = b.histograms;
            }
            cmd_blocks.finish_block(&mut mb.command_split, true);
            mb.command_histograms = cmd_blocks.into_histograms();
            dist_blocks.finish_block(&mut mb.distance_split, true);
            mb.distance_histograms = dist_blocks.into_histograms();

            if num_contexts > 1 {
                let size = mb.literal_split.num_types << LITERAL_CONTEXT_BITS;
                mb.literal_context_map = vec![0u32; size];
                for i in 0..mb.literal_split.num_types {
                    let offset = (i * num_contexts) as u32;
                    for j in 0..(1usize << LITERAL_CONTEXT_BITS) {
                        mb.literal_context_map[(i << LITERAL_CONTEXT_BITS) + j] =
                            offset + static_context_map[j];
                    }
                }
            }
        }

        /// `BrotliOptimizeHistograms`.
        fn optimize_histograms(num_distance_codes: usize, mb: &mut MetaBlockSplit) {
            let mut good_for_rle = [0u8; NUM_COMMAND_SYMBOLS];
            for h in mb.literal_histograms.iter_mut() {
                optimize_huffman_counts_for_rle(256, &mut h.data, &mut good_for_rle);
            }
            for h in mb.command_histograms.iter_mut() {
                optimize_huffman_counts_for_rle(NUM_COMMAND_SYMBOLS, &mut h.data, &mut good_for_rle);
            }
            for h in mb.distance_histograms.iter_mut() {
                optimize_huffman_counts_for_rle(num_distance_codes, &mut h.data, &mut good_for_rle);
            }
        }

        // ---- bit stream (brotli_bit_stream.c) ----

        const MAX_HUFFMAN_TREE_SIZE: usize = 2 * NUM_COMMAND_SYMBOLS + 1;
        const MAX_SIMPLE_DISTANCE_ALPHABET_SIZE: usize = 140;

        #[inline(always)]
        fn block_length_prefix_code(len: u32) -> u32 {
            let mut code: u32 = if len >= 177 {
                if len >= 753 { 20 } else { 14 }
            } else if len >= 41 {
                7
            } else {
                0
            };
            while code < (NUM_BLOCK_LEN_SYMBOLS - 1) as u32
                && len >= PREFIX_CODE_RANGES[code as usize + 1].0
            {
                code += 1;
            }
            code
        }

        #[derive(Clone, Copy)]
        struct BlockTypeCodeCalculator {
            last_type: usize,
            second_last_type: usize,
        }

        impl BlockTypeCodeCalculator {
            fn new() -> Self {
                BlockTypeCodeCalculator {
                    last_type: 1,
                    second_last_type: 0,
                }
            }
            #[inline(always)]
            fn next(&mut self, type_: u8) -> usize {
                let type_ = type_ as usize;
                let type_code = if type_ == self.last_type + 1 {
                    1
                } else if type_ == self.second_last_type {
                    0
                } else {
                    type_ + 2
                };
                self.second_last_type = self.last_type;
                self.last_type = type_;
                type_code
            }
        }

        fn encode_mlen(length: usize) -> (u64, usize, u64) {
            let lg = if length == 1 {
                1
            } else {
                log2_floor_non_zero(length - 1) as usize + 1
            };
            let mnibbles = (if lg < 16 { 16 } else { lg + 3 }) / 4;
            ((length - 1) as u64, mnibbles * 4, (mnibbles - 4) as u64)
        }

        #[inline(always)]
        fn store_command_extra(cmd: &Command, storage_ix: &mut usize, storage: &mut [u8]) {
            let copylen_code = cmd.copy_len_code();
            let inscode = get_insert_length_code(cmd.insert_len as usize);
            let copycode = get_copy_length_code(copylen_code as usize);
            let insnumextra = INS_EXTRA[inscode as usize];
            let insextraval = (cmd.insert_len - INS_BASE[inscode as usize]) as u64;
            let copyextraval = (copylen_code - COPY_BASE[copycode as usize]) as u64;
            let bits = (copyextraval << insnumextra) | insextraval;
            write_bits(
                (insnumextra + COPY_EXTRA[copycode as usize]) as usize,
                bits,
                storage_ix,
                storage,
            );
        }

        struct BlockSplitCode {
            type_code_calculator: BlockTypeCodeCalculator,
            type_depths: [u8; MAX_BLOCK_TYPE_SYMBOLS],
            type_bits: [u16; MAX_BLOCK_TYPE_SYMBOLS],
            length_depths: [u8; NUM_BLOCK_LEN_SYMBOLS],
            length_bits: [u16; NUM_BLOCK_LEN_SYMBOLS],
        }

        fn store_var_len_uint8(n: usize, storage_ix: &mut usize, storage: &mut [u8]) {
            if n == 0 {
                write_bits(1, 0, storage_ix, storage);
            } else {
                let nbits = log2_floor_non_zero(n) as usize;
                write_bits(1, 1, storage_ix, storage);
                write_bits(3, nbits as u64, storage_ix, storage);
                write_bits(nbits, (n - (1usize << nbits)) as u64, storage_ix, storage);
            }
        }

        fn store_compressed_meta_block_header(
            is_final_block: bool,
            length: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            write_bits(1, is_final_block as u64, storage_ix, storage);
            if is_final_block {
                write_bits(1, 0, storage_ix, storage);
            }
            let (lenbits, nlenbits, nibblesbits) = encode_mlen(length);
            write_bits(2, nibblesbits, storage_ix, storage);
            write_bits(nlenbits, lenbits, storage_ix, storage);
            if !is_final_block {
                write_bits(1, 0, storage_ix, storage);
            }
        }

        fn store_uncompressed_meta_block_header(
            length: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            write_bits(1, 0, storage_ix, storage);
            let (lenbits, nlenbits, nibblesbits) = encode_mlen(length);
            write_bits(2, nibblesbits, storage_ix, storage);
            write_bits(nlenbits, lenbits, storage_ix, storage);
            write_bits(1, 1, storage_ix, storage);
        }

        fn move_to_front_transform(v_in: &[u32], v_out: &mut [u32]) {
            if v_in.is_empty() {
                return;
            }
            let mut max_value = v_in[0];
            for &v in &v_in[1..] {
                if v > max_value {
                    max_value = v;
                }
            }
            let mut mtf = [0u8; 256];
            for i in 0..=max_value as usize {
                mtf[i] = i as u8;
            }
            let mtf_size = max_value as usize + 1;
            for (i, &v) in v_in.iter().enumerate() {
                let value = v as u8;
                let mut index = 0;
                while index < mtf_size && mtf[index] != value {
                    index += 1;
                }
                v_out[i] = index as u32;
                let value = mtf[index];
                let mut k = index;
                while k != 0 {
                    mtf[k] = mtf[k - 1];
                    k -= 1;
                }
                mtf[0] = value;
            }
        }

        fn run_length_code_zeros(
            in_size: usize,
            v: &mut [u32],
            out_size: &mut usize,
            max_run_length_prefix: &mut u32,
        ) {
            let mut max_reps = 0u32;
            let mut i = 0;
            while i < in_size {
                let mut reps = 0u32;
                while i < in_size && v[i] != 0 {
                    i += 1;
                }
                while i < in_size && v[i] == 0 {
                    reps += 1;
                    i += 1;
                }
                max_reps = max_reps.max(reps);
            }
            let mut max_prefix = if max_reps > 0 {
                log2_floor_non_zero(max_reps as usize)
            } else {
                0
            };
            max_prefix = max_prefix.min(*max_run_length_prefix);
            *max_run_length_prefix = max_prefix;
            *out_size = 0;
            i = 0;
            while i < in_size {
                if v[i] != 0 {
                    v[*out_size] = v[i] + *max_run_length_prefix;
                    i += 1;
                    *out_size += 1;
                } else {
                    let mut reps = 1u32;
                    let mut k = i + 1;
                    while k < in_size && v[k] == 0 {
                        reps += 1;
                        k += 1;
                    }
                    i += reps as usize;
                    while reps != 0 {
                        if reps < (2u32 << max_prefix) {
                            let run_length_prefix = log2_floor_non_zero(reps as usize);
                            let extra_bits = reps - (1u32 << run_length_prefix);
                            v[*out_size] = run_length_prefix + (extra_bits << 9);
                            *out_size += 1;
                            break;
                        } else {
                            let extra_bits = (1u32 << max_prefix) - 1;
                            v[*out_size] = max_prefix + (extra_bits << 9);
                            reps -= (2u32 << max_prefix) - 1;
                            *out_size += 1;
                        }
                    }
                }
            }
        }

        struct ContextMapArena {
            histogram: [u32; MAX_CONTEXT_MAP_SYMBOLS],
            depths: [u8; MAX_CONTEXT_MAP_SYMBOLS],
            bits: [u16; MAX_CONTEXT_MAP_SYMBOLS],
        }

        fn encode_context_map(
            arena: &mut ContextMapArena,
            context_map: &[u32],
            num_clusters: usize,
            tree: &mut [HuffmanTree],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut max_run_length_prefix = 6u32;
            let mut num_rle_symbols = 0usize;
            const SYMBOL_MASK: u32 = (1 << 9) - 1;
            store_var_len_uint8(num_clusters - 1, storage_ix, storage);
            if num_clusters == 1 {
                return;
            }
            let mut rle_symbols = vec![0u32; context_map.len()];
            move_to_front_transform(context_map, &mut rle_symbols);
            run_length_code_zeros(
                context_map.len(),
                &mut rle_symbols,
                &mut num_rle_symbols,
                &mut max_run_length_prefix,
            );
            arena.histogram = [0u32; MAX_CONTEXT_MAP_SYMBOLS];
            for i in 0..num_rle_symbols {
                arena.histogram[(rle_symbols[i] & SYMBOL_MASK) as usize] += 1;
            }
            {
                let use_rle = max_run_length_prefix > 0;
                write_bits(1, use_rle as u64, storage_ix, storage);
                if use_rle {
                    write_bits(4, (max_run_length_prefix - 1) as u64, storage_ix, storage);
                }
            }
            let n = num_clusters + max_run_length_prefix as usize;
            build_and_store_huffman_tree(
                &arena.histogram,
                n,
                n,
                tree,
                &mut arena.depths,
                &mut arena.bits,
                storage_ix,
                storage,
            );
            for i in 0..num_rle_symbols {
                let rle_symbol = rle_symbols[i] & SYMBOL_MASK;
                let extra_bits_val = rle_symbols[i] >> 9;
                write_bits(
                    arena.depths[rle_symbol as usize] as usize,
                    arena.bits[rle_symbol as usize] as u64,
                    storage_ix,
                    storage,
                );
                if rle_symbol > 0 && rle_symbol <= max_run_length_prefix {
                    write_bits(
                        rle_symbol as usize,
                        extra_bits_val as u64,
                        storage_ix,
                        storage,
                    );
                }
            }
            write_bits(1, 1, storage_ix, storage);
        }

        #[inline(always)]
        fn store_block_switch(
            code: &mut BlockSplitCode,
            block_len: u32,
            block_type: u8,
            is_first_block: bool,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let typecode = code.type_code_calculator.next(block_type);
            if !is_first_block {
                write_bits(
                    code.type_depths[typecode] as usize,
                    code.type_bits[typecode] as u64,
                    storage_ix,
                    storage,
                );
            }
            let lencode = block_length_prefix_code(block_len) as usize;
            let (offset, nbits) = PREFIX_CODE_RANGES[lencode];
            write_bits(
                code.length_depths[lencode] as usize,
                code.length_bits[lencode] as u64,
                storage_ix,
                storage,
            );
            write_bits(
                nbits as usize,
                (block_len - offset) as u64,
                storage_ix,
                storage,
            );
        }

        fn build_and_store_block_split_code(
            types: &[u8],
            lengths: &[u32],
            num_blocks: usize,
            num_types: usize,
            tree: &mut [HuffmanTree],
            code: &mut BlockSplitCode,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut type_histo = [0u32; MAX_BLOCK_TYPE_SYMBOLS];
            let mut length_histo = [0u32; NUM_BLOCK_LEN_SYMBOLS];
            let mut type_code_calculator = BlockTypeCodeCalculator::new();
            for i in 0..num_blocks {
                let type_code = type_code_calculator.next(types[i]);
                if i != 0 {
                    type_histo[type_code] += 1;
                }
                length_histo[block_length_prefix_code(lengths[i]) as usize] += 1;
            }
            store_var_len_uint8(num_types - 1, storage_ix, storage);
            if num_types > 1 {
                build_and_store_huffman_tree(
                    &type_histo,
                    num_types + 2,
                    num_types + 2,
                    tree,
                    &mut code.type_depths,
                    &mut code.type_bits,
                    storage_ix,
                    storage,
                );
                build_and_store_huffman_tree(
                    &length_histo,
                    NUM_BLOCK_LEN_SYMBOLS,
                    NUM_BLOCK_LEN_SYMBOLS,
                    tree,
                    &mut code.length_depths,
                    &mut code.length_bits,
                    storage_ix,
                    storage,
                );
                store_block_switch(code, lengths[0], types[0], true, storage_ix, storage);
            }
        }

        fn store_trivial_context_map(
            arena: &mut ContextMapArena,
            num_types: usize,
            context_bits: usize,
            tree: &mut [HuffmanTree],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            store_var_len_uint8(num_types - 1, storage_ix, storage);
            if num_types > 1 {
                let repeat_code = context_bits - 1;
                let repeat_bits = (1usize << repeat_code) - 1;
                let alphabet_size = num_types + repeat_code;
                for v in arena.histogram[..alphabet_size].iter_mut() {
                    *v = 0;
                }
                write_bits(1, 1, storage_ix, storage);
                write_bits(4, (repeat_code - 1) as u64, storage_ix, storage);
                arena.histogram[repeat_code] = num_types as u32;
                arena.histogram[0] = 1;
                for i in context_bits..alphabet_size {
                    arena.histogram[i] = 1;
                }
                build_and_store_huffman_tree(
                    &arena.histogram,
                    alphabet_size,
                    alphabet_size,
                    tree,
                    &mut arena.depths,
                    &mut arena.bits,
                    storage_ix,
                    storage,
                );
                for i in 0..num_types {
                    let code = if i == 0 { 0 } else { i + context_bits - 1 };
                    write_bits(
                        arena.depths[code] as usize,
                        arena.bits[code] as u64,
                        storage_ix,
                        storage,
                    );
                    write_bits(
                        arena.depths[repeat_code] as usize,
                        arena.bits[repeat_code] as u64,
                        storage_ix,
                        storage,
                    );
                    write_bits(repeat_code, repeat_bits as u64, storage_ix, storage);
                }
                write_bits(1, 1, storage_ix, storage);
            }
        }

        struct BlockEncoder<'a> {
            histogram_length: usize,
            num_block_types: usize,
            block_types: &'a [u8],
            block_lengths: &'a [u32],
            num_blocks: usize,
            block_split_code: BlockSplitCode,
            block_ix: usize,
            block_len: usize,
            entropy_ix: usize,
            depths: Vec<u8>,
            bits: Vec<u16>,
        }

        impl<'a> BlockEncoder<'a> {
            fn new(
                histogram_length: usize,
                num_block_types: usize,
                block_types: &'a [u8],
                block_lengths: &'a [u32],
                num_blocks: usize,
            ) -> Self {
                BlockEncoder {
                    histogram_length,
                    num_block_types,
                    block_types,
                    block_lengths,
                    num_blocks,
                    block_split_code: BlockSplitCode {
                        type_code_calculator: BlockTypeCodeCalculator::new(),
                        type_depths: [0; MAX_BLOCK_TYPE_SYMBOLS],
                        type_bits: [0; MAX_BLOCK_TYPE_SYMBOLS],
                        length_depths: [0; NUM_BLOCK_LEN_SYMBOLS],
                        length_bits: [0; NUM_BLOCK_LEN_SYMBOLS],
                    },
                    block_ix: 0,
                    block_len: if num_blocks == 0 {
                        0
                    } else {
                        block_lengths[0] as usize
                    },
                    entropy_ix: 0,
                    depths: Vec::new(),
                    bits: Vec::new(),
                }
            }

            fn build_and_store_block_switch_entropy_codes(
                &mut self,
                tree: &mut [HuffmanTree],
                storage_ix: &mut usize,
                storage: &mut [u8],
            ) {
                build_and_store_block_split_code(
                    self.block_types,
                    self.block_lengths,
                    self.num_blocks,
                    self.num_block_types,
                    tree,
                    &mut self.block_split_code,
                    storage_ix,
                    storage,
                );
            }

            fn build_and_store_entropy_codes<const N: usize>(
                &mut self,
                histograms: &[Histogram<N>],
                alphabet_size: usize,
                tree: &mut [HuffmanTree],
                storage_ix: &mut usize,
                storage: &mut [u8],
            ) {
                let table_size = histograms.len() * self.histogram_length;
                self.depths = vec![0u8; table_size];
                self.bits = vec![0u16; table_size];
                for (i, h) in histograms.iter().enumerate() {
                    let ix = i * self.histogram_length;
                    build_and_store_huffman_tree(
                        &h.data,
                        self.histogram_length,
                        alphabet_size,
                        tree,
                        &mut self.depths[ix..],
                        &mut self.bits[ix..],
                        storage_ix,
                        storage,
                    );
                }
            }

            #[inline(always)]
            fn store_symbol(&mut self, symbol: usize, storage_ix: &mut usize, storage: &mut [u8]) {
                if self.block_len == 0 {
                    self.block_ix += 1;
                    let block_ix = self.block_ix;
                    let block_len = self.block_lengths[block_ix];
                    let block_type = self.block_types[block_ix];
                    self.block_len = block_len as usize;
                    self.entropy_ix = block_type as usize * self.histogram_length;
                    store_block_switch(
                        &mut self.block_split_code,
                        block_len,
                        block_type,
                        false,
                        storage_ix,
                        storage,
                    );
                }
                self.block_len -= 1;
                let ix = self.entropy_ix + symbol;
                write_bits(
                    self.depths[ix] as usize,
                    self.bits[ix] as u64,
                    storage_ix,
                    storage,
                );
            }

            #[inline(always)]
            fn store_symbol_with_context(
                &mut self,
                symbol: usize,
                context: usize,
                context_map: &[u32],
                storage_ix: &mut usize,
                storage: &mut [u8],
                context_bits: usize,
            ) {
                if self.block_len == 0 {
                    self.block_ix += 1;
                    let block_ix = self.block_ix;
                    let block_len = self.block_lengths[block_ix];
                    let block_type = self.block_types[block_ix];
                    self.block_len = block_len as usize;
                    self.entropy_ix = (block_type as usize) << context_bits;
                    store_block_switch(
                        &mut self.block_split_code,
                        block_len,
                        block_type,
                        false,
                        storage_ix,
                        storage,
                    );
                }
                self.block_len -= 1;
                let histo_ix = context_map[self.entropy_ix + context] as usize;
                let ix = histo_ix * self.histogram_length + symbol;
                write_bits(
                    self.depths[ix] as usize,
                    self.bits[ix] as u64,
                    storage_ix,
                    storage,
                );
            }
        }

        fn jump_to_byte_boundary(storage_ix: &mut usize, storage: &mut [u8]) {
            *storage_ix = (*storage_ix + 7) & !7usize;
            storage[*storage_ix >> 3] = 0;
        }

        #[allow(clippy::too_many_arguments)]
        fn store_meta_block(
            input: &[u8],
            start_pos: usize,
            length: usize,
            mask: usize,
            mut prev_byte: u8,
            mut prev_byte2: u8,
            is_last: bool,
            params: &Params,
            literal_context_mode: usize,
            commands: &[Command],
            mb: &MetaBlockSplit,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut pos = start_pos;
            let num_distance_symbols = params.dist.alphabet_size_max as usize;
            let num_effective_distance_symbols = params.dist.alphabet_size_limit as usize;
            let dist = &params.dist;
            store_compressed_meta_block_header(is_last, length, storage_ix, storage);
            let mut tree = vec![HuffmanTree::default(); MAX_HUFFMAN_TREE_SIZE];
            let mut literal_enc = BlockEncoder::new(
                NUM_LITERAL_SYMBOLS,
                mb.literal_split.num_types,
                &mb.literal_split.types,
                &mb.literal_split.lengths,
                mb.literal_split.num_blocks,
            );
            let mut command_enc = BlockEncoder::new(
                NUM_COMMAND_SYMBOLS,
                mb.command_split.num_types,
                &mb.command_split.types,
                &mb.command_split.lengths,
                mb.command_split.num_blocks,
            );
            let mut distance_enc = BlockEncoder::new(
                num_effective_distance_symbols,
                mb.distance_split.num_types,
                &mb.distance_split.types,
                &mb.distance_split.lengths,
                mb.distance_split.num_blocks,
            );
            let mut arena = ContextMapArena {
                histogram: [0; MAX_CONTEXT_MAP_SYMBOLS],
                depths: [0; MAX_CONTEXT_MAP_SYMBOLS],
                bits: [0; MAX_CONTEXT_MAP_SYMBOLS],
            };

            literal_enc.build_and_store_block_switch_entropy_codes(&mut tree, storage_ix, storage);
            command_enc.build_and_store_block_switch_entropy_codes(&mut tree, storage_ix, storage);
            distance_enc.build_and_store_block_switch_entropy_codes(&mut tree, storage_ix, storage);

            write_bits(2, dist.distance_postfix_bits as u64, storage_ix, storage);
            write_bits(
                4,
                (dist.num_direct_distance_codes >> dist.distance_postfix_bits) as u64,
                storage_ix,
                storage,
            );
            for _ in 0..mb.literal_split.num_types {
                write_bits(2, literal_context_mode as u64, storage_ix, storage);
            }

            if mb.literal_context_map.is_empty() {
                store_trivial_context_map(
                    &mut arena,
                    mb.literal_histograms.len(),
                    LITERAL_CONTEXT_BITS,
                    &mut tree,
                    storage_ix,
                    storage,
                );
            } else {
                encode_context_map(
                    &mut arena,
                    &mb.literal_context_map,
                    mb.literal_histograms.len(),
                    &mut tree,
                    storage_ix,
                    storage,
                );
            }
            if mb.distance_context_map.is_empty() {
                store_trivial_context_map(
                    &mut arena,
                    mb.distance_histograms.len(),
                    DISTANCE_CONTEXT_BITS,
                    &mut tree,
                    storage_ix,
                    storage,
                );
            } else {
                encode_context_map(
                    &mut arena,
                    &mb.distance_context_map,
                    mb.distance_histograms.len(),
                    &mut tree,
                    storage_ix,
                    storage,
                );
            }

            literal_enc.build_and_store_entropy_codes(
                &mb.literal_histograms,
                NUM_LITERAL_SYMBOLS,
                &mut tree,
                storage_ix,
                storage,
            );
            command_enc.build_and_store_entropy_codes(
                &mb.command_histograms,
                NUM_COMMAND_SYMBOLS,
                &mut tree,
                storage_ix,
                storage,
            );
            distance_enc.build_and_store_entropy_codes(
                &mb.distance_histograms,
                num_distance_symbols,
                &mut tree,
                storage_ix,
                storage,
            );

            for cmd in commands {
                let cmd_code = cmd.cmd_prefix as usize;
                command_enc.store_symbol(cmd_code, storage_ix, storage);
                store_command_extra(cmd, storage_ix, storage);
                if mb.literal_context_map.is_empty() {
                    for _ in 0..cmd.insert_len {
                        literal_enc.store_symbol(input[pos & mask] as usize, storage_ix, storage);
                        pos += 1;
                    }
                } else {
                    for _ in 0..cmd.insert_len {
                        let context = context_of(prev_byte, prev_byte2, literal_context_mode);
                        let literal = input[pos & mask];
                        literal_enc.store_symbol_with_context(
                            literal as usize,
                            context,
                            &mb.literal_context_map,
                            storage_ix,
                            storage,
                            LITERAL_CONTEXT_BITS,
                        );
                        prev_byte2 = prev_byte;
                        prev_byte = literal;
                        pos += 1;
                    }
                }
                pos += cmd.copy_len() as usize;
                if cmd.copy_len() != 0 {
                    prev_byte2 = input[(pos - 2) & mask];
                    prev_byte = input[(pos - 1) & mask];
                    if cmd.cmd_prefix >= 128 {
                        let dist_code = (cmd.dist_prefix & 0x3FF) as usize;
                        let distnumextra = (cmd.dist_prefix >> 10) as usize;
                        let distextra = cmd.dist_extra as u64;
                        if mb.distance_context_map.is_empty() {
                            distance_enc.store_symbol(dist_code, storage_ix, storage);
                        } else {
                            let context = cmd.distance_context() as usize;
                            distance_enc.store_symbol_with_context(
                                dist_code,
                                context,
                                &mb.distance_context_map,
                                storage_ix,
                                storage,
                                DISTANCE_CONTEXT_BITS,
                            );
                        }
                        write_bits(distnumextra, distextra, storage_ix, storage);
                    }
                }
            }
            if is_last {
                jump_to_byte_boundary(storage_ix, storage);
            }
        }

        fn build_histograms(
            input: &[u8],
            start_pos: usize,
            mask: usize,
            commands: &[Command],
            lit_histo: &mut HistogramLiteral,
            cmd_histo: &mut HistogramCommand,
            dist_histo: &mut HistogramDistance,
        ) {
            let mut pos = start_pos;
            for cmd in commands {
                cmd_histo.add(cmd.cmd_prefix as usize);
                for _ in 0..cmd.insert_len {
                    lit_histo.add(input[pos & mask] as usize);
                    pos += 1;
                }
                pos += cmd.copy_len() as usize;
                if cmd.copy_len() != 0 && cmd.cmd_prefix >= 128 {
                    dist_histo.add((cmd.dist_prefix & 0x3FF) as usize);
                }
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn store_data_with_huffman_codes(
            input: &[u8],
            start_pos: usize,
            mask: usize,
            commands: &[Command],
            lit_depth: &[u8],
            lit_bits: &[u16],
            cmd_depth: &[u8],
            cmd_bits: &[u16],
            dist_depth: &[u8],
            dist_bits: &[u16],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut pos = start_pos;
            for cmd in commands {
                let cmd_code = cmd.cmd_prefix as usize;
                write_bits(
                    cmd_depth[cmd_code] as usize,
                    cmd_bits[cmd_code] as u64,
                    storage_ix,
                    storage,
                );
                store_command_extra(cmd, storage_ix, storage);
                for _ in 0..cmd.insert_len {
                    let literal = input[pos & mask] as usize;
                    write_bits(
                        lit_depth[literal] as usize,
                        lit_bits[literal] as u64,
                        storage_ix,
                        storage,
                    );
                    pos += 1;
                }
                pos += cmd.copy_len() as usize;
                if cmd.copy_len() != 0 && cmd.cmd_prefix >= 128 {
                    let dist_code = (cmd.dist_prefix & 0x3FF) as usize;
                    let distnumextra = (cmd.dist_prefix >> 10) as usize;
                    let distextra = cmd.dist_extra as u64;
                    write_bits(
                        dist_depth[dist_code] as usize,
                        dist_bits[dist_code] as u64,
                        storage_ix,
                        storage,
                    );
                    write_bits(distnumextra, distextra, storage_ix, storage);
                }
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn store_meta_block_trivial(
            input: &[u8],
            start_pos: usize,
            length: usize,
            mask: usize,
            is_last: bool,
            params: &Params,
            commands: &[Command],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let num_distance_symbols = params.dist.alphabet_size_max as usize;
            let mut lit_histo = HistogramLiteral::new();
            let mut cmd_histo = HistogramCommand::new();
            let mut dist_histo = HistogramDistance::new();
            let mut lit_depth = [0u8; NUM_LITERAL_SYMBOLS];
            let mut lit_bits = [0u16; NUM_LITERAL_SYMBOLS];
            let mut cmd_depth = [0u8; NUM_COMMAND_SYMBOLS];
            let mut cmd_bits = [0u16; NUM_COMMAND_SYMBOLS];
            let mut dist_depth = [0u8; MAX_SIMPLE_DISTANCE_ALPHABET_SIZE];
            let mut dist_bits = [0u16; MAX_SIMPLE_DISTANCE_ALPHABET_SIZE];
            let mut tree = vec![HuffmanTree::default(); MAX_HUFFMAN_TREE_SIZE];
            store_compressed_meta_block_header(is_last, length, storage_ix, storage);
            build_histograms(
                input,
                start_pos,
                mask,
                commands,
                &mut lit_histo,
                &mut cmd_histo,
                &mut dist_histo,
            );
            write_bits(13, 0, storage_ix, storage);
            build_and_store_huffman_tree(
                &lit_histo.data,
                NUM_LITERAL_SYMBOLS,
                NUM_LITERAL_SYMBOLS,
                &mut tree,
                &mut lit_depth,
                &mut lit_bits,
                storage_ix,
                storage,
            );
            build_and_store_huffman_tree(
                &cmd_histo.data,
                NUM_COMMAND_SYMBOLS,
                NUM_COMMAND_SYMBOLS,
                &mut tree,
                &mut cmd_depth,
                &mut cmd_bits,
                storage_ix,
                storage,
            );
            build_and_store_huffman_tree(
                &dist_histo.data,
                MAX_SIMPLE_DISTANCE_ALPHABET_SIZE,
                num_distance_symbols,
                &mut tree,
                &mut dist_depth,
                &mut dist_bits,
                storage_ix,
                storage,
            );
            store_data_with_huffman_codes(
                input,
                start_pos,
                mask,
                commands,
                &lit_depth,
                &lit_bits,
                &cmd_depth,
                &cmd_bits,
                &dist_depth,
                &dist_bits,
                storage_ix,
                storage,
            );
            if is_last {
                jump_to_byte_boundary(storage_ix, storage);
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn store_meta_block_fast(
            input: &[u8],
            start_pos: usize,
            length: usize,
            mask: usize,
            is_last: bool,
            params: &Params,
            commands: &[Command],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let num_distance_symbols = params.dist.alphabet_size_max as usize;
            let distance_alphabet_bits = log2_floor_non_zero(num_distance_symbols - 1) as usize + 1;
            let mut lit_depth = [0u8; NUM_LITERAL_SYMBOLS];
            let mut lit_bits = [0u16; NUM_LITERAL_SYMBOLS];
            let mut tree = vec![HuffmanTree::default(); MAX_HUFFMAN_TREE_SIZE];
            store_compressed_meta_block_header(is_last, length, storage_ix, storage);
            write_bits(13, 0, storage_ix, storage);
            if commands.len() <= 128 {
                let mut histogram = [0u32; NUM_LITERAL_SYMBOLS];
                let mut pos = start_pos;
                let mut num_literals = 0usize;
                for cmd in commands {
                    for _ in 0..cmd.insert_len {
                        histogram[input[pos & mask] as usize] += 1;
                        pos += 1;
                    }
                    num_literals += cmd.insert_len as usize;
                    pos += cmd.copy_len() as usize;
                }
                build_and_store_huffman_tree_fast(
                    &mut tree,
                    &histogram,
                    num_literals,
                    8,
                    &mut lit_depth,
                    &mut lit_bits,
                    storage_ix,
                    storage,
                );
                write_bits(56, 0x0092624416307003u64, storage_ix, storage);
                write_bits(3, 0, storage_ix, storage);
                write_bits(28, 0x0369DC03u64, storage_ix, storage);
                store_data_with_huffman_codes(
                    input,
                    start_pos,
                    mask,
                    commands,
                    &lit_depth,
                    &lit_bits,
                    &STATIC_COMMAND_CODE_DEPTH,
                    &STATIC_COMMAND_CODE_BITS,
                    &STATIC_DISTANCE_CODE_DEPTH,
                    &STATIC_DISTANCE_CODE_BITS,
                    storage_ix,
                    storage,
                );
            } else {
                let mut lit_histo = HistogramLiteral::new();
                let mut cmd_histo = HistogramCommand::new();
                let mut dist_histo = HistogramDistance::new();
                let mut cmd_depth = [0u8; NUM_COMMAND_SYMBOLS];
                let mut cmd_bits = [0u16; NUM_COMMAND_SYMBOLS];
                let mut dist_depth = [0u8; MAX_SIMPLE_DISTANCE_ALPHABET_SIZE];
                let mut dist_bits = [0u16; MAX_SIMPLE_DISTANCE_ALPHABET_SIZE];
                build_histograms(
                    input,
                    start_pos,
                    mask,
                    commands,
                    &mut lit_histo,
                    &mut cmd_histo,
                    &mut dist_histo,
                );
                build_and_store_huffman_tree_fast(
                    &mut tree,
                    &lit_histo.data,
                    lit_histo.total_count,
                    8,
                    &mut lit_depth,
                    &mut lit_bits,
                    storage_ix,
                    storage,
                );
                build_and_store_huffman_tree_fast(
                    &mut tree,
                    &cmd_histo.data,
                    cmd_histo.total_count,
                    10,
                    &mut cmd_depth,
                    &mut cmd_bits,
                    storage_ix,
                    storage,
                );
                build_and_store_huffman_tree_fast(
                    &mut tree,
                    &dist_histo.data,
                    dist_histo.total_count,
                    distance_alphabet_bits,
                    &mut dist_depth,
                    &mut dist_bits,
                    storage_ix,
                    storage,
                );
                store_data_with_huffman_codes(
                    input,
                    start_pos,
                    mask,
                    commands,
                    &lit_depth,
                    &lit_bits,
                    &cmd_depth,
                    &cmd_bits,
                    &dist_depth,
                    &dist_bits,
                    storage_ix,
                    storage,
                );
            }
            if is_last {
                jump_to_byte_boundary(storage_ix, storage);
            }
        }

        fn store_uncompressed_meta_block(
            is_final_block: bool,
            input: &[u8],
            position: usize,
            mask: usize,
            mut len: usize,
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let mut masked_pos = position & mask;
            store_uncompressed_meta_block_header(len, storage_ix, storage);
            jump_to_byte_boundary(storage_ix, storage);
            if masked_pos + len > mask + 1 {
                let len1 = mask + 1 - masked_pos;
                let at = *storage_ix >> 3;
                storage[at..at + len1].copy_from_slice(&input[masked_pos..masked_pos + len1]);
                *storage_ix += len1 << 3;
                len -= len1;
                masked_pos = 0;
            }
            let at = *storage_ix >> 3;
            storage[at..at + len].copy_from_slice(&input[masked_pos..masked_pos + len]);
            *storage_ix += len << 3;
            write_bits_prepare_storage(*storage_ix, storage);
            if is_final_block {
                write_bits(1, 1, storage_ix, storage);
                write_bits(1, 1, storage_ix, storage);
                jump_to_byte_boundary(storage_ix, storage);
            }
        }

        // ---- encode.c: meta-block decisions ----

        fn estimate_entropy(population: &[u32]) -> f64 {
            let mut total = 0usize;
            let mut result = 0.0f64;
            for &p in population {
                total += p as usize;
                result += p as f64 * fast_log2(p as usize);
            }
            total as f64 * fast_log2(total) - result
        }

        fn choose_context_map(
            quality: i32,
            bigram_histo: &[u32; 9],
        ) -> (usize, Option<&'static [u32; 64]>) {
            let mut monogram_histo = [0u32; 3];
            let mut two_prefix_histo = [0u32; 6];
            let mut entropy = [0.0f64; 4];
            for i in 0..9 {
                monogram_histo[i % 3] += bigram_histo[i];
                two_prefix_histo[i % 6] += bigram_histo[i];
            }
            entropy[1] = estimate_entropy(&monogram_histo);
            entropy[2] =
                estimate_entropy(&two_prefix_histo[..3]) + estimate_entropy(&two_prefix_histo[3..]);
            entropy[3] = 0.0;
            for i in 0..3 {
                entropy[3] += estimate_entropy(&bigram_histo[3 * i..3 * i + 3]);
            }
            let total = (monogram_histo[0] + monogram_histo[1] + monogram_histo[2]) as usize;
            entropy[0] = 1.0 / total as f64;
            entropy[1] *= entropy[0];
            entropy[2] *= entropy[0];
            entropy[3] *= entropy[0];
            if quality < MIN_QUALITY_FOR_HQ_CONTEXT_MODELING {
                entropy[3] = entropy[1] * 10.0;
            }
            if entropy[1] - entropy[2] < 0.2 && entropy[1] - entropy[3] < 0.2 {
                (1, None)
            } else if entropy[2] - entropy[3] < 0.02 {
                (2, Some(&STATIC_CONTEXT_MAP_SIMPLE_UTF8))
            } else {
                (3, Some(&STATIC_CONTEXT_MAP_CONTINUATION))
            }
        }

        fn should_use_complex_static_context_map(
            input: &[u8],
            mut start_pos: usize,
            length: usize,
            mask: usize,
            size_hint: usize,
        ) -> bool {
            if size_hint < (1 << 20) {
                return false;
            }
            let end_pos = start_pos + length;
            let mut combined_histo = [0u32; 32];
            let mut context_histo = [0u32; 32 * MAX_STATIC_CONTEXTS];
            let mut total = 0u32;
            let mut entropy = [0.0f64; 3];
            while start_pos + 64 <= end_pos {
                let stride_end_pos = start_pos + 64;
                let mut prev2 = input[start_pos & mask];
                let mut prev1 = input[(start_pos + 1) & mask];
                for pos in start_pos + 2..stride_end_pos {
                    let literal = input[pos & mask];
                    let context = STATIC_CONTEXT_MAP_COMPLEX_UTF8
                        [context_of(prev1, prev2, CONTEXT_UTF8)] as usize;
                    total += 1;
                    combined_histo[(literal >> 3) as usize] += 1;
                    context_histo[(context << 5) + (literal >> 3) as usize] += 1;
                    prev2 = prev1;
                    prev1 = literal;
                }
                start_pos += 4096;
            }
            entropy[1] = estimate_entropy(&combined_histo);
            entropy[2] = 0.0;
            for i in 0..MAX_STATIC_CONTEXTS {
                entropy[2] += estimate_entropy(&context_histo[i << 5..(i << 5) + 32]);
            }
            entropy[0] = 1.0 / total as f64;
            entropy[1] *= entropy[0];
            entropy[2] *= entropy[0];
            !(entropy[2] > 3.0 || entropy[1] - entropy[2] < 0.2)
        }

        fn decide_over_literal_context_modeling(
            input: &[u8],
            mut start_pos: usize,
            length: usize,
            mask: usize,
            quality: i32,
            size_hint: usize,
        ) -> (usize, Option<&'static [u32; 64]>) {
            if quality < MIN_QUALITY_FOR_CONTEXT_MODELING || length < 64 {
                (1, None)
            } else if should_use_complex_static_context_map(input, start_pos, length, mask, size_hint) {
                (MAX_STATIC_CONTEXTS, Some(&STATIC_CONTEXT_MAP_COMPLEX_UTF8))
            } else {
                let end_pos = start_pos + length;
                let mut bigram_prefix_histo = [0u32; 9];
                const LUT: [usize; 4] = [0, 0, 1, 2];
                while start_pos + 64 <= end_pos {
                    let stride_end_pos = start_pos + 64;
                    let mut prev = LUT[(input[start_pos & mask] >> 6) as usize] * 3;
                    for pos in start_pos + 1..stride_end_pos {
                        let literal = input[pos & mask];
                        bigram_prefix_histo[prev + LUT[(literal >> 6) as usize]] += 1;
                        prev = LUT[(literal >> 6) as usize] * 3;
                    }
                    start_pos += 4096;
                }
                choose_context_map(quality, &bigram_prefix_histo)
            }
        }

        fn should_compress(
            data: &[u8],
            mask: usize,
            last_flush_pos: u64,
            bytes: usize,
            num_literals: usize,
            num_commands: usize,
        ) -> bool {
            if bytes <= 2 {
                return false;
            }
            if num_commands < (bytes >> 8) + 2 && num_literals as f64 > 0.99 * bytes as f64 {
                let mut literal_histo = [0u32; 256];
                const SAMPLE_RATE: u32 = 13;
                const INV_SAMPLE_RATE: f64 = 1.0 / 13.0;
                const MIN_ENTROPY: f64 = 7.92;
                let bit_cost_threshold = bytes as f64 * MIN_ENTROPY * INV_SAMPLE_RATE;
                let t = (bytes + SAMPLE_RATE as usize - 1) / SAMPLE_RATE as usize;
                let mut pos = last_flush_pos as u32;
                for _ in 0..t {
                    literal_histo[data[pos as usize & mask] as usize] += 1;
                    pos = pos.wrapping_add(SAMPLE_RATE);
                }
                if bits_entropy(&literal_histo) > bit_cost_threshold {
                    return false;
                }
            }
            true
        }

        fn choose_context_mode(
            params: &Params,
            data: &[u8],
            pos: usize,
            mask: usize,
            length: usize,
        ) -> usize {
            if params.quality >= MIN_QUALITY_FOR_HQ_BLOCK_SPLITTING
                && !is_mostly_utf8(data, pos, mask, length, MIN_UTF8_RATIO)
            {
                return CONTEXT_SIGNED;
            }
            CONTEXT_UTF8
        }

        #[allow(clippy::too_many_arguments)]
        fn write_meta_block_internal(
            data: &[u8],
            mask: usize,
            last_flush_pos: u64,
            bytes: usize,
            is_last: bool,
            literal_context_mode: usize,
            params: &Params,
            prev_byte: u8,
            prev_byte2: u8,
            num_literals: usize,
            commands: &mut [Command],
            saved_dist_cache: &[i32; 4],
            dist_cache: &mut [i32; 16],
            storage_ix: &mut usize,
            storage: &mut [u8],
        ) {
            let wrapped_last_flush_pos = wrap_position(last_flush_pos) as usize;
            let mut block_params = *params;
            let num_commands = commands.len();

            if bytes == 0 {
                write_bits(2, 3, storage_ix, storage);
                *storage_ix = (*storage_ix + 7) & !7usize;
                return;
            }

            if !should_compress(
                data,
                mask,
                last_flush_pos,
                bytes,
                num_literals,
                num_commands,
            ) {
                dist_cache[..4].copy_from_slice(saved_dist_cache);
                store_uncompressed_meta_block(
                    is_last,
                    data,
                    wrapped_last_flush_pos,
                    mask,
                    bytes,
                    storage_ix,
                    storage,
                );
                return;
            }

            let last_bytes = ((storage[1] as u16) << 8) | storage[0] as u16;
            let last_bytes_bits = *storage_ix;
            if params.quality <= MAX_QUALITY_FOR_STATIC_ENTROPY_CODES {
                store_meta_block_fast(
                    data,
                    wrapped_last_flush_pos,
                    bytes,
                    mask,
                    is_last,
                    params,
                    commands,
                    storage_ix,
                    storage,
                );
            } else if params.quality < MIN_QUALITY_FOR_BLOCK_SPLIT {
                store_meta_block_trivial(
                    data,
                    wrapped_last_flush_pos,
                    bytes,
                    mask,
                    is_last,
                    params,
                    commands,
                    storage_ix,
                    storage,
                );
            } else {
                let mut mb = MetaBlockSplit::default();
                if params.quality < MIN_QUALITY_FOR_HQ_BLOCK_SPLITTING {
                    let (num_literal_contexts, literal_context_map) =
                        if !params.disable_literal_context_modeling {
                            decide_over_literal_context_modeling(
                                data,
                                wrapped_last_flush_pos,
                                bytes,
                                mask,
                                params.quality,
                                params.size_hint,
                            )
                        } else {
                            (1, None)
                        };
                    let map = literal_context_map.unwrap_or(&STATIC_CONTEXT_MAP_SIMPLE_UTF8);
                    build_meta_block_greedy(
                        data,
                        wrapped_last_flush_pos,
                        mask,
                        prev_byte,
                        prev_byte2,
                        literal_context_mode,
                        num_literal_contexts,
                        map,
                        commands,
                        &mut mb,
                    );
                } else {
                    build_meta_block(
                        data,
                        wrapped_last_flush_pos,
                        mask,
                        &mut block_params,
                        prev_byte,
                        prev_byte2,
                        commands,
                        literal_context_mode,
                        &mut mb,
                    );
                }
                if params.quality >= MIN_QUALITY_FOR_OPTIMIZE_HISTOGRAMS {
                    optimize_histograms(block_params.dist.alphabet_size_limit as usize, &mut mb);
                }
                store_meta_block(
                    data,
                    wrapped_last_flush_pos,
                    bytes,
                    mask,
                    prev_byte,
                    prev_byte2,
                    is_last,
                    &block_params,
                    literal_context_mode,
                    commands,
                    &mb,
                    storage_ix,
                    storage,
                );
            }
            if bytes + 4 < (*storage_ix >> 3) {
                dist_cache[..4].copy_from_slice(saved_dist_cache);
                storage[0] = last_bytes as u8;
                storage[1] = (last_bytes >> 8) as u8;
                *storage_ix = last_bytes_bits;
                store_uncompressed_meta_block(
                    is_last,
                    data,
                    wrapped_last_flush_pos,
                    mask,
                    bytes,
                    storage_ix,
                    storage,
                );
            }
        }

        // ---- the encoder state for qualities 2 to 11 (encode.c) ----

        pub struct Core {
            lgblock: i32,
            ringbuffer: RingBuffer,
            hasher: Option<AnyHasher>,
            hasher_is_prepared: bool,
            commands: Vec<Command>,
            num_literals: usize,
            last_insert_len: usize,
            last_flush_pos: u64,
            last_processed_pos: u64,
            input_pos: u64,
            dist_cache: [i32; 16],
            saved_dist_cache: [i32; 4],
            prev_byte: u8,
            prev_byte2: u8,
            is_last_block_emitted: bool,
        }

        impl Core {
            pub fn new(params: &Params) -> Box<Core> {
                let mut dist_cache = [0i32; 16];
                dist_cache[0] = 4;
                dist_cache[1] = 11;
                dist_cache[2] = 15;
                dist_cache[3] = 16;
                Box::new(Core {
                    lgblock: params.lgblock,
                    ringbuffer: RingBuffer::new(params),
                    hasher: None,
                    hasher_is_prepared: false,
                    commands: Vec::new(),
                    num_literals: 0,
                    last_insert_len: 0,
                    last_flush_pos: 0,
                    last_processed_pos: 0,
                    input_pos: 0,
                    dist_cache,
                    saved_dist_cache: [4, 11, 15, 16],
                    prev_byte: 0,
                    prev_byte2: 0,
                    is_last_block_emitted: false,
                })
            }

            fn input_block_size(&self) -> usize {
                1usize << self.lgblock
            }

            fn unprocessed_input_size(&self) -> u64 {
                self.input_pos - self.last_processed_pos
            }

            pub fn remaining_input_block_size(&self) -> usize {
                let delta = self.unprocessed_input_size();
                let block_size = self.input_block_size();
                if delta >= block_size as u64 {
                    return 0;
                }
                block_size - delta as usize
            }

            pub fn copy_input_to_ring_buffer(&mut self, input: &[u8]) {
                self.ringbuffer.write(input);
                self.input_pos += input.len() as u64;
                if self.ringbuffer.pos <= self.ringbuffer.mask {
                    let p = 2 + self.ringbuffer.pos as usize;
                    for v in self.ringbuffer.data[p..p + 7].iter_mut() {
                        *v = 0;
                    }
                }
            }

            pub fn update_size_hint(&mut self, params: &mut Params, available_in: usize) {
                if params.size_hint == 0 {
                    let delta = self.unprocessed_input_size();
                    let tail = available_in as u64;
                    let limit = 1u64 << 30;
                    let total = if delta >= limit || tail >= limit || delta + tail >= limit {
                        limit
                    } else {
                        delta + tail
                    };
                    params.size_hint = total as usize;
                }
            }

            fn update_last_processed_pos(&mut self) -> bool {
                let wrapped_last_processed_pos = wrap_position(self.last_processed_pos);
                let wrapped_input_pos = wrap_position(self.input_pos);
                self.last_processed_pos = self.input_pos;
                wrapped_input_pos < wrapped_last_processed_pos
            }

            fn extend_last_command(
                &mut self,
                params: &Params,
                bytes: &mut u32,
                wrapped_last_processed_pos: &mut u32,
            ) {
                let data = self.ringbuffer.buffer();
                let mask = self.ringbuffer.mask;
                let last_command = self.commands.last_mut().unwrap();
                let max_backward_distance: u64 = (1u64 << params.lgwin) - WINDOW_GAP as u64;
                let last_copy_len = (last_command.copy_len & 0x1FFFFFF) as u64;
                let last_processed_pos = self.last_processed_pos - last_copy_len;
                let max_distance = if last_processed_pos < max_backward_distance {
                    last_processed_pos
                } else {
                    max_backward_distance
                };
                let cmd_dist = self.dist_cache[0] as i64 as u64;
                let distance_code = last_command.restore_distance_code(&params.dist);
                if distance_code < NUM_DISTANCE_SHORT_CODES
                    || (distance_code - (NUM_DISTANCE_SHORT_CODES - 1)) as u64 == cmd_dist
                {
                    if cmd_dist <= max_distance {
                        while *bytes != 0
                            && data[(*wrapped_last_processed_pos & mask) as usize]
                                == data[(wrapped_last_processed_pos.wrapping_sub(cmd_dist as u32)
                                    & mask) as usize]
                        {
                            last_command.copy_len += 1;
                            *bytes -= 1;
                            *wrapped_last_processed_pos = wrapped_last_processed_pos.wrapping_add(1);
                        }
                    }
                    last_command.cmd_prefix = get_length_code(
                        last_command.insert_len as usize,
                        ((last_command.copy_len & 0x1FFFFFF) as i32
                            + (last_command.copy_len >> 25) as i32) as usize,
                        (last_command.dist_prefix & 0x3FF) == 0,
                    );
                }
            }

            fn hasher_setup(
                &mut self,
                params: &mut Params,
                position: usize,
                input_size: usize,
                is_last: bool,
            ) {
                let one_shot = position == 0 && is_last;
                if self.hasher.is_none() {
                    let mut hp = params.hasher;
                    choose_hasher(params, &mut hp);
                    params.hasher = hp;
                    self.hasher = Some(new_hasher(params));
                    self.hasher_is_prepared = false;
                }
                if !self.hasher_is_prepared {
                    let data = &self.ringbuffer.data[2..];
                    let h = self.hasher.as_mut().unwrap();
                    with_hasher!(h, x => x.prepare(one_shot, input_size, data));
                    self.hasher_is_prepared = true;
                }
            }

            /// `EncodeData` for qualities 2 to 11.
            pub fn encode_data(
                &mut self,
                params: &mut Params,
                is_last: bool,
                force_flush: bool,
                first: [u8; 2],
                storage_ix: &mut usize,
                storage: &mut Vec<u8>,
            ) -> Option<EncodeResult> {
                let delta = self.unprocessed_input_size();
                let mut bytes = delta as u32;
                let mut wrapped_last_processed_pos = wrap_position(self.last_processed_pos);
                let mask = self.ringbuffer.mask;

                if delta == 0 {
                    if self.ringbuffer.data.is_empty() {
                        if is_last {
                            return Some(EncodeResult::Empty);
                        }
                        return Some(EncodeResult::Nothing);
                    } else if !is_last && !force_flush {
                        return Some(EncodeResult::Nothing);
                    }
                }

                if self.is_last_block_emitted {
                    return None;
                }
                if is_last {
                    self.is_last_block_emitted = true;
                }
                if delta > self.input_block_size() as u64 {
                    return None;
                }

                // InitOrStitchToPreviousBlock
                self.hasher_setup(
                    params,
                    wrapped_last_processed_pos as usize,
                    bytes as usize,
                    is_last,
                );
                {
                    let data = &self.ringbuffer.data[2..];
                    let h = self.hasher.as_mut().unwrap();
                    with_hasher!(h, x => x.stitch_to_previous_block(bytes as usize, wrapped_last_processed_pos as usize, data, mask as usize));
                }

                let literal_context_mode = choose_context_mode(
                    params,
                    self.ringbuffer.buffer(),
                    wrap_position(self.last_flush_pos) as usize,
                    mask as usize,
                    (self.input_pos - self.last_flush_pos) as usize,
                );

                if !self.commands.is_empty() && self.last_insert_len == 0 {
                    self.extend_last_command(params, &mut bytes, &mut wrapped_last_processed_pos);
                }

                {
                    let data = &self.ringbuffer.data[2..];
                    let h = self.hasher.as_mut().unwrap();
                    if params.quality == ZOPFLIFICATION_QUALITY
                        || params.quality == HQ_ZOPFLIFICATION_QUALITY
                    {
                        let AnyHasher::H10(h10) = h else {
                            unreachable!()
                        };
                        if params.quality == ZOPFLIFICATION_QUALITY {
                            create_zopfli_backward_references(
                                bytes as usize,
                                wrapped_last_processed_pos as usize,
                                data,
                                mask as usize,
                                literal_context_mode,
                                params,
                                h10,
                                &mut self.dist_cache,
                                &mut self.last_insert_len,
                                &mut self.commands,
                                &mut self.num_literals,
                            );
                        } else {
                            create_hq_zopfli_backward_references(
                                bytes as usize,
                                wrapped_last_processed_pos as usize,
                                data,
                                mask as usize,
                                literal_context_mode,
                                params,
                                h10,
                                &mut self.dist_cache,
                                &mut self.last_insert_len,
                                &mut self.commands,
                                &mut self.num_literals,
                            );
                        }
                    } else {
                        with_hasher!(h, x => create_backward_references(
                            bytes as usize,
                            wrapped_last_processed_pos as usize,
                            data,
                            mask as usize,
                            params,
                            &mut **x,
                            &mut self.dist_cache,
                            &mut self.last_insert_len,
                            &mut self.commands,
                            &mut self.num_literals,
                        ));
                    }
                }

                {
                    let max_length = max_metablock_size(params);
                    let max_literals = max_length / 8;
                    let max_commands = max_length / 8;
                    let processed_bytes = (self.input_pos - self.last_flush_pos) as usize;
                    let next_input_fits_metablock =
                        processed_bytes + self.input_block_size() <= max_length;
                    let should_flush = params.quality < MIN_QUALITY_FOR_BLOCK_SPLIT
                        && self.num_literals + self.commands.len() >= MAX_NUM_DELAYED_SYMBOLS;
                    if !is_last
                        && !force_flush
                        && !should_flush
                        && next_input_fits_metablock
                        && self.num_literals < max_literals
                        && self.commands.len() < max_commands
                    {
                        if self.update_last_processed_pos() {
                            self.hasher_is_prepared = false;
                        }
                        return Some(EncodeResult::Nothing);
                    }
                }

                if self.last_insert_len > 0 {
                    self.commands
                        .push(Command::new_insert(self.last_insert_len));
                    self.num_literals += self.last_insert_len;
                    self.last_insert_len = 0;
                }

                if !is_last && self.input_pos == self.last_flush_pos {
                    return Some(EncodeResult::Nothing);
                }

                {
                    let metablock_size = (self.input_pos - self.last_flush_pos) as u32;
                    let needed = 2 * metablock_size as usize + 503 + 16;
                    if storage.len() < needed {
                        storage.resize(needed, 0);
                    }
                    storage[0] = first[0];
                    storage[1] = first[1];
                    let data = &self.ringbuffer.data[2..];
                    write_meta_block_internal(
                        data,
                        mask as usize,
                        self.last_flush_pos,
                        metablock_size as usize,
                        is_last,
                        literal_context_mode,
                        params,
                        self.prev_byte,
                        self.prev_byte2,
                        self.num_literals,
                        &mut self.commands,
                        &self.saved_dist_cache,
                        &mut self.dist_cache,
                        storage_ix,
                        storage,
                    );
                    self.last_flush_pos = self.input_pos;
                    if self.update_last_processed_pos() {
                        self.hasher_is_prepared = false;
                    }
                    let data = &self.ringbuffer.data[2..];
                    if self.last_flush_pos > 0 {
                        self.prev_byte =
                            data[((self.last_flush_pos as u32).wrapping_sub(1) & mask) as usize];
                    }
                    if self.last_flush_pos > 1 {
                        self.prev_byte2 = data[((self.last_flush_pos - 2) as u32 & mask) as usize];
                    }
                    self.commands.clear();
                    self.num_literals = 0;
                    self.saved_dist_cache.copy_from_slice(&self.dist_cache[..4]);
                    Some(EncodeResult::Written)
                }
            }
        }

        // ---- static dictionary search for qualities 10 and 11 (static_dict_lut.c, static_dict.c) ----

        const TRANSFORM_UPPERCASE_FIRST: u8 = 10;
        const TRANSFORM_UPPERCASE_ALL: u8 = 11;
        const MAX_STATIC_DICTIONARY_MATCH_LEN: usize = 37;
        const INVALID_MATCH: u32 = 0xFFFFFFF;

        #[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
        pub struct DictWord {
            pub len: u8,
            pub transform: u8,
            pub idx: u16,
        }

        pub struct DictLut {
            pub buckets: Vec<u16>,
            pub words: Vec<DictWord>,
        }

        /// `DoBrotliEncoderInitStaticDictionaryLut`: the Hash15 buckets of the dictionary words and
        /// their upper-case transforms.
        fn init_static_dict_lut() -> DictLut {
            const NUM_ITEMS: usize = 31705;
            const NUM_BUCKETS: usize = 32768;
            let mut slots = vec![DictWord::default(); NUM_ITEMS];
            let mut heads = vec![0u16; NUM_BUCKETS];
            let mut counts = vec![0u16; NUM_BUCKETS];
            let mut prev = vec![0u16; NUM_ITEMS];
            let mut next_slot = 0usize;
            for l in 4usize..=24 {
                let n = 1usize << DICT_SIZE_BITS[l];
                let base = DICT_OFFSETS[l] as usize;
                let word = |i: usize| &DICTIONARY[base + l * i..base + l * i + l];
                for i in 0..n {
                    let key = hash15(&DICTIONARY, base + l * i);
                    slots[next_slot] = DictWord {
                        len: l as u8,
                        transform: 0,
                        idx: i as u16,
                    };
                    prev[next_slot] = heads[key];
                    heads[key] = next_slot as u16;
                    counts[key] += 1;
                    next_slot += 1;
                }
                for i in 0..n {
                    let dict_word = word(i);
                    if dict_word[0] < b'a' || dict_word[0] > b'z' {
                        continue;
                    }
                    let mut transformed_word = [0u8; 24];
                    transformed_word[..l].copy_from_slice(dict_word);
                    transformed_word[0] -= 32;
                    let key = hash15(&transformed_word, 0);
                    let prefix = load32(&transformed_word, 0) & !0x20202020u32;
                    let mut found = false;
                    let mut curr = heads[key] as usize;
                    while curr != 0 {
                        if slots[curr].len as usize != l {
                            break;
                        }
                        let other_word = word(slots[curr].idx as usize);
                        let other_prefix = load32(other_word, 0) & !0x20202020u32;
                        if prefix == other_prefix && transformed_word[..l] == *other_word {
                            found = true;
                            break;
                        }
                        curr = prev[curr] as usize;
                    }
                    if found {
                        continue;
                    }
                    slots[next_slot] = DictWord {
                        len: l as u8,
                        transform: TRANSFORM_UPPERCASE_FIRST,
                        idx: i as u16,
                    };
                    prev[next_slot] = heads[key];
                    heads[key] = next_slot as u16;
                    counts[key] += 1;
                    next_slot += 1;
                }
                for i in 0..n {
                    let dict_word = word(i);
                    let mut is_ascii = true;
                    let mut has_lower = false;
                    for k in 0..l {
                        if dict_word[k] >= 128 {
                            is_ascii = false;
                        }
                        if k > 0 && dict_word[k] >= b'a' && dict_word[k] <= b'z' {
                            has_lower = true;
                        }
                    }
                    if !is_ascii || !has_lower {
                        continue;
                    }
                    let mut transformed_word = [0u8; 24];
                    transformed_word[..l].copy_from_slice(dict_word);
                    let prefix = load32(&transformed_word, 0) & !0x20202020u32;
                    for k in 0..l {
                        if transformed_word[k] >= b'a' && transformed_word[k] <= b'z' {
                            transformed_word[k] -= 32;
                        }
                    }
                    let key = hash15(&transformed_word, 0);
                    let mut found = false;
                    let mut curr = heads[key] as usize;
                    while curr != 0 {
                        if slots[curr].len as usize != l {
                            break;
                        }
                        let other_word = word(slots[curr].idx as usize);
                        let other_prefix = load32(other_word, 0) & !0x20202020u32;
                        if prefix == other_prefix {
                            if slots[curr].transform == 0 {
                                if transformed_word[..l] == *other_word {
                                    found = true;
                                    break;
                                }
                            } else if slots[curr].transform == TRANSFORM_UPPERCASE_FIRST {
                                if transformed_word[0] as i32 == other_word[0] as i32 - 32
                                    && transformed_word[1..l] == other_word[1..]
                                {
                                    found = true;
                                    break;
                                }
                            } else {
                                let mut transformed_other_word = [0u8; 24];
                                for k in 0..l {
                                    transformed_other_word[k] =
                                        if other_word[k] >= b'a' && other_word[k] <= b'z' {
                                            other_word[k] - 32
                                        } else {
                                            other_word[k]
                                        };
                                }
                                if transformed_word[..l] == transformed_other_word[..l] {
                                    found = true;
                                    break;
                                }
                            }
                        }
                        curr = prev[curr] as usize;
                    }
                    if found {
                        continue;
                    }
                    slots[next_slot] = DictWord {
                        len: l as u8,
                        transform: TRANSFORM_UPPERCASE_ALL,
                        idx: i as u16,
                    };
                    prev[next_slot] = heads[key];
                    heads[key] = next_slot as u16;
                    counts[key] += 1;
                    next_slot += 1;
                }
            }
            assert_eq!(next_slot, 31704);
            let mut words = vec![DictWord::default(); NUM_ITEMS];
            let mut buckets = vec![0u16; NUM_BUCKETS];
            let mut pos = 1usize;
            for i in 0..NUM_BUCKETS {
                let num_words = counts[i] as usize;
                if num_words == 0 {
                    buckets[i] = 0;
                    continue;
                }
                buckets[i] = pos as u16;
                let mut curr = heads[i] as usize;
                pos += num_words;
                for k in 0..num_words {
                    words[pos - 1 - k] = slots[curr];
                    curr = prev[curr] as usize;
                }
                words[pos - 1].len |= 0x80;
            }
            DictLut { buckets, words }
        }

        pub fn dict_lut() -> &'static DictLut {
            static LUT: ::std::sync::OnceLock<DictLut> = ::std::sync::OnceLock::new();
            LUT.get_or_init(init_static_dict_lut)
        }

        #[inline(always)]
        fn add_match(distance: usize, len: usize, len_code: usize, matches: &mut [u32]) {
            let m = ((distance << 5) + len_code) as u32;
            matches[len] = matches[len].min(m);
        }

        #[inline(always)]
        fn dict_match_length(data: &[u8], id: usize, len: usize, maxlen: usize) -> usize {
            let offset = DICT_OFFSETS[len] as usize + len * id;
            find_match_length_with_limit(&DICTIONARY, offset, data, 0, len.min(maxlen))
        }

        fn is_match(w: &DictWord, l: usize, data: &[u8], max_length: usize) -> bool {
            if l > max_length {
                return false;
            }
            let offset = DICT_OFFSETS[l] as usize + l * w.idx as usize;
            let dict = &DICTIONARY[offset..];
            if w.transform == 0 {
                find_match_length_with_limit(dict, 0, data, 0, l) == l
            } else if w.transform == 10 {
                dict[0] >= b'a'
                    && dict[0] <= b'z'
                    && (dict[0] ^ 32) == data[0]
                    && find_match_length_with_limit(dict, 1, data, 1, l - 1) == l - 1
            } else {
                for i in 0..l {
                    if dict[i] >= b'a' && dict[i] <= b'z' {
                        if (dict[i] ^ 32) != data[i] {
                            return false;
                        }
                    } else if dict[i] != data[i] {
                        return false;
                    }
                }
                true
            }
        }

        /// `BrotliFindAllStaticDictionaryMatches` for the built-in dictionary: `data` starts at the
        /// current position.
        fn find_all_static_dictionary_matches(
            data: &[u8],
            min_length: usize,
            max_length: usize,
            matches: &mut [u32],
        ) -> bool {
            let lut = dict_lut();
            let mut has_found_match = false;
            {
                let mut offset = lut.buckets[hash15(data, 0)] as usize;
                let mut end = offset == 0;
                while !end {
                    let w = lut.words[offset];
                    offset += 1;
                    let l = (w.len & 0x1F) as usize;
                    let n = 1usize << DICT_SIZE_BITS[l];
                    let id = w.idx as usize;
                    end = (w.len & 0x80) != 0;
                    if (w.transform == 0) {
                        let matchlen = dict_match_length(data, id, l, max_length);
                        /* Transform "" + BROTLI_TRANSFORM_IDENTITY + "" */
                        if (matchlen == l) {
                            add_match(id, l, l, matches);
                            has_found_match = true;
                        }
                        /* Transforms "" + BROTLI_TRANSFORM_OMIT_LAST_1 + "" and
                        "" + BROTLI_TRANSFORM_OMIT_LAST_1 + "ing " */
                        if (matchlen >= l - 1) {
                            add_match(id + 12 * n, l - 1, l, matches);
                            if (l + 2 < max_length
                                && data[l - 1] == b'i'
                                && data[l] == b'n'
                                && data[l + 1] == b'g'
                                && data[l + 2] == b' ')
                            {
                                add_match(id + 49 * n, l + 3, l, matches);
                            }
                            has_found_match = true;
                        }
                        /* Transform "" + BROTLI_TRANSFORM_OMIT_LAST_# + "" (# = 2 .. 9) */
                        let mut minlen = min_length;
                        if l > 9 {
                            minlen = minlen.max(l - 9);
                        }
                        let maxlen = matchlen.min(l - 2);
                        for len in minlen..=maxlen {
                            let cut = l - len;
                            let transform_id =
                                (cut << 2) + ((CUTOFF_TRANSFORMS >> (cut * 6)) & 0x3F) as usize;
                            add_match(id + transform_id * n, len, l, matches);
                            has_found_match = true;
                        }
                        if (matchlen < l || l + 6 >= max_length) {
                            continue;
                        }
                        let s = &data[l..];
                        /* Transforms "" + BROTLI_TRANSFORM_IDENTITY + <suffix> */
                        if (s[0] == b' ') {
                            add_match(id + n, l + 1, l, matches);
                            if (s[1] == b'a') {
                                if (s[2] == b' ') {
                                    add_match(id + 28 * n, l + 3, l, matches);
                                } else if (s[2] == b's') {
                                    if s[3] == b' ' {
                                        add_match(id + 46 * n, l + 4, l, matches);
                                    }
                                } else if (s[2] == b't') {
                                    if s[3] == b' ' {
                                        add_match(id + 60 * n, l + 4, l, matches);
                                    }
                                } else if (s[2] == b'n') {
                                    if (s[3] == b'd' && s[4] == b' ') {
                                        add_match(id + 10 * n, l + 5, l, matches);
                                    }
                                }
                            } else if (s[1] == b'b') {
                                if (s[2] == b'y' && s[3] == b' ') {
                                    add_match(id + 38 * n, l + 4, l, matches);
                                }
                            } else if (s[1] == b'i') {
                                if (s[2] == b'n') {
                                    if s[3] == b' ' {
                                        add_match(id + 16 * n, l + 4, l, matches);
                                    }
                                } else if (s[2] == b's') {
                                    if s[3] == b' ' {
                                        add_match(id + 47 * n, l + 4, l, matches);
                                    }
                                }
                            } else if (s[1] == b'f') {
                                if (s[2] == b'o') {
                                    if (s[3] == b'r' && s[4] == b' ') {
                                        add_match(id + 25 * n, l + 5, l, matches);
                                    }
                                } else if (s[2] == b'r') {
                                    if (s[3] == b'o' && s[4] == b'm' && s[5] == b' ') {
                                        add_match(id + 37 * n, l + 6, l, matches);
                                    }
                                }
                            } else if (s[1] == b'o') {
                                if (s[2] == b'f') {
                                    if s[3] == b' ' {
                                        add_match(id + 8 * n, l + 4, l, matches);
                                    }
                                } else if (s[2] == b'n') {
                                    if s[3] == b' ' {
                                        add_match(id + 45 * n, l + 4, l, matches);
                                    }
                                }
                            } else if (s[1] == b'n') {
                                if (s[2] == b'o' && s[3] == b't' && s[4] == b' ') {
                                    add_match(id + 80 * n, l + 5, l, matches);
                                }
                            } else if (s[1] == b't') {
                                if (s[2] == b'h') {
                                    if (s[3] == b'e') {
                                        if s[4] == b' ' {
                                            add_match(id + 5 * n, l + 5, l, matches);
                                        }
                                    } else if (s[3] == b'a') {
                                        if (s[4] == b't' && s[5] == b' ') {
                                            add_match(id + 29 * n, l + 6, l, matches);
                                        }
                                    }
                                } else if (s[2] == b'o') {
                                    if s[3] == b' ' {
                                        add_match(id + 17 * n, l + 4, l, matches);
                                    }
                                }
                            } else if (s[1] == b'w') {
                                if (s[2] == b'i' && s[3] == b't' && s[4] == b'h' && s[5] == b' ') {
                                    add_match(id + 35 * n, l + 6, l, matches);
                                }
                            }
                        } else if (s[0] == b'"') {
                            add_match(id + 19 * n, l + 1, l, matches);
                            if (s[1] == b'>') {
                                add_match(id + 21 * n, l + 2, l, matches);
                            }
                        } else if (s[0] == b'.') {
                            add_match(id + 20 * n, l + 1, l, matches);
                            if (s[1] == b' ') {
                                add_match(id + 31 * n, l + 2, l, matches);
                                if (s[2] == b'T' && s[3] == b'h') {
                                    if (s[4] == b'e') {
                                        if s[5] == b' ' {
                                            add_match(id + 43 * n, l + 6, l, matches);
                                        }
                                    } else if (s[4] == b'i') {
                                        if (s[5] == b's' && s[6] == b' ') {
                                            add_match(id + 75 * n, l + 7, l, matches);
                                        }
                                    }
                                }
                            }
                        } else if (s[0] == b',') {
                            add_match(id + 76 * n, l + 1, l, matches);
                            if (s[1] == b' ') {
                                add_match(id + 14 * n, l + 2, l, matches);
                            }
                        } else if (s[0] == b'\n') {
                            add_match(id + 22 * n, l + 1, l, matches);
                            if (s[1] == b'\t') {
                                add_match(id + 50 * n, l + 2, l, matches);
                            }
                        } else if (s[0] == b']') {
                            add_match(id + 24 * n, l + 1, l, matches);
                        } else if (s[0] == b'\'') {
                            add_match(id + 36 * n, l + 1, l, matches);
                        } else if (s[0] == b':') {
                            add_match(id + 51 * n, l + 1, l, matches);
                        } else if (s[0] == b'(') {
                            add_match(id + 57 * n, l + 1, l, matches);
                        } else if (s[0] == b'=') {
                            if (s[1] == b'"') {
                                add_match(id + 70 * n, l + 2, l, matches);
                            } else if (s[1] == b'\'') {
                                add_match(id + 86 * n, l + 2, l, matches);
                            }
                        } else if (s[0] == b'a') {
                            if (s[1] == b'l' && s[2] == b' ') {
                                add_match(id + 84 * n, l + 3, l, matches);
                            }
                        } else if (s[0] == b'e') {
                            if (s[1] == b'd') {
                                if s[2] == b' ' {
                                    add_match(id + 53 * n, l + 3, l, matches);
                                }
                            } else if (s[1] == b'r') {
                                if s[2] == b' ' {
                                    add_match(id + 82 * n, l + 3, l, matches);
                                }
                            } else if (s[1] == b's') {
                                if (s[2] == b't' && s[3] == b' ') {
                                    add_match(id + 95 * n, l + 4, l, matches);
                                }
                            }
                        } else if (s[0] == b'f') {
                            if (s[1] == b'u' && s[2] == b'l' && s[3] == b' ') {
                                add_match(id + 90 * n, l + 4, l, matches);
                            }
                        } else if (s[0] == b'i') {
                            if (s[1] == b'v') {
                                if (s[2] == b'e' && s[3] == b' ') {
                                    add_match(id + 92 * n, l + 4, l, matches);
                                }
                            } else if (s[1] == b'z') {
                                if (s[2] == b'e' && s[3] == b' ') {
                                    add_match(id + 100 * n, l + 4, l, matches);
                                }
                            }
                        } else if (s[0] == b'l') {
                            if (s[1] == b'e') {
                                if (s[2] == b's' && s[3] == b's' && s[4] == b' ') {
                                    add_match(id + 93 * n, l + 5, l, matches);
                                }
                            } else if (s[1] == b'y') {
                                if s[2] == b' ' {
                                    add_match(id + 61 * n, l + 3, l, matches);
                                }
                            }
                        } else if (s[0] == b'o') {
                            if (s[1] == b'u' && s[2] == b's' && s[3] == b' ') {
                                add_match(id + 106 * n, l + 4, l, matches);
                            }
                        }
                    } else {
                        /* Set is_all_caps=0 for BROTLI_TRANSFORM_UPPERCASE_FIRST and
                            is_all_caps=1 otherwise (BROTLI_TRANSFORM_UPPERCASE_ALL)
                        transform. */
                        let is_all_caps = w.transform != TRANSFORM_UPPERCASE_FIRST;
                        if !is_match(&w, l, data, max_length) {
                            continue;
                        }
                        /* Transform "" + kUppercase{First,All} + "" */
                        add_match(id + (if is_all_caps { 44 } else { 9 }) * n, l, l, matches);
                        has_found_match = true;
                        if (l + 1 >= max_length) {
                            continue;
                        }
                        /* Transforms "" + kUppercase{First,All} + <suffix> */
                        let s = &data[l..];
                        if (s[0] == b' ') {
                            add_match(
                                id + (if is_all_caps { 68 } else { 4 }) * n,
                                l + 1,
                                l,
                                matches,
                            );
                        } else if (s[0] == b'"') {
                            add_match(
                                id + (if is_all_caps { 87 } else { 66 }) * n,
                                l + 1,
                                l,
                                matches,
                            );
                            if (s[1] == b'>') {
                                add_match(
                                    id + (if is_all_caps { 97 } else { 69 }) * n,
                                    l + 2,
                                    l,
                                    matches,
                                );
                            }
                        } else if (s[0] == b'.') {
                            add_match(
                                id + (if is_all_caps { 101 } else { 79 }) * n,
                                l + 1,
                                l,
                                matches,
                            );
                            if (s[1] == b' ') {
                                add_match(
                                    id + (if is_all_caps { 114 } else { 88 }) * n,
                                    l + 2,
                                    l,
                                    matches,
                                );
                            }
                        } else if (s[0] == b',') {
                            add_match(
                                id + (if is_all_caps { 112 } else { 99 }) * n,
                                l + 1,
                                l,
                                matches,
                            );
                            if (s[1] == b' ') {
                                add_match(
                                    id + (if is_all_caps { 107 } else { 58 }) * n,
                                    l + 2,
                                    l,
                                    matches,
                                );
                            }
                        } else if (s[0] == b'\'') {
                            add_match(
                                id + (if is_all_caps { 94 } else { 74 }) * n,
                                l + 1,
                                l,
                                matches,
                            );
                        } else if (s[0] == b'(') {
                            add_match(
                                id + (if is_all_caps { 113 } else { 78 }) * n,
                                l + 1,
                                l,
                                matches,
                            );
                        } else if (s[0] == b'=') {
                            if (s[1] == b'"') {
                                add_match(
                                    id + (if is_all_caps { 105 } else { 104 }) * n,
                                    l + 2,
                                    l,
                                    matches,
                                );
                            } else if (s[1] == b'\'') {
                                add_match(
                                    id + (if is_all_caps { 116 } else { 108 }) * n,
                                    l + 2,
                                    l,
                                    matches,
                                );
                            }
                        }
                    }
                }
            }
            /* Transforms with prefixes " " and "." */
            if (max_length >= 5 && (data[0] == b' ' || data[0] == b'.')) {
                let is_space = data[0] == b' ';
                let mut offset = lut.buckets[hash15(data, 1)] as usize;
                let mut end = offset == 0;
                while !end {
                    let w = lut.words[offset];
                    offset += 1;
                    let l = (w.len & 0x1F) as usize;
                    let n = 1usize << DICT_SIZE_BITS[l];
                    let id = w.idx as usize;
                    end = (w.len & 0x80) != 0;
                    if (w.transform == 0) {
                        if !is_match(&w, l, &data[1..], max_length - 1) {
                            continue;
                        }
                        /* Transforms " " + BROTLI_TRANSFORM_IDENTITY + "" and
                        "." + BROTLI_TRANSFORM_IDENTITY + "" */
                        add_match(id + (if is_space { 6 } else { 32 }) * n, l + 1, l, matches);
                        has_found_match = true;
                        if (l + 2 >= max_length) {
                            continue;
                        }
                        /* Transforms " " + BROTLI_TRANSFORM_IDENTITY + <suffix> and
                                      "." + BROTLI_TRANSFORM_IDENTITY + <suffix>
                        */
                        let s = &data[l + 1..];
                        if (s[0] == b' ') {
                            add_match(id + (if is_space { 2 } else { 77 }) * n, l + 2, l, matches);
                        } else if (s[0] == b'(') {
                            add_match(id + (if is_space { 89 } else { 67 }) * n, l + 2, l, matches);
                        } else if (is_space) {
                            if (s[0] == b',') {
                                add_match(id + 103 * n, l + 2, l, matches);
                                if (s[1] == b' ') {
                                    add_match(id + 33 * n, l + 3, l, matches);
                                }
                            } else if (s[0] == b'.') {
                                add_match(id + 71 * n, l + 2, l, matches);
                                if (s[1] == b' ') {
                                    add_match(id + 52 * n, l + 3, l, matches);
                                }
                            } else if (s[0] == b'=') {
                                if (s[1] == b'"') {
                                    add_match(id + 81 * n, l + 3, l, matches);
                                } else if (s[1] == b'\'') {
                                    add_match(id + 98 * n, l + 3, l, matches);
                                }
                            }
                        }
                    } else if (is_space) {
                        /* Set is_all_caps=0 for BROTLI_TRANSFORM_UPPERCASE_FIRST and
                            is_all_caps=1 otherwise (BROTLI_TRANSFORM_UPPERCASE_ALL)
                        transform. */
                        let is_all_caps = w.transform != TRANSFORM_UPPERCASE_FIRST;
                        if !is_match(&w, l, &data[1..], max_length - 1) {
                            continue;
                        }
                        /* Transforms " " + kUppercase{First,All} + "" */
                        add_match(
                            id + (if is_all_caps { 85 } else { 30 }) * n,
                            l + 1,
                            l,
                            matches,
                        );
                        has_found_match = true;
                        if (l + 2 >= max_length) {
                            continue;
                        }
                        /* Transforms " " + kUppercase{First,All} + <suffix> */
                        let s = &data[l + 1..];
                        if (s[0] == b' ') {
                            add_match(
                                id + (if is_all_caps { 83 } else { 15 }) * n,
                                l + 2,
                                l,
                                matches,
                            );
                        } else if (s[0] == b',') {
                            if (!is_all_caps) {
                                add_match(id + 109 * n, l + 2, l, matches);
                            }
                            if (s[1] == b' ') {
                                add_match(
                                    id + (if is_all_caps { 111 } else { 65 }) * n,
                                    l + 3,
                                    l,
                                    matches,
                                );
                            }
                        } else if (s[0] == b'.') {
                            add_match(
                                id + (if is_all_caps { 115 } else { 96 }) * n,
                                l + 2,
                                l,
                                matches,
                            );
                            if (s[1] == b' ') {
                                add_match(
                                    id + (if is_all_caps { 117 } else { 91 }) * n,
                                    l + 3,
                                    l,
                                    matches,
                                );
                            }
                        } else if (s[0] == b'=') {
                            if (s[1] == b'"') {
                                add_match(
                                    id + (if is_all_caps { 110 } else { 118 }) * n,
                                    l + 3,
                                    l,
                                    matches,
                                );
                            } else if (s[1] == b'\'') {
                                add_match(
                                    id + (if is_all_caps { 119 } else { 120 }) * n,
                                    l + 3,
                                    l,
                                    matches,
                                );
                            }
                        }
                    }
                }
            }
            if (max_length >= 6) {
                /* Transforms with prefixes "e ", "s ", ", " and "\xC2\xA0" */
                if ((data[1] == b' ' && (data[0] == b'e' || data[0] == b's' || data[0] == b','))
                    || (data[0] == 0xC2 && data[1] == 0xA0))
                {
                    let mut offset = lut.buckets[hash15(data, 2)] as usize;
                    let mut end = offset == 0;
                    while !end {
                        let w = lut.words[offset];
                        offset += 1;
                        let l = (w.len & 0x1F) as usize;
                        let n = 1usize << DICT_SIZE_BITS[l];
                        let id = w.idx as usize;
                        end = (w.len & 0x80) != 0;
                        if (w.transform == 0 && is_match(&w, l, &data[2..], max_length - 2)) {
                            if (data[0] == 0xC2) {
                                add_match(id + 102 * n, l + 2, l, matches);
                                has_found_match = true;
                            } else if (l + 2 < max_length && data[l + 2] == b' ') {
                                let t: usize = if data[0] == b'e' {
                                    18
                                } else if data[0] == b's' {
                                    7
                                } else {
                                    13
                                };
                                add_match(id + t * n, l + 3, l, matches);
                                has_found_match = true;
                            }
                        }
                    }
                }
            }
            if (max_length >= 9) {
                /* Transforms with prefixes " the " and ".com/" */
                if ((data[0] == b' '
                    && data[1] == b't'
                    && data[2] == b'h'
                    && data[3] == b'e'
                    && data[4] == b' ')
                    || (data[0] == b'.'
                        && data[1] == b'c'
                        && data[2] == b'o'
                        && data[3] == b'm'
                        && data[4] == b'/'))
                {
                    let mut offset = lut.buckets[hash15(data, 5)] as usize;
                    let mut end = offset == 0;
                    while !end {
                        let w = lut.words[offset];
                        offset += 1;
                        let l = (w.len & 0x1F) as usize;
                        let n = 1usize << DICT_SIZE_BITS[l];
                        let id = w.idx as usize;
                        end = (w.len & 0x80) != 0;
                        if (w.transform == 0 && is_match(&w, l, &data[5..], max_length - 5)) {
                            add_match(
                                id + (if data[0] == b' ' { 41 } else { 72 }) * n,
                                l + 5,
                                l,
                                matches,
                            );
                            has_found_match = true;
                            if (l + 5 < max_length) {
                                let s = &data[l + 5..];
                                if (data[0] == b' ') {
                                    if (l + 8 < max_length
                                        && s[0] == b' '
                                        && s[1] == b'o'
                                        && s[2] == b'f'
                                        && s[3] == b' ')
                                    {
                                        add_match(id + 62 * n, l + 9, l, matches);
                                        if (l + 12 < max_length
                                            && s[4] == b't'
                                            && s[5] == b'h'
                                            && s[6] == b'e'
                                            && s[7] == b' ')
                                        {
                                            add_match(id + 73 * n, l + 13, l, matches);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            has_found_match
        }

        // ---- qualities 10 and 11: UTF-8 detection, literal costs, H10, Zopfli, block splitting,
        // clustering and the full meta-block builder ----

        const MIN_UTF8_RATIO: f64 = 0.75;

        /// `BrotliParseAsUTF8`: returns (symbol, bytes read).
        fn parse_as_utf8(input: &[u8], at: usize, size: usize) -> (i32, usize) {
            let b = |k: usize| input[at + k] as i32;
            if (b(0) & 0x80) == 0 {
                let symbol = b(0);
                if symbol > 0 {
                    return (symbol, 1);
                }
            }
            if size > 1 && (b(0) & 0xE0) == 0xC0 && (b(1) & 0xC0) == 0x80 {
                let symbol = ((b(0) & 0x1F) << 6) | (b(1) & 0x3F);
                if symbol > 0x7F {
                    return (symbol, 2);
                }
            }
            if size > 2 && (b(0) & 0xF0) == 0xE0 && (b(1) & 0xC0) == 0x80 && (b(2) & 0xC0) == 0x80 {
                let symbol = ((b(0) & 0x0F) << 12) | ((b(1) & 0x3F) << 6) | (b(2) & 0x3F);
                if symbol > 0x7FF {
                    return (symbol, 3);
                }
            }
            if size > 3
                && (b(0) & 0xF8) == 0xF0
                && (b(1) & 0xC0) == 0x80
                && (b(2) & 0xC0) == 0x80
                && (b(3) & 0xC0) == 0x80
            {
                let symbol = ((b(0) & 0x07) << 18)
                    | ((b(1) & 0x3F) << 12)
                    | ((b(2) & 0x3F) << 6)
                    | (b(3) & 0x3F);
                if symbol > 0xFFFF && symbol <= 0x10FFFF {
                    return (symbol, 4);
                }
            }
            (0x110000 | b(0), 1)
        }

        /// `BrotliIsMostlyUTF8`. The bytes of a sequence are read from `pos + i` onwards without
        /// masking, as the C code does (the ring buffer's tail mirrors its start).
        fn is_mostly_utf8(
            data: &[u8],
            pos: usize,
            mask: usize,
            length: usize,
            min_fraction: f64,
        ) -> bool {
            let mut size_utf8 = 0usize;
            let mut i = 0usize;
            while i < length {
                let (symbol, bytes_read) = parse_as_utf8(data, (pos + i) & mask, length - i);
                i += bytes_read;
                if symbol < 0x110000 {
                    size_utf8 += bytes_read;
                }
            }
            size_utf8 as f64 > min_fraction * length as f64
        }

        // ---- literal_cost.c ----

        fn utf8_position(last: usize, c: usize, clamp: usize) -> usize {
            if c < 128 {
                0
            } else if c >= 192 {
                clamp.min(1)
            } else if last < 0xE0 {
                0
            } else {
                clamp.min(2)
            }
        }

        fn decide_multi_byte_stats_level(pos: usize, len: usize, mask: usize, data: &[u8]) -> usize {
            let mut counts = [0usize; 3];
            let mut max_utf8 = 1usize;
            let mut last_c = 0usize;
            for i in 0..len {
                let c = data[(pos + i) & mask] as usize;
                counts[utf8_position(last_c, c, 2)] += 1;
                last_c = c;
            }
            if counts[2] < 500 {
                max_utf8 = 1;
            }
            if counts[1] + counts[2] < 25 {
                max_utf8 = 0;
            }
            max_utf8
        }

        fn estimate_bit_costs_for_literals_utf8(
            pos: usize,
            len: usize,
            mask: usize,
            data: &[u8],
            cost: &mut [f32],
        ) {
            let max_utf8 = decide_multi_byte_stats_level(pos, len, mask, data);
            let window_half = 495usize;
            let in_window = window_half.min(len);
            let mut in_window_utf8 = [0usize; 3];
            let mut histogram = vec![0usize; 3 * 256];
            {
                let mut last_c = 0usize;
                let mut utf8_pos = 0usize;
                for i in 0..in_window {
                    let c = data[(pos + i) & mask] as usize;
                    histogram[256 * utf8_pos + c] += 1;
                    in_window_utf8[utf8_pos] += 1;
                    utf8_pos = utf8_position(last_c, c, max_utf8);
                    last_c = c;
                }
            }
            for i in 0..len {
                if i >= window_half {
                    let c = if i < window_half + 1 {
                        0
                    } else {
                        data[(pos + i - window_half - 1) & mask] as usize
                    };
                    let last_c = if i < window_half + 2 {
                        0
                    } else {
                        data[(pos + i - window_half - 2) & mask] as usize
                    };
                    let utf8_pos2 = utf8_position(last_c, c, max_utf8);
                    histogram[256 * utf8_pos2 + data[(pos + i - window_half) & mask] as usize] -= 1;
                    in_window_utf8[utf8_pos2] -= 1;
                }
                if i + window_half < len {
                    let c = data[(pos + i + window_half - 1) & mask] as usize;
                    let last_c = data[(pos + i + window_half - 2) & mask] as usize;
                    let utf8_pos2 = utf8_position(last_c, c, max_utf8);
                    histogram[256 * utf8_pos2 + data[(pos + i + window_half) & mask] as usize] += 1;
                    in_window_utf8[utf8_pos2] += 1;
                }
                {
                    let c = if i < 1 {
                        0
                    } else {
                        data[(pos + i - 1) & mask] as usize
                    };
                    let last_c = if i < 2 {
                        0
                    } else {
                        data[(pos + i - 2) & mask] as usize
                    };
                    let utf8_pos = utf8_position(last_c, c, max_utf8);
                    let masked_pos = (pos + i) & mask;
                    let mut histo = histogram[256 * utf8_pos + data[masked_pos] as usize];
                    const PROLOGUE_LENGTH: usize = 2000;
                    const MULTIPLIER: f64 = 0.35 / 2000.0;
                    if histo == 0 {
                        histo = 1;
                    }
                    let mut lit_cost = fast_log2(in_window_utf8[utf8_pos]) - fast_log2(histo);
                    lit_cost += 0.02905;
                    if lit_cost < 1.0 {
                        lit_cost *= 0.5;
                        lit_cost += 0.5;
                    }
                    if i < PROLOGUE_LENGTH {
                        lit_cost += 0.35 + MULTIPLIER * i as f64;
                    }
                    cost[i] = lit_cost as f32;
                }
            }
        }

        /// `BrotliEstimateBitCostsForLiterals`.
        fn estimate_bit_costs_for_literals(
            pos: usize,
            len: usize,
            mask: usize,
            data: &[u8],
            cost: &mut [f32],
        ) {
            if is_mostly_utf8(data, pos, mask, len, MIN_UTF8_RATIO) {
                estimate_bit_costs_for_literals_utf8(pos, len, mask, data, cost);
                return;
            }
            let window_half = 2000usize;
            let mut in_window = window_half.min(len);
            let mut histogram = [0usize; 256];
            for i in 0..in_window {
                histogram[data[(pos + i) & mask] as usize] += 1;
            }
            for i in 0..len {
                if i >= window_half {
                    histogram[data[(pos + i - window_half) & mask] as usize] -= 1;
                    in_window -= 1;
                }
                if i + window_half < len {
                    histogram[data[(pos + i + window_half) & mask] as usize] += 1;
                    in_window += 1;
                }
                let mut histo = histogram[data[(pos + i) & mask] as usize];
                if histo == 0 {
                    histo = 1;
                }
                let mut lit_cost = fast_log2(in_window) - fast_log2(histo);
                lit_cost += 0.029;
                if lit_cost < 1.0 {
                    lit_cost *= 0.5;
                    lit_cost += 0.5;
                }
                cost[i] = lit_cost as f32;
            }
        }

        // ---- H10: hash_to_binary_tree_inc.h ----

        const H10_BUCKET_BITS: u32 = 17;
        const H10_BUCKET_SIZE: usize = 1 << H10_BUCKET_BITS;
        const MAX_TREE_SEARCH_DEPTH: usize = 64;
        const MAX_TREE_COMP_LENGTH: usize = 128;
        const MAX_NUM_MATCHES_H10: usize = 128;

        #[derive(Clone, Copy, Default)]
        pub struct BackwardMatch {
            pub distance: u32,
            pub length_and_code: u32,
        }

        impl BackwardMatch {
            #[inline(always)]
            fn new(dist: usize, len: usize) -> Self {
                BackwardMatch {
                    distance: dist as u32,
                    length_and_code: (len << 5) as u32,
                }
            }
            #[inline(always)]
            fn new_dictionary(dist: usize, len: usize, len_code: usize) -> Self {
                BackwardMatch {
                    distance: dist as u32,
                    length_and_code: ((len << 5) | if len == len_code { 0 } else { len_code }) as u32,
                }
            }
            #[inline(always)]
            fn length(&self) -> usize {
                (self.length_and_code >> 5) as usize
            }
            #[inline(always)]
            fn length_code(&self) -> usize {
                let code = (self.length_and_code & 31) as usize;
                if code != 0 { code } else { self.length() }
            }
        }

        pub struct H10 {
            window_mask: usize,
            invalid_pos: u32,
            lgwin: i32,
            buckets: Vec<u32>,
            forest: Vec<u32>,
        }

        impl H10 {
            fn new(params: &Params) -> H10 {
                let window_mask = (1usize << params.lgwin) - 1;
                H10 {
                    window_mask,
                    invalid_pos: 0u32.wrapping_sub(window_mask as u32),
                    lgwin: params.lgwin,
                    buckets: vec![0u32; H10_BUCKET_SIZE],
                    forest: Vec::new(),
                }
            }

            #[inline(always)]
            fn hash_bytes(data: &[u8], at: usize) -> usize {
                (load32(data, at).wrapping_mul(HASH_MUL32) >> (32 - H10_BUCKET_BITS)) as usize
            }

            #[inline(always)]
            fn left_child_index(&self, pos: usize) -> usize {
                2 * (pos & self.window_mask)
            }

            #[inline(always)]
            fn right_child_index(&self, pos: usize) -> usize {
                2 * (pos & self.window_mask) + 1
            }

            /// `StoreAndFindMatches`. With `matches` set, appends the matches found and updates
            /// `best_len`.
            #[allow(clippy::too_many_arguments)]
            fn store_and_find_matches(
                &mut self,
                data: &[u8],
                cur_ix: usize,
                ring_buffer_mask: usize,
                max_length: usize,
                max_backward: usize,
                best_len: &mut usize,
                mut matches: Option<(&mut [BackwardMatch], &mut usize)>,
            ) {
                let cur_ix_masked = cur_ix & ring_buffer_mask;
                let max_comp_len = max_length.min(MAX_TREE_COMP_LENGTH);
                let should_reroot_tree = max_length >= MAX_TREE_COMP_LENGTH;
                let key = Self::hash_bytes(data, cur_ix_masked);
                let mut prev_ix = self.buckets[key] as usize;
                let mut node_left = self.left_child_index(cur_ix);
                let mut node_right = self.right_child_index(cur_ix);
                let mut best_len_left = 0usize;
                let mut best_len_right = 0usize;
                if should_reroot_tree {
                    self.buckets[key] = cur_ix as u32;
                }
                let mut depth_remaining = MAX_TREE_SEARCH_DEPTH;
                loop {
                    let backward = cur_ix.wrapping_sub(prev_ix);
                    let prev_ix_masked = prev_ix & ring_buffer_mask;
                    if backward == 0 || backward > max_backward || depth_remaining == 0 {
                        if should_reroot_tree {
                            self.forest[node_left] = self.invalid_pos;
                            self.forest[node_right] = self.invalid_pos;
                        }
                        break;
                    }
                    {
                        let cur_len = best_len_left.min(best_len_right);
                        let len = cur_len
                            + find_match_length_with_limit(
                                data,
                                cur_ix_masked + cur_len,
                                data,
                                prev_ix_masked + cur_len,
                                max_length - cur_len,
                            );
                        if let Some((ref mut out, ref mut n)) = matches {
                            if len > *best_len {
                                *best_len = len;
                                out[**n] = BackwardMatch::new(backward, len);
                                **n += 1;
                            }
                        }
                        if len >= max_comp_len {
                            if should_reroot_tree {
                                self.forest[node_left] = self.forest[self.left_child_index(prev_ix)];
                                self.forest[node_right] = self.forest[self.right_child_index(prev_ix)];
                            }
                            break;
                        }
                        if data[cur_ix_masked + len] > data[prev_ix_masked + len] {
                            best_len_left = len;
                            if should_reroot_tree {
                                self.forest[node_left] = prev_ix as u32;
                            }
                            node_left = self.right_child_index(prev_ix);
                            prev_ix = self.forest[node_left] as usize;
                        } else {
                            best_len_right = len;
                            if should_reroot_tree {
                                self.forest[node_right] = prev_ix as u32;
                            }
                            node_right = self.left_child_index(prev_ix);
                            prev_ix = self.forest[node_right] as usize;
                        }
                    }
                    depth_remaining -= 1;
                }
            }

            /// `FindAllMatches`.
            #[allow(clippy::too_many_arguments)]
            fn find_all_matches(
                &mut self,
                data: &[u8],
                ring_buffer_mask: usize,
                cur_ix: usize,
                max_length: usize,
                max_backward: usize,
                dictionary_distance: usize,
                params: &Params,
                matches: &mut [BackwardMatch],
            ) -> usize {
                let mut n = 0usize;
                let cur_ix_masked = cur_ix & ring_buffer_mask;
                let mut best_len = 1usize;
                let short_match_max_backward: usize = if params.quality != HQ_ZOPFLIFICATION_QUALITY {
                    16
                } else {
                    64
                };
                let mut stop = cur_ix.wrapping_sub(short_match_max_backward);
                let mut dict_matches = [INVALID_MATCH; MAX_STATIC_DICTIONARY_MATCH_LEN + 1];
                if cur_ix < short_match_max_backward {
                    stop = 0;
                }
                let mut i = cur_ix.wrapping_sub(1);
                while i > stop && best_len <= 2 {
                    let mut prev_ix = i;
                    let backward = cur_ix.wrapping_sub(prev_ix);
                    if backward > max_backward {
                        break;
                    }
                    prev_ix &= ring_buffer_mask;
                    if data[cur_ix_masked] != data[prev_ix]
                        || data[cur_ix_masked + 1] != data[prev_ix + 1]
                    {
                        i = i.wrapping_sub(1);
                        continue;
                    }
                    let len =
                        find_match_length_with_limit(data, prev_ix, data, cur_ix_masked, max_length);
                    if len > best_len {
                        best_len = len;
                        matches[n] = BackwardMatch::new(backward, len);
                        n += 1;
                    }
                    i = i.wrapping_sub(1);
                }
                if best_len < max_length {
                    self.store_and_find_matches(
                        data,
                        cur_ix,
                        ring_buffer_mask,
                        max_length,
                        max_backward,
                        &mut best_len,
                        Some((matches, &mut n)),
                    );
                }
                {
                    let minlen = 4usize.max(best_len + 1);
                    if find_all_static_dictionary_matches(
                        &data[cur_ix_masked..],
                        minlen,
                        max_length,
                        &mut dict_matches,
                    ) {
                        let maxlen = MAX_STATIC_DICTIONARY_MATCH_LEN.min(max_length);
                        for l in minlen..=maxlen {
                            let dict_id = dict_matches[l];
                            if dict_id < INVALID_MATCH {
                                let distance = dictionary_distance + (dict_id >> 5) as usize + 1;
                                if distance <= params.dist.max_distance {
                                    matches[n] = BackwardMatch::new_dictionary(
                                        distance,
                                        l,
                                        (dict_id & 31) as usize,
                                    );
                                    n += 1;
                                }
                            }
                        }
                    }
                }
                n
            }

            #[inline(always)]
            fn store_h10(&mut self, data: &[u8], mask: usize, ix: usize) {
                let max_backward = self.window_mask - WINDOW_GAP + 1;
                let mut unused = 0usize;
                self.store_and_find_matches(
                    data,
                    ix,
                    mask,
                    MAX_TREE_COMP_LENGTH,
                    max_backward,
                    &mut unused,
                    None,
                );
            }

            fn store_range_h10(&mut self, data: &[u8], mask: usize, ix_start: usize, ix_end: usize) {
                let mut i = ix_start;
                let mut j = ix_start;
                if ix_start + 63 <= ix_end {
                    i = ix_end - 63;
                }
                if ix_start + 512 <= i {
                    while j < i {
                        self.store_h10(data, mask, j);
                        j += 8;
                    }
                }
                while i < ix_end {
                    self.store_h10(data, mask, i);
                    i += 1;
                }
            }
        }

        impl Hasher for H10 {
            fn hash_type_length(&self) -> usize {
                4
            }
            fn store_lookahead(&self) -> usize {
                MAX_TREE_COMP_LENGTH
            }
            fn prepare(&mut self, one_shot: bool, input_size: usize, _data: &[u8]) {
                if self.forest.is_empty() {
                    let mut num_nodes = 1usize << self.lgwin;
                    if one_shot && input_size < num_nodes {
                        num_nodes = input_size;
                    }
                    self.forest = vec![0u32; 2 * num_nodes.max(1)];
                }
                for b in self.buckets.iter_mut() {
                    *b = self.invalid_pos;
                }
            }
            fn store(&mut self, data: &[u8], mask: usize, ix: usize) {
                self.store_h10(data, mask, ix);
            }
            fn store_range(&mut self, data: &[u8], mask: usize, ix_start: usize, ix_end: usize) {
                self.store_range_h10(data, mask, ix_start, ix_end);
            }
            fn stitch_to_previous_block(
                &mut self,
                num_bytes: usize,
                position: usize,
                ringbuffer: &[u8],
                ringbuffer_mask: usize,
            ) {
                if num_bytes >= 4 - 1 && position >= MAX_TREE_COMP_LENGTH {
                    let i_start = position - MAX_TREE_COMP_LENGTH + 1;
                    let i_end = position.min(i_start + num_bytes);
                    for i in i_start..i_end {
                        let max_backward = self.window_mask - (WINDOW_GAP - 1).max(position - i);
                        let mut unused = 0usize;
                        self.store_and_find_matches(
                            ringbuffer,
                            i,
                            ringbuffer_mask,
                            MAX_TREE_COMP_LENGTH,
                            max_backward,
                            &mut unused,
                            None,
                        );
                    }
                }
            }
            fn prepare_distance_cache(&self, _distance_cache: &mut [i32; 16]) {}
            fn find_longest_match(
                &mut self,
                _data: &[u8],
                _m: usize,
                _d: &[i32; 16],
                _c: usize,
                _l: usize,
                _b: usize,
                _dd: usize,
                _md: usize,
                _out: &mut SearchResult,
            ) {
                unreachable!()
            }
        }

        // ---- Zopfli: backward_references_hq.c ----

        const INFINITY_F32: f32 = 1.7e38;
        const MAX_EFFECTIVE_DISTANCE_ALPHABET_SIZE: usize = 544;
        const LONG_COPY_QUICK_STEP: usize = 16384;
        const MAX_ZOPFLI_LEN_QUALITY_10: usize = 150;
        const MAX_ZOPFLI_LEN_QUALITY_11: usize = 325;
        const DISTANCE_CACHE_INDEX: [usize; 16] = [0, 1, 2, 3, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1];
        const DISTANCE_CACHE_OFFSET: [i32; 16] = [0, 0, 0, 0, -1, 1, -2, 2, -3, 3, -1, 1, -2, 2, -3, 3];

        fn max_zopfli_len(params: &Params) -> usize {
            if params.quality <= 10 {
                MAX_ZOPFLI_LEN_QUALITY_10
            } else {
                MAX_ZOPFLI_LEN_QUALITY_11
            }
        }

        fn max_zopfli_candidates(params: &Params) -> usize {
            if params.quality <= 10 { 1 } else { 5 }
        }

        #[derive(Clone, Copy)]
        struct ZopfliNode {
            length: u32,
            distance: u32,
            dcode_insert_length: u32,
            /// The C union of `cost` (as f32 bits), `next` and `shortcut`.
            u: u32,
        }

        impl ZopfliNode {
            #[inline(always)]
            fn cost(&self) -> f32 {
                f32::from_bits(self.u)
            }
            #[inline(always)]
            fn set_cost(&mut self, c: f32) {
                self.u = c.to_bits();
            }
            #[inline(always)]
            fn copy_length(&self) -> u32 {
                self.length & 0x1FFFFFF
            }
            #[inline(always)]
            fn length_code(&self) -> u32 {
                let modifier = self.length >> 25;
                (self.copy_length() + 9).wrapping_sub(modifier)
            }
            #[inline(always)]
            fn copy_distance(&self) -> u32 {
                self.distance
            }
            #[inline(always)]
            fn distance_code(&self) -> u32 {
                let short_code = self.dcode_insert_length >> 27;
                if short_code == 0 {
                    self.copy_distance() + NUM_DISTANCE_SHORT_CODES - 1
                } else {
                    short_code - 1
                }
            }
            #[inline(always)]
            fn command_length(&self) -> u32 {
                self.copy_length() + (self.dcode_insert_length & 0x7FFFFFF)
            }
        }

        fn init_zopfli_nodes(nodes: &mut [ZopfliNode]) {
            let stub = ZopfliNode {
                length: 1,
                distance: 0,
                dcode_insert_length: 0,
                u: INFINITY_F32.to_bits(),
            };
            for n in nodes.iter_mut() {
                *n = stub;
            }
        }

        struct ZopfliCostModel {
            cost_cmd: [f32; NUM_COMMAND_SYMBOLS],
            cost_dist: Vec<f32>,
            distance_histogram_size: usize,
            literal_costs: Vec<f32>,
            min_cost_cmd: f32,
            num_bytes: usize,
        }

        fn set_cost(histogram: &[u32], literal_histogram: bool, cost: &mut [f32]) {
            let mut sum = 0usize;
            for &h in histogram {
                sum += h as usize;
            }
            let log2sum = fast_log2(sum) as f32;
            let mut missing_symbol_sum = sum;
            if !literal_histogram {
                for &h in histogram {
                    if h == 0 {
                        missing_symbol_sum += 1;
                    }
                }
            }
            let missing_symbol_cost = fast_log2(missing_symbol_sum) as f32 + 2.0f32;
            for (i, &h) in histogram.iter().enumerate() {
                if h == 0 {
                    cost[i] = missing_symbol_cost;
                    continue;
                }
                cost[i] = log2sum - fast_log2(h as usize) as f32;
                if cost[i] < 1.0 {
                    cost[i] = 1.0;
                }
            }
        }

        impl ZopfliCostModel {
            fn new(dist: &DistanceParams, num_bytes: usize) -> Self {
                ZopfliCostModel {
                    cost_cmd: [0.0; NUM_COMMAND_SYMBOLS],
                    cost_dist: vec![0.0f32; dist.alphabet_size_limit as usize],
                    distance_histogram_size: dist.alphabet_size_limit as usize,
                    literal_costs: vec![0.0f32; num_bytes + 2],
                    min_cost_cmd: 0.0,
                    num_bytes,
                }
            }

            fn set_from_commands(
                &mut self,
                position: usize,
                ringbuffer: &[u8],
                ringbuffer_mask: usize,
                commands: &[Command],
                last_insert_len: usize,
            ) {
                let mut histogram_literal = [0u32; NUM_LITERAL_SYMBOLS];
                let mut histogram_cmd = [0u32; NUM_COMMAND_SYMBOLS];
                let mut histogram_dist = [0u32; MAX_EFFECTIVE_DISTANCE_ALPHABET_SIZE];
                let mut cost_literal = [0.0f32; NUM_LITERAL_SYMBOLS];
                let mut pos = position - last_insert_len;
                let mut min_cost_cmd = INFINITY_F32;
                for c in commands {
                    let inslength = c.insert_len as usize;
                    let copylength = c.copy_len() as usize;
                    let distcode = (c.dist_prefix & 0x3FF) as usize;
                    let cmdcode = c.cmd_prefix as usize;
                    histogram_cmd[cmdcode] += 1;
                    if cmdcode >= 128 {
                        histogram_dist[distcode] += 1;
                    }
                    for j in 0..inslength {
                        histogram_literal[ringbuffer[(pos + j) & ringbuffer_mask] as usize] += 1;
                    }
                    pos += inslength + copylength;
                }
                set_cost(&histogram_literal, true, &mut cost_literal);
                set_cost(&histogram_cmd, false, &mut self.cost_cmd);
                set_cost(
                    &histogram_dist[..self.distance_histogram_size],
                    false,
                    &mut self.cost_dist,
                );
                for i in 0..NUM_COMMAND_SYMBOLS {
                    min_cost_cmd = if min_cost_cmd < self.cost_cmd[i] {
                        min_cost_cmd
                    } else {
                        self.cost_cmd[i]
                    };
                }
                self.min_cost_cmd = min_cost_cmd;
                {
                    let literal_costs = &mut self.literal_costs;
                    let mut literal_carry = 0.0f32;
                    literal_costs[0] = 0.0;
                    for i in 0..self.num_bytes {
                        literal_carry +=
                            cost_literal[ringbuffer[(position + i) & ringbuffer_mask] as usize];
                        literal_costs[i + 1] = literal_costs[i] + literal_carry;
                        literal_carry -= literal_costs[i + 1] - literal_costs[i];
                    }
                }
            }

            fn set_from_literal_costs(
                &mut self,
                position: usize,
                ringbuffer: &[u8],
                ringbuffer_mask: usize,
            ) {
                let num_bytes = self.num_bytes;
                estimate_bit_costs_for_literals(
                    position,
                    num_bytes,
                    ringbuffer_mask,
                    ringbuffer,
                    &mut self.literal_costs[1..],
                );
                let literal_costs = &mut self.literal_costs;
                let mut literal_carry = 0.0f32;
                literal_costs[0] = 0.0;
                for i in 0..num_bytes {
                    literal_carry += literal_costs[i + 1];
                    literal_costs[i + 1] = literal_costs[i] + literal_carry;
                    literal_carry -= literal_costs[i + 1] - literal_costs[i];
                }
                for i in 0..NUM_COMMAND_SYMBOLS {
                    self.cost_cmd[i] = fast_log2(11 + i) as f32;
                }
                for i in 0..self.distance_histogram_size {
                    self.cost_dist[i] = fast_log2(20 + i) as f32;
                }
                self.min_cost_cmd = fast_log2(11) as f32;
            }

            #[inline(always)]
            fn literal_costs(&self, from: usize, to: usize) -> f32 {
                self.literal_costs[to] - self.literal_costs[from]
            }
        }

        #[inline(always)]
        #[allow(clippy::too_many_arguments)]
        fn update_zopfli_node(
            nodes: &mut [ZopfliNode],
            pos: usize,
            start_pos: usize,
            len: usize,
            len_code: usize,
            dist: usize,
            short_code: usize,
            cost: f32,
        ) {
            let next = &mut nodes[pos + len];
            next.length = (len | ((len + 9 - len_code) << 25)) as u32;
            next.distance = dist as u32;
            next.dcode_insert_length = ((short_code << 27) | (pos - start_pos)) as u32;
            next.set_cost(cost);
        }

        #[derive(Clone, Copy, Default)]
        struct PosData {
            pos: usize,
            distance_cache: [i32; 4],
            costdiff: f32,
            cost: f32,
        }

        struct StartPosQueue {
            q: [PosData; 8],
            idx: usize,
        }

        impl StartPosQueue {
            fn new() -> Self {
                StartPosQueue {
                    q: [PosData::default(); 8],
                    idx: 0,
                }
            }
            #[inline(always)]
            fn size(&self) -> usize {
                self.idx.min(8)
            }
            fn push(&mut self, posdata: &PosData) {
                let mut offset = !self.idx & 7;
                self.idx += 1;
                let len = self.size();
                self.q[offset] = *posdata;
                for _ in 1..len {
                    if self.q[offset & 7].costdiff > self.q[(offset + 1) & 7].costdiff {
                        self.q.swap(offset & 7, (offset + 1) & 7);
                    }
                    offset += 1;
                }
            }
            #[inline(always)]
            fn at(&self, k: usize) -> &PosData {
                &self.q[k.wrapping_sub(self.idx) & 7]
            }
        }

        fn compute_minimum_copy_length(
            start_cost: f32,
            nodes: &[ZopfliNode],
            num_bytes: usize,
            pos: usize,
        ) -> usize {
            let mut min_cost = start_cost;
            let mut len = 2usize;
            let mut next_len_bucket = 4usize;
            let mut next_len_offset = 10usize;
            while pos + len <= num_bytes && nodes[pos + len].cost() <= min_cost {
                len += 1;
                if len == next_len_offset {
                    min_cost += 1.0f32;
                    next_len_offset += next_len_bucket;
                    next_len_bucket *= 2;
                }
            }
            len
        }

        fn compute_distance_shortcut(
            block_start: usize,
            pos: usize,
            max_backward_limit: usize,
            gap: usize,
            nodes: &[ZopfliNode],
        ) -> u32 {
            let c_len = nodes[pos].copy_length() as usize;
            let i_len = (nodes[pos].dcode_insert_length & 0x7FFFFFF) as usize;
            let dist = nodes[pos].copy_distance() as usize;
            if pos == 0 {
                0
            } else if dist + c_len <= block_start + pos + gap
                && dist <= max_backward_limit + gap
                && nodes[pos].distance_code() > 0
            {
                pos as u32
            } else {
                nodes[pos - c_len - i_len].u
            }
        }

        fn compute_distance_cache(
            pos: usize,
            starting_dist_cache: &[i32],
            nodes: &[ZopfliNode],
            dist_cache: &mut [i32; 4],
        ) {
            let mut idx = 0usize;
            let mut p = nodes[pos].u as usize;
            while idx < 4 && p > 0 {
                let i_len = (nodes[p].dcode_insert_length & 0x7FFFFFF) as usize;
                let c_len = nodes[p].copy_length() as usize;
                let dist = nodes[p].copy_distance();
                dist_cache[idx] = dist as i32;
                idx += 1;
                p = nodes[p - c_len - i_len].u as usize;
            }
            let mut k = 0;
            while idx < 4 {
                dist_cache[idx] = starting_dist_cache[k];
                k += 1;
                idx += 1;
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn evaluate_node(
            block_start: usize,
            pos: usize,
            max_backward_limit: usize,
            gap: usize,
            starting_dist_cache: &[i32],
            model: &ZopfliCostModel,
            queue: &mut StartPosQueue,
            nodes: &mut [ZopfliNode],
        ) {
            let node_cost = nodes[pos].cost();
            nodes[pos].u = compute_distance_shortcut(block_start, pos, max_backward_limit, gap, nodes);
            if node_cost <= model.literal_costs(0, pos) {
                let mut posdata = PosData {
                    pos,
                    cost: node_cost,
                    costdiff: node_cost - model.literal_costs(0, pos),
                    distance_cache: [0; 4],
                };
                compute_distance_cache(pos, starting_dist_cache, nodes, &mut posdata.distance_cache);
                queue.push(&posdata);
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn update_nodes(
            num_bytes: usize,
            block_start: usize,
            pos: usize,
            ringbuffer: &[u8],
            ringbuffer_mask: usize,
            params: &Params,
            max_backward_limit: usize,
            starting_dist_cache: &[i32],
            matches: &[BackwardMatch],
            model: &ZopfliCostModel,
            queue: &mut StartPosQueue,
            nodes: &mut [ZopfliNode],
        ) -> usize {
            let stream_offset = params.stream_offset;
            let cur_ix = block_start + pos;
            let cur_ix_masked = cur_ix & ringbuffer_mask;
            let max_distance = cur_ix.min(max_backward_limit);
            let dictionary_start = (cur_ix + stream_offset).min(max_backward_limit);
            let max_len = num_bytes - pos;
            let max_zopfli_len = max_zopfli_len(params);
            let max_iters = max_zopfli_candidates(params);
            let gap = 0usize;
            let mut result = 0usize;

            evaluate_node(
                block_start + stream_offset,
                pos,
                max_backward_limit,
                gap,
                starting_dist_cache,
                model,
                queue,
                nodes,
            );

            let min_len;
            {
                let posdata = queue.at(0);
                let min_cost =
                    posdata.cost + model.min_cost_cmd + model.literal_costs(posdata.pos, pos);
                min_len = compute_minimum_copy_length(min_cost, nodes, num_bytes, pos);
            }

            let mut k = 0usize;
            while k < max_iters && k < queue.size() {
                let posdata = *queue.at(k);
                let start = posdata.pos;
                let inscode = get_insert_length_code(pos - start);
                let start_costdiff = posdata.costdiff;
                let base_cost =
                    start_costdiff + INS_EXTRA[inscode as usize] as f32 + model.literal_costs(0, pos);
                let mut best_len = min_len - 1;
                let mut j = 0usize;
                while j < NUM_DISTANCE_SHORT_CODES as usize && best_len < max_len {
                    let idx = DISTANCE_CACHE_INDEX[j];
                    let backward = (posdata.distance_cache[idx].wrapping_add(DISTANCE_CACHE_OFFSET[j]))
                        as isize as usize;
                    let mut prev_ix = cur_ix.wrapping_sub(backward);
                    let continuation = ringbuffer[cur_ix_masked + best_len];
                    if cur_ix_masked + best_len > ringbuffer_mask {
                        break;
                    }
                    if backward > dictionary_start + gap {
                        j += 1;
                        continue;
                    }
                    let len;
                    if backward <= max_distance {
                        if prev_ix >= cur_ix {
                            j += 1;
                            continue;
                        }
                        prev_ix &= ringbuffer_mask;
                        if prev_ix + best_len > ringbuffer_mask
                            || continuation != ringbuffer[prev_ix + best_len]
                        {
                            j += 1;
                            continue;
                        }
                        len = find_match_length_with_limit(
                            ringbuffer,
                            prev_ix,
                            ringbuffer,
                            cur_ix_masked,
                            max_len,
                        );
                    } else {
                        j += 1;
                        continue;
                    }
                    {
                        let dist_cost = base_cost + model.cost_dist[j];
                        for l in best_len + 1..=len {
                            let copycode = get_copy_length_code(l);
                            let cmdcode = combine_length_codes(inscode, copycode, j == 0);
                            let cost = (if cmdcode < 128 { base_cost } else { dist_cost })
                                + COPY_EXTRA[copycode as usize] as f32
                                + model.cost_cmd[cmdcode as usize];
                            if cost < nodes[pos + l].cost() {
                                update_zopfli_node(nodes, pos, start, l, l, backward, j + 1, cost);
                                result = result.max(l);
                            }
                            best_len = l;
                        }
                    }
                    j += 1;
                }

                if k >= 2 {
                    k += 1;
                    continue;
                }

                {
                    let mut len = min_len;
                    for m in matches {
                        let dist = m.distance as usize;
                        let is_dictionary_match = dist > dictionary_start + gap;
                        let dist_code = dist + NUM_DISTANCE_SHORT_CODES as usize - 1;
                        let (dist_symbol, _distextra) = prefix_encode_copy_distance(
                            dist_code,
                            params.dist.num_direct_distance_codes as usize,
                            params.dist.distance_postfix_bits as usize,
                        );
                        let distnumextra = (dist_symbol >> 10) as u32;
                        let dist_cost = base_cost
                            + distnumextra as f32
                            + model.cost_dist[(dist_symbol & 0x3FF) as usize];
                        let max_match_len = m.length();
                        if len < max_match_len
                            && (is_dictionary_match || max_match_len > max_zopfli_len)
                        {
                            len = max_match_len;
                        }
                        while len <= max_match_len {
                            let len_code = if is_dictionary_match {
                                m.length_code()
                            } else {
                                len
                            };
                            let copycode = get_copy_length_code(len_code);
                            let cmdcode = combine_length_codes(inscode, copycode, false);
                            let cost = dist_cost
                                + COPY_EXTRA[copycode as usize] as f32
                                + model.cost_cmd[cmdcode as usize];
                            if cost < nodes[pos + len].cost() {
                                update_zopfli_node(nodes, pos, start, len, len_code, dist, 0, cost);
                                result = result.max(len);
                            }
                            len += 1;
                        }
                    }
                }
                k += 1;
            }
            result
        }

        fn compute_shortest_path_from_nodes(num_bytes: usize, nodes: &mut [ZopfliNode]) -> usize {
            let mut index = num_bytes;
            let mut num_commands = 0usize;
            while (nodes[index].dcode_insert_length & 0x7FFFFFF) == 0 && nodes[index].length == 1 {
                index -= 1;
            }
            nodes[index].u = u32::MAX;
            while index != 0 {
                let len = nodes[index].command_length() as usize;
                index -= len;
                nodes[index].u = len as u32;
                num_commands += 1;
            }
            num_commands
        }

        #[allow(clippy::too_many_arguments)]
        fn zopfli_create_commands(
            num_bytes: usize,
            block_start: usize,
            nodes: &[ZopfliNode],
            dist_cache: &mut [i32; 16],
            last_insert_len: &mut usize,
            params: &Params,
            commands: &mut Vec<Command>,
            num_literals: &mut usize,
        ) {
            let stream_offset = params.stream_offset;
            let max_backward_limit = max_backward_limit(params.lgwin);
            let mut pos = 0usize;
            let mut offset = nodes[0].u;
            let gap = 0usize;
            let mut i = 0usize;
            while offset != u32::MAX {
                let next = &nodes[pos + offset as usize];
                let copy_length = next.copy_length() as usize;
                let mut insert_length = (next.dcode_insert_length & 0x7FFFFFF) as usize;
                pos += insert_length;
                offset = next.u;
                if i == 0 {
                    insert_length += *last_insert_len;
                    *last_insert_len = 0;
                }
                {
                    let distance = next.copy_distance() as usize;
                    let len_code = next.length_code() as usize;
                    let dictionary_start = (block_start + pos + stream_offset).min(max_backward_limit);
                    let is_dictionary = distance > dictionary_start + gap;
                    let dist_code = next.distance_code() as usize;
                    commands.push(Command::new(
                        &params.dist,
                        insert_length,
                        copy_length,
                        len_code as i32 - copy_length as i32,
                        dist_code,
                    ));
                    if !is_dictionary && dist_code > 0 {
                        dist_cache[3] = dist_cache[2];
                        dist_cache[2] = dist_cache[1];
                        dist_cache[1] = dist_cache[0];
                        dist_cache[0] = distance as i32;
                    }
                }
                *num_literals += insert_length;
                pos += copy_length;
                i += 1;
            }
            *last_insert_len += num_bytes - pos;
        }

        #[allow(clippy::too_many_arguments)]
        fn zopfli_iterate(
            num_bytes: usize,
            position: usize,
            ringbuffer: &[u8],
            ringbuffer_mask: usize,
            params: &Params,
            gap: usize,
            dist_cache: &[i32],
            model: &ZopfliCostModel,
            num_matches: &[u32],
            matches: &[BackwardMatch],
            nodes: &mut [ZopfliNode],
        ) -> usize {
            let stream_offset = params.stream_offset;
            let max_backward_limit = max_backward_limit(params.lgwin);
            let max_zopfli_len = max_zopfli_len(params);
            let mut queue = StartPosQueue::new();
            let mut cur_match_pos = 0usize;
            nodes[0].length = 0;
            nodes[0].set_cost(0.0);
            let mut i = 0usize;
            while i + 3 < num_bytes {
                let nm = num_matches[i] as usize;
                let mut skip = update_nodes(
                    num_bytes,
                    position,
                    i,
                    ringbuffer,
                    ringbuffer_mask,
                    params,
                    max_backward_limit,
                    dist_cache,
                    &matches[cur_match_pos..cur_match_pos + nm],
                    model,
                    &mut queue,
                    nodes,
                );
                if skip < LONG_COPY_QUICK_STEP {
                    skip = 0;
                }
                cur_match_pos += nm;
                if nm == 1 && matches[cur_match_pos - 1].length() > max_zopfli_len {
                    skip = matches[cur_match_pos - 1].length().max(skip);
                }
                if skip > 1 {
                    skip -= 1;
                    while skip > 0 {
                        i += 1;
                        if i + 3 >= num_bytes {
                            break;
                        }
                        evaluate_node(
                            position + stream_offset,
                            i,
                            max_backward_limit,
                            gap,
                            dist_cache,
                            model,
                            &mut queue,
                            nodes,
                        );
                        cur_match_pos += num_matches[i] as usize;
                        skip -= 1;
                    }
                }
                i += 1;
            }
            compute_shortest_path_from_nodes(num_bytes, nodes)
        }

        #[allow(clippy::too_many_arguments)]
        fn zopfli_compute_shortest_path(
            num_bytes: usize,
            position: usize,
            ringbuffer: &[u8],
            ringbuffer_mask: usize,
            params: &Params,
            dist_cache: &[i32],
            hasher: &mut H10,
            nodes: &mut [ZopfliNode],
        ) -> usize {
            let stream_offset = params.stream_offset;
            let max_backward_limit = max_backward_limit(params.lgwin);
            let max_zopfli_len = max_zopfli_len(params);
            let mut queue = StartPosQueue::new();
            let mut matches = vec![BackwardMatch::default(); 2 * (MAX_NUM_MATCHES_H10 + 64)];
            let store_end = if num_bytes >= MAX_TREE_COMP_LENGTH {
                position + num_bytes - MAX_TREE_COMP_LENGTH + 1
            } else {
                position
            };
            let gap = 0usize;
            nodes[0].length = 0;
            nodes[0].set_cost(0.0);
            let mut model = ZopfliCostModel::new(&params.dist, num_bytes);
            model.set_from_literal_costs(position, ringbuffer, ringbuffer_mask);
            let mut i = 0usize;
            while i + 4 - 1 < num_bytes {
                let pos = position + i;
                let max_distance = pos.min(max_backward_limit);
                let dictionary_start = (pos + stream_offset).min(max_backward_limit);
                let mut num_matches = hasher.find_all_matches(
                    ringbuffer,
                    ringbuffer_mask,
                    pos,
                    num_bytes - i,
                    max_distance,
                    dictionary_start + gap,
                    params,
                    &mut matches,
                );
                if num_matches > 0 && matches[num_matches - 1].length() > max_zopfli_len {
                    matches[0] = matches[num_matches - 1];
                    num_matches = 1;
                }
                let mut skip = update_nodes(
                    num_bytes,
                    position,
                    i,
                    ringbuffer,
                    ringbuffer_mask,
                    params,
                    max_backward_limit,
                    dist_cache,
                    &matches[..num_matches],
                    &model,
                    &mut queue,
                    nodes,
                );
                if skip < LONG_COPY_QUICK_STEP {
                    skip = 0;
                }
                if num_matches == 1 && matches[0].length() > max_zopfli_len {
                    skip = matches[0].length().max(skip);
                }
                if skip > 1 {
                    hasher.store_range_h10(
                        ringbuffer,
                        ringbuffer_mask,
                        pos + 1,
                        (pos + skip).min(store_end),
                    );
                    skip -= 1;
                    while skip > 0 {
                        i += 1;
                        if i + 4 - 1 >= num_bytes {
                            break;
                        }
                        evaluate_node(
                            position + stream_offset,
                            i,
                            max_backward_limit,
                            gap,
                            dist_cache,
                            &model,
                            &mut queue,
                            nodes,
                        );
                        skip -= 1;
                    }
                }
                i += 1;
            }
            compute_shortest_path_from_nodes(num_bytes, nodes)
        }

        #[allow(clippy::too_many_arguments)]
        fn create_zopfli_backward_references(
            num_bytes: usize,
            position: usize,
            ringbuffer: &[u8],
            ringbuffer_mask: usize,
            _literal_context_mode: usize,
            params: &Params,
            hasher: &mut H10,
            dist_cache: &mut [i32; 16],
            last_insert_len: &mut usize,
            commands: &mut Vec<Command>,
            num_literals: &mut usize,
        ) {
            let mut nodes = vec![
                ZopfliNode {
                    length: 0,
                    distance: 0,
                    dcode_insert_length: 0,
                    u: 0
                };
                num_bytes + 1
            ];
            init_zopfli_nodes(&mut nodes);
            let dc = *dist_cache;
            zopfli_compute_shortest_path(
                num_bytes,
                position,
                ringbuffer,
                ringbuffer_mask,
                params,
                &dc[..],
                hasher,
                &mut nodes,
            );
            zopfli_create_commands(
                num_bytes,
                position,
                &nodes,
                dist_cache,
                last_insert_len,
                params,
                commands,
                num_literals,
            );
        }

        #[allow(clippy::too_many_arguments)]
        fn create_hq_zopfli_backward_references(
            num_bytes: usize,
            position: usize,
            ringbuffer: &[u8],
            ringbuffer_mask: usize,
            _literal_context_mode: usize,
            params: &Params,
            hasher: &mut H10,
            dist_cache: &mut [i32; 16],
            last_insert_len: &mut usize,
            commands: &mut Vec<Command>,
            num_literals: &mut usize,
        ) {
            let stream_offset = params.stream_offset;
            let max_backward_limit = max_backward_limit(params.lgwin);
            let mut num_matches = vec![0u32; num_bytes];
            let mut matches: Vec<BackwardMatch> = vec![BackwardMatch::default(); 4 * num_bytes];
            let store_end = if num_bytes >= MAX_TREE_COMP_LENGTH {
                position + num_bytes - MAX_TREE_COMP_LENGTH + 1
            } else {
                position
            };
            let mut cur_match_pos = 0usize;
            let gap = 0usize;
            let mut i = 0usize;
            while i + 4 - 1 < num_bytes {
                let pos = position + i;
                let max_distance = pos.min(max_backward_limit);
                let dictionary_start = (pos + stream_offset).min(max_backward_limit);
                let max_length = num_bytes - i;
                let needed = cur_match_pos + MAX_NUM_MATCHES_H10;
                if matches.len() < needed {
                    let mut new_size = if matches.is_empty() {
                        needed
                    } else {
                        matches.len()
                    };
                    while new_size < needed {
                        new_size *= 2;
                    }
                    matches.resize(new_size, BackwardMatch::default());
                }
                let num_found_matches = hasher.find_all_matches(
                    ringbuffer,
                    ringbuffer_mask,
                    pos,
                    max_length,
                    max_distance,
                    dictionary_start + gap,
                    params,
                    &mut matches[cur_match_pos..],
                );
                let cur_match_end = cur_match_pos + num_found_matches;
                num_matches[i] = num_found_matches as u32;
                if num_found_matches > 0 {
                    let match_len = matches[cur_match_end - 1].length();
                    if match_len > MAX_ZOPFLI_LEN_QUALITY_11 {
                        let skip = match_len - 1;
                        matches[cur_match_pos] = matches[cur_match_end - 1];
                        cur_match_pos += 1;
                        num_matches[i] = 1;
                        hasher.store_range_h10(
                            ringbuffer,
                            ringbuffer_mask,
                            pos + 1,
                            (pos + match_len).min(store_end),
                        );
                        for v in num_matches[i + 1..i + 1 + skip].iter_mut() {
                            *v = 0;
                        }
                        i += skip;
                    } else {
                        cur_match_pos = cur_match_end;
                    }
                }
                i += 1;
            }
            let orig_num_literals = *num_literals;
            let orig_last_insert_len = *last_insert_len;
            let mut orig_dist_cache = [0i32; 4];
            orig_dist_cache.copy_from_slice(&dist_cache[..4]);
            let orig_num_commands = commands.len();
            let mut nodes = vec![
                ZopfliNode {
                    length: 0,
                    distance: 0,
                    dcode_insert_length: 0,
                    u: 0
                };
                num_bytes + 1
            ];
            let mut model = ZopfliCostModel::new(&params.dist, num_bytes);
            for it in 0..2 {
                init_zopfli_nodes(&mut nodes);
                if it == 0 {
                    model.set_from_literal_costs(position, ringbuffer, ringbuffer_mask);
                } else {
                    model.set_from_commands(
                        position,
                        ringbuffer,
                        ringbuffer_mask,
                        &commands[orig_num_commands..],
                        orig_last_insert_len,
                    );
                }
                commands.truncate(orig_num_commands);
                *num_literals = orig_num_literals;
                *last_insert_len = orig_last_insert_len;
                dist_cache[..4].copy_from_slice(&orig_dist_cache);
                let dc = *dist_cache;
                zopfli_iterate(
                    num_bytes,
                    position,
                    ringbuffer,
                    ringbuffer_mask,
                    params,
                    gap,
                    &dc[..],
                    &model,
                    &num_matches,
                    &matches,
                    &mut nodes,
                );
                zopfli_create_commands(
                    num_bytes,
                    position,
                    &nodes,
                    dist_cache,
                    last_insert_len,
                    params,
                    commands,
                    num_literals,
                );
            }
        }

        // ---- bit_cost_inc.h ----

        /// `BrotliPopulationCost`.
        fn population_cost<const N: usize>(histogram: &Histogram<N>) -> f64 {
            const ONE_SYMBOL_HISTOGRAM_COST: f64 = 12.0;
            const TWO_SYMBOL_HISTOGRAM_COST: f64 = 20.0;
            const THREE_SYMBOL_HISTOGRAM_COST: f64 = 28.0;
            const FOUR_SYMBOL_HISTOGRAM_COST: f64 = 37.0;
            let mut count = 0usize;
            let mut s = [0usize; 5];
            let mut bits = 0.0f64;
            if histogram.total_count == 0 {
                return ONE_SYMBOL_HISTOGRAM_COST;
            }
            for i in 0..N {
                if histogram.data[i] > 0 {
                    s[count] = i;
                    count += 1;
                    if count > 4 {
                        break;
                    }
                }
            }
            if count == 1 {
                return ONE_SYMBOL_HISTOGRAM_COST;
            }
            if count == 2 {
                return TWO_SYMBOL_HISTOGRAM_COST + histogram.total_count as f64;
            }
            if count == 3 {
                let histo0 = histogram.data[s[0]];
                let histo1 = histogram.data[s[1]];
                let histo2 = histogram.data[s[2]];
                let histomax = histo0.max(histo1.max(histo2));
                return THREE_SYMBOL_HISTOGRAM_COST
                    + (2u32.wrapping_mul(histo0.wrapping_add(histo1).wrapping_add(histo2))) as f64
                    - histomax as f64;
            }
            if count == 4 {
                let mut histo = [0u32; 4];
                for i in 0..4 {
                    histo[i] = histogram.data[s[i]];
                }
                for i in 0..4 {
                    for j in i + 1..4 {
                        if histo[j] > histo[i] {
                            histo.swap(j, i);
                        }
                    }
                }
                let h23 = histo[2].wrapping_add(histo[3]);
                let histomax = h23.max(histo[0]);
                return FOUR_SYMBOL_HISTOGRAM_COST
                    + 3u32.wrapping_mul(h23) as f64
                    + 2u32.wrapping_mul(histo[0].wrapping_add(histo[1])) as f64
                    - histomax as f64;
            }
            {
                let mut max_depth = 1usize;
                let mut depth_histo = [0u32; CODE_LENGTH_CODES];
                let log2total = fast_log2(histogram.total_count);
                let mut i = 0usize;
                while i < N {
                    if histogram.data[i] > 0 {
                        let log2p = log2total - fast_log2(histogram.data[i] as usize);
                        let mut depth = (log2p + 0.5) as usize;
                        bits += histogram.data[i] as f64 * log2p;
                        if depth > 15 {
                            depth = 15;
                        }
                        if depth > max_depth {
                            max_depth = depth;
                        }
                        depth_histo[depth] += 1;
                        i += 1;
                    } else {
                        let mut reps = 1u32;
                        let mut k = i + 1;
                        while k < N && histogram.data[k] == 0 {
                            reps += 1;
                            k += 1;
                        }
                        i += reps as usize;
                        if i == N {
                            break;
                        }
                        if reps < 3 {
                            depth_histo[0] += reps;
                        } else {
                            reps -= 2;
                            while reps > 0 {
                                depth_histo[REPEAT_ZERO_CODE_LENGTH as usize] += 1;
                                bits += 3.0;
                                reps >>= 3;
                            }
                        }
                    }
                }
                bits += (18 + 2 * max_depth) as f64;
                bits += bits_entropy(&depth_histo);
            }
            bits
        }

        // ---- cluster_inc.h ----

        #[derive(Clone, Copy, Default)]
        struct HistogramPair {
            idx1: u32,
            idx2: u32,
            cost_combo: f64,
            cost_diff: f64,
        }

        #[inline(always)]
        fn histogram_pair_is_less(p1: &HistogramPair, p2: &HistogramPair) -> bool {
            if p1.cost_diff != p2.cost_diff {
                return p1.cost_diff > p2.cost_diff;
            }
            p1.idx2.wrapping_sub(p1.idx1) > p2.idx2.wrapping_sub(p2.idx1)
        }

        fn cluster_cost_diff(size_a: usize, size_b: usize) -> f64 {
            let size_c = size_a + size_b;
            size_a as f64 * fast_log2(size_a) + size_b as f64 * fast_log2(size_b)
                - size_c as f64 * fast_log2(size_c)
        }

        #[allow(clippy::too_many_arguments)]
        fn compare_and_push_to_queue<const N: usize>(
            out: &[Histogram<N>],
            tmp: &mut Histogram<N>,
            cluster_size: &[u32],
            mut idx1: u32,
            mut idx2: u32,
            max_num_pairs: usize,
            pairs: &mut [HistogramPair],
            num_pairs: &mut usize,
        ) {
            let mut is_good_pair = false;
            let mut p = HistogramPair::default();
            if idx1 == idx2 {
                return;
            }
            if idx2 < idx1 {
                ::std::mem::swap(&mut idx1, &mut idx2);
            }
            p.idx1 = idx1;
            p.idx2 = idx2;
            p.cost_diff = 0.5
                * cluster_cost_diff(
                    cluster_size[idx1 as usize] as usize,
                    cluster_size[idx2 as usize] as usize,
                );
            p.cost_diff -= out[idx1 as usize].bit_cost;
            p.cost_diff -= out[idx2 as usize].bit_cost;
            if out[idx1 as usize].total_count == 0 {
                p.cost_combo = out[idx2 as usize].bit_cost;
                is_good_pair = true;
            } else if out[idx2 as usize].total_count == 0 {
                p.cost_combo = out[idx1 as usize].bit_cost;
                is_good_pair = true;
            } else {
                let threshold = if *num_pairs == 0 {
                    1e99
                } else {
                    0.0f64.max(pairs[0].cost_diff)
                };
                tmp.clone_from(&out[idx1 as usize]);
                tmp.add_histogram(&out[idx2 as usize]);
                let cost_combo = population_cost(tmp);
                if cost_combo < threshold - p.cost_diff {
                    p.cost_combo = cost_combo;
                    is_good_pair = true;
                }
            }
            if is_good_pair {
                p.cost_diff += p.cost_combo;
                if *num_pairs > 0 && histogram_pair_is_less(&pairs[0], &p) {
                    if *num_pairs < max_num_pairs {
                        pairs[*num_pairs] = pairs[0];
                        *num_pairs += 1;
                    }
                    pairs[0] = p;
                } else if *num_pairs < max_num_pairs {
                    pairs[*num_pairs] = p;
                    *num_pairs += 1;
                }
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn histogram_combine<const N: usize>(
            out: &mut [Histogram<N>],
            tmp: &mut Histogram<N>,
            cluster_size: &mut [u32],
            symbols: &mut [u32],
            clusters: &mut [u32],
            pairs: &mut [HistogramPair],
            mut num_clusters: usize,
            symbols_size: usize,
            max_clusters: usize,
            max_num_pairs: usize,
        ) -> usize {
            let mut cost_diff_threshold = 0.0f64;
            let mut min_cluster_size = 1usize;
            let mut num_pairs = 0usize;
            for idx1 in 0..num_clusters {
                for idx2 in idx1 + 1..num_clusters {
                    compare_and_push_to_queue(
                        out,
                        tmp,
                        cluster_size,
                        clusters[idx1],
                        clusters[idx2],
                        max_num_pairs,
                        pairs,
                        &mut num_pairs,
                    );
                }
            }
            while num_clusters > min_cluster_size {
                if pairs[0].cost_diff >= cost_diff_threshold {
                    cost_diff_threshold = 1e99;
                    min_cluster_size = max_clusters;
                    continue;
                }
                let best_idx1 = pairs[0].idx1;
                let best_idx2 = pairs[0].idx2;
                {
                    let b2 = out[best_idx2 as usize].clone();
                    out[best_idx1 as usize].add_histogram(&b2);
                }
                out[best_idx1 as usize].bit_cost = pairs[0].cost_combo;
                cluster_size[best_idx1 as usize] += cluster_size[best_idx2 as usize];
                for s in symbols[..symbols_size].iter_mut() {
                    if *s == best_idx2 {
                        *s = best_idx1;
                    }
                }
                for i in 0..num_clusters {
                    if clusters[i] == best_idx2 {
                        clusters.copy_within(i + 1..num_clusters, i);
                        break;
                    }
                }
                num_clusters -= 1;
                {
                    let mut copy_to_idx = 0usize;
                    for i in 0..num_pairs {
                        let p = pairs[i];
                        if p.idx1 == best_idx1
                            || p.idx2 == best_idx1
                            || p.idx1 == best_idx2
                            || p.idx2 == best_idx2
                        {
                            continue;
                        }
                        if histogram_pair_is_less(&pairs[0], &p) {
                            let front = pairs[0];
                            pairs[0] = p;
                            pairs[copy_to_idx] = front;
                        } else {
                            pairs[copy_to_idx] = p;
                        }
                        copy_to_idx += 1;
                    }
                    num_pairs = copy_to_idx;
                }
                for i in 0..num_clusters {
                    compare_and_push_to_queue(
                        out,
                        tmp,
                        cluster_size,
                        best_idx1,
                        clusters[i],
                        max_num_pairs,
                        pairs,
                        &mut num_pairs,
                    );
                }
            }
            num_clusters
        }

        fn histogram_bit_cost_distance<const N: usize>(
            histogram: &Histogram<N>,
            candidate: &Histogram<N>,
            tmp: &mut Histogram<N>,
        ) -> f64 {
            if histogram.total_count == 0 {
                0.0
            } else {
                tmp.clone_from(histogram);
                tmp.add_histogram(candidate);
                population_cost(tmp) - candidate.bit_cost
            }
        }

        fn histogram_remap<const N: usize>(
            input: &[Histogram<N>],
            clusters: &[u32],
            out: &mut [Histogram<N>],
            tmp: &mut Histogram<N>,
            symbols: &mut [u32],
        ) {
            let in_size = input.len();
            for i in 0..in_size {
                let mut best_out = if i == 0 { symbols[0] } else { symbols[i - 1] };
                let mut best_bits =
                    histogram_bit_cost_distance(&input[i], &out[best_out as usize], tmp);
                for &c in clusters {
                    let cur_bits = histogram_bit_cost_distance(&input[i], &out[c as usize], tmp);
                    if cur_bits < best_bits {
                        best_bits = cur_bits;
                        best_out = c;
                    }
                }
                symbols[i] = best_out;
            }
            for &c in clusters {
                out[c as usize].clear();
            }
            for i in 0..in_size {
                out[symbols[i] as usize].add_histogram(&input[i]);
            }
        }

        fn histogram_reindex<const N: usize>(out: &mut [Histogram<N>], symbols: &mut [u32]) -> usize {
            let length = symbols.len();
            let mut new_index = vec![u32::MAX; length];
            let mut next_index = 0u32;
            for i in 0..length {
                if new_index[symbols[i] as usize] == u32::MAX {
                    new_index[symbols[i] as usize] = next_index;
                    next_index += 1;
                }
            }
            let mut tmp: Vec<Histogram<N>> = Vec::with_capacity(next_index as usize);
            next_index = 0;
            for i in 0..length {
                if new_index[symbols[i] as usize] == next_index {
                    tmp.push(out[symbols[i] as usize].clone());
                    next_index += 1;
                }
                symbols[i] = new_index[symbols[i] as usize];
            }
            for (i, h) in tmp.into_iter().enumerate() {
                out[i] = h;
            }
            next_index as usize
        }

        /// `BrotliClusterHistograms`: returns the clustered histograms; `histogram_symbols` gets the
        /// map from input histograms to them.
        fn cluster_histograms<const N: usize>(
            input: &[Histogram<N>],
            max_histograms: usize,
            histogram_symbols: &mut [u32],
        ) -> Vec<Histogram<N>> {
            let in_size = input.len();
            let mut cluster_size = vec![1u32; in_size];
            let mut clusters = vec![0u32; in_size];
            let mut num_clusters = 0usize;
            const MAX_INPUT_HISTOGRAMS: usize = 64;
            let pairs_capacity = MAX_INPUT_HISTOGRAMS * MAX_INPUT_HISTOGRAMS / 2;
            let mut pairs = vec![HistogramPair::default(); pairs_capacity + 1];
            let mut tmp = Histogram::<N>::new();
            let mut out: Vec<Histogram<N>> = Vec::with_capacity(in_size);
            for i in 0..in_size {
                let mut h = input[i].clone();
                h.bit_cost = population_cost(&input[i]);
                out.push(h);
                histogram_symbols[i] = i as u32;
            }
            let mut i = 0usize;
            while i < in_size {
                let num_to_combine = (in_size - i).min(MAX_INPUT_HISTOGRAMS);
                for j in 0..num_to_combine {
                    clusters[num_clusters + j] = (i + j) as u32;
                }
                let num_new_clusters = histogram_combine(
                    &mut out,
                    &mut tmp,
                    &mut cluster_size,
                    &mut histogram_symbols[i..],
                    &mut clusters[num_clusters..],
                    &mut pairs,
                    num_to_combine,
                    num_to_combine,
                    max_histograms,
                    pairs_capacity,
                );
                num_clusters += num_new_clusters;
                i += MAX_INPUT_HISTOGRAMS;
            }
            {
                let max_num_pairs = (64 * num_clusters).min((num_clusters / 2) * num_clusters);
                if pairs.len() < max_num_pairs + 1 {
                    pairs.resize(max_num_pairs + 1, HistogramPair::default());
                }
                num_clusters = histogram_combine(
                    &mut out,
                    &mut tmp,
                    &mut cluster_size,
                    histogram_symbols,
                    &mut clusters,
                    &mut pairs,
                    num_clusters,
                    in_size,
                    max_histograms,
                    max_num_pairs,
                );
            }
            histogram_remap(
                input,
                &clusters[..num_clusters],
                &mut out,
                &mut tmp,
                histogram_symbols,
            );
            let out_size = histogram_reindex(&mut out, &mut histogram_symbols[..in_size]);
            out.truncate(out_size);
            out
        }

        // ---- block_splitter.c, block_splitter_inc.h ----

        const MAX_LITERAL_HISTOGRAMS: usize = 100;
        const MAX_COMMAND_HISTOGRAMS: usize = 50;
        const LITERAL_BLOCK_SWITCH_COST: f64 = 28.1;
        const COMMAND_BLOCK_SWITCH_COST: f64 = 13.5;
        const DISTANCE_BLOCK_SWITCH_COST: f64 = 14.6;
        const LITERAL_STRIDE_LENGTH: usize = 70;
        const COMMAND_STRIDE_LENGTH: usize = 40;
        const DISTANCE_STRIDE_LENGTH: usize = 40;
        const SYMBOLS_PER_LITERAL_HISTOGRAM: usize = 544;
        const SYMBOLS_PER_COMMAND_HISTOGRAM: usize = 530;
        const SYMBOLS_PER_DISTANCE_HISTOGRAM: usize = 544;
        const MIN_LENGTH_FOR_BLOCK_SPLITTING: usize = 128;
        const ITER_MUL_FOR_REFINING: usize = 2;
        const MIN_ITERS_FOR_REFINING: usize = 100;
        const HISTOGRAMS_PER_BATCH: usize = 64;
        const CLUSTERS_PER_BATCH: usize = 16;

        #[inline(always)]
        fn my_rand(seed: &mut u32) -> u32 {
            *seed = seed.wrapping_mul(16807);
            *seed
        }

        #[inline(always)]
        fn bit_cost(count: usize) -> f64 {
            if count == 0 { -2.0 } else { fast_log2(count) }
        }

        #[inline(always)]
        fn histogram_add_vector<const N: usize, T: Copy + Into<usize>>(h: &mut Histogram<N>, p: &[T]) {
            h.total_count += p.len();
            for &v in p {
                h.data[v.into()] += 1;
            }
        }

        fn initial_entropy_codes<const N: usize, T: Copy + Into<usize>>(
            data: &[T],
            stride: usize,
            num_histograms: usize,
            histograms: &mut [Histogram<N>],
        ) {
            let length = data.len();
            let mut seed = 7u32;
            let block_length = length / num_histograms;
            for h in histograms[..num_histograms].iter_mut() {
                h.clear();
            }
            for i in 0..num_histograms {
                let mut pos = length * i / num_histograms;
                if i != 0 {
                    pos += my_rand(&mut seed) as usize % block_length;
                }
                if pos + stride >= length {
                    pos = length - stride - 1;
                }
                histogram_add_vector(&mut histograms[i], &data[pos..pos + stride]);
            }
        }

        fn random_sample<const N: usize, T: Copy + Into<usize>>(
            seed: &mut u32,
            data: &[T],
            mut stride: usize,
            sample: &mut Histogram<N>,
        ) {
            let length = data.len();
            let mut pos = 0usize;
            if stride >= length {
                stride = length;
            } else {
                pos = my_rand(seed) as usize % (length - stride + 1);
            }
            histogram_add_vector(sample, &data[pos..pos + stride]);
        }

        fn refine_entropy_codes<const N: usize, T: Copy + Into<usize>>(
            data: &[T],
            stride: usize,
            num_histograms: usize,
            histograms: &mut [Histogram<N>],
            tmp: &mut Histogram<N>,
        ) {
            let length = data.len();
            let mut iters = ITER_MUL_FOR_REFINING * length / stride + MIN_ITERS_FOR_REFINING;
            let mut seed = 7u32;
            iters = iters.div_ceil(num_histograms) * num_histograms;
            for iter in 0..iters {
                tmp.clear();
                random_sample(&mut seed, data, stride, tmp);
                histograms[iter % num_histograms].add_histogram(tmp);
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn find_blocks<const N: usize, T: Copy + Into<usize>>(
            data: &[T],
            block_switch_bitcost: f64,
            num_histograms: usize,
            histograms: &[Histogram<N>],
            insert_cost: &mut [f64],
            cost: &mut [f64],
            switch_signal: &mut [u8],
            block_id: &mut [u8],
        ) -> usize {
            let length = data.len();
            let alphabet_size = N;
            let bitmap_len = (num_histograms + 7) >> 3;
            let mut num_blocks = 1usize;
            if num_histograms <= 1 {
                for b in block_id[..length].iter_mut() {
                    *b = 0;
                }
                return 1;
            }
            for v in insert_cost[..alphabet_size * num_histograms].iter_mut() {
                *v = 0.0;
            }
            for i in 0..num_histograms {
                insert_cost[i] = fast_log2(histograms[i].total_count as u32 as usize);
            }
            let mut i = alphabet_size;
            while i != 0 {
                i -= 1;
                for j in 0..num_histograms {
                    insert_cost[i * num_histograms + j] =
                        insert_cost[j] - bit_cost(histograms[j].data[i] as usize);
                }
            }
            for v in cost[..num_histograms].iter_mut() {
                *v = 0.0;
            }
            for v in switch_signal[..length * bitmap_len].iter_mut() {
                *v = 0;
            }
            for byte_ix in 0..length {
                let ix = byte_ix * bitmap_len;
                let symbol: usize = data[byte_ix].into();
                let insert_cost_ix = symbol * num_histograms;
                let mut min_cost = 1e99f64;
                let mut block_switch_cost = block_switch_bitcost;
                const PROLOGUE_LENGTH: usize = 2000;
                const MULTIPLIER: f64 = 0.07 / 2000.0;
                for k in 0..num_histograms {
                    cost[k] += insert_cost[insert_cost_ix + k];
                    if cost[k] < min_cost {
                        min_cost = cost[k];
                        block_id[byte_ix] = k as u8;
                    }
                }
                if byte_ix < PROLOGUE_LENGTH {
                    block_switch_cost *= 0.77 + MULTIPLIER * byte_ix as f64;
                }
                for k in 0..num_histograms {
                    cost[k] -= min_cost;
                    if cost[k] >= block_switch_cost {
                        let mask = (1u32 << (k & 7)) as u8;
                        cost[k] = block_switch_cost;
                        switch_signal[ix + (k >> 3)] |= mask;
                    }
                }
            }
            let mut byte_ix = length - 1;
            {
                let mut ix = byte_ix * bitmap_len;
                let mut cur_id = block_id[byte_ix];
                while byte_ix > 0 {
                    let mask = (1u32 << (cur_id & 7)) as u8;
                    byte_ix -= 1;
                    ix -= bitmap_len;
                    if switch_signal[ix + (cur_id >> 3) as usize] & mask != 0
                        && cur_id != block_id[byte_ix]
                    {
                        cur_id = block_id[byte_ix];
                        num_blocks += 1;
                    }
                    block_id[byte_ix] = cur_id;
                }
            }
            num_blocks
        }

        fn remap_block_ids(block_ids: &mut [u8], new_id: &mut [u16], num_histograms: usize) -> usize {
            const INVALID_ID: u16 = 256;
            let mut next_id = 0u16;
            for v in new_id[..num_histograms].iter_mut() {
                *v = INVALID_ID;
            }
            for &b in block_ids.iter() {
                if new_id[b as usize] == INVALID_ID {
                    new_id[b as usize] = next_id;
                    next_id += 1;
                }
            }
            for b in block_ids.iter_mut() {
                *b = new_id[*b as usize] as u8;
            }
            next_id as usize
        }

        fn build_block_histograms<const N: usize, T: Copy + Into<usize>>(
            data: &[T],
            block_ids: &[u8],
            num_histograms: usize,
            histograms: &mut [Histogram<N>],
        ) {
            for h in histograms[..num_histograms].iter_mut() {
                h.clear();
            }
            for i in 0..data.len() {
                histograms[block_ids[i] as usize].add(data[i].into());
            }
        }

        fn cluster_blocks<const N: usize, T: Copy + Into<usize>>(
            data: &[T],
            num_blocks: usize,
            block_ids: &[u8],
            split: &mut BlockSplit,
        ) {
            let length = data.len();
            let mut histogram_symbols = vec![0u32; num_blocks];
            let expected_num_clusters = CLUSTERS_PER_BATCH * num_blocks.div_ceil(HISTOGRAMS_PER_BATCH);
            let mut all_histograms: Vec<Histogram<N>> = Vec::with_capacity(expected_num_clusters);
            let mut cluster_size: Vec<u32> = Vec::with_capacity(expected_num_clusters);
            let mut num_clusters = 0usize;
            let mut histograms: Vec<Histogram<N>> =
                vec![Histogram::new(); num_blocks.min(HISTOGRAMS_PER_BATCH)];
            let mut max_num_pairs = HISTOGRAMS_PER_BATCH * HISTOGRAMS_PER_BATCH / 2;
            let pairs_capacity = max_num_pairs + 1;
            let mut pairs = vec![HistogramPair::default(); pairs_capacity];
            let mut pos = 0usize;
            let mut sizes = [0u32; HISTOGRAMS_PER_BATCH];
            let mut new_clusters = [0u32; HISTOGRAMS_PER_BATCH];
            let mut symbols = [0u32; HISTOGRAMS_PER_BATCH];
            let mut remap = [0u32; HISTOGRAMS_PER_BATCH];
            let mut block_lengths = vec![0u32; num_blocks];
            let mut tmp = Histogram::<N>::new();
            let mut tmp1 = Histogram::<N>::new();
            {
                let mut block_idx = 0usize;
                for i in 0..length {
                    block_lengths[block_idx] += 1;
                    if i + 1 == length || block_ids[i] != block_ids[i + 1] {
                        block_idx += 1;
                    }
                }
            }
            let mut i = 0usize;
            while i < num_blocks {
                let num_to_combine = (num_blocks - i).min(HISTOGRAMS_PER_BATCH);
                for j in 0..num_to_combine {
                    let block_length = block_lengths[i + j] as usize;
                    histograms[j].clear();
                    for _ in 0..block_length {
                        histograms[j].add(data[pos].into());
                        pos += 1;
                    }
                    histograms[j].bit_cost = population_cost(&histograms[j]);
                    new_clusters[j] = j as u32;
                    symbols[j] = j as u32;
                    sizes[j] = 1;
                }
                let num_new_clusters = histogram_combine(
                    &mut histograms,
                    &mut tmp,
                    &mut sizes,
                    &mut symbols,
                    &mut new_clusters,
                    &mut pairs,
                    num_to_combine,
                    num_to_combine,
                    HISTOGRAMS_PER_BATCH,
                    max_num_pairs,
                );
                for j in 0..num_new_clusters {
                    all_histograms.push(histograms[new_clusters[j] as usize].clone());
                    cluster_size.push(sizes[new_clusters[j] as usize]);
                    remap[new_clusters[j] as usize] = j as u32;
                }
                for j in 0..num_to_combine {
                    histogram_symbols[i + j] = num_clusters as u32 + remap[symbols[j] as usize];
                }
                num_clusters += num_new_clusters;
                i += HISTOGRAMS_PER_BATCH;
            }
            drop(histograms);

            max_num_pairs = (64 * num_clusters).min((num_clusters / 2) * num_clusters);
            if pairs_capacity < max_num_pairs + 1 {
                pairs = vec![HistogramPair::default(); max_num_pairs + 1];
            }
            let mut clusters: Vec<u32> = (0..num_clusters as u32).collect();
            let num_final_clusters = histogram_combine(
                &mut all_histograms,
                &mut tmp,
                &mut cluster_size,
                &mut histogram_symbols,
                &mut clusters,
                &mut pairs,
                num_clusters,
                num_blocks,
                MAX_NUMBER_OF_BLOCK_TYPES,
                max_num_pairs,
            );
            let mut new_index = vec![u32::MAX; num_clusters];
            pos = 0;
            {
                let mut next_index = 0u32;
                for i in 0..num_blocks {
                    tmp.clear();
                    for _ in 0..block_lengths[i] {
                        tmp.add(data[pos].into());
                        pos += 1;
                    }
                    let mut best_out = if i == 0 {
                        histogram_symbols[0]
                    } else {
                        histogram_symbols[i - 1]
                    };
                    let mut best_bits = histogram_bit_cost_distance(
                        &tmp,
                        &all_histograms[best_out as usize],
                        &mut tmp1,
                    );
                    for j in 0..num_final_clusters {
                        let cur_bits = histogram_bit_cost_distance(
                            &tmp,
                            &all_histograms[clusters[j] as usize],
                            &mut tmp1,
                        );
                        if cur_bits < best_bits {
                            best_bits = cur_bits;
                            best_out = clusters[j];
                        }
                    }
                    histogram_symbols[i] = best_out;
                    if new_index[best_out as usize] == u32::MAX {
                        new_index[best_out as usize] = next_index;
                        next_index += 1;
                    }
                }
            }
            if split.types.len() < num_blocks {
                split.types.resize(num_blocks, 0);
            }
            if split.lengths.len() < num_blocks {
                split.lengths.resize(num_blocks, 0);
            }
            {
                let mut cur_length = 0u32;
                let mut block_idx = 0usize;
                let mut max_type = 0u8;
                for i in 0..num_blocks {
                    cur_length += block_lengths[i];
                    if i + 1 == num_blocks || histogram_symbols[i] != histogram_symbols[i + 1] {
                        let id = new_index[histogram_symbols[i] as usize] as u8;
                        split.types[block_idx] = id;
                        split.lengths[block_idx] = cur_length;
                        max_type = max_type.max(id);
                        cur_length = 0;
                        block_idx += 1;
                    }
                }
                split.num_blocks = block_idx;
                split.num_types = max_type as usize + 1;
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn split_byte_vector<const N: usize, T: Copy + Into<usize>>(
            data: &[T],
            symbols_per_histogram: usize,
            max_histograms: usize,
            sampling_stride_length: usize,
            block_switch_cost: f64,
            params: &Params,
            split: &mut BlockSplit,
        ) {
            let length = data.len();
            let data_size = N;
            let mut num_histograms = length / symbols_per_histogram + 1;
            if num_histograms > max_histograms {
                num_histograms = max_histograms;
            }
            if length == 0 {
                split.num_types = 1;
                return;
            }
            if length < MIN_LENGTH_FOR_BLOCK_SPLITTING {
                if split.types.len() < split.num_blocks + 1 {
                    split.types.resize(split.num_blocks + 1, 0);
                }
                if split.lengths.len() < split.num_blocks + 1 {
                    split.lengths.resize(split.num_blocks + 1, 0);
                }
                split.num_types = 1;
                split.types[split.num_blocks] = 0;
                split.lengths[split.num_blocks] = length as u32;
                split.num_blocks += 1;
                return;
            }
            let mut histograms: Vec<Histogram<N>> = vec![Histogram::new(); num_histograms];
            let mut tmp = Histogram::<N>::new();
            initial_entropy_codes(
                data,
                sampling_stride_length,
                num_histograms,
                &mut histograms,
            );
            refine_entropy_codes(
                data,
                sampling_stride_length,
                num_histograms,
                &mut histograms,
                &mut tmp,
            );
            {
                let mut block_ids = vec![0u8; length];
                let mut num_blocks = 0usize;
                let bitmaplen = (num_histograms + 7) >> 3;
                let mut insert_cost = vec![0.0f64; data_size * num_histograms];
                let mut cost = vec![0.0f64; num_histograms];
                let mut switch_signal = vec![0u8; length * bitmaplen];
                let mut new_id = vec![0u16; num_histograms];
                let iters = if params.quality < HQ_ZOPFLIFICATION_QUALITY {
                    3
                } else {
                    10
                };
                for _ in 0..iters {
                    num_blocks = find_blocks(
                        data,
                        block_switch_cost,
                        num_histograms,
                        &histograms,
                        &mut insert_cost,
                        &mut cost,
                        &mut switch_signal,
                        &mut block_ids,
                    );
                    num_histograms = remap_block_ids(&mut block_ids, &mut new_id, num_histograms);
                    build_block_histograms(data, &block_ids, num_histograms, &mut histograms);
                }
                drop(histograms);
                cluster_blocks::<N, T>(data, num_blocks, &block_ids, split);
            }
        }

        /// `BrotliSplitBlock`.
        fn split_block(
            cmds: &[Command],
            data: &[u8],
            pos: usize,
            mask: usize,
            params: &Params,
            literal_split: &mut BlockSplit,
            insert_and_copy_split: &mut BlockSplit,
            dist_split: &mut BlockSplit,
        ) {
            {
                let mut literals: Vec<u8> = Vec::new();
                let mut from_pos = pos & mask;
                for c in cmds {
                    let mut insert_len = c.insert_len as usize;
                    if from_pos + insert_len > mask {
                        let head_size = mask + 1 - from_pos;
                        literals.extend_from_slice(&data[from_pos..from_pos + head_size]);
                        from_pos = 0;
                        insert_len -= head_size;
                    }
                    if insert_len > 0 {
                        literals.extend_from_slice(&data[from_pos..from_pos + insert_len]);
                    }
                    from_pos = (from_pos + insert_len + c.copy_len() as usize) & mask;
                }
                split_byte_vector::<256, u8>(
                    &literals,
                    SYMBOLS_PER_LITERAL_HISTOGRAM,
                    MAX_LITERAL_HISTOGRAMS,
                    LITERAL_STRIDE_LENGTH,
                    LITERAL_BLOCK_SWITCH_COST,
                    params,
                    literal_split,
                );
            }
            {
                let insert_and_copy_codes: Vec<u16> = cmds.iter().map(|c| c.cmd_prefix).collect();
                split_byte_vector::<704, u16>(
                    &insert_and_copy_codes,
                    SYMBOLS_PER_COMMAND_HISTOGRAM,
                    MAX_COMMAND_HISTOGRAMS,
                    COMMAND_STRIDE_LENGTH,
                    COMMAND_BLOCK_SWITCH_COST,
                    params,
                    insert_and_copy_split,
                );
            }
            {
                let mut distance_prefixes: Vec<u16> = Vec::new();
                for c in cmds {
                    if c.copy_len() != 0 && c.cmd_prefix >= 128 {
                        distance_prefixes.push(c.dist_prefix & 0x3FF);
                    }
                }
                split_byte_vector::<NUM_HISTOGRAM_DISTANCE_SYMBOLS, u16>(
                    &distance_prefixes,
                    SYMBOLS_PER_DISTANCE_HISTOGRAM,
                    MAX_COMMAND_HISTOGRAMS,
                    DISTANCE_STRIDE_LENGTH,
                    DISTANCE_BLOCK_SWITCH_COST,
                    params,
                    dist_split,
                );
            }
        }

        // ---- histogram.c ----

        struct BlockSplitIterator<'a> {
            split: &'a BlockSplit,
            idx: usize,
            type_: usize,
            length: usize,
        }

        impl<'a> BlockSplitIterator<'a> {
            fn new(split: &'a BlockSplit) -> Self {
                BlockSplitIterator {
                    split,
                    idx: 0,
                    type_: 0,
                    length: split.lengths.first().copied().unwrap_or(0) as usize,
                }
            }
            #[inline(always)]
            fn next(&mut self) {
                if self.length == 0 {
                    self.idx += 1;
                    self.type_ = self.split.types[self.idx] as usize;
                    self.length = self.split.lengths[self.idx] as usize;
                }
                self.length -= 1;
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn build_histograms_with_context(
            cmds: &[Command],
            literal_split: &BlockSplit,
            insert_and_copy_split: &BlockSplit,
            dist_split: &BlockSplit,
            ringbuffer: &[u8],
            start_pos: usize,
            mask: usize,
            mut prev_byte: u8,
            mut prev_byte2: u8,
            context_mode: Option<usize>,
            literal_histograms: &mut [HistogramLiteral],
            insert_and_copy_histograms: &mut [HistogramCommand],
            copy_dist_histograms: &mut [HistogramDistance],
        ) {
            let mut pos = start_pos;
            let mut literal_it = BlockSplitIterator::new(literal_split);
            let mut insert_and_copy_it = BlockSplitIterator::new(insert_and_copy_split);
            let mut dist_it = BlockSplitIterator::new(dist_split);
            for cmd in cmds {
                insert_and_copy_it.next();
                insert_and_copy_histograms[insert_and_copy_it.type_].add(cmd.cmd_prefix as usize);
                for _ in 0..cmd.insert_len {
                    literal_it.next();
                    let mut context = literal_it.type_;
                    if let Some(mode) = context_mode {
                        context =
                            (context << LITERAL_CONTEXT_BITS) + context_of(prev_byte, prev_byte2, mode);
                    }
                    literal_histograms[context].add(ringbuffer[pos & mask] as usize);
                    prev_byte2 = prev_byte;
                    prev_byte = ringbuffer[pos & mask];
                    pos += 1;
                }
                pos += cmd.copy_len() as usize;
                if cmd.copy_len() != 0 {
                    prev_byte2 = ringbuffer[(pos - 2) & mask];
                    prev_byte = ringbuffer[(pos - 1) & mask];
                    if cmd.cmd_prefix >= 128 {
                        dist_it.next();
                        let context =
                            (dist_it.type_ << DISTANCE_CONTEXT_BITS) + cmd.distance_context() as usize;
                        copy_dist_histograms[context].add((cmd.dist_prefix & 0x3FF) as usize);
                    }
                }
            }
        }

        // ---- metablock.c: BrotliBuildMetaBlock ----

        fn recompute_distance_prefixes(
            cmds: &mut [Command],
            orig_params: &DistanceParams,
            new_params: &DistanceParams,
        ) {
            if orig_params.distance_postfix_bits == new_params.distance_postfix_bits
                && orig_params.num_direct_distance_codes == new_params.num_direct_distance_codes
            {
                return;
            }
            for cmd in cmds.iter_mut() {
                if cmd.copy_len() != 0 && cmd.cmd_prefix >= 128 {
                    let (p, e) = prefix_encode_copy_distance(
                        cmd.restore_distance_code(orig_params) as usize,
                        new_params.num_direct_distance_codes as usize,
                        new_params.distance_postfix_bits as usize,
                    );
                    cmd.dist_prefix = p;
                    cmd.dist_extra = e;
                }
            }
        }

        fn compute_distance_cost(
            cmds: &[Command],
            orig_params: &DistanceParams,
            new_params: &DistanceParams,
            tmp: &mut HistogramDistance,
        ) -> Option<f64> {
            let mut equal_params = false;
            let mut extra_bits = 0.0f64;
            tmp.clear();
            if orig_params.distance_postfix_bits == new_params.distance_postfix_bits
                && orig_params.num_direct_distance_codes == new_params.num_direct_distance_codes
            {
                equal_params = true;
            }
            for cmd in cmds {
                if cmd.copy_len() != 0 && cmd.cmd_prefix >= 128 {
                    let dist_prefix;
                    if equal_params {
                        dist_prefix = cmd.dist_prefix;
                    } else {
                        let distance = cmd.restore_distance_code(orig_params);
                        if distance as usize > new_params.max_distance {
                            return None;
                        }
                        let (p, _) = prefix_encode_copy_distance(
                            distance as usize,
                            new_params.num_direct_distance_codes as usize,
                            new_params.distance_postfix_bits as usize,
                        );
                        dist_prefix = p;
                    }
                    tmp.add((dist_prefix & 0x3FF) as usize);
                    extra_bits += (dist_prefix >> 10) as f64;
                }
            }
            Some(population_cost(tmp) + extra_bits)
        }

        #[allow(clippy::too_many_arguments)]
        fn build_meta_block(
            ringbuffer: &[u8],
            pos: usize,
            mask: usize,
            params: &mut Params,
            prev_byte: u8,
            prev_byte2: u8,
            cmds: &mut [Command],
            literal_context_mode: usize,
            mb: &mut MetaBlockSplit,
        ) {
            const MAX_NUMBER_OF_HISTOGRAMS: usize = 256;
            let mut ndirect_msb = 0u32;
            let mut check_orig = true;
            let mut best_dist_cost = 1e99f64;
            let orig_params = params.dist;
            let mut new_params = params.dist;
            let mut tmp = HistogramDistance::new();

            for npostfix in 0..=MAX_NPOSTFIX {
                while ndirect_msb < 16 {
                    let ndirect = ndirect_msb << npostfix;
                    init_distance_params(&mut new_params, npostfix, ndirect, params.large_window);
                    if npostfix == orig_params.distance_postfix_bits
                        && ndirect == orig_params.num_direct_distance_codes
                    {
                        check_orig = false;
                    }
                    let r = compute_distance_cost(cmds, &orig_params, &new_params, &mut tmp);
                    match r {
                        None => break,
                        Some(dist_cost) => {
                            if dist_cost > best_dist_cost {
                                break;
                            }
                            best_dist_cost = dist_cost;
                            params.dist = new_params;
                        }
                    }
                    ndirect_msb += 1;
                }
                if ndirect_msb > 0 {
                    ndirect_msb -= 1;
                }
                ndirect_msb /= 2;
            }
            if check_orig {
                let dist_cost =
                    compute_distance_cost(cmds, &orig_params, &orig_params, &mut tmp).unwrap();
                if dist_cost < best_dist_cost {
                    params.dist = orig_params;
                }
            }
            let new_dist = params.dist;
            recompute_distance_prefixes(cmds, &orig_params, &new_dist);

            split_block(
                cmds,
                ringbuffer,
                pos,
                mask,
                params,
                &mut mb.literal_split,
                &mut mb.command_split,
                &mut mb.distance_split,
            );

            let mut literal_context_multiplier = 1usize;
            let mut context_mode = None;
            if !params.disable_literal_context_modeling {
                literal_context_multiplier = 1 << LITERAL_CONTEXT_BITS;
                context_mode = Some(literal_context_mode);
            }

            let literal_histograms_size = mb.literal_split.num_types * literal_context_multiplier;
            let mut literal_histograms: Vec<HistogramLiteral> =
                vec![Histogram::new(); literal_histograms_size];
            let distance_histograms_size = mb.distance_split.num_types << DISTANCE_CONTEXT_BITS;
            let mut distance_histograms: Vec<HistogramDistance> =
                vec![Histogram::new(); distance_histograms_size];
            mb.command_histograms = vec![Histogram::new(); mb.command_split.num_types];

            build_histograms_with_context(
                cmds,
                &mb.literal_split,
                &mb.command_split,
                &mb.distance_split,
                ringbuffer,
                pos,
                mask,
                prev_byte,
                prev_byte2,
                context_mode,
                &mut literal_histograms,
                &mut mb.command_histograms,
                &mut distance_histograms,
            );

            let literal_context_map_size = mb.literal_split.num_types << LITERAL_CONTEXT_BITS;
            mb.literal_context_map = vec![0u32; literal_context_map_size];
            mb.literal_histograms = cluster_histograms(
                &literal_histograms,
                MAX_NUMBER_OF_HISTOGRAMS,
                &mut mb.literal_context_map,
            );

            if params.disable_literal_context_modeling {
                let mut i = mb.literal_split.num_types;
                while i != 0 {
                    i -= 1;
                    for j in 0..(1usize << LITERAL_CONTEXT_BITS) {
                        mb.literal_context_map[(i << LITERAL_CONTEXT_BITS) + j] =
                            mb.literal_context_map[i];
                    }
                }
            }

            let distance_context_map_size = mb.distance_split.num_types << DISTANCE_CONTEXT_BITS;
            mb.distance_context_map = vec![0u32; distance_context_map_size];
            mb.distance_histograms = cluster_histograms(
                &distance_histograms,
                MAX_NUMBER_OF_HISTOGRAMS,
                &mut mb.distance_context_map,
            );
        }
    }

    /// An encoder with the front end's packed parameters: the quality (0 to 11) in bits 0-3, the
    /// window (10 to 24) in bits 4-8, the block size (0, or 16 to 24) in bits 9-13, the mode in
    /// bits 14-15, the literal context modeling switch in bit 16, the postfix bits in bits 17-18
    /// and the direct distance codes in bits 19-25; and the size hint. The front end makes Node.js's
    /// values these (clamped where the encoder clamps them), so the encoder behaves as Node.js's.
    fn brotli_encoder_for(options: u32, size_hint: u32) -> brotli_encoder::Encoder {
        let mut encoder = brotli_encoder::Encoder::new();
        let params = [
            (brotli_encoder::PARAM_QUALITY, options & 15),
            (brotli_encoder::PARAM_LGWIN, (options >> 4) & 31),
            (brotli_encoder::PARAM_LGBLOCK, (options >> 9) & 31),
            (brotli_encoder::PARAM_MODE, (options >> 14) & 3),
            (brotli_encoder::PARAM_DISABLE_LITERAL_CONTEXT_MODELING, (options >> 16) & 1),
            (brotli_encoder::PARAM_NPOSTFIX, (options >> 17) & 3),
            (brotli_encoder::PARAM_NDIRECT, (options >> 19) & 127),
            (brotli_encoder::PARAM_LARGE_WINDOW, (options >> 26) & 1),
            (brotli_encoder::PARAM_SIZE_HINT, size_hint),
        ];
        for (key, value) in params {
            let accepted = encoder.set_parameter(key, value);
            debug_assert!(accepted, "parameters the front end checked");
        }
        encoder
    }

    /// One write of Node.js's Brotli stream (`brotli_encoder::write_passes`).
    fn brotli_write(
        encoder: &mut brotli_encoder::Encoder,
        offset: &mut usize,
        input: &[u8],
        op: u32,
        chunks: &mut ::std::collections::VecDeque<Vec<u8>>,
    ) -> usize {
        brotli_encoder::write_passes(encoder, offset, input, op, chunks)
            .expect("an encoder with parameters the front end checked")
    }

    /// `brotliCompressSync(data, options)`: one write that finishes the stream.
    pub fn brotli_compress(options: u32, size_hint: u32, input: &[u8]) -> Buffer {
        let mut encoder = brotli_encoder_for(options, size_hint);
        let mut chunks = ::std::collections::VecDeque::new();
        brotli_write(&mut encoder, &mut 0, input, brotli_encoder::OPERATION_FINISH, &mut chunks);
        buffer::from_bytes(chunks.into_iter().flatten().collect())
    }

    /// `brotliCompress`: Node.js writes the data to its stream (without flushing) and then
    /// finishes it with an empty write, each in passes; the bytes and the number of passes.
    pub fn brotli_compress_passes(options: u32, size_hint: u32, input: &[u8]) -> (Vec<u8>, usize) {
        let mut encoder = brotli_encoder_for(options, size_hint);
        let mut chunks = ::std::collections::VecDeque::new();
        let mut offset = 0;
        let process = brotli_encoder::OPERATION_PROCESS;
        let mut count = brotli_write(&mut encoder, &mut offset, input, process, &mut chunks);
        let finish = brotli_encoder::OPERATION_FINISH;
        count += brotli_write(&mut encoder, &mut offset, &[], finish, &mut chunks);
        (chunks.into_iter().flatten().collect(), count)
    }
    // @end-helper

    // @helper host_brotli_compress_callback
    /// `brotliCompress(data, options, callback)`.
    pub fn brotli_compress_callback(options: u32, size_hint: u32, input: &[u8], callback: Callback) {
        let (bytes, count) = brotli_compress_passes(options, size_hint, input);
        call_back((Ok(bytes), count), callback);
    }

    pub fn brotli_compress_callback_optional(
        options: u32,
        size_hint: u32,
        input: &[u8],
        callback: OptionalCallback,
    ) {
        let (bytes, count) = brotli_compress_passes(options, size_hint, input);
        call_back_optional((Ok(bytes), count), callback);
    }
    // @end-helper

    // @helper host_brotli_encoder
    /// The encoders of `CompressionStream('brotli')` (src/streams-runtime.ts), by number:
    /// Node.js's Brotli stream with default parameters. Each write encodes without flushing, the
    /// end of the input finishes the stream, both in passes that push a chunk each.
    struct BrotliStream {
        encoder: brotli_encoder::Encoder,
        offset: usize,
        chunks: ::std::collections::VecDeque<Vec<u8>>,
    }

    static BROTLI_STREAMS: ::std::sync::Mutex<::std::collections::BTreeMap<u64, BrotliStream>> =
        ::std::sync::Mutex::new(::std::collections::BTreeMap::new());
    static NEXT_BROTLI_STREAM: ::std::sync::atomic::AtomicU64 =
        ::std::sync::atomic::AtomicU64::new(1);

    fn brotli_streams()
    -> ::std::sync::MutexGuard<'static, ::std::collections::BTreeMap<u64, BrotliStream>> {
        BROTLI_STREAMS
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// A new encoder for `'brotli'` (format 3, the only one): quality 11 and a 22-bit window.
    pub fn brotli_encoder_open() -> f64 {
        let id = NEXT_BROTLI_STREAM.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
        let stream = BrotliStream {
            encoder: brotli_encoder_for(11 | (22 << 4), 0),
            offset: 0,
            chunks: ::std::collections::VecDeque::new(),
        };
        brotli_streams().insert(id, stream);
        id as f64
    }

    fn brotli_encoder_step(id: f64, input: &[u8], op: u32) -> f64 {
        let mut all = brotli_streams();
        let Some(stream) = all.get_mut(&(id as u64)) else {
            return 0.0;
        };
        brotli_write(&mut stream.encoder, &mut stream.offset, input, op, &mut stream.chunks);
        stream.chunks.len() as f64
    }

    /// One write: the number of chunks now queued.
    pub fn brotli_encoder_write(id: f64, input: &[u8]) -> f64 {
        brotli_encoder_step(id, input, brotli_encoder::OPERATION_PROCESS)
    }

    /// The end of the input: the number of chunks now queued.
    pub fn brotli_encoder_finish(id: f64) -> f64 {
        brotli_encoder_step(id, &[], brotli_encoder::OPERATION_FINISH)
    }

    /// The next queued chunk.
    pub fn brotli_encoder_chunk(id: f64) -> Vec<u8> {
        brotli_streams()
            .get_mut(&(id as u64))
            .and_then(|stream| stream.chunks.pop_front())
            .unwrap_or_default()
    }

    pub fn brotli_encoder_close(id: f64) {
        brotli_streams().remove(&(id as u64));
    }
    // @end-helper

    // @helper host_brotli_handle
    /// The handles of node:zlib's Brotli stream classes (`createBrotliCompress()`,
    /// `createBrotliDecompress()`; see src/node-streams-runtime.ts), by number: Node.js's
    /// `BrotliEncoderContext` and `BrotliDecoderContext`, called once per pass as the zlib
    /// handles are (`zlib_handle_write`). Modes 8 (decode) and 9 (encode). The encoder's bytes do
    /// not depend on how its output is taken, so it encodes a write at its first pass and hands
    /// the bytes out pass by pass.
    enum BrotliCoder {
        Decode(
            ::std::boxed::Box<
                ::brotli_decompressor::BrotliState<
                    ::brotli_decompressor::StandardAlloc,
                    ::brotli_decompressor::StandardAlloc,
                    ::brotli_decompressor::StandardAlloc,
                >,
            >,
        ),
        Encode {
            encoder: ::std::boxed::Box<brotli_encoder::Encoder>,
            pending: Vec<u8>,
            at: usize,
        },
    }

    struct BrotliHandle {
        coder: BrotliCoder,
        out: Vec<u8>,
        error: Option<Error>,
    }

    static BROTLI_HANDLES: ::std::sync::Mutex<::std::collections::BTreeMap<u64, BrotliHandle>> =
        ::std::sync::Mutex::new(::std::collections::BTreeMap::new());
    static NEXT_BROTLI_HANDLE: ::std::sync::atomic::AtomicU64 =
        ::std::sync::atomic::AtomicU64::new(1);

    fn brotli_handles()
    -> ::std::sync::MutexGuard<'static, ::std::collections::BTreeMap<u64, BrotliHandle>> {
        BROTLI_HANDLES
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// A handle for `mode`; the encoder takes the front end's packed parameters and size hint
    /// (see `brotli_encoder_for`).
    pub fn brotli_handle_open(mode: f64, options: f64, size_hint: f64) -> f64 {
        use ::brotli_decompressor::{BrotliState, StandardAlloc};
        let coder = if mode == 9.0 {
            BrotliCoder::Encode {
                encoder: ::std::boxed::Box::new(brotli_encoder_for(options as u32, size_hint as u32)),
                pending: Vec::new(),
                at: 0,
            }
        } else {
            BrotliCoder::Decode(::std::boxed::Box::new(BrotliState::new_strict(
                StandardAlloc::default(),
                StandardAlloc::default(),
                StandardAlloc::default(),
            )))
        };
        let id = NEXT_BROTLI_HANDLE.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
        let handle = BrotliHandle {
            coder,
            out: Vec::new(),
            error: None,
        };
        brotli_handles().insert(id, handle);
        id as f64
    }

    /// One pass (`flush`: Node.js's operation, 0 `BROTLI_OPERATION_PROCESS` or 2
    /// `BROTLI_OPERATION_FINISH`, plus 16 for a later pass of the same write): the input left, or
    /// -1 when the pass failed. A decoding error is `Decompression failed` with the decoder's
    /// code; a stream still waiting for input when it finishes `unexpected end of file`.
    pub fn brotli_handle_write(id: f64, flush: f64, input: &[u8], avail_out: f64) -> f64 {
        use ::brotli_decompressor::{BrotliDecompressStream, BrotliResult};
        let mut all = brotli_handles();
        let Some(handle) = all.get_mut(&(id as u64)) else {
            return -1.0;
        };
        let later = flush >= 16.0;
        let op = flush as u32 & 15;
        let avail_out = avail_out as usize;
        match &mut handle.coder {
            BrotliCoder::Encode {
                encoder,
                pending,
                at,
            } => {
                if !later {
                    pending.clear();
                    *at = 0;
                    encoder
                        .compress_stream(op, input, pending)
                        .then_some(())
                        .expect("an encoder with parameters the front end checked");
                }
                let have = avail_out.min(pending.len() - *at);
                handle.out = pending[*at..*at + have].to_vec();
                *at += have;
                0.0
            }
            BrotliCoder::Decode(state) => {
                let mut available_in = input.len();
                let mut input_offset = 0;
                let mut total_out = 0;
                let mut out = ::std::vec![0u8; avail_out];
                let mut available_out = avail_out;
                let mut output_offset = 0;
                let result = BrotliDecompressStream(
                    &mut available_in,
                    &mut input_offset,
                    input,
                    &mut available_out,
                    &mut output_offset,
                    &mut out,
                    &mut total_out,
                    state,
                );
                if let BrotliResult::ResultFailure = result {
                    let error = state.error_code;
                    let name = ::std::format!("{error:?}");
                    let code = ::std::format!(
                        "ERR_{}",
                        name.strip_prefix("BROTLI_DECODER").unwrap_or(&name)
                    );
                    handle.error = Some(coded_failure(
                        "Decompression failed",
                        f64::from(error as i32),
                        &code,
                    ));
                    return -1.0;
                }
                if op == brotli_encoder::OPERATION_FINISH
                    && matches!(result, BrotliResult::NeedsMoreInput)
                {
                    handle.error = Some(failure("unexpected end of file"));
                    return -1.0;
                }
                out.truncate(output_offset);
                handle.out = out;
                available_in as f64
            }
        }
    }

    /// The bytes the last pass produced.
    pub fn brotli_handle_output(id: f64) -> Vec<u8> {
        brotli_handles()
            .get_mut(&(id as u64))
            .map(|handle| ::std::mem::take(&mut handle.out))
            .unwrap_or_default()
    }

    /// The error of the last pass.
    pub fn brotli_handle_error(id: f64) -> Error {
        brotli_handles()
            .get_mut(&(id as u64))
            .and_then(|handle| handle.error.take())
            .unwrap_or_else(|| failure("Decompression failed"))
    }

    pub fn brotli_handle_close(id: f64) {
        brotli_handles().remove(&(id as u64));
    }
    // @end-helper

    // @helper host_zlib_deflate
    /// Node.js's zlib compressor: a port of the deflate in Node.js's bundled zlib, Chromium's fork
    /// of zlib 1.3.1 (`deps/zlib`, `process.versions.zlib` `1.3.1-e00f703`), so the compressed
    /// bytes are Node.js's. Chromium's changes that decide the output are its string hash (a
    /// multiplicative hash of four bytes, `insert_string.h`, with at least 15 hash bits) and the
    /// window fill that goes with it; the rest is zlib's `deflate.c` and `trees.c`, statement for
    /// statement (including its sliding window and the bytes past the input the match search
    /// reads). Node.js builds it without `DEFLATE_CHUNK_WRITE_64LE`, so the bit buffer is 16 bits.
    /// Checked against Node.js on generated inputs over every level, strategy, window and memory
    /// level (test/zlib-compress.test.mjs).
    pub mod deflater {
        // A statement-for-statement port of zlib's C (its index arithmetic, loops and casts kept
        // as they are, so it can be checked against the C line by line).
        #![allow(clippy::all, dead_code)]

        use ::std::vec::Vec;

        pub const Z_NO_FLUSH: i32 = 0;
        pub const Z_PARTIAL_FLUSH: i32 = 1;
        pub const Z_SYNC_FLUSH: i32 = 2;
        pub const Z_FULL_FLUSH: i32 = 3;
        pub const Z_FINISH: i32 = 4;
        pub const Z_BLOCK: i32 = 5;
        pub const Z_OK: i32 = 0;
        pub const Z_STREAM_END: i32 = 1;
        pub const Z_STREAM_ERROR: i32 = -2;
        pub const Z_BUF_ERROR: i32 = -5;
        const Z_FILTERED: i32 = 1;
        const Z_HUFFMAN_ONLY: i32 = 2;
        const Z_RLE: i32 = 3;
        const Z_FIXED: i32 = 4;

        const LENGTH_CODES: usize = 29;
        const LITERALS: usize = 256;
        const L_CODES: usize = LITERALS + 1 + LENGTH_CODES;
        const D_CODES: usize = 30;
        const BL_CODES: usize = 19;
        const HEAP_SIZE: usize = 2 * L_CODES + 1;
        const MAX_BITS: usize = 15;
        const MAX_BL_BITS: usize = 7;
        const END_BLOCK: usize = 256;
        const REP_3_6: usize = 16;
        const REPZ_3_10: usize = 17;
        const REPZ_11_138: usize = 18;
        const BUF_SIZE: i32 = 16;
        const STORED_BLOCK: i32 = 0;
        const STATIC_TREES: i32 = 1;
        const DYN_TREES: i32 = 2;
        const MIN_MATCH: usize = 3;
        const MAX_MATCH: usize = 258;
        const MIN_LOOKAHEAD: usize = MAX_MATCH + MIN_MATCH + 1;
        const WIN_INIT: usize = MAX_MATCH;
        const WINDOW_PADDING: usize = 8;
        const MAX_STORED: usize = 65535;
        const TOO_FAR: usize = 4096;
        const NIL: usize = 0;

        const INIT_STATE: i32 = 42;
        const GZIP_STATE: i32 = 57;
        const BUSY_STATE: i32 = 113;
        const FINISH_STATE: i32 = 666;

        /// zlib's gzip header names the system it was built for.
        #[cfg(windows)]
        const OS_CODE: u8 = 10;
        #[cfg(target_vendor = "apple")]
        const OS_CODE: u8 = 19;
        #[cfg(not(any(windows, target_vendor = "apple")))]
        const OS_CODE: u8 = 3;

        const EXTRA_LBITS: [i32; LENGTH_CODES] =
            [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
        const EXTRA_DBITS: [i32; D_CODES] =
            [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
        const EXTRA_BLBITS: [i32; BL_CODES] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 7];
        const BL_ORDER: [usize; BL_CODES] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

        /// good, lazy, nice, chain; levels 1 to 3 use `deflate_fast`, 4 to 9 `deflate_slow`.
        const CONFIGURATION: [(usize, usize, usize, usize); 10] = [
            (0, 0, 0, 0),
            (4, 4, 8, 4),
            (4, 5, 16, 8),
            (4, 6, 32, 32),
            (4, 4, 16, 16),
            (8, 16, 32, 32),
            (8, 16, 128, 128),
            (8, 32, 128, 256),
            (32, 128, 258, 1024),
            (32, 258, 258, 4096),
        ];

        /// A tree node: zlib's `ct_data`, whose frequency shares its field with the code and
        /// whose parent shares its field with the length.
        #[derive(Clone, Copy, Default)]
        struct Ct {
            fc: u16,
            dl: u16,
        }

        /// zlib's static tables (`tr_static_init`).
        struct Tables {
            static_ltree: [Ct; L_CODES + 2],
            static_dtree: [Ct; D_CODES],
            dist_code: [u8; 512],
            length_code: [u8; MAX_MATCH - MIN_MATCH + 1],
            base_length: [i32; LENGTH_CODES],
            base_dist: [i32; D_CODES],
        }

        fn bi_reverse(mut code: u32, mut len: i32) -> u32 {
            let mut res = 0u32;
            loop {
                res |= code & 1;
                code >>= 1;
                res <<= 1;
                len -= 1;
                if len <= 0 {
                    break;
                }
            }
            res >> 1
        }

        fn gen_codes(tree: &mut [Ct], max_code: i32, bl_count: &[u16; MAX_BITS + 1]) {
            let mut next_code = [0u16; MAX_BITS + 1];
            let mut code: u32 = 0;
            for bits in 1..=MAX_BITS {
                code = (code + u32::from(bl_count[bits - 1])) << 1;
                next_code[bits] = code as u16;
            }
            let mut n = 0i32;
            while n <= max_code {
                let len = tree[n as usize].dl as usize;
                if len != 0 {
                    tree[n as usize].fc = bi_reverse(u32::from(next_code[len]), len as i32) as u16;
                    next_code[len] = next_code[len].wrapping_add(1);
                }
                n += 1;
            }
        }

        impl Tables {
            fn new() -> Self {
                let mut t = Tables {
                    static_ltree: [Ct::default(); L_CODES + 2],
                    static_dtree: [Ct::default(); D_CODES],
                    dist_code: [0; 512],
                    length_code: [0; MAX_MATCH - MIN_MATCH + 1],
                    base_length: [0; LENGTH_CODES],
                    base_dist: [0; D_CODES],
                };
                let mut length = 0usize;
                let mut code = 0usize;
                while code < LENGTH_CODES - 1 {
                    t.base_length[code] = length as i32;
                    for _ in 0..(1 << EXTRA_LBITS[code]) {
                        t.length_code[length] = code as u8;
                        length += 1;
                    }
                    code += 1;
                }
                t.length_code[length - 1] = code as u8;
                let mut dist = 0usize;
                code = 0;
                while code < 16 {
                    t.base_dist[code] = dist as i32;
                    for _ in 0..(1 << EXTRA_DBITS[code]) {
                        t.dist_code[dist] = code as u8;
                        dist += 1;
                    }
                    code += 1;
                }
                dist >>= 7;
                while code < D_CODES {
                    t.base_dist[code] = (dist << 7) as i32;
                    for _ in 0..(1 << (EXTRA_DBITS[code] - 7)) {
                        t.dist_code[256 + dist] = code as u8;
                        dist += 1;
                    }
                    code += 1;
                }
                let mut bl_count = [0u16; MAX_BITS + 1];
                let mut n = 0;
                while n <= 143 {
                    t.static_ltree[n].dl = 8;
                    bl_count[8] += 1;
                    n += 1;
                }
                while n <= 255 {
                    t.static_ltree[n].dl = 9;
                    bl_count[9] += 1;
                    n += 1;
                }
                while n <= 279 {
                    t.static_ltree[n].dl = 7;
                    bl_count[7] += 1;
                    n += 1;
                }
                while n <= 287 {
                    t.static_ltree[n].dl = 8;
                    bl_count[8] += 1;
                    n += 1;
                }
                gen_codes(&mut t.static_ltree, (L_CODES + 1) as i32, &bl_count);
                for n in 0..D_CODES {
                    t.static_dtree[n].dl = 5;
                    t.static_dtree[n].fc = bi_reverse(n as u32, 5) as u16;
                }
                t
            }

            fn d_code(&self, dist: usize) -> usize {
                if dist < 256 {
                    self.dist_code[dist] as usize
                } else {
                    self.dist_code[256 + (dist >> 7)] as usize
                }
            }
        }

        /// Which tree a `tree_desc` describes.
        #[derive(Clone, Copy, PartialEq)]
        enum Which {
            L,
            D,
            Bl,
        }

        #[derive(PartialEq)]
        enum Block {
            NeedMore,
            BlockDone,
            FinishStarted,
            FinishDone,
        }

        /// The caller's buffers for one `deflate` call: zlib's `next_in`/`avail_in` and
        /// `next_out`/`avail_out`.
        pub struct Io<'a> {
            pub input: &'a [u8],
            pub next_in: usize,
            pub output: &'a mut [u8],
            pub next_out: usize,
        }

        impl Io<'_> {
            fn avail_in(&self) -> usize {
                self.input.len() - self.next_in
            }
            fn avail_out(&self) -> usize {
                self.output.len() - self.next_out
            }
        }

        fn adler32(adler: u32, buf: &[u8]) -> u32 {
            const BASE: u32 = 65521;
            let mut a = adler & 0xffff;
            let mut b = adler >> 16;
            for chunk in buf.chunks(5552) {
                for &byte in chunk {
                    a += u32::from(byte);
                    b += a;
                }
                a %= BASE;
                b %= BASE;
            }
            (b << 16) | a
        }

        fn crc32(crc: u32, buf: &[u8]) -> u32 {
            static TABLE: ::std::sync::OnceLock<[u32; 256]> = ::std::sync::OnceLock::new();
            let table = TABLE.get_or_init(|| {
                let mut table = [0u32; 256];
                for (n, entry) in table.iter_mut().enumerate() {
                    let mut c = n as u32;
                    for _ in 0..8 {
                        c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
                    }
                    *entry = c;
                }
                table
            });
            let mut c = !crc;
            for &byte in buf {
                c = table[((c ^ u32::from(byte)) & 0xff) as usize] ^ (c >> 8);
            }
            !c
        }

        pub struct Deflater {
            tables: Tables,
            status: i32,
            pending_buf: Vec<u8>,
            pending_buf_size: usize,
            pending_out: usize,
            pending: usize,
            wrap: i32,
            last_flush: i32,
            w_size: usize,
            w_bits: usize,
            w_mask: usize,
            window: Vec<u8>,
            window_size: usize,
            prev: Vec<u16>,
            head: Vec<u16>,
            ins_h: usize,
            hash_size: usize,
            hash_bits: usize,
            hash_mask: usize,
            block_start: isize,
            match_length: usize,
            prev_match: usize,
            match_available: bool,
            strstart: usize,
            match_start: usize,
            lookahead: usize,
            prev_length: usize,
            max_chain_length: usize,
            max_lazy_match: usize,
            level: i32,
            strategy: i32,
            good_match: usize,
            nice_match: usize,
            dyn_ltree: [Ct; HEAP_SIZE],
            dyn_dtree: [Ct; 2 * D_CODES + 1],
            bl_tree: [Ct; 2 * BL_CODES + 1],
            l_max_code: i32,
            d_max_code: i32,
            bl_max_code: i32,
            bl_count: [u16; MAX_BITS + 1],
            heap: [i32; 2 * L_CODES + 1],
            heap_len: usize,
            heap_max: usize,
            depth: [u8; 2 * L_CODES + 1],
            d_buf: Vec<u16>,
            l_buf: Vec<u8>,
            lit_bufsize: usize,
            sym_next: usize,
            sym_end: usize,
            opt_len: u64,
            static_len: u64,
            matches: u32,
            insert: usize,
            bi_buf: u16,
            bi_valid: i32,
            high_water: usize,
            /// `strm->adler`, `total_in`.
            pub adler: u32,
            pub total_in: u64,
        }

        impl Deflater {
            /// `deflateInit2`: `None` where zlib answers `Z_STREAM_ERROR`.
            pub fn new(level: i32, window_bits: i32, mem_level: i32, strategy: i32) -> Option<Box<Deflater>> {
                let mut level = level;
                let mut window_bits = window_bits;
                let mut wrap = 1;
                if level == -1 {
                    level = 6;
                }
                if window_bits < 0 {
                    wrap = 0;
                    if window_bits < -15 {
                        return None;
                    }
                    window_bits = -window_bits;
                } else if window_bits > 15 {
                    wrap = 2;
                    window_bits -= 16;
                }
                if mem_level < 1
                    || mem_level > 9
                    || window_bits < 8
                    || window_bits > 15
                    || level < 0
                    || level > 9
                    || strategy < 0
                    || strategy > Z_FIXED
                    || (window_bits == 8 && wrap != 1)
                {
                    return None;
                }
                if window_bits == 8 {
                    window_bits = 9;
                }
                let w_bits = window_bits as usize;
                let w_size = 1usize << w_bits;
                let mut hash_bits = mem_level as usize + 7;
                if hash_bits < 15 {
                    hash_bits = 15;
                }
                let hash_size = 1usize << hash_bits;
                let lit_bufsize = 1usize << (mem_level as usize + 6);
                let mut s = Box::new(Deflater {
                    tables: Tables::new(),
                    status: INIT_STATE,
                    pending_buf: ::std::vec![0; lit_bufsize * 5],
                    pending_buf_size: lit_bufsize * 4,
                    pending_out: 0,
                    pending: 0,
                    wrap,
                    last_flush: -2,
                    w_size,
                    w_bits,
                    w_mask: w_size - 1,
                    window: ::std::vec![0; (w_size + WINDOW_PADDING) * 2],
                    window_size: 2 * w_size,
                    prev: ::std::vec![0; w_size],
                    head: ::std::vec![0; hash_size],
                    ins_h: 0,
                    hash_size,
                    hash_bits,
                    hash_mask: hash_size - 1,
                    block_start: 0,
                    match_length: MIN_MATCH - 1,
                    prev_match: 0,
                    match_available: false,
                    strstart: 0,
                    match_start: 0,
                    lookahead: 0,
                    prev_length: MIN_MATCH - 1,
                    max_chain_length: CONFIGURATION[level as usize].3,
                    max_lazy_match: CONFIGURATION[level as usize].1,
                    level,
                    strategy,
                    good_match: CONFIGURATION[level as usize].0,
                    nice_match: CONFIGURATION[level as usize].2,
                    dyn_ltree: [Ct::default(); HEAP_SIZE],
                    dyn_dtree: [Ct::default(); 2 * D_CODES + 1],
                    bl_tree: [Ct::default(); 2 * BL_CODES + 1],
                    l_max_code: 0,
                    d_max_code: 0,
                    bl_max_code: 0,
                    bl_count: [0; MAX_BITS + 1],
                    heap: [0; 2 * L_CODES + 1],
                    heap_len: 0,
                    heap_max: 0,
                    depth: [0; 2 * L_CODES + 1],
                    d_buf: ::std::vec![0; lit_bufsize],
                    l_buf: ::std::vec![0; lit_bufsize],
                    lit_bufsize,
                    sym_next: 0,
                    sym_end: lit_bufsize - 1,
                    opt_len: 0,
                    static_len: 0,
                    matches: 0,
                    insert: 0,
                    bi_buf: 0,
                    bi_valid: 0,
                    high_water: 0,
                    adler: 0,
                    total_in: 0,
                });
                // deflateReset
                s.status = if s.wrap == 2 { GZIP_STATE } else { INIT_STATE };
                s.adler = if s.wrap == 2 { 0 } else { 1 };
                s.init_block();
                Some(s)
            }

            // ---- trees.c ----

            fn init_block(&mut self) {
                for n in 0..L_CODES {
                    self.dyn_ltree[n].fc = 0;
                }
                for n in 0..D_CODES {
                    self.dyn_dtree[n].fc = 0;
                }
                for n in 0..BL_CODES {
                    self.bl_tree[n].fc = 0;
                }
                self.dyn_ltree[END_BLOCK].fc = 1;
                self.opt_len = 0;
                self.static_len = 0;
                self.sym_next = 0;
                self.matches = 0;
            }

            fn put_byte(&mut self, c: u8) {
                self.pending_buf[self.pending] = c;
                self.pending += 1;
            }

            fn put_short(&mut self, w: u16) {
                self.put_byte((w & 0xff) as u8);
                self.put_byte((w >> 8) as u8);
            }

            fn put_short_msb(&mut self, b: u32) {
                self.put_byte((b >> 8) as u8);
                self.put_byte((b & 0xff) as u8);
            }

            fn send_bits(&mut self, value: i32, length: i32) {
                if self.bi_valid > BUF_SIZE - length {
                    let val = value;
                    self.bi_buf |= ((val as u16) as u32).wrapping_shl(self.bi_valid as u32) as u16;
                    let b = self.bi_buf;
                    self.put_short(b);
                    self.bi_buf = ((val as u16) as u32 >> (BUF_SIZE - self.bi_valid) as u32) as u16;
                    self.bi_valid += length - BUF_SIZE;
                } else {
                    self.bi_buf |= ((value as u16) as u32).wrapping_shl(self.bi_valid as u32) as u16;
                    self.bi_valid += length;
                }
            }

            fn bi_flush(&mut self) {
                if self.bi_valid == 16 {
                    let b = self.bi_buf;
                    self.put_short(b);
                    self.bi_buf = 0;
                    self.bi_valid = 0;
                } else if self.bi_valid >= 8 {
                    let b = self.bi_buf as u8;
                    self.put_byte(b);
                    self.bi_buf >>= 8;
                    self.bi_valid -= 8;
                }
            }

            fn bi_windup(&mut self) {
                if self.bi_valid > 8 {
                    let b = self.bi_buf;
                    self.put_short(b);
                } else if self.bi_valid > 0 {
                    let b = self.bi_buf as u8;
                    self.put_byte(b);
                }
                self.bi_buf = 0;
                self.bi_valid = 0;
            }

            fn tree(&mut self, which: Which) -> &mut [Ct] {
                match which {
                    Which::L => &mut self.dyn_ltree,
                    Which::D => &mut self.dyn_dtree,
                    Which::Bl => &mut self.bl_tree,
                }
            }

            fn tree_ref(&self, which: Which) -> &[Ct] {
                match which {
                    Which::L => &self.dyn_ltree,
                    Which::D => &self.dyn_dtree,
                    Which::Bl => &self.bl_tree,
                }
            }

            fn smaller(&self, which: Which, n: usize, m: usize) -> bool {
                let tree = self.tree_ref(which);
                tree[n].fc < tree[m].fc || (tree[n].fc == tree[m].fc && self.depth[n] <= self.depth[m])
            }

            fn pqdownheap(&mut self, which: Which, mut k: usize) {
                let v = self.heap[k];
                let mut j = k << 1;
                while j <= self.heap_len {
                    if j < self.heap_len && self.smaller(which, self.heap[j + 1] as usize, self.heap[j] as usize) {
                        j += 1;
                    }
                    if self.smaller(which, v as usize, self.heap[j] as usize) {
                        break;
                    }
                    self.heap[k] = self.heap[j];
                    k = j;
                    j <<= 1;
                }
                self.heap[k] = v;
            }

            fn gen_bitlen(&mut self, which: Which) {
                let max_code = match which {
                    Which::L => self.l_max_code,
                    Which::D => self.d_max_code,
                    Which::Bl => self.bl_max_code,
                };
                let (has_stree, extra, base, max_length): (bool, &'static [i32], usize, usize) = match which {
                    Which::L => (true, &EXTRA_LBITS, LITERALS + 1, MAX_BITS),
                    Which::D => (true, &EXTRA_DBITS, 0, MAX_BITS),
                    Which::Bl => (false, &EXTRA_BLBITS, 0, MAX_BL_BITS),
                };
                let mut overflow = 0i32;
                for bits in 0..=MAX_BITS {
                    self.bl_count[bits] = 0;
                }
                let root = self.heap[self.heap_max] as usize;
                self.tree(which)[root].dl = 0;
                let mut h = self.heap_max + 1;
                while h < HEAP_SIZE {
                    let n = self.heap[h] as usize;
                    let dad = self.tree(which)[n].dl as usize;
                    let mut bits = self.tree(which)[dad].dl as usize + 1;
                    if bits > max_length {
                        bits = max_length;
                        overflow += 1;
                    }
                    self.tree(which)[n].dl = bits as u16;
                    h += 1;
                    if n as i32 > max_code {
                        continue;
                    }
                    self.bl_count[bits] += 1;
                    let mut xbits = 0;
                    if n >= base {
                        xbits = extra[n - base];
                    }
                    let f = u64::from(self.tree(which)[n].fc);
                    self.opt_len = self.opt_len.wrapping_add(f * (bits as u64 + xbits as u64));
                    if has_stree {
                        let slen = match which {
                            Which::L => self.tables.static_ltree[n].dl,
                            _ => self.tables.static_dtree[n].dl,
                        };
                        self.static_len = self.static_len.wrapping_add(f * (u64::from(slen) + xbits as u64));
                    }
                }
                if overflow == 0 {
                    return;
                }
                loop {
                    let mut bits = max_length - 1;
                    while self.bl_count[bits] == 0 {
                        bits -= 1;
                    }
                    self.bl_count[bits] -= 1;
                    self.bl_count[bits + 1] += 2;
                    self.bl_count[max_length] -= 1;
                    overflow -= 2;
                    if overflow <= 0 {
                        break;
                    }
                }
                let mut h = HEAP_SIZE;
                let mut bits = max_length;
                while bits != 0 {
                    let mut n = self.bl_count[bits] as usize;
                    while n != 0 {
                        h -= 1;
                        let m = self.heap[h] as usize;
                        if m as i32 > max_code {
                            continue;
                        }
                        let len = self.tree(which)[m].dl as usize;
                        if len != bits {
                            let freq = u64::from(self.tree(which)[m].fc);
                            self.opt_len =
                                self.opt_len.wrapping_add((bits as u64).wrapping_sub(len as u64).wrapping_mul(freq));
                            self.tree(which)[m].dl = bits as u16;
                        }
                        n -= 1;
                    }
                    bits -= 1;
                }
            }

            fn build_tree(&mut self, which: Which) {
                let elems = match which {
                    Which::L => L_CODES,
                    Which::D => D_CODES,
                    Which::Bl => BL_CODES,
                };
                let mut max_code: i32 = -1;
                self.heap_len = 0;
                self.heap_max = HEAP_SIZE;
                for n in 0..elems {
                    if self.tree(which)[n].fc != 0 {
                        self.heap_len += 1;
                        self.heap[self.heap_len] = n as i32;
                        max_code = n as i32;
                        self.depth[n] = 0;
                    } else {
                        self.tree(which)[n].dl = 0;
                    }
                }
                while self.heap_len < 2 {
                    let node = if max_code < 2 {
                        max_code += 1;
                        max_code as usize
                    } else {
                        0
                    };
                    self.heap_len += 1;
                    self.heap[self.heap_len] = node as i32;
                    self.tree(which)[node].fc = 1;
                    self.depth[node] = 0;
                    self.opt_len = self.opt_len.wrapping_sub(1);
                    match which {
                        Which::L => {
                            self.static_len = self.static_len.wrapping_sub(u64::from(self.tables.static_ltree[node].dl))
                        }
                        Which::D => {
                            self.static_len = self.static_len.wrapping_sub(u64::from(self.tables.static_dtree[node].dl))
                        }
                        Which::Bl => {}
                    }
                }
                match which {
                    Which::L => self.l_max_code = max_code,
                    Which::D => self.d_max_code = max_code,
                    Which::Bl => self.bl_max_code = max_code,
                }
                let mut n = self.heap_len / 2;
                while n >= 1 {
                    self.pqdownheap(which, n);
                    n -= 1;
                }
                let mut node = elems;
                loop {
                    // pqremove
                    let n = self.heap[1] as usize;
                    self.heap[1] = self.heap[self.heap_len];
                    self.heap_len -= 1;
                    self.pqdownheap(which, 1);
                    let m = self.heap[1] as usize;
                    self.heap_max -= 1;
                    self.heap[self.heap_max] = n as i32;
                    self.heap_max -= 1;
                    self.heap[self.heap_max] = m as i32;
                    let sum = {
                        let t = self.tree(which);
                        t[n].fc.wrapping_add(t[m].fc)
                    };
                    self.tree(which)[node].fc = sum;
                    let dn = self.depth[n];
                    let dm = self.depth[m];
                    self.depth[node] = (if dn >= dm { dn } else { dm }).wrapping_add(1);
                    self.tree(which)[n].dl = node as u16;
                    self.tree(which)[m].dl = node as u16;
                    self.heap[1] = node as i32;
                    node += 1;
                    self.pqdownheap(which, 1);
                    if self.heap_len < 2 {
                        break;
                    }
                }
                self.heap_max -= 1;
                self.heap[self.heap_max] = self.heap[1];
                self.gen_bitlen(which);
                let bl_count = self.bl_count;
                gen_codes(self.tree(which), max_code, &bl_count);
            }

            fn scan_tree(&mut self, which: Which, max_code: i32) {
                let mut prevlen: i32 = -1;
                let mut nextlen = self.tree(which)[0].dl as i32;
                let mut count = 0;
                let mut max_count = 7;
                let mut min_count = 4;
                if nextlen == 0 {
                    max_count = 138;
                    min_count = 3;
                }
                self.tree(which)[(max_code + 1) as usize].dl = 0xffff;
                let mut n = 0;
                while n <= max_code {
                    let curlen = nextlen;
                    nextlen = self.tree(which)[(n + 1) as usize].dl as i32;
                    n += 1;
                    count += 1;
                    if count < max_count && curlen == nextlen {
                        continue;
                    } else if count < min_count {
                        self.bl_tree[curlen as usize].fc = self.bl_tree[curlen as usize].fc.wrapping_add(count as u16);
                    } else if curlen != 0 {
                        if curlen != prevlen {
                            self.bl_tree[curlen as usize].fc = self.bl_tree[curlen as usize].fc.wrapping_add(1);
                        }
                        self.bl_tree[REP_3_6].fc = self.bl_tree[REP_3_6].fc.wrapping_add(1);
                    } else if count <= 10 {
                        self.bl_tree[REPZ_3_10].fc = self.bl_tree[REPZ_3_10].fc.wrapping_add(1);
                    } else {
                        self.bl_tree[REPZ_11_138].fc = self.bl_tree[REPZ_11_138].fc.wrapping_add(1);
                    }
                    count = 0;
                    prevlen = curlen;
                    if nextlen == 0 {
                        max_count = 138;
                        min_count = 3;
                    } else if curlen == nextlen {
                        max_count = 6;
                        min_count = 3;
                    } else {
                        max_count = 7;
                        min_count = 4;
                    }
                }
            }

            fn send_code_bl(&mut self, c: usize) {
                let Ct { fc, dl } = self.bl_tree[c];
                self.send_bits(i32::from(fc), i32::from(dl));
            }

            fn send_tree(&mut self, which: Which, max_code: i32) {
                let mut prevlen: i32 = -1;
                let mut nextlen = self.tree(which)[0].dl as i32;
                let mut count = 0;
                let mut max_count = 7;
                let mut min_count = 4;
                if nextlen == 0 {
                    max_count = 138;
                    min_count = 3;
                }
                let mut n = 0;
                while n <= max_code {
                    let curlen = nextlen;
                    nextlen = self.tree(which)[(n + 1) as usize].dl as i32;
                    n += 1;
                    count += 1;
                    if count < max_count && curlen == nextlen {
                        continue;
                    } else if count < min_count {
                        loop {
                            self.send_code_bl(curlen as usize);
                            count -= 1;
                            if count == 0 {
                                break;
                            }
                        }
                    } else if curlen != 0 {
                        if curlen != prevlen {
                            self.send_code_bl(curlen as usize);
                            count -= 1;
                        }
                        self.send_code_bl(REP_3_6);
                        self.send_bits(count - 3, 2);
                    } else if count <= 10 {
                        self.send_code_bl(REPZ_3_10);
                        self.send_bits(count - 3, 3);
                    } else {
                        self.send_code_bl(REPZ_11_138);
                        self.send_bits(count - 11, 7);
                    }
                    count = 0;
                    prevlen = curlen;
                    if nextlen == 0 {
                        max_count = 138;
                        min_count = 3;
                    } else if curlen == nextlen {
                        max_count = 6;
                        min_count = 3;
                    } else {
                        max_count = 7;
                        min_count = 4;
                    }
                }
            }

            fn build_bl_tree(&mut self) -> usize {
                let l = self.l_max_code;
                let d = self.d_max_code;
                self.scan_tree(Which::L, l);
                self.scan_tree(Which::D, d);
                self.build_tree(Which::Bl);
                let mut max_blindex = BL_CODES - 1;
                while max_blindex >= 3 {
                    if self.bl_tree[BL_ORDER[max_blindex]].dl != 0 {
                        break;
                    }
                    max_blindex -= 1;
                }
                self.opt_len = self.opt_len.wrapping_add(3 * (max_blindex as u64 + 1) + 5 + 5 + 4);
                max_blindex
            }

            fn send_all_trees(&mut self, lcodes: i32, dcodes: i32, blcodes: i32) {
                self.send_bits(lcodes - 257, 5);
                self.send_bits(dcodes - 1, 5);
                self.send_bits(blcodes - 4, 4);
                for rank in 0..blcodes as usize {
                    let len = self.bl_tree[BL_ORDER[rank]].dl;
                    self.send_bits(i32::from(len), 3);
                }
                self.send_tree(Which::L, lcodes - 1);
                self.send_tree(Which::D, dcodes - 1);
            }

            /// `_tr_stored_block`: the block's bytes come from the window at `buf`.
            fn tr_stored_block(&mut self, buf: Option<usize>, stored_len: usize, last: i32) {
                self.send_bits((STORED_BLOCK << 1) + last, 3);
                self.bi_windup();
                self.put_short(stored_len as u16);
                self.put_short(!(stored_len as u16));
                if stored_len != 0 {
                    let from = buf.expect("a stored block's bytes");
                    let at = self.pending;
                    self.pending_buf[at..at + stored_len].copy_from_slice(&self.window[from..from + stored_len]);
                }
                self.pending += stored_len;
            }

            fn tr_align(&mut self) {
                self.send_bits(STATIC_TREES << 1, 3);
                let Ct { fc, dl } = self.tables.static_ltree[END_BLOCK];
                self.send_bits(i32::from(fc), i32::from(dl));
                self.bi_flush();
            }

            fn compress_block(&mut self, dynamic: bool) {
                let mut sx = 0usize;
                let code_of = |s: &Self, c: usize, lit: bool| -> (i32, i32) {
                    let ct = match (dynamic, lit) {
                        (true, true) => s.dyn_ltree[c],
                        (true, false) => s.dyn_dtree[c],
                        (false, true) => s.tables.static_ltree[c],
                        (false, false) => s.tables.static_dtree[c],
                    };
                    (i32::from(ct.fc), i32::from(ct.dl))
                };
                if self.sym_next != 0 {
                    loop {
                        let mut dist = self.d_buf[sx] as usize;
                        let mut lc = self.l_buf[sx] as i32;
                        sx += 1;
                        if dist == 0 {
                            let (c, l) = code_of(self, lc as usize, true);
                            self.send_bits(c, l);
                        } else {
                            let code = self.tables.length_code[lc as usize] as usize;
                            let (c, l) = code_of(self, code + LITERALS + 1, true);
                            self.send_bits(c, l);
                            let extra = EXTRA_LBITS[code];
                            if extra != 0 {
                                lc -= self.tables.base_length[code];
                                self.send_bits(lc, extra);
                            }
                            dist -= 1;
                            let code = self.tables.d_code(dist);
                            let (c, l) = code_of(self, code, false);
                            self.send_bits(c, l);
                            let extra = EXTRA_DBITS[code];
                            if extra != 0 {
                                dist = dist.wrapping_sub(self.tables.base_dist[code] as usize);
                                self.send_bits(dist as i32, extra);
                            }
                        }
                        if sx >= self.sym_next {
                            break;
                        }
                    }
                }
                let (c, l) = code_of(self, END_BLOCK, true);
                self.send_bits(c, l);
            }

            /// `_tr_flush_block`: `buf` is the block's start in the window, if it is there.
            fn tr_flush_block(&mut self, buf: Option<usize>, stored_len: usize, last: i32) {
                let mut opt_lenb: u64;
                let static_lenb: u64;
                let mut max_blindex = 0usize;
                if self.level > 0 {
                    self.build_tree(Which::L);
                    self.build_tree(Which::D);
                    max_blindex = self.build_bl_tree();
                    opt_lenb = (self.opt_len.wrapping_add(3 + 7)) >> 3;
                    static_lenb = (self.static_len.wrapping_add(3 + 7)) >> 3;
                    if static_lenb <= opt_lenb || self.strategy == Z_FIXED {
                        opt_lenb = static_lenb;
                    }
                } else {
                    opt_lenb = stored_len as u64 + 5;
                    static_lenb = opt_lenb;
                }
                if stored_len as u64 + 4 <= opt_lenb && buf.is_some() {
                    self.tr_stored_block(buf, stored_len, last);
                } else if static_lenb == opt_lenb {
                    self.send_bits((STATIC_TREES << 1) + last, 3);
                    self.compress_block(false);
                } else {
                    self.send_bits((DYN_TREES << 1) + last, 3);
                    let (l, d) = (self.l_max_code, self.d_max_code);
                    self.send_all_trees(l + 1, d + 1, max_blindex as i32 + 1);
                    self.compress_block(true);
                }
                self.init_block();
                if last != 0 {
                    self.bi_windup();
                }
            }

            fn tally_lit(&mut self, c: u8) -> bool {
                self.d_buf[self.sym_next] = 0;
                self.l_buf[self.sym_next] = c;
                self.sym_next += 1;
                self.dyn_ltree[c as usize].fc = self.dyn_ltree[c as usize].fc.wrapping_add(1);
                self.sym_next == self.sym_end
            }

            fn tally_dist(&mut self, distance: usize, length: usize) -> bool {
                let len = length as u8;
                let mut dist = distance as u16;
                self.d_buf[self.sym_next] = dist;
                self.l_buf[self.sym_next] = len;
                self.sym_next += 1;
                dist = dist.wrapping_sub(1);
                let lc = self.tables.length_code[len as usize] as usize + LITERALS + 1;
                self.dyn_ltree[lc].fc = self.dyn_ltree[lc].fc.wrapping_add(1);
                let dc = self.tables.d_code(dist as usize);
                self.dyn_dtree[dc].fc = self.dyn_dtree[dc].fc.wrapping_add(1);
                self.sym_next == self.sym_end
            }

            // ---- deflate.c ----

            fn max_dist(&self) -> usize {
                self.w_size - MIN_LOOKAHEAD
            }

            fn clear_hash(&mut self) {
                for h in self.head.iter_mut() {
                    *h = 0;
                }
            }

            fn slide_hash(&mut self) {
                let wsize = self.w_size;
                for h in self.head.iter_mut() {
                    let m = *h as usize;
                    *h = if m >= wsize { (m - wsize) as u16 } else { NIL as u16 };
                }
                for p in self.prev.iter_mut() {
                    let m = *p as usize;
                    *p = if m >= wsize { (m - wsize) as u16 } else { NIL as u16 };
                }
            }

            /// Chromium's `insert_string`.
            fn insert_string(&mut self, str: usize) -> usize {
                let w = &self.window;
                let value = u32::from_le_bytes([w[str], w[str + 1], w[str + 2], w[str + 3]]);
                self.ins_h = ((value.wrapping_mul(66521).wrapping_add(66521) >> 16) as usize) & self.hash_mask;
                let ret = self.head[self.ins_h];
                self.prev[str & self.w_mask] = ret;
                self.head[self.ins_h] = str as u16;
                ret as usize
            }

            fn checksum(&mut self, data: &[u8]) {
                if self.wrap == 2 {
                    self.adler = crc32(self.adler, data);
                } else if self.wrap == 1 {
                    self.adler = adler32(self.adler, data);
                }
            }

            /// `read_buf` into the window at `at`.
            fn read_buf_window(&mut self, io: &mut Io, at: usize, size: usize) -> usize {
                let mut len = io.avail_in();
                if len > size {
                    len = size;
                }
                if len == 0 {
                    return 0;
                }
                self.window[at..at + len].copy_from_slice(&io.input[io.next_in..io.next_in + len]);
                let data = &io.input[io.next_in..io.next_in + len];
                if self.wrap == 2 {
                    self.adler = crc32(self.adler, data);
                } else if self.wrap == 1 {
                    self.adler = adler32(self.adler, data);
                }
                io.next_in += len;
                self.total_in += len as u64;
                len
            }

            /// `read_buf` straight into the output at `next_out` (which it does not advance).
            fn read_buf_out(&mut self, io: &mut Io, size: usize) -> usize {
                let mut len = io.avail_in();
                if len > size {
                    len = size;
                }
                if len == 0 {
                    return 0;
                }
                let (from, to) = (io.next_in, io.next_out);
                io.output[to..to + len].copy_from_slice(&io.input[from..from + len]);
                let data = &io.input[from..from + len];
                if self.wrap == 2 {
                    self.adler = crc32(self.adler, data);
                } else if self.wrap == 1 {
                    self.adler = adler32(self.adler, data);
                }
                io.next_in += len;
                self.total_in += len as u64;
                len
            }

            fn fill_window(&mut self, io: &mut Io) {
                let wsize = self.w_size;
                loop {
                    let mut more = self.window_size - self.lookahead - self.strstart;
                    if self.strstart >= wsize + self.max_dist() {
                        let count = wsize - more;
                        self.window.copy_within(wsize..wsize + count, 0);
                        self.match_start = self.match_start.wrapping_sub(wsize);
                        self.strstart -= wsize;
                        self.block_start -= wsize as isize;
                        if self.insert > self.strstart {
                            self.insert = self.strstart;
                        }
                        self.slide_hash();
                        more += wsize;
                    }
                    if io.avail_in() == 0 {
                        break;
                    }
                    let at = self.strstart + self.lookahead;
                    let n = self.read_buf_window(io, at, more);
                    self.lookahead += n;
                    if self.lookahead + self.insert > MIN_MATCH {
                        let mut str = self.strstart - self.insert;
                        while self.insert != 0 {
                            self.insert_string(str);
                            str += 1;
                            self.insert -= 1;
                            if self.lookahead + self.insert <= MIN_MATCH {
                                break;
                            }
                        }
                    }
                    if !(self.lookahead < MIN_LOOKAHEAD && io.avail_in() != 0) {
                        break;
                    }
                }
                if self.high_water < self.window_size {
                    let curr = self.strstart + self.lookahead;
                    if self.high_water < curr {
                        let mut init = self.window_size - curr;
                        if init > WIN_INIT {
                            init = WIN_INIT;
                        }
                        for b in &mut self.window[curr..curr + init] {
                            *b = 0;
                        }
                        self.high_water = curr + init;
                    } else if self.high_water < curr + WIN_INIT {
                        let mut init = curr + WIN_INIT - self.high_water;
                        if init > self.window_size - self.high_water {
                            init = self.window_size - self.high_water;
                        }
                        let hw = self.high_water;
                        for b in &mut self.window[hw..hw + init] {
                            *b = 0;
                        }
                        self.high_water += init;
                    }
                }
            }

            fn flush_pending(&mut self, io: &mut Io) {
                self.bi_flush();
                let mut len = self.pending;
                if len > io.avail_out() {
                    len = io.avail_out();
                }
                if len == 0 {
                    return;
                }
                let to = io.next_out;
                io.output[to..to + len].copy_from_slice(&self.pending_buf[self.pending_out..self.pending_out + len]);
                io.next_out += len;
                self.pending_out += len;
                self.pending -= len;
                if self.pending == 0 {
                    self.pending_out = 0;
                }
            }

            /// `FLUSH_BLOCK_ONLY`.
            fn flush_block_only(&mut self, io: &mut Io, last: i32) {
                let buf = if self.block_start >= 0 { Some(self.block_start as usize) } else { None };
                let len = (self.strstart as isize - self.block_start) as usize;
                self.tr_flush_block(buf, len, last);
                self.block_start = self.strstart as isize;
                self.flush_pending(io);
            }

            fn longest_match(&mut self, mut cur_match: usize) -> usize {
                let mut chain_length = self.max_chain_length;
                let scan0 = self.strstart;
                let mut best_len = self.prev_length;
                let mut nice_match = self.nice_match;
                let limit = if self.strstart > self.max_dist() { self.strstart - self.max_dist() } else { NIL };
                let wmask = self.w_mask;
                let strend = self.strstart + MAX_MATCH;
                let w = &self.window;
                let mut scan_end1 = w[scan0 + best_len - 1];
                let mut scan_end = w[scan0 + best_len];
                if self.prev_length >= self.good_match {
                    chain_length >>= 2;
                }
                if nice_match > self.lookahead {
                    nice_match = self.lookahead;
                }
                loop {
                    let mut m = cur_match;
                    let skip = w[m + best_len] != scan_end
                        || w[m + best_len - 1] != scan_end1
                        || w[m] != w[scan0]
                        || {
                            m += 1;
                            w[m] != w[scan0 + 1]
                        };
                    if !skip {
                        let mut scan = scan0 + 2;
                        m += 1;
                        loop {
                            let mut stop = false;
                            for _ in 0..8 {
                                scan += 1;
                                m += 1;
                                if w[scan] != w[m] {
                                    stop = true;
                                    break;
                                }
                            }
                            if stop || scan >= strend {
                                break;
                            }
                        }
                        let len = MAX_MATCH - (strend - scan);
                        if len > best_len {
                            self.match_start = cur_match;
                            best_len = len;
                            if len >= nice_match {
                                break;
                            }
                            scan_end1 = w[scan0 + best_len - 1];
                            scan_end = w[scan0 + best_len];
                        }
                    }
                    cur_match = self.prev[cur_match & wmask] as usize;
                    if cur_match <= limit {
                        break;
                    }
                    chain_length -= 1;
                    if chain_length == 0 {
                        break;
                    }
                }
                if best_len <= self.lookahead {
                    best_len
                } else {
                    self.lookahead
                }
            }

            fn deflate_stored(&mut self, io: &mut Io, flush: i32) -> Block {
                let mut min_block = (self.pending_buf_size - 5).min(self.w_size);
                let mut len: usize;
                let mut left: usize;
                let mut have: usize;
                let mut last = 0;
                let mut used = io.avail_in();
                loop {
                    len = MAX_STORED;
                    have = ((self.bi_valid + 42) >> 3) as usize;
                    if io.avail_out() < have {
                        break;
                    }
                    have = io.avail_out() - have;
                    left = (self.strstart as isize - self.block_start) as usize;
                    if len > left + io.avail_in() {
                        len = left + io.avail_in();
                    }
                    if len > have {
                        len = have;
                    }
                    if len < min_block
                        && ((len == 0 && flush != Z_FINISH) || flush == Z_NO_FLUSH || len != left + io.avail_in())
                    {
                        break;
                    }
                    last = if flush == Z_FINISH && len == left + io.avail_in() { 1 } else { 0 };
                    self.tr_stored_block(None, 0, last);
                    let p = self.pending;
                    self.pending_buf[p - 4] = len as u8;
                    self.pending_buf[p - 3] = (len >> 8) as u8;
                    self.pending_buf[p - 2] = !(len as u8);
                    self.pending_buf[p - 1] = !((len >> 8) as u8);
                    self.flush_pending(io);
                    if left != 0 {
                        if left > len {
                            left = len;
                        }
                        let from = self.block_start as usize;
                        let to = io.next_out;
                        io.output[to..to + left].copy_from_slice(&self.window[from..from + left]);
                        io.next_out += left;
                        self.block_start += left as isize;
                        len -= left;
                    }
                    if len != 0 {
                        self.read_buf_out(io, len);
                        io.next_out += len;
                    }
                    if last != 0 {
                        break;
                    }
                }
                used -= io.avail_in();
                if used != 0 {
                    if used >= self.w_size {
                        self.matches = 2;
                        let from = io.next_in - self.w_size;
                        let wsize = self.w_size;
                        self.window[..wsize].copy_from_slice(&io.input[from..from + wsize]);
                        self.strstart = self.w_size;
                        self.insert = self.strstart;
                    } else {
                        if self.window_size - self.strstart <= used {
                            self.strstart -= self.w_size;
                            let (wsize, ss) = (self.w_size, self.strstart);
                            self.window.copy_within(wsize..wsize + ss, 0);
                            if self.matches < 2 {
                                self.matches += 1;
                            }
                            if self.insert > self.strstart {
                                self.insert = self.strstart;
                            }
                        }
                        let from = io.next_in - used;
                        let ss = self.strstart;
                        self.window[ss..ss + used].copy_from_slice(&io.input[from..from + used]);
                        self.strstart += used;
                        self.insert += used.min(self.w_size - self.insert);
                    }
                    self.block_start = self.strstart as isize;
                }
                if self.high_water < self.strstart {
                    self.high_water = self.strstart;
                }
                if last != 0 {
                    return Block::FinishDone;
                }
                if flush != Z_NO_FLUSH
                    && flush != Z_FINISH
                    && io.avail_in() == 0
                    && self.strstart as isize == self.block_start
                {
                    return Block::BlockDone;
                }
                have = self.window_size - self.strstart;
                if io.avail_in() > have && self.block_start >= self.w_size as isize {
                    self.block_start -= self.w_size as isize;
                    self.strstart -= self.w_size;
                    let (wsize, ss) = (self.w_size, self.strstart);
                    self.window.copy_within(wsize..wsize + ss, 0);
                    if self.matches < 2 {
                        self.matches += 1;
                    }
                    have += self.w_size;
                    if self.insert > self.strstart {
                        self.insert = self.strstart;
                    }
                }
                if have > io.avail_in() {
                    have = io.avail_in();
                }
                if have != 0 {
                    let at = self.strstart;
                    self.read_buf_window(io, at, have);
                    self.strstart += have;
                    self.insert += have.min(self.w_size - self.insert);
                }
                if self.high_water < self.strstart {
                    self.high_water = self.strstart;
                }
                have = ((self.bi_valid + 42) >> 3) as usize;
                have = (self.pending_buf_size - have).min(MAX_STORED);
                min_block = have.min(self.w_size);
                left = (self.strstart as isize - self.block_start) as usize;
                if left >= min_block
                    || ((left != 0 || flush == Z_FINISH) && flush != Z_NO_FLUSH && io.avail_in() == 0 && left <= have)
                {
                    len = left.min(have);
                    last = if flush == Z_FINISH && io.avail_in() == 0 && len == left { 1 } else { 0 };
                    let from = self.block_start as usize;
                    self.tr_stored_block(Some(from), len, last);
                    self.block_start += len as isize;
                    self.flush_pending(io);
                }
                if last != 0 {
                    Block::FinishStarted
                } else {
                    Block::NeedMore
                }
            }

            fn deflate_fast(&mut self, io: &mut Io, flush: i32) -> Block {
                loop {
                    if self.lookahead < MIN_LOOKAHEAD {
                        self.fill_window(io);
                        if self.lookahead < MIN_LOOKAHEAD && flush == Z_NO_FLUSH {
                            return Block::NeedMore;
                        }
                        if self.lookahead == 0 {
                            break;
                        }
                    }
                    let mut hash_head = NIL;
                    if self.lookahead >= MIN_MATCH {
                        hash_head = self.insert_string(self.strstart);
                    }
                    if hash_head != NIL && self.strstart.wrapping_sub(hash_head) <= self.max_dist() {
                        self.match_length = self.longest_match(hash_head);
                    }
                    let bflush;
                    if self.match_length >= MIN_MATCH {
                        bflush = self.tally_dist(self.strstart - self.match_start, self.match_length - MIN_MATCH);
                        self.lookahead -= self.match_length;
                        if self.match_length <= self.max_lazy_match && self.lookahead >= MIN_MATCH {
                            self.match_length -= 1;
                            loop {
                                self.strstart += 1;
                                self.insert_string(self.strstart);
                                self.match_length -= 1;
                                if self.match_length == 0 {
                                    break;
                                }
                            }
                            self.strstart += 1;
                        } else {
                            self.strstart += self.match_length;
                            self.match_length = 0;
                        }
                    } else {
                        let c = self.window[self.strstart];
                        bflush = self.tally_lit(c);
                        self.lookahead -= 1;
                        self.strstart += 1;
                    }
                    if bflush {
                        self.flush_block_only(io, 0);
                        if io.avail_out() == 0 {
                            return Block::NeedMore;
                        }
                    }
                }
                self.insert = if self.strstart < MIN_MATCH - 1 { self.strstart } else { MIN_MATCH - 1 };
                self.finish_block(io, flush)
            }

            /// The end shared by the block functions.
            fn finish_block(&mut self, io: &mut Io, flush: i32) -> Block {
                if flush == Z_FINISH {
                    self.flush_block_only(io, 1);
                    if io.avail_out() == 0 {
                        return Block::FinishStarted;
                    }
                    return Block::FinishDone;
                }
                if self.sym_next != 0 {
                    self.flush_block_only(io, 0);
                    if io.avail_out() == 0 {
                        return Block::NeedMore;
                    }
                }
                Block::BlockDone
            }

            fn deflate_slow(&mut self, io: &mut Io, flush: i32) -> Block {
                loop {
                    if self.lookahead < MIN_LOOKAHEAD {
                        self.fill_window(io);
                        if self.lookahead < MIN_LOOKAHEAD && flush == Z_NO_FLUSH {
                            return Block::NeedMore;
                        }
                        if self.lookahead == 0 {
                            break;
                        }
                    }
                    let mut hash_head = NIL;
                    if self.lookahead >= MIN_MATCH {
                        hash_head = self.insert_string(self.strstart);
                    }
                    self.prev_length = self.match_length;
                    self.prev_match = self.match_start;
                    self.match_length = MIN_MATCH - 1;
                    if hash_head != NIL
                        && self.prev_length < self.max_lazy_match
                        && self.strstart.wrapping_sub(hash_head) <= self.max_dist()
                    {
                        self.match_length = self.longest_match(hash_head);
                        if self.match_length <= 5
                            && (self.strategy == Z_FILTERED
                                || (self.match_length == MIN_MATCH
                                    && self.strstart.wrapping_sub(self.match_start) > TOO_FAR))
                        {
                            self.match_length = MIN_MATCH - 1;
                        }
                    }
                    if self.prev_length >= MIN_MATCH && self.match_length <= self.prev_length {
                        let max_insert = self.strstart + self.lookahead - MIN_MATCH;
                        let bflush =
                            self.tally_dist(self.strstart - 1 - self.prev_match, self.prev_length - MIN_MATCH);
                        self.lookahead -= self.prev_length - 1;
                        self.prev_length -= 2;
                        loop {
                            self.strstart += 1;
                            if self.strstart <= max_insert {
                                self.insert_string(self.strstart);
                            }
                            self.prev_length -= 1;
                            if self.prev_length == 0 {
                                break;
                            }
                        }
                        self.match_available = false;
                        self.match_length = MIN_MATCH - 1;
                        self.strstart += 1;
                        if bflush {
                            self.flush_block_only(io, 0);
                            if io.avail_out() == 0 {
                                return Block::NeedMore;
                            }
                        }
                    } else if self.match_available {
                        let c = self.window[self.strstart - 1];
                        let bflush = self.tally_lit(c);
                        if bflush {
                            self.flush_block_only(io, 0);
                        }
                        self.strstart += 1;
                        self.lookahead -= 1;
                        if io.avail_out() == 0 {
                            return Block::NeedMore;
                        }
                    } else {
                        self.match_available = true;
                        self.strstart += 1;
                        self.lookahead -= 1;
                    }
                }
                if self.match_available {
                    let c = self.window[self.strstart - 1];
                    self.tally_lit(c);
                    self.match_available = false;
                }
                self.insert = if self.strstart < MIN_MATCH - 1 { self.strstart } else { MIN_MATCH - 1 };
                self.finish_block(io, flush)
            }

            fn deflate_rle(&mut self, io: &mut Io, flush: i32) -> Block {
                loop {
                    if self.lookahead <= MAX_MATCH {
                        self.fill_window(io);
                        if self.lookahead <= MAX_MATCH && flush == Z_NO_FLUSH {
                            return Block::NeedMore;
                        }
                        if self.lookahead == 0 {
                            break;
                        }
                    }
                    self.match_length = 0;
                    if self.lookahead >= MIN_MATCH && self.strstart > 0 {
                        let w = &self.window;
                        let mut scan = self.strstart - 1;
                        let prev = w[scan];
                        if prev == w[scan + 1] && prev == w[scan + 2] && prev == w[scan + 3] {
                            scan += 3;
                            let strend = self.strstart + MAX_MATCH;
                            loop {
                                let mut stop = false;
                                for _ in 0..8 {
                                    scan += 1;
                                    if prev != w[scan] {
                                        stop = true;
                                        break;
                                    }
                                }
                                if stop || scan >= strend {
                                    break;
                                }
                            }
                            self.match_length = MAX_MATCH - (strend - scan);
                            if self.match_length > self.lookahead {
                                self.match_length = self.lookahead;
                            }
                        }
                    }
                    let bflush;
                    if self.match_length >= MIN_MATCH {
                        bflush = self.tally_dist(1, self.match_length - MIN_MATCH);
                        self.lookahead -= self.match_length;
                        self.strstart += self.match_length;
                        self.match_length = 0;
                    } else {
                        let c = self.window[self.strstart];
                        bflush = self.tally_lit(c);
                        self.lookahead -= 1;
                        self.strstart += 1;
                    }
                    if bflush {
                        self.flush_block_only(io, 0);
                        if io.avail_out() == 0 {
                            return Block::NeedMore;
                        }
                    }
                }
                self.insert = 0;
                self.finish_block(io, flush)
            }

            fn deflate_huff(&mut self, io: &mut Io, flush: i32) -> Block {
                loop {
                    if self.lookahead == 0 {
                        self.fill_window(io);
                        if self.lookahead == 0 {
                            if flush == Z_NO_FLUSH {
                                return Block::NeedMore;
                            }
                            break;
                        }
                    }
                    self.match_length = 0;
                    let c = self.window[self.strstart];
                    let bflush = self.tally_lit(c);
                    self.lookahead -= 1;
                    self.strstart += 1;
                    if bflush {
                        self.flush_block_only(io, 0);
                        if io.avail_out() == 0 {
                            return Block::NeedMore;
                        }
                    }
                }
                self.insert = 0;
                self.finish_block(io, flush)
            }

            /// zlib's `deflate`.
            pub fn deflate(&mut self, io: &mut Io, flush: i32) -> i32 {
                if !(0..=Z_BLOCK).contains(&flush) {
                    return Z_STREAM_ERROR;
                }
                if self.status == FINISH_STATE && flush != Z_FINISH {
                    return Z_STREAM_ERROR;
                }
                if io.avail_out() == 0 {
                    return Z_BUF_ERROR;
                }
                let rank = |f: i32| f * 2 - if f > 4 { 9 } else { 0 };
                let old_flush = self.last_flush;
                self.last_flush = flush;
                if self.pending != 0 {
                    self.flush_pending(io);
                    if io.avail_out() == 0 {
                        self.last_flush = -1;
                        return Z_OK;
                    }
                } else if io.avail_in() == 0 && rank(flush) <= rank(old_flush) && flush != Z_FINISH {
                    return Z_BUF_ERROR;
                }
                if self.status == FINISH_STATE && io.avail_in() != 0 {
                    return Z_BUF_ERROR;
                }
                if self.status == INIT_STATE && self.wrap == 0 {
                    self.status = BUSY_STATE;
                }
                if self.status == INIT_STATE {
                    let mut header = (8 + ((self.w_bits as u32 - 8) << 4)) << 8;
                    let level_flags = if self.strategy >= Z_HUFFMAN_ONLY || self.level < 2 {
                        0
                    } else if self.level < 6 {
                        1
                    } else if self.level == 6 {
                        2
                    } else {
                        3
                    };
                    header |= level_flags << 6;
                    header += 31 - (header % 31);
                    self.put_short_msb(header);
                    self.adler = 1;
                    self.status = BUSY_STATE;
                    self.flush_pending(io);
                    if self.pending != 0 {
                        self.last_flush = -1;
                        return Z_OK;
                    }
                }
                if self.status == GZIP_STATE {
                    self.adler = 0;
                    self.put_byte(31);
                    self.put_byte(139);
                    self.put_byte(8);
                    for _ in 0..5 {
                        self.put_byte(0);
                    }
                    let xfl = if self.level == 9 {
                        2
                    } else if self.strategy >= Z_HUFFMAN_ONLY || self.level < 2 {
                        4
                    } else {
                        0
                    };
                    self.put_byte(xfl);
                    self.put_byte(OS_CODE);
                    self.status = BUSY_STATE;
                    self.flush_pending(io);
                    if self.pending != 0 {
                        self.last_flush = -1;
                        return Z_OK;
                    }
                }
                if io.avail_in() != 0 || self.lookahead != 0 || (flush != Z_NO_FLUSH && self.status != FINISH_STATE) {
                    let bstate = if self.level == 0 {
                        self.deflate_stored(io, flush)
                    } else if self.strategy == Z_HUFFMAN_ONLY {
                        self.deflate_huff(io, flush)
                    } else if self.strategy == Z_RLE {
                        self.deflate_rle(io, flush)
                    } else if self.level <= 3 {
                        self.deflate_fast(io, flush)
                    } else {
                        self.deflate_slow(io, flush)
                    };
                    if bstate == Block::FinishStarted || bstate == Block::FinishDone {
                        self.status = FINISH_STATE;
                    }
                    if bstate == Block::NeedMore || bstate == Block::FinishStarted {
                        if io.avail_out() == 0 {
                            self.last_flush = -1;
                        }
                        return Z_OK;
                    }
                    if bstate == Block::BlockDone {
                        if flush == Z_PARTIAL_FLUSH {
                            self.tr_align();
                        } else if flush != Z_BLOCK {
                            self.tr_stored_block(None, 0, 0);
                            if flush == Z_FULL_FLUSH {
                                self.clear_hash();
                                if self.lookahead == 0 {
                                    self.strstart = 0;
                                    self.block_start = 0;
                                    self.insert = 0;
                                }
                            }
                        }
                        self.flush_pending(io);
                        if io.avail_out() == 0 {
                            self.last_flush = -1;
                            return Z_OK;
                        }
                    }
                }
                if flush != Z_FINISH {
                    return Z_OK;
                }
                if self.wrap <= 0 {
                    return Z_STREAM_END;
                }
                if self.wrap == 2 {
                    let (a, t) = (self.adler, self.total_in as u32);
                    for b in a.to_le_bytes() {
                        self.put_byte(b);
                    }
                    for b in t.to_le_bytes() {
                        self.put_byte(b);
                    }
                } else {
                    let a = self.adler;
                    self.put_short_msb(a >> 16);
                    self.put_short_msb(a & 0xffff);
                }
                self.flush_pending(io);
                if self.wrap > 0 {
                    self.wrap = -self.wrap;
                }
                if self.pending != 0 {
                    Z_OK
                } else {
                    Z_STREAM_END
                }
            }
        }
    }

    /// The front end's packed options: the mode (0 `deflate`, 1 `deflateRaw`, 2 `gzip`) in bits
    /// 0-1, the level (`-1` already made 6) in bits 2-5, `windowBits` in bits 6-9, `memLevel` in
    /// bits 10-13 and the strategy in bits 14-16, each checked against Node.js's ranges.
    fn deflater_for(options: u32) -> Box<deflater::Deflater> {
        let mode = options & 3;
        let level = ((options >> 2) & 15) as i32;
        let bits = ((options >> 6) & 15) as i32;
        let mem_level = ((options >> 10) & 15) as i32;
        let strategy = ((options >> 14) & 7) as i32;
        let window_bits = match mode {
            1 => -bits,
            2 => bits + 16,
            _ => bits,
        };
        deflater::Deflater::new(level, window_bits, mem_level, strategy)
            .expect("options the front end checked")
    }

    /// Node.js's zlib stream's output buffer (`chunkSize`).
    const DEFLATE_CHUNK: usize = 16_384;

    /// One write of Node.js's zlib stream with `flush`: passes until one leaves room in the output
    /// buffer, each pass deflating into what is left of the 16 KiB buffer (`offset` bytes of it
    /// are used) and pushing what it produced. Returns the number of passes.
    fn deflate_write(
        state: &mut deflater::Deflater,
        offset: &mut usize,
        input: &[u8],
        flush: i32,
        chunks: &mut ::std::collections::VecDeque<Vec<u8>>,
    ) -> usize {
        let mut next_in = 0;
        let mut count = 0;
        loop {
            let room = DEFLATE_CHUNK - *offset;
            let mut out = ::std::vec![0u8; room];
            let mut io = deflater::Io {
                input,
                next_in,
                output: &mut out,
                next_out: 0,
            };
            state.deflate(&mut io, flush);
            next_in = io.next_in;
            let have = io.next_out;
            count += 1;
            if have > 0 {
                out.truncate(have);
                chunks.push_back(out);
            }
            *offset += have;
            if have == room || *offset >= DEFLATE_CHUNK {
                *offset = 0;
            }
            if have != room {
                return count;
            }
        }
    }

    /// `deflateSync(data, options)`, `deflateRawSync` and `gzipSync`: one write that finishes
    /// the stream.
    pub fn compress(options: u32, input: &[u8]) -> Buffer {
        let mut state = deflater_for(options);
        let mut chunks = ::std::collections::VecDeque::new();
        deflate_write(&mut state, &mut 0, input, deflater::Z_FINISH, &mut chunks);
        buffer::from_bytes(chunks.into_iter().flatten().collect())
    }

    /// The asynchronous forms: Node.js writes the data to its stream (without flushing) and then
    /// finishes it with an empty write, each in passes; the bytes and the number of passes.
    pub fn compress_passes(options: u32, input: &[u8]) -> (Vec<u8>, usize) {
        let mut state = deflater_for(options);
        let mut chunks = ::std::collections::VecDeque::new();
        let mut offset = 0;
        let mut count = deflate_write(&mut state, &mut offset, input, deflater::Z_NO_FLUSH, &mut chunks);
        count += deflate_write(&mut state, &mut offset, &[], deflater::Z_FINISH, &mut chunks);
        (chunks.into_iter().flatten().collect(), count)
    }
    // @end-helper

    // @helper host_zlib_compress_callback
    /// `deflate(data, options, callback)`, `deflateRaw` and `gzip`.
    pub fn compress_callback(options: u32, input: &[u8], callback: Callback) {
        let (bytes, count) = compress_passes(options, input);
        call_back((Ok(bytes), count), callback);
    }

    pub fn compress_callback_optional(options: u32, input: &[u8], callback: OptionalCallback) {
        let (bytes, count) = compress_passes(options, input);
        call_back_optional((Ok(bytes), count), callback);
    }
    // @end-helper

    // @helper host_zlib_deflater
    /// The deflaters of `CompressionStream` (src/streams-runtime.ts), by number: Node.js's zlib
    /// stream with default options. Each write deflates without flushing, the end of the input
    /// finishes the stream, both in passes that push a chunk each (`deflate_write`).
    struct DeflaterStream {
        state: Box<deflater::Deflater>,
        offset: usize,
        chunks: ::std::collections::VecDeque<Vec<u8>>,
    }

    static DEFLATERS: ::std::sync::Mutex<::std::collections::BTreeMap<u64, DeflaterStream>> =
        ::std::sync::Mutex::new(::std::collections::BTreeMap::new());
    static NEXT_DEFLATER: ::std::sync::atomic::AtomicU64 = ::std::sync::atomic::AtomicU64::new(1);

    fn deflaters(
    ) -> ::std::sync::MutexGuard<'static, ::std::collections::BTreeMap<u64, DeflaterStream>> {
        DEFLATERS
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// A new deflater for `deflate` (0), `deflate-raw` (1) or `gzip` (2), with level 6, a 15-bit
    /// window and memory level 8.
    pub fn deflater_open(mode: f64) -> f64 {
        let mode = if mode == 1.0 {
            1
        } else if mode == 2.0 {
            2
        } else {
            0
        };
        let id = NEXT_DEFLATER.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
        let stream = DeflaterStream {
            state: deflater_for(mode | (6 << 2) | (15 << 6) | (8 << 10)),
            offset: 0,
            chunks: ::std::collections::VecDeque::new(),
        };
        deflaters().insert(id, stream);
        id as f64
    }

    fn deflater_step(id: f64, input: &[u8], flush: i32) -> f64 {
        let mut all = deflaters();
        let Some(stream) = all.get_mut(&(id as u64)) else {
            return 0.0;
        };
        deflate_write(&mut stream.state, &mut stream.offset, input, flush, &mut stream.chunks);
        stream.chunks.len() as f64
    }

    /// One write: the number of chunks now queued.
    pub fn deflater_write(id: f64, input: &[u8]) -> f64 {
        deflater_step(id, input, deflater::Z_NO_FLUSH)
    }

    /// The end of the input: the number of chunks now queued.
    pub fn deflater_finish(id: f64) -> f64 {
        deflater_step(id, &[], deflater::Z_FINISH)
    }

    /// The next queued chunk.
    pub fn deflater_chunk(id: f64) -> Vec<u8> {
        deflaters()
            .get_mut(&(id as u64))
            .and_then(|stream| stream.chunks.pop_front())
            .unwrap_or_default()
    }

    pub fn deflater_close(id: f64) {
        deflaters().remove(&(id as u64));
    }
    // @end-helper

    // @helper host_zstd
    /// Node.js's Zstandard (`zstdCompressSync`, `zstdDecompressSync`): Node.js's bundled zstd
    /// 1.5.7 (`process.versions.zstd`), the same C library built by zstd-sys with Node.js's
    /// options (multithreading, no legacy formats, no assembly), driven as Node.js drives it.
    /// On `wasm32` it is Node.js's own `node:zlib`.
    #[cfg(not(target_arch = "wasm32"))]
    pub mod zstd_codec {
        use ::std::vec::Vec;
        use ::zstd_safe::zstd_sys::ZSTD_EndDirective as End;
        use ::zstd_safe::{CCtx, CParameter as P, DCtx, DParameter, InBuffer, OutBuffer};

        /// Node.js's output chunk.
        const CHUNK: usize = 16_384;

        /// Why a compression or decompression failed: a parameter the library refused (Node.js
        /// throws `Setting parameter failed` when it builds the stream), or the library's error
        /// code.
        pub enum Failure {
            Parameter,
            Zstd(usize),
        }

        /// A compressor with Node.js's parameters, set as Node.js sets them: the pledged size
        /// first, then each parameter in the order of its key, as the `int` Node.js passes (the
        /// front end leaves out 0xFFFFFFFF, which Node.js skips). zstd-safe takes some parameters
        /// as enums or booleans, so their values are checked here as the C library checks them.
        pub fn compressor(params: &[(i32, i32)], pledged: f64) -> Result<CCtx<'static>, Failure> {
            use ::zstd_safe::{FrameFormat, Strategy as S};
            let mut cctx = CCtx::create();
            if pledged >= 0.0 {
                cctx.set_pledged_src_size(Some(pledged as u64))
                    .map_err(|_| Failure::Parameter)?;
            }
            for &(key, value) in params {
                let number = value as u32;
                let param = match key {
                    10 => match value {
                        0 => Some(P::Format(FrameFormat::One)),
                        1 => Some(P::Format(FrameFormat::Magicless)),
                        _ => None,
                    },
                    100 => Some(P::CompressionLevel(value)),
                    101 => Some(P::WindowLog(number)),
                    102 => Some(P::HashLog(number)),
                    103 => Some(P::ChainLog(number)),
                    104 => Some(P::SearchLog(number)),
                    105 => Some(P::MinMatch(number)),
                    106 => Some(P::TargetLength(number)),
                    // 0 is the default strategy (the value a new context has).
                    107 => match value {
                        0 => continue,
                        1 => Some(P::Strategy(S::ZSTD_fast)),
                        2 => Some(P::Strategy(S::ZSTD_dfast)),
                        3 => Some(P::Strategy(S::ZSTD_greedy)),
                        4 => Some(P::Strategy(S::ZSTD_lazy)),
                        5 => Some(P::Strategy(S::ZSTD_lazy2)),
                        6 => Some(P::Strategy(S::ZSTD_btlazy2)),
                        7 => Some(P::Strategy(S::ZSTD_btopt)),
                        8 => Some(P::Strategy(S::ZSTD_btultra)),
                        9 => Some(P::Strategy(S::ZSTD_btultra2)),
                        _ => None,
                    },
                    130 => Some(P::TargetCBlockSize(number)),
                    // 0 is automatic, 1 on (the front end rejects 2, off).
                    160 => match value {
                        0 | 1 => Some(P::EnableLongDistanceMatching(value == 1)),
                        _ => None,
                    },
                    161 => Some(P::LdmHashLog(number)),
                    162 => Some(P::LdmMinMatch(number)),
                    163 => Some(P::LdmBucketSizeLog(number)),
                    164 => Some(P::LdmHashRateLog(number)),
                    200 => Some(P::ContentSizeFlag(value != 0)),
                    201 => Some(P::ChecksumFlag(value != 0)),
                    202 => Some(P::DictIdFlag(value != 0)),
                    400 => Some(P::NbWorkers(number)),
                    401 => Some(P::JobSize(number)),
                    402 => Some(P::OverlapSizeLog(number)),
                    _ => None,
                };
                match param {
                    Some(param) if cctx.set_parameter(param).is_ok() => {}
                    _ => return Err(Failure::Parameter),
                }
            }
            Ok(cctx)
        }

        /// A decompressor: `ZSTD_d_windowLogMax` (100) is its only parameter.
        pub fn decompressor(params: &[(i32, i32)]) -> Result<DCtx<'static>, Failure> {
            let mut dctx = DCtx::create();
            for &(key, value) in params {
                let set = key == 100
                    && dctx
                        .set_parameter(DParameter::WindowLogMax(value as u32))
                        .is_ok();
                if !set {
                    return Err(Failure::Parameter);
                }
            }
            Ok(dctx)
        }

        /// One pass of the library: `ZSTD_compressStream2` or `ZSTD_decompressStream`.
        type Step<'a> =
            dyn FnMut(&mut OutBuffer<'_, [u8]>, &mut InBuffer<'_>) -> Result<usize, usize> + 'a;

        /// One write of Node.js's stream: passes, each giving the library the input left and
        /// the room left in the 16 KiB output chunk (replaced once full), until a pass leaves
        /// room. Returns the outcome, the number of passes and whether input is left.
        fn write(
            step: &mut Step<'_>,
            offset: &mut usize,
            input: &[u8],
            out: &mut Vec<u8>,
        ) -> (Result<(), Failure>, usize, bool) {
            let mut rest = input;
            let mut passes = 0;
            let mut chunk = ::std::vec![0u8; CHUNK];
            loop {
                passes += 1;
                let room = CHUNK - *offset;
                let (result, read, made) = {
                    let mut source = InBuffer::around(rest);
                    let mut target = OutBuffer::around(&mut chunk[..room]);
                    let result = step(&mut target, &mut source);
                    (result, source.pos(), target.pos())
                };
                out.extend_from_slice(&chunk[..made]);
                rest = &rest[read..];
                *offset += made;
                if let Err(code) = result {
                    return (Err(Failure::Zstd(code)), passes, false);
                }
                let left = room - made;
                if left == 0 || *offset >= CHUNK {
                    *offset = 0;
                }
                if left > 0 {
                    return (Ok(()), passes, !rest.is_empty());
                }
            }
        }

        /// Compression: `zstdCompressSync` writes the input once with `ZSTD_e_end`
        /// (`finish_at_once`); `zstdCompress` writes it with `ZSTD_e_continue` and then ends the
        /// frame with an empty `ZSTD_e_end` write. The bytes, and the number of passes.
        pub fn compress(
            params: &[(i32, i32)],
            pledged: f64,
            input: &[u8],
            finish_at_once: bool,
        ) -> (Result<Vec<u8>, Failure>, usize) {
            let mut cctx = match compressor(params, pledged) {
                Ok(cctx) => cctx,
                Err(failure) => return (Err(failure), 0),
            };
            let mut out = Vec::new();
            let mut offset = 0;
            let first = if finish_at_once {
                End::ZSTD_e_end
            } else {
                End::ZSTD_e_continue
            };
            let mut step = |target: &mut OutBuffer<'_, [u8]>, source: &mut InBuffer<'_>, end| {
                cctx.compress_stream2(target, source, end)
            };
            let (result, passes, _) = write(
                &mut |target, source| step(target, source, first),
                &mut offset,
                input,
                &mut out,
            );
            if finish_at_once || result.is_err() {
                return (result.map(|()| out), passes);
            }
            let end = End::ZSTD_e_end;
            let (result, more, _) = write(
                &mut |target, source| step(target, source, end),
                &mut offset,
                &[],
                &mut out,
            );
            (result.map(|()| out), passes + more)
        }

        /// Decompression: the input in one write, then (for `zstdDecompress`, `finishing`) an
        /// empty write that ends the stream, unless input was left over, which ends Node.js's
        /// stream early. The library stops at the end of a frame, so the bytes after one frame
        /// are ignored unless a full output chunk sends Node.js back for another pass; a frame
        /// cut short gives the bytes decoded so far, without an error.
        pub fn decompress(
            params: &[(i32, i32)],
            input: &[u8],
            finishing: bool,
        ) -> (Result<Vec<u8>, Failure>, usize) {
            let mut dctx = match decompressor(params) {
                Ok(dctx) => dctx,
                Err(failure) => return (Err(failure), 0),
            };
            let mut out = Vec::new();
            let mut offset = 0;
            let mut step = |target: &mut OutBuffer<'_, [u8]>, source: &mut InBuffer<'_>| {
                dctx.decompress_stream(target, source)
            };
            let (result, passes, left) = write(&mut step, &mut offset, input, &mut out);
            if !finishing || left || result.is_err() {
                return (result.map(|()| out), passes);
            }
            let (result, more, _) = write(&mut step, &mut offset, &[], &mut out);
            (result.map(|()| out), passes + more)
        }

        /// The library's message for an error code.
        pub fn message(code: usize) -> &'static str {
            ::zstd_safe::get_error_name(code)
        }
    }

    /// Node.js's names of zstd's error codes (`ZstdStrerror` in src/node_zlib.cc).
    const ZSTD_ERRORS: [(usize, &str); 28] = [
        (0, "ZSTD_error_no_error"),
        (1, "ZSTD_error_GENERIC"),
        (10, "ZSTD_error_prefix_unknown"),
        (12, "ZSTD_error_version_unsupported"),
        (14, "ZSTD_error_frameParameter_unsupported"),
        (16, "ZSTD_error_frameParameter_windowTooLarge"),
        (20, "ZSTD_error_corruption_detected"),
        (22, "ZSTD_error_checksum_wrong"),
        (24, "ZSTD_error_literals_headerWrong"),
        (30, "ZSTD_error_dictionary_corrupted"),
        (32, "ZSTD_error_dictionary_wrong"),
        (34, "ZSTD_error_dictionaryCreation_failed"),
        (40, "ZSTD_error_parameter_unsupported"),
        (41, "ZSTD_error_parameter_combination_unsupported"),
        (42, "ZSTD_error_parameter_outOfBound"),
        (44, "ZSTD_error_tableLog_tooLarge"),
        (46, "ZSTD_error_maxSymbolValue_tooLarge"),
        (48, "ZSTD_error_maxSymbolValue_tooSmall"),
        (50, "ZSTD_error_stabilityCondition_notRespected"),
        (60, "ZSTD_error_stage_wrong"),
        (62, "ZSTD_error_init_missing"),
        (64, "ZSTD_error_memory_allocation"),
        (66, "ZSTD_error_workSpace_tooSmall"),
        (70, "ZSTD_error_dstSize_tooSmall"),
        (72, "ZSTD_error_srcSize_wrong"),
        (74, "ZSTD_error_dstBuffer_null"),
        (80, "ZSTD_error_noForwardProgress_destFull"),
        (82, "ZSTD_error_noForwardProgress_inputEmpty"),
    ];

    /// The error Node.js throws (or passes to the callback) for a failure.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn zstd_failure(failure: zstd_codec::Failure) -> Error {
        match failure {
            zstd_codec::Failure::Parameter => Error::coded_plain(
                "Error",
                "ERR_ZLIB_INITIALIZATION_FAILED",
                "Setting parameter failed".encode_utf16().collect(),
            ),
            zstd_codec::Failure::Zstd(code) => {
                // `ZSTD_getErrorCode`: the code is the negated enum value.
                let errno = code.wrapping_neg();
                let name = ZSTD_ERRORS
                    .iter()
                    .find(|(number, _)| *number == errno)
                    .map_or("ZSTD_error_GENERIC", |(_, name)| name);
                coded_failure(zstd_codec::message(code), errno as f64, name)
            }
        }
    }

    /// The outcome of a native run, with errors made Node.js's.
    #[cfg(not(target_arch = "wasm32"))]
    fn zstd_outcome(
        outcome: (Result<Vec<u8>, zstd_codec::Failure>, usize),
    ) -> (Result<Vec<u8>, Error>, usize) {
        (outcome.0.map_err(zstd_failure), outcome.1)
    }

    /// `zstdCompressSync(data, { params, pledgedSrcSize })`: the parameters as (key, value)
    /// pairs, the pledged size (-1 for none).
    #[cfg(not(target_arch = "wasm32"))]
    pub fn zstd_compress(
        params: &[(i32, i32)],
        pledged: f64,
        input: &[u8],
    ) -> Result<Buffer, Error> {
        zstd_outcome(zstd_codec::compress(params, pledged, input, true))
            .0
            .map(buffer::from_bytes)
    }

    /// `zstdDecompressSync(data, { params })`.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn zstd_decompress(params: &[(i32, i32)], input: &[u8]) -> Result<Buffer, Error> {
        zstd_outcome(zstd_codec::decompress(params, input, false))
            .0
            .map(buffer::from_bytes)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn zstd_compress(
        params: &[(i32, i32)],
        pledged: f64,
        input: &[u8],
    ) -> Result<Buffer, Error> {
        zstd_node::call("zstdCompressSync", params, pledged, input).map(buffer::from_bytes)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn zstd_decompress(params: &[(i32, i32)], input: &[u8]) -> Result<Buffer, Error> {
        zstd_node::call("zstdDecompressSync", params, -1.0, input).map(buffer::from_bytes)
    }

    /// On `wasm32`, Node.js's own `node:zlib`, found with `process.getBuiltinModule`; elsewhere
    /// (a browser) a call stops the instance with a panic that says so.
    #[cfg(target_arch = "wasm32")]
    pub mod zstd_node {
        use super::Error;
        use ::js_sys::{Function, Object, Reflect, Uint8Array};
        use ::std::string::String;
        use ::std::vec::Vec;
        use ::wasm_bindgen::{JsCast, JsValue};

        ::std::thread_local! {
            static ZLIB: JsValue = builtin();
        }

        fn builtin() -> JsValue {
            let global = ::js_sys::global();
            let get = |object: &JsValue, key: &str| {
                Reflect::get(object, &JsValue::from_str(key)).unwrap_or(JsValue::UNDEFINED)
            };
            let process = get(&global, "process");
            let loader = if process.is_object() {
                get(&process, "getBuiltinModule")
            } else {
                JsValue::UNDEFINED
            };
            loader
                .dyn_ref::<Function>()
                .and_then(|loader| loader.call1(&process, &JsValue::from_str("node:zlib")).ok())
                .filter(JsValue::is_object)
                .unwrap_or_else(|| {
                    ::std::panic!(
                        "Error: Zstandard on wasm32 needs a Node.js host (process.getBuiltinModule('node:zlib'))"
                    )
                })
        }

        /// `{ params, pledgedSrcSize }`, each value as the uint32 Node.js stores.
        pub fn options(params: &[(i32, i32)], pledged: f64) -> JsValue {
            let table = Object::new();
            for &(key, value) in params {
                let _ = Reflect::set(&table, &JsValue::from(key), &JsValue::from(value as u32));
            }
            let options = Object::new();
            let _ = Reflect::set(&options, &JsValue::from_str("params"), &table);
            if pledged >= 0.0 {
                let _ = Reflect::set(
                    &options,
                    &JsValue::from_str("pledgedSrcSize"),
                    &JsValue::from(pledged),
                );
            }
            options.into()
        }

        /// The Error Node.js threw, with its name, message, `errno` and `code`.
        pub fn thrown(error: &JsValue) -> Error {
            use super::super::__tsr_error::Property;
            let field = |key: &str| {
                Reflect::get(error, &JsValue::from_str(key)).unwrap_or(JsValue::UNDEFINED)
            };
            let name = field("name")
                .as_string()
                .unwrap_or_else(|| String::from("Error"));
            let message: Vec<u16> = field("message")
                .as_string()
                .unwrap_or_default()
                .encode_utf16()
                .collect();
            let Some(code) = field("code").as_string() else {
                return Error::new(&name, message);
            };
            let Some(errno) = field("errno").as_f64() else {
                // Node.js's internal errors show their code in the name unless they come from C++.
                return if code.starts_with("ERR_ZLIB") {
                    Error::coded_plain(&name, &code, message)
                } else {
                    Error::coded(&name, &code, message)
                };
            };
            let properties = ::std::vec![
                ("errno", Property::Number(errno)),
                ("code", Property::Text(code.encode_utf16().collect())),
            ];
            Error::system(&name, message, &code, false, properties)
        }

        pub fn function(name: &str) -> (JsValue, Function) {
            ZLIB.with(|zlib| {
                let function = Reflect::get(zlib, &JsValue::from_str(name))
                    .ok()
                    .and_then(|function| function.dyn_into::<Function>().ok())
                    .unwrap_or_else(|| ::std::panic!("Error: node:zlib has no {name}"));
                (zlib.clone(), function)
            })
        }

        /// `zlib[name](data, options)`.
        pub fn call(
            name: &str,
            params: &[(i32, i32)],
            pledged: f64,
            input: &[u8],
        ) -> Result<Vec<u8>, Error> {
            let (zlib, function) = function(name);
            let data: JsValue = Uint8Array::from(input).into();
            function
                .call2(&zlib, &data, &options(params, pledged))
                .map(|result| Uint8Array::new(&result).to_vec())
                .map_err(|error| thrown(&error))
        }

        /// `zlib[name](data, options, callback)`: a parameter error is thrown at once, as
        /// Node.js throws it; the outcome completes the returned host operation.
        pub fn start(
            name: &str,
            params: &[(i32, i32)],
            pledged: f64,
            input: &[u8],
        ) -> Result<super::super::__tsr_async::Promise<Vec<u8>>, Error> {
            use ::wasm_bindgen::closure::Closure;
            let (zlib, function) = function(name);
            let data: JsValue = Uint8Array::from(input).into();
            let (promise, done) = super::super::__tsr_async::host_pending::<Vec<u8>>();
            let callback = Closure::once(move |error: JsValue, result: JsValue| {
                if error.is_null() || error.is_undefined() {
                    done.done(Ok(Uint8Array::new(&result).to_vec()));
                } else {
                    done.done(Err(thrown(&error)));
                }
            });
            let started =
                function.call3(&zlib, &data, &options(params, pledged), callback.as_ref());
            started.map_err(|error| thrown(&error))?;
            callback.forget();
            Ok(promise)
        }
    }
    // @end-helper

    // @helper host_zstd_handle
    /// The handles of node:zlib's Zstandard stream classes (`createZstdCompress()`,
    /// `createZstdDecompress()`; see src/node-streams-runtime.ts), by number: Node.js's
    /// `ZstdCompressContext` and `ZstdDecompressContext`, called once per pass as the zlib
    /// handles are (`zlib_handle_write`). A pass is one `ZSTD_compressStream2` (with the stream's
    /// flush: 0 `ZSTD_e_continue`, 1 `ZSTD_e_flush`, 2 `ZSTD_e_end`) or `ZSTD_decompressStream`
    /// over the input with room for `avail_out` bytes, as Node.js's thread pool runs it. Modes 10
    /// (compress) and 11 (decompress). On `wasm32` a handle is the handle of a stream of Node.js's
    /// own node:zlib, run with its `writeSync`.
    #[cfg(not(target_arch = "wasm32"))]
    mod zstd_handles {
        use super::zstd_codec::{self, Failure};
        use super::{Error, zstd_failure};
        use ::std::vec::Vec;
        use ::zstd_safe::zstd_sys::ZSTD_EndDirective as End;
        use ::zstd_safe::{CCtx, DCtx, InBuffer, OutBuffer};

        enum Coder {
            Compress(CCtx<'static>),
            Decompress(DCtx<'static>),
        }

        struct Handle {
            coder: Coder,
            out: Vec<u8>,
            error: Option<Error>,
        }

        static HANDLES: ::std::sync::Mutex<::std::collections::BTreeMap<u64, Handle>> =
            ::std::sync::Mutex::new(::std::collections::BTreeMap::new());
        static NEXT: ::std::sync::atomic::AtomicU64 = ::std::sync::atomic::AtomicU64::new(1);

        fn handles() -> ::std::sync::MutexGuard<'static, ::std::collections::BTreeMap<u64, Handle>>
        {
            HANDLES
                .lock()
                .unwrap_or_else(::std::sync::PoisonError::into_inner)
        }

        /// A handle with Node.js's parameters; one the library refuses throws Node.js's
        /// `Setting parameter failed` (`ERR_ZLIB_INITIALIZATION_FAILED`), as `handle.init` does.
        pub fn open(mode: f64, params: &[(i32, i32)], pledged: f64) -> Result<f64, Error> {
            let coder = if mode == 10.0 {
                zstd_codec::compressor(params, pledged).map(Coder::Compress)
            } else {
                zstd_codec::decompressor(params).map(Coder::Decompress)
            }
            .map_err(zstd_failure)?;
            let id = NEXT.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
            handles().insert(
                id,
                Handle {
                    coder,
                    out: Vec::new(),
                    error: None,
                },
            );
            Ok(id as f64)
        }

        pub fn write(id: f64, flush: f64, input: &[u8], avail_out: f64) -> f64 {
            let mut all = handles();
            let Some(handle) = all.get_mut(&(id as u64)) else {
                return -1.0;
            };
            let end = match flush as u32 & 15 {
                1 => End::ZSTD_e_flush,
                2 => End::ZSTD_e_end,
                _ => End::ZSTD_e_continue,
            };
            let mut out = ::std::vec![0u8; avail_out as usize];
            let (result, read, made) = {
                let mut source = InBuffer::around(input);
                let mut target = OutBuffer::around(&mut out[..]);
                let result = match &mut handle.coder {
                    Coder::Compress(cctx) => cctx.compress_stream2(&mut target, &mut source, end),
                    Coder::Decompress(dctx) => dctx.decompress_stream(&mut target, &mut source),
                };
                (result, source.pos(), target.pos())
            };
            if let Err(code) = result {
                handle.error = Some(zstd_failure(Failure::Zstd(code)));
                return -1.0;
            }
            out.truncate(made);
            handle.out = out;
            (input.len() - read) as f64
        }

        pub fn output(id: f64) -> Vec<u8> {
            handles()
                .get_mut(&(id as u64))
                .map(|handle| ::std::mem::take(&mut handle.out))
                .unwrap_or_default()
        }

        pub fn error(id: f64) -> Option<Error> {
            handles()
                .get_mut(&(id as u64))
                .and_then(|handle| handle.error.take())
        }

        pub fn close(id: f64) {
            handles().remove(&(id as u64));
        }
    }

    #[cfg(target_arch = "wasm32")]
    mod zstd_handles {
        use super::zstd_node;
        use super::{Error, coded_failure};
        use ::js_sys::{Array, Function, Reflect, Uint8Array, Uint32Array};
        use ::std::cell::RefCell;
        use ::std::rc::Rc;
        use ::std::vec::Vec;
        use ::wasm_bindgen::closure::Closure;
        use ::wasm_bindgen::{JsCast, JsValue};

        /// A stream of Node.js's node:zlib: its handle, its write state (`availOutAfter`,
        /// `availInAfter`) and the error its handle reported (`onerror`, which is replaced so
        /// the stream itself never sees it).
        struct Handle {
            handle: JsValue,
            state: Uint32Array,
            error: Rc<RefCell<Option<Error>>>,
            out: Vec<u8>,
            _onerror: Closure<dyn FnMut(JsValue, JsValue, JsValue)>,
        }

        ::std::thread_local! {
            static HANDLES: RefCell<::std::collections::BTreeMap<u64, Handle>> =
                const { RefCell::new(::std::collections::BTreeMap::new()) };
            static NEXT: ::std::cell::Cell<u64> = const { ::std::cell::Cell::new(1) };
        }

        fn get(object: &JsValue, key: &str) -> JsValue {
            Reflect::get(object, &JsValue::from_str(key)).unwrap_or(JsValue::UNDEFINED)
        }

        pub fn open(mode: f64, params: &[(i32, i32)], pledged: f64) -> Result<f64, Error> {
            let name = if mode == 10.0 {
                "createZstdCompress"
            } else {
                "createZstdDecompress"
            };
            let (zlib, create) = zstd_node::function(name);
            let stream = create
                .call1(&zlib, &zstd_node::options(params, pledged))
                .map_err(|error| zstd_node::thrown(&error))?;
            let handle = get(&stream, "_handle");
            let state: Uint32Array = get(&stream, "_writeState").unchecked_into();
            let error = Rc::new(RefCell::new(None));
            let reported = Rc::clone(&error);
            let onerror = Closure::<dyn FnMut(JsValue, JsValue, JsValue)>::new(
                move |message: JsValue, errno: JsValue, code: JsValue| {
                    *reported.borrow_mut() = Some(coded_failure(
                        &message.as_string().unwrap_or_default(),
                        errno.as_f64().unwrap_or(0.0),
                        &code.as_string().unwrap_or_default(),
                    ));
                },
            );
            let _ = Reflect::set(&handle, &JsValue::from_str("onerror"), onerror.as_ref());
            let id = NEXT.with(|next| {
                let id = next.get();
                next.set(id + 1);
                id
            });
            HANDLES.with(|all| {
                all.borrow_mut().insert(
                    id,
                    Handle {
                        handle,
                        state,
                        error,
                        out: Vec::new(),
                        _onerror: onerror,
                    },
                )
            });
            Ok(id as f64)
        }

        pub fn write(id: f64, flush: f64, input: &[u8], avail_out: f64) -> f64 {
            HANDLES.with(|all| {
                let mut all = all.borrow_mut();
                let Some(handle) = all.get_mut(&(id as u64)) else {
                    return -1.0;
                };
                let out = Uint8Array::new_with_length(avail_out as u32);
                let args = Array::new();
                args.push(&JsValue::from(f64::from(flush as u32 & 15)));
                args.push(&Uint8Array::from(input).into());
                args.push(&JsValue::from(0));
                args.push(&JsValue::from(input.len() as f64));
                args.push(&out);
                args.push(&JsValue::from(0));
                args.push(&JsValue::from(avail_out));
                let write: Function = get(&handle.handle, "writeSync").unchecked_into();
                let _ = write.apply(&handle.handle, &args);
                if handle.error.borrow().is_some() {
                    return -1.0;
                }
                let made = avail_out as u32 - handle.state.get_index(0);
                handle.out = out.subarray(0, made).to_vec();
                f64::from(handle.state.get_index(1))
            })
        }

        pub fn output(id: f64) -> Vec<u8> {
            HANDLES.with(|all| {
                all.borrow_mut()
                    .get_mut(&(id as u64))
                    .map(|handle| ::std::mem::take(&mut handle.out))
                    .unwrap_or_default()
            })
        }

        pub fn error(id: f64) -> Option<Error> {
            HANDLES.with(|all| {
                all.borrow()
                    .get(&(id as u64))
                    .and_then(|handle| handle.error.borrow_mut().take())
            })
        }

        pub fn close(id: f64) {
            if let Some(handle) = HANDLES.with(|all| all.borrow_mut().remove(&(id as u64)))
                && let Ok(close) = get(&handle.handle, "close").dyn_into::<Function>()
            {
                let _ = close.call0(&handle.handle);
            }
        }
    }

    /// `createZstdCompress(options)` and `createZstdDecompress(options)`: a handle for Node.js's
    /// mode with the front end's parameters (as for `zstd_compress`).
    pub fn zstd_handle_open(mode: f64, params: &[(i32, i32)], pledged: f64) -> Result<f64, Error> {
        zstd_handles::open(mode, params, pledged)
    }

    /// One pass: the input left, or -1 when the pass failed.
    pub fn zstd_handle_write(id: f64, flush: f64, input: &[u8], avail_out: f64) -> f64 {
        zstd_handles::write(id, flush, input, avail_out)
    }

    /// The bytes the last pass produced.
    pub fn zstd_handle_output(id: f64) -> Vec<u8> {
        zstd_handles::output(id)
    }

    /// The error of the last pass: zstd's message, with its `errno` and Node.js's `code`.
    pub fn zstd_handle_error(id: f64) -> Error {
        zstd_handles::error(id).unwrap_or_else(|| failure("Zstd error"))
    }

    pub fn zstd_handle_close(id: f64) {
        zstd_handles::close(id);
    }
    // @end-helper

    // @helper host_zstd_callback
    /// `zstdCompress(data, options, callback)`: a parameter error throws at once, as Node.js's
    /// constructor throws it; otherwise the callback runs after Node.js's passes (see
    /// `schedule`).
    #[cfg(not(target_arch = "wasm32"))]
    pub fn zstd_compress_callback(
        params: &[(i32, i32)],
        pledged: f64,
        input: &[u8],
        callback: Callback,
    ) -> Result<(), Error> {
        let outcome = zstd_started(zstd_codec::compress(params, pledged, input, false))?;
        call_back(outcome, callback);
        Ok(())
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn zstd_compress_callback_optional(
        params: &[(i32, i32)],
        pledged: f64,
        input: &[u8],
        callback: OptionalCallback,
    ) -> Result<(), Error> {
        let outcome = zstd_started(zstd_codec::compress(params, pledged, input, false))?;
        call_back_optional(outcome, callback);
        Ok(())
    }

    /// `zstdDecompress(data, options, callback)`.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn zstd_decompress_callback(
        params: &[(i32, i32)],
        input: &[u8],
        callback: Callback,
    ) -> Result<(), Error> {
        let outcome = zstd_started(zstd_codec::decompress(params, input, true))?;
        call_back(outcome, callback);
        Ok(())
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn zstd_decompress_callback_optional(
        params: &[(i32, i32)],
        input: &[u8],
        callback: OptionalCallback,
    ) -> Result<(), Error> {
        let outcome = zstd_started(zstd_codec::decompress(params, input, true))?;
        call_back_optional(outcome, callback);
        Ok(())
    }

    /// A parameter failure thrown at once; any other outcome for the callback.
    #[cfg(not(target_arch = "wasm32"))]
    fn zstd_started(
        outcome: (Result<Vec<u8>, zstd_codec::Failure>, usize),
    ) -> Result<(Result<Vec<u8>, Error>, usize), Error> {
        match outcome {
            (Err(zstd_codec::Failure::Parameter), _) => {
                Err(zstd_failure(zstd_codec::Failure::Parameter))
            }
            outcome => Ok(zstd_outcome(outcome)),
        }
    }

    /// On `wasm32`, Node.js's own callback form runs the work; the callback runs in a
    /// `process.nextTick` callback once it completes.
    #[cfg(target_arch = "wasm32")]
    fn zstd_node_callback(
        name: &str,
        params: &[(i32, i32)],
        pledged: f64,
        input: &[u8],
        deliver: impl FnOnce(Result<Vec<u8>, Error>) -> Result<(), Error> + Send + 'static,
    ) -> Result<(), Error> {
        let promise = zstd_node::start(name, params, pledged, input)?;
        promise.observe(move |outcome| super::__tsr_async::next_tick(move || deliver(outcome)));
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn zstd_compress_callback(
        params: &[(i32, i32)],
        pledged: f64,
        input: &[u8],
        callback: Callback,
    ) -> Result<(), Error> {
        zstd_node_callback(
            "zstdCompress",
            params,
            pledged,
            input,
            move |outcome| {
                // The whole callback, not only its function: its environment must stay alive.
                let callback = &callback;
                match outcome {
                    Ok(bytes) => (callback.0)(None, buffer::from_bytes(bytes)),
                    Err(error) => (callback.0)(Some(error), buffer::from_bytes(Vec::new())),
                }
            },
        )
    }

    #[cfg(target_arch = "wasm32")]
    pub fn zstd_compress_callback_optional(
        params: &[(i32, i32)],
        pledged: f64,
        input: &[u8],
        callback: OptionalCallback,
    ) -> Result<(), Error> {
        zstd_node_callback(
            "zstdCompress",
            params,
            pledged,
            input,
            move |outcome| {
                // The whole callback, not only its function: its environment must stay alive.
                let callback = &callback;
                match outcome {
                    Ok(bytes) => (callback.0)(None, Some(buffer::from_bytes(bytes))),
                    Err(error) => (callback.0)(Some(error), None),
                }
            },
        )
    }

    #[cfg(target_arch = "wasm32")]
    pub fn zstd_decompress_callback(
        params: &[(i32, i32)],
        input: &[u8],
        callback: Callback,
    ) -> Result<(), Error> {
        zstd_node_callback(
            "zstdDecompress",
            params,
            -1.0,
            input,
            move |outcome| {
                // The whole callback, not only its function: its environment must stay alive.
                let callback = &callback;
                match outcome {
                    Ok(bytes) => (callback.0)(None, buffer::from_bytes(bytes)),
                    Err(error) => (callback.0)(Some(error), buffer::from_bytes(Vec::new())),
                }
            },
        )
    }

    #[cfg(target_arch = "wasm32")]
    pub fn zstd_decompress_callback_optional(
        params: &[(i32, i32)],
        input: &[u8],
        callback: OptionalCallback,
    ) -> Result<(), Error> {
        zstd_node_callback(
            "zstdDecompress",
            params,
            -1.0,
            input,
            move |outcome| {
                // The whole callback, not only its function: its environment must stay alive.
                let callback = &callback;
                match outcome {
                    Ok(bytes) => (callback.0)(None, Some(buffer::from_bytes(bytes))),
                    Err(error) => (callback.0)(Some(error), None),
                }
            },
        )
    }
    // @end-helper

    // @helper host_zlib_handle
    /// The handles of node:zlib's stream classes (`createGzip()`, `createInflate()`, ...; see
    /// src/node-streams-runtime.ts), by number: Node.js's `ZlibContext`, which the stream calls
    /// once per pass (`handle.write`). A pass runs zlib over the input with room for `avail_out`
    /// bytes and the stream's flush, as Node.js's thread pool does; the stream then reads the
    /// bytes it produced (`zlib_handle_output`) or, when the pass failed (`CheckError()`), its
    /// error (`zlib_handle_error`). Node.js's modes: 1 DEFLATE, 2 INFLATE, 3 GZIP, 4 GUNZIP,
    /// 5 DEFLATERAW, 6 INFLATERAW, 7 UNZIP.
    enum ZlibCoder {
        Inflate {
            decoder: ::flate2::Decompress,
            /// `INFLATE`, `GUNZIP` or `INFLATE_RAW`; `UNZIP` until its first bytes decide.
            mode: u32,
            /// UNZIP's first byte, when it was the first gzip magic byte and came alone.
            pending: Vec<u8>,
            ended: bool,
        },
        Deflate(::std::boxed::Box<deflater::Deflater>),
    }

    struct ZlibHandle {
        coder: ZlibCoder,
        out: Vec<u8>,
        error: Option<Error>,
    }

    static ZLIB_HANDLES: ::std::sync::Mutex<::std::collections::BTreeMap<u64, ZlibHandle>> =
        ::std::sync::Mutex::new(::std::collections::BTreeMap::new());
    static NEXT_ZLIB_HANDLE: ::std::sync::atomic::AtomicU64 =
        ::std::sync::atomic::AtomicU64::new(1);

    fn zlib_handles()
    -> ::std::sync::MutexGuard<'static, ::std::collections::BTreeMap<u64, ZlibHandle>> {
        ZLIB_HANDLES
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// A handle for `mode`; a compressing one takes the front end's packed options (see
    /// `deflater_for`, whose mode bits this sets).
    pub fn zlib_handle_open(mode: f64, options: f64, _size_hint: f64) -> f64 {
        let options = options as u32 & !3;
        let coder = match mode as u32 {
            1 => ZlibCoder::Deflate(deflater_for(options)),
            3 => ZlibCoder::Deflate(deflater_for(options | 2)),
            5 => ZlibCoder::Deflate(deflater_for(options | 1)),
            mode => {
                let mode = match mode {
                    4 => GUNZIP,
                    6 => INFLATE_RAW,
                    7 => UNZIP,
                    _ => INFLATE,
                };
                ZlibCoder::Inflate {
                    decoder: decoder(if mode == UNZIP { INFLATE } else { mode }),
                    mode,
                    pending: Vec::new(),
                    ended: false,
                }
            }
        };
        let id = NEXT_ZLIB_HANDLE.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
        let handle = ZlibHandle {
            coder,
            out: Vec::new(),
            error: None,
        };
        zlib_handles().insert(id, handle);
        id as f64
    }

    /// One inflating pass: the bytes produced, and the input left (`Err` when it failed).
    fn inflate_pass(
        decoder: &mut ::flate2::Decompress,
        mode: u32,
        ended: &mut bool,
        input: &[u8],
        finish: bool,
        avail_out: usize,
    ) -> Result<(Vec<u8>, usize), Error> {
        let flush = if finish {
            ::flate2::FlushDecompress::Finish
        } else {
            ::flate2::FlushDecompress::None
        };
        let mut out = ::std::vec![0u8; avail_out];
        let mut produced = 0;
        let mut rest = input;
        loop {
            if *ended {
                // Node.js's gunzip starts another member within the pass when bytes follow the
                // end of one and the first is not zero.
                if mode == GUNZIP && rest.first().is_some_and(|&byte| byte != 0) {
                    *decoder = self::decoder(GUNZIP);
                    *ended = false;
                } else {
                    break;
                }
            }
            let read = decoder.total_in();
            let written = decoder.total_out();
            let status = match decoder.decompress(rest, &mut out[produced..], flush) {
                Ok(status) => status,
                Err(error) if error.needs_dictionary().is_some() => {
                    return Err(failure("Missing dictionary"));
                }
                Err(error) => return Err(failure(error.message().unwrap_or("Zlib error"))),
            };
            let consumed = usize::try_from(decoder.total_in() - read).expect("a consumed length");
            produced += usize::try_from(decoder.total_out() - written).expect("a produced length");
            rest = &rest[consumed..];
            if status != ::flate2::Status::StreamEnd {
                // `Z_OK` or `Z_BUF_ERROR`: with room left, the finishing pass found the stream
                // cut short.
                if finish && produced < avail_out {
                    return Err(failure("unexpected end of file"));
                }
                break;
            }
            *ended = true;
            if produced == avail_out {
                break;
            }
        }
        out.truncate(produced);
        Ok((out, rest.len()))
    }

    /// One pass (`flush`: Node.js's flush flag, 0 or `Z_FINISH`, plus 16 for a later pass of the
    /// same write): the input left, or -1 when the pass failed.
    pub fn zlib_handle_write(id: f64, flush: f64, input: &[u8], avail_out: f64) -> f64 {
        let mut all = zlib_handles();
        let Some(handle) = all.get_mut(&(id as u64)) else {
            return -1.0;
        };
        let flush = flush as i32 & 15;
        let avail_out = avail_out as usize;
        match &mut handle.coder {
            ZlibCoder::Deflate(state) => {
                let mut out = ::std::vec![0u8; avail_out];
                let mut io = deflater::Io {
                    input,
                    next_in: 0,
                    output: &mut out,
                    next_out: 0,
                };
                state.deflate(&mut io, flush);
                let (next_in, next_out) = (io.next_in, io.next_out);
                out.truncate(next_out);
                handle.out = out;
                (input.len() - next_in) as f64
            }
            ZlibCoder::Inflate {
                decoder,
                mode,
                pending,
                ended,
            } => {
                let finish = flush == deflater::Z_FINISH;
                let mut joined;
                let mut data = input;
                if *mode == UNZIP {
                    // Node.js's UNZIP reads the gzip magic bytes, across writes, to decide.
                    joined = ::std::mem::take(pending);
                    joined.extend_from_slice(input);
                    data = &joined;
                    match data {
                        [] => {}
                        [0x1F] => {
                            *pending = joined;
                            if finish {
                                handle.error = Some(failure("unexpected end of file"));
                                return -1.0;
                            }
                            handle.out = Vec::new();
                            return 0.0;
                        }
                        [0x1F, 0x8B, ..] => {
                            *mode = GUNZIP;
                            *decoder = self::decoder(GUNZIP);
                        }
                        _ => *mode = INFLATE,
                    }
                }
                match inflate_pass(decoder, *mode, ended, data, finish, avail_out) {
                    Ok((out, left)) => {
                        handle.out = out;
                        left.min(input.len()) as f64
                    }
                    Err(error) => {
                        handle.error = Some(error);
                        -1.0
                    }
                }
            }
        }
    }

    /// The bytes the last pass produced.
    pub fn zlib_handle_output(id: f64) -> Vec<u8> {
        zlib_handles()
            .get_mut(&(id as u64))
            .map(|handle| ::std::mem::take(&mut handle.out))
            .unwrap_or_default()
    }

    /// The error of the last pass.
    pub fn zlib_handle_error(id: f64) -> Error {
        zlib_handles()
            .get_mut(&(id as u64))
            .and_then(|handle| handle.error.take())
            .unwrap_or_else(|| failure("Zlib error"))
    }

    pub fn zlib_handle_close(id: f64) {
        zlib_handles().remove(&(id as u64));
    }
    // @end-helper

    // @helper host_handle_turn
    /// The completion of a pass of a stream's handle: Node.js runs it on the thread pool, and
    /// its callback runs in a host task (the poll phase) once it is done.
    pub fn handle_turn(
        callback: super::__tsr_func::Func<dyn Fn() -> Result<(), Error> + Send + Sync>,
    ) {
        // The closure holds the whole function value (its environment too), not just field 0.
        super::__tsr_async::host_callback(move || {
            let callback = &callback;
            (callback.0)()
        });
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
