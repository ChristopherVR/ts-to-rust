//! Module code with load-time effects (`src/load-init.mjs`): the function `__tsr_load` holds the
//! top-level code of every module in Node.js's evaluation order, and the generated `init()` runs
//! it once. Module bindings it assigns are cells which run `init()` when first read.

use std::collections::HashMap;
use std::fmt::Write as _;

use super::{Emitter, Rendered, Result, Scopes, invalid};
use crate::ir::{Expr, Item, Module};
use crate::types::Scalar;

/// The IR function holding the load code.
pub(super) const LOAD: &str = "__tsr_load";
/// Its Rust name (calls of `__tsr_load` in the program call `init`).
pub(super) const BODY: &str = "__tsr_load_run";
/// The program's `process` as the event loop uses it.
pub(super) const PROCESS: &str = "self::__tsr_async::ModuleProcess { failed: self::__tsr_host_process::load_failed, unsettled: self::__tsr_host_process::unsettled, status: self::__tsr_host_process::exit_status }";
/// The prefix of the IR functions assigning the bindings the load sets.
const SETTER: &str = "__tsr_set_";
const LOADED: &str = "__TsrLoaded";
/// The prefix of the IR functions setting one large value each (`splitLoad` in
/// `src/load-init.mjs`): inlined, their temporaries would share the stack frame of the load again.
pub(super) const PART: &str = "__tsr_load_part";

/// The bindings the load assigns: IR name -> type, and whether it is mutable state.
pub(super) fn deferred_bindings(module: &Module) -> HashMap<&str, (Scalar, bool)> {
    module
        .items
        .iter()
        .filter_map(|item| match item {
            Item::Constant {
                name,
                ty,
                deferred: true,
                ..
            } => Some((name.as_str(), (*ty, false))),
            Item::Static {
                name,
                ty,
                deferred: true,
                ..
            } => Some((name.as_str(), (*ty, true))),
            _ => None,
        })
        .collect()
}

impl Emitter<'_> {
    /// Whether `name` is a module constant the load assigns (read through its cell).
    pub(super) fn loaded_constant(&self, name: &str) -> bool {
        matches!(self.deferred.get(name), Some((_, false)))
    }

    /// The declaration of a binding the load assigns.
    pub(super) fn loaded_item(&mut self, name: &str, ty: Scalar, state: bool, exported: bool) {
        let emitted = &self.emitted_globals[name];
        let mut inner = ty.to_string();
        if state {
            inner = format!("self::__tsr_object::Static<{inner}>");
        }
        let allow = if inner.matches('<').count() > 1 || ty.has_function() {
            "#[allow(clippy::type_complexity)]\n"
        } else {
            ""
        };
        let visibility = super::visibility(exported);
        writeln!(
            self.output.borrow_mut(),
            "\n{allow}{visibility}static {emitted}: {LOADED}<{inner}> = {LOADED}::new();"
        )
        .expect("writing to a String cannot fail");
    }

    /// `__tsr_set_name(value)`: the load assigns a binding.
    pub(super) fn load_setter(
        &self,
        name: &str,
        args: &[Expr],
        scope: &Scopes,
    ) -> Option<Result<Rendered>> {
        // A module that awaits fails every call with its rejection.
        if name == LOAD && self.load_waits {
            let public = self.load?;
            return Some(Ok(Rendered {
                ty: Scalar::Void,
                rust: format!("self::{public}()?"),
            }));
        }
        let target = name.strip_prefix(SETTER)?;
        let &(ty, state) = self.deferred.get(target)?;
        Some((|| {
            let [value] = args else {
                return invalid("a module binding takes one value");
            };
            let value = self
                .owned_value(value, scope)?
                .expect(ty, "module binding")?;
            let value = if state {
                format!("self::__tsr_object::Static::new({value})")
            } else {
                value
            };
            Ok(Rendered {
                ty: Scalar::Void,
                rust: format!("{}.store({value})", self.emitted_globals[target]),
            })
        })())
    }

    /// The error `init` fails with, when module code can throw.
    fn load_error(&self) -> Option<String> {
        if !self.fallible.contains(LOAD) {
            return None;
        }
        Some(if self.throws {
            "self::__tsr_error::Error".to_owned()
        } else if self.data_view {
            format!("self::{}::ReadError", self.data_view_module())
        } else {
            format!("self::{}::TextDecodeError", self.decode_module())
        })
    }

    /// `init` (named `public`) and the cell type of the bindings it assigns. `event_loop`: the
    /// program has one, and the load runs every job and timer it leads to. `exports`: the program
    /// goes on after it (a script ends with it). `process`: the output has the process runtime.
    pub(super) fn load_runtime(
        &self,
        public: &str,
        event_loop: bool,
        exports: bool,
        process: bool,
    ) -> String {
        let entry = if self.commonjs { "Task" } else { "PromiseJob" };
        // Module code with a top-level `await`: a promise the loop runs until it settles.
        let waits = self.load_waits;
        // Module code that fails ends the program as Node.js does: an 'uncaughtException'
        // listener may take what it throws, and nothing else queued runs without one.
        let listens = self
            .helper_fragments
            .borrow()
            .contains("host_process_errors");
        let module_process = if process {
            PROCESS
        } else {
            "self::__tsr_async::ModuleProcess::NONE"
        };
        let run = if waits {
            format!(
                "self::__tsr_async::load_waiting_module({exports}, {module_process}, self::{BODY})"
            )
        } else if let Some(error) = self.load_error().filter(|_| event_loop) {
            let take = if listens && error == "self::__tsr_error::Error" {
                "self::__tsr_async::taken"
            } else {
                "|_, _| false"
            };
            format!(
                "self::__tsr_async::load_module(self::__tsr_async::Entry::{entry}, {exports}, {take}, {module_process}, self::{BODY})"
            )
        } else if event_loop {
            let run = format!(
                "self::__tsr_async::run_sync_in(self::__tsr_async::Entry::{entry}, self::{BODY})"
            );
            if exports {
                format!("self::__tsr_async::loading(|| {run})")
            } else {
                run
            }
        } else if process && self.load_error().is_some() {
            format!("self::{BODY}().inspect_err(|_| self::__tsr_host_process::load_failed())")
        } else {
            format!("self::{BODY}()")
        };
        let error = if waits {
            Some("self::__tsr_error::Error".to_owned())
        } else {
            self.load_error()
        };
        let mut text = String::from(
            "\n/// Runs the code of the program's modules, in the order Node.js evaluates them, the first\n/// time it is called, as importing the program does; every export calls it first. A call made\n/// while it runs (by the module code itself) returns at once.\n",
        );
        if waits {
            text = format!(
                "\n#[cfg(target_arch = \"wasm32\")]\ncompile_error!(\"module code with a top-level await cannot run on wasm32: init() would have to block\");\n{text}"
            );
        }
        if let Some(error) = &error {
            write!(
                text,
                "///\n/// # Errors\n///\n/// What a module threw while it ran, from this and every later call.\npub fn {public}() -> ::core::result::Result<(), {error}> {{\n    static FAILED: ::std::sync::OnceLock<::core::option::Option<{error}>> = ::std::sync::OnceLock::new();\n    ::std::thread_local! {{\n        static LOADING: ::core::cell::Cell<bool> = const {{ ::core::cell::Cell::new(false) }};\n    }}\n    if LOADING.get() {{\n        return ::core::result::Result::Ok(());\n    }}\n    FAILED\n        .get_or_init(|| {{\n            LOADING.set(true);\n            let result = {run};\n            LOADING.set(false);\n            result.err()\n        }})\n        .clone()\n        .map_or(::core::result::Result::Ok(()), ::core::result::Result::Err)\n}}\n"
            )
        } else {
            write!(
                text,
                "pub fn {public}() {{\n    static DONE: ::std::sync::Once = ::std::sync::Once::new();\n    ::std::thread_local! {{\n        static LOADING: ::core::cell::Cell<bool> = const {{ ::core::cell::Cell::new(false) }};\n    }}\n    if LOADING.get() {{\n        return;\n    }}\n    DONE.call_once(|| {{\n        LOADING.set(true);\n        {run};\n        LOADING.set(false);\n    }});\n}}\n"
            )
        }
        .expect("writing to a String cannot fail");
        if !self.deferred.is_empty() {
            let load = if error.is_some() {
                format!("let _ = {public}();")
            } else {
                format!("{public}();")
            };
            write!(
                text,
                "\n/// A module binding `{public}` assigns. Reading it before then runs `{public}`.\n#[doc(hidden)]\npub struct {LOADED}<T>(::std::sync::OnceLock<T>);\n\nimpl<T> {LOADED}<T> {{\n    const fn new() -> Self {{\n        Self(::std::sync::OnceLock::new())\n    }}\n\n    fn store(&self, value: T) {{\n        let _ = self.0.set(value);\n    }}\n\n    #[allow(dead_code)]\n    fn __tsr_value(&self) -> T\n    where\n        T: Copy,\n    {{\n        **self\n    }}\n}}\n\nimpl<T> ::core::ops::Deref for {LOADED}<T> {{\n    type Target = T;\n\n    fn deref(&self) -> &T {{\n        if self.0.get().is_none() {{\n            {load}\n        }}\n        self.0\n            .get()\n            .expect(\"a module binding was read before its declaration ran, or loading failed\")\n    }}\n}}\n"
            )
            .expect("writing to a String cannot fail");
        }
        text
    }

    /// The call of `init` an async export's wrapper makes before it starts the loop.
    pub(super) fn load_call(&self) -> Option<(String, bool)> {
        let public = self.load?;
        Some((format!("self::{public}()"), self.load_fails()))
    }

    /// Whether `init` returns a result: the module code can throw, or waits (a rejection).
    pub(super) fn load_fails(&self) -> bool {
        self.load_waits || self.fallible.contains(LOAD)
    }
}
