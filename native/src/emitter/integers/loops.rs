//! Facts specific to loops over a sequence, such as whether a charCodeAt can
//! produce NaN, and whether a sum can be reassociated without rounding.

use super::super::{Global, Local};
use super::{
    Assign, Binary, Emitter, Expr, HashSet, IntLocal, IntTy, LENGTH_MAX, MathCall, Range, Result,
    SAFE, Scalar, Scopes, Stmt, literal, strip,
};

struct Counted<'a> {
    counter: &'a str,
    start: i64,
    step: i64,
    // The loop condition proves counter + trailing < length.
    trailing: i64,
    length: &'a Expr,
    input: &'a str,
    body: &'a [Stmt],
}

fn binary(expr: &Expr, operator: Binary) -> Option<(&Expr, &Expr)> {
    match strip(expr) {
        Expr::Binary { op, left, right } if *op == operator => Some((strip(left), strip(right))),
        _ => None,
    }
}

/// A counter alone or with a constant offset.
fn offset(expr: &Expr, counter: &str) -> Option<i64> {
    let variable = |expr| matches!(strip(expr), Expr::Variable { name } if name == counter);
    match strip(expr) {
        Expr::Binary { op, left, right } if variable(left) => match op {
            Binary::Add => literal(right),
            Binary::Sub => literal(right).map(|k| -k),
            _ => None,
        },
        _ if variable(expr) => Some(0),
        _ => None,
    }
}

struct Induction<'a> {
    counter: &'a str,
    start: &'a Expr,
    step: i64,
    trailing: i64,
    end: &'a Expr,
    body: &'a [Stmt],
}

/// A fresh counter with a fixed positive stride. This includes fixed-size
/// records such as `i + 3 < bytes.length; i += 4`.
fn induction(stmt: &Stmt) -> Option<Induction<'_>> {
    let Stmt::For {
        init,
        test:
            Some(Expr::Binary {
                op: op @ (Binary::Lt | Binary::Le),
                left,
                right,
            }),
        update,
        body,
        labels,
    } = stmt
    else {
        return None;
    };
    let [
        Stmt::Let {
            name: counter,
            value,
            ty: Scalar::F64,
            mutable: true,
            ..
        },
    ] = init.as_slice()
    else {
        return None;
    };
    let [
        Stmt::Assign {
            name,
            op: Assign::Add,
            value: step,
        },
    ] = update.as_slice()
    else {
        return None;
    };
    let step = literal(step)?;
    let trailing = offset(left, counter)? - i64::from(*op == Binary::Le);
    if name != counter
        || !labels.is_empty()
        || !(0..=LENGTH_MAX).contains(&trailing)
        || !(1..=i64::from(u32::MAX)).contains(&step)
    {
        return None;
    }
    Some(Induction {
        counter,
        start: value,
        step,
        trailing,
        end: strip(right),
        body,
    })
}

fn counted(stmt: &Stmt) -> Option<Counted<'_>> {
    let Induction {
        counter,
        start,
        step,
        trailing,
        end: length,
        body,
    } = induction(stmt)?;
    let start = literal(start)?;
    if !(0..=LENGTH_MAX).contains(&start) {
        return None;
    }
    let (Expr::ByteLength { input } | Expr::ArrayLength { input } | Expr::TextLength { input }) =
        length
    else {
        return None;
    };
    let Expr::Variable { name: input } = &**input else {
        return None;
    };
    (input != counter).then_some(Counted {
        counter,
        start,
        step,
        trailing,
        length,
        input,
        body,
    })
}

impl Counted<'_> {
    /// Each proved subscript uses the source and counter exactly once. When
    /// these account for every read of both bindings, rebasing the subscript
    /// on each whole record cannot change what the loop observes.
    fn whole_records(&self, reads: usize) -> bool {
        if reads == 0
            || self.start != 0
            || !(2..=256).contains(&self.step)
            || self.trailing + 1 != self.step
            || !matches!(self.length, Expr::ByteLength { .. })
        {
            return false;
        }
        let (counts, _) = crate::effects::read_counts(self.body);
        counts.get(self.input) == Some(&reads) && counts.get(self.counter) == Some(&reads)
    }

    fn valid_index(&self, input: &Expr, index: &Expr) -> bool {
        matches!(input, Expr::Variable { name } if name == self.input)
            && offset(index, self.counter)
                .is_some_and(|k| (-self.start..=self.trailing).contains(&k))
    }

    // Restrict the proof to scalar expressions without writes, calls to user
    // code or new scopes. In particular no closure can invalidate the test.
    fn simple(&self, expr: &Expr, reads: &mut Vec<usize>) -> bool {
        let mut check = |expr| self.simple(expr, reads);
        match expr {
            Expr::Variable { .. }
            | Expr::Literal { .. }
            | Expr::NonFinite { .. }
            | Expr::TextLiteral { .. } => true,
            Expr::Group { value }
            | Expr::Unary { value, .. }
            | Expr::Math { value, .. }
            | Expr::Unwrap { value } => check(value),
            Expr::MathCall { args, .. }
            | Expr::Extremum { args, .. }
            | Expr::TextFromCodes {
                args,
                points: false,
            } => args.iter().all(check),
            Expr::TextCharAt { input, args } => check(input) && args.iter().all(check),
            Expr::Binary { left, right, .. } | Expr::ByteFallback { left, right } => {
                check(left) && check(right)
            }
            Expr::Conditional { test, yes, no } => check(test) && check(yes) && check(no),
            Expr::ByteAt { input, index, .. } | Expr::TypedAt { input, index, .. } => {
                if self.valid_index(input, index) {
                    reads.push(std::ptr::from_ref(&**index) as usize);
                    true
                } else {
                    check(input) && check(index)
                }
            }
            Expr::TextCharCodeAt { input, args } => {
                if matches!(self.length, Expr::TextLength { .. })
                    && matches!(args.as_slice(), [index] if self.valid_index(input, index))
                {
                    reads.push(std::ptr::from_ref(expr) as usize);
                    true
                } else {
                    check(input) && args.iter().all(check)
                }
            }
            _ => false,
        }
    }

    fn unchanged(&self, stmts: &[Stmt], reads: &mut Vec<usize>) -> bool {
        stmts.iter().all(|stmt| match stmt {
            Stmt::Let { name, value, .. } | Stmt::Assign { name, value, .. } => {
                name != self.counter && name != self.input && self.simple(value, reads)
            }
            Stmt::If { test, yes, no } => {
                self.simple(test, reads)
                    && self.unchanged(yes, reads)
                    && no.as_ref().is_none_or(|no| self.unchanged(no, reads))
            }
            Stmt::Return { value } => self.simple(value, reads),
            _ => false,
        })
    }
}

pub(super) fn collect_bounded_reads(stmt: &Stmt, into: &mut HashSet<usize>) {
    if let Some(loop_) = counted(stmt) {
        let mut reads = Vec::new();
        if loop_.unchanged(loop_.body, &mut reads) {
            into.extend(reads);
        }
    }
}

/// A while loop may start at an earlier loop's stopping point. Its test
/// proves the upper bound at the beginning of each iteration. Limit the
/// proof to the first expression before any call, write or shadowing.
pub(super) fn leading_reads<'a>(test: &'a Expr, body: &'a [Stmt]) -> Option<(&'a str, Vec<usize>)> {
    let (Expr::Variable { name: counter }, length) = binary(test, Binary::Lt)? else {
        return None;
    };
    let (Expr::TextLength { input } | Expr::ByteLength { input }) = length else {
        return None;
    };
    let Expr::Variable { name: input } = &**input else {
        return None;
    };
    let first = match body.first()? {
        Stmt::If { test, .. } => test,
        Stmt::Let { value, .. } | Stmt::Assign { value, .. } | Stmt::Return { value } => value,
        _ => return None,
    };
    let value = match strip(first) {
        Expr::Call { args, .. } if args.len() == 1 => &args[0],
        other => other,
    };
    let loop_ = Counted {
        counter,
        input,
        length,
        start: 0,
        step: 1,
        trailing: 0,
        body,
    };
    let mut reads = Vec::new();
    (input != counter && loop_.simple(value, &mut reads) && !reads.is_empty())
        .then_some((counter, reads))
}

/// The coefficient of h modulo 2^32, in h * k, Math.imul(h, k), or
/// (h << n) +/- h. Shifts and imul already wrap. An ordinary multiply and
/// subsequent addition must both be exact even for the largest input unit.
fn coefficient(expr: &Expr, name: &str) -> Option<u32> {
    let state = |value| matches!(strip(value), Expr::Variable { name: read } if read == name);
    match strip(expr) {
        Expr::Binary {
            op: Binary::Mul,
            left,
            right,
        } if state(left) => {
            let factor = literal(right)?;
            (i128::from(factor).abs() * i128::from(u32::MAX) + i128::from(u16::MAX) <= SAFE)
                .then_some(factor as u32)
        }
        Expr::MathCall {
            name: MathCall::Imul,
            args,
        } if let [left, right] = args.as_slice()
            && state(left) =>
        {
            Some(literal(right)? as u32)
        }
        Expr::Binary {
            op: op @ (Binary::Add | Binary::Sub),
            left,
            right,
        } if state(right)
            && let Expr::Binary {
                op: Binary::Shl,
                left,
                right,
            } = strip(left)
            && state(left) =>
        {
            let power = 1_u32.wrapping_shl(literal(right)? as u32);
            Some(if *op == Binary::Sub {
                power - 1
            } else {
                power + 1
            })
        }
        _ => None,
    }
}

impl Counted<'_> {
    /// Exactly one unit per step, with no holes, fallible reads or side effects.
    fn unit(&self, expr: &Expr) -> Option<&Expr> {
        let index = |value| matches!(strip(value), Expr::Variable { name } if name == self.counter);
        match (self.length, strip(expr)) {
            (Expr::TextLength { input }, Expr::TextCharCodeAt { input: text, args })
                if matches!(args.as_slice(), [i] if index(i))
                    && matches!(&**text, Expr::Variable { name } if name == self.input) =>
            {
                Some(input)
            }
            (Expr::ByteLength { input }, value) => {
                let read = match value {
                    Expr::Unwrap { value } => value,
                    Expr::ByteFallback { left, right } if literal(right).is_some() => left,
                    _ => return None,
                };
                let (bytes, i, _) = super::indexed(read)?;
                (index(i) && matches!(bytes, Expr::Variable { name } if name == self.input))
                    .then_some(input)
            }
            _ => None,
        }
    }
}

impl Emitter<'_> {
    /// Two consecutive sums over the same interval, e.g. a running total
    /// and its integral. Only the two distinct local accumulators may change.
    pub(in super::super) fn prefix_sums(
        &self,
        stmt: &Stmt,
        scope: &Scopes,
        depth: usize,
    ) -> Result<bool> {
        let Some(Induction {
            counter,
            start,
            step: 1,
            trailing: 0,
            end,
            body:
                [
                    Stmt::Assign {
                        name: a,
                        op: Assign::Add,
                        value,
                    },
                    Stmt::Assign {
                        name: b,
                        op: Assign::Add,
                        value: second,
                    },
                ],
        }) = induction(stmt)
        else {
            return Ok(false);
        };
        let Some((input @ Expr::Variable { name: data }, index, true)) = super::element_read(value)
        else {
            return Ok(false);
        };
        let accumulator = |name: &str| {
            name != counter
                && scope.int(name).is_none()
                && matches!(
                    scope.get(name),
                    Some(Local {
                        ty: Scalar::F64,
                        mutable: true,
                        ..
                    })
                )
        };
        // The loop test is repeated in JS. Do not lift calls, reads that
        // could fail, or an expression that depends on a modified binding.
        if a == b
            || !accumulator(a)
            || !accumulator(b)
            || data == counter
            || scope
                .get(data)
                .is_none_or(|local| local.ty != Scalar::Bytes)
            || !matches!(strip(index), Expr::Variable { name } if name == counter)
            || !matches!(strip(second), Expr::Variable { name } if name == a)
            || !(literal(start).is_some()
                || matches!(strip(start), Expr::Variable { name } if name != counter))
            || !(literal(end).is_some()
                || matches!(end, Expr::Variable { name } if name != counter)
                || matches!(end, Expr::ByteLength { input } if matches!(&**input, Expr::Variable { name } if name == data)))
        {
            return Ok(false);
        }
        let (Some(start), Some(end)) = (
            self.int_expression(start, scope)?,
            self.int_expression(end, scope)?,
        ) else {
            return Ok(false);
        };
        // Even the final counter increment and trailing offset must be exact.
        if end.range.hi > LENGTH_MAX {
            return Ok(false);
        }
        let data = self
            .expression(input, scope)?
            .expect(Scalar::Bytes, "summed bytes")?;
        let start = start.as_ty(IntTy::I64);
        let end = end.as_ty(IntTy::I64);
        let a = self.emitted_name(a, scope);
        let b = self.emitted_name(b, scope);
        self.require_helpers(&["prefix_sums"]);
        let module = self.int_module();
        self.line(
            depth,
            &format!("({a}, {b}) = self::{module}::prefix_sums({data}, {start}, {end}, {a}, {b});"),
        );
        Ok(true)
    }

    /// Recognize a byte-at-a-time table update. The table must be one
    /// immutable binding for the lifetime of the generated lookup cache.
    fn xor_table<'a>(
        &self,
        expr: &'a Expr,
        state: &str,
        loop_: &Counted<'_>,
        scope: &Scopes,
    ) -> Option<&'a Expr> {
        let (lookup, shift) = binary(expr, Binary::BitXor)?;
        let (hi, bits) = binary(shift, Binary::UShr)?;
        let (table @ Expr::Variable { name }, index, false) = super::element_read(lookup)? else {
            return None;
        };
        let (byte, mask) = binary(index, Binary::BitAnd)?;
        let (lo, unit) = binary(byte, Binary::BitXor)?;
        let is_state = |v: &Expr| matches!(v, Expr::Variable { name } if name == state);
        if !is_state(hi)
            || !is_state(lo)
            || literal(bits) != Some(8)
            || literal(mask) != Some(255)
            || scope.get(name).is_some()
            || name == loop_.counter
            || !matches!(self.globals.get(name.as_str()), Some(Global::Constant(ty)) if ty.typed() == Some(crate::types::Typed::U32))
        {
            return None;
        }
        loop_.unit(unit)?;
        Some(table)
    }

    /// Group a recurrence only when each update is integral and exact.
    fn recurrence(
        &self,
        loop_: &Counted<'_>,
        state: &str,
        ty: IntTy,
        scope: &Scopes,
        depth: usize,
    ) -> Result<bool> {
        let [
            Stmt::Assign {
                name,
                op: Assign::Set,
                value,
            },
        ] = loop_.body
        else {
            return Ok(false);
        };
        if name != state
            || name == loop_.counter
            || name == loop_.input
            || loop_.start != 0
            || loop_.step != 1
            || loop_.trailing != 0
        {
            return Ok(false);
        }
        let Expr::Binary { op, left, right } = strip(value) else {
            return Ok(false);
        };
        if matches!(ty, IntTy::I32 | IntTy::I64)
            && let Expr::ByteLength { input } = loop_.length
            && scope
                .get(loop_.input)
                .is_some_and(|v| v.ty == Scalar::Bytes)
            && let Some(table) = self.xor_table(value, state, loop_, scope)
        {
            let data = self
                .expression(input, scope)?
                .expect(Scalar::Bytes, "iterated bytes")?;
            let table = self.array_view(table, scope)?;
            let target = self.emitted_name(state, scope);
            let cache = self.fresh_local_name("__TSR_POWERS", scope);
            self.require_helpers(&["xor_table"]);
            let module = self.int_module();
            let call =
                format!("self::{module}::xor_table({target} as u32, {data}, {table}, &{cache})");
            let update = if ty == IntTy::I64 {
                format!("i64::from({call})")
            } else {
                call
            };
            // An empty input neither evaluates the lazy table nor coerces the seed.
            self.line(depth, &format!("if !({data}).is_empty() {{"));
            self.line(
                depth + 1,
                &format!(
                    "static {cache}: self::{module}::BytePowers = ::std::sync::OnceLock::new();"
                ),
            );
            self.line(depth + 1, &format!("{target} = {update};"));
            self.line(depth, "}");
            return Ok(true);
        }
        if literal(right) != Some(0)
            || !matches!(
                (op, ty),
                (Binary::BitOr, IntTy::I32) | (Binary::UShr, IntTy::U32)
            )
        {
            return Ok(false);
        }
        let Expr::Binary {
            op: Binary::Add,
            left,
            right,
        } = strip(left)
        else {
            return Ok(false);
        };
        let Some(factor) = coefficient(left, state) else {
            return Ok(false);
        };
        let Some(input) = loop_.unit(right) else {
            return Ok(false);
        };
        let data = match scope.get(loop_.input).map(|local| local.ty) {
            Some(Scalar::Text) if matches!(loop_.length, Expr::TextLength { .. }) => {
                self.text_view(input, scope)?
            }
            Some(Scalar::Bytes) if matches!(loop_.length, Expr::ByteLength { .. }) => self
                .expression(input, scope)?
                .expect(Scalar::Bytes, "iterated bytes")?,
            _ => return Ok(false),
        };
        self.require_helpers(&["polynomial"]);
        let module = self.int_module();
        let target = self.emitted_name(name, scope);
        let (cast_in, cast_out) = if ty == IntTy::I32 {
            (" as u32", " as i32")
        } else {
            ("", "")
        };
        self.line(depth, &format!("{target} = self::{module}::polynomial::<{factor}, _>({target}{cast_in}, {data}){cast_out};"));
        Ok(true)
    }

    /// A simple byte iteration can consume the original slice directly.
    /// Neither operation below can mutate the input or run user code.
    pub(in super::super) fn byte_iteration(
        &self,
        previous: &Stmt,
        stmt: &Stmt,
        scope: &Scopes,
        depth: usize,
    ) -> Result<bool> {
        let Stmt::ForOf {
            name: byte,
            mutable: false,
            input,
            body,
            labels,
        } = stmt
        else {
            return Ok(false);
        };
        let [
            Stmt::Assign {
                name,
                op: Assign::Add,
                value,
            },
        ] = body.as_slice()
        else {
            return Ok(false);
        };
        let Stmt::Let {
            name: local,
            mutable: true,
            ty,
            value: initial,
            ..
        } = previous
        else {
            return Ok(false);
        };
        if name != local
            || byte == name
            || !labels.is_empty()
            || !matches!(input, Expr::Variable { name } if scope.get(name).is_some_and(|v| v.ty == Scalar::Bytes))
        {
            return Ok(false);
        }
        let is_byte = |expr| matches!(strip(expr), Expr::Variable { name } if name == byte);
        let target = self.emitted_name(name, scope);
        let data = self
            .expression(input, scope)?
            .expect(Scalar::Bytes, "iterated bytes")?;
        let line = match (*ty, strip(value)) {
            (Scalar::F64, term)
                if is_byte(term) && literal(initial) == Some(0) && scope.int(name).is_none() =>
            {
                self.require_helpers(&["sum_bytes"]);
                format!(
                    "{target} += self::{}::sum_bytes({data});",
                    self.int_module()
                )
            }
            (
                Scalar::Text,
                Expr::TextFromCodes {
                    args,
                    points: false,
                },
            ) if matches!(args.as_slice(), [arg] if is_byte(arg)) => {
                format!("{target}.extend(({data}).iter().copied().map(u16::from));")
            }
            _ => return Ok(false),
        };
        self.line(depth, &line);
        Ok(true)
    }

    /// Reduce a sequence into one immediately preceding local. Numeric
    /// sums retain addition order if precision could be lost. Text appends
    /// must produce exactly one unit per iteration.
    pub(in super::super) fn sequence_reduction(
        &self,
        previous: &Stmt,
        stmt: &Stmt,
        outer: &Scopes,
        depth: usize,
    ) -> Result<bool> {
        let Stmt::Let {
            name: sum,
            mutable: true,
            ty,
            value,
            ..
        } = previous
        else {
            return Ok(false);
        };
        let Some(loop_) = counted(stmt) else {
            return Ok(false);
        };
        if let Some(local) = outer.int(sum) {
            return self.recurrence(&loop_, sum, local.ty, outer, depth);
        }
        let text =
            *ty == Scalar::Text && matches!(value, Expr::TextLiteral { units } if units.is_empty());
        if (!text && (*ty != Scalar::F64 || literal(value) != Some(0))) || outer.get(sum).is_none()
        {
            return Ok(false);
        }
        let Some((last, prefix)) = loop_.body.split_last() else {
            return Ok(false);
        };
        let (test, step) = match last {
            Stmt::If {
                test,
                yes,
                no: None,
            } if yes.len() == 1 => (Some(test), &yes[0]),
            _ => (None, last),
        };
        let Stmt::Assign {
            name,
            op: Assign::Add,
            value,
        } = step
        else {
            return Ok(false);
        };
        let mut reads = Vec::new();
        if name != sum
            || sum == loop_.counter
            || sum == loop_.input
            || !loop_.unchanged(loop_.body, &mut reads)
            || crate::effects::used_names(prefix).contains(sum.as_str())
            || test
                .is_some_and(|expr| crate::effects::expression_names(expr).contains(sum.as_str()))
            || crate::effects::expression_names(value).contains(sum.as_str())
        {
            return Ok(false);
        }
        let mut scope = outer.clone();
        scope.enter();
        let number = Local {
            ty: Scalar::F64,
            mutable: false,
            borrowed: false,
        };
        self.bind_local(&mut scope, loop_.counter, number)?;
        scope.mark_int(
            loop_.counter,
            IntLocal {
                ty: IntTy::I64,
                range: Range {
                    lo: loop_.start,
                    hi: LENGTH_MAX,
                },
            },
        );
        let index = self.emitted_name(loop_.counter, &scope).to_owned();
        let mut locals = Vec::new();
        let used = crate::effects::used_names(loop_.body);
        for stmt in prefix {
            let Stmt::Let {
                name,
                ty: Scalar::F64,
                mutable: false,
                value,
                ..
            } = stmt
            else {
                return Ok(false);
            };
            if name == sum || !used.contains(name.as_str()) {
                return Ok(false);
            }
            let Some(line) = self.int_let(stmt, name, false, value, &mut scope)? else {
                return Ok(false);
            };
            locals.push(line);
        }
        if text {
            // One output unit per input unit. An exact-size iterator lets
            // Vec reserve once, including when the unit depends on a test.
            if test.is_some()
                || loop_.start != 0
                || loop_.trailing != 0
                || loop_.step != 1
                || !matches!(
                    outer.get(loop_.input).map(|local| local.ty),
                    Some(Scalar::Text | Scalar::Bytes)
                )
                || !used.contains(loop_.counter)
            {
                return Ok(false);
            }
            let Some(unit) = self.mapped_unit(&loop_, value, &scope)? else {
                return Ok(false);
            };
            let target = self.emitted_name(sum, outer);
            let input = self.emitted_name(loop_.input, outer);
            self.line(
                depth,
                &format!("{target}.extend((0..{input}.len()).map(|{index}| {{"),
            );
            self.line(depth + 1, &format!("let {index} = {index} as i64;"));
            for line in locals {
                self.line(depth + 1, &line);
            }
            self.line(depth + 1, &unit);
            self.line(depth, "}));");
            return Ok(true);
        }
        let Some(term) = self.int_expression(value, &scope)? else {
            return Ok(false);
        };
        let magnitude = term.range.lo.abs().max(term.range.hi.abs()).max(1);
        let limit = SAFE / i128::from(magnitude);
        // A 32-bit partial sum lets the vectorizer pack more lanes together.
        // Check the worst case, including intermediate sums, before narrowing.
        let (narrow, capacity) = if term.range.lo >= 0 {
            ("u32", i64::from(u32::MAX) / magnitude)
        } else {
            ("i32", i64::from(i32::MAX) / magnitude)
        };
        let term = if let Some(test) = test {
            let condition = self
                .expression(test, &scope)?
                .expect(Scalar::Bool, "count test")?;
            if term.literal == Some(1) {
                format!("i64::from({condition})")
            } else {
                format!(
                    "if {condition} {{ {} }} else {{ 0_i64 }}",
                    term.as_ty(IntTy::I64)
                )
            }
        } else {
            term.as_ty(IntTy::I64)
        };
        let Some(length) = self.int_expression(loop_.length, outer)? else {
            return Ok(false);
        };
        let mut bound = length.operand_as(IntTy::I64);
        if loop_.trailing != 0 {
            bound.push_str(&format!(" - {}_i64", loop_.trailing));
        }
        let index = if used.contains(loop_.counter) {
            &index
        } else {
            "_"
        };
        let target = self.emitted_name(sum, outer);
        let items = self.fresh_local_name("__tsr_terms", &scope);
        let start = loop_.start;
        self.line(depth, "{");
        if loop_.whole_records(reads.len())
            && outer
                .get(loop_.input)
                .is_some_and(|local| local.ty == Scalar::Bytes)
        {
            let data = self.emitted_name(loop_.input, outer);
            let stride = loop_.step;
            bound = format!("({data}.len() as i64 / {stride}_i64)");
            self.line(
                depth + 1,
                &format!("let {items} = {data}.as_chunks::<{stride}>().0.iter().map(|{data}| {{"),
            );
            self.line(depth + 2, &format!("let {index} = 0_i64;"));
        } else {
            let step = if loop_.step == 1 {
                String::new()
            } else {
                format!(".step_by({})", loop_.step)
            };
            self.line(
                depth + 1,
                &format!("let {items} = ({start}_i64..{bound}){step}.map(|{index}| {{"),
            );
        }
        for line in locals {
            self.line(depth + 2, &line);
        }
        self.line(depth + 2, &term);
        self.line(depth + 1, "});");
        let mut addition = format!("{items}.sum::<i64>() as f64");
        if limit < i128::from(LENGTH_MAX) {
            addition = format!(
                "if {bound} <= {limit}_i64 {{ {addition} }} else {{ {items}.fold(0_f64, |sum, term| sum + term as f64) }}"
            );
        }
        if capacity >= 1024 {
            addition = format!(
                "if {bound} <= {capacity}_i64 {{ f64::from({items}.map(|term| term as {narrow}).sum::<{narrow}>()) }} else {{ {addition} }}"
            );
        }
        self.line(depth + 1, &format!("{target} += {addition};"));
        self.line(depth, "}");
        Ok(true)
    }

    fn mapped_unit(
        &self,
        loop_: &Counted<'_>,
        value: &Expr,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        Ok(match strip(value) {
            Expr::TextLiteral { units } if units.len() == 1 => Some(format!("{}_u16", units[0])),
            Expr::TextFromCodes {
                args,
                points: false,
            } if args.len() == 1 => self
                .int_expression(&args[0], scope)?
                .map(|n| format!("{} as u16", n.operand())),
            Expr::TextCharAt { input, args }
                if matches!(loop_.length, Expr::TextLength { .. })
                    && matches!(&**input, Expr::Variable { name } if name == loop_.input)
                    && matches!(args.as_slice(), [i] if offset(i, loop_.counter) == Some(0)) =>
            {
                let text = self.text_view(input, scope)?;
                let index = self.emitted_name(loop_.counter, scope);
                Some(format!("{text}[{index} as usize]"))
            }
            Expr::Conditional { test, yes, no } => {
                let Some(yes) = self.mapped_unit(loop_, yes, scope)? else {
                    return Ok(None);
                };
                let Some(no) = self.mapped_unit(loop_, no, scope)? else {
                    return Ok(None);
                };
                let test = self
                    .expression(test, scope)?
                    .expect(Scalar::Bool, "conditional test")?;
                Some(self.conditional_value(&test, &yes, &no, false))
            }
            _ => None,
        })
    }
}
