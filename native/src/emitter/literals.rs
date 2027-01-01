//! Text in the generated code: `js!("...")` for the UTF-16 units of a string literal, and
//! `join_text!(a, b, c)` for a template or a `+` chain, so that what a program says can be read.

/// The longest text written as `js!`: the compiler works the units out, and stops a constant that
/// takes it too many steps.
const LONGEST: usize = 4096;

/// The macro of a string literal: its units, without work when the program runs.
pub(super) const TEXT_MACRO: &str = r#"
/// The UTF-16 code units of a string literal, as JavaScript stores text.
macro_rules! js {
    ($text:literal) => {{
        const UNITS: &[u16] = &__tsr_utf16::<{ __tsr_utf16_len($text) }>($text);
        UNITS
    }};
}

const fn __tsr_utf16_len(text: &str) -> usize {
    let bytes = text.as_bytes();
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        // A character of four bytes takes two units; the later bytes of a character take none.
        len += if bytes[at] >= 0xF0 { 2 } else if bytes[at] & 0xC0 == 0x80 { 0 } else { 1 };
        at += 1;
    }
    len
}

const fn __tsr_utf16<const LEN: usize>(text: &str) -> [u16; LEN] {
    let bytes = text.as_bytes();
    let mut units = [0; LEN];
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        let first = bytes[at] as u32;
        let (size, mut code) = match first {
            0..=0x7F => (1, first),
            0x80..=0xDF => (2, first & 0x1F),
            0xE0..=0xEF => (3, first & 0x0F),
            _ => (4, first & 0x07),
        };
        let mut next = 1;
        while next < size {
            code = code << 6 | (bytes[at + next] & 0x3F) as u32;
            next += 1;
        }
        if code > 0xFFFF {
            units[len] = (0xD800 + ((code - 0x1_0000) >> 10)) as u16;
            units[len + 1] = (0xDC00 + ((code - 0x1_0000) & 0x3FF)) as u16;
            len += 2;
        } else {
            units[len] = code as u16;
            len += 1;
        }
        at += size;
    }
    units
}
"#;

/// The macro of joined text: one string that the others are added to, in order.
pub(super) const JOIN_MACRO: &str = r"
/// The parts of a template or a `+` of strings, joined from left to right.
macro_rules! join_text {
    ($first:expr $(, $part:expr)+ $(,)?) => {{
        // (Text of its own is added to where it is, borrowed text is copied first.)
        let mut text: ::std::vec::Vec<u16> = ::core::convert::Into::into($first);
        $(text.extend_from_slice(&$part);)+
        text
    }};
}
";

/// `first` and the slices `parts` as one string. The macro borrows what it is given.
pub(super) fn joined(first: String, mut parts: Vec<String>) -> String {
    let first = match first.strip_suffix(".to_vec()") {
        Some(text) if text.starts_with("js!(") && closes_at_end(&text["js!".len()..]) => {
            text.to_owned()
        }
        // (`${a} b` starts with the empty text.)
        _ if first == "::std::vec![]" && parts.len() > 1 && is_slice(&parts[0]) => parts.remove(0),
        _ => first,
    };
    let parts: Vec<&str> = parts.iter().map(|part| borrowed(part)).collect();
    format!("join_text!({first}, {})", parts.join(", "))
}

fn is_slice(text: &str) -> bool {
    text.ends_with(".as_slice()") || text.starts_with("js!(") && closes_at_end(&text["js!".len()..])
}

// What `part` is a slice of, without the parentheses a method call needed.
fn borrowed(part: &str) -> &str {
    let Some(whole) = part.strip_suffix(".as_slice()") else {
        return part;
    };
    // (A list of numbers, which nothing else gives a type.)
    if whole.starts_with('[') {
        return part;
    }
    if whole.starts_with('(') && closes_at_end(whole) {
        &whole[1..whole.len() - 1]
    } else {
        whole
    }
}

// Whether the parenthesis `text` starts with is closed by its last character.
fn closes_at_end(text: &str) -> bool {
    let (mut at, mut depth) = (0, 0usize);
    while at < text.len() {
        if let Some(end) = super::paths::skipped(text, at) {
            at = end;
            continue;
        }
        match text.as_bytes()[at] {
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return at + 1 == text.len();
                }
            }
            _ => {}
        }
        at += 1;
    }
    false
}

/// The units of a string literal as a `&'static [u16]`. Text that is not valid Unicode (a lone
/// surrogate) and very long text is a list of numbers.
pub(super) fn text_slice(units: &[u16]) -> String {
    match String::from_utf16(units) {
        Ok(text) if !units.is_empty() && units.len() <= LONGEST => {
            format!("js!({})", quoted(&text))
        }
        _ => format!("{units:?}.as_slice()"),
    }
}

/// The same as an owned string.
pub(super) fn owned_text(units: &[u16]) -> String {
    let slice = text_slice(units);
    if slice.starts_with("js!") {
        format!("{slice}.to_vec()")
    } else {
        format!("::std::vec!{units:?}")
    }
}

// The literal of `text`. (`\0` before a digit looks like an octal escape of C: Clippy says so.)
fn quoted(text: &str) -> String {
    let mut parts = text.split('\0');
    let mut out = format!("{:?}", parts.next().unwrap_or_default());
    for part in parts {
        out.pop();
        let digit = part.starts_with(|c: char| c.is_ascii_digit());
        out.push_str(if digit { r"\u{0}" } else { r"\0" });
        out.push_str(&format!("{part:?}")[1..]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{joined, owned_text, text_slice};

    #[test]
    fn joined_text_names_what_it_joins() {
        let join = |first: &str, parts: &[&str]| {
            joined(
                first.to_owned(),
                parts.iter().map(|part| (*part).to_owned()).collect(),
            )
        };
        assert_eq!(
            join(
                "js!(\"a)\").to_vec()",
                &["sku.as_slice()", "(text(n)).as_slice()"]
            ),
            "join_text!(js!(\"a)\"), sku, text(n))"
        );
        assert_eq!(
            join("::std::vec![]", &["(text(n)).as_slice()", "js!(\"b\")"]),
            "join_text!((text(n)).as_slice(), js!(\"b\"))"
        );
        assert_eq!(
            join(
                "line",
                &["(a).of(b).as_slice()", "[1, 2].as_slice()", "view"]
            ),
            "join_text!(line, (a).of(b), [1, 2].as_slice(), view)"
        );
    }

    #[test]
    fn text_is_written_as_text() {
        let units = |text: &str| text.encode_utf16().collect::<Vec<_>>();
        assert_eq!(text_slice(&units("a \"b\"\n")), r#"js!("a \"b\"\n")"#);
        assert_eq!(owned_text(&units("é😀")), "js!(\"é😀\").to_vec()");
        assert_eq!(
            text_slice(&units("a\0b\x000\\01")),
            r#"js!("a\0b\u{0}0\\01")"#
        );
        assert_eq!(owned_text(&[]), "::std::vec![]");
        assert_eq!(text_slice(&[0xD800, 65]), "[55296, 65].as_slice()");
    }
}
