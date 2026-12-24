//! Lint levels for functions compiled from the program. Generated code keeps the shape of its
//! source, so a dead store, a self assignment or an `if` that only returns a boolean in the
//! program reaches rustc and Clippy, which report it although it behaves as the program does.
//! Each function allows only the lints whose shape its text has.

/// `output` with an attribute before each top-level function that has a reported shape.
pub(super) fn allow_source_shapes(output: &str) -> String {
    let mut result = String::with_capacity(output.len() + output.len() / 32);
    let mut lines = output.split_inclusive('\n');
    while let Some(line) = lines.next() {
        if !is_function(line) {
            result.push_str(line);
            continue;
        }
        let mut item = line.to_owned();
        if !line.trim_end().ends_with('}') {
            for body in lines.by_ref() {
                item.push_str(body);
                if body.trim_end() == "}" {
                    break;
                }
            }
        }
        let mut lints = shapes(&item);
        // Clippy reports a lint listed twice (`duplicated_attributes`).
        let attributes: String = result
            .lines()
            .rev()
            .take_while(|line| line.starts_with("#["))
            .collect();
        lints.retain(|lint| !attributes.contains(lint));
        if !lints.is_empty() {
            result.push_str(&format!("#[allow({})]\n", lints.join(", ")));
        }
        result.push_str(&item);
    }
    result
}

/// `x` of the text `call x )` where the closing parenthesis ends the whole text.
pub(super) fn sole_argument<'a>(text: &'a str, call: &str) -> Option<&'a str> {
    let inner = text.strip_prefix(call)?.strip_suffix(')')?;
    let mut depth = 0_i32;
    for byte in inner.bytes() {
        match byte {
            b'(' => depth += 1,
            b')' => depth -= 1,
            _ => {}
        }
        if depth < 0 {
            return None;
        }
    }
    (depth == 0).then_some(inner)
}

fn is_function(line: &str) -> bool {
    let line = ["pub(crate) ", "pub(super) ", "pub "]
        .iter()
        .find_map(|visibility| line.strip_prefix(visibility))
        .unwrap_or(line);
    let line = line.strip_prefix("async ").unwrap_or(line);
    line.starts_with("fn ")
}

fn shapes(item: &str) -> Vec<&'static str> {
    let mut lints = Vec::new();
    if parameters(item) > 7 {
        lints.push("clippy::too_many_arguments");
    }
    // A store the program never reads, `x = x`, `x = y + x` and a swap through a third local.
    if assigns_local(item) {
        lints.extend([
            "unused_assignments",
            "unused_variables",
            "clippy::self_assignment",
            "clippy::assign_op_pattern",
            "clippy::manual_swap",
        ]);
    }
    if identical_branches(item) {
        lints.push("clippy::if_same_then_else");
    }
    if repeated_condition(item) {
        lints.push("clippy::ifs_same_cond");
    }
    if item.contains("::NAN") {
        lints.push("invalid_nan_comparisons");
    }
    // The statements after the value of a call that never returns (`const v: string = fail()`,
    // a function expression that only throws) cannot run.
    if calls_never(item) {
        lints.push("unreachable_code");
    }
    // `if (x) {}`, and `return;` at the end of a branch.
    if empty_branch(item) {
        lints.extend(["clippy::needless_ifs", "clippy::needless_else"]);
    }
    if tail_return(item) {
        lints.push("clippy::needless_return");
    }
    // `x > 0 && x > 1`, `x > 1 || x == 1`, `x > 0 && x < 0`.
    if item
        .lines()
        .any(|line| (line.contains(" && ") || line.contains(" || ")) && repeated_comparison(line))
    {
        lints.extend([
            "clippy::double_comparisons",
            "clippy::redundant_comparisons",
            "clippy::impossible_comparisons",
        ]);
    }
    let boolean = [
        "return true",
        "return false",
        " = true;",
        " = false;",
        "{ true }",
        "{ false }",
    ];
    let lines: Vec<&str> = item.lines().map(str::trim).collect();
    // `if (cost === undefined) return undefined;`
    if lines.windows(2).any(|pair| {
        pair[0].starts_with("if ")
            && pair[0].ends_with(".is_none() {")
            && pair[1].starts_with("return ")
            && pair[1].contains("::core::option::Option::None")
    }) {
        lints.push("clippy::question_mark");
    }
    let tail = lines.iter().any(|line| matches!(*line, "true" | "false"));
    if item.contains("if ") && (tail || boolean.iter().any(|shape| item.contains(shape))) {
        lints.extend(["clippy::needless_bool", "clippy::needless_bool_assign"]);
    }
    // `!(a < b)` differs from `a >= b` for NaN.
    if item.contains("!(")
        && (item.contains(" < ")
            || item.contains(" > ")
            || item.contains(" <= ")
            || item.contains(" >= "))
    {
        lints.push("clippy::neg_cmp_op_on_partial_ord");
    }
    if (item.contains("loop {") || item.contains("while ") || item.contains("for "))
        && (item.contains("break") || item.contains("return"))
    {
        lints.push("clippy::never_loop");
    }
    lints
}

/// Whether the function matches the `Infallible` result of a call that never returns, or holds a
/// closure returning one.
fn calls_never(item: &str) -> bool {
    item.lines().skip(1).any(|line| {
        line.contains("Result<::core::convert::Infallible")
            || line.contains("match ") && (line.contains(") {}") || line.contains("? {}"))
    })
}

/// Whether an `if` has an `else` block with the text of the block before it.
fn identical_branches(item: &str) -> bool {
    // Where each closing brace's block opens and each opening brace's block closes, found in
    // one pass: a long ladder of `else` blocks would otherwise be scanned once per rung.
    let mut pairs = vec![0_usize; item.len()];
    let mut open = Vec::new();
    for (index, byte) in item.bytes().enumerate() {
        match byte {
            b'{' => open.push(index),
            b'}' => {
                if let Some(start) = open.pop() {
                    pairs[start] = index;
                    pairs[index] = start;
                }
            }
            _ => {}
        }
    }
    item.match_indices("} else {").any(|(at, marker)| {
        let start = at + marker.len() - 1;
        let (before, after) = (pairs[at], pairs[start]);
        before < at
            && after > start
            && item[before + 1..at]
                .split_whitespace()
                .eq(item[start + 1..after].split_whitespace())
    })
}

/// Whether an `if` or `else` block is empty.
fn empty_branch(item: &str) -> bool {
    let lines: Vec<&str> = item.lines().map(str::trim).collect();
    lines.windows(2).any(|pair| {
        pair[0].ends_with('{')
            && (pair[0].starts_with("if ") || pair[0].contains("else"))
            && pair[1].starts_with('}')
    })
}

/// Whether a `return;` has nothing but the ends of blocks, and `else` blocks, after it.
fn tail_return(item: &str) -> bool {
    let lines: Vec<&str> = item.lines().map(str::trim).collect();
    lines.iter().enumerate().any(|(at, line)| {
        // (`return value;` there too: a `try` block that only returns is a block of its own.)
        if !(*line == "return;" || line.starts_with("return ") && line.ends_with(';')) {
            return false;
        }
        // The depth inside an `else` block being skipped.
        let mut skipped = 0_usize;
        lines[at + 1..].iter().all(|line| {
            if skipped > 0 {
                skipped += line.matches('{').count();
                skipped = skipped.saturating_sub(line.matches('}').count());
                return true;
            }
            if line.starts_with("} else") {
                skipped = 1;
                return true;
            }
            line.is_empty() || *line == "}"
        })
    })
}

/// Whether two comparisons of a line are of one name, and make one another pointless: with the
/// same operand on the right, or joined by `&&` with numbers that bound the same side or leave
/// nothing between them.
fn repeated_comparison(line: &str) -> bool {
    let number = |text: &str| {
        let digits = text.trim_end_matches("_f64").trim_end_matches("_i32");
        digits.parse::<f64>().ok()
    };
    let mut seen: Vec<(&str, &str, &str)> = Vec::new();
    for op in [" < ", " > ", " <= ", " >= ", " == "] {
        for (at, _) in line.match_indices(op) {
            let before = &line[..at];
            let start = before
                .rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.'))
                .map_or(0, |index| index + 1);
            if start == at {
                continue;
            }
            let rest = &line[at + op.len()..];
            let right = rest.split([')', ' ']).next().unwrap_or(rest);
            seen.push((&before[start..], op.trim(), right));
        }
    }
    let joined = line.contains(" && ");
    seen.iter().enumerate().any(|(index, (left, op, right))| {
        seen[index + 1..]
            .iter()
            .any(|(other, other_op, other_right)| {
                if other != left {
                    return false;
                }
                if other_right == right {
                    return true;
                }
                let (Some(a), Some(b)) = (number(right), number(other_right)) else {
                    return false;
                };
                if !joined || *op == "==" || *other_op == "==" {
                    return false;
                }
                let lower = |op: &str| op.starts_with('>');
                if lower(op) == lower(other_op) {
                    return true;
                }
                let (from, to) = if lower(op) { (a, b) } else { (b, a) };
                from >= to
            })
    })
}

/// Whether an `else if` tests what an earlier `if` of the function tests.
fn repeated_condition(item: &str) -> bool {
    let condition = |line: &str| {
        let (_, rest) = line.split_once("if ")?;
        rest.strip_suffix(" {").map(str::to_owned)
    };
    let mut seen = Vec::new();
    item.lines().map(str::trim_end).any(|line| {
        let Some(found) = condition(line) else {
            return false;
        };
        let repeated = line.contains("else if ") && seen.contains(&found);
        seen.push(found);
        repeated
    })
}

/// The number of parameters of the function `item` declares.
fn parameters(item: &str) -> usize {
    let Some(open) = item.find('(') else {
        return 0;
    };
    let (mut depth, mut count, mut empty) = (0_i32, 1, true);
    let mut previous = ' ';
    for c in item[open + 1..].chars() {
        match c {
            ')' if depth == 0 => break,
            '(' | '[' | '<' => depth += 1,
            ')' | ']' => depth -= 1,
            // `->` of a function type closes no angle bracket.
            '>' if previous != '-' => depth -= 1,
            ',' if depth == 0 => count += 1,
            _ => {}
        }
        previous = c;
        empty &= c.is_whitespace();
    }
    if empty { 0 } else { count }
}

/// Whether the text assigns a local (`x = ...;`, not the `let` that declares it).
fn assigns_local(item: &str) -> bool {
    item.match_indices(" = ").any(|(at, _)| {
        let before = &item[..at];
        let start = before
            .rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .map_or(0, |index| index + 1);
        let target = before[..start].trim_end_matches([' ', '*']);
        start < at && (target.is_empty() || target.ends_with(['{', ';', '\n']))
    })
}
