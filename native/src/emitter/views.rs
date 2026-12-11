//! Optional strings compared without copying them.
//!
//! `prefix === 'xml'` on a `string | null | undefined` would clone `prefix` and build an owned
//! `Some(Some(vec![..]))` for the literal just to compare them. Both sides are read as borrowed
//! views instead (`Option<&[u16]>`, or `Option<Option<&[u16]>>` with `null`), which compare
//! exactly as the owned values do: `undefined`, `null` and the string's code units.

use super::{Emitter, Result, Scopes};
use crate::ir::{Expr, Scalar, Target};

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

/// The one object field read (`Load`) in `exprs`, when everything else in them is inert and
/// the object is a local: the expressions can then run under that object's lock, reading the
/// field in place. None when there is no such read, or more than one.
fn single_load<'e>(emitter: &Emitter<'_>, exprs: &[&'e Expr]) -> Option<&'e Expr> {
    fn walk<'e>(emitter: &Emitter<'_>, expr: &'e Expr, found: &mut Option<&'e Expr>) -> bool {
        match expr {
            // A field of an array element bound in place is read under the array's lock.
            Expr::Field { input, .. } if emitter.alias_of(input).is_some() => {
                if found.is_some() {
                    return false;
                }
                *found = Some(expr);
                true
            }
            Expr::Load {
                target: Target::Field { object, .. },
            } => {
                if found.is_some() || !inert(object) {
                    return false;
                }
                *found = Some(expr);
                true
            }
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
            | Expr::Nullish { value, .. } => walk(emitter, value, found),
            Expr::TextLength { input } | Expr::Field { input, .. } => walk(emitter, input, found),
            Expr::Binary { left, right, .. } | Expr::ByteCompare { left, right, .. } => {
                walk(emitter, left, found) && walk(emitter, right, found)
            }
            _ => false,
        }
    }
    let mut found = None;
    exprs
        .iter()
        .all(|expr| walk(emitter, expr, &mut found))
        .then_some(found)
        .flatten()
}

impl Emitter<'_> {
    /// Renders `parts` with `render` under the lock of the object whose field the single
    /// `Load` among them reads (see `single_load`), the field read in place. None when the
    /// parts do not qualify, or the rendering would take another lock.
    pub(super) fn under_lock(
        &self,
        parts: &[&Expr],
        scope: &Scopes,
        render: impl FnOnce() -> Result<String>,
    ) -> Result<Option<String>> {
        let Some(load) = single_load(self, parts) else {
            return Ok(None);
        };
        let address = std::ptr::from_ref(load) as usize;
        if let Expr::Field { input, name } = load {
            let alias = self.alias_of(input).expect("found an alias field");
            let mut rendered = Ok(String::new());
            let rust = self.alias_read(&alias, name, |place, ty| {
                let previous = self.in_place.replace(Some((address, place.to_owned(), ty)));
                rendered = render();
                *self.in_place.borrow_mut() = previous;
                Ok(rendered.as_ref().map(Clone::clone).unwrap_or_default())
            })?;
            let inner = rendered?;
            if inner.contains("with(") || inner.contains("with_mut(") {
                return Ok(None);
            }
            return Ok(Some(rust));
        }
        let Expr::Load { target } = load else {
            return Ok(None);
        };
        let ty = self.expression_type(load, scope)?;
        let mut rendered = Ok(String::new());
        let (_, rust) = self.load_view(
            target,
            Vec::new(),
            |field| {
                let previous = self
                    .in_place
                    .replace(Some((address, format!("(*{field})"), ty)));
                rendered = render();
                *self.in_place.borrow_mut() = previous;
                rendered.as_ref().map(Clone::clone).unwrap_or_default()
            },
            scope,
        )?;
        let inner = rendered?;
        // Another lock taken inside would deadlock or reorder reads: render normally.
        if inner.contains("with(") || inner.contains("with_mut(") {
            return Ok(None);
        }
        Ok(Some(rust))
    }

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
        let render = || -> Result<String> {
            let left = self.optional_text_view(left, depth, scope)?;
            let right = self.optional_text_view(right, depth, scope)?;
            Ok(format!("{left} {op} {right}"))
        };
        // A field of an object compared with locals and literals is compared under its lock.
        if let Some(rust) = self.under_lock(&[left, right], scope, render)? {
            return Ok(Some(rust));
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
        let (left_ty, right_ty) = (
            self.expression_type(left, scope)?,
            self.expression_type(right, scope)?,
        );
        let text = |ty: Scalar| ty == Scalar::Text || text_depth(ty) == Some(1);
        if !text(left_ty) || !text(right_ty) {
            return Ok(None);
        }
        let view = |side: &Expr, ty: Scalar| -> Result<String> {
            if ty == Scalar::Text {
                Ok(format!(
                    "::core::option::Option::Some({})",
                    self.text_view(side, scope)?
                ))
            } else {
                self.optional_text_view(side, 1, scope)
            }
        };
        let op = if negate { "!=" } else { "==" };
        let render = || -> Result<String> {
            Ok(format!(
                "{} {op} {}",
                view(left, left_ty)?,
                view(right, right_ty)?
            ))
        };
        // A field of an object compared with locals and literals is compared under its lock.
        if let Some(rust) = self.under_lock(&[left, right], scope, render)? {
            return Ok(Some(rust));
        }
        Ok(Some(format!(
            "{} {op} {}",
            view(left, left_ty)?,
            view(right, right_ty)?
        )))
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
