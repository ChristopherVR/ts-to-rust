use super::Result;
use serde::Serialize;
use tree_sitter::{Node, Parser};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Import,
    Export,
    Require,
    Type,
    Dynamic,
    Reference,
    TypeReference,
}

#[derive(Clone)]
pub struct Request {
    pub name: Option<String>,
    pub kind: Kind,
    pub line: usize,
}

pub fn discover(
    parser: &mut Parser,
    source: &str,
    tsx: bool,
) -> Result<(Vec<Request>, Option<String>)> {
    let language = if tsx {
        tree_sitter_typescript::LANGUAGE_TSX
    } else {
        tree_sitter_typescript::LANGUAGE_TYPESCRIPT
    };
    parser
        .set_language(&language.into())
        .map_err(|error| error.to_string())?;
    let tree = parser
        .parse(source, None)
        .ok_or("TypeScript parser did not produce a syntax tree")?;
    let root = tree.root_node();
    let mut requests = Vec::new();
    let mut pending = vec![root];
    let mut first_error = None;
    while let Some(node) = pending.pop() {
        if node.is_error() || node.is_missing() {
            let point = node.start_position();
            let location = (point.row + 1, point.column + 1);
            if first_error.is_none_or(|previous| location < previous) {
                first_error = Some(location);
            }
        }
        match node.kind() {
            "import_statement" | "export_statement" => {
                if let Some(value) = node.child_by_field_name("source") {
                    let kind = if type_only(node) {
                        Kind::Type
                    } else if node.kind() == "export_statement" {
                        Kind::Export
                    } else {
                        Kind::Import
                    };
                    push(&mut requests, kind, node, Some(value), source);
                }
            }
            "import_require_clause" => push(
                &mut requests,
                Kind::Require,
                node,
                node.child_by_field_name("source"),
                source,
            ),
            "call_expression" => {
                if let Some(function) = node.child_by_field_name("function") {
                    let kind = match function.utf8_text(source.as_bytes()).unwrap_or_default() {
                        "import" => Some(Kind::Dynamic),
                        "require" => Some(Kind::Require),
                        _ => None,
                    };
                    if let Some(kind) = kind {
                        let value = node
                            .child_by_field_name("arguments")
                            .and_then(|args| args.named_child(0));
                        push(&mut requests, kind, node, value, source);
                    }
                }
            }
            "comment" => {
                if let Some((kind, name)) =
                    directive(node.utf8_text(source.as_bytes()).unwrap_or_default())
                {
                    requests.push(Request {
                        name,
                        kind,
                        line: node.start_position().row + 1,
                    });
                }
            }
            _ => {}
        }
        let mut cursor = node.walk();
        pending.extend(node.named_children(&mut cursor));
    }
    requests.sort_by_key(|request| request.line);
    let problem = root.has_error().then(|| match first_error {
        Some((line, column)) => {
            format!("invalid or unsupported TypeScript/TSX syntax at {line}:{column}")
        }
        None => "invalid or unsupported TypeScript/TSX syntax".to_owned(),
    });
    Ok((requests, problem))
}

fn type_only(node: Node<'_>) -> bool {
    let mut cursor = node.walk();
    if node
        .children(&mut cursor)
        .any(|child| child.kind() == "type")
    {
        return true;
    }
    for clause in node.named_children(&mut cursor) {
        let group = if clause.kind() == "import_clause" && clause.named_child_count() == 1 {
            clause.named_child(0)
        } else {
            Some(clause)
        };
        if let Some(group) = group
            && matches!(group.kind(), "named_imports" | "export_clause")
            && group.named_child_count() > 0
        {
            let mut items = group.walk();
            return group.named_children(&mut items).all(|item| {
                matches!(item.kind(), "import_specifier" | "export_specifier")
                    && item.child(0).is_some_and(|first| first.kind() == "type")
            });
        }
    }
    false
}

fn push(
    requests: &mut Vec<Request>,
    kind: Kind,
    node: Node<'_>,
    value: Option<Node<'_>>,
    source: &str,
) {
    let name = value
        .filter(|value| value.kind() == "string")
        .and_then(|value| {
            let text = value.utf8_text(source.as_bytes()).ok()?;
            let plain = text.get(1..text.len().checked_sub(1)?)?;
            (!plain.contains('\\')).then(|| plain.to_owned())
        });
    requests.push(Request {
        name,
        kind,
        line: node.start_position().row + 1,
    });
}

fn directive(comment: &str) -> Option<(Kind, Option<String>)> {
    let body = comment
        .strip_prefix("///")?
        .trim_start()
        .strip_prefix("<reference")?
        .trim_start();
    let (kind, text) = if let Some(text) = body.strip_prefix("path") {
        (Kind::Reference, text)
    } else {
        (Kind::TypeReference, body.strip_prefix("types")?)
    };
    let name = text
        .trim_start()
        .strip_prefix('=')
        .map(str::trim_start)
        .and_then(|target| {
            let quote = target.chars().next()?;
            if !matches!(quote, '\'' | '"') {
                return None;
            }
            target
                .get(1..)?
                .split_once(quote)
                .map(|(text, _)| text.to_owned())
        });
    Some((kind, name))
}
