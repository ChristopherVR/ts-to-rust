//! Short names in the generated code. The emitter writes `::std::vec::Vec<::core::primitive::u16>`,
//! which holds whatever the program calls its own types; where the program has no `Vec` of its
//! own, this pass writes `Vec<u16>`.

use std::collections::HashSet;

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

const fn part_of_name(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte >= 0x80
}

/// The end of the string, character, lifetime or comment at `at`, if there is one.
fn skipped(text: &str, at: usize) -> Option<usize> {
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
    let mut before = "";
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
        if DEFINES.contains(&before) || bound || renamed {
            names.insert(name);
        }
        before = name;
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
];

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

/// `source` with the runtime's types imported by name, other paths without their `self::`, and
/// whole numbers written `3.0` instead of `3_f64`. What the program calls its own things stays.
pub(super) fn readable(source: &str) -> String {
    let names = defined(source);
    let mut used = Vec::new();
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
                    if !used.contains(known) {
                        used.push(*known);
                    }
                    return replace(known.0.len(), known.1);
                }
                return if import {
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
        let token = &source[at..end];
        if token == "let" {
            untyped = untyped.max(untyped_let(source, end).unwrap_or(0));
        }
        if let Some(digits) = token.strip_suffix("_f64")
            && !digits.is_empty()
            && digits.len() <= 15
            && digits.bytes().all(|byte| byte.is_ascii_digit())
            && at >= untyped
            && typed_elsewhere(source, at, end)
        {
            return replace(token.len(), &format!("{digits}.0"));
        }
        end
    });
    output.push_str(&source[copied..]);
    if used.is_empty() {
        return output;
    }
    used.sort_unstable();
    let imports: String = used
        .iter()
        .map(|(path, _)| format!("use {path};\n"))
        .collect();
    let at = after_header(&output);
    output.insert_str(at, &format!("\n{imports}"));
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
    let mut counts = std::collections::BTreeMap::<String, usize>::new();
    for lint in source.lines().filter_map(lints).flatten() {
        *counts.entry(lint).or_default() += 1;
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
    use super::{hoist_allows, readable, shorten};

    #[test]
    fn the_runtime_types_are_imported() {
        assert_eq!(
            readable(
                "// head\n// Cargo dependency: a = \"1\"\nfn f(d: self::__tsr_date::Date) -> Result<(), self::__tsr_error::Error> { self::__tsr_int_ops::go(3_f64, 1.5_f64, 2_f64.max(x), (4_f64).abs()) }\nmod __tsr_date { self::__tsr_error::Error; 1_f64 }"
            ),
            "// head\n// Cargo dependency: a = \"1\"\n\nuse self::__tsr_date::Date;\nuse self::__tsr_error::Error;\nfn f(d: Date) -> Result<(), Error> { __tsr_int_ops::go(3.0, 1.5_f64, 2_f64.max(x), (4_f64).abs()) }\nmod __tsr_date { self::__tsr_error::Error; 1_f64 }"
        );
        assert_eq!(
            readable(
                "// head\nstruct Date {} fn f(a: self::__tsr_date::Date, b: self::Date, c: self::LIMIT) {}"
            ),
            "// head\nstruct Date {} fn f(a: __tsr_date::Date, b: Date, c: self::LIMIT) {}"
        );
    }

    #[test]
    fn numbers_keep_the_types_others_take_from_them() {
        for kept in [
            "let index = 0_f64; index.fract()",
            "let (a, mut b) = (f::<u8>(1_f64), { 2_f64 });",
            "set_timeout(1e+21_f64, -1e-7_f64)",
            "[-1_f64, x].into_iter().fold(",
            "match 1_f64 { x => x.fract() }",
        ] {
            assert_eq!(readable(kept), kept);
        }
        assert_eq!(
            readable(
                "let index: f64 = 0_f64; if let Some(a) = b { f(&[1_f64, 2_f64]) } vec![1_f64, 2_f64].len()"
            ),
            "let index: f64 = 0.0; if let Some(a) = b { f(&[1.0, 2.0]) } vec![1_f64, 2.0].len()"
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
