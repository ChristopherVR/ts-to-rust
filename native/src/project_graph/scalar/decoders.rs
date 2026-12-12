use super::{Result, children, fail, field, string_literal, text};
use tree_sitter::Node;

#[derive(Clone, Copy)]
pub(super) struct Decoder {
    pub(super) encoding: &'static str,
    pub(super) keep_bom: bool,
    pub(super) fatal: bool,
}

pub(super) fn parse(node: Node<'_>, source: &str) -> Result<Decoder> {
    let constructor = field(node, "constructor")?;
    let arguments = field(node, "arguments")?;
    if constructor.kind() != "identifier"
        || text(constructor, source)? != "TextDecoder"
        || children(node) != [constructor, arguments]
    {
        return fail(node, "expected a direct TextDecoder constructor");
    }
    let args = children(arguments);
    let (label, options) = match args.as_slice() {
        [] => (None, None),
        [label] => (Some(*label), None),
        [label, options] if options.kind() == "object" => (Some(*label), Some(*options)),
        _ => {
            return fail(
                arguments,
                "expected a literal TextDecoder encoding and optional object",
            );
        }
    };
    let encoding = if let Some(label) = label {
        match string_literal(label, source)? {
            "utf-8" => "utf8",
            "utf-16le" => "utf16le",
            "utf-16be" => "utf16be",
            _ => return fail(label, "unsupported native TextDecoder encoding"),
        }
    } else {
        "utf8"
    };
    let mut keep_bom = None;
    let mut fatal = None;
    for entry in options.into_iter().flat_map(children) {
        if entry.kind() != "pair" {
            return fail(entry, "decoder options must be literal properties");
        }
        let key = field(entry, "key")?;
        let value = field(entry, "value")?;
        let flag = match value.kind() {
            "true" => true,
            "false" => false,
            _ => return fail(value, "decoder options require literal booleans"),
        };
        if key.kind() != "property_identifier" {
            return fail(key, "decoder options must use direct identifiers");
        }
        let slot = match text(key, source)? {
            "ignoreBOM" => &mut keep_bom,
            "fatal" => &mut fatal,
            _ => return fail(key, "unsupported TextDecoder option"),
        };
        if slot.replace(flag).is_some() {
            return fail(key, "duplicate TextDecoder option");
        }
    }
    Ok(Decoder {
        encoding,
        keep_bom: keep_bom.unwrap_or(false),
        fatal: fatal.unwrap_or(false),
    })
}
