use super::Result;
use tree_sitter::{Node, Parser, Tree};

// An invalid cooked escape is legal in tagged template text (the tag receives
// undefined for the cooked segment and the original raw text). Tree-sitter can
// lose the entire template, including its substitutions. Only recover the
// graph's view, keeping the source, byte locations and all substitutions intact.
pub(super) fn discovery_tree(parser: &mut Parser, source: &str) -> Result<Option<(String, Tree)>> {
    let raw = source.as_bytes();
    let mut positions = bad_hex_escapes(raw);
    if positions.is_empty() {
        return Ok(None);
    }
    let mut masked = raw.to_vec();
    for &index in &positions {
        masked[index] = b'~';
    }
    let mut tree = parser
        .parse(&masked, None)
        .ok_or("TypeScript parser did not probe tagged template escapes")?;
    let mut dropped = false;
    positions.retain(|&index| {
        if tagged_raw_fragment(tree.root_node(), index) {
            true
        } else {
            // Keep escapes in strings, untagged templates, comments, and
            // substitutions untouched, even when one is in the same file.
            masked[index] = raw[index];
            dropped = true;
            false
        }
    });
    if positions.is_empty() {
        return Ok(None);
    }
    if dropped {
        tree = parser
            .parse(&masked, None)
            .ok_or("TypeScript parser did not verify tagged template escapes")?;
        if !positions
            .into_iter()
            .all(|index| tagged_raw_fragment(tree.root_node(), index))
        {
            return Ok(None);
        }
    }
    let masked = String::from_utf8(masked).map_err(|error| error.to_string())?;
    Ok(Some((masked, tree)))
}

fn bad_hex_escapes(source: &[u8]) -> Vec<usize> {
    let mut positions = Vec::new();
    let mut bytes = source.iter().copied().enumerate();
    while let Some((index, byte)) = bytes.next() {
        if byte != b'\\' {
            continue;
        }
        // Pair backslashes before scanning: a literal double slash must not
        // be mistaken for an escape starter.
        if let Some((letter, kind @ (b'x' | b'u'))) = bytes.next()
            && invalid_hex_escape(kind, &source[letter + 1..])
        {
            positions.push(index);
        }
    }
    positions
}

fn invalid_hex_escape(kind: u8, tail: &[u8]) -> bool {
    if kind == b'u'
        && let Some(braced) = tail.strip_prefix(b"{")
    {
        let mut value = 0_u32;
        let mut saw_digit = false;
        for &byte in braced {
            if byte == b'}' {
                return !saw_digit || value > 0x10_ffff;
            }
            let Some(digit) = char::from(byte).to_digit(16) else {
                return true;
            };
            value = value.saturating_mul(16).saturating_add(digit);
            saw_digit = true;
        }
        return true;
    }
    let width = if kind == b'x' { 2 } else { 4 };
    tail.get(..width)
        .is_none_or(|digits| !digits.iter().all(u8::is_ascii_hexdigit))
}

fn tagged_raw_fragment(root: Node<'_>, index: usize) -> bool {
    let Some(template) = root
        .descendant_for_byte_range(index, index + 1)
        .filter(|fragment| fragment.kind() == "string_fragment")
        .and_then(|fragment| fragment.parent())
        .filter(|literal| literal.kind() == "template_string" && !literal.has_error())
    else {
        return false;
    };
    template.parent().is_some_and(|call| {
        call.kind() == "call_expression"
            && !call.has_error()
            && call.child_by_field_name("arguments") == Some(template)
            && !optional_link(call)
            && call.child_by_field_name("function").is_some_and(valid_tag)
    })
}

fn valid_tag(mut tag: Node<'_>) -> bool {
    // Follow the callee chain only, not computed indexes or other arguments.
    // Parentheses terminate an optional chain: (x?.f) is a valid tag.
    loop {
        if optional_link(tag) {
            return false;
        }
        let next = match tag.kind() {
            "member_expression" | "subscript_expression" => tag.child_by_field_name("object"),
            "call_expression" => tag.child_by_field_name("function"),
            "non_null_expression" => tag.named_child(0),
            "import" => return false,
            _ => return true,
        };
        let Some(next) = next else {
            return false;
        };
        tag = next;
    }
}

fn optional_link(node: Node<'_>) -> bool {
    let mut cursor = node.walk();
    node.children(&mut cursor)
        .any(|child| matches!(child.kind(), "?." | "optional_chain"))
}
