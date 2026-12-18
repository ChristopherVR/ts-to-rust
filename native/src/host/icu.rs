/// `Intl.Collator`, `localeCompare` with locales or options, and `Intl.Segmenter` with grapheme
/// and sentence granularity (docs/language/strings.md), on ICU4X 2.4; word granularity as
/// ICU4C 78.2 segments (see `word`).
///
/// The front end resolves each collator and segmenter at conversion with Node.js's ICU and names
/// it by its index in `__tsr_host_icu_data::COLLATORS` or `SEGMENTERS`: a spec of its settings
/// and of the data requests ICU4X makes, each with the payload that answers it (recorded by
/// scripts/icu-data.mjs over icu4x-datagen 2.3.0 data: CLDR 48.2, Unicode 17). The payloads
/// are in `__tsr_host_icu_data::PAYLOADS`, base64, decoded on first use. Each collator and
/// segmenter is built once, on first use.
pub mod __tsr_host_icu {
    #![allow(dead_code)]

    use ::icu_provider::buf::BufferFormat;
    use ::icu_provider::prelude::*;
    use ::std::boxed::Box;
    use ::std::string::ToString;
    use ::std::sync::{Arc, OnceLock};
    use ::std::vec::Vec;

    use super::__tsr_host_icu_data::{COLLATORS, PAYLOADS, SEGMENTERS};
    // @helper host_word_segmenter
    use super::__tsr_host_icu_data::WORD;
    // @end-helper

    /// One value per entry of a list, each made on first use.
    type Slots<T> = Box<[OnceLock<T>]>;

    /// The payload at `index`, decoded from base64 once.
    fn payload(index: usize) -> &'static [u8] {
        static DECODED: OnceLock<Slots<Box<[u8]>>> = OnceLock::new();
        let slots = DECODED.get_or_init(|| PAYLOADS.iter().map(|_| OnceLock::new()).collect());
        slots[index].get_or_init(|| decode(PAYLOADS[index]))
    }

    /// Base64 text as bytes.
    fn decode(text: &str) -> Box<[u8]> {
        let mut bytes = Vec::with_capacity(text.len() / 4 * 3);
        let mut bits = 0_u32;
        let mut count = 0;
        for byte in text.bytes() {
            let value = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => continue,
            };
            bits = bits << 6 | u32::from(value);
            count += 6;
            if count >= 8 {
                count -= 8;
                bytes.push((bits >> count) as u8);
            }
        }
        bytes.into_boxed_slice()
    }

    /// Answers ICU4X's data requests from a spec's request list: `marker,locale,attributes,payload`
    /// entries joined by `;` (`*` matches any locale). `markers` are the data markers by the
    /// number the list names them with.
    struct Table {
        requests: &'static str,
        markers: &'static [(usize, DataMarkerInfo)],
    }

    impl DynamicDataProvider<BufferMarker> for Table {
        fn load_data(
            &self,
            marker: DataMarkerInfo,
            req: DataRequest,
        ) -> Result<DataResponse<BufferMarker>, DataError> {
            let locale = req.id.locale.to_string();
            for entry in self.requests.split(';') {
                let mut fields = entry.split(',');
                let (Some(number), Some(at), Some(attributes), Some(index)) =
                    (fields.next(), fields.next(), fields.next(), fields.next())
                else {
                    continue;
                };
                let known = self
                    .markers
                    .iter()
                    .any(|(known, info)| number.parse() == Ok(*known) && info.id == marker.id);
                if known
                    && (at == "*" || at == locale)
                    && attributes == req.id.marker_attributes.as_str()
                {
                    let mut metadata = DataResponseMetadata::default();
                    metadata.buffer_format = Some(BufferFormat::Postcard1);
                    let index = index.parse().expect("a payload index");
                    return Ok(DataResponse {
                        metadata,
                        payload: DataPayload::from_static_buffer(payload(index)),
                    });
                }
            }
            Err(DataErrorKind::IdentifierNotFound.with_req(marker, req))
        }
    }

    /// The `|`-separated fields of a spec.
    fn fields<const N: usize>(spec: &'static str) -> [&'static str; N] {
        let mut parts = spec.splitn(N, '|');
        ::core::array::from_fn(|_| parts.next().unwrap_or_default())
    }

    // @helper host_collator
    /// The collation data markers, by the number specs name them with (scripts/icu-data.mjs).
    static COLLATION_MARKERS: [(usize, DataMarkerInfo); 9] = {
        use ::icu_collator::provider::*;
        use ::icu_normalizer::provider::*;
        [
            (0, CollationRootV1::INFO),
            (1, CollationTailoringV1::INFO),
            (2, CollationDiacriticsV1::INFO),
            (3, CollationJamoV1::INFO),
            (4, CollationMetadataV1::INFO),
            (5, CollationReorderingV1::INFO),
            (6, CollationSpecialPrimariesV1::INFO),
            (7, NormalizerNfdDataV1::INFO),
            (8, NormalizerNfdTablesV1::INFO),
        ]
    };

    /// An `Intl.Collator`: the collator and whether it orders digits by value.
    #[derive(Clone)]
    pub struct Collator(Arc<(::icu_collator::Collator, bool)>);

    impl PartialEq for Collator {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::fmt::Debug for Collator {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("Collator")
        }
    }

    impl Collator {
        /// The collator of spec `index`: `locale|collation|caseFirst|sensitivity|numeric|requests`.
        pub fn new(index: f64) -> Self {
            static BUILT: OnceLock<Slots<Collator>> = OnceLock::new();
            let built = BUILT.get_or_init(|| COLLATORS.iter().map(|_| OnceLock::new()).collect());
            built[index as usize]
                .get_or_init(|| Self::build(COLLATORS[index as usize]))
                .clone()
        }

        fn build(spec: &'static str) -> Self {
            use ::icu_collator::options::{
                AlternateHandling, CaseLevel, CollatorOptions, Strength,
            };
            use ::icu_collator::preferences::{
                CollationCaseFirst, CollationNumericOrdering, CollationType,
            };
            let [
                locale,
                collation,
                case_first,
                sensitivity,
                numeric,
                requests,
            ] = fields(spec);
            let locale = ::icu_locale_core::Locale::try_from_str(locale).expect("a locale");
            let mut prefs = ::icu_collator::CollatorPreferences::from(&locale);
            if !collation.is_empty() {
                let value = ::icu_locale_core::extensions::unicode::Value::try_from_str(collation)
                    .expect("a collation type");
                prefs.collation_type =
                    Some(CollationType::try_from(&value).expect("a collation type"));
            }
            prefs.case_first = Some(match case_first {
                "upper" => CollationCaseFirst::Upper,
                "lower" => CollationCaseFirst::Lower,
                _ => CollationCaseFirst::False,
            });
            if numeric == "1" {
                prefs.numeric_ordering = Some(CollationNumericOrdering::True);
            }
            let mut options = CollatorOptions::default();
            options.strength = Some(match sensitivity {
                "base" | "case" => Strength::Primary,
                "accent" => Strength::Secondary,
                _ => Strength::Tertiary,
            });
            if sensitivity == "case" {
                options.case_level = Some(CaseLevel::On);
            }
            options.alternate_handling = Some(AlternateHandling::NonIgnorable);
            let table = Table {
                requests,
                markers: &COLLATION_MARKERS,
            };
            let collator =
                ::icu_collator::Collator::try_new_with_buffer_provider(&table, prefs, options)
                    .expect("collation data");
            Collator(Arc::new((collator, numeric == "1")))
        }

        /// `compare(a, b)`: -1, 0 or 1.
        pub fn compare(&self, a: &[u16], b: &[u16]) -> f64 {
            let (collator, numeric) = &*self.0;
            check_collated(a, *numeric);
            check_collated(b, *numeric);
            match collator.as_borrowed().compare_utf16(a, b) {
                ::core::cmp::Ordering::Less => -1.0,
                ::core::cmp::Ordering::Equal => 0.0,
                ::core::cmp::Ordering::Greater => 1.0,
            }
        }
    }

    /// Stops on text ICU4X collates differently from Node.js's ICU4C: an unpaired surrogate
    /// (ICU4X orders it as U+FFFD, ICU4C as an unassigned code point) and, with `numeric`, a
    /// decimal digit outside ASCII (ICU4C's numeric order of those depends on the locale).
    fn check_collated(text: &[u16], numeric: bool) {
        // The decimal digits (General_Category Nd, Unicode 17) outside ASCII.
        const DIGITS: [(u32, u32); 71] = [
            (0x660, 0x669),
            (0x6F0, 0x6F9),
            (0x7C0, 0x7C9),
            (0x966, 0x96F),
            (0x9E6, 0x9EF),
            (0xA66, 0xA6F),
            (0xAE6, 0xAEF),
            (0xB66, 0xB6F),
            (0xBE6, 0xBEF),
            (0xC66, 0xC6F),
            (0xCE6, 0xCEF),
            (0xD66, 0xD6F),
            (0xDE6, 0xDEF),
            (0xE50, 0xE59),
            (0xED0, 0xED9),
            (0xF20, 0xF29),
            (0x1040, 0x1049),
            (0x1090, 0x1099),
            (0x17E0, 0x17E9),
            (0x1810, 0x1819),
            (0x1946, 0x194F),
            (0x19D0, 0x19D9),
            (0x1A80, 0x1A89),
            (0x1A90, 0x1A99),
            (0x1B50, 0x1B59),
            (0x1BB0, 0x1BB9),
            (0x1C40, 0x1C49),
            (0x1C50, 0x1C59),
            (0xA620, 0xA629),
            (0xA8D0, 0xA8D9),
            (0xA900, 0xA909),
            (0xA9D0, 0xA9D9),
            (0xA9F0, 0xA9F9),
            (0xAA50, 0xAA59),
            (0xABF0, 0xABF9),
            (0xFF10, 0xFF19),
            (0x104A0, 0x104A9),
            (0x10D30, 0x10D39),
            (0x10D40, 0x10D49),
            (0x11066, 0x1106F),
            (0x110F0, 0x110F9),
            (0x11136, 0x1113F),
            (0x111D0, 0x111D9),
            (0x112F0, 0x112F9),
            (0x11450, 0x11459),
            (0x114D0, 0x114D9),
            (0x11650, 0x11659),
            (0x116C0, 0x116C9),
            (0x116D0, 0x116E3),
            (0x11730, 0x11739),
            (0x118E0, 0x118E9),
            (0x11950, 0x11959),
            (0x11BF0, 0x11BF9),
            (0x11C50, 0x11C59),
            (0x11D50, 0x11D59),
            (0x11DA0, 0x11DA9),
            (0x11DE0, 0x11DE9),
            (0x11F50, 0x11F59),
            (0x16130, 0x16139),
            (0x16A60, 0x16A69),
            (0x16AC0, 0x16AC9),
            (0x16B50, 0x16B59),
            (0x16D70, 0x16D79),
            (0x1CCF0, 0x1CCF9),
            (0x1D7CE, 0x1D7FF),
            (0x1E140, 0x1E149),
            (0x1E2F0, 0x1E2F9),
            (0x1E4F0, 0x1E4F9),
            (0x1E5F1, 0x1E5FA),
            (0x1E950, 0x1E959),
            (0x1FBF0, 0x1FBF9),
        ];
        for unit in ::core::char::decode_utf16(text.iter().copied()) {
            let Ok(c) = unit else {
                panic!(
                    "Intl.Collator does not compare text with unpaired surrogates (ICU4X orders them differently from Node.js)"
                );
            };
            let c = u32::from(c);
            if numeric && c >= 0x660 && DIGITS.iter().any(|&(low, high)| (low..=high).contains(&c))
            {
                panic!(
                    "Intl.Collator with numeric: true only compares text whose decimal digits are ASCII (ICU4X orders other digits differently from Node.js)"
                );
            }
        }
    }

    /// `compare(a, b)` of collator spec `index`.
    pub fn collator_compare(a: &[u16], b: &[u16], index: f64) -> f64 {
        Collator::new(index).compare(a, b)
    }

    /// `compare(a, b)` of a collator held as a value.
    pub fn collator_compare_with(a: &[u16], b: &[u16], collator: Collator) -> f64 {
        collator.compare(a, b)
    }

    // @end-helper
    // @helper host_segmenter
    /// The segmentation data markers, by the number specs name them with (scripts/icu-data.mjs).
    static SEGMENTATION_MARKERS: [(usize, DataMarkerInfo); 3] = {
        use ::icu_segmenter::provider::*;
        [
            (9, SegmenterBreakGraphemeClusterV1::INFO),
            (10, SegmenterBreakSentenceV1::INFO),
            (11, SegmenterBreakSentenceOverrideV1::INFO),
        ]
    };

    /// `word::segment`.
    type WordSegment = fn(&[u16], bool) -> Vec<(usize, u16)>;

    enum Rules {
        Grapheme(::icu_segmenter::GraphemeClusterSegmenter),
        Sentence(::icu_segmenter::SentenceSegmenter),
        /// Word segmentation (`word::segment`), with the POSIX rules or not.
        Word(WordSegment, bool),
    }

    /// An `Intl.Segmenter`.
    #[derive(Clone)]
    pub struct Segmenter(Arc<Rules>);

    impl PartialEq for Segmenter {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::fmt::Debug for Segmenter {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("Segmenter")
        }
    }

    impl Segmenter {
        /// The segmenter of spec `index`: `granularity|locale|requests`.
        pub fn new(index: f64) -> Self {
            static BUILT: OnceLock<Slots<Segmenter>> = OnceLock::new();
            let built = BUILT.get_or_init(|| SEGMENTERS.iter().map(|_| OnceLock::new()).collect());
            built[index as usize]
                .get_or_init(|| Self::build(SEGMENTERS[index as usize]))
                .clone()
        }

        fn build(spec: &'static str) -> Self {
            let [granularity, locale, requests] = fields(spec);
    // @end-helper
    // @helper host_word_segmenter
            if granularity == "word" {
                return Segmenter(Arc::new(Rules::Word(word::segment, requests == "posix")));
            }
    // @end-helper
    // @helper host_segmenter
            let table = Table {
                requests,
                markers: &SEGMENTATION_MARKERS,
            };
            Segmenter(Arc::new(if granularity == "grapheme" {
                Rules::Grapheme(
                    ::icu_segmenter::GraphemeClusterSegmenter::try_new_with_buffer_provider(&table)
                        .expect("segmentation data"),
                )
            } else {
                let locale =
                    ::icu_locale_core::LanguageIdentifier::try_from_str(locale).expect("a locale");
                let mut options = ::icu_segmenter::options::SentenceBreakOptions::default();
                options.content_locale = Some(&locale);
                Rules::Sentence(
                    ::icu_segmenter::SentenceSegmenter::try_new_with_buffer_provider(
                        &table, options,
                    )
                    .expect("segmentation data"),
                )
            }))
        }

        /// `segment(text)`: each segment as its index (two code units, high first), whether it
        /// is word-like (0 or 1, or 2 when the segmenter does not say), then its text.
        pub fn segment(&self, text: &[u16]) -> Vec<Vec<u16>> {
            let breaks: Vec<(usize, u16)> = match &*self.0 {
                Rules::Grapheme(rules) => rules
                    .as_borrowed()
                    .segment_utf16(text)
                    .map(|at| (at, 2))
                    .collect(),
                Rules::Sentence(rules) => rules
                    .as_borrowed()
                    .segment_utf16(text)
                    .map(|at| (at, 2))
                    .collect(),
                Rules::Word(segment, posix) => segment(text, *posix),
            };
            breaks
                .windows(2)
                .map(|pair| {
                    let (start, end) = (pair[0].0, pair[1].0);
                    let mut item = Vec::with_capacity(3 + end - start);
                    item.push((start >> 16) as u16);
                    item.push(start as u16);
                    item.push(pair[1].1);
                    item.extend_from_slice(&text[start..end]);
                    item
                })
                .collect()
        }
    }

    /// `segment(text)` of segmenter spec `index`.
    pub fn segment(text: &[u16], index: f64) -> Vec<Vec<u16>> {
        Segmenter::new(index).segment(text)
    }

    /// `segment(text)` of a segmenter held as a value.
    pub fn segment_with(text: &[u16], segmenter: Segmenter) -> Vec<Vec<u16>> {
        segmenter.segment(text)
    }

    // @end-helper
    /// The index of a segment from `segment`.
    pub fn segment_index(item: &[u16]) -> f64 {
        f64::from(u32::from(item[0]) << 16 | u32::from(item[1]))
    }

    /// The text of a segment from `segment`.
    pub fn segment_text(item: &[u16]) -> Vec<u16> {
        item[3..].to_vec()
    }

    /// The `isWordLike` of a segment from `segment` (undefined but for word granularity).
    pub fn segment_word_like(item: &[u16]) -> Option<bool> {
        match item[2] {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }

    /// The code unit index `containing(index)` looks for (ToIntegerOrInfinity: NaN is 0).
    pub fn segment_position(index: f64) -> f64 {
        if index.is_nan() {
            0.0
        } else {
            index.trunc() + 0.0
        }
    }

    // @helper host_word_segmenter
    /// The payload at `index` of `WORD`, decoded from base64 once.
    fn word_payload(index: usize) -> &'static [u8] {
        static DECODED: OnceLock<Slots<Box<[u8]>>> = OnceLock::new();
        let slots = DECODED.get_or_init(|| WORD.iter().map(|_| OnceLock::new()).collect());
        slots[index].get_or_init(|| decode(WORD[index]))
    }

    /// Word segmentation as ICU4C 78.2 does it, for Node.js 24.14.1's `Intl.Segmenter` with
    /// granularity 'word' (V8 iterates an ICU `RuleBasedBreakIterator` from the start): the
    /// rule-based break iterator (rbbi.cpp, rbbi_cache.cpp) over ICU's compiled word rules, and
    /// its dictionary break engines (dictbe.cpp, dictionarydata.cpp) for Thai, Lao, Burmese,
    /// Khmer, Chinese and Japanese over ICU's dictionaries. The rules and dictionaries are
    /// `WORD`'s payloads, read from Node.js's own ICU data (scripts/icu-word-data.mjs): word.brk,
    /// word_POSIX.brk, thaidict, laodict, burmesedict, khmerdict and cjdict.
    mod word {
        use ::std::vec::Vec;

        /// The text, with ICU's UText operations on UTF-16 (an unpaired surrogate is a code point).
        #[derive(Clone, Copy)]
        struct Cursor<'t> {
            text: &'t [u16],
            at: usize,
        }

        const DONE: i32 = -1;

        impl<'t> Cursor<'t> {
            fn new(text: &'t [u16]) -> Self {
                Cursor { text, at: 0 }
            }
            /// `utext_setNativeIndex`: within the text, moved back to the start of a surrogate pair.
            fn set(&mut self, at: usize) {
                let at = at.min(self.text.len());
                self.at = at;
                if at > 0
                    && at < self.text.len()
                    && (0xDC00..0xE000).contains(&self.text[at])
                    && (0xD800..0xDC00).contains(&self.text[at - 1])
                {
                    self.at = at - 1;
                }
            }
            /// The code point at `at` and its length, or `DONE` at the end.
            fn at32(&self, at: usize) -> (i32, usize) {
                let Some(&unit) = self.text.get(at) else {
                    return (DONE, 0);
                };
                if (0xD800..0xDC00).contains(&unit)
                    && let Some(&trail) = self.text.get(at + 1)
                    && (0xDC00..0xE000).contains(&trail)
                {
                    return (
                        0x10000 + ((i32::from(unit) - 0xD800) << 10) + (i32::from(trail) - 0xDC00),
                        2,
                    );
                }
                (i32::from(unit), 1)
            }
            fn current32(&self) -> i32 {
                self.at32(self.at).0
            }
            fn next32(&mut self) -> i32 {
                let (c, len) = self.at32(self.at);
                self.at += len;
                c
            }
            fn previous32(&mut self) -> i32 {
                if self.at == 0 {
                    return DONE;
                }
                let unit = self.text[self.at - 1];
                if (0xDC00..0xE000).contains(&unit)
                    && self.at >= 2
                    && (0xD800..0xDC00).contains(&self.text[self.at - 2])
                {
                    self.at -= 2;
                    return self.at32(self.at).0;
                }
                self.at -= 1;
                i32::from(unit)
            }
            /// `utext_moveIndex32` forward.
            fn forward32(&mut self, count: usize) {
                for _ in 0..count {
                    if self.next32() == DONE {
                        break;
                    }
                }
            }
        }

        fn read_u16(data: &[u8], at: usize) -> u32 {
            u32::from(u16::from_le_bytes([data[at], data[at + 1]]))
        }

        fn read_u32(data: &[u8], at: usize) -> u32 {
            u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]])
        }

        /// A UCPTrie (ucptrie.cpp), as the break rules store character categories.
        struct CodePointTrie {
            data: &'static [u8],
            index: usize,
            values: usize,
            data_length: usize,
            high_start: u32,
            fast: bool,
            width: u32,
        }

        impl CodePointTrie {
            fn new(data: &'static [u8]) -> Self {
                assert_eq!(read_u32(data, 0), 0x5472_6933, "a UCPTrie");
                let options = read_u16(data, 4);
                let index_length = read_u16(data, 6) as usize;
                let data_length = (((options & 0xF000) << 4) | read_u16(data, 8)) as usize;
                let high_start = read_u16(data, 14) << 9;
                CodePointTrie {
                    data,
                    index: 16,
                    values: 16 + index_length * 2,
                    data_length,
                    high_start,
                    fast: (options >> 6) & 3 == 0,
                    width: options & 7,
                }
            }
            fn index(&self, at: u32) -> u32 {
                read_u16(self.data, self.index + at as usize * 2)
            }
            fn get(&self, c: i32) -> u32 {
                let c = c as u32;
                let at = if c <= 0x7F {
                    c
                } else if c <= if self.fast { 0xFFFF } else { 0xFFF } {
                    self.index(c >> 6) + (c & 63)
                } else if c <= 0x10FFFF {
                    if c >= self.high_start {
                        self.data_length as u32 - 2
                    } else {
                        let mut i1 = c >> 14;
                        i1 += if self.fast { 1024 - 4 } else { 64 };
                        let mut i3_block = self.index(self.index(i1) + ((c >> 9) & 31));
                        let mut i3 = (c >> 4) & 31;
                        let block = if i3_block & 0x8000 == 0 {
                            self.index(i3_block + i3)
                        } else {
                            i3_block = (i3_block & 0x7FFF) + (i3 & !7) + (i3 >> 3);
                            i3 &= 7;
                            let high = (self.index(i3_block) << (2 + 2 * i3)) & 0x30000;
                            high | self.index(i3_block + 1 + i3)
                        };
                        block + (c & 15)
                    }
                } else {
                    self.data_length as u32 - 1
                };
                match self.width {
                    0 => read_u16(self.data, self.values + at as usize * 2),
                    1 => read_u32(self.data, self.values + at as usize * 4),
                    _ => u32::from(self.data[self.values + at as usize]),
                }
            }
        }

        /// Compiled break rules (rbbidata.h).
        struct Rules {
            data: &'static [u8],
            table: usize,
            row_length: usize,
            eight_bit: bool,
            dictionary_start: u32,
            bof_required: bool,
            statuses: usize,
            trie: CodePointTrie,
        }

        impl Rules {
            fn new(data: &'static [u8]) -> Self {
                assert_eq!(read_u32(data, 0), 0xB1A0, "break rules");
                let forward = read_u32(data, 16) as usize;
                let trie = read_u32(data, 32) as usize;
                let flags = read_u32(data, forward + 16);
                assert_eq!(read_u32(data, forward + 12), 0, "rules without lookahead");
                Rules {
                    data,
                    table: forward + 20,
                    row_length: read_u32(data, forward + 4) as usize,
                    eight_bit: flags & 4 != 0,
                    dictionary_start: read_u32(data, forward + 8),
                    bof_required: flags & 2 != 0,
                    statuses: read_u32(data, 48) as usize,
                    trie: CodePointTrie::new(&data[trie..]),
                }
            }
            /// A field of a state's row: accepting (0), lookahead (1), tags (2), then the next states.
            fn row(&self, state: u32, field: usize) -> u32 {
                let at = self.table + self.row_length * state as usize;
                if self.eight_bit {
                    u32::from(self.data[at + field])
                } else {
                    read_u16(self.data, at + field * 2)
                }
            }
            fn category(&self, c: i32) -> u32 {
                self.trie.get(c)
            }
            /// The largest rule status of a status index (getRuleStatus).
            fn status(&self, index: u32) -> i32 {
                let at = self.statuses + index as usize * 4;
                let count = read_u32(self.data, at) as usize;
                read_u32(self.data, at + count * 4) as i32
            }

            /// `handleNext` from `position`: the next boundary, its status index, and the number of
            /// dictionary characters before it, or `None` at the end.
            fn next(&self, text: &[u16], position: usize) -> Option<(usize, u32, u32)> {
                let mut cursor = Cursor::new(text);
                cursor.set(position);
                let initial = cursor.at;
                let mut result = initial;
                let mut status = 0;
                let mut dictionary = 0;
                let mut c = cursor.next32();
                if c == DONE {
                    return None;
                }
                let mut state = 1;
                let mut category = 0;
                // 0 run, 1 start, 2 end
                let mut mode = 0;
                if self.bof_required {
                    category = 2;
                    mode = 1;
                }
                loop {
                    if c == DONE {
                        if mode == 2 {
                            break;
                        }
                        mode = 2;
                        category = 1;
                    }
                    if mode == 0 {
                        category = self.category(c);
                        if category >= self.dictionary_start {
                            dictionary += 1;
                        }
                    }
                    state = self.row(state, 3 + category as usize);
                    let accepting = self.row(state, 0);
                    if accepting == 1 {
                        if mode != 1 {
                            result = cursor.at;
                        }
                        status = self.row(state, 2);
                    }
                    if state == 0 {
                        break;
                    }
                    if mode == 0 {
                        c = cursor.next32();
                    } else if mode == 1 {
                        mode = 0;
                    }
                }
                if result == initial {
                    cursor.set(initial);
                    cursor.next32();
                    result = cursor.at;
                    status = 0;
                }
                Some((result, status, dictionary))
            }
        }

        /// A UVector32 of breaks: `peeki` and `popi` give 0 when it is empty.
        fn peek(breaks: &[usize]) -> usize {
            breaks.last().copied().unwrap_or(0)
        }

        // --- Dictionaries (dictionarydata.cpp, bytestrie.cpp, ucharstrie.cpp) -------------------------

        const NO_MATCH: u8 = 0;
        const NO_VALUE: u8 = 1;
        const FINAL_VALUE: u8 = 2;
        const INTERMEDIATE_VALUE: u8 = 3;

        fn has_value(result: u8) -> bool {
            result >= FINAL_VALUE
        }

        /// A BytesTrie.
        struct BytesTrie<'d> {
            bytes: &'d [u8],
            pos: Option<usize>,
            remaining: i32,
        }

        impl BytesTrie<'_> {
            fn value_result(node: u32) -> u8 {
                INTERMEDIATE_VALUE - (node & 1) as u8
            }
            fn skip_value(&self, mut pos: usize, lead: u32) -> usize {
                if lead >= 0x51 << 1 {
                    if lead < 0x6C << 1 {
                        pos += 1;
                    } else if lead < 0x7E << 1 {
                        pos += 2;
                    } else {
                        pos += 3 + ((lead >> 1) & 1) as usize;
                    }
                }
                pos
            }
            fn skip_delta(&self, mut pos: usize) -> usize {
                let delta = u32::from(self.bytes[pos]);
                pos += 1;
                if delta >= 0xC0 {
                    if delta < 0xF0 {
                        pos += 1;
                    } else if delta < 0xFE {
                        pos += 2;
                    } else {
                        pos += 3 + (delta & 1) as usize;
                    }
                }
                pos
            }
            fn byte(&self, at: usize) -> u32 {
                u32::from(self.bytes[at])
            }
            fn jump_by_delta(&self, mut pos: usize) -> usize {
                let mut delta = self.byte(pos);
                pos += 1;
                if delta < 0xC0 {
                } else if delta < 0xF0 {
                    delta = ((delta - 0xC0) << 8) | self.byte(pos);
                    pos += 1;
                } else if delta < 0xFE {
                    delta = ((delta - 0xF0) << 16) | (self.byte(pos) << 8) | self.byte(pos + 1);
                    pos += 2;
                } else if delta == 0xFE {
                    delta = (self.byte(pos) << 16) | (self.byte(pos + 1) << 8) | self.byte(pos + 2);
                    pos += 3;
                } else {
                    delta = (self.byte(pos) << 24)
                        | (self.byte(pos + 1) << 16)
                        | (self.byte(pos + 2) << 8)
                        | self.byte(pos + 3);
                    pos += 4;
                }
                pos + delta as usize
            }
            fn branch_next(&mut self, mut pos: usize, mut length: u32, input: u32) -> u8 {
                if length == 0 {
                    length = self.byte(pos);
                    pos += 1;
                }
                length += 1;
                while length > 5 {
                    let unit = self.byte(pos);
                    pos += 1;
                    if input < unit {
                        length >>= 1;
                        pos = self.jump_by_delta(pos);
                    } else {
                        length -= length >> 1;
                        pos = self.skip_delta(pos);
                    }
                }
                loop {
                    let unit = self.byte(pos);
                    pos += 1;
                    if input == unit {
                        let mut node = self.byte(pos);
                        let result = if node & 1 != 0 {
                            FINAL_VALUE
                        } else {
                            pos += 1;
                            node >>= 1;
                            let delta = if node < 0x51 {
                                node - 0x10
                            } else if node < 0x6C {
                                let delta = ((node - 0x51) << 8) | self.byte(pos);
                                pos += 1;
                                delta
                            } else if node < 0x7E {
                                let delta = ((node - 0x6C) << 16) | (self.byte(pos) << 8) | self.byte(pos + 1);
                                pos += 2;
                                delta
                            } else if node == 0x7E {
                                let delta = (self.byte(pos) << 16) | (self.byte(pos + 1) << 8) | self.byte(pos + 2);
                                pos += 3;
                                delta
                            } else {
                                let delta = (self.byte(pos) << 24)
                                    | (self.byte(pos + 1) << 16)
                                    | (self.byte(pos + 2) << 8)
                                    | self.byte(pos + 3);
                                pos += 4;
                                delta
                            };
                            pos += delta as usize;
                            node = self.byte(pos);
                            if node >= 0x20 {
                                Self::value_result(node)
                            } else {
                                NO_VALUE
                            }
                        };
                        self.pos = Some(pos);
                        return result;
                    }
                    length -= 1;
                    let lead = self.byte(pos);
                    pos = self.skip_value(pos + 1, lead);
                    if length <= 1 {
                        break;
                    }
                }
                let unit = self.byte(pos);
                pos += 1;
                if input == unit {
                    self.pos = Some(pos);
                    let node = self.byte(pos);
                    if node >= 0x20 {
                        Self::value_result(node)
                    } else {
                        NO_VALUE
                    }
                } else {
                    self.pos = None;
                    NO_MATCH
                }
            }
            fn next_impl(&mut self, mut pos: usize, input: u32) -> u8 {
                loop {
                    let mut node = self.byte(pos);
                    pos += 1;
                    if node < 0x10 {
                        return self.branch_next(pos, node, input);
                    } else if node < 0x20 {
                        let length = node as i32 - 0x10;
                        let unit = self.byte(pos);
                        pos += 1;
                        if input == unit {
                            self.remaining = length - 1;
                            self.pos = Some(pos);
                            return if self.remaining < 0 && {
                                node = self.byte(pos);
                                node >= 0x20
                            } {
                                Self::value_result(node)
                            } else {
                                NO_VALUE
                            };
                        }
                        break;
                    } else if node & 1 != 0 {
                        break;
                    } else {
                        pos = self.skip_value(pos, node);
                    }
                }
                self.pos = None;
                NO_MATCH
            }
            fn first(&mut self, input: i32) -> u8 {
                self.remaining = -1;
                let input = if input < 0 { input + 0x100 } else { input } as u32;
                self.next_impl(0, input)
            }
            fn next(&mut self, input: i32) -> u8 {
                let Some(mut pos) = self.pos else {
                    return NO_MATCH;
                };
                let input = if input < 0 { input + 0x100 } else { input } as u32;
                let length = self.remaining;
                if length >= 0 {
                    let unit = self.byte(pos);
                    pos += 1;
                    if input == unit {
                        self.remaining = length - 1;
                        self.pos = Some(pos);
                        let node = self.byte(pos);
                        return if self.remaining < 0 && node >= 0x20 {
                            Self::value_result(node)
                        } else {
                            NO_VALUE
                        };
                    }
                    self.pos = None;
                    return NO_MATCH;
                }
                self.next_impl(pos, input)
            }
        }

        /// A UCharsTrie.
        struct CharsTrie<'d> {
            units: &'d [u8],
            pos: Option<usize>,
            remaining: i32,
        }

        impl CharsTrie<'_> {
            fn unit(&self, at: usize) -> u32 {
                read_u16(self.units, at * 2)
            }
            fn value_result(node: u32) -> u8 {
                INTERMEDIATE_VALUE - (node >> 15) as u8
            }
            fn skip_value_lead(pos: usize, lead: u32) -> usize {
                if lead >= 0x4000 {
                    if lead < 0x7FFF { pos + 1 } else { pos + 2 }
                } else {
                    pos
                }
            }
            fn skip_node_value(pos: usize, lead: u32) -> usize {
                if lead >= 0x4040 {
                    if lead < 0x7FC0 { pos + 1 } else { pos + 2 }
                } else {
                    pos
                }
            }
            fn jump_by_delta(&self, mut pos: usize) -> usize {
                let mut delta = self.unit(pos);
                pos += 1;
                if delta >= 0xFC00 {
                    if delta == 0xFFFF {
                        delta = (self.unit(pos) << 16) | self.unit(pos + 1);
                        pos += 2;
                    } else {
                        delta = ((delta - 0xFC00) << 16) | self.unit(pos);
                        pos += 1;
                    }
                }
                pos + delta as usize
            }
            fn skip_delta(&self, mut pos: usize) -> usize {
                let delta = self.unit(pos);
                pos += 1;
                if delta >= 0xFC00 {
                    if delta == 0xFFFF {
                        pos += 2;
                    } else {
                        pos += 1;
                    }
                }
                pos
            }
            fn branch_next(&mut self, mut pos: usize, mut length: u32, input: i32) -> u8 {
                if length == 0 {
                    length = self.unit(pos);
                    pos += 1;
                }
                length += 1;
                while length > 5 {
                    let unit = self.unit(pos);
                    pos += 1;
                    if input < unit as i32 {
                        length >>= 1;
                        pos = self.jump_by_delta(pos);
                    } else {
                        length -= length >> 1;
                        pos = self.skip_delta(pos);
                    }
                }
                loop {
                    let unit = self.unit(pos);
                    pos += 1;
                    if input == unit as i32 {
                        let mut node = self.unit(pos);
                        let result = if node & 0x8000 != 0 {
                            FINAL_VALUE
                        } else {
                            pos += 1;
                            let delta = if node < 0x4000 {
                                node
                            } else if node < 0x7FFF {
                                let delta = ((node - 0x4000) << 16) | self.unit(pos);
                                pos += 1;
                                delta
                            } else {
                                let delta = (self.unit(pos) << 16) | self.unit(pos + 1);
                                pos += 2;
                                delta
                            };
                            pos += delta as usize;
                            node = self.unit(pos);
                            if node >= 0x40 {
                                Self::value_result(node)
                            } else {
                                NO_VALUE
                            }
                        };
                        self.pos = Some(pos);
                        return result;
                    }
                    length -= 1;
                    let lead = self.unit(pos);
                    pos = Self::skip_value_lead(pos + 1, lead & 0x7FFF);
                    if length <= 1 {
                        break;
                    }
                }
                let unit = self.unit(pos);
                pos += 1;
                if input == unit as i32 {
                    self.pos = Some(pos);
                    let node = self.unit(pos);
                    if node >= 0x40 {
                        Self::value_result(node)
                    } else {
                        NO_VALUE
                    }
                } else {
                    self.pos = None;
                    NO_MATCH
                }
            }
            fn next_impl(&mut self, mut pos: usize, input: i32) -> u8 {
                let mut node = self.unit(pos);
                pos += 1;
                loop {
                    if node < 0x30 {
                        return self.branch_next(pos, node, input);
                    } else if node < 0x40 {
                        let length = node as i32 - 0x30;
                        let unit = self.unit(pos);
                        pos += 1;
                        if input == unit as i32 {
                            self.remaining = length - 1;
                            self.pos = Some(pos);
                            let node = self.unit(pos);
                            return if self.remaining < 0 && node >= 0x40 {
                                Self::value_result(node)
                            } else {
                                NO_VALUE
                            };
                        }
                        break;
                    } else if node & 0x8000 != 0 {
                        break;
                    } else {
                        pos = Self::skip_node_value(pos, node);
                        node &= 0x3F;
                    }
                }
                self.pos = None;
                NO_MATCH
            }
            fn first(&mut self, input: i32) -> u8 {
                self.remaining = -1;
                self.next_impl(0, input)
            }
            fn next(&mut self, input: i32) -> u8 {
                let Some(mut pos) = self.pos else {
                    return NO_MATCH;
                };
                let length = self.remaining;
                if length >= 0 {
                    let unit = self.unit(pos);
                    pos += 1;
                    if input == unit as i32 {
                        self.remaining = length - 1;
                        self.pos = Some(pos);
                        let node = self.unit(pos);
                        return if self.remaining < 0 && node >= 0x40 {
                            Self::value_result(node)
                        } else {
                            NO_VALUE
                        };
                    }
                    self.pos = None;
                    return NO_MATCH;
                }
                self.next_impl(pos, input)
            }
            fn value(&self) -> i32 {
                let mut pos = self.pos.expect("a trie position");
                let lead = self.unit(pos);
                pos += 1;
                if lead & 0x8000 != 0 {
                    let lead = lead & 0x7FFF;
                    (if lead < 0x4000 {
                        lead
                    } else if lead < 0x7FFF {
                        ((lead - 0x4000) << 16) | self.unit(pos)
                    } else {
                        (self.unit(pos) << 16) | self.unit(pos + 1)
                    }) as i32
                } else {
                    (if lead < 0x4040 {
                        (lead >> 6).wrapping_sub(1)
                    } else if lead < 0x7FC0 {
                        (((lead & 0x7FC0) - 0x4040) << 10) | self.unit(pos)
                    } else {
                        (self.unit(pos) << 16) | self.unit(pos + 1)
                    }) as i32
                }
            }
        }

        /// A dictionary (.dict): its trie and how it maps code points to bytes.
        struct Dictionary {
            trie: &'static [u8],
            chars: bool,
            transform: i32,
        }

        impl Dictionary {
            fn new(data: &'static [u8]) -> Self {
                let offset = read_u32(data, 0) as usize;
                let end = read_u32(data, 4) as usize;
                let kind = read_u32(data, 16) & 7;
                Dictionary {
                    trie: &data[offset..end],
                    chars: kind == 1,
                    transform: read_u32(data, 20) as i32,
                }
            }
            fn transform(&self, c: i32) -> i32 {
                if self.transform & 0x7F00_0000 == 0x0100_0000 {
                    if c == 0x200D {
                        return 0xFF;
                    } else if c == 0x200C {
                        return 0xFE;
                    }
                    let delta = c - (self.transform & 0x1F_FFFF);
                    if !(0..=0xFD).contains(&delta) {
                        return DONE;
                    }
                    return delta;
                }
                c
            }
            /// `matches`: the words starting at the cursor, up to `max_length` code units, at most
            /// `limit` of them; returns their number and leaves the cursor after the longest prefix.
            #[allow(clippy::too_many_arguments)]
            fn matches(
                &self,
                text: &mut Cursor,
                max_length: usize,
                limit: usize,
                mut lengths: Option<&mut [i32]>,
                mut cp_lengths: Option<&mut [i32]>,
                mut values: Option<&mut [i32]>,
                prefix: Option<&mut i32>,
            ) -> usize {
                let start = text.at;
                let mut count = 0;
                let mut matched = 0;
                let mut bytes = BytesTrie {
                    bytes: self.trie,
                    pos: Some(0),
                    remaining: -1,
                };
                let mut chars = CharsTrie {
                    units: self.trie,
                    pos: Some(0),
                    remaining: -1,
                };
                loop {
                    let c = text.next32();
                    if c < 0 {
                        break;
                    }
                    let result = if self.chars {
                        if matched == 0 {
                            chars.first(c)
                        } else {
                            chars.next(c)
                        }
                    } else if matched == 0 {
                        bytes.first(self.transform(c))
                    } else {
                        bytes.next(self.transform(c))
                    };
                    let length = text.at - start;
                    matched += 1;
                    if has_value(result) {
                        if count < limit {
                            if let Some(values) = values.as_deref_mut() {
                                values[count] = if self.chars { chars.value() } else { 0 };
                            }
                            if let Some(lengths) = lengths.as_deref_mut() {
                                lengths[count] = length as i32;
                            }
                            if let Some(cp_lengths) = cp_lengths.as_deref_mut() {
                                cp_lengths[count] = matched;
                            }
                            count += 1;
                        }
                        if result == FINAL_VALUE {
                            break;
                        }
                    } else if result == NO_MATCH {
                        break;
                    }
                    if length >= max_length {
                        break;
                    }
                }
                if let Some(prefix) = prefix {
                    *prefix = matched;
                }
                count
            }
        }

        // --- Break engines (dictbe.cpp) ----------------------------------------------------------------

        /// PossibleWord: the dictionary words at a position.
        #[derive(Clone, Copy)]
        struct PossibleWord {
            count: i32,
            prefix: i32,
            offset: isize,
            mark: i32,
            current: i32,
            cu_lengths: [i32; 20],
            cp_lengths: [i32; 20],
        }

        impl PossibleWord {
            fn new() -> Self {
                PossibleWord {
                    count: 0,
                    prefix: 0,
                    offset: -1,
                    mark: 0,
                    current: 0,
                    cu_lengths: [0; 20],
                    cp_lengths: [0; 20],
                }
            }
            fn candidates(&mut self, text: &mut Cursor, dictionary: &Dictionary, range_end: usize) -> i32 {
                let start = text.at;
                if start as isize != self.offset {
                    self.offset = start as isize;
                    let mut prefix = 0;
                    self.count = dictionary.matches(
                        text,
                        range_end.saturating_sub(start),
                        20,
                        Some(&mut self.cu_lengths),
                        Some(&mut self.cp_lengths),
                        None,
                        Some(&mut prefix),
                    ) as i32;
                    self.prefix = prefix;
                    if self.count <= 0 {
                        text.set(start);
                    }
                }
                if self.count > 0 {
                    text.set(start + self.cu_lengths[(self.count - 1) as usize] as usize);
                }
                self.current = self.count - 1;
                self.mark = self.current;
                self.count
            }
            fn accept_marked(&self, text: &mut Cursor) -> usize {
                let length = self.cu_lengths[self.mark as usize] as usize;
                text.set(self.offset as usize + length);
                length
            }
            fn back_up(&mut self, text: &mut Cursor) -> bool {
                if self.current > 0 {
                    self.current -= 1;
                    text.set(self.offset as usize + self.cu_lengths[self.current as usize] as usize);
                    return true;
                }
                false
            }
            fn mark_current(&mut self) {
                self.mark = self.current;
            }
            fn marked_cp_length(&self) -> i32 {
                self.cp_lengths[self.mark as usize]
            }
        }

        #[derive(Clone, Copy, PartialEq, Eq, Debug)]
        enum Engine {
            Thai,
            Lao,
            Burmese,
            Khmer,
            Cj,
        }

        use ::icu_properties::CodePointMapData;
        use ::icu_properties::props::{GeneralCategory, LineBreak, Script};

        fn script(c: i32) -> Script {
            if c < 0 {
                return Script::Unknown;
            }
            CodePointMapData::<Script>::new().get32(c as u32)
        }

        fn complex(c: i32) -> bool {
            c >= 0 && CodePointMapData::<LineBreak>::new().get32(c as u32) == LineBreak::ComplexContext
        }

        fn mark(c: i32) -> bool {
            c >= 0
                && matches!(
                    CodePointMapData::<GeneralCategory>::new().get32(c as u32),
                    GeneralCategory::NonspacingMark | GeneralCategory::SpacingMark | GeneralCategory::EnclosingMark
                )
        }

        impl Engine {
            fn script(self) -> Script {
                match self {
                    Engine::Thai => Script::Thai,
                    Engine::Lao => Script::Lao,
                    Engine::Burmese => Script::Myanmar,
                    Engine::Khmer => Script::Khmer,
                    Engine::Cj => Script::Han,
                }
            }
            /// The engine's characters (`fSet`).
            fn handles(self, c: i32) -> bool {
                match self {
                    Engine::Cj => {
                        matches!(script(c), Script::Han | Script::Hiragana | Script::Katakana)
                            || matches!(c, 0x30FC | 0xFF70 | 0xFF9E | 0xFF9F)
                    }
                    _ => script(c) == self.script() && complex(c),
                }
            }
            fn mark_set(self, c: i32) -> bool {
                c == 0x20 || (self.handles(c) && mark(c))
            }
            fn end_word_set(self, c: i32) -> bool {
                match self {
                    Engine::Thai => self.handles(c) && c != 0x0E31 && !(0x0E40..=0x0E44).contains(&c),
                    Engine::Lao => self.handles(c) && !(0x0EC0..=0x0EC4).contains(&c),
                    Engine::Burmese => self.handles(c),
                    Engine::Khmer => self.handles(c) && c != 0x17D2,
                    Engine::Cj => false,
                }
            }
            fn begin_word_set(self, c: i32) -> bool {
                match self {
                    Engine::Thai => (0x0E01..=0x0E2E).contains(&c) || (0x0E40..=0x0E44).contains(&c),
                    Engine::Lao => {
                        (0x0E81..=0x0EAE).contains(&c)
                            || (0x0EDC..=0x0EDD).contains(&c)
                            || (0x0EC0..=0x0EC4).contains(&c)
                    }
                    Engine::Burmese => (0x1000..=0x102A).contains(&c),
                    Engine::Khmer => (0x1780..=0x17B3).contains(&c),
                    Engine::Cj => false,
                }
            }
            /// `findBreaks`: the run of the engine's characters from `start`, before `end`.
            fn find_breaks(
                self,
                dictionaries: &Dictionaries,
                text: &mut Cursor,
                start: usize,
                end: usize,
                breaks: &mut Vec<usize>,
            ) -> i32 {
                text.set(start);
                let start = text.at;
                let mut c = text.current32();
                let mut current;
                loop {
                    current = text.at;
                    if current >= end || !self.handles(c) {
                        break;
                    }
                    text.next32();
                    c = text.current32();
                }
                let result = if self == Engine::Cj {
                    cj_range(&dictionaries.get(self), text.text, start, current, breaks)
                } else {
                    self.divide(&dictionaries.get(self), text, start, current, breaks)
                };
                text.set(current);
                result
            }

            /// `divideUpDictionaryRange` of the Thai, Lao, Burmese and Khmer engines.
            fn divide(
                self,
                dictionary: &Dictionary,
                text: &mut Cursor,
                range_start: usize,
                range_end: usize,
                breaks: &mut Vec<usize>,
            ) -> i32 {
                const LOOKAHEAD: u32 = 3;
                const ROOT_COMBINE_THRESHOLD: i32 = 3;
                const PREFIX_COMBINE_THRESHOLD: i32 = 3;
                const PAIYANNOI: i32 = 0x0E2F;
                const MAIYAMOK: i32 = 0x0E46;
                if self == Engine::Thai {
                    text.set(range_start);
                    text.forward32(4);
                    if text.at >= range_end {
                        return 0;
                    }
                    text.set(range_start);
                } else if range_end < range_start + 4 {
                    return 0;
                }
                let suffix = |c: i32| self == Engine::Thai && (c == PAIYANNOI || c == MAIYAMOK);
                let mut words_found: u32 = 0;
                let mut words = [PossibleWord::new(); 3];
                let slot = |n: u32| (n % LOOKAHEAD) as usize;
                text.set(range_start);
                loop {
                    let current = text.at;
                    if current >= range_end {
                        break;
                    }
                    let mut cp_word_length = 0;
                    let mut cu_word_length = 0;
                    let candidates = words[slot(words_found)].candidates(text, dictionary, range_end);
                    if candidates == 1 {
                        cu_word_length = words[slot(words_found)].accept_marked(text);
                        cp_word_length = words[slot(words_found)].marked_cp_length();
                        words_found += 1;
                    } else if candidates > 1 {
                        'found: {
                            if text.at >= range_end {
                                break 'found;
                            }
                            loop {
                                if words[slot(words_found + 1)].candidates(text, dictionary, range_end) > 0 {
                                    words[slot(words_found)].mark_current();
                                    if text.at >= range_end {
                                        break 'found;
                                    }
                                    loop {
                                        if words[slot(words_found + 2)].candidates(text, dictionary, range_end) != 0 {
                                            words[slot(words_found)].mark_current();
                                            break 'found;
                                        }
                                        if !words[slot(words_found + 1)].back_up(text) {
                                            break;
                                        }
                                    }
                                }
                                if !words[slot(words_found)].back_up(text) {
                                    break;
                                }
                            }
                        }
                        cu_word_length = words[slot(words_found)].accept_marked(text);
                        cp_word_length = words[slot(words_found)].marked_cp_length();
                        words_found += 1;
                    }
                    if text.at < range_end && cp_word_length < ROOT_COMBINE_THRESHOLD {
                        if words[slot(words_found)].candidates(text, dictionary, range_end) <= 0
                            && (cu_word_length == 0
                                || words[slot(words_found)].prefix < PREFIX_COMBINE_THRESHOLD)
                        {
                            let mut remaining = range_end as isize - (current + cu_word_length) as isize;
                            let mut chars = 0;
                            loop {
                                let pc_index = text.at;
                                let pc = text.next32();
                                let pc_size = text.at - pc_index;
                                chars += pc_size;
                                remaining -= pc_size as isize;
                                if remaining <= 0 {
                                    break;
                                }
                                let uc = text.current32();
                                if self.end_word_set(pc) && self.begin_word_set(uc) {
                                    let candidates =
                                        words[slot(words_found + 1)].candidates(text, dictionary, range_end);
                                    text.set(current + cu_word_length + chars);
                                    if candidates > 0 {
                                        break;
                                    }
                                }
                            }
                            if cu_word_length == 0 {
                                words_found += 1;
                            }
                            cu_word_length += chars;
                        } else {
                            text.set(current + cu_word_length);
                        }
                    }
                    loop {
                        let at = text.at;
                        if at >= range_end || !self.mark_set(text.current32()) {
                            break;
                        }
                        text.next32();
                        cu_word_length += text.at - at;
                    }
                    if self == Engine::Thai && text.at < range_end && cu_word_length > 0 {
                        let none = words[slot(words_found)].candidates(text, dictionary, range_end) <= 0;
                        let mut uc = text.current32();
                        if none && suffix(uc) {
                            if uc == PAIYANNOI {
                                if !suffix(text.previous32()) {
                                    text.next32();
                                    let at = text.at;
                                    text.next32();
                                    cu_word_length += text.at - at;
                                    uc = text.current32();
                                } else {
                                    text.next32();
                                }
                            }
                            if uc == MAIYAMOK {
                                if text.previous32() != MAIYAMOK {
                                    text.next32();
                                    let at = text.at;
                                    text.next32();
                                    cu_word_length += text.at - at;
                                } else {
                                    text.next32();
                                }
                            }
                        } else {
                            text.set(current + cu_word_length);
                        }
                    }
                    if cu_word_length > 0 {
                        breaks.push(current + cu_word_length);
                    }
                }
                if peek(breaks) >= range_end {
                    breaks.pop();
                    words_found = words_found.wrapping_sub(1);
                }
                words_found as i32
            }
        }

        fn is_katakana(c: i32) -> bool {
            (0x30A1..=0x30FE).contains(&c) && c != 0x30FB || (0xFF66..=0xFF9F).contains(&c)
        }

        /// NFKC's `hasBoundaryBefore` for the characters of the Chinese and Japanese engine: the
        /// decomposition starts with a starter (only U+FF9E and U+FF9F, which decompose to
        /// combining marks, have none).
        fn nfkc_boundary_before(c: i32) -> bool {
            let Some(ch) = char::from_u32(c as u32) else {
                return true;
            };
            let mut buffer = [0_u8; 4];
            let decomposed = ::icu_normalizer::DecomposingNormalizerBorrowed::new_nfkd()
                .normalize(ch.encode_utf8(&mut buffer));
            let first = decomposed.chars().next().unwrap_or(ch);
            ::icu_normalizer::properties::CanonicalCombiningClassMapBorrowed::new().get_u8(first) == 0
        }

        /// The code point at a code unit index of a string (`char32At`).
        fn char32_at(text: &[u16], at: usize) -> i32 {
            let mut cursor = Cursor::new(text);
            cursor.set(at);
            cursor.current32()
        }

        fn move_index32(text: &[u16], at: usize, count: usize) -> usize {
            let mut cursor = Cursor::new(text);
            cursor.set(at);
            cursor.forward32(count);
            cursor.at
        }

        /// `divideUpDictionaryRange` of the Chinese and Japanese engine (not phrase breaking).
        fn cj_range(
            dictionary: &Dictionary,
            text: &[u16],
            range_start: usize,
            range_end: usize,
            breaks: &mut Vec<usize>,
        ) -> i32 {
            if range_start >= range_end {
                return 0;
            }
            let mut input: Vec<u16> = text[range_start..range_end].to_vec();
            let mut map: Option<Vec<usize>> = None;
            let nfkc = ::icu_normalizer::ComposingNormalizerBorrowed::new_nfkc();
            if !nfkc.is_normalized_utf16(&input) {
                let mut normalized = Vec::new();
                let mut normalized_map = Vec::new();
                let mut at = 0;
                while at < input.len() {
                    let fragment_start = at;
                    loop {
                        at = move_index32(&input, at, 1);
                        if at == input.len() || nfkc_boundary_before(char32_at(&input, at)) {
                            break;
                        }
                    }
                    normalized.extend_from_slice(&nfkc.normalize_utf16(&input[fragment_start..at]));
                    while normalized_map.len() < normalized.len() {
                        normalized_map.push(fragment_start + range_start);
                    }
                }
                normalized_map.push(input.len() + range_start);
                map = Some(normalized_map);
                input = normalized;
            }
            let code_points = char::decode_utf16(input.iter().copied()).count();
            if code_points != input.len() {
                let had = map.is_some();
                let mut new_map = map.take().unwrap_or_default();
                let mut cp = 0;
                let mut cu = 0;
                loop {
                    if had {
                        new_map[cp] = new_map[cu];
                    } else {
                        new_map.push(cu + range_start);
                    }
                    cp += 1;
                    if cu == input.len() {
                        break;
                    }
                    cu = move_index32(&input, cu, 1);
                }
                map = Some(new_map);
            }
            const MAX: u32 = u32::MAX;
            let mut best: Vec<u32> = vec![MAX; code_points + 1];
            best[0] = 0;
            let mut prev: Vec<i32> = vec![-1; code_points + 1];
            let mut values = vec![0_i32; code_points];
            let mut lengths = vec![0_i32; code_points];
            let mut ix = 0;
            let mut previous_katakana = false;
            for i in 0..code_points {
                if best[i] != MAX {
                    let mut cursor = Cursor::new(&input);
                    cursor.set(ix);
                    let mut count = dictionary.matches(
                        &mut cursor,
                        20,
                        code_points,
                        None,
                        Some(&mut lengths),
                        Some(&mut values),
                        None,
                    );
                    let c = char32_at(&input, ix);
                    if (count == 0 || lengths[0] != 1) && !(0xAC00..=0xD7A3).contains(&c) {
                        if count < code_points {
                            values[count] = 255;
                            lengths[count] = 1;
                        }
                        count += 1;
                    }
                    for j in 0..count {
                        let (value, length) = if j < code_points {
                            (values[j], lengths[j])
                        } else {
                            (0, 0)
                        };
                        let snlp = best[i].wrapping_add(value as u32);
                        let end = length as usize + i;
                        if snlp < best[end] {
                            best[end] = snlp;
                            prev[end] = i as i32;
                        }
                    }
                    let katakana = is_katakana(c);
                    let mut run = 1;
                    if !previous_katakana && katakana {
                        let mut j = move_index32(&input, ix, 1);
                        while j < input.len() && run < 20 && is_katakana(char32_at(&input, j)) {
                            j = move_index32(&input, j, 1);
                            run += 1;
                        }
                        if run < 20 {
                            const COSTS: [u32; 9] = [8192, 984, 408, 240, 204, 252, 300, 372, 480];
                            let cost = if run > 8 { 8192 } else { COSTS[run] };
                            let snlp = best[i].wrapping_add(cost);
                            if snlp < best[i + run] {
                                best[i + run] = snlp;
                                prev[i + run] = i as i32;
                            }
                        }
                    }
                    previous_katakana = katakana;
                }
                ix = move_index32(&input, ix, 1);
            }
            let mut boundaries: Vec<usize> = Vec::new();
            if best[code_points] == MAX {
                boundaries.push(code_points);
            } else {
                let mut i = code_points as i32;
                while i > 0 {
                    boundaries.push(i as usize);
                    i = prev[i as usize];
                }
            }
            if breaks.is_empty() || peek(breaks) < range_start {
                boundaries.push(0);
            }
            let mut found: i32 = 0;
            let mut previous: isize = -1;
            for &cp in boundaries.iter().rev() {
                let position = match &map {
                    Some(map) => map[cp],
                    None => cp + range_start,
                };
                if position as isize > previous && position != range_start {
                    breaks.push(position);
                    found += 1;
                }
                previous = position as isize;
            }
            if !breaks.is_empty() && peek(breaks) == range_end {
                breaks.pop();
                found -= 1;
            }
            found
        }

        /// The dictionaries, by engine (payloads 2 to 6 of `WORD`).
        struct Dictionaries;

        impl Dictionaries {
            fn get(&self, engine: Engine) -> Dictionary {
                Dictionary::new(super::word_payload(match engine {
                    Engine::Thai => 2,
                    Engine::Lao => 3,
                    Engine::Burmese => 4,
                    Engine::Khmer => 5,
                    Engine::Cj => 6,
                }))
            }
        }

        /// The break engines an iterator has made, in its `getLanguageBreakEngine` order.
        #[derive(Default)]
        struct Engines {
            made: Vec<Engine>,
            /// The script of the reject engine (`UnhandledEngine`): `handleCharacter` replaces its set
            /// with the script of the character it is given.
            unhandled: Option<Script>,
            /// Whether ICU's process-wide factory holds a Chinese and Japanese engine already.
            cj_loaded: bool,
            /// Whether the choice of an engine depended on `cj_loaded`.
            dependent: bool,
            /// Whether this iterator made the factory load the Chinese and Japanese engine.
            loaded_cj: bool,
        }

        enum Chosen {
            Engine(Engine),
            Unhandled,
        }

        impl Engines {
            fn choose(&mut self, c: i32) -> Chosen {
                for &engine in self.made.iter().rev() {
                    if engine.handles(c) {
                        return Chosen::Engine(engine);
                    }
                }
                let script = script(c);
                if self.unhandled == Some(script) {
                    return Chosen::Unhandled;
                }
                // The factory first offers an engine it has already made that handles the character:
                // only the Chinese and Japanese engine handles characters outside its scripts (U+30FC,
                // U+FF70, U+FF9E and U+FF9F, of the Common script).
                if Engine::Cj.handles(c) && !matches!(script, Script::Hiragana | Script::Katakana | Script::Han) {
                    self.dependent = true;
                    if self.cj_loaded {
                        self.made.push(Engine::Cj);
                        return Chosen::Engine(Engine::Cj);
                    }
                }
                let engine = match script {
                    Script::Thai => Some(Engine::Thai),
                    Script::Lao => Some(Engine::Lao),
                    Script::Myanmar => Some(Engine::Burmese),
                    Script::Khmer => Some(Engine::Khmer),
                    Script::Hiragana | Script::Katakana | Script::Han => Some(Engine::Cj),
                    _ => None,
                };
                if let Some(engine) = engine {
                    if engine == Engine::Cj && !self.cj_loaded {
                        self.cj_loaded = true;
                        self.loaded_cj = true;
                    }
                    self.made.push(engine);
                    return Chosen::Engine(engine);
                }
                self.unhandled = Some(script);
                Chosen::Unhandled
            }
        }

        /// The boundaries of the word segmentation of `text`, after the first (0): each with its rule
        /// status (its largest value, as `getRuleStatus` gives it). Also whether the segmentation
        /// depended on `cj_loaded` (whether ICU had made its Chinese and Japanese engine before), and
        /// whether it made that engine.
        fn breaks(
            rules: &Rules,
            dictionaries: &Dictionaries,
            text: &[u16],
            cj_loaded: bool,
        ) -> (Vec<(usize, i32)>, bool, bool) {
            let mut engines = Engines {
                cj_loaded,
                ..Engines::default()
            };
            let mut out = Vec::new();
            let mut position = 0;
            let mut status = 0;
            // The dictionary cache: its breaks, its range and the status of its breaks.
            let mut cache: Vec<usize> = Vec::new();
            let mut cache_status = 0;
            loop {
                // DictionaryCache::following
                if let (Some(&first), Some(&last)) = (cache.first(), cache.last())
                    && position >= first
                    && position < last
                {
                    let next = *cache.iter().find(|&&at| at > position).expect("a break");
                    out.push((next, rules.status(cache_status)));
                    position = next;
                    status = cache_status;
                    continue;
                }
                let Some((end, end_status, dictionary)) = rules.next(text, position) else {
                    break;
                };
                if dictionary > 0 && end - position > 1 {
                    // populateDictionary
                    cache.clear();
                    let mut found: i32 = 0;
                    let mut cursor = Cursor::new(text);
                    cursor.set(position);
                    let mut c = cursor.current32();
                    let mut category = rules.category(c);
                    let mut guard = 0;
                    loop {
                        let mut current;
                        loop {
                            current = cursor.at;
                            if current >= end || category >= rules.dictionary_start {
                                break;
                            }
                            cursor.next32();
                            c = cursor.current32();
                            category = rules.category(c);
                        }
                        if current >= end {
                            break;
                        }
                        let before = cursor.at;
                        match engines.choose(c) {
                            Chosen::Engine(engine) => {
                                found += engine.find_breaks(dictionaries, &mut cursor, current, end, &mut cache);
                            }
                            Chosen::Unhandled => {
                                let unhandled = engines.unhandled;
                                cursor.set(current);
                                let mut c = cursor.current32();
                                while cursor.at < end && Some(script(c)) == unhandled {
                                    cursor.next32();
                                    c = cursor.current32();
                                }
                            }
                        }
                        if cursor.at == before {
                            guard += 1;
                            assert!(guard < 4, "word segmentation made no progress");
                        } else {
                            guard = 0;
                        }
                        c = cursor.current32();
                        category = rules.category(c);
                    }
                    if found > 0 {
                        if position < cache[0] {
                            cache.insert(0, position);
                        }
                        if end > peek(&cache) {
                            cache.push(end);
                        }
                        cache_status = end_status;
                        let _ = status;
                        continue;
                    }
                    cache.clear();
                }
                out.push((end, rules.status(end_status)));
                position = end;
                status = end_status;
            }
            (out, engines.dependent, engines.loaded_cj)
        }

        /// `segment(text)` of a word segmenter: each boundary with whether the segment it ends is
        /// word-like (V8 counts the rule statuses of numbers, letters, kana and ideographs, 100 to 499).
        pub fn segment(text: &[u16], posix: bool) -> Vec<(usize, u16)> {
            let rules = Rules::new(super::word_payload(usize::from(posix)));
            let (found, dependent, _) = breaks(&rules, &Dictionaries, text, false);
            if dependent && breaks(&rules, &Dictionaries, text, true).0 != found {
                panic!(
                    "Intl.Segmenter with granularity 'word' does not segment this text: Node.js's ICU segments a run of Chinese or Japanese text that starts with \u{30FC}, \u{FF70}, \u{FF9E} or \u{FF9F} differently depending on whether the process has segmented Chinese or Japanese text before"
                );
            }
            let mut out = Vec::with_capacity(found.len() + 1);
            out.push((0, 2));
            out.extend(
                found
                    .into_iter()
                    .map(|(at, status)| (at, u16::from((100..500).contains(&status)))),
            );
            out
        }

    }
    // @end-helper
}
