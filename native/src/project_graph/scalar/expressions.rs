use super::{
    Result, Shape, Symbols, Ty, children, fail, field, identifier, literal, located, number,
    single_child, text,
};
use serde_json::{Value, json};
use tree_sitter::Node;

pub(super) fn lower(
    node: Node<'_>,
    source: &str,
    locals: &Symbols,
    globals: &Symbols,
    depth: usize,
) -> Result<(Ty, Value)> {
    if depth >= 96 {
        return fail(node, "native scalar expression nesting limit exceeded");
    }
    let visit = |node| lower(node, source, locals, globals, depth + 1);
    match node.kind() {
        "number" => Ok(literal(Ty::Number, number(node, source)?)),
        "true" | "false" => Ok(literal(Ty::Boolean, text(node, source)?.to_string())),
        "parenthesized_expression" => visit(single_child(node)?),
        "identifier" => {
            let name = identifier(node, source)?;
            let symbol = locals
                .get(name)
                .or_else(|| globals.get(name))
                .ok_or_else(|| located(node, &format!("unknown scalar binding: {name}")))?;
            let Shape::Value(Some(ty)) = symbol.shape else {
                return fail(
                    node,
                    "function values are outside the scalar compiler boundary",
                );
            };
            Ok((ty, json!({"kind": "variable", "name": symbol.ir_name})))
        }
        "unary_expression" => {
            let op = text(field(node, "operator")?, source)?;
            let (ty, value) = visit(field(node, "argument")?)?;
            if !matches!((op, ty), ("-" | "+", Ty::Number) | ("!", Ty::Boolean)) {
                return fail(
                    node,
                    "unary operator does not support these scalar operands",
                );
            }
            Ok((ty, json!({"kind": "unary", "op": op, "value": value})))
        }
        "subscript_expression" => {
            let receiver = field(node, "object")?;
            let index = field(node, "index")?;
            if children(node) != [receiver, index] || super::has_token(node, "?.") {
                return fail(node, "only direct byte indexing is supported");
            }
            let (receiver_type, input) = visit(receiver)?;
            let (index_type, index) = visit(index)?;
            if receiver_type != Ty::Bytes || index_type != Ty::Number {
                return fail(
                    node,
                    "byte indexing requires a Uint8Array and numeric index",
                );
            }
            Ok((
                Ty::OptionalNumber,
                json!({"kind": "byteat", "input": input, "index": index}),
            ))
        }
        "binary_expression" => {
            let op = text(field(node, "operator")?, source)?;
            let (left_type, left) = visit(field(node, "left")?)?;
            let (right_type, right) = visit(field(node, "right")?)?;
            if (left_type == Ty::OptionalNumber || right_type == Ty::OptionalNumber)
                && matches!(left_type, Ty::OptionalNumber | Ty::Number)
                && matches!(right_type, Ty::OptionalNumber | Ty::Number)
                && matches!(op, "===" | "!==")
            {
                return Ok((
                    Ty::Boolean,
                    json!({"kind": "bytecompare", "op": op, "left": left, "right": right}),
                ));
            }
            if (op, left_type, right_type) == ("??", Ty::OptionalNumber, Ty::Number) {
                return Ok((
                    Ty::Number,
                    json!({"kind": "bytefallback", "left": left, "right": right}),
                ));
            }
            let result = match (op, left_type, right_type) {
                ("+" | "-" | "*" | "/" | "%", Ty::Number, Ty::Number) => Ty::Number,
                ("<" | ">" | "<=" | ">=", Ty::Number, Ty::Number)
                | ("&&" | "||", Ty::Boolean, Ty::Boolean) => Ty::Boolean,
                ("===" | "!==", lhs, rhs)
                    if lhs == rhs && matches!(lhs, Ty::Number | Ty::Boolean) =>
                {
                    Ty::Boolean
                }
                _ => {
                    return fail(
                        node,
                        "unsupported binary operator or mismatched scalar operands",
                    );
                }
            };
            Ok((
                result,
                json!({"kind": "binary", "op": op, "left": left, "right": right}),
            ))
        }
        "ternary_expression" => {
            let (test_type, test) = visit(field(node, "condition")?)?;
            let (yes_type, yes) = visit(field(node, "consequence")?)?;
            let (no_type, no) = visit(field(node, "alternative")?)?;
            if test_type != Ty::Boolean || yes_type != no_type {
                return fail(
                    node,
                    "conditional needs a boolean test and matching scalar branches",
                );
            }
            Ok((
                yes_type,
                json!({"kind": "conditional", "test": test, "yes": yes, "no": no}),
            ))
        }
        "call_expression" => {
            let target = field(node, "function")?;
            let args_node = field(node, "arguments")?;
            if args_node.kind() != "arguments"
                || children(node) != [target, args_node]
                || super::has_token(node, "?.")
            {
                return fail(node, "unsupported generic, optional or dynamic call");
            }
            if target.kind() == "member_expression" {
                let receiver = field(target, "object")?;
                let property = field(target, "property")?;
                let receiver_name = text(receiver, source)?;
                if receiver.kind() == "identifier"
                    && let Some(binding) = locals
                        .get(receiver_name)
                        .or_else(|| globals.get(receiver_name))
                    && let Shape::Decoder(decoder) = binding.shape
                {
                    if text(property, source)? != "decode"
                        || children(target) != [receiver, property]
                        || super::has_token(target, "?.")
                    {
                        return fail(target, "decoder supports only direct .decode calls");
                    }
                    let arg = single_child(args_node)?;
                    let (ty, input) = visit(arg)?;
                    if ty != Ty::Bytes {
                        return fail(arg, "decoder requires a Uint8Array argument");
                    }
                    return Ok((
                        Ty::Text,
                        json!({"kind": "decodetext", "encoding": decoder.encoding,
                        "keep_bom": decoder.keep_bom, "fatal": decoder.fatal, "input": input}),
                    ));
                }
                if receiver.kind() != "identifier"
                    || text(receiver, source)? != "Math"
                    || locals.contains_key("Math")
                    || globals.contains_key("Math")
                    || children(target) != [receiver, property]
                    || super::has_token(target, "?.")
                {
                    return fail(
                        target,
                        "only direct calls to unshadowed Math intrinsics are supported",
                    );
                }
                let name = text(property, source)?;
                let arguments = children(args_node);
                if !matches!(name, "min" | "max") {
                    if !matches!(name, "abs" | "ceil" | "floor" | "round" | "sqrt" | "trunc") {
                        return fail(property, "unsupported native Math intrinsic");
                    }
                    if arguments.len() != 1 {
                        return fail(args_node, "Math intrinsic requires one numeric argument");
                    }
                }
                let mut values = arguments
                    .into_iter()
                    .map(|arg| {
                        let (ty, value) = visit(arg)?;
                        if ty != Ty::Number {
                            return fail(arg, "Math intrinsic arguments must be numeric");
                        }
                        Ok(value)
                    })
                    .collect::<Result<Vec<_>>>()?;
                let lowered = if matches!(name, "min" | "max") {
                    json!({"kind": "extremum", "op": name, "args": values})
                } else {
                    json!({"kind": "math", "name": name, "value": values.remove(0)})
                };
                return Ok((Ty::Number, lowered));
            }
            let name = identifier(target, source)?;
            let binding = locals
                .get(name)
                .or_else(|| globals.get(name))
                .ok_or_else(|| located(target, &format!("unknown scalar function: {name}")))?;
            let Shape::Function { params, result } = &binding.shape else {
                return fail(target, "scalar value is not callable");
            };
            let arguments = children(args_node);
            if params.len() != arguments.len() {
                return fail(
                    node,
                    "call argument count does not match its scalar signature",
                );
            }
            let values = arguments
                .into_iter()
                .zip(params)
                .map(|(arg, (_, ty))| {
                    let (actual, value) = visit(arg)?;
                    if actual != *ty {
                        return fail(arg, "argument type does not match its scalar signature");
                    }
                    Ok(value)
                })
                .collect::<Result<Vec<_>>>()?;
            Ok((
                *result,
                json!({"kind": "call", "name": binding.ir_name, "args": values}),
            ))
        }
        _ => fail(
            node,
            &format!("unsupported native scalar expression: {}", node.kind()),
        ),
    }
}
