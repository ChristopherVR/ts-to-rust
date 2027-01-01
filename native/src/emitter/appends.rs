//! `text += a + b + c` on a string local, appended piece by piece into the local's buffer
//! instead of building the right side as a new string first.

use super::{Emitter, Result, Scalar, Scopes, UNWRAP_MESSAGE};
use crate::ir::{Binary, Expr, TextOp, Unary};

/// The pieces of a string concatenation, left to right.
fn pieces<'a>(expr: &'a Expr, into: &mut Vec<&'a Expr>) {
    match expr {
        Expr::Group { value } => pieces(value, into),
        Expr::TextConcat { left, right } => {
            pieces(left, into);
            pieces(right, into);
        }
        _ => into.push(expr),
    }
}

/// A number computed without calls, so it cannot fail or change anything.
fn plain_number(expr: &Expr) -> bool {
    match expr {
        Expr::Literal { .. } | Expr::Variable { .. } | Expr::NonFinite { .. } => true,
        Expr::Group { value } => plain_number(value),
        Expr::Unary { op, value } => {
            matches!(op, Unary::Neg | Unary::Positive | Unary::BitNot) && plain_number(value)
        }
        Expr::Binary { op, left, right } => {
            !matches!(
                op,
                Binary::Lt
                    | Binary::Le
                    | Binary::Gt
                    | Binary::Ge
                    | Binary::Eq
                    | Binary::Ne
                    | Binary::RustEq
                    | Binary::RustNe
                    | Binary::And
                    | Binary::Or
            ) && plain_number(left)
                && plain_number(right)
        }
        Expr::Unwrap { value } => match &**value {
            Expr::TypedAt { input, index, .. } | Expr::ByteAt { input, index, .. } => {
                matches!(&**input, Expr::Variable { .. }) && plain_number(index)
            }
            _ => false,
        },
        Expr::ArrayLength { input } | Expr::TextLength { input } | Expr::ByteLength { input } => {
            matches!(&**input, Expr::Variable { .. })
        }
        Expr::Extremum { args, .. } => args.iter().all(plain_number),
        _ => false,
    }
}

/// A string piece computed without calls.
fn plain_text(expr: &Expr) -> bool {
    match expr {
        Expr::TextLiteral { .. } | Expr::Variable { .. } => true,
        Expr::Group { value } => plain_text(value),
        Expr::Unwrap { value } => matches!(
            &**value,
            Expr::TextOp { op: TextOp::Index, input, args }
                if matches!(super::integers::strip(input), Expr::Variable { .. } | Expr::TextLiteral { .. })
                    && args.len() == 1
                    && plain_number(&args[0])
        ),
        Expr::NumberText { value } => plain_number(value),
        Expr::TextFromCodes {
            points: false,
            args,
        } => !args.is_empty() && args.iter().all(plain_number),
        _ => false,
    }
}

impl Emitter<'_> {
    /// A single optional UTF-16 unit. Unlike string indexing, charAt returns
    /// an empty string outside the input, so extending by None is a no-op.
    fn append_unit(&self, value: &Expr, scope: &Scopes) -> Result<Option<String>> {
        let some = "::core::option::Option::Some";
        Ok(match super::integers::strip(value) {
            Expr::TextLiteral { units } if units.is_empty() => {
                Some("::core::option::Option::None::<u16>".into())
            }
            Expr::TextLiteral { units } if units.len() == 1 => {
                Some(format!("{some}({}_u16)", units[0]))
            }
            Expr::TextFromCodes {
                args,
                points: false,
            } if args.len() == 1 && plain_number(&args[0]) => {
                let code = self.uint32_operand(&args[0], scope)?;
                Some(format!("{some}({code} as u16)"))
            }
            Expr::TextCharAt { input, args }
                if matches!(&**input, Expr::Variable { .. } | Expr::TextLiteral { .. })
                    && args.len() == 1
                    && plain_number(&args[0]) =>
            {
                let text = self.text_view(input, scope)?;
                if self.int_expression(&args[0], scope)?.is_some() {
                    Some(self.element_at(&text, &args[0], ".copied()", scope)?)
                } else {
                    let index = self
                        .expression(&args[0], scope)?
                        .expect(Scalar::F64, "charAt index")?;
                    let module = self.text_module();
                    self.require_helpers(&["text_at", "text_integer"]);
                    Some(format!("self::{module}::at({text}, {index})"))
                }
            }
            _ => None,
        })
    }

    /// The calls on the string local `name` that append `value`'s pieces to it, when every
    /// piece is computed without calls and none reads `name` (so appending piece by piece
    /// leaves the same string JavaScript builds); None otherwise.
    pub(super) fn text_append(
        &self,
        name: &str,
        value: &Expr,
        scope: &Scopes,
    ) -> Result<Option<Vec<String>>> {
        // The conditional remains lazy. Neither branch constructs a temporary Vec.
        if crate::effects::expression_names(value).contains(name) {
            return Ok(None);
        }
        match super::integers::strip(value) {
            Expr::Conditional { test, yes, no } => {
                if let (Some(yes), Some(no)) =
                    (self.append_unit(yes, scope)?, self.append_unit(no, scope)?)
                {
                    let test = self
                        .expression(test, scope)?
                        .expect(Scalar::Bool, "conditional test")?;
                    let unit = self.conditional_value(&test, &yes, &no, false);
                    return Ok(Some(vec![format!("extend({unit})")]));
                }
            }
            Expr::TextCharAt { .. } => {
                if let Some(unit) = self.append_unit(value, scope)? {
                    return Ok(Some(vec![format!("extend({unit})")]));
                }
            }
            _ => {}
        }
        let mut parts = Vec::new();
        pieces(value, &mut parts);
        if !parts.iter().all(|part| plain_text(part)) {
            return Ok(None);
        }
        let mut lines = Vec::new();
        for part in parts {
            let line = match part {
                Expr::TextLiteral { units } if units.len() == 1 => format!("push({})", units[0]),
                Expr::TextLiteral { units } => {
                    format!("extend_from_slice({})", super::literals::text_slice(units))
                }
                Expr::TextFromCodes { args, .. } => {
                    // ToUint16 takes the low 16 bits of ToUint32. Each argument
                    // is side-effect-free and cannot read the string being built.
                    for arg in args {
                        let code = self.uint32_operand(arg, scope)?;
                        lines.push(format!("push({code} as u16)"));
                    }
                    continue;
                }
                Expr::Unwrap { value } => match &**value {
                    Expr::TextOp { input, args, .. }
                        if self.int_expression(&args[0], scope)?.is_some() =>
                    {
                        let text = self.text_view(input, scope)?;
                        let read = self.element_at(&text, &args[0], ".copied()", scope)?;
                        format!("push({read}.expect({UNWRAP_MESSAGE}))")
                    }
                    _ => {
                        let text = self
                            .expression(part, scope)?
                            .expect(Scalar::Text, "string piece")?;
                        format!("extend_from_slice(&{text})")
                    }
                },
                _ => format!("extend_from_slice({})", self.text_view(part, scope)?),
            };
            lines.push(line);
        }
        Ok(Some(lines))
    }
}
