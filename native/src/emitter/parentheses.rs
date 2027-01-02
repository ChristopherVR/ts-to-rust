//! Parentheses in the generated code. The emitter puts every operand in parentheses, which is right
//! whatever the operand is; this pass takes off those that change nothing: the code without them is
//! parsed as the same expression.

use super::paths::{part_of_name, runtime_module_end, skipped, waits};

const CAST: u8 = 12;
const PRODUCT: u8 = 11;
const SUM: u8 = 10;
const COMPARISON: u8 = 7;
const AND: u8 = 6;
const OR: u8 = 5;

/// What stands on one side of a pair of parentheses.
#[derive(Clone, Copy, PartialEq)]
enum Side {
    /// Nothing that could take a part of the expression.
    Free,
    Operator(u8),
    /// Something else: a method call, a cast, a unary or bit operator.
    Other,
}

/// How tightly the binary operator `token` binds, for the operators whose order every reader knows.
fn binding(token: &str) -> Option<u8> {
    Some(match token {
        "*" | "/" | "%" => PRODUCT,
        "+" | "-" => SUM,
        "==" | "!=" | "<" | "<=" | ">" | ">=" => COMPARISON,
        "&&" => AND,
        "||" => OR,
        _ => return None,
    })
}

/// An open bracket, and what was found directly within it.
struct Frame {
    open: usize,
    parenthesis: bool,
    left: Side,
    /// The arguments of a call, a macro or a pattern.
    call: bool,
    operators: Vec<u8>,
    remainder: bool,
    /// Something that is no operand or known operator: a block, a list, a range, a closure.
    other: bool,
    /// Where its first operand starts, once the parentheses around that are taken off.
    first: usize,
}

/// Words an expression that reaches as far as it can starts with, and words of types.
const LEADING: &[&str] = &[
    "if", "match", "unsafe", "return", "loop", "while", "for", "move", "async", "break", "dyn",
    "impl", "mut", "ref", "let", "fn", "static", "const", "continue", "yield",
];

fn word(text: &str) -> &str {
    let len = text.bytes().take_while(|byte| part_of_name(*byte)).count();
    &text[..len]
}

/// Where the code goes on at or after `at`: not in space or comments.
fn code(source: &str, mut at: usize) -> usize {
    loop {
        at = source.len() - source[at..].trim_start().len();
        match skipped(source, at) {
            Some(end) if source.as_bytes()[at] == b'/' => at = end,
            _ => return at,
        }
    }
}

/// What is before the parenthesis at `open`, where the code before it ends at `code`, and whether
/// that makes it one of a call.
fn before(source: &str, open: usize, code: usize) -> (Side, bool) {
    let text = &source[..code];
    let Some(last) = text.bytes().last() else {
        return (Side::Free, false);
    };
    if code == open {
        let negated = last == b'!' && !text[..open - 1].bytes().last().is_some_and(part_of_name);
        let call =
            !negated && (part_of_name(last) || matches!(last, b')' | b']' | b'>' | b'$' | b'!'));
        // (An end of a range takes all there is.)
        let free =
            matches!(last, b'(' | b'[' | b'{') || text.ends_with("..") || text.ends_with("..=");
        return (if free { Side::Free } else { Side::Other }, call);
    }
    if part_of_name(last) {
        let start = text
            .bytes()
            .rposition(|byte| !part_of_name(byte))
            .map_or(0, |at| at + 1);
        let free = matches!(&text[start..], "return" | "if" | "while" | "match" | "in");
        return (if free { Side::Free } else { Side::Other }, false);
    }
    if matches!(last, b',' | b';' | b'{' | b'(' | b'[' | b'}') || text.ends_with("=>") {
        return (Side::Free, false);
    }
    let start = text
        .bytes()
        .rposition(|byte| byte.is_ascii_whitespace())
        .map_or(0, |at| at + 1);
    let token = &text[start..];
    // The body of a closure: `|a, b| (a + b)`.
    if token.strip_suffix('|').is_some_and(|parameters| {
        parameters
            .bytes()
            .last()
            .is_some_and(|byte| part_of_name(byte) || matches!(byte, b')' | b']' | b'>'))
    }) {
        return (Side::Free, false);
    }
    if let Some(level) = binding(token) {
        // (`|| (a + b)` may be a closure's body.)
        let operand = text[..start].trim_end().bytes().last().is_some_and(|byte| {
            part_of_name(byte) || matches!(byte, b')' | b']' | b'}' | b'"' | b'?')
        });
        return (
            if operand {
                Side::Operator(level)
            } else {
                Side::Other
            },
            false,
        );
    }
    let assigned = matches!(token, "=" | "+=" | "-=" | "*=" | "/=" | "%=")
        || token.ends_with(':') && !token.ends_with("::");
    (if assigned { Side::Free } else { Side::Other }, false)
}

/// What is after the parenthesis closed just before `at`.
fn after(source: &str, at: usize) -> Side {
    let text = &source[at..];
    let rest = &source[code(source, at)..];
    if rest.starts_with([')', ']', ',', ';', '}', '{'])
        && (text.len() == rest.len() || !rest.starts_with(','))
    {
        return Side::Free;
    }
    if rest.is_empty() || rest.starts_with("=>") {
        return Side::Free;
    }
    if text.len() == rest.len() {
        return Side::Other;
    }
    let token = rest.split_ascii_whitespace().next().unwrap_or_default();
    binding(token).map_or(Side::Other, Side::Operator)
}

/// Whether the parentheses of `frame`, closed just before `at`, can be left out.
fn needless(source: &str, frame: &Frame, at: usize) -> bool {
    if !frame.parenthesis || frame.call || frame.other || frame.first + 1 == at {
        return false;
    }
    let start = &source[frame.first..];
    let first = start.as_bytes()[0];
    if LEADING.contains(&word(start)) {
        return false;
    }
    let right = after(source, at);
    let Some(low) = frame.operators.iter().copied().min() else {
        // (`(!done) || b`.)
        let logical = |side| matches!(side, Side::Free | Side::Operator(AND | OR));
        if first == b'!' {
            return logical(frame.left) && logical(right);
        }
        // (`(-a) * b`.)
        if first == b'-'
            && frame.left == Side::Free
            && matches!(right, Side::Operator(PRODUCT | SUM))
        {
            return true;
        }
        // One operand: a name, a path or a call. (`(object.callback)(value)` calls a field.)
        return (first.is_ascii_alphabetic() || matches!(first, b'_' | b':' | b'('))
            && !source[at..].starts_with(['(', '{']);
    };
    if matches!(first, b'&' | b'|') || first == b'-' && frame.left != Side::Free {
        return false;
    }
    if frame.left == Side::Other || right == Side::Other {
        return false;
    }
    let logical = low == AND || low == OR;
    if logical {
        // (`if let Some(x) = (a && b)`.)
        let line = &source[source[..frame.open].rfind('\n').map_or(0, |at| at + 1)..frame.open];
        if line.contains("let ")
            && source[..frame.open].trim_end().ends_with('=')
            && !line.trim_start().starts_with("let ")
        {
            return false;
        }
    }
    let outer = |side: Side| match side {
        Side::Operator(level) => level,
        _ => 0,
    };
    let (left, next) = (outer(frame.left), outer(right));
    // (`a as f64 < b` reads `<` as the start of type arguments.)
    if frame.operators.last() == Some(&CAST)
        && source[at..].trim_start().starts_with('<')
        && !source[at..].trim_start().starts_with("<=")
    {
        return false;
    }
    // (Readers need not know which of `&&` and `||`, or of `*` and `%`, comes first.)
    if low == AND && (left == OR || next == OR) || frame.remainder && left.max(next) >= SUM {
        return false;
    }
    let same = |level: u8| level == low;
    (low > left || logical && same(left))
        && (low > next
            || logical && same(next)
            || matches!(low, SUM | PRODUCT) && same(next) && left < low)
}

/// `source` with `f(a)` for `f({ a })`.
fn without_braces(source: &str) -> String {
    let mut output = String::with_capacity(source.len());
    let (mut at, mut copied) = (0, 0);
    while at < source.len() {
        if let Some(end) = skipped(source, at).or_else(|| runtime_module_end(source, at)) {
            at = end;
            continue;
        }
        let here = at;
        at += 1;
        if here < copied
            || !source.is_char_boundary(at)
            || !source.as_bytes()[here..].starts_with(b"({")
            || !source[..here].bytes().last().is_some_and(part_of_name)
        {
            continue;
        }
        // (Only what is one expression on one line, without text in it.)
        let block = &source[here + 1..];
        let mut depth = 0usize;
        let Some(end) = block
            .bytes()
            .take_while(|byte| !matches!(byte, b';' | b'"' | b'\''))
            .position(|byte| {
                match byte {
                    b'{' | b'(' | b'[' => depth += 1,
                    b'}' | b')' | b']' => depth = depth.saturating_sub(1),
                    _ => {}
                }
                depth == 0
            })
        else {
            continue;
        };
        let inner = block[1..end].trim();
        if !block[end..].starts_with("})")
            || inner.is_empty()
            || inner.contains(['\n', '#'])
            || inner.contains("/*")
            || inner.contains("//")
            // (Without its braces, `Ok({ f()? })` would be `f()`, if both fail with one type.)
            || inner.ends_with('?') && source[..here].ends_with("Ok")
            || waits(source, here + 1 + end + 1)
        {
            continue;
        }
        output.push_str(&source[copied..=here]);
        output.push_str(inner);
        copied = here + 1 + end + 1;
        at = here + 1;
    }
    output.push_str(&source[copied..]);
    output
}

/// `source` without the parentheses its own code does not need. The runtime's modules stay as they are.
pub(super) fn without_parentheses(source: &str) -> String {
    let source = &without_braces(source);
    let bytes = source.as_bytes();
    let mut dropped = Vec::new();
    let mut frames = Vec::<Frame>::new();
    let mut at = 0;
    // Where the last thing was found, and where the code before `at` ends.
    let (mut last, mut ended) = (0, 0);
    while at < bytes.len() {
        let skip = skipped(source, at);
        if last < at {
            let comment = bytes[last] == b'/' && skipped(source, last).is_some();
            if !comment && !bytes[last].is_ascii_whitespace() {
                ended = at;
            }
            last = at;
        }
        if let Some(end) = skip.or_else(|| runtime_module_end(source, at)) {
            at = end;
            continue;
        }
        let byte = bytes[at];
        match byte {
            b'(' | b'[' | b'{' => {
                if byte == b'{'
                    && let Some(frame) = frames.last_mut()
                {
                    frame.other = true;
                }
                let (left, call) = if byte == b'(' {
                    before(source, at, ended)
                } else {
                    (Side::Other, true)
                };
                frames.push(Frame {
                    open: at,
                    parenthesis: byte == b'(',
                    left,
                    call,
                    operators: Vec::new(),
                    remainder: false,
                    other: false,
                    first: code(source, at + 1),
                });
            }
            b')' | b']' | b'}' => {
                if let Some(frame) = frames.pop()
                    && needless(source, &frame, at + 1)
                {
                    dropped.push(frame.open);
                    dropped.push(at);
                    if let Some(outer) = frames.last_mut() {
                        if frame.open == outer.first {
                            outer.first = frame.first;
                        }
                        outer.operators.extend(frame.operators);
                        outer.remainder |= frame.remainder;
                    }
                }
            }
            b',' | b';' | b'|' => {
                if let Some(frame) = frames.last_mut() {
                    frame.other = true;
                }
            }
            b'.' if source[at..].starts_with("..") => {
                if let Some(frame) = frames.last_mut() {
                    frame.other = true;
                }
                at += 2;
                continue;
            }
            b':' => {
                if source[at..].starts_with("::") {
                    at += 2;
                    continue;
                }
                if let Some(frame) = frames.last_mut() {
                    frame.other = true;
                }
            }
            byte if byte.is_ascii_whitespace() => {
                let rest = &source[at + 1..];
                let token = rest
                    .split(|char: char| char.is_ascii_whitespace())
                    .next()
                    .unwrap_or_default();
                let comment = token.starts_with("//") || token.starts_with("/*");
                let marks = !comment
                    && !token.is_empty()
                    && token.bytes().all(|byte| b"+-*/%=<>!&|^".contains(&byte));
                let spaced =
                    rest[token.len()..].starts_with(|char: char| char.is_ascii_whitespace());
                if spaced
                    && (marks || token == "as")
                    && let Some(frame) = frames.last_mut()
                {
                    match binding(token) {
                        Some(level) => frame.operators.push(level),
                        None if token == "as" => frame.operators.push(CAST),
                        None => frame.other = true,
                    }
                    frame.remainder |= token == "%";
                    at += 1 + token.len();
                    (last, ended) = (at, at);
                    continue;
                }
            }
            _ => {}
        }
        at += 1;
    }
    dropped.sort_unstable();
    let mut output = String::with_capacity(source.len());
    let mut copied = 0;
    for at in dropped {
        output.push_str(&source[copied..at]);
        copied = at + 1;
    }
    output.push_str(&source[copied..]);
    output
}

#[cfg(test)]
mod tests {
    use super::without_parentheses;

    #[track_caller]
    fn becomes(source: &str, expected: &str) {
        let source = format!("fn f() {{\n{source}\n}}\n");
        assert_eq!(
            without_parentheses(&source),
            format!("fn f() {{\n{expected}\n}}\n")
        );
    }

    #[track_caller]
    fn stays(source: &str) {
        becomes(source, source);
    }

    #[test]
    fn leaves_out_what_precedence_gives() {
        becomes(
            "(((p.x >= r.x) && (p.x <= (r.x + r.width))) && (p.y >= r.y)) && (p.y <= (r.y + 1.0))",
            "p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + 1.0",
        );
        becomes(
            "let d = ((a.x - o.x) * (b.y - o.y)) - ((a.y - o.y) * (b.x - o.x));",
            "let d = (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);",
        );
        becomes("return ((a + b) - c);", "return a + b - c;");
        becomes("if ((a) == (b)) { c }", "if a == b { c }");
        becomes("f((a + b), (c as f64))", "f(a + b, c as f64)");
        becomes(
            "let n = (xs.len() as f64) > 1.0;",
            "let n = xs.len() as f64 > 1.0;",
        );
    }

    #[test]
    fn leaves_out_those_of_one_operand() {
        becomes(
            "let s = (number_text(v)).as_slice();",
            "let s = number_text(v).as_slice();",
        );
        becomes(
            "while (v).is_some_and(truthy) { g((x)); }",
            "while v.is_some_and(truthy) { g(x); }",
        );
        becomes("let n = !(v.is_some());", "let n = !v.is_some();");
        becomes("(!(a == 0.0)) || b", "!(a == 0.0) || b");
        becomes("(!a) == b", "(!a) == b");
    }

    #[test]
    fn keeps_what_decides_the_order() {
        stays("a - (b - c)");
        stays("a + (b + c)");
        stays("(a + b) * c");
        becomes("((a + b)) * c", "(a + b) * c");
        stays("a * (b * c)");
        stays("(a == b) == c");
        stays("(a && b) || c");
        stays("(a % b) * c");
        stays("-(a + b)");
        stays("!(a < b)");
        stays("(a + b).sqrt()");
        stays("(a + b) as f64");
        stays("(a as f64) < b");
        stays("x + (-y * z)");
        stays("(a & b) == c");
    }

    #[test]
    fn leaves_out_braces_around_an_argument() {
        becomes("Ok({ a - b })", "Ok(a - b)");
        becomes("Ok({\n    a - b\n})", "Ok(a - b)");
        becomes("f({ if a { b } else { c } })", "f(if a { b } else { c })");
        stays("f({ let a = b; a })");
        stays("f({ g(); })");
        stays("vec!({ a })");
        stays("f({ a }, b)");
        stays("let script = r#\"f({ a })\"#; // g({ a })");
    }

    #[test]
    fn keeps_other_forms() {
        stays("(o.callback)(value);");
        stays("let p = (a, b);");
        stays("for i in (0..n).rev() {}");
        stays("(if a { b } else { c }) + d");
        stays("({ a }) + d");
        becomes("let f = |v| (v + 1.0);", "let f = |v| v + 1.0;");
        becomes("for i in 0..(a + b) {}", "for i in 0..a + b {}");
        stays("let f = || (v + 1.0);");
        stays("(|v| v + 1.0)(2.0)");
        stays("let x = (-1.0).abs();");
        stays("if let Some(x) = (a && b) {}");
        stays("let Some(x) = (a || b) else { return };");
        stays("Some(())");
        stays("\"((a))\"");
    }

    #[test]
    fn comments_change_nothing() {
        becomes("f(/* (a) */ (a // (b)\n))", "f(/* (a) */ a // (b)\n)");
        becomes(
            "x = {\n// why\n(a % 2.0) == 1.0 }",
            "x = {\n// why\na % 2.0 == 1.0 }",
        );
        becomes(
            "x + // why\n(a * b) // (so)\n + c",
            "x + // why\na * b // (so)\n + c",
        );
        stays("x * // why\n(a + b)");
        stays("(a + b) // why\n * c");
        stays("(/* why */ a, b)");
        stays("x(/* why */)");
        stays("(/* why */ -a).abs()");
    }

    #[test]
    fn leaves_the_runtime_alone() {
        let source = "pub mod __tsr_ops {\nfn g() { ((a + b)) }\n}\nfn f() { (a) + b }\n";
        assert_eq!(
            without_parentheses(source),
            "pub mod __tsr_ops {\nfn g() { ((a + b)) }\n}\nfn f() { a + b }\n"
        );
    }
}
