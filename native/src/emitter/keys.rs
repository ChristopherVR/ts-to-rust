//! `Map` keys and `Set` elements that are compared by value beyond numbers, strings, booleans
//! and symbols: unions of those primitives, and primitives that may be `undefined` or `null`.

use super::{Emitter, Rendered, Result, Scopes};
use crate::ir::{Expr, Scalar};

/// The unions of primitives, with their variants and the types they hold.
const UNIONS: [(&str, &[(&str, &str)]); 4] = [
    ("NumberOrBoolean", &[("Number", "f64"), ("Boolean", "bool")]),
    ("NumberOrString", &[("Number", "f64"), ("String", "text")]),
    (
        "BooleanOrString",
        &[("Boolean", "bool"), ("String", "text")],
    ),
    (
        "NumberOrBooleanOrString",
        &[("Number", "f64"), ("Boolean", "bool"), ("String", "text")],
    ),
];

/// Missing values as keys: `undefined` (and `null` inside it) is a key of its own.
const OPTIONAL_KEY: &str = "
impl<K: self::__tsr_map::Key> self::__tsr_map::Key for ::core::option::Option<K> {
    type Query = Self;
    type Slot = ::core::option::Option<K::Slot>;
    fn slot(&self) -> Self::Slot {
        self.as_ref().map(self::__tsr_map::Key::slot)
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &self::__tsr_map::Index<Self::Slot>, key: &Self) -> ::core::option::Option<usize> {
        index.get(&self::__tsr_map::Key::slot(key)).copied()
    }
    fn take(index: &mut self::__tsr_map::Index<Self::Slot>, key: &Self) -> ::core::option::Option<usize> {
        index.remove(&self::__tsr_map::Key::slot(key))
    }
    fn normalized(self) -> Self {
        self.map(self::__tsr_map::Key::normalized)
    }
}
";

/// The hashed form of a key of a union: SameValueZero, so every `NaN` is one key, both zeros are
/// one key and a number never equals a string.
const SLOT: &str = "
#[derive(Clone, Eq, Hash, PartialEq)]
pub enum __TsrPrimitiveSlot {
    Number(u64),
    Boolean(bool),
    String(::std::vec::Vec<u16>),
}
";

/// A union of primitives and one object: the object is a key by its own identity.
const OBJECT_SLOT: &str = "
#[derive(Clone, Eq, Hash, PartialEq)]
pub enum __TsrObjectSlot<O> {
    Primitive(self::__TsrPrimitiveSlot),
    Object(O),
}
";

/// The key implementation of the union of `variants` and, with `object`, one object.
fn union_key(name: &str, variants: &[(&str, &str)], object: bool) -> String {
    let path = format!(
        "self::__tsr_union::{name}{}",
        if object { "OrObject" } else { "" }
    );
    let slots: String = variants
        .iter()
        .map(|(variant, ty)| {
            let slot = match *ty {
                "f64" => "Number(if value.is_nan() { f64::NAN.to_bits() } else if *value == 0.0 { 0 } else { value.to_bits() })",
                "bool" => "Boolean(*value)",
                _ => "String(value.clone())",
            };
            let slot = if object {
                format!("self::__TsrObjectSlot::Primitive(self::__TsrPrimitiveSlot::{slot})")
            } else {
                format!("Self::Slot::{slot}")
            };
            format!("            {path}::{variant}(value) => {slot},\n")
        })
        .chain(object.then(|| {
            format!("            {path}::Object(value) => self::__TsrObjectSlot::Object(self::__tsr_map::Key::slot(value)),\n")
        }))
        .collect();
    let (generics, ty, slot) = if object {
        (
            "<O: self::__tsr_map::Key>",
            format!("{path}<O>"),
            "self::__TsrObjectSlot<O::Slot>",
        )
    } else {
        ("", path.clone(), "self::__TsrPrimitiveSlot")
    };
    let normalized = if variants.iter().any(|(_, ty)| *ty == "f64") {
        "        match self {\n            Self::Number(value) => Self::Number(if value == 0.0 { 0.0 } else { value }),\n            other => other,\n        }"
    } else {
        "        self"
    };
    format!(
        "
impl{generics} self::__tsr_map::Key for {ty} {{
    type Query = Self;
    type Slot = {slot};
    fn slot(&self) -> Self::Slot {{
        match self {{
{slots}        }}
    }}
    fn query(&self) -> &Self {{
        self
    }}
    fn find(index: &self::__tsr_map::Index<Self::Slot>, key: &Self) -> ::core::option::Option<usize> {{
        index.get(&self::__tsr_map::Key::slot(key)).copied()
    }}
    fn take(index: &mut self::__tsr_map::Index<Self::Slot>, key: &Self) -> ::core::option::Option<usize> {{
        index.remove(&self::__tsr_map::Key::slot(key))
    }}
    fn normalized(self) -> Self {{
{normalized}
    }}
}}
"
    )
}

/// Whether the program has a `Map` or `Set` whose key type starts with `key`.
pub(super) fn keyed_by(output: &str, key: &str) -> bool {
    ["Map<", "Map::<", "Set<", "Set::<"]
        .iter()
        .any(|head| output.contains(&format!("__tsr_map::{head}{key}")))
}

/// The key implementations the program's `Map`s and `Set`s need.
pub(super) fn value_keys(output: &str, errors: bool, error_root: Option<&str>) -> String {
    let mut code = String::new();
    let mut objects = false;
    let optional = keyed_by(output, "::core::option::Option<");
    for (name, variants) in UNIONS {
        let path = format!("self::__tsr_union::{name}");
        let used = keyed_by(output, &path)
            || keyed_by(output, &format!("::core::option::Option<{path}"))
            || keyed_by(
                output,
                &format!("::core::option::Option<::core::option::Option<{path}"),
            );
        if used {
            code.push_str(&union_key(name, variants, false));
        }
        if keyed_by(output, &format!("{path}OrObject<")) {
            objects = true;
            code.push_str(&union_key(name, variants, true));
        }
    }
    // (A union of one primitive and the object.)
    for variant in [("Number", "f64"), ("Boolean", "bool"), ("String", "text")] {
        if keyed_by(
            output,
            &format!("self::__tsr_union::{}OrObject<", variant.0),
        ) {
            objects = true;
            code.push_str(&union_key(variant.0, &[variant], true));
        }
    }
    if objects {
        code.insert_str(0, OBJECT_SLOT);
    }
    if !code.is_empty() {
        code.insert_str(0, SLOT);
    }
    if optional {
        code.push_str(OPTIONAL_KEY);
    }
    if errors {
        // An object of a class extending `Error` is one key however many times it was made an
        // error, as `===` finds it one object.
        let slot = error_root.map_or_else(
            || "self.key_slot()".to_owned(),
            |root| format!("self.value.as_deref().and_then(|value| value.downcast_ref::<{root}>()).map_or_else(|| self.key_slot(), |object| (0, object.address() as u64, ::std::vec::Vec::new()))"),
        );
        code.push_str(&ERROR_KEY.replace("__TSR_SLOT", &slot));
    }
    code
}

/// An `Error` as a `Map` key or `Set` element: the error object itself, whatever its name and
/// message (`Error::key_slot` agrees with `===`, `Error::same_reason`).
const ERROR_KEY: &str = "
impl self::__tsr_map::Key for self::__tsr_error::Error {
    type Query = Self;
    type Slot = (u8, u64, ::std::vec::Vec<u16>);
    fn slot(&self) -> Self::Slot {
        __TSR_SLOT
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &self::__tsr_map::Index<Self::Slot>, key: &Self) -> ::core::option::Option<usize> {
        index.get(&self::__tsr_map::Key::slot(key)).copied()
    }
    fn take(index: &mut self::__tsr_map::Index<Self::Slot>, key: &Self) -> ::core::option::Option<usize> {
        index.remove(&self::__tsr_map::Key::slot(key))
    }
    fn normalized(self) -> Self {
        self
    }
}
";

impl Emitter<'_> {
    /// `includes`, `indexOf` or `lastIndexOf` of an array of errors, which `===` compares by
    /// identity. The value is evaluated before the array is read, as JavaScript does.
    pub(super) fn search_errors(
        &self,
        op: &str,
        input: &Expr,
        value: String,
        start: Option<&Expr>,
        scope: &Scopes,
    ) -> Result<Rendered> {
        let start = match start {
            Some(start) => self
                .expression(start, scope)?
                .expect(Scalar::F64, "search start")?,
            None if op == "lastindexof" => "::core::primitive::f64::INFINITY".to_owned(),
            None => "0.0_f64".to_owned(),
        };
        self.require_helpers(&["array_search"]);
        let module = self.array_module().to_owned();
        let needle = self.fresh_local_name("__tsr_needle", scope);
        let from = self.fresh_local_name("__tsr_start", scope);
        let last = op == "lastindexof";
        let same = if self.error_root().is_some() || self.data_reasons {
            self.same_reason("item.clone()", &format!("{needle}.clone()"))
        } else {
            self.same_reason("item", &needle)
        };
        let search = |items: &str| {
            format!("self::{module}::index_same({items}, {from}, {last}, |item| {same})")
        };
        let rust = if let Expr::Load { target } = input {
            let bindings = vec![(needle.clone(), value), (from.clone(), start)];
            self.load_view(
                target,
                bindings,
                |items| search(&format!("{items}.as_slice()")),
                scope,
            )?
            .1
        } else {
            let items = self.array_view(input, scope)?;
            format!(
                "{{ let {needle} = {value}; let {from} = {start}; {} }}",
                search(&items)
            )
        };
        Ok(match op {
            "includes" => Rendered {
                ty: Scalar::Bool,
                rust: format!("{rust} >= 0.0_f64"),
            },
            _ => Rendered {
                ty: Scalar::F64,
                rust,
            },
        })
    }
}
