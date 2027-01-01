//! `JSON.stringify` of class instances: one generated function per hierarchy writes the own
//! fields of the object's concrete class, or what its `toJSON` method returns. Each field is
//! read just before it is written, so no lock is held while a value that may hold the object
//! again is written.

use super::json::json_quote_units;
use super::{Emitter, Global, Result, invalid};
use crate::ir::{JsonClass, JsonShape, Scalar};

impl Emitter<'_> {
    pub(super) fn json_instance_function(
        &self,
        id: usize,
        ty: Scalar,
        root: &str,
        classes: &[JsonClass],
        cyclic: bool,
    ) -> Result<String> {
        let name = format!("__tsr_json_record_{id}");
        if ty.class_name().as_deref() != Some(root) || ty.record_name().is_some() {
            return invalid(format!("JSON class shape {root} over {ty}"));
        }
        self.json_functions.borrow_mut().insert(id, String::new());
        let variants = self.variants(root);
        let mut arms = Vec::new();
        for variant in &variants {
            let Some(class) = classes.iter().find(|class| class.class == *variant) else {
                return invalid(format!("JSON shape without the class {variant}"));
            };
            arms.push((
                format!("{root}TsrObject::{variant} {{ .. }}"),
                class,
                self.json_instance_body(root, class)?,
            ));
        }
        let mut body = String::new();
        // Objects of the classes: the message of a circular structure names the constructor.
        let choose = |value: &dyn Fn(usize) -> String| {
            if arms.len() == 1 {
                return value(0);
            }
            let chosen: Vec<String> = arms
                .iter()
                .enumerate()
                .map(|(index, (pattern, _, _))| format!("{pattern} => {},", value(index)))
                .collect();
            format!(
                "__tsr_json_0.with(|__tsr_o| match __tsr_o {{ {} }})",
                chosen.join(" ")
            )
        };
        if cyclic {
            let label = choose(&|index| format!("{:?}", arms[index].1.label));
            body.push_str(&format!(
                "let ::core::option::Option::Some(__tsr_json_open) = self::__tsr_object::JsonOpen::new(__tsr_json_0.address(), {label}) else {{ return; }}; "
            ));
        }
        match arms.as_slice() {
            [] => body.push_str("::core::unreachable!(); "),
            [(_, _, only)] => body.push_str(only),
            _ => {
                body.push_str(&format!(
                    "match {} {{ ",
                    choose(&|index| format!("{index}usize"))
                ));
                for (index, (_, _, arm)) in arms.iter().enumerate() {
                    body.push_str(&format!("{index} => {{ {arm}}} "));
                }
                body.push_str("_ => ::core::unreachable!(), } ");
            }
        }
        let function = format!(
            "\nfn {name}(out: &mut ::std::vec::Vec<u16>, __tsr_json_0: &{ty}) {{\n    {body}\n}}\n"
        );
        self.json_functions.borrow_mut().insert(id, function);
        Ok(name)
    }

    /// The statements writing an object of one concrete class.
    fn json_instance_body(&self, root: &str, class: &JsonClass) -> Result<String> {
        let mut body = String::new();
        if let Some(method) = &class.to_json {
            let Some(Global::Function { result, .. }) = self.globals.get(method.function.as_str())
            else {
                return invalid(format!("missing toJSON method {}", method.function));
            };
            if self.fallible.contains(method.function.as_str()) {
                return invalid(
                    "JSON.stringify of an object whose toJSON can throw is unsupported",
                );
            }
            let Some(emitted) = self.emitted_globals.get(method.function.as_str()) else {
                return invalid(format!("missing toJSON method {}", method.function));
            };
            body.push_str(&format!(
                "let __tsr_json_value = self::{emitted}(__tsr_json_0); let __tsr_json_1: &{} = &__tsr_json_value; ",
                Self::json_view(*result)
            ));
            self.json_write(&method.v, *result, "__tsr_json_1", 1, &mut body)?;
            return Ok(body);
        }
        body.push_str("out.push(b'{'.into()); ");
        for property in &class.fields {
            let (ty, read) = match &property.getter {
                Some(getter) => self.json_getter(getter)?,
                None => self.json_field(root, &property.field, &property.v)?,
            };
            let mut units = Vec::new();
            json_quote_units(&property.key, &mut units);
            units.push(58);
            let mut key = format!(
                "out.extend_from_slice({}); ",
                super::literals::text_slice(&units)
            );
            if self.json_cyclic(&property.v, &mut Vec::new())? {
                key.push_str(&format!(
                    "self::__tsr_object::json_key(self::__tsr_object::JsonKey::Property(::std::borrow::Cow::Borrowed({:?}))); ",
                    property.key
                ));
            }
            body.push_str(&format!(
                "{{ let __tsr_json_1: &{} = &{read}; ",
                Self::json_view(ty)
            ));
            self.json_member(&property.v, ty, "__tsr_json_1", 1, &key, &mut body)?;
            body.push_str("} ");
        }
        body.push_str("out.push(b'}'.into()); ");
        Ok(body)
    }

    /// A field's type and the expression reading it from the object being written.
    fn json_field(&self, root: &str, field: &str, shape: &JsonShape) -> Result<(Scalar, String)> {
        let (ty, rust, _) = self.class_field(root, field)?;
        let mut base = ty;
        while let Some(inner) = base.defined() {
            base = inner;
        }
        let copied = matches!(base, Scalar::F64 | Scalar::Bool) || matches!(shape, JsonShape::Null);
        let read = if copied {
            format!("__tsr_json_0.with(|o| *o.ref_{rust}())")
        } else {
            format!("__tsr_json_0.with(|o| o.ref_{rust}().clone())")
        };
        Ok((ty, read))
    }

    /// A getter's result type and the call reading it.
    fn json_getter(&self, getter: &str) -> Result<(Scalar, String)> {
        let Some(Global::Function { result, .. }) = self.globals.get(getter) else {
            return invalid(format!("missing getter {getter}"));
        };
        if self.fallible.contains(getter) {
            return invalid("JSON.stringify of an object whose getter can throw is unsupported");
        }
        let Some(emitted) = self.emitted_globals.get(getter) else {
            return invalid(format!("missing getter {getter}"));
        };
        Ok((*result, format!("self::{emitted}(__tsr_json_0)")))
    }
}
