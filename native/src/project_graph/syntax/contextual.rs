use tree_sitter::Node;

use super::Result;

// Tree-sitter can interpret contextual identifiers at the start of a statement
// or optional type member as modifiers. Substitute a same-width identifier in
// the discovery parse only; do not change bytes passed to lowering or offsets.
pub(super) fn discovery_source(root: Node<'_>, source: &str) -> Result<Option<String>> {
    let mut pending = vec![root];
    let mut bytes = None;
    while let Some(node) = pending.pop() {
        if !node.has_error() {
            continue;
        }
        if node.is_error()
            && let Some(position) = contextual_start(node, source)
        {
            bytes.get_or_insert_with(|| source.as_bytes().to_vec())[position] = b'_';
        }
        let mut cursor = node.walk();
        pending.extend(node.named_children(&mut cursor));
    }
    bytes
        .map(String::from_utf8)
        .transpose()
        .map_err(|error| error.to_string())
}

fn contextual_start(node: Node<'_>, source: &str) -> Option<usize> {
    let keyword = node.child(0)?;
    let following = node.child(1)?;
    let container = node.parent()?;
    let token = keyword.utf8_text(source.as_bytes()).ok()?;
    let statement = matches!(
        container.kind(),
        "program" | "statement_block" | "if_statement" | "else_clause"
    );
    let identifier = match (token, following.kind()) {
        ("abstract", "=" | ".") => statement && keyword.kind() == "abstract",
        ("abstract", "?") => {
            matches!(container.kind(), "interface_body" | "object_type")
                && keyword.kind() == "abstract"
                && node.child(2).is_some_and(|child| child.kind() == ":")
        }
        ("override", "computed_property_name") => {
            statement
                && keyword.kind() == "override_modifier"
                && node.child(2).is_some_and(|child| child.kind() == "=")
        }
        _ => false,
    };
    identifier.then(|| keyword.start_byte())
}
