//! ArrayBuffers shared by views of several kinds (native/src/host/views.rs).
//!
//! The front end decides, for the whole program and per typed array kind, whether that kind's
//! values are views over a shared buffer (see `viewKinds` in src/transpile.mjs and
//! src/buffer-views.mjs). Their operations arrive as `Expr::Host` with an operation named
//! `views.<op>` or `views.<op>:<kind>`, rendered here as calls of the runtime.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::Expr;
use crate::types::{Host, Scalar, Typed};

pub(super) const VIEWS: &str = "__tsr_host_views";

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
        "data" => Typed::View,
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

/// Whether a `views.` operation can throw.
pub(crate) fn throws(op: &str) -> bool {
    let name = op.split_once(':').map_or(op, |(name, _)| name);
    matches!(
        name,
        "views.buffer_new"
            | "views.buffer_slice"
            | "views.transfer"
            | "views.transfer_fixed"
            | "views.alloc"
            | "views.over"
            | "views.byte_length"
            | "views.byte_offset"
            | "views.set_numbers"
            | "views.data_get"
            | "views.data_set"
    )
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

    fn view_number(&self, arg: &Expr, scope: &Scopes) -> Result<String> {
        self.expression(arg, scope)?
            .expect(Scalar::F64, "views number")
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
        let (op, kind) = match op.split_once(':') {
            Some((op, kind)) => (op, Some(kind)),
            None => (op, None),
        };
        let typed = || {
            kind.and_then(kind_of)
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
        let module = format!("self::{VIEWS}");
        let (ty, call) = match op {
            "buffer_new" => {
                arity(1)?;
                (
                    buffer(),
                    format!(
                        "{module}::buffer_new({})",
                        self.view_number(&args[0], scope)?
                    ),
                )
            }
            "buffer_from" => {
                arity(1)?;
                let bytes = self
                    .owned_value(&args[0], scope)?
                    .expect(Scalar::typed_of(Typed::U8), "views bytes")?;
                (buffer(), format!("{module}::buffer_from({bytes})"))
            }
            "buffer_length" | "detached" | "buffer_bytes" | "take" => {
                arity(1)?;
                let (handle, _) = self.view_handle(&args[0], scope, Some(buffer()))?;
                let ty = match op {
                    "buffer_length" => Scalar::F64,
                    "detached" => Scalar::Bool,
                    _ => Scalar::typed_of(Typed::U8),
                };
                (ty, format!("{module}::{op}({handle})"))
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
                let numbers = if source.ty == Scalar::NumberArray {
                    format!("&({})", source.rust)
                } else if matches!(
                    source.ty.typed(),
                    Some(
                        Typed::U8
                            | Typed::U8Clamped
                            | Typed::I8
                            | Typed::U16
                            | Typed::I16
                            | Typed::U32
                            | Typed::I32
                            | Typed::F16
                            | Typed::F32
                            | Typed::F64
                    )
                ) {
                    format!(
                        "&({}).iter().map(|value| f64::from(*value)).collect::<::std::vec::Vec<f64>>()",
                        source.rust
                    )
                } else {
                    return invalid(format!("views.from of {}", source.ty));
                };
                (
                    view(kind),
                    format!("{module}::from_numbers({}, {numbers})", kind_path(kind)),
                )
            }
            "numbers" | "bytes" | "copy" | "length" | "byte_length" | "byte_offset" | "buffer" => {
                arity(1)?;
                let (handle, ty) = self.view_handle(&args[0], scope, None)?;
                let Some(Host::View(kind)) = ty.host_kind() else {
                    return invalid(format!("views.{op} of {ty}"));
                };
                match op {
                    "numbers" => (Scalar::NumberArray, format!("{module}::numbers({handle})")),
                    "bytes" => (
                        Scalar::typed_of(Typed::U8),
                        format!("{module}::bytes({handle})"),
                    ),
                    "copy" => {
                        if kind == Typed::View || kind.is_bigint() {
                            return invalid("views.copy of a DataView or bigint view");
                        }
                        if kind == Typed::F64 {
                            return self.views_result(
                                name,
                                Scalar::typed_of(kind),
                                format!("{module}::numbers({handle})"),
                                propagate,
                            );
                        }
                        (
                            Scalar::typed_of(kind),
                            format!(
                                "{module}::numbers({handle}).into_iter().map(|value| value as {}).collect::<::std::vec::Vec<{}>>()",
                                kind.rust(),
                                kind.rust()
                            ),
                        )
                    }
                    "length" => (Scalar::F64, format!("{module}::length({handle})")),
                    "buffer" => (buffer(), format!("{module}::buffer({handle})")),
                    _ => (Scalar::F64, format!("{module}::{op}({handle})")),
                }
            }
            "get" => {
                arity(2)?;
                let (handle, _) = self.view_handle(&args[0], scope, None)?;
                let index = self.view_number(&args[1], scope)?;
                (
                    Scalar::OptionalNumber,
                    format!("{module}::get({handle}, {index})"),
                )
            }
            "set" => {
                arity(3)?;
                let (handle, _) = self.view_handle(&args[0], scope, None)?;
                let index = self.view_number(&args[1], scope)?;
                let value = self.view_number(&args[2], scope)?;
                (
                    Scalar::Void,
                    format!("{module}::set({handle}, {index}, {value})"),
                )
            }
            "fill" => {
                arity(4)?;
                let (handle, ty) = self.view_handle(&args[0], scope, None)?;
                let value = self.view_number(&args[1], scope)?;
                let start = self.view_optional(&args[2], scope)?;
                let end = self.view_optional(&args[3], scope)?;
                (
                    ty,
                    format!("{module}::fill({handle}, {value}, {start}, {end})"),
                )
            }
            "subarray" | "slice" => {
                arity(3)?;
                let (handle, ty) = self.view_handle(&args[0], scope, None)?;
                let start = self.view_optional(&args[1], scope)?;
                let end = self.view_optional(&args[2], scope)?;
                (ty, format!("{module}::{op}({handle}, {start}, {end})"))
            }
            "set_numbers" => {
                arity(3)?;
                let (handle, _) = self.view_handle(&args[0], scope, None)?;
                let values = self
                    .expression(&args[1], scope)?
                    .expect(Scalar::NumberArray, "views source")?;
                let offset = self.view_optional(&args[2], scope)?;
                (
                    Scalar::Void,
                    format!("{module}::set_numbers({handle}, &({values}), {offset})"),
                )
            }
            "data_get" | "data_set" => {
                // `data_get:getFloat32`: the method names the width and the format.
                let Some(method) = kind else {
                    return invalid("views.data_get needs a method");
                };
                let format = method.trim_start_matches("get").trim_start_matches("set");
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
                let (handle, _) = self.view_handle(&args[0], scope, Some(view(Typed::View)))?;
                let offset = self.view_number(&args[1], scope)?;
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
            _ => return invalid(format!("unknown views operation {op}")),
        };
        self.views_result(name, ty, call, propagate)
    }

    fn views_result(
        &self,
        name: &str,
        ty: Scalar,
        call: String,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        if self.uses_global_name(VIEWS) {
            return invalid(format!(
                "module binding conflicts with the host runtime {VIEWS}"
            ));
        }
        Ok((
            ty,
            if throws(name) && propagate {
                self.must_propagate(&call)?
            } else {
                call
            },
        ))
    }
}
