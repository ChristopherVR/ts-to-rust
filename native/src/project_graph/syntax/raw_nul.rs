use tree_sitter::{Node, Parser, Tree};

use super::Result;

// Tree-sitter can stop a string or template token early at a literal NUL.
// Reparse with same-width characters, then accept that view only if every
// changed byte is proven to be inside complete, otherwise valid literal text.
pub(super) fn discovery_tree(parser: &mut Parser, source: &str) -> Result<Option<(String, Tree)>> {
    if !source.as_bytes().contains(&0) {
        return Ok(None);
    }
    let mut masked = source.as_bytes().to_vec();
    let mut positions = Vec::new();
    for (index, byte) in masked.iter_mut().enumerate() {
        if *byte == 0 {
            // This cannot extend a hexadecimal escape or become a delimiter.
            *byte = b'~';
            positions.push(index);
        }
    }
    let masked = String::from_utf8(masked).map_err(|error| error.to_string())?;
    let tree = parser
        .parse(&masked, None)
        .ok_or("TypeScript parser did not recover raw NUL in literal text")?;
    let root = tree.root_node();
    if positions.into_iter().all(|index| literal_text(root, index)) {
        Ok(Some((masked, tree)))
    } else {
        Ok(None)
    }
}

fn literal_text(root: Node<'_>, index: usize) -> bool {
    root.descendant_for_byte_range(index, index + 1)
        .filter(|fragment| fragment.kind() == "string_fragment")
        .and_then(|fragment| fragment.parent())
        .is_some_and(|literal| {
            matches!(literal.kind(), "string" | "template_string") && !literal.has_error()
        })
}
