//! Synchronous exports that start asynchronous work (`export function main() { void work(); }`)
//! run the event loop, as an exported async function does: the public name calls the function
//! and then runs every job and timer it left, as Node.js does before it exits.
//!
//! Which exports need that is read off the generated program: its functions, the runtime
//! functions they name and the function values they may call. The program is then emitted
//! again with those exports behind a wrapper (see `promises::exported_promises`). Function
//! values and generators the host can hold run the loop too when the host calls them.

use std::collections::{HashMap, HashSet};

/// What an emitted program tells about its asynchronous work.
#[derive(Default)]
pub(super) struct LoopUse {
    /// Module bindings (names in the IR) whose code may leave work for the event loop.
    pub functions: HashSet<String>,
    /// The Rust names of those bindings and of all others, in the program being emitted.
    reaching: HashSet<String>,
    names: HashSet<String>,
    runtime: Runtime,
    /// The host can hold a function value the program made.
    pub lends_functions: bool,
    /// The host can hold a generator of the program.
    pub lends_generators: bool,
}

/// What the runtime modules of a program offer that leaves work for the event loop.
#[derive(Default)]
struct Runtime {
    /// Host functions, by module.
    functions: HashMap<String, HashSet<String>>,
    /// Methods of runtime types (`promise.then`, `controller.abort`).
    methods: HashSet<String>,
    /// Methods that run a generator's body.
    generators: HashSet<String>,
    /// No function value the program can call leaves work for the event loop.
    quiet_values: bool,
}

/// The name of the closure a function value the host calls runs in the event loop.
pub(super) const BODY: &str = "__tsr_body";

/// Functions of the event loop's module that leave it no work.
const IDLE: &[&str] = &[
    "Entry",
    "deep_cycles",
    "loading",
    "running",
    "skipped_time",
    "unsupported",
    "use_virtual_clock",
];

/// A top-level item, or a function of a runtime module.
struct Part<'a> {
    name: &'a str,
    text: &'a str,
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// The identifiers of `text`, each with what stands right before and after it.
fn words(text: &str) -> impl Iterator<Item = (&str, &str, &str)> {
    let bytes = text.as_bytes();
    let mut at = 0;
    std::iter::from_fn(move || {
        while at < bytes.len() && !is_word(bytes[at]) {
            at += 1;
        }
        if at == bytes.len() {
            return None;
        }
        let start = at;
        while at < bytes.len() && is_word(bytes[at]) {
            at += 1;
        }
        Some((&text[..start], &text[start..at], &text[at..]))
    })
}

/// The name a line declares after `keyword` (`pub fn name(`, `static NAME: ..`).
fn declared<'a>(line: &'a str, keywords: &[&str]) -> Option<&'a str> {
    let mut rest = line.trim_start();
    if let Some(after) = rest.strip_prefix("pub") {
        rest = after.trim_start();
        if rest.starts_with('(') {
            rest = rest.split_once(')')?.1.trim_start();
        }
    }
    for modifier in ["const fn ", "async fn ", "unsafe fn "] {
        if rest.starts_with(modifier) {
            rest = rest.split_once(' ')?.1;
        }
    }
    let rest = keywords
        .iter()
        .find_map(|keyword| rest.strip_prefix(keyword)?.strip_prefix(' '))?;
    let end = rest
        .bytes()
        .position(|byte| !is_word(byte))
        .unwrap_or(rest.len());
    (end > 0).then_some(&rest[..end])
}

const ITEMS: &[&str] = &[
    "fn",
    "static",
    "const",
    "enum",
    "struct",
    "type",
    "mod",
    "trait",
    "macro_rules!",
];

/// The top-level items of a module (`impl` blocks have an empty name).
fn items(output: &str) -> Vec<Part<'_>> {
    let mut parts: Vec<(&str, usize)> = Vec::new();
    let mut at = 0;
    let mut runtime = false;
    for line in output.split_inclusive('\n') {
        let start = at;
        at += line.len();
        if line.starts_with([' ', '\t', '/', '\n', '}', '#']) {
            // (A runtime module's text is indented, and ends with this brace.)
            runtime &= line.trim_end() != "}";
            continue;
        }
        if runtime {
            continue;
        }
        if let Some(name) = declared(line, ITEMS) {
            runtime = declared(line, &["mod"]).is_some() && line.trim_end().ends_with('{');
            parts.push((name, start));
        } else if line.starts_with("impl") || line.starts_with("pub use ") {
            parts.push(("", start));
        }
    }
    parts
        .iter()
        .enumerate()
        .map(|(index, &(name, start))| Part {
            name,
            text: without_next(
                &output[start..parts.get(index + 1).map_or(output.len(), |next| next.1)],
            ),
        })
        .collect()
}

/// `text` without the comments and attributes at its end, which are the next item's.
fn without_next(mut text: &str) -> &str {
    loop {
        text = text.trim_end();
        let last = text.rfind('\n').map_or(0, |at| at + 1);
        if last == 0 || !text[last..].starts_with(['/', '#']) {
            return text;
        }
        text = &text[..last];
    }
}

/// The functions of a runtime module, at any depth. (The runtimes are formatted by rustfmt.)
fn functions(module: &str) -> Vec<Part<'_>> {
    let mut parts = Vec::new();
    let mut open: Option<(&str, usize, usize)> = None;
    let mut at = 0;
    for line in module.split_inclusive('\n') {
        let start = at;
        at += line.len();
        let indent = line.len() - line.trim_start().len();
        let text = line.trim();
        match open {
            None => {
                if let Some(name) = declared(line, &["fn"]) {
                    if text.ends_with('}') || text.ends_with(';') {
                        parts.push(Part {
                            name,
                            text: &module[start..at],
                        });
                    } else {
                        open = Some((name, start, indent));
                    }
                }
            }
            Some((name, from, depth)) => {
                if indent == depth && (text == "}" || text.ends_with(';')) {
                    parts.push(Part {
                        name,
                        text: &module[from..at],
                    });
                    open = None;
                }
            }
        }
    }
    parts
}

fn takes_self(function: &str) -> bool {
    let head = function.split(" {\n").next().unwrap_or(function);
    words(head).any(|(_, word, _)| word == "self")
}

/// The last name of the path that starts with `after` (`::fs::read(` gives `read`), without
/// type arguments.
fn path_end(after: &str) -> Option<&str> {
    let mut rest = after;
    let mut last = None;
    while let Some(next) = rest.strip_prefix("::") {
        if next.starts_with('<') {
            let mut depth = 0_usize;
            let end = next.bytes().enumerate().find_map(|(index, byte)| {
                match byte {
                    b'<' => depth += 1,
                    // (Not the arrow of a function type.)
                    b'>' if index == 0 || next.as_bytes()[index - 1] != b'-' => depth -= 1,
                    _ => {}
                }
                (depth == 0).then_some(index + 1)
            })?;
            rest = &next[end..];
            continue;
        }
        let end = next
            .bytes()
            .position(|byte| !is_word(byte))
            .unwrap_or(next.len());
        last = Some(&next[..end]);
        rest = &next[end..];
    }
    last
}

/// Whether `word`, a runtime module's name, starts a path to something that leaves work for
/// the event loop, rather than the type of a promise.
fn names_loop(word: &str, after: &str) -> bool {
    match word {
        "__tsr_async" => {
            let Some(name) = after.strip_prefix("::") else {
                return false;
            };
            let end = name
                .bytes()
                .position(|byte| !is_word(byte))
                .unwrap_or(name.len());
            let (name, rest) = name.split_at(end);
            !IDLE.contains(&name)
                && (name.starts_with(|first: char| first.is_ascii_lowercase())
                    || rest.starts_with("::"))
        }
        "__tsr_agen" => {
            path_end(after).is_some_and(|name| name.starts_with(|c: char| c.is_ascii_lowercase()))
        }
        _ => false,
    }
}

impl Runtime {
    fn new(items: &[Part<'_>]) -> Self {
        let mut runtime = Self::default();
        let mut hosts = Vec::new();
        for item in items {
            match item.name {
                "__tsr_async" | "__tsr_agen" => runtime.methods.extend(
                    functions(item.text)
                        .iter()
                        // (The module's own methods are not the program's to call: a
                        // `take()` there is an `Option`'s.)
                        .filter(|function| {
                            function.text.trim_start().starts_with("pub")
                                && takes_self(function.text)
                        })
                        .map(|function| function.name.to_owned()),
                ),
                "__tsr_gen" => {
                    runtime.generators.extend(
                        functions(item.text)
                            .iter()
                            .filter(|function| takes_self(function.text))
                            .map(|function| function.name.to_owned()),
                    );
                }
                name if name.starts_with("__tsr_host_") => {
                    hosts.push((name, functions(item.text)));
                }
                _ => {}
            }
        }
        for methods in [&mut runtime.methods, &mut runtime.generators] {
            for common in ["clone", "eq", "fmt", "drop", "deref", "trace"] {
                methods.remove(common);
            }
        }
        // Host functions that name the event loop, or call one that does.
        loop {
            let mut found = Vec::new();
            for (module, functions) in &hosts {
                let known = runtime.functions.get(*module);
                for function in functions {
                    if known.is_some_and(|known| known.contains(function.name)) {
                        continue;
                    }
                    let body = function
                        .text
                        .split_once(" {\n")
                        .map_or(function.text, |(_, body)| body);
                    let reaches = words(body).any(|(before, word, after)| {
                        names_loop(word, after)
                            || runtime.names_host(word, after)
                            || known.is_some_and(|known| known.contains(word))
                                && (after.starts_with(['(', ')', ',']) || after.starts_with("::<"))
                                && !before.ends_with("let ")
                    });
                    if reaches {
                        found.push(((*module).to_owned(), function));
                    }
                }
            }
            if found.is_empty() {
                break;
            }
            for (module, function) in found {
                if takes_self(function.text) {
                    runtime.methods.insert(function.name.to_owned());
                }
                runtime
                    .functions
                    .entry(module)
                    .or_default()
                    .insert(function.name.to_owned());
            }
        }
        runtime
    }

    fn names_host(&self, word: &str, after: &str) -> bool {
        self.functions.get(word).is_some_and(|functions| {
            path_end(after).is_some_and(|function| functions.contains(function))
        })
    }

    /// Whether program code leaves work for the event loop itself.
    fn queues(&self, text: &str) -> bool {
        words(text).any(|(before, word, after)| {
            names_loop(word, after)
                || self.names_host(word, after)
                || before.ends_with('.')
                    && (after.starts_with('(') || after.starts_with("::<"))
                    && self.methods.contains(word)
        })
    }

    /// Whether program code may run code its text does not name: a function value's, a
    /// generator's, or a member's of an object behind a dynamic value.
    fn calls_unknown(&self, text: &str, names: &HashSet<String>) -> bool {
        if self.quiet_values {
            return false;
        }
        if text.contains(".0)(") {
            return true;
        }
        words(text).any(|(before, word, after)| {
            word.starts_with("__TsrFn")
                || matches!(
                    word,
                    "dyn" | "__tsr_func" | "__tsr_dyn" | "__tsr_gen" | "__tsr_agen" | "__tsr_weak"
                )
                || after.starts_with('(')
                    && (word == "fn"
                        || before.ends_with('.') && self.generators.contains(word)
                        || !before.ends_with(['.', ':', '\''])
                            && !before.ends_with("fn ")
                            && word.starts_with(|first: char| {
                                first.is_ascii_lowercase() || first == '_'
                            })
                            && !names.contains(word))
        })
    }

    /// Whether some function value of the program may leave work for the event loop: one made
    /// by code that does so itself, or one of the host's that deals in promises or can call a
    /// synchronous export back that does (its work then waits for the call in progress to end).
    /// An export returning a promise runs the loop until the promise settles, wherever the host
    /// calls it.
    fn values_start_work(&self, items: &[Part<'_>]) -> bool {
        let code: Vec<&Part<'_>> = items
            .iter()
            .filter(|item| {
                declared(item.text, &["mod"]).is_none() && !item.text.starts_with("pub use ")
            })
            .collect();
        let mut named: Vec<bool> = code.iter().map(|item| self.queues(item.text)).collect();
        let mut names: HashSet<&str> = HashSet::new();
        loop {
            let before = names.len();
            names.extend(
                code.iter()
                    .zip(&named)
                    .filter(|(item, named)| **named && !item.name.is_empty())
                    .map(|(item, _)| item.name),
            );
            if names.len() == before {
                break;
            }
            for (item, named) in code.iter().zip(&mut named) {
                *named = *named || words(item.text).any(|(_, word, _)| names.contains(word));
            }
        }
        code.iter().zip(&named).any(|(item, named)| {
            *named
                && (item.text.starts_with("impl")
                    || synchronous_export(item.text)
                    || self.makes_values(item.text, &names))
                || item.text.contains("dyn Fn")
                    && words(item.text)
                        .any(|(_, word, _)| matches!(word, "__tsr_async" | "__tsr_agen"))
        })
    }

    /// Whether code that leaves work for the event loop may make a function value (or an object
    /// or a generator) that does: it writes a closure, names such a type, or names a function
    /// without calling it.
    fn makes_values(&self, text: &str, names: &HashSet<&str>) -> bool {
        text.lines()
            // (The closure an export's wrapper runs at once.)
            .filter(|line| !line.trim_start().starts_with("self::__tsr_async::run_"))
            .any(|line| {
                line.contains('|')
                    || words(line).any(|(_, word, after)| {
                        word.starts_with("__TsrFn")
                            || matches!(
                                word,
                                "dyn"
                                    | "__tsr_func"
                                    | "__tsr_dyn"
                                    | "__tsr_gen"
                                    | "__tsr_agen"
                                    | "__tsr_weak"
                            )
                            || (names.contains(word)
                                || names_loop(word, after)
                                || self.names_host(word, after))
                                && !calls(after)
                    })
            })
    }
}

/// Whether an item is a function the host can call that is not the wrapper of one returning a
/// promise.
fn synchronous_export(text: &str) -> bool {
    text.starts_with("pub ")
        && declared(text, &["fn"]).is_some()
        && !text.lines().any(|line| {
            line.trim_start()
                .strip_prefix("self::__tsr_async::run_")
                .is_some_and(|rest| !rest.starts_with("sync"))
        })
}

/// Whether the path that goes on with `after` is called.
fn calls(after: &str) -> bool {
    let mut rest = after;
    while let Some(next) = rest.strip_prefix("::") {
        if next.starts_with('<') {
            // The type arguments of a call: `(` follows the bracket that closes them.
            return next.contains(">(");
        }
        rest = next.trim_start_matches(|c: char| c.is_ascii_alphanumeric() || c == '_');
    }
    rest.starts_with('(')
}

/// Which runtime value a type the host sees is looked through for.
#[derive(Clone, Copy)]
enum Held {
    Function,
    Generator,
}

/// Whether a value of the type `text` can hold a function value (or a generator).
fn holds<'a>(
    text: &'a str,
    held: Held,
    types: &HashMap<&'a str, &'a str>,
    seen: &mut HashSet<&'a str>,
) -> bool {
    let named = match held {
        Held::Function => {
            text.contains("dyn Fn")
                || words(text).any(|(_, word, after)| {
                    word == "fn" && after.starts_with('(')
                        || word.starts_with("__TsrFn")
                        || matches!(word, "__tsr_func" | "__tsr_dyn")
                })
        }
        Held::Generator => words(text).any(|(_, word, _)| word == "__tsr_gen"),
    };
    named
        || words(text).any(|(_, word, _)| {
            types.get(word).is_some_and(|&definition| {
                seen.insert(word) && holds(definition, held, types, seen)
            })
        })
}

/// The top-level pieces of a parameter list or of type arguments.
fn split_list(text: &str) -> Vec<&str> {
    let (mut depth, mut start, mut parts) = (0_i32, 0, Vec::new());
    let bytes = text.as_bytes();
    for (index, byte) in bytes.iter().enumerate() {
        match byte {
            b'(' | b'<' | b'[' => depth += 1,
            b'>' if index > 0 && bytes[index - 1] == b'-' => {}
            b')' | b'>' | b']' => depth -= 1,
            b',' if depth == 0 => {
                parts.push(&text[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}

/// The types of an exported function through which the host can receive what `held` names: its
/// result, its parameters (an object the program can put a function in), and what a function
/// the host passes is called with, but not that function itself.
fn received<'a>(header: &'a str, types: &HashMap<&'a str, &'a str>) -> Vec<&'a str> {
    let Some(open) = header.find('(') else {
        return Vec::new();
    };
    let list = &header[open + 1..];
    let mut depth = 1_i32;
    let end = list
        .bytes()
        .position(|byte| {
            match byte {
                b'(' => depth += 1,
                b')' => depth -= 1,
                _ => {}
            }
            depth == 0
        })
        .unwrap_or(list.len());
    let mut found = vec![&list[end..]];
    for param in split_list(&list[..end]) {
        let ty = param.split_once(": ").map_or(param, |(_, ty)| ty).trim();
        let bare = ty
            .strip_prefix("::core::option::Option<")
            .unwrap_or(ty)
            .trim_start_matches('&')
            .trim_start_matches("self::");
        let word = bare
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .next();
        let function = if bare.starts_with("mut dyn FnMut(") {
            Some(bare)
        } else {
            word.filter(|word| word.starts_with("__TsrFn"))
                .and_then(|word| types.get(word).copied())
        };
        match function.and_then(|function| {
            let start = function.find("dyn Fn")?;
            Some(&function[start + "dyn Fn".len()..])
        }) {
            Some(arguments) => found.push(arguments),
            None => found.push(ty),
        }
    }
    found
}

impl LoopUse {
    /// What the program `output` leaves for the event loop, or nothing for a program that has
    /// no asynchronous work. `emitted` gives the Rust name of each module binding, `load` the
    /// name of the function that runs the modules' code (in a run of its own).
    pub(super) fn new(
        output: &str,
        emitted: &HashMap<&str, String>,
        load: Option<&str>,
    ) -> Option<Self> {
        if !output.contains("pub mod __tsr_async {") {
            return None;
        }
        let items = items(output);
        let mut runtime = Runtime::new(&items);
        runtime.quiet_values = !runtime.values_start_work(&items);
        let program: Vec<&Part<'_>> = items
            .iter()
            .filter(|item| {
                !item.text.starts_with("pub mod ")
                    && !item.text.starts_with("mod ")
                    && item.name != "__TsrLoaded"
                    && load != Some(item.name)
                    && !item.text.starts_with("impl<T> __TsrLoaded")
                    && !item
                        .text
                        .starts_with("impl<T> ::core::ops::Deref for __TsrLoaded")
            })
            .collect();
        if !program.iter().any(|item| runtime.queues(item.text)) {
            return None;
        }
        let names: HashSet<String> = items.iter().map(|item| item.name.to_owned()).collect();
        let code: Vec<&&Part<'_>> = program
            .iter()
            .filter(|item| {
                declared(item.text, &["fn", "static", "const"]).is_some() && !item.name.is_empty()
            })
            .collect();
        let mut reaching: HashSet<&str> = code
            .iter()
            .filter(|item| runtime.queues(item.text) || runtime.calls_unknown(item.text, &names))
            .map(|item| item.name)
            .collect();
        loop {
            let found: Vec<&str> = code
                .iter()
                .filter(|item| {
                    !reaching.contains(item.name)
                        && words(item.text).any(|(_, word, _)| reaching.contains(word))
                })
                .map(|item| item.name)
                .collect();
            if found.is_empty() {
                break;
            }
            reaching.extend(found);
        }
        let types: HashMap<&str, &str> = program
            .iter()
            .filter(|item| declared(item.text, &["enum", "struct", "type"]).is_some())
            .map(|item| (item.name, item.text))
            .collect();
        let lends = |held| {
            code.iter()
                .filter(|item| item.text.starts_with("pub "))
                .any(|item| {
                    let line = item.text.split('\n').next().unwrap_or_default();
                    let header = if declared(item.text, &["fn"]).is_some() {
                        line
                    } else {
                        line.split(" = ").next().unwrap_or(line)
                    };
                    let seen_types = if declared(item.text, &["fn"]).is_some() {
                        received(header, &types)
                    } else {
                        vec![header]
                    };
                    seen_types
                        .into_iter()
                        .any(|ty| holds(ty, held, &types, &mut HashSet::new()))
                })
        };
        Some(Self {
            functions: emitted
                .iter()
                .filter(|(_, name)| reaching.contains(name.as_str()))
                .map(|(name, _)| (*name).to_owned())
                .collect(),
            lends_functions: lends(Held::Function),
            lends_generators: lends(Held::Generator),
            reaching: HashSet::new(),
            names: HashSet::new(),
            runtime,
        })
    }

    /// The names the program's bindings have when it is emitted with these wrappers.
    pub(super) fn rename(&mut self, emitted: &HashMap<&str, String>) {
        self.names = emitted.values().cloned().collect();
        self.reaching = emitted
            .iter()
            .filter(|(name, _)| self.functions.contains(**name))
            .map(|(_, name)| name.clone())
            .collect();
    }

    /// Whether a function value's code may leave work for the event loop.
    pub(super) fn starts_work(&self, code: &str) -> bool {
        self.runtime.queues(code)
            || self.runtime.calls_unknown(code, &self.names)
            || words(code).any(|(_, word, _)| self.reaching.contains(word))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUNTIME: &str = "pub mod __tsr_host_time {
    pub fn now() -> f64 {
        0.0
    }
    pub fn later(ms: f64) {
        arm(ms);
    }
    fn arm(ms: f64) {
        super::__tsr_async::set_timeout(ms, || Ok(()));
    }
}

pub mod __tsr_async {
    pub fn set_timeout(delay: f64) {
        LOOP.with(|_| ());
    }
    impl<T> Resolver<T> {
        pub fn resolve(&self, value: T) {
            enqueue(value);
        }
        fn take(&self) -> T {
            self.0.take()
        }
    }
}
";

    fn uses(program: &str, names: &[&str]) -> Option<LoopUse> {
        let output = format!("{program}\n{RUNTIME}");
        let emitted = names
            .iter()
            .map(|name| (*name, (*name).to_owned()))
            .collect();
        LoopUse::new(&output, &emitted, Some("init"))
    }

    fn reaching(program: &str, names: &[&str]) -> Vec<String> {
        let mut found: Vec<String> = uses(program, names)
            .map(|found| found.functions.into_iter().collect())
            .unwrap_or_default();
        found.sort();
        found
    }

    #[test]
    fn follows_calls_and_host_functions() {
        let program = "pub fn main() {
    helper();
}

fn helper() {
    self::__tsr_host_time::later(1_f64);
}

pub fn pure() -> f64 {
    self::__tsr_host_time::now()
}

pub fn next(items: &mut [Option<f64>]) -> Option<f64> {
    items[0].take()
}
";
        assert_eq!(
            reaching(program, &["main", "helper", "pure", "next"]),
            ["helper", "main"]
        );
    }

    #[test]
    fn a_program_without_work_is_left_alone() {
        assert!(
            uses(
                "pub fn now() -> f64 {\n    self::__tsr_host_time::now()\n}\n",
                &["now"]
            )
            .is_none()
        );
        // The type of a promise is no work.
        assert!(
            uses(
                "pub fn keep(p: &self::__tsr_async::Promise<f64>) {\n}\n",
                &["keep"]
            )
            .is_none()
        );
        // The modules' code runs in a run of its own.
        assert!(
            uses(
                "pub fn init() {\n    self::__tsr_async::run_sync_in(self::load)\n}\n",
                &["init"]
            )
            .is_none()
        );
    }

    #[test]
    fn a_function_value_may_do_anything() {
        let program = "fn install(f: self::__TsrFn1) {
    self::__tsr_async::set_timeout(1_f64);
}

pub fn fire(this: &Bus) {
    { let __tsr_callee = this.with(|o| o.ref_f().clone()); (__tsr_callee.0)() };
}

pub fn each(items: &[f64], visit: &mut dyn FnMut(f64)) {
    visit(items[0]);
}

pub fn settle(this: &Bus) {
    this.with(|o| o.ref_done().clone()).resolve(());
}

pub fn size(this: &Bus) -> f64 {
    this.with(|o| *o.ref_size())
}
";
        assert_eq!(
            reaching(program, &["install", "fire", "each", "settle", "size"]),
            ["each", "fire", "install", "settle"]
        );
    }

    #[test]
    fn callbacks_of_a_program_whose_function_values_start_no_work() {
        let program = |work: &str| {
            format!(
                "fn work() {{
    {work}
}}
pub use self::work as doWork;

/// What `work` does, for every item.
#[allow(dead_code)]
pub fn each(items: &[f64], visit: &mut dyn FnMut(f64)) {{
    visit(items[0]);
}}
"
            )
        };
        let call = "self::__tsr_async::set_timeout(1_f64);";
        assert_eq!(reaching(&program(call), &["work", "each"]), ["work"]);
        // One that may be handed on, as a closure or by name, may be the one called.
        let closure = "keep(&mut |n| self::__tsr_async::set_timeout(n));";
        assert_eq!(
            reaching(&program(closure), &["work", "each", "keep"]),
            ["each", "work"]
        );
        let named = format!("{call}\n    keep(work);");
        assert_eq!(
            reaching(&program(&named), &["work", "each", "keep"]),
            ["each", "work"]
        );
        // A callback of the host's may call an export back: one that starts work leaves it to
        // the call in progress, one returning a promise runs it itself.
        let exported =
            |body: &str| format!("{}\npub fn start() {{\n    {body}\n}}\n", program(call));
        assert_eq!(
            reaching(&exported("work();"), &["work", "each", "start"]),
            ["each", "start", "work"]
        );
        let run = "self::__tsr_async::run_in(self::__tsr_async::Entry::PromiseJob, || work())";
        assert_eq!(
            reaching(&exported(run), &["work", "each", "start"]),
            ["start", "work"]
        );
        // The host's own functions may hand the program promises.
        let promised = format!(
            "{}\npub fn wait(f: &mut dyn FnMut() -> self::__tsr_async::Promise<f64>) {{\n    f();\n}}\n",
            program(call)
        );
        assert_eq!(
            reaching(&promised, &["work", "each", "wait"]),
            ["each", "wait", "work"]
        );
    }

    #[test]
    fn knows_what_the_host_can_hold() {
        let work = "fn work() {\n    self::__tsr_async::set_timeout(1_f64);\n}\n";
        let lends = |export: &str| uses(&format!("{work}{export}"), &["work"]).expect("work");
        assert!(!lends("pub fn main() {\n}\n").lends_functions);
        assert!(!lends("pub fn on(f: self::__TsrFn1) {\n}\npub type __TsrFn1 = self::__tsr_func::Func<dyn Fn(f64) -> f64>;\n").lends_functions);
        assert!(lends("pub fn on(f: self::__TsrFn1) {\n}\npub type __TsrFn1 = self::__tsr_func::Func<dyn Fn(self::__TsrFn2) -> f64>;\n").lends_functions);
        assert!(!lends("pub fn each(visit: &mut dyn FnMut(f64) -> f64) {\n}\n").lends_functions);
        assert!(lends("pub fn make() -> self::__TsrFn1 {\n}\n").lends_functions);
        assert!(lends("pub fn make() -> Bus {\n}\npub type Bus = Handle<BusObject>;\npub enum BusObject {\n    Bus {\n        f: self::__TsrFn1,\n    },\n}\n").lends_functions);
        assert!(!lends("fn make() -> Bus {\n}\npub type Bus = Handle<BusObject>;\npub enum BusObject {\n    Bus {\n        f: self::__TsrFn1,\n    },\n}\n").lends_functions);
        assert!(lends("pub fn make() -> self::__tsr_gen::Gen<f64> {\n}\n").lends_generators);
    }
}
