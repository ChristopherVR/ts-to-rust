//! Locals a suspended body keeps, moved into its frame while it waits.
//!
//! An async function's or a generator's body is a Rust future the cycle collector cannot see
//! into: a local it keeps across an `await` or a `yield` (`for (const c of [...this.children])
//! await c.ready;`) would hold its objects from outside, and a cycle through it would leak. When
//! the program has objects on cycles through suspended computations, the body moves those
//! locals into its frame (`__tsr_object::Frame::spill`) just before it suspends, and takes them
//! back as soon as it resumes; what holds the suspended body (a pending promise's reaction, a
//! waiting async function, a generator object) traces the frame.
//!
//! Only locals the body declared, owns and could hand to the collector are moved, and only
//! where moving cannot conflict with a borrow the body still holds. Anything else stays in
//! the future and counts as held from outside, so the collector stays exact.

use super::{Emitter, Local, Loop, Result, Scopes, is_fresh};
use crate::ir::{Expr, Scalar, Stmt};
use std::collections::HashSet;

/// The frame of a suspending body that captured nothing the collector traces, for the locals
/// it moves into it.
pub(super) const EMPTY_FRAME: &str =
    "let __tsr_frame = self::__tsr_object::Frame::new((), |_, _| {});";

/// A suspending body being emitted (see `Emitter::suspending`).
pub(super) struct Suspending {
    /// The first scope frame of the body.
    base: usize,
    /// The statements enclosing the code being emitted that belong to this body start here.
    statements: usize,
    /// Locals of the body that nested functions capture (they may borrow them).
    nested: HashSet<String>,
    /// How many closures enclosed the body (code inside a nested closure is not the body's).
    closures: usize,
    /// Whether the body moved locals into its frame at some suspension point.
    pub(super) used: bool,
}

/// A statement being emitted inside a suspending body.
pub(super) struct Enclosing {
    /// The `await` or `yield` that is the statement's whole value (evaluated before anything
    /// else of the statement), and the locals the statement still uses around it.
    head: Option<(usize, HashSet<String>)>,
    /// Every local the statement mentions.
    mentioned: HashSet<String>,
    /// Locals the statement borrows while its body runs (a loop's iterated collection).
    holds: HashSet<String>,
}

fn names(expr: &Expr) -> HashSet<String> {
    crate::effects::expression_names(expr)
        .into_iter()
        .map(str::to_owned)
        .collect()
}

fn suspends(expr: &Expr) -> bool {
    matches!(
        expr,
        Expr::Await { .. } | Expr::Yield { .. } | Expr::YieldFrom { .. }
    )
}

/// Where a `yield*` statement suspends (see `Emitter::spilling`): its delegate is evaluated
/// first, and nothing of the statement is used around its suspensions.
pub(super) const DELEGATION: usize = usize::MAX - 2;

impl Enclosing {
    fn of(node: &Stmt) -> Self {
        let mentioned = crate::effects::used_names(std::slice::from_ref(node))
            .into_iter()
            .map(str::to_owned)
            .collect();
        let head_of = |value: &Expr, around: HashSet<String>| {
            suspends(value).then_some((value as *const Expr as usize, around))
        };
        let head = match node {
            Stmt::Let { value, .. }
            | Stmt::Assign { value, .. }
            | Stmt::Expr { value }
            | Stmt::Return { value } => head_of(value, HashSet::new()),
            Stmt::Store { target, value } => {
                let around = match target {
                    crate::ir::Target::Field { object, .. } => names(object),
                    crate::ir::Target::Static { .. } => HashSet::new(),
                };
                head_of(value, around)
            }
            // A `yield` statement evaluates its value first, a `for await` step the iterator's
            // `next()`.
            Stmt::Yield { .. } => Some((usize::MAX, HashSet::new())),
            Stmt::GenStep { .. } => Some((usize::MAX - 1, HashSet::new())),
            Stmt::YieldFrom { .. } => Some((DELEGATION, HashSet::new())),
            _ => None,
        };
        let holds = match node {
            Stmt::ForOf { input, .. } | Stmt::ForOfMap { input, .. } => names(input),
            Stmt::If { test, .. } => names(test),
            _ => HashSet::new(),
        };
        Self {
            head,
            mentioned,
            holds,
        }
    }
}

impl Scopes {
    /// Marks the innermost binding of `name` as a local the body can move into its frame.
    pub(super) fn mark_spill(&mut self, name: &str) {
        while self.spills.len() < self.frames.len() {
            self.spills.push(HashSet::new());
        }
        if let Some(frame) = self.spills.get_mut(self.frames.len().wrapping_sub(1)) {
            frame.insert(name.to_owned());
        }
    }

    /// The visible marked locals of frames from `base` on: `(name, local, emitted)`.
    fn spillable(&self, base: usize) -> Vec<(String, Local, String)> {
        let mut found = Vec::new();
        for (index, marked) in self.spills.iter().enumerate().skip(base) {
            if index >= self.frames.len() {
                break;
            }
            for name in marked {
                let innermost = self
                    .frames
                    .iter()
                    .rposition(|frame| frame.contains_key(name.as_str()));
                if innermost == Some(index)
                    && let Some((local, emitted)) = self.frames[index].get(name.as_str())
                {
                    found.push((name.clone(), *local, emitted.clone()));
                }
            }
        }
        found.sort_by(|a, b| a.2.cmp(&b.2));
        found
    }
}

impl Emitter<'_> {
    /// Starts emitting a body that suspends, whose first scope frame is the innermost of
    /// `scope`, when the program has objects on cycles through suspended computations.
    pub(super) fn enter_suspending(&self, body: &[Stmt], scope: &Scopes) -> bool {
        if !self.traces_suspended() {
            return false;
        }
        let nested = crate::effects::nested_names(body)
            .into_iter()
            .map(str::to_owned)
            .collect();
        self.suspending.borrow_mut().push(Suspending {
            base: scope.frames.len().saturating_sub(1),
            statements: self.enclosing.borrow().len(),
            nested,
            // Its own, which `body_text` pushes.
            closures: self.captured.borrow().len() + 1,
            used: false,
        });
        true
    }

    /// Ends the body `enter_suspending` started: whether it moved locals into its frame.
    pub(super) fn leave_suspending(&self, entered: bool) -> bool {
        entered
            && self
                .suspending
                .borrow_mut()
                .pop()
                .is_some_and(|suspending| suspending.used)
    }

    /// Whether a local of type `ty` declared now is one the body may move into its frame: a
    /// value the collector traces, in a suspending body.
    pub(super) fn spills_locals_of(&self, ty: crate::ir::Scalar) -> bool {
        !self.suspending.borrow().is_empty() && self.frame_trace(ty, "_").is_some()
    }

    /// The statements tracing a local `name` of type `ty` declared now, never reassigned,
    /// when nested functions capture it in a suspending body: it goes in a cell the body owns
    /// and its frame traces (`Frame::local`), which the body and the functions borrow, since
    /// the body cannot move it into its frame while they may borrow it.
    pub(super) fn frame_local(&self, name: &str, ty: Scalar) -> Option<Vec<String>> {
        let mut suspending = self.suspending.borrow_mut();
        let body = suspending.last_mut()?;
        if body.closures != self.captured.borrow().len()
            || !body.nested.contains(name)
            || !ty.is_class()
        {
            return None;
        }
        let lines = self.frame_trace(ty, "__tsr_v")?;
        body.used = true;
        Some(lines)
    }

    /// Records `node` as enclosing what is emitted next, inside a suspending body.
    pub(super) fn enter_statement(&self, node: &Stmt) -> bool {
        if self.suspending.borrow().is_empty() {
            return false;
        }
        self.enclosing.borrow_mut().push(Enclosing::of(node));
        true
    }

    pub(super) fn leave_statement(&self, entered: bool) {
        if entered {
            self.enclosing.borrow_mut().pop();
        }
    }

    /// The innermost enclosing statement no longer borrows the locals it tested or iterated
    /// (an `if` condition's temporaries end before its branches; a loop iterating a copy, see
    /// `spilled_loop`).
    pub(super) fn release_iterated(&self) {
        if let Some(enclosing) = self.enclosing.borrow_mut().last_mut() {
            enclosing.holds.clear();
        }
    }

    /// The locals to move into the frame around the suspension `at` (the address of the
    /// `await` or `yield` expression, or `usize::MAX` for a `yield` statement): emitted names
    /// with the statements tracing each.
    fn spilled(
        &self,
        at: usize,
        scope: &Scopes,
        extra: &[(&str, Scalar)],
    ) -> Vec<(String, Vec<String>)> {
        let suspending = self.suspending.borrow();
        let Some(body) = suspending.last() else {
            return Vec::new();
        };
        // Locals of the emitted code itself (a `yield*` delegate), which nothing borrows.
        let mut spilled = Vec::new();
        for (emitted, ty) in extra {
            let position = spilled.len();
            if let Some(lines) = self.frame_trace(*ty, &format!("__tsr_s.{position}")) {
                spilled.push(((*emitted).to_owned(), lines));
            }
        }
        // A lock or an element read in place borrows locals across statements.
        if self.held.borrow().is_some() || !self.aliases.borrow().is_empty() {
            return spilled;
        }
        let enclosing = self.enclosing.borrow();
        let Some(enclosing) = enclosing.get(body.statements..) else {
            return spilled;
        };
        let Some(innermost) = enclosing.last() else {
            return spilled;
        };
        let mut excluded: HashSet<&str> = body.nested.iter().map(String::as_str).collect();
        for statement in enclosing {
            excluded.extend(statement.holds.iter().map(String::as_str));
        }
        match &innermost.head {
            Some((head, around)) if *head == at => {
                excluded.extend(around.iter().map(String::as_str));
            }
            _ => excluded.extend(innermost.mentioned.iter().map(String::as_str)),
        }
        let moving = self.moving.borrow();
        let move_now = self.move_now.borrow();
        for (name, local, emitted) in scope.spillable(body.base) {
            if local.borrowed
                || excluded.contains(name.as_str())
                || moving.iter().any(|(_, moved)| *moved == emitted)
                || move_now.contains(&emitted)
            {
                continue;
            }
            let position = spilled.len();
            if let Some(lines) = self.frame_trace(local.ty, &format!("__tsr_s.{position}")) {
                spilled.push((emitted, lines));
            }
        }
        spilled
    }

    /// `suspend` (code that evaluates `value`, the awaited promise or the yielded value, into
    /// `__tsr_p` first, then suspends on it and evaluates to `__tsr_r`) with the body's
    /// locals moved into its frame while it is suspended. `None` when nothing moves.
    pub(super) fn spilling(
        &self,
        at: usize,
        scope: &Scopes,
        value: Option<&str>,
        suspend: &str,
        result: &str,
    ) -> Option<String> {
        self.spilling_with(at, scope, &[], value, suspend, result)
    }

    /// `spilling`, also moving `extra` (locals of the emitted code: emitted name and type, a
    /// mutable binding) into the frame.
    pub(super) fn spilling_with(
        &self,
        at: usize,
        scope: &Scopes,
        extra: &[(&str, Scalar)],
        value: Option<&str>,
        suspend: &str,
        result: &str,
    ) -> Option<String> {
        let spilled = self.spilled(at, scope, extra);
        if spilled.is_empty() {
            return None;
        }
        if let Some(body) = self.suspending.borrow_mut().last_mut() {
            body.used = true;
        }
        let locals = spilled
            .iter()
            .map(|(emitted, _)| format!("{emitted},"))
            .collect::<String>();
        let trace = spilled
            .iter()
            .flat_map(|(_, lines)| lines.iter().map(|line| format!("\n{line}")))
            .collect::<String>();
        let restore = spilled
            .iter()
            .enumerate()
            .map(|(position, (emitted, _))| format!(" {emitted} = __tsr_v.{position};"))
            .collect::<String>();
        let value = value
            .map(|value| format!("let __tsr_p = {value}; "))
            .unwrap_or_default();
        Some(format!(
            "{{ {value}let __tsr_k = __tsr_frame.spill(({locals}), |__tsr_s, __tsr_tracer| {{{trace}\n}}); let __tsr_r = {suspend}; #[allow(unused_assignments)] {{ let __tsr_v = __tsr_k.restore();{restore} }} {result} }}"
        ))
    }

    /// `for...of` over an array whose elements the collector traces, in a suspending body: the
    /// loop iterates a copy of the array by index, the copy and the element being locals the
    /// body can move into its frame, instead of borrowing a temporary for the whole loop.
    /// Returns whether it emitted the loop.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn spilled_loop(
        &self,
        name: &str,
        mutable: bool,
        input: &Expr,
        body: &[Stmt],
        labels: &[String],
        scope: &mut Scopes,
        result: Scalar,
        depth: usize,
    ) -> Result<bool> {
        if self.suspending.borrow().is_empty() {
            return Ok(false);
        }
        let ty = self.expression_type(input, scope)?;
        let Some(element) = ty.element() else {
            return Ok(false);
        };
        if !ty.is_sequence() || ty.typed().is_some() || !self.spills_locals_of(element) {
            return Ok(false);
        }
        let items = if is_fresh(input) {
            self.expression(input, scope)?
                .expect(ty, "iterated array")?
        } else {
            format!("{}.to_vec()", self.array_view(input, scope)?)
        };
        let used = {
            let mut names = crate::effects::used_names(body);
            names.extend(crate::effects::nested_names(body));
            names.contains(name)
        };
        self.release_iterated();
        self.line(depth, "{");
        scope.enter();
        let outcome = (|| {
            let copy = self.fresh_local_name("__tsr_items", scope);
            let local = Local {
                ty,
                mutable: true,
                borrowed: false,
            };
            scope.bind(&copy, local, copy.clone())?;
            scope.mark_spill(&copy);
            let index = self.fresh_local_name("__tsr_at", scope);
            let counter = Local {
                ty: Scalar::F64,
                mutable: true,
                borrowed: false,
            };
            scope.bind(&index, counter, index.clone())?;
            self.line(
                depth + 1,
                &format!("#[allow(unused_mut)] let mut {copy}: {ty} = {items};"),
            );
            self.line(depth + 1, &format!("let mut {index}: usize = 0;"));
            scope.enter();
            let outcome = (|| {
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty: element,
                        mutable,
                        borrowed: false,
                    },
                )?;
                scope.mark_spill(name);
                let emitted = self.emitted_name(name, scope).to_owned();
                let header = self.output.borrow().len();
                self.line(depth + 1, &format!("while {index} < {copy}.len() {{"));
                if used {
                    self.line(
                        depth + 2,
                        &format!(
                            "#[allow(unused_mut)] let mut {emitted}: {element} = {copy}[{index}].clone();"
                        ),
                    );
                }
                self.line(depth + 2, &format!("{index} += 1;"));
                self.loop_body(header, depth + 1, Loop::Plain, labels, || {
                    self.block(body, scope, result, depth + 1, Loop::Plain)
                })?;
                self.line(depth + 1, "}");
                Ok(())
            })();
            scope.exit();
            outcome
        })();
        scope.exit();
        self.line(depth, "}");
        outcome.map(|()| true)
    }
}
