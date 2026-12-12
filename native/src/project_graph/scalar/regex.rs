use super::{Result, fail, field, located, text, text_literal};
use serde_json::{Value, json};
use tree_sitter::Node;

include!("../../regex.rs");
include!("../../regex_compile.rs");
include!("../../regex_unicode.rs");

pub(super) fn literal(node: Node<'_>, source: &str) -> Result<Value> {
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
    let flags = node
        .child_by_field_name("flags")
        .map(|flags| text(flags, source))
        .transpose()?
        .unwrap_or("");
    let flags: Vec<_> = flags.encode_utf16().collect();
    __tsr_regex_compile::compile(&pattern, &flags).map_err(|error| {
        let message = String::from_utf16_lossy(&error.message);
        located(node, &message)
    })?;
    Ok(json!({
        "kind": "regexpnew",
        "pattern": text_literal(&pattern),
        "flags": text_literal(&flags),
        "checked": true,
    }))
}
