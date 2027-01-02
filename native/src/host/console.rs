/// Console output and `node:util`'s `format` and `inspect`, embedded in generated code that
/// uses them (see docs/language/host-apis.md).
///
/// The line is Node.js's `util.format` of the arguments: with more than one argument, the
/// `%s`, `%d`, `%i`, `%f`, `%j`, `%o`, `%O`, `%c` and `%%` specifiers of a first string take
/// the next arguments, and the rest follow, separated by spaces (other values shown by
/// `util.inspect`). Values are `Value` trees the generated code builds from compiled values;
/// `inspect` is a port of Node.js's `lib/internal/util/inspect.js` (MIT) for them: line
/// breaking, `compact` grouping (entries measured in columns as ICU measures them), depth,
/// circular references, holes, `sorted` and `showHidden`. Std only; the number and JSON
/// conversions (and NFC, when text is measured) are the compiled program's own.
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

    /// A value `util.inspect` shows, built by generated code from a compiled value (see
    /// `Emitter::inspect_value`). Console arguments are values too: only a string in the first
    /// position is a format string.
    pub enum Value {
        Undefined,
        Null,
        Bool(bool),
        Number(f64),
        Text(Vec<u16>),
        /// A bigint: its decimal digits, with its sign.
        BigInt(Vec<u16>),
        /// A symbol, as `Symbol.prototype.toString` writes it (`Symbol(description)`).
        Symbol(Vec<u16>),
        /// A `Date`: its time value and ISO string (`None` for an invalid date).
        Date(f64, Option<Vec<u16>>),
        /// An array: its elements, where `Hole` is a missing one (an array with holes).
        Array(Vec<Value>),
        /// A hole of an array (only an element of `Array`), shown in `<n empty items>`.
        Hole,
        /// A plain property of an array (`a[-1] = x`): only after the elements of `Array`.
        Keyed(Vec<u16>, ::std::boxed::Box<Value>),
        /// A typed array: its constructor's name, element size in bytes and elements (numbers
        /// or bigints).
        Typed(&'static str, usize, Vec<Value>),
        Object(Object),
        /// An object of a class extending Date: its time, ISO string (`None` when invalid) and
        /// own properties.
        Dated(::std::boxed::Box<(f64, Option<Vec<u16>>, Value)>),
        Map(Vec<(Value, Value)>),
        Set(Vec<Value>),
        /// An object already open on the path from the inspected value to here (its `id`).
        Circular(usize),
        /// A class without own enumerable properties, as `getClassBase` writes it
        /// (`[class Dog extends Animal]`).
        Class(&'static str),
        /// An Error (see `formatError`).
        Error(::std::boxed::Box<Failure>),
    }

    /// The elements and the plain properties of an `Array`.
    fn split_keyed(items: &[Value]) -> (&[Value], &[Value]) {
        let keyed = items.iter().rev().take_while(|item| matches!(item, Value::Keyed(..))).count();
        items.split_at(items.len() - keyed)
    }

    /// The frame a compiled program shows where Node.js lists the frames of the stack.
    pub const FRAME: &str = "    at <compiled>";

    /// An Error: its identity, stack, name, constructor and own properties.
    pub struct Failure {
        /// Its address, which a circular reference names (0 for none).
        pub id: usize,
        /// `error.stack`: the header and frames.
        pub stack: Vec<u16>,
        pub name: Vec<u16>,
        /// The name of its constructor.
        pub class: ::std::borrow::Cow<'static, str>,
        /// The own properties `util.inspect` lists, in order: key, value and whether the
        /// property is not enumerable (shown in brackets).
        pub fields: Vec<(::std::borrow::Cow<'static, [u16]>, Value, bool)>,
    }

    /// Console arguments: the values `util.format` takes.
    pub type Arg = Value;

    /// A plain object or a class instance.
    pub struct Object {
        /// The address of a class instance (an object with identity), else 0.
        pub id: usize,
        /// The class, or `None` for a plain object.
        pub class: Option<&'static str>,
        /// Own enumerable properties in JavaScript's order: key and value.
        pub fields: Vec<(::std::borrow::Cow<'static, [u16]>, Value)>,
        /// The accessors of the class's prototypes (`showHidden` shows them): name and kind
        /// (1 a getter, 2 a setter, 3 both), nearest prototype first.
        pub accessors: &'static [(&'static str, u8)],
    }

    /// The options of `util.inspect` compiled code supports.
    #[derive(Clone, Copy)]
    pub struct Options {
        /// `Infinity` for `null`.
        pub depth: f64,
        /// `compact` as a number (`false` is 0); see `compact_all`.
        pub compact: f64,
        /// `compact: true`.
        pub compact_all: bool,
        pub break_length: f64,
        pub sorted: bool,
        pub show_hidden: bool,
        /// `Infinity` for `null`.
        pub max_array_length: f64,
        /// `Infinity` for `null`.
        pub max_string_length: f64,
    }

    /// `inspectDefaultOptions`.
    pub const DEFAULTS: Options = Options {
        depth: 2.0,
        compact: 3.0,
        compact_all: false,
        break_length: 80.0,
        sorted: false,
        show_hidden: false,
        max_array_length: 100.0,
        max_string_length: 10_000.0,
    };

    /// The options Node.js prints an uncaught thrown value with (depth 5).
    pub const UNCAUGHT: Options = Options {
        depth: 5.0,
        ..DEFAULTS
    };

    #[derive(Clone, Copy, PartialEq)]
    enum Extras {
        Object,
        Array,
    }

    /// `inspect`'s context: the options, the current indentation, the objects open on the
    /// path (`seen`) and those a circular reference named (`circular`, numbered from 1).
    struct Ctx {
        o: Options,
        indentation: usize,
        seen: Vec<usize>,
        circular: Vec<usize>,
        current_depth: usize,
    }

    /// `util.inspect(value, options)`.
    pub fn inspect(value: &Value, options: Options) -> Vec<u16> {
        let mut ctx = Ctx {
            o: options,
            indentation: 0,
            seen: Vec::new(),
            circular: Vec::new(),
            current_depth: 0,
        };
        ctx.format_value(value, 0, false)
    }

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn spaces(count: usize) -> Vec<u16> {
        ::std::vec![32; count]
    }

    fn join(output: &[Vec<u16>], separator: &[u16]) -> Vec<u16> {
        let mut out = Vec::new();
        for (index, entry) in output.iter().enumerate() {
            if index > 0 {
                out.extend_from_slice(separator);
            }
            out.extend_from_slice(entry);
        }
        out
    }

    fn remaining_text(remaining: usize) -> Vec<u16> {
        units(&format!(
            "... {remaining} more item{}",
            if remaining > 1 { "s" } else { "" }
        ))
    }

    /// `keyStrRegExp`: `/^[a-zA-Z_][a-zA-Z_0-9]*$/`.
    fn plain_key(key: &[u16]) -> bool {
        let letter = |unit: u16| unit == 95 || (65..=90).contains(&unit) || (97..=122).contains(&unit);
        key.first().is_some_and(|&first| letter(first))
            && key.iter().all(|&unit| letter(unit) || (48..=57).contains(&unit))
    }

    /// The columns a string takes (`getStringWidth` without removing control characters):
    /// ASCII control characters take none; from the first other character on, ICU's column
    /// widths of the NFC form (`WIDTHS`).
    fn width(text: &[u16]) -> usize {
        let mut columns = 0;
        for (index, &unit) in text.iter().enumerate() {
            if unit >= 127 {
                return columns + wide_columns(&nfc(&text[index..]));
            }
            if unit >= 32 {
                columns += 1;
            }
        }
        columns
    }

    /// The NFC form of `text`. The program carries normalization (and the `WIDTHS` table)
    /// only when an inspected array may hold text that is not ASCII; otherwise no text
    /// measured here has a character that normalization or the table would change.
    fn nfc(text: &[u16]) -> ::std::borrow::Cow<'_, [u16]> {
        // @helper host_console_widths
        if let Ok(text) = super::__tsr_normalize::checked(text, true, false) {
            return ::std::borrow::Cow::Owned(text);
        }
        // @end-helper
        ::std::borrow::Cow::Borrowed(text)
    }

    /// The columns of text that is not ASCII (`getStringWidth` through ICU): a sum over its
    /// code points.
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
        // @helper host_console_widths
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
        // @end-helper
    ];
    // @end-widths

    impl Ctx {
        fn compact_lines(&self) -> bool {
            !self.o.compact_all
        }

        fn array_limit(&self, length: usize) -> usize {
            let limit = self.o.max_array_length.max(0.0);
            if limit >= length as f64 { length } else { limit as usize }
        }

        /// `formatValue`.
        fn format_value(&mut self, value: &Value, recurse: usize, typed_array: bool) -> Vec<u16> {
            let mut out = Vec::new();
            match value {
                Value::Undefined | Value::Hole | Value::Keyed(..) => push(&mut out, "undefined"),
                Value::Null => push(&mut out, "null"),
                Value::Bool(value) => push(&mut out, if *value { "true" } else { "false" }),
                Value::Number(value) => number(&mut out, *value),
                Value::BigInt(digits) => {
                    out.extend_from_slice(digits);
                    out.push(110);
                }
                Value::Symbol(text) => out.extend_from_slice(text),
                Value::Class(text) => push(&mut out, text),
                Value::Error(_) => out = self.format_raw(value, recurse, typed_array),
                Value::Text(text) => out = self.format_string(text),
                Value::Circular(id) => {
                    let index = match self.circular.iter().position(|known| known == id) {
                        Some(position) => position + 1,
                        None => {
                            self.circular.push(*id);
                            self.circular.len()
                        }
                    };
                    push(&mut out, &format!("[Circular *{index}]"));
                }
                _ => out = self.format_raw(value, recurse, typed_array),
            }
            out
        }

        /// `formatPrimitive` of a string: quoted, cut after `maxStringLength` characters, and
        /// split after its line breaks when longer than the room left on the line.
        fn format_string(&self, text: &[u16]) -> Vec<u16> {
            let limit = self.o.max_string_length.max(0.0);
            let (text, more) = if text.len() as f64 > limit {
                let keep = limit as usize;
                (&text[..keep], text.len() - keep)
            } else {
                (text, 0)
            };
            let mut out = Vec::new();
            if self.compact_lines()
                && text.len() > 16
                && text.len() as f64 > self.o.break_length - self.indentation as f64 - 4.0
            {
                let mut joint = units(" +\n");
                joint.extend(spaces(self.indentation + 2));
                let mut start = 0;
                for (index, &unit) in text.iter().enumerate() {
                    if unit == 10 || index + 1 == text.len() {
                        if start > 0 {
                            out.extend_from_slice(&joint);
                        }
                        escape(&mut out, &text[start..=index]);
                        start = index + 1;
                    }
                }
            } else {
                escape(&mut out, text);
            }
            if more > 0 {
                push(
                    &mut out,
                    &format!(
                        "... {more} more character{}",
                        if more > 1 { "s" } else { "" }
                    ),
                );
            }
            out
        }

        /// `formatError`: the stack (with the constructor's name where the name does not show
        /// it, and in brackets where it has no frames), indented like the value it is in.
        fn format_error(&self, failure: &Failure) -> Vec<u16> {
            let mut stack = failure.stack.clone();
            let name = &failure.name;
            let class = units(&failure.class);
            let error = units("Error");
            // `improveStack`.
            if name.ends_with(&error)
                && stack.starts_with(name)
                && matches!(stack.get(name.len()), None | Some(58 | 10))
                && *name != class
            {
                let mut improved = class.clone();
                let contains = class.windows(name.len()).any(|part| part == name.as_slice());
                if !contains {
                    push(&mut improved, " [");
                    improved.extend_from_slice(name);
                    improved.push(93);
                }
                improved.extend_from_slice(&stack[name.len()..]);
                stack = improved;
            }
            let frames = units("\n    at");
            if !stack.windows(frames.len()).any(|part| part == frames.as_slice()) {
                stack.insert(0, 91);
                stack.push(93);
            }
            if self.indentation != 0 {
                let indentation = spaces(self.indentation);
                let mut indented = Vec::with_capacity(stack.len());
                for unit in stack {
                    indented.push(unit);
                    if unit == 10 {
                        indented.extend_from_slice(&indentation);
                    }
                }
                stack = indented;
            }
            stack
        }

        /// `formatProperty` of an object's own property (`hidden` for one that is not
        /// enumerable, shown in brackets).
        fn format_property(&mut self, key: &[u16], value: &Value, recurse: usize, hidden: bool) -> Vec<u16> {
            let diff = if self.o.compact_all { 3 } else { 2 };
            self.indentation += diff;
            let text = self.format_value(value, recurse, false);
            let mut extra = units(" ");
            if diff == 3 && self.o.break_length < width(&text) as f64 {
                extra = units("\n");
                extra.extend(spaces(self.indentation));
            }
            self.indentation -= diff;
            self.named(key, hidden, &extra, text)
        }

        /// `name:extra value`, the name as `formatProperty` writes it.
        fn named(&self, key: &[u16], hidden: bool, extra: &[u16], text: Vec<u16>) -> Vec<u16> {
            let mut name = Vec::new();
            if plain_key(key) {
                if key == units("__proto__").as_slice() {
                    push(&mut name, "['__proto__']");
                } else {
                    name.extend_from_slice(key);
                }
            } else {
                escape(&mut name, key);
            }
            let mut out = Vec::new();
            if hidden {
                out.push(91);
                out.extend(name);
                out.push(93);
            } else {
                out.extend(name);
            }
            out.push(58);
            out.extend_from_slice(extra);
            out.extend(text);
            out
        }

        /// `formatRaw`: an object, array, map, set, typed array or date.
        fn format_raw(&mut self, value: &Value, mut recurse: usize, typed_array: bool) -> Vec<u16> {
            let o = self.o;
            let within = recurse as f64 <= o.depth;
            let mut base = Vec::new();
            let (date, value) = match value {
                Value::Dated(dated) => (Some(&dated.1), &dated.2),
                _ => (None, value),
            };
            let (name, mut open, close, extras): (Vec<u16>, Vec<u16>, &str, Extras) = match value {
                Value::Array(items) => {
                    if items.is_empty() && !o.show_hidden {
                        return units("[]");
                    }
                    (units("Array"), units("["), "]", Extras::Array)
                }
                Value::Typed(name, _, items) => {
                    let mut open = units(&format!("{name}({}) [", items.len()));
                    if items.is_empty() && !o.show_hidden {
                        open.push(93);
                        return open;
                    }
                    (units(name), open, "]", Extras::Array)
                }
                Value::Set(items) => {
                    let mut open = units(&format!("Set({}) {{", items.len()));
                    if items.is_empty() {
                        open.push(125);
                        return open;
                    }
                    (units("Set"), open, "}", Extras::Object)
                }
                Value::Map(entries) => {
                    let mut open = units(&format!("Map({}) {{", entries.len()));
                    if entries.is_empty() {
                        open.push(125);
                        return open;
                    }
                    (units("Map"), open, "}", Extras::Object)
                }
                Value::Object(object) => {
                    let name = units(object.class.unwrap_or("Object"));
                    let shown = o.show_hidden && within && !object.accessors.is_empty();
                    let open = match object.class {
                        Some(class) => units(&format!("{class} {{")),
                        None => units("{"),
                    };
                    if let Some(iso) = date {
                        // A Date's text comes before its own properties.
                        let mut text = units(&format!("{} ", object.class.unwrap_or("Date")));
                        text.extend(iso.clone().unwrap_or_else(|| units("Invalid Date")));
                        if object.fields.is_empty() && !shown {
                            return text;
                        }
                        base = text;
                        (name, units("{"), "}", Extras::Object)
                    } else if object.fields.is_empty() && !shown {
                        let mut out = open;
                        out.push(125);
                        return out;
                    } else {
                        (name, open, "}", Extras::Object)
                    }
                }
                Value::Date(_, iso) => {
                    return iso.clone().unwrap_or_else(|| units("Invalid Date"));
                }
                Value::Error(failure) => {
                    base = self.format_error(failure);
                    // `formatError`'s text is the whole value when it lists no properties.
                    if failure.fields.is_empty() {
                        return base;
                    }
                    (units(&failure.class), units("{"), "}", Extras::Object)
                }
                _ => return self.format_value(value, recurse, typed_array),
            };
            if !within {
                let mut out = Vec::from([91]);
                out.extend(name);
                out.push(93);
                return out;
            }
            recurse += 1;
            let id = match value {
                Value::Object(object) => object.id,
                Value::Error(failure) => failure.id,
                _ => 0,
            };
            self.seen.push(id);
            self.current_depth = recurse;
            let mut output = Vec::new();
            let mut keys = 0;
            match value {
                Value::Array(items) => {
                    // `formatArray` and `formatSpecialArray`: a run of holes is one entry, and
                    // holes count toward `maxArrayLength` as entries.
                    let (items, named) = split_keyed(items);
                    let max = self.array_limit(items.len());
                    let empty = |count: usize| {
                        units(&format!(
                            "<{count} empty item{}>",
                            if count > 1 { "s" } else { "" }
                        ))
                    };
                    // The index after the last element or hole shown.
                    let mut index = 0;
                    for (position, item) in items.iter().enumerate() {
                        if output.len() >= max {
                            break;
                        }
                        if matches!(item, Value::Hole) {
                            continue;
                        }
                        if position != index {
                            output.push(empty(position - index));
                            index = position;
                            if output.len() == max {
                                break;
                            }
                        }
                        self.indentation += 2;
                        let text = self.format_value(item, recurse, false);
                        self.indentation -= 2;
                        output.push(text);
                        index += 1;
                    }
                    let remaining = items.len() - index;
                    if output.len() != max {
                        if remaining > 0 {
                            output.push(empty(remaining));
                        }
                    } else if remaining > 0 {
                        output.push(remaining_text(remaining));
                    }
                    if o.show_hidden {
                        keys = 1;
                        let length = Value::Number(items.len() as f64);
                        let text = self.format_property(&units("length"), &length, recurse, true);
                        output.push(text);
                    }
                    keys += named.len();
                    for item in named {
                        if let Value::Keyed(key, item) = item {
                            let text = self.format_property(key, item, recurse, false);
                            output.push(text);
                        }
                    }
                }
                Value::Typed(_, size, items) => {
                    let shown = self.array_limit(items.len());
                    for item in &items[..shown] {
                        output.push(self.format_value(item, recurse, false));
                    }
                    if items.len() > shown {
                        output.push(remaining_text(items.len() - shown));
                    }
                    if o.show_hidden {
                        let length = items.len() as f64;
                        let bytes = length * *size as f64;
                        for (key, number) in [
                            ("BYTES_PER_ELEMENT", *size as f64),
                            ("length", length),
                            ("byteLength", bytes),
                            ("byteOffset", 0.0),
                        ] {
                            self.indentation += 2;
                            let text = self.format_value(&Value::Number(number), recurse, true);
                            self.indentation -= 2;
                            output.push(self.named(&units(key), true, &units(" "), text));
                        }
                        let mut buffer = units("ArrayBuffer { [byteLength]: ");
                        number(&mut buffer, bytes);
                        push(&mut buffer, " }");
                        output.push(self.named(&units("buffer"), true, &units(" "), buffer));
                    }
                }
                Value::Set(items) => {
                    let shown = self.array_limit(items.len());
                    self.indentation += 2;
                    for item in &items[..shown] {
                        let text = self.format_value(item, recurse, false);
                        output.push(text);
                    }
                    if items.len() > shown {
                        output.push(remaining_text(items.len() - shown));
                    }
                    self.indentation -= 2;
                }
                Value::Map(entries) => {
                    let shown = self.array_limit(entries.len());
                    self.indentation += 2;
                    for (key, item) in &entries[..shown] {
                        let mut text = self.format_value(key, recurse, false);
                        push(&mut text, " => ");
                        text.extend(self.format_value(item, recurse, false));
                        output.push(text);
                    }
                    if entries.len() > shown {
                        output.push(remaining_text(entries.len() - shown));
                    }
                    self.indentation -= 2;
                }
                Value::Object(object) => {
                    keys = object.fields.len();
                    for (key, item) in &object.fields {
                        let text = self.format_property(key, item, recurse, false);
                        output.push(text);
                    }
                    if o.show_hidden && !object.accessors.is_empty() {
                        for (key, kind) in object.accessors {
                            let label = match kind {
                                1 => "[Getter]",
                                2 => "[Setter]",
                                _ => "[Getter/Setter]",
                            };
                            output.push(self.named(&units(key), true, &units(" "), units(label)));
                        }
                    }
                }
                Value::Error(failure) => {
                    keys = failure.fields.len();
                    for (key, item, hidden) in &failure.fields {
                        self.indentation += if o.compact_all { 3 } else { 2 };
                        let text = self.format_value(item, recurse, false);
                        let mut extra = units(" ");
                        if o.compact_all && o.break_length < width(&text) as f64 {
                            extra = units("\n");
                            extra.extend(spaces(self.indentation));
                        }
                        self.indentation -= if o.compact_all { 3 } else { 2 };
                        output.push(self.named(key, *hidden, &extra, text));
                    }
                }
                _ => {}
            }
            if id != 0
                && let Some(position) = self.circular.iter().position(|known| *known == id)
            {
                let reference = units(&format!("<ref *{}>", position + 1));
                if o.compact_all {
                    let mut braced = reference;
                    braced.push(32);
                    braced.extend(open);
                    open = braced;
                } else if base.is_empty() {
                    base = reference;
                } else {
                    let mut joined = reference;
                    joined.push(32);
                    joined.extend(base);
                    base = joined;
                }
            }
            self.seen.pop();
            if o.sorted {
                if extras == Extras::Object {
                    output.sort();
                } else if keys > 1 {
                    let start = output.len() - keys;
                    output[start..].sort();
                }
            }
            let numeric = |index: usize| match value {
                Value::Array(items) => {
                    matches!(items.get(index), Some(Value::Number(_) | Value::BigInt(_)))
                }
                Value::Typed(_, _, items) => index < items.len(),
                _ => false,
            };
            self.reduce_to_single_string(output, &base, (&open, &units(close)), extras, recurse, &numeric)
        }

        /// `isBelowBreakLength`.
        fn below_break_length(&self, output: &[Vec<u16>], start: usize, base: &[u16]) -> bool {
            let mut total = output.len() + start;
            if (total + output.len()) as f64 > self.o.break_length {
                return false;
            }
            for entry in output {
                total += entry.len();
                if total as f64 > self.o.break_length {
                    return false;
                }
            }
            base.is_empty() || !base.contains(&10)
        }

        /// `reduceToSingleString`.
        fn reduce_to_single_string(
            &self,
            mut output: Vec<Vec<u16>>,
            base: &[u16],
            braces: (&[u16], &[u16]),
            extras: Extras,
            recurse: usize,
            numeric: &dyn Fn(usize) -> bool,
        ) -> Vec<u16> {
            let (open, close) = braces;
            let mut out = Vec::new();
            if !self.o.compact_all {
                if self.o.compact >= 1.0 {
                    let entries = output.len();
                    let frame = units(FRAME.trim_start());
                    let traced = output.iter().any(|entry| entry.windows(frame.len()).any(|part| part == frame.as_slice()));
                    if extras == Extras::Array && entries > 6 && !traced {
                        output = self.group_array_elements(output, numeric);
                    }
                    if (self.current_depth.saturating_sub(recurse) as f64) < self.o.compact && entries == output.len() {
                        let start = output.len() + self.indentation + open.len() + base.len() + 10;
                        if self.below_break_length(&output, start, base) {
                            let joined = join(&output, &units(", "));
                            if !joined.contains(&10) {
                                if !base.is_empty() {
                                    out.extend_from_slice(base);
                                    out.push(32);
                                }
                                out.extend_from_slice(open);
                                out.push(32);
                                out.extend(joined);
                                out.push(32);
                                out.extend_from_slice(close);
                                return out;
                            }
                        }
                    }
                }
                let mut indentation = units("\n");
                indentation.extend(spaces(self.indentation));
                if !base.is_empty() {
                    out.extend_from_slice(base);
                    out.push(32);
                }
                out.extend_from_slice(open);
                out.extend_from_slice(&indentation);
                push(&mut out, "  ");
                let mut separator = units(",");
                separator.extend_from_slice(&indentation);
                push(&mut separator, "  ");
                out.extend(join(&output, &separator));
                out.extend_from_slice(&indentation);
                out.extend_from_slice(close);
                return out;
            }
            if self.below_break_length(&output, 0, base) {
                out.extend_from_slice(open);
                if !base.is_empty() {
                    out.push(32);
                    out.extend_from_slice(base);
                }
                out.push(32);
                out.extend(join(&output, &units(", ")));
                out.push(32);
                out.extend_from_slice(close);
                return out;
            }
            let indentation = spaces(self.indentation);
            out.extend_from_slice(open);
            if base.is_empty() && open.len() == 1 {
                out.push(32);
            } else {
                if !base.is_empty() {
                    out.push(32);
                    out.extend_from_slice(base);
                }
                out.push(10);
                out.extend_from_slice(&indentation);
                push(&mut out, "  ");
            }
            let mut separator = units(",\n");
            separator.extend_from_slice(&indentation);
            push(&mut separator, "  ");
            out.extend(join(&output, &separator));
            out.push(32);
            out.extend_from_slice(close);
            out
        }

        /// `groupArrayElements`: entries in aligned columns when at least three fit side by
        /// side; numbers and bigints are right-aligned, others left-aligned.
        fn group_array_elements(&self, output: Vec<Vec<u16>>, numeric: &dyn Fn(usize) -> bool) -> Vec<Vec<u16>> {
            let mut total = 0;
            let mut max = 0;
            let mut length = output.len();
            if self.o.max_array_length < output.len() as f64 {
                // The "... more items" entry is not grouped.
                length -= 1;
            }
            let separator = 2;
            let lengths: Vec<usize> = output[..length].iter().map(|entry| width(entry)).collect();
            for &len in &lengths {
                total += len + separator;
                max = max.max(len);
            }
            let actual = max + separator;
            let breaks = self.o.break_length;
            let fits = ((actual * 3 + self.indentation) as f64) < breaks;
            if !fits || !(total as f64 / actual as f64 > 5.0 || max <= 6) {
                return output;
            }
            let bias = (actual as f64 - total as f64 / output.len() as f64).sqrt();
            let biased = (actual as f64 - 3.0 - bias).max(1.0);
            let columns = ((2.5 * biased * length as f64).sqrt() / biased)
                .round()
                .min(((breaks - self.indentation as f64) / actual as f64).floor())
                .min(self.o.compact * 4.0)
                .min(15.0);
            if columns <= 1.0 {
                return output;
            }
            let columns = columns as usize;
            let widths: Vec<usize> = (0..columns)
                .map(|column| {
                    lengths.iter().skip(column).step_by(columns).copied().max().unwrap_or(0) + separator
                })
                .collect();
            let start = (0..output.len()).all(numeric);
            let pad = |text: &[u16], width: usize, start: bool| -> Vec<u16> {
                let mut out = Vec::new();
                let fill = width.saturating_sub(text.len());
                if start {
                    out.extend(spaces(fill));
                    out.extend_from_slice(text);
                } else {
                    out.extend_from_slice(text);
                    out.extend(spaces(fill));
                }
                out
            };
            let mut grouped = Vec::new();
            let mut row = 0;
            while row < length {
                let end = (row + columns).min(length);
                let mut line = Vec::new();
                for index in row..end - 1 {
                    let mut cell = output[index].clone();
                    push(&mut cell, ", ");
                    let padding = widths[index - row] + output[index].len() - lengths[index];
                    line.extend(pad(&cell, padding, start));
                }
                let last = end - 1;
                if start {
                    let padding = (widths[last - row] + output[last].len()).saturating_sub(lengths[last] + separator);
                    line.extend(pad(&output[last], padding, true));
                } else {
                    line.extend_from_slice(&output[last]);
                }
                grouped.push(line);
                row += columns;
            }
            if length < output.len() {
                grouped.push(output[length].clone());
            }
            grouped
        }
    }

    // @helper console_dynamic
    /// A dynamically typed value as `util.inspect` shows it. `path` holds the addresses of the
    /// objects open around it; `error` shows an error it holds.
    pub fn dynamic_value(
        value: &super::__tsr_dyn::Value,
        path: &mut Vec<usize>,
        error: &mut dyn FnMut(&super::__tsr_error::Error, &mut Vec<usize>) -> Value,
    ) -> Value {
        use super::__tsr_dyn::Value as Dynamic;
        match value {
            Dynamic::Undefined => Value::Undefined,
            Dynamic::Null => Value::Null,
            Dynamic::Bool(value) => Value::Bool(*value),
            Dynamic::Number(value) => Value::Number(*value),
            Dynamic::Text(value) => Value::Text(value.clone()),
            Dynamic::Reason(reason) => error(reason, path),
            Dynamic::Function(_) => panic!("printing a function value is unsupported"),
            Dynamic::Host(object) => *object
                .shown(path)
                .and_then(|shown| shown.downcast::<Value>().ok())
                .expect("printing this object held by a dynamic value is unsupported"),
            Dynamic::Array(_) | Dynamic::Object(_) => {
                let id = value.identity() as usize;
                let is_array = matches!(value, Dynamic::Array(_));
                if path.contains(&id) {
                    assert!(!is_array, "printing an array that holds itself is unsupported");
                    return Value::Circular(id);
                }
                let length = value.shown_length().expect(
                    "printing an array with named properties, or symbol keys, is unsupported",
                );
                path.push(id);
                let entries = value.entries().unwrap_or_default();
                let shown = if is_array {
                    let mut items: Vec<Value> = (0..length).map(|_| Value::Hole).collect();
                    for (key, item) in entries {
                        let at = ::std::string::String::from_utf16_lossy(&key);
                        if let Some(slot) = at.parse::<usize>().ok().and_then(|at| items.get_mut(at))
                        {
                            *slot = dynamic_value(&item, path, error);
                        }
                    }
                    Value::Array(items)
                } else {
                    Value::Object(Object {
                        id,
                        class: value.is_bare().then_some("[Object: null prototype]"),
                        fields: entries
                            .into_iter()
                            .map(|(key, item)| (key.into(), dynamic_value(&item, path, error)))
                            .collect(),
                        accessors: &[],
                    })
                };
                path.pop();
                shown
            }
        }
    }
    // @end-helper

    // @helper console_errors
    /// A primitive rejection reason as the value it is.
    pub fn reason_value(error: &super::__tsr_error::Error) -> Value {
        use super::__tsr_error::Primitive;
        match error.reason() {
            Some(Primitive::Undefined) => Value::Undefined,
            Some(Primitive::Null) => Value::Null,
            Some(Primitive::Boolean(value)) => Value::Bool(*value),
            Some(Primitive::Number(value)) => Value::Number(*value),
            Some(Primitive::BigInt) => Value::BigInt(error.message.clone()),
            Some(Primitive::Symbol(_)) => Value::Symbol(error.message.clone()),
            _ => Value::Text(error.message.clone()),
        }
    }

    /// An error a built-in constructor or Node.js made, as `util.inspect` shows it: its own
    /// properties (Node.js's `code`, `errno`, ...), the ones the program added (`added`), then
    /// `cause` and an AggregateError's `errors`, which `nested` shows.
    pub fn builtin_error(
        error: &super::__tsr_error::Error,
        added: Vec<(Vec<u16>, Value)>,
        nested: &mut dyn FnMut(&super::__tsr_error::Error) -> Value,
    ) -> Value {
        use ::std::borrow::Cow;
        fn property(value: &super::__tsr_error::Property) -> Value {
            use super::__tsr_error::Property;
            match value {
                Property::Text(text) => Value::Text(text.clone()),
                Property::Number(number) => Value::Number(*number),
                Property::Bool(value) => Value::Bool(*value),
                Property::Null => Value::Null,
                Property::Undefined => Value::Undefined,
                Property::BigInt(digits) => Value::BigInt(digits.clone()),
                Property::Object(entries) => Value::Object(Object {
                    id: 0,
                    class: None,
                    fields: entries.iter().map(|(key, value)| (units(key).into(), property(value))).collect(),
                    accessors: &[],
                }),
            }
        }
        let stack = error.stack();
        let name = error.name();
        let mut fields: Vec<(Cow<'static, [u16]>, Value, bool)> = error
            .own_properties()
            .iter()
            .map(|(key, value)| (units(key).into(), property(value), false))
            .collect();
        for (key, value) in added {
            // `formatError` leaves out a name or message the stack already shows. The message the
            // constructor was given is not enumerable.
            if (key == units("name") || key == units("message"))
                && match &value {
                    Value::Text(text) => stack.windows(text.len().max(1)).any(|part| part == text.as_slice()) || text.is_empty(),
                    _ => false,
                }
            {
                continue;
            }
            if key == units("message") && !error.message.is_empty() {
                continue;
            }
            match fields.iter_mut().find(|(name, _, _)| name.as_ref() == key.as_slice()) {
                Some(field) => field.1 = value,
                None => fields.push((key.into(), value, false)),
            }
        }
        if let Some(cause) = error.cause.as_deref() {
            fields.push((units("cause").into(), nested(cause), true));
        }
        if error.name == units("AggregateError")
            && error.is_builtin()
            && let Some(errors) = error.errors.as_deref()
        {
            let items = errors.iter().map(nested).collect();
            fields.push((units("errors").into(), Value::Array(items), true));
        }
        let class = if error.is_dom_exception() {
            Cow::Borrowed("DOMException")
        } else {
            Cow::Owned(::std::string::String::from_utf16_lossy(&error.name))
        };
        Value::Error(::std::boxed::Box::new(Failure { id: error.address(), stack, name, class, fields }))
    }
    // @end-helper

    /// `JSON.stringify(value)` (`%j`): `None` for a circular structure (`[Circular]`), else
    /// the text, or `undefined` when nothing is written.
    fn json(value: &Value) -> Option<Vec<u16>> {
        let mut out = Vec::new();
        match json_write(value, &mut out) {
            Err(()) => None,
            Ok(true) => Some(out),
            Ok(false) => Some(units("undefined")),
        }
    }

    /// Writes `value` as JSON: whether it wrote anything (`undefined` and symbols write
    /// nothing), or `Err` for a circular structure.
    fn json_write(value: &Value, out: &mut Vec<u16>) -> Result<bool, ()> {
        match value {
            Value::Undefined | Value::Hole | Value::Keyed(..) | Value::Symbol(_) | Value::Class(_) => return Ok(false),
            Value::Null => push(out, "null"),
            Value::Bool(value) => push(out, if *value { "true" } else { "false" }),
            Value::Number(n) if n.is_finite() => out.extend(super::__tsr_int_ops::number_text(*n)),
            Value::Number(_) => push(out, "null"),
            Value::Text(text) => super::__tsr_text_ops::json_quote(out, text),
            // The front end rejects bigints where `%j` may write them (JSON.stringify throws).
            Value::BigInt(digits) => out.extend_from_slice(digits),
            Value::Date(_, Some(iso)) => super::__tsr_text_ops::json_quote(out, iso),
            Value::Date(_, None) => push(out, "null"),
            Value::Dated(dated) => match &dated.1 {
                Some(iso) => super::__tsr_text_ops::json_quote(out, iso),
                None => push(out, "null"),
            },
            Value::Array(items) => {
                out.push(91);
                for (index, item) in split_keyed(items).0.iter().enumerate() {
                    if index > 0 {
                        out.push(44);
                    }
                    if !json_write(item, out)? {
                        push(out, "null");
                    }
                }
                out.push(93);
            }
            Value::Typed(_, _, items) => {
                out.push(123);
                for (index, item) in items.iter().enumerate() {
                    if index > 0 {
                        out.push(44);
                    }
                    super::__tsr_text_ops::json_quote(out, &units(&index.to_string()));
                    out.push(58);
                    json_write(item, out)?;
                }
                out.push(125);
            }
            Value::Object(object) => {
                out.push(123);
                let mut first = true;
                for (key, item) in &object.fields {
                    let mark = out.len();
                    if !first {
                        out.push(44);
                    }
                    super::__tsr_text_ops::json_quote(out, key);
                    out.push(58);
                    if json_write(item, out)? {
                        first = false;
                    } else {
                        out.truncate(mark);
                    }
                }
                out.push(125);
            }
            Value::Map(_) | Value::Set(_) => push(out, "{}"),
            // The front end rejects errors where `%j` may write them.
            Value::Error(_) => push(out, "{}"),
            Value::Circular(_) => return Err(()),
        }
        Ok(true)
    }

    /// `String(value)` of an object `%d`, `%i` and `%f` convert (an array's elements joined
    /// by commas); `None` for a date, whose string depends on the time zone.
    fn string_of(value: &Value) -> Option<Vec<u16>> {
        Some(match value {
            Value::Undefined | Value::Hole | Value::Keyed(..) => units("undefined"),
            Value::Null => units("null"),
            Value::Bool(value) => units(if *value { "true" } else { "false" }),
            Value::Number(n) => super::__tsr_int_ops::number_text(*n),
            Value::Text(text) | Value::BigInt(text) | Value::Symbol(text) => text.clone(),
            // A class's string is its source text (the front end rejects it).
            Value::Date(..) | Value::Dated(_) | Value::Class(_) => return None,
            Value::Array(items) | Value::Typed(_, _, items) => {
                let mut out = Vec::new();
                for (index, item) in split_keyed(items).0.iter().enumerate() {
                    if index > 0 {
                        out.push(44);
                    }
                    if !matches!(item, Value::Undefined | Value::Null | Value::Hole) {
                        out.extend(string_of(item)?);
                    }
                }
                out
            }
            // (An object without a prototype has no string.)
            Value::Object(object) if object.class == Some("[Object: null prototype]") => return None,
            Value::Object(_) | Value::Circular(_) => units("[object Object]"),
            Value::Map(_) => units("[object Map]"),
            Value::Set(_) => units("[object Set]"),
            // `Error.prototype.toString`: the stack's first line.
            Value::Error(failure) => failure.stack.split(|&unit| unit == 10).next().unwrap_or_default().to_vec(),
        })
    }

    /// A typed array console argument: its constructor's name and elements.
    pub fn typed(name: &'static str, items: Vec<Value>) -> Value {
        let size = match name {
            "Int8Array" | "Uint8Array" | "Uint8ClampedArray" => 1,
            "Int16Array" | "Uint16Array" | "Float16Array" => 2,
            "Int32Array" | "Uint32Array" | "Float32Array" => 4,
            _ => 8,
        };
        Value::Typed(name, size, items)
    }

    /// Numbers as elements of an inspected value.
    pub fn numbers(values: impl Iterator<Item = f64>) -> Vec<Value> {
        values.map(Value::Number).collect()
    }

    /// Bigints (their decimal digits) as elements of an inspected value.
    pub fn bigints(values: impl Iterator<Item = Vec<u16>>) -> Vec<Value> {
        values.map(Value::BigInt).collect()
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

    /// An argument `util.format` joins: a string as it is, other values as `util.inspect`
    /// shows them with `options`.
    fn shown(out: &mut Vec<u16>, value: &Arg, options: Options) {
        match value {
            Arg::Text(text) => out.extend_from_slice(text),
            _ => out.extend(inspect(value, options)),
        }
    }

    /// `%d`, `%i` (`parseInt`) and `%f` (`parseFloat`) of an argument.
    fn numeric(value: &Arg, specifier: u16) -> f64 {
        match value {
            Arg::Symbol(_) => return f64::NAN,
            Arg::Date(time, _) => return if specifier == 100 { *time } else { f64::NAN },
            Arg::Dated(dated) => return if specifier == 100 { dated.0 } else { f64::NAN },
            // `%f`: parseFloat of the digits (`%d` and `%i` show the bigint).
            Arg::BigInt(digits) => return super::__tsr_text_ops::parse_float(digits),
            _ => {}
        }
        if specifier == 100 {
            return match value {
                Arg::Text(text) => super::__tsr_text_ops::to_number(text),
                Arg::Number(n) => *n,
                Arg::Bool(b) => f64::from(*b),
                Arg::Null => 0.0,
                Arg::Undefined => f64::NAN,
                _ => string_of(value).map_or(f64::NAN, |text| super::__tsr_text_ops::to_number(&text)),
            };
        }
        // parseInt and parseFloat convert numbers to strings first. This
        // removes the sign of -0 and may produce exponential notation.
        let Some(text) = string_of(value) else {
            return f64::NAN;
        };
        if specifier == 105 {
            super::__tsr_text_ops::parse_int(&text, 0.0)
        } else {
            super::__tsr_text_ops::parse_float(&text)
        }
    }

    /// Whether `value` is, or holds, an Error.
    fn holds_error(value: &Value) -> bool {
        match value {
            Value::Error(_) => true,
            Value::Keyed(_, item) => holds_error(item),
            Value::Array(items) | Value::Set(items) => items.iter().any(holds_error),
            Value::Map(entries) => entries
                .iter()
                .any(|(key, value)| holds_error(key) || holds_error(value)),
            Value::Object(object) => object.fields.iter().any(|(_, value)| holds_error(value)),
            _ => false,
        }
    }

    /// Whether `value` is, or holds, a bigint.
    fn holds_bigint(value: &Value) -> bool {
        match value {
            Value::BigInt(_) => true,
            Value::Keyed(_, item) => holds_bigint(item),
            Value::Array(items) => items.iter().any(holds_bigint),
            Value::Object(object) => object.fields.iter().any(|(_, value)| holds_bigint(value)),
            _ => false,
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
                shown(&mut out, value, DEFAULTS);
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
                    // The front end refuses these where the format string is a constant;
                    // otherwise they are refused here.
                    assert!(
                        !matches!(next, 106 | 111) || !holds_error(value),
                        "%j and %o of an Error are unsupported"
                    );
                    assert!(
                        next != 106 || !holds_bigint(value),
                        "TypeError: Do not know how to serialize a BigInt"
                    );
                    match next {
                        // 's': numbers and bigints as `formatNumber` writes them, objects
                        // inspected to depth 0, other values as `String` converts them.
                        115 => match value {
                            Arg::Text(text_value) => text.extend_from_slice(text_value),
                            // A typed array's `toString` is not a global's (`hasBuiltInToString`).
                            Arg::Typed(..) => text.extend(string_of(value).unwrap_or_default()),
                            Arg::Array(_)
                            | Arg::Error(_)
                            | Arg::Object(_)
                            | Arg::Map(_)
                            | Arg::Set(_)
                            | Arg::Date(..)
                            | Arg::Dated(_)
                            | Arg::Circular(_) => text.extend(inspect(
                                value,
                                Options {
                                    depth: 0.0,
                                    compact: 3.0,
                                    compact_all: false,
                                    ..DEFAULTS
                                },
                            )),
                            _ => text.extend(inspect(value, DEFAULTS)),
                        },
                        // 'j': JSON.stringify (`undefined` gives undefined, shown as such)
                        106 => match json(value) {
                            Some(json) => text.extend(json),
                            None => push(&mut text, "[Circular]"),
                        },
                        // 'd', 'i', 'f'
                        100 | 105 | 102 => match value {
                            Arg::BigInt(digits) if next != 102 => {
                                text.extend_from_slice(digits);
                                text.push(110);
                            }
                            _ => number(&mut text, numeric(value, next)),
                        },
                        // 'O'
                        79 => text.extend(inspect(value, DEFAULTS)),
                        // 'o'
                        111 => text.extend(inspect(
                            value,
                            Options {
                                show_hidden: true,
                                depth: 4.0,
                                ..DEFAULTS
                            },
                        )),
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
            shown(&mut out, value, DEFAULTS);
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

    /// `util.inspect(value)`: the text `console.dir` writes.
    pub fn inspected(args: &[Arg]) -> Vec<u16> {
        inspect(args.first().unwrap_or(&Arg::Undefined), DEFAULTS)
    }

    /// `util.inspect(value, options)`.
    pub fn inspected_with(value: &Arg, options: Options) -> Vec<u16> {
        inspect(value, options)
    }

    pub fn dir(args: &[Arg]) {
        write_output(inspect(args.first().unwrap_or(&Arg::Undefined), DEFAULTS));
    }

    /// `console.dir(value, options)`.
    pub fn dir_with(value: &Arg, options: Options) {
        write_output(inspect(value, options));
    }

    /// A column of a table: the text of each row's cell.
    type Cells = Vec<Option<Vec<u16>>>;

    /// `console.table(data, properties)` (Node.js's `lib/internal/console/constructor.js` and
    /// `cli_table.js`): a row for each element or property of `data`, a column for each property
    /// of the rows; a value that is no object is logged as it is.
    pub fn table<C: AsRef<[Vec<u16>]>>(data: &Arg, properties: Option<C>) {
        let properties = properties.as_ref().map(AsRef::as_ref);
        let index = |count: usize| (0..count).map(|at| units(&at.to_string())).collect::<Vec<_>>();
        let mut head = ::std::vec![units("(index)")];
        let mut columns: Vec<Cells> = Vec::new();
        match data {
            Value::Map(entries) => {
                head = ::std::vec![units("(iteration index)"), units("Key"), units("Values")];
                columns.push(index(entries.len()).into_iter().map(Some).collect());
                columns.push(entries.iter().map(|(key, _)| Some(cell(key))).collect());
                columns.push(entries.iter().map(|(_, value)| Some(cell(value))).collect());
            }
            Value::Set(items) => {
                head = ::std::vec![units("(iteration index)"), units("Values")];
                columns.push(index(items.len()).into_iter().map(Some).collect());
                columns.push(items.iter().map(|item| Some(cell(item))).collect());
            }
            Value::Array(_) | Value::Object(_) | Value::Typed(..) | Value::Date(..) | Value::Dated(_) | Value::Error(_) | Value::Class(_) => {
                let rows = table_entries(data);
                let mut keys: Vec<(Vec<u16>, Cells)> = Vec::new();
                let mut values: Cells = ::std::vec![None; rows.len()];
                let mut primitives = false;
                for (row, (_, item)) in rows.iter().enumerate() {
                    let primitive = !table_object(item);
                    if properties.is_none() && primitive {
                        primitives = true;
                        values[row] = Some(cell(item));
                        continue;
                    }
                    let own = if primitive { Vec::new() } else { table_entries(item) };
                    let names = match properties {
                        Some(properties) => properties.to_vec(),
                        None => own.iter().map(|(key, _)| key.clone()).collect(),
                    };
                    for name in names {
                        let at = match keys.iter().position(|(key, _)| *key == name) {
                            Some(at) => at,
                            None => {
                                keys.push((name.clone(), ::std::vec![None; rows.len()]));
                                keys.len() - 1
                            }
                        };
                        let text = match own.iter().find(|(key, _)| *key == name) {
                            Some((_, value)) => cell(value),
                            None if matches!(item, Value::Array(_) | Value::Typed(..)) && name == units("length") => {
                                units(&table_length(item).to_string())
                            }
                            None => Vec::new(),
                        };
                        keys[at].1[row] = Some(text);
                    }
                }
                // The columns in the order of an object's keys: array indices first, by number.
                keys.sort_by_key(|(key, _)| table_index(key).map_or((1, 0), |at| (0, at)));
                for (key, column) in keys {
                    head.push(key);
                    columns.push(column);
                }
                if primitives {
                    head.push(units("Values"));
                    columns.push(values);
                }
                columns.insert(0, rows.iter().map(|(key, _)| Some(key.clone())).collect());
            }
            _ => return log(::core::slice::from_ref(data)),
        }
        let mut widths: Vec<usize> = head.iter().map(|name| width(name)).collect();
        for (at, column) in columns.iter().enumerate() {
            for text in column.iter().flatten() {
                widths[at] = widths[at].max(width(text));
            }
        }
        let divider = |left: &str, middle: &str, right: &str| {
            let bars: Vec<Vec<u16>> = widths.iter().map(|&wide| units(&"\u{2500}".repeat(wide + 2))).collect();
            [units(left), join(&bars, &units(middle)), units(right)].concat()
        };
        let row = |cells: &[&[u16]]| {
            let mut out = units("\u{2502}");
            for (at, text) in cells.iter().enumerate() {
                out.push(32);
                out.extend_from_slice(text);
                out.extend(spaces(widths[at] - width(text) + 1));
                out.extend(units("\u{2502}"));
            }
            out
        };
        let heading: Vec<&[u16]> = head.iter().map(Vec::as_slice).collect();
        let mut lines = ::std::vec![
            divider("\u{250c}", "\u{252c}", "\u{2510}"),
            row(&heading),
            divider("\u{251c}", "\u{253c}", "\u{2524}"),
        ];
        for at in 0..columns.first().map_or(0, Vec::len) {
            let cells: Vec<&[u16]> =
                columns.iter().map(|column| column[at].as_deref().unwrap_or_default()).collect();
            lines.push(row(&cells));
        }
        lines.push(divider("\u{2514}", "\u{2534}", "\u{2518}"));
        write_output(join(&lines, &[10]));
    }

    /// Whether `typeof` gives a value of a table row as an object.
    fn table_object(value: &Value) -> bool {
        matches!(
            value,
            Value::Array(_) | Value::Object(_) | Value::Typed(..) | Value::Date(..) | Value::Dated(_) | Value::Error(_)
                | Value::Map(_) | Value::Set(_) | Value::Class(_) | Value::Circular(_)
        )
    }

    fn table_length(value: &Value) -> usize {
        match value {
            Value::Array(items) | Value::Typed(_, _, items) => split_keyed(items).0.len(),
            _ => 0,
        }
    }

    /// The number of a key that is an array index.
    fn table_index(key: &[u16]) -> Option<u32> {
        let text = String::from_utf16(key).ok()?;
        text.parse::<u32>().ok().filter(|&at| at != u32::MAX && at.to_string() == text)
    }

    /// `Object.keys` of an object with their values.
    fn table_entries(value: &Value) -> Vec<(Vec<u16>, &Value)> {
        match value {
            Value::Array(items) | Value::Typed(_, _, items) => items
                .iter()
                .enumerate()
                .filter(|(_, item)| !matches!(item, Value::Hole))
                .map(|(at, item)| match item {
                    Value::Keyed(key, item) => (key.clone(), &**item),
                    _ => (units(&at.to_string()), item),
                })
                .collect(),
            Value::Object(object) => object.fields.iter().map(|(key, item)| (key.to_vec(), item)).collect(),
            Value::Error(failure) => failure
                .fields
                .iter()
                .filter(|(_, _, hidden)| !hidden)
                .map(|(key, item, _)| (key.to_vec(), item))
                .collect(),
            Value::Circular(_) => panic!("console.table of an object holding itself is unsupported"),
            _ => Vec::new(),
        }
    }

    /// A value as a cell of a table shows it: `util.inspect` on one line, three array elements,
    /// and no depth for an object of more than two properties.
    fn cell(value: &Value) -> Vec<u16> {
        let wide = !matches!(value, Value::Array(_)) && table_object(value) && table_entries(value).len() > 2;
        inspect(
            value,
            Options {
                depth: if wide { -1.0 } else { 0.0 },
                max_array_length: 3.0,
                break_length: f64::INFINITY,
                ..DEFAULTS
            },
        )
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
            Some(Arg::BigInt(digits)) => digits.as_slice() != [48],
            Some(
                Arg::Array(_)
                | Arg::Typed(..)
                | Arg::Object(_)
                | Arg::Map(_)
                | Arg::Set(_)
                | Arg::Date(..)
                | Arg::Dated(_)
                | Arg::Circular(_)
                | Arg::Class(_)
                | Arg::Error(_),
            ) => true,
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
