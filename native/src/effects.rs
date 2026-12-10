use crate::ir::{Expr, Item, Module, Stmt};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct Effects<'a> {
    fatal: bool,
    throws: bool,
    data_view: bool,
    calls: Vec<&'a str>,
    names: HashSet<&'a str>,
    /// Locals the body changes: assignments, pushes, keyed sets and increments.
    assigned: HashSet<&'a str>,
}

/// Every local name a body reads or writes.
pub(crate) fn assigned_names(body: &[Stmt]) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.statements(body);
    effects.assigned
}

pub(crate) fn used_names(body: &[Stmt]) -> HashSet<&str> {
    let mut effects = Effects::default();
    effects.statements(body);
    effects.names
}

impl<'a> Effects<'a> {
    fn statements(&mut self, statements: &'a [Stmt]) {
        for statement in statements {
            match statement {
                Stmt::Assign { name, value, .. } => {
                    self.names.insert(name);
                    self.assigned.insert(name);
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
                Stmt::While { test, body } => {
                    self.expression(test);
                    self.statements(body);
                }
                Stmt::For {
                    init,
                    test,
                    update,
                    body,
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
                Stmt::ForOf { input, body, .. } | Stmt::ForOfMap { input, body, .. } => {
                    self.expression(input);
                    self.statements(body);
                }
                Stmt::ForEach { input, callback } => {
                    self.expression(input);
                    self.callback(callback);
                }
                Stmt::Break | Stmt::Continue => {}
                Stmt::Throw { message, .. } => {
                    self.fatal = true;
                    self.throws = true;
                    self.expression(message);
                }
            }
        }
    }

    fn callback(&mut self, callback: &'a crate::ir::Callback) {
        for name in [&callback.accumulator, &callback.element, &callback.index]
            .into_iter()
            .flatten()
        {
            self.names.insert(name);
        }
        self.statements(&callback.body);
    }

    fn expression(&mut self, expr: &'a Expr) {
        match expr {
            Expr::OptionalChain { input, name, then } => {
                self.names.insert(name);
                self.expression(input);
                self.expression(then);
            }
            Expr::ArrayCallback {
                input,
                callback,
                initial,
                ..
            } => {
                self.expression(input);
                if let Some(initial) = initial {
                    self.expression(initial);
                }
                self.callback(callback);
            }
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
                self.expressions(args);
            }
            Expr::Conditional { test, yes, no } => {
                self.expression(test);
                self.expression(yes);
                self.expression(no);
            }
            Expr::Binary { left, right, .. }
            | Expr::TextConcat { left, right }
            | Expr::ByteCompare { left, right, .. }
            | Expr::ByteFallback { left, right }
            | Expr::ByteAt {
                input: left,
                index: right,
            }
            | Expr::ArrayAt {
                input: left,
                index: right,
            }
            | Expr::DictGet {
                input: left,
                key: right,
            }
            | Expr::MapGet {
                input: left,
                key: right,
            }
            | Expr::MapHas {
                input: left,
                key: right,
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
            Expr::ByteSubarray { input, args }
            | Expr::TextCharCodeAt { input, args }
            | Expr::TextCharAt { input, args }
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
                self.expression(input);
                self.expression(needle);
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
            Expr::RegexCall { input, args, .. } | Expr::TextOp { input, args, .. } => {
                self.expression(input);
                for arg in args {
                    self.expression(arg);
                }
            }
            Expr::DictLiteral { entries, .. } => {
                for entry in entries {
                    self.expression(&entry.value);
                }
            }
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
            Expr::MapChange { name, args, .. } => {
                self.names.insert(name);
                self.assigned.insert(name);
                self.expressions(args);
            }
            Expr::TextFromCodes { args }
            | Expr::Extremum { args, .. }
            | Expr::ArrayLiteral { items: args, .. }
            | Expr::ArrayConcat { parts: args, .. }
            | Expr::RecordLiteral { fields: args, .. } => self.expressions(args),
            Expr::Group { value }
            | Expr::Unary { value, .. }
            | Expr::Math { value, .. }
            | Expr::Truthy { value }
            | Expr::ArrayLength { input: value }
            | Expr::IsUndefined { value, .. }
            | Expr::Unwrap { value }
            | Expr::Some { value }
            | Expr::Field { input: value, .. }
            | Expr::DictKeys { input: value }
            | Expr::MapCopy { input: value }
            | Expr::MapSize { input: value }
            | Expr::MapKeys { input: value }
            | Expr::MapValues { input: value }
            | Expr::NumberText { value }
            | Expr::NumberRadix { value, .. }
            | Expr::NumberTest { value, .. }
            | Expr::MatchGet { input: value, .. }
            | Expr::MatchIndex { input: value }
            | Expr::MatchLength { input: value }
            | Expr::MatchGroup { input: value, .. }
            | Expr::DictValues { input: value }
            | Expr::ByteLength { input: value }
            | Expr::TextLength { input: value } => self.expression(value),
            Expr::Increment { name, .. } => {
                self.names.insert(name);
                self.assigned.insert(name);
            }
            Expr::Variable { name } | Expr::Move { name } | Expr::Copy { name } => {
                self.names.insert(name);
            }
            Expr::Literal { .. }
            | Expr::TextLiteral { .. }
            | Expr::Undefined { .. }
            | Expr::Void => {}
        }
    }

    fn expressions(&mut self, expressions: &'a [Expr]) {
        for expr in expressions {
            self.expression(expr);
        }
    }
}

/// Functions that can fail (directly or through calls), whether the module reads DataViews,
/// and whether it throws its own errors.
pub(crate) fn fallible_functions(module: &Module) -> (HashSet<&str>, bool, bool) {
    let mut callers: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut result = HashSet::new();
    let mut pending = Vec::new();
    let mut data_view = false;
    let mut throws = false;
    for item in &module.items {
        if let Item::Function { name, body, .. } = item {
            let mut effects = Effects::default();
            effects.statements(body);
            data_view |= effects.data_view;
            throws |= effects.throws;
            if effects.fatal && result.insert(name.as_str()) {
                pending.push(name.as_str());
            }
            for callee in effects.calls {
                callers.entry(callee).or_default().push(name);
            }
        }
    }
    while let Some(fallible) = pending.pop() {
        for caller in callers.remove(fallible).unwrap_or_default() {
            if result.insert(caller) {
                pending.push(caller);
            }
        }
    }
    (result, data_view, throws)
}
