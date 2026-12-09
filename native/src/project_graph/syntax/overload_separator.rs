use super::super::Result;
use std::collections::BTreeSet;
use tree_sitter::{Node, Parser, Tree};

// Adjacent generic interface call signatures may omit semicolons. The grammar
// can swallow the next signature into the previous conditional return type.
// Probe the newline boundary but keep each byte position and the original input
// for dependency details. Do not infer a delimiter in runtime code.
pub(super) fn discovery_tree(
    parser: &mut Parser,
    root: Node<'_>,
    source: &str,
) -> Result<Option<(String, Tree)>> {
    let source = source.as_bytes();
    let mut masked = source.to_vec();
    let mut starts = BTreeSet::new();
    let mut repaired = None;
    // A swallowed signature can itself swallow the following overload. Allow
    // a bounded number of probes before accepting any virtual delimiters.
    for _ in 0..4 {
        let discovery = repaired.as_ref().map_or(root, Tree::root_node);
        let candidates = detached_signatures(discovery, source);
        let mut added = false;
        for start in candidates {
            if starts.insert(start) {
                masked[start - 1] = b';';
                added = true;
            }
        }
        if !added {
            break;
        }
        let probe = parser
            .parse(&masked, None)
            .ok_or("TypeScript parser did not probe adjacent call signatures")?;
        if starts
            .iter()
            .all(|&start| separate_signature(probe.root_node(), start))
        {
            let masked = String::from_utf8(masked).map_err(|error| error.to_string())?;
            return Ok(Some((masked, probe)));
        }
        repaired = Some(probe);
    }
    Ok(None)
}

fn detached_signatures(root: Node<'_>, source: &[u8]) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut pending = vec![root];
    while let Some(node) = pending.pop() {
        if node.is_error() && in_call_return(node) {
            let mut cursor = node.walk();
            let parts: Vec<_> = node
                .children(&mut cursor)
                .filter(|part| part.kind() != "comment")
                .collect();
            // A single recovery node can hold more than one lost overload.
            starts.extend(
                parts
                    .array_windows::<3>()
                    .filter_map(|[types, parameters, colon]| {
                        if types.kind() != "type_parameters"
                            || types.has_error()
                            || parameters.kind() != "formal_parameters"
                            || parameters.has_error()
                            || colon.kind() != ":"
                            || colon.is_missing()
                        {
                            return None;
                        }
                        let start = types.start_byte();
                        let line_start =
                            source.get(..start)?.iter().rposition(|&c| c == b'\n')? + 1;
                        let indent = source.get(line_start..start)?;
                        (!indent.is_empty() && indent.iter().all(|c| matches!(c, b' ' | b'\t')))
                            .then_some(start)
                    }),
            );
        }
        if node.has_error() {
            let mut cursor = node.walk();
            pending.extend(node.named_children(&mut cursor));
        }
    }
    starts
}

fn in_call_return(node: Node<'_>) -> bool {
    let mut ancestor = node.parent();
    while let Some(owner) = ancestor {
        if owner.kind() == "call_signature" {
            return owner
                .parent()
                .is_some_and(|body| body.kind() == "interface_body")
                && owner
                    .child_by_field_name("return_type")
                    .is_some_and(|return_type| {
                        return_type.kind() == "type_annotation"
                            && return_type.start_byte() < node.start_byte()
                            && return_type.end_byte() >= node.end_byte()
                    });
        }
        ancestor = owner.parent();
    }
    false
}
fn separate_signature(root: Node<'_>, start: usize) -> bool {
    let mut ancestor = root.descendant_for_byte_range(start, start + 1);
    while let Some(signature) = ancestor.filter(|part| part.start_byte() == start) {
        if signature.kind() == "call_signature" {
            let mut previous = signature.prev_named_sibling();
            while let Some(comment) = previous.filter(|part| part.kind() == "comment") {
                previous = comment.prev_named_sibling();
            }
            return !signature.has_error()
                && signature
                    .parent()
                    .is_some_and(|body| body.kind() == "interface_body")
                && signature.child_by_field_name("type_parameters").is_some()
                && signature.child_by_field_name("return_type").is_some()
                && previous.is_some_and(|part| {
                    part.kind() == "call_signature"
                        && !part.has_error()
                        && part.child_by_field_name("return_type").is_some()
                });
        }
        ancestor = signature.parent();
    }
    false
}
