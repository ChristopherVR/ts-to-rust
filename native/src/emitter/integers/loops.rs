//! Facts specific to loops over a sequence, such as whether a charCodeAt can
//! produce NaN, and whether a sum can be reassociated without rounding.

use super::super::Local;
use super::{
    Assign, Binary, Emitter, Expr, HashSet, IntLocal, IntTy, LENGTH_MAX, Range, Result, SAFE,
    Scalar, Scopes, Stmt, literal, strip,
};

struct Counted<'a> {
    counter: &'a str,
    start: i64,
    length: &'a Expr,
    input: &'a str,
    body: &'a [Stmt],
}

/// A fresh non-negative counter stepping by one up to a single sequence's length.
fn counted(stmt: &Stmt) -> Option<Counted<'_>> {
    let Stmt::For {
        init,
        test:
            Some(Expr::Binary {
                op: Binary::Lt,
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
    let start = literal(value)?;
    if name != counter
        || !labels.is_empty()
        || !(0..=LENGTH_MAX).contains(&start)
        || literal(step) != Some(1)
        || !matches!(strip(left), Expr::Variable { name } if name == counter)
    {
        return None;
    }
    let length = strip(right);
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
        length,
        input,
        body,
    })
}

impl Counted<'_> {
    fn valid_index(&self, input: &Expr, index: &Expr) -> bool {
        let counter =
            |index| matches!(strip(index), Expr::Variable { name } if name == self.counter);
        matches!(input, Expr::Variable { name } if name == self.input)
            && (counter(index)
                || matches!(strip(index),
                Expr::Binary { op: Binary::Sub, left, right } if counter(left)
                    && literal(right).is_some_and(|offset| (0..=self.start).contains(&offset))))
    }

    // Restrict the proof to scalar expressions without writes, calls to user
    // code or new scopes. In particular no closure can invalidate the test.
    fn simple(&self, expr: &Expr, reads: &mut Vec<usize>) -> bool {
        let mut check = |expr| self.simple(expr, reads);
        match expr {
            Expr::Variable { .. } | Expr::Literal { .. } | Expr::NonFinite { .. } => true,
            Expr::Group { value }
            | Expr::Unary { value, .. }
            | Expr::Math { value, .. }
            | Expr::Unwrap { value } => check(value),
            Expr::MathCall { args, .. } | Expr::Extremum { args, .. } => args.iter().all(check),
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

impl Emitter<'_> {
    /// Sum a pure integer term for each index. Only a zero initializer immediately
    /// followed by this loop qualifies, with no other use of the running total.
    /// The fallback adds in the original order if precision could be lost.
    pub(in super::super) fn integer_sum(
        &self,
        previous: &Stmt,
        stmt: &Stmt,
        outer: &Scopes,
        depth: usize,
    ) -> Result<bool> {
        let Stmt::Let {
            name: sum,
            mutable: true,
            ty: Scalar::F64,
            value,
            ..
        } = previous
        else {
            return Ok(false);
        };
        if literal(value) != Some(0) || outer.int(sum).is_some() || outer.get(sum).is_none() {
            return Ok(false);
        }
        let Some(loop_) = counted(stmt) else {
            return Ok(false);
        };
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
        if name != sum
            || sum == loop_.counter
            || sum == loop_.input
            || !loop_.unchanged(loop_.body, &mut Vec::new())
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
        let bound = length.operand_as(IntTy::I64);
        let index = if used.contains(loop_.counter) {
            &index
        } else {
            "_"
        };
        let target = self.emitted_name(sum, outer);
        let items = self.fresh_local_name("__tsr_terms", &scope);
        let start = loop_.start;
        self.line(depth, "{");
        self.line(
            depth + 1,
            &format!("let {items} = ({start}_i64..{bound}).map(|{index}| {{"),
        );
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
}
