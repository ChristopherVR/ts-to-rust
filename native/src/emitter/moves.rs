//! Moving a loop's owned elements instead of copying them.
//!
//! `for (const line of text.split(/\r?\n/)) stats.addLine(line);` iterates an array nobody
//! else holds. Its strings are then taken out of it (`into_iter`) rather than borrowed, and
//! the element's last use, when it is a whole argument, pushed value or stored value of the
//! body's last statement that reads it, gives the string away instead of cloning it: the
//! binding is fresh in every iteration and nothing reads it afterwards, so JavaScript could not
//! tell the difference (strings are values).

use super::{Emitter, is_fresh};
use crate::ir::{Expr, Stmt};

/// How many times `expr` reads `name`.
fn reads(expr: &Expr, name: &str) -> usize {
    crate::effects::expression_reads(expr)
        .get(name)
        .copied()
        .unwrap_or(0)
}

/// Whether `value` is `name` itself or `name` wrapped in `Some`: a use that can take it.
fn whole(value: &Expr, name: &str) -> bool {
    match value {
        Expr::Variable { name: other } => other == name,
        Expr::Some { value } | Expr::Group { value } => whole(value, name),
        _ => false,
    }
}

/// The statement of `body` whose single read of `name` can move it: the last statement that
/// reads `name` at all, at the top of the body, reading it once as a whole value it passes on.
pub(super) fn last_use<'a>(body: &'a [Stmt], name: &str) -> Option<&'a Stmt> {
    if crate::effects::nested_names(body).contains(name)
        || crate::effects::assigned_names(body).contains(name)
    {
        return None;
    }
    let last = body.iter().rev().find(|statement| {
        crate::effects::used_names(std::slice::from_ref(*statement)).contains(name)
    })?;
    let passes = |value: &Expr| match value {
        Expr::Call { args, .. } => {
            args.iter().any(|arg| whole(arg, name)) && reads(value, name) == 1
        }
        _ => whole(value, name),
    };
    let movable = match last {
        Stmt::Expr { value } => matches!(value, Expr::Call { .. }) && passes(value),
        Stmt::Let { value, .. } | Stmt::Return { value } | Stmt::Push { value, .. } => {
            passes(value)
        }
        Stmt::Store { target, value } => {
            passes(value)
                && match target {
                    crate::ir::Target::Field { object, .. } => {
                        !crate::effects::expression_names(object).contains(name)
                    }
                    crate::ir::Target::Static { .. } => true,
                }
        }
        _ => false,
    };
    movable.then_some(last)
}

/// Whether `body` uses the regex match `name` only to read its captures, `index` and
/// `length` (so the match can borrow the searched string).
pub(super) fn only_match_reads(body: &[Stmt], name: &str) -> bool {
    if crate::effects::nested_names(body).contains(name) {
        return false;
    }
    let (reads, match_reads) = crate::effects::read_counts(body);
    reads.get(name) == match_reads.get(name)
}

/// The `const word = match[i]` statements at the top of a loop body over the matches `name`
/// whose string can live in a buffer the loop reuses: `word` is only read, never captured.
pub(super) fn copied_captures<'a>(body: &'a [Stmt], name: &str) -> Vec<&'a Stmt> {
    let nested = crate::effects::nested_names(body);
    let assigned = crate::effects::assigned_names(body);
    body.iter()
        .filter(|statement| match statement {
            Stmt::Let {
                name: word,
                ty: crate::ir::Scalar::Text,
                mutable: false,
                value: Expr::Unwrap { value },
                ..
            } => {
                matches!(&**value, Expr::MatchGet { input, .. } if matches!(&**input, Expr::Variable { name: other } if other == name))
                    && !nested.contains(word.as_str())
                    && !assigned.contains(word.as_str())
            }
            _ => false,
        })
        .collect()
}

impl Emitter<'_> {
    /// Whether a `for...of` over `input` binding `name` immutably should take the elements
    /// out of the array: it is fresh, and the body gives the element away once.
    pub(super) fn takes_elements(&self, input: &Expr, name: &str, body: &[Stmt]) -> bool {
        is_fresh(input) && !matches!(input, Expr::Copy { .. }) && last_use(body, name).is_some()
    }
}
