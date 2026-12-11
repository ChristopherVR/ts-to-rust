//! `JSON.stringify`: the value is written into a UTF-16 buffer as V8 writes it, following the
//! shape the front end derived from its checked type (`JsonShape`). Records are written by one
//! generated function each (`__tsr_json_record_N`), so recursive types terminate; everything
//! else is written inline. Object keys follow the order the front end decided.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, JsonShape, Scalar};

/// `null` as UTF-16 code units.
const NULL: &str = "out.extend_from_slice(&[110, 117, 108, 108]);";
/// A comma unless the object was just opened.
const COMMA: &str = "if *out.last().expect(\"an open object\") != 123 { out.push(44); }";

impl Emitter<'_> {
    /// `JSON.stringify(value, undefined, space?)`: the string, never `undefined` (the front end
    /// rejects values that may be).
    pub(super) fn json_stringify(
        &self,
        value: &Expr,
        shape: &JsonShape,
        space: Option<&Expr>,
        space_text: bool,
        optional: bool,
        scope: &Scopes,
    ) -> Result<String> {
        // A borrowed record parameter is a reference already.
        let borrowed = matches!(value, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
        let (binding, ty) = match self.place(value, scope)? {
            Some((place, ty)) if borrowed && ty.record_name().is_some() => (
                format!("let __tsr_json_0: &{} = {place};", Self::json_view(ty)),
                ty,
            ),
            Some((place, ty)) => (
                format!("let __tsr_json_0: &{} = &{place};", Self::json_view(ty)),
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
            body.push_str("__tsr_json_defined = __tsr_json_0.json_write(out); ");
        } else {
            if optional {
                return invalid("only a dynamic value's JSON can be undefined");
            }
            self.json_write(shape, ty, "__tsr_json_0", 0, &mut body)?;
        }
        let text = self.text_module();
        let (gap, result) = match space {
            Some(space) => {
                let expected = if space_text {
                    Scalar::Text
                } else {
                    Scalar::F64
                };
                let value = self
                    .expression(space, scope)?
                    .expect(expected, "JSON space")?;
                let gap = if space_text {
                    self.require_helpers(&["json_indent", "json_gap_text"]);
                    format!("self::{text}::json_gap_text(&{value})")
                } else {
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
            let result = if optional {
                format!(
                    "if __tsr_json_defined {{ ::core::option::Option::Some({result}) }} else {{ ::core::option::Option::None }}"
                )
            } else {
                format!(
                    "if __tsr_json_defined {{ {result} }} else {{ panic!(\"JSON.stringify returned undefined where a string was expected\") }}"
                )
            };
            return Ok(format!(
                "{{ {binding} {gap}let mut __tsr_json_out: ::std::vec::Vec<u16> = ::std::vec::Vec::new(); let __tsr_json_defined; {{ let out = &mut __tsr_json_out; {body}}} {result} }}"
            ));
        }
        Ok(format!(
            "{{ {binding} {gap}let mut __tsr_json_out: ::std::vec::Vec<u16> = ::std::vec::Vec::new(); {{ let out = &mut __tsr_json_out; {body}}} {result} }}"
        ))
    }

    /// The type a written value is borrowed as: slices for strings, arrays and typed arrays.
    fn json_view(ty: Scalar) -> String {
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
    fn json_write(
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
                "out.extend_from_slice(if *{var} {{ &[116, 114, 117, 101][..] }} else {{ &[102, 97, 108, 115, 101][..] }}); "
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
                    "if {var}.time().is_finite() {{ self::{text}::json_quote(out, &{var}.to_iso_string()); }} else {{ {NULL} }} "
                ));
            }
            JsonShape::Union => {
                let Some(members) = ty.union_members() else {
                    return invalid("JSON union shape over a non-union");
                };
                code.push_str(&format!("match {var} {{ "));
                for member in members {
                    let Some(variant) = Scalar::union_variant(member) else {
                        return invalid("unsupported union member");
                    };
                    let inner = match member {
                        Scalar::F64 => JsonShape::Number,
                        Scalar::Bool => JsonShape::Bool,
                        _ => JsonShape::Text,
                    };
                    code.push_str(&format!("{ty}::{variant}({next}) => {{ "));
                    self.json_write(&inner, member, &next, depth + 1, code)?;
                    code.push_str("} ");
                }
                code.push_str("} ");
            }
            JsonShape::Empty => {
                code.push_str(&format!(
                    "let _ = {var}; out.extend_from_slice(&[123, 125]); "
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
                    "out.push(123); for (index, item) in {var}.iter().enumerate() {{ if index > 0 {{ out.push(44); }} \
                     self::{text}::json_quote(out, &self::{int}::number_text(index as f64)); out.push(58); \
                     let item = {item}; if item.is_finite() {{ out.extend(self::{int}::number_text(item)); }} else {{ {NULL} }} }} out.push(125); "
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
                code.push_str(&format!("}} ::core::option::Option::None => {{ {NULL} }} }} "));
            }
            JsonShape::Array { v } => {
                let Some(element) = ty.element() else {
                    return invalid("JSON array shape over a non-array");
                };
                code.push_str(&format!(
                    "out.push(91); for (index, {next}) in {var}.iter().enumerate() {{ if index > 0 {{ out.push(44); }} let {next}: &{} = {next}; ",
                    Self::json_view(element)
                ));
                self.json_write(v, element, &next, depth + 1, code)?;
                code.push_str("} out.push(93); ");
            }
            JsonShape::Tuple { items } => {
                let fields = self.json_fields(ty)?;
                code.push_str("out.push(91); ");
                for (index, item) in items.iter().enumerate() {
                    let Some((_, rust, field_ty)) =
                        fields.iter().find(|(name, _, _)| *name == item.field)
                    else {
                        return invalid(format!("unknown tuple field {}", item.field));
                    };
                    if index > 0 {
                        code.push_str("out.push(44); ");
                    }
                    code.push_str(&format!(
                        "{{ let {next}: &{} = &{var}.{rust}; ",
                        Self::json_view(*field_ty)
                    ));
                    self.json_write(&item.v, *field_ty, &next, depth + 1, code)?;
                    code.push_str("} ");
                }
                code.push_str("out.push(93); ");
            }
            JsonShape::Record { .. } => {
                return invalid("a JSON record shape must be named by the json table");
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
                code.push_str(&format!("if !{var}.json_write(out) {{ {NULL} }} "));
            }
            JsonShape::Dict { v } => {
                let Some(value) = ty.dict_value() else {
                    return invalid("JSON dictionary shape over a non-dictionary");
                };
                self.require_helpers(&["dict_order", "dict_keys", "dict_values", "json_quote"]);
                code.push_str(&format!(
                    "out.push(123); for (key, {next}) in {var}.keys().iter().zip({var}.values().iter()) {{ let {next}: &{} = {next}; ",
                    Self::json_view(value)
                ));
                let key = format!("self::{text}::json_quote(out, key); out.push(58); ");
                self.json_member(v, value, &next, depth + 1, &key, code)?;
                code.push_str("} out.push(125); ");
            }
        }
        Ok(())
    }

    /// An object member: skipped when its value is `undefined`, else a comma (unless first),
    /// the key (written by `key`) and the value.
    fn json_member(
        &self,
        shape: &JsonShape,
        ty: Scalar,
        var: &str,
        depth: usize,
        key: &str,
        code: &mut String,
    ) -> Result<()> {
        if matches!(shape, JsonShape::Dyn) {
            // An `undefined` member is skipped.
            code.push_str(&format!("if !{var}.is_undefined() {{ {COMMA} {key}"));
            self.json_write(shape, ty, var, depth, code)?;
            code.push_str("} ");
            return Ok(());
        }
        if let JsonShape::Opt { null: false, v } = shape
            && matches!(**v, JsonShape::Dyn)
        {
            // An unset optional dynamic property, or one holding `undefined`, is skipped.
            let next = format!("__tsr_json_{}", depth + 1);
            code.push_str(&format!(
                "if let ::core::option::Option::Some({next}) = {var} && !{next}.is_undefined() {{ {COMMA} {key}"
            ));
            self.json_write(v, Scalar::dynamic(), &next, depth + 1, code)?;
            code.push_str("} ");
            return Ok(());
        }
        if let JsonShape::Opt { null: false, v } = shape {
            let Some(inner) = ty.defined() else {
                return invalid("JSON optional shape over a non-optional");
            };
            let next = format!("__tsr_json_{}", depth + 1);
            code.push_str(&format!(
                "if let ::core::option::Option::Some({next}) = {var} {{ let {next}: &{} = {next}; {COMMA} {key}",
                Self::json_view(inner)
            ));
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
        let Some(JsonShape::Record {
            name: record,
            fields: order,
        }) = self.json_shapes.get(id)
        else {
            return invalid(format!("missing JSON record shape {id}"));
        };
        if ty.record_name().as_ref() != Some(record) {
            return invalid(format!("JSON record shape {record} over {ty}"));
        }
        self.json_functions.borrow_mut().insert(id, String::new());
        let fields = self.json_fields(ty)?;
        let mut body = String::new();
        for item in order {
            let Some((_, rust, field_ty)) = fields.iter().find(|(name, _, _)| *name == item.field)
            else {
                return invalid(format!("unknown record field {}", item.field));
            };
            let mut units = Vec::new();
            json_quote_units(&item.field, &mut units);
            units.push(58);
            let key = format!("out.extend_from_slice(&{units:?}); ");
            body.push_str(&format!(
                "{{ let __tsr_json_1: &{} = &__tsr_json_0.{rust}; ",
                Self::json_view(*field_ty)
            ));
            self.json_member(&item.v, *field_ty, "__tsr_json_1", 1, &key, &mut body)?;
            body.push_str("} ");
        }
        let function = format!(
            "\nfn {name}(out: &mut ::std::vec::Vec<u16>, __tsr_json_0: &{ty}) {{\n    out.push(123); {body}out.push(125);\n}}\n"
        );
        self.json_functions.borrow_mut().insert(id, function);
        Ok(name)
    }
}

/// A JSON string literal of `text` (QuoteJSONString), as UTF-16 code units.
fn json_quote_units(text: &str, out: &mut Vec<u16>) {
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
