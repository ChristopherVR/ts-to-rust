use super::{boolean, compile_json, module, number, return_value, run_backend, run_backend_bytes};
use serde_json::{Value, json};
use ts_to_rust::{CompileError, MAX_INPUT_BYTES, compile};

fn rejects(value: &Value, diagnostic: &str) {
    match compile_json(value) {
        Err(CompileError::InvalidIr(message)) => assert!(
            message.contains(diagnostic),
            "expected {diagnostic:?}, got {message:?} in {value}"
        ),
        result => panic!("expected rejected IR for {value}, got {result:?}"),
    }
}

#[test]
fn typed_copy_within_checks_positions_before_emitting_rust() {
    let input = |positions: Value| {
        module(vec![
            json!({"kind":"let", "name":"items", "type":"typed<u16>", "mutable":true,
            "value":{"kind":"typednew", "type":"typed<u16>", "length":number("4")}}),
            json!({"kind":"typedcopywithin", "name":"items", "positions":positions}),
            return_value(number("0")),
        ])
    };
    let positions = json!([number("0"), number("1"), number("2")]);
    assert!(compile_json(&input(positions.clone())).is_ok());
    for index in 0..3 {
        let mut invalid = positions.clone();
        invalid[index] = boolean("true");
        rejects(&input(invalid), "copyWithin position");
    }
    assert!(matches!(
        compile_json(&input(json!([number("0"), number("1")]))),
        Err(CompileError::InvalidInput(_))
    ));
}

#[test]
fn wire_schema_is_strict_at_every_nesting_level() {
    let original = module(vec![return_value(number("1"))]);
    for (path, invalid) in [
        (vec![], json!({"version": 1, "items": null})),
        (vec!["items", "0", "kind"], json!("class")),
        (vec!["items", "0", "extra"], json!(true)),
        (
            vec!["items", "0", "params"],
            json!([{"name":"x","type":"bool","extra":0}]),
        ),
        (vec!["items", "0", "body", "0", "extra"], json!(0)),
        (vec!["items", "0", "body", "0", "value", "value"], json!(1)),
        (vec!["items", "0", "body", "0", "value", "extra"], json!(0)),
        (
            vec!["items", "0", "body", "0", "value", "type"],
            json!("string"),
        ),
    ] {
        let mut input = original.clone();
        let mut slot = &mut input;
        for segment in path {
            slot = match segment.parse::<usize>() {
                Ok(index) => &mut slot[index],
                Err(_) => &mut slot[segment],
            };
        }
        *slot = invalid;
        assert!(
            matches!(compile_json(&input), Err(CompileError::InvalidInput(_))),
            "{input}"
        );
    }
    for bytes in [
        b"".as_slice(),
        b"{",
        b"{\"version\":1,\"version\":1,\"items\":[]}",
        b"\xff",
    ] {
        assert!(matches!(compile(bytes), Err(CompileError::InvalidInput(_))));
    }
    let mut too_deep = String::from(
        r#"{"version":1,"items":[{"kind":"function","name":"f","exported":true,"params":[],"result":"f64","body":[{"kind":"return","value":"#,
    );
    too_deep.push_str(&r#"{"kind":"group","value":"#.repeat(150));
    too_deep.push_str(r#"{"kind":"literal","type":"f64","value":"0"}"#);
    too_deep.push_str(&"}".repeat(150));
    too_deep.push_str("}]}]}");
    assert!(matches!(
        compile(too_deep.as_bytes()),
        Err(CompileError::InvalidInput(_))
    ));
}

#[test]
fn exact_byte_budget_works_in_library_and_cli() {
    let base = module(vec![return_value(number("123"))]);
    let expected = compile_json(&base).unwrap();
    let mut bytes = base.to_string().into_bytes();
    bytes.resize(MAX_INPUT_BYTES, b' ');
    assert_eq!(compile(&bytes).unwrap(), expected);
    let (stdout, stderr, success) = run_backend_bytes(&bytes);
    assert!(success, "{}", String::from_utf8_lossy(&stderr));
    assert_eq!(stdout, expected.as_bytes());

    bytes.push(b' ');
    assert!(matches!(compile(&bytes), Err(CompileError::InputTooLarge)));
    let (stdout, stderr, success) = run_backend_bytes(&bytes);
    assert!(!success);
    assert!(stdout.is_empty());
    assert!(String::from_utf8_lossy(&stderr).contains("input exceeds"));
}

#[test]
fn rejects_binding_signature_and_control_flow_conflicts() {
    let value = module(vec![return_value(number("1"))]);
    let mut duplicate = value.clone();
    let item = duplicate["items"][0].clone();
    duplicate["items"].as_array_mut().unwrap().push(item);
    rejects(&duplicate, "duplicate module binding");

    let mut no_exports = value.clone();
    no_exports["items"][0]["exported"] = json!(false);
    rejects(&no_exports, "no exported item");

    let mut bad_constant = value.clone();
    bad_constant["items"][0] = json!({"kind":"constant","name":"TOTAL","type":"f64","exported":true,"value":boolean("true")});
    rejects(&bad_constant, "constant initializer requires f64");
    bad_constant["items"][0]["value"] = json!({"kind":"group","value":number("3")});
    rejects(&bad_constant, "requires a scalar literal");

    let mut duplicate_param = value.clone();
    duplicate_param["items"][0]["params"] =
        json!([{"name":"n","type":"f64"},{"name":"n","type":"f64"}]);
    rejects(&duplicate_param, "duplicate local binding");

    rejects(
        &module(vec![
            json!({"kind":"if","test":boolean("true"),"yes":[return_value(number("1"))]}),
        ]),
        "missing guaranteed return",
    );
    rejects(
        &module(vec![
            json!({"kind":"while","test":boolean("true"),"body":[return_value(number("1"))]}),
        ]),
        "missing guaranteed return",
    );
    rejects(
        &module(vec![
            json!({"kind":"while","test":number("1"),"body":[]}),
            return_value(number("1")),
        ]),
        "while condition requires bool",
    );
    rejects(
        &module(vec![json!({"kind":"continue"}), return_value(number("1"))]),
        "loop control outside a loop",
    );
    rejects(
        &module(vec![
            json!({"kind":"let","name":"active","type":"bool","mutable":true,"value":boolean("false")}),
            json!({"kind":"assign","name":"active","op":"+=","value":boolean("true")}),
            return_value(number("1")),
        ]),
        "compound arithmetic assignment requires a number",
    );
}

#[test]
fn rejects_type_errors_in_each_expression_family() {
    for (expression, error) in [
        (
            json!({"kind":"unary","op":"!","value":number("1")}),
            "unary operand requires bool",
        ),
        (
            json!({"kind":"unary","op":"-","value":boolean("true")}),
            "unary operand requires f64",
        ),
        (
            json!({"kind":"binary","op":"+","left":boolean("true"),"right":number("1")}),
            "left operand requires f64",
        ),
        (
            json!({"kind":"binary","op":"===","left":number("1"),"right":boolean("true")}),
            "right operand requires f64",
        ),
        (
            json!({"kind":"binary","op":"||","left":boolean("true"),"right":number("1")}),
            "right operand requires bool",
        ),
        (
            json!({"kind":"conditional","test":number("1"),"yes":number("2"),"no":number("3")}),
            "conditional test requires bool",
        ),
        (
            json!({"kind":"conditional","test":boolean("true"),"yes":number("2"),"no":boolean("false")}),
            "conditional branch requires f64",
        ),
        (
            json!({"kind":"math","name":"sqrt","value":boolean("false")}),
            "math argument requires f64",
        ),
    ] {
        rejects(&module(vec![return_value(expression)]), error);
    }
}

#[test]
fn cli_rejects_partial_emission_when_later_item_is_invalid() {
    let mut value = module(vec![return_value(number("11"))]);
    value["items"].as_array_mut().unwrap().push(
        json!({"kind":"function","name":"lateFailure","params":[],"result":"f64","exported":false,
             "body":[return_value(boolean("true"))]}),
    );
    rejects(&value, "return value requires f64");
    let (stdout, stderr, success) = run_backend(&value);
    assert!(!success);
    assert!(stdout.is_empty());
    assert!(String::from_utf8_lossy(&stderr).contains("return value requires f64"));
}

#[test]
fn call_boundaries_check_arity_signature_and_scalar_function_distinction() {
    use super::{call, variable};
    let callee = json!({"kind":"function","name":"scale","params":[{"name":"x","type":"f64"}],
        "result":"f64","exported":false,"body":[return_value(variable("x"))]});
    let constant =
        json!({"kind":"constant","name":"ONE","type":"f64","value":number("1"),"exported":false});
    for (expr, expected) in [
        (call("scale", vec![]), "expects 1 arguments; got 0"),
        (
            call("scale", vec![number("1"), number("2")]),
            "expects 1 arguments; got 2",
        ),
        (
            call("scale", vec![boolean("true")]),
            "call argument requires f64",
        ),
        (call("ONE", vec![]), "unknown function"),
        (variable("scale"), "unknown scalar binding"),
    ] {
        let mut m = module(vec![return_value(expr)]);
        m["items"]
            .as_array_mut()
            .unwrap()
            .extend([callee.clone(), constant.clone()]);
        rejects(&m, expected);
    }
}

#[test]
fn rejects_local_and_parameter_names_that_rust_would_parse_as_patterns() {
    for (name, binding) in [
        ("x", "module constant"),
        ("Some", "Rust prelude variant"),
        ("None", "Rust prelude variant"),
        ("Ok", "Rust prelude variant"),
        ("Err", "Rust prelude variant"),
    ] {
        for parameter in [false, true] {
            let local =
                json!({"kind":"let","name":name,"type":"f64","mutable":false,"value":number("2")});
            let mut input = module(vec![return_value(super::variable(name))]);
            if parameter {
                input["items"][0]["params"] = json!([{"name":name,"type":"f64"}]);
            } else {
                input["items"][0]["body"]
                    .as_array_mut()
                    .unwrap()
                    .insert(0, local);
            }
            if name == "x" {
                input["items"].as_array_mut().unwrap().push(
                    json!({"kind":"constant","name":"x","type":"f64","value":number("1"),"exported":false}));
            }
            rejects(
                &input,
                &format!("binding name conflicts with {binding}: {name}"),
            );
        }
    }
}
