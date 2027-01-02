//! Runtime functions and constants nothing uses. A block of a runtime (`// @helper`) brings all its
//! functions, of which a program may need one; a constant may have been worked into what used it.
use super::narrowed::closing;
use super::paths::{part_of_name, skipped};
use std::collections::HashSet;

/// `source` without the private constants of the program and the functions of runtime modules that
/// nothing in it names.
pub(super) fn without_unused(source: &str) -> String {
    let mut text = without_constants(source);
    loop {
        let named = named_by_path(&text);
        let mut output = String::with_capacity(text.len());
        let mut from = 0;
        while let Some(found) = text[from..].find("\nmod __tsr_") {
            let start = from + found + 1;
            let Some(open) = text[start..].find('{').map(|at| start + at) else {
                break;
            };
            // (A module ends at a brace that starts its line.)
            let Some(end) = text[open..].find("\n}\n").map(|at| open + at + 1) else {
                break;
            };
            output.push_str(&text[from..open]);
            output.push_str(&without_functions(&text[open..end], &named));
            from = end;
        }
        output.push_str(&text[from..]);
        if output.len() == text.len() {
            return text;
        }
        text = output;
    }
}

/// The names that follow `::`, and all in the lines of a `use`.
fn named_by_path(text: &str) -> HashSet<&str> {
    let mut names: HashSet<&str> = text
        .split("::")
        .skip(1)
        .map(|rest| &rest[..name_end(rest)])
        .collect();
    for line in text.lines().map(str::trim_start) {
        if line.starts_with("use ") || line.starts_with("pub use ") {
            names.extend(line.split(|char: char| !char.is_ascii_alphanumeric() && char != '_'));
        }
    }
    names
}

fn name_end(text: &str) -> usize {
    text.bytes()
        .position(|byte| !part_of_name(byte))
        .unwrap_or(text.len())
}

/// Whether the module `text` calls its function `name`, or gives it to another.
fn used_within(text: &str, name: &str) -> bool {
    text.match_indices(name).any(|(at, _)| {
        let (before, after) = (&text[..at], &text[at + name.len()..]);
        let whole = !before
            .bytes()
            .last()
            .is_some_and(part_of_name)
            // (A method is none of these, what ends a range is.)
            && (!before.ends_with('.') || before.ends_with(".."))
            && !after.bytes().next().is_some_and(part_of_name);
        let line = before.rfind('\n').map_or(0, |end| end + 1);
        let comment = before[line..].contains("//");
        let called = after.starts_with('(') || after.starts_with("::<");
        let given = after.starts_with(')') || after.starts_with(',');
        whole && !comment && !before.ends_with("fn ") && (called || given)
    })
}

fn without_functions(module: &str, named: &HashSet<&str>) -> String {
    let mut output = String::with_capacity(module.len());
    let mut from = 0;
    let mut at = 0;
    while let Some(found) = module[at..].find("\n    ") {
        let line = at + found + 1;
        at = line;
        let declared = &module[line + 4..];
        let declared = declared.strip_prefix("pub(super) ").unwrap_or(declared);
        let declared = declared.strip_prefix("pub ").unwrap_or(declared);
        let Some(rest) = declared.strip_prefix("fn ") else {
            continue;
        };
        let name = &rest[..name_end(rest)];
        if named.contains(name) || used_within(module, name) {
            continue;
        }
        let Some(end) = module[line..].find("\n    }\n").map(|end| line + end + 7) else {
            continue;
        };
        output.push_str(&module[from..documented(module, from, line, "    ")]);
        // (One blank line is between two functions.)
        from = end + usize::from(module[end..].starts_with('\n'));
        at = end - 1;
    }
    output.push_str(&module[from..]);
    output
}

/// Where the documentation and attributes of the item at `line` start.
fn documented(text: &str, from: usize, line: usize, indent: &str) -> usize {
    let mut start = line;
    while start > from {
        let before = text[from..start - 1]
            .rfind('\n')
            .map_or(from, |at| from + at + 1);
        let content = text[before..start].strip_prefix(indent);
        if !content.is_some_and(|line| line.starts_with("//") || line.starts_with("#[")) {
            break;
        }
        start = before;
    }
    start
}

fn without_constants(source: &str) -> String {
    let mut output = String::with_capacity(source.len());
    let mut from = 0;
    let mut at = 0;
    while let Some(found) = source[at..].find("\nconst ") {
        let line = at + found + 1;
        at = line;
        let rest = &source[line + 6..];
        let name = &rest[..name_end(rest)];
        if name.is_empty() || name == "_" || mentions(source, name) > 1 {
            continue;
        }
        let Some(end) = statement_end(source, line) else {
            continue;
        };
        output.push_str(&source[from..documented(source, from, line, "")]);
        from = end + usize::from(source[end..].starts_with('\n'));
        at = end - 1;
    }
    output.push_str(&source[from..]);
    output
}

fn mentions(text: &str, name: &str) -> usize {
    text.match_indices(name)
        .filter(|(at, _)| {
            !text[..*at].bytes().last().is_some_and(part_of_name)
                && !text[at + name.len()..]
                    .bytes()
                    .next()
                    .is_some_and(part_of_name)
        })
        .take(2)
        .count()
}

/// After the line break that follows the semicolon of the item at `at`.
fn statement_end(text: &str, mut at: usize) -> Option<usize> {
    while at < text.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match text.as_bytes()[at] {
            b'(' | b'[' | b'{' => at = closing(text, at)?,
            b';' => return text[at..].starts_with(";\n").then_some(at + 2),
            _ => {}
        }
        at += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::without_unused;

    #[test]
    fn leaves_out_what_nothing_names() {
        let given = "\n/// How deep.\nconst DEEP: f64 = 256.0;\n\nconst WIDE: [f64; 2] = [1.0, 2.0];\n\nfn f() -> f64 {\n    self::__tsr_ops::first(WIDE[0])\n}\n\nmod __tsr_ops {\n    fn inner(at: f64) -> f64 {\n        at\n    }\n\n    /// Uses `at(x)`.\n    pub(super) fn first(x: f64) -> f64 {\n        ALL[..inner(x)]\n    }\n\n    /// Gone.\n    #[inline]\n    pub(super) fn at(x: f64) -> f64 {\n        deeper(x)\n    }\n\n    fn deeper(x: f64) -> f64 {\n        x\n    }\n}\n";
        let wanted = "\nconst WIDE: [f64; 2] = [1.0, 2.0];\n\nfn f() -> f64 {\n    self::__tsr_ops::first(WIDE[0])\n}\n\nmod __tsr_ops {\n    fn inner(at: f64) -> f64 {\n        at\n    }\n\n    /// Uses `at(x)`.\n    pub(super) fn first(x: f64) -> f64 {\n        ALL[..inner(x)]\n    }\n\n}\n";
        assert_eq!(without_unused(given), wanted);
    }
}
