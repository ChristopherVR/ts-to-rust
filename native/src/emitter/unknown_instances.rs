//! Class instances held by `dyn` values (src/unknown-instances.mjs): the reason value of a thrown
//! object, which keeps the object itself.

use super::{Emitter, Result, invalid};
use crate::ir::DynOp;
use crate::types::Scalar;

impl Emitter<'_> {
    /// `value instanceof C`, `value instanceof Error` and the object of `value`, a `dyn` place.
    pub(super) fn dyn_instance(
        &self,
        op: DynOp,
        value: &str,
        ty: Option<Scalar>,
        name: Option<&str>,
    ) -> Result<(Scalar, String)> {
        let module = self.dyn_runtime();
        let held = |test: &str| {
            format!("::core::matches!(&{value}, {module}::Value::Reason(reason) if {test})")
        };
        if op == DynOp::IsError {
            let test = match name {
                Some("Error") => "reason.reason().is_none()".to_owned(),
                Some(builtin) => {
                    let units = builtin.encode_utf16().collect::<Vec<_>>();
                    format!(
                        "reason.reason().is_none() && reason.is_builtin() && reason.name == {units:?}"
                    )
                }
                None => return invalid("instanceof needs a constructor"),
            };
            return Ok((Scalar::Bool, held(&test)));
        }
        let class = match (op, name, ty) {
            (DynOp::IsInstance, Some(name), _) => name.to_owned(),
            (DynOp::AsInstance, _, Some(ty)) => match ty.class_name() {
                Some(class) => class,
                None => return invalid("a dynamic value's object must have a class type"),
            },
            _ => return invalid("expected a class instance operation"),
        };
        let Some(info) = self.classes.get(class.as_str()) else {
            return invalid(format!("unknown class {class}"));
        };
        let root = info.root.clone();
        // An error holds its object as its thrown value, another object apart from it.
        let object = if self
            .classes
            .get(root.as_str())
            .is_some_and(|root| root.error)
        {
            format!("reason.value.as_deref().and_then(|value| value.downcast_ref::<{root}>())")
        } else {
            format!("reason.instance_object::<{root}>()")
        };
        if op == DynOp::IsInstance {
            let test = self.instance_test(&root, &class)?;
            return Ok((
                Scalar::Bool,
                held(&format!(
                    "{object}.is_some_and(|object| object.with({test}))"
                )),
            ));
        }
        Ok((
            ty.unwrap_or_else(Scalar::dynamic),
            format!(
                "(match &{value} {{ {module}::Value::Reason(reason) => {object}.cloned(), _ => ::core::option::Option::None }}).expect(\"the value is an instance of the class TypeScript narrowed it to\")"
            ),
        ))
    }
}
