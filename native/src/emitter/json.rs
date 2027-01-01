//! `JSON.stringify`: the value is written into a UTF-16 buffer as V8 writes it, following the
//! shape the front end derived from its checked type (`JsonShape`). Records are written by one
//! generated function each (`__tsr_json_record_N`), so recursive types terminate; everything
//! else is written inline. Object keys follow the order the front end decided.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, JsonShape, Scalar};

/// What `JSON.stringify` is given besides the value: whether a dynamic value in it can throw
/// (then the result is fallible, propagated as `propagate` says), and the replacer function or
/// array of property names.
pub(super) struct JsonOptions<'a> {
    pub space: Option<&'a Expr>,
    pub space_text: bool,
    pub optional: bool,
    pub dynamic: bool,
    pub replacer: Option<&'a Expr>,
    pub keys: Option<&'a Expr>,
    pub propagate: bool,
}

/// `null` as UTF-16 code units.
const NULL: &str = "out.extend_from_slice(js!(\"null\"));";
/// A comma unless the object was just opened.
const COMMA: &str =
    "if *out.last().expect(\"an open object\") != u16::from(b'{') { out.push(b','.into()); }";

impl Emitter<'_> {
    /// `JSON.stringify(value, replacer?, space?)`: the string, never `undefined` unless
    /// `optional` (the front end rejects static values that may be). A dynamic value in it can
    /// throw (a circular structure, a replacer), so with `json.dynamic` the result is a
    /// `Result` handled as `dyn_throwing` handles one.
    pub(super) fn json_stringify(
        &self,
        value: &Expr,
        shape: &JsonShape,
        json: JsonOptions<'_>,
        scope: &Scopes,
    ) -> Result<String> {
        let has_dynamic = self.json_dynamic(shape, &mut Vec::new())?;
        let cyclic = self.json_cyclic(shape, &mut Vec::new())?;
        if (has_dynamic || cyclic) != json.dynamic {
            return invalid("JSON.stringify of a dynamic value must be marked dynamic");
        }
        if (json.replacer.is_some() || json.keys.is_some()) && !matches!(shape, JsonShape::Dyn) {
            return invalid("a JSON.stringify replacer needs a dynamic value");
        }
        // A borrowed record or array parameter is a reference already, and so is the value an
        // optional chain names.
        let borrowed = matches!(value, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
        let (binding, ty) = match self.place(value, scope)? {
            Some((place, ty)) if borrowed && ty.is_owned() => (
                format!("let __tsr_json_0: &{} = {place};", Self::json_view(ty)),
                ty,
            ),
            Some((place, ty)) => (
                format!(
                    "let __tsr_json_0: &{} = {};",
                    Self::json_view(ty),
                    super::borrowed_place(&place)
                ),
                ty,
            ),
            None if let Some((selected, ty)) = self.selected_data(value, scope)? => (
                format!("let __tsr_json_0: &{} = {selected};", Self::json_view(ty)),
                ty,
            ),
            None => {
                let value = self.render_expression(value, scope, false)?;
                (
                    format!(
                        "let __tsr_json_value = {}; let __tsr_json_0: &{} = &__tsr_json_value;",
                        value.rust,
                        Self::json_view(value.ty)
                    ),
                    value.ty,
                )
            }
        };
        let mut body = String::new();
        let top_dynamic = matches!(shape, JsonShape::Dyn);
        if top_dynamic {
            if ty != Scalar::dynamic() {
                return invalid("JSON dynamic shape over a static value");
            }
            // `undefined` writes nothing, and the result is `undefined`.
            let keys = match json.keys {
                Some(keys) => format!(
                    "::core::option::Option::Some({}::json_keys(&{}))",
                    super::dynamic::MODULE,
                    self.expression(keys, scope)?
                        .expect(Scalar::dynamic(), "JSON.stringify replacer")?
                ),
                None => "::core::option::Option::None".to_owned(),
            };
            match json.replacer {
                Some(replacer) => {
                    let Expr::Closure { ty, .. } = replacer else {
                        return invalid("a JSON.stringify replacer must be a closure");
                    };
                    let fallible = self
                        .fallible_closures
                        .contains(&(std::ptr::from_ref(replacer) as usize));
                    let closure = self.closure(replacer, *ty, fallible, scope)?;
                    let call = if fallible {
                        "__tsr_json_replacer(holder, key.to_vec(), value)".to_owned()
                    } else {
                        "::core::result::Result::Ok(__tsr_json_replacer(holder, key.to_vec(), value))"
                            .to_owned()
                    };
                    body.push_str(&format!(
                        "let mut __tsr_json_replacer = {closure}; __tsr_json_written = __tsr_json_0.json_replaced(out, ::core::option::Option::Some(&mut |holder, key: &[u16], value| {call}), {keys}); "
                    ));
                }
                None if json.keys.is_some() => body.push_str(&format!(
                    "__tsr_json_written = __tsr_json_0.json_replaced(out, ::core::option::Option::None, {keys}); "
                )),
                None => body.push_str("__tsr_json_written = __tsr_json_0.json_write(out); "),
            }
        } else {
            if json.optional {
                return invalid("only a dynamic value's JSON can be undefined");
            }
            self.json_write(shape, ty, "__tsr_json_0", 0, &mut body)?;
        }
        let text = self.text_module();
        let (gap, result) = match json.space {
            Some(space) => {
                let gap = if json.space_text {
                    let value = self.text_view(space, scope)?;
                    self.require_helpers(&["json_indent", "json_gap_text"]);
                    format!("self::{text}::json_gap_text({value})")
                } else {
                    let value = self
                        .expression(space, scope)?
                        .expect(Scalar::F64, "JSON space")?;
                    self.require_helpers(&["json_indent", "json_gap_number"]);
                    format!("self::{text}::json_gap_number({value})")
                };
                (
                    format!("let __tsr_json_gap = {gap}; "),
                    format!("self::{text}::json_indent(&__tsr_json_out, &__tsr_json_gap)"),
                )
            }
            None => (String::new(), String::from("__tsr_json_out")),
        };
        if top_dynamic {
            let result = if json.optional {
                format!(
                    "if __tsr_json_defined {{ ::core::option::Option::Some({result}) }} else {{ ::core::option::Option::None }}"
                )
            } else {
                format!(
                    "if __tsr_json_defined {{ {result} }} else {{ panic!(\"JSON.stringify returned undefined where a string was expected\") }}"
                )
            };
            let written = format!(
                "{{ {binding} {gap}let mut __tsr_json_out: ::std::vec::Vec<u16> = ::std::vec::Vec::new(); let __tsr_json_written; {{ let out = &mut __tsr_json_out; {body}}} __tsr_json_written.map(|__tsr_json_defined| {result}) }}"
            );
            return Ok(self.dyn_throwing(written, json.propagate));
        }
        if json.dynamic {
            // A dynamic value inside writes what it can and keeps its error for the end, as a
            // record closing a circle does.
            let circle = "match self::__tsr_object::json_failure() { ::core::option::Option::Some(message) => ::core::result::Result::Err(self::__tsr_error::Error::new(\"TypeError\", message)), ::core::option::Option::None => ::core::result::Result::Ok(()) }";
            let checked = match (has_dynamic, cyclic) {
                (true, true) => format!(
                    "{}::json_error().and_then(|()| {circle}).map(|()| {result})",
                    super::dynamic::MODULE
                ),
                (true, false) => format!(
                    "{}::json_error().map(|()| {result})",
                    super::dynamic::MODULE
                ),
                (false, _) if self.catches => format!("({circle}).map(|()| {result})"),
                // Nothing catches it: the program stops.
                (false, _) => {
                    return Ok(format!(
                        "{{ {binding} {gap}let mut __tsr_json_out: ::std::vec::Vec<u16> = ::std::vec::Vec::new(); {{ let out = &mut __tsr_json_out; {body}}} if let ::core::option::Option::Some(message) = self::__tsr_object::json_failure() {{ ::core::panic!(\"TypeError: {{}}\", ::std::string::String::from_utf16_lossy(&message)); }} {result} }}"
                    ));
                }
            };
            let written = format!(
                "{{ {binding} {gap}let mut __tsr_json_out: ::std::vec::Vec<u16> = ::std::vec::Vec::new(); {{ let out = &mut __tsr_json_out; {body}}} {checked} }}"
            );
            return Ok(self.dyn_throwing(written, json.propagate));
        }
        Ok(format!(
            "{{ {binding} {gap}let mut __tsr_json_out: ::std::vec::Vec<u16> = ::std::vec::Vec::new(); {{ let out = &mut __tsr_json_out; {body}}} {result} }}"
        ))
    }

    /// The emitted name of the generated function writing a namespace's JSON, which cannot
    /// throw.
    fn namespace_json_helper(&self, helper: &str) -> Result<String> {
        let Some(emitted) = self.emitted_globals.get(helper) else {
            return invalid(format!("missing namespace JSON function {helper}"));
        };
        if self.fallible.contains(helper) {
            return invalid("a namespace JSON function cannot throw");
        }
        Ok(format!("self::{emitted}"))
    }

    /// The emitted name of a generated function writing an object's JSON, which cannot throw.
    fn instance_json_helper(&self, helper: &str) -> Result<String> {
        let Some(emitted) = self.emitted_globals.get(helper) else {
            return invalid(format!("missing class JSON function {helper}"));
        };
        if self.fallible.contains(helper) {
            return invalid("JSON.stringify of a class whose toJSON can throw is unsupported");
        }
        Ok(format!("self::{emitted}"))
    }

    /// Whether a shape writes a dynamic value somewhere (through the records it names).
    pub(super) fn json_dynamic(&self, shape: &JsonShape, seen: &mut Vec<usize>) -> Result<bool> {
        Ok(match shape {
            JsonShape::Dyn | JsonShape::Reason { .. } => true,
            JsonShape::Opt { v, .. }
            | JsonShape::Array { v }
            | JsonShape::Dict { v }
            | JsonShape::Shared { v } => self.json_dynamic(v, seen)?,
            JsonShape::Union { members, .. } => {
                let mut any = false;
                for member in members {
                    any |= self.json_dynamic(member, seen)?;
                }
                any
            }
            JsonShape::Variants { members, .. } => {
                let mut any = false;
                for member in members {
                    any |= self.json_dynamic(&member.v, seen)?;
                }
                any
            }
            JsonShape::Tuple { items: fields } | JsonShape::Record { fields, .. } => {
                let mut any = false;
                for field in fields {
                    any |= self.json_dynamic(&field.v, seen)?;
                }
                any
            }
            JsonShape::Ref { id } => {
                if seen.contains(id) {
                    return Ok(false);
                }
                seen.push(*id);
                let Some(inner) = self.json_shapes.get(*id) else {
                    return invalid(format!("missing JSON record shape {id}"));
                };
                self.json_dynamic(inner, seen)?
            }
            JsonShape::Instance { classes, .. } => {
                let mut any = false;
                for class in classes {
                    for field in &class.fields {
                        any |= self.json_dynamic(&field.v, seen)?;
                    }
                    if let Some(method) = &class.to_json {
                        any |= self.json_dynamic(&method.v, seen)?;
                    }
                }
                any
            }
            _ => false,
        })
    }

    /// Whether writing a shape may meet an object already being written: a record that may
    /// hold itself, through the records it names.
    pub(super) fn json_cyclic(&self, shape: &JsonShape, seen: &mut Vec<usize>) -> Result<bool> {
        Ok(match shape {
            JsonShape::Record { cyclic: true, .. } | JsonShape::Instance { cyclic: true, .. } => {
                true
            }
            JsonShape::Opt { v, .. }
            | JsonShape::Array { v }
            | JsonShape::Dict { v }
            | JsonShape::Shared { v } => self.json_cyclic(v, seen)?,
            JsonShape::Union { members, .. } => {
                let mut any = false;
                for member in members {
                    any |= self.json_cyclic(member, seen)?;
                }
                any
            }
            JsonShape::Variants { members, .. } => {
                let mut any = false;
                for member in members {
                    any |= self.json_cyclic(&member.v, seen)?;
                }
                any
            }
            JsonShape::Tuple { items: fields } | JsonShape::Record { fields, .. } => {
                let mut any = false;
                for field in fields {
                    any |= self.json_cyclic(&field.v, seen)?;
                }
                any
            }
            JsonShape::Ref { id } => {
                if seen.contains(id) {
                    return Ok(false);
                }
                seen.push(*id);
                let Some(inner) = self.json_shapes.get(*id) else {
                    return invalid(format!("missing JSON record shape {id}"));
                };
                self.json_cyclic(inner, seen)?
            }
            JsonShape::Instance { classes, .. } => {
                let mut any = false;
                for class in classes {
                    for field in &class.fields {
                        any |= self.json_cyclic(&field.v, seen)?;
                    }
                    if let Some(method) = &class.to_json {
                        any |= self.json_cyclic(&method.v, seen)?;
                    }
                }
                any
            }
            _ => false,
        })
    }

    /// The type a written value is borrowed as: slices for strings, arrays and typed arrays.
    pub(super) fn json_view(ty: Scalar) -> String {
        if ty == Scalar::Text {
            return String::from("[u16]");
        }
        if ty == Scalar::Bytes {
            return String::from("[u8]");
        }
        if let Some(element) = ty.element() {
            return format!("[{element}]");
        }
        if let Some(kind) = ty.typed() {
            return format!("[{}]", kind.rust());
        }
        ty.to_string()
    }

    /// Statements writing `var` (a `&json_view(ty)`) into `out`.
    pub(super) fn json_write(
        &self,
        shape: &JsonShape,
        ty: Scalar,
        var: &str,
        depth: usize,
        code: &mut String,
    ) -> Result<()> {
        let next = format!("__tsr_json_{}", depth + 1);
        let text = self.text_module();
        match shape {
            JsonShape::Number => {
                if ty != Scalar::F64 {
                    return invalid("JSON number shape over a non-number");
                }
                self.require_helpers(&["number_text"]);
                let int = self.int_module();
                code.push_str(&format!(
                    "if {var}.is_finite() {{ out.extend(self::{int}::number_text(*{var})); }} else {{ {NULL} }} "
                ));
            }
            JsonShape::Bool => code.push_str(&format!(
                "out.extend_from_slice(if *{var} {{ js!(\"true\") }} else {{ js!(\"false\") }}); "
            )),
            JsonShape::Text => {
                self.require_helpers(&["json_quote"]);
                code.push_str(&format!("self::{text}::json_quote(out, {var}); "));
            }
            JsonShape::Date => {
                if ty != Scalar::date() {
                    return invalid("JSON date shape over a non-date");
                }
                self.require_helpers(&["json_quote"]);
                // Date.prototype.toJSON: the ISO string of a valid date, else null.
                code.push_str(&format!(
                    "if let ::core::option::Option::Some(iso) = {var}.to_json() {{ self::{text}::json_quote(out, &iso); }} else {{ {NULL} }} "
                ));
            }
            JsonShape::Bigint {
                before,
                after,
                number,
            } => {
                if ty != Scalar::bigint() {
                    return invalid("JSON bigint shape over a non-bigint");
                }
                if *number {
                    self.require_helpers(&["number_text"]);
                    let int = self.int_module();
                    code.push_str(&format!(
                        "let {next} = self::__tsr_bigint::to_number({var}); if {next}.is_finite() {{ out.extend(self::{int}::number_text({next})); }} else {{ {NULL} }} "
                    ));
                } else {
                    self.require_helpers(&["json_quote"]);
                    let parts: Vec<String> = [
                        (!before.is_empty()).then(|| format!("&{before:?}[..]")),
                        Some(format!("&self::__tsr_bigint::to_text({var}, 10.0)[..]")),
                        (!after.is_empty()).then(|| format!("&{after:?}[..]")),
                    ]
                    .into_iter()
                    .flatten()
                    .collect();
                    let text_value = if parts.len() == 1 {
                        parts[0].trim_end_matches("[..]").to_string()
                    } else {
                        format!("&[{}].concat()", parts.join(", "))
                    };
                    code.push_str(&format!("self::{text}::json_quote(out, {text_value}); "));
                }
            }
            JsonShape::Module { helper } => {
                if ty != Scalar::F64 && !ty.is_module() {
                    return invalid("JSON namespace shape over a non-number");
                }
                let helper = self.namespace_json_helper(helper)?;
                code.push_str(&format!("out.extend({helper}(*{var})); "));
            }
            JsonShape::Union {
                namespace,
                members: shapes,
            } => {
                let Some(members) = ty.union_members() else {
                    return invalid("JSON union shape over a non-union");
                };
                if !shapes.is_empty() && shapes.len() != members.len() {
                    return invalid("a JSON union shape needs one shape for each member");
                }
                code.push_str(&format!("match {var} {{ "));
                for (index, member) in members.into_iter().enumerate() {
                    let Some(variant) = ty.union_variant(member) else {
                        return invalid("unsupported union member");
                    };
                    code.push_str(&format!(
                        "{}::{variant}({next}) => {{ ",
                        super::union_path(ty)
                    ));
                    if let Some(shape) = shapes.get(index) {
                        self.json_write(shape, member, &next, depth + 1, code)?;
                        code.push_str("} ");
                        continue;
                    }
                    let inner = match member {
                        Scalar::F64 => JsonShape::Number,
                        Scalar::Bool => JsonShape::Bool,
                        _ if member.is_module() => {
                            let Some(helper) = namespace else {
                                return invalid(
                                    "JSON.stringify of a union with a module namespace",
                                );
                            };
                            JsonShape::Module {
                                helper: helper.clone(),
                            }
                        }
                        Scalar::Text => JsonShape::Text,
                        _ => return invalid("a JSON union member needs its shape"),
                    };
                    self.json_write(&inner, member, &next, depth + 1, code)?;
                    code.push_str("} ");
                }
                code.push_str("} ");
            }
            JsonShape::Null | JsonShape::Function => {
                code.push_str(&format!("let _ = {var}; {NULL} "))
            }
            JsonShape::Empty => {
                code.push_str(&format!(
                    "let _ = {var}; out.extend_from_slice(js!(\"{{}}\")); "
                ));
            }
            JsonShape::Typed => {
                self.require_helpers(&["number_text", "json_quote"]);
                // A Float64Array's elements are numbers already; the others widen exactly.
                let item = if ty.typed() == Some(crate::types::Typed::F64) {
                    "*item"
                } else {
                    "f64::from(*item)"
                };
                let int = self.int_module();
                code.push_str(&format!(
                    "out.push(b'{{'.into()); for (index, item) in {var}.iter().enumerate() {{ if index > 0 {{ out.push(b','.into()); }} \
                     self::{text}::json_quote(out, &self::{int}::number_text(index as f64)); out.push(b':'.into()); \
                     let item = {item}; if item.is_finite() {{ out.extend(self::{int}::number_text(item)); }} else {{ {NULL} }} }} out.push(b'}}'.into()); "
                ));
            }
            JsonShape::Opt { v, .. } => {
                let Some(inner) = ty.defined() else {
                    return invalid("JSON optional shape over a non-optional");
                };
                code.push_str(&format!(
                    "match {var} {{ ::core::option::Option::Some({next}) => {{ let {next}: &{} = {next}; ",
                    Self::json_view(inner)
                ));
                self.json_write(v, inner, &next, depth + 1, code)?;
                code.push_str(&format!(
                    "}} ::core::option::Option::None => {{ {NULL} }} }} "
                ));
            }
            JsonShape::Array { v } => {
                let Some(element) = ty.element() else {
                    return invalid("JSON array shape over a non-array");
                };
                // An array on the way to a record closing a circle is named in the message.
                let (open, key, close) = if self.json_cyclic(v, &mut Vec::new())? {
                    (
                        "if let ::core::option::Option::Some(__tsr_json_open) = self::__tsr_object::JsonOpen::new(0, \"Array\") { ",
                        "self::__tsr_object::json_key(self::__tsr_object::JsonKey::Index(index)); ",
                        "} ",
                    )
                } else {
                    ("", "", "")
                };
                code.push_str(&format!(
                    "{open}out.push(b'['.into()); for (index, {next}) in {var}.iter().enumerate() {{ if index > 0 {{ out.push(b','.into()); }} {key}let {next}: &{} = {next}; ",
                    Self::json_view(element)
                ));
                self.json_write(v, element, &next, depth + 1, code)?;
                code.push_str(&format!("}} out.push(b']'.into()); {close}"));
            }
            JsonShape::Tuple { items } => {
                let fields = self.json_fields(ty)?;
                let cyclic = self.json_cyclic(shape, &mut Vec::new())?;
                if cyclic {
                    code.push_str("if let ::core::option::Option::Some(__tsr_json_open) = self::__tsr_object::JsonOpen::new(0, \"Array\") { ");
                }
                code.push_str("out.push(b'['.into()); ");
                for (index, item) in items.iter().enumerate() {
                    let Some((_, rust, field_ty)) =
                        fields.iter().find(|(name, _, _)| *name == item.field)
                    else {
                        return invalid(format!("unknown tuple field {}", item.field));
                    };
                    if index > 0 {
                        code.push_str("out.push(b','.into()); ");
                    }
                    if cyclic && self.json_cyclic(&item.v, &mut Vec::new())? {
                        code.push_str(&format!(
                            "self::__tsr_object::json_key(self::__tsr_object::JsonKey::Index({index})); "
                        ));
                    }
                    code.push_str(&format!(
                        "{{ let {next}: &{} = &{var}.{rust}; ",
                        Self::json_view(*field_ty)
                    ));
                    self.json_write(&item.v, *field_ty, &next, depth + 1, code)?;
                    code.push_str("} ");
                }
                code.push_str("out.push(b']'.into()); ");
                if cyclic {
                    code.push_str("} ");
                }
            }
            JsonShape::Record { .. } | JsonShape::Instance { .. } => {
                return invalid("a JSON record shape must be named by the json table");
            }
            JsonShape::Variants { root, members } => {
                let classes = members.iter().map(|member| member.class.as_str());
                code.push_str(&self.variant_match(root, ty, var, classes)?);
                for (index, member) in members.iter().enumerate() {
                    code.push_str(&format!("{index} => {{ "));
                    self.json_write(&member.v, ty, var, depth, code)?;
                    code.push_str("} ");
                }
                code.push_str("_ => ::core::unreachable!(), } ");
            }
            JsonShape::Ref { id } => {
                let name = self.json_record_function(*id, ty)?;
                code.push_str(&format!("self::{name}(out, {var}); "));
            }
            JsonShape::Dyn => {
                if ty != Scalar::dynamic() {
                    return invalid("JSON dynamic shape over a static value");
                }
                // `undefined` in an array is written as null.
                code.push_str(&format!("if !{var}.json_nested(out) {{ {NULL} }} "));
            }
            JsonShape::Viewed { helper } => {
                if !ty.is_class() {
                    return invalid("JSON instance shape over a value that is not a handle");
                }
                let helper = self.instance_json_helper(helper)?;
                code.push_str(&format!("out.extend({helper}({var})); "));
            }
            JsonShape::Reason { helper } => {
                if ty != Scalar::error() {
                    return invalid("JSON error shape over a value that is not an Error");
                }
                let dynamic = super::dynamic::MODULE;
                let plain = format!(
                    "if !{dynamic}::reason_value(&__tsr_json_reason).json_nested(out) {{ {NULL} }} "
                );
                code.push_str(&format!("{{ let __tsr_json_reason = {var}.clone(); "));
                match helper {
                    Some(helper) => {
                        let helper = self.instance_json_helper(helper)?;
                        code.push_str(&format!(
                            "match {helper}(__tsr_json_reason.clone()) {{ ::core::option::Option::Some(text) => out.extend(text), ::core::option::Option::None => {{ {plain}}} }} "
                        ));
                    }
                    None => code.push_str(&plain),
                }
                code.push_str("} ");
            }
            JsonShape::Shared { v } => {
                let Some(root) = ty.class_name() else {
                    return invalid("JSON shared shape over a value that is not a handle");
                };
                let (items, rust, _) = self.class_field(&root, "items")?;
                code.push_str(&format!(
                    "{{ let __tsr_json_items = {var}.with(|o| o.ref_{rust}().clone()); let {next}: &{} = &__tsr_json_items; ",
                    Self::json_view(items)
                ));
                self.json_write(v, items, &next, depth + 1, code)?;
                code.push_str("} ");
            }
            JsonShape::Dict { v } => {
                let Some(value) = ty.dict_value() else {
                    return invalid("JSON dictionary shape over a non-dictionary");
                };
                self.require_helpers(&["dict_keys", "dict_values", "json_quote"]);
                let open = if self.json_cyclic(v, &mut Vec::new())? {
                    "if let ::core::option::Option::Some(__tsr_json_open) = self::__tsr_object::JsonOpen::new(0, \"Object\") { "
                } else {
                    ""
                };
                code.push_str(open);
                code.push_str(&format!(
                    "out.push(b'{{'.into()); for (key, {next}) in {var}.keys().iter().zip({var}.values().iter()) {{ let {next}: &{} = {next}; ",
                    Self::json_view(value)
                ));
                let mut key =
                    format!("self::{text}::json_quote(out, key); out.push(b':'.into()); ");
                let cyclic = self.json_cyclic(v, &mut Vec::new())?;
                if cyclic {
                    key.push_str("self::__tsr_object::json_key(self::__tsr_object::JsonKey::Property(::std::borrow::Cow::Owned(::std::string::String::from_utf16_lossy(key)))); ");
                }
                self.json_member(v, value, &next, depth + 1, &key, code)?;
                code.push_str("} out.push(b'}'.into()); ");
                if !open.is_empty() {
                    code.push_str("} ");
                }
            }
        }
        Ok(())
    }

    /// An object member: skipped when its value is `undefined`, else a comma (unless first),
    /// the key (written by `key`) and the value.
    pub(super) fn json_member(
        &self,
        shape: &JsonShape,
        ty: Scalar,
        var: &str,
        depth: usize,
        key: &str,
        code: &mut String,
    ) -> Result<()> {
        // (An optional member is tested once it is known to be there.)
        if !matches!(shape, JsonShape::Opt { null: false, .. })
            && let Some(function) = Self::json_function(shape, ty)
        {
            let mut member = String::new();
            self.json_defined(shape, ty, var, depth, key, &mut member)?;
            code.push_str(&format!(
                "if !::core::matches!({var}, {function}) {{ {member}}} "
            ));
            return Ok(());
        }
        self.json_defined(shape, ty, var, depth, key, code)
    }

    /// The pattern of the function a union value may hold.
    fn json_function(shape: &JsonShape, ty: Scalar) -> Option<String> {
        match shape {
            JsonShape::Opt { v, .. } => Some(format!(
                "::core::option::Option::Some({})",
                Self::json_function(v, ty.defined()?)?
            )),
            JsonShape::Union { members, .. } => {
                let index = members
                    .iter()
                    .position(|member| matches!(member, JsonShape::Function))?;
                let variant = ty.union_variant(*ty.union_members()?.get(index)?)?;
                Some(format!("{}::{variant}(_)", super::union_path(ty)))
            }
            _ => None,
        }
    }

    /// An object member that is no function.
    fn json_defined(
        &self,
        shape: &JsonShape,
        ty: Scalar,
        var: &str,
        depth: usize,
        key: &str,
        code: &mut String,
    ) -> Result<()> {
        if matches!(shape, JsonShape::Dyn) {
            // A member writing nothing (`undefined`, a function) is taken back.
            code.push_str(&format!(
                "{{ let __tsr_json_mark = out.len(); {COMMA} {key}if !{var}.json_nested(out) {{ out.truncate(__tsr_json_mark); }} }} "
            ));
            return Ok(());
        }
        if matches!(shape, JsonShape::Function)
            || matches!(shape, JsonShape::Opt { null: false, v } if matches!(**v, JsonShape::Function))
        {
            code.push_str(&format!("let _ = {var}; "));
            return Ok(());
        }
        if let JsonShape::Opt { null: false, v } = shape
            && matches!(**v, JsonShape::Dyn)
        {
            // An unset optional dynamic property, or one holding `undefined`, is skipped.
            let next = format!("__tsr_json_{}", depth + 1);
            code.push_str(&format!(
                "if let ::core::option::Option::Some({next}) = {var} {{ let __tsr_json_mark = out.len(); {COMMA} {key}if !{next}.json_nested(out) {{ out.truncate(__tsr_json_mark); }} }} "
            ));
            return Ok(());
        }
        if let JsonShape::Opt { null: false, v } = shape {
            let Some(inner) = ty.defined() else {
                return invalid("JSON optional shape over a non-optional");
            };
            let next = format!("__tsr_json_{}", depth + 1);
            code.push_str(&format!(
                "if let ::core::option::Option::Some({next}) = {var} {{ let {next}: &{} = {next}; ",
                Self::json_view(inner)
            ));
            if Self::json_function(v, inner).is_some() {
                self.json_member(v, inner, &next, depth + 1, key, code)?;
                code.push_str("} ");
                return Ok(());
            }
            code.push_str(&format!("{COMMA} {key}"));
            self.json_write(v, inner, &next, depth + 1, code)?;
            code.push_str("} ");
            return Ok(());
        }
        code.push_str(&format!("{COMMA} {key}"));
        self.json_write(shape, ty, var, depth, code)
    }

    /// A record's or tuple's fields: IR name, Rust name and type.
    fn json_fields(&self, ty: Scalar) -> Result<Vec<(String, String, Scalar)>> {
        let Some(name) = ty.record_name() else {
            return invalid("JSON record shape over a non-record");
        };
        let Some(fields) = self.records.get(name.as_str()) else {
            return invalid(format!("unknown record {name}"));
        };
        Ok(fields
            .iter()
            .map(|(field, rust)| (field.name.clone(), rust.clone(), field.ty))
            .collect())
    }

    /// The function writing records of the json table's entry `id` (generated once).
    fn json_record_function(&self, id: usize, ty: Scalar) -> Result<String> {
        let name = format!("__tsr_json_record_{id}");
        if self.json_functions.borrow().contains_key(&id) {
            return Ok(name);
        }
        let (record, order, cyclic) = match self.json_shapes.get(id) {
            Some(JsonShape::Record {
                name,
                fields,
                cyclic,
            }) => (name, fields, cyclic),
            Some(JsonShape::Instance {
                root,
                classes,
                cyclic,
            }) => return self.json_instance_function(id, ty, root, classes, *cyclic),
            _ => return invalid(format!("missing JSON record shape {id}")),
        };
        // An object with identity: its fields are read by their member names under its lock.
        let shared = ty.class_name().filter(|_| ty.record_name().is_none());
        if shared.as_ref().or(ty.record_name().as_ref()) != Some(record)
            && !self.under_root(shared.as_deref(), record)
        {
            return invalid(format!("JSON record shape {record} over {ty}"));
        }
        self.json_functions.borrow_mut().insert(id, String::new());
        let fields = match &shared {
            Some(root) => order
                .iter()
                .map(|item| {
                    let ir = item.ir.as_deref().unwrap_or(&item.field);
                    let (ty, rust, _) = self.class_field(root, ir)?;
                    Ok((item.field.clone(), rust, ty))
                })
                .chain(
                    order
                        .iter()
                        .filter_map(|item| item.rank.as_deref())
                        .map(|rank| {
                            let (ty, rust, _) = self.class_field(root, rank)?;
                            Ok((rank.to_owned(), rust, ty))
                        }),
                )
                .collect::<Result<Vec<_>>>()?,
            None => self.json_fields(ty)?,
        };
        let mut body = String::new();
        let ranked = order.iter().any(|item| item.rank.is_some());
        if ranked {
            body.push_str("let mut __tsr_order = [");
            for (i, item) in order.iter().enumerate() {
                let rank = if let Some(bit) = &item.rank {
                    let Some((_, rust, _)) = fields
                        .iter()
                        .find(|(name, _, ty)| name == bit && *ty == Scalar::F64)
                    else {
                        return invalid(format!("unknown record rank {bit}"));
                    };
                    if shared.is_some() {
                        format!("__tsr_json_0.with(|o| *o.ref_{rust}())")
                    } else {
                        format!("__tsr_json_0.{rust}")
                    }
                } else {
                    "-2.0_f64".to_owned()
                };
                body.push_str(&format!("({rank}, {i}usize),"));
            }
            body.push_str("]; __tsr_order.sort_by(|a,b| a.0.total_cmp(&b.0)); for (_, __tsr_index) in __tsr_order { match __tsr_index { ");
        }
        for (i, item) in order.iter().enumerate() {
            if ranked {
                body.push_str(&format!("{i} => "));
            }
            let Some((_, rust, field_ty)) = fields.iter().find(|(name, _, _)| *name == item.field)
            else {
                return invalid(format!("unknown record field {}", item.field));
            };
            let mut units = Vec::new();
            json_quote_units(&item.field, &mut units);
            units.push(58);
            let mut key = format!(
                "out.extend_from_slice({}); ",
                super::literals::text_slice(&units)
            );
            if self.json_cyclic(&item.v, &mut Vec::new())? {
                key.push_str(&format!(
                    "self::__tsr_object::json_key(self::__tsr_object::JsonKey::Property(::std::borrow::Cow::Borrowed({:?}))); ",
                    item.field
                ));
            }
            // A shared object's field is copied out, so that no lock is held while a value
            // holding the object again is written.
            let mut base = *field_ty;
            while let Some(inner) = base.defined() {
                base = inner;
            }
            let copy = matches!(base, Scalar::F64 | Scalar::Bool);
            let read = if shared.is_some() && copy {
                format!("__tsr_json_0.with(|o| *o.ref_{rust}())")
            } else if shared.is_some() {
                format!("__tsr_json_0.with(|o| o.ref_{rust}().clone())")
            } else {
                format!("__tsr_json_0.{rust}")
            };
            body.push_str(&format!(
                "{{ let __tsr_json_1: &{} = &{read}; ",
                Self::json_view(*field_ty)
            ));
            self.json_member(&item.v, *field_ty, "__tsr_json_1", 1, &key, &mut body)?;
            body.push_str("} ");
        }
        if ranked {
            body.push_str("_ => ::core::unreachable!(), } } ");
        }
        // A record without identity on the way to a circle is named in the message.
        let open = if !*cyclic {
            ""
        } else if shared.is_some() {
            "let ::core::option::Option::Some(__tsr_json_open) = self::__tsr_object::JsonOpen::new(__tsr_json_0.address(), \"Object\") else { return; }; "
        } else {
            "let ::core::option::Option::Some(__tsr_json_open) = self::__tsr_object::JsonOpen::new(0, \"Object\") else { return; }; "
        };
        let function = format!(
            "\nfn {name}(out: &mut ::std::vec::Vec<u16>, __tsr_json_0: &{ty}) {{\n    {open}out.push(b'{{'.into()); {body}out.push(b'}}'.into());\n}}\n"
        );
        self.json_functions.borrow_mut().insert(id, function);
        Ok(name)
    }
}

/// A JSON string literal of `text` (QuoteJSONString), as UTF-16 code units.
pub(super) fn json_quote_units(text: &str, out: &mut Vec<u16>) {
    out.push(34);
    for unit in text.encode_utf16() {
        match unit {
            0x22 => out.extend([92, 34]),
            0x5C => out.extend([92, 92]),
            0x08 => out.extend([92, 98]),
            0x0C => out.extend([92, 102]),
            0x0A => out.extend([92, 110]),
            0x0D => out.extend([92, 114]),
            0x09 => out.extend([92, 116]),
            0..=0x1F => out.extend(format!("\\u{unit:04x}").encode_utf16()),
            _ => out.push(unit),
        }
    }
    out.push(34);
}
