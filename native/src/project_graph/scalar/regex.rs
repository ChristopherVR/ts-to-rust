use super::{Result, fail, field, located, text, text_literal};
use serde_json::{Value, json};
use tree_sitter::Node;

include!("../../regex.rs");
include!("../../regex_compile.rs");
include!("../../regex_unicode.rs");

fn flags<'s>(node: Node<'_>, source: &'s str) -> Result<&'s str> {
    Ok(node
        .child_by_field_name("flags")
        .map(|flags| text(flags, source))
        .transpose()?
        .unwrap_or(""))
}

// Only `.test` can use this private binding; global and sticky tests would carry lastIndex across calls.
pub(super) fn private_test_literal(node: Node<'_>, source: &str) -> Result<Value> {
    if flags(node, source)?.contains(['g', 'y']) {
        return fail(
            node,
            "module regular expression bindings cannot be global or sticky",
        );
    }
    literal(node, source)
}

pub(super) fn literal(node: Node<'_>, source: &str) -> Result<Value> {
    checked_literal(node, source).map(|(ir, _)| ir)
}

pub(super) fn separator(node: Node<'_>, source: &str) -> Result<Value> {
    let (ir, compiled) = checked_literal(node, source)?;
    // A non-participating capture adds undefined to the result, not a string.
    if compiled.groups != 0 {
        return fail(
            node,
            "split separators with capturing groups need optional elements",
        );
    }
    Ok(ir)
}

pub(super) fn iteration(node: Node<'_>, source: &str) -> Result<(Value, u32)> {
    let (ir, compiled) = checked_literal(node, source)?;
    if !compiled.global {
        return fail(
            node,
            "matchAll iteration needs a global regular expression literal",
        );
    }
    // The full match occupies slot zero. A capture is text only if it participates on
    // every successful path, independent of its contents or the unrolling of repeats.
    Ok((ir, mandatory_captures(&compiled.node) | 1))
}

fn mandatory_captures(node: &__tsr_regex::Node) -> u32 {
    use __tsr_regex::Node;
    match node {
        Node::Group(index, body) => {
            let capture = if *index < u32::BITS as usize {
                1 << *index
            } else {
                0
            };
            capture | mandatory_captures(body)
        }
        Node::Seq(items) => items
            .iter()
            .map(mandatory_captures)
            .fold(0, |left, right| left | right),
        Node::Alt(arms) => arms
            .iter()
            .map(mandatory_captures)
            .reduce(|left, right| left & right)
            .unwrap_or(0),
        Node::Repeat { min, body, .. } if *min > 0 => mandatory_captures(body),
        // Be conservative about captures inside lookarounds.
        _ => 0,
    }
}

fn checked_literal(node: Node<'_>, source: &str) -> Result<(Value, __tsr_regex::Regex)> {
    let pattern = text(field(node, "pattern")?, source)?;
    if pattern.contains(['\r', '\n', '\u{2028}', '\u{2029}']) {
        return fail(
            node,
            "a regular expression literal cannot contain a line terminator",
        );
    }
    let pattern: Vec<_> = pattern.encode_utf16().collect();
    if pattern.len() > 1024 {
        return fail(
            node,
            "native regular expression literal exceeds 1024 UTF-16 units",
        );
    }
    let flags: Vec<_> = flags(node, source)?.encode_utf16().collect();
    let regex = __tsr_regex_compile::compile(&pattern, &flags).map_err(|error| {
        let message = String::from_utf16_lossy(&error.message);
        located(node, &message)
    })?;
    Ok((
        json!({
            "kind": "regexpnew",
            "pattern": text_literal(&pattern),
            "flags": text_literal(&flags),
            "checked": true,
        }),
        regex,
    ))
}
