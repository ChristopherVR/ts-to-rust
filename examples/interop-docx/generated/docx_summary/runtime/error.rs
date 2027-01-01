// Part of the ts-to-rust runtime that docx_summary.rs uses; converting the program again replaces it.

#![allow(dead_code)]

/// A primitive promise rejection retains its JavaScript type and value. The UTF-16
/// string itself (or the display text of another primitive) lives in Error.message.
#[derive(PartialEq)]
pub enum Primitive {
    BigInt,
    Symbol(u64),
    String,
    Number(f64),
    Boolean(bool),
    Null,
    Undefined,
    /// An object of a class not extending `Error`, by its address (held in `instance`).
    Object(usize),
    /// A function value, by its identity (held in `instance`).
    Function(usize),
}

// DOMException accepts arbitrary names, including the names of built-in errors.
struct DomException;

/// The code of one of Node.js's errors and its own enumerable properties, in Node.js's
/// order: an internal error's `code` (`ERR_INVALID_STATE`, which its `toString` shows after
/// the name: `TypeError [ERR_INVALID_STATE]: Invalid state: ...`), or a system error's
/// `errno`, `code`, `syscall`, `path` and `dest` (whose `toString` is `Error: <message>`).
struct NodeCode {
    code: ::std::string::String,
    tagged: bool,
    properties: ::std::vec::Vec<(&'static str, Property)>,
}

/// An own property value of one of Node.js's errors.
#[derive(Clone)]
pub enum Property {
    Text(::std::vec::Vec<u16>),
    Number(f64),
    Bool(bool),
    Null,
    Undefined,
    BigInt(::std::vec::Vec<u16>),
    Object(::std::vec::Vec<(&'static str, Property)>),
}

/// The own properties a program gave an error (`error.detail = 1`), in the order it added
/// them: dynamic values (`__tsr_dyn::Value`). Then its `stack`, once read or assigned.
#[derive(Default)]
pub struct Added(
    ::std::sync::Mutex<::std::vec::Vec<(::std::vec::Vec<u16>, AddedValue)>>,
    ::std::sync::Mutex<::core::option::Option<::std::vec::Vec<u16>>>,
    /// The constructor was given no message, so the error has no own `message`.
    ::core::sync::atomic::AtomicBool,
    /// A thrown object with members a dynamic value of it does not give.
    ::core::sync::atomic::AtomicBool,
    /// The address of the object of a class extending `Error`, or 0.
    ::core::sync::atomic::AtomicUsize,
    /// `String(error)` of an object whose class overrides `toString`.
    ::std::sync::OnceLock<Describe>,
);

/// The string of a thrown object of a class extending `Error`, as its class gives it.
pub type Describe = fn(
    &(dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync),
) -> ::std::vec::Vec<u16>;

/// The frame `error.stack` shows where Node.js lists the frames of the running program.
pub const FRAME: &str = "\n    at <compiled>";

/// The stack of an error whose header (`name: message`) is `header`.
pub fn framed(mut header: ::std::vec::Vec<u16>) -> ::std::vec::Vec<u16> {
    header.extend(FRAME.encode_utf16());
    header
}

/// A value the program gave an error's property.
pub type AddedValue =
    ::std::sync::Arc<dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>;

/// The `name` or `message` a program assigned an error (`error.name = 'AbortError'`), kept
/// with the properties it added, which every copy of the error shares.
pub struct Rewritten(pub ::std::vec::Vec<u16>);

/// A thrown JavaScript error: its name and message (UTF-16) when it was thrown and, for an
/// instance of a class extending `Error`, the thrown object itself.
#[derive(Clone)]
pub struct Error {
    // Built-in errors with identical messages still have distinct identities. Every copy
    // shares the properties the program added.
    identity: ::std::sync::Arc<Added>,
    pub name: ::std::vec::Vec<u16>,
    pub message: ::std::vec::Vec<u16>,
    pub value: ::core::option::Option<
        ::std::sync::Arc<dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>,
    >,
    pub cause: ::core::option::Option<::std::sync::Arc<Error>>,
    pub errors: ::core::option::Option<::std::sync::Arc<::std::vec::Vec<Error>>>,
    /// The thrown object of a class not extending `Error`.
    pub instance: ::core::option::Option<
        ::std::sync::Arc<dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>,
    >,
    /// `util.inspect` of the thrown object (`instance`), which an uncaught error prints.
    pub inspect: ::core::option::Option<Inspect>,
}

/// `util.inspect` of a thrown class instance.
pub type Inspect = fn(
    &(dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync),
) -> ::std::vec::Vec<u16>;

impl Error {
    /// The value the program last assigned the property `field`.
    fn assigned(&self, field: &str) -> ::core::option::Option<::std::vec::Vec<u16>> {
        let added = self
            .identity
            .0
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner);
        added
            .iter()
            .find(|(name, _)| name.iter().copied().eq(field.encode_utf16()))
            .and_then(|(_, value)| value.downcast_ref::<Rewritten>())
            .map(|value| value.0.clone())
    }

    /// `error.stack`: `name: message` as it is at the first read (V8 formats the header
    /// then), and one frame.
    pub fn stack(&self) -> ::std::vec::Vec<u16> {
        let mut stack = self
            .identity
            .1
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner);
        stack.get_or_insert_with(|| framed(self.header())).clone()
    }

    /// `error.stack = value`.
    pub fn set_stack(&self, value: ::std::vec::Vec<u16>) {
        *self
            .identity
            .1
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner) =
            ::core::option::Option::Some(value);
    }

    /// An error Node.js makes outside any call of the program, whose stack has no frames.
    pub fn frameless(self) -> Self {
        self.set_stack(self.header());
        self
    }

    /// The error's identity, which `util.inspect` names circular references by.
    pub fn address(&self) -> usize {
        ::std::sync::Arc::as_ptr(&self.identity) as usize
    }

    /// `error.name` now. The `name` field stays the constructor's, which `instanceof` tests.
    pub fn name(&self) -> ::std::vec::Vec<u16> {
        self.assigned("name").unwrap_or_else(|| self.name.clone())
    }

    /// `error.message` now.
    pub fn message(&self) -> ::std::vec::Vec<u16> {
        self.assigned("message")
            .unwrap_or_else(|| self.message.clone())
    }

    /// `error.name = value` or `error.message = value` of a built-in error.
    pub fn assign(&self, field: &str, value: ::std::vec::Vec<u16>) {
        assert!(
            self.reason().is_none() && self.is_builtin(),
            "assigning the {field} of a thrown value that is not a built-in Error is unsupported"
        );
        let key: ::std::vec::Vec<u16> = field.encode_utf16().collect();
        self.add(&key, ::std::sync::Arc::new(Rewritten(value)));
    }

    pub fn primitive(value: Primitive, text: ::std::vec::Vec<u16>) -> Self {
        Self::object(::std::vec::Vec::new(), text, value)
    }

    pub fn reason(&self) -> Option<&Primitive> {
        self.value.as_deref()?.downcast_ref()
    }

    pub fn check_text(&self) -> ::core::result::Result<(), Self> {
        if matches!(self.reason(), Some(Primitive::Symbol(_))) {
            return Err(Self::new(
                "TypeError",
                "Cannot convert a Symbol value to a string"
                    .encode_utf16()
                    .collect(),
            ));
        }
        Ok(())
    }

    pub fn check_property(&self, field: &str) -> ::core::result::Result<(), Self> {
        let base = match self.reason() {
            Some(Primitive::Null) => "null",
            Some(Primitive::Undefined) => "undefined",
            _ => return Ok(()),
        };
        Err(Self::new(
            "TypeError",
            ::std::format!("Cannot read properties of {base} (reading '{field}')")
                .encode_utf16()
                .collect(),
        ))
    }

    pub fn typeof_reason(&self) -> ::std::vec::Vec<u16> {
        match self.reason() {
            Some(Primitive::BigInt) => "bigint",
            Some(Primitive::Symbol(_)) => "symbol",
            Some(Primitive::String) => "string",
            Some(Primitive::Number(_)) => "number",
            Some(Primitive::Boolean(_)) => "boolean",
            Some(Primitive::Undefined) => "undefined",
            Some(Primitive::Function(_)) => "function",
            Some(Primitive::Null | Primitive::Object(_)) | None => "object",
        }
        .encode_utf16()
        .collect()
    }

    pub fn same_reason(&self, other: &Self) -> bool {
        match (self.reason(), other.reason()) {
            (Some(Primitive::BigInt), Some(Primitive::BigInt))
            | (Some(Primitive::String), Some(Primitive::String)) => self.message == other.message,
            (Some(a), Some(b)) => a == b,
            (None, None) => {
                ::std::sync::Arc::ptr_eq(&self.identity, &other.identity)
                    || self.object_address() != 0 && self.object_address() == other.object_address()
            }
            _ => false,
        }
    }

    pub fn reason_symbol(&self) -> u64 {
        let Some(Primitive::Symbol(id)) = self.reason() else {
            unreachable!("narrowed to a symbol")
        };
        *id
    }

    pub fn reason_number(&self) -> f64 {
        let Some(Primitive::Number(n)) = self.reason() else {
            unreachable!("narrowed to a number")
        };
        *n
    }

    pub fn reason_boolean(&self) -> bool {
        let Some(Primitive::Boolean(b)) = self.reason() else {
            unreachable!("narrowed to a boolean")
        };
        *b
    }

    /// A built-in error (`Error`, `TypeError`, `RangeError`, ...).
    pub fn new(name: &str, message: ::std::vec::Vec<u16>) -> Self {
        Self {
            identity: ::std::sync::Arc::default(),
            name: name.encode_utf16().collect(),
            message,
            value: ::core::option::Option::None,
            cause: ::core::option::Option::None,
            errors: ::core::option::Option::None,
            instance: ::core::option::Option::None,
            inspect: ::core::option::Option::None,
        }
    }

    /// An error whose constructor was given no message: it has no own `message` property.
    pub fn without_message(self) -> Self {
        self.identity
            .2
            .store(true, ::core::sync::atomic::Ordering::Relaxed);
        self
    }

    /// A thrown object with members of its class: dynamic reads of them stop.
    pub fn opaque(self) -> Self {
        self.identity
            .3
            .store(true, ::core::sync::atomic::Ordering::Relaxed);
        self
    }

    /// The object of the program this is, by its address: each use of the object makes an
    /// error of its own.
    pub fn at(self, address: usize) -> Self {
        self.identity
            .4
            .store(address, ::core::sync::atomic::Ordering::Relaxed);
        self
    }

    /// The identity the copies of an error share, for weak collections.
    pub fn error_identity(&self) -> usize {
        match self.object_address() {
            0 => ::std::sync::Arc::as_ptr(&self.identity) as usize,
            address => address,
        }
    }

    fn object_address(&self) -> usize {
        self.identity
            .4
            .load(::core::sync::atomic::Ordering::Relaxed)
    }

    pub fn is_opaque(&self) -> bool {
        self.identity
            .3
            .load(::core::sync::atomic::Ordering::Relaxed)
    }

    /// Whether the constructor defined an own `message` property.
    pub fn has_own_message(&self) -> bool {
        !self
            .identity
            .2
            .load(::core::sync::atomic::Ordering::Relaxed)
    }

    pub fn with_cause(mut self, cause: Self) -> Self {
        self.cause = ::core::option::Option::Some(::std::sync::Arc::new(cause));
        self
    }

    pub fn cause(&self) -> Self {
        self.cause.as_deref().cloned().unwrap_or_else(|| {
            Self::primitive(Primitive::Undefined, "undefined".encode_utf16().collect())
        })
    }

    pub fn aggregate(errors: ::std::vec::Vec<Self>, message: ::std::vec::Vec<u16>) -> Self {
        Self {
            identity: ::std::sync::Arc::default(),
            name: "AggregateError".encode_utf16().collect(),
            message,
            value: ::core::option::Option::None,
            cause: ::core::option::Option::None,
            errors: ::core::option::Option::Some(::std::sync::Arc::new(errors)),
            instance: ::core::option::Option::None,
            inspect: ::core::option::Option::None,
        }
    }

    /// `error.errors` of an AggregateError; other errors have no `errors` property.
    pub fn aggregate_errors(&self) -> ::std::vec::Vec<Self> {
        self.errors
            .as_deref()
            .cloned()
            .expect("reading errors of an error that is not an AggregateError is unsupported")
    }

    /// A `SuppressedError`: `error` was thrown while `suppressed` was pending (disposal).
    pub fn suppressed(error: Self, suppressed: Self, message: ::std::vec::Vec<u16>) -> Self {
        Self {
            identity: ::std::sync::Arc::default(),
            name: "SuppressedError".encode_utf16().collect(),
            message,
            value: ::core::option::Option::None,
            cause: ::core::option::Option::None,
            errors: ::core::option::Option::Some(::std::sync::Arc::new(::std::vec![
                error, suppressed
            ])),
            instance: ::core::option::Option::None,
            inspect: ::core::option::Option::None,
        }
    }

    /// The disposal failure `suppressed` replaces with `error`: Node's message.
    pub fn disposal(error: Self, suppressed: Self) -> Self {
        Self::suppressed(
            error,
            suppressed,
            "An error was suppressed during disposal"
                .encode_utf16()
                .collect(),
        )
    }

    /// `error.error` (`part` 0) or `error.suppressed` (1) of a `SuppressedError`.
    pub fn suppressed_part(&self, part: usize) -> Self {
        let suppressed = self.name
            == "SuppressedError"
                .encode_utf16()
                .collect::<::std::vec::Vec<u16>>();
        self.errors
            .as_deref()
            .filter(|_| suppressed && self.value.is_none())
            .and_then(|errors| errors.get(part))
            .cloned()
            .unwrap_or_else(|| {
                Self::primitive(Primitive::Undefined, "undefined".encode_utf16().collect())
            })
    }

    pub fn dom_exception(name: &str, message: ::std::vec::Vec<u16>) -> Self {
        Self::object(name.encode_utf16().collect(), message, DomException)
    }

    pub fn dom_exception_text(name: ::std::vec::Vec<u16>, message: ::std::vec::Vec<u16>) -> Self {
        Self::object(name, message, DomException)
    }

    /// One of Node.js's internal errors: a built-in error with a code.
    pub fn coded(name: &str, code: &str, message: ::std::vec::Vec<u16>) -> Self {
        let properties = ::std::vec![("code", Property::Text(code.encode_utf16().collect()))];
        Self::object(
            name.encode_utf16().collect(),
            message,
            NodeCode {
                code: code.into(),
                tagged: true,
                properties,
            },
        )
    }

    /// As `coded`, with a string that does not show the code (Node.js's WebIDL errors).
    pub fn coded_plain(name: &str, code: &str, message: ::std::vec::Vec<u16>) -> Self {
        let properties = ::std::vec![("code", Property::Text(code.encode_utf16().collect()))];
        Self::object(
            name.encode_utf16().collect(),
            message,
            NodeCode {
                code: code.into(),
                tagged: false,
                properties,
            },
        )
    }

    /// One of Node.js's errors with a code and the own properties `properties` (`code`
    /// among them); `tagged` shows the code in its `toString` (`SystemError [ERR_FS_EISDIR]: ...`).
    pub fn system(
        name: &str,
        message: ::std::vec::Vec<u16>,
        code: &str,
        tagged: bool,
        properties: ::std::vec::Vec<(&'static str, Property)>,
    ) -> Self {
        Self::object(
            name.encode_utf16().collect(),
            message,
            NodeCode {
                code: code.into(),
                tagged,
                properties,
            },
        )
    }

    /// Node.js's `util.callbackify` rejection wrapper: wraps a falsy primitive rejection in an
    /// `Error` with `code: 'ERR_FALSY_VALUE_REJECTION'` and `reason: <the falsy value>`.
    pub fn callbackify_reason(reason: Self) -> Self {
        let falsy = match reason.reason() {
            ::core::option::Option::Some(Primitive::Undefined) => {
                ::core::option::Option::Some(Property::Undefined)
            }
            ::core::option::Option::Some(Primitive::Null) => {
                ::core::option::Option::Some(Property::Null)
            }
            ::core::option::Option::Some(Primitive::Boolean(false)) => {
                ::core::option::Option::Some(Property::Bool(false))
            }
            ::core::option::Option::Some(Primitive::Number(n)) if *n == 0.0 || n.is_nan() => {
                ::core::option::Option::Some(Property::Number(*n))
            }
            ::core::option::Option::Some(Primitive::String) if reason.message.is_empty() => {
                ::core::option::Option::Some(Property::Text(::std::vec::Vec::new()))
            }
            ::core::option::Option::Some(Primitive::BigInt)
                if reason.message.as_slice() == [b'0' as u16] =>
            {
                ::core::option::Option::Some(Property::BigInt(reason.message.clone()))
            }
            _ => ::core::option::Option::None,
        };
        let ::core::option::Option::Some(prop) = falsy else {
            return reason;
        };
        Self::system(
            "Error",
            "Promise was rejected with falsy value"
                .encode_utf16()
                .collect(),
            "ERR_FALSY_VALUE_REJECTION",
            true,
            ::std::vec![
                (
                    "code",
                    Property::Text("ERR_FALSY_VALUE_REJECTION".encode_utf16().collect())
                ),
                ("reason", prop),
            ],
        )
    }

    /// The own enumerable properties of one of Node.js's errors (`code`, `errno`, ...).
    pub fn own_properties(&self) -> &[(&'static str, Property)] {
        match self
            .value
            .as_deref()
            .and_then(|value| value.downcast_ref::<NodeCode>())
        {
            ::core::option::Option::Some(coded) => &coded.properties,
            ::core::option::Option::None => &[],
        }
    }

    /// The properties the program added to the error, in order.
    pub fn added(&self) -> ::std::vec::Vec<(::std::vec::Vec<u16>, AddedValue)> {
        self.identity
            .0
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Sets the property `key` the program gives the error (replacing an earlier value in
    /// place).
    pub fn add(&self, key: &[u16], value: AddedValue) {
        let mut added = self
            .identity
            .0
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner);
        match added.iter_mut().find(|(name, _)| name.as_slice() == key) {
            ::core::option::Option::Some((_, existing)) => *existing = value,
            ::core::option::Option::None => added.push((key.to_vec(), value)),
        }
    }

    /// The own property `key` of one of Node.js's errors.
    pub fn own_property(&self, key: &[u16]) -> ::core::option::Option<&Property> {
        self.own_properties()
            .iter()
            .find(|(name, _)| name.encode_utf16().eq(key.iter().copied()))
            .map(|(_, value)| value)
    }

    /// An error a built-in constructor made (Node.js's internal errors included).
    pub fn is_builtin(&self) -> bool {
        self.value
            .as_deref()
            .is_none_or(|value| value.is::<NodeCode>())
    }

    /// A thrown object whose class overrides `toString`.
    pub fn described(self, describe: Describe) -> Self {
        let _ = self.identity.5.set(describe);
        self
    }

    /// `String(error)`: what the object's `toString` returns, else its `header`.
    pub fn to_text(&self) -> ::std::vec::Vec<u16> {
        match (self.identity.5.get(), self.value.as_deref()) {
            (::core::option::Option::Some(describe), ::core::option::Option::Some(value)) => {
                describe(value)
            }
            _ => self.header(),
        }
    }

    /// `Error.prototype.toString`, or Node.js's for an internal error: the first line of
    /// `stack` and of the report of an uncaught error.
    pub fn header(&self) -> ::std::vec::Vec<u16> {
        match self
            .value
            .as_deref()
            .and_then(|value| value.downcast_ref::<NodeCode>())
        {
            ::core::option::Option::Some(NodeCode {
                code, tagged: true, ..
            }) => {
                let mut text = self.name();
                text.extend(::std::format!(" [{code}]: ").encode_utf16());
                text.extend_from_slice(&self.message());
                text
            }
            _ => text(&self.name(), &self.message()),
        }
    }

    pub fn is_dom_exception(&self) -> bool {
        self.value
            .as_deref()
            .is_some_and(|value| value.is::<DomException>())
    }

    pub fn dom_code(&self) -> f64 {
        // Indexes are the legacy DOMException codes. The obsolete codes
        // 2, 6 and 16 are unused. Empty and unknown names both give zero.
        const NAMES: [&str; 26] = [
            "",
            "IndexSizeError",
            "",
            "HierarchyRequestError",
            "WrongDocumentError",
            "InvalidCharacterError",
            "",
            "NoModificationAllowedError",
            "NotFoundError",
            "NotSupportedError",
            "InUseAttributeError",
            "InvalidStateError",
            "SyntaxError",
            "InvalidModificationError",
            "NamespaceError",
            "InvalidAccessError",
            "",
            "TypeMismatchError",
            "SecurityError",
            "NetworkError",
            "AbortError",
            "URLMismatchError",
            "QuotaExceededError",
            "TimeoutError",
            "InvalidNodeTypeError",
            "DataCloneError",
        ];
        NAMES
            .iter()
            .position(|name| name.encode_utf16().eq(self.name.iter().copied()))
            .unwrap_or(0) as f64
    }

    /// A `RangeError` of a built-in string operation: an invalid `repeat` count (given as
    /// text), or a result longer than JavaScript strings can be.
    pub fn range(count: ::core::option::Option<::std::vec::Vec<u16>>) -> Self {
        let mut message: ::std::vec::Vec<u16> = match count {
            ::core::option::Option::Some(_) => "Invalid count value: ",
            ::core::option::Option::None => "Invalid string length",
        }
        .encode_utf16()
        .collect();
        message.extend(count.unwrap_or_default());
        Self::new("RangeError", message)
    }

    /// A thrown object of a class not extending `Error` (`address` is its identity); its
    /// text is `Object.prototype.toString`'s.
    pub fn instance<T: ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>(
        address: usize,
        value: T,
    ) -> Self {
        let mut error = Self::primitive(
            Primitive::Object(address),
            "[object Object]".encode_utf16().collect(),
        );
        error.instance = ::core::option::Option::Some(::std::sync::Arc::new(value));
        error
    }

    /// A thrown function value (`identity` is its identity).
    pub fn function<T: ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>(
        identity: usize,
        value: T,
    ) -> Self {
        let mut error = Self::primitive(
            Primitive::Function(identity),
            "[Function]".encode_utf16().collect(),
        );
        error.instance = ::core::option::Option::Some(::std::sync::Arc::new(value));
        error
    }

    /// The first line Node.js prints for an unhandled rejection with this reason: `None` for an
    /// Error (whose own line it prints) or a function, else Node.js's `UnhandledPromiseRejection`
    /// naming the reason as its `noSideEffectsToString` does (the string itself, `#<Object>`,
    /// `[object Array]`, or `#<Failure>` for an object of the class `Failure`).
    pub fn rejection_line(&self) -> ::core::option::Option<::std::string::String> {
        let reason = match self.reason() {
            ::core::option::Option::None => {
                if let Some(data) = super::__tsr_dyn::data(self) {
                    let reason = if data.is_array() {
                        "[object Array]"
                    } else {
                        "\u{23}<Object>"
                    };
                    return ::core::option::Option::Some(::std::format!(
                        "UnhandledPromiseRejection: This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason \"{reason}\"."
                    ));
                }
                return ::core::option::Option::None;
            }
            ::core::option::Option::Some(Primitive::Object(_)) => {
                // The class name `util.inspect` shows first.
                let inspected = (self.inspect?)(self.instance.as_deref()?);
                let text = ::std::string::String::from_utf16_lossy(&inspected);
                ::std::format!("\u{23}<{}>", text.split(' ').next()?)
            }
            ::core::option::Option::Some(Primitive::Function(_)) => {
                return ::core::option::Option::None;
            }
            ::core::option::Option::Some(_) => {
                ::std::string::String::from_utf16_lossy(&self.message())
            }
        };
        ::core::option::Option::Some(::std::format!(
            "UnhandledPromiseRejection: This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason \"{reason}\"."
        ))
    }

    /// What Node.js prints when nothing catches this error, between the throw site and its
    /// version: `util.inspect` of a thrown object (see `Display`), and for a primitive its
    /// text (nothing for a symbol) and a hint about `--trace-uncaught`.
    pub fn uncaught_line(&self) -> ::std::string::String {
        if let Some(shown) = super::__tsr_dyn::data(self).and_then(super::__tsr_dyn::shown) {
            return ::std::string::String::from_utf16_lossy(&super::__tsr_host_console::inspect(
                &shown,
                super::__tsr_host_console::UNCAUGHT,
            ));
        }
        match self.reason() {
            ::core::option::Option::None
            | ::core::option::Option::Some(Primitive::Object(_) | Primitive::Function(_)) => {
                ::std::format!("{self}")
            }
            ::core::option::Option::Some(primitive) => {
                let text = if matches!(primitive, Primitive::Symbol(_)) {
                    ::std::string::String::new()
                } else {
                    ::std::string::String::from_utf16_lossy(&self.message())
                };
                ::std::format!(
                    "{text}\n(Use `node --trace-uncaught ...` to show where the exception was thrown)"
                )
            }
        }
    }

    /// The error with `inspect` as the `util.inspect` of its thrown object.
    pub fn inspected(mut self, inspect: Inspect) -> Self {
        self.inspect = ::core::option::Option::Some(inspect);
        self
    }

    /// The error with `label` as its text (`[Function: name]` for a thrown function).
    pub fn labelled(mut self, label: &str) -> Self {
        self.message = label.encode_utf16().collect();
        self
    }

    /// The thrown object of a class not extending `Error`, if it has type `T`.
    pub fn instance_object<T: ::core::any::Any>(&self) -> ::core::option::Option<&T> {
        self.instance.as_deref()?.downcast_ref::<T>()
    }

    /// A thrown object with the `name` and `message` it had when it was thrown.
    pub fn object<T: ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>(
        name: ::std::vec::Vec<u16>,
        message: ::std::vec::Vec<u16>,
        value: T,
    ) -> Self {
        Self {
            identity: ::std::sync::Arc::default(),
            name,
            message,
            value: ::core::option::Option::Some(::std::sync::Arc::new(value)),
            cause: ::core::option::Option::None,
            errors: ::core::option::Option::None,
            instance: ::core::option::Option::None,
            inspect: ::core::option::Option::None,
        }
    }
}

fn write_units(f: &mut ::core::fmt::Formatter<'_>, units: &[u16]) -> ::core::fmt::Result {
    for c in ::core::char::decode_utf16(units.iter().copied()) {
        ::core::fmt::Write::write_char(f, c.unwrap_or(::core::char::REPLACEMENT_CHARACTER))?;
    }
    Ok(())
}

/// `Error.prototype.toString` of a name and a message.
pub fn text(name: &[u16], message: &[u16]) -> ::std::vec::Vec<u16> {
    let mut text = name.to_vec();
    if !name.is_empty() && !message.is_empty() {
        text.extend([58, 32]);
    }
    text.extend_from_slice(message);
    text
}

impl ::core::fmt::Display for Error {
    fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
        if let (::core::option::Option::Some(inspect), ::core::option::Option::Some(instance)) =
            (self.inspect, self.instance.as_deref())
        {
            return write_units(f, &inspect(instance));
        }
        if let Some(data) = super::__tsr_dyn::data(self) {
            return match data.to_text() {
                Ok(text) => write_units(f, &text),
                Err(error) => ::core::fmt::Display::fmt(&error, f),
            };
        }
        // `Error.prototype.toString`: the name and the message, joined by `: ` when both
        // are non-empty (Node.js's internal errors show their code too).
        write_units(f, &self.header())
    }
}

impl ::core::fmt::Debug for Error {
    fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
        f.debug_struct("Error")
            .field(
                "name",
                &::std::string::String::from_utf16_lossy(&self.name()),
            )
            .field(
                "message",
                &::std::string::String::from_utf16_lossy(&self.message()),
            )
            .finish_non_exhaustive()
    }
}

impl ::core::cmp::PartialEq for Error {
    fn eq(&self, other: &Self) -> bool {
        self.name() == other.name()
            && self.message() == other.message()
            && match (&self.value, &other.value) {
                (::core::option::Option::None, ::core::option::Option::None) => true,
                (::core::option::Option::Some(a), ::core::option::Option::Some(b)) => {
                    ::std::sync::Arc::ptr_eq(a, b)
                }
                _ => false,
            }
    }
}

impl ::core::cmp::Eq for Error {}

impl ::std::error::Error for Error {}
