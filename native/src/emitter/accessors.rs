//! Reading and writing one field of an object, as a method of its handle: `item.qty()` for
//! `item.with(|o| *o.ref_qty())`, and `item.set_qty(2.0)` for `item.with_mut(|o| *o.mut_qty() = 2.0)`.
//! The array a handle shares has `points.at(0.0)`, `points.len()` and `points.push(point)` too.
//! This is done to the finished text: what is written before it tells by `with` which code takes a
//! lock.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt::Write as _;

use super::paths::{part_of_name, skipped, waits};
use crate::types::Scalar;

/// Methods a handle has already, from its type and the traits of the runtime, and those of a
/// shared array below.
const TAKEN: &[&str] = &[
    "address",
    "as_mut",
    "as_ref",
    "assign",
    "at",
    "borrow",
    "borrow_mut",
    "call",
    "clone",
    "clone_from",
    "clone_into",
    "cmp",
    "constructor",
    "deref",
    "deref_mut",
    "downgrade",
    "drop",
    "env",
    "eq",
    "fmt",
    "hash",
    "inherits",
    "is_empty",
    "into",
    "invoke",
    "item",
    "json",
    "keys",
    "len",
    "ne",
    "new",
    "number",
    "of",
    "partial_cmp",
    "property",
    "push",
    "readable",
    "same",
    "shown",
    // (Of a module's constant that is set while the program loads, which holds the handle.)
    "store",
    "takes",
    "text",
    "to_json",
    "to_owned",
    "to_string",
    "trace",
    "try_into",
    "type_id",
    "watch",
    "with",
    "with_mut",
];

/// Where the methods of a handle go in the text, before its class.
const MARK: &str = "//@handle ";

/// What follows a value that is there.
const DEFINED: &str = ".expect(\"value is not undefined\")";

/// The line where the methods of the handle of `root` go.
pub(super) fn mark(root: &str) -> String {
    format!("{MARK}{root}\n")
}

/// A class whose handle gets methods: its fields by their Rust names, and whether it is the array
/// a handle shares.
pub(super) struct Class {
    pub(super) fields: Vec<(String, Scalar)>,
    pub(super) array: bool,
    /// The same for a `Map`, a `Set` or a dictionary.
    pub(super) keyed: bool,
}

/// What the program's own code calls.
#[derive(Default)]
struct Used {
    read: BTreeSet<String>,
    written: BTreeSet<String>,
    /// `at`, `item`, `len`, `is_empty` and `push`.
    array: BTreeSet<&'static str>,
    /// Those of `KEYED`.
    keyed: BTreeSet<&'static str>,
    /// Those the program's dictionaries have (the runtime holds only what is used).
    dictionary: BTreeSet<&'static str>,
}

struct Names<'a> {
    fields: HashSet<&'a str>,
    /// The fields that hold nothing (`()`), which no method gives.
    empty: HashSet<&'a str>,
    /// The field that only shared arrays have.
    items: Option<&'a str>,
    /// The field that only shared maps, sets and dictionaries have.
    entries: Option<&'a str>,
}

/// The methods of shared maps, sets and dictionaries, and whether they change them.
const KEYED: &[(&str, bool)] = &[
    ("get", false),
    ("has", false),
    ("size", false),
    ("set", true),
    ("set_ref", true),
    ("update_ref", true),
    ("add", true),
    ("add_ref", true),
    ("delete", true),
];

impl Names<'_> {
    /// The method that reads `field`. (`text()` is a method every object has.)
    fn reader(&self, field: &str) -> String {
        if TAKEN.contains(&field) || self.is_writer(field) {
            format!("get_{field}")
        } else {
            field.to_owned()
        }
    }

    /// Whether `name` is what the method that writes another field is called.
    fn is_writer(&self, name: &str) -> bool {
        name.strip_prefix("set_")
            .is_some_and(|field| self.fields.contains(field))
    }

    /// Whether `field` has methods: no other field is called what they are called.
    fn has_methods(&self, field: &str) -> bool {
        self.fields.contains(field) && !self.empty.contains(field) && {
            let reader = self.reader(field);
            reader == field || !self.fields.contains(reader.as_str())
        }
    }
}

/// `source` with the fields of `classes` (by their hierarchy's root) read and written by methods.
pub(super) fn with_methods(source: &str, classes: &BTreeMap<String, Class>) -> String {
    // The one field of the classes that are `shared`, if no other class has one called so.
    let only = |shared: fn(&Class) -> bool| {
        let mut found = classes
            .values()
            .filter(|class| shared(class))
            .flat_map(|class| class.fields.iter().map(|(name, _)| name.as_str()));
        let name = found.next()?;
        (found.all(|other| other == name)
            && !classes
                .values()
                .any(|class| !shared(class) && class.fields.iter().any(|(field, _)| field == name)))
        .then_some(name)
    };
    let names = Names {
        fields: classes
            .values()
            .flat_map(|class| class.fields.iter().map(|(name, _)| name.as_str()))
            .collect(),
        empty: classes
            .values()
            .flat_map(|class| class.fields.iter())
            .filter(|(_, ty)| ty.to_string() == "()")
            .map(|(name, _)| name.as_str())
            .collect(),
        items: only(|class| class.array),
        entries: only(|class| class.keyed),
    };
    let mut used = Used {
        dictionary: KEYED
            .iter()
            .map(|(method, _)| *method)
            .filter(|method| has_dictionary_method(source, method))
            .collect(),
        ..Used::default()
    };
    let text = without_steps(&calls(source, &names, &mut used), &mut used);
    let mut result = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(at) = rest.find(MARK) {
        result.push_str(&rest[..at]);
        let line = &rest[at + MARK.len()..];
        let end = line.find('\n').unwrap_or(line.len());
        if let Some(class) = classes.get(&line[..end]) {
            result.push_str(&methods(&line[..end], class, &names, &used));
        }
        rest = line.get(end + 1..).unwrap_or_default();
    }
    result.push_str(rest);
    result
}

/// The methods of the handle of `root` that the program calls.
fn methods(root: &str, class: &Class, names: &Names, used: &Used) -> String {
    let mut text = String::new();
    for (field, ty) in &class.fields {
        if used.read.contains(field) {
            let read = if ty.is_owned() {
                format!("o.ref_{field}().clone()")
            } else {
                format!("*o.ref_{field}()")
            };
            write!(
                text,
                "\n    pub fn {}(&self) -> {ty} {{\n        self.with(|o| {read})\n    }}\n",
                names.reader(field)
            )
            .expect("writing to a String");
        }
        if used.written.contains(field) {
            write!(
                text,
                "\n    pub fn set_{field}(&self, value: {ty}) {{\n        self.with_mut(|o| *o.mut_{field}() = value);\n    }}\n"
            )
            .expect("writing to a String");
        }
    }
    if let (true, [(field, ty)]) = (class.array, class.fields.as_slice())
        && let Some(element) = ty.element()
    {
        for (name, method) in [
            (
                "at",
                format!(
                    "    /// The item at `index`, if there is one.\n    pub fn at(&self, index: f64) -> ::core::option::Option<{element}> {{\n        self.with(|o| self::__tsr_array_ops::at(o.ref_{field}().as_slice(), index))\n    }}\n"
                ),
            ),
            (
                "item",
                format!(
                    "    /// The item at `index`, which the array has.\n    #[track_caller]\n    pub fn item(&self, index: f64) -> {element} {{\n        self.with(|o| self::__tsr_array_ops::at(o.ref_{field}().as_slice(), index)){DEFINED}\n    }}\n"
                ),
            ),
            (
                "len",
                format!(
                    "    pub fn len(&self) -> usize {{\n        self.with(|o| o.ref_{field}().len())\n    }}\n"
                ),
            ),
            (
                "is_empty",
                format!(
                    "    pub fn is_empty(&self) -> bool {{\n        self.with(|o| o.ref_{field}().is_empty())\n    }}\n"
                ),
            ),
            (
                "push",
                format!(
                    "    pub fn push(&self, item: {element}) {{\n        self.with_mut(|o| o.mut_{field}().push(item));\n    }}\n"
                ),
            ),
        ] {
            if used.array.contains(name) {
                text.push('\n');
                text.push_str(&method);
            }
        }
    }
    if let (true, [(field, ty)]) = (class.keyed, class.fields.as_slice()) {
        text.push_str(&keyed_methods(field, *ty, used));
    }
    let Some(text) = text.strip_prefix('\n') else {
        return text;
    };
    let complexity = if class
        .fields
        .iter()
        .any(|(_, ty)| super::classes::complex(&ty.to_string()))
    {
        ", clippy::type_complexity"
    } else {
        ""
    };
    format!(
        "\n#[allow(dead_code, clippy::len_without_is_empty, clippy::wrong_self_convention{complexity})]\nimpl self::__tsr_object::Handle<{root}TsrObject> {{\n{text}}}\n"
    )
}

/// Whether the dictionaries' module in `source` has this method.
fn has_dictionary_method(source: &str, method: &str) -> bool {
    source
        .split_once("mod __tsr_dict {")
        .is_some_and(|(_, module)| {
            let end = module.find("\n}").unwrap_or(module.len());
            module[..end].contains(&format!("pub fn {method}("))
        })
}

/// The methods of a handle of a `Map`, a `Set` or a dictionary that the program calls.
fn keyed_methods(field: &str, ty: Scalar, used: &Used) -> String {
    let text_key = "::std::vec::Vec<::core::primitive::u16>".to_owned();
    let (key, value, dict) = if let Some(key) = ty.map_key() {
        (key.to_string(), ty.map_value(), false)
    } else if let Some(value) = ty.dict_value() {
        (text_key.clone(), Some(value), true)
    } else {
        return String::new();
    };
    let query = if key == text_key {
        "&[::core::primitive::u16]".to_owned()
    } else {
        format!("&<{key} as self::__tsr_map::Key>::Query")
    };
    let value = value.map(|value| value.to_string());
    let mut text = String::new();
    for (method, changes) in KEYED {
        if !used.keyed.contains(method) || dict && !used.dictionary.contains(method) {
            continue;
        }
        let (parameters, arguments, result) = match (*method, &value) {
            ("get", Some(value)) => (
                format!("key: {query}"),
                "key",
                format!(" -> ::core::option::Option<{value}>"),
            ),
            ("has", _) if dict => (
                format!("key: {query}, inherited_names: bool"),
                "key, inherited_names",
                " -> bool".to_owned(),
            ),
            ("has" | "delete", _) if !dict => {
                (format!("key: {query}"), "key", " -> bool".to_owned())
            }
            ("size", _) if !dict => (String::new(), "", " -> ::core::primitive::f64".to_owned()),
            ("set", Some(value)) => (
                format!("key: {key}, value: {value}"),
                "key, value",
                String::new(),
            ),
            ("set_ref", Some(value)) if !dict => (
                format!("key: {query}, value: {value}"),
                "key, value",
                String::new(),
            ),
            ("update_ref", Some(value)) if !dict => (
                format!(
                    "key: {query}, value: impl FnOnce(::core::option::Option<{value}>) -> {value}"
                ),
                "key, value",
                String::new(),
            ),
            ("add", None) => (format!("value: {key}"), "value", String::new()),
            ("add_ref", None) => (format!("value: {query}"), "value", String::new()),
            _ => continue,
        };
        let separator = if parameters.is_empty() { "" } else { ", " };
        let body = match (*changes, result.is_empty()) {
            (false, _) => format!("self.with(|o| o.ref_{field}().{method}({arguments}))"),
            (true, false) => {
                format!("self.with_mut(|o| o.mut_{field}().{method}({arguments}))")
            }
            (true, true) => format!(
                "self.with_mut(|o| {{\n            o.mut_{field}().{method}({arguments});\n        }});"
            ),
        };
        write!(
            text,
            "\n    pub fn {method}(&self{separator}{parameters}){result} {{\n        {body}\n    }}\n"
        )
        .expect("writing to a String");
    }
    text
}

/// The call of a map's, set's or dictionary's own method that the closure of `.with(..)` or
/// `.with_mut(..)` in `body` only makes, and where the closure's `)` ends.
fn keyed_call(
    body: &str,
    changes: bool,
    names: &Names,
    used: &mut Used,
) -> Option<(String, usize)> {
    let access = if changes { "mut" } else { "ref" };
    let (rest, block) = match body.strip_prefix('{') {
        Some(rest) => (rest.trim_start(), true),
        None => (body, false),
    };
    let rest = rest.strip_prefix(&format!("o.{access}_{}().", names.entries?))?;
    // (`set` is not `set_ref`: a `(` follows.)
    let (method, _) = KEYED.iter().find(|(method, change)| {
        *change == changes
            && rest
                .strip_prefix(method)
                .is_some_and(|rest| rest.starts_with('('))
    })?;
    let list = &rest[method.len() + 1..];
    let (arguments, end) = arguments(list, names, used)?;
    // (Only `delete` gives something that is used.)
    if changes && block == (*method == "delete") {
        return None;
    }
    let mut after = list[end..].strip_prefix(')')?;
    if block {
        after = after.strip_prefix(';')?.trim_start().strip_prefix('}')?;
    }
    let after = after.strip_prefix(')')?;
    used.keyed.insert(method);
    Some((format!(".{method}({arguments})"), body.len() - after.len()))
}

/// `source` with each closure that only reads or writes a field as a call.
fn calls(source: &str, names: &Names, used: &mut Used) -> String {
    let bytes = source.as_bytes();
    let mut result = String::with_capacity(source.len());
    let (mut at, mut copied) = (0, 0);
    while at < bytes.len() {
        if let Some(end) = skipped(source, at) {
            at = end;
            continue;
        }
        // What is only read needs no copy, and its length no slice.
        let extra = match source[at..].strip_prefix(".clone()") {
            _ if bytes[at] != b'.' => 0,
            Some(rest) if rest.starts_with(".with(|o| ") || sliced(rest) => ".clone()".len(),
            // (An iterator has no length to ask for.)
            _ if sliced(&source[at..]) && !source[..at].ends_with(".iter()") => ".as_slice()".len(),
            _ => 0,
        };
        if extra > 0 {
            result.push_str(&source[copied..at]);
            at += extra;
            copied = at;
            continue;
        }
        if bytes[at] == b'.'
            && let Some((call, end)) = call(&source[at..], names, used)
        {
            result.push_str(&source[copied..at]);
            result.push_str(&call);
            at += end;
            copied = at;
            continue;
        }
        at += 1;
    }
    result.push_str(&source[copied..]);
    result
}

/// Whether `text` takes the length of a slice.
fn sliced(text: &str) -> bool {
    text.strip_prefix(".as_slice()")
        .is_some_and(|rest| rest.starts_with(".len()") || rest.starts_with(".is_empty()"))
}

/// The method call for the `.with(..)` or `.with_mut(..)` that `text` starts with, and where that
/// ends.
fn call(text: &str, names: &Names, used: &mut Used) -> Option<(String, usize)> {
    let name = |rest: &str| {
        let end = rest.bytes().position(|byte| !part_of_name(byte))?;
        names
            .has_methods(&rest[..end])
            .then(|| (rest[..end].to_owned(), end))
    };
    if let Some(body) = text.strip_prefix(".with(|o| ") {
        let start = text.len() - body.len();
        for (head, tail) in [("*o.ref_", "())"), ("o.ref_", "().clone())")] {
            if let Some(rest) = body.strip_prefix(head)
                && let Some((field, end)) = name(rest)
                && rest[end..].starts_with(tail)
            {
                let call = format!(".{}()", names.reader(&field));
                used.read.insert(field);
                return Some((call, start + head.len() + end + tail.len()));
            }
        }
        if let Some((call, end)) = keyed_call(body, false, names, used) {
            return Some((call, start + end));
        }
        let items = names.items?;
        for method in ["len", "is_empty"] {
            let read = format!("o.ref_{items}().{method}())");
            if body.starts_with(&read) {
                used.array.insert(method);
                return Some((format!(".{method}()"), start + read.len()));
            }
        }
        let at = format!("self::__tsr_array_ops::at(o.ref_{items}().as_slice(), ");
        let index = body.strip_prefix(&at)?;
        let (index, end) =
            argument(index, names, used).filter(|(_, end)| index[*end..].starts_with("))"))?;
        let end = start + at.len() + end + 2;
        if text[end..].starts_with(DEFINED) {
            used.array.insert("item");
            return Some((format!(".item({index})"), end + DEFINED.len()));
        }
        used.array.insert("at");
        return Some((format!(".at({index})"), end));
    }
    let body = text.strip_prefix(".with_mut(|o| ")?;
    let start = text.len() - body.len();
    if let Some(rest) = body.strip_prefix("*o.mut_") {
        let (field, at) = name(rest)?;
        let value = rest[at..].strip_prefix("() = ")?;
        let (stored, end) = argument(value, names, used)?;
        if !value[end..].starts_with(')') {
            return None;
        }
        let call = format!(".set_{field}({stored})");
        used.written.insert(field);
        return Some((call, text.len() - value.len() + end + 1));
    }
    if let Some((call, end)) = keyed_call(body, true, names, used) {
        return Some((call, start + end));
    }
    let push = format!("o.mut_{}().push(", names.items?);
    let item = body.strip_prefix(&push)?;
    let (item, end) =
        argument(item, names, used).filter(|(_, end)| item[*end..].starts_with("))"))?;
    used.array.insert("push");
    Some((format!(".push({item})"), start + push.len() + end + 2))
}

/// The argument at the start of `text` with its own fields read by methods, and where it ends; none
/// if it is not one expression or needs the object `o` whose lock the closure holds.
fn argument(text: &str, names: &Names, used: &mut Used) -> Option<(String, usize)> {
    let end = list_end(text, false)?;
    let argument = calls(&text[..end], names, used);
    (!super::classes::names(&argument, "o")).then_some((argument, end))
}

/// The same of the arguments up to a call's `)`.
fn arguments(text: &str, names: &Names, used: &mut Used) -> Option<(String, usize)> {
    let end = list_end(text, true)?;
    let arguments = calls(&text[..end], names, used);
    (!super::classes::names(&arguments, "o")).then_some((arguments, end))
}

/// Where the `)` is that closes the list `text` is the rest of; none if there is more than one
/// expression before it, unless `several` may be there.
fn list_end(text: &str, several: bool) -> Option<usize> {
    let bytes = text.as_bytes();
    let (mut at, mut depth) = (0, 0usize);
    loop {
        if let Some(end) = skipped(text, at.min(bytes.len() - 1)) {
            at = end;
        } else {
            match bytes[at] {
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' if depth == 0 => return Some(at),
                b')' | b']' | b'}' => depth -= 1,
                b',' if depth == 0 && !several => return None,
                b';' if depth == 0 => return None,
                _ => {}
            }
            at += 1;
        }
        if at >= bytes.len() {
            return None;
        }
    }
}

/// `source` with a value only made to be stored written where it is stored: `a.set_qty(b.qty());`
/// for `{ let value = b.qty(); a.set_qty(value); }`. The method takes its lock when it has the
/// value.
fn without_steps(source: &str, used: &mut Used) -> String {
    let bytes = source.as_bytes();
    let mut result = String::with_capacity(source.len());
    // What the last text that is not blank ends with.
    let (mut at, mut copied, mut last) = (0, 0, b';');
    while at < bytes.len() {
        if let Some(end) = skipped(source, at) {
            if !source[at..].starts_with('/') {
                last = b'"';
            }
            at = end;
            continue;
        }
        if source[at..].starts_with("{ let __tsr_index = ")
            && let Some((call, end)) = indexed(&source[at..], used)
            && !waits(source, at + end)
        {
            result.push_str(&source[copied..at]);
            result.push_str(&call);
            at += end;
            copied = at;
            last = b')';
            continue;
        }
        if bytes[at] == b'{'
            && matches!(last, b'{' | b'}' | b';')
            && let Some((call, end)) = step(&source[at..])
        {
            result.push_str(&source[copied..at]);
            result.push_str(&call);
            at += end;
            copied = at;
            last = b';';
            continue;
        }
        if !bytes[at].is_ascii_whitespace() {
            last = bytes[at];
        }
        at += 1;
    }
    result.push_str(&source[copied..]);
    result
}

/// Whether `value` does no more with the collection `receiver` than read it, which a call that
/// changes the collection allows its arguments.
fn only_reads(value: &str, receiver: &str) -> bool {
    let receiver = receiver.split('.').next().unwrap_or(receiver);
    value.match_indices(receiver).all(|(at, _)| {
        let rest = &value[at + receiver.len()..];
        value[..at].bytes().last().is_some_and(part_of_name)
            || rest.bytes().next().is_some_and(part_of_name)
            || ["get", "has", "size", "at", "item", "len", "is_empty"]
                .iter()
                .any(|method| {
                    rest.strip_prefix('.')
                        .and_then(|rest| rest.strip_prefix(method))
                        .is_some_and(|rest| rest.starts_with('('))
                })
    })
}

/// The statement for the block `text` starts with, and where that ends.
fn step(text: &str) -> Option<(String, usize)> {
    let word = |text: &str| text.bytes().position(|byte| !part_of_name(byte));
    let mut rest = text[1..].trim_start();
    let mut values: Vec<(&str, &str)> = Vec::new();
    let mut object = None;
    if let Some(value) = rest.strip_prefix("let __tsr_object = ") {
        let at = statement_end(value)?;
        object = Some(&value[..at]).filter(|value| super::classes::is_chain(value));
        object?;
        rest = value.get(at + 1..)?.trim_start();
    }
    while let Some(body) = rest.strip_prefix("let ") {
        let end = word(body)?;
        let name = &body[..end];
        if !(name == "__tsr_value" && values.is_empty()
            || name == format!("__tsr_arg{}", values.len()))
        {
            return None;
        }
        let value = body[end..].strip_prefix(" = ")?;
        let at = statement_end(value)?;
        values.push((name, &value[..at]));
        rest = value.get(at + 1..)?.trim_start();
    }
    let mut receiver = word(rest)?;
    // (`o.mut_entries()`, of an object whose lock the code holds.)
    if let Some(field) = rest[receiver..].strip_prefix(".mut_") {
        let end = word(field)?;
        field[end..].strip_prefix("().")?;
        receiver += ".mut_".len() + end + "()".len();
    }
    let method = rest[receiver..].strip_prefix('.')?;
    let end = word(method)?;
    let name = &method[..end];
    if values.is_empty()
        || receiver == 0
        // (What one value makes would be held while another waits.)
        || values.iter().any(|(_, value)| value.contains(".await"))
        || name != "push"
            && !name.starts_with("set_")
            && !KEYED
                .iter()
                .any(|(known, changes)| *changes && *known == name)
    {
        return None;
    }
    let receiver = match (&rest[..receiver], object) {
        ("__tsr_object", Some(object)) => object,
        (_, Some(_)) => return None,
        (receiver, None) => receiver,
    };
    // (A `Vec` or a `Map` is borrowed before the values for it are made.)
    let held =
        object.is_none() && (name == "push" || name == "set_ref" || !name.starts_with("set_"));
    if held && values.iter().any(|(_, value)| !only_reads(value, receiver)) {
        return None;
    }
    let rest = method[end..].strip_prefix('(')?;
    // (A key that is only borrowed may come before them.)
    let (key, rest) = if name == "set_ref" && !rest.starts_with(values[0].0) {
        let at = rest.find(", ")?;
        let key = &rest[..at];
        let variable = key.strip_suffix(".as_slice()").unwrap_or(key);
        let fixed = variable
            .strip_prefix("js!(\"")
            .and_then(|text| text.strip_suffix("\")"))
            .is_some_and(|text| !text.contains('"'));
        if !fixed && !variable.trim_start_matches('&').bytes().all(part_of_name) {
            return None;
        }
        (&rest[..at + 2], &rest[at + 2..])
    } else {
        ("", rest)
    };
    let given: Vec<&str> = values.iter().map(|(name, _)| *name).collect();
    let rest = rest.strip_prefix(&given.join(", "))?.strip_prefix(')')?;
    let rest = rest.strip_prefix(';').unwrap_or(rest).trim_start();
    let rest = rest.strip_prefix('}')?;
    let rest = rest.strip_prefix(';').unwrap_or(rest);
    let given: Vec<&str> = values.iter().map(|(_, value)| *value).collect();
    Some((
        format!("{receiver}.{name}({key}{});", given.join(", ")),
        text.len() - rest.len(),
    ))
}

/// `items.at(index + 1.0)` for the block at the start of `text` that names the index first, and
/// where that ends.
fn indexed(text: &str, used: &mut Used) -> Option<(String, usize)> {
    let value = text.strip_prefix("{ let __tsr_index = ")?;
    let at = statement_end(value)?;
    let read = value[at + 1..].strip_prefix(' ')?;
    let receiver = read.bytes().position(|byte| !part_of_name(byte))?;
    let rest = read[receiver..].strip_prefix(".at(__tsr_index) }")?;
    if receiver == 0 {
        return None;
    }
    let (method, rest) = match rest.strip_prefix(DEFINED) {
        Some(rest) => ("item", rest),
        None => ("at", rest),
    };
    used.array.insert(method);
    Some((
        format!("{}.{method}({})", &read[..receiver], &value[..at]),
        text.len() - rest.len(),
    ))
}

/// Where the statement at the start of `text` ends: at its `;`.
pub(super) fn statement_end(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let (mut at, mut depth) = (0, 0usize);
    while at < bytes.len() && (depth > 0 || bytes[at] != b';') {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match bytes[at] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth = depth.checked_sub(1)?,
            _ => {}
        }
        at += 1;
    }
    (at < bytes.len()).then_some(at)
}

#[cfg(test)]
mod tests {
    use super::{Used, without_steps};

    fn becomes(source: &str, expected: &str) {
        assert_eq!(without_steps(source, &mut Used::default()), expected);
    }

    #[test]
    fn writes_values_where_they_are_stored() {
        becomes(
            "f();\n    { let __tsr_arg0 = P { x: a, y: b }; list.push(__tsr_arg0) };\n",
            "f();\n    list.push(P { x: a, y: b });\n",
        );
        becomes(
            "if a {\n { let __tsr_arg0 = k.id(); let __tsr_arg1 = 2_f64; m.set(__tsr_arg0, __tsr_arg1) };\n}",
            "if a {\n m.set(k.id(), 2_f64);\n}",
        );
        becomes(
            "a(); { let __tsr_object = g.get(k).expect(\"is\"); let __tsr_arg0 = b.clone(); __tsr_object.push(__tsr_arg0) };",
            "a(); g.get(k).expect(\"is\").push(b.clone());",
        );
        becomes(
            "a(); { let __tsr_arg0 = f(b); m.set_ref(k.as_slice(), __tsr_arg0) };",
            "a(); m.set_ref(k.as_slice(), f(b));",
        );
        becomes(
            "a(); /* 1 */ { let __tsr_arg0 = m.get(k) + 1.0; m.set_ref(k, __tsr_arg0) };",
            "a(); /* 1 */ m.set_ref(k, m.get(k) + 1.0);",
        );
        becomes(
            "a(); { let __tsr_arg0 = k.id(); let __tsr_arg1 = w / 2.0; o.mut_entries().set(__tsr_arg0, __tsr_arg1) };",
            "a(); o.mut_entries().set(k.id(), w / 2.0);",
        );
        for same in [
            "a(); { let __tsr_arg0 = list.pop(); list.push(__tsr_arg0) };",
            "a(); { let __tsr_arg0 = f(b); m.set_ref(g(c), __tsr_arg0) };",
            "let a = { let __tsr_arg0 = b; list.push(__tsr_arg0) };",
        ] {
            becomes(same, same);
        }
    }
}
