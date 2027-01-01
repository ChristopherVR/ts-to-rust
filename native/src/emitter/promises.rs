//! Promises and async functions. An async function's body is a Rust `async` block run by the
//! embedded event loop (native/src/async_runtime.rs): `spawn` polls it at once, so it runs
//! synchronously up to its first `await`, and each `await` resumes it from the awaited
//! promise's reaction job, as JavaScript does. Callbacks that run later (`then`, `finally`,
//! `queueMicrotask`, `setTimeout`) are `move` closures. Both own copies of what they capture:
//! numbers, strings, records, class handles and promises are copied (none of them can change
//! in place, or they are shared handles), and a captured array, dictionary, Map or Set is a
//! private copy read through a borrow, so it can never be returned or stored (JavaScript
//! would share it). The frontend rejects captures of locals that change.

use super::event_loop::LoopUse;
use super::spills::EMPTY_FRAME;
use super::{Emitter, Local, Loop, Rendered, Result, Scopes, invalid, returns_in_tail, visibility};
use crate::ir::{Combinator, Expr, Item, Module, Scalar, Stmt};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

const ERROR: &str = "self::__tsr_error::Error";
const ASYNC: &str = "self::__tsr_async";

/// Emitter state for promises.
#[derive(Default)]
pub(super) struct PromiseState {
    /// The code being emitted is an async block's body (`await` is valid).
    in_async: Cell<bool>,
    /// Exported functions returning promises: their public name, which runs the event loop.
    exports: HashMap<String, String>,
    /// Synchronous exports that run in the event loop inside their namespace wrapper.
    looping: HashSet<String>,
    /// The modules `import()` loads: each has a static for its instantiation.
    pub(super) imported: std::cell::RefCell<std::collections::BTreeSet<usize>>,
    /// The modules an `import()` runs: each has a static for what running it gave.
    pub(super) ran: std::cell::RefCell<std::collections::BTreeSet<usize>>,
}

/// Exported functions that return a promise get a public wrapper that runs the program to
/// completion (`__tsr_async::run`); the promise-returning function becomes private, under a
/// fresh name that every call site uses.
impl PromiseState {
    /// Whether an exported function is emitted privately behind a promise wrapper.
    pub(super) fn wraps(&self, name: &str) -> bool {
        self.exports.contains_key(name)
    }
}

/// Whether a program with asynchronous work has a synchronous export that may start some, or
/// lends the host something that may.
pub(super) fn runs_loop(module: &Module, loops: &LoopUse) -> bool {
    loops.lends_functions
        || loops.lends_generators
        || module.items.iter().any(|item| {
            matches!(item, Item::Function { name, exported: true, result, .. }
                if result.promised().is_none() && loops.functions.contains(name))
        })
}

/// Whether a synchronous export runs in the event loop: one of a program whose packages, streams
/// or `process` listeners may leave work there, or one that may start asynchronous work.
fn runs_sync(module: &Module, loops: Option<&LoopUse>, name: &str) -> bool {
    module.interop.is_some()
        || module.processevents
        || loops.is_some_and(|loops| loops.functions.contains(name))
}

/// Whether an export has the wrapper of `namespaces`, which runs the loop itself.
fn takes_namespaces(module: &Module, name: &str) -> bool {
    module
        .namespaces
        .as_ref()
        .is_some_and(|namespaces| namespaces.exports.iter().any(|export| export.name == name))
}

/// The exports with a namespace wrapper that run in the event loop.
pub(super) fn looping_namespaces(module: &Module, loops: Option<&LoopUse>) -> HashSet<String> {
    let mut names = HashSet::new();
    for item in &module.items {
        if let Item::Function {
            name,
            exported: true,
            result,
            ..
        } = item
            && result.promised().is_none()
            && takes_namespaces(module, name)
            && runs_sync(module, loops, name)
        {
            names.insert(name.clone());
        }
    }
    names
}

pub(super) fn exported_promises<'m>(
    module: &'m Module,
    loops: Option<&LoopUse>,
    emitted: &mut HashMap<&'m str, String>,
    used: &mut std::collections::HashSet<String>,
) -> PromiseState {
    let mut state = PromiseState {
        looping: looping_namespaces(module, loops),
        ..PromiseState::default()
    };
    for item in &module.items {
        if let Item::Function {
            name,
            exported: true,
            result,
            ..
        } = item
            && (result.promised().is_some()
                || runs_sync(module, loops, name) && !takes_namespaces(module, name))
        {
            let public = emitted[name.as_str()].clone();
            let mut internal = format!("__tsr_async_{public}");
            while used.contains(&internal) {
                internal.push('_');
            }
            used.insert(internal.clone());
            emitted.insert(name.as_str(), internal);
            state.exports.insert(name.clone(), public);
        }
    }
    state
}

impl Emitter<'_> {
    /// Whether an exported function returning a promise is emitted privately (and wrapped).
    pub(super) fn wrapped_export(&self, name: &str) -> bool {
        self.promises.exports.contains_key(name)
    }

    pub(super) fn function_visibility(&self, name: &str, exported: bool) -> &'static str {
        visibility(exported && !self.wrapped_export(name) && !self.namespace_export(name))
    }

    /// The statement a wrapper runs the program's module code with, before its own call.
    fn load_first(&self) -> String {
        match self.load_call() {
            Some((call, true)) => format!("    {call}?;\n"),
            Some((call, false)) => format!("    {call};\n"),
            None => String::new(),
        }
    }

    /// How the namespace wrapper of `name` makes its call: what it runs first, and the call
    /// (in the event loop when the export may start asynchronous work).
    pub(super) fn namespace_call(&self, name: &str, call: String) -> (String, String) {
        if self.promises.looping.contains(name) {
            (self.load_first(), format!("{}|| {call})", self.run_sync()))
        } else {
            (String::new(), call)
        }
    }

    /// The public wrapper of an exported function returning a promise: it runs the program
    /// until no job or timer is left and returns how the promise settled.
    pub(super) fn promise_export(
        &self,
        name: &str,
        signature: &[String],
        result: Scalar,
        arrow: &str,
    ) {
        let Some(public) = self.promises.exports.get(name) else {
            return;
        };
        let internal = &self.emitted_globals[name];
        let args = signature
            .iter()
            .map(|param| {
                let name = param.split(':').next().unwrap_or_default().trim();
                name.strip_prefix("mut ").unwrap_or(name).to_owned()
            })
            .collect::<Vec<_>>();
        let allow = if signature.iter().any(|param| param.contains("dyn FnMut")) {
            "#[allow(clippy::type_complexity)]\n"
        } else {
            ""
        };
        // An ES module's code runs in a promise job; a CommonJS module's as a task.
        let entry = self.entry();
        // The program's module code runs first, as importing the module does.
        let load = self.load_call();
        let Some(value) = result.promised() else {
            // A synchronous export that may leave work for the event loop (or of a program with
            // interop packages, which may): the loop starts when the host calls the export, and
            // runs on until the work is done.
            let body = if args.is_empty() {
                internal.clone()
            } else {
                format!("|| {internal}({})", args.join(", "))
            };
            let before = self.load_first();
            let (open, body, close) = if arrow == " -> !" {
                // A function that never returns has no value to pass on.
                let call = format!("{internal}({})", args.join(", "));
                (
                    "match ",
                    format!("|| -> ::core::convert::Infallible {{ {call} }}"),
                    " {}",
                )
            } else {
                ("", body, "")
            };
            writeln!(
                self.output.borrow_mut(),
                "\n/// Runs `{name}`, then every job and timer it leads to, as Node.js runs a program\n/// before it exits.\n{allow}pub fn {public}({}){arrow} {{\n{before}    {open}{ASYNC}::run_sync_in({ASYNC}::Entry::{entry}, {body}){close}\n}}",
                signature.join(", ")
            )
            .expect("writing to a String cannot fail");
            if public != name {
                writeln!(
                    self.output.borrow_mut(),
                    "pub use self::{public} as {name};"
                )
                .expect("writing to a String cannot fail");
            }
            return;
        };
        let fallible = self.fallible.contains(name);
        let (mut run, mut start) = match (fallible, args.is_empty()) {
            (false, true) => ("run", internal.clone()),
            (false, false) => ("run", format!("|| {internal}({})", args.join(", "))),
            (true, _) => ("run_result", format!("|| {internal}({})", args.join(", "))),
        };
        let mut before = String::new();
        let mut before_wasm = String::new();
        match &load {
            Some((call, true)) => {
                // A module that threw while loading rejects every call.
                before = format!("    {call}?;\n");
                before_wasm = format!("    let loaded = {call};\n");
                let call = format!("{internal}({})", args.join(", "));
                let call = if fallible {
                    call
                } else {
                    format!("::core::result::Result::Ok({call})")
                };
                run = "run_result";
                start = format!("|| {call}");
            }
            Some((call, false)) => {
                before = format!("    {call};\n");
                before_wasm = before.clone();
            }
            None => {}
        }
        let start_wasm = if matches!(load, Some((_, true))) {
            let call = start.strip_prefix("|| ").unwrap_or(&start);
            format!("|| {{\n        loaded?;\n        {call}\n    }}")
        } else {
            start.clone()
        };
        // On `wasm32` the event loop cannot block, so the export is a future of the result
        // (its call starts the function at once; the future is ready once its promise settles,
        // and the loop goes on driven by the host).
        writeln!(
            self.output.borrow_mut(),
            "\n/// Runs `{name}` to completion: every job and timer it leads to, as Node.js runs a\n/// program before it exits.\n#[cfg(not(target_arch = \"wasm32\"))]\n{allow}pub fn {public}({}) -> ::core::result::Result<{value}, {ERROR}> {{\n{before}    {ASYNC}::{run}_in({ASYNC}::Entry::{entry}, {start})\n}}\n\n/// Runs `{name}` to completion: every job and timer it leads to, as Node.js runs a\n/// program before it exits. On `wasm32` the loop yields to the host while it waits, so\n/// this is a future of the result, ready once the promise settles.\n#[cfg(target_arch = \"wasm32\")]\n{allow}pub fn {public}({}) -> {ASYNC}::Run<{value}> {{\n{before_wasm}    {ASYNC}::{run}_future_in({ASYNC}::Entry::{entry}, {start_wasm})\n}}",
            signature.join(", "),
            signature.join(", ")
        )
        .expect("writing to a String cannot fail");
        if public != name {
            writeln!(
                self.output.borrow_mut(),
                "pub use self::{public} as {name};"
            )
            .expect("writing to a String cannot fail");
        }
    }

    /// Promise expressions (see `Expr::Async` and the variants after it).
    pub(super) fn promise_expression(
        &self,
        expr: &Expr,
        scope: &Scopes,
        propagate: bool,
    ) -> Result<Rendered> {
        let (ty, rust) = match expr {
            Expr::Async {
                result,
                body,
                adopt,
                owns,
            } => {
                let promised = self.promise_of(*result)?;
                let (mut prelude, mut inner, opening, mut framed) =
                    self.framed_captures(body, scope, *owns, false, true)?;
                let returns = if *adopt { promised } else { *result };
                let suspending = self.enter_suspending(body, &inner);
                let text = self.body_text(body, &mut inner, returns, true, &opening);
                if self.leave_suspending(suspending) && !framed {
                    // A frame for the locals the body moves into it while it waits.
                    prelude.push(EMPTY_FRAME.to_owned());
                    framed = true;
                }
                let text = text?;
                let spawn = if *adopt { "spawn_promise" } else { "spawn" };
                // A framed async function's task traces its frame while it waits.
                let (spawn, frame) = if framed {
                    (format!("{spawn}_traced"), "__tsr_frame.share(), ")
                } else {
                    (spawn.to_owned(), "")
                };
                (
                    promised,
                    wrap(
                        &prelude,
                        format!("{ASYNC}::{spawn}({frame}async move {{\n{text}}})"),
                    ),
                )
            }
            Expr::Await { value, .. } => {
                if !self.promises.in_async.get() {
                    return invalid("await outside an async function");
                }
                let ty = if matches!(**value, Expr::Void) {
                    Scalar::Void
                } else {
                    self.expression_type(value, scope)?
                };
                let at = expr as *const Expr as usize;
                // The body's locals move into its frame while it waits (see `spills`).
                let spilled = |value: &str, wait: &str| {
                    let suspend = format!("{ASYNC}::{wait}(__tsr_p).await");
                    self.spilling(at, scope, Some(value), &suspend, "__tsr_r")
                };
                let (result, call) = match ty.promised() {
                    Some(inner) => {
                        let promise = self.expression(value, scope)?.rust;
                        (
                            inner,
                            spilled(&promise, "wait")
                                .unwrap_or_else(|| format!("{ASYNC}::wait({promise}).await")),
                        )
                    }
                    None if ty == Scalar::Void => {
                        let effect = if matches!(**value, Expr::Void) {
                            String::new()
                        } else {
                            format!("{}; ", self.expression(value, scope)?.rust)
                        };
                        let suspend = format!("{ASYNC}::wait_value(()).await");
                        let call = self
                            .spilling(at, scope, None, &suspend, "__tsr_r")
                            .map_or_else(
                                || format!("{{ {effect}{suspend} }}"),
                                |spilled| format!("{{ {effect}{spilled} }}"),
                            );
                        (ty, call)
                    }
                    None => {
                        let owned = self.owned_result(value, scope, ty)?;
                        (
                            ty,
                            spilled(&owned, "wait_value")
                                .unwrap_or_else(|| format!("{ASYNC}::wait_value({owned}).await")),
                        )
                    }
                };
                let rust = if propagate {
                    self.must_propagate(&call)?
                } else {
                    call
                };
                (result, rust)
            }
            Expr::PromiseValue { value } => {
                let ty = self.value_type(value, scope)?;
                let value = if ty == Scalar::Void {
                    "()".to_owned()
                } else {
                    self.owned_result(value, scope, ty)?
                };
                (
                    self.promise_of(ty)?,
                    format!("{ASYNC}::Promise::<{ty}>::direct({value})"),
                )
            }
            Expr::PromiseDirect { value, take } => {
                let Some(inner) = self.expression_type(value, scope)?.promised() else {
                    return invalid("expected a promise for what a function returned");
                };
                let (receiver, _) = self.receiver(value, scope)?;
                if *take {
                    (inner, format!("{receiver}.returned_value()"))
                } else {
                    (Scalar::Bool, format!("{receiver}.is_direct()"))
                }
            }
            Expr::DynamicImport {
                module,
                graph,
                loaded,
                height,
                runs,
                value,
            } => {
                let (ty, value) = match value {
                    Some(value) => {
                        let ty = self.value_type(value, scope)?;
                        (ty, self.owned_result(value, scope, ty)?)
                    }
                    None => (Scalar::Void, "()".to_owned()),
                };
                let mut imported = self.promises.imported.borrow_mut();
                imported.insert(*module);
                imported.extend(graph);
                let graph: Vec<_> = graph
                    .iter()
                    .map(|module| format!("&__TSR_IMPORT_{module}"))
                    .collect();
                let graph = graph.join(", ");
                let mut ran = self.promises.ran.borrow_mut();
                let runs: Vec<_> = runs
                    .iter()
                    .map(|entry| {
                        ran.insert(entry.module);
                        let run = &self.emitted_globals[entry.run.as_str()];
                        let run = if self.fallible.contains(entry.run.as_str()) {
                            format!("self::{run}")
                        } else {
                            format!("|| {{ self::{run}(); ::core::result::Result::Ok(()) }}")
                        };
                        format!(
                            "(&__TSR_RAN_{}, ({run}) as {ASYNC}::ImportRun)",
                            entry.module
                        )
                    })
                    .collect();
                let runs = runs.join(", ");
                (
                    self.promise_of(ty)?,
                    format!(
                        "{ASYNC}::import(&__TSR_IMPORT_{module}, ::std::vec![{graph}], {loaded}, {height}, ::std::vec![{runs}], move || {value})"
                    ),
                )
            }
            Expr::ImportMissing { ty, message, url } => {
                let Some(value) = ty.promised() else {
                    return invalid("a missing import needs a promise type");
                };
                let units = |text: &str| {
                    let units: Vec<String> =
                        text.encode_utf16().map(|unit| unit.to_string()).collect();
                    format!("::std::vec![{}]", units.join(", "))
                };
                (
                    *ty,
                    format!(
                        "{ASYNC}::import_missing::<{value}>(self::__tsr_error::Error::system(\"Error\", {}, \"ERR_MODULE_NOT_FOUND\", true, ::std::vec![(\"code\", self::__tsr_error::Property::Text(\"ERR_MODULE_NOT_FOUND\".encode_utf16().collect())), (\"url\", self::__tsr_error::Property::Text({}))]))",
                        units(message),
                        units(url)
                    ),
                )
            }
            Expr::ResolverOf { value } => {
                let Some(inner) = self.expression_type(value, scope)?.promised() else {
                    return invalid("expected a promise for its resolving functions");
                };
                let (receiver, _) = self.receiver(value, scope)?;
                (Scalar::resolver(inner), format!("{receiver}.resolver()"))
            }
            Expr::PromiseOf { value } => {
                let ty = if matches!(**value, Expr::Void) {
                    Scalar::Void
                } else {
                    self.expression_type(value, scope)?
                };
                if ty.promised().is_some() {
                    (ty, self.expression(value, scope)?.rust)
                } else if ty == Scalar::Void {
                    (
                        self.promise_of(ty)?,
                        self.after_void(value, scope, format!("{ASYNC}::Promise::resolved(())"))?,
                    )
                } else {
                    let value = match &**value {
                        // The code after the call may read the string again.
                        Expr::Variable { .. } if ty == Scalar::Text => {
                            self.expression(value, scope)?.expect(ty, "promise value")?
                        }
                        _ => self.owned_result(value, scope, ty)?,
                    };
                    (
                        self.promise_of(ty)?,
                        format!("{ASYNC}::Promise::<{ty}>::resolved({value})"),
                    )
                }
            }
            Expr::PromiseReject { ty, error } => {
                let Some(value) = ty.promised() else {
                    return invalid("Promise.reject needs a promise type");
                };
                let error = self.error_value(error, scope)?;
                (
                    *ty,
                    format!("{ASYNC}::Promise::<{value}>::rejected({error})"),
                )
            }
            Expr::NewError { .. }
            | Expr::CaughtError { .. }
            | Expr::ErrorObject { .. }
            | Expr::PrimitiveReason { .. } => (Scalar::error(), self.error_value(expr, scope)?),
            Expr::PromiseNew { ty, .. } => (*ty, self.promise_new(expr, scope)?),
            Expr::Settle {
                name,
                reject,
                value,
            } => {
                let Some(local) = scope.get(name) else {
                    return invalid(format!("unknown resolving function {name}"));
                };
                let Some(promised) = local.ty.resolved_by() else {
                    return invalid(format!("{name} is not a resolving function"));
                };
                let resolver = self.emitted_name(name, scope);
                let call = match (reject, value) {
                    (true, Some(value)) => {
                        format!("{resolver}.reject({})", self.error_value(value, scope)?)
                    }
                    (true, None) => return invalid("reject needs an error"),
                    (false, None) if promised == Scalar::Void => {
                        format!("{resolver}.resolve(())")
                    }
                    (false, None) => return invalid("resolve needs a value"),
                    (false, Some(value)) => {
                        let ty = self.expression_type(value, scope)?;
                        if ty.promised() == Some(promised) {
                            format!(
                                "{resolver}.resolve_promise({})",
                                self.expression(value, scope)?.rust
                            )
                        } else if ty != promised {
                            return invalid(format!("resolve of {promised} with {ty}"));
                        } else if ty == Scalar::Void {
                            self.after_void(value, scope, format!("{resolver}.resolve(())"))?
                        } else {
                            format!(
                                "{resolver}.resolve({})",
                                self.owned_result(value, scope, ty)?
                            )
                        }
                    }
                };
                (Scalar::Void, call)
            }
            Expr::PromiseTry { callback, args } => {
                let Expr::Detached { result, .. } = &**callback else {
                    return invalid("Promise.try needs a callback");
                };
                let mut types = Vec::new();
                let mut values = Vec::new();
                for arg in args {
                    let ty = self.expression_type(arg, scope)?;
                    types.push(ty);
                    values.push(self.owned_result(arg, scope, ty)?);
                }
                let body = self.detached(callback, scope, &types, *result)?;
                let call = self.fresh_local_name("__tsr_try", scope);
                let (ty, method) = if result.promised().is_some() {
                    (*result, "attempt_promise")
                } else {
                    (self.promise_of(*result)?, "attempt")
                };
                (
                    ty,
                    format!(
                        "{{ let {call} = {body}; {ASYNC}::Promise::{method}({call}({})) }}",
                        values.join(", ")
                    ),
                )
            }
            Expr::PromiseThen {
                ty,
                input,
                fulfilled,
                rejected,
                view,
                seen,
                once,
            } => {
                let input_ty = self.expression_type(input, scope)?;
                let (Some(value), Some(result)) = (input_ty.promised(), ty.promised()) else {
                    return invalid("then needs promises");
                };
                if *view || *seen {
                    let (Some(map), None) = (fulfilled, rejected) else {
                        return invalid("a promise view converts its value only");
                    };
                    let map = self.detached(map, scope, &[value], result)?;
                    let promise = self.expression(input, scope)?.rust;
                    return Ok(Rendered {
                        ty: *ty,
                        rust: format!(
                            "{ASYNC}::Promise::{}({promise}, {map})",
                            match (seen, once) {
                                (true, true) => "seen_once_as",
                                (true, false) => "seen_as",
                                _ => "adopting",
                            }
                        ),
                    });
                }
                // Callbacks returning promises: values are returned as `Promise::direct`.
                let returns = [fulfilled, rejected]
                    .into_iter()
                    .flatten()
                    .find_map(|callback| match &**callback {
                        Expr::Detached { result, .. } => Some(*result),
                        _ => None,
                    })
                    .unwrap_or(result);
                let adopting = returns == *ty;
                if !adopting && returns != result {
                    return invalid("then callbacks return the derived promise's value");
                }
                let mut framed = false;
                let on_fulfilled = match fulfilled {
                    Some(callback) => {
                        let (text, frame) =
                            self.detached_framed(callback, scope, &[value], returns, true)?;
                        framed |= frame;
                        (text, frame)
                    }
                    None if value != result => {
                        return invalid("a missing fulfillment callback passes the value on");
                    }
                    None if adopting => (
                        format!(
                            "|value| ::core::result::Result::Ok({ASYNC}::Promise::direct(value))"
                        ),
                        false,
                    ),
                    None => ("::core::result::Result::Ok".to_owned(), false),
                };
                let on_rejected = match rejected {
                    Some(callback) => {
                        let (text, frame) = self.detached_framed(
                            callback,
                            scope,
                            &[Scalar::error()],
                            returns,
                            true,
                        )?;
                        framed |= frame;
                        (text, frame)
                    }
                    None => ("::core::result::Result::Err".to_owned(), false),
                };
                let (receiver, _) = self.receiver(input, scope)?;
                let method = if adopting { "then_promise" } else { "then" };
                // Callbacks holding frames: the pending promise traces them.
                let call = if framed {
                    let pair = |(text, frame): (String, bool)| {
                        if frame {
                            text
                        } else {
                            format!("(::core::option::Option::None, {text})")
                        }
                    };
                    format!(
                        "{receiver}.{method}_traced({}, {})",
                        pair(on_fulfilled),
                        pair(on_rejected)
                    )
                } else {
                    format!("{receiver}.{method}({}, {})", on_fulfilled.0, on_rejected.0)
                };
                (*ty, call)
            }
            Expr::PromiseFinally { input, callback } => {
                let ty = self.expression_type(input, scope)?;
                if ty.promised().is_none() {
                    return invalid("finally needs a promise");
                }
                let Expr::Detached { result, .. } = &**callback else {
                    return invalid("finally needs a callback");
                };
                let method = if result.promised().is_some() {
                    "finally"
                } else {
                    "finally_value"
                };
                let (callback, framed) =
                    self.detached_framed(callback, scope, &[], *result, true)?;
                let (receiver, _) = self.receiver(input, scope)?;
                let method = if framed {
                    format!("{method}_traced")
                } else {
                    method.to_owned()
                };
                (ty, format!("{receiver}.{method}({callback})"))
            }
            Expr::PromiseCombine {
                op,
                ty,
                input,
                handle,
            } => {
                let input_ty = self.expression_type(input, scope)?;
                let Some(element) = input_ty.element() else {
                    return invalid("promise combinators take an array");
                };
                let value = element.promised().unwrap_or(element);
                let fresh = super::is_fresh(input);
                let items = if fresh {
                    self.expression(input, scope)?.rust
                } else {
                    self.array_view(input, scope)?
                };
                let items = match (element.promised().is_some(), fresh) {
                    (true, true) => items,
                    (true, false) => format!("{items}.to_vec()"),
                    (false, true) => format!(
                        "{items}.into_iter().map({ASYNC}::Promise::resolved).collect::<::std::vec::Vec<_>>()"
                    ),
                    (false, false) => format!(
                        "{items}.iter().cloned().map({ASYNC}::Promise::resolved).collect::<::std::vec::Vec<_>>()"
                    ),
                };
                let call = match op {
                    _ if handle.is_some() => self.combined_handle(
                        *op,
                        handle.as_deref().unwrap_or_default(),
                        value,
                        &items,
                    )?,
                    // Promise<void> resolves to (). In an array that same Rust
                    // value is a storable undefined (unit), never a void slot.
                    Combinator::All
                        if ty.promised().and_then(Scalar::element)
                            == Some(if value == Scalar::Void {
                                Scalar::unit()
                            } else {
                                value
                            }) =>
                    {
                        let element = if value == Scalar::Void {
                            Scalar::unit()
                        } else {
                            value
                        };
                        match self.gathered_hook(&[element], true) {
                            Some(hook) => format!("{ASYNC}::all_traced({items}, {hook})"),
                            None => format!("{ASYNC}::all({items})"),
                        }
                    }
                    Combinator::AllSettled => {
                        let Some(record) = ty.promised().and_then(Scalar::element) else {
                            return invalid("Promise.allSettled needs an array result");
                        };
                        let map = self.settled_mapper(record, value)?;
                        match self.gathered_hook(&[record], true) {
                            Some(hook) => {
                                format!("{ASYNC}::all_settled_traced({items}, {map}, {hook})")
                            }
                            None => format!("{ASYNC}::all_settled({items}, {map})"),
                        }
                    }
                    Combinator::Race if ty.promised() == Some(value) => {
                        format!("{ASYNC}::race({items})")
                    }
                    Combinator::Any if ty.promised() == Some(value) => {
                        format!("{ASYNC}::any({items})")
                    }
                    _ => return invalid("promise combinator result type"),
                };
                (*ty, call)
            }
            Expr::PromiseAllTuple { ty, items, settled } => {
                (*ty, self.all_tuple(*ty, items, *settled, scope)?)
            }
            Expr::Detached { .. } => return invalid("a callback outside a promise operation"),
            Expr::QueueMicrotask {
                callback,
                tick,
                args,
            } => {
                if !tick && !args.is_empty() {
                    return invalid("queueMicrotask takes no callback arguments");
                }
                let callback = self.scheduled(callback, args, scope)?;
                let name = if *tick {
                    "next_tick"
                } else {
                    "queue_microtask"
                };
                (Scalar::Void, format!("{ASYNC}::{name}({callback})"))
            }
            Expr::SetTimeout {
                callback,
                immediate: true,
                args,
                ..
            } => {
                let callback = self.scheduled(callback, args, scope)?;
                (
                    Scalar::F64,
                    format!("{ASYNC}::set_immediate_callback({callback})"),
                )
            }
            Expr::SetTimeout {
                callback,
                delay,
                repeat,
                refreshable,
                args,
                ..
            } => {
                let delay = self
                    .expression(delay, scope)?
                    .expect(Scalar::F64, "timer delay")?;
                let callback = self.scheduled(callback, args, scope)?;
                let function = if *repeat {
                    "set_interval"
                } else if *refreshable {
                    "set_refreshable_timeout"
                } else {
                    "set_timeout"
                };
                (
                    Scalar::F64,
                    format!("{ASYNC}::{function}({delay}, {callback})"),
                )
            }
            _ => return invalid("expected a promise expression"),
        };
        Ok(Rendered { ty, rust })
    }

    /// Evaluate callback arguments once, in order, before scheduling. Each interval
    /// invocation receives a clone of the closure with those same arguments.
    fn scheduled(&self, callback: &Expr, args: &[Expr], scope: &Scopes) -> Result<String> {
        if args.is_empty() {
            return self.detached(callback, scope, &[], Scalar::Void);
        }
        let mut types = Vec::new();
        let mut values = Vec::new();
        let mut passed = Vec::new();
        let tuple = self.fresh_local_name("__tsr_job_args", scope);
        let call = self.fresh_local_name("__tsr_job_callback", scope);
        for (index, arg) in args.iter().enumerate() {
            let ty = self.expression_type(arg, scope)?;
            types.push(ty);
            values.push(self.owned_result(arg, scope, ty)?);
            passed.push(format!("{tuple}.{index}"));
        }
        let callback = self.detached(callback, scope, &types, Scalar::Void)?;
        Ok(format!(
            "{{ let {call} = {callback}; let {tuple} = ({},); move || {call}({}) }}",
            values.join(", "),
            passed.join(", ")
        ))
    }

    fn after_void(&self, value: &Expr, scope: &Scopes, call: String) -> Result<String> {
        // A read of a void local (`resolve(value)` of a `Promise<void>`) has no effect.
        if matches!(value, Expr::Void | Expr::Variable { .. }) {
            return Ok(call);
        }
        let effect = self.expression(value, scope)?.rust;
        Ok(format!("{{ {effect}; {call} }}"))
    }

    /// The type of a value a promise operation takes: `Void` for the missing value.
    fn value_type(&self, value: &Expr, scope: &Scopes) -> Result<Scalar> {
        if matches!(value, Expr::Void) {
            return Ok(Scalar::Void);
        }
        let ty = self.expression_type(value, scope)?;
        if ty == Scalar::Void {
            return invalid("a promise of nothing takes no value");
        }
        Ok(ty)
    }

    fn promise_of(&self, value: Scalar) -> Result<Scalar> {
        Scalar::promise(value).map_or_else(|| invalid(format!("no promise of {value}")), Ok)
    }

    /// A value a promise takes: fresh, an owned local (moved) or a copy.
    fn owned_result(&self, value: &Expr, scope: &Scopes, ty: Scalar) -> Result<String> {
        self.return_value(value, scope, ty)
    }

    /// A thrown value or promise rejection reason.
    pub(super) fn error_value(&self, expr: &Expr, scope: &Scopes) -> Result<String> {
        match expr {
            Expr::PrimitiveReason { value, null } => {
                let primitive = "self::__tsr_error::Primitive";
                if matches!(**value, Expr::Void) {
                    let (kind, text) = if *null {
                        ("Null", "null")
                    } else {
                        ("Undefined", "undefined")
                    };
                    return Ok(format!(
                        "{ERROR}::primitive({primitive}::{kind}, {text:?}.encode_utf16().collect())"
                    ));
                }
                let Rendered { ty, rust } = self.expression(value, scope)?;
                let name = self.fresh_local_name("__tsr_primitive", scope);
                match ty {
                    ty if ty == Scalar::dynamic() => {
                        Ok(format!("self::__tsr_dyn::into_reason({rust})"))
                    }
                    Scalar::Text => Ok(format!("{ERROR}::primitive({primitive}::String, {rust})")),
                    Scalar::F64 => {
                        self.require_helpers(&["number_text"]);
                        let module = self.int_module();
                        Ok(format!(
                            "{{ let {name} = {rust}; {ERROR}::primitive({primitive}::Number({name}), self::{module}::number_text({name})) }}"
                        ))
                    }
                    Scalar::Bool => Ok(format!(
                        "{{ let {name} = {rust}; {ERROR}::primitive({primitive}::Boolean({name}), (if {name} {{ \"true\" }} else {{ \"false\" }}).encode_utf16().collect()) }}"
                    )),
                    ty if ty == Scalar::symbol() => Ok(format!(
                        "{{ let {name} = {rust}; {ERROR}::primitive({primitive}::Symbol({name}.id()), {name}.text()) }}"
                    )),
                    ty if ty == Scalar::bigint() => Ok(format!(
                        "{ERROR}::primitive({primitive}::BigInt, self::__tsr_bigint::to_text(&({rust}), 10.0))"
                    )),
                    _ => invalid(format!("unsupported rejection reason {ty}")),
                }
            }
            Expr::NewError {
                name,
                message,
                dom_name,
                cause,
                errors,
                omitted,
            } => {
                const ERRORS: [&str; 8] = [
                    "Error",
                    "TypeError",
                    "RangeError",
                    "SyntaxError",
                    "ReferenceError",
                    "EvalError",
                    "URIError",
                    "AggregateError",
                ];
                let message = self
                    .expression(message, scope)?
                    .expect(Scalar::Text, "error message")?;
                if let Some(dom_name) = dom_name {
                    let dom_name = self
                        .expression(dom_name, scope)?
                        .expect(Scalar::Text, "DOMException name")?;
                    return Ok(format!(
                        "{{ let __tsr_msg = {message}; let __tsr_name = {dom_name}; {ERROR}::dom_exception_text(__tsr_name, __tsr_msg) }}"
                    ));
                }
                let mut built = if name == "SuppressedError" {
                    // `new SuppressedError(error, suppressed, message)`: `errors` holds both.
                    let Some(array) = Scalar::array(Scalar::error()) else {
                        return invalid("error array type unavailable");
                    };
                    let Some(errs) = errors else {
                        return invalid("SuppressedError needs its error and suppressed values");
                    };
                    let errs = self
                        .expression(errs, scope)?
                        .expect(array, "SuppressedError errors")?;
                    format!(
                        "{{ let mut __tsr_errs = {errs}.into_iter(); let __tsr_msg = {message}; let __tsr_error = __tsr_errs.next().expect(\"SuppressedError error\"); let __tsr_suppressed = __tsr_errs.next().expect(\"SuppressedError suppressed\"); {ERROR}::suppressed(__tsr_error, __tsr_suppressed, __tsr_msg) }}"
                    )
                } else if name == "AggregateError" {
                    let errs = match errors {
                        Some(errs) => {
                            let Some(array) = Scalar::array(Scalar::error()) else {
                                return invalid("error array type unavailable");
                            };
                            self.expression(errs, scope)?
                                .expect(array, "AggregateError errors")?
                        }
                        None => "::std::vec::Vec::new()".to_string(),
                    };
                    format!(
                        "{{ let __tsr_errs = {errs}; let __tsr_msg = {message}; {ERROR}::aggregate(__tsr_errs, __tsr_msg) }}"
                    )
                } else {
                    // `Coded:ERR_INVALID_STATE:TypeError`: one of Node.js's internal errors (the
                    // streams runtime's, see src/streams-runtime.ts); `PlainCoded:` one whose
                    // string does not show its code.
                    let (plain, coded) = match name.strip_prefix("PlainCoded:") {
                        Some(rest) => (true, rest.split_once(':')),
                        None => (
                            false,
                            name.strip_prefix("Coded:")
                                .and_then(|rest| rest.split_once(':')),
                        ),
                    };
                    if let Some((code, name)) = coded {
                        let valid = ERRORS.contains(&name)
                            && !code.is_empty()
                            && code
                                .bytes()
                                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_');
                        if !valid {
                            return invalid(format!("unsupported coded error {code} {name}"));
                        }
                        let constructor = if plain { "coded_plain" } else { "coded" };
                        return Ok(format!(
                            "{ERROR}::{constructor}({name:?}, {code:?}, {message})"
                        ));
                    }
                    // `new DOMException(message, name)` names any error (see src/host.mjs).
                    let (constructor, name) = match name.strip_prefix("DOMException:") {
                        Some(name) => ("dom_exception", name),
                        None if ERRORS.contains(&name.as_str()) => ("new", name.as_str()),
                        None => return invalid(format!("unsupported error constructor {name}")),
                    };
                    format!("{ERROR}::{constructor}({name:?}, {message})")
                };
                if let Some(cause) = cause {
                    if let Ok(rendered) = self.expression(cause, scope)
                        && Some(rendered.ty) == Scalar::optional(Scalar::error())
                    {
                        built = format!(
                            "{{ let __tsr_err = {built}; match {} {{ ::core::option::Option::Some(__tsr_cause) => __tsr_err.with_cause(__tsr_cause), ::core::option::Option::None => __tsr_err }} }}",
                            rendered.rust
                        );
                    } else {
                        let cause = self.error_value(cause, scope)?;
                        built = format!(
                            "{{ let __tsr_err = {built}; let __tsr_cause = {cause}; __tsr_err.with_cause(__tsr_cause) }}"
                        );
                    }
                }
                if *omitted {
                    built = format!("{built}.without_message()");
                }
                Ok(built)
            }
            Expr::CaughtError { name } => match scope.emitted(name) {
                Some(emitted) if self.caught.borrow().contains(emitted) => {
                    Ok(format!("{emitted}.clone()"))
                }
                _ => invalid(format!("{name:?} is not a caught error")),
            },
            Expr::ErrorObject {
                value,
                inspect,
                label,
            } => self.error_object(value, inspect.as_deref(), label.as_deref(), scope),
            _ => self
                .expression(expr, scope)?
                .expect(Scalar::error(), "rejection reason"),
        }
    }

    /// What a body that runs later captures: copies made before it (the prelude), the scope
    /// it sees them in, and the borrows that open it. With `owns`, it is a whole function's
    /// body and moves the parameters in instead of copying them. With `copy_bytes` (a
    /// generator's body, which the frontend checks), borrowed bytes are copied too.
    pub(super) fn captures(
        &self,
        body: &[Stmt],
        scope: &Scopes,
        owns: bool,
        copy_bytes: bool,
    ) -> Result<(Vec<String>, Scopes, Vec<String>)> {
        let (prelude, inner, opening, _) =
            self.framed_captures(body, scope, owns, copy_bytes, false)?;
        Ok((prelude, inner, opening))
    }

    /// `captures` of a body that suspends (a promise callback, an async function's or a
    /// generator's body), with `framed`: the captured values that can hold objects on a cycle
    /// through a suspended computation go in a frame (`__tsr_frame`, made last in the prelude)
    /// that the body reads through a borrow, so the collector can trace them through what holds
    /// the body. Returns whether there is a frame.
    pub(super) fn framed_captures(
        &self,
        body: &[Stmt],
        scope: &Scopes,
        owns: bool,
        copy_bytes: bool,
        framed: bool,
    ) -> Result<(Vec<String>, Scopes, Vec<String>, bool)> {
        let mut frame_values = Vec::new();
        let mut frame_trace = Vec::new();
        let mut used = crate::effects::used_names(body)
            .into_iter()
            .filter(|name| scope.get(name).is_some())
            .collect::<Vec<_>>();
        used.sort_unstable();
        let mut inner = scope.clone();
        inner.enter();
        let mut prelude = Vec::new();
        let mut opening = Vec::new();
        for name in used {
            let local = scope.get(name).expect("a captured local");
            let emitted = scope.emitted(name).expect("a captured local").to_owned();
            // A catch in another function can have the same emitted name.
            // Only catch placeholders and error parameters carry a reason here.
            if (local.ty == Scalar::Void || local.ty == Scalar::error())
                && self.caught.borrow().contains(&emitted)
            {
                prelude.push(format!("let {emitted} = {emitted}.clone();"));
                continue;
            }
            if local.ty.has_function() {
                return invalid(format!(
                    "an async function or promise callback cannot capture the function value {name}"
                ));
            }
            if copy_bytes && matches!(local.ty, Scalar::Bytes | Scalar::DataView) {
                // A private copy, read through a borrow as the original was.
                let own = owned_copy_name(&emitted);
                prelude.push(format!("let {own} = {emitted}.to_vec();"));
                opening.push(format!("let {emitted}: &[::core::primitive::u8] = &{own};"));
                continue;
            }
            if matches!(local.ty, Scalar::Bytes | Scalar::DataView) || local.ty.lent().is_some() {
                return invalid(format!(
                    "an async function or promise callback cannot capture the borrowed bytes {name}"
                ));
            }
            if owns && local.mutable {
                return invalid(format!(
                    "an async function cannot change the parameter {name} in place"
                ));
            }
            if !local.ty.is_owned() {
                // Copied into the `move` block.
                continue;
            }
            let position = frame_values.len();
            if framed
                && let Some(lines) = self.frame_trace(local.ty, &format!("__tsr_frame.{position}"))
            {
                frame_values.push(if local.borrowed {
                    format!("{emitted}.to_owned()")
                } else {
                    format!("{emitted}.clone()")
                });
                frame_trace.extend(lines);
                opening.push(format!("let {emitted} = &__tsr_frame.get().{position};"));
                inner.bind(
                    name,
                    Local {
                        ty: local.ty,
                        mutable: false,
                        borrowed: true,
                    },
                    emitted,
                )?;
                continue;
            }
            if local.ty.is_collection() || local.borrowed {
                // A private copy, read through a borrow as the original was.
                let copy = if local.borrowed {
                    format!("{emitted}.to_owned()")
                } else {
                    format!("{emitted}.clone()")
                };
                let own = owned_copy_name(&emitted);
                prelude.push(format!("let {own} = {copy};"));
                opening.push(format!("let {emitted} = &{own};"));
                inner.bind(
                    name,
                    Local {
                        ty: local.ty,
                        mutable: false,
                        borrowed: true,
                    },
                    emitted,
                )?;
            } else if !owns {
                prelude.push(format!("let {emitted} = {emitted}.clone();"));
            }
        }
        let has_frame = !frame_values.is_empty();
        if has_frame {
            // Each trace on its own line: `} if let` on one line reads to Clippy as a missing
            // `else` (`possible_missing_else`).
            let body: String = frame_trace.iter().map(|line| format!("\n{line}")).collect();
            prelude.push(format!(
                "let __tsr_frame = self::__tsr_object::Frame::new(({},), |__tsr_frame, __tsr_tracer| {{{body}\n}});",
                frame_values.join(", ")
            ));
        }
        Ok((prelude, inner, opening, has_frame))
    }

    /// The statements of a body that runs on its own: an async block's, a callback's or an
    /// executor's. It returns `Result<returns, Error>`: a `throw` or failing call leaves it.
    pub(super) fn body_text(
        &self,
        body: &[Stmt],
        inner: &mut Scopes,
        returns: Scalar,
        in_async: bool,
        opening: &[String],
    ) -> Result<String> {
        let saved_output = self.output.replace(String::new());
        let saved_callbacks = self.callbacks.replace(Vec::new());
        let saved_frames = self.frames.replace(Vec::new());
        let saved_fallible = self.current_fallible.replace(true);
        let saved_async = self.promises.in_async.replace(in_async);
        self.captured
            .borrow_mut()
            .push(std::collections::HashSet::new());
        let outcome = (|| {
            for line in opening {
                self.line(1, line);
            }
            let leaves = self.leaves(body);
            let fallthrough = match returns.promised() {
                Some(Scalar::Void) => Some(format!(
                    "::core::result::Result::Ok({ASYNC}::Promise::direct(()))"
                )),
                Some(value) if value.defined().is_some() => Some(format!(
                    "::core::result::Result::Ok({ASYNC}::Promise::direct(::core::option::Option::None))"
                )),
                Some(_) => None,
                None if returns == Scalar::Void => Some("::core::result::Result::Ok(())".into()),
                None if returns.defined().is_some() => {
                    Some("::core::result::Result::Ok(::core::option::Option::None)".into())
                }
                None => None,
            };
            if !leaves && fallthrough.is_none() {
                return invalid("missing guaranteed return in an async function or callback");
            }
            if leaves
                && returns_in_tail(body)
                && (returns != Scalar::Void
                    || matches!(body.last(), Some(Stmt::Throw { .. } | Stmt::Rethrow { .. })))
            {
                self.tail(body, inner, returns, 1)?;
            } else {
                self.statements(body, inner, returns, 1, Loop::Outside)?;
                if !leaves && let Some(fallthrough) = fallthrough {
                    self.line(1, &fallthrough);
                }
            }
            Ok(())
        })();
        self.captured.borrow_mut().pop();
        self.promises.in_async.set(saved_async);
        self.current_fallible.set(saved_fallible);
        self.callbacks.replace(saved_callbacks);
        self.frames.replace(saved_frames);
        let text = self.output.replace(saved_output);
        outcome?;
        Ok(text)
    }

    /// A callback that runs later: `move |params| -> Result<returns, Error> { .. }`, owning
    /// copies of what it captures. A rejection callback's parameter is a caught error.
    pub(super) fn detached(
        &self,
        callback: &Expr,
        scope: &Scopes,
        params: &[Scalar],
        returns: Scalar,
    ) -> Result<String> {
        Ok(self
            .detached_framed(callback, scope, params, returns, false)?
            .0)
    }

    /// `detached` of a callback a pending promise holds, with `framed`: when it captures values
    /// in a frame (see `framed_captures`), it is `(Some(frame), callback)`, and the bool is
    /// true; the promise traces the frame.
    fn detached_framed(
        &self,
        callback: &Expr,
        scope: &Scopes,
        params: &[Scalar],
        returns: Scalar,
        framed: bool,
    ) -> Result<(String, bool)> {
        let Expr::Detached {
            params: declared,
            result,
            body,
        } = callback
        else {
            return invalid("expected a callback");
        };
        if *result != returns || declared.len() > params.len() {
            return invalid("callback does not match its use");
        }
        let (prelude, mut inner, opening, has_frame) =
            self.framed_captures(body, scope, false, false, framed)?;
        let used = crate::effects::used_names(body);
        let mut signature = Vec::with_capacity(params.len());
        for (index, ty) in params.iter().enumerate() {
            let rust = if *ty == Scalar::error() {
                ERROR.to_owned()
            } else {
                ty.to_string()
            };
            let Some(param) = declared.get(index) else {
                signature.push(format!("_: {rust}"));
                continue;
            };
            if param.ty != *ty {
                return invalid("callback parameter type does not match");
            }
            self.bind_local(
                &mut inner,
                &param.name,
                Local {
                    ty: if *ty == Scalar::error() {
                        Scalar::Void
                    } else {
                        *ty
                    },
                    mutable: false,
                    borrowed: false,
                },
            )?;
            let emitted = self.emitted_name(&param.name, &inner).to_owned();
            if *ty == Scalar::error() {
                self.caught.borrow_mut().insert(emitted.clone());
            }
            let name = if used.contains(param.name.as_str()) {
                emitted
            } else {
                "_".to_owned()
            };
            signature.push(format!("{name}: {rust}"));
        }
        let text = self.body_text(body, &mut inner, returns, false, &opening)?;
        let returns = if returns == Scalar::error() {
            ERROR.to_owned()
        } else {
            returns.to_string()
        };
        let closure = format!(
            "move |{}| -> ::core::result::Result<{returns}, {ERROR}> {{\n{text}}}",
            signature.join(", ")
        );
        let closure = if has_frame {
            format!("(::core::option::Option::Some(__tsr_frame.weak()), {closure})")
        } else {
            closure
        };
        Ok((wrap(&prelude, closure), has_frame))
    }

    /// `new Promise((resolve, reject) => { body })`: the executor runs at once; a throw in it
    /// rejects the promise (unless it was already resolved).
    fn promise_new(&self, expr: &Expr, scope: &Scopes) -> Result<String> {
        let Expr::PromiseNew {
            ty,
            thenable,
            getter,
            plain,
            resolve,
            reject,
            body,
        } = expr
        else {
            unreachable!()
        };
        let Some(value) = ty.promised() else {
            return invalid("new Promise needs a promise type");
        };
        let resolver_ty = Scalar::resolver(value);
        let used = crate::effects::used_names(body);
        let (prelude, mut inner, opening) = if thenable.is_some() {
            self.captures(body, scope, false, false)?
        } else {
            let mut inner = scope.clone();
            inner.enter();
            (Vec::new(), inner, Vec::new())
        };
        let promise = self.fresh_local_name("__tsr_promise", scope);
        let mut body = body.as_slice();
        let mut lookup = String::new();
        if *getter {
            let ty_of_promise = value;
            let [
                Stmt::Let {
                    name,
                    ty,
                    value,
                    mutable: false,
                    ..
                },
                rest @ ..,
            ] = body
            else {
                return invalid("then getter needs a function binding");
            };
            let callable = if plain.is_some() {
                ty.defined()
            } else {
                Some(*ty)
            };
            let Some(callable) = callable.filter(|ty| ty.func_signature().is_some()) else {
                return invalid(
                    "then getter must return an owned function or an optional function",
                );
            };
            if thenable.is_none() {
                return invalid("then getter must return an owned function");
            }
            // Getter failures reject the promise, even inside an enclosing
            // try/catch. Its labels cannot be reached from the lookup closure.
            let frames = self.frames.take();
            let callbacks = self.callbacks.take();
            let fallible = self.current_fallible.replace(true);
            let read = self.owned_value(value, &inner);
            self.current_fallible.set(fallible);
            self.callbacks.replace(callbacks);
            self.frames.replace(frames);
            let read = read?.expect(*ty, "then getter")?;
            self.bind_local(
                &mut inner,
                name,
                Local {
                    ty: callable,
                    mutable: false,
                    borrowed: false,
                },
            )?;
            let emitted = self.emitted_name(name, &inner);
            lookup = if let Some(plain) = plain {
                let receiver = self
                    .owned_value(plain, &inner)?
                    .expect(ty_of_promise, "plain then receiver")?;
                format!(
                    "let {emitted} = {read}; let Some({emitted}) = {emitted} else {{ return Ok({ASYNC}::Then::Value({receiver})); }};"
                )
            } else {
                format!("let {emitted} = {read};")
            };
            body = rest;
        } else if plain.is_some() {
            return invalid("a plain receiver requires a then getter");
        }
        let fallback = self.fresh_local_name("__tsr_resolver", scope);
        let mut lines = Vec::new();
        let mut names = Vec::new();
        for name in [resolve, reject].into_iter().flatten() {
            self.bind_local(
                &mut inner,
                name,
                Local {
                    ty: resolver_ty,
                    mutable: false,
                    borrowed: false,
                },
            )?;
            if used.contains(name.as_str()) {
                names.push(self.emitted_name(name, &inner).to_owned());
            }
        }
        if thenable.is_none() {
            lines.push(format!(
                "let ({promise}, {fallback}) = {ASYNC}::Promise::<{value}>::with_resolvers();"
            ));
        }
        for name in &names {
            lines.push(format!("let {name} = {fallback}.clone();"));
        }
        let text = self.body_text(body, &mut inner, Scalar::Void, false, &opening)?;
        let outcome = self.fresh_local_name("__tsr_executor", scope);
        lines.push(format!(
            "#[allow(clippy::redundant_closure_call)]\nlet {outcome}: ::core::result::Result<(), {ERROR}> = (|| -> ::core::result::Result<(), {ERROR}> {{\n{text}}})();"
        ));
        lines.push(format!(
            "if let ::core::result::Result::Err(__tsr_error) = {outcome} {{ {fallback}.reject(__tsr_error); }}"
        ));
        if let Some(defer) = thenable {
            if *getter {
                return Ok(format!(
                    "{{\n{}\n{ASYNC}::Promise::<{value}>::then_getter({defer}, move || {{ {lookup} ::core::result::Result::Ok({ASYNC}::Then::Method(move |{fallback}: {ASYNC}::Resolver<{value}>| {{\n{}\n}})) }})\n}}",
                    prelude.join("\n"),
                    lines.join("\n")
                ));
            }
            return Ok(format!(
                "{{\n{}\n{ASYNC}::Promise::<{value}>::thenable({defer}, move |{fallback}| {{\n{}\n}})\n}}",
                prelude.join("\n"),
                lines.join("\n")
            ));
        }
        Ok(format!("{{\n{}\n{promise}\n}}", lines.join("\n")))
    }

    fn settled_mapper(&self, record: Scalar, value: Scalar) -> Result<String> {
        let (status_ty, status) = self.field(record, "status")?;
        let (value_ty, field) = self.field(record, "value")?;
        let (reason_ty, reason) = self.field(record, "reason")?;
        let value = if value == Scalar::Void {
            Scalar::unit()
        } else {
            value
        };
        // A fulfillment that is itself optional already has a None representation.
        // The status tag distinguishes that case from a rejected input.
        let fulfilled = if value_ty == value && value.defined().is_some() {
            "v"
        } else if value_ty.defined() == Some(value) {
            "::core::option::Option::Some(v)"
        } else {
            return invalid("invalid Promise.allSettled fulfillment type");
        };
        if status_ty != Scalar::Text || reason_ty.defined() != Some(Scalar::error()) {
            return invalid("invalid Promise.allSettled result fields");
        }
        Ok(format!(
            "|outcome| match outcome {{ \
             ::core::result::Result::Ok(v) => {record} {{ {status}: \"fulfilled\".encode_utf16().collect(), {field}: {fulfilled}, {reason}: ::core::option::Option::None }}, \
             ::core::result::Result::Err(e) => {record} {{ {status}: \"rejected\".encode_utf16().collect(), {field}: ::core::option::Option::None, {reason}: ::core::option::Option::Some(e) }} }}"
        ))
    }

    /// Promise.all and Promise.allSettled over mixed input types produce a tuple record.
    fn all_tuple(
        &self,
        ty: Scalar,
        items: &[Expr],
        settled: bool,
        scope: &Scopes,
    ) -> Result<String> {
        let Some(record) = ty.promised().and_then(Scalar::record_name) else {
            return invalid("Promise.all of a tuple makes a tuple record");
        };
        let fields = &self.records[record.as_str()];
        if fields.len() != items.len() {
            return invalid("Promise.all tuple length");
        }
        let values = self.fresh_local_name("__tsr_values", scope);
        let mut erased = Vec::with_capacity(items.len());
        let mut built = Vec::with_capacity(items.len());
        let types: Vec<Scalar> = fields.iter().map(|(field, _)| field.ty).collect();
        for (index, (item, (field, emitted))) in items.iter().zip(fields).enumerate() {
            let item_ty = self.expression_type(item, scope)?;
            let value = item_ty.promised().unwrap_or(item_ty);
            let method = if settled {
                format!("settled({})", self.settled_mapper(field.ty, value)?)
            } else if value == field.ty || value == Scalar::Void && field.ty == Scalar::unit() {
                "erased()".to_owned()
            } else {
                return invalid("Promise.all tuple element type");
            };
            if item_ty.promised().is_some() {
                let (receiver, _) = self.receiver(item, scope)?;
                erased.push(format!("{receiver}.{method}"));
            } else {
                erased.push(format!(
                    "{ASYNC}::Promise::<{item_ty}>::resolved({}).{method}",
                    self.owned_result(item, scope, item_ty)?
                ));
            }
            built.push(format!(
                "{emitted}: {ASYNC}::take::<{}>(&mut {values}, {index})",
                field.ty
            ));
        }
        let erased = erased.join(", ");
        let built = built.join(", ");
        if !self.traces_suspended() {
            return Ok(format!(
                "{ASYNC}::all_erased(::std::vec![{erased}], |mut {values}| {record} {{ {built} }})"
            ));
        }
        // The promises erased from temporaries are dropped before the statement goes on: one
        // held across an `await` would hold its objects from outside.
        let inputs = self.fresh_local_name("__tsr_inputs", scope);
        let call = match self.gathered_hook(&types, false) {
            Some(hook) => format!(
                "{ASYNC}::all_erased_traced({inputs}, |mut {values}| {record} {{ {built} }}, {hook})"
            ),
            None => format!("{ASYNC}::all_erased({inputs}, |mut {values}| {record} {{ {built} }})"),
        };
        Ok(format!(
            "{{ let {inputs} = ::std::vec![{erased}]; {call} }}"
        ))
    }

    /// The function passing the handles the values a combinator gathered hold to a collection
    /// (see `promise_cycles.rs`), when the program has objects on cycles through suspended
    /// computations and the values can hold them: the values have the one type `types[0]`
    /// (`uniform`), or the type of their index.
    /// `Promise.all` or `Promise.allSettled` of `items` (a `Vec` of promises of `value`) whose
    /// array result is a shared collection handle of `class`: the gathered array is put in a new
    /// handle when the last value arrives, in the same job.
    fn combined_handle(
        &self,
        op: Combinator,
        class: &str,
        value: Scalar,
        items: &str,
    ) -> Result<String> {
        let Some(info) = self.classes.get(class) else {
            return invalid(format!("unknown class {class}"));
        };
        let [(field, emitted)] = info.chain.as_slice() else {
            return invalid("a shared collection handle holds one field");
        };
        let Some(element) = field.ty.element() else {
            return invalid("a shared Promise.all result holds an array");
        };
        let value = if value == Scalar::Void {
            Scalar::unit()
        } else {
            value
        };
        let erased = match op {
            Combinator::All if element == value => format!("{ASYNC}::Promise::erased"),
            Combinator::AllSettled => {
                format!("|p| p.settled({})", self.settled_mapper(element, value)?)
            }
            _ => return invalid("promise combinator result type"),
        };
        let root = &info.root;
        let finish = format!(
            "|mut __tsr_values| self::__tsr_object::Handle::new({root}TsrObject::{class} {{ {emitted}: (0..__tsr_values.len()).map(|__tsr_index| {ASYNC}::take::<{element}>(&mut __tsr_values, __tsr_index)).collect() }})"
        );
        // (A list written here needs no `Vec`.)
        let items = items.strip_prefix("::std::vec!").unwrap_or(&items);
        let inputs = format!("{items}.iter().map({erased}).collect::<::std::vec::Vec<_>>()");
        Ok(match self.gathered_hook(&[element], true) {
            Some(hook) => format!("{ASYNC}::all_erased_traced({inputs}, {finish}, {hook})"),
            None => format!("{ASYNC}::all_erased({inputs}, {finish})"),
        })
    }

    fn gathered_hook(&self, types: &[Scalar], uniform: bool) -> Option<String> {
        if !self.traces_suspended() {
            return None;
        }
        let mut body = String::new();
        for (index, ty) in types.iter().enumerate() {
            let Some(lines) = self.frame_trace(*ty, "__tsr_value") else {
                continue;
            };
            let lines: String = lines.iter().map(|line| format!("{line} ")).collect();
            let values = if uniform {
                "__tsr_values.iter()".to_owned()
            } else if index == 0 {
                "__tsr_values.first().into_iter()".to_owned()
            } else {
                format!("__tsr_values.get({index}).into_iter()")
            };
            body.push_str(&format!(
                "for __tsr_value in {values}.flatten().filter_map(|__tsr_value| __tsr_value.downcast_ref::<{ty}>()) {{ {lines}}} "
            ));
        }
        (!body.is_empty()).then(|| format!("|__tsr_values, __tsr_tracer| {{ {body}}}"))
    }
}

fn wrap(prelude: &[String], value: String) -> String {
    if prelude.is_empty() {
        value
    } else {
        format!("{{\n{}\n{value}\n}}", prelude.join("\n"))
    }
}

/// The local holding an async body's private copy of `emitted`: `__tsr_own_{emitted}`, or for a
/// name with `n` leading underscores (such as a generated `__tsr_in_data`, which would give a
/// non-snake-case `__tsr_own___tsr_in_data`) `__tsr_ownu{n}_` and the rest of the name. The two
/// prefixes differ, and `n` is read up to its `_`, so distinct names get distinct copies.
fn owned_copy_name(emitted: &str) -> String {
    let rest = emitted.trim_start_matches('_');
    if rest.len() == emitted.len() {
        format!("__tsr_own_{emitted}")
    } else {
        format!("__tsr_ownu{}_{rest}", emitted.len() - rest.len())
    }
}
