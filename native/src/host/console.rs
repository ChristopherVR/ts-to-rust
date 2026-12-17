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

    /// `util.inspect` of a string at the top level: quoted, escaped, and split after line
    /// breaks into `'...' +` lines when longer than the break length.
    fn inspect_text(out: &mut Vec<u16>, text: &[u16]) {
        const MAX: usize = 10_000;
        let (text, more) = if text.len() > MAX {
            (&text[..MAX], text.len() - MAX)
        } else {
            (text, 0)
        };
        if text.len() > 16 && text.len() > 76 {
            let mut start = 0;
            let mut first = true;
            for (index, &unit) in text.iter().enumerate() {
                if unit == 10 || index + 1 == text.len() {
                    if !first {
                        push(out, " +\n  ");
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
    /// options (break length 128, `compact: 3`, at most 100 elements).
    pub fn typed(name: &str, mut items: Vec<Vec<u16>>) -> Arg {
        const BREAK: usize = 128;
        const MAX_ITEMS: usize = 100;
        let length = items.len();
        let mut out = Vec::new();
        push(&mut out, &format!("{name}({length}) ["));
        if length == 0 {
            out.push(93);
            return Arg::Object(out);
        }
        let brace = out.len();
        let more = length.saturating_sub(MAX_ITEMS);
        items.truncate(MAX_ITEMS);
        let mut output = items;
        if more > 0 {
            let mut text = Vec::new();
            push(&mut text, &format!("... {more} more item{}", if more > 1 { "s" } else { "" }));
            output.push(text);
        }
        let entries = output.len();
        if entries > 6 {
            output = group_columns(output, more > 0);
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
            if fits {
                out.push(32);
                for (index, entry) in output.iter().enumerate() {
                    if index > 0 {
                        push(&mut out, ", ");
                    }
                    out.extend_from_slice(entry);
                }
                push(&mut out, " ]");
                return Arg::Object(out);
            }
        }
        for (index, entry) in output.iter().enumerate() {
            push(&mut out, if index == 0 { "\n  " } else { ",\n  " });
            out.extend_from_slice(entry);
        }
        push(&mut out, "\n]");
        Arg::Object(out)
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
    /// side by side; the "more items" entry (when `extra`) stays on its own line.
    fn group_columns(output: Vec<Vec<u16>>, extra: bool) -> Vec<Vec<u16>> {
        const BREAK: usize = 128;
        let count = if extra { output.len() - 1 } else { output.len() };
        let lengths: Vec<usize> = output[..count].iter().map(Vec::len).collect();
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
                let width = if index + 1 < end {
                    cell.extend([44, 32]);
                    widths[index - row]
                } else {
                    widths[index - row] - 2
                };
                line.resize(line.len() + width.saturating_sub(cell.len()), 32);
                line.extend(cell);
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
