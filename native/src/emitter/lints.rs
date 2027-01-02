//! Lint levels for functions and constants compiled from the program. Generated code keeps the
//! shape of its source, so a dead store, a self assignment, an identity op, a float constant, or
//! an `if` that only returns a boolean in the program reaches rustc and Clippy, which report it
//! although it behaves as the program does. Each item allows only the lints whose shape its text
//! has, leaving clean functions free of `#[allow(...)]` attributes.

/// `output` with an attribute before each top-level function or constant that has a reported shape.
pub(super) fn allow_source_shapes(output: &str) -> String {
    let mut result = String::with_capacity(output.len() + output.len() / 32);
    let mut lines = output.split_inclusive('\n');
    while let Some(line) = lines.next() {
        if is_const(line) {
            let mut item = line.to_owned();
            if !line.trim_end().ends_with(';') {
                for body in lines.by_ref() {
                    item.push_str(body);
                    if body.trim_end().ends_with(';') {
                        break;
                    }
                }
            }
            if has_approx_or_precise_float(&item) {
                emit_allows(
                    &mut result,
                    vec!["clippy::approx_constant", "clippy::excessive_precision"],
                );
            }
            result.push_str(&item);
            continue;
        }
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
        let lints = shapes(&item);
        emit_allows(&mut result, lints);
        result.push_str(&item);
    }
    result
}

fn emit_allows(result: &mut String, mut lints: Vec<&'static str>) {
    // Clippy reports a lint listed twice (`duplicated_attributes`).
    let attributes: String = result
        .lines()
        .rev()
        .take_while(|line| line.starts_with("#["))
        .collect();
    let mut seen = Vec::with_capacity(lints.len());
    lints.retain(|lint| {
        if attributes.contains(lint) || seen.contains(lint) {
            false
        } else {
            seen.push(*lint);
            true
        }
    });
    if !lints.is_empty() {
        result.push_str(&format!("#[allow({})]\n", lints.join(", ")));
    }
}

/// Whether a closure of `item` only calls something with what it is given: `|b| map(b)`, where
/// `map` is a parameter that is used again.
fn calls_alone(item: &str) -> bool {
    item.match_indices("(|").any(|(at, _)| {
        let Some((name, body)) = item[at + 2..].split_once("| ") else {
            return false;
        };
        // (Parentheses around the call, or what it calls, are left out later.)
        let body = body.trim_start_matches('(');
        let called = body
            .bytes()
            .take_while(|byte| super::paths::part_of_name(*byte))
            .count();
        called > 0
            && body[called..]
                .trim_start_matches(')')
                .strip_prefix('(')
                .and_then(|rest| rest.strip_prefix(name))
                .is_some_and(|rest| rest.starts_with(')'))
    })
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

fn is_const(line: &str) -> bool {
    let line = ["pub(crate) ", "pub(super) ", "pub "]
        .iter()
        .find_map(|visibility| line.strip_prefix(visibility))
        .unwrap_or(line);
    line.starts_with("const ")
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
    // A store the program never reads, `x = x`, `x = y + x`, `a = b; b = a;` and swaps.
    if assigns_local(item) {
        lints.extend([
            "unused_assignments",
            "unused_variables",
            "unused_mut",
            "clippy::self_assignment",
            "clippy::assign_op_pattern",
            "clippy::misrefactored_assign_op",
            "clippy::manual_swap",
            "clippy::almost_swapped",
        ]);
    }
    if has_let_and_return(item) {
        lints.push("clippy::let_and_return");
    }
    if item.contains(": () =") || item.contains("() ==") || item.contains("== ()") {
        lints.extend([
            "clippy::let_unit_value",
            "clippy::unit_arg",
            "clippy::unit_cmp",
        ]);
    }
    if identical_branches(item) {
        lints.push("clippy::if_same_then_else");
    }
    if repeated_condition(item) {
        lints.push("clippy::ifs_same_cond");
    }
    if has_nested_if(item) {
        lints.extend(["clippy::collapsible_if", "clippy::collapsible_else_if"]);
    }
    if item.contains("else if ") {
        lints.extend(["clippy::manual_clamp", "clippy::branches_sharing_code"]);
    }
    if assigns_local(item) && item.contains("let mut ") && item.contains("if ") {
        lints.push("clippy::useless_let_if_seq");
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
    // `x > 0 && x > 1`, `x > 1 || x == 1`, `x > 0 && x < 0`, `x >= 0 && x <= 10`.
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
    if has_range_check(item) {
        lints.push("clippy::manual_range_contains");
    }
    if has_eq_op(item) {
        lints.push("clippy::eq_op");
    }
    if has_erasing_op(item) {
        lints.extend(["clippy::erasing_op", "clippy::zero_divided_by_zero"]);
    }
    if has_identity_op(item) {
        lints.extend([
            "clippy::identity_op",
            "clippy::modulo_one",
            "clippy::neg_multiply",
        ]);
    }
    if has_approx_or_precise_float(item) {
        lints.extend(["clippy::approx_constant", "clippy::excessive_precision"]);
    }
    if has_bool_comparison(item) {
        lints.push("clippy::bool_comparison");
    }
    if has_complex_bool(item) {
        lints.extend([
            "clippy::nonminimal_bool",
            "clippy::overly_complex_bool_expr",
        ]);
    }
    if has_extreme_cmp(item) {
        lints.push("clippy::absurd_extreme_comparisons");
    }
    if has_bit_mask_cmp(item) {
        lints.extend(["clippy::bad_bit_mask", "clippy::ineffective_bit_mask"]);
    }
    if has_arithmetic_panic(item) {
        lints.extend(["arithmetic_overflow", "unconditional_panic"]);
    }
    if item.contains(" % ") && (item.contains(" == 0") || item.contains(" != 0")) {
        lints.extend(["clippy::manual_is_multiple_of", "clippy::manual_rem_euclid"]);
    }
    if item.contains(" / 2") {
        lints.extend(["clippy::manual_midpoint", "clippy::manual_div_ceil"]);
    }
    if item.contains(".powi(")
        || item.contains(".powf(")
        || item.contains(" << ")
        || item.contains(" >> ")
    {
        lints.push("clippy::precedence");
    }
    if item.contains(".push(") && item.matches(".push(").count() > 1 {
        lints.push("clippy::same_item_push");
    }
    if item.contains("': ") || item.contains("'__tsr_") {
        lints.push("unused_labels");
    }
    // (An array the program writes out is empty or not for good.)
    if item.contains(".is_empty()") && [": [", "= ["].iter().any(|form| item.contains(form)) {
        lints.push("clippy::const_is_empty");
    }
    if item.contains(".is_empty() {") && item.contains(".pop().expect(") {
        lints.push("clippy::manual_while_let_some");
    }
    if item.contains(".unwrap_or_else(|| ") {
        lints.push("clippy::unnecessary_lazy_evaluations");
    }
    if item.contains("::None.unwrap_or") || item.contains("::None).unwrap_or") {
        lints.push("clippy::unnecessary_literal_unwrap");
    }
    if item.contains("match ") {
        lints.extend([
            "unreachable_patterns",
            "clippy::single_match",
            "clippy::single_match_else",
            "clippy::match_single_binding",
            "clippy::match_same_arms",
            "clippy::match_bool",
            "clippy::match_like_matches_macro",
            "clippy::collapsible_match",
            "clippy::redundant_pattern_matching",
        ]);
    }
    if item.split("loop {").skip(1).any(|body| {
        body.trim_start()
            .starts_with("let ::core::option::Option::Some(")
    }) {
        lints.push("clippy::while_let_loop");
    }
    // (A constant made when the modules load is `&*NAME` for a parameter of any type.)
    if item.contains("(&*") {
        lints.push("clippy::explicit_auto_deref");
    }
    if item.contains("move |") || item.contains("|__") || calls_alone(item) {
        lints.extend([
            "clippy::redundant_closure",
            "clippy::redundant_closure_call",
        ]);
    }
    if has_no_effect_stmt(item) {
        lints.extend([
            "path_statements",
            "clippy::no_effect",
            "clippy::unnecessary_operation",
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
    // (`if test { return Some(true); } Some(false)` too, as of Rust 1.100.)
    let wrapped = ["Some", "Ok"]
        .iter()
        .any(|of| item.contains(&format!("{of}(true)")) && item.contains(&format!("{of}(false)")));
    if item.contains("if ") && (tail || wrapped || boolean.iter().any(|shape| item.contains(shape)))
    {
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
    if item.contains("loop {") || item.contains("while ") || item.contains("for ") {
        if item.contains("break") || item.contains("return") {
            lints.push("clippy::never_loop");
        }
        if item.contains("while ") {
            lints.push("clippy::while_immutable_condition");
        }
        if item.contains("continue;") {
            lints.push("clippy::needless_continue");
        }
        if item.contains("for ") && item.contains("..") {
            lints.push("clippy::needless_range_loop");
        }
        if lines
            .windows(2)
            .any(|pair| pair[0].ends_with("loop {") && pair[1] == "}")
        {
            lints.push("clippy::empty_loop");
        }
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
    item.match_indices("} else ").any(|(at, marker)| {
        // The block of the `else`, or that of its `if`, after the condition.
        let mut depth = 0_usize;
        let Some(start) = item[at + marker.len()..].bytes().position(|byte| {
            match byte {
                b'(' | b'[' => depth += 1,
                b')' | b']' => depth = depth.saturating_sub(1),
                _ => {}
            }
            byte == b'{' && depth == 0
        }) else {
            return false;
        };
        let start = at + marker.len() + start;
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

/// Whether an `if` or `else` directly contains another `if`.
fn has_nested_if(item: &str) -> bool {
    let lines: Vec<&str> = item
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    lines.windows(2).any(|pair| {
        (pair[0].starts_with("if ") || pair[0] == "} else {" || pair[0] == "else {")
            && pair[0].ends_with('{')
            && pair[1].starts_with("if ")
    })
}

/// Whether a `return;` has nothing but the ends of blocks, and `else` blocks, after it.
fn tail_return(item: &str) -> bool {
    let lines: Vec<&str> = item.lines().map(str::trim).collect();
    lines.iter().enumerate().any(|(at, line)| {
        if !(*line == "return;" || line.starts_with("return ") && line.ends_with(';')) {
            return false;
        }
        let mut skipped = 0_usize;
        // (A closure ends inside the statement holding it: `})()`.)
        let mut closed = false;
        lines[at + 1..].iter().all(|line| {
            closed = closed || skipped == 0 && matches!(line.strip_prefix('}'), Some(rest) if rest.starts_with([')', ';', ',']));
            if closed {
                return true;
            }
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

/// Whether a `let name = ...;` is immediately returned as the tail expression.
fn has_let_and_return(item: &str) -> bool {
    let lines: Vec<&str> = item
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    lines.windows(2).any(|pair| {
        if let Some(rest) = pair[0].strip_prefix("let ") {
            let rest = rest.strip_prefix("mut ").unwrap_or(rest);
            if let Some(name) = rest.split([':', '=', ' ']).next() {
                return !name.is_empty()
                    && (pair[1] == name || pair[1] == format!("return {name};"));
            }
        }
        false
    })
}

/// Whether two comparisons of a line are of one name, and make one another pointless.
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
                .trim_end_matches(|c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.')
                .len();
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

/// Whether a line joins two ordering comparisons with `&&` or `||` (`x >= 0 && x <= 10`).
fn has_range_check(item: &str) -> bool {
    item.lines().any(|line| {
        (line.contains(" && ") || line.contains(" || "))
            && [" < ", " <= ", " > ", " >= "]
                .iter()
                .map(|op| line.matches(op).count())
                .sum::<usize>()
                >= 2
    })
}

/// Whether a binary operator has identical left and right operands (`x == x`, `x - x`, `x ^ x`).
fn has_eq_op(item: &str) -> bool {
    const OPS: [&str; 14] = [
        " == ", " != ", " < ", " <= ", " > ", " >= ", " - ", " / ", " % ", " ^ ", " & ", " | ",
        " && ", " || ",
    ];
    fn token_left(s: &str) -> &str {
        let s = s.trim_end();
        let start = s
            .trim_end_matches(|c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.')
            .len();
        &s[start..]
    }
    fn token_right(s: &str) -> &str {
        let s = s.trim_start();
        let end = s
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.'))
            .unwrap_or(s.len());
        &s[..end]
    }
    item.lines().any(|line| {
        OPS.iter().any(|op| {
            line.match_indices(op).any(|(at, _)| {
                let left = token_left(&line[..at]);
                let right = token_right(&line[at + op.len()..]);
                !left.is_empty() && left == right
            })
        })
    })
}

fn has_erasing_op(item: &str) -> bool {
    [
        " * 0_f64", " * 0_i32", " * 0.0", "0_f64 * ", "0_i32 * ", "0.0 * ", " & 0_i32", " & 0_u32",
        "0_i32 & ", "0_u32 & ", "0_f64 / ", "0_i32 / ", "0.0 / ", "0_f64 % ", "0_i32 % ", "0.0 % ",
    ]
    .iter()
    .any(|pat| item.contains(pat))
}

fn has_identity_op(item: &str) -> bool {
    [
        " + 0_f64",
        " + 0_i32",
        " + 0.0",
        "0_f64 + ",
        "0_i32 + ",
        "0.0 + ",
        " - 0_f64",
        " - 0_i32",
        " - 0.0",
        " * 1_f64",
        " * 1_i32",
        " * 1.0",
        "1_f64 * ",
        "1_i32 * ",
        "1.0 * ",
        " / 1_f64",
        " / 1_i32",
        " / 1.0",
        " | 0_i32",
        " | 0_u32",
        "0_i32 | ",
        "0_u32 | ",
        " ^ 0_i32",
        " ^ 0_u32",
        "0_i32 ^ ",
        "0_u32 ^ ",
        " << 0",
        " >> 0",
        " % 1_f64",
        " % 1_i32",
        " % 1.0",
        "-1_f64 * ",
        "-1_i32 * ",
        "-1.0 * ",
        " * -1_f64",
        " * -1_i32",
        " * -1.0",
    ]
    .iter()
    .any(|pat| item.contains(pat))
}

/// Whether `item` contains a decimal float literal that could trigger `approx_constant` or
/// `excessive_precision`.
fn has_approx_or_precise_float(item: &str) -> bool {
    let bytes = item.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit()
            && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_'))
        {
            let start = i;
            let mut dot = false;
            let mut frac_digits = 0_usize;
            let mut total_digits = 0_usize;
            while i < bytes.len() {
                if bytes[i].is_ascii_digit() {
                    total_digits += 1;
                    if dot {
                        frac_digits += 1;
                    }
                    i += 1;
                } else if bytes[i] == b'.'
                    && !dot
                    && i + 1 < bytes.len()
                    && bytes[i + 1].is_ascii_digit()
                {
                    dot = true;
                    i += 1;
                } else {
                    break;
                }
            }
            if dot && (frac_digits >= 2 || total_digits >= 15) {
                let lit = &item[start..i];
                if total_digits >= 15
                    || [
                        "3.14", "6.28", "1.57", "0.78", "1.04", "0.52", "0.39", "0.31", "0.63",
                        "1.12", "2.71", "1.41", "0.70", "0.69", "2.30", "1.44", "3.32", "0.30",
                        "0.43",
                    ]
                    .iter()
                    .any(|prefix| lit.starts_with(prefix))
                {
                    return true;
                }
            }
        } else {
            i += 1;
        }
    }
    false
}

fn has_bool_comparison(item: &str) -> bool {
    [
        " == true",
        " == false",
        " != true",
        " != false",
        "true == ",
        "false == ",
        "true != ",
        "false != ",
    ]
    .iter()
    .any(|pat| item.contains(pat))
}

fn has_complex_bool(item: &str) -> bool {
    [
        "!!", "!(!", "|| true", "true ||", "&& false", "false &&", "|| false", "false ||",
        "&& true", "true &&",
    ]
    .iter()
    .any(|pat| item.contains(pat))
        || item
            .lines()
            .any(|line| line.contains(" && ") && line.contains(" || "))
        || item.contains("!(") && (item.contains(" == ") || item.contains(" != "))
}

fn has_extreme_cmp(item: &str) -> bool {
    item.contains("::MIN")
        || item.contains("::MAX")
        || item.contains(">= 0_u")
        || item.contains("< 0_u")
}

fn has_bit_mask_cmp(item: &str) -> bool {
    item.lines().any(|line| {
        (line.contains(" & ") || line.contains(" | "))
            && (line.contains(" == ")
                || line.contains(" != ")
                || line.contains(" < ")
                || line.contains(" > "))
    })
}

fn has_arithmetic_panic(item: &str) -> bool {
    item.contains(" / 0_")
        || item.contains(" % 0_")
        || item.contains(" / 0.0")
        || item.contains(" % 0.0")
}

fn has_no_effect_stmt(item: &str) -> bool {
    item.lines().skip(1).any(|line| {
        let trimmed = line.trim();
        let Some(body) = trimmed.strip_suffix(';') else {
            return false;
        };
        !body.is_empty()
            && !body.starts_with("let ")
            && !body.starts_with("return")
            && !body.starts_with("break")
            && !body.starts_with("continue")
            && !body.contains('(')
            && !body.contains('=')
            && !body.contains('{')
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
            .trim_end_matches(|c: char| c.is_ascii_alphanumeric() || c == '_')
            .len();
        let target = before[..start].trim_end_matches([' ', '*']);
        start < at && (target.is_empty() || target.ends_with(['{', ';', '\n']))
    })
}
