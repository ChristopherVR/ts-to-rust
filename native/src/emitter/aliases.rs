//! Array elements read in place instead of copied out.
//!
//! `var ns = visibleNamespaces[i]; if (ns.prefix === prefix) return ns.namespace !== uri;`
//! copies a record (and its strings) out of an array held by an object, only to compare two
//! of its fields. When the statements after such a binding only read (no calls, no writes, no
//! closures) and use the binding only for its fields, nothing can change the array or the
//! index while the binding is live, so each field read can look at the element in place,
//! under the array's lock: `ns.prefix === prefix` compares borrowed strings and copies nothing.

use super::{Emitter, Local, Result, Scopes, UNWRAP_MESSAGE};
use crate::ir::{Expr, Scalar, Stmt, Target};

/// A binding read in place: the lock template around the array (with `READ` where the read of
/// `items` goes), the array's place under the lock, and the local holding the index.
pub(super) struct Alias {
    template: String,
    items: String,
    index: String,
    record: Scalar,
}

const READ: &str = "\u{0}__tsr_alias_read\u{0}";

/// `input` names `name`, directly or narrowed (`name!`).
fn names(input: &Expr) -> Option<&str> {
    match input {
        Expr::Variable { name } => Some(name),
        Expr::Unwrap { value } => match &**value {
            Expr::Variable { name } => Some(name),
            _ => None,
        },
        _ => None,
    }
}

/// Whether `expr` only reads (locals, literals, object fields, operators) and mentions `name`
/// only to read one of its fields.
fn reads_fields(expr: &Expr, name: &str) -> bool {
    match expr {
        Expr::Variable { name: other } => other != name,
        Expr::Literal { .. }
        | Expr::NonFinite { .. }
        | Expr::TextLiteral { .. }
        | Expr::Undefined { .. } => true,
        Expr::Field { input, .. } if names(input) == Some(name) => true,
        Expr::Group { value }
        | Expr::Unary { value, .. }
        | Expr::Some { value }
        | Expr::Unwrap { value }
        | Expr::Truthy { value }
        | Expr::IsUndefined { value, .. }
        | Expr::Nullish { value, .. } => reads_fields(value, name),
        Expr::TextLength { input } | Expr::Field { input, .. } | Expr::ArrayLength { input } => {
            reads_fields(input, name)
        }
        Expr::Binary { left, right, .. }
        | Expr::ByteCompare { left, right, .. }
        | Expr::TextConcat { left, right }
        | Expr::ByteFallback { left, right } => {
            reads_fields(left, name) && reads_fields(right, name)
        }
        Expr::Conditional { test, yes, no } => {
            reads_fields(test, name) && reads_fields(yes, name) && reads_fields(no, name)
        }
        Expr::Load {
            target: Target::Field { object, .. },
        } => reads_fields(object, name),
        _ => false,
    }
}

/// Whether `body` only reads and branches, and uses `name` only for its fields.
fn reads_only(body: &[Stmt], name: &str) -> bool {
    body.iter().all(|statement| match statement {
        Stmt::Let {
            name: other, value, ..
        } => other != name && reads_fields(value, name),
        Stmt::Assign {
            name: other, value, ..
        } => other != name && reads_fields(value, name),
        Stmt::Return { value } => reads_fields(value, name),
        Stmt::If { test, yes, no } => {
            reads_fields(test, name)
                && reads_only(yes, name)
                && no.as_ref().is_none_or(|no| reads_only(no, name))
        }
        Stmt::While { test, body, .. } => reads_fields(test, name) && reads_only(body, name),
        Stmt::Break | Stmt::Continue => true,
        _ => false,
    })
}

impl Emitter<'_> {
    /// The alias `input` reads (`name` or `name!`), if it is one.
    pub(super) fn alias_of(&self, input: &Expr) -> Option<String> {
        let name = names(input)?;
        self.aliases
            .borrow()
            .iter()
            .rev()
            .any(|(alias, _)| alias == name)
            .then(|| name.to_owned())
    }

    /// Whether `expr` reads an alias (which takes the array's lock).
    pub(super) fn mentions_alias(&self, expr: &Expr) -> bool {
        let aliases = self.aliases.borrow();
        !aliases.is_empty()
            && crate::effects::expression_names(expr)
                .iter()
                .any(|name| aliases.iter().any(|(alias, _)| alias == name))
    }

    /// `let name = object.items[index]` followed by `rest`, bound as an alias when it
    /// qualifies (see the module documentation). Returns whether it was.
    pub(super) fn element_alias(
        &self,
        statement: &Stmt,
        rest: &[Stmt],
        after: &[Stmt],
        scope: &mut Scopes,
        depth: usize,
    ) -> Result<bool> {
        let Stmt::Let {
            name,
            ty,
            mutable: false,
            placeholder: false,
            value:
                Expr::ArrayAt {
                    input,
                    index,
                    relative: false,
                    nullable: false,
                },
        } = statement
        else {
            return Ok(false);
        };
        let Expr::Load { target } = &**input else {
            return Ok(false);
        };
        let Target::Field { object, .. } = target else {
            return Ok(false);
        };
        let array = self.expression_type(input, scope)?;
        let Some(record) = ty.defined().filter(|record| record.record_name().is_some()) else {
            return Ok(false);
        };
        if array.optional_element() != Some(*ty)
            || array.flattens_element()
            || !matches!(&**index, Expr::Variable { .. } | Expr::Literal { .. })
            || !super::views::inert(object)
            || self.mentions_alias(object)
            || !reads_only(rest, name)
            || !reads_only(after, name)
            || crate::effects::nested_names(rest).contains(name.as_str())
            || crate::effects::nested_names(after).contains(name.as_str())
        {
            return Ok(false);
        }
        // The array's object and the index stay as they are while the binding is live.
        let mut assigned = crate::effects::assigned_names(rest);
        assigned.extend(crate::effects::assigned_names(after));
        let mut used = crate::effects::expression_names(object);
        used.extend(crate::effects::expression_names(index));
        if used.iter().any(|name| assigned.contains(name)) {
            return Ok(false);
        }
        let at = self
            .expression(index, scope)?
            .expect(Scalar::F64, "array index")?;
        let mut items = String::new();
        let (_, template) = self.load_view(
            target,
            Vec::new(),
            |place| {
                items = place.to_owned();
                READ.to_owned()
            },
            scope,
        )?;
        let index_name = format!("__tsr_at_{name}");
        self.bind_local(
            scope,
            &index_name,
            Local {
                ty: Scalar::F64,
                mutable: false,
                borrowed: false,
            },
        )?;
        let emitted = self.emitted_name(&index_name, scope).to_owned();
        self.line(depth, &format!("let {emitted}: f64 = {at};"));
        // The binding keeps its type for the checks that look it up; it is never rendered.
        self.bind_local(
            scope,
            name,
            Local {
                ty: *ty,
                mutable: false,
                borrowed: false,
            },
        )?;
        self.require_helpers(&["array_at_ref"]);
        self.aliases.borrow_mut().push((
            name.clone(),
            Alias {
                template,
                items,
                index: emitted,
                record,
            },
        ));
        Ok(true)
    }

    /// The element of alias `alias`'s array under its lock, as a place, and the code that
    /// reads `read(place)` under that lock.
    pub(super) fn alias_read(
        &self,
        alias: &str,
        field: &str,
        read: impl FnOnce(&str, Scalar) -> Result<String>,
    ) -> Result<String> {
        let (template, items, index, record) = {
            let aliases = self.aliases.borrow();
            let (_, found) = aliases
                .iter()
                .rev()
                .find(|(name, _)| name == alias)
                .expect("a bound alias");
            (
                found.template.clone(),
                found.items.clone(),
                found.index.clone(),
                found.record,
            )
        };
        let (ty, emitted) = self.field(record, field)?;
        let module = self.array_module();
        let place = format!(
            "self::{module}::at_ref(({items}).as_slice(), {index}).expect({UNWRAP_MESSAGE}).{emitted}"
        );
        let inner = read(&place, ty)?;
        Ok(template.replace(READ, &inner))
    }

    /// A field of an alias read as a value: copied out under the array's lock.
    pub(super) fn alias_field(&self, alias: &str, field: &str) -> Result<(Scalar, String)> {
        let mut found = Scalar::Void;
        let rust = self.alias_read(alias, field, |place, ty| {
            found = ty;
            Ok(if ty.is_owned() {
                format!("{place}.clone()")
            } else {
                place.to_owned()
            })
        })?;
        Ok((found, rust))
    }
}
