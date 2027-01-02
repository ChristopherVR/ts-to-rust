//! `for (key, value) in d.entries() {` for a loop over the entries of a dictionary.

use super::paths::part_of_name;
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

/// `source` without the structs of pairs that nothing makes or names: a loop over the entries of a
/// dictionary takes each key and value themselves.
pub(super) fn without_unused_pairs(mut source: String) -> String {
    const START: &str = "\npub struct Tuple";
    loop {
        let mut named = std::collections::HashMap::<&str, usize>::new();
        for (at, _) in source.match_indices("Tuple") {
            let end = at
                + source[at..]
                    .bytes()
                    .take_while(|byte| part_of_name(*byte))
                    .count();
            if !source[..at].bytes().last().is_some_and(part_of_name) {
                *named.entry(&source[at..end]).or_default() += 1;
            }
        }
        let unused = source.match_indices(START).find_map(|(at, _)| {
            let name = at + "\npub struct ".len();
            let end = source[name..].find(' ')? + name;
            let numbered =
                source[name + "Tuple".len()..end].starts_with(|c: char| c.is_ascii_digit());
            if !numbered || named.get(&source[name..end]) != Some(&1) {
                return None;
            }
            // (With its attributes, and the blank line before them.)
            let mut from = at;
            while let Some(line) = source[..from].rfind('\n')
                && source[line + 1..].starts_with("#[")
            {
                from = line;
            }
            let close = source[end..].find("\n}\n")? + end + "\n}".len();
            Some(from..close)
        });
        match unused {
            Some(range) => source.replace_range(range, ""),
            None => return source,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::without_unused_pairs;

    #[test]
    fn pairs_nothing_names_are_left_out() {
        const PAIR: &str = "#[derive(Clone)]\npub struct Tuple2 {\n    pub _0: A,\n}\n";
        assert_eq!(
            without_unused_pairs(format!("// a\n\n{PAIR}\nfn f() {{}}\n")),
            "// a\n\n\nfn f() {}\n"
        );
        let used = format!("// a\n\n{PAIR}\nfn f() -> Tuple2 {{}}\n");
        assert_eq!(without_unused_pairs(used.clone()), used);
    }
}
