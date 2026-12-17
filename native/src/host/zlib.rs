/// `node:zlib`: decompression (`inflateSync`, `inflateRawSync`, `gunzipSync`, `unzipSync`,
/// `brotliDecompressSync` and their callback forms) and `crc32`, embedded in generated code that
/// uses them (see docs/language/host-apis.md).
///
/// Decompressed bytes are defined by the input, so any correct inflater produces Node.js's.
/// Errors are zlib's own messages (zlib-rs ports zlib's inflate, through flate2), decided as
/// Node.js decides them: a stream that ends early is `unexpected end of file`, a stream that needs
/// a dictionary `Missing dictionary`, and `gunzipSync` decodes further gzip members unless the
/// bytes after one start with a zero byte. Brotli is brotli-decompressor's port of Google's decoder,
/// with Node.js's messages. Compression (`deflateSync`, `deflateRawSync`, `gzipSync`, their
/// callback forms and `CompressionStream`) ports the deflate of Node.js's bundled zlib
/// (`deflater`).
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
