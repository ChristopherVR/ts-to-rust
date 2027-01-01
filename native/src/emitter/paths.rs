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

#[cfg(test)]
mod tests {
    use super::shorten;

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
