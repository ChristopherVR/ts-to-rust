//! One lock for related field accesses on one object.
//!
//! `this.lines++; this.characters += line.length;` would lock `this` four times (a read and a
//! write per statement). A run of statements that only write fields of the same local object
//! (and `Map`/`Set`/array fields in place), computing the values from that object's fields,
//! locals and literals, runs no code of the program and touches no other object, so nothing
//! can observe the object between them: the run is emitted under a single `with_mut`, whose
//! closure reads and writes the fields through `o` (see `Emitter::holds` in `classes`).
//!
//! Anything that could run program code (a call, a getter, a closure) or lock another object
//! (which could be the same object under another name: `RwLock` is not reentrant) ends the run.

use super::{Emitter, Rendered, Result, Scopes};
use crate::ir::{Binary, Expr, Mutation, Stmt, Target};

/// The local object whose field `target` names.
fn receiver(target: &Target) -> Option<&str> {
    match target {
        Target::Field { object, .. } => match &**object {
            Expr::Variable { name } => Some(name),
            _ => None,
        },
        Target::Static { .. } => None,
    }
}

/// Whether evaluating `expr` only reads locals, literals and fields of `object`, with no call
/// and no other object's lock. `reads` counts the field reads of `object`.
fn plain(expr: &Expr, object: &str, reads: &mut usize) -> bool {
    match expr {
        Expr::Literal { .. }
        | Expr::NonFinite { .. }
        | Expr::TextLiteral { .. }
        | Expr::Undefined { .. }
        | Expr::Variable { .. } => true,
        Expr::Group { value }
        | Expr::Unary { value, .. }
        | Expr::Some { value }
        | Expr::Unwrap { value }
        | Expr::Math { value, .. }
        | Expr::NumberText { value }
        | Expr::TextLength { input: value }
        | Expr::Truthy { value }
        | Expr::IsUndefined { value, .. }
        | Expr::Nullish { value, .. }
        | Expr::Field { input: value, .. } => plain(value, object, reads),
        Expr::Binary { left, right, .. }
        | Expr::ByteCompare { left, right, .. }
        | Expr::Choose { left, right, .. }
        | Expr::ByteFallback { left, right }
        | Expr::TextConcat { left, right } => {
            plain(left, object, reads) && plain(right, object, reads)
        }
        Expr::Conditional { test, yes, no } => {
            plain(test, object, reads) && plain(yes, object, reads) && plain(no, object, reads)
        }
        Expr::MapGet { input, key, .. }
        | Expr::MapHas { input, key }
        | Expr::ArrayAt {
            input, index: key, ..
        } => plain(input, object, reads) && plain(key, object, reads),
        Expr::Load { target } => {
            let own = receiver(target) == Some(object);
            *reads += usize::from(own);
            own
        }
        Expr::InstanceOf { value, .. } if matches!(&**value, Expr::Variable { name } if name == object) =>
        {
            *reads += 1;
            true
        }
        _ => false,
    }
}

/// The object a statement writes a field of, when the statement can join a held lock, and
/// the number of that object's field reads it makes.
fn field_write(statement: &Stmt) -> Option<(&str, usize)> {
    let mut reads = 0;
    let object = match statement {
        Stmt::Store { target, value } => {
            let object = receiver(target)?;
            plain(value, object, &mut reads).then_some(object)?
        }
        Stmt::Expr {
            value:
                Expr::Mutate {
                    target,
                    op:
                        Mutation::Push
                        | Mutation::Set
                        | Mutation::Add
                        | Mutation::Delete
                        | Mutation::Clear
                        | Mutation::Increment
                        | Mutation::SetField,
                    args,
                },
        } => {
            let object = receiver(target)?;
            args.iter()
                .all(|arg| plain(arg, object, &mut reads))
                .then_some(object)?
        }
        _ => return None,
    };
    Some((object, reads))
}

impl Emitter<'_> {
    /// A chain of tests of a single object's fields or variant can share a read
    /// lock. Keep short-circuit evaluation inside the closure.
    pub(super) fn held_predicate(&self, expr: &Expr, scope: &Scopes) -> Result<Option<Rendered>> {
        if !matches!(
            expr,
            Expr::Binary {
                op: Binary::And | Binary::Or,
                ..
            }
        ) || self.held.borrow().is_some()
            || scope.uses_emitted("o")
        {
            return Ok(None);
        }
        let mut first = expr;
        while let Expr::Binary { left, .. }
        | Expr::ByteCompare { left, .. }
        | Expr::Group { value: left }
        | Expr::Unary { value: left, .. } = first
        {
            first = left;
        }
        let object = match first {
            Expr::Load { target } => receiver(target),
            Expr::InstanceOf { value, .. } => match &**value {
                Expr::Variable { name } => Some(name.as_str()),
                _ => None,
            },
            _ => None,
        };
        let Some(object) =
            object.filter(|name| scope.get(name).is_some_and(|local| local.ty.is_class()))
        else {
            return Ok(None);
        };
        let mut reads = 0;
        if !plain(expr, object, &mut reads) || reads < 2 {
            return Ok(None);
        }
        let object = self.emitted_name(object, scope);
        *self.held.borrow_mut() = Some(object.to_owned());
        let rendered = self.expression(expr, scope);
        self.held.borrow_mut().take();
        let Rendered { ty, rust } = rendered?;
        // Some specialised field operations acquire their own locks. Let the
        // regular renderer handle those and anything that propagates an error.
        if rust.contains(".with(")
            || rust.contains(".with_mut(")
            || rust.contains('?')
            || !rust.contains("o.ref_") && !rust.contains("matches!(o,")
        {
            return Ok(None);
        }
        Ok(Some(Rendered {
            ty,
            rust: format!("{object}.with(|o| {rust})"),
        }))
    }

    /// Emits the run of field writes to one object that starts at `items[0]` under a single
    /// lock, and returns how many statements it covered (0 when there is no such run, or a
    /// lock would save nothing).
    pub(super) fn held_writes(
        &self,
        items: &[Stmt],
        scope: &mut Scopes,
        depth: usize,
    ) -> Result<usize> {
        let Some((object, mut reads)) = items.first().and_then(field_write) else {
            return Ok(0);
        };
        let mut count = 1;
        while let Some((next, next_reads)) = items.get(count).and_then(field_write)
            && next == object
        {
            reads += next_reads;
            count += 1;
        }
        // One write that reads nothing of the object locks once anyway.
        if count == 1 && reads == 0 || self.held.borrow().is_some() || scope.uses_emitted("o") {
            return Ok(0);
        }
        let Some(local) = scope.get(object) else {
            return Ok(0);
        };
        if !local.ty.is_class() {
            return Ok(0);
        }
        let receiver = self.emitted_name(object, scope).to_owned();
        let start = self.output.borrow().len();
        *self.held.borrow_mut() = Some(receiver.clone());
        self.line(depth, &format!("{receiver}.with_mut(|o| {{"));
        let outcome = items[..count].iter().try_for_each(|statement| {
            self.statement(
                statement,
                None,
                scope,
                super::Scalar::Void,
                depth + 1,
                super::Loop::Outside,
            )
        });
        *self.held.borrow_mut() = None;
        self.line(depth, "});");
        // Every field access must have gone through `o`: a nested lock of the same object
        // would deadlock. Otherwise the statements are emitted one by one.
        let locked_again = {
            let output = self.output.borrow();
            let body = &output[start..];
            body.contains(&format!("{receiver}.with("))
                || body.matches(&format!("{receiver}.with_mut(")).count() > 1
        };
        if outcome.is_err() || locked_again {
            self.output.borrow_mut().truncate(start);
            return Ok(0);
        }
        Ok(count)
    }
}

/// In `map.set(key, value)` of a field's Map, the `map.get(key)` inside `value` that reads the
/// same entry (the same field of the same local object, the same local key), when it is the
/// only read of the Map: the write can then update the entry with a single lookup.
pub(super) fn same_entry<'e>(target: &Target, key: &Expr, value: &'e Expr) -> Option<&'e Expr> {
    let Target::Field { object, field } = target else {
        return None;
    };
    entry_read(key, value, |input| {
        matches!(input, Expr::Load { target: Target::Field { object: read, field: read_field } }
            if read_field == field && matches!((&**read, &**object),
            (Expr::Variable { name: a }, Expr::Variable { name: b }) if a == b))
    })
}

/// A single read of the same key, in an expression with no other Map access
/// and no calls or side effects. The update closure owns this one read.
pub(super) fn entry_read<'e>(
    key: &Expr,
    value: &'e Expr,
    same_map: impl Fn(&Expr) -> bool,
) -> Option<&'e Expr> {
    let Expr::Variable { name: key_name } = key else {
        return None;
    };
    let mut found = None;
    let mut others = 0;
    fn walk<'e>(
        expr: &'e Expr,
        same_map: &dyn Fn(&Expr) -> bool,
        key: &str,
        found: &mut Option<&'e Expr>,
        others: &mut usize,
    ) {
        match expr {
            Expr::MapGet {
                input, key: read, ..
            } => {
                let same_key = matches!(&**read, Expr::Variable { name } if name == key);
                if same_map(input) && same_key && found.is_none() {
                    *found = Some(expr);
                } else {
                    *others += 1;
                }
            }
            Expr::Group { value }
            | Expr::Unary { value, .. }
            | Expr::Some { value }
            | Expr::Unwrap { value }
            | Expr::Math { value, .. } => walk(value, same_map, key, found, others),
            Expr::Binary { left, right, .. }
            | Expr::Choose { left, right, .. }
            | Expr::ByteFallback { left, right } => {
                walk(left, same_map, key, found, others);
                walk(right, same_map, key, found, others);
            }
            Expr::Conditional { test, yes, no } => {
                for part in [test, yes, no] {
                    walk(part, same_map, key, found, others);
                }
            }
            Expr::Literal { .. } | Expr::NonFinite { .. } | Expr::Variable { .. } => {}
            _ => *others += 1,
        }
    }
    walk(value, &same_map, key_name, &mut found, &mut others);
    if others > 0 {
        return None;
    }
    found
}
