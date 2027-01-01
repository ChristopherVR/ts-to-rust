//! `RegExp` values: shared handles over a program and a mutable `lastIndex` (see
//! `native/src/regex.rs`). A literal's object is built over its static program; `new RegExp`
//! of a string compiles at run time with `native/src/regex_compile.rs`, which the module then
//! embeds with its Unicode tables (`native/src/regex_unicode.rs`).

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::{Expr, RegExpOp};
use crate::types::Scalar;

const MODULE: &str = "self::__tsr_regex";
const COMPILE: &str = "self::__tsr_regex_compile";

impl Emitter<'_> {
    /// A call that returns `Result<T, Thrown>`: its error propagates as the JavaScript error
    /// in a module that catches errors, and panics as uncaught otherwise.
    fn regexp_result(&self, call: String, propagate: bool) -> Result<String> {
        if self.current_fallible.get() || self.catching() {
            let call = format!(
                "{call}.map_err(|error| self::__tsr_error::Error::new(error.name, error.message))"
            );
            if propagate {
                return self.must_propagate(&call);
            }
            return Ok(call);
        }
        Ok(format!("{MODULE}::or_panic({call})"))
    }

    /// A `RegExp` operand, borrowed.
    fn regexp_operand(&self, expr: &Expr, scope: &Scopes) -> Result<String> {
        let ty = self.expression_type(expr, scope)?;
        if ty != Scalar::regexp() {
            return invalid(format!("expected a RegExp, got {ty}"));
        }
        self.record_borrow(expr, scope)
    }

    /// A `RegExp` method receiver.
    fn regexp_receiver(&self, expr: &Expr, scope: &Scopes) -> Result<String> {
        let (value, ty) = self.receiver(expr, scope)?;
        if ty != Scalar::regexp() {
            return invalid(format!("expected a RegExp, got {ty}"));
        }
        Ok(value)
    }

    pub(super) fn regexp_literal(&self, regex: usize) -> Result<(Scalar, String)> {
        if regex >= self.regexes.len() {
            return invalid("unknown regular expression");
        }
        self.used_regexes.borrow_mut().insert(regex);
        Ok((
            Scalar::regexp(),
            format!("{MODULE}::RegExp::literal(&__TSR_REGEX_{regex})"),
        ))
    }

    /// `new RegExp(pattern, flags)`; `checked` when it cannot throw (a pattern Node accepted
    /// at compile time, or a copy of a `RegExp`).
    pub(super) fn regexp_new(
        &self,
        pattern: &Expr,
        flags: Option<&Expr>,
        checked: bool,
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        let result = |call: String| -> Result<(Scalar, String)> {
            let rust = if checked {
                format!("{MODULE}::or_panic({call})")
            } else {
                self.regexp_result(call, propagate)?
            };
            Ok((Scalar::regexp(), rust))
        };
        if self.expression_type(pattern, scope)? == Scalar::regexp() {
            let Some(flags) = flags else {
                let source = self.regexp_receiver(pattern, scope)?;
                return Ok((Scalar::regexp(), format!("{source}.copy()")));
            };
            let source = self.regexp_operand(pattern, scope)?;
            if self.expression_type(flags, scope)? != Scalar::Text {
                return invalid("new RegExp(regex, flags) needs string flags");
            }
            let flags = self.text_view(flags, scope)?;
            return result(format!("{COMPILE}::with_flags({source}, {flags})"));
        }
        if self.expression_type(pattern, scope)? != Scalar::Text {
            return invalid("a RegExp pattern must be a string or a RegExp");
        }
        let literal = |expr: &Expr| match expr {
            Expr::TextLiteral { units } => Some(super::literals::text_slice(units)),
            _ => None,
        };
        let none = "::core::option::Option::None".to_owned();
        if checked
            && let Some(source) = literal(pattern)
            && let Some(flags) = flags.map_or(Some(none.clone()), |flags| {
                literal(flags).map(|flags| format!("::core::option::Option::Some({flags})"))
            })
        {
            // Node accepted the pattern: it is compiled once, and each evaluation copies it.
            return Ok((
                Scalar::regexp(),
                format!(
                    "{{ static __TSR_PATTERN: ::std::sync::LazyLock<{MODULE}::RegExp> = ::std::sync::LazyLock::new(|| {MODULE}::or_panic({COMPILE}::new({source}, {flags}))); __TSR_PATTERN.copy() }}"
                ),
            ));
        }
        let source = self.text_view(pattern, scope)?;
        let flags = match flags {
            None => none,
            Some(flags) => match self.expression_type(flags, scope)? {
                Scalar::Text => format!(
                    "::core::option::Option::Some({})",
                    self.text_view(flags, scope)?
                ),
                Scalar::OptionalText => format!(
                    "{}.as_deref()",
                    self.render_expression(flags, scope, true)?.rust
                ),
                ty => return invalid(format!("RegExp flags must be a string, got {ty}")),
            },
        };
        result(format!("{COMPILE}::new({source}, {flags})"))
    }

    pub(super) fn regexp_call(
        &self,
        op: RegExpOp,
        args: &[Expr],
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        use RegExpOp as R;
        let arity = match op {
            R::LastIndex
            | R::Source
            | R::Flags
            | R::Global
            | R::IgnoreCase
            | R::Multiline
            | R::DotAll
            | R::Unicode
            | R::UnicodeSets
            | R::Sticky
            | R::HasIndices
            | R::ToString => 1..=1,
            R::Test | R::Exec | R::SetLastIndex | R::Match | R::MatchAll | R::Search => 2..=2,
            R::Replace | R::ReplaceAll | R::ReplaceWith | R::ReplaceAllWith => 3..=3,
            R::Split => 2..=3,
        };
        if !arity.contains(&args.len()) {
            return invalid(format!(
                "wrong number of operands for RegExp operation {op:?}"
            ));
        }
        let matched = || Scalar::parse("match").expect("match type");
        let optional_match = || Scalar::optional(matched()).expect("matches can be optional");
        // Operations on the regex itself: the regex first.
        let method = |name: &str| -> Result<String> {
            let re = self.regexp_receiver(&args[0], scope)?;
            let rest = args[1..]
                .iter()
                .map(|arg| match self.expression_type(arg, scope)? {
                    Scalar::Text => self.text_view(arg, scope),
                    Scalar::F64 => self.expression(arg, scope)?.expect(Scalar::F64, "number"),
                    ty => invalid(format!("unexpected RegExp operand {ty}")),
                })
                .collect::<Result<Vec<_>>>()?;
            Ok(format!("{re}.{name}({})", rest.join(", ")))
        };
        let flag = |letter: char| -> Result<(Scalar, String)> {
            let re = self.regexp_receiver(&args[0], scope)?;
            Ok((Scalar::Bool, format!("{re}.has({letter:?})")))
        };
        // String methods: the string first, then the regex.
        let string = |name: &str, rest: &[String]| -> Result<String> {
            let input = self.text_view(&args[0], scope)?;
            let re = self.regexp_operand(&args[1], scope)?;
            let mut operands = vec![input, re];
            operands.extend_from_slice(rest);
            Ok(format!("{MODULE}::{name}({})", operands.join(", ")))
        };
        Ok(match op {
            R::Test => (Scalar::Bool, method("test")?),
            R::Exec => (optional_match(), method("exec")?),
            R::LastIndex => (Scalar::F64, method("last_index")?),
            R::SetLastIndex => (Scalar::F64, method("set_last_index")?),
            R::Source => (Scalar::Text, method("source")?),
            R::Flags => (Scalar::Text, method("flags")?),
            R::ToString => (Scalar::Text, method("to_text")?),
            R::Global => flag('g')?,
            R::IgnoreCase => flag('i')?,
            R::Multiline => flag('m')?,
            R::DotAll => flag('s')?,
            R::Unicode => flag('u')?,
            R::UnicodeSets => flag('v')?,
            R::Sticky => flag('y')?,
            R::HasIndices => flag('d')?,
            R::Match => (optional_match(), string("string_match", &[])?),
            R::Search => (Scalar::F64, string("string_search", &[])?),
            R::MatchAll => {
                let ty = Scalar::array(matched()).expect("matches form arrays");
                let call = string("string_match_all", &[])?;
                (ty, self.regexp_result(call, propagate)?)
            }
            R::Replace | R::ReplaceAll => {
                let replacement = self.text_view(&args[2], scope)?;
                if op == R::Replace {
                    (Scalar::Text, string("string_replace", &[replacement])?)
                } else {
                    let call = string("string_replace_all", &[replacement])?;
                    (Scalar::Text, self.regexp_result(call, propagate)?)
                }
            }
            R::ReplaceWith | R::ReplaceAllWith => {
                let call =
                    self.regexp_replace_with(op == R::ReplaceAllWith, args, scope, propagate)?;
                (Scalar::Text, call)
            }
            R::Split => {
                let limit = match args.get(2) {
                    None => "::core::option::Option::None".to_owned(),
                    Some(limit) => format!(
                        "::core::option::Option::Some({MODULE}::limit({}))",
                        self.expression(limit, scope)?
                            .expect(Scalar::F64, "split limit")?
                    ),
                };
                (Scalar::TextArray, string("string_split", &[limit])?)
            }
        })
    }

    /// `s.replace(re, fn)` with a `RegExp` value: the function's parameters take the match,
    /// the captures, the offset and the string by position, checked at run time against the
    /// regex's group count (see `Found`).
    fn regexp_replace_with(
        &self,
        all: bool,
        args: &[Expr],
        scope: &Scopes,
        propagate: bool,
    ) -> Result<String> {
        let (function, ty, fallible) = self.replacement(&args[2], scope)?;
        let Some((types, Scalar::Text)) = ty.signature() else {
            return invalid("a replacement function returns a string");
        };
        let found = self.fresh_local_name("__tsr_found", scope);
        let replace = self.fresh_local_name("__tsr_replace", scope);
        let arguments = types
            .iter()
            .enumerate()
            .map(|(index, ty)| match *ty {
                Scalar::Text => Ok(format!("{found}.text({index})")),
                Scalar::OptionalText => Ok(format!("{found}.optional({index})")),
                Scalar::F64 => Ok(format!("{found}.number({index})")),
                groups if Scalar::dict(Scalar::OptionalText) == Some(groups) => Ok(format!(
                    "&self::__tsr_dict::Dict::from_entries({found}.groups({index}))"
                )),
                // Declared as strings: a group that did not take part panics.
                groups if Scalar::dict(Scalar::Text) == Some(groups) => Ok(format!(
                    "&self::__tsr_dict::Dict::from_entries({found}.defined_groups({index}))"
                )),
                _ => invalid("unsupported replacement function parameter"),
            })
            .collect::<Result<Vec<_>>>()?;
        let input = self.text_view(&args[0], scope)?;
        let re = self.regexp_operand(&args[1], scope)?;
        if fallible {
            // The error of the matches (a TypeError of replaceAll) first, then the function's.
            let call = format!(
                "{{ let mut {replace} = {function}; {MODULE}::string_replace_with_try({input}, {re}, {all}, &mut |{found}: &{MODULE}::Found<'_>| {replace}({})) }}.map_err(|error| self::__tsr_error::Error::new(error.name, error.message)).and_then(|replaced| replaced)",
                arguments.join(", ")
            );
            return if propagate {
                self.must_propagate(&call)
            } else {
                Ok(call)
            };
        }
        let call = format!(
            "{{ let mut {replace} = {function}; {MODULE}::string_replace_with({input}, {re}, {all}, &mut |{found}: &{MODULE}::Found<'_>| {replace}({})) }}",
            arguments.join(", ")
        );
        self.regexp_result(call, propagate)
    }
}
