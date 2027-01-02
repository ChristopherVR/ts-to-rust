//! Console output and `util.inspect` of objects: generated code builds the console runtime's
//! `Value` tree (native/src/host/console.rs) from a compiled value, following the shape the
//! front end derived from its checked type (`InspectShape`), and the runtime formats the tree
//! as Node.js's `util.inspect` does. Records and class hierarchies are built by one generated
//! function each (`__tsr_inspect_N`), so recursive types terminate; a class instance already
//! open on the path from the inspected value becomes a circular reference.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, InspectEntry, InspectShape};
use crate::types::{Scalar, Typed};

const VALUE: &str = "self::__tsr_host_console::Value";
const OBJECT: &str = "self::__tsr_host_console::Object";

/// A property key as a borrowed constant (`Cow<'static, [u16]>`).
pub(super) fn key_text(key: &str) -> String {
    let units: Vec<u16> = key.encode_utf16().collect();
    format!("::std::borrow::Cow::<'static, [u16]>::Borrowed(&{units:?})")
}

impl Emitter<'_> {
    /// The `Value` of a console argument `value` shown as `shape` says.
    pub(super) fn inspect_argument(
        &self,
        value: &Expr,
        shape: &InspectShape,
        scope: &Scopes,
    ) -> Result<String> {
        let borrowed = matches!(value, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
        let (binding, ty) = match self.place(value, scope)? {
            Some((place, ty))
                if borrowed
                    && (ty.record_name().is_some()
                        || ty.element().is_some()
                        || ty.map_key().is_some()
                        || ty.class_name().is_some())
                    // An unwrapped optional is a reference already.
                    || place.contains(".as_ref().expect(") && place.ends_with(')') =>
            {
                (
                    format!(
                        "let __tsr_inspect_0: &{} = {place};",
                        Self::inspect_view(ty)
                    ),
                    ty,
                )
            }
            Some((place, ty)) => (
                format!(
                    "let __tsr_inspect_0: &{} = &{place};",
                    Self::inspect_view(ty)
                ),
                ty,
            ),
            None => {
                let value = self.render_expression(value, scope, false)?;
                (
                    format!(
                        "let __tsr_inspect_value = {}; let __tsr_inspect_0: &{} = &__tsr_inspect_value;",
                        value.rust,
                        Self::inspect_view(value.ty)
                    ),
                    value.ty,
                )
            }
        };
        let built = self.inspect_build(shape, ty, "__tsr_inspect_0", 0)?;
        if self.inspect_measures(shape) {
            self.require_helpers(&["host_console_widths"]);
        }
        Ok(format!(
            "{{ {binding} let __tsr_path: &mut ::std::vec::Vec<usize> = &mut ::std::vec::Vec::new(); let _ = &__tsr_path; {built} }}"
        ))
    }

    /// The type a value of `ty` is borrowed as (a string as its code units).
    pub(super) fn inspect_view(ty: Scalar) -> String {
        if ty == Scalar::Text {
            return String::from("[u16]");
        }
        if ty == Scalar::Bytes {
            return String::from("[u8]");
        }
        // An array as a slice, so a callback's borrowed array is one too.
        if let Some(element) = ty.element() {
            return format!("[{element}]");
        }
        ty.to_string()
    }

    /// An expression building the `Value` of `var` (a `&inspect_view(ty)`), with the open
    /// objects in `__tsr_path`.
    pub(super) fn inspect_build(
        &self,
        shape: &InspectShape,
        ty: Scalar,
        var: &str,
        depth: usize,
    ) -> Result<String> {
        if depth > 32 {
            return invalid("an inspected value nests too deeply");
        }
        let next = format!("__tsr_inspect_{}", depth + 1);
        let console = "self::__tsr_host_console";
        Ok(match shape {
            InspectShape::Undefined => format!("{VALUE}::Undefined"),
            InspectShape::Null => format!("{VALUE}::Null"),
            InspectShape::Number => {
                if ty != Scalar::F64 {
                    return invalid("inspect number shape over a non-number");
                }
                format!("{VALUE}::Number(*{var})")
            }
            InspectShape::Bool => {
                if ty != Scalar::Bool {
                    return invalid("inspect boolean shape over a non-boolean");
                }
                format!("{VALUE}::Bool(*{var})")
            }
            InspectShape::Text => {
                if ty != Scalar::Text {
                    return invalid("inspect string shape over a non-string");
                }
                format!("{VALUE}::Text({var}.to_vec())")
            }
            InspectShape::Bigint => {
                if ty != Scalar::bigint() {
                    return invalid("inspect bigint shape over a non-bigint");
                }
                format!("{VALUE}::BigInt(self::__tsr_bigint::to_text({var}, 10.0))")
            }
            InspectShape::Symbol => {
                if ty != Scalar::symbol() {
                    return invalid("inspect symbol shape over a non-symbol");
                }
                format!("{VALUE}::Symbol((*{var}).text())")
            }
            InspectShape::Date => {
                if ty != Scalar::date() {
                    return invalid("inspect date shape over a non-date");
                }
                format!("{VALUE}::Date({var}.time(), {var}.to_json())")
            }
            InspectShape::Union { members: shapes } => {
                let Some(members) = ty.union_members() else {
                    return invalid("inspect union shape over a non-union");
                };
                if !shapes.is_empty() && shapes.len() != members.len() {
                    return invalid("an inspected union's shapes do not match its members");
                }
                let mut arms = Vec::new();
                for (index, member) in members.into_iter().enumerate() {
                    let Some(variant) = ty.union_variant(member) else {
                        return invalid("unsupported union member");
                    };
                    let primitive;
                    let inner = if let Some(shape) = shapes.get(index) {
                        shape
                    } else {
                        primitive = match member {
                            Scalar::F64 => InspectShape::Number,
                            Scalar::Bool => InspectShape::Bool,
                            Scalar::Text => InspectShape::Text,
                            _ if member == Scalar::bigint() => InspectShape::Bigint,
                            _ if member == Scalar::symbol() => InspectShape::Symbol,
                            _ => return invalid("an inspected union holds primitives"),
                        };
                        &primitive
                    };
                    let built = self.inspect_build(inner, member, &next, depth + 1)?;
                    arms.push(format!(
                        "{}::{variant}({next}) => {{ let {next}: &{} = {next}; {built} }}",
                        super::union_path(ty),
                        Self::inspect_view(member)
                    ));
                }
                format!("match {var} {{ {} }}", arms.join(", "))
            }
            InspectShape::Typed { name } => {
                let kind = match ty.typed() {
                    Some(Typed::View) | None if ty != Scalar::Bytes => {
                        return invalid("inspect typed array shape over another value");
                    }
                    Some(kind) => kind,
                    None => Typed::U8,
                };
                let items = match kind {
                    Typed::I64 | Typed::U64 => {
                        let from = if kind == Typed::I64 {
                            "from_i64"
                        } else {
                            "from_u64"
                        };
                        format!(
                            "{console}::bigints({var}.iter().map(|&value| self::__tsr_bigint::to_text(&self::__tsr_bigint::BigInt::{from}(value), 10.0)))"
                        )
                    }
                    Typed::F64 => format!("{console}::numbers({var}.iter().copied())"),
                    _ => format!(
                        "{console}::numbers({var}.iter().map(|&value| ::core::primitive::f64::from(value)))"
                    ),
                };
                format!("{console}::typed({name:?}, {items})")
            }
            InspectShape::Opt { null, v } => {
                let Some(inner) = ty.defined() else {
                    return invalid("inspect optional shape over a non-optional");
                };
                let built = self.inspect_build(v, inner, &next, depth + 1)?;
                let empty = if *null { "Null" } else { "Undefined" };
                format!(
                    "match {var} {{ ::core::option::Option::Some({next}) => {{ let {next}: &{} = {next}; {built} }} ::core::option::Option::None => {VALUE}::{empty} }}",
                    Self::inspect_view(inner)
                )
            }
            InspectShape::Step { v, r } => {
                let Some((yields, returns)) = ty.step_parts() else {
                    return invalid("inspect iterator result shape over another value");
                };
                let yielded = self.inspect_build(v, yields, &next, depth + 1)?;
                let returned = match r {
                    Some(shape) => {
                        let built = self.inspect_build(shape, returns, &next, depth + 1)?;
                        format!(
                            "{{ let {next}: &{} = {next}; {built} }}",
                            Self::inspect_view(returns)
                        )
                    }
                    None => format!("{{ let _ = {next}; {VALUE}::Undefined }}"),
                };
                let object = |value: &str, done: bool| {
                    format!(
                        "{VALUE}::Object({OBJECT} {{ id: 0, class: ::core::option::Option::None, fields: ::std::vec![({}, {value}), ({}, {VALUE}::Bool({done}))], accessors: &[] }})",
                        key_text("value"),
                        key_text("done")
                    )
                };
                format!(
                    "match {var} {{ self::__tsr_gen::Step::Yield({next}) => {{ let __tsr_value = {{ let {next}: &{} = {next}; {yielded} }}; {} }} self::__tsr_gen::Step::Done({next}) => {{ let __tsr_value = {returned}; {} }} }}",
                    Self::inspect_view(yields),
                    object("__tsr_value", false),
                    object("__tsr_value", true)
                )
            }
            InspectShape::Hole { v } => {
                let Some(inner) = ty.defined() else {
                    return invalid("inspect hole shape over a non-optional");
                };
                let built = self.inspect_build(v, inner, &next, depth + 1)?;
                format!(
                    "match {var} {{ ::core::option::Option::Some({next}) => {{ let {next}: &{} = {next}; {built} }} ::core::option::Option::None => {VALUE}::Hole }}",
                    Self::inspect_view(inner)
                )
            }
            InspectShape::Array { v } => {
                let Some(element) = ty.element() else {
                    return invalid("inspect array shape over a non-array");
                };
                let built = self.inspect_build(v, element, &next, depth + 1)?;
                format!(
                    "{{ let mut __tsr_items = ::std::vec::Vec::new(); for {next} in {var}.iter() {{ let {next}: &{} = {next}; __tsr_items.push({built}); }} {VALUE}::Array(__tsr_items) }}",
                    Self::inspect_view(element)
                )
            }
            InspectShape::Tuple { items } => {
                let fields = self.inspect_fields(ty)?;
                let mut built = Vec::new();
                for item in items {
                    let Some((_, rust, field_ty)) =
                        fields.iter().find(|(name, _, _)| *name == item.field)
                    else {
                        return invalid(format!("unknown tuple field {}", item.field));
                    };
                    let value = self.inspect_build(&item.v, *field_ty, &next, depth + 1)?;
                    built.push(format!(
                        "{{ let {next}: &{} = &{var}.{rust}; {value} }}",
                        Self::inspect_view(*field_ty)
                    ));
                }
                format!("{VALUE}::Array(::std::vec![{}])", built.join(", "))
            }
            InspectShape::Dict { v } => {
                let Some(value) = ty.dict_value() else {
                    return invalid("inspect dictionary shape over a non-dictionary");
                };
                self.require_helpers(&["dict_keys", "dict_values"]);
                let built = self.inspect_build(v, value, &next, depth + 1)?;
                let class = if self.bare_dicts {
                    format!("{var}.is_bare().then_some(\"[Object: null prototype]\")")
                } else {
                    "::core::option::Option::None".to_owned()
                };
                format!(
                    "{{ let mut __tsr_fields = ::std::vec::Vec::new(); let __tsr_values = {var}.values(); for (__tsr_key, {next}) in {var}.keys().into_iter().zip(__tsr_values.iter()) {{ let {next}: &{} = {next}; __tsr_fields.push((::std::borrow::Cow::Owned(__tsr_key), {built})); }} {VALUE}::Object({OBJECT} {{ id: 0, class: {class}, fields: __tsr_fields, accessors: &[] }}) }}",
                    Self::inspect_view(value)
                )
            }
            InspectShape::Map { k, v } => {
                let (Some(key), Some(value)) = (ty.map_key(), ty.map_value()) else {
                    return invalid("inspect map shape over a non-map");
                };
                let built_key = self.inspect_build(k, key, "__tsr_key", depth + 1)?;
                let built = self.inspect_build(v, value, &next, depth + 1)?;
                format!(
                    "{{ let mut __tsr_entries = ::std::vec::Vec::new(); for (__tsr_key, {next}) in {var}.iter() {{ let __tsr_key: &{} = __tsr_key; let {next}: &{} = {next}; __tsr_entries.push(({built_key}, {built})); }} {VALUE}::Map(__tsr_entries) }}",
                    Self::inspect_view(key),
                    Self::inspect_view(value)
                )
            }
            InspectShape::Set { v } => {
                let Some(key) = ty.map_key().filter(|_| ty.is_set()) else {
                    return invalid("inspect set shape over a non-set");
                };
                let built = self.inspect_build(v, key, &next, depth + 1)?;
                format!(
                    "{{ let mut __tsr_items = ::std::vec::Vec::new(); for {next} in {var}.iter() {{ let {next}: &{} = {next}; __tsr_items.push({built}); }} {VALUE}::Set(__tsr_items) }}",
                    Self::inspect_view(key)
                )
            }
            InspectShape::Shared { v, gaps: true } => self.inspect_gaps(v, ty, var, depth)?,
            InspectShape::Shared { v, gaps: false } => {
                let Some(root) = ty.class_name() else {
                    return invalid("inspect shared shape over a value that is not a handle");
                };
                let (items, rust, _) = self.class_field(&root, "items")?;
                let built = self.inspect_build(v, items, &next, depth + 1)?;
                format!(
                    "{{ let __tsr_items_{depth} = {var}.with(|o| o.ref_{rust}().clone()); let {next}: &{} = &__tsr_items_{depth}; {built} }}",
                    Self::inspect_view(items)
                )
            }
            InspectShape::Variants { root, members } => {
                let classes = members.iter().map(|member| member.class.as_str());
                let mut code = self.variant_match(root, ty, var, classes)?;
                for (index, member) in members.iter().enumerate() {
                    let built = self.inspect_build(&member.v, ty, var, depth)?;
                    code.push_str(&format!("{index} => {built}, "));
                }
                code.push_str("_ => ::core::unreachable!(), }");
                code
            }
            InspectShape::Ref { id } => {
                let name = self.inspect_function(*id, ty)?;
                format!("self::{name}({var}, __tsr_path)")
            }
            InspectShape::Dyn { v } => {
                if ty != Scalar::dynamic() {
                    return invalid("inspect dynamic shape over a static value");
                }
                let error = Scalar::error();
                let InspectShape::Ref { id } = v.as_ref() else {
                    return invalid("inspect dynamic shape without its error shape");
                };
                let name = self.inspect_function(*id, error)?;
                self.require_helpers(&["console_dynamic"]);
                format!(
                    "{console}::dynamic_value({var}, __tsr_path, &mut |__tsr_error, __tsr_path| self::{name}(__tsr_error, __tsr_path))"
                )
            }
            InspectShape::Record { .. }
            | InspectShape::Class { .. }
            | InspectShape::Error { .. } => {
                return invalid("an inspected record or class must be named by the inspect table");
            }
        })
    }

    /// Whether a value of `shape` can put text that is not ASCII into an array's entries,
    /// whose columns `util.inspect` measures when it groups them (then the program carries
    /// the column widths and normalization; see `width` in native/src/host/console.rs).
    fn inspect_measures(&self, shape: &InspectShape) -> bool {
        let mut seen = std::collections::HashSet::new();
        let (mut list, mut text) = (false, false);
        self.inspect_scan(shape, &mut seen, &mut list, &mut text);
        list && text
    }

    /// Finds arrays (`list`) and text that may not be ASCII (`text`) in `shape`.
    fn inspect_scan(
        &self,
        shape: &InspectShape,
        seen: &mut std::collections::HashSet<usize>,
        list: &mut bool,
        text: &mut bool,
    ) {
        let entries = |items: &[InspectEntry], seen: &mut _, list: &mut _, text: &mut bool| {
            for item in items {
                *text |= !item.key.as_deref().unwrap_or(&item.field).is_ascii();
                self.inspect_scan(&item.v, seen, list, text);
            }
        };
        match shape {
            InspectShape::Undefined
            | InspectShape::Null
            | InspectShape::Number
            | InspectShape::Bool
            | InspectShape::Bigint
            | InspectShape::Date
            | InspectShape::Typed { .. } => {}
            InspectShape::Text | InspectShape::Symbol => *text = true,
            InspectShape::Union { members } => {
                if members.is_empty() {
                    *text = true;
                }
                for member in members {
                    self.inspect_scan(member, seen, list, text);
                }
            }
            InspectShape::Opt { v, .. }
            | InspectShape::Set { v }
            | InspectShape::Shared { v, .. } => {
                self.inspect_scan(v, seen, list, text);
            }
            InspectShape::Hole { v } | InspectShape::Array { v } => {
                *list = true;
                self.inspect_scan(v, seen, list, text);
            }
            InspectShape::Step { v, r } => {
                self.inspect_scan(v, seen, list, text);
                if let Some(r) = r {
                    self.inspect_scan(r, seen, list, text);
                }
            }
            InspectShape::Dict { v } => {
                *text = true;
                self.inspect_scan(v, seen, list, text);
            }
            InspectShape::Map { k, v } => {
                self.inspect_scan(k, seen, list, text);
                self.inspect_scan(v, seen, list, text);
            }
            InspectShape::Tuple { items } => {
                *list = true;
                entries(items, seen, list, text);
            }
            InspectShape::Record { fields, .. } => entries(fields, seen, list, text),
            InspectShape::Dyn { v } => {
                (*list, *text) = (true, true);
                self.inspect_scan(v, seen, list, text);
            }
            InspectShape::Error { classes, instances } => {
                // Messages and stacks may hold any text.
                *text = true;
                for class in classes {
                    entries(&class.fields, seen, list, text);
                }
                for instance in instances {
                    self.inspect_scan(&InspectShape::Ref { id: instance.id }, seen, list, text);
                }
            }
            InspectShape::Class { classes, .. } => {
                for class in classes {
                    *text |= !class.label.is_ascii()
                        || class.accessors.iter().any(|(name, _)| !name.is_ascii());
                    entries(&class.fields, seen, list, text);
                }
            }
            InspectShape::Variants { members, .. } => {
                for member in members {
                    self.inspect_scan(&member.v, seen, list, text);
                }
            }
            InspectShape::Ref { id } => {
                if seen.insert(*id)
                    && let Some(entry) = self.inspect_shapes.get(*id)
                {
                    self.inspect_scan(entry, seen, list, text);
                }
            }
        }
    }

    /// A record's or tuple's fields: IR name, Rust name and type.
    fn inspect_fields(&self, ty: Scalar) -> Result<Vec<(String, String, Scalar)>> {
        let Some(name) = ty.record_name() else {
            return invalid("inspect record shape over a non-record");
        };
        let Some(fields) = self.records.get(name.as_str()) else {
            return invalid(format!("unknown record {name}"));
        };
        Ok(fields
            .iter()
            .map(|(field, rust)| (field.name.clone(), rust.clone(), field.ty))
            .collect())
    }

    /// The function building the `Value` of a record or class instance of the inspect table's
    /// entry `id` (generated once).
    pub(super) fn inspect_function(&self, id: usize, ty: Scalar) -> Result<String> {
        // An Error entry has two functions: one for errors, one for the objects of the classes
        // extending `Error`.
        let name = if matches!(
            self.inspect_shapes.get(id),
            Some(InspectShape::Error { .. })
        ) && ty.class_name().is_some()
        {
            format!("__tsr_inspect_{id}_object")
        } else {
            format!("__tsr_inspect_{id}")
        };
        if self.inspect_functions.borrow().contains_key(&id) {
            return Ok(name);
        }
        self.inspect_functions
            .borrow_mut()
            .insert(id, String::new());
        let function = match self.inspect_shapes.get(id) {
            Some(InspectShape::Record {
                name: record,
                fields,
            }) => {
                // An object with identity is read under its lock, and may hold itself.
                let shared = ty.class_name().filter(|_| ty.record_name().is_none());
                if shared.as_ref().or(ty.record_name().as_ref()) != Some(record)
                    && !self.under_root(shared.as_deref(), record)
                {
                    return invalid(format!("inspect record shape {record} over {ty}"));
                }
                let body = self.inspect_record_body(ty, shared.as_deref(), fields)?;
                let body = if shared.is_some() {
                    format!(
                        "    let __tsr_id = __tsr_record.address();\n    if __tsr_path.contains(&__tsr_id) {{\n        return {VALUE}::Circular(__tsr_id);\n    }}\n    __tsr_path.push(__tsr_id);\n{body}"
                    )
                } else {
                    body
                };
                format!(
                    "\n#[allow(clippy::vec_init_then_push, unused_variables)]\nfn {name}(__tsr_record: &{ty}, __tsr_path: &mut ::std::vec::Vec<usize>) -> {VALUE} {{\n{body}}}\n"
                )
            }
            Some(InspectShape::Class { root, classes }) => {
                if ty.class_name().as_deref() != Some(root.as_str()) {
                    return invalid(format!("inspect class shape {root} over {ty}"));
                }
                let mut arms = Vec::new();
                for variant in self.variants(root) {
                    let Some(class) = classes.iter().find(|class| class.class == variant) else {
                        return invalid(format!("inspect shape without the class {variant}"));
                    };
                    if class.text {
                        arms.push(format!(
                            "{root}TsrObject::{variant} {{ .. }} => {VALUE}::Class({:?})",
                            class.label
                        ));
                        continue;
                    }
                    let Some(info) = self.classes.get(variant) else {
                        return invalid(format!("unknown class {variant}"));
                    };
                    let mut bindings = Vec::new();
                    let mut entries = Vec::new();
                    for (index, item) in class.fields.iter().enumerate() {
                        if let Some(text) = &item.text {
                            entries.push(format!(
                                "({}, {VALUE}::Class({text:?}))",
                                key_text(item.key.as_deref().unwrap_or(&item.field))
                            ));
                            continue;
                        }
                        let Some((declared, emitted)) = info
                            .chain
                            .iter()
                            .find(|(declared, _)| declared.name == item.field)
                        else {
                            return invalid(format!("unknown class field {}", item.field));
                        };
                        let local = format!("__tsr_f{index}");
                        bindings.push(format!("{emitted}: {local}"));
                        let built = self.inspect_build(&item.v, declared.ty, &local, 1)?;
                        entries.push(format!(
                            "({}, {{ let {local}: &{} = {local}; {built} }})",
                            key_text(item.key.as_deref().unwrap_or(&item.field)),
                            Self::inspect_view(declared.ty)
                        ));
                    }
                    let date = match &class.date {
                        Some(field) => {
                            let Some((_, emitted)) = info
                                .chain
                                .iter()
                                .find(|(declared, _)| declared.name == *field)
                            else {
                                return invalid(format!("unknown class field {field}"));
                            };
                            bindings.push(format!("{emitted}: __tsr_date"));
                            true
                        }
                        None => false,
                    };
                    let pattern = if bindings.is_empty() {
                        format!("{root}TsrObject::{variant} {{ .. }}")
                    } else {
                        format!(
                            "{root}TsrObject::{variant} {{ {}, .. }}",
                            bindings.join(", ")
                        )
                    };
                    let accessors: Vec<String> = class
                        .accessors
                        .iter()
                        .map(|(name, kind)| format!("({name:?}, {kind})"))
                        .collect();
                    let label = if class.literal {
                        String::from("::core::option::Option::None")
                    } else {
                        format!("::core::option::Option::Some({:?})", class.label)
                    };
                    let mut object = format!(
                        "{VALUE}::Object({OBJECT} {{ id: __tsr_id, class: {label}, fields: ::std::vec![{}], accessors: &[{}] }})",
                        entries.join(", "),
                        accessors.join(", ")
                    );
                    if date {
                        object = format!(
                            "{VALUE}::Dated(::std::boxed::Box::new((__tsr_date.time(), __tsr_date.to_json(), {object})))"
                        );
                    }
                    arms.push(format!("{pattern} => {object}"));
                }
                format!(
                    "\n#[allow(unused_variables)]\nfn {name}(__tsr_object: &{ty}, __tsr_path: &mut ::std::vec::Vec<usize>) -> {VALUE} {{\n    let __tsr_id = __tsr_object.address();\n    if __tsr_path.contains(&__tsr_id) {{\n        return {VALUE}::Circular(__tsr_id);\n    }}\n    __tsr_path.push(__tsr_id);\n    let __tsr_value = __tsr_object.with(|__tsr_o| match __tsr_o {{ {} }});\n    __tsr_path.pop();\n    __tsr_value\n}}\n",
                    arms.join(", ")
                )
            }
            Some(InspectShape::Error { classes, instances }) => {
                self.error_inspect_functions(id, classes, instances)?
            }
            _ => return invalid(format!("missing inspect shape {id}")),
        };
        self.inspect_functions.borrow_mut().insert(id, function);
        Ok(name)
    }

    /// The statements of a record's function: its own properties in the entry's order (a
    /// missing optional field is no property).
    fn inspect_record_body(
        &self,
        ty: Scalar,
        shared: Option<&str>,
        order: &[InspectEntry],
    ) -> Result<String> {
        let mut body = String::from("    let mut __tsr_fields = ::std::vec::Vec::new();\n");
        let fields = match shared {
            None => self.inspect_fields(ty)?,
            // Each field is copied out, so that no lock is held while the values are built.
            Some(root) => {
                let mut fields = Vec::new();
                for item in order {
                    let ir = item.ir.as_deref().unwrap_or(&item.field);
                    let names = [
                        Some((item.field.as_str(), ir)),
                        item.rank.as_deref().map(|rank| (rank, rank)),
                        item.presence.as_deref().map(|bit| (bit, bit)),
                        item.when
                            .as_ref()
                            .map(|(tag, _)| (tag.as_str(), tag.as_str())),
                    ];
                    for (name, member) in names.into_iter().flatten() {
                        if fields.iter().any(|(known, _, _)| known == name) {
                            continue;
                        }
                        let (ty, rust, _) = self.class_field(root, member)?;
                        let mut base = ty;
                        while let Some(inner) = base.defined() {
                            base = inner;
                        }
                        let copy = if matches!(base, Scalar::F64 | Scalar::Bool) {
                            format!("*o.ref_{rust}()")
                        } else {
                            format!("o.ref_{rust}().clone()")
                        };
                        body.push_str(&format!(
                            "    let __tsr_own_{rust} = __tsr_record.with(|o| {copy});\n"
                        ));
                        fields.push((name.to_owned(), rust, ty));
                    }
                }
                fields
            }
        };
        // Where a field of the value being shown is read from.
        let prefix = if shared.is_some() {
            "__tsr_own_"
        } else {
            "__tsr_record."
        };
        let ranked = order.iter().any(|item| item.rank.is_some());
        for item in order {
            let Some((_, rust, field_ty)) = fields.iter().find(|(name, _, _)| *name == item.field)
            else {
                return invalid(format!("unknown record field {}", item.field));
            };
            let key = key_text(item.key.as_deref().unwrap_or(&item.field));
            let rank = if let Some(bit) = &item.rank {
                let Some((_, rust, _)) = fields
                    .iter()
                    .find(|(name, _, ty)| name == bit && *ty == Scalar::F64)
                else {
                    return invalid(format!("unknown record rank {bit}"));
                };
                format!("{prefix}{rust}")
            } else {
                "-2.0_f64".to_owned()
            };
            let push = |value: String| {
                if ranked {
                    format!("__tsr_fields.push(({rank}, ({key}, {value})));")
                } else {
                    format!("__tsr_fields.push(({key}, {value}));")
                }
            };
            let view = Self::inspect_view(*field_ty);
            if let Some((tag_field, expected)) = &item.when {
                let Some((_, tag_rust, tag_ty)) =
                    fields.iter().find(|(name, _, _)| name == tag_field)
                else {
                    return invalid(format!("missing tag field {tag_field}"));
                };
                if *tag_ty != Scalar::Text {
                    return invalid(format!("invalid tag field {tag_field}"));
                }
                let units: Vec<u16> = expected.encode_utf16().collect();
                let test = format!("{prefix}{tag_rust}.as_slice() == {units:?}");
                match &item.v {
                    InspectShape::Opt { null: false, v } if item.optional && !item.present => {
                        let Some(inner) = field_ty.defined() else {
                            return invalid("an optional field shape over a defined field");
                        };
                        let built = self.inspect_build(v, inner, "__tsr_field", 1)?;
                        body.push_str(&format!(
                            "    if {test} && let ::core::option::Option::Some(__tsr_field) = &{prefix}{rust} {{ let __tsr_field: &{} = __tsr_field; {} }}\n",
                            Self::inspect_view(inner),
                            push(built)
                        ));
                    }
                    shape => {
                        let built = self.inspect_build(shape, *field_ty, "__tsr_field", 1)?;
                        body.push_str(&format!(
                            "    if {test} {{ let __tsr_field: &{view} = &{prefix}{rust}; {} }}\n",
                            push(built)
                        ));
                    }
                }
                continue;
            }
            if let Some(bit) = &item.presence {
                let Some((_, flag, flag_ty)) = fields.iter().find(|(name, _, _)| name == bit)
                else {
                    return invalid(format!("missing presence field {bit}"));
                };
                let test = match *flag_ty {
                    Scalar::F64 => format!("{prefix}{flag} >= 0.0"),
                    Scalar::Bool => format!("{prefix}{flag}"),
                    _ => return invalid(format!("invalid presence field {bit}")),
                };
                let built = self.inspect_build(&item.v, *field_ty, "__tsr_field", 1)?;
                body.push_str(&format!(
                    "    if {test} {{ let __tsr_field: &{view} = &{prefix}{rust}; {} }}\n",
                    push(built)
                ));
                continue;
            }
            match &item.v {
                InspectShape::Opt { null: false, v } if item.optional && !item.present => {
                    let Some(inner) = field_ty.defined() else {
                        return invalid("an optional field shape over a defined field");
                    };
                    let built = self.inspect_build(v, inner, "__tsr_field", 1)?;
                    body.push_str(&format!(
                        "    if let ::core::option::Option::Some(__tsr_field) = &{prefix}{rust} {{ let __tsr_field: &{} = __tsr_field; {} }}\n",
                        Self::inspect_view(inner),
                        push(built)
                    ));
                }
                shape => {
                    let built = self.inspect_build(shape, *field_ty, "__tsr_field", 1)?;
                    body.push_str(&format!(
                        "    {{ let __tsr_field: &{view} = &{prefix}{rust}; {} }}\n",
                        push(built)
                    ));
                }
            }
        }
        if ranked {
            body.push_str("    __tsr_fields.sort_by(|a, b| a.0.total_cmp(&b.0));\n    let __tsr_fields = __tsr_fields.into_iter().map(|(_, entry)| entry).collect();\n");
        }
        let value = format!(
            "{VALUE}::Object({OBJECT} {{ id: {}, class: ::core::option::Option::None, fields: __tsr_fields, accessors: &[] }})",
            if shared.is_some() { "__tsr_id" } else { "0" }
        );
        body.push_str(&if shared.is_some() {
            format!("    __tsr_path.pop();\n    {value}\n")
        } else {
            format!("    {value}\n")
        });
        Ok(body)
    }
}
