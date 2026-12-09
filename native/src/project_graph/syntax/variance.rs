use std::ops::Range;
use tree_sitter::Node;

use super::Result;

// Discovery does not interpret variance. The pinned grammar misplaces variance
// markers and parameter names in error nodes. Reparse only the affected parameter
// prefixes in actual supported declaration slots; constraints and defaults remain
// visible to the parser and resolver, and byte offsets stay unchanged.
pub(super) fn mask(root: Node<'_>, source: &str) -> Result<Option<String>> {
    let mut pending = vec![root];
    let mut masked = None;
    while let Some(node) = pending.pop() {
        if !node.has_error() {
            continue;
        }
        if node.kind() == "type_parameters"
            && node.parent().is_some_and(|owner| {
                matches!(
                    owner.kind(),
                    "interface_declaration"
                        | "class_declaration"
                        | "abstract_class_declaration"
                        | "type_alias_declaration"
                ) && owner.child_by_field_name("type_parameters") == Some(node)
            })
        {
            let mut cursor = node.walk();
            let mut parameter: Option<Range<usize>> = None;
            let mut broken = false;
            for child in node.children(&mut cursor) {
                if matches!(child.kind(), "<" | "," | ">") {
                    if let Some(span) = parameter.take()
                        && broken
                        && let Some((first, second)) = prefix(source, span)
                    {
                        for modifier in std::iter::once(first).chain(second) {
                            masked.get_or_insert_with(|| source.as_bytes().to_vec())[modifier]
                                .fill(b' ');
                        }
                    }
                    broken = false;
                } else if child.kind() != "comment" {
                    parameter.get_or_insert(child.byte_range()).end = child.end_byte();
                    broken |= child.has_error();
                }
            }
        }
        let mut cursor = node.walk();
        pending.extend(node.named_children(&mut cursor));
    }
    masked
        .map(String::from_utf8)
        .transpose()
        .map_err(|error| error.to_string())
}

fn prefix(source: &str, span: Range<usize>) -> Option<(Range<usize>, Option<Range<usize>>)> {
    let first = word(source, span.start, span.end)?;
    let second = word(source, first.end, span.end)?;
    let (first_name, second_name) = (&source[first.clone()], &source[second.clone()]);
    let (name, trailing_modifier) = match (first_name, second_name) {
        ("in", "out") => (word(source, second.end, span.end)?, Some(second)),
        ("in" | "out", _) => (second, None),
        _ => return None,
    };
    if matches!(&source[name], "in" | "out" | "const" | "extends") {
        return None;
    }
    Some((first, trailing_modifier))
}

// Read just an ASCII modifier/name, skipping trivia without modifying its
// bytes. Nested types, punctuation and expressions are left to Tree-sitter.
fn word(source: &str, mut position: usize, end: usize) -> Option<Range<usize>> {
    loop {
        let tail = source.get(position..end)?;
        position += tail.len() - tail.trim_start().len();
        let tail = source.get(position..end)?;
        if let Some(line) = tail.strip_prefix("//") {
            position += 2 + line.find(['\n', '\r', '\u{2028}', '\u{2029}'])?;
        } else if let Some(block) = tail.strip_prefix("/*") {
            position += 4 + block.find("*/")?;
        } else {
            let starts = |c: u8| c.is_ascii_alphabetic() || matches!(c, b'_' | b'$');
            if !starts(*tail.as_bytes().first()?) {
                return None;
            }
            let len = tail
                .bytes()
                .take_while(|c| starts(*c) || c.is_ascii_digit())
                .count();
            if tail.as_bytes().get(len).is_some_and(|c| !c.is_ascii()) {
                return None;
            }
            return Some(position..position + len);
        }
    }
}
