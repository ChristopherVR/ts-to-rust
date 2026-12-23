//! `structuredClone` of a value that holds shared handles: every array and object reached is
//! copied once, so that a copy holds one array wherever its original does.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, WeakOp};
use crate::types::Scalar;

/// What a clone may copy: the names of the classes that stand for plain arrays and objects (not
/// for instances, which would lose their prototype), and whether arrays may have extras (see
/// native/src/gap_extras.rs).
struct Plain<'a> {
    classes: &'a [String],
    extras: bool,
}

impl Emitter<'_> {
    /// `structuredClone(value)`; `classes` are the classes that stand for plain values.
    pub(super) fn clone_call(
        &self,
        op: WeakOp,
        args: &[Expr],
        classes: &[String],
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let [value] = args else {
            return invalid("structuredClone takes one value");
        };
        if !self.holds_handle(self.expression_type(value, scope)?, 0)? {
            return self.structured_clone(args, scope);
        }
        let plain = Plain {
            classes,
            extras: op == WeakOp::GapClone,
        };
        let (from, ty) = if let Some((place, ty)) = self.place(value, scope)? {
            let borrowed = matches!(value, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
            (if borrowed { place } else { format!("&{place}") }, ty)
        } else {
            let value = self.expression(value, scope)?;
            (format!("&{}", value.rust), value.ty)
        };
        let made = self.clone_of(ty, "__tsr_from", &plain, 0)?;
        let result = ty;
        Ok((
            ty,
            format!(
                "{{ let __tsr_from = {from}; let mut __tsr_clones: ::std::collections::HashMap<usize, ::std::boxed::Box<dyn ::core::any::Any>> = ::std::collections::HashMap::new(); let _ = &mut __tsr_clones; let __tsr_copy: {result} = {made}; __tsr_copy }}"
            ),
        ))
    }

    /// Whether a value of the type holds a handle.
    fn holds_handle(&self, ty: Scalar, depth: usize) -> Result<bool> {
        if depth > 64 {
            return invalid(format!(
                "structuredClone cannot copy {ty}, which holds itself"
            ));
        }
        if ty.class_name().is_some() {
            return Ok(true);
        }
        if let Some(inner) = ty
            .defined()
            .or_else(|| ty.element())
            .or_else(|| ty.dict_value())
        {
            return self.holds_handle(inner, depth + 1);
        }
        if let Some(key) = ty.map_key() {
            return Ok(self.holds_handle(key, depth + 1)?
                || match ty.map_value() {
                    Some(value) => self.holds_handle(value, depth + 1)?,
                    None => false,
                });
        }
        if let Some(members) = ty.union_members() {
            for member in members {
                if self.holds_handle(member, depth + 1)? {
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        if let Some(fields) = ty
            .record_name()
            .and_then(|name| self.records.get(name.as_str()))
        {
            for (field, _) in fields {
                if self.holds_handle(field.ty, depth + 1)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// An owned copy of the value the reference `from` names.
    fn clone_of(&self, ty: Scalar, from: &str, plain: &Plain, depth: usize) -> Result<String> {
        if !self.holds_handle(ty, 0)? {
            if !self.clonable_value(ty) {
                return invalid(format!("structuredClone cannot copy {ty}"));
            }
            return Ok(format!("::std::borrow::ToOwned::to_owned({from})"));
        }
        if depth > 64 {
            return invalid(format!(
                "structuredClone cannot copy {ty}, which holds itself"
            ));
        }
        let next = format!("__tsr_part_{depth}");
        if let Some(inner) = ty.defined() {
            let made = self.clone_of(inner, &next, plain, depth + 1)?;
            return Ok(format!("{from}.as_ref().map(|{next}| {made})"));
        }
        if let Some(element) = ty.element() {
            let made = self.clone_of(element, &next, plain, depth + 1)?;
            return Ok(format!(
                "{from}.iter().map(|{next}| {made}).collect::<::std::vec::Vec<_>>()"
            ));
        }
        if let Some(fields) = ty
            .record_name()
            .and_then(|name| self.records.get(name.as_str()))
        {
            let mut text = format!("{{ let mut __tsr_record_{depth} = {from}.clone(); ");
            for (field, emitted) in fields {
                if self.holds_handle(field.ty, 0)? {
                    let made = self.clone_of(field.ty, &next, plain, depth + 1)?;
                    text += &format!(
                        "__tsr_record_{depth}.{emitted} = {{ let {next} = &{from}.{emitted}; {made} }}; "
                    );
                } else if !self.clonable_value(field.ty) {
                    return invalid(format!("structuredClone cannot copy {}", field.ty));
                }
            }
            return Ok(format!("{text}__tsr_record_{depth} }}"));
        }
        let Some(root) = ty
            .class_name()
            .filter(|root| plain.classes.iter().any(|class| class == root))
        else {
            return invalid(format!("structuredClone cannot copy {ty}"));
        };
        let mut reads = String::new();
        let mut values = Vec::new();
        for (at, (field, emitted)) in self.classes[root.as_str()].chain.iter().enumerate() {
            let held = format!("__tsr_held_{depth}_{at}");
            reads += &format!(
                "let {held} = __tsr_handle_{depth}.with(|o| ::std::borrow::ToOwned::to_owned(o.ref_{emitted}())); "
            );
            let part = format!("__tsr_part_{depth}");
            let made = self.clone_of(field.ty, &part, plain, depth + 1)?;
            values.push(format!("{emitted}: {{ let {part} = &{held}; {made} }}"));
        }
        let mut extras = String::new();
        if plain.extras
            && let Ok((items, ..)) = self.class_field(&root, "items")
            && let Some(element) = items
                .element()
                .filter(|element| element.defined().is_some())
        {
            let made = self.clone_of(element, &next, plain, depth + 1)?;
            extras = format!(
                "let __tsr_extras_{depth} = self::__tsr_gaps::extras::<{ty}, {element}>(&__tsr_handle_{depth}); for (__tsr_key, {next}) in &__tsr_extras_{depth}.props {{ let __tsr_value = {made}; self::__tsr_gaps::put::<{ty}, {element}>(&__tsr_made_{depth}, *__tsr_key, __tsr_value); }} for &__tsr_at in &__tsr_extras_{depth}.stored {{ self::__tsr_gaps::mark::<{ty}, {element}>(&__tsr_made_{depth}, __tsr_at as f64); }} "
            );
        }
        Ok(format!(
            "{{ let __tsr_handle_{depth}: {root} = {from}.clone(); let __tsr_known_{depth} = __tsr_clones.get(&__tsr_handle_{depth}.address()).and_then(|known| known.downcast_ref::<{root}>()).cloned(); if let ::core::option::Option::Some(__tsr_known) = __tsr_known_{depth} {{ __tsr_known }} else {{ {reads}let __tsr_made_{depth}: {root} = self::__tsr_object::Handle::new({root}TsrObject::{root} {{ {} }}); {extras}__tsr_clones.insert(__tsr_handle_{depth}.address(), ::std::boxed::Box::new(__tsr_made_{depth}.clone())); __tsr_made_{depth} }} }}",
            values.join(", ")
        ))
    }
}
