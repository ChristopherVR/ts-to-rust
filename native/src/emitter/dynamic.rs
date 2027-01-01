//! Dynamically typed values (`dyn`): `Expr::Dyn` operations call the runtime in
//! native/src/dyn_value.rs (`__tsr_dyn`), and static values cross into and out of the lane by
//! `box` and `unbox`, generated per static type.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{DynOp, Expr, JsonShape};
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
            | D::ConstructorName
            | D::CallMissing
            | D::Call
            | D::Method
            | D::Keys
            | D::Iterate
            | D::Destructure
            | D::Elements
            | D::ExpectArray
            | D::ExpectText
            | D::ExpectNumber
            | D::ExpectSequence
            | D::Add
            | D::Compare
            | D::Numeric
            | D::LooseEquals
            | D::Fill
            | D::CopyWithin
            | D::Splice
            | D::Text
            | D::Number
            | D::Join
    )
}

/// The runtime module.
pub(super) const MODULE: &str = "self::__tsr_dyn";

impl Emitter<'_> {
    /// Marks the runtime as used: it formats numbers and strings with the shared helpers.
    fn dyn_runtime(&self) -> &'static str {
        self.require_helpers(&[
            "number_text",
            "to_number",
            "text_space",
            "json_quote",
            "code_points",
        ]);
        let _ = self.int_module();
        let _ = self.text_module();
        MODULE
    }

    /// The runtime source, with the helper modules it calls named.
    pub(super) fn dyn_source(&self) -> String {
        self.dyn_runtime();
        let mut source = include_str!("../dyn_value.rs")
            .replace("__TSR_INT__", self.int_module())
            .replace("__TSR_TEXT__", self.text_module());
        // Thrown data prints with the console runtime, embedded with it (see `host_runtimes`).
        if !self.data_reasons && !self.shows_added.get() {
            source = super::without_region(
                &source,
                "    // @uncaught-data\n",
                "    // @uncaught-data-end\n",
            );
        }
        // The program lists the own properties of the objects it throws.
        if let Some(view) = self.emitted_globals.get("__tsr_caught_view") {
            source = source.replace(
                "        // @caught-view\n        Value::Undefined\n",
                &format!("        super::{view}(_reason.clone())\n"),
            );
        }
        // Only loose comparisons need the bigint runtime for caught bigint reasons.
        if self.output.borrow().contains(".loose_equals(") {
            source.push_str(include_str!("../dyn_equality.rs"));
        }
        source
    }

    /// A runtime call returning `Result<T, Error>`: its `TypeError` propagates where a
    /// `catch` could see it, and otherwise ends the program as an uncaught error does.
    pub(super) fn dyn_throwing(&self, call: String, propagate: bool) -> String {
        if self.catches && !propagate && self.current_fallible.get() {
            return call;
        }
        if self.catches
            && let Some(propagated) = self.propagated(&call)
        {
            return propagated;
        }
        format!("{MODULE}::uncaught({call})")
    }

    /// The source of a method call's callee as V8 prints it in a `TypeError`, when the front
    /// end could render it.
    fn callee_text(name: Option<&str>) -> String {
        match name {
            Some(callee) => format!("::core::option::Option::Some({callee:?})"),
            None => "::core::option::Option::None".to_owned(),
        }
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

    /// A reference to a dynamic value: a borrowed local is one already.
    fn dyn_reference(&self, arg: &Expr, scope: &Scopes) -> Result<String> {
        let receiver = self.dyn_receiver(arg, scope)?;
        let lent = matches!(arg, Expr::Variable { name }
            if scope.get(name).is_some_and(|local| local.borrowed && !local.mutable));
        Ok(if lent {
            receiver
        } else {
            format!("&{receiver}")
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn dyn_expression(
        &self,
        op: DynOp,
        args: &[Expr],
        null: bool,
        ty: Option<Scalar>,
        name: Option<&str>,
        shape: Option<&JsonShape>,
        classes: &[String],
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        use DynOp as D;
        let module = self.dyn_runtime();
        let value = Scalar::dynamic();
        let arity = match op {
            D::Undefined | D::Null | D::Bare => 0..=0,
            D::Array | D::Object => 0..=usize::MAX,
            D::Concat => 1..=usize::MAX,
            D::Box | D::Join => 1..=2,
            D::IsHost | D::Numeric => 1..=1,
            D::Add | D::Compare => 2..=2,
            D::IndexOf | D::LastIndexOf | D::Includes => 2..=3,
            D::Slice => 1..=3,
            D::Parse => 1..=2,
            D::At | D::Flat => 2..=2,
            D::Get
            | D::GetAt
            | D::Delete
            | D::Has
            | D::HasOwn
            | D::HasOwnProperty
            | D::Push
            | D::PushMany
            | D::Unshift
            | D::Fill
            | D::CopyWithin
            | D::Splice
            | D::Equals
            | D::LooseEquals
            | D::Coalesce
            | D::Or
            | D::And
            | D::Done
            | D::CallMissing
            | D::Call
            | D::Method
            | D::Item => 2..=2,
            D::Set | D::SetAt | D::Reorder => 3..=3,
            _ => 1..=1,
        };
        if !arity.contains(&args.len()) {
            return invalid(format!(
                "wrong number of arguments for dynamic operation {op:?}"
            ));
        }
        let receiver = || self.dyn_receiver(&args[0], scope);
        let symbol = |index: usize| -> Result<Option<String>> {
            let key = &args[index];
            if self.expression_type(key, scope)? != Scalar::symbol() {
                return Ok(None);
            }
            let key = self.expression(key, scope)?.rust;
            Ok(Some(format!("({key}).id()")))
        };
        let text = |index: usize| self.text_view(&args[index], scope);
        let number = |index: usize| {
            self.expression(&args[index], scope)?
                .expect(Scalar::F64, "dynamic index")
        };
        Ok(match op {
            D::Box => {
                let rendered = self.owned_value(&args[0], scope)?;
                let boxed = self.boxed(&rendered.rust, rendered.ty, null, 0, shape)?;
                if let Some(table) = args.get(1) {
                    let table = self.expression(table, scope)?;
                    if rendered.ty.record_name().is_none()
                        || table.ty.map_key() != Some(Scalar::symbol())
                    {
                        return invalid("boxing symbol entries needs a record and a symbol map");
                    }
                    let Some(item) = table.ty.map_value() else {
                        return invalid("boxing symbol entries needs a map value");
                    };
                    let item = self.boxed("__tsr_entry", item, null, 0, None)?;
                    let table = table.rust;
                    (
                        value,
                        format!(
                            "({boxed}).with_symbols(({table}).iter().map(|(key, item)| {{ let __tsr_entry = item.to_owned(); (key.id(), {item}) }}).collect())"
                        ),
                    )
                } else {
                    (value, boxed)
                }
            }
            D::Unbox => {
                let Some(target) = ty else {
                    return invalid("unbox needs a type");
                };
                let rendered = self.dyn_value(&args[0], scope)?;
                (target, self.unboxed(&rendered, target, null, classes)?)
            }
            D::Hold => {
                let rendered = self.owned_value(&args[0], scope)?;
                (
                    Scalar::host(crate::types::Host::Held),
                    format!("{module}::Held::new::<{}>({})", rendered.ty, rendered.rust),
                )
            }
            D::Release => {
                let Some(target) = ty else {
                    return invalid("release needs a type");
                };
                let held = self.expression(&args[0], scope)?;
                let held = held.expect(
                    Scalar::host(crate::types::Host::Held),
                    "value of a never parameter",
                )?;
                (target, format!("({held}).get::<{target}>()"))
            }
            // `value instanceof Date`, `Map`, `Set` or a class of the hierarchy `type`.
            D::IsHost => {
                let test = match (name, ty) {
                    (Some(constructor), _) => format!("{}.is_host({constructor:?})", receiver()?),
                    (None, Some(held)) => {
                        format!("{}.host_object::<{held}>().is_some()", receiver()?)
                    }
                    (None, None) => return invalid("ishost needs a type or a name"),
                };
                (Scalar::Bool, test)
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
                let right = self.dyn_reference(&args[1], scope)?;
                (Scalar::Bool, format!("{left}.strict_equals({right})"))
            }
            D::LooseEquals => {
                let left = self.dyn_value(&args[0], scope)?;
                let right = self.dyn_receiver(&args[1], scope)?;
                let call = format!("({left}).loose_equals(&{right})");
                (Scalar::Bool, self.dyn_throwing(call, propagate))
            }
            D::Get | D::GetAt => {
                let target = receiver()?;
                let (method, key) = if let Some(key) = symbol(1)? {
                    ("get_symbol", key)
                } else if op == D::Get {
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
                let (method, key) = if let Some(key) = symbol(1)? {
                    ("set_symbol", key)
                } else if op == D::Set {
                    ("set", text(1)?)
                } else {
                    ("set_at", number(1)?)
                };
                let item = self.dyn_value(&args[2], scope)?;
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
                let callee = if op == D::HasOwnProperty {
                    format!(", {}", Self::callee_text(name))
                } else {
                    String::new()
                };
                let call = if let Some(key) = symbol(1)? {
                    if op == D::Has {
                        format!(
                            "{{ let __tsr_symbol_key = {key}; {}.has_symbol(__tsr_symbol_key) }}",
                            receiver()?
                        )
                    } else {
                        format!("{}.{method}_symbol({key}{callee})", receiver()?)
                    }
                } else {
                    format!("{}.{method}({}{callee})", receiver()?, text(1)?)
                };
                (Scalar::Bool, self.dyn_throwing(call, propagate))
            }
            D::CallToString => (
                Scalar::Text,
                self.dyn_throwing(
                    format!(
                        "{}.call_to_string({})",
                        receiver()?,
                        Self::callee_text(name)
                    ),
                    propagate,
                ),
            ),
            D::ConstructorName => (
                value,
                self.dyn_throwing(format!("{}.constructor_name()", receiver()?), propagate),
            ),
            D::Method => {
                let method = if name == Some("own") {
                    "member"
                } else {
                    "method"
                };
                let call = format!("{}.{method}({})", receiver()?, text(1)?);
                (value, self.dyn_throwing(call, propagate))
            }
            D::Call => {
                let target = receiver()?;
                let arguments = self.dyn_value(&args[1], scope)?;
                let call = format!("{target}.call(&{arguments}, {})", Self::callee_text(name));
                (value, self.dyn_throwing(call, propagate))
            }
            D::CallMissing => (
                value,
                self.dyn_throwing(
                    format!(
                        "{}.call_missing({}, {})",
                        receiver()?,
                        text(1)?,
                        Self::callee_text(name)
                    ),
                    propagate,
                ),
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
                (
                    Scalar::Text,
                    self.dyn_throwing(format!("{target}.join({separator})"), propagate),
                )
            }
            D::IndexOf | D::LastIndexOf | D::Includes => {
                let target = receiver()?;
                let needle = self.dyn_reference(&args[1], scope)?;
                let from = self.dyn_position(args.get(2), scope)?;
                let (method, ty) = match op {
                    D::IndexOf => ("index_of", Scalar::F64),
                    D::LastIndexOf => ("last_index_of", Scalar::F64),
                    _ => ("includes", Scalar::Bool),
                };
                (ty, format!("{target}.{method}({needle}, {from})"))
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
            D::Flat => {
                let target = receiver()?;
                let depth = self.dyn_value(&args[1], scope)?;
                (
                    value,
                    self.dyn_throwing(format!("{target}.flat(&{depth})"), propagate),
                )
            }
            D::ExpectArray | D::ExpectText | D::ExpectNumber | D::ExpectSequence => {
                let Some(name) = name else {
                    return invalid("a method test needs the method's name");
                };
                let (method, callee) = match name.split_once('\n') {
                    Some((method, callee)) => (method, Some(callee)),
                    None => (name, None),
                };
                let (kind, result) = match op {
                    D::ExpectArray => ("array", value),
                    D::ExpectSequence => ("sequence", value),
                    D::ExpectText => ("text", Scalar::Text),
                    _ => ("number", Scalar::F64),
                };
                let call = self.dyn_throwing(
                    format!(
                        "{}.expect_{kind}({method:?}, {})",
                        receiver()?,
                        Self::callee_text(callee)
                    ),
                    propagate,
                );
                (result, call)
            }
            D::Add => {
                let target = receiver()?;
                let other = self.dyn_value(&args[1], scope)?;
                let call = format!("{target}.add(&{other})");
                (value, self.dyn_throwing(call, propagate))
            }
            D::Compare => {
                let Some(name) = name else {
                    return invalid("a comparison needs its operator");
                };
                let target = receiver()?;
                let other = self.dyn_value(&args[1], scope)?;
                let call = format!("{target}.compare(&{other}, {name:?})");
                (Scalar::Bool, self.dyn_throwing(call, propagate))
            }
            D::Numeric => {
                let call = format!("{}.numeric()", receiver()?);
                (Scalar::F64, self.dyn_throwing(call, propagate))
            }
            D::Destructure => {
                let Some(name) = name else {
                    return invalid("an object pattern needs the property it reads");
                };
                let (property, source) = match name.split_once('\n') {
                    Some((property, source)) => (property, Some(source)),
                    None => (name, None),
                };
                let call = format!(
                    "{}.destructure({property:?}, {})",
                    receiver()?,
                    Self::callee_text(source)
                );
                (value, self.dyn_throwing(call, propagate))
            }
            D::Elements => {
                let Some(array) = Scalar::array(value) else {
                    return invalid("no array of dynamic values");
                };
                let call = format!(
                    "{}.pattern_elements({})",
                    receiver()?,
                    Self::callee_text(name)
                );
                (array, self.dyn_throwing(call, propagate))
            }
            D::Present => {
                let Some(array) = Scalar::array(value) else {
                    return invalid("no array of dynamic values");
                };
                (array, format!("{}.present()", receiver()?))
            }
            D::Reorder => {
                let target = self.dyn_value(&args[0], scope)?;
                let items = self.dyn_elements(&args[1], scope)?;
                let length = number(2)?;
                (value, format!("({target}).reorder({items}, {length})"))
            }
            D::Snapshot | D::Iterate => {
                let target = receiver()?;
                let Some(array) = Scalar::array(value) else {
                    return invalid("no array of dynamic values");
                };
                let items = if op == D::Iterate {
                    let message = name.unwrap_or("value is not iterable");
                    self.dyn_throwing(format!("{target}.spread_elements({message:?})"), propagate)
                } else {
                    format!("{target}.snapshot()")
                };
                (array, items)
            }
            D::Keys if ty == Scalar::array(Scalar::symbol()) => {
                let keys = self.dyn_throwing(format!("{}.symbol_keys()", receiver()?), true);
                (
                    ty.expect("symbol array"),
                    format!(
                        "{keys}.into_iter().map(self::__tsr_symbol::Symbol::from_id).collect::<::std::vec::Vec<_>>()"
                    ),
                )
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
            D::Pop => (value, format!("{}.pop()", receiver()?)),
            D::Shift => (value, format!("{}.shift()", receiver()?)),
            D::Reverse => (value, format!("{}.reverse()", receiver()?)),
            D::Push => {
                let target = receiver()?;
                let item = self.dyn_value(&args[1], scope)?;
                (Scalar::F64, format!("{target}.push({item})"))
            }
            D::PushMany | D::Unshift => {
                let target = self.dyn_value(&args[0], scope)?;
                let items = self.dyn_elements(&args[1], scope)?;
                let method = if op == D::PushMany {
                    "push_many"
                } else {
                    "unshift"
                };
                (Scalar::F64, format!("({target}).{method}({items})"))
            }
            D::Fill | D::CopyWithin | D::Splice => {
                let target = self.dyn_value(&args[0], scope)?;
                let items = self.dyn_elements(&args[1], scope)?;
                let method = match op {
                    D::Fill => "fill",
                    D::CopyWithin => "copy_within",
                    _ => "splice",
                };
                (
                    value,
                    self.dyn_throwing(format!("({target}).{method}({items})"), propagate),
                )
            }
            D::Text => (
                Scalar::Text,
                self.dyn_throwing(
                    format!(
                        "{}.{}()",
                        receiver()?,
                        if name == Some("String") {
                            "string"
                        } else {
                            "to_text"
                        }
                    ),
                    propagate,
                ),
            ),
            D::Number => (
                Scalar::F64,
                self.dyn_throwing(format!("{}.to_number()", receiver()?), propagate),
            ),
            D::IsFinite => (Scalar::Bool, format!("{}.is_finite()", receiver()?)),
            D::IsInteger => (Scalar::Bool, format!("{}.is_integer()", receiver()?)),
            D::IsSafeInteger => (Scalar::Bool, format!("{}.is_safe_integer()", receiver()?)),
            D::IsNan => (Scalar::Bool, format!("{}.is_nan()", receiver()?)),
            D::Array => (value, self.dyn_array_literal(args, scope)?),
            D::Hole | D::Spread => return invalid("unexpected literal entry"),
            D::Bare => (value, format!("{module}::Object::without_prototype()")),
            D::Object => {
                if args.is_empty() {
                    return Ok((value, format!("{module}::Object::default().finish()")));
                }
                let mut body = format!("{{ let mut __tsr_obj = {module}::Object::default(); ");
                let mut entries = args.iter();
                while let Some(key) = entries.next() {
                    if let Some(source) = Self::dyn_spread(key)? {
                        let borrowed = matches!(source, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
                        let source = self.dyn_receiver(source, scope)?;
                        let lend = if borrowed { "" } else { "&" };
                        body.push_str(&format!("__tsr_obj.spread({lend}{source}); "));
                        continue;
                    }
                    let Some(item) = entries.next() else {
                        return invalid("an object literal pairs keys with values");
                    };
                    let key = self.expression(key, scope)?;
                    let item = self.dyn_value(item, scope)?;
                    if key.ty == Scalar::symbol() {
                        body.push_str(&format!(
                            "__tsr_obj.define_symbol(({}).id(), {item}); ",
                            key.rust
                        ));
                    } else {
                        let key = key.expect(Scalar::Text, "object key")?;
                        body.push_str(&format!("__tsr_obj.define({key}, {item}); "));
                    }
                }
                body.push_str("__tsr_obj.finish() }");
                (value, body)
            }
            D::Parse => {
                let call = match args.get(1) {
                    // `JSON.parse(text, reviver)`: pass the holder as the callback receiver.
                    Some(reviver) => {
                        let Expr::Closure { ty, params, .. } = reviver else {
                            return invalid("a JSON.parse reviver must be a closure");
                        };
                        let fallible = self
                            .fallible_closures
                            .contains(&(std::ptr::from_ref(reviver) as usize));
                        let closure = self.closure(reviver, *ty, fallible, scope)?;
                        let context = params.len() == 4;
                        let extra = if context {
                            format!(", {module}::json_context(__tsr_source)")
                        } else {
                            String::new()
                        };
                        let mut call = format!("__tsr_reviver(holder, key.to_vec(), value{extra})");
                        if !fallible {
                            call = format!("::core::result::Result::Ok({call})");
                        }
                        format!(
                            "{{ let mut __tsr_reviver = {closure}; {module}::json_revive({}, {context}, &mut |holder, key: &[u16], value, __tsr_source| {call}) }}",
                            text(0)?
                        )
                    }
                    None => format!("{module}::json_parse({})", text(0)?),
                };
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

    fn dyn_spread(entry: &Expr) -> Result<Option<&Expr>> {
        let Expr::Dyn {
            op: DynOp::Spread,
            args,
            ..
        } = entry
        else {
            return Ok(None);
        };
        let [source] = args.as_slice() else {
            return invalid("a literal spread needs one source");
        };
        Ok(Some(source))
    }

    fn dyn_elements(&self, source: &Expr, scope: &Scopes) -> Result<String> {
        let items = self.owned_value(source, scope)?;
        if Some(items.ty) != Scalar::array(Scalar::dynamic()) {
            return invalid("an array spread needs dynamic elements");
        }
        Ok(items.rust)
    }

    fn dyn_array_literal(&self, args: &[Expr], scope: &Scopes) -> Result<String> {
        let mut body = String::new();
        let mut slots = Vec::new();
        for entry in args {
            if let Some(source) = Self::dyn_spread(entry)? {
                let items = self.dyn_elements(source, scope)?;
                if body.is_empty() {
                    body = format!(
                        "{{ let mut __tsr_slots = ::std::vec![{}]; ",
                        slots.join(", ")
                    );
                } else if !slots.is_empty() {
                    body.push_str(&format!("__tsr_slots.extend([{}]); ", slots.join(", ")));
                }
                slots.clear();
                body.push_str(&format!(
                    "__tsr_slots.extend(({items}).into_iter().map(::core::option::Option::Some)); "
                ));
            } else if let Expr::Dyn {
                op: DynOp::Hole,
                args,
                ..
            } = entry
            {
                if !args.is_empty() {
                    return invalid("an array hole takes no arguments");
                }
                slots.push("::core::option::Option::None".to_owned());
            } else {
                let item = self.dyn_value(entry, scope)?;
                slots.push(format!("::core::option::Option::Some({item})"));
            }
        }
        if body.is_empty() {
            return Ok(format!(
                "{MODULE}::Value::slots(::std::vec![{}])",
                slots.join(", ")
            ));
        }
        if !slots.is_empty() {
            body.push_str(&format!("__tsr_slots.extend([{}]); ", slots.join(", ")));
        }
        body.push_str(&format!("{MODULE}::Value::slots(__tsr_slots) }}"));
        Ok(body)
    }

    /// A static value of type `ty` as a `dyn` value. `null`: an optional's `None` is `null`.
    /// `shape` orders the properties of the records in it.
    pub(super) fn boxed(
        &self,
        value: &str,
        ty: Scalar,
        null: bool,
        depth: usize,
        shape: Option<&JsonShape>,
    ) -> Result<String> {
        let module = MODULE;
        // The checked type says which empty value a nested optional holds.
        let null = null || matches!(shape, Some(JsonShape::Opt { null: true, .. }));
        let empty = if null { "Null" } else { "Undefined" };
        if depth > 16 {
            return invalid("dynamic box nests too deeply");
        }
        // A dynamic read narrowed to an optional or union may itself be a
        // block. Evaluate it once outside the generated match scrutinee.
        if value.starts_with('{') && (ty.defined().is_some() || ty.union_members().is_some()) {
            let boxed = self.boxed("__tsr_box_input", ty, null, depth, shape)?;
            return Ok(format!("{{ let __tsr_box_input = {value}; {boxed} }}"));
        }
        // The shape of what an optional or an array holds.
        let inner = match shape {
            Some(JsonShape::Opt { v, .. } | JsonShape::Array { v }) => Some(&**v),
            _ => None,
        };
        // A tuple becomes an array of its elements.
        if let (Some(record), Some(JsonShape::Tuple { items })) = (ty.record_name(), shape) {
            let Some(fields) = self.records.get(record.as_str()) else {
                return invalid(format!("unknown record {record}"));
            };
            let mut elements = Vec::new();
            for item in items {
                let Some((field, rust)) = fields.iter().find(|(f, _)| f.name == item.field) else {
                    return invalid(format!("unknown tuple field {}", item.field));
                };
                elements.push(self.boxed(
                    &format!("__tsr_tuple.{rust}"),
                    field.ty,
                    false,
                    depth + 1,
                    Some(&item.v),
                )?);
            }
            return Ok(format!(
                "{{ let __tsr_tuple = {value}; {module}::Value::array(::std::vec![{}]) }}",
                elements.join(", ")
            ));
        }
        // A dictionary becomes an object of its entries, in property order.
        if let (Some(element), Some(JsonShape::Dict { v })) = (ty.dict_value(), shape) {
            self.require_helpers(&["dict_keys", "dict_values"]);
            let boxed = self.boxed("__tsr_entry", element, false, depth + 1, Some(v))?;
            return Ok(format!(
                "{{ let __tsr_dictionary = {value}; {module}::Value::object(::std::iter::Iterator::collect(::std::iter::Iterator::map(::std::iter::Iterator::zip(::std::iter::IntoIterator::into_iter(__tsr_dictionary.keys()), __tsr_dictionary.values()), |(key, __tsr_entry)| (key, {boxed})))) }}"
            ));
        }
        if ty.record_name().is_some() {
            let Some(JsonShape::Ref { id }) = shape else {
                return invalid("a boxed record needs its property order");
            };
            let function = self.box_record_function(*id, ty)?;
            return Ok(format!("self::{function}({value})"));
        }
        Ok(match ty {
            Scalar::F64 => format!("{module}::Value::Number({value})"),
            Scalar::Bool => format!("{module}::Value::Bool({value})"),
            Scalar::Text => format!("{module}::Value::Text({value})"),
            _ if ty == Scalar::dynamic() => value.to_owned(),
            _ if ty == Scalar::unit() => {
                format!("{{ let _: () = {value}; {module}::Value::{empty} }}")
            }
            // (Held as a caught one is: by its id.)
            _ if ty == Scalar::symbol() => format!(
                "{{ let __tsr_symbol = {value}; {module}::Value::Reason(::std::sync::Arc::new(self::__tsr_error::Error::primitive(self::__tsr_error::Primitive::Symbol(__tsr_symbol.id()), __tsr_symbol.text()))) }}"
            ),
            // The object itself (see `host_objects`).
            _ if ty == Scalar::date()
                || ty.class_name().is_some()
                || ty.view_name().is_some()
                || ty.func_signature().is_some() =>
            {
                if !self.host_types.contains(&ty.to_string()) {
                    return invalid(format!("a {ty} value cannot become a dynamic value"));
                }
                format!("{module}::Value::Host(::std::sync::Arc::new({value}))")
            }
            _ => {
                let item = format!("__tsr_box_{depth}");
                if let Some(inner_ty) = ty.defined() {
                    if let Some(innermost) = inner_ty.defined() {
                        let innermost_shape = match shape {
                            Some(JsonShape::Opt { v, .. }) => match &**v {
                                JsonShape::Opt { v, .. } => Some(&**v),
                                _ => None,
                            },
                            _ => None,
                        };
                        let defined =
                            self.boxed(&item, innermost, false, depth + 1, innermost_shape)?;
                        format!(
                            "match {value} {{ ::core::option::Option::Some(::core::option::Option::Some({item})) => {defined}, ::core::option::Option::Some(::core::option::Option::None) => {module}::Value::Null, ::core::option::Option::None => {module}::Value::Undefined }}"
                        )
                    } else {
                        let defined = self.boxed(&item, inner_ty, false, depth + 1, inner)?;
                        format!(
                            "match {value} {{ ::core::option::Option::Some({item}) => {defined}, ::core::option::Option::None => {module}::Value::{empty} }}"
                        )
                    }
                } else if let Some(members) = ty.union_members() {
                    let mut arms = Vec::new();
                    for (index, member) in members.into_iter().enumerate() {
                        let Some(variant) = ty.union_variant(member) else {
                            return invalid("unsupported union member");
                        };
                        let member_shape = match shape {
                            Some(JsonShape::Union { members, .. }) => members.get(index),
                            _ => None,
                        };
                        let boxed = self.boxed(&item, member, false, depth + 1, member_shape)?;
                        arms.push(format!(
                            "{}::{variant}({item}) => {boxed}",
                            super::union_path(ty)
                        ));
                    }
                    format!("match {value} {{ {} }}", arms.join(", "))
                } else if let Some(element) = ty.element() {
                    // (A copy of a borrowed array: of its elements.)
                    let items = match value.strip_suffix(".to_vec()") {
                        Some(place) if matches!(element, Scalar::F64 | Scalar::Bool) => {
                            format!("{place}.iter().copied()")
                        }
                        Some(place) => format!("{place}.iter().cloned()"),
                        None => format!("::std::iter::IntoIterator::into_iter({value})"),
                    };
                    if element == Scalar::dynamic() {
                        return Ok(format!("{module}::Value::array({items}.collect())"));
                    }
                    let map = match element {
                        Scalar::F64 => format!("{module}::Value::Number"),
                        Scalar::Bool => format!("{module}::Value::Bool"),
                        Scalar::Text => format!("{module}::Value::Text"),
                        _ => {
                            let boxed = self.boxed(&item, element, false, depth + 1, inner)?;
                            // A record boxes through its function: passed as itself.
                            match boxed.strip_suffix(&format!("({item})")) {
                                Some(function)
                                    if function.starts_with("self::__tsr_box_record_") =>
                                {
                                    function.to_owned()
                                }
                                _ => format!("|{item}| {boxed}"),
                            }
                        }
                    };
                    format!("{module}::Value::array({items}.map({map}).collect())")
                } else {
                    return invalid(format!("a {ty} value cannot become a dynamic value"));
                }
            }
        })
    }

    /// The function making a dynamic object of a record of the json table's entry `id`: its
    /// fields in the entry's order (generated once).
    fn box_record_function(&self, id: usize, ty: Scalar) -> Result<String> {
        let name = format!("__tsr_box_record_{id}");
        if self.box_functions.borrow().contains_key(&id) {
            return Ok(name);
        }
        let Some(JsonShape::Record {
            name: record,
            fields: order,
            ..
        }) = self.json_shapes.get(id)
        else {
            return invalid(format!("missing record shape {id}"));
        };
        if ty.record_name().as_ref() != Some(record) {
            return invalid(format!("record shape {record} over {ty}"));
        }
        self.box_functions.borrow_mut().insert(id, String::new());
        let Some(fields) = self.records.get(record.as_str()) else {
            return invalid(format!("unknown record {record}"));
        };
        let mut body = String::new();
        let ranked = order.iter().any(|item| item.rank.is_some());
        for item in order {
            let Some((field, rust)) = fields.iter().find(|(field, _)| field.name == item.field)
            else {
                return invalid(format!("unknown record field {}", item.field));
            };
            let key: Vec<u16> = item.field.encode_utf16().collect();
            let key = super::literals::owned_text(&key);
            let rank = if let Some(bit) = &item.rank {
                let Some((_, rust)) = fields
                    .iter()
                    .find(|(f, _)| f.name == *bit && f.ty == Scalar::F64)
                else {
                    return invalid(format!("unknown record rank {bit}"));
                };
                format!("__tsr_record.{rust}")
            } else {
                "-2.0_f64".to_owned()
            };
            let push = |boxed: String| {
                if ranked {
                    format!("__tsr_entries.push(({rank}, ({key}, {boxed})));")
                } else {
                    format!("__tsr_entries.push(({key}, {boxed}));")
                }
            };
            let place = format!("__tsr_record.{rust}");
            if let Some(bit) = &item.presence {
                let Some((presence, flag)) = fields.iter().find(|(f, _)| f.name == *bit) else {
                    return invalid(format!("missing presence field {bit}"));
                };
                let test = match presence.ty {
                    Scalar::F64 => format!("__tsr_record.{flag} >= 0.0"),
                    Scalar::Bool => format!("__tsr_record.{flag}"),
                    _ => return invalid(format!("invalid presence field {bit}")),
                };
                let boxed = self.boxed(&place, field.ty, false, 1, Some(&item.v))?;
                body.push_str(&format!("    if {test} {{ {} }}\n", push(boxed)));
                continue;
            }
            match &item.v {
                // An unset optional field is a missing property, unless the program never
                // leaves it missing.
                JsonShape::Opt { null: false, v } if !item.present => {
                    let Some(inner) = field.ty.defined() else {
                        return invalid("an optional field shape over a defined field");
                    };
                    let boxed = self.boxed("__tsr_field", inner, false, 1, Some(v))?;
                    body.push_str(&format!(
                        "    if let ::core::option::Option::Some(__tsr_field) = {place} {{ {} }}\n",
                        push(boxed)
                    ));
                }
                shape => {
                    let boxed = self.boxed(&place, field.ty, false, 1, Some(shape))?;
                    body.push_str(&format!("    {}\n", push(boxed)));
                }
            }
        }
        if ranked {
            body.push_str("    __tsr_entries.sort_by(|a,b| a.0.total_cmp(&b.0)); let __tsr_entries = __tsr_entries.into_iter().map(|(_, entry)| entry).collect();\n");
        }
        let function = format!(
            "\n#[allow(clippy::vec_init_then_push)]\nfn {name}(__tsr_record: {ty}) -> {MODULE}::Value {{\n    let mut __tsr_entries = ::std::vec::Vec::new();\n{body}    {MODULE}::Value::object(__tsr_entries)\n}}\n"
        );
        self.box_functions.borrow_mut().insert(id, function);
        Ok(name)
    }

    /// The static value of type `ty` a `dyn` value holds (TypeScript proved its kind; another
    /// kind panics). `null`: an optional target's `None` is `null`.
    fn unboxed(&self, value: &str, ty: Scalar, null: bool, classes: &[String]) -> Result<String> {
        let held = "__tsr_unbox";
        Ok(match ty {
            Scalar::F64 => format!("{value}.as_number()"),
            Scalar::Bool => format!("{value}.as_bool()"),
            Scalar::Text => format!("{value}.as_text()"),
            _ if ty == Scalar::date()
                || ty.class_name().is_some()
                || ty.func_signature().is_some() =>
            {
                // (Another class of the hierarchy is not what the program says it reads.)
                let mut tests = Vec::new();
                if let Some(root) = ty.class_name() {
                    for class in classes {
                        tests.push(format!(
                            "__tsr_object.with({})",
                            self.instance_test(&root, class)?
                        ));
                    }
                }
                if tests.is_empty() {
                    format!("{value}.as_host::<{ty}>()")
                } else {
                    let expected = classes.join(" or ");
                    format!(
                        "{{ let __tsr_object = {value}.as_host::<{ty}>(); ::core::assert!({}, \"expected an object of the class {expected}, got one of another class\"); __tsr_object }}",
                        tests.join(" || ")
                    )
                }
            }
            _ if ty == Scalar::dynamic() => value.to_owned(),
            // (The same Rust type holds a view of any kind.)
            _ if ty.view_name().is_some() => {
                let kind = ty.view_name().expect("a view type");
                format!("{value}.as_host::<{ty}>().expected({kind:?})")
            }
            // The elements move into the static array (see `into_items`).
            _ if ty.element().is_some() => {
                let element = ty.element().expect("an array type");
                let item = self.unboxed("item", element, false, classes)?;
                format!("{value}.into_items(None).into_iter().map(|item| {item}).collect::<{ty}>()")
            }
            _ if ty.record_name().is_some() => {
                let record = ty.record_name().expect("a record type");
                let Some(fields) = self.records.get(record.as_str()) else {
                    return invalid(format!("unknown record {record}"));
                };
                if fields
                    .iter()
                    .enumerate()
                    .any(|(index, (field, _))| field.name != format!("_{index}"))
                {
                    return invalid(format!("a dynamic value cannot become {ty}"));
                }
                let mut items = Vec::new();
                for (field, rust) in fields {
                    let item = self.unboxed(
                        "items.next().expect(\"a tuple element\")",
                        field.ty,
                        false,
                        classes,
                    )?;
                    items.push(format!("{rust}: {item}"));
                }
                format!(
                    "{{ let mut items = {value}.into_items(Some({})).into_iter(); {ty} {{ {} }} }}",
                    fields.len(),
                    items.join(", ")
                )
            }
            _ if ty == Scalar::unit() => format!(
                "{{ let {held} = {value}; ::core::assert!({held}.is_undefined(), \"expected undefined\"); }}"
            ),
            _ => {
                if let Some(inner) = ty.defined() {
                    if let Some(innermost) = inner.defined() {
                        let defined = self.unboxed(held, innermost, false, classes)?;
                        format!(
                            "{{ let {held} = {value}; if {held}.is_undefined() {{ ::core::option::Option::None }} else if {held}.is_null() {{ ::core::option::Option::Some(::core::option::Option::None) }} else {{ ::core::option::Option::Some(::core::option::Option::Some({defined})) }} }}"
                        )
                    } else {
                        let defined = self.unboxed(held, inner, false, classes)?;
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
                        let inner = self.unboxed(held, member, false, classes)?;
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
