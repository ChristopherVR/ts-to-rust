//! Integer arithmetic for numbers proved integral.
//!
//! A JavaScript number is an `f64`, and the generated code keeps it one by default. Where the
//! compiler can prove that a value is always an integer within a known range, it computes with
//! Rust integers instead and converts to `f64` only where the value leaves that arithmetic:
//!
//! - the results of `&`, `|`, `^`, `<<`, `>>`, `>>>` and `~` (int32 or uint32), typed array and
//!   byte reads, and `.length`;
//! - `+`, `-`, `*` and `%` of such values, `Math.min`/`Math.max` and conditionals, as long as
//!   every possible result is an integer of magnitude at most 2^53 (where `f64` arithmetic is
//!   exact, so the integer result is the double JavaScript computes) and never `-0`;
//! - number locals whose every assignment is such a value ([`plan`]). A counter of a `for`
//!   loop is bounded by its condition (`i < items.length`), so its increments stay in range.
//!
//! Anything not proved stays `f64`, so the output is bit-for-bit what JavaScript computes.

use super::{Emitter, Result, Scopes, UNWRAP_MESSAGE, invalid};
use crate::ir::{Assign, Binary, Expr, Extremum, Math, MathCall, Scalar, Stmt, Target, Unary};
use std::collections::{HashMap, HashSet};

mod loops;

/// Doubles represent every integer of magnitude at most 2^53 exactly.
const SAFE: i128 = 1 << 53;

/// The most elements an array, string or typed array is assumed to hold: 2^48 (256 TiB of
/// bytes, beyond any machine's address space), so counters bounded by a length stay far below
/// 2^53.
const LENGTH_MAX: i64 = 1 << 48;

/// The Rust integer type a value is computed in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum IntTy {
    I32,
    U32,
    I64,
}

impl IntTy {
    fn rust(self) -> &'static str {
        match self {
            Self::I32 => "i32",
            Self::U32 => "u32",
            Self::I64 => "i64",
        }
    }

    /// The narrowest type holding every value of `range`.
    fn fitting(range: Range) -> Self {
        if range.within(INT32) {
            Self::I32
        } else if range.within(UINT32) {
            Self::U32
        } else {
            Self::I64
        }
    }

    fn holds(self, range: Range) -> bool {
        match self {
            Self::I32 => range.within(INT32),
            Self::U32 => range.within(UINT32),
            Self::I64 => true,
        }
    }
}

/// The values an integer expression can take: `lo..=hi`, within ±2^53.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Range {
    lo: i64,
    hi: i64,
}

const INT32: Range = Range {
    lo: i32::MIN as i64,
    hi: i32::MAX as i64,
};
const UINT32: Range = Range {
    lo: 0,
    hi: u32::MAX as i64,
};
const BYTE: Range = Range { lo: 0, hi: 255 };

impl Range {
    fn checked(lo: i128, hi: i128) -> Option<Self> {
        (lo <= hi && lo >= -SAFE && hi <= SAFE).then_some(Self {
            lo: lo as i64,
            hi: hi as i64,
        })
    }

    fn point(value: i64) -> Self {
        Self {
            lo: value,
            hi: value,
        }
    }

    fn join(self, other: Self) -> Self {
        Self {
            lo: self.lo.min(other.lo),
            hi: self.hi.max(other.hi),
        }
    }

    fn within(self, other: Self) -> bool {
        self.lo >= other.lo && self.hi <= other.hi
    }
}

/// A number local held as a Rust integer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct IntLocal {
    ty: IntTy,
    range: Range,
}

impl IntLocal {
    pub(super) fn rust(self) -> &'static str {
        self.ty.rust()
    }
}

/// Whether an expression is an integer, and in which range.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Eval {
    Int(Range),
    Not,
    /// Depends on a local whose range is not known yet (while planning).
    Pending,
}

/// What ranges names and typed arrays have.
trait Env {
    fn local(&self, name: &str) -> Eval;
    fn in_bounds(&self, _expr: &Expr) -> bool {
        false
    }
    /// The values the elements of the typed array `input` can take.
    fn elements(&self, input: &Expr) -> Range;
}

pub(super) fn strip(mut expr: &Expr) -> &Expr {
    while let Expr::Group { value } = expr {
        expr = value;
    }
    expr
}

/// A number literal that is an integer within ±2^53 (and not `-0`).
fn literal(expr: &Expr) -> Option<i64> {
    if let Expr::Unary {
        op: Unary::Neg,
        value,
    } = strip(expr)
    {
        // `-0` is not an integer here.
        return literal(value)
            .filter(|value| *value != 0)
            .map(|value| -value);
    }
    let Expr::Literal { ty, value } = strip(expr) else {
        return None;
    };
    if *ty != Scalar::F64 {
        return None;
    }
    let number = value.parse::<f64>().ok()?;
    (number.is_finite()
        && number.fract() == 0.0
        && !(number == 0.0 && number.is_sign_negative())
        && number.abs() <= SAFE as f64)
        .then_some(number as i64)
}

/// The shift count of a literal right operand: ToUint32(value) & 31.
fn shift_count(expr: &Expr) -> Option<u32> {
    let Expr::Literal { ty, value } = strip(expr) else {
        return None;
    };
    if *ty != Scalar::F64 {
        return None;
    }
    let number = value.parse::<f64>().ok()?;
    if !number.is_finite() {
        return Some(0);
    }
    Some((number.trunc().rem_euclid(4_294_967_296.0) as u64 & 31) as u32)
}

/// A typed array or byte read the integer path handles: of a local or module constant.
fn element_read(expr: &Expr) -> Option<(&Expr, &Expr, bool)> {
    let Expr::Unwrap { value } = strip(expr) else {
        return None;
    };
    indexed(value)
}

fn indexed(value: &Expr) -> Option<(&Expr, &Expr, bool)> {
    match value {
        Expr::TypedAt {
            input,
            index,
            float: false,
        } if matches!(&**input, Expr::Variable { .. }) => Some((input, index, false)),
        Expr::ByteAt {
            input,
            index,
            relative: false,
        } if matches!(&**input, Expr::Variable { .. }) => Some((input, index, true)),
        _ => None,
    }
}

/// Dividing an exact integer by a power of two is exact in binary64. An arithmetic
/// right shift rounds down, including for negative values.
fn floor_shift(value: &Expr) -> Option<(&Expr, u32)> {
    let Expr::Binary {
        op: Binary::Div,
        left,
        right,
    } = strip(value)
    else {
        return None;
    };
    let n = u64::try_from(literal(right)?).ok()?;
    (n > 1 && n.is_power_of_two()).then(|| (&**left, n.trailing_zeros()))
}

fn combine(left: Eval, right: Eval, op: impl FnOnce(Range, Range) -> Option<Range>) -> Eval {
    match (left, right) {
        (Eval::Pending, _) | (_, Eval::Pending) => Eval::Pending,
        (Eval::Int(left), Eval::Int(right)) => op(left, right).map_or(Eval::Not, Eval::Int),
        _ => Eval::Not,
    }
}

/// The int32 an operand of a bitwise operator converts to (ToInt32).
fn int32_view(expr: &Expr, env: &dyn Env) -> Eval {
    match range(expr, env) {
        Eval::Int(range) if range.within(INT32) => Eval::Int(range),
        Eval::Pending => Eval::Pending,
        _ => Eval::Int(INT32),
    }
}

/// The uint32 the left operand of `>>>` converts to (ToUint32).
fn uint32_view(expr: &Expr, env: &dyn Env) -> Eval {
    match range(expr, env) {
        Eval::Int(range) if range.within(UINT32) => Eval::Int(range),
        Eval::Pending => Eval::Pending,
        _ => Eval::Int(UINT32),
    }
}

/// All ones up to the highest bit of `value` (non-negative).
fn mask(value: i64) -> i64 {
    if value <= 0 {
        0
    } else {
        (1_i64 << (64 - value.leading_zeros())) - 1
    }
}

fn bitwise(op: Binary, left: &Expr, right: &Expr, env: &dyn Env) -> Eval {
    if op == Binary::UShr {
        let value = uint32_view(left, env);
        return combine(value, int32_view(right, env), |value, _| {
            Some(match shift_count(right) {
                Some(count) => Range {
                    lo: value.lo >> count,
                    hi: value.hi >> count,
                },
                None => Range {
                    lo: 0,
                    hi: value.hi,
                },
            })
        });
    }
    combine(int32_view(left, env), int32_view(right, env), |a, b| {
        Some(match op {
            Binary::BitAnd => match (a.lo >= 0, b.lo >= 0) {
                (true, true) => Range {
                    lo: 0,
                    hi: a.hi.min(b.hi),
                },
                (true, false) => Range { lo: 0, hi: a.hi },
                (false, true) => Range { lo: 0, hi: b.hi },
                (false, false) => INT32,
            },
            Binary::BitOr | Binary::BitXor if a.lo >= 0 && b.lo >= 0 => Range {
                lo: 0,
                hi: mask(a.hi.max(b.hi)),
            },
            Binary::Shl => match shift_count(right) {
                Some(count) if a.lo >= 0 && (a.hi << count) <= INT32.hi => Range {
                    lo: a.lo << count,
                    hi: a.hi << count,
                },
                _ => INT32,
            },
            Binary::Shr => match shift_count(right) {
                Some(count) => Range {
                    lo: a.lo >> count,
                    hi: a.hi >> count,
                },
                None if a.lo >= 0 => Range { lo: 0, hi: a.hi },
                None => INT32,
            },
            _ => INT32,
        })
    })
}

/// Whether `expr` is an integer in some range, given the ranges of locals and typed arrays.
fn range(expr: &Expr, env: &dyn Env) -> Eval {
    if let Some(value) = literal(expr) {
        return Eval::Int(Range::point(value));
    }
    if let Some((input, _, bytes)) = element_read(expr) {
        return Eval::Int(if bytes { BYTE } else { env.elements(input) });
    }
    match strip(expr) {
        Expr::Variable { name } | Expr::Move { name } => env.local(name),
        expr @ Expr::TextCharCodeAt { .. } if env.in_bounds(expr) => {
            Eval::Int(Range { lo: 0, hi: 65535 })
        }
        Expr::DataViewRead {
            width: 1 | 2 | 4,
            signed,
            float: false,
            bigint: false,
            ..
        } => Eval::Int(if *signed { INT32 } else { UINT32 }),
        Expr::MathCall {
            name: MathCall::Imul,
            args,
        } if args.len() == 2 => Eval::Int(INT32),
        Expr::Math {
            name: Math::Clz32, ..
        } => Eval::Int(Range { lo: 0, hi: 32 }),
        Expr::Math {
            name: Math::Abs,
            value,
        } => match range(value, env) {
            Eval::Int(r) => Eval::Int(Range {
                lo: 0,
                hi: r.lo.abs().max(r.hi.abs()),
            }),
            other => other,
        },
        Expr::Math {
            name: Math::Floor,
            value,
        } => {
            let Some((input, shift)) = floor_shift(value) else {
                return Eval::Not;
            };
            match range(input, env) {
                Eval::Int(r) => Eval::Int(Range {
                    lo: r.lo >> shift,
                    hi: r.hi >> shift,
                }),
                other => other,
            }
        }
        Expr::ByteFallback { left, right } => {
            let (Some((input, index, bytes)), Some(default)) = (indexed(left), literal(right))
            else {
                return Eval::Not;
            };
            let elements = if bytes { BYTE } else { env.elements(input) };
            Eval::Int(if env.in_bounds(index) {
                elements
            } else {
                elements.join(Range::point(default))
            })
        }
        Expr::Unary {
            op: Unary::BitNot,
            value,
        } => match int32_view(value, env) {
            Eval::Int(range) => Eval::Int(Range {
                lo: !range.hi,
                hi: !range.lo,
            }),
            other => other,
        },
        Expr::Binary { op, left, right } if op.is_bitwise() => bitwise(*op, left, right, env),
        Expr::Binary { op, left, right } => {
            let (a, b) = (range(left, env), range(right, env));
            match op {
                Binary::Add => combine(a, b, |a, b| {
                    Range::checked(
                        i128::from(a.lo) + i128::from(b.lo),
                        i128::from(a.hi) + i128::from(b.hi),
                    )
                }),
                Binary::Sub => combine(a, b, |a, b| {
                    Range::checked(
                        i128::from(a.lo) - i128::from(b.hi),
                        i128::from(a.hi) - i128::from(b.lo),
                    )
                }),
                // A negative factor times zero would lose the sign of -0.
                Binary::Mul if literal(left) != Some(0) && literal(right) != Some(0) => {
                    combine(a, b, |a, b| {
                        let zero = |r: Range| r.lo <= 0 && r.hi >= 0;
                        if (a.lo < 0 && zero(b)) || (b.lo < 0 && zero(a)) {
                            return None;
                        }
                        let products = [a.lo, a.hi]
                            .map(|x| [b.lo, b.hi].map(|y| i128::from(x) * i128::from(y)));
                        let values = products.into_iter().flatten();
                        Range::checked(values.clone().min()?, values.max()?)
                    })
                }
                // A non-negative dividend and a divisor of at least 2: `%` of integers is exact.
                Binary::Rem => combine(a, b, |a, b| {
                    (a.lo >= 0 && b.lo >= 2).then(|| Range {
                        lo: 0,
                        hi: a.hi.min(b.hi - 1),
                    })
                }),
                _ => Eval::Not,
            }
        }
        Expr::Extremum { op, args } if !args.is_empty() => {
            let mut result = range(&args[0], env);
            for arg in &args[1..] {
                result = combine(result, range(arg, env), |a, b| {
                    Some(match op {
                        Extremum::Min => Range {
                            lo: a.lo.min(b.lo),
                            hi: a.hi.min(b.hi),
                        },
                        Extremum::Max => Range {
                            lo: a.lo.max(b.lo),
                            hi: a.hi.max(b.hi),
                        },
                    })
                });
            }
            result
        }
        Expr::Conditional { yes, no, .. } => {
            combine(range(yes, env), range(no, env), |a, b| Some(a.join(b)))
        }
        Expr::ArrayLength { input } | Expr::TextLength { input }
            if matches!(&**input, Expr::Variable { .. } | Expr::Load { .. }) =>
        {
            Eval::Int(Range {
                lo: 0,
                hi: LENGTH_MAX,
            })
        }
        Expr::ByteLength { input } if matches!(&**input, Expr::Variable { .. }) => {
            Eval::Int(Range {
                lo: 0,
                hi: LENGTH_MAX,
            })
        }
        _ => Eval::Not,
    }
}

// ---------------------------------------------------------------------------------------------
// Planning: which number locals of a function body are integers.

/// How an assignment changes a local.
enum Write<'a> {
    /// `x = value` (and the initializer).
    Set(&'a Expr),
    /// `x op= value`.
    Compound(Binary, &'a Expr),
    /// The update `x += step` (or `-=`) of a `for` loop whose condition bounds `x` and whose
    /// body and condition do not change it: the update runs only after an iteration the
    /// condition admitted.
    Counter {
        step: i64,
        bound: &'a Expr,
        /// `x + offset < bound` (`<=` when inclusive) for an increasing counter; `x > bound`
        /// (`>=`) for a decreasing one.
        offset: i64,
        inclusive: bool,
    },
}

/// A binding of a local in the planned body: the address of the statement (or of the name,
/// for loop and catch bindings) that declares it. Two declarations of one name (`i` in two
/// loops) are two bindings, planned separately.
type Binding = usize;

/// The bindings in scope where a write happens, innermost last.
type Visible<'a> = Vec<(&'a str, Binding)>;

fn resolve(visible: &[(&str, Binding)], name: &str) -> Option<Binding> {
    visible
        .iter()
        .rev()
        .find(|(bound, _)| *bound == name)
        .map(|(_, binding)| *binding)
}

#[derive(Default)]
struct Collected<'a> {
    /// Addresses of charCodeAt calls and array subscripts proved in bounds.
    bounded_reads: HashSet<usize>,
    /// Reads at the start of a while loop that still need a nonnegative index.
    leading_reads: HashMap<Binding, Vec<usize>>,
    /// Every binding of the body: its name, and whether it is a number `let`.
    bindings: HashMap<Binding, (&'a str, bool)>,
    /// Writes to bindings, with the bindings their values can read.
    writes: Vec<(Binding, Write<'a>, Visible<'a>)>,
    /// The `for` updates recognized as bounded counters, by address.
    counters: HashSet<usize>,
    /// Bindings changed where the plan cannot follow (inside expressions, other statements).
    opaque: HashSet<Binding>,
    /// The scopes the emitter opens (blocks, loops, branches), as frames of bindings.
    frames: Vec<Visible<'a>>,
    /// Updates of `while` counters found before their loop body is walked, by address.
    pending: HashMap<usize, (&'a str, Write<'a>)>,
}

impl<'a> Collected<'a> {
    fn visible(&self) -> Visible<'a> {
        self.frames.iter().flatten().copied().collect()
    }

    fn lookup(&self, name: &str) -> Option<Binding> {
        self.frames
            .iter()
            .rev()
            .find_map(|frame| resolve(frame, name))
    }

    fn bind(&mut self, name: &'a str, binding: Binding, number: bool) {
        self.bindings.insert(binding, (name, number));
        if self.frames.is_empty() {
            self.frames.push(Vec::new());
        }
        self.frames
            .last_mut()
            .expect("a frame was pushed")
            .push((name, binding));
    }

    fn write(&mut self, name: &str, write: Write<'a>) {
        if let Some(binding) = self.lookup(name) {
            let visible = self.visible();
            self.writes.push((binding, write, visible));
        }
    }

    fn changed(&mut self, names: HashSet<&str>) {
        for name in names {
            if let Some(binding) = self.lookup(name) {
                self.opaque.insert(binding);
            }
        }
    }

    fn expression(&mut self, expr: &'a Expr) {
        self.changed(crate::effects::expression_opaque(expr));
        // The own locals of a closure or callback are planned too, in its scope.
        for (params, body) in crate::effects::expression_bodies(expr) {
            self.nested_body(&params, body);
        }
    }

    fn nested_body(&mut self, params: &[&'a str], body: &'a [Stmt]) {
        self.frames.push(Vec::new());
        for &param in params {
            self.bind(
                param,
                std::ptr::from_ref(param).cast::<u8>() as usize,
                false,
            );
        }
        self.block(body);
        self.frames.pop();
    }

    fn block(&mut self, body: &'a [Stmt]) {
        self.frames.push(Vec::new());
        self.statements(body);
        self.frames.pop();
    }

    fn statements(&mut self, body: &'a [Stmt]) {
        for statement in body {
            self.statement(statement);
        }
    }

    fn statement(&mut self, statement: &'a Stmt) {
        let address = std::ptr::from_ref(statement) as usize;
        if let Some((name, write)) = self.pending.remove(&address) {
            self.write(name, write);
            self.counters.insert(address);
            return;
        }
        match statement {
            Stmt::Let {
                name, ty, value, ..
            } => {
                // The value reads the bindings in scope before this one.
                self.expression(value);
                let visible = self.visible();
                self.bind(name, address, *ty == Scalar::F64);
                self.writes.push((address, Write::Set(value), visible));
            }
            Stmt::Assign { name, op, value } => {
                self.expression(value);
                let write = match op.binary() {
                    None => match strip(value) {
                        // `x = x op y` is the compound assignment.
                        Expr::Binary { op, left, right } if matches!(strip(left), Expr::Variable { name: read } if read == name) => {
                            Write::Compound(*op, right)
                        }
                        _ => Write::Set(value),
                    },
                    Some(binary) => Write::Compound(binary, value),
                };
                self.write(name, write);
            }
            Stmt::Declare { name, ty } => self.bind(name, address, *ty == Scalar::F64),
            Stmt::If { test, yes, no } => {
                self.expression(test);
                self.block(yes);
                if let Some(no) = no {
                    self.block(no);
                }
            }
            Stmt::While { test, body, .. } => {
                self.expression(test);
                if let Some((name, reads)) = loops::leading_reads(test, body)
                    && let Some(binding) = self.lookup(name)
                {
                    self.leading_reads.entry(binding).or_default().extend(reads);
                }
                // `while (i >= 0) { ...; i--; }`: a counter the loop's test bounds, changed by
                // one top-level update and nowhere else in the loop, is a bounded counter.
                for (index, update) in body.iter().enumerate() {
                    if let Stmt::Assign { name, op, value } = update
                        && let Some(write) = counter(name, *op, value, test)
                        && !crate::effects::assigned_names(&body[..index]).contains(name.as_str())
                        && !crate::effects::assigned_names(&body[index + 1..])
                            .contains(name.as_str())
                        && !crate::effects::expression_assigned(test).contains(name.as_str())
                    {
                        self.pending
                            .insert(std::ptr::from_ref(update) as usize, (name.as_str(), write));
                        break;
                    }
                }
                self.block(body);
            }
            Stmt::For {
                init,
                test,
                update,
                body,
                ..
            } => {
                loops::collect_bounded_reads(statement, &mut self.bounded_reads);
                self.frames.push(Vec::new());
                self.statements(init);
                if let Some(test) = test {
                    self.expression(test);
                }
                self.block(body);
                if let ([Stmt::Assign { name, op, value }], Some(test)) = (update.as_slice(), test)
                    && let Some(write) = counter(name, *op, value, test)
                    && !crate::effects::assigned_names(body).contains(name.as_str())
                    && !crate::effects::expression_assigned(test).contains(name.as_str())
                {
                    self.write(name, write);
                    self.counters
                        .insert(std::ptr::from_ref(&update[0]) as usize);
                } else {
                    self.statements(update);
                }
                self.frames.pop();
            }
            Stmt::ForOf {
                name, input, body, ..
            } => {
                self.expression(input);
                self.frames.push(Vec::new());
                self.bind(name, std::ptr::from_ref(name) as usize, false);
                self.block(body);
                self.frames.pop();
            }
            Stmt::ForOfMap {
                key,
                value,
                input,
                body,
                ..
            } => {
                self.expression(input);
                self.frames.push(Vec::new());
                for name in [key, value].into_iter().flatten() {
                    self.bind(name, std::ptr::from_ref(name) as usize, false);
                }
                self.block(body);
                self.frames.pop();
            }
            Stmt::GenStep { name, .. } => self.bind(name, address, false),
            Stmt::Try {
                body,
                handler,
                finally,
                ..
            } => {
                self.block(body);
                if let Some(handler) = handler {
                    self.frames.push(Vec::new());
                    if let Some(name) = &handler.name {
                        self.bind(name, std::ptr::from_ref(name) as usize, false);
                    }
                    self.block(&handler.body);
                    self.frames.pop();
                }
                if let Some(finally) = finally {
                    self.block(finally);
                }
            }
            Stmt::Return { value } | Stmt::Expr { value } => self.expression(value),
            Stmt::ForEach {
                input, callback, ..
            } => {
                self.expression(input);
                self.changed(crate::effects::used_names(&callback.body));
                let params: Vec<&str> = [
                    &callback.accumulator,
                    &callback.element,
                    &callback.index,
                    &callback.other,
                ]
                .into_iter()
                .flatten()
                .map(String::as_str)
                .collect();
                self.nested_body(&params, &callback.body);
            }
            Stmt::Labeled { body, .. } => self.statements(body),
            Stmt::Break
            | Stmt::Continue
            | Stmt::BreakTo { .. }
            | Stmt::ContinueTo { .. }
            | Stmt::Unreachable { .. } => {}
            other => {
                self.changed(crate::effects::assigned_names(std::slice::from_ref(other)));
                self.changed(crate::effects::nested_names(std::slice::from_ref(other)));
            }
        }
    }
}

/// The update of a `for` loop as a bounded counter, when its condition bounds it.
fn counter<'a>(name: &str, op: Assign, value: &Expr, test: &'a Expr) -> Option<Write<'a>> {
    let step = literal(value)?;
    let step = match op {
        Assign::Add => step,
        Assign::Sub => -step,
        _ => return None,
    };
    if step == 0 {
        return None;
    }
    let Expr::Binary { op, left, right } = strip(test) else {
        return None;
    };
    // Normalize to `counter (op) bound`.
    let (op, left, right) = match op {
        Binary::Lt | Binary::Le | Binary::Gt | Binary::Ge
            if is_name(left, name) || offset_of(left, name).is_some() =>
        {
            (*op, &**left, &**right)
        }
        Binary::Lt => (Binary::Gt, &**right, &**left),
        Binary::Le => (Binary::Ge, &**right, &**left),
        Binary::Gt => (Binary::Lt, &**right, &**left),
        Binary::Ge => (Binary::Le, &**right, &**left),
        _ => return None,
    };
    let offset = if is_name(left, name) {
        0
    } else {
        offset_of(left, name)?
    };
    match op {
        Binary::Lt | Binary::Le if step > 0 => Some(Write::Counter {
            step,
            bound: right,
            offset,
            inclusive: op == Binary::Le,
        }),
        Binary::Gt | Binary::Ge if step < 0 && offset == 0 => Some(Write::Counter {
            step,
            bound: right,
            offset,
            inclusive: op == Binary::Ge,
        }),
        _ => None,
    }
}

/// Whether a loop whose body assigns `assigned` leaves this whole number as it is, where `quiet`
/// says that it leaves what objects share as it is.
fn still(
    expr: &Expr,
    assigned: &HashSet<&str>,
    scope: &Scopes,
    quiet: impl Fn() -> bool + Copy,
) -> bool {
    let kept = |name: &String| {
        scope
            .get(name)
            .is_some_and(|local| !local.mutable && !assigned.contains(name.as_str()))
    };
    match strip(expr) {
        number if literal(number).is_some() => true,
        Expr::Variable { name } => scope.get(name).is_some() && !assigned.contains(name.as_str()),
        Expr::Binary {
            op: Binary::Add | Binary::Sub | Binary::Mul,
            left,
            right,
        } => still(left, assigned, scope, quiet) && still(right, assigned, scope, quiet),
        Expr::ByteLength { input } | Expr::ArrayLength { input } | Expr::TextLength { input } => {
            match &**input {
                Expr::Variable { name } => {
                    kept(name) && scope.get(name).is_some_and(|local| !local.ty.is_class())
                }
                Expr::Load {
                    target: Target::Field { object, field },
                } => {
                    field == "items"
                        && matches!(&**object, Expr::Variable { name } if kept(name))
                        && quiet()
                }
                _ => false,
            }
        }
        _ => false,
    }
}

fn is_name(expr: &Expr, name: &str) -> bool {
    matches!(strip(expr), Expr::Variable { name: read } if read == name)
}

/// `name + k` with a literal `k >= 0`.
fn offset_of(expr: &Expr, name: &str) -> Option<i64> {
    let Expr::Binary {
        op: Binary::Add,
        left,
        right,
    } = strip(expr)
    else {
        return None;
    };
    let offset = literal(right).filter(|offset| *offset >= 0)?;
    is_name(left, name).then_some(offset)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Unknown,
    Known(Range, usize),
    Out,
}

struct PlanEnv<'p, 'a> {
    bounded_reads: &'p HashSet<usize>,
    states: &'p HashMap<Binding, State>,
    /// The bindings the evaluated expression can read.
    visible: &'p [(&'a str, Binding)],
}

impl Env for PlanEnv<'_, '_> {
    fn in_bounds(&self, expr: &Expr) -> bool {
        self.bounded_reads
            .contains(&(std::ptr::from_ref(expr) as usize))
    }
    fn local(&self, name: &str) -> Eval {
        match resolve(self.visible, name).and_then(|binding| self.states.get(&binding)) {
            Some(State::Known(range, _)) => Eval::Int(*range),
            Some(State::Unknown) => Eval::Pending,
            Some(State::Out) | None => Eval::Not,
        }
    }

    fn elements(&self, _: &Expr) -> Range {
        // Any integer element type; the emitter knows the exact one.
        INT32.join(UINT32)
    }
}

/// How often a local's range may grow before it is given up (a sum growing every iteration).
const GROWTH: usize = 6;

/// The range of `current op operand`, with the operand's range (the name `" "`).
fn compound(op: Binary, current: Eval, operand: Eval, env: &dyn Env) -> Eval {
    let combined = Expr::Binary {
        op,
        left: Box::new(Expr::Variable {
            name: String::new(),
        }),
        right: Box::new(Expr::Variable {
            name: " ".to_owned(),
        }),
    };
    range(
        &combined,
        &Operands {
            outer: env,
            current,
            operand,
        },
    )
}

/// An environment where `""` is a compound assignment's target and `" "` its operand.
struct Operands<'e> {
    outer: &'e dyn Env,
    current: Eval,
    operand: Eval,
}

impl Env for Operands<'_> {
    fn local(&self, name: &str) -> Eval {
        match name {
            "" => self.current,
            " " => self.operand,
            _ => self.outer.local(name),
        }
    }

    fn elements(&self, input: &Expr) -> Range {
        self.outer.elements(input)
    }
}

fn written(write: &Write<'_>, current: Range, env: &dyn Env) -> Eval {
    match write {
        Write::Set(value) => range(value, env),
        Write::Compound(op, value) => compound(*op, Eval::Int(current), range(value, env), env),
        Write::Counter {
            step,
            bound,
            offset,
            inclusive,
        } => match range(bound, env) {
            Eval::Int(bound) => {
                let slack = i128::from(!*inclusive);
                let (lo, hi) = if *step > 0 {
                    let last = i128::from(bound.hi) - i128::from(*offset) - slack;
                    (i128::from(current.lo), last)
                } else {
                    let first = i128::from(bound.lo) + slack;
                    (first, i128::from(current.hi))
                };
                if lo > hi {
                    // The condition never admits an iteration: the update never runs.
                    return Eval::Int(current);
                }
                Range::checked(lo + i128::from(*step), hi + i128::from(*step))
                    .map_or(Eval::Not, Eval::Int)
            }
            other => other,
        },
    }
}

/// The plan for a function body: its integer locals by binding (the address of their `let`),
/// and the addresses of the `for` updates of bounded counters (whose results the plan's
/// ranges already cover). `outer` names bindings already in scope (parameters): a local
/// sharing a name with one is left alone, as are locals used inside closures and callbacks.
#[derive(Default)]
pub(super) struct Plan {
    bounded_reads: HashSet<usize>,
    locals: HashMap<Binding, IntLocal>,
    counters: HashSet<usize>,
}

pub(super) fn plan(body: &[Stmt], outer: impl Fn(&str) -> bool) -> Plan {
    let mut collected = Collected::default();
    collected.block(body);
    let mut states: HashMap<Binding, State> = collected
        .bindings
        .iter()
        .filter(|(binding, (name, number))| {
            *number && !collected.opaque.contains(*binding) && !outer(name)
        })
        .map(|(binding, _)| (*binding, State::Unknown))
        .collect();
    // Group each binding's writes once. A pass then visits each relevant
    // write once instead of rescanning the entire function for every local.
    let mut writes: Vec<_> = collected
        .writes
        .iter()
        .filter(|(binding, ..)| states.contains_key(binding))
        .collect();
    writes.sort_by_key(|(binding, ..)| *binding);
    // The counter may be shared by several loops. Every assignment must
    // start it at a nonnegative integer or move it forward by an integer.
    // Opaque writes and captures have already been excluded from states.
    if !collected.leading_reads.is_empty() {
        for group in writes.chunk_by(|a, b| a.0 == b.0) {
            if let Some(reads) = collected.leading_reads.remove(&group[0].0)
                && group
                    .iter()
                    .any(|(_, write, _)| matches!(write, Write::Set(_)))
                && group.iter().all(|(_, write, _)| match write {
                    Write::Set(value) => literal(value).is_some_and(|n| n >= 0),
                    Write::Counter { step, .. } => *step > 0,
                    Write::Compound(..) => false,
                })
            {
                collected.bounded_reads.extend(reads);
            }
        }
    }
    let mut stable = false;
    for _ in 0..64 {
        let mut changed = false;
        for group in writes.chunk_by(|a, b| a.0 == b.0) {
            let binding = group[0].0;
            let state = states[&binding];
            if state == State::Out {
                continue;
            }
            let current = match state {
                State::Known(range, _) => Some(range),
                _ => None,
            };
            let mut joined: Option<Range> = None;
            let mut out = false;
            for (_, write, visible) in group {
                let env = PlanEnv {
                    bounded_reads: &collected.bounded_reads,
                    states: &states,
                    visible,
                };
                // A compound update needs the value it starts from.
                let eval = match (write, current) {
                    (Write::Set(_), _) | (_, Some(_)) => {
                        written(write, current.unwrap_or(Range::point(0)), &env)
                    }
                    _ => Eval::Pending,
                };
                match eval {
                    Eval::Int(range) => joined = Some(joined.map_or(range, |r| r.join(range))),
                    Eval::Pending => {}
                    Eval::Not => {
                        out = true;
                        break;
                    }
                }
            }
            let next = if out {
                State::Out
            } else {
                match (state, joined) {
                    (_, None) => state,
                    (State::Known(range, growth), Some(new)) => {
                        let grown = range.join(new);
                        if grown == range {
                            state
                        } else if growth >= GROWTH {
                            State::Out
                        } else {
                            State::Known(grown, growth + 1)
                        }
                    }
                    (_, Some(new)) => State::Known(new, 0),
                }
            };
            if next != state {
                states.insert(binding, next);
                changed = true;
            }
        }
        if !changed {
            stable = true;
            break;
        }
    }
    let locals = states
        .into_iter()
        .filter_map(|(binding, state)| match state {
            State::Known(range, _) if stable => Some((
                binding,
                IntLocal {
                    ty: IntTy::fitting(range),
                    range,
                },
            )),
            _ => None,
        })
        .collect();
    Plan {
        bounded_reads: collected.bounded_reads,
        locals,
        counters: collected.counters,
    }
}

// ---------------------------------------------------------------------------------------------
// Emission.

/// An integer expression rendered as Rust.
pub(super) struct Int {
    ty: IntTy,
    range: Range,
    rust: String,
    /// The value of a literal, rendered in whatever type it is used as.
    literal: Option<i64>,
    /// `rust` needs no parentheses as an operand.
    atomic: bool,
}

impl Int {
    fn new(ty: IntTy, range: Range, rust: String, atomic: bool) -> Self {
        Self {
            ty,
            range,
            rust,
            literal: None,
            atomic,
        }
    }

    fn operand(&self) -> String {
        if self.atomic {
            self.rust.clone()
        } else {
            format!("({})", self.rust)
        }
    }

    /// The value as `ty`, which must hold it (or, for a bitwise operand, wrap it as ToInt32 or
    /// ToUint32 do).
    fn as_ty(&self, ty: IntTy) -> String {
        if let Some(value) = self.literal {
            let value = match ty {
                IntTy::I32 => i64::from(value as i32),
                IntTy::U32 => i64::from(value as u32),
                IntTy::I64 => value,
            };
            return format!("{value}_{}", ty.rust());
        }
        match (self.ty, ty) {
            (from, to) if from == to => self.rust.clone(),
            (IntTy::I32 | IntTy::U32, IntTy::I64) => format!("i64::from({})", unparen(&self.rust)),
            (_, to) => format!("{} as {}", self.operand(), to.rust()),
        }
    }

    /// `as_ty` usable as an operand.
    fn operand_as(&self, ty: IntTy) -> String {
        let rust = self.as_ty(ty);
        if self.literal.is_some() && !rust.starts_with('-') {
            return rust;
        }
        if (self.ty == ty && self.atomic) || (self.ty != ty && rust.starts_with("i64::from(")) {
            rust
        } else {
            format!("({rust})")
        }
    }

    /// The value as a JavaScript number.
    fn to_f64(&self) -> (String, bool) {
        if let Some(value) = self.literal {
            return (format!("{value}_f64"), true);
        }
        match self.ty {
            IntTy::I32 | IntTy::U32 => (format!("f64::from({})", unparen(&self.rust)), true),
            IntTy::I64 => (format!("{} as f64", self.operand()), false),
        }
    }
}

struct ScopeEnv<'e, 'm> {
    emitter: &'e Emitter<'m>,
    scope: &'e Scopes,
}

impl Env for ScopeEnv<'_, '_> {
    fn in_bounds(&self, expr: &Expr) -> bool {
        self.emitter
            .int_plan
            .borrow()
            .bounded_reads
            .contains(&(std::ptr::from_ref(expr) as usize))
    }
    fn local(&self, name: &str) -> Eval {
        self.scope
            .int(name)
            .map_or(Eval::Not, |local| Eval::Int(local.range))
    }

    fn elements(&self, input: &Expr) -> Range {
        use crate::types::Typed;
        match self
            .emitter
            .expression_type(input, self.scope)
            .ok()
            .and_then(Scalar::typed)
        {
            Some(Typed::U8 | Typed::U8Clamped | Typed::View) => BYTE,
            Some(Typed::I8) => Range { lo: -128, hi: 127 },
            Some(Typed::U16) => Range { lo: 0, hi: 65535 },
            Some(Typed::I16) => Range {
                lo: -32768,
                hi: 32767,
            },
            Some(Typed::I32) => INT32,
            // Float elements are never integer element reads (`element_read` skips them).
            // Bigint elements are never integer element reads either.
            Some(Typed::U32 | Typed::F16 | Typed::F32 | Typed::F64 | Typed::I64 | Typed::U64)
            | None => UINT32,
        }
    }
}

impl Emitter<'_> {
    /// Directly indexed integer arrays need no heap allocation or LazyLock. Keep
    /// exported arrays and any that can escape on the ordinary Vec path.
    pub(super) fn fixed_array(
        &self,
        name: &str,
        ty: Scalar,
        expr: &Expr,
        local: bool,
    ) -> Option<(String, String)> {
        use crate::types::Typed;
        let Expr::TypedNew {
            ty: actual,
            length,
            source,
            buffer: false,
            fill: None,
        } = expr
        else {
            return None;
        };
        let eligible = if local {
            self.storage
                .fixed_locals
                .contains(&(std::ptr::from_ref(expr) as usize))
        } else {
            !self.storage.needs_vec.contains(name)
        };
        if ty != *actual || !eligible {
            return None;
        }
        let kind = ty.typed()?;
        let width = match kind {
            Typed::U8 | Typed::I8 => 1,
            Typed::U16 | Typed::I16 => 2,
            Typed::U32 | Typed::I32 => 4,
            _ => return None,
        };
        let (n, init) = match (length.as_deref(), source.as_deref()) {
            (Some(len), None) => {
                let n = usize::try_from(literal(len)?).ok()?;
                (n, format!("[0; {n}]"))
            }
            (
                None,
                Some(Expr::ArrayLiteral {
                    ty: Scalar::NumberArray,
                    items,
                }),
            ) => {
                let values = items
                    .iter()
                    .map(|item| {
                        let n = literal(item)?;
                        Some(match kind {
                            Typed::I8 => (n as i8).to_string(),
                            Typed::U8 => (n as u8).to_string(),
                            Typed::I16 => (n as i16).to_string(),
                            Typed::U16 => (n as u16).to_string(),
                            Typed::I32 => (n as i32).to_string(),
                            Typed::U32 => (n as u32).to_string(),
                            _ => unreachable!(),
                        })
                    })
                    .collect::<Option<Vec<_>>>()?;
                (items.len(), format!("[{}]", values.join(", ")))
            }
            _ => return None,
        };
        if n == 0 || n > 4096 {
            return None;
        }
        if local {
            self.stack_remaining
                .set(self.stack_remaining.get().checked_sub(n * width)?);
        }
        Some((format!("[{}; {n}]", kind.rust()), init))
    }

    /// Computes the integer locals of a function body about to be emitted.
    pub(super) fn plan_integers(&self, body: &[Stmt], scope: &Scopes) {
        *self.int_plan.borrow_mut() = plan(body, |name| scope.get(name).is_some());
    }

    /// The plan for the `let` statement `statement`.
    pub(super) fn planned_int(&self, statement: &Stmt) -> Option<IntLocal> {
        self.int_plan
            .borrow()
            .locals
            .get(&(std::ptr::from_ref(statement) as usize))
            .copied()
    }

    fn int_range(&self, expr: &Expr, scope: &Scopes) -> Option<Range> {
        match range(
            expr,
            &ScopeEnv {
                emitter: self,
                scope,
            },
        ) {
            Eval::Int(range) => Some(range),
            _ => None,
        }
    }

    /// `expr` as a Rust integer, when it is proved to be one.
    pub(super) fn int_expression(&self, expr: &Expr, scope: &Scopes) -> Result<Option<Int>> {
        match self.int_range(expr, scope) {
            Some(range) => self.int_render(expr, range, scope).map(Some),
            None => Ok(None),
        }
    }

    fn int_operand(&self, expr: &Expr, scope: &Scopes) -> Result<Int> {
        let Some(range) = self.int_range(expr, scope) else {
            return invalid("internal: integer operand without a range");
        };
        self.int_render(expr, range, scope)
    }

    /// ToInt32 of a bitwise operand: an integer converted (wrapping), or a number converted
    /// by the runtime helper.
    fn int32_operand(&self, expr: &Expr, scope: &Scopes) -> Result<String> {
        if let Some(int) = self.int_expression(expr, scope)? {
            return Ok(int.operand_as(IntTy::I32));
        }
        let value = self
            .expression(expr, scope)?
            .expect(Scalar::F64, "bitwise operand")?;
        self.require_helpers(&["int32_value", "int32", "uint32"]);
        Ok(format!("self::{}::int32_value({value})", self.int_module()))
    }

    /// ToUint32 of the left operand of `>>>`.
    pub(super) fn uint32_operand(&self, expr: &Expr, scope: &Scopes) -> Result<String> {
        if let Some(int) = self.int_expression(expr, scope)? {
            return Ok(int.operand_as(IntTy::U32));
        }
        let value = self
            .expression(expr, scope)?
            .expect(Scalar::F64, "bitwise operand")?;
        self.require_helpers(&["uint32_value", "uint32"]);
        Ok(format!(
            "self::{}::uint32_value({value})",
            self.int_module()
        ))
    }

    /// The shift count `ToUint32(right) & 31`, as a `u32`.
    fn shift_operand(&self, expr: &Expr, scope: &Scopes) -> Result<String> {
        if let Some(count) = shift_count(expr) {
            return Ok(count.to_string());
        }
        Ok(format!("({} & 31)", self.uint32_operand(expr, scope)?))
    }

    fn int_render(&self, expr: &Expr, range: Range, scope: &Scopes) -> Result<Int> {
        if let Some(value) = literal(expr) {
            return Ok(Int {
                ty: IntTy::fitting(range),
                range,
                rust: format!("{value}_{}", IntTy::fitting(range).rust()),
                literal: Some(value),
                atomic: value >= 0,
            });
        }
        if let Some((input, index, bytes)) = element_read(expr) {
            return self.element_read(input, index, bytes, range, scope);
        }
        let expr = strip(expr);
        Ok(match expr {
            Expr::TextCharCodeAt { input, args } => {
                let text = self.text_view(input, scope)?;
                let index = if let Some(i) = self.int_expression(&args[0], scope)? {
                    i.operand()
                } else {
                    self.render_expression(&args[0], scope, true)?
                        .expect(Scalar::F64, "charCodeAt index")?
                };
                Int::new(
                    IntTy::I32,
                    range,
                    format!("i32::from({text}[{index} as usize])"),
                    true,
                )
            }
            Expr::DataViewRead { signed, .. } => {
                // The checked DataView helper returns an exactly representable
                // integer. Keep its error handling and skip ToUint32/ToInt32.
                let value = self
                    .expression(expr, scope)?
                    .expect(Scalar::F64, "integer DataView read")?;
                let ty = if *signed { IntTy::I32 } else { IntTy::U32 };
                Int::new(ty, range, format!("{value} as {}", ty.rust()), false)
            }
            Expr::MathCall {
                name: MathCall::Imul,
                args,
            } => {
                let a = self.int32_operand(&args[0], scope)?;
                let b = self.int32_operand(&args[1], scope)?;
                Int::new(
                    IntTy::I32,
                    range,
                    format!("{a}.wrapping_mul({})", unparen(&b)),
                    true,
                )
            }
            Expr::Math {
                name: Math::Clz32,
                value,
            } => {
                let input = self.uint32_operand(value, scope)?;
                Int::new(IntTy::U32, range, format!("{input}.leading_zeros()"), true)
            }
            Expr::Math {
                name: Math::Abs,
                value,
            } => {
                // Widen before abs: abs(i32::MIN) does not fit in i32.
                let input = self.int_operand(value, scope)?.operand_as(IntTy::I64);
                Int::new(IntTy::I64, range, format!("{input}.abs()"), true)
            }
            Expr::Math {
                name: Math::Floor,
                value,
            } => {
                let (input, shift) = floor_shift(value).expect("proved power-of-two divisor");
                let input = self.int_operand(input, scope)?.operand_as(IntTy::I64);
                Int::new(IntTy::I64, range, format!("{input} >> {shift}"), false)
            }
            Expr::ByteFallback { left, right } => {
                let (input, index, bytes) = indexed(left).expect("proved indexed read");
                if self
                    .int_plan
                    .borrow()
                    .bounded_reads
                    .contains(&(std::ptr::from_ref(index) as usize))
                {
                    return self.element_read(input, index, bytes, range, scope);
                }
                let default = literal(right).expect("proved integer default");
                let items = if bytes {
                    format!(
                        "({})",
                        self.expression(input, scope)?
                            .expect(Scalar::Bytes, "byte input")?
                    )
                } else {
                    self.array_view(input, scope)?
                };
                let read = self.element_at(&items, index, ".copied()", scope)?;
                Int::new(
                    IntTy::I64,
                    range,
                    format!("{read}.map_or({default}_i64, i64::from)"),
                    true,
                )
            }
            Expr::Variable { name } | Expr::Move { name } => {
                let Some(local) = scope.int(name) else {
                    return invalid("internal: integer local without a plan");
                };
                Int::new(
                    local.ty,
                    range,
                    self.emitted_name(name, scope).to_owned(),
                    true,
                )
            }
            Expr::Unary { value, .. } => {
                let value = self.int32_operand(value, scope)?;
                Int::new(IntTy::I32, range, format!("!{value}"), false)
            }
            Expr::Binary { op, left, right } if op.is_bitwise() => {
                self.bitwise_render(*op, left, right, range, scope)?
            }
            Expr::Binary { op, left, right } => {
                let left = self.int_operand(left, scope)?;
                let right = self.int_operand(right, scope)?;
                let symbol = match op {
                    Binary::Add => "+",
                    Binary::Sub => "-",
                    Binary::Mul => "*",
                    Binary::Rem => "%",
                    _ => return invalid("internal: unsupported integer operator"),
                };
                // `x + 0`, `x - 0` and `x * 1` are the operand itself.
                let identity = match op {
                    Binary::Add | Binary::Sub => Some(0),
                    Binary::Mul => Some(1),
                    _ => None,
                };
                if identity.is_some() && right.literal == identity {
                    return Ok(Int::new(IntTy::I64, range, left.as_ty(IntTy::I64), false));
                }
                if identity.is_some() && left.literal == identity && *op != Binary::Sub {
                    return Ok(Int::new(IntTy::I64, range, right.as_ty(IntTy::I64), false));
                }
                let (a, b) = distinct(left.operand_as(IntTy::I64), right.operand_as(IntTy::I64));
                Int::new(IntTy::I64, range, format!("{a} {symbol} {b}"), false)
            }
            Expr::Extremum { op, args } => {
                let method = match op {
                    Extremum::Min => "min",
                    Extremum::Max => "max",
                };
                let mut rendered: Option<String> = None;
                for arg in args {
                    let arg = self.int_operand(arg, scope)?;
                    let value = arg.as_ty(IntTy::I64);
                    rendered = Some(match rendered {
                        None => value,
                        Some(previous) => format!("i64::{method}({previous}, {value})"),
                    });
                }
                Int::new(
                    IntTy::I64,
                    range,
                    rendered.unwrap_or_default(),
                    args.len() == 1,
                )
            }
            Expr::Conditional { test, yes, no } => {
                let test = self
                    .expression(test, scope)?
                    .expect(Scalar::Bool, "conditional test")?;
                let yes = self.int_operand(yes, scope)?;
                let no = self.int_operand(no, scope)?;
                let ty = if yes.ty == no.ty && yes.literal.is_none() && no.literal.is_none() {
                    yes.ty
                } else {
                    IntTy::fitting(range)
                };
                Int::new(
                    ty,
                    range,
                    format!(
                        "if {test} {{ {} }} else {{ {} }}",
                        yes.as_ty(ty),
                        no.as_ty(ty)
                    ),
                    false,
                )
            }
            // A field's length, read under the object's lock.
            Expr::ArrayLength { input } | Expr::TextLength { input }
                if matches!(&**input, Expr::Load { .. }) =>
            {
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                let ty = self.expression_type(input, scope)?;
                let fits = match expr {
                    Expr::ArrayLength { .. } => ty.is_sequence(),
                    _ => ty == Scalar::Text,
                };
                if !fits {
                    return invalid(format!("length of {ty} is unsupported"));
                }
                Int::new(
                    IntTy::I64,
                    range,
                    self.load_len(target, "len() as i64", scope)?,
                    true,
                )
            }
            Expr::ArrayLength { input } => {
                let input = self.array_view(input, scope)?;
                Int::new(IntTy::I64, range, format!("{input}.len() as i64"), false)
            }
            Expr::TextLength { input } => {
                let input = self.text_view(input, scope)?;
                Int::new(IntTy::I64, range, format!("{input}.len() as i64"), false)
            }
            Expr::ByteLength { input } => {
                let input = self.expression(input, scope)?.byte_slice()?;
                Int::new(IntTy::I64, range, format!("({input}).len() as i64"), false)
            }
            _ => return invalid("internal: unsupported integer expression"),
        })
    }

    fn bitwise_render(
        &self,
        op: Binary,
        left: &Expr,
        right: &Expr,
        range: Range,
        scope: &Scopes,
    ) -> Result<Int> {
        let shift = matches!(op, Binary::Shl | Binary::Shr | Binary::UShr);
        let (ty, value) = if op == Binary::UShr {
            (IntTy::U32, self.uint32_operand(left, scope)?)
        } else {
            (IntTy::I32, self.int32_operand(left, scope)?)
        };
        if shift {
            let count = self.shift_operand(right, scope)?;
            // A shift by zero is the converted operand itself.
            if count == "0" {
                return Ok(Int::new(ty, range, value, false));
            }
            let rust = match op {
                Binary::Shl if shift_count(right).is_none() => {
                    format!("{value}.wrapping_shl({})", unparen(&count))
                }
                Binary::Shl => format!("{value} << {count}"),
                _ => format!("{value} >> {count}"),
            };
            return Ok(Int::new(ty, range, rust, false));
        }
        let symbol = match op {
            Binary::BitAnd => "&",
            Binary::BitOr => "|",
            _ => "^",
        };
        let other = self.int32_operand(right, scope)?;
        // `x | 0`, `x ^ 0` and `x & -1` are the converted operand; `x & 0` is zero.
        let identity = if op == Binary::BitAnd {
            "-1_i32"
        } else {
            "0_i32"
        };
        if other == "(-1_i32)" && op == Binary::BitAnd || other == identity {
            return Ok(Int::new(ty, range, value, false));
        }
        if value == "(-1_i32)" && op == Binary::BitAnd || value == identity {
            return Ok(Int::new(ty, range, other, false));
        }
        if op == Binary::BitAnd && (other == "0_i32" || value == "0_i32") {
            let kept = if other == "0_i32" { &value } else { &other };
            return Ok(Int::new(
                ty,
                range,
                format!("{{ let _ = {kept}; 0_i32 }}"),
                true,
            ));
        }
        let (a, b) = distinct(value, other);
        Ok(Int::new(ty, range, format!("{a} {symbol} {b}"), false))
    }

    /// `items[index]!` of a typed array or bytes: the element as an `i32` (a `u32` for a
    /// `Uint32Array`). The index is converted once; a non-integer index reads nothing.
    fn element_read(
        &self,
        input: &Expr,
        index: &Expr,
        bytes: bool,
        range: Range,
        scope: &Scopes,
    ) -> Result<Int> {
        let items = if bytes {
            format!(
                "({})",
                self.expression(input, scope)?
                    .expect(Scalar::Bytes, "byte input")?
            )
        } else {
            self.array_view(input, scope)?
        };
        let read = if self
            .int_plan
            .borrow()
            .bounded_reads
            .contains(&(std::ptr::from_ref(index) as usize))
            && let Some(index) = self.int_expression(index, scope)?
        {
            format!("{items}[{} as usize]", index.operand())
        } else {
            let read = self.element_at(&items, index, ".copied()", scope)?;
            super::element_read(&read, false)
                .unwrap_or_else(|| format!("{read}.expect({UNWRAP_MESSAGE})"))
        };
        let ty = if range.within(INT32) {
            IntTy::I32
        } else {
            IntTy::U32
        };
        let unsigned_32 = !bytes
            && self
                .expression_type(input, scope)?
                .typed()
                .is_some_and(|kind| kind == crate::types::Typed::U32);
        let signed_32 = !bytes
            && self
                .expression_type(input, scope)?
                .typed()
                .is_some_and(|kind| kind == crate::types::Typed::I32);
        let rust = if unsigned_32 || signed_32 {
            read
        } else {
            format!("i32::from({read})")
        };
        Ok(Int::new(
            if unsigned_32 { IntTy::U32 } else { ty },
            range,
            rust,
            true,
        ))
    }

    /// `items.get(index)` followed by `then` (`.copied()`, `.cloned()`): `Option` of the element
    /// at an integer index, or of the element at a number index when it names one.
    /// `items[index] = value` on an integer typed array when both are integers: the element
    /// type's conversion of an integer is its two's-complement wrap, which `as` performs, and
    /// a write outside the array is ignored. The index is evaluated before the value. The write
    /// goes through a slice, so a `&mut Vec` parameter only written this way is not a Clippy
    /// `ptr_arg` (the parameter stays a `Vec` for the writes that need one).
    pub(super) fn int_typed_set(
        &self,
        items: &str,
        kind: crate::types::Typed,
        index: &Expr,
        value: &Expr,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let element = match kind {
            crate::types::Typed::U8 => "u8",
            crate::types::Typed::I8 => "i8",
            crate::types::Typed::U16 => "u16",
            crate::types::Typed::I16 => "i16",
            crate::types::Typed::U32 => "u32",
            crate::types::Typed::I32 => "i32",
            // A clamped store of an integer is not its low byte.
            crate::types::Typed::View
            | crate::types::Typed::U8Clamped
            | crate::types::Typed::F16
            | crate::types::Typed::F32
            | crate::types::Typed::F64
            | crate::types::Typed::I64
            | crate::types::Typed::U64 => {
                return Ok(None);
            }
        };
        let (Some(position), Some(stored)) = (
            self.int_expression(index, scope)?,
            self.int_expression(value, scope)?,
        ) else {
            return Ok(None);
        };
        let slot = self.fresh_local_name("__tsr_slot", scope);
        let value_name = self.fresh_local_name("__tsr_value", scope);
        let position = if let Some(value) = position
            .literal
            .filter(|value| (0..=UINT32.hi).contains(value))
        {
            format!("{value}_usize")
        } else if position.range.lo >= 0 && position.range.hi <= UINT32.hi {
            format!("{} as usize", position.operand())
        } else {
            format!(
                "usize::try_from({}).unwrap_or(usize::MAX)",
                position.as_ty(IntTy::I64)
            )
        };
        let converted = if stored.ty.rust() == element {
            value_name.clone()
        } else {
            format!("{value_name} as {element}")
        };
        Ok(Some(format!(
            "{{ let {slot} = {position}; let {value_name} = {}; if let Some({slot}) = {items}[..].get_mut({slot}) {{ *{slot} = {converted}; }} }}",
            unparen(&stored.rust)
        )))
    }

    /// Optional byte reads still need a bounds check, but a proved integer
    /// index needs neither a conversion to f64 nor a fractional-part test.
    pub(super) fn optional_byte(&self, expr: &Expr, scope: &Scopes) -> Result<Option<String>> {
        let Some((input @ Expr::Variable { name }, index, true)) = indexed(expr) else {
            return Ok(None);
        };
        // Small literal indexes already have a direct first/get path.
        if literal(index).is_some_and(|n| u16::try_from(n).is_ok())
            || scope
                .get(name)
                .is_none_or(|local| local.ty != Scalar::Bytes)
            || self.int_range(index, scope).is_none()
        {
            return Ok(None);
        }
        let bytes = self
            .expression(input, scope)?
            .expect(Scalar::Bytes, "indexed bytes")?;
        self.element_at(&format!("({bytes})"), index, ".copied()", scope)
            .map(Some)
    }

    pub(super) fn byte_literal_equality(
        &self,
        left: &Expr,
        right: &Expr,
        op: Binary,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        for (read, constant) in [(left, right), (right, left)] {
            if let Some(byte) = literal(constant).and_then(|n| u8::try_from(n).ok())
                && let Some(read) = self.optional_byte(strip(read), scope)?
            {
                let compare = if op == Binary::Eq { "==" } else { "!=" };
                return Ok(Some(format!(
                    "{read} {compare} ::core::option::Option::Some({byte}_u8)"
                )));
            }
        }
        Ok(None)
    }

    pub(super) fn element_at(
        &self,
        items: &str,
        index: &Expr,
        then: &str,
        scope: &Scopes,
    ) -> Result<String> {
        if let Some(index) = self.int_expression(index, scope)? {
            if index.literal == Some(0) {
                return Ok(format!("{items}.first(){then}"));
            }
            if index.range.lo >= 0 {
                let position = match index.literal {
                    Some(value) if value <= UINT32.hi => format!("{value}_usize"),
                    None if index.range.hi <= UINT32.hi => format!("{} as usize", index.operand()),
                    // Beyond `usize` (a 32-bit target) no element exists: no array holds
                    // `usize::MAX` elements.
                    _ => format!(
                        "usize::try_from({}).unwrap_or(usize::MAX)",
                        unparen(&index.rust)
                    ),
                };
                return Ok(format!("{items}.get({position}){then}"));
            }
            return Ok(format!(
                "usize::try_from({}).ok().and_then(|__tsr_position| {items}.get(__tsr_position){then})",
                index.as_ty(IntTy::I64)
            ));
        }
        let index = self
            .expression(index, scope)?
            .expect(Scalar::F64, "element index")?;
        self.require_helpers(&["array_at"]);
        let module = self.array_module();
        Ok(format!(
            "self::{module}::at({}, {index}){}",
            unparen(items),
            if then == ".copied()" || then == ".cloned()" {
                ""
            } else {
                then
            }
        ))
    }

    /// A number expression computed with integers when that is faster, as an `f64` (or a
    /// `bool` for a comparison or a condition); None to render it as usual.
    pub(super) fn int_fast_path(
        &self,
        expr: &Expr,
        scope: &Scopes,
        parenthesize: bool,
    ) -> Result<Option<(Scalar, String)>> {
        let wrap = |rust: String, atomic: bool| {
            if parenthesize && !atomic {
                format!("({rust})")
            } else {
                rust
            }
        };
        // Bigint operators are exact integers of their own (native/src/emitter/bigints.rs).
        if self.involves_bigint(expr, scope)? {
            return Ok(None);
        }
        match expr {
            Expr::Binary { op, left, right }
                if matches!(
                    op,
                    Binary::Lt
                        | Binary::Le
                        | Binary::Gt
                        | Binary::Ge
                        | Binary::Eq
                        | Binary::Ne
                        | Binary::RustEq
                        | Binary::RustNe
                ) =>
            {
                if !(self.worth(left, scope) || self.worth(right, scope))
                    || self.int_range(left, scope).is_none()
                    || self.int_range(right, scope).is_none()
                {
                    return Ok(None);
                }
                let left = self.int_operand(left, scope)?;
                let right = self.int_operand(right, scope)?;
                let symbol = match op {
                    Binary::Lt => "<",
                    Binary::Le => "<=",
                    Binary::Gt => ">",
                    Binary::Ge => ">=",
                    Binary::Eq | Binary::RustEq => "==",
                    _ => "!=",
                };
                let (a, b) = distinct(left.operand_as(IntTy::I64), right.operand_as(IntTy::I64));
                let rust = super::length_comparison(&a, symbol, &b)
                    .unwrap_or_else(|| format!("{a} {symbol} {b}"));
                Ok(Some((Scalar::Bool, wrap(rust, false))))
            }
            Expr::Truthy { value } => {
                if !self.worth(value, scope) {
                    return Ok(None);
                }
                let Some(value) = self.int_expression(value, scope)? else {
                    return Ok(None);
                };
                let zero = format!("0_{}", value.ty.rust());
                let value = value.operand();
                let rust = super::length_comparison(&value, "!=", &zero)
                    .unwrap_or_else(|| format!("{value} != {zero}"));
                Ok(Some((Scalar::Bool, wrap(rust, false))))
            }
            _ => {
                let worth = match strip(expr) {
                    Expr::Variable { name } | Expr::Move { name } => scope.int(name).is_some(),
                    Expr::MathCall {
                        name: MathCall::Imul,
                        ..
                    }
                    | Expr::Math {
                        name: Math::Clz32, ..
                    }
                    | Expr::ByteFallback { .. }
                    | Expr::TextCharCodeAt { .. } => true,
                    Expr::Math { value, .. } => self.worth(value, scope),
                    Expr::Binary { op, .. } if op.is_bitwise() => true,
                    Expr::Unary {
                        op: Unary::BitNot, ..
                    } => true,
                    Expr::Binary { .. } | Expr::Extremum { .. } | Expr::Conditional { .. } => {
                        self.worth(expr, scope)
                    }
                    Expr::Unwrap { .. } => element_read(expr)
                        .is_some_and(|(_, index, _)| self.int_range(index, scope).is_some()),
                    _ => false,
                };
                if !worth {
                    return Ok(None);
                }
                let Some(int) = self.int_expression(expr, scope)? else {
                    return Ok(None);
                };
                let (rust, atomic) = int.to_f64();
                Ok(Some((Scalar::F64, wrap(rust, atomic))))
            }
        }
    }

    /// Whether computing `expr` with integers avoids conversions: it involves an integer
    /// local, a bitwise operator or an element read.
    fn worth(&self, expr: &Expr, scope: &Scopes) -> bool {
        if element_read(expr).is_some() {
            return true;
        }
        match strip(expr) {
            Expr::Variable { name } | Expr::Move { name } => scope.int(name).is_some(),
            Expr::MathCall {
                name: MathCall::Imul,
                ..
            }
            | Expr::Math {
                name: Math::Clz32, ..
            } => true,
            Expr::Math { value, .. } => self.worth(value, scope),
            Expr::ByteFallback { left, .. } => indexed(left).is_some(),
            Expr::TextCharCodeAt { .. } => self.int_range(expr, scope).is_some(),
            Expr::Binary { op, .. } if op.is_bitwise() => true,
            Expr::Unary {
                op: Unary::BitNot, ..
            } => true,
            Expr::Binary { left, right, .. } => self.worth(left, scope) || self.worth(right, scope),
            Expr::Extremum { args, .. } => args.iter().any(|arg| self.worth(arg, scope)),
            Expr::Conditional { yes, no, .. } => self.worth(yes, scope) || self.worth(no, scope),
            _ => false,
        }
    }

    /// `let name = value` of a planned integer local; None when the local is not planned.
    pub(super) fn int_let(
        &self,
        statement: &Stmt,
        name: &str,
        mutable: bool,
        value: &Expr,
        scope: &mut Scopes,
    ) -> Result<Option<String>> {
        let Some(local) = self.planned_int(statement) else {
            return Ok(None);
        };
        let value = self.planned_value(value, local, scope)?;
        self.bind_local(
            scope,
            name,
            super::Local {
                ty: Scalar::F64,
                mutable,
                borrowed: false,
            },
        )?;
        scope.mark_int(name, local);
        let qualifier = if mutable { "mut " } else { "" };
        let emitted = self.emitted_name(name, scope);
        Ok(Some(format!(
            "let {qualifier}{emitted}: {} = {};",
            local.ty.rust(),
            unparen(&value)
        )))
    }

    /// `0..items.len() as i64` for a `for` loop whose whole number goes up or down by one to an end
    /// that stays the same while the loop runs, and that number's name and plan. The body cannot
    /// change either.
    pub(super) fn counting_range<'a>(
        &self,
        init: &'a Stmt,
        test: &Expr,
        update: &Stmt,
        body: &[Stmt],
        scope: &Scopes,
    ) -> Result<Option<(&'a str, IntLocal, String)>> {
        let (
            Stmt::Let {
                name, value: start, ..
            },
            Stmt::Assign {
                name: changed,
                op: step @ (Assign::Add | Assign::Sub),
                value: by,
            },
            Expr::Binary { op, left, right },
        ) = (init, update, strip(test))
        else {
            return Ok(None);
        };
        let Some(local) = self.planned_int(init) else {
            return Ok(None);
        };
        let assigned = crate::effects::assigned_names(body);
        let up = match (step, literal(by)) {
            (Assign::Add, Some(1)) | (Assign::Sub, Some(-1)) => true,
            (Assign::Add, Some(-1)) | (Assign::Sub, Some(1)) => false,
            _ => return Ok(None),
        };
        if name != changed
            || !is_name(strip(left), name)
            || assigned.contains(name.as_str())
            || crate::effects::expression_names(right).contains(name.as_str())
            || !still(right, &assigned, scope, || {
                crate::effects::is_quiet(body, &self.quiet)
            })
        {
            return Ok(None);
        }
        let (Some(from), Some(to)) = (
            self.int_expression(start, scope)?,
            self.int_expression(right, scope)?,
        ) else {
            return Ok(None);
        };
        let above = Range::checked(i128::from(to.range.lo) + 1, i128::from(to.range.hi) + 1);
        if !local.ty.holds(from.range)
            || !local.ty.holds(to.range)
            || !above.is_some_and(|above| local.ty.holds(above))
        {
            return Ok(None);
        }
        // (Clippy takes a range that is always empty for a mistake.)
        if let (Some(from), Some(to)) = (from.literal, to.literal)
            && (up && from >= to || !up && from < to + i64::from(*op == Binary::Gt))
        {
            return Ok(None);
        }
        let operand = |value: &Int| match value.literal {
            Some(value) => value.to_string(),
            None => value.as_ty(local.ty),
        };
        // (One side of a range of two numbers says their type.)
        let typed = |low: &Int, high: &Int| match low.literal {
            Some(_) if high.literal.is_some() => low.as_ty(local.ty),
            _ => operand(low),
        };
        let range = match (up, op) {
            (true, Binary::Lt) => format!("{}..{}", typed(&from, &to), operand(&to)),
            (true, Binary::Le) => format!("{}..={}", typed(&from, &to), operand(&to)),
            (false, Binary::Ge | Binary::Gt) => {
                let low = match (op, to.literal) {
                    (Binary::Ge, _) => typed(&to, &from),
                    (_, Some(low)) => format!("{}_{}", low + 1, local.ty.rust()),
                    _ => format!("{} + 1", to.operand_as(local.ty)),
                };
                match strip(start) {
                    // `i = items.length - 1` counts the places of `items`.
                    Expr::Binary {
                        op: Binary::Sub,
                        left: length,
                        right: one,
                    } if literal(one) == Some(1) => {
                        let Some(length) = self
                            .int_expression(length, scope)?
                            .filter(|length| local.ty.holds(length.range))
                        else {
                            return Ok(None);
                        };
                        format!("({low}..{}).rev()", operand(&length))
                    }
                    _ => format!("({low}..={}).rev()", operand(&from)),
                }
            }
            _ => return Ok(None),
        };
        Ok(Some((name, local, range)))
    }

    /// A value stored into an integer local, converted to its type.
    fn planned_value(&self, value: &Expr, local: IntLocal, scope: &Scopes) -> Result<String> {
        match self.int_expression(value, scope)? {
            Some(int) if int.range.within(local.range) => Ok(int.as_ty(local.ty)),
            _ => invalid("internal: a value stored into an integer local is not proved in range"),
        }
    }

    /// `name op= value` (or `name = value`) on an integer local; `statement` is the assignment.
    pub(super) fn int_assign(
        &self,
        statement: &Stmt,
        local: IntLocal,
        scope: &Scopes,
    ) -> Result<String> {
        let Stmt::Assign { name, op, value } = statement else {
            return invalid("internal: integer assignment of a non-assignment");
        };
        let (name, op) = (name.as_str(), *op);
        let emitted = self.emitted_name(name, scope).to_owned();
        if self
            .int_plan
            .borrow()
            .counters
            .contains(&(std::ptr::from_ref(statement) as usize))
            && let Some(step) = literal(value)
        {
            // A bounded loop counter: the plan proved every update stays in range.
            let symbol = if op == Assign::Add { "+=" } else { "-=" };
            let step = Int {
                ty: local.ty,
                range: Range::point(step),
                rust: String::new(),
                literal: Some(step),
                atomic: true,
            };
            return Ok(format!("{emitted} {symbol} {};", step.as_ty(local.ty)));
        }
        let (binary, operand) = match op.binary() {
            Some(binary) => (binary, value),
            None => match strip(value) {
                // `x = x op y` is the compound assignment (Clippy's `assign_op_pattern`).
                Expr::Binary { op, left, right } if matches!(strip(left), Expr::Variable { name: read } if read == name) => {
                    (*op, &**right)
                }
                _ => {
                    let value = self.planned_value(value, local, scope)?;
                    return Ok(format!("{emitted} = {};", unparen(&value)));
                }
            },
        };
        let env = ScopeEnv {
            emitter: self,
            scope,
        };
        let operand_range = range(operand, &env);
        match compound(binary, Eval::Int(local.range), operand_range, &env) {
            Eval::Int(result) if result.within(local.range) => {}
            _ => {
                return invalid(
                    "internal: a compound assignment to an integer local is not proved in range",
                );
            }
        }
        let target = Int::new(local.ty, local.range, emitted.clone(), true);
        if binary.is_bitwise() {
            let symbol = match binary {
                Binary::BitAnd if local.ty == IntTy::I32 => Some("&="),
                Binary::BitOr if local.ty == IntTy::I32 => Some("|="),
                Binary::BitXor if local.ty == IntTy::I32 => Some("^="),
                Binary::Shl if local.ty == IntTy::I32 && shift_count(operand).is_some() => {
                    Some("<<=")
                }
                Binary::Shr if local.ty == IntTy::I32 => Some(">>="),
                Binary::UShr if local.ty == IntTy::U32 => Some(">>="),
                _ => None,
            };
            if let Some(symbol) = symbol {
                let rendered = if matches!(binary, Binary::Shl | Binary::Shr | Binary::UShr) {
                    self.shift_operand(operand, scope)?
                } else {
                    self.int32_operand(operand, scope)?
                };
                // A shift by zero changes nothing.
                if rendered == "0" {
                    return Ok(String::new());
                }
                let (_, rendered) = distinct(emitted.clone(), rendered);
                return Ok(format!("{emitted} {symbol} {};", unparen(&rendered)));
            }
            let current = Expr::Variable {
                name: name.to_owned(),
            };
            let int = self.bitwise_render(binary, &current, operand, local.range, scope)?;
            return Ok(format!("{emitted} = {};", unparen(&int.as_ty(local.ty))));
        }
        let Some(operand) = self.int_expression(operand, scope)? else {
            return invalid("internal: an integer local changed by a non-integer");
        };
        let symbol = match binary {
            Binary::Add => "+",
            Binary::Sub => "-",
            Binary::Mul => "*",
            Binary::Rem => "%",
            _ => return invalid("internal: unsupported integer assignment"),
        };
        if local.ty.holds(operand.range) {
            let (_, rendered) = distinct(emitted.clone(), operand.as_ty(local.ty));
            return Ok(format!("{emitted} {symbol}= {};", unparen(&rendered)));
        }
        // The operand alone does not fit the local's type: compute in i64.
        let (a, b) = distinct(
            target.operand_as(IntTy::I64),
            operand.operand_as(IntTy::I64),
        );
        let value = Int::new(IntTy::I64, local.range, format!("{a} {symbol} {b}"), false);
        Ok(format!("{emitted} = {};", unparen(&value.as_ty(local.ty))))
    }
}

/// `text` without parentheses enclosing all of it.
pub(super) fn unparen(text: &str) -> &str {
    let Some(inner) = text
        .strip_prefix('(')
        .and_then(|rest| rest.strip_suffix(')'))
    else {
        return text;
    };
    let mut depth = 0_i32;
    for unit in inner.bytes() {
        match unit {
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth < 0 {
                    return text;
                }
            }
            _ => {}
        }
    }
    if depth == 0 { inner } else { text }
}

/// Two operands; when they are the same text, Clippy's `eq_op` would reject `x ^ x` or
/// `x - x`, which are meaningful in JavaScript, so a call hides the equality.
fn distinct(left: String, right: String) -> (String, String) {
    if left == right {
        (format!("::core::convert::identity({left})"), right)
    } else {
        (left, right)
    }
}
