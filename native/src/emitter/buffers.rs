//! ArrayBuffers shared by views of several kinds (native/src/host/views.rs).
//!
//! The front end decides, for the whole program and per typed array kind, whether that kind's
//! values are views over a shared buffer (see `viewKinds` in src/transpile.mjs and
//! src/buffer-views.mjs). Their operations arrive as `Expr::Host` with an operation named
//! `views.<op>` or `views.<op>:<detail>`, rendered here as calls of the runtime. A detail is a
//! kind (`f32`), a kind and the operation a check names (`f32|%TypedArray%.prototype.join`),
//! or a method (`getFloat32`, `add`).

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::Expr;
use crate::types::{Host, Scalar, Typed};

pub(super) const VIEWS: &str = "__tsr_host_views";
const BIGINT: &str = "self::__tsr_bigint";

fn kind_of(name: &str) -> Option<Typed> {
    Some(match name {
        "u8" => Typed::U8,
        "u8c" => Typed::U8Clamped,
        "i8" => Typed::I8,
        "u16" => Typed::U16,
        "i16" => Typed::I16,
        "u32" => Typed::U32,
        "i32" => Typed::I32,
        "f16" => Typed::F16,
        "f32" => Typed::F32,
        "f64" => Typed::F64,
        "i64" => Typed::I64,
        "u64" => Typed::U64,
        "data" | "view" => Typed::View,
        _ => return None,
    })
}

fn kind_path(kind: Typed) -> String {
    let variant = match kind {
        Typed::U8 => "U8",
        Typed::U8Clamped => "U8Clamped",
        Typed::I8 => "I8",
        Typed::U16 => "U16",
        Typed::I16 => "I16",
        Typed::U32 => "U32",
        Typed::I32 => "I32",
        Typed::F16 => "F16",
        Typed::F32 => "F32",
        Typed::F64 => "F64",
        Typed::I64 => "I64",
        Typed::U64 => "U64",
        Typed::View => "Data",
    };
    format!("self::{VIEWS}::Kind::{variant}")
}

fn buffer() -> Scalar {
    Scalar::host(Host::ArrayBuffer)
}

/// A Rust string literal.
fn quoted(text: &str) -> String {
    format!("{text:?}")
}

/// A bigint of a 64-bit element's bits, read as the kind reads them.
fn bigint_of(kind: Typed, bits: &str) -> String {
    if kind == Typed::I64 {
        format!("{BIGINT}::BigInt::from_i64(({bits}) as i64)")
    } else {
        format!("{BIGINT}::BigInt::from_u64({bits})")
    }
}

/// The function `bigint_of` applies, for `.map(...)`.
fn bigint_map(kind: Typed) -> String {
    if kind == Typed::I64 {
        format!("|bits| {BIGINT}::BigInt::from_i64(bits as i64)")
    } else {
        format!("{BIGINT}::BigInt::from_u64")
    }
}

/// Whether a `views.` operation can throw.
pub(crate) fn throws(op: &str) -> bool {
    let (name, detail) = op.split_once(':').unwrap_or((op, ""));
    match name {
        "views.buffer_new"
        | "views.shared_new"
        | "views.buffer_slice"
        | "views.transfer"
        | "views.transfer_fixed"
        | "views.resize"
        | "views.alloc"
        | "views.over"
        | "views.byte_length"
        | "views.byte_offset"
        | "views.fill"
        | "views.subarray"
        | "views.slice"
        | "views.set_numbers"
        | "views.set_bigints"
        | "views.set_view"
        | "views.copy_within"
        | "views.reverse"
        | "views.sort"
        | "views.iterate"
        | "views.iter_length"
        | "views.live"
        | "views.data_get"
        | "views.data_set"
        | "views.atomic"
        | "views.notify"
        | "views.wait" => true,
        // A copy for an operation that checks its view first.
        "views.numbers" | "views.bigints" => !detail.is_empty(),
        "views.copy" => detail.contains('|'),
        _ => false,
    }
}

/// The view a live callback reads (`views.live:<kind>|<method>`): its kind, its method and the
/// handle expression.
pub(super) fn live_source(expr: &Expr) -> Option<(Typed, &str, &Expr)> {
    let Expr::Host { op: name, args } = expr else {
        return None;
    };
    let detail = name.strip_prefix("views.live:")?;
    let (kind, method) = detail.split_once('|')?;
    Some((kind_of(kind)?, method, args.first()?))
}

impl Emitter<'_> {
    /// A handle argument, borrowed: a place in place, else a reference to the value.
    fn view_handle(
        &self,
        arg: &Expr,
        scope: &Scopes,
        expected: Option<Scalar>,
    ) -> Result<(String, Scalar)> {
        // A borrowed local (a `for...of` element) or a narrowed optional place
        // (`x.as_ref().expect(..)`) is already a reference.
        let reference = match arg {
            Expr::Variable { name } => scope.get(name).is_some_and(|local| local.borrowed),
            Expr::Unwrap { .. } => self.place(arg, scope)?.is_some(),
            _ => false,
        };
        let (rust, ty) = self.receiver(arg, scope)?;
        if let Some(expected) = expected
            && ty != expected
        {
            return invalid(format!("views argument requires {expected}, got {ty}"));
        }
        if !matches!(ty.host_kind(), Some(Host::ArrayBuffer | Host::View(_))) {
            return invalid(format!(
                "views argument requires a buffer or view, got {ty}"
            ));
        }
        Ok((if reference { rust } else { format!("&{rust}") }, ty))
    }

    /// A view handle argument and its element kind.
    fn view_kind(&self, arg: &Expr, scope: &Scopes) -> Result<(String, Typed)> {
        let (handle, ty) = self.view_handle(arg, scope, None)?;
        let Some(Host::View(kind)) = ty.host_kind() else {
            return invalid(format!("views argument requires a view, got {ty}"));
        };
        Ok((handle, kind))
    }

    fn view_number(&self, arg: &Expr, scope: &Scopes) -> Result<String> {
        self.expression(arg, scope)?
            .expect(Scalar::F64, "views number")
    }

    /// A bigint argument as the 64 bits an element of a 64-bit kind keeps.
    fn view_bits(&self, arg: &Expr, scope: &Scopes) -> Result<String> {
        let value = self
            .expression(arg, scope)?
            .expect(Scalar::bigint(), "views bigint")?;
        Ok(format!("{BIGINT}::to_u64(&{value})"))
    }

    /// An element value: a number, or the bits of a bigint for a 64-bit kind.
    fn view_element(&self, kind: Typed, arg: &Expr, scope: &Scopes) -> Result<String> {
        if kind.is_bigint() {
            self.view_bits(arg, scope)
        } else {
            self.view_number(arg, scope)
        }
    }

    fn view_optional(&self, arg: &Expr, scope: &Scopes) -> Result<String> {
        self.expression(arg, scope)?
            .expect(Scalar::OptionalNumber, "views optional number")
    }

    fn view_bool(&self, arg: &Expr, scope: &Scopes) -> Result<String> {
        self.expression(arg, scope)?
            .expect(Scalar::Bool, "views boolean")
    }

    /// `Expr::Host` of a `views.` operation.
    pub(super) fn views_expression(
        &self,
        name: &str,
        args: &[Expr],
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        let op = name.trim_start_matches("views.");
        let (op, detail) = match op.split_once(':') {
            Some((op, detail)) => (op, Some(detail)),
            None => (op, None),
        };
        // `f32|%TypedArray%.prototype.join`: a kind and the operation a check names.
        let (kind_text, operation) = match detail.and_then(|detail| detail.split_once('|')) {
            Some((kind, operation)) => (Some(kind), Some(operation)),
            None => (detail, None),
        };
        let typed = || {
            kind_text
                .and_then(kind_of)
                .ok_or_else(|| super::CompileError::InvalidIr(format!("views.{op} needs a kind")))
        };
        let view = |kind: Typed| Scalar::host(Host::View(kind));
        let arity = |count: usize| -> Result<()> {
            if args.len() == count {
                Ok(())
            } else {
                invalid(format!("views.{op} takes {count} arguments"))
            }
        };
        self.views_guard()?;
        let module = format!("self::{VIEWS}");
        let bigint = Scalar::bigint();
        let (ty, call) = match op {
            "buffer_new" | "shared_new" => {
                arity(2)?;
                let length = self.view_number(&args[0], scope)?;
                let max = self.view_optional(&args[1], scope)?;
                let shared = op == "shared_new";
                (
                    buffer(),
                    format!("{module}::buffer_new({length}, {max}, {shared})"),
                )
            }
            "buffer_from" => {
                arity(1)?;
                let bytes = self
                    .owned_value(&args[0], scope)?
                    .expect(Scalar::typed_of(Typed::U8), "views bytes")?;
                (buffer(), format!("{module}::buffer_from({bytes})"))
            }
            "buffer_length" | "max_byte_length" | "resizable" | "is_shared" | "detached"
            | "buffer_bytes" | "take" => {
                arity(1)?;
                let (handle, _) = self.view_handle(&args[0], scope, Some(buffer()))?;
                let ty = match op {
                    "buffer_length" | "max_byte_length" => Scalar::F64,
                    "detached" | "resizable" | "is_shared" => Scalar::Bool,
                    _ => Scalar::typed_of(Typed::U8),
                };
                (ty, format!("{module}::{op}({handle})"))
            }
            "resize" => {
                arity(2)?;
                let (handle, _) = self.view_handle(&args[0], scope, Some(buffer()))?;
                let length = self.view_number(&args[1], scope)?;
                (
                    Scalar::Void,
                    format!("{module}::resize({handle}, {length})"),
                )
            }
            "buffer_slice" => {
                arity(3)?;
                let (handle, _) = self.view_handle(&args[0], scope, Some(buffer()))?;
                let start = self.view_optional(&args[1], scope)?;
                let end = self.view_optional(&args[2], scope)?;
                (
                    buffer(),
                    format!("{module}::buffer_slice({handle}, {start}, {end})"),
                )
            }
            "transfer" | "transfer_fixed" => {
                arity(2)?;
                let (handle, _) = self.view_handle(&args[0], scope, Some(buffer()))?;
                let length = self.view_optional(&args[1], scope)?;
                let fixed = op == "transfer_fixed";
                (
                    buffer(),
                    format!("{module}::transfer({handle}, {length}, {fixed})"),
                )
            }
            "alloc" => {
                arity(1)?;
                let kind = typed()?;
                let length = self.view_number(&args[0], scope)?;
                (
                    view(kind),
                    format!("{module}::alloc({}, {length})", kind_path(kind)),
                )
            }
            "over" => {
                arity(3)?;
                let kind = typed()?;
                let (handle, _) = self.view_handle(&args[0], scope, Some(buffer()))?;
                let offset = self.view_optional(&args[1], scope)?;
                let length = self.view_optional(&args[2], scope)?;
                (
                    view(kind),
                    format!(
                        "{module}::over({}, {handle}, {offset}, {length})",
                        kind_path(kind)
                    ),
                )
            }
            "from" => {
                arity(1)?;
                let kind = typed()?;
                let source = self.owned_value(&args[0], scope)?;
                let call = if kind.is_bigint() {
                    let bits = if source.ty == Scalar::array(bigint).expect("bigint arrays") {
                        format!(
                            "&({}).iter().map({BIGINT}::to_u64).collect::<::std::vec::Vec<u64>>()",
                            source.rust
                        )
                    } else if matches!(source.ty.typed(), Some(Typed::I64 | Typed::U64)) {
                        format!(
                            "&({}).iter().map(|value| *value as u64).collect::<::std::vec::Vec<u64>>()",
                            source.rust
                        )
                    } else {
                        return invalid(format!("views.from of {}", source.ty));
                    };
                    format!("{module}::from_bits({}, {bits})", kind_path(kind))
                } else {
                    let numbers = if source.ty == Scalar::NumberArray {
                        format!("&({})", source.rust)
                    } else if source
                        .ty
                        .typed()
                        .is_some_and(|typed| !typed.is_bigint() && typed != Typed::View)
                    {
                        if source.ty.typed() == Some(Typed::F64) {
                            format!("&({}).to_vec()", source.rust)
                        } else {
                            format!(
                                "&({}).iter().map(|value| f64::from(*value)).collect::<::std::vec::Vec<f64>>()",
                                source.rust
                            )
                        }
                    } else {
                        return invalid(format!("views.from of {}", source.ty));
                    };
                    format!("{module}::from_numbers({}, {numbers})", kind_path(kind))
                };
                (view(kind), call)
            }
            "numbers" | "bigints" => {
                arity(1)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                if kind.is_bigint() != (op == "bigints") {
                    return invalid(format!("views.{op} of a {kind:?} view"));
                }
                let (checked, plain) = if op == "numbers" {
                    ("values", "numbers")
                } else {
                    ("bit_values", "bits")
                };
                let element = bigint_map(kind);
                let then = |read: &str| {
                    if op == "numbers" {
                        read.to_owned()
                    } else {
                        format!("{read}.into_iter().map({element}).collect::<::std::vec::Vec<_>>()")
                    }
                };
                let rust = match detail {
                    None => then(&format!("{module}::{plain}({handle})")),
                    Some(operation) => self.views_map(
                        propagate,
                        &format!("{module}::{checked}({handle}, {})", quoted(operation)),
                        then,
                    )?,
                };
                let ty = if op == "numbers" {
                    Scalar::NumberArray
                } else {
                    Scalar::array(bigint).expect("bigint arrays")
                };
                return Ok((ty, rust));
            }
            "copy" => {
                arity(1)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                if kind == Typed::View {
                    return invalid("views.copy of a DataView");
                }
                let (checked, plain) = if kind.is_bigint() {
                    ("bit_values", "bits")
                } else {
                    ("values", "numbers")
                };
                let element = kind.rust();
                let then = |read: &str| {
                    if matches!(kind, Typed::F64 | Typed::U64) {
                        read.to_owned()
                    } else {
                        format!(
                            "{read}.into_iter().map(|value| value as {element}).collect::<::std::vec::Vec<{element}>>()"
                        )
                    }
                };
                let rust = match operation {
                    None => then(&format!("{module}::{plain}({handle})")),
                    Some(operation) => self.views_map(
                        propagate,
                        &format!("{module}::{checked}({handle}, {})", quoted(operation)),
                        then,
                    )?,
                };
                return Ok((Scalar::typed_of(kind), rust));
            }
            "bytes" | "length" | "byte_length" | "byte_offset" | "buffer" => {
                arity(1)?;
                let (handle, _) = self.view_kind(&args[0], scope)?;
                match op {
                    "bytes" => (
                        Scalar::typed_of(Typed::U8),
                        format!("{module}::bytes({handle})"),
                    ),
                    "length" => (Scalar::F64, format!("{module}::length({handle})")),
                    "buffer" => (buffer(), format!("{module}::buffer({handle})")),
                    _ => (Scalar::F64, format!("{module}::{op}({handle})")),
                }
            }
            "get" => {
                arity(2)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let index = self.view_number(&args[1], scope)?;
                if kind.is_bigint() {
                    let element = bigint_map(kind);
                    (
                        Scalar::optional(bigint).expect("optional bigints"),
                        format!("{module}::get_bits({handle}, {index}).map({element})"),
                    )
                } else {
                    (
                        Scalar::OptionalNumber,
                        format!("{module}::get({handle}, {index})"),
                    )
                }
            }
            "iter_at" => {
                // The element a `for...of` step reads: its index is below the length just read.
                arity(2)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let index = self.view_number(&args[1], scope)?;
                if kind.is_bigint() {
                    let element = bigint_of(
                        kind,
                        &format!("{module}::at_bits({handle}, ({index}) as usize)"),
                    );
                    (bigint, element)
                } else {
                    (
                        Scalar::F64,
                        format!("{module}::at({handle}, ({index}) as usize)"),
                    )
                }
            }
            "set" => {
                arity(3)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let index = self.view_number(&args[1], scope)?;
                let value = self.view_element(kind, &args[2], scope)?;
                let function = if kind.is_bigint() { "set_bits" } else { "set" };
                (
                    Scalar::Void,
                    format!("{module}::{function}({handle}, {index}, {value})"),
                )
            }
            "fill" => {
                arity(4)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let value = self.view_element(kind, &args[1], scope)?;
                let start = self.view_optional(&args[2], scope)?;
                let end = self.view_optional(&args[3], scope)?;
                let function = if kind.is_bigint() {
                    "fill_bits"
                } else {
                    "fill"
                };
                (
                    view(kind),
                    format!("{module}::{function}({handle}, {value}, {start}, {end})"),
                )
            }
            "subarray" | "slice" => {
                arity(3)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let start = self.view_optional(&args[1], scope)?;
                let end = self.view_optional(&args[2], scope)?;
                (
                    view(kind),
                    format!("{module}::{op}({handle}, {start}, {end})"),
                )
            }
            "set_numbers" | "set_bigints" => {
                arity(3)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                if kind.is_bigint() != (op == "set_bigints") {
                    return invalid(format!("views.{op} of a {kind:?} view"));
                }
                let offset = self.view_optional(&args[2], scope)?;
                let call = if op == "set_numbers" {
                    let values = self
                        .expression(&args[1], scope)?
                        .expect(Scalar::NumberArray, "views source")?;
                    format!("{module}::set_numbers({handle}, &({values}), {offset})")
                } else {
                    let values = self.expression(&args[1], scope)?.expect(
                        Scalar::array(bigint).expect("bigint arrays"),
                        "views source",
                    )?;
                    format!(
                        "{module}::set_bit_values({handle}, &({values}).iter().map({BIGINT}::to_u64).collect::<::std::vec::Vec<u64>>(), {offset})"
                    )
                };
                (Scalar::Void, call)
            }
            "write_bytes" => {
                arity(2)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let bytes = self
                    .owned_value(&args[1], scope)?
                    .expect(Scalar::typed_of(crate::types::Typed::U8), "random bytes")?;
                (
                    view(kind),
                    format!("{module}::write_bytes({handle}, &({bytes}))"),
                )
            }
            "write_back" => {
                arity(2)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let call = if kind.is_bigint() {
                    let values = self.owned_value(&args[1], scope)?.expect(
                        Scalar::array(bigint).expect("bigint arrays"),
                        "sorted elements",
                    )?;
                    format!(
                        "{module}::write_back_bits({handle}, &({values}).iter().map({BIGINT}::to_u64).collect::<::std::vec::Vec<u64>>())"
                    )
                } else {
                    let values = self
                        .owned_value(&args[1], scope)?
                        .expect(Scalar::NumberArray, "sorted elements")?;
                    format!("{module}::write_back({handle}, &({values}))")
                };
                (view(kind), call)
            }
            "set_view" => {
                arity(3)?;
                let (handle, _) = self.view_kind(&args[0], scope)?;
                let (source, _) = self.view_kind(&args[1], scope)?;
                let offset = self.view_optional(&args[2], scope)?;
                (
                    Scalar::Void,
                    format!("{module}::set_view({handle}, {source}, {offset})"),
                )
            }
            "copy_within" => {
                arity(4)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let target = self.view_number(&args[1], scope)?;
                let start = self.view_number(&args[2], scope)?;
                let end = self.view_optional(&args[3], scope)?;
                (
                    view(kind),
                    format!("{module}::copy_within({handle}, {target}, {start}, {end})"),
                )
            }
            "reverse" | "sort" | "iterate" => {
                arity(1)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                (view(kind), format!("{module}::{op}({handle})"))
            }
            "iter_length" => {
                arity(1)?;
                let (handle, _) = self.view_kind(&args[0], scope)?;
                (Scalar::F64, format!("{module}::iter_length({handle})"))
            }
            "data_get" | "data_set" => {
                // `data_get:getFloat32`: the method names the width and the format.
                let Some(method) = detail else {
                    return invalid("views.data_get needs a method");
                };
                let format = method.trim_start_matches("get").trim_start_matches("set");
                let (handle, _) = self.view_handle(&args[0], scope, Some(view(Typed::View)))?;
                let offset = self.view_number(&args[1], scope)?;
                if let Some(signed) = match format {
                    "BigInt64" => Some(true),
                    "BigUint64" => Some(false),
                    _ => None,
                } {
                    let kind = if signed { Typed::I64 } else { Typed::U64 };
                    if op == "data_get" {
                        arity(3)?;
                        let little = self.view_bool(&args[2], scope)?;
                        let read = self.views_map(
                            propagate,
                            &format!(
                                "{module}::data_get_bits({handle}, {offset}, {little}, \"{method}\")"
                            ),
                            |bits| bigint_of(kind, bits),
                        )?;
                        return Ok((bigint, read));
                    }
                    arity(4)?;
                    let bits = self.view_bits(&args[2], scope)?;
                    let little = self.view_bool(&args[3], scope)?;
                    (
                        Scalar::Void,
                        format!(
                            "{module}::data_set_bits({handle}, {offset}, {bits}, {little}, \"{method}\")"
                        ),
                    )
                } else {
                    let (width, signed, float) = match format {
                        "Int8" => (1, true, false),
                        "Uint8" => (1, false, false),
                        "Int16" => (2, true, false),
                        "Uint16" => (2, false, false),
                        "Float16" => (2, true, true),
                        "Int32" => (4, true, false),
                        "Uint32" => (4, false, false),
                        "Float32" => (4, true, true),
                        "Float64" => (8, true, true),
                        _ => return invalid(format!("unknown DataView method {method}")),
                    };
                    if op == "data_get" {
                        arity(3)?;
                        let little = self.view_bool(&args[2], scope)?;
                        (
                            Scalar::F64,
                            format!(
                                "{module}::data_get({handle}, {offset}, {little}, {width}, {signed}, {float}, \"{method}\")"
                            ),
                        )
                    } else {
                        arity(4)?;
                        let value = self.view_number(&args[2], scope)?;
                        let little = self.view_bool(&args[3], scope)?;
                        (
                            Scalar::Void,
                            format!(
                                "{module}::data_set({handle}, {offset}, {value}, {little}, {width}, {float}, \"{method}\")"
                            ),
                        )
                    }
                }
            }
            "atomic" => {
                // `atomic:add`: `Atomics.add(view, index, value)`; compareExchange also takes
                // the replacement.
                let Some(operation) = detail else {
                    return invalid("views.atomic needs an operation");
                };
                arity(4)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let index = self.view_number(&args[1], scope)?;
                if kind.is_bigint() {
                    // `store` returns the bigint it was given, before it is cut to 64 bits.
                    let value = self
                        .expression(&args[2], scope)?
                        .expect(bigint, "views bigint")?;
                    let replacement = self.view_bits(&args[3], scope)?;
                    let result = self.views_map(
                        propagate,
                        &format!(
                            "{module}::atomic_bits(\"{operation}\", {handle}, __tsr_index, {BIGINT}::to_u64(&__tsr_atomic), {replacement})"
                        ),
                        |bits| {
                            if operation == "store" {
                                format!("{{ let _ = {bits}; __tsr_atomic }}")
                            } else {
                                bigint_of(kind, bits)
                            }
                        },
                    )?;
                    return Ok((
                        bigint,
                        format!(
                            "{{ let __tsr_index = {index}; let __tsr_atomic = {value}; {result} }}"
                        ),
                    ));
                }
                let value = self.view_number(&args[2], scope)?;
                let replacement = self.view_number(&args[3], scope)?;
                (
                    Scalar::F64,
                    format!(
                        "{module}::atomic(\"{operation}\", {handle}, {index}, {value}, {replacement})"
                    ),
                )
            }
            "wait" => {
                arity(4)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                let index = self.view_number(&args[1], scope)?;
                let value = self.view_element(kind, &args[2], scope)?;
                let timeout = self.view_number(&args[3], scope)?;
                let function = if kind.is_bigint() {
                    "wait_bits"
                } else {
                    "wait"
                };
                (
                    Scalar::Text,
                    format!("{module}::{function}({handle}, {index}, {value}, {timeout})"),
                )
            }
            "notify" => {
                arity(3)?;
                let (handle, _) = self.view_kind(&args[0], scope)?;
                let index = self.view_number(&args[1], scope)?;
                let count = self.view_number(&args[2], scope)?;
                (
                    Scalar::F64,
                    format!("{module}::notify({handle}, {index}, {count})"),
                )
            }
            "operand" => {
                // A bigint element read as an operator's operand: `undefined` (past the end)
                // is the TypeError V8 reports.
                arity(1)?;
                let old = self.expression(&args[0], scope)?.expect(
                    Scalar::optional(bigint).expect("optional bigints"),
                    "views element",
                )?;
                (
                    bigint,
                    format!("({old}).unwrap_or_else({BIGINT}::mixed_operand)"),
                )
            }
            "lock_free" => {
                arity(1)?;
                let size = self.view_number(&args[0], scope)?;
                (Scalar::Bool, format!("{module}::is_lock_free({size})"))
            }
            "live" => {
                // Read by a callback method (see `live_view`), which reads each element when
                // its turn comes; its type is the array of the elements.
                arity(1)?;
                let (handle, kind) = self.view_kind(&args[0], scope)?;
                if kind.is_bigint() {
                    let element = bigint_map(kind);
                    (
                        Scalar::array(bigint).expect("bigint arrays"),
                        format!(
                            "{module}::bits({handle}).into_iter().map({element}).collect::<::std::vec::Vec<_>>()"
                        ),
                    )
                } else {
                    (Scalar::NumberArray, format!("{module}::numbers({handle})"))
                }
            }
            _ => return invalid(format!("unknown views operation {op}")),
        };
        self.views_result(name, ty, call, propagate)
    }

    /// A call that can throw, then `then` of its value: propagated when the caller
    /// propagates, else mapped over the `Result`.
    fn views_map(
        &self,
        propagate: bool,
        call: &str,
        then: impl Fn(&str) -> String,
    ) -> Result<String> {
        if propagate {
            Ok(then(&self.must_propagate(call)?))
        } else {
            Ok(format!("{call}.map(|__tsr_value| {})", then("__tsr_value")))
        }
    }

    fn views_guard(&self) -> Result<()> {
        if self.uses_global_name(VIEWS) {
            return invalid(format!(
                "module binding conflicts with the host runtime {VIEWS}"
            ));
        }
        Ok(())
    }

    fn views_result(
        &self,
        name: &str,
        ty: Scalar,
        call: String,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        Ok((
            ty,
            if throws(name) && propagate {
                self.must_propagate(&call)?
            } else {
                call
            },
        ))
    }

    /// The statements that start a callback method over a view read live
    /// (`views.live:<kind>|<method>`): the handle, bound once, and the length the method reads
    /// before its first call, after checking the view is in bounds. Returns them, and the
    /// iterator of the elements, each read when its turn comes.
    pub(super) fn live_view(
        &self,
        input: &Expr,
        scope: &Scopes,
        label: usize,
    ) -> Result<Option<(String, String)>> {
        let Some((kind, method, handle)) = live_source(input) else {
            return Ok(None);
        };
        let module = format!("self::{VIEWS}");
        let (handle, _) = self.view_kind(handle, scope)?;
        let live = format!("__tsr_live_{label}");
        let length = self.must_propagate(&format!(
            "{module}::callback_length(&{live}, {})",
            quoted(method)
        ))?;
        self.views_guard()?;
        let receiver = format!(
            "let {live} = ::core::clone::Clone::clone({handle}); let __tsr_length_{label} = {length};"
        );
        let element = if kind.is_bigint() {
            bigint_of(kind, &format!("{module}::at_bits(&{live}, __tsr_at)"))
        } else {
            format!("{module}::at(&{live}, __tsr_at)")
        };
        Ok(Some((
            receiver,
            format!("(0..__tsr_length_{label}).map(|__tsr_at| {element})"),
        )))
    }
}
