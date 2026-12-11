//! Optional strings compared without copying them.
//!
//! `prefix === 'xml'` on a `string | null | undefined` would clone `prefix` and build an owned
//! `Some(Some(vec![..]))` for the literal just to compare them. Both sides are read as borrowed
//! views instead (`Option<&[u16]>`, or `Option<Option<&[u16]>>` with `null`), which compare
//! exactly as the owned values do: `undefined`, `null` and the string's code units.

use super::{Emitter, Result, Scopes};
use crate::ir::{Expr, Scalar};

/// How many optional layers wrap a string type: 1 for `string | undefined`, 2 with `null`.
fn text_depth(ty: Scalar) -> Option<usize> {
    let mut depth = 0;
    let mut ty = ty;
    while let Some(inner) = ty.defined() {
        depth += 1;
        ty = inner;
    }
    (ty == Scalar::Text && depth > 0).then_some(depth)
}

/// The view of an optional string in place `place`, with `depth` optional layers.
fn nested_view(place: &str, depth: usize) -> String {
    if depth == 1 {
        format!("{place}.as_deref()")
    } else {
        format!("{place}.as_ref().map(|value| value.as_deref())")
    }
}

fn strip_groups(mut expr: &Expr) -> &Expr {
    while let Expr::Group { value } = expr {
        expr = value;
    }
    expr
}

/// Whether evaluating `expr` runs none of the program's code and takes no lock: locals,
/// literals, record fields and operators on them. Such code may run while a lock is held.
pub(super) fn inert(expr: &Expr) -> bool {
    match expr {
        Expr::Variable { .. }
        | Expr::Literal { .. }
        | Expr::NonFinite { .. }
        | Expr::TextLiteral { .. }
        | Expr::Undefined { .. } => true,
        Expr::Group { value }
        | Expr::Unary { value, .. }
        | Expr::Some { value }
        | Expr::Unwrap { value }
        | Expr::Truthy { value }
        | Expr::IsUndefined { value, .. }
        | Expr::Nullish { value, .. } => inert(value),
        Expr::TextLength { input } | Expr::Field { input, .. } => inert(input),
        Expr::Binary { left, right, .. } | Expr::ByteCompare { left, right, .. } => {
            inert(left) && inert(right)
        }
        _ => false,
    }
}

impl Emitter<'_> {
    /// `left === right` (or `!==`) of optional strings, as borrowed views; None when the
    /// operands are not optional strings of one type.
    pub(super) fn optional_text_equality(
        &self,
        left: &Expr,
        right: &Expr,
        negate: bool,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let ty = self.expression_type(left, scope)?;
        let Some(depth) = text_depth(ty) else {
            return Ok(None);
        };
        if self.expression_type(right, scope)? != ty {
            return Ok(None);
        }
        let op = if negate { "!=" } else { "==" };
        // A field of an object compared with a local or literal is compared under the lock.
        for (field, other, field_first) in [(left, right, true), (right, left, false)] {
            if let Expr::Load { target } = strip_groups(field)
                && inert(other)
            {
                let other = self.optional_text_view(other, depth, scope)?;
                if other.contains("with(") {
                    break;
                }
                let (_, rust) = self.load_view(
                    target,
                    Vec::new(),
                    |place| {
                        let view = nested_view(place, depth);
                        if field_first {
                            format!("{view} {op} {other}")
                        } else {
                            format!("{other} {op} {view}")
                        }
                    },
                    scope,
                )?;
                return Ok(Some(rust));
            }
        }
        let left = self.optional_text_view(left, depth, scope)?;
        let right = self.optional_text_view(right, depth, scope)?;
        Ok(Some(format!("{left} {op} {right}")))
    }

    /// The strict comparison of a string with an optional string (or two optional strings)
    /// as borrowed views; None when either side is not a string or optional string.
    pub(super) fn text_byte_equality(
        &self,
        left: &Expr,
        right: &Expr,
        negate: bool,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let mut views = Vec::with_capacity(2);
        for side in [left, right] {
            let ty = self.expression_type(side, scope)?;
            views.push(if ty == Scalar::Text {
                format!(
                    "::core::option::Option::Some({})",
                    self.text_view(side, scope)?
                )
            } else if text_depth(ty) == Some(1) {
                self.optional_text_view(side, 1, scope)?
            } else {
                return Ok(None);
            });
        }
        let op = if negate { "!=" } else { "==" };
        Ok(Some(format!("{} {op} {}", views[0], views[1])))
    }

    /// A view of an optional string `expr` with `depth` optional layers.
    pub(super) fn optional_text_view(
        &self,
        expr: &Expr,
        depth: usize,
        scope: &Scopes,
    ) -> Result<String> {
        match expr {
            Expr::Group { value } => self.optional_text_view(value, depth, scope),
            Expr::Undefined { .. } => Ok("::core::option::Option::None".to_owned()),
            Expr::Some { value } if depth == 1 => Ok(format!(
                "::core::option::Option::Some({})",
                self.text_view(value, scope)?
            )),
            Expr::Some { value } => Ok(format!(
                "::core::option::Option::Some({})",
                self.optional_text_view(value, depth - 1, scope)?
            )),
            _ => {
                // A local or record field is borrowed in place; any other value is a temporary
                // that lives until the comparison is done.
                let value = match self.place(expr, scope)? {
                    Some((place, _)) => place,
                    None => format!("({})", self.expression(expr, scope)?.rust),
                };
                Ok(nested_view(&value, depth))
            }
        }
    }
}
