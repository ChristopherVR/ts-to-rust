/// Console output of primitive values, embedded in generated code that
/// uses them (see docs/language/host-apis.md).
///
/// The line is Node.js's `util.format` of the arguments: with more than one argument, the
/// `%s`, `%d`, `%i`, `%f`, `%j`, `%o`, `%O`, `%c` and `%%` specifiers of a first string take
/// the next arguments, and the rest follow, separated by spaces (`undefined` shown by
/// `util.inspect`). Std only; the number and JSON conversions are the compiled program's own.
pub mod __tsr_host_console {
    #![allow(dead_code)]

    #[cfg(not(target_arch = "wasm32"))]
    use ::std::io::Write;
    use ::std::vec::Vec;

    fn push(out: &mut Vec<u16>, text: &str) {
        out.extend(text.encode_utf16());
    }

    /// `formatNumber`: `-0` keeps its sign.
    fn number(out: &mut Vec<u16>, value: f64) {
        if value == 0.0 && value.is_sign_negative() {
            push(out, "-0");
        } else {
            out.extend(super::__tsr_int_ops::number_text(value));
        }
    }

    /// `util.inspect`'s default break length.
    const BREAK: usize = 80;

    /// `util.inspect` of a string at the top level: quoted, escaped, and split after line
    /// breaks into `'...' +` lines when longer than the break length.
    fn inspect_text(out: &mut Vec<u16>, text: &[u16]) {
        inspect_string(out, text, 0);
    }

    /// `formatPrimitive` of a string at an indentation (2 for an array element).
    fn inspect_string(out: &mut Vec<u16>, text: &[u16], indentation: usize) {
        const MAX: usize = 10_000;
        let (text, more) = if text.len() > MAX {
            (&text[..MAX], text.len() - MAX)
        } else {
            (text, 0)
        };
        if text.len() > 16 && text.len() + indentation + 4 > BREAK {
            let mut start = 0;
            let mut first = true;
            for (index, &unit) in text.iter().enumerate() {
                if unit == 10 || index + 1 == text.len() {
                    if !first {
                        push(out, " +\n");
                        out.resize(out.len() + indentation + 2, 32);
                    }
                    first = false;
                    escape(out, &text[start..=index]);
                    start = index + 1;
                }
            }
        } else {
            escape(out, text);
        }
        if more > 0 {
            push(
                out,
                &format!(
                    "... {more} more character{}",
                    if more > 1 { "s" } else { "" }
                ),
            );
        }
    }

    /// `strEscape`: single quotes unless the text has one (then double quotes, or backticks
    /// when it also has a double quote), with control characters, the quote, backslashes and
    /// lone surrogates escaped.
    fn escape(out: &mut Vec<u16>, text: &[u16]) {
        let has = |unit: u16| text.contains(&unit);
        let has_template = text.windows(2).any(|pair| pair == [36, 123]);
        let quote = if !has(39) {
            39
        } else if !has(34) {
            34
        } else if !has(96) && !has_template {
            96
        } else {
            39
        };
        out.push(quote);
        let mut index = 0;
        while index < text.len() {
            let unit = text[index];
            let lone = if (0xD800..0xDC00).contains(&unit) {
                !text
                    .get(index + 1)
                    .is_some_and(|next| (0xDC00..0xE000).contains(next))
            } else if (0xDC00..0xE000).contains(&unit) {
                index == 0 || !(0xD800..0xDC00).contains(&text[index - 1])
            } else {
                false
            };
            match unit {
                8 => push(out, "\\b"),
                9 => push(out, "\\t"),
                10 => push(out, "\\n"),
                12 => push(out, "\\f"),
                13 => push(out, "\\r"),
                92 => push(out, "\\\\"),
                _ if unit == quote => {
                    out.push(92);
                    out.push(unit);
                }
                _ if unit < 32 || (127..160).contains(&unit) => {
                    push(out, &format!("\\x{unit:02X}"))
                }
                _ if lone => push(out, &format!("\\u{unit:x}")),
                _ => out.push(unit),
            }
            index += 1;
        }
        out.push(quote);
    }

    pub enum Arg {
        Text(Vec<u16>),
        Symbol(Vec<u16>),
        Number(f64),
        Bool(bool),
        Null,
        Undefined,
        /// An object already shown by `util.inspect` (a typed array).
        Object(Vec<u16>),
    }

    /// `util.inspect` of a typed array named `name` (`Uint8Array`, `BigInt64Array`, ...) whose
    /// elements show as `items` (numbers or bigints, all right-aligned when grouped), as
    /// `console.log` shows it: `formatList` and `reduceToSingleString` with the default
    /// options (break length 80, `compact: 3`, at most 100 elements).
    pub fn typed(name: &str, mut items: Vec<Vec<u16>>) -> Arg {
        const MAX_ITEMS: usize = 100;
        let length = items.len();
        let more = length.saturating_sub(MAX_ITEMS);
        items.truncate(MAX_ITEMS);
        if more > 0 {
            let mut text = Vec::new();
            push(&mut text, &format!("... {more} more item{}", if more > 1 { "s" } else { "" }));
            items.push(text);
        }
        let mut open = Vec::new();
        push(&mut open, &format!("{name}({length}) ["));
        Arg::Object(reduce(open, items, more > 0, true, &|entry: &[u16]| entry.len()))
    }

    // @helper host_console_array
    /// NFC normalization, when strings are measured: `__tsr_normalize::checked`.
    pub type Normalize = Option<fn(&[u16], bool, bool) -> Result<Vec<u16>, ()>>;

    /// `util.inspect` of an array, as `console.log` shows it: `element(item)` is `None` for a hole, else the element's value (a primitive). Holes
    /// show as `<n empty items>`, strings quoted and escaped, at most 100 entries, laid out
    /// as `formatArray`, `formatSpecialArray`, `groupArrayElements` and
    /// `reduceToSingleString` do. `normalize` (NFC) measures strings that are not ASCII
    /// when entries are grouped into columns.
    pub fn array<T>(items: &[T], element: impl Fn(&T) -> Option<Arg>, normalize: Normalize) -> Arg {
        const MAX_ITEMS: usize = 100;
        let length = items.len();
        let element = |index: usize| element(&items[index]);
        let open = ::std::vec![91];
        if length == 0 {
            return Arg::Object(::std::vec![91, 93]);
        }
        let max = length.min(MAX_ITEMS);
        let mut output: Vec<Vec<u16>> = Vec::new();
        let empty = |count: usize| {
            let mut text = Vec::new();
            push(&mut text, &format!("<{count} empty item{}>", if count > 1 { "s" } else { "" }));
            text
        };
        // The index after the last own element or hole shown.
        let mut index = 0;
        for position in 0..length {
            if output.len() >= max {
                break;
            }
            let Some(value) = element(position) else {
                continue;
            };
            if position != index {
                output.push(empty(position - index));
                index = position;
                if output.len() == max {
                    break;
                }
            }
            let mut text = Vec::new();
            match &value {
                Arg::Text(text_value) => inspect_string(&mut text, text_value, 2),
                _ => shown(&mut text, &value, true),
            }
            output.push(text);
            index += 1;
        }
        let remaining = length - index;
        let mut extra = false;
        if output.len() != max {
            if remaining > 0 {
                output.push(empty(remaining));
            }
        } else if remaining > 0 {
            let mut text = Vec::new();
            push(&mut text, &format!("... {remaining} more item{}", if remaining > 1 { "s" } else { "" }));
            output.push(text);
            extra = true;
        }
        // Grouped entries are right-aligned when the elements at the first indices (as many as
        // there are entries) are all numbers.
        let numbers = (0..output.len().min(length)).all(|position| matches!(element(position), Some(Arg::Number(_))));
        let measure = |entry: &[u16]| width(entry, normalize);
        Arg::Object(reduce(open, output, extra, numbers, &measure))
    }

    /// `getStringWidth`: ASCII control characters take no column; from the first other
    /// character on, ICU's column widths of the NFC form (`WIDTHS`).
    fn width(entry: &[u16], normalize: Normalize) -> usize {
        let mut columns = 0;
        for (index, &unit) in entry.iter().enumerate() {
            if unit >= 127 {
                let Some(normalize) = normalize else {
                    return columns + entry.len() - index;
                };
                let rest = normalize(&entry[index..], true, false).unwrap_or_else(|()| entry[index..].to_vec());
                return columns + wide_columns(&rest);
            }
            if unit >= 32 {
                columns += 1;
            }
        }
        columns
    }

    /// The columns of text that is not ASCII (`getStringWidth` through ICU): a sum over its code points.
    fn wide_columns(text: &[u16]) -> usize {
        ::core::char::decode_utf16(text.iter().copied())
            .map(|point| {
                let point = point.map_or(0xFFFD, u32::from);
                match WIDTHS.binary_search_by(|&(first, last, _)| {
                    if last < point {
                        ::core::cmp::Ordering::Less
                    } else if first > point {
                        ::core::cmp::Ordering::Greater
                    } else {
                        ::core::cmp::Ordering::Equal
                    }
                }) {
                    Ok(found) => usize::from(WIDTHS[found].2),
                    Err(_) => 1,
                }
            })
            .sum()
    }

    // @widths
    /// Generated by scripts/string-widths.mjs with Node v24.14.1; do not edit.
    /// `(first, last, columns)` of the code points that do not take one column, in order.
    const WIDTHS: &[(u32, u32, u8)] = &[
        (0x0, 0x1f, 0), (0x7f, 0x9f, 0), (0x300, 0x36f, 0), (0x483, 0x489, 0), (0x591, 0x5bd, 0), (0x5bf, 0x5bf, 0),
        (0x5c1, 0x5c2, 0), (0x5c4, 0x5c5, 0), (0x5c7, 0x5c7, 0), (0x600, 0x605, 0), (0x610, 0x61a, 0), (0x61c, 0x61c, 0),
        (0x64b, 0x65f, 0), (0x670, 0x670, 0), (0x6d6, 0x6dd, 0), (0x6df, 0x6e4, 0), (0x6e7, 0x6e8, 0), (0x6ea, 0x6ed, 0),
        (0x70f, 0x70f, 0), (0x711, 0x711, 0), (0x730, 0x74a, 0), (0x7a6, 0x7b0, 0), (0x7eb, 0x7f3, 0), (0x7fd, 0x7fd, 0),
        (0x816, 0x819, 0), (0x81b, 0x823, 0), (0x825, 0x827, 0), (0x829, 0x82d, 0), (0x859, 0x85b, 0), (0x890, 0x891, 0),
        (0x897, 0x89f, 0), (0x8ca, 0x902, 0), (0x93a, 0x93a, 0), (0x93c, 0x93c, 0), (0x941, 0x948, 0), (0x94d, 0x94d, 0),
        (0x951, 0x957, 0), (0x962, 0x963, 0), (0x981, 0x981, 0), (0x9bc, 0x9bc, 0), (0x9c1, 0x9c4, 0), (0x9cd, 0x9cd, 0),
        (0x9e2, 0x9e3, 0), (0x9fe, 0x9fe, 0), (0xa01, 0xa02, 0), (0xa3c, 0xa3c, 0), (0xa41, 0xa42, 0), (0xa47, 0xa48, 0),
        (0xa4b, 0xa4d, 0), (0xa51, 0xa51, 0), (0xa70, 0xa71, 0), (0xa75, 0xa75, 0), (0xa81, 0xa82, 0), (0xabc, 0xabc, 0),
        (0xac1, 0xac5, 0), (0xac7, 0xac8, 0), (0xacd, 0xacd, 0), (0xae2, 0xae3, 0), (0xafa, 0xaff, 0), (0xb01, 0xb01, 0),
        (0xb3c, 0xb3c, 0), (0xb3f, 0xb3f, 0), (0xb41, 0xb44, 0), (0xb4d, 0xb4d, 0), (0xb55, 0xb56, 0), (0xb62, 0xb63, 0),
        (0xb82, 0xb82, 0), (0xbc0, 0xbc0, 0), (0xbcd, 0xbcd, 0), (0xc00, 0xc00, 0), (0xc04, 0xc04, 0), (0xc3c, 0xc3c, 0),
        (0xc3e, 0xc40, 0), (0xc46, 0xc48, 0), (0xc4a, 0xc4d, 0), (0xc55, 0xc56, 0), (0xc62, 0xc63, 0), (0xc81, 0xc81, 0),
        (0xcbc, 0xcbc, 0), (0xcbf, 0xcbf, 0), (0xcc6, 0xcc6, 0), (0xccc, 0xccd, 0), (0xce2, 0xce3, 0), (0xd00, 0xd01, 0),
        (0xd3b, 0xd3c, 0), (0xd41, 0xd44, 0), (0xd4d, 0xd4d, 0), (0xd62, 0xd63, 0), (0xd81, 0xd81, 0), (0xdca, 0xdca, 0),
        (0xdd2, 0xdd4, 0), (0xdd6, 0xdd6, 0), (0xe31, 0xe31, 0), (0xe34, 0xe3a, 0), (0xe47, 0xe4e, 0), (0xeb1, 0xeb1, 0),
        (0xeb4, 0xebc, 0), (0xec8, 0xece, 0), (0xf18, 0xf19, 0), (0xf35, 0xf35, 0), (0xf37, 0xf37, 0), (0xf39, 0xf39, 0),
        (0xf71, 0xf7e, 0), (0xf80, 0xf84, 0), (0xf86, 0xf87, 0), (0xf8d, 0xf97, 0), (0xf99, 0xfbc, 0), (0xfc6, 0xfc6, 0),
        (0x102d, 0x1030, 0), (0x1032, 0x1037, 0), (0x1039, 0x103a, 0), (0x103d, 0x103e, 0), (0x1058, 0x1059, 0), (0x105e, 0x1060, 0),
        (0x1071, 0x1074, 0), (0x1082, 0x1082, 0), (0x1085, 0x1086, 0), (0x108d, 0x108d, 0), (0x109d, 0x109d, 0), (0x1100, 0x115f, 2),
        (0x135d, 0x135f, 0), (0x1712, 0x1714, 0), (0x1732, 0x1733, 0), (0x1752, 0x1753, 0), (0x1772, 0x1773, 0), (0x17b4, 0x17b5, 0),
        (0x17b7, 0x17bd, 0), (0x17c6, 0x17c6, 0), (0x17c9, 0x17d3, 0), (0x17dd, 0x17dd, 0), (0x180b, 0x180f, 0), (0x1885, 0x1886, 0),
        (0x18a9, 0x18a9, 0), (0x1920, 0x1922, 0), (0x1927, 0x1928, 0), (0x1932, 0x1932, 0), (0x1939, 0x193b, 0), (0x1a17, 0x1a18, 0),
        (0x1a1b, 0x1a1b, 0), (0x1a56, 0x1a56, 0), (0x1a58, 0x1a5e, 0), (0x1a60, 0x1a60, 0), (0x1a62, 0x1a62, 0), (0x1a65, 0x1a6c, 0),
        (0x1a73, 0x1a7c, 0), (0x1a7f, 0x1a7f, 0), (0x1ab0, 0x1add, 0), (0x1ae0, 0x1aeb, 0), (0x1b00, 0x1b03, 0), (0x1b34, 0x1b34, 0),
        (0x1b36, 0x1b3a, 0), (0x1b3c, 0x1b3c, 0), (0x1b42, 0x1b42, 0), (0x1b6b, 0x1b73, 0), (0x1b80, 0x1b81, 0), (0x1ba2, 0x1ba5, 0),
        (0x1ba8, 0x1ba9, 0), (0x1bab, 0x1bad, 0), (0x1be6, 0x1be6, 0), (0x1be8, 0x1be9, 0), (0x1bed, 0x1bed, 0), (0x1bef, 0x1bf1, 0),
        (0x1c2c, 0x1c33, 0), (0x1c36, 0x1c37, 0), (0x1cd0, 0x1cd2, 0), (0x1cd4, 0x1ce0, 0), (0x1ce2, 0x1ce8, 0), (0x1ced, 0x1ced, 0),
        (0x1cf4, 0x1cf4, 0), (0x1cf8, 0x1cf9, 0), (0x1dc0, 0x1dff, 0), (0x200b, 0x200f, 0), (0x202a, 0x202e, 0), (0x2060, 0x2064, 0),
        (0x2066, 0x206f, 0), (0x20d0, 0x20f0, 0), (0x231a, 0x231b, 2), (0x2329, 0x232a, 2), (0x23e9, 0x23ec, 2), (0x23f0, 0x23f0, 2),
        (0x23f3, 0x23f3, 2), (0x25fd, 0x25fe, 2), (0x2614, 0x2615, 2), (0x2630, 0x2637, 2), (0x2648, 0x2653, 2), (0x267f, 0x267f, 2),
        (0x268a, 0x268f, 2), (0x2693, 0x2693, 2), (0x26a1, 0x26a1, 2), (0x26aa, 0x26ab, 2), (0x26bd, 0x26be, 2), (0x26c4, 0x26c5, 2),
        (0x26ce, 0x26ce, 2), (0x26d4, 0x26d4, 2), (0x26ea, 0x26ea, 2), (0x26f2, 0x26f3, 2), (0x26f5, 0x26f5, 2), (0x26fa, 0x26fa, 2),
        (0x26fd, 0x26fd, 2), (0x2705, 0x2705, 2), (0x270a, 0x270b, 2), (0x2728, 0x2728, 2), (0x274c, 0x274c, 2), (0x274e, 0x274e, 2),
        (0x2753, 0x2755, 2), (0x2757, 0x2757, 2), (0x2795, 0x2797, 2), (0x27b0, 0x27b0, 2), (0x27bf, 0x27bf, 2), (0x2b1b, 0x2b1c, 2),
        (0x2b50, 0x2b50, 2), (0x2b55, 0x2b55, 2), (0x2cef, 0x2cf1, 0), (0x2d7f, 0x2d7f, 0), (0x2de0, 0x2dff, 0), (0x2e80, 0x2e99, 2),
        (0x2e9b, 0x2ef3, 2), (0x2f00, 0x2fd5, 2), (0x2ff0, 0x303e, 2), (0x3041, 0x3096, 2), (0x3099, 0x30ff, 2), (0x3105, 0x312f, 2),
        (0x3131, 0x318e, 2), (0x3190, 0x31e5, 2), (0x31ef, 0x321e, 2), (0x3220, 0x3247, 2), (0x3250, 0xa48c, 2), (0xa490, 0xa4c6, 2),
        (0xa66f, 0xa672, 0), (0xa674, 0xa67d, 0), (0xa69e, 0xa69f, 0), (0xa6f0, 0xa6f1, 0), (0xa802, 0xa802, 0), (0xa806, 0xa806, 0),
        (0xa80b, 0xa80b, 0), (0xa825, 0xa826, 0), (0xa82c, 0xa82c, 0), (0xa8c4, 0xa8c5, 0), (0xa8e0, 0xa8f1, 0), (0xa8ff, 0xa8ff, 0),
        (0xa926, 0xa92d, 0), (0xa947, 0xa951, 0), (0xa960, 0xa97c, 2), (0xa980, 0xa982, 0), (0xa9b3, 0xa9b3, 0), (0xa9b6, 0xa9b9, 0),
        (0xa9bc, 0xa9bd, 0), (0xa9e5, 0xa9e5, 0), (0xaa29, 0xaa2e, 0), (0xaa31, 0xaa32, 0), (0xaa35, 0xaa36, 0), (0xaa43, 0xaa43, 0),
        (0xaa4c, 0xaa4c, 0), (0xaa7c, 0xaa7c, 0), (0xaab0, 0xaab0, 0), (0xaab2, 0xaab4, 0), (0xaab7, 0xaab8, 0), (0xaabe, 0xaabf, 0),
        (0xaac1, 0xaac1, 0), (0xaaec, 0xaaed, 0), (0xaaf6, 0xaaf6, 0), (0xabe5, 0xabe5, 0), (0xabe8, 0xabe8, 0), (0xabed, 0xabed, 0),
        (0xac00, 0xd7a3, 2), (0xf900, 0xfaff, 2), (0xfb1e, 0xfb1e, 0), (0xfe00, 0xfe0f, 0), (0xfe10, 0xfe19, 2), (0xfe20, 0xfe2f, 0),
        (0xfe30, 0xfe52, 2), (0xfe54, 0xfe66, 2), (0xfe68, 0xfe6b, 2), (0xfeff, 0xfeff, 0), (0xff01, 0xff60, 2), (0xffe0, 0xffe6, 2),
        (0xfff9, 0xfffb, 0), (0x101fd, 0x101fd, 0), (0x102e0, 0x102e0, 0), (0x10376, 0x1037a, 0), (0x10a01, 0x10a03, 0), (0x10a05, 0x10a06, 0),
        (0x10a0c, 0x10a0f, 0), (0x10a38, 0x10a3a, 0), (0x10a3f, 0x10a3f, 0), (0x10ae5, 0x10ae6, 0), (0x10d24, 0x10d27, 0), (0x10d69, 0x10d6d, 0),
        (0x10eab, 0x10eac, 0), (0x10efa, 0x10eff, 0), (0x10f46, 0x10f50, 0), (0x10f82, 0x10f85, 0), (0x11001, 0x11001, 0), (0x11038, 0x11046, 0),
        (0x11070, 0x11070, 0), (0x11073, 0x11074, 0), (0x1107f, 0x11081, 0), (0x110b3, 0x110b6, 0), (0x110b9, 0x110ba, 0), (0x110bd, 0x110bd, 0),
        (0x110c2, 0x110c2, 0), (0x110cd, 0x110cd, 0), (0x11100, 0x11102, 0), (0x11127, 0x1112b, 0), (0x1112d, 0x11134, 0), (0x11173, 0x11173, 0),
        (0x11180, 0x11181, 0), (0x111b6, 0x111be, 0), (0x111c9, 0x111cc, 0), (0x111cf, 0x111cf, 0), (0x1122f, 0x11231, 0), (0x11234, 0x11234, 0),
        (0x11236, 0x11237, 0), (0x1123e, 0x1123e, 0), (0x11241, 0x11241, 0), (0x112df, 0x112df, 0), (0x112e3, 0x112ea, 0), (0x11300, 0x11301, 0),
        (0x1133b, 0x1133c, 0), (0x11340, 0x11340, 0), (0x11366, 0x1136c, 0), (0x11370, 0x11374, 0), (0x113bb, 0x113c0, 0), (0x113ce, 0x113ce, 0),
        (0x113d0, 0x113d0, 0), (0x113d2, 0x113d2, 0), (0x113e1, 0x113e2, 0), (0x11438, 0x1143f, 0), (0x11442, 0x11444, 0), (0x11446, 0x11446, 0),
        (0x1145e, 0x1145e, 0), (0x114b3, 0x114b8, 0), (0x114ba, 0x114ba, 0), (0x114bf, 0x114c0, 0), (0x114c2, 0x114c3, 0), (0x115b2, 0x115b5, 0),
        (0x115bc, 0x115bd, 0), (0x115bf, 0x115c0, 0), (0x115dc, 0x115dd, 0), (0x11633, 0x1163a, 0), (0x1163d, 0x1163d, 0), (0x1163f, 0x11640, 0),
        (0x116ab, 0x116ab, 0), (0x116ad, 0x116ad, 0), (0x116b0, 0x116b5, 0), (0x116b7, 0x116b7, 0), (0x1171d, 0x1171d, 0), (0x1171f, 0x1171f, 0),
        (0x11722, 0x11725, 0), (0x11727, 0x1172b, 0), (0x1182f, 0x11837, 0), (0x11839, 0x1183a, 0), (0x1193b, 0x1193c, 0), (0x1193e, 0x1193e, 0),
        (0x11943, 0x11943, 0), (0x119d4, 0x119d7, 0), (0x119da, 0x119db, 0), (0x119e0, 0x119e0, 0), (0x11a01, 0x11a0a, 0), (0x11a33, 0x11a38, 0),
        (0x11a3b, 0x11a3e, 0), (0x11a47, 0x11a47, 0), (0x11a51, 0x11a56, 0), (0x11a59, 0x11a5b, 0), (0x11a8a, 0x11a96, 0), (0x11a98, 0x11a99, 0),
        (0x11b60, 0x11b60, 0), (0x11b62, 0x11b64, 0), (0x11b66, 0x11b66, 0), (0x11c30, 0x11c36, 0), (0x11c38, 0x11c3d, 0), (0x11c3f, 0x11c3f, 0),
        (0x11c92, 0x11ca7, 0), (0x11caa, 0x11cb0, 0), (0x11cb2, 0x11cb3, 0), (0x11cb5, 0x11cb6, 0), (0x11d31, 0x11d36, 0), (0x11d3a, 0x11d3a, 0),
        (0x11d3c, 0x11d3d, 0), (0x11d3f, 0x11d45, 0), (0x11d47, 0x11d47, 0), (0x11d90, 0x11d91, 0), (0x11d95, 0x11d95, 0), (0x11d97, 0x11d97, 0),
        (0x11ef3, 0x11ef4, 0), (0x11f00, 0x11f01, 0), (0x11f36, 0x11f3a, 0), (0x11f40, 0x11f40, 0), (0x11f42, 0x11f42, 0), (0x11f5a, 0x11f5a, 0),
        (0x13430, 0x13440, 0), (0x13447, 0x13455, 0), (0x1611e, 0x16129, 0), (0x1612d, 0x1612f, 0), (0x16af0, 0x16af4, 0), (0x16b30, 0x16b36, 0),
        (0x16f4f, 0x16f4f, 0), (0x16f8f, 0x16f92, 0), (0x16fe0, 0x16fe4, 2), (0x16ff0, 0x16ff6, 2), (0x17000, 0x18cd5, 2), (0x18cff, 0x18d1e, 2),
        (0x18d80, 0x18df2, 2), (0x1aff0, 0x1aff3, 2), (0x1aff5, 0x1affb, 2), (0x1affd, 0x1affe, 2), (0x1b000, 0x1b122, 2), (0x1b132, 0x1b132, 2),
        (0x1b150, 0x1b152, 2), (0x1b155, 0x1b155, 2), (0x1b164, 0x1b167, 2), (0x1b170, 0x1b2fb, 2), (0x1bc9d, 0x1bc9e, 0), (0x1bca0, 0x1bca3, 0),
        (0x1cf00, 0x1cf2d, 0), (0x1cf30, 0x1cf46, 0), (0x1d167, 0x1d169, 0), (0x1d173, 0x1d182, 0), (0x1d185, 0x1d18b, 0), (0x1d1aa, 0x1d1ad, 0),
        (0x1d242, 0x1d244, 0), (0x1d300, 0x1d356, 2), (0x1d360, 0x1d376, 2), (0x1da00, 0x1da36, 0), (0x1da3b, 0x1da6c, 0), (0x1da75, 0x1da75, 0),
        (0x1da84, 0x1da84, 0), (0x1da9b, 0x1da9f, 0), (0x1daa1, 0x1daaf, 0), (0x1e000, 0x1e006, 0), (0x1e008, 0x1e018, 0), (0x1e01b, 0x1e021, 0),
        (0x1e023, 0x1e024, 0), (0x1e026, 0x1e02a, 0), (0x1e08f, 0x1e08f, 0), (0x1e130, 0x1e136, 0), (0x1e2ae, 0x1e2ae, 0), (0x1e2ec, 0x1e2ef, 0),
        (0x1e4ec, 0x1e4ef, 0), (0x1e5ee, 0x1e5ef, 0), (0x1e6e3, 0x1e6e3, 0), (0x1e6e6, 0x1e6e6, 0), (0x1e6ee, 0x1e6ef, 0), (0x1e6f5, 0x1e6f5, 0),
        (0x1e8d0, 0x1e8d6, 0), (0x1e944, 0x1e94a, 0), (0x1f004, 0x1f004, 2), (0x1f0cf, 0x1f0cf, 2), (0x1f18e, 0x1f18e, 2), (0x1f191, 0x1f19a, 2),
        (0x1f1e6, 0x1f202, 2), (0x1f210, 0x1f23b, 2), (0x1f240, 0x1f248, 2), (0x1f250, 0x1f251, 2), (0x1f260, 0x1f265, 2), (0x1f300, 0x1f320, 2),
        (0x1f32d, 0x1f335, 2), (0x1f337, 0x1f37c, 2), (0x1f37e, 0x1f393, 2), (0x1f3a0, 0x1f3ca, 2), (0x1f3cf, 0x1f3d3, 2), (0x1f3e0, 0x1f3f0, 2),
        (0x1f3f4, 0x1f3f4, 2), (0x1f3f8, 0x1f43e, 2), (0x1f440, 0x1f440, 2), (0x1f442, 0x1f4fc, 2), (0x1f4ff, 0x1f53d, 2), (0x1f54b, 0x1f54e, 2),
        (0x1f550, 0x1f567, 2), (0x1f57a, 0x1f57a, 2), (0x1f595, 0x1f596, 2), (0x1f5a4, 0x1f5a4, 2), (0x1f5fb, 0x1f64f, 2), (0x1f680, 0x1f6c5, 2),
        (0x1f6cc, 0x1f6cc, 2), (0x1f6d0, 0x1f6d2, 2), (0x1f6d5, 0x1f6d8, 2), (0x1f6dc, 0x1f6df, 2), (0x1f6eb, 0x1f6ec, 2), (0x1f6f4, 0x1f6fc, 2),
        (0x1f7e0, 0x1f7eb, 2), (0x1f7f0, 0x1f7f0, 2), (0x1f90c, 0x1f93a, 2), (0x1f93c, 0x1f945, 2), (0x1f947, 0x1f9ff, 2), (0x1fa70, 0x1fa7c, 2),
        (0x1fa80, 0x1fa8a, 2), (0x1fa8e, 0x1fac6, 2), (0x1fac8, 0x1fac8, 2), (0x1facd, 0x1fadc, 2), (0x1fadf, 0x1faea, 2), (0x1faef, 0x1faf8, 2),
        (0x20000, 0x2fffd, 2), (0x30000, 0x3fffd, 2), (0xe0001, 0xe0001, 0), (0xe0020, 0xe007f, 0), (0xe0100, 0xe01ef, 0),
    ];
    // @end-widths

    // @end-helper
    /// `reduceToSingleString` of a list's entries after `open` (`[` or `Uint8Array(n) [`) at
    /// the top level: grouped into columns when there are more than six entries (the last
    /// one, `... n more items`, when `extra`), else on one line when they fit.
    fn reduce(
        mut out: Vec<u16>,
        mut output: Vec<Vec<u16>>,
        extra: bool,
        numbers: bool,
        width: &dyn Fn(&[u16]) -> usize,
    ) -> Vec<u16> {
        if output.is_empty() {
            out.push(93);
            return out;
        }
        let brace = out.len();
        let entries = output.len();
        if entries > 6 {
            output = group_columns(output, extra, numbers, width);
        }
        if entries == output.len() {
            // `isBelowBreakLength`: every entry, the separators and the braces on one line.
            let start = output.len() + brace + 10;
            let mut total = output.len() + start;
            let fits = total + output.len() <= BREAK
                && output.iter().all(|entry| {
                    total += entry.len();
                    total <= BREAK
                });
            if fits && !output.iter().any(|entry| entry.contains(&10)) {
                out.push(32);
                for (index, entry) in output.iter().enumerate() {
                    if index > 0 {
                        push(&mut out, ", ");
                    }
                    out.extend_from_slice(entry);
                }
                push(&mut out, " ]");
                return out;
            }
        }
        for (index, entry) in output.iter().enumerate() {
            push(&mut out, if index == 0 { "\n  " } else { ",\n  " });
            out.extend_from_slice(entry);
        }
        push(&mut out, "\n]");
        out
    }

    /// Numbers as `util.inspect` shows them (`-0` keeps its sign).
    pub fn numbers(values: impl Iterator<Item = f64>) -> Vec<Vec<u16>> {
        values
            .map(|value| {
                let mut text = Vec::new();
                number(&mut text, value);
                text
            })
            .collect()
    }

    /// Bigints as `util.inspect` shows them: their decimal digits and `n`.
    pub fn bigints(values: impl Iterator<Item = Vec<u16>>) -> Vec<Vec<u16>> {
        values
            .map(|mut text| {
                text.push(110);
                text
            })
            .collect()
    }

    /// `groupArrayElements`: entries laid out in aligned columns when at least three fit
    /// side by side; the "more items" entry (when `extra`) stays on its own line. Entries are
    /// right-aligned when `numbers`, else left-aligned; `width` is an entry's columns.
    fn group_columns(output: Vec<Vec<u16>>, extra: bool, numbers: bool, width: &dyn Fn(&[u16]) -> usize) -> Vec<Vec<u16>> {
        let count = if extra { output.len() - 1 } else { output.len() };
        let lengths: Vec<usize> = output[..count].iter().map(|entry| width(entry)).collect();
        let total: usize = lengths.iter().map(|len| len + 2).sum();
        let max = lengths.iter().copied().max().unwrap_or(0);
        let actual = max + 2;
        if !(actual * 3 < BREAK && (total as f64 / actual as f64 > 5.0 || max <= 6)) {
            return output;
        }
        let bias = (actual as f64 - total as f64 / output.len() as f64).sqrt();
        let biased = (actual as f64 - 3.0 - bias).max(1.0);
        let columns = ((2.5 * biased * count as f64).sqrt() / biased)
            .round()
            .min((BREAK / actual) as f64)
            .min(12.0)
            .min(15.0) as usize;
        if columns <= 1 {
            return output;
        }
        let widths: Vec<usize> = (0..columns)
            .map(|column| {
                lengths
                    .iter()
                    .skip(column)
                    .step_by(columns)
                    .copied()
                    .max()
                    .unwrap_or(0)
                    + 2
            })
            .collect();
        let mut grouped = Vec::new();
        let mut row = 0;
        while row < count {
            let end = (row + columns).min(count);
            let mut line = Vec::new();
            for index in row..end {
                let mut cell = output[index].clone();
                let last = index + 1 == end;
                if !last {
                    cell.extend([44, 32]);
                } else if !numbers {
                    line.extend(cell);
                    break;
                }
                // `padStart`/`padEnd` to the column's width, counted in UTF-16 units.
                let target = (widths[index - row] + output[index].len()).saturating_sub(lengths[index] + if last { 2 } else { 0 });
                let padding = target.saturating_sub(cell.len());
                if numbers {
                    line.resize(line.len() + padding, 32);
                    line.extend(cell);
                } else {
                    line.extend(cell);
                    line.resize(line.len() + padding, 32);
                }
            }
            grouped.push(line);
            row += columns;
        }
        if extra {
            grouped.push(output[count].clone());
        }
        grouped
    }

    pub fn argument<T>(value: T, wrap: fn(T) -> Arg) -> Arg {
        wrap(value)
    }

    pub fn nullable<T>(value: Option<Option<T>>, wrap: fn(T) -> Arg) -> Arg {
        match value {
            Some(Some(value)) => wrap(value),
            Some(None) => Arg::Null,
            None => Arg::Undefined,
        }
    }

    /// An argument shown by `util.inspect` (a string not quoted where `util.format` joins it).
    fn shown(out: &mut Vec<u16>, value: &Arg, quoted: bool) {
        match value {
            Arg::Text(text) if quoted => inspect_text(out, text),
            Arg::Text(text) | Arg::Symbol(text) | Arg::Object(text) => out.extend_from_slice(text),
            Arg::Number(n) => number(out, *n),
            Arg::Bool(b) => push(out, if *b { "true" } else { "false" }),
            Arg::Null => push(out, "null"),
            Arg::Undefined => push(out, "undefined"),
        }
    }

    fn numeric(value: &Arg, specifier: u16) -> f64 {
        if specifier == 100 {
            return match value {
                Arg::Text(text) => super::__tsr_text_ops::to_number(text),
                Arg::Number(n) => *n,
                Arg::Bool(b) => f64::from(*b),
                Arg::Null => 0.0,
                Arg::Undefined | Arg::Symbol(_) | Arg::Object(_) => f64::NAN,
            };
        }
        // parseInt and parseFloat convert numbers to strings first. This
        // removes the sign of -0 and may produce exponential notation.
        let digits;
        let text = match value {
            Arg::Text(text) => text,
            Arg::Number(n) => {
                digits = super::__tsr_int_ops::number_text(*n);
                &digits
            }
            _ => return f64::NAN,
        };
        if specifier == 105 {
            super::__tsr_text_ops::parse_int(text, 0.0)
        } else {
            super::__tsr_text_ops::parse_float(text)
        }
    }

    /// `util.format(first, ...rest)`.
    fn format(args: &[Arg]) -> Vec<u16> {
        let mut out = Vec::new();
        let Some((Arg::Text(first), rest)) = args.split_first() else {
            for (index, value) in args.iter().enumerate() {
                if index > 0 {
                    out.push(32);
                }
                shown(&mut out, value, false);
            }
            return out;
        };
        if rest.is_empty() {
            return first.to_vec();
        }
        let mut used = 0;
        let mut last = 0;
        let mut index = 0;
        while index + 1 < first.len() {
            if first[index] == 37 {
                index += 1;
                let next = first[index];
                if used < rest.len() {
                    let mut text = Vec::new();
                    let value = &rest[used];
                    match next {
                        // 's'
                        115 => shown(&mut text, value, false),
                        // 'j': JSON.stringify (`undefined` gives undefined, shown as such)
                        106 => match value {
                            Arg::Symbol(_) => push(&mut text, "undefined"),
                            Arg::Text(value) => super::__tsr_text_ops::json_quote(&mut text, value),
                            Arg::Number(n) if !n.is_finite() => push(&mut text, "null"),
                            Arg::Number(n) => text.extend(super::__tsr_int_ops::number_text(*n)),
                            _ => shown(&mut text, value, false),
                        },
                        // 'd', 'i', 'f'
                        100 | 105 | 102 => number(&mut text, numeric(value, next)),
                        // 'O', 'o'
                        79 | 111 => shown(&mut text, value, true),
                        // 'c': CSS, not shown
                        99 => {}
                        // '%'
                        37 => {
                            out.extend_from_slice(&first[last..index]);
                            last = index + 1;
                            index += 1;
                            continue;
                        }
                        _ => {
                            index += 1;
                            continue;
                        }
                    }
                    used += 1;
                    if last != index - 1 {
                        out.extend_from_slice(&first[last..index - 1]);
                    }
                    out.extend(text);
                    last = index + 1;
                } else if next == 37 {
                    out.extend_from_slice(&first[last..index]);
                    last = index + 1;
                }
            }
            index += 1;
        }
        if last != 0 {
            if last < first.len() {
                out.extend_from_slice(&first[last..]);
            }
        } else {
            out.extend_from_slice(first);
        }
        for value in &rest[used..] {
            out.push(32);
            shown(&mut out, value, false);
        }
        out
    }

    ::std::thread_local! {
        static INDENT: ::std::cell::Cell<usize> = const { ::std::cell::Cell::new(0) };
    }

    fn line(text: Vec<u16>) -> Vec<u8> {
        let text = ::std::string::String::from_utf16_lossy(&text);
        let indent = INDENT.get();
        if indent == 0 {
            let mut line = text.into_bytes();
            line.push(b'\n');
            return line;
        }
        // A trailing newline starts an empty line which also gets a prefix.
        let prefix = " ".repeat(indent);
        let mut line = Vec::new();
        for part in text.split('\n') {
            line.extend_from_slice(prefix.as_bytes());
            line.extend_from_slice(part.as_bytes());
            line.push(b'\n');
        }
        line
    }

    pub fn group(args: &[Arg]) {
        if !args.is_empty() {
            log(args);
        }
        INDENT.set(INDENT.get() + 2);
    }

    pub fn group_end(_: &[Arg]) {
        INDENT.set(INDENT.get().saturating_sub(2));
    }

    /// `util.format(...)`: the text `console.log` writes.
    pub fn format_text(args: &[Arg]) -> Vec<u16> {
        format(args)
    }

    /// `util.inspect(value)` of a primitive: the text `console.dir` writes.
    pub fn inspected(args: &[Arg]) -> Vec<u16> {
        let mut text = Vec::new();
        shown(&mut text, args.first().unwrap_or(&Arg::Undefined), true);
        text
    }

    pub fn dir(args: &[Arg]) {
        let mut text = Vec::new();
        shown(&mut text, args.first().unwrap_or(&Arg::Undefined), true);
        write_output(text);
    }

    /// `console.log(...)`: a line on standard output.
    pub fn log(args: &[Arg]) {
        write_output(format(args));
    }

    fn write_output(text: Vec<u16>) {
        // `wasm32` has no standard output: the line goes to the host console.
        #[cfg(target_arch = "wasm32")]
        super::__tsr_js::write_line(&line(text), false);
        #[cfg(not(target_arch = "wasm32"))]
        {
            let mut stdout = ::std::io::stdout().lock();
            let _ = stdout.write_all(&line(text));
            let _ = stdout.flush();
        }
    }

    /// `console.error(...)`: a line on standard error.
    pub fn error(args: &[Arg]) {
        write_error(format(args));
    }

    // A leading spread can be empty. Only the fully expanded list tells
    // us which argument is the condition.
    pub fn assert_spread(args: &[Arg]) {
        let condition = match args.first() {
            Some(Arg::Bool(value)) => *value,
            Some(Arg::Number(value)) => *value != 0.0 && !value.is_nan(),
            Some(Arg::Text(value)) => !value.is_empty(),
            Some(Arg::Symbol(_)) => true,
            _ => false,
        };
        assert(condition, args.get(1..).unwrap_or_default());
    }

    pub fn assert(condition: bool, args: &[Arg]) {
        if condition {
            return;
        }
        let mut text = Vec::new();
        push(&mut text, "Assertion failed");
        match args.first() {
            Some(Arg::Text(_)) => push(&mut text, ": "),
            Some(_) => text.push(32),
            None => {}
        }
        text.extend(format(args));
        write_error(text);
    }

    fn write_error(text: Vec<u16>) {
        #[cfg(target_arch = "wasm32")]
        super::__tsr_js::write_line(&line(text), true);
        #[cfg(not(target_arch = "wasm32"))]
        let _ = ::std::io::stderr().lock().write_all(&line(text));
    }

    static COUNTS: ::std::sync::OnceLock<
        ::std::sync::Mutex<::std::collections::HashMap<Vec<u16>, u64>>,
    > = ::std::sync::OnceLock::new();
    static TIMERS: ::std::sync::OnceLock<
        ::std::sync::Mutex<::std::collections::HashMap<Vec<u16>, ::std::time::Instant>>,
    > = ::std::sync::OnceLock::new();

    pub fn count(label: &[u16]) {
        let map = COUNTS.get_or_init(|| ::std::sync::Mutex::new(::std::collections::HashMap::new()));
        let mut guard = map.lock().unwrap_or_else(::std::sync::PoisonError::into_inner);
        let entry = guard.entry(label.to_vec()).or_insert(0);
        *entry += 1;
        let value = *entry;
        drop(guard);
        let mut text = label.to_vec();
        push(&mut text, &format!(": {value}"));
        write_output(text);
    }

    pub fn count_reset(label: &[u16]) {
        let map = COUNTS.get_or_init(|| ::std::sync::Mutex::new(::std::collections::HashMap::new()));
        let mut guard = map.lock().unwrap_or_else(::std::sync::PoisonError::into_inner);
        let existed = guard.remove(label).is_some();
        drop(guard);
        if !existed {
            let mut text = Vec::new();
            push(&mut text, "Count for '");
            text.extend_from_slice(label);
            push(&mut text, "' does not exist");
            write_error(text);
        }
    }

    pub fn time(label: &[u16]) {
        let map = TIMERS.get_or_init(|| ::std::sync::Mutex::new(::std::collections::HashMap::new()));
        let mut guard = map.lock().unwrap_or_else(::std::sync::PoisonError::into_inner);
        if guard.contains_key(label) {
            drop(guard);
            let mut text = Vec::new();
            push(&mut text, "Warning: Label '");
            text.extend_from_slice(label);
            push(&mut text, "' already exists for console.time()");
            write_error(text);
        } else {
            guard.insert(label.to_vec(), ::std::time::Instant::now());
        }
    }

    pub fn time_log(label: &[u16], args: &[Arg]) {
        let map = TIMERS.get_or_init(|| ::std::sync::Mutex::new(::std::collections::HashMap::new()));
        let guard = map.lock().unwrap_or_else(::std::sync::PoisonError::into_inner);
        let elapsed = guard.get(label).map(|start| start.elapsed().as_secs_f64() * 1000.0);
        drop(guard);
        let Some(ms) = elapsed else {
            let mut text = Vec::new();
            push(&mut text, "Warning: No such label '");
            text.extend_from_slice(label);
            push(&mut text, "' for console.timeLog()");
            write_error(text);
            return;
        };
        let mut text = label.to_vec();
        push(&mut text, &format!(": {ms:.3}ms"));
        if !args.is_empty() {
            text.push(32);
            text.extend(format(args));
        }
        write_output(text);
    }

    pub fn time_end(label: &[u16]) {
        let map = TIMERS.get_or_init(|| ::std::sync::Mutex::new(::std::collections::HashMap::new()));
        let mut guard = map.lock().unwrap_or_else(::std::sync::PoisonError::into_inner);
        let elapsed = guard.remove(label).map(|start| start.elapsed().as_secs_f64() * 1000.0);
        drop(guard);
        let Some(ms) = elapsed else {
            let mut text = Vec::new();
            push(&mut text, "Warning: No such label '");
            text.extend_from_slice(label);
            push(&mut text, "' for console.timeEnd()");
            write_error(text);
            return;
        };
        let mut text = label.to_vec();
        push(&mut text, &format!(": {ms:.3}ms"));
        write_output(text);
    }
}
