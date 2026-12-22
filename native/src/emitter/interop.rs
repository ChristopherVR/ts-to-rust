//! Interop mode: packages kept as JavaScript, run by an embedded QuickJS engine.
//!
//! The IR's `interop` section lists the bundled JavaScript files, the package entries the
//! program imports, the declared boundary types and one wrapper per operation (a function
//! call, `new`, a property read or write, a method call). Each wrapper is a typed Rust function
//! that converts its arguments, sends the operation to the JavaScript thread of the runtime
//! (`interop_runtime.rs`) and converts the result back, checked against the declared type. A
//! call site (`Expr::Js`) calls its wrapper like any fallible function.

use super::{Emitter, Result, Scopes, identifier, invalid};
use crate::ir::{Expr, Scalar};
use serde::Deserialize;
use std::fmt::Write as _;

/// The Cargo dependency a module using interop needs.
pub(crate) const DEPENDENCY: &str = r#"rquickjs = { version = "=0.15.0", features = ["loader"] }"#;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Interop {
    pub files: Vec<JsFile>,
    pub entries: Vec<JsEntry>,
    pub types: Vec<JsType>,
    pub functions: Vec<JsFunction>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsFile {
    pub id: String,
    pub source: String,
    pub format: JsFormat,
    pub links: Vec<JsLink>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum JsFormat {
    CommonJs,
    Module,
    Json,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsLink {
    pub specifier: String,
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub builtin: Option<String>,
    #[serde(default)]
    pub names: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsEntry {
    pub specifier: String,
    pub file: String,
}

/// A declared boundary type; `of`, `params` and `result` index the type table.
#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum JsType {
    Number,
    String,
    Boolean,
    Void,
    Optional {
        of: usize,
        null: bool,
    },
    Nullish {
        of: usize,
    },
    Array {
        of: usize,
    },
    Record {
        name: String,
        fields: Vec<JsField>,
    },
    Handle {
        name: String,
        #[serde(default)]
        class: Option<JsClass>,
    },
    Function {
        params: Vec<usize>,
        result: usize,
    },
    /// An owned function (`func<..>`): JavaScript may keep it and call it later.
    Func {
        params: Vec<usize>,
        result: usize,
    },
    /// A promise; `thenable`: declared `PromiseLike`, so any thenable JavaScript returns is
    /// resolved as `await` resolves it.
    Promise {
        of: usize,
        #[serde(default)]
        thenable: bool,
    },
    /// A `Date`, copied as its time value.
    Date,
    /// A `Map`, copied entry by entry in insertion order.
    Map {
        key: usize,
        value: usize,
    },
    /// A `Set`, copied in insertion order.
    Set {
        of: usize,
    },
    Symbol,
    /// A `RegExp` made from a regular expression literal of the program (`/source/flags`, held
    /// as its text).
    RegExp,
    /// A typed array: `u8`, `i8`, `u16`, `i16`, `u32` or `i32`.
    Typed {
        kind: String,
    },
    BigInt,
    /// `any` or `unknown`: a handle to any value.
    Any,
    /// A program's dynamically typed value (`unknown` data): copied as the plain JavaScript
    /// value it holds (primitives, arrays and plain objects).
    Dyn,
    Dict {
        of: usize,
    },
    /// A tuple, compiled as the record `name` (fields `_0`, `_1`, ...).
    Tuple {
        name: String,
        elements: Vec<usize>,
    },
    /// A union of primitives and one array type, members in the compiler's order.
    Union {
        members: Vec<usize>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsField {
    pub name: String,
    pub optional: bool,
    #[serde(default)]
    pub presence: Option<String>,
    pub of: usize,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsClass {
    pub entry: usize,
    pub path: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum JsKind {
    Value,
    Call,
    New,
    Get,
    Set,
    Method,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsFunction {
    pub name: String,
    pub entry: usize,
    pub kind: JsKind,
    pub path: Vec<String>,
    #[serde(default)]
    pub member: String,
    pub receiver: bool,
    pub params: Vec<usize>,
    pub result: usize,
    pub label: String,
    /// The positions of spread arguments (arrays for a rest parameter).
    #[serde(default)]
    pub spreads: Vec<usize>,
}

const VALUE: &str = "self::__tsr_js::Value";
const THROWN: &str = "self::__tsr_js::Thrown";

impl Emitter<'_> {
    fn interop(&self) -> Result<&crate::emitter::interop::Interop> {
        self.interop
            .ok_or_else(|| crate::CompileError::InvalidIr("interop is not configured".into()))
    }

    fn js_type(&self, index: usize) -> Result<&JsType> {
        self.interop()?
            .types
            .get(index)
            .ok_or_else(|| crate::CompileError::InvalidIr(format!("unknown interop type {index}")))
    }

    /// The compiler type of a boundary type.
    pub(super) fn js_scalar(&self, index: usize) -> Result<Scalar> {
        self.js_scalar_at(index, 0)
    }

    fn js_scalar_at(&self, index: usize, depth: usize) -> Result<Scalar> {
        if depth > 64 {
            return invalid("interop types nest too deeply");
        }
        let scalar = match self.js_type(index)? {
            JsType::Number => Some(Scalar::F64),
            JsType::String => Some(Scalar::Text),
            JsType::Boolean => Some(Scalar::Bool),
            JsType::Void => Some(Scalar::Void),
            JsType::Optional { of, .. } => {
                let inner = self.js_scalar_at(*of, depth + 1)?;
                if inner.defined().is_some() {
                    return invalid("an interop optional of an optional must be nullish");
                }
                Scalar::optional(inner)
            }
            JsType::Nullish { of } => {
                let inner = self.js_scalar_at(*of, depth + 1)?;
                if inner.defined().is_some() {
                    return invalid("an interop nullish of an optional");
                }
                Scalar::optional(inner).and_then(Scalar::optional)
            }
            JsType::Array { of } => Scalar::array(self.js_scalar_at(*of, depth + 1)?),
            JsType::Record { name, fields } => {
                let Some(record) = self.records.get(name.as_str()) else {
                    return invalid(format!("unknown interop record {name}"));
                };
                let flags: std::collections::HashSet<_> =
                    fields.iter().filter_map(|f| f.presence.as_ref()).collect();
                if record.len() != fields.len() + flags.len()
                    || record
                        .iter()
                        .skip(fields.len())
                        .any(|(f, _)| f.ty != Scalar::Bool || !flags.contains(&f.name))
                    || record.iter().zip(fields).any(|((field, _), declared)| {
                        field.name != declared.name
                            || self
                                .js_scalar_at(declared.of, depth + 1)
                                .map_or(true, |ty| ty != field.ty)
                    })
                {
                    return invalid(format!("interop record {name} does not match its fields"));
                }
                Some(Scalar::record(name))
            }
            JsType::Handle { .. } => Some(Scalar::js_object()),
            JsType::Function { params, result } => {
                let params = params
                    .iter()
                    .map(|param| self.js_scalar_at(*param, depth + 1))
                    .collect::<Result<Vec<_>>>()?;
                Scalar::function(params, self.js_scalar_at(*result, depth + 1)?)
            }
            JsType::Func { params, result } => {
                let params = params
                    .iter()
                    .map(|param| self.js_scalar_at(*param, depth + 1))
                    .collect::<Result<Vec<_>>>()?;
                Scalar::func(params, self.js_scalar_at(*result, depth + 1)?)
            }
            JsType::Promise { of, .. } => Scalar::promise(self.js_scalar_at(*of, depth + 1)?),
            JsType::Date => Some(Scalar::date()),
            JsType::Map { key, value } => Scalar::map(
                self.js_scalar_at(*key, depth + 1)?,
                self.js_scalar_at(*value, depth + 1)?,
            ),
            JsType::Set { of } => Scalar::set(self.js_scalar_at(*of, depth + 1)?),
            JsType::Symbol => Some(Scalar::symbol()),
            JsType::RegExp => Some(Scalar::Text),
            JsType::Typed { kind } => Scalar::parse(&format!("typed<{kind}>"))
                .filter(|_| ["u8", "i8", "u16", "i16", "u32", "i32"].contains(&kind.as_str())),
            JsType::BigInt => Some(Scalar::bigint()),
            JsType::Any => Some(Scalar::js_object()),
            JsType::Dyn => Some(Scalar::dynamic()),
            JsType::Dict { of } => Scalar::dict(self.js_scalar_at(*of, depth + 1)?),
            JsType::Tuple { name, elements } => {
                let Some(record) = self.records.get(name.as_str()) else {
                    return invalid(format!("unknown interop tuple {name}"));
                };
                if record.len() != elements.len()
                    || record.iter().zip(elements).enumerate().any(
                        |(index, ((field, _), element))| {
                            field.name != format!("_{index}")
                                || self
                                    .js_scalar_at(*element, depth + 1)
                                    .map_or(true, |ty| ty != field.ty)
                        },
                    )
                {
                    return invalid(format!("interop tuple {name} does not match its fields"));
                }
                Some(Scalar::record(name))
            }
            JsType::Union { members } => {
                let members = members
                    .iter()
                    .map(|member| self.js_scalar_at(*member, depth + 1))
                    .collect::<Result<Vec<_>>>()?;
                Scalar::union(&members)
                    .filter(|union| union.union_members().as_deref() == Some(members.as_slice()))
            }
        };
        scalar.ok_or_else(|| {
            crate::CompileError::InvalidIr(format!("interop type {index} has no compiler type"))
        })
    }

    fn js_function(&self, name: &str) -> Result<&JsFunction> {
        self.interop()?
            .functions
            .iter()
            .find(|function| function.name == name)
            .ok_or_else(|| {
                crate::CompileError::InvalidIr(format!("unknown interop function {name}"))
            })
    }

    /// `Expr::Js`: a call of the operation's wrapper. Callbacks are adapted to the runtime's
    /// untyped callback type; a failure propagates like a failing call's.
    pub(super) fn js_call(
        &self,
        name: &str,
        receiver: Option<&Expr>,
        args: &[Expr],
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        let function = self.js_function(name)?;
        if function.params.len() != args.len() || function.receiver != receiver.is_some() {
            return invalid(format!(
                "interop call {name} does not match its declaration"
            ));
        }
        let mut rendered = Vec::new();
        if let Some(receiver) = receiver {
            rendered.push(
                self.expression(receiver, scope)?
                    .expect(Scalar::js_object(), "interop receiver")?,
            );
        }
        for (arg, param) in args.iter().zip(&function.params) {
            let ty = self.js_scalar(*param)?;
            if ty.signature().is_some() {
                let mut bare = arg;
                while let Expr::Group { value } = bare {
                    bare = value;
                }
                let fallible = match bare {
                    Expr::Closure { .. } => self
                        .fallible_closures
                        .contains(&(std::ptr::from_ref(bare) as usize)),
                    Expr::FnRef { name } => self.fallible.contains(name.as_str()),
                    _ => self.callee(bare, scope)?.2,
                };
                let function = self.function_argument(bare, ty, fallible, scope)?;
                let adapter = if fallible { "cbe" } else { "cb" };
                rendered.push(format!(
                    "&mut |__tsr_values: ::std::vec::Vec<{VALUE}>| __tsr_js_{adapter}_{param}(__tsr_values, {function})"
                ));
            } else if ty.typed().is_some() {
                rendered.push(self.array_view(arg, scope)?);
            } else {
                rendered.push(self.value_argument(arg, ty, scope)?);
            }
        }
        let call = format!("__tsr_js_{name}({})", rendered.join(", "));
        let ty = self.js_scalar(function.result)?;
        Ok((
            ty,
            if propagate {
                self.must_propagate(&call)?
            } else {
                call
            },
        ))
    }

    /// The runtime, the bundle, the boundary types and the wrappers.
    pub(super) fn interop_items(&self) -> Result<String> {
        let interop = self.interop()?;
        let mut out = String::new();
        out.push('\n');
        out.push_str(
            &include_str!("interop_runtime.rs").replace(
                "\"__TSR_NODE_SHIMS__\"",
                &raw_string(
                    &include_str!("interop_node.js")
                        .replace(
                            "/*__TSR_NODE_PRIMORDIALS__*/",
                            include_str!("node/primordials.js"),
                        )
                        .replace("/*__TSR_NODE_INSPECT__*/", include_str!("node/inspect.js"))
                        .replace("/*__TSR_NODE_STREAMS__*/", include_str!("node/streams.js")),
                ),
            ),
        );
        out.push_str(&self.bundle(interop)?);
        for index in 0..interop.types.len() {
            self.js_scalar(index)?;
            out.push_str(&self.type_items(index)?);
        }
        for function in &interop.functions {
            out.push_str(&self.wrapper(function)?);
        }
        Ok(out)
    }

    fn bundle(&self, interop: &Interop) -> Result<String> {
        let mut out = String::from("\nstatic __TSR_JS_FILES: &[self::__tsr_js::File] = &[\n");
        for file in &interop.files {
            let format = match file.format {
                JsFormat::CommonJs => "CommonJs",
                JsFormat::Module => "Module",
                JsFormat::Json => "Json",
            };
            let mut links = Vec::new();
            for link in &file.links {
                let target = match (&link.file, &link.builtin) {
                    (Some(id), None) => {
                        if !interop.files.iter().any(|file| &file.id == id) {
                            return invalid(format!("interop link to an unbundled file {id}"));
                        }
                        format!("self::__tsr_js::Link::File({id:?})")
                    }
                    (None, Some(name)) => format!(
                        "self::__tsr_js::Link::Builtin({name:?}, &[{}])",
                        link.names
                            .iter()
                            .map(|name| format!("{name:?}"))
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                    _ => return invalid("an interop link needs one target"),
                };
                links.push(format!("({:?}, {target})", link.specifier));
            }
            writeln!(
                out,
                "    self::__tsr_js::File {{ id: {:?}, source: {}, format: self::__tsr_js::Format::{format}, links: &[{}] }},",
                file.id,
                raw_string(&file.source),
                links.join(", ")
            )
            .expect("writing to a String");
        }
        out.push_str("];\n\nstatic __TSR_JS_BUNDLE: self::__tsr_js::Bundle = self::__tsr_js::Bundle {\n    files: __TSR_JS_FILES,\n    entries: &[\n");
        for entry in &interop.entries {
            if !interop.files.iter().any(|file| file.id == entry.file) {
                return invalid("interop entry is not bundled");
            }
            writeln!(
                out,
                "        self::__tsr_js::Entry {{ specifier: {:?}, file: {:?} }},",
                entry.specifier, entry.file
            )
            .expect("writing to a String");
        }
        out.push_str("    ],\n};\n");
        Ok(out)
    }

    /// The runtime descriptor of type `index`, its conversions to and from runtime values, and
    /// for a function type the adapters that call a Rust function value from JavaScript.
    fn type_items(&self, index: usize) -> Result<String> {
        let ty = self.js_scalar(index)?;
        let mut out = String::new();
        let descriptor = match self.js_type(index)? {
            JsType::Number => "Number".to_owned(),
            JsType::String => "String".to_owned(),
            JsType::Boolean => "Boolean".to_owned(),
            JsType::Void => "Void".to_owned(),
            JsType::Optional { of, null } => format!("Optional(&__TSR_JS_TY_{of}, {null})"),
            JsType::Nullish { of } => format!("Nullish(&__TSR_JS_TY_{of})"),
            JsType::Array { of } => format!("Array(&__TSR_JS_TY_{of})"),
            JsType::Record { fields, .. } => format!(
                "Record(&[{}])",
                fields
                    .iter()
                    .map(|field| format!(
                        "({:?}, {}, &__TSR_JS_TY_{})",
                        field.name, field.optional, field.of
                    ))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            JsType::Handle { name, class } => match class {
                Some(class) => format!(
                    "Handle(::core::option::Option::Some(({}, &[{}])), {name:?})",
                    class.entry,
                    class
                        .path
                        .iter()
                        .map(|key| format!("{key:?}"))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                None => format!("Handle(::core::option::Option::None, {name:?})"),
            },
            JsType::Function { params, result } | JsType::Func { params, result } => {
                format!("Function(&[{}], &__TSR_JS_TY_{result})", type_refs(params))
            }
            JsType::Promise { of, thenable } => {
                format!("Promise(&__TSR_JS_TY_{of}, {thenable})")
            }
            JsType::Date => "Date".to_owned(),
            JsType::Map { key, value } => format!("Map(&__TSR_JS_TY_{key}, &__TSR_JS_TY_{value})"),
            JsType::Set { of } => format!("Set(&__TSR_JS_TY_{of})"),
            JsType::Symbol => "Symbol".to_owned(),
            JsType::RegExp => "RegExp".to_owned(),
            JsType::Typed { .. } => format!(
                "Typed(self::__tsr_js::Typed::{})",
                typed_variant(ty.typed().expect("typed array"))
            ),
            JsType::BigInt => "BigInt".to_owned(),
            JsType::Any => "Any".to_owned(),
            JsType::Dyn => "Dynamic".to_owned(),
            JsType::Dict { of } => format!("Dict(&__TSR_JS_TY_{of})"),
            JsType::Tuple { elements, .. } => format!("Tuple(&[{}])", type_refs(elements)),
            JsType::Union { members } => format!("Union(&[{}])", type_refs(members)),
        };
        writeln!(
            out,
            "\nstatic __TSR_JS_TY_{index}: self::__tsr_js::Ty = self::__tsr_js::Ty::{descriptor};"
        )
        .expect("writing to a String");
        if let JsType::Function { params, result } = self.js_type(index)? {
            let (param_types, _) = ty.signature().expect("function type");
            let result_ty = self.js_scalar(*result)?;
            let mut convert = String::new();
            let mut pass = Vec::new();
            for (position, (param, param_ty)) in params.iter().zip(&param_types).enumerate() {
                writeln!(
                    convert,
                    "    let a{position} = __tsr_js_from_{param}(values.next().unwrap_or({VALUE}::Undefined))?;"
                )
                .expect("writing to a String");
                pass.push(
                    if param_ty.element().is_some() || param_ty.record_name().is_some() {
                        format!("&a{position}")
                    } else {
                        format!("a{position}")
                    },
                );
            }
            let back = if result_ty == Scalar::Void {
                format!("{VALUE}::Undefined")
            } else {
                format!("__tsr_js_to_{result}(&result)")
            };
            for (adapter, error) in [("cb", None), ("cbe", Some(self.error_type()))] {
                let callable = ty
                    .callable(error.as_deref())
                    .expect("a function type is callable");
                let call = format!("function({})", pass.join(", "));
                let call = if error.is_some() {
                    format!("{call}?")
                } else {
                    call
                };
                let bind = if result_ty == Scalar::Void {
                    format!("{call};")
                } else {
                    format!("let result = {call};")
                };
                writeln!(
                    out,
                    "\n#[allow(unused_mut, unused_variables)]\nfn __tsr_js_{adapter}_{index}(values: ::std::vec::Vec<{VALUE}>, function: &mut dyn FnMut{callable}) -> ::core::result::Result<{VALUE}, {THROWN}> {{\n    let mut values = values.into_iter();\n{convert}    {bind}\n    ::core::result::Result::Ok({back})\n}}"
                )
                .expect("writing to a String");
            }
            return Ok(out);
        }
        if let JsType::Func { params, result } = self.js_type(index)? {
            let (param_types, _) = ty.func_signature().expect("owned function type");
            let result_ty = self.js_scalar(*result)?;
            let mut convert = String::new();
            let mut pass = Vec::new();
            for (position, (param, param_ty)) in params.iter().zip(&param_types).enumerate() {
                writeln!(
                    convert,
                    "    let a{position} = __tsr_js_from_{param}(values.next().unwrap_or({VALUE}::Undefined))?;"
                )
                .expect("writing to a String");
                pass.push(if param_ty.parameter().starts_with('&') {
                    format!("&a{position}")
                } else {
                    format!("a{position}")
                });
            }
            let call = format!("(function.0)({})?", pass.join(", "));
            let (bind, back) = if result_ty == Scalar::Void {
                (format!("{call};"), format!("{VALUE}::Undefined"))
            } else {
                (
                    format!("let result = {call};"),
                    format!("__tsr_js_to_{result}(&result)"),
                )
            };
            writeln!(
                out,
                "\n#[allow(unused_mut, unused_variables)]\nfn __tsr_js_fc_{index}(values: ::std::vec::Vec<{VALUE}>, function: &{ty}) -> ::core::result::Result<{VALUE}, {THROWN}> {{\n    let mut values = values.into_iter();\n{convert}    {bind}\n    ::core::result::Result::Ok({back})\n}}\n\n#[allow(dead_code)]\nfn __tsr_js_to_{index}(value: &{ty}) -> {VALUE} {{\n    let function = value.clone();\n    {VALUE}::Function(self::__tsr_js::register(::std::sync::Arc::new(move |values| __tsr_js_fc_{index}(values, &function))), &__TSR_JS_TY_{index})\n}}"
            )
            .expect("writing to a String");
            return Ok(out);
        }
        if matches!(self.js_type(index)?, JsType::Void) {
            return Ok(out);
        }
        // Rust -> JavaScript.
        let (input, to) = match self.js_type(index)? {
            JsType::Number => ("f64".to_owned(), format!("{VALUE}::Number(*value)")),
            JsType::Boolean => ("bool".to_owned(), format!("{VALUE}::Bool(*value)")),
            JsType::String => (
                "[::core::primitive::u16]".to_owned(),
                format!("{VALUE}::String(value.to_vec())"),
            ),
            JsType::Optional { of, null } => (
                ty.to_string(),
                format!(
                    "match value {{ ::core::option::Option::Some(value) => __tsr_js_to_{of}(value), ::core::option::Option::None => {VALUE}::{} }}",
                    if *null { "Null" } else { "Undefined" }
                ),
            ),
            JsType::Nullish { of } => (
                ty.to_string(),
                format!(
                    "match value {{ ::core::option::Option::Some(::core::option::Option::Some(value)) => __tsr_js_to_{of}(value), ::core::option::Option::Some(::core::option::Option::None) => {VALUE}::Null, ::core::option::Option::None => {VALUE}::Undefined }}"
                ),
            ),
            JsType::Array { of } => (
                format!("[{}]", ty.element().expect("array type")),
                format!(
                    "{VALUE}::Array(value.iter().map(|item| __tsr_js_to_{of}(item)).collect())"
                ),
            ),
            JsType::Record { name, fields } => {
                let record = &self.records[name.as_str()];
                let parts = fields
                    .iter()
                    .zip(record)
                    .map(|(field, (_, emitted))| {
                        if let Some(bit) = &field.presence {
                            let flag = &record.iter().find(|(f, _)| f.name == *bit).expect("validated presence").1;
                            format!(
                                "({:?}, if value.{flag} {{ __tsr_js_to_{}(&value.{emitted}) }} else {{ {VALUE}::Absent }})",
                                field.name, field.of
                            )
                        } else if field.optional {
                            format!(
                                "({:?}, match &value.{emitted} {{ ::core::option::Option::None => {VALUE}::Absent, _ => __tsr_js_to_{}(&value.{emitted}) }})",
                                field.name, field.of
                            )
                        } else {
                            format!(
                                "({:?}, __tsr_js_to_{}(&value.{emitted}))",
                                field.name, field.of
                            )
                        }
                    })
                    .collect::<Vec<_>>();
                (
                    ty.to_string(),
                    format!("{VALUE}::Record(::std::vec![{}])", parts.join(", ")),
                )
            }
            JsType::Handle { .. } | JsType::Any => {
                (ty.to_string(), format!("{VALUE}::Object(value.clone())"))
            }
            JsType::Date => (ty.to_string(), format!("{VALUE}::Date(value.time())")),
            JsType::Map { key, value } => (
                ty.to_string(),
                format!(
                    "{VALUE}::Map(value.iter().map(|(key, item)| (__tsr_js_to_{key}(key), __tsr_js_to_{value}(item))).collect())"
                ),
            ),
            JsType::Set { of } => (
                ty.to_string(),
                format!("{VALUE}::Set(value.iter().map(|item| __tsr_js_to_{of}(item)).collect())"),
            ),
            JsType::Symbol => (ty.to_string(), format!("{VALUE}::Symbol(value.id())")),
            JsType::RegExp => (
                "[u16]".to_owned(),
                format!("{VALUE}::RegExp(value.to_vec())"),
            ),
            JsType::Promise { of, .. } => {
                let back = if self.js_scalar(*of)? == Scalar::Void {
                    format!("{VALUE}::Undefined")
                } else {
                    format!("__tsr_js_to_{of}(&value)")
                };
                (
                    ty.to_string(),
                    format!(
                        "let id = self::__tsr_js::promise_id();\n    value.observe(move |outcome| self::__tsr_js::resolve(id, outcome.map(|value| {{ let _ = &value; {back} }})));\n    {VALUE}::Promise(id)"
                    ),
                )
            }
            JsType::Typed { .. } => {
                let kind = ty.typed().expect("typed array");
                let to = if kind == crate::types::Typed::U8 {
                    format!("{VALUE}::Bytes(value.to_vec())")
                } else {
                    format!(
                        "{VALUE}::Numbers(self::__tsr_js::Typed::{}, value.iter().map(|&item| f64::from(item)).collect())",
                        typed_variant(kind)
                    )
                };
                (format!("[{}]", kind.rust()), to)
            }
            JsType::BigInt => (
                ty.to_string(),
                format!("{VALUE}::BigInt(self::__tsr_bigint::to_text(value, 10.0))"),
            ),
            JsType::Dyn => (ty.to_string(), dyn_to_js()),
            JsType::Dict { of } => {
                self.require_helpers(&["dict_order", "dict_keys", "dict_values"]);
                (
                    ty.to_string(),
                    format!(
                        "{VALUE}::Dict(value.keys().into_iter().zip(value.values()).map(|(key, item)| (key, __tsr_js_to_{of}(&item))).collect())"
                    ),
                )
            }
            JsType::Tuple { name, elements } => {
                let record = &self.records[name.as_str()];
                let items = elements
                    .iter()
                    .zip(record)
                    .map(|(element, (_, emitted))| {
                        format!("__tsr_js_to_{element}(&value.{emitted})")
                    })
                    .collect::<Vec<_>>();
                (
                    ty.to_string(),
                    format!("{VALUE}::Array(::std::vec![{}])", items.join(", ")),
                )
            }
            JsType::Union { members } => {
                let path = union_path(ty);
                let arms = members
                    .iter()
                    .map(|member| {
                        let variant =
                            ty.union_variant(self.js_scalar(*member)?).ok_or_else(|| {
                                crate::CompileError::InvalidIr("interop union member".into())
                            })?;
                        Ok(format!(
                            "{path}::{variant}(value) => __tsr_js_to_{member}(value)"
                        ))
                    })
                    .collect::<Result<Vec<_>>>()?;
                (
                    ty.to_string(),
                    format!("match value {{ {} }}", arms.join(", ")),
                )
            }
            JsType::Void | JsType::Function { .. } | JsType::Func { .. } => {
                unreachable!("handled above")
            }
        };
        writeln!(
            out,
            "\n#[allow(dead_code, clippy::redundant_closure)]\nfn __tsr_js_to_{index}(value: &{input}) -> {VALUE} {{\n    {to}\n}}"
        )
        .expect("writing to a String");
        // JavaScript -> Rust (the value was checked against the type on the JavaScript thread).
        let from = match self.js_type(index)? {
            JsType::Number => format!(
                "match value {{ {VALUE}::Number(value) => ::core::result::Result::Ok(value), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Boolean => format!(
                "match value {{ {VALUE}::Bool(value) => ::core::result::Result::Ok(value), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::String => format!(
                "match value {{ {VALUE}::String(value) => ::core::result::Result::Ok(value), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Optional { of, .. } => format!(
                "match value {{ {VALUE}::Undefined | {VALUE}::Null | {VALUE}::Absent => ::core::result::Result::Ok(::core::option::Option::None), value => __tsr_js_from_{of}(value).map(::core::option::Option::Some) }}"
            ),
            JsType::Nullish { of } => format!(
                "match value {{ {VALUE}::Undefined | {VALUE}::Absent => ::core::result::Result::Ok(::core::option::Option::None), {VALUE}::Null => ::core::result::Result::Ok(::core::option::Option::Some(::core::option::Option::None)), value => __tsr_js_from_{of}(value).map(|value| ::core::option::Option::Some(::core::option::Option::Some(value))) }}"
            ),
            JsType::Array { of } => format!(
                "match value {{ {VALUE}::Array(items) => items.into_iter().map(__tsr_js_from_{of}).collect(), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Record { name, fields } => {
                let record = &self.records[name.as_str()];
                let mut parts = Vec::new();
                let mut reads = String::new();
                for (i, (field, (_, emitted))) in fields.iter().zip(record).enumerate() {
                    reads.push_str(&format!(
                        "let v{i} = items.next().map_or({VALUE}::Absent, |(_, value)| value); "
                    ));
                    if let Some(bit) = &field.presence {
                        let flag = &record
                            .iter()
                            .find(|(f, _)| f.name == *bit)
                            .expect("validated presence")
                            .1;
                        parts.push(format!("{flag}: !matches!(v{i}, {VALUE}::Absent)"));
                    }
                    parts.push(format!("{emitted}: __tsr_js_from_{}(v{i})?", field.of));
                }
                format!(
                    "match value {{ {VALUE}::Record(items) => {{ let mut items = items.into_iter(); {reads}::core::result::Result::Ok({name} {{ {} }}) }} _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}",
                    parts.join(", ")
                )
            }
            JsType::Dyn => dyn_from_js(),
            JsType::Handle { .. } | JsType::Any => format!(
                "match value {{ {VALUE}::Object(value) => ::core::result::Result::Ok(value), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Date => format!(
                "match value {{ {VALUE}::Date(time) => ::core::result::Result::Ok(self::__tsr_date::Date::new(time)), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Map { key, value } => format!(
                "match value {{ {VALUE}::Map(entries) => ::core::result::Result::Ok(self::__tsr_map::Map::from_entries(entries.into_iter().map(|(key, item)| ::core::result::Result::Ok((__tsr_js_from_{key}(key)?, __tsr_js_from_{value}(item)?))).collect::<::core::result::Result<::std::vec::Vec<_>, {THROWN}>>()?)), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Set { of } => format!(
                "match value {{ {VALUE}::Set(items) => ::core::result::Result::Ok(self::__tsr_map::Set::from_values(items.into_iter().map(__tsr_js_from_{of}).collect::<::core::result::Result<::std::vec::Vec<_>, {THROWN}>>()?)), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Symbol => format!(
                "match value {{ {VALUE}::Symbol(id) => ::core::result::Result::Ok(self::__tsr_symbol::Symbol::from_id(id)), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::RegExp => {
                "{ let _ = value; ::core::result::Result::Err(self::__tsr_js::unexpected()) }"
                    .to_owned()
            }
            JsType::Promise { of, .. } => {
                let value = if self.js_scalar(*of)? == Scalar::Void {
                    "{ let _ = value; ::core::result::Result::Ok(()) }".to_owned()
                } else {
                    format!("__tsr_js_from_{of}(value)")
                };
                format!(
                    "match value {{ {VALUE}::Promise(id) => {{ let (promise, resolver) = self::__tsr_async::Promise::with_resolvers(); self::__tsr_js::on_settle(id, ::std::boxed::Box::new(move |outcome| resolver.settle_inline(match outcome {{ ::core::result::Result::Ok(value) => {value}, ::core::result::Result::Err(thrown) => ::core::result::Result::Err(thrown) }}))); ::core::result::Result::Ok(promise) }} _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
                )
            }
            JsType::Typed { .. } => {
                let kind = ty.typed().expect("typed array");
                if kind == crate::types::Typed::U8 {
                    format!(
                        "match value {{ {VALUE}::Bytes(bytes) => ::core::result::Result::Ok(bytes), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
                    )
                } else {
                    format!(
                        "match value {{ {VALUE}::Numbers(_, items) => ::core::result::Result::Ok(items.into_iter().map(|item| item as {}).collect()), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}",
                        kind.rust()
                    )
                }
            }
            JsType::BigInt => format!(
                "match value {{ {VALUE}::BigInt(digits) => ::core::result::Result::Ok(self::__tsr_bigint::from_text(&digits)), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Dict { of } => format!(
                "match value {{ {VALUE}::Dict(entries) => ::core::result::Result::Ok(self::__tsr_dict::Dict::from_entries(entries.into_iter().map(|(key, item)| __tsr_js_from_{of}(item).map(|item| (key, item))).collect::<::core::result::Result<::std::vec::Vec<_>, _>>()?)), _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}"
            ),
            JsType::Tuple { name, elements } => {
                let record = &self.records[name.as_str()];
                let parts = elements
                    .iter()
                    .zip(record)
                    .map(|(element, (_, emitted))| {
                        format!(
                            "{emitted}: __tsr_js_from_{element}(items.next().unwrap_or({VALUE}::Undefined))?"
                        )
                    })
                    .collect::<Vec<_>>();
                format!(
                    "match value {{ {VALUE}::Array(items) => {{ let mut items = items.into_iter(); ::core::result::Result::Ok({name} {{ {} }}) }} _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}",
                    parts.join(", ")
                )
            }
            JsType::Union { members } => {
                let path = union_path(ty);
                let mut arms = Vec::new();
                for (index, member) in members.iter().enumerate() {
                    let variant = ty.union_variant(self.js_scalar(*member)?).ok_or_else(|| {
                        crate::CompileError::InvalidIr("interop union member".into())
                    })?;
                    arms.push(format!(
                        "{index} => __tsr_js_from_{member}(*value).map({path}::{variant})"
                    ));
                }
                format!(
                    "match value {{ {VALUE}::Variant(index, value) => match index {{ {}, _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}, _ => ::core::result::Result::Err(self::__tsr_js::unexpected()) }}",
                    arms.join(", ")
                )
            }
            JsType::Void | JsType::Function { .. } | JsType::Func { .. } => {
                unreachable!("handled above")
            }
        };
        writeln!(
            out,
            "\n#[allow(dead_code, unused_mut)]\nfn __tsr_js_from_{index}(value: {VALUE}) -> ::core::result::Result<{ty}, {THROWN}> {{\n    {from}\n}}"
        )
        .expect("writing to a String");
        Ok(out)
    }

    fn wrapper(&self, function: &JsFunction) -> Result<String> {
        identifier(&function.name)?;
        let interop = self.interop()?;
        if function.entry >= interop.entries.len() {
            return invalid("interop function names an unknown entry");
        }
        let mut params = Vec::new();
        let mut values = Vec::new();
        let mut callbacks = Vec::new();
        if function.receiver {
            params.push("receiver: self::__tsr_js::Object".to_owned());
        }
        for (position, param) in function.params.iter().enumerate() {
            let ty = self.js_scalar(*param)?;
            if ty.signature().is_some() {
                params.push(format!("a{position}: self::__tsr_js::Callback<'_>"));
                values.push(format!(
                    "{VALUE}::Callback({}, &__TSR_JS_TY_{param})",
                    callbacks.len()
                ));
                callbacks.push(format!("a{position}"));
            } else if ty == Scalar::Void {
                return invalid("an interop parameter cannot be void");
            } else {
                params.push(format!("a{position}: {}", ty.parameter()));
                let borrowed = ty.parameter().starts_with('&');
                values.push(if borrowed {
                    format!("__tsr_js_to_{param}(a{position})")
                } else {
                    format!("__tsr_js_to_{param}(&a{position})")
                });
            }
        }
        let kind = match function.kind {
            JsKind::Value => "Value",
            JsKind::Call => "Call",
            JsKind::New => "New",
            JsKind::Get => "Get",
            JsKind::Set => "Set",
            JsKind::Method => "Method",
        };
        let result = self.js_scalar(function.result)?;
        let convert = if result == Scalar::Void {
            "let _ = value;\n    ::core::result::Result::Ok(())".to_owned()
        } else {
            format!("__tsr_js_from_{}(value)", function.result)
        };
        let result_type = if result == Scalar::Void {
            "()".to_owned()
        } else {
            result.to_string()
        };
        Ok(format!(
            "\n/// {label}\nfn __tsr_js_{name}({params}) -> ::core::result::Result<{result_type}, self::__tsr_error::Error> {{\n    self::__tsr_js::start(&__TSR_JS_BUNDLE);\n    let op = self::__tsr_js::Op {{ entry: {entry}, kind: self::__tsr_js::Kind::{kind}, path: &[{path}], member: {member:?}, receiver: {receiver}, result: &__TSR_JS_TY_{result_index}, label: {label:?}, spreads: &[{spread}] }};\n    let value = self::__tsr_js::call(&__TSR_JS_BUNDLE, op, ::std::vec![{values}], &mut [{callbacks}])?;\n    {convert}\n}}\n",
            label = function.label,
            name = function.name,
            params = params.join(", "),
            entry = function.entry,
            path = function
                .path
                .iter()
                .map(|key| format!("{key:?}"))
                .collect::<Vec<_>>()
                .join(", "),
            member = function.member,
            receiver = if function.receiver {
                "::core::option::Option::Some(receiver)"
            } else {
                "::core::option::Option::None"
            },
            result_index = function.result,
            spread = function
                .spreads
                .iter()
                .map(usize::to_string)
                .collect::<Vec<_>>()
                .join(", "),
            values = values.join(", "),
            callbacks = callbacks.join(", "),
        ))
    }
}

fn type_refs(indices: &[usize]) -> String {
    indices
        .iter()
        .map(|index| format!("&__TSR_JS_TY_{index}"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn typed_variant(kind: crate::types::Typed) -> &'static str {
    match kind.rust() {
        "i8" => "I8",
        "u16" => "U16",
        "i16" => "I16",
        "u32" => "U32",
        "i32" => "I32",
        _ => "U8",
    }
}

/// The path of a union's enum, without its type argument (for patterns and constructors).
fn union_path(ty: Scalar) -> String {
    let text = ty.to_string();
    text.split('<').next().unwrap_or(&text).to_owned()
}

/// A Rust raw string literal of `text`, with enough `#`s.
fn raw_string(text: &str) -> String {
    let mut hashes = 1;
    while text.contains(&format!("\"{}", "#".repeat(hashes))) {
        hashes += 1;
    }
    let hashes = "#".repeat(hashes);
    format!("r{hashes}\"{text}\"{hashes}")
}

/// The body of the conversion of a dynamic value to JavaScript: a copy, as a static array or
/// record crosses. A cycle has no copy, so it stops the program with a message.
fn dyn_to_js() -> String {
    let dynamic = super::dynamic::MODULE;
    format!(
        "fn convert(value: &{dynamic}::Value, seen: &mut ::std::vec::Vec<usize>) -> {VALUE} {{\n        let entries = |at: usize, seen: &mut ::std::vec::Vec<usize>| {{\n            if seen.contains(&at) {{\n                ::std::panic!(\"a cyclic dynamically typed value cannot be copied to JavaScript\");\n            }}\n            seen.push(at);\n            let entries = value.entries().unwrap_or_default().into_iter().map(|(key, item)| (key, convert(&item, seen))).collect::<::std::vec::Vec<_>>();\n            seen.pop();\n            entries\n        }};\n        match value {{\n            {dynamic}::Value::Undefined => {VALUE}::Undefined,\n            {dynamic}::Value::Null => {VALUE}::Null,\n            {dynamic}::Value::Bool(value) => {VALUE}::Bool(*value),\n            {dynamic}::Value::Number(value) => {VALUE}::Number(*value),\n            {dynamic}::Value::Text(units) => {VALUE}::String(units.clone()),\n            {dynamic}::Value::Array(items) => {{\n                let at = ::std::sync::Arc::as_ptr(items) as usize;\n                if seen.contains(&at) {{\n                    ::std::panic!(\"a cyclic dynamically typed value cannot be copied to JavaScript\");\n                }}\n                seen.push(at);\n                let mut list = ::std::vec::Vec::new();\n                for index in 0..value.walk_length() {{\n                    let ::core::option::Option::Some(item) = value.visit(index) else {{\n                        ::std::panic!(\"a dynamically typed array with holes cannot be copied to JavaScript\");\n                    }};\n                    list.push(convert(&item, seen));\n                }}\n                seen.pop();\n                {VALUE}::Array(list)\n            }}\n            {dynamic}::Value::Object(object) => {VALUE}::Dict(entries(::std::sync::Arc::as_ptr(object) as usize, seen)),\n            {dynamic}::Value::Reason(reason) => {VALUE}::Reason(reason.clone()),\n            {dynamic}::Value::Function(_) => ::std::panic!(\"a built-in function read from a dynamically typed value cannot be copied to JavaScript\"),\n            {dynamic}::Value::Host(_) => ::std::panic!(\"an object of the program held by a dynamically typed value cannot be copied to JavaScript\"),\n        }}\n    }}\n    convert(value, &mut ::std::vec::Vec::new())"
    )
}

/// The body of the conversion of a plain JavaScript value (checked by the runtime) to a new
/// dynamic value.
fn dyn_from_js() -> String {
    let dynamic = super::dynamic::MODULE;
    format!(
        "fn convert(value: {VALUE}) -> ::core::result::Result<{dynamic}::Value, {THROWN}> {{\n        ::core::result::Result::Ok(match value {{\n            {VALUE}::Undefined => {dynamic}::Value::Undefined,\n            {VALUE}::Null => {dynamic}::Value::Null,\n            {VALUE}::Bool(value) => {dynamic}::Value::Bool(value),\n            {VALUE}::Number(value) => {dynamic}::Value::Number(value),\n            {VALUE}::String(units) => {dynamic}::Value::Text(units),\n            {VALUE}::Array(items) => {dynamic}::Value::array(items.into_iter().map(convert).collect::<::core::result::Result<_, _>>()?),\n            {VALUE}::Dict(entries) => {dynamic}::Value::object(entries.into_iter().map(|(key, item)| convert(item).map(|item| (key, item))).collect::<::core::result::Result<_, _>>()?),\n            _ => return ::core::result::Result::Err(self::__tsr_js::unexpected()),\n        }})\n    }}\n    convert(value)"
    )
}
