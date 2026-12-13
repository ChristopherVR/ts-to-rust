use super::{
    Aliases, Result, Shape, Symbol, Symbols, Ty, annotation, children, collections, fail, field,
    identifier, literal, located, number, presence, single_child, string_units, text, text_literal,
};
use serde_json::{Value, json};
use tree_sitter::Node;

pub(super) fn contextual(
    node: Node<'_>,
    source: &str,
    locals: &Symbols,
    globals: &Symbols,
    aliases: &Aliases<'_>,
    expected: Ty,
    depth: usize,
) -> Result<(Ty, Value)> {
    if depth >= 96 {
        return fail(node, "native contextual expression nesting limit exceeded");
    }
    let inner = expected.optional_input();
    if inner.is_some()
        && presence::is_unshadowed(locals, globals)
        && presence::is_undefined(node, source)
    {
        return Ok((expected, presence::missing(expected)));
    }
    let contextual_child =
        |child| contextual(child, source, locals, globals, aliases, expected, depth + 1);
    if node.kind() == "parenthesized_expression"
        && (inner.is_some() || matches!(expected, Ty::Record(_)))
    {
        return contextual_child(single_child(node)?);
    }
    if node.kind() == "ternary_expression" && (inner.is_some() || matches!(expected, Ty::Record(_)))
    {
        let (cond, test) = lower(
            field(node, "condition")?,
            source,
            locals,
            globals,
            aliases,
            depth + 1,
        )?;
        let (yes_ty, yes) = contextual_child(field(node, "consequence")?)?;
        let (no_ty, no) = contextual_child(field(node, "alternative")?)?;
        if cond != Ty::Boolean || yes_ty != expected || no_ty != expected {
            return fail(
                node,
                "contextual conditional requires a boolean and branches of the expected type",
            );
        }
        return Ok((
            expected,
            json!({"kind":"conditional","test":test,"yes":yes,"no":no}),
        ));
    }
    let (actual, value) = if let Ty::Record(id) = inner.unwrap_or(expected)
        && node.kind() == "object"
    {
        let shape = aliases.records.shape(id, node)?;
        let value = shape.literal(node, id, source, |prop, shorthand| {
            if let Some(name) = shorthand {
                scalar_reference(prop, name, locals, globals)
            } else {
                lower(prop, source, locals, globals, aliases, depth + 1)
            }
        })?;
        (Ty::Record(id), value)
    } else {
        lower(node, source, locals, globals, aliases, depth)?
    };
    if inner == Some(actual) {
        Ok((expected, json!({"kind":"some","value":value})))
    } else {
        Ok((actual, value))
    }
}

pub(super) fn lower(
    node: Node<'_>,
    source: &str,
    locals: &Symbols,
    globals: &Symbols,
    aliases: &Aliases<'_>,
    depth: usize,
) -> Result<(Ty, Value)> {
    if depth >= 96 {
        return fail(node, "native scalar expression nesting limit exceeded");
    }
    let visit = |node| lower(node, source, locals, globals, aliases, depth + 1);
    match node.kind() {
        "number" => Ok(literal(Ty::Number, number(node, source)?)),
        "string" => Ok((Ty::Text, text_literal(&string_units(node, source)?))),
        "template_string" => {
            let pieces = children(node);
            if pieces.len() > 16 {
                return fail(node, "native scalar template piece limit exceeded");
            }
            let mut parts = Vec::with_capacity(pieces.len());
            for piece in pieces {
                let value = match piece.kind() {
                    "string_fragment" => {
                        let literal = text(piece, source)?
                            .replace("\r\n", "\n")
                            .replace('\r', "\n");
                        text_literal(&literal.encode_utf16().collect::<Vec<_>>())
                    }
                    "template_substitution" => {
                        let (kind, value) = visit(single_child(piece)?)?;
                        match kind {
                            Ty::Text => value,
                            Ty::Number => json!({"kind":"numbertext","value":value}),
                            Ty::Boolean => json!({"kind":"conditional","test":value,
                                "yes":text_literal(&[116,114,117,101]),"no":text_literal(&[102,97,108,115,101])}),
                            _ => {
                                return fail(
                                    piece,
                                    "template substitutions need typed text, number or boolean",
                                );
                            }
                        }
                    }
                    _ => return fail(piece, "unsupported native scalar template escape"),
                };
                parts.push(value);
            }
            let value = parts
                .into_iter()
                .reduce(|left, right| json!({"kind":"textconcat","left":left,"right":right}))
                .unwrap_or_else(|| text_literal(&[]));
            Ok((Ty::Text, value))
        }
        "true" | "false" => Ok(literal(Ty::Boolean, text(node, source)?.to_string())),
        "parenthesized_expression" => visit(single_child(node)?),
        "non_null_expression" => {
            let (ty, value) = visit(single_child(node)?)?;
            if ty != Ty::Text {
                return fail(node, "a native text assertion requires already proven text");
            }
            Ok((ty, value))
        }
        "identifier" => {
            let name = identifier(node, source)?;
            scalar_reference(node, name, locals, globals)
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
        "member_expression" => {
            let receiver = field(node, "object")?;
            let property = field(node, "property")?;
            let property_name = text(property, source)?;
            if children(node) != [receiver, property] || super::has_token(node, "?.") {
                return fail(node, "only direct scalar properties are supported");
            }
            let (ty, input) = visit(receiver)?;
            if let Ty::Record(id) = ty {
                let shape = aliases.records.shape(id, receiver)?;
                let result = shape
                    .property(property_name)
                    .ok_or_else(|| located(property, "native record has no such checked field"))?;
                return Ok((
                    result,
                    json!({"kind":"field","input":input,"name":property_name}),
                ));
            }
            if property_name == "size" {
                if !matches!(ty, Ty::Map(_)) {
                    return fail(receiver, "size requires a checked native Map");
                }
                return Ok((Ty::Number, json!({"kind":"mapsize","input":input})));
            }
            if property_name != "length" {
                return fail(
                    node,
                    "only direct byte, text or text array length is supported",
                );
            }
            let length = match ty {
                Ty::Bytes | Ty::OwnedBytes => "bytelength",
                Ty::Text => "textlength",
                Ty::TextArray => "arraylength",
                _ => return fail(receiver, "length requires a Uint8Array, string or string[]"),
            };
            let input = if ty == Ty::OwnedBytes {
                as_byte_view(input)
            } else {
                input
            };
            Ok((Ty::Number, json!({"kind": length, "input": input})))
        }
        "subscript_expression" => {
            let receiver = field(node, "object")?;
            let index = field(node, "index")?;
            if children(node) != [receiver, index] || super::has_token(node, "?.") {
                return fail(node, "only direct byte or text array indexing is supported");
            }
            if receiver.kind() == "identifier"
                && let Some(binding) = locals.get(text(receiver, source)?)
                && let Shape::Match(mandatory) = binding.shape
            {
                if index.kind() != "number" {
                    return fail(index, "matchAll capture needs a constant numeric index");
                }
                let slot = text(index, source)?
                    .parse::<u32>()
                    .ok()
                    .filter(|&slot| slot < u32::BITS)
                    .ok_or_else(|| located(index, "matchAll capture index must be 0 through 31"))?;
                let capture = json!({"kind":"matchget",
                    "input":{"kind":"variable","name":binding.ir_name},"index":slot});
                return Ok(if mandatory & (1 << slot) != 0 {
                    (Ty::Text, json!({"kind":"unwrap","value":capture}))
                } else {
                    (Ty::OptionalText, capture)
                });
            }
            let (receiver_type, input) = visit(receiver)?;
            let (index_type, index) = visit(index)?;
            if receiver_type == Ty::TextArray && index_type == Ty::Number {
                return Ok((
                    Ty::OptionalText,
                    json!({"kind":"arrayat","input":input,"index":index}),
                ));
            }
            if !matches!(receiver_type, Ty::Bytes | Ty::OwnedBytes) || index_type != Ty::Number {
                return fail(
                    node,
                    "byte indexing requires a Uint8Array and numeric index",
                );
            }
            let input = if receiver_type == Ty::OwnedBytes {
                as_byte_view(input)
            } else {
                input
            };
            Ok((
                Ty::OptionalNumber,
                json!({"kind": "byteat", "input": input, "index": index}),
            ))
        }
        "binary_expression" => {
            if presence::is_unshadowed(locals, globals)
                && let Some((value, negate)) = presence::checked_comparison(node, source)?
            {
                let (ty, value) = visit(value)?;
                if ty.optional_input().is_none() {
                    return fail(node, "undefined comparisons need a checked optional value");
                }
                return Ok((
                    Ty::Boolean,
                    json!({"kind":"isundefined","value":value,"negate":negate}),
                ));
            }
            let op = text(field(node, "operator")?, source)?;
            let (left_type, left) = visit(field(node, "left")?)?;
            let right_node = field(node, "right")?;
            let (right_type, right) =
                if matches!(op, "&&" | "||") && presence::is_unshadowed(locals, globals) {
                    let mut right_scope = locals.clone();
                    presence::narrow_for_outcome(
                        field(node, "left")?,
                        op == "&&",
                        source,
                        &mut right_scope,
                        0,
                    )?;
                    lower(
                        right_node,
                        source,
                        &right_scope,
                        globals,
                        aliases,
                        depth + 1,
                    )?
                } else {
                    visit(right_node)?
                };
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
            if op == "??"
                && left_type == right_type
                && matches!(left_type, Ty::Number | Ty::Boolean | Ty::Text)
            {
                return Ok((left_type, left));
            }
            if op == "??"
                && left_type
                    .optional_input()
                    .is_some_and(|ty| ty == right_type || left_type == right_type)
            {
                return Ok((
                    right_type,
                    json!({"kind": "bytefallback", "left": left, "right": right}),
                ));
            }
            if (op, left_type, right_type) == ("+", Ty::Text, Ty::Text) {
                return Ok((
                    Ty::Text,
                    json!({"kind": "textconcat", "left": left, "right": right}),
                ));
            }
            let result = match (op, left_type, right_type) {
                ("+" | "-" | "*" | "/" | "%", Ty::Number, Ty::Number) => Ty::Number,
                ("<" | ">" | "<=" | ">=", Ty::Number, Ty::Number)
                | ("&&" | "||", Ty::Boolean, Ty::Boolean) => Ty::Boolean,
                ("===" | "!==", lhs, rhs)
                    if lhs == rhs && matches!(lhs, Ty::Number | Ty::Boolean | Ty::Text) =>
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
        "new_expression" => {
            let constructor = field(node, "constructor")?;
            if constructor.kind() == "identifier" && text(constructor, source)? == "Map" {
                return collections::fresh(node, source, locals, globals, aliases);
            }
            let args = field(node, "arguments")?;
            if constructor.kind() != "identifier"
                || text(constructor, source)? != "DataView"
                || locals.contains_key("DataView")
                || globals.contains_key("DataView")
                || children(node) != [constructor, args]
            {
                return fail(node, "expected an unshadowed DataView constructor");
            }
            let [buffer, offset, length] = children(args)
                .try_into()
                .map_err(|_| located(args, "DataView requires the exact Uint8Array byte window"))?;
            let backing = direct_property(buffer, "buffer", source)?;
            let byte_offset = direct_property(offset, "byteOffset", source)?;
            let byte_length = direct_property(length, "byteLength", source)?;
            if backing != byte_offset || backing != byte_length {
                return fail(
                    args,
                    "DataView properties must come from the same Uint8Array",
                );
            }
            let (ty, input) = visit(field(buffer, "object")?)?;
            if ty != Ty::Bytes {
                return fail(buffer, "DataView requires a Uint8Array");
            }
            Ok((Ty::DataView, json!({"kind": "dataview", "input": input})))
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
                let method = text(property, source)?;
                if receiver.kind() == "identifier"
                    && let Some(binding) = locals
                        .get(receiver_name)
                        .or_else(|| globals.get(receiver_name))
                    && let Shape::Decoder(decoder) = binding.shape
                {
                    if method != "decode"
                        || children(target) != [receiver, property]
                        || super::has_token(target, "?.")
                    {
                        return fail(target, "decoder supports only direct .decode calls");
                    }
                    let arg = single_child(args_node)?;
                    let (ty, input) = visit(arg)?;
                    let input = match ty {
                        Ty::Bytes => input,
                        Ty::OwnedBytes => as_byte_view(input),
                        _ => return fail(arg, "decoder requires a Uint8Array argument"),
                    };
                    return Ok((
                        Ty::Text,
                        json!({"kind": "decodetext", "encoding": decoder.encoding,
                        "keep_bom": decoder.keep_bom, "fatal": decoder.fatal, "input": input}),
                    ));
                }
                let data_view_read = dataview_numeric_read(method);
                let direct =
                    children(target) == [receiver, property] && !super::has_token(target, "?.");
                let builtin = receiver.kind() == "identifier"
                    && !locals.contains_key(receiver_name)
                    && !globals.contains_key(receiver_name);
                if matches!(method, "has" | "get") {
                    if !direct {
                        return fail(target, "native Map lookup needs a direct method call");
                    }
                    return collections::method_read(receiver, method, args_node, visit);
                }
                if builtin && receiver_name == "Number" && method == "parseInt" {
                    if !direct {
                        return fail(target, "expected a direct Number.parseInt call");
                    }
                    let arguments = children(args_node);
                    if !(1..=2).contains(&arguments.len()) {
                        return fail(
                            args_node,
                            "parseInt needs a string and optional numeric radix",
                        );
                    }
                    let (ty, input) = visit(arguments[0])?;
                    if ty != Ty::Text {
                        return fail(arguments[0], "parseInt needs a typed string");
                    }
                    let radix = arguments
                        .get(1)
                        .map(|&argument| {
                            let (ty, value) = visit(argument)?;
                            if ty != Ty::Number {
                                return fail(argument, "parseInt radix must be numeric");
                            }
                            Ok(value)
                        })
                        .transpose()?;
                    let args: Vec<_> = radix.into_iter().collect();
                    return Ok((
                        Ty::Number,
                        json!({"kind":"textop","op":"parseint","input":input,"args":args}),
                    ));
                }
                if builtin && receiver_name == "Uint8Array" && method == "from" {
                    if !direct {
                        return fail(target, "expected a direct Uint8Array.from call");
                    }
                    let [input_node, mapper] = children(args_node).try_into().map_err(|_| {
                        located(
                            args_node,
                            "Uint8Array.from needs a string[] and a numeric mapping arrow",
                        )
                    })?;
                    let (ty, input) = visit(input_node)?;
                    if ty != Ty::TextArray || mapper.kind() != "arrow_function" {
                        return fail(
                            node,
                            "Uint8Array.from needs a string[] and a numeric mapping arrow",
                        );
                    }
                    let (element, body) = text_arrow(
                        mapper,
                        source,
                        locals,
                        globals,
                        aliases,
                        depth + 1,
                        Ty::Number,
                    )?;
                    let source = json!({"kind":"arraycallback","op":"map","input":input,
                        "callback":{"type":"f64","element":element,"body":body}});
                    return Ok((
                        Ty::OwnedBytes,
                        json!({"kind":"typednew","type":"typed<u8>","source":source}),
                    ));
                }
                let test_regex = if method != "test" {
                    None
                } else if receiver.kind() == "regex" {
                    Some(super::regex::literal(receiver, source)?)
                } else if receiver.kind() == "identifier"
                    && let Some(binding) = locals
                        .get(receiver_name)
                        .or_else(|| globals.get(receiver_name))
                    && let Shape::RegexTest(regex) = &binding.shape
                {
                    Some(regex.clone())
                } else {
                    None
                };
                if let Some(regex) = test_regex {
                    if !direct {
                        return fail(target, "expected a direct regular expression test call");
                    }
                    let input_node = single_child(args_node)?;
                    let (ty, input) = visit(input_node)?;
                    if ty != Ty::Text {
                        return fail(
                            input_node,
                            "regular expression test requires a typed string",
                        );
                    }
                    return Ok((
                        Ty::Boolean,
                        json!({"kind": "regexpcall", "op": "test", "args": [regex, input]}),
                    ));
                }
                if method == "replace" {
                    if !direct {
                        return fail(target, "expected a direct string replace call");
                    }
                    let [pattern, replacement] = children(args_node).try_into().map_err(|_| {
                        located(
                            args_node,
                            "replace requires a regex literal and one string replacement",
                        )
                    })?;
                    if pattern.kind() != "regex" {
                        return fail(
                            pattern,
                            "native replace requires a regular expression literal",
                        );
                    }
                    let (input_type, input) = visit(receiver)?;
                    let regex = super::regex::literal(pattern, source)?;
                    if input_type != Ty::Text {
                        return fail(receiver, "replace requires a typed string receiver");
                    }
                    let (op, replacement) = if replacement.kind() == "arrow_function" {
                        (
                            "replacewith",
                            replace_arrow(
                                replacement,
                                source,
                                locals,
                                globals,
                                aliases,
                                depth + 1,
                            )?,
                        )
                    } else {
                        let (ty, value) = visit(replacement)?;
                        if ty != Ty::Text {
                            return fail(node, "replace requires a typed string replacement");
                        }
                        ("replace", value)
                    };
                    return Ok((
                        Ty::Text,
                        json!({"kind": "regexpcall", "op": op, "args": [input, regex, replacement]}),
                    ));
                }
                if method == "every" {
                    if !direct {
                        return fail(target, "expected a direct string[] every call");
                    }
                    let callback = single_child(args_node)?;
                    let (ty, input) = visit(receiver)?;
                    if ty != Ty::TextArray || callback.kind() != "arrow_function" {
                        return fail(
                            node,
                            "every requires string[] and a boolean predicate arrow",
                        );
                    }
                    let (element, body) = text_arrow(
                        callback,
                        source,
                        locals,
                        globals,
                        aliases,
                        depth + 1,
                        Ty::Boolean,
                    )?;
                    return Ok((
                        Ty::Boolean,
                        json!({"kind":"arraycallback","op":"every","input":input,
                        "callback":{"type":"bool","element":element,"body":body}}),
                    ));
                }
                if method == "split" {
                    if !direct {
                        return fail(target, "expected a direct string split call");
                    }
                    let arguments = children(args_node);
                    if !(1..=2).contains(&arguments.len()) {
                        return fail(
                            args_node,
                            "split needs a string or regex separator and optional numeric limit",
                        );
                    }
                    let separator = arguments[0];
                    let (ty, input) = visit(receiver)?;
                    if ty != Ty::Text {
                        return fail(receiver, "split requires a typed string");
                    }
                    let limit = arguments
                        .get(1)
                        .map(|&limit| {
                            let (ty, value) = visit(limit)?;
                            if ty != Ty::Number {
                                return fail(limit, "split limit must be numeric");
                            }
                            Ok(value)
                        })
                        .transpose()?;
                    let value = if separator.kind() == "regex" {
                        let regex = super::regex::separator(separator, source)?;
                        let args: Vec<_> = [input, regex].into_iter().chain(limit).collect();
                        json!({"kind":"regexpcall", "op":"split", "args":args})
                    } else {
                        let (ty, value) = visit(separator)?;
                        if ty != Ty::Text {
                            return fail(
                                separator,
                                "split needs a string or regex literal separator",
                            );
                        }
                        let args: Vec<_> = std::iter::once(value).chain(limit).collect();
                        json!({"kind":"textop", "op":"split", "input":input, "args":args})
                    };
                    return Ok((Ty::TextArray, value));
                }
                if method == "join" && direct && receiver.kind() == "call_expression" {
                    let split = field(receiver, "function")?;
                    if split.kind() == "member_expression" {
                        let input_node = field(split, "object")?;
                        let split_property = field(split, "property")?;
                        let arguments = children(field(receiver, "arguments")?);
                        if text(split_property, source)? == "split"
                            && matches!(arguments.as_slice(), [separator] if separator.kind() != "regex")
                        {
                            let split_arguments = field(receiver, "arguments")?;
                            let join_arguments = children(args_node);
                            if split_arguments.kind() != "arguments"
                                || children(receiver) != [split, split_arguments]
                                || children(split) != [input_node, split_property]
                                || super::has_token(receiver, "?.")
                                || super::has_token(split, "?.")
                                || join_arguments.len() > 1
                            {
                                return fail(
                                    node,
                                    "expected direct split(separator).join([joiner])",
                                );
                            }
                            let [separator_node] =
                                children(split_arguments).try_into().map_err(|_| {
                                    located(
                                        split_arguments,
                                        "split requires one string separator and no limit",
                                    )
                                })?;
                            let checked_text = |argument| {
                                let (ty, value) = visit(argument)?;
                                if ty != Ty::Text {
                                    return fail(
                                        argument,
                                        "split/join requires typed string arguments",
                                    );
                                }
                                Ok(value)
                            };
                            let input = checked_text(input_node)?;
                            let separator = checked_text(separator_node)?;
                            let replacement = join_arguments
                                .first()
                                .copied()
                                .map(checked_text)
                                .transpose()?;
                            return Ok((
                                Ty::Text,
                                json!({"kind": "textrejoin", "input": input, "separator": separator, "replacement": replacement}),
                            ));
                        }
                    }
                }
                if method == "join" && direct {
                    let (ty, input) = visit(receiver)?;
                    let arguments = children(args_node);
                    if ty != Ty::TextArray || arguments.len() > 1 {
                        return fail(node, "join requires string[] and at most one separator");
                    }
                    let separator = if let Some(argument) = arguments.first() {
                        let (ty, value) = visit(*argument)?;
                        if ty != Ty::Text {
                            return fail(*argument, "join requires a string separator");
                        }
                        value
                    } else {
                        text_literal(&[b',' as u16])
                    };
                    return Ok((
                        Ty::Text,
                        json!({"kind":"arrayjoin","input":input,"separator":separator}),
                    ));
                }
                if matches!(method, "startsWith" | "endsWith" | "includes" | "indexOf") {
                    if !direct {
                        return fail(target, "expected a direct string search method call");
                    }
                    let (ty, input) = visit(receiver)?;
                    let arguments = children(args_node);
                    if ty != Ty::Text || !(1..=2).contains(&arguments.len()) {
                        return fail(
                            target,
                            "string search requires a string needle and optional numeric position",
                        );
                    }
                    let (needle_type, needle) = visit(arguments[0])?;
                    if needle_type != Ty::Text {
                        return fail(arguments[0], "string search needle must be a string");
                    }
                    let position = arguments
                        .get(1)
                        .map(|arg| {
                            let (ty, value) = visit(*arg)?;
                            if ty != Ty::Number {
                                return fail(*arg, "string search position must be numeric");
                            }
                            Ok(value)
                        })
                        .transpose()?;
                    return Ok((
                        if method == "indexOf" {
                            Ty::Number
                        } else {
                            Ty::Boolean
                        },
                        json!({"kind": "textsearch", "op": method.to_ascii_lowercase(), "input": input, "needle": needle, "position": position}),
                    ));
                }
                if matches!(method, "trim" | "trimStart" | "trimEnd") {
                    let (ty, input) = visit(receiver)?;
                    if !direct || ty != Ty::Text || !children(args_node).is_empty() {
                        return fail(
                            target,
                            "native trim requires a direct, zero-argument string call",
                        );
                    }
                    return Ok((
                        Ty::Text,
                        json!({"kind":"textop","op":method.to_ascii_lowercase(),"input":input,"args":[]}),
                    ));
                }
                if matches!(method, "charCodeAt" | "charAt" | "slice" | "fromCharCode") {
                    if !direct {
                        return fail(target, "expected a direct text intrinsic method call");
                    }
                    let arguments = children(args_node);
                    let (kind, result, input) = match method {
                        "fromCharCode"
                            if receiver.kind() == "identifier"
                                && receiver_name == "String"
                                && !locals.contains_key("String")
                                && !globals.contains_key("String") =>
                        {
                            ("textfromcodes", Ty::Text, None)
                        }
                        "fromCharCode" => {
                            return fail(target, "expected unshadowed String.fromCharCode");
                        }
                        _ => {
                            let (ty, input) = visit(receiver)?;
                            if ty != Ty::Text
                                || arguments.len() > if method == "slice" { 2 } else { 1 }
                            {
                                return fail(
                                    target,
                                    "text intrinsic requires a string and bounded numeric arguments",
                                );
                            }
                            match method {
                                "charAt" => ("textcharat", Ty::Text, Some(input)),
                                "charCodeAt" => ("textcharcodeat", Ty::Number, Some(input)),
                                _ => ("textslice", Ty::Text, Some(input)),
                            }
                        }
                    };
                    let args = arguments
                        .into_iter()
                        .map(|arg| {
                            let (ty, value) = visit(arg)?;
                            if ty != Ty::Number {
                                return fail(arg, "text intrinsic argument must be numeric");
                            }
                            Ok(value)
                        })
                        .collect::<Result<Vec<_>>>()?;
                    return Ok((
                        result,
                        if let Some(input) = input {
                            json!({"kind": kind, "input": input, "args": args})
                        } else {
                            json!({"kind": kind, "args": args})
                        },
                    ));
                }
                if (matches!(method, "subarray" | "at") || data_view_read.is_some()) && !direct {
                    return fail(target, "expected a direct byte intrinsic method call");
                }
                if method == "at" {
                    let (ty, input) = visit(receiver)?;
                    let args = children(args_node);
                    let [index_arg] = args.as_slice() else {
                        return fail(args_node, "byte at requires exactly one numeric index");
                    };
                    let (index_type, index) = visit(*index_arg)?;
                    if ty != Ty::Bytes || index_type != Ty::Number {
                        return fail(target, "byte at requires a Uint8Array and numeric index");
                    }
                    return Ok((
                        Ty::OptionalNumber,
                        json!({"kind": "byteat", "input": input, "index": index, "relative": true}),
                    ));
                }
                if method == "subarray" {
                    let (ty, input) = visit(receiver)?;
                    if ty != Ty::Bytes {
                        return fail(receiver, "subarray requires a Uint8Array");
                    }
                    let arguments = children(args_node);
                    if arguments.len() > 2 {
                        return fail(args_node, "subarray accepts at most two numeric arguments");
                    }
                    let args = arguments
                        .into_iter()
                        .map(|arg| {
                            let (ty, value) = visit(arg)?;
                            if ty != Ty::Number {
                                return fail(arg, "subarray bounds must be numeric");
                            }
                            Ok(value)
                        })
                        .collect::<Result<Vec<_>>>()?;
                    return Ok((
                        Ty::Bytes,
                        json!({"kind": "bytesubarray", "input": input, "args": args}),
                    ));
                }
                if let Some((width, signed, float)) = data_view_read {
                    let (ty, input) = visit(receiver)?;
                    if ty != Ty::DataView {
                        return fail(receiver, "numeric reads require a DataView receiver");
                    }
                    let arguments = children(args_node);
                    if arguments.is_empty() || arguments.len() > if width == 1 { 1 } else { 2 } {
                        return fail(
                            args_node,
                            "DataView read requires an offset and optional endianness",
                        );
                    }
                    let (index_ty, index) = visit(arguments[0])?;
                    let (little_ty, little) = arguments.get(1).map_or_else(
                        || Ok(literal(Ty::Boolean, "false".to_owned())),
                        |&arg| visit(arg),
                    )?;
                    if index_ty != Ty::Number || little_ty != Ty::Boolean {
                        return fail(
                            args_node,
                            "DataView requires a numeric offset and boolean endianness",
                        );
                    }
                    return Ok((
                        Ty::Number,
                        json!({"kind": "dataviewread", "input": input,
                        "index": index, "little": little, "width": width, "signed": signed, "float": float}),
                    ));
                }
                if receiver.kind() != "identifier"
                    || text(receiver, source)? != "Math"
                    || locals.contains_key("Math")
                    || globals.contains_key("Math")
                    || !direct
                {
                    return fail(
                        target,
                        "only direct calls to unshadowed Math intrinsics are supported",
                    );
                }
                let name = method;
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
            if is_uri_intrinsic(name) && !locals.contains_key(name) && !globals.contains_key(name) {
                let arg = single_child(args_node)?;
                let (ty, value) = visit(arg)?;
                if ty != Ty::Text {
                    return fail(arg, "URI intrinsics require a typed string");
                }
                return Ok((Ty::Text, json!({"kind":"host","op":name,"args":[value]})));
            }
            let binding = locals
                .get(name)
                .or_else(|| globals.get(name))
                .ok_or_else(|| located(target, &format!("unknown scalar function: {name}")))?;
            let arguments = children(args_node);
            if let Shape::FailureCallback(signature) = &binding.shape {
                if arguments.len() != signature.len() {
                    return fail(args_node, "failure callback argument count does not match");
                }
                let values = arguments
                    .into_iter()
                    .zip(signature)
                    .map(|(argument, expected)| {
                        let (actual, value) = visit(argument)?;
                        if actual != *expected {
                            return fail(argument, "failure callback argument type does not match");
                        }
                        Ok(value)
                    })
                    .collect::<Result<Vec<_>>>()?;
                return Ok((
                    Ty::Never,
                    json!({"kind":"invoke","callee":{"kind":"variable","name":binding.ir_name},"args":values}),
                ));
            }
            let Shape::Function { params, result } = &binding.shape else {
                return fail(target, "scalar value is not callable");
            };
            let may_omit_last = params.last().is_some_and(|param| param.default.is_some());
            if params.len() != arguments.len()
                && !(may_omit_last && params.len() == arguments.len() + 1)
            {
                return fail(
                    node,
                    "call argument count does not match its scalar signature",
                );
            }
            let values = params
                .iter()
                .enumerate()
                .map(|(index, parameter)| {
                    if let Some(expected) = &parameter.callback {
                        let argument = arguments[index];
                        let name = identifier(argument, source)?;
                        let callback = locals.get(name).filter(|binding| {
                            matches!(&binding.shape, Shape::FailureCallback(actual) if actual == expected)
                        }).ok_or_else(|| located(argument, "expected a matching never-returning callback parameter"))?;
                        return Ok(json!({"kind":"variable","name":callback.ir_name}));
                    }
                    match parameter.default {
                        Some(super::BooleanDefault::ObjectProperty(_)) => {
                            return boolean_option_argument(
                                arguments.get(index).copied(),
                                &parameter.name,
                                source,
                                |node| {
                                    if node.kind() == "shorthand_property_identifier" {
                                        scalar_reference(node, text(node, source)?, locals, globals)
                                    } else {
                                        visit(node)
                                    }
                                },
                            );
                        }
                        Some(super::BooleanDefault::Positional(_)) => {
                            let Some(argument) = arguments.get(index).copied() else {
                                return Ok(json!({"kind":"undefined","type":"optional<bool>"}));
                            };
                            let (ty, value) = visit(argument)?;
                            if ty != Ty::Boolean {
                                return fail(
                                    argument,
                                    "defaulted positional argument must be boolean",
                                );
                            }
                            return Ok(json!({"kind":"some","value":value}));
                        }
                        None => {}
                    }
                    let arg = arguments[index];
                    let (actual, value) = contextual(
                        arg, source, locals, globals, aliases, parameter.ty, depth + 1,
                    )?;
                    if actual != parameter.ty {
                        return fail(arg, "argument type does not match its scalar signature");
                    }
                    Ok(value)
                })
                .collect::<Result<Vec<_>>>()?;
            Ok((
                result.ty,
                json!({"kind": "call", "name": binding.ir_name, "args": values}),
            ))
        }
        _ => fail(
            node,
            &format!("unsupported native scalar expression: {}", node.kind()),
        ),
    }
}

// The full match is always text, independent of regex capture count and participation.
fn replace_arrow(
    node: Node<'_>,
    source: &str,
    locals: &Symbols,
    globals: &Symbols,
    aliases: &Aliases<'_>,
    depth: usize,
) -> Result<Value> {
    let (parameter, body) = text_arrow(node, source, locals, globals, aliases, depth, Ty::Text)?;
    let (signature, params) = if let Some(name) = parameter {
        ("fn<text;text>", vec![json!({"name":name})])
    } else {
        ("fn<text>", vec![])
    };
    Ok(json!({"kind":"closure", "type":signature, "params":params, "body":body}))
}

pub(super) fn is_uri_intrinsic(name: &str) -> bool {
    matches!(
        name,
        "encodeURI" | "decodeURI" | "encodeURIComponent" | "decodeURIComponent"
    )
}

fn as_byte_view(input: Value) -> Value {
    json!({"kind":"byteview","input":input})
}

fn text_arrow(
    node: Node<'_>,
    source: &str,
    locals: &Symbols,
    globals: &Symbols,
    aliases: &Aliases<'_>,
    depth: usize,
    output: Ty,
) -> Result<(Option<String>, Vec<Value>)> {
    if super::has_token(node, "async") || node.child_by_field_name("type_parameters").is_some() {
        return fail(
            node,
            "native text callbacks must be synchronous and non-generic",
        );
    }
    if let Some(ty) = node.child_by_field_name("return_type")
        && annotation(ty, source, aliases)? != output
    {
        return fail(
            ty,
            "callback return annotation does not match its required type",
        );
    }
    let parameter = if let Some(parameter) = node.child_by_field_name("parameter") {
        Some(parameter)
    } else {
        let parameters = children(field(node, "parameters")?);
        match parameters.as_slice() {
            [] => None,
            [parameter]
                if parameter.kind() == "required_parameter"
                    && parameter.child_by_field_name("value").is_none() =>
            {
                if let Some(ty) = parameter.child_by_field_name("type")
                    && annotation(ty, source, aliases)? != Ty::Text
                {
                    return fail(ty, "the callback parameter must be a string");
                }
                Some(field(*parameter, "pattern")?)
            }
            _ => {
                return fail(
                    node,
                    "native text callbacks accept at most one plain parameter",
                );
            }
        }
    };
    let mut scope = locals.clone();
    let ir_name = format!("{}text_callback_{depth}", super::INTERNAL);
    if let Some(parameter) = parameter {
        let name = identifier(parameter, source)?;
        scope.insert(
            name.into(),
            Symbol {
                ir_name: ir_name.clone(),
                shape: Shape::Value(Some(Ty::Text)),
            },
        );
    }
    let result = super::ReturnType {
        ty: output,
        text_literals: None,
    };
    let mut function = super::FunctionBody::new(source, globals, aliases, &result);
    // Do not reset the nesting limit or reuse locals from an enclosing function.
    function.expression_depth = depth;
    let mut body = function.lower(field(node, "body")?, &mut scope)?;
    let referenced = super::references(&body)
        .into_iter()
        .map(str::to_owned)
        .collect();
    super::mark_unused_locals(&mut body, &referenced);
    Ok((parameter.map(|_| ir_name), body))
}

fn scalar_reference(
    node: Node<'_>,
    name: &str,
    locals: &Symbols,
    globals: &Symbols,
) -> Result<(Ty, Value)> {
    let symbol = locals
        .get(name)
        .or_else(|| globals.get(name))
        .ok_or_else(|| located(node, &format!("unknown scalar binding: {name}")))?;
    if matches!(symbol.shape, Shape::TypeOnly) {
        return fail(node, "type-only binding is not a scalar value");
    }
    let value = json!({"kind":"variable","name":symbol.ir_name});
    match symbol.shape {
        Shape::Value(Some(ty)) => Ok((ty, value)),
        Shape::Defined(ty) => Ok((ty, json!({"kind":"unwrap","value":value}))),
        _ => fail(
            node,
            "function values are outside the scalar compiler boundary",
        ),
    }
}

fn boolean_option_argument<'a>(
    arg: Option<Node<'a>>,
    name: &str,
    source: &str,
    visit: impl Fn(Node<'a>) -> Result<(Ty, Value)>,
) -> Result<Value> {
    let absent = || json!({"kind":"undefined","type":"optional<bool>"});
    let Some(arg) = arg else {
        return Ok(absent());
    };
    if arg.kind() != "object" {
        return fail(arg, "expected a literal boolean options object");
    }
    let children = children(arg);
    let (key, kind, value) = match children.as_slice() {
        [] => return Ok(absent()),
        [pair] if pair.kind() == "pair" => (
            field(*pair, "key")?,
            "property_identifier",
            field(*pair, "value")?,
        ),
        [field] if field.kind() == "shorthand_property_identifier" => {
            (*field, "shorthand_property_identifier", *field)
        }
        _ => return fail(arg, "expected zero or one literal boolean options property"),
    };
    if super::checked_name(key, source, kind)? != name {
        return fail(key, "expected a matching boolean property");
    }
    let (ty, value_ir) = visit(value)?;
    if ty != Ty::Boolean {
        return fail(value, "option property must be boolean");
    }
    Ok(json!({"kind":"some","value":value_ir}))
}

fn direct_property<'a>(node: Node<'_>, name: &str, source: &'a str) -> Result<&'a str> {
    if node.kind() != "member_expression" || super::has_token(node, "?.") {
        return fail(node, "expected a direct Uint8Array property");
    }
    let object = field(node, "object")?;
    let property = field(node, "property")?;
    if object.kind() != "identifier"
        || text(property, source)? != name
        || children(node) != [object, property]
    {
        return fail(node, "expected the exact Uint8Array byte window");
    }
    identifier(object, source)
}

fn dataview_numeric_read(method: &str) -> Option<(usize, bool, bool)> {
    Some(match method {
        "getUint8" => (1, false, false),
        "getInt8" => (1, true, false),
        "getUint16" => (2, false, false),
        "getInt16" => (2, true, false),
        "getUint32" => (4, false, false),
        "getInt32" => (4, true, false),
        "getFloat32" => (4, false, true),
        "getFloat64" => (8, false, true),
        _ => return None,
    })
}
