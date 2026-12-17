/// `Intl.Collator`, `localeCompare` with locales or options, and `Intl.Segmenter` with grapheme
/// and sentence granularity (docs/language/strings.md), on ICU4X 2.4.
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

    /// One value per entry of a list, each made on first use.
    type Slots<T> = Box<[OnceLock<T>]>;

    /// The payload at `index`, decoded from base64 once.
    fn payload(index: usize) -> &'static [u8] {
        static DECODED: OnceLock<Slots<Box<[u8]>>> = OnceLock::new();
        let slots = DECODED.get_or_init(|| PAYLOADS.iter().map(|_| OnceLock::new()).collect());
        slots[index].get_or_init(|| {
            let mut bytes = Vec::with_capacity(PAYLOADS[index].len() / 4 * 3);
            let mut bits = 0_u32;
            let mut count = 0;
            for byte in PAYLOADS[index].bytes() {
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
        })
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

    enum Rules {
        Grapheme(::icu_segmenter::GraphemeClusterSegmenter),
        Sentence(::icu_segmenter::SentenceSegmenter),
    }

    /// An `Intl.Segmenter` (grapheme or sentence granularity).
    #[derive(Clone)]
    pub struct Segmenter(Arc<Rules>);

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

        /// `segment(text)`: each segment as its index (two code units, high first) followed
        /// by its text.
        pub fn segment(&self, text: &[u16]) -> Vec<Vec<u16>> {
            let breaks: Vec<usize> = match &*self.0 {
                Rules::Grapheme(rules) => rules.as_borrowed().segment_utf16(text).collect(),
                Rules::Sentence(rules) => rules.as_borrowed().segment_utf16(text).collect(),
            };
            breaks
                .windows(2)
                .map(|pair| {
                    let mut item = Vec::with_capacity(2 + pair[1] - pair[0]);
                    item.push((pair[0] >> 16) as u16);
                    item.push(pair[0] as u16);
                    item.extend_from_slice(&text[pair[0]..pair[1]]);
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
        item[2..].to_vec()
    }

    /// The code unit index `containing(index)` looks for (ToIntegerOrInfinity: NaN is 0).
    pub fn segment_position(index: f64) -> f64 {
        if index.is_nan() {
            0.0
        } else {
            index.trunc() + 0.0
        }
    }
}
