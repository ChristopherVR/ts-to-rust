//! Unions of object types told apart by a string, written as Rust enums (`Record::variants`, which
//! src/union-enums.mjs gives the records whose every use this module serves).
//!
//! A test of the tag is a pattern: `if s.kind === 'circle' { .. s.r .. }` becomes
//! `match s { Shape::Circle { r, .. } => .. }`, the fields bound by it read by name. Elsewhere the
//! fields are read through methods of the enum, made for those that are used.

use super::*;
use crate::ir::{Variant, Variants};

/// Stands before the reference in a place read through one, until `dereferenced`.
const REF: &str = "__TSR_REF ";
/// Stands where the methods of an enum go.
const METHODS: &str = "/*__TSR_METHODS ";

/// Writes the statements of a branch at a depth.
type WriteBranch<'a> = dyn Fn(&[Stmt], &mut Scopes, usize) -> Result<()> + 'a;

const TRUE: [u16; 4] = [116, 114, 117, 101];
const FALSE: [u16; 5] = [102, 97, 108, 115, 101];

fn of_value<'v>(variants: &'v Variants, value: &[u16]) -> Option<&'v Variant> {
    variants
        .members
        .iter()
        .find(|variant| variant.value == value)
}

/// Whether Clippy finds the variants' names repetitive: one has the enum's own, or all begin or end
/// with the same word (`BorderLeft`, `BorderRight`, `BorderTop`). They are the program's strings.
fn repeats_a_word(name: &str, variants: &Variants) -> bool {
    let first = |name: &str| {
        let end = name[1..]
            .find(|letter: char| letter.is_ascii_uppercase())
            .map_or(name.len(), |at| at + 1);
        name[..end].to_owned()
    };
    let last = |name: &str| {
        let start = name
            .rfind(|letter: char| letter.is_ascii_uppercase())
            .unwrap_or(0);
        name[start..].to_owned()
    };
    let names = || variants.members.iter().map(|variant| variant.name.as_str());
    let same = |words: Vec<String>| words.windows(2).all(|pair| pair[0] == pair[1]);
    names().any(|variant| variant.starts_with(name) || variant.ends_with(name))
        || same(names().map(first).collect())
        || same(names().map(last).collect())
}

/// The path of a variant, and its fields with their types.
type VariantPlaces = (String, Vec<(String, Scalar)>);

/// A test of an enum's tag: the local, its enum and the variants (by index) it holds for.
struct TagTest<'e> {
    local: &'e str,
    record: String,
    members: Vec<usize>,
}

impl<'m> Emitter<'m> {
    pub(super) fn enum_of(&self, ty: Scalar) -> Option<(String, &'m Variants)> {
        let name = ty.record_name()?;
        let variants = *self.enums.get(name.as_str())?;
        Some((name, variants))
    }

    /// The Rust name and type of a field of an enum, as its record has it.
    fn enum_field(&self, record: &str, name: &str) -> Result<(Scalar, String)> {
        let (ty, emitted) = self.field(Scalar::record(record), name)?;
        Ok((ty, emitted.to_owned()))
    }

    /// The type a variant holds a field in: an optional one of the record which it always has is bare.
    fn held_type(&self, record: &str, variant: &Variant, name: &str) -> Result<Scalar> {
        let (ty, _) = self.enum_field(record, name)?;
        Ok(match ty.defined() {
            Some(defined) if variant.required.iter().any(|field| field == name) => defined,
            _ => ty,
        })
    }

    fn held_fields<'v>(
        variants: &'v Variants,
        variant: &'v Variant,
    ) -> impl Iterator<Item = &'v String> {
        variant.fields.iter().filter(|name| **name != variants.tag)
    }

    /// About how many bytes a value of the type takes in an object that holds it.
    fn weight(&self, ty: Scalar) -> usize {
        if let Some(held) = ty.defined() {
            return self.weight(held) + 8;
        }
        if let Some((name, variants)) = self.enum_of(ty) {
            return self
                .variant_weights(&name, variants)
                .into_iter()
                .max()
                .unwrap_or(0)
                + 8;
        }
        if let Some(name) = ty.record_name() {
            return self.records.get(name.as_str()).map_or(24, |fields| {
                fields.iter().map(|(field, _)| self.weight(field.ty)).sum()
            });
        }
        match ty {
            Scalar::Bool => 1,
            Scalar::F64 => 8,
            _ if ty.class_name().is_some() => 8,
            _ if ty.dict_value().is_some() || ty.map_value().is_some() => 120,
            _ => 24,
        }
    }

    fn variant_weights(&self, name: &str, variants: &Variants) -> Vec<usize> {
        let held = |variant: &Variant| {
            Self::held_fields(variants, variant)
                .filter_map(|field| self.held_type(name, variant, field).ok())
                .map(|ty| self.weight(ty))
                .sum()
        };
        variants.members.iter().map(held).collect()
    }

    pub(super) fn enum_definition(&self, name: &str, variants: &Variants) -> Result<String> {
        let mut weights = self.variant_weights(name, variants);
        weights.sort_unstable();
        // (Clippy finds 200 bytes between the two largest too many. This is an estimate.)
        let uneven = matches!(weights.as_slice(), [.., second, largest] if largest - second > 120);
        let allowed: Vec<&str> = [
            (repeats_a_word(name, variants), "clippy::enum_variant_names"),
            (uneven, "clippy::large_enum_variant"),
        ]
        .into_iter()
        .filter_map(|(found, lint)| found.then_some(lint))
        .collect();
        let allowed = if allowed.is_empty() {
            String::new()
        } else {
            format!("#[allow({})]\n", allowed.join(", "))
        };
        let mut text =
            format!("\n{allowed}#[derive(Clone, Debug, PartialEq)]\npub enum {name} {{\n");
        for variant in &variants.members {
            let mut fields = Vec::new();
            for field in Self::held_fields(variants, variant) {
                let (_, emitted) = self.enum_field(name, field)?;
                let held = self.held_type(name, variant, field)?;
                fields.push(format!("        {emitted}: {held},\n"));
            }
            if fields.is_empty() {
                writeln!(text, "    {},", variant.name)
            } else {
                writeln!(text, "    {} {{\n{}    }},", variant.name, fields.concat())
            }
            .expect("writing to a String cannot fail");
        }
        write!(text, "}}\n{METHODS}{name}*/\n").expect("writing to a String cannot fail");
        Ok(text)
    }

    /// Whether every variant holds the field in the record's own type.
    fn shared_field(&self, record: &str, variants: &Variants, name: &str) -> Result<bool> {
        let (ty, _) = self.enum_field(record, name)?;
        for variant in &variants.members {
            if !variant.fields.iter().any(|field| field == name)
                || self.held_type(record, variant, name)? != ty
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn enum_read(&self, record: &str, name: &str, receiver: &str) -> Result<String> {
        self.enum_methods
            .borrow_mut()
            .insert((record.to_owned(), name.to_owned()));
        let (_, emitted) = self.enum_field(record, name)?;
        Ok(format!("{receiver}.{emitted}()"))
    }

    /// The reference a pattern around the read bound the field of a local to, with its type.
    fn bound_field(&self, input: &Expr, name: &str, scope: &Scopes) -> Option<(String, Scalar)> {
        let Expr::Variable { name: local } = input else {
            return None;
        };
        let key = format!("{local}.{name}");
        let at = |name: &str| {
            scope
                .frames
                .iter()
                .rposition(|frame| frame.contains_key(name))
        };
        // (Another local of the name hides the one the pattern took apart.)
        if at(&key)? < at(local)? {
            return None;
        }
        let bound = scope.get(&key)?;
        self.bound_used.borrow_mut().insert(key.clone());
        Some((scope.emitted(&key)?.to_owned(), bound.ty))
    }

    /// The place of a field of an enum that can be borrowed.
    pub(super) fn enum_place(
        &self,
        input: &Expr,
        name: &str,
        scope: &Scopes,
    ) -> Result<Option<(String, Scalar)>> {
        let Some((place, ty)) = self.place(input, scope)? else {
            return Ok(None);
        };
        let Some((record, variants)) = self.enum_of(ty) else {
            return Ok(None);
        };
        if name == variants.tag {
            return Ok(None);
        }
        let (ty, _) = self.enum_field(&record, name)?;
        if let Some((bound, held)) = self.bound_field(input, name, scope) {
            return Ok((held == ty).then(|| (format!("(*{REF}{bound})"), ty)));
        }
        if !self.shared_field(&record, variants, name)? {
            return Ok(None);
        }
        let read = self.enum_read(&record, name, &place)?;
        Ok(Some((format!("(*{REF}{read})"), ty)))
    }

    /// The place of a field of an enum whose variant TypeScript proved.
    pub(super) fn enum_unwrapped(
        &self,
        value: &Expr,
        scope: &Scopes,
    ) -> Result<Option<(String, Scalar)>> {
        let Expr::Field { input, name } = value else {
            return Ok(None);
        };
        let Some((place, ty)) = self.place(input, scope)? else {
            return Ok(None);
        };
        let Some((record, variants)) = self.enum_of(ty) else {
            return Ok(None);
        };
        let (ty, _) = self.enum_field(&record, name)?;
        let Some(defined) = ty.defined() else {
            return Ok(None);
        };
        if let Some((bound, held)) = self.bound_field(input, name, scope) {
            return Ok((held == defined).then(|| (format!("(*{REF}{bound})"), defined)));
        }
        if !defined.is_owned() || self.shared_field(&record, variants, name)? {
            return Ok(None);
        }
        let read = self.enum_read(&record, name, &place)?;
        Ok(Some((
            format!("(*{REF}{read}.expect({UNWRAP_MESSAGE}))"),
            defined,
        )))
    }

    /// The value of a field of an enum that has no place.
    pub(super) fn enum_value(
        &self,
        input: &Expr,
        name: &str,
        scope: &Scopes,
    ) -> Result<Option<Rendered>> {
        let Some((record, variants)) = self.enum_of(self.expression_type(input, scope)?) else {
            return Ok(None);
        };
        if name == variants.tag && variants.boolean {
            let (receiver, _) = self.receiver(input, scope)?;
            let Some(variant) = of_value(variants, &TRUE) else {
                return invalid(format!("enum {record} has no variant for true"));
            };
            let pattern = Self::bare_pattern(&record, variants, variant);
            return Ok(Some(Rendered {
                ty: Scalar::Bool,
                rust: format!("::core::matches!({receiver}, {pattern})"),
            }));
        }
        if name == variants.tag {
            let tag = self.enum_tag(input, name, scope)?.expect("an enum's tag");
            return Ok(Some(Rendered {
                ty: Scalar::Text,
                rust: format!("{tag}.to_vec()"),
            }));
        }
        let (ty, _) = self.enum_field(&record, name)?;
        if let Some((bound, held)) = self.bound_field(input, name, scope) {
            // (Bound bare, and read as the optional field the record has.)
            let value = if held.is_owned() {
                format!("{bound}.clone()")
            } else {
                format!("*{bound}")
            };
            return Ok(Some(Rendered {
                ty,
                rust: format!("::core::option::Option::Some({value})"),
            }));
        }
        let (receiver, _) = self.receiver(input, scope)?;
        let shared = self.shared_field(&record, variants, name)?;
        let read = self.enum_read(&record, name, &receiver)?;
        Ok(Some(Rendered {
            ty,
            rust: if shared {
                format!("{read}.clone()")
            } else if ty.defined().unwrap_or(ty).is_owned() {
                format!("{read}.cloned()")
            } else {
                read
            },
        }))
    }

    /// The tag of an enum as a `&'static [u16]`.
    pub(super) fn enum_tag(
        &self,
        input: &Expr,
        name: &str,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let Some((record, variants)) = self.enum_of(self.expression_type(input, scope)?) else {
            return Ok(None);
        };
        if name != variants.tag || variants.boolean {
            return Ok(None);
        }
        let (receiver, _) = self.receiver(input, scope)?;
        Ok(Some(self.enum_read(&record, name, &receiver)?))
    }

    /// `s.kind === 'circle'` as `matches!(s, Shape::Circle { .. })`.
    pub(super) fn enum_comparison(
        &self,
        left: &Expr,
        right: &Expr,
        negate: bool,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let (Expr::Field { input, name }, Expr::TextLiteral { units }) = (left, right) else {
            return Ok(None);
        };
        let Some((record, variants)) = self.enum_of(self.expression_type(input, scope)?) else {
            return Ok(None);
        };
        if *name != variants.tag {
            return Ok(None);
        }
        let Some(variant) = variants
            .members
            .iter()
            .find(|variant| variant.value == *units)
        else {
            return Ok(None);
        };
        let (receiver, _) = self.receiver(input, scope)?;
        Ok(Some(format!(
            "{}::core::matches!({receiver}, {})",
            if negate { "!" } else { "" },
            Self::bare_pattern(&record, variants, variant)
        )))
    }

    /// `m.dir === 'up'` of a union of strings that may be missing, as
    /// `matches!(m.dir, Some(Dir::Up))`.
    pub(super) fn optional_enum_comparison(
        &self,
        left: &Expr,
        right: &Expr,
        negate: bool,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let Expr::TextLiteral { units } = right else {
            return Ok(None);
        };
        let Some(defined) = self.expression_type(left, scope)?.defined() else {
            return Ok(None);
        };
        let Some((record, variants)) = self.enum_of(defined) else {
            return Ok(None);
        };
        let Some(variant) = of_value(variants, units) else {
            return invalid(format!("enum {record} has no such variant"));
        };
        let value = match self.place(left, scope)? {
            Some((place, _)) => place,
            None => self.expression(left, scope)?.rust,
        };
        Ok(Some(format!(
            "{}::core::matches!({value}, ::core::option::Option::Some({}))",
            if negate { "!" } else { "" },
            Self::bare_pattern(&record, variants, variant)
        )))
    }

    /// The variants of an enum: the path of each, and its fields with their types.
    pub(super) fn enum_places(
        &self,
        record: &str,
        variants: &Variants,
    ) -> Result<Vec<VariantPlaces>> {
        let fields = |variant: &Variant| {
            Self::held_fields(variants, variant)
                .map(|name| {
                    let (_, emitted) = self.enum_field(record, name)?;
                    Ok((emitted.to_owned(), self.held_type(record, variant, name)?))
                })
                .collect::<Result<Vec<_>>>()
        };
        variants
            .members
            .iter()
            .map(|variant| Ok((format!("{record}::{}", variant.name), fields(variant)?)))
            .collect()
    }

    fn bare_pattern(record: &str, variants: &Variants, variant: &Variant) -> String {
        if Self::held_fields(variants, variant).next().is_none() {
            format!("{record}::{}", variant.name)
        } else {
            format!("{record}::{} {{ .. }}", variant.name)
        }
    }

    pub(super) fn enum_literal(
        &self,
        record: &str,
        variants: &Variants,
        values: &[Expr],
        scope: &Scopes,
    ) -> Result<String> {
        let value_of = |name: &str| {
            let declared = &self.records[record];
            let index = declared.iter().position(|(field, _)| field.name == name);
            index.and_then(|index| values.get(index)).ok_or_else(|| {
                CompileError::InvalidIr(format!("enum {record} literal has no field {name}"))
            })
        };
        let value = match value_of(&variants.tag)? {
            Expr::TextLiteral { units } => units.clone(),
            Expr::Literal { value, .. } if variants.boolean => value.encode_utf16().collect(),
            _ => return invalid(format!("enum {record} literal requires a constant tag")),
        };
        let Some(variant) = of_value(variants, &value) else {
            return invalid(format!("enum {record} has no such variant"));
        };
        let mut fields = Vec::new();
        for name in Self::held_fields(variants, variant) {
            let (ty, emitted) = self.enum_field(record, name)?;
            let held = self.held_type(record, variant, name)?;
            let value = match value_of(name)? {
                Expr::Some { value } if held != ty => {
                    self.owned_value(value, scope)?.expect(held, "enum field")?
                }
                // (The same field of an object known to be of the variant.)
                value
                    if held != ty
                        && let Some((place, found)) = self.enum_unwrapped(value, scope)?
                        && found == held =>
                {
                    if held.is_owned() {
                        format!("{place}.clone()")
                    } else {
                        place
                    }
                }
                value => {
                    let rust = self.owned_value(value, scope)?.expect(ty, "enum field")?;
                    if held == ty {
                        rust
                    } else {
                        format!("{rust}.expect({UNWRAP_MESSAGE})")
                    }
                }
            };
            fields.push(if value == emitted {
                value
            } else {
                format!("{emitted}: {value}")
            });
        }
        Ok(if fields.is_empty() {
            format!("{record}::{}", variant.name)
        } else {
            format!("{record}::{} {{ {} }}", variant.name, fields.join(", "))
        })
    }

    /// The test of a boolean tag (see `tag_test`).
    fn flag_test<'e>(
        &self,
        input: &'e Expr,
        name: &str,
        is: bool,
        scope: &Scopes,
    ) -> Option<TagTest<'e>> {
        let Expr::Variable { name: local } = input else {
            return None;
        };
        let held = scope.get(local)?;
        let (record, variants) = self.enum_of(held.ty)?;
        if held.mutable
            || !variants.boolean
            || *name != variants.tag
            || self.alias_of(input).is_some()
        {
            return None;
        }
        let value: &[u16] = if is { &TRUE } else { &FALSE };
        let member = variants
            .members
            .iter()
            .position(|variant| variant.value == value)?;
        Some(TagTest {
            local,
            record,
            members: vec![member],
        })
    }

    /// The test of a tag of a local no statement assigns, alone or with others of the local (`||`).
    fn tag_test<'e>(&self, test: &'e Expr, scope: &Scopes) -> Option<TagTest<'e>> {
        match test {
            // (`r.ok`, `!r.ok` and `r.ok === true`.)
            Expr::Field { input, name } => self.flag_test(input, name, true, scope),
            Expr::Unary {
                op: Unary::Not,
                value,
            } if let Expr::Field { input, name } = &**value => {
                self.flag_test(input, name, false, scope)
            }
            Expr::Binary {
                op: Binary::Eq | Binary::RustEq,
                left,
                right,
            } if let (Expr::Field { input, name }, Expr::Literal { value, .. }) =
                (&**left, &**right)
                && matches!(value.as_str(), "true" | "false") =>
            {
                self.flag_test(input, name, value == "true", scope)
            }
            Expr::Binary {
                op: Binary::Eq | Binary::RustEq,
                left,
                right,
            } => {
                let (Expr::Field { input, name }, Expr::TextLiteral { units }) =
                    (&**left, &**right)
                else {
                    return None;
                };
                let Expr::Variable { name: local } = &**input else {
                    return None;
                };
                let held = scope.get(local)?;
                let (record, variants) = self.enum_of(held.ty)?;
                if held.mutable || *name != variants.tag || self.alias_of(input).is_some() {
                    return None;
                }
                let member = variants
                    .members
                    .iter()
                    .position(|variant| variant.value == *units)?;
                Some(TagTest {
                    local,
                    record,
                    members: vec![member],
                })
            }
            Expr::Binary {
                op: Binary::Or,
                left,
                right,
            } => {
                let mut left = self.tag_test(left, scope)?;
                let right = self.tag_test(right, scope)?;
                if left.local != right.local {
                    return None;
                }
                left.members.extend(right.members);
                Some(left)
            }
            _ => None,
        }
    }

    /// Renders what runs where a local is known to be one of `members`, its fields bound by name when
    /// it is the only one. Returns the pattern.
    fn under_pattern(
        &self,
        test: &TagTest<'_>,
        members: &[usize],
        scope: &mut Scopes,
        render: impl FnOnce(&mut Scopes) -> Result<()>,
    ) -> Result<String> {
        let variants = self.enums[test.record.as_str()];
        let patterns = |members: &[usize]| {
            members
                .iter()
                .map(|member| {
                    Self::bare_pattern(&test.record, variants, &variants.members[*member])
                })
                .collect::<Vec<_>>()
                .join(" | ")
        };
        let [member] = members else {
            render(scope)?;
            return Ok(patterns(members));
        };
        let variant = &variants.members[*member];
        scope.enter();
        let mut bound = Vec::new();
        for name in Self::held_fields(variants, variant) {
            let (_, emitted) = self.enum_field(&test.record, name)?;
            let ty = self.held_type(&test.record, variant, name)?;
            let mut local = emitted.clone();
            while scope.uses_emitted(&local) || self.uses_global_name(&local) {
                local.push('_');
            }
            let key = format!("{}.{name}", test.local);
            let frame = scope.frames.last_mut().expect("entered a scope");
            frame.insert(
                key.clone(),
                (
                    Local {
                        ty,
                        mutable: false,
                        borrowed: true,
                    },
                    local.clone(),
                ),
            );
            bound.push((key, emitted, local));
        }
        // (An outer pattern over the same local may have noted the same names.)
        let outer: Vec<_> = bound
            .iter()
            .filter(|(key, ..)| self.bound_used.borrow_mut().remove(key))
            .map(|(key, ..)| key.clone())
            .collect();
        let rendered = render(scope);
        scope.exit();
        let mut used = Vec::new();
        for (key, emitted, local) in &bound {
            if self.bound_used.borrow_mut().remove(key) {
                used.push(if emitted == local {
                    local.clone()
                } else {
                    format!("{emitted}: {local}")
                });
            }
        }
        self.bound_used.borrow_mut().extend(outer);
        rendered?;
        if used.is_empty() {
            return Ok(patterns(members));
        }
        if used.len() < bound.len() {
            used.push("..".to_owned());
        }
        Ok(format!(
            "{}::{} {{ {} }}",
            test.record,
            variant.name,
            used.join(", ")
        ))
    }

    /// The local as the value a pattern takes apart.
    fn scrutinee(&self, local: &str, scope: &Scopes) -> String {
        let emitted = self.emitted_name(local, scope);
        if scope.get(local).is_some_and(|local| local.borrowed) {
            emitted.to_owned()
        } else {
            format!("&{emitted}")
        }
    }

    /// An `if` over the tag of a local, with the `else if`s over the same one: a `match`. Returns
    /// whether it was written; `render` writes a branch.
    pub(super) fn enum_if(
        &self,
        test: &Expr,
        yes: &[Stmt],
        no: Option<&[Stmt]>,
        scope: &mut Scopes,
        depth: usize,
        render: &WriteBranch<'_>,
    ) -> Result<bool> {
        let Some(first) = self.tag_test(test, scope) else {
            return Ok(false);
        };
        let total = self.enums[first.record.as_str()].members.len();
        let mut left: Vec<usize> = (0..total).collect();
        let mut arms: Vec<(Vec<usize>, &[Stmt])> = Vec::new();
        let mut rest = no.filter(|no| !no.is_empty());
        let mut take = |members: Vec<usize>, body| {
            // (A variant an earlier branch took does not reach this one.)
            let members: Vec<usize> = members.into_iter().filter(|m| left.contains(m)).collect();
            left.retain(|member| !members.contains(member));
            if !members.is_empty() {
                arms.push((members, body));
            }
        };
        take(first.members.clone(), yes);
        while let Some([Stmt::If { test, yes, no }]) = rest
            && let Some(next) = self.tag_test(test, scope)
            && next.local == first.local
        {
            take(next.members, yes);
            rest = no.as_deref().filter(|no| !no.is_empty());
        }
        let start = self.output.borrow().len();
        let abandon = |this: &Self| this.output.borrow_mut().truncate(start);
        // A reference into the local is not held while a function waits.
        let waits = |this: &Self| this.output.borrow()[start..].contains(".await");
        let subject = self.scrutinee(first.local, scope);
        if arms.len() == 1 && rest.is_none() {
            let (members, body) = &arms[0];
            let pattern =
                self.under_pattern(&first, members, scope, |scope| render(body, scope, depth))?;
            if waits(self) {
                abandon(self);
                return Ok(false);
            }
            let bare = self.under_pattern(&first, members, scope, |_| Ok(()))?;
            let header = if pattern == bare {
                format!(
                    "if ::core::matches!({}, {pattern}) {{",
                    self.emitted_name(first.local, scope)
                )
            } else {
                format!("if let {pattern} = {subject} {{")
            };
            let line = format!("{}{header}\n", "    ".repeat(depth));
            self.output.borrow_mut().insert_str(start, &line);
            self.line(depth, "}");
            return Ok(true);
        }
        let rest_body = match rest {
            // Every variant has its arm: nothing reaches the rest.
            _ if left.is_empty() => None,
            Some(body) => Some((left.clone(), body)),
            None => Some((left.clone(), &[][..])),
        };
        self.line(depth, &format!("match {subject} {{"));
        let inner = depth + 1;
        for (members, body) in arms.iter().map(|(members, body)| (members, *body)) {
            let at = self.output.borrow().len();
            let pattern =
                self.under_pattern(&first, members, scope, |scope| render(body, scope, inner))?;
            let line = format!("{}{pattern} => {{\n", "    ".repeat(inner));
            self.output.borrow_mut().insert_str(at, &line);
            self.line(inner, "}");
        }
        if let Some((members, body)) = rest_body {
            if body.is_empty() {
                self.line(inner, "_ => {}");
            } else {
                let at = self.output.borrow().len();
                let pattern = self
                    .under_pattern(&first, &members, scope, |scope| render(body, scope, inner))?;
                let pattern = if members.len() == 1 { &pattern } else { "_" };
                let line = format!("{}{pattern} => {{\n", "    ".repeat(inner));
                self.output.borrow_mut().insert_str(at, &line);
                self.line(inner, "}");
            }
        }
        self.line(depth, "}");
        if waits(self) {
            abandon(self);
            return Ok(false);
        }
        Ok(true)
    }

    /// `s.kind === 'circle' ? s.r : 0`, as a `match`.
    pub(super) fn enum_conditional(
        &self,
        test: &Expr,
        yes: &Expr,
        no: &Expr,
        scope: &Scopes,
    ) -> Result<Option<Rendered>> {
        let Some(first) = self.tag_test(test, scope) else {
            return Ok(None);
        };
        let total = self.enums[first.record.as_str()].members.len();
        let mut left: Vec<usize> = (0..total).collect();
        let mut arms: Vec<(Vec<usize>, &Expr)> = Vec::new();
        let (mut members, mut yes, mut rest) = (first.members.clone(), yes, no);
        loop {
            members.retain(|member| left.contains(member));
            left.retain(|member| !members.contains(member));
            if !members.is_empty() {
                arms.push((members, yes));
            }
            let Expr::Conditional {
                test,
                yes: next_yes,
                no: next_no,
            } = rest
            else {
                break;
            };
            let Some(next) = self
                .tag_test(test, scope)
                .filter(|next| next.local == first.local)
            else {
                break;
            };
            (members, yes, rest) = (next.members, next_yes, next_no);
        }
        let any = left.len() > 1;
        if !left.is_empty() {
            arms.push((left, rest));
        }
        let count = arms.len();
        let mut ty = None;
        let mut text = format!("match {} {{ ", self.scrutinee(first.local, scope));
        for (index, (members, value)) in arms.into_iter().enumerate() {
            let mut made = String::new();
            let pattern = self.under_pattern(&first, &members, &mut scope.clone(), |scope| {
                let value = self.expression(value, scope)?;
                let ty = *ty.get_or_insert(value.ty);
                made = value.expect(ty, "conditional branch")?;
                Ok(())
            })?;
            let pattern = if any && index + 1 == count {
                "_"
            } else {
                &pattern
            };
            write!(text, "{pattern} => {{ {made} }} ").expect("writing to a String cannot fail");
        }
        text.push('}');
        if text.contains(".await") {
            return Ok(None);
        }
        let ty = ty.expect("a branch of a conditional");
        Ok(Some(Rendered { ty, rust: text }))
    }

    /// `s.kind === 'rect' && s.w > s.h`, as `matches!(s, Shape::Rect { w, h } if w > h)`.
    pub(super) fn enum_guard(
        &self,
        left: &Expr,
        right: &Expr,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let mut terms = vec![right];
        let mut test = left;
        while let Expr::Binary {
            op: Binary::And,
            left,
            right,
        } = test
        {
            terms.push(right);
            test = left;
        }
        let Some(first) = self.tag_test(test, scope) else {
            return Ok(None);
        };
        let mut guard: Option<String> = None;
        let pattern = self.under_pattern(&first, &first.members, &mut scope.clone(), |scope| {
            for term in terms.iter().rev() {
                let term = self
                    .render_expression(term, scope, true)?
                    .expect(Scalar::Bool, "condition")?;
                guard = Some(match guard.take() {
                    Some(before) => format!("({before}) && ({term})"),
                    None => term,
                });
            }
            Ok(())
        })?;
        let guard = guard.expect("a condition after the test");
        let bare = self.under_pattern(&first, &first.members, &mut scope.clone(), |_| Ok(()))?;
        if pattern == bare || guard.contains(".await") {
            return Ok(None);
        }
        Ok(Some(format!(
            "::core::matches!({}, {pattern} if {guard})",
            self.scrutinee(first.local, scope)
        )))
    }

    /// The finished output with the methods of its enums, and its references written plainly.
    pub(super) fn with_enum_methods(&self, output: &str) -> Result<String> {
        if self.enums.is_empty() {
            return Ok(output.to_owned());
        }
        let used = self.enum_methods.borrow();
        let mut text = dereferenced(output);
        for (name, variants) in &self.enums {
            let mut methods = String::new();
            for (field, _) in &self.records[name] {
                if !used.contains(&((*name).to_owned(), field.name.clone())) {
                    continue;
                }
                methods.push_str(&self.enum_method(name, variants, &field.name)?);
            }
            let methods = if methods.is_empty() {
                methods
            } else {
                format!("\nimpl {name} {{\n{methods}}}\n")
            };
            text = text.replace(&format!("{METHODS}{name}*/\n"), &methods);
        }
        Ok(text)
    }

    fn enum_method(&self, record: &str, variants: &Variants, name: &str) -> Result<String> {
        let (ty, emitted) = self.enum_field(record, name)?;
        let mut arms = String::new();
        let result;
        if name == variants.tag {
            result = "&'static [::core::primitive::u16]".to_owned();
            for variant in &variants.members {
                let pattern = Self::bare_pattern("Self", variants, variant);
                writeln!(
                    arms,
                    "            {pattern} => {},",
                    literals::text_slice(&variant.value)
                )
                .expect("writing to a String cannot fail");
            }
        } else {
            let shared = self.shared_field(record, variants, name)?;
            let defined = ty.defined().unwrap_or(ty);
            result = if shared {
                format!("&{ty}")
            } else if defined.is_owned() {
                format!("::core::option::Option<&{defined}>")
            } else {
                format!("::core::option::Option<{defined}>")
            };
            // The variants whose field is read the same way are one arm.
            let mut groups: Vec<(String, Vec<String>)> = Vec::new();
            for variant in &variants.members {
                let holds = variant.fields.iter().any(|field| field == name);
                let more = if Self::held_fields(variants, variant).count() > 1 {
                    ", .."
                } else {
                    ""
                };
                let (pattern, value) = if !holds {
                    ("_".to_owned(), "::core::option::Option::None".to_owned())
                } else {
                    let bare = self.held_type(record, variant, name)? != ty;
                    let value = match (shared, bare, defined.is_owned()) {
                        (true, ..) => emitted.clone(),
                        (_, true, true) => format!("::core::option::Option::Some({emitted})"),
                        (_, true, false) => format!("::core::option::Option::Some(*{emitted})"),
                        (_, false, true) => format!("{emitted}.as_ref()"),
                        (_, false, false) => format!("*{emitted}"),
                    };
                    (
                        format!("Self::{} {{ {emitted}{more} }}", variant.name),
                        value,
                    )
                };
                match groups.iter_mut().find(|(known, _)| *known == value) {
                    Some((_, patterns)) if pattern == "_" && !patterns.is_empty() => {}
                    Some((_, patterns)) => patterns.push(pattern),
                    None => groups.push((value, vec![pattern])),
                }
            }
            // (The variants without the field come last.)
            groups.sort_by_key(|(_, patterns)| patterns[0] == "_");
            for (value, patterns) in groups {
                writeln!(arms, "            {} => {value},", patterns.join(" | "))
                    .expect("writing to a String cannot fail");
            }
        }
        Ok(format!(
            "    pub fn {emitted}(&self) -> {result} {{\n        match self {{\n{arms}        }}\n    }}\n"
        ))
    }
}

/// Whether the value is a field a pattern bound, read through its reference.
pub(super) fn is_bound(value: &str) -> bool {
    value
        .strip_prefix("(*")
        .and_then(|rest| rest.strip_prefix(REF)?.strip_suffix(')'))
        .is_some_and(|name| {
            name.bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        })
}

/// Writes the places read through a reference plainly: `(*r).len()` is `r.len()`, `&(*r)` is `r`.
fn dereferenced(text: &str) -> String {
    let open = format!("(*{REF}");
    let mut text = text.to_owned();
    // (The last one first: one may stand within another.)
    while let Some(start) = text.rfind(&open) {
        let from = start + open.len();
        let mut depth = 1;
        let end = text[from..]
            .char_indices()
            .find_map(|(index, char)| {
                match char {
                    '(' => depth += 1,
                    ')' => depth -= 1,
                    _ => {}
                }
                (depth == 0).then_some(from + index)
            })
            .expect("a closed place");
        let inner = text[from..end].to_owned();
        let member = text[end + 1..].starts_with('.');
        let lent = text[..start].ends_with('&') && !text[..start].ends_with("&&");
        let (start, plain) = if member {
            (start, inner)
        } else if lent && !text[end + 1..].starts_with('[') {
            (start - 1, inner)
        } else if text[end + 1..].starts_with(['[', '?', '(']) {
            (start, format!("(*{inner})"))
        } else {
            (start, format!("*{inner}"))
        };
        text.replace_range(start..=end, &plain);
    }
    // (Those something has taken the parentheses of: `join_text!` borrows its parts.)
    text.replace(&format!("&*{REF}"), "")
        .replace(&format!("*{REF}"), "*")
}
