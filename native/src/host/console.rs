/// `console.log` and `console.error` of strings and `undefined`, embedded in generated code that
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

    /// An argument shown by `util.inspect` (a string not quoted where `util.format` joins it).
    fn shown(out: &mut Vec<u16>, value: Option<&[u16]>, quoted: bool) {
        match value {
            Some(text) if quoted => inspect_text(out, text),
            Some(text) => out.extend_from_slice(text),
            None => push(out, "undefined"),
        }
    }

    /// `util.format(first, ...rest)`.
    pub fn format(first: &[u16], rest: &[Option<Vec<u16>>]) -> Vec<u16> {
        if rest.is_empty() {
            return first.to_vec();
        }
        let mut out = Vec::new();
        let mut used = 0;
        let mut last = 0;
        let mut index = 0;
        while index + 1 < first.len() {
            if first[index] == 37 {
                index += 1;
                let next = first[index];
                if used < rest.len() {
                    let mut text = Vec::new();
                    let value = rest[used].as_deref();
                    match next {
                        // 's'
                        115 => shown(&mut text, value, false),
                        // 'j': JSON.stringify (`undefined` gives undefined, shown as such)
                        106 => match value {
                            Some(value) => super::__tsr_text_ops::json_quote(&mut text, value),
                            None => push(&mut text, "undefined"),
                        },
                        // 'd': Number(value)
                        100 => number(
                            &mut text,
                            value.map_or(f64::NAN, super::__tsr_text_ops::to_number),
                        ),
                        // 'O', 'o'
                        79 | 111 => shown(&mut text, value, true),
                        // 'i': parseInt(value)
                        105 => number(
                            &mut text,
                            super::__tsr_text_ops::parse_int(
                                value.unwrap_or(&[117, 110, 100, 101, 102, 105, 110, 101, 100]),
                                0.0,
                            ),
                        ),
                        // 'f': parseFloat(value)
                        102 => number(
                            &mut text,
                            super::__tsr_text_ops::parse_float(
                                value.unwrap_or(&[117, 110, 100, 101, 102, 105, 110, 101, 100]),
                            ),
                        ),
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
        let mut values = rest[used..].iter().map(Option::as_deref);
        if last != 0 {
            if last < first.len() {
                out.extend_from_slice(&first[last..]);
            }
        } else {
            out.extend_from_slice(first);
        }
        for value in values.by_ref() {
            out.push(32);
            shown(&mut out, value, false);
        }
        out
    }

    fn line(text: Vec<u16>) -> Vec<u8> {
        let mut line = ::std::string::String::from_utf16_lossy(&text).into_bytes();
        line.push(b'\n');
        line
    }

    /// `console.log(...)`: a line on standard output.
    pub fn log(first: &[u16], rest: &[Option<Vec<u16>>]) {
        // `wasm32` has no standard output: the line goes to the host console.
        #[cfg(target_arch = "wasm32")]
        super::__tsr_js::write_line(&line(format(first, rest)), false);
        #[cfg(not(target_arch = "wasm32"))]
        {
            let mut stdout = ::std::io::stdout().lock();
            let _ = stdout.write_all(&line(format(first, rest)));
            let _ = stdout.flush();
        }
    }

    /// `console.error(...)`: a line on standard error.
    pub fn error(first: &[u16], rest: &[Option<Vec<u16>>]) {
        #[cfg(target_arch = "wasm32")]
        super::__tsr_js::write_line(&line(format(first, rest)), true);
        #[cfg(not(target_arch = "wasm32"))]
        let _ = ::std::io::stderr()
            .lock()
            .write_all(&line(format(first, rest)));
    }
}
