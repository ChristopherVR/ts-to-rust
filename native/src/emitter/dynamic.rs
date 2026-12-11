//! Dynamically typed values (`dyn`): `Expr::Dyn` operations call the runtime in
//! native/src/dyn_value.rs (`__tsr_dyn`), and static values cross into and out of the lane by
//! `box` and `unbox`, generated per static type.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{DynOp, Expr};
use crate::types::Scalar;

/// Whether an operation returns the `TypeError` JavaScript throws (see `dyn_throwing`).
pub(super) fn throws(op: DynOp) -> bool {
    use DynOp as D;
    matches!(
        op,
        D::Get
            | D::GetAt
            | D::Set
            | D::SetAt
            | D::Delete
            | D::Has
            | D::HasOwn
            | D::HasOwnProperty
            | D::CallToString
            | D::ConstructorIs
            | D::Keys
    )
}

/// The runtime module.
pub(super) const MODULE: &str = "self::__tsr_dyn";

impl Emitter<'_> {
    /// Marks the runtime as used: it formats numbers and strings with the shared helpers.
    fn dyn_runtime(&self) -> &'static str {
        self.require_helpers(&["number_text", "to_number", "text_space", "json_quote"]);
        let _ = self.int_module();
        let _ = self.text_module();
        MODULE
    }

    /// The runtime source, with the helper modules it calls named.
    pub(super) fn dyn_source(&self) -> String {
        self.dyn_runtime();
        include_str!("../dyn_value.rs")
            .replace("__TSR_INT__", self.int_module())
            .replace("__TSR_TEXT__", self.text_module())
    }

    /// A runtime call returning `Result<T, Error>`: its `TypeError` propagates where a
    /// `catch` could see it, and otherwise ends the program as an uncaught error does.
    fn dyn_throwing(&self, call: String, propagate: bool) -> String {
        if self.catches && !propagate {
            return call;
        }
        if self.catches
            && let Some(propagated) = self.propagated(&call)
        {
            return propagated;
        }
        format!("{MODULE}::uncaught({call})")
    }

    /// An omitted argument of an array method: `undefined`.
    fn omitted(arg: &Expr) -> bool {
        matches!(
            arg,
            Expr::Dyn {
                op: DynOp::Undefined,
                ..
            }
        )
    }

    /// An optional number operand of an array method (omitted: `undefined`).
    fn dyn_position(&self, arg: Option<&Expr>, scope: &Scopes) -> Result<String> {
        Ok(match arg {
            Some(arg) if !Self::omitted(arg) => format!(
                "::core::option::Option::Some({})",
                self.expression(arg, scope)?
                    .expect(Scalar::F64, "array index")?
            ),
            _ => "::core::option::Option::None".to_owned(),
        })
    }

    /// A `dyn` operand, as an owned value.
    fn dyn_value(&self, arg: &Expr, scope: &Scopes) -> Result<String> {
        self.expression(arg, scope)?
            .expect(Scalar::dynamic(), "dynamic operand")
    }

    /// A `dyn` receiver: borrowed in place when it is a place.
    fn dyn_receiver(&self, arg: &Expr, scope: &Scopes) -> Result<String> {
        let (receiver, ty) = self.receiver(arg, scope)?;
        if ty != Scalar::dynamic() {
            return invalid(format!("dynamic operation on {ty}"));
        }
        Ok(receiver)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn dyn_expression(
        &self,
        op: DynOp,
        args: &[Expr],
        null: bool,
        ty: Option<Scalar>,
        name: Option<&str>,
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        use DynOp as D;
        let module = self.dyn_runtime();
        let value = Scalar::dynamic();
        let arity = match op {
            D::Undefined | D::Null => 0..=0,
            D::Array | D::Object => 0..=usize::MAX,
            D::Concat => 1..=usize::MAX,
            D::Join => 1..=2,
            D::IndexOf | D::LastIndexOf | D::Includes => 2..=3,
            D::Slice => 1..=3,
            D::At => 2..=2,
            D::Get
            | D::GetAt
            | D::Delete
            | D::Has
            | D::HasOwn
            | D::HasOwnProperty
            | D::Push
            | D::Equals
            | D::Coalesce
            | D::Or
            | D::And
            | D::Done
            | D::Item => 2..=2,
            D::Set | D::SetAt => 3..=3,
            _ => 1..=1,
        };
        if !arity.contains(&args.len()) {
            return invalid(format!(
                "wrong number of arguments for dynamic operation {op:?}"
            ));
        }
        let receiver = || self.dyn_receiver(&args[0], scope);
        let text = |index: usize| self.text_view(&args[index], scope);
        let number = |index: usize| {
            self.expression(&args[index], scope)?
                .expect(Scalar::F64, "dynamic index")
        };
        Ok(match op {
            D::Box => {
                let rendered = self.owned_value(&args[0], scope)?;
                (value, self.boxed(&rendered.rust, rendered.ty, null, 0)?)
            }
            D::Unbox => {
                let Some(target) = ty else {
                    return invalid("unbox needs a type");
                };
                let rendered = self.dyn_value(&args[0], scope)?;
                (target, self.unboxed(&rendered, target, null)?)
            }
            D::Undefined => (value, format!("{module}::Value::Undefined")),
            D::Null => (value, format!("{module}::Value::Null")),
            D::TypeOf => (Scalar::Text, format!("{}.type_text()", receiver()?)),
            D::TypeIs => {
                let Some(word) = name else {
                    return invalid("typeis needs a name");
                };
                (
                    Scalar::Bool,
                    format!("{}.type_of() == {word:?}", receiver()?),
                )
            }
            D::IsArray => (Scalar::Bool, format!("{}.is_array()", receiver()?)),
            D::IsNullish => (Scalar::Bool, format!("{}.is_nullish()", receiver()?)),
            D::Truthy => (Scalar::Bool, format!("{}.truthy()", receiver()?)),
            D::Equals => {
                let left = receiver()?;
                let right = self.dyn_receiver(&args[1], scope)?;
                (Scalar::Bool, format!("{left}.strict_equals(&{right})"))
            }
            D::Get | D::GetAt => {
                let target = receiver()?;
                let (method, key) = if op == D::Get {
                    ("get", text(1)?)
                } else {
                    ("get_at", number(1)?)
                };
                if null {
                    // `value?.key`: `undefined` when the value is `undefined` or `null`.
                    (
                        value,
                        format!(
                            "{{ let __tsr_dyn_receiver = &{target}; if __tsr_dyn_receiver.is_nullish() {{ {module}::Value::Undefined }} else {{ {} }} }}",
                            self.dyn_throwing(
                                format!("__tsr_dyn_receiver.{method}({key})"),
                                propagate
                            )
                        ),
                    )
                } else {
                    (
                        value,
                        self.dyn_throwing(format!("{target}.{method}({key})"), propagate),
                    )
                }
            }
            D::Set | D::SetAt => {
                let target = receiver()?;
                let key = if op == D::Set { text(1)? } else { number(1)? };
                let item = self.dyn_value(&args[2], scope)?;
                let method = if op == D::Set { "set" } else { "set_at" };
                (
                    Scalar::Void,
                    self.dyn_throwing(format!("{target}.{method}({key}, {item})"), propagate),
                )
            }
            D::Delete | D::Has | D::HasOwn | D::HasOwnProperty => {
                let method = match op {
                    D::Delete => "delete",
                    D::Has => "has",
                    D::HasOwn => "has_own",
                    _ => "has_own_property",
                };
                let call = format!("{}.{method}({})", receiver()?, text(1)?);
                (Scalar::Bool, self.dyn_throwing(call, propagate))
            }
            D::CallToString => (
                Scalar::Text,
                self.dyn_throwing(format!("{}.call_to_string()", receiver()?), propagate),
            ),
            D::ConstructorIs => {
                let Some(name) = name else {
                    return invalid("constructoris needs a name");
                };
                (
                    Scalar::Bool,
                    self.dyn_throwing(
                        format!("{}.constructor_is({name:?})", receiver()?),
                        propagate,
                    ),
                )
            }
            D::Join => {
                let target = receiver()?;
                let separator = match args.get(1) {
                    Some(separator) if !Self::omitted(separator) => {
                        format!("::core::option::Option::Some({})", text(1)?)
                    }
                    _ => "::core::option::Option::None".to_owned(),
                };
                (Scalar::Text, format!("{target}.join({separator})"))
            }
            D::IndexOf | D::LastIndexOf | D::Includes => {
                let target = receiver()?;
                let needle = self.dyn_receiver(&args[1], scope)?;
                let from = self.dyn_position(args.get(2), scope)?;
                let (method, ty) = match op {
                    D::IndexOf => ("index_of", Scalar::F64),
                    D::LastIndexOf => ("last_index_of", Scalar::F64),
                    _ => ("includes", Scalar::Bool),
                };
                (ty, format!("{target}.{method}(&{needle}, {from})"))
            }
            D::Slice => {
                let target = receiver()?;
                let start = self.dyn_position(args.get(1), scope)?;
                let end = self.dyn_position(args.get(2), scope)?;
                (value, format!("{target}.slice({start}, {end})"))
            }
            D::At => {
                let target = receiver()?;
                (value, format!("{target}.at({})", number(1)?))
            }
            D::Concat => {
                let target = receiver()?;
                let items = args[1..]
                    .iter()
                    .map(|arg| self.dyn_value(arg, scope))
                    .collect::<Result<Vec<_>>>()?;
                (
                    value,
                    format!("{target}.concat(::std::vec![{}])", items.join(", ")),
                )
            }
            D::Snapshot => {
                let target = receiver()?;
                let Some(array) = Scalar::array(value) else {
                    return invalid("no array of dynamic values");
                };
                (array, format!("{target}.snapshot()"))
            }
            D::Keys => (
                Scalar::TextArray,
                self.dyn_throwing(format!("{}.keys()", receiver()?), propagate),
            ),
            D::Values => {
                let values = self.dyn_throwing(format!("{}.values()", receiver()?), true);
                (value, format!("{module}::Value::array({values})"))
            }
            D::Entries => {
                let entries = self.dyn_throwing(format!("{}.entries()", receiver()?), true);
                (
                    value,
                    format!(
                        "{module}::Value::array({entries}.into_iter().map(|(__tsr_key, __tsr_value)| {module}::Value::array(::std::vec![{module}::Value::Text(__tsr_key), __tsr_value])).collect())"
                    ),
                )
            }
            D::Push => {
                let target = receiver()?;
                let item = self.dyn_value(&args[1], scope)?;
                (Scalar::F64, format!("{target}.push({item})"))
            }
            D::Text => (Scalar::Text, format!("{}.to_text()", receiver()?)),
            D::Number => (Scalar::F64, format!("{}.to_number()", receiver()?)),
            D::IsFinite => (Scalar::Bool, format!("{}.is_finite()", receiver()?)),
            D::IsInteger => (Scalar::Bool, format!("{}.is_integer()", receiver()?)),
            D::IsSafeInteger => (Scalar::Bool, format!("{}.is_safe_integer()", receiver()?)),
            D::IsNan => (Scalar::Bool, format!("{}.is_nan()", receiver()?)),
            D::Array => {
                let items = args
                    .iter()
                    .map(|arg| self.dyn_value(arg, scope))
                    .collect::<Result<Vec<_>>>()?;
                (
                    value,
                    format!("{module}::Value::array(::std::vec![{}])", items.join(", ")),
                )
            }
            D::Object => {
                if !args.len().is_multiple_of(2) {
                    return invalid("an object literal pairs keys with values");
                }
                let mut entries = Vec::new();
                for pair in args.chunks(2) {
                    let key = self
                        .expression(&pair[0], scope)?
                        .expect(Scalar::Text, "object key")?;
                    let item = self.dyn_value(&pair[1], scope)?;
                    entries.push(format!("({key}, {item})"));
                }
                (
                    value,
                    format!(
                        "{module}::Value::object(::std::vec![{}])",
                        entries.join(", ")
                    ),
                )
            }
            D::Parse => {
                let call = format!("{module}::json_parse({})", text(0)?);
                (
                    value,
                    if propagate {
                        self.must_propagate(&call)?
                    } else {
                        call
                    },
                )
            }
            D::Coalesce | D::Or | D::And => {
                let left = self.dyn_value(&args[0], scope)?;
                let right = self.dyn_value(&args[1], scope)?;
                let test = match op {
                    D::Coalesce => "__tsr_dyn_left.is_nullish()",
                    D::Or => "!__tsr_dyn_left.truthy()",
                    _ => "__tsr_dyn_left.truthy()",
                };
                (
                    value,
                    format!(
                        "{{ let __tsr_dyn_left = {left}; if {test} {{ {right} }} else {{ __tsr_dyn_left }} }}"
                    ),
                )
            }
            D::FromOptional => {
                let rendered = self.render_expression(&args[0], scope, true)?;
                if rendered.ty.defined() != Some(value) {
                    return invalid("fromoptional needs an optional dynamic value");
                }
                (
                    value,
                    format!("{}.unwrap_or({module}::Value::Undefined)", rendered.rust),
                )
            }
            D::Done | D::Item => {
                let target = receiver()?;
                let index = number(1)?;
                if op == D::Done {
                    (
                        Scalar::Bool,
                        format!("{target}.iterate({index} as usize).is_none()"),
                    )
                } else {
                    (
                        value,
                        format!(
                            "{target}.iterate({index} as usize).unwrap_or({module}::Value::Undefined)"
                        ),
                    )
                }
            }
        })
    }

    /// A static value of type `ty` as a `dyn` value. `null`: an optional's `None` is `null`.
    fn boxed(&self, value: &str, ty: Scalar, null: bool, depth: usize) -> Result<String> {
        let module = MODULE;
        let empty = if null { "Null" } else { "Undefined" };
        if depth > 16 {
            return invalid("dynamic box nests too deeply");
        }
        Ok(match ty {
            Scalar::F64 => format!("{module}::Value::Number({value})"),
            Scalar::Bool => format!("{module}::Value::Bool({value})"),
            Scalar::Text => format!("{module}::Value::Text({value})"),
            _ if ty == Scalar::dynamic() => value.to_owned(),
            _ if ty == Scalar::unit() => {
                format!("{{ let _: () = {value}; {module}::Value::{empty} }}")
            }
            _ => {
                let item = format!("__tsr_box_{depth}");
                if let Some(inner) = ty.defined() {
                    if let Some(innermost) = inner.defined() {
                        let defined = self.boxed(&item, innermost, false, depth + 1)?;
                        format!(
                            "match {value} {{ ::core::option::Option::Some(::core::option::Option::Some({item})) => {defined}, ::core::option::Option::Some(::core::option::Option::None) => {module}::Value::Null, ::core::option::Option::None => {module}::Value::Undefined }}"
                        )
                    } else {
                        let defined = self.boxed(&item, inner, false, depth + 1)?;
                        format!(
                            "match {value} {{ ::core::option::Option::Some({item}) => {defined}, ::core::option::Option::None => {module}::Value::{empty} }}"
                        )
                    }
                } else if let Some(members) = ty.union_members() {
                    let mut arms = Vec::new();
                    for member in members {
                        let Some(variant) = Scalar::union_variant(member) else {
                            return invalid("unsupported union member");
                        };
                        let boxed = self.boxed(&item, member, false, depth + 1)?;
                        arms.push(format!("{ty}::{variant}({item}) => {boxed}"));
                    }
                    format!("match {value} {{ {} }}", arms.join(", "))
                } else if let Some(element) = ty.element() {
                    if element == Scalar::dynamic() {
                        return Ok(format!(
                            "{module}::Value::array(::std::iter::IntoIterator::into_iter({value}).collect())"
                        ));
                    }
                    let map = match element {
                        Scalar::F64 => format!("{module}::Value::Number"),
                        Scalar::Bool => format!("{module}::Value::Bool"),
                        Scalar::Text => format!("{module}::Value::Text"),
                        _ => format!("|{item}| {}", self.boxed(&item, element, false, depth + 1)?),
                    };
                    format!(
                        "{module}::Value::array(::std::iter::IntoIterator::into_iter({value}).map({map}).collect())"
                    )
                } else {
                    return invalid(format!("a {ty} value cannot become a dynamic value"));
                }
            }
        })
    }

    /// The static value of type `ty` a `dyn` value holds (TypeScript proved its kind; another
    /// kind panics). `null`: an optional target's `None` is `null`.
    fn unboxed(&self, value: &str, ty: Scalar, null: bool) -> Result<String> {
        let held = "__tsr_unbox";
        Ok(match ty {
            Scalar::F64 => format!("{value}.as_number()"),
            Scalar::Bool => format!("{value}.as_bool()"),
            Scalar::Text => format!("{value}.as_text()"),
            _ if ty == Scalar::unit() => format!("{{ let _ = {value}; }}"),
            _ => {
                if let Some(inner) = ty.defined() {
                    if let Some(innermost) = inner.defined() {
                        let defined = self.unboxed(held, innermost, false)?;
                        format!(
                            "{{ let {held} = {value}; if {held}.is_undefined() {{ ::core::option::Option::None }} else if {held}.is_null() {{ ::core::option::Option::Some(::core::option::Option::None) }} else {{ ::core::option::Option::Some(::core::option::Option::Some({defined})) }} }}"
                        )
                    } else {
                        let defined = self.unboxed(held, inner, false)?;
                        let test = if null { "is_null" } else { "is_undefined" };
                        format!(
                            "{{ let {held} = {value}; if {held}.{test}() {{ ::core::option::Option::None }} else {{ ::core::option::Option::Some({defined}) }} }}"
                        )
                    }
                } else if let Some(members) = ty.union_members() {
                    let mut arms = Vec::new();
                    for member in members {
                        let (word, variant) = match member {
                            Scalar::F64 => ("number", "Number"),
                            Scalar::Bool => ("boolean", "Boolean"),
                            Scalar::Text => ("string", "String"),
                            _ => return invalid(format!("a dynamic value cannot become {ty}")),
                        };
                        let inner = self.unboxed(held, member, false)?;
                        arms.push(format!("{word:?} => {ty}::{variant}({inner})"));
                    }
                    format!(
                        "{{ let {held} = {value}; match {held}.type_of() {{ {}, other => panic!(\"expected {ty}, got {{other}}\") }} }}",
                        arms.join(", ")
                    )
                } else {
                    return invalid(format!("a dynamic value cannot become {ty}"));
                }
            }
        })
    }
}
