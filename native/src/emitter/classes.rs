//! Classes: objects with identity, shared through `Arc<RwLock<..>>` handles.
//!
//! Every class of one hierarchy has the Rust type of its root, `Root` (an alias of
//! `self::__tsr_object::Handle<RootTsrObject>`), so upcasts and downcasts are free. The object
//! is an enum with one variant per concrete class, holding the fields of the class's whole
//! chain from the root down; `ref_x` / `mut_x` accessors reach a field in whichever variant
//! holds it. Methods are module functions taking `this: &Root`; overridden methods dispatch
//! through functions the front end writes with `instanceof` tests.
//!
//! Locking discipline: a lock is taken inside `Handle::with` / `Handle::with_mut` and released
//! when the closure returns. Every value a write needs is evaluated into a temporary first, and
//! a closure only clones, assigns or changes a field in place, so no lock is ever held across a
//! call or across the evaluation of another expression.

use super::{ClassInfo, Emitter, Global, Result, Scopes, identifier, invalid, standardized_name};
use crate::ir::{Expr, InspectClass, Module, Mutation, Scalar, Target};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;

/// A resolved load or store target: the statements that evaluate the object, the receiver
/// expression whose `with` / `with_mut` locks it, the field's type, and the accessor suffix
/// (None for a static field, whose cell holds the value itself).
struct Place {
    prelude: Vec<String>,
    receiver: String,
    ty: Scalar,
    accessor: Option<String>,
    /// What the prelude's only statement gives the receiver's name to, if it can be written as
    /// the receiver itself.
    object: Option<String>,
}

impl Place {
    /// The place without the local that holds its object, where nothing else is evaluated before
    /// the lock is taken: `a.with(|o| o.ref_b().clone()).with(...)`.
    fn direct(mut self) -> Self {
        if self.prelude.len() == 1
            && let Some(object) = self.object.take()
        {
            self.prelude.clear();
            self.receiver = object;
        }
        self
    }
}

/// Whether the Rust is a path with calls and fields after it, so that a method call may follow.
pub(super) fn is_chain(rust: &str) -> bool {
    // (Text in it says nothing about its form.)
    let mut rust = std::borrow::Cow::Borrowed(rust);
    while let Some(start) = rust.find('"') {
        let Some(len) = rust[start + 1..].find('"') else {
            return false;
        };
        if rust[start..start + 1 + len].contains('\\') {
            return false;
        }
        rust.to_mut().replace_range(start..start + len + 2, "");
    }
    let rust = rust.as_ref();
    if !rust.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_' || c == ':')
        || rust.contains(['"', '\''])
        || [
            "if ", "match ", "unsafe ", "loop ", "return ", "break ", "move ",
        ]
        .iter()
        .any(|word| rust.starts_with(word))
    {
        return false;
    }
    let mut depth = 0_usize;
    for c in rust.chars() {
        match c {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => match depth.checked_sub(1) {
                Some(less) => depth = less,
                None => return false,
            },
            _ if depth > 0 || c.is_alphanumeric() => {}
            '_' | '.' | ':' | '?' | '!' => {}
            _ => return false,
        }
    }
    depth == 0
}

/// Owned function values on reference cycles. A closure captures copies of its locals; when
/// some class's fields can hold function values (`FUNCTIONS` is then on a cycle with the
/// hierarchies it reaches), a closure capturing values that can hold objects of those
/// hierarchies keeps them in an environment object instead: the function value holds a handle
/// to it (`Func.1`), which the collector traces like a field, and the closure reads the values
/// through a weak reference each time it is called.
#[derive(Default)]
pub(super) struct Environments {
    /// The hierarchies on a cycle through function values (with `FUNCTIONS`), if any.
    group: std::cell::RefCell<Option<HashSet<String>>>,
    /// The hierarchies on a cycle through suspended computations (with `SUSPENDED`), if any.
    suspended: std::cell::RefCell<Option<HashSet<String>>>,
    /// The environment types: their definitions, and how many there are.
    text: std::cell::RefCell<String>,
    count: std::cell::Cell<usize>,
}

/// The node standing for every function value in the reachability between hierarchies: a
/// closure can capture any object.
const FUNCTIONS: &str = "<functions>";

/// The node standing for every promise and generator object: a pending promise's reactions, an
/// async function waiting in one and a suspended generator's body can hold (through the frame of
/// the values they captured) any object.
const SUSPENDED: &str = "<suspended>";

/// The console runtime's `util.inspect` tree (native/src/host/console.rs).
const CONSOLE_VALUE: &str = "self::__tsr_host_console::Value";

impl<'m> Emitter<'m> {
    /// Validates the class table: unique names, known bases without cycles, field types, and
    /// a Rust name for every field that is unique within its hierarchy.
    #[allow(clippy::type_complexity)]
    pub(super) fn classes(
        module: &'m Module,
        globals: &HashMap<&'m str, Global<'m>>,
    ) -> Result<(HashMap<&'m str, ClassInfo<'m>>, Vec<&'m str>)> {
        let mut declared = HashMap::new();
        let mut order = Vec::new();
        for class in &module.classes {
            identifier(&class.name)?;
            if Scalar::parse(&format!("class<{}>", class.name)).is_none()
                || globals.contains_key(class.name.as_str())
                || class.name.starts_with("__tsr")
                || class.name.ends_with("TsrObject")
                || module
                    .records
                    .iter()
                    .any(|record| record.name == class.name)
            {
                return invalid(format!(
                    "invalid or conflicting class name {:?}",
                    class.name
                ));
            }
            if declared.insert(class.name.as_str(), class).is_some() {
                return invalid(format!("duplicate class {:?}", class.name));
            }
            order.push(class.name.as_str());
        }
        // Each class's chain, root first.
        let mut chains = HashMap::new();
        for class in &module.classes {
            let mut chain = vec![class];
            let mut current = class;
            while let Some(base) = &current.base {
                let Some(next) = declared.get(base.as_str()) else {
                    return invalid(format!("class {} extends unknown class {base}", class.name));
                };
                if chain.iter().any(|known| known.name == next.name) {
                    return invalid(format!("class {} extends itself", class.name));
                }
                chain.push(next);
                current = next;
            }
            chain.reverse();
            if chain.iter().skip(1).any(|link| link.error) {
                return invalid("only a root class can describe thrown errors");
            }
            chains.insert(class.name.as_str(), chain);
        }
        // Rust field names, unique within each hierarchy.
        let mut emitted_fields: HashMap<(&str, &str), String> = HashMap::new();
        let mut seen: HashMap<&str, HashSet<String>> = HashMap::new();
        let mut ir_names: HashMap<&str, HashSet<&str>> = HashMap::new();
        // What a handle shares is `items` or `entries`, or another name if objects have a field of
        // that name.
        let is_shared = |class: &crate::ir::Class| {
            class.base.is_none()
                && class.fields.len() == 1
                && class.fields[0].name == "items"
                && shared_kind(&class.name).is_some()
        };
        let free = |names: [&'static str; 3]| {
            names
                .into_iter()
                .find(|name| {
                    !module.classes.iter().any(|class| {
                        !is_shared(class)
                            && class
                                .fields
                                .iter()
                                .any(|field| standardized_name(&field.name, false) == *name)
                    })
                })
                .unwrap_or(names[0])
        };
        let (items, entries) = (
            free(["items", "elements", "contents"]),
            free(["entries", "members", "held"]),
        );
        for class in &module.classes {
            let root = chains[class.name.as_str()][0].name.as_str();
            let shared = is_shared(class);
            for field in &class.fields {
                if matches!(field.ty, Scalar::Bytes | Scalar::DataView) {
                    return invalid("class fields cannot hold borrowed byte views");
                }
                if field.ty.has_function() {
                    return invalid("class fields cannot hold functions");
                }
                if field.name.is_empty()
                    || !field
                        .name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_')
                {
                    return invalid(format!("invalid field name {:?}", field.name));
                }
                if !ir_names.entry(root).or_default().insert(&field.name) {
                    return invalid(format!(
                        "field {} is declared twice in the {root} hierarchy",
                        field.name
                    ));
                }
                let names = seen.entry(root).or_default();
                // Accessors and locals prefix the name (`ref_x`, `__tsr_field_x`), so it
                // must not start with or repeat an underscore to stay snake case.
                let mut emitted = standardized_name(&field.name, false)
                    .split('_')
                    .filter(|part| !part.is_empty())
                    .collect::<Vec<_>>()
                    .join("_");
                if emitted.is_empty() || identifier(&emitted).is_err() {
                    emitted.insert_str(0, "field_");
                }
                if shared {
                    emitted = match shared_kind(&class.name) {
                        Some("array") => items,
                        _ => entries,
                    }
                    .to_owned();
                }
                while !names.insert(emitted.clone()) {
                    emitted.push('_');
                }
                emitted_fields.insert((class.name.as_str(), field.name.as_str()), emitted);
            }
        }
        let mut classes = HashMap::new();
        for class in &module.classes {
            let chain = &chains[class.name.as_str()];
            let fields = chain
                .iter()
                .flat_map(|link| {
                    link.fields.iter().map(|field| {
                        (
                            field,
                            emitted_fields[&(link.name.as_str(), field.name.as_str())].clone(),
                        )
                    })
                })
                .collect();
            classes.insert(
                class.name.as_str(),
                ClassInfo {
                    root: chain[0].name.clone(),
                    base: class.base.as_deref(),
                    is_abstract: class.is_abstract,
                    error: class.error,
                    builtin: class.builtin.as_deref(),
                    members: class.members,
                    chain: fields,
                },
            );
        }
        for info in classes.values() {
            if info.error
                && !["name", "message"].iter().all(|name| {
                    info.chain
                        .iter()
                        .any(|(field, _)| field.name == *name && field.ty == Scalar::Text)
                })
            {
                return invalid("the Error root class needs text fields name and message");
            }
        }
        Ok((classes, order))
    }

    /// Whether `class` is `ancestor` or extends it.
    fn extends(&self, class: &str, ancestor: &str) -> bool {
        let mut current = Some(class);
        while let Some(name) = current {
            if name == ancestor {
                return true;
            }
            current = self.classes.get(name).and_then(|info| info.base);
        }
        false
    }

    /// The classes of a hierarchy, in declaration order. Indexed once: a program of many
    /// classes would otherwise scan them all for each field it reads.
    pub(super) fn hierarchy(&self, root: &str) -> &[&'m str] {
        let hierarchies = self.hierarchies.get_or_init(|| {
            let mut hierarchies: HashMap<String, Vec<&'m str>> = HashMap::new();
            for name in &self.class_order {
                hierarchies
                    .entry(self.classes[name].root.clone())
                    .or_default()
                    .push(name);
            }
            hierarchies
        });
        hierarchies.get(root).map_or(&[], Vec::as_slice)
    }

    /// The concrete classes of a hierarchy, in declaration order.
    pub(super) fn variants(&self, root: &str) -> Vec<&'m str> {
        self.hierarchy(root)
            .iter()
            .copied()
            .filter(|name| !self.classes[name].is_abstract)
            .collect()
    }

    /// Whether `class` is an object class of the hierarchy of `root`.
    pub(super) fn under_root(&self, root: Option<&str>, class: &str) -> bool {
        root.is_some_and(|root| self.variants(root).contains(&class))
    }

    /// The head of a `match` over which of `classes` the object `var` is of, by its position
    /// among them. The object's lock is released before an arm runs.
    pub(super) fn variant_match<'c>(
        &self,
        root: &str,
        ty: Scalar,
        var: &str,
        classes: impl Iterator<Item = &'c str>,
    ) -> Result<String> {
        if ty.class_name().as_deref() != Some(root) {
            return invalid(format!("object shapes of {root} over {ty}"));
        }
        let known = self.variants(root);
        let mut arms = String::new();
        let mut count = 0;
        for (index, class) in classes.enumerate() {
            if !known.contains(&class) {
                return invalid(format!("class {root} has no variant {class}"));
            }
            arms.push_str(&format!(
                "{root}TsrObject::{class} {{ .. }} => {index}usize, "
            ));
            count += 1;
        }
        if count < known.len() {
            arms.push_str("_ => usize::MAX, ");
        }
        Ok(format!("match {var}.with(|o| match o {{ {arms}}}) {{ "))
    }

    /// A field of a hierarchy by its IR name: its type, Rust name, and declaring class.
    pub(super) fn class_field(&self, root: &str, name: &str) -> Result<(Scalar, String, &'m str)> {
        for class in self.hierarchy(root) {
            let info = &self.classes[class];
            let own = info.chain.len() - info.base.map_or(0, |base| self.classes[base].chain.len());
            if let Some((field, emitted)) = info.chain[info.chain.len() - own..]
                .iter()
                .find(|(field, _)| field.name == name)
            {
                return Ok((field.ty, emitted.clone(), class));
            }
        }
        invalid(format!("class {root} has no field {name}"))
    }

    /// The handle types, object enums and field accessors of every hierarchy.
    pub(super) fn class_types(&self) -> Result<()> {
        let mut roots: Vec<&str> = Vec::new();
        let mut seen = HashSet::new();
        for name in &self.class_order {
            let root = self.classes[name].root.as_str();
            if seen.insert(root) {
                roots.push(root);
            }
        }
        for name in &self.class_order {
            for (field, _) in &self.classes[name].chain {
                self.check_type(field.ty, &mut Vec::new())?;
            }
        }
        let cycles = self.cycle_groups(&roots);
        *self.environments.suspended.borrow_mut() = cycles.get(SUSPENDED).cloned();
        let group = cycles.get(FUNCTIONS).cloned();
        let mut traced = crate::types::Traced::default();
        if let Some(group) = &group {
            traced.functions = true;
            traced.roots = group
                .iter()
                .filter(|root| *root != FUNCTIONS)
                .cloned()
                .collect();
            for name in self.records.keys() {
                let mut reached = HashSet::new();
                self.handle_roots(Scalar::record(name), &mut reached, &mut Vec::new());
                if reached.iter().any(|root| group.contains(root)) {
                    traced.records.insert((*name).to_owned());
                }
            }
        }
        Scalar::set_traced(traced);
        *self.environments.group.borrow_mut() = group;
        let mut text = String::new();
        for root in roots.iter().copied() {
            let start = text.len();
            let object = format!("{root}TsrObject");
            let shared = self.shared_collection(root);
            let about = match shared {
                Some(kind) => {
                    format!("A handle to one {kind}: each clone of it is the same {kind}.")
                }
                None => {
                    format!("A shared handle to an instance of a class in the `{root}` hierarchy.")
                }
            };
            writeln!(
                text,
                "\n/// {about}\npub type {root} = self::__tsr_object::Handle<{object}>;"
            )
            .expect("writing to a String");
            for name in self.hierarchy(root) {
                if *name != root {
                    writeln!(text, "#[allow(dead_code)]\npub type {name} = {root};")
                        .expect("writing to a String");
                }
            }
            let variants = self.variants(root);
            // A nullish union can have two nested Options and a type parameter
            // per member, in both the field and its accessors.
            let complexity = if variants.iter().any(|variant| {
                self.classes[variant]
                    .chain
                    .iter()
                    .any(|(field, _)| complex(&field.ty.to_string()))
            }) {
                ", clippy::type_complexity"
            } else {
                ""
            };
            let held = match shared {
                Some(kind) => format!("The {kind} a `{root}` shares."),
                None => format!(
                    "Instances of the `{root}` hierarchy: one variant per concrete class, holding the\n/// fields of its chain from the root down."
                ),
            };
            writeln!(
                text,
                "\n/// {held}\n#[allow(dead_code, clippy::large_enum_variant, clippy::enum_variant_names{complexity})]\npub enum {object} {{"
            )
            .expect("writing to a String");
            for variant in &variants {
                let fields = &self.classes[variant].chain;
                if fields.is_empty() {
                    writeln!(text, "    {variant} {{}},").expect("writing to a String");
                    continue;
                }
                writeln!(text, "    {variant} {{").expect("writing to a String");
                for (field, emitted) in fields {
                    writeln!(text, "        {emitted}: {},", field.ty)
                        .expect("writing to a String");
                }
                writeln!(text, "    }},").expect("writing to a String");
            }
            text.push_str("}\n");
            let mut accessors = String::new();
            for name in self.hierarchy(root) {
                let info = &self.classes[name];
                let inherited = info.base.map_or(0, |base| self.classes[base].chain.len());
                for (field, emitted) in &info.chain[inherited..] {
                    let holders = variants
                        .iter()
                        .filter(|variant| self.extends(variant, name))
                        .map(|variant| format!("Self::{variant} {{ {emitted}, .. }}"))
                        .collect::<Vec<_>>();
                    for (prefix, reference) in [("ref", "&"), ("mut", "&mut ")] {
                        let receiver = if prefix == "ref" {
                            "&self"
                        } else {
                            "&mut self"
                        };
                        let body = if variants.is_empty() {
                            "match *self {}".to_owned()
                        } else if holders.is_empty() {
                            format!(
                                "::core::unreachable!(\"no concrete class holds field {}\")",
                                field.name
                            )
                        } else {
                            let other = if holders.len() == variants.len() {
                                String::new()
                            } else if prefix == "ref" && field.ty.defined().is_some() {
                                // JavaScript reads `undefined` from an object without the property.
                                "\n            _ => &::core::option::Option::None,".to_owned()
                            } else {
                                format!(
                                    "\n            _ => ::core::unreachable!(\"field {} of another class\"),",
                                    field.name
                                )
                            };
                            format!(
                                "match self {{\n            {} => {emitted},{other}\n        }}",
                                holders.join(" | ")
                            )
                        };
                        let mark = if prefix == "mut"
                            && let Some(flag) = &field.presence
                        {
                            let mut next = "0.0_f64".to_owned();
                            let mut rank = None;
                            for key in info.chain.iter().filter_map(|(f, _)| f.presence.as_ref()) {
                                let Some((_, slot)) = info.chain.iter().find(|(f, _)| {
                                    f.name == *key && f.ty == Scalar::F64 && f.presence.is_none()
                                }) else {
                                    return invalid(format!("invalid insertion rank {key}"));
                                };
                                if key == flag {
                                    rank = Some(slot);
                                } else {
                                    write!(next, ".max(*self.ref_{slot}())")
                                        .expect("writing to a String");
                                }
                            }
                            let slot = rank.expect("field has a rank");
                            format!(
                                "if *self.ref_{slot}() < 0.0 {{ *self.mut_{slot}() = {next} + 1.0; }}\n        "
                            )
                        } else {
                            String::new()
                        };
                        writeln!(
                            accessors,
                            "    pub fn {prefix}_{emitted}({receiver}) -> {reference}{} {{\n        {mark}{body}\n    }}",
                            field.ty
                        )
                        .expect("writing to a String");
                    }
                }
            }
            if !accessors.is_empty() {
                writeln!(
                    text,
                    "\n#[allow(dead_code, clippy::match_single_binding{complexity})]\nimpl {object} {{\n{accessors}}}"
                )
                .expect("writing to a String");
            }
            if let (Some(kind), [(field, emitted)]) = (shared, self.classes[root].chain.as_slice())
            {
                writeln!(
                    text,
                    "\n#[allow(dead_code)]\nimpl self::__tsr_object::Handle<{object}> {{\n    /// A new shared {kind} of `{emitted}`.\n    pub fn of({emitted}: {}) -> Self {{\n        Self::new({object}::{root} {{ {emitted} }})\n    }}\n}}",
                    field.ty
                )
                .expect("writing to a String");
            }
            text.push_str(&super::accessors::mark(root));
            text.push_str(&self.object_impl(root, &variants, &cycles));
            self.in_file(root, &mut text, start);
        }
        self.output.borrow_mut().push_str(&text);
        Ok(())
    }

    /// The fields of each hierarchy, for the methods of its handle.
    pub(super) fn handle_fields(&self) -> BTreeMap<String, super::accessors::Class> {
        let mut classes: BTreeMap<String, super::accessors::Class> = BTreeMap::new();
        for name in &self.class_order {
            let info = &self.classes[name];
            let inherited = info.base.map_or(0, |base| self.classes[base].chain.len());
            classes
                .entry(info.root.clone())
                .or_insert_with(|| super::accessors::Class {
                    fields: Vec::new(),
                    array: self.shared_collection(&info.root) == Some("array"),
                    keyed: self
                        .shared_collection(&info.root)
                        .is_some_and(|kind| kind != "array"),
                })
                .fields
                .extend(
                    info.chain[inherited..]
                        .iter()
                        .map(|(field, emitted)| (emitted.clone(), field.ty)),
                );
        }
        classes
    }

    /// The class hierarchies each hierarchy's fields can reach, directly or through arrays,
    /// optionals, records, dictionaries and Map values: for each hierarchy that can be part of
    /// a reference cycle, the hierarchies on a cycle with it (its strongly connected component).
    fn cycle_groups(&self, roots: &[&str]) -> HashMap<String, HashSet<String>> {
        let mut direct: HashMap<&str, HashSet<String>> = HashMap::new();
        for name in &self.class_order {
            let info = &self.classes[name];
            let reached = direct.entry(info.root.as_str()).or_default();
            for (field, _) in &info.chain {
                self.handle_roots(field.ty, reached, &mut Vec::new());
            }
        }
        // A function value can hold (through its environment) any object, and function values
        // (which lead back to it only through objects).
        let every: HashSet<String> = roots.iter().map(|root| (*root).to_owned()).collect();
        direct.insert(FUNCTIONS, every.clone());
        // So can a promise or a generator (through what its suspended computations captured).
        direct.insert(SUSPENDED, every);
        let mut roots = roots.to_vec();
        roots.push(FUNCTIONS);
        roots.push(SUSPENDED);
        let roots = roots.as_slice();
        let closure = |from: &str| {
            let mut seen: HashSet<String> = HashSet::new();
            let mut pending: Vec<String> = direct
                .get(from)
                .map(|set| set.iter().cloned().collect())
                .unwrap_or_default();
            while let Some(next) = pending.pop() {
                if seen.insert(next.clone())
                    && let Some(more) = direct.get(next.as_str())
                {
                    pending.extend(more.iter().cloned());
                }
            }
            seen
        };
        let reach: HashMap<&str, HashSet<String>> =
            roots.iter().map(|root| (*root, closure(root))).collect();
        let mut groups = HashMap::new();
        for root in roots {
            if !reach[root].contains(*root) {
                continue;
            }
            let group = reach[root]
                .iter()
                .filter(|other| {
                    reach
                        .get(other.as_str())
                        .is_some_and(|back| back.contains(*root))
                })
                .cloned()
                .collect();
            groups.insert((*root).to_owned(), group);
        }
        groups
    }

    /// The roots of the class handles a value of type `ty` can hold.
    pub(super) fn handle_roots(
        &self,
        ty: Scalar,
        out: &mut HashSet<String>,
        records: &mut Vec<String>,
    ) {
        if let Some(root) = ty.class_name() {
            out.insert(root);
        } else if ty.func_signature().is_some() {
            out.insert(FUNCTIONS.to_owned());
        } else if let Some(inner) = ty.promised().or_else(|| ty.resolved_by()) {
            out.insert(SUSPENDED.to_owned());
            self.handle_roots(inner, out, records);
        } else if ty.generator_parts().is_some() {
            out.insert(SUSPENDED.to_owned());
        } else if let Some(inner) = ty.cell_value() {
            self.handle_roots(inner, out, records);
        } else if let Some(members) = ty.union_members() {
            for member in members {
                self.handle_roots(member, out, records);
            }
        } else if let Some(key) = ty
            .map_key()
            .filter(|key| key.class_name().is_some() || *key == Scalar::dynamic())
        {
            // A Map or Set keyed by objects holds them in its keys.
            out.insert(key.class_name().unwrap_or_default());
            if let Some(value) = ty.map_value() {
                self.handle_roots(value, out, records);
            }
        } else if let Some(inner) = ty
            .defined()
            .or_else(|| ty.element())
            .or_else(|| ty.dict_value())
            .or_else(|| ty.map_value())
        {
            self.handle_roots(inner, out, records);
        } else if let Some(name) = ty.record_name()
            && !records.contains(&name)
            && let Some(fields) = self.records.get(name.as_str())
        {
            records.push(name);
            for (field, _) in fields {
                self.handle_roots(field.ty, out, records);
            }
            records.pop();
        }
    }

    /// Statements (lines) passing every handle a value (a place or reference) holds into the
    /// hierarchies of `group` to `__tsr_tracer`, or None when it holds none.
    fn trace_value(
        &self,
        ty: Scalar,
        value: &str,
        group: &HashSet<String>,
        records: &mut Vec<String>,
        depth: usize,
    ) -> Option<Vec<String>> {
        let binding = format!("__tsr_v{depth}");
        let block = |head: String, body: Vec<String>| {
            // A single `if let` inside another is one condition.
            if head.starts_with("if let ")
                && body[0].starts_with("if let ")
                && body.iter().filter(|line| !line.starts_with(' ')).count() == 2
            {
                let mut lines = vec![head, format!("    && {}", &body[0]["if ".len()..])];
                lines.extend(body.into_iter().skip(1));
                return lines;
            }
            let mut lines = vec![format!("{head} {{")];
            lines.extend(body.into_iter().map(|line| format!("    {line}")));
            lines.push("}".to_owned());
            lines
        };
        if let Some(root) = ty.class_name() {
            return group
                .contains(&root)
                .then(|| vec![format!("{value}.trace(__tsr_tracer);")]);
        }
        if ty.func_signature().is_some() {
            return group
                .contains(FUNCTIONS)
                .then(|| vec![format!("{value}.1.trace(__tsr_tracer);")]);
        }
        if ty.cell_value().is_some() {
            return ty
                .traced()
                .then(|| vec![format!("{value}.trace(__tsr_tracer);")]);
        }
        if let Some(inner) = ty.promised().or_else(|| ty.resolved_by()) {
            // A promise is a node of the collection, which traces its fulfilled value with this
            // function (see `promise_cycles.rs`), and what its pending reactions hold.
            let Some(body) = self.trace_value(inner, &binding, group, records, depth + 1) else {
                return group
                    .contains(SUSPENDED)
                    .then(|| vec![format!("{value}.trace(__tsr_tracer, |_, _| {{}});")]);
            };
            let mut lines = vec![format!(
                "{value}.trace(__tsr_tracer, |{binding}, __tsr_tracer| {{"
            )];
            lines.extend(body.into_iter().map(|line| format!("    {line}")));
            lines.push("});".to_owned());
            return Some(lines);
        }
        if ty.generator_parts().is_some() {
            // A generator is a node of the collection, which traces what its suspended body
            // captured (see `generator_cycles.rs`).
            return group
                .contains(SUSPENDED)
                .then(|| vec![format!("{value}.trace(__tsr_tracer);")]);
        }
        if let Some(mut inner) = ty.defined() {
            // `T | null | undefined` is matched in one pattern.
            let mut pattern = format!("Some({binding})");
            while let Some(deeper) = inner.defined() {
                pattern = format!("Some({pattern})");
                inner = deeper;
            }
            let body = self.trace_value(inner, &binding, group, records, depth + 1)?;
            return Some(block(format!("if let {pattern} = {value}.as_ref()"), body));
        }
        if let Some(members) = ty.union_members() {
            // Both an object and a closure's captured environment can hold handles.
            let mut lines = Vec::new();
            for member in members {
                if let Some(body) = self.trace_value(member, &binding, group, records, depth + 1) {
                    let variant = ty.union_variant(member)?;
                    lines.extend(block(
                        format!(
                            "if let {}::{variant}({binding}) = &{value}",
                            super::union_path(ty)
                        ),
                        body,
                    ));
                }
            }
            return (!lines.is_empty()).then_some(lines);
        }
        if let Some(key) = ty
            .map_key()
            .filter(|key| key.class_name().is_some() || *key == Scalar::dynamic())
        {
            // Objects as Map keys or Set elements: each key, then each value of a Map.
            let mut lines = Vec::new();
            if let Some(body) = self.trace_value(key, &binding, group, records, depth + 1) {
                let keys = if ty.is_set() { "iter" } else { "keys" };
                lines.extend(block(format!("for {binding} in {value}.{keys}()"), body));
            }
            if let Some(inner) = ty.map_value()
                && let Some(body) = self.trace_value(inner, &binding, group, records, depth + 1)
            {
                lines.extend(block(format!("for {binding} in {value}.values()"), body));
            }
            return (!lines.is_empty()).then_some(lines);
        }
        for (inner, iterate) in [
            (ty.element(), "iter"),
            (ty.map_value(), "values"),
            (ty.dict_value(), "each"),
        ] {
            if let Some(inner) = inner {
                let body = self.trace_value(inner, &binding, group, records, depth + 1)?;
                if iterate == "each" {
                    self.require_helpers(&["dict_each"]);
                }
                return Some(block(format!("for {binding} in {value}.{iterate}()"), body));
            }
        }
        let name = ty.record_name()?;
        if records.contains(&name) {
            // A record holding itself (through an array): its deeper handles stay untraced,
            // which only keeps their objects alive.
            return None;
        }
        let fields = self.records.get(name.as_str())?;
        records.push(name);
        let lines: Vec<String> = fields
            .iter()
            .filter_map(|(field, emitted)| {
                self.trace_value(
                    field.ty,
                    &format!("{value}.{emitted}"),
                    group,
                    records,
                    depth,
                )
            })
            .flatten()
            .collect();
        records.pop();
        (!lines.is_empty()).then_some(lines)
    }

    /// Whether a closure keeps a captured value of type `ty` in its environment: the value can
    /// hold objects or function values on a cycle through function values.
    pub(super) fn traced_capture(&self, ty: Scalar) -> bool {
        ty.traced()
    }

    /// The statements passing the handles a captured value of type `ty` (at `value`) holds
    /// into hierarchies on a cycle through suspended computations, or None when it holds none
    /// (or no hierarchy is on such a cycle): such values go in the frame of a promise
    /// callback, an async function or a generator (see `__tsr_object::Frame`).
    /// Whether the program has objects on cycles through suspended computations.
    pub(super) fn traces_suspended(&self) -> bool {
        self.environments.suspended.borrow().is_some()
    }

    pub(super) fn frame_trace(&self, ty: Scalar, value: &str) -> Option<Vec<String>> {
        let group = self.environments.suspended.borrow();
        self.trace_value(ty, value, group.as_ref()?, &mut Vec::new(), 0)
    }

    /// The environment of a closure capturing `kept` (emitted name, type, borrowed): the
    /// statements creating it before the closure, and those reading the values back inside.
    pub(super) fn environment(&self, kept: &[(String, Scalar, bool)]) -> (String, String) {
        let index = self.environments.count.get();
        self.environments.count.set(index + 1);
        let name = format!("__TsrEnv{index}");
        let group = self.environments.group.borrow().clone().unwrap_or_default();
        let mut fields = String::new();
        let mut values = Vec::new();
        let mut reads = String::new();
        let mut trace = Vec::new();
        for (position, (emitted, ty, borrowed)) in kept.iter().enumerate() {
            writeln!(fields, "    c{position}: {ty},").expect("writing to a String");
            values.push(if *borrowed {
                format!("c{position}: ::std::borrow::ToOwned::to_owned({emitted})")
            } else {
                format!("c{position}: {emitted}.clone()")
            });
            write!(
                reads,
                "let {emitted} = __tsr_environment_weak.with(|__tsr_e| __tsr_e.c{position}.clone()); "
            )
            .expect("writing to a String");
            if *borrowed {
                // (Only slice-backed values deref after `ToOwned`; see `func_value`.)
                let slice =
                    matches!(*ty, Scalar::Bytes | Scalar::DataView) || ty.element().is_some();
                let deref = if slice { "*" } else { "" };
                write!(reads, "let {emitted} = &{deref}{emitted}; ").expect("writing to a String");
            }
            if let Some(lines) = self.trace_value(
                *ty,
                &format!("self.c{position}"),
                &group,
                &mut Vec::new(),
                0,
            ) {
                trace.extend(lines);
            }
        }
        let body: String = trace
            .iter()
            .map(|line| format!("        {line}\n"))
            .collect();
        write!(
            self.environments.text.borrow_mut(),
            "\n/// The values a closure captured that can hold objects.\n#[allow(dead_code)]\npub struct {name} {{\n{fields}}}\n\nimpl self::__tsr_object::Object for {name} {{\n    const CYCLIC: bool = true;\n\n    fn trace(&self, __tsr_tracer: &mut self::__tsr_object::Tracer) {{\n{body}    }}\n}}\n"
        )
        .expect("writing to a String");
        let setup = format!(
            "let __tsr_environment = self::__tsr_object::Handle::new(self::{name} {{ {} }}); let __tsr_environment_weak = __tsr_environment.downgrade(); ",
            values.join(", ")
        );
        (setup, reads)
    }

    /// `__tsr_thrown_trace`, which passes the handle a rejected promise's error holds (the
    /// thrown class instance, as `Error.value` or `Error.instance`) to a collection, for the
    /// hierarchies on a cycle through suspended computations (see `promise_cycles.rs`).
    pub(super) fn thrown_trace(&self) -> String {
        let group = self.environments.suspended.borrow();
        let mut roots: Vec<&String> = group
            .iter()
            .flatten()
            .filter(|root| root.as_str() != FUNCTIONS && root.as_str() != SUSPENDED)
            .collect();
        roots.sort();
        let (value, tracer) = if roots.is_empty() {
            ("_", "_")
        } else {
            ("value", "tracer")
        };
        let body: String = roots
            .iter()
            .map(|root| {
                format!(
                    "    if let ::core::option::Option::Some(object) = value.downcast_ref::<self::{root}>() {{\n        object.trace(tracer);\n    }}\n"
                )
            })
            .collect();
        format!(
            "\n/// Passes the handle a rejected promise's error holds (a thrown class instance) to a\n/// collection (see `__tsr_async::trace_error`).\nfn __tsr_thrown_trace({value}: &(dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync), {tracer}: &mut self::__tsr_object::Tracer) {{\n{body}}}\n"
        )
    }

    /// The environment types closures use.
    pub(super) fn environment_types(&self) -> String {
        self.environments.text.borrow().clone()
    }

    /// The objects shared cells holding traced values are (`__TsrCellN`, see `Scalar::traced`).
    pub(super) fn cell_types(&self) -> String {
        let output = self.output.borrow();
        let ids: std::collections::BTreeSet<u32> = output
            .match_indices("self::__TsrCell")
            .filter_map(|(index, found)| {
                output[index + found.len()..]
                    .chars()
                    .take_while(char::is_ascii_digit)
                    .collect::<String>()
                    .parse()
                    .ok()
            })
            .collect();
        drop(output);
        let group = self.environments.group.borrow().clone().unwrap_or_default();
        let mut text = String::new();
        for id in ids {
            let Some(cell) = Scalar::cell_by_alias(id) else {
                continue;
            };
            let value = cell.cell_value().expect("a cell type");
            let body: String = self
                .trace_value(value, "self.0", &group, &mut Vec::new(), 0)
                .unwrap_or_default()
                .iter()
                .map(|line| format!("        {line}\n"))
                .collect();
            write!(
                text,
                "\n/// A local shared with closures, holding values that can hold objects.\npub struct __TsrCell{id}({value});\n\nimpl self::__tsr_object::Object for __TsrCell{id} {{\n    const CYCLIC: bool = true;\n\n    fn trace(&self, __tsr_tracer: &mut self::__tsr_object::Tracer) {{\n{body}    }}\n}}\n\nimpl self::__tsr_object::Holds for __TsrCell{id} {{\n    type Value = {value};\n\n    fn wrap(value: {value}) -> Self {{\n        Self(value)\n    }}\n\n    fn value(&self) -> &{value} {{\n        &self.0\n    }}\n\n    fn value_mut(&mut self) -> &mut {value} {{\n        &mut self.0\n    }}\n}}\n"
            )
            .expect("writing to a String");
        }
        text
    }

    /// `impl Object for RootTsrObject`: whether the hierarchy can be part of a cycle, and how a
    /// collection finds the handles of its fields that can lead back to it.
    fn object_impl(
        &self,
        root: &str,
        variants: &[&'m str],
        cycles: &HashMap<String, HashSet<String>>,
    ) -> String {
        let object = format!("{root}TsrObject");
        let Some(group) = cycles.get(root) else {
            return format!("\nimpl self::__tsr_object::Object for {object} {{}}\n");
        };
        let mut arms = Vec::new();
        for variant in variants {
            let mut bindings = Vec::new();
            let mut body = Vec::new();
            for (index, (field, emitted)) in self.classes[variant].chain.iter().enumerate() {
                let local = format!("__tsr_f{index}");
                if let Some(lines) = self.trace_value(field.ty, &local, group, &mut Vec::new(), 0) {
                    bindings.push(format!("{emitted}: {local}"));
                    body.extend(lines);
                }
            }
            if !body.is_empty() {
                let body: String = body
                    .iter()
                    .map(|line| format!("                {line}\n"))
                    .collect();
                arms.push(format!(
                    "            Self::{variant} {{ {}, .. }} => {{\n{body}            }}",
                    bindings.join(", "),
                ));
            }
        }
        if arms.len() < variants.len() {
            arms.push("            _ => {}".to_owned());
        }
        format!(
            "\nimpl self::__tsr_object::Object for {object} {{\n    const CYCLIC: bool = true;\n\n    #[allow(clippy::single_match, clippy::collapsible_match, clippy::collapsible_if)]\n    fn trace(&self, __tsr_tracer: &mut self::__tsr_object::Tracer) {{\n        match self {{\n{}\n        }}\n    }}\n}}\n",
            arms.join("\n")
        )
    }

    /// `static NAME: LazyLock<Static<T>>` for a static class field.
    pub(super) fn static_item(
        &self,
        name: &str,
        ty: Scalar,
        exported: bool,
        value: &Expr,
        scope: &Scopes,
    ) -> Result<()> {
        self.check_type(ty, &mut Vec::new())?;
        if matches!(ty, Scalar::Bytes | Scalar::DataView) || ty.has_function() {
            return invalid("static fields cannot hold byte views or functions");
        }
        let value = self
            .owned_value(value, scope)?
            .expect(ty, "static field initializer")?;
        let emitted = &self.emitted_globals[name];
        writeln!(
            self.output.borrow_mut(),
            "\n{}{}static {emitted}: ::std::sync::LazyLock<self::__tsr_object::Static<{ty}>> = ::std::sync::LazyLock::new(|| self::__tsr_object::Static::new({value}));",
            // A nested type (an optional map of strings) is one Clippy calls complex.
            if ty.to_string().matches('<').count() > 1 {
                "#[allow(clippy::type_complexity)]\n"
            } else {
                ""
            },
            super::visibility(exported)
        )
        .expect("writing to a String cannot fail");
        Ok(())
    }

    /// The object (or static cell) a target names, evaluated once.
    fn place_of(&self, target: &Target, scope: &Scopes) -> Result<Place> {
        match target {
            Target::Static { name } => match self.globals.get(name.as_str()) {
                Some(Global::Static(ty)) => Ok(Place {
                    prelude: Vec::new(),
                    receiver: self.emitted_globals[name.as_str()].clone(),
                    ty: *ty,
                    accessor: None,
                    object: None,
                }),
                _ => invalid(format!("unknown static field {name}")),
            },
            Target::Field { object, field } => {
                let ty = self.expression_type(object, scope)?;
                let Some(root) = ty.class_name() else {
                    return invalid(format!("field {field} read from non-object {ty}"));
                };
                let (field_ty, emitted, _) = self.class_field(&root, field)?;
                let mut direct = None;
                let (prelude, receiver) = match self.place(object, scope)? {
                    Some((place, _)) => (Vec::new(), place),
                    None => {
                        let temp = self.fresh_local_name("__tsr_object", scope);
                        let value = self.expression(object, scope)?.rust;
                        let statement = format!("let {temp} = {value};");
                        // (Where a body waits, the object may be held for as long: see `tidy`.)
                        direct = Some(value)
                            .filter(|value| is_chain(value) && self.suspending.borrow().is_empty());
                        (vec![statement], temp)
                    }
                };
                Ok(Place {
                    prelude,
                    receiver,
                    ty: field_ty,
                    accessor: Some(emitted),
                    object: direct,
                })
            }
        }
    }

    /// The handle of a shared collection a loop reads live: the statements that evaluate its
    /// operands, a copy of the handle (evaluated once, before the loop) and the field holding
    /// the collection, read under the handle's lock at each step.
    pub(super) fn live_source(
        &self,
        target: &Target,
        scope: &Scopes,
    ) -> Result<(Vec<String>, String, String)> {
        let place = self.place_of(target, scope)?;
        match place.accessor {
            Some(field) if !self.holds(&place) => {
                Ok((place.prelude, format!("{}.clone()", place.receiver), field))
            }
            _ => invalid("a live loop reads a shared collection held by an object"),
        }
    }

    /// A read of a field: `object.with(|o| o.ref_x().clone())`.
    pub(super) fn load(&self, target: &Target, scope: &Scopes) -> Result<(Scalar, String)> {
        let place = self.place_of(target, scope)?.direct();
        let copy = |value: &str| {
            if place.ty.is_owned() {
                format!("{value}.clone()")
            } else {
                format!("*{value}")
            }
        };
        let read = match &place.accessor {
            Some(field) if self.holds(&place) => copy(&format!("o.ref_{field}()")),
            Some(field) => format!(
                "{}.with(|o| {})",
                place.receiver,
                copy(&format!("o.ref_{field}()"))
            ),
            None => format!("{}.with(|v| {})", place.receiver, copy("v")),
        };
        Ok((place.ty, wrap_prelude(&place.prelude, read)))
    }

    /// A read of a collection held in a field or static cell, done under its lock instead of
    /// copying the collection out. `operands` (name, value) are the read's other operands:
    /// they are evaluated after the receiver and before the lock is taken, and passed in by
    /// `__tsr_object::operand`, so temporaries they borrow live through the read and `read`
    /// runs no code of the program while it holds the lock.
    pub(super) fn load_view(
        &self,
        target: &Target,
        operands: Vec<(String, String)>,
        read: impl FnOnce(&str) -> String,
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let mut place = self.place_of(target, scope)?;
        if operands.is_empty() {
            place = place.direct();
        }
        let mut body = match &place.accessor {
            Some(field) if self.holds(&place) => read(&format!("o.ref_{field}()")),
            Some(field) => format!(
                "{}.with(|o| {})",
                place.receiver,
                read(&format!("o.ref_{field}()"))
            ),
            None => format!("{}.with(|v| {})", place.receiver, read("v")),
        };
        if !operands.is_empty() {
            let (names, values): (Vec<_>, Vec<_>) = operands.into_iter().unzip();
            let (names, values) = if names.len() == 1 {
                (names[0].clone(), values[0].clone())
            } else {
                (
                    format!("({},)", names.join(", ")),
                    format!("({},)", values.join(", ")),
                )
            };
            body = format!("self::__tsr_object::operand({values}, |{names}| {body})");
        }
        Ok((place.ty, wrap_prelude(&place.prelude, body)))
    }

    /// `object.with(|o| o.ref_x().len() as f64)`: the length of a field's array, string or
    /// collection read under the lock instead of copying the value out.
    pub(super) fn load_len(&self, target: &Target, method: &str, scope: &Scopes) -> Result<String> {
        let place = self.place_of(target, scope)?.direct();
        let read = match &place.accessor {
            Some(field) if self.holds(&place) => format!("o.ref_{field}().{method}"),
            Some(field) => match method.split_once(" as ") {
                Some((method, number)) => format!(
                    "({}.with(|o| o.ref_{field}().{method}) as {number})",
                    place.receiver
                ),
                None => format!("{}.with(|o| o.ref_{field}().{method})", place.receiver),
            },
            None => format!("{}.with(|v| v.{method})", place.receiver),
        };
        Ok(wrap_prelude(&place.prelude, read))
    }

    /// `object.items[i]`: the element read under the lock instead of copying the whole array.
    /// The index is evaluated first, as JavaScript does once it has the array.
    pub(super) fn load_at(
        &self,
        target: &Target,
        index: &Expr,
        module: &str,
        function: &str,
        convert: &str,
        scope: &Scopes,
    ) -> Result<String> {
        let mut place = self.place_of(target, scope)?;
        // (Numbers in locals read the same under the lock.)
        fn still(index: &Expr, scope: &Scopes) -> bool {
            match index {
                Expr::Literal { .. } => true,
                Expr::Variable { name } => scope.get(name).is_some(),
                Expr::Binary { left, right, .. } => still(left, scope) && still(right, scope),
                _ => false,
            }
        }
        let inline = still(index, scope);
        let index = self
            .expression(index, scope)?
            .expect(Scalar::F64, "array index")?;
        let hidden = index
            .split(|c: char| !c.is_alphanumeric() && c != '_')
            .any(|word| matches!(word, "o" | "v"));
        let temp = if inline && !hidden {
            index
        } else {
            let temp = self.fresh_local_name("__tsr_index", scope);
            place.prelude.push(format!("let {temp} = {index};"));
            temp
        };
        let place = place.direct();
        let read = match &place.accessor {
            Some(field) => format!(
                "{}.with(|o| self::{module}::{function}(o.ref_{field}().as_slice(), {temp}){convert})",
                place.receiver
            ),
            None => format!(
                "{}.with(|v| self::{module}::{function}(v.as_slice(), {temp}){convert})",
                place.receiver
            ),
        };
        Ok(wrap_prelude(&place.prelude, read))
    }

    /// `object.total += n` of numbers: one change, where `n` only reads locals.
    fn compound(
        &self,
        place: &Place,
        held: bool,
        value: &Expr,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let Expr::Binary { op, left, right } = value else {
            return Ok(None);
        };
        let sign = match op {
            crate::ir::Binary::Add => "+",
            crate::ir::Binary::Sub => "-",
            crate::ir::Binary::Mul => "*",
            crate::ir::Binary::Div => "/",
            _ => return Ok(None),
        };
        let (Some(field), Expr::Load { .. }) = (&place.accessor, &**left) else {
            return Ok(None);
        };
        if place.ty != Scalar::F64
            || !place.prelude.is_empty()
            || !(Self::only_reads_locals(right, scope)
                || held && matches!(**right, Expr::Load { .. }))
        {
            return Ok(None);
        }
        let read = self.expression(left, scope)?;
        let right = self.expression(right, scope)?;
        let current = if held {
            format!("*o.ref_{field}()")
        } else {
            format!("{}.with(|o| *o.ref_{field}())", place.receiver)
        };
        if read.ty != Scalar::F64
            || right.ty != Scalar::F64
            || read.rust != current
            // (Another field read under the same lock is a number, read before the change.)
            || names(&right.rust, "o") && !right.rust.starts_with("*o.ref_")
        {
            return Ok(None);
        }
        let change = format!("*o.mut_{field}() {sign}= {}", right.rust);
        Ok(Some(if held {
            format!("{change};")
        } else {
            format!("{}.with_mut(|o| {change});", place.receiver)
        }))
    }

    /// `object.x = value`: the value is evaluated first, then written under a brief lock.
    pub(super) fn store(&self, target: &Target, value: &Expr, scope: &Scopes) -> Result<String> {
        let mut place = self.place_of(target, scope)?;
        let held = self.holds(&place);
        if let Some(change) = self.compound(&place, held, value, scope)? {
            return Ok(change);
        }
        let rendered = self
            .owned_value(value, scope)?
            .expect(place.ty, "stored value")?;
        let simple = matches!(
            value,
            Expr::Literal { .. } | Expr::TextLiteral { .. } | Expr::Undefined { .. }
        ) || matches!(value, Expr::Variable { name } if scope.get(name).is_some());
        let value = if simple {
            rendered
        } else if place.ty == Scalar::unit() {
            // (A field only ever `null` or `undefined`: there is nothing to store.)
            place.prelude.push(format!("{rendered};"));
            return Ok(format!("{{ {} }}", place.prelude.join(" ")));
        } else {
            let temp = self.fresh_local_name("__tsr_value", scope);
            place.prelude.push(format!("let {temp} = {rendered};"));
            temp
        };
        let place = place.direct();
        // The closures' parameters must not hide a variable the value names.
        let parameter = |short: &'static str, long: &'static str| {
            let mut words = value.split(|c: char| !c.is_alphanumeric() && c != '_');
            if words.any(|word| word == short) {
                long
            } else {
                short
            }
        };
        let write = match &place.accessor {
            Some(field) if held => format!("*o.mut_{field}() = {value}"),
            Some(field) => {
                let object = parameter("o", "__tsr_object");
                let receiver = &place.receiver;
                format!("{receiver}.with_mut(|{object}| *{object}.mut_{field}() = {value})")
            }
            None => {
                let slot = parameter("v", "__tsr_held");
                format!("{}.with_mut(|{slot}| *{slot} = {value})", place.receiver)
            }
        };
        Ok(if place.prelude.is_empty() {
            format!("{write};")
        } else {
            format!("{{ {} {write}; }}", place.prelude.join(" "))
        })
    }

    /// Whether evaluating `value` only reads locals: it takes no lock, throws nothing and changes
    /// nothing, so that it may stand inside the change it is an argument of.
    fn only_reads_locals(value: &Expr, scope: &Scopes) -> bool {
        match value {
            Expr::Literal { .. }
            | Expr::NonFinite { .. }
            | Expr::TextLiteral { .. }
            | Expr::Undefined { .. } => true,
            Expr::Variable { name } => scope.get(name).is_some(),
            Expr::Some { value } => Self::only_reads_locals(value, scope),
            _ => false,
        }
    }

    /// `object.count++` whose value nothing uses: `object.with_mut(|o| *o.mut_count() += 1.0);`.
    pub(super) fn increment(
        &self,
        target: &Target,
        args: &[Expr],
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let [Expr::Literal { value: delta, .. }, _] = args else {
            return Ok(None);
        };
        let place = self.place_of(target, scope)?;
        let Ok(delta) = delta.parse::<f64>() else {
            return Ok(None);
        };
        if place.ty != Scalar::F64 {
            return Ok(None);
        }
        let held = self.holds(&place);
        let place = place.direct();
        let sign = if delta < 0.0 { "-" } else { "+" };
        let change = match &place.accessor {
            Some(field) => format!("*o.mut_{field}() {sign}= {:?}", delta.abs()),
            None => format!("*v {sign}= {:?}", delta.abs()),
        };
        let binding = if place.accessor.is_some() { "o" } else { "v" };
        let change = if held {
            change
        } else {
            format!("{}.with_mut(|{binding}| {change})", place.receiver)
        };
        Ok(Some(if place.prelude.is_empty() {
            format!("{change};")
        } else {
            format!("{{ {} {change}; }}", place.prelude.join(" "))
        }))
    }

    /// An in-place change of a collection held in a field: arguments first, then one lock.
    pub(super) fn mutate(
        &self,
        target: &Target,
        op: Mutation,
        args: &[Expr],
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let mut place = self.place_of(target, scope)?;
        let held = self.holds(&place);
        let ty = place.ty;
        let mut temps = Vec::new();
        let mut temp = |rust: String, place: &mut Place| {
            let name = self.fresh_local_name(&format!("__tsr_arg{}", temps.len()), scope);
            place.prelude.push(format!("let {name} = {rust};"));
            temps.push(name.clone());
            name
        };
        // Arguments that only read locals are written where they are used. (The parameter of the
        // closure must not hide one.)
        let binding = if place.accessor.is_some() { "o" } else { "v" };
        let plain = args.iter().all(|arg| Self::only_reads_locals(arg, scope));
        let mut argument = |rust: String, place: &mut Place| {
            if plain && !names(&rust, binding) {
                rust
            } else {
                temp(rust, place)
            }
        };
        let (result, call) = match (op, args) {
            (Mutation::Assign, [value])
                if matches!(ty, Scalar::F64 | Scalar::Text | Scalar::Bool) =>
            {
                // Compute the new value before taking the write lock. The RHS may
                // call back into this same object or throw without storing.
                let Some(field) = place.accessor.clone() else {
                    return invalid("expected a field");
                };
                let rendered = self
                    .owned_value(value, scope)?
                    .expect(ty, "assigned value")?;
                let result = temp(rendered, &mut place);
                let stored = if ty == Scalar::Text {
                    format!("{result}.clone()")
                } else {
                    result.clone()
                };
                let write = format!("*o.mut_{field}() = {stored}");
                let write = if held {
                    write
                } else {
                    format!("{}.with_mut(|o| {write})", place.receiver)
                };
                place.prelude.push(format!("{write};"));
                return Ok((ty, wrap_prelude(&place.prelude, result)));
            }
            (Mutation::Push, [_, ..]) => {
                // Every value is evaluated before any is pushed, as JavaScript does.
                let Some(element) = ty.element() else {
                    return invalid("push requires an array field");
                };
                let mut values = Vec::new();
                for value in args {
                    let value = self
                        .owned_value(value, scope)?
                        .expect(element, "pushed element")?;
                    values.push(argument(value, &mut place));
                }
                match values.as_slice() {
                    [value] => (Scalar::Void, format!("push({value})")),
                    _ => (Scalar::Void, format!("extend([{}])", values.join(", "))),
                }
            }
            (Mutation::Set, [key, value]) => {
                let (Some(key_ty), Some(value_ty)) = (ty.map_key(), ty.map_value()) else {
                    return invalid("set requires a Map field");
                };
                // A string local the value does not assign is read where the entry is stored.
                let borrowed = self
                    .borrowed_key(key_ty, key, &[value], scope)?
                    .filter(|view| held || !names(view, binding));
                if held
                    && let Some(view) = &borrowed
                    && let Some(read) = super::locks::same_entry(target, key, value)
                {
                    // `map.set(k, f(map.get(k)))` under the held lock: one lookup.
                    self.entry_read.set(Some(std::ptr::from_ref(read) as usize));
                    let value = self.owned_value(value, scope);
                    self.entry_read.set(None);
                    let value = value?.expect(value_ty, "Map value")?;
                    return Ok((
                        Scalar::Void,
                        format!(
                            "o.mut_{}().update_ref({view}, |__tsr_entry| {value})",
                            place.accessor.as_deref().unwrap_or_default()
                        ),
                    ));
                }
                let key = match borrowed {
                    Some(_) => String::new(),
                    None => {
                        let key = self.expression(key, scope)?.expect(key_ty, "Map key")?;
                        argument(key, &mut place)
                    }
                };
                let value = self
                    .owned_value(value, scope)?
                    .expect(value_ty, "Map value")?;
                let value = argument(value, &mut place);
                match borrowed {
                    Some(view) => (Scalar::Void, format!("set_ref({view}, {value});")),
                    None => (Scalar::Void, format!("set({key}, {value});")),
                }
            }
            (Mutation::Add, [value]) => {
                let Some(key_ty) = ty.map_key().filter(|_| ty.is_set()) else {
                    return invalid("add requires a Set field");
                };
                if let Some(view) = self
                    .borrowed_key(key_ty, value, &[], scope)?
                    .filter(|view| held || !names(view, binding))
                {
                    (Scalar::Void, format!("add_ref({view});"))
                } else {
                    let value = self.expression(value, scope)?.expect(key_ty, "Set value")?;
                    let value = argument(value, &mut place);
                    (Scalar::Void, format!("add({value});"))
                }
            }
            (Mutation::Delete, [key]) => {
                let Some(key_ty) = ty.map_key() else {
                    return invalid("delete requires a Map or Set field");
                };
                let key = self.expression(key, scope)?.expect(key_ty, "Map key")?;
                let key = temp(key, &mut place);
                let query = if key_ty == Scalar::Text {
                    format!("{key}.as_slice()")
                } else {
                    format!("&{key}")
                };
                (Scalar::Bool, format!("delete({query})"))
            }
            (Mutation::Clear, []) => {
                if ty.map_key().is_none() {
                    return invalid("clear requires a Map or Set field");
                }
                (Scalar::Void, "clear()".to_owned())
            }
            (Mutation::DictSet, [key, value]) => {
                let Some(value_ty) = ty.dict_value() else {
                    return invalid("keyed assignment requires a dictionary field");
                };
                let number = self.number_key(key, scope)?;
                let key = match &number {
                    Some((number, _)) => number.clone(),
                    None => self
                        .expression(key, scope)?
                        .expect(Scalar::Text, "dictionary key")?,
                };
                let key = argument(key, &mut place);
                let value = self
                    .owned_value(value, scope)?
                    .expect(value_ty, "dictionary value")?;
                let value = argument(value, &mut place);
                match number {
                    // `this[i] = value`: an array index is stored as an integer.
                    Some((_, text)) => {
                        self.require_helpers(&["dict_number_set"]);
                        (Scalar::Void, format!("set_number({key}, {value}, {text})"))
                    }
                    None => (Scalar::Void, format!("set({key}, {value})")),
                }
            }
            (Mutation::DictDelete, [key]) => {
                if ty.dict_value().is_none() {
                    return invalid("delete requires a dictionary field");
                }
                let key = self
                    .expression(key, scope)?
                    .expect(Scalar::Text, "dictionary key")?;
                let key = temp(key, &mut place);
                self.require_helpers(&["dict_remove"]);
                (Scalar::Void, format!("remove({key}.as_slice())"))
            }
            (Mutation::SetField, [value]) => {
                let value = self
                    .owned_value(value, scope)?
                    .expect(ty, "field assignment")?;
                let value = temp(value, &mut place);
                let target = match &place.accessor {
                    Some(field) => format!("o.mut_{field}()"),
                    None => "v".to_owned(),
                };
                let binding = if place.accessor.is_some() { "o" } else { "v" };
                let assign_and_ret = if ty.is_owned() {
                    format!("*{target} = {value}.clone(); {value}")
                } else {
                    format!("*{target} = {value}; {value}")
                };
                let change = if held {
                    format!("{{ {assign_and_ret} }}")
                } else {
                    format!(
                        "{}.with_mut(|{binding}| {{ {assign_and_ret} }})",
                        place.receiver
                    )
                };
                return Ok((ty, wrap_prelude(&place.prelude, change)));
            }
            (
                Mutation::Increment,
                [
                    Expr::Literal { value: delta, .. },
                    Expr::Literal { value: prefix, .. },
                ],
            ) => {
                if ty != Scalar::F64 || delta.parse::<f64>().is_err() {
                    return invalid("increment requires a number field and a literal change");
                }
                let result = if prefix == "true" { "*n" } else { "old" };
                let target = match &place.accessor {
                    Some(field) => format!("o.mut_{field}()"),
                    None => "v".to_owned(),
                };
                let binding = if place.accessor.is_some() { "o" } else { "v" };
                let change = if held {
                    format!(
                        "{{ let n = {target}; let old = *n; *n = old + ({delta}f64); {result} }}"
                    )
                } else {
                    format!(
                        "{}.with_mut(|{binding}| {{ let n = {target}; let old = *n; *n = old + ({delta}f64); {result} }})",
                        place.receiver
                    )
                };
                return Ok((Scalar::F64, wrap_prelude(&place.prelude, change)));
            }
            (Mutation::TypedSet, [index, value]) => {
                let Some(kind) = ty.typed().filter(|kind| *kind != crate::types::Typed::View)
                else {
                    return invalid("element writes require a typed array");
                };
                let index = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "element index")?;
                let index = temp(index, &mut place);
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::F64, "element value")?;
                let value = temp(value, &mut place);
                let stored = self.typed_conversion(kind, &value);
                self.require_helpers(&["typed_set"]);
                let module = self.typed_module();
                let (binding, target) = match &place.accessor {
                    Some(field) => ("o", format!("o.mut_{field}()")),
                    None => ("v", "v".to_owned()),
                };
                return Ok((
                    Scalar::Void,
                    wrap_prelude(
                        &place.prelude,
                        format!(
                            "{}.with_mut(|{binding}| self::{module}::set({target}.as_mut_slice(), {index}, {stored}))",
                            place.receiver
                        ),
                    ),
                ));
            }
            (Mutation::TypedCopy, [source, offset @ ..]) if offset.len() <= 1 => {
                let Some(kind) = ty.typed().filter(|kind| *kind != crate::types::Typed::View)
                else {
                    return invalid("set requires a typed array");
                };
                // The source is copied out before the lock is taken: it may be the same array.
                let source = self.typed_set_source(kind, ty, source, scope)?;
                let source = temp(format!("{source}.to_vec()"), &mut place);
                let offset = match offset.first() {
                    Some(offset) => self
                        .expression(offset, scope)?
                        .expect(Scalar::F64, "set offset")?,
                    None => "0.0".to_owned(),
                };
                let offset = temp(offset, &mut place);
                self.require_helpers(&["typed_copy"]);
                let module = self.typed_module();
                let (binding, target) = match &place.accessor {
                    Some(field) => ("o", format!("o.mut_{field}()")),
                    None => ("v", "v".to_owned()),
                };
                return Ok((
                    Scalar::Void,
                    wrap_prelude(
                        &place.prelude,
                        self.typed_copy_result(format!(
                            "{}.with_mut(|{binding}| self::{module}::copy({target}.as_mut_slice(), &{source}, {offset}))",
                            place.receiver
                        ))?,
                    ),
                ));
            }
            (Mutation::CopyWithin, [_, _, _])
                if ty
                    .typed()
                    .is_some_and(|kind| kind != crate::types::Typed::View) =>
            {
                let mut positions = Vec::new();
                for arg in args {
                    let value = self
                        .expression(arg, scope)?
                        .expect(Scalar::F64, "copyWithin position")?;
                    positions.push(temp(value, &mut place));
                }
                self.require_helpers(&["relative_index", "typed_copy_within"]);
                let (binding, target) = match &place.accessor {
                    Some(field) => ("o", format!("o.mut_{field}()")),
                    None => ("v", "v".to_owned()),
                };
                let call = format!(
                    "self::{}::typed_copy_within({target}.as_mut_slice(), {})",
                    self.int_module(),
                    positions.join(", ")
                );
                let change = if held {
                    call
                } else {
                    format!("{}.with_mut(|{binding}| {call})", place.receiver)
                };
                return Ok((Scalar::Void, wrap_prelude(&place.prelude, change)));
            }
            (Mutation::RandomFill, [object]) => {
                let (object, function) = self.random_fill(object, ty, scope)?;
                let object = temp(object, &mut place);
                let (binding, target) = match &place.accessor {
                    Some(field) => ("o", format!("o.mut_{field}()")),
                    None => ("v", "v".to_owned()),
                };
                let call = format!("{function}({object}, {target}.as_mut_slice())");
                let call = if held {
                    call
                } else {
                    format!("{}.with_mut(|{binding}| {call})", place.receiver)
                };
                return Ok((
                    Scalar::Void,
                    wrap_prelude(&place.prelude, self.must_propagate(&call)?),
                ));
            }
            (Mutation::TypedFill, [value, bounds @ ..]) if bounds.len() <= 2 => {
                let Some(kind) = ty.typed().filter(|kind| *kind != crate::types::Typed::View)
                else {
                    return invalid("fill requires a typed array");
                };
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::F64, "fill value")?;
                let value = temp(value, &mut place);
                let mut limits = Vec::new();
                for (index, default) in ["0.0", "::core::primitive::f64::INFINITY"]
                    .iter()
                    .enumerate()
                {
                    let bound = match bounds.get(index) {
                        Some(bound) => self
                            .expression(bound, scope)?
                            .expect(Scalar::F64, "fill bound")?,
                        None => (*default).to_owned(),
                    };
                    limits.push(temp(bound, &mut place));
                }
                let converted = self.typed_conversion(kind, &value);
                self.require_helpers(&["typed_fill"]);
                let module = self.typed_module();
                let (binding, target) = match &place.accessor {
                    Some(field) => ("o", format!("o.mut_{field}()")),
                    None => ("v", "v".to_owned()),
                };
                return Ok((
                    Scalar::Void,
                    wrap_prelude(
                        &place.prelude,
                        format!(
                            "{}.with_mut(|{binding}| self::{module}::fill({target}.as_mut_slice(), {converted}, {}, {}))",
                            place.receiver, limits[0], limits[1]
                        ),
                    ),
                ));
            }
            (Mutation::WriteBack, [value]) => {
                let value = self
                    .owned_value(value, scope)?
                    .expect(ty, "reordered copy")?;
                let value = temp(value, &mut place);
                let (binding, target) = match &place.accessor {
                    Some(field) => ("o", format!("o.mut_{field}()")),
                    None => ("v", "v".to_owned()),
                };
                return Ok((
                    Scalar::Void,
                    wrap_prelude(
                        &place.prelude,
                        format!(
                            "{}.with_mut(|{binding}| {{ let items = {target}; let rest = items.split_off({value}.len().min(items.len())); *items = {value}; items.extend(rest); }})",
                            place.receiver
                        ),
                    ),
                ));
            }
            (op, args) if Self::array_change(op) => {
                let Some(element) = ty.element() else {
                    return invalid("an in-place array change requires an array field");
                };
                let mut values = Vec::new();
                for (index, value) in args.iter().enumerate() {
                    // Every argument is evaluated before the array changes, as JavaScript does.
                    let expected = match (op, index) {
                        (Mutation::PushSpread | Mutation::UnshiftSpread, 0)
                        | (Mutation::SpliceSpread, 2) => ty,
                        (Mutation::PushLength | Mutation::Unshift, _)
                        | (Mutation::Fill, 0)
                        | (Mutation::SetIndex | Mutation::HoleSet, 1) => element,
                        (Mutation::Splice, 1) => Scalar::Bool,
                        (Mutation::Splice, index) if index > 2 => element,
                        _ => Scalar::F64,
                    };
                    let value = if expected == element || expected == ty {
                        self.owned_value(value, scope)?
                    } else {
                        self.expression(value, scope)?
                    }
                    .expect(expected, "array change argument")?;
                    values.push(temp(value, &mut place));
                }
                let nullable = matches!(op, Mutation::PopNullable | Mutation::ShiftNullable);
                let flatten = if !nullable && ty.flattens_element() {
                    ".flatten()"
                } else {
                    ""
                };
                let optional = if nullable {
                    Scalar::optional(element)
                } else {
                    ty.optional_element()
                };
                match op {
                    Mutation::Splice | Mutation::SpliceSpread => {
                        self.require_helpers(&["relative_index", "clamped_count"])
                    }
                    Mutation::Fill | Mutation::CopyWithin => {
                        self.require_helpers(&["relative_index"])
                    }
                    _ => {}
                }
                let module = self.int_module().to_owned();
                let relative =
                    |value: &str| format!("self::{module}::relative_index({value}, v.len())");
                let (result, body) = match (op, values.as_slice()) {
                    (Mutation::PushSpread, [items]) => {
                        (Scalar::F64, format!("v.extend({items}); v.len() as f64"))
                    }
                    (Mutation::UnshiftSpread, [items]) => (
                        Scalar::F64,
                        format!("v.splice(0..0, {items}); v.len() as f64"),
                    ),
                    (Mutation::PushLength, values) => (
                        Scalar::F64,
                        format!("v.extend([{}]); v.len() as f64", values.join(", ")),
                    ),
                    (Mutation::Pop | Mutation::PopNullable, []) => (
                        optional.expect("an array has optional elements"),
                        format!("v.pop(){flatten}"),
                    ),
                    (Mutation::Shift | Mutation::ShiftNullable, []) => (
                        optional.expect("an array has optional elements"),
                        format!("(!v.is_empty()).then(|| v.remove(0)){flatten}"),
                    ),
                    (Mutation::Unshift, values) => (
                        Scalar::F64,
                        format!("v.splice(0..0, [{}]); v.len() as f64", values.join(", ")),
                    ),
                    (Mutation::Splice, [start, counted, count, items @ ..]) => (
                        ty,
                        format!(
                            "let start = {}; let count = if {counted} {{ self::{module}::clamped_count({count}, v.len() - start) }} else {{ v.len() - start }}; v.splice(start..start + count, [{}]).collect::<{ty}>()",
                            relative(start),
                            items.join(", ")
                        ),
                    ),
                    (Mutation::SpliceSpread, [start, count, items]) => (
                        ty,
                        format!(
                            "let start = {}; let count = self::{module}::clamped_count({count}, v.len() - start); v.splice(start..start + count, {items}).collect::<{ty}>()",
                            relative(start),
                        ),
                    ),
                    (Mutation::Fill, [value, start, end]) => (
                        Scalar::Void,
                        format!(
                            "let start = {}; let end = {}.max(start); v[start..end].fill({value});",
                            relative(start),
                            relative(end)
                        ),
                    ),
                    (Mutation::CopyWithin, [target, start, end]) => (
                        Scalar::Void,
                        format!(
                            "let target = {}; let start = {}; let count = {}.saturating_sub(start).min(v.len() - target); let copy = v[start..start + count].to_vec(); v[target..target + count].clone_from_slice(&copy);",
                            relative(target),
                            relative(start),
                            relative(end)
                        ),
                    ),
                    (Mutation::SetIndex, [index, value]) => (
                        Scalar::Void,
                        format!(
                            "let index = {index}; if index >= 0.0 && index.fract() == 0.0 && index < v.len() as f64 {{ v[index as usize] = {value}; }} else if index == v.len() as f64 && index < 4294967295.0 {{ v.push({value}); }} else {{ ::core::panic!(\"an element write beyond the end of an array (a hole) is unsupported\") }}"
                        ),
                    ),
                    (Mutation::SetLength, [length]) => (
                        Scalar::Void,
                        format!(
                            "let length = {length}; if length >= 0.0 && length.fract() == 0.0 && length <= v.len() as f64 {{ v.truncate(length as usize); }} else {{ ::core::panic!(\"a length that is greater than the array's (holes) or not an array length is unsupported\") }}"
                        ),
                    ),
                    (Mutation::HoleSet, [index, value]) => (
                        Scalar::Void,
                        format!(
                            "let index = {index}; if index >= 0.0 && index.fract() == 0.0 && index < 4294967295.0 {{ let index = index as usize; if index >= v.len() {{ v.resize_with(index + 1, || ::core::option::Option::None); }} v[index] = {value}; }} else {{ ::core::panic!(\"an element write at an index that is not an array index is unsupported\") }}"
                        ),
                    ),
                    (Mutation::HoleLength, [length]) => (
                        Scalar::Void,
                        format!(
                            "let length = {length}; if length >= 0.0 && length.fract() == 0.0 && length < 4294967296.0 {{ v.resize_with(length as usize, || ::core::option::Option::None); }} else {{ ::core::panic!(\"an invalid array length\") }}"
                        ),
                    ),
                    (Mutation::HoleDelete, [index]) => (
                        Scalar::Void,
                        format!(
                            "let index = {index}; if index >= 0.0 && index.fract() == 0.0 && index < v.len() as f64 {{ v[index as usize] = ::core::option::Option::None; }}"
                        ),
                    ),
                    _ => return invalid("unsupported in-place array change"),
                };
                let place = place.direct();
                let closure = match &place.accessor {
                    Some(field) => format!("|o| {{ let v = o.mut_{field}(); {body} }}"),
                    None => format!("|v| {{ {body} }}"),
                };
                let change = format!("{}.with_mut({closure})", place.receiver);
                return Ok((result, wrap_prelude(&place.prelude, change)));
            }
            _ => return invalid("unsupported in-place change of a field"),
        };
        let place = place.direct();
        let target = match &place.accessor {
            Some(field) => format!("o.mut_{field}()"),
            None => "v".to_owned(),
        };
        let binding = if place.accessor.is_some() { "o" } else { "v" };
        let change = if held {
            format!("{target}.{}", call.trim_end_matches(';'))
        } else if call.ends_with(';') {
            format!(
                "{}.with_mut(|{binding}| {{ {target}.{call} }})",
                place.receiver
            )
        } else {
            format!("{}.with_mut(|{binding}| {target}.{call})", place.receiver)
        };
        Ok((result, wrap_prelude(&place.prelude, change)))
    }

    /// The in-place changes of an array held in a field (see `Mutation`).
    fn array_change(op: Mutation) -> bool {
        matches!(
            op,
            Mutation::PushLength
                | Mutation::PushSpread
                | Mutation::UnshiftSpread
                | Mutation::Pop
                | Mutation::PopNullable
                | Mutation::Shift
                | Mutation::ShiftNullable
                | Mutation::Unshift
                | Mutation::Splice
                | Mutation::SpliceSpread
                | Mutation::Fill
                | Mutation::CopyWithin
                | Mutation::SetIndex
                | Mutation::SetLength
                | Mutation::HoleSet
                | Mutation::HoleLength
                | Mutation::HoleDelete
        )
    }

    /// Whether `place` is a field of the object the enclosing statements hold locked as `o`
    /// (see `locks`): its reads and writes then go through `o` without locking again.
    fn holds(&self, place: &Place) -> bool {
        place.prelude.is_empty()
            && place.accessor.is_some()
            && self.held.borrow().as_deref() == Some(place.receiver.as_str())
    }

    /// What `class` is called, if it is one of the classes the front end makes for the arrays and
    /// dictionaries that several variables share: all it has is `items`.
    fn shared_collection(&self, class: &str) -> Option<&'static str> {
        let kind = shared_kind(class)?;
        let info = self.classes.get(class)?;
        (info.root == class
            && self.hierarchy(class).len() == 1
            && matches!(info.chain.as_slice(), [(field, _)]
                if field.name == "items" && field.presence.is_none()))
        .then_some(kind)
    }

    /// `Handle::new(Root::Class { .. })`: a new object of a concrete class.
    pub(super) fn object_new(
        &self,
        class: &str,
        fields: &[Expr],
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let Some(info) = self.classes.get(class) else {
            return invalid(format!("unknown class {class}"));
        };
        if info.is_abstract {
            return invalid(format!(
                "cannot create an instance of abstract class {class}"
            ));
        }
        if info.chain.len() != fields.len() {
            return invalid(format!("class {class} needs a value for every field"));
        }
        let values = info
            .chain
            .iter()
            .zip(fields)
            .map(|((field, emitted), value)| {
                let value = self
                    .owned_value(value, scope)?
                    .expect(field.ty, "object field")?;
                Ok(if value == *emitted {
                    value
                } else {
                    format!("{emitted}: {value}")
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let root = &info.root;
        let body = if values.is_empty() {
            "{}".to_owned()
        } else {
            format!("{{ {} }}", values.join(", "))
        };
        let made = if self.shared_collection(class).is_some() {
            let named = format!("{}: ", info.chain[0].1);
            let value = values[0].strip_prefix(&named).unwrap_or(&values[0]);
            format!("self::{class}::of({value})")
        } else {
            format!("self::__tsr_object::Handle::new({root}TsrObject::{class} {body})")
        };
        Ok((Scalar::class(root), made))
    }

    /// `value instanceof class`, reading the object's variant under a brief lock.
    /// The closure testing an object of the hierarchy `root` for being an instance of `class`.
    pub(super) fn instance_test(&self, root: &str, class: &str) -> Result<String> {
        let test = self.instance_predicate(root, class)?;
        let parameter = if test == "true" || test == "false" {
            "_"
        } else {
            "o"
        };
        Ok(format!("|{parameter}| {test}"))
    }

    fn instance_predicate(&self, root: &str, class: &str) -> Result<String> {
        let Some(info) = self.classes.get(class) else {
            return invalid(format!("unknown class {class}"));
        };
        let variants = self.variants(root);
        let matching = if info.root == root {
            variants
                .iter()
                .filter(|variant| self.extends(variant, class))
                .map(|variant| format!("{root}TsrObject::{variant} {{ .. }}"))
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        Ok(if matching.is_empty() {
            "false".to_owned()
        } else if matching.len() == variants.len() {
            "true".to_owned()
        } else {
            format!("::core::matches!(o, {})", matching.join(" | "))
        })
    }

    /// The test for `class` of an object that is otherwise of the class `or`.
    fn instance_choice(&self, root: &str, class: &str, or: Option<&str>) -> Result<String> {
        let test = self.instance_predicate(root, class)?;
        let Some(or) = or else {
            return Ok(test);
        };
        let other = self.instance_predicate(root, or)?;
        let covered = self
            .variants(root)
            .iter()
            .all(|variant| self.extends(variant, class) || self.extends(variant, or));
        if covered || test == "true" || other == "true" {
            return Ok(test);
        }
        Ok(format!(
            "{{ let first = {test}; ::core::assert!(first || {other}, \"an object of a generic class was made with other type arguments than it is used with, which is unsupported\"); first }}"
        ))
    }

    pub(super) fn instance_of(
        &self,
        value: &Expr,
        class: &str,
        or: Option<&str>,
        scope: &Scopes,
    ) -> Result<String> {
        let ty = self.expression_type(value, scope)?;
        let (handle, optional) = match ty.defined() {
            Some(inner) => (inner, true),
            None => (ty, false),
        };
        let Some(root) = handle.class_name() else {
            return invalid("instanceof requires an object");
        };
        if !optional
            && let Expr::Variable { name } = value
            && self.held.borrow().as_deref() == Some(self.emitted_name(name, scope))
        {
            return self.instance_choice(&root, class, or);
        }
        let test = match (self.instance_choice(&root, class, or)?, or) {
            (choice, Some(_)) if choice != "true" && choice != "false" => format!("|o| {choice}"),
            _ => self.instance_test(&root, class)?,
        };
        if optional {
            let input = match self.place(value, scope)? {
                Some((place, _)) => format!("{place}.as_ref()"),
                None => format!(
                    "{}.as_ref()",
                    self.render_expression(value, scope, true)?.rust
                ),
            };
            return Ok(format!("{input}.is_some_and(|object| object.with({test}))"));
        }
        let receiver = match self.place(value, scope)? {
            Some((place, _)) => place,
            None => self.render_expression(value, scope, true)?.rust,
        };
        Ok(format!("{receiver}.with({test})"))
    }

    /// `a === b` on objects: identity, not contents.
    pub(super) fn identity(
        &self,
        left: &Expr,
        right: &Expr,
        negate: bool,
        scope: &Scopes,
    ) -> Result<String> {
        let ty = self.expression_type(left, scope)?;
        if self.expression_type(right, scope)? != ty {
            return invalid("identity comparison of different types");
        }
        let not = if negate { "!" } else { "" };
        if ty.is_class() {
            let left = self.record_borrow(left, scope)?;
            let right = self.record_borrow(right, scope)?;
            return Ok(format!(
                "{not}self::__tsr_object::Handle::same({left}, {right})"
            ));
        }
        let side = |value: &Expr| -> Result<String> {
            Ok(match self.place(value, scope)? {
                Some((place, _)) => format!("{place}.as_ref()"),
                None => format!(
                    "{}.as_ref()",
                    self.render_expression(value, scope, true)?.rust
                ),
            })
        };
        Ok(format!(
            "{not}::core::cmp::PartialEq::eq(&{}, &{})",
            side(left)?,
            side(right)?
        ))
    }

    /// The `util.inspect` of a thrown object of the hierarchy `root` (a closure converting to
    /// `__tsr_error::Inspect`), laid out by the console runtime's `inspect` with the options
    /// of an uncaught value; `None` when a class or field is not described or has a type it
    /// cannot show.
    fn inspect_closure(&self, root: &str, classes: &[InspectClass]) -> Result<Option<String>> {
        let Some(value) = self.inspect_object_tree(root, "__tsr_object", classes, 0)? else {
            return Ok(None);
        };
        self.require_console()?;
        Ok(Some(format!(
            "|__tsr_value| __tsr_value.downcast_ref::<{root}>().map_or_else(::std::vec::Vec::new, |__tsr_object| self::__tsr_host_console::inspect(&{value}, self::__tsr_host_console::UNCAUGHT))"
        )))
    }

    /// A console `Value` of the object `value` (a reference to a handle of the hierarchy
    /// `root`): one arm per concrete class, with its own fields.
    fn inspect_object_tree(
        &self,
        root: &str,
        value: &str,
        classes: &[InspectClass],
        depth: usize,
    ) -> Result<Option<String>> {
        // Field types are acyclic (the front end checks), so this stays shallow.
        if depth > 16 {
            return Ok(None);
        }
        let mut arms = Vec::new();
        for variant in self.variants(root) {
            let Some(class) = classes.iter().find(|class| class.class == variant) else {
                return Ok(None);
            };
            let Some(info) = self.classes.get(variant) else {
                return Ok(None);
            };
            let mut bindings = Vec::new();
            let mut entries = Vec::new();
            for (index, field) in class.fields.iter().enumerate() {
                let Some((declared, emitted)) = info
                    .chain
                    .iter()
                    .find(|(declared, _)| declared.name == field.field)
                else {
                    return Ok(None);
                };
                let local = format!("__tsr_f{depth}_{index}");
                bindings.push(format!("{emitted}: {local}"));
                let shown = if let Some(inner) = declared.ty.defined() {
                    let some = format!("__tsr_s{depth}_{index}");
                    let Some(present) = self.inspect_tree(inner, &some, classes, depth + 1)? else {
                        return Ok(None);
                    };
                    let empty = if field.null { "Null" } else { "Undefined" };
                    format!(
                        "match {local} {{ ::core::option::Option::Some({some}) => {present}, ::core::option::Option::None => {CONSOLE_VALUE}::{empty} }}"
                    )
                } else {
                    let Some(shown) = self.inspect_tree(declared.ty, &local, classes, depth + 1)?
                    else {
                        return Ok(None);
                    };
                    shown
                };
                entries.push(format!(
                    "({}, {shown})",
                    super::inspect::key_text(&field.key)
                ));
            }
            let pattern = if bindings.is_empty() {
                format!("{root}TsrObject::{variant} {{ .. }}")
            } else {
                format!(
                    "{root}TsrObject::{variant} {{ {}, .. }}",
                    bindings.join(", ")
                )
            };
            // `getPrefix`: the constructor's name, and the tag unless the name already shows it.
            let mut prefix = class.label.clone();
            if let Some(tag) = class.tag.as_deref().filter(|tag| !tag.is_empty()) {
                let shown = match class.label.find(tag) {
                    None => true,
                    Some(position) => class.label[position + tag.len()..]
                        .chars()
                        .next()
                        .is_some_and(|next| next.is_lowercase() || !next.is_alphabetic()),
                };
                if shown {
                    prefix.push_str(&format!(" [{tag}]"));
                }
            }
            arms.push(format!(
                "{pattern} => {CONSOLE_VALUE}::Object(self::__tsr_host_console::Object {{ id: 0, class: ::core::option::Option::Some({prefix:?}), fields: ::std::vec![{}], accessors: &[] }})",
                entries.join(", ")
            ));
        }
        Ok(Some(format!(
            "{value}.with(|__tsr_o| match __tsr_o {{ {} }})",
            arms.join(", ")
        )))
    }

    /// A console `Value` of `value`, a reference to a value of the type `ty`.
    fn inspect_tree(
        &self,
        ty: Scalar,
        value: &str,
        classes: &[InspectClass],
        depth: usize,
    ) -> Result<Option<String>> {
        Ok(Some(match ty {
            Scalar::F64 => format!("{CONSOLE_VALUE}::Number(*{value})"),
            Scalar::Text => format!("{CONSOLE_VALUE}::Text({value}.to_vec())"),
            Scalar::Bool => format!("{CONSOLE_VALUE}::Bool(*{value})"),
            _ => {
                if let Some(members) = ty.union_members() {
                    let path = super::union_path(ty);
                    let item = format!("__tsr_u{depth}");
                    let mut arms = Vec::new();
                    for member in members {
                        if ![Scalar::F64, Scalar::Text, Scalar::Bool].contains(&member) {
                            return Ok(None);
                        }
                        let Some(variant) = ty.union_variant(member) else {
                            return Ok(None);
                        };
                        let Some(shown) = self.inspect_tree(member, &item, classes, depth + 1)?
                        else {
                            return Ok(None);
                        };
                        arms.push(format!("{path}::{variant}({item}) => {shown}"));
                    }
                    format!("match {value} {{ {} }}", arms.join(", "))
                } else if let Some(element) = ty.element() {
                    if element.defined().is_some() || depth > 16 {
                        return Ok(None);
                    }
                    let item = format!("__tsr_e{depth}");
                    let Some(shown) = self.inspect_tree(element, &item, classes, depth + 1)? else {
                        return Ok(None);
                    };
                    // Entries other than numbers and booleans may hold text that is not ASCII,
                    // measured when the array's entries are grouped.
                    if element != Scalar::F64 && element != Scalar::Bool {
                        self.require_helpers(&["host_console_widths"]);
                    }
                    format!(
                        "{CONSOLE_VALUE}::Array({value}.iter().map(|{item}| {shown}).collect())"
                    )
                } else if let Some(root) = ty.class_name() {
                    match self.classes.get(root.as_str()) {
                        Some(info) if !info.error => {}
                        _ => return Ok(None),
                    }
                    return self.inspect_object_tree(&root, value, classes, depth + 1);
                } else {
                    return Ok(None);
                }
            }
        }))
    }

    /// Preserve object identity for thrown and rejected error instances.
    pub(super) fn error_object(
        &self,
        value: &Expr,
        inspect: Option<&[InspectClass]>,
        label: Option<&str>,
        scope: &Scopes,
    ) -> Result<String> {
        let ty = self.expression_type(value, scope)?;
        if ty.func_signature().is_some() {
            // A function value: the error holds it, with its identity.
            let value = self.expression(value, scope)?.rust;
            let temp = self.fresh_local_name("__tsr_thrown", scope);
            let label = label.map_or_else(String::new, |label| format!(".labelled({label:?})"));
            return Ok(format!(
                "{{ let {temp} = {value}; self::__tsr_error::Error::function({temp}.identity(), {temp}){label} }}"
            ));
        }
        let Some(root) = ty.class_name() else {
            return invalid("only class instances and functions can be thrown as objects");
        };
        let Some(info) = self.classes.get(root.as_str()) else {
            return invalid("only objects of compiled classes can be thrown");
        };
        // The thrown object may be of any class of the hierarchy.
        let opaque = if self.data_reasons
            && self
                .classes
                .values()
                .any(|class| class.root == root && class.members)
        {
            ".opaque()"
        } else {
            ""
        };
        if !info.error {
            // An object of a class not extending Error: the error holds the object.
            let value = self.expression(value, scope)?.rust;
            let temp = self.fresh_local_name("__tsr_thrown", scope);
            let inspect = match inspect {
                Some(classes) => self.inspect_closure(&root, classes)?,
                None => None,
            };
            let inspect =
                inspect.map_or_else(String::new, |inspect| format!(".inspected({inspect})"));
            return Ok(format!(
                "{{ let {temp} = {value}; self::__tsr_error::Error::instance({temp}.address(), {temp}){inspect}{opaque} }}"
            ));
        }
        let (_, name, _) = self.class_field(&root, "name")?;
        let (_, message, _) = self.class_field(&root, "message")?;
        let value = self.expression(value, scope)?.rust;
        let described = self.error_text(&root)?;
        // One function makes them all, unless a class's own `toString` has to run here.
        let shared = described.is_empty();
        let temp = if shared {
            "thrown".to_owned()
        } else {
            self.fresh_local_name("__tsr_thrown", scope)
        };
        // An object given a `cause` passes it to the error.
        let cause = match self.class_field(&root, "tsr_cause") {
            Ok((_, cause, _)) => {
                format!("let __tsr_cause = {temp}.with(|o| o.ref_{cause}().clone()); ")
            }
            Err(_) => String::new(),
        };
        // A dynamic value of the object is compared by its address.
        let (address, at) = if self.data_reasons {
            (
                format!("let __tsr_address = {temp}.address(); "),
                ".at(__tsr_address)",
            )
        } else {
            (String::new(), "")
        };
        let error = format!(
            "self::__tsr_error::Error::object({temp}.with(|o| o.ref_{name}().clone()), {temp}.with(|o| o.ref_{message}().clone()), {temp}){at}{opaque}{described}"
        );
        let cause = format!("{address}{cause}");
        if shared {
            let body = if cause == address {
                format!("    {address}{error}\n")
            } else {
                format!(
                    "    {cause}\n    let error = {error};\n    match __tsr_cause {{\n        ::core::option::Option::Some(cause) => error.with_cause(cause),\n        ::core::option::Option::None => error,\n    }}\n"
                )
            };
            *self.error_maker.borrow_mut() = Some(format!(
                "\n/// What a `throw` of an instance of an error class throws: the error, holding the object.\nfn __tsr_error_of(thrown: self::{root}) -> self::__tsr_error::Error {{\n{body}}}\n"
            ));
            return Ok(format!("__tsr_error_of({value})"));
        }
        Ok(if cause == address {
            format!("{{ let {temp} = {value}; {address}{error} }}")
        } else {
            format!(
                "{{ let {temp} = {value}; {cause}let __tsr_error = {error}; match __tsr_cause {{ ::core::option::Option::Some(cause) => __tsr_error.with_cause(cause), ::core::option::Option::None => __tsr_error }} }}"
            )
        })
    }
}

impl Emitter<'_> {
    /// What gives an error made of an object of the hierarchy `root` the string its class's
    /// `toString` returns, where a class overrides it.
    fn error_text(&self, root: &str) -> Result<String> {
        let Some(name) = self.error_text else {
            return Ok(String::new());
        };
        let Some(function) = self.emitted_globals.get(name) else {
            return invalid(format!("unknown function {name}"));
        };
        if self.fallible.contains(name) {
            return invalid("a toString of a class extending Error that can throw is unsupported");
        }
        Ok(format!(
            ".described(|__tsr_value| {function}(__tsr_value.downcast_ref::<{root}>().expect(\"a thrown object of its class\")))"
        ))
    }
}

/// Whether the Rust names a variable that the parameter of a closure changing an object hides.
pub(super) fn names(rust: &str, parameter: &str) -> bool {
    rust.split(|c: char| !c.is_alphanumeric() && c != '_')
        .any(|word| word == parameter)
}

fn wrap_prelude(prelude: &[String], value: String) -> String {
    if prelude.is_empty() {
        value
    } else {
        format!("{{ {} {value} }}", prelude.join(" "))
    }
}

/// The runtime of shared objects.
pub(super) const OBJECT_MODULE: &str = include_str!("../object_runtime.rs");

/// Whether Clippy may call a type written `ty` complex: each path counts ten times its nesting.
pub(super) fn complex(ty: &str) -> bool {
    let mut depth = 1;
    let mut score = 0;
    let mut path = false;
    for character in ty.chars() {
        match character {
            '<' => depth += 1,
            '>' => depth -= 1,
            _ if character.is_alphanumeric() || matches!(character, '_' | ':') => {
                if !path {
                    score += 10 * depth;
                }
                path = true;
                continue;
            }
            _ => {}
        }
        path = false;
    }
    score > 200
}

/// What the class of this name shares, if the compiler made it to share a collection.
fn shared_kind(class: &str) -> Option<&'static str> {
    let (kind, number) = [
        ("SharedArray", "array"),
        ("SharedDict", "dictionary"),
        ("SharedMap", "`Map`"),
        ("SharedSet", "`Set`"),
    ]
    .into_iter()
    .find_map(|(prefix, kind)| Some((kind, class.strip_prefix(prefix)?)))?;
    (!number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())).then_some(kind)
}
