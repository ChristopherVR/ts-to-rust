//! `util.inspect` of errors: a function showing an `__tsr_error::Error` (a primitive reason as
//! the value it is, an object of a thrown class by its own function, a built-in error through
//! the console runtime) and one showing an object of a class extending `Error`, and the object's
//! `stack`, which it keeps in a field from the first read.

use super::{Emitter, Result, invalid};
use crate::ir::{InspectInstance, InspectObjectClass};
use crate::types::Scalar;

const VALUE: &str = "self::__tsr_host_console::Value";
const ERROR: &str = "self::__tsr_error";

/// Replaced by the module once it knows whether the program has dynamic values (see
/// `Emitter::added_values`).
pub(super) const ADDED_VALUE: &str = "__TSR_ADDED_VALUE__";

/// The key of the object stack function among the inspect functions.
const STACK_FUNCTION: usize = usize::MAX;

impl Emitter<'_> {
    /// What shows a value the program added to a built-in error: an assigned `name` or
    /// `message`, or (with dynamic values) another property.
    pub(super) fn added_value(dynamic: bool) -> String {
        let rewritten = format!(
            "__tsr_value.downcast_ref::<{ERROR}::Rewritten>().map(|__tsr_text| {VALUE}::Text(__tsr_text.0.clone()))"
        );
        if dynamic {
            format!(
                "{rewritten}.or_else(|| __tsr_value.downcast_ref::<self::__tsr_dyn::Value>().map(|__tsr_data| self::__tsr_dyn::shown(__tsr_data).expect(\"printing an error with this property is unsupported\")))"
            )
        } else {
            rewritten
        }
    }

    /// The function reading the `stack` of an object of the hierarchy `root` extending `Error`.
    pub(super) fn object_stack(&self, root: &str) -> Result<&'static str> {
        const NAME: &str = "__tsr_object_stack";
        let (_, stack, _) = self.class_field(root, "tsr_stack")?;
        let (_, name, _) = self.class_field(root, "name")?;
        let (_, message, _) = self.class_field(root, "message")?;
        self.inspect_functions
            .borrow_mut()
            .entry(STACK_FUNCTION)
            .or_insert_with(|| {
                format!(
                    "\n/// `error.stack`: the header as it is at the first read, and one frame.\n#[allow(dead_code)]\nfn {NAME}(__tsr_object: &{root}) -> ::std::vec::Vec<u16> {{\n    if let ::core::option::Option::Some(__tsr_stack) = __tsr_object.with(|o| o.ref_{stack}().clone()) {{\n        return __tsr_stack;\n    }}\n    let __tsr_header = {ERROR}::text(&__tsr_object.with(|o| o.ref_{name}().clone()), &__tsr_object.with(|o| o.ref_{message}().clone()));\n    let __tsr_stack = {ERROR}::framed(__tsr_header);\n    __tsr_object.with_mut(|o| *o.mut_{stack}() = ::core::option::Option::Some(__tsr_stack.clone()));\n    __tsr_stack\n}}\n"
                )
            });
        Ok(NAME)
    }

    pub(super) fn error_inspect_functions(
        &self,
        id: usize,
        classes: &[InspectObjectClass],
        instances: &[InspectInstance],
    ) -> Result<String> {
        self.require_helpers(&["console_errors", "host_console_widths"]);
        let root: Option<String> = self.error_root();
        let mut out = String::new();
        let mut reasons = String::new();
        for instance in instances {
            let Some(ty) = Scalar::parse(&format!("class<{}>", instance.root)) else {
                return invalid("an inspected thrown class is not a class");
            };
            let function = self.inspect_function(instance.id, ty)?;
            reasons.push_str(&format!(
                "        if let ::core::option::Option::Some(__tsr_instance) = __tsr_error.instance_object::<{}>() {{\n            return self::{function}(__tsr_instance, __tsr_path);\n        }}\n",
                instance.root
            ));
        }
        let data = if self.data_reasons {
            "    if let ::core::option::Option::Some(__tsr_data) = self::__tsr_dyn::data(__tsr_error) {\n        return self::__tsr_dyn::shown(__tsr_data).expect(\"printing this thrown value is unsupported\");\n    }\n"
        } else {
            ""
        };
        let object = root.as_ref().map_or_else(String::new, |root| {
            format!(
                "    if let ::core::option::Option::Some(__tsr_object) = __tsr_error.value.as_deref().and_then(|value| value.downcast_ref::<{root}>()) {{\n        return self::__tsr_inspect_{id}_object(__tsr_object, __tsr_path);\n    }}\n"
            )
        });
        out.push_str(&format!(
            "\n#[allow(dead_code)]\nfn __tsr_inspect_{id}(__tsr_error: &{ERROR}::Error, __tsr_path: &mut ::std::vec::Vec<usize>) -> {VALUE} {{\n    if __tsr_error.reason().is_some() {{\n{reasons}        assert!(__tsr_error.instance.is_none(), \"printing a thrown object of this class or a thrown function is unsupported\");\n        return self::__tsr_host_console::reason_value(__tsr_error);\n    }}\n{data}{object}    assert!(__tsr_error.instance.is_none() && (__tsr_error.is_builtin() || __tsr_error.is_dom_exception()), \"printing an error thrown by a package is unsupported\");\n    let __tsr_id = __tsr_error.address();\n    if __tsr_path.contains(&__tsr_id) {{\n        return {VALUE}::Circular(__tsr_id);\n    }}\n    __tsr_path.push(__tsr_id);\n    let __tsr_added = __tsr_error.added().into_iter().filter_map(|(__tsr_key, __tsr_value)| {ADDED_VALUE}.map(|__tsr_shown| (__tsr_key, __tsr_shown))).collect();\n    let __tsr_value = self::__tsr_host_console::builtin_error(__tsr_error, __tsr_added, &mut |__tsr_nested| self::__tsr_inspect_{id}(__tsr_nested, __tsr_path));\n    __tsr_path.pop();\n    __tsr_value\n}}\n"
        ));
        let Some(ref root) = root else {
            return Ok(out);
        };
        let stack = self.object_stack(&root)?;
        let (_, name, _) = self.class_field(&root, "name")?;
        let mut arms = Vec::new();
        for variant in self.variants(&root) {
            let Some(class) = classes.iter().find(|class| class.class == variant) else {
                return invalid(format!("inspect shape without the class {variant}"));
            };
            let Some(info) = self.classes.get(variant) else {
                return invalid(format!("unknown class {variant}"));
            };
            let member = |field: &str| {
                info.chain
                    .iter()
                    .find(|(declared, _)| declared.name == field)
                    .ok_or_else(|| format!("unknown class field {field}"))
            };
            let mut bindings = Vec::new();
            let mut body = String::from(" let mut __tsr_fields = ::std::vec::Vec::new();");
            for (index, item) in class.fields.iter().enumerate() {
                let (declared, emitted) = match member(&item.field) {
                    Ok(found) => found,
                    Err(message) => return invalid(message),
                };
                let local = format!("__tsr_f{index}");
                bindings.push(format!("{emitted}: {local}"));
                let built = self.inspect_build(&item.v, declared.ty, &local, 1)?;
                let key = super::inspect::key_text(item.key.as_deref().unwrap_or(&item.field));
                let push = format!(
                    "__tsr_fields.push(({key}, {{ let {local}: &{} = {local}; {built} }}, false));",
                    Self::inspect_view(declared.ty)
                );
                // `formatError` leaves out a name or message the stack shows; the message the
                // Error constructor defined is not enumerable.
                match item.field.as_str() {
                    "name" => body.push_str(&format!(
                        "\n if !__tsr_stack.windows({local}.len().max(1)).any(|part| part == {local}.as_slice()) {{ {push} }}"
                    )),
                    "message" => {
                        let Ok((_, own)) = member("tsr_own_message") else {
                            return invalid("an error class without its message flag");
                        };
                        bindings.push(format!("{own}: __tsr_own"));
                        body.push_str(&format!(
                            "\n if !*__tsr_own && !{local}.is_empty() && !__tsr_stack.windows({local}.len()).any(|part| part == {local}.as_slice()) {{ {push} }}"
                        ));
                    }
                    _ => {
                        body.push(' ');
                        body.push_str(&push);
                    }
                }
            }
            // The cause the Error constructor was given: not enumerable, listed last.
            if let Ok((_, cause)) = member("tsr_cause") {
                bindings.push(format!("{cause}: __tsr_cause"));
                let key = super::inspect::key_text("cause");
                body.push_str(&format!(
                    "\n if let ::core::option::Option::Some(__tsr_nested) = __tsr_cause {{ let __tsr_shown = self::__tsr_inspect_{id}(__tsr_nested, __tsr_path); __tsr_fields.push(({key}, __tsr_shown, true)); }}"
                ));
            }
            let pattern = if bindings.is_empty() {
                format!("{root}TsrObject::{variant} {{ .. }}")
            } else {
                format!(
                    "{root}TsrObject::{variant} {{ {}, .. }}",
                    bindings.join(", ")
                )
            };
            arms.push(format!(
                "{pattern} => {{{body} (::std::borrow::Cow::Borrowed({:?}), __tsr_fields) }}",
                class.label
            ));
        }
        out.push_str(&format!(
            "\n#[allow(dead_code, unused_variables, unused_mut, clippy::vec_init_then_push)]\nfn __tsr_inspect_{id}_object(__tsr_object: &{root}, __tsr_path: &mut ::std::vec::Vec<usize>) -> {VALUE} {{\n    let __tsr_id = __tsr_object.address();\n    if __tsr_path.contains(&__tsr_id) {{\n        return {VALUE}::Circular(__tsr_id);\n    }}\n    __tsr_path.push(__tsr_id);\n    let __tsr_stack = self::{stack}(__tsr_object);\n    let __tsr_name = __tsr_object.with(|o| o.ref_{name}().clone());\n    let (__tsr_class, __tsr_fields) = __tsr_object.with(|__tsr_o| match __tsr_o {{ {} }});\n    __tsr_path.pop();\n    {VALUE}::Error(::std::boxed::Box::new(self::__tsr_host_console::Failure {{ id: __tsr_id, stack: __tsr_stack, name: __tsr_name, class: __tsr_class, fields: __tsr_fields }}))\n}}\n",
            arms.join(", ")
        ));
        Ok(out)
    }
}
