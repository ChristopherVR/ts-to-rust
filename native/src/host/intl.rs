/// `Intl.NumberFormat` and `Number.prototype.toLocaleString` (docs/language/numbers.md#locale-formatting).
/// Embedded in generated code that formats numbers for a locale.
///
/// The front end (src/intl.mjs) resolves each format with the compiler's ICU into a spec: the
/// digits, separators and grouping, the rounding settings, the text around the number for each
/// sign and plural form, and for compact notation each magnitude's divisor. This module formats
/// a number with a spec exactly as src/intl.mjs's `formatModel` does, which the front end checked
/// against ICU's own output. As ICU does, it rounds the shortest decimal that round-trips the
/// double (`String(n)`'s digits), and for rounding increments other than 1 and 5 ICU's own
/// approximation of the double.
pub mod __tsr_host_intl {
    #![allow(dead_code)]

    use ::std::string::String;
    use ::std::sync::Arc;
    use ::std::vec::Vec;

    /// An `Intl.NumberFormat` held as a value: its typed spec.
    #[derive(Clone)]
    pub struct NumberFormat(Arc<[u16]>);

    impl PartialEq for NumberFormat {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::fmt::Debug for NumberFormat {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("NumberFormat")
        }
    }

    impl NumberFormat {
        pub fn new(spec: &[u16]) -> Self {
            NumberFormat(Arc::from(spec))
        }
    }

    pub fn number_format_with(value: f64, format: NumberFormat) -> Vec<u16> {
        number_format(value, &format.0)
    }

    pub fn number_format_parts_with(value: f64, format: NumberFormat) -> Vec<Vec<u16>> {
        number_format_parts(value, &format.0)
    }

    pub fn number_range_with(start: f64, end: f64, format: NumberFormat) -> Vec<u16> {
        number_range(start, end, &format.0)
    }

    pub fn number_range_parts_with(start: f64, end: f64, format: NumberFormat) -> Vec<Vec<u16>> {
        number_range_parts(start, end, &format.0)
    }

    /// An `Intl.ListFormat` held as a value: its spec.
    #[derive(Clone)]
    pub struct ListFormat(Arc<[u16]>);

    impl PartialEq for ListFormat {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::fmt::Debug for ListFormat {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("ListFormat")
        }
    }

    impl ListFormat {
        pub fn new(spec: &[u16]) -> Self {
            ListFormat(Arc::from(spec))
        }
    }

    pub fn list_format_with(items: Vec<Vec<u16>>, format: ListFormat) -> Vec<u16> {
        list_format(items, &format.0)
    }

    pub fn list_format_parts_with(items: Vec<Vec<u16>>, format: ListFormat) -> Vec<Vec<u16>> {
        list_format_parts(items, &format.0)
    }

    /// ECMA-402's SetNumberFormatDigitOptions of options known only when the program runs, for
    /// a spec compiled without them: its rounding type, minimum integer digits, fraction digits
    /// and significant digits, or the RangeError message. `settings` are the rounding priority,
    /// the notation when compact and the default fraction digits.
    fn digit_settings(
        integer: Option<f64>,
        fraction: (Option<f64>, Option<f64>),
        significant: (Option<f64>, Option<f64>),
        settings: &[u16],
    ) -> Result<(char, [u32; 5]), &'static str> {
        /// `GetNumberOption`: in range, then rounded down.
        fn number(value: Option<f64>, range: (f64, f64)) -> Result<Option<u32>, ()> {
            match value {
                None => Ok(None),
                Some(value) if value >= range.0 && value <= range.1 => Ok(Some(value as u32)),
                Some(_) => Err(()),
            }
        }
        let settings = String::from_utf16_lossy(settings);
        let mut settings = settings.split(' ');
        let priority = settings.next().unwrap_or_default();
        let compact = settings.next() == Some("compact");
        let mut default = || settings.next().and_then(|v| v.parse().ok()).unwrap_or(0_u32);
        let (minimum_default, maximum_default) = (default(), default());
        let integer = number(integer, (1.0, 21.0))
            .map_err(|()| "minimumIntegerDigits value is out of range.")?
            .unwrap_or(1);
        let has_significant = significant.0.is_some() || significant.1.is_some();
        let has_fraction = fraction.0.is_some() || fraction.1.is_some();
        let (mut needs_significant, mut needs_fraction) = (true, true);
        if priority == "auto" {
            needs_significant = has_significant;
            needs_fraction = !(needs_significant || !has_fraction && compact);
        }
        let mut digits = [integer, 0, 0, 1, 21];
        if needs_significant && has_significant {
            digits[3] = number(significant.0, (1.0, 21.0))
                .map_err(|()| "minimumSignificantDigits value is out of range.")?
                .unwrap_or(1);
            digits[4] = number(significant.1, (f64::from(digits[3]), 21.0))
                .map_err(|()| "maximumSignificantDigits value is out of range.")?
                .unwrap_or(21);
        }
        if needs_fraction {
            let minimum = number(fraction.0, (0.0, 100.0))
                .map_err(|()| "minimumFractionDigits value is out of range.")?;
            let maximum = number(fraction.1, (0.0, 100.0))
                .map_err(|()| "maximumFractionDigits value is out of range.")?;
            let (minimum, maximum) = match (minimum, maximum) {
                (None, None) => (minimum_default, maximum_default),
                (None, Some(maximum)) => (minimum_default.min(maximum), maximum),
                (Some(minimum), None) => (minimum, maximum_default.max(minimum)),
                (Some(minimum), Some(maximum)) if minimum <= maximum => (minimum, maximum),
                _ => return Err("maximumFractionDigits value is out of range."),
            };
            digits[1] = minimum;
            digits[2] = maximum;
        }
        let kind = if !needs_significant && !needs_fraction {
            digits = [integer, 0, 0, 1, 2];
            'm'
        } else if priority == "morePrecision" {
            'm'
        } else if priority == "lessPrecision" {
            'l'
        } else if has_significant {
            's'
        } else {
            'f'
        };
        Ok((kind, digits))
    }

    /// The RangeError message of digit options that are out of range.
    pub fn digits_problem(
        integer: Option<f64>,
        minimum_fraction: Option<f64>,
        maximum_fraction: Option<f64>,
        minimum_significant: Option<f64>,
        maximum_significant: Option<f64>,
        settings: &[u16],
    ) -> Option<Vec<u16>> {
        digit_settings(
            integer,
            (minimum_fraction, maximum_fraction),
            (minimum_significant, maximum_significant),
            settings,
        )
        .err()
        .map(|message| message.encode_utf16().collect())
    }

    /// A number format's spec with the digit options applied to its rounding settings.
    pub fn with_digits(
        spec: &[u16],
        integer: Option<f64>,
        minimum_fraction: Option<f64>,
        maximum_fraction: Option<f64>,
        minimum_significant: Option<f64>,
        maximum_significant: Option<f64>,
        settings: &[u16],
    ) -> Vec<u16> {
        let Ok((kind, digits)) = digit_settings(
            integer,
            (minimum_fraction, maximum_fraction),
            (minimum_significant, maximum_significant),
            settings,
        ) else {
            return spec.to_vec();
        };
        // The rounding settings are the sixth field: type, the five digit counts, then the
        // increment, mode and trailing zeros.
        let fields: Vec<&[u16]> = spec.split(|unit| *unit == 1).collect();
        let mut out = Vec::with_capacity(spec.len());
        for (index, field) in fields.iter().enumerate() {
            if index > 0 {
                out.push(1);
            }
            if index != 5 {
                out.extend_from_slice(field);
                continue;
            }
            let mut rounding = ::std::vec![::std::format!("{kind}")];
            rounding.extend(digits.iter().map(u32::to_string));
            out.extend(rounding.join("\u{2}").encode_utf16());
            for rest in field.split(|unit| *unit == 2).skip(6) {
                out.push(2);
                out.extend_from_slice(rest);
            }
        }
        out
    }

    /// A currency code is three ASCII letters; another throws this RangeError.
    pub fn currency_problem(code: &[u16]) -> Option<Vec<u16>> {
        let well_formed = code.len() == 3
            && code
                .iter()
                .all(|unit| u8::try_from(*unit).is_ok_and(|b| b.is_ascii_alphabetic()));
        (!well_formed).then(|| {
            // (V8 reads the code's UTF-8 bytes as Latin-1 into the message.)
            let mut message: Vec<u16> = "Invalid currency code : ".encode_utf16().collect();
            for point in ::core::char::decode_utf16(code.iter().copied()) {
                match point {
                    Ok(point) => message.extend(point.encode_utf8(&mut [0; 4]).bytes().map(u16::from)),
                    // (A lone surrogate is written as if it were a character.)
                    Err(error) => {
                        let unit = error.unpaired_surrogate();
                        message.extend([
                            0xe0 | unit >> 12,
                            0x80 | unit >> 6 & 0x3f,
                            0x80 | unit & 0x3f,
                        ]);
                    }
                }
            }
            message
        })
    }

    /// The number of a code among `codes` (three letters each, those with formats of their
    /// own), or their count for another code.
    pub fn currency_index(code: &[u16], codes: &[u16]) -> f64 {
        let upper: Vec<u16> = code.iter().map(|unit| upper_letter(*unit)).collect();
        codes
            .chunks(3)
            .position(|known| known == upper)
            .unwrap_or(codes.len() / 3) as f64
    }

    fn upper_letter(unit: u16) -> u16 {
        u8::try_from(unit).map_or(unit, |byte| u16::from(byte.to_ascii_uppercase()))
    }

    /// A currency format's spec, with `XQQ` (the format of an unknown code) replaced by `code`.
    pub fn currency_spec(spec: &[u16], code: &[u16]) -> Vec<u16> {
        let placeholder: [u16; 3] = [88, 81, 81];
        let mut out = Vec::with_capacity(spec.len());
        let mut at = 0;
        while at < spec.len() {
            if spec[at..].starts_with(&placeholder) {
                out.extend(code.iter().map(|unit| upper_letter(*unit)));
                at += placeholder.len();
            } else {
                out.push(spec[at]);
                at += 1;
            }
        }
        out
    }

    /// The spec of a currency in a locale's table: the layouts (separated by U+0012), then after
    /// U+0013 `code U+0014 layout U+0014 symbol` entries separated by U+0015. A code with no
    /// entry is its own symbol in the first layout.
    pub fn currency_table_spec(table: &[u16], code: &[u16]) -> Vec<u16> {
        let code: Vec<u16> = code.iter().map(|unit| upper_letter(*unit)).collect();
        let mut sections = table.split(|unit| *unit == 0x13);
        let layouts = sections.next().unwrap_or_default();
        let entry = sections
            .next()
            .unwrap_or_default()
            .split(|unit| *unit == 0x15)
            .find_map(|entry| {
                let mut fields = entry.split(|unit| *unit == 0x14);
                (fields.next()? == code.as_slice()).then(|| {
                    let layout = fields.next().unwrap_or_default().iter().fold(0, |n, unit| {
                        n * 10 + usize::from(unit.saturating_sub(u16::from(b'0')))
                    });
                    (layout, fields.next().unwrap_or_default())
                })
            });
        let (layout, symbol) = entry.unwrap_or((0, &code));
        let template = layouts.split(|unit| *unit == 0x12).nth(layout);
        template
            .unwrap_or_default()
            .split(|unit| *unit == 0x11)
            .collect::<Vec<_>>()
            .join(symbol)
    }

    /// A copy of a program's strings, made where they are passed.
    pub fn copied_texts(texts: Vec<Vec<u16>>) -> Vec<Vec<u16>> {
        texts
    }

    /// The list of a `supportedValuesOf` key in `table` (`key=a,b|...`).
    fn listed_values(key: &[u16], table: &[u16]) -> Option<Vec<Vec<u16>>> {
        table.split(|unit| *unit == u16::from(b'|')).find_map(|entry| {
            let values = entry.strip_prefix(key)?.strip_prefix(&[u16::from(b'=')])?;
            Some(
                values
                    .split(|unit| *unit == u16::from(b','))
                    .map(<[u16]>::to_vec)
                    .collect(),
            )
        })
    }

    /// The RangeError message of a `supportedValuesOf` key that has no list.
    pub fn key_problem(key: &[u16], table: &[u16]) -> Option<Vec<u16>> {
        listed_values(key, table).is_none().then(|| {
            let mut message: Vec<u16> = "Invalid key : ".encode_utf16().collect();
            message.extend_from_slice(key);
            message
        })
    }

    /// `Intl.supportedValuesOf(key)` of a key that has a list.
    pub fn supported_values(key: &[u16], table: &[u16]) -> Vec<Vec<u16>> {
        listed_values(key, table).unwrap_or_default()
    }

    /// `Intl.ListFormat.prototype.format` with a spec from src/intl.mjs's `listFormatSpec`.
    pub fn list_format(items: Vec<Vec<u16>>, spec: &[u16]) -> Vec<u16> {
        list_parts(&items, spec)
            .into_iter()
            .flat_map(|(_, value)| value)
            .collect()
    }

    /// `formatToParts`: each part's type and value separated by U+0001.
    pub fn list_format_parts(items: Vec<Vec<u16>>, spec: &[u16]) -> Vec<Vec<u16>> {
        list_parts(&items, spec)
            .into_iter()
            .map(|(kind, value)| {
                let mut out: Vec<u16> = kind.encode_utf16().collect();
                out.push(1);
                out.extend(value);
                out
            })
            .collect()
    }

    /// Whether a list pattern's alternative text applies before `next` (ICU's listformatter.cpp):
    /// Spanish `e` before `(i.*|hi|hi[^ae].*)`, `u` before `((o|ho|8).*|11)` (ignoring case),
    /// Hebrew `ו-` before a word whose first character is not in Hebrew script.
    fn list_rule(rule: &str, next: &[u16]) -> bool {
        let lower = |index: usize| {
            next.get(index)
                .and_then(|unit| u8::try_from(*unit).ok())
                .map(|byte| byte.to_ascii_lowercase())
        };
        match rule {
            "e" => {
                lower(0) == Some(b'i')
                    || lower(0) == Some(b'h')
                        && lower(1) == Some(b'i')
                        && (next.len() == 2 || !matches!(lower(2), Some(b'a' | b'e')))
            }
            "u" => {
                matches!(lower(0), Some(b'o' | b'8'))
                    || lower(0) == Some(b'h') && lower(1) == Some(b'o')
                    || next == [u16::from(b'1'), u16::from(b'1')]
            }
            "he" => next.first().is_some_and(|unit| {
                !(0x0591..=0x05f4).contains(unit) && !(0xfb1d..=0xfb4f).contains(unit)
            }),
            _ => false,
        }
    }

    fn list_parts(items: &[Vec<u16>], spec: &[u16]) -> Vec<(&'static str, Vec<u16>)> {
        let text = String::from_utf16_lossy(spec);
        let fields: Vec<&str> = text.split('\u{1}').collect();
        let field = |index: usize| fields.get(index).copied().unwrap_or_default();
        let middle = |index: usize, next: &[u16]| -> Vec<u16> {
            let mut items = field(index).split('\u{2}');
            let text = items.next().unwrap_or_default();
            let alternative = items.next().unwrap_or_default();
            let rule = items.next().unwrap_or_default();
            if list_rule(rule, next) { alternative } else { text }
                .encode_utf16()
                .collect()
        };
        let mut parts: Vec<(&'static str, Vec<u16>)> = Vec::new();
        // Empty literals and elements are left out, and adjacent literals joined (as V8 does).
        let literal = |parts: &mut Vec<(&'static str, Vec<u16>)>, value: Vec<u16>| {
            if value.is_empty() {
                return;
            }
            match parts.last_mut() {
                Some(("literal", last)) => last.extend(value),
                _ => parts.push(("literal", value)),
            }
        };
        let element = |parts: &mut Vec<(&'static str, Vec<u16>)>, value: &[u16]| {
            if !value.is_empty() {
                parts.push(("element", value.to_vec()));
            }
        };
        if let [first, second] = items {
            literal(&mut parts, field(1).encode_utf16().collect());
            element(&mut parts, first);
            literal(&mut parts, middle(2, second));
            element(&mut parts, second);
            literal(&mut parts, field(3).encode_utf16().collect());
            return parts;
        }
        for (index, item) in items.iter().enumerate() {
            if index > 0 {
                let pattern = if index == 1 {
                    4
                } else if index == items.len() - 1 {
                    6
                } else {
                    5
                };
                literal(&mut parts, middle(pattern, item));
            }
            element(&mut parts, item);
        }
        if items.len() > 2 {
            literal(&mut parts, field(7).encode_utf16().collect());
        }
        parts
    }

    /// An `Intl.PluralRules` held as a value: its spec.
    #[derive(Clone)]
    pub struct PluralRules(Arc<[u16]>);

    impl PartialEq for PluralRules {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::fmt::Debug for PluralRules {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("PluralRules")
        }
    }

    impl PluralRules {
        pub fn new(spec: &[u16]) -> Self {
            PluralRules(Arc::from(spec))
        }
    }

    pub fn plural_select_with(value: f64, rules: PluralRules) -> Vec<u16> {
        plural_select(value, &rules.0)
    }

    /// An `Intl.DisplayNames` held as a value: its table (see `display_of`).
    #[derive(Clone)]
    pub struct DisplayNames(Arc<[u16]>);

    impl PartialEq for DisplayNames {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::fmt::Debug for DisplayNames {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("DisplayNames")
        }
    }

    impl DisplayNames {
        pub fn new(spec: &[u16]) -> Self {
            DisplayNames(Arc::from(spec))
        }
    }

    pub fn display_valid_with(code: &[u16], names: DisplayNames) -> bool {
        display_valid(code, &names.0)
    }

    pub fn display_of_with(code: &[u16], names: DisplayNames) -> Option<Vec<u16>> {
        display_of(code, &names.0)
    }

    /// Whether `code` is well formed for the table's type (src/intl.mjs's
    /// `displayNamesValueSpec`): of another, `of` throws a RangeError.
    pub fn display_valid(code: &[u16], spec: &[u16]) -> bool {
        let text = String::from_utf16_lossy(spec);
        let kind = text.split('\u{1}').nth(1).unwrap_or_default();
        let letters = |length: usize| {
            code.len() == length
                && code
                    .iter()
                    .all(|unit| u8::try_from(*unit).is_ok_and(|b| b.is_ascii_alphabetic()))
        };
        match kind {
            "region" => {
                letters(2)
                    || code.len() == 3
                        && code
                            .iter()
                            .all(|unit| u8::try_from(*unit).is_ok_and(|b| b.is_ascii_digit()))
            }
            // (V8 takes an empty script code, which has no name.)
            "script" => code.is_empty() || letters(4),
            "currency" => letters(3),
            "calendar" => code.split(|unit| *unit == u16::from(b'-')).all(|part| {
                (3..=8).contains(&part.len())
                    && part
                        .iter()
                        .all(|unit| u8::try_from(*unit).is_ok_and(|b| b.is_ascii_alphanumeric()))
            }),
            _ => {
                const FIELDS: [&str; 12] = [
                    "era",
                    "year",
                    "quarter",
                    "month",
                    "weekOfYear",
                    "weekday",
                    "day",
                    "dayPeriod",
                    "hour",
                    "minute",
                    "second",
                    "timeZoneName",
                ];
                FIELDS.contains(&String::from_utf16_lossy(code).as_str())
            }
        }
    }

    /// `Intl.DisplayNames.prototype.of` of a well-formed code with a table: `D1`, the type, the
    /// fallback, then each code and its name (separated by U+0002). Currencies are looked up in
    /// any case, other codes as given; a code without a name is itself or undefined.
    pub fn display_of(code: &[u16], spec: &[u16]) -> Option<Vec<u16>> {
        let text = String::from_utf16_lossy(spec);
        let mut fields = text.split('\u{1}');
        let kind = fields.nth(1).unwrap_or_default();
        let fallback = fields.next().unwrap_or_default();
        let mut key = String::from_utf16_lossy(code);
        if kind == "currency" {
            key.make_ascii_uppercase();
        }
        for entry in fields {
            if let Some((known, name)) = entry.split_once('\u{2}')
                && known == key
            {
                // (A code with no name of its own: see `displayNamesValueSpec`.)
                if name == "\u{3}" {
                    if code.iter().copied().eq(known.encode_utf16()) {
                        break;
                    }
                    return Some(known.encode_utf16().collect());
                }
                return Some(name.encode_utf16().collect());
            }
        }
        (fallback == "code").then(|| code.to_vec())
    }

    /// An `Intl.DateTimeFormat` held as a value: the parts of a valid time, as `formatToParts`
    /// gives them (each part's type and text separated by U+0001).
    #[derive(Clone)]
    pub struct DateTimeFormat(Format, Option<RangeParts>);

    impl PartialEq for DateTimeFormat {
        fn eq(&self, other: &Self) -> bool {
            ::std::sync::Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::fmt::Debug for DateTimeFormat {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("DateTimeFormat")
        }
    }

    /// The parts of the range of two valid times.
    type Format = ::std::sync::Arc<dyn Fn(f64) -> Vec<Vec<u16>> + Send + Sync>;
    type RangeParts = ::std::sync::Arc<dyn Fn(f64, f64) -> Vec<Vec<u16>> + Send + Sync>;

    impl DateTimeFormat {
        pub fn new(parts: impl Fn(f64) -> Vec<Vec<u16>> + Send + Sync + 'static) -> Self {
            DateTimeFormat(::std::sync::Arc::new(parts), None)
        }

        /// A formatter that also formats ranges (each part's type, value and source).
        pub fn ranged(
            parts: impl Fn(f64) -> Vec<Vec<u16>> + Send + Sync + 'static,
            ranges: impl Fn(f64, f64) -> Vec<Vec<u16>> + Send + Sync + 'static,
        ) -> Self {
            DateTimeFormat(
                ::std::sync::Arc::new(parts),
                Some(::std::sync::Arc::new(ranges)),
            )
        }
    }

    /// `formatRangeToParts` of two valid times.
    pub fn date_range_parts_with(start: f64, end: f64, format: DateTimeFormat) -> Vec<Vec<u16>> {
        match format.1 {
            Some(ranges) => ranges(start, end),
            None => ::std::panic!("this Intl.DateTimeFormat was compiled without ranges"),
        }
    }

    /// `formatRange` of two valid times: the parts' text, unnormalized as in V8.
    pub fn date_range_with(start: f64, end: f64, format: DateTimeFormat) -> Vec<u16> {
        let parts = date_range_parts_with(start, end, format);
        // (A range shown as one time is `format`'s text: see `join_range_parts`.)
        let single = parts
            .iter()
            .all(|part| part_field(2, part).into_iter().eq("shared".encode_utf16()));
        parts
            .iter()
            .flat_map(|part| part_field(1, part))
            .map(|unit| {
                if single && unit == 0x202f {
                    u16::from(b' ')
                } else {
                    unit
                }
            })
            .collect()
    }

    /// `format` of a valid time: the parts' text, with ICU's narrow no-break spaces as spaces
    /// (as V8's `format` gives them, unlike `formatToParts`).
    pub fn date_format_with(time: f64, format: DateTimeFormat) -> Vec<u16> {
        (format.0)(time)
            .iter()
            .flat_map(|part| part_field(1, part))
            .map(|unit| if unit == 0x202f { 0x20 } else { unit })
            .collect()
    }

    /// The host's default locale is not one the program was compiled for (as
    /// native/src/host/locale.rs's `unsupported`, for a formatter value).
    pub fn unsupported_date_format(tag: &[u16]) -> DateTimeFormat {
        ::std::panic!(
            "Locale formatting without a locale was compiled for the en-US default locale, but the host's default locale is {:?}; pass a locale",
            String::from_utf16_lossy(tag)
        )
    }

    pub fn date_parts_with(time: f64, format: DateTimeFormat) -> Vec<Vec<u16>> {
        (format.0)(time)
    }

    /// The parts of a date, or none on the days ICU cannot format (where V8 throws): a single
    /// part with no type (see `__tsr_date::format_locale_parts`).
    pub fn some_parts(parts: Vec<Vec<u16>>) -> Option<Vec<Vec<u16>>> {
        (parts.first().is_some_and(|part| part.first() != Some(&1))).then_some(parts)
    }

    /// A decimal `digits * 10^exponent`, its digits (0 to 9) without leading zeros (none for zero).
    #[derive(Clone)]
    struct Decimal {
        digits: Vec<u8>,
        exponent: i32,
    }

    impl Decimal {
        fn zero() -> Self {
            Decimal {
                digits: Vec::new(),
                exponent: 0,
            }
        }

        fn from_digits(mut digits: Vec<u8>, exponent: i32) -> Self {
            let leading = digits.iter().take_while(|d| **d == 0).count();
            digits.drain(..leading);
            Decimal { digits, exponent }
        }

        fn is_zero(&self) -> bool {
            self.digits.is_empty()
        }

        /// The power of ten of the leading digit (0 for zero).
        fn magnitude(&self) -> i32 {
            if self.is_zero() {
                0
            } else {
                self.digits.len() as i32 - 1 + self.exponent
            }
        }

        fn is_integer(&self) -> bool {
            if self.exponent >= 0 {
                return true;
            }
            let fraction = (-self.exponent) as usize;
            fraction <= self.digits.len()
                && self.digits[self.digits.len() - fraction..]
                    .iter()
                    .all(|d| *d == 0)
                || self.is_zero()
        }
    }

    /// The shortest decimal that round-trips the magnitude of `x`.
    fn shortest(x: f64) -> Decimal {
        if x == 0.0 {
            return Decimal::zero();
        }
        let text = ::std::format!("{:e}", x.abs());
        let (mantissa, exponent) = text.split_once('e').unwrap_or((&text, "0"));
        let digits: Vec<u8> = mantissa
            .bytes()
            .filter(u8::is_ascii_digit)
            .map(|b| b - b'0')
            .collect();
        let exponent: i32 = exponent.parse().unwrap_or(0);
        let count = digits.len() as i32;
        Decimal::from_digits(digits, exponent - (count - 1))
    }

    const POWERS: [f64; 22] = [
        1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16,
        1e17, 1e18, 1e19, 1e20, 1e21,
    ];

    /// ICU's `DecimalQuantity::_setToDoubleFast`: the approximate digits ICU keeps for a double.
    fn approximate(x: f64) -> Decimal {
        let mut n = x.abs();
        let exponent = ((n.to_bits() >> 52) & 0x7ff) as i32 - 0x3ff;
        if exponent <= 52 && n.fract() == 0.0 {
            return decimal_of(n as u64, 0);
        }
        if exponent == -1023 || exponent == 1024 {
            return shortest(x);
        }
        let fraction = (f64::from(52 - exponent) / ::std::f64::consts::LOG2_10) as i32;
        let mut i = fraction;
        if fraction >= 0 {
            while i >= 22 {
                n *= 1e22;
                i -= 22;
            }
            n *= POWERS[i as usize];
        } else {
            while i <= -22 {
                n /= 1e22;
                i += 22;
            }
            n /= POWERS[(-i) as usize];
        }
        let result = (n + 0.5).floor() as i64;
        if result == 0 {
            Decimal::zero()
        } else {
            decimal_of(result.unsigned_abs(), -fraction)
        }
    }

    fn decimal_of(value: u64, exponent: i32) -> Decimal {
        let digits = value.to_string().bytes().map(|b| b - b'0').collect();
        Decimal::from_digits(digits, exponent)
    }

    /// The rounding modes, in the order of the spec's codes.
    const CEIL: u8 = 0;
    const FLOOR: u8 = 1;
    const EXPAND: u8 = 2;
    const TRUNC: u8 = 3;
    const HALF_CEIL: u8 = 4;
    const HALF_FLOOR: u8 = 5;
    const HALF_EXPAND: u8 = 6;
    const HALF_TRUNC: u8 = 7;
    const HALF_EVEN: u8 = 8;

    /// Round `value` to a multiple of `increment * 10^m`.
    fn round_at(value: &Decimal, m: i32, increment: u32, mode: u8, negative: bool) -> Decimal {
        // The units of 10^m kept, and the discarded fraction of one unit (its digits).
        let (units, rest): (Vec<u8>, Vec<u8>) = if value.exponent >= m {
            let mut units = value.digits.clone();
            units.resize(units.len() + (value.exponent - m) as usize, 0);
            (units, Vec::new())
        } else {
            let dropped = (m - value.exponent) as usize;
            if dropped >= value.digits.len() {
                // (Only the first discarded digit and whether any is nonzero matter: an exact
                // string can have an exponent of millions.)
                let mut rest = ::std::vec![0; (dropped - value.digits.len()).min(1)];
                rest.extend_from_slice(&value.digits);
                (Vec::new(), rest)
            } else {
                let split = value.digits.len() - dropped;
                (
                    value.digits[..split].to_vec(),
                    value.digits[split..].to_vec(),
                )
            }
        };
        // Divide the units by the increment.
        let mut quotient = Vec::with_capacity(units.len());
        let mut remainder: u64 = 0;
        for digit in &units {
            let current = remainder * 10 + u64::from(*digit);
            quotient.push((current / u64::from(increment)) as u8);
            remainder = current % u64::from(increment);
        }
        let fraction = rest.iter().any(|d| *d != 0);
        let mut up = false;
        if remainder != 0 || fraction {
            // Compare (remainder + 0.rest) / increment with one half.
            let twice = 2 * remainder;
            let increment = u64::from(increment);
            let half = if !fraction {
                twice.cmp(&increment)
            } else if twice >= increment {
                ::std::cmp::Ordering::Greater
            } else if twice + 2 <= increment {
                ::std::cmp::Ordering::Less
            } else {
                let exact = rest.first() == Some(&5) && rest[1..].iter().all(|d| *d == 0);
                if exact {
                    ::std::cmp::Ordering::Equal
                } else if rest.first().is_some_and(|d| *d >= 5) {
                    ::std::cmp::Ordering::Greater
                } else {
                    ::std::cmp::Ordering::Less
                }
            };
            let odd = quotient.last().is_some_and(|d| d % 2 == 1);
            use ::std::cmp::Ordering::{Equal, Greater};
            up = match mode {
                CEIL => !negative,
                FLOOR => negative,
                EXPAND => true,
                TRUNC => false,
                HALF_CEIL => half == Greater || half == Equal && !negative,
                HALF_FLOOR => half == Greater || half == Equal && negative,
                HALF_EXPAND => half != ::std::cmp::Ordering::Less,
                HALF_TRUNC => half == Greater,
                HALF_EVEN => half == Greater || half == Equal && odd,
                _ => false,
            };
        }
        if up {
            let mut carry = true;
            for digit in quotient.iter_mut().rev() {
                if *digit == 9 {
                    *digit = 0;
                } else {
                    *digit += 1;
                    carry = false;
                    break;
                }
            }
            if carry {
                quotient.insert(0, 1);
            }
        }
        // Multiply back by the increment.
        let mut product = Vec::with_capacity(quotient.len() + 4);
        let mut carry: u64 = 0;
        for digit in quotient.iter().rev() {
            let current = u64::from(*digit) * u64::from(increment) + carry;
            product.push((current % 10) as u8);
            carry = current / 10;
        }
        while carry > 0 {
            product.push((carry % 10) as u8);
            carry /= 10;
        }
        product.reverse();
        Decimal::from_digits(product, m)
    }

    struct Rounding {
        kind: u8,
        min_int: usize,
        min_frac: i32,
        max_frac: i32,
        min_sig: i32,
        max_sig: i32,
        increment: u32,
        mode: u8,
        strip: bool,
    }

    /// ICU's `RoundingImpl::apply`: the rounded value and the fraction digits it shows at least.
    fn apply_rounding(value: &Decimal, r: &Rounding, negative: bool) -> (Decimal, i32) {
        let zero = value.is_zero();
        let (result, min_fraction) = match r.kind {
            b'f' => (
                round_at(value, -r.max_frac, r.increment, r.mode, negative),
                r.min_frac,
            ),
            b's' => {
                let result = if zero {
                    value.clone()
                } else {
                    round_at(
                        value,
                        value.magnitude() - r.max_sig + 1,
                        1,
                        r.mode,
                        negative,
                    )
                };
                let shown = (-(result.magnitude() - r.min_sig + 1)).max(0);
                (result, shown)
            }
            kind => {
                let fraction_mag = -r.max_frac;
                let mut significant_mag = value.magnitude() - r.max_sig + 1;
                let relaxed = kind == b'm';
                let rounding_mag = if relaxed {
                    fraction_mag.min(significant_mag)
                } else {
                    fraction_mag.max(significant_mag)
                };
                let mut result = value.clone();
                if !zero {
                    let upper = value.magnitude();
                    result = round_at(value, rounding_mag, 1, r.mode, negative);
                    if !result.is_zero()
                        && result.magnitude() != upper
                        && fraction_mag == significant_mag
                    {
                        significant_mag += 1;
                    }
                }
                let fraction_display = -r.min_frac;
                let significant_display = result.magnitude() - r.min_sig + 1;
                let display = if relaxed == (significant_mag <= fraction_mag) {
                    significant_display
                } else {
                    fraction_display
                };
                (result, (-display).max(0))
            }
        };
        let min_fraction = if r.strip && result.is_integer() {
            0
        } else {
            min_fraction
        };
        (result, min_fraction)
    }

    /// The integer and fraction digits shown for a rounded value (ASCII digits).
    fn displayed(value: &Decimal, min_fraction: i32, min_int: usize) -> (Vec<u8>, Vec<u8>) {
        let mut digits = value.digits.clone();
        let mut exponent = if value.is_zero() { 0 } else { value.exponent };
        while exponent < 0 && digits.len() > 1 && digits.last() == Some(&0) {
            digits.pop();
            exponent += 1;
        }
        if digits.is_empty() {
            digits.push(0);
        }
        let (mut int, mut frac) = if exponent >= 0 {
            let mut int = digits;
            int.resize(int.len() + exponent as usize, 0);
            (int, Vec::new())
        } else {
            let fraction = (-exponent) as usize;
            let mut padded = ::std::vec![0; (fraction + 1).saturating_sub(digits.len())];
            padded.extend_from_slice(&digits);
            let split = padded.len() - fraction;
            (padded[..split].to_vec(), padded[split..].to_vec())
        };
        let leading = int
            .iter()
            .take_while(|d| **d == 0)
            .count()
            .min(int.len() - 1);
        int.drain(..leading);
        while frac.len() < min_fraction.max(0) as usize {
            frac.push(0);
        }
        while int.len() < min_int {
            int.insert(0, 0);
        }
        let ascii = |list: Vec<u8>| list.into_iter().map(|d| d + b'0').collect();
        (ascii(int), ascii(frac))
    }

    // --- Plural rules -------------------------------------------------------------------------

    struct Operands {
        n: f64,
        i: f64,
        v: f64,
        w: f64,
        f: f64,
        t: f64,
        e: f64,
    }

    fn parse_number(text: &str) -> f64 {
        text.parse().unwrap_or(0.0)
    }

    fn operands(int: &[u8], frac: &[u8], e: i32) -> Operands {
        let mut int = String::from_utf8_lossy(int).into_owned();
        let mut frac = String::from_utf8_lossy(frac).into_owned();
        if e > 0 {
            let mut moved = frac.clone();
            while moved.len() < e as usize {
                moved.push('0');
            }
            int.push_str(&moved[..e as usize]);
            let trimmed = int.trim_start_matches('0');
            int = if trimmed.is_empty() {
                String::from("0")
            } else {
                String::from(trimmed)
            };
            frac = String::from(&moved[e as usize..]);
        } else if e < 0 {
            // A negative scientific exponent moves integer digits into the fraction.
            let shift = e.unsigned_abs() as usize;
            let mut moved = String::new();
            while moved.len() + int.len() < shift + 1 {
                moved.push('0');
            }
            moved.push_str(&int);
            let split = moved.len() - shift;
            frac = ::std::format!("{}{frac}", &moved[split..]);
            let trimmed = moved[..split].trim_start_matches('0');
            int = if trimmed.is_empty() {
                String::from("0")
            } else {
                String::from(trimmed)
            };
        }
        let trimmed = frac.trim_end_matches('0');
        let fraction = |digits: &str| {
            let head = &digits[..digits.len().min(19)];
            if head.is_empty() {
                0.0
            } else {
                parse_number(head)
            }
        };
        let whole = if frac.is_empty() {
            ::std::format!("{int}.0")
        } else {
            ::std::format!("{int}.{frac}")
        };
        Operands {
            n: parse_number(&whole),
            i: parse_number(&int[int.len().saturating_sub(18)..]),
            v: frac.len() as f64,
            w: trimmed.len() as f64,
            f: fraction(&frac),
            t: fraction(trimmed),
            e: f64::from(e),
        }
    }

    /// The category of the first rule (`one: i = 1 and v = 0; ...`) the operands satisfy.
    fn select<'a>(rules: &'a str, operands: &Operands) -> &'a str {
        for rule in rules.split(';') {
            let Some((category, condition)) = rule.split_once(':') else {
                continue;
            };
            let satisfied = condition.split(" or ").any(|and| {
                and.split(" and ").all(|relation| {
                    let relation = relation.trim();
                    let (left, negate, ranges) =
                        if let Some((left, right)) = relation.split_once("!=") {
                            (left, true, right)
                        } else if let Some((left, right)) = relation.split_once('=') {
                            (left, false, right)
                        } else {
                            return false;
                        };
                    let (operand, modulus) = match left.split_once('%') {
                        Some((operand, modulus)) => {
                            (operand.trim(), Some(parse_number(modulus.trim())))
                        }
                        None => (left.trim(), None),
                    };
                    let mut value = match operand {
                        "n" => operands.n,
                        "i" => operands.i,
                        "v" => operands.v,
                        "w" => operands.w,
                        "f" => operands.f,
                        "t" => operands.t,
                        _ => operands.e,
                    };
                    let mut inside = value == value.floor();
                    if let Some(modulus) = modulus {
                        value %= modulus;
                    }
                    inside = inside
                        && ranges.split(',').any(|range| {
                            let (low, high) = range.split_once("..").unwrap_or((range, range));
                            value >= parse_number(low.trim()) && value <= parse_number(high.trim())
                        });
                    inside != negate
                })
            });
            if satisfied {
                return category.trim();
            }
        }
        "other"
    }

    /// `Intl.PluralRules.prototype.select` with a spec: the rules, then the digit settings.
    pub fn plural_select(value: f64, spec: &[u16]) -> Vec<u16> {
        let text = String::from_utf16_lossy(spec);
        let fields: Vec<&str> = text.split('\u{1}').collect();
        let rules = fields.get(1).copied().unwrap_or_default();
        let rounding = parse_rounding(fields.get(2).copied().unwrap_or_default());
        if !value.is_finite() {
            return "other".encode_utf16().collect();
        }
        let negative = value < 0.0;
        let source = if rounding.kind == b'f' && rounding.increment != 1 && rounding.increment != 5
        {
            approximate(value)
        } else {
            shortest(value)
        };
        let (rounded, min_fraction) = apply_rounding(&source, &rounding, negative);
        let (int, frac) = displayed(&rounded, min_fraction, rounding.min_int);
        select(rules, &operands(&int, &frac, 0))
            .encode_utf16()
            .collect()
    }

    // --- Formatting ---------------------------------------------------------------------------

    fn parse_rounding(field: &str) -> Rounding {
        let items: Vec<&str> = field.split('\u{2}').collect();
        let number = |index: usize| {
            items
                .get(index)
                .and_then(|item| item.parse::<i32>().ok())
                .unwrap_or(0)
        };
        Rounding {
            kind: items
                .first()
                .and_then(|item| item.bytes().next())
                .unwrap_or(b'f'),
            min_int: number(1).max(1) as usize,
            min_frac: number(2),
            max_frac: number(3),
            min_sig: number(4),
            max_sig: number(5),
            increment: number(6).max(1) as u32,
            mode: number(7) as u8,
            strip: number(8) == 1,
        }
    }

    struct Magnitude<'a> {
        divisor: i32,
        affixes: Vec<(&'a str, &'a str, &'a str)>,
    }

    /// An `Intl.RelativeTimeFormat` held as a value: the typed spec of each unit (in the order
    /// of `relative_unit`), separated by U+000F.
    #[derive(Clone)]
    pub struct RelativeTimeFormat(Arc<[u16]>);

    impl PartialEq for RelativeTimeFormat {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::fmt::Debug for RelativeTimeFormat {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("RelativeTimeFormat")
        }
    }

    impl RelativeTimeFormat {
        pub fn new(spec: &[u16]) -> Self {
            RelativeTimeFormat(Arc::from(spec))
        }

        fn unit(&self, index: f64) -> &[u16] {
            self.0
                .split(|unit| *unit == 0x0f)
                .nth(index as usize)
                .unwrap_or_default()
        }
    }

    /// The index of a unit argument of `format` (singular or plural), or -1 for one that is not
    /// a unit (which throws a RangeError).
    pub fn relative_unit(unit: &[u16]) -> f64 {
        const UNITS: [&str; 8] = [
            "second", "minute", "hour", "day", "week", "month", "quarter", "year",
        ];
        let text = String::from_utf16_lossy(unit);
        let singular = text.strip_suffix('s').unwrap_or(&text);
        UNITS
            .iter()
            .position(|known| *known == singular)
            .map_or(-1.0, |index| index as f64)
    }

    pub fn relative_format_with(value: f64, unit: f64, format: RelativeTimeFormat) -> Vec<u16> {
        relative_format(value, format.unit(unit))
    }

    pub fn relative_format_parts_with(
        value: f64,
        unit: f64,
        format: RelativeTimeFormat,
    ) -> Vec<Vec<u16>> {
        relative_format_parts(value, format.unit(unit))
    }

    /// The phrase of `numeric: 'auto'` for `value`, if any, and the number spec.
    fn relative_phrase(value: f64, spec: &[u16]) -> (Option<Vec<u16>>, &[u16]) {
        let mut sections: Vec<&[u16]> = spec.split(|unit| *unit == 5).skip(1).collect();
        let number = sections.pop().unwrap_or_default();
        // ICU's test: the hundredfold, rounded half away from zero, within (-2.1, 2.1).
        if value > -2.1 && value < 2.1 {
            let hundred = value * 100.0;
            let rounded = hundred.signum().mul_add(0.5, hundred) as i32;
            if rounded % 100 == 0 {
                let offset = ::std::format!("{}", rounded / 100);
                for pair in sections.chunks(2) {
                    if let [key, text] = pair
                        && String::from_utf16_lossy(key) == offset
                    {
                        return (Some(text.to_vec()), number);
                    }
                }
            }
        }
        (None, number)
    }

    /// `Intl.RelativeTimeFormat.prototype.format` of a finite value for one unit: the unit's
    /// singular name, the phrases of `numeric: 'auto'` (each offset and its text), then a number
    /// spec, separated by U+0005.
    pub fn relative_format(value: f64, spec: &[u16]) -> Vec<u16> {
        match relative_phrase(value, spec) {
            (Some(text), _) => text,
            (None, number) => number_format(value, number),
        }
    }

    /// `formatToParts`: a phrase is one literal; otherwise the number's parts, which carry the
    /// unit (each part's type, value, an empty source and the unit, separated by U+0001).
    pub fn relative_format_parts(value: f64, spec: &[u16]) -> Vec<Vec<u16>> {
        let unit = spec.split(|unit| *unit == 5).next().unwrap_or_default();
        match relative_phrase(value, spec) {
            (Some(text), _) => {
                let mut part: Vec<u16> = "literal\u{1}".encode_utf16().collect();
                part.extend(text);
                ::std::vec![part]
            }
            (None, number) => {
                let text = String::from_utf16_lossy(number);
                number_parts(value, &text)
                    .into_iter()
                    .map(|(kind, value)| {
                        let mut out: Vec<u16> = kind.encode_utf16().collect();
                        out.push(1);
                        out.extend(value);
                        if kind != "literal" {
                            out.extend([1, 1]);
                            out.extend_from_slice(unit);
                        }
                        out
                    })
                    .collect()
            }
        }
    }

    /// Format `value` with a spec from src/intl.mjs's `serialize`.
    pub fn number_format(value: f64, spec: &[u16]) -> Vec<u16> {
        let text = String::from_utf16_lossy(spec);
        number_parts(value, &text)
            .into_iter()
            .flat_map(|(_, value)| value)
            .collect()
    }

    /// `Intl.NumberFormat.prototype.formatToParts` with a typed spec: each part as its type and
    /// value separated by U+0001 (src/transpile.mjs reads them into records).
    pub fn number_format_parts(value: f64, spec: &[u16]) -> Vec<Vec<u16>> {
        let text = String::from_utf16_lossy(spec);
        number_parts(value, &text)
            .into_iter()
            .map(|(kind, value)| {
                let mut out: Vec<u16> = kind.encode_utf16().collect();
                out.push(1);
                out.extend(value);
                out
            })
            .collect()
    }

    /// Field `index` (0 for the type, 1 for the value, 2 for the source) of a part from
    /// `number_format_parts` or a range's parts.
    pub fn part_field(index: u32, part: &[u16]) -> Vec<u16> {
        part.split(|unit| *unit == 1)
            .nth(index as usize)
            .unwrap_or_default()
            .to_vec()
    }

    /// An optional field of a part (`unit`, which only number parts of a relative time have).
    pub fn part_field_optional(index: u32, part: &[u16]) -> Option<Vec<u16>> {
        part.split(|unit| *unit == 1)
            .nth(index as usize)
            .map(<[u16]>::to_vec)
    }

    /// A run of parts in a spec field: in a typed spec (`N2`) types and values separated by
    /// U+0004, otherwise its text alone.
    fn affix(text: &str, typed: bool) -> Vec<(&str, Vec<u16>)> {
        if text.is_empty() {
            return Vec::new();
        }
        if !typed {
            return ::std::vec![("literal", text.encode_utf16().collect())];
        }
        let items: Vec<&str> = text.split('\u{4}').collect();
        items
            .chunks(2)
            .map(|pair| {
                let value = pair.get(1).copied().unwrap_or_default();
                (pair[0], value.encode_utf16().collect())
            })
            .collect()
    }

    /// The parts of `value` formatted with a spec: the affixes' parts around the number's.
    fn number_parts(value: f64, text: &str) -> Vec<(&str, Vec<u16>)> {
        number_entry(value, None, text).1
    }

    /// `format` of a string (or a bigint's decimal text): src/intl.mjs's `exactValue`.
    pub fn number_format_text(value: &[u16], spec: &[u16]) -> Vec<u16> {
        let text = String::from_utf16_lossy(spec);
        exact_parts(value, &text)
            .into_iter()
            .flat_map(|(_, value)| value)
            .collect()
    }

    pub fn number_format_text_parts(value: &[u16], spec: &[u16]) -> Vec<Vec<u16>> {
        let text = String::from_utf16_lossy(spec);
        exact_parts(value, &text)
            .into_iter()
            .map(|(kind, value)| {
                let mut out: Vec<u16> = kind.encode_utf16().collect();
                out.push(1);
                out.extend(value);
                out
            })
            .collect()
    }

    pub fn number_format_text_with(value: &[u16], format: NumberFormat) -> Vec<u16> {
        number_format_text(value, &format.0)
    }

    pub fn number_format_text_parts_with(value: &[u16], format: NumberFormat) -> Vec<Vec<u16>> {
        number_format_text_parts(value, &format.0)
    }

    fn exact_parts<'a>(value: &[u16], text: &'a str) -> Vec<(&'a str, Vec<u16>)> {
        match exact_value(value) {
            Ok(exact) => number_entry(0.0, Some(&exact), text).1,
            Err(special) => number_entry(special, None, text).1,
        }
    }

    /// ECMA-402's StringToIntlMathematicalValue as V8 applies it: the text without JavaScript
    /// white space as a StrNumericLiteral, exact (its sign and decimal), except that other text
    /// is NaN and text whose Number is infinite is that infinity (the `Err` values).
    fn exact_value(value: &[u16]) -> Result<(bool, Decimal), f64> {
        let space = |unit: &u16| {
            matches!(
                *unit,
                0x9..=0xd
                    | 0x20
                    | 0xa0
                    | 0x1680
                    | 0x2000..=0x200a
                    | 0x2028
                    | 0x2029
                    | 0x202f
                    | 0x205f
                    | 0x3000
                    | 0xfeff
            )
        };
        let start = value.iter().position(|unit| !space(unit)).unwrap_or(value.len());
        let end = value.iter().rposition(|unit| !space(unit)).map_or(start, |end| end + 1);
        let Ok(text) = String::from_utf16(&value[start..end]) else {
            return Err(f64::NAN);
        };
        let bytes = text.as_bytes();
        // A non-decimal integer (`0x1F`, `0b101`, `0o17`): exact, however large.
        if bytes.len() > 2 && bytes[0] == b'0' && matches!(bytes[1] | 0x20, b'x' | b'o' | b'b') {
            let radix = match bytes[1] | 0x20 {
                b'x' => 16,
                b'o' => 8,
                _ => 2,
            };
            let mut digits: Vec<u8> = ::std::vec![0];
            for byte in &bytes[2..] {
                let Some(digit) = char::from(*byte).to_digit(radix) else {
                    return Err(f64::NAN);
                };
                // Multiply the decimal digits by the radix and add the digit.
                let mut carry = digit;
                for d in digits.iter_mut().rev() {
                    let current = u32::from(*d) * radix + carry;
                    *d = (current % 10) as u8;
                    carry = current / 10;
                }
                while carry > 0 {
                    digits.insert(0, (carry % 10) as u8);
                    carry /= 10;
                }
            }
            return Ok((false, Decimal::from_digits(digits, 0)));
        }
        let (negative, rest) = match bytes.first() {
            Some(b'-') => (true, &text[1..]),
            Some(b'+') => (false, &text[1..]),
            _ => (false, text.as_str()),
        };
        if rest == "Infinity" {
            return Err(if negative { f64::NEG_INFINITY } else { f64::INFINITY });
        }
        let (mantissa, exponent) = match rest.find(['e', 'E']) {
            Some(at) => (&rest[..at], Some(&rest[at + 1..])),
            None => (rest, None),
        };
        let (int, frac) = mantissa.split_once('.').unwrap_or((mantissa, ""));
        let digit_run = |run: &str| run.bytes().all(|b| b.is_ascii_digit());
        let exponent_ok = exponent.is_none_or(|e| {
            let digits = e.strip_prefix(['+', '-']).unwrap_or(e);
            !digits.is_empty() && digit_run(digits)
        });
        if !digit_run(int) || !digit_run(frac) || int.is_empty() && frac.is_empty() && !text.is_empty() || !exponent_ok {
            return Err(f64::NAN);
        }
        if text.parse::<f64>().is_ok_and(f64::is_infinite) {
            return Err(if negative { f64::NEG_INFINITY } else { f64::INFINITY });
        }
        // An exponent beyond i32 is saturated: the double test above caught the large ones.
        let shift = exponent.map_or(0, |e| e.parse::<i64>().unwrap_or(if e.starts_with('-') { i64::MIN } else { i64::MAX }));
        let exponent = shift
            .saturating_sub(frac.len() as i64)
            .clamp(i64::from(i32::MIN / 2), i64::from(i32::MAX / 2)) as i32;
        let digits = int.bytes().chain(frac.bytes()).map(|b| b - b'0').collect();
        Ok((negative, Decimal::from_digits(digits, exponent)))
    }

    /// The parts of `value` (or of an exact value) and the key of its affix set (as
    /// src/intl.mjs's `rangeEntry`).
    fn number_entry<'a>(
        value: f64,
        exact: Option<&(bool, Decimal)>,
        text: &'a str,
    ) -> (String, Vec<(&'a str, Vec<u16>)>) {
        // A spec with ranges has them after U+0005.
        let text = text.split('\u{5}').next().unwrap_or_default();
        let fields: Vec<&str> = text.split('\u{1}').collect();
        let field = |index: usize| fields.get(index).copied().unwrap_or_default();
        let typed = field(0) == "N2";
        if value.is_nan() {
            return (String::new(), affix(field(7), typed));
        }
        if value.is_infinite() {
            let infinity = field(if value > 0.0 { 8 } else { 9 });
            return (::std::format!("\u{8}{infinity}"), affix(infinity, typed));
        }
        let digits: Vec<&str> = field(1).split('\u{2}').collect();
        let decimal = field(2);
        let group = field(3);
        let grouping: Vec<usize> = field(4)
            .split('\u{2}')
            .map(|item| item.parse().unwrap_or(0))
            .collect();
        let (primary, secondary, min_grouping) = (
            grouping.first().copied().unwrap_or(3).max(1),
            grouping.get(1).copied().unwrap_or(3).max(1),
            grouping.get(2).copied().unwrap_or(0),
        );
        let rounding = parse_rounding(field(5));
        let shift: i32 = field(6).parse().unwrap_or(0);
        let zero_forms: Vec<&str> = field(10).split('\u{2}').collect();
        let rules = field(11);
        let compact = field(12) == "1";
        // Scientific notation: `s` and the exponent interval, the separator's parts and a negative
        // exponent's sign parts.
        let scientific: Option<(i32, &str, &str)> = field(12).strip_prefix('s').map(|rest| {
            let mut items = rest.split('\u{2}');
            let interval = items.next().and_then(|i| i.parse().ok()).unwrap_or(1);
            (
                interval,
                items.next().unwrap_or_default(),
                items.next().unwrap_or_default(),
            )
        });
        let magnitudes: Vec<Magnitude> = fields
            .get(13..)
            .unwrap_or_default()
            .iter()
            .map(|entry| {
                let mut items = entry.split('\u{2}');
                let divisor = items.next().and_then(|item| item.parse().ok()).unwrap_or(0);
                let affixes = items
                    .map(|item| {
                        let mut parts = item.split('\u{3}');
                        let key = parts.next().unwrap_or_default();
                        let prefix = parts.next().unwrap_or_default();
                        let suffix = parts.next().unwrap_or_default();
                        (key, prefix, suffix)
                    })
                    .collect();
                Magnitude { divisor, affixes }
            })
            .collect();
        let divisor_for = |mag: i32| {
            let index = mag.clamp(0, magnitudes.len().saturating_sub(1) as i32) as usize;
            magnitudes.get(index).map_or(0, |m| m.divisor)
        };

        let negative = exact.map_or(value.is_sign_negative(), |(negative, _)| *negative);
        let approximate_input =
            rounding.kind == b'f' && rounding.increment != 1 && rounding.increment != 5;
        let mut source = if let Some((_, decimal)) = exact {
            decimal.clone()
        } else if approximate_input {
            approximate(value)
        } else {
            shortest(value)
        };
        source.exponent += shift;
        let mut divisor = 0;
        let (rounded, min_fraction) = if let Some((interval, ..)) = scientific
            && !source.is_zero()
        {
            // ICU's ScientificHandler: the exponent of the leading digit (a multiple of the
            // interval), again for the next magnitude when rounding carries into it.
            let exponent_of = |mag: i32| mag - mag.rem_euclid(interval.max(1));
            let mag = source.magnitude();
            divisor = exponent_of(mag);
            let scaled = Decimal {
                digits: source.digits.clone(),
                exponent: source.exponent - divisor,
            };
            let mut result = apply_rounding(&scaled, &rounding, negative);
            if !result.0.is_zero() && result.0.magnitude() != mag - divisor {
                let next = exponent_of(mag + 1);
                if next != divisor {
                    let rescaled = Decimal {
                        digits: result.0.digits.clone(),
                        exponent: result.0.exponent - (next - divisor),
                    };
                    result = apply_rounding(&rescaled, &rounding, negative);
                    divisor = next;
                }
            }
            result
        } else if compact && !source.is_zero() {
            let mag = source.magnitude();
            divisor = divisor_for(mag);
            let scaled = Decimal {
                digits: source.digits.clone(),
                exponent: source.exponent - divisor,
            };
            let mut result = apply_rounding(&scaled, &rounding, negative);
            if !result.0.is_zero() && result.0.magnitude() != mag - divisor {
                let next = divisor_for(mag + 1);
                if next != divisor {
                    let rescaled = Decimal {
                        digits: result.0.digits.clone(),
                        exponent: result.0.exponent - (next - divisor),
                    };
                    result = apply_rounding(&rescaled, &rounding, negative);
                    divisor = next;
                }
            }
            result
        } else {
            apply_rounding(&source, &rounding, negative)
        };
        let zero = rounded.is_zero();
        let pattern = if zero || scientific.is_some() {
            0
        } else {
            (rounded.magnitude() + divisor).max(0)
        };
        let (int, frac) = displayed(&rounded, min_fraction, rounding.min_int);

        // The digits, grouped, in the numbering system.
        let mut number: Vec<(&str, Vec<u16>)> = Vec::new();
        let glyph = |out: &mut Vec<u16>, digit: u8| {
            out.extend(
                digits
                    .get(usize::from(digit - b'0'))
                    .copied()
                    .unwrap_or_default()
                    .encode_utf16(),
            );
        };
        let grouped = min_grouping > 0 && int.len() >= primary + min_grouping;
        let mut run: Vec<u16> = Vec::new();
        for (index, digit) in int.iter().enumerate() {
            let left = int.len() - index;
            if grouped
                && index > 0
                && (left == primary || left > primary && (left - primary) % secondary == 0)
            {
                number.push(("integer", ::core::mem::take(&mut run)));
                number.push(("group", group.encode_utf16().collect()));
            }
            glyph(&mut run, *digit);
        }
        number.push(("integer", run));
        if !frac.is_empty() {
            number.push(("decimal", decimal.encode_utf16().collect()));
            let mut digits = Vec::new();
            for digit in &frac {
                glyph(&mut digits, *digit);
            }
            number.push(("fraction", digits));
        }
        if let Some((_, separator, minus)) = scientific {
            number.extend(affix(separator, typed));
            if divisor < 0 {
                number.extend(affix(minus, typed));
            }
            let mut digits = Vec::new();
            for digit in divisor.unsigned_abs().to_string().bytes() {
                glyph(&mut digits, digit);
            }
            number.push(("exponentInteger", digits));
        }

        let (prefix, suffix) = if zero {
            let offset = if negative { 2 } else { 0 };
            (
                zero_forms.get(offset).copied().unwrap_or_default(),
                zero_forms.get(offset + 1).copied().unwrap_or_default(),
            )
        } else {
            let sign = if negative { "-" } else { "+" };
            let mut key = String::from(sign);
            if !rules.is_empty() {
                if compact {
                    key.push_str(select(rules, &operands(&int, &frac, 0)));
                    key.push('/');
                }
                key.push_str(select(rules, &operands(&int, &frac, divisor)));
            }
            let index = (pattern as usize).min(magnitudes.len().saturating_sub(1));
            // A pattern that spells its number out is kept under the form and the number.
            let exact = frac.is_empty().then(|| {
                let mut exact = ::std::format!("{key}=");
                exact.extend(int.iter().map(|&digit| char::from(digit)));
                exact
            });
            match magnitudes.get(index).and_then(|m| {
                let of = |key: &str| m.affixes.iter().find(|(k, _, _)| *k == key);
                exact.as_deref().and_then(of).or_else(|| of(&key))
            }) {
                Some((_, prefix, suffix)) => (*prefix, *suffix),
                None => ::std::panic!(
                    "Intl.NumberFormat has no compiled text for the plural form {key}"
                ),
            }
        };
        let mut out = affix(prefix, typed);
        // (`\u{7}` in place of a suffix: the text before is the whole pattern.)
        if !suffix.ends_with('\u{7}') {
            out.extend(number);
            out.extend(affix(suffix, typed));
        }
        (::std::format!("{prefix}\u{3}{suffix}"), out)
    }

    /// `Intl.NumberFormat.prototype.formatRange` with a spec with ranges.
    pub fn number_range(start: f64, end: f64, spec: &[u16]) -> Vec<u16> {
        number_range_parts(start, end, spec)
            .iter()
            .flat_map(|part| part_field(1, part))
            .collect()
    }

    /// `formatRangeToParts`: each part's type, value and source separated by U+0001. Two numbers
    /// that format alike give the first's approximately form; others the text the spec has for
    /// their two affix sets around them.
    pub fn number_range_parts(start: f64, end: f64, spec: &[u16]) -> Vec<Vec<u16>> {
        let text = String::from_utf16_lossy(spec);
        let ranges = text.split_once('\u{5}').map_or("", |(_, ranges)| ranges);
        let (first_key, first) = number_entry(start, None, &text);
        let (second_key, second) = number_entry(end, None, &text);
        let numeric = |parts: Vec<(&str, Vec<u16>)>| -> Vec<(String, Vec<u16>)> {
            parts
                .into_iter()
                .filter(|(kind, _)| {
                    matches!(
                        *kind,
                        "integer"
                            | "group"
                            | "decimal"
                            | "fraction"
                            | "infinity"
                            | "exponentSeparator"
                            | "exponentMinusSign"
                            | "exponentInteger"
                    )
                })
                .map(|(kind, value)| (String::from(kind), value))
                .collect()
        };
        let first = numeric(first);
        let second = numeric(second);
        let encode = |kind: &str, value: &[u16], source: &str| {
            let mut out: Vec<u16> = kind.encode_utf16().collect();
            out.push(1);
            out.extend_from_slice(value);
            out.push(1);
            out.extend(source.encode_utf16());
            out
        };
        let section = |out: &mut Vec<Vec<u16>>, text: &str| {
            if text.is_empty() {
                return;
            }
            let items: Vec<&str> = text.split('\u{4}').collect();
            for triple in items.chunks(3) {
                let value: Vec<u16> = triple.get(1).copied().unwrap_or_default().encode_utf16().collect();
                out.push(encode(triple[0], &value, triple.get(2).copied().unwrap_or_default()));
            }
        };
        let numbers = |out: &mut Vec<Vec<u16>>, parts: &[(String, Vec<u16>)], source: &str| {
            for (kind, value) in parts {
                out.push(encode(kind, value, source));
            }
        };
        let mut out = Vec::new();
        let same = first_key == second_key
            && first.iter().map(|(_, v)| v).eq(second.iter().map(|(_, v)| v));
        for record in ranges.split('\u{6}') {
            let fields: Vec<&str> = record.split('\u{7}').collect();
            match fields.as_slice() {
                ["E", key, before, after] if same && *key == first_key => {
                    section(&mut out, before);
                    numbers(&mut out, &first, "shared");
                    section(&mut out, after);
                    return out;
                }
                ["T", one, two, before, between, after]
                    if !same && *one == first_key && *two == second_key =>
                {
                    section(&mut out, before);
                    numbers(&mut out, &first, "startRange");
                    section(&mut out, between);
                    numbers(&mut out, &second, "endRange");
                    section(&mut out, after);
                    return out;
                }
                _ => {}
            }
        }
        ::std::panic!("Intl.NumberFormat has no compiled range text for these numbers")
    }
}
