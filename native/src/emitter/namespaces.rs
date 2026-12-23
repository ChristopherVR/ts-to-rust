//! Module namespaces at the entry point. Inside the program a namespace (`import * as lib`) is
//! its module's number (`f64`). Rust callers have no such number: they pass and receive the
//! generated `Namespace` enum, one variant per module whose namespace the program uses as a
//! value. An exported function whose parameters or result hold a namespace is emitted privately,
//! under a fresh name every call site uses, and a public wrapper converts between the two.

use super::{Emitter, Result, invalid};
use crate::ir::{Module, NamespaceExport, NamespaceShape, Scalar};
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

const ENUM: &str = "Namespace";

/// Emitter state for entry-point namespaces.
#[derive(Default)]
pub(super) struct NamespaceState<'m> {
    /// Exported functions that take or return namespaces: their public name and how.
    exports: HashMap<&'m str, (String, &'m NamespaceExport)>,
}

/// Renames each exported function that takes or returns a namespace (after promise exports,
/// which keep their own wrapper) to a private name.
pub(super) fn entry_namespaces<'m>(
    module: &'m Module,
    emitted: &mut HashMap<&'m str, String>,
    used: &mut HashSet<String>,
    wrapped: impl Fn(&str) -> bool,
) -> Result<NamespaceState<'m>> {
    let mut state = NamespaceState::default();
    let Some(namespaces) = &module.namespaces else {
        return Ok(state);
    };
    if used.contains(ENUM) {
        return invalid("module binding conflicts with the Namespace enum");
    }
    for export in &namespaces.exports {
        if wrapped(&export.name) {
            return invalid(format!(
                "the exported function {} takes or returns a module namespace and returns a promise: unsupported",
                export.name
            ));
        }
        let Some(public) = emitted.get(export.name.as_str()).cloned() else {
            return invalid(format!("unknown namespace export {}", export.name));
        };
        let mut internal = format!("__tsr_ns_{public}");
        while used.contains(&internal) {
            internal.push('_');
        }
        used.insert(internal.clone());
        emitted.insert(export.name.as_str(), internal);
        state.exports.insert(export.name.as_str(), (public, export));
    }
    Ok(state)
}

impl Emitter<'_> {
    /// Whether an exported function is emitted privately behind a namespace wrapper.
    pub(super) fn namespace_export(&self, name: &str) -> bool {
        self.namespaces.exports.contains_key(name)
    }

    /// The public wrapper of an exported function that takes or returns namespaces.
    /// `signature` holds the private function's parameters (`name: type`).
    pub(super) fn namespace_wrapper(
        &self,
        name: &str,
        signature: &[String],
        result: Scalar,
        arrow: &str,
    ) -> Result<()> {
        let Some((public, export)) = self.namespaces.exports.get(name) else {
            return Ok(());
        };
        if export.params.len() != signature.len() {
            return invalid(format!("namespace export {name} has mismatched parameters"));
        }
        let internal = &self.emitted_globals[name];
        let mut params = Vec::new();
        let mut args = Vec::new();
        for (param, namespace) in signature.iter().zip(&export.params) {
            let (binding, ty) = param.split_once(':').unwrap_or((param, ""));
            let binding = binding.trim();
            let binding = binding.strip_prefix("mut ").unwrap_or(binding);
            let Some(namespace) = namespace else {
                params.push(param.clone());
                args.push(binding.to_owned());
                continue;
            };
            let allowed = namespace
                .modules
                .iter()
                .map(|id| format!("{id}_f64"))
                .collect::<Vec<_>>()
                .join(", ");
            let expected = format!("{:?}", namespace.ty);
            let (public_ty, arg) = match namespace.kind {
                NamespaceShape::One => (
                    format!("self::{ENUM}"),
                    format!("{binding}.__tsr_number(&[{allowed}], {expected})"),
                ),
                NamespaceShape::Optional => (
                    format!("::core::option::Option<self::{ENUM}>"),
                    format!(
                        "{binding}.map(|namespace| namespace.__tsr_number(&[{allowed}], {expected}))"
                    ),
                ),
                NamespaceShape::Array => {
                    return invalid(format!("namespace export {name} takes an array"));
                }
            };
            if !matches!(ty.trim(), "f64" | "::core::option::Option<f64>") {
                return invalid(format!(
                    "namespace parameter of {name} has the Rust type {}",
                    ty.trim()
                ));
            }
            params.push(format!("{binding}: {public_ty}"));
            args.push(arg);
        }
        let (before, call) = self.namespace_call(name, format!("{internal}({})", args.join(", ")));
        let (body, arrow) = match export.result {
            None => (call, arrow.to_owned()),
            Some(shape) => {
                let public_ty = match shape {
                    NamespaceShape::One => format!("self::{ENUM}"),
                    NamespaceShape::Optional => format!("::core::option::Option<self::{ENUM}>"),
                    NamespaceShape::Array => format!("::std::vec::Vec<self::{ENUM}>"),
                };
                let convert = |value: &str| {
                    let from = format!("self::{ENUM}::__tsr_from");
                    match shape {
                        NamespaceShape::One => format!("{from}({value})"),
                        NamespaceShape::Optional => format!("{value}.map({from})"),
                        NamespaceShape::Array => {
                            format!("{value}.into_iter().map({from}).collect()")
                        }
                    }
                };
                let inner = result.to_string();
                if !arrow.contains(&inner) {
                    return invalid(format!(
                        "namespace result of {name} has the Rust type {inner}"
                    ));
                }
                let body = if arrow.contains("::core::result::Result<") {
                    format!("{call}.map(|value| {})", convert("value"))
                } else {
                    convert(&call)
                };
                (body, arrow.replacen(&inner, &public_ty, 1))
            }
        };
        writeln!(
            self.output.borrow_mut(),
            "\n/// Runs `{name}`, taking and returning module namespaces as `{ENUM}` values.\npub fn {public}({}){arrow} {{\n{before}    {body}\n}}",
            params.join(", ")
        )
        .expect("writing to a String cannot fail");
        if public != name {
            writeln!(
                self.output.borrow_mut(),
                "pub use self::{public} as {name};"
            )
            .expect("writing to a String cannot fail");
        }
        Ok(())
    }

    /// The `Namespace` enum, when an exported function takes or returns one.
    pub(super) fn namespace_enum(&self, module: &Module) -> Result<()> {
        let Some(namespaces) = &module.namespaces else {
            return Ok(());
        };
        if self.classes.contains_key(ENUM)
            || module.records.iter().any(|record| record.name == ENUM)
        {
            return invalid("a class or record named Namespace conflicts with the Namespace enum");
        }
        let mut variants = String::new();
        let mut numbers = String::new();
        let mut from = String::new();
        for variant in &namespaces.variants {
            if !variant.name.starts_with(|c: char| c.is_ascii_uppercase())
                || !variant.name.chars().all(|c| c.is_ascii_alphanumeric())
            {
                return invalid(format!("invalid namespace variant {:?}", variant.name));
            }
            let (id, name) = (variant.id, &variant.name);
            writeln!(variants, "    {name},").expect("writing to a String cannot fail");
            writeln!(numbers, "            Self::{name} => {id}_f64,")
                .expect("writing to a String cannot fail");
            writeln!(from, "            {id} => Self::{name},")
                .expect("writing to a String cannot fail");
        }
        writeln!(
            self.output.borrow_mut(),
            "\n/// A module namespace object (`import * as lib`) an exported function takes or returns: one\n/// variant per module of the program whose namespace it uses as a value.\n#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]\npub enum {ENUM} {{\n{variants}}}\n\nimpl {ENUM} {{\n    /// The module's number inside the program; a function given a module its parameter's type\n    /// does not allow panics.\n    #[allow(dead_code)]\n    fn __tsr_number(self, allowed: &[f64], expected: &str) -> f64 {{\n        let number = match self {{\n{numbers}        }};\n        assert!(allowed.contains(&number), \"the namespace {{self:?}} is not a `{{expected}}`\");\n        number\n    }}\n\n    #[allow(dead_code)]\n    fn __tsr_from(number: f64) -> Self {{\n        match number as u32 {{\n{from}            _ => unreachable!(\"not a module namespace\"),\n        }}\n    }}\n}}"
        )
        .expect("writing to a String cannot fail");
        Ok(())
    }
}
