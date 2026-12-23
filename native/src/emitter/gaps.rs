//! Arrays written at any index (src/gap-arrays.mjs): what they hold beside their elements (the
//! runtime is native/src/gap_extras.rs, embedded as `__tsr_gaps`).

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, InspectShape, WeakOp};
use crate::types::Scalar;

const MODULE: &str = "self::__tsr_gaps";

impl Emitter<'_> {
    /// The element type of an array held by a shared handle, an `Option`.
    fn gap_element(&self, array: Scalar) -> Result<Scalar> {
        let Some(root) = array.class_name() else {
            return invalid(format!("an array with extras must be shared, got {array}"));
        };
        let (items, ..) = self.class_field(&root, "items")?;
        match items
            .element()
            .filter(|element| element.defined().is_some())
        {
            Some(element) => Ok(element),
            None => invalid(format!(
                "an array with extras has optional elements, got {items}"
            )),
        }
    }

    /// An operation on the extras of the array the first argument names.
    pub(super) fn gap_call(
        &self,
        op: WeakOp,
        args: &[Expr],
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let Some((array, rest)) = args.split_first() else {
            return invalid("an operation on the extras of an array needs the array");
        };
        let ty = self.expression_type(array, scope)?;
        let element = self.gap_element(ty)?;
        let array = self.record_borrow(array, scope)?;
        let types = format!("::<{ty}, {element}>");
        let key = || -> Result<String> {
            match rest.first() {
                Some(key) => self
                    .owned_value(key, scope)?
                    .expect(Scalar::F64, "array key"),
                None => invalid("an operation on the extras of an array needs a key"),
            }
        };
        let keyed = |name: &str| {
            Ok::<_, crate::CompileError>(format!("{MODULE}::{name}{types}({array}, {})", key()?))
        };
        Ok(match op {
            WeakOp::GapPut => {
                let Some(value) = rest.get(1) else {
                    return invalid("setting a property of an array needs a value");
                };
                let value = self
                    .owned_value(value, scope)?
                    .expect(element, "array property")?;
                (
                    Scalar::Void,
                    format!("{MODULE}::put{types}({array}, {}, {value})", key()?),
                )
            }
            WeakOp::GapRead => (element, format!("{}.flatten()", keyed("read")?)),
            WeakOp::GapDrop => (Scalar::Void, keyed("drop_key")?),
            WeakOp::GapMark => (Scalar::Void, keyed("mark")?),
            WeakOp::GapUnmark => (Scalar::Void, keyed("unmark")?),
            WeakOp::GapMarked => (Scalar::Bool, keyed("marked")?),
            WeakOp::GapKeys | WeakOp::GapMarks => {
                let Some(numbers) = Scalar::array(Scalar::F64) else {
                    return invalid("arrays of numbers are unsupported");
                };
                let name = if op == WeakOp::GapKeys {
                    "keys"
                } else {
                    "marks"
                };
                (numbers, format!("{MODULE}::{name}{types}({array})"))
            }
            _ => return invalid("not an operation on the extras of an array"),
        })
    }

    /// The `Value` of an array with extras: its stored `undefined` elements, gaps and properties.
    pub(super) fn inspect_gaps(
        &self,
        shape: &InspectShape,
        ty: Scalar,
        var: &str,
        depth: usize,
    ) -> Result<String> {
        let InspectShape::Array { v } = shape else {
            return invalid("an inspected array with extras needs the shape of its elements");
        };
        let InspectShape::Hole { v } = v.as_ref() else {
            return invalid("an inspected array with extras holds gaps");
        };
        let element = self.gap_element(ty)?;
        let Some(inner) = element.defined() else {
            return invalid("an inspected array with extras holds optional elements");
        };
        let Some(root) = ty.class_name() else {
            return invalid("an inspected array with extras must be shared");
        };
        let (_, rust, _) = self.class_field(&root, "items")?;
        let next = format!("__tsr_inspect_{}", depth + 1);
        let built = self.inspect_build(v, inner, &next, depth + 1)?;
        let view = Self::inspect_view(inner);
        let value = "self::__tsr_host_console::Value";
        let some = format!(
            "::core::option::Option::Some({next}) => {{ let {next}: &{view} = {next}; {built} }}"
        );
        Ok(format!(
            "{{ let __tsr_extras_{depth} = {MODULE}::extras::<{ty}, {element}>({var}); let __tsr_items_{depth} = {var}.with(|o| o.ref_{rust}().clone()); let mut __tsr_built_{depth} = ::std::vec::Vec::new(); for (__tsr_at_{depth}, __tsr_item) in __tsr_items_{depth}.iter().enumerate() {{ let __tsr_shown = match __tsr_item {{ {some} ::core::option::Option::None => if __tsr_extras_{depth}.stored.contains(&__tsr_at_{depth}) {{ {value}::Undefined }} else {{ {value}::Hole }} }}; __tsr_built_{depth}.push(__tsr_shown); }} for (__tsr_key_{depth}, __tsr_item) in &__tsr_extras_{depth}.props {{ let __tsr_shown = match __tsr_item {{ {some} ::core::option::Option::None => {value}::Undefined }}; __tsr_built_{depth}.push({value}::Keyed(self::__tsr_int_ops::number_text(*__tsr_key_{depth}), ::std::boxed::Box::new(__tsr_shown))); }} {value}::Array(__tsr_built_{depth}) }}"
        ))
    }
}
