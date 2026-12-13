use super::{Result, Shape, Symbols, Ty, field, single_child, text};
use serde_json::{Value, json};
use tree_sitter::Node;

pub(super) fn is_undefined(node: Node<'_>, source: &str) -> bool {
    matches!(node.kind(), "undefined" | "identifier")
        && text(node, source).is_ok_and(|name| name == "undefined")
}

pub(super) fn is_unshadowed(locals: &Symbols, globals: &Symbols) -> bool {
    !locals.contains_key("undefined") && !globals.contains_key("undefined")
}

pub(super) fn missing(ty: Ty) -> Value {
    json!({"kind":"undefined","type":ty.name(),"annotated":true})
}

pub(super) fn checked_comparison<'a>(
    mut node: Node<'a>,
    source: &str,
) -> Result<Option<(Node<'a>, bool)>> {
    for _ in 0..8 {
        if node.kind() != "parenthesized_expression" {
            break;
        }
        node = single_child(node)?;
    }
    if node.kind() != "binary_expression" {
        return Ok(None);
    }
    let negated = match text(field(node, "operator")?, source)? {
        "===" => false,
        "!==" => true,
        _ => return Ok(None),
    };
    let left = field(node, "left")?;
    let right = field(node, "right")?;
    match (is_undefined(left, source), is_undefined(right, source)) {
        (true, false) => Ok(Some((right, negated))),
        (false, true) => Ok(Some((left, negated))),
        _ => Ok(None),
    }
}

pub(super) fn narrow_for_outcome(
    node: Node<'_>,
    truth: bool,
    source: &str,
    locals: &mut Symbols,
    depth: usize,
) -> Result<()> {
    if depth >= 32 {
        return Ok(());
    }
    if node.kind() == "parenthesized_expression" {
        return narrow_for_outcome(single_child(node)?, truth, source, locals, depth + 1);
    }
    if let Some((target, negated)) = checked_comparison(node, source)? {
        if truth == negated {
            narrow_checked_binding(target, source, locals)?;
        }
    } else if node.kind() == "binary_expression"
        && matches!(
            (text(field(node, "operator")?, source)?, truth),
            ("&&", true) | ("||", false)
        )
    {
        // Both operands have the requested outcome only on these sides.
        for side in ["left", "right"] {
            narrow_for_outcome(field(node, side)?, truth, source, locals, depth + 1)?;
        }
    }
    Ok(())
}

fn narrow_checked_binding(node: Node<'_>, source: &str, locals: &mut Symbols) -> Result<()> {
    if node.kind() == "identifier"
        && let Some(binding) = locals.get_mut(text(node, source)?)
        && let Shape::Value(Some(ty)) = binding.shape
        && let Some(defined) = ty.optional_input()
    {
        binding.shape = Shape::Defined(defined);
    }
    Ok(())
}
