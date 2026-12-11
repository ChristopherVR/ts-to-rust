mod contextual;
mod overload_separator;
mod raw_nul;
mod tagged_templates;
mod variance;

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
    TypeRequire,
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

#[derive(Clone, Copy)]
pub enum SourceSyntax {
    Plain,
    Jsx,
    Declaration,
}

// Tree-sitter expects declare global inside a quoted ambient module, but
// TypeScript also accepts bare global blocks there. Recognize only complete
// identifier/block pairs; the blocks' contents still produce normal edges
// and diagnostics.
fn shorthand_global_augmentation(error: Node<'_>, source: &str) -> bool {
    let statement = if error.is_error() {
        error
    } else if error.is_missing() && error.kind() == ";" {
        let Some(statement) = error
            .parent()
            .filter(|node| node.kind() == "expression_statement" && node.child_count() == 2)
        else {
            return false;
        };
        statement
    } else {
        return false;
    };
    let Some(body) = statement
        .parent()
        .filter(|node| node.kind() == "statement_block")
    else {
        return false;
    };
    let Some(module) = body.parent().filter(|node| node.kind() == "module") else {
        return false;
    };
    if module
        .child_by_field_name("name")
        .is_none_or(|name| name.kind() != "string")
        || module
            .parent()
            .is_none_or(|parent| parent.kind() != "ambient_declaration")
    {
        return false;
    }

    let mut cursor = statement.walk();
    let mut children = statement
        .children(&mut cursor)
        .filter(|node| node.kind() != "comment" && !node.is_missing());
    let mut needs_block = false;
    let mut saw_identifier = false;
    for child in &mut children {
        if needs_block {
            if child.kind() != "statement_block" {
                return false;
            }
        } else if child.kind() == "identifier" && child.utf8_text(source.as_bytes()) == Ok("global")
        {
            saw_identifier = true;
        } else {
            return false;
        }
        needs_block = !needs_block;
    }
    if needs_block {
        let mut next = statement.next_sibling();
        while next.is_some_and(|node| node.kind() == "comment") {
            next = next.and_then(|node| node.next_sibling());
        }
        return next.is_some_and(|node| node.kind() == "statement_block");
    }
    saw_identifier
}

pub fn discover(
    parser: &mut Parser,
    source: &str,
    syntax: SourceSyntax,
) -> Result<(Vec<Request>, Option<String>)> {
    let language = if matches!(syntax, SourceSyntax::Jsx) {
        tree_sitter_typescript::LANGUAGE_TSX
    } else {
        tree_sitter_typescript::LANGUAGE_TYPESCRIPT
    };
    parser
        .set_language(&language.into())
        .map_err(|error| error.to_string())?;
    let mut tree = parser
        .parse(source, None)
        .ok_or("TypeScript parser did not produce a syntax tree")?;
    let mut recovered_source = None;
    if tree.root_node().has_error()
        && let Some((masked, recovered)) = raw_nul::discovery_tree(parser, source)?
    {
        tree = recovered;
        recovered_source = Some(masked);
    }
    if tree.root_node().has_error() {
        let input = recovered_source.as_deref().unwrap_or(source);
        if let Some(masked) = variance::mask(tree.root_node(), input)? {
            tree = parser
                .parse(&masked, None)
                .ok_or("TypeScript parser did not recover variance modifiers")?;
            recovered_source = Some(masked);
        }
    }
    if tree.root_node().has_error() {
        let input = recovered_source.as_deref().unwrap_or(source);
        if let Some(masked) = contextual::discovery_source(tree.root_node(), input)? {
            tree = parser
                .parse(&masked, None)
                .ok_or("TypeScript parser did not recover contextual identifiers")?;
            recovered_source = Some(masked);
        }
    }
    if tree.root_node().has_error() {
        let input = recovered_source.as_deref().unwrap_or(source);
        if let Some((masked, recovered)) =
            overload_separator::discovery_tree(parser, tree.root_node(), input)?
        {
            tree = recovered;
            recovered_source = Some(masked);
        }
    }
    if tree.root_node().has_error() {
        let input = recovered_source.as_deref().unwrap_or(source);
        if let Some((masked, recovered)) = tagged_templates::discovery_tree(parser, input)? {
            tree = recovered;
            recovered_source = Some(masked);
        }
    }
    let mut requests = Vec::new();
    // A broken field can swallow following annotations. Retry a bounded
    // number of times so each can be checked in its own type context.
    for _ in 0..3 {
        if !tree.root_node().has_error() {
            break;
        }
        let input = recovered_source.as_deref().unwrap_or(source);
        let (mut masked, mut imports) = mask_type_imports(tree.root_node(), input)?;
        if masked.is_none() {
            (masked, imports) = mask_grouped_union_imports(parser, tree.root_node(), input)?;
        }
        let Some(masked) = masked else { break };
        tree = parser
            .parse(&masked, None)
            .ok_or("TypeScript parser did not recover type imports")?;
        recovered_source = Some(masked);
        requests.append(&mut imports);
    }
    let root = tree.root_node();
    let mut pending = vec![root];
    let mut first_error = None;
    let declaration = matches!(syntax, SourceSyntax::Declaration);
    while let Some(node) = pending.pop() {
        if (node.is_error() || node.is_missing())
            && !(declaration && shorthand_global_augmentation(node, source))
        {
            let point = node.start_position();
            let location = (point.row + 1, point.column + 1);
            if first_error.is_none_or(|previous| location < previous) {
                first_error = Some(location);
            }
        }
        let recovered_modifier = type_wildcard_modifier(node);
        match node.kind() {
            "import_statement" | "export_statement" => {
                if let Some(value) = node.child_by_field_name("source") {
                    let kind = if declaration || recovered_modifier.is_some() || type_only(node) {
                        Kind::Type
                    } else if node.kind() == "export_statement" {
                        Kind::Export
                    } else {
                        Kind::Import
                    };
                    // An explicit resolution-mode can override the file's default.
                    // Keep that edge blocked until attributes are interpreted.
                    let mut cursor = node.walk();
                    let target = (!declaration
                        || !node
                            .named_children(&mut cursor)
                            .any(|child| child.kind() == "import_attribute"))
                    .then_some(value);
                    push(&mut requests, kind, node, target, source);
                }
            }
            "import_require_clause" => push(
                &mut requests,
                if declaration {
                    Kind::TypeRequire
                } else {
                    Kind::Require
                },
                node,
                node.child_by_field_name("source"),
                source,
            ),
            "call_expression" => {
                if let Some(function) = node.child_by_field_name("function") {
                    let kind = match function.utf8_text(source.as_bytes()).unwrap_or_default() {
                        "import" if type_import_position(node) => Some(Kind::Type),
                        "import" => Some(Kind::Dynamic),
                        "require" => Some(Kind::Require),
                        _ => None,
                    };
                    if let Some(kind) = kind {
                        let value = if matches!(kind, Kind::Type) {
                            import_type_literal(node)
                        } else {
                            node.child_by_field_name("arguments")
                                .and_then(|args| args.named_child(0))
                        };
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
        pending.extend(node.children(&mut cursor).filter(|child| {
            (child.is_named() || child.is_error() || child.is_missing())
                && Some(*child) != recovered_modifier
        }));
    }
    requests.sort_by_key(|request| request.line);
    let problem = first_error.map(|(line, column)| {
        format!("invalid or unsupported TypeScript/TSX syntax at {line}:{column}")
    });
    Ok((requests, problem))
}

fn type_import_position(mut node: Node<'_>) -> bool {
    // The grammar represents the qualifier as a member expression. Follow
    // only its object, not a call nested in a computed property or argument.
    while let Some(parent) = node.parent() {
        if parent.kind() == "member_expression"
            && parent.child_by_field_name("object") == Some(node)
            && parent.child_by_field_name("optional_chain").is_none()
        {
            node = parent;
            continue;
        }
        if split_type_qualifier(parent, node) {
            return parent.parent().is_some_and(|container| {
                type_child(container, parent) || detached_class_field_type(container, parent)
            });
        }
        return type_child(parent, node) || detached_generic_call_argument(node);
    }
    false
}

// The grammar can recover a zero-argument generic call as a less-than comparison
// and a following ERROR that contains only its detached "> ()". A runtime
// comparison cannot use empty parentheses as its right operand. Recover this
// exact wrapper, not a comparison with an actual expression after ">".
fn detached_generic_call_argument(node: Node<'_>) -> bool {
    let Some(parent) = node.parent() else {
        return false;
    };
    let argument = if parent.kind() == "unary_expression"
        && parent.child_by_field_name("argument") == Some(node)
        && parent
            .child_by_field_name("operator")
            .is_some_and(|token| token.kind() == "typeof")
    {
        parent
    } else if node.kind() == "member_expression" {
        node
    } else {
        return false;
    };
    let Some(mut comparison) = argument.parent() else {
        return false;
    };
    if comparison.kind() != "binary_expression"
        || comparison.child_by_field_name("right") != Some(argument)
        || !comparison
            .child_by_field_name("operator")
            .is_some_and(|operator| operator.kind() == "<")
    {
        return false;
    }
    let end = comparison.end_byte();
    loop {
        if let Some(sibling) = comparison.next_named_sibling() {
            return empty_generic_call_suffix(sibling);
        }
        let Some(wrapper) = comparison.parent() else {
            return false;
        };
        if wrapper.end_byte() != end
            || !matches!(
                wrapper.kind(),
                "variable_declarator" | "public_field_definition"
            )
            || wrapper.child_by_field_name("value") != Some(comparison)
        {
            return false;
        }
        comparison = wrapper;
    }
}

fn empty_generic_call_suffix(suffix: Node<'_>) -> bool {
    suffix.is_error()
        && suffix.child_count() == 2
        && suffix
            .child(0)
            .is_some_and(|end| end.kind() == ">" && end.start_byte() == suffix.start_byte())
        && suffix.child(1).is_some_and(|arguments| {
            arguments.kind() == "formal_parameters"
                && !arguments.has_error()
                && arguments.child_count() == 2
                && arguments.child(0).is_some_and(|open| open.kind() == "(")
                && arguments.child(1).is_some_and(|close| close.kind() == ")")
        })
}

// This grammar may detach a qualifier from an array, index or generic
// suffix. Require the original qualifier and, when present, only the generic
// suffix tokens. The reparse still checks the complete type.
fn split_type_qualifier(wrapper: Node<'_>, qualifier: Node<'_>) -> bool {
    if !wrapper.is_error()
        || qualifier.kind() != "member_expression"
        || qualifier.has_error()
        || wrapper.child(0) != Some(qualifier)
        || wrapper.start_byte() != qualifier.start_byte()
    {
        return false;
    }
    match wrapper.child_count() {
        1 => wrapper.end_byte() == qualifier.end_byte(),
        2 => wrapper.child(1).is_some_and(|suffix| {
            matches!(suffix.kind(), "<" | "type_parameters")
                && !suffix.is_missing()
                && suffix.end_byte() == wrapper.end_byte()
        }),
        3 => {
            wrapper
                .child(1)
                .is_some_and(|suffix| suffix.kind() == "type_parameters")
                && wrapper.child(2).is_some_and(|end| {
                    end.kind() == ";" && !end.is_missing() && end.end_byte() == wrapper.end_byte()
                })
        }
        _ => false,
    }
}

// A simple generic can instead detach the entire annotation from a named
// class field. Require the exact colon/qualifier/type-parameters structure,
// with no initializer, and leave the suffix intact for the reparse.
fn detached_class_field_type(annotation: Node<'_>, qualifier: Node<'_>) -> bool {
    annotation.is_error()
        && annotation
            .parent()
            .is_some_and(|node| node.kind() == "class_body")
        && annotation.child_count() == 3
        && annotation
            .child(0)
            .is_some_and(|colon| colon.kind() == ":" && !colon.is_missing())
        && annotation.child(1) == Some(qualifier)
        && annotation
            .child(2)
            .is_some_and(|suffix| suffix.kind() == "type_parameters" && !suffix.has_error())
        && annotation.prev_sibling().is_some_and(|field| {
            field.kind() == "public_field_definition"
                && !field.has_error()
                && field.child_by_field_name("name").is_some()
                && field.child_by_field_name("type").is_none()
                && field.child_by_field_name("value").is_none()
                && field.end_byte() == annotation.start_byte()
        })
}

fn type_child(parent: Node<'_>, child: Node<'_>) -> bool {
    match parent.kind() {
        "type_alias_declaration" => parent.child_by_field_name("value") == Some(child),
        "as_expression" | "satisfies_expression" => {
            // The pinned grammar can model the type as a member expression,
            // misreading an array suffix as an empty runtime subscript. Only
            // the operand immediately after the assertion keyword is a type.
            let keyword = if parent.kind() == "as_expression" {
                "as"
            } else {
                "satisfies"
            };
            let mut previous = child.prev_sibling();
            while let Some(comment) = previous.filter(|node| node.kind() == "comment") {
                previous = comment.prev_sibling();
            }
            previous.is_some_and(|node| node.kind() == keyword && !node.is_missing())
        }
        "type_annotation" | "type_arguments" | "type_query" | "readonly_type" | "array_type"
        | "lookup_type" | "parenthesized_type" | "union_type" | "intersection_type"
        | "conditional_type" | "optional_type" | "rest_type" | "type_constraint" => true,
        _ => false,
    }
}

fn import_type_literal(node: Node<'_>) -> Option<Node<'_>> {
    let arguments = node.child_by_field_name("arguments")?;
    let mut cursor = arguments.walk();
    let mut tokens = arguments
        .children(&mut cursor)
        .filter(|child| child.kind() != "comment");
    let open = tokens.next()?;
    let value = tokens.next()?;
    let close = tokens.next()?;
    (open.kind() == "("
        && value.kind() == "string"
        && close.kind() == ")"
        && tokens.next().is_none()
        && !node.has_error())
    .then_some(value)
}

// Tree-sitter 0.23.2 parses a qualified type import as a member expression,
// then fails to attach suffixes such as [], ["key"], or nested <Type<Arg>>.
// Replace only the static call in an already recognised type position with a placeholder
// identifier, preserving original byte/line positions and keeping the
// qualifier and the suffix for the normal parser to check.
fn mask_type_imports(root: Node<'_>, source: &str) -> Result<(Option<String>, Vec<Request>)> {
    let mut masked = None;
    let mut requests = Vec::new();
    let mut pending = vec![root];
    while let Some(node) = pending.pop() {
        if node.kind() == "call_expression"
            && node
                .child_by_field_name("function")
                .is_some_and(|target| target.kind() == "import")
            && type_import_position(node)
            && let Some(value) = import_type_literal(node)
        {
            mask_import_call(
                masked.get_or_insert_with(|| source.as_bytes().to_vec()),
                node,
            );
            push(&mut requests, Kind::Type, node, Some(value), source);
            continue;
        }
        let mut cursor = node.walk();
        pending.extend(node.named_children(&mut cursor));
    }
    // Original source is UTF-8 and each replacement covers whole syntax nodes.
    let masked = masked
        .map(String::from_utf8)
        .transpose()
        .map_err(|error| error.to_string())?;
    Ok((masked, requests))
}

// The grammar can collapse a containing declaration around a leading
// qualified import in a parenthesized union, treating its | as bitwise OR.
// Only retain a repair if a same-width probe puts that exact qualifier in
// an error-free grouped union array type. Similar runtime expressions stay
// untouched, and unsupported calls keep their original diagnostics.
fn mask_grouped_union_imports(
    parser: &mut Parser,
    root: Node<'_>,
    source: &str,
) -> Result<(Option<String>, Vec<Request>)> {
    let mut probe = None;
    let mut candidates = Vec::new();
    let mut pending = vec![root];
    while let Some(node) = pending.pop() {
        if node.kind() == "call_expression"
            && node
                .child_by_field_name("function")
                .is_some_and(|target| target.kind() == "import")
            && grouped_union_leader(node)
            && let Some(value) = import_type_literal(node)
        {
            mask_import_call(
                probe.get_or_insert_with(|| source.as_bytes().to_vec()),
                node,
            );
            candidates.push((node, value));
            continue;
        }
        let mut cursor = node.walk();
        pending.extend(node.named_children(&mut cursor));
    }
    let Some(probe) = probe else {
        return Ok((None, Vec::new()));
    };
    let proof = parser
        .parse(&probe, None)
        .ok_or("TypeScript parser did not probe grouped type imports")?;
    let mut masked = None;
    let mut requests = Vec::new();
    for (node, value) in candidates {
        if proven_grouped_union_type(proof.root_node(), node.start_byte()) {
            mask_import_call(
                masked.get_or_insert_with(|| source.as_bytes().to_vec()),
                node,
            );
            push(&mut requests, Kind::Type, node, Some(value), source);
        }
    }
    Ok((
        masked
            .map(String::from_utf8)
            .transpose()
            .map_err(|error| error.to_string())?,
        requests,
    ))
}

fn grouped_union_leader(mut node: Node<'_>) -> bool {
    let start = node.start_byte();
    while let Some(parent) = node.parent() {
        if parent.kind() != "member_expression"
            || parent.child_by_field_name("object") != Some(node)
            || parent.child_by_field_name("optional_chain").is_some()
        {
            break;
        }
        node = parent;
    }
    if node.kind() != "member_expression" || node.start_byte() != start || node.has_error() {
        return false;
    }
    let Some(parent) = node.parent() else {
        return false;
    };
    let opening = |part: Node<'_>| {
        let mut previous = part.prev_sibling();
        while let Some(comment) = previous.filter(|token| token.kind() == "comment") {
            previous = comment.prev_sibling();
        }
        previous.is_some_and(|token| token.kind() == "(")
    };
    if parent.is_error() {
        return opening(node) && node.next_sibling().is_some_and(|token| token.kind() == "|");
    }
    parent.kind() == "binary_expression"
        && parent.child_by_field_name("left") == Some(node)
        && parent
            .child_by_field_name("operator")
            .is_some_and(|operator| operator.kind() == "|")
        && opening(parent)
}

fn proven_grouped_union_type(root: Node<'_>, start: usize) -> bool {
    let Some(mut node) = root.descendant_for_byte_range(start, start + 1) else {
        return false;
    };
    if node.kind() != "identifier" || node.byte_range() != (start..start + 1) {
        return false;
    }
    while let Some(parent) = node.parent().filter(|parent| {
        matches!(
            parent.kind(),
            "nested_identifier" | "nested_type_identifier"
        ) && parent.start_byte() == start
    }) {
        node = parent;
    }
    let Some(mut union) = node.parent().filter(|parent| {
        node.kind() == "nested_type_identifier"
            && parent.kind() == "union_type"
            && parent.start_byte() == start
    }) else {
        return false;
    };
    while let Some(parent) = union
        .parent()
        .filter(|parent| parent.kind() == "union_type" && parent.start_byte() == start)
    {
        union = parent;
    }
    union
        .parent()
        .filter(|group| group.kind() == "parenthesized_type")
        .and_then(|group| group.parent())
        .is_some_and(|array| array.kind() == "array_type" && !array.has_error())
}

fn mask_import_call(buffer: &mut [u8], node: Node<'_>) {
    let range = node.byte_range();
    for byte in &mut buffer[range.clone()] {
        if !matches!(*byte, b'\r' | b'\n') {
            *byte = b' ';
        }
    }
    buffer[range.start] = b'_';
}

// Tree-sitter 0.23.2 puts the legal `type` modifier of a wildcard re-export
// in an ERROR child. Recognize only that single token in its exact grammar
// slot. Leave other parser errors, including malformed aliases, intact.
fn type_wildcard_modifier(node: Node<'_>) -> Option<Node<'_>> {
    if node.kind() != "export_statement" || !node.has_error() {
        return None;
    }
    let source = node.child_by_field_name("source")?;
    let mut cursor = node.walk();
    let mut tokens = node
        .children(&mut cursor)
        .filter(|child| child.kind() != "comment");
    let export = tokens.next()?;
    if export.kind() != "export" || export.is_missing() {
        return None;
    }
    let modifier = tokens.next()?;
    if !modifier.is_error() || modifier.child_count() != 1 || modifier.child(0)?.kind() != "type" {
        return None;
    }
    let wildcard = tokens.next()?;
    if !matches!(wildcard.kind(), "*" | "namespace_export") || wildcard.has_error() {
        return None;
    }
    let from = tokens.next()?;
    if from.kind() != "from" || from.is_missing() || tokens.next()? != source || source.has_error()
    {
        return None;
    }
    if let Some(end) = tokens.next()
        && (end.kind() != ";" || end.is_missing() || tokens.next().is_some())
    {
        return None;
    }
    Some(modifier)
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
