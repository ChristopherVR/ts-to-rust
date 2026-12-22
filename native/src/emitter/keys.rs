//! `Map` keys and `Set` elements that are compared by value beyond numbers, strings, booleans
//! and symbols: unions of those primitives, and primitives that may be `undefined` or `null`.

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

fn union_key(name: &str, variants: &[(&str, &str)]) -> String {
    let path = format!("self::__tsr_union::{name}");
    let slots: String = variants
        .iter()
        .map(|(variant, ty)| {
            let slot = match *ty {
                "f64" => format!(
                    "Self::Slot::Number(if value.is_nan() {{ f64::NAN.to_bits() }} else if *value == 0.0 {{ 0 }} else {{ value.to_bits() }})"
                ),
                "bool" => "Self::Slot::Boolean(*value)".to_owned(),
                _ => "Self::Slot::String(value.clone())".to_owned(),
            };
            format!("            {path}::{variant}(value) => {slot},\n")
        })
        .collect();
    let normalized = if variants.iter().any(|(_, ty)| *ty == "f64") {
        format!(
            "        match self {{\n            Self::Number(value) => Self::Number(if value == 0.0 {{ 0.0 }} else {{ value }}),\n            other => other,\n        }}"
        )
    } else {
        "        self".to_owned()
    };
    format!(
        "
impl self::__tsr_map::Key for {path} {{
    type Query = Self;
    type Slot = self::__TsrPrimitiveSlot;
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
fn keyed_by(output: &str, key: &str) -> bool {
    ["Map<", "Map::<", "Set<", "Set::<"]
        .iter()
        .any(|head| output.contains(&format!("__tsr_map::{head}{key}")))
}

/// The key implementations the program's `Map`s and `Set`s need.
pub(super) fn value_keys(output: &str) -> String {
    let mut code = String::new();
    let optional = keyed_by(output, "::core::option::Option<");
    for (name, variants) in UNIONS {
        let path = format!("self::__tsr_union::{name}");
        let used = keyed_by(output, &format!("{path}"))
            || keyed_by(output, &format!("::core::option::Option<{path}"))
            || keyed_by(
                output,
                &format!("::core::option::Option<::core::option::Option<{path}"),
            );
        if used {
            code.push_str(&union_key(name, variants));
        }
    }
    if !code.is_empty() {
        code.insert_str(0, SLOT);
    }
    if optional {
        code.push_str(OPTIONAL_KEY);
    }
    code
}
