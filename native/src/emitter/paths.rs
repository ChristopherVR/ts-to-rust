//! Short names in the generated code. The emitter writes `::std::vec::Vec<::core::primitive::u16>`,
//! which holds whatever the program calls its own types; where the program has no `Vec` of its
//! own, this pass writes `Vec<u16>`.

use std::collections::{BTreeMap, HashMap, HashSet};

/// Paths to names that every Rust module has in scope, and those names. (Longer paths first.)
const PRELUDE: &[(&str, &str)] = &[
    ("::core::option::Option::Some", "Some"),
    ("::core::option::Option::None", "None"),
    ("::core::option::Option", "Option"),
    ("::core::result::Result::Ok", "Ok"),
    ("::core::result::Result::Err", "Err"),
    ("::core::result::Result", "Result"),
    ("::std::vec::Vec", "Vec"),
    ("::std::boxed::Box", "Box"),
    ("::std::string::String", "String"),
    ("::core::clone::Clone", "Clone"),
    ("::core::default::Default", "Default"),
    ("::core::convert::From", "From"),
    ("::core::convert::Into", "Into"),
    ("::core::convert::AsRef", "AsRef"),
    ("::core::marker::Send", "Send"),
    ("::core::marker::Sync", "Sync"),
    ("::core::iter::Iterator", "Iterator"),
    ("::core::iter::IntoIterator", "IntoIterator"),
    ("::core::ops::FnMut", "FnMut"),
    ("::core::ops::FnOnce", "FnOnce"),
    ("::core::ops::Fn", "Fn"),
    ("::core::mem::drop", "drop"),
];
const PRIMITIVE: &str = "::core::primitive::";
/// Macros every module has: only their `!` form is shortened.
const MACROS: &[(&str, &str)] = &[
    ("::std::vec!", "vec!"),
    ("::core::matches!", "matches!"),
    ("::core::unreachable!", "unreachable!"),
];
/// What a name after one of these is the name of.
const DEFINES: &[&str] = &[
    "struct",
    "enum",
    "union",
    "type",
    "trait",
    "fn",
    "const",
    "static",
    "mod",
    "mut",
    "ref",
    "macro_rules",
];

pub(super) const fn part_of_name(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte >= 0x80
}

/// Whether the statement with the code that ends at `at` waits after it: what that code makes
/// without naming it is then held for as long, where nothing finds it that looks for cycles.
/// (`true` also for some that do not.)
pub(super) fn waits(text: &str, mut at: usize) -> bool {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    while at < bytes.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match bytes[at] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' => depth = depth.saturating_sub(1),
            b'}' => {
                depth = depth.saturating_sub(1);
                let rest = text[at + 1..].trim_start();
                // (The end of a block, and not of the fields of a value.)
                if depth == 0
                    && !rest.starts_with(['.', '?', ',', ')', ']', '}', ';'])
                    && !rest.starts_with("else")
                {
                    return false;
                }
            }
            b';' if depth == 0 => return false,
            b'.' if text[at..].starts_with(".await") => return true,
            _ => {}
        }
        at += 1;
    }
    false
}

/// The end of the string, character, lifetime or comment at `at`, if there is one.
pub(super) fn skipped(text: &str, at: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let rest = &text[at..];
    let quoted = |from: usize, quote: u8| {
        let mut end = from;
        while end < bytes.len() && bytes[end] != quote {
            end += if bytes[end] == b'\\' { 2 } else { 1 };
        }
        (end + 1).min(bytes.len())
    };
    match bytes[at] {
        b'"' => Some(quoted(at + 1, b'"')),
        b'/' if rest.starts_with("//") => Some(rest.find('\n').map_or(text.len(), |len| at + len)),
        b'/' if rest.starts_with("/*") => {
            Some(rest.find("*/").map_or(text.len(), |len| at + len + 2))
        }
        b'\'' => {
            let mut chars = rest[1..].chars();
            let first = chars.next()?;
            // `'a'` and `'\n'` are characters, `'a` a lifetime or label.
            if first == '\\' {
                Some(quoted(at + 1, b'\''))
            } else if chars.next() == Some('\'') {
                Some(at + 2 + first.len_utf8())
            } else {
                Some(at + 1)
            }
        }
        b'r' if at == 0 || !part_of_name(bytes[at - 1]) || bytes[at - 1] == b'b' => {
            let hashes = rest[1..].bytes().take_while(|byte| *byte == b'#').count();
            if bytes.get(at + 1 + hashes) != Some(&b'"') {
                return None;
            }
            let close = format!("\"{}", "#".repeat(hashes));
            let from = at + 2 + hashes;
            Some(
                text[from..]
                    .find(&close)
                    .map_or(text.len(), |len| from + len + close.len()),
            )
        }
        _ => None,
    }
}

/// Just after the module of the runtime that starts at `at`, if one does.
pub(super) fn runtime_module_end(source: &str, at: usize) -> Option<usize> {
    let bytes = source.as_bytes();
    if bytes[at] != b'm'
        || !source[at..].starts_with("mod __tsr_")
        || at > 0 && part_of_name(bytes[at - 1])
    {
        return None;
    }
    let (mut at, mut depth) = (at, 0usize);
    while at < bytes.len() {
        if let Some(end) = skipped(source, at) {
            at = end;
            continue;
        }
        at += 1;
        match bytes[at - 1] {
            b'{' => depth += 1,
            b'}' if depth <= 1 => break,
            b'}' => depth -= 1,
            b';' if depth == 0 => break,
            _ => {}
        }
    }
    Some(at)
}

/// Calls `visit` with the place of each name and each path start (`::` after no name) in the
/// program's own code: not in text, comments or the runtime's modules. `visit` gives where to
/// go on from.
fn walk(source: &str, mut visit: impl FnMut(usize, usize) -> usize) {
    let bytes = source.as_bytes();
    let (mut at, mut depth) = (0usize, 0usize);
    let mut runtime = false;
    while at < bytes.len() {
        if let Some(end) = skipped(source, at) {
            at = end;
            continue;
        }
        match bytes[at] {
            b'{' => depth += 1,
            b'}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    runtime = false;
                }
            }
            b':' if source[at..].starts_with("::") => {
                let starts = at == 0
                    || !matches!(bytes[at - 1], b'>' | b'$') && !part_of_name(bytes[at - 1]);
                at = if starts && !runtime {
                    visit(at, at + 2)
                } else {
                    at + 2
                };
                continue;
            }
            byte if part_of_name(byte) => {
                let end = (at..bytes.len())
                    .find(|index| !part_of_name(bytes[*index]))
                    .unwrap_or(bytes.len());
                if depth == 0 && source[at..].starts_with("mod __tsr_") {
                    runtime = true;
                } else if !runtime {
                    visit(at, end);
                }
                at = end;
                continue;
            }
            _ => {}
        }
        at += 1;
    }
}

/// The names the program's own code gives to something.
fn defined(source: &str) -> HashSet<&str> {
    let mut names = HashSet::new();
    let (mut before, mut ended) = ("", 0);
    walk(source, |at, end| {
        let name = &source[at..end];
        let next = source[end..].trim_start();
        let previous = source[..at].trim_end().as_bytes().last().copied();
        let annotated = next.starts_with(':') && !next.starts_with("::");
        let bound = before == "let" && (annotated || next.starts_with('='))
            || annotated && matches!(previous, Some(b'(' | b',' | b'|'))
            || previous == Some(b'|') && (next.starts_with('|') || next.starts_with(','));
        // (`x as u16` is a cast, `use a as Vec` a name.)
        let renamed = before == "as" && name.starts_with(|first: char| first.is_ascii_uppercase());
        // (`'static, [u16]` says nothing of `u16`.)
        let defines = DEFINES.contains(&before)
            && source[ended..at]
                .bytes()
                .all(|byte| byte == b'!' || byte.is_ascii_whitespace());
        if defines || bound || renamed {
            names.insert(name);
        }
        (before, ended) = (name, end);
        end
    });
    names
}

/// `source` with the names every module has in scope written without their paths, except those the
/// program gives to something else.
pub(super) fn shorten(source: &str) -> String {
    let names = defined(source);
    let mut output = String::with_capacity(source.len());
    let mut copied = 0;
    walk(source, |at, end| {
        let rest = &source[at..];
        if !rest.starts_with("::") {
            return end;
        }
        let whole = |path: &str| {
            rest.starts_with(path)
                && !rest
                    .as_bytes()
                    .get(path.len())
                    .copied()
                    .is_some_and(part_of_name)
        };
        let found = if let Some(name) = rest.strip_prefix(PRIMITIVE) {
            let name = &name[..name.bytes().take_while(|byte| part_of_name(*byte)).count()];
            Some((PRIMITIVE.len() + name.len(), name))
        } else if let Some((path, name)) = PRELUDE.iter().find(|(path, _)| whole(path)) {
            Some((path.len(), *name))
        } else {
            MACROS
                .iter()
                .find(|(path, _)| rest.starts_with(path))
                .map(|(path, name)| (path.len(), *name))
        };
        match found {
            Some((len, name)) if !names.contains(name.trim_end_matches('!')) => {
                output.push_str(&source[copied..at]);
                output.push_str(name);
                copied = at + len;
                copied
            }
            _ => end,
        }
    });
    output.push_str(&source[copied..]);
    output
}

/// The runtime's types a program names most, and the modules they are in.
const TYPES: &[(&str, &str)] = &[
    ("self::__tsr_error::Error", "Error"),
    ("self::__tsr_date::Date", "Date"),
    ("self::__tsr_map::Map", "Map"),
    ("self::__tsr_object::Handle", "Handle"),
    ("self::__tsr_async::Promise", "Promise"),
    ("self::__tsr_symbol::Symbol", "Symbol"),
    ("self::__tsr_dict::Dict", "Dict"),
    ("self::__tsr_func::Func", "Func"),
];

/// The constant of `Math.PI`.
const PI: (&str, &str) = ("::core::f64::consts::PI", "PI");

/// The end of the initializer of the `let` whose pattern starts at `at`, if nothing says its type.
fn untyped_let(source: &str, at: usize) -> Option<usize> {
    let bytes = source.as_bytes();
    let (mut index, mut depth, mut value) = (at, 0usize, false);
    while index < bytes.len() {
        if let Some(end) = skipped(source, index) {
            index = end;
            continue;
        }
        match bytes[index] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' if depth == 0 => return Some(index),
            b')' | b']' | b'}' => depth -= 1,
            b';' if depth == 0 => return value.then_some(index),
            b'=' if depth == 0 => value = true,
            b':' if depth == 0 && !value => {
                if bytes.get(index + 1) != Some(&b':') {
                    return None;
                }
                index += 1;
            }
            _ => {}
        }
        index += 1;
    }
    None
}

/// Whether a method is called on the array whose first element ends at `end`.
fn array_receiver(source: &str, end: usize) -> bool {
    let bytes = source.as_bytes();
    let (mut index, mut depth) = (end, 0usize);
    while index < bytes.len() {
        if let Some(end) = skipped(source, index) {
            index = end;
            continue;
        }
        match bytes[index] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' if depth == 0 => {
                return source[index + 1..]
                    .trim_start_matches(')')
                    .trim_start()
                    .starts_with('.');
            }
            b')' | b']' | b'}' => depth -= 1,
            _ => {}
        }
        index += 1;
    }
    false
}

/// Where the number starts whose last digits are `digits`, at `at`: `1.5` and `1e-9` are several
/// tokens.
fn number_start(source: &str, at: usize, digits: &str) -> Option<usize> {
    let number = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let (whole, power) = digits.split_once('e').unwrap_or((digits, "0"));
    if !number(whole) || !number(power) {
        return None;
    }
    // The digits before `end`, and a whole part before those of a fraction.
    let start = |end: usize| {
        let digits = |end: usize| {
            source[..end].len()
                - source[..end]
                    .bytes()
                    .rev()
                    .take_while(u8::is_ascii_digit)
                    .count()
        };
        let from = digits(end);
        match source[..from].strip_suffix('.') {
            Some(rest) if digits(rest.len()) < rest.len() => digits(rest.len()),
            _ => from,
        }
    };
    let before = &source[..at];
    let from = if let Some(rest) = before
        .strip_suffix("e-")
        .or_else(|| before.strip_suffix("e+"))
    {
        let from = start(rest.len());
        if from == rest.len() {
            return None;
        }
        from
    } else {
        start(at + whole.len())
    };
    let whole = from == at && !digits.contains('e');
    (!(whole && digits.len() > 15)
        && !source[..from]
            .bytes()
            .last()
            .is_some_and(|byte| part_of_name(byte) || byte == b'.'))
    .then_some(from)
}

/// Whether the number at `at..end` can lose its type: nothing takes its type from it alone.
fn typed_elsewhere(source: &str, at: usize, end: usize) -> bool {
    let before = source[..at].trim_end_matches(['-', ' ', '(']);
    let exponent = source[..at]
        .strip_suffix(['+', '-'])
        .and_then(|rest| rest.strip_suffix(['e', 'E']))
        .is_some_and(|rest| rest.ends_with(|last: char| last.is_ascii_digit()));
    !exponent
        // (`1.5_f64` is two tokens. What a method is called on keeps its type.)
        && !source[..at].ends_with('.')
        && !source[end..]
            .trim_start_matches(|char: char| char == ')' || char.is_whitespace())
            .starts_with('.')
        && !before.ends_with("match")
        && !(before.ends_with('[') && array_receiver(source, end))
}

/// Whether the number at `at` is the right side of `a / 2` or `a > 2`, whose left side says what it is.
fn second_operand(source: &str, at: usize) -> bool {
    [
        " + ", " - ", " * ", " / ", " % ", " < ", " <= ", " > ", " >= ", " == ", " != ",
    ]
    .iter()
    .any(|operator| {
        source[..at].strip_suffix(operator).is_some_and(|left| {
            left.ends_with(|last: char| last.is_ascii_alphanumeric() || ")]_".contains(last))
                && !["return", "break", "in", "else"]
                    .iter()
                    .any(|word| left.ends_with(word))
        })
    })
}

/// Where the arguments of the functions `source` calls by name start: each parameter says what it takes.
fn arguments(source: &str) -> HashSet<usize> {
    let bytes = source.as_bytes();
    let mut starts = HashSet::new();
    // Whether each open bracket has the arguments of such a call, or `Some(...)` as one of them.
    let mut open: Vec<bool> = Vec::new();
    let mut first = false;
    let mut index = 0;
    while index < bytes.len() {
        if let Some(end) = skipped(source, index) {
            index = end;
            first = false;
            continue;
        }
        match bytes[index] {
            b'(' => {
                let before = &source[..index];
                let callee = before.trim_end_matches(|char: char| {
                    char.is_ascii_alphanumeric() || char == '_' || char == ':'
                });
                let path = &before[callee.len()..];
                let name = path.rsplit("::").next().unwrap_or_default();
                let named = name
                    .starts_with(|first: char| first.is_ascii_lowercase() || first == '_')
                    && !KEYWORDS.contains(&name)
                    && !callee.ends_with('.')
                    && !path.starts_with("::")
                    && !callee.ends_with("fn ");
                open.push(named || name == "Some" && first && open.last() == Some(&true));
                first = true;
            }
            b'[' | b'{' => {
                open.push(false);
                first = false;
            }
            b')' | b']' | b'}' => {
                open.pop();
                first = false;
            }
            b',' => first = true,
            byte if byte.is_ascii_whitespace() => {}
            byte if part_of_name(byte) => {
                let end = (index..bytes.len())
                    .find(|at| !part_of_name(bytes[*at]))
                    .unwrap_or(bytes.len());
                if first && open.last() == Some(&true) {
                    starts.insert(index);
                }
                // (`Some` is still the start of its argument.)
                first = first && &source[index..end] == "Some";
                index = end;
                continue;
            }
            _ => first = false,
        }
        index += 1;
    }
    starts
}

/// The `#[cfg(..)]` of the item that the code at `at` is in, if it has one.
fn condition(source: &str, at: usize) -> Option<&str> {
    let mut lines = source[..at].rsplit('\n').skip_while(|line| {
        line.is_empty() || line.starts_with(|first: char| first.is_whitespace() || first == '}')
    });
    lines.next()?;
    lines
        .take_while(|line| line.starts_with("#[") || line.starts_with("//"))
        .find(|line| line.starts_with("#[cfg("))
}

/// `source` with the runtime's types imported by name, other paths without their `self::`, and
/// whole numbers written `3.0` instead of `3_f64`. What the program calls its own things stays.
pub(super) fn readable(source: &str) -> String {
    let names = defined(source);
    let arguments = arguments(source);
    // The types, each with the condition of the items that name it where all have the same.
    let mut used = BTreeMap::<(&str, &str), Option<&str>>::new();
    // Up to where numbers give a `let` its type.
    let mut untyped = 0;
    let mut output = String::with_capacity(source.len());
    let mut copied = 0;
    walk(source, |at, end| {
        let rest = &source[at..];
        let mut replace = |len: usize, text: &str| {
            output.push_str(&source[copied..at]);
            output.push_str(text);
            copied = at + len;
            copied
        };
        if let Some(path) = rest.strip_prefix("self::") {
            let len = path.bytes().take_while(|byte| part_of_name(*byte)).count();
            let name = &path[..len];
            // (`use self::name as other;` keeps its form.)
            let import = source[..at].trim_end().ends_with("use");
            if name.starts_with("__tsr_") {
                let known = TYPES.iter().find(|(path, name)| {
                    rest.starts_with(path)
                        && !rest
                            .as_bytes()
                            .get(path.len())
                            .copied()
                            .is_some_and(part_of_name)
                        && !names.contains(name)
                });
                if let Some(known) = known
                    && !import
                {
                    let only = used.entry(*known).or_insert_with(|| condition(source, at));
                    if only.is_some() && *only != condition(source, at) {
                        *only = None;
                    }
                    return replace(known.0.len(), known.1);
                }
                // (A function of the compiler's may have the name of a local.)
                return if import || !path[len..].starts_with("::") {
                    end
                } else {
                    replace("self::".len(), "")
                };
            }
            // A type of the program's own: no value has such a name.
            if !import
                && name.starts_with(|first: char| first.is_ascii_uppercase())
                && name.contains(|char: char| char.is_ascii_lowercase())
                && names.contains(name)
            {
                return replace("self::".len() + len, name);
            }
            return end;
        }
        // (`PI`, which most names of the program are not.)
        if rest.starts_with(PI.0)
            && !rest[PI.0.len()..]
                .starts_with(|next: char| next.is_ascii_alphanumeric() || next == '_')
            && !names.contains(PI.1)
        {
            used.entry(PI).or_insert(None);
            return replace(PI.0.len(), PI.1);
        }
        let token = &source[at..end];
        if token == "let" {
            untyped = untyped.max(untyped_let(source, end).unwrap_or(0));
        }
        if let Some(digits) = token.strip_suffix("_f64")
            && let Some(from) = number_start(source, at, digits)
            && (at >= untyped && typed_elsewhere(source, from, end)
                || second_operand(source, from) && !source[end..].starts_with('.')
                || arguments.contains(&from) && source[end..].starts_with([',', ')']))
        {
            // (`2_f64` is `2.0`, and `0.5_f64` and `1e-9_f64` say that they are fractions.)
            if from < at || digits.contains('e') {
                output.push_str(&source[copied..at + digits.len()]);
                copied = end;
                return end;
            }
            return replace(token.len(), &format!("{digits}.0"));
        }
        // A whole number beside one whose type is known, or in a variable that says it.
        if let Some((digits, kind)) = token.split_once('_')
            && matches!(kind, "i64" | "i32" | "u32" | "usize")
            && digits.bytes().all(|byte| byte.is_ascii_digit())
            && !source[..at].ends_with('.')
            && !source[end..].starts_with('.')
            && {
                let before = source[..at].strip_suffix('-').unwrap_or(&source[..at]);
                second_operand(source, at)
                    || before.ends_with(" += ")
                    || before.ends_with(" -= ")
                    || before
                        .strip_suffix(" = ")
                        .and_then(|before| before.strip_suffix(kind))
                        .is_some_and(|before| before.ends_with(": "))
                        && source[end..].starts_with(';')
            }
        {
            return replace(token.len(), digits);
        }
        end
    });
    output.push_str(&source[copied..]);
    if used.is_empty() {
        return output;
    }
    let imports: String = used
        .iter()
        .map(|((path, _), only)| {
            let only = only.map_or_else(String::new, |only| format!("{only}\n"));
            format!("{only}use {path};\n")
        })
        .collect();
    let at = after_header(&output);
    output.insert_str(at, &format!("\n{imports}"));
    output
}

/// Words that are no names.
const KEYWORDS: &[&str] = &[
    "abstract", "as", "async", "await", "become", "box", "break", "const", "continue", "crate",
    "do", "dyn", "else", "enum", "extern", "false", "final", "fn", "for", "gen", "if", "impl",
    "in", "let", "loop", "macro", "main", "match", "mod", "move", "mut", "override", "priv", "pub",
    "ref", "return", "self", "static", "struct", "super", "trait", "true", "try", "type", "typeof",
    "union", "unsafe", "unsized", "use", "virtual", "where", "while", "yield",
];

/// The name after `__tsr_m3_` (`__TSR_M3_`), which tells the declarations of modules apart.
fn in_module(name: &str) -> Option<&str> {
    let rest = name
        .strip_prefix("__tsr_m")
        .or_else(|| name.strip_prefix("__TSR_M"))?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    (digits > 0)
        .then(|| rest[digits..].strip_prefix('_'))
        .flatten()
}

/// Every name of `source`, with whether it can be written otherwise: locals, labels and private items can.
fn names(source: &str) -> BTreeMap<&str, bool> {
    let mut names = BTreeMap::<&str, bool>::new();
    let mut before = "";
    walk(source, |at, end| {
        let name = &source[at..end];
        let next = source[end..].trim_start();
        let item = matches!(
            before,
            "fn" | "const"
                | "static"
                | "struct"
                | "enum"
                | "type"
                | "mod"
                | "trait"
                | "use"
                // (`pub use TOTAL as total`, which other code may name.)
                | "as"
                | "macro_rules"
        );
        let fixed = next.starts_with("::")
            || next.starts_with('!') && !next.starts_with("!=")
            || source[..at].ends_with("self::") && in_module(name).is_none()
            || source[..at].trim_end().ends_with("macro_rules!")
            || item && in_module(name).is_none();
        // (A field or method is no name that could be confused with another.)
        if !source[..at].ends_with('.') || source[..at].ends_with("..") || name.starts_with("__") {
            *names.entry(name).or_insert(true) &= !fixed;
        }
        before = name;
        end
    });
    names
}

/// A function's name, the names and types of its parameters, and its result.
type Signature<'a> = (&'a str, Vec<(&'a str, &'a str)>, &'a str);

/// The signature of the function whose first line (after
/// `fn `) is `line`.
fn signature(line: &str) -> Option<Signature<'_>> {
    let open = line.find('(')?;
    let (mut depth, mut start, mut at) = (0usize, open + 1, open);
    let mut params = Vec::new();
    for (index, byte) in line.bytes().enumerate().skip(open) {
        let end = match byte {
            b'(' | b'[' | b'<' => {
                depth += 1;
                false
            }
            b'>' if line[..index].ends_with('-') => false,
            b')' | b']' | b'>' => {
                depth -= 1;
                depth == 0
            }
            _ => false,
        };
        if end || byte == b',' && depth == 1 {
            if let Some((name, ty)) = line[start..index].split_once(": ") {
                params.push((name.trim(), ty));
            }
            start = index + 1;
        }
        if end {
            at = index + 1;
            break;
        }
    }
    Some((&line[..open], params, line[at..].strip_suffix(" {")?))
}

/// `source` without the functions that only give a function of another module out under its exported
/// name, with the same parameters: that function has the name instead.
pub(super) fn without_forwarders(source: &str) -> String {
    let mut private = HashMap::new();
    for line in source.lines() {
        if let Some((name, params, result)) = line.strip_prefix("fn ").and_then(signature) {
            private.insert(name, (params, result));
        }
    }
    // (Nothing but a function may have the name: a local would hide it.)
    let mut shared = HashSet::new();
    walk(source, |at, end| {
        let before = &source[..at];
        if !source[end..].starts_with('(')
            && !before.ends_with("self::")
            && (!before.ends_with('.') || before.ends_with(".."))
        {
            shared.insert(&source[at..end]);
        }
        end
    });
    let mut given = HashMap::new();
    let mut dropped = Vec::new();
    let mut from = 0;
    while let Some(found) = source[from..].find("\n\npub fn ") {
        let start = from + found + 1;
        from = start;
        let text = &source[start + "\npub fn ".len()..];
        let mut lines = text.lines();
        let (Some(first), Some(body), Some("}")) = (lines.next(), lines.next(), lines.next())
        else {
            continue;
        };
        let Some((name, params, result)) = signature(first) else {
            continue;
        };
        let call = body.trim().trim_end_matches(';');
        let Some((inner, args)) = call.strip_suffix(')').and_then(|call| call.split_once('('))
        else {
            continue;
        };
        let forwards = in_module(inner).is_some()
            && !shared.contains(name)
            && !given.contains_key(inner)
            && args
                == params
                    .iter()
                    .map(|(name, _)| *name)
                    .collect::<Vec<_>>()
                    .join(", ")
            && private.get(inner).is_some_and(|(own, gives)| {
                *gives == result
                    && own.len() == params.len()
                    && own.iter().zip(&params).all(|((_, a), (_, b))| a == b)
            });
        if forwards {
            given.insert(inner, name);
            dropped.push((
                start,
                start + "\npub fn ".len() + first.len() + body.len() + 3,
            ));
        }
    }
    if given.is_empty() {
        return source.to_owned();
    }
    let mut output = String::with_capacity(source.len());
    let mut copied = 0;
    let mut dropped = dropped.into_iter().peekable();
    walk(source, |at, end| {
        while let Some((start, stop)) = dropped.next_if(|(start, _)| *start < at) {
            output.push_str(&source[copied..start]);
            copied = stop;
        }
        if at >= copied
            && let Some(name) = given.get(&source[at..end])
        {
            let text = &source[copied..at];
            if let Some(text) = text.strip_suffix("\nfn ") {
                output.push_str(text);
                output.push_str("\npub fn ");
            } else {
                output.push_str(text);
            }
            output.push_str(name);
            copied = end;
        }
        end
    });
    output.push_str(&source[copied..]);
    output
}

/// `source` with the names the compiler made written plainly where nothing else there has the
/// plain name: `total` for `__tsr_m3_total`, or `prices_total` with the name `file` gives for its
/// module, and `item_3` for the local `__tsr_item_3`.
pub(super) fn plain_names<'a>(source: &str, file: impl Fn(&str) -> Option<&'a str>) -> String {
    let names = names(source);
    let runtime = runtime_names(source);
    let free = |name: &str, taken: &HashMap<String, &str>| {
        name.starts_with(|first: char| first.is_ascii_alphabetic())
            && !KEYWORDS.contains(&name)
            && !names.contains_key(name)
            && !taken.contains_key(name)
    };
    let mut wanted = BTreeMap::<&str, usize>::new();
    for name in names.keys() {
        if let Some(rest) = in_module(name) {
            *wanted.entry(rest).or_default() += 1;
        }
    }
    let mut taken = HashMap::<String, &str>::new();
    for (&name, &can) in &names {
        if !can || runtime.contains(name) {
            continue;
        }
        let plain = if let Some(rest) = in_module(name) {
            let constant = name.starts_with("__TSR");
            let with_file = file(name).map(|file| {
                let whole = format!("{file}_{rest}");
                if constant {
                    whole.to_ascii_uppercase()
                } else {
                    whole
                }
            });
            Some(rest.to_owned())
                .filter(|rest| wanted[rest.as_str()] == 1 && free(rest, &taken))
                .or_else(|| with_file.filter(|whole| free(whole, &taken)))
        } else {
            name.strip_prefix("__tsr_")
                .filter(|rest| free(rest, &taken))
                .map(str::to_owned)
        };
        if let Some(plain) = plain {
            taken.insert(plain, name);
        }
    }
    let plain: HashMap<&str, &str> = taken
        .iter()
        .map(|(plain, name)| (*name, plain.as_str()))
        .collect();
    let mut output = String::with_capacity(source.len());
    let mut copied = 0;
    walk(source, |at, end| {
        if let Some(plain) = plain.get(&source[at..end]) {
            output.push_str(&source[copied..at]);
            output.push_str(plain);
            copied = end;
        }
        end
    });
    output.push_str(&source[copied..]);
    output
}

/// The compiler's names in the runtime's modules, which `walk` passes over.
fn runtime_names(source: &str) -> HashSet<&str> {
    let mut names = HashSet::new();
    let mut walked = 0;
    let mut add = |text: &'_ str, from: usize| {
        for (at, _) in text.match_indices("__") {
            let rest = &source[from + at..];
            let len = rest.bytes().take_while(|byte| part_of_name(*byte)).count();
            names.insert(&rest[..len]);
        }
    };
    walk(source, |at, end| {
        // Between two names walk visits there is nothing but marks, unless it passed a module over.
        if at - walked > 0 && source[walked..at].contains("__") {
            add(&source[walked..at], walked);
        }
        walked = end;
        end
    });
    add(&source[walked..], walked);
    names
}

/// `source` with its lines indented by the blocks they are in, one blank line at most in a row, and
/// one after each item with a body. The runtime's modules stay as they are.
pub(super) fn laid_out(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut output = String::with_capacity(source.len());
    // The line each open bracket is on.
    let mut open = Vec::<usize>::new();
    let (mut at, mut line) = (0, 0usize);
    let (mut runtime, mut blank, mut ended) = (false, true, false);
    while at < bytes.len() {
        let start = at
            + bytes[at..]
                .iter()
                .take_while(|byte| matches!(byte, b' ' | b'\t'))
                .count();
        let outside = open.is_empty();
        runtime = runtime && !outside
            || outside
                && source[start..]
                    .trim_start_matches("pub ")
                    .starts_with("mod __tsr_");
        let closing = bytes[start..]
            .iter()
            .take_while(|byte| matches!(byte, b'}' | b')' | b']'))
            .count();
        // (A closing bracket stands below the line its opening one is on.)
        let within = open.len().saturating_sub(closing);
        let closed = open.get(within).copied().unwrap_or(usize::MAX);
        let mut around: Vec<usize> = open[..within]
            .iter()
            .copied()
            .filter(|on| *on < closed)
            .collect();
        around.dedup();
        // To the line break that is in no text or comment.
        let mut end = start;
        while end < bytes.len() && bytes[end] != b'\n' {
            if let Some(after) = skipped(source, end) {
                end = after;
                continue;
            }
            match bytes[end] {
                b'{' | b'(' | b'[' => open.push(line),
                b'}' | b')' | b']' => {
                    open.pop();
                }
                _ => {}
            }
            end += 1;
        }
        let text = source[start..end].trim_end_matches([' ', '\t']);
        if runtime {
            output.push_str(&source[at..end]);
            output.push('\n');
            blank = false;
        } else if text.is_empty() {
            if !blank {
                output.push('\n');
            }
            blank = true;
        } else {
            if ended && !blank {
                output.push('\n');
            }
            // (The rest of an expression begun on the line before.)
            let goes_on = text.starts_with(['.', '?', '|', '=']) || text.starts_with("&& ");
            for _ in 0..around.len() + usize::from(goes_on && !around.is_empty()) {
                output.push_str("    ");
            }
            output.push_str(text);
            output.push('\n');
            blank = false;
        }
        ended = open.is_empty() && text.starts_with('}');
        line += 1;
        at = end + 1;
    }
    if !source.ends_with('\n') {
        output.pop();
    }
    output
}

/// Where the first item can stand: after the line saying what the file is and the crates it needs.
fn after_header(source: &str) -> usize {
    let mut at = 0;
    for (index, line) in source.split_inclusive('\n').enumerate() {
        if index > 0 && !line.starts_with("// Cargo dependency") {
            break;
        }
        at += line.len();
    }
    at
}

/// `source` with the lints that more than one item allows allowed once, for the file.
pub(super) fn hoist_allows(source: &str) -> String {
    let lints = |line: &str| {
        line.strip_prefix("#[allow(")
            .and_then(|rest| rest.trim_end().strip_suffix(")]"))
            .map(|lints| lints.split(", ").map(str::to_owned).collect::<Vec<_>>())
    };
    let mut counts = BTreeMap::<String, usize>::new();
    for lint in source.lines().filter_map(lints).flatten() {
        *counts.entry(lint).or_default() += 1;
    }
    // (Lints say nothing of names that start with `_`, as the compiler's do until `plain_names`.)
    let runtime = runtime_names(source);
    if names(source).iter().any(|(name, can)| {
        *can && !runtime.contains(name)
            && (name.starts_with("__tsr_") || name.starts_with("__TSR_"))
    }) {
        for lint in [
            "clippy::only_used_in_recursion",
            "clippy::ptr_arg",
            "clippy::unnecessary_to_owned",
            "clippy::useless_vec",
            "dead_code",
            "unused_assignments",
            // (A type that only code for another target names.)
            "unused_imports",
            "unused_mut",
            "unused_variables",
        ] {
            *counts.entry(lint.to_owned()).or_default() += 2;
        }
    }
    // (Of these forms, which a program of any size can have.)
    for (form, lint) in [
        ("vec![", "clippy::useless_vec"),
        (": &Vec<", "clippy::ptr_arg"),
        (": &mut Vec<", "clippy::ptr_arg"),
        (").to_vec()", "clippy::unnecessary_to_owned"),
    ] {
        if source.contains(form) {
            *counts.entry(lint.to_owned()).or_default() += 2;
        }
    }
    let mut shared: Vec<&str> = counts
        .iter()
        .filter(|(lint, count)| {
            **count > 1 && !matches!(lint.as_str(), "clippy::all" | "clippy::pedantic")
        })
        .map(|(lint, _)| lint.as_str())
        .collect();
    if shared.is_empty() {
        return source.to_owned();
    }
    let mut output = String::with_capacity(source.len());
    for line in source.split_inclusive('\n') {
        let Some(mut own) = lints(line) else {
            output.push_str(line);
            continue;
        };
        own.retain(|lint| !shared.contains(&lint.as_str()));
        if !own.is_empty() {
            output.push_str(&format!("#[allow({})]\n", own.join(", ")));
        }
    }
    // (The crate may allow some of these where it declares the module.)
    shared.push("clippy::duplicated_attributes");
    shared.sort_unstable();
    let list: String = shared.iter().map(|lint| format!("    {lint},\n")).collect();
    let at = after_header(&output);
    output.insert_str(at, &format!("\n// Shapes the TypeScript had, which Rust's tools would remark on.\n#![allow(\n{list})]\n"));
    output
}

#[cfg(test)]
mod tests {
    use super::{hoist_allows, laid_out, plain_names, readable, shorten, without_forwarders};

    #[test]
    fn the_runtime_types_are_imported() {
        assert_eq!(
            readable(
                "// head\n// Cargo dependency: a = \"1\"\nfn f(d: self::__tsr_date::Date) -> Result<(), self::__tsr_error::Error> { self::__tsr_int_ops::go(3_f64, 1.5_f64, 2_f64.max(x), (4_f64).abs()) }\nmod __tsr_date { self::__tsr_error::Error; 1_f64 }"
            ),
            "// head\n// Cargo dependency: a = \"1\"\n\nuse self::__tsr_date::Date;\nuse self::__tsr_error::Error;\nfn f(d: Date) -> Result<(), Error> { __tsr_int_ops::go(3.0, 1.5, 2_f64.max(x), (4_f64).abs()) }\nmod __tsr_date { self::__tsr_error::Error; 1_f64 }"
        );
        assert_eq!(
            readable(
                "// head\nstruct Date {} fn f(a: self::__tsr_date::Date, b: self::Date, c: self::LIMIT) {}"
            ),
            "// head\nstruct Date {} fn f(a: __tsr_date::Date, b: Date, c: self::LIMIT) {}"
        );
        // A type that only code for one platform names.
        assert_eq!(
            readable(
                "// head\n/// Says.\n#[cfg(unix)]\nfn f() -> self::__tsr_error::Error {\n    g()\n}\nfn g(d: self::__tsr_date::Date) {}\n"
            ),
            "// head\n\nuse self::__tsr_date::Date;\n#[cfg(unix)]\nuse self::__tsr_error::Error;\n/// Says.\n#[cfg(unix)]\nfn f() -> Error {\n    g()\n}\nfn g(d: Date) {}\n"
        );
    }

    #[test]
    fn numbers_keep_the_types_others_take_from_them() {
        for kept in [
            "let index = 0_f64; index.fract()",
            "let (a, mut b) = (f::<u8>(1_f64), { 2_f64 });",
            "let index = 0.5_f64; index.fract()",
            "let a = x / 2.5_f64.max(y);",
            "let a = b.max(1e-9_f64);",
            "let a = 1e-9_f64.max(y);",
            "match 1.5_f64 { x => x.fract() }",
            "[-1_f64, x].into_iter().fold(",
            "match 1_f64 { x => x.fract() }",
            "let a = x / 2_f64.max(y);",
            "let a = b.max(2_f64);",
            "let a = Some(2_f64);",
            "let a = identity(-2_f64, Ok(2_f64));",
        ] {
            assert_eq!(readable(kept), kept);
        }
        assert_eq!(
            readable("set_timeout(1e+21_f64, -1e-7_f64); if x.y > 0.5_f64 || z < 1e-9_f64 {}"),
            "set_timeout(1e+21, -1e-7); if x.y > 0.5 || z < 1e-9 {}"
        );
        assert_eq!(
            readable(
                "let index: f64 = self::__tsr_f(0_f64); if let Some(a) = b { f(&[1_f64, 2_f64]) } vec![1_f64, 2_f64].len()"
            ),
            "let index: f64 = self::__tsr_f(0.0); if let Some(a) = b { f(&[1.0, 2.0]) } vec![1_f64, 2.0].len()"
        );
        assert_eq!(
            readable(
                "let a = { let b = x(y) / 2_f64; b - 1_f64 + utc(\"(\", 3_f64, Some(4_f64), [5_f64]) };"
            ),
            "let a = { let b = x(y) / 2.0; b - 1.0 + utc(\"(\", 3.0, Some(4.0), [5_f64]) };"
        );
    }

    #[test]
    fn a_function_only_given_out_again_has_the_name_itself() {
        let inner = "/// Adds.\nfn __tsr_m1_add(a: f64, b: &[f64]) -> Result<f64, Error> {\n    ok(a, b)\n}\nfn g() { __tsr_m1_add(1.0, &[]) }";
        let outer = "\n\npub fn add(a: f64, b: &[f64]) -> Result<f64, Error> {\n    __tsr_m1_add(a, b)\n}\n";
        assert_eq!(
            without_forwarders(&format!("{inner}{outer}")),
            "/// Adds.\npub fn add(a: f64, b: &[f64]) -> Result<f64, Error> {\n    ok(a, b)\n}\nfn g() { add(1.0, &[]) }\n\n"
        );
        for other in [
            // Other parameters, another order, something more, or a local that has the name.
            "\n\npub fn add(a: f64, b: Vec<f64>) -> Result<f64, Error> {\n    __tsr_m1_add(a, &b)\n}\n",
            "\n\npub fn add(b: f64, a: &[f64]) -> Result<f64, Error> {\n    __tsr_m1_add(a, b)\n}\n",
            "\n\npub fn add(a: f64, b: &[f64]) -> Result<f64, Error> {\n    log();\n    __tsr_m1_add(a, b)\n}\n",
            "\n\npub fn add(a: f64, b: &[f64]) -> Result<f64, Error> {\n    __tsr_m1_add(a, b)\n}\n\nfn h() { let add = 1; }\n",
        ] {
            let source = format!("{inner}{other}");
            assert_eq!(without_forwarders(&source), source);
        }
    }

    #[test]
    fn made_names_are_written_plainly() {
        assert_eq!(
            plain_names(
                "fn __tsr_m1_total(__tsr_item: u8) { let used = 1; '__tsr_try_1: { __tsr_m2_used(__tsr_item, __TSR_M1_LIMIT); break '__tsr_try_1 } }\nfn __tsr_m2_used() { __tsr_catch!(__tsr_error_of(__tsr_match)); __tsr_text::go(x.total) }\nfn __tsr_m1_both() {} fn __tsr_m2_both() {} fn __tsr_error_of() {} static __TSR_M1_LIMIT: u8 = 1;\nmod __tsr_text { fn a() { super::__tsr_kept } }\nfn b() { let __tsr_kept = 1; }",
                |name| Some(if name.contains('1') { "one" } else { "two" })
            ),
            "fn total(item: u8) { let used = 1; 'try_1: { two_used(item, LIMIT); break 'try_1 } }\nfn two_used() { __tsr_catch!(__tsr_error_of(__tsr_match)); __tsr_text::go(x.total) }\nfn one_both() {} fn two_both() {} fn __tsr_error_of() {} static LIMIT: u8 = 1;\nmod __tsr_text { fn a() { super::__tsr_kept } }\nfn b() { let __tsr_kept = 1; }"
        );
    }

    #[test]
    fn lines_are_indented_by_their_blocks() {
        assert_eq!(
            laid_out(
                "\n\nfn a() {\n  let x = {\n  // {\n    let y = f(|| {\n g(\"\n  }\")\n        });\n    y\n};\n\n\n\n    x\n}\nfn b() {}\npub mod __tsr_x {\n  a\n      .b()\n\n\n}\nfn c() {\n    a\n    .b()\n}"
            ),
            "fn a() {\n    let x = {\n        // {\n        let y = f(|| {\n            g(\"\n  }\")\n        });\n        y\n    };\n\n    x\n}\n\nfn b() {}\npub mod __tsr_x {\n  a\n      .b()\n\n\n}\n\nfn c() {\n    a\n        .b()\n}"
        );
    }

    #[test]
    fn shared_lints_are_allowed_once() {
        assert_eq!(
            hoist_allows("// head\n#[allow(a, b)]\nfn x() {}\n#[allow(a)]\nfn y() {}\n"),
            "// head\n\n// Shapes the TypeScript had, which Rust's tools would remark on.\n#![allow(\n    a,\n    clippy::duplicated_attributes,\n)]\n#[allow(b)]\nfn x() {}\nfn y() {}\n"
        );
    }

    #[test]
    fn names_in_scope_lose_their_paths() {
        assert_eq!(
            shorten(
                "fn f(x: ::core::option::Option<::std::vec::Vec<::core::primitive::u16>>) -> ::core::result::Result<(), self::__tsr_error::Error> { ::core::result::Result::Ok(()) }"
            ),
            "fn f(x: Option<Vec<u16>>) -> Result<(), self::__tsr_error::Error> { Ok(()) }"
        );
        assert_eq!(
            shorten(
                "x as u16; ::core::option::Option::<::core::primitive::u16>::None; ::std::vec![1]; ::std::vec::Vector"
            ),
            "x as u16; Option::<u16>::None; vec![1]; ::std::vec::Vector"
        );
    }

    #[test]
    fn the_programs_own_names_keep_theirs() {
        let own = "struct Option {} fn g(a: ::core::option::Option<self::Option>, b: ::std::vec::Vec<u8>) {}";
        assert_eq!(
            shorten(own),
            "struct Option {} fn g(a: ::core::option::Option<self::Option>, b: Vec<u8>) {}"
        );
        let renamed = "pub use self::vec_2 as Vec; type A = ::std::vec::Vec<u8>;";
        assert_eq!(shorten(renamed), renamed);
    }

    #[test]
    fn text_comments_and_the_runtime_stay() {
        for same in [
            r#"js!("::std::vec::Vec")"#,
            r##"r#"a " ::std::vec::Vec"#"##,
            "// ::std::vec::Vec",
            "mod __tsr_a { fn f() { '{'; let x: ::std::vec::Vec<u8>; } }",
        ] {
            assert_eq!(shorten(same), same);
        }
        assert_eq!(
            shorten("mod __tsr_a { '\\''; \"}\" } type A<'a> = ::std::vec::Vec<&'a u8>;"),
            "mod __tsr_a { '\\''; \"}\" } type A<'a> = Vec<&'a u8>;"
        );
    }
}
