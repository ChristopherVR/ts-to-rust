use serde_json::{Value, json};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::{fs, path::PathBuf};
use ts_to_rust::compile;

#[path = "backend/async_runtime.rs"]
mod async_runtime;
#[path = "backend/boundary.rs"]
mod boundary;
#[path = "backend/runtime.rs"]
mod runtime;

fn compile_json(value: &Value) -> Result<String, ts_to_rust::CompileError> {
    compile(value.to_string().as_bytes())
}

fn module(body: Vec<Value>) -> Value {
    json!({
        "version": 1,
        "items": [
            {"kind": "function", "name": "testEntry", "exported": true, "params": [],
             "result": "f64", "body": body}
        ]
    })
}

fn number(value: &str) -> Value {
    json!({"kind": "literal", "type": "f64", "value": value})
}

fn boolean(value: &str) -> Value {
    json!({"kind": "literal", "type": "bool", "value": value})
}

fn variable(name: &str) -> Value {
    json!({"kind": "variable", "name": name})
}

fn binary(op: &str, left: Value, right: Value) -> Value {
    json!({"kind": "binary", "op": op, "left": left, "right": right})
}

fn return_value(value: Value) -> Value {
    json!({"kind": "return", "value": value})
}

fn call(name: &str, args: Vec<Value>) -> Value {
    json!({"kind": "call", "name": name, "args": args})
}

#[test]
fn external_failure_markers_require_checked_never_callbacks() {
    for param in [
        json!({"name":"callback", "type":"f64", "external_failure":true}),
        json!({"name":"callback", "type":"fn<text;text>", "external_failure":true}),
        json!({"name":"callback", "type":"optional<fn<never;text>>", "external_failure":true}),
        json!({"name":"callback", "type":"fn<never>", "external_failure":true, "mutable":true}),
    ] {
        let mut ir = module(vec![return_value(number("1.0"))]);
        ir["items"][0]["params"] = json!([param]);
        let error = compile_json(&ir).unwrap_err().to_string();
        assert!(
            error.contains("required never-returning callback"),
            "{error}"
        );
    }
}

#[test]
fn protocol_requires_a_known_version_and_has_no_raw_code_node() {
    assert!(
        compile_json(&json!({"version": 2, "items": []}))
            .unwrap_err()
            .to_string()
            .contains("version 2")
    );
    assert!(compile_json(&json!({"version": 1, "items": [], "rust": "fn injected() {}"})).is_err());
    assert!(
        compile_json(&module(vec![return_value(json!({
            "kind": "raw", "value": "fn injected() {}"
        }))]))
        .is_err()
    );
}

#[test]
fn deeply_nested_ir_compiles_up_to_its_depth_limit() {
    // A choice among a few hundred cases (a union of Intl locales) nests deeper than
    // serde_json's default limit of 128, and a long `+` chain in the source as deep as it is
    // long. Built as text: a `serde_json::Value` this deep would overflow the test's stack.
    let nested = |depth: usize| {
        let deep = format!(
            "{}{}{}",
            r#"{"kind":"group","value":"#.repeat(depth),
            number("1.0"),
            "}".repeat(depth)
        );
        module(vec![return_value(json!("DEEP"))])
            .to_string()
            .replace(r#""DEEP""#, &deep)
    };
    assert!(ts_to_rust::emit(&nested(400)).is_ok());
    // The stack holds the deepest IR the limit lets through, also in a debug build.
    assert!(ts_to_rust::emit(&nested(ts_to_rust::MAX_IR_DEPTH - 20)).is_ok());
    let error = ts_to_rust::emit(&nested(ts_to_rust::MAX_IR_DEPTH + 10))
        .unwrap_err()
        .to_string();
    assert!(error.contains("levels deep"), "{error}");
}

#[test]
fn invalid_lexical_values_and_identifiers_fail_without_source() {
    for malformed in [
        "",
        "nan",
        "Infinity",
        "+42",
        "0; injected()",
        "1e",
        "1e999",
        "1.",
    ] {
        assert!(
            compile_json(&module(vec![return_value(number(malformed))])).is_err(),
            "literal accepted: {malformed}"
        );
    }
    for invalid in ["", "_", "gen", "unsafe", "x::inject", "name; injected()"] {
        let mut test = module(vec![return_value(number("1"))]);
        test["items"][0]["name"] = json!(invalid);
        assert!(
            compile_json(&test).is_err(),
            "identifier accepted: {invalid}"
        );
    }
}

#[test]
fn lexical_scope_and_types_are_checked_at_the_backend_boundary() {
    assert!(compile_json(&module(vec![return_value(boolean("true"))])).is_err());
    assert!(compile_json(&module(vec![return_value(call("unknownFunction", vec![]))])).is_err());
    assert!(
        compile_json(&module(vec![
            json!({"kind": "break"}),
            return_value(number("0"))
        ]))
        .is_err()
    );
    assert!(
        compile_json(&module(vec![
            json!({"kind": "if", "test": number("1"), "yes": [], "no": []})
        ]))
        .is_err()
    );
    let xs = vec![
        json!({"kind":"let", "name":"v", "type":"f64", "mutable": false, "value":number("1")}),
        json!({"kind":"assign","name":"v","op":"=","value":number("2")}),
        return_value(variable("v")),
    ];
    assert!(
        compile_json(&module(xs))
            .unwrap_err()
            .to_string()
            .contains("non-mutable")
    );
    let xs = vec![
        json!({"kind":"if","test":boolean("true"), "yes":[
            {"kind":"let", "name":"private_local", "type":"f64", "mutable":false, "value":number("5")}
        ]}),
        return_value(variable("private_local")),
    ];
    assert!(
        compile_json(&module(xs))
            .unwrap_err()
            .to_string()
            .contains("unknown scalar")
    );
}

#[test]
fn native_binary_compiles_and_runs_linked_functions_and_control_flow() {
    let input = json!({"version": 1, "items": [
        {"kind":"constant","name":"TICKS","type":"f64","exported":true,"value":number("3")},
        {"kind":"function","name":"linkedScale","exported":false,"params":[{"name":"x","type":"f64"}],"result":"f64","body":[
            return_value(binary("*", variable("x"), number("2")))
        ]},
        {"kind":"function","name":"runTicks","exported":true,"params":[{"name":"count","type":"f64"}],"result":"f64","body":[
            {"kind":"let","name":"value","type":"f64","mutable":true,"value":number("-0")},
            {"kind":"let","name":"tick","type":"f64","mutable":true,"value":number("0")},
            {"kind":"while","test":binary("<",variable("tick"),variable("count")),"body":[
                {"kind":"assign","name":"tick","op":"+=","value":number("1")},
                {"kind":"if","test":binary("===",variable("tick"),number("2")), "yes":[{"kind":"continue"}]},
                {"kind":"assign","name":"value","op":"+=","value":call("linkedScale",vec![variable("tick")])},
                {"kind":"if","test":binary(">=",variable("tick"),variable("TICKS")), "yes":[{"kind":"break"}]}
            ]},
            return_value(json!({"kind":"math","name":"floor","value":variable("value")}))
        ]}
    ]});
    let cli_stdout = run_backend(&input).0;
    let generated = String::from_utf8(cli_stdout).expect("Rust source is UTF-8");
    assert_eq!(generated, compile_json(&input).unwrap());
    compile_and_run(
        &generated,
        "fn main() { assert_eq!(generated::runTicks(8.0), 8.0); assert_eq!(generated::runTicks(0.0).to_bits(), (-0.0_f64).to_bits()); }",
    );
}

#[test]
fn binary_reports_bad_ir_and_emits_no_partial_stdout() {
    let (stdout, stderr, succeeded) = run_backend(&module(vec![return_value(number("NaN"))]));
    assert!(!succeeded);
    assert!(stdout.is_empty());
    assert!(String::from_utf8_lossy(&stderr).contains("invalid f64 literal"));
}

fn compile_and_run(generated: &str, driver: &str) {
    let scratch = Scratch::new();
    fs::write(scratch.0.join("generated.rs"), generated).unwrap();
    fs::write(
        scratch.0.join("driver.rs"),
        format!("mod generated;\n{driver}"),
    )
    .unwrap();
    let executable = scratch.0.join(if cfg!(windows) {
        "driver.exe"
    } else {
        "driver"
    });
    let compiler = Command::new("rustc")
        .current_dir(&scratch.0)
        .args(["--edition", "2024", "driver.rs", "-o"])
        .arg(&executable)
        .output()
        .expect("rustc starts");
    assert!(
        compiler.status.success(),
        "{}",
        String::from_utf8_lossy(&compiler.stderr)
    );
    let result = Command::new(executable)
        .output()
        .expect("generated program starts");
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

fn run_backend(input: &Value) -> (Vec<u8>, Vec<u8>, bool) {
    run_backend_bytes(input.to_string().as_bytes())
}

fn run_backend_bytes(input: &[u8]) -> (Vec<u8>, Vec<u8>, bool) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_ts-to-rust-emit"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("backend starts");
    child.stdin.take().unwrap().write_all(input).unwrap();
    let output = child.wait_with_output().unwrap();
    (output.stdout, output.stderr, output.status.success())
}

static NEXT_SCRATCH: AtomicUsize = AtomicUsize::new(0);
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let base = std::env::temp_dir();
        loop {
            let sequence = NEXT_SCRATCH.fetch_add(1, Ordering::Relaxed);
            let path = base.join(format!("tsr-native-test-{}-{sequence}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => return Self(path),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(error) => panic!("could not create test directory: {error}"),
            }
        }
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn generated_scalar_code_uses_native_names_and_preserves_export_aliases() {
    let input = json!({"version": 1, "items": [
        {"kind":"constant","name":"unitCount","type":"f64","exported":true,"value":number("3")},
        {"kind":"function","name":"read_value","exported":true,"params":[],
         "result":"f64","body":[return_value(number("5"))]},
        {"kind":"function","name":"readValue","exported":true,
         "params":[{"name":"sampleCount","type":"f64"},{"name":"sample_count","type":"f64"}],
         "result":"f64","body":[
             {"kind":"let","name":"extraCount","type":"f64","mutable":true,
              "value":binary("+",variable("sampleCount"),variable("sample_count"))},
             {"kind":"assign","name":"extraCount","op":"+=","value":call("read_value",vec![])},
             {"kind":"if","test":binary(">",variable("extraCount"),variable("unitCount")),
              "yes":[return_value(binary("*",binary("+",variable("extraCount"),number("1")),number("2")))]},
             return_value(variable("unitCount"))
         ]}
    ]});
    let rust = compile_json(&input).unwrap();
    assert!(rust.contains("pub const UNIT_COUNT"));
    assert!(rust.contains("pub fn read_value_("));
    assert!(rust.contains("if extra_count > UNIT_COUNT {"));
    assert!(rust.contains("(extra_count + 1_f64) * 2_f64"));
    assert!(!rust.contains("#[allow"), "{rust}");
    compile_and_run(
        &format!("#![deny(non_snake_case, non_upper_case_globals, unused_parens)]\n{rust}"),
        "use generated::{read_value_, readValue, unitCount, UNIT_COUNT}; fn main() { assert_eq!(read_value_(1.0, 2.0), 18.0); assert_eq!(readValue(1.0, 2.0), 18.0); assert_eq!(unitCount, UNIT_COUNT); }",
    );
}
