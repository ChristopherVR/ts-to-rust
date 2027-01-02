//! A value that may be missing, named once it is known to be there: `if let Some(node) = &node` and
//! `let Some(item) = found else { return };` for a test followed by `.expect(..)` at every use.
//! This is done to the finished text, as `accessors` is: only where every use of the name the
//! pattern covers is such a read, which then cannot fail.

use super::paths::{part_of_name, skipped};

/// What follows a value that is there.
const DEFINED: &str = ".expect(\"value is not undefined\")";

#[derive(Clone, Copy, Eq, PartialEq)]
enum Read {
    /// `x.expect(..)`: a copy, or the value itself where nothing uses it again.
    Value,
    /// `x.as_ref().expect(..)`.
    Reference,
    /// `x.clone().expect(..)`.
    Clone,
}

struct Use {
    at: usize,
    end: usize,
    read: Read,
}

/// `source` with patterns for the values it tests for being there.
pub(super) fn with_patterns(source: &str) -> String {
    let mut output = String::with_capacity(source.len());
    let mut rest = source;
    while !rest.is_empty() {
        // (An item ends at a brace that starts its line.)
        let end = rest.find("\n}\n").map_or(rest.len(), |at| at + 3);
        let (item, after) = rest.split_at(end);
        if item.contains(DEFINED)
            && [".is_none()", ".is_some()", ".pop()", FILLED, NOT_ZERO]
                .iter()
                .any(|test| item.contains(test))
        {
            output.push_str(&in_item(item));
        } else {
            output.push_str(&eager(item, false));
        }
        rest = after;
    }
    output
}

fn in_item(item: &str) -> String {
    let mut text = item.to_owned();
    let mut at = 0;
    while at < text.len() {
        if let Some(end) = skipped(&text, at) {
            at = end;
            continue;
        }
        if !part_of_name(text.as_bytes()[at]) {
            at += 1;
            continue;
        }
        let end = word_end(&text, at);
        let found = if &text[at..end] == "if" {
            with_value(&text, at)
                .or_else(|| split_guard(&text, at))
                .or_else(|| without_value(&text, at))
        } else if &text[at..end] == "while" {
            popping(&text, at)
        } else if text[end..].starts_with(".is_") {
            in_operand(&text, at, end)
        } else {
            None
        };
        if let Some((from, to, new)) = found {
            text.replace_range(from..to, &new);
            // (What is in the block may have tests of its own.)
            at = if text[from..].starts_with("if ") {
                from + 2
            } else {
                from
            };
            continue;
        }
        at = end;
    }
    shorthand(&looped(&eager(&text, true)))
}

/// `text` with `while let Some(x) = y { … }` for `loop { let Some(x) = y else { break; }; … }`, where
/// `y` holds nothing for the time of the body.
fn looped(text: &str) -> String {
    const LOOP: &str = "loop {";
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(LOOP) {
        let (before, after) = rest.split_at(at + LOOP.len());
        let pattern = after.trim_start();
        let found = pattern
            .starts_with("let ::core::option::Option::Some(")
            .then(|| pattern.split_once(" else {"))
            .flatten()
            .filter(|(head, _)| {
                !["{", ";", "lock", "borrow", "read(", "write(", "with("]
                    .iter()
                    .any(|part| head.contains(part))
            })
            .and_then(|(head, left)| {
                let left = left.trim_start().strip_prefix("break;")?;
                Some((head, left.trim_start().strip_prefix("};")?))
            });
        if let Some((head, left)) = found {
            output.push_str(&before[..at]);
            output.push_str(&format!("while {head} {{"));
            rest = left;
        } else {
            output.push_str(before);
            rest = after;
        }
    }
    output.push_str(rest);
    output
}

/// `text` with `R { cost }` for `R { cost: cost }`, which a name in place of a value can leave.
fn shorthand(text: &str) -> String {
    let mut output = text.to_owned();
    let mut at = 0;
    while at < output.len() {
        if let Some(end) = skipped(&output, at) {
            at = end;
            continue;
        }
        if !part_of_name(output.as_bytes()[at]) {
            at += 1;
            continue;
        }
        let end = word_end(&output, at);
        let name = &output[at..end];
        let same = output[end..]
            .strip_prefix(": ")
            .and_then(|rest| rest.strip_prefix(name))
            .is_some_and(|rest| rest.starts_with(',') || rest.starts_with(" }"));
        if same && (output[..at].ends_with("{ ") || output[..at].ends_with(", ")) {
            output.replace_range(end..end + 2 + name.len(), "");
        }
        at = end;
    }
    output
}

/// `text` with `a.unwrap_or(b)` for `a.unwrap_or_else(|| b)`, now that `b` is only a variable, or a
/// constant in a variant (`NumberOrString::Number(9.0)`).
/// (`names` is whether variables are given at once too.)
fn eager(text: &str, names: bool) -> String {
    const LAZY: &str = ".unwrap_or_else(|| ";
    let mut parts = text.split(LAZY);
    let mut output = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        let end = word_end(part, 0);
        let plain = names
            && end > 0
            && part[end..].starts_with(')')
            && !part.as_bytes()[0].is_ascii_digit()
            || holds_constant(part);
        output.push_str(if plain { ".unwrap_or(" } else { LAZY });
        output.push_str(part);
    }
    output
}

/// Whether `text` starts with a number in an enum's variant, and the bracket after it.
fn holds_constant(text: &str) -> bool {
    let Some(open) = text.find('(') else {
        return false;
    };
    let path = &text[..open];
    let variant = path.rsplit("::").next().unwrap_or_default();
    path.contains("::")
        && path.bytes().all(|byte| part_of_name(byte) || byte == b':')
        && variant.starts_with(|first: char| first.is_ascii_uppercase())
        && text[open + 1..]
            .split_once(')')
            .is_some_and(|(value, rest)| {
                rest.starts_with(')')
                    && value.starts_with(|first: char| first.is_ascii_digit() || first == '-')
                    && value
                        .bytes()
                        .all(|byte| part_of_name(byte) || byte == b'.' || byte == b'-')
            })
}

fn word_end(text: &str, at: usize) -> usize {
    at + text[at..]
        .bytes()
        .take_while(|byte| part_of_name(*byte))
        .count()
}

/// Where the bracket that `open` opens is closed.
pub(super) fn closing(text: &str, open: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut at = open;
    while at < text.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match text.as_bytes()[at] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
        at += 1;
    }
    None
}

/// Where the block that holds `at` ends.
fn block_end(text: &str, mut at: usize) -> usize {
    while at < text.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match text.as_bytes()[at] {
            b'(' | b'[' | b'{' => match closing(text, at) {
                Some(end) => at = end,
                None => return text.len(),
            },
            b')' | b']' | b'}' => return at,
            _ => {}
        }
        at += 1;
    }
    text.len()
}

/// The `{` that opens the block of the `if` whose condition starts at `from`.
fn opening(text: &str, from: usize) -> Option<usize> {
    let mut at = from;
    while at < text.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match text.as_bytes()[at] {
            // (A block that is an operand of the condition is part of it.)
            b'{' if text[from..at].trim().is_empty()
                || ["&&", "||", "!", "==", "!=", "<", ">"]
                    .iter()
                    .any(|operator| text[..at].trim_end().ends_with(operator)) =>
            {
                at = closing(text, at)?;
            }
            b'{' => return Some(at),
            b'(' | b'[' => at = closing(text, at)?,
            b';' | b'}' => return None,
            _ => {}
        }
        at += 1;
    }
    None
}

/// The parts of `a && b && c`, each without parentheses around it. `None` where another operator
/// binds less than `&&`.
fn conjuncts(text: &str) -> Option<Vec<&str>> {
    let text = text.trim();
    if text.starts_with('(') && closing(text, 0) == Some(text.len() - 1) {
        let inner = &text[1..text.len() - 1];
        // (`(a || b)` stays as it is.)
        return Some(
            conjuncts(inner)
                .filter(|parts| parts.len() > 1 || missing_test(parts[0]).is_some())
                .unwrap_or_else(|| vec![text]),
        );
    }
    let mut parts = Vec::new();
    let (mut from, mut at) = (0, 0);
    while at < text.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match text.as_bytes()[at] {
            b'(' | b'[' | b'{' => at = closing(text, at)?,
            b'|' => return None,
            b'&' if text[at..].starts_with("&&") && !text[from..at].trim().is_empty() => {
                parts.extend(conjuncts(&text[from..at])?);
                at += 1;
                from = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    if parts.is_empty() {
        return Some(vec![text]);
    }
    parts.extend(conjuncts(&text[from..])?);
    Some(parts)
}

/// A test of whether the variable `name` holds a value.
struct Test<'a> {
    name: &'a str,
    there: bool,
    filter: Option<Filter>,
}

/// What a value has to be besides being there.
enum Filter {
    Filled,
    NotZero,
    /// A closure.
    Other(String),
}

impl Filter {
    /// The closure that tests the value of `name`, of which the option holds a reference where it
    /// is `borrowed`.
    fn closure(&self, name: &str, borrowed: bool) -> String {
        match self {
            Self::Filled => format!("|{name}| !{name}.is_empty()"),
            Self::NotZero => format!(
                "|{name}| self::__tsr_int_ops::truthy({}{name})",
                if borrowed { "**" } else { "*" }
            ),
            Self::Other(closure) => closure.clone(),
        }
    }
}

/// A string that is there and not empty, which JavaScript's `if (text)` asks for.
const FILLED: &str = ".as_deref().is_some_and(|text| !text.is_empty())";

/// The same of a number: one that is there, and neither zero nor NaN.
const NOT_ZERO: &str = ".is_some_and(self::__tsr_int_ops::truthy)";

/// The test `text` is, if it is only one: `x.is_some()`, `!x.is_some()`, `x.is_none()`.
fn missing_test(text: &str) -> Option<Test<'_>> {
    if let Some(name) = text.strip_prefix('!') {
        let name = if name.starts_with('(') && closing(name, 0) == Some(name.len() - 1) {
            &name[1..name.len() - 1]
        } else {
            name
        };
        return missing_test(name).map(|test| Test {
            there: !test.there,
            ..test
        });
    }
    let (name, there, filter) = if let Some(name) = text.strip_suffix(".is_some()") {
        (name, true, None)
    } else if let Some(name) = text.strip_suffix(".is_none()") {
        (name, false, None)
    } else if let Some(name) = text.strip_suffix(FILLED) {
        (name, true, Some(Filter::Filled))
    } else {
        (text.strip_suffix(NOT_ZERO)?, true, Some(Filter::NotZero))
    };
    let name = name
        .strip_prefix('(')
        .and_then(|name| name.strip_suffix(')'))
        .unwrap_or(name);
    (!name.is_empty() && name.bytes().all(part_of_name) && !name.as_bytes()[0].is_ascii_digit())
        .then_some(Test {
            name,
            there,
            filter,
        })
}

/// How a pattern takes a variable.
struct Taken {
    name: String,
    /// The pattern gives a reference to the value.
    borrowed: bool,
    /// The variable is a reference itself.
    lent: bool,
    filter: Option<Filter>,
}

impl Taken {
    /// The variable, for a method that takes the option.
    fn held(&self) -> String {
        let mut held = self.name.clone();
        if self.borrowed {
            held.push_str(".as_ref()");
        }
        if let Some(filter) = &self.filter {
            held.push_str(&format!(
                ".filter({})",
                filter.closure(&self.name, self.borrowed)
            ));
        }
        held
    }

    /// What `if let Some(x) =` matches.
    fn matched(&self) -> String {
        match (&self.filter, self.borrowed, self.lent) {
            (Some(_), ..) => self.held(),
            (None, true, false) => format!("&{}", self.name),
            _ => self.name.clone(),
        }
    }
}

/// Every use of the variable `name` in `text`, where each reads the value it then has.
fn uses(text: &str, name: &str) -> Option<Vec<Use>> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < text.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        if !part_of_name(text.as_bytes()[at]) {
            at += 1;
            continue;
        }
        let end = word_end(text, at);
        if &text[at..end] != name || other_name(text, at, end) {
            at = end;
            continue;
        }
        let rest = &text[end..];
        let (read, call) = if rest.starts_with(DEFINED) {
            (Read::Value, "")
        } else if rest.starts_with(".as_ref()") {
            (Read::Reference, ".as_ref()")
        } else if rest.starts_with(".clone()") {
            (Read::Clone, ".clone()")
        } else {
            return None;
        };
        if !rest[call.len()..].starts_with(DEFINED) {
            return None;
        }
        let end = end + call.len() + DEFINED.len();
        found.push(Use { at, end, read });
        at = end;
    }
    Some(found)
}

/// Whether the name at `at..end` is that of a field or a method, or part of a path.
fn other_name(text: &str, at: usize, end: usize) -> bool {
    let before = &text[..at];
    let after = &text[end..];
    before.ends_with('.') && !before.ends_with("..")
        || before.ends_with("::")
        || after.starts_with("::")
        || after.starts_with('!') && !after.starts_with("!=")
        || after.starts_with(": ")
            && before.trim_end().ends_with(['{', ','])
            && !before.trim_end().ends_with("|,")
            && in_braces(text, at)
}

/// Whether the innermost bracket around `at` is a brace: what names a field there is in a literal
/// or a pattern of a type.
fn in_braces(text: &str, at: usize) -> bool {
    let mut depth = 0usize;
    for byte in text[..at].bytes().rev() {
        match byte {
            b')' | b']' | b'}' => depth += 1,
            b'(' | b'[' | b'{' if depth == 0 => return byte == b'{',
            b'(' | b'[' | b'{' => depth -= 1,
            b'|' | b';' if depth == 0 => return false,
            _ => {}
        }
    }
    false
}

/// `text` with the variable `name`, of which `uses` are all, as what a pattern gives: the value, or
/// with `borrowed` a reference to it.
fn named(text: &str, name: &str, uses: &[Use], borrowed: bool) -> String {
    let mut output = String::with_capacity(text.len());
    let mut copied = 0;
    for Use { at, end, read } in uses {
        let mut from = *at;
        let called = text[*end..].starts_with(['.', '[']);
        let value = match read {
            Read::Value => name.to_owned(),
            Read::Clone => format!("{name}.clone()"),
            Read::Reference if borrowed || called => name.to_owned(),
            Read::Reference => match text[copied..from].strip_suffix('*') {
                Some(_) => {
                    from -= 1;
                    name.to_owned()
                }
                None => format!("&{name}"),
            },
        };
        output.push_str(&text[copied..from]);
        output.push_str(&value);
        copied = *end;
    }
    output.push_str(&text[copied..]);
    output
}

/// Whether a pattern for `uses` in `text` borrows the value, where it can be written.
fn borrows(text: &str, uses: &[Use]) -> Option<bool> {
    let borrowed = uses.iter().all(|one| one.read != Read::Value);
    // (A closure that outlives the block owns what it uses.)
    (!uses.is_empty() && !(borrowed && text.contains("move |"))).then_some(borrowed)
}

/// Whether the variable `name` may be read after a test at `at` whose branches end at `end`: later
/// in the function, or at the next turn of a loop it is declared outside of. (A branch that leaves
/// may take its value then, and a pattern, which takes it at the test, may not.)
fn read_later(text: &str, at: usize, end: usize, name: &str) -> bool {
    let mentioned = |from: usize, to: usize| {
        let mut at = from;
        while at < to {
            if let Some(end) = skipped(text, at) {
                at = end;
            } else if part_of_name(text.as_bytes()[at]) {
                let end = word_end(text, at);
                if &text[at..end] == name && !other_name(text, at, end) {
                    return true;
                }
                at = end;
            } else {
                at += 1;
            }
        }
        false
    };
    let declaration = format!("{name}: ");
    let declared = text[..at]
        .rmatch_indices(&declaration)
        .map(|(found, _)| found)
        .find(|found| !text[..*found].bytes().last().is_some_and(part_of_name))
        .unwrap_or(0);
    // (A number or boolean is copied, and stays.)
    let ty = &text[(declared + declaration.len()).min(at)..at];
    if ["f64>", "bool>"].iter().any(|held| {
        ty.strip_prefix("::core::option::Option<")
            .is_some_and(|ty| ty.starts_with(held))
    }) {
        return false;
    }
    let between = &text[declared..at];
    let repeated = ["loop {", "while ", "for "]
        .iter()
        .any(|word| between.contains(word));
    repeated || mentioned(end, text.len())
}

/// How the pattern takes the variable `name`, which is declared before `at`.
fn taken(
    text: &str,
    at: usize,
    name: &str,
    borrowed: bool,
    filter: Option<Filter>,
) -> Option<Taken> {
    let mut before = &text[..at];
    loop {
        let found = before.rfind(name)?;
        let rest = &text[found + name.len()..];
        before = &text[..found];
        if before.bytes().last().is_some_and(part_of_name) || !rest.starts_with(": ") {
            continue;
        }
        let ty = &rest[2..];
        let lent = ty.starts_with("&::core::option::Option<");
        return (ty.starts_with("::core::option::Option<") || borrowed && lent).then(|| Taken {
            name: name.to_owned(),
            borrowed,
            lent,
            filter,
        });
    }
}

/// `if x.is_some() && test { .. }` at `at` with a pattern.
fn with_value(text: &str, at: usize) -> Option<(usize, usize, String)> {
    let open = opening(text, at + 3)?;
    let close = closing(text, open)?;
    let other = text[close + 1..].strip_prefix(" else {").and_then(|_| {
        let from = close + 1 + " else ".len();
        closing(text, from).map(|to| (from, to))
    });
    let tests = conjuncts(&text[at + 3..open])?;
    if let [test] = tests.as_slice()
        && let Some(Test {
            name,
            there,
            filter,
        }) = missing_test(test)
        && let Some((from, to)) = other
    {
        // `if x.is_none() { a } else { b }` is the pattern's other branch.
        let (yes, no) = if there {
            (&text[open..=close], &text[from..=to])
        } else {
            (&text[from..=to], &text[open..=close])
        };
        let found = uses(yes, name)?;
        let borrowed = borrows(yes, &found)?;
        if !borrowed && read_later(text, at, to + 1, name) {
            return None;
        }
        let value = taken(text, at, name, borrowed, filter)?;
        let yes = named(yes, name, &found, borrowed);
        return Some((
            at,
            to + 1,
            match whole_value(name, &value, &yes, no) {
                // (What follows `else` is a block.)
                Some(whole) if text[..at].ends_with("else ") => format!("{{ {whole} }}"),
                Some(whole) => whole,
                None => format!(
                    "if let ::core::option::Option::Some({name}) = {} {yes} else {no}",
                    value.matched()
                ),
            },
        ));
    }
    for (index, test) in tests.iter().enumerate() {
        let Some(Test {
            name,
            there: true,
            filter,
        }) = missing_test(test)
        else {
            continue;
        };
        let mut covered = tests[index + 1..]
            .iter()
            .map(|test| format!(" && {}", grouped(test)))
            .collect::<String>();
        covered.push(' ');
        covered.push_str(&text[open..close]);
        let Some(found) = uses(&covered, name) else {
            continue;
        };
        let Some(borrowed) = borrows(&covered, &found) else {
            continue;
        };
        if !borrowed && read_later(text, at, close, name) {
            continue;
        }
        let Some(value) = taken(text, at, name, borrowed, filter) else {
            continue;
        };
        // (Where only the tests need the value, `is_some_and` says so.)
        if tests.len() == index + 2
            && missing_test(tests[index + 1]).is_none()
            && filter_free(test)
            && uses(&text[open..close], name)?.is_empty()
        {
            continue;
        }
        let before: String = tests[..index]
            .iter()
            .map(|test| format!("{} && ", grouped(test)))
            .collect();
        return Some((
            at,
            close,
            format!(
                "if {before}let ::core::option::Option::Some({name}) = {}{}",
                value.matched(),
                named(&covered, name, &found, borrowed)
            ),
        ));
    }
    None
}

/// `while let Some(x) = stack.pop() {` for a loop that runs while there is something to take and
/// takes it first.
fn popping(text: &str, at: usize) -> Option<(usize, usize, String)> {
    let rest = text[at..].strip_prefix("while !")?;
    let (stack, rest) = rest.split_once(".is_empty() {")?;
    if stack.is_empty() || !stack.bytes().all(part_of_name) {
        return None;
    }
    let (declaration, value) = rest
        .trim_start()
        .strip_prefix("let ")?
        .split_once(&format!(" = {stack}.pop(){DEFINED};"))?;
    let name = declaration.split(": ").next()?;
    if name.is_empty() || !name.bytes().all(part_of_name) || declaration.contains([';', '=']) {
        return None;
    }
    Some((
        at,
        text.len() - value.len(),
        format!("while let ::core::option::Option::Some({name}) = {stack}.pop() {{"),
    ))
}

/// Whether `test` asks only for a value.
fn filter_free(test: &str) -> bool {
    missing_test(test).is_some_and(|test| test.filter.is_none())
}

/// Whether `text` can be the body of a closure: it stays in the function it is in.
fn stays(text: &str) -> bool {
    !["?", "return", "break", "continue", ".await", "__tsr_catch!"]
        .iter()
        .any(|word| text.contains(word))
}

/// `value` with a method where that is all `if let Some(name) = value { .. } else { .. }` says.
fn whole_value(name: &str, value: &Taken, yes: &str, no: &str) -> Option<String> {
    let inner = |block: &str| block[1..block.len() - 1].trim().to_owned();
    let (yes, no) = (inner(yes), inner(no));
    let held = value.held();
    // (A copy of the whole option.)
    let copy = || {
        if value.filter.is_none() {
            format!("{name}.clone()")
        } else {
            format!("{held}.cloned()")
        }
    };
    let borrowed = value.borrowed;
    if !stays(&yes) || !stays(&no) || no.contains(';') {
        return None;
    }
    if no == "::core::option::Option::None" {
        let some = "::core::option::Option::Some(";
        let given = yes.strip_prefix(some)?.strip_suffix(')')?;
        if closing(&yes, some.len() - 1) != Some(yes.len() - 1) {
            return None;
        }
        return Some(if given == name {
            held
        } else if borrowed
            && (given == format!("{name}.clone()")
                || given == format!("::std::borrow::ToOwned::to_owned({name})"))
        {
            copy()
        } else {
            format!("{held}.map(|{name}| {given})")
        });
    }
    let held = match borrowed {
        false if yes == name => held,
        true if yes == format!("{name}.clone()") => copy(),
        _ => return None,
    };
    Some(if no == "::std::vec![]" {
        format!("{held}.unwrap_or_default()")
    } else if no.contains(['(', '{', '!']) {
        format!("{held}.unwrap_or_else(|| {no})")
    } else {
        format!("{held}.unwrap_or({no})")
    })
}

/// `x.is_some() && test` and `x.is_none() || test`, where `x` starts at `at`, as one call.
fn in_operand(text: &str, at: usize, end: usize) -> Option<(usize, usize, String)> {
    let name = &text[at..end];
    let rest = &text[end..];
    let (test, operator, method) = if rest.starts_with(".is_some()") {
        (".is_some()", " && ", "is_some_and")
    } else if rest.starts_with(".is_none()") {
        (".is_none()", " || ", "is_none_or")
    } else {
        return None;
    };
    let (mut from, mut to) = (at, end + test.len());
    while text[..from].ends_with('(') && text[to..].starts_with(')') {
        from -= 1;
        to += 1;
    }
    let before = text[..from].trim_end();
    if before.ends_with(['!', '.', '&', '*']) && !(operator == " && " && before.ends_with("&&"))
        || before.bytes().last().is_some_and(part_of_name)
            && !["return", "if", "while"].iter().any(|word| {
                before
                    .strip_suffix(word)
                    .is_some_and(|rest| !rest.bytes().last().is_some_and(part_of_name))
            })
    {
        return None;
    }
    if !text[to..].starts_with(operator) {
        return None;
    }
    // (`((x.is_some()) && (a)) && (b)` is one test of `a && b`.)
    let mut parts = Vec::new();
    let mut start = to + operator.len();
    let stop = loop {
        let mut stop = start;
        while stop < text.len() {
            if let Some(next) = skipped(text, stop) {
                stop = next;
                continue;
            }
            match text.as_bytes()[stop] {
                b'(' | b'[' => stop = closing(text, stop)?,
                b'{' | b')' | b']' | b'}' | b',' | b';' | b'\n' => break,
                b'|' if operator == " && " => break,
                b'=' if text[stop..].starts_with("=>") => break,
                _ => {}
            }
            stop += 1;
        }
        let part = text[start..stop].trim_end();
        parts.push(part);
        let end = start + part.len();
        if text[..from].ends_with('(')
            && text[end..]
                .strip_prefix(')')
                .is_some_and(|rest| rest.starts_with(operator))
        {
            from -= 1;
            start = end + 1 + operator.len();
        } else {
            break end;
        }
    };
    let tested = &parts.join(operator);
    let found = uses(tested, name)?;
    let borrowed = borrows(tested, &found)?;
    if !stays(tested) || tested.contains("let ") {
        return None;
    }
    let value = taken(text, at, name, borrowed, None)?.held();
    let tested = named(tested, name, &found, borrowed);
    let tested = if conjuncts(&tested).is_some_and(|parts| parts.len() == 1)
        && tested.starts_with('(')
        && closing(&tested, 0) == Some(tested.len() - 1)
    {
        tested[1..tested.len() - 1].to_owned()
    } else {
        tested
    };
    // (`|x| f(x)` is `f`.)
    let function = tested
        .strip_suffix(&format!("({name})"))
        .filter(|path| path.bytes().all(|byte| part_of_name(byte) || byte == b':'));
    let test = function.map_or_else(|| format!("|{name}| {tested}"), str::to_owned);
    Some((from, stop, format!("{value}.{method}({test})")))
}

fn grouped(test: &str) -> String {
    let whole = test.starts_with('(') && closing(test, 0) == Some(test.len() - 1);
    if whole || test.starts_with("let ") || missing_test(test).is_some() {
        test.to_owned()
    } else {
        format!("({test})")
    }
}

/// The longest block that leaves which is written once for each thing a guard asks.
const SHORT_LEAVE: usize = 90;

/// `if x.is_none() || test { return; }` at `at` as two guards, of which the first gives `x`, and
/// the rest of the block they are in.
fn split_guard(text: &str, at: usize) -> Option<(usize, usize, String)> {
    let open = opening(text, at + 3)?;
    let close = closing(text, open)?;
    let parts = disjuncts(&text[at + 3..open]);
    let block = &text[open..=close];
    if parts.len() < 2 || block.len() > SHORT_LEAVE || block.matches(';').count() > 1 {
        return None;
    }
    let line = text[..at].rfind('\n').map_or(0, |found| found + 1);
    // (What is asked before only compares, so it may be asked later, or not at all.)
    let compares = |part: &str| {
        let calls = [".is_some()", ".is_none()", ".is_empty()", ".len()"];
        let plain = calls
            .iter()
            .fold(part.to_owned(), |part, call| part.replace(call, ""));
        !plain.contains(['(', '[', '{', '!', '/', '%', '"'])
    };
    for (index, part) in parts.iter().enumerate() {
        let missing = missing_test(part).is_some_and(|test| !test.there);
        if missing {
            let others = parts
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != index)
                .map(|(_, part)| {
                    if parts.len() > 2 && missing_test(part).is_none() {
                        format!("({part})")
                    } else {
                        (*part).to_owned()
                    }
                })
                .collect::<Vec<_>>()
                .join(" || ");
            let split = format!(
                "{}{part} {block}\n{}if {others} {}",
                &text[..at + 3],
                &text[line..at],
                &text[open..]
            );
            if let Some((from, to, new)) = without_value(&split, at) {
                return Some((from, to - (split.len() - text.len()), new));
            }
        }
        if !compares(part) {
            break;
        }
    }
    None
}

/// `if x.is_none() { return .. }` at `at` with the rest of the block it is in.
fn without_value(text: &str, at: usize) -> Option<(usize, usize, String)> {
    let open = opening(text, at + 3)?;
    let parts = disjuncts(&text[at + 3..open]);
    let (test, rest) = (parts[0], &parts[1..]);
    let Test {
        name,
        there: false,
        mut filter,
    } = missing_test(test)?
    else {
        return None;
    };
    let close = closing(text, open)?;
    let line = text[..at].rfind('\n').map_or(0, |found| found + 1);
    if !text[line..at].trim().is_empty() || text[close + 1..].trim_start().starts_with("else") {
        return None;
    }
    let block = &text[open..=close];
    let last = block[1..block.len() - 1]
        .trim_end()
        .rsplit('\n')
        .next()?
        .trim_start();
    let leaves = ["return", "break", "continue"].iter().any(|word| {
        last.strip_prefix(word)
            .is_some_and(|rest| rest.starts_with([' ', ';']))
    });
    if !leaves || !last.ends_with(';') || !uses(block, name)?.is_empty() {
        return None;
    }
    let end = block_end(text, close + 1);
    let after = &text[close + 1..end];
    let found = uses(after, name)?;
    let borrowed = borrows(after, &found)?;
    // The variable made for this is the pattern's.
    let declared = text[..line].trim_end();
    let start = declared.rfind('\n').map_or(0, |found| found + 1);
    let declaration = declared[start..].trim_start();
    let made = declaration
        .strip_prefix("let ")
        .and_then(|rest| rest.strip_prefix(name))
        .and_then(|rest| rest.strip_prefix(": ::core::option::Option<"))
        .and_then(|rest| rest.split_once("> = "))
        .and_then(|(_, value)| value.strip_suffix(';'))
        .filter(|value| {
            !value.ends_with('}') && !value.contains("None") && !value.contains(DEFINED_NOTHING)
        });
    // (Of its own option a filter gets a reference, of a borrowed one a reference to that.)
    let lent = borrowed && made.is_none();
    if !rest.is_empty() {
        // `if x.is_none() || x.a == 0.0 { return }` leaves with a value that is no good, too.
        let rest = match rest {
            [one] => (*one).to_owned(),
            several => several
                .iter()
                .map(|part| format!("({part})"))
                .collect::<Vec<_>>()
                .join(" || "),
        };
        let tested = uses(&rest, name)?;
        if tested.is_empty()
            || !stays(&rest)
            || rest.contains(['{', ';'])
            || matches!(filter, Some(Filter::NotZero))
        {
            return None;
        }
        let copied = tested.iter().all(|one| one.read == Read::Value);
        if !copied && tested.iter().any(|one| one.read == Read::Value) {
            return None;
        }
        let clones = tested.iter().any(|one| one.read == Read::Clone);
        let tested = negated(&named(&rest, name, &tested, true));
        filter = Some(Filter::Other(match filter {
            Some(_) => format!("|{name}| !{name}.is_empty() && {tested}"),
            None if copied && lent => format!("|&&{name}| {tested}"),
            None if copied => format!("|&{name}| {tested}"),
            // (The filter of a borrowed option gets a reference to one, whose copy is no value.)
            None if lent && clones => format!("|&{name}| {tested}"),
            None => format!("|{name}| {tested}"),
        }));
    }
    // (`?` says the same.)
    let gives_none = block[1..block.len() - 1].trim() == "return ::core::option::Option::None;";
    if let Some(value) = made {
        let from = start + (declared[start..].len() - declaration.len());
        let value = match filter {
            Some(filter) => format!("({value}).filter({})", filter.closure(name, false)),
            None => value.to_owned(),
        };
        return Some((
            from,
            end,
            format!(
                "{}{}",
                if gives_none {
                    format!("let {name} = ({value})?;")
                } else {
                    format!("let ::core::option::Option::Some({name}) = {value} else {block};")
                },
                named(after, name, &found, false)
            ),
        ));
    }
    let value = taken(text, at, name, borrowed, filter)?;
    Some((
        at,
        end,
        format!(
            "{}{}",
            if gives_none {
                format!("let {name} = {}?;", value.held())
            } else {
                format!(
                    "let ::core::option::Option::Some({name}) = {} else {block};",
                    value.matched()
                )
            },
            named(after, name, &found, borrowed)
        ),
    ))
}

/// The parts of `a || b || c`, each without parentheses around it where it is one of several.
fn disjuncts(text: &str) -> Vec<&str> {
    let text = text.trim();
    if text.starts_with('(') && closing(text, 0) == Some(text.len() - 1) {
        return disjuncts(&text[1..text.len() - 1]);
    }
    let mut parts = Vec::new();
    let (mut from, mut at) = (0, 0);
    while at < text.len() {
        if let Some(end) = skipped(text, at) {
            at = end;
            continue;
        }
        match text.as_bytes()[at] {
            b'(' | b'[' | b'{' => match closing(text, at) {
                Some(end) => at = end,
                None => return vec![text],
            },
            b'|' if text[at..].starts_with("|| ") && !text[from..at].trim().is_empty() => {
                parts.extend(disjuncts(&text[from..at]));
                at += 1;
                from = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    if parts.is_empty() {
        return vec![text];
    }
    parts.extend(disjuncts(&text[from..]));
    parts
}

/// `!(test)`, as one writes it.
fn negated(test: &str) -> String {
    let test = match test.strip_prefix('(') {
        Some(inner) if closing(test, 0) == Some(test.len() - 1) => &inner[..inner.len() - 1],
        _ => test,
    };
    if let Some(value) = test.strip_suffix(".is_empty()")
        && value.bytes().all(|byte| part_of_name(byte) || byte == b'.')
    {
        return format!("!{test}");
    }
    // `f(x)` for `!(!f(x))`.
    if let Some(call) = test.strip_prefix('!')
        && let Some(open) = call.find('(')
        && call[..open]
            .bytes()
            .all(|byte| part_of_name(byte) || matches!(byte, b':' | b'.'))
        && closing(call, open) == Some(call.len() - 1)
    {
        return call.to_owned();
    }
    format!("!({test})")
}

/// Values whose type only the declaration says.
const DEFINED_NOTHING: &str = "::default()";

#[cfg(test)]
mod tests {
    use super::*;

    fn becomes(source: &str, expected: &str) {
        assert_eq!(with_patterns(source), expected);
    }

    fn stays(source: &str) {
        becomes(source, source);
    }

    #[test]
    fn what_the_patterns_leave_is_written_short() {
        assert_eq!(
            super::looped(
                "'a: loop {\n    let ::core::option::Option::Some(m) = next(x) else {\n        break;\n    };\n    f(m);\n}"
            ),
            "'a: while let ::core::option::Option::Some(m) = next(x) {\n    f(m);\n}"
        );
        // (A lock the value takes would be held for the whole body.)
        let held = "loop {\n    let ::core::option::Option::Some(m) = x.lock().pop() else {\n        break;\n    };\n}";
        assert_eq!(super::looped(held), held);
        assert_eq!(
            super::shorthand("R { cost: cost, path: path, a: a.b }"),
            "R { cost, path, a: a.b }"
        );
    }

    #[test]
    fn names_what_is_there() {
        becomes(
            "fn f(x: &::core::option::Option<T>) {\n    if x.is_some() {\n        g(x.as_ref().expect(\"value is not undefined\"));\n    }\n}\n",
            "fn f(x: &::core::option::Option<T>) {\n    if let ::core::option::Option::Some(x) = x {\n        g(x);\n    }\n}\n",
        );
        becomes(
            "fn f(x: ::core::option::Option<f64>) {\n    if (a) && (x.is_some()) && (x.expect(\"value is not undefined\") > 1.0) {\n        g(x.expect(\"value is not undefined\"));\n    } else { h(x); }\n}\n",
            "fn f(x: ::core::option::Option<f64>) {\n    if (a) && let ::core::option::Option::Some(x) = x && (x > 1.0) {\n        g(x);\n    } else { h(x); }\n}\n",
        );
    }

    #[test]
    fn keeps_a_value_that_is_read_again() {
        const FOUND: &str = "fn f() { let x: ::core::option::Option<A> = g(); ";
        const TAKEN: &str = "if x.is_some() && a { return x.expect(\"value is not undefined\"); }";
        stays(&format!("{FOUND}{TAKEN} if x.is_some() {{ h(); }} }}"));
        stays(&format!("{FOUND}loop {{ {TAKEN} }} }}"));
        becomes(
            &format!("{FOUND}{TAKEN} h() }}"),
            "fn f() { let x: ::core::option::Option<A> = g(); if let ::core::option::Option::Some(x) = x && (a) { return x; } h() }",
        );
    }

    #[test]
    fn leaves_where_it_is_missing() {
        becomes(
            "fn f() {\n    let x: ::core::option::Option<T> = g();\n    if x.is_none() {\n        return;\n    }\n    h(x.as_ref().expect(\"value is not undefined\"), x.clone().expect(\"value is not undefined\"));\n}\n",
            "fn f() {\n    let ::core::option::Option::Some(x) = g() else {\n        return;\n    };\n    h(&x, x.clone());\n}\n",
        );
    }

    #[test]
    fn gives_constants_in_variants_at_once() {
        for (text, expected) in [
            ("a.unwrap_or_else(|| b)", "a.unwrap_or(b)"),
            (
                "a.unwrap_or_else(|| self::__tsr_union::U::Number(9.0))",
                "a.unwrap_or(self::__tsr_union::U::Number(9.0))",
            ),
            (
                "a.unwrap_or_else(|| U::Number(-1_f64)).b()",
                "a.unwrap_or(U::Number(-1_f64)).b()",
            ),
            (
                "a.unwrap_or_else(|| U::Number(f(9.0)))",
                "a.unwrap_or_else(|| U::Number(f(9.0)))",
            ),
            (
                "a.unwrap_or_else(|| ops::number(9.0))",
                "a.unwrap_or_else(|| ops::number(9.0))",
            ),
            (
                "a.unwrap_or_else(|| U::Number(9.0).text())",
                "a.unwrap_or_else(|| U::Number(9.0).text())",
            ),
        ] {
            assert_eq!(super::eager(text, true), expected);
        }
    }

    #[test]
    fn uses_methods_for_whole_values() {
        let f = |body: &str| {
            format!(
                "fn f(x: ::core::option::Option<T>) {{\n    g({});\n}}\n",
                body.replace("^", DEFINED)
            )
        };
        for (body, expected) in [
            (
                "if x.is_some() { ::core::option::Option::Some(h(x.as_ref()^)) } else { ::core::option::Option::None }",
                "x.as_ref().map(|x| h(x))",
            ),
            (
                "if x.is_some() { ::core::option::Option::Some(x.clone()^) } else { ::core::option::Option::None }",
                "x.clone()",
            ),
            ("if x.is_none() { 0.0 } else { x^ }", "x.unwrap_or(0.0)"),
            (
                "if !(x.is_some()) { h(1) } else { x^ }",
                "x.unwrap_or_else(|| h(1))",
            ),
            ("(x.is_some()) && (x^ > 1.0)", "x.is_some_and(|x| x > 1.0)"),
            (
                "a || x.is_none() || x.as_ref()^.b && c",
                "a || x.as_ref().is_none_or(|x| x.b && c)",
            ),
            (
                "a && x.is_none() || x^ > 1.0",
                "a && x.is_none() || x^ > 1.0",
            ),
            ("!x.is_some() && x^ > 1.0", "!x.is_some() && x^ > 1.0"),
            (
                "x.is_some() && x^ > 1.0 || c",
                "x.is_some_and(|x| x > 1.0) || c",
            ),
        ] {
            becomes(&f(body), &f(expected));
        }
    }

    #[test]
    fn leaves_where_the_value_is_no_good() {
        let f = |test: &str, rest: &str| {
            // (A block that leaves this long is written once.)
            let leave = "return tell(\"the sites of a region that has none are no sites to look at, so there is none\");";
            format!("fn f(x: ::core::option::Option<T>) {{\n    {test} {{\n        {leave}\n    }}{rest}\n}}\n")
                .replace('^', DEFINED)
        };
        for (test, expected) in [
            (
                "if !x.as_deref().is_some_and(|text| !text.is_empty())",
                "let ::core::option::Option::Some(x) = x.as_ref().filter(|x| !x.is_empty()) else",
            ),
            (
                "if (!x.is_some()) || (x.as_ref()^.sites.is_empty())",
                "let ::core::option::Option::Some(x) = x.as_ref().filter(|x| !x.sites.is_empty()) else",
            ),
            (
                "if x.is_none() || x^ > 2.0 || b",
                "let ::core::option::Option::Some(x) = x.as_ref().filter(|&&x| !((x > 2.0) || (b))) else",
            ),
            (
                "if !x.is_some() || !h(x.clone()^)",
                "let ::core::option::Option::Some(x) = x.as_ref().filter(|&x| h(x.clone())) else",
            ),
        ] {
            becomes(
                &f(test, "\n    g(x.as_ref()^);"),
                &f(expected, ";\n    g(x);"),
            );
        }
    }

    #[test]
    fn takes_while_there_is_something() {
        let f = |body: &str| format!("fn f() {{\n    {body}\n}}\n").replace('^', DEFINED);
        becomes(
            &f(
                "while !s.is_empty() {\n        let x: T = s.pop()^;\n        g(x.is_none());\n    }",
            ),
            &f(
                "while let ::core::option::Option::Some(x) = s.pop() {\n        g(x.is_none());\n    }",
            ),
        );
        stays(&f(
            "while !s.is_empty() {\n        g();\n        let x: T = s.pop()^;\n        h(x.is_none());\n    }",
        ));
    }

    #[test]
    fn keeps_what_is_used_otherwise() {
        for other in ["x", "x.is_none()", "x = None", "S { x }", "|x| x"] {
            stays(&format!(
                "fn f(x: ::core::option::Option<f64>) {{\n    if x.is_some() {{\n        g(x.expect(\"value is not undefined\"), {other});\n    }}\n}}\n"
            ));
        }
        stays(
            "fn f(x: ::core::option::Option<f64>) {\n    if x.is_some() || b {\n        g(x.expect(\"value is not undefined\"));\n    }\n}\n",
        );
        stays(
            "fn f(x: ::core::option::Option<f64>) {\n    if x.is_some() && { let y = a; y } {\n        g(x);\n    }\n}\n",
        );
        stays(
            "fn f(x: ::core::option::Option<f64>) {\n    if x.is_none() {\n        g();\n    }\n    h(x.expect(\"value is not undefined\"));\n}\n",
        );
    }

    #[test]
    fn splits_guards() {
        for (given, wanted) in [
            (
                "fn f(x: &::core::option::Option<T>, y: f64) -> f64 {\n    if !x.is_some() || y == 0.0 {\n        return 1.0;\n    }\n    x.as_ref().expect(\"value is not undefined\").a\n}\n",
                "fn f(x: &::core::option::Option<T>, y: f64) -> f64 {\n    let ::core::option::Option::Some(x) = x else {\n        return 1.0;\n    };\n    if y == 0.0 {\n        return 1.0;\n    }\n    x.a\n}\n",
            ),
            (
                "fn f(y: f64) -> f64 {\n    let a: ::core::option::Option<T> = g();\n    let b: ::core::option::Option<T> = h();\n    if y == 0.0 || !a.is_some() || !b.is_some() {\n        return 1.0;\n    }\n    a.as_ref().expect(\"value is not undefined\").n + b.as_ref().expect(\"value is not undefined\").n\n}\n",
                "fn f(y: f64) -> f64 {\n    let a: ::core::option::Option<T> = g();\n    let b: ::core::option::Option<T> = h();\n    let ::core::option::Option::Some(a) = &a else {\n        return 1.0;\n    };\n    let ::core::option::Option::Some(b) = &b else {\n        return 1.0;\n    };\n    if y == 0.0 {\n        return 1.0;\n    }\n    a.n + b.n\n}\n",
            ),
        ] {
            assert_eq!(with_patterns(given), wanted);
        }
        // What runs code first stays first.
        const CALLS: &str = "fn f(x: &::core::option::Option<T>) -> f64 {\n    if g() || !x.is_some() {\n        return 1.0;\n    }\n    x.as_ref().expect(\"value is not undefined\").a\n}\n";
        assert_eq!(with_patterns(CALLS), CALLS);
    }

    #[test]
    fn reads_elements_by_index() {
        const AT: &str = "self::__tsr_array_ops::at(";
        let read = |rust: &str| super::super::element_read(&rust.replace("AT(", AT), false);
        for (given, wanted) in [
            ("AT(xs.as_slice(), 3_f64)", "xs[3]"),
            ("AT(xs, ::core::primitive::f64::from(i))", "xs[i as usize]"),
            (
                "AT(xs, f64::from(g(a) & 3_i32))",
                "xs[(g(a) & 3_i32) as usize]",
            ),
            (
                "AT(xs, (i64::from(i) - 1) as f64)",
                "xs[(i64::from(i) - 1) as usize]",
            ),
            ("h.iter().as_slice().get(4_usize).copied()", "h[4]"),
            ("h.as_slice().first().copied()", "h[0]"),
            (
                "h.as_slice().get((a & 7_i32) as usize).copied()",
                "h[(a & 7_i32) as usize]",
            ),
            (
                "W.with(|v| AT(v.as_slice(), 2_f64).map(::core::primitive::f64::from))",
                "W.with(|v| ::core::primitive::f64::from(v[2]))",
            ),
        ] {
            assert_eq!(read(given).as_deref(), Some(wanted), "{given}");
        }
        // Numbers that may be no whole ones, elements made on the way, and keys.
        for given in [
            "AT(xs, x)",
            "AT(xs, x + 1.0)",
            "AT(xs, f64::from(f(x)))",
            "AT(xs, f64::from(a) + f64::from(b & 1_i32))",
            "AT(make(a).as_slice(), 1_f64)",
            "d.get(key).copied()",
        ] {
            assert_eq!(read(given), None, "{given}");
        }
    }
}
