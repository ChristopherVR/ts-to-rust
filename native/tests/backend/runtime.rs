use super::{
    binary, boolean, call, compile_and_run, compile_json, number, return_value, run_backend,
    run_backend_bytes, variable,
};
use serde_json::{Value, json};

fn function(
    name: &str,
    exported: bool,
    params: &[(&str, &str)],
    result: &str,
    body: Vec<Value>,
) -> Value {
    let params: Vec<_> = params
        .iter()
        .map(|(name, ty)| json!({"name":name,"type":ty}))
        .collect();
    json!({"kind":"function","name":name,"exported":exported,"params":params,"result":result,"body":body})
}

fn unary(op: &str, value: Value) -> Value {
    json!({"kind":"unary","op":op,"value":value})
}

fn conditional(test: Value, yes: Value, no: Value) -> Value {
    json!({"kind":"conditional","test":test,"yes":yes,"no":no})
}

#[test]
fn emitted_numbers_preserve_binary64_edges_across_every_numeric_operation() {
    let mut items = vec![];
    let mut checks = String::new();
    for (name, op) in [
        ("add", "+"),
        ("subtract", "-"),
        ("multiply", "*"),
        ("divide", "/"),
        ("modulus", "%"),
    ] {
        items.push(function(
            name,
            true,
            &[("x", "f64"), ("y", "f64")],
            "f64",
            vec![return_value(binary(op, variable("x"), variable("y")))],
        ));
        checks.push_str(&format!(
            r#"check(generated::{name}(x, y), x {op} y, "{name}", x, y);"#
        ));
    }
    for (name, op, oracle) in [
        ("lt", "<", "<"),
        ("le", "<=", "<="),
        ("gt", ">", ">"),
        ("ge", ">=", ">="),
        ("eq", "===", "=="),
        ("ne", "!==", "!="),
        ("rustEq", "==", "=="),
        ("rustNe", "!=", "!="),
    ] {
        items.push(function(
            name,
            true,
            &[("x", "f64"), ("y", "f64")],
            "bool",
            vec![return_value(binary(op, variable("x"), variable("y")))],
        ));
        checks.push_str(&format!(
            r#"assert_eq!(generated::{name}(x, y), x {oracle} y, "{name} {{x:?}} {{y:?}}");"#
        ));
    }
    let mut unary_checks = String::new();
    for name in ["abs", "ceil", "floor", "sqrt", "trunc"] {
        items.push(function(
            name,
            true,
            &[("x", "f64")],
            "f64",
            vec![return_value(
                json!({"kind":"math","name":name,"value":variable("x")}),
            )],
        ));
        unary_checks.push_str(&format!(
            r#"check(generated::{name}(x), x.{name}(), "{name}", x, 0.0);"#
        ));
    }
    for (name, op, oracle) in [("positive", "+", "x"), ("negate", "-", "-x")] {
        items.push(function(
            name,
            true,
            &[("x", "f64")],
            "f64",
            vec![return_value(unary(op, variable("x")))],
        ));
        unary_checks.push_str(&format!(
            r#"check(generated::{name}(x), {oracle}, "{name}", x, 0.0);"#
        ));
    }
    for (name, value) in [
        ("SMALLEST", "5e-324"),
        ("FRACTION", "1.250e+1"),
        ("NEG_ZERO", "-0"),
        ("BIGGEST", "1.7976931348623157e308"),
    ] {
        items.push(json!({"kind":"constant","name":name,"type":"f64","exported":true,"value":number(value)}));
    }

    let generated = compile_json(&json!({"version":1,"items":items})).unwrap();
    compile_and_run(
        &generated,
        &format!(
            r#"
fn check(actual: f64, expected: f64, op: &str, x: f64, y: f64) {{
    // JS does not specify arithmetic NaN payloads, but signed zeros are observable.
    if expected.is_nan() {{ assert!(actual.is_nan(), "{{op}} {{x:?}} {{y:?}}"); }}
    else {{ assert_eq!(actual.to_bits(), expected.to_bits(), "{{op}} {{x:?}} {{y:?}}"); }}
}}
fn main() {{
    let values = [f64::NAN, f64::NEG_INFINITY, -f64::MAX, -2.75, -1.0, -f64::MIN_POSITIVE,
        -f64::from_bits(1), -0.0, 0.0, f64::from_bits(1), f64::MIN_POSITIVE,
        1.0, 2.75, f64::MAX, f64::INFINITY];
    for x in values {{
        {unary_checks}
        for y in values {{ {checks} }}
    }}
    assert_eq!(generated::SMALLEST.to_bits(), 1);
    assert_eq!(generated::NEG_ZERO.to_bits(), 1 << 63);
    assert_eq!(generated::FRACTION, 12.5);
    assert_eq!(generated::BIGGEST, f64::MAX);
}}
"#
        ),
    );
}

#[test]
fn booleans_conditionals_typed_calls_and_branches_execute_through_public_exports() {
    let a = variable("a");
    let b = variable("b");
    let group = json!({"kind":"group","value":binary("&&",a.clone(),unary("!", b.clone()))});
    let input = json!({"version":1,"items":[
        function("choose",true,&[("a","bool"),("b","bool")],"f64",
            vec![return_value(conditional(call("shouldUse",vec![a.clone(),b.clone()]),number("3"),number("7")))]),
        function("shouldUse",false,&[("a","bool"),("b","bool")],"bool",
            vec![return_value(binary("||",group,binary("!==",a.clone(),b.clone())))]),
        function("replace",true,&[("tag","bool")],"bool",vec![
            json!({"kind":"let","name":"state","type":"bool","mutable":true,"value":boolean("false")}),
            json!({"kind":"assign","name":"state","op":"=","value":variable("tag")}),
            json!({"kind":"if","test":variable("state"),"yes":[return_value(boolean("true"))],
                "no":[return_value(boolean("false"))]}),
        ]),
    ]});
    let generated = compile_json(&input).unwrap();
    compile_and_run(
        &generated,
        r#"
fn main() {
    for (a,b,expected) in [(false,false,7.0),(false,true,3.0),(true,false,3.0),(true,true,7.0)] {
        assert_eq!(generated::choose(a,b), expected);
    }
    assert!(generated::replace(true));
    assert!(!generated::replace(false));
}
"#,
    );
}

#[test]
fn nested_scopes_and_every_numeric_compound_assignment_preserve_outer_value() {
    let assign =
        |name: &str, op: &str, value| json!({"kind":"assign","name":name,"op":op,"value":value});
    let local = |name: &str, value| json!({"kind":"let","name":name,"type":"f64","mutable":true,"value":value});
    let input = json!({"version":1,"items":[function("update",true,&[("enabled","bool")],"f64",vec![
        local("step",number("100")),
        local("acc",number("10")),
        json!({"kind":"if","test":variable("enabled"),"yes":[
            local("step",number("3")),
            assign("acc","*=",variable("step")),
            assign("acc","/=",number("4")),
            assign("acc","-=",number("1")),
        ],"no":[
            local("step",number("2")),
            assign("acc","-=",variable("step")),
        ]}),
        assign("acc","%=",number("4")),
        assign("acc","+=" ,variable("step")),
        return_value(variable("acc")),
    ])]});
    let generated = compile_json(&input).unwrap();
    compile_and_run(
        &generated,
        r#"
fn main() {
    assert_eq!(generated::update(true), 102.5);
    assert_eq!(generated::update(false), 100.0);
}
"#,
    );
}

#[test]
fn emission_is_byte_identical_for_separate_processes_and_json_field_orders() {
    let items = [
        function(
            "compute",
            true,
            &[],
            "f64",
            vec![return_value(call("privateScale", vec![number("9")]))],
        ),
        function(
            "privateScale",
            false,
            &[("x", "f64")],
            "f64",
            vec![return_value(binary("*", variable("x"), number("2")))],
        ),
    ];
    let input = json!({"version":1,"items":items});
    let reordered = format!("{{\n\"version\":1, \"items\":{}\n}}", json!(items));
    let expected = compile_json(&input).unwrap();
    assert_eq!(
        ts_to_rust_emit::compile(reordered.as_bytes()).unwrap(),
        expected
    );
    let (first, first_stderr, ok) = run_backend(&input);
    assert!(ok);
    assert!(first_stderr.is_empty());
    let (second, second_stderr, ok) = run_backend_bytes(reordered.as_bytes());
    assert!(ok);
    assert!(second_stderr.is_empty());
    assert_eq!(first, second);
    assert_eq!(first, expected.into_bytes());
}

#[test]
fn variadic_extrema_preserve_js_nan_zero_and_identity_with_hygienic_patterns() {
    let extremum = |op: &str, args: Vec<Value>| json!({"kind":"extremum","op":op,"args":args});
    let xy = [("x", "f64"), ("y", "f64")];
    let items = [
        function(
            "minimum",
            true,
            &xy,
            "f64",
            vec![return_value(extremum(
                "min",
                vec![variable("x"), variable("y")],
            ))],
        ),
        function(
            "maximum",
            true,
            &xy,
            "f64",
            vec![return_value(extremum(
                "max",
                vec![variable("x"), variable("y")],
            ))],
        ),
        function(
            "identityMin",
            true,
            &[],
            "f64",
            vec![return_value(extremum("min", vec![]))],
        ),
        function(
            "identityMax",
            true,
            &[],
            "f64",
            vec![return_value(extremum("max", vec![]))],
        ),
        function(
            "nested",
            true,
            &[("value", "f64")],
            "f64",
            vec![return_value(extremum(
                "min",
                vec![
                    variable("value"),
                    extremum("max", vec![number("9"), number("11")]),
                    number("100"),
                ],
            ))],
        ),
        function(
            "single",
            true,
            &[("value", "f64")],
            "f64",
            vec![return_value(extremum("min", vec![variable("value")]))],
        ),
        json!({"kind":"constant","name":"__tsr_extremum_accumulator","type":"f64","exported":true,"value":number("42")}),
        json!({"kind":"constant","name":"__tsr_extremum_accumulator_","type":"f64","exported":true,"value":number("43")}),
        json!({"kind":"constant","name":"__tsr_extremum_next","type":"f64","exported":true,"value":number("44")}),
    ];
    let generated = compile_json(&json!({"version":1,"items":items})).unwrap();
    compile_and_run(
        &generated,
        r#"
fn main() {
    let cases = [f64::NAN,f64::NEG_INFINITY,-4.0,-0.0,0.0,4.0,f64::INFINITY];
    for x in cases {
        for y in cases {
            let min = generated::minimum(x,y);
            let max = generated::maximum(x,y);
            if x.is_nan() || y.is_nan() {
                assert!(min.is_nan() && max.is_nan());
            } else {
                let mut pair = [x,y];
                pair.sort_by(f64::total_cmp);
                assert_eq!(min.to_bits(), pair[0].to_bits());
                assert_eq!(max.to_bits(), pair[1].to_bits());
            }
        }
    }
    assert_eq!(generated::identityMin(),f64::INFINITY);
    assert_eq!(generated::identityMax(),f64::NEG_INFINITY);
    assert_eq!(generated::single(-0.0).to_bits(),(-0.0_f64).to_bits());
    assert_eq!(generated::nested(12.0),11.0);
    assert_eq!(generated::nested(5.0),5.0);
    assert_eq!(generated::__tsr_extremum_accumulator,42.0);
    assert_eq!(generated::__tsr_extremum_accumulator_,43.0);
    assert_eq!(generated::__tsr_extremum_next,44.0);
}
"#,
    );
}

#[test]
fn round_ties_toward_positive_infinity_and_preserves_negative_zero() {
    let item = function(
        "nearest",
        true,
        &[("x", "f64")],
        "f64",
        vec![return_value(
            json!({"kind":"math","name":"round","value":variable("x")}),
        )],
    );
    let generated = compile_json(&json!({"version":1,"items":[item]})).unwrap();
    compile_and_run(
        &generated,
        r#"
fn main() {
    for (input, expected) in [
        (-2.5, -2.0_f64), (-1.5, -1.0), (-0.5, -0.0), (-f64::from_bits(1), -0.0),
        (0.49999999999999994, 0.0), (0.5, 1.0), (2.5, 3.0),
        (4503599627370495.5, 4503599627370496.0),
        (4503599627370497.0, 4503599627370497.0),
        (f64::INFINITY, f64::INFINITY), (f64::NEG_INFINITY, f64::NEG_INFINITY),
    ] {
        assert_eq!(generated::nearest(input).to_bits(), expected.to_bits());
    }
    assert!(generated::nearest(f64::NAN).is_nan());
}
"#,
    );
}
