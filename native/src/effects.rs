use crate::ir::{BigIntOp, Expr, Item, Module, RegExpOp, RegexOp, Stmt, Target, TextOp};
use std::collections::{HashMap, HashSet};

pub(crate) fn format_throws(op: crate::ir::NumberFormat, digits: Option<&Expr>) -> bool {
    let lower = if op == crate::ir::NumberFormat::Precision {
        1.0
    } else {
        0.0
    };
    digits.is_some_and(|arg| {
        !matches!(arg, Expr::Literal { value, .. }
        if value.parse::<f64>().is_ok_and(|n| (lower..=100.0).contains(&n.trunc())))
    })
}

pub(crate) fn typed_length_throws(length: &Expr) -> bool {
    !matches!(length, Expr::Literal { value, .. } if value.parse::<f64>().is_ok_and(|n|
        n.is_nan() || (0.0..=9_007_199_254_740_991.0).contains(&n.trunc())))
}

pub(crate) fn array_length_throws(length: &Expr, from: bool) -> bool {
    match length {
        Expr::ArrayLength { .. } => false,
        Expr::Literal { value, .. } => !value.parse::<f64>().is_ok_and(|n| {
            if from {
                n.is_nan() || n < 4_294_967_296.0
            } else {
                n.fract() == 0.0 && (0.0..4_294_967_296.0).contains(&n)
            }
        }),
        _ => true,
    }
}

pub(crate) fn code_points_throw(args: &[Expr]) -> bool {
    args.iter().any(|arg| {
        !matches!(arg, Expr::Literal { value, .. }
        if value.parse::<f64>().is_ok_and(|n| n.fract() == 0.0 && (0.0..=1_114_111.0).contains(&n)))
    })
}

/// Which functions, function-typed parameters and closures can fail.
pub(crate) struct Fallible<'a> {
    pub functions: HashSet<&'a str>,
    /// `(function, parameter index)`: some caller passes a function value that can fail.
    pub params: HashSet<(&'a str, usize)>,
    /// Closures (by the address of their `Expr::Closure`) whose body can fail.
    pub closures: HashSet<usize>,
    /// `try` statements (by the address of their `Stmt::Try`) whose block can fail.
    pub tries: HashSet<usize>,
    /// The module has a `try` statement or async code (async bodies, promise executors,
    /// callbacks run from jobs): built-in operations that throw a `RangeError` in JavaScript
    /// (such as `repeat` with a negative count) fail instead of panicking, so a `catch`, a
    /// rejection handler or the event loop's report of an uncaught error can observe them.
    pub catches: bool,
}

/// The failure facts of a `try` block, a body of its own.
struct TryBlock<'a> {
    address: usize,
    fatal: bool,
    calls: Vec<&'a str>,
    invoked: Vec<&'a str>,
    chains: Vec<(&'a str, &'a str)>,
}

#[derive(Default)]
struct Effects<'a> {
    fatal: bool,
    throws: bool,
    data_view: bool,
    calls: Vec<&'a str>,
    names: HashSet<&'a str>,
    /// When collecting storage requirements, omit direct indexed reads and
    /// writes. Nested bodies still report every name they capture.
    skip_subscripts: bool,
    /// Candidate fixed arrays in the current function, by initializer address.
    arrays: Vec<(&'a str, usize)>,
    /// Ignore uses that take a string as a slice, to check a split iterator.
    skip_text_views: bool,
    /// Locals the body changes: assignments, pushes, keyed sets and increments.
    assigned: HashSet<&'a str>,
    /// Locals assigned by an assignment used as a value.
    value_assigned: HashSet<&'a str>,
    /// Names called as function values.
    invoked: Vec<&'a str>,
    /// `(chain name, input name)` of optional chains over a local.
    chains: Vec<(&'a str, &'a str)>,
    /// Function values passed to module functions: `(callee, index, argument)`.
    passed: Vec<(&'a str, usize, &'a Expr)>,
    /// Closures in this body (not nested in other closures), with the local they are bound to.
    closures: Vec<(Option<&'a str>, &'a Expr)>,
    /// Built-in RangeErrors fail (the module catches errors).
    range_errors: bool,
    /// The body has a `try` statement, an async body, a promise executor or a callback run
    /// from a job (also inside closures): errors can be observed.
    has_try: bool,
    /// `try` blocks in this body (not nested in closures).
    tries: Vec<TryBlock<'a>>,
    /// Names called as function values inside `try` blocks whose errors are caught.
    caught_invoked: Vec<&'a str>,
    /// Names used inside closures, callbacks and other nested bodies.
    nested: HashSet<&'a str>,
    /// How many times each local is read as a value, outside nested bodies.
    reads: HashMap<&'a str, usize>,
    /// How many of those reads are the regex match of a capture, `index` or `length` read.
    match_reads: HashMap<&'a str, usize>,
    /// Array-method callbacks in this body, not nested in other callbacks or closures.
    callbacks: Vec<&'a crate::ir::Callback>,
    /// How many callback bodies enclose the walk.
    callback_depth: usize,
    /// Module functions used as values (`FnRef`).
    references: Vec<&'a str>,
    /// The body does something not known to leave every shared collection as it is (see
    /// `quiet_functions`), apart from what the functions it calls do.
    disturbs: bool,
}

/// The functions that leave every collection objects share as it is, whatever they are given.
pub(crate) fn quiet_functions(module: &Module) -> HashSet<&str> {
    let mut calls: HashMap<&str, Vec<&str>> = HashMap::new();
    for item in &module.items {
        if let Item::Function {
            name, params, body, ..
        } = item
        {
            let mut effects = Effects::default();
            for default in params.iter().filter_map(|param| param.default.as_ref()) {
                effects.expression(default);
            }
            effects.statements(body);
            if !effects.disturbs {
                calls.insert(name, effects.calls);
            }
        }
    }
    loop {
        let loud: Vec<&str> = calls
            .iter()
            .filter(|(_, called)| called.iter().any(|name| !calls.contains_key(name)))
            .map(|(name, _)| *name)
            .collect();
        if loud.is_empty() {
            return calls.into_keys().collect();
        }
        for name in loud {
            calls.remove(name);
        }
    }
}

/// Whether running `body` leaves every collection objects share as it is, where the functions
/// `quiet` do.
pub(crate) fn is_quiet(body: &[Stmt], quiet: &HashSet<&str>) -> bool {
    let mut effects = Effects::default();
    effects.statements(body);
    !effects.disturbs && effects.calls.iter().all(|name| quiet.contains(name))
}

/// Whether this expression, apart from those in it and the functions it calls, leaves every shared
/// collection as it is.
fn leaves_collections(expr: &Expr) -> bool {
    match expr {
        Expr::Mutate { target, .. } => owned_target(target),
        Expr::Literal { .. }
        | Expr::Variable { .. }
        | Expr::NonFinite { .. }
        | Expr::Group { .. }
        | Expr::Unary { .. }
        | Expr::Binary { .. }
        | Expr::Conditional { .. }
        | Expr::Call { .. }
        | Expr::Math { .. }
        | Expr::MathCall { .. }
        | Expr::Extremum { .. }
        | Expr::Pow { .. }
        | Expr::SameValue { .. }
        | Expr::Truthy { .. }
        | Expr::TextLiteral { .. }
        | Expr::TextLength { .. }
        | Expr::TextCharCodeAt { .. }
        | Expr::TextCharAt { .. }
        | Expr::TextCodePointAt { .. }
        | Expr::TextSlice { .. }
        | Expr::TextSearch { .. }
        | Expr::TextConcat { .. }
        | Expr::TextFromCodes { .. }
        | Expr::TextOp { .. }
        | Expr::NumberText { .. }
        | Expr::NumberFormat { .. }
        | Expr::NumberTest { .. }
        | Expr::ByteLength { .. }
        | Expr::ByteAt { .. }
        | Expr::ByteFallback { .. }
        | Expr::TypedAt { .. }
        | Expr::ArrayLiteral { .. }
        | Expr::ArrayLength { .. }
        | Expr::ArrayAt { .. }
        | Expr::ArraySlice { .. }
        | Expr::ArrayJoin { .. }
        | Expr::ArrayConcat { .. }
        | Expr::ArraySearch { .. }
        | Expr::ArrayPush { .. }
        | Expr::ArrayPop { .. }
        | Expr::IsUndefined { .. }
        | Expr::Unwrap { .. }
        | Expr::Undefined { .. }
        | Expr::Some { .. }
        | Expr::Nullish { .. }
        | Expr::Union { .. }
        | Expr::RecordLiteral { .. }
        | Expr::Increment { .. }
        | Expr::AssignValue { .. }
        | Expr::DictGet { .. }
        | Expr::DictHas { .. }
        | Expr::MapGet { .. }
        | Expr::MapHas { .. }
        | Expr::MapSize { .. }
        | Expr::OptionalChain { .. }
        | Expr::Bind { .. }
        | Expr::Copy { .. }
        | Expr::Move { .. }
        | Expr::Field { .. }
        | Expr::ObjNew { .. }
        | Expr::Load { .. }
        | Expr::InstanceOf { .. } => true,
        _ => false,
    }
}

/// Whether a change of `target` is one of a field that no other object shares.
fn owned_target(target: &Target) -> bool {
    matches!(target, Target::Field { field, .. } if field != "items")
}

/// How many times a body reads each local as a value, and how many of those reads only take
/// a capture, the index or the length of a regex match (reads inside closures, callbacks and
/// other nested bodies are not counted: see `nested_names`).
pub(crate) fn read_counts(body: &[Stmt]) -> (HashMap<&str, usize>, HashMap<&str, usize>) {
    let mut effects = Effects::default();
    effects.statements(body);
    (effects.reads, effects.match_reads)
}

/// The closure and array-method callback bodies an expression contains (outside other such
/// bodies), each with the names its parameters bind.
pub(crate) fn expression_bodies(expr: &Expr) -> Vec<(Vec<&str>, &[Stmt])> {
    let mut effects = Effects::default();
    effects.expression(expr);
    let closures = effects
        .closures
        .into_iter()
        .filter_map(|(_, closure)| match closure {
            Expr::Closure { params, body, .. } => Some((
                params.iter().map(|param| param.name.as_str()).collect(),
                body.as_slice(),
            )),
            _ => None,
        });
    let callbacks = effects.callbacks.into_iter().map(|callback| {
        let names = [
            &callback.accumulator,
            &callback.element,
            &callback.index,
            &callback.other,
        ]
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect();
        (names, callback.body.as_slice())
    });
    closures.chain(callbacks).collect()
}

/// Every name used inside an expression's closures, callbacks and other nested bodies.
pub(crate) fn expression_nested(expr: &Expr) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.expression(expr);
    effects.nested
}

/// How many times an expression reads each local as a value (outside nested bodies).
pub(crate) fn expression_reads(expr: &Expr) -> HashMap<&str, usize> {
    let mut effects = Effects::default();
    effects.expression(expr);
    effects.reads
}

/// Every local name a body reads or writes.
pub(crate) fn assigned_names(body: &[Stmt]) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.statements(body);
    effects.assigned
}

#[derive(Default)]
pub(crate) struct Storage<'a> {
    /// An assignment used as a value may leave the initializer unread.
    pub value_assigned: HashSet<&'a str>,
    /// Global arrays with uses beyond indexing and length may need a Vec.
    pub needs_vec: HashSet<&'a str>,
    /// Locals qualify independently of names used in other functions.
    pub fixed_locals: HashSet<usize>,
}

pub(crate) fn storage(module: &Module) -> Storage<'_> {
    let mut storage = Storage::default();
    for item in &module.items {
        let mut effects = Effects {
            skip_subscripts: true,
            ..Effects::default()
        };
        match item {
            Item::Function { body, params, .. } => {
                for param in params {
                    if let Some(default) = &param.default {
                        effects.expression(default);
                    }
                }
                effects.statements(body);
            }
            Item::Constant { value, .. } | Item::Static { value, .. } => effects.expression(value),
        }
        storage.value_assigned.extend(effects.value_assigned);
        for (name, address) in effects.arrays {
            if !effects.names.contains(name) {
                storage.fixed_locals.insert(address);
            }
        }
        storage.needs_vec.extend(effects.names);
    }
    storage
}

pub(crate) fn used_names(body: &[Stmt]) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.statements(body);
    effects.names
}

pub(crate) fn only_text_views(body: &[Stmt], name: &str) -> bool {
    let mut effects = Effects {
        skip_text_views: true,
        ..Effects::default()
    };
    effects.statements(body);
    !effects.names.contains(name) && !effects.nested.contains(name)
}

/// Every name used inside a body's closures, callbacks, async blocks and other nested bodies
/// (their own bindings included).
pub(crate) fn nested_names(body: &[Stmt]) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.statements(body);
    effects.nested
}

/// Every local an expression changes (increments, and changes inside its closures).
pub(crate) fn expression_assigned(expr: &Expr) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.expression(expr);
    effects.assigned
}

/// Bindings that cannot be tracked as integer locals across this expression.
/// Resolve the names at the use site so names from disjoint scopes stay separate.
pub(crate) fn expression_opaque(expr: &Expr) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.expression(expr);
    effects.assigned.extend(effects.nested);
    effects.assigned
}

/// Every local name an expression reads or writes.
pub(crate) fn expression_names(expr: &Expr) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.expression(expr);
    effects.names
}

/// Names a body calls as function values, passes to functions, or tests with an optional
/// chain: an optional function parameter used so must be a `mut` binding.
pub(crate) fn function_value_uses(body: &[Stmt]) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.statements(body);
    let mut names: HashSet<&str> = effects.invoked.into_iter().collect();
    names.extend(effects.caught_invoked);
    names.extend(effects.chains.iter().map(|(_, input)| *input));
    names.extend(
        effects
            .passed
            .iter()
            .filter_map(|(_, _, arg)| function_value_name(arg)),
    );
    names
}

/// Whether a body (of a closure stored as a plain `fn` pointer) can fail by itself.
pub(crate) fn body_fails(body: &[Stmt], fallible: &HashSet<&str>) -> bool {
    let mut effects = Effects::default();
    effects.statements(body);
    effects.fatal || effects.calls.iter().any(|name| fallible.contains(name))
}

/// The function values `body` calls, by name.
pub(crate) fn invoked_names(body: &[Stmt]) -> Vec<&str> {
    let mut effects = Effects::default();
    effects.statements(body);
    effects.invoked
}

/// The local a function-valued argument names, through `Some`, non-null assertions and
/// parentheses.
pub(crate) fn function_value_name(arg: &Expr) -> Option<&str> {
    match arg {
        Expr::Variable { name } => Some(name),
        Expr::Some { value } | Expr::Unwrap { value } | Expr::Group { value } => {
            function_value_name(value)
        }
        _ => None,
    }
}

fn function_value(arg: &Expr) -> Option<&Expr> {
    match arg {
        Expr::Some { value } | Expr::Group { value } | Expr::Unwrap { value } => {
            function_value(value)
        }
        Expr::Closure { .. } | Expr::FnRef { .. } | Expr::Variable { .. } | Expr::Lend { .. } => {
            Some(arg)
        }
        _ => None,
    }
}

/// Whether a `bigint` operation throws a RangeError or SyntaxError in JavaScript for some
/// input: one whose operand is not a literal proved to be in range.
pub(crate) fn bigint_op_throws(op: BigIntOp, args: &[Expr]) -> bool {
    let literal = |arg: Option<&Expr>| match arg {
        Some(Expr::Literal { value, .. }) => value.parse::<f64>().ok(),
        _ => None,
    };
    let second = literal(args.get(1));
    let first = literal(args.first());
    match op {
        BigIntOp::Div | BigIntOp::Rem => !second.is_some_and(|divisor| divisor != 0.0),
        BigIntOp::Pow => !second.is_some_and(|exponent| exponent >= 0.0),
        // Beyond 2^30 bits a result exceeds the maximum size.
        BigIntOp::Shl => !second.is_some_and(|count| count <= f64::from(1 << 30)),
        BigIntOp::Shr => !second.is_some_and(|count| count >= -f64::from(1 << 30)),
        BigIntOp::FromNumber => {
            !first.is_some_and(|value| value.is_finite() && value.trunc() == value)
        }
        BigIntOp::FromText | BigIntOp::UnsignedShr => true,
        BigIntOp::Text => !second.is_some_and(|radix| (2.0..37.0).contains(&radix)),
        BigIntOp::AsUintN | BigIntOp::AsIntN => {
            !first.is_some_and(|bits| (0.0..=f64::from(1 << 30)).contains(&bits))
        }
    }
}

/// Whether a string operation throws a `RangeError` in JavaScript for some input: a `repeat`
/// count or `padStart`/`padEnd` length that is not a literal proved to be in range.
pub(crate) fn text_op_throws(op: TextOp, input: &Expr, args: &[Expr]) -> bool {
    // V8's maximum string length.
    const LIMIT: f64 = 536_870_888.0;
    let literal = |arg: Option<&Expr>| match arg {
        None => Some(0.0),
        Some(Expr::Literal { value, .. }) => value.parse::<f64>().ok(),
        Some(_) => None,
    };
    match op {
        // A normalization form expands a character into at most 18.
        TextOp::Nfc | TextOp::Nfd | TextOp::Nfkc | TextOp::Nfkd => {
            !matches!(input, Expr::TextLiteral { units } if units.len() as f64 * 18.0 <= LIMIT)
        }
        TextOp::Normalize => true,
        TextOp::PadStart | TextOp::PadEnd => {
            !literal(args.first()).is_some_and(|length| length.is_nan() || length <= LIMIT)
        }
        TextOp::Repeat => !literal(args.first()).is_some_and(|count| {
            let count = if count.is_nan() { 0.0 } else { count.trunc() };
            let length = match input {
                Expr::TextLiteral { units } => units.len() as f64,
                _ => LIMIT,
            };
            count == 0.0 || (count > 0.0 && count * length <= LIMIT)
        }),
        _ => false,
    }
}

impl<'a> Effects<'a> {
    fn nested(&self) -> Self {
        Self {
            range_errors: self.range_errors,
            ..Self::default()
        }
    }

    /// Takes in the facts of a `try` block; its failures count only when no `catch` handles
    /// them.
    fn absorb(&mut self, inner: Self, caught: bool) {
        self.names.extend(inner.names);
        self.assigned.extend(inner.assigned);
        self.value_assigned.extend(inner.value_assigned);
        self.chains.extend(inner.chains);
        self.passed.extend(inner.passed);
        self.closures.extend(inner.closures);
        self.tries.extend(inner.tries);
        self.caught_invoked.extend(inner.caught_invoked);
        self.nested.extend(inner.nested);
        self.references.extend(inner.references);
        for (name, count) in inner.reads {
            *self.reads.entry(name).or_default() += count;
        }
        for (name, count) in inner.match_reads {
            *self.match_reads.entry(name).or_default() += count;
        }
        self.data_view |= inner.data_view;
        self.throws |= inner.throws;
        self.disturbs |= inner.disturbs;
        self.has_try |= inner.has_try;
        if caught {
            self.caught_invoked.extend(inner.invoked);
        } else {
            self.fatal |= inner.fatal;
            self.calls.extend(inner.calls);
            self.invoked.extend(inner.invoked);
        }
    }

    fn statements(&mut self, statements: &'a [Stmt]) {
        for statement in statements {
            self.disturbs |= match statement {
                Stmt::Store { target, .. } => !owned_target(target),
                Stmt::Expr { .. }
                | Stmt::Let { .. }
                | Stmt::Assign { .. }
                | Stmt::Return { .. }
                | Stmt::If { .. }
                | Stmt::While { .. }
                | Stmt::For { .. }
                | Stmt::ForOf { .. }
                | Stmt::Push { .. }
                | Stmt::DictSet { .. }
                | Stmt::ArraySet { .. }
                | Stmt::Labeled { .. }
                | Stmt::Break
                | Stmt::Continue
                | Stmt::BreakTo { .. }
                | Stmt::ContinueTo { .. }
                | Stmt::Declare { .. }
                | Stmt::Throw { .. }
                | Stmt::Unreachable { .. } => false,
                _ => true,
            };
            match statement {
                Stmt::Comment { .. } => unreachable!("reading the IR takes comments out"),
                Stmt::Try {
                    body,
                    handler,
                    finally,
                    ..
                } => {
                    self.has_try = true;
                    self.throws = true;
                    let mut inner = self.nested();
                    inner.statements(body);
                    let block = TryBlock {
                        address: std::ptr::from_ref(statement) as usize,
                        fatal: inner.fatal,
                        calls: inner.calls.clone(),
                        invoked: inner.invoked.clone(),
                        chains: inner.chains.clone(),
                    };
                    self.tries.push(block);
                    self.absorb(inner, handler.is_some());
                    if let Some(handler) = handler {
                        self.statements(&handler.body);
                    }
                    if let Some(finally) = finally {
                        self.statements(finally);
                    }
                }
                Stmt::Rethrow { name } => {
                    self.names.insert(name);
                    self.fatal = true;
                    self.throws = true;
                }
                Stmt::Assign { name, value, .. } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
                    self.expression(value);
                }
                Stmt::Let {
                    name,
                    value: value @ Expr::Closure { .. },
                    ..
                } => self.closure(Some(name), value),
                Stmt::Let {
                    name,
                    value: value @ Expr::TypedNew { .. },
                    ..
                } if self.skip_subscripts => {
                    self.arrays.push((name, std::ptr::from_ref(value) as usize));
                    self.expression(value);
                }
                Stmt::Let { value, .. } | Stmt::Return { value } | Stmt::Expr { value } => {
                    self.expression(value)
                }
                Stmt::If { test, yes, no } => {
                    self.expression(test);
                    self.statements(yes);
                    if let Some(no) = no {
                        self.statements(no);
                    }
                }
                Stmt::While { test, body, .. } => {
                    self.expression(test);
                    self.statements(body);
                }
                Stmt::Labeled { body, .. } => self.statements(body),
                Stmt::For {
                    init,
                    test,
                    update,
                    body,
                    ..
                } => {
                    self.statements(init);
                    if let Some(test) = test {
                        self.expression(test);
                    }
                    self.statements(update);
                    self.statements(body);
                }
                Stmt::Push { name, value } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
                    self.expression(value);
                }
                Stmt::DictSet { name, key, value } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
                    self.expression(key);
                    self.expression(value);
                }
                Stmt::DictDelete { name, key } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
                    self.expression(key);
                }
                Stmt::ForOf { input, body, .. } | Stmt::ForOfMap { input, body, .. } => {
                    self.expression(input);
                    self.statements(body);
                }
                Stmt::ForEach {
                    input, callback, ..
                } => {
                    self.expression(input);
                    self.callback(callback);
                }
                Stmt::Break
                | Stmt::Continue
                | Stmt::BreakTo { .. }
                | Stmt::ContinueTo { .. }
                | Stmt::Declare { .. }
                | Stmt::Unreachable { .. } => {}
                Stmt::Yield { value } => {
                    self.fatal = true;
                    self.throws = true;
                    self.expression(value);
                }
                Stmt::YieldFrom { input } => {
                    self.fatal = true;
                    self.throws = true;
                    self.expression(input);
                }
                Stmt::GenStep { iter, .. } => {
                    self.fatal = true;
                    self.throws = true;
                    self.names.insert(iter);
                }
                Stmt::Throw { value } => {
                    self.fatal = true;
                    self.throws = true;
                    self.expression(value);
                }
                Stmt::Store { target, value } => {
                    self.target(target);
                    self.expression(value);
                }
                Stmt::TypedSet {
                    name, index, value, ..
                }
                | Stmt::ArraySet {
                    name, index, value, ..
                } => {
                    if !self.skip_subscripts {
                        self.names.insert(name);
                    }
                    self.assigned.insert(name);
                    self.expression(index);
                    self.expression(value);
                }
                Stmt::TypedCopy {
                    name,
                    source,
                    offset,
                } => {
                    self.fatal |= self.range_errors;
                    self.names.insert(name);
                    self.assigned.insert(name);
                    self.expression(source);
                    if let Some(offset) = offset {
                        self.expression(offset);
                    }
                }
                Stmt::HostUpdate { op, name, args } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
                    if crate::emitter::host::throws(op, true) {
                        self.fatal = true;
                        self.throws = true;
                    }
                    self.expressions(args);
                }
                Stmt::TypedReorder { name, .. } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
                }
                Stmt::TypedCopyWithin { name, positions } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
                    for position in positions {
                        self.expression(position);
                    }
                }
                Stmt::TypedFill {
                    name,
                    value,
                    start,
                    end,
                } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
                    self.expression(value);
                    for bound in [start, end].into_iter().flatten() {
                        self.expression(bound);
                    }
                }
                Stmt::DataViewWrite {
                    name,
                    index,
                    value,
                    little,
                    ..
                } => {
                    self.fatal = true;
                    self.data_view = true;
                    self.names.insert(name);
                    self.assigned.insert(name);
                    self.expression(index);
                    self.expression(value);
                    self.expression(little);
                }
            }
        }
    }

    fn target(&mut self, target: &'a Target) {
        if let Target::Field { object, .. } = target {
            self.expression(object);
        }
    }

    fn callback(&mut self, callback: &'a crate::ir::Callback) {
        for name in [
            &callback.accumulator,
            &callback.element,
            &callback.index,
            &callback.other,
        ]
        .into_iter()
        .flatten()
        {
            self.names.insert(name);
            self.nested.insert(name);
        }
        if self.callback_depth == 0 {
            self.callbacks.push(callback);
        }
        self.callback_depth += 1;
        self.statements(&callback.body);
        self.callback_depth -= 1;
        let mut inner = self.nested();
        inner.statements(&callback.body);
        self.nested.extend(inner.names);
    }

    /// A replacement function, called during the call: its failures are the caller's.
    fn replacement(&mut self, function: &'a Expr) {
        match function {
            Expr::Closure { body, .. } => {
                let mut inner = self.nested();
                inner.statements(body);
                self.fatal |= inner.fatal;
                self.throws |= inner.throws;
                self.calls.extend(inner.calls);
                self.invoked.extend(inner.invoked);
            }
            Expr::Variable { name } => self.invoked.push(name),
            Expr::FnRef { name } => self.calls.push(name),
            _ => {}
        }
    }

    /// A closure's captures are uses of the enclosing body; its failures are its own.
    fn closure(&mut self, local: Option<&'a str>, closure: &'a Expr) {
        if let Some(body) = nested_body(closure) {
            let mut inner = self.nested();
            inner.statements(body);
            self.has_try |= inner.has_try;
            self.nested.extend(inner.names.iter().copied());
            self.names.extend(inner.names);
            self.assigned.extend(inner.assigned);
            self.value_assigned.extend(inner.value_assigned);
            self.throws |= inner.throws;
            self.data_view |= inner.data_view;
            self.closures.push((local, closure));
        }
    }

    fn expression(&mut self, expr: &'a Expr) {
        self.disturbs |= !leaves_collections(expr);
        match expr {
            Expr::Closure { .. } => self.closure(None, expr),
            Expr::Expect { value, error } => {
                self.fatal = true;
                self.throws = true;
                self.expression(value);
                self.expression(error);
            }
            Expr::Async { .. }
            | Expr::Detached { .. }
            | Expr::PromiseNew { .. }
            | Expr::Generator { .. } => {
                self.throws = true;
                // A failure of code that runs from a job is a rejection or an uncaught error,
                // which other jobs, handlers and Node's report observe: built-in RangeErrors
                // must fail there rather than panic.
                self.has_try |= !matches!(expr, Expr::Generator { .. });
                if let Expr::Generator {
                    bind: Some(bound), ..
                } = expr
                {
                    self.expression(&bound.value);
                }
                self.closure(None, expr);
            }
            // The first entry of a Map or Set is read in place.
            Expr::GenNext { input }
                if matches!(&**input, Expr::GenFromArray { input }
                    if matches!(**input, Expr::MapKeys { .. } | Expr::MapValues { .. })) =>
            {
                self.expression(input);
            }
            // Resuming a generator runs its body, which may throw.
            // Making an iterator may call a `[Symbol.iterator]()` method.
            Expr::GenIterable { value, make, .. } => {
                self.expression(value);
                self.expression(make);
            }
            Expr::GenNext { input }
            | Expr::GenReturn { input }
            | Expr::GenDrain { input }
            | Expr::GenTake { input, .. }
            | Expr::GenIterate { input } => {
                self.fatal = true;
                self.throws = true;
                self.expression(input);
            }
            Expr::StepNew { value, .. } => {
                if let Some(value) = value {
                    self.expression(value);
                }
            }
            Expr::GenMethods {
                next, ret, throw, ..
            } => {
                self.expression(next);
                if let Some(ret) = ret {
                    self.expression(ret);
                }
                if let Some(throw) = throw {
                    self.expression(throw);
                }
            }
            Expr::GenFromArray { input }
            | Expr::GenEntries { input, .. }
            | Expr::StepDone { input }
            | Expr::StepValue { input, .. }
            | Expr::GenAsyncFrom { input }
            | Expr::GenErase { input } => self.expression(input),
            // A `yield` is resumed by `throw()`, a `yield*` and resuming a generator run code
            // that may throw.
            Expr::Yield { value: input } | Expr::YieldFrom { input } => {
                self.fatal = true;
                self.throws = true;
                self.expression(input);
            }
            Expr::GenResume { input, value, .. } => {
                self.fatal = true;
                self.throws = true;
                self.expression(input);
                if let Some(value) = value {
                    self.expression(value);
                }
            }
            Expr::FnRef { name } => self.references.push(name),
            Expr::ObjNew { fields, .. } => self.expressions(fields),
            Expr::Load { target } => self.target(target),
            Expr::Mutate { target, args, op } => {
                self.fatal |= self.range_errors && matches!(op, crate::ir::Mutation::TypedCopy);
                if matches!(op, crate::ir::Mutation::RandomFill) {
                    self.fatal = true;
                    self.throws = true;
                }
                self.target(target);
                self.expressions(args);
            }
            Expr::Invoke { callee, args } => {
                if let Some(name) = function_value_name(callee) {
                    self.invoked.push(name);
                }
                self.expression(callee);
                self.expressions(args);
            }
            Expr::Bind {
                name,
                value,
                effects,
                then,
            } => {
                self.names.insert(name);
                self.expression(value);
                self.expressions(effects);
                self.expression(then);
            }
            Expr::OptionalChain { input, name, then } => {
                if let Expr::Variable { name: input } = &**input {
                    self.chains.push((name, input));
                }
                self.names.insert(name);
                self.expression(input);
                self.expression(then);
            }
            Expr::ArrayCallback {
                input,
                callback,
                initial,
                op,
                ..
            } => {
                if *op == crate::ir::CallbackOp::FromIterator {
                    self.fatal = true;
                    self.throws = true;
                }
                self.expression(input);
                if let Some(initial) = initial {
                    self.expression(initial);
                }
                self.callback(callback);
            }
            Expr::MapFromPairs { input, .. } | Expr::DictFromPairs { input, .. } => {
                self.expression(input);
            }
            Expr::ArrayPush { name, items } => {
                self.names.insert(name);
                self.assigned.insert(name);
                self.expression(items);
            }
            Expr::ArrayPop { name, .. } => {
                self.names.insert(name);
                self.assigned.insert(name);
            }
            Expr::ArraySplice {
                name,
                start,
                count,
                items,
                spread,
            } => {
                self.names.insert(name);
                self.assigned.insert(name);
                for value in [start, count, spread].into_iter().flatten() {
                    self.expression(value);
                }
                self.expressions(items);
            }
            Expr::TypedWindow { name, args, .. } => {
                self.names.insert(name);
                self.assigned.insert(name);
                self.expressions(args);
            }
            Expr::DictHas { input, key, .. } => {
                self.expression(input);
                self.expression(key);
            }
            Expr::ArraySort {
                input, callback, ..
            } => {
                self.expression(input);
                if let Some(callback) = callback {
                    self.callback(callback);
                }
            }
            Expr::ArrayToSpliced {
                input,
                start,
                count,
                items,
                spread,
            } => {
                self.expression(input);
                if let Some(start) = start {
                    self.expression(start);
                }
                if let Some(count) = count {
                    self.expression(count);
                }
                self.expressions(items);
                if let Some(spread) = spread {
                    self.expression(spread);
                }
            }
            Expr::ArrayWith {
                input,
                index,
                value,
            } => {
                self.fatal = true;
                self.throws = true;
                self.expression(input);
                self.expression(index);
                self.expression(value);
            }
            Expr::TypedReorderCopy { input, .. } => self.expression(input),
            Expr::DecodeText { fatal, input, .. } => {
                self.fatal |= *fatal;
                self.expression(input);
            }
            Expr::DataViewRead {
                input,
                index,
                little,
                ..
            } => {
                self.fatal = true;
                self.data_view = true;
                self.expression(input);
                self.expression(index);
                self.expression(little);
            }
            Expr::DataView { input } => self.expression(input),
            Expr::Call { name, args } => {
                self.calls.push(name);
                for (index, arg) in args.iter().enumerate() {
                    if let Some(value) = function_value(arg) {
                        self.passed.push((name, index, value));
                    }
                }
                self.expressions(args);
            }
            Expr::Conditional { test, yes, no } => {
                self.expression(test);
                self.expression(yes);
                self.expression(no);
            }
            Expr::Binary { left, right, .. }
            | Expr::Pow { left, right }
            | Expr::SameValue { left, right }
            | Expr::Choose { left, right, .. }
            | Expr::TextConcat { left, right }
            | Expr::ByteCompare { left, right, .. }
            | Expr::ByteFallback { left, right }
            | Expr::ByteAt {
                input: left,
                index: right,
                ..
            }
            | Expr::ArrayAt {
                input: left,
                index: right,
                ..
            }
            | Expr::DictGet {
                input: left,
                key: right,
                ..
            }
            | Expr::ArrayJoin {
                input: left,
                separator: right,
            }
            | Expr::ArraySlice {
                input: left,
                start: right,
                end: None,
            } => {
                self.expression(left);
                self.expression(right);
            }
            Expr::MapGet { input, key, .. } | Expr::MapHas { input, key } => {
                self.expression(input);
                if !self.skip_text_views || !matches!(&**key, Expr::Variable { .. }) {
                    self.expression(key);
                }
            }
            Expr::SetOp { input, other, .. } => {
                self.expression(input);
                self.expression(other);
            }
            Expr::ByteWindow {
                input,
                offset,
                length,
                ..
            } => {
                self.fatal |= self.range_errors;
                self.expression(input);
                self.expression(offset);
                if let Some(length) = length {
                    self.expression(length);
                }
            }
            Expr::TextLength { input }
                if self.skip_text_views && matches!(&**input, Expr::Variable { .. }) => {}
            Expr::TextCharCodeAt { input, args }
            | Expr::TextCharAt { input, args }
            | Expr::TextCodePointAt { input, args }
            | Expr::TextSlice { input, args }
                if self.skip_text_views && matches!(&**input, Expr::Variable { .. }) =>
            {
                self.expressions(args)
            }
            Expr::ByteSubarray { input, args }
            | Expr::TextCharCodeAt { input, args }
            | Expr::TextCharAt { input, args }
            | Expr::TextCodePointAt { input, args }
            | Expr::TextSlice { input, args } => {
                self.expression(input);
                self.expressions(args);
            }
            Expr::TextSearch {
                input,
                needle,
                position,
                ..
            } => {
                for text in [input, needle] {
                    if !self.skip_text_views || !matches!(&**text, Expr::Variable { .. }) {
                        self.expression(text);
                    }
                }
                if let Some(position) = position {
                    self.expression(position);
                }
            }
            Expr::TextRejoin {
                input,
                separator,
                replacement,
            } => {
                self.expression(input);
                self.expression(separator);
                if let Some(replacement) = replacement {
                    self.expression(replacement);
                }
            }
            Expr::ArraySlice {
                input,
                start,
                end: Some(end),
            } => {
                self.expression(input);
                self.expression(start);
                self.expression(end);
            }
            Expr::BigIntCall { op, args } => {
                self.fatal |= self.range_errors && bigint_op_throws(*op, args);
                self.expressions(args);
            }
            Expr::TextOp { op, input, args } => {
                // normalize's RangeError is an error in every module, like the errors of regular
                // expressions; the other string RangeErrors only where the module catches.
                if op.is_normalize() && text_op_throws(*op, input, args) {
                    self.fatal = true;
                    self.throws = true;
                }
                self.fatal |= self.range_errors && text_op_throws(*op, input, args);
                if !self.skip_text_views || !matches!(&**input, Expr::Variable { .. }) {
                    self.expression(input);
                }
                self.expressions(args);
                if matches!(op, TextOp::ReplaceWith | TextOp::ReplaceAllWith)
                    && let Some(function) = args.get(1)
                {
                    self.replacement(function);
                }
            }
            Expr::Caught { name, .. }
            | Expr::CaughtIs { name, .. }
            | Expr::CaughtObject { name, .. } => {
                self.names.insert(name);
            }
            Expr::RegExpLiteral { .. } => {}
            Expr::MatchAt { input, index } => {
                self.expression(input);
                self.expression(index);
            }
            Expr::MatchRange { input, index, .. } => {
                self.expression(input);
                if let Some(index) = index {
                    self.expression(index);
                }
            }
            Expr::RegExpNew {
                pattern,
                flags,
                checked,
            } => {
                // A SyntaxError for an invalid pattern or flags.
                if !checked {
                    self.fatal = true;
                    self.throws = true;
                }
                self.expression(pattern);
                if let Some(flags) = flags {
                    self.expression(flags);
                }
            }
            Expr::RegExpCall { op, args } => {
                // A TypeError for a regex that is not global.
                if op.throws() {
                    self.fatal = true;
                    self.throws = true;
                }
                self.expressions(args);
                if matches!(op, RegExpOp::ReplaceWith | RegExpOp::ReplaceAllWith)
                    && let Some(function) = args.get(2)
                {
                    self.replacement(function);
                }
            }
            Expr::RegexCall {
                op, input, args, ..
            } => {
                self.expression(input);
                for arg in args {
                    self.expression(arg);
                }
                if *op == RegexOp::ReplaceWith
                    && let Some(function) = args.first()
                {
                    self.replacement(function);
                }
            }
            Expr::DictLiteral { entries, .. } => {
                for entry in entries {
                    self.expression(&entry.value);
                }
            }
            Expr::DictMerge { parts, .. } | Expr::MapMerge { parts, .. } => self.expressions(parts),
            Expr::MapLiteral { entries, .. } => {
                for entry in entries {
                    self.expression(&entry.key);
                    self.expression(&entry.value);
                }
            }
            Expr::SetFrom { input, .. } => {
                if let Some(input) = input {
                    self.expression(input);
                }
            }
            Expr::MapChange { op, name, args } => {
                self.names.insert(name);
                self.assigned.insert(name);
                if self.skip_text_views
                    && matches!(op, crate::ir::MapChange::Set | crate::ir::MapChange::Add)
                    && let [Expr::Variable { .. }, rest @ ..] = args.as_slice()
                {
                    self.expressions(rest);
                } else {
                    self.expressions(args);
                }
            }
            Expr::TextFromList { input, points } => {
                self.fatal |= self.range_errors && *points;
                self.expression(input);
            }
            Expr::TextFromCodes { args, points } => {
                self.fatal |= self.range_errors && *points && code_points_throw(args);
                self.expressions(args);
            }
            Expr::WeakCall {
                args, symbolcheck, ..
            } => {
                if *symbolcheck {
                    self.fatal = true;
                    self.throws = true;
                }
                self.expressions(args);
            }
            Expr::DateCall { op, args, .. } => {
                self.fatal |= self.range_errors && *op == crate::ir::DateOp::ToIsoString;
                self.expressions(args);
            }
            Expr::Extremum { args, .. }
            | Expr::MathCall { args, .. }
            | Expr::SymbolCall { args, .. }
            | Expr::ArrayLiteral { items: args, .. }
            | Expr::RecordLiteral { fields: args, .. } => self.expressions(args),
            Expr::ArrayConcat { parts, order, .. } => {
                self.expressions(parts);
                self.expressions(order);
            }
            Expr::ErrorPart { value, part } => {
                if matches!(
                    part,
                    crate::ir::CaughtPart::MaybeName
                        | crate::ir::CaughtPart::MaybeStack
                        | crate::ir::CaughtPart::DataText
                        | crate::ir::CaughtPart::MaybeMessage
                        | crate::ir::CaughtPart::ImplicitText
                ) {
                    self.fatal = true;
                    self.throws = true;
                }
                self.expression(value);
            }
            Expr::ErrorSet { error, value, .. } => {
                self.expression(error);
                self.expression(value);
            }
            Expr::ArrayLength { input }
                if self.skip_subscripts && matches!(&**input, Expr::Variable { .. }) => {}
            Expr::Group { value }
            | Expr::Unary { value, .. }
            | Expr::Math { value, .. }
            | Expr::Truthy { value }
            | Expr::ArrayLength { input: value }
            | Expr::IsUndefined { value, .. }
            | Expr::Unwrap { value }
            | Expr::Some { value }
            | Expr::Nullish { value, .. }
            | Expr::Union { value, .. }
            | Expr::InstanceOf { value, .. }
            | Expr::Field { input: value, .. }
            | Expr::DictKeys { input: value }
            | Expr::MapCopy { input: value }
            | Expr::MapSize { input: value }
            | Expr::MapKeys { input: value }
            | Expr::ArrayFlat { input: value }
            | Expr::MapValues { input: value }
            | Expr::TypedToArray { input: value }
            | Expr::Diverge { value, .. }
            | Expr::NumberText { value }
            | Expr::NumberRadix { value, .. }
            | Expr::NumberTest { value, .. }
            | Expr::MatchGroups { input: value }
            | Expr::MatchList { input: value, .. }
            | Expr::MatchArray { input: value, .. }
            | Expr::DictValues { input: value }
            | Expr::DictEntries { input: value, .. }
            | Expr::ByteLength { input: value }
            | Expr::ByteView { input: value }
            | Expr::BufferView { input: value }
            | Expr::TextEncode { input: value }
            | Expr::BigIntFrom { value }
            | Expr::BigIntNumber { value }
            | Expr::TextLength { input: value } => self.expression(value),
            Expr::NumberRadixValue { value, radix } => {
                self.fatal |= self.range_errors;
                self.expression(value);
                self.expression(radix);
            }
            Expr::TypedAt { input, index, .. } => {
                if !self.skip_subscripts || !matches!(&**input, Expr::Variable { .. }) {
                    self.expression(input);
                }
                self.expression(index);
            }
            Expr::Dyn { op, args, .. } => {
                use crate::ir::DynOp as D;
                if matches!(op, D::Parse | D::Call) {
                    self.fatal = true;
                    self.throws = true;
                }
                // A `TypeError` (a property of `undefined`, `in` on a primitive, ...) is caught
                // where the program catches; elsewhere it ends the program.
                if self.range_errors
                    && matches!(
                        op,
                        D::Get
                            | D::GetAt
                            | D::Set
                            | D::SetAt
                            | D::Delete
                            | D::Has
                            | D::HasOwn
                            | D::HasOwnProperty
                            | D::CallToString
                            | D::ConstructorIs
                            | D::ConstructorName
                            | D::CallMissing
                            | D::Method
                            | D::Keys
                            | D::Values
                            | D::Entries
                            | D::Iterate
                            | D::Destructure
                            | D::Elements
                            | D::LooseEquals
                            | D::Fill
                            | D::CopyWithin
                            | D::Splice
                            | D::Flat
                            | D::Text
                            | D::Number
                            | D::Join
                    )
                {
                    self.fatal = true;
                }
                self.expressions(args);
            }
            Expr::Inspect { value, .. } => self.expression(value),
            Expr::JsonStringify {
                value,
                space,
                dynamic,
                replacer,
                keys,
                ..
            } => {
                // A circular dynamic value or a replacer throws a `TypeError`.
                self.fatal |= self.range_errors && *dynamic;
                self.expression(value);
                for part in [space, replacer, keys].into_iter().flatten() {
                    self.expression(part);
                }
            }
            Expr::NumberFormat { value, digits, op } => {
                self.fatal |= self.range_errors && format_throws(*op, digits.as_deref());
                self.expression(value);
                if let Some(digits) = digits {
                    self.expression(digits);
                }
            }
            // Owned function values always return `Result` (any JavaScript function can throw).
            Expr::Func { value, .. } | Expr::Lend { value } => {
                self.throws = true;
                self.expression(value);
            }
            Expr::CallFunc { callee, args, .. } => {
                self.fatal = true;
                self.throws = true;
                self.expression(callee);
                self.expressions(args);
            }
            Expr::CellNew { value }
            | Expr::CellGet { cell: value }
            | Expr::CellIncrement { cell: value, .. } => self.expression(value),
            Expr::CellSet { cell, value } => {
                self.expression(cell);
                self.expression(value);
            }
            Expr::Host { op, args } => {
                if crate::emitter::host::throws(op, false) {
                    self.fatal = true;
                    self.throws = true;
                }
                self.expressions(args);
            }
            // A call into JavaScript (interop mode) can throw.
            Expr::Js { receiver, args, .. } => {
                self.fatal = true;
                self.throws = true;
                if let Some(receiver) = receiver {
                    self.expression(receiver);
                }
                self.expressions(args);
            }
            Expr::ArraySearch {
                input,
                needle,
                start,
                ..
            } => {
                self.expression(input);
                self.expression(needle);
                if let Some(start) = start {
                    self.expression(start);
                }
            }
            Expr::ArrayFill { length, value, .. } => {
                self.fatal |= self.range_errors && array_length_throws(length, false);
                self.expression(length);
                self.expression(value);
            }
            Expr::ArrayRange { length } => {
                self.fatal |= self.range_errors && array_length_throws(length, true);
                self.expression(length);
            }
            Expr::BytesWords { input, count } => {
                self.expression(input);
                self.expression(count);
            }
            Expr::TypedNew {
                length,
                source,
                fill,
                ..
            } => {
                self.fatal |=
                    self.range_errors && length.as_deref().is_some_and(typed_length_throws);
                for value in [length, source, fill].into_iter().flatten() {
                    self.expression(value);
                }
            }
            Expr::Increment { name, .. } => {
                self.names.insert(name);
                self.assigned.insert(name);
            }
            Expr::AssignValue { name, value, cell } => {
                self.expression(value);
                self.names.insert(name);
                // A cell changes what it holds, not the local.
                if !cell {
                    self.assigned.insert(name);
                    self.value_assigned.insert(name);
                }
            }
            Expr::MatchGet { input, .. }
            | Expr::MatchIndex { input, .. }
            | Expr::MatchLength { input }
            | Expr::MatchGroup { input, .. } => {
                if let Expr::Variable { name } = &**input {
                    *self.match_reads.entry(name).or_default() += 1;
                }
                self.expression(input);
            }
            Expr::Variable { name }
            | Expr::Move { name }
            | Expr::Copy { name }
            | Expr::MoveField { name, .. } => {
                self.names.insert(name);
                *self.reads.entry(name).or_default() += 1;
            }
            Expr::Take { name } => {
                self.names.insert(name);
                self.assigned.insert(name);
                *self.reads.entry(name).or_default() += 1;
            }
            Expr::Literal { .. }
            | Expr::NonFinite { .. }
            | Expr::TextLiteral { .. }
            | Expr::Undefined { .. }
            | Expr::Stopped { .. }
            | Expr::FuncSelf { .. }
            | Expr::Void
            | Expr::SymbolNew => {}
            Expr::Await { .. }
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
            | Expr::Settle { .. }
            | Expr::PromiseTry { .. }
            | Expr::PromiseThen { .. }
            | Expr::PromiseFinally { .. }
            | Expr::PromiseCombine { .. }
            | Expr::PromiseAllTuple { .. }
            | Expr::QueueMicrotask { .. }
            | Expr::SetTimeout { .. } => {
                self.promise_parts(expr);
            }
        }
    }

    /// Promise operations: an `await` can fail (a rejection), every other failure is the
    /// promise's; callbacks are bodies of their own, like closures.
    fn promise_parts(&mut self, expr: &'a Expr) {
        self.throws = true;
        match expr {
            Expr::Await { value, .. } => {
                self.fatal = true;
                self.expression(value);
            }
            Expr::PromiseValue { value }
            | Expr::PromiseDirect { value, .. }
            | Expr::ResolverOf { value }
            | Expr::PromiseOf { value }
            | Expr::ErrorObject { value, .. }
            | Expr::PrimitiveReason { value, .. }
            | Expr::PromiseReject { error: value, .. }
            | Expr::PromiseCombine { input: value, .. } => self.expression(value),
            Expr::NewError {
                message,
                dom_name,
                cause,
                errors,
                ..
            } => {
                self.expression(message);
                if let Some(dom_name) = dom_name {
                    self.expression(dom_name);
                }
                if let Some(cause) = cause {
                    self.expression(cause);
                }
                if let Some(errors) = errors {
                    self.expression(errors);
                }
            }
            Expr::CaughtError { name } => {
                self.names.insert(name);
            }
            Expr::Settle { name, value, .. } => {
                self.names.insert(name);
                if let Some(value) = value {
                    self.expression(value);
                }
            }
            Expr::PromiseThen {
                input,
                fulfilled,
                rejected,
                ..
            } => {
                self.expression(input);
                for callback in [fulfilled, rejected].into_iter().flatten() {
                    self.expression(callback);
                }
            }
            Expr::PromiseFinally { input, callback } => {
                self.expression(input);
                self.expression(callback);
            }
            Expr::PromiseAllTuple { items, .. } => self.expressions(items),
            Expr::DynamicImport { runs, value, .. } => {
                // (What a module throws rejects the promise.)
                self.throws |= !runs.is_empty();
                if let Some(value) = value {
                    self.expression(value);
                }
            }
            Expr::PromiseTry { callback, args } | Expr::QueueMicrotask { callback, args, .. } => {
                self.expression(callback);
                self.expressions(args);
            }
            Expr::SetTimeout {
                callback,
                delay,
                args,
                ..
            } => {
                self.expression(callback);
                self.expression(delay);
                self.expressions(args);
            }
            _ => {}
        }
    }

    fn expressions(&mut self, expressions: &'a [Expr]) {
        for expr in expressions {
            self.expression(expr);
        }
    }
}

/// The body of a closure, an async block, a detached callback or a promise executor: a body
/// whose failures are its own.
pub(crate) fn nested_body(expr: &Expr) -> Option<&[Stmt]> {
    match expr {
        Expr::Closure { body, .. }
        | Expr::Async { body, .. }
        | Expr::Detached { body, .. }
        | Expr::PromiseNew { body, .. }
        | Expr::Generator { body, .. } => Some(body),
        _ => None,
    }
}

/// The names a body calls as function values, with the optional chain inputs they come from.
fn chained<'a>(mut invoked: Vec<&'a str>, chains: &[(&'a str, &'a str)]) -> Vec<&'a str> {
    for (chain, input) in chains {
        if invoked.contains(chain) {
            invoked.push(input);
        }
    }
    invoked
}

/// A body that can fail: a function's, a closure's or a `try` block's. Names resolve in
/// `owner`'s scope.
struct Node<'a> {
    owner: &'a str,
    closure: Option<usize>,
    /// A `try` block (by address): its failure is its own.
    block: Option<usize>,
    fatal: bool,
    calls: Vec<&'a str>,
    invoked: Vec<&'a str>,
    passed: Vec<(&'a str, usize, &'a Expr)>,
}

/// Module functions used as values anywhere in the module (passed, stored or bound), rather
/// than only called by name.
pub(crate) fn function_values(module: &Module) -> HashSet<&str> {
    fn take<'a>(
        effects: &Effects<'a>,
        found: &mut HashSet<&'a str>,
        pending: &mut Vec<&'a [Stmt]>,
    ) {
        found.extend(effects.references.iter().copied());
        for (_, expr) in &effects.closures {
            if let Some(body) = nested_body(expr) {
                pending.push(body);
            }
        }
    }
    let mut found = HashSet::new();
    let mut pending: Vec<&[Stmt]> = Vec::new();
    for item in &module.items {
        match item {
            Item::Function { body, params, .. } => {
                pending.push(body);
                for default in params.iter().filter_map(|param| param.default.as_ref()) {
                    let mut effects = Effects::default();
                    effects.expression(default);
                    take(&effects, &mut found, &mut pending);
                }
            }
            Item::Constant { value, .. } | Item::Static { value, .. } => {
                let mut effects = Effects::default();
                effects.expression(value);
                take(&effects, &mut found, &mut pending);
            }
        }
    }
    while let Some(body) = pending.pop() {
        let mut effects = Effects::default();
        effects.statements(body);
        take(&effects, &mut found, &mut pending);
    }
    found
}

/// Functions that can fail (directly, through calls, or by calling a function value that can
/// fail), whether the module reads DataViews, and whether it throws its own errors. A
/// function-typed parameter can fail when some caller passes a function value that can; a
/// closure can fail when its body can (a `throw` in it leaves the closure, not its owner).
pub(crate) fn fallible_functions(module: &Module) -> (Fallible<'_>, bool, bool) {
    type EffectsWorkItem<'a> = (Option<usize>, Option<&'a Expr>, Option<&'a [Stmt]>);

    let mut nodes = Vec::new();
    let mut data_view = false;
    let mut throws = false;
    let catches = module.items.iter().any(|item| match item {
        Item::Function { body, .. } => {
            let mut effects = Effects::default();
            effects.statements(body);
            effects.has_try
        }
        Item::Constant { value, .. } | Item::Static { value, .. } => {
            let mut effects = Effects::default();
            effects.expression(value);
            effects.has_try
        }
    });
    // Per function: parameter names (by index) and closures bound to locals.
    let mut external_failures = HashSet::new();
    let mut params: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut locals: HashMap<(&str, &str), Vec<usize>> = HashMap::new();
    for item in &module.items {
        let (name, initial_expr, initial_body) = match item {
            Item::Function {
                name,
                body,
                params: declared,
                ..
            } => {
                params.insert(
                    name,
                    declared.iter().map(|param| param.name.as_str()).collect(),
                );
                for (index, parameter) in declared.iter().enumerate() {
                    if parameter.external_failure {
                        external_failures.insert((name.as_str(), index));
                        throws = true;
                    }
                }
                (name.as_str(), None, Some(body.as_slice()))
            }
            Item::Constant { name, value, .. } | Item::Static { name, value, .. } => {
                (name.as_str(), Some(value), None)
            }
        };
        let mut pending: Vec<EffectsWorkItem<'_>> = vec![(None, initial_expr, initial_body)];
        // (What a parameter defaults to runs in the function.)
        if let Item::Function {
            params: declared, ..
        } = item
        {
            pending.extend(
                declared
                    .iter()
                    .filter_map(|param| param.default.as_ref())
                    .map(|default| (None, Some(default), None)),
            );
            // (A function it defaults to is one it is given.)
            let given = declared.iter().enumerate().filter_map(|(index, param)| {
                let default = param.default.as_ref()?;
                matches!(default, Expr::Closure { .. } | Expr::FnRef { .. })
                    .then_some((name, index, default))
            });
            nodes.push(Node {
                owner: name,
                closure: None,
                block: None,
                fatal: false,
                calls: Vec::new(),
                invoked: Vec::new(),
                passed: given.collect(),
            });
        }
        while let Some((closure, expr, body)) = pending.pop() {
            let mut effects = Effects {
                range_errors: catches,
                ..Effects::default()
            };
            if let Some(body) = body {
                effects.statements(body);
            } else if let Some(expr) = expr {
                effects.expression(expr);
            }
            data_view |= effects.data_view;
            throws |= effects.throws;
            for (local, expr) in &effects.closures {
                let address = std::ptr::from_ref(*expr) as usize;
                if let Some(local) = local {
                    locals.entry((name, local)).or_default().push(address);
                }
                if let Some(body) = nested_body(expr) {
                    pending.push((Some(address), None, Some(body)));
                }
            }
            for block in effects.tries {
                nodes.push(Node {
                    owner: name,
                    closure,
                    block: Some(block.address),
                    fatal: block.fatal,
                    calls: block.calls,
                    invoked: chained(block.invoked, &block.chains),
                    passed: Vec::new(),
                });
            }
            let invoked = chained(effects.invoked, &effects.chains);
            nodes.push(Node {
                owner: name,
                closure,
                block: None,
                fatal: effects.fatal,
                calls: effects.calls,
                invoked,
                passed: effects.passed,
            });
        }
    }
    let mut fallible = Fallible {
        functions: HashSet::new(),
        params: external_failures,
        closures: HashSet::new(),
        tries: HashSet::new(),
        catches,
    };
    let value_fails = |fallible: &Fallible<'_>, owner: &str, name: &str| {
        params.get(owner).is_some_and(|names| {
            names
                .iter()
                .position(|param| *param == name)
                .is_some_and(|index| fallible.params.contains(&(owner, index)))
        }) || locals.get(&(owner, name)).is_some_and(|closures| {
            closures
                .iter()
                .any(|address| fallible.closures.contains(address))
        })
    };
    // Module code with a top-level `await` fails `init` by rejecting, which its callers see.
    let waits = module.load.is_some()
        && module.items.iter().any(|item| {
            matches!(item, Item::Function { name, result, .. } if name == "__tsr_load" && result.promised().is_some())
        });
    throws |= waits;
    let mut changed = true;
    while changed {
        changed = false;
        for node in &nodes {
            let fails = node.fatal
                || node.calls.iter().any(|callee| {
                    fallible.functions.contains(callee) || waits && *callee == "__tsr_load"
                })
                || node
                    .invoked
                    .iter()
                    .any(|name| value_fails(&fallible, node.owner, name));
            if fails {
                changed |= match (node.block, node.closure) {
                    (Some(address), _) => fallible.tries.insert(address),
                    (None, Some(address)) => fallible.closures.insert(address),
                    (None, None) => fallible.functions.insert(node.owner),
                };
            }
            for (callee, index, arg) in &node.passed {
                let fails = match arg {
                    Expr::Closure { .. } => fallible
                        .closures
                        .contains(&(std::ptr::from_ref(*arg) as usize)),
                    Expr::FnRef { name } => fallible.functions.contains(name.as_str()),
                    Expr::Variable { name } => value_fails(&fallible, node.owner, name),
                    // An owned function value can always fail.
                    Expr::Lend { .. } => true,
                    _ => false,
                };
                if fails {
                    changed |= fallible.params.insert((callee, *index));
                }
            }
        }
    }
    (fallible, data_view, throws)
}

/// Whether an expression is one of the promise operations (rendered by emitter/promises.rs).
pub(crate) fn is_promise_expression(expr: &Expr) -> bool {
    matches!(
        expr,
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
            | Expr::SetTimeout { .. }
    )
}

/// Whether an expression is one of the generator operations (rendered by emitter/generators.rs).
pub(crate) fn is_generator_expression(expr: &Expr) -> bool {
    matches!(
        expr,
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
            | Expr::GenErase { .. }
    )
}
