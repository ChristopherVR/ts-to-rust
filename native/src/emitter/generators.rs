//! Generators and iteration. A generator function's body is a Rust `async` block driven by the
//! embedded generator runtime (native/src/generator_runtime.rs, `__tsr_gen`): `yield value` is
//! `__tsr_co.suspend(value).await`, and each `next()` polls the block once, so the body runs
//! lazily from one `yield` to the next exactly as JavaScript runs it. A suspended `yield`
//! resolves to how the body is resumed: with the value `next(value)` sends, or with a return or
//! throw completion (`return(value)`, `throw(error)`), which the body carries out from the
//! `yield` through its `finally` blocks. Like an async body, it owns copies of what it captures
//! (see `captures` in promises.rs); the frontend rejects captures that could change while the
//! generator is alive.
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
    /// The types of the generator bodies being emitted, innermost last (`yield` is valid when
    /// it is not empty).
    bodies: RefCell<Vec<Scalar>>,
}

/// The parts of a (synchronous) generator type: yielded, returned and sent value types.
fn parts(ty: Scalar) -> Result<(Scalar, Scalar, Scalar)> {
    match ty.generator_parts() {
        Some((yields, returns, sent, false)) => Ok((yields, returns, sent)),
        _ => invalid(format!("expected a generator, got {ty}")),
    }
}

/// The parts of a generator or async generator type, and whether it is async.
fn any_parts(ty: Scalar) -> Result<(Scalar, Scalar, Scalar, bool)> {
    ty.generator_parts()
        .map_or_else(|| invalid(format!("expected a generator, got {ty}")), Ok)
}

const ASYNC: &str = "self::__tsr_async";

/// Makes an entry (a tuple record or a two-element array) from its key and value.
type MakeEntry = dyn Fn(&str, &str) -> String;
const AGEN: &str = "self::__tsr_agen";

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
            Expr::Generator {
                ty,
                body,
                owns,
                bind,
            } => {
                let (_, returns, _, is_async) = any_parts(*ty)?;
                // A bound value the collector traces goes in the frame with the captured ones.
                let traced_bind = bind
                    .as_ref()
                    .filter(|bound| self.frame_trace(bound.ty, "_").is_some());
                let mut bound_scope = scope.clone();
                let mut bound_line = None;
                if let Some(bound) = traced_bind {
                    let value = self
                        .owned_value(&bound.value, scope)?
                        .expect(bound.ty, "bound value")?;
                    bound_scope.enter();
                    bound_scope.bind(
                        &bound.name,
                        Local {
                            ty: bound.ty,
                            mutable: false,
                            borrowed: false,
                        },
                        bound.name.clone(),
                    )?;
                    bound_line = Some(format!("let {} = {value};", bound.name));
                }
                // A generator object traces its frame while its body is suspended.
                let (mut prelude, mut inner, opening, mut framed) =
                    self.framed_captures(body, &bound_scope, *owns, true, true)?;
                if let Some(line) = bound_line {
                    prelude.insert(0, line);
                }
                if let Some(bound) = bind.as_ref().filter(|_| traced_bind.is_none()) {
                    let value = self
                        .owned_value(&bound.value, scope)?
                        .expect(bound.ty, "bound value")?;
                    let name = bound.name.clone();
                    prelude.push(format!("let {name} = {value};"));
                    inner.bind(
                        &bound.name,
                        Local {
                            ty: bound.ty,
                            mutable: false,
                            borrowed: false,
                        },
                        name,
                    )?;
                }
                self.generators.bodies.borrow_mut().push(*ty);
                let suspending = self.enter_suspending(body, &inner);
                let text = self.body_text(body, &mut inner, returns, is_async, &opening);
                if self.leave_suspending(suspending) && !framed {
                    // A frame for the locals the body moves into it while it is suspended.
                    prelude.push(super::spills::EMPTY_FRAME.to_owned());
                    framed = true;
                }
                self.generators.bodies.borrow_mut().pop();
                let text = text?;
                let made = if framed {
                    format!(
                        "<{ty}>::new_traced(__tsr_frame.share(), move |{CO}| async move {{\n{text}}})"
                    )
                } else {
                    format!("<{ty}>::new(move |{CO}| async move {{\n{text}}})")
                };
                let rust = if prelude.is_empty() {
                    made
                } else {
                    format!("{{ {} {made} }}", prelude.join(" "))
                };
                (*ty, rust)
            }
            Expr::GenIterable {
                name,
                ty,
                value,
                make,
            } => {
                let value = self
                    .owned_value(value, scope)?
                    .expect(*ty, "iterable value")?;
                let mut inner = scope.clone();
                inner.enter();
                inner.bind(
                    name,
                    Local {
                        ty: *ty,
                        mutable: false,
                        borrowed: false,
                    },
                    name.clone(),
                )?;
                let made = self.expression(make, &inner)?;
                (
                    made.ty,
                    format!(
                        "{{ let {name} = {value}; <{}>::iterable(move || {{ let {name} = {name}.clone(); Ok({}) }}) }}",
                        made.ty, made.rust
                    ),
                )
            }
            Expr::GenIterate { input } => {
                let (receiver, ty) = self.receiver(input, scope)?;
                if ty.generator_parts().is_none() {
                    return invalid(format!("expected an iterator, got {ty}"));
                }
                (ty, resume(format!("{receiver}.iterate()"))?)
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
            Expr::GenTake { input, count } => {
                let (receiver, ty) = self.receiver(input, scope)?;
                let Some(array) = ty.yielded().and_then(Scalar::array) else {
                    return invalid(format!("destructuring of {ty}"));
                };
                (array, resume(format!("{receiver}.take_first({count})"))?)
            }
            Expr::GenReturn { input } => {
                let (receiver, ty) = self.receiver(input, scope)?;
                if let Some((_, _, _, true)) = ty.generator_parts() {
                    // AsyncIteratorClose: awaits the result.
                    let close = self.must_propagate(&format!("{receiver}.close()"))?;
                    let call = self.must_propagate(&format!("{ASYNC}::wait(__tsr_close).await"))?;
                    return Ok(Rendered {
                        ty: Scalar::Void,
                        rust: format!(
                            "if let ::core::option::Option::Some(__tsr_close) = {close} {{ {call}; }}"
                        ),
                    });
                }
                let (receiver, _) = self.generator_receiver(input, scope)?;
                let call = resume(format!("{receiver}.finish()"))?;
                (Scalar::Void, format!("{{ {call}; }}"))
            }
            Expr::GenAsyncFrom { input } => self.async_source(input, scope, false)?,
            Expr::GenResume {
                input,
                method,
                value,
                ty,
            } => {
                return self.generator_resume(
                    input,
                    method,
                    value.as_deref(),
                    *ty,
                    scope,
                    propagate,
                );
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
            Expr::GenMethods {
                ty,
                next,
                ret,
                throw,
            } => {
                let (yields, returns, sent, is_async) = any_parts(*ty)?;
                let mut convert = "::core::convert::identity";
                let mut method = |value: &Expr, input: Scalar| -> Result<String> {
                    let func = self.expression(value, scope)?;
                    let (takes_input, result) = match func.ty.func_signature() {
                        Some((params, result)) if params.is_empty() => (false, result),
                        Some((params, result)) if params == [input] => (true, result),
                        _ => return invalid(format!("an iterator method of type {}", func.ty)),
                    };
                    let result = if is_async {
                        let Some(inner) = result.promised() else {
                            return invalid("an async iterator method must return a promise");
                        };
                        inner
                    } else {
                        result
                    };
                    let map = if Scalar::step(yields, returns) == Some(result) {
                        ""
                    } else if returns == Scalar::Void && Scalar::optional(yields) == Some(result) {
                        convert = "self::__tsr_gen::Step::from_option";
                        ".map(self::__tsr_gen::Step::from_option)"
                    } else {
                        return invalid(format!("an iterator method returning {result}"));
                    };
                    let map = if is_async { "" } else { map };
                    // A returned string, for example, nests Vec inside Option,
                    // Step, Promise and the method closure's Result.
                    let allow = if result.step_parts().is_some()
                        && (is_async || returns.defined().and_then(Scalar::promised).is_some())
                    {
                        "#[allow(clippy::type_complexity)] "
                    } else {
                        ""
                    };
                    // The wrapper holds the whole function value: its environment handle (a
                    // closure's captures the collector traces) lives as long as the method.
                    let (param, arg) = if takes_input {
                        ("arg", "arg")
                    } else {
                        ("_", "")
                    };
                    let call = format!(
                        "::std::sync::Arc::new(move |{param}| {{ let __tsr_method = &__tsr_method; (__tsr_method.0)({arg}){map} }})"
                    );
                    Ok(format!(
                        "{{ {allow}let __tsr_method = {}; {call} }}",
                        func.rust
                    ))
                };
                let next = method(next, sent)?;
                let mut optional = |value: Option<&Expr>, input| -> Result<String> {
                    Ok(match value {
                        Some(value) => {
                            format!("::core::option::Option::Some({})", method(value, input)?)
                        }
                        None => "::core::option::Option::None".to_owned(),
                    })
                };
                let ret = optional(ret.as_deref(), returns)?;
                let throw = optional(throw.as_deref(), Scalar::error())?;
                let made = if is_async {
                    format!(
                        "{AGEN}::AsyncGen::<{yields}, {returns}, {sent}>::from_methods({next}, {ret}, {throw}, {convert})"
                    )
                } else {
                    format!(
                        "{GEN}::Gen::<{yields}, {returns}, {sent}>::from_methods({next}, {ret}, {throw})"
                    )
                };
                (*ty, made)
            }
            Expr::GenEntries { input, entry, part }
                if self.expression_type(input, scope)?
                    == Scalar::host(crate::types::Host::UrlSearchParams) =>
            {
                let project = match part.as_deref() {
                    Some("keys") if *entry == Scalar::Text => "|(key, _, _)| key",
                    Some("values") if *entry == Scalar::Text => "|(_, value, _)| value",
                    None if entry.element() == Some(Scalar::Text) => {
                        "|(key, value, _)| ::std::vec![key, value]"
                    }
                    _ => return invalid("invalid URLSearchParams iterator projection"),
                };
                let source = self.expression(input, scope)?.rust;
                (
                    generator_of(*entry)?,
                    format!(
                        "{GEN}::Gen::<{entry}>::from_items(({source}).entries().map({project}))"
                    ),
                )
            }
            Expr::GenEntries { part: Some(_), .. } => {
                return invalid("only URLSearchParams supports an iterator projection");
            }
            Expr::GenEntries {
                input,
                entry,
                part: None,
            } => {
                let ty = self.expression_type(input, scope)?;
                // A tuple record, or an array of two values of one type.
                let (types, make): ((Scalar, Scalar), Box<MakeEntry>) =
                    if let Some(element) = entry.element() {
                        (
                            (element, element),
                            Box::new(|key, value| format!("::std::vec![{key}, {value}]")),
                        )
                    } else {
                        let fields = entry
                            .record_name()
                            .and_then(|name| self.records.get(name.as_str()).map(|d| (name, d)))
                            .filter(|(_, declared)| declared.len() == 2);
                        let Some((name, declared)) = fields else {
                            return invalid(format!("entries as {entry}"));
                        };
                        let (first, second) = (declared[0].1.clone(), declared[1].1.clone());
                        (
                            (declared[0].0.ty, declared[1].0.ty),
                            Box::new(move |key, value| {
                                format!("{name} {{ {first}: {key}, {second}: {value} }}")
                            }),
                        )
                    };
                let (actual, entries) = if let Some(element) = ty.element() {
                    let items = if super::is_fresh(input) {
                        self.expression(input, scope)?.rust
                    } else {
                        format!("{}.to_vec()", self.array_view(input, scope)?)
                    };
                    (
                        (Scalar::F64, element),
                        format!(
                            "{items}.into_iter().enumerate().map(|(__tsr_index, __tsr_value)| {})",
                            make("__tsr_index as f64", "__tsr_value")
                        ),
                    )
                } else if let Some(map_key) = ty.map_key() {
                    let (map, _) = self.receiver(input, scope)?;
                    match ty.map_value() {
                        Some(map_value) => (
                            (map_key, map_value),
                            format!(
                                "{{ let __tsr_map = {}; __tsr_map.key_list().into_iter().zip(__tsr_map.value_list()) }}.map(|(__tsr_key, __tsr_value)| {})",
                                super::lend(&map),
                                make("__tsr_key", "__tsr_value")
                            ),
                        ),
                        None => (
                            (map_key, map_key),
                            format!(
                                "{map}.value_list().into_iter().map(|__tsr_value| {})",
                                make("::core::clone::Clone::clone(&__tsr_value)", "__tsr_value")
                            ),
                        ),
                    }
                } else {
                    return invalid(format!("entries() of {ty}"));
                };
                if actual != types {
                    return invalid(format!("entries() of {ty} as {entry}"));
                }
                (
                    generator_of(*entry)?,
                    format!("{GEN}::Gen::<{entry}>::from_vec({entries}.collect())"),
                )
            }
            Expr::GenErase { input } => {
                let (receiver, ty) = self.generator_receiver(input, scope)?;
                let (yields, ..) = parts(ty)?;
                (generator_of(yields)?, format!("{receiver}.erased()"))
            }
            Expr::Yield { value } => {
                let (yields, returns, sent, _) = any_parts(self.body_type()?)?;
                if sent == Scalar::unit() {
                    return invalid("the value of a yield in a generator sent nothing");
                }
                let value = self
                    .owned_value(value, scope)?
                    .expect(yields, "yielded value")?;
                let at = expr as *const Expr as usize;
                (sent, self.resumed(&value, returns, true, (at, scope))?)
            }
            Expr::YieldFrom { input } => {
                let at = expr as *const Expr as usize;
                let (returned, text) = self.delegation(input, scope, at)?;
                // A delegate without a return value completes with JavaScript undefined.
                let result = if returned == Scalar::Void {
                    Scalar::unit()
                } else {
                    returned
                };
                (result, text)
            }
            Expr::StepNew { ty, done, value } => {
                let Some((yields, returns)) = ty.step_parts() else {
                    return invalid(format!("an iterator result of {ty}"));
                };
                let target = if *done { returns } else { yields };
                let value = match value {
                    Some(value) => self
                        .owned_value(value, scope)?
                        .expect(target, "iterator result value")?,
                    None => undefined(target),
                };
                let variant = if *done { "Done" } else { "Yield" };
                (*ty, format!("{GEN}::Step::{variant}({value})"))
            }
            Expr::StepDone { input } => {
                let (receiver, ty) = self.receiver(input, scope)?;
                if ty.step_parts().is_none() {
                    return invalid(format!("done of {ty}"));
                }
                (Scalar::Bool, format!("{receiver}.done()"))
            }
            Expr::StepValue { input, part } => {
                let value = self.owned_value(input, scope)?;
                let Some((yields, returns)) = value.ty.step_parts() else {
                    return invalid(format!("value of {}", value.ty));
                };
                let step = value.rust;
                match part.as_str() {
                    "yield" => (yields, format!("{step}.into_yielded()")),
                    "return" if returns != Scalar::Void => {
                        (returns, format!("{step}.into_returned()"))
                    }
                    "value" if yields == returns => (yields, format!("{step}.into_value()")),
                    "either" if Scalar::optional(yields) == Some(returns) => {
                        (returns, format!("{step}.into_either()"))
                    }
                    "option" if returns == Scalar::Void => {
                        let Some(ty) =
                            Scalar::optional(yields).filter(|_| yields.defined().is_none())
                        else {
                            return invalid(format!("value of {}", value.ty));
                        };
                        (ty, format!("{step}.into_option()"))
                    }
                    _ => return invalid(format!("{part} value of {}", value.ty)),
                }
            }
            _ => return invalid("expected a generator expression"),
        };
        Ok(Rendered { ty, rust })
    }

    /// `iterator.next(value)`, `.return(value)`, `.throw(error)`.
    fn generator_resume(
        &self,
        input: &Expr,
        method: &str,
        value: Option<&Expr>,
        ty: Scalar,
        scope: &Scopes,
        propagate: bool,
    ) -> Result<Rendered> {
        let (receiver, input_ty) = self.receiver(input, scope)?;
        let (yields, returns, sent, is_async) = any_parts(input_ty)?;
        let step = Scalar::step(yields, returns);
        let option = Scalar::optional(yields)
            .filter(|_| yields.defined().is_none() && returns == Scalar::Void);
        let promised = step.and_then(Scalar::promise).filter(|_| is_async);
        let valid = if is_async {
            Some(ty) == promised || Some(ty) == option.and_then(Scalar::promise)
        } else {
            Some(ty) == step || Some(ty) == option
        };
        if !valid {
            return invalid(format!("{method}() of {input_ty} as {ty}"));
        }
        let argument = |target: Scalar| -> Result<String> {
            match value {
                Some(value) if target != Scalar::Void && target != Scalar::unit() => {
                    self.owned_value(value, scope)?.expect(target, "sent value")
                }
                Some(_) => invalid(format!("{method}() of {input_ty} takes no value")),
                None => Ok(undefined(target)),
            }
        };
        let mut request = "request";
        let how = match (method, value) {
            ("return", Some(value))
                if is_async && self.expression_type(value, scope)?.promised().is_some() =>
            {
                let arg = self.owned_value(value, scope)?;
                let inner = arg.ty.promised().expect("checked above");
                if inner != returns && Some(inner) != returns.defined() {
                    return invalid(format!("cannot return {} to {input_ty}", arg.ty));
                }
                request = "request_return";
                arg.rust
            }
            ("next", _) => format!("{GEN}::Resume::Next({})", argument(sent)?),
            ("return", _) => format!("{GEN}::Resume::Return({})", argument(returns)?),
            ("throw", _) => {
                let Some(error) = value else {
                    return invalid("throw() needs an error");
                };
                format!("{GEN}::Resume::Throw({})", self.error_value(error, scope)?)
            }
            _ => return invalid(format!("unknown iterator method {method}")),
        };
        if is_async {
            // A promise of the result, which the async generator settles.
            let map = if Some(ty) == promised {
                "::core::convert::identity"
            } else {
                "self::__tsr_gen::Step::into_option"
            };
            let call = format!("{receiver}.{request}({how}, {map})");
            let rust = if propagate {
                self.must_propagate(&call)?
            } else {
                call
            };
            return Ok(Rendered { ty, rust });
        }
        let call = match method {
            "next" => format!("{receiver}.step({})", argument(sent)?),
            "return" => format!("{receiver}.ret({})", argument(returns)?),
            _ => format!(
                "{receiver}.throw({})",
                self.error_value(value.expect("checked above"), scope)?
            ),
        };
        let call = if propagate {
            self.must_propagate(&call)?
        } else {
            call
        };
        let rust = if Some(ty) == step {
            call
        } else if propagate {
            format!("{call}.into_option()")
        } else {
            format!("{call}.map({GEN}::Step::into_option)")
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

    /// The type of the generator body being emitted.
    fn body_type(&self) -> Result<Scalar> {
        self.generators
            .bodies
            .borrow()
            .last()
            .copied()
            .map_or_else(|| invalid("yield outside a generator"), Ok)
    }

    /// `return` out of the generator body with the rendered value (none for a generator
    /// returning nothing), through the enclosing `finally` blocks, if any.
    fn generator_return(&self, value: Option<&str>) -> String {
        if value.is_none() {
            return self.forward_return();
        }
        self.return_jump(value)
            .unwrap_or_else(|| self.direct_return(value))
    }

    /// A delegate returning void receives no typed value, but an unmodified return
    /// completion still carries the outer caller's value. An explicit return overrides it.
    /// A delegate returning another type is one the front end has shown to pass a return
    /// completion on unchanged, so the outer generator returns its caller's value.
    fn delegated_return(
        &self,
        returns: Scalar,
        inner: Scalar,
    ) -> (&'static str, String, &'static str, String) {
        let valued = returns != Scalar::Void;
        let binding = if valued { "__tsr_returned" } else { "()" };
        let same = returns == inner;
        let argument = if valued && same {
            binding.to_owned()
        } else {
            undefined(inner)
        };
        let done = if valued && same { binding } else { "_" };
        let mut leave = self.generator_return(valued.then_some(binding));
        if inner == Scalar::Void {
            let empty = undefined(returns);
            let value = valued.then_some(empty.as_str());
            let overridden = self
                .return_jump(value)
                .unwrap_or_else(|| self.direct_return(value));
            leave =
                format!("if __tsr_inner.forwarded_return() {{ {leave} }} else {{ {overridden} }}");
        }
        (binding, argument, done, leave)
    }

    /// Suspends the body at a `yield` of the rendered value: a block evaluating to the value
    /// `next(value)` sends (with `used`; otherwise a statement), or returning or throwing from
    /// the body when it is resumed by `return()` or `throw()`.
    fn resumed(
        &self,
        value: &str,
        returns: Scalar,
        used: bool,
        (at, scope): (usize, &Scopes),
    ) -> Result<String> {
        let (returned, leave) = if returns == Scalar::Void {
            ("()", self.generator_return(None))
        } else {
            (
                "__tsr_returned",
                self.generator_return(Some("__tsr_returned")),
            )
        };
        let thrown = self.throw_statement("::core::result::Result::Err(__tsr_thrown)");
        let next = if used {
            format!("{GEN}::Resume::Next(__tsr_sent) => __tsr_sent,")
        } else {
            format!("{GEN}::Resume::Next(_) => {{}}")
        };
        let arms = format!(
            "{{ {next} {GEN}::Resume::Return({returned}) => {{ {leave} }} {GEN}::Resume::Throw(__tsr_thrown) => {{ {thrown} }} }}"
        );
        // The body's locals move into its frame while it is suspended (see `spills`).
        let resumed = format!("match __tsr_r {arms}");
        let spilled = if value == "()" {
            self.spilling(
                at,
                scope,
                None,
                &format!("{CO}.suspend(()).await"),
                &resumed,
            )
        } else {
            let suspend = format!("{CO}.suspend(__tsr_p).await");
            self.spilling(at, scope, Some(value), &suspend, &resumed)
        };
        Ok(spilled.unwrap_or_else(|| format!("match {CO}.suspend({value}).await {arms}")))
    }

    /// A value sent to the body being emitted, as the sent value of an inner iterator of type
    /// `inner`: dropped when the inner iterator is sent nothing.
    fn forwarded(&self, outer: Scalar, inner: Scalar, value: &str) -> Result<String> {
        if inner == Scalar::unit() {
            return Ok("()".to_owned());
        }
        if outer == inner {
            return Ok(value.to_owned());
        }
        if outer == Scalar::unit() {
            return Ok(undefined(inner));
        }
        if let Some(wider) = Self::widened(outer, inner, value) {
            return Ok(wider);
        }
        // Into a delegate sent any value (an undeclared `TNext`): `next()` sends `undefined`.
        if inner == Scalar::dynamic() {
            return self.boxed(value, outer, false, 0, None);
        }
        invalid(format!("yield* sends {outer} to an iterator sent {inner}"))
    }

    /// An optional sent value as the optional of a wider union the delegate is sent.
    fn widened(outer: Scalar, inner: Scalar, value: &str) -> Option<String> {
        let (from, to) = (outer.defined()?, inner.defined()?);
        let Some(members) = from.union_members() else {
            return Some(format!("{value}.map({to}::{})", to.union_variant(from)?));
        };
        let arms = members
            .into_iter()
            .map(|member| {
                let variant = from.union_variant(member)?;
                let wider = to.union_variant(member)?;
                Some(format!(
                    "{from}::{variant}(__tsr_member) => {to}::{wider}(__tsr_member)"
                ))
            })
            .collect::<Option<Vec<_>>>()?;
        Some(format!(
            "{value}.map(|__tsr_wider| match __tsr_wider {{ {} }})",
            arms.join(", ")
        ))
    }

    /// V8 sends a rejected return's reason to the yield* delegate's next method.
    /// The reason has no static type, so project it into the delegate's TNext.
    fn delegated_reason(sent: Scalar) -> String {
        let Some(inner) = sent.defined() else {
            return undefined(sent);
        };
        let ty = inner.defined().unwrap_or(inner);
        let nullable = ty != inner;
        let some = |value: String| {
            if nullable {
                format!("Some(Some({value}))")
            } else {
                format!("Some({value})")
            }
        };
        if ty == Scalar::dynamic() {
            return some("self::__tsr_dyn::reason_value(&__tsr_reason)".to_owned());
        }
        if ty == Scalar::error() {
            return some("__tsr_reason".to_owned());
        }
        let mut arms = Vec::new();
        let mut objects = Vec::new();
        let mut instances = Vec::new();
        if nullable {
            arms.push("Some(self::__tsr_error::Primitive::Null) => Some(None)".to_owned());
        }
        for member in ty.union_members().unwrap_or_else(|| vec![ty]) {
            let wrap = |value: &str| match ty.union_variant(member) {
                Some(variant) => format!("<{ty}>::{variant}({value})"),
                None => value.to_owned(),
            };
            let (pattern, value) = match member {
                Scalar::F64 => ("Number(n)", "*n"),
                Scalar::Bool => ("Boolean(b)", "*b"),
                Scalar::Text => ("String", "__tsr_reason.message"),
                _ if member == Scalar::bigint() => (
                    "BigInt",
                    "self::__tsr_bigint::from_text(&__tsr_reason.message)",
                ),
                _ if member == Scalar::symbol() => {
                    ("Symbol(id)", "self::__tsr_symbol::Symbol::from_id(*id)")
                }
                _ if member.is_class() => {
                    let mut object = format!(
                        "__tsr_reason.value.as_deref().and_then(|v| v.downcast_ref::<{member}>()).cloned()"
                    );
                    // A class not extending Error: the object an instance reason holds.
                    let mut instance =
                        format!("__tsr_reason.instance_object::<{member}>().cloned()");
                    if let Some(variant) = ty.union_variant(member) {
                        object.push_str(&format!(".map(<{ty}>::{variant})"));
                        instance.push_str(&format!(".map(<{ty}>::{variant})"));
                    }
                    if nullable {
                        object.push_str(".map(Some)");
                        instance.push_str(".map(Some)");
                    }
                    objects.push(object);
                    instances.push(instance);
                    continue;
                }
                _ => continue,
            };
            arms.push(format!(
                "Some(self::__tsr_error::Primitive::{pattern}) => {}",
                some(wrap(value))
            ));
        }
        if let Some(object) = objects
            .into_iter()
            .reduce(|left, right| format!("{left}.or_else(|| {right})"))
        {
            arms.push(format!("None => {object}"));
        }
        if let Some(instance) = instances
            .into_iter()
            .reduce(|left, right| format!("{left}.or_else(|| {right})"))
        {
            arms.push(format!(
                "Some(self::__tsr_error::Primitive::Object(_)) => {instance}"
            ));
        }
        if arms.is_empty() {
            return undefined(sent);
        }
        format!(
            "match __tsr_reason.reason() {{ {}, _ => None }}",
            arms.join(", ")
        )
    }

    /// An async iterator over `input`: an async iterator itself, or an async-from-sync
    /// iterator over an array or a sync iterator of values or promises. With `keep`, a sync
    /// iterator's returned and sent types are kept (for `yield*`); otherwise it is erased to
    /// an iterator returning and sent nothing (for `for await`).
    fn async_source(&self, input: &Expr, scope: &Scopes, keep: bool) -> Result<(Scalar, String)> {
        let ty = self.expression_type(input, scope)?;
        if let Some((_, _, _, true)) = ty.generator_parts() {
            let value = self.expression(input, scope)?;
            return Ok((value.ty, value.rust));
        }
        let (value, returns, sent, rust) = if let Some(element) = ty.element() {
            let items = if super::is_fresh(input) {
                self.expression(input, scope)?.rust
            } else {
                format!("{}.to_vec()", self.array_view(input, scope)?)
            };
            let (value, constructor) = match element.promised() {
                Some(value) => (value, "from_promises"),
                None => (element, "from_values"),
            };
            // In `yield*`, typed as the delegating generator is (an array iterator returns
            // what `return(value)` is given, and ignores what it is sent).
            if let (true, Some((_, returns, sent, true))) = (
                keep,
                self.body_type().ok().and_then(Scalar::generator_parts),
            ) {
                let rust = format!(
                    "{AGEN}::AsyncGen::<{value}, {returns}, {sent}>::{constructor}_in({items})"
                );
                (value, returns, sent, rust)
            } else {
                let rust = format!("{AGEN}::AsyncGen::<{value}>::{constructor}({items})");
                (value, Scalar::Void, Scalar::unit(), rust)
            }
        } else if let Some((element, returns, sent, false)) = ty.generator_parts() {
            let mut iterator = self.owned_value(input, scope)?.rust;
            let completion = returns.defined().and_then(Scalar::promised);
            let (returns, sent) = if let Some(done) = completion {
                let result = if done == Scalar::Void || done.defined().is_some() {
                    done
                } else if let Some(optional) = Scalar::optional(done) {
                    optional
                } else {
                    return invalid(format!("a promised iterator completion of {done}"));
                };
                (result, sent)
            } else if keep || (returns == Scalar::Void && sent == Scalar::unit()) {
                (returns, sent)
            } else {
                iterator = format!("{iterator}.erased()");
                (Scalar::Void, Scalar::unit())
            };
            let (value, constructor) = match element.promised() {
                Some(value) => (value, "from_promise_iterator"),
                None => (element, "from_iterator"),
            };
            let rust = if let Some(done) = completion {
                let wrap = if element.promised().is_some() {
                    "adopt"
                } else {
                    "resolved"
                };
                // A sync generator cannot inspect the abrupt return before it
                // leaves through finally. Carry it as a fulfilled promise
                // through the generator's promise-valued return slot.
                let ret = if keep
                    && any_parts(self.body_type()?)?.1 != Scalar::Void
                    && done != Scalar::Void
                {
                    if done.defined().is_some() {
                        format!("|arg| arg.is_some().then(|| {ASYNC}::Promise::resolved(arg))")
                    } else {
                        format!("|arg| arg.map({ASYNC}::Promise::resolved)")
                    }
                } else {
                    "|_| ::core::option::Option::None".to_owned()
                };
                format!(
                    "{AGEN}::AsyncGen::<{value}, {returns}, {sent}>::from_completing_iterator({iterator}, {ASYNC}::Promise::{wrap}, {ret})"
                )
            } else {
                format!("{AGEN}::AsyncGen::{constructor}({iterator})")
            };
            (value, returns, sent, rust)
        } else {
            return invalid(format!("an async iterator over {ty}"));
        };
        let Some(async_ty) = Scalar::generator_of(value, returns, sent, true) else {
            return invalid(format!("an async iterator of {value}"));
        };
        Ok((async_ty, rust))
    }

    /// `yield* input` in an async generator, of an async iterator (or an async-from-sync
    /// iterator over an array or sync iterator): each request is forwarded
    /// and its result awaited; values are yielded as they are (not awaited again), and a value
    /// returned to the outer generator is awaited before it is forwarded.
    fn async_delegation(
        &self,
        input: &Expr,
        scope: &Scopes,
        at: usize,
    ) -> Result<(Scalar, String)> {
        let (yields, returns, sent, _) = any_parts(self.body_type()?)?;
        let (input_ty, inner) = self.async_source(input, scope, true)?;
        let (inner_yields, inner_returns, inner_sent, _) = any_parts(input_ty)?;
        if inner_yields != yields {
            return invalid(format!("yield* of {input_ty} in a generator of {yields}"));
        }
        // The delegate moves into the frame with the body's locals while the body waits or
        // is suspended (see `spills`).
        let keep = [("__tsr_inner", input_ty)];
        let spilled = std::cell::Cell::new(false);
        let request = |how: String| {
            let promise = self.must_propagate(&format!(
                "__tsr_inner.request({GEN}::Resume::{how}, ::core::convert::identity)"
            ))?;
            let wait = self
                .spilling_with(
                    at,
                    scope,
                    &keep,
                    Some(&promise),
                    &format!("{ASYNC}::wait(__tsr_p).await"),
                    "__tsr_r",
                )
                .inspect(|_| spilled.set(true))
                .unwrap_or_else(|| format!("{ASYNC}::wait({promise}).await"));
            self.must_propagate(&wait)
        };
        let first = request(format!(
            "Next({})",
            self.forwarded(Scalar::unit(), inner_sent, "()")?
        ))?;
        let forward = self.forwarded(sent, inner_sent, "__tsr_input")?;
        let rejected = Self::delegated_reason(inner_sent);
        let next = request("Next(__tsr_sent)".to_owned())?;
        let throw = request("Throw(__tsr_thrown)".to_owned())?;
        // The inner result's returned value is not awaited again (ecma262 #2819, as in V8).
        let (returned, argument, done, leave) = self.delegated_return(returns, inner_returns);
        let close = request(format!("Return({argument})"))?;
        let delegate = format!(
            "{CO}.delegate(__tsr_value, |__tsr_input| {forward}, |__tsr_reason| {rejected}).await"
        );
        let resumed = match self.spilling_with(at, scope, &keep, None, &delegate, "__tsr_r") {
            Some(spilling) => {
                spilled.set(true);
                format!("let __tsr_resumed = {spilling}; __tsr_step = match __tsr_resumed")
            }
            None => format!("__tsr_step = match {delegate}"),
        };
        let binding = delegate_binding(spilled.get());
        let text = format!(
            "{{ {binding}__tsr_inner = {inner}; let mut __tsr_step = {first}; loop {{ match __tsr_step {{ {GEN}::Step::Done(__tsr_done) => break __tsr_done, {GEN}::Step::Yield(__tsr_value) => {{ {resumed} {{ {GEN}::Resume::Next(__tsr_sent) => {next}, {GEN}::Resume::Throw(__tsr_thrown) => {throw}, {GEN}::Resume::Return({returned}) => {{ match {close} {{ {GEN}::Step::Done({done}) => {{ {leave} }} __tsr_left => __tsr_left }} }} }}; }} }} }} }}"
        );
        Ok((inner_returns, text))
    }

    /// `yield* input` of an iterator: a block delegating `next(value)`, `return(value)` and
    /// `throw(error)` to it, evaluating to what it returns; and the type of that value.
    fn delegation(&self, input: &Expr, scope: &Scopes, at: usize) -> Result<(Scalar, String)> {
        if any_parts(self.body_type()?)?.3 {
            return self.async_delegation(input, scope, at);
        }
        let (yields, returns, sent) = parts(self.body_type()?)?;
        let input_ty = self.expression_type(input, scope)?;
        if input_ty.element() == Some(yields) {
            // An array's values: an array iterator has no `return()` (a return
            // completion leaves at once) and no `throw()`.
            let items = format!("{}.to_vec()", self.array_view(input, scope)?);
            let (returned, leave) = if returns == Scalar::Void {
                ("()", self.generator_return(None))
            } else {
                (
                    "__tsr_returned",
                    self.generator_return(Some("__tsr_returned")),
                )
            };
            let thrown = self.throw_statement(
                "::core::result::Result::Err(self::__tsr_error::Error::new(\"TypeError\", \"The iterator does not provide a 'throw' method.\".encode_utf16().collect()))",
            );
            let text = format!(
                "for __tsr_value in {items} {{ match {CO}.suspend(__tsr_value).await {{ {GEN}::Resume::Next(_) => {{}} {GEN}::Resume::Return({returned}) => {{ {leave} }} {GEN}::Resume::Throw(_) => {{ {thrown} }} }} }}"
            );
            return Ok((Scalar::Void, text));
        }
        let (inner_yields, inner_returns, inner_sent) = parts(input_ty)?;
        if inner_yields != yields {
            return invalid(format!("yield* of {input_ty} in a generator of {yields}"));
        }
        // `return(value)` is forwarded to the inner iterator, whose result is the outer one's
        // (see `delegated_return`).
        let inner = self.expression(input, scope)?.rust;
        // The delegate moves into the frame with the body's locals while the body is
        // suspended (see `spills`).
        let suspend = self.spilling_with(
            at,
            scope,
            &[("__tsr_inner", input_ty)],
            Some("__tsr_value"),
            &format!("{CO}.suspend(__tsr_p).await"),
            "__tsr_r",
        );
        let binding = delegate_binding(suspend.is_some());
        let resumed = match suspend {
            Some(spilling) => {
                format!("let __tsr_resumed = {spilling}; __tsr_step = match __tsr_resumed")
            }
            None => format!("__tsr_step = match {CO}.suspend(__tsr_value).await"),
        };
        let first = self.must_propagate(&format!(
            "__tsr_inner.step({})",
            self.forwarded(Scalar::unit(), inner_sent, "()")?
        ))?;
        let next = self.must_propagate(&format!(
            "__tsr_inner.step({})",
            self.forwarded(sent, inner_sent, "__tsr_sent")?
        ))?;
        let throw = self.must_propagate("__tsr_inner.throw(__tsr_thrown)")?;
        let (returned, argument, done, leave) = self.delegated_return(returns, inner_returns);
        let close = self.must_propagate(&format!("__tsr_inner.ret({argument})"))?;
        let sent_pattern = if inner_sent == Scalar::unit() || sent == Scalar::unit() {
            "_"
        } else {
            "__tsr_sent"
        };
        let text = format!(
            "{{ {binding}__tsr_inner = {inner}; let mut __tsr_step = {first}; loop {{ match __tsr_step {{ {GEN}::Step::Done(__tsr_done) => break __tsr_done, {GEN}::Step::Yield(__tsr_value) => {{ {resumed} {{ {GEN}::Resume::Next({sent_pattern}) => {next}, {GEN}::Resume::Throw(__tsr_thrown) => {throw}, {GEN}::Resume::Return({returned}) => match {close} {{ {GEN}::Step::Done({done}) => {{ {leave} }} __tsr_left => __tsr_left }} }}; }} }} }} }}"
        );
        Ok((inner_returns, text))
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
                let (ty, returns, _, _) = any_parts(self.body_type()?)?;
                let value = if ty == Scalar::unit() {
                    "()".to_owned()
                } else {
                    self.owned_value(value, scope)?
                        .expect(ty, "yielded value")?
                };
                self.line(
                    depth,
                    &self.resumed(&value, returns, false, (usize::MAX, scope))?,
                );
            }
            Stmt::YieldFrom { input } => {
                let (_, text) = self.delegation(input, scope, super::spills::DELEGATION)?;
                self.line(depth, &format!("{text};"));
            }
            Stmt::GenStep {
                iter,
                name,
                mutable,
            } => {
                let Some((ty, _, _, is_async)) =
                    scope.get(iter).and_then(|local| local.ty.generator_parts())
                else {
                    return invalid(format!("{iter} is not an iterator local"));
                };
                let iter = self.emitted_name(iter, scope).to_owned();
                let next = if is_async {
                    // `for await`: awaits each result.
                    let promise = self.must_propagate(&format!("{iter}.next()"))?;
                    let suspend = format!("{ASYNC}::wait(__tsr_p).await");
                    let wait = self
                        .spilling(usize::MAX - 1, scope, Some(&promise), &suspend, "__tsr_r")
                        .unwrap_or_else(|| format!("{ASYNC}::wait({promise}).await"));
                    format!("{}.into_option()", self.must_propagate(&wait)?)
                } else {
                    self.must_propagate(&format!("{iter}.next()"))?
                };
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
                // The body may not read the value (`for (const _ of it) n++;`).
                let used = format!("let _ = &{name};");
                self.line(depth, &used);
            }
            _ => return invalid("expected a generator statement"),
        }
        Ok(())
    }
}

/// The binding of a `yield*` delegate: a mutable one when the body moves it into its frame
/// while suspended (see `spills`).
fn delegate_binding(spilled: bool) -> &'static str {
    if spilled {
        "#[allow(unused_mut)] let mut "
    } else {
        "let "
    }
}

/// `undefined` as a value returned or sent (`()`, or `None` of an optional).
fn undefined(ty: Scalar) -> String {
    if ty == Scalar::Void || ty == Scalar::unit() {
        "()".to_owned()
    } else if ty == Scalar::dynamic() {
        "::core::default::Default::default()".to_owned()
    } else {
        "::core::option::Option::None".to_owned()
    }
}

fn generator_of(value: Scalar) -> Result<Scalar> {
    Scalar::generator(value)
        .map_or_else(|| invalid(format!("a generator cannot yield {value}")), Ok)
}
