//! Compiler value types, interned so they stay `Copy` while nesting arbitrarily.
//!
//! The IR spells a type as a string: the scalar names (`f64`, `bool`, `text`, `bytes`,
//! `dataview`), the historical shorthands (`optionalnumber`, `optionaltext`, `array:f64`,
//! `array:bool`, `array:text`), and the generic forms `array<T>`, `optional<T>`,
//! `record<Name>`, `dict<T>`, `map<K,V>` and `set<K>` (keys are `f64`, `bool`, `text` or `symbol`),
//! function types `fn<R;P1;P2>` (result first, then the parameters), and `class<Root>`: a
//! shared handle to an object of any class in the hierarchy rooted at `Root`; `typed<K>` (an
//! owned `Uint8Array`, `Uint32Array` or `Int32Array` for `K` = `u8`, `u32`, `i32`, or the bytes
//! of an owned `DataView` for `view`), `bigint` (an arbitrary-precision integer) and `union<A;B>` (a union of two or
//! three of `f64`, `bool` and `text`, a Rust enum), and `host<K>` (a value of the host platform
//! layer: `crypto`, `subtle` or `cryptokey`), and the weak types `weakmap<K;V>`, `weakset<K>`,
//! `weakref<K>` (keys are `class<Root>` or `record<Name>` handles, or `object` for any of them
//! in a map or set) and `finreg<H>` (a
//! `FinalizationRegistry` holding values of type `H`). Equal spellings and shorthands
//! intern to the same id.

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
    /// A function value: parameter types (passed as function parameters are) and the result.
    Fn(Vec<Scalar>, Scalar),
    /// A shared handle to a class instance, named by the root of its hierarchy.
    Class(String),
    /// An owned typed array (`Uint8Array`, `Uint32Array`, `Int32Array`), or the owned bytes
    /// of a `DataView` over its own whole buffer.
    Typed(Typed),
    /// A JavaScript `bigint`: an exact integer of any size (`native/src/bigint.rs`).
    BigInt,
    /// A JavaScript `symbol`: a unique id compared by identity.
    Symbol,
    /// A value that is always `undefined` (a parameter only ever given `undefined`): `()`.
    Unit,
    /// A function type's parameter that functions of the type change in place: the caller
    /// lends a collection it owns mutably.
    Mut(Scalar),
    /// The result of a function that never returns (TypeScript's `never`): `Infallible`.
    Never,
    /// A JavaScript promise of a value (`void` for nothing): a shared handle.
    Promise(Scalar),
    /// The resolving functions of a promise made by `new Promise(executor)`.
    Resolver(Scalar),
    /// A thrown or rejected JavaScript error.
    Error,
    /// A union of primitives (`number | string`, `string | boolean`, ...): a Rust enum with
    /// one variant per member, in the order `f64`, `bool`, `text`.
    Union(Vec<Scalar>),
    /// An object of a package kept as JavaScript (interop mode): a handle into the engine.
    JsObject,
    /// An owned function value (`func<R;P1;P2>`): a shared, thread-safe closure that can be
    /// stored, copied and returned. Calls always return `Result` (JavaScript functions may
    /// throw). Parameters are passed as a function's are.
    Func(Vec<Scalar>, Scalar),
    /// A local shared between a function and the closures capturing it (`cell<T>`): reads
    /// and writes go through the shared cell, so every holder sees every change.
    Cell(Scalar),
    /// A JavaScript `Date`: a shared handle to a mutable time value, compared by identity.
    Date,
    /// A JavaScript `RegExp`: a shared handle to a program and a mutable `lastIndex`,
    /// compared by identity.
    RegExp,
    /// A generator object (or another iterator compiled as one) yielding values of a type,
    /// returning a value (`void`, or an optional: a done generator gives `undefined`) and sent
    /// values by `next(value)` (`unit`, or an optional): a shared handle. `async` for an
    /// async generator, whose `next()` returns a promise.
    Gen {
        yields: Scalar,
        returns: Scalar,
        sent: Scalar,
        is_async: bool,
    },
    /// An iterator result (`IteratorResult<T, R>`): a yielded or a returned value.
    Step(Scalar, Scalar),
    /// A value of the host platform layer (`crypto`, `crypto.subtle`, a `CryptoKey`).
    Host(Host),
    /// A dynamically typed JavaScript value (`dyn`): `unknown`, `object`, `Record<string,
    /// unknown>` and arrays of them, `JSON.parse` results. A tagged value whose arrays and
    /// objects are shared handles (see native/src/dyn_value.rs).
    Dyn,
    /// A `WeakMap` from objects of a class hierarchy (or a record with identity) to values.
    WeakMap(Scalar, Scalar),
    /// A `WeakSet` of objects.
    WeakSet(Scalar),
    /// A `WeakRef` to an object.
    WeakRef(Scalar),
    /// A `FinalizationRegistry` with held values of a type.
    Registry(Scalar),
    /// `object` as the key type of a `WeakMap` or `WeakSet`: any object with identity.
    WeakObject,
    /// A symbol or a handle to an object whose concrete type is erased.
    WeakKey,
    /// A module namespace object as a member of a union with other values (`typeof ns |
    /// number`): its module's number, like a lone namespace value (`module`, which is `f64`),
    /// but a member of its own so the union tells it apart from a number.
    Module,
}

/// The kinds of host platform values (see native/src/host/).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Host {
    Crypto,
    Subtle,
    CryptoKey,
    CryptoKeyPair,
    TextDecoder,
    Buffer,
    Blob,
    AbortController,
    AbortSignal,
    Url,
    UrlSearchParams,
    Response,
    Headers,
    FormData,
    Stats,
    Dirent,
    SpawnSyncResult,
    Request,
    RequestInit,
    FetchInput,
    BodyStream,
    BodyReader,
    ReadResult,
    Canvas,
    Context2d,
    Gradient,
    Path2d,
    ImageData,
    /// A `node:crypto` `Hash` or `Hmac`.
    Hash,
    /// A `PerformanceMark` or `PerformanceMeasure`.
    PerformanceEntry,
    /// Intl formatters held as values (formats resolved at conversion).
    NumberFormat,
    PluralRules,
    DateTimeFormat,
    ListFormat,
    RelativeTimeFormat,
    DisplayNames,
    /// An `ArrayBuffer` that views of several kinds share (see native/src/host/views.rs).
    ArrayBuffer,
    /// A typed array or DataView over a shared ArrayBuffer, by element kind (the same Rust
    /// type for every kind).
    View(Typed),
    /// `Intl.Collator` and `Intl.Segmenter` (ICU4X, native/src/host/icu.rs).
    Collator,
    Segmenter,
    /// What a `never` parameter takes: a value nothing can look at, until a function of its own
    /// type takes it out again (`Held` in native/src/dyn_value.rs).
    Held,
}

impl Host {
    const ALL: [(Self, &'static str, &'static str); 53] = [
        (Self::Held, "held", "self::__tsr_dyn::Held"),
        (Self::Crypto, "crypto", "self::__tsr_host_crypto::Crypto"),
        (Self::Subtle, "subtle", "self::__tsr_host_crypto::Subtle"),
        (
            Self::CryptoKey,
            "cryptokey",
            "self::__tsr_host_crypto::CryptoKey",
        ),
        (
            Self::CryptoKeyPair,
            "cryptokeypair",
            "self::__tsr_host_crypto::CryptoKeyPair",
        ),
        (
            Self::TextDecoder,
            "textdecoder",
            "self::__tsr_host_encoding::TextDecoder",
        ),
        (Self::Blob, "blob", "self::__tsr_host_blob::Blob"),
        (
            Self::Buffer,
            "buffer",
            "self::__tsr_host_node_buffer::Buffer",
        ),
        (
            Self::AbortController,
            "abortcontroller",
            "self::__tsr_host_abort::AbortController",
        ),
        (
            Self::AbortSignal,
            "abortsignal",
            "self::__tsr_host_abort::AbortSignal",
        ),
        (Self::Url, "url", "self::__tsr_host_url::Url"),
        (
            Self::UrlSearchParams,
            "urlsearchparams",
            "self::__tsr_host_url::SearchParams",
        ),
        (
            Self::Response,
            "response",
            "self::__tsr_host_fetch::Response",
        ),
        (Self::Headers, "headers", "self::__tsr_host_fetch::Headers"),
        (
            Self::FormData,
            "formdata",
            "self::__tsr_host_formdata::FormData",
        ),
        (Self::Stats, "stats", "self::__tsr_host_fs::Stats"),
        (Self::Dirent, "dirent", "self::__tsr_host_fs::Dirent"),
        (
            Self::SpawnSyncResult,
            "spawnsyncresult",
            "self::__tsr_host_child_process::SpawnSyncResult",
        ),
        (Self::Request, "request", "self::__tsr_host_fetch::Request"),
        (
            Self::RequestInit,
            "requestinit",
            "self::__tsr_host_fetch::RequestInit",
        ),
        (
            Self::FetchInput,
            "fetchinput",
            "self::__tsr_host_fetch::Input",
        ),
        (
            Self::BodyStream,
            "bodystream",
            "self::__tsr_host_fetch::BodyStream",
        ),
        (
            Self::BodyReader,
            "bodyreader",
            "self::__tsr_host_fetch::BodyReader",
        ),
        (
            Self::ReadResult,
            "readresult",
            "self::__tsr_host_fetch::ReadResult",
        ),
        (Self::Canvas, "canvas", "self::__tsr_host_canvas::Canvas"),
        (
            Self::Context2d,
            "context2d",
            "self::__tsr_host_canvas::Context",
        ),
        (
            Self::Gradient,
            "gradient",
            "self::__tsr_host_canvas::Gradient",
        ),
        (Self::Path2d, "path2d", "self::__tsr_host_canvas::Path2D"),
        (
            Self::ImageData,
            "imagedata",
            "self::__tsr_host_canvas::ImageData",
        ),
        (Self::Hash, "hash", "self::__tsr_host_node_crypto::Hash"),
        (
            Self::PerformanceEntry,
            "perfentry",
            "self::__tsr_host_time::PerformanceEntry",
        ),
        (
            Self::NumberFormat,
            "numberformat",
            "self::__tsr_host_intl::NumberFormat",
        ),
        (
            Self::PluralRules,
            "pluralrules",
            "self::__tsr_host_intl::PluralRules",
        ),
        (
            Self::DateTimeFormat,
            "datetimeformat",
            "self::__tsr_host_intl::DateTimeFormat",
        ),
        (
            Self::ListFormat,
            "listformat",
            "self::__tsr_host_intl::ListFormat",
        ),
        (
            Self::RelativeTimeFormat,
            "relativetimeformat",
            "self::__tsr_host_intl::RelativeTimeFormat",
        ),
        (
            Self::DisplayNames,
            "displaynames",
            "self::__tsr_host_intl::DisplayNames",
        ),
        (
            Self::ArrayBuffer,
            "arraybuffer",
            "self::__tsr_host_views::ArrayBuffer",
        ),
        (
            Self::View(Typed::U8),
            "view_u8",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::U8Clamped),
            "view_u8c",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::I8),
            "view_i8",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::U16),
            "view_u16",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::I16),
            "view_i16",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::U32),
            "view_u32",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::I32),
            "view_i32",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::F16),
            "view_f16",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::F32),
            "view_f32",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::F64),
            "view_f64",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::I64),
            "view_i64",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::U64),
            "view_u64",
            "self::__tsr_host_views::View",
        ),
        (
            Self::View(Typed::View),
            "view_data",
            "self::__tsr_host_views::View",
        ),
        (Self::Collator, "collator", "self::__tsr_host_icu::Collator"),
        (
            Self::Segmenter,
            "segmenter",
            "self::__tsr_host_icu::Segmenter",
        ),
    ];

    fn named(name: &str) -> Option<Self> {
        Self::ALL
            .iter()
            .find(|(_, known, _)| *known == name)
            .map(|(host, ..)| *host)
    }

    fn rust(self) -> &'static str {
        Self::ALL
            .iter()
            .find(|(host, ..)| *host == self)
            .map(|(.., rust)| *rust)
            .expect("every host kind is listed")
    }
}

/// The handles of shared ArrayBuffers a union may hold, and their variants in its enum.
/// Keep the order of UNION_ORDER in transpile.mjs.
pub(crate) const VIEW_HANDLES: [(Host, &str); 14] = [
    (Host::ArrayBuffer, "SharedBuffer"),
    (Host::View(Typed::U8), "ViewU8"),
    (Host::View(Typed::U8Clamped), "ViewU8Clamped"),
    (Host::View(Typed::I8), "ViewI8"),
    (Host::View(Typed::U16), "ViewU16"),
    (Host::View(Typed::I16), "ViewI16"),
    (Host::View(Typed::U32), "ViewU32"),
    (Host::View(Typed::I32), "ViewI32"),
    (Host::View(Typed::F16), "ViewF16"),
    (Host::View(Typed::F32), "ViewF32"),
    (Host::View(Typed::F64), "ViewF64"),
    (Host::View(Typed::I64), "ViewI64"),
    (Host::View(Typed::U64), "ViewU64"),
    (Host::View(Typed::View), "ViewData"),
];

/// The element kind of an owned typed array.
/// Keep the numeric kinds in the same order as UNION_ORDER in transpile.mjs.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum Typed {
    U8,
    /// `Uint8ClampedArray`: bytes, stored clamped and rounded (ties to even).
    U8Clamped,
    I8,
    U16,
    I16,
    U32,
    I32,
    /// `Float16Array`: binary16 values are exactly representable in f32.
    F16,
    /// `Float32Array`: numbers rounded to single precision.
    F32,
    /// `Float64Array`: numbers as they are.
    F64,
    /// The bytes a `DataView` covers (all of its own buffer).
    View,
    /// `BigInt64Array`: bigints stored as their low 64 bits, read back signed.
    I64,
    /// `BigUint64Array`: bigints stored as their low 64 bits, read back unsigned.
    U64,
}

impl Typed {
    pub(crate) const NUMERIC_COUNT: usize = Self::View as usize;

    /// `BigInt64Array` or `BigUint64Array`: elements are bigints, not numbers.
    pub(crate) fn is_bigint(self) -> bool {
        matches!(self, Self::I64 | Self::U64)
    }

    /// The Rust element type.
    pub(crate) fn rust(self) -> &'static str {
        match self {
            Self::U8 | Self::U8Clamped | Self::View => "u8",
            Self::I8 => "i8",
            Self::U16 => "u16",
            Self::I16 => "i16",
            Self::U32 => "u32",
            Self::I32 => "i32",
            Self::F16 | Self::F32 => "f32",
            Self::F64 => "f64",
            Self::I64 => "i64",
            Self::U64 => "u64",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) struct Scalar(u32);

/// The values of the module being emitted that can be on a reference cycle through function
/// values (see `emitter::classes::Environments`): handles of these hierarchies, records holding
/// them, and (when `functions`) function values. Set per emission, on its thread.
#[derive(Clone, Default)]
pub(crate) struct Traced {
    pub roots: std::collections::HashSet<String>,
    pub records: std::collections::HashSet<String>,
    pub functions: bool,
}

thread_local! {
    static TRACED: std::cell::RefCell<Traced> = std::cell::RefCell::default();
}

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

    /// Sets what can be on a cycle through function values in the module being emitted.
    pub(crate) fn set_traced(traced: Traced) {
        TRACED.with(|current| *current.borrow_mut() = traced);
    }

    /// Whether a value of this type can hold objects or function values on a cycle through
    /// function values: a closure keeps it in its environment, and a shared cell holding it is
    /// an object the collector traces (`self::__tsr_object::Shared`).
    pub(crate) fn traced(self) -> bool {
        match self.def() {
            Def::Class(root) => TRACED.with(|traced| traced.borrow().roots.contains(&root)),
            Def::Record(name) => TRACED.with(|traced| traced.borrow().records.contains(&name)),
            Def::Func(..) => TRACED.with(|traced| traced.borrow().functions),
            Def::Optional(inner)
            | Def::Array(inner)
            | Def::Dict(inner)
            | Def::Cell(inner)
            | Def::Promise(inner)
            | Def::Resolver(inner) => inner.traced(),
            Def::Map(key, value) => key.traced() || value.traced(),
            Def::Set(key) => key.traced(),
            Def::Union(members) => members.iter().any(|member| member.traced()),
            _ => false,
        }
    }

    /// The cell type a `__TsrCellN` alias stands for.
    pub(crate) fn cell_by_alias(id: u32) -> Option<Self> {
        let table = TABLE.lock().expect("type table");
        matches!(table.get(id as usize), Some(Def::Cell(..))).then_some(Self(id))
    }

    fn intern(def: Def) -> Self {
        let mut table = TABLE.lock().expect("type table");
        if let Some(index) = table.iter().position(|known| *known == def) {
            return Self(index as u32);
        }
        table.push(def);
        Self((table.len() - 1) as u32)
    }

    /// `T | undefined` or `T | null` (one empty value), or `T | null | undefined`: an
    /// optional of an optional (`None` is `undefined`, `Some(None)` is `null`).
    pub(crate) fn optional(value: Self) -> Option<Self> {
        match value.def() {
            Def::Optional(inner) if !matches!(inner.def(), Def::Optional(_)) => {
                Some(Self::intern(Def::Optional(value)))
            }
            Def::Optional(_) | Def::Bytes | Def::DataView | Def::Void | Def::Never => None,
            _ => Some(Self::intern(Def::Optional(value))),
        }
    }

    /// An array; its elements may be optional (`(T | undefined)[]`), as JavaScript arrays can
    /// hold `undefined` and `null`.
    pub(crate) fn array(element: Self) -> Option<Self> {
        match element.def() {
            Def::Bytes | Def::DataView | Def::Void => None,
            _ => Some(Self::intern(Def::Array(element))),
        }
    }

    /// The element kind of an owned typed array.
    pub(crate) fn typed(self) -> Option<Typed> {
        match self.def() {
            Def::Typed(kind) => Some(kind),
            _ => None,
        }
    }

    pub(crate) fn typed_of(kind: Typed) -> Self {
        Self::intern(Def::Typed(kind))
    }

    pub(crate) fn symbol() -> Self {
        Self::intern(Def::Symbol)
    }

    /// The module namespace member of a union (see `Def::Module`).
    pub(crate) fn module() -> Self {
        Self::intern(Def::Module)
    }

    /// Whether this is the module namespace member of a union (checked without interning it,
    /// so programs without one keep their type numbering).
    pub(crate) fn is_module(self) -> bool {
        matches!(self.def(), Def::Module)
    }

    /// A union member type as the IR names it: `module` is the namespace member (a lone
    /// namespace value is `f64`).
    pub(crate) fn parse_member(text: &str) -> Option<Self> {
        if text == "module" {
            Some(Self::module())
        } else {
            Self::parse(text)
        }
    }

    pub(crate) fn mixed_key() -> Self {
        Self::intern(Def::WeakKey)
    }

    pub(crate) fn unit() -> Self {
        Self::intern(Def::Unit)
    }

    /// The uninhabited result of a function that never returns.
    pub(crate) fn never() -> Self {
        Self::intern(Def::Never)
    }

    pub(crate) fn bigint() -> Self {
        Self::intern(Def::BigInt)
    }

    /// A promise of `value` (`void` for a promise of nothing).
    pub(crate) fn promise(value: Self) -> Option<Self> {
        match value.def() {
            Def::Bytes
            | Def::DataView
            | Def::Fn(..)
            | Def::Mut(_)
            | Def::Resolver(_)
            | Def::Promise(_) => None,
            _ => Some(Self::intern(Def::Promise(value))),
        }
    }

    /// A generator object yielding `value` (returning nothing, sent nothing).
    pub(crate) fn generator(value: Self) -> Option<Self> {
        Self::generator_of(value, Self::Void, Self::unit(), false)
    }

    /// A generator object yielding `yields`, returning `returns` (`void` or an optional) and
    /// sent `sent` (`unit` or an optional); `is_async` for an async generator.
    pub(crate) fn generator_of(
        yields: Self,
        returns: Self,
        sent: Self,
        is_async: bool,
    ) -> Option<Self> {
        let storable = |value: Self| {
            !matches!(
                value.def(),
                Def::Bytes
                    | Def::DataView
                    | Def::Void
                    | Def::Never
                    | Def::Fn(..)
                    | Def::Mut(_)
                    | Def::Resolver(_)
                    | Def::Cell(_)
            )
        };
        let completion = |value: Self, empty: Self| value == empty || value.defined().is_some();
        if !storable(yields)
            || !completion(returns, Self::Void)
            || returns != Self::Void && !storable(returns)
            || !completion(sent, Self::unit()) && sent != Self::dynamic()
            || sent != Self::unit() && !storable(sent)
        {
            return None;
        }
        Some(Self::intern(Def::Gen {
            yields,
            returns,
            sent,
            is_async,
        }))
    }

    /// The parts of a generator type: yielded, returned and sent value types, and whether it
    /// is an async generator.
    pub(crate) fn generator_parts(self) -> Option<(Self, Self, Self, bool)> {
        match self.def() {
            Def::Gen {
                yields,
                returns,
                sent,
                is_async,
            } => Some((yields, returns, sent, is_async)),
            _ => None,
        }
    }

    /// The type a (synchronous) generator object yields.
    pub(crate) fn yielded(self) -> Option<Self> {
        match self.def() {
            Def::Gen {
                yields,
                is_async: false,
                ..
            } => Some(yields),
            _ => None,
        }
    }

    /// An iterator result of `yields` and `returns` (`void` or an optional).
    pub(crate) fn step(yields: Self, returns: Self) -> Option<Self> {
        Self::generator_of(yields, returns, Self::unit(), false)?;
        Some(Self::intern(Def::Step(yields, returns)))
    }

    /// The yielded and returned value types of an iterator result.
    pub(crate) fn step_parts(self) -> Option<(Self, Self)> {
        match self.def() {
            Def::Step(yields, returns) => Some((yields, returns)),
            _ => None,
        }
    }

    /// The value type of a promise.
    pub(crate) fn promised(self) -> Option<Self> {
        match self.def() {
            Def::Promise(value) => Some(value),
            _ => None,
        }
    }

    /// Primitives can be combined with a Date, a typed array, or any combination of
    /// Buffer, numeric typed arrays and one ordinary array or class. Keep the traceable member last.
    pub(crate) fn union(members: &[Self]) -> Option<Self> {
        // A namespace alongside primitives (`typeof ns | number | string`) and at most one array
        // or class handle, kept last.
        // Or alongside a Date, a bigint, or several classes (no array then).
        if let Some(&module) = members.iter().find(|member| member.is_module()) {
            let mut ordered: Vec<Self> = [
                Self::F64,
                Self::Bool,
                Self::Text,
                Self::bigint(),
                module,
                Self::date(),
            ]
            .into_iter()
            .filter(|member| members.contains(member))
            .collect();
            let rest: Vec<Self> = members
                .iter()
                .copied()
                .filter(|member| !ordered.contains(member))
                .collect();
            let plain = !ordered.contains(&Self::bigint()) && !ordered.contains(&Self::date());
            match rest.as_slice() {
                [] => {}
                [object] if plain => {
                    match object.def() {
                        Def::Array(element)
                            if !matches!(element.def(), Def::Fn(..) | Def::Func(..)) => {}
                        Def::Class(_) => {}
                        _ => return None,
                    }
                    ordered.push(*object);
                }
                classes
                    if !ordered.contains(&Self::date())
                        && classes.iter().all(|ty| ty.is_class())
                        && classes
                            .iter()
                            .enumerate()
                            .all(|(index, ty)| !classes[..index].contains(ty)) =>
                {
                    ordered.extend_from_slice(classes);
                }
                _ => return None,
            }
            return (ordered.len() >= 2).then(|| Self::intern(Def::Union(ordered)));
        }
        // A PromiseLike value: a promise or an instance of one of the thenable classes' roots.
        if let [promise, objects @ ..] = members
            && promise.promised().is_some()
            && !objects.is_empty()
            && objects.iter().all(|object| object.is_class())
            && objects
                .iter()
                .enumerate()
                .all(|(index, object)| !objects[..index].contains(object))
        {
            return Some(Self::intern(Def::Union(members.to_vec())));
        }
        // A value or a promise of one (`string | Uint8Array | Promise<Uint8Array>`): the promise
        // first, and the others as they are ordered without it.
        if let [promise, rest @ ..] = members
            && promise.promised().is_some()
            && !rest.is_empty()
        {
            let plain = |member: &Self| {
                matches!(*member, Self::F64 | Self::Bool | Self::Text)
                    || *member == Self::host(Host::Buffer)
                    || member.view_variant().is_some()
                    || member.typed().is_some_and(|kind| kind != Typed::View)
                    || member.element().is_some()
                    || member.is_class()
            };
            if !rest.iter().all(plain) {
                return None;
            }
            let rest = match rest {
                [one] => vec![*one],
                several => Self::union(several)?.union_members()?,
            };
            return Some(Self::intern(Def::Union(
                [*promise].into_iter().chain(rest).collect(),
            )));
        }
        let mut ordered: Vec<Self> = [
            Self::F64,
            Self::Bool,
            Self::Text,
            Self::bigint(),
            Self::symbol(),
        ]
        .into_iter()
        .filter(|member| members.contains(member))
        .collect();
        // A callable union holds distinct shared handles for its object
        // alternatives, including built-ins, shared arrays and records.
        if let Some(function) = members.iter().find(|ty| ty.func_signature().is_some()) {
            let mut rest = members.iter().filter(|member| !ordered.contains(member));
            if rest.next() != Some(function) {
                return None;
            }
            let objects: Vec<_> = rest.copied().collect();
            ordered.push(*function);
            for object in objects {
                if !object.union_handle() || ordered.contains(&object) {
                    return None;
                }
                ordered.push(object);
            }
            return (ordered.len() >= 2).then(|| Self::intern(Def::Union(ordered)));
        }
        // Exact primitive values can accompany class handles, including
        // the original receiver of a non-callable then getter.
        if ordered.contains(&Self::bigint()) || ordered.contains(&Self::symbol()) {
            for member in members {
                if !ordered.contains(member) {
                    if !member.is_class() {
                        return None;
                    }
                    ordered.push(*member);
                }
            }
            return (ordered.len() >= 2).then(|| Self::intern(Def::Union(ordered)));
        }
        let date = Self::date();
        let buffer = Self::host(Host::Buffer);
        let mut typed: Vec<_> = members.iter().filter_map(|member| member.typed()).collect();
        if members.contains(&date) && (members.contains(&buffer) || !typed.is_empty()) {
            return None;
        }
        if typed.contains(&Typed::View) {
            return None;
        }
        typed.sort_unstable();
        typed.dedup();
        ordered.extend(
            [date, buffer]
                .into_iter()
                .filter(|member| members.contains(member)),
        );
        // An ArrayBuffer and the views of shared ArrayBuffers: handles compared by identity.
        let handles: Vec<_> = VIEW_HANDLES
            .iter()
            .map(|(host, _)| Self::host(*host))
            .filter(|handle| members.contains(handle))
            .collect();
        if !handles.is_empty() && members.contains(&date) {
            return None;
        }
        ordered.extend(handles);
        ordered.extend(typed.iter().copied().map(Self::typed_of));
        let rest: Vec<_> = members
            .iter()
            .copied()
            .filter(|member| !ordered.contains(member))
            .collect();
        // One object or many (`R | R[]`): an array and a class handle.
        if let [list, object] = rest.as_slice()
            && typed.is_empty()
            && !members.contains(&date)
            && !members.contains(&buffer)
            && matches!(list.def(), Def::Array(element) if !matches!(element.def(), Def::Fn(..) | Def::Func(..)))
            && object.is_class()
        {
            ordered.extend([*list, *object]);
        } else if rest.len() > 1
            && typed.is_empty()
            && !members.contains(&date)
            && rest.iter().all(|ty| ty.is_class())
        {
            for member in rest {
                if ordered.contains(&member) {
                    return None;
                }
                ordered.push(member);
            }
        } else if let Some(&last) = rest.first() {
            if rest.len() > 1 || members.contains(&date) {
                return None;
            }
            match last.def() {
                Def::Array(element) if !matches!(element.def(), Def::Fn(..) | Def::Func(..)) => {}
                Def::Class(_) => {}
                _ => return None,
            }
            ordered.push(last);
        }
        (ordered.len() >= 2).then(|| Self::intern(Def::Union(ordered)))
    }

    /// The element type of a union's object member: an array's element, or a numeric typed
    /// array's (`Uint8Array` is held as the `Vec<u8>` of the enum's array variant).
    pub(crate) fn union_object_element(self) -> Option<String> {
        if let Some(element) = self.element() {
            return Some(element.to_string());
        }
        match self.typed() {
            Some(Typed::View) | None => None,
            Some(kind) => Some(kind.rust().to_owned()),
        }
    }

    /// The members of a primitive union.
    pub(crate) fn union_members(self) -> Option<Vec<Self>> {
        match self.def() {
            Def::Union(members) => Some(members),
            _ => None,
        }
    }

    /// The resolving functions of a promise of `value`.
    pub(crate) fn resolver(value: Self) -> Self {
        Self::intern(Def::Resolver(value))
    }

    /// The value type of a promise's resolving functions.
    pub(crate) fn resolved_by(self) -> Option<Self> {
        match self.def() {
            Def::Resolver(value) => Some(value),
            _ => None,
        }
    }

    /// The variant of an ArrayBuffer or a view of one in a union.
    pub(crate) fn view_variant(self) -> Option<&'static str> {
        let Def::Host(host) = self.def() else {
            return None;
        };
        VIEW_HANDLES
            .iter()
            .find(|(handle, _)| *handle == host)
            .map(|(_, variant)| *variant)
    }

    /// In a mixed union, Array, Array2, ... hold typed arrays and List the ordinary array.
    /// A lone array keeps its original Array variant.
    pub(crate) fn union_variant(self, member: Self) -> Option<String> {
        let members = self.union_members()?;
        if !members.contains(&member) {
            return None;
        }
        Self::variant_in(&members, member)
    }

    pub(crate) fn union_handle(self) -> bool {
        matches!(
            self.def(),
            Def::Class(_) | Def::Date | Def::RegExp | Def::Host(Host::Buffer) | Def::Promise(_)
        )
    }

    pub(crate) fn object_variant(index: usize) -> String {
        if index == 0 {
            "Object".to_owned()
        } else {
            format!("Object{}", index + 1)
        }
    }

    pub(crate) fn array_variant(index: usize) -> String {
        if index == 0 {
            "Array".to_owned()
        } else {
            format!("Array{}", index + 1)
        }
    }

    fn variant_in(members: &[Self], member: Self) -> Option<String> {
        if member.typed().is_some() {
            let index = members
                .iter()
                .filter(|ty| ty.typed().is_some())
                .position(|ty| *ty == member)?;
            return Some(Self::array_variant(index));
        }
        if member.union_handle() && members.iter().any(|ty| ty.func_signature().is_some()) {
            let index = members
                .iter()
                .filter(|ty| ty.union_handle())
                .position(|ty| *ty == member)?;
            return Some(Self::object_variant(index));
        }
        if member.is_class() {
            let index = members
                .iter()
                .filter(|ty| ty.is_class())
                .position(|ty| *ty == member)?;
            return Some(Self::object_variant(index));
        }
        if let Some(variant) = member.view_variant() {
            return Some(variant.to_owned());
        }
        match member {
            Self::F64 => Some("Number"),
            Self::Bool => Some("Boolean"),
            Self::Text => Some("String"),
            _ if member == Self::bigint() => Some("BigInt"),
            _ if member == Self::symbol() => Some("Symbol"),
            _ if member.is_module() => Some("Module"),
            _ if member == Self::date() => Some("Date"),
            _ if member == Self::host(Host::Buffer) => Some("Buffer"),
            _ if member.element().is_some()
                && (members.contains(&Self::host(Host::Buffer))
                    || members.iter().any(|ty| ty.typed().is_some())) =>
            {
                Some("List")
            }
            _ if member.union_object_element().is_some() => Some("Array"),
            _ if member.promised().is_some() => Some("Promise"),
            _ if member.func_signature().is_some() => Some("Function"),
            _ => None,
        }
        .map(str::to_owned)
    }

    /// A JavaScript error value.
    pub(crate) fn error() -> Self {
        Self::intern(Def::Error)
    }

    /// A shared handle to a JavaScript `Date`.
    pub(crate) fn date() -> Self {
        Self::intern(Def::Date)
    }

    /// A shared handle to a JavaScript `RegExp`.
    pub(crate) fn regexp() -> Self {
        Self::intern(Def::RegExp)
    }

    /// A weak collection or reference: `weakmap<K,V>`, `weakset<K>`, `weakref<K>`, or a
    /// `FinalizationRegistry` (`finreg<H>`). Keys and targets are symbols or objects with identity
    /// (class or record handles, or `object` for any of them in a map or set); values and held
    /// values are owned values without a borrowed view. A held value cannot be a collection;
    /// a map's value can, as a `Map`'s can (the front end proves the copies unobservable).
    fn weak(kind: &str, key: Self, value: Option<Self>) -> Option<Self> {
        let owned = |ty: Self| {
            let inner = ty.defined().unwrap_or(ty);
            !matches!(
                inner.def(),
                Def::Bytes
                    | Def::DataView
                    | Def::Void
                    | Def::Never
                    | Def::Fn(..)
                    | Def::Mut(_)
                    | Def::Resolver(_)
                    | Def::Cell(_)
            )
        };
        let plain = |ty: Self| owned(ty) && !ty.defined().unwrap_or(ty).is_collection();
        let target = matches!(
            key.def(),
            Def::Class(_) | Def::Record(_) | Def::Symbol | Def::WeakKey
        );
        let any = target || key.def() == Def::WeakObject;
        Some(Self::intern(match (kind, value) {
            ("weakmap", Some(value)) if any && owned(value) => Def::WeakMap(key, value),
            ("weakset", None) if any => Def::WeakSet(key),
            ("weakref", None) if target => Def::WeakRef(key),
            ("finreg", None) if plain(key) => Def::Registry(key),
            _ => return None,
        }))
    }

    /// A `WeakMap` or `WeakSet` key type: `object` (any object with identity) or a type.
    fn weak_key(text: &str) -> Option<Self> {
        if text == "object" {
            Some(Self::intern(Def::WeakObject))
        } else {
            Self::parse(text)
        }
    }

    /// Whether this is `object` as a weak key type: any object with identity.
    /// The constructor of a view of a typed array (not of a `DataView`).
    pub(crate) fn view_name(self) -> Option<&'static str> {
        let Def::Host(Host::View(kind)) = self.def() else {
            return None;
        };
        Some(match kind {
            Typed::U8 => "Uint8Array",
            Typed::U8Clamped => "Uint8ClampedArray",
            Typed::I8 => "Int8Array",
            Typed::U16 => "Uint16Array",
            Typed::I16 => "Int16Array",
            Typed::U32 => "Uint32Array",
            Typed::I32 => "Int32Array",
            Typed::F16 => "Float16Array",
            Typed::F32 => "Float32Array",
            Typed::F64 => "Float64Array",
            Typed::I64 => "BigInt64Array",
            Typed::U64 => "BigUint64Array",
            Typed::View => return None,
        })
    }

    pub(crate) fn is_weak_object(self) -> bool {
        self.def() == Def::WeakObject
    }

    /// The key (or target) type of a weak collection or reference, and the value type of a
    /// `WeakMap`.
    pub(crate) fn weak_parts(self) -> Option<(&'static str, Self, Option<Self>)> {
        match self.def() {
            Def::WeakMap(key, value) => Some(("weakmap", key, Some(value))),
            Def::WeakSet(key) => Some(("weakset", key, None)),
            Def::WeakRef(key) => Some(("weakref", key, None)),
            Def::Registry(held) => Some(("finreg", held, None)),
            _ => None,
        }
    }

    /// A value of the host platform layer.
    /// The kind of a host platform value type.
    pub(crate) fn host_kind(self) -> Option<Host> {
        match self.def() {
            Def::Host(kind) => Some(kind),
            _ => None,
        }
    }

    pub(crate) fn host(kind: Host) -> Self {
        Self::intern(Def::Host(kind))
    }

    /// A dynamically typed JavaScript value.
    pub(crate) fn dynamic() -> Self {
        Self::intern(Def::Dyn)
    }

    /// A handle to an object of a package kept as JavaScript.
    pub(crate) fn js_object() -> Self {
        Self::intern(Def::JsObject)
    }

    /// A function type's parameter that changes `inner` (a collection, or an optional one a
    /// closure assigns) in place.
    pub(crate) fn lent_of(inner: Self) -> Option<Self> {
        let collection = inner.is_collection() || inner.defined().is_some_and(Self::is_collection);
        (collection && inner.signature().is_none()).then(|| Self::intern(Def::Mut(inner)))
    }

    /// The collection a function type's changed parameter lends mutably.
    pub(crate) fn lent(self) -> Option<Self> {
        match self.def() {
            Def::Mut(inner) => Some(inner),
            _ => None,
        }
    }

    /// Arrays and typed arrays: values borrowed as Rust slices.
    pub(crate) fn is_sequence(self) -> bool {
        matches!(self.def(), Def::Array(_) | Def::Typed(_))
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

    fn is_map_key(self) -> bool {
        matches!(self, Self::F64 | Self::Bool | Self::Text)
            || self.is_value_key()
            || self.is_object_union_key()
            || matches!(
                self.def(),
                Def::Symbol
                    | Def::WeakKey
                    | Def::Class(_)
                    | Def::Date
                    | Def::Func(..)
                    | Def::Error
                    | Def::Dyn
            )
    }

    /// A union of numbers, strings and booleans with one object, which is compared by identity.
    fn is_object_union_key(self) -> bool {
        let Def::Union(members) = self.def() else {
            return false;
        };
        let objects: Vec<_> = members
            .iter()
            .filter(|member| !matches!(**member, Self::F64 | Self::Bool | Self::Text))
            .collect();
        matches!(objects.as_slice(), [object] if matches!(object.def(), Def::Class(_)))
    }

    /// A union of numbers, strings and booleans, or one of them or such a union that may be
    /// `undefined` or `null`: a key compared by value.
    fn is_value_key(self) -> bool {
        let primitive = |ty: Self| matches!(ty, Self::F64 | Self::Bool | Self::Text);
        match self.def() {
            Def::Union(members) => members.iter().all(|member| primitive(*member)),
            Def::Optional(inner) => {
                let inner = inner.defined().unwrap_or(inner);
                primitive(inner) || matches!(inner.def(), Def::Union(_)) && inner.is_value_key()
            }
            _ => false,
        }
    }

    /// A `Map` with keys compared using SameValueZero.
    pub(crate) fn map(key: Self, value: Self) -> Option<Self> {
        if !key.is_map_key() {
            return None;
        }
        match value.def() {
            Def::Bytes | Def::DataView | Def::Void | Def::Fn(..) => None,
            _ => Some(Self::intern(Def::Map(key, value))),
        }
    }

    /// A `Set` of numbers, strings, booleans or symbols.
    pub(crate) fn set(key: Self) -> Option<Self> {
        key.is_map_key().then(|| Self::intern(Def::Set(key)))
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
            Def::Array(_)
                | Def::Dict(_)
                | Def::Map(..)
                | Def::Set(_)
                | Def::Record(_)
                | Def::Match
                | Def::Typed(_)
        )
    }

    /// Arrays, dictionaries, maps and sets: values that locals own exclusively and may mutate.
    pub(crate) fn is_collection(self) -> bool {
        matches!(
            self.def(),
            Def::Array(_) | Def::Dict(_) | Def::Map(..) | Def::Set(_) | Def::Typed(_)
        )
    }

    /// A function type: its parameters are never themselves functions, and it returns a value
    /// (or nothing) that is not a function or a borrowed byte view.
    pub(crate) fn function(params: Vec<Self>, result: Self) -> Option<Self> {
        let plain =
            |ty: Self| ty.signature().is_none() && ty.defined().and_then(Self::signature).is_none();
        if !params
            .iter()
            .all(|param| plain(*param) && *param != Self::Void)
            || !plain(result)
            || matches!(result, Self::Bytes | Self::DataView)
        {
            return None;
        }
        Some(Self::intern(Def::Fn(params, result)))
    }

    /// The parameters and result of a function type.
    pub(crate) fn signature(self) -> Option<(Vec<Self>, Self)> {
        match self.def() {
            Def::Fn(params, result) => Some((params, result)),
            _ => None,
        }
    }

    /// An owned function value with these parameters and result. Its parameters are plain
    /// (no function types; a collection it changes is lent, `Mut`); its result is not a
    /// borrowed view.
    pub(crate) fn func(params: Vec<Self>, result: Self) -> Option<Self> {
        let plain =
            |ty: Self| ty.signature().is_none() && ty.defined().and_then(Self::signature).is_none();
        if !params
            .iter()
            .all(|param| plain(*param) && *param != Self::Void)
            || !plain(result)
            || matches!(result, Self::Bytes | Self::DataView)
        {
            return None;
        }
        Some(Self::intern(Def::Func(params, result)))
    }

    /// The parameters and result of an owned function value type.
    pub(crate) fn func_signature(self) -> Option<(Vec<Self>, Self)> {
        match self.def() {
            Def::Func(params, result) => Some((params, result)),
            _ => None,
        }
    }

    /// The Rust type an owned function value type names (its alias, `self::__TsrFnN`), as
    /// `Func<dyn Fn(A, B) -> Result<R, Error> + Send + Sync>`.
    pub(crate) fn func_definition(self) -> Option<String> {
        let (params, result) = self.func_signature()?;
        let params = params
            .iter()
            .map(|param| param.parameter())
            .collect::<Vec<_>>()
            .join(", ");
        Some(format!(
            "self::__tsr_func::Func<dyn Fn({params}) -> ::core::result::Result<{result}, self::__tsr_error::Error> + Send + Sync>"
        ))
    }

    /// The owned function value type named by the alias `__TsrFn{id}`.
    pub(crate) fn func_by_alias(id: u32) -> Option<Self> {
        let table = TABLE.lock().expect("type table");
        matches!(table.get(id as usize), Some(Def::Func(..))).then_some(Self(id))
    }

    /// A shared cell holding a local of type `value`.
    pub(crate) fn cell(value: Self) -> Option<Self> {
        match value.def() {
            Def::Bytes
            | Def::DataView
            | Def::Void
            | Def::Never
            | Def::Fn(..)
            | Def::Mut(_)
            | Def::Cell(_) => None,
            _ => Some(Self::intern(Def::Cell(value))),
        }
    }

    /// The value a shared cell holds.
    pub(crate) fn cell_value(self) -> Option<Self> {
        match self.def() {
            Def::Cell(value) => Some(value),
            _ => None,
        }
    }

    /// Whether a type contains a function type anywhere inside it.
    pub(crate) fn has_function(self) -> bool {
        match self.def() {
            Def::Fn(..) => true,
            Def::Optional(inner) | Def::Array(inner) | Def::Dict(inner) | Def::Set(inner) => {
                inner.has_function()
            }
            Def::Map(key, value) => key.has_function() || value.has_function(),
            _ => false,
        }
    }

    /// The Rust parameter list and result of a function type, as `(A, B) -> R` (no arrow for
    /// a function returning nothing), with the result wrapped in `fallible` when given.
    pub(crate) fn callable(self, fallible: Option<&str>) -> Option<String> {
        let (params, result) = self.signature()?;
        let params = params
            .iter()
            .map(|param| param.parameter())
            .collect::<Vec<_>>()
            .join(", ");
        Some(match (result, fallible) {
            (Self::Void, None) => format!("({params})"),
            (result, None) => format!("({params}) -> {result}"),
            (result, Some(error)) => {
                format!("({params}) -> ::core::result::Result<{result}, {error}>")
            }
        })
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
    /// A missing element and a stored `undefined` are both `undefined`, so an array of optional
    /// elements reads the element type itself (the emitted read flattens one `Option`).
    pub(crate) fn optional_element(self) -> Option<Self> {
        let element = self.element()?;
        if element.defined().is_some() {
            Some(element)
        } else {
            Self::optional(element)
        }
    }

    /// Whether an index read of this array flattens a stored optional (see `optional_element`).
    pub(crate) fn flattens_element(self) -> bool {
        self.element()
            .is_some_and(|element| element.defined().is_some())
    }

    /// The defined value of an optional.
    pub(crate) fn defined(self) -> Option<Self> {
        match self.def() {
            Def::Optional(value) => Some(value),
            _ => None,
        }
    }

    /// A handle to an instance of a class in the hierarchy rooted at `root`.
    pub(crate) fn class(root: &str) -> Self {
        Self::intern(Def::Class(root.to_owned()))
    }

    /// The root class of a handle type.
    pub(crate) fn class_name(self) -> Option<String> {
        match self.def() {
            Def::Class(name) => Some(name),
            _ => None,
        }
    }

    pub(crate) fn is_class(self) -> bool {
        matches!(self.def(), Def::Class(_))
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
            Def::F64
                | Def::Module
                | Def::Bool
                | Def::Bytes
                | Def::DataView
                | Def::Void
                | Def::Fn(..)
                | Def::Unit
                | Def::Symbol
                | Def::Mut(_)
                | Def::Never
        ) && self != Self::OptionalNumber
            && self.defined() != Some(Self::Bool)
            && !matches!(
                self.defined().and_then(Self::defined),
                Some(Self::F64 | Self::Bool)
            )
            && !self.defined().is_some_and(|inner| {
                [Self::symbol(), Self::unit()]
                    .into_iter()
                    .any(|ty| inner == ty || inner.defined() == Some(ty))
            })
    }

    /// How a parameter of this type is passed: arrays as slices, records by reference.
    pub(crate) fn parameter(self) -> String {
        match self.def() {
            Def::Array(element) => format!("&[{element}]"),
            Def::Typed(kind) => format!("&[{}]", kind.rust()),
            Def::Record(name) | Def::Class(name) => format!("&{name}"),
            Def::Dict(value) => format!("&self::__tsr_dict::Dict<{value}>"),
            Def::Match => "&self::__tsr_regex::Match".to_owned(),
            Def::Map(..) | Def::Set(_) => format!("&{self}"),
            Def::Fn(..) => format!(
                "&mut dyn FnMut{}",
                self.callable(None).expect("function type")
            ),
            _ => self.to_string(),
        }
    }

    pub(crate) fn parse(text: &str) -> Option<Self> {
        Some(match text {
            // A module namespace value is its module's number.
            "f64" | "module" => Self::F64,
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
            "bigint" => Self::intern(Def::BigInt),
            "typed<u8>" => Self::typed_of(Typed::U8),
            "typed<u8c>" => Self::typed_of(Typed::U8Clamped),
            "typed<i8>" => Self::typed_of(Typed::I8),
            "typed<u16>" => Self::typed_of(Typed::U16),
            "typed<i16>" => Self::typed_of(Typed::I16),
            "typed<u32>" => Self::typed_of(Typed::U32),
            "typed<i32>" => Self::typed_of(Typed::I32),
            "typed<f16>" => Self::typed_of(Typed::F16),
            "typed<f32>" => Self::typed_of(Typed::F32),
            "typed<f64>" => Self::typed_of(Typed::F64),
            "typed<view>" => Self::typed_of(Typed::View),
            "typed<i64>" => Self::typed_of(Typed::I64),
            "typed<u64>" => Self::typed_of(Typed::U64),
            "void" => Self::Void,
            "never" => Self::intern(Def::Never),
            "unit" | "nullunit" => Self::unit(),
            "symbol" => Self::symbol(),
            "weakkey" => Self::mixed_key(),
            "error" => Self::error(),
            "jsobject" => Self::js_object(),
            "dyn" => Self::dynamic(),
            "date" => Self::date(),
            "regexp" => Self::regexp(),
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
                } else if let Some(inner) = inner("weakmap<") {
                    let [key, value] = split_top_level(inner)[..] else {
                        return None;
                    };
                    Self::weak("weakmap", Self::weak_key(key)?, Some(Self::parse(value)?))?
                } else if let Some(inner) = inner("weakset<") {
                    Self::weak("weakset", Self::weak_key(inner)?, None)?
                } else if let Some(inner) = inner("weakref<") {
                    Self::weak("weakref", Self::parse(inner)?, None)?
                } else if let Some(inner) = inner("finreg<") {
                    Self::weak("finreg", Self::parse(inner)?, None)?
                } else if let Some(name) = inner("host<") {
                    Self::host(Host::named(name)?)
                } else if let Some(inner) = inner("promise<") {
                    Self::promise(Self::parse(inner)?)?
                } else if let Some(inner) = inner("gen<").or_else(|| inner("agen<")) {
                    let parts = split_top_level(inner)
                        .into_iter()
                        .map(Self::parse)
                        .collect::<Option<Vec<_>>>()?;
                    let is_async = text.starts_with("agen<");
                    match parts[..] {
                        [yields] => Self::generator_of(yields, Self::Void, Self::unit(), is_async)?,
                        [yields, returns, sent] => {
                            Self::generator_of(yields, returns, sent, is_async)?
                        }
                        _ => return None,
                    }
                } else if let Some(inner) = inner("step<") {
                    let parts = split_top_level(inner)
                        .into_iter()
                        .map(Self::parse)
                        .collect::<Option<Vec<_>>>()?;
                    let [yields, returns] = parts[..] else {
                        return None;
                    };
                    Self::step(yields, returns)?
                } else if let Some(inner) = inner("resolver<") {
                    let value = Self::promise(Self::parse(inner)?)?.promised()?;
                    Self::intern(Def::Resolver(value))
                } else if let Some(inner) = inner("mut<") {
                    Self::lent_of(Self::parse(inner)?)?
                } else if let Some(inner) = inner("optional<") {
                    Self::optional(Self::parse(inner)?)?
                } else if let Some(inner) = inner("nullish<") {
                    let inner = Self::parse(inner)?;
                    if inner.defined().is_some() {
                        return None;
                    }
                    Self::optional(Self::optional(inner)?)?
                } else if let Some(inner) = inner("union<") {
                    let members = split_top_level(inner)
                        .into_iter()
                        .map(Self::parse_member)
                        .collect::<Option<Vec<_>>>()?;
                    let union = Self::union(&members)?;
                    if union.union_members()?.len() != members.len() {
                        return None;
                    }
                    union
                } else if let Some(inner) = inner("func<") {
                    let mut parts = split_top_level(inner).into_iter();
                    let result = Self::parse(parts.next()?)?;
                    let params = parts.map(Self::parse).collect::<Option<Vec<_>>>()?;
                    Self::func(params, result)?
                } else if let Some(inner) = inner("cell<") {
                    Self::cell(Self::parse(inner)?)?
                } else if let Some(inner) = inner("fn<") {
                    let mut parts = split_top_level(inner).into_iter();
                    let result = Self::parse(parts.next()?)?;
                    let params = parts.map(Self::parse).collect::<Option<Vec<_>>>()?;
                    Self::function(params, result)?
                } else if let Some(name) = inner("class<") {
                    let mut bytes = name.bytes();
                    if !bytes.next().is_some_and(|b| b.is_ascii_uppercase())
                        || !bytes.all(|b| b.is_ascii_alphanumeric())
                    {
                        return None;
                    }
                    Self::class(name)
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
            Def::F64 | Def::Module => f.write_str("f64"),
            Def::Bool => f.write_str("bool"),
            Def::Bytes | Def::DataView => f.write_str("&[::core::primitive::u8]"),
            Def::Text => f.write_str("::std::vec::Vec<::core::primitive::u16>"),
            Def::Optional(value) => write!(f, "::core::option::Option<{value}>"),
            Def::Array(element) => write!(f, "::std::vec::Vec<{element}>"),
            Def::Record(name) | Def::Class(name) => f.write_str(&name),
            Def::Dict(value) => write!(f, "self::__tsr_dict::Dict<{value}>"),
            Def::Map(key, value) => write!(f, "self::__tsr_map::Map<{key}, {value}>"),
            Def::Set(key) => write!(f, "self::__tsr_map::Set<{key}>"),
            Def::Match => f.write_str("self::__tsr_regex::Match"),
            Def::Void | Def::Unit => f.write_str("()"),
            Def::Fn(..) => write!(f, "fn{}", self.callable(None).expect("function type")),
            Def::Typed(kind) => write!(f, "::std::vec::Vec<{}>", kind.rust()),
            Def::BigInt => f.write_str("self::__tsr_bigint::BigInt"),
            Def::Symbol => f.write_str("self::__tsr_symbol::Symbol"),
            Def::Mut(inner) => write!(f, "&mut {inner}"),
            Def::Never => f.write_str("::core::convert::Infallible"),
            Def::Promise(value) => write!(f, "self::__tsr_async::Promise<{value}>"),
            Def::Resolver(value) => write!(f, "self::__tsr_async::Resolver<{value}>"),
            Def::Error => f.write_str("self::__tsr_error::Error"),
            Def::Union(members) => {
                let names: Vec<_> = members
                    .iter()
                    .filter_map(|member| Self::variant_in(&members, *member))
                    .collect();
                write!(f, "self::__tsr_union::{}", names.join("Or"))?;
                let buffer = Self::host(Host::Buffer);
                let mut params = Vec::new();
                if let Some(promise) = members.first().filter(|member| member.promised().is_some())
                {
                    params.push(promise.to_string());
                }
                let callable = members
                    .iter()
                    .find(|member| member.func_signature().is_some());
                if callable.is_none() && members.contains(&buffer) {
                    params.push(buffer.to_string());
                }
                params.extend(
                    members
                        .iter()
                        .filter_map(|member| member.typed())
                        .map(|kind| kind.rust().to_owned()),
                );
                for extra in [Self::bigint(), Self::symbol()] {
                    if members.contains(&extra) {
                        params.push(extra.to_string());
                    }
                }
                if let Some(function) = callable {
                    params.push(function.to_string());
                }
                // The array's element, before the objects' handles (`ArrayOrObject<A, O>`).
                if let Some(element) = members.iter().find_map(|ty| ty.element()) {
                    params.push(element.to_string());
                }
                params.extend(
                    members
                        .iter()
                        .filter(|ty| {
                            if callable.is_some() {
                                ty.union_handle()
                            } else {
                                ty.is_class()
                            }
                        })
                        .map(Self::to_string),
                );
                if !params.is_empty() {
                    write!(f, "<{}>", params.join(", "))?;
                }
                Ok(())
            }
            Def::JsObject => f.write_str("self::__tsr_js::Object"),
            Def::Func(..) => write!(f, "self::__TsrFn{}", self.0),
            Def::Cell(_) if self.traced() => {
                write!(f, "self::__tsr_object::Shared<self::__TsrCell{}>", self.0)
            }
            Def::Cell(value) => write!(f, "self::__tsr_cell::Cell<{value}>"),
            Def::Date => f.write_str("self::__tsr_date::Date"),
            Def::RegExp => f.write_str("self::__tsr_regex::RegExp"),
            Def::Gen {
                yields,
                returns,
                sent,
                is_async,
            } => {
                let path = if is_async {
                    "self::__tsr_agen::AsyncGen"
                } else {
                    "self::__tsr_gen::Gen"
                };
                if returns == Self::Void && sent == Self::unit() {
                    write!(f, "{path}<{yields}>")
                } else {
                    write!(f, "{path}<{yields}, {returns}, {sent}>")
                }
            }
            Def::Step(yields, returns) => {
                write!(f, "self::__tsr_gen::Step<{yields}, {returns}>")
            }
            Def::Host(kind) => f.write_str(kind.rust()),
            Def::Dyn => f.write_str("self::__tsr_dyn::Value"),
            Def::WeakMap(key, value) => write!(f, "self::__tsr_weak::WeakMap<{key}, {value}>"),
            Def::WeakSet(key) => write!(f, "self::__tsr_weak::WeakSet<{key}>"),
            Def::WeakRef(key) => write!(f, "self::__tsr_weak::WeakRef<{key}>"),
            Def::Registry(held) => write!(f, "self::__tsr_weak::Registry<{held}>"),
            Def::WeakObject => f.write_str("self::__tsr_weak::Object"),
            Def::WeakKey => f.write_str("self::__tsr_weak::Key"),
        }
    }
}

/// `a;b<c;d>;e` split at the semicolons outside angle brackets.
fn split_top_level(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0_usize;
    let mut start = 0;
    for (index, byte) in text.bytes().enumerate() {
        match byte {
            b'<' => depth += 1,
            b'>' => depth = depth.saturating_sub(1),
            b';' if depth == 0 => {
                parts.push(&text[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}
