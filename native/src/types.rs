//! Compiler value types, interned so they stay `Copy` while nesting arbitrarily.
//!
//! The IR spells a type as a string: the scalar names (`f64`, `bool`, `text`, `bytes`,
//! `dataview`), the historical shorthands (`optionalnumber`, `optionaltext`, `array:f64`,
//! `array:bool`, `array:text`), and the generic forms `array<T>`, `optional<T>`,
//! `record<Name>`, `dict<T>`, `map<K,V>` and `set<K>` (keys are `f64`, `bool` or `text`). Equal spellings and shorthands intern to the same id.

use serde::{Deserialize, Deserializer};
use std::fmt;
use std::sync::{LazyLock, Mutex};

#[derive(Clone, Debug, Eq, PartialEq)]
enum Def {
    F64,
    Bool,
    Bytes,
    DataView,
    Text,
    Optional(Scalar),
    Array(Scalar),
    Record(String),
    Dict(Scalar),
    /// A JavaScript `Map` with a primitive key type.
    Map(Scalar, Scalar),
    /// A JavaScript `Set` of primitive values.
    Set(Scalar),
    /// A regular expression match (`RegExpExecArray`).
    Match,
    /// A function that returns nothing; only a result type.
    Void,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) struct Scalar(u32);

static TABLE: LazyLock<Mutex<Vec<Def>>> = LazyLock::new(|| {
    Mutex::new(vec![
        Def::F64,
        Def::Bool,
        Def::Bytes,
        Def::DataView,
        Def::Optional(Scalar::F64),
        Def::Text,
        Def::Optional(Scalar::TEXT),
        Def::Array(Scalar::F64),
        Def::Array(Scalar::BOOL),
        Def::Array(Scalar::TEXT),
        Def::Void,
    ])
});

#[allow(non_upper_case_globals)]
impl Scalar {
    pub(crate) const F64: Self = Self(0);
    pub(crate) const Bool: Self = Self(1);
    pub(crate) const Bytes: Self = Self(2);
    pub(crate) const DataView: Self = Self(3);
    pub(crate) const OptionalNumber: Self = Self(4);
    pub(crate) const Text: Self = Self(5);
    pub(crate) const OptionalText: Self = Self(6);
    pub(crate) const NumberArray: Self = Self(7);
    pub(crate) const BoolArray: Self = Self(8);
    pub(crate) const TextArray: Self = Self(9);
    pub(crate) const Void: Self = Self(10);
    const BOOL: Self = Self(1);
    const TEXT: Self = Self(5);

    fn def(self) -> Def {
        TABLE.lock().expect("type table")[self.0 as usize].clone()
    }

    fn intern(def: Def) -> Self {
        let mut table = TABLE.lock().expect("type table");
        if let Some(index) = table.iter().position(|known| *known == def) {
            return Self(index as u32);
        }
        table.push(def);
        Self((table.len() - 1) as u32)
    }

    pub(crate) fn optional(value: Self) -> Option<Self> {
        match value.def() {
            Def::Optional(_) | Def::Bytes | Def::DataView | Def::Void => None,
            _ => Some(Self::intern(Def::Optional(value))),
        }
    }

    pub(crate) fn array(element: Self) -> Option<Self> {
        match element.def() {
            Def::Optional(_) | Def::Bytes | Def::DataView | Def::Void => None,
            _ => Some(Self::intern(Def::Array(element))),
        }
    }

    pub(crate) fn is_match(self) -> bool {
        matches!(self.def(), Def::Match)
    }

    pub(crate) fn dict(value: Self) -> Option<Self> {
        match value.def() {
            Def::Bytes | Def::DataView => None,
            _ => Some(Self::intern(Def::Dict(value))),
        }
    }

    /// A `Map`: the key must be a number, string or boolean (compared with SameValueZero).
    pub(crate) fn map(key: Self, value: Self) -> Option<Self> {
        if !matches!(key, Self::F64 | Self::Bool | Self::Text) {
            return None;
        }
        match value.def() {
            Def::Bytes | Def::DataView | Def::Void => None,
            _ => Some(Self::intern(Def::Map(key, value))),
        }
    }

    /// A `Set` of numbers, strings or booleans.
    pub(crate) fn set(key: Self) -> Option<Self> {
        matches!(key, Self::F64 | Self::Bool | Self::Text).then(|| Self::intern(Def::Set(key)))
    }

    /// The key type of a `Map`, or the value type of a `Set`.
    pub(crate) fn map_key(self) -> Option<Self> {
        match self.def() {
            Def::Map(key, _) | Def::Set(key) => Some(key),
            _ => None,
        }
    }

    /// The value type of a `Map` (`None` for a `Set`).
    pub(crate) fn map_value(self) -> Option<Self> {
        match self.def() {
            Def::Map(_, value) => Some(value),
            _ => None,
        }
    }

    pub(crate) fn is_set(self) -> bool {
        matches!(self.def(), Def::Set(_))
    }

    /// The value type of a string-keyed dictionary.
    pub(crate) fn dict_value(self) -> Option<Self> {
        match self.def() {
            Def::Dict(value) => Some(value),
            _ => None,
        }
    }

    /// Arrays, dictionaries and records: composite values with JavaScript reference identity.
    pub(crate) fn is_composite(self) -> bool {
        matches!(
            self.def(),
            Def::Array(_) | Def::Dict(_) | Def::Map(..) | Def::Set(_) | Def::Record(_) | Def::Match
        )
    }

    /// Arrays, dictionaries, maps and sets: values that locals own exclusively and may mutate.
    pub(crate) fn is_collection(self) -> bool {
        matches!(
            self.def(),
            Def::Array(_) | Def::Dict(_) | Def::Map(..) | Def::Set(_)
        )
    }

    pub(crate) fn record(name: &str) -> Self {
        Self::intern(Def::Record(name.to_owned()))
    }

    /// The element type of an array.
    pub(crate) fn element(self) -> Option<Self> {
        match self.def() {
            Def::Array(element) => Some(element),
            _ => None,
        }
    }

    /// What a JavaScript index read of this array produces under `noUncheckedIndexedAccess`.
    pub(crate) fn optional_element(self) -> Option<Self> {
        self.element().and_then(Self::optional)
    }

    /// The defined value of an optional.
    pub(crate) fn defined(self) -> Option<Self> {
        match self.def() {
            Def::Optional(value) => Some(value),
            _ => None,
        }
    }

    /// The struct name of a record.
    pub(crate) fn record_name(self) -> Option<String> {
        match self.def() {
            Def::Record(name) => Some(name),
            _ => None,
        }
    }

    /// Values that Rust moves rather than copies.
    pub(crate) fn is_owned(self) -> bool {
        !matches!(
            self.def(),
            Def::F64 | Def::Bool | Def::Bytes | Def::DataView | Def::Void
        ) && self != Self::OptionalNumber
            && self.defined() != Some(Self::Bool)
    }

    /// How a parameter of this type is passed: arrays as slices, records by reference.
    pub(crate) fn parameter(self) -> String {
        match self.def() {
            Def::Array(element) => format!("&[{element}]"),
            Def::Record(name) => format!("&{name}"),
            Def::Dict(value) => format!("&self::__tsr_dict::Dict<{value}>"),
            Def::Match => "&self::__tsr_regex::Match".to_owned(),
            Def::Map(..) | Def::Set(_) => format!("&{self}"),
            _ => self.to_string(),
        }
    }

    pub(crate) fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "f64" => Self::F64,
            "bool" => Self::Bool,
            "bytes" => Self::Bytes,
            "dataview" => Self::DataView,
            "text" => Self::Text,
            "optionalnumber" => Self::OptionalNumber,
            "optionaltext" => Self::OptionalText,
            "array:f64" => Self::NumberArray,
            "array:bool" => Self::BoolArray,
            "array:text" => Self::TextArray,
            "match" => Self::intern(Def::Match),
            "void" => Self::Void,
            _ => {
                let inner = |prefix: &str| {
                    text.strip_prefix(prefix)
                        .and_then(|rest| rest.strip_suffix('>'))
                };
                if let Some(inner) = inner("array<") {
                    Self::array(Self::parse(inner)?)?
                } else if let Some(inner) = inner("dict<") {
                    Self::dict(Self::parse(inner)?)?
                } else if let Some(inner) = inner("set<") {
                    Self::set(Self::parse(inner)?)?
                } else if let Some(inner) = inner("map<") {
                    let (key, value) = inner.split_once(',')?;
                    Self::map(Self::parse(key)?, Self::parse(value)?)?
                } else if let Some(inner) = inner("optional<") {
                    Self::optional(Self::parse(inner)?)?
                } else {
                    let name = inner("record<")?;
                    let mut bytes = name.bytes();
                    if !bytes.next().is_some_and(|b| b.is_ascii_uppercase())
                        || !bytes.all(|b| b.is_ascii_alphanumeric())
                    {
                        return None;
                    }
                    Self::record(name)
                }
            }
        })
    }
}

impl<'de> Deserialize<'de> for Scalar {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text)
            .ok_or_else(|| serde::de::Error::custom(format!("unknown compiler type {text:?}")))
    }
}

impl fmt::Display for Scalar {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.def() {
            Def::F64 => f.write_str("f64"),
            Def::Bool => f.write_str("bool"),
            Def::Bytes | Def::DataView => f.write_str("&[::core::primitive::u8]"),
            Def::Text => f.write_str("::std::vec::Vec<::core::primitive::u16>"),
            Def::Optional(value) => write!(f, "::core::option::Option<{value}>"),
            Def::Array(element) => write!(f, "::std::vec::Vec<{element}>"),
            Def::Record(name) => f.write_str(&name),
            Def::Dict(value) => write!(f, "self::__tsr_dict::Dict<{value}>"),
            Def::Map(key, value) => write!(f, "self::__tsr_map::Map<{key}, {value}>"),
            Def::Set(key) => write!(f, "self::__tsr_map::Set<{key}>"),
            Def::Match => f.write_str("self::__tsr_regex::Match"),
            Def::Void => f.write_str("()"),
        }
    }
}
