//! `try` / `catch` / `finally` and the caught error.
//!
//! A `try` block is a labeled Rust block evaluating to `Result<_, Error>`: a failing operation
//! inside it leaves the block with its error (`__tsr_catch!`), a `throw` breaks out with it.
//! Without a `finally`, `return`, `break` and `continue` leave the block directly. With one,
//! they leave it with a completion code (`Ok(1)` return, `Ok(2)` break, `Ok(3)` continue,
//! `Ok(4)` forwarded generator return; the
//! returned value waits in `__tsr_return_N`), the `finally` block runs, and the completion is
//! replayed after it, unless the `finally` block itself leaves, which overrides it.

use super::{Emitter, Local, Loop, Result, Scopes, breaks, invalid, jumps_to};
use crate::ir::{Catch, CaughtPart, Expr, Scalar, Stmt};

/// What an enclosing construct does with control leaving the statement being emitted.
pub(super) enum Frame {
    /// A loop body: `break` and `continue` target it. When they cross a `try` block or a
    /// labelled block to reach it, or name one of its `labels`, the loop is named
    /// `'__tsr_loop_{id}` (or by its `kind`'s own labels).
    Loop {
        id: usize,
        kind: Loop,
        labels: Vec<String>,
    },
    /// A labelled statement that is not a loop: `break label` leaves the Rust block `rust`.
    Block { label: String, rust: String },
    /// A callback body: `return` ends the current call.
    Callback,
    /// A `try` block, or a `catch` clause followed by `finally`: the Rust block `label`.
    Region(Region),
}

pub(super) struct Region {
    label: String,
    /// The `try` statement's number, which names its outcome and returned value.
    id: usize,
    /// A `finally` block follows: `return`, `break` and `continue` are replayed after it.
    completions: bool,
    /// How control left the block: `ERROR`, `RETURN`, `BREAK` and `CONTINUE` bits.
    used: u8,
}

const ERROR: u8 = 1;
const RETURN: u8 = 2;
const BREAK: u8 = 4;
const CONTINUE: u8 = 8;
/// A `break label` or `continue label` left the block; its codes are in `labeled_jumps`.
const LABELED: u8 = 16;
/// A generator is propagating the value supplied by its caller's return request.
const FORWARD_RETURN: u8 = 32;
/// The completion code of the first labelled jump out of a `try` block followed by `finally`.
const FIRST_LABELED: usize = 5;

/// Where `break` or `continue` goes.
pub(super) enum Jump {
    /// Out of a `try` block, to replay after its `finally` block.
    Recorded(String),
    /// To the loop; `Some(id)` when it crosses a `try` block and must name the loop.
    Loop(Option<usize>),
}

/// The macro a failing operation inside a `try` block uses in place of `?`.
pub(super) const CATCH_MACRO: &str = r#"
/// `value?` inside a `try` block: leaves the block (`label`) with the error.
macro_rules! __tsr_catch {
    ($value:expr, $label:lifetime) => {
        match $value {
            ::core::result::Result::Ok(value) => value,
            ::core::result::Result::Err(error) => {
                break $label ::core::result::Result::Err(::core::convert::From::from(error))
            }
        }
    };
}
"#;

const ERROR_TYPE: &str = "self::__tsr_error::Error";

/// The completion of a `try` statement whose every path leaves it.
const LEFT: &str = "::core::unreachable!(\"the try statement always completes abruptly\")";

impl Emitter<'_> {
    fn next_label(&self) -> usize {
        let id = self.try_labels.get();
        self.try_labels.set(id + 1);
        id
    }

    /// Whether a failure here is caught by an enclosing `try` block of this function.
    pub(super) fn catching(&self) -> bool {
        self.frames
            .borrow()
            .iter()
            .any(|frame| matches!(frame, Frame::Region(_)))
    }

    /// The label of the innermost `try` block, marked as left by an error.
    fn catch_label(&self) -> Option<String> {
        self.frames
            .borrow_mut()
            .iter_mut()
            .rev()
            .find_map(|frame| match frame {
                Frame::Region(region) => {
                    region.used |= ERROR;
                    Some(region.label.clone())
                }
                _ => None,
            })
    }

    /// A failing operation's value: `value?` when the failure leaves the function, or a jump
    /// to the innermost `try` block. `None` where a failure cannot propagate.
    pub(super) fn propagated(&self, value: &str) -> Option<String> {
        if let Some(label) = self.catch_label() {
            return Some(format!("__tsr_catch!({value}, {label})"));
        }
        self.current_fallible.get().then(|| format!("{value}?"))
    }

    /// A failing operation's value where its failure must propagate.
    pub(super) fn must_propagate(&self, value: &str) -> Result<String> {
        self.propagated(value).map_or_else(
            || invalid("a failing operation where errors cannot propagate"),
            Ok,
        )
    }

    /// A `throw` of `error` (an `Err(..)` expression) as a statement.
    pub(super) fn throw_statement(&self, error: &str) -> String {
        match self.catch_label() {
            Some(label) => format!("break {label} {error};"),
            None => format!("return {error};"),
        }
    }

    /// The innermost `try` block followed by `finally` that a `return` here leaves.
    pub(super) fn completion_region(&self) -> Option<usize> {
        for (index, frame) in self.frames.borrow().iter().enumerate().rev() {
            match frame {
                Frame::Region(region) if region.completions => return Some(index),
                Frame::Callback => return None,
                _ => {}
            }
        }
        None
    }

    /// `return` with its rendered value (none for a function or callback returning nothing)
    /// out of a `try` block followed by `finally`, if there is one to leave first.
    pub(super) fn return_jump(&self, value: Option<&str>) -> Option<String> {
        let index = self.completion_region()?;
        let mut frames = self.frames.borrow_mut();
        let Frame::Region(region) = &mut frames[index] else {
            return None;
        };
        region.used |= RETURN;
        let (label, id) = (&region.label, region.id);
        Some(match value {
            Some(value) => format!(
                "{{ __tsr_return_{id} = ::core::option::Option::Some({value}); break {label} ::core::result::Result::Ok(1); }}"
            ),
            None => format!("break {label} ::core::result::Result::Ok(1);"),
        })
    }

    /// A void generator can still propagate the return value of a delegating generator.
    /// Preserve the distinction from a bare `return;` until all finally blocks have run.
    pub(super) fn forward_return(&self) -> String {
        if let Some(index) = self.completion_region()
            && let Frame::Region(region) = &mut self.frames.borrow_mut()[index]
        {
            region.used |= FORWARD_RETURN;
            return format!("break {} ::core::result::Result::Ok(4);", region.label);
        }
        "__tsr_co.forward_return(); return ::core::result::Result::Ok(());".to_owned()
    }

    /// `return` straight out of the current callback or function, with a rendered value.
    pub(super) fn direct_return(&self, value: Option<&str>) -> String {
        if let Some(frame) = self.callbacks.borrow().last() {
            let label = frame.label;
            return match value {
                // (Clippy asks for parentheses around a block that loops.)
                Some(value) if value.starts_with('{') || value.starts_with("'__tsr") => {
                    format!("break '__tsr_cb_{label} ({value});")
                }
                Some(value) => format!("break '__tsr_cb_{label} {value};"),
                None => format!("break '__tsr_cb_{label};"),
            };
        }
        match (value, self.current_fallible.get()) {
            (None, true) => "return ::core::result::Result::Ok(());".to_owned(),
            (None, false) => "return;".to_owned(),
            (Some(value), true) => format!("return ::core::result::Result::Ok({value});"),
            (Some(value), false) => format!("return {value};"),
        }
    }

    /// Where `break` (or `continue`) goes from here.
    pub(super) fn loop_jump(&self, is_break: bool) -> Jump {
        let mut crossed = false;
        for frame in self.frames.borrow_mut().iter_mut().rev() {
            match frame {
                Frame::Region(region) if region.completions => {
                    region.used |= if is_break { BREAK } else { CONTINUE };
                    let code = if is_break { 2 } else { 3 };
                    return Jump::Recorded(format!(
                        "break {} ::core::result::Result::Ok({code});",
                        region.label
                    ));
                }
                Frame::Region(_) | Frame::Block { .. } => crossed = true,
                Frame::Loop { id, .. } => return Jump::Loop(crossed.then_some(*id)),
                Frame::Callback => break,
            }
        }
        Jump::Loop(None)
    }

    /// `break label` (or `continue label`) from here: straight to the labelled loop or block,
    /// or, out of a `try` block followed by `finally`, a completion code replayed after it.
    pub(super) fn labeled_jump(&self, label: &str, is_break: bool) -> Result<String> {
        for frame in self.frames.borrow_mut().iter_mut().rev() {
            match frame {
                Frame::Region(region) if region.completions => {
                    region.used |= LABELED;
                    let mut jumps = self.labeled_jumps.borrow_mut();
                    let list = jumps.entry(region.id).or_default();
                    let jump = (label.to_owned(), is_break);
                    let index = list
                        .iter()
                        .position(|item| *item == jump)
                        .unwrap_or_else(|| {
                            list.push(jump);
                            list.len() - 1
                        });
                    return Ok(format!(
                        "break {} ::core::result::Result::Ok({});",
                        region.label,
                        FIRST_LABELED + index
                    ));
                }
                Frame::Block { label: name, rust } if name == label => {
                    if !is_break {
                        return invalid(format!(
                            "continue {label} names a statement that is not a loop"
                        ));
                    }
                    return Ok(format!("break {rust};"));
                }
                Frame::Loop { id, kind, labels } if labels.iter().any(|name| name == label) => {
                    return loop_statement(*kind, is_break, Some(*id));
                }
                Frame::Callback => break,
                _ => {}
            }
        }
        invalid(format!("unknown label {label:?}"))
    }

    /// Emits the statement `label: { body }` that is not a loop: a Rust labelled block, named
    /// only when a `break label` leaves it.
    pub(super) fn labeled_block(
        &self,
        label: &str,
        body: &[Stmt],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        let rust = format!("'__tsr_block_{}", self.next_label());
        let header = self.output.borrow().len();
        self.line(depth, "{");
        self.frames.borrow_mut().push(Frame::Block {
            label: label.to_owned(),
            rust: rust.clone(),
        });
        scope.enter();
        let outcome = self.statements(body, scope, result, depth + 1, in_loop);
        scope.exit();
        self.frames.borrow_mut().pop();
        outcome?;
        self.line(depth, "}");
        if self.output.borrow()[header..].contains(&format!("{rust};")) {
            self.output
                .borrow_mut()
                .insert_str(header + 4 * depth, &format!("{rust}: "));
        }
        Ok(())
    }

    /// Emits a loop body with `emit`, naming the loop whose header line starts at `header`
    /// (indented `depth` levels) when its loop control crosses a `try` block.
    pub(super) fn loop_body(
        &self,
        header: usize,
        depth: usize,
        kind: Loop,
        labels: &[String],
        emit: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        let id = self.next_label();
        self.frames.borrow_mut().push(Frame::Loop {
            id,
            kind,
            labels: labels.to_vec(),
        });
        let outcome = emit();
        self.frames.borrow_mut().pop();
        outcome?;
        let label = format!("'__tsr_loop_{id}");
        let named = self.output.borrow()[header..].contains(&format!("{label};"));
        if named {
            // After an attribute on the loop (`#[allow(..)] loop {`).
            let start = header + 4 * depth;
            let at = {
                let output = self.output.borrow();
                let line = &output[start..];
                match line.strip_prefix("#[").and_then(|rest| rest.find("] ")) {
                    Some(end) if line.starts_with("#[") => start + 2 + end + 2,
                    _ => start,
                }
            };
            self.output
                .borrow_mut()
                .insert_str(at, &format!("{label}: "));
        }
        Ok(())
    }

    /// Runs `emit` as a callback body, where `return` ends the current call.
    pub(super) fn callback_frame<T>(&self, emit: impl FnOnce() -> T) -> T {
        self.frames.borrow_mut().push(Frame::Callback);
        let outcome = emit();
        self.frames.borrow_mut().pop();
        outcome
    }

    /// Emits statements inside the region `label` and returns how control left it.
    fn region(
        &self,
        label: &str,
        id: usize,
        completions: bool,
        emit: impl FnOnce() -> Result<()>,
    ) -> Result<u8> {
        self.frames.borrow_mut().push(Frame::Region(Region {
            label: label.to_owned(),
            id,
            completions,
            used: 0,
        }));
        let outcome = emit();
        let used = match self.frames.borrow_mut().pop() {
            Some(Frame::Region(region)) => region.used,
            _ => 0,
        };
        outcome.map(|()| used)
    }

    /// Whether every path through `body` leaves it (returns, throws, breaks or continues), so
    /// that Rust also sees the code after it as unreachable.
    pub(super) fn leaves(&self, body: &[Stmt]) -> bool {
        body.iter().any(|statement| match statement {
            Stmt::Return { .. }
            | Stmt::Throw { .. }
            | Stmt::Rethrow { .. }
            | Stmt::Break
            | Stmt::Continue
            | Stmt::BreakTo { .. }
            | Stmt::ContinueTo { .. }
            | Stmt::Unreachable { .. }
            | Stmt::Expr {
                value: Expr::Diverge { .. },
            } => true,
            Stmt::If {
                yes, no: Some(no), ..
            } => self.leaves(yes) && self.leaves(no),
            // `loop` without a `break` never ends.
            Stmt::For {
                test: None,
                body,
                labels,
                ..
            } => !breaks(body) && !labels.iter().any(|label| jumps_to(body, label, true)),
            Stmt::Labeled { label, body } => self.leaves(body) && !jumps_to(body, label, true),
            Stmt::Try {
                body,
                handler,
                finally,
                ..
            } => {
                finally
                    .as_deref()
                    .is_some_and(|finally| self.leaves(finally))
                    || (self.leaves(body)
                        && handler.as_ref().is_none_or(|handler| {
                            !self.block_fails(statement) || self.leaves(&handler.body)
                        }))
            }
            _ => false,
        })
    }

    fn block_fails(&self, statement: &Stmt) -> bool {
        self.fallible_tries
            .contains(&(std::ptr::from_ref(statement) as usize))
    }

    /// Binds the catch clause's error, when the clause uses it, and returns its Rust name.
    fn bind_caught(&self, handler: &Catch, scope: &mut Scopes) -> Result<Option<String>> {
        let Some(name) = handler
            .name
            .as_ref()
            .filter(|name| crate::effects::used_names(&handler.body).contains(name.as_str()))
        else {
            return Ok(None);
        };
        // A placeholder type: the binding is read only through the `Caught*` expressions.
        self.bind_local(
            scope,
            name,
            Local {
                ty: Scalar::Void,
                mutable: false,
                borrowed: false,
            },
        )?;
        let emitted = self.emitted_name(name, scope).to_owned();
        self.caught.borrow_mut().insert(emitted.clone());
        Ok(Some(emitted))
    }

    /// The Rust name of the catch binding `name`.
    fn caught_binding<'s>(&self, name: &str, scope: &'s Scopes) -> Result<&'s str> {
        match scope.emitted(name) {
            Some(emitted)
                if self.caught.borrow().contains(emitted)
                    || scope
                        .get(name)
                        .is_some_and(|local| local.ty == Scalar::error()) =>
            {
                Ok(emitted)
            }
            _ => invalid(format!("{name:?} is not a caught error")),
        }
    }

    pub(super) fn try_statement(
        &self,
        node: &Stmt,
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        let Stmt::Try {
            body,
            handler,
            finally,
            disposal,
        } = node
        else {
            return invalid("expected a try statement");
        };
        if !self.throws {
            return invalid("try requires the error helper");
        }
        let id = self.next_label();
        let fails = self.block_fails(node);
        let label = format!("'__tsr_try_{id}");
        let outcome = format!("__tsr_outcome_{id}");
        let Some(finally) = finally else {
            let Some(handler) = handler else {
                return invalid("a try statement needs a catch clause or a finally block");
            };
            if !fails {
                // Nothing in the block can fail, so the catch clause never runs.
                self.line(depth, "{");
                self.block(body, scope, result, depth, in_loop)?;
                self.line(depth, "}");
                return Ok(());
            }
            let leaves = self.leaves(body);
            // Uninitialized `let mut x: T;` locals definitely assigned by `body` when `catch`
            // always diverges: return them from the `Ok` arm so rustc proves definite init.
            let mut init_locals: Vec<String> = Vec::new();
            if !leaves && self.leaves(&handler.body) && !self.declared.borrow().is_empty() {
                let declared = self.declared.borrow();
                for stmt in body {
                    if let Stmt::Assign { name, .. } = stmt {
                        let emitted = self.emitted_name(name, scope).to_owned();
                        if declared.contains(&emitted) && !init_locals.contains(&emitted) {
                            init_locals.push(emitted);
                        }
                    }
                }
            }
            let header = self.output.borrow().len();
            self.region(&label, id, false, || {
                self.block(body, scope, result, depth, in_loop)
            })?;
            if !init_locals.is_empty() {
                let tuple = if init_locals.len() == 1 {
                    init_locals[0].clone()
                } else {
                    format!("({})", init_locals.join(", "))
                };
                self.line(
                    depth + 1,
                    &format!("::core::result::Result::<_, {ERROR_TYPE}>::Ok({tuple})"),
                );
                self.line(depth, "} {");
                scope.enter();
                let outcome_text = (|| {
                    let caught = self.bind_caught(handler, scope)?;
                    let opening = format!("{tuple} = match {label}: {{\n");
                    self.output
                        .borrow_mut()
                        .insert_str(header, &format!("{}{opening}", "    ".repeat(depth)));
                    self.line(depth + 1, "::core::result::Result::Ok(__tsr_v) => __tsr_v,");
                    let pat = caught.as_deref().unwrap_or("_");
                    self.line(
                        depth + 1,
                        &format!("::core::result::Result::Err({pat}) => {{"),
                    );
                    self.statements(&handler.body, scope, result, depth + 2, in_loop)?;
                    self.line(depth + 1, "}");
                    self.line(depth, "};");
                    Ok(())
                })();
                scope.exit();
                for name in &init_locals {
                    self.declared.borrow_mut().remove(name);
                }
                return outcome_text;
            }
            if !leaves {
                self.line(depth + 1, "::core::result::Result::Ok(())");
            }
            self.line(depth, "};");
            scope.enter();
            let outcome_text = (|| {
                let caught = self.bind_caught(handler, scope)?;
                let binding = if handler.body.is_empty() || leaves && caught.is_none() {
                    "_"
                } else {
                    outcome.as_str()
                };
                let opening = if leaves {
                    // The block never completes: its outcome is always an error.
                    format!(
                        "let {binding}: ::core::result::Result<::core::convert::Infallible, {ERROR_TYPE}> = {label}: {{\n"
                    )
                } else {
                    format!(
                        "let {binding}: ::core::result::Result<(), {ERROR_TYPE}> = {label}: {{\n"
                    )
                };
                self.output
                    .borrow_mut()
                    .insert_str(header, &format!("{}{opening}", "    ".repeat(depth)));
                if handler.body.is_empty() {
                    return Ok(());
                }
                let handled = self.output.borrow().len();
                match (&caught, leaves) {
                    (Some(caught), true) => {
                        self.line(depth, "{");
                        self.line(
                            depth + 1,
                            &format!("let ::core::result::Result::Err({caught}) = {outcome};"),
                        );
                    }
                    (None, true) => self.line(depth, "{"),
                    (Some(caught), false) => self.line(
                        depth,
                        &format!("if let ::core::result::Result::Err({caught}) = {outcome} {{"),
                    ),
                    (None, false) => self.line(depth, &format!("if {outcome}.is_err() {{")),
                }
                let written = self.output.borrow().len();
                self.statements(&handler.body, scope, result, depth + 1, in_loop)?;
                // A handler that only passes the error on is `?`.
                if let (Some(caught), false) = (&caught, leaves)
                    && crate::comments::without_marks(&self.output.borrow()[written..]).trim()
                        == format!("return ::core::result::Result::Err({caught});")
                {
                    self.output.borrow_mut().truncate(handled);
                    self.line(depth, &format!("{outcome}?;"));
                    return Ok(());
                }
                self.line(depth, "}");
                Ok(())
            })();
            scope.exit();
            return outcome_text;
        };
        let header = self.output.borrow().len();
        let used_body = self.region(&label, id, true, || {
            self.block(body, scope, result, depth, in_loop)
        })?;
        if used_body == 0 {
            // Nothing leaves the block early: it runs, then the finally block.
            self.output
                .borrow_mut()
                .insert_str(header, &format!("{}{{\n", "    ".repeat(depth)));
            self.line(depth, "}");
            return self.finally_block(finally, scope, result, depth, in_loop);
        }
        if !self.leaves(body) {
            self.line(depth + 1, "::core::result::Result::Ok(0)");
        }
        self.line(depth, "};");
        let mut used = used_body;
        if let Some(handler) = handler.as_ref().filter(|_| used_body & ERROR != 0) {
            let start = self.output.borrow().len();
            let catch_label = format!("'__tsr_catch_{id}");
            scope.enter();
            let caught = self.bind_caught(handler, scope);
            let used_catch = caught.and_then(|caught| {
                let used_catch = self.region(&catch_label, id, true, || {
                    self.statements(&handler.body, scope, result, depth + 2, in_loop)
                })?;
                Ok((caught, used_catch))
            });
            scope.exit();
            let (caught, used_catch) = used_catch?;
            if !self.leaves(&handler.body) {
                self.line(depth + 2, "::core::result::Result::Ok(0)");
            }
            self.line(depth + 1, "}");
            self.line(depth + 1, "completion => completion,");
            self.line(depth, "};");
            let named = if used_catch == 0 {
                String::new()
            } else {
                format!("{catch_label}: ")
            };
            let pad = "    ".repeat(depth);
            let opening = format!(
                "{pad}let {outcome} = match {outcome} {{\n{pad}    ::core::result::Result::Err({}) => {named}{{\n",
                caught.as_deref().unwrap_or("_")
            );
            self.output.borrow_mut().insert_str(start, &opening);
            used = (used_body & !ERROR) | used_catch;
        }
        let slot = format!("__tsr_return_{id}");
        let pad = "    ".repeat(depth);
        let mut opening =
            format!("{pad}let {outcome}: ::core::result::Result<u8, {ERROR_TYPE}> = {label}: {{\n");
        let valued = self.output.borrow()[header..].contains(&format!("{slot} ="));
        if valued {
            opening.insert_str(
                0,
                &format!("{pad}let mut {slot} = ::core::option::Option::None;\n"),
            );
        }
        self.output.borrow_mut().insert_str(header, &opening);
        if *disposal && used & ERROR != 0 {
            // A failing disposer replaces a normal completion. If both the
            // body and the disposer throw, the result is a SuppressedError.
            let start = self.output.borrow().len();
            let cleanup = format!("'__tsr_dispose_{id}");
            let errors = self.region(&cleanup, id, false, || {
                self.block(finally, scope, result, depth, in_loop)
            })?;
            if errors & ERROR != 0 {
                self.output.borrow_mut().insert_str(start, &format!(
                    "{pad}#[allow(unreachable_code)] // a disposer may never return\n{pad}let __tsr_disposal_{id}: ::core::result::Result<(), {ERROR_TYPE}> = {cleanup}: {{\n"
                ));
                self.line(depth + 1, "::core::result::Result::Ok(())");
                self.line(depth, "};");
                self.line(
                    depth,
                    &format!("let {outcome} = match ({outcome}, __tsr_disposal_{id}) {{"),
                );
                self.line(depth + 1, "(::core::result::Result::Err(prior), ::core::result::Result::Err(error)) => ::core::result::Result::Err(self::__tsr_error::Error::disposal(error, prior)),");
                self.line(depth + 1, "(_, ::core::result::Result::Err(error)) => ::core::result::Result::Err(error),");
                self.line(
                    depth + 1,
                    "(prior, ::core::result::Result::Ok(())) => prior,",
                );
                self.line(depth, "};");
            } else {
                self.output
                    .borrow_mut()
                    .insert_str(start, &format!("{pad}{{\n"));
                self.line(depth, "}");
            }
        } else {
            self.finally_block(finally, scope, result, depth, in_loop)?;
        }
        if self.leaves(finally) {
            // The finally block's own completion overrides the recorded one.
            self.labeled_jumps.borrow_mut().remove(&id);
            return Ok(());
        }
        let mut arms = Vec::new();
        if used & FORWARD_RETURN != 0 {
            arms.push((
                "::core::result::Result::Ok(4)".to_owned(),
                self.forward_return(),
            ));
        }
        if used & RETURN != 0 {
            let value = valued.then(|| format!("{slot}.unwrap()"));
            let jump = self
                .return_jump(value.as_deref())
                .unwrap_or_else(|| self.direct_return(value.as_deref()));
            arms.push(("::core::result::Result::Ok(1)".to_owned(), jump));
        }
        for (bit, code, is_break) in [(BREAK, 2, true), (CONTINUE, 3, false)] {
            if used & bit != 0 {
                let jump = match self.loop_jump(is_break) {
                    Jump::Recorded(jump) => jump,
                    Jump::Loop(crossed) => loop_statement(in_loop, is_break, crossed)?,
                };
                arms.push((format!("::core::result::Result::Ok({code})"), jump));
            }
        }
        if used & LABELED != 0 {
            let jumps = self
                .labeled_jumps
                .borrow_mut()
                .remove(&id)
                .unwrap_or_default();
            for (index, (label, is_break)) in jumps.iter().enumerate() {
                let jump = self.labeled_jump(label, *is_break)?;
                arms.push((
                    format!("::core::result::Result::Ok({})", FIRST_LABELED + index),
                    jump,
                ));
            }
        }
        if used & ERROR != 0 {
            let jump = self.throw_statement("::core::result::Result::Err(__tsr_error)");
            arms.push(("::core::result::Result::Err(__tsr_error)".to_owned(), jump));
        }
        let leaves = self.leaves(std::slice::from_ref(node));
        match arms.as_slice() {
            [] => {}
            [(_, jump)]
                if !leaves && jump == "return ::core::result::Result::Err(__tsr_error);" =>
            {
                self.line(depth, &format!("{outcome}?;"));
            }
            [(pattern, jump)] if !leaves => {
                self.line(depth, &format!("if let {pattern} = {outcome} {{"));
                self.line(depth + 1, jump);
                self.line(depth, "}");
            }
            _ => {
                self.line(depth, &format!("match {outcome} {{"));
                for (pattern, jump) in &arms {
                    self.line(depth + 1, &format!("{pattern} => {{"));
                    self.line(depth + 2, jump);
                    self.line(depth + 1, "}");
                }
                let rest = if leaves { LEFT } else { "{}" };
                self.line(depth + 1, &format!("_ => {rest}"));
                self.line(depth, "}");
            }
        }
        Ok(())
    }

    fn finally_block(
        &self,
        finally: &[Stmt],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
        in_loop: Loop,
    ) -> Result<()> {
        if finally.is_empty() {
            return Ok(());
        }
        self.line(depth, "{");
        self.block(finally, scope, result, depth, in_loop)?;
        self.line(depth, "}");
        Ok(())
    }

    /// `throw error` of a catch binding: the same error again.
    pub(super) fn rethrown(&self, name: &str, scope: &Scopes) -> Result<String> {
        if !self.current_fallible.get() && !self.catching() {
            return invalid("throw outside a fallible function");
        }
        let caught = self.caught_binding(name, scope)?;
        Ok(format!("::core::result::Result::Err({caught}.clone())"))
    }

    /// The root of the classes extending `Error`, if the module has any.
    pub(super) fn error_root(&self) -> Option<String> {
        self.class_order
            .iter()
            .filter_map(|name| self.classes.get(name))
            .find(|info| info.error)
            .map(|info| info.root.clone())
    }

    /// Whether a caught error is an object of a class extending the built-in type `builtin`.
    fn subclass_of(&self, caught: &str, builtin: &str) -> Result<Option<String>> {
        let Some(class) = self
            .class_order
            .iter()
            .find(|name| self.classes[*name].builtin == Some(builtin))
        else {
            return Ok(None);
        };
        let root = self.classes[class].root.clone();
        Ok(Some(format!(
            "{}.is_some_and(|object| object.with({}))",
            Self::caught_object(caught, &root),
            self.instance_test(&root, class)?
        )))
    }

    /// The thrown object of a caught error, if it is an instance of a class extending `Error`.
    fn caught_object(caught: &str, root: &str) -> String {
        format!("{caught}.value.as_deref().and_then(|value| value.downcast_ref::<{root}>())")
    }

    /// Rejecting twice with the same class instance makes two error wrappers.
    /// Compare the original handles, evaluating each operand exactly once.
    pub(super) fn same_reason(&self, left: &str, right: &str) -> String {
        let compare = |a: &str, b: &str| {
            if self.data_reasons {
                format!("self::__tsr_dyn::same_reason(&{a}, &{b})")
            } else {
                format!("{a}.same_reason(&{b})")
            }
        };
        let Some(root) = self.error_root() else {
            return compare(left, right);
        };
        let a = Self::caught_object("__tsr_left", &root);
        let b = Self::caught_object("__tsr_right", &root);
        let fallback = compare("__tsr_left", "__tsr_right");
        format!(
            "{{ let (__tsr_left, __tsr_right) = ({left}, {right}); match ({a}, {b}) {{ (Some(a), Some(b)) => self::__tsr_object::Handle::same(a, b), _ => {fallback} }} }}"
        )
    }

    /// `error.name` or `error.message`: read from the thrown object when there is one (its
    /// fields may have changed since the throw).
    fn caught_field(&self, caught: &str, field: &str) -> Result<String> {
        let Some(root) = self.error_root() else {
            return Ok(format!("{caught}.{field}()"));
        };
        let (_, accessor, _) = self.class_field(&root, field)?;
        Ok(format!(
            "{}.map_or_else(|| {caught}.{field}(), |object| object.with(|o| o.ref_{accessor}().clone()))",
            Self::caught_object(caught, &root)
        ))
    }

    /// `error.stack` of an Error: an object of a class extending `Error` keeps it as a field.
    fn caught_stack(&self, caught: &str) -> Result<String> {
        let Some(root) = self.error_root() else {
            return Ok(format!("{caught}.stack()"));
        };
        let read = self.object_stack(&root)?;
        Ok(format!(
            "{}.map_or_else(|| {caught}.stack(), {read})",
            Self::caught_object(caught, &root)
        ))
    }

    /// `error.name = value`: an object of a class extending `Error` keeps the property as its
    /// field; a built-in error records it where every copy of the error reads it.
    fn error_set(&self, error: &str, field: &str, value: &str) -> Result<(Scalar, String)> {
        if !matches!(field, "name" | "message" | "stack") {
            return invalid(format!("an error has no assignable property {field}"));
        }
        let (assign, write) = if field == "stack" {
            (
                "__tsr_error.set_stack(__tsr_value)".to_owned(),
                "::core::option::Option::Some(__tsr_value)",
            )
        } else {
            (
                format!("__tsr_error.assign(\"{field}\", __tsr_value)"),
                "__tsr_value",
            )
        };
        let text = match self.error_root() {
            Some(root) => {
                let member = if field == "stack" { "tsr_stack" } else { field };
                let (_, accessor, _) = self.class_field(&root, member)?;
                format!(
                    "match {} {{ ::core::option::Option::Some(object) => object.with_mut(|o| *o.mut_{accessor}() = {write}), ::core::option::Option::None => {assign} }}",
                    Self::caught_object("__tsr_error", &root)
                )
            }
            None => assign,
        };
        Ok((
            Scalar::Void,
            format!("{{ let __tsr_error = {error}; let __tsr_value = {value}; {text} }}"),
        ))
    }

    fn error_part(&self, caught: &str, part: CaughtPart) -> Result<(Scalar, String)> {
        let text = match part {
            CaughtPart::DomCode => return Ok((Scalar::F64, format!("{caught}.dom_code()"))),
            CaughtPart::Stack => {
                let stack = self.caught_stack(caught)?;
                return Ok((
                    Scalar::OptionalText,
                    format!("::core::option::Option::Some({stack})"),
                ));
            }
            CaughtPart::Cause => return Ok((Scalar::error(), format!("{caught}.cause()"))),
            CaughtPart::Error => {
                return Ok((Scalar::error(), format!("{caught}.suppressed_part(0)")));
            }
            CaughtPart::Suppressed => {
                return Ok((Scalar::error(), format!("{caught}.suppressed_part(1)")));
            }
            CaughtPart::Errors => {
                let Some(array) = Scalar::array(Scalar::error()) else {
                    return invalid("error array type unavailable");
                };
                return Ok((array, format!("{caught}.aggregate_errors()")));
            }
            CaughtPart::Data => {
                return Ok((
                    Scalar::dynamic(),
                    format!("self::__tsr_dyn::reason_value(&{caught})"),
                ));
            }
            CaughtPart::DataText => {
                let (_, fallback) = self.error_part(caught, CaughtPart::Text)?;
                let text = self.must_propagate("__tsr_data.to_text()")?;
                Ok(format!(
                    "if let Some(__tsr_data) = self::__tsr_dyn::data(&{caught}) {{ {text} }} else {{ {fallback} }}"
                ))
            }
            CaughtPart::Typeof => Ok(format!("{caught}.typeof_reason()")),
            CaughtPart::IsError => {
                if self.data_reasons {
                    return Ok((
                        Scalar::Bool,
                        format!("self::__tsr_dyn::is_error(&{caught})"),
                    ));
                }
                return Ok((Scalar::Bool, format!("{caught}.reason().is_none()")));
            }
            CaughtPart::Symbol => {
                return Ok((
                    Scalar::symbol(),
                    format!("self::__tsr_symbol::Symbol::from_id({caught}.reason_symbol())"),
                ));
            }
            CaughtPart::Bigint => {
                return Ok((
                    Scalar::bigint(),
                    format!("self::__tsr_bigint::from_text(&{caught}.message)"),
                ));
            }
            CaughtPart::Number => return Ok((Scalar::F64, format!("{caught}.reason_number()"))),
            CaughtPart::Boolean => return Ok((Scalar::Bool, format!("{caught}.reason_boolean()"))),
            CaughtPart::Message => self.caught_field(caught, "message"),
            CaughtPart::Name => self.caught_field(caught, "name"),
            CaughtPart::MaybeMessage
            | CaughtPart::MaybeName
            | CaughtPart::MaybeStack
            | CaughtPart::SafeMessage
            | CaughtPart::SafeName
            | CaughtPart::SafeStack => {
                let field = match part {
                    CaughtPart::MaybeMessage | CaughtPart::SafeMessage => "message",
                    CaughtPart::MaybeStack | CaughtPart::SafeStack => "stack",
                    _ => "name",
                };
                let read = if field == "stack" {
                    self.caught_stack(caught)?
                } else {
                    self.caught_field(caught, field)?
                };
                let value = format!("{caught}.reason().is_none().then(|| {read})");
                let value = if self.data_reasons {
                    format!(
                        "if let Some(__tsr_data) = self::__tsr_dyn::data(&{caught}) {{ __tsr_data.reason_field(\"{field}\") }} else {{ {value} }}"
                    )
                } else {
                    value
                };
                let value = if matches!(
                    part,
                    CaughtPart::MaybeMessage | CaughtPart::MaybeName | CaughtPart::MaybeStack
                ) {
                    let check =
                        self.must_propagate(&format!("{caught}.check_property(\"{field}\")"))?;
                    format!("{{ {check}; {value} }}")
                } else {
                    value
                };
                return Ok((Scalar::OptionalText, value));
            }
            CaughtPart::ImplicitText => {
                let check = self.must_propagate(&format!("{caught}.check_text()"))?;
                let (_, text) = self.error_part(
                    caught,
                    if self.data_reasons {
                        CaughtPart::DataText
                    } else {
                        CaughtPart::Text
                    },
                )?;
                Ok(format!("{{ {check}; {text} }}"))
            }
            // (An error carries the `toString` its object's class declares.)
            CaughtPart::Text if self.error_root().is_none() || self.error_text.is_some() => {
                Ok(format!("{caught}.to_text()"))
            }
            CaughtPart::Text | CaughtPart::Header => Ok(format!(
                "self::__tsr_error::text(&{}, &{})",
                self.caught_field(caught, "name")?,
                self.caught_field(caught, "message")?
            )),
        }?;
        Ok((Scalar::Text, text))
    }

    pub(super) fn caught_expression(
        &self,
        expr: &Expr,
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        match expr {
            Expr::Caught { name, part } => {
                let caught = self.caught_binding(name, scope)?;
                self.error_part(caught, *part)
            }
            Expr::ErrorPart { value, part } => {
                // A dynamic value tested with `instanceof Error` may be plain data, whether or
                // not the program throws any.
                if let (CaughtPart::IsError, Expr::PrimitiveReason { value: held, .. }) =
                    (part, value.as_ref())
                    && self.expression(held, scope)?.ty == Scalar::dynamic()
                {
                    let value = self
                        .expression(value, scope)?
                        .expect(Scalar::error(), "rejection reason")?;
                    return Ok((
                        Scalar::Bool,
                        format!("self::__tsr_dyn::is_error(&({value}))"),
                    ));
                }
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::error(), "rejection reason")?;
                if matches!(
                    part,
                    CaughtPart::IsError
                        | CaughtPart::Typeof
                        | CaughtPart::Boolean
                        | CaughtPart::Number
                ) {
                    return self.error_part(&format!("({value})"), *part);
                }
                let reason = self.fresh_local_name("__tsr_reason", scope);
                let (ty, text) = self.error_part(&reason, *part)?;
                Ok((ty, format!("{{ let {reason} = {value}; {text} }}")))
            }
            Expr::ErrorSet {
                error,
                field,
                value,
            } => {
                let error = self
                    .expression(error, scope)?
                    .expect(Scalar::error(), "error")?;
                let value = self
                    .expression(value, scope)?
                    .expect(Scalar::Text, "an Error's name or message")?;
                self.error_set(&error, field, &value)
            }
            Expr::CaughtIs {
                name,
                class,
                builtin,
            } => {
                let caught = self.caught_binding(name, scope)?;
                let test = match (class, builtin) {
                    (Some(class), None) => {
                        let Some(info) = self.classes.get(class.as_str()) else {
                            return invalid(format!("unknown class {class}"));
                        };
                        let root = info.root.clone();
                        let error = self
                            .classes
                            .get(root.as_str())
                            .is_some_and(|root| root.error);
                        let object = if error {
                            Self::caught_object(caught, &root)
                        } else if self.data_reasons {
                            format!("self::__tsr_dyn::reason_object::<{root}>(&{caught})")
                        } else {
                            format!("{caught}.instance_object::<{root}>()")
                        };
                        format!(
                            "{object}.is_some_and(|object| object.with({}))",
                            self.instance_test(&root, class)?
                        )
                    }
                    (None, Some(builtin)) if builtin == "DOMException" => {
                        format!("{caught}.is_dom_exception()")
                    }
                    (None, Some(builtin)) => {
                        const BUILTINS: [&str; 8] = [
                            "TypeError",
                            "RangeError",
                            "SyntaxError",
                            "ReferenceError",
                            "EvalError",
                            "URIError",
                            "AggregateError",
                            "SuppressedError",
                        ];
                        if !BUILTINS.contains(&builtin.as_str()) {
                            return invalid(format!("unsupported error constructor {builtin}"));
                        }
                        let units = builtin.encode_utf16().collect::<Vec<_>>();
                        let built = format!("{caught}.is_builtin() && {caught}.name == {units:?}");
                        match self.subclass_of(caught, builtin)? {
                            // (Without parentheses of its own, which an `if` would not want.)
                            Some(thrown) => format!("::core::ops::BitOr::bitor({built}, {thrown})"),
                            None => built,
                        }
                    }
                    _ => return invalid("instanceof needs one class or built-in error"),
                };
                Ok((Scalar::Bool, test))
            }
            Expr::CaughtObject { name, ty } => {
                let caught = self.caught_binding(name, scope)?;
                let Some(root) = ty.class_name() else {
                    return invalid("a caught object must be a class instance");
                };
                let object = match self.classes.get(root.as_str()) {
                    Some(info) if info.error => Self::caught_object(caught, &root),
                    Some(_) if self.data_reasons => {
                        return Ok((
                            *ty,
                            format!(
                                "self::__tsr_dyn::reason_object::<{root}>(&{caught}).expect(\"the caught error is an instance of the narrowed class\")"
                            ),
                        ));
                    }
                    Some(_) => format!("{caught}.instance_object::<{root}>()"),
                    None => return invalid(format!("unknown class {root}")),
                };
                Ok((
                    *ty,
                    format!(
                        "{object}.cloned().expect(\"the caught error is an instance of the narrowed class\")"
                    ),
                ))
            }
            _ => invalid("expected a caught error expression"),
        }
    }
}

/// `break` or `continue` of the loop `in_loop`; `crossed` names the loop when the jump
/// crosses a `try` block.
pub(super) fn loop_statement(
    in_loop: Loop,
    is_break: bool,
    crossed: Option<usize>,
) -> Result<String> {
    Ok(match (in_loop, is_break, crossed) {
        (Loop::Outside, ..) => return invalid("loop control outside a loop"),
        (Loop::Plain, true, Some(id)) => format!("break '__tsr_loop_{id};"),
        (Loop::Plain, false, Some(id)) => format!("continue '__tsr_loop_{id};"),
        (Loop::Plain, true, None) => "break;".to_owned(),
        (Loop::Plain, false, None) => "continue;".to_owned(),
        (Loop::Labeled(label), true, _) => format!("break '__tsr_for_{label};"),
        (Loop::Labeled(label), false, _) => format!("break '__tsr_next_{label};"),
    })
}
