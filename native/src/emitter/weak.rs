//! `WeakMap`, `WeakSet`, `WeakRef` and `FinalizationRegistry` (the runtime is
//! native/src/weak.rs, embedded as `__tsr_weak`).

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, WeakOp};
use crate::types::Scalar;

impl Emitter<'_> {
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
            WeakOp::New => 0..=0,
            WeakOp::NewRef | WeakOp::NewRegistry | WeakOp::Deref => 1..=1,
            WeakOp::Get | WeakOp::Has | WeakOp::Add | WeakOp::Delete | WeakOp::Unregister => 2..=2,
            WeakOp::Set => 3..=3,
            WeakOp::Register => 3..=4,
        };
        if !arity.contains(&args.len()) {
            return invalid(format!(
                "wrong number of arguments for weak operation {op:?}"
            ));
        }
        // A constructor names the type it makes; a method reads its receiver's.
        let made = match op {
            WeakOp::New | WeakOp::NewRef | WeakOp::NewRegistry => {
                let Some(ty) = ty else {
                    return invalid("a weak constructor needs its type");
                };
                self.check_type(ty, &mut Vec::new())?;
                Some(ty)
            }
            _ => None,
        };
        let receiver = || -> Result<(String, &'static str, Scalar, Option<Scalar>)> {
            let (rust, ty) = self.receiver(&args[0], scope)?;
            let Some((kind, key, value)) = ty.weak_parts() else {
                return invalid(format!("expected a weak collection or reference, got {ty}"));
            };
            Ok((rust, kind, key, value))
        };
        // An object argument, borrowed: a key, a target or an unregister token.
        let object = |arg: &Expr, expected: Option<Scalar>| -> Result<String> {
            let ty = self.expression_type(arg, scope)?;
            if expected.is_some_and(|expected| expected != ty)
                || !(ty.is_class() || ty.record_name().is_some())
            {
                return invalid(format!("a weak key or target must be an object, got {ty}"));
            }
            self.record_borrow(arg, scope)
        };
        Ok(match op {
            WeakOp::New => {
                let ty = made.expect("a constructor's type");
                match ty.weak_parts() {
                    Some(("weakmap" | "weakset", ..)) => (ty, format!("<{ty}>::new()")),
                    _ => return invalid(format!("new needs a WeakMap or WeakSet type, got {ty}")),
                }
            }
            WeakOp::NewRef => {
                let ty = made.expect("a constructor's type");
                let Some(("weakref", key, _)) = ty.weak_parts() else {
                    return invalid(format!("new WeakRef needs a WeakRef type, got {ty}"));
                };
                (ty, format!("<{ty}>::new({})", object(&args[0], Some(key))?))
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
                (
                    ty,
                    format!(
                        "{{ let {cleanup} = {}; {module}::Registry::new(move |held| if let ::core::result::Result::Err(error) = ({cleanup}.0)(held) {{ ::std::panic!(\"Uncaught {{error}}\") }}) }}",
                        callback.rust
                    ),
                )
            }
            WeakOp::Get => {
                let (rust, kind, key, value) = receiver()?;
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
                let (rust, kind, key, _) = receiver()?;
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
                let (rust, kind, key, value) = receiver()?;
                let (Some(value), "weakmap") = (value, kind) else {
                    return invalid("set needs a WeakMap");
                };
                // The key and value are evaluated before the map is changed.
                let key = object(&args[1], Some(key))?;
                let stored = self
                    .owned_value(&args[2], scope)?
                    .expect(value, "WeakMap value")?;
                let key_name = self.fresh_local_name("__tsr_key", scope);
                let held = self.fresh_local_name("__tsr_value", scope);
                (
                    Scalar::Void,
                    format!(
                        "{{ let {key_name} = {key}; let {held} = {stored}; {rust}.set({key_name}, {held}) }}"
                    ),
                )
            }
            WeakOp::Add => {
                let (rust, kind, key, _) = receiver()?;
                if kind != "weakset" {
                    return invalid("add needs a WeakSet");
                }
                (
                    Scalar::Void,
                    format!("{rust}.add({})", object(&args[1], Some(key))?),
                )
            }
            WeakOp::Deref => {
                let (rust, kind, key, _) = receiver()?;
                if kind != "weakref" {
                    return invalid("deref needs a WeakRef");
                }
                let Some(result) = Scalar::optional(key) else {
                    return invalid(format!("a WeakRef target cannot be {key}"));
                };
                (result, format!("{rust}.deref()"))
            }
            WeakOp::Register => {
                let (rust, kind, held_ty, _) = receiver()?;
                if kind != "finreg" {
                    return invalid("register needs a FinalizationRegistry");
                }
                let target = object(&args[1], None)?;
                let held = self
                    .owned_value(&args[2], scope)?
                    .expect(held_ty, "held value")?;
                let target_name = self.fresh_local_name("__tsr_target", scope);
                let name = self.fresh_local_name("__tsr_held", scope);
                let call = match args.get(3) {
                    Some(token) => format!(
                        "{rust}.register_token({target_name}, {name}, {})",
                        object(token, None)?
                    ),
                    None => format!("{rust}.register({target_name}, {name})"),
                };
                (
                    Scalar::Void,
                    format!("{{ let {target_name} = {target}; let {name} = {held}; {call} }}"),
                )
            }
            WeakOp::Unregister => {
                let (rust, kind, ..) = receiver()?;
                if kind != "finreg" {
                    return invalid("unregister needs a FinalizationRegistry");
                }
                (
                    Scalar::Bool,
                    format!("{rust}.unregister({})", object(&args[1], None)?),
                )
            }
        })
    }
}
