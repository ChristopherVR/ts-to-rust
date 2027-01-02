//! Calls and constructors as one writes them, where the emitter names their parts first to keep
//! JavaScript's order.

use super::classes::{is_chain, names};
use super::paths::{part_of_name, skipped, waits};

/// `source` with these forms in their short way:
///
/// - `{ let callee = f.clone(); (callee.0)(x)? }` as `f(x)?`
/// - `{ let object = a.b(); object.c() }` as `a.b().c()`
/// - `operand(key, |key| map.get(key))` as `map.get(key)`
/// - `F { 0: Arc::new(closure), 1: Default::default(), 2: 0 }` as `F::new(Arc::new(closure))`
/// - `Vec::<T>::new()` as `Vec::new()` where the type of the variable says `T`
///
/// A block lets go of what it names at its end. The blocks of a statement that waits stay for that.
pub(super) fn tidy(source: &str) -> String {
    tidied(source, false)
}

/// `source`, a part of a statement that waits after it if `waiting`.
fn tidied(source: &str, waiting: bool) -> String {
    let bytes = source.as_bytes();
    let mut output = String::with_capacity(source.len());
    let (mut at, mut copied) = (0, 0);
    // What the last text that is not blank ends with.
    let mut last = b';';
    while at < bytes.len() {
        if let Some(end) = skipped(source, at) {
            at = end;
            continue;
        }
        let rest = &source[at..];
        let waits = |len: usize| waiting || waits(source, at + len);
        let short = match bytes[at] {
            b'{' => call(rest)
                .or_else(|| lent(rest))
                .or_else(|| member(rest, matches!(last, b'{' | b'}' | b';')))
                // (A whole statement holds nothing after it.)
                .filter(|(text, len)| text.ends_with(';') || !waits(*len)),
            b's' if !source[..at].bytes().last().is_some_and(part_of_name) => {
                read(rest).or_else(|| function(rest))
            }
            b':' if rest.starts_with(OK) => passed(rest).filter(|(_, len)| !waits(*len)),
            b':' if rest.starts_with("::<") => typed(source, at),
            _ => None,
        };
        if let Some((text, len)) = short {
            output.push_str(&source[copied..at]);
            // (What is in it may hold more of them.)
            output.push_str(&tidied(&text, waits(len)));
            last = text.bytes().last().unwrap_or(last);
            at += len;
            copied = at;
            continue;
        }
        if !bytes[at].is_ascii_whitespace() {
            last = bytes[at];
        }
        at += 1;
    }
    output.push_str(&source[copied..]);
    output
}

const OK: &str = "::core::result::Result::Ok(";

/// `f(x)` for `Ok(f(x)?)`, where `text` starts with that.
fn passed(text: &str) -> Option<(String, usize)> {
    let open = OK.len() - 1;
    let end = open + closed(&text[open..])?;
    let value = tidy(&text[open + 1..end]);
    let value = match value.strip_prefix("{ ") {
        Some(block) => block.strip_suffix("? }")?,
        None => value.strip_suffix('?')?,
    };
    let block = text[open + 1..].starts_with('{');
    (calls_value(value) || block && is_chain(value)).then(|| (value.to_owned(), end + 1))
}

/// Whether `text` is one call of a function value: `(f.0)(x)` or `(s.name)(x)`.
fn calls_value(text: &str) -> bool {
    let arguments = text
        .starts_with('(')
        .then(|| closed(text))
        .flatten()
        .filter(|end| {
            let callee = &text[1..*end];
            callee.ends_with(".0") || callee.bytes().all(|b| part_of_name(b) || b == b'.')
        })
        .map(|end| &text[end + 1..]);
    arguments.is_some_and(|rest| rest.starts_with('(') && closed(rest) == Some(rest.len() - 1))
}

/// Where the bracket that `text` starts with is closed.
fn closed(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let (mut at, mut depth) = (0, 0usize);
    while at < bytes.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match bytes[at] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
        at += 1;
    }
    None
}

/// A call of a function value, whose block `text` starts with.
fn call(text: &str) -> Option<(String, usize)> {
    let body = text.strip_prefix("{ let __tsr_callee")?;
    let digits = body.bytes().take_while(u8::is_ascii_digit).count();
    let (held, body) = body.split_at(digits);
    let body = body.strip_prefix(" = ")?;
    let (callee, body) = body.split_once("; ")?;
    let arguments = body.strip_prefix(&format!("(__tsr_callee{held}.0)"))?;
    if !is_chain(callee) {
        return None;
    }
    let end = closed(arguments)?;
    let (arguments, rest) = arguments.split_at(end + 1);
    let (thrown, rest) = match rest.strip_prefix('?') {
        Some(rest) => ("?", rest),
        None => ("", rest),
    };
    let rest = rest.strip_prefix(" }")?;
    let callee = match callee.strip_suffix(".clone()") {
        // A variable or its field, which the arguments leave alone.
        Some(place) if place.bytes().all(|byte| part_of_name(byte) || byte == b'.') => {
            let name = place.split('.').next().unwrap_or(place);
            if changed(arguments, name) {
                return None;
            }
            if name == place {
                place.to_owned()
            } else {
                format!("({place})")
            }
        }
        _ if callee.ends_with(')') => callee.to_owned(),
        _ => return None,
    };
    Some((
        format!("{callee}{arguments}{thrown}"),
        text.len() - rest.len(),
    ))
}

/// What is read of, or done with, an object the block names first. (`statement`: nothing takes
/// the value of the block.)
fn member(text: &str, statement: bool) -> Option<(String, usize)> {
    let body = text.strip_prefix("{ let __tsr_object")?;
    let digits = body.bytes().take_while(u8::is_ascii_digit).count();
    let name = &text["{ let ".len()..][.."__tsr_object".len() + digits];
    let body = body[digits..].strip_prefix(" = ")?;
    let end = super::accessors::statement_end(body)?;
    let value = &body[..end];
    let whole = closed(text)?;
    let used = body.get(end + 1..body.len() - (text.len() - whole))?;
    let used = used.trim().strip_prefix(name)?;
    let done = used.strip_suffix(';').filter(|_| statement).unwrap_or(used);
    if !used.starts_with('.') || done.contains(';') || names(used, name) || !is_chain(value) {
        return None;
    }
    Some((format!("{value}{used}"), whole + 1))
}

/// A call that only borrows the text it is given: `names.delete(js!("a"))`.
fn lent(text: &str) -> Option<(String, usize)> {
    let body = text.strip_prefix("{ let __tsr_arg0 = ")?;
    let (value, body) = body.split_once("; ")?;
    let (place, rest) = body.split_once("(__tsr_arg0.as_slice()) }")?;
    let (receiver, method) = place.split_once('.')?;
    if !place.bytes().all(|byte| part_of_name(byte) || byte == b'.')
        || method.contains('.')
        || names(value, receiver)
        || !is_chain(value)
    {
        return None;
    }
    let value = match value.strip_suffix(".to_vec()") {
        Some(text) => text.to_owned(),
        None => format!(
            "{}.as_slice()",
            value.strip_suffix(".clone()").unwrap_or(value)
        ),
    };
    Some((format!("{place}({value})"), text.len() - rest.len()))
}

/// Whether `text` does more with the variable `name` than read its fields and call its methods.
fn changed(text: &str, name: &str) -> bool {
    text.match_indices(name).any(|(at, _)| {
        let rest = &text[at + name.len()..];
        !text[..at].bytes().last().is_some_and(part_of_name)
            && !rest.bytes().next().is_some_and(part_of_name)
            && !rest.starts_with(['.', '('])
    })
}

/// A read whose one operand may be written in it: nothing but a name comes before it.
fn read(text: &str) -> Option<(String, usize)> {
    let list = text.strip_prefix("self::__tsr_object::operand")?;
    let end = closed(list)?;
    let inner = &list[1..end];
    let (operand, body) = inner.rsplit_once(", |__tsr_key| ")?;
    let (receiver, call) = body.split_once('.')?;
    let (method, call) = call.split_once("(__tsr_key)")?;
    if !receiver.bytes().all(part_of_name)
        || !method.bytes().all(part_of_name)
        || !call.is_empty()
        || names(operand, receiver)
        // (One operand, and not a part of something longer.)
        || closed(&format!("({operand})")) != Some(operand.len() + 1)
    {
        return None;
    }
    Some((
        format!("{receiver}.{method}({operand})"),
        text.len() - list.len() + end + 1,
    ))
}

/// A new function value without an environment or the identity of another.
fn function(text: &str) -> Option<(String, usize)> {
    let rest = text.strip_prefix("self::__TsrFn")?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    let rest = &rest[digits..];
    let body = rest.strip_prefix(" { 0: ::std::sync::Arc::new")?;
    let end = closed(body)?;
    let after = &body[end + 1..];
    let after = after
        .strip_prefix(", 1: ::core::default::Default::default(), 2: 0 }")
        .or_else(|| after.strip_prefix(", 1: (), 2: 0 }"))?;
    Some((
        format!(
            "{}::new(::std::sync::Arc::new{})",
            &text[..text.len() - rest.len()],
            &body[..=end]
        ),
        text.len() - after.len(),
    ))
}

/// The type arguments at `at`, which the place of the value gives too.
fn typed(source: &str, at: usize) -> Option<(String, usize)> {
    let mut depth = 0usize;
    let len = source[at..].bytes().position(|byte| {
        match byte {
            b'<' => depth += 1,
            b'>' => depth -= 1,
            _ => {}
        }
        depth == 0 && byte == b'>'
    })? + 1;
    let after = &source[at + len..];
    let made = ["::new", "::from_entries", "::from_values"]
        .iter()
        .find_map(|name| after.strip_prefix(name))?;
    if !made.starts_with('(') || source[at..at + len].contains(['(', '{', ';', '\n']) {
        return None;
    }
    let before = source[..at]
        .trim_end_matches(|char: char| char.is_ascii_alphanumeric() || char == '_' || char == ':');
    let only = made[closed(made)? + 1..].starts_with(';')
        && before.strip_suffix(" = ").is_some_and(|before| {
            let line = before[before.rfind('\n').map_or(0, |at| at + 1)..].trim_start();
            line.strip_prefix("let ").is_some_and(|line| {
                line.contains(": ") && !line.contains([';', '=', '{', '|']) && !names(line, "_")
            })
        });
    (only || before.ends_with("::of(")).then(|| (String::new(), len))
}

#[cfg(test)]
mod tests {
    use super::tidy;

    fn stays(source: &str) {
        assert_eq!(tidy(source), source);
    }

    #[test]
    fn calls_function_values() {
        for (source, expected) in [
            (
                "{ let __tsr_callee = f.clone(); (__tsr_callee.0)(a, b)? }",
                "f(a, b)?",
            ),
            (
                "{ let __tsr_callee2 = f.clone(); (__tsr_callee2.0)(f.clone()) };",
                "f(f.clone());",
            ),
            (
                "{ let __tsr_callee = a.f.clone(); (__tsr_callee.0)(1)? }",
                "(a.f)(1)?",
            ),
            (
                "::core::result::Result::Ok({ let __tsr_callee = f.clone(); (__tsr_callee.0)(1)? })",
                "f(1)",
            ),
            (
                "::core::result::Result::Ok({ (compare.0)(a, b)? })",
                "(compare.0)(a, b)",
            ),
            (
                "::core::result::Result::Ok(((s.name).0)()?)",
                "((s.name).0)()",
            ),
            (
                "::core::result::Result::Ok({ let __tsr_callee = s.name.clone(); (__tsr_callee.0)()? })",
                "(s.name)()",
            ),
            (
                "{ let __tsr_callee = a.hook(); (__tsr_callee.0)({ let __tsr_callee = g.clone(); (__tsr_callee.0)()? })? }",
                "a.hook()(g()?)?",
            ),
        ] {
            assert_eq!(tidy(source), expected);
        }
        stays("{ let __tsr_callee = f.clone(); (__tsr_callee.0)({ f = g; 1 })? }");
        stays("{ let __tsr_callee = f.clone(); match (__tsr_callee.0)() {} }");
    }

    #[test]
    fn keeps_blocks_where_a_statement_waits() {
        let gives = |source: &str, expected: &str| assert_eq!(tidy(source), expected);
        gives(
            "let a = { let __tsr_object = this.child(0); __tsr_object.label() };",
            "let a = this.child(0).label();",
        );
        gives(
            "a(); { let __tsr_object2 = this.child(0); __tsr_object2.set_label(b); } c().await;",
            "a(); this.child(0).set_label(b); c().await;",
        );
        gives(
            "if a { { let __tsr_object = this.child(0); __tsr_object.label() } }\nlet b = c().await;",
            "if a { this.child(0).label() }\nlet b = c().await;",
        );
        stays(
            "match co.suspend({ let __tsr_object = this.child(0); __tsr_object.label() }).await { _ => {} }",
        );
        stays("f({ let __tsr_object = this.child(0); __tsr_object.label() }, p.await);");
        stays("f(A { b: { let __tsr_object = this.child(0); __tsr_object.label() } }, p.await);");
        stays(
            "let a = { let __tsr_object = this.child(0); g(__tsr_object.label(), __tsr_object.id()) };",
        );
    }

    #[test]
    fn writes_operands_and_constructors() {
        for (source, expected) in [
            (
                "{ let __tsr_arg0 = a.b.clone(); m.delete(__tsr_arg0.as_slice()) }",
                "m.delete(a.b.as_slice())",
            ),
            (
                "self::__tsr_object::operand(f(a, b).as_slice(), |__tsr_key| m.get(__tsr_key)).is_some()",
                "m.get(f(a, b).as_slice()).is_some()",
            ),
            (
                "self::__TsrFn3 { 0: ::std::sync::Arc::new(move |x| x), 1: (), 2: 0 }",
                "self::__TsrFn3::new(::std::sync::Arc::new(move |x| x))",
            ),
            (
                "let a: Vec<T> = Vec::<T>::new();",
                "let a: Vec<T> = Vec::new();",
            ),
            (
                "let a: M<K, V<T>> = M::<K, V<T>>::from_entries(f(x));",
                "let a: M<K, V<T>> = M::from_entries(f(x));",
            ),
            ("f(S::of(Vec::<T>::new()))", "f(S::of(Vec::new()))"),
        ] {
            assert_eq!(tidy(source), expected);
        }
        stays("self::__tsr_object::operand(m.get(k), |__tsr_key| m.get(__tsr_key))");
        stays("self::__TsrFn3 { 0: ::std::sync::Arc::new(f), 1: (), 2: other }");
        stays("let a = Vec::<T>::new();");
        stays("let a: f64 = Vec::<T>::new().len();");
    }
}
