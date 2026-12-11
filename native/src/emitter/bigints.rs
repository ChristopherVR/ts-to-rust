//! `bigint` operators and built-ins, computed by the embedded arbitrary-precision runtime
//! (`native/src/bigint.rs`, the `__tsr_bigint` module). Operands are lent to the runtime by
//! reference: a local or field in place, any other value as a borrowed temporary.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{BigIntOp, Binary, Expr, Scalar};

impl Emitter<'_> {
    /// Whether an operator expression has a `bigint` operand (so it is not a number one).
    /// Other expressions are not operators: false.
    pub(super) fn involves_bigint(&self, expr: &Expr, scope: &Scopes) -> Result<bool> {
        Ok(match expr {
            Expr::Group { value } | Expr::Truthy { value } | Expr::Unary { value, .. } => {
                self.bigint_typed(value, scope)?
            }
            Expr::Binary { left, right, .. } => {
                self.bigint_typed(left, scope)? || self.bigint_typed(right, scope)?
            }
            Expr::Pow { left, .. } => self.bigint_typed(left, scope)?,
            _ => false,
        })
    }

    /// Whether an operand is a `bigint`, read from the expression without rendering it where
    /// its form says.
    fn bigint_typed(&self, expr: &Expr, scope: &Scopes) -> Result<bool> {
        Ok(match expr {
            Expr::Group { .. }
            | Expr::Truthy { .. }
            | Expr::Unary { .. }
            | Expr::Binary { .. }
            | Expr::Pow { .. } => self.involves_bigint(expr, scope)?,
            Expr::Literal { ty, .. } => *ty == Scalar::bigint(),
            Expr::NonFinite { .. } => false,
            Expr::Variable { name } if scope.get(name).is_some() => scope
                .get(name)
                .is_some_and(|local| local.ty == Scalar::bigint()),
            Expr::BigIntFrom { .. } => true,
            Expr::BigIntNumber { .. } => false,
            Expr::BigIntCall { op, .. } => *op != BigIntOp::Text,
            Expr::Call { name, .. } => match self.globals.get(name.as_str()) {
                Some(super::Global::Function { result, .. }) => *result == Scalar::bigint(),
                _ => self.expression_type(expr, scope)? == Scalar::bigint(),
            },
            _ => self.expression_type(expr, scope)? == Scalar::bigint(),
        })
    }

    /// A `bigint` operand as a `&BigInt` expression.
    pub(super) fn bigint_operand(&self, value: &Expr, scope: &Scopes) -> Result<String> {
        if let Some((place, ty)) = self.place(value, scope)?
            && ty == Scalar::bigint()
        {
            // A borrowed local (a callback's element) is a reference already.
            let borrowed = matches!(value, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
            return Ok(if borrowed { place } else { format!("&{place}") });
        }
        let rendered = self
            .render_expression(value, scope, true)?
            .expect(Scalar::bigint(), "bigint operand")?;
        Ok(format!("&{rendered}"))
    }

    /// A binary operator with a `bigint` operand: arithmetic, bitwise operators and shifts of
    /// two bigints, and comparisons of a bigint with a bigint or a number.
    pub(super) fn bigint_binary(
        &self,
        op: Binary,
        left: &Expr,
        right: &Expr,
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let left_ty = self.expression_type(left, scope)?;
        let right_ty = self.expression_type(right, scope)?;
        let ordering = |method: &str| match op {
            Binary::Lt => Some(format!("{method}.is_lt()")),
            Binary::Le => Some(format!("{method}.is_le()")),
            Binary::Gt => Some(format!("{method}.is_gt()")),
            Binary::Ge => Some(format!("{method}.is_ge()")),
            Binary::Eq | Binary::RustEq => Some(format!("{method}.is_eq()")),
            Binary::Ne | Binary::RustNe => Some(format!("{method}.is_ne()")),
            _ => None,
        };
        if left_ty == Scalar::bigint() && right_ty == Scalar::bigint() {
            let a = self.bigint_operand(left, scope)?;
            let b = self.bigint_operand(right, scope)?;
            if let Some(test) = ordering(&format!("self::__tsr_bigint::BigInt::cmp({a}, {b})")) {
                return Ok((Scalar::Bool, test));
            }
            let function = match op {
                Binary::Add => "add",
                Binary::Sub => "sub",
                Binary::Mul => "mul",
                Binary::Div => "div",
                Binary::Rem => "rem",
                Binary::BitAnd => "bit_and",
                Binary::BitOr => "bit_or",
                Binary::BitXor => "bit_xor",
                Binary::Shl => "shl",
                Binary::Shr => "shr",
                _ => return invalid(format!("unsupported bigint operator {op}")),
            };
            return Ok((
                Scalar::bigint(),
                format!("self::__tsr_bigint::{function}({a}, {b})"),
            ));
        }
        // A bigint and a number compare by mathematical value (never equal to NaN).
        let (big, number, flipped) = match (left_ty, right_ty) {
            (big, Scalar::F64) if big == Scalar::bigint() => (left, right, false),
            (Scalar::F64, big) if big == Scalar::bigint() => (right, left, true),
            _ => return invalid(format!("unsupported operands {left_ty} {op} {right_ty}")),
        };
        let a = self.bigint_operand(big, scope)?;
        let n = self
            .expression(number, scope)?
            .expect(Scalar::F64, "number operand")?;
        let compared = format!("self::__tsr_bigint::cmp_number({a}, {n})");
        let ordering = if flipped {
            format!("{compared}.map(::core::cmp::Ordering::reverse)")
        } else {
            compared
        };
        let test = match op {
            Binary::Lt => "is_some_and(::core::cmp::Ordering::is_lt)",
            Binary::Le => "is_some_and(::core::cmp::Ordering::is_le)",
            Binary::Gt => "is_some_and(::core::cmp::Ordering::is_gt)",
            Binary::Ge => "is_some_and(::core::cmp::Ordering::is_ge)",
            Binary::Eq | Binary::RustEq => "is_some_and(::core::cmp::Ordering::is_eq)",
            Binary::Ne | Binary::RustNe => "is_none_or(::core::cmp::Ordering::is_ne)",
            _ => return invalid(format!("unsupported operands {left_ty} {op} {right_ty}")),
        };
        Ok((Scalar::Bool, format!("{ordering}.{test}")))
    }

    /// `bigint.toString(radix)`, `BigInt.asUintN(bits, value)` and `BigInt.asIntN(bits, value)`.
    pub(super) fn bigint_call(
        &self,
        op: BigIntOp,
        args: &[Expr],
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        match (op, args) {
            (BigIntOp::Text, [value, radix]) => {
                let value = self.bigint_operand(value, scope)?;
                let radix = self
                    .expression(radix, scope)?
                    .expect(Scalar::F64, "toString radix")?;
                Ok((
                    Scalar::Text,
                    format!("self::__tsr_bigint::to_text({value}, {radix})"),
                ))
            }
            (BigIntOp::AsUintN | BigIntOp::AsIntN, [bits, value]) => {
                let bits = self
                    .expression(bits, scope)?
                    .expect(Scalar::F64, "bit count")?;
                let value = self.bigint_operand(value, scope)?;
                let function = if op == BigIntOp::AsUintN {
                    "as_uint_n"
                } else {
                    "as_int_n"
                };
                Ok((
                    Scalar::bigint(),
                    format!("self::__tsr_bigint::{function}({bits}, {value})"),
                ))
            }
            _ => invalid(format!("{op} takes other arguments")),
        }
    }
}
