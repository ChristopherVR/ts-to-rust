/// Locale tags chosen when the program runs (docs/language/numbers.md#locales-known-only-at-run-time):
/// V8's validation (`Intl.getCanonicalLocales`), ICU's canonicalization and ECMA-402's lookup of
/// an available locale. The alias tables are `__tsr_host_locale_aliases`, read from Node.js's ICU.
/// Embedded in generated code that takes a locale at run time.
pub mod __tsr_host_locale_tags {
    #![allow(dead_code)]

    use super::__tsr_host_locale_aliases as aliases;
    use ::std::string::String;
    use ::std::sync::OnceLock;
    use ::std::vec::Vec;

    /// A parsed and canonical tag.
    #[derive(Clone, Default)]
    pub struct Tag {
        pub language: String,
        pub script: String,
        pub region: String,
        pub variants: Vec<String>,
        /// Extensions other than `t`, `u` and `x`, sorted by their singleton.
        pub extensions: Vec<(char, String)>,
        /// The `t` extension's subtags after the singleton, empty when there is none.
        pub transformed: String,
        pub attributes: Vec<String>,
        /// The `u` keywords, sorted by key; a `true` value is empty.
        pub keywords: Vec<(String, String)>,
        pub private: String,
        /// A form ICU rewrites in ways this module does not follow (the program stops).
        pub inexact: bool,
    }

    fn alpha(part: &str) -> bool {
        part.bytes().all(|b| b.is_ascii_alphabetic())
    }

    fn digits(part: &str) -> bool {
        part.bytes().all(|b| b.is_ascii_digit())
    }

    fn alnum(part: &str, min: usize, max: usize) -> bool {
        (min..=max).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric())
    }

    fn is_language(part: &str) -> bool {
        matches!(part.len(), 2 | 3 | 5..=8) && alpha(part)
    }

    fn is_script(part: &str) -> bool {
        part.len() == 4 && alpha(part)
    }

    fn is_region(part: &str) -> bool {
        part.len() == 2 && alpha(part) || part.len() == 3 && digits(part)
    }

    fn is_variant(part: &str) -> bool {
        alnum(part, 5, 8) || alnum(part, 4, 4) && part.as_bytes()[0].is_ascii_digit()
    }

    /// The legacy tags (`art-lojban`): ICU reads such a start of a tag as one, so the variant
    /// may appear once more.
    const LEGACY: [(&str, &str); 4] = [
        ("art", "lojban"),
        ("zh", "guoyu"),
        ("zh", "hakka"),
        ("zh", "xiang"),
    ];

    /// `language(-script)?(-region)?(-variant)*` from the start of `parts`: the tag, the number
    /// of parts it takes and whether a variant repeats.
    fn language_id(parts: &[&str]) -> (Tag, usize, bool) {
        let mut tag = Tag {
            language: String::from(parts[0]),
            ..Tag::default()
        };
        let mut at = 1;
        if parts.get(at).is_some_and(|p| is_script(p)) {
            tag.script = String::from(parts[at]);
            at += 1;
        }
        if parts.get(at).is_some_and(|p| is_region(p)) {
            tag.region = String::from(parts[at]);
            at += 1;
        }
        let mut repeated = false;
        let legacy = parts.get(1).is_some_and(|v| LEGACY.contains(&(parts[0], *v)));
        while parts.get(at).is_some_and(|p| is_variant(p)) {
            if !tag.variants.iter().any(|v| v == parts[at]) {
                tag.variants.push(String::from(parts[at]));
            } else {
                repeated |= !(legacy && parts[at] == parts[1]) || parts[2..=at].iter().filter(|v| **v == parts[1]).count() > 1;
            }
            at += 1;
        }
        (tag, at, repeated)
    }

    /// The `u` extension's attributes and keywords; `false` when malformed.
    fn unicode_extension(tag: &mut Tag, parts: &[&str]) -> bool {
        if parts.is_empty() {
            return false;
        }
        let mut at = 0;
        while at < parts.len() && alnum(parts[at], 3, 8) {
            if !tag.attributes.iter().any(|a| a == parts[at]) {
                tag.attributes.push(String::from(parts[at]));
            }
            at += 1;
        }
        let is_key = |p: &str| p.len() == 2 && alnum(p, 2, 2) && p.as_bytes()[1].is_ascii_alphabetic();
        while at < parts.len() {
            let key = parts[at];
            if !is_key(key) {
                return false;
            }
            at += 1;
            let start = at;
            while at < parts.len() && alnum(parts[at], 3, 8) {
                at += 1;
            }
            let value = parts[start..at].join("-");
            if let Some(first) = tag.keywords.iter_mut().find(|(k, v)| k == "va" && k == key && v == "posix") {
                first.1 = value;
            } else if !tag.keywords.iter().any(|(k, _)| k == key) {
                tag.keywords.push((String::from(key), value));
            } else {
                // ICU skips what follows a repeated key up to the next key.
                while at < parts.len() && !is_key(parts[at]) {
                    at += 1;
                }
            }
        }
        tag.attributes.sort();
        tag.keywords.sort_by(|a, b| a.0.cmp(&b.0));
        true
    }

    /// The `t` extension's source language and fields, canonical; `false` when malformed.
    fn transformed_extension(tag: &mut Tag, parts: &[&str]) -> bool {
        let is_key = |p: &str| {
            p.len() == 2 && p.as_bytes()[0].is_ascii_alphabetic() && p.as_bytes()[1].is_ascii_digit()
        };
        let mut at = 0;
        let mut out = Vec::new();
        // ICU drops the whole extension when the source language has the variant `posix`.
        let mut posix = false;
        if parts.first().is_some_and(|p| is_language(p)) {
            let (source, used, repeated) = language_id(parts);
            if repeated {
                return false;
            }
            at = used;
            let source = canonicalize(source);
            posix = source.keyword("va").is_some();
            out.push(source.base().to_ascii_lowercase());
        }
        let mut fields: Vec<(&str, String)> = Vec::new();
        while at < parts.len() {
            if !is_key(parts[at]) {
                return false;
            }
            let key = parts[at];
            at += 1;
            let start = at;
            while at < parts.len() && alnum(parts[at], 3, 8) {
                at += 1;
            }
            if start == at {
                return false;
            }
            fields.push((key, parts[start..at].join("-")));
        }
        fields.sort();
        out.extend(fields.into_iter().map(|(key, value)| ::std::format!("{key}-{value}")));
        if !posix {
            tag.transformed = out.join("-");
        }
        !out.is_empty()
    }

    const INCORRECT: &str = "Incorrect locale information provided";

    /// The tag's canonical form, or the message of the `RangeError` V8 throws for it.
    pub fn parse(tag: &[u16]) -> Result<Tag, String> {
        if tag.is_empty() || tag.contains(&0) {
            return Err(String::from(INCORRECT));
        }
        let original = String::from_utf16_lossy(tag);
        // V8 returns most two-letter codes as they are (`tw`, though `tw-Grek` is `ak-Grek`).
        if original.len() == 2
            && original.bytes().all(|b| b.is_ascii_lowercase())
            && !matches!(original.as_str(), "in" | "iw" | "ji" | "jw" | "mo" | "sh" | "tl" | "no")
        {
            return Ok(Tag {
                language: original,
                ..Tag::default()
            });
        }
        let lower = original.to_ascii_lowercase();
        // V8's message shows the lowercased tag, but a tag with characters outside ASCII as it
        // is, its UTF-8 bytes as Latin-1 characters.
        let invalid = || {
            let shown = if original.is_ascii() {
                &lower
            } else {
                &original
            };
            let bytes: String = shown.bytes().map(char::from).collect();
            ::std::format!("Invalid language tag: {bytes}")
        };
        let parts: Vec<&str> = lower.split('-').collect();
        let singleton = parts
            .iter()
            .position(|p| p.len() == 1 && alnum(p, 1, 1))
            .unwrap_or(parts.len());
        if singleton == 0 || !is_language(parts[0]) {
            return Err(String::from(INCORRECT));
        }
        let (mut tag, used, repeated) = language_id(&parts[..singleton]);
        if used < singleton {
            // A single trailing hyphen reaches ICU.
            if used + 1 == parts.len() && parts[used].is_empty() {
                return Err(invalid());
            }
            return Err(String::from(INCORRECT));
        }
        if repeated {
            return Err(invalid());
        }
        let mut at = singleton;
        let mut seen: Vec<u8> = Vec::new();
        while at < parts.len() {
            let single = parts[at];
            let letter = single.as_bytes().first().copied().unwrap_or_default();
            if single.len() != 1 || !letter.is_ascii_alphanumeric() || seen.contains(&letter) {
                return Err(invalid());
            }
            seen.push(letter);
            at += 1;
            if letter == b'x' {
                let rest = &parts[at..];
                if rest.is_empty() || !rest.iter().all(|p| alnum(p, 1, 8)) {
                    return Err(invalid());
                }
                tag.private = rest.join("-");
                break;
            }
            let end = parts[at..]
                .iter()
                .position(|p| p.len() == 1)
                .map_or(parts.len(), |n| at + n);
            let body = &parts[at..end];
            if body.is_empty() || !body.iter().all(|p| alnum(p, 2, 8)) {
                return Err(invalid());
            }
            let ok = match letter {
                b'u' => unicode_extension(&mut tag, body),
                b't' => transformed_extension(&mut tag, body),
                _ => {
                    tag.extensions.push((char::from(letter), body.join("-")));
                    true
                }
            };
            if !ok {
                return Err(invalid());
            }
            at = end;
        }
        tag.extensions.sort();
        // ICU drops an extension that is only `true` or `yes`.
        let empty = |body: &str| matches!(body, "true" | "yes");
        for (_, body) in &mut tag.extensions {
            if empty(body) {
                body.clear();
            }
        }
        if empty(&tag.private) {
            tag.private.clear();
            tag.extensions.push(('x', String::new()));
        }
        let has = |name: &str| tag.variants.iter().any(|v| v == name);
        tag.inexact = tag.variants.len() > 1 && has("baku1926")
            || tag.language == "sgn" && !(tag.script.is_empty() && tag.variants.is_empty())
            || has("hakka") && has("xiang")
            || parts.iter().filter(|part| **part == "va").count() > 1;
        if empty(&tag.transformed) {
            tag.transformed.clear();
            tag.extensions.push(('t', String::new()));
        }
        Ok(canonicalize(tag))
    }

    /// The value of `key` in one of the alias tables.
    fn alias(table: &'static str, key: &str) -> Option<&'static str> {
        table
            .split(';')
            .find_map(|entry| entry.split_once('=').filter(|(k, _)| *k == key))
            .map(|(_, value)| value)
    }

    fn title(script: &str) -> String {
        let mut out = script.to_ascii_lowercase();
        if let Some(first) = out.get_mut(..1) {
            first.make_ascii_uppercase();
        }
        out
    }

    /// The variants ICU replaces by a language, a region, a script or a `u` keyword.
    fn canonicalize_variants(tag: &mut Tag) {
        let mut variants = ::core::mem::take(&mut tag.variants);
        variants.sort();
        let heploc = variants.iter().any(|v| v == "heploc");
        for variant in variants {
            match (variant.as_str(), tag.language.as_str()) {
                ("aaland", _) => {
                    if tag.region.is_empty() {
                        tag.region = String::from("ax");
                    }
                }
                ("arevmda", "hy") => tag.language = String::from("hyw"),
                ("saaho", "aa") => tag.language = String::from("ssy"),
                ("bokmal", "no") => tag.language = String::from("nb"),
                ("nynorsk", "no") => tag.language = String::from("nn"),
                ("lojban", "art") => tag.language = String::from("jbo"),
                ("hakka", "zh") => tag.language = String::from("hak"),
                ("xiang", "zh") => tag.language = String::from("hsn"),
                ("gaulish", "cel") => tag.language = String::from("xtg"),
                ("guoyu", "zh") => {}
                (
                    "arevela" | "arevmda" | "saaho" | "bokmal" | "nynorsk" | "lojban" | "hakka"
                    | "xiang",
                    _,
                ) => {}
                ("heploc", _) => tag.variants.push(String::from("alalc97")),
                ("polytoni", _) => tag.variants.push(String::from("polyton")),
                _ => tag.variants.push(variant),
            }
        }
        if heploc {
            tag.variants.retain(|v| v != "hepburn");
        }
        // `posix` alone is the `va` keyword.
        if tag.variants.len() == 1 && tag.variants[0] == "posix" {
            tag.variants.clear();
            if !tag.keywords.iter().any(|(k, _)| k == "va") {
                tag.keywords.push((String::from("va"), String::from("posix")));
                tag.keywords.sort_by(|a, b| a.0.cmp(&b.0));
            }
        }
    }

    /// ICU's canonical form of a well-formed tag (lowercase subtags).
    fn canonicalize(mut tag: Tag) -> Tag {
        // `sgn-<region>` is a sign language of its own.
        if tag.language == "sgn"
            && !tag.region.is_empty()
            && let Some(to) = alias(aliases::SIGN_LANGUAGES, &tag.region.to_ascii_uppercase())
        {
            tag.language = String::from(to);
            tag.region.clear();
        }
        // ICU takes a leading `baku1926` of a tag with neither script nor region as the script,
        // and drops the other variants.
        if tag.variants.iter().min().is_some_and(|v| v == "baku1926")
            && tag.script.is_empty()
            && tag.region.is_empty()
        {
            tag.script = String::from("baku");
            tag.variants.clear();
        }
        // A deprecated language names another, sometimes with a script or a region.
        if let Some(to) = alias(aliases::LANGUAGES, &tag.language) {
            let mut parts = to.split('-');
            tag.language = String::from(parts.next().unwrap_or_default());
            for part in parts {
                if part.len() == 4 && tag.script.is_empty() {
                    tag.script = part.to_ascii_lowercase();
                } else if part.len() != 4 && tag.region.is_empty() {
                    tag.region = part.to_ascii_lowercase();
                }
            }
        }
        if tag.script == "qaai" {
            tag.script = String::from("zinh");
        }
        canonicalize_variants(&mut tag);
        tag.variants.sort();
        tag.variants.dedup();
        if !tag.region.is_empty() {
            let region = tag.region.to_ascii_uppercase();
            let by_language = ::std::format!("{}-{region}", tag.language);
            let by_script = ::std::format!("{}-{region}", title(&tag.script));
            let by_both = ::std::format!("{}-{}-{region}", tag.language, title(&tag.script));
            let to = if tag.language == "und" {
                alias(aliases::SCRIPT_REGIONS, &by_script)
            } else {
                alias(aliases::LANGUAGE_SCRIPT_REGIONS, &by_both)
                    .or_else(|| alias(aliases::LANGUAGE_REGIONS, &by_language))
            }
            .or_else(|| alias(aliases::REGIONS, &region));
            tag.region = String::from(to.unwrap_or(&region));
        }
        tag.script = title(&tag.script);
        for (key, value) in &mut tag.keywords {
            let replacement = match (key.as_str(), value.as_str()) {
                (_, "true" | "yes") => "",
                ("ca", "islamicc") => "islamic-civil",
                ("ca", "ethiopic-amete-alem") => "ethioaa",
                ("ks", "primary") => "level1",
                ("ks", "tertiary") => "level3",
                ("ms", "imperial") => "uksystem",
                _ => continue,
            };
            *value = String::from(replacement);
        }
        tag
    }

    impl Tag {
        /// Language, script, region and variants.
        pub fn base(&self) -> String {
            let mut out = self.language.clone();
            for part in [&self.script, &self.region]
                .into_iter()
                .chain(&self.variants)
                .filter(|part| !part.is_empty())
            {
                out.push('-');
                out.push_str(part);
            }
            out
        }

        pub fn keyword(&self, key: &str) -> Option<&str> {
            self.keywords
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, value)| value.as_str())
        }

        /// The `u` extension, `-u-...`, or nothing.
        pub fn unicode(&self) -> String {
            let mut out = String::new();
            for attribute in &self.attributes {
                out.push('-');
                out.push_str(attribute);
            }
            for (key, value) in &self.keywords {
                out.push('-');
                out.push_str(key);
                if !value.is_empty() {
                    out.push('-');
                    out.push_str(value);
                }
            }
            if out.is_empty() {
                out
            } else {
                ::std::format!("-u{out}")
            }
        }

        /// The whole canonical tag, as `Intl.getCanonicalLocales` writes it.
        pub fn full(&self) -> String {
            let mut out = self.base();
            // (An empty private use, kept among the extensions, is written last.)
            let mut extensions: Vec<(char, String)> = self.extensions.clone();
            if !self.transformed.is_empty() {
                extensions.push(('t', self.transformed.clone()));
            }
            let unicode = self.unicode();
            if !unicode.is_empty() {
                extensions.push(('u', String::from(&unicode[3..])));
            }
            extensions.sort_by_key(|(singleton, _)| (*singleton == 'x', *singleton));
            for (singleton, body) in extensions {
                out.push('-');
                out.push(singleton);
                if !body.is_empty() {
                    out.push('-');
                    out.push_str(&body);
                }
            }
            if !self.private.is_empty() {
                out.push_str("-x-");
                out.push_str(&self.private);
            }
            out
        }
    }

    /// ECMA-402's BestAvailableLocale over the sorted `available` entries.
    fn best<'a>(available: &[Entry<'a>], base: &str) -> Option<Entry<'a>> {
        let mut candidate = base;
        loop {
            if let Ok(index) = available.binary_search_by(|(tag, _, _)| (*tag).cmp(candidate)) {
                return Some(available[index]);
            }
            let mut at = candidate.rfind('-')?;
            if at >= 2 && candidate.as_bytes()[at - 2] == b'-' {
                at -= 2;
            }
            candidate = &candidate[..at];
        }
    }

    /// A table of the formats a program carries for one `Intl` call whose locale is chosen at
    /// run time: the `u` keys that change them, then `tag=format~defaults` entries sorted by
    /// tag. `defaults` are the locale's values of the keys, separated by dots; a tag with
    /// `-u-` keywords has an entry for each other value the program was compiled for.
    pub struct Table {
        keys: Vec<&'static str>,
        entries: Vec<Entry<'static>>,
    }

    /// A tag, its format's number and its default values.
    type Entry<'a> = (&'a str, u16, &'a str);

    pub fn table(text: &'static str, cache: &'static OnceLock<Table>) -> &'static Table {
        cache.get_or_init(|| {
            let (keys, entries) = text.split_once('|').unwrap_or(("", text));
            Table {
                keys: keys.split(' ').filter(|key| !key.is_empty()).collect(),
                entries: entries
                    .split(';')
                    .filter_map(|entry| entry.split_once('='))
                    .map(|(tag, value)| {
                        let (format, defaults) = value.split_once('~').unwrap_or((value, ""));
                        (tag, format.parse().unwrap_or_default(), defaults)
                    })
                    .collect(),
            }
        })
    }

    /// The values the program's formats take into account for a `u` key that a requested locale
    /// names; values Node.js ignores are left out.
    fn supported(key: &str, value: &str) -> bool {
        match key {
            "nu" => aliases::NUMBERING_SYSTEMS.split(' ').any(|v| v == value),
            "ca" => aliases::CALENDARS.split(' ').any(|v| v == value),
            "hc" => matches!(value, "h11" | "h12" | "h23" | "h24"),
            // (A collation the locale does not have is ignored: see `find`.)
            "co" => !matches!(value, "" | "standard" | "search"),
            "kf" => matches!(value, "upper" | "lower" | "false"),
            "kn" => matches!(value, "" | "true" | "false"),
            _ => false,
        }
    }

    impl Table {
        /// The format of the first requested locale that is available (or of the default
        /// locale), from the canonical tags of the whole list.
        fn find(&self, requested: &[Tag], default: &[u16]) -> u16 {
            let lookup = |tag: &Tag| -> Option<u16> {
                let base = tag.base();
                let posix = tag.keyword("va") == Some("posix");
                let (found, format, defaults) = posix
                    .then(|| best(&self.entries, &::std::format!("{base}-u-va-posix")))
                    .flatten()
                    .filter(|(found, _, _)| found.ends_with("-u-va-posix"))
                    .or_else(|| best(&self.entries, &base))?;
                let mut values = Vec::new();
                let mut defaults = defaults.split('.');
                for key in &self.keys {
                    let default = defaults.next().unwrap_or_default();
                    let Some(value) = tag.keyword(key).filter(|value| supported(key, value)) else {
                        continue;
                    };
                    // (A canonical tag writes a true `kn` as the key alone.)
                    let value = if *key == "kn" && value != "false" {
                        ""
                    } else {
                        value
                    };
                    if value != default {
                        values.push((*key, value));
                    }
                }
                let entry = |values: &[(&str, &str)]| -> Option<u16> {
                    if values.is_empty() {
                        return Some(format);
                    }
                    let mut extended = ::std::format!("{found}-u");
                    for (key, value) in values {
                        extended.push('-');
                        extended.push_str(key);
                        if !value.is_empty() {
                            extended.push('-');
                            extended.push_str(value);
                        }
                    }
                    let index = self
                        .entries
                        .binary_search_by(|(tag, _, _)| (*tag).cmp(extended.as_str()));
                    index.ok().map(|index| self.entries[index].1)
                };
                let number = entry(&values).or_else(|| {
                    // Every collation a locale accepts has its entries: another is ignored.
                    values.first().is_some_and(|(key, _)| *key == "co").then(|| {
                        entry(&values[1..])
                    })?
                });
                match number {
                    Some(number) => Some(number),
                    None => ::std::panic!(
                        "the locale {:?} names values which were not compiled in for a locale chosen at run time",
                        tag.full()
                    ),
                }
            };
            requested
                .iter()
                .find_map(lookup)
                .or_else(|| parse(default).ok().as_ref().and_then(lookup))
                .or_else(|| parse(&[101, 110, 45, 85, 83]).ok().as_ref().and_then(lookup))
                .unwrap_or_default()
        }
    }

    /// The message of the first tag of a requested list that is not well formed.
    pub fn problem(requested: &[Vec<u16>]) -> Option<Vec<u16>> {
        requested
            .iter()
            .find_map(|tag| parse(tag).err())
            .map(|message| message.encode_utf16().collect())
    }

    /// The number of the format of `table` for a list of well-formed tags; `default` gives the
    /// host's default locale.
    pub fn resolve(
        requested: &[Vec<u16>],
        table: &Table,
        default: impl FnOnce() -> Vec<u16>,
    ) -> f64 {
        let tags: Vec<Tag> = requested.iter().filter_map(|tag| parse(tag).ok()).collect();
        if let Some(tag) = tags.iter().find(|tag| tag.inexact) {
            ::std::panic!("resolving the locale {:?} is not supported", tag.full());
        }
        let default = if tags.is_empty() { default() } else { Vec::new() };
        f64::from(table.find(&tags, &default))
    }

    /// `problem` of an owned list.
    pub fn problem_of(requested: Vec<Vec<u16>>) -> Option<Vec<u16>> {
        problem(&requested)
    }

    /// A locale the program has no format for stops it.
    pub fn stop(message: &[u16]) -> Vec<u16> {
        ::std::panic!("{}", String::from_utf16_lossy(message))
    }

    /// `stop` where the result is a list of strings.
    pub fn stop_list(message: &[u16]) -> Vec<Vec<u16>> {
        ::std::panic!("{}", String::from_utf16_lossy(message))
    }

    /// `stop` where the result is a number.
    pub fn stop_number(message: &[u16]) -> f64 {
        ::std::panic!("{}", String::from_utf16_lossy(message))
    }

    /// `Intl.getCanonicalLocales` of a list of well-formed tags.
    pub fn canonical_locales(requested: Vec<Vec<u16>>) -> Vec<Vec<u16>> {
        let mut out: Vec<Vec<u16>> = Vec::new();
        for tag in requested.iter().filter_map(|tag| parse(tag).ok()) {
            if ["tz", "rg", "sd"].iter().any(|key| tag.keyword(key).is_some()) {
                ::std::panic!(
                    "canonicalizing the tz, rg and sd keys of a locale chosen at run time is not supported"
                );
            }
            if tag.inexact {
                ::std::panic!("canonicalizing {:?} is not supported", tag.full());
            }
            let text: Vec<u16> = tag.full().encode_utf16().collect();
            if !out.contains(&text) {
                out.push(text);
            }
        }
        out
    }

    /// `supportedLocalesOf`: the canonical requested tags with an available locale (of the
    /// space-separated, sorted `available`, after a `|`).
    pub fn supported_locales(requested: &[Vec<u16>], available: &str) -> Vec<Vec<u16>> {
        let entries: Vec<Entry> = available
            .trim_start_matches('|')
            .split(' ')
            .map(|tag| (tag, 0, ""))
            .collect();
        canonical_locales(requested.to_vec())
            .into_iter()
            .filter(|tag| {
                parse(tag).is_ok_and(|parsed| best(&entries, &parsed.base()).is_some())
            })
            .collect()
    }
}
