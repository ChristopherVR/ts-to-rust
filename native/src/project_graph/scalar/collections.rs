use super::{
    Aliases, Result, Shape, Symbol, Symbols, Ty, children, fail, field, has_token, located,
    records, text,
};
use serde_json::{Value, json};
use std::borrow::Cow;
use tree_sitter::Node;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum MapValue {
    Text,
    Number,
    Record(records::Id),
}

impl MapValue {
    pub(super) fn name(self) -> Cow<'static, str> {
        Cow::Borrowed(match self {
            Self::Text => "map<text,text>",
            Self::Number => "map<text,f64>",
            Self::Record(id) => return Cow::Owned(format!("map<text,{}>", id.ty())),
        })
    }

    const fn value(self) -> Ty {
        match self {
            Self::Text => Ty::Text,
            Self::Number => Ty::Number,
            Self::Record(id) => Ty::Record(id),
        }
    }

    const fn optional(self) -> Ty {
        match self {
            Self::Text => Ty::OptionalText,
            Self::Number => Ty::OptionalNumber,
            Self::Record(id) => Ty::OptionalRecord(id),
        }
    }
}

pub(super) fn map_value(types: Node<'_>, source: &str, aliases: &Aliases<'_>) -> Result<MapValue> {
    let [key, value] = children(types).try_into().map_err(|_| {
        located(
            types,
            "native Map requires exactly two explicit type arguments",
        )
    })?;
    let key = aliases.expand(key, source)?;
    let value = aliases.expand(value, source)?;
    if key.kind() != "predefined_type" || text(key, source)? != "string" {
        return fail(key, "native Map currently requires string keys");
    }
    if let Some(id) = aliases.records.resolve(value, source, aliases)? {
        return Ok(MapValue::Record(id));
    }
    match (value.kind(), text(value, source)?) {
        ("predefined_type", "string") => Ok(MapValue::Text),
        ("predefined_type", "number") => Ok(MapValue::Number),
        _ => fail(
            value,
            "native Map values must be string, number or a checked plain record",
        ),
    }
}

pub(super) fn fresh(
    node: Node<'_>,
    source: &str,
    locals: &Symbols,
    globals: &Symbols,
    aliases: &Aliases<'_>,
) -> Result<(Ty, Value)> {
    let constructor = field(node, "constructor")?;
    let types = field(node, "type_arguments")?;
    let args = field(node, "arguments")?;
    if locals.contains_key("Map")
        || globals.contains_key("Map")
        || aliases.defines("Map")
        || children(node) != [constructor, types, args]
        || !children(args).is_empty()
    {
        return fail(
            node,
            "only fresh, unshadowed, explicitly typed new Map<K, V>() is supported",
        );
    }
    let value = map_value(types, source, aliases)?;
    Ok((
        Ty::Map(value),
        json!({"kind":"mapliteral","type":value.name(),"entries":[]}),
    ))
}

pub(super) fn method_read<'tree>(
    receiver: Node<'tree>,
    method: &str,
    args: Node<'tree>,
    visit: impl Fn(Node<'tree>) -> Result<(Ty, Value)>,
) -> Result<(Ty, Value)> {
    let (Ty::Map(map), input) = visit(receiver)? else {
        return fail(receiver, "map read needs a proven native Map");
    };
    let key = super::single_child(args)?;
    let (key_ty, key_ir) = visit(key)?;
    if key_ty != Ty::Text {
        return fail(key, "native Map lookup requires a string key");
    }
    if method == "has" {
        Ok((
            Ty::Boolean,
            json!({"kind":"maphas","input":input,"key":key_ir}),
        ))
    } else {
        Ok((
            map.optional(),
            json!({"kind":"mapget","input":input,"key":key_ir}),
        ))
    }
}

pub(super) fn mutation<'a, 'tree>(
    call: Node<'tree>,
    source: &str,
    locals: &'a Symbols,
    visit: impl Fn(Node<'tree>, Ty) -> Result<(Ty, Value)>,
) -> Result<Option<(&'a Symbol, Value)>> {
    let target = field(call, "function")?;
    if target.kind() != "member_expression" {
        return Ok(None);
    }
    let receiver = field(target, "object")?;
    let property = field(target, "property")?;
    let method = text(property, source)?;
    if receiver.kind() != "identifier" || !matches!(method, "set" | "delete" | "clear") {
        return Ok(None);
    }
    let Some(binding) = locals.get(text(receiver, source)?) else {
        return Ok(None);
    };
    let Shape::Value(Some(Ty::Map(map))) = binding.shape else {
        return Ok(None);
    };
    let args = field(call, "arguments")?;
    if children(target) != [receiver, property]
        || children(call) != [target, args]
        || has_token(call, "?.")
        || has_token(target, "?.")
    {
        return fail(call, "native Map mutation must be a direct standalone call");
    }
    let args = children(args);
    let expected: &[Ty] = match method {
        "set" => &[Ty::Text, map.value()],
        "delete" => &[Ty::Text],
        _ => &[],
    };
    if args.len() != expected.len() {
        return fail(call, "native Map mutation has incorrect argument count");
    }
    let lowered = args
        .into_iter()
        .zip(expected)
        .map(|(node, expected)| {
            let (ty, value) = visit(node, *expected)?;
            if &ty != expected {
                return fail(node, "native Map mutation argument does not match its type");
            }
            Ok(value)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(Some((
        binding,
        json!({"kind":"expr","value":{
            "kind":"mapchange","op":method,"name":binding.ir_name,"args":lowered
        }}),
    )))
}
