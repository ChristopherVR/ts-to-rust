//! `WeakMap`, `WeakSet`, `WeakRef` and `FinalizationRegistry` (the runtime is
//! native/src/weak.rs, embedded as `__tsr_weak`).

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, WeakOp};
use crate::types::Scalar;

const MAP_ERROR: &str = "Invalid value used as weak map key";
const SET_ERROR: &str = "Invalid value used in weak set";

impl Emitter<'_> {
    fn check_weak_symbol(&self, key: Scalar, name: &str, message: &str) -> String {
        if key == Scalar::dynamic() {
            // A primitive held by a dynamic value.
            return self.weak_type_error(
                &format!("self::__tsr_weak::Target::registered({name}).is_some()"),
                &format!("{message:?}.encode_utf16().collect::<::std::vec::Vec<_>>()"),
            );
        }
        if key != Scalar::symbol() && key != Scalar::mixed_key() {
            return String::new();
        }
        self.weak_type_error(
            &format!("{name}.key().is_some()"),
            &format!("{message:?}.encode_utf16().collect::<::std::vec::Vec<_>>()"),
        )
    }

    /// The type whose values a key is checked for: a collection of `object` also takes dynamic
    /// values, which can hold primitives.
    fn weak_key_type(&self, arg: &Expr, key: Scalar, scope: &Scopes) -> Result<Scalar> {
        if key.is_weak_object() {
            self.expression_type(arg, scope)
        } else {
            Ok(key)
        }
    }

    fn weak_type_error(&self, condition: &str, message: &str) -> String {
        let reject = if self.current_fallible.get() || self.catching() {
            self.throw_statement(&format!(
                "::core::result::Result::Err(self::__tsr_error::Error::new(\"TypeError\", {message}))"
            ))
        } else {
            format!(
                "::std::panic!(\"TypeError: {{}}\", ::std::string::String::from_utf16_lossy(&{message}));"
            )
        };
        format!("if {condition} {{ {reject} }}\n")
    }

    fn check_weak_token(&self, ty: Scalar, token: &str) -> String {
        if ty != Scalar::symbol() && ty != Scalar::mixed_key() {
            return String::new();
        }
        self.weak_type_error(
            &format!("{token}.key().is_some()"),
            &format!("\"Invalid unregisterToken ('Symbol(\".encode_utf16().chain({token}.key().unwrap_or_default()).chain(\")')\".encode_utf16()).collect::<::std::vec::Vec<_>>()"),
        )
    }

    /// A weak collection or reference operation: its type and Rust expression.
    pub(super) fn weak_call(
        &self,
        op: WeakOp,
        args: &[Expr],
        ty: Option<Scalar>,
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let module = "self::__tsr_weak";
        let arity = match op {
            // `new WeakMap([[k, v], ..])` and `new WeakSet([k, ..])`: the entries, flattened.
            WeakOp::New => 0..=usize::MAX,
            WeakOp::NewFrom => 1..=1,
            WeakOp::NewRef
            | WeakOp::NewRegistry
            | WeakOp::Deref
            | WeakOp::ToKey
            | WeakOp::KeyType => 1..=1,
            WeakOp::Get | WeakOp::Has | WeakOp::Add | WeakOp::Delete | WeakOp::Unregister => 2..=2,
            WeakOp::Set => 3..=3,
            WeakOp::GapPut
            | WeakOp::GapRead
            | WeakOp::GapDrop
            | WeakOp::GapKeys
            | WeakOp::GapMark
            | WeakOp::GapUnmark
            | WeakOp::GapMarked
            | WeakOp::GapMarks => return self.gap_call(op, args, scope),
            WeakOp::Clone | WeakOp::GapClone | WeakOp::TreeClone => {
                return invalid("structuredClone is not a weak operation");
            }
            WeakOp::Register => 3..=4,
        };
        if !arity.contains(&args.len()) {
            return invalid(format!(
                "wrong number of arguments for weak operation {op:?}"
            ));
        }
        // A constructor names the type it makes; a method reads its receiver's.
        let made = match op {
            WeakOp::New | WeakOp::NewFrom | WeakOp::NewRef | WeakOp::NewRegistry => {
                let Some(ty) = ty else {
                    return invalid("a weak constructor needs its type");
                };
                self.check_type(ty, &mut Vec::new())?;
                Some(ty)
            }
            _ => None,
        };
        let receiver = || -> Result<(String, Scalar, &'static str, Scalar, Option<Scalar>)> {
            let (rust, ty) = self.receiver(&args[0], scope)?;
            let Some((kind, key, value)) = ty.weak_parts() else {
                return invalid(format!("expected a weak collection or reference, got {ty}"));
            };
            Ok((rust, ty, kind, key, value))
        };
        // An object argument, borrowed: a key, a target or an unregister token.
        let object = |arg: &Expr, expected: Option<Scalar>| -> Result<String> {
            let ty = self.expression_type(arg, scope)?;
            if (ty == Scalar::symbol() || ty == Scalar::mixed_key())
                && expected.is_none_or(|key| key == ty)
            {
                return self.record_borrow(arg, scope);
            }
            // `object` (a `WeakMap<object, V>` key) takes any object with identity.
            let any = expected.is_none_or(Scalar::is_weak_object);
            if expected.is_some_and(|expected| expected != ty && !any)
                || !(ty.is_class()
                    || ty.record_name().is_some()
                    || ty == Scalar::dynamic() && expected.is_some())
            {
                return invalid(format!("a weak key or target must be an object, got {ty}"));
            }
            let borrowed = self.record_borrow(arg, scope)?;
            if let Expr::Variable { name } = arg
                && scope.get(name).is_none()
                && matches!(
                    self.globals.get(name.as_str()),
                    Some(super::Global::Constant(_))
                )
            {
                return Ok(format!("&*{}", borrowed.trim_start_matches('&')));
            }
            Ok(borrowed)
        };
        Ok(match op {
            WeakOp::ToKey => {
                // (A dynamic value is a key by the object it holds.)
                let dynamic = self.expression_type(&args[0], scope)? == Scalar::dynamic();
                let value = object(&args[0], dynamic.then(Scalar::dynamic))?;
                (Scalar::mixed_key(), format!("{module}::Key::new({value})"))
            }
            WeakOp::KeyType => {
                let (rust, ty) = self.receiver(&args[0], scope)?;
                if ty == Scalar::mixed_key() {
                    (Scalar::Text, format!("{rust}.type_of()"))
                } else if ty.defined() == Some(Scalar::mixed_key()) {
                    (
                        Scalar::Text,
                        format!(
                            "{rust}.as_ref().map_or_else(|| \"undefined\".encode_utf16().collect(), {module}::Key::type_of)"
                        ),
                    )
                } else {
                    return invalid("key type requires a mixed weak key");
                }
            }
            WeakOp::New => {
                let ty = made.expect("a constructor's type");
                let (map, key, value) = match ty.weak_parts() {
                    Some(("weakmap", key, value)) => (true, key, value),
                    Some(("weakset", key, _)) => (false, key, None),
                    _ => return invalid(format!("new needs a WeakMap or WeakSet type, got {ty}")),
                };
                if args.is_empty() {
                    return Ok((ty, format!("<{ty}>::new()")));
                }
                if map && !args.len().is_multiple_of(2) {
                    return invalid("new WeakMap entries come in key and value pairs");
                }
                // The entries are evaluated first (they are an array literal), then added in order.
                let mut parts = String::from("{ ");
                let mut adds = String::new();
                let collection = self.fresh_local_name("__tsr_weak", scope);
                for (index, arg) in args.iter().enumerate() {
                    let name = self.fresh_local_name(&format!("__tsr_entry{index}"), scope);
                    let rust = if map && index % 2 == 1 {
                        let value = value.expect("a map's value type");
                        self.owned_value(arg, scope)?
                            .expect(value, "WeakMap value")?
                    } else {
                        object(arg, Some(key))?
                    };
                    parts.push_str(&format!("let {name} = {rust}; "));
                    if !map || index % 2 == 0 {
                        adds.push_str(&self.check_weak_symbol(
                            self.weak_key_type(arg, key, scope)?,
                            &name,
                            if map { MAP_ERROR } else { SET_ERROR },
                        ));
                    }
                    if !map {
                        adds.push_str(&format!("{collection}.add({name}); "));
                    } else if index % 2 == 0 {
                        adds.push_str(&format!("{collection}.set({name}, "));
                    } else {
                        adds.push_str(&format!("{name}); "));
                    }
                }
                parts.push_str(&format!(
                    "let {collection} = <{ty}>::new(); {adds}{collection} }}"
                ));
                (ty, parts)
            }
            // `new WeakSet(array)` and `new WeakMap(pairs)`: each entry is added in order.
            WeakOp::NewFrom => {
                let ty = made.expect("a constructor's type");
                let Some((kind @ ("weakmap" | "weakset"), _, _)) = ty.weak_parts() else {
                    return invalid(format!("new needs a WeakMap or WeakSet type, got {ty}"));
                };
                let array = self.expression_type(&args[0], scope)?;
                let Some(element) = array.element() else {
                    return invalid("weak collection entries come in an array");
                };
                let values = if super::is_fresh(&args[0]) {
                    self.expression(&args[0], scope)?.rust
                } else {
                    format!("{}.to_vec()", self.array_view(&args[0], scope)?)
                };
                let add = if kind == "weakmap" {
                    let (_, key) = self.field(element, "_0")?;
                    let (_, value) = self.field(element, "_1")?;
                    format!("entries.set(&entry.{key}, entry.{value});")
                } else {
                    "entries.add(&entry);".to_owned()
                };
                (
                    ty,
                    format!(
                        "{{ let entries = <{ty}>::new(); for entry in {values} {{ {add} }} entries }}"
                    ),
                )
            }
            WeakOp::NewRef => {
                let ty = made.expect("a constructor's type");
                let Some(("weakref", key, _)) = ty.weak_parts() else {
                    return invalid(format!("new WeakRef needs a WeakRef type, got {ty}"));
                };
                let target = object(&args[0], Some(key))?;
                let name = self.fresh_local_name("__tsr_target", scope);
                let check = self.check_weak_symbol(key, &name, "WeakRef: invalid target");
                (
                    ty,
                    format!("{{ let {name} = {target}; {check}<{ty}>::new({name}) }}"),
                )
            }
            WeakOp::NewRegistry => {
                let ty = made.expect("a constructor's type");
                let Some(("finreg", held, _)) = ty.weak_parts() else {
                    return invalid(format!(
                        "new FinalizationRegistry needs a registry type, got {ty}"
                    ));
                };
                let callback = self.owned_value(&args[0], scope)?;
                match callback.ty.func_signature() {
                    Some((params, Scalar::Void)) if params == [held] => {}
                    _ => {
                        return invalid(format!(
                            "a FinalizationRegistry cleanup must be a function value of {held}"
                        ));
                    }
                }
                // The cleanup runs as a host task: an exception it throws is uncaught.
                let cleanup = self.fresh_local_name("__tsr_cleanup", scope);
                // A handle is lent to the callback.
                let passed = if held.is_class() || held.record_name().is_some() {
                    "&held"
                } else {
                    "held"
                };
                (
                    ty,
                    format!(
                        "{{ let {cleanup} = {}; {module}::Registry::new(move |held| {{ let {cleanup} = &{cleanup}; if let ::core::result::Result::Err(error) = ({cleanup}.0)({passed}) {{ ::std::panic!(\"Uncaught {{error}}\") }} }}) }}",
                        callback.rust
                    ),
                )
            }
            WeakOp::Get => {
                let (rust, _, kind, key, value) = receiver()?;
                let (Some(value), "weakmap") = (value, kind) else {
                    return invalid("get needs a WeakMap");
                };
                let Some(result) = Scalar::optional(value).filter(|_| value.defined().is_none())
                else {
                    // A stored `undefined` and a missing key both read as `undefined`.
                    return Ok((
                        value,
                        format!("{rust}.get({}).flatten()", object(&args[1], Some(key))?),
                    ));
                };
                (
                    result,
                    format!("{rust}.get({})", object(&args[1], Some(key))?),
                )
            }
            WeakOp::Has | WeakOp::Delete => {
                let (rust, _, kind, key, _) = receiver()?;
                if !matches!(kind, "weakmap" | "weakset") {
                    return invalid("has and delete need a WeakMap or a WeakSet");
                }
                let method = if op == WeakOp::Has { "has" } else { "delete" };
                (
                    Scalar::Bool,
                    format!("{rust}.{method}({})", object(&args[1], Some(key))?),
                )
            }
            WeakOp::Set => {
                let (rust, recv_ty, kind, key, value) = receiver()?;
                let (Some(value), "weakmap") = (value, kind) else {
                    return invalid("set needs a WeakMap");
                };
                // The key and value are evaluated before the map is changed.
                let key_value = object(&args[1], Some(key))?;
                let stored = self
                    .owned_value(&args[2], scope)?
                    .expect(value, "WeakMap value")?;
                let key_name = self.fresh_local_name("__tsr_key", scope);
                let held = self.fresh_local_name("__tsr_value", scope);
                let map = self.fresh_local_name("__tsr_weak", scope);
                let checked = self.weak_key_type(&args[1], key, scope)?;
                let check = self.check_weak_symbol(checked, &key_name, MAP_ERROR);
                (
                    recv_ty,
                    format!(
                        "{{ let {map} = ({rust}).clone(); let {key_name} = {key_value}; let {held} = {stored}; {check}{map}.set({key_name}, {held}); {map} }}"
                    ),
                )
            }
            WeakOp::Add => {
                let (rust, recv_ty, kind, key, _) = receiver()?;
                if kind != "weakset" {
                    return invalid("add needs a WeakSet");
                }
                let name = self.fresh_local_name("__tsr_key", scope);
                let set = self.fresh_local_name("__tsr_weak", scope);
                let value = object(&args[1], Some(key))?;
                let checked = self.weak_key_type(&args[1], key, scope)?;
                let check = self.check_weak_symbol(checked, &name, SET_ERROR);
                (
                    recv_ty,
                    format!(
                        "{{ let {set} = ({rust}).clone(); let {name} = {value}; {check}{set}.add({name}); {set} }}"
                    ),
                )
            }
            WeakOp::Deref => {
                let (rust, _, kind, key, _) = receiver()?;
                if kind != "weakref" {
                    return invalid("deref needs a WeakRef");
                }
                let Some(result) = Scalar::optional(key) else {
                    return invalid(format!("a WeakRef target cannot be {key}"));
                };
                (result, format!("{rust}.deref()"))
            }
            WeakOp::Register => {
                let (rust, _, kind, held_ty, _) = receiver()?;
                if kind != "finreg" {
                    return invalid("register needs a FinalizationRegistry");
                }
                let target = object(&args[1], None)?;
                let held = self
                    .owned_value(&args[2], scope)?
                    .expect(held_ty, "held value")?;
                let target_name = self.fresh_local_name("__tsr_target", scope);
                let name = self.fresh_local_name("__tsr_held", scope);
                let registry = self.fresh_local_name("__tsr_registry", scope);
                let target_ty = self.expression_type(&args[1], scope)?;
                let mut check = self.check_weak_symbol(
                    target_ty,
                    &target_name,
                    "FinalizationRegistry.prototype.register: invalid target",
                );
                let held_inner = held_ty.defined().unwrap_or(held_ty);
                if held_inner == Scalar::mixed_key()
                    || (target_ty == Scalar::symbol() || target_ty == Scalar::mixed_key())
                        && (held_inner == Scalar::symbol() || held_inner.is_class())
                {
                    let address = format!("{module}::Target::address");
                    let same = if held_ty == held_inner {
                        format!("{address}({target_name}) == {address}(&{name})")
                    } else {
                        format!(
                            "::core::option::Option::Some({address}({target_name})) == {name}.as_ref().map({address})"
                        )
                    };
                    check.push_str(&self.weak_type_error(
                        &same,
                        "\"FinalizationRegistry.prototype.register: target and holdings must not be same\".encode_utf16().collect::<::std::vec::Vec<_>>()",
                    ));
                }
                let call = match args.get(3) {
                    Some(token) => {
                        let key = self.fresh_local_name("__tsr_token", scope);
                        let value = object(token, None)?;
                        let valid =
                            self.check_weak_token(self.expression_type(token, scope)?, &key);
                        format!(
                            "let {key} = {value}; {check}{valid}{registry}.register_token({target_name}, {name}, {key})"
                        )
                    }
                    None => format!("{check}{registry}.register({target_name}, {name})"),
                };
                (
                    Scalar::Void,
                    format!(
                        "{{ let {registry} = &{rust}; let {target_name} = {target}; let {name} = {held}; {call} }}"
                    ),
                )
            }
            WeakOp::Unregister => {
                let (rust, _, kind, ..) = receiver()?;
                if kind != "finreg" {
                    return invalid("unregister needs a FinalizationRegistry");
                }
                let registry = self.fresh_local_name("__tsr_registry", scope);
                let token = self.fresh_local_name("__tsr_token", scope);
                let value = object(&args[1], None)?;
                let check = self.check_weak_token(self.expression_type(&args[1], scope)?, &token);
                (
                    Scalar::Bool,
                    format!(
                        "{{ let {registry} = &{rust}; let {token} = {value}; {check}{registry}.unregister({token}) }}"
                    ),
                )
            }
            WeakOp::GapPut
            | WeakOp::GapRead
            | WeakOp::GapDrop
            | WeakOp::GapKeys
            | WeakOp::GapMark
            | WeakOp::GapUnmark
            | WeakOp::GapMarked
            | WeakOp::GapMarks
            | WeakOp::Clone
            | WeakOp::TreeClone
            | WeakOp::GapClone => unreachable!("lowered by gap_call or clone_call"),
        })
    }
}
