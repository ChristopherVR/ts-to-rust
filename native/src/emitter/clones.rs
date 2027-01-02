//! `structuredClone` of a value that holds shared handles: every array and object reached is
//! copied once, so that a copy holds one array wherever its original does.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashSet};

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, WeakOp};
use crate::types::Scalar;

/// What a clone may copy: the names of the classes that stand for plain arrays and objects (not
/// for instances, which would lose their prototype), and whether arrays may have extras (see
/// native/src/gap_extras.rs).
struct Plain<'a> {
    classes: &'a [String],
    extras: bool,
    /// Whether an object reached twice is copied twice.
    tree: bool,
    /// The functions copying the objects of a hierarchy that can hold each other, by its root.
    functions: RefCell<BTreeMap<String, String>>,
}

/// The copies made, by the address of the object each is of.
const CLONES: &str = "::std::collections::HashMap<usize, ::std::boxed::Box<dyn ::core::any::Any>>";

impl Emitter<'_> {
    /// `structuredClone(value)`; `classes` are the classes that stand for plain values.
    pub(super) fn clone_call(
        &self,
        op: WeakOp,
        args: &[Expr],
        classes: &[String],
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let [value] = args else {
            return invalid("structuredClone takes one value");
        };
        if !self.holds_handle(self.expression_type(value, scope)?, 0)? {
            return self.structured_clone(args, scope);
        }
        let plain = Plain {
            classes,
            extras: op == WeakOp::GapClone,
            tree: op == WeakOp::TreeClone,
            functions: RefCell::default(),
        };
        let (from, ty) = if let Some((place, ty)) = self.place(value, scope)? {
            // (A narrowed optional place, `x.as_ref().expect(..)`, is a reference already.)
            let borrowed = super::is_reference(value, &place)
                || matches!(value, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
            (
                if borrowed {
                    place
                } else {
                    super::borrowed_place(&place)
                },
                ty,
            )
        } else {
            let value = self.expression(value, scope)?;
            (format!("&{}", value.rust), value.ty)
        };
        let made = self.clone_of(ty, "__tsr_from", &plain, 0)?;
        let result = ty;
        let functions = plain.functions.into_inner();
        // (The functions take the copies made so far by reference.)
        let clones = if functions.is_empty() {
            format!(
                "let mut __tsr_clones: {CLONES} = ::std::collections::HashMap::new(); let _ = &mut __tsr_clones;"
            )
        } else {
            format!("let __tsr_clones: &mut {CLONES} = &mut ::std::collections::HashMap::new();")
        };
        let functions = functions.into_values().collect::<String>();
        Ok((
            ty,
            format!(
                "{{ {functions}let __tsr_from = {from}; {clones} let __tsr_copy: {result} = {made}; __tsr_copy }}"
            ),
        ))
    }

    /// Whether a value of the type holds a handle: a shared object, a Date or a dynamic value.
    pub(super) fn holds_handle(&self, ty: Scalar, depth: usize) -> Result<bool> {
        if depth > 64 {
            return invalid(format!(
                "structuredClone cannot copy {ty}, which holds itself"
            ));
        }
        if ty.class_name().is_some() || ty == Scalar::date() || ty == Scalar::dynamic() {
            return Ok(true);
        }
        if let Some(inner) = ty
            .defined()
            .or_else(|| ty.element())
            .or_else(|| ty.dict_value())
        {
            return self.holds_handle(inner, depth + 1);
        }
        if let Some(key) = ty.map_key() {
            return Ok(self.holds_handle(key, depth + 1)?
                || match ty.map_value() {
                    Some(value) => self.holds_handle(value, depth + 1)?,
                    None => false,
                });
        }
        if let Some(members) = ty.union_members() {
            for member in members {
                if self.holds_handle(member, depth + 1)? {
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        if let Some(fields) = ty
            .record_name()
            .and_then(|name| self.records.get(name.as_str()))
        {
            for (field, _) in fields {
                if self.holds_handle(field.ty, depth + 1)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// An owned copy of the value the reference `from` names.
    fn clone_of(&self, ty: Scalar, from: &str, plain: &Plain, depth: usize) -> Result<String> {
        if !self.holds_handle(ty, 0)? {
            if !self.clonable_value(ty) {
                return invalid(format!("structuredClone cannot copy {ty}"));
            }
            return Ok(format!("::std::borrow::ToOwned::to_owned({from})"));
        }
        if depth > 64 {
            return invalid(format!(
                "structuredClone cannot copy {ty}, which holds itself"
            ));
        }
        if ty == Scalar::date() {
            return Ok(if plain.tree {
                format!("{from}.copy()")
            } else {
                format!(
                    "{{ let __tsr_known_{depth} = __tsr_clones.get(&{from}.identity()).and_then(|known| known.downcast_ref::<{ty}>()).cloned(); if let ::core::option::Option::Some(__tsr_known) = __tsr_known_{depth} {{ __tsr_known }} else {{ let __tsr_made_{depth} = {from}.copy(); __tsr_clones.insert({from}.identity(), ::std::boxed::Box::new(__tsr_made_{depth}.clone())); __tsr_made_{depth} }} }}"
                )
            });
        }
        if ty == Scalar::dynamic() {
            // (Dynamic values keep the copies made of them in a map of their own.)
            return Ok(if plain.tree {
                format!("{from}.tree_clone()")
            } else {
                format!(
                    "match __tsr_clones.entry(0).or_insert_with(|| ::std::boxed::Box::new(::std::collections::HashMap::<usize, {ty}>::new())).downcast_mut::<::std::collections::HashMap<usize, {ty}>>() {{ ::core::option::Option::Some(__tsr_values) => {from}.structured_clone(__tsr_values), ::core::option::Option::None => unreachable!() }}"
                )
            });
        }
        // `structuredClone` copies a Map or a Set in a tree, with what it holds.
        if plain.tree && ty.map_key().is_some() {
            let shared = Plain {
                classes: plain.classes,
                extras: false,
                tree: false,
                functions: RefCell::default(),
            };
            let made = self.clone_of(ty, from, &shared, depth)?;
            let functions = shared
                .functions
                .into_inner()
                .into_values()
                .collect::<String>();
            return Ok(format!(
                "{{ {functions}let __tsr_clones: &mut {CLONES} = &mut ::std::collections::HashMap::new(); let _ = &__tsr_clones; {made} }}"
            ));
        }
        let next = format!("__tsr_part_{depth}");
        if let Some(inner) = ty.defined() {
            let made = self.clone_of(inner, &next, plain, depth + 1)?;
            return Ok(format!("{from}.as_ref().map(|{next}| {made})"));
        }
        if let Some(element) = ty.element() {
            let made = self.clone_of(element, &next, plain, depth + 1)?;
            return Ok(format!(
                "{from}.iter().map(|{next}| {made}).collect::<::std::vec::Vec<_>>()"
            ));
        }
        if let Some((name, variants)) = self.enum_of(ty) {
            let mut arms = Vec::new();
            let all = self.enum_places(&name, variants)?;
            for (path, fields) in &all {
                let (mut changes, mut bound) = (String::new(), Vec::new());
                for (field, held) in fields {
                    if self.holds_handle(*held, 0)? {
                        let made = self.clone_of(*held, &next, plain, depth + 1)?;
                        changes += &format!("*{field} = {{ let {next} = &*{field}; {made} }}; ");
                        bound.push(field.as_str());
                    } else if !self.clonable_value(*held) {
                        return invalid(format!("structuredClone cannot copy {held}"));
                    }
                }
                if !bound.is_empty() {
                    let rest = if bound.len() < fields.len() {
                        ", .."
                    } else {
                        ""
                    };
                    let pattern = format!("{path} {{ {}{rest} }}", bound.join(", "));
                    arms.push((pattern, changes));
                }
            }
            let copy = format!("__tsr_record_{depth}");
            let change = match arms.as_slice() {
                [(pattern, changes)] if all.len() > 1 => {
                    format!("if let {pattern} = &mut {copy} {{ {changes}}}")
                }
                _ => {
                    let other = if arms.len() < all.len() {
                        "_ => {} "
                    } else {
                        ""
                    };
                    let arms: String = arms
                        .iter()
                        .map(|(pattern, changes)| format!("{pattern} => {{ {changes}}} "))
                        .collect();
                    format!("match &mut {copy} {{ {arms}{other}}}")
                }
            };
            return Ok(format!(
                "{{ let mut {copy} = {from}.clone(); {change} {copy} }}"
            ));
        }
        if let Some(fields) = ty
            .record_name()
            .and_then(|name| self.records.get(name.as_str()))
        {
            let mut text = format!("{{ let mut __tsr_record_{depth} = {from}.clone(); ");
            for (field, emitted) in fields {
                if self.holds_handle(field.ty, 0)? {
                    let made = self.clone_of(field.ty, &next, plain, depth + 1)?;
                    text += &format!(
                        "__tsr_record_{depth}.{emitted} = {{ let {next} = &{from}.{emitted}; {made} }}; "
                    );
                } else if !self.clonable_value(field.ty) {
                    return invalid(format!("structuredClone cannot copy {}", field.ty));
                }
            }
            return Ok(format!("{text}__tsr_record_{depth} }}"));
        }
        if let Some(members) = ty.union_members() {
            let mut arms = String::new();
            for member in members {
                let Some(variant) = ty.union_variant(member) else {
                    return invalid(format!("structuredClone cannot copy {ty}"));
                };
                let made = self.clone_of(member, &next, plain, depth + 1)?;
                let path = super::union_path(ty);
                arms += &format!("{path}::{variant}({next}) => {path}::{variant}({made}), ");
            }
            return Ok(format!("match {from} {{ {arms}}}"));
        }
        if let Some(value) = ty.dict_value() {
            self.require_helpers(&["dict_keys", "dict_values"]);
            let made = self.clone_of(value, &next, plain, depth + 1)?;
            return Ok(format!(
                "{ty}::from_entries({from}.keys().into_iter().zip({from}.values().iter()).map(|(__tsr_key, {next})| (__tsr_key, {made})).collect())",
                ty = turbofish(ty)
            ));
        }
        if let Some(key) = ty.map_key().filter(|_| ty.is_set()) {
            let made = self.clone_of(key, &next, plain, depth + 1)?;
            return Ok(format!(
                "{ty}::from_values({from}.iter().map(|{next}| {made}).collect())",
                ty = turbofish(ty)
            ));
        }
        if let (Some(key), Some(value)) = (ty.map_key(), ty.map_value()) {
            let made_key = self.clone_of(key, "__tsr_key", plain, depth + 1)?;
            let made = self.clone_of(value, &next, plain, depth + 1)?;
            return Ok(format!(
                "{ty}::from_entries({from}.iter().map(|(__tsr_key, {next})| ({made_key}, {made})).collect())",
                ty = turbofish(ty)
            ));
        }
        let Some(root) = ty.class_name().filter(|root| {
            let variants = self.variants(root);
            !variants.is_empty()
                && variants
                    .iter()
                    .all(|variant| plain.classes.iter().any(|class| class == variant))
        }) else {
            return invalid(format!("structuredClone cannot copy {ty}"));
        };
        // (A union of object types held as objects is a class with none of its own objects.)
        if self.variants(&root) != [root.as_str()] || self.holds_itself(&root) {
            self.clone_function(&root, plain)?;
            return Ok(format!(
                "__tsr_clone_{}({from}, __tsr_clones)",
                root.to_lowercase()
            ));
        }
        let mut reads = String::new();
        let mut values = Vec::new();
        for (at, (field, emitted)) in self.classes[root.as_str()].chain.iter().enumerate() {
            let held = format!("__tsr_held_{depth}_{at}");
            reads += &format!(
                "let {held} = __tsr_handle_{depth}.with(|o| ::std::borrow::ToOwned::to_owned(o.ref_{emitted}())); "
            );
            let part = format!("__tsr_part_{depth}");
            let made = self.clone_of(field.ty, &part, plain, depth + 1)?;
            values.push(format!("{emitted}: {{ let {part} = &{held}; {made} }}"));
        }
        if plain.tree {
            return Ok(format!(
                "{{ let __tsr_handle_{depth}: {root} = {from}.clone(); {reads}let __tsr_made_{depth}: {root} = self::__tsr_object::Handle::new({root}TsrObject::{root} {{ {} }}); __tsr_made_{depth} }}",
                values.join(", ")
            ));
        }
        let mut extras = String::new();
        if plain.extras
            && let Ok((items, ..)) = self.class_field(&root, "items")
            && let Some(element) = items
                .element()
                .filter(|element| element.defined().is_some())
        {
            let made = self.clone_of(element, &next, plain, depth + 1)?;
            extras = format!(
                "let __tsr_extras_{depth} = self::__tsr_gaps::extras::<{ty}, {element}>(&__tsr_handle_{depth}); for (__tsr_key, {next}) in &__tsr_extras_{depth}.props {{ let __tsr_value = {made}; self::__tsr_gaps::put::<{ty}, {element}>(&__tsr_made_{depth}, *__tsr_key, __tsr_value); }} for &__tsr_at in &__tsr_extras_{depth}.stored {{ self::__tsr_gaps::mark::<{ty}, {element}>(&__tsr_made_{depth}, __tsr_at as f64); }} "
            );
        }
        Ok(format!(
            "{{ let __tsr_handle_{depth}: {root} = {from}.clone(); let __tsr_known_{depth} = __tsr_clones.get(&__tsr_handle_{depth}.address()).and_then(|known| known.downcast_ref::<{root}>()).cloned(); if let ::core::option::Option::Some(__tsr_known) = __tsr_known_{depth} {{ __tsr_known }} else {{ {reads}let __tsr_made_{depth}: {root} = self::__tsr_object::Handle::new({root}TsrObject::{root} {{ {} }}); {extras}__tsr_clones.insert(__tsr_handle_{depth}.address(), ::std::boxed::Box::new(__tsr_made_{depth}.clone())); __tsr_made_{depth} }} }}",
            values.join(", ")
        ))
    }

    /// Whether an object of the hierarchy can hold another of it, through any others.
    fn holds_itself(&self, root: &str) -> bool {
        let mut seen = HashSet::new();
        let mut pending = vec![root.to_owned()];
        while let Some(next) = pending.pop() {
            let mut reached = HashSet::new();
            for class in self.hierarchy(&next) {
                for (field, _) in &self.classes[class].chain {
                    self.handle_roots(field.ty, &mut reached, &mut Vec::new());
                }
            }
            if reached.contains(root) {
                return true;
            }
            for other in reached {
                if self.classes.contains_key(other.as_str()) && seen.insert(other.clone()) {
                    pending.push(other);
                }
            }
        }
        false
    }

    /// Adds the function copying an object of the hierarchy of `root`. The copy is made of what
    /// the object holds and known before what it holds is copied, so that an object which holds
    /// itself has a copy which does.
    fn clone_function(&self, root: &str, plain: &Plain) -> Result<()> {
        if plain.functions.borrow().contains_key(root) {
            return Ok(());
        }
        plain
            .functions
            .borrow_mut()
            .insert(root.to_owned(), String::new());
        let mut made = String::new();
        let mut parts = String::new();
        for variant in self.variants(root) {
            let object = format!("{root}TsrObject::{variant}");
            let chain = &self.classes[variant].chain;
            let names = chain
                .iter()
                .map(|(_, emitted)| emitted.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            let copies = chain
                .iter()
                .map(|(_, emitted)| {
                    format!("{emitted}: ::std::borrow::ToOwned::to_owned({emitted})")
                })
                .collect::<Vec<_>>()
                .join(", ");
            made += &format!("{object} {{ {names} }} => {object} {{ {copies} }}, ");
            for (field, emitted) in chain {
                if !self.holds_handle(field.ty, 0)? {
                    if !self.clonable_value(field.ty) {
                        return invalid(format!("structuredClone cannot copy {}", field.ty));
                    }
                    continue;
                }
                let copy = self.clone_of(field.ty, "__tsr_part", plain, 0)?;
                let some = if chain.len() > 1 { ", .." } else { "" };
                parts += &format!(
                    "let __tsr_held = __tsr_from.with(|o| match o {{ {object} {{ {emitted}{some} }} => ::core::option::Option::Some(::std::borrow::ToOwned::to_owned({emitted})), {other}}}); \
                     if let ::core::option::Option::Some(__tsr_part) = &__tsr_held {{ let __tsr_value = {copy}; __tsr_made.with_mut(|o| {{ {bind} {{ *{emitted} = __tsr_value; }} }}); }} ",
                    other = if self.variants(root).len() > 1 {
                        "_ => ::core::option::Option::None "
                    } else {
                        ""
                    },
                    bind = if self.variants(root).len() > 1 {
                        format!("if let {object} {{ {emitted}{some} }} = o")
                    } else {
                        format!("let {object} {{ {emitted}{some} }} = o;")
                    },
                );
            }
        }
        let name = root.to_lowercase();
        // (A copy of a tree looks no object up and notes none.)
        let (known, note) = if plain.tree {
            (String::new(), "")
        } else {
            (
                format!(
                    "if let ::core::option::Option::Some(__tsr_known) = __tsr_clones.get(&__tsr_from.address()).and_then(|known| known.downcast_ref::<{root}>()) {{ return __tsr_known.clone(); }} "
                ),
                "__tsr_clones.insert(__tsr_from.address(), ::std::boxed::Box::new(__tsr_made.clone())); ",
            )
        };
        let text = format!(
            "fn __tsr_clone_{name}(__tsr_from: &{root}, __tsr_clones: &mut {CLONES}) -> {root} {{ {known}\
             let __tsr_made: {root} = self::__tsr_object::Handle::new(__tsr_from.with(|o| match o {{ {made}}})); \
             {note}{parts}__tsr_made }} "
        );
        plain.functions.borrow_mut().insert(root.to_owned(), text);
        Ok(())
    }
}

/// A generic type's name as an expression names it (`Dict::<f64>`).
fn turbofish(ty: Scalar) -> String {
    ty.to_string().replacen('<', "::<", 1)
}
