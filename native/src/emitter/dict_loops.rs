//! `for (key, value) in d.entries() {` for a loop over the entries of a dictionary.

use crate::ir::{Expr, Stmt};
use crate::types::Scalar;

/// The names a loop's body first gives the key and the value of its entry, and the statements
/// after that, where those use the entry no more.
pub(super) struct Entry<'a> {
    pub(super) key: Option<&'a String>,
    pub(super) value: Option<&'a String>,
    pub(super) body: &'a [Stmt],
}

/// `entry` is the variable that holds the entry, and `value_ty` what the dictionary holds.
pub(super) fn named_entry<'a>(
    entry: &str,
    body: &'a [Stmt],
    value_ty: Scalar,
) -> Option<Entry<'a>> {
    let mut found = Entry {
        key: None,
        value: None,
        body,
    };
    while let [
        Stmt::Let {
            name,
            ty,
            mutable: false,
            value,
            ..
        },
        rest @ ..,
    ] = found.body
    {
        let (part, wanted) = match part_of(value, entry) {
            Some(0) => (&mut found.key, Scalar::Text),
            Some(1) => (&mut found.value, value_ty),
            _ => break,
        };
        if part.is_some() || *ty != wanted {
            break;
        }
        *part = Some(name);
        found.body = rest;
    }
    let uses = crate::effects::used_names(found.body).contains(entry)
        || crate::effects::nested_names(found.body).contains(entry);
    ((found.key.is_some() || found.value.is_some()) && !uses).then_some(found)
}

/// Which part of the entry `value` is: 0 for its key, 1 for its value.
fn part_of(value: &Expr, entry: &str) -> Option<usize> {
    let held = |value: &Expr| matches!(value, Expr::Variable { name } if name == entry);
    match value {
        Expr::Field { input, name, .. } if held(input) => {
            ["_0", "_1"].iter().position(|part| part == name)
        }
        Expr::Unwrap { value } => part_of(value, entry),
        Expr::ArrayAt {
            input,
            index,
            relative: false,
            ..
        } if held(input) => match &**index {
            Expr::Literal { value, .. } => ["0", "1"].iter().position(|part| part == value),
            _ => None,
        },
        // (A copy of the list, which the loop's own value is.)
        Expr::ArrayConcat { parts, .. } => match parts.as_slice() {
            [part] => part_of(part, entry),
            _ => None,
        },
        _ => None,
    }
}
