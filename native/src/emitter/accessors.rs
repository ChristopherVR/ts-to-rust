//! Reading and writing one field of an object, as a method of its handle: `item.qty()` for
//! `item.with(|o| *o.ref_qty())`, and `item.set_qty(2.0)` for `item.with_mut(|o| *o.mut_qty() = 2.0)`.
//! The array a handle shares has `points.at(0.0)`, `points.len()` and `points.push(point)` too.
//! This is done to the finished text: what is written before it tells by `with` which code takes a
//! lock.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt::Write as _;

use super::paths::{part_of_name, skipped};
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
    // (Of a module's constant that is set while the program loads, which holds the handle.)
    "set",
    "shown",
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
}

/// What the program's own code calls.
#[derive(Default)]
struct Used {
    read: BTreeSet<String>,
    written: BTreeSet<String>,
    /// `at`, `item`, `len`, `is_empty` and `push`.
    array: BTreeSet<&'static str>,
}

struct Names<'a> {
    fields: HashSet<&'a str>,
    /// The fields that hold nothing (`()`), which no method gives.
    empty: HashSet<&'a str>,
    /// The field that only shared arrays have.
    items: Option<&'a str>,
}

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
    let items: BTreeSet<&str> = classes
        .values()
        .filter(|class| class.array)
        .flat_map(|class| class.fields.iter().map(|(name, _)| name.as_str()))
        .collect();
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
        items: items.first().copied().filter(|name| {
            items.len() == 1
                && !classes.values().any(|class| {
                    !class.array && class.fields.iter().any(|(field, _)| field == name)
                })
        }),
    };
    let mut used = Used::default();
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
    let bytes = text.as_bytes();
    let (mut at, mut depth) = (0, 0usize);
    loop {
        if let Some(end) = skipped(text, at.min(bytes.len() - 1)) {
            at = end;
        } else {
            match bytes[at] {
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' if depth == 0 => break,
                b')' | b']' | b'}' => depth -= 1,
                b',' | b';' if depth == 0 => return None,
                _ => {}
            }
            at += 1;
        }
        if at >= bytes.len() {
            return None;
        }
    }
    let argument = calls(&text[..at], names, used);
    (!super::classes::names(&argument, "o")).then_some((argument, at))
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
            if !source[at..].starts_with("//") {
                last = b'"';
            }
            at = end;
            continue;
        }
        if source[at..].starts_with("{ let __tsr_index = ")
            && let Some((call, end)) = indexed(&source[at..], used)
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

/// The statement for the block `text` starts with, and where that ends.
fn step(text: &str) -> Option<(String, usize)> {
    let word = |text: &str| text.bytes().position(|byte| !part_of_name(byte));
    let body = text[1..].trim_start().strip_prefix("let ")?;
    let end = word(body)?;
    let name = &body[..end];
    if name != "__tsr_value" && name != "arg0" {
        return None;
    }
    let value = body[end..].strip_prefix(" = ")?;
    let at = statement_end(value)?;
    let store = value.get(at + 1..)?.trim_start();
    let receiver = word(store)?;
    let method = store[receiver..].strip_prefix('.')?;
    let end = word(method)?;
    if receiver == 0 || method[..end] != *"push" && !method.starts_with("set_") {
        return None;
    }
    // (A `Vec` is borrowed before the value to push is made.)
    if method.starts_with("push") && super::classes::names(&value[..at], &store[..receiver]) {
        return None;
    }
    let rest = method[end..].strip_prefix('(')?.strip_prefix(name)?;
    let rest = rest.strip_prefix(')')?;
    let rest = rest.strip_prefix(';').unwrap_or(rest).trim_start();
    let rest = rest.strip_prefix('}')?;
    let rest = rest.strip_prefix(';').unwrap_or(rest);
    Some((
        format!(
            "{}.{}({});",
            &store[..receiver],
            &method[..end],
            &value[..at]
        ),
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
fn statement_end(text: &str) -> Option<usize> {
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
