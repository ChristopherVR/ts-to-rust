#[allow(dead_code, clippy::all, clippy::pedantic)]
pub mod __tsr_dyn {
    //! Dynamically typed JavaScript values: what a program holds where TypeScript gives no
    //! static shape (`unknown`, `object`, `Record<string, unknown>`, `JSON.parse` results).
    //! A value is `undefined`, `null`, a boolean, a number, a string, an array, a plain object
    //! or a built-in function read from a prototype (`value.toString`). Arrays and objects are
    //! shared handles: copying a value aliases them, `===` compares
    //! identity, and a change through one alias is seen by all. An array element is a slot
    //! that may be a hole. Objects keep JavaScript's own-property order: integer keys
    //! ascending, then the other keys in insertion order. The built-in prototypes are modelled
    //! by name (the Node version the tables were checked against); accessors (`__proto__`),
    //! inherited symbols and calling built-in functions read as values are not, and panic instead of
    //! guessing. Operations JavaScript throws a `TypeError` from return it as an `Err`.

    use ::std::sync::{Arc, PoisonError, RwLock};
    use ::std::vec::Vec;

    pub enum Value {
        Undefined,
        Null,
        Bool(bool),
        Number(f64),
        Text(Vec<u16>),
        Array(Arc<Array>),
        Object(Arc<RwLock<Object>>),
        /// A built-in function: its row in `BUILTINS`.
        Function(u16),
        /// A caught built-in error, symbol or bigint behind an unknown binding.
        Reason(Arc<Thrown>),
        /// An object the program also holds with its static type: a class instance, a `Date`,
        /// a `Map` or a `Set`.
        Host(Arc<dyn HostObject>),
    }

    /// What a `never` parameter takes. Nothing can look at such a value: it is one of the
    /// program's own type again where a function of that type takes it out.
    #[derive(Clone)]
    pub struct Held(Arc<dyn ::core::any::Any + Send + Sync>);

    impl Held {
        pub fn new<T: Send + Sync + 'static>(value: T) -> Self {
            Self(Arc::new(value))
        }

        pub fn get<T: ::core::clone::Clone + 'static>(&self) -> T {
            match self.0.downcast_ref::<T>() {
                Some(value) => value.clone(),
                None => panic!("a function was passed a value of a type it does not take"),
            }
        }
    }

    /// Reads an object again while it is alive, without keeping it alive.
    pub type Watch = ::std::boxed::Box<dyn Fn() -> Option<Value> + Send + Sync>;

    /// What a dynamic value can do with an object of the program. Reading a property reads
    /// the object at that moment, as JavaScript does.
    pub trait HostObject: ::core::any::Any + Send + Sync {
        /// The object's address: its identity.
        fn address(&self) -> usize;
        /// The object as a key of a weak collection.
        fn watch(&self) -> Option<Watch> {
            None
        }
        /// The name of the object's constructor.
        fn constructor(&self) -> &'static str;
        /// The own enumerable string-keyed properties, in order.
        fn keys(&self) -> Vec<Vec<u16>>;
        /// An own property, or an inherited one the dynamic value can read.
        fn property(&self, key: &[u16]) -> Option<Value>;
        /// `object[key] = item` of a property that holds such a value; false where the object
        /// cannot take it.
        fn assign(&self, _key: &[u16], _item: &Value) -> bool {
            false
        }
        /// `key in value` beyond its own keys: a prototype member.
        fn inherits(&self, key: &[u16]) -> bool;
        /// Whether every own property can be read, so `JSON.stringify` can write the object
        /// property by property.
        fn readable(&self) -> bool {
            false
        }
        /// `JSON.stringify(value)` of an object that is not written property by property.
        fn json(&self, out: &mut Vec<u16>) -> Result<(), Thrown>;
        /// What `toJSON` gives a replacer, for the objects that have one.
        fn to_json(&self) -> Option<Value> {
            None
        }
        /// `String(value)`.
        fn text(&self) -> Vec<u16>;
        /// `Number(value)`.
        fn number(&self) -> f64 {
            to_number(&self.text())
        }
        /// The function called with the elements of `arguments`, where the object is a function.
        fn call(&self, _arguments: &Value) -> Option<Result<Value, Thrown>> {
            None
        }
        /// Whether the object's class has a method of this name.
        fn takes(&self, _key: &[u16]) -> bool {
            false
        }
        /// That method called with the elements of `arguments`.
        fn invoke(&self, _key: &[u16], _arguments: &Value) -> Option<Result<Value, Thrown>> {
            None
        }
        /// The console runtime's tree of the object, where the program can show it.
        fn shown(&self, _path: &mut Vec<usize>) -> Option<::std::boxed::Box<dyn ::core::any::Any>> {
            None
        }
    }

    /// A method of an object's class about to be called (`service.run()` of an `any` value).
    struct Method {
        object: Arc<dyn HostObject>,
        key: Vec<u16>,
    }

    impl HostObject for Method {
        fn address(&self) -> usize {
            self.object.address()
        }
        fn constructor(&self) -> &'static str {
            "function"
        }
        fn keys(&self) -> Vec<Vec<u16>> {
            Vec::new()
        }
        fn property(&self, _key: &[u16]) -> Option<Value> {
            None
        }
        fn inherits(&self, _key: &[u16]) -> bool {
            false
        }
        fn json(&self, _out: &mut Vec<u16>) -> Result<(), Thrown> {
            Ok(())
        }
        fn text(&self) -> Vec<u16> {
            self.key.clone()
        }
        fn call(&self, arguments: &Value) -> Option<Result<Value, Thrown>> {
            self.object.invoke(&self.key, arguments)
        }
    }

    /// `undefined`, as a variable nothing was assigned to holds.
    impl ::core::default::Default for Value {
        fn default() -> Self {
            Self::Undefined
        }
    }

    pub struct Array {
        // Only indexed elements participate in length, holes and array copies.
        slots: RwLock<Vec<Option<Value>>>,
        properties: RwLock<Object>,
    }

    /// The own properties of a plain object, in insertion order.
    #[derive(Default)]
    pub struct Object {
        keys: Vec<Vec<u16>>,
        values: Vec<Value>,
        index: ::std::collections::HashMap<Vec<u16>, usize>,
        // The program's symbol ids carry identity independently of their descriptions.
        // String enumeration and JSON serialization never visit this insertion order.
        symbols: Vec<(u64, Value)>,
        // Made by `Object.create(null)`: it has no prototype and inherits nothing.
        bare: bool,
    }

    fn insert_symbol(entries: &mut Vec<(u64, Value)>, id: u64, item: Value) {
        if let Some((_, existing)) = entries.iter_mut().find(|(key, _)| *key == id) {
            *existing = item;
        } else {
            entries.push((id, item));
        }
    }

    impl Object {
        pub fn define(&mut self, key: Vec<u16>, value: Value) {
            self.insert(&key, value);
        }

        pub fn define_symbol(&mut self, id: u64, value: Value) {
            insert_symbol(&mut self.symbols, id, value);
        }

        /// CopyDataProperties takes the current own enumerable values, including symbols.
        pub fn spread(&mut self, source: &Value) {
            if source.is_nullish() { return; }
            for (key, value) in source.entries().expect("non-nullish spread source") {
                self.define(key, value);
            }
            source.read_symbols(|entries| {
                for (id, value) in entries {
                    self.define_symbol(*id, value.clone());
                }
            }).expect("non-nullish spread source");
        }

        /// `Object.create(null)`.
        pub fn without_prototype() -> Value {
            Self { bare: true, ..Self::default() }.finish()
        }

        pub fn finish(self) -> Value {
            Value::Object(Arc::new(RwLock::new(self)))
        }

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
                Self::Function(row) => Self::Function(*row),
                Self::Reason(reason) => Self::Reason(reason.clone()),
                Self::Host(object) => Self::Host(Arc::clone(object)),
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
                Self::Reason(reason) => write!(f, "{reason}"),
                Self::Function(row) => write!(f, "[function {}]", BUILTINS[*row as usize].3),
                Self::Host(object) => write!(f, "[object {}]", object.constructor()),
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

    fn is(key: &[u16], name: &str) -> bool {
        name.encode_utf16().eq(key.iter().copied())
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

    /// The longest array the runtime stores densely: a write past it (which would make
    /// JavaScript keep a sparse array) panics.
    pub(super) const DENSE_LIMIT: usize = 1 << 26;

    /// The built-in functions of the prototypes: the prototype holding the property, its key,
    /// and the function's owner (`""` for a constructor), name and `length`. Generated from
    /// `Object.getOwnPropertyNames` of the prototypes in Node 24; `trimLeft` and `trimRight`
    /// are the functions `trimStart` and `trimEnd`.
    const BUILTINS: &[(&str, &str, &str, &str, u8)] = &[
            ("Object", "constructor", "", "Object", 1),
            ("Object", "__defineGetter__", "Object", "__defineGetter__", 2),
            ("Object", "__defineSetter__", "Object", "__defineSetter__", 2),
            ("Object", "hasOwnProperty", "Object", "hasOwnProperty", 1),
            ("Object", "__lookupGetter__", "Object", "__lookupGetter__", 1),
            ("Object", "__lookupSetter__", "Object", "__lookupSetter__", 1),
            ("Object", "isPrototypeOf", "Object", "isPrototypeOf", 1),
            ("Object", "propertyIsEnumerable", "Object", "propertyIsEnumerable", 1),
            ("Object", "toString", "Object", "toString", 0),
            ("Object", "valueOf", "Object", "valueOf", 0),
            ("Object", "toLocaleString", "Object", "toLocaleString", 0),
            ("Array", "constructor", "", "Array", 1),
            ("Array", "at", "Array", "at", 1),
            ("Array", "concat", "Array", "concat", 1),
            ("Array", "copyWithin", "Array", "copyWithin", 2),
            ("Array", "fill", "Array", "fill", 1),
            ("Array", "find", "Array", "find", 1),
            ("Array", "findIndex", "Array", "findIndex", 1),
            ("Array", "findLast", "Array", "findLast", 1),
            ("Array", "findLastIndex", "Array", "findLastIndex", 1),
            ("Array", "lastIndexOf", "Array", "lastIndexOf", 1),
            ("Array", "pop", "Array", "pop", 0),
            ("Array", "push", "Array", "push", 1),
            ("Array", "reverse", "Array", "reverse", 0),
            ("Array", "shift", "Array", "shift", 0),
            ("Array", "unshift", "Array", "unshift", 1),
            ("Array", "slice", "Array", "slice", 2),
            ("Array", "sort", "Array", "sort", 1),
            ("Array", "splice", "Array", "splice", 2),
            ("Array", "includes", "Array", "includes", 1),
            ("Array", "indexOf", "Array", "indexOf", 1),
            ("Array", "join", "Array", "join", 1),
            ("Array", "keys", "Array", "keys", 0),
            ("Array", "entries", "Array", "entries", 0),
            ("Array", "values", "Array", "values", 0),
            ("Array", "forEach", "Array", "forEach", 1),
            ("Array", "filter", "Array", "filter", 1),
            ("Array", "flat", "Array", "flat", 0),
            ("Array", "flatMap", "Array", "flatMap", 1),
            ("Array", "map", "Array", "map", 1),
            ("Array", "every", "Array", "every", 1),
            ("Array", "some", "Array", "some", 1),
            ("Array", "reduce", "Array", "reduce", 1),
            ("Array", "reduceRight", "Array", "reduceRight", 1),
            ("Array", "toReversed", "Array", "toReversed", 0),
            ("Array", "toSorted", "Array", "toSorted", 1),
            ("Array", "toSpliced", "Array", "toSpliced", 2),
            ("Array", "with", "Array", "with", 2),
            ("Array", "toLocaleString", "Array", "toLocaleString", 0),
            ("Array", "toString", "Array", "toString", 0),
            ("String", "constructor", "", "String", 1),
            ("String", "anchor", "String", "anchor", 1),
            ("String", "at", "String", "at", 1),
            ("String", "big", "String", "big", 0),
            ("String", "blink", "String", "blink", 0),
            ("String", "bold", "String", "bold", 0),
            ("String", "charAt", "String", "charAt", 1),
            ("String", "charCodeAt", "String", "charCodeAt", 1),
            ("String", "codePointAt", "String", "codePointAt", 1),
            ("String", "concat", "String", "concat", 1),
            ("String", "endsWith", "String", "endsWith", 1),
            ("String", "fontcolor", "String", "fontcolor", 1),
            ("String", "fontsize", "String", "fontsize", 1),
            ("String", "fixed", "String", "fixed", 0),
            ("String", "includes", "String", "includes", 1),
            ("String", "indexOf", "String", "indexOf", 1),
            ("String", "isWellFormed", "String", "isWellFormed", 0),
            ("String", "italics", "String", "italics", 0),
            ("String", "lastIndexOf", "String", "lastIndexOf", 1),
            ("String", "link", "String", "link", 1),
            ("String", "localeCompare", "String", "localeCompare", 1),
            ("String", "match", "String", "match", 1),
            ("String", "matchAll", "String", "matchAll", 1),
            ("String", "normalize", "String", "normalize", 0),
            ("String", "padEnd", "String", "padEnd", 1),
            ("String", "padStart", "String", "padStart", 1),
            ("String", "repeat", "String", "repeat", 1),
            ("String", "replace", "String", "replace", 2),
            ("String", "replaceAll", "String", "replaceAll", 2),
            ("String", "search", "String", "search", 1),
            ("String", "slice", "String", "slice", 2),
            ("String", "small", "String", "small", 0),
            ("String", "split", "String", "split", 2),
            ("String", "strike", "String", "strike", 0),
            ("String", "sub", "String", "sub", 0),
            ("String", "substr", "String", "substr", 2),
            ("String", "substring", "String", "substring", 2),
            ("String", "sup", "String", "sup", 0),
            ("String", "startsWith", "String", "startsWith", 1),
            ("String", "toString", "String", "toString", 0),
            ("String", "toWellFormed", "String", "toWellFormed", 0),
            ("String", "trim", "String", "trim", 0),
            ("String", "trimStart", "String", "trimStart", 0),
            ("String", "trimLeft", "String", "trimStart", 0),
            ("String", "trimEnd", "String", "trimEnd", 0),
            ("String", "trimRight", "String", "trimEnd", 0),
            ("String", "toLocaleLowerCase", "String", "toLocaleLowerCase", 0),
            ("String", "toLocaleUpperCase", "String", "toLocaleUpperCase", 0),
            ("String", "toLowerCase", "String", "toLowerCase", 0),
            ("String", "toUpperCase", "String", "toUpperCase", 0),
            ("String", "valueOf", "String", "valueOf", 0),
            ("Number", "constructor", "", "Number", 1),
            ("Number", "toExponential", "Number", "toExponential", 1),
            ("Number", "toFixed", "Number", "toFixed", 1),
            ("Number", "toPrecision", "Number", "toPrecision", 1),
            ("Number", "toString", "Number", "toString", 1),
            ("Number", "valueOf", "Number", "valueOf", 0),
            ("Number", "toLocaleString", "Number", "toLocaleString", 0),
            ("Boolean", "constructor", "", "Boolean", 1),
            ("Boolean", "toString", "Boolean", "toString", 0),
            ("Boolean", "valueOf", "Boolean", "valueOf", 0)
    ];

    /// Names a function inherits from `Function.prototype` (or has as own properties), which
    /// reading as values is not modelled.
    const FUNCTION_NAMES: &[&str] = &[
        "apply", "bind", "call", "toString", "constructor", "arguments", "caller", "prototype",
    ];

    /// The prototypes a value of this kind inherits from, nearest first.
    fn holders(value: &Value) -> &'static [&'static str] {
        match value {
            Value::Array(_) => &["Array", "Object"],
            Value::Text(_) => &["String", "Object"],
            Value::Number(_) => &["Number", "Object"],
            Value::Bool(_) => &["Boolean", "Object"],
            Value::Object(object) if read(object).bare => &[],
            Value::Object(_) | Value::Reason(_) | Value::Host(_) => &["Object"],
            Value::Undefined | Value::Null | Value::Function(_) => &[],
        }
    }

    /// The built-in function a value of this kind inherits as `key`.
    fn builtin(value: &Value, key: &[u16]) -> Option<u16> {
        holders(value).iter().find_map(|holder| {
            BUILTINS
                .iter()
                .position(|row| row.0 == *holder && is(key, row.1))
                .map(|row| row as u16)
        })
    }

    /// Whether `key` names something a value of this kind inherits (`in` finds it).
    fn inherited(value: &Value, key: &[u16]) -> bool {
        match value {
            Value::Undefined | Value::Null => false,
            Value::Function(_) => {
                FUNCTION_NAMES.iter().any(|name| is(key, name))
                    || BUILTINS.iter().any(|row| row.0 == "Object" && is(key, row.1))
                    || is(key, "__proto__")
            }
            Value::Object(object) if read(object).bare => false,
            _ => builtin(value, key).is_some() || is(key, "__proto__"),
        }
    }

    fn unsupported(what: &str, key: &[u16]) -> ! {
        panic!("{what} {:?} of a dynamically typed value is unsupported", lossy(key))
    }

    type Thrown = super::__tsr_error::Error;

    /// How the interop runtime reads, writes and lists the properties of a caught value the
    /// package threw that stays in JavaScript (an object with a custom prototype, accessors or
    /// symbol keys, or an `Error`): `None` for other caught values. Reads run its getters.
    pub struct Foreign {
        pub get: fn(&Thrown, &[u16]) -> Option<Result<Value, Thrown>>,
        pub set: fn(&Thrown, &[u16], &Value) -> Option<Result<(), Thrown>>,
        pub entries: fn(&Thrown) -> Option<Result<Vec<(Vec<u16>, Value)>, Thrown>>,
        pub keys: fn(&Thrown) -> Option<Result<Vec<Vec<u16>>, Thrown>>,
        /// `key in value` (`own`: `Object.hasOwn(value, key)`).
        pub has: fn(&Thrown, &[u16], bool) -> Option<Result<bool, Thrown>>,
        pub delete: fn(&Thrown, &[u16]) -> Option<Result<bool, Thrown>>,
    }

    pub static FOREIGN: ::std::sync::OnceLock<Foreign> = ::std::sync::OnceLock::new();

    // Keep the shared handle in the exception. In particular, converting an
    // array to text at throw time would both lose changes and run too early.
    pub fn into_reason(value: Value) -> Thrown {
        use super::__tsr_error::Primitive;
        match value {
            Value::Undefined => Thrown::primitive(Primitive::Undefined, units("undefined")),
            Value::Null => Thrown::primitive(Primitive::Null, units("null")),
            Value::Bool(b) => Thrown::primitive(Primitive::Boolean(b), units(if b { "true" } else { "false" })),
            Value::Number(n) => Thrown::primitive(Primitive::Number(n), number_text(n)),
            Value::Text(s) => Thrown::primitive(Primitive::String, s),
            Value::Reason(reason) => (*reason).clone(),
            other => Thrown::object(Vec::new(), Vec::new(), other),
        }
    }

    /// The object of the program's class `T` a caught value is, thrown as the object or as a
    /// dynamic value holding it.
    pub fn reason_object<T: ::core::clone::Clone + 'static>(reason: &Thrown) -> Option<T> {
        reason.instance_object::<T>().cloned().or_else(|| data(reason)?.host_object())
    }

    pub fn data(reason: &Thrown) -> Option<&Value> {
        reason.value.as_deref()?.downcast_ref::<Value>()
    }

    // @uncaught-data
    /// The console runtime's `util.inspect` tree of a thrown value, which an uncaught error
    /// prints: `None` where Node.js would show more than it holds (a cycle, a symbol key, a
    /// named array property, a `__proto__` key, a function or a caught error inside).
    pub fn shown(value: &Value) -> Option<super::__tsr_host_console::Value> {
        shown_in(value, &mut Vec::new())
    }

    fn shown_in(value: &Value, stack: &mut Vec<usize>) -> Option<super::__tsr_host_console::Value> {
        use super::__tsr_host_console::{Object, Value as Shown};
        Some(match value {
            Value::Undefined => Shown::Undefined,
            Value::Null => Shown::Null,
            Value::Bool(value) => Shown::Bool(*value),
            Value::Number(value) => Shown::Number(*value),
            Value::Text(text) => Shown::Text(text.clone()),
            Value::Array(items) => {
                let address = Arc::as_ptr(items) as *const () as usize;
                {
                    let properties = read(&items.properties);
                    if stack.contains(&address) || !properties.keys.is_empty() || !properties.symbols.is_empty() {
                        return None;
                    }
                }
                let slots: Vec<Option<Value>> = read(&items.slots).clone();
                stack.push(address);
                let shown = slots
                    .iter()
                    .map(|slot| match slot {
                        Some(item) => shown_in(item, stack),
                        None => Some(Shown::Hole),
                    })
                    .collect::<Option<Vec<_>>>();
                stack.pop();
                Shown::Array(shown?)
            }
            Value::Object(object) => {
                let address = Arc::as_ptr(object) as *const () as usize;
                let entries: Vec<(Vec<u16>, Value)> = {
                    let object = read(object);
                    if stack.contains(&address) || !object.symbols.is_empty() {
                        return None;
                    }
                    object.order().into_iter().map(|at| (object.keys[at].clone(), object.values[at].clone())).collect()
                };
                if entries.iter().any(|(key, _)| *key == units("__proto__")) {
                    return None;
                }
                stack.push(address);
                let fields = entries
                    .into_iter()
                    .map(|(key, value)| Some((::std::borrow::Cow::Owned(key), shown_in(&value, stack)?)))
                    .collect::<Option<Vec<_>>>();
                stack.pop();
                let class = value.is_bare().then_some("[Object: null prototype]");
                Shown::Object(Object { id: 0, class, fields: fields?, accessors: &[] })
            }
            Value::Function(_) | Value::Reason(_) => return None,
            Value::Host(object) => *object.shown(stack)?.downcast::<Shown>().ok()?,
        })
    }
    // @uncaught-data-end

    pub fn is_error(reason: &Thrown) -> bool {
        reason.reason().is_none() && data(reason).is_none()
    }

    pub fn same_reason(left: &Thrown, right: &Thrown) -> bool {
        match (data(left), data(right)) {
            (Some(a), Some(b)) => a == b,
            (Some(value), None) => *value == reason_value(right),
            (None, Some(value)) => reason_value(left) == *value,
            (None, None) => left.same_reason(right),
        }
    }

    pub fn reason_value(reason: &Thrown) -> Value {
        use super::__tsr_error::Primitive;
        if let Some(value) = data(reason) { return value.clone(); }
        match reason.reason() {
            Some(Primitive::Undefined) => Value::Undefined,
            Some(Primitive::Null) => Value::Null,
            Some(Primitive::Boolean(b)) => Value::Bool(*b),
            Some(Primitive::Number(n)) => Value::Number(*n),
            Some(Primitive::String) => Value::Text(reason.message.clone()),
            Some(Primitive::BigInt | Primitive::Symbol(_) | Primitive::Object(_) | Primitive::Function(_)) | None => Value::Reason(Arc::new(reason.clone())),
        }
    }

    /// Whether `key` is the `cause` or `errors` property the constructor of the error defined.
    fn constructor_property(reason: &Thrown, key: &[u16]) -> bool {
        is(key, "cause") && reason.cause.is_some() || is(key, "errors") && reason.errors.is_some()
    }

    /// A Node.js error's own property value (`error.code`, `error.errno`, ...).
    fn reason_property(property: &super::__tsr_error::Property) -> Value {
        use super::__tsr_error::Property;
        match property {
            Property::Text(text) => Value::Text(text.clone()),
            Property::Number(number) => Value::Number(*number),
            Property::Bool(value) => Value::Bool(*value),
            Property::Null => Value::Null,
            Property::Undefined => Value::Undefined,
            Property::BigInt(digits) => Value::Reason(Arc::new(super::__tsr_error::Error::primitive(
                super::__tsr_error::Primitive::BigInt,
                digits.clone(),
            ))),
            Property::Object(entries) => {
                Value::object(entries.iter().map(|(key, value)| (units(key), reason_property(value))).collect())
            }
        }
    }

    /// The own enumerable properties of a caught error (Node.js's `code`, `errno`, ...).
    /// (Then the properties the program added; setting one it has keeps its place.)
    /// The own enumerable properties of the object of a class a caught value holds: an object,
    /// in an array where its class also has methods or accessors; `undefined` where the program
    /// cannot list them.
    fn caught_view(_reason: &Thrown) -> Value {
        // @caught-view
        Value::Undefined
    }

    /// The properties `caught_view` gives, and whether no other name is on the prototype.
    fn viewed(reason: &Thrown) -> Option<(Value, bool)> {
        match caught_view(reason) {
            view @ Value::Object(_) => Some((view, true)),
            Value::Array(items) => Some((read(&items.slots).first()?.clone()?, false)),
            _ => None,
        }
    }

    /// The own property `key` of a viewed object: `Some(None)` where reading it gives what an
    /// object without it gives, `None` where the view cannot tell.
    fn view_property(reason: &Thrown, key: &[u16]) -> Option<Option<Value>> {
        let (Value::Object(object), complete) = viewed(reason)? else { return None };
        match read(&object).get(key) {
            Some(value) => Some(Some(value.clone())),
            None => complete.then_some(None),
        }
    }

    fn reason_properties(reason: &Thrown) -> Vec<(Vec<u16>, Value)> {
        let mut properties: Vec<(Vec<u16>, Value)> = if reason.is_opaque() {
            let Some((Value::Object(object), _)) = viewed(reason) else {
                panic!("listing the properties of a caught object of this class as unknown is unsupported; narrow it with instanceof first");
            };
            let object = read(&object);
            object.order().into_iter().map(|at| (object.keys[at].clone(), object.values[at].clone())).collect()
        } else if reason.reason().is_some() {
            return Vec::new();
        } else {
            reason.own_properties().iter().map(|(key, value)| (units(key), reason_property(value))).collect()
        };
        for (key, value) in added(reason) {
            // An assigned `message` keeps the enumerability of the one the constructor defined.
            // Without one it defines none, and the assignment makes an enumerable property.
            if is(&key, "message") {
                if reason.has_own_message() {
                    continue;
                }
            }
            match properties.iter_mut().find(|(name, _)| *name == key) {
                Some((_, existing)) => *existing = value,
                None => properties.push((key, value)),
            }
        }
        properties
    }

    /// The properties the program added to a caught error, an assigned `name` or `message`
    /// among them.
    fn added(reason: &Thrown) -> Vec<(Vec<u16>, Value)> {
        reason
            .added()
            .into_iter()
            .filter_map(|(key, value)| {
                let value = match value.downcast_ref::<super::__tsr_error::Rewritten>() {
                    Some(rewritten) => Value::Text(rewritten.0.clone()),
                    None => value.downcast_ref::<Value>()?.clone(),
                };
                Some((key, value))
            })
            .collect()
    }

    fn added_property(reason: &Thrown, key: &[u16]) -> Option<Value> {
        added(reason).into_iter().find(|(name, _)| name.as_slice() == key).map(|(_, value)| value)
    }

    impl Value {
        pub fn reason_field(&self, name: &str) -> Option<Vec<u16>> {
            match self.get(&units(name)).ok()? {
                Self::Text(text) => Some(text),
                _ => None,
            }
        }
    }

    /// A `TypeError` with V8's message.
    pub fn type_error(message: Vec<u16>) -> Thrown {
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

    fn not_primitive() -> Thrown {
        type_error(units("Cannot convert object to primitive value"))
    }

    /// `<callee> is not a function`, with the callee as V8 prints the call's source.
    fn not_function(callee: Option<&str>) -> Thrown {
        match callee {
            Some(callee) => type_error(units(&::std::format!("{callee} is not a function"))),
            None => panic!(
                "calling a property of a dynamically typed value that is not a function (V8 names the call in its TypeError, which is not modelled for this expression)"
            ),
        }
    }

    /// An error a program without a `catch` cannot handle: it ends the program as an uncaught
    /// exception does.
    pub fn uncaught<T>(result: Result<T, Thrown>) -> T {
        match result {
            Ok(value) => value,
            Err(error) => panic!("Uncaught {error}"),
        }
    }

    /// The new length `value` sets on an array (ArraySetLength): a `RangeError` unless it is
    /// a whole number below 2^32.
    fn array_length(value: &Value) -> Result<usize, Thrown> {
        let number = value.to_number()?;
        if !(number >= 0.0 && number < 4_294_967_296.0 && number.trunc() == number) {
            return Err(super::__tsr_error::Error::new("RangeError", units("Invalid array length")));
        }
        Ok(number as usize)
    }

    fn dense(length: usize) {
        if length > DENSE_LIMIT {
            panic!("a dynamically typed array of length {length} is unsupported (JavaScript would keep it sparse)");
        }
    }

    impl Value {
        pub fn text(units: &[u16]) -> Self {
            Self::Text(units.to_vec())
        }

        pub fn array(items: Vec<Value>) -> Self {
            Self::slots(items.into_iter().map(Some).collect())
        }

        /// Appends what `flatMap` takes from one callback result: an array's elements (not
        /// its holes), or the value itself.
        pub fn flatten_into(self, out: &mut Vec<Value>) {
            match &self {
                Self::Array(array) => out.extend(read(&array.slots).iter().flatten().cloned()),
                _ => out.push(self),
            }
        }

        /// The copy `structuredClone` makes: new arrays and objects, sharing and cycling as
        /// the original's do, without symbol keys. `copies` holds those already made.
        pub fn structured_clone(&self, copies: &mut ::std::collections::HashMap<usize, Value>) -> Self {
            match self {
                Self::Array(array) => {
                    let at = Arc::as_ptr(array) as usize;
                    if let Some(copy) = copies.get(&at) {
                        return copy.clone();
                    }
                    let copy = Arc::new(Array { slots: RwLock::default(), properties: RwLock::default() });
                    copies.insert(at, Self::Array(Arc::clone(&copy)));
                    let slots = read(&array.slots).clone();
                    let slots = slots.iter().map(|slot| slot.as_ref().map(|value| value.structured_clone(copies))).collect();
                    *write(&copy.slots) = slots;
                    let properties = read(&array.properties).keys.iter().cloned()
                        .zip(read(&array.properties).values.iter().cloned()).collect::<Vec<_>>();
                    for (key, value) in properties {
                        let value = value.structured_clone(copies);
                        write(&copy.properties).insert(&key, value);
                    }
                    Self::Array(copy)
                }
                Self::Object(object) => {
                    let at = Arc::as_ptr(object) as usize;
                    if let Some(copy) = copies.get(&at) {
                        return copy.clone();
                    }
                    let copy = Arc::new(RwLock::new(Object::default()));
                    copies.insert(at, Self::Object(Arc::clone(&copy)));
                    let entries = read(object).keys.iter().cloned()
                        .zip(read(object).values.iter().cloned()).collect::<Vec<_>>();
                    for (key, value) in entries {
                        let value = value.structured_clone(copies);
                        write(&copy).insert(&key, value);
                    }
                    Self::Object(copy)
                }
                Self::Function(_) => panic!("a function held by a dynamic value cannot be cloned"),
                // A record of the program: a plain object of its properties.
                Self::Host(host) if host.constructor() == "Object" && host.readable() => {
                    if let Some(copy) = copies.get(&host.address()) {
                        return copy.clone();
                    }
                    let copy = Arc::new(RwLock::new(Object::default()));
                    copies.insert(host.address(), Self::Object(Arc::clone(&copy)));
                    for key in host.keys() {
                        let value = host.property(&key).unwrap_or(Self::Undefined).structured_clone(copies);
                        write(&copy).insert(&key, value);
                    }
                    Self::Object(copy)
                }
                Self::Host(_) => panic!("copying an object of the program held by a dynamic value is unsupported"),
                Self::Reason(_) if self.type_of() == "object" => panic!("copying an Error held by a dynamic value is unsupported"),
                other => other.clone(),
            }
        }

        /// The copy a function that copies plain data with everything in it makes
        /// (src/tree-copies.mjs): an object reached twice is copied twice, gaps are filled and
        /// functions and symbols stay what they are.
        pub fn tree_clone(&self) -> Self {
            match self {
                Self::Array(array) => {
                    let slots = read(&array.slots).clone();
                    Self::slots(slots.iter().map(|slot| Some(slot.as_ref().map_or(Self::Undefined, Self::tree_clone))).collect())
                }
                Self::Object(object) => {
                    let (keys, values, bare) = {
                        let object = read(object);
                        (object.keys.clone(), object.values.clone(), object.bare)
                    };
                    let mut copy = Object { bare, ..Object::default() };
                    for (key, value) in keys.iter().zip(&values) {
                        copy.insert(key, value.tree_clone());
                    }
                    Self::Object(Arc::new(RwLock::new(copy)))
                }
                Self::Function(_) => self.clone(),
                other => other.structured_clone(&mut ::std::collections::HashMap::new()),
            }
        }

        pub fn slots(items: Vec<Option<Value>>) -> Self {
            Self::Array(Arc::new(Array { slots: RwLock::new(items), properties: RwLock::default() }))
        }

        /// An object literal: each key set in turn (a repeated key keeps its first position).
        pub fn object(entries: Vec<(Vec<u16>, Value)>) -> Self {
            let mut object = Object::default();
            for (key, value) in entries {
                object.insert(&key, value);
            }
            object.finish()
        }

        pub fn with_symbols(self, entries: Vec<(u64, Value)>) -> Self {
            let Self::Object(object) = &self else { unreachable!("boxed record") };
            write(object).symbols = entries;
            self
        }

        fn read_symbols<T>(&self, visit: impl FnOnce(&[(u64, Value)]) -> T) -> Result<T, Thrown> {
            match self {
                Self::Object(object) => Ok(visit(&read(object).symbols)),
                Self::Array(array) => Ok(visit(&read(&array.properties).symbols)),
                Self::Undefined | Self::Null => Err(not_object()),
                _ => Ok(visit(&[])),
            }
        }

        pub fn symbol_keys(&self) -> Result<Vec<u64>, Thrown> {
            self.read_symbols(|entries| entries.iter().map(|(key, _)| *key).collect())
        }

        pub fn get_symbol(&self, id: u64) -> Result<Value, Thrown> {
            self.read_symbols(|entries| entries.iter()
                .find(|(key, _)| *key == id)
                .map_or(Self::Undefined, |(_, value)| value.clone()))
        }

        pub fn set_symbol(&self, id: u64, item: Value) -> Result<(), Thrown> {
            match self {
                Self::Object(object) => insert_symbol(&mut write(object).symbols, id, item),
                Self::Array(array) => write(&array.properties).define_symbol(id, item),
                Self::Undefined | Self::Null => return Err(not_object()),
                _ => panic!("symbol writes require a plain dynamic object or array"),
            }
            Ok(())
        }

        pub fn delete_symbol(&self, id: u64) -> Result<bool, Thrown> {
            match self {
                Self::Object(object) => write(object).symbols.retain(|(key, _)| *key != id),
                Self::Array(array) => write(&array.properties).symbols.retain(|(key, _)| *key != id),
                Self::Undefined | Self::Null => return Err(not_object()),
                _ => {}
            }
            Ok(true)
        }

        pub fn has_own_symbol(&self, id: u64) -> Result<bool, Thrown> {
            self.read_symbols(|entries| entries.iter().any(|(key, _)| *key == id))
        }

        pub fn has_symbol(&self, id: u64) -> Result<bool, Thrown> {
            match self {
                Self::Object(_) | Self::Array(_) | Self::Function(_) => self.has_own_symbol(id),
                _ => Err(type_error(units("Cannot use 'in' operator on a primitive"))),
            }
        }

        pub fn has_own_property_symbol(&self, id: u64, callee: Option<&str>) -> Result<bool, Thrown> {
            self.has_own_property(&[], callee)?;
            self.has_own_symbol(id)
        }

        /// Refresh an existing interop handle without replacing its identity.
        pub(super) fn replace_entries(&self, length: usize, entries: Vec<(Vec<u16>, Value)>) {
            match self {
                Self::Array(items) => {
                    dense(length);
                    let mut slots = vec![None; length];
                    let mut properties = Object::default();
                    for (key, item) in entries {
                        if let Some(index) = array_index(&key) {
                            slots[index as usize] = Some(item);
                        } else {
                            properties.define(key, item);
                        }
                    }
                    *write(&items.slots) = slots;
                    *write(&items.properties) = properties;
                }
                Self::Object(object) => {
                    let mut next = Object { bare: read(object).bare, ..Object::default() };
                    for (key, item) in entries { next.insert(&key, item); }
                    *write(object) = next;
                }
                _ => unreachable!(),
            }
        }

        /// `typeof value`.
        pub fn type_of(&self) -> &'static str {
            match self {
                Self::Undefined => "undefined",
                Self::Host(object) if object.constructor() == "function" => "function",
                Self::Null | Self::Array(_) | Self::Object(_) | Self::Host(_) => "object",
                Self::Bool(_) => "boolean",
                Self::Number(_) => "number",
                Self::Text(_) => "string",
                Self::Function(_) => "function",
                Self::Reason(reason) => match reason.reason() {
                    Some(super::__tsr_error::Primitive::BigInt) => "bigint",
                    Some(super::__tsr_error::Primitive::Symbol(_)) => "symbol",
                    Some(super::__tsr_error::Primitive::Function(_)) => "function",
                    _ => "object",
                },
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
        /// The object of the program's own type `T` the value is, if it is one.
        pub fn host_object<T: ::core::clone::Clone + 'static>(&self) -> Option<T> {
            match self {
                Self::Host(object) => (&**object as &dyn ::core::any::Any).downcast_ref::<T>().cloned(),
                // (One a `throw` took and a `catch` gave back.)
                Self::Reason(reason) => reason.instance_object::<T>().cloned(),
                _ => None,
            }
        }

        /// The object TypeScript proved this value is.
        pub fn as_host<T: ::core::clone::Clone + 'static>(&self) -> T {
            match self.host_object() {
                Some(object) => object,
                None => panic!("expected an object of the program's type, got {}", self.type_of()),
            }
        }

        /// The elements of an array a static array takes over: the static one is another
        /// object, so nothing else may refer to this one. `tuple` is the length a tuple has.
        pub fn into_items(self, tuple: Option<usize>) -> Vec<Value> {
            let Self::Array(items) = self else {
                panic!("expected an array, got {}", self.type_of());
            };
            let Ok(array) = Arc::try_unwrap(items) else {
                panic!("reading an array held by a dynamic value as a static array is unsupported while something else refers to it (it would be a copy)");
            };
            let properties = array.properties.into_inner().unwrap_or_else(PoisonError::into_inner);
            assert!(
                properties.keys.is_empty() && properties.symbols.is_empty(),
                "reading an array with other properties held by a dynamic value as a static array is unsupported"
            );
            let items: Vec<Value> = array.slots.into_inner().unwrap_or_else(PoisonError::into_inner).into_iter()
                .map(|item| item.expect("reading an array with holes held by a dynamic value as a static array is unsupported"))
                .collect();
            if let Some(length) = tuple {
                assert!(items.len() == length, "expected a tuple of {length} elements, got {}", items.len());
            }
            items
        }

        /// `value instanceof Map` or `Set`.
        pub fn is_host(&self, constructor: &str) -> bool {
            matches!(self, Self::Host(object) if object.constructor() == constructor)
        }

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
                Self::Array(_) | Self::Object(_) | Self::Function(_) | Self::Host(_) => true,
                Self::Reason(reason) => self.type_of() != "bigint" || !is(&reason.message, "0"),
            }
        }

        /// `===`: numbers by IEEE equality, strings by code units, arrays, objects and
        /// functions by identity.
        /// The length of an array, and `None` for one with other properties or for an object
        /// with symbol keys, which console output does not show.
        pub fn shown_length(&self) -> Option<usize> {
            match self {
                Self::Array(items) => {
                    let properties = read(&items.properties);
                    (properties.keys.is_empty() && properties.symbols.is_empty())
                        .then(|| read(&items.slots).len())
                }
                Self::Object(object) => read(object).symbols.is_empty().then_some(0),
                _ => Some(0),
            }
        }

        /// The identity of an object, for weak collections; `None` for a primitive.
        pub fn object_identity(&self) -> Option<usize> {
            use super::__tsr_error::Primitive;
            match self {
                Self::Array(array) => Some(Arc::as_ptr(array) as usize),
                Self::Object(object) => Some(Arc::as_ptr(object) as usize),
                Self::Host(object) => Some(object.address()),
                Self::Function(row) => {
                    let named = BUILTINS[*row as usize];
                    let first = BUILTINS.iter().position(|other| other.2 == named.2 && other.3 == named.3);
                    first.map(|at| ::core::ptr::from_ref(&BUILTINS[at]) as usize)
                }
                Self::Reason(reason) => match reason.reason() {
                    Some(Primitive::Object(address) | Primitive::Function(address)) => Some(*address),
                    Some(Primitive::Symbol(_)) => {
                        panic!("a symbol held by a dynamic value as a weak key is unsupported")
                    }
                    Some(_) => None,
                    None => Some(reason.error_identity()),
                },
                _ => None,
            }
        }

        /// The object as a key of a weak collection, which does not keep it alive (an object
        /// without a weak handle, such as a `Date`, lives as long as its entry).
        pub fn watch(&self) -> Watch {
            let watched = match self {
                Self::Array(array) => {
                    let array = Arc::downgrade(array);
                    Some(::std::boxed::Box::new(move || array.upgrade().map(Self::Array)) as Watch)
                }
                Self::Object(object) => {
                    let object = Arc::downgrade(object);
                    Some(::std::boxed::Box::new(move || object.upgrade().map(Self::Object)) as Watch)
                }
                Self::Host(object) => object.watch(),
                _ => None,
            };
            watched.unwrap_or_else(|| {
                let held = self.clone();
                ::std::boxed::Box::new(move || Some(held.clone()))
            })
        }

        pub fn strict_equals(&self, other: &Self) -> bool {
            match (self, other) {
                (Self::Undefined, Self::Undefined) | (Self::Null, Self::Null) => true,
                (Self::Bool(a), Self::Bool(b)) => a == b,
                (Self::Number(a), Self::Number(b)) => a == b,
                (Self::Text(a), Self::Text(b)) => a == b,
                (Self::Array(a), Self::Array(b)) => Arc::ptr_eq(a, b),
                (Self::Object(a), Self::Object(b)) => Arc::ptr_eq(a, b),
                (Self::Reason(a), Self::Reason(b)) => a.same_reason(b),
                (Self::Host(a), Self::Host(b)) => a.address() == b.address(),
                (Self::Host(object), Self::Reason(reason)) | (Self::Reason(reason), Self::Host(object)) => {
                    matches!(reason.reason(), Some(super::__tsr_error::Primitive::Object(address)) if *address == object.address())
                }
                (Self::Function(a), Self::Function(b)) => {
                    let (a, b) = (BUILTINS[*a as usize], BUILTINS[*b as usize]);
                    a.2 == b.2 && a.3 == b.3
                }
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
                    if let Some(index) = array_index(key) {
                        return Ok(read(&items.slots)
                            .get(index as usize)
                            .and_then(Option::clone)
                            .unwrap_or(Value::Undefined));
                    }
                    if is(key, "length") {
                        return Ok(Value::Number(read(&items.slots).len() as f64));
                    }
                    if let Some(value) = read(&items.properties).get(key) {
                        return Ok(value.clone());
                    }
                }
                Self::Text(text) => {
                    if let Some(index) = array_index(key) {
                        return Ok(text
                            .get(index as usize)
                            .map_or(Value::Undefined, |&unit| Value::Text(::std::vec![unit])));
                    }
                    if is(key, "length") {
                        return Ok(Value::Number(text.len() as f64));
                    }
                }
                Self::Reason(reason) => {
                    if let Some(read) = FOREIGN.get().and_then(|foreign| (foreign.get)(reason, key)) {
                        return read;
                    }
                    // An object of a class: an Error's `name`, `message` and `cause`, and its own
                    // properties. Another name may be a method or getter.
                    if reason.is_opaque()
                        && !(reason.reason().is_none()
                            && (is(key, "name") || is(key, "message") || is(key, "cause") && reason.cause.is_some()))
                    {
                        match view_property(reason, key) {
                            Some(Some(value)) => return Ok(value),
                            // (Then read as of any object without the property.)
                            Some(None) => {}
                            None => unsupported("reading the property of a caught object of a class as unknown (narrow it with instanceof):", key),
                        }
                    }
                    if reason.reason().is_none() {
                        if is(key, "message") { return Ok(Self::Text(reason.message())); }
                        if is(key, "name") { return Ok(Self::Text(reason.name())); }
                        if is(key, "code") && reason.is_dom_exception() { return Ok(Self::Number(reason.dom_code())); }
                        if let Some(value) = added_property(reason, key) { return Ok(value); }
                        if let Some(property) = reason.own_property(key) { return Ok(reason_property(property)); }
                        if is(key, "cause") && let Some(cause) = &reason.cause { return Ok(reason_value(cause)); }
                        // A new array for every read would not be the one `error.errors` is.
                        if is(key, "errors") && reason.errors.is_some() { unsupported("reading the property", key); }
                        if is(key, "stack") && reason.is_builtin() { return Ok(Self::Text(reason.stack())); }
                        // An object of a class extending Error keeps its own stack; an error's
                        // constructor is only read for its name.
                        if is(key, "stack") || is(key, "constructor") { unsupported("reading the property", key); }
                    }
                }
                Self::Function(row) => {
                    let row = BUILTINS[*row as usize];
                    if is(key, "name") {
                        return Ok(Value::Text(units(row.3)));
                    }
                    if is(key, "length") {
                        return Ok(Value::Number(f64::from(row.4)));
                    }
                }
                Self::Host(object) => {
                    if let Some(value) = object.property(key) {
                        return Ok(value);
                    }
                    if object.inherits(key) {
                        unsupported("reading the inherited property", key);
                    }
                }
                Self::Bool(_) | Self::Number(_) => {}
            }
            if let Some(row) = builtin(self, key) {
                return Ok(Value::Function(row));
            }
            if inherited(self, key) {
                unsupported("reading the inherited property", key);
            }
            Ok(Value::Undefined)
        }

        /// `value[number]`.
        pub fn get_at(&self, key: f64) -> Result<Value, Thrown> {
            self.get(&number_text(key))
        }

        /// `value[key] = item` (strict mode).
        pub fn set(&self, key: &[u16], item: Value) -> Result<(), Thrown> {
            if let Self::Reason(reason) = self
                && let Some(written) = FOREIGN.get().and_then(|foreign| (foreign.set)(reason, key, &item))
            {
                return written;
            }
            match self {
                Self::Object(object) => {
                    let mut object = write(object);
                    if object.get(key).is_none() && is(key, "__proto__") && !object.bare {
                        panic!("setting __proto__ of a dynamically typed object is unsupported");
                    }
                    object.insert(key, item);
                }
                Self::Array(items) => {
                    if let Some(index) = array_index(key) {
                        let index = index as usize;
                        let mut items = write(&items.slots);
                        if index >= items.len() {
                            dense(index + 1);
                            items.resize_with(index + 1, || None);
                        }
                        items[index] = Some(item);
                    } else if is(key, "length") {
                        let length = array_length(&item)?;
                        dense(length);
                        write(&items.slots).resize_with(length, || None);
                    } else {
                        let mut properties = write(&items.properties);
                        if is(key, "__proto__") && properties.get(key).is_none() {
                            unsupported("setting the named property", key);
                        }
                        properties.insert(key, item);
                    }
                }
                // `error.message = text` or `error.name = text` of a built-in Error changes it for
                // every reference.
                Self::Reason(reason)
                    if reason.reason().is_none()
                        && !reason.is_dom_exception()
                        && reason.is_builtin()
                        && (is(key, "name") || is(key, "message"))
                        && matches!(item, Self::Text(_)) =>
                {
                    let Self::Text(text) = item else { unreachable!() };
                    reason.assign(if is(key, "name") { "name" } else { "message" }, text);
                }
                // An error gains an own property (its name, message, stack, cause and errors, and a
                // DOMException's members, are not set this way).
                Self::Reason(reason)
                    if reason.reason().is_none()
                        && !reason.is_dom_exception()
                        && !["name", "message", "stack", "cause", "errors", "__proto__"].iter().any(|name| is(key, name)) =>
                {
                    reason.add(key, Arc::new(item));
                }
                Self::Reason(reason) if matches!(reason.reason(), Some(super::__tsr_error::Primitive::BigInt | super::__tsr_error::Primitive::Symbol(_))) => {
                    return Err(type_error(joined(&[
                        &units("Cannot create property '"),
                        key,
                        &units("' on "),
                        &units(if matches!(reason.reason(), Some(super::__tsr_error::Primitive::BigInt)) { "bigint" } else { "symbol" }),
                        &units(" '"),
                        &self.primitive_text(),
                        &units("'"),
                    ])));
                }
                Self::Host(object) if object.assign(key, &item) => {}
                Self::Function(_) | Self::Reason(_) | Self::Host(_) => unsupported("setting the property", key),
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
                        &self.primitive_text(),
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
            array_index(key).is_some_and(|index| (index as usize) < text.len()) || is(key, "length")
        }

        /// `delete value[key]` (strict mode).
        pub fn delete(&self, key: &[u16]) -> Result<bool, Thrown> {
            if let Self::Reason(reason) = self
                && let Some(deleted) = FOREIGN.get().and_then(|foreign| (foreign.delete)(reason, key))
            {
                return deleted;
            }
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
                Self::Array(items) => {
                    if let Some(index) = array_index(key) {
                        // The element becomes a hole.
                        if let Some(slot) = write(&items.slots).get_mut(index as usize) {
                            *slot = None;
                        }
                    } else if is(key, "length") {
                        return Err(type_error(units(
                            "Cannot delete property 'length' of [object Array]",
                        )));
                    } else {
                        write(&items.properties).remove(key);
                    }
                    Ok(true)
                }
                Self::Function(_) | Self::Reason(_) | Self::Host(_) => unsupported("deleting the property", key),
                _ => Ok(true),
            }
        }

        /// `key in value`.
        pub fn has(&self, key: &[u16]) -> Result<bool, Thrown> {
            if let Self::Reason(reason) = self
                && let Some(found) = FOREIGN.get().and_then(|foreign| (foreign.has)(reason, key, false))
            {
                return found;
            }
            let own = match self {
                Self::Object(_) | Self::Array(_) | Self::Function(_) => self.has_own(key)?,
                Self::Reason(reason) if reason.is_opaque() => {
                    if reason.reason().is_none() && (is(key, "name") || is(key, "message") || is(key, "stack")) {
                        true
                    } else {
                        match view_property(reason, key) {
                            Some(found) => found.is_some(),
                            None => unsupported("testing for the property of a caught object of a class:", key),
                        }
                    }
                }
                Self::Host(object) => self.has_own(key)? || object.inherits(key),
                Self::Reason(reason) if reason.reason().is_none() => is(key, "name") || is(key, "message") || is(key, "stack")
                    || constructor_property(reason, key)
                    || is(key, "code") && reason.is_dom_exception() || reason.own_property(key).is_some()
                    || added_property(reason, key).is_some(),
                _ => {
                    return Err(type_error(joined(&[
                        &units("Cannot use 'in' operator to search for '"),
                        key,
                        &units("' in "),
                        &self.primitive_text(),
                    ])));
                }
            };
            // An inherited name (`'toString' in value`) is found on the prototype.
            Ok(own || inherited(self, key))
        }

        /// `Object.hasOwn(value, key)`.
        pub fn has_own(&self, key: &[u16]) -> Result<bool, Thrown> {
            if let Self::Reason(reason) = self
                && let Some(found) = FOREIGN.get().and_then(|foreign| (foreign.has)(reason, key, true))
            {
                return found;
            }
            Ok(match self {
                Self::Undefined | Self::Null => return Err(not_object()),
                Self::Object(object) => read(object).get(key).is_some(),
                Self::Array(items) => {
                    if let Some(index) = array_index(key) {
                        matches!(read(&items.slots).get(index as usize), Some(Some(_)))
                    } else {
                        is(key, "length") || read(&items.properties).get(key).is_some()
                    }
                }
                Self::Text(text) => self.text_own(text, key),
                Self::Reason(reason) if reason.is_opaque() => {
                    let Some((Value::Object(object), _)) = viewed(reason) else {
                        unsupported("testing for the property of a caught object of a class:", key);
                    };
                    read(&object).get(key).is_some()
                        || reason.reason().is_none() && (is(key, "stack") || constructor_property(reason, key)
                            || is(key, "message") && reason.has_own_message() || added_property(reason, key).is_some())
                }
                Self::Reason(reason) => reason.reason().is_none() && (is(key, "stack") || constructor_property(reason, key)
                    || is(key, "message") && !reason.is_dom_exception() && reason.has_own_message()
                    || reason.own_property(key).is_some() || added_property(reason, key).is_some()),
                Self::Function(row) => {
                    is(key, "name") || is(key, "length") || BUILTINS[*row as usize].2.is_empty() && is(key, "prototype")
                }
                Self::Bool(_) | Self::Number(_) => false,
                Self::Host(object) => object.keys().iter().any(|own| own == key),
            })
        }

        /// The own data property `method` of an object or array, which a call of `value.method()`
        /// would call instead of the inherited one.
        fn own_method(&self, method: &str) -> Option<Value> {
            match self {
                Self::Object(object) => read(object).get(&units(method)).cloned(),
                Self::Array(array) => read(&array.properties).get(&units(method)).cloned(),
                _ => None,
            }
        }

        /// `value.hasOwnProperty(key)`; `callee` is the call's source as V8 prints it.
        pub fn has_own_property(&self, key: &[u16], callee: Option<&str>) -> Result<bool, Thrown> {
            if self.is_nullish() {
                return self.get(&units("hasOwnProperty")).map(|_| false);
            }
            match self.own_method("hasOwnProperty") {
                None => {}
                Some(Value::Function(row)) if BUILTINS[row as usize].3 == "hasOwnProperty" => {}
                Some(Value::Function(_)) => panic!(
                    "calling a built-in function stored as a property of a dynamically typed value is unsupported"
                ),
                Some(_) => return Err(not_function(callee)),
            }
            self.has_own(key)
        }

        /// `value.toString()`; `callee` is the call's source as V8 prints it.
        pub fn call_to_string(&self, callee: Option<&str>) -> Result<Vec<u16>, Thrown> {
            if self.is_nullish() {
                return self.get(&units("toString")).map(|_| Vec::new());
            }
            match self.own_method("toString") {
                None => {}
                Some(Value::Function(row))
                    if BUILTINS[row as usize].2 == "Object" && BUILTINS[row as usize].3 == "toString" => {}
                Some(Value::Function(_)) => panic!(
                    "calling a built-in function stored as a property of a dynamically typed value is unsupported"
                ),
                Some(_) => return Err(not_function(callee)),
            }
            Ok(match self {
                Self::Object(object) if read(object).bare => return Err(not_function(callee)),
                // Object.prototype.toString, whatever own `valueOf` the object has.
                Self::Object(_) => units("[object Object]"),
                _ => self.string()?,
            })
        }

        /// `value.constructor === Object` (`Array`, `String`, `Number`, `Boolean`).
        /// `value.constructor.name`: the name of the built-in constructor of a caught value that
        /// is not an object of a compiled class (Node.js's for its errors), or of an object's
        /// own `constructor` property.
        pub fn constructor_name(&self) -> Result<Value, Thrown> {
            use super::__tsr_error::Primitive;
            let constructor = units("constructor");
            let name = match self {
                Self::Undefined | Self::Null => return self.get(&constructor),
                Self::Object(object) => match read(object).get(&constructor).cloned() {
                    Some(own) => return own.get(&units("name")),
                    None if read(object).bare => return Self::Undefined.get(&units("name")),
                    None => "Object",
                },
                Self::Array(array) => match read(&array.properties).get(&constructor).cloned() {
                    Some(own) => return own.get(&units("name")),
                    None => "Array",
                },
                Self::Text(_) => "String",
                Self::Number(_) => "Number",
                Self::Bool(_) => "Boolean",
                Self::Function(_) => "Function",
                Self::Host(object) => object.constructor(),
                Self::Reason(reason) => match reason.reason() {
                    Some(Primitive::BigInt) => "BigInt",
                    Some(Primitive::Symbol(_)) => "Symbol",
                    None if reason.is_dom_exception() => "DOMException",
                    None => return Ok(Value::Text(reason.name.clone())),
                    Some(_) => panic!("the constructor of this caught value is not modelled"),
                },
            };
            Ok(Value::Text(units(name)))
        }

        /// `value[key]()` where the front end knows the property is no compiled method: the
        /// `TypeError` V8 throws (`e.describe is not a function`), after reading the property.
        pub fn call_missing(&self, key: &[u16], callee: Option<&str>) -> Result<Value, Thrown> {
            match self.get(key)? {
                Value::Function(_) => panic!("calling the built-in method {:?} of a caught value is unsupported", lossy(key)),
                _ => Err(not_function(callee)),
            }
        }

        /// `value[key]` about to be called: a method of the object's class, or a property.
        pub fn member(&self, key: &[u16]) -> Result<Value, Thrown> {
            match self {
                Self::Host(object) if object.takes(key) => Ok(Self::Host(Arc::new(Method {
                    object: object.clone(),
                    key: key.to_vec(),
                }))),
                _ => self.get(key),
            }
        }

        /// `value[key]` about to be called, by a name the library's own objects have a method of.
        pub fn method(&self, key: &[u16]) -> Result<Value, Thrown> {
            let found = self.member(key)?;
            if !matches!(self, Self::Object(_)) && !matches!(found, Self::Host(_)) {
                panic!("calling the built-in method {:?} of a dynamically typed value is unsupported here", lossy(key));
            }
            Ok(found)
        }

        /// `value(...arguments)`.
        pub fn call(&self, arguments: &Value, callee: Option<&str>) -> Result<Value, Thrown> {
            if let Self::Function(_) = self {
                panic!("calling a built-in function of a caught value is unsupported");
            }
            match self {
                Self::Host(object) => object.call(arguments),
                _ => None,
            }
            .unwrap_or_else(|| Err(not_function(callee)))
        }

        pub fn constructor_is(&self, name: &str) -> Result<bool, Thrown> {
            // A function's constructor is `Function`, none of the names compared with.
            if let Self::Function(_) = self {
                return Ok(false);
            }
            Ok(match self.get(&units("constructor"))? {
                Value::Function(row) => {
                    let row = BUILTINS[row as usize];
                    row.2.is_empty() && row.3 == name
                }
                _ => false,
            })
        }

        /// `Object.keys(value)`.
        pub fn keys(&self) -> Result<Vec<Vec<u16>>, Thrown> {
            if let Self::Reason(reason) = self
                && let Some(keys) = FOREIGN.get().and_then(|foreign| (foreign.keys)(reason))
            {
                return keys;
            }
            Ok(self.entries()?.into_iter().map(|(key, _)| key).collect())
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
                Self::Array(items) => {
                    let mut entries: Vec<_> = read(&items.slots)
                        .iter()
                        .enumerate()
                        .filter_map(|(index, item)| Some((number_text(index as f64), item.clone()?)))
                        .collect();
                    let properties = read(&items.properties);
                    entries.extend(properties.keys.iter().cloned().zip(properties.values.iter().cloned()));
                    entries
                }
                Self::Text(text) => text
                    .iter()
                    .enumerate()
                    .map(|(index, &unit)| (number_text(index as f64), Value::Text(::std::vec![unit])))
                    .collect(),
                Self::Undefined | Self::Null => return Err(not_object()),
                Self::Reason(reason) => match FOREIGN.get().and_then(|foreign| (foreign.entries)(reason)) {
                    Some(entries) => entries?,
                    None => reason_properties(reason),
                },
                Self::Bool(_) | Self::Number(_) | Self::Function(_) => Vec::new(),
                Self::Host(object) => object
                    .keys()
                    .into_iter()
                    .map(|key| {
                        let value = object.property(&key).unwrap_or(Value::Undefined);
                        (key, value)
                    })
                    .collect(),
            })
        }

        fn elements(&self) -> &RwLock<Vec<Option<Value>>> {
            match self {
                Self::Array(items) => &items.slots,
                other => panic!("expected an array, got {}", other.type_of()),
            }
        }

        /// `array.push(item)`: the new length.
        pub fn push(&self, item: Value) -> f64 {
            match self {
                Self::Array(items) => {
                    let mut items = write(&items.slots);
                    items.push(Some(item));
                    items.len() as f64
                }
                other => panic!("push of a dynamically typed {} is unsupported", other.type_of()),
            }
        }

        /// Evaluate all arguments, including self-spreads, before taking the write lock.
        pub fn push_many(&self, items: Vec<Value>) -> f64 {
            let mut slots = write(self.elements());
            slots.extend(items.into_iter().map(Some));
            slots.len() as f64
        }

        /// `array.pop()`: the last element (`undefined` for a hole or an empty array).
        pub fn pop(&self) -> Value {
            match self {
                Self::Array(items) => write(&items.slots).pop().flatten().unwrap_or(Value::Undefined),
                other => panic!("pop of a dynamically typed {} is unsupported", other.type_of()),
            }
        }

        pub fn shift(&self) -> Value {
            let mut slots = write(self.elements());
            if slots.is_empty() { Value::Undefined } else { slots.remove(0).unwrap_or(Value::Undefined) }
        }

        pub fn unshift(&self, items: Vec<Value>) -> f64 {
            let mut slots = write(self.elements());
            dense(slots.len() + items.len());
            slots.splice(..0, items.into_iter().map(Some));
            slots.len() as f64
        }

        pub fn reverse(&self) -> Value {
            write(self.elements()).reverse();
            self.clone()
        }

        // Coerce positions before taking the write lock. An argument can be
        // the receiver itself, and converting it to a number reads its slots.
        fn bound(arg: Option<&Value>, length: usize, default: usize) -> Result<usize, Thrown> {
            match arg {
                None | Some(Value::Undefined) => Ok(default),
                Some(value) => Ok(Self::relative(value.to_number()?, length)),
            }
        }

        pub fn fill(&self, args: Vec<Value>) -> Result<Value, Thrown> {
            let length = self.walk_length();
            let start = Self::bound(args.get(1), length, 0)?;
            let end = Self::bound(args.get(2), length, length)?;
            if start < end {
                let value = args.into_iter().next().unwrap_or(Value::Undefined);
                write(self.elements())[start..end].fill(Some(value));
            }
            Ok(self.clone())
        }

        pub fn copy_within(&self, args: Vec<Value>) -> Result<Value, Thrown> {
            let length = self.walk_length();
            let to = Self::bound(args.first(), length, 0)?;
            let from = Self::bound(args.get(1), length, 0)?;
            let end = Self::bound(args.get(2), length, length)?;
            let count = end.saturating_sub(from).min(length - to);
            let mut slots = write(self.elements());
            for i in 0..count {
                let offset = if to > from { count - 1 - i } else { i };
                slots[to + offset] = slots[from + offset].clone();
            }
            Ok(self.clone())
        }

        pub fn splice(&self, args: Vec<Value>) -> Result<Value, Thrown> {
            let length = self.walk_length();
            let start = Self::bound(args.first(), length, 0)?;
            // Only a single argument deletes the entire suffix. A supplied
            // undefined delete count converts to NaN, hence zero.
            let count = match args.as_slice() {
                [] => 0,
                [_] => length - start,
                [_, count, ..] => (count.to_number()? as usize).min(length - start),
            };
            let insert = args.into_iter().skip(2).map(Some);
            dense(length - count + insert.len());
            let mut slots = write(self.elements());
            Ok(Self::slots(slots.splice(start..start + count, insert).collect()))
        }

        /// The receiver of `receiver.method(...)` of an `any` value: `self` when `fits` (it has
        /// the method), else the `TypeError` JavaScript throws.
        fn expect_method(&self, fits: bool, method: &str, callee: Option<&str>) -> Result<(), Thrown> {
            match self {
                _ if fits => Ok(()),
                Self::Undefined | Self::Null => Err(type_error(units(&::std::format!(
                    "Cannot read properties of {} (reading '{method}')",
                    empty_name(self)
                )))),
                // Its class may have a method of this name, which is not called from here.
                Self::Host(_) => panic!("calling {method} on an object of the program through `any` is unsupported"),
                _ => Err(not_function(callee)),
            }
        }

        pub fn expect_array(&self, method: &str, callee: Option<&str>) -> Result<Value, Thrown> {
            self.expect_method(matches!(self, Self::Array(_)), method, callee)?;
            Ok(self.clone())
        }

        pub fn expect_sequence(&self, method: &str, callee: Option<&str>) -> Result<Value, Thrown> {
            self.expect_method(matches!(self, Self::Array(_) | Self::Text(_)), method, callee)?;
            Ok(self.clone())
        }

        pub fn expect_text(&self, method: &str, callee: Option<&str>) -> Result<Vec<u16>, Thrown> {
            self.expect_method(matches!(self, Self::Text(_)), method, callee)?;
            let Self::Text(text) = self else { unreachable!("tested above") };
            Ok(text.clone())
        }

        pub fn expect_number(&self, method: &str, callee: Option<&str>) -> Result<f64, Thrown> {
            self.expect_method(matches!(self, Self::Number(_)), method, callee)?;
            let Self::Number(number) = self else { unreachable!("tested above") };
            Ok(*number)
        }

        /// The elements of an array (TypeScript proved it one), holes read as `undefined`.
        pub fn snapshot(&self) -> Vec<Value> {
            read(self.elements())
                .iter()
                .map(|slot| slot.clone().unwrap_or(Value::Undefined))
                .collect()
        }

        pub fn spread_elements(&self, message: &str) -> Result<Vec<Value>, Thrown> {
            match self {
                Self::Array(_) => Ok(self.snapshot()),
                Self::Text(text) => Ok(super::__TSR_TEXT__::code_points(text).into_iter().map(Self::Text).collect()),
                _ => Err(type_error(units(message))),
            }
        }

        /// The elements of an array, without its holes.
        pub fn present(&self) -> Vec<Value> {
            read(self.elements()).iter().flatten().cloned().collect()
        }

        /// The array with `items` first, then holes up to the `length` it had.
        pub fn reorder(&self, items: Vec<Value>, length: f64) -> Value {
            let mut slots = write(self.elements());
            let count = items.len();
            if slots.len() < count {
                slots.resize(count, None);
            }
            for (slot, item) in slots.iter_mut().zip(items) {
                *slot = Some(item);
            }
            for slot in slots.iter_mut().take(length as usize).skip(count) {
                *slot = None;
            }
            self.clone()
        }

        /// The object of an object pattern whose first property is `property`, read of `source` (as
        /// V8 prints it; empty for an argument).
        pub fn destructure(&self, property: &str, source: Option<&str>) -> Result<Value, Thrown> {
            if !self.is_nullish() {
                return Ok(self.clone());
            }
            let source = match source {
                Some("") if matches!(self, Self::Null) => "object null",
                Some("") => "undefined",
                Some(source) => source,
                None => panic!(
                    "destructuring {} of an expression V8 names in its TypeError, which is not modelled",
                    empty_name(self)
                ),
            };
            Err(type_error(units(&::std::format!(
                "Cannot destructure property '{property}' of '{source}' as it is {}.",
                empty_name(self)
            ))))
        }

        /// The elements an array pattern reads, of the variable `source` or another expression.
        pub fn pattern_elements(&self, source: Option<&str>) -> Result<Vec<Value>, Thrown> {
            let given = match self {
                Self::Array(_) | Self::Text(_) => return self.spread_elements(""),
                Self::Undefined => "undefined",
                Self::Null => "object null",
                _ => panic!("destructuring a dynamically typed {} as an array is unsupported", self.type_of()),
            };
            Err(type_error(units(&match source {
                Some(source) => ::std::format!("{source} is not iterable"),
                None => ::std::format!("{given} is not iterable (cannot read property Symbol(Symbol.iterator))"),
            })))
        }

        /// The length of an array an array method walks, read once before it starts.
        pub fn walk_length(&self) -> usize {
            read(self.elements()).len()
        }

        /// The element at `index` now, for the array methods that skip holes (`forEach`,
        /// `filter`, `some`, ...): `None` for a hole or past the current end.
        pub fn visit(&self, index: usize) -> Option<Value> {
            read(self.elements()).get(index).cloned().flatten()
        }

        /// The element at `index` now, for `find` and `findIndex`, which read holes as
        /// `undefined`.
        pub fn element(&self, index: usize) -> Value {
            self.visit(index).unwrap_or(Value::Undefined)
        }

        /// The element at `index` now, for `map`, whose result keeps holes: a hole panics,
        /// since the static array `map` returns has none.
        pub fn mapped(&self, index: usize) -> Value {
            self.visit(index).unwrap_or_else(|| {
                panic!("map over a dynamically typed array with holes is unsupported")
            })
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

        /// A position of a string search: `from` truncated and clamped to `0..=length`.
        fn clamped(from: f64, length: usize) -> usize {
            if from.is_nan() || from <= 0.0 {
                0
            } else {
                (from.trunc().min(usize::MAX as f64) as usize).min(length)
            }
        }

        fn find_text(text: &[u16], search: &[u16], start: usize) -> Option<usize> {
            (start..=text.len()).find(|&at| text[at..].starts_with(search))
        }

        /// `array.join(separator)` (`,` when `separator` is `None`).
        pub fn join(&self, separator: Option<&[u16]>) -> Result<Vec<u16>, Thrown> {
            let mut out = Vec::new();
            let mut open = ::std::vec![self.identity()];
            self.join_into(&mut out, separator.unwrap_or(&[44]), &mut open)?;
            Ok(out)
        }

        fn join_into(&self, out: &mut Vec<u16>, separator: &[u16], open: &mut Vec<*const ()>) -> Result<(), Thrown> {
            let items: Vec<Option<Value>> = read(self.elements()).clone();
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.extend_from_slice(separator);
                }
                if let Some(item) = item
                    && !item.is_nullish()
                {
                    item.write_text(out, open)?;
                }
            }
            Ok(())
        }

        pub fn identity(&self) -> *const () {
            match self {
                Self::Array(items) => Arc::as_ptr(items).cast::<()>(),
                Self::Object(object) => Arc::as_ptr(object).cast::<()>(),
                Self::Host(object) => object.address() as *const (),
                _ => ::core::ptr::null(),
            }
        }

        /// `array.indexOf(value, from)` (strict equality; holes are skipped).
        pub fn index_of(&self, value: &Value, from: Option<f64>) -> f64 {
            if let Self::Text(text) = self {
                let search = uncaught(value.to_text());
                let start = from.map_or(0, |from| Self::clamped(from, text.len()));
                return Self::find_text(text, &search, start).map_or(-1.0, |at| at as f64);
            }
            let items = read(self.elements());
            let start = from.map_or(0, |from| Self::relative(from, items.len()));
            items[start..]
                .iter()
                .position(|item| item.as_ref().is_some_and(|item| item.strict_equals(value)))
                .map_or(-1.0, |at| (start + at) as f64)
        }

        /// `array.lastIndexOf(value, from)` (strict equality; holes are skipped).
        pub fn last_index_of(&self, value: &Value, from: Option<f64>) -> f64 {
            if let Self::Text(text) = self {
                let search = uncaught(value.to_text());
                let Some(last) = text.len().checked_sub(search.len()) else {
                    return -1.0;
                };
                let end = from.filter(|from| !from.is_nan()).map_or(last, |from| Self::clamped(from, last));
                return (0..=end)
                    .rev()
                    .find(|&at| text[at..].starts_with(&search))
                    .map_or(-1.0, |at| at as f64);
            }
            let items = read(self.elements());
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
                .rposition(|item| item.as_ref().is_some_and(|item| item.strict_equals(value)))
                .map_or(-1.0, |at| at as f64)
        }

        /// `array.includes(value, from)` (SameValueZero: `NaN` finds `NaN`; a hole is
        /// `undefined`).
        pub fn includes(&self, value: &Value, from: Option<f64>) -> bool {
            if let Self::Text(text) = self {
                let search = uncaught(value.to_text());
                let start = from.map_or(0, |from| Self::clamped(from, text.len()));
                return Self::find_text(text, &search, start).is_some();
            }
            let items = read(self.elements());
            let start = from.map_or(0, |from| Self::relative(from, items.len()));
            items[start..].iter().any(|item| match (item.as_ref().unwrap_or(&Value::Undefined), value) {
                (Self::Number(a), Self::Number(b)) => a == b || a.is_nan() && b.is_nan(),
                (item, value) => item.strict_equals(value),
            })
        }

        /// `array.slice(start, end)`: a new array (holes stay holes).
        pub fn slice(&self, start: Option<f64>, end: Option<f64>) -> Value {
            if let Self::Text(text) = self {
                let start = start.map_or(0, |start| Self::relative(start, text.len()));
                let end = end.map_or(text.len(), |end| Self::relative(end, text.len())).max(start);
                return Value::Text(text[start..end].to_vec());
            }
            let items = read(self.elements());
            let length = items.len();
            let start = start.map_or(0, |start| Self::relative(start, length));
            let end = end.map_or(length, |end| Self::relative(end, length)).max(start);
            Value::slots(items[start..end].to_vec())
        }

        /// `array.at(index)`.
        pub fn at(&self, index: f64) -> Value {
            if let Self::Text(text) = self {
                let index = if index.is_nan() { 0.0 } else { index.trunc() };
                let at = if index < 0.0 { text.len() as f64 + index } else { index };
                if at < 0.0 || at >= text.len() as f64 {
                    return Value::Undefined;
                }
                return Value::Text(::std::vec![text[at as usize]]);
            }
            let items = read(self.elements());
            let index = if index.is_nan() { 0.0 } else { index.trunc() };
            let at = if index < 0.0 { items.len() as f64 + index } else { index };
            if at < 0.0 || at >= items.len() as f64 {
                Value::Undefined
            } else {
                items[at as usize].clone().unwrap_or(Value::Undefined)
            }
        }

        /// `array.concat(...items)`: a new array; array arguments are spread one level (holes
        /// stay holes).
        pub fn concat(&self, others: Vec<Value>) -> Value {
            if let Self::Text(text) = self {
                let mut text = text.clone();
                for other in &others {
                    text.extend(uncaught(other.to_text()));
                }
                return Value::Text(text);
            }
            let mut items: Vec<Option<Value>> = read(self.elements()).clone();
            for other in others {
                match &other {
                    Self::Array(more) => items.extend(read(&more.slots).iter().cloned()),
                    _ => items.push(Some(other)),
                }
            }
            dense(items.len());
            Value::slots(items)
        }

        /// `array.flat(depth?)`: recursively flattens nested arrays up to `depth` (default 1),
        /// skipping holes.
        pub fn flat(&self, depth: &Value) -> Result<Value, Thrown> {
            let limit = match depth {
                Value::Undefined => 1usize,
                _ => {
                    let n = depth.to_number()?;
                    if n.is_nan() || n <= 0.0 {
                        0
                    } else if n.is_infinite() {
                        usize::MAX
                    } else {
                        n.trunc().min(usize::MAX as f64) as usize
                    }
                }
            };
            fn flatten(items: &[Option<Value>], depth: usize, out: &mut Vec<Value>) {
                for slot in items {
                    let Some(item) = slot else { continue };
                    if depth > 0
                        && let Value::Array(nested) = item
                    {
                        let nested_items = read(&nested.slots).clone();
                        flatten(&nested_items, depth - 1, out);
                    } else {
                        out.push(item.clone());
                    }
                }
            }
            let items = read(self.elements()).clone();
            let mut out = Vec::new();
            flatten(&items, limit, &mut out);
            Ok(Value::array(out))
        }

        /// The element at `index` of an array a `for...of` loop walks, or `None` past its
        /// current end (the loop reads the length again before every step, as JavaScript does;
        /// a hole is `undefined`).
        pub fn iterate(&self, index: usize) -> Option<Value> {
            match self {
                Self::Array(items) => read(&items.slots).get(index).map(|slot| slot.clone().unwrap_or(Value::Undefined)),
                other => panic!(
                    "for...of over a dynamically typed {} is unsupported (only arrays)",
                    other.type_of()
                ),
            }
        }

        /// The text of a primitive, as messages show it.
        fn primitive_text(&self) -> Vec<u16> {
            match self {
                Self::Undefined => units("undefined"),
                Self::Reason(reason) if reason.is_opaque() && reason.reason().is_some() => {
                    panic!("String() of a caught object of a class as unknown is unsupported; narrow it with instanceof first")
                }
                Self::Reason(reason) => reason.to_text(),
                Self::Null => units("null"),
                Self::Bool(value) => units(if *value { "true" } else { "false" }),
                Self::Number(value) => number_text(*value),
                Self::Text(value) => value.clone(),
                _ => panic!("expected a primitive"),
            }
        }

        /// `String(value)`.
        pub fn to_text(&self) -> Result<Vec<u16>, Thrown> {
            let mut out = Vec::new();
            let mut open = Vec::new();
            self.write_text(&mut out, &mut open)?;
            Ok(out)
        }

        /// `String(value)` and `value.toString()`: a symbol gives its description, where every other
        /// conversion of one throws.
        pub fn string(&self) -> Result<Vec<u16>, Thrown> {
            if self.type_of() == "symbol" { Ok(self.primitive_text()) } else { self.to_text() }
        }

        /// The text of the primitive a plain object converts to (OrdinaryToPrimitive): its
        /// inherited `toString` gives `[object Object]` and its inherited `valueOf` the object
        /// itself; an own data property of either name is not callable and is passed over, so
        /// an own `toString` leaves no primitive (whichever method is tried first).
        /// Whether this is an object `Object.create(null)` made.
        pub fn is_bare(&self) -> bool {
            matches!(self, Self::Object(object) if read(object).bare)
        }

        fn object_primitive(&self) -> Result<Vec<u16>, Thrown> {
            for name in ["toString", "valueOf"] {
                if let Some(Value::Function(_)) = self.own_method(name) {
                    panic!(
                        "converting a dynamically typed object with a built-in function as its own {name} is unsupported"
                    );
                }
            }
            if self.own_method("toString").is_some() || self.is_bare() {
                return Err(not_primitive());
            }
            Ok(units("[object Object]"))
        }

        fn write_text(&self, out: &mut Vec<u16>, open: &mut Vec<*const ()>) -> Result<(), Thrown> {
            match self {
                Self::Object(_) => out.extend(self.object_primitive()?),
                Self::Array(items) => {
                    if !read(&items.properties).keys.is_empty() {
                        if self.own_method("toString").is_some() {
                            out.extend(self.object_primitive()?);
                            return Ok(());
                        }
                        if let Some(join) = self.own_method("join") {
                            if matches!(join, Self::Function(_)) {
                                unsupported("calling the own method", &units("join"));
                            }
                            out.extend(units("[object Array]"));
                            return Ok(());
                        }
                    }
                    // Array.prototype.join: a cycle is joined as the empty string.
                    let id = Arc::as_ptr(items).cast::<()>();
                    if open.contains(&id) {
                        return Ok(());
                    }
                    open.push(id);
                    let outcome = self.join_into(out, &[44], open);
                    open.pop();
                    outcome?;
                }
                Self::Function(row) => {
                    out.extend(units(&::std::format!("function {}() {{ [native code] }}", BUILTINS[*row as usize].3)));
                }
                Self::Host(object) => out.extend(object.text()),
                Self::Reason(_) if self.type_of() == "symbol" => return Err(type_error(units("Cannot convert a Symbol value to a string"))),
                _ => out.extend(self.primitive_text()),
            }
            Ok(())
        }

        /// ToPrimitive of an operand: with the `number` hint (a comparison, arithmetic) a
        /// Date is its time, and otherwise it and every other object are their text.
        fn primitive(&self, number: bool) -> Result<Value, Thrown> {
            Ok(match self {
                Self::Undefined | Self::Null | Self::Bool(_) | Self::Number(_) | Self::Text(_) => self.clone(),
                Self::Reason(_) if self.type_of() == "symbol" => self.clone(),
                Self::Reason(_) if self.type_of() == "bigint" => {
                    panic!("arithmetic on a bigint held by a dynamic value is unsupported")
                }
                Self::Host(object) if number && object.constructor() == "Date" => Self::Number(object.number()),
                _ => Self::Text(self.to_text()?),
            })
        }

        /// `a + b`: the texts joined when either operand is a string, else the sum.
        pub fn add(&self, other: &Value) -> Result<Value, Thrown> {
            let (left, right) = (self.primitive(false)?, other.primitive(false)?);
            if matches!(left, Self::Text(_)) || matches!(right, Self::Text(_)) {
                let mut text = Vec::new();
                for part in [&left, &right] {
                    if part.type_of() == "symbol" {
                        return Err(type_error(units("Cannot convert a Symbol value to a string")));
                    }
                    text.extend(part.to_text()?);
                }
                return Ok(Self::Text(text));
            }
            Ok(Self::Number(left.to_number()? + right.to_number()?))
        }

        /// ToNumber of an arithmetic operand.
        pub fn numeric(&self) -> Result<f64, Thrown> {
            self.primitive(true)?.to_number()
        }

        /// `a < b` and the other relational operators: two strings by code units, anything
        /// else as numbers.
        pub fn compare(&self, other: &Value, operator: &str) -> Result<bool, Thrown> {
            let (left, right) = (self.primitive(true)?, other.primitive(true)?);
            let order = match (&left, &right) {
                (Self::Text(a), Self::Text(b)) => Some(a.cmp(b)),
                _ => left.to_number()?.partial_cmp(&right.to_number()?),
            };
            Ok(order.is_some_and(|order| match operator {
                "<" => order.is_lt(),
                "<=" => order.is_le(),
                ">" => order.is_gt(),
                _ => order.is_ge(),
            }))
        }

        /// `Number(value)`.
        pub fn to_number(&self) -> Result<f64, Thrown> {
            Ok(match self {
                Self::Undefined => f64::NAN,
                Self::Null => 0.0,
                Self::Bool(value) => f64::from(u8::from(*value)),
                Self::Number(value) => *value,
                Self::Text(value) => to_number(value),
                Self::Object(_) => to_number(&self.object_primitive()?),
                Self::Reason(_) if self.type_of() == "symbol" => return Err(type_error(units("Cannot convert a Symbol value to a number"))),
                Self::Reason(_) | Self::Array(_) | Self::Function(_) => to_number(&self.to_text()?),
                Self::Host(object) => object.number(),
            })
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

        /// `JSON.stringify(value)` written compactly into `out`: false (nothing written) when
        /// the result is `undefined`.
        pub fn json_write(&self, out: &mut Vec<u16>) -> Result<bool, Thrown> {
            self.json_replaced(out, None, None)
        }

        /// `JSON.stringify(value, replacer)` written compactly into `out`: `replacer` is called
        /// with each key and value (`""` and the value first), and `keys` (an array replacer)
        /// lists the properties objects write.
        pub fn json_replaced(
            &self,
            out: &mut Vec<u16>,
            replacer: Option<JsonCallback<'_>>,
            keys: Option<Vec<Vec<u16>>>,
        ) -> Result<bool, Thrown> {
            let holder = replacer.as_ref().map(|_| Value::object(::std::vec![(Vec::new(), self.clone())]));
            Json { out, stack: Vec::new(), replacer, keys }.property(holder.as_ref().unwrap_or(self), Key::Root, self.clone())
        }

        /// `JSON.stringify(value)` of a dynamic value inside a static one: an error (a cycle)
        /// is kept for `json_error` to return once the whole value is written.
        pub fn json_nested(&self, out: &mut Vec<u16>) -> bool {
            match self.json_write(out) {
                Ok(written) => written,
                Err(error) => {
                    JSON_ERROR.with(|slot| {
                        slot.borrow_mut().get_or_insert(error);
                    });
                    true
                }
            }
        }
    }

    ::std::thread_local! {
        static JSON_ERROR: ::core::cell::RefCell<Option<Thrown>> = const { ::core::cell::RefCell::new(None) };
    }

    /// The error a dynamic value inside a static one threw while `JSON.stringify` wrote it.
    pub fn json_error() -> Result<(), Thrown> {
        match JSON_ERROR.with(|slot| slot.borrow_mut().take()) {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    pub fn is_circular(error: &Thrown) -> bool {
        error.message.starts_with(&units("Converting circular"))
    }

    /// The array replacer of `JSON.stringify`: its strings and numbers (as strings), without
    /// repeats, in order.
    pub fn json_keys(replacer: &Value) -> Vec<Vec<u16>> {
        let mut keys: Vec<Vec<u16>> = Vec::new();
        for item in replacer.snapshot() {
            let key = match item {
                Value::Text(text) => text,
                Value::Number(number) => number_text(number),
                _ => continue,
            };
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
        keys
    }

    /// The key a value was reached by, as the circular-structure message names it.
    #[derive(Clone)]
    enum Key {
        Root,
        Index(usize),
        Property(Vec<u16>),
    }

    impl Key {
        fn text(&self) -> Vec<u16> {
            match self {
                Self::Root => Vec::new(),
                Self::Index(index) => number_text(*index as f64),
                Self::Property(key) => key.clone(),
            }
        }

        fn describe(&self) -> Vec<u16> {
            match self {
                Self::Index(index) => units(&::std::format!("index {index}")),
                Self::Property(key) if !key.is_empty() => joined(&[&units("property '"), key, &units("'")]),
                _ => units("<anonymous>"),
            }
        }
    }

    /// A JSON replacer or reviver receives the holder, key and current value.
    type JsonCallback<'f> = &'f mut dyn FnMut(Value, &[u16], Value) -> Result<Value, Thrown>;

    /// SerializeJSONProperty and its helpers, writing compactly (a `space` re-indents the
    /// text afterwards).
    struct Json<'a, 'f> {
        out: &'a mut Vec<u16>,
        /// The arrays and objects being written: how each was reached, its identity and its
        /// constructor's name.
        stack: Vec<(Key, *const (), &'static str)>,
        replacer: Option<JsonCallback<'f>>,
        keys: Option<Vec<Vec<u16>>>,
    }

    impl Json<'_, '_> {
        /// Writes `value` (reached by `key`); false when it writes nothing (`undefined`).
        fn property(&mut self, holder: &Value, key: Key, value: Value) -> Result<bool, Thrown> {
            if let Some(Value::Function(_)) = value.own_method("toJSON") {
                panic!("JSON.stringify of a dynamically typed object whose toJSON is a built-in function is unsupported");
            }
            // An object is read property by property (after its `toJSON`) where it can be, so
            // that a structure holding itself is found; others have their own writer.
            let walked = |object: &Arc<dyn HostObject>| {
                self.replacer.is_some() || self.keys.is_some() || object.readable()
            };
            let value = match &value {
                Value::Host(object) if walked(object) => object.to_json().unwrap_or(value),
                _ => value,
            };
            let value = match self.replacer.as_mut() {
                Some(replacer) => replacer(holder.clone(), &key.text(), value)?,
                None => value,
            };
            // A Node.js error serializes its own enumerable properties (`code`, `errno`, ...), and
            // so does a value the package threw, read in JavaScript (after its `toJSON`, which
            // is unsupported).
            let foreign = match (&value, FOREIGN.get()) {
                (Value::Reason(reason), Some(foreign)) => match (foreign.get)(reason, &units("toJSON")) {
                    Some(to_json) => {
                        if !matches!(to_json?, Value::Undefined) {
                            panic!("JSON.stringify of a value the package threw that has toJSON is unsupported");
                        }
                        (foreign.entries)(reason).transpose()?
                    }
                    None => None,
                },
                _ => None,
            };
            let value = match &value {
                _ if foreign.is_some() => Value::object(foreign.unwrap_or_default()),
                Value::Reason(reason) if !reason_properties(reason).is_empty() => {
                    Value::object(reason_properties(reason))
                }
                _ => value,
            };
            match &value {
                Value::Undefined | Value::Function(_) => return Ok(false),
                Value::Host(object) if object.constructor() == "function" => return Ok(false),
                Value::Reason(reason) => match reason.reason() {
                    // A function serializes as undefined, like a symbol.
                    Some(super::__tsr_error::Primitive::Symbol(_) | super::__tsr_error::Primitive::Function(_)) => return Ok(false),
                    Some(super::__tsr_error::Primitive::BigInt) => return Err(type_error(units("Do not know how to serialize a BigInt"))),
                    _ => self.out.extend(units("{}")),
                },
                Value::Host(object)
                    if self.replacer.is_none() && self.keys.is_none() && !object.readable() =>
                {
                    object.json(self.out)?;
                }
                Value::Null => self.out.extend(units("null")),
                Value::Bool(value) => self.out.extend(units(if *value { "true" } else { "false" })),
                Value::Number(value) => {
                    if value.is_finite() {
                        self.out.extend(number_text(*value));
                    } else {
                        self.out.extend(units("null"));
                    }
                }
                Value::Text(value) => json_quote(self.out, value),
                Value::Array(items) => {
                    self.enter(key, value.identity(), "Array")?;
                    let length = read(&items.slots).len();
                    self.out.push(91);
                    for index in 0..length {
                        if index > 0 {
                            self.out.push(44);
                        }
                        let item = value.get_at(index as f64)?;
                        if !self.property(&value, Key::Index(index), item)? {
                            self.out.extend(units("null"));
                        }
                    }
                    self.out.push(93);
                    self.stack.pop();
                }
                Value::Object(_) | Value::Host(_) => {
                    let constructor = match &value {
                        Value::Host(object) => object.constructor(),
                        _ => "Object",
                    };
                    self.enter(key, value.identity(), constructor)?;
                    let keys = match &self.keys {
                        Some(keys) => keys.clone(),
                        None => value.keys()?,
                    };
                    self.out.push(123);
                    let mut first = true;
                    for key in keys {
                        let item = value.get(&key)?;
                        let mark = self.out.len();
                        if !first {
                            self.out.push(44);
                        }
                        json_quote(self.out, &key);
                        self.out.push(58);
                        if self.property(&value, Key::Property(key), item)? {
                            first = false;
                        } else {
                            self.out.truncate(mark);
                        }
                    }
                    self.out.push(125);
                    self.stack.pop();
                }
            }
            Ok(true)
        }

        /// Starts writing an array or object: V8's TypeError when it is already being written.
        fn enter(&mut self, key: Key, id: *const (), constructor: &'static str) -> Result<(), Thrown> {
            let Some(start) = self.stack.iter().position(|entry| entry.1 == id) else {
                self.stack.push((key, id, constructor));
                return Ok(());
            };
            let line = |entry: &(Key, *const (), &'static str)| {
                joined(&[
                    &units("\n    |     "),
                    &entry.0.describe(),
                    &units(&::std::format!(" -> object with constructor '{}'", entry.2)),
                ])
            };
            let mut message = units(&::std::format!(
                "Converting circular structure to JSON\n    --> starting at object with constructor '{}'",
                self.stack[start].2
            ));
            let middle = &self.stack[start + 1..];
            if middle.len() > 3 {
                for entry in &middle[..2] {
                    message.extend(line(entry));
                }
                message.extend(units("\n    |     ..."));
                message.extend(line(&middle[middle.len() - 1]));
            } else {
                for entry in middle {
                    message.extend(line(entry));
                }
            }
            message.extend(joined(&[&units("\n    --- "), &key.describe(), &units(" closes the circle")]));
            Err(type_error(message))
        }
    }

    // Only a reviver accepting a context needs the original tree. Keep the
    // parsed identities as well as the input slices: an earlier callback can
    // replace an entire subtree with one that happens to have equal leaves.
    #[derive(Default)]
    struct JsonSource<'a> {
        original: Option<Value>,
        token: Option<&'a [u16]>,
        children: ::std::collections::HashMap<Vec<u16>, JsonSource<'a>>,
    }

    impl JsonSource<'_> {
        fn unchanged(&self, value: &Value) -> bool {
            match (&self.original, value) {
                (Some(Value::Number(a)), Value::Number(b)) => a.to_bits() == b.to_bits(),
                (Some(original), _) => original.strict_equals(value),
                _ => false,
            }
        }
    }

    pub fn json_context(token: Option<&[u16]>) -> Value {
        let mut context = Object::default();
        if let Some(text) = token {
            context.define(units("source"), Value::text(text));
        }
        context.finish()
    }

    type Reviver<'f> = &'f mut dyn FnMut(Value, &[u16], Value, Option<&[u16]>) -> Result<Value, Thrown>;

    /// InternalizeJSONProperty starts at the root wrapper, calling the
    /// reviver innermost first. An undefined result deletes the property.
    pub fn json_revive(
        text: &[u16],
        track_source: bool,
        reviver: Reviver<'_>,
    ) -> Result<Value, Thrown> {
        let mut source = track_source.then(JsonSource::default);
        let parsed = parse_json(text, source.as_mut())?;
        let root = Value::object(::std::vec![(Vec::new(), parsed)]);
        internalize(&root, Vec::new(), source.as_ref(), reviver)
    }

    fn internalize(
        holder: &Value,
        key: Vec<u16>,
        source: Option<&JsonSource<'_>>,
        reviver: Reviver<'_>,
    ) -> Result<Value, Thrown> {
        let value = holder.get(&key)?;
        let source = source.filter(|original| original.unchanged(&value));
        let keys: Vec<Vec<u16>> = match &value {
            Value::Array(items) => (0..read(&items.slots).len()).map(|index| number_text(index as f64)).collect(),
            Value::Object(_) => value.keys()?,
            _ => Vec::new(),
        };
        for key in keys {
            let child = source.and_then(|source| source.children.get(&key));
            let revived = internalize(&value, key.clone(), child, reviver)?;
            if revived.is_undefined() {
                value.delete(&key)?;
            } else {
                value.set(&key, revived)?;
            }
        }
        reviver(holder.clone(), &key, value, source.and_then(|s| s.token))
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
        parse_json(text, None)
    }

    fn parse_json<'a>(text: &'a [u16], source: Option<&mut JsonSource<'a>>) -> Parsed<Value> {
        let mut parser = Parser { text, at: 0 };
        let value = parser.value(source)?;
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

    impl<'a> Parser<'a> {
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

        fn value(&mut self, mut source: Option<&mut JsonSource<'a>>) -> Parsed<Value> {
            self.space();
            let start = self.at;
            let value = match self.peek() {
                Some(34) => Ok(Value::Text(self.string()?)),
                Some(45 | 48..=57) => self.number(),
                Some(123) => self.object(source.as_deref_mut()),
                Some(91) => self.array(source.as_deref_mut()),
                Some(116) => self.literal("true", Value::Bool(true)),
                Some(102) => self.literal("false", Value::Bool(false)),
                Some(110) => self.literal("null", Value::Null),
                _ => Err(self.unexpected()),
            }?;
            if let Some(source) = source {
                source.original = Some(value.clone());
                if !matches!(value, Value::Object(_) | Value::Array(_)) {
                    source.token = Some(&self.text[start..self.at]);
                }
            }
            Ok(value)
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

        fn array(&mut self, mut source: Option<&mut JsonSource<'a>>) -> Parsed<Value> {
            self.at += 1;
            let mut items = Vec::new();
            self.space();
            if self.peek() == Some(93) {
                self.at += 1;
                return Ok(Value::array(items));
            }
            loop {
                let child = source.as_deref_mut().map(|s| s.children.entry(number_text(items.len() as f64)).or_default());
                items.push(self.value(child)?);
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

        fn object(&mut self, mut source: Option<&mut JsonSource<'a>>) -> Parsed<Value> {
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
                // A duplicate property keeps only its final token or subtree.
                let child = source.as_deref_mut().map(|s| {
                    s.children.entry(key.clone()).and_modify(|old| *old = JsonSource::default()).or_default()
                });
                let value = self.value(child)?;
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
