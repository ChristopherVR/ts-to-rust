mod accessors;
mod aliases;
mod appends;
mod bigints;
mod buffers;
mod classes;
mod clones;
mod copies;
mod dict_loops;
mod dynamic;
mod dynamic_host;
mod else_ifs;
mod error_inspect;
mod errors;
mod event_loop;
mod gaps;
mod generators;
pub(crate) mod host;
mod inspect;
mod integers;
pub(crate) mod interop;
mod json;
mod json_instance;
mod keys;
mod lints;
mod literals;
mod load;
mod locks;
mod moves;
mod namespaces;
mod narrowed;
mod outside;
mod parentheses;
mod paths;
mod promises;
mod regexp;
mod spills;
mod strings;
mod tidy;
mod unused;
mod variants;
mod views;
mod weak;

use crate::CompileError;
use crate::effects::fallible_functions;
use crate::ir::RegexOp;
use crate::ir::{
    Assign, Binary, Callback, CallbackOp, ClosureParam, DateOp, DynOp, Encoding, Expr, Extremum,
    Field, Item, MapChange, Math, MathCall, Module, NullishOp, Parameter, Scalar, Stmt, Unary,
    UnionOp,
};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

type Result<T> = std::result::Result<T, CompileError>;

#[derive(Clone, Copy)]
struct Local {
    ty: Scalar,
    mutable: bool,
    /// Array parameters are borrowed slices; array locals own a `Vec`.
    borrowed: bool,
}

#[derive(Clone, Copy)]
enum Global<'m> {
    Constant(Scalar),
    Function {
        params: &'m [Parameter],
        result: Scalar,
    },
    /// A static class field: a shared cell.
    Static(Scalar),
}

/// A class: its hierarchy's root, and the fields of its chain from the root down.
struct ClassInfo<'m> {
    root: String,
    base: Option<&'m str>,
    is_abstract: bool,
    error: bool,
    /// See `ir::Class::members`.
    members: bool,
    /// See `ir::Class::builtin`.
    builtin: Option<&'m str>,
    /// Every field an instance of this class holds, root fields first, with its Rust name.
    chain: Vec<(&'m Field, String)>,
}

struct Rendered {
    ty: Scalar,
    rust: String,
}

impl Rendered {
    fn byte_slice(self) -> Result<String> {
        if self.ty == Scalar::DataView {
            Ok(self.rust)
        } else {
            self.expect(Scalar::Bytes, "byte input")
        }
    }

    fn expect(self, ty: Scalar, context: &str) -> Result<String> {
        if self.ty != ty {
            return invalid(format!("{context} requires {ty}, got {}", self.ty));
        }
        Ok(self.rust)
    }
}

#[derive(Clone, Default)]
struct Scopes {
    frames: Vec<HashMap<String, (Local, String)>>,
    /// Emitted names of borrowed UTF-16 slices in enclosing split loops.
    text_slices: Vec<String>,
    /// Number locals held as Rust integers, per frame (see `integers`).
    ints: Vec<HashMap<String, integers::IntLocal>>,
    /// Locals a suspending body may move into its frame, per frame (see `spills`).
    spills: Vec<HashSet<String>>,
}

impl Scopes {
    fn enter(&mut self) {
        self.frames.push(HashMap::new());
        self.ints.push(HashMap::new());
        self.spills.push(HashSet::new());
    }

    fn exit(&mut self) {
        self.frames.pop();
        self.ints.pop();
        self.spills.truncate(self.frames.len());
    }

    /// Marks the innermost binding of `name` as held as an integer.
    fn mark_int(&mut self, name: &str, local: integers::IntLocal) {
        if let Some(frame) = self.ints.last_mut() {
            frame.insert(name.to_owned(), local);
        }
    }

    /// How the innermost binding of `name` is held, when it is a Rust integer.
    fn int(&self, name: &str) -> Option<integers::IntLocal> {
        let index = self
            .frames
            .iter()
            .rposition(|frame| frame.contains_key(name))?;
        self.ints.get(index)?.get(name).copied()
    }

    fn bind(&mut self, name: &str, local: Local, emitted: String) -> Result<()> {
        identifier(name)?;
        let frame = self
            .frames
            .last_mut()
            .ok_or_else(|| CompileError::InvalidIr("local declared outside a function".into()))?;
        if frame.insert(name.to_owned(), (local, emitted)).is_some() {
            return invalid(format!("duplicate local binding: {name}"));
        }
        Ok(())
    }

    fn get(&self, name: &str) -> Option<Local> {
        self.frames
            .iter()
            .rev()
            .find_map(|scope| scope.get(name).map(|(local, _)| *local))
    }
    fn emitted(&self, name: &str) -> Option<&str> {
        self.frames
            .iter()
            .rev()
            .find_map(|frame| frame.get(name).map(|(_, rust)| rust.as_str()))
    }

    fn uses_emitted(&self, name: &str) -> bool {
        self.frames
            .iter()
            .any(|frame| frame.values().any(|(_, rust)| rust == name))
    }
}

pub(crate) struct Emitter<'m> {
    output: RefCell<String>,
    /// The record shapes `JSON.stringify` writes, and the functions generated for them.
    json_shapes: &'m [crate::ir::JsonShape],
    json_functions: RefCell<std::collections::BTreeMap<usize, String>>,
    /// The module functions used as values, in the order first used: each one's position
    /// (from 1) is the identity all its values share, as one JavaScript function object. No
    /// closure's address is that small.
    function_identities: RefCell<Vec<String>>,
    /// The functions making dynamic objects of records, by their json table entry.
    box_functions: RefCell<std::collections::BTreeMap<usize, String>>,
    /// The Rust types of the objects dynamic values may hold.
    host_types: std::collections::BTreeSet<String>,
    /// The records and class hierarchies `util.inspect` shows, and the functions generated
    /// for them.
    inspect_shapes: &'m [crate::ir::InspectShape],
    inspect_functions: RefCell<std::collections::BTreeMap<usize, String>>,
    /// See `ir::Module::error_text`.
    error_text: Option<&'m str>,
    /// The program's comments before its statements.
    /// The source file of each item, record and class not made of the entry.
    files: HashMap<&'m str, &'m str>,
    source_files: bool,
    comments: &'m crate::comments::Comments,
    /// `__tsr_error_of`, once something throws an instance of an error class.
    error_maker: RefCell<Option<String>>,
    /// The output shows properties the program added to errors (`error_inspect`).
    shows_added: std::cell::Cell<bool>,
    /// Record name -> fields with their emitted Rust names.
    records: HashMap<&'m str, Vec<(&'m Field, String)>>,
    /// The records written as enums, the methods they need, and the bound fields read (see `variants`).
    enums: std::collections::BTreeMap<&'m str, &'m crate::ir::Variants>,
    enum_methods: RefCell<HashSet<(String, String)>>,
    bound_used: RefCell<HashSet<String>>,
    globals: HashMap<&'m str, Global<'m>>,
    emitted_globals: HashMap<&'m str, String>,
    /// Leaf functions which read one DataView field and cannot re-enter user code.
    view_readers: HashSet<&'m str>,
    fallible: HashSet<&'m str>,
    current_fallible: std::cell::Cell<bool>,
    data_view: bool,
    /// The module throws its own errors: every failure is a `__tsr_error::Error`.
    throws: bool,
    data_view_helper: std::cell::OnceCell<String>,
    decode_helper: std::cell::OnceCell<String>,
    text_helpers: std::cell::OnceCell<String>,
    int_helpers: std::cell::OnceCell<String>,
    math_helpers: std::cell::OnceCell<String>,
    array_helpers: std::cell::OnceCell<String>,
    typed_helpers: std::cell::OnceCell<String>,
    dict_helper: bool,
    regexes: &'m [crate::ir::RegexProgram],
    /// See `Module::commonjs`.
    commonjs: bool,
    /// See `Module::load`.
    load: Option<&'m str>,
    /// The load code is async (module code with a top-level `await`).
    load_waits: bool,
    /// The bindings the load assigns (see `emitter/load.rs`).
    deferred: HashMap<&'m str, (Scalar, bool)>,
    data_reasons: bool,
    /// See `Module::environment`.
    environment: &'m [crate::ir::EnvironmentAssumption],
    /// See `Module::icu`.
    icu: &'m crate::ir::IcuData,
    /// See `Module::localetables`.
    locale_tables: &'m [String],
    /// See `Module::localestrings` and `Module::localecolumns`.
    locale_texts: (&'m [String], &'m [Vec<u32>]),
    used_regexes: RefCell<std::collections::BTreeSet<usize>>,
    helper_fragments: RefCell<HashSet<&'static str>>,
    /// The console shows dictionaries, and some have no prototype.
    bare_dicts: bool,
    loop_labels: std::cell::Cell<usize>,
    /// Enclosing callback bodies, innermost last: `return` leaves the labeled block.
    callbacks: RefCell<Vec<CallbackFrame>>,
    /// Function-typed parameters that callers pass failing function values to.
    fallible_params: HashSet<(&'m str, usize)>,
    /// Private data constants re-exported via `pub use self::...` aliases.
    reexported_constants: HashSet<&'m str>,
    /// String parameters passed by reference (see `lent_text_params`).
    lent_text: HashSet<(&'m str, usize)>,
    /// Closures (by address) whose bodies can fail.
    fallible_closures: HashSet<usize>,
    storage: crate::effects::Storage<'m>,
    /// Bound the stack space we reserve for fixed arrays in each function.
    stack_remaining: std::cell::Cell<usize>,
    /// Function-valued locals in scope, by emitted name.
    function_locals: RefCell<HashMap<String, FunctionLocal>>,
    /// By emitted name of a closure local: the locals it borrows (also through closures it calls).
    closure_borrows: RefCell<HashMap<String, HashSet<String>>>,
    /// Per enclosing closure, innermost last: the locals it captures (it cannot move them).
    captured: RefCell<Vec<HashSet<String>>>,
    /// Classes by name.
    classes: HashMap<&'m str, ClassInfo<'m>>,
    /// See `effects::quiet_functions`.
    quiet: HashSet<&'m str>,
    /// Class names in declaration order.
    class_order: Vec<&'m str>,
    /// The classes of each hierarchy by its root, in declaration order (see `hierarchy`).
    hierarchies: std::cell::OnceCell<HashMap<String, Vec<&'m str>>>,
    /// Locals declared without a value (fields under construction), by emitted name.
    declared: RefCell<HashSet<String>>,
    /// The current function declares such locals.
    declares: std::cell::Cell<bool>,
    /// The current function joins two comparisons of one value that decide each other
    /// (`a > 0 && a > -1`), which Clippy denies.
    redundant_comparisons: std::cell::Cell<bool>,
    /// The current function creates an empty array and then pushes a value that cannot be moved
    /// into its `vec![...]`, which Clippy's `vec_init_then_push` rejects.
    pushes_at_once: std::cell::Cell<bool>,
    /// The values of module constants that are numbers.
    number_constants: HashMap<&'m str, f64>,
    /// The `let` being emitted is never read afterwards (code after it was decided away).
    unread_let: std::cell::Cell<bool>,
    /// The `let` being emitted is assigned again, by a later statement of its list, before
    /// anything reads it: its initial value is never read.
    overwritten_let: std::cell::Cell<bool>,
    /// Every local name the body being emitted reads or writes, and how deeply statement lists
    /// of that body are nested.
    body_names: RefCell<HashSet<String>>,
    /// The number locals of the body being emitted that are held as Rust integers.
    int_plan: RefCell<integers::Plan>,
    body_depth: std::cell::Cell<usize>,
    /// `try` statements (by address) whose block can fail.
    fallible_tries: HashSet<usize>,
    /// The module has a `try` statement: built-in RangeErrors fail instead of panicking.
    catches: bool,
    /// Enclosing loops, callbacks and `try` blocks of the current function, innermost last.
    frames: RefCell<Vec<errors::Frame>>,
    /// Numbers for `try` statements and loop names.
    try_labels: std::cell::Cell<usize>,
    /// The labelled jumps (`break label`, `continue label`) leaving each `try` statement with
    /// a `finally` block, by its number: replayed after the `finally` block.
    labeled_jumps: RefCell<HashMap<usize, Vec<(String, bool)>>>,
    /// Locals declared without a value (`Stmt::Declare`), which may still be unassigned.
    late_locals: RefCell<HashSet<String>>,
    /// Catch bindings in scope, by emitted name.
    caught: RefCell<HashSet<String>>,
    /// Closure environments (see `classes::Environments`).
    environments: classes::Environments,
    /// Promises and async functions.
    promises: promises::PromiseState,
    /// What leaves work for the event loop, when the host can start it by calls the emitter
    /// wraps (see `event_loop`).
    loops: Option<event_loop::LoopUse>,
    /// Exported functions that take or return module namespaces (see `namespaces`).
    namespaces: namespaces::NamespaceState<'m>,
    /// Generators and iteration.
    generators: generators::GeneratorState,
    /// Packages kept as JavaScript (interop mode).
    interop: Option<&'m interop::Interop>,
    /// The emitted local whose object the statements being emitted hold locked as `o`.
    held: RefCell<Option<String>>,
    /// A loop element given away by one statement (by address): `(statement, emitted name)`.
    moving: RefCell<Vec<(usize, String)>>,
    /// The suspending bodies being emitted, innermost last (see `spills`).
    suspending: RefCell<Vec<spills::Suspending>>,
    /// The statements of suspending bodies enclosing the code being emitted.
    enclosing: RefCell<Vec<spills::Enclosing>>,
    /// The emitted local the statement being emitted moves instead of cloning.
    move_now: RefCell<Vec<String>>,
    /// A field read (`Load`, by address) rendered in place under its object's held lock, and
    /// the place it reads (see `views::under_lock`).
    in_place: RefCell<Option<(usize, String, Scalar)>>,
    /// Array elements read in place while bound (see `aliases`), innermost last.
    aliases: RefCell<Vec<(String, aliases::Alias)>>,
    /// `const word = match[0]` statements (by address) of loops over regex matches, with the
    /// buffer the loop reuses for the capture.
    capture_buffers: RefCell<Vec<(usize, String)>>,
    /// The `map.get(key)` (by address) that reads the entry a `map.set(key, ..)` being emitted
    /// updates: it reads the closure parameter `__tsr_entry` (see `locks::same_entry`).
    entry_read: std::cell::Cell<Option<usize>>,
}

/// How a function-valued local is held in Rust.
#[derive(Clone, Copy, PartialEq)]
enum FunctionKind {
    /// A function-typed parameter: `&mut dyn FnMut(..)`, or an `Option` of one.
    Parameter,
    /// A closure bound by `let`.
    Closure,
    /// A plain `fn` pointer (read from module data).
    Pointer,
}

#[derive(Clone, Copy)]
struct FunctionLocal {
    kind: FunctionKind,
    /// Calls return `Result` and propagate with `?`.
    fallible: bool,
}

/// What a callback loop does with each value: given the value's and the element's Rust.
type AfterCallback = Box<dyn FnOnce(&str, &str) -> String>;

#[derive(Clone, Copy)]
struct CallbackFrame {
    label: usize,
    /// forEach: `return;` ends this element's call and yields nothing.
    void: bool,
}

/// What comes after a statement list in the same block, able to see its bindings.
#[derive(Clone, Copy)]
enum Following<'a> {
    /// Nothing: the list is the rest of its block.
    Nothing,
    /// The statement that ends a block written with a tail expression.
    Tail(&'a [Stmt]),
    /// Code that is not a statement list (a `for` loop's condition, update and body).
    Unknown,
}

/// Where loop control statements jump. A C-style `for` body with a `continue` is wrapped in a
/// labeled block so `continue` still reaches the update; inside that block every loop exit
/// must name its target, because Rust rejects unlabeled `break` there.
#[derive(Clone, Copy)]
enum Loop {
    Outside,
    Plain,
    Labeled(usize),
}

impl<'m> Emitter<'m> {
    /// `__tsr_check_environment`: package modules were evaluated while compiling, with the
    /// environment variables they read unset. Node.js reads them when the program starts, so
    /// the program fails if one is set (exported functions call this first).
    fn environment_check(&self) -> String {
        let mut checks = String::new();
        for assumption in self.environment {
            writeln!(
                checks,
                "            ({:?}, {:?}),",
                assumption.name, assumption.origin
            )
            .expect("writing to a String cannot fail");
        }
        format!(
            "\n/// Fails when an environment variable a JavaScript package read while loading is set: the\n/// package was compiled with it unset.\nfn __tsr_check_environment() {{\n    static CHECKED: ::std::sync::Once = ::std::sync::Once::new();\n    CHECKED.call_once(|| {{\n        const READ: &[(&str, &str)] = &[\n{checks}        ];\n        for &(name, origin) in READ {{\n            assert!(\n                ::std::env::var_os(name).is_none(),\n                \"{{origin}}: the package read the environment variable {{name}} while loading and was compiled with it unset; it is set, which compiled packages do not support yet\"\n            );\n        }}\n    }});\n}}\n"
        )
    }

    /// The Rust module of a program. One with asynchronous work is emitted again once its text
    /// has shown which synchronous exports, and which function values and generators the host
    /// can hold, must run the event loop (see `event_loop`).
    pub(crate) fn compile(module: &'m Module) -> Result<String> {
        let (output, loops) = Self::compile_with(module, None)?;
        match loops.filter(|loops| promises::runs_loop(module, loops)) {
            Some(loops) => Ok(Self::compile_with(module, Some(loops))?.0),
            None => Ok(output),
        }
    }

    fn compile_with(
        module: &'m Module,
        mut loops: Option<event_loop::LoopUse>,
    ) -> Result<(String, Option<event_loop::LoopUse>)> {
        let mut globals = HashMap::new();
        let mut reexported_constants = HashSet::new();
        let mut constant_aliases = HashMap::new();
        let mut has_exports = false;
        for item in &module.items {
            if let Item::Constant {
                name,
                exported,
                value: Expr::Variable { name: original },
                ..
            } = item
            {
                constant_aliases.insert(name.as_str(), original.as_str());
                if *exported {
                    reexported_constants.insert(original.as_str());
                }
            }
            let (name, exported, global) = match item {
                Item::Constant {
                    name, exported, ty, ..
                } => (name, exported, Global::Constant(*ty)),
                Item::Function {
                    name,
                    exported,
                    params,
                    result,
                    ..
                } => (
                    name,
                    exported,
                    Global::Function {
                        params,
                        result: *result,
                    },
                ),
                Item::Static {
                    name, exported, ty, ..
                } => (name, exported, Global::Static(*ty)),
            };
            identifier(name)?;
            if globals.insert(name.as_str(), global).is_some() {
                return invalid(format!("duplicate module binding: {name}"));
            }
            has_exports |= exported;
        }
        let mut pending: Vec<&str> = reexported_constants.iter().copied().collect();
        while let Some(cur) = pending.pop() {
            if let Some(&target) = constant_aliases.get(cur)
                && reexported_constants.insert(target)
            {
                pending.push(target);
            }
        }
        if !has_exports && module.load.is_none() && !(module.typeonly && module.items.is_empty()) {
            return invalid("module has no exported item");
        }
        let (classes, class_order) = Self::classes(module, &globals)?;
        let mut emitted_globals = HashMap::new();
        let mut used_names: HashSet<String> =
            globals.keys().map(|name| (*name).to_owned()).collect();
        for item in &module.items {
            let (name, is_const) = match item {
                Item::Constant { name, .. } | Item::Static { name, .. } => (name, true),
                Item::Function { name, .. } => (name, false),
            };
            let mut emitted = standardized_name(name, is_const);
            while emitted != *name && used_names.contains(&emitted) {
                emitted.push('_');
            }
            used_names.insert(emitted.clone());
            emitted_globals.insert(name.as_str(), emitted);
        }
        // Calls of the load call `init`.
        if let Some(public) = &module.load {
            identifier(public)?;
            if !used_names.insert(public.clone()) {
                return invalid(format!("module binding conflicts with {public}"));
            }
            emitted_globals.insert(load::LOAD, public.clone());
        }
        let promise_state = promises::exported_promises(
            module,
            loops.as_ref(),
            &mut emitted_globals,
            &mut used_names,
        );
        let namespace_state =
            namespaces::entry_namespaces(module, &mut emitted_globals, &mut used_names, |name| {
                promise_state.wraps(name)
            })?;
        if let Some(loops) = &mut loops {
            loops.rename(&emitted_globals);
        }
        let (failing, data_view, throws) = fallible_functions(module);
        let fallible = failing.functions;
        let mut records = HashMap::new();
        for record in &module.records {
            identifier(&record.name)?;
            if Scalar::parse(&format!("record<{}>", record.name)).is_none()
                || used_names.contains(&record.name)
                || record.name.starts_with("__tsr")
                || classes.contains_key(record.name.as_str())
                || class_order
                    .iter()
                    .any(|class| record.name == format!("{class}TsrObject"))
            {
                return invalid(format!(
                    "invalid or conflicting record name {:?}",
                    record.name
                ));
            }
            let mut fields = Vec::with_capacity(record.fields.len());
            let mut seen = HashSet::new();
            for field in &record.fields {
                // A Rust keyword (`type`) is emitted with a trailing `_`.
                let numeric =
                    !field.name.is_empty() && field.name.bytes().all(|b| b.is_ascii_digit());
                // (A key that is no name, as `'started-time'`, has the letters and digits of it.)
                let plain = field
                    .name
                    .split(|letter: char| !letter.is_ascii_alphanumeric() && letter != '_')
                    .filter(|part| !part.is_empty())
                    .collect::<Vec<_>>()
                    .join("_");
                if !numeric && identifier(&plain).is_err() && plain == field.name {
                    identifier(&format!("{}_", field.name))?;
                }
                if matches!(field.ty, Scalar::Bytes | Scalar::DataView) {
                    return invalid("record fields cannot hold borrowed byte views");
                }
                if field.ty.has_function() {
                    return invalid("record fields cannot hold functions");
                }
                let mut emitted = if plain.starts_with(|first: char| first.is_ascii_digit()) {
                    format!(
                        "field_{}",
                        standardized_name(&plain, false).trim_end_matches('_')
                    )
                } else {
                    standardized_name(&plain, false)
                };
                identifier(&emitted)?;
                while !seen.insert(emitted.clone()) {
                    emitted.push('_');
                }
                fields.push((field, emitted));
            }
            if records.insert(record.name.as_str(), fields).is_some() {
                return invalid(format!("duplicate record {:?}", record.name));
            }
        }
        // A read-only helper is often called for every binary field. Borrow
        // the backing storage for that single read instead of cloning it for
        // each call. Never run an arbitrary callee or a default under a lock.
        let view_readers = module
            .items
            .iter()
            .filter_map(|item| {
                let Item::Function {
                    name, params, body, ..
                } = item
                else {
                    return None;
                };
                let [view, offset] = params.as_slice() else {
                    return None;
                };
                let [
                    Stmt::Return {
                        value:
                            Expr::DataViewRead {
                                input,
                                index,
                                little,
                                ..
                            },
                    },
                ] = body.as_slice()
                else {
                    return None;
                };
                (view.ty == Scalar::DataView
                    && offset.ty == Scalar::F64
                    && params.iter().all(|p| !p.mutable && p.default.is_none())
                    && matches!(input.as_ref(), Expr::Variable { name } if name == &view.name)
                    && matches!(index.as_ref(), Expr::Variable { name } if name == &offset.name)
                    && matches!(little.as_ref(), Expr::Literal { .. }))
                .then_some(name.as_str())
            })
            .collect();
        let mut emitter = Self {
            records,
            enums: module
                .records
                .iter()
                .filter_map(|record| Some((record.name.as_str(), record.variants.as_ref()?)))
                .collect(),
            enum_methods: RefCell::default(),
            bound_used: RefCell::default(),
            output: RefCell::new("// Converted from TypeScript by ts-to-rust.\n".into()),
            json_shapes: &module.json,
            json_functions: RefCell::default(),
            function_identities: RefCell::default(),
            box_functions: RefCell::default(),
            host_types: std::collections::BTreeSet::new(),
            inspect_shapes: &module.inspect,
            inspect_functions: RefCell::default(),
            error_text: module.error_text.as_deref(),
            error_maker: RefCell::default(),
            source_files: module.sourcefiles,
            files: module
                .files
                .iter()
                .flat_map(|file| {
                    let path = file.path.as_str();
                    file.names.iter().map(move |name| (name.as_str(), path))
                })
                .collect(),
            comments: &module.comments,
            shows_added: std::cell::Cell::default(),
            globals,
            emitted_globals,
            view_readers,
            fallible,
            data_view,
            throws,
            storage: crate::effects::storage(module),
            stack_remaining: std::cell::Cell::new(0),
            data_view_helper: std::cell::OnceCell::new(),
            current_fallible: std::cell::Cell::new(false),
            decode_helper: std::cell::OnceCell::new(),
            text_helpers: std::cell::OnceCell::new(),
            int_helpers: std::cell::OnceCell::new(),
            math_helpers: std::cell::OnceCell::new(),
            array_helpers: std::cell::OnceCell::new(),
            typed_helpers: std::cell::OnceCell::new(),
            dict_helper: false,
            regexes: &module.regexes,
            commonjs: module.commonjs,
            load: module.load.as_deref(),
            load_waits: module.items.iter().any(|item| {
                matches!(item, Item::Function { name, result, .. } if name == load::LOAD && result.promised().is_some())
            }),
            deferred: load::deferred_bindings(module),
            data_reasons: module.datareasons || module.interop.is_some(),
            environment: &module.environment,
            icu: &module.icu,
            locale_tables: &module.localetables,
            locale_texts: (&module.localestrings, &module.localecolumns),
            used_regexes: RefCell::default(),
            helper_fragments: RefCell::new(
                module
                    .baredicts
                    .then_some("dict_bare")
                    .into_iter()
                    .collect(),
            ),
            bare_dicts: module.baredicts,
            loop_labels: std::cell::Cell::new(0),
            callbacks: RefCell::new(Vec::new()),
            fallible_params: failing.params,
            lent_text: lent_text_params(module),
            reexported_constants,
            fallible_closures: failing.closures,
            function_locals: RefCell::default(),
            closure_borrows: RefCell::default(),
            captured: RefCell::default(),
            classes,
            class_order,
            hierarchies: std::cell::OnceCell::new(),
            declared: RefCell::default(),
            declares: std::cell::Cell::new(false),
            redundant_comparisons: std::cell::Cell::new(false),
            pushes_at_once: std::cell::Cell::new(false),
            number_constants: module
                .items
                .iter()
                .filter_map(|item| match item {
                    Item::Constant { name, value, .. } => {
                        Some((name.as_str(), number_literal(value, &HashMap::new())?))
                    }
                    _ => None,
                })
                .collect(),
            unread_let: std::cell::Cell::new(false),
            overwritten_let: std::cell::Cell::new(false),
            body_names: RefCell::new(HashSet::new()),
            int_plan: RefCell::default(),
            body_depth: std::cell::Cell::new(0),
            fallible_tries: failing.tries,
            catches: failing.catches,
            frames: RefCell::default(),
            try_labels: std::cell::Cell::new(0),
            labeled_jumps: RefCell::default(),
            late_locals: RefCell::default(),
            caught: RefCell::default(),
            environments: classes::Environments::default(),
            quiet: crate::effects::quiet_functions(module),
            promises: promise_state,
            loops,
            namespaces: namespace_state,
            generators: generators::GeneratorState::default(),
            interop: module.interop.as_ref(),
            held: RefCell::new(None),
            moving: RefCell::default(),
            suspending: RefCell::default(),
            enclosing: RefCell::default(),
            move_now: RefCell::new(Vec::new()),
            in_place: RefCell::new(None),
            aliases: RefCell::new(Vec::new()),
            capture_buffers: RefCell::default(),
            entry_read: std::cell::Cell::new(None),
        };
        emitter.host_types = module
            .hosts
            .iter()
            .map(|host| host.ty.to_string())
            .collect();
        for record in &module.records {
            let start = emitter.output.borrow().len();
            emitter.record(&record.name, &mut Vec::new())?;
            emitter.in_file(&record.name, &mut emitter.output.borrow_mut(), start);
        }
        emitter.class_types()?;
        for item in &module.items {
            let start = emitter.output.borrow().len();
            emitter.item(item)?;
            let (Item::Constant { name, .. }
            | Item::Function { name, .. }
            | Item::Static { name, .. }) = item;
            emitter.in_file(name, &mut emitter.output.borrow_mut(), start);
        }
        emitter.namespace_enum(module)?;
        emitter.host_objects(&module.hosts)?;
        for function in emitter.json_functions.borrow().values() {
            emitter.output.borrow_mut().push_str(function);
        }
        for function in emitter.box_functions.borrow().values() {
            emitter.output.borrow_mut().push_str(function);
        }
        for function in emitter.inspect_functions.borrow().values() {
            emitter.output.borrow_mut().push_str(function);
        }
        if !module.environment.is_empty() {
            if emitter.uses_global_name("__tsr_check_environment") {
                return invalid("module binding conflicts with the environment check");
            }
            let checks = emitter.environment_check();
            emitter.output.borrow_mut().push_str(&checks);
        }
        if emitter.interop.is_some() {
            if emitter.uses_global_name("__tsr_js") {
                return invalid("module binding conflicts with the interop runtime");
            }
            let items = emitter.interop_items()?;
            emitter.output.borrow_mut().push_str(&items);
        }
        // Uncaught thrown data prints with the console runtime (see `host_runtimes`), and may
        // hold any text.
        if emitter.data_reasons {
            emitter.require_console()?;
            emitter.require_helpers(&["host_console_widths"]);
        }
        let (host_runtimes, host_crates) = emitter.host_runtimes();
        emitter.output.borrow_mut().push_str(&host_runtimes);
        // (A function type may take or give a dynamic value.)
        emitter.function_aliases()?;
        // `response.json()` parses with the dynamic value runtime, and performance entries
        // hold their `detail` in it.
        let dynamic_values = emitter.data_reasons
            || emitter
                .output
                .borrow()
                .contains(&format!("{}::", dynamic::MODULE))
            || emitter.output.borrow().contains("super::__tsr_dyn::");
        {
            let added = Emitter::added_value(dynamic_values);
            let mut output = emitter.output.borrow_mut();
            if output.contains(error_inspect::ADDED_VALUE) {
                *output = output.replace(error_inspect::ADDED_VALUE, &added);
                emitter.shows_added.set(true);
            }
        }
        if dynamic_values {
            if emitter.uses_global_name("__tsr_dyn") {
                return invalid("module binding conflicts with the dynamic value runtime");
            }
            let source = emitter.dyn_source();
            emitter.output.borrow_mut().push_str(&source);
        }
        emitter.function_types()?;
        // Async generators build on the promise and generator runtimes.
        let uses_agen = emitter.output.borrow().contains("self::__tsr_agen::");
        let mut agen_cycles = None;
        if uses_agen {
            if emitter.uses_global_name("__tsr_agen") {
                return invalid("module binding conflicts with the async generator runtime");
            }
            emitter.output.borrow_mut().push('\n');
            let runtime = include_str!("async_generator_runtime.rs");
            // Async generator objects are nodes of the cycle collector when the program has one
            // (the object runtime comes later, on the condition below; see
            // `async_generator_cycles.rs`).
            let output = emitter.output.borrow();
            let cycles = [
                "self::__tsr_object::",
                "self::__tsr_weak::",
                "self::__tsr_gaps::",
            ]
            .iter()
            .any(|path| output.contains(path));
            drop(output);
            agen_cycles = Some(cycles);
            let runtime = if cycles {
                without_region(
                    runtime,
                    "    // @suspended-frames\n",
                    "    // @suspended-frames-end\n",
                )
                .replacen(
                    "    // @object-cycles\n",
                    include_str!("async_generator_cycles.rs"),
                    1,
                )
            } else {
                runtime.replacen("    // @object-cycles\n", "", 1)
            };
            let runtime = if emitter.commonjs {
                runtime.replacen("Entry::PromiseJob", "Entry::Task", 1)
            } else {
                runtime
            };
            emitter.output.borrow_mut().push_str(&runtime);
        }
        // Whether errors are keys of a Map or Set, which needs a method of their own.
        let error_keys = keys::keyed_by(&emitter.output.borrow(), "self::__tsr_error::Error");
        if emitter.throws
            || uses_agen
            || emitter.interop.is_some()
            || dynamic_values
            || host_runtimes.contains("super::__tsr_error::")
            // (The event loop, embedded below for these too, holds errors.)
            || host_runtimes.contains("super::__tsr_async::")
            || module.processevents
            || emitter.output.borrow().contains("self::__tsr_error::")
            || emitter.output.borrow().contains("self::__tsr_async::")
            || emitter.output.borrow().contains("self::__tsr_func::")
            || emitter.output.borrow().contains("self::__tsr_gen::")
        {
            if emitter.uses_global_name("__tsr_error") {
                return invalid("module binding conflicts with the error helper");
            }
            let display = if emitter.data_reasons {
                r#"            if let Some(data) = super::__tsr_dyn::data(self) {
                return match data.to_text() {
                    Ok(text) => write_units(f, &text),
                    Err(error) => ::core::fmt::Display::fmt(&error, f),
                };
            }
"#
            } else {
                ""
            };
            let uncaught = if emitter.data_reasons {
                r#"            if let Some(shown) = super::__tsr_dyn::data(self).and_then(super::__tsr_dyn::shown) {
                return ::std::string::String::from_utf16_lossy(&super::__tsr_host_console::inspect(&shown, super::__tsr_host_console::UNCAUGHT));
            }
"#
            } else {
                ""
            };
            let rejection = if emitter.data_reasons {
                r#"                    if let Some(data) = super::__tsr_dyn::data(self) {
                        let reason = if data.is_array() { "[object Array]" } else { "\u{23}<Object>" };
                        return ::core::option::Option::Some(::std::format!("UnhandledPromiseRejection: This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason \"{reason}\"."));
                    }
"#
            } else {
                ""
            };
            emitter.output.borrow_mut().push_str(
                &ERROR_MODULE
                    .replace("__TSR_DATA_DISPLAY__\n", display)
                    .replace("__TSR_DATA_REJECTION__\n", rejection)
                    .replace("__TSR_DATA_UNCAUGHT__\n", uncaught)
                    .replace(
                        "__TSR_KEY_SLOT__\n",
                        if error_keys {
                            ERROR_KEY_SLOT.trim_start_matches('\n')
                        } else {
                            ""
                        },
                    ),
            );
            // Only a fatal decoder fails (the error type exists only then).
            if let Some(decode) = emitter
                .decode_helper
                .get()
                .filter(|_| emitter.helper_fragments.borrow().contains("fatal_decode"))
            {
                writeln!(
                    emitter.output.borrow_mut(),
                    "\nimpl ::core::convert::From<self::{decode}::TextDecodeError> for self::__tsr_error::Error {{\n    fn from(_: self::{decode}::TextDecodeError) -> Self {{\n        Self::new(\"TypeError\", \"The encoded data was not valid for encoding utf-8\".encode_utf16().collect())\n    }}\n}}"
                )
                .expect("writing to a String cannot fail");
            }
            if let Some(view) = emitter.data_view_helper.get() {
                writeln!(
                    emitter.output.borrow_mut(),
                    "\nimpl ::core::convert::From<self::{view}::ReadError> for self::__tsr_error::Error {{\n    fn from(_: self::{view}::ReadError) -> Self {{\n        Self::new(\"RangeError\", \"Offset is outside the bounds of the DataView\".encode_utf16().collect())\n    }}\n}}"
                )
                .expect("writing to a String cannot fail");
            }
        }
        let used_regexes = emitter.used_regexes.take();
        for index in used_regexes {
            let program = &module.regexes[index];
            let node = regex_node(&program.node, program)?;
            let mut names = Vec::new();
            for (name, group) in &program.names {
                identifier(name)?;
                if *group == 0 || *group > program.groups {
                    return invalid("regex group name refers to a missing group");
                }
                names.push(format!("(::std::string::String::from({name:?}), {group})"));
            }
            if !program.flags.chars().all(|flag| "dgimsuvy".contains(flag)) {
                return invalid("unsupported regex flags");
            }
            let source: Vec<String> = program.source.iter().map(u16::to_string).collect();
            writeln!(
                emitter.output.borrow_mut(),
                "\nstatic __TSR_REGEX_{index}: ::std::sync::LazyLock<self::__tsr_regex::Regex> = ::std::sync::LazyLock::new(|| self::__tsr_regex::Regex {{ source: ::std::borrow::Cow::Borrowed(&[{}]), flags: ::std::borrow::Cow::Borrowed({:?}), global: {}, sticky: {}, unicode: {}, groups: {}, names: ::std::sync::Arc::from(::std::vec![{}]), node: {node} }});",
                source.join(", "),
                program.flags,
                program.global,
                program.sticky,
                program.unicode,
                program.groups,
                names.join(", ")
            )
            .expect("writing to a String cannot fail");
        }
        let compiles = emitter
            .output
            .borrow()
            .contains("self::__tsr_regex_compile::");
        if compiles {
            if emitter.uses_global_name("__tsr_regex_compile")
                || emitter.uses_global_name("__tsr_regex_unicode")
            {
                return invalid("module binding conflicts with the regex compiler");
            }
            let mut output = emitter.output.borrow_mut();
            output.push('\n');
            output.push_str(include_str!("regex_compile.rs"));
            output.push('\n');
            output.push_str(include_str!("regex_unicode.rs"));
        }
        if compiles || emitter.output.borrow_mut().contains("self::__tsr_regex::") {
            if emitter.uses_global_name("__tsr_regex") {
                return invalid("module binding conflicts with the regex helper");
            }
            emitter.output.borrow_mut().push('\n');
            emitter
                .output
                .borrow_mut()
                .push_str(include_str!("regex.rs"));
        }
        if emitter.output.borrow_mut().contains("self::__tsr_dict::") {
            if emitter.uses_global_name("__tsr_dict") {
                return invalid("module binding conflicts with the dictionary helper");
            }
            emitter.dict_helper = true;
        }
        if emitter.interop.is_some() || emitter.output.borrow().contains("self::__tsr_symbol::") {
            if emitter.uses_global_name("__tsr_symbol") {
                return invalid("module binding conflicts with the symbol helper");
            }
            emitter.output.borrow_mut().push_str(SYMBOL_MODULE);
        }
        if emitter.output.borrow().contains("self::__tsr_union::") {
            if emitter.uses_global_name("__tsr_union") {
                return invalid("module binding conflicts with the union helper");
            }
            let module = union_module(&emitter.output.borrow());
            emitter.output.borrow_mut().push_str(&module);
        }
        // (The extras of arrays with gaps are kept in weak maps.)
        let weak = ["self::__tsr_weak::", "self::__tsr_gaps::"]
            .iter()
            .any(|path| emitter.output.borrow().contains(path));
        if weak || emitter.output.borrow().contains("self::__tsr_object::") {
            if emitter.uses_global_name("__tsr_object") {
                return invalid("module binding conflicts with the object helper");
            }
            let environments = emitter.environment_types();
            emitter.output.borrow_mut().push_str(&environments);
            let cells = emitter.cell_types();
            emitter.output.borrow_mut().push_str(&cells);
            if let Some(maker) = emitter.error_maker.take() {
                emitter.output.borrow_mut().push_str(&maker);
            }
            emitter.output.borrow_mut().push('\n');
            let object = object_module(emitter.keeps_slot_environment());
            emitter.output.borrow_mut().push_str(&object);
        }
        for module in emitter.promises.imported.borrow().iter() {
            writeln!(
                emitter.output.borrow_mut(),
                "\n/// The instantiation of module {module} by `import()` (see `__tsr_async::import`).\nstatic __TSR_IMPORT_{module}: ::std::sync::Mutex<::core::option::Option<self::__tsr_async::Promise<()>>> = ::std::sync::Mutex::new(::core::option::Option::None);"
            )
            .expect("writing to a String cannot fail");
        }
        for module in emitter.promises.ran.borrow().iter() {
            writeln!(
                emitter.output.borrow_mut(),
                "\n/// What running module {module} gave, once an `import()` did.\nstatic __TSR_RAN_{module}: self::__tsr_async::ImportRan = ::std::sync::Mutex::new(::core::option::Option::None);"
            )
            .expect("writing to a String cannot fail");
        }
        // The interop runtime shares the event loop's job queue (and runs timers on it).
        let event_loop = emitter.output.borrow().contains("self::__tsr_async::")
            || host_runtimes.contains("super::__tsr_async::")
            || uses_agen
            || emitter.interop.is_some()
            || module.processevents;
        if let Some(public) = emitter.load {
            let process = host_runtimes.contains("pub mod __tsr_host_process");
            let init = emitter.load_runtime(public, event_loop, has_exports, process);
            emitter.output.borrow_mut().push_str(&init);
        }
        if event_loop {
            if emitter.uses_global_name("__tsr_async") {
                return invalid("module binding conflicts with the promise runtime");
            }
            emitter.output.borrow_mut().push('\n');
            let runtime = include_str!("async_runtime.rs");
            let mut runtime = if module.virtualclock {
                runtime.replacen(
                    "const VIRTUAL_CLOCK: bool = false;",
                    "const VIRTUAL_CLOCK: bool = true;",
                    1,
                )
            } else {
                runtime.to_owned()
            };
            // Weak references release their kept objects, and finalization registries queue
            // their cleanups, at the end of each microtask checkpoint.
            runtime = if weak {
                runtime.replace(
                    "        // @weak-checkpoint\n",
                    "        super::__tsr_weak::clear_kept_objects();\n        for job in super::__tsr_weak::finalization_jobs() {\n            host_slot().fill(job);\n        }\n",
                )
            } else {
                runtime.replace("        // @weak-checkpoint\n", "")
            };
            // Promises a traced value holds are nodes of the cycle collector when the program
            // has one (see `promise_cycles.rs`).
            let object_cycles = emitter.output.borrow().contains("pub mod __tsr_object {");
            if agen_cycles.is_some_and(|cycles| cycles != object_cycles) {
                return invalid("the async generator runtime and the object runtime disagree");
            }
            runtime = if object_cycles {
                without_region(
                    &runtime,
                    "    // @suspended-frames\n",
                    "    // @suspended-frames-end\n",
                )
                .replacen(
                    "    type Hook<T> = ::core::marker::PhantomData<fn(&T)>;\n",
                    "    type Hook<T> = Option<fn(&T, &mut super::__tsr_object::Tracer)>;\n",
                    1,
                )
                .replacen(
                    "    // @object-cycles\n",
                    include_str!("promise_cycles.rs"),
                    1,
                )
            } else {
                runtime.replacen("    // @object-cycles\n", "", 1)
            };
            // How the program's `process` ends a run whose promise nothing settles.
            if host_runtimes.contains("pub mod __tsr_host_process") {
                runtime = runtime.replacen(
                    "const PROCESS: ModuleProcess = ModuleProcess::NONE;",
                    &format!(
                        "const PROCESS: ModuleProcess = {};",
                        load::PROCESS
                            .replace("self::", "super::")
                            .replace("super::__tsr_async::", "")
                    ),
                    1,
                );
            }
            runtime = outside::with_outside_events(
                runtime,
                host_runtimes.contains("super::__tsr_async::listen_outside"),
            );
            emitter.output.borrow_mut().push_str(&runtime);
            if object_cycles {
                let thrown = emitter.thrown_trace();
                emitter.output.borrow_mut().push_str(&thrown);
            }
        }
        if emitter.output.borrow().contains("self::__tsr_gaps::") {
            if emitter.uses_global_name("__tsr_gaps") {
                return invalid("module binding conflicts with the runtime of arrays with gaps");
            }
            emitter.output.borrow_mut().push('\n');
            emitter
                .output
                .borrow_mut()
                .push_str(include_str!("gap_extras.rs"));
        }
        if weak {
            if emitter.uses_global_name("__tsr_weak") {
                return invalid("module binding conflicts with the weak reference runtime");
            }
            emitter.output.borrow_mut().push('\n');
            emitter
                .output
                .borrow_mut()
                .push_str(include_str!("weak.rs"));
            if emitter.output.borrow().contains("self::__tsr_symbol::") {
                emitter
                    .output
                    .borrow_mut()
                    .push_str(include_str!("weak_symbol.rs"));
            }
            if emitter.output.borrow().contains("self::__tsr_dyn::") {
                emitter
                    .output
                    .borrow_mut()
                    .push_str(include_str!("weak_dynamic.rs"));
            }
        }
        if emitter.output.borrow().contains("self::__tsr_gen::") || uses_agen {
            if emitter.uses_global_name("__tsr_gen") {
                return invalid("module binding conflicts with the generator runtime");
            }
            emitter.output.borrow_mut().push('\n');
            let runtime = include_str!("generator_runtime.rs");
            // Generator objects a traced value holds are nodes of the cycle collector when the
            // program has one (see `generator_cycles.rs`).
            let runtime = if emitter.output.borrow().contains("pub mod __tsr_object {") {
                without_region(
                    runtime,
                    "    // @suspended-frames\n",
                    "    // @suspended-frames-end\n",
                )
                .replacen(
                    "    // @object-cycles\n",
                    include_str!("generator_cycles.rs"),
                    1,
                )
            } else {
                runtime.replacen("    // @object-cycles\n", "", 1)
            };
            // The body of a generator the host resumes may start asynchronous work.
            let runtime = runtime.replacen(
                "            // @host-run\n",
                &if emitter.loops.as_ref().is_some_and(|loops| loops.lends_generators) {
                    format!(
                        "            if !super::__tsr_async::running() {{\n                return super::__tsr_async::run_sync_in(super::__tsr_async::Entry::{}, || self.resume(how));\n            }}\n",
                        emitter.entry()
                    )
                } else {
                    String::new()
                },
                1,
            );
            emitter.output.borrow_mut().push_str(&runtime);
        }
        // The console runtime measures text in NFC (see `host_console_widths`).
        if emitter.output.borrow().contains("self::__tsr_normalize::")
            || host_runtimes.contains("super::__tsr_normalize::")
        {
            if emitter.uses_global_name("__tsr_normalize")
                || emitter.uses_global_name("__tsr_normalize_unicode")
            {
                return invalid("module binding conflicts with the normalization helper");
            }
            let mut output = emitter.output.borrow_mut();
            output.push('\n');
            output.push_str(include_str!("normalize.rs"));
            output.push('\n');
            output.push_str(include_str!("normalize_unicode.rs"));
        }
        if emitter.output.borrow().contains("self::__tsr_date::")
            || host_runtimes.contains("super::__tsr_date::")
        {
            if emitter.uses_global_name("__tsr_date") {
                return invalid("module binding conflicts with the Date helper");
            }
            let mut date = ::std::borrow::Cow::Borrowed(include_str!("date.rs"));
            // The astronomical calendars' code, only for programs that format with them.
            if ["IslamicAstronomical", "Chinese", "Dangi"]
                .iter()
                .any(|kind| {
                    emitter
                        .output
                        .borrow()
                        .contains(&format!("CalendarKind::{kind},"))
                })
            {
                let start = date.find("    // @astronomy\n").expect("astronomy marker");
                let end = date
                    .find("    // @astronomy-end\n")
                    .expect("astronomy marker");
                let mut text = date[..start].to_owned();
                text.push_str(include_str!("date_astronomy.rs"));
                text.push_str(&date[end + "    // @astronomy-end\n".len()..]);
                date = ::std::borrow::Cow::Owned(text);
            }
            if module.virtualclock && emitter.output.borrow().contains("pub mod __tsr_async {") {
                // `Date.now()` adds the time the virtual clock skipped, as `performance.now()`.
                emitter.output.borrow_mut().push_str(&date.replacen(
                    "let skipped = 0.0;",
                    "let skipped = super::__tsr_async::skipped_time();",
                    1,
                ));
            } else {
                emitter.output.borrow_mut().push_str(&date);
            }
        }
        if emitter.output.borrow().contains("self::__tsr_bigint::")
            || host_runtimes.contains("super::__tsr_bigint::")
        {
            if emitter.uses_global_name("__tsr_bigint") {
                return invalid("module binding conflicts with the bigint runtime");
            }
            emitter.output.borrow_mut().push('\n');
            emitter
                .output
                .borrow_mut()
                .push_str(include_str!("bigint.rs"));
        }
        if emitter.output.borrow().contains("self::__tsr_map::") {
            if emitter.uses_global_name("__tsr_map") {
                return invalid("module binding conflicts with the Map and Set helper");
            }
            emitter.output.borrow_mut().push('\n');
            let values = emitter.output.borrow().contains(".map_values(");
            let (before, rest) = include_str!("map.rs")
                .split_once("    // @helper map_values\n")
                .expect("a marked part");
            let (part, after) = rest
                .split_once("    // @end-helper\n")
                .expect("a marked part");
            let map = [before, if values { part } else { "" }, after].concat();
            emitter.output.borrow_mut().push_str(&map);
            if emitter.output.borrow().contains("self::__tsr_symbol::") {
                emitter.output.borrow_mut().push_str(
                    "\nimpl self::__tsr_map::IdentityKey for self::__tsr_symbol::Symbol {}\n",
                );
            }
            if emitter.output.borrow().contains("self::__tsr_date::") {
                emitter
                    .output
                    .borrow_mut()
                    .push_str(include_str!("map_date_keys.rs"));
            }
            if emitter.output.borrow().contains("self::__tsr_object::") {
                // Objects (class instances, and the objects standing for classes) are Map keys
                // and Set elements by identity: a key's address is unique while the map holds it.
                emitter
                    .output
                    .borrow_mut()
                    .push_str(include_str!("map_object_keys.rs"));
            }
            if emitter.output.borrow().contains("self::__tsr_weak::Key") {
                emitter
                    .output
                    .borrow_mut()
                    .push_str(include_str!("map_mixed_keys.rs"));
            }
            let dynamic_keys = {
                let output = emitter.output.borrow();
                ["Map<self::__tsr_dyn::Value,", "Set<self::__tsr_dyn::Value>"]
                    .iter()
                    .any(|keyed| output.contains(keyed))
            };
            if dynamic_keys {
                emitter
                    .output
                    .borrow_mut()
                    .push_str(include_str!("map_dynamic_keys.rs"));
            }
        }
        // Function values are Map keys and Set elements by identity.
        let keyed_functions = {
            let output = emitter.output.borrow();
            output.contains("self::__tsr_map::") && output.contains("self::__tsr_func::")
        };
        if keyed_functions {
            emitter.output.borrow_mut().push_str(FUNC_KEY);
        }
        let error_root = emitter.error_root();
        let value_keys =
            keys::value_keys(&emitter.output.borrow(), error_keys, error_root.as_deref());
        emitter.output.borrow_mut().push_str(&value_keys);
        let uncaught_conflict = emitter.uses_global_name("__tsr_uncaught");
        let dict_helper = emitter.dict_helper;
        let handles = emitter.handle_fields();
        let enabled = emitter.helper_fragments.take();
        if dict_helper {
            emit_helper(
                &mut emitter.output.borrow_mut(),
                include_str!("dict.rs"),
                &enabled,
                "__tsr_dict",
                "__tsr_dict",
            );
        }
        for (module, placeholder, template) in [
            (
                emitter.decode_helper.get(),
                "__tsr_decode_text",
                include_str!("text_decode.rs"),
            ),
            (
                emitter.text_helpers.get(),
                "__tsr_text_ops",
                include_str!("text_ops.rs"),
            ),
            (
                emitter.data_view_helper.get(),
                "__tsr_data_view",
                include_str!("data_view.rs"),
            ),
            (
                emitter.int_helpers.get(),
                "__tsr_int_ops",
                include_str!("int_ops.rs"),
            ),
            (
                emitter.math_helpers.get(),
                "__tsr_math_ops",
                include_str!("math_ops.rs"),
            ),
            (
                emitter.array_helpers.get(),
                "__tsr_array_ops",
                include_str!("array_ops.rs"),
            ),
            (
                emitter.typed_helpers.get(),
                "__tsr_typed_ops",
                include_str!("typed_ops.rs"),
            ),
        ] {
            if let Some(name) = module {
                emit_helper(
                    &mut emitter.output.borrow_mut(),
                    template,
                    &enabled,
                    placeholder,
                    name,
                );
            }
        }
        let mut output = emitter.output.take();
        // Built-in errors no `catch` can observe end the program as uncaught errors.
        if output.contains("__tsr_uncaught::") {
            if uncaught_conflict {
                return invalid("module binding conflicts with the uncaught error helper");
            }
            output.push('\n');
            let uncaught = include_str!("uncaught.rs");
            if module.processevents && output.contains("fn fatal_exit(") {
                // Node.js emits 'exit' before it reports an uncaught error.
                output.push_str(&uncaught.replace(
                    "::std::process::exit(1)",
                    "::std::process::exit(super::__tsr_host_process::fatal_exit())",
                ));
            } else {
                output.push_str(uncaught);
            }
        }
        // The JavaScript host of a `wasm32` build (clock, console, timers), for the runtimes
        // that use it; empty on other targets.
        let mut crates = host_crates;
        if output.contains("__tsr_js::") {
            if !output.contains("pub mod __tsr_js {") {
                output.push('\n');
                if module.virtualclock {
                    output.push_str(
                        "pub mod __tsr_js {\n\
    #![allow(dead_code)]\n\
    #[cfg(target_arch = \"wasm32\")]\n\
    pub fn monotonic_ms() -> f64 { 0.0 }\n\
    #[cfg(target_arch = \"wasm32\")]\n\
    pub fn epoch_ms() -> f64 { 0.0 }\n\
    #[cfg(target_arch = \"wasm32\")]\n\
    pub fn seed() -> u128 { 0x0123_4567_89ab_cdef_fedc_ba98_7654_3210 }\n\
    #[cfg(target_arch = \"wasm32\")]\n\
    pub fn write_line(_bytes: &[u8], _error: bool) {}\n\
    #[cfg(target_arch = \"wasm32\")]\n\
    pub struct Timeout;\n\
    #[cfg(target_arch = \"wasm32\")]\n\
    impl Timeout { pub fn cancel(&self) {} }\n\
    #[cfg(target_arch = \"wasm32\")]\n\
    pub fn set_timeout(_delay: f64, _callback: impl FnOnce() + 'static) -> Timeout { Timeout }\n\
}\n",
                    );
                } else {
                    output.push_str(include_str!("host/js.rs"));
                    crates.push(host::WASM_BINDGEN);
                }
            } else {
                crates.push(host::WASM_BINDGEN);
            }
        }
        // (Before the macros are chosen: the methods use them too.)
        output = emitter.with_enum_methods(&output)?;
        let header = output.find('\n').map_or(0, |index| index + 1);
        for (used, text) in [
            ("join_text!(", literals::JOIN_MACRO),
            ("js!(", literals::TEXT_MACRO),
        ] {
            if output.contains(used) {
                output.insert_str(header, text);
            }
        }
        if output.contains("__tsr_catch!(") {
            output.insert_str(header, errors::CATCH_MACRO);
        }
        // The crates the module needs, one `// Cargo dependency:` line each after the first line
        // (the command line writes them to `<output>.deps.toml`).
        if emitter.interop.is_some() {
            crates.push(interop::DEPENDENCY);
        }
        crates.sort_unstable();
        crates.dedup();
        let header = output.find('\n').map_or(0, |index| index + 1);
        for dependency in crates.iter().rev() {
            // A crate only `wasm32` needs (`wasm32:...`), or only other targets (`native:...`),
            // names the target.
            let line = if let Some(dependency) = dependency.strip_prefix("wasm32:") {
                format!("// Cargo dependency (wasm32): {dependency}\n")
            } else if let Some(dependency) = dependency.strip_prefix("native:") {
                format!("// Cargo dependency (not wasm32): {dependency}\n")
            } else if let Some(dependency) = dependency.strip_prefix("unix:") {
                format!("// Cargo dependency (unix): {dependency}\n")
            } else if let Some(dependency) = dependency.strip_prefix("windows:") {
                format!("// Cargo dependency (windows): {dependency}\n")
            } else {
                format!("// Cargo dependency: {dependency}\n")
            };
            output.insert_str(header, &line);
        }
        let loops = event_loop::LoopUse::new(&output, &emitter.emitted_globals, emitter.load);
        let output = tidy::tidy(&accessors::with_methods(&output, &handles));
        let output = copies::with_fields_in_order(&output);
        let output = dict_loops::without_unused_pairs(output);
        let output = unused::without_unused(&output);
        // (By the names as emitted.)
        let stems: HashMap<&str, String> = emitter
            .files
            .iter()
            .filter_map(|(name, path)| {
                let emitted = emitter.emitted_globals.get(name)?;
                let stem = path.rsplit('/').find(|part| *part != "index")?;
                let stem = stem.replace(|char: char| !char.is_ascii_alphanumeric(), "_");
                Some((emitted.as_str(), standardized_name(&stem, false)))
            })
            .collect();
        let placed = module.comments.place(
            &paths::hoist_allows(&paths::readable(&paths::shorten(
                &lints::allow_source_shapes(&narrowed::with_patterns(&else_ifs::with_else_ifs(
                    &output,
                ))),
            ))),
            &module.docs,
            |name| {
                emitter
                    .emitted_globals
                    .get(name)
                    .map_or(name, String::as_str)
            },
        );
        Ok((
            paths::laid_out(&paths::plain_names(
                &paths::without_forwarders(&parentheses::without_parentheses(&placed)),
                |name| stems.get(name).map(String::as_str),
            )),
            loops,
        ))
    }

    /// The aliases of the owned function value types the output names (`__TsrFnN`), and the
    /// function value and cell runtimes when used.
    fn function_types(&self) -> Result<()> {
        self.function_aliases()?;
        self.function_runtime()
    }

    /// The aliases of the function types named so far that have none yet.
    fn function_aliases(&self) -> Result<()> {
        let mut defined: std::collections::BTreeSet<u32> = self
            .output
            .borrow()
            .split("\npub type __TsrFn")
            .skip(1)
            .filter_map(|rest| rest.split_once(" = ")?.0.parse().ok())
            .collect();
        loop {
            let pending: std::collections::BTreeSet<u32> = {
                let output = self.output.borrow();
                output
                    .match_indices("self::__TsrFn")
                    .filter_map(|(index, found)| {
                        let digits: String = output[index + found.len()..]
                            .chars()
                            .take_while(char::is_ascii_digit)
                            .collect();
                        digits.parse().ok()
                    })
                    .filter(|id| !defined.contains(id))
                    .collect()
            };
            if pending.is_empty() {
                break;
            }
            for id in pending {
                defined.insert(id);
                let Some(ty) = Scalar::func_by_alias(id) else {
                    return invalid(format!("unknown function value type {id}"));
                };
                if self.uses_global_name(&format!("__TsrFn{id}")) {
                    return invalid("module binding conflicts with a function value type");
                }
                let definition = ty.func_definition().expect("owned function type");
                writeln!(
                    self.output.borrow_mut(),
                    "\npub type __TsrFn{id} = {definition};"
                )
                .expect("writing to a String cannot fail");
            }
        }
        Ok(())
    }

    fn function_runtime(&self) -> Result<()> {
        if self.output.borrow().contains("self::__tsr_func::") {
            if self.uses_global_name("__tsr_func") {
                return invalid("module binding conflicts with the function value helper");
            }
            // Without classes no closure captures objects: the environment is empty.
            let (environment, copy, default) = if self.class_order.is_empty() {
                ("()", "()", "()")
            } else {
                (
                    "super::__tsr_object::Env",
                    "self.1.clone()",
                    "::core::default::Default::default()",
                )
            };
            let slot = if self.keeps_slot_environment() {
                FUNC_SLOT_WITH_ENVIRONMENT
            } else {
                FUNC_SLOT
            };
            // Only programs using a module function as a value need its constructor.
            let constructor = if self.function_identities.borrow().is_empty() {
                ""
            } else {
                FUNC_MODULE_CONSTRUCTOR
            };
            self.output.borrow_mut().push_str(
                &FUNC_MODULE
                    .replace("__TSR_MODULE_CONSTRUCTOR", constructor)
                    .replace("__TSR_SLOT", slot)
                    .replace("__TSR_ENV_CLONE", copy)
                    .replace("__TSR_ENV_DEFAULT", default)
                    .replace("__TSR_ENV", environment),
            );
        }
        if self.output.borrow().contains("self::__tsr_cell::") {
            if self.uses_global_name("__tsr_cell") {
                return invalid("module binding conflicts with the cell helper");
            }
            self.output.borrow_mut().push_str(CELL_MODULE);
        }
        Ok(())
    }

    /// Whether a closure that refers to itself must find its environment again (see
    /// `FUNC_SLOT_WITH_ENVIRONMENT`): only with classes does a function value hold one.
    fn keeps_slot_environment(&self) -> bool {
        !self.class_order.is_empty() && self.output.borrow().contains("::from_slot(&__tsr_self)")
    }

    /// Checks that every record a type mentions exists, and that a record does not contain
    /// itself by value (Rust would need an infinitely large struct).
    fn check_type(&self, ty: Scalar, containing: &mut Vec<String>) -> Result<()> {
        if let Some((params, result)) = ty.signature() {
            for param in params {
                self.check_type(param.lent().unwrap_or(param), &mut Vec::new())?;
            }
            return self.check_type(result, &mut Vec::new());
        }
        if ty.lent().is_some() {
            return invalid("a lent parameter type is only valid in a function type");
        }
        if let Some(inner) = ty.defined() {
            return self.check_type(inner, containing);
        }
        if let Some(element) = ty
            .element()
            .or_else(|| ty.dict_value())
            .or_else(|| ty.map_value())
        {
            return self.check_type(element, &mut Vec::new());
        }
        if let Some(root) = ty.class_name() {
            if !self
                .classes
                .get(root.as_str())
                .is_some_and(|info| info.root == root)
            {
                return invalid(format!("unknown class hierarchy {root}"));
            }
            return Ok(());
        }
        if let Some(name) = ty.record_name() {
            if containing.contains(&name) {
                return invalid(format!("record {name} contains itself by value"));
            }
            let Some(fields) = self.records.get(name.as_str()) else {
                return invalid(format!("unknown record {name}"));
            };
            containing.push(name);
            for (field, _) in fields {
                self.check_type(field.ty, containing)?;
            }
            containing.pop();
        }
        Ok(())
    }

    /// Notes that what `text` has from `start` on is made of the source file of `name`: it stands
    /// between `//@ path` and `//@`, which src/layout.mjs reads (no comment of a program starts so).
    fn in_file(&self, name: &str, text: &mut String, start: usize) {
        if self.source_files
            && let Some(path) = self.files.get(name)
            && !text[start..].trim().is_empty()
        {
            text.insert_str(start, &format!("\n//@ {path}"));
            if !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str("//@\n");
        }
    }

    /// Whether the struct of a record derives `Default`, so that literals leave out the optional
    /// fields they do not set (`Path { kind, ..Default::default() }`): it has several, and every
    /// other field has a default too.
    fn has_default(&self, name: &str) -> bool {
        if self.enums.contains_key(name) {
            return false;
        }
        let Some(fields) = self.records.get(name) else {
            return false;
        };
        let optional = |ty: &Scalar| ty.to_string().starts_with("::core::option::Option<");
        fields
            .iter()
            .filter(|(field, _)| optional(&field.ty))
            .count()
            > 1
            && fields.iter().all(|(field, _)| {
                optional(&field.ty)
                    || matches!(field.ty, Scalar::F64 | Scalar::Bool | Scalar::Text)
                    || field.ty.element().is_some()
                        && field.ty.to_string().starts_with("::std::vec::Vec<")
                    || field
                        .ty
                        .record_name()
                        .is_some_and(|inner| self.has_default(inner.as_str()))
            })
    }

    fn record(&mut self, name: &str, containing: &mut Vec<String>) -> Result<()> {
        self.check_type(Scalar::record(name), containing)?;
        if let Some(variants) = self.enums.get(name) {
            let text = self.enum_definition(name, variants)?;
            self.output.borrow_mut().push_str(&text);
            return Ok(());
        }
        let default = if self.has_default(name) {
            "Default, "
        } else {
            ""
        };
        let mut text =
            format!("\n#[derive(Clone, Debug, {default}PartialEq)]\npub struct {name} {{\n");
        for (field, emitted) in &self.records[name] {
            writeln!(text, "    pub {emitted}: {},", field.ty).expect("writing to a String");
        }
        text.push_str("}\n");
        self.output.borrow_mut().push_str(&text);
        Ok(())
    }

    fn item(&mut self, item: &'m Item) -> Result<()> {
        let mut scope = Scopes::default();
        scope.enter();
        self.current_fallible.set(false);
        match item {
            Item::Constant {
                name,
                ty,
                exported,
                deferred: true,
                ..
            } => {
                self.check_type(*ty, &mut Vec::new())?;
                let public = *exported || self.reexported_constants.contains(name.as_str());
                self.loaded_item(name, *ty, false, public);
                self.export_alias(name, *exported);
                return Ok(());
            }
            Item::Constant {
                name,
                ty,
                exported,
                value,
                ..
            } => {
                let emitted = &self.emitted_globals[name.as_str()];
                if !*exported
                    && !self.reexported_constants.contains(name.as_str())
                    && let Some((array, init)) = self.fixed_array(name, *ty, value, false)
                {
                    writeln!(
                        self.output.borrow_mut(),
                        "\nstatic {emitted}: {array} = {init};"
                    )
                    .expect("writing to a String cannot fail");
                    return Ok(());
                }
                if let (Scalar::Text, Expr::TextLiteral { units }) = (*ty, value) {
                    writeln!(
                        self.output.borrow_mut(),
                        "\n{}const {emitted}: &[u16] = {};",
                        visibility(*exported),
                        literals::text_slice(units)
                    )
                    .expect("writing to a String cannot fail");
                    self.export_alias(name, *exported);
                    return Ok(());
                }
                let loaded = matches!(value, Expr::Variable { name } if self.loaded_constant(name));
                if is_data(*ty) || loaded {
                    self.check_type(*ty, &mut Vec::new())?;
                    if let Expr::Variable { name: original } = value
                        && let Some(Global::Constant(original_ty)) =
                            self.globals.get(original.as_str())
                        && *original_ty == *ty
                    {
                        let original = &self.emitted_globals[original.as_str()];
                        let vis = if *exported {
                            visibility(true)
                        } else if self.reexported_constants.contains(name.as_str()) {
                            "#[doc(hidden)]\npub "
                        } else {
                            ""
                        };
                        writeln!(
                            self.output.borrow_mut(),
                            "\n{vis}use self::{original} as {emitted};"
                        )
                        .expect("writing to a String cannot fail");
                    } else {
                        let symbol = matches!(
                            value,
                            Expr::SymbolNew
                                | Expr::WeakCall {
                                    op: crate::ir::WeakOp::New,
                                    ..
                                }
                        );
                        let value = self
                            .owned_value(value, &scope)?
                            .expect(*ty, "module data")?;
                        // `fn` pointer types count as complex to Clippy.
                        let allow = if ty.has_function() {
                            "#[allow(clippy::type_complexity)]\n"
                        } else {
                            ""
                        };
                        // A call of a named function or a path (`Vec::<T>::new`) without
                        // arguments is passed as the function itself (Clippy's
                        // `redundant_closure`).
                        let init = match value.strip_suffix("()") {
                            Some(function)
                                if symbol
                                    || function.chars().all(|c| {
                                        c.is_ascii_alphanumeric()
                                            || matches!(c, '_' | ':' | '<' | '>' | ',' | ' ')
                                    }) =>
                            {
                                function.to_owned()
                            }
                            _ => format!("|| {value}"),
                        };
                        let vis = if *exported {
                            visibility(true)
                        } else if self.reexported_constants.contains(name.as_str()) {
                            "#[doc(hidden)]\npub "
                        } else {
                            ""
                        };
                        writeln!(
                            self.output.borrow_mut(),
                            "\n{allow}{vis}static {emitted}: ::std::sync::LazyLock<{ty}> = ::std::sync::LazyLock::new({init});"
                        )
                        .expect("writing to a String cannot fail");
                    }
                    self.export_alias(name, *exported);
                    return Ok(());
                }
                if !matches!(*ty, Scalar::F64 | Scalar::Bool) {
                    return invalid("constant must be a number, boolean, or UTF-16 text literal");
                }
                if !matches!(value, Expr::Literal { .. } | Expr::NonFinite { .. }) {
                    return invalid(format!("constant {name} requires a scalar literal"));
                }
                let value = self
                    .expression(value, &scope)?
                    .expect(*ty, "constant initializer")?;
                writeln!(
                    self.output.borrow_mut(),
                    "\n{}const {emitted}: {ty} = {value};",
                    visibility(*exported)
                )
                .expect("writing to a String cannot fail");
                self.export_alias(name, *exported);
            }
            Item::Static {
                name,
                ty,
                exported,
                deferred: true,
                ..
            } => {
                self.check_type(*ty, &mut Vec::new())?;
                self.loaded_item(name, *ty, true, *exported);
            }
            Item::Static {
                name,
                ty,
                exported,
                value,
                ..
            } => self.static_item(name, *ty, *exported, value, &scope)?,
            Item::Function {
                name,
                params,
                result,
                body,
                exported,
            } => {
                // Each function has its own locals: another one's may have the same names.
                self.function_locals.borrow_mut().clear();
                self.closure_borrows.borrow_mut().clear();
                if matches!(*result, Scalar::Bytes | Scalar::DataView) {
                    return invalid("functions cannot return borrowed byte views");
                }
                // A function value is returned as a Rust `fn` pointer (it captures nothing).
                let pointer = result.defined().unwrap_or(*result).signature().is_some_and(
                    |(params, result)| {
                        !result.has_function()
                            && params
                                .iter()
                                .all(|param| !param.has_function() && param.lent().is_none())
                    },
                );
                if result.has_function() && !pointer {
                    return invalid("returning a function value is unsupported");
                }
                self.check_type(*result, &mut Vec::new())?;
                for param in params {
                    self.check_type(param.ty, &mut Vec::new())?;
                    if param.external_failure
                        && (param
                            .ty
                            .signature()
                            .is_none_or(|(_, result)| result != Scalar::never())
                            || param.default.is_some()
                            || param.mutable)
                    {
                        return invalid(
                            "an external failure parameter must be a required never-returning callback",
                        );
                    }
                    if param.default.is_some() && Scalar::optional(param.ty).is_none() {
                        return invalid("a defaulted parameter has the defined type");
                    }
                }
                // JavaScript returns `undefined` when control reaches the end of the body.
                let void = *result == Scalar::Void || *result == Scalar::unit();
                let falls_through = !void && !self.leaves(body);
                if falls_through && result.defined().is_none() && *result != Scalar::dynamic() {
                    return invalid(format!("missing guaranteed return in function {name}"));
                }
                let mut signature = Vec::with_capacity(params.len());
                let mut defaults = Vec::new();
                let mut used = crate::effects::used_names(body);
                // A default can read the parameters before it (`end = start`).
                for default in params.iter().filter_map(|param| param.default.as_ref()) {
                    used.extend(crate::effects::expression_names(default));
                }
                let function_uses = crate::effects::function_value_uses(body);
                // (A default is evaluated in the function.)
                self.current_fallible
                    .set(self.fallible.contains(name.as_str()));
                self.declares.set(false);
                self.redundant_comparisons.set(false);
                self.pushes_at_once.set(false);
                self.stack_remaining.set(4096);
                for (index, parameter) in params.iter().enumerate() {
                    let lent = self.lent_text.contains(&(name.as_str(), index));
                    let borrowed = (parameter.ty.is_composite() || parameter.ty.is_class())
                        && parameter.default.is_none()
                        || lent;
                    if parameter.mutable && (!parameter.ty.is_collection() || !borrowed) {
                        return invalid("only array and dictionary parameters can be changed");
                    }
                    self.bind_local(
                        &mut scope,
                        &parameter.name,
                        Local {
                            ty: parameter.ty,
                            mutable: parameter.mutable,
                            borrowed,
                        },
                    )?;
                    let emitted = scope.emitted(&parameter.name).expect("bound parameter");
                    if parameter.ty.has_function() {
                        let optional = parameter.ty.defined().is_some();
                        if parameter.ty.signature().is_none() && !optional {
                            return invalid("unsupported function-typed parameter");
                        }
                        let fallible = self.fallible_params.contains(&(name.as_str(), index));
                        if let Some(default) = &parameter.default {
                            // `f: F = g`: callers pass `Option<&mut dyn FnMut>`; `None` takes the
                            // default, a closure or module function owned by this call.
                            let value = match default {
                                Expr::Closure { body, .. } => {
                                    let captures = crate::effects::used_names(body)
                                        .into_iter()
                                        .any(|name| scope.get(name).is_some());
                                    if captures
                                        || !fallible
                                            && crate::effects::body_fails(body, &self.fallible)
                                    {
                                        return invalid(
                                            "a default function value cannot capture parameters or throw",
                                        );
                                    }
                                    self.closure(default, parameter.ty, fallible, &scope)?
                                }
                                Expr::FnRef { name }
                                    if fallible || !self.fallible.contains(name.as_str()) =>
                                {
                                    if self.function_reference_type(name)? != parameter.ty {
                                        return invalid(
                                            "default function type differs from the parameter",
                                        );
                                    }
                                    let emitted = &self.emitted_globals[name.as_str()];
                                    if !fallible {
                                        format!("{emitted} as fn{}", self.callable(parameter.ty)?)
                                    } else if self.fallible.contains(name.as_str()) {
                                        emitted.clone()
                                    } else {
                                        self.failing_wrapper(emitted, parameter.ty, &scope)?
                                    }
                                }
                                _ => {
                                    return invalid(
                                        "a function parameter defaults to a closure or a module function that cannot throw",
                                    );
                                }
                            };
                            self.function_locals.borrow_mut().insert(
                                emitted.to_owned(),
                                FunctionLocal {
                                    kind: FunctionKind::Parameter,
                                    fallible,
                                },
                            );
                            let ty = self.function_parameter_type(parameter.ty, fallible)?;
                            let Some(external) = Scalar::optional(parameter.ty) else {
                                return invalid(
                                    "a function parameter default needs an optional type",
                                );
                            };
                            let external = self.function_parameter_type(external, fallible)?;
                            if used.contains(parameter.name.as_str()) {
                                defaults
                                    .push(format!("let mut __tsr_default_{emitted} = {value};"));
                                defaults.push(format!(
                                    "let {emitted}: {ty} = match {emitted} {{ ::core::option::Option::Some(__tsr_given) => __tsr_given, ::core::option::Option::None => &mut __tsr_default_{emitted} }};"
                                ));
                                signature.push(format!("{emitted}: {external}"));
                            } else {
                                signature.push(format!("_{emitted}: {external}"));
                            }
                            continue;
                        }
                        self.function_locals.borrow_mut().insert(
                            emitted.to_owned(),
                            FunctionLocal {
                                kind: FunctionKind::Parameter,
                                fallible,
                            },
                        );
                        let ty = self.function_parameter_type(parameter.ty, fallible)?;
                        let prefix = if !used.contains(parameter.name.as_str()) {
                            "_"
                        } else if optional && function_uses.contains(parameter.name.as_str()) {
                            "mut "
                        } else {
                            ""
                        };
                        signature.push(format!("{prefix}{emitted}: {ty}"));
                        continue;
                    }
                    let ty = match &parameter.default {
                        Some(default) => {
                            let value = self
                                .expression(default, &scope)?
                                .expect(parameter.ty, "default parameter value")?;
                            // A constant (also a negative number) needs no laziness.
                            let number = value
                                .trim_start_matches('-')
                                .starts_with(|c: char| c.is_ascii_digit())
                                && value
                                    .chars()
                                    .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
                            // `''`, `0`, `false` and `[]` are the type's `Default`.
                            let empty = match default {
                                Expr::ArrayLiteral { items, .. } => {
                                    items.is_empty() && parameter.ty.element().is_some()
                                }
                                Expr::TextLiteral { units } => {
                                    units.is_empty() && parameter.ty == Scalar::Text
                                }
                                Expr::Literal { ty, value } => {
                                    *ty == parameter.ty
                                        && (*ty == Scalar::F64 && value == "0"
                                            || *ty == Scalar::Bool && value == "false")
                                }
                                _ => false,
                            };
                            // `= null` of a parameter that may be `null`.
                            let empty = empty
                                || parameter.ty.defined().is_some()
                                    && value == "::core::option::Option::None";
                            // A default nothing reads still runs, for what it does.
                            let target = if used.contains(parameter.name.as_str()) {
                                emitted.to_owned()
                            } else {
                                format!("_{emitted}")
                            };
                            defaults.push(if empty {
                                format!(
                                    "let {target}: {} = {emitted}.unwrap_or_default();",
                                    parameter.ty
                                )
                            } else if matches!(default, Expr::Literal { .. })
                                || number
                                || matches!(
                                    value.as_str(),
                                    "f64::INFINITY" | "f64::NEG_INFINITY" | "f64::NAN"
                                )
                            {
                                format!(
                                    "let {target}: {} = {emitted}.unwrap_or({value});",
                                    parameter.ty
                                )
                            } else {
                                format!(
                                    "let {target}: {} = match {emitted} {{ ::core::option::Option::Some(value) => value, ::core::option::Option::None => {value} }};",
                                    parameter.ty
                                )
                            });
                            format!("::core::option::Option<{}>", parameter.ty)
                        }
                        // A typed array cannot change length: a changed one is lent as a slice, so
                        // a window of a longer array (`o.subarray(a, b)`) can be lent too.
                        None if parameter.mutable && parameter.ty.typed().is_some() => {
                            format!("&mut [{}]", parameter.ty.typed().expect("typed").rust())
                        }
                        None if parameter.mutable => format!("&mut {}", parameter.ty),
                        None if lent => format!("&{}", parameter.ty),
                        None => parameter.ty.parameter(),
                    };
                    // JavaScript ignores unused parameters; Rust wants them marked.
                    let unused =
                        !used.contains(parameter.name.as_str()) && parameter.default.is_none();
                    let underscore = if unused { "_" } else { "" };
                    signature.push(format!("{underscore}{emitted}: {ty}"));
                }
                self.current_fallible
                    .set(self.fallible.contains(name.as_str()));
                let result_type = if self.current_fallible.get() && self.throws {
                    format!("::core::result::Result<{result}, self::__tsr_error::Error>")
                } else if self.current_fallible.get() && self.data_view {
                    format!(
                        "::core::result::Result<{result}, self::{}::ReadError>",
                        self.data_view_module()
                    )
                } else if self.current_fallible.get() {
                    format!(
                        "::core::result::Result<{result}, self::{}::TextDecodeError>",
                        self.decode_module()
                    )
                } else if *result == Scalar::never() {
                    // A function that never returns and cannot throw loops forever.
                    "!".to_owned()
                } else {
                    result.to_string()
                };
                let arrow = if void && !self.current_fallible.get() {
                    String::new()
                } else {
                    format!(" -> {result_type}")
                };
                let emitted = if self.load.is_some() && name == load::LOAD {
                    load::BODY
                } else {
                    &self.emitted_globals[name.as_str()]
                };
                let header = self.output.borrow_mut().len();
                let inline = if self.load.is_some() && name.starts_with(load::PART) {
                    "#[inline(never)]\n"
                } else {
                    ""
                };
                writeln!(
                    self.output.borrow_mut(),
                    "\n{inline}{}fn {emitted}({}){arrow} {{",
                    self.function_visibility(name, *exported),
                    signature.join(", "),
                )
                .expect("writing to a String cannot fail");
                for line in &defaults {
                    self.line(1, line);
                }
                if *exported && !self.environment.is_empty() {
                    self.line(1, "self::__tsr_check_environment();");
                }
                if void
                    && self.current_fallible.get()
                    && matches!(body.last(), Some(Stmt::Throw { .. } | Stmt::Rethrow { .. }))
                {
                    // A body ending in `throw`: its error is the tail value.
                    self.tail(body, &mut scope, *result, 1)?;
                } else if *result == Scalar::unit() && returns_in_tail(body) {
                    self.tail(body, &mut scope, *result, 1)?;
                } else if void {
                    self.statements(body, &mut scope, *result, 1, Loop::Outside)?;
                    if self.current_fallible.get() && !self.leaves(body) {
                        self.line(1, "::core::result::Result::Ok(())");
                    }
                } else if falls_through {
                    self.statements(body, &mut scope, *result, 1, Loop::Outside)?;
                    let value = fallen_off(*result);
                    let none = if self.current_fallible.get() {
                        succeeded(value)
                    } else {
                        value.to_owned()
                    };
                    self.line(1, &none);
                } else if returns_in_tail(body) {
                    self.tail(body, &mut scope, *result, 1)?;
                } else {
                    self.statements(body, &mut scope, *result, 1, Loop::Outside)?;
                }
                self.output.borrow_mut().push_str("}\n");
                // TypeScript flow narrowing proved these unwraps; Clippy cannot see that.
                if self.output.borrow_mut()[header..].contains(UNWRAP_MESSAGE) {
                    self.output
                        .borrow_mut()
                        .insert_str(header + 1, "#[allow(clippy::unnecessary_unwrap)]\n");
                }
                // A method's copy or instance for one key may only pass the key on to itself.
                let recursive_instance = name.contains("_of_")
                    && self.output.borrow()[header..]
                        .matches(&format!("{name}("))
                        .count()
                        > 1;
                if name.contains("_tsrv") || recursive_instance {
                    self.output
                        .borrow_mut()
                        .insert_str(header + 1, "#[allow(clippy::only_used_in_recursion)]\n");
                }
                // `if (x === undefined) return null;` keeps its form.
                let returns_missing = self.output.borrow()[header..]
                    .lines()
                    .zip(self.output.borrow()[header..].lines().skip(1))
                    .any(|(test, then)| {
                        test.ends_with(".is_none() {")
                            && then.trim_start() == "return ::core::option::Option::None;"
                    });
                if returns_missing {
                    self.output
                        .borrow_mut()
                        .insert_str(header + 1, "#[allow(clippy::question_mark)]\n");
                }
                // An optional function parameter is reborrowed at each use, even its last one;
                // `dyn FnMut` parameter types count as complex to Clippy.
                if self.output.borrow()[header..].contains(".as_deref_mut()") {
                    self.output
                        .borrow_mut()
                        .insert_str(header + 1, "#[allow(clippy::needless_option_as_deref)]\n");
                }
                // A `try` statement may be the function's last statement (its completions then
                // `return` in tail position), catch clauses can be a single `if`, and
                // `__tsr_catch!` diverges inside expressions.
                if self.output.borrow()[header..].contains("'__tsr_try_") {
                    self.output.borrow_mut().insert_str(
                        header + 1,
                        "#[allow(clippy::needless_return, clippy::collapsible_if, clippy::diverging_sub_expression)]\n",
                    );
                }
                // A `try` whose block assigns a local the statements after it read
                // (`let parsed; try { parsed = parse(); } catch ...`) is the labelled block a
                // `match` takes the completion of.
                if self.output.borrow()[header..].contains("match '__tsr_try_") {
                    self.output
                        .borrow_mut()
                        .insert_str(header + 1, "#[allow(clippy::blocks_in_conditions)]\n");
                }
                // Union types with several object or typed array parameters
                // can be nested inside options and iterator requests.
                if params.iter().any(|param| param.ty.has_function())
                    || self.output.borrow()[header..].contains("OrObjectOrObject2<")
                    || self.output.borrow()[header..].contains("OrArray2")
                    || self.output.borrow()[header..]
                        .split("::core::option::Option<::core::option::Option<self::__tsr_union::")
                        .skip(1)
                        .any(|union| {
                            union
                                .trim_start_matches(char::is_alphanumeric)
                                .starts_with('<')
                        })
                {
                    self.output
                        .borrow_mut()
                        .insert_str(header + 1, "#[allow(clippy::type_complexity)]\n");
                }
                // A string lent to the function is a `&Vec<u16>`, read like an owned local.
                if params.iter().enumerate().any(|(index, param)| {
                    param.ty == Scalar::Text && self.lent_text.contains(&(name.as_str(), index))
                }) {
                    self.output
                        .borrow_mut()
                        .insert_str(header + 1, "#[allow(clippy::ptr_arg)]\n");
                }
                if self.pushes_at_once.get() {
                    self.output
                        .borrow_mut()
                        .insert_str(header + 1, "#[allow(clippy::vec_init_then_push)]\n");
                }
                if self.redundant_comparisons.get() {
                    self.output.borrow_mut().insert_str(
                        header + 1,
                        "#[allow(clippy::redundant_comparisons, clippy::impossible_comparisons)]\n",
                    );
                }
                // Fields under construction are declared first and assigned as the constructor
                // body runs, as JavaScript does.
                if self.declares.get() {
                    self.output.borrow_mut().insert_str(
                        header + 1,
                        "#[allow(unused_mut, unused_assignments, clippy::needless_late_init)]\n",
                    );
                }
                if self.wrapped_export(name) {
                    self.promise_export(name, &signature, *result, &arrow);
                } else if self.namespace_export(name) {
                    self.namespace_wrapper(name, &signature, *result, &arrow)?;
                } else {
                    self.export_alias(name, *exported);
                }
            }
        }
        Ok(())
    }

    fn export_alias(&mut self, source: &str, exported: bool) {
        let emitted = &self.emitted_globals[source];
        if exported && source != emitted {
            writeln!(
                self.output.borrow_mut(),
                "pub use self::{emitted} as {source};"
            )
            .expect("writing to a String cannot fail");
        }
    }

    fn emitted_name<'a>(&'a self, name: &str, scope: &'a Scopes) -> &'a str {
        scope
            .emitted(name)
            .unwrap_or_else(|| &self.emitted_globals[name])
    }

    fn uses_global_name(&self, name: &str) -> bool {
        self.globals.contains_key(name)
            || self.emitted_globals.values().any(|emitted| emitted == name)
    }

    fn fresh_pattern_name(&self, base: &str) -> String {
        let mut name = base.to_owned();
        while self.uses_global_name(&name) {
            name.push('_');
        }
        name
    }

    /// A text operand of a read made under a lock: a local or literal is read in place;
    /// anything else (which may run code) is evaluated before the lock is taken and passed in
    /// as `base`. Returns those operands and the `&[u16]` to use under the lock.
    fn locked_text(
        &self,
        value: &Expr,
        base: &str,
        scope: &Scopes,
    ) -> Result<(Vec<(String, String)>, String)> {
        let view = self.text_view(value, scope)?;
        if matches!(value, Expr::Variable { .. } | Expr::TextLiteral { .. }) {
            return Ok((Vec::new(), view));
        }
        let temp = self.fresh_local_name(base, scope);
        Ok((vec![(temp.clone(), view)], temp))
    }

    fn fresh_local_name(&self, base: &str, scope: &Scopes) -> String {
        let mut name = base.to_owned();
        while scope.uses_emitted(&name) || self.uses_global_name(&name) {
            name.push('_');
        }
        name
    }

    fn bind_local(&self, scope: &mut Scopes, name: &str, local: Local) -> Result<()> {
        if matches!(self.globals.get(name), Some(Global::Constant(_))) {
            return invalid(format!(
                "binding name conflicts with module constant: {name}"
            ));
        }
        if matches!(name, "Some" | "None" | "Ok" | "Err") {
            return invalid(format!(
                "binding name conflicts with Rust prelude variant: {name}"
            ));
        }
        let mut emitted = standardized_name(name, false);
        while scope.uses_emitted(&emitted)
            || self.uses_global_name(&emitted)
            || matches!(emitted.as_str(), "Some" | "None" | "Ok" | "Err")
        {
            emitted.push('_');
        }
        scope.bind(name, local, emitted)
    }

    fn statements(
        &self,
        items: &[Stmt],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        self.statements_in(items, Following::Nothing, scope, result, depth, in_loop)
    }

    /// `statements`, for a list that `following` comes after in the same block.
    fn statements_in(
        &self,
        items: &[Stmt],
        following: Following<'_>,
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        self.enter_body(items, scope);
        let emitted = self.statement_list(items, following, scope, result, depth, in_loop);
        self.body_depth.set(self.body_depth.get() - 1);
        emitted
    }

    /// Entering the outermost statement list of a body records the names it uses and plans
    /// which of its number locals are integers.
    fn enter_body(&self, items: &[Stmt], scope: &Scopes) {
        if self.body_depth.get() == 0 {
            *self.body_names.borrow_mut() = crate::effects::used_names(items)
                .into_iter()
                .map(str::to_owned)
                .collect();
            self.plan_integers(items, scope);
        }
        self.body_depth.set(self.body_depth.get() + 1);
    }

    fn statement_list(
        &self,
        items: &[Stmt],
        following: Following<'_>,
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        let aliases = self.aliases.borrow().len();
        let emitted = self.statement_items(items, following, scope, result, depth, in_loop);
        // A tail's aliases stay bound for the statement that ends the block.
        if !matches!(following, Following::Tail(_)) {
            self.aliases.borrow_mut().truncate(aliases);
        }
        emitted
    }

    fn statement_items(
        &self,
        items: &[Stmt],
        following: Following<'_>,
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        let mut index = 0;
        let mut commented = 0;
        while index < items.len() {
            // (A statement written together with the one before it has its comments here.)
            for item in &items[commented..=index] {
                if let Some(mark) = self.comments.mark(item) {
                    self.line(depth, &mark);
                }
            }
            commented = index + 1;
            if match &items[index] {
                stmt @ Stmt::For { .. } => {
                    self.prefix_sums(stmt, scope, depth)?
                        || index > 0
                            && self.sequence_reduction(&items[index - 1], stmt, scope, depth)?
                }
                stmt @ Stmt::ForOf { .. } if index > 0 => {
                    self.byte_iteration(&items[index - 1], stmt, scope, depth)?
                }
                _ => false,
            } {
                index += 1;
                continue;
            }
            if let Stmt::Let {
                name,
                ty,
                value: Expr::ArrayLiteral { items: initial, .. },
                ..
            } = &items[index]
                && let Some(element) = ty.element()
            {
                let folded = items[index + 1..]
                    .iter()
                    .take_while(|next| {
                        matches!(next, Stmt::Push { name: target, value } if target == name && independent(value, name))
                    })
                    .count();
                if folded > 0 {
                    let mut values = initial.iter().collect::<Vec<_>>();
                    for next in &items[index + 1..=index + folded] {
                        if let Stmt::Push { value, .. } = next {
                            values.push(value);
                        }
                    }
                    let rendered = values
                        .into_iter()
                        .map(|value| {
                            self.owned_value(value, scope)?
                                .expect(element, "array element")
                        })
                        .collect::<Result<Vec<_>>>()?;
                    let mutable = pushes(&items[index + folded + 1..], name)
                        || crate::effects::assigned_names(&items[index + folded + 1..])
                            .contains(name.as_str());
                    self.bind_local(
                        scope,
                        name,
                        Local {
                            ty: *ty,
                            mutable,
                            borrowed: false,
                        },
                    )?;
                    // A local a suspending body may move into its frame is reassigned then.
                    let spills = self.spills_locals_of(*ty);
                    if spills {
                        scope.mark_spill(name);
                    }
                    let qualifier = match (mutable, spills) {
                        (_, true) => "#[allow(unused_mut)] let mut ",
                        (true, false) => "let mut ",
                        (false, false) => "let ",
                    };
                    let emitted = self.emitted_name(name, scope).to_owned();
                    self.line(
                        depth,
                        &format!(
                            "{qualifier}{emitted}: {ty} = ::std::vec![{}];",
                            rendered.join(", ")
                        ),
                    );
                    index += folded + 1;
                    continue;
                }
                if initial.is_empty()
                    && matches!(items.get(index + 1), Some(Stmt::Push { name: target, .. }) if target == name)
                {
                    self.pushes_at_once.set(true);
                }
            }
            let after = match following {
                Following::Nothing => Some(&[][..]),
                Following::Tail(after) => Some(after),
                Following::Unknown => None,
            };
            if let Some(after) = after
                && self.element_alias(&items[index], &items[index + 1..], after, scope, depth)?
            {
                index += 1;
                continue;
            }
            let held = self.held_writes(&items[index..], scope, depth)?;
            if held > 0 {
                index += held;
                continue;
            }
            if let Stmt::Let { name, ty, .. } = &items[index]
                && ty.signature().is_none()
            {
                self.unread_let
                    .set(!self.body_names.borrow().contains(name.as_str()));
                self.overwritten_let
                    .set(overwritten_before_read(name, &items[index + 1..]));
            }
            self.statement(
                &items[index],
                items.get(index + 1),
                scope,
                result,
                depth,
                in_loop,
            )?;
            index += 1;
        }
        Ok(())
    }

    /// A body whose every path ends in `return`, written with tail expressions so that the
    /// final value needs no `return` keyword.
    fn tail(&self, body: &[Stmt], scope: &mut Scopes, result: Scalar, depth: usize) -> Result<()> {
        self.enter_body(body, scope);
        let emitted = self.tail_list(body, scope, result, depth);
        self.body_depth.set(self.body_depth.get() - 1);
        emitted
    }

    fn tail_list(
        &self,
        body: &[Stmt],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
    ) -> Result<()> {
        let Some((last, prefix)) = body.split_last() else {
            return invalid("empty tail block");
        };
        let aliases = self.aliases.borrow().len();
        let emitted = self.tail_statements(prefix, last, scope, result, depth);
        self.aliases.borrow_mut().truncate(aliases);
        emitted
    }

    fn tail_statements(
        &self,
        prefix: &[Stmt],
        last: &Stmt,
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
    ) -> Result<()> {
        self.statements_in(
            prefix,
            Following::Tail(std::slice::from_ref(last)),
            scope,
            result,
            depth,
            Loop::Outside,
        )?;
        let in_callback = !self.callbacks.borrow().is_empty();
        // (A diverging expression is written by `statements`, with its comments.)
        if !matches!(last, Stmt::Expr { .. })
            && let Some(mark) = self.comments.mark(last)
        {
            self.line(depth, &mark);
        }
        match last {
            Stmt::Return { value } => {
                let tail = if in_callback {
                    self.callback_value(value, scope, result)?
                } else {
                    self.moving_out(value, scope, || {
                        self.return_expression(value, scope, result)
                    })?
                };
                if result != Scalar::unit() || tail != "()" {
                    self.line(depth, &tail);
                }
            }
            Stmt::Unreachable { message } => self.unreachable(depth, message.as_deref()),
            Stmt::Expr {
                value: Expr::Diverge { .. },
            } => self.statements(
                std::slice::from_ref(last),
                scope,
                result,
                depth,
                Loop::Outside,
            )?,
            Stmt::Throw { .. } | Stmt::Rethrow { .. } => {
                let error = match last {
                    Stmt::Throw { value } => self.thrown(value, scope)?,
                    Stmt::Rethrow { name } => self.rethrown(name, scope)?,
                    _ => unreachable!(),
                };
                if in_callback || self.catching() {
                    // The error leaves the enclosing function (or `try` block), not just the
                    // callback.
                    self.line(depth, &self.throw_statement(&error));
                } else {
                    self.line(depth, &error);
                }
            }
            Stmt::If {
                test,
                yes,
                no: Some(no),
            } => {
                if self.enum_if(test, yes, Some(no), scope, depth, &|body, scope, depth| {
                    self.tail(body, scope, result, depth + 1)
                })? {
                    return Ok(());
                }
                let condition = self
                    .expression(test, scope)?
                    .expect(Scalar::Bool, "if condition")?;
                self.open_if(depth, &condition, scope);
                for (index, branch) in [yes, no].into_iter().enumerate() {
                    if index == 1 {
                        self.line(depth, "} else {");
                    }
                    scope.enter();
                    let outcome = self.tail(branch, scope, result, depth + 1);
                    scope.exit();
                    outcome?;
                }
                self.line(depth, "}");
            }
            _ => return invalid("tail block must end in return"),
        }
        Ok(())
    }

    // A condition can bind a computed value, such as a settled rejection
    // reason. Keep the block out of the if header (blocks_in_conditions).
    fn open_if(&self, depth: usize, condition: &str, scope: &Scopes) {
        if condition.starts_with('{') {
            let name = self.fresh_local_name("__tsr_test", scope);
            self.line(depth, &format!("let {name}: bool = {condition};"));
            self.line(depth, &format!("if {name} {{"));
        } else {
            self.line(depth, &format!("if {condition} {{"));
        }
    }

    fn conditional_value(&self, test: &str, yes: &str, no: &str, parenthesize: bool) -> String {
        if test.starts_with('{') {
            let name = self.fresh_pattern_name("__tsr_test");
            format!("{{ let {name}: bool = {test}; if {name} {{ {yes} }} else {{ {no} }} }}")
        } else {
            // (`()` as the whole of an `else` is what leaving it out gives.)
            let value = if no == "()" {
                format!("if {test} {{ {yes} }}")
            } else {
                format!("if {test} {{ {yes} }} else {{ {no} }}")
            };
            if parenthesize {
                format!("({value})")
            } else {
                value
            }
        }
    }

    fn thrown(&self, value: &Expr, scope: &Scopes) -> Result<String> {
        if !(self.current_fallible.get() || self.catching()) || !self.throws {
            return invalid("throw outside a fallible function");
        }
        let error = self.error_value(value, scope)?;
        Ok(format!("::core::result::Result::Err({error})"))
    }

    fn block(
        &self,
        body: &[Stmt],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        scope.enter();
        let outcome = self.statements(body, scope, result, depth + 1, in_loop);
        scope.exit();
        outcome
    }

    fn line(&self, depth: usize, text: &str) {
        let mut output = self.output.borrow_mut();
        output.push_str(&"    ".repeat(depth));
        output.push_str(text);
        output.push('\n');
    }

    fn unreachable(&self, depth: usize, message: Option<&str>) {
        let message = message.unwrap_or(UNREACHABLE);
        self.line(depth, &format!("::core::unreachable!({message:?})"));
    }

    fn statement(
        &self,
        node: &Stmt,
        next: Option<&Stmt>,
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        let entered = self.enter_statement(node);
        let outcome = self.statement_moving(node, next, scope, result, depth, in_loop);
        self.leave_statement(entered);
        outcome
    }

    fn statement_moving(
        &self,
        node: &Stmt,
        next: Option<&Stmt>,
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        let address = node as *const Stmt as usize;
        let moved = self
            .moving
            .borrow()
            .iter()
            .find(|(statement, _)| *statement == address)
            .map(|(_, name)| name.clone());
        if let Some(moved) = moved {
            let previous = self.move_now.replace(vec![moved]);
            let outcome = self.statement_body(node, next, scope, result, depth, in_loop);
            *self.move_now.borrow_mut() = previous;
            return outcome;
        }
        self.statement_body(node, next, scope, result, depth, in_loop)
    }

    fn statement_body(
        &self,
        node: &Stmt,
        next: Option<&Stmt>,
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        match node {
            Stmt::Comment { .. } => unreachable!("reading the IR takes comments out"),
            Stmt::Let {
                name,
                ty,
                mutable,
                value,
                ..
            } if ty.signature().is_some() => {
                self.function_let(name, *ty, *mutable, value, scope, depth)?
            }
            Stmt::Let {
                name,
                ty: Scalar::Text,
                mutable: false,
                value: Expr::Unwrap { value: capture },
                ..
            } if matches!(&**capture, Expr::MatchGet { .. })
                && let Some(buffer) = self
                    .capture_buffers
                    .borrow()
                    .iter()
                    .find(|(statement, _)| *statement == node as *const Stmt as usize)
                    .map(|(_, buffer)| buffer.clone()) =>
            {
                // A capture copied into a buffer the loop reuses, read through a reference.
                self.unread_let.set(false);
                let Expr::MatchGet { input, index } = &**capture else {
                    unreachable!("matched a capture read")
                };
                let (receiver, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid("capture read requires a regex match");
                }
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty: Scalar::Text,
                        mutable: false,
                        borrowed: true,
                    },
                )?;
                let name = self.emitted_name(name, scope);
                self.line(
                    depth,
                    &format!(
                        "let {name}: &::std::vec::Vec<u16> = {{ {buffer}.clear(); {buffer}.extend_from_slice({receiver}.slice({index}).expect({UNWRAP_MESSAGE})); &{buffer} }};"
                    ),
                );
            }
            Stmt::Let {
                name,
                ty,
                value:
                    Expr::TypedWindow {
                        name: array,
                        args,
                        live,
                    },
                ..
            } => {
                let Some(kind) = ty.typed() else {
                    return invalid("a typed array window must have a typed array type");
                };
                let Some(local) = scope.get(array) else {
                    return invalid(format!("unknown typed array {array}"));
                };
                if local.ty != *ty || !local.mutable || local.borrowed {
                    return invalid(
                        "a typed array window needs an owned mutable typed array local",
                    );
                }
                if args.len() > 2 {
                    return invalid("subarray accepts at most two numeric arguments");
                }
                self.require_helpers(&["subarray_mut", "text_window", "text_integer"]);
                let args = self.numeric_arguments(args, scope)?;
                let start = args.first().map_or("0.0", String::as_str);
                let end = args
                    .get(1)
                    .map_or("::core::primitive::f64::INFINITY", String::as_str);
                let helper = self.text_module();
                let array = self.emitted_name(array, scope).to_owned();
                if *live {
                    // Each use of the view borrows its window of the array again, so the array
                    // stays usable in between.
                    self.require_helpers(&["window_span"]);
                    let start_name = self.fresh_local_name("__tsr_view_start", scope);
                    let end_name = self.fresh_local_name("__tsr_view_end", scope);
                    self.line(
                        depth,
                        &format!(
                            "let ({start_name}, {end_name}) = self::{helper}::window_bounds({array}.len(), {start}, {end});"
                        ),
                    );
                    // The bounds stay reserved while the view is in scope.
                    for bound in [&start_name, &end_name] {
                        let local = Local {
                            ty: Scalar::F64,
                            mutable: false,
                            borrowed: false,
                        };
                        scope.bind(bound, local, bound.clone())?;
                    }
                    let emitted =
                        format!("self::{helper}::span(&mut {array}, {start_name}, {end_name})");
                    let local = Local {
                        ty: *ty,
                        mutable: true,
                        borrowed: true,
                    };
                    return scope.bind(name, local, emitted);
                }
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty: *ty,
                        mutable: true,
                        borrowed: true,
                    },
                )?;
                // The bounds read the array before the window borrows it.
                let start_name = self.fresh_local_name("__tsr_start", scope);
                let end_name = self.fresh_local_name("__tsr_end", scope);
                self.line(depth, &format!("let {start_name} = {start};"));
                self.line(depth, &format!("let {end_name} = {end};"));
                let name = self.emitted_name(name, scope);
                self.line(
                    depth,
                    &format!(
                        "let {name}: &mut [{}] = self::{helper}::subarray_mut(&mut {array}[..], {start_name}, {end_name});",
                        kind.rust()
                    ),
                );
            }
            Stmt::Let {
                name,
                ty,
                mutable,
                value,
                placeholder,
            } => {
                let unread = self.unread_let.replace(false);
                // Keep the initializer's effects even when a later statement replaces its value
                // before any read.
                let overwritten = self.overwritten_let.replace(false)
                    || matches!(next, Some(Stmt::Assign { name: target, op: Assign::Set, value })
                        if target == name && !crate::effects::expression_reads(value).contains_key(name.as_str()));
                if *ty == Scalar::F64
                    && !unread
                    && let Some(line) = self.int_let(node, name, *mutable, value, scope)?
                {
                    let allow = if *mutable && overwritten {
                        "#[allow(unused_assignments)] "
                    } else {
                        ""
                    };
                    self.line(depth, &format!("{allow}{line}"));
                    return Ok(());
                }
                if matches!(*ty, Scalar::Bytes | Scalar::DataView) && *mutable {
                    return invalid("mutable byte slice bindings are not supported");
                }
                self.check_type(*ty, &mut Vec::new())?;
                // Module data never changes: a local holds a copy of it.
                let data = ty.is_collection() && self.module_data_read(value, scope);
                if ty.is_collection() && !is_fresh(value) && !data {
                    return invalid(
                        "an array local must own a fresh array; aliasing is unsupported",
                    );
                }
                let fixed = (!unread)
                    .then(|| self.fixed_array(name, *ty, value, true))
                    .flatten();
                let (declaration, expr) = if let Some(array) = fixed {
                    array
                } else {
                    let expr = if data {
                        self.owned_value(value, scope)?
                    } else if !unread && matches!(*ty, Scalar::Bytes | Scalar::DataView) {
                        self.local_byte_view(value, scope, depth)?
                    } else {
                        self.expression(value, scope)?
                    }
                    .expect(*ty, "local initializer")?;
                    (ty.to_string(), expr)
                };
                // A local nested functions borrow, which a suspending body could not move into
                // its frame: kept in a cell the frame traces.
                if !*mutable
                    && !unread
                    && !*placeholder
                    && let Some(lines) = self.frame_local(name, *ty)
                {
                    self.bind_local(
                        scope,
                        name,
                        Local {
                            ty: *ty,
                            mutable: false,
                            borrowed: true,
                        },
                    )?;
                    let cell = self.fresh_local_name("__tsr_local", scope);
                    let trace = lines
                        .iter()
                        .map(|line| format!("\n{line}"))
                        .collect::<String>();
                    let emitted = self.emitted_name(name, scope);
                    self.line(
                        depth,
                        &format!(
                            "let {cell} = __tsr_frame.local({expr}, |__tsr_v, __tsr_tracer| {{{trace}\n}});"
                        ),
                    );
                    self.line(depth, &format!("let {emitted}: &{ty} = &{cell};"));
                    return Ok(());
                }
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty: *ty,
                        mutable: *mutable,
                        borrowed: false,
                    },
                )?;
                // A value that is always `undefined` is never read: nothing is stored.
                if *ty == Scalar::unit() && expr == "()" {
                    return Ok(());
                }
                if unread {
                    self.line(depth, &format!("let _: {ty} = {expr};"));
                    return Ok(());
                }
                // A local a suspending body may move into its frame is reassigned then.
                let spills = self.spills_locals_of(*ty);
                if spills {
                    scope.mark_spill(name);
                }
                let qualifier = if *mutable || spills { "mut " } else { "" };
                let value_assigned = self.storage.value_assigned.contains(name.as_str());
                let name = self.emitted_name(name, scope);
                // A JavaScript binding starts as `undefined`, which an assignment may replace
                // before anything reads it (a hoisted `var`, or a placeholder); so may an
                // assignment used as a value.
                let allow = if spills {
                    "#[allow(unused_mut, unused_assignments)] "
                } else if *mutable
                    && (matches!(value, Expr::Undefined { .. })
                        || value_assigned
                        || *placeholder
                        || overwritten)
                {
                    "#[allow(unused_assignments)] "
                } else {
                    ""
                };
                self.line(
                    depth,
                    &format!("{allow}let {qualifier}{name}: {declaration} = {expr};"),
                );
            }
            Stmt::Assign { name, op, value } => {
                let local_name: &str = name;
                let Some(binding) = scope.get(name).filter(|binding| binding.mutable) else {
                    return invalid(format!("cannot assign to non-mutable local {name:?}"));
                };
                if let Some(local) = scope.int(name) {
                    let line = self.int_assign(node, local, scope)?;
                    if !line.is_empty() {
                        self.line(depth, &line);
                    }
                    return Ok(());
                }
                if *op == Assign::Add
                    && binding.ty == Scalar::Text
                    && let Some(lines) = self.text_append(name, value, scope)?
                {
                    let emitted = self.emitted_name(name, scope);
                    for line in lines {
                        self.line(depth, &format!("{emitted}.{line};"));
                    }
                    return Ok(());
                }
                let name = self.emitted_name(name, scope);
                if binding.ty.is_collection() {
                    // A field under construction takes its first value (or a fresh one); a
                    // collection local takes a new value whole (the frontend checks that nothing
                    // still refers to the old one).
                    if *op != Assign::Set {
                        return invalid("array and dictionary locals cannot be reassigned");
                    }
                    let expr = self
                        .owned_value(value, scope)?
                        .expect(binding.ty, "assignment")?;
                    // Through `&mut` for a collection lent to a closure.
                    let place = if binding.borrowed {
                        format!("*{name}")
                    } else {
                        name.to_owned()
                    };
                    self.line(depth, &format!("{place} = {expr};"));
                    return Ok(());
                }
                if binding.borrowed && binding.ty.defined().is_some_and(Scalar::is_collection) {
                    if *op != Assign::Set {
                        return invalid("an optional collection is only assigned whole");
                    }
                    let expr = self
                        .owned_value(value, scope)?
                        .expect(binding.ty, "assignment")?;
                    self.line(depth, &format!("*{name} = {expr};"));
                    return Ok(());
                }
                if *op == Assign::Add && binding.ty == Scalar::Text {
                    let expr = self
                        .expression(value, scope)?
                        .expect(Scalar::Text, "string append")?;
                    self.line(depth, &format!("{name}.extend({expr});"));
                    return Ok(());
                }
                if *op != Assign::Set && binding.ty != Scalar::F64 {
                    return invalid("compound arithmetic assignment requires a number");
                }
                let expr = self
                    .expression(value, scope)?
                    .expect(binding.ty, "assignment")?;
                if let Some(binary) = op.binary().filter(|binary| binary.is_bitwise()) {
                    let call = self.integer_call(binary, name, &expr);
                    self.line(depth, &format!("{name} = {call};"));
                } else if let Some(binary) = op.binary()
                    && let Expr::Binary {
                        op: inner, left, ..
                    } = integers::strip(value)
                    && binary == *inner
                    && matches!(integers::strip(left), Expr::Variable { name } if name == local_name)
                {
                    // The repeated operand in x += x + y is intentional.
                    self.line(
                        depth,
                        &format!("{name} {op} ::core::convert::identity({expr});"),
                    );
                } else if *op == Assign::Set
                    && matches!(value, Expr::Undefined { .. })
                    && !self.late_locals.borrow().contains(local_name)
                    && expr == "::core::option::Option::None"
                    && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                {
                    // `x = undefined` drops the value now (a handle it held may be the last),
                    // even when nothing reads `x` again: `take` is not a dead store to Rust.
                    self.line(depth, &format!("{name}.take();"));
                } else if let Some(operand) = (*op == Assign::Set && binding.ty == Scalar::F64)
                    .then(|| compound_operand(value, local_name, name, &expr))
                    .flatten()
                {
                    // `x = x op y` is the compound assignment (Clippy's `assign_op_pattern`).
                    self.line(depth, &format!("{name} {operand};"));
                } else {
                    // The assigned value needs no parentheses around all of it (a tuple or
                    // unit does).
                    let bare = strip_outer_parens(&expr);
                    let bare = if bare.is_empty() || has_top_level_comma(bare) {
                        &expr
                    } else {
                        bare
                    };
                    self.line(depth, &format!("{name} {op} {bare};"));
                }
            }
            Stmt::Return { value } => {
                let frame = self.callbacks.borrow().last().copied();
                let value = match frame {
                    Some(frame) if frame.void => {
                        if !matches!(value, Expr::Undefined { .. }) {
                            return invalid("a forEach callback cannot return a value");
                        }
                        None
                    }
                    Some(_) => Some(self.callback_value(value, scope, result)?),
                    None if result == Scalar::Void => {
                        if !matches!(value, Expr::Void) {
                            return invalid("a function returning nothing cannot return a value");
                        }
                        None
                    }
                    None if self.completion_region().is_some() => {
                        Some(self.return_value(value, scope, result)?)
                    }
                    None => {
                        let expr = self.moving_out(value, scope, || {
                            self.return_expression(value, scope, result)
                        })?;
                        self.line(depth, &format!("return {expr};"));
                        return Ok(());
                    }
                };
                let statement = self
                    .return_jump(value.as_deref())
                    .unwrap_or_else(|| self.direct_return(value.as_deref()));
                self.line(depth, &statement);
            }
            Stmt::Expr {
                value: value @ Expr::ArraySort { input, .. },
            } => {
                // `items.sort(...)` as a statement sorts an owned local in place.
                let Expr::Variable { name } = &**input else {
                    return invalid("only a local array can be sorted in place");
                };
                if !scope
                    .get(name)
                    .is_some_and(|local| local.mutable && !local.borrowed)
                {
                    return invalid("only an owned, mutable local array can be sorted in place");
                }
                let rust = self.expression(value, scope)?.rust;
                let emitted = self.emitted_name(name, scope);
                self.line(depth, &format!("{emitted} = {rust};"));
            }
            // A write by a key none of those its type names (see `Expr::Unwrap`).
            Stmt::Expr {
                value: value @ Expr::Unwrap { value: missing },
            } if matches!(&**missing, Expr::Undefined { .. }) => {
                let stop = self.expression(value, scope)?;
                self.line(depth, &format!("{};", stop.rust));
            }
            Stmt::Expr {
                value:
                    value @ Expr::Mutate {
                        target,
                        op: crate::ir::Mutation::Increment,
                        args,
                    },
            } => {
                let change = match self.increment(target, args, scope)? {
                    Some(change) => change,
                    None => format!("{};", self.expression(value, scope)?.rust),
                };
                self.line(depth, &change);
            }
            Stmt::Expr { value } => {
                if !matches!(
                    value,
                    Expr::Call { .. }
                        | Expr::MapChange { .. }
                        | Expr::Invoke { .. }
                        | Expr::CallFunc { .. }
                        | Expr::CellSet { .. }
                        | Expr::Mutate { .. }
                        | Expr::Bind { .. }
                        | Expr::ArrayPush { .. }
                        | Expr::ArrayPop { .. }
                        | Expr::ArraySplice { .. }
                        | Expr::ArrayToSpliced { .. }
                        | Expr::ArrayWith { .. }
                        | Expr::TypedReorderCopy { .. }
                        | Expr::Diverge { .. }
                        | Expr::Js { .. }
                        | Expr::Host { .. }
                        | Expr::Dyn {
                            op: DynOp::Set
                                | DynOp::SetAt
                                | DynOp::Delete
                                | DynOp::Push
                                | DynOp::PushMany
                                | DynOp::Pop
                                | DynOp::Shift
                                | DynOp::Unshift
                                | DynOp::Reverse
                                | DynOp::Fill
                                | DynOp::CopyWithin
                                | DynOp::Splice
                                | DynOp::Call
                                | DynOp::Parse,
                            ..
                        }
                        | Expr::RegExpCall { .. }
                        | Expr::WeakCall { .. }
                        | Expr::DateCall {
                            op: DateOp::ToIsoString
                                | DateOp::SetTime
                                | DateOp::SetUtcFullYear
                                | DateOp::SetUtcMonth
                                | DateOp::SetUtcDate
                                | DateOp::SetUtcHours
                                | DateOp::SetUtcMinutes
                                | DateOp::SetUtcSeconds
                                | DateOp::SetUtcMilliseconds
                                | DateOp::SetFullYear
                                | DateOp::SetYear
                                | DateOp::SetMonth
                                | DateOp::SetDate
                                | DateOp::SetHours
                                | DateOp::SetMinutes
                                | DateOp::SetSeconds
                                | DateOp::SetMilliseconds,
                            ..
                        }
                ) && !crate::effects::is_promise_expression(value)
                    && !matches!(
                        value,
                        Expr::GenReturn { .. }
                            | Expr::ArrayCallback {
                                op: CallbackOp::FromIterator,
                                ..
                            }
                            | Expr::YieldFrom { .. }
                            | Expr::GenNext { .. }
                            | Expr::GenTake { .. }
                            | Expr::GenResume { .. }
                            | Expr::OptionalChain { .. }
                    )
                {
                    return invalid("only calls can be statements");
                }
                let emitted = self.expression(value, scope)?;
                let rust = emitted.rust;
                // `x?.f()` for its effect: its `if let` is the statement (the block around it
                // with a trailing `;` would be an unnecessary operation).
                let chained =
                    matches!(value, Expr::OptionalChain { .. }) && emitted.ty == Scalar::Void;
                let inner = rust
                    .strip_prefix("{ ")
                    .and_then(|rest| rest.strip_suffix(" }"))
                    .filter(|inner| {
                        chained && inner.starts_with("if let ::core::option::Option::Some(")
                    });
                if let Some(inner) = inner {
                    self.line(depth, inner);
                } else {
                    self.line(depth, &format!("{rust};"));
                }
            }
            Stmt::ForEach {
                input,
                callback,
                live: true,
            } if self.expression_type(input, scope)?.map_key().is_some() => {
                if callback.accumulator.is_some() {
                    return invalid("forEach takes no accumulator");
                }
                let label = self.loop_labels.get();
                self.loop_labels.set(label + 1);
                self.live_map_loop(
                    input,
                    callback.index.as_ref(),
                    callback.element.as_ref(),
                    &callback.body,
                    scope,
                    callback.result,
                    depth,
                    &[],
                    Some(label),
                )?;
            }
            Stmt::ForEach {
                input, callback, ..
            } if {
                let ty = self.expression_type(input, scope)?;
                ty.map_key().is_some()
                    || ty == Scalar::host(crate::types::Host::UrlSearchParams)
                    || ty == Scalar::host(crate::types::Host::Headers)
                    || ty == Scalar::host(crate::types::Host::FormData)
            } =>
            {
                if callback.accumulator.is_some() {
                    return invalid("forEach takes no accumulator");
                }
                let label = self.loop_labels.get();
                self.loop_labels.set(label + 1);
                self.map_loop(
                    input,
                    callback.index.as_ref(),
                    callback.element.as_ref(),
                    &callback.body,
                    scope,
                    callback.result,
                    depth,
                    Some((label, callback.other.as_ref())),
                    &[],
                )?;
            }
            Stmt::ForEach {
                input,
                callback,
                live: false,
            } if callback.index.is_none()
                && callback.accumulator.is_none()
                && callback.other.is_none()
                && self.entry_loop(
                    input,
                    callback.element.as_deref().unwrap_or_default(),
                    &callback.body,
                    scope,
                    callback.result,
                    depth,
                    Some(self.loop_labels.get()),
                    &[],
                )? => {}
            Stmt::ForEach {
                input,
                callback,
                live,
            } => {
                let label = self.loop_labels.get();
                self.loop_labels.set(label + 1);
                let (receiver, each) = self.callback_loop(
                    input,
                    None,
                    callback,
                    scope,
                    depth,
                    label,
                    true,
                    *live,
                    |_, _| String::new(),
                )?;
                if !receiver.is_empty() {
                    self.line(depth, &receiver);
                }
                self.line(depth, &each);
            }
            // A block of its own (`if (true)`): a Rust block, so what it assigns counts as
            // assigned after it (rustc does not evaluate the condition).
            Stmt::If { test, yes, no }
                if matches!(test, Expr::Literal { value, .. } if value == "true")
                    && no.as_ref().is_none_or(|no| no.is_empty()) =>
            {
                self.line(depth, "{");
                self.release_iterated();
                self.block(yes, scope, result, depth, in_loop)?;
                self.line(depth, "}");
            }
            Stmt::If { test, yes, no }
                if self.enum_if(
                    test,
                    yes,
                    no.as_deref(),
                    scope,
                    depth,
                    &|body, scope, depth| self.block(body, scope, result, depth, in_loop),
                )? => {}
            Stmt::If { test, yes, no } => {
                let mut condition = self
                    .expression(test, scope)?
                    .expect(Scalar::Bool, "if condition")?;
                // `if (a) { if (b) { ... } }` is one `if a && b` (Clippy's collapsible_if).
                let mut yes = yes;
                while no.is_none()
                    && let [
                        Stmt::If {
                            test: inner,
                            yes: inner_yes,
                            no: None,
                        },
                    ] = yes.as_slice()
                {
                    let inner = self
                        .expression(inner, scope)?
                        .expect(Scalar::Bool, "if condition")?;
                    condition = format!("({condition}) && ({inner})");
                    yes = inner_yes;
                }
                self.open_if(depth, &condition, scope);
                // The condition's temporaries end before its branches run: they borrow nothing
                // a suspending body would move into its frame.
                self.release_iterated();
                self.block(yes, scope, result, depth, in_loop)?;
                if let Some(no) = no
                    && !no.is_empty()
                {
                    self.line(depth, "} else {");
                    self.block(no, scope, result, depth, in_loop)?;
                }
                self.line(depth, "}");
            }
            Stmt::While { test, body, labels } => {
                let condition = self
                    .expression(test, scope)?
                    .expect(Scalar::Bool, "while condition")?;
                let header = self.output.borrow().len();
                self.line(depth, &format!("while {condition} {{"));
                self.loop_body(header, depth, Loop::Plain, labels, || {
                    self.block(body, scope, result, depth, Loop::Plain)
                })?;
                self.line(depth, "}");
            }
            Stmt::For {
                init,
                test,
                update,
                body,
                labels,
            } => self.for_loop(
                init,
                test.as_ref(),
                update,
                body,
                labels,
                scope,
                result,
                depth,
            )?,
            Stmt::Labeled { label, body } => {
                self.labeled_block(label, body, scope, result, depth, in_loop)?;
            }
            Stmt::DictSet { name, key, value } => {
                let Some(binding) = scope.get(name) else {
                    return invalid(format!("unknown dictionary local {name:?}"));
                };
                let Some(element) = binding.ty.dict_value() else {
                    return invalid("keyed assignment requires a dictionary");
                };
                if !binding.mutable {
                    return invalid("keyed assignment requires a mutable owned dictionary local");
                }
                let number = self.number_key(key, scope)?;
                let key = match &number {
                    Some((number, _)) => number.clone(),
                    None => self
                        .expression(key, scope)?
                        .expect(Scalar::Text, "dictionary key")?,
                };
                let value = self
                    .owned_value(value, scope)?
                    .expect(element, "dictionary value")?;
                let name = self.emitted_name(name, scope);
                if number.is_some() {
                    self.require_helpers(&["dict_number_set"]);
                }
                let line = match number {
                    Some((_, text)) => format!("{name}.set_number({key}, {value}, {text});"),
                    None => format!("{name}.set({key}, {value});"),
                };
                self.line(depth, &line);
            }
            Stmt::DictDelete { name, key } => {
                let Some(binding) = scope.get(name) else {
                    return invalid(format!("unknown dictionary local {name:?}"));
                };
                if binding.ty.dict_value().is_none() || !binding.mutable {
                    return invalid("delete requires a mutable owned dictionary local");
                }
                let key = self.text_view(key, scope)?;
                self.require_helpers(&["dict_remove"]);
                let name = self.emitted_name(name, scope);
                self.line(depth, &format!("{name}.remove({key});"));
            }
            Stmt::Push { name, value } => {
                let Some(binding) = scope.get(name) else {
                    return invalid(format!("unknown array local {name:?}"));
                };
                let Some(element) = binding.ty.element() else {
                    return invalid("push requires an array");
                };
                if !binding.mutable {
                    return invalid("push requires a mutable owned array local");
                }
                let value = self
                    .owned_value(value, scope)?
                    .expect(element, "pushed element")?;
                let name = self.emitted_name(name, scope);
                self.line(depth, &format!("{name}.push({value});"));
            }
            Stmt::ForOf {
                name,
                mutable,
                input,
                body,
                labels,
            } if self
                .spilled_loop(name, *mutable, input, body, labels, scope, result, depth)?
                || !*mutable
                    && self
                        .entry_loop(input, name, body, scope, result, depth, None, labels)? => {}
            Stmt::ForOf {
                name,
                mutable,
                input,
                body,
                labels,
            } => {
                let split = if *mutable {
                    None
                } else {
                    self.split_items(input, name, body, scope)?
                };
                let slice = matches!(split, Some((_, true)));
                // A binding the body never reads (`for (const _ of items)`) is `_`, and the
                // elements are not copied for it.
                let unused = !*mutable && {
                    let mut effects = crate::effects::used_names(body);
                    effects.extend(crate::effects::nested_names(body));
                    !effects.contains(name.as_str())
                };
                let ty = if split.is_some() {
                    Scalar::TextArray
                } else {
                    self.expression_type(input, scope)?
                };
                let (element, items, taken) = match ty {
                    _ if let Some((items, borrowed)) = split => (Scalar::Text, items, !borrowed),
                    Scalar::Bytes => (
                        Scalar::F64,
                        format!(
                            "{}.iter().copied().map(::core::primitive::f64::from)",
                            self.render_expression(input, scope, true)?
                                .expect(Scalar::Bytes, "iterated bytes")?
                        ),
                        false,
                    ),
                    ty if ty
                        .typed()
                        .is_some_and(|kind| kind != crate::types::Typed::View) =>
                    {
                        (
                            typed_element(ty),
                            format!(
                                "{}.iter().copied(){}",
                                self.array_view(input, scope)?,
                                number_map(ty)
                            ),
                            // A bigint element is made for the step: the body owns it.
                            ty.typed().is_some_and(crate::types::Typed::is_bigint),
                        )
                    }
                    ty if !*mutable
                        && let Expr::RegexCall {
                            op: RegexOp::MatchAll,
                            regex,
                            input: searched,
                            args,
                        } = input
                        && args.is_empty()
                        && *regex < self.regexes.len()
                        && moves::only_match_reads(body, name) =>
                    {
                        // Matches only read are found one at a time, borrowing the string.
                        self.used_regexes.borrow_mut().insert(*regex);
                        let searched = self.text_view(searched, scope)?;
                        for statement in moves::copied_captures(body, name) {
                            let buffer =
                                format!("__tsr_capture_{}", self.capture_buffers.borrow().len());
                            self.line(
                                depth,
                                &format!("let mut {buffer}: ::std::vec::Vec<u16> = ::std::vec::Vec::new();"),
                            );
                            self.capture_buffers
                                .borrow_mut()
                                .push((statement as *const Stmt as usize, buffer));
                        }
                        let element = ty.element().expect("matchAll gives an array");
                        (
                            element,
                            format!("self::__tsr_regex::matches(&__TSR_REGEX_{regex}, {searched})"),
                            false,
                        )
                    }
                    ty if !*mutable
                        && matches!(input, Expr::DictKeys { .. } | Expr::DictValues { .. }) =>
                    {
                        // The list is the loop's own, and so is each element.
                        let items = self
                            .expression(input, scope)?
                            .expect(ty, "iterated array")?;
                        let element = ty.element().expect("keys and values are lists");
                        (element, items, element.is_owned())
                    }
                    ty if !*mutable
                        && ty.element().is_some_and(Scalar::is_owned)
                        && self.takes_elements(input, name, body) =>
                    {
                        // A fresh array's elements are taken out of it, for the body to keep.
                        let items = self
                            .expression(input, scope)?
                            .expect(ty, "iterated array")?;
                        let element = ty.element().expect("checked element");
                        (element, format!("({items}).into_iter()"), true)
                    }
                    ty => {
                        let Some(element) = ty.element() else {
                            return invalid("for...of requires an array or a Uint8Array");
                        };
                        // An immutable string element is borrowed from the array; uses clone it.
                        let adapter = if unused {
                            ""
                        } else if !element.is_owned() {
                            ".copied()"
                        } else if *mutable {
                            ".cloned()"
                        } else {
                            ""
                        };
                        let view = self.array_view(input, scope)?;
                        let items = match view.strip_suffix(".as_slice()") {
                            // The copy a shared array gives is iterated itself.
                            Some(copy)
                                if adapter == ".copied()"
                                    && copy.ends_with(".ref_items().clone())") =>
                            {
                                copy.to_owned()
                            }
                            _ => format!("{view}.iter(){adapter}"),
                        };
                        (element, items, false)
                    }
                };
                scope.enter();
                let outcome = (|| {
                    self.bind_local(
                        scope,
                        name,
                        Local {
                            ty: element,
                            mutable: *mutable,
                            borrowed: element.is_owned() && !*mutable && !taken,
                        },
                    )?;
                    let qualifier = if *mutable { "mut " } else { "" };
                    let source = name;
                    let name = self.emitted_name(name, scope).to_owned();
                    if slice {
                        scope.text_slices.push(name.clone());
                    }
                    if taken && let Some(last) = moves::last_use(body, source) {
                        self.moving
                            .borrow_mut()
                            .push((last as *const Stmt as usize, name.clone()));
                    }
                    let header = self.output.borrow().len();
                    let name = if unused { "_".to_owned() } else { name };
                    self.line(depth, &format!("for {qualifier}{name} in {items} {{"));
                    self.loop_body(header, depth, Loop::Plain, labels, || {
                        self.block(body, scope, result, depth, Loop::Plain)
                    })?;
                    if slice {
                        scope.text_slices.pop();
                    }
                    self.line(depth, "}");
                    Ok(())
                })();
                scope.exit();
                outcome?;
            }
            Stmt::ForOfMap {
                key,
                value,
                input,
                body,
                labels,
                live: true,
            } => self.live_map_loop(
                input,
                key.as_ref(),
                value.as_ref(),
                body,
                scope,
                result,
                depth,
                labels,
                None,
            )?,
            Stmt::ForOfMap {
                key,
                value,
                input,
                body,
                labels,
                live: false,
            } => self.map_loop(
                input,
                key.as_ref(),
                value.as_ref(),
                body,
                scope,
                result,
                depth,
                None,
                labels,
            )?,
            Stmt::Throw { value } => {
                let error = self.thrown(value, scope)?;
                self.line(depth, &self.throw_statement(&error));
            }
            Stmt::Rethrow { name } => {
                let statement = self.throw_statement(&self.rethrown(name, scope)?);
                self.line(depth, &statement);
            }
            Stmt::Try { .. } => self.try_statement(node, scope, result, depth, in_loop)?,
            Stmt::Yield { .. } | Stmt::YieldFrom { .. } | Stmt::GenStep { .. } => {
                self.generator_statement(node, scope, depth)?
            }
            Stmt::Store { target, value } => {
                let store = self.store(target, value, scope)?;
                self.line(depth, &store);
            }
            Stmt::Declare { name, ty } => {
                self.check_type(*ty, &mut Vec::new())?;
                self.late_locals.borrow_mut().insert(name.clone());
                if matches!(*ty, Scalar::Bytes | Scalar::DataView) || ty.has_function() {
                    return invalid("only values can be declared without an initializer");
                }
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty: *ty,
                        mutable: true,
                        borrowed: false,
                    },
                )?;
                let emitted = self.emitted_name(name, scope).to_owned();
                self.declared.borrow_mut().insert(emitted.clone());
                self.declares.set(true);
                if let Some(local) = self.planned_int(node) {
                    scope.mark_int(name, local);
                    self.line(depth, &format!("let mut {emitted}: {};", local.rust()));
                } else {
                    self.line(depth, &format!("let mut {emitted}: {ty};"));
                }
            }
            Stmt::TypedSet {
                name,
                index,
                op,
                value,
            }
            | Stmt::ArraySet {
                name,
                index,
                op,
                value,
            } => {
                let typed = matches!(node, Stmt::TypedSet { .. });
                let what = if typed {
                    "typed array element write"
                } else {
                    "array element write"
                };
                let (emitted, ty) = self.mutable_sequence(name, scope, what)?;
                let kind = ty.typed();
                if typed != kind.is_some() || kind == Some(crate::types::Typed::View) {
                    return invalid(format!("{what} does not match {ty}"));
                }
                let element = ty.element().unwrap_or_else(|| typed_element(ty));
                let bigint = element == Scalar::bigint() && typed;
                if op.binary().is_some() && element != Scalar::F64 && !bigint {
                    return invalid("compound element assignment requires numbers");
                }
                if let Some(kind) = kind
                    && *op == Assign::Set
                    && let Some(line) = self.int_typed_set(&emitted, kind, index, value, scope)?
                {
                    self.line(depth, &line);
                    return Ok(());
                }
                let index = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "element index")?;
                let value = self
                    .owned_value(value, scope)?
                    .expect(element, "element value")?;
                let index_name = self.fresh_local_name("__tsr_index", scope);
                let value_name = self.fresh_local_name("__tsr_value", scope);
                let mut lines = vec![format!("let {index_name} = {index};")];
                if let Some(binary) = op.binary()
                    && bigint
                {
                    // A missing element reads as `undefined`, which a bigint operator rejects
                    // with a TypeError once the right side has run.
                    let old_name = self.fresh_local_name("__tsr_old", scope);
                    self.require_helpers(&["array_at"]);
                    let function = match binary {
                        crate::ir::Binary::Add => "add",
                        crate::ir::Binary::Sub => "sub",
                        crate::ir::Binary::Mul => "mul",
                        crate::ir::Binary::Div => "div",
                        crate::ir::Binary::Rem => "rem",
                        crate::ir::Binary::BitAnd => "bit_and",
                        crate::ir::Binary::BitOr => "bit_or",
                        crate::ir::Binary::BitXor => "bit_xor",
                        crate::ir::Binary::Shl => "shl",
                        crate::ir::Binary::Shr => "shr",
                        _ => return invalid(format!("unsupported bigint operator {binary}")),
                    };
                    lines.push(format!(
                        "let {old_name} = self::{}::at(&{emitted}[..], {index_name}){};",
                        self.array_module(),
                        number_map(ty)
                    ));
                    lines.push(format!("let {value_name} = {value};"));
                    lines.push(format!(
                        "let {value_name} = match {old_name} {{ ::core::option::Option::Some({old_name}) => self::__tsr_bigint::{function}(&{old_name}, &{value_name}), ::core::option::Option::None => self::__tsr_bigint::mixed_operand() }};"
                    ));
                } else if let Some(binary) = op.binary() {
                    let old_name = self.fresh_local_name("__tsr_old", scope);
                    self.require_helpers(&["array_at"]);
                    let read = if typed {
                        format!(
                            "self::{}::at(&{emitted}[..], {index_name}){}",
                            self.array_module(),
                            number_map(ty)
                        )
                    } else {
                        format!(
                            "self::{}::at(&{emitted}[..], {index_name})",
                            self.array_module()
                        )
                    };
                    lines.push(format!(
                        "let {old_name} = {read}.unwrap_or(::core::primitive::f64::NAN);"
                    ));
                    lines.push(format!("let {value_name} = {value};"));
                    let combined = self.numeric_operation(binary, &old_name, &value_name);
                    lines.push(format!("let {value_name} = {combined};"));
                } else {
                    lines.push(format!("let {value_name} = {value};"));
                }
                let stored = match kind {
                    Some(kind) => self.typed_conversion(kind, &value_name),
                    None => value_name,
                };
                if typed {
                    self.require_helpers(&["typed_set"]);
                    lines.push(format!(
                        "self::{}::set(&mut {emitted}[..], {index_name}, {stored});",
                        self.typed_module()
                    ));
                } else {
                    self.require_helpers(&["array_set"]);
                    let borrowed = scope.get(name).is_some_and(|local| local.borrowed);
                    let target = if borrowed {
                        format!("&mut *{emitted}")
                    } else {
                        format!("&mut {emitted}")
                    };
                    lines.push(format!(
                        "self::{}::set({target}, {index_name}, {stored});",
                        self.array_module()
                    ));
                }
                self.line(depth, &format!("{{ {} }}", lines.join(" ")));
            }
            Stmt::TypedCopy {
                name,
                source,
                offset,
            } => {
                let (emitted, ty) = self.mutable_sequence(name, scope, "typed array set")?;
                let Some(kind) = ty.typed().filter(|kind| *kind != crate::types::Typed::View)
                else {
                    return invalid("set requires a typed array");
                };
                // Two distinct local slices are already disjoint. Keep snapshot
                // semantics for overlapping windows and effectful offsets.
                // A view sharing an array borrows it at each use: never alongside the array.
                let spans = |name: &str| {
                    scope
                        .emitted(name)
                        .is_some_and(|rust| rust.contains("::span("))
                };
                let borrow = matches!(source, Expr::Variable { name: input }
                    if input != name && !spans(input) && !spans(name)
                        && scope.get(input).is_some_and(|local| local.ty == ty
                        || (local.ty == Scalar::Bytes && kind == crate::types::Typed::U8)))
                    && matches!(
                        offset,
                        None | Some(Expr::Literal { .. } | Expr::Variable { .. })
                    );
                let source = self.typed_set_source(kind, ty, source, scope)?;
                let offset = match offset {
                    Some(offset) => self
                        .expression(offset, scope)?
                        .expect(Scalar::F64, "set offset")?,
                    None => "0.0".to_owned(),
                };
                let source_name = self.fresh_local_name("__tsr_source", scope);
                let offset_name = self.fresh_local_name("__tsr_offset", scope);
                self.require_helpers(&["typed_copy"]);
                let (clone, reference) = if borrow { ("", "") } else { (".to_vec()", "&") };
                let call = self.typed_copy_result(format!(
                    "self::{}::copy(&mut {emitted}[..], {reference}{source_name}, {offset_name})",
                    self.typed_module()
                ))?;
                self.line(depth, &format!(
                    "{{ let {source_name} = {source}{clone}; let {offset_name} = {offset}; {call}; }}"
                ));
            }
            Stmt::HostUpdate { op, name, args } => {
                let line = self.host_update(name, op, args, scope)?;
                self.line(depth, &line);
            }
            Stmt::TypedReorder { name, sort } => {
                let (emitted, ty) = self.mutable_sequence(name, scope, "typed array reorder")?;
                if ty
                    .typed()
                    .is_none_or(|kind| kind == crate::types::Typed::View)
                {
                    return invalid("reverse and sort require a typed array");
                }
                if *sort
                    && matches!(
                        ty.typed(),
                        Some(
                            crate::types::Typed::F16
                                | crate::types::Typed::F32
                                | crate::types::Typed::F64
                        )
                    )
                {
                    // TypedArray sort of floats: ascending, -0 before +0, every NaN last. The
                    // total order agrees except that it puts a NaN with its sign bit set first,
                    // so NaNs compare by NaN-ness before it.
                    self.line(
                        depth,
                        &format!(
                            "{emitted}[..].sort_by(|left, right| left.is_nan().cmp(&right.is_nan()).then_with(|| left.total_cmp(right)));"
                        ),
                    );
                } else {
                    // Integer elements: an unstable sort cannot be told apart from a stable one.
                    let method = if *sort { "sort_unstable" } else { "reverse" };
                    self.line(depth, &format!("{emitted}[..].{method}();"));
                }
            }
            Stmt::TypedCopyWithin { name, positions } => {
                let (emitted, ty) = self.mutable_sequence(name, scope, "typed array copyWithin")?;
                if !ty
                    .typed()
                    .is_some_and(|kind| kind != crate::types::Typed::View)
                {
                    return invalid("copyWithin requires a typed array");
                }
                let bounds = self.fresh_local_name("__tsr_bounds", scope);
                let positions = positions
                    .iter()
                    .map(|position| {
                        self.expression(position, scope)?
                            .expect(Scalar::F64, "copyWithin position")
                    })
                    .collect::<Result<Vec<_>>>()?
                    .join(", ");
                self.require_helpers(&["relative_index", "typed_copy_within"]);
                self.line(depth, &format!(
                    "{{ let {bounds} = ({positions}); self::{}::typed_copy_within(&mut {emitted}[..], {bounds}.0, {bounds}.1, {bounds}.2); }}",
                    self.int_module()
                ));
            }
            Stmt::TypedFill {
                name,
                value,
                start,
                end,
            } => {
                let (emitted, ty) = self.mutable_sequence(name, scope, "typed array fill")?;
                let Some(kind) = ty.typed().filter(|kind| *kind != crate::types::Typed::View)
                else {
                    return invalid("fill requires a typed array");
                };
                let value = self
                    .owned_value(value, scope)?
                    .expect(typed_element(ty), "fill value")?;
                let bound = |bound: &Option<Expr>, default: &str| -> Result<String> {
                    match bound {
                        Some(bound) => self
                            .expression(bound, scope)?
                            .expect(Scalar::F64, "fill bound"),
                        None => Ok(default.to_owned()),
                    }
                };
                let start = bound(start, "0.0")?;
                let end = bound(end, "::core::primitive::f64::INFINITY")?;
                let value_name = self.fresh_local_name("__tsr_value", scope);
                let start_name = self.fresh_local_name("__tsr_start", scope);
                let end_name = self.fresh_local_name("__tsr_end", scope);
                let converted = self.typed_conversion(kind, &value_name);
                self.require_helpers(&["typed_fill"]);
                self.line(
                    depth,
                    &format!(
                        "{{ let {value_name} = {value}; let {start_name} = {start}; let {end_name} = {end}; self::{}::fill(&mut {emitted}[..], {converted}, {start_name}, {end_name}); }}",
                        self.typed_module()
                    ),
                );
            }
            Stmt::DataViewWrite {
                name,
                index,
                value,
                little,
                width,
                bigint,
                float,
            } => {
                if *float && (*bigint || !matches!(width, 2 | 4 | 8))
                    || !*float && (!matches!(width, 1 | 2 | 4 | 8) || (*width == 8) != *bigint)
                {
                    return invalid(
                        "DataView writes are 8-, 16- or 32-bit numbers, 64-bit bigints or 16-, 32- or 64-bit floats",
                    );
                }
                let (emitted, ty) = self.mutable_sequence(name, scope, "DataView write")?;
                if !matches!(
                    ty.typed(),
                    Some(crate::types::Typed::U8 | crate::types::Typed::View)
                ) {
                    return invalid("DataView writes require owned bytes");
                }
                let index = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "DataView index")?;
                let value_ty = if *bigint {
                    Scalar::bigint()
                } else {
                    Scalar::F64
                };
                let value = self
                    .render_expression(value, scope, *bigint)?
                    .expect(value_ty, "DataView value")?;
                let little = self
                    .expression(little, scope)?
                    .expect(Scalar::Bool, "DataView endianness")?;
                let helper = self.data_view_module().to_owned();
                self.require_helpers(&["data_view_write"]);
                let bits = if *bigint {
                    format!("self::__tsr_bigint::to_u64(&{value})")
                } else if *float {
                    self.require_helpers(&["data_view_float_bits"]);
                    let value = if *width == 2 {
                        self.math_call("f16round", &["math_f16round"], &value)
                    } else {
                        value
                    };
                    format!("self::{helper}::float_bits::<{width}>({value})")
                } else {
                    self.require_helpers(&["data_view_bits"]);
                    format!("self::{helper}::bits({value})")
                };
                let index_name = self.fresh_local_name("__tsr_index", scope);
                let value_name = self.fresh_local_name("__tsr_value", scope);
                let little_name = self.fresh_local_name("__tsr_little", scope);
                let call = format!(
                    "self::{helper}::write::<{width}>(&mut {emitted}[..], {index_name}, {value_name}, {little_name})"
                );
                let call = self.must_propagate(&call)?;
                self.line(
                    depth,
                    &format!(
                        "{{ let {index_name} = {index}; let {value_name} = {bits}; let {little_name} = {little}; {call}; }}"
                    ),
                );
            }
            Stmt::Unreachable { message } => self.unreachable(depth, message.as_deref()),
            Stmt::BreakTo { label } => {
                let statement = self.labeled_jump(label, true)?;
                self.line(depth, &statement);
            }
            Stmt::ContinueTo { label } => {
                let statement = self.labeled_jump(label, false)?;
                self.line(depth, &statement);
            }
            Stmt::Break | Stmt::Continue => {
                let is_break = matches!(node, Stmt::Break);
                let statement = match self.loop_jump(is_break) {
                    errors::Jump::Recorded(jump) => jump,
                    errors::Jump::Loop(crossed) => {
                        errors::loop_statement(in_loop, is_break, crossed)?
                    }
                };
                self.line(depth, &statement);
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn for_loop(
        &self,
        init: &[Stmt],
        test: Option<&Expr>,
        update: &[Stmt],
        body: &[Stmt],
        labels: &[String],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
    ) -> Result<()> {
        let targeted = |is_break: bool| labels.iter().any(|label| jumps_to(body, label, is_break));
        if init
            .iter()
            .any(|statement| !matches!(statement, Stmt::Let { .. } | Stmt::Assign { .. }))
            || !update.iter().all(plain_update)
        {
            return invalid("for loop init and update must be declarations or assignments");
        }
        if let ([init], Some(test), [update]) = (init, test, update)
            && let Some((name, local, range)) =
                self.counting_range(init, test, update, body, scope)?
        {
            scope.enter();
            let outcome = (|| {
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty: Scalar::F64,
                        mutable: false,
                        borrowed: false,
                    },
                )?;
                scope.mark_int(name, local);
                let used = crate::effects::used_names(body).contains(name)
                    || crate::effects::nested_names(body).contains(name);
                let counter = if used {
                    self.emitted_name(name, scope).to_owned()
                } else {
                    "_".to_owned()
                };
                let start = self.output.borrow().len();
                self.line(depth, &format!("for {counter} in {range} {{"));
                self.loop_body(start, depth, Loop::Plain, labels, || {
                    self.block(body, scope, result, depth, Loop::Plain)
                })?;
                self.line(depth, "}");
                Ok(())
            })();
            scope.exit();
            return outcome;
        }
        self.line(depth, "{");
        scope.enter();
        let outcome = (|| {
            self.statements_in(
                init,
                Following::Unknown,
                scope,
                result,
                depth + 1,
                Loop::Outside,
            )?;
            let condition = match test {
                Some(test) => self
                    .expression(test, scope)?
                    .expect(Scalar::Bool, "for condition")?,
                None => "true".to_owned(),
            };
            let header = if test.is_some() {
                format!("while {condition} {{")
            } else if body
                .iter()
                .any(|statement| matches!(statement, Stmt::GenStep { .. }))
            {
                // A `for...of` over an iterator whose body always leaves the loop.
                "#[allow(clippy::never_loop)] loop {".to_owned()
            } else {
                "loop {".to_owned()
            };
            if update.is_empty() || !(continues(body) || targeted(false)) {
                let start = self.output.borrow().len();
                self.line(depth + 1, &header);
                self.loop_body(start, depth + 1, Loop::Plain, labels, || {
                    self.block(body, scope, result, depth + 1, Loop::Plain)
                })?;
            } else {
                let label = self.loop_labels.get();
                self.loop_labels.set(label + 1);
                let outer = if breaks(body) || targeted(true) {
                    format!("'__tsr_for_{label}: ")
                } else {
                    String::new()
                };
                self.line(depth + 1, &format!("{outer}{header}"));
                self.line(depth + 2, &format!("'__tsr_next_{label}: {{"));
                self.loop_body(0, 0, Loop::Labeled(label), labels, || {
                    self.block(body, scope, result, depth + 2, Loop::Labeled(label))
                })?;
                self.line(depth + 2, "}");
            }
            self.statements(update, scope, result, depth + 2, Loop::Outside)?;
            self.line(depth + 1, "}");
            Ok(())
        })();
        scope.exit();
        self.line(depth, "}");
        outcome
    }

    /// The pattern for the keys and the values of a dictionary that have a name, and the list of
    /// those.
    fn entry_source(
        &self,
        dict: &Expr,
        key: Option<String>,
        value: Option<String>,
        scope: &Scopes,
    ) -> Result<(String, String)> {
        let (pattern, method) = match (key, value) {
            (Some(key), Some(value)) => (format!("({key}, {value})"), "entries"),
            (None, Some(value)) => (value, "values"),
            (key, None) => (key.unwrap_or_else(|| "_".to_owned()), "keys"),
        };
        self.require_helpers(&["dict_order", "dict_keys", "dict_values", "dict_entries"]);
        let list = match dict {
            Expr::Load { target } => {
                let read = |dict: &str| format!("{dict}.{method}()");
                self.load_view(target, Vec::new(), read, scope)?.1
            }
            _ => format!("{}.{method}()", self.receiver(dict, scope)?.0),
        };
        Ok((pattern, list))
    }

    /// A loop over `Object.entries(d)` that names the key and the value of each first.
    #[allow(clippy::too_many_arguments)]
    fn entry_loop(
        &self,
        input: &Expr,
        name: &str,
        body: &[Stmt],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        callback: Option<usize>,
        labels: &[String],
    ) -> Result<bool> {
        let Expr::DictEntries { input, .. } = input else {
            return Ok(false);
        };
        let Some(value) = self.expression_type(input, scope)?.dict_value() else {
            return Ok(false);
        };
        let Some(entry) = dict_loops::named_entry(name, body, value) else {
            return Ok(false);
        };
        if let Some(label) = callback {
            self.loop_labels.set(label + 1);
        }
        self.map_loop(
            input,
            entry.key,
            entry.value,
            entry.body,
            scope,
            result,
            depth,
            callback.map(|label| (label, None)),
            labels,
        )?;
        Ok(true)
    }

    /// Map and Set borrow their entries. URLSearchParams yields owned pairs
    /// and a handle for the third forEach argument, so the list can change.
    #[allow(clippy::too_many_arguments)]
    fn map_loop(
        &self,
        input: &Expr,
        key: Option<&String>,
        value: Option<&String>,
        body: &[Stmt],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        callback: Option<(usize, Option<&String>)>,
        labels: &[String],
    ) -> Result<()> {
        let ty = self.expression_type(input, scope)?;
        let params = ty == Scalar::host(crate::types::Host::UrlSearchParams);
        let headers = ty == Scalar::host(crate::types::Host::Headers);
        let formdata = ty == Scalar::host(crate::types::Host::FormData);
        let host_pairs = params || headers || formdata;
        let dictionary = ty.dict_value();
        // (Whether each step gets a key and a value of its own.)
        let owned = host_pairs || dictionary.is_some();
        let (key_ty, value_ty) = if host_pairs {
            (Scalar::Text, Some(Scalar::Text))
        } else if dictionary.is_some() {
            (Scalar::Text, dictionary)
        } else if let Some(key_ty) = ty.map_key() {
            if ty.is_set() && callback.is_some() {
                (key_ty, Some(key_ty))
            } else {
                (key_ty, ty.map_value())
            }
        } else {
            return invalid("expected a Map, Set, Headers or URLSearchParams to iterate");
        };
        if value.is_some() && value_ty.is_none() {
            return invalid("a Set has no separate values");
        }
        if !owned
            && let Expr::Variable { name } = input
            && crate::effects::assigned_names(body).contains(name.as_str())
        {
            return invalid("a Map or Set cannot change while it is iterated");
        }
        let mut used = crate::effects::used_names(body);
        if dictionary.is_some() {
            used.extend(crate::effects::nested_names(body));
        }
        let owner = callback
            .and_then(|(_, name)| name)
            .filter(|name| used.contains(name.as_str()));
        let source = if host_pairs {
            self.expression(input, scope)?.rust
        } else if dictionary.is_some() {
            let named =
                |name: Option<&String>| name.filter(|name| used.contains(name.as_str())).cloned();
            self.entry_source(input, named(key), named(value), scope)?.1
        } else if owner.is_some() {
            self.record_borrow(input, scope)?
        } else {
            self.receiver(input, scope)?.0
        };
        let key = key.filter(|name| used.contains(name.as_str()));
        let value = value.filter(|name| used.contains(name.as_str()));
        scope.enter();
        let outcome = (|| {
            // Numbers and booleans are copied out; strings and composites stay borrowed.
            let mut pattern = |name: Option<&String>, ty: Scalar| -> Result<String> {
                let Some(name) = name else {
                    return Ok("_".to_owned());
                };
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty,
                        mutable: false,
                        borrowed: !owned && ty.is_owned(),
                    },
                )?;
                let emitted = self.emitted_name(name, scope);
                if dictionary.is_some()
                    && ty.is_owned()
                    && let Some(last) = moves::last_use(body, name)
                {
                    self.moving
                        .borrow_mut()
                        .push((last as *const Stmt as usize, emitted.to_owned()));
                }
                Ok(if owned || ty.is_owned() {
                    emitted.to_owned()
                } else {
                    format!("&{emitted}")
                })
            };
            // Evaluate a computed receiver once, even when the callback reads it.
            let source = if let Some(name) = owner.filter(|_| !host_pairs) {
                let emitted = pattern(Some(name), ty)?;
                self.line(depth, &format!("let {emitted}: &{ty} = {source};"));
                emitted
            } else {
                source
            };
            let header = match value_ty {
                Some(value_ty) if host_pairs => {
                    let key = pattern(key, key_ty)?;
                    let value = pattern(value, value_ty)?;
                    let owner = pattern(owner, ty)?;
                    let iter = if headers || formdata {
                        "entries_with_owner"
                    } else {
                        "entries"
                    };
                    format!("for ({key}, {value}, {owner}) in ({source}).{iter}() {{")
                }
                Some(value_ty) if dictionary.is_some() => match (key, value) {
                    (Some(_), Some(_)) => {
                        let key = pattern(key, key_ty)?;
                        let value = pattern(value, value_ty)?;
                        format!("for ({key}, {value}) in {source} {{")
                    }
                    (None, Some(_)) => {
                        format!("for {} in {source} {{", pattern(value, value_ty)?)
                    }
                    _ => format!("for {} in {source} {{", pattern(key, key_ty)?),
                },
                Some(_) if ty.is_set() => {
                    // Set.forEach supplies the same value as both value and key.
                    if key.is_some() && value.is_some() {
                        let key = pattern(key, key_ty)?;
                        let value = pattern(value, key_ty)?;
                        format!("for ({key}, {value}) in {source}.iter().map(|v| (v, v)) {{")
                    } else {
                        format!(
                            "for {} in {source}.iter() {{",
                            pattern(key.or(value), key_ty)?
                        )
                    }
                }
                None => format!("for {} in {source}.iter() {{", pattern(key, key_ty)?),
                Some(value_ty) => match (key, value) {
                    (_, None) => format!("for {} in {source}.keys() {{", pattern(key, key_ty)?),
                    (None, Some(_)) => {
                        format!("for {} in {source}.values() {{", pattern(value, value_ty)?)
                    }
                    (Some(_), Some(_)) => {
                        let key = pattern(key, key_ty)?;
                        let value = pattern(value, value_ty)?;
                        format!("for ({key}, {value}) in {source}.iter() {{")
                    }
                },
            };
            let start = self.output.borrow().len();
            self.line(depth, &header);
            match callback {
                None => self.loop_body(start, depth, Loop::Plain, labels, || {
                    self.statements(body, scope, result, depth + 1, Loop::Plain)
                })?,
                Some((label, _)) => {
                    let saved = self.output.replace(String::new());
                    self.callbacks
                        .borrow_mut()
                        .push(CallbackFrame { label, void: true });
                    let outcome = self.callback_frame(|| {
                        self.statements(body, scope, result, depth + 2, Loop::Outside)
                    });
                    self.callbacks.borrow_mut().pop();
                    let text = self.output.replace(saved);
                    outcome?;
                    let text = skipping(text, label);
                    if text.contains(&format!("'__tsr_cb_{label}")) {
                        self.line(depth + 1, &format!("'__tsr_cb_{label}: {{"));
                        self.output.borrow_mut().push_str(&text);
                        self.line(depth + 1, "}");
                    } else {
                        for line in text.lines() {
                            self.line(0, line.strip_prefix("    ").unwrap_or(line));
                        }
                    }
                }
            }
            self.line(depth, "}");
            Ok(())
        })();
        scope.exit();
        outcome
    }

    /// `for...of` over a shared `Map` or `Set` the body may change, or its `forEach` with a
    /// callback that may change it (`callback` is the callback's label): each step reads the
    /// next entry through a cursor, copied out under the lock, as JavaScript's iterator does
    /// (entries added during the loop are visited, deleted ones skipped).
    #[allow(clippy::too_many_arguments)]
    fn live_map_loop(
        &self,
        input: &Expr,
        key: Option<&String>,
        value: Option<&String>,
        body: &[Stmt],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        labels: &[String],
        callback: Option<usize>,
    ) -> Result<()> {
        let Expr::Load { target } = input else {
            return invalid("a live Map or Set loop reads the collection of a shared handle");
        };
        let ty = self.expression_type(input, scope)?;
        let Some(key_ty) = ty.map_key() else {
            return invalid("expected a Map or Set to iterate");
        };
        let value_ty = if ty.is_set() { None } else { ty.map_value() };
        if value.is_some() && value_ty.is_none() && callback.is_none() {
            return invalid("a Set has no separate values");
        }
        let (prelude, handle, field) = self.live_source(target, scope)?;
        let live = self.fresh_local_name("__tsr_live", scope);
        let cursor = self.fresh_local_name("__tsr_cursor", scope);
        for line in &prelude {
            self.line(depth, line);
        }
        self.line(depth, &format!("let {live} = {handle};"));
        self.line(
            depth,
            &format!("let mut {cursor} = {live}.with_mut(|o| o.mut_{field}().cursor());"),
        );
        let used = crate::effects::used_names(body);
        scope.enter();
        let outcome = (|| {
            let mut pattern = |name: Option<&String>, ty: Scalar| -> Result<String> {
                let Some(name) = name.filter(|name| used.contains(name.as_str())) else {
                    return Ok("_".to_owned());
                };
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty,
                        mutable: false,
                        borrowed: false,
                    },
                )?;
                Ok(self.emitted_name(name, scope).to_owned())
            };
            let mut copy = None;
            let bound = match value_ty {
                // `set.forEach((value, key) => ..)` passes the value twice.
                None if callback.is_some() => {
                    let element = pattern(value, key_ty)?;
                    let again = pattern(key, key_ty)?;
                    match (element.as_str(), again.as_str()) {
                        (_, "_") => element,
                        ("_", _) => again,
                        _ => {
                            let clone = if key_ty.is_owned() { ".clone()" } else { "" };
                            copy = Some(format!("let {again} = {element}{clone};"));
                            element
                        }
                    }
                }
                None => pattern(key, key_ty)?,
                Some(value_ty) => {
                    let key = pattern(key, key_ty)?;
                    let value = pattern(value, value_ty)?;
                    format!("({key}, {value})")
                }
            };
            let start = self.output.borrow().len();
            self.line(
                depth,
                &format!(
                    "while let ::core::option::Option::Some({bound}) = {live}.with(|o| o.ref_{field}().next_live(&mut {cursor})) {{"
                ),
            );
            if let Some(copy) = &copy {
                self.line(depth + 1, copy);
            }
            match callback {
                None => self.loop_body(start, depth, Loop::Plain, labels, || {
                    self.statements(body, scope, result, depth + 1, Loop::Plain)
                })?,
                Some(label) => {
                    let saved = self.output.replace(String::new());
                    self.callbacks
                        .borrow_mut()
                        .push(CallbackFrame { label, void: true });
                    let outcome = self.callback_frame(|| {
                        self.statements(body, scope, result, depth + 2, Loop::Outside)
                    });
                    self.callbacks.borrow_mut().pop();
                    let text = self.output.replace(saved);
                    outcome?;
                    let text = skipping(text, label);
                    if text.contains(&format!("'__tsr_cb_{label}")) {
                        self.line(depth + 1, &format!("'__tsr_cb_{label}: {{"));
                        self.output.borrow_mut().push_str(&text);
                        self.line(depth + 1, "}");
                    } else {
                        for line in text.lines() {
                            self.line(0, line.strip_prefix("    ").unwrap_or(line));
                        }
                    }
                }
            }
            self.line(depth, "}");
            Ok(())
        })();
        scope.exit();
        outcome
    }

    /// A key for a lookup: a borrowed slice of a string's code units, or a reference to a
    /// number or boolean.
    fn map_query(&self, key_ty: Scalar, key: &Expr, scope: &Scopes) -> Result<String> {
        let ty = self.expression_type(key, scope)?;
        if ty != key_ty {
            return invalid(format!("Map key requires {key_ty}, got {ty}"));
        }
        if key_ty == Scalar::Text {
            return self.text_view(key, scope);
        }
        Ok(format!(
            "&{}",
            self.render_expression(key, scope, true)?.rust
        ))
    }

    /// A Map key for a lookup done under a field's lock: the operands to evaluate before the
    /// lock is taken, and the query that reads them.
    fn locked_key(
        &self,
        key_ty: Scalar,
        key: &Expr,
        scope: &Scopes,
    ) -> Result<(Vec<(String, String)>, String)> {
        let ty = self.expression_type(key, scope)?;
        if ty != key_ty {
            return invalid(format!("Map key requires {key_ty}, got {ty}"));
        }
        if key_ty == Scalar::Text {
            return self.locked_text(key, "__tsr_key", scope);
        }
        let value = self.render_expression(key, scope, true)?.rust;
        let temp = self.fresh_local_name("__tsr_key", scope);
        Ok((vec![(temp.clone(), format!("&{value}"))], temp))
    }

    /// `Math.max(...numbers)`, which is a fold of the front end: `max(numbers.iter().copied())`.
    fn extremum_of(
        &self,
        input: &Expr,
        callback: &Callback,
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let (Some("__tsr_extremum"), [Stmt::Return { value }]) =
            (callback.accumulator.as_deref(), callback.body.as_slice())
        else {
            return Ok(None);
        };
        let Expr::Extremum { op, .. } = value else {
            return Ok(None);
        };
        if matches!(input, Expr::Dyn { .. })
            || self.expression_type(input, scope)?.element() != Some(Scalar::F64)
        {
            return Ok(None);
        }
        let values = if is_fresh(input) {
            let values = self.expression(input, scope)?.rust;
            values
                .strip_suffix(".collect::<::std::vec::Vec<_>>()")
                .map_or_else(|| values.clone(), str::to_owned)
        } else {
            format!("{}.iter().copied()", self.array_view(input, scope)?)
        };
        let name = match op {
            Extremum::Min => "min",
            Extremum::Max => "max",
        };
        self.require_helpers(&[name]);
        Ok(Some(format!(
            "self::{}::{name}({values})",
            self.int_module()
        )))
    }

    /// `items.map(callback)` and the other callback methods, as a block expression.
    #[inline(never)]
    fn array_callback(
        &self,
        op: CallbackOp,
        input: &Expr,
        callback: &Callback,
        initial: Option<&Expr>,
        live: bool,
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let op = &op;
        let label = self.loop_labels.get();
        self.loop_labels.set(label + 1);
        let ty = self.expression_type(input, scope)?;
        if *op == CallbackOp::FromIterator {
            if ty.yielded().is_none() {
                return invalid("Array.from needs a synchronous iterator");
            }
        } else if ty.element().is_none() {
            return invalid("array callback methods require an array");
        }
        let result = callback.result;
        let out = format!("__tsr_out_{label}");
        let needs = |expected: Scalar| {
            if result == expected {
                Ok(())
            } else {
                invalid(format!("{op:?} callback must produce {expected}"))
            }
        };
        let is_reduce = matches!(op, CallbackOp::Reduce | CallbackOp::ReduceRight);
        if is_reduce != callback.accumulator.is_some() || is_reduce != initial.is_some() {
            return invalid("reduce takes an accumulator and an initial value");
        }
        let (start, ty, each): (String, Scalar, AfterCallback) = match op {
            CallbackOp::DynMap => {
                needs(Scalar::dynamic())?;
                (
                    format!("let mut {out} = ::std::vec::Vec::new();"),
                    Scalar::dynamic(),
                    Box::new(move |value: &str, _: &str| {
                        format!("{out}.push(::core::option::Option::Some({value}));")
                    }),
                )
            }
            // A live `map` (the callback may change the shared array) leaves a hole (`None`)
            // for each index the array no longer has, as JavaScript's `HasProperty` check does.
            CallbackOp::Map if live => {
                let Some(array) = Scalar::optional(result).and_then(Scalar::array) else {
                    return invalid("map callback result cannot be stored in an array with holes");
                };
                (
                    format!("let mut {out}: {array} = ::std::vec::Vec::new();"),
                    array,
                    Box::new(move |value: &str, _: &str| {
                        format!("{out}.push(::core::option::Option::Some({value}));")
                    }),
                )
            }
            CallbackOp::MapDense if !live => {
                return invalid("a dense live map reads the array of a shared handle");
            }
            CallbackOp::Map | CallbackOp::MapDense | CallbackOp::FromIterator => {
                let Some(array) = Scalar::array(result) else {
                    return invalid("map callback result cannot be stored in an array");
                };
                (
                    format!("let mut {out}: {array} = ::std::vec::Vec::new();"),
                    array,
                    Box::new(move |value: &str, _: &str| format!("{out}.push({value});")),
                )
            }
            CallbackOp::FlatMap if result == Scalar::dynamic() => {
                let array = Scalar::array(result).expect("an array of dynamic values");
                (
                    format!("let mut {out}: {array} = ::std::vec::Vec::new();"),
                    array,
                    Box::new(move |value: &str, _: &str| {
                        format!("({value}).flatten_into(&mut {out});")
                    }),
                )
            }
            CallbackOp::FlatMap => {
                if result.element().is_none() {
                    return invalid("flatMap callback must return an array");
                }
                (
                    format!("let mut {out}: {result} = ::std::vec::Vec::new();"),
                    result,
                    Box::new(move |value: &str, _: &str| format!("{out}.extend({value});")),
                )
            }
            CallbackOp::GroupByMap => {
                let Some(map_ty) = Scalar::map(result, ty) else {
                    return invalid("Map.groupBy key or value type is unsupported");
                };
                (
                    format!("let mut {out}: {map_ty} = self::__tsr_map::Map::new();"),
                    map_ty,
                    Box::new(move |value: &str, item: &str| {
                        format!("{out}.push_group({value}, {item});")
                    }),
                )
            }
            CallbackOp::GroupByDict => {
                needs(Scalar::Text)?;
                self.require_helpers(&["dict_group"]);
                let Some(dict_ty) = Scalar::dict(ty) else {
                    return invalid("Object.groupBy value type is unsupported");
                };
                (
                    format!(
                        "let mut {out}: {dict_ty} = self::__tsr_dict::Dict::from_entries(::std::vec::Vec::new()){};",
                        self.bare_call()
                    ),
                    dict_ty,
                    Box::new(move |value: &str, item: &str| {
                        format!("{out}.push_group({value}, {item});")
                    }),
                )
            }
            CallbackOp::GroupByDictOpt => {
                needs(Scalar::Text)?;
                self.require_helpers(&["dict_group_opt"]);
                let Some(opt_ty) = Scalar::optional(ty) else {
                    return invalid("Object.groupBy optional value type is unsupported");
                };
                let Some(dict_ty) = Scalar::dict(opt_ty) else {
                    return invalid("Object.groupBy value type is unsupported");
                };
                (
                    format!(
                        "let mut {out}: {dict_ty} = self::__tsr_dict::Dict::from_entries(::std::vec::Vec::new()){};",
                        self.bare_call()
                    ),
                    dict_ty,
                    Box::new(move |value: &str, item: &str| {
                        format!("{out}.push_group_opt({value}, {item});")
                    }),
                )
            }
            CallbackOp::Filter => {
                needs(Scalar::Bool)?;
                (
                    format!("let mut {out}: {ty} = ::std::vec::Vec::new();"),
                    ty,
                    Box::new(move |value: &str, item: &str| {
                        format!("if {value} {{\n    {out}.push({item});\n}}")
                    }),
                )
            }
            CallbackOp::Some | CallbackOp::Every => {
                needs(Scalar::Bool)?;
                let every = *op == CallbackOp::Every;
                let test = if every { "!" } else { "" };
                (
                    format!("let mut {out}: bool = {every};"),
                    Scalar::Bool,
                    Box::new(move |value: &str, _: &str| {
                        format!(
                            "if {test}{value} {{\n    {out} = {};\n    break;\n}}",
                            !every
                        )
                    }),
                )
            }
            CallbackOp::Find
            | CallbackOp::FindNullable
            | CallbackOp::FindLast
            | CallbackOp::FindLastNullable => {
                needs(Scalar::Bool)?;
                let nullable =
                    matches!(op, CallbackOp::FindNullable | CallbackOp::FindLastNullable);
                if nullable && live {
                    return invalid("a live find reads removed elements as undefined");
                }
                let result = if nullable {
                    ty.element().and_then(Scalar::optional)
                } else {
                    ty.optional_element()
                };
                let Some(optional) = result else {
                    return invalid("find requires an array");
                };
                // An optional element is the result itself (a found `undefined` is `undefined`),
                // as is the element a live find reads (`undefined` once removed).
                let wrap = (!live || callback.present) && (nullable || !ty.flattens_element());
                (
                    format!("let mut {out}: {optional} = ::core::option::Option::None;"),
                    optional,
                    Box::new(move |value: &str, item: &str| {
                        let item = if wrap {
                            format!("::core::option::Option::Some({item})")
                        } else {
                            item.to_owned()
                        };
                        format!("if {value} {{\n    {out} = {item};\n    break;\n}}")
                    }),
                )
            }
            CallbackOp::FindIndex => {
                needs(Scalar::Bool)?;
                let position = format!("__tsr_position_{label}");
                (
                    format!("let mut {out}: f64 = -1.0;\nlet mut {position}: f64 = 0.0;"),
                    Scalar::F64,
                    Box::new(move |value: &str, _: &str| {
                        format!(
                            "if {value} {{\n    {out} = {position};\n    break;\n}}\n{position} += 1.0;"
                        )
                    }),
                )
            }
            CallbackOp::FindLastIndex => {
                needs(Scalar::Bool)?;
                let position = format!("__tsr_index_{label}");
                (
                    format!("let mut {out}: f64 = -1.0;"),
                    Scalar::F64,
                    Box::new(move |value: &str, _: &str| {
                        format!("if {value} {{\n    {out} = {position} as f64;\n    break;\n}}")
                    }),
                )
            }
            CallbackOp::Reduce | CallbackOp::ReduceRight => {
                let Some(initial) = initial else {
                    return invalid("reduce requires an initial value");
                };
                let initial = self
                    .owned_value(initial, scope)?
                    .expect(result, "reduce initial value")?;
                (
                    format!("let mut __tsr_acc_{label}: {result} = {initial};"),
                    result,
                    Box::new(move |value: &str, _: &str| format!("__tsr_acc_{label} = {value};")),
                )
            }
        };
        let result_name = if is_reduce {
            format!("__tsr_acc_{label}")
        } else if *op == CallbackOp::DynMap {
            format!("{}::Value::slots(__tsr_out_{label})", dynamic::MODULE)
        } else {
            format!("__tsr_out_{label}")
        };
        let (receiver, body) = self.callback_loop(
            input,
            Some(*op),
            callback,
            scope,
            1,
            label,
            false,
            live,
            each,
        )?;
        // A function takes an array or a string as a slice, which the chain does not make of it.
        let sliced = self
            .expression_type(input, scope)?
            .element()
            .is_some_and(|element| element.is_sequence() || element == Scalar::Text);
        if !live
            && let Some(chain) = iterator_chain(op, ty, result, label, &start, &body, |name| {
                let whole = || {
                    self.lent_text.iter().any(|(function, index)| {
                        *index == 0 && self.emitted_name(function, scope) == name
                    })
                };
                !scope.uses_emitted(name) && (!sliced || whole())
            })
        {
            return Ok((
                ty,
                if receiver.is_empty() {
                    chain
                } else {
                    format!("{{\n    {receiver}\n    {chain}\n}}")
                },
            ));
        }
        // (A `for` takes the list as it is.)
        let body = match input {
            Expr::DictEntries { .. } => body.replacen(".into_iter() {\n", " {\n", 1),
            _ => body,
        };
        let mut text = String::from("{\n");
        // Resolve the callback's array before evaluating a reducer's seed.
        if !receiver.is_empty() {
            text.push_str(&format!("    {receiver}\n"));
        }
        for line in start.lines() {
            text.push_str(&format!("    {line}\n"));
        }
        text.push_str(&format!("    {body}\n    {result_name}\n}}"));
        Ok((ty, text))
    }

    /// The source of `typed.set(source)`, as a slice of the target's element type.
    fn typed_set_source(
        &self,
        kind: crate::types::Typed,
        ty: Scalar,
        source: &Expr,
        scope: &Scopes,
    ) -> Result<String> {
        let source_ty = self.expression_type(source, scope)?;
        let source_view = if source_ty == Scalar::Bytes {
            self.expression(source, scope)?
                .expect(Scalar::Bytes, "set source")?
        } else {
            self.array_view(source, scope)?
        };
        let same = source_ty == ty
            || (source_ty == Scalar::Bytes && kind == crate::types::Typed::U8)
            || (source_ty == Scalar::NumberArray && kind == crate::types::Typed::F64);
        if same {
            return Ok(source_view);
        }
        if kind.is_bigint() {
            // Bigints copy only from bigints: an array of them, or the other 64-bit kind (the
            // same bits).
            let convert = if Scalar::array(Scalar::bigint()) == Some(source_ty) {
                format!("|value| {}", self.typed_conversion(kind, "value.clone()"))
            } else if source_ty
                .typed()
                .is_some_and(crate::types::Typed::is_bigint)
            {
                format!("|&value| value as {}", kind.rust())
            } else {
                return invalid(format!("set cannot copy from {source_ty}"));
            };
            return Ok(format!(
                "{source_view}.iter().map({convert}).collect::<::std::vec::Vec<{}>>().as_slice()",
                kind.rust()
            ));
        }
        let convert = if source_ty == Scalar::NumberArray {
            self.typed_conversion(kind, "value")
        } else if source_ty.typed().is_some() || source_ty == Scalar::Bytes {
            self.typed_conversion(kind, &number_of(source_ty, "value"))
        } else {
            return invalid(format!("set cannot copy from {source_ty}"));
        };
        Ok(format!(
            "{source_view}.iter().map(|&value| {convert}).collect::<::std::vec::Vec<{}>>().as_slice()",
            kind.rust()
        ))
    }

    /// `items.sort(compare?)` on an owned array: V8's TimSort with the comparator inlined (so it
    /// may throw and use the enclosing locals, and is called exactly as V8 calls it), or
    /// JavaScript's default order, which compares the elements' strings by UTF-16 code units.
    fn array_sort(
        &self,
        input: &Expr,
        callback: Option<&Callback>,
        (reverse, defined, typed): (bool, bool, bool),
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let ty = self.expression_type(input, scope)?;
        let Some(element) = ty.element() else {
            return invalid("sort requires an array");
        };
        if ty.flattens_element() && !reverse && !(defined && callback.is_some()) {
            // JavaScript sorts `undefined` elements after all others without calling the
            // comparator on them.
            return invalid("sorting optional elements is unsupported");
        }
        let label = self.loop_labels.get();
        self.loop_labels.set(label + 1);
        // A catch or finally can observe the original array after a failed sort.
        // A comparator that calls a failing function value (`sort(compare)` of a parameter
        // holding an owned function) fails too.
        let fails = callback.is_some_and(|cb| {
            crate::effects::body_fails(&cb.body, &self.fallible)
                || crate::effects::invoked_names(&cb.body).iter().any(|name| {
                    scope.get(name).is_some()
                        && self
                            .function_locals
                            .borrow()
                            .get(self.emitted_name(name, scope))
                            .is_some_and(|function| function.fallible)
                })
        });
        let preserve = fails && self.catching();
        let values = match input {
            Expr::Variable { name }
                if scope
                    .get(name)
                    .is_some_and(|local| local.mutable && !local.borrowed) =>
            {
                let name = self.emitted_name(name, scope);
                if preserve {
                    format!("{name}.clone()")
                } else {
                    format!("::core::mem::take(&mut {name})")
                }
            }
            _ => self.owned_value(input, scope)?.expect(ty, "sorted array")?,
        };
        let sorted = format!("__tsr_sorted_{label}");
        if reverse {
            if callback.is_some() {
                return invalid("reverse takes no comparator");
            }
            return Ok((
                ty,
                format!("{{ let mut {sorted}: {ty} = {values}; {sorted}.reverse(); {sorted} }}"),
            ));
        }
        let Some(callback) = callback else {
            let order = match element {
                Scalar::Text => format!("{sorted}.sort();"),
                Scalar::Bool => format!("{sorted}.sort();"),
                Scalar::F64 => {
                    self.require_helpers(&["number_text"]);
                    let module = self.int_module();
                    format!(
                        "{sorted}.sort_by_cached_key(|value| self::{module}::number_text(*value));"
                    )
                }
                _ => {
                    return invalid(
                        "sort without a comparator is supported for string, number and boolean arrays",
                    );
                }
            };
            return Ok((
                ty,
                format!("{{ let mut {sorted}: {ty} = {values}; {order} {sorted} }}"),
            ));
        };
        if callback.result != Scalar::F64
            || callback.accumulator.is_some()
            || callback.index.is_some()
        {
            return invalid("a sort comparator takes two elements and returns a number");
        }
        let used = crate::effects::used_names(&callback.body);
        let mut inner = scope.clone();
        inner.enter();
        // V8 calls the comparator as `compare(x, y)` on two elements.
        let mut names = Vec::new();
        for name in [&callback.element, &callback.other] {
            let Some(name) = name.as_ref().filter(|name| used.contains(name.as_str())) else {
                names.push("_".to_owned());
                continue;
            };
            self.bind_local(
                &mut inner,
                name,
                Local {
                    ty: element,
                    mutable: false,
                    borrowed: element.is_owned(),
                },
            )?;
            let emitted = self.emitted_name(name, &inner);
            names.push(if element.is_owned() {
                emitted.to_owned()
            } else {
                format!("&{emitted}")
            });
        }
        // TimSort calls a Rust closure. Its errors must leave the closure
        // before they can reach a catch or finally around the sort call.
        let frames = self.frames.take();
        let fallible = self.current_fallible.replace(fails);
        let saved = self.output.replace(String::new());
        self.callbacks
            .borrow_mut()
            .push(CallbackFrame { label, void: false });
        let tail = returns_in_tail(&callback.body);
        let outcome = self.callback_frame(|| {
            if tail {
                self.tail(&callback.body, &mut inner, Scalar::F64, 2)
            } else {
                self.statements(&callback.body, &mut inner, Scalar::F64, 2, Loop::Outside)
            }
        });
        self.callbacks.borrow_mut().pop();
        let body = self.output.replace(saved);
        self.current_fallible.set(fallible);
        self.frames.replace(frames);
        outcome?;
        if !tail && !self.leaves(&callback.body) {
            return invalid("every path through a callback must end in a return");
        }
        let leave = format!("break '__tsr_cb_{label} ");
        let module = self.array_module();
        let names = names.join(", ");
        let (sort, helpers): (_, &[&'static str]) = if typed {
            (
                "merge_sorted_by",
                &["array_merge_sort", "array_try_merge_sorted_by"],
            )
        } else {
            ("sorted_by", &["array_timsort", "array_try_sorted_by"])
        };
        // A comparator that may throw stops the sort with its error; the array is unchanged.
        // (One expression stands by itself.)
        let single = Some(body.trim()).filter(|only| {
            !only.is_empty()
                && !["\n", ";", "//", "/*", "'__tsr"]
                    .iter()
                    .any(|part| only.contains(part))
        });
        let text = if fails {
            self.require_helpers(helpers);
            let labeled = if body.contains(leave.trim_end()) {
                format!("'__tsr_cb_{label}: ")
            } else {
                String::new()
            };
            let error = self.error_type();
            let body = match single {
                Some(call) if call.ends_with(")?") && call.matches('?').count() == 1 => {
                    format!(" {} ", &call[..call.len() - 1])
                }
                Some(value) => format!(" ::core::result::Result::Ok({value}) "),
                None => format!("\n    ::core::result::Result::Ok({labeled}{{\n{body}    }})\n"),
            };
            self.must_propagate(&format!(
                "self::{module}::try_{sort}({values}, |{names}| -> ::core::result::Result<f64, {error}> {{{body}}})"
            ))?
        } else {
            self.require_helpers(helpers);
            self.require_helpers(&[if typed {
                "array_merge_sorted_by"
            } else {
                "array_sorted_by"
            }]);
            // (The closure is left with its value, other than one in parentheses.)
            let body = if body.contains(&format!("{leave}(")) {
                format!("'__tsr_cb_{label}: {{\n{body}}}\n")
            } else {
                body.replace(&leave, "return ")
            };
            match single {
                Some(value) => format!("self::{module}::{sort}({values}, |{names}| {value})"),
                None => format!("self::{module}::{sort}({values}, |{names}| {{\n{body}}})"),
            }
        };
        Ok((ty, text))
    }

    /// `input?.rest`: `then` evaluated with `name` bound to the defined input, else `None`.
    #[inline(never)]
    fn optional_chain(
        &self,
        input: &Expr,
        name: &str,
        then: &Expr,
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        self.chain(input, name, then, true, scope)
    }

    /// `input?.then`; `in_place` allows reading a field of an object under its lock.
    fn chain(
        &self,
        input: &Expr,
        name: &str,
        then: &Expr,
        in_place: bool,
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let input_ty = self.expression_type(input, scope)?;
        let Some(defined) = input_ty.defined() else {
            return invalid("optional chain requires an optional value");
        };
        // An owned value in a place is borrowed; anything else is matched by value.
        let place = self.place(input, scope)?;
        let callable = defined
            .signature()
            .map(|_| self.optional_function(input, scope))
            .transpose()?;
        // A field of an object tested by code that runs nothing of the program (`o.x?.length`,
        // `!!o.prefix`) is read under the object's lock instead of copied out.
        let field = match input {
            Expr::Load { target }
                if in_place
                    && place.is_none()
                    && callable.is_none()
                    && defined.is_owned()
                    && views::inert(then)
                    && !self.mentions_alias(then) =>
            {
                Some(target)
            }
            _ => None,
        };
        let borrowed = defined.is_owned() && (place.is_some() || field.is_some());
        let scrutinee = match (&place, borrowed, &callable) {
            (_, _, Some((rust, _))) => rust.clone(),
            _ if field.is_some() => "\u{1}field.as_ref()".to_owned(),
            (Some((place, _)), true, _) => format!("{place}.as_ref()"),
            (Some((place, _)), false, _) => place.clone(),
            (None, _, _) => self.expression(input, scope)?.rust,
        };
        let mut inner = scope.clone();
        inner.enter();
        self.bind_local(
            &mut inner,
            name,
            Local {
                ty: defined,
                mutable: false,
                borrowed,
            },
        )?;
        let emitted = self.emitted_name(name, &inner).to_owned();
        if let Some((_, local)) = callable {
            self.function_locals
                .borrow_mut()
                .insert(emitted.clone(), local);
        }
        // The value matched by value is given to its only read instead of cloned.
        let moves = !borrowed
            && callable.is_none()
            && crate::effects::expression_reads(then).get(name) == Some(&1)
            && !crate::effects::expression_nested(then).contains(name);
        let previous = moves.then(|| self.move_now.replace(vec![emitted.clone()]));
        // (A collection a record holds is copied out of it: `shape.text?.paragraphs`.)
        let value = if matches!(then, Expr::Field { .. }) {
            self.owned_value(then, &inner)
        } else {
            self.expression(then, &inner)
        };
        if let Some(previous) = previous {
            *self.move_now.borrow_mut() = previous;
        }
        let value = value?;
        if value.ty == Scalar::Void {
            let body = &value.rust;
            let rust = format!(
                "{{ if let ::core::option::Option::Some({emitted}) = {scrutinee} {{ {body}; }} }}"
            );
            return Ok((Scalar::Void, rust));
        }
        let (result, mut method) = if value.ty.defined().is_some() {
            (value.ty, "and_then")
        } else {
            let Some(result) = Scalar::optional(value.ty) else {
                return invalid("unsupported optional chain result");
            };
            (result, "map")
        };
        let mut body = &value.rust;
        // `and_then(|x| Some(y))` is `map(|x| y)` (clippy::bind_instead_of_map).
        let wrapped;
        if method == "and_then"
            && let Some(inner) = lints::sole_argument(body, "::core::option::Option::Some(")
        {
            wrapped = inner.to_owned();
            body = &wrapped;
            method = "map";
        }
        // A fallible operation can propagate with ? or jump to the active
        // catch block. Neither can cross an Option::map closure boundary.
        let needs_match = body.contains('?')
            || body.contains("__tsr_catch!(")
            || body.contains("break '__tsr_")
            || body.contains(".await");
        // A property that is `undefined` either way (as `match.index` of a global match's
        // strings): the input only for its effects.
        if matches!(
            then,
            Expr::Undefined {
                annotated: true,
                ..
            }
        ) {
            return Ok((
                result,
                if place.is_some() {
                    body.clone()
                } else {
                    format!("{{ let _ = {scrutinee}; {body} }}")
                },
            ));
        }
        if let Some(target) = field {
            let read = format!("({scrutinee}).{method}(|{emitted}| {body})");
            if !read.contains("with(") && !read.contains("with_mut(") && !needs_match {
                let (_, rust) = self.load_view(
                    target,
                    Vec::new(),
                    |field| read.replace("\u{1}field", field),
                    scope,
                )?;
                return Ok((result, rust));
            }
            // Not inert after all: read the field out and test the copy.
            return self.chain(input, name, then, false, scope);
        }
        // `input?.` read as a whole from a value: the value itself (`.map(|x| x.clone())`).
        if !borrowed
            && method == "map"
            && (*body == format!("{emitted}.clone()") || *body == emitted)
        {
            return Ok((result, scrutinee));
        }
        if needs_match {
            let target = self.fresh_local_name("__tsr_chain_input", scope);
            let arm = if method == "map" {
                format!("::core::option::Option::Some({body})")
            } else {
                body.clone()
            };
            return Ok((
                result,
                format!(
                    "{{ let {target} = {scrutinee}; match {target} {{ ::core::option::Option::Some({emitted}) => {arm}, ::core::option::Option::None => ::core::option::Option::None }} }}"
                ),
            ));
        }
        // `|x| f(x)` is just `f` (clippy::redundant_closure).
        let call_suffix = format!("({emitted})");
        if let Some(function) = body.strip_suffix(&call_suffix)
            && !function.is_empty()
            && (matches!(
                then,
                Expr::Union {
                    op: UnionOp::Wrap,
                    ..
                }
            ) || function
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ':'))
        {
            return Ok((result, format!("({scrutinee}).{method}({function})")));
        }
        Ok((
            result,
            format!("({scrutinee}).{method}(|{emitted}| {body})"),
        ))
    }

    /// A local the innermost enclosing closure captures: it is borrowed, never moved out.
    fn is_captured(&self, name: &str) -> bool {
        self.captured
            .borrow()
            .last()
            .is_some_and(|outer| outer.contains(name))
    }

    /// The error type of every failing function in this module.
    fn error_type(&self) -> String {
        if self.throws {
            "self::__tsr_error::Error".to_owned()
        } else if self.data_view {
            format!("self::{}::ReadError", self.data_view_module())
        } else {
            format!("self::{}::TextDecodeError", self.decode_module())
        }
    }

    /// `(A, B) -> R` of a function type (its Rust parameter forms).
    fn callable(&self, ty: Scalar) -> Result<String> {
        ty.callable(None)
            .ok_or_else(|| CompileError::InvalidIr(format!("expected a function type, got {ty}")))
    }

    /// `&mut dyn FnMut(A) -> R` for a function-typed parameter (an `Option` of it when optional).
    fn function_parameter_type(&self, ty: Scalar, fallible: bool) -> Result<String> {
        let (inner, optional) = match ty.defined() {
            Some(inner) => (inner, true),
            None => (ty, false),
        };
        let error = fallible.then(|| self.error_type());
        let Some(callable) = inner.callable(error.as_deref()) else {
            return invalid(format!("expected a function type, got {ty}"));
        };
        Ok(if optional {
            format!("::core::option::Option<&mut dyn FnMut{callable}>")
        } else {
            format!("&mut dyn FnMut{callable}")
        })
    }

    /// The function type of a module function used as a value.
    fn function_reference_type(&self, name: &str) -> Result<Scalar> {
        let Some(Global::Function { params, result }) = self.globals.get(name) else {
            return invalid(format!("unknown function: {name:?}"));
        };
        if params.iter().any(|param| param.default.is_some()) {
            return invalid("a function that has default values cannot be used as a value");
        }
        // A parameter the function changes is lent mutably through the function type.
        let params = params
            .iter()
            .map(|param| {
                if param.mutable {
                    Scalar::lent_of(param.ty)
                } else {
                    Some(param.ty)
                }
            })
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| {
                CompileError::InvalidIr(format!("function {name} cannot be used as a value"))
            })?;
        Scalar::function(params, *result).ok_or_else(|| {
            CompileError::InvalidIr(format!("function {name} cannot be used as a value"))
        })
    }

    /// `let f = |..| ..;` for a closure, or `let f: fn(..) -> R = ..;` for a function read out
    /// of module data. `mutable` when the closure changes what it captures.
    fn function_let(
        &self,
        name: &str,
        ty: Scalar,
        mutable: bool,
        value: &Expr,
        scope: &mut Scopes,
        depth: usize,
    ) -> Result<()> {
        self.check_type(ty, &mut Vec::new())?;
        let lent: HashSet<String> = {
            let borrows = self.closure_borrows.borrow();
            let mut lent = HashSet::new();
            for captured in crate::effects::expression_nested(value) {
                if scope.get(captured).is_none() {
                    continue;
                }
                let captured = self.emitted_name(captured, scope);
                lent.extend(borrows.get(captured).into_iter().flatten().cloned());
                lent.insert(captured.to_owned());
            }
            lent
        };
        let (rust, local) = match value {
            Expr::Closure { ty: own, .. } => {
                if *own != ty {
                    return invalid("closure type differs from its binding");
                }
                let fallible = self
                    .fallible_closures
                    .contains(&(std::ptr::from_ref(value) as usize));
                (
                    self.closure(value, ty, fallible, scope)?,
                    FunctionLocal {
                        kind: FunctionKind::Closure,
                        fallible,
                    },
                )
            }
            Expr::Variable { .. } | Expr::Group { .. } => {
                return invalid("a function value cannot be copied into another local");
            }
            _ => (
                // (`(f as fn(..))` needs no parentheses of its own here.)
                match self
                    .expression(value, scope)?
                    .expect(ty, "function local initializer")?
                {
                    pointer if matches!(value, Expr::FnRef { .. }) => pointer
                        .strip_prefix('(')
                        .and_then(|rest| rest.strip_suffix(')'))
                        .map_or_else(|| pointer.clone(), str::to_owned),
                    other => other,
                },
                FunctionLocal {
                    kind: FunctionKind::Pointer,
                    fallible: false,
                },
            ),
        };
        // A closure bound without `mut` changes nothing it captures: it is lent shared.
        self.bind_local(
            scope,
            name,
            Local {
                ty,
                mutable,
                borrowed: false,
            },
        )?;
        let emitted = self.emitted_name(name, scope).to_owned();
        self.function_locals
            .borrow_mut()
            .insert(emitted.clone(), local);
        self.closure_borrows
            .borrow_mut()
            .insert(emitted.clone(), lent);
        let qualifier = if mutable { "mut " } else { "" };
        let annotation = if local.kind == FunctionKind::Pointer {
            format!(": fn{}", self.callable(ty)?)
        } else {
            String::new()
        };
        self.line(
            depth,
            &format!("let {qualifier}{emitted}{annotation} = {rust};"),
        );
        Ok(())
    }

    /// A closure expression `|a: A| -> R { .. }`. Its body is lowered like a function body:
    /// `return` leaves the closure, and when `fallible` it returns `Result` (a `throw` or a
    /// failing call leaves the closure with the error).
    fn closure(
        &self,
        closure: &Expr,
        ty: Scalar,
        fallible: bool,
        scope: &Scopes,
    ) -> Result<String> {
        self.closure_with(closure, ty, fallible, scope, "")
    }

    /// A closure whose body starts with `prelude` (rebinding what an owned closure captured).
    fn closure_with(
        &self,
        closure: &Expr,
        ty: Scalar,
        fallible: bool,
        scope: &Scopes,
        prelude: &str,
    ) -> Result<String> {
        let Expr::Closure {
            ty: own,
            params,
            body,
        } = closure
        else {
            return invalid("expected a closure");
        };
        let Some((types, result)) = ty.signature() else {
            return invalid("a closure requires a function type");
        };
        if *own != ty || params.len() != types.len() {
            return invalid("closure parameters do not match its function type");
        }
        self.check_type(ty, &mut Vec::new())?;
        let void = result == Scalar::Void || result == Scalar::unit();
        let falls_through = !void && !self.leaves(body);
        if falls_through && result.defined().is_none() && result != Scalar::dynamic() {
            return invalid("missing guaranteed return in a closure");
        }
        let used = crate::effects::used_names(body);
        let mut inner = scope.clone();
        inner.enter();
        let mut signature = Vec::with_capacity(params.len());
        for (ClosureParam { name }, param_ty) in params.iter().zip(&types) {
            // A lent parameter (a local of the enclosing function the closure assigns, lent by
            // each call) is changed in place through `&mut`.
            let local = match param_ty.lent() {
                Some(lent) => Local {
                    ty: lent,
                    mutable: true,
                    borrowed: true,
                },
                None => Local {
                    ty: *param_ty,
                    mutable: false,
                    borrowed: param_ty.is_composite() || param_ty.is_class(),
                },
            };
            self.bind_local(&mut inner, name, local)?;
            let emitted = self.emitted_name(name, &inner);
            if *param_ty == Scalar::error() {
                self.caught.borrow_mut().insert(emitted.to_owned());
            }
            let underscore = if used.contains(name.as_str()) {
                ""
            } else {
                "_"
            };
            signature.push(format!("{underscore}{emitted}: {}", param_ty.parameter()));
        }
        let arrow = match (void, fallible) {
            (true, false) => String::new(),
            (_, false) => format!(" -> {result}"),
            (_, true) => format!(
                " -> ::core::result::Result<{result}, {}>",
                self.error_type()
            ),
        };
        self.captured.borrow_mut().push(
            scope
                .frames
                .iter()
                .flat_map(|frame| frame.keys().cloned())
                .collect(),
        );
        let saved_output = self.output.replace(String::new());
        let saved_callbacks = self.callbacks.replace(Vec::new());
        let saved_frames = self.frames.replace(Vec::new());
        let saved_fallible = self.current_fallible.replace(fallible);
        if !prelude.is_empty() {
            self.line(1, prelude);
        }
        let outcome = (|| {
            if void
                && fallible
                && matches!(body.last(), Some(Stmt::Throw { .. } | Stmt::Rethrow { .. }))
            {
                self.tail(body, &mut inner, result, 1)?;
            } else if void {
                self.statements(body, &mut inner, result, 1, Loop::Outside)?;
                if fallible && !self.leaves(body) {
                    self.line(1, "::core::result::Result::Ok(())");
                }
            } else if falls_through {
                self.statements(body, &mut inner, result, 1, Loop::Outside)?;
                let value = fallen_off(result);
                let none = if fallible {
                    succeeded(value)
                } else {
                    value.to_owned()
                };
                self.line(1, &none);
            } else if returns_in_tail(body) {
                self.tail(body, &mut inner, result, 1)?;
            } else {
                self.statements(body, &mut inner, result, 1, Loop::Outside)?;
            }
            Ok(())
        })();
        self.current_fallible.set(saved_fallible);
        self.callbacks.replace(saved_callbacks);
        self.frames.replace(saved_frames);
        self.captured.borrow_mut().pop();
        let text = self.output.replace(saved_output);
        outcome?;
        Ok(format!("|{}|{arrow} {{\n{text}}}", signature.join(", ")))
    }

    /// `text.replace(re, fn)`, as RegExp.prototype[@@replace] runs it: every match is found
    /// first, then the function is called for each one in order (with the match, the captures,
    /// the offset and the whole string, as many as it declares) and its result replaces it.
    fn replace_with(
        &self,
        re: &str,
        input: String,
        closure: &Expr,
        scope: &Scopes,
    ) -> Result<String> {
        let (function, ty, fallible) = self.replacement(closure, scope)?;
        let Some((types, Scalar::Text)) = ty.signature() else {
            return invalid("a replacement function returns a string");
        };
        let text = self.fresh_local_name("__tsr_text", scope);
        let caps = self.fresh_local_name("__tsr_caps", scope);
        let range = self.fresh_local_name("__tsr_range", scope);
        let replace = self.fresh_local_name("__tsr_replace", scope);
        let output = self.fresh_local_name("__tsr_output", scope);
        let copied = self.fresh_local_name("__tsr_copied", scope);
        let piece = self.fresh_local_name("__tsr_piece", scope);
        // The match, then its captures, then the offset (the only number), then the string.
        let mut offset_seen = false;
        let mut args = Vec::with_capacity(types.len());
        for (index, ty) in types.iter().enumerate() {
            args.push(match (index, *ty, offset_seen) {
                (0, Scalar::Text, _) => format!("{text}[{range}.0..{range}.1].to_vec()"),
                (_, Scalar::F64, false) => {
                    offset_seen = true;
                    format!("{range}.0 as f64")
                }
                (_, Scalar::Text, true) => format!("{text}.to_vec()"),
                (_, Scalar::OptionalText, false) => {
                    format!("self::__tsr_regex::capture(&{text}, &{caps}, {index})")
                }
                (_, Scalar::Text, false) => format!(
                    "self::__tsr_regex::capture(&{text}, &{caps}, {index}).expect(\"the capture takes part\")"
                ),
                // The compiler checked that every named group takes part when the values are
                // strings.
                (_, groups, true)
                    if Scalar::dict(Scalar::Text) == Some(groups)
                        || Scalar::dict(Scalar::OptionalText) == Some(groups) =>
                {
                    let method = if Scalar::dict(Scalar::Text) == Some(groups) {
                        "defined_groups"
                    } else {
                        "groups"
                    };
                    format!(
                        "&self::__tsr_dict::Dict::from_entries((self::__tsr_regex::Found {{ input: &{text}, caps: &{caps}, names: &{}.names }}).{method}({index}))",
                        re.trim_start_matches('&')
                    )
                }
                _ => return invalid("unsupported replacement function parameter"),
            });
        }
        let piece_value = format!("{replace}({})", args.join(", "));
        // A function that throws ends the replacement with its error.
        let piece_value = if fallible {
            self.must_propagate(&piece_value)?
        } else {
            piece_value
        };
        Ok(format!(
            "{{ let {text}: ::std::vec::Vec<u16> = {input}.to_vec(); let mut {replace} = {function}; let mut {output}: ::std::vec::Vec<u16> = ::std::vec::Vec::with_capacity({text}.len()); let mut {copied} = 0usize; for {caps} in self::__tsr_regex::found({re}, &{text}) {{ let {range} = {caps}[0].expect(\"a match has a range\"); let {piece} = {piece_value}; if {range}.0 >= {copied} {{ {output}.extend_from_slice(&{text}[{copied}..{range}.0]); {output}.extend({piece}); {copied} = {range}.1; }} }} {output}.extend_from_slice(&{text}[{copied}.min({text}.len())..]); {output} }}"
        ))
    }

    fn replace_text_with(
        &self,
        all: bool,
        input: String,
        pattern: String,
        closure: &Expr,
        scope: &Scopes,
    ) -> Result<String> {
        let (function, ty, fallible) = self.replacement(closure, scope)?;
        let Some((types, Scalar::Text)) = ty.signature() else {
            return invalid("a replacement function returns a string");
        };
        let text = self.fresh_local_name("__tsr_text", scope);
        let needle = self.fresh_local_name("__tsr_needle", scope);
        let range = self.fresh_local_name("__tsr_range", scope);
        let replace = self.fresh_local_name("__tsr_replace", scope);
        let output = self.fresh_local_name("__tsr_output", scope);
        let copied = self.fresh_local_name("__tsr_copied", scope);
        let piece = self.fresh_local_name("__tsr_piece", scope);
        let mut args = Vec::with_capacity(types.len());
        for (index, ty) in types.iter().enumerate() {
            args.push(match (index, *ty) {
                (0, Scalar::Text) => format!("{text}[{range}.0..{range}.1].to_vec()"),
                (1, Scalar::F64) => format!("{range}.0 as f64"),
                (2, Scalar::Text) => format!("{text}.to_vec()"),
                _ => return invalid("unsupported replacement function parameter"),
            });
        }
        let piece_value = format!("{replace}({})", args.join(", "));
        let piece_value = if fallible {
            self.must_propagate(&piece_value)?
        } else {
            piece_value
        };
        self.require_helpers(&["find_positions", "find_units", "text_vec"]);
        let module = self.text_module();
        Ok(format!(
            "{{ let {text}: ::std::vec::Vec<u16> = {input}.to_vec(); let {needle}: ::std::vec::Vec<u16> = {pattern}.to_vec(); let mut {replace} = {function}; let mut {output}: ::std::vec::Vec<u16> = ::std::vec::Vec::with_capacity({text}.len()); let mut {copied} = 0usize; for {range} in self::{module}::find_positions(&{text}, &{needle}, {all}) {{ let {piece} = {piece_value}; {output}.extend_from_slice(&{text}[{copied}..{range}.0]); {output}.extend({piece}); {copied} = {range}.1; }} {output}.extend_from_slice(&{text}[{copied}.min({text}.len())..]); {output} }}"
        ))
    }

    /// A replacement function of `replace`: a closure, or a function value by name (a local
    /// closure borrowed mutably, a function parameter reborrowed, a function pointer), with
    /// its type and whether it can throw (it returns a `Result`).
    fn replacement(&self, closure: &Expr, scope: &Scopes) -> Result<(String, Scalar, bool)> {
        match closure {
            Expr::Closure { ty, .. } => {
                let fallible = self
                    .fallible_closures
                    .contains(&(std::ptr::from_ref(closure) as usize));
                Ok((self.closure(closure, *ty, fallible, scope)?, *ty, fallible))
            }
            Expr::Variable { name } => {
                let Some(local) = scope.get(name) else {
                    return invalid("a replacement function must be a function value");
                };
                let emitted = self.emitted_name(name, scope).to_owned();
                let Some(function) = self.function_locals.borrow().get(&emitted).copied() else {
                    return invalid("a replacement function must be a function value");
                };
                let rust = match function.kind {
                    // A closure bound without `mut` changes nothing it captures: lent shared.
                    FunctionKind::Closure if !local.mutable => format!("&mut &{emitted}"),
                    FunctionKind::Closure => format!("&mut {emitted}"),
                    FunctionKind::Parameter => format!("&mut *{emitted}"),
                    FunctionKind::Pointer => emitted,
                };
                Ok((rust, local.ty, function.fallible))
            }
            Expr::FnRef { name } => {
                let ty = self.expression_type(closure, scope)?;
                let rust = self
                    .expression(closure, scope)?
                    .expect(ty, "replacement function")?;
                Ok((rust, ty, self.fallible.contains(name.as_str())))
            }
            _ => invalid("a replacement function must be a function value"),
        }
    }

    /// `|a: A| Ok(callee(a))`: a function value that cannot fail, where one that can is expected.
    fn failing_wrapper(&self, callee: &str, ty: Scalar, scope: &Scopes) -> Result<String> {
        let Some((params, result)) = ty.signature() else {
            return invalid("expected a function type");
        };
        let names = (0..params.len())
            .map(|index| self.fresh_local_name(&format!("__tsr_arg{index}"), scope))
            .collect::<Vec<_>>();
        let signature = names
            .iter()
            .zip(&params)
            .map(|(name, param)| format!("{name}: {}", param.parameter()))
            .collect::<Vec<_>>()
            .join(", ");
        let call = format!("{callee}({})", names.join(", "));
        let error = self.error_type();
        Ok(if result == Scalar::Void {
            format!(
                "|{signature}| -> ::core::result::Result<(), {error}> {{ {call}; ::core::result::Result::Ok(()) }}"
            )
        } else {
            format!(
                "|{signature}| -> ::core::result::Result<{result}, {error}> {{ ::core::result::Result::Ok({call}) }}"
            )
        })
    }

    /// An argument for a function-typed parameter (`ty`, perhaps optional), which takes
    /// `&mut dyn FnMut`, returning `Result` when `fallible`.
    fn function_argument(
        &self,
        arg: &Expr,
        ty: Scalar,
        fallible: bool,
        scope: &Scopes,
    ) -> Result<String> {
        let mut bare = arg;
        while let Expr::Group { value } = bare {
            bare = value;
        }
        if let Some(inner) = ty.defined() {
            return match bare {
                Expr::Lend { value } => self.lent_function(value, ty, fallible, scope),
                Expr::Undefined { .. } => Ok("::core::option::Option::None".to_owned()),
                Expr::Some { value } => Ok(format!(
                    "::core::option::Option::Some({})",
                    self.function_argument(value, inner, fallible, scope)?
                )),
                _ => {
                    let (rust, function) = self.optional_function(bare, scope)?;
                    if self.expression_type(bare, scope)? != ty || function.fallible != fallible {
                        return invalid("incompatible optional function argument");
                    }
                    if function.kind == FunctionKind::Parameter {
                        let kept = self.function_parameter_type(inner, fallible)?;
                        Ok(format!("{rust}.map(|f| f as {kept})"))
                    } else {
                        // Take a snapshot of the function pointer before later arguments
                        // run, then lend the copy for the duration of the call.
                        Ok(format!(
                            "{{ {rust} }}.as_mut().map(|f| f as {})",
                            inner.parameter()
                        ))
                    }
                }
            };
        }
        if ty.signature().is_none() {
            return invalid(format!("expected a function type, got {ty}"));
        }
        if let Expr::Lend { value } = bare {
            return self.lent_function(value, ty, fallible, scope);
        }
        match bare {
            Expr::Closure { ty: own, .. } => {
                if *own != ty {
                    return invalid(format!(
                        "closure of type {own} passed where {ty} is expected"
                    ));
                }
                Ok(format!("&mut {}", self.closure(bare, ty, fallible, scope)?))
            }
            Expr::FnRef { name } => {
                let own = self.function_reference_type(name)?;
                if own != ty {
                    return invalid(format!(
                        "function {name} does not match the parameter type {ty}"
                    ));
                }
                let emitted = &self.emitted_globals[name.as_str()];
                match (self.fallible.contains(name.as_str()), fallible) {
                    (false, true) => Ok(format!(
                        "&mut {}",
                        self.failing_wrapper(emitted, ty, scope)?
                    )),
                    (true, false) => invalid("a function that can throw is passed where it cannot"),
                    _ => Ok(format!("&mut {emitted}")),
                }
            }
            _ => {
                let (callee, own, own_fallible) = self.callee(bare, scope)?;
                if own != ty {
                    return invalid(format!(
                        "function value of type {own} passed where {ty} is expected"
                    ));
                }
                let local = crate::effects::function_value_name(bare)
                    .filter(|name| scope.get(name).is_some())
                    .and_then(|name| {
                        let emitted = self.emitted_name(name, scope);
                        self.function_locals.borrow().get(emitted).copied()
                    });
                // A closure bound without `mut` changes nothing it captures: lent shared.
                let shared = local.is_some_and(|local| local.kind == FunctionKind::Closure)
                    && crate::effects::function_value_name(bare)
                        .and_then(|name| scope.get(name))
                        .is_some_and(|local| !local.mutable);
                match (own_fallible, fallible) {
                    (true, false) => {
                        invalid("a function value that can throw is passed where it cannot")
                    }
                    (false, true)
                        if local.is_some_and(|local| local.kind == FunctionKind::Parameter) =>
                    {
                        Ok(format!(
                            "&mut {}",
                            self.failing_wrapper(&callee, ty, scope)?
                        ))
                    }
                    (false, true) => {
                        // Borrow a local closure (or copy a `fn` pointer) once, outside the wrapper.
                        let held = self.fresh_local_name("__tsr_function", scope);
                        let borrow = match local {
                            Some(_) if shared => "&",
                            Some(_) => "&mut ",
                            None => "",
                        };
                        Ok(format!(
                            "&mut {{ let {held} = {borrow}{callee}; move {} }}",
                            self.failing_wrapper(&held, ty, scope)?
                        ))
                    }
                    // A function-typed parameter is passed on with an implicit reborrow.
                    _ if local.is_some_and(|local| local.kind == FunctionKind::Parameter) => {
                        Ok(callee)
                    }
                    _ if shared => Ok(format!("&mut &{callee}")),
                    _ if local.is_some() => Ok(format!("&mut {callee}")),
                    _ => Ok(format!("&mut ({callee})")),
                }
            }
        }
    }

    /// An owned function value (`func<..>`) made from a closure or a module function. A closure
    /// owns copies of the locals it captures (cells share theirs; borrowed parameters are
    /// copied and borrowed again inside) and always returns `Result`.
    fn func_value(
        &self,
        ty: Scalar,
        value: &Expr,
        identity: Option<&str>,
        scope: &Scopes,
    ) -> Result<String> {
        let Some((params, result)) = ty.func_signature() else {
            return invalid("expected an owned function type");
        };
        let Some(borrowed) = Scalar::function(params.clone(), result) else {
            return invalid("an owned function type must have a plain signature");
        };
        self.check_type(ty, &mut Vec::new())?;
        let error = self.error_type();
        match value {
            Expr::Closure { ty: own, body, .. } => {
                if *own != borrowed {
                    return invalid(format!("closure of type {own} stored as {ty}"));
                }
                let mut captured: Vec<&str> = crate::effects::used_names(body)
                    .into_iter()
                    .filter(|name| scope.get(name).is_some())
                    .collect();
                captured.sort_unstable();
                let mut outside = String::new();
                let identity = if let Some(name) = identity {
                    if !captured.contains(&name)
                        || scope.get(name).is_none_or(|v| {
                            v.ty.func_signature().is_none() && v.ty != Scalar::dynamic()
                        })
                    {
                        return invalid("a signature adapter must capture its source function");
                    }
                    let source = self.emitted_name(name, scope);
                    let address = if scope.get(name).is_some_and(|v| v.ty == Scalar::dynamic()) {
                        " as usize"
                    } else {
                        ""
                    };
                    write!(
                        outside,
                        "let __tsr_identity = {source}.identity(){address}; "
                    )
                    .expect("writing to a String cannot fail");
                    "__tsr_identity"
                } else {
                    "0"
                };
                let mut inside = String::new();
                // Captured values holding objects live in an environment object the collector
                // traces through the function value (see `classes::Environments`).
                let mut kept = Vec::new();
                for name in &captured {
                    let local = scope.get(name).expect("captured local");
                    if self.traced_capture(local.ty) {
                        kept.push((
                            self.emitted_name(name, scope).to_owned(),
                            local.ty,
                            local.borrowed,
                        ));
                    }
                }
                let environment = if kept.is_empty() {
                    None
                } else {
                    Some(self.environment(&kept))
                };
                if let Some((setup, read)) = &environment {
                    outside.push_str(setup);
                    inside.push_str(read);
                }
                for name in captured {
                    let local = scope.get(name).expect("captured local");
                    let emitted = self.emitted_name(name, scope).to_owned();
                    if self.function_locals.borrow().contains_key(&emitted) {
                        return invalid(format!(
                            "an owned function value cannot capture the borrowed function value {name}"
                        ));
                    }
                    if environment.is_some() && self.traced_capture(local.ty) {
                        continue;
                    }
                    // A byte view (`&[u8]`) is a borrowed slice even when not marked borrowed: the
                    // function value owns a copy of the bytes it reads, as it does an array's.
                    if local.borrowed || matches!(local.ty, Scalar::Bytes | Scalar::DataView) {
                        write!(
                            outside,
                            "let {emitted} = ::std::borrow::ToOwned::to_owned({emitted}); "
                        )
                        .expect("writing to a String cannot fail");
                        // Only slice-backed values (`&[u8]`, `&[u16]`, `&[T]`) deref after
                        // `ToOwned`; another borrowed string is a `&Vec<u16>`, as an element is.
                        let deref = if matches!(local.ty, Scalar::Bytes | Scalar::DataView)
                            || local.ty.element().is_some()
                            || scope.text_slices.contains(&emitted)
                        {
                            "*"
                        } else {
                            ""
                        };
                        write!(inside, "let {emitted} = &{deref}{emitted}; ")
                            .expect("writing to a String cannot fail");
                    } else if local.ty.is_owned() {
                        write!(outside, "let {emitted} = {emitted}.clone(); ")
                            .expect("writing to a String cannot fail");
                    }
                }
                let closure = self.closure_with(value, borrowed, true, scope, inside.trim_end())?;
                let mut closure = format!("move {closure}");
                if let Some((body, run)) = self.host_call(&closure, &params) {
                    outside.push_str(&body);
                    closure = format!("move {run}");
                }
                let held = if environment.is_some() {
                    "__tsr_environment.env()"
                } else {
                    "::core::default::Default::default()"
                };
                Ok(format!(
                    "{{ {outside}{ty} {{ 0: ::std::sync::Arc::new({closure}), 1: {held}, 2: {identity} }} }}"
                ))
            }
            Expr::FnRef { name } => {
                let own = self.function_reference_type(name)?;
                if own != borrowed {
                    return invalid(format!("function {name} stored as {ty}"));
                }
                let emitted = &self.emitted_globals[name.as_str()];
                let names = (0..params.len())
                    .map(|index| format!("__tsr_arg{index}"))
                    .collect::<Vec<_>>();
                let signature = names
                    .iter()
                    .zip(&params)
                    .map(|(name, param)| format!("{name}: {}", param.parameter()))
                    .collect::<Vec<_>>()
                    .join(", ");
                let call = format!("{emitted}({})", names.join(", "));
                let body = match (
                    self.fallible.contains(name.as_str()),
                    result == Scalar::Void,
                ) {
                    (true, _) => call,
                    (false, true) => format!("{{ {call}; ::core::result::Result::Ok(()) }}"),
                    (false, false) => format!("::core::result::Result::Ok({call})"),
                };
                let body = if self.host_runs(emitted) {
                    if body == format!("{emitted}()") {
                        format!("{}{emitted})", self.run_sync())
                    } else {
                        format!("{}|| {body})", self.run_sync())
                    }
                } else {
                    body
                };
                let identity = self.function_identity(name);
                Ok(format!(
                    "<{ty}>::module(::std::sync::Arc::new(|{signature}| -> ::core::result::Result<{result}, {error}> {{ {body} }}), {identity})"
                ))
            }
            _ => invalid("an owned function value is made from a closure or a module function"),
        }
    }

    /// How Node.js runs the entry module's code (see `__tsr_async::Entry`).
    fn entry(&self) -> &'static str {
        if self.commonjs { "Task" } else { "PromiseJob" }
    }

    /// The start of a call running a body in the event loop, unless it runs already.
    fn run_sync(&self) -> String {
        format!(
            "self::__tsr_async::run_sync_in(self::__tsr_async::Entry::{}, ",
            self.entry()
        )
    }

    /// Whether the code of a function value may leave work for the event loop when the host
    /// calls it.
    fn host_runs(&self, code: &str) -> bool {
        self.loops
            .as_ref()
            .is_some_and(|loops| loops.lends_functions && loops.starts_work(code))
    }

    /// A function value the host can hold whose `closure` may leave work for the event loop: a
    /// statement binding the closure, and a closure running that one in the loop.
    fn host_call(&self, closure: &str, params: &[Scalar]) -> Option<(String, String)> {
        if !self.host_runs(closure) {
            return None;
        }
        let names: Vec<String> = (0..params.len())
            .map(|index| format!("__tsr_arg{index}"))
            .collect();
        let signature: Vec<String> = names
            .iter()
            .zip(params)
            .map(|(name, param)| format!("{name}: {}", param.parameter()))
            .collect();
        let body = event_loop::BODY;
        let run = self.run_sync();
        // (Whether Clippy wants a closure without parameters passed itself depends on what it
        // captures.)
        let call = if names.is_empty() {
            format!(
                "{{ #[allow(clippy::redundant_closure, clippy::let_unit_value)] let __tsr_value = {run}|| {body}()); __tsr_value }}"
            )
        } else {
            format!("{run}|| {body}({}))", names.join(", "))
        };
        Some((
            format!("let {body} = {closure}; "),
            format!("|{}| {call}", signature.join(", ")),
        ))
    }

    /// The identity of a module function used as a value.
    fn function_identity(&self, name: &str) -> usize {
        let mut known = self.function_identities.borrow_mut();
        if let Some(index) = known.iter().position(|one| one == name) {
            return index + 1;
        }
        known.push(name.to_owned());
        known.len()
    }

    /// An owned function value lent to a function-typed parameter (`&mut dyn FnMut`) for one
    /// call: a closure calling it, which can fail.
    fn lent_function(
        &self,
        value: &Expr,
        ty: Scalar,
        fallible: bool,
        scope: &Scopes,
    ) -> Result<String> {
        let rendered = self.expression(value, scope)?;
        let optional = ty.defined().is_some();
        let signature = if optional {
            rendered.ty.defined().and_then(Scalar::func_signature)
        } else {
            rendered.ty.func_signature()
        };
        let Some((params, result)) = signature else {
            return invalid("only an owned function value can be lent");
        };
        let inner = ty.defined().unwrap_or(ty);
        if Scalar::function(params.clone(), result) != Some(inner) {
            return invalid(format!("{} lent where {ty} is expected", rendered.ty));
        }
        if !fallible {
            return invalid("an owned function value is lent where errors cannot propagate");
        }
        let held = self.fresh_local_name("__tsr_function", scope);
        let names = (0..params.len())
            .map(|index| self.fresh_local_name(&format!("__tsr_arg{index}"), scope))
            .collect::<Vec<_>>();
        let signature = names
            .iter()
            .zip(&params)
            .map(|(name, param)| format!("{name}: {}", param.parameter()))
            .collect::<Vec<_>>()
            .join(", ");
        if optional {
            let call = inner.callable(Some(&self.error_type())).expect("function");
            return Ok(format!(
                "({}).map(|{held}| move |{signature}| {{ let {held} = &{held}; ({held}.0)({}) }}).as_mut().map(|f| f as &mut dyn FnMut{call})",
                rendered.rust,
                names.join(", ")
            ));
        }
        Ok(format!(
            "&mut {{ let {held} = {}; move |{signature}| {{ let {held} = &{held}; ({held}.0)({}) }} }}",
            rendered.rust,
            names.join(", ")
        ))
    }

    /// The Rust of a shared cell (a local, without copying the handle) and the type it holds.
    fn cell_handle(&self, cell: &Expr, scope: &Scopes) -> Result<(String, Scalar)> {
        if let Expr::Variable { name } = cell
            && let Some(local) = scope.get(name)
            && let Some(value) = local.ty.cell_value()
        {
            return Ok((self.emitted_name(name, scope).to_owned(), value));
        }
        let rendered = self.render_expression(cell, scope, true)?;
        let Some(value) = rendered.ty.cell_value() else {
            return invalid(format!("{} is not a cell", rendered.ty));
        };
        Ok((rendered.rust, value))
    }

    /// A function value being called: its Rust, its function type, and whether it can fail.
    fn callee(&self, callee: &Expr, scope: &Scopes) -> Result<(String, Scalar, bool)> {
        match callee {
            Expr::Group { value } => self.callee(value, scope),
            Expr::Variable { name } if scope.get(name).is_some() => {
                let local = scope.get(name).expect("checked local");
                let emitted = self.emitted_name(name, scope).to_owned();
                let Some(function) = self.function_locals.borrow().get(&emitted).copied() else {
                    return invalid(format!("local binding is not callable: {name}"));
                };
                if local.ty.signature().is_none() {
                    return invalid(format!("local binding is not callable: {name}"));
                }
                Ok((emitted, local.ty, function.fallible))
            }
            Expr::Unwrap { value } if matches!(&**value, Expr::Variable { .. }) => {
                let (rust, local) = self.optional_function(value, scope)?;
                let ty = self.expression_type(value, scope)?;
                let defined = ty.defined().expect("optional function");
                Ok((
                    format!("{rust}.expect({UNWRAP_MESSAGE})"),
                    defined,
                    local.fallible,
                ))
            }
            _ => {
                let value = self.render_expression(callee, scope, true)?;
                if value.ty.signature().is_none() {
                    return invalid(format!("{} is not callable", value.ty));
                }
                Ok((value.rust, value.ty, false))
            }
        }
    }

    /// An optional function value as an `Option` that can be called through without moving
    /// it: a parameter is reborrowed, a `fn` pointer is copied.
    fn optional_function(&self, input: &Expr, scope: &Scopes) -> Result<(String, FunctionLocal)> {
        if let Expr::Variable { name } = input
            && let Some(local) = scope.get(name)
            && local.ty.defined().and_then(Scalar::signature).is_some()
        {
            let emitted = self.emitted_name(name, scope).to_owned();
            let function = self.function_locals.borrow().get(&emitted).copied();
            return Ok(match function {
                Some(function) if function.kind == FunctionKind::Parameter => {
                    (format!("{emitted}.as_deref_mut()"), function)
                }
                _ => (
                    emitted,
                    FunctionLocal {
                        kind: FunctionKind::Pointer,
                        fallible: false,
                    },
                ),
            });
        }
        let value = self.render_expression(input, scope, true)?;
        if value.ty.defined().and_then(Scalar::signature).is_none() {
            return invalid("expected an optional function value");
        }
        Ok((
            value.rust,
            FunctionLocal {
                kind: FunctionKind::Pointer,
                fallible: false,
            },
        ))
    }

    /// An argument for a parameter of a function value, passed as a function parameter is.
    fn value_argument(&self, arg: &Expr, ty: Scalar, scope: &Scopes) -> Result<String> {
        if let Some(inner) = ty.lent() {
            // Lent to the function value, which changes it in place.
            let Expr::Variable { name } = arg else {
                return invalid("a changed argument must be a local");
            };
            let Some(local) = scope
                .get(name)
                .filter(|local| local.ty == inner && local.mutable)
            else {
                return invalid(
                    "a changed argument must be a mutable local of the parameter's type",
                );
            };
            let emitted = self.emitted_name(name, scope);
            return Ok(if local.borrowed {
                format!("&mut *{emitted}")
            } else {
                format!("&mut {emitted}")
            });
        }
        if ty.record_name().is_some()
            || ty.dict_value().is_some()
            || ty.map_key().is_some()
            || ty.is_class()
        {
            if self.expression_type(arg, scope)? != ty {
                return invalid(format!("call argument requires {ty}"));
            }
            return self.record_borrow(arg, scope);
        }
        // Arrays and typed arrays are lent as slices.
        if ty.element().is_some() || ty.typed().is_some() {
            if self.expression_type(arg, scope)? != ty {
                return invalid(format!("call argument requires {ty}"));
            }
            return self.array_view(arg, scope);
        }
        self.expression(arg, scope)?.expect(ty, "call argument")
    }

    /// The value a callback's `return` yields: like a function result, but never wrapped in
    /// `Ok` (a failing call inside propagates out of the enclosing function with `?`).
    fn callback_value(&self, value: &Expr, scope: &Scopes, result: Scalar) -> Result<String> {
        let mut bare = value;
        while let Expr::Group { value } = bare {
            bare = value;
        }
        if result.is_collection() {
            return match bare {
                Expr::Variable { name }
                    if scope
                        .get(name)
                        .is_some_and(|local| local.ty == result && !local.borrowed)
                        && !self.is_captured(name) =>
                {
                    Ok(self.emitted_name(name, scope).to_owned())
                }
                _ if is_fresh(bare) || matches!(bare, Expr::Move { .. }) => self
                    .expression(bare, scope)?
                    .expect(result, "callback result"),
                // A field of a record or module data: arrays inside values never change in
                // place, so a copy is indistinguishable from the shared array.
                Expr::Field { .. } => self
                    .owned_value(bare, scope)?
                    .expect(result, "callback result"),
                _ => invalid("a callback's array result must be a fresh array or an owned local"),
            };
        }
        self.owned_value(bare, scope)?
            .expect(result, "callback result")
    }

    /// An optional receiver binding followed by a `for` loop with the callback's body in a labeled
    /// block. `each(value, element)` gives the statements run with the callback's value (bound
    /// as `value`) and the element (an owned copy expression), inside the loop.
    #[allow(clippy::too_many_arguments)]
    fn callback_loop(
        &self,
        input: &Expr,
        op: Option<CallbackOp>,
        callback: &Callback,
        scope: &Scopes,
        depth: usize,
        label: usize,
        void: bool,
        live_handle: bool,
        each: impl FnOnce(&str, &str) -> String,
    ) -> Result<(String, String)> {
        let ty = self.expression_type(input, scope)?;
        let mapping = op == Some(CallbackOp::FromIterator);
        let Some(element) = (if mapping { ty.yielded() } else { ty.element() }) else {
            return invalid("array callback methods require an array");
        };
        // A live find reads each element when its turn comes: `undefined` once removed.
        let live_find = live_handle
            && !callback.present
            && matches!(
                op,
                Some(
                    CallbackOp::Find
                        | CallbackOp::FindIndex
                        | CallbackOp::FindLast
                        | CallbackOp::FindLastIndex
                )
            );
        let element = if live_find {
            if ty.flattens_element() {
                return invalid("a live find over optional elements is unsupported");
            }
            let Some(optional) = Scalar::optional(element) else {
                return invalid("a live find needs an element type that can be undefined");
            };
            optional
        } else {
            element
        };
        // `items.forEach((x, i) => { items[i] = ... })`: the callback changes the local array it
        // iterates, so the loop reads it in place (see below) instead of borrowing it.
        let in_place = op.is_none()
            && void
            && !live_handle
            && callback.other.is_none()
            && matches!(input, Expr::Variable { name } if writes_array(&callback.body, name));
        if let Expr::Variable { name } = input
            && !in_place
            && pushes(&callback.body, name)
        {
            return invalid("a callback cannot change the array it iterates");
        }
        // `Object.entries(d).map(([k, v]) => ..)` takes the key and the value of each.
        let entry = match (input, &callback.element) {
            (Expr::DictEntries { input: held, .. }, Some(element))
                if op == Some(CallbackOp::Map)
                    && callback.index.is_none()
                    && callback.accumulator.is_none()
                    && callback.other.is_none() =>
            {
                match self.expression_type(held, scope)?.dict_value() {
                    Some(value_ty) => dict_loops::named_entry(element, &callback.body, value_ty)
                        .map(|entry| (&**held, entry, value_ty)),
                    None => None,
                }
            }
            _ => None,
        };
        let (statements, element_name) = match &entry {
            Some((_, entry, _)) => (entry.body, None),
            None => (callback.body.as_slice(), callback.element.as_ref()),
        };
        let mut used = crate::effects::used_names(statements);
        let mut inner = scope.clone();
        inner.enter();
        let pair = match entry {
            Some((held, entry, value_ty)) => {
                used.extend(crate::effects::nested_names(statements));
                let mut bind = |name: Option<&String>, ty: Scalar| -> Result<Option<String>> {
                    let Some(name) = name.filter(|name| used.contains(name.as_str())) else {
                        return Ok(None);
                    };
                    self.bind_local(
                        &mut inner,
                        name,
                        Local {
                            ty,
                            mutable: false,
                            borrowed: false,
                        },
                    )?;
                    Ok(Some(self.emitted_name(name, &inner).to_owned()))
                };
                let (key, value) = (bind(entry.key, Scalar::Text)?, bind(entry.value, value_ty)?);
                Some(self.entry_source(held, key, value, scope)?)
            }
            None => None,
        };
        // A shared array the callback may change: its handle, evaluated once before the loop.
        let live_source = if live_handle {
            let Expr::Load { target } = input else {
                return invalid("a live array callback reads the array of a shared handle");
            };
            Some(self.live_source(target, scope)?)
        } else {
            None
        };
        // A view of a shared buffer the callback may write: each element read when its turn
        // comes (see `live_view`).
        let view_live = self.live_view(input, scope, label)?;
        let live = live_handle
            || view_live.is_some()
            || matches!(
                input,
                Expr::Dyn {
                    op: DynOp::Snapshot,
                    ..
                }
            );
        let owner = if let Some(name) = &callback.other
            && used.contains(name.as_str())
        {
            if mapping || live {
                return invalid("this callback has no array argument");
            }
            self.bind_local(
                &mut inner,
                name,
                Local {
                    ty,
                    mutable: false,
                    borrowed: true,
                },
            )?;
            Some(self.emitted_name(name, &inner).to_owned())
        } else if matches!(op, Some(CallbackOp::Reduce | CallbackOp::ReduceRight))
            && !live
            && !matches!(input, Expr::Variable { .. })
        {
            // Evaluation order also matters when the reducer ignores its fourth argument.
            Some(format!("__tsr_source_{label}"))
        } else {
            None
        };
        let receiver = if let Some((receiver, _)) = &view_live {
            receiver.clone()
        } else if let Some((prelude, handle, _)) = &live_source {
            let mut lines = prelude.clone();
            lines.push(format!("let __tsr_live_{label} = {handle};"));
            lines.join(" ")
        } else if let Some(name) = &owner
            && (is_fresh(input)
                // A computed value (an element of a field's array of arrays) is a temporary.
                || !matches!(input, Expr::Variable { .. })
                    && self.place(input, scope)?.is_none()
                    && self.selected_data(input, scope)?.is_none())
        {
            let source = self.expression(input, scope)?.rust;
            let values = format!("__tsr_values_{label}");
            format!("let {values}: {ty} = {source}; let {name} = {values}.as_slice();")
        } else if let Some(name) = &owner {
            let source = self.array_view(input, scope)?;
            format!("let {name}: &[_] = {source};")
        } else {
            String::new()
        };
        let mut item = format!("__tsr_item_{label}");
        let position = format!("__tsr_index_{label}");
        let mut prologue = Vec::new();
        if let Some(name) = element_name
            && used.contains(name.as_str())
        {
            self.bind_local(
                &mut inner,
                name,
                Local {
                    ty: element,
                    mutable: false,
                    borrowed: element.is_owned(),
                },
            )?;
            let emitted = self.emitted_name(name, &inner);
            if live || in_place || mapping {
                prologue.push(format!("let {emitted} = {item};"));
            } else {
                // The loop's own variable is the callback's parameter.
                item = emitted.to_owned();
            }
        }
        // Copied elements are numbers or booleans; the others are borrowed from the array.
        let element_value = if element.is_owned() {
            format!("{item}.clone()")
        } else {
            item.clone()
        };
        if let Some(name) = &callback.index
            && used.contains(name.as_str())
        {
            self.bind_local(
                &mut inner,
                name,
                Local {
                    ty: Scalar::F64,
                    mutable: false,
                    borrowed: false,
                },
            )?;
            let emitted = self.emitted_name(name, &inner);
            prologue.push(format!("let {emitted}: f64 = {position} as f64;"));
        }
        if let Some(name) = &callback.accumulator {
            self.bind_local(
                &mut inner,
                name,
                Local {
                    ty: callback.result,
                    mutable: true,
                    borrowed: false,
                },
            )?;
            let emitted = self.emitted_name(name, &inner);
            let qualifier = if crate::effects::assigned_names(statements).contains(name.as_str()) {
                "mut "
            } else {
                ""
            };
            prologue.push(format!(
                "let {qualifier}{emitted}: {} = __tsr_acc_{label};",
                callback.result
            ));
        }
        let saved = self.output.replace(String::new());
        self.callbacks
            .borrow_mut()
            .push(CallbackFrame { label, void });
        // A body ending in `return` is written with tail expressions, like a function body.
        let tail = !void && returns_in_tail(statements);
        let outcome = self.callback_frame(|| {
            if tail {
                self.tail(statements, &mut inner, callback.result, depth + 3)
            } else {
                self.statements(
                    statements,
                    &mut inner,
                    callback.result,
                    depth + 3,
                    Loop::Outside,
                )
            }
        });
        self.callbacks.borrow_mut().pop();
        let body = self.output.replace(saved);
        outcome?;
        let pad = "    ".repeat(depth + 1);
        let pad2 = "    ".repeat(depth + 2);
        let (pattern, iterator) = if live_source.is_some() {
            (item.clone(), String::new())
        } else if let Some((_, elements)) = &view_live {
            // Each element is a new value: an owned one (a bigint) is lent as the others are.
            if element.is_owned() {
                let value = format!("{item}_value");
                prologue.insert(0, format!("let {item} = &{value};"));
                (value, elements.clone())
            } else {
                (item.clone(), elements.clone())
            }
        } else if let Some((pattern, source)) = pair {
            (pattern, format!("{source}.into_iter()"))
        } else if mapping {
            let source = self.expression(input, scope)?.rust;
            let step = format!("__tsr_step_{label}");
            let value = self.must_propagate(&step)?;
            let borrow = if element.is_owned() { "&" } else { "" };
            prologue.insert(0, format!("let {item} = {borrow}{value};"));
            (step, format!("({source}).map_steps()"))
        } else {
            let pattern = if element.is_owned() {
                item.clone()
            } else {
                format!("&{item}")
            };
            let view = match owner {
                Some(name) => name,
                None => self.array_view(input, scope)?,
            };
            // (A `Vec` lends its elements itself. Clippy asks for an array in place of `vec!`.)
            let view = match view.strip_suffix(".as_slice()") {
                Some(array)
                    if is_path(array)
                        || array.ends_with(')')
                            && !array.ends_with(".iter()")
                            && !array.starts_with(['(', '{']) =>
                {
                    array.to_owned()
                }
                _ => view,
            };
            (pattern, format!("{view}.iter()"))
        };
        let reverse = matches!(
            op,
            Some(
                CallbackOp::FindLast
                    | CallbackOp::FindLastNullable
                    | CallbackOp::FindLastIndex
                    | CallbackOp::ReduceRight
            )
        );
        let need_index = callback
            .index
            .as_ref()
            .is_some_and(|name| used.contains(name.as_str()))
            || matches!(op, Some(CallbackOp::FindLastIndex));
        let (enumerate, iterator) = if need_index {
            (
                format!("({position}, {pattern})"),
                if reverse {
                    format!("{iterator}.enumerate().rev()")
                } else {
                    format!("{iterator}.enumerate()")
                },
            )
        } else if reverse {
            (pattern, format!("{iterator}.rev()"))
        } else {
            (pattern, iterator)
        };
        let value = format!("__tsr_value_{label}");
        let body = if void { skipping(body, label) } else { body };
        // The label is only written when an early `return` leaves the block through it.
        let labeled = if body.contains(&format!("'__tsr_cb_{label}")) {
            format!("'__tsr_cb_{label}: ")
        } else {
            String::new()
        };
        let block = if void && labeled.is_empty() && !body.trim().is_empty() {
            let lines: Vec<&str> = body
                .lines()
                .map(|line| line.strip_prefix("    ").unwrap_or(line))
                .collect();
            lines.join("\n").trim_start().to_owned()
        } else if void {
            format!("{labeled}{{\n{body}{pad2}}}")
        } else if tail || self.leaves(statements) {
            // (A comment of its own goes before the `let`.)
            let (notes, single) = body
                .trim()
                .rsplit_once('\n')
                .map_or(("", body.trim()), |(notes, last)| (notes, last.trim()));
            let plain = labeled.is_empty()
                && !single.is_empty()
                && notes.lines().all(crate::comments::is_mark)
                && !crate::comments::is_mark(single)
                && ![";", "//", "/*"].iter().any(|part| single.contains(part));
            if plain {
                let notes: String = notes
                    .lines()
                    .map(|note| format!("{}\n{pad2}", note.trim()))
                    .collect();
                format!("{notes}let {value}: {} = {single};", callback.result)
            } else {
                format!(
                    "let {value}: {} = {labeled}{{\n{body}{pad2}}};",
                    callback.result
                )
            }
        } else {
            return invalid("every path through a callback must end in a return");
        };
        let mut text = format!("for {enumerate} in {iterator} {{\n");
        // The elements of a dynamic array, read in place: its length once, then each element
        // when its turn comes (a callback may change the array), as JavaScript's array methods
        // do. `forEach`, `filter`, `some` and the others skip holes; `find` reads them as
        // `undefined`; `map` (whose static result has no holes) panics on one.
        if let Expr::Dyn {
            op: DynOp::Snapshot,
            args,
            ..
        } = input
            && let [array] = args.as_slice()
        {
            let live = format!("__tsr_live_{label}");
            let slot = format!("__tsr_slot_{label}");
            let array = self
                .expression(array, scope)?
                .expect(Scalar::dynamic(), "dynamic array")?;
            let read = match op {
                Some(
                    CallbackOp::Find
                    | CallbackOp::FindIndex
                    | CallbackOp::FindLast
                    | CallbackOp::FindLastIndex,
                ) => {
                    format!("let {slot} = {live}.element({position});")
                }
                Some(CallbackOp::Map) => format!("let {slot} = {live}.mapped({position});"),
                Some(CallbackOp::DynMap) => format!(
                    "let ::core::option::Option::Some({slot}) = {live}.visit({position}) else {{ __tsr_out_{label}.push(::core::option::Option::None); continue; }};"
                ),
                _ => format!(
                    "let ::core::option::Option::Some({slot}) = {live}.visit({position}) else {{ continue; }};"
                ),
            };
            let range = if reverse {
                format!("(0..{live}.walk_length()).rev()")
            } else {
                format!("0..{live}.walk_length()")
            };
            text = format!(
                "let {live} = {array};\n{pad}for {position} in {range} {{\n{pad2}{read}\n{pad2}let {item} = &{slot};\n"
            );
        }
        // The elements of a shared array the callback may change, read in place: the length
        // once, then each element when its turn comes, skipping indices the array no longer
        // has, as JavaScript's array methods do.
        if let Some((_, _, field)) = &live_source {
            let live = format!("__tsr_live_{label}");
            let slot = format!("__tsr_slot_{label}");
            let length = format!("__tsr_length_{label}");
            let range = if reverse {
                format!("(0..{length}).rev()")
            } else {
                format!("0..{length}")
            };
            let element_ref = if element.is_owned() {
                format!("&{slot}")
            } else {
                slot.clone()
            };
            let read = if live_find {
                format!("let {slot} = {live}.with(|o| o.ref_{field}().get({position}).cloned());")
            } else if op == Some(CallbackOp::Map) {
                format!(
                    "let ::core::option::Option::Some({slot}) = {live}.with(|o| o.ref_{field}().get({position}).cloned()) else {{ __tsr_out_{label}.push(::core::option::Option::None); continue; }};"
                )
            } else if callback.present {
                format!(
                    "let ::core::option::Option::Some({slot}) = {live}.with(|o| o.ref_{field}().get({position}).cloned()) else {{ ::core::panic!(\"the callback of a find method removed elements of the array it reads: JavaScript would pass it undefined, which it does not take\"); }};"
                )
            } else if op == Some(CallbackOp::MapDense) {
                format!(
                    "let ::core::option::Option::Some({slot}) = {live}.with(|o| o.ref_{field}().get({position}).cloned()) else {{ ::core::panic!(\"the callback of map removed elements of the array it reads: JavaScript would leave holes in the result, which this program cannot hold\"); }};"
                )
            } else {
                format!(
                    "let ::core::option::Option::Some({slot}) = {live}.with(|o| o.ref_{field}().get({position}).cloned()) else {{ continue; }};"
                )
            };
            text = format!(
                "let {length} = {live}.with(|o| o.ref_{field}().len());\n{pad}for {position} in {range} {{\n{pad2}{read}\n{pad2}let {item} = {element_ref};\n"
            );
        }
        // A local array the callback changes, read in place: its length once, then each element
        // when its turn comes, skipping indices the array no longer has, as `forEach` does.
        if in_place {
            let view = self.array_view(input, scope)?;
            let length = format!("__tsr_length_{label}");
            let read = if element.is_owned() {
                let value = format!("{item}_value");
                format!(
                    "let ::core::option::Option::Some({value}) = {view}.get({position}).cloned() else {{ continue; }};\n{pad2}let {item} = &{value};"
                )
            } else {
                format!(
                    "let ::core::option::Option::Some(&{item}) = {view}.get({position}) else {{ continue; }};"
                )
            };
            text = format!(
                "let {length} = {view}.len();\n{pad}for {position} in 0..{length} {{\n{pad2}{read}\n"
            );
        }
        for line in &prologue {
            for part in line.lines() {
                text.push_str(&format!("{pad2}{part}\n"));
            }
        }
        text.push_str(&format!("{pad2}{block}\n"));
        let after = each(&value, &element_value);
        for line in after.lines() {
            text.push_str(&format!("{pad2}{line}\n"));
        }
        text.push_str(&format!("{pad}}}"));
        Ok((receiver, text))
    }

    /// A `Date` operation of `native/src/date.rs`.
    fn date_call(
        &self,
        op: DateOp,
        args: &[Expr],
        format: Option<&crate::ir::DateFormat>,
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        use DateOp as D;
        let locale = matches!(
            op,
            D::ToLocaleString
                | D::ToLocaleDateString
                | D::ToLocaleTimeString
                | D::FormatToParts
                | D::NewFormatter
                | D::FormatRange
                | D::FormatRangeToParts
        );
        if !locale && format.is_some() {
            return invalid("only Date locale methods accept a format");
        }
        let numbers = |args: &[Expr]| -> Result<String> {
            Ok(args
                .iter()
                .map(|arg| {
                    self.expression(arg, scope)?
                        .expect(Scalar::F64, "Date argument")
                })
                .collect::<Result<Vec<_>>>()?
                .join(", "))
        };
        let arity = match op {
            D::Now | D::New | D::NewFormatter => 0..=0,
            D::Utc => 0..=7,
            D::NewLocal => 2..=7,
            D::GetYear
            | D::GetFullYear
            | D::GetMonth
            | D::GetDate
            | D::GetDay
            | D::GetHours
            | D::GetMinutes
            | D::GetSeconds
            | D::GetMilliseconds
            | D::GetTimezoneOffset
            | D::ToString
            | D::ToTimeString
            | D::ToDateString => 1..=1,
            D::SetDate | D::SetYear => 2..=2,
            D::SetFullYear | D::SetMinutes => 2..=4,
            D::SetMonth | D::SetSeconds => 2..=3,
            D::SetHours => 2..=5,
            D::SetMilliseconds => 2..=2,
            D::Parse | D::NewTime | D::NewCopy | D::NewCopyInitial | D::NewParse => 1..=1,
            D::GetTime
            | D::GetUtcFullYear
            | D::GetUtcMonth
            | D::GetUtcDate
            | D::GetUtcDay
            | D::GetUtcHours
            | D::GetUtcMinutes
            | D::GetUtcSeconds
            | D::GetUtcMilliseconds
            | D::ToIsoString
            | D::ToUtcString
            | D::ToLocaleString
            | D::ToLocaleDateString
            | D::ToLocaleTimeString
            | D::FormatToParts => 1..=1,
            D::FormatRange | D::FormatRangeToParts => 2..=2,
            D::ToJson => 1..=2,
            D::SetTime | D::SetUtcDate | D::SetUtcMilliseconds => 2..=2,
            D::SetUtcFullYear | D::SetUtcMinutes => 2..=4,
            D::SetUtcMonth | D::SetUtcSeconds => 2..=3,
            D::SetUtcHours => 2..=5,
        };
        // A zone given at run time follows the operation's arguments.
        let runtime_zone = format.is_some_and(|f| matches!(f.zone, crate::ir::DateZone::Runtime));
        if runtime_zone && args.is_empty()
            || !arity.contains(&(args.len() - usize::from(runtime_zone)))
        {
            return invalid(format!(
                "wrong number of arguments for Date operation {op:?}"
            ));
        }
        let module = "self::__tsr_date";
        const LOCAL: &str = "self::__tsr_host_localtime";
        Ok(match op {
            D::Now => (Scalar::F64, format!("{module}::now()")),
            D::Utc => (Scalar::F64, format!("{module}::utc(&[{}])", numbers(args)?)),
            D::Parse | D::NewParse => {
                let text = self.text_view(&args[0], scope)?;
                let parsed = format!("{module}::parse({text}, {LOCAL}::utc)");
                if op == D::NewParse {
                    (Scalar::date(), format!("{module}::Date::new({parsed})"))
                } else {
                    (Scalar::F64, parsed)
                }
            }
            D::New => (Scalar::date(), format!("{module}::Date::current()")),
            D::ToLocaleString
            | D::ToLocaleDateString
            | D::ToLocaleTimeString
            | D::FormatToParts
            | D::NewFormatter
            | D::FormatRange
            | D::FormatRangeToParts => {
                use crate::ir::{CalendarKind, DatePart as P, DateRangePart as R, DateZone};
                let date_time = |arg: &Expr| -> Result<String> {
                    let (receiver, ty) = self.receiver(arg, scope)?;
                    if ty != Scalar::date() {
                        return invalid(format!("Date operation {op:?} needs a Date, got {ty}"));
                    }
                    Ok(format!("{receiver}.time()"))
                };
                // A formatter value formats the time its function is given.
                let time = if op == D::NewFormatter {
                    "time".to_owned()
                } else {
                    date_time(&args[0])?
                };
                let Some(format) = format.filter(|f| !f.parts.is_empty()) else {
                    return invalid("Date locale methods require format parts");
                };
                let digits = format.digits.map_or_else(
                    || format!("{module}::LATIN_DIGITS"),
                    |digits| format!("&{digits:?}"),
                );
                let mut months = 12;
                let calendar = if let Some(calendar) = &format.calendar {
                    let eras = &calendar.eras;
                    months = match calendar.kind {
                        CalendarKind::Alexandrian => 13,
                        CalendarKind::Hebrew => 25,
                        _ => 12,
                    };
                    if eras.is_empty() || eras.windows(2).any(|pair| pair[0].0 >= pair[1].0) {
                        return invalid("Date calendar needs an ordered list of eras");
                    }
                    format!(
                        "::core::option::Option::Some(&{module}::Calendar {{ kind: {module}::CalendarKind::{:?}, eras: &{eras:?}, negative: {:?}, first: {:?}, overflow: {:?}, gematria: {}, week: {:?} }})",
                        calendar.kind,
                        calendar.negative,
                        calendar.first,
                        calendar.overflow,
                        calendar.gematria,
                        calendar.week
                    )
                } else {
                    "::core::option::Option::None".to_owned()
                };
                let to_zone = match &format.zone {
                    DateZone::Local => format!("{LOCAL}::local"),
                    DateZone::Fixed { minutes: 0 } => "::core::convert::identity".to_owned(),
                    DateZone::Fixed { minutes } if (-1439..=1439).contains(minutes) => {
                        format!("|t| t + {}.0", i32::from(*minutes) * 60_000)
                    }
                    DateZone::Fixed { .. } => return invalid("invalid Date time zone offset"),
                    DateZone::Named { id } => format!("|t| {LOCAL}::in_zone(t, {id:?})"),
                    DateZone::Runtime => format!("|t| {LOCAL}::in_intl_zone(t, __tsr_zone)"),
                };
                let zoned = |result: (Scalar, String)| -> Result<(Scalar, String)> {
                    if !runtime_zone {
                        return Ok(result);
                    }
                    let zone = self
                        .expression(&args[args.len() - 1], scope)?
                        .expect(Scalar::F64, "Date time zone")?;
                    Ok((
                        result.0,
                        format!("{{ let __tsr_zone = {zone}; {} }}", result.1),
                    ))
                };
                let render = |parts: &[P]| -> Result<String> {
                    Ok(parts
                        .iter()
                        .map(|part| {
                            let value = match part {
                                P::Literal { value } => format!("Literal({value:?})"),
                                P::Number { field, two } => format!("{field:?}({two})"),
                                P::Fraction { digits } if (1..=3).contains(digits) => {
                                    format!("Fraction({digits})")
                                }
                                P::Fraction { .. } => {
                                    return invalid("invalid Date fraction width");
                                }
                                P::Month { names } if names.len() == months => {
                                    format!("MonthName(&{names:?})")
                                }
                                P::Month { .. } => return invalid("invalid Date month name count"),
                                P::Weekday { names } => format!("Weekday(&{names:?})"),
                                P::Period { names } => format!("Period(&{names:?})"),
                                P::Flexible { names } => format!("Flexible(&{names:?})"),
                                P::ZoneName {
                                    labels,
                                    starts,
                                    offsets,
                                    until,
                                } => {
                                    if starts.is_empty()
                                        || starts
                                            .iter()
                                            .chain(offsets)
                                            .any(|entry| entry.1 >= labels.len())
                                    {
                                        return invalid("invalid Date time zone names");
                                    }
                                    format!(
                                        "ZoneName(&{labels:?}, &{starts:?}, &{offsets:?}, {until})"
                                    )
                                }
                                P::Offset {
                                    labels,
                                    long,
                                    punctuation,
                                } => {
                                    let patterns = punctuation.as_ref().map_or_else(
                                        || r#"[[":", "", ""]; 2]"#.to_owned(),
                                        |patterns| format!("{patterns:?}"),
                                    );
                                    format!("Offset(&{labels:?}, {long}, &{patterns})")
                                }
                                P::Era { names } => format!("Era(&{names:?})"),
                                P::Cyclic { field, names } => {
                                    let (index, count) = match field {
                                        crate::ir::CyclicField::Year => (0, 60),
                                        crate::ir::CyclicField::Month => (1, 24),
                                        crate::ir::CyclicField::Day => (2, 30),
                                    };
                                    let chinese = format.calendar.as_ref().is_some_and(|c| {
                                        matches!(
                                            c.kind,
                                            CalendarKind::Chinese | CalendarKind::Dangi
                                        )
                                    });
                                    if names.len() != count || !chinese {
                                        return invalid("invalid Chinese calendar field names");
                                    }
                                    format!("Cyclic({index}, &{names:?})")
                                }
                            };
                            Ok(format!("{module}::Part::{value}"))
                        })
                        .collect::<Result<Vec<_>>>()?
                        .join(", "))
                };
                let parts = render(&format.parts)?;
                // The arguments of format_locale_range_parts after the two times.
                let range_arguments = || -> Result<Option<String>> {
                    let Some(ranges) = &format.ranges else {
                        return Ok(None);
                    };
                    if ranges.templates.len() != 10 {
                        return invalid("formatRange needs a range for each differing field");
                    }
                    let formats = ranges
                        .formats
                        .iter()
                        .map(|f| {
                            if f.types.len() != f.parts.len() {
                                return invalid("formatRange needs a type for each part");
                            }
                            Ok(format!("(&[{}], &{:?})", render(&f.parts)?, f.types))
                        })
                        .collect::<Result<Vec<_>>>()?
                        .join(", ");
                    let templates = ranges
                        .templates
                        .iter()
                        .map(|template| {
                            let items = template
                                .iter()
                                .map(|part| match part {
                                    R::Literal { value, source } if *source < 3 => Ok(format!(
                                        "{module}::RangePart::Literal({value:?}, {source})"
                                    )),
                                    R::Field {
                                        format: index,
                                        part,
                                        source,
                                    } if *source < 4
                                        && ranges
                                            .formats
                                            .get(*index)
                                            .is_some_and(|f| *part < f.parts.len()) =>
                                    {
                                        Ok(format!(
                                            "{module}::RangePart::Field({index}, {part}, {source})"
                                        ))
                                    }
                                    _ => invalid("invalid formatRange part"),
                                })
                                .collect::<Result<Vec<_>>>()?;
                            Ok(format!("&[{}]", items.join(", ")))
                        })
                        .collect::<Result<Vec<_>>>()?
                        .join(", ");
                    Ok(Some(format!(
                        "{to_zone}, &[{formats}], {digits}, {calendar}, &[{templates}]"
                    )))
                };
                if op == D::FormatRange || op == D::FormatRangeToParts {
                    let Some(arguments) = range_arguments()? else {
                        return invalid("formatRange needs range parts");
                    };
                    let end = date_time(&args[1])?;
                    let call =
                        format!("{module}::format_locale_range_parts({time}, {end}, {arguments})");
                    return zoned(if op == D::FormatRange {
                        (Scalar::Text, format!("{module}::join_range_parts(&{call})"))
                    } else {
                        (
                            Scalar::array(Scalar::Text).expect("an array of strings"),
                            call,
                        )
                    });
                }
                if op == D::FormatToParts || op == D::NewFormatter {
                    if format.types.len() != format.parts.len() {
                        return invalid("formatToParts needs a type for each part");
                    }
                    let types = &format.types;
                    let call = format!(
                        "{module}::format_locale_parts({time}, {to_zone}, &[{parts}], {digits}, {calendar}, &{types:?})"
                    );
                    if op == D::NewFormatter {
                        let value = match range_arguments()? {
                            Some(arguments) => format!(
                                "self::__tsr_host_intl::DateTimeFormat::ranged(move |time| {call}, move |start, end| {module}::format_locale_range_parts(start, end, {arguments}))"
                            ),
                            None => {
                                format!(
                                    "self::__tsr_host_intl::DateTimeFormat::new(move |time| {call})"
                                )
                            }
                        };
                        return zoned((Scalar::host(crate::types::Host::DateTimeFormat), value));
                    }
                    let ty = Scalar::array(Scalar::Text).expect("an array of strings");
                    return zoned((ty, call));
                }
                zoned((
                    Scalar::Text,
                    format!(
                        "{module}::format_locale({time}, {to_zone}, &[{parts}], {digits}, {calendar})"
                    ),
                ))?
            }
            D::NewLocal => (
                Scalar::date(),
                format!(
                    "{module}::Date::new({LOCAL}::make_local(&[{}]))",
                    numbers(args)?
                ),
            ),
            D::GetYear
            | D::GetFullYear
            | D::GetMonth
            | D::GetDate
            | D::GetDay
            | D::GetHours
            | D::GetMinutes
            | D::GetSeconds
            | D::GetMilliseconds
            | D::GetTimezoneOffset
            | D::ToString
            | D::ToTimeString
            | D::ToDateString => {
                let (receiver, ty) = self.receiver(&args[0], scope)?;
                if ty != Scalar::date() {
                    return invalid(format!("Date operation {op:?} needs a Date, got {ty}"));
                }
                let (result, function) = match op {
                    D::GetYear => (Scalar::F64, "year"),
                    D::GetFullYear => (Scalar::F64, "full_year"),
                    D::GetMonth => (Scalar::F64, "month"),
                    D::GetDate => (Scalar::F64, "date"),
                    D::GetDay => (Scalar::F64, "day"),
                    D::GetHours => (Scalar::F64, "hours"),
                    D::GetMinutes => (Scalar::F64, "minutes"),
                    D::GetSeconds => (Scalar::F64, "seconds"),
                    D::GetMilliseconds => (Scalar::F64, "milliseconds"),
                    D::GetTimezoneOffset => (Scalar::F64, "timezone_offset"),
                    D::ToString | D::ToTimeString => {
                        self.require_helpers(&["host_date_text"]);
                        let name = if op == D::ToString {
                            "to_string"
                        } else {
                            "to_time_string"
                        };
                        (Scalar::Text, name)
                    }
                    _ => (Scalar::Text, "to_date_string"),
                };
                (result, format!("{LOCAL}::{function}({receiver}.time())"))
            }
            D::SetYear
            | D::SetFullYear
            | D::SetMonth
            | D::SetDate
            | D::SetHours
            | D::SetMinutes
            | D::SetSeconds
            | D::SetMilliseconds => {
                let (receiver, ty) = self.receiver(&args[0], scope)?;
                if ty != Scalar::date() {
                    return invalid(format!("Date operation {op:?} needs a Date, got {ty}"));
                }
                let function = match op {
                    D::SetYear => "set_year",
                    D::SetFullYear => "set_full_year",
                    D::SetMonth => "set_month",
                    D::SetDate => "set_date",
                    D::SetHours => "set_hours",
                    D::SetMinutes => "set_minutes",
                    D::SetSeconds => "set_seconds",
                    _ => "set_milliseconds",
                };
                let rest = numbers(&args[1..])?;
                let rest = if matches!(op, D::SetDate | D::SetYear) {
                    rest
                } else {
                    format!("&[{rest}]")
                };
                // The receiver, then the arguments, then the time value is read, as in
                // JavaScript.
                (
                    Scalar::F64,
                    format!(
                        "{{ let __tsr_date_receiver = &{receiver}; let __tsr_date_args = {rest}; \
                         __tsr_date_receiver.set_time({LOCAL}::{function}(\
                         {module}::Date::time(__tsr_date_receiver), __tsr_date_args)) }}"
                    ),
                )
            }
            D::NewTime => (
                Scalar::date(),
                format!("{module}::Date::new({})", numbers(args)?),
            ),
            _ => {
                let (receiver, ty) = self.receiver(&args[0], scope)?;
                if ty != Scalar::date() {
                    return invalid(format!("Date operation {op:?} needs a Date, got {ty}"));
                }
                let (result, method) = match op {
                    D::NewCopy => (Scalar::date(), "copy"),
                    D::NewCopyInitial => (Scalar::date(), "copy_initial"),
                    D::GetTime => (Scalar::F64, "time"),
                    D::GetUtcFullYear => (Scalar::F64, "utc_full_year"),
                    D::GetUtcMonth => (Scalar::F64, "utc_month"),
                    D::GetUtcDate => (Scalar::F64, "utc_date"),
                    D::GetUtcDay => (Scalar::F64, "utc_day"),
                    D::GetUtcHours => (Scalar::F64, "utc_hours"),
                    D::GetUtcMinutes => (Scalar::F64, "utc_minutes"),
                    D::GetUtcSeconds => (Scalar::F64, "utc_seconds"),
                    D::GetUtcMilliseconds => (Scalar::F64, "utc_milliseconds"),
                    D::ToIsoString => (Scalar::Text, "to_iso_string"),
                    D::ToUtcString => (Scalar::Text, "to_utc_string"),
                    D::ToJson => (Scalar::OptionalText, "to_json"),
                    D::SetTime => (Scalar::F64, "set_time"),
                    D::SetUtcDate => (Scalar::F64, "set_utc_date"),
                    D::SetUtcFullYear => (Scalar::F64, "set_utc_full_year"),
                    D::SetUtcMonth => (Scalar::F64, "set_utc_month"),
                    D::SetUtcHours => (Scalar::F64, "set_utc_hours"),
                    D::SetUtcMinutes => (Scalar::F64, "set_utc_minutes"),
                    D::SetUtcSeconds => (Scalar::F64, "set_utc_seconds"),
                    D::SetUtcMilliseconds => (Scalar::F64, "set_utc_milliseconds"),
                    _ => unreachable!("static Date operations are rendered above"),
                };
                // toJSON captures the same instant as toISOString and reports
                // an invalid date as None. Convert that to a catchable error.
                if op == D::ToIsoString && self.catches {
                    return Ok((
                        result,
                        self.checked_number_text(
                            format!("{receiver}.to_json()"),
                            "Invalid time value",
                            propagate,
                        )?,
                    ));
                }
                if op == D::ToJson && args.len() == 2 {
                    let key = self.expression(&args[1], scope)?.rust;
                    return Ok((result, format!("{receiver}.to_json_with_key({key})")));
                }
                let rest = numbers(&args[1..])?;
                let rest = match op {
                    D::SetUtcFullYear
                    | D::SetUtcMonth
                    | D::SetUtcHours
                    | D::SetUtcMinutes
                    | D::SetUtcSeconds => format!("&[{rest}]"),
                    _ => rest,
                };
                (result, format!("{receiver}.{method}({rest})"))
            }
        })
    }

    /// A call of a Math function of `native/src/math_ops.rs` (computed as V8 does).
    fn math_call(
        &self,
        name: impl std::fmt::Display,
        fragments: &[&'static str],
        args: &str,
    ) -> String {
        self.require_helpers(fragments);
        let module = self.math_helpers.get_or_init(|| {
            let mut name = String::from("__tsr_math_ops");
            while self.uses_global_name(&name) {
                name.push('_');
            }
            name
        });
        format!("self::{module}::{name}({args})")
    }

    fn int_module(&self) -> &str {
        self.int_helpers.get_or_init(|| {
            let mut name = String::from("__tsr_int_ops");
            while self.uses_global_name(&name) {
                name.push('_');
            }
            name
        })
    }

    fn integer_call(&self, op: Binary, left: &str, right: &str) -> String {
        let method = match op {
            Binary::BitAnd => "and",
            Binary::BitOr => "or",
            Binary::BitXor => "xor",
            Binary::Shl => "shl",
            Binary::Shr => "shr",
            Binary::UShr => "ushr",
            _ => unreachable!("integer_call requires a bitwise operator"),
        };
        let fragment = match op {
            Binary::BitAnd => "int_and",
            Binary::BitOr => "int_or",
            Binary::BitXor => "int_xor",
            Binary::Shl => "int_shl",
            Binary::Shr => "int_shr",
            _ => "int_ushr",
        };
        if op == Binary::UShr {
            self.require_helpers(&[fragment, "uint32"]);
        } else {
            self.require_helpers(&[fragment, "int32", "uint32"]);
        }
        let module = self.int_module();
        format!("self::{module}::{method}({left}, {right})")
    }

    /// Renders a returned value with its owned locals moved out instead of copied: each local
    /// read once in it, outside closures, when no `try` or enclosing closure can still use it.
    fn moving_out(
        &self,
        value: &Expr,
        scope: &Scopes,
        render: impl FnOnce() -> Result<String>,
    ) -> Result<String> {
        if self.catching()
            || self.completion_region().is_some()
            || !self.captured.borrow().is_empty()
        {
            return render();
        }
        let nested = crate::effects::expression_nested(value);
        // A closure the value calls still borrows what it captured.
        let lent: HashSet<String> = {
            let borrows = self.closure_borrows.borrow();
            crate::effects::expression_names(value)
                .iter()
                .filter(|name| scope.get(name).is_some())
                .filter_map(|name| borrows.get(self.emitted_name(name, scope)))
                .flatten()
                .cloned()
                .collect()
        };
        let moved: Vec<String> = crate::effects::expression_reads(value)
            .into_iter()
            .filter(|(name, count)| *count == 1 && !nested.contains(name))
            .filter(|(name, _)| {
                scope
                    .get(name)
                    .is_some_and(|local| !local.borrowed && local.ty.is_owned())
            })
            .map(|(name, _)| self.emitted_name(name, scope).to_owned())
            .filter(|name| !lent.contains(name))
            .collect();
        if moved.is_empty() {
            return render();
        }
        let previous = self.move_now.replace(moved);
        let rendered = render();
        *self.move_now.borrow_mut() = previous;
        rendered
    }

    fn return_expression(
        &self,
        expression: &Expr,
        scope: &Scopes,
        result: Scalar,
    ) -> Result<String> {
        let mut bare = expression;
        while let Expr::Group { value } = bare {
            bare = value;
        }
        let direct = match bare {
            Expr::DateCall {
                op: DateOp::ToIsoString,
                ..
            }
            | Expr::NumberRadixValue { .. } => self.catches && self.current_fallible.get(),
            Expr::NumberFormat { op, digits, .. } => {
                self.catches
                    && self.current_fallible.get()
                    && crate::effects::format_throws(*op, digits.as_deref())
            }
            Expr::TypedNew {
                length: Some(length),
                fill: None,
                ..
            } => {
                self.catches
                    && self.current_fallible.get()
                    && crate::effects::typed_length_throws(length)
            }
            Expr::TextFromList { points: true, .. } => self.catches && self.current_fallible.get(),
            Expr::TextFromCodes { points: true, args } => {
                self.catches
                    && self.current_fallible.get()
                    && crate::effects::code_points_throw(args)
            }
            // (Its own error is the function's unless the module has the general one.)
            Expr::DecodeText { fatal, .. } => *fatal && (self.catches || !self.throws),
            // A direct return can reuse the read's Result only when the function
            // also returns ReadError. Otherwise propagate through From<ReadError>.
            Expr::DataViewRead { .. } => !self.throws,
            Expr::TextOp { op, input, args } => {
                (self.catches || op.is_normalize())
                    && self.current_fallible.get()
                    && crate::effects::text_op_throws(*op, input, args)
            }
            Expr::BigIntCall { op, args } => {
                self.catches
                    && self.current_fallible.get()
                    && crate::effects::bigint_op_throws(*op, args)
            }
            Expr::Call { name, .. } => self.fallible.contains(name.as_str()),
            Expr::Invoke { callee, .. } => self.callee(callee, scope)?.2,
            Expr::Js { .. } => true,
            Expr::Host { op, .. } => host::throws(op, false),
            Expr::Dyn {
                op: DynOp::Parse, ..
            } => true,
            Expr::Dyn { op, null, .. } => {
                self.catches && !*null && crate::emitter::dynamic::throws(*op)
            }
            // `return await promise`: the settled promise's result is the function's result.
            Expr::Await { value, .. } => {
                self.current_fallible.get()
                    && !matches!(**value, Expr::Void)
                    && self.expression_type(value, scope)?.promised() == Some(result)
            }
            Expr::RegExpNew { checked, .. } => self.current_fallible.get() && !checked,
            Expr::RegExpCall { op, .. } => self.current_fallible.get() && op.throws(),
            Expr::JsonStringify { dynamic, .. } => self.catches && *dynamic,
            _ => false,
        };
        // Inside a `try` block the failure is caught, so the value cannot be returned as is.
        if direct && !self.catching() {
            return self
                .render_with_effect(bare, scope, false, false)?
                .expect(result, "fallible return");
        }
        let mut value = self.return_value(expression, scope, result)?;
        if matches!(bare, Expr::FnRef { .. } | Expr::Closure { .. })
            && let Some(inner) = value
                .strip_prefix('(')
                .and_then(|rest| rest.strip_suffix(')'))
        {
            // A returned `fn` pointer (`(f as fn(..))`) needs no parentheses of its own.
            value = inner.to_owned();
        }
        if self.current_fallible.get() {
            Ok(succeeded(&value))
        } else {
            Ok(value)
        }
    }

    /// A returned value, without the `Ok` of a fallible function.
    fn return_value(&self, expression: &Expr, scope: &Scopes, result: Scalar) -> Result<String> {
        let mut bare = expression;
        while let Expr::Group { value } = bare {
            bare = value;
        }
        Ok(if result.is_collection() {
            match bare {
                Expr::Variable { name }
                    if scope
                        .get(name)
                        .is_some_and(|local| local.ty == result && !local.borrowed)
                        && !self.is_captured(name) =>
                {
                    self.emitted_name(name, scope).to_owned()
                }
                // An owned optional local TypeScript narrowed to defined (`if (!cached) cached =
                // make(); return cached;`): the return moves its value out.
                Expr::Unwrap { value }
                    if matches!(&**value, Expr::Variable { name }
                        if scope.get(name).is_some_and(|local| {
                            local.ty.defined() == Some(result) && !local.borrowed
                        }) && !self.is_captured(name)) =>
                {
                    let Expr::Variable { name } = &**value else {
                        unreachable!("matched a variable")
                    };
                    format!(
                        "{}.expect({UNWRAP_MESSAGE})",
                        self.emitted_name(name, scope)
                    )
                }
                // `return list ?? fresh` of an owned optional local: the value it holds moves out.
                Expr::ByteFallback { left, right }
                    if is_fresh(right)
                        && matches!(&**left, Expr::Variable { name }
                    if scope.get(name).is_some_and(|local| local.ty.defined() == Some(result) && !local.borrowed)
                        && !self.is_captured(name)) =>
                {
                    let Expr::Variable { name } = &**left else {
                        return invalid("expected a local");
                    };
                    let held = self.emitted_name(name, scope).to_owned();
                    let fallback = self
                        .expression(right, scope)?
                        .expect(result, "returned array")?;
                    let value = self.fresh_local_name("__tsr_value", scope);
                    format!(
                        "match {held} {{ ::core::option::Option::Some({value}) => {value}, ::core::option::Option::None => {fallback} }}"
                    )
                }
                _ if is_fresh(bare) || matches!(bare, Expr::Move { .. }) => self
                    .expression(bare, scope)?
                    .expect(result, "returned array")?,
                // Module data never changes: the result is a copy of it.
                Expr::Variable { name }
                    if scope.get(name).is_none()
                        && self.place(bare, scope)?.is_some_and(|(_, ty)| ty == result) =>
                {
                    self.owned_value(bare, scope)?
                        .expect(result, "returned array")?
                }
                _ if self.selected_data(bare, scope)?.is_some() => {
                    self.owned_value(bare, scope)?
                        .expect(result, "returned array")?
                }
                // `return found ? list : DEFAULTS`: each arm as if it were returned alone.
                Expr::Conditional { test, yes, no } => {
                    let test = self
                        .expression(test, scope)?
                        .expect(Scalar::Bool, "conditional test")?;
                    let yes = self.return_value(yes, scope, result)?;
                    let no = self.return_value(no, scope, result)?;
                    self.conditional_value(&test, &yes, &no, false)
                }
                _ => {
                    return invalid(
                        "an array result must be a fresh array or an owned local; returning a borrow is unsupported",
                    );
                }
            }
        } else if let Expr::Some { value } = bare
            && let Expr::Variable { name } = &**value
            && result.defined().is_some_and(Scalar::is_collection)
            && scope
                .get(name)
                .is_some_and(|local| Some(local.ty) == result.defined() && !local.borrowed)
            && !self.is_captured(name)
        {
            // An owned local returned as a present optional moves into the result.
            format!(
                "::core::option::Option::Some({})",
                self.emitted_name(name, scope)
            )
        } else if let Expr::Some { value } = bare
            && matches!(&**value, Expr::Conditional { .. })
            && let Some(defined) = result.defined().filter(|ty| ty.is_collection())
        {
            format!(
                "::core::option::Option::Some({})",
                self.return_value(value, scope, defined)?
            )
        } else if let Expr::Conditional { test, yes, no } = bare
            && result.defined().is_some_and(Scalar::is_collection)
        {
            let test = self
                .expression(test, scope)?
                .expect(Scalar::Bool, "conditional test")?;
            let yes = self.return_value(yes, scope, result)?;
            let no = self.return_value(no, scope, result)?;
            self.conditional_value(&test, &yes, &no, false)
        } else if let Expr::Variable { name } = bare
            && result == Scalar::Text
            && scope
                .get(name)
                .is_some_and(|local| local.ty == Scalar::Text && !local.borrowed)
            && !self.is_captured(name)
            // A `finally` block run before the return may still read the string.
            && self.completion_region().is_none()
        {
            self.emitted_name(name, scope).to_owned()
        } else {
            self.expression(expression, scope)?
                .expect(result, "return value")?
        })
    }

    /// A slice stored in a local can outlive its initializer. Keep an owned
    /// temporary alive alongside it, evaluating the receiver before the bounds.
    /// Existing places are borrowed directly so writes remain visible.
    fn local_byte_view(&self, value: &Expr, scope: &Scopes, depth: usize) -> Result<Rendered> {
        // A window on a field is already a snapshot. Copy just its selected
        // bytes under the lock. A bound that may change the field still uses
        // the general case, which snapshots before evaluating the bounds.
        fn simple_bound(expr: &Expr) -> bool {
            match expr {
                Expr::Variable { .. } | Expr::Literal { .. } => true,
                Expr::Binary { left, right, .. } => simple_bound(left) && simple_bound(right),
                _ => false,
            }
        }
        if let Expr::ByteSubarray { input, args } = value
            && let Expr::ByteView { input } = input.as_ref()
            && let Expr::Load { target } = input.as_ref()
            && let [start, end] = args.as_slice()
            && simple_bound(start)
            && simple_bound(end)
        {
            let start_name = self.fresh_local_name("__tsr_start", scope);
            let end_name = self.fresh_local_name("__tsr_end", scope);
            let start = self
                .expression(start, scope)?
                .expect(Scalar::F64, "subarray start")?;
            let end = self
                .expression(end, scope)?
                .expect(Scalar::F64, "subarray end")?;
            self.require_helpers(&["subarray", "text_window", "text_integer"]);
            let helper = self.text_module();
            let (ty, snapshot) = self.load_view(
                target,
                vec![(start_name.clone(), start), (end_name.clone(), end)],
                |bytes| format!("self::{helper}::subarray({bytes}.as_slice(), {start_name}, {end_name}).to_vec()"),
                scope,
            )?;
            if !matches!(
                ty.typed(),
                Some(
                    crate::types::Typed::U8
                        | crate::types::Typed::U8Clamped
                        | crate::types::Typed::View
                )
            ) {
                return invalid(format!("a byte view requires owned bytes, got {ty}"));
            }
            let name = self.fresh_local_name("__tsr_byte_storage", scope);
            self.line(depth, &format!("let {name} = {snapshot};"));
            return Ok(Rendered {
                ty: Scalar::Bytes,
                rust: format!("{name}.as_slice()"),
            });
        }
        let mut view = value;
        while let Expr::ByteSubarray { input, .. }
        | Expr::ByteWindow { input, .. }
        | Expr::DataView { input }
        | Expr::Group { value: input } = view
        {
            view = input;
        }
        let Expr::ByteView { input } = view else {
            return self.expression(value, scope);
        };
        if self.place(input, scope)?.is_some() {
            return self.expression(value, scope);
        }
        let storage = self.expression(input, scope)?;
        let name = self.fresh_local_name("__tsr_byte_storage", scope);
        self.line(depth, &format!("let {name} = {};", storage.rust));
        let address = std::ptr::from_ref(input.as_ref()) as usize;
        let previous = self.in_place.replace(Some((address, name, storage.ty)));
        let result = self.expression(value, scope);
        *self.in_place.borrow_mut() = previous;
        result
    }

    /// Borrow an array expression as a slice: a parameter is already one, an owned local is
    /// borrowed in place, and a fresh array lives until the end of the enclosing statement.
    fn array_view(&self, expression: &Expr, scope: &Scopes) -> Result<String> {
        if let Expr::Variable { name } = expression
            && let Some(local) = scope.get(name)
            && local.ty.is_sequence()
        {
            let name = self.emitted_name(name, scope);
            return Ok(if local.borrowed && !local.mutable {
                name.to_owned()
            } else if local.borrowed {
                // A slice or array lent mutably (`&mut [T]`, `&mut Vec<T>`), read in place.
                format!("{name}.iter().as_slice()")
            } else {
                format!("{name}.as_slice()")
            });
        }
        if let Some((place, ty)) = self.place(expression, scope)?
            && ty.is_sequence()
        {
            return Ok(format!("{place}.as_slice()"));
        }
        if let Some((selected, ty)) = self.selected_data(expression, scope)?
            && ty.is_sequence()
        {
            return Ok(format!("(*{selected}).as_slice()"));
        }
        let value = self.expression(expression, scope)?;
        if !value.ty.is_sequence() {
            return invalid(format!("expected an array, got {}", value.ty));
        }
        Ok(format!("{}.as_slice()", value.rust))
    }

    /// Whether `expression` reads a module data constant, or a field of one.
    fn module_data_read(&self, expression: &Expr, scope: &Scopes) -> bool {
        match expression {
            Expr::Variable { name } => {
                scope.get(name).is_none()
                    && matches!(self.globals.get(name.as_str()), Some(Global::Constant(ty)) if is_data(*ty))
            }
            Expr::Field { input, .. } => self.module_data_read(input, scope),
            _ => false,
        }
    }

    /// A collection export read through a namespace value that may be one of several modules (or
    /// with a key naming one of several exports): a bind of the selecting key around conditionals
    /// whose every arm is module data. So is one read of what an `import()` gives, a bind of the
    /// promise it waits for around module data. Gives a reference to the selected collection itself.
    /// Unlike a `place`, the text evaluates the key, so a caller uses it once.
    fn selected_data(&self, expression: &Expr, scope: &Scopes) -> Result<Option<(String, Scalar)>> {
        let mut bare = expression;
        while let Expr::Group { value } = bare {
            bare = value;
        }
        if !matches!(bare, Expr::Bind { .. } | Expr::Conditional { .. })
            || !self.selects_data(bare, scope)
        {
            return Ok(None);
        }
        self.selected_arm(bare, scope).map(Some)
    }

    /// Whether every arm of a selection is a collection held as module data.
    fn selects_data(&self, expression: &Expr, scope: &Scopes) -> bool {
        match expression {
            Expr::Bind { then, .. } => self.selects_data(then, scope),
            Expr::Conditional { yes, no, .. } => {
                self.selects_data(yes, scope) && self.selects_data(no, scope)
            }
            Expr::Variable { name } => {
                scope.get(name).is_none()
                    && matches!(self.globals.get(name.as_str()), Some(Global::Constant(ty)) if ty.is_collection())
            }
            _ => false,
        }
    }

    fn selected_arm(&self, expression: &Expr, scope: &Scopes) -> Result<(String, Scalar)> {
        match expression {
            Expr::Bind {
                name,
                value,
                effects,
                then,
            } => {
                let value = self.expression(value, scope)?;
                let mut inner = scope.clone();
                inner.enter();
                self.bind_local(
                    &mut inner,
                    name,
                    Local {
                        ty: value.ty,
                        mutable: false,
                        borrowed: false,
                    },
                )?;
                let emitted = self.emitted_name(name, &inner).to_owned();
                let mut text = format!("{{ let {emitted} = {};", value.rust);
                for effect in effects {
                    let effect = self.expression(effect, &inner)?;
                    let discard =
                        if matches!(effect.ty, Scalar::Void) || effect.ty == Scalar::unit() {
                            ""
                        } else {
                            "let _ = "
                        };
                    if effect.rust != "()" {
                        write!(text, " {discard}{};", effect.rust)
                            .expect("writing to a String cannot fail");
                    }
                }
                let (then, ty) = self.selected_arm(then, &inner)?;
                Ok((format!("{text} {then} }}"), ty))
            }
            Expr::Conditional { test, yes, no } => {
                let test = self
                    .expression(test, scope)?
                    .expect(Scalar::Bool, "conditional test")?;
                let (yes, ty) = self.selected_arm(yes, scope)?;
                let (no, other) = self.selected_arm(no, scope)?;
                if ty != other {
                    return invalid(format!("conditional branch requires {ty}, got {other}"));
                }
                Ok((self.conditional_value(&test, &yes, &no, false), ty))
            }
            _ => {
                let Some((place, ty)) = self.place(expression, scope)? else {
                    return invalid("expected module data");
                };
                Ok((
                    if matches!(expression, Expr::Variable { name } if self.loaded_constant(name)) {
                        format!("::core::ops::Deref::deref(&{place})")
                    } else {
                        format!("::std::sync::LazyLock::force(&{place})")
                    },
                    ty,
                ))
            }
        }
    }

    /// A local or a chain of record field reads that can be borrowed without copying.
    fn place(&self, expression: &Expr, scope: &Scopes) -> Result<Option<(String, Scalar)>> {
        if let Some((address, place, ty)) = self.in_place.borrow().as_ref()
            && *address == std::ptr::from_ref(expression) as usize
        {
            return Ok(Some((place.clone(), *ty)));
        }
        match expression {
            // An array element read in place has no place of its own outside its lock.
            Expr::Variable { .. } if self.alias_of(expression).is_some() => Ok(None),
            // A number held as an integer is read through `expression`, which converts it.
            Expr::Variable { name } if scope.int(name).is_some() => Ok(None),
            Expr::Variable { name } => Ok(match scope.get(name) {
                Some(local) => Some((self.emitted_name(name, scope).to_owned(), local.ty)),
                None => match self.globals.get(name.as_str()) {
                    Some(Global::Constant(ty)) if is_data(*ty) => {
                        Some((self.emitted_globals[name.as_str()].clone(), *ty))
                    }
                    _ => None,
                },
            }),
            Expr::Field { input, name } => {
                let Some((place, ty)) = self.place(input, scope)? else {
                    return Ok(None);
                };
                // A field of an object is read under its lock, never borrowed in place.
                if ty.is_class() {
                    return Ok(None);
                }
                if self.enum_of(ty).is_some() {
                    return self.enum_place(input, name, scope);
                }
                let (field, emitted) = self.field(ty, name)?;
                Ok(Some((format!("{place}.{emitted}"), field)))
            }
            // A narrowed optional read in place: borrow the value instead of copying it out.
            Expr::Unwrap { value } => {
                if let Some(place) = self.enum_unwrapped(value, scope)? {
                    return Ok(Some(place));
                }
                let Some((place, ty)) = self.place(value, scope)? else {
                    return Ok(None);
                };
                match ty.defined() {
                    Some(defined) if defined.is_owned() => Ok(Some((
                        format!("{place}.as_ref().expect({UNWRAP_MESSAGE})"),
                        defined,
                    ))),
                    _ => Ok(None),
                }
            }
            // The array a union place holds, read in place (TypeScript proved the member).
            Expr::Union {
                op: crate::ir::UnionOp::Get,
                value,
                ty,
            } if ty.union_object_element().is_some() => {
                let Some((place, union)) = self.place(value, scope)? else {
                    return Ok(None);
                };
                let Some(variant) = union.union_variant(*ty) else {
                    return Ok(None);
                };
                Ok(Some((
                    format!(
                        "(*match &{place} {{ {}::{variant}(value) => value, _ => ::core::panic!(\"value is not an array\") }})",
                        union_path(union)
                    ),
                    *ty,
                )))
            }
            _ => Ok(None),
        }
    }

    /// A value that a new owner keeps: shared module data (which never changes) is copied.
    fn owned_value(&self, expression: &Expr, scope: &Scopes) -> Result<Rendered> {
        if let Some((place, ty)) = self.place(expression, scope)?
            && ty.is_collection()
            && !matches!(expression, Expr::Variable { name } if scope.get(name).is_some())
        {
            return Ok(Rendered {
                ty,
                rust: format!("{place}.clone()"),
            });
        }
        // `(*..)`: a block opening a statement is not a receiver.
        if let Some((selected, ty)) = self.selected_data(expression, scope)? {
            return Ok(Rendered {
                ty,
                rust: format!("(*{selected}).clone()"),
            });
        }
        self.expression(expression, scope)
    }

    fn field(&self, record: Scalar, name: &str) -> Result<(Scalar, &str)> {
        let Some(record_name) = record.record_name() else {
            return invalid(format!("field {name} read from non-record {record}"));
        };
        self.records[record_name.as_str()]
            .iter()
            .find(|(field, _)| field.name == name)
            .map(|(field, emitted)| (field.ty, emitted.as_str()))
            .ok_or_else(|| {
                CompileError::InvalidIr(format!("record {record_name} has no field {name}"))
            })
    }

    /// A method receiver: a place when there is one (borrowed in place), else the value.
    fn receiver(&self, expression: &Expr, scope: &Scopes) -> Result<(String, Scalar)> {
        if let Some(place) = self.place(expression, scope)? {
            return Ok(place);
        }
        if let Some((selected, ty)) = self.selected_data(expression, scope)? {
            return Ok((format!("(*{selected})"), ty));
        }
        let value = self.render_expression(expression, scope, true)?;
        Ok((value.rust, value.ty))
    }

    /// Borrow a record for a `&Record` parameter.
    /// A string argument lent to a parameter taken by reference: a local or field of the
    /// parameter's type in place, else a reference to the converted value.
    fn text_lent(&self, expression: &Expr, ty: Scalar, scope: &Scopes) -> Result<String> {
        if self.expression_type(expression, scope)? == ty {
            if let Expr::Variable { name } = expression
                && scope.get(name).is_some_and(|local| local.borrowed)
            {
                return Ok(self.emitted_name(name, scope).to_owned());
            }
            if let Some((place, found)) = self.place(expression, scope)?
                && found == ty
            {
                if is_reference(expression, &place) {
                    return Ok(place);
                }
                return Ok(format!("&{place}"));
            }
        }
        let value = self
            .expression(expression, scope)?
            .expect(ty, "call argument")?;
        if diverges(expression) {
            return Ok(value);
        }
        Ok(format!("&({value})"))
    }

    fn record_borrow(&self, expression: &Expr, scope: &Scopes) -> Result<String> {
        if let Expr::Variable { name } = expression
            && scope.get(name).is_some_and(|local| local.borrowed)
        {
            return Ok(self.emitted_name(name, scope).to_owned());
        }
        if let Some((place, _)) = self.place(expression, scope)? {
            // A narrowed optional place (`x.as_ref().expect(..)`) is already a reference.
            if is_reference(expression, &place) {
                return Ok(place);
            }
            return Ok(format!("&{place}"));
        }
        if let Some((selected, _)) = self.selected_data(expression, scope)? {
            return Ok(selected);
        }
        let value = self.render_expression(expression, scope, true)?.rust;
        if diverges(expression) {
            return Ok(value);
        }
        Ok(format!("&{value}"))
    }

    /// An operation on a primitive union value (see `UnionOp`).
    fn union_operation(
        &self,
        op: UnionOp,
        value: &Expr,
        ty: Scalar,
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        if matches!(op, UnionOp::Wrap | UnionOp::WrapModule) {
            let value = self.owned_value(value, scope)?;
            let member = if op == UnionOp::WrapModule {
                if value.ty != Scalar::F64 {
                    return invalid(format!("a module namespace is f64, got {}", value.ty));
                }
                Scalar::module()
            } else {
                value.ty
            };
            let Some(variant) = ty.union_variant(member) else {
                return invalid(format!("{} is not a member of {ty}", value.ty));
            };
            // The payload may leave type parameters uninferred when a new union is
            // used directly in a test or match, with no annotated local to constrain it.
            let path = ty.to_string();
            let path = if path.contains('<') {
                format!("<{path}>")
            } else {
                path
            };
            return Ok((ty, format!("{path}::{variant}({})", value.rust)));
        }
        // A place is matched by reference (its members copied out); a value is consumed.
        let (subject, union, borrowed) = match self.place(value, scope)? {
            Some((place, union)) => (format!("&{place}"), union, true),
            None => {
                let value = self.render_expression(value, scope, true)?;
                (strip_outer_parens(&value.rust).to_owned(), value.ty, false)
            }
        };
        let Some(members) = union.union_members() else {
            return invalid(format!("expected a primitive union, got {union}"));
        };
        // The enum's path without its type parameter (inferred), usable in patterns.
        let union_type = union;
        let union = union_path(union);
        let take = |text: &str, member: Scalar| match (borrowed, member) {
            (true, Scalar::Text) => format!("{text}.clone()"),
            (true, _)
                if member.union_object_element().is_some()
                    || member.union_handle()
                    || member.view_variant().is_some()
                    || member == Scalar::bigint()
                    || member.func_signature().is_some()
                    || member.promised().is_some() =>
            {
                format!("{text}.clone()")
            }
            (true, _) => format!("*{text}"),
            (false, _) => text.to_owned(),
        };
        let arms = |arm: &dyn Fn(Scalar, &str) -> String| {
            members
                .iter()
                .map(|member| {
                    let variant = union_type.union_variant(*member).expect("a union member");
                    let arm = arm(*member, "value");
                    let binding = if arm.contains("value") { "value" } else { "_" };
                    format!("{union}::{variant}({binding}) => {arm}")
                })
                .collect::<Vec<_>>()
                .join(", ")
        };
        let match_arms = |arms: String| {
            if subject.starts_with('{') {
                let name = self.fresh_pattern_name("__tsr_union_input");
                format!("{{ let {name} = {subject}; match {name} {{ {arms} }} }}")
            } else {
                format!("match {subject} {{ {arms} }}")
            }
        };
        Ok(match op {
            UnionOp::Wrap | UnionOp::WrapModule => unreachable!("wrapping is rendered above"),
            UnionOp::Length => {
                let buffer = Scalar::host(crate::types::Host::Buffer);
                if !members.iter().all(|member| {
                    *member == Scalar::Text
                        || *member == buffer
                        || member.union_object_element().is_some()
                }) {
                    return invalid(format!("{union_type} has no common length"));
                }
                let arms = arms(&|member, name| {
                    if member == buffer {
                        format!(
                            "self::__tsr_host_node_buffer::length({})",
                            take(name, member)
                        )
                    } else {
                        format!("{name}.len() as f64")
                    }
                });
                (Scalar::F64, match_arms(arms))
            }
            UnionOp::Is => {
                let Some(variant) = union_type.union_variant(ty) else {
                    return invalid(format!("{ty} is not a member of {union_type}"));
                };
                (
                    Scalar::Bool,
                    format!("::core::matches!({subject}, {union}::{variant}(_))"),
                )
            }
            UnionOp::Get => {
                let Some(variant) = union_type.union_variant(ty) else {
                    return invalid(format!("{ty} is not a member of {union_type}"));
                };
                // (A block as the scrutinee is bound first, as Clippy asks.)
                let (before, scrutinee, after) = if subject.starts_with('{') {
                    (
                        format!("{{ let __tsr_member = {subject}; "),
                        "__tsr_member".to_owned(),
                        " }",
                    )
                } else {
                    (String::new(), subject.clone(), "")
                };
                (
                    // A namespace member is its module's number, as a lone namespace value.
                    if ty.is_module() { Scalar::F64 } else { ty },
                    format!(
                        "{before}match {scrutinee} {{ {union}::{variant}(value) => {}, _ => ::core::panic!(\"value is not {}\") }}{after}",
                        take("value", ty),
                        match ty {
                            Scalar::F64 => "a number",
                            _ if ty.is_module() => "a module namespace object",
                            Scalar::Bool => "a boolean",
                            Scalar::Text => "a string",
                            _ if ty == Scalar::bigint() => "a bigint",
                            _ if ty == Scalar::symbol() => "a symbol",
                            _ if ty.promised().is_some() => "a promise",
                            _ if ty.func_signature().is_some() => "a function",
                            _ if ty.is_class() => "an object",
                            _ if ty == Scalar::date() => "a Date",
                            _ if ty.view_variant() == Some("SharedBuffer") => "an ArrayBuffer",
                            _ => "an array",
                        }
                    ),
                )
            }
            UnionOp::Text => {
                if members
                    .iter()
                    .any(|member| member.union_object_element().is_some())
                    || members.last().is_some_and(|member| member.is_class())
                    || members.contains(&Scalar::host(crate::types::Host::Buffer))
                    || members.contains(&Scalar::date())
                    || members
                        .iter()
                        .any(|member| member.is_module() || member.view_variant().is_some())
                {
                    // (A Date converts to its local time string; a namespace throws.)
                    return invalid(format!("{union_type} has no string conversion"));
                }
                if members.contains(&Scalar::F64) {
                    self.require_helpers(&["number_text"]);
                }
                let module = self.int_module().to_owned();
                let arms = arms(&|member, name| match member {
                    Scalar::F64 => format!("self::{module}::number_text({})", take(name, member)),
                    Scalar::Bool => format!(
                        "if {} {{ {:?}.encode_utf16().collect() }} else {{ {:?}.encode_utf16().collect() }}",
                        take(name, member),
                        "true",
                        "false"
                    ),
                    _ if member == Scalar::bigint() => {
                        let borrow = if borrowed { "" } else { "&" };
                        format!("self::__tsr_bigint::to_text({borrow}{name}, 10.0)")
                    }
                    _ if member == Scalar::symbol() => format!("{name}.text()"),
                    // (Its source text, which the compiled program does not have.)
                    _ if member.func_signature().is_some() => {
                        "::core::panic!(\"converting a function to a string is unsupported\")"
                            .to_owned()
                    }
                    _ => take(name, member),
                });
                (Scalar::Text, match_arms(arms))
            }
            UnionOp::Number => {
                if members.iter().any(|member| {
                    !matches!(*member, Scalar::F64 | Scalar::Bool | Scalar::Text)
                        && *member != Scalar::date()
                }) {
                    return invalid(format!("{union_type} has no number conversion"));
                }
                if members.contains(&Scalar::Text) {
                    self.require_helpers(&["to_number", "text_space"]);
                }
                let module = self.text_module().to_owned();
                let arms = arms(&|member, name| match member {
                    Scalar::F64 => take(name, member),
                    Scalar::Bool => {
                        format!("if {} {{ 1.0_f64 }} else {{ 0.0_f64 }}", take(name, member))
                    }
                    Scalar::Text => format!("self::{module}::to_number({name}.as_slice())"),
                    _ => format!("{name}.time()"),
                });
                (Scalar::F64, match_arms(arms))
            }
            UnionOp::Truthy => {
                if members.contains(&Scalar::F64) {
                    self.require_helpers(&["truthy"]);
                }
                let module = self.int_module().to_owned();
                let arms = arms(&|member, name| match member {
                    Scalar::F64 => format!("self::{module}::truthy({})", take(name, member)),
                    Scalar::Bool => take(name, member),
                    Scalar::Text => format!("!{name}.is_empty()"),
                    _ if member == Scalar::bigint() => format!("!{name}.is_zero()"),
                    // An array is an object: always truthy.
                    _ => "true".to_owned(),
                });
                (Scalar::Bool, match_arms(arms))
            }
        })
    }

    fn expression_type(&self, expression: &Expr, scope: &Scopes) -> Result<Scalar> {
        if let Some((_, ty)) = self.place(expression, scope)? {
            return Ok(ty);
        }
        if let Expr::Variable { name } = expression
            && let Some(local) = scope.get(name)
        {
            return Ok(local.ty);
        }
        if let Some((_, ty)) = self.selected_data(expression, scope)? {
            return Ok(ty);
        }
        if let Expr::Binary { op, left, right } = expression
            && let Some(ty) = self.binary_type(*op, left, right, scope)?
        {
            return Ok(ty);
        }
        Ok(self.expression(expression, scope)?.ty)
    }

    /// The type of a binary operation, read from its operator and operand types without rendering
    /// it, as `render_with_effect` decides it; None where only rendering tells. Rendering an
    /// operation asks for its operands' types first, so a type that rendered each operand would
    /// make a long chain such as `a + b + c + ...` take exponential time.
    fn binary_type(
        &self,
        op: Binary,
        left: &Expr,
        right: &Expr,
        scope: &Scopes,
    ) -> Result<Option<Scalar>> {
        Ok(match op {
            // Every comparison and logical operator renders as a boolean, bigint operands
            // included.
            Binary::Lt
            | Binary::Le
            | Binary::Gt
            | Binary::Ge
            | Binary::Eq
            | Binary::Ne
            | Binary::RustEq
            | Binary::RustNe
            | Binary::And
            | Binary::Or => Some(Scalar::Bool),
            // Arithmetic is a number unless an operand is a bigint.
            _ => {
                let bigint = Scalar::bigint();
                if self.expression_type(left, scope)? == bigint
                    || self.expression_type(right, scope)? == bigint
                {
                    None
                } else {
                    Some(Scalar::F64)
                }
            }
        })
    }

    fn array_module(&self) -> &str {
        self.array_helpers.get_or_init(|| {
            let mut name = String::from("__tsr_array_ops");
            while self.uses_global_name(&name) {
                name.push('_');
            }
            name
        })
    }

    fn typed_module(&self) -> &str {
        self.typed_helpers.get_or_init(|| {
            let mut name = String::from("__tsr_typed_ops");
            while self.uses_global_name(&name) {
                name.push('_');
            }
            name
        })
    }

    /// The conversion of a number to a typed array's element type (ToUint8, ToUint32, ToInt32).
    fn typed_conversion(&self, kind: crate::types::Typed, value: &str) -> String {
        let (fragment, method) = match kind {
            crate::types::Typed::U8 | crate::types::Typed::View => ("typed_u8", "to_u8"),
            crate::types::Typed::U8Clamped => ("typed_u8_clamped", "to_u8_clamped"),
            crate::types::Typed::I8 => ("typed_i8", "to_i8"),
            crate::types::Typed::U16 => ("typed_u16", "to_u16"),
            crate::types::Typed::I16 => ("typed_i16", "to_i16"),
            crate::types::Typed::U32 => ("typed_u32", "to_u32"),
            crate::types::Typed::I32 => ("typed_i32", "to_i32"),
            crate::types::Typed::F16 => {
                return format!(
                    "{} as f32",
                    self.math_call("f16round", &["math_f16round"], value)
                );
            }
            // A number stored in a Float32Array rounds to the nearest single (ties to even,
            // NaN and -0 kept), which `as f32` does; a Float64Array stores it as it is.
            crate::types::Typed::F32 => return format!("({value}) as f32"),
            crate::types::Typed::F64 => return value.to_owned(),
            // A bigint stored in a BigInt64Array or BigUint64Array keeps its low 64 bits.
            crate::types::Typed::U64 => return format!("self::__tsr_bigint::to_u64(&{value})"),
            crate::types::Typed::I64 => {
                return format!("self::__tsr_bigint::to_u64(&{value}) as i64");
            }
        };
        self.require_helpers(&[fragment]);
        format!("self::{}::{method}({value})", self.typed_module())
    }

    /// A changeable array or typed array local (or changed parameter), with its type.
    fn mutable_sequence(&self, name: &str, scope: &Scopes, what: &str) -> Result<(String, Scalar)> {
        let Some(local) = scope.get(name).filter(|local| local.mutable) else {
            return invalid(format!(
                "{what} requires a mutable local or changed parameter: {name}"
            ));
        };
        let emitted = self.emitted_name(name, scope);
        // An optional array or typed array (`list![i] = v`): the value it holds, or a panic.
        if let Some(defined) = local.ty.defined().filter(|ty| ty.is_sequence()) {
            return Ok((
                format!("(*{emitted}.as_mut().expect(\"value is not undefined\"))"),
                defined,
            ));
        }
        if !local.ty.is_sequence() {
            return invalid(format!("{what} requires an array or typed array"));
        }
        Ok((emitted.to_owned(), local.ty))
    }

    /// `left op right` for a compound element assignment of numbers.
    fn numeric_operation(&self, op: Binary, left: &str, right: &str) -> String {
        if op.is_bitwise() {
            self.integer_call(op, left, right)
        } else {
            format!("{left} {op} {right}")
        }
    }

    fn decode_module(&self) -> &str {
        self.decode_helper.get_or_init(|| {
            let mut name = String::from("__tsr_decode_text");
            while self.uses_global_name(&name) {
                name.push('_');
            }
            name
        })
    }

    fn data_view_module(&self) -> &str {
        self.data_view_helper.get_or_init(|| {
            let mut name = String::from("__tsr_data_view");
            while self.uses_global_name(&name) {
                name.push('_');
            }
            name
        })
    }

    fn text_module(&self) -> &str {
        self.text_helpers.get_or_init(|| {
            let mut name = String::from("__tsr_text_ops");
            while self.uses_global_name(&name) {
                name.push('_');
            }
            name
        })
    }

    /// A dictionary key written `String(n)` of a number (`this[i]`): the number, rendered, and
    /// the function that formats it when it is not an array index. None for other keys.
    fn number_key(&self, key: &Expr, scope: &Scopes) -> Result<Option<(String, String)>> {
        let Expr::NumberText { value } = key else {
            return Ok(None);
        };
        let number = self
            .expression(value, scope)?
            .expect(Scalar::F64, "number key")?;
        self.require_helpers(&["number_text", "dict_number"]);
        Ok(Some((
            number,
            format!("self::{}::number_text", self.int_module()),
        )))
    }

    /// The groups of a `groupBy`, each in a shared handle.
    fn shared_groups(
        &self,
        (ty, rust): (Scalar, String),
        handle: Scalar,
    ) -> Result<(Scalar, String)> {
        let Some(class) = handle.class_name() else {
            return invalid("the groups of a groupBy are shared through a handle");
        };
        if let (Some(key), Some(_)) = (ty.map_key(), ty.map_value()) {
            let Some(ty) = Scalar::map(key, handle) else {
                return invalid("unsupported groups of Map.groupBy");
            };
            return Ok((ty, format!("({rust}).map_values(self::{class}::of)")));
        }
        self.require_helpers(&["dict_map_values", "dict_keys"]);
        let optional = ty
            .dict_value()
            .is_some_and(|value| value.defined().is_some());
        let value = if optional {
            Scalar::optional(handle)
        } else {
            Some(handle)
        };
        let Some(ty) = value.and_then(Scalar::dict) else {
            return invalid("unsupported groups of Object.groupBy");
        };
        let make = if optional {
            format!("|group| group.map(self::{class}::of)")
        } else {
            format!("self::{class}::of")
        };
        let bare = self.bare_call();
        Ok((ty, format!("({rust}).map_values({make}){bare}")))
    }

    /// What makes a new dictionary one without a prototype, where the console tells.
    fn bare_call(&self) -> &'static str {
        if self.bare_dicts {
            ".without_prototype()"
        } else {
            ""
        }
    }

    fn require_helpers(&self, fragments: &[&'static str]) {
        self.helper_fragments.borrow_mut().extend(fragments);
    }

    fn numeric_arguments(&self, values: &[Expr], scope: &Scopes) -> Result<Vec<String>> {
        values
            .iter()
            .map(|value| {
                self.expression(value, scope)?
                    .expect(Scalar::F64, "numeric argument")
            })
            .collect()
    }

    /// A string Map key or Set value that is a local the later arguments do not assign: it
    /// can be read where the entry is stored, as a borrowed view copied only into a new entry.
    fn borrowed_key(
        &self,
        key_ty: Scalar,
        key: &Expr,
        later: &[&Expr],
        scope: &Scopes,
    ) -> Result<Option<String>> {
        let Expr::Variable { name } = key else {
            return Ok(None);
        };
        if key_ty != Scalar::Text
            || scope.get(name).is_none()
            || later
                .iter()
                .any(|value| crate::effects::expression_assigned(value).contains(name.as_str()))
        {
            return Ok(None);
        }
        self.text_view(key, scope).map(Some)
    }

    fn text_view(&self, expression: &Expr, scope: &Scopes) -> Result<String> {
        // Constants folded across modules may be wrapped in a group.
        let expression = integers::strip(expression);
        if let Expr::Variable { name } = expression
            && let Some(emitted) = scope.emitted(name)
            && scope.text_slices.iter().any(|slice| slice == emitted)
        {
            return Ok(emitted.to_owned());
        }
        if let Expr::TextLiteral { units } = expression {
            return Ok(literals::text_slice(units));
        }
        // A module string constant is a `&[u16]` already.
        if let Expr::Variable { name } = expression
            && scope.get(name).is_none()
            && matches!(
                self.globals.get(name.as_str()),
                Some(Global::Constant(Scalar::Text))
            )
        {
            let emitted = self.emitted_name(name, scope);
            return Ok(if self.loaded_constant(name) {
                format!("{emitted}.as_slice()")
            } else {
                emitted.to_owned()
            });
        }
        if let Some((place, Scalar::Text)) = self.place(expression, scope)? {
            return Ok(format!("{place}.as_slice()"));
        }
        if let Expr::Field { input, name } = expression
            && !self.enums.is_empty()
            && let Some(tag) = self.enum_tag(input, name, scope)?
        {
            return Ok(tag);
        }
        // A capture of a regex match read in place.
        if let Expr::Unwrap { value } = expression
            && let Expr::MatchGet { input, index } = &**value
        {
            let (receiver, ty) = self.receiver(input, scope)?;
            if !ty.is_match() {
                return invalid("capture read requires a regex match");
            }
            return Ok(format!(
                "{receiver}.slice({index}).expect({UNWRAP_MESSAGE})"
            ));
        }
        // A trimmed string read in place: the part of its input that trimming keeps.
        if let Expr::TextOp { op, input, args } = expression
            && args.is_empty()
            && let Some((start, end)) = match op {
                crate::ir::TextOp::Trim => Some((true, true)),
                crate::ir::TextOp::TrimStart => Some((true, false)),
                crate::ir::TextOp::TrimEnd => Some((false, true)),
                _ => None,
            }
        {
            let input = self.text_view(input, scope)?;
            self.require_helpers(&["trimmed", "text_space"]);
            return Ok(format!(
                "self::{}::trimmed({input}, {start}, {end})",
                self.text_module()
            ));
        }
        // `text ?? 'fallback'` of a local or field read in place; the fallback is a literal or
        // local, which has no effect to defer.
        if let Expr::ByteFallback { left, right } = expression
            && matches!(&**right, Expr::TextLiteral { .. } | Expr::Variable { .. })
            && self.expression_type(right, scope)? == Scalar::Text
            && let Some((place, Scalar::OptionalText)) = self.place(left, scope)?
        {
            let fallback = self.text_view(right, scope)?;
            return Ok(format!("{place}.as_deref().unwrap_or({fallback})"));
        }
        // A narrowed optional string read in place, without copying it.
        if let Expr::Unwrap { value } = expression
            && let Some((place, Scalar::OptionalText)) = self.place(value, scope)?
        {
            return Ok(format!("{place}.as_deref().expect({UNWRAP_MESSAGE})"));
        }
        let value = self
            .expression(expression, scope)?
            .expect(Scalar::Text, "string receiver")?;
        Ok(format!("({value}).as_slice()"))
    }

    // In table[row][column](args), evaluating column precedes the failure
    // to read a missing row. Arguments are evaluated only after that read.
    fn handler_lookup(&self, callee: &Expr, scope: &Scopes) -> Result<Rendered> {
        if let Expr::DictGet {
            input,
            key,
            nullable,
        } = callee
            && let Expr::Unwrap { value } = &**input
            && matches!(&**value, Expr::DictGet { .. })
            && self.expression_type(key, scope)? == Scalar::Text
        {
            let row = self.expression(value, scope)?;
            let Some(element) = row.ty.defined().and_then(Scalar::dict_value) else {
                return invalid("handler lookup needs a dictionary row");
            };
            let column = self
                .owned_value(key, scope)?
                .expect(Scalar::Text, "column")?;
            let table = self.fresh_local_name("__tsr_row", scope);
            let index = self.fresh_local_name("__tsr_column", scope);
            let checked = self.must_propagate(&format!(
                r#"{table}.ok_or_else(|| {{
                    let mut message = "Cannot read properties of undefined (reading '".encode_utf16().collect::<::std::vec::Vec<u16>>();
                    message.extend_from_slice(&{index});
                    message.extend("')".encode_utf16());
                    self::__tsr_error::Error::new("TypeError", message)
                }})"#
            ))?;
            let (ty, read) =
                Self::lookup_result(element, format!("{checked}.get(&{index})"), *nullable)?;
            return Ok(Rendered {
                ty,
                rust: format!(
                    "{{ let ({table}, {index}) = ({}, {column}); {read} }}",
                    row.rust
                ),
            });
        }
        self.expression(callee, scope)
    }

    // An absent key is undefined. Only flatten the outer Option when a stored
    // empty value also means undefined, so that Some(None) can represent null.
    fn lookup_result(value: Scalar, read: String, nullable: bool) -> Result<(Scalar, String)> {
        if !nullable && value.defined().is_some() {
            return Ok((value, format!("{read}.flatten()")));
        }
        let Some(optional) = Scalar::optional(value) else {
            return invalid(format!("{value} cannot be optional"));
        };
        Ok((optional, read))
    }

    fn checked_number_text(&self, call: String, message: &str, propagate: bool) -> Result<String> {
        let checked = format!(
            "{call}.ok_or_else(|| self::__tsr_error::Error::new(\"RangeError\", \"{message}\".encode_utf16().collect()))"
        );
        if propagate {
            self.must_propagate(&checked)
        } else {
            Ok(checked)
        }
    }

    fn typed_copy_result(&self, call: String) -> Result<String> {
        if self.catches {
            self.must_propagate(&format!("{call}.map_err(|()| self::__tsr_error::Error::new(\"RangeError\", \"offset is out of bounds\".encode_utf16().collect()))"))
        } else {
            Ok(format!(
                "{call}.unwrap_or_else(|()| self::__tsr_uncaught::fail(format_args!(\"RangeError: offset is out of bounds\")))"
            ))
        }
    }

    fn array_length(&self, length: &Expr, from: bool, scope: &Scopes) -> Result<String> {
        let checked = self.catches && crate::effects::array_length_throws(length, from);
        let value = self
            .expression(length, scope)?
            .expect(Scalar::F64, "array length")?;
        self.require_helpers(&["array_length"]);
        let call = format!(
            "self::{}::array_length({value}, {from})",
            self.array_module()
        );
        if checked {
            self.must_propagate(&format!("{call}.map_err(|()| self::__tsr_error::Error::new(\"RangeError\", \"Invalid array length\".encode_utf16().collect()))"))
        } else {
            Ok(format!(
                "{call}.unwrap_or_else(|()| self::__tsr_uncaught::fail(format_args!(\"RangeError: Invalid array length\")))"
            ))
        }
    }

    fn expression(&self, expr: &Expr, scope: &Scopes) -> Result<Rendered> {
        self.render_expression(expr, scope, false)
    }

    fn render_expression(
        &self,
        expr: &Expr,
        scope: &Scopes,
        parenthesize: bool,
    ) -> Result<Rendered> {
        self.render_with_effect(expr, scope, parenthesize, true)
    }

    fn render_with_effect(
        &self,
        expr: &Expr,
        scope: &Scopes,
        parenthesize: bool,
        propagate: bool,
    ) -> Result<Rendered> {
        if let Some(predicate) = self.held_predicate(expr, scope)? {
            return Ok(predicate);
        }
        let wrap = |source: String| {
            if parenthesize {
                format!("({source})")
            } else {
                source
            }
        };
        let binary_source = |left: String, op: Binary, right: String| {
            // `x / x`, `x - x` and `x === x` are meaningful in JavaScript (NaN), but Clippy's
            // `eq_op` rejects equal operands; a call on one side hides the equality from it.
            let left = if left == right && !matches!(op, Binary::Add | Binary::Mul) {
                format!("::core::convert::identity({})", integers::unparen(&left))
            } else {
                left
            };
            // `x >= a && x < b` of plain operands is a range test (Clippy's
            // manual_range_contains); `||` of the negated tests stays as written (for NaN the
            // range form differs), with one operand hidden from the lint.
            if let Some(rust) = range_test(&left, op, &right)
                .or_else(|| length_comparison(&left, &op.to_string(), &right))
            {
                return wrap(rust);
            }
            // A leading block (or `match`, `if`) in an ungrouped tail can be parsed as a
            // statement.
            if !parenthesize
                && (left.starts_with('{') || left.starts_with("match ") || left.starts_with("if "))
            {
                format!("({left}) {op} {right}")
            } else {
                wrap(format!("{left} {op} {right}"))
            }
        };
        if crate::effects::is_generator_expression(expr) {
            let rendered = self.generator_expression(expr, scope, propagate)?;
            return Ok(Rendered {
                rust: if parenthesize {
                    wrap(rendered.rust)
                } else {
                    rendered.rust
                },
                ty: rendered.ty,
            });
        }
        if crate::effects::is_promise_expression(expr) {
            let rendered = self.promise_expression(expr, scope, propagate)?;
            return Ok(Rendered {
                rust: if parenthesize && !rendered.rust.ends_with(".await") {
                    wrap(rendered.rust)
                } else {
                    rendered.rust
                },
                ty: rendered.ty,
            });
        }
        if let Some((ty, rust)) = self.int_fast_path(expr, scope, parenthesize)? {
            return Ok(Rendered { ty, rust });
        }
        let (ty, rust) = match expr {
            Expr::Async { .. }
            | Expr::Await { .. }
            | Expr::PromiseValue { .. }
            | Expr::PromiseDirect { .. }
            | Expr::ResolverOf { .. }
            | Expr::PromiseOf { .. }
            | Expr::DynamicImport { .. }
            | Expr::ImportMissing { .. }
            | Expr::PromiseReject { .. }
            | Expr::NewError { .. }
            | Expr::CaughtError { .. }
            | Expr::ErrorObject { .. }
            | Expr::PrimitiveReason { .. }
            | Expr::PromiseNew { .. }
            | Expr::Settle { .. }
            | Expr::PromiseTry { .. }
            | Expr::PromiseThen { .. }
            | Expr::PromiseFinally { .. }
            | Expr::PromiseCombine { .. }
            | Expr::PromiseAllTuple { .. }
            | Expr::Detached { .. }
            | Expr::QueueMicrotask { .. }
            | Expr::SetTimeout { .. } => unreachable!("promise expressions are rendered above"),
            Expr::Generator { .. }
            | Expr::GenNext { .. }
            | Expr::GenTake { .. }
            | Expr::GenReturn { .. }
            | Expr::GenDrain { .. }
            | Expr::GenIterable { .. }
            | Expr::GenIterate { .. }
            | Expr::GenFromArray { .. }
            | Expr::GenEntries { .. }
            | Expr::GenMethods { .. }
            | Expr::Yield { .. }
            | Expr::YieldFrom { .. }
            | Expr::GenResume { .. }
            | Expr::StepDone { .. }
            | Expr::StepValue { .. }
            | Expr::StepNew { .. }
            | Expr::GenAsyncFrom { .. }
            | Expr::GenErase { .. } => {
                unreachable!("generator expressions are rendered above")
            }
            Expr::Literal { ty, value } => (*ty, literal(*ty, value)?),
            Expr::NonFinite { value } => (
                Scalar::F64,
                match value {
                    crate::ir::NonFinite::Nan => "f64::NAN",
                    crate::ir::NonFinite::Infinity => "f64::INFINITY",
                    crate::ir::NonFinite::NegativeInfinity => "f64::NEG_INFINITY",
                }
                .to_owned(),
            ),
            Expr::Variable { name } => {
                let ty = scope
                    .get(name)
                    .map(|local| local.ty)
                    .or_else(|| match self.globals.get(name.as_str()) {
                        Some(Global::Constant(ty)) => Some(*ty),
                        _ => None,
                    })
                    .ok_or_else(|| {
                        CompileError::InvalidIr(format!("unknown scalar binding: {name:?}"))
                    })?;
                if ty.is_collection() {
                    return invalid(format!(
                        "array or dictionary {name} can only be read, iterated, passed or returned"
                    ));
                }
                if ty.has_function() {
                    return invalid(format!(
                        "function value {name} can only be called or passed as an argument"
                    ));
                }
                let global_text = ty == Scalar::Text && scope.get(name).is_none();
                // A parameter the body reassigns is read once, into the local that replaces it.
                let rebound = name.starts_with("__tsr_in_")
                    && scope.get(name).is_some_and(|local| !local.borrowed);
                let loaded = scope.get(name).is_none()
                    && matches!(ty, Scalar::F64 | Scalar::Bool)
                    && self.loaded_constant(name);
                let global_data = scope.get(name).is_none() && is_data(ty) && !ty.is_owned();
                let name = self.emitted_name(name, scope);
                let value = if global_text {
                    format!("{name}.to_vec()")
                } else if loaded {
                    // (A call, not `*`: a method of the value may follow.)
                    format!("{name}.__tsr_value()")
                } else if global_data {
                    // A copied value read out of its `LazyLock`.
                    format!("*{name}")
                } else if ty.is_owned()
                    && !rebound
                    && !self.move_now.borrow().iter().any(|moved| moved == name)
                {
                    format!("{name}.clone()")
                } else {
                    name.to_owned()
                };
                (ty, value)
            }
            Expr::Group { value } => {
                let value = self.render_expression(value, scope, parenthesize)?;
                (value.ty, value.rust)
            }
            Expr::ArrayLiteral { ty, items } => {
                let Some(element) = ty.element() else {
                    return invalid("array literal requires an array type");
                };
                let items = items
                    .iter()
                    .map(|item| {
                        self.owned_value(item, scope)?
                            .expect(element, "array element")
                    })
                    .collect::<Result<Vec<_>>>()?;
                let rust = if items.is_empty() {
                    format!("::std::vec::Vec::<{element}>::new()")
                } else {
                    format!("::std::vec![{}]", items.join(", "))
                };
                (*ty, rust)
            }
            Expr::RegExpLiteral { regex } => self.regexp_literal(*regex)?,
            Expr::RegExpNew {
                pattern,
                flags,
                checked,
            } => self.regexp_new(pattern, flags.as_deref(), *checked, scope, propagate)?,
            Expr::RegExpCall { op, args } => self.regexp_call(*op, args, scope, propagate)?,
            Expr::RegexCall {
                op,
                regex,
                input,
                args,
            } => {
                if *regex >= self.regexes.len() {
                    return invalid("unknown regular expression");
                }
                if let (RegexOp::Replace, [replacement]) = (op, args.as_slice())
                    && let Some(rust) =
                        self.literal_replace(&self.regexes[*regex], input, replacement, scope)?
                {
                    return Ok(Rendered {
                        ty: Scalar::Text,
                        rust,
                    });
                }
                self.used_regexes.borrow_mut().insert(*regex);
                let re = format!("&__TSR_REGEX_{regex}");
                let input = self.text_view(input, scope)?;
                let call = |name: &str, rest: &str| {
                    format!("self::__tsr_regex::{name}({re}, {input}{rest})")
                };
                match (op, args.as_slice()) {
                    (RegexOp::Test, []) => (Scalar::Bool, call("test", "")),
                    (RegexOp::Search, []) => (Scalar::F64, call("search", "")),
                    (RegexOp::Replace, [replacement]) => {
                        let replacement = self.text_view(replacement, scope)?;
                        (Scalar::Text, call("replace", &format!(", {replacement}")))
                    }
                    (RegexOp::ReplaceWith, [closure]) => {
                        (Scalar::Text, self.replace_with(&re, input, closure, scope)?)
                    }
                    (RegexOp::Split, []) => (Scalar::TextArray, call("split", ", None")),
                    (RegexOp::Split, [limit]) => {
                        let limit = self
                            .expression(limit, scope)?
                            .expect(Scalar::F64, "split limit")?;
                        (
                            Scalar::TextArray,
                            call(
                                "split",
                                &format!(", Some(self::__tsr_regex::limit({limit}))"),
                            ),
                        )
                    }
                    (RegexOp::MatchGlobal, []) => {
                        let ty =
                            Scalar::optional(Scalar::TextArray).expect("arrays can be optional");
                        (ty, call("match_global", ""))
                    }
                    (RegexOp::Exec, []) => {
                        let ty = Scalar::optional(Scalar::parse("match").expect("match type"))
                            .expect("matches can be optional");
                        (ty, call("exec_match", ""))
                    }
                    (RegexOp::MatchAll, []) => {
                        let ty = Scalar::array(Scalar::parse("match").expect("match type"))
                            .expect("matches form arrays");
                        (ty, call("match_all", ""))
                    }
                    _ => return invalid("unsupported regular expression call shape"),
                }
            }
            Expr::TextOp { op, input, args } => {
                use crate::ir::TextOp as T;
                let module = self.text_module().to_owned();
                let number = |index: usize, default: &str| -> Result<String> {
                    match args.get(index) {
                        Some(arg) => self
                            .expression(arg, scope)?
                            .expect(Scalar::F64, "numeric argument"),
                        None => Ok(default.to_owned()),
                    }
                };
                let text = |index: usize, default: &str| -> Result<String> {
                    match args.get(index) {
                        Some(arg) => self.text_view(arg, scope),
                        None => Ok(default.to_owned()),
                    }
                };
                let arity = match op {
                    T::Trim
                    | T::TrimStart
                    | T::TrimEnd
                    | T::Upper
                    | T::Lower
                    | T::ParseFloat
                    | T::ToNumber
                    | T::CodePoints
                    | T::Nfc
                    | T::Nfd
                    | T::Nfkc
                    | T::Nfkd
                    | T::IsWellFormed
                    | T::ToWellFormed
                    | T::RegExpEscape => 0,
                    T::Repeat | T::Index | T::At | T::Normalize => 1,
                    _ => 2,
                };
                if args.len() > arity {
                    return invalid("too many arguments for string operation");
                }
                let view = self.text_view(input, scope)?;
                if *op == T::Index
                    && let [index] = args.as_slice()
                    && self.int_expression(index, scope)?.is_some()
                {
                    // One code unit at an integer index, without converting the index.
                    let read = self.element_at(&view, index, ".copied()", scope)?;
                    return Ok(Rendered {
                        ty: Scalar::OptionalText,
                        rust: format!("{read}.map(|unit| ::std::vec![unit])"),
                    });
                }
                if *op == T::Normalize {
                    let form = text(0, "&[78, 70, 67]")?;
                    let call = format!(
                        "self::__tsr_normalize::checked_form({view}, {form}).map_err(|invalid| if invalid {{ self::__tsr_error::Error::new(\"RangeError\", \"The normalization form should be one of NFC, NFD, NFKC, NFKD.\".encode_utf16().collect()) }} else {{ self::__tsr_error::Error::range(::core::option::Option::None) }})"
                    );
                    let rust = if propagate {
                        self.must_propagate(&call)?
                    } else {
                        call
                    };
                    return Ok(Rendered {
                        ty: Scalar::Text,
                        rust,
                    });
                }
                if matches!(op, T::ReplaceWith | T::ReplaceAllWith) {
                    let [pattern, closure] = args.as_slice() else {
                        return invalid(
                            "replace with a function requires a pattern and a callback",
                        );
                    };
                    let pattern = self.text_view(pattern, scope)?;
                    let rust = self.replace_text_with(
                        *op == T::ReplaceAllWith,
                        view,
                        pattern,
                        closure,
                        scope,
                    )?;
                    return Ok(Rendered {
                        ty: Scalar::Text,
                        rust,
                    });
                }
                if let Some((compose, compatibility)) = match op {
                    T::Nfc => Some((true, false)),
                    T::Nfd => Some((false, false)),
                    T::Nfkc => Some((true, true)),
                    T::Nfkd => Some((false, true)),
                    _ => None,
                } {
                    let rust = if (self.current_fallible.get() || self.catching())
                        && crate::effects::text_op_throws(*op, input, args)
                    {
                        // The RangeError fails like a throw.
                        let call = format!(
                            "self::__tsr_normalize::checked({view}, {compose}, {compatibility}).map_err(|()| self::__tsr_error::Error::range(::core::option::Option::None))"
                        );
                        if propagate {
                            self.must_propagate(&call)?
                        } else {
                            call
                        }
                    } else {
                        format!(
                            "self::__tsr_normalize::normalize({view}, {compose}, {compatibility})"
                        )
                    };
                    return Ok(Rendered {
                        ty: Scalar::Text,
                        rust,
                    });
                }
                let helpers: &[&'static str] = match op {
                    T::Trim | T::TrimStart | T::TrimEnd => {
                        &["trim", "trimmed", "text_space", "text_vec"]
                    }
                    T::Upper | T::Lower => &["change_case", "text_vec"],
                    T::Substring => &["substring", "text_clamped", "text_integer", "text_vec"],
                    T::Substr => &["substr", "text_integer", "text_vec"],
                    T::PadStart | T::PadEnd => &["pad", "text_integer", "text_vec"],
                    T::Repeat => &["repeat", "text_integer", "text_vec"],
                    T::LastIndexOf => &["last_index_of", "text_clamped", "text_integer"],
                    T::Split => &["split_text", "text_vec"],
                    T::ParseInt => &["parse_int", "text_space", "text_vec"],
                    T::ParseFloat => &["parse_float", "text_space"],
                    T::Index => &["text_index", "text_vec"],
                    T::At => &["relative_at", "text_integer", "text_vec"],
                    T::CodePoints => &["code_points"],
                    T::IsWellFormed => &["is_well_formed"],
                    T::ToWellFormed => &["to_well_formed", "text_vec"],
                    T::RegExpEscape => &["regexp_escape", "text_vec"],
                    T::Replace | T::ReplaceAll => {
                        &["replace_text", "find_positions", "find_units", "text_vec"]
                    }
                    T::Nfc
                    | T::Nfd
                    | T::Nfkc
                    | T::Nfkd
                    | T::Normalize
                    | T::ReplaceWith
                    | T::ReplaceAllWith => &[],
                    T::ToNumber => &["to_number", "text_space"],
                };
                if matches!(op, T::Repeat | T::PadStart | T::PadEnd)
                    && self.catches
                    && (self.current_fallible.get() || self.catching())
                    && crate::effects::text_op_throws(*op, input, args)
                {
                    // In a module that catches errors, the RangeError fails like a throw.
                    let call = if matches!(op, T::Repeat) {
                        self.require_helpers(&[
                            "repeat_checked",
                            "text_integer",
                            "text_vec",
                            "number_text",
                        ]);
                        format!(
                            "self::{module}::repeat_checked({view}, {}).map_err(|count| self::__tsr_error::Error::range(count.map(self::{}::number_text)))",
                            number(0, "0.0_f64")?,
                            self.int_module()
                        )
                    } else {
                        self.require_helpers(&["pad_checked", "text_integer", "text_vec"]);
                        format!(
                            "self::{module}::pad_checked({view}, {}, {}, {}).map_err(|_| self::__tsr_error::Error::range(::core::option::Option::None))",
                            number(0, "0.0_f64")?,
                            text(1, "&[32]")?,
                            matches!(op, T::PadStart)
                        )
                    };
                    return Ok(Rendered {
                        ty: Scalar::Text,
                        rust: if propagate {
                            self.must_propagate(&call)?
                        } else {
                            call
                        },
                    });
                }
                self.require_helpers(helpers);
                let (ty, call) = match op {
                    T::Trim => (Scalar::Text, format!("trim({view}, true, true)")),
                    T::TrimStart => (Scalar::Text, format!("trim({view}, true, false)")),
                    T::TrimEnd => (Scalar::Text, format!("trim({view}, false, true)")),
                    T::Upper => (Scalar::Text, format!("change_case({view}, true)")),
                    T::Lower => (Scalar::Text, format!("change_case({view}, false)")),
                    T::Substr => (
                        Scalar::Text,
                        format!(
                            "substr({view}, {}, {})",
                            number(0, "0.0_f64")?,
                            number(1, "::core::primitive::f64::INFINITY")?
                        ),
                    ),
                    T::Substring => (
                        Scalar::Text,
                        format!(
                            "substring({view}, {}, {})",
                            number(0, "0.0_f64")?,
                            number(1, "::core::primitive::f64::INFINITY")?
                        ),
                    ),
                    T::PadStart | T::PadEnd => (
                        Scalar::Text,
                        format!(
                            "pad({view}, {}, {}, {})",
                            number(0, "0.0_f64")?,
                            text(1, "&[32]")?,
                            matches!(op, T::PadStart)
                        ),
                    ),
                    T::Repeat => (
                        Scalar::Text,
                        format!("repeat({view}, {})", number(0, "0.0_f64")?),
                    ),
                    T::LastIndexOf => (
                        Scalar::F64,
                        format!(
                            "last_index_of({view}, {}, {})",
                            text(0, "&[117, 110, 100, 101, 102, 105, 110, 101, 100]")?,
                            number(1, "::core::primitive::f64::NAN")?
                        ),
                    ),
                    T::Split => {
                        let limit = match args.get(1) {
                            Some(_) => format!("::core::option::Option::Some({})", number(1, "")?),
                            None => "::core::option::Option::None".to_owned(),
                        };
                        let Some(separator) = args.first() else {
                            return invalid("split without a separator is unsupported");
                        };
                        let separator = self.text_view(separator, scope)?;
                        (
                            Scalar::TextArray,
                            format!("split({view}, {separator}, {limit})"),
                        )
                    }
                    T::ParseInt => (
                        Scalar::F64,
                        format!("parse_int({view}, {})", number(0, "0.0_f64")?),
                    ),
                    T::ParseFloat => (Scalar::F64, format!("parse_float({view})")),
                    T::Index => (
                        Scalar::OptionalText,
                        format!("index_at({view}, {})", number(0, "0.0_f64")?),
                    ),
                    T::At => (
                        Scalar::OptionalText,
                        format!("relative_at({view}, {})", number(0, "0.0_f64")?),
                    ),
                    T::ToNumber => (Scalar::F64, format!("to_number({view})")),
                    T::CodePoints => (Scalar::TextArray, format!("code_points({view})")),
                    T::IsWellFormed => (Scalar::Bool, format!("is_well_formed({view})")),
                    T::ToWellFormed => (Scalar::Text, format!("to_well_formed({view})")),
                    T::RegExpEscape => (Scalar::Text, format!("regexp_escape({view})")),
                    T::Replace | T::ReplaceAll => {
                        let [pattern, replacement] = args.as_slice() else {
                            return invalid("replace requires a pattern and a replacement");
                        };
                        let pattern = self.text_view(pattern, scope)?;
                        let replacement = self.text_view(replacement, scope)?;
                        (
                            Scalar::Text,
                            format!(
                                "replace_text({view}, {pattern}, {replacement}, {})",
                                *op == T::ReplaceAll
                            ),
                        )
                    }
                    T::Nfc
                    | T::Nfd
                    | T::Nfkc
                    | T::Nfkd
                    | T::Normalize
                    | T::ReplaceWith
                    | T::ReplaceAllWith => {
                        unreachable!("normalization and replace-with are rendered above")
                    }
                };
                (ty, format!("self::{module}::{call}"))
            }
            Expr::NumberRadix { value, radix } => {
                if !(2..=36).contains(radix) || *radix == 10 {
                    return invalid("toString radix must be a literal from 2 to 36 other than 10");
                }
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::F64, "number")?;
                self.require_helpers(&["radix_text", "text_integer", "text_vec"]);
                let module = self.text_module();
                (
                    Scalar::Text,
                    format!("self::{module}::radix_text({value}, {radix}_f64)"),
                )
            }
            Expr::NumberRadixValue { value, radix } => {
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::F64, "number")?;
                let radix = self
                    .expression(radix, scope)?
                    .expect(Scalar::F64, "radix")?;
                self.require_helpers(&["radix_text", "text_integer", "text_vec", "number_text"]);
                let text = self.text_module();
                let int = self.int_module();
                let number = self.fresh_pattern_name("__tsr_number");
                let base = self.fresh_pattern_name("__tsr_radix");
                if self.catches {
                    let call = format!(
                        "{{ let {number}: f64 = {value}; let {base}: f64 = {radix}; \
                        (2.0..=36.0).contains(&{base}.trunc()).then(|| if {base}.trunc() == 10.0 {{ self::{int}::number_text({number}) }} \
                        else {{ self::{text}::radix_text({number}, {base}) }}) }}"
                    );
                    return Ok(Rendered {
                        ty: Scalar::Text,
                        rust: self.checked_number_text(
                            call,
                            "toString() radix argument must be between 2 and 36",
                            propagate,
                        )?,
                    });
                }
                (
                    Scalar::Text,
                    format!(
                        "{{ let {number}: f64 = {value}; let {base}: f64 = {radix}; \
                         if {base}.trunc() == 10.0 {{ self::{int}::number_text({number}) }} \
                         else {{ self::{text}::radix_text({number}, {base}) }} }}"
                    ),
                )
            }
            Expr::Inspect { .. } => {
                return invalid("an inspected value is only a console argument");
            }
            Expr::JsonStringify {
                value,
                shape,
                space,
                spacetext,
                optional,
                dynamic,
                replacer,
                keys,
            } => (
                if *optional {
                    Scalar::OptionalText
                } else {
                    Scalar::Text
                },
                self.json_stringify(
                    value,
                    shape,
                    json::JsonOptions {
                        space: space.as_deref(),
                        space_text: *spacetext,
                        optional: *optional,
                        dynamic: *dynamic,
                        replacer: replacer.as_deref(),
                        keys: keys.as_deref(),
                        propagate,
                    },
                    scope,
                )?,
            ),
            Expr::NumberFormat { op, value, digits } => {
                use crate::ir::NumberFormat as F;
                let checked = self.catches && crate::effects::format_throws(*op, digits.as_deref());
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::F64, "number")?;
                let digits = digits
                    .as_deref()
                    .map(|digits| {
                        self.expression(digits, scope)?
                            .expect(Scalar::F64, "digits")
                    })
                    .transpose()?;
                let int = self.int_module();
                let (fragment, call, message) = match (op, digits) {
                    (F::Precision, None) => {
                        self.require_helpers(&["number_text"]);
                        return Ok(Rendered {
                            ty: Scalar::Text,
                            rust: wrap(format!("self::{int}::number_text({value})")),
                        });
                    }
                    (F::Precision, Some(digits)) => (
                        "number_precision",
                        format!("number_precision({value}, {digits})"),
                        "toPrecision() argument must be between 1 and 100",
                    ),
                    (F::Fixed, digits) => (
                        "number_fixed",
                        format!(
                            "number_fixed({value}, {})",
                            digits.as_deref().unwrap_or("0.0_f64")
                        ),
                        "toFixed() digits argument must be between 0 and 100",
                    ),
                    (F::Exponential, digits) => (
                        "number_exponential",
                        format!(
                            "number_exponential({value}, {})",
                            digits.map_or_else(
                                || String::from("::core::option::Option::None"),
                                |digits| format!("::core::option::Option::Some({digits})")
                            )
                        ),
                        "toExponential() argument must be between 0 and 100",
                    ),
                };
                self.require_helpers(&["number_text", "number_digits", fragment]);
                if checked {
                    return Ok(Rendered {
                        ty: Scalar::Text,
                        rust: self.checked_number_text(
                            format!("self::{int}::{call}"),
                            message,
                            propagate,
                        )?,
                    });
                }
                (
                    Scalar::Text,
                    format!(
                        "self::{int}::{call}.unwrap_or_else(|| self::__tsr_uncaught::fail(format_args!(\"RangeError: {message}\")))"
                    ),
                )
            }
            Expr::NumberTest { op, value } => {
                use crate::ir::NumberTest as N;
                let value = self
                    .render_expression(value, scope, true)?
                    .expect(Scalar::F64, "number")?;
                // `fract` is NaN for NaN and infinities, so the comparison also rejects them.
                let rust = match op {
                    N::Finite => format!("{value}.is_finite()"),
                    N::Nan => format!("{value}.is_nan()"),
                    N::Integer => wrap(format!("{value}.fract() == 0.0")),
                    N::SafeInteger => {
                        self.require_helpers(&["safe_integer"]);
                        format!("self::{}::safe_integer({value})", self.int_module())
                    }
                };
                (Scalar::Bool, rust)
            }
            Expr::ArrayJoin { input, separator } => {
                let ty = self.expression_type(input, scope)?;
                let optional = ty.element().and_then(Scalar::defined);
                let nested = optional.and_then(Scalar::defined);
                let module = self.int_module();
                // The join of `items` by `separator`, both Rust expressions.
                type Join<'a> = Box<dyn Fn(&str, &str) -> String + 'a>;
                let join: Join = match ty.element() {
                    Some(Scalar::Text) => Box::new(|items: &str, separator: &str| {
                        format!("{items}.join({separator})")
                    }),
                    // `null` and `undefined` elements join as empty strings.
                    Some(_) if optional == Some(Scalar::Text) => {
                        Box::new(|items: &str, separator: &str| {
                            format!(
                                "{items}.iter().map(|value| value.as_deref().unwrap_or(&[])).collect::<::std::vec::Vec<&[u16]>>().join({separator})"
                            )
                        })
                    }
                    Some(_) if nested == Some(Scalar::Text) => {
                        Box::new(|items: &str, separator: &str| {
                            format!(
                                "{items}.iter().map(|value| value.as_ref().and_then(|value| value.as_deref()).unwrap_or(&[])).collect::<::std::vec::Vec<&[u16]>>().join({separator})"
                            )
                        })
                    }
                    Some(_) if matches!(nested.or(optional), Some(Scalar::F64 | Scalar::Bool)) => {
                        let map = if nested.or(optional) == Some(Scalar::F64) {
                            self.require_helpers(&["number_text"]);
                            format!("self::{module}::number_text")
                        } else {
                            "|b| if b { \"true\" } else { \"false\" }.encode_utf16().collect::<::std::vec::Vec<u16>>()".to_owned()
                        };
                        let flatten = if nested.is_some() { ".flatten()" } else { "" };
                        Box::new(move |items: &str, separator: &str| {
                            format!(
                                "{items}.iter().map(|value| value{flatten}.map({map}).unwrap_or_default()).collect::<::std::vec::Vec<_>>().join({separator})"
                            )
                        })
                    }
                    Some(Scalar::F64) => {
                        self.require_helpers(&["number_text"]);
                        Box::new(move |items: &str, separator: &str| {
                            format!(
                                "{items}.iter().map(|value| self::{module}::number_text(*value)).collect::<::std::vec::Vec<_>>().join({separator})"
                            )
                        })
                    }
                    Some(Scalar::Bool) => Box::new(|items: &str, separator: &str| {
                        format!(
                            "{items}.iter().map(|value| if *value {{ \"true\" }} else {{ \"false\" }}.encode_utf16().collect::<::std::vec::Vec<u16>>()).collect::<::std::vec::Vec<_>>().join({separator})"
                        )
                    }),
                    Some(element) if element == Scalar::bigint() => {
                        Box::new(|items: &str, separator: &str| {
                            format!(
                                "{items}.iter().map(|value| self::__tsr_bigint::to_text(value, 10.0)).collect::<::std::vec::Vec<_>>().join({separator})"
                            )
                        })
                    }
                    Some(element) if element == Scalar::date() => {
                        self.require_helpers(&["host_date_text"]);
                        Box::new(|items: &str, separator: &str| {
                            format!(
                                "{items}.iter().map(|value| self::__tsr_host_localtime::to_string(value.time())).collect::<::std::vec::Vec<_>>().join({separator})"
                            )
                        })
                    }
                    _ => return invalid("join supports string, number, boolean and Date arrays"),
                };
                if let Expr::Load { target } = &**input {
                    // An array in a field is joined under its lock, without copying it out.
                    let (operands, separator) =
                        self.locked_text(separator, "__tsr_separator", scope)?;
                    let (_, rust) =
                        self.load_view(target, operands, |items| join(items, &separator), scope)?;
                    (Scalar::Text, rust)
                } else {
                    let items = self.array_view(input, scope)?;
                    let separator = self.text_view(separator, scope)?;
                    (Scalar::Text, join(&items, &separator))
                }
            }
            Expr::MatchGet { input, index } => {
                let (value, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid("capture read requires a regex match");
                }
                (Scalar::OptionalText, format!("{value}.get({index})"))
            }
            Expr::MatchList { input, optional } => {
                let value = self.owned_value(input, scope)?;
                let matched = Scalar::parse("match").expect("match type");
                if *optional {
                    let list = Scalar::optional(Scalar::TextArray).expect("arrays can be optional");
                    let value = value.expect(list, "matched strings")?;
                    (
                        Scalar::optional(matched).expect("matches can be optional"),
                        format!("({value}).map(self::__tsr_regex::Match::list)"),
                    )
                } else {
                    let value = value.expect(Scalar::TextArray, "matched strings")?;
                    (matched, format!("self::__tsr_regex::Match::list({value})"))
                }
            }
            Expr::MatchArray { input, optional } => {
                let (value, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid("capture array conversion requires a regex match");
                }
                if *optional {
                    let list = Scalar::array(Scalar::OptionalText).expect("optional text arrays");
                    (list, format!("{value}.captures()"))
                } else {
                    (
                        Scalar::TextArray,
                        format!(
                            "{value}.captures().into_iter().map(|__tsr_c| __tsr_c.expect({UNWRAP_MESSAGE})).collect::<::std::vec::Vec<_>>()"
                        ),
                    )
                }
            }
            Expr::MatchAt { input, index } => {
                let (value, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid("capture read requires a regex match");
                }
                let index = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "match index")?;
                (Scalar::OptionalText, format!("{value}.at({index})"))
            }
            Expr::MatchGroups { input } => {
                let (value, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid("groups read requires a regex match");
                }
                let dict = Scalar::dict(Scalar::OptionalText).expect("string dictionaries");
                (
                    Scalar::optional(dict).expect("dictionaries can be optional"),
                    if self.bare_dicts {
                        format!(
                            "{value}.groups().map(|groups| self::__tsr_dict::Dict::from_entries(groups).without_prototype())"
                        )
                    } else {
                        format!("{value}.groups().map(self::__tsr_dict::Dict::from_entries)")
                    },
                )
            }
            Expr::MatchRange {
                input,
                index,
                name,
                optional,
            } => {
                let (value, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid("indices read requires a regex match");
                }
                let pair = Scalar::optional(Scalar::array(Scalar::F64).expect("number arrays"))
                    .expect("arrays can be optional");
                // `match.indices`: `undefined` without the d flag.
                let indices = self.fresh_local_name("__tsr_indices", scope);
                let read = |then: String, ty: Scalar| {
                    if *optional {
                        if ty == Scalar::F64 {
                            (
                                Scalar::OptionalNumber,
                                format!("{value}.indices().map(|{indices}| {then})"),
                            )
                        } else {
                            (
                                ty,
                                format!("{value}.indices().and_then(|{indices}| {then})"),
                            )
                        }
                    } else {
                        (
                            ty,
                            format!(
                                "{{ let {indices} = {value}.indices().expect({UNWRAP_MESSAGE}); {then} }}"
                            ),
                        )
                    }
                };
                match (index, name) {
                    (Some(index), None) => {
                        let index = self
                            .expression(index, scope)?
                            .expect(Scalar::F64, "indices index")?;
                        read(format!("{indices}.range({index})"), pair)
                    }
                    (None, Some(name)) => read(format!("{indices}.group_range({name:?})"), pair),
                    (None, None) => read(format!("{indices}.range_count()"), Scalar::F64),
                    _ => return invalid("an indices read takes an index or a name"),
                }
            }
            Expr::MatchIndex { input, optional } => {
                let (value, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid(format!(
                        "match property read requires a regex match, got {ty}"
                    ));
                }
                if *optional {
                    (Scalar::OptionalNumber, format!("{value}.index_of()"))
                } else {
                    (Scalar::F64, format!("{value}.index()"))
                }
            }
            Expr::MatchLength { input } => {
                let (value, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid(format!(
                        "match property read requires a regex match, got {ty}"
                    ));
                }
                (Scalar::F64, wrap(format!("{value}.length()")))
            }
            Expr::MatchGroup { input, name } => {
                let (value, ty) = self.receiver(input, scope)?;
                if !ty.is_match() {
                    return invalid("group read requires a regex match");
                }
                identifier(name)?;
                (Scalar::OptionalText, format!("{value}.group({name:?})"))
            }
            Expr::DictLiteral { ty, entries, bare } => {
                let Some(element) = ty.dict_value() else {
                    return invalid("dictionary literal requires a dictionary type");
                };
                let entries = entries
                    .iter()
                    .map(|entry| {
                        let value = self
                            .owned_value(&entry.value, scope)?
                            .expect(element, "dictionary value")?;
                        Ok(format!("({}, {value})", literals::owned_text(&entry.key)))
                    })
                    .collect::<Result<Vec<_>>>()?;
                let entries = if entries.is_empty() {
                    "::std::vec::Vec::new()".to_owned()
                } else {
                    format!("::std::vec![{}]", entries.join(", "))
                };
                (
                    *ty,
                    format!(
                        "self::__tsr_dict::Dict::<{element}>::from_entries({entries}){}",
                        if *bare { self.bare_call() } else { "" }
                    ),
                )
            }
            Expr::DictMerge { ty, parts } => {
                let Some(element) = ty.dict_value() else {
                    return invalid("dictionary spread requires a dictionary type");
                };
                if parts.is_empty() {
                    return invalid("dictionary spread needs a source");
                }
                let sources = parts
                    .iter()
                    .map(|part| {
                        self.owned_value(part, scope)?
                            .expect(*ty, "dictionary spread")
                    })
                    .collect::<Result<Vec<_>>>()?;
                self.require_helpers(&["dict_merge"]);
                let sources = sources.join(", ");
                (
                    *ty,
                    format!("self::__tsr_dict::Dict::<{element}>::from_dicts([{sources}])"),
                )
            }
            Expr::DictGet {
                input,
                key,
                nullable,
            } if matches!(&**input, Expr::Load { .. }) => {
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                let (ty, rust) = if let Some((number, text)) = self.number_key(key, scope)? {
                    self.require_helpers(&["dict_number_get"]);
                    // `this[i]`: the number is evaluated first, then looked up under the lock.
                    self.load_view(
                        target,
                        vec![("__tsr_key".to_owned(), number)],
                        |dict| format!("{dict}.get_number(__tsr_key, {text})"),
                        scope,
                    )?
                } else {
                    let (operands, key) = self.locked_text(key, "__tsr_key", scope)?;
                    self.load_view(target, operands, |dict| format!("{dict}.get({key})"), scope)?
                };
                let Some(value) = ty.dict_value() else {
                    return invalid("keyed read requires a dictionary");
                };
                Self::lookup_result(value, rust, *nullable)?
            }
            Expr::DictGet {
                input,
                key,
                nullable,
            } => {
                let (dict, ty) = self.receiver(input, scope)?;
                let Some(value) = ty.dict_value() else {
                    return invalid("keyed read requires a dictionary");
                };
                let read = match self.number_key(key, scope)? {
                    Some((number, text)) => {
                        self.require_helpers(&["dict_number_get"]);
                        format!("{dict}.get_number({number}, {text})")
                    }
                    None => format!("{dict}.get({})", self.text_view(key, scope)?),
                };
                Self::lookup_result(value, read, *nullable)?
            }
            Expr::DictKeys { input } | Expr::DictValues { input }
                if matches!(&**input, Expr::Load { .. }) =>
            {
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                let method = if matches!(expr, Expr::DictKeys { .. }) {
                    self.require_helpers(&["dict_keys"]);
                    "keys"
                } else {
                    self.require_helpers(&["dict_values"]);
                    "values"
                };
                let (ty, rust) = self.load_view(
                    target,
                    Vec::new(),
                    |dict| format!("{dict}.{method}()"),
                    scope,
                )?;
                let Some(value) = ty.dict_value() else {
                    return invalid("Object.keys and Object.values require a dictionary");
                };
                if method == "keys" {
                    (Scalar::TextArray, rust)
                } else {
                    let Some(array) = Scalar::array(value) else {
                        return invalid(format!("{value} cannot be an array element"));
                    };
                    (array, rust)
                }
            }
            Expr::DictEntries { input, ty } => {
                let Some(element) = ty.element() else {
                    return invalid("Object.entries needs an array of pairs");
                };
                // A pair record, or (pairs of strings) an array of two strings.
                let pair = if element == Scalar::TextArray {
                    "::std::vec![__tsr_key, __tsr_value]".to_owned()
                } else {
                    let Some(name) = element.record_name() else {
                        return invalid("Object.entries needs an array of pair records");
                    };
                    let Some(fields) = self.records.get(name.as_str()) else {
                        return invalid(format!("unknown record {name}"));
                    };
                    let [(_, key), (_, value)] = fields.as_slice() else {
                        return invalid("Object.entries needs pair records");
                    };
                    format!("{name} {{ {key}: __tsr_key, {value}: __tsr_value }}")
                };
                self.require_helpers(&["dict_order", "dict_keys", "dict_values", "dict_entries"]);
                let pairs = |dict: &str| {
                    format!(
                        "{dict}.entries().into_iter().map(|(__tsr_key, __tsr_value)| {pair}).collect::<::std::vec::Vec<_>>()"
                    )
                };
                if let Expr::Load { target } = &**input {
                    let (_, rust) = self.load_view(target, Vec::new(), pairs, scope)?;
                    (*ty, rust)
                } else {
                    let (dict, dict_ty) = self.receiver(input, scope)?;
                    if dict_ty.dict_value().is_none() {
                        return invalid("Object.entries requires a dictionary");
                    }
                    (*ty, pairs(&dict))
                }
            }
            Expr::DictKeys { input } | Expr::DictValues { input } => {
                let (dict, ty) = self.receiver(input, scope)?;
                let Some(value) = ty.dict_value() else {
                    return invalid("Object.keys and Object.values require a dictionary");
                };
                if matches!(expr, Expr::DictKeys { .. }) {
                    self.require_helpers(&["dict_keys"]);
                    (Scalar::TextArray, format!("{dict}.keys()"))
                } else {
                    let Some(array) = Scalar::array(value) else {
                        return invalid("Object.values of optional values is unsupported");
                    };
                    self.require_helpers(&["dict_values"]);
                    (array, format!("{dict}.values()"))
                }
            }
            Expr::MapLiteral { ty, entries } => {
                let (Some(key), Some(value)) = (ty.map_key(), ty.map_value()) else {
                    return invalid("Map literal requires a Map type");
                };
                let entries = entries
                    .iter()
                    .map(|entry| {
                        let k = self.expression(&entry.key, scope)?.expect(key, "Map key")?;
                        let v = self
                            .owned_value(&entry.value, scope)?
                            .expect(value, "Map value")?;
                        Ok(format!("({k}, {v})"))
                    })
                    .collect::<Result<Vec<_>>>()?;
                let rust = if entries.is_empty() {
                    format!("self::__tsr_map::Map::<{key}, {value}>::new()")
                } else {
                    format!(
                        "self::__tsr_map::Map::<{key}, {value}>::from_entries(::std::vec![{}])",
                        entries.join(", ")
                    )
                };
                (*ty, rust)
            }
            Expr::DictFromPairs { ty, input } => {
                let Some(value) = ty.dict_value() else {
                    return invalid("Object.fromEntries requires a dictionary type");
                };
                let array = self.expression_type(input, scope)?;
                let Some(pair) = array.element() else {
                    return invalid("Object.fromEntries requires an array of pairs");
                };
                let values = if is_fresh(input) {
                    self.expression(input, scope)?.rust
                } else {
                    format!("{}.to_vec()", self.array_view(input, scope)?)
                };
                let entry = if pair.record_name().is_some() {
                    let (first, k) = self.field(pair, "_0")?;
                    let (second, v) = self.field(pair, "_1")?;
                    if first != Scalar::Text || second != value {
                        return invalid("Object.fromEntries pair types differ from the dictionary");
                    }
                    format!("(pair.{k}, pair.{v})")
                } else if pair.element() == Some(Scalar::Text) && value == Scalar::Text {
                    "(pair[0].clone(), pair[1].clone())".to_owned()
                } else {
                    return invalid("Object.fromEntries requires [string, value] pairs");
                };
                (
                    *ty,
                    format!(
                        "self::__tsr_dict::Dict::<{value}>::from_entries({})",
                        pairs(&values, &entry)
                    ),
                )
            }
            Expr::MapFromPairs { ty, input } => {
                let (Some(key), Some(value)) = (ty.map_key(), ty.map_value()) else {
                    return invalid("new Map requires a Map type");
                };
                let array = self.expression_type(input, scope)?;
                let Some(pair) = array.element() else {
                    return invalid("new Map requires an array of pairs");
                };
                let values = if is_fresh(input) {
                    self.expression(input, scope)?.rust
                } else {
                    format!("{}.to_vec()", self.array_view(input, scope)?)
                };
                let entry = if pair.record_name().is_some() {
                    let (first, k) = self.field(pair, "_0")?;
                    let (second, v) = self.field(pair, "_1")?;
                    if first != key || second != value {
                        return invalid("Map pair types differ from the Map");
                    }
                    format!("(pair.{k}, pair.{v})")
                } else if pair.element() == Some(key) && key == value {
                    if key.is_owned() {
                        "(pair[0].clone(), pair[1].clone())".to_owned()
                    } else {
                        "(pair[0], pair[1])".to_owned()
                    }
                } else {
                    return invalid("new Map requires [key, value] pairs");
                };
                (
                    *ty,
                    format!(
                        "self::__tsr_map::Map::<{key}, {value}>::from_entries({})",
                        pairs(&values, &entry)
                    ),
                )
            }
            Expr::SetFrom { ty, input } => {
                let Some(key) = ty.map_key().filter(|_| ty.is_set()) else {
                    return invalid("new Set requires a Set type");
                };
                let rust = match input {
                    None => format!("self::__tsr_map::Set::<{key}>::new()"),
                    Some(input) => {
                        let array = Scalar::array(key).expect("keys form arrays");
                        let values = if is_fresh(input) {
                            self.expression(input, scope)?.expect(array, "Set values")?
                        } else {
                            if self.expression_type(input, scope)? != array {
                                return invalid(format!("new Set requires {array}"));
                            }
                            format!("{}.to_vec()", self.array_view(input, scope)?)
                        };
                        format!("self::__tsr_map::Set::<{key}>::from_values({values})")
                    }
                };
                (*ty, rust)
            }
            Expr::MapMerge { ty, parts } => {
                let (Some(key), Some(value)) = (ty.map_key(), ty.map_value()) else {
                    return invalid("a record spread requires a Map type");
                };
                if parts.is_empty() {
                    return invalid("a record spread needs a source");
                }
                let sources = parts
                    .iter()
                    .map(|part| self.owned_value(part, scope)?.expect(*ty, "record spread"))
                    .collect::<Result<Vec<_>>>()?;
                let sources = sources.join(", ");
                (
                    *ty,
                    format!("self::__tsr_map::Map::<{key}, {value}>::from_snapshots([{sources}])"),
                )
            }
            Expr::MapCopy { input } => {
                let ty = self.expression_type(input, scope)?;
                if ty.map_key().is_none() {
                    return invalid("only a Map or a Set can be copied");
                }
                match self.place(input, scope)? {
                    Some((place, _)) => (ty, format!("{place}.clone()")),
                    None => (ty, self.owned_value(input, scope)?.rust),
                }
            }
            Expr::MapGet { input, key, .. } | Expr::MapHas { input, key }
                if matches!(&**input, Expr::Load { .. }) =>
            {
                // A Map or Set in a field is looked up under its lock instead of being copied
                // out: the key is evaluated first, so no program code runs under the lock.
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                let ty = self.expression_type(input, scope)?;
                let Some(key_ty) = ty.map_key() else {
                    return invalid("get and has require a Map or a Set");
                };
                let (operands, query) = self.locked_key(key_ty, key, scope)?;
                let has = matches!(expr, Expr::MapHas { .. });
                let rust =
                    if !has && self.entry_read.get() == Some(std::ptr::from_ref(expr) as usize) {
                        "__tsr_entry".to_owned()
                    } else {
                        self.load_view(
                            target,
                            operands,
                            |map| {
                                if has {
                                    format!("{map}.has({query})")
                                } else {
                                    format!("{map}.get({query})")
                                }
                            },
                            scope,
                        )?
                        .1
                    };
                if has {
                    (Scalar::Bool, rust)
                } else {
                    let Some(value) = ty.map_value() else {
                        return invalid("get requires a Map");
                    };
                    Self::lookup_result(
                        value,
                        rust,
                        matches!(expr, Expr::MapGet { nullable: true, .. }),
                    )?
                }
            }
            Expr::MapGet {
                input,
                key,
                nullable,
            } => {
                let (map, ty) = self.receiver(input, scope)?;
                let (Some(key_ty), Some(value)) = (ty.map_key(), ty.map_value()) else {
                    return invalid("get requires a Map");
                };
                if self.entry_read.get() == Some(std::ptr::from_ref(expr) as usize) {
                    return Self::lookup_result(value, "__tsr_entry".to_owned(), *nullable)
                        .map(|(ty, rust)| Rendered { ty, rust });
                }
                let key = self.map_query(key_ty, key, scope)?;
                Self::lookup_result(value, format!("{map}.get({key})"), *nullable)?
            }
            Expr::MapHas { input, key } => {
                let (map, ty) = self.receiver(input, scope)?;
                let Some(key_ty) = ty.map_key() else {
                    return invalid("has requires a Map or a Set");
                };
                let key = self.map_query(key_ty, key, scope)?;
                (Scalar::Bool, format!("{map}.has({key})"))
            }
            Expr::SetOp { op, input, other } => {
                let (left, left_ty) = self.receiver(input, scope)?;
                let (right, right_ty) = self.receiver(other, scope)?;
                if left_ty.map_key().is_none() || left_ty.map_value().is_some() {
                    return invalid(format!("Set.{op} requires a Set receiver"));
                }
                if right_ty != left_ty {
                    return invalid(format!("Set.{op} requires a matching Set argument"));
                }
                let (method, result_ty) = match op.as_str() {
                    "union" => ("union", left_ty),
                    "intersection" => ("intersection", left_ty),
                    "difference" => ("difference", left_ty),
                    "symmetricDifference" => ("symmetric_difference", left_ty),
                    "isSubsetOf" => ("is_subset_of", Scalar::Bool),
                    "isSupersetOf" => ("is_superset_of", Scalar::Bool),
                    "isDisjointFrom" => ("is_disjoint_from", Scalar::Bool),
                    _ => return invalid(format!("unsupported Set operation {op}")),
                };
                let right = if right.starts_with("(*{") {
                    lend(&right)
                } else {
                    format!("&({right})")
                };
                (result_ty, format!("{left}.{method}({right})"))
            }
            Expr::ArrayLength { input } | Expr::TextLength { input } | Expr::MapSize { input }
                if matches!(&**input, Expr::Load { .. }) =>
            {
                // The length of a field's value, read under the lock without copying it.
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                let ty = self.expression_type(input, scope)?;
                let (fits, method) = match expr {
                    Expr::ArrayLength { .. } => (ty.is_sequence(), "len() as f64"),
                    Expr::TextLength { .. } => (ty == Scalar::Text, "len() as f64"),
                    _ => (ty.map_key().is_some(), "size()"),
                };
                if !fits {
                    return invalid(format!("length or size of {ty} is unsupported"));
                }
                (Scalar::F64, self.load_len(target, method, scope)?)
            }
            Expr::MapSize { input } => {
                let (map, ty) = self.receiver(input, scope)?;
                if ty.map_key().is_none() {
                    return invalid("size requires a Map or a Set");
                }
                (Scalar::F64, format!("{map}.size()"))
            }
            Expr::MapKeys { input } | Expr::MapValues { input } => {
                let (map, ty) = self.receiver(input, scope)?;
                let Some(key) = ty.map_key() else {
                    return invalid("keys and values require a Map or a Set");
                };
                let (element, method) = match (expr, ty.map_value()) {
                    (Expr::MapValues { .. }, Some(value)) => (value, "value_list"),
                    (_, Some(_)) => (key, "key_list"),
                    (_, None) => (key, "value_list"),
                };
                let Some(array) = Scalar::array(element) else {
                    return invalid(format!("an array of {element} is unsupported"));
                };
                (array, format!("{map}.{method}()"))
            }
            Expr::ArraySearch {
                op,
                input,
                needle,
                start,
            } => {
                let ty = self.expression_type(input, scope)?;
                let Some(element) = ty.element() else {
                    return invalid(format!("{op} requires an array, got {ty}"));
                };
                // An array in a static cell or field is searched in place under its lock, after
                // the value is evaluated (as JavaScript reads the array after the argument).
                let loaded = match &**input {
                    Expr::Load { target } => Some(target),
                    _ => None,
                };
                let items = if loaded.is_some() {
                    String::new()
                } else {
                    self.array_view(input, scope)?
                };
                let (value, same_nan): (String, String) = match element {
                    Scalar::F64 => (
                        self.expression(needle, scope)?
                            .expect(Scalar::F64, "search value")?,
                        "|item: &f64, needle: &f64| item.is_nan() && needle.is_nan()".to_owned(),
                    ),
                    Scalar::Bool => (
                        self.expression(needle, scope)?
                            .expect(Scalar::Bool, "search value")?,
                        "|_: &bool, _: &bool| false".to_owned(),
                    ),
                    Scalar::Text => (
                        self.text_view(needle, scope)?,
                        "|_: &::std::vec::Vec<u16>, _: &&[u16]| false".to_owned(),
                    ),
                    _ if element == Scalar::symbol() => (
                        self.expression(needle, scope)?
                            .expect(element, "search value")?,
                        "|_: &self::__tsr_symbol::Symbol, _: &self::__tsr_symbol::Symbol| false"
                            .to_owned(),
                    ),
                    _ if element == Scalar::bigint() => (
                        self.owned_value(needle, scope)?
                            .expect(element, "search value")?,
                        "|_: &self::__tsr_bigint::BigInt, _: &self::__tsr_bigint::BigInt| false"
                            .to_owned(),
                    ),
                    _ if element.func_signature().is_some() => (
                        self.owned_value(needle, scope)?
                            .expect(element, "search value")?,
                        "|_, _| false".to_owned(),
                    ),
                    // `(T | undefined)[]`: the value, `undefined` or `null` sought as held.
                    _ if element.defined().is_some() => {
                        let value = self
                            .owned_value(needle, scope)?
                            .expect(element, "search value")?;
                        let same_nan = match element.defined() {
                            Some(Scalar::F64) => {
                                "|item: &::core::option::Option<f64>, needle: &::core::option::Option<f64>| item.is_some_and(f64::is_nan) && needle.is_some_and(f64::is_nan)".to_owned()
                            }
                            Some(inner) if inner.defined() == Some(Scalar::F64) => {
                                "|item: &::core::option::Option<::core::option::Option<f64>>, needle: &::core::option::Option<::core::option::Option<f64>>| item.flatten().is_some_and(f64::is_nan) && needle.flatten().is_some_and(f64::is_nan)".to_owned()
                            }
                            Some(inner) if searchable_union(inner) => {
                                union_same_nan(inner, true)
                            }
                            _ => "|_, _| false".to_owned(),
                        };
                        (value, same_nan)
                    }
                    // Objects and Dates are found by identity.
                    _ if element.is_class() || element == Scalar::date() => (
                        self.owned_value(needle, scope)?
                            .expect(element, "search value")?,
                        "|_, _| false".to_owned(),
                    ),
                    // An `Error` is found by identity too, which its `PartialEq` (name,
                    // message and thrown object) is not.
                    _ if element == Scalar::error() => {
                        let value = self
                            .owned_value(needle, scope)?
                            .expect(element, "search value")?;
                        return self.search_errors(op, input, value, start.as_deref(), scope);
                    }
                    // `(number | string)[]`: the member held and its value, `NaN` found by
                    // `includes`.
                    _ if searchable_union(element) => (
                        self.owned_value(needle, scope)?
                            .expect(element, "search value")?,
                        union_same_nan(element, false),
                    ),
                    _ => {
                        return invalid(format!(
                            "{op} searches arrays of numbers, strings, booleans or symbols"
                        ));
                    }
                };
                let start = match start {
                    Some(start) => self
                        .expression(start, scope)?
                        .expect(Scalar::F64, "search start")?,
                    None if op == "lastindexof" => "::core::primitive::f64::INFINITY".to_owned(),
                    None => "0.0_f64".to_owned(),
                };
                self.require_helpers(&["array_search"]);
                let module = self.array_module().to_owned();
                if let Some(target) = loaded {
                    let needle_name = self.fresh_local_name("__tsr_needle", scope);
                    let start_name = self.fresh_local_name("__tsr_start", scope);
                    let (result, call) = match op.as_str() {
                        "includes" => (Scalar::Bool, "includes"),
                        "indexof" | "lastindexof" => (Scalar::F64, "index_of"),
                        _ => return invalid(format!("unknown array search {op}")),
                    };
                    let last = if op == "includes" {
                        String::new()
                    } else {
                        format!(", {}", op == "lastindexof")
                    };
                    let extra = if op == "includes" {
                        format!(", {same_nan}")
                    } else {
                        last
                    };
                    let (_, rust) = self.load_view(
                        target,
                        vec![(needle_name.clone(), value), (start_name.clone(), start)],
                        |items| {
                            format!(
                                "self::{module}::{call}({items}.as_slice(), {needle_name}, {start_name}{extra})"
                            )
                        },
                        scope,
                    )?;
                    return Ok(Rendered { ty: result, rust });
                }
                match op.as_str() {
                    "includes" => (
                        Scalar::Bool,
                        format!("self::{module}::includes({items}, {value}, {start}, {same_nan})"),
                    ),
                    "indexof" | "lastindexof" => (
                        Scalar::F64,
                        format!(
                            "self::{module}::index_of({items}, {value}, {start}, {})",
                            op == "lastindexof"
                        ),
                    ),
                    _ => return invalid(format!("unknown array search {op}")),
                }
            }
            Expr::Diverge { value, ty } => {
                let fallible = match &**value {
                    Expr::Call { name, .. } => self.fallible.contains(name.as_str()),
                    // A typed callback's return is Infallible even without an error carrier.
                    Expr::Invoke { .. } => true,
                    // An owned callback consumes Infallible inside its callee binding.
                    Expr::CallFunc { .. } => false,
                    // `process.exit`.
                    Expr::Host { .. } => false,
                    _ => return invalid("only a call that never returns diverges"),
                };
                let value = self.expression(value, scope)?;
                if value.ty != Scalar::never() {
                    return invalid(format!(
                        "only a call that never returns diverges, got {}",
                        value.ty
                    ));
                }
                // A fallible call gives `Infallible` once `?` propagates its error; an
                // infallible one returns `!` itself.
                if fallible {
                    (*ty, format!("match {} {{}}", value.rust))
                } else {
                    (*ty, value.rust)
                }
            }
            Expr::TypedToArray { input } => {
                let ty = self.expression_type(input, scope)?;
                let slice = if ty == Scalar::Bytes {
                    self.expression(input, scope)?
                        .expect(Scalar::Bytes, "typed array")?
                } else if ty
                    .typed()
                    .is_some_and(|typed| typed != crate::types::Typed::View)
                {
                    self.array_view(input, scope)?
                } else {
                    return invalid(format!("expected a typed array, got {ty}"));
                };
                // The elements of a BigInt64Array or BigUint64Array are bigints.
                if let Some(kind) = ty.typed().filter(|kind| kind.is_bigint()) {
                    let Some(array) = Scalar::array(Scalar::bigint()) else {
                        return invalid("an array of bigints is unsupported");
                    };
                    let from = if kind == crate::types::Typed::I64 {
                        "from_i64"
                    } else {
                        "from_u64"
                    };
                    return Ok(Rendered {
                        ty: array,
                        rust: format!(
                            "({slice}).iter().map(|&value| self::__tsr_bigint::BigInt::{from}(value)).collect::<::std::vec::Vec<self::__tsr_bigint::BigInt>>()"
                        ),
                    });
                }
                let Some(array) = Scalar::array(Scalar::F64) else {
                    return invalid("an array of numbers is unsupported");
                };
                let rust = if ty.typed() == Some(crate::types::Typed::F64) {
                    format!("({slice}).to_vec()")
                } else {
                    format!(
                        "({slice}).iter().map(|&value| ::core::primitive::f64::from(value)).collect::<::std::vec::Vec<f64>>()"
                    )
                };
                (array, rust)
            }
            Expr::MapChange { op, name, args } => {
                let Some(local) = scope.get(name) else {
                    return invalid(format!("unknown Map or Set local {name:?}"));
                };
                let Some(key) = local.ty.map_key() else {
                    return invalid("expected a Map or a Set to change");
                };
                if !local.mutable {
                    return invalid(
                        "only an owned Map or Set local (or a changing parameter) can change",
                    );
                }
                let target = self.emitted_name(name, scope).to_owned();
                match (op, args.as_slice(), local.ty.map_value()) {
                    (MapChange::Set, [k, v], Some(value))
                        if let Some(view) = self.borrowed_key(key, k, &[v], scope)? =>
                    {
                        if !scope.uses_emitted("__tsr_entry")
                            && let Some(read) = locks::entry_read(
                                k,
                                v,
                                |input| matches!(input, Expr::Variable { name: source } if source == name),
                            )
                        {
                            self.entry_read.set(Some(std::ptr::from_ref(read) as usize));
                            let rendered = self.owned_value(v, scope);
                            self.entry_read.set(None);
                            let v = rendered?.expect(value, "Map value")?;
                            return Ok(Rendered {
                                ty: Scalar::Void,
                                rust: format!("{target}.update_ref({view}, |__tsr_entry| {v})"),
                            });
                        }
                        let v = self.owned_value(v, scope)?.expect(value, "Map value")?;
                        (Scalar::Void, format!("{target}.set_ref({view}, {v})"))
                    }
                    (MapChange::Add, [k], None)
                        if let Some(view) = self.borrowed_key(key, k, &[], scope)? =>
                    {
                        (Scalar::Void, format!("{target}.add_ref({view})"))
                    }
                    (MapChange::Set, [k, v], Some(value)) => {
                        let k = self.expression(k, scope)?.expect(key, "Map key")?;
                        let v = self.owned_value(v, scope)?.expect(value, "Map value")?;
                        (Scalar::Void, format!("{target}.set({k}, {v})"))
                    }
                    (MapChange::Add, [k], None) => {
                        let k = self.expression(k, scope)?.expect(key, "Set value")?;
                        (Scalar::Void, format!("{target}.add({k})"))
                    }
                    (MapChange::Delete, [k], _) => {
                        let k = self.map_query(key, k, scope)?;
                        (Scalar::Bool, format!("{target}.delete({k})"))
                    }
                    (MapChange::Clear, [], _) => (Scalar::Void, format!("{target}.clear()")),
                    _ => return invalid("unsupported Map or Set change"),
                }
            }
            Expr::ArrayConcat { ty, parts, order } if !order.is_empty() => {
                if ty.element().is_none() || parts.len() != order.len() {
                    return invalid("enumeration needs a rank for each array part");
                }
                let mut rows = Vec::new();
                for (part, rank) in parts.iter().zip(order) {
                    let position = self
                        .expression(rank, scope)?
                        .expect(Scalar::F64, "insertion rank")?;
                    let items = self
                        .owned_value(part, scope)?
                        .expect(*ty, "enumeration part")?;
                    rows.push(format!("({position}, {items})"));
                }
                let rows = rows.join(", ");
                (
                    *ty,
                    format!(
                        "{{ let mut __tsr_rows = [{rows}]; __tsr_rows.sort_by(|a,b| a.0.total_cmp(&b.0)); __tsr_rows.into_iter().flat_map(|(_, items)| items).collect::<::std::vec::Vec<_>>() }}"
                    ),
                )
            }
            Expr::ArrayConcat { ty, parts, .. } => {
                let Some(element) = ty.element() else {
                    return invalid("spread requires an array type");
                };
                let several = parts.len() > 1;
                let mut slices = Vec::with_capacity(parts.len());
                for part in parts {
                    if let Expr::ArrayLiteral { items, ty: part_ty } = part
                        && several
                    {
                        if part_ty != ty || items.is_empty() {
                            return invalid("spread part requires the array's type");
                        }
                        let items = items
                            .iter()
                            .map(|item| {
                                self.owned_value(item, scope)?
                                    .expect(element, "array element")
                            })
                            .collect::<Result<Vec<_>>>()?;
                        slices.push(format!("[{}].as_slice()", items.join(", ")));
                    } else if is_fresh(part) {
                        let rust = self.expression(part, scope)?.expect(*ty, "spread part")?;
                        slices.push(if several {
                            format!("({rust}).as_slice()")
                        } else {
                            rust
                        });
                    } else {
                        if self.expression_type(part, scope)? != *ty {
                            return invalid(format!("spread part requires {ty}"));
                        }
                        let view = self.array_view(part, scope)?;
                        slices.push(if several {
                            view
                        } else {
                            format!("{view}.to_vec()")
                        });
                    }
                }
                let rust = match slices.len() {
                    0 => format!("::std::vec::Vec::<{element}>::new()"),
                    1 => slices.pop().expect("one part"),
                    _ => format!("[{}].concat()", slices.join(", ")),
                };
                (*ty, rust)
            }
            Expr::ArrayCallback {
                op,
                input,
                callback,
                initial,
                live,
                group,
            } => match self.extremum_of(input, callback, scope)? {
                Some(found) => (Scalar::F64, found),
                None => {
                    let made = self.array_callback(
                        *op,
                        input,
                        callback,
                        initial.as_deref(),
                        *live,
                        scope,
                    )?;
                    match group {
                        Some(handle) => self.shared_groups(made, *handle)?,
                        None => made,
                    }
                }
            },
            Expr::ArraySort {
                input,
                callback,
                reverse,
                defined,
                typed,
            } => self.array_sort(
                input,
                callback.as_deref(),
                (*reverse, *defined, *typed),
                scope,
            )?,
            Expr::ArrayPop { name, nullable } => {
                let Some(local) = scope.get(name).filter(|local| local.mutable) else {
                    return invalid(format!("pop requires a mutable array: {name}"));
                };
                let Some(element) = local.ty.element() else {
                    return invalid("pop requires an array");
                };
                Self::lookup_result(
                    element,
                    format!("{}.pop()", self.emitted_name(name, scope)),
                    *nullable,
                )?
            }
            Expr::ArrayPush { name, items } => {
                let (target, ty) = self.mutable_sequence(name, scope, "push")?;
                if ty.element().is_none() {
                    return invalid("push requires an array");
                }
                let items = self
                    .owned_value(items, scope)?
                    .expect(ty, "push arguments")?;
                (
                    Scalar::F64,
                    format!(
                        "{{ let __tsr_added = {items}; {target}.extend(__tsr_added); {target}.len() as f64 }}"
                    ),
                )
            }
            Expr::ArraySplice {
                name,
                start,
                count,
                items,
                spread,
            } => {
                let Some(local) = scope.get(name).filter(|local| local.mutable) else {
                    return invalid(format!("splice requires a mutable array: {name}"));
                };
                let Some(element) = local.ty.element() else {
                    return invalid("splice requires an array");
                };
                let position = |value: &Option<Box<Expr>>| -> Result<String> {
                    Ok(match value {
                        Some(value) => format!(
                            "::core::option::Option::Some({})",
                            self.expression(value, scope)?
                                .expect(Scalar::F64, "splice position")?
                        ),
                        None => "::core::option::Option::None".to_owned(),
                    })
                };
                let inserted = if let Some(spread) = spread {
                    if !items.is_empty() {
                        return invalid("splice expects either items or a spread array");
                    }
                    self.owned_value(spread, scope)?
                        .expect(local.ty, "splice arguments")?
                } else {
                    let items = items
                        .iter()
                        .map(|item| {
                            self.owned_value(item, scope)?
                                .expect(element, "spliced element")
                        })
                        .collect::<Result<Vec<_>>>()?;
                    format!("::std::vec![{}]", items.join(", "))
                };
                self.require_helpers(&["array_splice"]);
                let module = self.array_module();
                (
                    local.ty,
                    format!(
                        "{{ let __tsr_start = {}; let __tsr_count = {}; let __tsr_items = {inserted}; self::{module}::splice({}{}, __tsr_start, __tsr_count, __tsr_items) }}",
                        position(start)?,
                        position(count)?,
                        if local.borrowed { "" } else { "&mut " },
                        self.emitted_name(name, scope),
                    ),
                )
            }
            Expr::ArrayToSpliced {
                input,
                start,
                count,
                items,
                spread,
            } => {
                let ty = self.expression_type(input, scope)?;
                let Some(element) = ty.element() else {
                    return invalid("toSpliced requires an array");
                };
                let view = self.array_view(input, scope)?;
                let position = |value: &Option<Box<Expr>>| -> Result<String> {
                    Ok(match value {
                        Some(value) => format!(
                            "::core::option::Option::Some({})",
                            self.expression(value, scope)?
                                .expect(Scalar::F64, "toSpliced position")?
                        ),
                        None => "::core::option::Option::None".to_owned(),
                    })
                };
                let inserted = if let Some(spread) = spread {
                    if !items.is_empty() {
                        return invalid("toSpliced expects either items or a spread array");
                    }
                    self.owned_value(spread, scope)?
                        .expect(ty, "toSpliced arguments")?
                } else {
                    let items = items
                        .iter()
                        .map(|item| {
                            self.owned_value(item, scope)?
                                .expect(element, "spliced element")
                        })
                        .collect::<Result<Vec<_>>>()?;
                    format!("::std::vec![{}]", items.join(", "))
                };
                self.require_helpers(&["array_splice"]);
                let module = self.array_module();
                (
                    ty,
                    format!(
                        "{{ let mut __tsr_copy = ({view}).to_vec(); let __tsr_start = {}; let __tsr_count = {}; let __tsr_items = {inserted}; let _ = self::{module}::splice(&mut __tsr_copy, __tsr_start, __tsr_count, __tsr_items); __tsr_copy }}",
                        position(start)?,
                        position(count)?,
                    ),
                )
            }
            Expr::ArrayWith {
                input,
                index,
                value,
            } => {
                let ty = self.expression_type(input, scope)?;
                let (out_ty, copy_expr, val_expr, is_typed) = if let Some(element) = ty.element() {
                    let view = self.array_view(input, scope)?;
                    let val = self
                        .owned_value(value, scope)?
                        .expect(element, "with value")?;
                    (ty, format!("({view}).to_vec()"), val, false)
                } else if ty == Scalar::Bytes || ty.typed().is_some() {
                    let kind = ty.typed().unwrap_or(crate::types::Typed::U8);
                    let out_ty = if ty == Scalar::Bytes || kind == crate::types::Typed::View {
                        Scalar::typed_of(crate::types::Typed::U8)
                    } else {
                        ty
                    };
                    let copy = if ty == Scalar::Bytes || kind == crate::types::Typed::View {
                        format!("({}).to_vec()", self.expression(input, scope)?.rust)
                    } else {
                        format!("({}).to_vec()", self.array_view(input, scope)?)
                    };
                    let num = self
                        .owned_value(value, scope)?
                        .expect(typed_element(ty), "with value")?;
                    let val = self.typed_conversion(kind, &num);
                    (out_ty, copy, val, true)
                } else {
                    return invalid("with requires an array or typed array");
                };
                let idx = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "with index")?;
                let err_expr = if is_typed {
                    "::core::result::Result::<(), self::__tsr_error::Error>::Err(self::__tsr_error::Error::new(\"RangeError\", \"Invalid typed array index\".encode_utf16().collect()))".to_owned()
                } else {
                    self.require_helpers(&["number_text"]);
                    let int_mod = self.int_module();
                    format!(
                        "::core::result::Result::<(), self::__tsr_error::Error>::Err({{ let mut __tsr_msg = \"Invalid index : \".encode_utf16().collect::<::std::vec::Vec<u16>>(); __tsr_msg.extend(self::{int_mod}::number_text(__tsr_rel)); self::__tsr_error::Error::new(\"RangeError\", __tsr_msg) }})"
                    )
                };
                let fail_stmt = self.must_propagate(&err_expr)?;
                (
                    out_ty,
                    format!(
                        "{{ let mut __tsr_out = {copy_expr}; let __tsr_idx: f64 = {idx}; let __tsr_val = {val_expr}; let __tsr_rel = if __tsr_idx.is_nan() {{ 0.0_f64 }} else {{ __tsr_idx.trunc() }}; let __tsr_actual = if __tsr_rel < 0.0 {{ __tsr_rel + __tsr_out.len() as f64 }} else {{ __tsr_rel }}; if !__tsr_actual.is_finite() || __tsr_actual < 0.0 || __tsr_actual >= __tsr_out.len() as f64 {{ {fail_stmt}; }} __tsr_out[__tsr_actual as usize] = __tsr_val; __tsr_out }}"
                    ),
                )
            }
            Expr::TypedReorderCopy { input, sort } => {
                let ty = self.expression_type(input, scope)?;
                let kind = if ty == Scalar::Bytes {
                    crate::types::Typed::U8
                } else if let Some(kind) = ty.typed() {
                    kind
                } else {
                    return invalid("toReversed and toSorted require a typed array");
                };
                let (out_ty, copy) = if ty == Scalar::Bytes || kind == crate::types::Typed::View {
                    (
                        Scalar::typed_of(crate::types::Typed::U8),
                        format!("({}).to_vec()", self.expression(input, scope)?.rust),
                    )
                } else {
                    (ty, format!("({}).to_vec()", self.array_view(input, scope)?))
                };
                let op = if *sort
                    && matches!(
                        kind,
                        crate::types::Typed::F16
                            | crate::types::Typed::F32
                            | crate::types::Typed::F64
                    ) {
                    "__tsr_copy[..].sort_by(|left, right| left.is_nan().cmp(&right.is_nan()).then_with(|| left.total_cmp(right)));"
                } else if *sort {
                    "__tsr_copy[..].sort_unstable();"
                } else {
                    "__tsr_copy[..].reverse();"
                };
                (
                    out_ty,
                    format!("{{ let mut __tsr_copy = {copy}; {op} __tsr_copy }}"),
                )
            }
            Expr::DictHas {
                input,
                key,
                inherited,
            } if matches!(&**input, Expr::Load { .. }) => {
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                let (operands, key) = self.locked_text(key, "__tsr_key", scope)?;
                self.require_helpers(&["dict_has"]);
                let (ty, rust) = self.load_view(
                    target,
                    operands,
                    |dict| format!("{dict}.has({key}, {inherited})"),
                    scope,
                )?;
                if ty.dict_value().is_none() {
                    return invalid("key presence requires a dictionary");
                }
                (Scalar::Bool, rust)
            }
            Expr::DictHas {
                input,
                key,
                inherited,
            } => {
                let (dict, ty) = self.receiver(input, scope)?;
                if ty.dict_value().is_none() {
                    return invalid("key presence requires a dictionary");
                }
                let key = self.text_view(key, scope)?;
                self.require_helpers(&["dict_has"]);
                (Scalar::Bool, format!("{dict}.has({key}, {inherited})"))
            }
            Expr::Void => return invalid("no value where one is required"),
            Expr::SymbolNew => (
                Scalar::symbol(),
                "self::__tsr_symbol::Symbol::fresh()".to_owned(),
            ),
            Expr::SymbolCall { op, args } => {
                use crate::ir::SymbolOp as S;
                let [arg] = args.as_slice() else {
                    return invalid("a symbol operation takes one argument");
                };
                let module = "self::__tsr_symbol";
                match op {
                    S::Described => (
                        Scalar::symbol(),
                        format!(
                            "{module}::Symbol::described({})",
                            self.text_view(arg, scope)?
                        ),
                    ),
                    S::WellKnown => (
                        Scalar::symbol(),
                        format!(
                            "{module}::Symbol::well_known({})",
                            self.text_view(arg, scope)?
                        ),
                    ),
                    S::For => (
                        Scalar::symbol(),
                        format!(
                            "{module}::Symbol::registered({})",
                            self.text_view(arg, scope)?
                        ),
                    ),
                    S::Description | S::Text | S::KeyFor => {
                        let symbol = self
                            .expression(arg, scope)?
                            .expect(Scalar::symbol(), "symbol operand")?;
                        match op {
                            S::Description => {
                                (Scalar::OptionalText, format!("({symbol}).description()"))
                            }
                            S::KeyFor => (Scalar::OptionalText, format!("({symbol}).key()")),
                            _ => (Scalar::Text, format!("({symbol}).text()")),
                        }
                    }
                }
            }
            Expr::Closure { ty, body, .. } => {
                // Stored in a value: only as a plain `fn` pointer, which captures nothing.
                let captures = crate::effects::used_names(body)
                    .into_iter()
                    .any(|name| scope.get(name).is_some());
                if captures {
                    return invalid(
                        "a closure that captures locals cannot be stored in an array, record or map, or returned",
                    );
                }
                if crate::effects::body_fails(body, &self.fallible) {
                    return invalid("a function value stored in data cannot throw");
                }
                let closure = self.closure(expr, *ty, false, scope)?;
                let closure = match ty
                    .signature()
                    .and_then(|(params, _)| self.host_call(&closure, &params))
                {
                    Some((body, run)) => {
                        let (params, call) = run.split_once("| ").unwrap_or(("|", &run));
                        format!("{params}| {{ {body}{call} }}")
                    }
                    None => closure,
                };
                (*ty, format!("(({closure}) as fn{})", self.callable(*ty)?))
            }
            Expr::FnRef { name } => {
                let ty = self.function_reference_type(name)?;
                if self.fallible.contains(name.as_str()) {
                    return invalid("a function value stored in data cannot throw");
                }
                let emitted = &self.emitted_globals[name.as_str()];
                let function = match ty
                    .signature()
                    .filter(|_| self.host_runs(emitted))
                    .and_then(|(params, _)| self.host_call(emitted, &params))
                {
                    Some((_, run)) => format!("({})", run.replace(event_loop::BODY, emitted)),
                    None => emitted.clone(),
                };
                (ty, format!("({function} as fn{})", self.callable(ty)?))
            }
            Expr::Invoke {
                callee: target,
                args,
            } => {
                let (callee, ty, fallible) = self.callee(target, scope)?;
                let Some((params, result)) = ty.signature() else {
                    return invalid("only function values can be called");
                };
                if params.len() != args.len() {
                    return invalid(format!(
                        "function value expects {} arguments; got {}",
                        params.len(),
                        args.len()
                    ));
                }
                // The call borrows the function value: arguments that use it again run first.
                let reused = crate::effects::function_value_name(target).is_some_and(|name| {
                    args.iter()
                        .any(|arg| crate::effects::expression_names(arg).contains(name))
                });
                let args = args
                    .iter()
                    .zip(&params)
                    .map(|(arg, param)| self.value_argument(arg, *param, scope))
                    .collect::<Result<Vec<_>>>()?;
                let finish = |call: String| {
                    if !fallible || !propagate {
                        return Ok(call);
                    }
                    self.propagated(&call).ok_or_else(|| {
                        CompileError::InvalidIr(
                            "a failing function value is called where errors cannot propagate"
                                .into(),
                        )
                    })
                };
                if !reused {
                    (result, finish(format!("{callee}({})", args.join(", ")))?)
                } else {
                    if params.iter().any(|param| param.is_composite()) {
                        return invalid(
                            "a function value whose arguments call it again must take plain values",
                        );
                    }
                    let temps = (0..args.len())
                        .map(|index| self.fresh_local_name(&format!("__tsr_value{index}"), scope))
                        .collect::<Vec<_>>();
                    let lets = temps
                        .iter()
                        .zip(&args)
                        .map(|(temp, arg)| format!("let {temp} = {arg}; "))
                        .collect::<String>();
                    let call = finish(format!("{callee}({})", temps.join(", ")))?;
                    (result, format!("{{ {lets}{call} }}"))
                }
            }
            Expr::Func {
                ty,
                value,
                identity,
                recursive,
            } => {
                let made = self.func_value(*ty, value, identity.as_deref(), scope)?;
                if *recursive {
                    // The closure reads itself from a slot filled once it is made.
                    (
                        *ty,
                        format!(
                            "{{ let __tsr_self = <{ty}>::slot(); let __tsr_slot = ::std::sync::Arc::clone(&__tsr_self); {made}.fill(&__tsr_slot) }}"
                        ),
                    )
                } else {
                    (*ty, made)
                }
            }
            Expr::FuncSelf { ty } => {
                if ty.func_signature().is_none() {
                    return invalid("funcself reads an owned function value");
                }
                (*ty, format!("<{ty}>::from_slot(&__tsr_self)"))
            }
            Expr::CallFunc {
                callee,
                args,
                missing,
            } => {
                let target = if missing.is_some() {
                    self.handler_lookup(callee, scope)?
                } else {
                    self.expression(callee, scope)?
                };
                let ty = if missing.is_some() {
                    target.ty.defined()
                } else {
                    Some(target.ty)
                };
                let Some((params, result)) = ty.and_then(Scalar::func_signature) else {
                    return invalid("only owned function values can be called with callfunc");
                };
                if params.len() != args.len() {
                    return invalid(format!(
                        "function value expects {} arguments; got {}",
                        params.len(),
                        args.len()
                    ));
                }
                let args = args
                    .iter()
                    .zip(&params)
                    .map(|(arg, param)| self.value_argument(arg, *param, scope))
                    .collect::<Result<Vec<_>>>()?;
                // The callee is read first (and any lock it takes released), then the arguments.
                let held = self.fresh_local_name("__tsr_callee", scope);
                let call = if let Some(message) = missing {
                    let inputs = self.fresh_local_name("__tsr_inputs", scope);
                    let handler = self.fresh_local_name("__tsr_handler", scope);
                    // (A parameter that is always `undefined` is passed as the unit value itself.)
                    let names = params
                        .iter()
                        .enumerate()
                        .map(|(i, param)| {
                            if *param == Scalar::unit() {
                                "()".to_owned()
                            } else {
                                format!("{inputs}.{i}")
                            }
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    let tuple = args
                        .iter()
                        .map(|value| format!("{value},"))
                        .collect::<String>();
                    // (Matched together, so the temporaries an argument borrows live through the call.)
                    let bound = if params.iter().all(|param| *param == Scalar::unit()) {
                        "_"
                    } else {
                        inputs.as_str()
                    };
                    format!(
                        "match ({held}, ({tuple})) {{ (::core::option::Option::Some({handler}), {bound}) => ({handler}.0)({names}), (::core::option::Option::None, _) => ::core::result::Result::Err(self::__tsr_error::Error::new(\"TypeError\", {message:?}.encode_utf16().collect())) }}"
                    )
                } else {
                    format!("({held}.0)({})", args.join(", "))
                };
                let call = if propagate {
                    let call = self.propagated(&call).ok_or_else(|| {
                        CompileError::InvalidIr(
                            "a function value is called where errors cannot propagate".into(),
                        )
                    })?;
                    if result == Scalar::never() {
                        format!("match {call} {{}}")
                    } else {
                        call
                    }
                } else {
                    call
                };
                (
                    result,
                    format!("{{ let {held} = {}; {call} }}", target.rust),
                )
            }
            Expr::Lend { .. } => {
                return invalid("an owned function value is lent only to a function parameter");
            }
            Expr::CellNew { value } => {
                let value = self.owned_value(value, scope)?;
                let Some(ty) = Scalar::cell(value.ty) else {
                    return invalid(format!("a cell cannot hold {}", value.ty));
                };
                (ty, format!("<{ty}>::new({})", value.rust))
            }
            Expr::CellGet { cell } => {
                let (rust, ty) = self.cell_handle(cell, scope)?;
                (ty, format!("{rust}.get()"))
            }
            Expr::CellSet { cell, value } => {
                let (rust, ty) = self.cell_handle(cell, scope)?;
                let value = self.owned_value(value, scope)?.expect(ty, "cell value")?;
                // The value is computed (and any cell it reads released) before the write.
                let held = self.fresh_local_name("__tsr_value", scope);
                (
                    Scalar::Void,
                    format!("{{ let {held} = {value}; {rust}.set({held}) }}"),
                )
            }
            Expr::CellIncrement {
                cell,
                delta,
                prefix,
            } => {
                let (rust, ty) = self.cell_handle(cell, scope)?;
                if ty != Scalar::F64 {
                    return invalid("only a number cell can be incremented");
                }
                let held = self.fresh_local_name("__tsr_value", scope);
                let result = if *prefix {
                    format!("{held} + {delta:?}_f64")
                } else {
                    held.clone()
                };
                (
                    Scalar::F64,
                    format!(
                        "{{ let {held} = {rust}.get(); {rust}.set({held} + {delta:?}_f64); {result} }}"
                    ),
                )
            }
            Expr::OptionalChain { input, name, then } => {
                self.optional_chain(input, name, then, scope)?
            }
            Expr::Bind {
                name,
                value,
                effects,
                then,
            } => {
                let value = self.owned_value(value, scope)?;
                let mut inner = scope.clone();
                inner.enter();
                self.bind_local(
                    &mut inner,
                    name,
                    Local {
                        ty: value.ty,
                        mutable: false,
                        borrowed: false,
                    },
                )?;
                let emitted = self.emitted_name(name, &inner).to_owned();
                let mut text = String::new();
                let mut idle = !effects.is_empty();
                for effect in effects {
                    let effect = self.expression(effect, &inner)?;
                    // (`undefined` itself does nothing.)
                    if effect.rust == "()" {
                        continue;
                    }
                    idle = false;
                    // Discard a computed value explicitly, including must-use
                    // results and arithmetic containing observable calls.
                    let discard = if effect.ty == Scalar::Void || effect.ty == Scalar::unit() {
                        ""
                    } else {
                        "let _ = "
                    };
                    if effect.rust != "()" {
                        text.push_str(&format!(" {discard}{};", effect.rust));
                    }
                }
                let result = self.expression(then, &inner)?;
                if idle && result.rust == emitted {
                    return Ok(value);
                }
                // A function pointer cast in tail position needs no parentheses.
                let tail = if matches!(then.as_ref(), Expr::FnRef { .. } | Expr::Closure { .. }) {
                    integers::unparen(&result.rust)
                } else {
                    &result.rust
                };
                text.push_str(&format!(" {tail} }}"));
                // (`()` is not bound where nothing reads it: only the effects run.)
                let binding = if value.rust == "()" && !text.contains(&emitted) {
                    String::new()
                } else {
                    format!(" let {emitted} = {};", value.rust)
                };
                (result.ty, format!("{{{binding}{text}"))
            }
            Expr::ObjNew { class, fields } => self.object_new(class, fields, scope)?,
            Expr::Load { .. }
                if self
                    .in_place
                    .borrow()
                    .as_ref()
                    .is_some_and(|(address, ..)| *address == std::ptr::from_ref(expr) as usize) =>
            {
                // Read in place under the lock the enclosing code holds.
                let (place, ty) = self
                    .in_place
                    .borrow()
                    .as_ref()
                    .map(|(_, place, ty)| (place.clone(), *ty))
                    .expect("checked in-place read");
                let rust = if ty.is_owned() {
                    format!("{place}.clone()")
                } else {
                    place
                };
                (ty, rust)
            }
            Expr::Load { target } => {
                let (ty, rust) = self.load(target, scope)?;
                // `*o.ref_x()` under a held lock: an operand needs the dereference grouped.
                let rust = if rust.starts_with('*') {
                    wrap(rust)
                } else {
                    rust
                };
                (ty, rust)
            }
            Expr::InstanceOf { value, class, or } => (
                Scalar::Bool,
                self.instance_of(value, class, or.as_deref(), scope)?,
            ),
            Expr::ArrayFill { ty, length, value } => {
                let Some(element) = ty.element() else {
                    return invalid("Array.fill requires an array type");
                };
                // `new Array(n)` of an array that may have holes fills it with holes (`None`).
                let holes = element.defined().is_some();
                if !holes && !matches!(element, Scalar::F64 | Scalar::Bool | Scalar::Text) {
                    return invalid("Array.fill requires numbers, booleans or strings");
                }
                let length = self.array_length(length, false, scope)?;
                let value = self
                    .owned_value(value, scope)?
                    .expect(element, "fill value")?;
                let size = self.fresh_local_name("__tsr_length", scope);
                (
                    *ty,
                    format!("{{ let {size} = {length}; ::std::vec![{value}; {size}] }}"),
                )
            }
            Expr::ArrayRange { length } => {
                let length = self.array_length(length, true, scope)?;
                (
                    Scalar::NumberArray,
                    format!(
                        "(0..({length}) as u32).map(::core::primitive::f64::from).collect::<::std::vec::Vec<_>>()"
                    ),
                )
            }
            Expr::BytesWords { input, count } => {
                let bytes = self.expression(input, scope)?.rust;
                let n = self.expression(count, scope)?.rust;
                (
                    Scalar::typed_of(crate::types::Typed::U32),
                    format!(
                        "{{ let __tsr_n = ({n}) as usize; ({bytes}).chunks_exact(4).take(__tsr_n).map(|__tsr_c| u32::from_ne_bytes([__tsr_c[0], __tsr_c[1], __tsr_c[2], __tsr_c[3]])).collect::<::std::vec::Vec<u32>>() }}"
                    ),
                )
            }
            Expr::TypedNew {
                ty,
                length,
                source,
                buffer,
                fill,
            } => {
                let Some(kind) = ty.typed() else {
                    return invalid("typed array construction requires a typed array type");
                };
                if fill.is_some()
                    && (length.is_none()
                        || *buffer
                        || kind == crate::types::Typed::View
                        || kind.is_bigint())
                {
                    return invalid("fill of a new typed array requires a length");
                }
                let element = kind.rust();
                let module = self.typed_module().to_owned();
                match (length, source) {
                    (Some(length), None) => {
                        let checked = self.catches && crate::effects::typed_length_throws(length);
                        let length = self
                            .expression(length, scope)?
                            .expect(Scalar::F64, "typed array length")?;
                        self.require_helpers(&["typed_new"]);
                        let made = if checked {
                            let call = format!("self::{module}::zeroed::<{element}>({length})");
                            let invalid = if *buffer {
                                "\"Invalid array buffer length\".encode_utf16().collect()"
                                    .to_owned()
                            } else {
                                self.require_helpers(&["number_text"]);
                                format!(
                                    "{{ let mut msg = \"Invalid typed array length: \".encode_utf16().collect::<::std::vec::Vec<u16>>(); msg.extend(self::{}::number_text(n)); msg }}",
                                    self.int_module()
                                )
                            };
                            let pattern = if *buffer { "_" } else { "n" };
                            let call = format!(
                                "{call}.map_err(|reason| self::__tsr_error::Error::new(\"RangeError\", match reason {{ ::core::option::Option::Some({pattern}) => {invalid}, ::core::option::Option::None => \"Array buffer allocation failed\".encode_utf16().collect() }}))"
                            );
                            if propagate {
                                self.must_propagate(&call)?
                            } else {
                                call
                            }
                        } else {
                            self.require_helpers(&["typed_zeroed"]);
                            format!(
                                "self::{module}::zeroed_or_panic::<{element}>({length}, {buffer})"
                            )
                        };
                        match fill {
                            Some(value) => {
                                let value = self
                                    .expression(value, scope)?
                                    .expect(Scalar::F64, "fill value")?;
                                let array = self.fresh_pattern_name("__tsr_filled");
                                let number = self.fresh_pattern_name("__tsr_fill_value");
                                let converted = self.typed_conversion(kind, &number);
                                (
                                    *ty,
                                    format!(
                                        "{{ let mut {array}: ::std::vec::Vec<{element}> = {made}; \
                                         let {number}: f64 = {value}; {array}.fill({converted}); {array} }}"
                                    ),
                                )
                            }
                            None => (*ty, made),
                        }
                    }
                    (None, Some(source)) => {
                        let source_ty = self.expression_type(source, scope)?;
                        let view = if source_ty == Scalar::Bytes {
                            self.expression(source, scope)?
                                .expect(Scalar::Bytes, "typed array source")?
                        } else {
                            self.array_view(source, scope)?
                        };
                        let same = source_ty == *ty
                            || (source_ty == Scalar::Bytes && kind == crate::types::Typed::U8)
                            || (source_ty == Scalar::NumberArray
                                && kind == crate::types::Typed::F64);
                        let bigint_source = source_ty
                            == Scalar::array(Scalar::bigint()).expect("an array of bigints");
                        let rust = if same {
                            format!("{view}.to_vec()")
                        } else if kind.is_bigint() || bigint_source {
                            // Bigints convert only into a BigInt64Array or BigUint64Array (as
                            // their low 64 bits), and only bigints do.
                            if !(kind.is_bigint() && bigint_source) {
                                return invalid(format!("a {ty} cannot be built from {source_ty}"));
                            }
                            // The low 64 bits of each (borrowed) bigint.
                            let convert = if kind == crate::types::Typed::I64 {
                                "|value| self::__tsr_bigint::to_u64(value) as i64"
                            } else {
                                "self::__tsr_bigint::to_u64"
                            };
                            format!(
                                "{view}.iter().map({convert}).collect::<::std::vec::Vec<{element}>>()"
                            )
                        } else if source_ty == Scalar::NumberArray {
                            let convert = self.typed_conversion(kind, "value");
                            format!(
                                "{view}.iter().map(|&value| {convert}).collect::<::std::vec::Vec<{element}>>()"
                            )
                        } else if source_ty.typed().is_some() || source_ty == Scalar::Bytes {
                            let convert =
                                self.typed_conversion(kind, &number_of(source_ty, "value"));
                            format!(
                                "{view}.iter().map(|&value| {convert}).collect::<::std::vec::Vec<{element}>>()"
                            )
                        } else {
                            return invalid(format!(
                                "a typed array cannot be built from {source_ty}"
                            ));
                        };
                        (*ty, rust)
                    }
                    _ => return invalid("typed array construction takes a length or a source"),
                }
            }
            Expr::TypedAt { input, index, .. } if matches!(&**input, Expr::Load { .. }) => {
                // One element of a typed array in a static cell, read under the lock.
                let ty = self.expression_type(input, scope)?;
                if !ty
                    .typed()
                    .is_some_and(|kind| kind != crate::types::Typed::View)
                {
                    return invalid(format!("typed index reads are unsupported for {ty}"));
                }
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                self.require_helpers(&["array_at"]);
                let module = self.array_module().to_owned();
                let widen = number_map(ty);
                (
                    typed_read(ty),
                    self.load_at(target, index, &module, "at", widen, scope)?,
                )
            }
            Expr::TypedAt { input, index, .. } => {
                let ty = self.expression_type(input, scope)?;
                if !ty
                    .typed()
                    .is_some_and(|kind| kind != crate::types::Typed::View)
                {
                    return invalid(format!("typed index reads are unsupported for {ty}"));
                }
                let input = self.array_view(input, scope)?;
                let index = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "typed array index")?;
                self.require_helpers(&["array_at"]);
                let module = self.array_module();
                let widen = number_map(ty);
                (
                    typed_read(ty),
                    format!("self::{module}::at({input}, {index}){widen}"),
                )
            }
            Expr::ByteView { input } => {
                let ty = self.expression_type(input, scope)?;
                if !matches!(
                    ty.typed(),
                    Some(
                        crate::types::Typed::U8
                            | crate::types::Typed::U8Clamped
                            | crate::types::Typed::View
                    )
                ) {
                    return invalid(format!("a byte view requires owned bytes, got {ty}"));
                }
                (Scalar::Bytes, self.array_view(input, scope)?)
            }
            Expr::BufferView { input } => {
                if !matches!(&**input, Expr::Move { .. }) && !is_fresh(input) {
                    return invalid("a DataView result must own its bytes");
                }
                let value = self
                    .expression(input, scope)?
                    .expect(Scalar::typed_of(crate::types::Typed::U8), "DataView bytes")?;
                (Scalar::typed_of(crate::types::Typed::View), value)
            }
            Expr::TextEncode { input } => {
                let text = self.text_view(input, scope)?;
                self.require_helpers(&["text_encode"]);
                (
                    Scalar::typed_of(crate::types::Typed::U8),
                    format!("self::{}::encode({text})", self.typed_module()),
                )
            }
            Expr::BigIntFrom { value } => {
                let value = self.expression(value, scope)?;
                let rust = match value.ty {
                    Scalar::F64 => format!("self::__tsr_bigint::from_number({})", value.rust),
                    Scalar::Bool => format!(
                        "self::__tsr_bigint::BigInt::from_u64(u64::from({}))",
                        value.rust
                    ),
                    Scalar::Text => format!("self::__tsr_bigint::from_text(&{})", value.rust),
                    ty if ty == Scalar::bigint() => value.rust,
                    ty => return invalid(format!("BigInt of {ty}")),
                };
                (Scalar::bigint(), rust)
            }
            Expr::BigIntCall { op, args } => self.bigint_call(*op, args, scope, propagate)?,
            Expr::Js {
                function,
                receiver,
                args,
            } => self.js_call(function, receiver.as_deref(), args, scope, propagate)?,
            Expr::Host { op, args } => {
                let (ty, rust) = self.host_expression(op, args, scope, propagate)?;
                (ty, wrap(rust))
            }
            Expr::BigIntNumber { value } => {
                let value = self.bigint_operand(value, scope)?;
                (
                    Scalar::F64,
                    format!("self::__tsr_bigint::to_number({value})"),
                )
            }
            Expr::ErrorPart { .. }
            | Expr::ErrorSet { .. }
            | Expr::Caught { .. }
            | Expr::CaughtIs { .. }
            | Expr::CaughtObject { .. } => {
                let (ty, rust) = self.caught_expression(expr, scope)?;
                (ty, wrap(rust))
            }
            Expr::Mutate { target, op, args } => self.mutate(target, *op, args, scope)?,
            Expr::Copy { name } => {
                let Some(local) = scope.get(name) else {
                    return invalid(format!("unknown parameter {name:?}"));
                };
                if local.ty == Scalar::Bytes {
                    // A borrowed Uint8Array kept by a value: callers pass fresh bytes.
                    let emitted = self.emitted_name(name, scope);
                    return Ok(Rendered {
                        ty: Scalar::typed_of(crate::types::Typed::U8),
                        rust: format!("{emitted}.to_vec()"),
                    });
                }
                if !local.ty.is_collection() {
                    return invalid("copy requires an array or dictionary");
                }
                let emitted = self.emitted_name(name, scope);
                // A typed array, owned or a slice a function value was lent (`to_vec` copies both).
                if local.ty.typed().is_some() {
                    return Ok(Rendered {
                        ty: local.ty,
                        rust: format!("{emitted}.to_vec()"),
                    });
                }
                // An owned local that never changes (a copy itself, such as an array read from a
                // record into a `const`): another copy.
                if !local.borrowed {
                    return Ok(Rendered {
                        ty: local.ty,
                        rust: format!("{emitted}.clone()"),
                    });
                }
                let method = if local.ty.element().is_some() {
                    "to_vec"
                } else {
                    "clone"
                };
                (local.ty, format!("{emitted}.{method}()"))
            }
            // (A dynamic value lent to this function is a handle: another one is given away.)
            Expr::Move { name }
                if scope
                    .get(name)
                    .is_some_and(|local| local.borrowed && local.ty == Scalar::dynamic()) =>
            {
                return self.expression(&Expr::Variable { name: name.clone() }, scope);
            }
            Expr::Move { name } => {
                let Some(local) = scope.get(name).filter(|local| !local.borrowed) else {
                    return invalid(format!("only an owned local can be moved: {name}"));
                };
                (local.ty, self.emitted_name(name, scope).to_owned())
            }
            Expr::MoveField { name, field } => {
                let Some(local) = scope.get(name).filter(|local| !local.borrowed) else {
                    return invalid(format!(
                        "only an owned record local can be moved from: {name}"
                    ));
                };
                let (ty, emitted) = self.field(local.ty, field)?;
                (ty, format!("{}.{emitted}", self.emitted_name(name, scope)))
            }
            Expr::Take { name } => {
                let Some(local) = scope
                    .get(name)
                    .filter(|local| local.mutable && !local.borrowed)
                else {
                    return invalid(format!("only a mutable owned local can be taken: {name}"));
                };
                (
                    local.ty,
                    format!("::core::mem::take(&mut {})", self.emitted_name(name, scope)),
                )
            }
            Expr::Stopped { ty, message } => {
                (*ty, format!("::core::unreachable!(\"{{}}\", {message:?})"))
            }
            Expr::Undefined { ty, annotated } => {
                let Some(defined) = ty.defined() else {
                    return invalid("undefined requires an optional type");
                };
                if *annotated {
                    (*ty, format!("::core::option::Option::<{defined}>::None"))
                } else {
                    (*ty, "::core::option::Option::None".to_owned())
                }
            }
            Expr::Some { value } => {
                let value = self.owned_value(value, scope)?;
                let Some(ty) = Scalar::optional(value.ty) else {
                    return invalid(format!("{} cannot be optional", value.ty));
                };
                let rust = if value.ty.signature().is_some() {
                    integers::unparen(&value.rust)
                } else {
                    &value.rust
                };
                (ty, format!("::core::option::Option::Some({rust})"))
            }
            Expr::Nullish { op, value } => {
                // `null` and `undefined` tests match the value in place: their patterns bind
                // nothing, so nothing is moved or copied.
                let place = match op {
                    NullishOp::IsNull | NullishOp::IsEmpty => self.place(value, scope)?,
                    _ => None,
                };
                let value = match place {
                    Some((rust, ty)) => Rendered { ty, rust },
                    None => self.owned_value(value, scope)?,
                };
                let inner = value.ty.defined();
                let nullish = inner.is_some_and(|inner| inner.defined().is_some());
                match op {
                    NullishOp::FromUndefined => {
                        let Some(ty) = inner.filter(|_| !nullish).and_then(Scalar::optional) else {
                            return invalid("expected a T | undefined value");
                        };
                        let Some(ty) = Scalar::optional(ty) else {
                            return invalid("expected a T | undefined value");
                        };
                        // A value read out of module data is a dereference, which binds
                        // looser than the method.
                        let receiver = if value.rust.starts_with('*') {
                            format!("({})", value.rust)
                        } else {
                            value.rust.clone()
                        };
                        (ty, format!("{receiver}.map(::core::option::Option::Some)"))
                    }
                    _ if !nullish => return invalid("expected a T | null | undefined value"),
                    NullishOp::IsNull => (
                        Scalar::Bool,
                        format!(
                            "::core::matches!({}, ::core::option::Option::Some(::core::option::Option::None))",
                            value.rust
                        ),
                    ),
                    NullishOp::IsEmpty => (
                        Scalar::Bool,
                        format!(
                            "!::core::matches!({}, ::core::option::Option::Some(::core::option::Option::Some(_)))",
                            value.rust
                        ),
                    ),
                    NullishOp::Flatten => (
                        inner.expect("a nullish value"),
                        if value.rust.starts_with('*') {
                            format!("({}).flatten()", value.rust)
                        } else {
                            format!("{}.flatten()", value.rust)
                        },
                    ),
                }
            }
            Expr::Union { op, value, ty } => self.union_operation(*op, value, *ty, scope)?,
            // An object literal of a record whose fields change: a new shared object.
            Expr::RecordLiteral { ty, fields } if ty.is_class() => {
                let Some(class) = ty.class_name() else {
                    return invalid("object literal requires a class type");
                };
                self.object_new(&class, fields, scope)?
            }
            Expr::RecordLiteral { ty, fields } => {
                let Some(name) = ty.record_name() else {
                    return invalid("record literal requires a record type");
                };
                let Some(declared) = self.records.get(name.as_str()) else {
                    return invalid(format!("unknown record {name}"));
                };
                if declared.len() != fields.len() {
                    return invalid(format!("record {name} literal must set every field"));
                }
                if let Some(variants) = self.enums.get(name.as_str()) {
                    return Ok(Rendered {
                        ty: *ty,
                        rust: self.enum_literal(&name, variants, fields, scope)?,
                    });
                }
                let values = declared
                    .iter()
                    .zip(fields)
                    .map(|((field, emitted), value)| {
                        let value = self
                            .owned_value(value, scope)?
                            .expect(field.ty, "record field")?;
                        Ok(if value == *emitted {
                            value
                        } else {
                            format!("{emitted}: {value}")
                        })
                    })
                    .collect::<Result<Vec<_>>>()?;
                // Two missing fields or more are left to `Default`.
                let missing = |value: &String| value.ends_with(": ::core::option::Option::None");
                let values = if values.iter().filter(|value| missing(value)).count() > 1
                    && self.has_default(&name)
                {
                    let mut set: Vec<_> =
                        values.into_iter().filter(|value| !missing(value)).collect();
                    set.push("..::core::default::Default::default()".to_owned());
                    set
                } else {
                    values
                };
                (*ty, format!("{name} {{ {} }}", values.join(", ")))
            }
            Expr::Field { input, name } if self.alias_of(input).is_some() => {
                let alias = self.alias_of(input).expect("matched an alias");
                let (ty, rust) = self.alias_field(&alias, name)?;
                if ty.is_collection() {
                    return invalid(format!(
                        "collection field {name} can only be read, iterated, passed or returned"
                    ));
                }
                (ty, rust)
            }
            Expr::Field { input, name } => {
                if let Some((place, ty)) = self.place(expr, scope)? {
                    if ty.is_collection() {
                        return invalid(format!(
                            "collection field {name} can only be read, iterated, passed or returned"
                        ));
                    }
                    let value = if ty.is_owned() {
                        format!("{place}.clone()")
                    } else {
                        place
                    };
                    (ty, value)
                } else if let Some(value) = self.enum_value(input, name, scope)? {
                    (value.ty, value.rust)
                } else {
                    let record = self.render_expression(input, scope, true)?;
                    if let Some(root) = record.ty.class_name() {
                        // A field of an object, read under its lock (the frontend reads
                        // collection fields through `load`, which checks that sharing them
                        // cannot be observed).
                        let (ty, emitted, _) = self.class_field(&root, name)?;
                        if ty.is_collection() {
                            return invalid(format!(
                                "collection field {name} of an object must be read through a load"
                            ));
                        }
                        let read = if ty.is_owned() {
                            format!("o.ref_{emitted}().clone()")
                        } else {
                            format!("*o.ref_{emitted}()")
                        };
                        (ty, format!("{}.with(|o| {read})", record.rust))
                    } else {
                        let (ty, emitted) = self.field(record.ty, name)?;
                        (ty, format!("{}.{emitted}", record.rust))
                    }
                }
            }
            Expr::ArrayLength { input } => {
                let input = self.array_view(input, scope)?;
                (Scalar::F64, wrap(format!("{input}.len() as f64")))
            }
            Expr::ArrayAt {
                input,
                index,
                relative,
                nullable,
            } if matches!(&**input, Expr::Load { .. }) => {
                let ty = self.expression_type(input, scope)?;
                let Some(element) = ty.element() else {
                    return invalid(format!("index reads are unsupported for {ty}"));
                };
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                let (helper, function) = if *relative {
                    ("array_at_relative", "at_relative")
                } else {
                    ("array_at", "at")
                };
                self.require_helpers(&[helper]);
                let module = self.array_module().to_owned();
                let read = self.load_at(target, index, &module, function, "", scope)?;
                Self::lookup_result(element, read, *nullable)?
            }
            Expr::ArrayAt {
                input,
                index,
                relative,
                nullable,
            } => {
                let ty = self.expression_type(input, scope)?;
                let Some(element) = ty.element() else {
                    return invalid(format!("index reads are unsupported for {ty}"));
                };
                let input = self.array_view(input, scope)?;
                let index = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "array index")?;
                let (helper, function) = if *relative {
                    ("array_at_relative", "at_relative")
                } else {
                    ("array_at", "at")
                };
                self.require_helpers(&[helper]);
                let module = self.array_module();
                Self::lookup_result(
                    element,
                    format!("self::{module}::{function}({input}, {index})"),
                    *nullable,
                )?
            }
            Expr::Increment {
                name,
                delta,
                prefix,
            } => {
                let Some(local) = scope.get(name) else {
                    return invalid(format!("unknown local {name:?}"));
                };
                if local.ty != Scalar::F64
                    || !local.mutable
                    || local.borrowed
                    || scope.int(name).is_some()
                {
                    return invalid("increment requires a mutable number local");
                }
                if delta.abs() != 1.0 {
                    return invalid("increment step must be 1 or -1");
                }
                self.require_helpers(&["increment"]);
                let name = self.emitted_name(name, scope);
                (
                    Scalar::F64,
                    format!(
                        "self::{}::increment(&mut {name}, {delta:?}_f64, {prefix})",
                        self.int_module()
                    ),
                )
            }
            Expr::AssignValue {
                name,
                value,
                cell: true,
            } => {
                let (rust, ty) = self.cell_handle(&Expr::Variable { name: name.clone() }, scope)?;
                if ty.signature().is_some() {
                    return invalid("an assignment value requires a cell holding no function");
                }
                let value = self
                    .owned_value(value, scope)?
                    .expect(ty, "assigned value")?;
                // The value is computed (and any cell it reads released) before the write.
                let held = self.fresh_local_name("__tsr_value", scope);
                let copy = if ty.is_owned() {
                    format!("{held}.clone()")
                } else {
                    held.clone()
                };
                (
                    ty,
                    format!("{{ let {held} = {value}; {rust}.set({copy}); {held} }}"),
                )
            }
            Expr::AssignValue { name, value, .. } => {
                let Some(local) = scope.get(name) else {
                    return invalid(format!("unknown local {name:?}"));
                };
                let ty = local.ty;
                if !local.mutable || local.borrowed || ty.signature().is_some() {
                    return invalid(
                        "an assignment value requires a mutable local holding no function",
                    );
                }
                let value = self
                    .owned_value(value, scope)?
                    .expect(ty, "assigned value")?;
                let name = self.emitted_name(name, scope);
                let read = if ty.is_owned() {
                    format!("{name}.clone()")
                } else {
                    name.to_owned()
                };
                (ty, format!("{{ {name} = {value}; {read} }}"))
            }
            Expr::ArraySlice { input, start, end } if matches!(&**input, Expr::Load { .. }) => {
                // A copy of part of an array in a field, made under its lock (the bounds are
                // evaluated first).
                let Expr::Load { target } = &**input else {
                    unreachable!("matched a field read")
                };
                let start = self
                    .expression(start, scope)?
                    .expect(Scalar::F64, "slice start")?;
                let end = match end {
                    Some(end) => self
                        .expression(end, scope)?
                        .expect(Scalar::F64, "slice end")?,
                    None => "::core::primitive::f64::INFINITY".to_owned(),
                };
                let start_name = self.fresh_local_name("__tsr_start", scope);
                let end_name = self.fresh_local_name("__tsr_end", scope);
                self.require_helpers(&["array_slice"]);
                let module = self.array_module().to_owned();
                let (ty, rust) = self.load_view(
                    target,
                    vec![(start_name.clone(), start), (end_name.clone(), end)],
                    |items| {
                        format!(
                            "self::{module}::slice({items}.as_slice(), {start_name}, {end_name})"
                        )
                    },
                    scope,
                )?;
                if !ty.is_sequence() {
                    return invalid(format!("slice is unsupported for {ty}"));
                }
                (ty, rust)
            }
            Expr::ArrayFlat { input } => {
                let (arr, ty) = self.receiver(input, scope)?;
                let Some(inner) = ty.element() else {
                    return invalid("flat requires an array");
                };
                let Some(elem) = inner.element() else {
                    return invalid("flat requires a nested array");
                };
                let Some(out_ty) = Scalar::array(elem) else {
                    return invalid(format!("an array of {elem} is unsupported"));
                };
                (
                    out_ty,
                    format!(
                        "{arr}.iter().flat_map(|__tsr_row| __tsr_row.iter().cloned()).collect::<::std::vec::Vec<_>>()"
                    ),
                )
            }
            Expr::ArraySlice { input, start, end } => {
                let ty = self.expression_type(input, scope)?;
                if !ty.is_sequence() {
                    return invalid(format!("slice is unsupported for {ty}"));
                }
                let input = self.array_view(input, scope)?;
                let start = self
                    .expression(start, scope)?
                    .expect(Scalar::F64, "slice start")?;
                let end = match end {
                    Some(end) => self
                        .expression(end, scope)?
                        .expect(Scalar::F64, "slice end")?,
                    None => "::core::primitive::f64::INFINITY".to_owned(),
                };
                self.require_helpers(&["array_slice"]);
                let module = self.array_module();
                (
                    ty,
                    format!("self::{module}::slice({input}, {start}, {end})"),
                )
            }
            Expr::IsUndefined { value, negate } => {
                let method = if *negate { "is_some" } else { "is_none" };
                if let Some((place, ty)) = self.place(value, scope)?
                    && let Some(defined) = ty.defined()
                {
                    // (An optional `undefined` is `undefined` whether it is set or not.)
                    let rust = if defined == Scalar::unit() {
                        format!("{{ let _ = &{place}; {} }}", !negate)
                    } else {
                        format!("{place}.{method}()")
                    };
                    return Ok(Rendered {
                        ty: Scalar::Bool,
                        rust,
                    });
                }
                let value = self.render_expression(value, scope, true)?;
                let Some(defined) = value.ty.defined() else {
                    return invalid("only optional values can be compared with undefined");
                };
                if defined == Scalar::unit() {
                    return Ok(Rendered {
                        ty: Scalar::Bool,
                        rust: format!("{{ let _ = {}; {} }}", value.rust, !negate),
                    });
                }
                let method = if *negate { "is_some" } else { "is_none" };
                (Scalar::Bool, format!("{}.{method}()", value.rust))
            }
            Expr::Unwrap { value }
                if let Some((place, ty)) = self.enum_unwrapped(value, scope)? =>
            {
                let value = if ty.is_owned() {
                    format!("{place}.clone()")
                } else {
                    place
                };
                (ty, value)
            }
            Expr::Unwrap { value } => {
                let value_ir = &**value;
                let value = self.render_expression(value, scope, true)?;
                let Some(defined) = value.ty.defined() else {
                    return invalid("only optional values can be unwrapped");
                };
                if matches!(value_ir, Expr::Undefined { .. }) {
                    // A value known to be missing: the read of a property by a key that is none
                    // of those its type names.
                    (
                        defined,
                        "::core::panic!(\"a key outside those its type names is unsupported\")"
                            .to_owned(),
                    )
                } else if defined == Scalar::unit() && read_only(value_ir) {
                    // `undefined` is the only value of an optional `undefined`.
                    (defined, String::from("()"))
                } else if defined == Scalar::unit() {
                    // (Not set, it reads as the same value.)
                    (defined, format!("{}.unwrap_or_default()", value.rust))
                } else {
                    (defined, defined_value(&value.rust, defined))
                }
            }
            Expr::Expect { value, error } => {
                // (Bound by a `let`, so it needs no parentheses.)
                let value = self.render_expression(value, scope, false)?;
                let Some(defined) = value.ty.defined() else {
                    return invalid("only optional values can be unwrapped");
                };
                let error = self.thrown(error, scope)?;
                let held = self.fresh_local_name("__tsr_defined", scope);
                let input = self.fresh_local_name("__tsr_expected", scope);
                (
                    defined,
                    format!(
                        "{{ let {input} = {}; match {input} {{ ::core::option::Option::Some({held}) => {held}, ::core::option::Option::None => {} }} }}",
                        value.rust,
                        self.throw_statement(&error).trim_end_matches(';')
                    ),
                )
            }
            Expr::Truthy { value } if self.expression_type(value, scope)? == Scalar::bigint() => {
                let value = self.bigint_operand(value, scope)?;
                (
                    Scalar::Bool,
                    wrap(format!("!self::__tsr_bigint::BigInt::is_zero({value})")),
                )
            }
            Expr::Truthy { value } if self.expression_type(value, scope)? == Scalar::Text => {
                let text = self.text_view(value, scope)?;
                (Scalar::Bool, wrap(format!("!{text}.is_empty()")))
            }
            Expr::Truthy { value }
                if self.expression_type(value, scope)? == Scalar::OptionalText =>
            {
                // Tested in place: a non-empty string is truthy.
                let render = || -> Result<String> {
                    let view = self.optional_text_view(value, 1, scope)?;
                    Ok(format!("{view}.is_some_and(|text| !text.is_empty())"))
                };
                let rust = match self.under_lock(&[value], scope, render)? {
                    Some(rust) => rust,
                    None => render()?,
                };
                (Scalar::Bool, rust)
            }
            Expr::Truthy { value } => {
                if let Some((place, ty)) = self.place(value, scope)?
                    && ty.is_owned()
                    && ty.defined().is_some_and(|inner| {
                        inner.is_composite() || inner.signature().is_some() || inner.is_class()
                    })
                {
                    return Ok(Rendered {
                        ty: Scalar::Bool,
                        rust: format!("{place}.is_some()"),
                    });
                }
                let value = self.expression(value, scope)?;
                let rust = match value.ty {
                    Scalar::Bool => value.rust,
                    ty if ty == Scalar::date() => format!("{}.is_truthy()", value.rust),
                    Scalar::F64 => {
                        if let Some(rust) = length_comparison(&value.rust, "!=", "0") {
                            rust
                        } else {
                            self.require_helpers(&["truthy"]);
                            format!("self::{}::truthy({})", self.int_module(), value.rust)
                        }
                    }
                    Scalar::OptionalNumber => {
                        self.require_helpers(&["truthy"]);
                        format!(
                            "({}).is_some_and(self::{}::truthy)",
                            value.rust,
                            self.int_module()
                        )
                    }
                    Scalar::Text => wrap(format!("!({}).is_empty()", value.rust)),
                    Scalar::OptionalText => {
                        format!("({}).is_some_and(|text| !text.is_empty())", value.rust)
                    }
                    Scalar::Bytes | Scalar::DataView => {
                        return invalid("byte views are always truthy; test their length instead");
                    }
                    ty if ty.defined() == Some(Scalar::Bool) => wrap(format!(
                        "({}) == ::core::option::Option::Some(true)",
                        value.rust
                    )),
                    ty if ty.defined().is_some_and(|inner| {
                        inner.union_members().is_some() || inner.defined().is_some()
                    }) =>
                    {
                        return invalid(format!("the truthiness of {ty} depends on its value"));
                    }
                    ty if ty.defined().is_some() => format!("({}).is_some()", value.rust),
                    _ => {
                        return invalid(
                            "arrays and records are always truthy; test a field or length instead",
                        );
                    }
                };
                (Scalar::Bool, rust)
            }
            Expr::Unary { op, value }
                if matches!(op, Unary::Neg | Unary::BitNot)
                    && self.expression_type(value, scope)? == Scalar::bigint() =>
            {
                let value = self.bigint_operand(value, scope)?;
                let function = if *op == Unary::Neg { "neg" } else { "bit_not" };
                (
                    Scalar::bigint(),
                    format!("self::__tsr_bigint::{function}({value})"),
                )
            }
            Expr::Unary {
                op: Unary::BitNot,
                value,
            } => {
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::F64, "bitwise not operand")?;
                self.require_helpers(&["int_not", "int32", "uint32"]);
                let module = self.int_module();
                (Scalar::F64, format!("self::{module}::not({value})"))
            }
            Expr::Unary { op, value } => {
                let ty = if *op == Unary::Not {
                    Scalar::Bool
                } else {
                    Scalar::F64
                };
                let value = self
                    .render_expression(value, scope, true)?
                    .expect(ty, "unary operand")?;
                // `!items.length`: a length is no number here.
                if *op == Unary::Not
                    && let Some(rest) = without_parens(&value).strip_prefix('!')
                    && rest.ends_with(".is_empty()")
                    && length(&format!(
                        "{}.len() as f64",
                        rest.trim_end_matches(".is_empty()")
                    ))
                    .is_some()
                {
                    return Ok(Rendered {
                        ty,
                        rust: rest.to_owned(),
                    });
                }
                if *op == Unary::Not
                    && let Some(rest) = without_parens(&value).strip_prefix('!')
                    && rest.ends_with("().is_empty())")
                    && is_path(rest.split(".with(|o| o.ref_").next().unwrap_or_default())
                    && rest.matches(".with(").count() == 1
                {
                    return Ok(Rendered {
                        ty,
                        rust: rest.to_owned(),
                    });
                }
                let operator = if *op == Unary::Positive {
                    ""
                } else if *op == Unary::Neg {
                    "-"
                } else {
                    "!"
                };
                (ty, wrap(format!("{operator}{value}")))
            }
            Expr::Binary { op, left, right }
                if self.expression_type(left, scope)? == Scalar::bigint()
                    || self.expression_type(right, scope)? == Scalar::bigint() =>
            {
                self.bigint_binary(*op, left, right, scope)?
            }
            Expr::Binary { op, left, right } if op.is_bitwise() => {
                let left = self
                    .expression(left, scope)?
                    .expect(Scalar::F64, "bitwise left operand")?;
                let right = self
                    .expression(right, scope)?
                    .expect(Scalar::F64, "bitwise right operand")?;
                (Scalar::F64, self.integer_call(*op, &left, &right))
            }
            Expr::Binary { op, left, right }
                if matches!(op, Binary::Lt | Binary::Le | Binary::Gt | Binary::Ge)
                    && self.expression_type(left, scope)? == Scalar::Text =>
            {
                // JavaScript orders strings by UTF-16 code units, as Rust orders `[u16]`.
                let left = self.text_view(left, scope)?;
                if self.expression_type(right, scope)? != Scalar::Text {
                    return invalid("expected text right operand");
                }
                let right = self.text_view(right, scope)?;
                (Scalar::Bool, binary_source(left, *op, right))
            }
            Expr::Binary { op, left, right }
                if matches!(
                    op,
                    Binary::Eq | Binary::Ne | Binary::RustEq | Binary::RustNe
                ) && self.expression_type(left, scope)? == Scalar::Text =>
            {
                if !self.enums.is_empty()
                    && let Some(rust) = self.enum_comparison(
                        left,
                        right,
                        matches!(op, Binary::Ne | Binary::RustNe),
                        scope,
                    )?
                {
                    return Ok(Rendered {
                        ty: Scalar::Bool,
                        rust,
                    });
                }
                // Strings compare by contents: borrow both sides instead of copying them.
                let left = self.text_view(left, scope)?;
                if self.expression_type(right, scope)? != Scalar::Text {
                    return invalid("expected text right operand");
                }
                let right = self.text_view(right, scope)?;
                let op = if matches!(op, Binary::Eq | Binary::RustEq) {
                    "=="
                } else {
                    "!="
                };
                (Scalar::Bool, wrap(format!("{left} {op} {right}")))
            }
            Expr::Binary { op, left, right }
                if matches!(
                    op,
                    Binary::Eq | Binary::Ne | Binary::RustEq | Binary::RustNe
                ) && let Some(rust) = self.optional_text_equality(
                    left,
                    right,
                    matches!(op, Binary::Ne | Binary::RustNe),
                    scope,
                )? =>
            {
                (Scalar::Bool, wrap(rust))
            }
            Expr::Binary { op, left, right }
                if matches!(
                    op,
                    Binary::Eq | Binary::Ne | Binary::RustEq | Binary::RustNe
                ) && {
                    let ty = self.expression_type(left, scope)?;
                    ty.defined().unwrap_or(ty).is_class()
                } =>
            {
                let negate = matches!(op, Binary::Ne | Binary::RustNe);
                (Scalar::Bool, self.identity(left, right, negate, scope)?)
            }
            Expr::Binary { op, left, right } => {
                if *op == Binary::And && decided_comparisons(left, right, &self.number_constants) {
                    self.redundant_comparisons.set(true);
                }
                if *op == Binary::And
                    && let Some(rust) = self.enum_guard(left, right, scope)?
                {
                    return Ok(Rendered {
                        ty: Scalar::Bool,
                        rust,
                    });
                }
                let left = self.render_expression(left, scope, true)?;
                if left.ty == Scalar::error() && matches!(op, Binary::Eq | Binary::Ne) {
                    let right = self
                        .expression(right, scope)?
                        .expect(Scalar::error(), "rejection reason")?;
                    let negate = if matches!(op, Binary::Ne) { "!" } else { "" };
                    let same = self.same_reason(&left.rust, &right);
                    return Ok(Rendered {
                        ty: Scalar::Bool,
                        rust: format!("{negate}{same}"),
                    });
                }
                if matches!(left.ty, Scalar::Bytes | Scalar::DataView) {
                    return invalid("byte slice identity comparisons are not supported");
                }
                let structured = |ty: Scalar| {
                    let ty = ty.defined().unwrap_or(ty);
                    ty.is_composite() || ty.signature().is_some()
                };
                if structured(left.ty) {
                    return invalid(
                        "JavaScript compares objects and arrays by identity; unsupported",
                    );
                }
                let (operand, result) = match op {
                    Binary::Add | Binary::Sub | Binary::Mul | Binary::Div | Binary::Rem => {
                        (Scalar::F64, Scalar::F64)
                    }
                    Binary::BitAnd
                    | Binary::BitOr
                    | Binary::BitXor
                    | Binary::Shl
                    | Binary::Shr
                    | Binary::UShr => unreachable!("bitwise operators are rendered separately"),
                    Binary::Lt | Binary::Le | Binary::Gt | Binary::Ge => {
                        (Scalar::F64, Scalar::Bool)
                    }
                    Binary::And | Binary::Or => (Scalar::Bool, Scalar::Bool),
                    Binary::Eq | Binary::Ne | Binary::RustEq | Binary::RustNe => {
                        (left.ty, Scalar::Bool)
                    }
                };
                let left = left.expect(operand, "left operand")?;
                let right = self
                    .render_expression(right, scope, true)?
                    .expect(operand, "right operand")?;
                (result, binary_source(left, *op, right))
            }
            Expr::Conditional { test, yes, no }
                if let Some(value) = self.enum_conditional(test, yes, no, scope)? =>
            {
                let rust = if parenthesize {
                    format!("({})", value.rust)
                } else {
                    value.rust
                };
                (value.ty, rust)
            }
            Expr::Conditional { test, yes, no } => {
                let test = self
                    .expression(test, scope)?
                    .expect(Scalar::Bool, "conditional test")?;
                let yes_value = self.expression(yes, scope)?;
                let no_value = self
                    .expression(no, scope)?
                    .expect(yes_value.ty, "conditional branch")?;
                // Like the tail of a bind, a branch returns a function
                // pointer cast directly. Parentheses here are redundant.
                let tail = |arm: &Expr, value: String| {
                    if matches!(arm, Expr::FnRef { .. } | Expr::Closure { .. }) {
                        integers::unparen(&value).to_owned()
                    } else {
                        value
                    }
                };
                let yes = tail(yes, yes_value.rust);
                let no = tail(no, no_value);
                (
                    yes_value.ty,
                    self.conditional_value(&test, &yes, &no, parenthesize),
                )
            }
            Expr::Call { name, args } => {
                if scope.get(name).is_some() {
                    return invalid(format!("local binding is not callable: {name}"));
                }
                if let Some(rendered) = self.load_setter(name, args, scope) {
                    return rendered;
                }
                let Some(Global::Function { params, result }) = self.globals.get(name.as_str())
                else {
                    return invalid(format!("unknown function: {name:?}"));
                };
                if params.len() != args.len() {
                    return invalid(format!(
                        "function {name} expects {} arguments; got {}",
                        params.len(),
                        args.len()
                    ));
                }
                let shared_view = if self.view_readers.contains(name.as_str())
                    && let Expr::DataView { input } = &args[0]
                    && let Expr::ByteView { input } = input.as_ref()
                    && let Expr::Load { target } = input.as_ref()
                    && matches!(&args[1], Expr::Variable { .. } | Expr::Literal { .. })
                {
                    Some(target)
                } else {
                    None
                };
                // A local lent mutably can also be read by copying in another argument
                // (`f(bytes, bytes.slice())`): every other argument is evaluated first, in order.
                let lent: HashSet<&str> = args
                    .iter()
                    .zip(*params)
                    .filter(|(_, param)| param.mutable)
                    .filter_map(|(arg, _)| match arg {
                        Expr::Unwrap { value } => match value.as_ref() {
                            Expr::Variable { name } => Some(name.as_str()),
                            _ => None,
                        },
                        Expr::Variable { name } => Some(name.as_str()),
                        _ => None,
                    })
                    .collect();
                let hoist = !lent.is_empty()
                    && args.iter().zip(*params).any(|(arg, param)| {
                        !param.mutable
                            && crate::effects::expression_names(arg)
                                .iter()
                                .any(|name| lent.contains(name))
                    });
                let mut hoisted = Vec::new();
                let args = args
                    .iter()
                    .zip(*params)
                    .enumerate()
                    .map(|(index, (arg, param))| {
                        if hoist && !param.mutable && !param.ty.has_function() {
                            let temp = self.fresh_local_name(&format!("__tsr_arg{index}"), scope);
                            let fresh = |value: &Expr| is_fresh(value) || matches!(value, Expr::ArraySlice { .. });
                            let (value, pass) = match arg {
                                Expr::ByteView { input } if param.ty == Scalar::Bytes && fresh(input) => (
                                    self.expression(input, scope)?.rust,
                                    format!("{temp}.as_slice()"),
                                ),
                                _ if param.ty.is_sequence() && fresh(arg) => (
                                    self.expression(arg, scope)?.expect(param.ty, "call argument")?,
                                    format!("{temp}.as_slice()"),
                                ),
                                _ if !param.ty.is_composite()
                                    && param.default.is_none()
                                    && !matches!(param.ty, Scalar::Bytes | Scalar::DataView) =>
                                {
                                    let pass = if self.lent_text.contains(&(name.as_str(), index)) {
                                        format!("&{temp}")
                                    } else {
                                        temp.clone()
                                    };
                                    (
                                        self.expression(arg, scope)?.expect(param.ty, "call argument")?,
                                        pass,
                                    )
                                }
                                _ => {
                                    return invalid(
                                        "an argument reading a local lent to the same call must copy what it reads",
                                    );
                                }
                            };
                            hoisted.push(format!("let {temp} = {value};"));
                            return Ok(pass);
                        }
                        if param.ty.has_function() {
                            let fallible = self.fallible_params.contains(&(name.as_str(), index));
                            // A defaulted function parameter takes an optional function.
                            let ty = match param.default {
                                Some(_) => Scalar::optional(param.ty).expect("checked default"),
                                None => param.ty,
                            };
                            return self.function_argument(arg, ty, fallible, scope);
                        }
                        if param.mutable {
                            // Shared with the callee, which changes it in place.
                            if let Expr::Unwrap { value } = arg
                                && let Expr::Variable { name } = value.as_ref()
                                && param.ty.typed().is_some()
                                && scope.get(name).is_some_and(|local| local.mutable
                                    && !local.borrowed && local.ty.defined() == Some(param.ty))
                            {
                                let emitted = self.emitted_name(name, scope);
                                return Ok(format!("{emitted}.as_mut().expect(\"missing typed array\").as_mut_slice()"));
                            }
                            let Expr::Variable { name } = arg else {
                                return invalid("a changed argument must be a local");
                            };
                            let Some(local) = scope.get(name).filter(|local| {
                                local.ty == param.ty && local.mutable
                            }) else {
                                return invalid("a changed argument must be a mutable local of the parameter's type");
                            };
                            let emitted = self.emitted_name(name, scope);
                            return Ok(if local.borrowed {
                                format!("&mut *{emitted}")
                            } else {
                                format!("&mut {emitted}")
                            });
                        }
                        if param.default.is_some() {
                            let optional = Scalar::optional(param.ty).expect("checked default");
                            return self
                                .expression(arg, scope)?
                                .expect(optional, "defaulted argument");
                        }
                        if param.ty.record_name().is_some()
                            || param.ty.dict_value().is_some()
                            || param.ty.map_key().is_some()
                            || param.ty.is_class()
                        {
                            if self.expression_type(arg, scope)? != param.ty {
                                return invalid(format!("call argument requires {}", param.ty));
                            }
                            return self.record_borrow(arg, scope);
                        }
                        if param.ty.is_sequence() {
                            if self.expression_type(arg, scope)? != param.ty {
                                return invalid(format!("call argument requires {}", param.ty));
                            }
                            return self.array_view(arg, scope);
                        }
                        if self.lent_text.contains(&(name.as_str(), index)) {
                            return self.text_lent(arg, param.ty, scope);
                        }
                        self.expression(arg, scope)?
                            .expect(param.ty, "call argument")
                    })
                    .collect::<Result<Vec<_>>>()?;
                let fallible = self.fallible.contains(name.as_str());
                let name = &self.emitted_globals[name.as_str()];
                let call = if let Some(target) = shared_view {
                    let offset = self.fresh_local_name("__tsr_offset", scope);
                    self.load_view(
                        target,
                        vec![(offset.clone(), args[1].clone())],
                        |items| format!("self::{name}({items}.as_slice(), {offset})"),
                        scope,
                    )?
                    .1
                } else {
                    format!("{name}({})", args.join(", "))
                };
                let call = if hoisted.is_empty() {
                    call
                } else {
                    format!("{{ {} {call} }}", hoisted.join(" "))
                };
                let call = if !fallible || !propagate {
                    call
                } else if let Some(propagated) = self.propagated(&call) {
                    propagated
                } else {
                    // Only module data reaches here: JavaScript would throw while loading the
                    // module, so the first use of the data panics instead.
                    format!("{call}.unwrap_or_else(|error| ::core::panic!(\"{{error}}\"))")
                };
                (*result, call)
            }
            Expr::TextLiteral { units } => (Scalar::Text, literals::owned_text(units)),
            Expr::NumberText { value } => {
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::F64, "number to convert to text")?;
                self.require_helpers(&["number_text"]);
                (
                    Scalar::Text,
                    format!("self::{}::number_text({value})", self.int_module()),
                )
            }
            Expr::TextLength { input } => {
                let input = self.text_view(input, scope)?;
                (Scalar::F64, wrap(format!("{input}.len() as f64")))
            }
            Expr::TextCharCodeAt { input, args }
            | Expr::TextCharAt { input, args }
            | Expr::TextCodePointAt { input, args }
            | Expr::TextSlice { input, args } => {
                let input = self.text_view(input, scope)?;
                let mut args = self.numeric_arguments(args, scope)?;
                let module = self.text_module();
                let (method, result) = match expr {
                    Expr::TextCharAt { .. } => {
                        self.require_helpers(&["char_at", "text_at", "text_integer", "text_vec"]);
                        ("char_at", Scalar::Text)
                    }
                    Expr::TextCharCodeAt { .. } => {
                        self.require_helpers(&["char_code_at", "text_at", "text_integer"]);
                        ("char_code_at", Scalar::F64)
                    }
                    Expr::TextCodePointAt { .. } => {
                        self.require_helpers(&["code_point_at", "text_at", "text_integer"]);
                        ("code_point_at", Scalar::OptionalNumber)
                    }
                    _ => {
                        self.require_helpers(&["slice", "text_window", "text_integer", "text_vec"]);
                        ("slice", Scalar::Text)
                    }
                };
                if args.len() > if method == "slice" { 2 } else { 1 } {
                    return invalid("too many arguments for text operation");
                }
                if args.is_empty() {
                    args.push("0.0_f64".to_owned());
                }
                if method == "slice" && args.len() == 1 {
                    args.push("::core::primitive::f64::INFINITY".to_owned());
                }
                (
                    result,
                    format!("self::{module}::{method}({input}, {})", args.join(", ")),
                )
            }
            Expr::TextSearch {
                op,
                input,
                needle,
                position,
            } => {
                use crate::ir::TextSearch;
                let input = self.text_view(input, scope)?;
                let needle = self.text_view(needle, scope)?;
                let (method, result, default) = match op {
                    TextSearch::StartsWith => ("starts_with", Scalar::Bool, "0.0_f64"),
                    TextSearch::EndsWith => (
                        "ends_with",
                        Scalar::Bool,
                        "::core::primitive::f64::INFINITY",
                    ),
                    TextSearch::Includes => ("includes", Scalar::Bool, "0.0_f64"),
                    TextSearch::IndexOf => ("index_of", Scalar::F64, "0.0_f64"),
                };
                let position = match position {
                    Some(position) => self
                        .expression(position, scope)?
                        .expect(Scalar::F64, "string search position")?,
                    None => default.to_owned(),
                };
                self.require_helpers(&["text_integer", "text_clamped", method]);
                if matches!(op, TextSearch::Includes) {
                    self.require_helpers(&["index_of"]);
                }
                if matches!(op, TextSearch::Includes | TextSearch::IndexOf) {
                    self.require_helpers(&["find_units"]);
                }
                let module = self.text_module();
                (
                    result,
                    format!("self::{module}::{method}({input}, {needle}, {position})"),
                )
            }
            Expr::TextRejoin {
                input,
                separator,
                replacement,
            } => {
                let input = self.text_view(input, scope)?;
                let separator = self.text_view(separator, scope)?;
                let replacement = match replacement {
                    Some(value) => self.text_view(value, scope)?,
                    None => "&[44_u16]".to_owned(),
                };
                self.require_helpers(&["rejoin", "find_units", "text_vec"]);
                let module = self.text_module();
                (
                    Scalar::Text,
                    format!("self::{module}::rejoin({input}, {separator}, {replacement})"),
                )
            }
            Expr::TextFromCodes { .. } | Expr::TextFromList { .. } => {
                // The numbers, as a slice, and whether one may not be a code point.
                let (codes, points, throws) = match expr {
                    Expr::TextFromCodes { args, points } => (
                        format!("&[{}]", self.numeric_arguments(args, scope)?.join(", ")),
                        points,
                        crate::effects::code_points_throw(args),
                    ),
                    Expr::TextFromList { input, points } => {
                        let ty = self.expression_type(input, scope)?;
                        let slice = if ty == Scalar::Bytes {
                            self.expression(input, scope)?
                                .expect(Scalar::Bytes, "typed array")?
                        } else {
                            self.array_view(input, scope)?
                        };
                        let bytes =
                            ty == Scalar::Bytes || ty.typed() == Some(crate::types::Typed::U8);
                        if bytes && !(*points && self.catches) {
                            return Ok(Rendered {
                                ty: Scalar::Text,
                                rust: format!(
                                    "({slice}).iter().copied().map(::core::primitive::u16::from).collect::<::std::vec::Vec<u16>>()"
                                ),
                            });
                        }
                        let codes = if ty.element() == Some(Scalar::F64)
                            || ty.typed() == Some(crate::types::Typed::F64)
                        {
                            slice
                        } else if ty.typed().is_some_and(|kind| {
                            kind != crate::types::Typed::View && !kind.is_bigint()
                        }) || ty == Scalar::Bytes
                        {
                            format!(
                                "&({slice}).iter().map(|&value| ::core::primitive::f64::from(value)).collect::<::std::vec::Vec<f64>>()"
                            )
                        } else {
                            return invalid(format!(
                                "expected a list of character codes, got {ty}"
                            ));
                        };
                        (codes, points, true)
                    }
                    _ => unreachable!("matched above"),
                };
                let helper = if *points { "from_points" } else { "from_codes" };
                self.require_helpers(&[helper, "text_vec"]);
                let checked = *points && self.catches && throws;
                let module = self.text_module();
                let call = format!("self::{module}::{helper}({codes})");
                let rust = if checked {
                    self.require_helpers(&["number_text"]);
                    let checked = format!(
                        "{call}.map_err(|point| {{ let mut msg = \"Invalid code point \".encode_utf16().collect::<::std::vec::Vec<u16>>(); msg.extend(self::{}::number_text(point)); self::__tsr_error::Error::new(\"RangeError\", msg) }})",
                        self.int_module()
                    );
                    if propagate {
                        self.must_propagate(&checked)?
                    } else {
                        checked
                    }
                } else if *points {
                    format!(
                        "{call}.unwrap_or_else(|point| self::__tsr_uncaught::fail(format_args!(\"RangeError: Invalid code point {{point}}\")))"
                    )
                } else {
                    call
                };
                (Scalar::Text, rust)
            }
            Expr::TextConcat { left, right } => {
                // A long `a + b + c + ...` nests to the left: walk down the chain here instead of
                // recursing once per link, which would run out of stack for a few thousand.
                let mut rights = vec![&**right];
                let mut first = &**left;
                while let Expr::TextConcat { left, right } = first {
                    rights.push(right);
                    first = left;
                }
                let mut rust = self
                    .expression(first, scope)?
                    .expect(Scalar::Text, "string concat left")?;
                if rights.len() > LONG_CONCAT {
                    self.require_helpers(&["concat", "text_vec"]);
                    let module = self.text_module().to_owned();
                    // rustc recurses once per nested call, and runs out of stack on a chain of
                    // some thousand: join a long one a statement at a time.
                    rust = format!("{{ let mut __tsr_joined = {rust};");
                    for right in rights.into_iter().rev() {
                        let right = self.text_view(right, scope)?;
                        write!(
                            rust,
                            " __tsr_joined = self::{module}::concat(__tsr_joined, {right});"
                        )
                        .expect("writing to a String");
                    }
                    rust.push_str(" __tsr_joined }");
                    return Ok(Rendered {
                        ty: Scalar::Text,
                        rust,
                    });
                }
                let parts = rights
                    .into_iter()
                    .rev()
                    .map(|right| self.text_view(right, scope))
                    .collect::<Result<Vec<_>>>()?;
                (Scalar::Text, literals::joined(rust, parts))
            }
            Expr::DecodeText {
                encoding,
                keep_bom,
                fatal,
                input,
            } => {
                let input = self
                    .expression(input, scope)?
                    .expect(Scalar::Bytes, "decoder input")?;
                let helper = self.decode_module();
                let encoding = match encoding {
                    Encoding::Utf8 => "UTF8",
                    Encoding::Utf16Le => "UTF16_LE",
                    Encoding::Utf16Be => "UTF16_BE",
                };
                self.require_helpers(&[encoding]);
                let convert = if *fatal && self.catches {
                    // The JavaScript error a `catch` sees.
                    let label = match encoding {
                        "UTF8" => "utf-8",
                        "UTF16_LE" => "utf-16le",
                        _ => "utf-16be",
                    };
                    format!(
                        ".map_err(|_| self::__tsr_error::Error::new(\"TypeError\", \"The encoded data was not valid for encoding {label}\".encode_utf16().collect()))"
                    )
                } else if *fatal && self.data_view && !self.throws {
                    self.require_helpers(&["data_view_malformed_text"]);
                    format!(
                        ".map_err(|_| self::{}::ReadError::MalformedText)",
                        self.data_view_module()
                    )
                } else {
                    String::new()
                };
                let method = if *fatal {
                    self.require_helpers(&["fatal_decode"]);
                    "fatal"
                } else {
                    self.require_helpers(&["replacement_decode"]);
                    "replacement"
                };
                let call = format!(
                    "self::{helper}::{method}({input}, self::{helper}::Encoding::{encoding}, {keep_bom}){convert}"
                );
                (
                    Scalar::Text,
                    if *fatal && propagate {
                        self.must_propagate(&call)?
                    } else {
                        call
                    },
                )
            }
            Expr::DataView { input } => (
                Scalar::DataView,
                self.expression(input, scope)?
                    .expect(Scalar::Bytes, "DataView backing bytes")?,
            ),
            Expr::DataViewRead {
                input,
                index,
                little,
                width,
                signed,
                float,
                bigint,
            } => {
                if *float && (*bigint || !matches!(width, 2 | 4 | 8))
                    || !*float && (!matches!(width, 1 | 2 | 4 | 8) || (*width == 8) != *bigint)
                {
                    return invalid(
                        "DataView reads are 8-, 16- or 32-bit integers, 64-bit bigints or 16-, 32- or 64-bit floats",
                    );
                }
                let input = self
                    .expression(input, scope)?
                    .expect(Scalar::DataView, "DataView receiver")?;
                let index = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "DataView index")?;
                let little = self
                    .expression(little, scope)?
                    .expect(Scalar::Bool, "DataView endianness")?;
                let helper = self.data_view_module().to_owned();
                let call = if *bigint {
                    self.require_helpers(&["data_view_read_bits"]);
                    let convert = if *signed {
                        "|bits| self::__tsr_bigint::BigInt::from_i64(bits as i64)"
                    } else {
                        "self::__tsr_bigint::BigInt::from_u64"
                    };
                    format!(
                        "self::{helper}::read_bits::<8>({input}, {index}, {little}).map({convert})"
                    )
                } else if *float {
                    self.require_helpers(&["data_view_read_float", "data_view_read_bits"]);
                    format!("self::{helper}::read_float::<{width}>({input}, {index}, {little})")
                } else {
                    self.require_helpers(&["data_view_read"]);
                    format!("self::{helper}::read::<{width}>({input}, {index}, {little}, {signed})")
                };
                (
                    if *bigint {
                        Scalar::bigint()
                    } else {
                        Scalar::F64
                    },
                    if propagate {
                        self.must_propagate(&call)?
                    } else {
                        call
                    },
                )
            }
            Expr::TypedWindow { .. } => {
                return invalid("a typed array window only initializes a local");
            }
            Expr::ByteSubarray { input, args } => {
                self.require_helpers(&["subarray", "text_window", "text_integer"]);
                if args.len() > 2 {
                    return invalid("Uint8Array.subarray accepts at most two numeric arguments");
                }
                let input = self
                    .expression(input, scope)?
                    .expect(Scalar::Bytes, "Uint8Array.subarray receiver")?;
                let args = self.numeric_arguments(args, scope)?;
                let start = args.first().map_or("0.0", String::as_str);
                let end = args
                    .get(1)
                    .map_or("::core::primitive::f64::INFINITY", String::as_str);
                let helper = self.text_module();
                (
                    Scalar::Bytes,
                    format!("self::{helper}::subarray({input}, {start}, {end})"),
                )
            }
            Expr::ByteWindow {
                input,
                offset,
                length,
                whole,
            } => {
                self.require_helpers(&["view_window"]);
                let input = self
                    .expression(input, scope)?
                    .expect(Scalar::Bytes, "DataView bytes")?;
                let offset = self
                    .expression(offset, scope)?
                    .expect(Scalar::F64, "DataView offset")?;
                let length = match length {
                    Some(length) => format!(
                        "::core::option::Option::Some({})",
                        self.expression(length, scope)?
                            .expect(Scalar::F64, "DataView length")?
                    ),
                    None => "::core::option::Option::None".to_owned(),
                };
                let helper = self.text_module();
                let call =
                    format!("self::{helper}::view_window({input}, {offset}, {length}, {whole})");
                let rust = if self.catches {
                    self.require_helpers(&["number_text"]);
                    self.must_propagate(&format!("{call}.map_err(|(offset, n)| {{
                        let prefix = if offset {{ \"Start offset \" }} else {{ \"Invalid DataView length \" }};
                        let mut message = prefix.encode_utf16().collect::<::std::vec::Vec<u16>>();
                        message.extend(self::{}::number_text(n));
                        if offset {{ message.extend(\" is outside the bounds of the buffer\".encode_utf16()); }}
                        self::__tsr_error::Error::new(\"RangeError\", message)
                    }})", self.int_module()))?
                } else {
                    format!(
                        "{call}.unwrap_or_else(|(offset, n)| if offset {{ self::__tsr_uncaught::fail(format_args!(\"RangeError: Start offset {{n}} is outside the bounds of the buffer\")) }} else {{ self::__tsr_uncaught::fail(format_args!(\"RangeError: Invalid DataView length {{n}}\")) }})"
                    )
                };
                (Scalar::Bytes, rust)
            }
            Expr::ByteLength { input } => {
                let value = self.expression(input, scope)?.byte_slice()?;
                (Scalar::F64, wrap(format!("({value}).len() as f64")))
            }
            Expr::ByteAt {
                input,
                index,
                relative,
            } => {
                if let Some(read) = self.optional_byte(expr, scope)? {
                    return Ok(Rendered {
                        ty: Scalar::OptionalNumber,
                        rust: format!("{read}.map(::core::primitive::f64::from)"),
                    });
                }
                let input = self
                    .expression(input, scope)?
                    .expect(Scalar::Bytes, "byte input")?;
                let checked_index = self
                    .expression(index, scope)?
                    .expect(Scalar::F64, "byte index")?;
                if *relative {
                    let bytes = self.fresh_local_name("__tsr_byte_input", scope);
                    let position = self.fresh_local_name("__tsr_byte_position", scope);
                    return Ok(Rendered {
                        ty: Scalar::OptionalNumber,
                        rust: format!(
                            "{{ let {bytes} = {input}; let {position} = {checked_index}; let {position} = if {position}.is_nan() {{ 0.0 }} else {{ {position}.trunc() }}; let {position} = if {position} < 0.0 {{ {bytes}.len() as f64 + {position} }} else {{ {position} }}; if {position} >= 0.0 && {position} < {bytes}.len() as f64 {{ {bytes}.get({position} as ::core::primitive::usize).copied().map(::core::primitive::f64::from) }} else {{ ::core::option::Option::None }} }}"
                        ),
                    });
                }
                if let Expr::Literal { value, .. } = &**index
                    && let Ok(number) = value.parse::<f64>()
                    && (0.0..=f64::from(u16::MAX)).contains(&number)
                    && number.fract() == 0.0
                {
                    let read = if number == 0.0 {
                        "first()".to_owned()
                    } else {
                        format!("get({})", number as u16)
                    };
                    return Ok(Rendered {
                        ty: Scalar::OptionalNumber,
                        rust: format!(
                            "({input}).{read}.copied().map(::core::primitive::f64::from)"
                        ),
                    });
                }
                let temp = self.fresh_local_name("__tsr_byte_index", scope);
                (
                    Scalar::OptionalNumber,
                    format!(
                        "{{ let {temp} = {checked_index}; if {temp} >= 0.0 && {temp}.fract() == 0.0 && {temp} < ::core::primitive::usize::MAX as f64 {{ ({input}).get({temp} as ::core::primitive::usize).copied().map(::core::primitive::f64::from) }} else {{ ::core::option::Option::None }} }}"
                    ),
                )
            }
            Expr::ByteFallback { left, right } => {
                let value = self.expression(left, scope)?;
                let Some(defined) = value.ty.defined() else {
                    return invalid("?? requires an optional value");
                };
                let fallback = self.expression(right, scope)?;
                if fallback.ty == value.ty {
                    // `a ?? b` with an optional `b` stays optional; `b` is still evaluated lazily.
                    let optional = self.fresh_local_name("__tsr_optional", scope);
                    return Ok(Rendered {
                        ty: value.ty,
                        rust: format!(
                            "{{ let {optional} = {}; if {optional}.is_some() {{ {optional} }} else {{ {} }} }}",
                            value.rust, fallback.rust
                        ),
                    });
                }
                let value = value.rust;
                let default = fallback.expect(defined, "?? fallback")?;
                if matches!(&**right, Expr::TextLiteral { units } if units.is_empty())
                    || matches!(&**right, Expr::ArrayLiteral { items, .. } if items.is_empty())
                    || matches!(&**right, Expr::SetFrom { input: None, .. })
                    || matches!(&**right, Expr::MapLiteral { entries, .. } if entries.is_empty())
                {
                    return Ok(Rendered {
                        ty: defined,
                        rust: format!("{value}.unwrap_or_default()"),
                    });
                }
                // `??` evaluates its right side only when needed. A literal or local read has no
                // observable effect, so it may be evaluated eagerly.
                let mut cheap = &**right;
                while let Expr::Group { value } | Expr::Unary { value, .. } = cheap {
                    cheap = value;
                }
                // A constant such as `f64::NAN` (`x ?? NaN`) is as cheap.
                let constant = default
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '.'));
                if matches!(cheap, Expr::Literal { .. } | Expr::NonFinite { .. })
                    || matches!(cheap, Expr::Variable { name } if scope.get(name).is_some())
                    || constant
                {
                    (defined, format!("({value}).unwrap_or({default})"))
                } else if in_closure(&default) {
                    // (Reads and arithmetic alone may be done early, too.)
                    let default = without_parens(&default);
                    let call = default.strip_suffix("()").filter(|path| {
                        path.chars()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':'))
                    });
                    let value = match call {
                        Some(path) => format!("({value}).unwrap_or_else({path})"),
                        None if default == "::std::vec![]" => {
                            format!("({value}).unwrap_or_default()")
                        }
                        None if default.contains(['[', '{', '!'])
                            || default.match_indices('(').any(|(at, _)| {
                                default[..at].ends_with(|c: char| c.is_alphanumeric() || c == '_')
                            })
                            || defined != Scalar::F64 =>
                        {
                            format!("({value}).unwrap_or_else(|| {default})")
                        }
                        None => format!("({value}).unwrap_or({default})"),
                    };
                    (defined, value)
                } else {
                    let optional = self.fresh_local_name("__tsr_byte_optional", scope);
                    let binding = self.fresh_local_name("__tsr_byte_value", scope);
                    (
                        defined,
                        format!(
                            "{{ let {optional} = {value}; match {optional} {{ ::core::option::Option::Some({binding}) => {binding}, ::core::option::Option::None => {default} }} }}"
                        ),
                    )
                }
            }
            Expr::ByteCompare { op, left, right } => {
                if !matches!(op, Binary::Eq | Binary::Ne) {
                    return invalid("expected a strict optional-byte equality comparison");
                }
                // `undefined` equals only `undefined`; defined numbers, booleans and strings
                // compare by value (NaN is unequal to itself, as in JavaScript).
                let optional = |value: Rendered| {
                    let defined = value.ty.defined().unwrap_or(value.ty);
                    if !matches!(defined, Scalar::F64 | Scalar::Bool | Scalar::Text) {
                        return invalid("expected an optional number, boolean or string");
                    }
                    Ok((
                        defined,
                        if value.ty.defined().is_some() {
                            value.rust
                        } else {
                            format!("::core::option::Option::Some({})", value.rust)
                        },
                    ))
                };
                if let Some(rust) =
                    self.optional_enum_comparison(left, right, *op == Binary::Ne, scope)?
                {
                    (Scalar::Bool, rust)
                } else if let Some(rust) = self.byte_literal_equality(left, right, *op, scope)? {
                    (Scalar::Bool, wrap(rust))
                } else if let Some(rust) =
                    self.text_byte_equality(left, right, *op == Binary::Ne, scope)?
                {
                    (Scalar::Bool, wrap(rust))
                } else {
                    let (left_ty, left) = optional(self.render_expression(left, scope, false)?)?;
                    let (right_ty, right) = optional(self.render_expression(right, scope, false)?)?;
                    if left_ty != right_ty {
                        return invalid("strict equality of different types");
                    }
                    (Scalar::Bool, binary_source(left, *op, right))
                }
            }
            Expr::Math { name, value } => {
                let arg = self
                    .expression(value, scope)?
                    .expect(Scalar::F64, "math argument")?;
                let rust = if *name == Math::Round {
                    self.require_helpers(&["round"]);
                    format!("self::{}::round({arg})", self.int_module())
                } else if *name == Math::Sign {
                    // `signum` gives 1 for +0 and -1 for -0; JavaScript keeps the zero.
                    let number = self.fresh_pattern_name("__tsr_sign_number");
                    format!(
                        "{{ let {number}: f64 = {arg}; if {number} == 0.0 || {number}.is_nan() {{ {number} }} else {{ {number}.signum() }} }}"
                    )
                } else if let Some(fragments) = name.fragments() {
                    self.math_call(name, fragments, &arg)
                } else {
                    format!("({arg}).{name}()")
                };
                (Scalar::F64, rust)
            }
            Expr::DateCall { op, args, format } => {
                self.date_call(*op, args, format.as_deref(), scope, propagate)?
            }
            Expr::Dyn {
                op,
                args,
                null,
                ty,
                name,
                shape,
                classes,
            } => {
                let (ty, rust) = self.dyn_expression(
                    *op,
                    args,
                    *null,
                    *ty,
                    name.as_deref(),
                    shape.as_ref(),
                    classes,
                    scope,
                    propagate,
                )?;
                (ty, wrap(rust))
            }
            Expr::WeakCall {
                op:
                    op @ (crate::ir::WeakOp::Clone
                    | crate::ir::WeakOp::GapClone
                    | crate::ir::WeakOp::TreeClone),
                args,
                classes,
                ..
            } => self.clone_call(*op, args, classes, scope)?,
            Expr::WeakCall { op, args, ty, .. } => self.weak_call(*op, args, *ty, scope)?,
            Expr::MathCall { name, args } => {
                let numbers = || {
                    args.iter()
                        .map(|arg| {
                            self.expression(arg, scope)?
                                .expect(Scalar::F64, "Math argument")
                        })
                        .collect::<Result<Vec<_>>>()
                };
                let args = match name {
                    MathCall::Atan2 if args.len() == 2 => numbers()?.join(", "),
                    MathCall::Atan2 => return invalid("Math.atan2 takes two numbers"),
                    MathCall::Imul if args.len() == 2 => numbers()?.join(", "),
                    MathCall::Imul => return invalid("Math.imul takes two numbers"),
                    // The array evaluates each argument once, left to right.
                    MathCall::Hypot => format!("&[{}]", numbers()?.join(", ")),
                    MathCall::HypotSpread => {
                        let [input] = args.as_slice() else {
                            return invalid("Math.hypot spread takes one number array");
                        };
                        if self.expression_type(input, scope)? != Scalar::NumberArray {
                            return invalid("Math.hypot spread needs a number array");
                        }
                        self.array_view(input, scope)?
                    }
                    MathCall::Random if args.is_empty() => String::new(),
                    MathCall::Random => return invalid("Math.random takes no arguments"),
                };
                (Scalar::F64, self.math_call(name, name.fragments(), &args))
            }
            Expr::Choose { and, left, right } => {
                let first = self.expression(left, scope)?;
                // `left || right` may also take an optional left side (`undefined` is falsy)
                // and an optional right side (then the value is optional).
                let optional_left = first.ty.defined();
                let inner = optional_left.unwrap_or(first.ty);
                let second = self.expression(right, scope)?;
                let result = if second.ty == inner || Scalar::optional(inner) == Some(second.ty) {
                    second.ty
                } else {
                    return invalid(format!("logical operands {} and {}", first.ty, second.ty));
                };
                if *and && (optional_left.is_some() || result != inner) {
                    return invalid("&& values need two numbers or two strings");
                }
                let other = second.rust;
                let value = self.fresh_pattern_name("__tsr_choice");
                let truthy = match inner {
                    Scalar::F64 => format!("{value} != 0.0 && !{value}.is_nan()"),
                    Scalar::Text => format!("!{value}.is_empty()"),
                    Scalar::Bool => value.clone(),
                    _ => return invalid("|| and && values need numbers, strings or booleans"),
                };
                let kept = if result == inner {
                    value.clone()
                } else {
                    format!("::core::option::Option::Some({value})")
                };
                if optional_left.is_some() {
                    let arms = format!(
                        "{{ ::core::option::Option::Some({value}) if {truthy} => {kept}, _ => {other} }}"
                    );
                    let chosen = if first.rust.starts_with('{') {
                        // Keep a block out of the scrutinee (blocks_in_conditions).
                        let input = self.fresh_pattern_name("__tsr_choice_input");
                        format!("{{ let {input} = {}; match {input} {arms} }}", first.rust)
                    } else {
                        format!("match {} {arms}", first.rust)
                    };
                    (result, chosen)
                } else {
                    let (yes, no) = if *and {
                        (other, value.clone())
                    } else {
                        (kept, other)
                    };
                    (
                        result,
                        format!(
                            "{{ let {value} = {}; if {truthy} {{ {yes} }} else {{ {no} }} }}",
                            first.rust
                        ),
                    )
                }
            }
            Expr::Pow { left, right } if self.expression_type(left, scope)? == Scalar::bigint() => {
                let base = self.bigint_operand(left, scope)?;
                let exponent = self.bigint_operand(right, scope)?;
                (
                    Scalar::bigint(),
                    format!("self::__tsr_bigint::pow({base}, {exponent})"),
                )
            }
            Expr::Pow { left, right } => {
                let base = self
                    .expression(left, scope)?
                    .expect(Scalar::F64, "exponentiation base")?;
                let exponent = self
                    .expression(right, scope)?
                    .expect(Scalar::F64, "exponent")?;
                let named = base
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_.".contains(&byte))
                    && !base.starts_with(|first: char| first.is_ascii_digit())
                    // (A field a pattern bound: `*r * *r`.)
                    || variants::is_bound(&base);
                // (`x ** 2` and `x ** 3`: the exponent is known.)
                if let Expr::Literal { .. } = &**right
                    && let Ok(power) = exponent.trim_end_matches("_f64").parse::<f64>()
                    && power.is_finite()
                    && power != 0.5
                {
                    let b = if named {
                        base.clone()
                    } else {
                        self.fresh_pattern_name("__tsr_pow_base")
                    };
                    let power = if power == 2.0 {
                        format!("{b} * {b}")
                    } else {
                        format!("{b}.powf({exponent})")
                    };
                    let text = if named {
                        format!("({power})")
                    } else {
                        format!("{{ let {b}: f64 = {base}; {power} }}")
                    };
                    return Ok(Rendered {
                        ty: Scalar::F64,
                        rust: text,
                    });
                }
                let b = self.fresh_pattern_name("__tsr_pow_base");
                let e = self.fresh_pattern_name("__tsr_pow_exponent");
                // ECMAScript Number::exponentiate is IEEE pow except that a NaN exponent, and
                // an infinite exponent of a base with magnitude 1, give NaN. Like V8, an
                // exponent of 2 multiplies and an exponent of 0.5 takes the square root (of
                // `x + 0`, so -0 gives +0; -Infinity gives Infinity); other exponents use the
                // C library's `pow`, as V8 does.
                (
                    Scalar::F64,
                    format!(
                        "{{ let {b}: f64 = {base}; let {e}: f64 = {exponent}; \
                         if {e}.is_nan() || ({e}.is_infinite() && {b}.abs() == 1.0) {{ f64::NAN }} \
                         else if {e} == 2.0 {{ {b} * {b} }} \
                         else if {e} == 0.5 {{ if {b}.is_infinite() {{ f64::INFINITY }} else {{ ({b} + 0.0).sqrt() }} }} \
                         else {{ {b}.powf({e}) }} }}"
                    ),
                )
            }
            Expr::SameValue { left, right } => {
                let left = self
                    .expression(left, scope)?
                    .expect(Scalar::F64, "Object.is operand")?;
                let right = self
                    .expression(right, scope)?
                    .expect(Scalar::F64, "Object.is operand")?;
                self.require_helpers(&["same_value"]);
                (
                    Scalar::Bool,
                    format!("self::{}::same_value({left}, {right})", self.int_module()),
                )
            }
            Expr::Extremum { op, args } => {
                let args = args
                    .iter()
                    .map(|arg| {
                        self.expression(arg, scope)?
                            .expect(Scalar::F64, "extremum argument")
                    })
                    .collect::<Result<Vec<_>>>()?;
                let (name, identity) = match op {
                    Extremum::Min => ("min", "INFINITY"),
                    Extremum::Max => ("max", "NEG_INFINITY"),
                };
                let rust = if args.is_empty() {
                    format!("f64::{identity}")
                } else {
                    // (The array evaluates each argument once, left to right.)
                    self.require_helpers(&[name]);
                    format!("self::{}::{name}([{}])", self.int_module(), args.join(", "))
                };
                (Scalar::F64, rust)
            }
        };
        Ok(Rendered { ty, rust })
    }
}

/// The entries `entry` makes of each `pair` of `values`, as a vector.
/// The body of a callback a loop runs, with `continue` where it leaves the callback; unchanged where
/// it has loops or labels of its own.
fn skipping(body: String, label: usize) -> String {
    let leave = format!("break '__tsr_cb_{label};");
    let rest = body.replace(&leave, "continue;");
    let own = ["for ", "while ", "loop ", "'__tsr_"];
    if own.iter().any(|shape| rest.contains(shape)) {
        return body;
    }
    rest
}

fn pairs(values: &str, entry: &str) -> String {
    let Some(mapped) = values.strip_suffix(".collect::<::std::vec::Vec<_>>()") else {
        return format!("{values}.into_iter().map(|pair| {entry}).collect()");
    };
    // `.map(|x| Pair { _0: a, _1: b })` makes `(a, b)` of each `x`.
    let direct = || {
        let (source, closure) = mapped.strip_suffix(" })")?.rsplit_once(".map(|")?;
        let (pattern, record) = closure.split_once("| ")?;
        let (name, fields) = record.split_once(" { ")?;
        let (first, second) = entry
            .strip_prefix("(pair.")?
            .strip_suffix(')')?
            .split_once(", pair.")?;
        let fields = fields.strip_prefix(first)?.strip_prefix(": ")?;
        let (key, value) = fields.split_once(&format!(", {second}: "))?;
        // (Pairs as they are: `d.entries()`.)
        if pattern == format!("({key}, {value})") {
            return Some(match source.strip_suffix(".into_iter()") {
                Some(list) => list.to_owned(),
                None => format!("{source}.collect()"),
            });
        }
        let whole = |text: &str| !text.contains(['{', '}', ';', '|']);
        (is_path(name) && whole(pattern) && whole(key) && whole(value))
            .then(|| format!("{source}.map(|{pattern}| ({key}, {value})).collect()"))
    };
    direct().unwrap_or_else(|| format!("{mapped}.map(|pair| {entry}).collect()"))
}

/// Whether the value `rust` can be made in a closure: nothing in it leaves the function or gives a
/// variable its value.
fn in_closure(rust: &str) -> bool {
    !rust.contains(['?', '=', ';'])
        && !rust
            .split(|c: char| !c.is_alphanumeric() && c != '_')
            .any(|word| {
                matches!(
                    word,
                    "__tsr_catch"
                        | "return"
                        | "break"
                        | "continue"
                        | "await"
                        | "panic"
                        | "unreachable"
                )
            })
}

/// Module constants that are built once into a shared static rather than a Rust `const`.
fn is_data(ty: Scalar) -> bool {
    ty.is_composite()
        || ty == Scalar::dynamic()
        || ty == Scalar::host(crate::types::Host::TextDecoder)
        || ty == Scalar::host(crate::types::Host::Blob)
        || ty == Scalar::host(crate::types::Host::Buffer)
        || ty.view_variant().is_some()
        || ty.defined().is_some()
        || ty == Scalar::symbol()
        || ty == Scalar::regexp()
        || ty == Scalar::date()
        || ty == Scalar::bigint()
        || ty.class_name().is_some()
        || ty.weak_parts().is_some()
}

const FUNC_MODULE_CONSTRUCTOR: &str =
    "        /// A module function used as a value: every value of one function has its identity.
        pub fn module(function: ::std::sync::Arc<F>, identity: usize) -> Self {
            Self(function, __TSR_ENV_DEFAULT, identity)
        }

";

/// Owned function values: a shared closure, compared by identity (JavaScript's `===`).
/// `__tsr_func`'s slot: the function value of a closure that refers to itself.
const FUNC_SLOT: &str = "        /// The slot a closure that refers to itself reads its function value from, holding a
        /// weak reference so the function value does not keep itself alive.
        pub fn slot() -> ::std::sync::Arc<::std::sync::OnceLock<::std::sync::Weak<F>>> {
            ::std::sync::Arc::new(::std::sync::OnceLock::new())
        }

        /// Fills `slot` with this function value, once it is made.
        pub fn fill(self, slot: &::std::sync::OnceLock<::std::sync::Weak<F>>) -> Self {
            let _ = slot.set(::std::sync::Arc::downgrade(&self.0));
            self
        }

        /// The function value from its slot, read by its own closure (which runs only while it
        /// is alive).
        pub fn from_slot(slot: &::std::sync::OnceLock<::std::sync::Weak<F>>) -> Self {
            let function = slot.get().and_then(::std::sync::Weak::upgrade).expect(\"a function value runs while it is alive\");
            Self(function, __TSR_ENV_DEFAULT, 0)
        }
    }
";

/// The slot of a program with classes: the closure's environment is kept too (weakly), since
/// the function value it reads may be kept past the call.
const FUNC_SLOT_WITH_ENVIRONMENT: &str = "        /// The slot a closure that refers to itself reads its function value from, holding
        /// weak references so the function value does not keep itself alive.
        pub fn slot() -> ::std::sync::Arc<Slot<F>> {
            ::std::sync::Arc::new(::std::sync::OnceLock::new())
        }

        /// Fills `slot` with this function value, once it is made.
        pub fn fill(self, slot: &Slot<F>) -> Self {
            let _ = slot.set((::std::sync::Arc::downgrade(&self.0), self.1.downgrade()));
            self
        }

        /// The function value from its slot, read by its own closure (which runs only while it
        /// is alive), with its environment.
        pub fn from_slot(slot: &Slot<F>) -> Self {
            let (function, environment) = slot.get().expect(\"a slot is filled before its function runs\");
            let function = function.upgrade().expect(\"a function value runs while it is alive\");
            Self(function, environment.upgrade(), 0)
        }
    }

    pub type Slot<F> = ::std::sync::OnceLock<(::std::sync::Weak<F>, super::__tsr_object::WeakEnv)>;
";

const FUNC_MODULE: &str = "
#[allow(dead_code)]
pub mod __tsr_func {
    /// The closure, its traced environment and the original function identity
    /// for signature adapters. An adapter keeps its source alive by capturing it.
    pub struct Func<F: ?Sized>(pub ::std::sync::Arc<F>, pub __TSR_ENV, pub usize);

    impl<F: ?Sized> Func<F> {
        pub fn new(function: ::std::sync::Arc<F>) -> Self {
            Self(function, __TSR_ENV_DEFAULT, 0)
        }

        pub fn identity(&self) -> usize {
            if self.2 == 0 { ::std::sync::Arc::as_ptr(&self.0).cast::<()>() as usize } else { self.2 }
        }

__TSR_MODULE_CONSTRUCTOR__TSR_SLOT
    /// (So that `function(x)` calls it.)
    impl<F: ?Sized> ::core::ops::Deref for Func<F> {
        type Target = F;

        fn deref(&self) -> &F {
            &self.0
        }
    }

    impl<F: ?Sized> Clone for Func<F> {
        fn clone(&self) -> Self {
            Self(::std::sync::Arc::clone(&self.0), __TSR_ENV_CLONE, self.2)
        }
    }

    impl<F: ?Sized> PartialEq for Func<F> {
        fn eq(&self, other: &Self) -> bool {
            self.identity() == other.identity()
        }
    }

    impl<F: ?Sized> ::core::fmt::Debug for Func<F> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str(\"[Function]\")
        }
    }
}
";

/// `Map` keys and `Set` elements that are function values: one key per identity.
const FUNC_KEY: &str = "
impl<F: ?Sized> self::__tsr_map::Key for self::__tsr_func::Func<F> {
    type Query = Self;
    type Slot = usize;
    fn slot(&self) -> usize {
        self.identity()
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &self::__tsr_map::Index<usize>, key: &Self) -> ::core::option::Option<usize> {
        index.get(&key.identity()).copied()
    }
    fn take(index: &mut self::__tsr_map::Index<usize>, key: &Self) -> ::core::option::Option<usize> {
        index.remove(&key.identity())
    }
    fn normalized(self) -> Self {
        self
    }
}
";

/// Locals shared by a function and the closures that capture them: every holder reads and
/// writes one value. A lock is held only inside `get` and `set`.
const CELL_MODULE: &str = "
#[allow(dead_code)]
pub mod __tsr_cell {
    pub struct Cell<T>(::std::sync::Arc<::std::sync::Mutex<T>>);

    impl<T> Clone for Cell<T> {
        fn clone(&self) -> Self {
            Self(::std::sync::Arc::clone(&self.0))
        }
    }

    impl<T> PartialEq for Cell<T> {
        fn eq(&self, other: &Self) -> bool {
            ::std::sync::Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl<T> ::core::fmt::Debug for Cell<T> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str(\"Cell\")
        }
    }

    impl<T: Clone> Cell<T> {
        pub fn new(value: T) -> Self {
            Self(::std::sync::Arc::new(::std::sync::Mutex::new(value)))
        }

        pub fn get(&self) -> T {
            self.0.lock().unwrap_or_else(::std::sync::PoisonError::into_inner).clone()
        }

        pub fn set(&self, value: T) {
            *self.0.lock().unwrap_or_else(::std::sync::PoisonError::into_inner) = value;
        }
    }
}
";

/// JavaScript symbols: ids from a counter, so each `Symbol()` differs from every other. The
/// descriptions of described symbols, and the global registry of `Symbol.for`, are tables
/// shared by all threads (a described symbol's description lives as long as the program).
const SYMBOL_MODULE: &str = "
#[allow(dead_code)]
pub mod __tsr_symbol {
    use ::std::collections::HashMap;
    use ::std::sync::{LazyLock, Mutex, PoisonError};
    use ::std::vec::Vec;

    static NEXT: ::std::sync::atomic::AtomicU64 = ::std::sync::atomic::AtomicU64::new(0);

    #[derive(Default)]
    struct Tables {
        /// Descriptions by symbol id.
        descriptions: HashMap<u64, Vec<u16>>,
        /// `Symbol.for` keys and their symbols, both ways.
        registered: HashMap<Vec<u16>, u64>,
        keys: HashMap<u64, Vec<u16>>,
        well_known: HashMap<Vec<u16>, u64>,
    }

    static TABLES: LazyLock<Mutex<Tables>> = LazyLock::new(Mutex::default);

    fn tables() -> ::std::sync::MutexGuard<'static, Tables> {
        TABLES.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
    pub struct Symbol(u64);

    impl Symbol {
        pub fn fresh() -> Self {
            Self(NEXT.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed))
        }

        /// The symbol's id (how a symbol crosses to JavaScript in interop mode).
        pub fn id(self) -> u64 {
            self.0
        }

        /// The symbol with an id allocated by this program.
        pub fn from_id(id: u64) -> Self {
            Self(id)
        }

        /// `Symbol(description)`.
        pub fn described(description: &[u16]) -> Self {
            let symbol = Self::fresh();
            tables().descriptions.insert(symbol.0, description.to_vec());
            symbol
        }

        /// `Symbol.for(key)`: one symbol per key, for the whole program.
        pub fn registered(key: &[u16]) -> Self {
            let mut tables = tables();
            if let Some(id) = tables.registered.get(key) {
                return Self(*id);
            }
            let symbol = Self::fresh();
            tables.registered.insert(key.to_vec(), symbol.0);
            tables.keys.insert(symbol.0, key.to_vec());
            tables.descriptions.insert(symbol.0, key.to_vec());
            symbol
        }

        /// Built-in symbols are singletons outside the Symbol.for registry.
        pub fn well_known(description: &[u16]) -> Self {
            let mut tables = tables();
            if let Some(id) = tables.well_known.get(description) {
                return Self(*id);
            }
            let symbol = Self::fresh();
            tables.well_known.insert(description.to_vec(), symbol.0);
            tables.descriptions.insert(symbol.0, description.to_vec());
            symbol
        }

        /// `symbol.description`.
        pub fn description(self) -> Option<Vec<u16>> {
            tables().descriptions.get(&self.0).cloned()
        }

        pub fn is_well_known(self) -> bool {
            let tables = tables();
            tables.descriptions.get(&self.0).and_then(|d| tables.well_known.get(d)) == Some(&self.0)
        }

        /// `Symbol.keyFor(symbol)`.
        pub fn key(self) -> Option<Vec<u16>> {
            tables().keys.get(&self.0).cloned()
        }

        /// `symbol.toString()`: `Symbol(description)`.
        pub fn text(self) -> Vec<u16> {
            let mut text: Vec<u16> = \"Symbol(\".encode_utf16().collect();
            text.extend(self.description().unwrap_or_default());
            text.push(u16::from(b')'));
            text
        }
    }
}
";

/// Primitive unions: one enum per combination of `number`, `boolean` and `string`. Equality is
/// JavaScript's `===` (a `NaN` number is unequal to itself).
const UNION_MODULE: &str = "
#[allow(dead_code)]
pub mod __tsr_union {
    #[derive(Clone, Debug, PartialEq)]
    pub enum NumberOrBoolean {
        Number(f64),
        Boolean(bool),
    }

    #[derive(Clone, Debug, PartialEq)]
    pub enum NumberOrString {
        Number(f64),
        String(::std::vec::Vec<u16>),
    }

    #[derive(Clone, Debug, Eq, PartialEq)]
    pub enum BooleanOrString {
        Boolean(bool),
        String(::std::vec::Vec<u16>),
    }

    #[derive(Clone, Debug, PartialEq)]
    pub enum NumberOrBooleanOrString {
        Number(f64),
        Boolean(bool),
        String(::std::vec::Vec<u16>),
    }
}
";

/// Whether an array search finds a member of a union as `===` compares it: a number, boolean or
/// string by value, an object by identity (what the `PartialEq` of its handle compares).
fn searchable_union(ty: Scalar) -> bool {
    ty.union_members().is_some_and(|members| {
        members.iter().all(|member| {
            matches!(*member, Scalar::F64 | Scalar::Bool | Scalar::Text) || member.is_class()
        })
    })
}

/// The `NaN`-equals-`NaN` test of `includes` for a union of primitives and objects (of values that may be
/// `undefined` when `optional`).
fn union_same_nan(union: Scalar, optional: bool) -> String {
    if !union
        .union_members()
        .is_some_and(|members| members.contains(&Scalar::F64))
    {
        return "|_, _| false".to_owned();
    }
    let number = format!("{}::Number", union_path(union));
    let (ty, pattern) = if optional {
        (
            format!("::core::option::Option<{union}>"),
            format!(
                "::core::option::Option::Some({number}(a)), ::core::option::Option::Some({number}(b))"
            ),
        )
    } else {
        (union.to_string(), format!("{number}(a), {number}(b)"))
    };
    format!(
        "|item: &{ty}, needle: &{ty}| matches!((item, needle), ({pattern}) if a.is_nan() && b.is_nan())"
    )
}

/// The union module: the primitive unions, and for each combination of primitives one generic
/// enum with an array member (`StringOrArray<A>`). An array compares by identity, which a value
/// cannot: the compiler only compares such a union with a primitive, so an array is unequal to
/// every value compared with it.
fn union_path(union: Scalar) -> String {
    let path = union.to_string();
    match path.find('<') {
        Some(index) => path[..index].to_owned(),
        None => path,
    }
}

/// The enums with a member that is an ArrayBuffer or a view of one (native/src/host/views.rs):
/// those are handles, compared by identity as a Buffer and a class handle are. An owned array
/// equals nothing.
fn view_unions(output: &str) -> String {
    let mut names: Vec<_> = output
        .split("self::__tsr_union::")
        .skip(1)
        .filter_map(|tail| {
            tail.split(|next: char| !next.is_ascii_alphanumeric())
                .next()
        })
        .filter(|name| {
            // (A value or a promise of one; a promise or an object is written below.)
            name.strip_prefix("PromiseOr")
                .is_some_and(|rest| !rest.split("Or").all(|part| part.starts_with("Object")))
                || name
                    .split("Or")
                    .any(|variant| variant == "SharedBuffer" || variant.starts_with("View"))
        })
        .collect();
    names.sort_unstable();
    names.dedup();
    let mut module = String::new();
    for name in names {
        let mut params = Vec::new();
        let mut bounds = Vec::new();
        let mut equal = String::new();
        let mut variants = String::new();
        for variant in name.split("Or") {
            let handle = |first: &str| variant.replace("Object", "O").replace("Buffer", first);
            let (ty, compared) = match variant {
                "Number" => ("f64".to_owned(), true),
                "Boolean" => ("bool".to_owned(), true),
                "String" => ("::std::vec::Vec<u16>".to_owned(), true),
                "SharedBuffer" => ("super::__tsr_host_views::ArrayBuffer".to_owned(), true),
                _ if variant.starts_with("View") => {
                    ("super::__tsr_host_views::View".to_owned(), true)
                }
                "Buffer" => (handle("B"), true),
                "Promise" => ("P".to_owned(), true),
                _ if variant.starts_with("Object") => (handle("B"), true),
                "List" => ("::std::vec::Vec<T>".to_owned(), false),
                _ => (
                    format!("::std::vec::Vec<{}>", variant.replace("Array", "A")),
                    false,
                ),
            };
            let param = match variant {
                "List" => Some("T".to_owned()),
                _ if variant.starts_with("Array") => Some(variant.replace("Array", "A")),
                _ if ["Buffer", "Promise"].contains(&variant) || variant.starts_with("Object") => {
                    Some(ty.clone())
                }
                _ => None,
            };
            if let Some(param) = param {
                bounds.push(if compared {
                    format!("{param}: PartialEq")
                } else {
                    param.clone()
                });
                params.push(param);
            }
            variants.push_str(&format!("        {variant}({ty}),\n"));
            if compared {
                equal.push_str(&format!(
                    "                (Self::{variant}(a), Self::{variant}(b)) => a == b,\n"
                ));
            }
        }
        if params.is_empty() {
            module.push_str(&format!(
                "\n    #[derive(Clone, Debug, PartialEq)]\n    pub enum {name} {{\n{variants}    }}\n"
            ));
            continue;
        }
        let params = params.join(", ");
        let bounds = bounds.join(", ");
        module.push_str(&format!(
            "\n    #[derive(Clone, Debug)]\n    pub enum {name}<{params}> {{\n{variants}    }}\n\n    impl<{bounds}> PartialEq for {name}<{params}> {{\n        fn eq(&self, other: &Self) -> bool {{\n            match (self, other) {{\n{equal}                _ => false,\n            }}\n        }}\n    }}\n"
        ));
    }
    module
}

/// `output` is the program's code: an enum with an object member is emitted only when it
/// names one, and the enums with a Date member only when it has one.
fn union_module(output: &str) -> String {
    let dates = output.contains("OrDate");
    let used: HashSet<_> = output
        .split("__tsr_union::")
        .skip(1)
        .filter_map(|tail| tail.split_once(['<', ':']).map(|(name, _)| name))
        .collect();
    let mut suffixes = [
        "Buffer",
        "BufferOrArray",
        "BufferOrList",
        "BufferOrArrayOrList",
        "ArrayOrList",
        "BufferOrObject",
        "BufferOrArrayOrObject",
        "ArrayOrObject",
    ]
    .map(str::to_owned)
    .to_vec();
    if output.contains("OrArray2") {
        let mut arrays = Scalar::array_variant(0);
        for index in 1..crate::types::Typed::NUMERIC_COUNT {
            arrays.push_str("Or");
            arrays.push_str(&Scalar::array_variant(index));
            for first in ["", "BufferOr"] {
                for last in ["", "OrList", "OrObject"] {
                    suffixes.push(format!("{first}{arrays}{last}"));
                }
            }
        }
    }
    let mut module = UNION_MODULE.trim_end().trim_end_matches('}').to_owned();
    // Unions with a module namespace member (`typeof ns | number`): the namespace is its
    // module's number, compared by identity as numbers compare (never NaN). A Date, a bigint
    // and class handles compare as they do elsewhere (handles by identity); one array may come
    // last instead of classes, and an owned array equals nothing.
    let mut namespaced: Vec<_> = used
        .iter()
        .filter(|name| {
            let parts: Vec<_> = name.split("Or").collect();
            parts.contains(&"Module")
                && parts.iter().all(|part| {
                    matches!(
                        *part,
                        "Number" | "Boolean" | "String" | "BigInt" | "Module" | "Date" | "Array"
                    ) || part
                        .strip_prefix("Object")
                        .is_some_and(|index| index.chars().all(|c| c.is_ascii_digit()))
                })
        })
        .collect();
    namespaced.sort_unstable();
    for name in namespaced {
        let mut params = Vec::new();
        let mut bounds = Vec::new();
        let mut equal = String::new();
        let variants: String = name
            .split("Or")
            .map(|variant| {
                let ty = match variant {
                    "String" => "::std::vec::Vec<u16>".to_owned(),
                    "Boolean" => "bool".to_owned(),
                    "Date" => "super::__tsr_date::Date".to_owned(),
                    "Array" => {
                        params.push("A".to_owned());
                        bounds.push("A".to_owned());
                        "::std::vec::Vec<A>".to_owned()
                    }
                    "BigInt" => {
                        params.push("I".to_owned());
                        bounds.push("I: PartialEq".to_owned());
                        "I".to_owned()
                    }
                    _ if variant.starts_with("Object") => {
                        let param = variant.replace("Object", "O");
                        bounds.push(format!("{param}: PartialEq"));
                        params.push(param.clone());
                        param
                    }
                    _ => "f64".to_owned(),
                };
                if variant != "Array" {
                    equal.push_str(&format!(
                        "                (Self::{variant}(a), Self::{variant}(b)) => a == b,\n"
                    ));
                }
                format!("        {variant}({ty}),\n")
            })
            .collect();
        if params.is_empty() {
            module.push_str(&format!(
                "\n    #[derive(Clone, Debug, PartialEq)]\n    pub enum {name} {{\n{variants}    }}\n"
            ));
            continue;
        }
        let params = format!("<{}>", params.join(", "));
        let bounds = format!("<{}>", bounds.join(", "));
        module.push_str(&format!(
            "\n    #[derive(Clone, Debug)]\n    pub enum {name}{params} {{\n{variants}    }}\n\n    impl{bound} PartialEq for {name}{params} {{\n        fn eq(&self, other: &Self) -> bool {{\n            match (self, other) {{\n{equal}                _ => false,\n            }}\n        }}\n    }}\n",
            bound = bounds
        ));
    }
    module.push_str(&view_unions(output));
    if dates {
        // Unions of primitives and a Date (`Date | string | number`), when the program has one;
        // the Date is the shared handle of self::__tsr_date::Date. (The comment written below
        // names that module, so the Date module is emitted with it.)
        module.push_str("\n    // Date members are self::__tsr_date::Date handles.\n");
        let primitives = [
            ("Number", "f64"),
            ("Boolean", "bool"),
            ("String", "::std::vec::Vec<u16>"),
        ];
        for mask in 1..8_usize {
            let members: Vec<_> = primitives
                .iter()
                .enumerate()
                .filter(|(index, _)| mask & (1 << index) != 0)
                .map(|(_, member)| *member)
                .chain([("Date", "super::__tsr_date::Date")])
                .collect();
            let name = members
                .iter()
                .map(|(variant, _)| *variant)
                .collect::<Vec<_>>()
                .join("Or");
            let variants: String = members
                .iter()
                .map(|(variant, ty)| format!("        {variant}({ty}),\n"))
                .collect();
            module.push_str(&format!(
                "\n    #[derive(Clone, Debug, PartialEq)]\n    pub enum {name} {{\n{variants}    }}\n"
            ));
        }
    }
    // A PromiseLike value: a promise or an instance of one of several root classes
    // (`PromiseOrObjectOrObject2<P, O, O2>`).
    let mut promised: Vec<_> = used
        .iter()
        .filter(|name| {
            name.strip_prefix("PromiseOr")
                .is_some_and(|rest| rest.split("Or").all(|part| part.starts_with("Object")))
        })
        .collect();
    promised.sort_unstable();
    for name in promised {
        let variants: Vec<_> = name.split("Or").collect();
        let params: Vec<_> = variants
            .iter()
            .map(|variant| variant.replace("Promise", "P").replace("Object", "O"))
            .collect();
        let body: String = variants
            .iter()
            .zip(&params)
            .map(|(variant, param)| format!("        {variant}({param}),\n"))
            .collect();
        module.push_str(&format!(
            "\n    #[derive(Clone, Debug, PartialEq)]\n    pub enum {name}<{}> {{\n{body}    }}\n",
            params.join(", ")
        ));
    }
    let primitives = [
        ("Number", "f64"),
        ("Boolean", "bool"),
        ("String", "::std::vec::Vec<u16>"),
    ];
    for mask in 0..8_usize {
        let members: Vec<_> = primitives
            .iter()
            .enumerate()
            .filter(|(index, _)| mask & (1 << index) != 0)
            .map(|(_, member)| *member)
            .collect();
        let name = members
            .iter()
            .map(|(variant, _)| *variant)
            .chain(["Array"])
            .collect::<Vec<_>>()
            .join("Or");
        let variants: String = members
            .iter()
            .map(|(variant, ty)| format!("        {variant}({ty}),\n"))
            .collect();
        let equal: String = members
            .iter()
            .map(|(variant, _)| {
                format!("            (Self::{variant}(a), Self::{variant}(b)) => a == b,\n")
            })
            .collect();
        // A closure union holds the original bigint, symbol and class handles.
        // Use type parameters so the generated program only links the helpers
        // for types it actually mentions.
        let callable = output.contains("OrFunction") || output.contains("__tsr_union::FunctionOr");
        let handles = output.contains("OrObject2");
        let exact = output.contains("OrBigInt")
            || output.contains("__tsr_union::BigIntOr")
            || output.contains("OrSymbol")
            || output.contains("__tsr_union::SymbolOr");
        if callable || handles || exact {
            // Each shape has a fixed prefix followed by as many object
            // handles as the source union contains.
            let function = ("Function", "F");
            let bigint = ("BigInt", "I");
            let symbol = ("Symbol", "S");
            let prefixes: &[&[(&str, &str)]] = &[
                &[function],
                &[bigint, function],
                &[symbol, function],
                &[bigint, symbol, function],
                &[bigint],
                &[symbol],
                &[bigint, symbol],
                &[],
                &[("Buffer", "B")],
            ];
            for &prefix in prefixes {
                let has_extra = prefix.contains(&function)
                    || prefix.contains(&bigint)
                    || prefix.contains(&symbol);
                if !has_extra && !handles {
                    continue;
                }
                let mut parts = members.clone();
                parts.extend_from_slice(prefix);
                let params: Vec<_> = prefix.iter().map(|(_, p)| *p).collect();
                let mut mixed = parts
                    .iter()
                    .map(|(name, _)| *name)
                    .collect::<Vec<_>>()
                    .join("Or");
                let mut params = params.join(", ");
                let mut fields: String = parts
                    .iter()
                    .map(|(variant, ty)| format!("        {variant}({ty}),\n"))
                    .collect();
                // Each distinct object handle needs its own variant and type
                // parameter. Stop when no longer union has this prefix.
                for index in 0.. {
                    let prefix = format!("__tsr_union::{mixed}");
                    if (has_extra || index >= 2)
                        && (output.contains(&format!("{prefix}<"))
                            || output.contains(&format!("{prefix}::")))
                    {
                        module.push_str(&format!(
                            "\n    #[derive(Clone, Debug, PartialEq)]\n    pub enum {mixed}<{params}> {{\n{fields}    }}\n"
                        ));
                    }
                    let sep = if mixed.is_empty() { "" } else { "Or" };
                    if !output.contains(&format!("{prefix}{sep}Object")) {
                        break;
                    }
                    let variant = Scalar::object_variant(index);
                    mixed.push_str(&format!("{sep}{variant}"));
                    if !params.is_empty() {
                        params.push_str(", ");
                    }
                    params.push_str(&format!("O{index}"));
                    fields.push_str(&format!("        {variant}(O{index}),\n"));
                }
            }
        }
        // Buffers and class handles have identity. Owned vectors never compare by
        // contents. In mixed unions Array holds typed elements and List ordinary ones.
        for suffix in &suffixes {
            let mixed = name.replace("Array", suffix);
            if !used.contains(mixed.as_str()) {
                continue;
            }
            let mut params = Vec::new();
            let mut bounds = Vec::new();
            let mut variants = variants.clone();
            let mut equal = equal.clone();
            for variant in suffix.split("Or") {
                let param = match variant {
                    "Buffer" => "B".to_owned(),
                    "List" => "T".to_owned(),
                    "Object" => "O".to_owned(),
                    _ => variant.replace("Array", "A"),
                };
                if matches!(variant, "Buffer" | "Object") {
                    bounds.push(format!("{param}: PartialEq"));
                    variants.push_str(&format!("        {variant}({param}),\n"));
                    equal.push_str(&format!(
                        "                (Self::{variant}(a), Self::{variant}(b)) => a == b,\n"
                    ));
                } else {
                    bounds.push(param.clone());
                    variants.push_str(&format!("        {variant}(::std::vec::Vec<{param}>),\n"));
                }
                params.push(param);
            }
            let params = params.join(", ");
            let bounds = bounds.join(", ");
            let comparison = if equal.is_empty() {
                "let _ = other;\n            false".to_owned()
            } else {
                format!(
                    "match (self, other) {{\n{equal}                _ => false,\n            }}"
                )
            };
            module.push_str(&format!(
                "\n    #[derive(Clone, Debug)]\n    pub enum {mixed}<{params}> {{\n{variants}    }}\n\n    impl<{bounds}> PartialEq for {mixed}<{params}> {{\n        fn eq(&self, other: &Self) -> bool {{\n            {comparison}\n        }}\n    }}\n"
            ));
        }
        if mask == 0 {
            continue;
        }
        module.push_str(&format!(
            "\n    #[derive(Clone, Debug)]\n    pub enum {name}<A> {{\n{variants}        Array(::std::vec::Vec<A>),\n    }}\n\n    impl<A> PartialEq for {name}<A> {{\n        fn eq(&self, other: &Self) -> bool {{\n            #[allow(unreachable_patterns)]\n            match (self, other) {{\n{equal}                _ => false,\n            }}\n        }}\n    }}\n"
        ));
        // With an object member instead (`string | Element`): a handle, compared by identity.
        let name = name.replace("Array", "Object");
        let used = output
            .match_indices(&format!("__tsr_union::{name}"))
            .any(|(index, found)| {
                !output[index + found.len()..]
                    .starts_with(|next: char| next.is_ascii_alphanumeric() || next == '_')
            });
        if !used {
            continue;
        }
        module.push_str(&format!(
            "\n    #[derive(Clone, Debug)]\n    pub enum {name}<O> {{\n{variants}        Object(O),\n    }}\n\n    impl<O: PartialEq> PartialEq for {name}<O> {{\n        fn eq(&self, other: &Self) -> bool {{\n            #[allow(unreachable_patterns)]\n            match (self, other) {{\n{equal}                (Self::Object(a), Self::Object(b)) => a == b,\n                _ => false,\n            }}\n        }}\n    }}\n"
        ));
    }
    module.push_str("}\n");
    module
}

/// The longest string concatenation written as one nested expression.
const LONG_CONCAT: usize = 256;

/// The value of a number written in the program, or of a module constant that names one.
fn number_literal(expr: &Expr, constants: &HashMap<&str, f64>) -> Option<f64> {
    match expr {
        Expr::Group { value } => number_literal(value, constants),
        Expr::Literal {
            ty: Scalar::F64,
            value,
        } => value.parse().ok(),
        Expr::Unary {
            op: Unary::Neg,
            value,
        } => number_literal(value, constants).map(|value| -value),
        Expr::Variable { name } => constants.get(name.as_str()).copied(),
        _ => None,
    }
}

/// Whether `left && right` compares one value twice and one comparison decides the other, or both
/// cannot hold (`a > 0 && a > -1`, `a < 1 && a > 4`): what Clippy denies as
/// `redundant_comparisons` and `impossible_comparisons`.
fn decided_comparisons(left: &Expr, right: &Expr, constants: &HashMap<&str, f64>) -> bool {
    // The value compared, whether it is the larger side, and the number it is compared with.
    fn comparison<'e>(
        expr: &'e Expr,
        constants: &HashMap<&str, f64>,
    ) -> Option<(&'e Expr, bool, f64)> {
        match expr {
            Expr::Group { value } => comparison(value, constants),
            Expr::Binary { op, left, right } => {
                let above = match op {
                    Binary::Gt | Binary::Ge => true,
                    Binary::Lt | Binary::Le => false,
                    _ => return None,
                };
                match (
                    number_literal(left, constants),
                    number_literal(right, constants),
                ) {
                    (None, Some(limit)) => Some((left, above, limit)),
                    (Some(limit), None) => Some((right, !above, limit)),
                    _ => None,
                }
            }
            _ => None,
        }
    }
    let (Some((first, above, limit)), Some((second, other_above, other_limit))) =
        (comparison(left, constants), comparison(right, constants))
    else {
        return false;
    };
    let empty = if above {
        limit >= other_limit
    } else {
        other_limit >= limit
    };
    (above == other_above || empty) && format!("{first:?}") == format!("{second:?}")
}

const UNWRAP_MESSAGE: &str = "\"value is not undefined\"";

/// Whether an expression is a call that never returns: `!` coerces to a reference, `&!` does not.
fn diverges(expression: &Expr) -> bool {
    match expression {
        Expr::Group { value } => diverges(value),
        Expr::Diverge { .. } => true,
        _ => false,
    }
}

/// A reference to a place (see `Emitter::place`): the value of a present optional is read as one.
fn borrowed_place(place: &str) -> String {
    let reads = format!(".as_ref().expect({UNWRAP_MESSAGE})");
    if place.ends_with(&reads) {
        place.to_owned()
    } else {
        format!("&{place}")
    }
}

const UNREACHABLE: &str = "abstract method without an implementation";

/// Whether the first of `rest` to use the local `name` sets it whole (`name = value`, at the top
/// of the list, with a value that does not read it): then the value `name` held before is never
/// read. A statement that does not use `name` cannot read it, whatever it runs.
fn overwritten_before_read(name: &str, rest: &[Stmt]) -> bool {
    for statement in rest {
        let one = std::slice::from_ref(statement);
        if let Stmt::Assign {
            name: target,
            op: Assign::Set,
            value,
        } = statement
            && target == name
        {
            return !crate::effects::expression_reads(value).contains_key(name)
                && !crate::effects::expression_nested(value).contains(name);
        }
        if crate::effects::used_names(one).contains(name)
            || crate::effects::nested_names(one).contains(name)
            || crate::effects::assigned_names(one).contains(name)
        {
            return false;
        }
    }
    false
}

/// Whether `expr` certainly does not read the local `name`, so evaluating it earlier is
/// unobservable. Unknown shapes answer false.
fn independent(expr: &Expr, name: &str) -> bool {
    match expr {
        Expr::Literal { .. }
        | Expr::NonFinite { .. }
        | Expr::TextLiteral { .. }
        | Expr::Undefined { .. } => true,
        Expr::Variable { name: other } | Expr::Move { name: other } => other != name,
        Expr::Group { value }
        | Expr::Unary { value, .. }
        | Expr::Some { value }
        | Expr::Math { value, .. }
        | Expr::Field { input: value, .. } => independent(value, name),
        Expr::Binary { left, right, .. }
        | Expr::Pow { left, right }
        | Expr::SameValue { left, right }
        | Expr::Choose { left, right, .. } => independent(left, name) && independent(right, name),
        Expr::Conditional { test, yes, no } => {
            independent(test, name) && independent(yes, name) && independent(no, name)
        }
        Expr::RecordLiteral { fields: items, .. }
        | Expr::ArrayLiteral { items, .. }
        | Expr::MathCall { args: items, .. }
        | Expr::BigIntCall { args: items, .. } => items.iter().all(|item| independent(item, name)),
        _ => false,
    }
}

/// Whether `body` changes the array local `name` in place (sets an element, pushes, pops,
/// splices, sorts, ...) without assigning it a new array.
fn writes_array(body: &[Stmt], name: &str) -> bool {
    crate::effects::assigned_names(body).contains(name) && !reassigns(body, name)
}

/// Whether `body` assigns the local `name`, also in nested blocks and loops.
fn reassigns(body: &[Stmt], name: &str) -> bool {
    body.iter().any(|statement| match statement {
        Stmt::Assign { name: target, .. } => target == name,
        Stmt::If { yes, no, .. } => {
            reassigns(yes, name) || no.as_deref().is_some_and(|no| reassigns(no, name))
        }
        Stmt::While { body, .. }
        | Stmt::ForOf { body, .. }
        | Stmt::ForOfMap { body, .. }
        | Stmt::Labeled { body, .. } => reassigns(body, name),
        Stmt::For {
            init, update, body, ..
        } => reassigns(init, name) || reassigns(update, name) || reassigns(body, name),
        _ => false,
    })
}

fn pushes(body: &[Stmt], name: &str) -> bool {
    body.iter().any(|statement| match statement {
        Stmt::Push { name: target, .. } => target == name,
        Stmt::Expr {
            value: Expr::ArraySort { input, .. },
        } => matches!(&**input, Expr::Variable { name: target } if target == name),
        Stmt::If { yes, no, .. } => {
            pushes(yes, name) || no.as_deref().is_some_and(|no| pushes(no, name))
        }
        Stmt::While { body, .. }
        | Stmt::ForOf { body, .. }
        | Stmt::ForOfMap { body, .. }
        | Stmt::Labeled { body, .. } => pushes(body, name),
        Stmt::For {
            init, update, body, ..
        } => pushes(init, name) || pushes(update, name) || pushes(body, name),
        _ => false,
    })
}

/// A regex program node as a Rust expression, validated against the group count.
fn regex_node(node: &crate::ir::RegexNode, program: &crate::ir::RegexProgram) -> Result<String> {
    use crate::ir::RegexNode as N;
    let groups = program.groups;
    let boxed = |node: &N| -> Result<String> {
        Ok(format!(
            "::std::boxed::Box::new({})",
            regex_node(node, program)?
        ))
    };
    let list = |items: &[N]| -> Result<String> {
        Ok(items
            .iter()
            .map(|item| regex_node(item, program))
            .collect::<Result<Vec<_>>>()?
            .join(", "))
    };
    Ok(match node {
        N::Set { ranges } => {
            let mut previous: Option<u32> = None;
            for &(low, high) in ranges {
                if low > high || high > 0x10_FFFF || previous.is_some_and(|end| low <= end) {
                    return invalid("regex character set must be sorted and disjoint");
                }
                previous = Some(high);
            }
            let ranges: Vec<String> = ranges.iter().map(|(l, h)| format!("({l}, {h})")).collect();
            format!(
                "self::__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[{}]))",
                ranges.join(", ")
            )
        }
        N::Seq { items } => format!(
            "self::__tsr_regex::Node::Seq(::std::vec![{}])",
            list(items)?
        ),
        N::Alt { items } => format!(
            "self::__tsr_regex::Node::Alt(::std::vec![{}])",
            list(items)?
        ),
        N::Group { index, body } => {
            if *index == 0 || *index > groups {
                return invalid("regex group index out of range");
            }
            format!("self::__tsr_regex::Node::Group({index}, {})", boxed(body)?)
        }
        N::Repeat {
            min,
            max,
            greedy,
            first,
            count,
            body,
        } => {
            let max = max.unwrap_or(u32::MAX);
            if *min > max || *first == 0 || first + count > groups + 1 {
                return invalid("invalid regex repeat");
            }
            format!(
                "self::__tsr_regex::Node::Repeat {{ min: {min}, max: {max}, greedy: {greedy}, first: {first}, count: {count}, body: {} }}",
                boxed(body)?
            )
        }
        N::Start => format!("self::__tsr_regex::Node::LineStart({})", program.multiline),
        N::End => format!("self::__tsr_regex::Node::LineEnd({})", program.multiline),
        N::Wordb { negate } => format!(
            "self::__tsr_regex::Node::WordBoundary {{ negate: {negate}, extra: {} }}",
            program.extra_word
        ),
        N::Look {
            ahead,
            negate,
            body,
        } => format!(
            "self::__tsr_regex::Node::Look {{ ahead: {ahead}, negate: {negate}, body: {} }}",
            boxed(body)?
        ),
        N::Backref { index, others } => {
            let all: Vec<usize> = ::std::iter::once(*index)
                .chain(others.iter().copied())
                .collect();
            if all.iter().any(|&index| index == 0 || index > groups) {
                return invalid("regex back reference out of range");
            }
            let all: Vec<String> = all.iter().map(ToString::to_string).collect();
            // The capture is known only at match time. Use the same canonicalization
            // as a RegExp constructed at run time, including legacy non-Unicode /i.
            let fold = if !program.flags.contains('i') {
                "::core::option::Option::None"
            } else if program.unicode {
                "::core::option::Option::Some(self::__tsr_regex_compile::canonicalize_u)"
            } else {
                "::core::option::Option::Some(self::__tsr_regex_compile::canonicalize)"
            };
            format!(
                "self::__tsr_regex::Node::BackReference {{ groups: ::std::vec![{}], fold: {fold} }}",
                all.join(", ")
            )
        }
    })
}

/// `Error::key_slot`, emitted for a program with `Map`s or `Set`s of errors (see emitter/keys.rs).
const ERROR_KEY_SLOT: &str = r#"
        /// The error as a `Map` key: the same for two errors that `same_reason` finds equal.
        pub fn key_slot(&self) -> (u8, u64, ::std::vec::Vec<u16>) {
            let none = ::std::vec::Vec::new();
            match self.reason() {
                None if self.object_address() != 0 => (0, self.object_address() as u64, none),
                None => (1, ::std::sync::Arc::as_ptr(&self.identity) as usize as u64, none),
                Some(Primitive::BigInt) => (2, 0, self.message.clone()),
                Some(Primitive::String) => (3, 0, self.message.clone()),
                Some(Primitive::Number(n)) => (4, if n.is_nan() { f64::NAN.to_bits() } else if *n == 0.0 { 0 } else { n.to_bits() }, none),
                Some(Primitive::Boolean(value)) => (5, u64::from(*value), none),
                Some(Primitive::Null) => (6, 0, none),
                Some(Primitive::Undefined) => (7, 0, none),
                Some(Primitive::Symbol(id)) => (8, *id, none),
                Some(Primitive::Object(address)) => (9, *address as u64, none),
                Some(Primitive::Function(identity)) => (10, *identity as u64, none),
            }
        }

"#;

/// The error a module that throws reports: the JavaScript error's name and message, and for an
/// instance of a class extending `Error`, the thrown object (for `catch` and `instanceof`).
const ERROR_MODULE: &str = r#"
pub mod __tsr_error {
    #![allow(dead_code)]

    /// A primitive promise rejection retains its JavaScript type and value. The UTF-16
    /// string itself (or the display text of another primitive) lives in Error.message.
    #[derive(PartialEq)]
    pub enum Primitive {
        BigInt,
        Symbol(u64),
        String,
        Number(f64),
        Boolean(bool),
        Null,
        Undefined,
        /// An object of a class not extending `Error`, by its address (held in `instance`).
        Object(usize),
        /// A function value, by its identity (held in `instance`).
        Function(usize),
    }

    // DOMException accepts arbitrary names, including the names of built-in errors.
    struct DomException;

    /// The code of one of Node.js's errors and its own enumerable properties, in Node.js's
    /// order: an internal error's `code` (`ERR_INVALID_STATE`, which its `toString` shows after
    /// the name: `TypeError [ERR_INVALID_STATE]: Invalid state: ...`), or a system error's
    /// `errno`, `code`, `syscall`, `path` and `dest` (whose `toString` is `Error: <message>`).
    struct NodeCode {
        code: ::std::string::String,
        tagged: bool,
        properties: ::std::vec::Vec<(&'static str, Property)>,
    }

    /// An own property value of one of Node.js's errors.
    #[derive(Clone)]
    pub enum Property {
        Text(::std::vec::Vec<u16>),
        Number(f64),
        Bool(bool),
        Null,
        Undefined,
        BigInt(::std::vec::Vec<u16>),
        Object(::std::vec::Vec<(&'static str, Property)>),
    }

    /// The own properties a program gave an error (`error.detail = 1`), in the order it added
    /// them: dynamic values (`__tsr_dyn::Value`). Then its `stack`, once read or assigned.
    #[derive(Default)]
    pub struct Added(
        ::std::sync::Mutex<::std::vec::Vec<(::std::vec::Vec<u16>, AddedValue)>>,
        ::std::sync::Mutex<::core::option::Option<::std::vec::Vec<u16>>>,
        /// The constructor was given no message, so the error has no own `message`.
        ::core::sync::atomic::AtomicBool,
        /// A thrown object with members a dynamic value of it does not give.
        ::core::sync::atomic::AtomicBool,
        /// The address of the object of a class extending `Error`, or 0.
        ::core::sync::atomic::AtomicUsize,
        /// `String(error)` of an object whose class overrides `toString`.
        ::std::sync::OnceLock<Describe>,
    );

    /// The string of a thrown object of a class extending `Error`, as its class gives it.
    pub type Describe = fn(&(dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync)) -> ::std::vec::Vec<u16>;

    /// The frame `error.stack` shows where Node.js lists the frames of the running program.
    pub const FRAME: &str = "\n    at <compiled>";

    /// The stack of an error whose header (`name: message`) is `header`.
    pub fn framed(mut header: ::std::vec::Vec<u16>) -> ::std::vec::Vec<u16> {
        header.extend(FRAME.encode_utf16());
        header
    }

    /// A value the program gave an error's property.
    pub type AddedValue = ::std::sync::Arc<dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>;

    /// The `name` or `message` a program assigned an error (`error.name = 'AbortError'`), kept
    /// with the properties it added, which every copy of the error shares.
    pub struct Rewritten(pub ::std::vec::Vec<u16>);

    /// A thrown JavaScript error: its name and message (UTF-16) when it was thrown and, for an
    /// instance of a class extending `Error`, the thrown object itself.
    #[derive(Clone)]
    pub struct Error {
        // Built-in errors with identical messages still have distinct identities. Every copy
        // shares the properties the program added.
        identity: ::std::sync::Arc<Added>,
        pub name: ::std::vec::Vec<u16>,
        pub message: ::std::vec::Vec<u16>,
        pub value: ::core::option::Option<
            ::std::sync::Arc<dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>,
        >,
        pub cause: ::core::option::Option<::std::sync::Arc<Error>>,
        pub errors: ::core::option::Option<::std::sync::Arc<::std::vec::Vec<Error>>>,
        /// The thrown object of a class not extending `Error`.
        pub instance: ::core::option::Option<
            ::std::sync::Arc<dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>,
        >,
        /// `util.inspect` of the thrown object (`instance`), which an uncaught error prints.
        pub inspect: ::core::option::Option<Inspect>,
    }

    /// `util.inspect` of a thrown class instance.
    pub type Inspect = fn(&(dyn ::core::any::Any + ::core::marker::Send + ::core::marker::Sync)) -> ::std::vec::Vec<u16>;

    impl Error {
        /// The value the program last assigned the property `field`.
        fn assigned(&self, field: &str) -> ::core::option::Option<::std::vec::Vec<u16>> {
            let added = self.identity.0.lock().unwrap_or_else(::std::sync::PoisonError::into_inner);
            added.iter().find(|(name, _)| name.iter().copied().eq(field.encode_utf16()))
                .and_then(|(_, value)| value.downcast_ref::<Rewritten>())
                .map(|value| value.0.clone())
        }

        /// `error.stack`: `name: message` as it is at the first read (V8 formats the header
        /// then), and one frame.
        pub fn stack(&self) -> ::std::vec::Vec<u16> {
            let mut stack = self.identity.1.lock().unwrap_or_else(::std::sync::PoisonError::into_inner);
            stack.get_or_insert_with(|| framed(self.header())).clone()
        }

        /// `error.stack = value`.
        pub fn set_stack(&self, value: ::std::vec::Vec<u16>) {
            *self.identity.1.lock().unwrap_or_else(::std::sync::PoisonError::into_inner) = ::core::option::Option::Some(value);
        }

        /// An error Node.js makes outside any call of the program, whose stack has no frames.
        pub fn frameless(self) -> Self {
            self.set_stack(self.header());
            self
        }

        /// The error's identity, which `util.inspect` names circular references by.
        pub fn address(&self) -> usize {
            ::std::sync::Arc::as_ptr(&self.identity) as usize
        }

        /// `error.name` now. The `name` field stays the constructor's, which `instanceof` tests.
        pub fn name(&self) -> ::std::vec::Vec<u16> {
            self.assigned("name").unwrap_or_else(|| self.name.clone())
        }

        /// `error.message` now.
        pub fn message(&self) -> ::std::vec::Vec<u16> {
            self.assigned("message").unwrap_or_else(|| self.message.clone())
        }

        /// `error.name = value` or `error.message = value` of a built-in error.
        pub fn assign(&self, field: &str, value: ::std::vec::Vec<u16>) {
            assert!(
                self.reason().is_none() && self.is_builtin(),
                "assigning the {field} of a thrown value that is not a built-in Error is unsupported"
            );
            let key: ::std::vec::Vec<u16> = field.encode_utf16().collect();
            self.add(&key, ::std::sync::Arc::new(Rewritten(value)));
        }

        pub fn primitive(value: Primitive, text: ::std::vec::Vec<u16>) -> Self {
            Self::object(::std::vec::Vec::new(), text, value)
        }

        pub fn reason(&self) -> Option<&Primitive> {
            self.value.as_deref()?.downcast_ref()
        }

        pub fn check_text(&self) -> ::core::result::Result<(), Self> {
            if matches!(self.reason(), Some(Primitive::Symbol(_))) {
                return Err(Self::new("TypeError", "Cannot convert a Symbol value to a string".encode_utf16().collect()));
            }
            Ok(())
        }

        pub fn check_property(&self, field: &str) -> ::core::result::Result<(), Self> {
            let base = match self.reason() {
                Some(Primitive::Null) => "null",
                Some(Primitive::Undefined) => "undefined",
                _ => return Ok(()),
            };
            Err(Self::new("TypeError", ::std::format!("Cannot read properties of {base} (reading '{field}')").encode_utf16().collect()))
        }

        pub fn typeof_reason(&self) -> ::std::vec::Vec<u16> {
            match self.reason() {
                Some(Primitive::BigInt) => "bigint",
                Some(Primitive::Symbol(_)) => "symbol",
                Some(Primitive::String) => "string",
                Some(Primitive::Number(_)) => "number",
                Some(Primitive::Boolean(_)) => "boolean",
                Some(Primitive::Undefined) => "undefined",
                Some(Primitive::Function(_)) => "function",
                Some(Primitive::Null | Primitive::Object(_)) | None => "object",
            }.encode_utf16().collect()
        }

__TSR_KEY_SLOT__
        pub fn same_reason(&self, other: &Self) -> bool {
            match (self.reason(), other.reason()) {
                (Some(Primitive::BigInt), Some(Primitive::BigInt)) | (Some(Primitive::String), Some(Primitive::String)) => self.message == other.message,
                (Some(a), Some(b)) => a == b,
                (None, None) => {
                    ::std::sync::Arc::ptr_eq(&self.identity, &other.identity) || self.object_address() != 0 && self.object_address() == other.object_address()
                }
                _ => false,
            }
        }

        pub fn reason_symbol(&self) -> u64 {
            let Some(Primitive::Symbol(id)) = self.reason() else { unreachable!("narrowed to a symbol") };
            *id
        }

        pub fn reason_number(&self) -> f64 {
            let Some(Primitive::Number(n)) = self.reason() else { unreachable!("narrowed to a number") };
            *n
        }

        pub fn reason_boolean(&self) -> bool {
            let Some(Primitive::Boolean(b)) = self.reason() else { unreachable!("narrowed to a boolean") };
            *b
        }

        /// A built-in error (`Error`, `TypeError`, `RangeError`, ...).
        pub fn new(name: &str, message: ::std::vec::Vec<u16>) -> Self {
            Self {
                identity: ::std::sync::Arc::default(),
                name: name.encode_utf16().collect(),
                message,
                value: ::core::option::Option::None,
                cause: ::core::option::Option::None,
                errors: ::core::option::Option::None,
                instance: ::core::option::Option::None,
                inspect: ::core::option::Option::None,
            }
        }

        /// An error whose constructor was given no message: it has no own `message` property.
        pub fn without_message(self) -> Self {
            self.identity.2.store(true, ::core::sync::atomic::Ordering::Relaxed);
            self
        }

        /// A thrown object with members of its class: dynamic reads of them stop.
        pub fn opaque(self) -> Self {
            self.identity.3.store(true, ::core::sync::atomic::Ordering::Relaxed);
            self
        }

        /// The object of the program this is, by its address: each use of the object makes an
        /// error of its own.
        pub fn at(self, address: usize) -> Self {
            self.identity.4.store(address, ::core::sync::atomic::Ordering::Relaxed);
            self
        }

        /// The identity the copies of an error share, for weak collections.
        pub fn error_identity(&self) -> usize {
            match self.object_address() {
                0 => ::std::sync::Arc::as_ptr(&self.identity) as usize,
                address => address,
            }
        }

        fn object_address(&self) -> usize {
            self.identity.4.load(::core::sync::atomic::Ordering::Relaxed)
        }

        pub fn is_opaque(&self) -> bool {
            self.identity.3.load(::core::sync::atomic::Ordering::Relaxed)
        }

        /// Whether the constructor defined an own `message` property.
        pub fn has_own_message(&self) -> bool {
            !self.identity.2.load(::core::sync::atomic::Ordering::Relaxed)
        }

        pub fn with_cause(mut self, cause: Self) -> Self {
            self.cause = ::core::option::Option::Some(::std::sync::Arc::new(cause));
            self
        }

        pub fn cause(&self) -> Self {
            self.cause.as_deref().cloned().unwrap_or_else(|| {
                Self::primitive(Primitive::Undefined, "undefined".encode_utf16().collect())
            })
        }

        pub fn aggregate(errors: ::std::vec::Vec<Self>, message: ::std::vec::Vec<u16>) -> Self {
            Self {
                identity: ::std::sync::Arc::default(),
                name: "AggregateError".encode_utf16().collect(),
                message,
                value: ::core::option::Option::None,
                cause: ::core::option::Option::None,
                errors: ::core::option::Option::Some(::std::sync::Arc::new(errors)),
                instance: ::core::option::Option::None,
                inspect: ::core::option::Option::None,
            }
        }

        /// `error.errors` of an AggregateError; other errors have no `errors` property.
        pub fn aggregate_errors(&self) -> ::std::vec::Vec<Self> {
            self.errors.as_deref().cloned().expect("reading errors of an error that is not an AggregateError is unsupported")
        }

        /// A `SuppressedError`: `error` was thrown while `suppressed` was pending (disposal).
        pub fn suppressed(error: Self, suppressed: Self, message: ::std::vec::Vec<u16>) -> Self {
            Self {
                identity: ::std::sync::Arc::default(),
                name: "SuppressedError".encode_utf16().collect(),
                message,
                value: ::core::option::Option::None,
                cause: ::core::option::Option::None,
                errors: ::core::option::Option::Some(::std::sync::Arc::new(::std::vec![error, suppressed])),
                instance: ::core::option::Option::None,
                inspect: ::core::option::Option::None,
            }
        }

        /// The disposal failure `suppressed` replaces with `error`: Node's message.
        pub fn disposal(error: Self, suppressed: Self) -> Self {
            Self::suppressed(error, suppressed, "An error was suppressed during disposal".encode_utf16().collect())
        }

        /// `error.error` (`part` 0) or `error.suppressed` (1) of a `SuppressedError`.
        pub fn suppressed_part(&self, part: usize) -> Self {
            let suppressed = self.name == "SuppressedError".encode_utf16().collect::<::std::vec::Vec<u16>>();
            self.errors.as_deref().filter(|_| suppressed && self.value.is_none()).and_then(|errors| errors.get(part)).cloned()
                .unwrap_or_else(|| Self::primitive(Primitive::Undefined, "undefined".encode_utf16().collect()))
        }

        pub fn dom_exception(name: &str, message: ::std::vec::Vec<u16>) -> Self {
            Self::object(name.encode_utf16().collect(), message, DomException)
        }

        pub fn dom_exception_text(name: ::std::vec::Vec<u16>, message: ::std::vec::Vec<u16>) -> Self {
            Self::object(name, message, DomException)
        }

        /// One of Node.js's internal errors: a built-in error with a code.
        pub fn coded(name: &str, code: &str, message: ::std::vec::Vec<u16>) -> Self {
            let properties = ::std::vec![("code", Property::Text(code.encode_utf16().collect()))];
            Self::object(name.encode_utf16().collect(), message, NodeCode { code: code.into(), tagged: true, properties })
        }

        /// As `coded`, with a string that does not show the code (Node.js's WebIDL errors).
        pub fn coded_plain(name: &str, code: &str, message: ::std::vec::Vec<u16>) -> Self {
            let properties = ::std::vec![("code", Property::Text(code.encode_utf16().collect()))];
            Self::object(name.encode_utf16().collect(), message, NodeCode { code: code.into(), tagged: false, properties })
        }

        /// One of Node.js's errors with a code and the own properties `properties` (`code`
        /// among them); `tagged` shows the code in its `toString` (`SystemError [ERR_FS_EISDIR]: ...`).
        pub fn system(
            name: &str,
            message: ::std::vec::Vec<u16>,
            code: &str,
            tagged: bool,
            properties: ::std::vec::Vec<(&'static str, Property)>,
        ) -> Self {
            Self::object(name.encode_utf16().collect(), message, NodeCode { code: code.into(), tagged, properties })
        }

        /// Node.js's `util.callbackify` rejection wrapper: wraps a falsy primitive rejection in an
        /// `Error` with `code: 'ERR_FALSY_VALUE_REJECTION'` and `reason: <the falsy value>`.
        pub fn callbackify_reason(reason: Self) -> Self {
            let falsy = match reason.reason() {
                ::core::option::Option::Some(Primitive::Undefined) => ::core::option::Option::Some(Property::Undefined),
                ::core::option::Option::Some(Primitive::Null) => ::core::option::Option::Some(Property::Null),
                ::core::option::Option::Some(Primitive::Boolean(false)) => ::core::option::Option::Some(Property::Bool(false)),
                ::core::option::Option::Some(Primitive::Number(n)) if *n == 0.0 || n.is_nan() => ::core::option::Option::Some(Property::Number(*n)),
                ::core::option::Option::Some(Primitive::String) if reason.message.is_empty() => ::core::option::Option::Some(Property::Text(::std::vec::Vec::new())),
                ::core::option::Option::Some(Primitive::BigInt) if reason.message.as_slice() == [b'0' as u16] => ::core::option::Option::Some(Property::BigInt(reason.message.clone())),
                _ => ::core::option::Option::None,
            };
            let ::core::option::Option::Some(prop) = falsy else { return reason; };
            Self::system(
                "Error",
                "Promise was rejected with falsy value".encode_utf16().collect(),
                "ERR_FALSY_VALUE_REJECTION",
                true,
                ::std::vec![
                    ("code", Property::Text("ERR_FALSY_VALUE_REJECTION".encode_utf16().collect())),
                    ("reason", prop),
                ],
            )
        }

        /// The own enumerable properties of one of Node.js's errors (`code`, `errno`, ...).
        pub fn own_properties(&self) -> &[(&'static str, Property)] {
            match self.value.as_deref().and_then(|value| value.downcast_ref::<NodeCode>()) {
                ::core::option::Option::Some(coded) => &coded.properties,
                ::core::option::Option::None => &[],
            }
        }

        /// The properties the program added to the error, in order.
        pub fn added(&self) -> ::std::vec::Vec<(::std::vec::Vec<u16>, AddedValue)> {
            self.identity.0.lock().unwrap_or_else(::std::sync::PoisonError::into_inner).clone()
        }

        /// Sets the property `key` the program gives the error (replacing an earlier value in
        /// place).
        pub fn add(&self, key: &[u16], value: AddedValue) {
            let mut added = self.identity.0.lock().unwrap_or_else(::std::sync::PoisonError::into_inner);
            match added.iter_mut().find(|(name, _)| name.as_slice() == key) {
                ::core::option::Option::Some((_, existing)) => *existing = value,
                ::core::option::Option::None => added.push((key.to_vec(), value)),
            }
        }

        /// The own property `key` of one of Node.js's errors.
        pub fn own_property(&self, key: &[u16]) -> ::core::option::Option<&Property> {
            self.own_properties().iter().find(|(name, _)| name.encode_utf16().eq(key.iter().copied())).map(|(_, value)| value)
        }

        /// An error a built-in constructor made (Node.js's internal errors included).
        pub fn is_builtin(&self) -> bool {
            self.value.as_deref().is_none_or(|value| value.is::<NodeCode>())
        }

        /// A thrown object whose class overrides `toString`.
        pub fn described(self, describe: Describe) -> Self {
            let _ = self.identity.5.set(describe);
            self
        }

        /// `String(error)`: what the object's `toString` returns, else its `header`.
        pub fn to_text(&self) -> ::std::vec::Vec<u16> {
            match (self.identity.5.get(), self.value.as_deref()) {
                (::core::option::Option::Some(describe), ::core::option::Option::Some(value)) => describe(value),
                _ => self.header(),
            }
        }

        /// `Error.prototype.toString`, or Node.js's for an internal error: the first line of
        /// `stack` and of the report of an uncaught error.
        pub fn header(&self) -> ::std::vec::Vec<u16> {
            match self.value.as_deref().and_then(|value| value.downcast_ref::<NodeCode>()) {
                ::core::option::Option::Some(NodeCode { code, tagged: true, .. }) => {
                    let mut text = self.name();
                    text.extend(::std::format!(" [{code}]: ").encode_utf16());
                    text.extend_from_slice(&self.message());
                    text
                }
                _ => text(&self.name(), &self.message()),
            }
        }

        pub fn is_dom_exception(&self) -> bool {
            self.value.as_deref().is_some_and(|value| value.is::<DomException>())
        }

        pub fn dom_code(&self) -> f64 {
            // Indexes are the legacy DOMException codes. The obsolete codes
            // 2, 6 and 16 are unused. Empty and unknown names both give zero.
            const NAMES: [&str; 26] = [
                "", "IndexSizeError", "", "HierarchyRequestError", "WrongDocumentError",
                "InvalidCharacterError", "", "NoModificationAllowedError", "NotFoundError",
                "NotSupportedError", "InUseAttributeError", "InvalidStateError", "SyntaxError",
                "InvalidModificationError", "NamespaceError", "InvalidAccessError", "",
                "TypeMismatchError", "SecurityError", "NetworkError", "AbortError",
                "URLMismatchError", "QuotaExceededError", "TimeoutError", "InvalidNodeTypeError",
                "DataCloneError",
            ];
            NAMES.iter().position(|name| name.encode_utf16().eq(self.name.iter().copied())).unwrap_or(0) as f64
        }

        /// A `RangeError` of a built-in string operation: an invalid `repeat` count (given as
        /// text), or a result longer than JavaScript strings can be.
        pub fn range(count: ::core::option::Option<::std::vec::Vec<u16>>) -> Self {
            let mut message: ::std::vec::Vec<u16> = match count {
                ::core::option::Option::Some(_) => "Invalid count value: ",
                ::core::option::Option::None => "Invalid string length",
            }
            .encode_utf16()
            .collect();
            message.extend(count.unwrap_or_default());
            Self::new("RangeError", message)
        }

        /// A thrown object of a class not extending `Error` (`address` is its identity); its
        /// text is `Object.prototype.toString`'s.
        pub fn instance<T: ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>(
            address: usize,
            value: T,
        ) -> Self {
            let mut error = Self::primitive(Primitive::Object(address), "[object Object]".encode_utf16().collect());
            error.instance = ::core::option::Option::Some(::std::sync::Arc::new(value));
            error
        }

        /// A thrown function value (`identity` is its identity).
        pub fn function<T: ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>(
            identity: usize,
            value: T,
        ) -> Self {
            let mut error = Self::primitive(Primitive::Function(identity), "[Function]".encode_utf16().collect());
            error.instance = ::core::option::Option::Some(::std::sync::Arc::new(value));
            error
        }

        /// The first line Node.js prints for an unhandled rejection with this reason: `None` for an
        /// Error (whose own line it prints) or a function, else Node.js's `UnhandledPromiseRejection`
        /// naming the reason as its `noSideEffectsToString` does (the string itself, `#<Object>`,
        /// `[object Array]`, or `#<Failure>` for an object of the class `Failure`).
        pub fn rejection_line(&self) -> ::core::option::Option<::std::string::String> {
            let reason = match self.reason() {
                ::core::option::Option::None => {
__TSR_DATA_REJECTION__
                    return ::core::option::Option::None;
                }
                ::core::option::Option::Some(Primitive::Object(_)) => {
                    // The class name `util.inspect` shows first.
                    let inspected = (self.inspect?)(self.instance.as_deref()?);
                    let text = ::std::string::String::from_utf16_lossy(&inspected);
                    ::std::format!("\u{23}<{}>", text.split(' ').next()?)
                }
                ::core::option::Option::Some(Primitive::Function(_)) => return ::core::option::Option::None,
                ::core::option::Option::Some(_) => ::std::string::String::from_utf16_lossy(&self.message()),
            };
            ::core::option::Option::Some(::std::format!(
                "UnhandledPromiseRejection: This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason \"{reason}\"."
            ))
        }

        /// What Node.js prints when nothing catches this error, between the throw site and its
        /// version: `util.inspect` of a thrown object (see `Display`), and for a primitive its
        /// text (nothing for a symbol) and a hint about `--trace-uncaught`.
        pub fn uncaught_line(&self) -> ::std::string::String {
__TSR_DATA_UNCAUGHT__
            match self.reason() {
                ::core::option::Option::None
                | ::core::option::Option::Some(Primitive::Object(_) | Primitive::Function(_)) => ::std::format!("{self}"),
                ::core::option::Option::Some(primitive) => {
                    let text = if matches!(primitive, Primitive::Symbol(_)) {
                        ::std::string::String::new()
                    } else {
                        ::std::string::String::from_utf16_lossy(&self.message())
                    };
                    ::std::format!("{text}\n(Use `node --trace-uncaught ...` to show where the exception was thrown)")
                }
            }
        }

        /// The error with `inspect` as the `util.inspect` of its thrown object.
        pub fn inspected(mut self, inspect: Inspect) -> Self {
            self.inspect = ::core::option::Option::Some(inspect);
            self
        }

        /// The error with `label` as its text (`[Function: name]` for a thrown function).
        pub fn labelled(mut self, label: &str) -> Self {
            self.message = label.encode_utf16().collect();
            self
        }

        /// The thrown object of a class not extending `Error`, if it has type `T`.
        pub fn instance_object<T: ::core::any::Any>(&self) -> ::core::option::Option<&T> {
            self.instance.as_deref()?.downcast_ref::<T>()
        }

        /// A thrown object with the `name` and `message` it had when it was thrown.
        pub fn object<T: ::core::any::Any + ::core::marker::Send + ::core::marker::Sync>(
            name: ::std::vec::Vec<u16>,
            message: ::std::vec::Vec<u16>,
            value: T,
        ) -> Self {
            Self {
                identity: ::std::sync::Arc::default(),
                name,
                message,
                value: ::core::option::Option::Some(::std::sync::Arc::new(value)),
                cause: ::core::option::Option::None,
                errors: ::core::option::Option::None,
                instance: ::core::option::Option::None,
                inspect: ::core::option::Option::None,
            }
        }
    }

    fn write_units(f: &mut ::core::fmt::Formatter<'_>, units: &[u16]) -> ::core::fmt::Result {
        for c in ::core::char::decode_utf16(units.iter().copied()) {
            ::core::fmt::Write::write_char(f, c.unwrap_or(::core::char::REPLACEMENT_CHARACTER))?;
        }
        Ok(())
    }

    /// `Error.prototype.toString` of a name and a message.
    pub fn text(name: &[u16], message: &[u16]) -> ::std::vec::Vec<u16> {
        let mut text = name.to_vec();
        if !name.is_empty() && !message.is_empty() {
            text.extend([58, 32]);
        }
        text.extend_from_slice(message);
        text
    }

    impl ::core::fmt::Display for Error {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            if let (::core::option::Option::Some(inspect), ::core::option::Option::Some(instance)) =
                (self.inspect, self.instance.as_deref())
            {
                return write_units(f, &inspect(instance));
            }
__TSR_DATA_DISPLAY__
            // `Error.prototype.toString`: the name and the message, joined by `: ` when both
            // are non-empty (Node.js's internal errors show their code too).
            write_units(f, &self.header())
        }
    }

    impl ::core::fmt::Debug for Error {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.debug_struct("Error")
                .field("name", &::std::string::String::from_utf16_lossy(&self.name()))
                .field("message", &::std::string::String::from_utf16_lossy(&self.message()))
                .finish_non_exhaustive()
        }
    }

    impl ::core::cmp::PartialEq for Error {
        fn eq(&self, other: &Self) -> bool {
            self.name() == other.name()
                && self.message() == other.message()
                && match (&self.value, &other.value) {
                    (::core::option::Option::None, ::core::option::Option::None) => true,
                    (::core::option::Option::Some(a), ::core::option::Option::Some(b)) => {
                        ::std::sync::Arc::ptr_eq(a, b)
                    }
                    _ => false,
                }
        }
    }

    impl ::core::cmp::Eq for Error {}

    impl ::std::error::Error for Error {}
}
"#;

/// An expression that builds a new array or dictionary, which a local may own outright.
/// The conversion that widens an element of the typed array type `ty` to a number in an
/// iterator or `Option` map: none for a Float64Array, whose elements are numbers already.
fn number_map(ty: Scalar) -> &'static str {
    match ty.typed() {
        Some(crate::types::Typed::F64) => "",
        // The elements of a BigInt64Array or BigUint64Array are bigints.
        Some(crate::types::Typed::I64) => ".map(self::__tsr_bigint::BigInt::from_i64)",
        Some(crate::types::Typed::U64) => ".map(self::__tsr_bigint::BigInt::from_u64)",
        _ => ".map(::core::primitive::f64::from)",
    }
}

/// An element read of a typed array type: a number or `undefined`, or for a BigInt64Array or
/// BigUint64Array a bigint or `undefined`.
fn typed_read(ty: Scalar) -> Scalar {
    if ty.typed().is_some_and(crate::types::Typed::is_bigint) {
        Scalar::optional(Scalar::bigint()).expect("an optional bigint")
    } else {
        Scalar::OptionalNumber
    }
}

/// The element type of a typed array type: a number, or for a BigInt64Array or
/// BigUint64Array a bigint.
fn typed_element(ty: Scalar) -> Scalar {
    if ty.typed().is_some_and(crate::types::Typed::is_bigint) {
        Scalar::bigint()
    } else {
        Scalar::F64
    }
}

/// `value`, an element of the typed array (or bytes) type `ty`, as a number.
fn number_of(ty: Scalar, value: &str) -> String {
    if ty.typed() == Some(crate::types::Typed::F64) {
        value.to_owned()
    } else {
        format!("::core::primitive::f64::from({value})")
    }
}

/// A reference to a receiver: a selected module collection (`(*{ .. })`, see `selected_data`) is
/// one already under its dereference.
fn lend(receiver: &str) -> String {
    receiver
        .strip_prefix("(*{")
        .and_then(|rest| rest.strip_suffix("})"))
        .map_or_else(|| format!("&{receiver}"), |rest| format!("{{{rest}}}"))
}

fn is_fresh(value: &Expr) -> bool {
    // `a ?? b` of two fresh values is one of them.
    if let Expr::ByteFallback { left, right } = value {
        return is_fresh(left) && is_fresh(right);
    }
    // `t ? a : b` of two fresh values is one of them.
    if let Expr::Conditional { yes, no, .. } = value {
        return is_fresh(yes) && is_fresh(no);
    }
    if let Expr::Group { value } = value {
        return is_fresh(value);
    }
    // A read of module state copies the value out under the lock.
    if let Expr::Load {
        target: crate::ir::Target::Static { .. },
    } = value
    {
        return true;
    }
    // A fresh optional value, defined or wrapped.
    if let Expr::Unwrap { value } | Expr::Some { value } = value {
        return is_fresh(value);
    }
    // A value that is there or else throws.
    if let Expr::Expect { value, .. } = value {
        return is_fresh(value);
    }
    // An optional chain or a binding whose result is fresh.
    if let Expr::OptionalChain { then, .. } | Expr::Bind { then, .. } = value {
        return is_fresh(then);
    }
    matches!(
        value,
        Expr::Copy { .. }
            // A taken local is empty afterwards: the value is moved, not shared.
            | Expr::Take { .. }
            // A field moved out of a record nothing reads again is not shared.
            | Expr::MoveField { .. }
            // A dictionary read clones the stored value.
            | Expr::DictGet { .. }
            | Expr::ArrayFill { .. }
            | Expr::ArrayRange { .. }
            | Expr::ArrayCallback { .. }
            | Expr::ArraySort { .. }
            // The value of an assignment is a copy of the assigned local.
            | Expr::AssignValue { .. }
            | Expr::MapFromPairs { .. }
            | Expr::DictFromPairs { .. }
            | Expr::ArrayLiteral { .. }
            | Expr::ArraySlice { .. }
            | Expr::ArrayFlat { .. }
            | Expr::DictLiteral { .. }
            | Expr::DictMerge { .. }
            | Expr::DictKeys { .. }
            | Expr::Dyn {
                op: DynOp::Keys
                    | DynOp::Elements
                    | DynOp::Present
                    | DynOp::Unbox
                    | DynOp::Release,
                ..
            }
            | Expr::DictValues { .. }
            | Expr::DictEntries { .. }
            | Expr::ArraySplice { .. }
            | Expr::ArrayToSpliced { .. }
            | Expr::ArrayWith { .. }
            | Expr::TypedReorderCopy { .. }
            | Expr::Mutate { op: crate::ir::Mutation::Splice | crate::ir::Mutation::SpliceSpread, .. }
            | Expr::MapLiteral { .. }
            | Expr::MapMerge { .. }
            | Expr::SetFrom { .. }
            | Expr::SetOp { .. }
            | Expr::MapCopy { .. }
            // A Map read clones the stored value; the frontend allows it only where it is
            // set back before anything could observe the difference.
            | Expr::MapGet { .. }
            // A field read clones the stored collection; likewise allowed only where nothing
            // can tell the copy from the shared collection.
            | Expr::Load { .. }
            | Expr::MapKeys { .. }
            | Expr::MapValues { .. }
            | Expr::TypedToArray { .. }
            | Expr::ArrayConcat { .. }
            | Expr::Call { .. }
            | Expr::CallFunc { .. }
            | Expr::Invoke { .. }
            | Expr::Undefined { .. }
            | Expr::Js { .. }
            | Expr::Host { .. }
            | Expr::WeakCall { op: crate::ir::WeakOp::GapKeys | crate::ir::WeakOp::GapMarks | crate::ir::WeakOp::GapClone | crate::ir::WeakOp::Clone | crate::ir::WeakOp::TreeClone, .. }
            | Expr::RegexCall { .. }
            | Expr::RegExpLiteral { .. }
            | Expr::RegExpNew { .. }
            | Expr::RegExpCall { .. }
            | Expr::MatchGroups { .. }
            | Expr::MatchList { .. }
            | Expr::MatchArray { .. }
            | Expr::TextOp { .. }
            | Expr::TypedNew { .. }
            | Expr::BytesWords { .. }
            | Expr::TextEncode { .. }
            | Expr::BufferView { .. }
            | Expr::Await { fresh: true, .. }
            // A call that never returns gives no value at all.
            | Expr::Diverge { .. }
    )
}

/// Whether every path through the body's last statement returns, through if/else only.
/// A read of a local or of fields of one: evaluating it has no effect.
fn read_only(value: &Expr) -> bool {
    match value {
        Expr::Variable { .. } => true,
        Expr::Field { input, .. } => read_only(input),
        _ => false,
    }
}

/// What a body returning an optional or dynamic value gives where control reaches its end.
fn fallen_off(result: Scalar) -> &'static str {
    if result == Scalar::dynamic() {
        "::core::default::Default::default()"
    } else {
        "::core::option::Option::None"
    }
}

fn returns_in_tail(body: &[Stmt]) -> bool {
    match body.last() {
        Some(
            Stmt::Return { .. }
            | Stmt::Throw { .. }
            | Stmt::Rethrow { .. }
            | Stmt::Unreachable { .. },
        ) => true,
        // A call that never returns (the block diverges).
        Some(Stmt::Expr {
            value: Expr::Diverge { .. },
        }) => true,
        Some(Stmt::If {
            yes, no: Some(no), ..
        }) => returns_in_tail(yes) && returns_in_tail(no),
        _ => false,
    }
}

pub(crate) fn standardized_name(name: &str, is_const: bool) -> String {
    let mut output = String::new();
    let chars: Vec<_> = name.bytes().collect();
    for (index, character) in chars.iter().copied().enumerate() {
        if character.is_ascii_uppercase()
            && let Some(previous) = index.checked_sub(1).map(|previous| chars[previous])
            && (previous.is_ascii_lowercase()
                || previous.is_ascii_digit()
                || (previous.is_ascii_uppercase()
                    && chars.get(index + 1).is_some_and(u8::is_ascii_lowercase)))
        {
            output.push('_');
        }
        output.push(char::from(if is_const {
            character.to_ascii_uppercase()
        } else {
            character.to_ascii_lowercase()
        }));
    }
    if identifier(&output).is_err() {
        output.push('_');
    }
    output
}

/// Whether `body` has a `continue` (or `break`) that targets this loop rather than a nested one.
fn loop_control(body: &[Stmt], target: fn(&Stmt) -> bool) -> bool {
    body.iter().any(|statement| match statement {
        Stmt::If { yes, no, .. } => {
            loop_control(yes, target) || no.as_deref().is_some_and(|no| loop_control(no, target))
        }
        Stmt::Try {
            body,
            handler,
            finally,
            ..
        } => {
            loop_control(body, target)
                || handler
                    .as_ref()
                    .is_some_and(|handler| loop_control(&handler.body, target))
                || finally
                    .as_deref()
                    .is_some_and(|finally| loop_control(finally, target))
        }
        Stmt::Labeled { body, .. } => loop_control(body, target),
        other => target(other),
    })
}

/// A statement a `for` update can hold: assignments, calls and conditional assignments, with no
/// loop control or return (a do...while condition that assigns lowers to such an update).
fn plain_update(statement: &Stmt) -> bool {
    match statement {
        Stmt::Assign { .. } | Stmt::Let { .. } | Stmt::Expr { .. } | Stmt::Store { .. } => true,
        Stmt::If { yes, no, .. } => {
            yes.iter().all(plain_update) && no.iter().flatten().all(plain_update)
        }
        _ => false,
    }
}

fn continues(body: &[Stmt]) -> bool {
    loop_control(body, |statement| matches!(statement, Stmt::Continue))
}

/// Whether `body` holds `break label` (or `continue label`) at any depth, nested loops and
/// labelled blocks included.
fn jumps_to(body: &[Stmt], label: &str, is_break: bool) -> bool {
    body.iter().any(|statement| match statement {
        Stmt::BreakTo { label: target } => is_break && target == label,
        Stmt::ContinueTo { label: target } => !is_break && target == label,
        Stmt::If { yes, no, .. } => {
            jumps_to(yes, label, is_break)
                || no
                    .as_deref()
                    .is_some_and(|no| jumps_to(no, label, is_break))
        }
        Stmt::Try {
            body,
            handler,
            finally,
            ..
        } => {
            jumps_to(body, label, is_break)
                || handler
                    .as_ref()
                    .is_some_and(|handler| jumps_to(&handler.body, label, is_break))
                || finally
                    .as_deref()
                    .is_some_and(|finally| jumps_to(finally, label, is_break))
        }
        Stmt::While { body, .. }
        | Stmt::ForOf { body, .. }
        | Stmt::ForOfMap { body, .. }
        | Stmt::Labeled { body, .. } => jumps_to(body, label, is_break),
        Stmt::For { init, body, .. } => {
            jumps_to(init, label, is_break) || jumps_to(body, label, is_break)
        }
        _ => false,
    })
}

fn breaks(body: &[Stmt]) -> bool {
    loop_control(body, |statement| {
        matches!(statement, Stmt::Break | Stmt::GenStep { .. })
    })
}

/// `text` without the lines from `start` through `end` (a runtime's default definitions that
/// another file replaces).
fn without_region(text: &str, start: &str, end: &str) -> String {
    match (text.find(start), text.find(end)) {
        (Some(from), Some(to)) if from <= to => {
            format!("{}{}", &text[..from], &text[to + end.len()..])
        }
        _ => text.to_owned(),
    }
}

/// The object runtime, with its weak environment only for slots that keep one.
fn object_module(weak_environment: bool) -> String {
    let (start, end) = ("    // @weak-env\n", "    // @weak-env-end\n\n");
    if weak_environment {
        classes::OBJECT_MODULE
            .replacen(start, "", 1)
            .replacen("    // @weak-env-end\n", "", 1)
    } else {
        without_region(classes::OBJECT_MODULE, start, end)
    }
}

fn visibility(exported: bool) -> &'static str {
    if exported { "pub " } else { "" }
}

fn invalid<T>(message: impl Into<String>) -> Result<T> {
    Err(CompileError::InvalidIr(message.into()))
}

fn identifier(name: &str) -> Result<()> {
    let mut bytes = name.bytes();
    if !matches!(bytes.next(), Some(b) if b.is_ascii_alphabetic() || b == b'_')
        || !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
        || matches!(
            name,
            "_" | "as"
                | "async"
                | "await"
                | "become"
                | "box"
                | "break"
                | "const"
                | "continue"
                | "crate"
                | "do"
                | "dyn"
                | "else"
                | "enum"
                | "extern"
                | "false"
                | "final"
                | "fn"
                | "for"
                | "gen"
                | "if"
                | "impl"
                | "in"
                | "let"
                | "loop"
                | "macro"
                | "match"
                | "mod"
                | "move"
                | "mut"
                | "override"
                | "priv"
                | "pub"
                | "ref"
                | "return"
                | "Self"
                | "self"
                | "static"
                | "struct"
                | "super"
                | "trait"
                | "true"
                | "try"
                | "type"
                | "typeof"
                | "unsafe"
                | "unsized"
                | "use"
                | "virtual"
                | "where"
                | "while"
                | "yield"
        )
    {
        return invalid(format!("invalid Rust identifier: {name:?}"));
    }
    Ok(())
}

fn literal(ty: Scalar, value: &str) -> Result<String> {
    match ty {
        Scalar::Bool if matches!(value, "true" | "false") => Ok(value.to_owned()),
        Scalar::F64 if valid_decimal(value) => {
            Ok(named_constant(value).unwrap_or_else(|| format!("{value}_f64")))
        }
        _ if ty == Scalar::unit() && value == "undefined" => Ok("()".to_owned()),
        _ if ty == Scalar::bigint()
            && !value.is_empty()
            && value
                .strip_prefix('-')
                .unwrap_or(value)
                .bytes()
                .all(|byte| byte.is_ascii_digit()) =>
        {
            Ok(match value.parse::<i64>() {
                Ok(small) => format!("self::__tsr_bigint::BigInt::from_i64({small})"),
                Err(_) => format!("self::__tsr_bigint::BigInt::literal({value:?})"),
            })
        }
        _ => invalid(format!("invalid {ty} literal: {value:?}")),
    }
}

/// A literal equal to one of Rust's `f64` constants, spelled as the constant: Clippy rejects
/// the digits (`approx_constant`), and the value is the same.
fn named_constant(value: &str) -> Option<String> {
    use ::core::f64::consts;
    const NAMES: [(&str, f64); 19] = [
        ("E", consts::E),
        ("FRAC_1_PI", consts::FRAC_1_PI),
        ("FRAC_1_SQRT_2", consts::FRAC_1_SQRT_2),
        ("FRAC_2_PI", consts::FRAC_2_PI),
        ("FRAC_2_SQRT_PI", consts::FRAC_2_SQRT_PI),
        ("FRAC_PI_2", consts::FRAC_PI_2),
        ("FRAC_PI_3", consts::FRAC_PI_3),
        ("FRAC_PI_4", consts::FRAC_PI_4),
        ("FRAC_PI_6", consts::FRAC_PI_6),
        ("FRAC_PI_8", consts::FRAC_PI_8),
        ("LN_10", consts::LN_10),
        ("LN_2", consts::LN_2),
        ("LOG10_E", consts::LOG10_E),
        ("LOG2_E", consts::LOG2_E),
        ("LOG2_10", consts::LOG2_10),
        ("LOG10_2", consts::LOG10_2),
        ("PI", consts::PI),
        ("SQRT_2", consts::SQRT_2),
        ("TAU", consts::TAU),
    ];
    let (sign, digits) = match value.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", value),
    };
    let number = digits.parse::<f64>().ok()?;
    if let Some((name, _)) = NAMES.iter().find(|(_, constant)| *constant == number) {
        return Some(format!("{sign}::core::f64::consts::{name}"));
    }
    // Clippy also rejects truncated and rounded constants such as 3.14159.
    // Substituting PI would change the source value, so emit its exact bits.
    let places = digits.split_once('.')?.1.len();
    if (2..=16).contains(&places) && !digits.contains(['e', 'E']) {
        let unit = 10_f64.powi(-(places as i32));
        if NAMES
            .iter()
            .any(|(_, constant)| (constant - number).abs() <= unit)
        {
            return Some(format!(
                "{sign}::core::primitive::f64::from_bits({:#018x})",
                number.to_bits()
            ));
        }
    }
    None
}

fn valid_decimal(value: &str) -> bool {
    let mut digits = value.strip_prefix('-').unwrap_or(value).bytes().peekable();
    let consume_digits = |digits: &mut std::iter::Peekable<std::str::Bytes<'_>>| {
        let mut consumed = false;
        while digits.next_if(u8::is_ascii_digit).is_some() {
            consumed = true;
        }
        consumed
    };
    if !consume_digits(&mut digits) {
        return false;
    }
    if digits.next_if_eq(&b'.').is_some() && !consume_digits(&mut digits) {
        return false;
    }
    if digits.next_if(|b| matches!(b, b'e' | b'E')).is_some() {
        digits.next_if(|b| matches!(b, b'+' | b'-'));
        if !consume_digits(&mut digits) {
            return false;
        }
    }
    digits.next().is_none() && value.parse::<f64>().is_ok_and(f64::is_finite)
}

fn emit_helper(
    output: &mut String,
    template: &str,
    enabled: &HashSet<&str>,
    placeholder: &str,
    name: &str,
) {
    let mut include = true;
    for line in template.lines() {
        if let Some(fragment) = line.trim_start().strip_prefix("// @helper ") {
            include = enabled.contains(fragment);
        } else if line.trim() == "// @end-helper" {
            include = true;
        } else if include {
            output.push_str(&line.replace(placeholder, name));
            output.push('\n');
        }
    }
}

/// For `x = x op y` on a number local (`op` arithmetic), `op= y` as the emitter wrote `x op y`
/// (`expr`), when that text is the local, the operator and the operand.
fn compound_operand(value: &Expr, local: &str, name: &str, expr: &str) -> Option<String> {
    let Expr::Binary { op, left, .. } = integers::strip(value) else {
        return None;
    };
    if !matches!(integers::strip(left), Expr::Variable { name } if name == local) {
        return None;
    }
    let symbol = match op {
        Binary::Add => "+",
        Binary::Sub => "-",
        Binary::Mul => "*",
        Binary::Div => "/",
        _ => return None,
    };
    let operand = strip_outer_parens(expr).strip_prefix(&format!("{name} {symbol} "))?;
    // The operand is all that follows: one term, or one in parentheses.
    let mut depth = 0_i32;
    for byte in operand.bytes() {
        match byte {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b'+' | b'-' | b'*' | b'/' | b'%' | b'<' | b'>' | b'=' | b'!' | b'&' | b'|' | b'?'
                if depth == 0 =>
            {
                return None;
            }
            _ => {}
        }
    }
    Some(format!("{symbol}= {}", strip_outer_parens(operand)))
}

/// An expression without the parentheses around all of it (a `match` scrutinee needs none).
fn strip_outer_parens(text: &str) -> &str {
    let Some(inner) = text
        .strip_prefix('(')
        .and_then(|rest| rest.strip_suffix(')'))
    else {
        return text;
    };
    let mut depth = 0_usize;
    for byte in inner.bytes() {
        match byte {
            b'(' => depth += 1,
            b')' if depth == 0 => return text,
            b')' => depth -= 1,
            _ => {}
        }
    }
    if depth == 0 { inner } else { text }
}

/// Whether `text` is a list: a comma outside its brackets.
fn has_top_level_comma(text: &str) -> bool {
    let mut depth = 0_i32;
    text.bytes().any(|byte| {
        match byte {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            _ => {}
        }
        byte == b',' && depth == 0
    })
}

/// A comparison of plain operands (a name, field path or literal) rendered as `a op b`.
fn plain_comparison(source: &str) -> Option<(&str, &str, &str)> {
    let source = source
        .strip_prefix('(')
        .and_then(|inner| inner.strip_suffix(')'))
        .unwrap_or(source);
    let mut parts = source.split(' ');
    let (left, op, right) = (parts.next()?, parts.next()?, parts.next()?);
    let plain = |operand: &str| {
        let operand = operand.strip_prefix('-').unwrap_or(operand);
        !operand.is_empty()
            && operand
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
    };
    (parts.next().is_none() && plain(left) && plain(right) && matches!(op, "<" | "<=" | ">" | ">="))
        .then_some((left, op, right))
}

/// A comparison as (subject, bound, whether the bound is a lower one, inclusive), read both ways:
/// `a <= x` is also `x >= a`.
fn comparison_sides<'a>(
    (a, op, b): (&'a str, &'a str, &'a str),
) -> [(&'a str, &'a str, bool, bool); 2] {
    let flipped = match op {
        "<" => ">",
        "<=" => ">=",
        ">" => "<",
        _ => "<=",
    };
    [
        (a, b, op.starts_with('>'), op.ends_with('=')),
        (b, a, flipped.starts_with('>'), flipped.ends_with('=')),
    ]
}

/// `x >= a && x < b` (in either order and either spelling) as `(a..b).contains(&x)`, which
/// Clippy asks for; `x < a || x >= b` keeps its form with its second `x` behind `identity`,
/// since `!(a..b).contains(&x)` is true for NaN where the comparisons are false.
fn range_test(left: &str, op: Binary, right: &str) -> Option<String> {
    if !matches!(op, Binary::And | Binary::Or) {
        return None;
    }
    let (l, r) = (plain_comparison(left)?, plain_comparison(right)?);
    for (subject, first, first_lower, first_inclusive) in comparison_sides(l) {
        for (other, second, second_lower, second_inclusive) in comparison_sides(r) {
            let literal = subject.starts_with(|c: char| c.is_ascii_digit() || c == '-');
            if subject != other || first_lower == second_lower || literal {
                continue;
            }
            if op == Binary::Or {
                let hide = |operand: &str| {
                    if operand == subject {
                        format!("::core::convert::identity({operand})")
                    } else {
                        operand.to_owned()
                    }
                };
                return Some(format!("{left} || {} {} {}", hide(r.0), r.1, hide(r.2)));
            }
            let ((low, low_inclusive), (high, high_inclusive)) = if first_lower {
                ((first, first_inclusive), (second, second_inclusive))
            } else {
                ((second, second_inclusive), (first, first_inclusive))
            };
            if !low_inclusive {
                return None;
            }
            let range = if high_inclusive { "..=" } else { ".." };
            return Some(format!("({low}{range}{high}).contains(&{subject})"));
        }
    }
    None
}

/// String parameters (`string`, `string | undefined`, `string | null | undefined`) passed by
/// reference: those of module functions that are not exported, not used as values, not async
/// or generators, where the parameter has no default, is not reassigned (a reassigned
/// parameter is rebound as `__tsr_in_name`) and is not read inside closures or callbacks.
/// The function reads the caller's string in place, so a call copies nothing.
fn lent_text_params(module: &Module) -> HashSet<(&str, usize)> {
    let values = crate::effects::function_values(module);
    let mut lent = HashSet::new();
    for item in &module.items {
        let Item::Function {
            name,
            exported: false,
            params,
            result,
            body,
        } = item
        else {
            continue;
        };
        if values.contains(name.as_str())
            || result.promised().is_some()
            || result.yielded().is_some()
        {
            continue;
        }
        let nested = crate::effects::nested_names(body);
        for (index, param) in params.iter().enumerate() {
            let text = param.ty == Scalar::Text
                || param.ty.defined() == Some(Scalar::Text)
                || param.ty.defined().and_then(Scalar::defined) == Some(Scalar::Text);
            if text
                && param.default.is_none()
                && !param.mutable
                && !param.name.starts_with("__tsr_in_")
                && !nested.contains(param.name.as_str())
            {
                lent.insert((name.as_str(), index));
            }
        }
    }
    lent
}

/// A loop that only gathers what one expression gives for each element, as the iterator chain a
/// person would write: `names.iter().map(|name| ...).collect::<Vec<_>>()`. An expression that
/// leaves the loop (`?`, `return`, `.await`) keeps the loop.
fn iterator_chain(
    op: &CallbackOp,
    ty: Scalar,
    result: Scalar,
    label: usize,
    start: &str,
    body: &str,
    function: impl Fn(&str) -> bool,
) -> Option<String> {
    // The line that opens the loop, which may hold callbacks of some statements itself.
    let mut depth = 0usize;
    let opened = body.match_indices('\n').find_map(|(end, _)| {
        let from = body[..end].rfind('\n').map_or(0, |at| at + 1);
        let mut at = from;
        while at < end {
            if let Some(next) = paths::skipped(body, at) {
                at = next;
                continue;
            }
            match body.as_bytes()[at] {
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
            at += 1;
        }
        (depth == 1 && body[..end].ends_with(" {")).then_some(end)
    })?;
    let (head, body) = (body[..opened].trim(), &body[opened + 1..]);
    let lines: Vec<&str> = body.lines().map(str::trim).collect();
    let [lines @ .., "}"] = lines.as_slice() else {
        return None;
    };
    let (pattern, iterator) = head
        .strip_prefix("for ")?
        .strip_suffix(" {")?
        .split_once(" in ")?;
    let bound = format!("let __tsr_value_{label}: {result} = ");
    let at = lines.iter().position(|line| line.starts_with(&bound))?;
    // (A comment before the one expression goes in front of it.)
    let (notes, prologue): (Vec<&str>, Vec<&str>) = lines[..at]
        .iter()
        .partition(|line| crate::comments::is_mark(line));
    // A callback of some statements is a block, which ends where the `let` began.
    let block;
    let (value, after) = if lines[at].strip_prefix(&bound) == Some("{") {
        let written: Vec<&str> = body.lines().skip(at).collect();
        let pad = &written[0][..written[0].len() - written[0].trim_start().len()];
        let end = written
            .iter()
            .position(|line| *line == format!("{pad}}};"))?;
        // (Variables a callback changes stay with a loop, where that is plain to see.)
        let changes = |line: &&str| {
            let line = line.trim_start();
            !line.starts_with("let ")
                && !line.starts_with("//")
                && line.contains("= ")
                && line.ends_with(';')
        };
        if written[1..end].iter().any(changes) {
            return None;
        }
        block = format!("{{\n{}\n{pad}}}", written[1..end].join("\n"));
        (block.as_str(), &lines[at + end + 1..])
    } else {
        let value = lines[at].strip_prefix(&bound)?.strip_suffix(';')?;
        if value.contains(';') {
            return None;
        }
        (without_parens(value), &lines[at + 1..])
    };
    let leaves = |text: &str| {
        text.contains('?')
            || text
                .split(|c: char| !c.is_alphanumeric() && c != '_')
                .any(|word| {
                    matches!(
                        word,
                        "return"
                            | "break"
                            | "continue"
                            | "await"
                            | "Arc"
                            | "Box"
                            | "panic"
                            | "__tsr_catch"
                    )
                })
    };
    // `polygons.map(polygon => turned(polygon))`, where the function may throw: the first error
    // ends the collecting, as it ends the loop.
    let (value, fallible) = match value.strip_suffix('?') {
        Some(call) if matches!(op, CallbackOp::Map | CallbackOp::MapDense) => (call, true),
        _ => (value, false),
    };
    if leaves(value) || iterator.contains('?') || iterator.starts_with('{') {
        return None;
    }
    let accumulator = format!("__tsr_acc_{label}");
    // What is bound before the value: the index as a number, and a reducer's total.
    let mut index = None;
    let mut total = None;
    for line in prologue {
        let (name, given) = line
            .strip_prefix("let ")?
            .strip_suffix(';')?
            .split_once(" = ")?;
        if given == accumulator {
            total = Some(name.to_owned());
        } else if given == format!("__tsr_index_{label} as f64") {
            index = Some(name.to_owned());
        } else {
            return None;
        }
    }
    let uses = |name: &str, text: &str| {
        text.split(|c: char| !c.is_alphanumeric() && c != '_')
            .any(|word| word == name)
    };
    // The pattern of an element alone, or after its index.
    let element = match pattern.strip_prefix(&format!("(__tsr_index_{label}, ")) {
        Some(rest) => rest.strip_suffix(')')?,
        None => pattern,
    };
    let name = element.trim_start_matches('&');
    // (`(key, value)` names two.)
    let mut names = name.trim_matches(['(', ')']).split(", ");
    let shown = if names.any(|name| uses(name, value)) {
        element
    } else {
        "_"
    };
    let pick = |by_reference: bool| {
        let lent = |pattern: &str| {
            if by_reference && pattern != "_" {
                format!("&{pattern}")
            } else {
                pattern.to_owned()
            }
        };
        match &index {
            Some(name) => {
                let plain = name.split(':').next().unwrap_or(name);
                // (Said once, the index is made a number there.)
                if !value.starts_with("{\n")
                    && let [before, after] = value.split(plain).collect::<Vec<_>>()[..]
                    && !before.ends_with(|c: char| c.is_alphanumeric() || matches!(c, '_' | '.'))
                    && !after
                        .starts_with(|c: char| c.is_alphanumeric() || matches!(c, '_' | '(' | ':'))
                    && !value.contains(['|', '"'])
                {
                    // (`Cell { x, y }` names the field and what it is.)
                    let mut open = Vec::new();
                    for c in before.chars() {
                        match c {
                            '(' | '[' | '{' => open.push(c),
                            ')' | ']' | '}' => drop(open.pop()),
                            _ => {}
                        }
                    }
                    let field = open.last() == Some(&'{')
                        && before.trim_end().ends_with(['{', ','])
                        && after.trim_start().starts_with([',', '}']);
                    let field = if field {
                        format!("{plain}: ")
                    } else {
                        String::new()
                    };
                    return (
                        lent(&format!("({plain}, {shown})")),
                        format!("{before}{field}({plain} as f64){after}"),
                    );
                }
                (
                    lent(&format!("({plain}, {shown})")),
                    match value.strip_prefix("{\n") {
                        // (A block of its own takes the index in.)
                        Some(rest) => format!("{{\nlet {plain} = {plain} as f64;\n{rest}"),
                        None => format!("{{ let {plain} = {plain} as f64; {value} }}"),
                    },
                )
            }
            None => (lent(shown), value.to_owned()),
        }
    };
    let out = format!("__tsr_out_{label}");
    let gathered = format!("__tsr_value_{label}");
    let copied = if element.starts_with('&') {
        "copied"
    } else {
        "cloned"
    };
    let owned = if copied == "copied" {
        name.to_owned()
    } else {
        format!("{name}.clone()")
    };
    let alone = pattern == element;
    // `Vec<_>`: the elements' type is what the callback gives, where that says it.
    let collected = |value: &str| {
        let text = ty.to_string();
        if fallible {
            return "collect::<::core::result::Result<::std::vec::Vec<_>, _>>()?".to_owned();
        }
        let unclear = ["None", "Vec::new", "vec![", "into(", "default()"];
        if text.starts_with("::std::vec::Vec<") && !unclear.iter().any(|part| value.contains(part))
        {
            "collect::<::std::vec::Vec<_>>()".to_owned()
        } else {
            format!("collect::<{text}>()")
        }
    };
    // `|name| f(name)` is `f`.
    let closure = |pattern: &str, value: &str| {
        let called = value.strip_suffix(&format!("({pattern})"));
        match called {
            Some(name) if is_path(name) && is_path(pattern) && function(name) => name.to_owned(),
            _ => format!("|{pattern}| {value}"),
        }
    };
    let chain = match op {
        // `items.map(item => item)` copies the array.
        CallbackOp::Map | CallbackOp::MapDense
            if alone && value == owned && !fallible && iterator.ends_with(".iter()") =>
        {
            format!("{}.to_vec()", iterator.strip_suffix(".iter()")?)
        }
        CallbackOp::Map | CallbackOp::MapDense if after == [format!("{out}.push({gathered});")] => {
            let (pattern, value) = pick(false);
            format!(
                "{iterator}.map({}).{}",
                closure(&pattern, &value),
                collected(&value)
            )
        }
        CallbackOp::Filter
            if alone
                && after
                    == [
                        format!("if {gathered} {{"),
                        format!("{out}.push({owned});"),
                        "}".to_owned(),
                    ] =>
        {
            let (pattern, value) = pick(true);
            format!(
                "{iterator}.filter(|{pattern}| {value}).{copied}().{}",
                collected("")
            )
        }
        CallbackOp::FlatMap
            if after == [format!("{out}.extend({gathered});")]
                && value != name
                && value != owned =>
        {
            let (pattern, value) = pick(false);
            format!(
                "{iterator}.flat_map({}).{}",
                closure(&pattern, &value),
                collected(&value)
            )
        }
        CallbackOp::Some | CallbackOp::Every => {
            let (pattern, value) = pick(false);
            let method = if *op == CallbackOp::Some {
                "any"
            } else {
                "all"
            };
            // `numbers.some(n => n === limit)`
            let sought = value
                .strip_prefix(&format!("{name} == "))
                .or_else(|| value.strip_suffix(&format!(" == {name}")))
                .filter(|sought| *op == CallbackOp::Some && is_path(sought) && *sought != name)
                .filter(|_| alone && copied == "copied");
            match (sought, iterator.strip_suffix(".iter()")) {
                (Some(sought), Some(array)) => format!("{array}.contains(&{sought})"),
                _ => format!("{iterator}.{method}({})", closure(&pattern, &value)),
            }
        }
        CallbackOp::Find | CallbackOp::FindLast
            if alone
                && after.get(1)
                    == Some(
                        &format!("{out} = ::core::option::Option::Some({owned});").as_str(),
                    ) =>
        {
            let (pattern, value) = pick(true);
            format!("{iterator}.find(|{pattern}| {value}).{copied}()")
        }
        CallbackOp::FindIndex if alone => {
            let (pattern, value) = pick(false);
            format!(
                "{iterator}.position({}).map_or(-1.0, |at| at as f64)",
                closure(&pattern, &value)
            )
        }
        CallbackOp::Reduce | CallbackOp::ReduceRight => {
            let (pattern, value) = pick(false);
            let initial = start
                .strip_prefix(&format!("let mut {accumulator}: {result} = "))?
                .strip_suffix(';')?;
            let total = total?;
            if initial.contains(['?', ';']) {
                return None;
            }
            // `tests.reduce((all, test) => all && test, true)`
            let name = total.split(':').next()?.trim_start_matches("mut ");
            let (method, joined, other) = if initial == "true" {
                ("all", " && ", " || ")
            } else {
                ("any", " || ", " && ")
            };
            let rest = value
                .strip_prefix(&format!("{name}{joined}"))
                .filter(|_| matches!(initial, "true" | "false") && *op == CallbackOp::Reduce)
                .filter(|rest| !uses(name, rest) && !rest.contains(other));
            match rest {
                Some(rest) => {
                    let rest = without_parens(rest);
                    format!("{iterator}.{method}(|{pattern}| {rest})")
                }
                None => format!("{iterator}.fold({initial}, |{total}, {pattern}| {value})"),
            }
        }
        _ => return None,
    };
    if notes.is_empty() {
        return Some(chain);
    }
    let place = chain[iterator.len().min(chain.len())..]
        .find("| ")
        .map(|at| iterator.len() + at + 2);
    Some(match place.map(|place| chain.split_at(place)) {
        Some((before, after)) if after.starts_with(value) => format!(
            "{before}{{\n{}\n{value}\n}}{}",
            notes.join("\n"),
            &after[value.len()..]
        ),
        _ => format!("{} {chain}", notes.join(" ")),
    })
}

/// Whether the Rust is a name, a path or a number: `limit`, `self::__tsr_text_ops::trim`, `2.0`.
fn is_path(rust: &str) -> bool {
    !rust.is_empty()
        && rust
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | ':' | '.'))
}

/// `strip_outer_parens`, but for a tuple.
fn without_parens(rust: &str) -> &str {
    let inner = strip_outer_parens(rust);
    if has_top_level_comma(inner) {
        rust
    } else {
        inner
    }
}

/// Whether the Rust is one call of a sort whose comparison may fail.
fn is_failing_sort(rust: &str) -> bool {
    let Some(given) = ["try_sorted_by(", "try_merge_sorted_by("]
        .iter()
        .find_map(|name| {
            rust.strip_prefix("self::__tsr_array_ops::")?
                .strip_prefix(name)
        })
    else {
        return false;
    };
    let mut depth = 1_usize;
    for (index, char) in given.char_indices() {
        match char {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return index + 1 == given.len();
        }
    }
    false
}

/// `Ok(value)`, or the `Result` itself where `value` is a list collected from a callback that may
/// fail, or a sort that may, with its `?`.
fn succeeded(value: &str) -> String {
    match value.strip_suffix('?') {
        Some(result) if is_failing_sort(result) => result.to_owned(),
        Some(result)
            if result.ends_with(".collect::<::core::result::Result<::std::vec::Vec<_>, _>>()")
                && !result.contains('?')
                && !result.starts_with('{') =>
        {
            result.to_owned()
        }
        _ => format!("::core::result::Result::Ok({value})"),
    }
}

/// Whether the place of an expression is a reference already: a narrowed optional value is
/// (`x.as_ref().expect(..)`), but not what a pattern bound (`(*x)`).
fn is_reference(expression: &Expr, place: &str) -> bool {
    matches!(expression, Expr::Unwrap { .. })
        && !(place.starts_with("(*") && narrowed::closing(place, 0) == Some(place.len() - 1))
}

/// The value an optional expression holds: `items[i as usize]` for the element of an array at a
/// whole number, which stops the program too where there is none.
fn defined_value(rust: &str, ty: Scalar) -> String {
    // (A function is called or lent out as a value of its own.)
    let read = if ty.has_function() {
        None
    } else {
        element_read(rust, ty.is_owned())
    };
    read.unwrap_or_else(|| format!("{rust}.expect({UNWRAP_MESSAGE})"))
}

/// The element of an array an optional read is of, read by indexing.
pub(crate) fn element_read(rust: &str, owned: bool) -> Option<String> {
    const NUMBER: &str = ".map(::core::primitive::f64::from)";
    if let Some(read) = rust.strip_suffix(NUMBER) {
        return Some(format!(
            "::core::primitive::f64::from({})",
            element_read(read, false)?
        ));
    }
    // (What another handle or the state of the module holds: `LINES.with(|v| …)`.)
    if let Some((holder, body)) = rust
        .strip_suffix(')')
        .and_then(|rest| rest.split_once(".with(|"))
        && is_path(holder)
        && let Some((name, read)) = body.split_once("| ")
        && is_path(name)
        // (An array of its own has a method for this: `xs.item(0.0)`, see `accessors`.)
        && !["items", "elements", "contents"].iter().any(|items| {
            read.strip_prefix("self::__tsr_array_ops::at(o.ref_")
                .and_then(|rest| rest.strip_prefix(items))
                .is_some_and(|rest| rest.starts_with("()"))
        })
    {
        return Some(format!(
            "{holder}.with(|{name}| {})",
            element_read(read, owned)?
        ));
    }
    let (items, index) = if let Some(rest) = rust.strip_prefix("self::__tsr_array_ops::at(") {
        let (items, index) = rest.strip_suffix(')')?.split_once(", ")?;
        let digits = index
            .strip_suffix("_f64")
            .filter(|digits| digits.len() < 10 && digits.bytes().all(|byte| byte.is_ascii_digit()));
        let index = match digits {
            Some(digits) => digits.to_owned(),
            // (No array has an element at what a negative number is as a `usize`.)
            None => format!("{} as usize", whole_number(index)?),
        };
        (items, index)
    } else {
        let read = rust.strip_suffix(".copied()")?;
        if let Some(items) = read.strip_suffix(".as_slice().first()") {
            (items, "0".to_owned())
        } else {
            let (items, index) =
                read.match_indices(".as_slice().get(")
                    .find_map(|(at, call)| {
                        let open = at + call.len() - 1;
                        (narrowed::closing(read, open)? == read.len() - 1)
                            .then(|| (&read[..at], &read[open + 1..read.len() - 1]))
                    })?;
            (
                items,
                index.strip_suffix("_usize").unwrap_or(index).to_owned(),
            )
        }
    };
    let items = items.strip_suffix(".as_slice()").unwrap_or(items);
    // (A `[u32; 5]`.)
    let items = items.strip_suffix(".iter()").unwrap_or(items);
    // (`o.ref_items()`.)
    let plain = items.strip_suffix("()").filter(|call| {
        call.rsplit('.')
            .next()
            .is_some_and(|name| name.starts_with("ref_"))
    });
    is_path(plain.unwrap_or(items)).then(|| {
        let clone = if owned { ".clone()" } else { "" };
        format!("{items}[{index}]{clone}")
    })
}

/// The whole number that is converted to the number `rust`.
fn whole_number(rust: &str) -> Option<&str> {
    if let Some(whole) = rust.strip_suffix(" as f64") {
        return is_path(without_parens(whole))
            .then(|| without_parens(whole))
            .or_else(|| (strip_outer_parens(whole) != whole).then_some(whole));
    }
    let given = rust
        .strip_prefix("::core::primitive::")
        .unwrap_or(rust)
        .strip_prefix("f64::from")?;
    let whole = given.strip_prefix('(')?.strip_suffix(')')?;
    let inner = without_parens(whole);
    if is_path(inner) {
        return Some(inner);
    }
    // (Not an `f32`, which converts so too: an operand says it is an integer.)
    let mut depth = 0_i32;
    let top: String = inner
        .chars()
        .filter(|&letter| {
            depth += i32::from(letter == '(') - i32::from(letter == ')');
            depth == 0
        })
        .collect();
    (narrowed::closing(given, 0)? == given.len() - 1
        && ["_i32", "_u32", " as i32", " as u32"]
            .iter()
            .any(|kind| top.contains(kind)))
    .then_some(given)
}

/// The length `value` is, converted to the numbers of JavaScript: `items.len()` for
/// `items.len() as f64`.
fn length(value: &str) -> Option<&str> {
    let value = without_parens(value);
    let value = value
        .strip_suffix(" as f64")
        .or_else(|| value.strip_suffix(" as i64"))?;
    // One expression with its method calls, not `first + items.len()`.
    let mut depth = 0usize;
    for byte in value.bytes() {
        match byte {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth = depth.checked_sub(1)?,
            b'"' | b'\'' => return None,
            _ if depth > 0
                || byte.is_ascii_alphanumeric()
                || matches!(byte, b'_' | b'.' | b':') => {}
            _ => return None,
        }
    }
    (value.ends_with(".len()") || value.contains(".with(|o| o.ref_") && value.ends_with(".len())"))
        .then_some(value)
}

/// A comparison of a length with a whole number or another length as Rust has it:
/// `items.is_empty()`, `items.len() > 2`.
fn length_comparison(left: &str, op: &str, right: &str) -> Option<String> {
    if !matches!(op, "==" | "!=" | "<" | "<=" | ">" | ">=") {
        return None;
    }
    let left = length(left)?;
    if let Some(right) = length(right) {
        return Some(format!("{left} {op} {right}"));
    }
    let number = right
        .strip_suffix("_f64")
        .or_else(|| right.strip_suffix("_i64"))
        .unwrap_or(right);
    if number.len() > 9 || number.is_empty() || !number.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let empty = match (op, number) {
        ("==" | "<=", "0") | ("<", "1") => true,
        ("!=" | ">", "0") | (">=", "1") => false,
        // (Always so, or never.)
        (_, "0") => return None,
        _ => return Some(format!("{left} {op} {number}")),
    };
    let negate = if empty { "" } else { "!" };
    Some(match left.strip_suffix(".len())") {
        Some(held) => format!("{negate}{held}.is_empty())"),
        None => format!("{negate}{}.is_empty()", left.strip_suffix(".len()")?),
    })
}
