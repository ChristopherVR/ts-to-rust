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
    checked_literal(node, source, false)
}

pub(super) fn separator(node: Node<'_>, source: &str) -> Result<Value> {
    checked_literal(node, source, true)
}

fn checked_literal(node: Node<'_>, source: &str, splitting: bool) -> Result<Value> {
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
    // A non-participating capture adds undefined to the result, not a string.
    if splitting && regex.groups != 0 {
        return fail(
            node,
            "split separators with capturing groups need optional elements",
        );
    }
    Ok(json!({
        "kind": "regexpnew",
        "pattern": text_literal(&pattern),
        "flags": text_literal(&flags),
        "checked": true,
    }))
}
