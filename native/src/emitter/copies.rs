//! A copy of an object with some fields changed, as one writes it: `Run { text: f(run), bold: run.bold }`.
//! What JavaScript reads before it runs `f` is in locals of their own, `{ let __tsr_property0 = run.bold;
//! Run { text: f(run), bold: __tsr_property0 } }`. Rust gives the fields their values in the order they are
//! written in, so those come first instead. This is done to the finished text, as `narrowed` is.
use super::narrowed::closing;
use super::paths::{part_of_name, skipped};

const START: &str = "{ let __tsr_property";

/// Methods that give what is held until the end of the statement it is used in.
const HELD: [&str; 12] = [
    "as_mut",
    "as_ref",
    "as_slice",
    "borrow",
    "borrow_mut",
    "iter",
    "iter_mut",
    "keys",
    "lock",
    "read",
    "values",
    "write",
];

const DEFINED: &str = ".expect(\"value is not undefined\")";

/// `source` with the values of copied fields where the fields are.
pub(super) fn with_fields_in_order(source: &str) -> String {
    let mut text = source.to_owned();
    let mut at = 0;
    while let Some(found) = text[at..].find(START) {
        let from = at + found;
        at = from + 1;
        // (In a text or a comment it is none.)
        let line = text[..from].rfind('\n').map_or(0, |end| end + 1);
        if in_text(&text, line, from) {
            continue;
        }
        if let Some((end, new)) = copied(&text, from) {
            // (`break 'a ({ .. })` has parentheses for the block alone.)
            let enclosed = !new.starts_with('{')
                && text[end..].starts_with(')')
                && text[..from].strip_suffix('(').is_some_and(takes_value);
            let (from, end) = if enclosed {
                (from - 1, end + 1)
            } else {
                (from, end)
            };
            text.replace_range(from..end, &new);
            at = from;
            if new.starts_with(START) {
                at += 1;
            }
        }
    }
    text
}

/// Whether `before` ends with what takes a value to the end of the statement.
fn takes_value(before: &str) -> bool {
    let Some(before) = before.strip_suffix(' ') else {
        return false;
    };
    let word = before.trim_end_matches(|last: char| last.is_ascii_alphanumeric() || last == '_');
    before.ends_with(" =")
        || before.ends_with("=>")
        || before.ends_with("return")
        || before.ends_with("break")
        || word.ends_with("break '")
}

fn in_text(text: &str, line: usize, from: usize) -> bool {
    let mut at = line;
    while at < from {
        at = skipped(text, at).unwrap_or(at + 1);
    }
    at > from
}

struct Local<'t> {
    name: &'t str,
    /// `let name: T = value;`
    statement: &'t str,
    value: &'t str,
}

/// The blocks at `from`, each a local and the next block, as one block or none at all.
fn copied(text: &str, from: usize) -> Option<(usize, String)> {
    let end = closing(text, from)? + 1;
    let mut locals: Vec<Local> = Vec::new();
    let (mut open, mut close) = (from, end - 1);
    let body = loop {
        let inner = text[open + 1..close].trim();
        let start = open + 1 + text[open + 1..close].find(inner)?;
        if !inner.starts_with("let ") {
            break inner;
        }
        let stop = statement_end(text, start, close)?;
        let statement = &text[start..stop];
        let (declared, value) = statement[4..statement.len() - 1].split_once(" = ")?;
        let name = declared.split(':').next()?;
        if !name.bytes().all(part_of_name) {
            return None;
        }
        locals.push(Local {
            name,
            statement,
            value,
        });
        let rest = text[stop..close].trim();
        let start = stop + text[stop..close].find(rest)?;
        if rest.starts_with("{ let ") && closing(text, start) == Some(start + rest.len() - 1) {
            (open, close) = (start, start + rest.len() - 1);
            continue;
        }
        break rest;
    };
    let mut body = body.to_owned();
    let mut moved = Vec::new();
    while let Some(local) = locals.last() {
        if !plain(local.value) {
            break;
        }
        let Some(without) = without_field(&body, local.name) else {
            break;
        };
        moved.insert(0, format!("{}: {}", without.1, local.value));
        body = without.0;
        locals.pop();
    }
    if moved.is_empty() && locals.len() < 2 {
        return None;
    }
    if !moved.is_empty() {
        let at = literal(&body)?.0;
        let rest = body[at..].trim_start();
        let comma = if rest.starts_with('}') { " " } else { ", " };
        body = format!("{} {}{comma}{rest}", &body[..at], moved.join(", "));
    }
    if locals.is_empty() {
        let before = text[..from].trim_end();
        let bare = before.ends_with(['(', ',', '[', '{', ';', '|'])
            || before.ends_with("=>")
            || before.ends_with(" =")
            || before.ends_with(" return")
            // (What follows a block on a line of its own.)
            || before.ends_with('}') && text[before.len()..from].contains('\n');
        return Some((end, if bare { body } else { format!("{{ {body} }}") }));
    }
    let statements: Vec<&str> = locals.iter().map(|local| local.statement).collect();
    Some((end, format!("{{ {} {body} }}", statements.join(" "))))
}

/// Where the statement at `at` ends, after its semicolon.
fn statement_end(text: &str, mut at: usize, close: usize) -> Option<usize> {
    while at < close {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match text.as_bytes()[at] {
            b'(' | b'[' | b'{' => at = closing(text, at)?,
            b';' => return Some(at + 1),
            _ => {}
        }
        at += 1;
    }
    None
}

/// Whether a value is only read: a field or what a method without arguments gives, which holds on
/// to nothing.
fn plain(value: &str) -> bool {
    let value = value.replace(DEFINED, "");
    let mut parts = value.split('.').peekable();
    while let Some(part) = parts.next() {
        let name = part.strip_suffix("()").unwrap_or(part);
        let last = parts.peek().is_none();
        if name.is_empty() || !name.bytes().all(part_of_name) {
            return false;
        }
        // (A reference to a field is no more than that where the field is read next.)
        if part.ends_with("()") && HELD.contains(&name) && (last || name != "as_ref") {
            return false;
        }
    }
    true
}

/// The literal of a struct that `body` is, perhaps as the argument of calls: where its fields start
/// and where its brace closes.
fn literal(body: &str) -> Option<(usize, usize)> {
    let open = body.find('{')?;
    let before = body[..open].strip_suffix(' ')?;
    if before.is_empty()
        || !before
            .bytes()
            .all(|byte| part_of_name(byte) || matches!(byte, b':' | b'(' | b'<' | b'>' | b','))
        || before.ends_with('(')
    {
        return None;
    }
    let close = closing(body, open)?;
    body[close + 1..]
        .bytes()
        .all(|byte| byte == b')')
        .then_some((open + 1, close))
}

/// `body` without the field that `name` is the value of, and that field, where it is read nowhere
/// else.
fn without_field(body: &str, name: &str) -> Option<(String, String)> {
    let (open, close) = literal(body)?;
    let mut fields = Vec::new();
    let mut from = open;
    let mut at = open;
    let mut found = None;
    while at <= close {
        if let Some(end) = skipped(body, at) {
            at = end;
            continue;
        }
        match body.as_bytes()[at] {
            b'(' | b'[' | b'{' => at = closing(body, at)?,
            b',' | b'}' => {
                let field = body[from..at].trim();
                match field.split_once(": ") {
                    Some((key, value)) if value == name && found.is_none() => {
                        found = Some(key.to_owned());
                    }
                    _ if mentions(field, name) => return None,
                    _ if field.is_empty() => {}
                    _ => fields.push(field),
                }
                from = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    // (A function in a generic argument, or a pattern, is no list of fields.)
    // (A field named as its value is written once: `Run { text }`.)
    if fields
        .iter()
        .any(|field| !field.contains(": ") && !field.bytes().all(part_of_name))
    {
        return None;
    }
    let rest = if fields.is_empty() {
        String::from(" ")
    } else {
        format!(" {} ", fields.join(", "))
    };
    Some((format!("{}{rest}{}", &body[..open], &body[close..]), found?))
}

fn mentions(text: &str, name: &str) -> bool {
    text.match_indices(name).any(|(at, _)| {
        !text[..at].bytes().last().is_some_and(part_of_name)
            && !text[at + name.len()..]
                .bytes()
                .next()
                .is_some_and(part_of_name)
    })
}

#[cfg(test)]
mod tests {
    use super::with_fields_in_order;

    #[test]
    fn writes_fields_in_the_order_they_are_read() {
        for (given, wanted) in [
            (
                "let a = { let __tsr_property2 = run.bold; { let __tsr_property1 = run.tags.clone(); Run { text: f(run), bold: __tsr_property2, tags: __tsr_property1 } } };",
                "let a = Run { bold: run.bold, tags: run.tags.clone(), text: f(run) };",
            ),
            (
                "{\n    { let __tsr_property0 = run.tags(); Handle::new(RunTsrObject::Run { tags: __tsr_property0, text: g()? }) }\n}",
                "{\n    Handle::new(RunTsrObject::Run { tags: run.tags(), text: g()? })\n}",
            ),
            (
                "break 'a ({ let __tsr_property0 = a.b; R { c: __tsr_property0 } });",
                "break 'a R { c: a.b };",
            ),
            (
                "{\n    if b {\n        c();\n    }\n    { let __tsr_property0 = a.b; R { c: __tsr_property0 } }\n}",
                "{\n    if b {\n        c();\n    }\n    R { c: a.b }\n}",
            ),
            // A block that something asks for stays one.
            (
                "if b { let __tsr_property0 = a.b; R { c: __tsr_property0 } } else { c }",
                "if b { R { c: a.b } } else { c }",
            ),
            // What runs code, or is read twice, keeps its local, and so does all before it.
            (
                "x({ let __tsr_property3 = a.b; { let __tsr_property2 = h()?; { let __tsr_property1 = a.c; R { n: __tsr_property1, m: __tsr_property2, k: __tsr_property3 } } } })",
                "x({ let __tsr_property3 = a.b; let __tsr_property2 = h()?; R { n: a.c, m: __tsr_property2, k: __tsr_property3 } })",
            ),
            (
                "x({ let __tsr_property3 = a.b; R { n: __tsr_property3, m: __tsr_property3 + 1.0 } })",
                "x({ let __tsr_property3 = a.b; R { n: __tsr_property3, m: __tsr_property3 + 1.0 } })",
            ),
            (
                "x({ let __tsr_property3 = a.iter(); R { n: __tsr_property3 } })",
                "x({ let __tsr_property3 = a.iter(); R { n: __tsr_property3 } })",
            ),
            (
                "x(\"{ let __tsr_property3 = a.b; R { n: __tsr_property3 } }\")",
                "x(\"{ let __tsr_property3 = a.b; R { n: __tsr_property3 } }\")",
            ),
        ] {
            assert_eq!(with_fields_in_order(given), wanted);
        }
    }
}
