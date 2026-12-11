
#[allow(dead_code, clippy::all, clippy::pedantic)]
pub mod __tsr_dyn {
    //! Dynamically typed JavaScript values: what a program holds where TypeScript gives no
    //! static shape (`unknown`, `object`, `Record<string, unknown>`, `JSON.parse` results).
    //! A value is `undefined`, `null`, a boolean, a number, a string, an array or a plain
    //! object. Arrays and objects are shared handles (`Arc<RwLock<..>>`): copying a value
    //! aliases them, `===` compares identity, and a change through one alias is seen by all.
    //! Objects keep JavaScript's own-property order: integer keys ascending, then the other
    //! keys in insertion order. Prototypes, getters and symbols are not modelled: reading a
    //! name an object would inherit (`toString`, `constructor`, ...) as a value panics instead
    //! of guessing. Operations JavaScript throws a `TypeError` from return it as an `Err`.

    use ::std::sync::{Arc, PoisonError, RwLock};
    use ::std::vec::Vec;

    pub enum Value {
        Undefined,
        Null,
        Bool(bool),
        Number(f64),
        Text(Vec<u16>),
        Array(Arc<RwLock<Vec<Value>>>),
        Object(Arc<RwLock<Object>>),
    }

    /// The own properties of a plain object, in insertion order.
    #[derive(Default)]
    pub struct Object {
        keys: Vec<Vec<u16>>,
        values: Vec<Value>,
        index: ::std::collections::HashMap<Vec<u16>, usize>,
    }

    impl Object {
        fn get(&self, key: &[u16]) -> Option<&Value> {
            self.index.get(key).map(|&at| &self.values[at])
        }

        fn insert(&mut self, key: &[u16], value: Value) {
            match self.index.get(key) {
                Some(&at) => self.values[at] = value,
                None => {
                    self.index.insert(key.to_vec(), self.keys.len());
                    self.keys.push(key.to_vec());
                    self.values.push(value);
                }
            }
        }

        fn remove(&mut self, key: &[u16]) -> bool {
            let Some(at) = self.index.remove(key) else {
                return false;
            };
            self.keys.remove(at);
            self.values.remove(at);
            for slot in self.index.values_mut() {
                if *slot > at {
                    *slot -= 1;
                }
            }
            true
        }

        /// Positions of the own keys in JavaScript's order: array-index keys ascending, then
        /// the rest in insertion order.
        fn order(&self) -> Vec<usize> {
            let mut indexed: Vec<(u32, usize)> = Vec::new();
            let mut named = Vec::new();
            for (at, key) in self.keys.iter().enumerate() {
                match array_index(key) {
                    Some(index) => indexed.push((index, at)),
                    None => named.push(at),
                }
            }
            indexed.sort_unstable();
            let mut order: Vec<usize> = indexed.into_iter().map(|(_, at)| at).collect();
            order.extend(named);
            order
        }
    }

    impl ::core::clone::Clone for Value {
        fn clone(&self) -> Self {
            match self {
                Self::Undefined => Self::Undefined,
                Self::Null => Self::Null,
                Self::Bool(value) => Self::Bool(*value),
                Self::Number(value) => Self::Number(*value),
                Self::Text(value) => Self::Text(value.clone()),
                Self::Array(items) => Self::Array(Arc::clone(items)),
                Self::Object(object) => Self::Object(Arc::clone(object)),
            }
        }
    }

    /// JavaScript `===`.
    impl ::core::cmp::PartialEq for Value {
        fn eq(&self, other: &Self) -> bool {
            self.strict_equals(other)
        }
    }

    impl ::core::fmt::Debug for Value {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            match self {
                Self::Undefined => f.write_str("undefined"),
                Self::Null => f.write_str("null"),
                Self::Bool(value) => write!(f, "{value}"),
                Self::Number(value) => write!(f, "{value}"),
                Self::Text(value) => write!(f, "{:?}", String::from_utf16_lossy(value)),
                Self::Array(_) => f.write_str("[array]"),
                Self::Object(_) => f.write_str("[object]"),
            }
        }
    }

    fn read<T>(lock: &RwLock<T>) -> ::std::sync::RwLockReadGuard<'_, T> {
        lock.read().unwrap_or_else(PoisonError::into_inner)
    }

    fn write<T>(lock: &RwLock<T>) -> ::std::sync::RwLockWriteGuard<'_, T> {
        lock.write().unwrap_or_else(PoisonError::into_inner)
    }

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn lossy(key: &[u16]) -> String {
        String::from_utf16_lossy(key)
    }

    /// A canonical array index (`0` to `2^32 - 2` without leading zeros).
    fn array_index(key: &[u16]) -> Option<u32> {
        if key.is_empty() || key.len() > 10 || (key.len() > 1 && key[0] == 48) {
            return None;
        }
        let mut value: u64 = 0;
        for &unit in key {
            if !(48..=57).contains(&unit) {
                return None;
            }
            value = value * 10 + u64::from(unit - 48);
        }
        (value < 4_294_967_295).then_some(value as u32)
    }

    const OBJECT_PROTOTYPE: &[&str] = & [
        "constructor",
        "__defineGetter__",
        "__defineSetter__",
        "hasOwnProperty",
        "__lookupGetter__",
        "__lookupSetter__",
        "isPrototypeOf",
        "propertyIsEnumerable",
        "toString",
        "valueOf",
        "__proto__",
        "toLocaleString",
    ];
    const ARRAY_PROTOTYPE: &[&str] = & [
        "at", "concat", "copyWithin", "fill", "find", "findIndex", "findLast",
        "findLastIndex", "lastIndexOf", "pop", "push", "reverse", "shift", "unshift", "slice",
        "sort", "splice", "includes", "indexOf", "join", "keys", "entries", "values",
        "forEach", "filter", "flat", "flatMap", "map", "every", "some", "reduce",
        "reduceRight", "toReversed", "toSorted", "toSpliced", "with",
        "toLocaleString",
    ];
    const STRING_PROTOTYPE: &[&str] = & [
        "anchor", "at", "big", "blink", "bold", "charAt", "charCodeAt", "codePointAt",
        "concat", "endsWith", "fontcolor", "fontsize", "fixed", "includes", "indexOf",
        "isWellFormed", "italics", "lastIndexOf", "link", "localeCompare", "match",
        "matchAll", "normalize", "padEnd", "padStart", "repeat", "replace", "replaceAll",
        "search", "slice", "small", "split", "strike", "sub", "substr", "substring", "sup",
        "startsWith", "toWellFormed", "trim", "trimStart", "trimLeft", "trimEnd", "trimRight",
        "toLocaleLowerCase", "toLocaleUpperCase", "toLowerCase", "toUpperCase", "toString",
        "valueOf",
    ];
    const NUMBER_PROTOTYPE: &[&str] = & ["toExponential", "toFixed", "toPrecision"];

    /// Whether values of this kind inherit `key` from their prototype (the built-in
    /// prototypes of the Node version this was checked against): `in` finds it, and reading
    /// it as a value (a function) is not modelled.
    fn inherited(value: &Value, key: &[u16]) -> bool {
        let named = |list: &[&str]| list.iter().any(|name| name.encode_utf16().eq(key.iter().copied()));
        named(OBJECT_PROTOTYPE)
            || match value {
                Value::Array(_) => named(ARRAY_PROTOTYPE),
                Value::Text(_) => named(STRING_PROTOTYPE),
                Value::Number(_) => named(NUMBER_PROTOTYPE),
                _ => false,
            }
    }

    fn unsupported_inherited(key: &[u16]) -> ! {
        panic!(
            "reading or testing the inherited property {:?} of a dynamically typed value is unsupported",
            lossy(key)
        )
    }

    type Thrown = super::__tsr_error::Error;

    /// A `TypeError` with V8's message.
    fn type_error(message: Vec<u16>) -> Thrown {
        super::__tsr_error::Error::new("TypeError", message)
    }

    fn joined(parts: &[&[u16]]) -> Vec<u16> {
        parts.concat()
    }

    /// `undefined` or `null`, as V8 names them in messages.
    fn empty_name(value: &Value) -> &'static str {
        if matches!(value, Value::Null) { "null" } else { "undefined" }
    }

    fn not_object() -> Thrown {
        type_error(units("Cannot convert undefined or null to object"))
    }

    /// An error a program without a `catch` cannot handle: it ends the program as an uncaught
    /// exception does.
    pub fn uncaught<T>(result: Result<T, Thrown>) -> T {
        match result {
            Ok(value) => value,
            Err(error) => panic!("Uncaught {error}"),
        }
    }

    impl Value {
        pub fn text(units: &[u16]) -> Self {
            Self::Text(units.to_vec())
        }

        pub fn array(items: Vec<Value>) -> Self {
            Self::Array(Arc::new(RwLock::new(items)))
        }

        /// An object literal: each key set in turn (a repeated key keeps its first position).
        pub fn object(entries: Vec<(Vec<u16>, Value)>) -> Self {
            let mut object = Object::default();
            for (key, value) in entries {
                object.insert(&key, value);
            }
            Self::Object(Arc::new(RwLock::new(object)))
        }

        /// `typeof value`.
        pub fn type_of(&self) -> &'static str {
            match self {
                Self::Undefined => "undefined",
                Self::Null | Self::Array(_) | Self::Object(_) => "object",
                Self::Bool(_) => "boolean",
                Self::Number(_) => "number",
                Self::Text(_) => "string",
            }
        }

        pub fn type_text(&self) -> Vec<u16> {
            units(self.type_of())
        }

        pub fn is_undefined(&self) -> bool {
            matches!(self, Self::Undefined)
        }

        pub fn is_null(&self) -> bool {
            matches!(self, Self::Null)
        }

        /// `value == null`.
        pub fn is_nullish(&self) -> bool {
            matches!(self, Self::Undefined | Self::Null)
        }

        /// `Array.isArray(value)`.
        pub fn is_array(&self) -> bool {
            matches!(self, Self::Array(_))
        }

        /// ToBoolean.
        pub fn truthy(&self) -> bool {
            match self {
                Self::Undefined | Self::Null => false,
                Self::Bool(value) => *value,
                Self::Number(value) => *value != 0.0 && !value.is_nan(),
                Self::Text(value) => !value.is_empty(),
                Self::Array(_) | Self::Object(_) => true,
            }
        }

        /// `===`: numbers by IEEE equality, strings by code units, arrays and objects by identity.
        pub fn strict_equals(&self, other: &Self) -> bool {
            match (self, other) {
                (Self::Undefined, Self::Undefined) | (Self::Null, Self::Null) => true,
                (Self::Bool(a), Self::Bool(b)) => a == b,
                (Self::Number(a), Self::Number(b)) => a == b,
                (Self::Text(a), Self::Text(b)) => a == b,
                (Self::Array(a), Self::Array(b)) => Arc::ptr_eq(a, b),
                (Self::Object(a), Self::Object(b)) => Arc::ptr_eq(a, b),
                _ => false,
            }
        }

        /// The number TypeScript proved this value is.
        pub fn as_number(&self) -> f64 {
            match self {
                Self::Number(value) => *value,
                other => panic!("expected a number, got {}", other.type_of()),
            }
        }

        pub fn as_bool(&self) -> bool {
            match self {
                Self::Bool(value) => *value,
                other => panic!("expected a boolean, got {}", other.type_of()),
            }
        }

        pub fn as_text(&self) -> Vec<u16> {
            match self {
                Self::Text(value) => value.clone(),
                other => panic!("expected a string, got {}", other.type_of()),
            }
        }

        /// `value[key]` / `value.key`.
        pub fn get(&self, key: &[u16]) -> Result<Value, Thrown> {
            match self {
                Self::Undefined | Self::Null => {
                    return Err(type_error(joined(&[
                        &units("Cannot read properties of "),
                        &units(empty_name(self)),
                        &units(" (reading '"),
                        key,
                        &units("')"),
                    ])));
                }
                Self::Object(object) => {
                    if let Some(value) = read(object).get(key) {
                        return Ok(value.clone());
                    }
                }
                Self::Array(items) => {
                    let items = read(items);
                    if let Some(index) = array_index(key) {
                        return Ok(items.get(index as usize).cloned().unwrap_or(Value::Undefined));
                    }
                    if key == units("length").as_slice() {
                        return Ok(Value::Number(items.len() as f64));
                    }
                }
                Self::Text(text) => {
                    if let Some(index) = array_index(key) {
                        return Ok(text
                            .get(index as usize)
                            .map_or(Value::Undefined, |&unit| Value::Text(::std::vec![unit])));
                    }
                    if key == units("length").as_slice() {
                        return Ok(Value::Number(text.len() as f64));
                    }
                }
                Self::Bool(_) | Self::Number(_) => {}
            }
            if inherited(self, key) {
                unsupported_inherited(key);
            }
            Ok(Value::Undefined)
        }

        /// `value[number]`.
        pub fn get_at(&self, key: f64) -> Result<Value, Thrown> {
            self.get(&number_text(key))
        }

        /// `value[key] = item` (strict mode).
        pub fn set(&self, key: &[u16], item: Value) -> Result<(), Thrown> {
            match self {
                Self::Object(object) => {
                    let mut object = write(object);
                    if object.get(key).is_none() && key == units("__proto__").as_slice() {
                        panic!("setting __proto__ of a dynamically typed object is unsupported");
                    }
                    object.insert(key, item);
                }
                Self::Array(items) => {
                    let mut items = write(items);
                    match array_index(key) {
                        Some(index) if (index as usize) < items.len() => items[index as usize] = item,
                        Some(index) if index as usize == items.len() => items.push(item),
                        _ => panic!(
                            "setting {:?} of a dynamically typed array (a hole, its length or a named property) is unsupported",
                            lossy(key)
                        ),
                    }
                }
                Self::Undefined | Self::Null => {
                    return Err(type_error(joined(&[
                        &units("Cannot set properties of "),
                        &units(empty_name(self)),
                        &units(" (setting '"),
                        key,
                        &units("')"),
                    ])));
                }
                Self::Text(text) if self.text_own(text, key) => {
                    return Err(type_error(joined(&[
                        &units("Cannot assign to read only property '"),
                        key,
                        &units("' of string '"),
                        text,
                        &units("'"),
                    ])));
                }
                _ => {
                    return Err(type_error(joined(&[
                        &units("Cannot create property '"),
                        key,
                        &units("' on "),
                        &units(self.type_of()),
                        &units(" '"),
                        &self.to_text(),
                        &units("'"),
                    ])));
                }
            }
            Ok(())
        }

        pub fn set_at(&self, key: f64, item: Value) -> Result<(), Thrown> {
            self.set(&number_text(key), item)
        }

        /// Whether `key` is an own property of a string (an index or `length`).
        fn text_own(&self, text: &[u16], key: &[u16]) -> bool {
            array_index(key).is_some_and(|index| (index as usize) < text.len())
                || key == units("length").as_slice()
        }

        /// `delete value[key]` (strict mode).
        pub fn delete(&self, key: &[u16]) -> Result<bool, Thrown> {
            match self {
                Self::Object(object) => {
                    write(object).remove(key);
                    Ok(true)
                }
                Self::Undefined | Self::Null => Err(not_object()),
                Self::Text(text) if self.text_own(text, key) => Err(type_error(joined(&[
                    &units("Cannot delete property '"),
                    key,
                    &units("' of [object String]"),
                ]))),
                Self::Array(items)
                    if array_index(key).is_some_and(|index| (index as usize) < read(items).len())
                        || key == units("length").as_slice() =>
                {
                    panic!(
                        "deleting {:?} of a dynamically typed array (a hole or its length) is unsupported",
                        lossy(key)
                    )
                }
                _ => Ok(true),
            }
        }

        /// `key in value`.
        pub fn has(&self, key: &[u16]) -> Result<bool, Thrown> {
            let own = match self {
                Self::Object(object) => read(object).get(key).is_some(),
                Self::Array(items) => {
                    array_index(key).is_some_and(|index| (index as usize) < read(items).len())
                        || key == units("length").as_slice()
                }
                _ => {
                    return Err(type_error(joined(&[
                        &units("Cannot use 'in' operator to search for '"),
                        key,
                        &units("' in "),
                        &self.to_text(),
                    ])));
                }
            };
            // An inherited name (`'toString' in value`) is found on the prototype.
            Ok(own || inherited(self, key))
        }

        /// `Object.hasOwn(value, key)` and `value.hasOwnProperty(key)`.
        pub fn has_own(&self, key: &[u16]) -> Result<bool, Thrown> {
            Ok(match self {
                Self::Undefined | Self::Null => return Err(not_object()),
                Self::Object(object) => read(object).get(key).is_some(),
                Self::Array(items) => {
                    array_index(key).is_some_and(|index| (index as usize) < read(items).len())
                        || key == units("length").as_slice()
                }
                Self::Text(text) => self.text_own(text, key),
                Self::Bool(_) | Self::Number(_) => false,
            })
        }

        /// `value.hasOwnProperty(key)`: an own `hasOwnProperty` would be called instead.
        pub fn has_own_property(&self, key: &[u16]) -> Result<bool, Thrown> {
            let method = units("hasOwnProperty");
            if self.is_nullish() {
                return self.get(&method).map(|_| false);
            }
            if self.has_own(&method)? {
                panic!("calling an own hasOwnProperty property of a dynamically typed value is unsupported");
            }
            self.has_own(key)
        }

        /// `value.toString()`: `String(value)` for plain data, which has no own `toString`.
        pub fn call_to_string(&self) -> Result<Vec<u16>, Thrown> {
            let method = units("toString");
            if self.is_nullish() {
                return self.get(&method).map(|_| Vec::new());
            }
            if let Self::Object(object) = self
                && read(object).get(&method).is_some()
            {
                panic!("calling an own toString property of a dynamically typed value is unsupported");
            }
            Ok(self.to_text())
        }

        /// `value.constructor === Object` (`Array`, `String`, `Number`, `Boolean`): the built-in
        /// constructor a plain value inherits.
        pub fn constructor_is(&self, name: &str) -> Result<bool, Thrown> {
            let method = units("constructor");
            if self.is_nullish() {
                return self.get(&method).map(|_| false);
            }
            if let Self::Object(object) = self
                && read(object).get(&method).is_some()
            {
                panic!("comparing an own constructor property of a dynamically typed value is unsupported");
            }
            Ok(name
                == match self {
                    Self::Object(_) => "Object",
                    Self::Array(_) => "Array",
                    Self::Text(_) => "String",
                    Self::Number(_) => "Number",
                    _ => "Boolean",
                })
        }

        /// `Object.keys(value)`.
        pub fn keys(&self) -> Result<Vec<Vec<u16>>, Thrown> {
            Ok(match self {
                Self::Undefined | Self::Null => return Err(not_object()),
                Self::Object(object) => {
                    let object = read(object);
                    object.order().into_iter().map(|at| object.keys[at].clone()).collect()
                }
                Self::Array(items) => (0..read(items).len()).map(|index| number_text(index as f64)).collect(),
                Self::Text(text) => (0..text.len()).map(|index| number_text(index as f64)).collect(),
                Self::Bool(_) | Self::Number(_) => Vec::new(),
            })
        }

        /// `Object.values(value)`.
        pub fn values(&self) -> Result<Vec<Value>, Thrown> {
            Ok(self.entries()?.into_iter().map(|(_, value)| value).collect())
        }

        /// `Object.entries(value)`.
        pub fn entries(&self) -> Result<Vec<(Vec<u16>, Value)>, Thrown> {
            Ok(match self {
                Self::Object(object) => {
                    let object = read(object);
                    object
                        .order()
                        .into_iter()
                        .map(|at| (object.keys[at].clone(), object.values[at].clone()))
                        .collect()
                }
                Self::Array(items) => read(items)
                    .iter()
                    .enumerate()
                    .map(|(index, item)| (number_text(index as f64), item.clone()))
                    .collect(),
                Self::Text(text) => text
                    .iter()
                    .enumerate()
                    .map(|(index, &unit)| (number_text(index as f64), Value::Text(::std::vec![unit])))
                    .collect(),
                Self::Undefined | Self::Null => return Err(not_object()),
                Self::Bool(_) | Self::Number(_) => Vec::new(),
            })
        }

        /// `array.push(item)`: the new length.
        pub fn push(&self, item: Value) -> f64 {
            match self {
                Self::Array(items) => {
                    let mut items = write(items);
                    items.push(item);
                    items.len() as f64
                }
                other => panic!("push of a dynamically typed {} is unsupported", other.type_of()),
            }
        }

        /// The elements of an array, for the array methods that read it (TypeScript proved it
        /// an array).
        pub fn snapshot(&self) -> Vec<Value> {
            match self {
                Self::Array(items) => read(items).clone(),
                other => panic!("expected an array, got {}", other.type_of()),
            }
        }

        /// A relative index (`slice`, `at`, `indexOf`'s start): negative counts from `length`.
        fn relative(position: f64, length: usize) -> usize {
            let position = if position.is_nan() { 0.0 } else { position.trunc() };
            if position < 0.0 {
                length.saturating_sub((-position).min(usize::MAX as f64) as usize)
            } else {
                (position.min(usize::MAX as f64) as usize).min(length)
            }
        }

        /// `array.join(separator)` (`,` when `separator` is `None`).
        pub fn join(&self, separator: Option<&[u16]>) -> Vec<u16> {
            let items = self.snapshot();
            let mut out = Vec::new();
            let mut open = ::std::vec![self.identity()];
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    match separator {
                        Some(separator) => out.extend_from_slice(separator),
                        None => out.push(44),
                    }
                }
                if !item.is_nullish() {
                    item.write_text(&mut out, &mut open);
                }
            }
            out
        }

        fn identity(&self) -> *const () {
            match self {
                Self::Array(items) => Arc::as_ptr(items).cast::<()>(),
                Self::Object(object) => Arc::as_ptr(object).cast::<()>(),
                _ => ::core::ptr::null(),
            }
        }

        /// `array.indexOf(value, from)` (strict equality).
        pub fn index_of(&self, value: &Value, from: Option<f64>) -> f64 {
            let items = self.snapshot();
            let start = from.map_or(0, |from| Self::relative(from, items.len()));
            items[start..]
                .iter()
                .position(|item| item.strict_equals(value))
                .map_or(-1.0, |at| (start + at) as f64)
        }

        /// `array.lastIndexOf(value, from)` (strict equality).
        pub fn last_index_of(&self, value: &Value, from: Option<f64>) -> f64 {
            let items = self.snapshot();
            let length = items.len();
            let end = match from {
                None => length,
                Some(from) => {
                    let from = if from.is_nan() { 0.0 } else { from.trunc() };
                    if from < 0.0 {
                        let back = (-from).min(usize::MAX as f64) as usize;
                        if back > length {
                            return -1.0;
                        }
                        length - back + 1
                    } else {
                        (from.min(usize::MAX as f64) as usize).saturating_add(1).min(length)
                    }
                }
            };
            items[..end]
                .iter()
                .rposition(|item| item.strict_equals(value))
                .map_or(-1.0, |at| at as f64)
        }

        /// `array.includes(value, from)` (SameValueZero: `NaN` finds `NaN`).
        pub fn includes(&self, value: &Value, from: Option<f64>) -> bool {
            let items = self.snapshot();
            let start = from.map_or(0, |from| Self::relative(from, items.len()));
            items[start..].iter().any(|item| match (item, value) {
                (Self::Number(a), Self::Number(b)) => a == b || a.is_nan() && b.is_nan(),
                _ => item.strict_equals(value),
            })
        }

        /// `array.slice(start, end)`: a new array.
        pub fn slice(&self, start: Option<f64>, end: Option<f64>) -> Value {
            let items = self.snapshot();
            let length = items.len();
            let start = start.map_or(0, |start| Self::relative(start, length));
            let end = end.map_or(length, |end| Self::relative(end, length)).max(start);
            Value::array(items[start..end].to_vec())
        }

        /// `array.at(index)`.
        pub fn at(&self, index: f64) -> Value {
            let items = self.snapshot();
            let index = if index.is_nan() { 0.0 } else { index.trunc() };
            let at = if index < 0.0 { items.len() as f64 + index } else { index };
            if at < 0.0 || at >= items.len() as f64 {
                Value::Undefined
            } else {
                items[at as usize].clone()
            }
        }

        /// `array.concat(...items)`: a new array; array arguments are spread one level.
        pub fn concat(&self, others: Vec<Value>) -> Value {
            let mut items = self.snapshot();
            for other in others {
                match &other {
                    Self::Array(more) => items.extend(read(more).iter().cloned()),
                    _ => items.push(other),
                }
            }
            Value::array(items)
        }

        /// The element at `index` of an array a `for...of` loop walks, or `None` past its
        /// current end (the loop reads the length again before every step, as JavaScript does).
        pub fn iterate(&self, index: usize) -> Option<Value> {
            match self {
                Self::Array(items) => read(items).get(index).cloned(),
                other => panic!(
                    "for...of over a dynamically typed {} is unsupported (only arrays)",
                    other.type_of()
                ),
            }
        }

        /// `String(value)`.
        pub fn to_text(&self) -> Vec<u16> {
            let mut out = Vec::new();
            let mut open = Vec::new();
            self.write_text(&mut out, &mut open);
            out
        }

        fn write_text(&self, out: &mut Vec<u16>, open: &mut Vec<*const ()>) {
            match self {
                Self::Undefined => out.extend(units("undefined")),
                Self::Null => out.extend(units("null")),
                Self::Bool(value) => out.extend(units(if *value { "true" } else { "false" })),
                Self::Number(value) => out.extend(number_text(*value)),
                Self::Text(value) => out.extend_from_slice(value),
                Self::Object(object) => {
                    let object = read(object);
                    if object.get(&units("toString")).is_some() || object.get(&units("valueOf")).is_some() {
                        panic!("converting a dynamically typed object with its own toString or valueOf to a primitive is unsupported");
                    }
                    out.extend(units("[object Object]"));
                }
                Self::Array(items) => {
                    // Array.prototype.join: a cycle is joined as the empty string.
                    let id = Arc::as_ptr(items).cast::<()>();
                    if open.contains(&id) {
                        return;
                    }
                    open.push(id);
                    let items: Vec<Value> = read(items).clone();
                    for (index, item) in items.iter().enumerate() {
                        if index > 0 {
                            out.push(44);
                        }
                        if !item.is_nullish() {
                            item.write_text(out, open);
                        }
                    }
                    open.pop();
                }
            }
        }

        /// `Number(value)`.
        pub fn to_number(&self) -> f64 {
            match self {
                Self::Undefined => f64::NAN,
                Self::Null => 0.0,
                Self::Bool(value) => f64::from(u8::from(*value)),
                Self::Number(value) => *value,
                Self::Text(value) => to_number(value),
                Self::Object(_) => f64::NAN,
                Self::Array(_) => to_number(&self.to_text()),
            }
        }

        /// `Number.isFinite(value)`.
        pub fn is_finite(&self) -> bool {
            matches!(self, Self::Number(value) if value.is_finite())
        }

        /// `Number.isInteger(value)`.
        pub fn is_integer(&self) -> bool {
            matches!(self, Self::Number(value) if value.is_finite() && value.trunc() == *value)
        }

        /// `Number.isSafeInteger(value)`.
        pub fn is_safe_integer(&self) -> bool {
            self.is_integer() && self.as_number().abs() <= 9_007_199_254_740_991.0
        }

        /// `Number.isNaN(value)`.
        pub fn is_nan(&self) -> bool {
            matches!(self, Self::Number(value) if value.is_nan())
        }

        /// `JSON.stringify(value)` written compactly into `out`; false (nothing written) when
        /// the result is `undefined`.
        pub fn json_write(&self, out: &mut Vec<u16>) -> bool {
            let mut open = Vec::new();
            self.json(out, &mut open)
        }

        fn json(&self, out: &mut Vec<u16>, open: &mut Vec<*const ()>) -> bool {
            match self {
                Self::Undefined => return false,
                Self::Null => out.extend(units("null")),
                Self::Bool(value) => out.extend(units(if *value { "true" } else { "false" })),
                Self::Number(value) => {
                    if value.is_finite() {
                        out.extend(number_text(*value));
                    } else {
                        out.extend(units("null"));
                    }
                }
                Self::Text(value) => json_quote(out, value),
                Self::Array(items) => {
                    let id = Arc::as_ptr(items).cast::<()>();
                    if open.contains(&id) {
                        panic!("TypeError: Converting circular structure to JSON");
                    }
                    open.push(id);
                    let items: Vec<Value> = read(items).clone();
                    out.push(91);
                    for (index, item) in items.iter().enumerate() {
                        if index > 0 {
                            out.push(44);
                        }
                        if !item.json(out, open) {
                            out.extend(units("null"));
                        }
                    }
                    out.push(93);
                    open.pop();
                }
                Self::Object(object) => {
                    let id = Arc::as_ptr(object).cast::<()>();
                    if open.contains(&id) {
                        panic!("TypeError: Converting circular structure to JSON");
                    }
                    open.push(id);
                    let entries = self.entries().unwrap_or_default();
                    out.push(123);
                    let mut first = true;
                    for (key, value) in entries {
                        if value.is_undefined() {
                            continue;
                        }
                        if !first {
                            out.push(44);
                        }
                        first = false;
                        json_quote(out, &key);
                        out.push(58);
                        value.json(out, open);
                    }
                    out.push(125);
                    open.pop();
                }
            }
            true
        }

        /// `JSON.stringify(value)` of a value TypeScript types as defined: the string (a
        /// value that turns out to be `undefined` panics).
        pub fn json_text(&self) -> Vec<u16> {
            let mut out = Vec::new();
            if !self.json_write(&mut out) {
                panic!("JSON.stringify returned undefined where a string was expected");
            }
            out
        }

        /// `JSON.stringify(value)`: `None` for `undefined`.
        pub fn json_optional(&self) -> Option<Vec<u16>> {
            let mut out = Vec::new();
            self.json_write(&mut out).then_some(out)
        }
    }

    fn number_text(value: f64) -> Vec<u16> {
        super::__TSR_INT__::number_text(value)
    }

    fn to_number(text: &[u16]) -> f64 {
        super::__TSR_TEXT__::to_number(text)
    }

    fn json_quote(out: &mut Vec<u16>, text: &[u16]) {
        super::__TSR_TEXT__::json_quote(out, text);
    }

    /// `JSON.parse(text)`: V8's parser, with its SyntaxError messages.
    pub fn json_parse(text: &[u16]) -> Result<Value, super::__tsr_error::Error> {
        let mut parser = Parser { text, at: 0 };
        let value = parser.value()?;
        parser.space();
        if parser.at < text.len() {
            return Err(parser.positioned("Unexpected non-whitespace character after JSON"));
        }
        Ok(value)
    }

    struct Parser<'a> {
        text: &'a [u16],
        at: usize,
    }

    type Parsed<T> = Result<T, super::__tsr_error::Error>;

    impl Parser<'_> {
        fn error(message: Vec<u16>) -> super::__tsr_error::Error {
            super::__tsr_error::Error::new("SyntaxError", message)
        }

        fn peek(&self) -> Option<u16> {
            self.text.get(self.at).copied()
        }

        fn space(&mut self) {
            while matches!(self.peek(), Some(32 | 9 | 10 | 13)) {
                self.at += 1;
            }
        }

        /// `<what> in JSON at position N (line L column C)`.
        fn located(&self, what: &str) -> super::__tsr_error::Error {
            self.positioned(&::std::format!("{what} in JSON"))
        }

        /// `<what> at position N (line L column C)`.
        fn positioned(&self, what: &str) -> super::__tsr_error::Error {
            let mut line = 1;
            let mut start = 0;
            let mut index = 0;
            while index < self.at {
                match self.text[index] {
                    13 if self.text.get(index + 1) == Some(&10) => {
                        index += 1;
                        line += 1;
                        start = index + 1;
                    }
                    10 | 13 => {
                        line += 1;
                        start = index + 1;
                    }
                    _ => {}
                }
                index += 1;
            }
            let column = self.at - start + 1;
            Self::error(units(&::std::format!(
                "{what} at position {} (line {line} column {column})",
                self.at
            )))
        }

        /// V8's message for an unexpected character where a value or a token was expected.
        fn unexpected(&self) -> super::__tsr_error::Error {
            let Some(unit) = self.peek() else {
                return Self::error(units("Unexpected end of JSON input"));
            };
            if matches!(unit, 34) {
                return self.located("Unexpected string");
            }
            if matches!(unit, 45 | 48..=57) {
                return self.located("Unexpected number");
            }
            for special in ["NaN", "Infinity", "undefined", "[object Object]"] {
                if self.text.iter().copied().eq(special.encode_utf16()) {
                    return Self::error(units(&::std::format!("\"{special}\" is not valid JSON")));
                }
            }
            const CONTEXT: usize = 10;
            let length = self.text.len();
            let pos = self.at;
            let mut message = units("Unexpected token '");
            message.push(unit);
            message.extend(units("', "));
            if length <= CONTEXT * 2 {
                message.push(34);
                message.extend_from_slice(self.text);
                message.push(34);
            } else if pos < CONTEXT {
                message.push(34);
                message.extend_from_slice(&self.text[..(pos + CONTEXT).min(length)]);
                message.extend(units("\"..."));
            } else if pos < length - CONTEXT {
                message.extend(units("...\""));
                message.extend_from_slice(&self.text[pos - CONTEXT..pos + CONTEXT]);
                message.extend(units("\"..."));
            } else {
                message.extend(units("...\""));
                message.extend_from_slice(&self.text[pos - CONTEXT..]);
                message.push(34);
            }
            message.extend(units(" is not valid JSON"));
            Self::error(message)
        }

        fn value(&mut self) -> Parsed<Value> {
            self.space();
            match self.peek() {
                Some(34) => Ok(Value::Text(self.string()?)),
                Some(45 | 48..=57) => self.number(),
                Some(123) => self.object(),
                Some(91) => self.array(),
                Some(116) => self.literal("true", Value::Bool(true)),
                Some(102) => self.literal("false", Value::Bool(false)),
                Some(110) => self.literal("null", Value::Null),
                _ => Err(self.unexpected()),
            }
        }

        fn literal(&mut self, word: &str, value: Value) -> Parsed<Value> {
            for unit in word.encode_utf16() {
                if self.peek() != Some(unit) {
                    return Err(self.unexpected());
                }
                self.at += 1;
            }
            Ok(value)
        }

        fn digits(&mut self) -> usize {
            let start = self.at;
            while matches!(self.peek(), Some(48..=57)) {
                self.at += 1;
            }
            self.at - start
        }

        fn number(&mut self) -> Parsed<Value> {
            let start = self.at;
            if self.peek() == Some(45) {
                self.at += 1;
                if !matches!(self.peek(), Some(48..=57)) {
                    return Err(self.located("No number after minus sign"));
                }
            }
            if self.peek() == Some(48) {
                self.at += 1;
                if matches!(self.peek(), Some(48..=57)) {
                    return Err(self.located("Unexpected number"));
                }
            } else {
                self.digits();
            }
            if self.peek() == Some(46) {
                self.at += 1;
                if self.digits() == 0 {
                    return Err(self.located("Unterminated fractional number"));
                }
            }
            if matches!(self.peek(), Some(101 | 69)) {
                self.at += 1;
                if matches!(self.peek(), Some(43 | 45)) {
                    self.at += 1;
                }
                if self.digits() == 0 {
                    return Err(self.located("Exponent part is missing a number"));
                }
            }
            let literal: String = self.text[start..self.at].iter().map(|&unit| unit as u8 as char).collect();
            Ok(Value::Number(literal.parse::<f64>().unwrap_or(f64::NAN)))
        }

        fn string(&mut self) -> Parsed<Vec<u16>> {
            self.at += 1;
            let mut out = Vec::new();
            loop {
                let Some(unit) = self.peek() else {
                    return Err(self.located("Unterminated string"));
                };
                match unit {
                    34 => {
                        self.at += 1;
                        return Ok(out);
                    }
                    92 => {
                        self.at += 1;
                        let Some(escape) = self.peek() else {
                            return Err(self.unexpected());
                        };
                        let simple = match escape {
                            34 => Some(34),
                            92 => Some(92),
                            47 => Some(47),
                            98 => Some(8),
                            102 => Some(12),
                            110 => Some(10),
                            114 => Some(13),
                            116 => Some(9),
                            _ => None,
                        };
                        if let Some(simple) = simple {
                            out.push(simple);
                            self.at += 1;
                            continue;
                        }
                        if escape != 117 {
                            return Err(self.located("Bad escaped character"));
                        }
                        self.at += 1;
                        let mut code: u16 = 0;
                        for _ in 0..4 {
                            let digit = match self.peek() {
                                Some(unit @ 48..=57) => unit - 48,
                                Some(unit @ 97..=102) => unit - 87,
                                Some(unit @ 65..=70) => unit - 55,
                                _ => return Err(self.located("Bad Unicode escape")),
                            };
                            code = code * 16 + digit;
                            self.at += 1;
                        }
                        out.push(code);
                    }
                    0..=31 => return Err(self.located("Bad control character in string literal")),
                    _ => {
                        out.push(unit);
                        self.at += 1;
                    }
                }
            }
        }

        fn array(&mut self) -> Parsed<Value> {
            self.at += 1;
            let mut items = Vec::new();
            self.space();
            if self.peek() == Some(93) {
                self.at += 1;
                return Ok(Value::array(items));
            }
            loop {
                items.push(self.value()?);
                self.space();
                match self.peek() {
                    Some(44) => self.at += 1,
                    Some(93) => {
                        self.at += 1;
                        return Ok(Value::array(items));
                    }
                    _ => return Err(self.located("Expected ',' or ']' after array element")),
                }
            }
        }

        fn object(&mut self) -> Parsed<Value> {
            self.at += 1;
            let mut object = Object::default();
            self.space();
            if self.peek() == Some(125) {
                self.at += 1;
                return Ok(Value::Object(Arc::new(RwLock::new(object))));
            }
            if self.peek() != Some(34) {
                return Err(self.located("Expected property name or '}'"));
            }
            loop {
                let key = self.string()?;
                self.space();
                if self.peek() != Some(58) {
                    return Err(self.located("Expected ':' after property name"));
                }
                self.at += 1;
                let value = self.value()?;
                object.insert(&key, value);
                self.space();
                match self.peek() {
                    Some(44) => {
                        self.at += 1;
                        self.space();
                        if self.peek() != Some(34) {
                            return Err(self.located("Expected double-quoted property name"));
                        }
                    }
                    Some(125) => {
                        self.at += 1;
                        return Ok(Value::Object(Arc::new(RwLock::new(object))));
                    }
                    _ => return Err(self.located("Expected ',' or '}' after property value")),
                }
            }
        }
    }
}
