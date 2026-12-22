/// `toLocaleUpperCase` / `toLocaleLowerCase` (docs/language/strings.md), as V8 maps case: the
/// language of the first requested locale (or of the host's default locale) selects the Turkic
/// (Turkish, Azerbaijani), Lithuanian or Greek rules; every other language maps as
/// `toUpperCase` / `toLowerCase` do. Embedded in generated code that uses it, with the data of
/// `__tsr_host_case_data`.
pub mod __tsr_host_case {
    #![allow(dead_code)]

    use super::__tsr_host_case_data as data;
    use super::__tsr_text_ops::change_case;
    use ::std::string::String;
    use ::std::vec::Vec;

    #[derive(Clone, Copy)]
    enum Rules {
        Plain,
        Turkic,
        Lithuanian,
        Greek,
    }

    /// The case rules of a well-formed tag's language (with the aliases ICU canonicalizes).
    fn rules(tag: &[u16]) -> Rules {
        let language: String = tag
            .iter()
            .take_while(|&&unit| unit != u16::from(b'-'))
            .map(|&unit| char::from_u32(u32::from(unit)).unwrap_or('?'))
            .map(|c| c.to_ascii_lowercase())
            .collect();
        match language.as_str() {
            "tr" | "az" | "tur" | "aze" | "azj" => Rules::Turkic,
            "lt" | "lit" => Rules::Lithuanian,
            "el" | "ell" | "gre" => Rules::Greek,
            _ => Rules::Plain,
        }
    }

    /// `text` in the case of the locale `tag`, which is well formed.
    pub fn locale_case(text: &[u16], tag: &[u16], upper: bool) -> Vec<u16> {
        match rules(tag) {
            Rules::Plain => change_case(text, upper),
            Rules::Turkic => change_case(&turkic(&points(text), upper), upper),
            Rules::Lithuanian => change_case(&lithuanian(&points(text), upper), upper),
            Rules::Greek if upper => greek_upper(&points(text)),
            Rules::Greek => change_case(text, false),
        }
    }

    /// `locale_case` of the first tag of a list, or of `default` when the list is empty.
    pub fn locale_case_list(
        text: &[u16],
        tags: Vec<Vec<u16>>,
        default: &[u16],
        upper: bool,
    ) -> Vec<u16> {
        locale_case(text, tags.first().map_or(default, Vec::as_slice), upper)
    }

    /// The code points of `text`, a lone surrogate as its own value.
    fn points(text: &[u16]) -> Vec<u32> {
        ::core::char::decode_utf16(text.iter().copied())
            .map(|c| c.map_or_else(|error| u32::from(error.unpaired_surrogate()), u32::from))
            .collect()
    }

    fn push(out: &mut Vec<u16>, point: u32) {
        match char::from_u32(point) {
            Some(c) => out.extend_from_slice(c.encode_utf16(&mut [0; 2])),
            None => out.push(point as u16),
        }
    }

    fn within(table: &[(u32, u32)], point: u32) -> bool {
        table
            .binary_search_by(|&(from, to)| {
                if to < point {
                    ::core::cmp::Ordering::Less
                } else if from > point {
                    ::core::cmp::Ordering::Greater
                } else {
                    ::core::cmp::Ordering::Equal
                }
            })
            .is_ok()
    }

    /// Whether U+0307 follows `rest` with no starter or mark above between.
    fn before_dot(rest: &[u32]) -> bool {
        for &c in rest {
            if c == 0x307 {
                return true;
            }
            if within(data::ABOVE, c) || !within(data::OTHER_MARKS, c) {
                return false;
            }
        }
        false
    }

    /// Whether a mark above follows with no starter between (SpecialCasing's More_Above).
    fn more_above(rest: &[u32]) -> bool {
        for &c in rest {
            if within(data::ABOVE, c) {
                return true;
            }
            if !within(data::OTHER_MARKS, c) {
                return false;
            }
        }
        false
    }

    /// The nearest character before the end of `text` that is a starter or a mark above, if
    /// `wanted` does not hold of one on the way to it.
    fn preceded(text: &[u32], wanted: impl Fn(u32) -> bool) -> bool {
        for &c in text.iter().rev() {
            if wanted(c) {
                return true;
            }
            if within(data::ABOVE, c) || !within(data::OTHER_MARKS, c) {
                return false;
            }
        }
        false
    }

    /// The characters Turkish and Azerbaijani map differently, mapped; the rest as they are.
    fn turkic(text: &[u32], upper: bool) -> Vec<u16> {
        let mut out = Vec::with_capacity(text.len());
        for (at, &c) in text.iter().enumerate() {
            match c {
                0x69 if upper => out.push(0x130),
                0x130 if !upper => out.push(0x69),
                0x49 if !upper => out.push(if before_dot(&text[at + 1..]) {
                    0x69
                } else {
                    0x131
                }),
                0x307 if !upper && preceded(&text[..at], |c| c == 0x49) => {}
                _ => push(&mut out, c),
            }
        }
        out
    }

    /// The characters Lithuanian maps differently, mapped; the rest as they are.
    fn lithuanian(text: &[u32], upper: bool) -> Vec<u16> {
        let mut out = Vec::with_capacity(text.len());
        for (at, &c) in text.iter().enumerate() {
            if upper {
                if c != 0x307 || !preceded(&text[..at], |c| within(data::SOFT_DOTTED, c)) {
                    push(&mut out, c);
                }
                continue;
            }
            match c {
                0x49 if more_above(&text[at + 1..]) => out.extend([0x69, 0x307]),
                0x4a if more_above(&text[at + 1..]) => out.extend([0x6a, 0x307]),
                0x12e if more_above(&text[at + 1..]) => out.extend([0x12f, 0x307]),
                0xcc => out.extend([0x69, 0x307, 0x300]),
                0xcd => out.extend([0x69, 0x307, 0x301]),
                0x128 => out.extend([0x69, 0x307, 0x303]),
                _ => push(&mut out, c),
            }
        }
        out
    }

    // ICU's Greek upper casing (ustrcase.cpp, GreekUpper): accents are removed, a removed
    // accent is kept as a dialytika on a following iota or upsilon, the iota subscript is
    // written as an iota, and a lone eta with an accent ("or") keeps it.
    const VOWEL: u32 = 1;
    const YPOGEGRAMMI: u32 = 2;
    const ACCENT: u32 = 4;
    const DIALYTIKA: u32 = 8;
    const COMBINING_DIALYTIKA: u32 = 16;
    const OTHER_DIACRITIC: u32 = 32;

    fn diacritic(c: u32) -> u32 {
        match c {
            0x300 | 0x301 | 0x342 | 0x302 | 0x303 | 0x311 => ACCENT,
            0x308 => COMBINING_DIALYTIKA,
            0x344 => COMBINING_DIALYTIKA | ACCENT,
            0x345 => YPOGEGRAMMI,
            0x304 | 0x306 | 0x313 | 0x314 | 0x343 => OTHER_DIACRITIC,
            _ => 0,
        }
    }

    fn followed_by_cased(rest: &[u32]) -> bool {
        rest.iter()
            .find(|&&c| !within(data::CASE_IGNORABLE, c))
            .is_some_and(|&c| within(data::CASED, c))
    }

    fn greek_upper(text: &[u32]) -> Vec<u16> {
        let mut out = Vec::with_capacity(text.len());
        // Whether the previous character was cased, or a vowel whose accent was removed (a
        // precomposed one, or a combining mark).
        let (mut after_cased, mut after_precomposed, mut after_combining) = (false, false, false);
        let mut at = 0;
        while at < text.len() {
            let c = text[at];
            let mut next = at + 1;
            let cased = if within(data::CASE_IGNORABLE, c) {
                after_cased
            } else {
                within(data::CASED, c)
            };
            let (mut precomposed_accent, mut combining_accent) = (false, false);
            let letter = data::GREEK.binary_search_by_key(&c, |entry| entry.0);
            if let Ok(index) = letter {
                let (_, mut capital, flags) = data::GREEK[index];
                let mut flags = u32::from(flags);
                if flags & VOWEL != 0
                    && (after_precomposed || after_combining)
                    && (capital == 0x399 || capital == 0x3a5)
                {
                    flags |= if after_precomposed {
                        DIALYTIKA
                    } else {
                        COMBINING_DIALYTIKA
                    };
                }
                let mut ypogegrammi = usize::from(flags & YPOGEGRAMMI != 0);
                let precomposed = flags & ACCENT != 0;
                while let Some(&mark) = text.get(next) {
                    let mark = diacritic(mark);
                    if mark == 0 {
                        break;
                    }
                    flags |= mark;
                    ypogegrammi += usize::from(mark & YPOGEGRAMMI != 0);
                    next += 1;
                }
                if flags & (VOWEL | ACCENT | DIALYTIKA) == VOWEL | ACCENT {
                    precomposed_accent = precomposed;
                    combining_accent = !precomposed;
                }
                let mut tonos = false;
                if capital == 0x397
                    && flags & ACCENT != 0
                    && ypogegrammi == 0
                    && !after_cased
                    && !followed_by_cased(&text[next..])
                {
                    if precomposed {
                        capital = 0x389;
                    } else {
                        tonos = true;
                    }
                }
                if flags & DIALYTIKA != 0 && (capital == 0x399 || capital == 0x3a5) {
                    capital = if capital == 0x399 { 0x3aa } else { 0x3ab };
                    flags &= !(DIALYTIKA | COMBINING_DIALYTIKA);
                }
                push(&mut out, capital);
                if flags & (DIALYTIKA | COMBINING_DIALYTIKA) != 0 {
                    out.push(0x308);
                }
                if tonos {
                    out.push(0x301);
                }
                out.extend(::core::iter::repeat_n(0x399, ypogegrammi));
            } else {
                match char::from_u32(c) {
                    Some(c) => {
                        for upper in c.to_uppercase() {
                            push(&mut out, u32::from(upper));
                        }
                    }
                    None => push(&mut out, c),
                }
            }
            at = next;
            after_cased = cased;
            after_precomposed = precomposed_accent;
            after_combining = combining_accent;
        }
        out
    }

    // Whether a tag is one Node.js accepts, and the message of its RangeError otherwise (V8's
    // CanonicalizeLanguageTag over ICU): empty text when it is accepted.

    const INCORRECT: &str = "Incorrect locale information provided";

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    /// `tag_problem` of the first tag of a list: V8 reads no other.
    pub fn tags_problem(tags: Vec<Vec<u16>>) -> Vec<u16> {
        tags.first().map(|tag| tag_problem(tag)).unwrap_or_default()
    }

    pub fn tag_problem(tag: &[u16]) -> Vec<u16> {
        let original = String::from_utf16_lossy(tag);
        let lower = original.to_ascii_lowercase();
        let parts: Vec<&str> = lower.split('-').collect();
        let invalid = || units(&::std::format!("Invalid language tag: {lower}"));
        if !language(parts[0]) {
            return units(INCORRECT);
        }
        let mut at = 1;
        at += usize::from(parts.get(at).is_some_and(|part| script(part)));
        at += usize::from(parts.get(at).is_some_and(|part| region(part)));
        let variants_from = at;
        while parts.get(at).is_some_and(|part| variant(part)) {
            at += 1;
        }
        if let Some(part) = parts.get(at)
            && !singleton(part)
        {
            return if part.is_empty() && at == parts.len() - 1 && original.is_ascii() {
                invalid()
            } else {
                units(INCORRECT)
            };
        }
        if !original.is_ascii() {
            // V8 reads the UTF-8 bytes of the tag as Latin-1 characters.
            let bytes = original.bytes().map(u16::from);
            return units("Invalid language tag: ").into_iter().chain(bytes).collect();
        }
        if repeated(&parts[variants_from..at]) {
            return invalid();
        }
        if extensions(&parts[at..]) {
            Vec::new()
        } else {
            invalid()
        }
    }

    fn alpha(part: &str) -> bool {
        !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase())
    }

    fn alphanumeric(part: &str, from: usize, to: usize) -> bool {
        (from..=to).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric())
    }

    fn language(part: &str) -> bool {
        alpha(part) && ((2..=3).contains(&part.len()) || (5..=8).contains(&part.len()))
    }

    fn script(part: &str) -> bool {
        alpha(part) && part.len() == 4
    }

    fn region(part: &str) -> bool {
        alpha(part) && part.len() == 2 || part.len() == 3 && part.bytes().all(|b| b.is_ascii_digit())
    }

    fn variant(part: &str) -> bool {
        alphanumeric(part, 5, 8)
            || alphanumeric(part, 4, 4) && part.as_bytes()[0].is_ascii_digit()
    }

    fn singleton(part: &str) -> bool {
        alphanumeric(part, 1, 1)
    }

    fn repeated(parts: &[&str]) -> bool {
        parts
            .iter()
            .enumerate()
            .any(|(at, part)| parts[..at].contains(part))
    }

    /// Whether the extensions (each a singleton and its subtags) are well formed.
    fn extensions(parts: &[&str]) -> bool {
        let mut at = 0;
        let mut seen = Vec::new();
        let is = |at: usize, test: &dyn Fn(&str) -> bool| parts.get(at).is_some_and(|p| test(p));
        let value = |part: &str| alphanumeric(part, 3, 8);
        while at < parts.len() {
            let name = parts[at];
            at += 1;
            if !singleton(name) || seen.contains(&name) {
                return false;
            }
            seen.push(name);
            if name == "x" {
                return at < parts.len()
                    && parts[at..].iter().all(|part| alphanumeric(part, 1, 8));
            }
            let start = at;
            match name {
                "u" => {
                    while is(at, &value) {
                        at += 1;
                    }
                    let mut keys = Vec::new();
                    let mut again = false;
                    while is(at, &|p| alphanumeric(p, 2, 2)) {
                        let key = parts[at];
                        // ICU skips what follows a repeated key, whatever its form.
                        if key.as_bytes()[1].is_ascii_alphabetic() {
                            again = keys.contains(&key);
                            keys.push(key);
                        } else if !again {
                            break;
                        }
                        at += 1;
                        while is(at, &value) {
                            at += 1;
                        }
                    }
                }
                "t" => {
                    if is(at, &language) {
                        at += 1;
                        at += usize::from(is(at, &script));
                        at += usize::from(is(at, &region));
                        let from = at;
                        while is(at, &variant) {
                            at += 1;
                        }
                        if repeated(&parts[from..at]) {
                            return false;
                        }
                    }
                    while is(at, &|p| {
                        p.len() == 2
                            && p.as_bytes()[0].is_ascii_alphabetic()
                            && p.as_bytes()[1].is_ascii_digit()
                    }) {
                        at += 1;
                        let from = at;
                        while is(at, &value) {
                            at += 1;
                        }
                        if at == from {
                            return false;
                        }
                    }
                }
                _ => {
                    while is(at, &|p| alphanumeric(p, 2, 8)) {
                        at += 1;
                    }
                }
            }
            if at == start || at < parts.len() && !singleton(parts[at]) {
                return false;
            }
        }
        true
    }
}
