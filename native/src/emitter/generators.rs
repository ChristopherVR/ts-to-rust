//! Generators and iteration. A generator function's body is a Rust `async` block driven by the
//! embedded generator runtime (native/src/generator_runtime.rs, `__tsr_gen`): `yield value` is
//! `__tsr_co.suspend(value).await`, and each `next()` polls the block once, so the body runs
//! lazily from one `yield` to the next exactly as JavaScript runs it. Like an async body, it
//! owns copies of what it captures (see `captures` in promises.rs); the frontend rejects
//! captures that could change while the generator is alive.
//!
//! A `for...of` over an iterator is lowered by the frontend into a loop of `GenStep`s inside a
//! `try` statement that calls `return()` on an early exit (`break`, `return`, a throw), as
//! JavaScript's IteratorClose does.

use super::{Emitter, Local, Rendered, Result, Scopes, invalid};
use crate::ir::{Expr, Scalar, Stmt};
use std::cell::RefCell;

const GEN: &str = "self::__tsr_gen";
/// The body's end of its generator's channel.
const CO: &str = "__tsr_co";

/// Emitter state for generators.
#[derive(Default)]
pub(super) struct GeneratorState {
    /// The value types of the generator bodies being emitted, innermost last (`yield` is valid
    /// when it is not empty).
    yields: RefCell<Vec<Scalar>>,
}

impl Emitter<'_> {
    /// Generator expressions (see `Expr::Generator` and the variants after it).
    pub(super) fn generator_expression(
        &self,
        expr: &Expr,
        scope: &Scopes,
        propagate: bool,
    ) -> Result<Rendered> {
        let resume = |call: String| {
            if propagate {
                self.must_propagate(&call)
            } else {
                Ok(call)
            }
        };
        let (ty, rust) = match expr {
            Expr::Generator { yields, body, owns } => {
                let ty = generator_of(*yields)?;
                let (prelude, mut inner, opening) = self.captures(body, scope, *owns, true)?;
                self.generators.yields.borrow_mut().push(*yields);
                let text = self.body_text(body, &mut inner, Scalar::Void, false, &opening);
                self.generators.yields.borrow_mut().pop();
                let text = text?;
                let made =
                    format!("{GEN}::Gen::<{yields}>::new(move |{CO}| async move {{\n{text}}})");
                let rust = if prelude.is_empty() {
                    made
                } else {
                    format!("{{ {} {made} }}", prelude.join(" "))
                };
                (ty, rust)
            }
            Expr::GenNext { input } => {
                if let Some(first) = self.first_entry(input, scope)? {
                    return Ok(first);
                }
                let (receiver, ty) = self.generator_receiver(input, scope)?;
                let Some(value) = ty.yielded().and_then(Scalar::optional) else {
                    return invalid(format!("next() of {ty}"));
                };
                (value, resume(format!("{receiver}.next()"))?)
            }
            Expr::GenReturn { input } => {
                let (receiver, _) = self.generator_receiver(input, scope)?;
                let call = resume(format!("{receiver}.finish()"))?;
                (Scalar::Void, format!("{{ {call}; }}"))
            }
            Expr::GenDrain { input } => {
                let (receiver, ty) = self.generator_receiver(input, scope)?;
                let Some(items) = ty.yielded().and_then(Scalar::array) else {
                    return invalid(format!("spread of {ty}"));
                };
                (items, resume(format!("{receiver}.drain()"))?)
            }
            Expr::GenFromArray { input } => {
                let ty = self.expression_type(input, scope)?;
                let Some(element) = ty.element() else {
                    return invalid(format!("an iterator over {ty}"));
                };
                let items = if super::is_fresh(input) {
                    self.expression(input, scope)?.rust
                } else {
                    format!("{}.to_vec()", self.array_view(input, scope)?)
                };
                (
                    generator_of(element)?,
                    format!("{GEN}::Gen::<{element}>::from_vec({items})"),
                )
            }
            _ => return invalid("expected a generator expression"),
        };
        Ok(Rendered { ty, rust })
    }

    /// `map.keys().next()` (or `values()`, or a Set's): the first entry, read in place.
    fn first_entry(&self, input: &Expr, scope: &Scopes) -> Result<Option<Rendered>> {
        let Expr::GenFromArray { input } = input else {
            return Ok(None);
        };
        let (Expr::MapKeys { input: map } | Expr::MapValues { input: map }) = &**input else {
            return Ok(None);
        };
        let (map_place, ty) = self.receiver(map, scope)?;
        let Some(key) = ty.map_key() else {
            return invalid("keys and values require a Map or a Set");
        };
        let (element, method) = match (&**input, ty.map_value()) {
            (Expr::MapValues { .. }, Some(value)) => (value, "values"),
            (_, Some(_)) => (key, "keys"),
            (_, None) => (key, "iter"),
        };
        let Some(ty) = Scalar::optional(element) else {
            return invalid(format!("next() of an iterator of {element}"));
        };
        Ok(Some(Rendered {
            ty,
            rust: format!("{map_place}.{method}().next().cloned()"),
        }))
    }

    /// An iterator operand, borrowed in place when it is a local or a field.
    fn generator_receiver(&self, input: &Expr, scope: &Scopes) -> Result<(String, Scalar)> {
        let (receiver, ty) = self.receiver(input, scope)?;
        if ty.yielded().is_none() {
            return invalid(format!("expected an iterator, got {ty}"));
        }
        Ok((receiver, ty))
    }

    /// The type a `yield` in the generator body being emitted gives out.
    fn yield_type(&self) -> Result<Scalar> {
        self.generators
            .yields
            .borrow()
            .last()
            .copied()
            .map_or_else(|| invalid("yield outside a generator"), Ok)
    }

    /// `return` out of the generator body from a `yield` resumed by `return()`: through the
    /// enclosing `finally` blocks, if any.
    fn generator_return(&self) -> String {
        self.return_jump(None)
            .unwrap_or_else(|| self.direct_return(None))
    }

    /// `yield`, `yield*` and the step of a `for...of` over an iterator.
    pub(super) fn generator_statement(
        &self,
        node: &Stmt,
        scope: &mut Scopes,
        depth: usize,
    ) -> Result<()> {
        match node {
            Stmt::Yield { value } => {
                let ty = self.yield_type()?;
                let value = if ty == Scalar::unit() {
                    "()".to_owned()
                } else {
                    self.owned_value(value, scope)?
                        .expect(ty, "yielded value")?
                };
                // A separate `let` keeps the `if` from collapsing into an enclosing one.
                self.line(
                    depth,
                    &format!("let __tsr_returning = {CO}.suspend({value}).await;"),
                );
                self.line(depth, "if __tsr_returning {");
                self.line(depth + 1, &self.generator_return());
                self.line(depth, "}");
            }
            Stmt::YieldFrom { input } => {
                let ty = self.yield_type()?;
                let input_ty = self.expression_type(input, scope)?;
                if input_ty.element() == Some(ty) {
                    // An array's values (an array iterator has no `return()`).
                    let items = format!("{}.to_vec()", self.array_view(input, scope)?);
                    self.line(depth, &format!("for __tsr_value in {items} {{"));
                    self.line(depth + 1, &format!("if {CO}.suspend(__tsr_value).await {{"));
                    self.line(depth + 2, &self.generator_return());
                    self.line(depth + 1, "}");
                    self.line(depth, "}");
                    return Ok(());
                }
                if input_ty.yielded() != Some(ty) {
                    return invalid(format!("yield* of {input_ty} in a generator of {ty}"));
                }
                // Delegation: `return()` of the outer generator is forwarded to the inner one,
                // which may still yield from a `finally` block.
                let inner = self.expression(input, scope)?.rust;
                let next = self.must_propagate("__tsr_inner.next()")?;
                let finish = self.must_propagate("__tsr_inner.finish()")?;
                self.line(depth, "{");
                self.line(depth + 1, &format!("let __tsr_inner = {inner};"));
                self.line(depth + 1, &format!("let mut __tsr_step = {next};"));
                self.line(
                    depth + 1,
                    "while let ::core::option::Option::Some(__tsr_value) = __tsr_step {",
                );
                self.line(
                    depth + 2,
                    &format!("__tsr_step = if {CO}.suspend(__tsr_value).await {{"),
                );
                self.line(depth + 3, &format!("let __tsr_left = {finish};"));
                self.line(depth + 3, "if __tsr_left.is_none() {");
                self.line(depth + 4, &self.generator_return());
                self.line(depth + 3, "}");
                self.line(depth + 3, "__tsr_left");
                self.line(depth + 2, "} else {");
                self.line(depth + 3, &next);
                self.line(depth + 2, "};");
                self.line(depth + 1, "}");
                self.line(depth, "}");
            }
            Stmt::GenStep {
                iter,
                name,
                mutable,
            } => {
                let Some(ty) = scope.get(iter).and_then(|local| local.ty.yielded()) else {
                    return invalid(format!("{iter} is not an iterator local"));
                };
                let iter = self.emitted_name(iter, scope).to_owned();
                let next = self.must_propagate(&format!("{iter}.next()"))?;
                self.bind_local(
                    scope,
                    name,
                    Local {
                        ty,
                        mutable: *mutable,
                        borrowed: false,
                    },
                )?;
                let qualifier = if *mutable { "mut " } else { "" };
                let name = self.emitted_name(name, scope);
                self.line(
                    depth,
                    &format!(
                        "let ::core::option::Option::Some({qualifier}{name}) = {next} else {{ break; }};"
                    ),
                );
            }
            _ => return invalid("expected a generator statement"),
        }
        Ok(())
    }
}

fn generator_of(value: Scalar) -> Result<Scalar> {
    Scalar::generator(value)
        .map_or_else(|| invalid(format!("a generator cannot yield {value}")), Ok)
}
