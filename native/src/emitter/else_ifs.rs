//! `else if` in the generated code. TypeScript's `else if` is an `if` in an `else`, and so are the
//! blocks the emitter writes for it; this pass takes the block off where the `if` is all it has.

use super::paths::{part_of_name, runtime_module_end, skipped};

/// Just after the bracket that closes the one at each offset, found in one pass: a ladder of a
/// thousand `if`s has a thousand blocks inside one another.
struct Brackets(std::collections::HashMap<usize, usize>);

impl Brackets {
    fn of(source: &str) -> Self {
        let bytes = source.as_bytes();
        let (mut at, mut open, mut closed) = (0, Vec::new(), std::collections::HashMap::new());
        while at < bytes.len() {
            if let Some(end) = skipped(source, at) {
                at = end;
                continue;
            }
            match bytes[at] {
                b'(' | b'[' | b'{' => open.push(at),
                b')' | b']' | b'}' => {
                    if let Some(start) = open.pop() {
                        closed.insert(start, at + 1);
                    }
                }
                _ => {}
            }
            at += 1;
        }
        Self(closed)
    }

    fn closed(&self, open: usize) -> Option<usize> {
        self.0.get(&open).copied()
    }
}

/// Where the next token starts.
fn token(source: &str, at: usize) -> usize {
    source.len() - source[at..].trim_start().len()
}

/// Whether the word `word` is at `at`.
fn is_word(source: &str, at: usize, word: &str) -> bool {
    source[at..].starts_with(word)
        && !source[at + word.len()..]
            .bytes()
            .next()
            .is_some_and(part_of_name)
}

/// The end of the `if` at `at`, with each `else` it has.
fn end_of_if(source: &str, brackets: &Brackets, mut at: usize) -> Option<usize> {
    let bytes = source.as_bytes();
    loop {
        // The condition, up to the block. (One that has a block of its own is not followed by
        // `else` or the end, so it is left alone.)
        let mut open = at;
        while *bytes.get(open)? != b'{' {
            open = match bytes[open] {
                b'(' | b'[' => brackets.closed(open)?,
                b';' | b'}' | b')' | b']' => return None,
                _ => skipped(source, open).unwrap_or(open + 1),
            };
        }
        let end = brackets.closed(open)?;
        let next = token(source, end);
        if !is_word(source, next, "else") {
            return Some(end);
        }
        let after = token(source, next + "else".len());
        if !is_word(source, after, "if") {
            return (bytes.get(after) == Some(&b'{'))
                .then(|| brackets.closed(after))
                .flatten();
        }
        at = after;
    }
}

/// `source` with `else if c { … }` for `else { if c { … } }`. The runtime's modules stay as they are.
pub(super) fn with_else_ifs(source: &str) -> String {
    let bytes = source.as_bytes();
    let brackets = Brackets::of(source);
    let mut dropped = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if let Some(end) = skipped(source, at).or_else(|| runtime_module_end(source, at)) {
            at = end;
            continue;
        }
        if bytes[at] == b'e'
            && is_word(source, at, "else")
            // (That of `let … else` follows a value.)
            && source[..at].trim_end().ends_with('}')
        {
            let open = token(source, at + "else".len());
            let inner = token(source, open + 1);
            if bytes.get(open) == Some(&b'{')
                && is_word(source, inner, "if")
                && let Some(end) = end_of_if(source, &brackets, inner)
                && bytes.get(token(source, end)) == Some(&b'}')
            {
                dropped.push((open, inner));
                dropped.push((end, token(source, end) + 1));
            }
            at += "else".len();
            continue;
        }
        at += 1;
    }
    dropped.sort_unstable();
    let mut output = String::with_capacity(source.len());
    let mut copied = 0;
    for (from, to) in dropped {
        // (Nested blocks that end together share the space between their ends.)
        if from > copied {
            output.push_str(&source[copied..from]);
        }
        copied = copied.max(to);
    }
    output.push_str(&source[copied..]);
    output
}

#[cfg(test)]
mod tests {
    use super::with_else_ifs;

    #[test]
    fn takes_the_block_off_an_if() {
        for (source, expected) in [
            (
                "if a { b } else { if c { d } }",
                "if a { b } else if c { d }",
            ),
            (
                "if a { b } else {\n  if c { d } else {\n    if e(\"}\") { f } else { g }\n  }\n}\nh",
                "if a { b } else if c { d } else if e(\"}\") { f } else { g }\nh",
            ),
            (
                "if a { b } else { if let Some(x) = c(|| { d }) { e } }",
                "if a { b } else if let Some(x) = c(|| { d }) { e }",
            ),
        ] {
            assert_eq!(with_else_ifs(source), expected);
        }
    }

    #[test]
    fn leaves_what_has_more_than_the_if() {
        for source in [
            "if a { b } else { // why\n if c { d } }",
            "if a { b } else { if c { d } // why\n }",
            "if a { b } else { if c { d } e }",
            "if a { b } else { if c { d } else { e } + 1 }",
            "if a { b } else { (if c { d } else { e }).f() }",
            "if a { b } else { if c { d } else { e }.f() }",
            "if a { b } else { if match c { _ => d } { e } }",
            "if a { b } else { iffy { c } }",
            "let Some(a) = b else { if c { return d } else { return e } };",
            "mod __tsr_x { fn f() { if a { b } else { if c { d } } } }",
        ] {
            assert_eq!(with_else_ifs(source), source);
        }
    }
}
