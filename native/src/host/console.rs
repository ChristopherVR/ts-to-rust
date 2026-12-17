/// Console output and `node:util`'s `format` and `inspect`, embedded in generated code that
/// uses them (see docs/language/host-apis.md).
///
/// The line is Node.js's `util.format` of the arguments: with more than one argument, the
/// `%s`, `%d`, `%i`, `%f`, `%j`, `%o`, `%O`, `%c` and `%%` specifiers of a first string take
/// the next arguments, and the rest follow, separated by spaces (other values shown by
/// `util.inspect`). Values are `Value` trees the generated code builds from compiled values;
/// `inspect` is a port of Node.js's `lib/internal/util/inspect.js` (MIT) for them: line
/// breaking, `compact` grouping, depth, circular references, `sorted` and `showHidden`. Std
/// only; the number and JSON conversions are the compiled program's own.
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
        Array(Vec<Value>),
        /// A typed array: its constructor's name, element size in bytes and elements (numbers
        /// or bigints).
        Typed(&'static str, usize, Vec<Value>),
        Object(Object),
        Map(Vec<(Value, Value)>),
        Set(Vec<Value>),
        /// An object already open on the path from the inspected value to here (its `id`).
        Circular(usize),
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
    /// ASCII control characters take none; past the first non-ASCII character, full-width
    /// characters take two and zero-width ones none.
    fn width(text: &[u16]) -> usize {
        let mut total = 0;
        for (index, &unit) in text.iter().enumerate() {
            if unit >= 127 {
                for point in ::core::char::decode_utf16(text[index..].iter().copied()) {
                    let code = point.map_or(0xFFFD, u32::from);
                    if full_width(code) {
                        total += 2;
                    } else if !zero_width(code) {
                        total += 1;
                    }
                }
                break;
            }
            if unit >= 32 {
                total += 1;
            }
        }
        total
    }

    fn full_width(code: u32) -> bool {
        code >= 0x1100
            && (code <= 0x115f
                || code == 0x2329
                || code == 0x232a
                || (0x2e80..=0x3247).contains(&code) && code != 0x303f
                || (0x3250..=0x4dbf).contains(&code)
                || (0x4e00..=0xa4c6).contains(&code)
                || (0xa960..=0xa97c).contains(&code)
                || (0xac00..=0xd7a3).contains(&code)
                || (0xf900..=0xfaff).contains(&code)
                || (0xfe10..=0xfe19).contains(&code)
                || (0xfe30..=0xfe6b).contains(&code)
                || (0xff01..=0xff60).contains(&code)
                || (0xffe0..=0xffe6).contains(&code)
                || (0x1b000..=0x1b001).contains(&code)
                || (0x1f200..=0x1f251).contains(&code)
                || (0x1f300..=0x1f64f).contains(&code)
                || (0x20000..=0x3fffd).contains(&code))
    }

    fn zero_width(code: u32) -> bool {
        code <= 0x1F
            || (0x7F..=0x9F).contains(&code)
            || (0x300..=0x36F).contains(&code)
            || (0x200B..=0x200F).contains(&code)
            || (0x20D0..=0x20FF).contains(&code)
            || (0xFE00..=0xFE0F).contains(&code)
            || (0xFE20..=0xFE2F).contains(&code)
            || (0xE0100..=0xE01EF).contains(&code)
    }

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
                Value::Undefined => push(&mut out, "undefined"),
                Value::Null => push(&mut out, "null"),
                Value::Bool(value) => push(&mut out, if *value { "true" } else { "false" }),
                Value::Number(value) => number(&mut out, *value),
                Value::BigInt(digits) => {
                    out.extend_from_slice(digits);
                    out.push(110);
                }
                Value::Symbol(text) => out.extend_from_slice(text),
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
                    if object.fields.is_empty() && !shown {
                        let mut out = open;
                        out.push(125);
                        return out;
                    }
                    (name, open, "}", Extras::Object)
                }
                Value::Date(_, iso) => {
                    return iso.clone().unwrap_or_else(|| units("Invalid Date"));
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
                _ => 0,
            };
            self.seen.push(id);
            self.current_depth = recurse;
            let mut output = Vec::new();
            let mut keys = 0;
            match value {
                Value::Array(items) => {
                    let shown = self.array_limit(items.len());
                    for item in &items[..shown] {
                        self.indentation += 2;
                        let text = self.format_value(item, recurse, false);
                        self.indentation -= 2;
                        output.push(text);
                    }
                    if items.len() > shown {
                        output.push(remaining_text(items.len() - shown));
                    }
                    if o.show_hidden {
                        keys = 1;
                        let length = Value::Number(items.len() as f64);
                        let text = self.format_property(&units("length"), &length, recurse, true);
                        output.push(text);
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
                    if extras == Extras::Array && entries > 6 {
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
            Value::Undefined | Value::Symbol(_) => return Ok(false),
            Value::Null => push(out, "null"),
            Value::Bool(value) => push(out, if *value { "true" } else { "false" }),
            Value::Number(n) if n.is_finite() => out.extend(super::__tsr_int_ops::number_text(*n)),
            Value::Number(_) => push(out, "null"),
            Value::Text(text) => super::__tsr_text_ops::json_quote(out, text),
            // The front end rejects bigints where `%j` may write them (JSON.stringify throws).
            Value::BigInt(digits) => out.extend_from_slice(digits),
            Value::Date(_, Some(iso)) => super::__tsr_text_ops::json_quote(out, iso),
            Value::Date(_, None) => push(out, "null"),
            Value::Array(items) => {
                out.push(91);
                for (index, item) in items.iter().enumerate() {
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
            Value::Circular(_) => return Err(()),
        }
        Ok(true)
    }

    /// `String(value)` of an object `%d`, `%i` and `%f` convert (an array's elements joined
    /// by commas); `None` for a date, whose string depends on the time zone.
    fn string_of(value: &Value) -> Option<Vec<u16>> {
        Some(match value {
            Value::Undefined => units("undefined"),
            Value::Null => units("null"),
            Value::Bool(value) => units(if *value { "true" } else { "false" }),
            Value::Number(n) => super::__tsr_int_ops::number_text(*n),
            Value::Text(text) | Value::BigInt(text) | Value::Symbol(text) => text.clone(),
            Value::Date(..) => return None,
            Value::Array(items) | Value::Typed(_, _, items) => {
                let mut out = Vec::new();
                for (index, item) in items.iter().enumerate() {
                    if index > 0 {
                        out.push(44);
                    }
                    if !matches!(item, Value::Undefined | Value::Null) {
                        out.extend(string_of(item)?);
                    }
                }
                out
            }
            Value::Object(_) | Value::Circular(_) => units("[object Object]"),
            Value::Map(_) => units("[object Map]"),
            Value::Set(_) => units("[object Set]"),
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
                    match next {
                        // 's': numbers and bigints as `formatNumber` writes them, objects
                        // inspected to depth 0, other values as `String` converts them.
                        115 => match value {
                            Arg::Text(text_value) => text.extend_from_slice(text_value),
                            // A typed array's `toString` is not a global's (`hasBuiltInToString`).
                            Arg::Typed(..) => text.extend(string_of(value).unwrap_or_default()),
                            Arg::Array(_)
                            | Arg::Object(_)
                            | Arg::Map(_)
                            | Arg::Set(_)
                            | Arg::Date(..)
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
                | Arg::Circular(_),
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
