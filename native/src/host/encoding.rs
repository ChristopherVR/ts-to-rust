/// `TextDecoder` with any WHATWG label, embedded in generated code that decodes with an encoding
/// named at run time or a single-byte (legacy) encoding (see docs/language/host-apis.md).
///
/// Labels resolve as Node.js resolves them (WHATWG's table, matched exactly or after
/// lowercasing and trimming ASCII whitespace). UTF-8 and UTF-16 decode as WHATWG specifies, the
/// single-byte encodings by WHATWG's index tables (which Node.js uses too). GBK and gb18030
/// decode with `encoding_rs` (WHATWG's decoder, whose output Node.js's ICU matches) in a decoder
/// made from a literal label (the `host_legacy_text` fragment). Shift_JIS, EUC-JP, Big5, EUC-KR
/// and ISO-2022-JP, which Node.js decodes with ICU's own converters, decode by tables the front
/// end derives from Node.js (the `host_table_text` fragment; ISO-2022-JP runs a port of ICU's
/// converter over its table); a decoder made for one from a label computed at run time panics
/// rather than decoding differently. The tables below are generated from Node.js's own
/// (`test/host-platform.test.mjs` checks them). Std only, but for that fragment.
pub mod __tsr_host_encoding {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::vec::Vec;

    /// A `TextDecoder`: its encoding (an index of `NAMES`) and options. It is an object with
    /// identity: copies of one decoder are `===`, two decoders made alike are not.
    #[derive(Clone, Debug)]
    pub struct TextDecoder {
        encoding: u8,
        fatal: bool,
        ignore_bom: bool,
        stream: ::std::sync::Arc<::std::sync::Mutex<Stream>>,
        /// How a GBK or gb18030 decoder decodes (from the `host_legacy_text` fragment), or a
        /// Shift_JIS, EUC-JP, Big5, EUC-KR or ISO-2022-JP decoder (the `host_table_text` fragment).
        legacy: Option<LegacyChunk>,
        /// The decoding table of a Shift_JIS, EUC-JP, Big5, EUC-KR or ISO-2022-JP decoder, which
        /// the front end derived from Node.js's own decoder (src/legacy-text.mjs).
        table: Option<::std::sync::Arc<[u16]>>,
    }

    /// Decodes a chunk with a multi-byte legacy encoding: the decoder, its stream state, the
    /// bytes and whether more follow.
    type LegacyChunk = fn(&TextDecoder, &mut Stream, &[u8], bool) -> Result<Vec<u16>, Error>;

    /// At most three trailing bytes: a UTF-8 prefix or a UTF-16 high surrogate
    /// followed by a partial code unit. Aliases share the same pending input.
    #[derive(Debug, Default)]
    struct Stream {
        pending: Vec<u8>,
        started: bool,
        /// A legacy decoder's own state.
        legacy: Option<::std::boxed::Box<dyn ::std::any::Any + Send>>,
    }

    impl PartialEq for TextDecoder {
        fn eq(&self, other: &Self) -> bool {
            ::std::sync::Arc::ptr_eq(&self.stream, &other.stream)
        }
    }

    impl Eq for TextDecoder {}

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    /// The encoding a label names, as Node.js's `getEncodingFromLabel` finds it.
    fn lookup(label: &[u16]) -> Option<u8> {
        let find = |text: &str| {
            LABELS
                .binary_search_by(|(known, _)| (*known).cmp(text))
                .ok()
                .map(|at| LABELS[at].1)
        };
        let text = ::std::string::String::from_utf16(label).ok();
        if let Some(found) = text.as_deref().and_then(find) {
            return Some(found);
        }
        let lower = ::std::string::String::from_utf16_lossy(label).to_lowercase();
        find(lower.trim_matches(['\t', '\n', '\u{c}', '\r', ' ']))
    }

    /// `new TextDecoder(label, { fatal, ignoreBOM })`.
    pub fn text_decoder(
        label: &[u16],
        fatal: bool,
        ignore_bom: bool,
    ) -> Result<TextDecoder, Error> {
        make_decoder(label, fatal, ignore_bom, None, &[])
    }

    /// A decoder; `legacy` decodes the encodings in `legacy_names`.
    fn make_decoder(
        label: &[u16],
        fatal: bool,
        ignore_bom: bool,
        legacy: Option<LegacyChunk>,
        legacy_names: &[&str],
    ) -> Result<TextDecoder, Error> {
        let Some(encoding) = lookup(label) else {
            let mut message = units("The \"");
            message.extend_from_slice(label);
            message.extend(units("\" encoding is not supported"));
            return Err(Error::new("RangeError", message));
        };
        let name = NAMES[usize::from(encoding)];
        if name == "replacement" {
            return Err(Error::new(
                "RangeError",
                units("The \"replacement\" encoding is not supported"),
            ));
        }
        let legacy = legacy.filter(|_| legacy_names.contains(&name));
        if usize::from(encoding) < FIRST_SINGLE_BYTE
            && !name.starts_with("utf-")
            && legacy.is_none()
        {
            ::std::panic!("TextDecoder: the {name} encoding is not supported by compiled code");
        }
        if fatal {
            first_hebrew(usize::from(encoding));
        }
        Ok(TextDecoder {
            encoding,
            fatal,
            ignore_bom,
            stream: ::std::sync::Arc::default(),
            legacy,
            table: None,
        })
    }

    /// A private module decoder whose label was checked during conversion.
    pub fn known_decoder(label: &[u16], fatal: bool, ignore_bom: bool) -> TextDecoder {
        text_decoder(label, fatal, ignore_bom).expect("validated TextDecoder label")
    }

    /// `decoder.encoding`.
    pub fn encoding(decoder: TextDecoder) -> Vec<u16> {
        units(NAMES[usize::from(decoder.encoding)])
    }

    /// `decoder.fatal`.
    pub fn fatal(decoder: TextDecoder) -> bool {
        decoder.fatal
    }

    /// `decoder.ignoreBOM`.
    pub fn ignore_bom(decoder: TextDecoder) -> bool {
        decoder.ignore_bom
    }

    fn invalid(name: &str) -> Error {
        Error::new(
            "TypeError",
            units(&::std::format!(
                "The encoded data was not valid for encoding {name}"
            )),
        )
    }

    /// `decoder.decode(bytes)`.
    pub fn decode(decoder: TextDecoder, bytes: &[u8]) -> Result<Vec<u16>, Error> {
        decode_chunk(decoder, bytes, false)
    }

    pub fn decode_empty(decoder: TextDecoder, stream: bool) -> Result<Vec<u16>, Error> {
        decode_chunk(decoder, &[], stream)
    }

    /// Find a potentially valid, incomplete UTF-8 sequence, even when malformed
    /// bytes earlier in the chunk will decode to U+FFFD.
    fn utf8_end(bytes: &[u8]) -> usize {
        let start = bytes.len().saturating_sub(3);
        for at in start..bytes.len() {
            if bytes[at] >= 0xC2
                && ::core::str::from_utf8(&bytes[at..])
                    .is_err_and(|e| e.valid_up_to() == 0 && e.error_len().is_none())
            {
                return at;
            }
        }
        bytes.len()
    }

    pub fn decode_chunk(
        decoder: TextDecoder,
        bytes: &[u8],
        stream: bool,
    ) -> Result<Vec<u16>, Error> {
        let index = usize::from(decoder.encoding);
        let name = NAMES[index];
        if index >= FIRST_SINGLE_BYTE {
            return single_byte(index, decoder.fatal, bytes);
        }
        let mut state = decoder
            .stream
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner);
        if let Some(legacy) = decoder.legacy {
            return legacy(&decoder, &mut state, bytes, stream);
        }
        let joined;
        let continued = !state.pending.is_empty();
        let bytes = if continued {
            joined = [state.pending.as_slice(), bytes].concat();
            state.pending.clear();
            &joined
        } else {
            bytes
        };
        let unit = if name == "utf-16le" {
            u16::from_le_bytes
        } else {
            u16::from_be_bytes
        };
        let end = if !stream {
            bytes.len()
        } else if name == "utf-8" {
            utf8_end(bytes)
        } else {
            let (pairs, _) = bytes.as_chunks::<2>();
            // When ICU resumes a buffered UTF-16 sequence and encounters an
            // unpaired high surrogate, a fatal streaming call leaves the first
            // byte of the following unit buffered. A final flush discards it.
            if continued
                && decoder.fatal
                && pairs.len() >= 2
                && (0xD800..=0xDBFF).contains(&unit(pairs[0]))
                && !(0xDC00..=0xDFFF).contains(&unit(pairs[1]))
            {
                state.pending.push(pairs[1][0]);
                return Err(invalid(name));
            }
            let high = pairs
                .last()
                .is_some_and(|pair| (0xD800..=0xDBFF).contains(&unit(*pair)));
            (pairs.len() - usize::from(high)) * 2
        };
        let (chunk, pending) = bytes.split_at(end);
        // A flush closes the stream even on failure. A fatal error mid-stream
        // discards the pending sequence without changing the prior BOM decision.
        let first = !state.started;
        if !stream {
            state.started = false;
        }
        let mut out = if name == "utf-8" {
            if chunk.is_ascii() {
                chunk.iter().copied().map(u16::from).collect()
            } else if decoder.fatal {
                units(::core::str::from_utf8(chunk).map_err(|_| invalid(name))?)
            } else {
                units(&::std::string::String::from_utf8_lossy(chunk))
            }
        } else {
            utf16(chunk, unit, decoder.fatal, name)?
        };
        state.pending.extend_from_slice(pending);
        if !out.is_empty() {
            state.started = stream;
            if first && !decoder.ignore_bom && out[0] == 0xFEFF {
                out.remove(0);
            }
        }
        Ok(out)
    }

    /// `new TextDecoder(label, { fatal }).decode(bytes)` of a single-byte encoding the front end
    /// resolved (`encoding` is its index in `NAMES`).
    pub fn decode_single_byte(encoding: u32, fatal: bool, bytes: &[u8]) -> Result<Vec<u16>, Error> {
        if fatal {
            first_hebrew(encoding as usize);
        }
        single_byte(encoding as usize, fatal, bytes)
    }

    /// Node.js caches one fatal decoder for ISO-8859-8 and ISO-8859-8-I (they decode alike),
    /// and its error names the encoding of the first one made in the process: the index of
    /// that encoding, once one is made.
    static HEBREW: ::std::sync::atomic::AtomicUsize = ::std::sync::atomic::AtomicUsize::new(0);

    /// The encoding a fatal decoder of `index` names in its error (recording the first
    /// ISO-8859-8 one).
    fn first_hebrew(index: usize) -> usize {
        use ::std::sync::atomic::Ordering;
        if !NAMES[index].starts_with("iso-8859-8") {
            return index;
        }
        match HEBREW.compare_exchange(0, index, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => index,
            Err(first) => first,
        }
    }

    fn single_byte(index: usize, fatal: bool, bytes: &[u8]) -> Result<Vec<u16>, Error> {
        let high = &HIGH[index - FIRST_SINGLE_BYTE];
        let out: Vec<u16> = bytes
            .iter()
            .map(|&byte| {
                if byte < 0x80 {
                    u16::from(byte)
                } else {
                    high[usize::from(byte - 0x80)]
                }
            })
            .collect();
        if fatal && out.contains(&0xFFFD) {
            return Err(invalid(NAMES[first_hebrew(index)]));
        }
        Ok(out)
    }

    /// WHATWG's UTF-16 decoder: an unpaired surrogate or a final odd byte is an error (U+FFFD).
    fn utf16(
        bytes: &[u8],
        unit: fn([u8; 2]) -> u16,
        fatal: bool,
        name: &str,
    ) -> Result<Vec<u16>, Error> {
        let (pairs, remainder) = bytes.as_chunks::<2>();
        let mut out = Vec::with_capacity(pairs.len() + 1);
        let mut pending = None;
        let mut errors = false;
        for pair in pairs {
            let unit = unit(*pair);
            if let Some(high) = pending.take() {
                if (0xDC00..=0xDFFF).contains(&unit) {
                    out.extend_from_slice(&[high, unit]);
                    continue;
                }
                errors = true;
                out.push(0xFFFD);
            }
            if (0xD800..=0xDBFF).contains(&unit) {
                pending = Some(unit);
            } else if (0xDC00..=0xDFFF).contains(&unit) {
                errors = true;
                out.push(0xFFFD);
            } else {
                out.push(unit);
            }
        }
        // A pending high surrogate and a final odd byte are one error together.
        if !remainder.is_empty() || pending.is_some() {
            errors = true;
            out.push(0xFFFD);
        }
        if fatal && errors {
            return Err(invalid(name));
        }
        Ok(out)
    }

    // @helper host_legacy_text
    /// `new TextDecoder(label, { fatal, ignoreBOM })` with a literal label naming GBK or
    /// gb18030.
    pub fn text_decoder_legacy(
        label: &[u16],
        fatal: bool,
        ignore_bom: bool,
    ) -> Result<TextDecoder, Error> {
        make_decoder(
            label,
            fatal,
            ignore_bom,
            Some(gb18030_chunk),
            &["gbk", "gb18030"],
        )
    }

    /// A gb18030 stream: `encoding_rs`'s decoder, and the bytes of the unfinished sequence
    /// (first, second and third byte, 0 when absent) as WHATWG's decoder holds them.
    struct Gb18030 {
        decoder: ::encoding_rs::Decoder,
        held: [u8; 3],
    }

    impl Gb18030 {
        fn new() -> Self {
            Gb18030 {
                decoder: ::encoding_rs::GB18030.new_decoder_without_bom_handling(),
                held: [0; 3],
            }
        }
    }

    /// What one byte does to an unfinished gb18030 sequence.
    #[derive(PartialEq)]
    enum Step {
        Pending,
        Finished,
        Malformed,
    }

    /// WHATWG's gb18030 decoder, but for the code points: how `byte` advances the sequence.
    fn gb18030_step(held: &mut [u8; 3], byte: u8) -> Step {
        let lead = (0x81..=0xFE).contains(&byte);
        let digit = byte.is_ascii_digit();
        let [first, second, third] = *held;
        if third != 0 {
            if digit {
                *held = [0; 3];
                return Step::Finished;
            }
            // The second byte is reprocessed (ASCII), then the third, a lead, then this byte.
            *held = [third, 0, 0];
            gb18030_step(held, byte);
            return Step::Malformed;
        }
        if second != 0 {
            if lead {
                held[2] = byte;
                return Step::Pending;
            }
            *held = [0; 3];
            return Step::Malformed;
        }
        if first != 0 {
            if digit {
                held[1] = byte;
                return Step::Pending;
            }
            *held = [0; 3];
            return Step::Finished;
        }
        if lead {
            held[0] = byte;
            return Step::Pending;
        }
        Step::Finished
    }

    fn gb18030_chunk(
        decoder: &TextDecoder,
        state: &mut Stream,
        bytes: &[u8],
        stream: bool,
    ) -> Result<Vec<u16>, Error> {
        let name = NAMES[usize::from(decoder.encoding)];
        let gb = state
            .legacy
            .get_or_insert_with(|| ::std::boxed::Box::new(Gb18030::new()))
            .downcast_mut::<Gb18030>()
            .expect("a gb18030 stream");
        // Node.js's ICU mishandles a malformed four-byte sequence whose first two or three
        // bytes came in an earlier chunk (it throws or drops bytes even when not fatal), so
        // compiled code does not guess.
        let continued = gb.held[1] != 0;
        let mut held = gb.held;
        for (at, &byte) in bytes.iter().enumerate() {
            let step = gb18030_step(&mut held, byte);
            if continued && at < 2 && step != Step::Pending {
                if step == Step::Malformed && !decoder.fatal {
                    ::std::panic!(
                        "TextDecoder: a malformed {name} sequence split across streamed chunks is not supported by compiled code"
                    );
                }
                break;
            }
        }
        let last = !stream;
        let mut out = Vec::new();
        let mut input = bytes;
        let mut failed = false;
        loop {
            let room = gb
                .decoder
                .max_utf16_buffer_length(input.len())
                .expect("a chunk that fits in memory");
            let start = out.len();
            out.resize(start + room, 0);
            if decoder.fatal {
                let (result, read, written) =
                    gb.decoder
                        .decode_to_utf16_without_replacement(input, &mut out[start..], last);
                out.truncate(start + written);
                input = &input[read..];
                match result {
                    ::encoding_rs::DecoderResult::InputEmpty => break,
                    ::encoding_rs::DecoderResult::OutputFull => {}
                    ::encoding_rs::DecoderResult::Malformed(..) => {
                        failed = true;
                        break;
                    }
                }
            } else {
                let (result, read, written, _) =
                    gb.decoder.decode_to_utf16(input, &mut out[start..], last);
                out.truncate(start + written);
                input = &input[read..];
                if result == ::encoding_rs::CoderResult::InputEmpty {
                    break;
                }
            }
        }
        // A flush, and a fatal error, start the next chunk afresh.
        if failed || last {
            *gb = Gb18030::new();
        } else {
            gb.held = held;
        }
        if failed {
            return Err(invalid(name));
        }
        Ok(out)
    }
    // @end-helper

    // @helper host_legacy_table_text
    /// `new TextDecoder(label, { fatal, ignoreBOM })` when `label` is chosen at run time and
    /// may name both GBK/gb18030 and a table encoding.
    pub fn text_decoder_legacy_table(
        label: &[u16],
        fatal: bool,
        ignore_bom: bool,
        table: &[u16],
    ) -> Result<TextDecoder, Error> {
        if let Some(encoding) = lookup(label)
            && matches!(NAMES[usize::from(encoding)], "gbk" | "gb18030")
        {
            return text_decoder_legacy(label, fatal, ignore_bom);
        }
        text_decoder_table(label, fatal, ignore_bom, table)
    }
    // @end-helper

    // @helper host_table_text
    /// `new TextDecoder(label, { fatal, ignoreBOM })` for Shift_JIS, EUC-JP, Big5, EUC-KR or
    /// ISO-2022-JP, with either one table (literal label) or a packed multi-table (`'M'`, for a
    /// label whose checked type is a union of literals).
    pub fn text_decoder_table(
        label: &[u16],
        fatal: bool,
        ignore_bom: bool,
        table: &[u16],
    ) -> Result<TextDecoder, Error> {
        if table.first() == Some(&u16::from(b'M')) {
            let Some(encoding) = lookup(label) else {
                let mut message = units("The \"");
                message.extend_from_slice(label);
                message.extend(units("\" encoding is not supported"));
                return Err(Error::new("RangeError", message));
            };
            let count = usize::from(table.get(1).copied().unwrap_or(0));
            let mut pos = 2;
            for _ in 0..count {
                let enc = table[pos];
                let len = (usize::from(table[pos + 1]) << 16) | usize::from(table[pos + 2]);
                let slice = &table[pos + 3..pos + 3 + len];
                pos += 3 + len;
                if enc == u16::from(encoding) {
                    return text_decoder_table(label, fatal, ignore_bom, slice);
                }
            }
            return text_decoder(label, fatal, ignore_bom);
        }
        let chunk: LegacyChunk = if table.first() == Some(&u16::from(b'J')) {
            iso2022jp_chunk
        } else {
            table_chunk
        };
        let mut decoder = make_decoder(
            label,
            fatal,
            ignore_bom,
            Some(chunk),
            &["shift_jis", "euc-jp", "big5", "euc-kr", "iso-2022-jp"],
        )?;
        decoder.table = Some(::std::sync::Arc::from(table));
        Ok(decoder)
    }

    /// ICU's ISO-2022-JP escape sequence tables (ucnv2022.cpp): the bytes an escape sequence
    /// can hold, the keys of the sequences and prefixes it knows, whether each is complete
    /// (0 a prefix, 1 complete, 2 complete for ISO-2022-JP), and the charset each designates
    /// (-1 none, 0x10 single shift 2).
    const ESCAPE_BYTES: [(u8, u8); 29] = [
        (27, 1),
        (36, 4),
        (37, 7),
        (38, 29),
        (40, 2),
        (41, 24),
        (42, 26),
        (43, 27),
        (45, 3),
        (46, 23),
        (47, 6),
        (64, 5),
        (65, 8),
        (66, 9),
        (67, 10),
        (68, 11),
        (69, 12),
        (70, 13),
        (71, 14),
        (72, 15),
        (73, 16),
        (74, 17),
        (75, 18),
        (76, 19),
        (77, 20),
        (78, 25),
        (79, 28),
        (82, 21),
        (90, 22),
    ];
    const ESCAPE_KEYS: [i32; 74] = [
        1, 34, 36, 39, 55, 57, 60, 61, 1093, 1096, 1097, 1098, 1099, 1100, 1101, 1102, 1103, 1104,
        1105, 1106, 1109, 1154, 1157, 1160, 1161, 1176, 1178, 1179, 1254, 1257, 1768, 1773, 1957,
        35105, 36933, 36936, 36937, 36938, 36939, 36940, 36942, 36943, 36944, 36945, 36946, 36947,
        36948, 37640, 37642, 37644, 37646, 37711, 37744, 37745, 37746, 37747, 37748, 40133, 40136,
        40138, 40139, 40140, 40141, 1123363, 35947624, 35947625, 35947626, 35947627, 35947629,
        35947630, 35947631, 35947635, 35947636, 35947638,
    ];
    const ESCAPE_PREFIXES: [usize; 13] = [0, 1, 2, 3, 4, 7, 21, 25, 26, 27, 28, 33, 63];
    const ESCAPE_MAYBE_COMPLETE: usize = 10;

    /// The charset an escape sequence (its index) designates for ISO-2022-JP.
    fn iso2022jp_designates(offset: usize) -> i8 {
        match offset {
            5 => 0x10,
            10 => 0,
            16 | 18 => 3,
            17 => 8,
            22 | 24 | 32 => 4,
            23 => 6,
            30 => 1,
            31 => 2,
            37 => 7,
            38 => 5,
            _ => -1,
        }
    }

    /// ICU's `getKey_2022`, its binary search included: (value, key, offset), value -1 for an
    /// invalid sequence, 0 a prefix, 1 complete, 2 complete but for generic ISO-2022.
    fn iso2022_key(byte: u8, key: i32) -> (i8, i32, usize) {
        let togo = ESCAPE_BYTES
            .iter()
            .find(|(b, _)| *b == byte)
            .map_or(0, |(_, n)| i32::from(*n));
        if togo == 0 {
            return (-1, 0, 0);
        }
        let togo = (key << 5) + togo;
        let (mut low, mut hi, mut oldmid) = (0usize, ESCAPE_KEYS.len(), 0usize);
        while hi != low {
            let mid = (hi + low) >> 1;
            if mid == oldmid {
                break;
            }
            match ESCAPE_KEYS[mid].cmp(&togo) {
                ::std::cmp::Ordering::Greater => hi = mid,
                ::std::cmp::Ordering::Less => low = mid,
                ::std::cmp::Ordering::Equal => {
                    let value = if ESCAPE_PREFIXES.contains(&mid) {
                        0
                    } else if mid == ESCAPE_MAYBE_COMPLETE {
                        2
                    } else {
                        1
                    };
                    return (value, togo, mid);
                }
            }
            oldmid = mid;
        }
        (-1, 0, 0)
    }

    /// The state of Node.js's ISO-2022-JP decoder: ICU's converter (version 0) and the
    /// framework around it (ucnv.cpp).
    #[derive(Default)]
    struct Iso2022Jp {
        /// The G0 charset: 0 ASCII, 3 JIS X 0201 Roman, 4 JIS X 0208, 8 half-width Katakana.
        g0: i8,
        /// An unfinished escape sequence's key.
        key: i32,
        /// The bytes of the unfinished or erroneous sequence (`toUBytes`).
        held: Vec<u8>,
        /// Whether the last escape sequence has had no text after it yet.
        empty_segment: bool,
        /// Bytes an erroneous escape sequence returned to read again (`preToU`).
        replay: Vec<u8>,
        /// Output that did not fit Node.js's buffer (`UCharErrorBuffer`).
        overflow: Vec<u16>,
    }

    #[derive(Clone, Copy, PartialEq)]
    enum Iso2022Error {
        None,
        Overflow,
        IllegalEscape,
        Callback,
    }

    /// One `decode` call, as Node.js's `ConverterObject::Decode` makes it: its output buffer
    /// holds twice the input's length (or the pending bytes', when flushing), ICU stops with
    /// an error when it fills, and a flush resets the converter.
    fn iso2022jp_chunk(
        decoder: &TextDecoder,
        state: &mut Stream,
        bytes: &[u8],
        stream: bool,
    ) -> Result<Vec<u16>, Error> {
        let table: &[u16] = decoder.table.as_deref().unwrap_or_default();
        let jp = state
            .legacy
            .get_or_insert_with(|| ::std::boxed::Box::new(Iso2022Jp::default()))
            .downcast_mut::<Iso2022Jp>()
            .expect("an ISO-2022-JP stream");
        let flush = !stream;
        let pending = if jp.replay.is_empty() {
            jp.held.len()
        } else {
            jp.replay.len()
        };
        let limit = 2 * if flush {
            bytes.len().max(pending)
        } else {
            bytes.len()
        };
        let mut out = Vec::with_capacity(limit);
        let ok = iso2022jp_run(jp, table, bytes, flush, decoder.fatal, limit, &mut out);
        if flush {
            *jp = Iso2022Jp::default();
        }
        if ok {
            Ok(out)
        } else {
            Err(invalid("iso-2022-jp"))
        }
    }

    /// The source ICU reads: the real input, or bytes it replays before it.
    struct Source<'a> {
        bytes: ::std::borrow::Cow<'a, [u8]>,
        at: usize,
        flush: bool,
    }

    /// Reads the bytes to replay first, if any: the real source to return to.
    fn iso2022jp_replay<'a>(jp: &mut Iso2022Jp, src: &mut Source<'a>) -> Option<Source<'a>> {
        if jp.replay.is_empty() {
            return None;
        }
        let replayed = Source {
            bytes: ::std::borrow::Cow::Owned(::std::mem::take(&mut jp.replay)),
            at: 0,
            flush: false,
        };
        Some(::std::mem::replace(src, replayed))
    }

    /// `ucnv_toUnicode` with `_toUnicodeWithCallback`: whether it succeeded.
    fn iso2022jp_run(
        jp: &mut Iso2022Jp,
        table: &[u16],
        bytes: &[u8],
        flush: bool,
        fatal: bool,
        limit: usize,
        out: &mut Vec<u16>,
    ) -> bool {
        while !jp.overflow.is_empty() {
            if out.len() == limit {
                return false;
            }
            out.push(jp.overflow.remove(0));
        }
        if !flush && bytes.is_empty() && jp.replay.is_empty() {
            return true;
        }
        let mut src = Source {
            bytes: ::std::borrow::Cow::Borrowed(bytes),
            at: 0,
            flush,
        };
        let mut real = iso2022jp_replay(jp, &mut src);
        let mut err = Iso2022Error::None;
        loop {
            let mut saw_end = false;
            if err == Iso2022Error::None {
                err = iso2022jp_convert(jp, table, &mut src, limit, out);
                saw_end = err == Iso2022Error::None
                    && src.flush
                    && src.at == src.bytes.len()
                    && jp.held.is_empty();
            }
            let mut called = false;
            loop {
                if !jp.replay.is_empty() {
                    if real.is_some() {
                        ::std::panic!("TextDecoder: ISO-2022-JP replayed bytes twice");
                    }
                    real = iso2022jp_replay(jp, &mut src);
                }
                if err == Iso2022Error::None {
                    if src.at < src.bytes.len() {
                        break;
                    }
                    if let Some(source) = real.take() {
                        src = source;
                        break;
                    }
                    if src.flush && !jp.held.is_empty() {
                        err = Iso2022Error::Callback;
                        called = false;
                    } else {
                        if src.flush && !saw_end {
                            break;
                        }
                        return true;
                    }
                }
                if called || err == Iso2022Error::Overflow {
                    if real.is_some() {
                        jp.replay = src.bytes[src.at..].to_vec();
                    }
                    return false;
                }
                jp.held.clear();
                if !fatal {
                    err = Iso2022Error::None;
                    if out.len() < limit {
                        out.push(0xFFFD);
                    } else {
                        jp.overflow.push(0xFFFD);
                        err = Iso2022Error::Overflow;
                    }
                }
                called = true;
            }
        }
    }

    /// ICU's `UConverter_toUnicode_ISO_2022_JP_OFFSETS_LOGIC` for version 0.
    fn iso2022jp_convert(
        jp: &mut Iso2022Jp,
        table: &[u16],
        src: &mut Source<'_>,
        limit: usize,
        out: &mut Vec<u16>,
    ) -> Iso2022Error {
        if jp.key != 0 {
            let err = iso2022jp_escape(jp, src);
            if err != Iso2022Error::None {
                return err;
            }
        } else if jp.held.len() == 1 && src.at < src.bytes.len() && out.len() < limit {
            let lead = jp.held[0];
            jp.held.clear();
            let err = iso2022jp_trail(jp, table, src, lead, out);
            if err != Iso2022Error::None {
                return err;
            }
        }
        while src.at < src.bytes.len() {
            if out.len() >= limit {
                return Iso2022Error::Overflow;
            }
            let byte = src.bytes[src.at];
            src.at += 1;
            match byte {
                0x0E | 0x0F => {
                    jp.empty_segment = false;
                    jp.held = ::std::vec![byte];
                    return Iso2022Error::Callback;
                }
                0x1B => {
                    src.at -= 1;
                    let err = iso2022jp_escape(jp, src);
                    if err != Iso2022Error::None {
                        return err;
                    }
                    continue;
                }
                // A line ends a JIS X 0208 or Katakana run.
                0x0A | 0x0D if jp.g0 != 0 && jp.g0 != 3 => jp.g0 = 0,
                _ => {}
            }
            jp.empty_segment = false;
            let unit = match jp.g0 {
                0 => (byte <= 0x7F).then_some(u16::from(byte)),
                3 => (byte <= 0x7F).then_some(match byte {
                    0x5C => 0xA5,
                    0x7E => 0x203E,
                    _ => u16::from(byte),
                }),
                8 => (0x21..=0x5F)
                    .contains(&byte)
                    .then_some(u16::from(byte) + (0xFF61 - 0x21)),
                _ => {
                    if src.at < src.bytes.len() {
                        let err = iso2022jp_trail(jp, table, src, byte, out);
                        if err != Iso2022Error::None {
                            return err;
                        }
                    } else {
                        jp.held = ::std::vec![byte];
                        return Iso2022Error::None;
                    }
                    continue;
                }
            };
            match unit {
                Some(unit) => out.push(unit),
                None => {
                    jp.held = ::std::vec![byte];
                    return Iso2022Error::Callback;
                }
            }
        }
        Iso2022Error::None
    }

    /// A JIS X 0208 lead byte and the byte after it (ICU's `getTrailByte`).
    fn iso2022jp_trail(
        jp: &mut Iso2022Jp,
        table: &[u16],
        src: &mut Source<'_>,
        lead: u8,
        out: &mut Vec<u16>,
    ) -> Iso2022Error {
        let trail = src.bytes[src.at];
        let lead_ok = (0x21..=0x7E).contains(&lead);
        let trail_ok = (0x21..=0x7E).contains(&trail);
        if lead_ok && trail_ok {
            src.at += 1;
            let index = 1 + usize::from(lead - 0x21) * 94 + usize::from(trail - 0x21);
            let unit = table.get(index).copied().unwrap_or(0xFFFD);
            if unit == 0xFFFD {
                jp.held = ::std::vec![lead, trail];
                return Iso2022Error::Callback;
            }
            out.push(unit);
            return Iso2022Error::None;
        }
        let control = trail < 0x20 && (1u32 << trail) & 0x0800_C000 != 0;
        if !(trail_ok || control) {
            src.at += 1;
            jp.held = ::std::vec![lead, trail];
        } else {
            jp.held = ::std::vec![lead];
        }
        Iso2022Error::Callback
    }

    /// An escape sequence, from its start or continuing one an earlier chunk began (ICU's
    /// `changeState_2022` and the empty segment check after it).
    fn iso2022jp_escape(jp: &mut Iso2022Jp, src: &mut Source<'_>) -> Iso2022Error {
        let initial = jp.held.len();
        let start = src.at;
        let mut value = 0i8;
        let mut key = jp.key;
        let mut offset = 0usize;
        while src.at < src.bytes.len() {
            let byte = src.bytes[src.at];
            src.at += 1;
            jp.held.push(byte);
            (value, key, offset) = iso2022_key(byte, key);
            match value {
                0 => continue,
                1 | 2 => {
                    value = 1;
                    key = 0;
                }
                _ => {}
            }
            break;
        }
        jp.key = key;
        let mut err = Iso2022Error::None;
        if value != 0 {
            if value < 0 {
                err = Iso2022Error::IllegalEscape;
            } else {
                match iso2022jp_designates(offset) {
                    // Single shift 2 before a G2 designation (which version 0 never makes).
                    0x10 => err = Iso2022Error::IllegalEscape,
                    charset @ (0 | 3 | 4 | 8) => jp.g0 = charset,
                    _ => err = Iso2022Error::Callback,
                }
            }
            if err == Iso2022Error::None {
                jp.held.clear();
            } else if err == Iso2022Error::IllegalEscape && jp.held.len() > 1 {
                // Only the ESC is the error: the bytes after it are read again, those of an
                // earlier chunk from the replay buffer.
                let back = jp.held.len() - 1;
                let this_chunk = jp.held.len() - initial;
                if back <= this_chunk {
                    src.at -= back;
                } else {
                    jp.replay = jp.held[1..1 + back - this_chunk].to_vec();
                    src.at -= this_chunk;
                }
                jp.held.truncate(1);
            }
        }
        // ISO-2022-JP: an escape sequence right after another is an error (the whole sequence).
        if jp.key == 0 && err == Iso2022Error::None && jp.empty_segment {
            err = Iso2022Error::Callback;
            jp.held = ::std::vec![0x1B; initial + src.at - start];
        }
        if err != Iso2022Error::None {
            jp.empty_segment = false;
            return Iso2022Error::Callback;
        }
        if jp.key == 0 {
            jp.empty_segment = true;
        }
        Iso2022Error::None
    }

    /// Table markers: U+FFFD, then decode the last byte (or two bytes) again; and a longer
    /// sequence.
    const AGAIN_ONE: u16 = 0xFFFF;
    const AGAIN_TWO: u16 = 0xFFFE;
    const READ_MORE: u16 = 0xFFFC;

    /// Decodes a chunk with a table (see src/legacy-text.mjs for its layout). The unfinished
    /// sequence of a streamed chunk waits in the stream's pending bytes.
    fn table_chunk(
        decoder: &TextDecoder,
        state: &mut Stream,
        bytes: &[u8],
        stream: bool,
    ) -> Result<Vec<u16>, Error> {
        let name = NAMES[usize::from(decoder.encoding)];
        let table: &[u16] = decoder.table.as_deref().unwrap_or_default();
        let at = |index: usize| table.get(index).copied().unwrap_or(0xFFFD);
        let prefixes = usize::from(at(513));
        let rows = 514 + prefixes * 3;
        let row = |r: u16, index: usize| at(rows + (usize::from(r).max(1) - 1) * 257 + index);
        let prefix_row = |lead: u8, second: u8| {
            (0..prefixes)
                .map(|n| 514 + n * 3)
                .find(|&p| at(p) == u16::from(lead) && at(p + 1) == u16::from(second))
                .map_or(0, |p| at(p + 2))
        };
        let three_byte_lead = |lead: u8| (0..prefixes).any(|n| at(514 + n * 3) == u16::from(lead));
        // Node.js's ICU mishandles some malformed three-byte sequences (EUC-JP's 0x8F) whose
        // first bytes came in an earlier chunk (it throws even when not fatal, or decodes bytes
        // twice), so compiled code does not guess.
        let split = || -> ! {
            ::std::panic!(
                "TextDecoder: a malformed {name} sequence split across streamed chunks is not supported by compiled code"
            )
        };
        let held = state.pending.len();
        let joined: Vec<u8> = [state.pending.as_slice(), bytes].concat();
        state.pending.clear();
        let input = joined.as_slice();
        let mut out = Vec::with_capacity(input.len());
        let mut i = 0;
        while i < input.len() {
            let lead = input[i];
            let single = at(1 + usize::from(lead));
            if single != READ_MORE {
                out.push(single);
                i += 1;
                continue;
            }
            let r = at(257 + usize::from(lead));
            let Some(&second) = input.get(i + 1) else {
                if stream {
                    state.pending.extend_from_slice(&input[i..]);
                    break;
                }
                out.push(row(r, 256));
                i += 1;
                continue;
            };
            let entry = row(r, usize::from(second));
            if i == 0
                && held == 1
                && three_byte_lead(lead)
                && entry != READ_MORE
                && entry != AGAIN_ONE
            {
                split();
            }
            if entry == AGAIN_ONE {
                out.push(0xFFFD);
                i += 1;
                continue;
            }
            if entry != READ_MORE {
                out.push(entry);
                i += 2;
                continue;
            }
            let r3 = prefix_row(lead, second);
            let Some(&third) = input.get(i + 2) else {
                if stream {
                    state.pending.extend_from_slice(&input[i..]);
                    break;
                }
                let end = row(r3, 256);
                if end == AGAIN_ONE {
                    out.push(0xFFFD);
                    i += 1;
                } else {
                    out.push(end);
                    i += 2;
                }
                continue;
            };
            let entry = row(r3, usize::from(third));
            if i == 0 && held >= 2 && entry == AGAIN_TWO {
                split();
            }
            match entry {
                AGAIN_ONE => {
                    out.push(0xFFFD);
                    i += 2;
                }
                AGAIN_TWO => {
                    out.push(0xFFFD);
                    i += 1;
                }
                unit => {
                    out.push(unit);
                    i += 3;
                }
            }
        }
        // Every U+FFFD is an error (no sequence decodes to it): a fatal decoder throws and
        // starts the next chunk afresh.
        if decoder.fatal && out.contains(&0xFFFD) {
            state.pending.clear();
            return Err(invalid(name));
        }
        Ok(out)
    }
    // @end-helper

    /// The encodings, by index: the ones Node.js decodes with ICU, then the single-byte ones.
    pub const NAMES: [&str; 40] = [
        "big5",
        "euc-jp",
        "euc-kr",
        "gb18030",
        "gbk",
        "iso-2022-jp",
        "replacement",
        "shift_jis",
        "utf-16be",
        "utf-16le",
        "utf-8",
        "ibm866",
        "iso-8859-10",
        "iso-8859-13",
        "iso-8859-14",
        "iso-8859-15",
        "iso-8859-16",
        "iso-8859-2",
        "iso-8859-3",
        "iso-8859-4",
        "iso-8859-5",
        "iso-8859-6",
        "iso-8859-7",
        "iso-8859-8",
        "iso-8859-8-i",
        "koi8-r",
        "koi8-u",
        "macintosh",
        "windows-1250",
        "windows-1251",
        "windows-1252",
        "windows-1253",
        "windows-1254",
        "windows-1255",
        "windows-1256",
        "windows-1257",
        "windows-1258",
        "windows-874",
        "x-mac-cyrillic",
        "x-user-defined",
    ];
    /// The first single-byte encoding in `NAMES`.
    const FIRST_SINGLE_BYTE: usize = 11;
    /// WHATWG's labels (as Node.js lists them), sorted, with their encoding's index.
    const LABELS: [(&str, u8); 228] = [
        ("866", 11),
        ("ansi_x3.4-1968", 30),
        ("arabic", 21),
        ("ascii", 30),
        ("asmo-708", 21),
        ("big5", 0),
        ("big5-hkscs", 0),
        ("chinese", 4),
        ("cn-big5", 0),
        ("cp1250", 28),
        ("cp1251", 29),
        ("cp1252", 30),
        ("cp1253", 31),
        ("cp1254", 32),
        ("cp1255", 33),
        ("cp1256", 34),
        ("cp1257", 35),
        ("cp1258", 36),
        ("cp819", 30),
        ("cp866", 11),
        ("csbig5", 0),
        ("cseuckr", 2),
        ("cseucpkdfmtjapanese", 1),
        ("csgb2312", 4),
        ("csibm866", 11),
        ("csiso2022jp", 5),
        ("csiso2022kr", 6),
        ("csiso58gb231280", 4),
        ("csiso88596e", 21),
        ("csiso88596i", 21),
        ("csiso88598e", 23),
        ("csiso88598i", 24),
        ("csisolatin1", 30),
        ("csisolatin2", 17),
        ("csisolatin3", 18),
        ("csisolatin4", 19),
        ("csisolatin5", 32),
        ("csisolatin6", 12),
        ("csisolatin9", 15),
        ("csisolatinarabic", 21),
        ("csisolatincyrillic", 20),
        ("csisolatingreek", 22),
        ("csisolatinhebrew", 23),
        ("cskoi8r", 25),
        ("csksc56011987", 2),
        ("csmacintosh", 27),
        ("csshiftjis", 7),
        ("csunicode", 9),
        ("cyrillic", 20),
        ("dos-874", 37),
        ("ecma-114", 21),
        ("ecma-118", 22),
        ("elot_928", 22),
        ("euc-jp", 1),
        ("euc-kr", 2),
        ("gb18030", 3),
        ("gb2312", 4),
        ("gb_2312", 4),
        ("gb_2312-80", 4),
        ("gbk", 4),
        ("greek", 22),
        ("greek8", 22),
        ("hebrew", 23),
        ("hz-gb-2312", 6),
        ("ibm819", 30),
        ("ibm866", 11),
        ("iso-10646-ucs-2", 9),
        ("iso-2022-cn", 6),
        ("iso-2022-cn-ext", 6),
        ("iso-2022-jp", 5),
        ("iso-2022-kr", 6),
        ("iso-8859-1", 30),
        ("iso-8859-10", 12),
        ("iso-8859-11", 37),
        ("iso-8859-13", 13),
        ("iso-8859-14", 14),
        ("iso-8859-15", 15),
        ("iso-8859-16", 16),
        ("iso-8859-2", 17),
        ("iso-8859-3", 18),
        ("iso-8859-4", 19),
        ("iso-8859-5", 20),
        ("iso-8859-6", 21),
        ("iso-8859-6-e", 21),
        ("iso-8859-6-i", 21),
        ("iso-8859-7", 22),
        ("iso-8859-8", 23),
        ("iso-8859-8-e", 23),
        ("iso-8859-8-i", 24),
        ("iso-8859-9", 32),
        ("iso-ir-100", 30),
        ("iso-ir-101", 17),
        ("iso-ir-109", 18),
        ("iso-ir-110", 19),
        ("iso-ir-126", 22),
        ("iso-ir-127", 21),
        ("iso-ir-138", 23),
        ("iso-ir-144", 20),
        ("iso-ir-148", 32),
        ("iso-ir-149", 2),
        ("iso-ir-157", 12),
        ("iso-ir-58", 4),
        ("iso8859-1", 30),
        ("iso8859-10", 12),
        ("iso8859-11", 37),
        ("iso8859-13", 13),
        ("iso8859-14", 14),
        ("iso8859-15", 15),
        ("iso8859-2", 17),
        ("iso8859-3", 18),
        ("iso8859-4", 19),
        ("iso8859-5", 20),
        ("iso8859-6", 21),
        ("iso8859-7", 22),
        ("iso8859-8", 23),
        ("iso8859-9", 32),
        ("iso88591", 30),
        ("iso885910", 12),
        ("iso885911", 37),
        ("iso885913", 13),
        ("iso885914", 14),
        ("iso885915", 15),
        ("iso88592", 17),
        ("iso88593", 18),
        ("iso88594", 19),
        ("iso88595", 20),
        ("iso88596", 21),
        ("iso88597", 22),
        ("iso88598", 23),
        ("iso88599", 32),
        ("iso_8859-1", 30),
        ("iso_8859-15", 15),
        ("iso_8859-1:1987", 30),
        ("iso_8859-2", 17),
        ("iso_8859-2:1987", 17),
        ("iso_8859-3", 18),
        ("iso_8859-3:1988", 18),
        ("iso_8859-4", 19),
        ("iso_8859-4:1988", 19),
        ("iso_8859-5", 20),
        ("iso_8859-5:1988", 20),
        ("iso_8859-6", 21),
        ("iso_8859-6:1987", 21),
        ("iso_8859-7", 22),
        ("iso_8859-7:1987", 22),
        ("iso_8859-8", 23),
        ("iso_8859-8:1988", 23),
        ("iso_8859-9", 32),
        ("iso_8859-9:1989", 32),
        ("koi", 25),
        ("koi8", 25),
        ("koi8-r", 25),
        ("koi8-ru", 26),
        ("koi8-u", 26),
        ("koi8_r", 25),
        ("korean", 2),
        ("ks_c_5601-1987", 2),
        ("ks_c_5601-1989", 2),
        ("ksc5601", 2),
        ("ksc_5601", 2),
        ("l1", 30),
        ("l2", 17),
        ("l3", 18),
        ("l4", 19),
        ("l5", 32),
        ("l6", 12),
        ("l9", 15),
        ("latin1", 30),
        ("latin2", 17),
        ("latin3", 18),
        ("latin4", 19),
        ("latin5", 32),
        ("latin6", 12),
        ("logical", 24),
        ("mac", 27),
        ("macintosh", 27),
        ("ms932", 7),
        ("ms_kanji", 7),
        ("replacement", 6),
        ("shift-jis", 7),
        ("shift_jis", 7),
        ("sjis", 7),
        ("sun_eu_greek", 22),
        ("tis-620", 37),
        ("ucs-2", 9),
        ("unicode", 9),
        ("unicode-1-1-utf-8", 10),
        ("unicode11utf8", 10),
        ("unicode20utf8", 10),
        ("unicodefeff", 9),
        ("unicodefffe", 8),
        ("us-ascii", 30),
        ("utf-16", 9),
        ("utf-16be", 8),
        ("utf-16le", 9),
        ("utf-8", 10),
        ("utf8", 10),
        ("visual", 23),
        ("windows-1250", 28),
        ("windows-1251", 29),
        ("windows-1252", 30),
        ("windows-1253", 31),
        ("windows-1254", 32),
        ("windows-1255", 33),
        ("windows-1256", 34),
        ("windows-1257", 35),
        ("windows-1258", 36),
        ("windows-31j", 7),
        ("windows-874", 37),
        ("windows-949", 2),
        ("x-cp1250", 28),
        ("x-cp1251", 29),
        ("x-cp1252", 30),
        ("x-cp1253", 31),
        ("x-cp1254", 32),
        ("x-cp1255", 33),
        ("x-cp1256", 34),
        ("x-cp1257", 35),
        ("x-cp1258", 36),
        ("x-euc-jp", 1),
        ("x-gbk", 4),
        ("x-mac-cyrillic", 38),
        ("x-mac-roman", 27),
        ("x-mac-ukrainian", 38),
        ("x-sjis", 7),
        ("x-unicode20utf8", 10),
        ("x-user-defined", 39),
        ("x-x-big5", 0),
    ];
    /// Bytes 0x80 to 0xFF of each single-byte encoding (0xFFFD where it maps none).
    const HIGH: [[u16; 128]; 29] = [
        // ibm866
        [
            0x0410, 0x0411, 0x0412, 0x0413, 0x0414, 0x0415, 0x0416, 0x0417, 0x0418, 0x0419, 0x041A,
            0x041B, 0x041C, 0x041D, 0x041E, 0x041F, 0x0420, 0x0421, 0x0422, 0x0423, 0x0424, 0x0425,
            0x0426, 0x0427, 0x0428, 0x0429, 0x042A, 0x042B, 0x042C, 0x042D, 0x042E, 0x042F, 0x0430,
            0x0431, 0x0432, 0x0433, 0x0434, 0x0435, 0x0436, 0x0437, 0x0438, 0x0439, 0x043A, 0x043B,
            0x043C, 0x043D, 0x043E, 0x043F, 0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x2561, 0x2562,
            0x2556, 0x2555, 0x2563, 0x2551, 0x2557, 0x255D, 0x255C, 0x255B, 0x2510, 0x2514, 0x2534,
            0x252C, 0x251C, 0x2500, 0x253C, 0x255E, 0x255F, 0x255A, 0x2554, 0x2569, 0x2566, 0x2560,
            0x2550, 0x256C, 0x2567, 0x2568, 0x2564, 0x2565, 0x2559, 0x2558, 0x2552, 0x2553, 0x256B,
            0x256A, 0x2518, 0x250C, 0x2588, 0x2584, 0x258C, 0x2590, 0x2580, 0x0440, 0x0441, 0x0442,
            0x0443, 0x0444, 0x0445, 0x0446, 0x0447, 0x0448, 0x0449, 0x044A, 0x044B, 0x044C, 0x044D,
            0x044E, 0x044F, 0x0401, 0x0451, 0x0404, 0x0454, 0x0407, 0x0457, 0x040E, 0x045E, 0x00B0,
            0x2219, 0x00B7, 0x221A, 0x2116, 0x00A4, 0x25A0, 0x00A0,
        ],
        // iso-8859-10
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x0104, 0x0112, 0x0122, 0x012A, 0x0128, 0x0136, 0x00A7, 0x013B, 0x0110, 0x0160, 0x0166,
            0x017D, 0x00AD, 0x016A, 0x014A, 0x00B0, 0x0105, 0x0113, 0x0123, 0x012B, 0x0129, 0x0137,
            0x00B7, 0x013C, 0x0111, 0x0161, 0x0167, 0x017E, 0x2015, 0x016B, 0x014B, 0x0100, 0x00C1,
            0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x012E, 0x010C, 0x00C9, 0x0118, 0x00CB, 0x0116,
            0x00CD, 0x00CE, 0x00CF, 0x00D0, 0x0145, 0x014C, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x0168,
            0x00D8, 0x0172, 0x00DA, 0x00DB, 0x00DC, 0x00DD, 0x00DE, 0x00DF, 0x0101, 0x00E1, 0x00E2,
            0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x012F, 0x010D, 0x00E9, 0x0119, 0x00EB, 0x0117, 0x00ED,
            0x00EE, 0x00EF, 0x00F0, 0x0146, 0x014D, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x0169, 0x00F8,
            0x0173, 0x00FA, 0x00FB, 0x00FC, 0x00FD, 0x00FE, 0x0138,
        ],
        // iso-8859-13
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x201D, 0x00A2, 0x00A3, 0x00A4, 0x201E, 0x00A6, 0x00A7, 0x00D8, 0x00A9, 0x0156, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00C6, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x201C, 0x00B5, 0x00B6,
            0x00B7, 0x00F8, 0x00B9, 0x0157, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00E6, 0x0104, 0x012E,
            0x0100, 0x0106, 0x00C4, 0x00C5, 0x0118, 0x0112, 0x010C, 0x00C9, 0x0179, 0x0116, 0x0122,
            0x0136, 0x012A, 0x013B, 0x0160, 0x0143, 0x0145, 0x00D3, 0x014C, 0x00D5, 0x00D6, 0x00D7,
            0x0172, 0x0141, 0x015A, 0x016A, 0x00DC, 0x017B, 0x017D, 0x00DF, 0x0105, 0x012F, 0x0101,
            0x0107, 0x00E4, 0x00E5, 0x0119, 0x0113, 0x010D, 0x00E9, 0x017A, 0x0117, 0x0123, 0x0137,
            0x012B, 0x013C, 0x0161, 0x0144, 0x0146, 0x00F3, 0x014D, 0x00F5, 0x00F6, 0x00F7, 0x0173,
            0x0142, 0x015B, 0x016B, 0x00FC, 0x017C, 0x017E, 0x2019,
        ],
        // iso-8859-14
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x1E02, 0x1E03, 0x00A3, 0x010A, 0x010B, 0x1E0A, 0x00A7, 0x1E80, 0x00A9, 0x1E82, 0x1E0B,
            0x1EF2, 0x00AD, 0x00AE, 0x0178, 0x1E1E, 0x1E1F, 0x0120, 0x0121, 0x1E40, 0x1E41, 0x00B6,
            0x1E56, 0x1E81, 0x1E57, 0x1E83, 0x1E60, 0x1EF3, 0x1E84, 0x1E85, 0x1E61, 0x00C0, 0x00C1,
            0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC,
            0x00CD, 0x00CE, 0x00CF, 0x0174, 0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x1E6A,
            0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x00DD, 0x0176, 0x00DF, 0x00E0, 0x00E1, 0x00E2,
            0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED,
            0x00EE, 0x00EF, 0x0175, 0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x1E6B, 0x00F8,
            0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x00FD, 0x0177, 0x00FF,
        ],
        // iso-8859-15
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x00A1, 0x00A2, 0x00A3, 0x20AC, 0x00A5, 0x0160, 0x00A7, 0x0161, 0x00A9, 0x00AA, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00AF, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x017D, 0x00B5, 0x00B6,
            0x00B7, 0x017E, 0x00B9, 0x00BA, 0x00BB, 0x0152, 0x0153, 0x0178, 0x00BF, 0x00C0, 0x00C1,
            0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC,
            0x00CD, 0x00CE, 0x00CF, 0x00D0, 0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x00D7,
            0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x00DD, 0x00DE, 0x00DF, 0x00E0, 0x00E1, 0x00E2,
            0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED,
            0x00EE, 0x00EF, 0x00F0, 0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x00F7, 0x00F8,
            0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x00FD, 0x00FE, 0x00FF,
        ],
        // iso-8859-16
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x0104, 0x0105, 0x0141, 0x20AC, 0x201E, 0x0160, 0x00A7, 0x0161, 0x00A9, 0x0218, 0x00AB,
            0x0179, 0x00AD, 0x017A, 0x017B, 0x00B0, 0x00B1, 0x010C, 0x0142, 0x017D, 0x201D, 0x00B6,
            0x00B7, 0x017E, 0x010D, 0x0219, 0x00BB, 0x0152, 0x0153, 0x0178, 0x017C, 0x00C0, 0x00C1,
            0x00C2, 0x0102, 0x00C4, 0x0106, 0x00C6, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC,
            0x00CD, 0x00CE, 0x00CF, 0x0110, 0x0143, 0x00D2, 0x00D3, 0x00D4, 0x0150, 0x00D6, 0x015A,
            0x0170, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x0118, 0x021A, 0x00DF, 0x00E0, 0x00E1, 0x00E2,
            0x0103, 0x00E4, 0x0107, 0x00E6, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED,
            0x00EE, 0x00EF, 0x0111, 0x0144, 0x00F2, 0x00F3, 0x00F4, 0x0151, 0x00F6, 0x015B, 0x0171,
            0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x0119, 0x021B, 0x00FF,
        ],
        // iso-8859-2
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x0104, 0x02D8, 0x0141, 0x00A4, 0x013D, 0x015A, 0x00A7, 0x00A8, 0x0160, 0x015E, 0x0164,
            0x0179, 0x00AD, 0x017D, 0x017B, 0x00B0, 0x0105, 0x02DB, 0x0142, 0x00B4, 0x013E, 0x015B,
            0x02C7, 0x00B8, 0x0161, 0x015F, 0x0165, 0x017A, 0x02DD, 0x017E, 0x017C, 0x0154, 0x00C1,
            0x00C2, 0x0102, 0x00C4, 0x0139, 0x0106, 0x00C7, 0x010C, 0x00C9, 0x0118, 0x00CB, 0x011A,
            0x00CD, 0x00CE, 0x010E, 0x0110, 0x0143, 0x0147, 0x00D3, 0x00D4, 0x0150, 0x00D6, 0x00D7,
            0x0158, 0x016E, 0x00DA, 0x0170, 0x00DC, 0x00DD, 0x0162, 0x00DF, 0x0155, 0x00E1, 0x00E2,
            0x0103, 0x00E4, 0x013A, 0x0107, 0x00E7, 0x010D, 0x00E9, 0x0119, 0x00EB, 0x011B, 0x00ED,
            0x00EE, 0x010F, 0x0111, 0x0144, 0x0148, 0x00F3, 0x00F4, 0x0151, 0x00F6, 0x00F7, 0x0159,
            0x016F, 0x00FA, 0x0171, 0x00FC, 0x00FD, 0x0163, 0x02D9,
        ],
        // iso-8859-3
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x0126, 0x02D8, 0x00A3, 0x00A4, 0xFFFD, 0x0124, 0x00A7, 0x00A8, 0x0130, 0x015E, 0x011E,
            0x0134, 0x00AD, 0xFFFD, 0x017B, 0x00B0, 0x0127, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x0125,
            0x00B7, 0x00B8, 0x0131, 0x015F, 0x011F, 0x0135, 0x00BD, 0xFFFD, 0x017C, 0x00C0, 0x00C1,
            0x00C2, 0xFFFD, 0x00C4, 0x010A, 0x0108, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC,
            0x00CD, 0x00CE, 0x00CF, 0xFFFD, 0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x0120, 0x00D6, 0x00D7,
            0x011C, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x016C, 0x015C, 0x00DF, 0x00E0, 0x00E1, 0x00E2,
            0xFFFD, 0x00E4, 0x010B, 0x0109, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED,
            0x00EE, 0x00EF, 0xFFFD, 0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x0121, 0x00F6, 0x00F7, 0x011D,
            0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x016D, 0x015D, 0x02D9,
        ],
        // iso-8859-4
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x0104, 0x0138, 0x0156, 0x00A4, 0x0128, 0x013B, 0x00A7, 0x00A8, 0x0160, 0x0112, 0x0122,
            0x0166, 0x00AD, 0x017D, 0x00AF, 0x00B0, 0x0105, 0x02DB, 0x0157, 0x00B4, 0x0129, 0x013C,
            0x02C7, 0x00B8, 0x0161, 0x0113, 0x0123, 0x0167, 0x014A, 0x017E, 0x014B, 0x0100, 0x00C1,
            0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x012E, 0x010C, 0x00C9, 0x0118, 0x00CB, 0x0116,
            0x00CD, 0x00CE, 0x012A, 0x0110, 0x0145, 0x014C, 0x0136, 0x00D4, 0x00D5, 0x00D6, 0x00D7,
            0x00D8, 0x0172, 0x00DA, 0x00DB, 0x00DC, 0x0168, 0x016A, 0x00DF, 0x0101, 0x00E1, 0x00E2,
            0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x012F, 0x010D, 0x00E9, 0x0119, 0x00EB, 0x0117, 0x00ED,
            0x00EE, 0x012B, 0x0111, 0x0146, 0x014D, 0x0137, 0x00F4, 0x00F5, 0x00F6, 0x00F7, 0x00F8,
            0x0173, 0x00FA, 0x00FB, 0x00FC, 0x0169, 0x016B, 0x02D9,
        ],
        // iso-8859-5
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x0401, 0x0402, 0x0403, 0x0404, 0x0405, 0x0406, 0x0407, 0x0408, 0x0409, 0x040A, 0x040B,
            0x040C, 0x00AD, 0x040E, 0x040F, 0x0410, 0x0411, 0x0412, 0x0413, 0x0414, 0x0415, 0x0416,
            0x0417, 0x0418, 0x0419, 0x041A, 0x041B, 0x041C, 0x041D, 0x041E, 0x041F, 0x0420, 0x0421,
            0x0422, 0x0423, 0x0424, 0x0425, 0x0426, 0x0427, 0x0428, 0x0429, 0x042A, 0x042B, 0x042C,
            0x042D, 0x042E, 0x042F, 0x0430, 0x0431, 0x0432, 0x0433, 0x0434, 0x0435, 0x0436, 0x0437,
            0x0438, 0x0439, 0x043A, 0x043B, 0x043C, 0x043D, 0x043E, 0x043F, 0x0440, 0x0441, 0x0442,
            0x0443, 0x0444, 0x0445, 0x0446, 0x0447, 0x0448, 0x0449, 0x044A, 0x044B, 0x044C, 0x044D,
            0x044E, 0x044F, 0x2116, 0x0451, 0x0452, 0x0453, 0x0454, 0x0455, 0x0456, 0x0457, 0x0458,
            0x0459, 0x045A, 0x045B, 0x045C, 0x00A7, 0x045E, 0x045F,
        ],
        // iso-8859-6
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0xFFFD, 0xFFFD, 0xFFFD, 0x00A4, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
            0x060C, 0x00AD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
            0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0x061B, 0xFFFD, 0xFFFD, 0xFFFD, 0x061F, 0xFFFD, 0x0621,
            0x0622, 0x0623, 0x0624, 0x0625, 0x0626, 0x0627, 0x0628, 0x0629, 0x062A, 0x062B, 0x062C,
            0x062D, 0x062E, 0x062F, 0x0630, 0x0631, 0x0632, 0x0633, 0x0634, 0x0635, 0x0636, 0x0637,
            0x0638, 0x0639, 0x063A, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0x0640, 0x0641, 0x0642,
            0x0643, 0x0644, 0x0645, 0x0646, 0x0647, 0x0648, 0x0649, 0x064A, 0x064B, 0x064C, 0x064D,
            0x064E, 0x064F, 0x0650, 0x0651, 0x0652, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
            0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
        ],
        // iso-8859-7
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x2018, 0x2019, 0x00A3, 0x20AC, 0x20AF, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x037A, 0x00AB,
            0x00AC, 0x00AD, 0xFFFD, 0x2015, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x0384, 0x0385, 0x0386,
            0x00B7, 0x0388, 0x0389, 0x038A, 0x00BB, 0x038C, 0x00BD, 0x038E, 0x038F, 0x0390, 0x0391,
            0x0392, 0x0393, 0x0394, 0x0395, 0x0396, 0x0397, 0x0398, 0x0399, 0x039A, 0x039B, 0x039C,
            0x039D, 0x039E, 0x039F, 0x03A0, 0x03A1, 0xFFFD, 0x03A3, 0x03A4, 0x03A5, 0x03A6, 0x03A7,
            0x03A8, 0x03A9, 0x03AA, 0x03AB, 0x03AC, 0x03AD, 0x03AE, 0x03AF, 0x03B0, 0x03B1, 0x03B2,
            0x03B3, 0x03B4, 0x03B5, 0x03B6, 0x03B7, 0x03B8, 0x03B9, 0x03BA, 0x03BB, 0x03BC, 0x03BD,
            0x03BE, 0x03BF, 0x03C0, 0x03C1, 0x03C2, 0x03C3, 0x03C4, 0x03C5, 0x03C6, 0x03C7, 0x03C8,
            0x03C9, 0x03CA, 0x03CB, 0x03CC, 0x03CD, 0x03CE, 0xFFFD,
        ],
        // iso-8859-8
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0xFFFD, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00D7, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00AF, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00B8, 0x00B9, 0x00F7, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0xFFFD, 0xFFFD, 0xFFFD,
            0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
            0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
            0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0x2017, 0x05D0, 0x05D1, 0x05D2,
            0x05D3, 0x05D4, 0x05D5, 0x05D6, 0x05D7, 0x05D8, 0x05D9, 0x05DA, 0x05DB, 0x05DC, 0x05DD,
            0x05DE, 0x05DF, 0x05E0, 0x05E1, 0x05E2, 0x05E3, 0x05E4, 0x05E5, 0x05E6, 0x05E7, 0x05E8,
            0x05E9, 0x05EA, 0xFFFD, 0xFFFD, 0x200E, 0x200F, 0xFFFD,
        ],
        // iso-8859-8-i
        [
            0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095,
            0x0096, 0x0097, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0xFFFD, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00D7, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00AF, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00B8, 0x00B9, 0x00F7, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0xFFFD, 0xFFFD, 0xFFFD,
            0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
            0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
            0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0x2017, 0x05D0, 0x05D1, 0x05D2,
            0x05D3, 0x05D4, 0x05D5, 0x05D6, 0x05D7, 0x05D8, 0x05D9, 0x05DA, 0x05DB, 0x05DC, 0x05DD,
            0x05DE, 0x05DF, 0x05E0, 0x05E1, 0x05E2, 0x05E3, 0x05E4, 0x05E5, 0x05E6, 0x05E7, 0x05E8,
            0x05E9, 0x05EA, 0xFFFD, 0xFFFD, 0x200E, 0x200F, 0xFFFD,
        ],
        // koi8-r
        [
            0x2500, 0x2502, 0x250C, 0x2510, 0x2514, 0x2518, 0x251C, 0x2524, 0x252C, 0x2534, 0x253C,
            0x2580, 0x2584, 0x2588, 0x258C, 0x2590, 0x2591, 0x2592, 0x2593, 0x2320, 0x25A0, 0x2219,
            0x221A, 0x2248, 0x2264, 0x2265, 0x00A0, 0x2321, 0x00B0, 0x00B2, 0x00B7, 0x00F7, 0x2550,
            0x2551, 0x2552, 0x0451, 0x2553, 0x2554, 0x2555, 0x2556, 0x2557, 0x2558, 0x2559, 0x255A,
            0x255B, 0x255C, 0x255D, 0x255E, 0x255F, 0x2560, 0x2561, 0x0401, 0x2562, 0x2563, 0x2564,
            0x2565, 0x2566, 0x2567, 0x2568, 0x2569, 0x256A, 0x256B, 0x256C, 0x00A9, 0x044E, 0x0430,
            0x0431, 0x0446, 0x0434, 0x0435, 0x0444, 0x0433, 0x0445, 0x0438, 0x0439, 0x043A, 0x043B,
            0x043C, 0x043D, 0x043E, 0x043F, 0x044F, 0x0440, 0x0441, 0x0442, 0x0443, 0x0436, 0x0432,
            0x044C, 0x044B, 0x0437, 0x0448, 0x044D, 0x0449, 0x0447, 0x044A, 0x042E, 0x0410, 0x0411,
            0x0426, 0x0414, 0x0415, 0x0424, 0x0413, 0x0425, 0x0418, 0x0419, 0x041A, 0x041B, 0x041C,
            0x041D, 0x041E, 0x041F, 0x042F, 0x0420, 0x0421, 0x0422, 0x0423, 0x0416, 0x0412, 0x042C,
            0x042B, 0x0417, 0x0428, 0x042D, 0x0429, 0x0427, 0x042A,
        ],
        // koi8-u
        [
            0x2500, 0x2502, 0x250C, 0x2510, 0x2514, 0x2518, 0x251C, 0x2524, 0x252C, 0x2534, 0x253C,
            0x2580, 0x2584, 0x2588, 0x258C, 0x2590, 0x2591, 0x2592, 0x2593, 0x2320, 0x25A0, 0x2219,
            0x221A, 0x2248, 0x2264, 0x2265, 0x00A0, 0x2321, 0x00B0, 0x00B2, 0x00B7, 0x00F7, 0x2550,
            0x2551, 0x2552, 0x0451, 0x0454, 0x2554, 0x0456, 0x0457, 0x2557, 0x2558, 0x2559, 0x255A,
            0x255B, 0x0491, 0x045E, 0x255E, 0x255F, 0x2560, 0x2561, 0x0401, 0x0404, 0x2563, 0x0406,
            0x0407, 0x2566, 0x2567, 0x2568, 0x2569, 0x256A, 0x0490, 0x040E, 0x00A9, 0x044E, 0x0430,
            0x0431, 0x0446, 0x0434, 0x0435, 0x0444, 0x0433, 0x0445, 0x0438, 0x0439, 0x043A, 0x043B,
            0x043C, 0x043D, 0x043E, 0x043F, 0x044F, 0x0440, 0x0441, 0x0442, 0x0443, 0x0436, 0x0432,
            0x044C, 0x044B, 0x0437, 0x0448, 0x044D, 0x0449, 0x0447, 0x044A, 0x042E, 0x0410, 0x0411,
            0x0426, 0x0414, 0x0415, 0x0424, 0x0413, 0x0425, 0x0418, 0x0419, 0x041A, 0x041B, 0x041C,
            0x041D, 0x041E, 0x041F, 0x042F, 0x0420, 0x0421, 0x0422, 0x0423, 0x0416, 0x0412, 0x042C,
            0x042B, 0x0417, 0x0428, 0x042D, 0x0429, 0x0427, 0x042A,
        ],
        // macintosh
        [
            0x00C4, 0x00C5, 0x00C7, 0x00C9, 0x00D1, 0x00D6, 0x00DC, 0x00E1, 0x00E0, 0x00E2, 0x00E4,
            0x00E3, 0x00E5, 0x00E7, 0x00E9, 0x00E8, 0x00EA, 0x00EB, 0x00ED, 0x00EC, 0x00EE, 0x00EF,
            0x00F1, 0x00F3, 0x00F2, 0x00F4, 0x00F6, 0x00F5, 0x00FA, 0x00F9, 0x00FB, 0x00FC, 0x2020,
            0x00B0, 0x00A2, 0x00A3, 0x00A7, 0x2022, 0x00B6, 0x00DF, 0x00AE, 0x00A9, 0x2122, 0x00B4,
            0x00A8, 0x2260, 0x00C6, 0x00D8, 0x221E, 0x00B1, 0x2264, 0x2265, 0x00A5, 0x00B5, 0x2202,
            0x2211, 0x220F, 0x03C0, 0x222B, 0x00AA, 0x00BA, 0x03A9, 0x00E6, 0x00F8, 0x00BF, 0x00A1,
            0x00AC, 0x221A, 0x0192, 0x2248, 0x2206, 0x00AB, 0x00BB, 0x2026, 0x00A0, 0x00C0, 0x00C3,
            0x00D5, 0x0152, 0x0153, 0x2013, 0x2014, 0x201C, 0x201D, 0x2018, 0x2019, 0x00F7, 0x25CA,
            0x00FF, 0x0178, 0x2044, 0x20AC, 0x2039, 0x203A, 0xFB01, 0xFB02, 0x2021, 0x00B7, 0x201A,
            0x201E, 0x2030, 0x00C2, 0x00CA, 0x00C1, 0x00CB, 0x00C8, 0x00CD, 0x00CE, 0x00CF, 0x00CC,
            0x00D3, 0x00D4, 0xF8FF, 0x00D2, 0x00DA, 0x00DB, 0x00D9, 0x0131, 0x02C6, 0x02DC, 0x00AF,
            0x02D8, 0x02D9, 0x02DA, 0x00B8, 0x02DD, 0x02DB, 0x02C7,
        ],
        // windows-1250
        [
            0x20AC, 0x0081, 0x201A, 0x0083, 0x201E, 0x2026, 0x2020, 0x2021, 0x0088, 0x2030, 0x0160,
            0x2039, 0x015A, 0x0164, 0x017D, 0x0179, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x0098, 0x2122, 0x0161, 0x203A, 0x015B, 0x0165, 0x017E, 0x017A, 0x00A0,
            0x02C7, 0x02D8, 0x0141, 0x00A4, 0x0104, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x015E, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x017B, 0x00B0, 0x00B1, 0x02DB, 0x0142, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00B8, 0x0105, 0x015F, 0x00BB, 0x013D, 0x02DD, 0x013E, 0x017C, 0x0154, 0x00C1,
            0x00C2, 0x0102, 0x00C4, 0x0139, 0x0106, 0x00C7, 0x010C, 0x00C9, 0x0118, 0x00CB, 0x011A,
            0x00CD, 0x00CE, 0x010E, 0x0110, 0x0143, 0x0147, 0x00D3, 0x00D4, 0x0150, 0x00D6, 0x00D7,
            0x0158, 0x016E, 0x00DA, 0x0170, 0x00DC, 0x00DD, 0x0162, 0x00DF, 0x0155, 0x00E1, 0x00E2,
            0x0103, 0x00E4, 0x013A, 0x0107, 0x00E7, 0x010D, 0x00E9, 0x0119, 0x00EB, 0x011B, 0x00ED,
            0x00EE, 0x010F, 0x0111, 0x0144, 0x0148, 0x00F3, 0x00F4, 0x0151, 0x00F6, 0x00F7, 0x0159,
            0x016F, 0x00FA, 0x0171, 0x00FC, 0x00FD, 0x0163, 0x02D9,
        ],
        // windows-1251
        [
            0x0402, 0x0403, 0x201A, 0x0453, 0x201E, 0x2026, 0x2020, 0x2021, 0x20AC, 0x2030, 0x0409,
            0x2039, 0x040A, 0x040C, 0x040B, 0x040F, 0x0452, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x0098, 0x2122, 0x0459, 0x203A, 0x045A, 0x045C, 0x045B, 0x045F, 0x00A0,
            0x040E, 0x045E, 0x0408, 0x00A4, 0x0490, 0x00A6, 0x00A7, 0x0401, 0x00A9, 0x0404, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x0407, 0x00B0, 0x00B1, 0x0406, 0x0456, 0x0491, 0x00B5, 0x00B6,
            0x00B7, 0x0451, 0x2116, 0x0454, 0x00BB, 0x0458, 0x0405, 0x0455, 0x0457, 0x0410, 0x0411,
            0x0412, 0x0413, 0x0414, 0x0415, 0x0416, 0x0417, 0x0418, 0x0419, 0x041A, 0x041B, 0x041C,
            0x041D, 0x041E, 0x041F, 0x0420, 0x0421, 0x0422, 0x0423, 0x0424, 0x0425, 0x0426, 0x0427,
            0x0428, 0x0429, 0x042A, 0x042B, 0x042C, 0x042D, 0x042E, 0x042F, 0x0430, 0x0431, 0x0432,
            0x0433, 0x0434, 0x0435, 0x0436, 0x0437, 0x0438, 0x0439, 0x043A, 0x043B, 0x043C, 0x043D,
            0x043E, 0x043F, 0x0440, 0x0441, 0x0442, 0x0443, 0x0444, 0x0445, 0x0446, 0x0447, 0x0448,
            0x0449, 0x044A, 0x044B, 0x044C, 0x044D, 0x044E, 0x044F,
        ],
        // windows-1252
        [
            0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160,
            0x2039, 0x0152, 0x008D, 0x017D, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178, 0x00A0,
            0x00A1, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00AA, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00AF, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00B8, 0x00B9, 0x00BA, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF, 0x00C0, 0x00C1,
            0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC,
            0x00CD, 0x00CE, 0x00CF, 0x00D0, 0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x00D7,
            0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x00DD, 0x00DE, 0x00DF, 0x00E0, 0x00E1, 0x00E2,
            0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED,
            0x00EE, 0x00EF, 0x00F0, 0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x00F7, 0x00F8,
            0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x00FD, 0x00FE, 0x00FF,
        ],
        // windows-1253
        [
            0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x0088, 0x2030, 0x008A,
            0x2039, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x0098, 0x2122, 0x009A, 0x203A, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x0385, 0x0386, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0xFFFD, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x2015, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x0384, 0x00B5, 0x00B6,
            0x00B7, 0x0388, 0x0389, 0x038A, 0x00BB, 0x038C, 0x00BD, 0x038E, 0x038F, 0x0390, 0x0391,
            0x0392, 0x0393, 0x0394, 0x0395, 0x0396, 0x0397, 0x0398, 0x0399, 0x039A, 0x039B, 0x039C,
            0x039D, 0x039E, 0x039F, 0x03A0, 0x03A1, 0xFFFD, 0x03A3, 0x03A4, 0x03A5, 0x03A6, 0x03A7,
            0x03A8, 0x03A9, 0x03AA, 0x03AB, 0x03AC, 0x03AD, 0x03AE, 0x03AF, 0x03B0, 0x03B1, 0x03B2,
            0x03B3, 0x03B4, 0x03B5, 0x03B6, 0x03B7, 0x03B8, 0x03B9, 0x03BA, 0x03BB, 0x03BC, 0x03BD,
            0x03BE, 0x03BF, 0x03C0, 0x03C1, 0x03C2, 0x03C3, 0x03C4, 0x03C5, 0x03C6, 0x03C7, 0x03C8,
            0x03C9, 0x03CA, 0x03CB, 0x03CC, 0x03CD, 0x03CE, 0xFFFD,
        ],
        // windows-1254
        [
            0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160,
            0x2039, 0x0152, 0x008D, 0x008E, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x009E, 0x0178, 0x00A0,
            0x00A1, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00AA, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00AF, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00B8, 0x00B9, 0x00BA, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF, 0x00C0, 0x00C1,
            0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC,
            0x00CD, 0x00CE, 0x00CF, 0x011E, 0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x00D7,
            0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x0130, 0x015E, 0x00DF, 0x00E0, 0x00E1, 0x00E2,
            0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED,
            0x00EE, 0x00EF, 0x011F, 0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x00F7, 0x00F8,
            0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x0131, 0x015F, 0x00FF,
        ],
        // windows-1255
        [
            0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x008A,
            0x2039, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x02DC, 0x2122, 0x009A, 0x203A, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x00A1, 0x00A2, 0x00A3, 0x20AA, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00D7, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00AF, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00B8, 0x00B9, 0x00F7, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF, 0x05B0, 0x05B1,
            0x05B2, 0x05B3, 0x05B4, 0x05B5, 0x05B6, 0x05B7, 0x05B8, 0x05B9, 0x05BA, 0x05BB, 0x05BC,
            0x05BD, 0x05BE, 0x05BF, 0x05C0, 0x05C1, 0x05C2, 0x05C3, 0x05F0, 0x05F1, 0x05F2, 0x05F3,
            0x05F4, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0x05D0, 0x05D1, 0x05D2,
            0x05D3, 0x05D4, 0x05D5, 0x05D6, 0x05D7, 0x05D8, 0x05D9, 0x05DA, 0x05DB, 0x05DC, 0x05DD,
            0x05DE, 0x05DF, 0x05E0, 0x05E1, 0x05E2, 0x05E3, 0x05E4, 0x05E5, 0x05E6, 0x05E7, 0x05E8,
            0x05E9, 0x05EA, 0xFFFD, 0xFFFD, 0x200E, 0x200F, 0xFFFD,
        ],
        // windows-1256
        [
            0x20AC, 0x067E, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0679,
            0x2039, 0x0152, 0x0686, 0x0698, 0x0688, 0x06AF, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x06A9, 0x2122, 0x0691, 0x203A, 0x0153, 0x200C, 0x200D, 0x06BA, 0x00A0,
            0x060C, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x06BE, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00AF, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00B8, 0x00B9, 0x061B, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x061F, 0x06C1, 0x0621,
            0x0622, 0x0623, 0x0624, 0x0625, 0x0626, 0x0627, 0x0628, 0x0629, 0x062A, 0x062B, 0x062C,
            0x062D, 0x062E, 0x062F, 0x0630, 0x0631, 0x0632, 0x0633, 0x0634, 0x0635, 0x0636, 0x00D7,
            0x0637, 0x0638, 0x0639, 0x063A, 0x0640, 0x0641, 0x0642, 0x0643, 0x00E0, 0x0644, 0x00E2,
            0x0645, 0x0646, 0x0647, 0x0648, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x0649, 0x064A,
            0x00EE, 0x00EF, 0x064B, 0x064C, 0x064D, 0x064E, 0x00F4, 0x064F, 0x0650, 0x00F7, 0x0651,
            0x00F9, 0x0652, 0x00FB, 0x00FC, 0x200E, 0x200F, 0x06D2,
        ],
        // windows-1257
        [
            0x20AC, 0x0081, 0x201A, 0x0083, 0x201E, 0x2026, 0x2020, 0x2021, 0x0088, 0x2030, 0x008A,
            0x2039, 0x008C, 0x00A8, 0x02C7, 0x00B8, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x0098, 0x2122, 0x009A, 0x203A, 0x009C, 0x00AF, 0x02DB, 0x009F, 0x00A0,
            0xFFFD, 0x00A2, 0x00A3, 0x00A4, 0xFFFD, 0x00A6, 0x00A7, 0x00D8, 0x00A9, 0x0156, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00C6, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00F8, 0x00B9, 0x0157, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00E6, 0x0104, 0x012E,
            0x0100, 0x0106, 0x00C4, 0x00C5, 0x0118, 0x0112, 0x010C, 0x00C9, 0x0179, 0x0116, 0x0122,
            0x0136, 0x012A, 0x013B, 0x0160, 0x0143, 0x0145, 0x00D3, 0x014C, 0x00D5, 0x00D6, 0x00D7,
            0x0172, 0x0141, 0x015A, 0x016A, 0x00DC, 0x017B, 0x017D, 0x00DF, 0x0105, 0x012F, 0x0101,
            0x0107, 0x00E4, 0x00E5, 0x0119, 0x0113, 0x010D, 0x00E9, 0x017A, 0x0117, 0x0123, 0x0137,
            0x012B, 0x013C, 0x0161, 0x0144, 0x0146, 0x00F3, 0x014D, 0x00F5, 0x00F6, 0x00F7, 0x0173,
            0x0142, 0x015B, 0x016B, 0x00FC, 0x017C, 0x017E, 0x02D9,
        ],
        // windows-1258
        [
            0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x008A,
            0x2039, 0x0152, 0x008D, 0x008E, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x02DC, 0x2122, 0x009A, 0x203A, 0x0153, 0x009D, 0x009E, 0x0178, 0x00A0,
            0x00A1, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00AA, 0x00AB,
            0x00AC, 0x00AD, 0x00AE, 0x00AF, 0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6,
            0x00B7, 0x00B8, 0x00B9, 0x00BA, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF, 0x00C0, 0x00C1,
            0x00C2, 0x0102, 0x00C4, 0x00C5, 0x00C6, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x0300,
            0x00CD, 0x00CE, 0x00CF, 0x0110, 0x00D1, 0x0309, 0x00D3, 0x00D4, 0x01A0, 0x00D6, 0x00D7,
            0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x01AF, 0x0303, 0x00DF, 0x00E0, 0x00E1, 0x00E2,
            0x0103, 0x00E4, 0x00E5, 0x00E6, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x0301, 0x00ED,
            0x00EE, 0x00EF, 0x0111, 0x00F1, 0x0323, 0x00F3, 0x00F4, 0x01A1, 0x00F6, 0x00F7, 0x00F8,
            0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x01B0, 0x20AB, 0x00FF,
        ],
        // windows-874
        [
            0x20AC, 0x0081, 0x0082, 0x0083, 0x0084, 0x2026, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A,
            0x008B, 0x008C, 0x008D, 0x008E, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
            0x2013, 0x2014, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F, 0x00A0,
            0x0E01, 0x0E02, 0x0E03, 0x0E04, 0x0E05, 0x0E06, 0x0E07, 0x0E08, 0x0E09, 0x0E0A, 0x0E0B,
            0x0E0C, 0x0E0D, 0x0E0E, 0x0E0F, 0x0E10, 0x0E11, 0x0E12, 0x0E13, 0x0E14, 0x0E15, 0x0E16,
            0x0E17, 0x0E18, 0x0E19, 0x0E1A, 0x0E1B, 0x0E1C, 0x0E1D, 0x0E1E, 0x0E1F, 0x0E20, 0x0E21,
            0x0E22, 0x0E23, 0x0E24, 0x0E25, 0x0E26, 0x0E27, 0x0E28, 0x0E29, 0x0E2A, 0x0E2B, 0x0E2C,
            0x0E2D, 0x0E2E, 0x0E2F, 0x0E30, 0x0E31, 0x0E32, 0x0E33, 0x0E34, 0x0E35, 0x0E36, 0x0E37,
            0x0E38, 0x0E39, 0x0E3A, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD, 0x0E3F, 0x0E40, 0x0E41, 0x0E42,
            0x0E43, 0x0E44, 0x0E45, 0x0E46, 0x0E47, 0x0E48, 0x0E49, 0x0E4A, 0x0E4B, 0x0E4C, 0x0E4D,
            0x0E4E, 0x0E4F, 0x0E50, 0x0E51, 0x0E52, 0x0E53, 0x0E54, 0x0E55, 0x0E56, 0x0E57, 0x0E58,
            0x0E59, 0x0E5A, 0x0E5B, 0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD,
        ],
        // x-mac-cyrillic
        [
            0x0410, 0x0411, 0x0412, 0x0413, 0x0414, 0x0415, 0x0416, 0x0417, 0x0418, 0x0419, 0x041A,
            0x041B, 0x041C, 0x041D, 0x041E, 0x041F, 0x0420, 0x0421, 0x0422, 0x0423, 0x0424, 0x0425,
            0x0426, 0x0427, 0x0428, 0x0429, 0x042A, 0x042B, 0x042C, 0x042D, 0x042E, 0x042F, 0x2020,
            0x00B0, 0x0490, 0x00A3, 0x00A7, 0x2022, 0x00B6, 0x0406, 0x00AE, 0x00A9, 0x2122, 0x0402,
            0x0452, 0x2260, 0x0403, 0x0453, 0x221E, 0x00B1, 0x2264, 0x2265, 0x0456, 0x00B5, 0x0491,
            0x0408, 0x0404, 0x0454, 0x0407, 0x0457, 0x0409, 0x0459, 0x040A, 0x045A, 0x0458, 0x0405,
            0x00AC, 0x221A, 0x0192, 0x2248, 0x2206, 0x00AB, 0x00BB, 0x2026, 0x00A0, 0x040B, 0x045B,
            0x040C, 0x045C, 0x0455, 0x2013, 0x2014, 0x201C, 0x201D, 0x2018, 0x2019, 0x00F7, 0x201E,
            0x040E, 0x045E, 0x040F, 0x045F, 0x2116, 0x0401, 0x0451, 0x044F, 0x0430, 0x0431, 0x0432,
            0x0433, 0x0434, 0x0435, 0x0436, 0x0437, 0x0438, 0x0439, 0x043A, 0x043B, 0x043C, 0x043D,
            0x043E, 0x043F, 0x0440, 0x0441, 0x0442, 0x0443, 0x0444, 0x0445, 0x0446, 0x0447, 0x0448,
            0x0449, 0x044A, 0x044B, 0x044C, 0x044D, 0x044E, 0x20AC,
        ],
        // x-user-defined
        [
            0xF780, 0xF781, 0xF782, 0xF783, 0xF784, 0xF785, 0xF786, 0xF787, 0xF788, 0xF789, 0xF78A,
            0xF78B, 0xF78C, 0xF78D, 0xF78E, 0xF78F, 0xF790, 0xF791, 0xF792, 0xF793, 0xF794, 0xF795,
            0xF796, 0xF797, 0xF798, 0xF799, 0xF79A, 0xF79B, 0xF79C, 0xF79D, 0xF79E, 0xF79F, 0xF7A0,
            0xF7A1, 0xF7A2, 0xF7A3, 0xF7A4, 0xF7A5, 0xF7A6, 0xF7A7, 0xF7A8, 0xF7A9, 0xF7AA, 0xF7AB,
            0xF7AC, 0xF7AD, 0xF7AE, 0xF7AF, 0xF7B0, 0xF7B1, 0xF7B2, 0xF7B3, 0xF7B4, 0xF7B5, 0xF7B6,
            0xF7B7, 0xF7B8, 0xF7B9, 0xF7BA, 0xF7BB, 0xF7BC, 0xF7BD, 0xF7BE, 0xF7BF, 0xF7C0, 0xF7C1,
            0xF7C2, 0xF7C3, 0xF7C4, 0xF7C5, 0xF7C6, 0xF7C7, 0xF7C8, 0xF7C9, 0xF7CA, 0xF7CB, 0xF7CC,
            0xF7CD, 0xF7CE, 0xF7CF, 0xF7D0, 0xF7D1, 0xF7D2, 0xF7D3, 0xF7D4, 0xF7D5, 0xF7D6, 0xF7D7,
            0xF7D8, 0xF7D9, 0xF7DA, 0xF7DB, 0xF7DC, 0xF7DD, 0xF7DE, 0xF7DF, 0xF7E0, 0xF7E1, 0xF7E2,
            0xF7E3, 0xF7E4, 0xF7E5, 0xF7E6, 0xF7E7, 0xF7E8, 0xF7E9, 0xF7EA, 0xF7EB, 0xF7EC, 0xF7ED,
            0xF7EE, 0xF7EF, 0xF7F0, 0xF7F1, 0xF7F2, 0xF7F3, 0xF7F4, 0xF7F5, 0xF7F6, 0xF7F7, 0xF7F8,
            0xF7F9, 0xF7FA, 0xF7FB, 0xF7FC, 0xF7FD, 0xF7FE, 0xF7FF,
        ],
    ];
}
