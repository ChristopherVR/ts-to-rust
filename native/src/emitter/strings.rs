//! Fixed UTF-16 separators and string substitutions.

use super::{Emitter, Result, Scopes};
use crate::ir::{Expr, RegexNode, RegexOp, RegexProgram, Scalar, Stmt, TextOp};

// A singleton set matches exactly one UTF-16 unit outside Unicode mode.
// Case-insensitive and negated patterns have already been expanded to sets.
fn unit(node: &RegexNode) -> Option<u16> {
    if let RegexNode::Set { ranges } = node
        && let &[(low, high)] = ranges.as_slice()
        && low == high
    {
        return u16::try_from(low).ok();
    }
    None
}

/// A single delimiter, optionally preceded by a distinct optional unit (as in
/// /\r?\n/). When the two units coincide, the first may consume a delimiter.
fn separator(re: &RegexProgram) -> Option<(u16, Option<u16>)> {
    if re.groups != 0 || re.unicode {
        return None;
    }
    if let RegexNode::Seq { items } = &re.node
        && let [
            RegexNode::Repeat {
                min: 0,
                max: Some(1),
                body,
                ..
            },
            last,
        ] = items.as_slice()
    {
        let prefix = unit(body)?;
        let last = unit(last)?;
        return (prefix != last).then_some((last, Some(prefix)));
    }
    unit(&re.node).map(|unit| (unit, None))
}

impl Emitter<'_> {
    /// A split of a stable local can be read one piece at a time. If the loop
    /// requires an owned string, copy only the pieces that it visits.
    pub(super) fn split_items(
        &self,
        input: &Expr,
        name: &str,
        body: &[Stmt],
        scope: &Scopes,
    ) -> Result<Option<(String, bool)>> {
        let (text, delimiter, prefix) = match input {
            Expr::TextOp {
                op: TextOp::Split,
                input,
                args,
            } if let [Expr::TextLiteral { units }] = args.as_slice()
                && let [unit] = units.as_slice() =>
            {
                (input, *unit, None)
            }
            Expr::RegexCall {
                op: RegexOp::Split,
                regex,
                input,
                args,
            } if args.is_empty()
                && let Some((unit, prefix)) = self.regexes.get(*regex).and_then(separator) =>
            {
                (input, unit, prefix)
            }
            _ => return Ok(None),
        };
        let Expr::Variable { name: source } = &**text else {
            return Ok(None);
        };
        if !scope
            .get(source)
            .is_some_and(|local| local.ty == Scalar::Text && !local.mutable)
            || crate::effects::assigned_names(body).contains(source.as_str())
        {
            return Ok(None);
        }
        let view = self.text_view(text, scope)?;
        let items = match prefix {
            Some(prefix) => {
                self.require_helpers(&["split_prefixed"]);
                let module = self.text_module();
                format!("self::{module}::split_prefixed({view}, {prefix}, {delimiter})")
            }
            None => format!("{view}.split(|&unit| unit == {delimiter})"),
        };
        Ok(Some(if crate::effects::only_text_views(body, name) {
            (items, true)
        } else {
            (format!("{items}.map(<[u16]>::to_vec)"), false)
        }))
    }

    /// A nonempty literal global pattern and a literal replacement without
    /// substitution tokens have the same semantics as split followed by join.
    pub(super) fn literal_replace(
        &self,
        re: &RegexProgram,
        input: &Expr,
        replacement: &Expr,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        if !re.global
            || re.sticky
            || re.unicode
            || re.groups != 0
            || !matches!(replacement, Expr::TextLiteral { units } if !units.contains(&u16::from(b'$')))
        {
            return Ok(None);
        }
        let pattern = match &re.node {
            RegexNode::Seq { items } => items.as_slice(),
            node => std::slice::from_ref(node),
        };
        let Some(units) = pattern.iter().map(unit).collect::<Option<Vec<_>>>() else {
            return Ok(None);
        };
        if units.is_empty() {
            return Ok(None);
        }
        let input = self.text_view(input, scope)?;
        let replacement = self.text_view(replacement, scope)?;
        self.require_helpers(&["rejoin", "find_units", "text_vec"]);
        let module = self.text_module();
        Ok(Some(format!(
            "self::{module}::rejoin({input}, &{units:?}, {replacement})"
        )))
    }
}
