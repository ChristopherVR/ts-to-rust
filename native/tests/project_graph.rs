use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

static ID: AtomicUsize = AtomicUsize::new(0);

struct Fixture(PathBuf);

impl Fixture {
    fn create(files: &[(&str, &str)]) -> Self {
        let root = std::env::temp_dir().join(format!(
            "tsr-graph-{}-{}",
            std::process::id(),
            ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        for (name, content) in files {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
        }
        Self(root)
    }

    fn command(&self, project: &str) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_ts-to-rust-graph"));
        command.current_dir(&self.0).env_clear();
        if let Some(system_root) = std::env::var_os("SystemRoot") {
            command.env("SystemRoot", system_root);
        }
        command.env("PATH", self.0.join("path-without-node"));
        command
            .args(["--root"])
            .arg(&self.0)
            .args(["--project", project]);
        command
    }

    fn graph(&self, project: &str, status: i32) -> (Value, Output) {
        let output = self.command(project).output().unwrap();
        assert_eq!(
            output.status.code(),
            Some(status),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let report = serde_json::from_slice(&output.stdout).unwrap();
        (report, output)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn edge<'a>(report: &'a Value, source: &str, specifier: &str) -> &'a Value {
    report["dependencies"]
        .as_array()
        .unwrap()
        .iter()
        .find(|edge| edge["from"] == source && edge["specifier"] == specifier)
        .unwrap()
}

#[test]
fn node_free_binary_discovers_references_jsonc_extends_tsx_and_aliases() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":[],"references":[{"path":"packages/a"},{"path":"packages/b"}]}"#,
        ),
        (
            "base.json",
            "{ // inherited\n \"compilerOptions\": {\"moduleResolution\": \"Bundler\"}, }",
        ),
        (
            "package.json",
            r##"{"type":"module","imports":{"#local":"./dist/not-built.js"}}"##,
        ),
        (
            "packages/a/tsconfig.json",
            r##"{"extends":"../../base.json","include":["src/**/*"],"exclude":["src/skip/**"],"compilerOptions":{"paths":{"#local":["./src/value.ts"],"@ui/*":["./src/components/*"]}}}"##,
        ),
        (
            "packages/a/src/index.ts",
            r##"import { value } from '#local'; export { View } from '@ui/view'; export const number = value; const note = "import 'fake'";"##,
        ),
        ("packages/a/src/value.ts", "export const value = 2;"),
        (
            "packages/a/src/components/view.tsx",
            "export function View(){return <main>Hello</main>;}",
        ),
        ("packages/a/src/skip/excluded.ts", "import 'not-installed';"),
        (
            "packages/b/tsconfig.json",
            r#"{"files":["src/public.mts"],"compilerOptions":{"moduleResolution":"NodeNext"}}"#,
        ),
        (
            "packages/b/src/public.mts",
            "export { target } from './target.mjs';",
        ),
        ("packages/b/src/target.mts", "export const target = 2;"),
    ]);
    let (report, first) = fixture.graph("tsconfig.json", 0);
    assert_eq!(report["mode"], "native-discovery");
    assert_eq!(report["status"], "discovered");
    assert_eq!(report["projects"].as_array().unwrap().len(), 3);
    assert_eq!(report["sources"].as_array().unwrap().len(), 5);
    assert_eq!(
        edge(&report, "packages/a/src/index.ts", "#local")["to"],
        "packages/a/src/value.ts"
    );
    assert_eq!(
        edge(&report, "packages/a/src/index.ts", "@ui/view")["to"],
        "packages/a/src/components/view.tsx"
    );
    assert_eq!(
        edge(&report, "packages/b/src/public.mts", "./target.mjs")["to"],
        "packages/b/src/target.mts"
    );
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, first.stdout);
}

#[test]
fn missing_path_aliases_fall_through_to_package_resolution() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r##"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler","module":"ESNext","paths":{"pkg":["./missing/*","./also-missing.ts"],"present":["./missing.ts","./local.ts"],"#local":["./missing.ts"],"closed":["./missing.ts"],"declared":["./only.d.ts","./local.ts"],"javascript":["./local-js.js"]}}}"##,
        ),
        (
            "entry.ts",
            "import 'pkg'; import 'present'; import '#local'; import 'closed'; import 'declared'; import 'javascript';",
        ),
        (
            "package.json",
            r##"{"type":"module","imports":{"#local":"./private.js"}}"##,
        ),
        ("private.ts", "export const value = 10;"),
        ("local.ts", "export const value = 20;"),
        ("only.d.ts", "export declare const value: number;"),
        ("local-js.js", "export const value = 60;"),
        (
            "node_modules/javascript/package.json",
            r#"{"main":"entry"}"#,
        ),
        (
            "node_modules/javascript/entry.ts",
            "export const value = 70;",
        ),
        (
            "node_modules/pkg/package.json",
            r#"{"exports":{".":{"types":"./entry.d.ts","import":"./entry.js"}}}"#,
        ),
        ("node_modules/pkg/entry.ts", "export const value = 30;"),
        (
            "node_modules/pkg/entry.d.ts",
            "export declare const value: number;",
        ),
        ("node_modules/present/package.json", r#"{"main":"entry"}"#),
        ("node_modules/present/entry.ts", "export const value = 40;"),
        (
            "node_modules/closed/package.json",
            r#"{"exports":{".":null}}"#,
        ),
        ("node_modules/closed/index.ts", "export const value = 50;"),
    ]);
    let (report, first) = fixture.graph("tsconfig.json", 1);
    for (alias, actual) in [
        ("pkg", "node_modules/pkg/entry.ts"),
        ("present", "local.ts"),
        ("#local", "private.ts"),
    ] {
        assert_eq!(edge(&report, "entry.ts", alias)["to"], actual);
    }
    assert_eq!(
        edge(&report, "entry.ts", "closed")["diagnostic"],
        "package subpath explicitly blocked by metadata"
    );
    assert_eq!(
        edge(&report, "entry.ts", "declared")["diagnostic"],
        "runtime dependency resolves only to a declaration, not implementation"
    );
    assert_eq!(
        edge(&report, "entry.ts", "javascript")["diagnostic"],
        "path alias JavaScript target exists but allowJs is disabled"
    );
    assert_eq!(fixture.graph("tsconfig.json", 1).1.stdout, first.stdout);
}

#[test]
fn declarations_follow_type_imports_and_reexports_without_requiring_implementations() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            "import type { Payload, Metadata } from './types/main.js'; export const chosen = 1;",
        ),
        (
            "types/main.d.ts",
            "import { Payload } from './record.js'; export { Payload }; export * from './metadata.js';",
        ),
        (
            "types/record.d.ts",
            "export interface Payload { label: string }",
        ),
        (
            "types/metadata.d.ts",
            "export { Metadata } from './meta-impl.js';",
        ),
        (
            "types/meta-impl.d.ts",
            "export interface Metadata { count: number }",
        ),
    ]);
    let (report, output) = fixture.graph("tsconfig.json", 0);
    for (from, specifier, target) in [
        ("types/main.d.ts", "./record.js", "types/record.d.ts"),
        ("types/main.d.ts", "./metadata.js", "types/metadata.d.ts"),
        (
            "types/metadata.d.ts",
            "./meta-impl.js",
            "types/meta-impl.d.ts",
        ),
    ] {
        let dependency = edge(&report, from, specifier);
        assert_eq!(dependency["kind"], "type");
        assert_eq!(dependency["to"], target);
    }
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, output.stdout);
}

#[test]
fn declaration_conditions_preserve_esm_cjs_and_explicit_type_require() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.node.json",
            r#"{"files":["esm.d.mts","cjs.d.cts","legacy/main.d.ts"],"compilerOptions":{"moduleResolution":"NodeNext"}}"#,
        ),
        (
            "tsconfig.bundler.json",
            r#"{"files":["esm.d.mts","cjs.d.cts","legacy/main.d.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        ("package.json", r#"{"type":"module"}"#),
        ("legacy/package.json", r#"{"type":"commonjs"}"#),
        ("legacy/main.d.ts", "export { Flavour } from 'dual';"),
        (
            "esm.d.mts",
            "export { Flavour } from 'dual';
import Old = require('dual');
export type Legacy = Old.Flavour;",
        ),
        ("cjs.d.cts", "export { Flavour } from 'dual';"),
        (
            "node_modules/dual/package.json",
            r#"{"name":"dual","exports":{"import":{"types":"./esm.d.mts","default":"./runtime.mjs"},"require":{"types":"./cjs.d.cts","default":"./runtime.cjs"}}}"#,
        ),
        (
            "node_modules/dual/esm.d.mts",
            "export type Flavour = 'esm';",
        ),
        (
            "node_modules/dual/cjs.d.cts",
            "export type Flavour = 'cjs';",
        ),
        (
            "node_modules/dual/runtime.mjs",
            "export const runtime = 'esm';",
        ),
        (
            "node_modules/dual/runtime.cjs",
            "module.exports.runtime = 'cjs';",
        ),
    ]);
    for (config, plain) in [
        ("tsconfig.node.json", "node_modules/dual/cjs.d.cts"),
        ("tsconfig.bundler.json", "node_modules/dual/esm.d.mts"),
    ] {
        let (report, _) = fixture.graph(config, 0);
        assert_eq!(
            edge(&report, "esm.d.mts", "dual")["to"],
            "node_modules/dual/esm.d.mts"
        );
        assert_eq!(
            edge(&report, "cjs.d.cts", "dual")["to"],
            "node_modules/dual/cjs.d.cts"
        );
        assert_eq!(edge(&report, "legacy/main.d.ts", "dual")["to"], plain);
        let require = report["dependencies"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["from"] == "esm.d.mts" && e["specifier"] == "dual" && e["line"] == 2)
            .unwrap();
        assert_eq!(require["kind"], "type-require");
        assert_eq!(require["to"], "node_modules/dual/cjs.d.cts");
    }
}

#[test]
fn declaration_discovery_does_not_cross_the_runtime_or_import_attribute_boundary() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["normal.ts","ambient.d.mts"],"compilerOptions":{"moduleResolution":"NodeNext"}}"#,
        ),
        (
            "normal.ts",
            "import { Runtime } from './types.js'; export const policy = Runtime;",
        ),
        ("types.d.ts", "export const Runtime: number;"),
        (
            "ambient.d.mts",
            r#"import type { Flavour } from "./types.js" with { "resolution-mode": "require" }; export { Missing } from "./missing.mjs";"#,
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let runtime = edge(&report, "normal.ts", "./types.js");
    assert_eq!(runtime["kind"], "import");
    assert_eq!(runtime["status"], "unresolved");
    assert!(
        runtime["diagnostic"]
            .as_str()
            .unwrap()
            .contains("not implementation")
    );
    let missing = edge(&report, "ambient.d.mts", "./missing.mjs");
    assert_eq!(missing["kind"], "type");
    assert_eq!(missing["status"], "unresolved");
    assert!(report["dependencies"].as_array().unwrap().iter().any(|e| {
        e["from"] == "ambient.d.mts" && e["kind"] == "type" && e["status"] == "non-static"
    }));
}

#[test]
fn package_conditions_wildcard_static_commonjs_and_type_resolution_are_distinct() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["esm.mts","legacy.cts"],"compilerOptions":{"moduleResolution":"Bundler","customConditions":["browser"]}}"#,
        ),
        (
            "package.json",
            r##"{"name":"app","imports":{"#private/*":"./internal/*.ts"}}"##,
        ),
        (
            "esm.mts",
            r##"
            import { build } from '@scope/target/tools/build';
            import { type RecordData } from '@scope/target/model';
            export { hidden } from '#private/data';
            export const output = build();
        "##,
        ),
        (
            "legacy.cts",
            "import builder = require('@scope/target/tools/build'); export = builder;",
        ),
        ("internal/data.ts", "export const hidden = 1;"),
        (
            "node_modules/@scope/target/package.json",
            r#"{
            "name":"@scope/target",
            "exports":{
                "./tools/*":{"require":"./cjs/*.cts","browser":"./browser/*.ts","import":"./esm/*.ts"},
                "./model":{"types":"./types/model.d.ts","default":"./dist/model.js"}
            }
        }"#,
        ),
        (
            "node_modules/@scope/target/browser/build.ts",
            "export function build(){return 1;}",
        ),
        (
            "node_modules/@scope/target/cjs/build.cts",
            "export const build = 2;",
        ),
        (
            "node_modules/@scope/target/esm/build.ts",
            "export function build(){return 3;}",
        ),
        (
            "node_modules/@scope/target/types/model.d.ts",
            "export interface RecordData {}",
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 0);
    assert_eq!(
        edge(&report, "esm.mts", "@scope/target/tools/build")["to"],
        "node_modules/@scope/target/browser/build.ts"
    );
    assert_eq!(
        edge(&report, "legacy.cts", "@scope/target/tools/build")["to"],
        "node_modules/@scope/target/cjs/build.cts"
    );
    assert_eq!(
        edge(&report, "legacy.cts", "@scope/target/tools/build")["kind"],
        "require"
    );
    assert_eq!(
        edge(&report, "esm.mts", "@scope/target/model")["to"],
        "node_modules/@scope/target/types/model.d.ts"
    );
    assert_eq!(
        edge(&report, "esm.mts", "#private/data")["to"],
        "internal/data.ts"
    );
}

#[test]
fn type_only_wildcard_exports_resolve_declarations_without_runtime_edges() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["index.ts","view.tsx"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "index.ts",
            "export type * from './plain.js';\nexport /* first */ type /* second */ * as Names from './namespace.js';\nexport * from './runtime.js';",
        ),
        (
            "view.tsx",
            "export type\n* from './split.js'\nexport const item = <span />;",
        ),
        ("plain.d.ts", "export interface Plain {}"),
        ("namespace.d.ts", "export interface Grouped {}"),
        ("split.d.ts", "export interface Split {}"),
        ("runtime.ts", "export const marker = 1;"),
    ]);
    let (report, first) = fixture.graph("tsconfig.json", 0);
    for (file, specifier, target, line) in [
        ("index.ts", "./plain.js", "plain.d.ts", 1),
        ("index.ts", "./namespace.js", "namespace.d.ts", 2),
        ("view.tsx", "./split.js", "split.d.ts", 1),
    ] {
        let dependency = edge(&report, file, specifier);
        assert_eq!(dependency["kind"], "type");
        assert_eq!(dependency["to"], target);
        assert_eq!(dependency["line"], line);
    }
    assert_eq!(edge(&report, "index.ts", "./runtime.js")["kind"], "export");
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, first.stdout);
}

#[test]
fn wildcard_type_export_recovery_does_not_hide_real_syntax_or_resolution_errors() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["malformed.ts","later.ts","missing.ts","runtime.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        ("malformed.ts", "export type ** from './types.js';"),
        (
            "later.ts",
            "export type * from './types.js';\nexport const invalid = ;",
        ),
        ("missing.ts", "export type * from './absent.js';"),
        ("runtime.ts", "export * as Named from './types.js';"),
        ("types.d.ts", "export interface Item {}"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let diagnostics = report["diagnostics"].as_array().unwrap();
    let syntax_at = |file, position: &str| {
        assert!(diagnostics.iter().any(|row| {
            row["path"] == file
                && row["message"]
                    .as_str()
                    .is_some_and(|m| m.ends_with(position))
        }));
    };
    syntax_at("malformed.ts", "1:8");
    syntax_at("later.ts", "2:22");
    let missing = edge(&report, "missing.ts", "./absent.js");
    assert_eq!(missing["kind"], "type");
    assert_eq!(missing["status"], "unresolved");
    let runtime = edge(&report, "runtime.ts", "./types.js");
    assert_eq!(runtime["kind"], "export");
    assert_eq!(
        runtime["diagnostic"],
        "runtime dependency resolves only to a declaration, not implementation"
    );
}

#[test]
fn inline_import_types_are_erased_but_keep_native_dependency_edges() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts","view.tsx"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"
type Named = import("./type.js").Box;
type Nested = Array<import("./type.js").Box>;
type Module = typeof import("./type.js");
type Indexed = import("./type.js").Box["value"];
type Generic = import("./type.js").Generic<1>;
export interface Example { readonly data: readonly import("./type.js").Box[] }
export const load = () => import("./dynamic.js");
export const value = typeof import("./value.js");
"#,
        ),
        (
            "view.tsx",
            r#"export const View = (props: { data: readonly import("./type.js").Box[] }) => <span />;"#,
        ),
        (
            "type.d.ts",
            "export interface Box {value: number}; export type Generic<T> = T;",
        ),
        ("dynamic.ts", "export const value = 1;"),
        ("value.ts", "export const value = 2;"),
    ]);
    let (report, output) = fixture.graph("tsconfig.json", 0);
    let edges = report["dependencies"].as_array().unwrap();
    let types: Vec<_> = edges.iter().filter(|edge| edge["kind"] == "type").collect();
    assert_eq!(types.len(), 7);
    assert!(types.iter().all(|edge| edge["to"] == "type.d.ts"));
    assert_eq!(
        types
            .iter()
            .map(|edge| edge["line"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![2, 3, 4, 5, 6, 7, 1],
    );
    assert_eq!(edge(&report, "entry.ts", "./dynamic.js")["kind"], "dynamic");
    assert_eq!(edge(&report, "entry.ts", "./value.js")["kind"], "dynamic");
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, output.stdout);
}

#[test]
fn native_type_discovery_recovers_qualified_types_split_from_their_suffix() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"
type Nested = Array<import("./type.js").Box["value"]>;
interface Example {
    values: import("./type.js").Box[];
    optional?: import("./type.js").Box["value"];
}
export const result = (x: Example): import("./type.js").Box[] => x.values;
export const ordinary = () => import("./dynamic.js").values[0];
"#,
        ),
        ("type.d.ts", "export interface Box { value: number }"),
        ("dynamic.ts", "export const values = [1];"),
    ]);
    let (report, first) = fixture.graph("tsconfig.json", 0);
    let edges = report["dependencies"].as_array().unwrap();
    let type_edges: Vec<_> = edges.iter().filter(|edge| edge["kind"] == "type").collect();
    assert_eq!(type_edges.len(), 4);
    assert!(type_edges.iter().all(|edge| edge["to"] == "type.d.ts"));
    assert_eq!(
        type_edges
            .iter()
            .map(|edge| edge["line"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![2, 4, 5, 7],
    );
    assert_eq!(edge(&report, "entry.ts", "./dynamic.js")["kind"], "dynamic");
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, first.stdout);
}

#[test]
fn native_type_discovery_recovers_nested_generic_declaration_fields() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.d.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.d.ts",
            r#"
type Nullable<T> = T | null | undefined;
export declare abstract class Controls {
    protected abstract readonly name: string;
    readonly title: import("./types.js").Signal<Nullable<string>>;
    readonly width: import("./types.js").Group.Signal<Nullable<string | number>>;
    readonly enabled: import(
        "./types.js"
    ).Signal<Nullable<boolean>>;
    readonly unit: typeof import("./types.js").value;
}
export declare class DerivedControls extends Controls {
    static readonly initialized: number;
    protected readonly item: import("./types.js").Signal<Value>;
    static readonly marker: string;
}
export declare class PendingControls {
    protected readonly feature: import("./types.js").Signal<Value>;
    readonly marker: string;
}
type Value = number;
export declare abstract class BlankControls {
    readonly first: import("./types.js").Signal<null>;
    /** Recovered with the preceding field back in its own annotation. */
    readonly second: import("./types.js").Signal<null>;
    /** Nested generic and more than one type argument follow. */
    readonly third: import("./types.js").Transform<string, Nullable<string>>;
}
"#,
        ),
        (
            "types.d.ts",
            "export type Signal<T> = T; export type Transform<T, U> = T | U; export declare namespace Group { type Signal<T> = T }; export declare const value: number;",
        ),
    ]);
    let (report, first) = fixture.graph("tsconfig.json", 0);
    let edges = report["dependencies"].as_array().unwrap();
    assert_eq!(edges.len(), 9);
    assert!(edges.iter().all(|edge| {
        edge["kind"] == "type" && edge["to"] == "types.d.ts" && edge["status"] == "resolved"
    }));
    assert_eq!(
        edges
            .iter()
            .map(|edge| edge["line"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![5, 6, 7, 10, 14, 18, 23, 25, 27],
    );
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, first.stdout);
}

#[test]
fn native_generic_type_discovery_keeps_dynamic_and_invalid_generic_forms_visible() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["runtime.ts","missing.d.ts","invalid.d.ts","computed.d.ts","context.d.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "runtime.ts",
            r#"export const subject = { key: import("./types.js").Signal<Array<string>> }; "#,
        ),
        (
            "missing.d.ts",
            r#"declare class C { readonly key: import("./unknown.js").Signal<Array<string>>; }"#,
        ),
        (
            "invalid.d.ts",
            r#"declare class C { readonly key: import("./types.js").Signal<Array<string>; }"#,
        ),
        (
            "computed.d.ts",
            r#"declare class C { readonly key: import(specifier).Signal<Array<string>>; }"#,
        ),
        (
            "context.d.ts",
            r#"declare class C { readonly key: import("./types.js").Signal<Array<string>>; }
export declare const broken: ;"#,
        ),
        ("types.d.ts", "export type Signal<T> = T;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let dynamic = edge(&report, "runtime.ts", "./types.js");
    assert_eq!(dynamic["kind"], "dynamic");
    assert_eq!(dynamic["status"], "unresolved");
    let missing = edge(&report, "missing.d.ts", "./unknown.js");
    assert_eq!(missing["kind"], "type");
    assert_eq!(missing["status"], "unresolved");
    for path in ["invalid.d.ts", "context.d.ts", "computed.d.ts"] {
        assert!(report["diagnostics"].as_array().unwrap().iter().any(|row| {
            row["path"] == path
                && row["message"]
                    .as_str()
                    .unwrap()
                    .starts_with("invalid or unsupported")
        }));
    }
    assert!(
        !report["dependencies"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| edge["from"] == "computed.d.ts" && edge["status"] == "resolved")
    );
}

#[test]
fn native_type_suffix_recovery_preserves_other_syntax_and_resolution_errors() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["unresolved.ts","malformed.ts","runtime.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "unresolved.ts",
            r#"export interface Data { values: import("./absent.js").T[] }"#,
        ),
        (
            "malformed.ts",
            r#"export interface Data { values: import("./types.js").T[ }"#,
        ),
        (
            "runtime.ts",
            r#"export const value = import("./types.js").T[0];"#,
        ),
        ("types.d.ts", "export interface T { value: number }"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let absent = edge(&report, "unresolved.ts", "./absent.js");
    assert_eq!(absent["kind"], "type");
    assert_eq!(absent["status"], "unresolved");
    assert!(
        report["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .any(|diagnostic| {
                diagnostic["path"] == "malformed.ts"
                    && diagnostic["message"]
                        .as_str()
                        .is_some_and(|text| text.starts_with("invalid or unsupported"))
            })
    );
    let runtime = edge(&report, "runtime.ts", "./types.js");
    assert_eq!(runtime["kind"], "dynamic");
    assert_eq!(
        runtime["diagnostic"],
        "runtime dependency resolves only to a declaration, not implementation",
    );
}

#[test]
fn inline_import_type_recovery_keeps_malformed_and_nonstatic_diagnostics() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["bad.ts","trailing.ts","missing.ts","computed.ts","declaration-only.ts","type-options.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "bad.ts",
            r#"type T = import("./type.js").T["key"];
export const broken = ;
type U = import("./type.js").;
"#,
        ),
        ("trailing.ts", r#"type T = import("./type.js").;"#),
        ("missing.ts", r#"type T = import("./absent.js").T[];"#),
        ("computed.ts", "declare const file: string; import(file);"),
        (
            "declaration-only.ts",
            r#"export const load = () => import("./type.js");"#,
        ),
        (
            "type-options.ts",
            r#"type T = import("./type.js", { with: { "resolution-mode": "import" } }).T;"#,
        ),
        ("type.d.ts", "export interface T { key: string }"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let errors = report["diagnostics"].as_array().unwrap();
    assert!(errors.iter().any(|error| {
        error["path"] == "bad.ts"
            && error["message"]
                .as_str()
                .is_some_and(|message| message.ends_with("at 2:21"))
    }));
    assert!(errors.iter().any(|error| {
        error["path"] == "trailing.ts"
            && error["message"].as_str().is_some_and(|message| {
                message.starts_with("invalid or unsupported TypeScript/TSX syntax")
            })
    }));
    let missing = edge(&report, "missing.ts", "./absent.js");
    assert_eq!(missing["kind"], "type");
    assert_eq!(missing["status"], "unresolved");
    assert!(
        report["dependencies"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| {
                edge["from"] == "computed.ts"
                    && edge["kind"] == "dynamic"
                    && edge["status"] == "non-static"
            })
    );
    assert!(
        report["dependencies"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| {
                edge["from"] == "type-options.ts"
                    && edge["kind"] == "type"
                    && edge["status"] == "non-static"
            })
    );
    let runtime = edge(&report, "declaration-only.ts", "./type.js");
    assert_eq!(runtime["kind"], "dynamic");
    assert_eq!(
        runtime["diagnostic"],
        "runtime dependency resolves only to a declaration, not implementation"
    );
}

#[test]
fn unresolvable_nonliteral_parse_errors_and_declarations_fail_closed_with_report() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["index.ts","invalid.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "index.ts",
            "import 'missing'; import { a } from './ambient.js'; const x = './demo'; const y = import(x);",
        ),
        ("ambient.d.ts", "export declare const a: number;"),
        ("invalid.ts", "export const broken = ;"),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--report", "check.json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let report: Value =
        serde_json::from_slice(&fs::read(fixture.0.join("check.json")).unwrap()).unwrap();
    assert_eq!(report["status"], "blocked");
    assert_eq!(edge(&report, "index.ts", "missing")["status"], "unresolved");
    assert_eq!(
        edge(&report, "index.ts", "./ambient.js")["diagnostic"],
        "runtime dependency resolves only to a declaration, not implementation"
    );
    assert!(
        report["dependencies"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["status"] == "non-static")
    );
    assert!(
        report["sources"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["status"] == "syntax-error")
    );
    assert_eq!(
        fixture
            .command("tsconfig.json")
            .args(["--report", "check.json"])
            .status()
            .unwrap()
            .code(),
        Some(2)
    );
    assert!(fixture.0.join("check.json").is_file());
}

#[test]
fn respects_exact_negative_exports_and_ordered_nested_conditions() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["index.mts"],"compilerOptions":{"moduleResolution":"Bundler","customConditions":["browser"]}}"#,
        ),
        (
            "index.mts",
            "export * from 'tool/entry'; export * from 'tool/internal';",
        ),
        (
            "node_modules/tool/package.json",
            r#"{"exports":{
            "./entry":{"browser":{"not-active":"./missing.ts"},"default":"./default.ts","import":"./must-not-pick.ts"},
            "./internal":null,"./*":"./public/*.ts"
        }}"#,
        ),
        (
            "node_modules/tool/default.ts",
            "export const selected = true;",
        ),
        (
            "node_modules/tool/must-not-pick.ts",
            "export const selected = false;",
        ),
        (
            "node_modules/tool/public/internal.ts",
            "export const hidden = true;",
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    assert_eq!(
        edge(&report, "index.mts", "tool/entry")["to"],
        "node_modules/tool/default.ts"
    );
    assert_eq!(
        edge(&report, "index.mts", "tool/internal")["diagnostic"],
        "package subpath explicitly blocked by metadata"
    );
}

#[test]
fn node_esm_requires_relative_runtime_extensions_and_cyclic_configs_are_diagnosed() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["index.mts"],"compilerOptions":{"module":"NodeNext"}}"#,
        ),
        ("index.mts", "import './shared';"),
        ("shared.mts", "export const shared = true;"),
        ("a.json", r#"{"extends":"./b.json","files":[]}"#),
        ("b.json", r#"{"extends":"./a.json","files":[]}"#),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    assert_eq!(
        edge(&report, "index.mts", "./shared")["status"],
        "unresolved"
    );
    let (report, _) = fixture.graph("a.json", 1);
    assert_eq!(
        report["diagnostics"][0]["message"],
        "cyclic or excessively deep tsconfig extends"
    );
}

#[test]
fn compiles_and_links_explicit_cross_module_scalar_symbols_without_node() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r##"{"files":["main.ts"],"compilerOptions":{"moduleResolution":"Bundler","paths":{"#weather/*":["./weather/*"]}}}"##,
        ),
        (
            "main.ts",
            r##"
            import { multiplier as convert, freezing as initial } from '#weather/formula';
            export const rangeLimit: number = 230;
            export function outlook(value: number, enabled: boolean): number {
              return enabled && value >= 0 ? convert(value) + initial : -value;
            }
            export function wet(value: number): boolean { return outlook(value, true) !== initial; }
            export function always(value: number): boolean { return true; }
        "##,
        ),
        (
            "weather/formula.ts",
            r#"
            import { slope as factor } from './constants.js';
            export const freezing: number = 32;
            export function multiplier(value: number): number { return (value * factor) / 5; }
            export function unused(value: number): number { return value; }
        "#,
        ),
        ("weather/constants.ts", "export const slope = 9e0;"),
        (
            "harness.rs",
            r#"mod generated;
            fn main() {
                assert_eq!(generated::RANGE_LIMIT, generated::rangeLimit);
                assert!(!generated::wet(0.0));
                assert!(generated::always(123.0));
                assert!(generated::wet(100.0));
                for value in 0..=100 {
                    let value = f64::from(value);
                    assert_eq!(generated::outlook(value, true), value * 9.0 / 5.0 + 32.0);
                    assert_eq!(generated::outlook(value, false), -value);
                }
                assert!(generated::outlook(0.0, false).is_sign_negative());
                assert_eq!(generated::outlook(f64::INFINITY, true), f64::INFINITY);
                assert!(generated::outlook(f64::NAN, true).is_nan());
            }"#,
        ),
    ]);
    let mut graph = fixture.command("tsconfig.json");
    graph.args(["--entry", "main.ts", "--output", "generated.rs"]);
    let output = graph.output().unwrap();
    assert_eq!(
        output.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stdout.is_empty());
    let second = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert_eq!(
        second.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&second.stderr)
    );
    let source = fs::read(fixture.0.join("generated.rs")).unwrap();
    assert_eq!(source, second.stdout);
    let source = String::from_utf8(source).unwrap();
    assert!(!source.contains("#[allow("));
    assert!(!source.contains("pub fn tsn_internal"));
    assert!(!source.contains("pub const TSN_INTERNAL"));
    assert!(!source.contains("unused"));
    let native_path = fixture.0.join(if cfg!(windows) {
        "harness.exe"
    } else {
        "harness"
    });
    let rustc = Command::new("rustc")
        .current_dir(&fixture.0)
        .args(["--edition=2024", "-D", "warnings", "harness.rs", "-o"])
        .arg(&native_path)
        .output()
        .unwrap();
    assert_eq!(
        rustc.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&rustc.stderr)
    );
    assert!(
        Command::new(native_path)
            .env("PATH", fixture.0.join("no-node"))
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn evaluates_math_intrinsics_with_cross_module_constants_and_immutable_locals() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        ("constants.ts", "export const SCALE = 2;"),
        (
            "main.ts",
            r#"
            import { SCALE } from './constants.js';
            export function rounded(value: number): number {
                const scaled: number = value * SCALE;
                const delta = Math.abs(scaled);
                const usedButDiscarded = Math.ceil(delta);
                return Math.round(scaled) / SCALE;
            }
            export function minimum(a: number, b: number): number { return Math.min(a, b, 8); }
            export function maximum(a: number, b: number): number { return Math.max(a, b, -8); }
            export function identities(): boolean { return Math.min() > 0 && Math.max() < 0; }
            export function bounded(a: number): number {
                return Math.floor(Math.sqrt(Math.abs(a))) + Math.trunc(a);
            }
            "#,
        ),
        (
            "harness.rs",
            r#"mod generated;
            fn main() {
                assert_eq!(generated::rounded(1.25), 1.5);
                assert_eq!(generated::rounded(-1.25), -1.0);
                assert_eq!(generated::rounded(-0.25).to_bits(), (-0.0_f64).to_bits());
                assert!(generated::rounded(f64::NAN).is_nan());
                assert_eq!(generated::rounded(f64::INFINITY), f64::INFINITY);
                assert_eq!(generated::minimum(10.0, 11.0), 8.0);
                assert_eq!(generated::minimum(0.0, -0.0).to_bits(), (-0.0_f64).to_bits());
                assert!(generated::minimum(f64::NAN, 5.0).is_nan());
                assert_eq!(generated::maximum(-10.0, -11.0), -8.0);
                assert_eq!(generated::maximum(-0.0, 0.0).to_bits(), 0.0_f64.to_bits());
                assert!(generated::maximum(5.0, f64::NAN).is_nan());
                assert!(generated::identities());
                assert_eq!(generated::bounded(-7.9), -5.0);
            }"#,
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts", "--output", "generated.rs"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let native = fixture.0.join(if cfg!(windows) {
        "harness.exe"
    } else {
        "harness"
    });
    let rustc = Command::new("rustc")
        .current_dir(&fixture.0)
        .args(["--edition=2024", "-D", "warnings", "harness.rs", "-o"])
        .arg(&native)
        .output()
        .unwrap();
    assert!(
        rustc.status.success(),
        "{}",
        String::from_utf8_lossy(&rustc.stderr)
    );
    assert!(
        Command::new(native)
            .env("PATH", fixture.0.join("no-node"))
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn scalar_compilation_evaluates_module_arithmetic_and_typed_arrows_without_node() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        ("other.ts", "export const scale = 96;"),
        (
            "main.ts",
            r#"
            import { scale as pixels } from './other.js';
            const hundredths = 2540;
            export const unit: number = pixels / hundredths;
            export const negativeZero = 0 / -3;
            export const roundCoordinate = (x: number): number => Math.round(x / unit) * unit;
            export const positive = (x: number): boolean => { const rounded = roundCoordinate(x); return rounded > 0; };
        "#,
        ),
    ]);
    let result = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let generated = String::from_utf8(result.stdout).unwrap();
    let harness = fixture.0.join("compiled.rs");
    fs::write(
        &harness,
        generated
            + r#"
        fn main() {
            assert_eq!(unit.to_bits(), (96.0_f64 / 2540.0).to_bits());
            assert_eq!(negativeZero.to_bits(), (-0.0_f64).to_bits());
            assert_eq!(roundCoordinate(0.5 * unit), unit);
            assert_eq!(roundCoordinate(-0.5 * unit).to_bits(), (-0.0_f64).to_bits());
            assert!(!positive(0.0));
            assert!(positive(1.0));
        }
    "#,
    )
    .unwrap();
    let binary = fixture
        .0
        .join(format!("compiled{}", std::env::consts::EXE_SUFFIX));
    let compiled = Command::new("rustc")
        .args(["--edition=2024", "-Dwarnings"])
        .arg(harness)
        .arg("-o")
        .arg(&binary)
        .output()
        .unwrap();
    assert!(
        compiled.status.success(),
        "{}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    assert!(
        Command::new(binary)
            .env("PATH", fixture.0.join("no-node"))
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn scalar_named_exports_preserve_names_values_and_dependency_bindings() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "scale.ts",
            "const multiplier = 7; export { multiplier as scale };",
        ),
        (
            "other.ts",
            r#"
            import { scale as ratio } from './scale.js';
            function calculate(n: number): number { return n * ratio; }
            export { calculate, ratio as anotherScale };
        "#,
        ),
        (
            "main.ts",
            r#"
            import { calculate, anotherScale } from './other.js';
            export { calculate as computeTotal, anotherScale as published };
            const privateValue = 3;
            const visibleValue = 19;
            const effectiveValue = privateValue + visibleValue;
            export { privateValue as visibleValue, effectiveValue };
            export function usesPrivate(): number { return visibleValue; }
        "#,
        ),
    ]);
    let result = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let generated = String::from_utf8(result.stdout).unwrap();
    assert!(!generated.contains("pub const PRIVATE_VALUE"));
    assert!(!generated.contains("pub fn calculate"));
    run_rust_probe(
        &fixture,
        &(generated
            + r#"
        fn main() {
            assert_eq!(compute_total(2.0), 14.0);
            assert_eq!(computeTotal(3.0), 21.0);
            assert_eq!(PUBLISHED, 7.0);
            assert_eq!(VISIBLE_VALUE, 3.0);
            assert_eq!(EFFECTIVE_VALUE, 22.0);
            assert_eq!(uses_private(), 19.0);
        }
    "#),
    );
}

#[test]
fn scalar_module_reexports_preserve_names_and_effects_without_local_bindings() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["main.ts"],"compilerOptions":{"moduleResolution":"Bundler","paths":{"@scale/*":["./lib/*"]}}}"#,
        ),
        (
            "lib/scale.ts",
            r#"
            export const label = "Scale\uD800";
            export function readValue(view: DataView): number { return view.getUint16(0); }
        "#,
        ),
        (
            "barrel.ts",
            r#"export { label as scaleLabel, readValue as decode } from '@scale/scale.js';"#,
        ),
        (
            "main.ts",
            r#"
            import { decode as decodeImported } from './barrel.js';
            const forwarded = 17;
            export { scaleLabel as label, decode as forwarded } from './barrel.js';
            export function localValue(): number { return forwarded; }
            export function readThroughImport(view: DataView): number { return decodeImported(view); }
        "#,
        ),
    ]);
    let command = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let result = command();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(command().stdout, result.stdout);
    let generated = String::from_utf8(result.stdout).unwrap();
    assert!(!generated.contains("pub fn read_value"));
    assert!(!generated.contains("pub fn decode"));
    run_rust_probe(
        &fixture,
        &(generated
            + r#"
        fn main() {
            assert_eq!(LABEL, [83, 99, 97, 108, 101, 55296]);
            for value in 0..=u16::MAX {
                let bytes = value.to_be_bytes();
                assert_eq!(forwarded(&bytes).unwrap(), f64::from(value));
                assert_eq!(read_through_import(&bytes).unwrap(), f64::from(value));
            }
            assert!(forwarded(&[1]).is_err());
            assert!(read_through_import(&[]).is_err());
            assert_eq!(local_value(), 17.0);
        }
    "#),
    );
}

#[test]
fn native_scalar_wildcards_link_disjoint_exports_and_deduplicate_the_same_binding() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "common.ts",
            "export const label = 'Scale'; export const chosen = 1;",
        ),
        (
            "extra.ts",
            "export const chosen = 2; export function slope(n: number): number { return n * 3; }",
        ),
        ("duplicate.ts", "export * from './common.js';"),
        (
            "barrel.ts",
            "export * from './common.js'; export * from './duplicate.js'; export * from './extra.js'; export const chosen = 7;",
        ),
        (
            "main.ts",
            "import { slope } from './barrel.js'; export * from './barrel.js'; export function twice(n: number): number { return slope(n) * 2; }",
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let out = run();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(run().stdout, out.stdout);
    run_rust_probe(
        &fixture,
        &(String::from_utf8(out.stdout).unwrap()
            + r#"
        fn main() {
            assert_eq!(LABEL, [83, 99, 97, 108, 101]);
            assert_eq!(CHOSEN, 7.0);
            for n in -100..=100 {
                assert_eq!(slope(f64::from(n)), f64::from(n * 3));
                assert_eq!(twice(f64::from(n)), f64::from(n * 6));
            }
        }
    "#),
    );
}

#[test]
fn native_string_constants_preserve_utf16_across_modules_and_exports() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        ("other.ts", r#"export const name = "A𝄞\uD800";"#),
        (
            "main.ts",
            r#"
            import { name } from './other.js';
            const local: string = (name);
            export { local as publicName };
            export const empty = '';
            export const ascii = "order";
            export function read(): string { return local; }
            export function matchName(text: string): boolean { return text.startsWith(name); }
            export function escaped(): string { return "\uDC00"; }
        "#,
        ),
    ]);
    let result = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let generated = String::from_utf8(result.stdout).unwrap();
    run_rust_probe(
        &fixture,
        &(generated
            + r#"
        fn main() {
            let expect = [65, 55348, 56606, 55296];
            let units: &'static [u16] = PUBLIC_NAME;
            assert_eq!(units, expect);
            assert_eq!(publicName, expect);
            assert!(EMPTY.is_empty());
            assert_eq!(ASCII, [111, 114, 100, 101, 114]);
            assert_eq!(read(), expect);
            assert_eq!(escaped(), [56320]);
            assert!(match_name(expect.to_vec()));
            assert!(!match_name(vec![65, 55348, 56606]));
        }
    "#),
    );
}

#[test]
fn native_type_only_named_aliases_and_namespaces_resolve_without_runtime_loading() {
    let config = r#"{"files":["main.ts"],"compilerOptions":{"moduleResolution":"Bundler","verbatimModuleSyntax":true}}"#;
    let fixture = Fixture::create(&[
        ("tsconfig.json", config),
        (
            "main.ts",
            "
            import type { Options as LocalOptions, Shape } from 'typed-only/api';
            import type * as Types from './suffix.d.js';
            import { type DepModel as Describe, step } from './runtime.js';
            export function answer(): number { return step(21); }
        ",
        ),
        (
            "node_modules/typed-only/package.json",
            r#"{"name":"typed-only","exports":{"./api":{"types":"./api.d.ts","import":"./unsupported.ts"}}}"#,
        ),
        (
            "node_modules/typed-only/api.d.ts",
            "
            export interface Options<T> { item: T }
            export type Shape = { points: readonly number[] };
        ",
        ),
        (
            "node_modules/typed-only/unsupported.ts",
            "throw new Error('this runtime branch must not load');",
        ),
        (
            "suffix.d.d.ts",
            "export interface Visual { coordinates: [number, number] }",
        ),
        (
            "runtime.ts",
            "
            export interface DepModel { speed: number }
            export function step(n: number): number { return n * 2; }
        ",
        ),
    ]);
    let exec = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = exec();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, exec().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    for name in [
        "LocalOptions",
        "Shape",
        "Types",
        "Describe",
        "this runtime branch",
    ] {
        assert!(!generated.contains(name), "{name} leaked into runtime");
    }
    generated.push_str("fn main() { assert_eq!(answer(), 42.0); }\n");
    run_rust_probe(&fixture, &generated);

    let (report, _) = fixture.graph("tsconfig.json", 0);
    assert_eq!(
        edge(&report, "main.ts", "typed-only/api")["to"],
        "node_modules/typed-only/api.d.ts"
    );
    assert_eq!(edge(&report, "main.ts", "./runtime.js")["kind"], "import");
}

#[test]
fn native_type_only_named_and_inline_bindings_cannot_erase_value_edges_or_pass_as_values() {
    for (main, message) in [
        (
            "import type { Missing } from './missing.js'; export const x = 1;",
            "cannot resolve",
        ),
        (
            "import type { Options as Detail } from './types.js'; export function x(): number { return Detail; }",
            "not a scalar value",
        ),
        (
            "import type * as Shape from './types.js'; export { Shape };",
            "type-only bindings cannot be exported as values",
        ),
        (
            "import type { Options as Uint8Array } from './types.js'; export const answer = 42;",
            "shadows a native scalar type",
        ),
        (
            "import type * as DataView from './types.js'; export const answer = 42;",
            "shadows a native scalar type",
        ),
        (
            "import type { Options as X, Other as X } from './types.js'; export const answer = 42;",
            "duplicate scalar binding",
        ),
        (
            "import type { type Options } from './types.js'; export const answer = 42;",
            "redundant type modifier",
        ),
        (
            "import { type Options } from './types.js'; export const answer = 42;",
            "all-inline type imports",
        ),
        (
            "import { type Options, value } from './types.js'; export const answer = 42;",
            "runtime dependency resolves only to a declaration",
        ),
        (
            "import { type Options, n } from './side.js'; export const answer = 42;",
            "only explicit scalar const and function declarations",
        ),
        (
            "import { type Options, n } from './impl.js'; export { Options };",
            "type-only bindings cannot be exported as values",
        ),
    ] {
        let fixture = Fixture::create(&[
            (
                "tsconfig.json",
                r#"{"files":["main.ts"],"compilerOptions":{"verbatimModuleSyntax":true}}"#,
            ),
            ("main.ts", main),
            (
                "types.d.ts",
                "export interface Options { cap: number } export interface Other { size: number }",
            ),
            (
                "side.ts",
                "export interface Options {} export const n = 3; throw new Error('has side effects');",
            ),
            ("impl.ts", "export interface Options {} export const n = 3;"),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{main}");
        assert!(output.stdout.is_empty(), "{main}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(message),
            "{main}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn native_local_type_aliases_preserve_scalar_annotations_and_erase_type_only_names() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            type Count = (number);
            type Enabled = boolean;
            type Label = Name;
            type Bytes = Uint8Array;
            type List = Label[];
            export type Documentation<Shape> = { value: Shape };
            type Name = string;
            type Positive = 'on';
            type Choice = Positive | 'off';
            const scalar: Count = 40;
            export function calculate(bytes: Bytes, extra: Count, enabled: Enabled = true): Count {
                const size: Count = bytes.length;
                return scalar + size + (enabled ? extra : 0);
            }
            export function upperCasePrefix(prefix: Label, parts: List): Label {
                return prefix.replace(/x/g, (item: Label): Label => item + parts.join('/'));
            }
            export function select(flag: Enabled): Choice { return flag ? 'on' : 'off'; }
        "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    assert!(!generated.contains("Documentation"));
    assert!(!generated.contains("Choice"));
    generated.push_str(
        r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(calculate(&[7, 8], 3.0, None),45.0);
            assert_eq!(calculate(&[1, 2, 3], 10.0, Some(false)),43.0);
            assert_eq!(upper_case_prefix(u("ax"),&[u("é"),u("💡")]),u("axé/💡"));
            assert_eq!(select(true),u("on"));
            assert_eq!(select(false),u("off"));
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_type_alias_use_cannot_hide_unsupported_types_or_invalid_values() {
    for (main, message) in [
        (
            "type A = B; type B = A; export function f(): A { return 1; }",
            "cyclic scalar type alias",
        ),
        (
            "type A = A | 'a'; export function f(): A { return 'a'; }",
            "union limit exceeded",
        ),
        (
            "type A<T> = T; type B = A; export function f(): B { return 1; }",
            "generic scalar type aliases are unsupported",
        ),
        (
            "type Fn = (x: string) => string; export function f(x: Fn): string { return 'OK'; }",
            "return never",
        ),
        (
            "type Box = { detail: { count: number } }; export function f(b: Box): number { return 42; }",
            "native record fields must be",
        ),
        (
            "type Alias = number; export function f(): number { return Alias; }",
            "type-only binding is not a scalar value",
        ),
        (
            "type Alias = number; export { Alias };",
            "type-only bindings cannot be exported as values",
        ),
        (
            "type Alias = boolean; export function f(): Alias { return 10; }",
            "return expression does not match",
        ),
        (
            "type A = 'x'; type Alias = A | 'y'; export function f(): Alias { return 'z'; }",
            "not proven to be a member",
        ),
        (
            "type Uint8Array = number; export const f = 42;",
            "type declaration shadows a native scalar type",
        ),
        (
            "type X = number; type X = string; export const f = 42;",
            "duplicate scalar type alias",
        ),
        (
            "type External = import('./missing.js').Other; export const f = 42;",
            "inline type imports",
        ),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", main),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{main}");
        assert!(output.stdout.is_empty(), "{main}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(message),
            "{main}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn native_uri_codecs_preserve_utf16_and_caught_uri_errors_without_runtime_bridge() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            type Label = string;
            type MaybeText = undefined | Label;
            export function component(s: string): string { return encodeURIComponent(s); }
            export function uri(s: string): string { return encodeURI(s); }
            export function componentRead(s: string): string { return decodeURIComponent(s); }
             export function maybe(s: string): MaybeText {
                try { return decodeURIComponent(s); }
                catch { return undefined; }
            }
            export function forward(s: string): Label | undefined { return maybe(s); }
            export function fallback(s: string): string { return forward(s) ?? 'missing'; }
            function decodeURI(s: string): string { return s + '?'; }
            export function local(s: string): string { return decodeURI(s); }
        "#,
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(component(u("é/a +💡")).unwrap(),u("%C3%A9%2Fa%20%2B%F0%9F%92%A1"));
            assert_eq!(uri(u("https://example.test/q=a b#é")).unwrap(),u("https://example.test/q=a%20b#%C3%A9"));
            assert_eq!(component_read(u("%3F%3F%25%2F")).unwrap(),u("??%/"));
            assert_eq!(component_read(vec![0xd800]).unwrap(),vec![0xd800]);
            assert!(component(vec![0xd800]).is_err());
            assert!(component_read(u("%ED%A0%80")).is_err());
            assert_eq!(maybe(u("%C3%A9")),Some(u("é")));
            assert_eq!(forward(u("")),Some(u("")));
            assert_eq!(maybe(u("x%G0")),None);
            assert_eq!(fallback(u("%G0")),u("missing"));
            assert_eq!(fallback(u("")),u(""));
            assert_eq!(local(u("local")),u("local?"));
        }
    "#);
    run_rust_probe(&fixture, &generated);

    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            "export function raw(value: string): string { return decodeURI(value); }",
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    run_rust_probe(
        &fixture,
        &(String::from_utf8(output.stdout).unwrap()
            + r#"
        fn main() {
            let input = "%3F%2F%3a%68".encode_utf16().collect();
            assert_eq!(raw(input).unwrap(), "%3F%2F%3ah".encode_utf16().collect::<Vec<_>>());
        }
    "#),
    );
}

#[test]
fn native_uri_and_optional_returns_reject_coercion_unsupported_unions_and_shadowing() {
    for source in [
        "export function invalid(): string { return encodeURI(42); }",
        "export function invalid(s: string): string { return decodeURIComponent(); }",
        "export function invalid(s: string): string { return decodeURIComponent(s, s); }",
        "export function invalid(s: string): string { return encodeURI?.(s); }",
        "export function invalid(decodeURI: string): string { return decodeURI(decodeURI); }",
        "export function invalid(s: string): string { const v = decodeURI(s); const decodeURI = 'local'; return v; }",
        "export function invalid(): string | undefined { if (true) return undefined; const undefined = 'local'; return undefined; }",
        "export function invalid(): string { return undefined; }",
        "export function invalid(): string | undefined { return 123; }",
        "export function invalid(): number | null | undefined { return undefined; }",
        "export function invalid(): string | null { return null; }",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
    }
}

#[test]
fn native_checked_failure_callbacks_forward_errors_and_never_construct_a_value() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            type Label = string;
            type Failure = (kind: Label, message: string) => never;
            function step(t: string, fail: Failure): string {
                if (t === '') fail('empty', t + 'required');
                return t;
            }
            export function read(t: string, fail: Failure): string {
                try { return decodeURIComponent(step(t, fail)); }
                catch { return fail('replace', 'not readable'); }
            }
            export function plain(t: string, fail: Failure): string {
                return step(t, fail);
            }
            export function countOrStop(ok: boolean, stop: (digit: number, flag: boolean) => never): number {
                if (!ok) return stop(2, false);
                return 11;
            }
            export function end(stop: () => never): string { stop(); }
            export function optional(stop: () => never): string | undefined {
                try { return stop(); } catch { return undefined; }
            }
        "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            let mut calls = Vec::new();
            let mut fail = |kind: Vec<u16>, message: Vec<u16>| {
                calls.push((kind, message));
                Err(__tsr_error::Error::new("TypeError", u("from callback")))
            };
            assert_eq!(read(u("a%20b"), &mut fail).unwrap(),u("a b"));
            assert_eq!(plain(u("text"), &mut fail).unwrap(),u("text"));
            assert!(plain(u(""), &mut fail).is_err());
            assert!(read(u("bad%z"), &mut fail).is_err());
            assert!(read(u(""), &mut fail).is_err());
            assert_eq!(calls, vec![(u("empty"),u("required")),(u("replace"),u("not readable")),
                (u("empty"),u("required")),(u("replace"),u("not readable"))]);
            let mut stop = |digit: f64, flag: bool| {
                assert_eq!(digit,2.0);
                assert!(!flag);
                Err(__tsr_error::Error::new("RangeError",u("stopped")))
            };
            assert_eq!(count_or_stop(true,&mut stop).unwrap(),11.0);
            assert!(count_or_stop(false,&mut stop).is_err());
            let mut leave = || Err(__tsr_error::Error::new("Error",u("leave")));
            assert!(end(&mut leave).is_err());
            assert_eq!(optional(&mut leave),None);
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_failure_callback_contract_survives_reexports() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        ("main.ts", "export { process as guard } from './helper.js';"),
        (
            "helper.ts",
            "type Stop = (input: string) => never; export function process(s: string, stop: Stop): string { if (s === '') return stop(s); return s; }",
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    run_rust_probe(
        &fixture,
        &(String::from_utf8(output.stdout).unwrap()
            + r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            let mut seen = 0;
            let mut stop = |arg: Vec<u16>| {
                assert!(arg.is_empty());
                seen+=1;
                Err(__tsr_error::Error::new("Error",u("failed")))
            };
            assert_eq!(guard(u("ok"),&mut stop).unwrap(),u("ok"));
            assert!(guard(u(""),&mut stop).is_err());
            assert_eq!(seen,1);
        }
    "#),
    );
}

#[test]
fn native_failure_callbacks_reject_unmodeled_signatures_and_argument_forms() {
    for source in [
        "export function invalid(fail: (s: string) => string): string { return fail('x'); }",
        "export function invalid(fail: <T>(x: T) => never): string { return fail('x'); }",
        "export function invalid(fail: (s?: string) => never): string { return fail('x'); }",
        "export function invalid(fail: (...s: string[]) => never): string { return fail('x'); }",
        "export function invalid(fail: (x: string) => never): string { return fail(42); }",
        "export function invalid(fail: (x: string) => never): string { return fail(); }",
        "export function invalid(fail: (x: string) => never): string { return fail?.('x'); }",
        "export function invalid(fail: (x: string) => never): string { const assigned = fail('x'); return 'x'; }",
        "function request(f: (x: string) => never): string { return f('x'); } export function invalid(fn: (x: number) => never): string { return request(fn); }",
        "function request(f: (x: string) => never): string { return f('x'); } export function invalid(): string { return request('not callable'); }",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
    }
}

#[test]
fn native_type_only_default_imports_erase_modules_and_keep_value_checks() {
    let declarations = "export default interface Options { scale: number }";
    let main = "import type Options from './other.js'; export const count = 42;";
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        ("other.ts", declarations),
        ("main.ts", main),
    ]);
    let result = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    run_rust_probe(
        &fixture,
        &(String::from_utf8(result.stdout).unwrap() + "fn main() { assert_eq!(COUNT, 42.0); }"),
    );

    for (source, error) in [
        (
            "import type X from './missing.js'; export const answer = 42;",
            "cannot resolve",
        ),
        (
            "import type X from './other.js'; export function answer(): number { return X; }",
            "not a scalar value",
        ),
        (
            "import type X from './other.js'; export { X };",
            "type-only bindings cannot be exported as values",
        ),
        (
            "import type Uint8Array from './other.js'; export const answer = 42;",
            "shadows a native scalar type",
        ),
        (
            "import X from './other.js'; export const answer = 42;",
            "only named imports are supported",
        ),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("other.ts", declarations),
            ("main.ts", source),
        ]);
        let result = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!result.status.success(), "{source}");
        assert!(
            String::from_utf8_lossy(&result.stderr).contains(error),
            "{source}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert!(result.stdout.is_empty(), "{source}");
    }
}

#[test]
fn native_module_interfaces_are_erased_without_value_bindings() {
    let dependency = r#"
        interface DecoderBase {
            run(kind: 'text', callback: (value: string) => void): void;
            run(kind: 'bytes', callback: (value: Uint8Array) => void): void;
        }
        export interface Decoder<T> extends DecoderBase { context?: T; }
        export const limit = 3;
    "#;
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        ("other.ts", dependency),
        (
            "main.ts",
            "import { limit } from './other.js'; export const count = limit * 14;",
        ),
    ]);
    let result = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let rust = String::from_utf8(result.stdout).unwrap();
    assert!(!rust.contains("Decoder"));
    run_rust_probe(&fixture, &(rust + "fn main() { assert_eq!(COUNT, 42.0); }"));

    for (main, error) in [
        (
            "import { Decoder } from './other.js'; export const count = 42;",
            "dependency does not export Decoder",
        ),
        (
            "interface Local { count: number } export function value(): number { return Local; }",
            "not a scalar value",
        ),
        (
            "interface Local { count: number } export { Local };",
            "cannot be exported as values",
        ),
        (
            "interface Local { count?: Array<number> } export function value(input: Local): number { return 0; }",
            "native record fields must be",
        ),
        (
            "interface Uint8Array { value: number } export const count = 42;",
            "shadows a native scalar type",
        ),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("other.ts", dependency),
            ("main.ts", main),
        ]);
        let result = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!result.status.success(), "{main}");
        assert!(result.stdout.is_empty(), "{main}");
        assert!(
            String::from_utf8_lossy(&result.stderr).contains(error),
            "{main}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn native_projects_one_defaulted_boolean_object_option() {
    let dependency = r#"
        export function choose(n: number, { flip = true }: { flip?: boolean } = {}): number {
            return flip ? -n : n;
        }
    "#;
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["main.ts"],"compilerOptions":{"strict":true}}"#,
        ),
        ("flags.ts", dependency),
        (
            "main.ts",
            r#"
            import { choose } from './flags.js';
            export { choose as apply };
            export function check(n: number): number {
                return choose(n) + choose(n, {}) + choose(n, { flip: false }) +
                    choose(n, { flip: n < 0 });
            }
            export function shorthand(n: number, flip: boolean): number {
                return choose(n, { flip });
            }
        "#,
        ),
    ]);
    let result = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let rust = String::from_utf8(result.stdout).unwrap();
    run_rust_probe(
        &fixture,
        &(rust
            + r#"
        fn main() {
            assert_eq!(apply(5.0, None), -5.0);
            assert_eq!(apply(5.0, Some(false)), 5.0);
            assert_eq!(apply(5.0, Some(true)), -5.0);
            assert_eq!(check(-2.0), 4.0);
            assert_eq!(check(2.0), 0.0);
            assert_eq!(shorthand(5.0, false), 5.0);
            assert_eq!(shorthand(5.0, true), -5.0);
        }
    "#),
    );

    for (source, expected) in [
        (
            "export function run({ flip = false }: { flip: boolean } = {}): boolean { return flip; }",
            "optional boolean property",
        ),
        (
            "export function run({ flip = false }: { flip?: boolean; extra?: boolean } = {}): boolean { return flip; }",
            "one optional boolean property",
        ),
        (
            "export function run({ flip = false }: { flip?: boolean } = { flip: true }): boolean { return flip; }",
            "empty object default",
        ),
        (
            "export function run({ flip = false }: { flip?: boolean } = {}): boolean { return flip; } export function misuse(): boolean { return run({ flip: 1 }); }",
            "must be boolean",
        ),
        (
            "export function run({ flag = false }: { flag?: boolean } = {}): boolean { return flag; } export function misuse(flag: number): boolean { return run({ flag }); }",
            "must be boolean",
        ),
        (
            "export function run({ flag = false }: { flag?: boolean } = {}): boolean { return flag; } export function misuse(alias: boolean): boolean { return run({ alias }); }",
            "matching boolean property",
        ),
        (
            "export function run({ flip = false }: { flip?: boolean } = {}): boolean { return flip; } export function misuse(): boolean { return run({ other: true }); }",
            "matching boolean property",
        ),
    ] {
        let fixture = Fixture::create(&[
            (
                "tsconfig.json",
                r#"{"files":["main.ts"],"compilerOptions":{"strict":true}}"#,
            ),
            ("main.ts", source),
        ]);
        let result = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!result.status.success(), "{source}");
        assert!(result.stdout.is_empty(), "{source}");
        assert!(
            String::from_utf8_lossy(&result.stderr).contains(expected),
            "{source}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn native_compares_typed_strings_by_utf16_code_units() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["main.ts"],"compilerOptions":{"strict":true}}"#,
        ),
        (
            "word.ts",
            r#"export const marker: string = "\uD83D\uDE42"; export function echo(text: string): string { return text; }"#,
        ),
        (
            "main.ts",
            r#"
            import { marker, echo } from './word.js';
            export function equal(a: string, b: string): boolean { return a === b; }
            export function different(a: string, b: string): boolean { return a !== b; }
            export function sameMarker(a: string): boolean { return a === marker && echo(a) !== "\uFFFD"; }
            export function escapedPair(): boolean { return "🙂" === "\uD83D\uDE42"; }
        "#,
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let rust = String::from_utf8(output.stdout).unwrap();
    run_rust_probe(
        &fixture,
        &(rust
            + r#"
        fn main() {
            assert!(equal(vec![], vec![]));
            assert!(!different(vec![0, 65], vec![0, 65]));
            assert!(different(vec![0, 65], vec![65]));
            assert!(equal(vec![0xd800], vec![0xd800]));
            assert!(!equal(vec![0xd800], vec![0xd801]));
            assert!(!equal(vec![0xd800], vec![0xfffd]));
            assert!(different(vec![0xe9], vec![0x65, 0x301]));
            assert!(same_marker(vec![0xd83d, 0xde42]));
            assert!(!same_marker(vec![0xd83d]));
            assert!(escaped_pair());
        }
    "#),
    );
}

#[test]
fn scalar_semantic_failures_do_not_create_or_overwrite_rust_output() {
    let cases = [
        (
            "unbound named export",
            "export { missing };",
            "",
            "no scalar binding named missing",
        ),
        (
            "duplicate named export",
            "export const count = 3; export { count };",
            "",
            "duplicate",
        ),
        (
            "missing named re-export",
            "export { missing as published } from './other.js';",
            "export const n = 3;",
            "dependency does not export missing",
        ),
        (
            "duplicate forwarded name",
            "export { n } from './other.js'; export const n = 4;",
            "export const n = 3;",
            "duplicate",
        ),
        (
            "forwarders do not introduce a local binding",
            "export { n } from './other.js'; export const result = n;",
            "export const n = 3;",
            "module constant binding is not initialized",
        ),
        (
            "value side effects cannot hide behind a forwarding clause",
            "export { n } from './other.js';",
            "export const n = 3; console.log(n);",
            "only explicit scalar const and function declarations",
        ),
        (
            "value re-export cycle",
            "export { n } from './other.js';",
            "export { n } from './main.js';",
            "cyclic value module imports",
        ),
        (
            "namespace re-export",
            "export * as space from './other.js';",
            "export const n = 3;",
            "only named scalar runtime re-exports are supported",
        ),
        (
            "ambiguous star re-export",
            "export * from './other.js'; export * from './third.js';",
            "export const n = 3;",
            "ambiguous wildcard export n",
        ),
        (
            "type-only named export",
            "const n = 3; export { type n };",
            "",
            "only named scalar runtime exports",
        ),
        (
            "string constant lacks supported escape",
            r#"export const key = "\x41";"#,
            "",
            "only fixed-width Unicode string escapes",
        ),
        (
            "string annotation mismatch",
            r#"export const key: number = "abc";"#,
            "",
            "constant annotation does not match",
        ),
        (
            "mixed string coercion",
            r#"export const key = "abc" + 3;"#,
            "",
            "module arithmetic requires numeric operands",
        ),
        (
            "wrong math arity",
            "export function wrong(): number { return Math.sqrt(); }",
            "",
            "one numeric argument",
        ),
        (
            "wrong math type",
            "export function wrong(): number { return Math.min(true, 2); }",
            "",
            "must be numeric",
        ),
        (
            "shadowed math",
            "export function wrong(Math: number): number { return Math.floor(2); }",
            "",
            "unshadowed Math",
        ),
        (
            "optional math",
            "export function wrong(): number { return Math?.floor(2); }",
            "",
            "unshadowed Math",
        ),
        (
            "unsupported math",
            "export function wrong(): number { return Math.random(); }",
            "",
            "unsupported native Math",
        ),
        (
            "local const self-reference",
            "export function wrong(): number { const n = n; return n; }",
            "",
            "unknown scalar binding",
        ),
        (
            "local const shadows builtin",
            "export function wrong(): number { const n = Math.floor(2); const Math = 1; return n; }",
            "",
            "shadowing bindings",
        ),
        (
            "local const annotation mismatch",
            "export function wrong(): number { const n: boolean = 2; return 1; }",
            "",
            "local const annotation",
        ),
        (
            "forward module reference",
            "export const a = b / 2; const b = 8;",
            "",
            "binding is not initialized",
        ),
        (
            "self module reference",
            "export const a = a / 2;",
            "",
            "binding is not initialized",
        ),
        (
            "nonfinite module arithmetic",
            "export const a = 1 / 0;",
            "",
            "must remain finite",
        ),
        (
            "arithmetic rejects coercion",
            "export const a = true * 3;",
            "",
            "requires numeric operands",
        ),
        (
            "module calls stay unsupported",
            "export const a = f(3); function f(x: number): number { return x; }",
            "",
            "pure arithmetic",
        ),
        (
            "wrong module annotation",
            "export const a: boolean = 8 / 2;",
            "",
            "annotation does not match",
        ),
        (
            "untyped arrow",
            "export const a = (x: number) => x + 2;",
            "",
            "missing supported return_type",
        ),
        (
            "legacy numeric syntax",
            "export const invalid = 012;",
            "",
            "legacy leading-zero numeric syntax",
        ),
        (
            "type mismatch",
            "export function wrong(a: boolean): number { return a; }",
            "",
            "return expression does not match",
        ),
        (
            "JS coercion",
            "export function wrong(a: boolean): number { return a + 2; }",
            "",
            "mismatched scalar operands",
        ),
        (
            "loose string equality stays outside the boundary",
            "export function wrong(a: string, b: string): boolean { return a == b; }",
            "",
            "mismatched scalar operands",
        ),
        (
            "typed-array identity is not string equality",
            "export function wrong(a: Uint8Array, b: Uint8Array): boolean { return a === b; }",
            "",
            "mismatched scalar operands",
        ),
        (
            "wrong arity",
            "import { scale } from './other.js'; export function wrong(): number { return scale(); }",
            "export function scale(a: number): number { return a; }",
            "argument count",
        ),
        (
            "wrong argument type",
            "import { scale } from './other.js'; export function wrong(): number { return scale(false); }",
            "export function scale(a: number): number { return a; }",
            "argument type",
        ),
        (
            "missing export",
            "import { scale } from './other.js'; export function wrong(): number { return scale(1); }",
            "function scale(a: number): number { return a; }",
            "does not export scale",
        ),
        (
            "unsupported dependency side effect",
            "import { scale } from './other.js'; export function wrong(): number { return scale(1); }",
            "export function scale(a: number): number { return a; } warmup();",
            "at module scope",
        ),
        (
            "cyclic value import",
            "import { scale } from './other.js'; export function wrong(): number { return scale(1); }",
            "import { wrong } from './main.js'; export function scale(a: number): number { return a + wrong(); }",
            "cyclic value",
        ),
        (
            "unhandled syntax",
            "export function wrong(a: number): number { let n: number = 1; return n + a; }",
            "",
            "only scalar const declarations",
        ),
        (
            "unsupported async",
            "export async function wrong(a: number): Promise<number> { return a; }",
            "",
            "async",
        ),
    ];
    for (label, main, other, diagnostic) in cases {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", main),
            ("other.ts", other),
            ("third.ts", "export const n = 4;"),
            ("kept.rs", "existing output"),
        ]);
        let mut graph = fixture.command("tsconfig.json");
        graph.args(["--entry", "main.ts", "--output", "missing.rs"]);
        let result = graph.output().unwrap();
        assert_eq!(result.status.code(), Some(2), "{label}");
        let diagnostic_text = String::from_utf8_lossy(&result.stderr);
        assert!(
            diagnostic_text.contains(diagnostic),
            "{label}: {diagnostic_text}"
        );
        assert!(result.stdout.is_empty(), "{label}");
        assert!(!fixture.0.join("missing.rs").exists(), "{label}");
        let result = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts", "--output", "kept.rs"])
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(2), "{label}");
        assert_eq!(
            fs::read_to_string(fixture.0.join("kept.rs")).unwrap(),
            "existing output",
            "{label}"
        );
    }
}

#[test]
fn native_text_decoders_are_private_static_bindings() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            const UTF8 = new TextDecoder('utf-8', {ignoreBOM: true});
            const LE = new TextDecoder('utf-16le', {fatal: false});
            const BE = new TextDecoder('utf-16be');
            const DEFAULT = new TextDecoder();
            export function decode8(bytes: Uint8Array): string { return UTF8.decode(bytes); }
            export const decodeLe = (bytes: Uint8Array): string => LE.decode(bytes);
            export function decodeBe(bytes: Uint8Array): string { return BE.decode(bytes); }
            export function decodeDefault(bytes: Uint8Array): string { return DEFAULT.decode(bytes); }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            assert_eq!(decode8(&[0xef, 0xbb, 0xbf, 0x61, 0xff]), [0xfeff, 0x61, 0xfffd]);
            assert_eq!(decode_le(&[0xff, 0xfe, 0x3d, 0xd8, 0x00, 0xde]), [0xd83d, 0xde00]);
            assert_eq!(decode_be(&[0xfe, 0xff, 0xd8, 0x3d, 0x00]), [0xfffd]);
            assert_eq!(decode_be(&[0, 0x61]), [0x61]);
            assert_eq!(decode_default(&[0xef, 0xbb, 0xbf, 0x61, 0xff]), [0x61, 0xfffd]);
            assert_eq!(decode_default(&[0xf0, 0x9f, 0x98, 0x80]), [0xd83d, 0xde00]);
            assert!(decode_default(&[]).is_empty());
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

fn run_rust_probe(fixture: &Fixture, generated: &str) {
    let source = fixture.0.join("generated.rs");
    let executable = fixture
        .0
        .join(if cfg!(windows) { "smoke.exe" } else { "smoke" });
    fs::write(&source, generated).unwrap();
    let compile = Command::new("rustc")
        .args(["--edition=2024", "-Dwarnings"])
        .arg(source)
        .arg("-o")
        .arg(&executable)
        .output()
        .unwrap();
    assert!(
        compile.status.success(),
        "{}",
        String::from_utf8_lossy(&compile.stderr)
    );
    assert!(Command::new(executable).status().unwrap().success());
}

#[test]
fn native_decoder_rejects_unmodelled_initialization_and_calls() {
    let cases = [
        (
            "export const DEC = new TextDecoder('utf-8');",
            "must be private",
        ),
        (
            "const DEC = new TextDecoder('utf-8', {ignoreBOM: Boolean(1)});",
            "literal booleans",
        ),
        (
            "const DEC = new TextDecoder('utf-8', {...opts});",
            "literal properties",
        ),
        (
            "const DEC = new TextDecoder('utf-8', {ignoreBOM: true, ignoreBOM: false});",
            "duplicate",
        ),
        (
            "const DEC = new TextDecoder('utf-8'); const TextDecoder = true;",
            "unshadowed global",
        ),
        (
            "const DEC = new TextDecoder('windows-1252');",
            "unsupported native",
        ),
        (
            "const DEC = new TextDecoder('utf-8'); export function parse(bytes: Uint8Array): string { return DEC.decode(bytes, {stream: true}); }",
            "expected a single supported syntax item",
        ),
        (
            "const DEC = new TextDecoder('utf-8'); export function parse(bytes: Uint8Array): string { return DEC?.decode(bytes); }",
            "direct .decode",
        ),
        (
            "const DEC = new TextDecoder('utf-8'); export function parse(bytes: Uint8Array): string { return DEC; }",
            "outside the scalar",
        ),
    ];
    for (source, diagnostic) in cases {
        let source = format!("{source}\nexport const alive = true;");
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", &source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts", "--output", "missing.rs"])
            .output()
            .unwrap();
        let error = String::from_utf8_lossy(&output.stderr);
        assert_eq!(output.status.code(), Some(2), "{source}: {error}");
        assert!(error.contains(diagnostic), "{source}: {error}");
        assert!(!fixture.0.join("missing.rs").exists());
    }
}

#[test]
fn native_byte_patterns_and_guarded_returns_preserve_missing_bytes() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            const SIGNATURE = 0XFE;
            export function inspect(bytes: Uint8Array, index: number): number {
                const [first, second,] = bytes;
                if (first === SIGNATURE && second === 0b101) { return 0o17; }
                if (first !== second) return bytes[index] ?? 0xF_F;
                return 0;
            }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    assert!(generated.contains(".first().copied()"));
    assert!(generated.contains(".get(1).copied()"));
    generated.push_str(
        r#"
        fn main() {
            assert_eq!(inspect(&[0xfe, 5], 9.0), 15.0);
            assert_eq!(inspect(&[], 0.0), 0.0);
            assert_eq!(inspect(&[0], 0.0), 0.0);
            assert_eq!(inspect(&[4, 5], 1.0), 5.0);
            assert_eq!(inspect(&[4], -0.0), 4.0);
            for index in [-1.0, 1.0, 0.5, f64::NAN, f64::INFINITY] {
                assert_eq!(inspect(&[4], index), 255.0);
            }
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_byte_patterns_fail_closed_for_nonprimitive_operations() {
    let cases = [
        (
            "const [, second] = bytes; return second ?? 0;",
            "consecutive simple",
        ),
        (
            "const [first, ...tail] = bytes; return first ?? 0;",
            "consecutive simple",
        ),
        (
            "const [first = 42] = bytes; return first ?? 0;",
            "consecutive simple",
        ),
        ("const [first] = [42]; return first;", "unsupported native"),
        ("const [bytes] = bytes; return bytes ?? 0;", "shadowing"),
        (
            "if (bytes[0] === 1) { const n = 1; return n; } return n;",
            "unknown scalar binding",
        ),
        (
            "if (bytes[0] === 1) return 1; else return 2; return 0;",
            "no else",
        ),
        ("if (bytes[0]) return 1; return 0;", "boolean condition"),
        ("return bytes[true] ?? 0;", "numeric index"),
        ("return bytes[0] + 1;", "mismatched scalar operands"),
        (
            "return 0x20000000000001;",
            "exceeds the exact integer range",
        ),
        ("return 0x2n;", "invalid or excessive radix"),
    ];
    for (body, diagnostic) in cases {
        let source = format!("export function read(bytes: Uint8Array): number {{ {body} }}");
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", &source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts", "--output", "missing.rs"])
            .output()
            .unwrap();
        let error = String::from_utf8_lossy(&output.stderr);
        assert_eq!(output.status.code(), Some(2), "{source}: {error}");
        assert!(error.contains(diagnostic), "{source}: {error}");
        assert!(!fixture.0.join("missing.rs").exists());
    }
}

#[test]
fn fatal_decode_propagates_through_native_modules_without_making_replacement_fallible() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"compilerOptions":{"moduleResolution":"Bundler"},"files":["main.ts"]}"#,
        ),
        (
            "main.ts",
            r#"
            import { read, replace } from './decode.js';
            export function inspect(bytes: Uint8Array, strict: boolean): string {
                if (strict) return read(bytes);
                return replace(bytes);
            }
            export function transitive(bytes: Uint8Array): string { return inspect(bytes, true); }
            export function relaxed(bytes: Uint8Array): string { return replace(bytes); }
        "#,
        ),
        (
            "decode.ts",
            r#"
            const STRICT = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
            const REPLACE = new TextDecoder('utf-8');
            export function read(bytes: Uint8Array): string { return STRICT.decode(bytes); }
            export function replace(bytes: Uint8Array): string { return REPLACE.decode(bytes); }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            assert_eq!(inspect(&[0xef, 0xbb, 0xbf, b'X'], true).unwrap(), [0xfeff, 0x58]);
            assert_eq!(inspect(&[0xef, 0xbb, 0xbf, b'X'], false).unwrap(), [0x58]);
            assert!(inspect(&[0xff], true).is_err());
            assert_eq!(inspect(&[0xff], false).unwrap(), [0xfffd]);
            assert!(transitive(&[0xff]).is_err());
            assert_eq!(transitive(&[b'X']).unwrap(), [0x58]);
            assert_eq!(relaxed(&[0xff]), [0xfffd]);
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_relative_byte_index_distinguishes_bracket_indexing() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function relative(bytes: Uint8Array, index: number): number {
                return bytes.at(index) ?? -1;
            }
            export function absolute(bytes: Uint8Array, index: number): number {
                return bytes[index] ?? -1;
            }
            export function nested(bytes: Uint8Array, offset: number, index: number): boolean {
                return bytes.subarray(offset).at(index) === 255;
            }
            "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            let bytes = &[7, 0, 31, 255];
            for (index, expected) in [
                (-5.0, -1.0), (-4.0, 7.0), (-3.3, 0.0), (-1.9, 255.0),
                (-0.5, 7.0), (-0.0, 7.0), (0.9, 7.0), (1.9, 0.0), (3.0, 255.0),
                (4.0, -1.0), (f64::NAN, 7.0), (f64::INFINITY, -1.0),
                (f64::NEG_INFINITY, -1.0), (f64::MAX, -1.0), (-f64::MAX, -1.0)
            ] {
                assert_eq!(relative(bytes, index), expected);
                assert_eq!(relative(&[], index), -1.0);
            }
            for index in [-1.0, 0.9, f64::NAN, f64::INFINITY] {
                assert_eq!(absolute(bytes, index), -1.0);
            }
            assert!(nested(bytes, 2.0, -1.0));
            assert!(!nested(bytes, 2.0, -3.0));
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_relative_byte_index_rejects_unmodeled_coercion_and_dispatch() {
    for input in [
        "bytes.at(true)",
        "bytes.at('1')",
        "bytes.at()",
        "bytes.at(0, 1)",
        "bytes.at?.(0)",
        "bytes?.at(0)",
        "bytes['at'](0)",
    ] {
        let source =
            format!("export function get(bytes: Uint8Array): number {{ return {input} ?? 0; }}");
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", &source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "unexpected support for {input}");
        assert!(output.stdout.is_empty(), "partial output for {input}");
    }
}

#[test]
fn native_byte_windows_and_dataview_reads_match_javascript_semantics() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            import { unsigned } from './num.js';
            const DECODE = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
            export function window(bytes: Uint8Array, start: number, end: number): string {
                const inner = bytes.subarray(start, end);
                return DECODE.decode(inner.subarray());
            }
            export function default_end(bytes: Uint8Array, start: number): string {
                return DECODE.decode(bytes.subarray(start));
            }
            export function read(bytes: Uint8Array, start: number, end: number, offset: number, little: boolean): number {
                const part = bytes.subarray(start, end);
                const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
                return unsigned(view, offset, little);
            }
            export function signed(view: DataView, offset: number, little: boolean): number {
                return view.getInt32(offset, little) + view.getInt16(offset, little) + view.getInt8(offset);
            }
            export function big_endian(view: DataView, offset: number): number {
                return view.getUint16(offset) + view.getUint8(offset);
            }
            export function mixed(view: DataView, bytes: Uint8Array): string {
                return DECODE.decode(bytes.subarray(view.getUint8(0)));
            }
            "#,
        ),
        (
            "num.ts",
            "export function unsigned(view: DataView, offset: number, little: boolean): number { return view.getUint32(offset, little); }",
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            let data = b"ABCDE";
            assert_eq!(window(data, -4.7, -1.1).unwrap(), [66, 67, 68]);
            assert_eq!(window(data, f64::NAN, f64::INFINITY).unwrap(), [65, 66, 67, 68, 69]);
            assert!(window(data, 4.0, 1.0).unwrap().is_empty());
            assert!(window(data, f64::INFINITY, f64::INFINITY).unwrap().is_empty());
            assert_eq!(default_end(data, f64::NEG_INFINITY).unwrap(), [65, 66, 67, 68, 69]);
            assert_eq!(default_end(&[0xff, 0xef, 0xbb, 0xbf, b'A'], 1.0).unwrap(), [0xfeff, 65]);
            assert!(default_end(&[0xff, b'A'], 0.0).is_err());

            let backing = [0xaa, 0x10, 0x20, 0x30, 0xf0, 0xbb];
            assert_eq!(read(&backing, 1.0, -1.0, f64::NAN, true).unwrap(), 0xf0302010_u32 as f64);
            assert_eq!(read(&backing, 1.0, -1.0, -0.5, false).unwrap(), 0x102030f0_u32 as f64);
            assert!(read(&backing, 1.0, -1.0, 1.0, true).is_err());
            assert!(read(&backing, 1.0, -1.0, -1.0, true).is_err());
            assert!(read(&backing, 1.0, -1.0, f64::INFINITY, true).is_err());
            let signed_bytes = &[0xf0, 0xff, 0xff, 0xff];
            assert_eq!(signed(signed_bytes, 0.0, true).unwrap(), -48.0);
            assert_eq!(big_endian(&[0x10, 0x20], 0.0).unwrap(), 4_144.0);
            assert_eq!(mixed(&[1], b"AB").unwrap(), [66]);
            assert!(matches!(mixed(&[], b"AB"), Err(__tsr_data_view::ReadError::DataViewRange)));
            assert!(matches!(mixed(&[0], &[0xff]), Err(__tsr_data_view::ReadError::MalformedText)));
        }
        "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_dataview_float_reads_preserve_window_endian_and_ieee_values() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function readF32(view: DataView, offset: number, little: boolean): number {
                return view.getFloat32(offset, little);
            }
            export function readF64(view: DataView, offset: number, little: boolean): number {
                return view.getFloat64(offset, little);
            }
            export function fromWindow(bytes: Uint8Array, offset: number): number {
                const part = bytes.subarray(1, -1);
                const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
                return view.getFloat32(offset);
            }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(r#"
        fn main() {
            let bytes = [0xaa,0x80,0,0,0,0x3f,0xc0,0,0,0x7f,0xc0,0,1,0xff,0xf0,0,0,0,0,0,0,0xbb];
            let view = &bytes[1..21];
            assert_eq!(from_window(&bytes, 0.0).unwrap().to_bits(), (-0.0_f64).to_bits());
            assert_eq!(from_window(&bytes, 4.0).unwrap(), 1.5);
            assert!(read_f32(view, 8.0, false).unwrap().is_nan());
            assert_eq!(read_f64(view, 12.0, false).unwrap(), f64::NEG_INFINITY);
            assert_eq!(read_f32(view, 0.0, true).unwrap(), f64::from(f32::from_bits(128)));
            assert_eq!(read_f32(view, f64::NAN, false).unwrap().to_bits(), (-0.0_f64).to_bits());
            assert_eq!(read_f32(view, -0.75, false).unwrap().to_bits(), (-0.0_f64).to_bits());
            for offset in [-1.0, 13.0, f64::INFINITY, 9_007_199_254_740_992.0] {
                assert!(matches!(read_f64(view, offset, false), Err(__tsr_data_view::ReadError::DataViewRange)));
            }
            assert!(from_window(&bytes, 17.0).is_err());
            assert_eq!(read_f64(&1.5_f64.to_le_bytes(),0.0,true).unwrap(),1.5);
        }
    "#);
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_byte_views_reject_unsupported_ownership_writes_and_constructors() {
    let cases = [
        (
            "export function read(a: Uint8Array): Uint8Array { return a.subarray(1); }",
            "explicit ownership semantics",
        ),
        (
            "export function read(a: Uint8Array): number { const v = new DataView(a.buffer); return v.getUint8(0); }",
            "exact Uint8Array byte window",
        ),
        (
            "export function read(a: Uint8Array, b: Uint8Array): number { const v = new DataView(a.buffer, b.byteOffset, a.byteLength); return v.getUint8(0); }",
            "same Uint8Array",
        ),
        (
            "export function read(v: DataView): number { return v.setUint16(0, 2); }",
            "only direct calls to unshadowed Math intrinsics",
        ),
        (
            "export function read(v: DataView): number { return v.getUint16(0, 1); }",
            "numeric offset and boolean endianness",
        ),
        (
            "export function read(v: DataView): number { return v.getUint8(0, true); }",
            "requires an offset",
        ),
        (
            "export function read(DataView: number, a: Uint8Array): number { const v = new DataView(a.buffer, a.byteOffset, a.byteLength); return v.getUint8(0); }",
            "unshadowed DataView",
        ),
        (
            "export function read(a: Uint8Array): number { const v = a.subarray(true); return v[0] ?? 0; }",
            "subarray bounds must be numeric",
        ),
    ];
    for (source, diagnostic) in cases {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts", "--output", "failed.rs"])
            .output()
            .unwrap();
        let error = String::from_utf8_lossy(&output.stderr);
        assert_eq!(output.status.code(), Some(2), "{source}: {error}");
        assert!(error.contains(diagnostic), "{source}: {error}");
        assert!(!fixture.0.join("failed.rs").exists());
    }
}

#[test]
fn native_nested_control_flow_preserves_counter_and_block_bindings() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function pick(bytes: Uint8Array, needle: number): number {
                let i = bytes.length;
                while (i > 0) {
                    --i;
                    const unused = i;
                    if (bytes[i] === needle && i >= 1) {
                        const previous = i - 1;
                        if (bytes[previous] === 0x40) return i;
                    }
                }
                return -1;
            }
            "#,
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            assert_eq!(pick(&[], 50.0), -1.0);
            assert_eq!(pick(&[50], 50.0), -1.0);
            assert_eq!(pick(&[0x40, 50, 0x40, 50], 50.0), 3.0);
            assert_eq!(pick(&[0x40, 50, 0, 50], 50.0), 1.0);
            assert_eq!(pick(&[0x40, 50], f64::NAN), -1.0);
        }
        "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_counter_boundary_rejects_nonlocal_non_numeric_or_value_updates() {
    let cases = [
        (
            "const i = 2; while (i > 0) { i--; } return i;",
            "mutable numeric local",
        ),
        (
            "let i = true; while (i) { i--; } return 0;",
            "numeric counters",
        ),
        (
            "let i = 2; while (i > 0) { const x = i--; } return i;",
            "unsupported native scalar expression",
        ),
        (
            "let i = 2; while (i) { i--; } return i;",
            "boolean condition",
        ),
        (
            "let i = 2; while (i > 0) { i = 0; } return i;",
            "standalone numeric counter updates",
        ),
        (
            "let i = 2; while (i > 0) { const i = 0; return i; } return i;",
            "shadowing",
        ),
        (
            "while (false) { let i = 2; i--; } return i;",
            "unknown scalar binding",
        ),
    ];
    for (body, diagnostic) in cases {
        let source = format!("export function run(): number {{ {body} }}");
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", &source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts", "--output", "failed.rs"])
            .output()
            .unwrap();
        let error = String::from_utf8_lossy(&output.stderr);
        assert_eq!(output.status.code(), Some(2), "{source}: {error}");
        assert!(error.contains(diagnostic), "{source}: {error}");
        assert!(!fixture.0.join("failed.rs").exists());
    }
}

#[test]
fn native_utf16_operations_lower_with_scoped_break_and_text_accumulation() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function replaceAndMeasure(input: string, anchor: number): string {
                let i = 0;
                while (i < input.length) {
                    if (input.charCodeAt(i) === anchor) break;
                    i += 1;
                }
                let out = input.slice(0, i);
                while (i < input.length) {
                    const code = input.charCodeAt(i);
                    out += code === anchor ? String.fromCharCode(code + 0x10001) : input.charAt(i);
                    i += 1;
                }
                return out;
            }
            export function units(input: string): number { return input.length; }
            export function at(input: string, index: number): number { return input.charCodeAt(index); }
            export function window(input: string): string { return input.slice(-2); }
        "#,
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(r#"
        fn main() {
            let data = vec![0xd834, 0xdd1e, 0x41, 0xd800, 0x41];
            assert_eq!(replaceAndMeasure(data.clone(), 65.0), vec![0xd834, 0xdd1e, 0x42, 0xd800, 0x42]);
            assert_eq!(replaceAndMeasure(data.clone(), 33.0), data);
            assert_eq!(units(data.clone()), 5.0);
            assert_eq!(at(data.clone(), 1.9), 0xdd1e as f64);
            assert!(at(data.clone(), -1.0).is_nan());
            assert!(at(data.clone(), f64::INFINITY).is_nan());
            assert_eq!(window(data), vec![0xd800, 0x41]);
        }
    "#);
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_utf16_shortcut_rejects_shadowing_and_unsupported_control_flow() {
    let cases = [
        (
            "export function f(String: number): string { return String.fromCharCode(1); }",
            "unshadowed String",
        ),
        (
            "export function f(s: string): string { return s.charAt(1, 2); }",
            "bounded numeric arguments",
        ),
        (
            "export function f(s: string): string { return s.slice(false); }",
            "must be numeric",
        ),
        (
            "export function f(s: string): string { let t = s; t++; return t; }",
            "mutable numeric local",
        ),
        (
            "export function f(s: string): string { let t = s; t += 1; return t; }",
            "unsupported scalar compound assignment",
        ),
        (
            "export function f(s: string): string { break; return s; }",
            "unsupported native scalar statement",
        ),
        (
            "export function f(s: string): string { outer: while (true) { break outer; } return s; }",
            "unsupported native scalar statement",
        ),
    ];
    for (source, expected) in cases {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(expected),
            "{source}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn native_utf16_search_preserves_positions_empty_needles_and_surrogates() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function start(s: string, needle: string, pos: number): boolean { return s.startsWith(needle, pos); }
            export function end(s: string, needle: string, pos: number): boolean { return s.endsWith(needle, pos); }
            export function contains(s: string, needle: string): boolean { return s.includes(needle); }
            export function index(s: string, needle: string, pos: number): number { return s.indexOf(needle, pos); }
            export function dropSlash(s: string): string { return s.startsWith('/') ? s.slice(1) : s; }
            export function trailingDot(s: string): boolean { return s.endsWith('.'); }
            "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            let s = vec![0x41, 0xd834, 0xdd1e, 0x41, 0xd800, 0x41];
            assert!(start(s.clone(), vec![0xd834, 0xdd1e], 1.9));
            assert!(start(s.clone(), vec![0x41], f64::NEG_INFINITY));
            assert!(!start(s.clone(), vec![0x41], f64::INFINITY));
            assert!(end(s.clone(), vec![0xdd1e], 3.9));
            assert!(!end(s.clone(), vec![0x41], f64::NAN));
            assert!(contains(s.clone(), vec![0xd800]));
            assert_eq!(index(s.clone(), vec![0xdd1e], 0.0), 2.0);
            assert_eq!(index(s.clone(), vec![0x41], 1.0), 3.0);
            assert_eq!(index(s.clone(), vec![0x41], 4.0), 5.0);
            assert_eq!(index(s.clone(), vec![0x41], f64::INFINITY), -1.0);
            assert_eq!(index(s.clone(), vec![], f64::INFINITY), 6.0);
            assert_eq!(index(s.clone(), vec![], f64::NAN), 0.0);
            assert!(end(s.clone(), vec![], -2.0));
            assert!(contains(vec![], vec![]));
            let repeated = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(index(repeated("ababababac"), repeated("ababac"), 0.0), 4.0);
            assert_eq!(index(repeated("ababa"), repeated("ababa"), 1.0), -1.0);
            for name in ["/word/document.xml", "/[Content_Types].xml", "word/a𝄞.xml", "/"] {
                let units = |s: &str| s.encode_utf16().collect::<Vec<_>>();
                assert_eq!(dropSlash(units(name)), units(name.strip_prefix('/').unwrap_or(name)));
            }
            assert!(!trailingDot("word/document.xml".encode_utf16().collect()));
            assert!(trailingDot("plain.".encode_utf16().collect()));
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_string_search_rejects_unsupported_coercion_and_optional_calls() {
    for source in [
        "export function f(s: string): boolean { return s.includes(1); }",
        "export function f(s: string): boolean { return s.startsWith('a', true); }",
        "export function f(s: string): number { return s.indexOf(); }",
        "export function f(s: string): boolean { return s.endsWith?.('a'); }",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
    }
}

#[test]
fn native_utf16_split_rejoin_keeps_boundary_empty_pieces_and_code_units() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function rewrite(s: string, separator: string, joiner: string): string {
                return s.split(separator).join(joiner);
            }
            export function defaultJoin(s: string): string {
                return s.split("/").join();
            }
            "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    assert!(!generated.contains("fn index_of("));
    generated.push_str(
        r#"
        fn main() {
            let units = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(rewrite(units("/a//b/"), units("/"), units("|")), units("|a||b|"));
            assert_eq!(rewrite(units("ababa"), units("aba"), units("-")), units("-ba"));
            assert_eq!(rewrite(units("abc"), units("z"), units("$&")), units("abc"));
            assert_eq!(rewrite(units("abc"), units("b"), units("$&")), units("a$&c"));
            assert_eq!(rewrite(vec![], vec![], units("-")), vec![]);
            assert_eq!(rewrite(vec![], units("x"), units("-")), vec![]);
            assert_eq!(rewrite(vec![0xd834, 0xdd1e, 0xd800], vec![], vec![45]), vec![0xd834, 45, 0xdd1e, 45, 0xd800]);
            assert_eq!(rewrite(vec![0xd834, 0xdd1e], vec![0xdd1e], vec![]), vec![0xd834]);
            assert_eq!(defaultJoin(units("a//b")), units("a,,b"));
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_split_arrays_and_scoped_replacement_blocks_are_checked_without_node() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function regions(text: string): string[] { return text.split(/[\t\n]/u); }
            export function units(text: string): string[] { return text.split(''); }
            export function joined(parts: string[]): string { return parts.join(); }
            export function separated(text: string): string { return text.split(/[:]/u).join('|'); }
            export function wrap(s: string, prefix: string): string {
                const mark = prefix + ':';
                return s.replace(/(?:%[a-f0-9]{2})+/gi, encoded => {
                    const parts: string[] = encoded.slice(1).split('%');
                    if (parts.length === 1) return encoded;
                    return mark + parts.join('/');
                });
            }
        "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(regions(u("\ta\n\nb\t")), vec![u(""), u("a"), u(""), u("b"), u("")]);
            assert_eq!(regions(u("")), vec![u("")]);
            assert_eq!(units(vec![0xd83d, 0xde42, 0xd800]), vec![vec![0xd83d], vec![0xde42], vec![0xd800]]);
            assert!(units(u("")).is_empty());
            assert_eq!(joined(&[u("a"),u("b")]), u("a,b"));
            assert_eq!(separated(u(":a::b:")), u("|a||b|"));
            assert_eq!(wrap(u("%ab %01%02x%cd%ef"), u("p")),u("%ab p:01/02xp:cd/ef"));
        }
    "#);
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_catches_checked_decode_errors_in_functions_and_replacement_callbacks() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            const decoder = new TextDecoder('utf-8', {fatal: true});
            export function recover(bytes: Uint8Array, fallback: string): string {
                try {
                    const result = decoder.decode(bytes);
                    const ignored = !false;
                    return result;
                } catch {
                    const result = fallback + '!';
                    return result;
                }
            }
            function decode(bytes: Uint8Array): string { return decoder.decode(bytes); }
            export function viaCall(bytes: Uint8Array): string {
                try { return decode(bytes); } catch { return 'error'; }
            }
            export function decodeChunks(text: string, radix: number): string {
                return text.replace(/[0-9A-Fa-f]+(?:%[0-9A-Fa-f]+)*/g, chunk => {
                    const bytes: Uint8Array = Uint8Array.from(chunk.split('%'),
                        (octet: string): number => Number.parseInt(octet, radix));
                    try { return decoder.decode(bytes); } catch { return chunk; }
                });
            }
            export function recoverFromMap(s: string, bytes: Uint8Array): number {
                try {
                    const mapped = Uint8Array.from(s.split(','), item => decoder.decode(bytes).length + item.length);
                    return mapped[0] ?? 0;
                } catch { return -1; }
            }
            function renderWords(s: string): string {
                if (!s.includes(':')) return s;
                return s.replace(/:[0-9A-Fa-f]{2}(?:,[0-9A-Fa-f]{2})*/g, group => {
                    const fields = group.slice(1).split(',');
                    try {
                        return decoder.decode(Uint8Array.from(fields, (hex) => Number.parseInt(hex, 16)));
                    } catch { return group; }
                });
            }
            function prefix(s: string): string { return s.startsWith('!') ? s.slice(1) : s; }
            function suffix(s: string): string { return s.endsWith('!') ? s.slice(0, -1) : s; }
            export function label(s: string): string { return suffix(renderWords(prefix(s))); }
            export function asOctet(s: string): number {
                const octets = Uint8Array.from(s.split(','), hex => Number.parseInt(hex));
                return (octets[0] ?? -1) + 256 * octets.length;
            }
        "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(recover(&[0xef,0xbb,0xbf,0xf0,0x9f,0x92,0xa1],u("bad")),u("💡"));
            assert_eq!(recover(&[0xff],u("bad")),u("bad!"));
            assert_eq!(recover(&[],u("bad")),u(""));
            assert_eq!(via_call(&[0xff]),u("error"));
            assert_eq!(via_call(b"unmodified"),u("unmodified"));
            assert_eq!(decode_chunks(u("f0%9f%92%a1 / ff"),16.0),u("💡 / ff"));
            assert_eq!(decode_chunks(u("41%42"),16.0),u("AB"));
            assert_eq!(decode_chunks(u("41"),10.0),u(")"));
            assert_eq!(as_octet(u("-1,256")),767.0);
            assert_eq!(as_octet(u("0x1ff")),511.0);
            assert_eq!(as_octet(u("what")),256.0);
            assert_eq!(recover_from_map(u("x,yy"),b"ok"),3.0);
            assert_eq!(recover_from_map(u("x,yy"),&[0xff]),-1.0);
            assert_eq!(label(u("!:F0,9F,92,A1 !:ff!")),u("💡 !:ff"));
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_recovery_and_byte_mapping_reject_unchecked_effects_and_shapes() {
    for source in [
        "export function f(): string { try { return 'ok'; } catch (error) { return 'fail'; } }",
        "export function f(): string { try { return 'ok'; } finally {} }",
        "export function f(): string { try { return 'ok'; } catch {} }",
        "export function f(): string { try { const privateName = 'ok'; return 'ok'; } catch { return privateName; } }",
        "export function f(): number { return Number.parseInt('123', true); }",
        "export function f(): number { return Number.parseInt?.('123'); }",
        "export function f(Number: string): number { return Number.parseInt('123'); }",
        "export function f(s: string): number { return Uint8Array.from(s.split(','), Number.parseInt).length; }",
        "export function f(s: string): number { return Uint8Array.from(s.split(','), (a, i) => i).length; }",
        "export function f(s: string): number { return Uint8Array.from(s.split(','), a => a).length; }",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
    }
}

#[test]
fn native_match_all_and_every_preserve_utf16_capture_iteration_and_short_circuiting() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            const decoder = new TextDecoder('utf-8', {fatal: true});
            export function repeatParts(s: string): string {
                let result = '';
                for (const [whole, tail] of s.matchAll(/([a-z])+/gi)) {
                    result += whole + ':' + tail! + ';';
                }
                return result;
            }
            export function withHoles(s: string): string {
                let result = '';
                for (const [, , second, ] of s.matchAll(/(\w):(\w)/g)) {
                    result += second;
                }
                return result;
            }
            export function zeroWidthCount(s: string): number {
                let count = 0;
                for (const [empty] of s.matchAll(/()/gu)) {
                    if (empty.length === 0) count++;
                }
                return count;
            }
            export function allowed(parts: string[], bad: Uint8Array): boolean {
                try {
                    return parts.every(part => part !== '?' && (part === 'safe' || decoder.decode(bad) === part));
                } catch { return true; }
            }
        "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(repeat_parts(u("aB 12c éD")).unwrap(),u("aB:B;c:c;D:D;"));
            assert_eq!(repeat_parts(u("💡/")).unwrap(),u(""));
            assert_eq!(with_holes(u("A:Z B:c 💡:b")).unwrap(),u("Zc"));
            assert_eq!(zero_width_count(vec![0xd83d,0xde42,0xd800]).unwrap(),3.0);
            assert_eq!(zero_width_count(u("")).unwrap(),1.0);
            assert!(!allowed(&[u("?"),u("would throw")],&[0xff]));
            assert!(allowed(&[u("would throw")],&[0xff]));
            assert!(allowed(&[],&[0xff]));
            assert!(allowed(&[u("safe"),u("match")],b"match"));
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_match_all_and_every_reject_unproven_callbacks_and_captures() {
    for source in [
        "export function f(s: string): string { for (const [, x] of s.matchAll(/(x)?/g)) { return x!; } return ''; }",
        "export function f(s: string): string { for (const [, x] of s.matchAll(/(x)|y/g)) { return x; } return ''; }",
        "export function f(s: string): string { for (const [, x] of s.matchAll(/x/g)) { return x; } return ''; }",
        "export function f(s: string): string { for (const [x] of s.matchAll(/x/u)) { return x; } return ''; }",
        "export function f(s: string): string { for (const [x] of s.matchAll?.(/x/g)) { return x; } return ''; }",
        "export function f(s: string): string { for (const [x = 'backup'] of s.matchAll(/x/g)) { return x; } return ''; }",
        "export function f(s: string): string { for (let [x] of s.matchAll(/x/g)) { return x; } return ''; }",
        "export function f(s: string): string { for (const [x] in s.matchAll(/x/g)) { return x; } return ''; }",
        "export function f(s: string): string { for (const [...row] of s.matchAll(/x/g)) { return row.join(','); } return ''; }",
        "export function f(parts: string[]): boolean { return parts.every((part, index) => index > 0); }",
        "export function f(parts: string[]): boolean { return parts.every(part => part); }",
        "export function f(parts: string[]): boolean { return parts.every?.(part => part === 'x'); }",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
    }
}

#[test]
fn native_text_templates_and_limited_splits_keep_utf16_and_missing_element_semantics() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            type Words = string;
            export function signature(label: Words, id: number, enabled: boolean): Words {
                return `📄:${label}:${id}:${enabled}`;
            }
            export function first(s: string, limit: number): string {
                return s.split(/[|;]/u, limit)[0] ?? 'missing';
            }
            export function element(parts: Words[], index: number): string {
                return parts[index] ?? 'missing';
            }
            export function limited(s: string, limit: number): string {
                return s.split('/', limit).join('!');
            }
        "#,
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            let mut expected = u("📄:");
            expected.push(0xd800);
            expected.extend(u(":0:true"));
            assert_eq!(signature(vec![0xd800], -0.0, true),expected);
            assert_eq!(signature(u("ok"), 1e21, false),u("📄:ok:1e+21:false"));
            assert_eq!(signature(u("x"), f64::NAN, false),u("📄:x:NaN:false"));
            assert_eq!(first(u("|q"),1.0),u(""));
            assert_eq!(first(u("a;b"),0.0),u("missing"));
            assert_eq!(first(u("a;b"),-1.0),u("a"));
            assert_eq!(element(&[u("x")],-1.0),u("missing"));
            assert_eq!(element(&[u("x")],0.5),u("missing"));
            assert_eq!(element(&[vec![0xd800]],0.0),vec![0xd800]);
            assert_eq!(limited(u("a/b/c"),2.0),u("a!b"));
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_split_rejoin_rejects_bad_limits_optional_methods_and_unchecked_coercion() {
    for source in [
        "export function f(s: string): string { return s.split(1).join('/'); }",
        "export function f(s: string): string { return s.split('/').join(false); }",
        "export function f(s: string): string { return s.split('/', true).join('/'); }",
        "export function f(s: string): string { return s.split('/').join('/', '-'); }",
        "export function f(s: string): string { return s.split?.('/').join('/'); }",
        "export function f(s: string): string { return s.split('/').join?.('/'); }",
        "export function f(s: string): string { return s.split(/(x)?/).join('/'); }",
        "export function f(s: string): string[] { return s.split(3); }",
        "export function f(s: string): string[] { return s.split?.('/'); }",
        "export function f(s: string): string[] { return s.split(); }",
        "export function f(s: string): string[] { return s.split('/', true); }",
        "export function f(s: string): string { return s.split('/'); }",
        "export function f(s: string): string { return s.replace(/x/, m => { const a = m; }); }",
        "export function f(s: string): string { return s.replace(/x/, m => { const a = m; return 3; }); }",
        "export function f(s: string): string { return s.replace(/x/, m => { const s = m; return s; }); }",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
    }
}

#[test]
fn project_globs_are_normalized_to_the_workspace_not_each_config() {
    let fixture = Fixture::create(&[
        (
            "packages/base/base.json",
            r#"{"exclude":["../../examples/hidden/**","./local/skip.ts"]}"#,
        ),
        (
            "packages/app/tsconfig.json",
            r#"{"extends":"../base/base.json","include":["../../examples/demo-*/src/**/*.ts","../../examples/hidden","../base/local","../bridge/src/index.ts","./src","./notes..draft.ts","../../missing/**/*.ts"]}"#,
        ),
        ("packages/app/notes..draft.ts", "export const x = 1;"),
        ("packages/app/src/main.ts", "export const x = 1;"),
        ("packages/app/src/skip.ts", "export const x = 1;"),
        ("packages/base/local/safe.ts", "export const x = 1;"),
        ("packages/base/local/skip.ts", "export const x = 1;"),
        ("packages/bridge/src/index.ts", "export const x = 1;"),
        ("packages/bridge/src/other.ts", "export const x = 1;"),
        ("examples/demo-basic/src/main.ts", "export const x = 1;"),
        (
            "examples/demo-basic/src/nested/use.ts",
            "export const x = 1;",
        ),
        ("examples/hidden/private.ts", "export const x = 1;"),
        ("examples/demo-basic/inert.ts", "export const x = 1;"),
        (
            "examples/demo-basic/src/node_modules/hidden.ts",
            "export const x = 1;",
        ),
        ("other.ts", "export const x = 1;"),
        (
            "fixtures/tsconfig.json",
            r#"{"extends":"../packages/base/base.json","include":["*.ts"]}"#,
        ),
        ("fixtures/only.ts", "export const x = 1;"),
    ]);
    let (report, _) = fixture.graph("packages/app/tsconfig.json", 0);
    assert_eq!(
        report["projects"][0]["roots"],
        serde_json::json!([
            "examples/demo-basic/src/main.ts",
            "examples/demo-basic/src/nested/use.ts",
            "packages/app/notes..draft.ts",
            "packages/app/src/main.ts",
            "packages/app/src/skip.ts",
            "packages/base/local/safe.ts",
            "packages/bridge/src/index.ts"
        ])
    );
    let (report, _) = fixture.graph("fixtures/tsconfig.json", 0);
    assert_eq!(
        report["projects"][0]["roots"],
        serde_json::json!(["fixtures/only.ts"])
    );
}

#[test]
fn a_project_glob_cannot_walk_above_the_workspace() {
    let fixture = Fixture::create(&[
        (
            "app/tsconfig.json",
            r#"{"include":["../../other/**/*.ts","./main.ts"]}"#,
        ),
        ("app/main.ts", "export const x = 1;"),
    ]);
    let (report, _) = fixture.graph("app/tsconfig.json", 1);
    assert!(
        report["diagnostics"][0]["message"]
            .as_str()
            .unwrap()
            .contains("glob escapes --root")
    );
    assert_eq!(report["sources"], serde_json::json!([]));
}

#[test]
fn discovers_variance_parameters_without_erasing_type_links_or_runtime_imports() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["catalog.ts","types.d.ts"]}"#),
        (
            "catalog.ts",
            r#"export interface Catalog<out T, in /* retained */ out Config = unknown> {
  readonly value: T;
  readonly detail: import("./shape.js").Shape<Config>;
}
export class Box<out T> { readonly value!: T; }
export type Adapter<in Request, out Reply = unknown> = { call: (input: Request) => Reply };
export interface Names<out, output, input> { readonly value: out }
export async function load() { return import("./runtime.js"); }"#,
        ),
        (
            "types.d.ts",
            r#"import { Shape } from "./shape.js";
export interface Record<out Output = unknown, in Input extends Shape<unknown> = never> {
  produce: () => Output;
  consume: (input: Input) => void;
}"#,
        ),
        (
            "shape.ts",
            "export interface Shape<T> { readonly value: T }",
        ),
        ("runtime.ts", "export const value = 7;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 0);
    let inline = edge(&report, "catalog.ts", "./shape.js");
    assert_eq!(inline["kind"], "type");
    assert_eq!(inline["line"], 3);
    assert_eq!(inline["to"], "shape.ts");
    assert_eq!(edge(&report, "types.d.ts", "./shape.js")["kind"], "type");
    assert_eq!(
        edge(&report, "catalog.ts", "./runtime.js")["kind"],
        "dynamic"
    );
    assert_eq!(edge(&report, "catalog.ts", "./runtime.js")["line"], 8);
}

#[test]
fn variance_recovery_does_not_hide_bad_parameter_lists_or_runtime_grammar() {
    for (source, line) in [
        ("export interface Bad<out in T> {}", 1),
        ("export interface Bad<out out T> {}", 1),
        ("export declare function bad<out T>(x: T): T;", 1),
        ("export interface Good<out T> {}\nconst broken = ;", 2),
        ("export interface Bad<in Direct> {\n  value: ;\n}", 2),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["index.ts"]}"#),
            ("index.ts", source),
        ]);
        let (report, _) = fixture.graph("tsconfig.json", 1);
        let diagnostic = report["diagnostics"][0]["message"].as_str().unwrap();
        assert!(
            diagnostic.contains(&format!("syntax at {line}:")),
            "{source}: {diagnostic}"
        );
    }
}

#[test]
fn discovery_variance_recovery_does_not_enable_unmodeled_rust_generics() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["index.ts"]}"#),
        (
            "index.ts",
            "interface Value<out T> { readonly value: T }\nexport function pick(x: Value<number>): number { return x.value }",
        ),
    ]);
    let output_path = fixture.0.join("generated.rs");
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "index.ts", "--output"])
        .arg(&output_path)
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(!output_path.exists());
}

#[test]
fn legacy_browser_metadata_does_not_redirect_type_dependencies() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler","customConditions":["browser"]}}"#,
        ),
        (
            "entry.ts",
            "import type { Plain } from 'plain';\nexport type { Dual } from 'dual/features/item';\nexport type Values = Plain;\n",
        ),
        (
            "node_modules/plain/package.json",
            r#"{"types":"./types/index.d.ts","main":"./index.ts","browser":"./browser.ts"}"#,
        ),
        (
            "node_modules/plain/types/index.d.ts",
            "export interface Plain { value: number }",
        ),
        ("node_modules/plain/browser.ts", "export const bogus = 5;"),
        (
            "node_modules/dual/package.json",
            r#"{"exports":{"./features/*":{"types":"./declarations/*.d.mts","browser":"./runtime/*.browser.mjs","import":"./runtime/*.mjs"}},"browser":{"./runtime/item.mjs":"./unrelated.ts"}}"#,
        ),
        (
            "node_modules/dual/declarations/item.d.mts",
            "export type Dual = number;",
        ),
        ("node_modules/dual/unrelated.ts", "export const bogus = 9;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 0);
    assert_eq!(
        edge(&report, "entry.ts", "plain")["to"],
        "node_modules/plain/types/index.d.ts"
    );
    assert_eq!(
        edge(&report, "entry.ts", "dual/features/item")["to"],
        "node_modules/dual/declarations/item.d.mts"
    );
    assert_eq!(report["sources"].as_array().unwrap().len(), 3);
}

#[test]
fn legacy_browser_mapping_still_blocks_runtime_without_hiding_type_links() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"NodeNext"}}"#,
        ),
        ("package.json", r#"{"type":"module"}"#),
        (
            "entry.ts",
            "import type { Info } from 'library';\nimport { scalar } from 'library';\nexport const value: number = scalar;\n",
        ),
        (
            "node_modules/library/package.json",
            r#"{"exports":{"types":"./types.d.mts","import":"./runtime.mjs"},"browser":{"./runtime.mjs":"./browser.mjs"}}"#,
        ),
        (
            "node_modules/library/types.d.mts",
            "export interface Info { count: number }",
        ),
        (
            "node_modules/library/runtime.mts",
            "export const scalar = 4;",
        ),
        (
            "node_modules/library/browser.mts",
            "export const scalar = 5;",
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let edges = report["dependencies"].as_array().unwrap();
    assert_eq!(edges.len(), 2);
    assert_eq!(edges[0]["kind"], "type");
    assert_eq!(edges[0]["to"], "node_modules/library/types.d.mts");
    assert_eq!(edges[1]["kind"], "import");
    assert_eq!(
        edges[1]["diagnostic"],
        "legacy browser package remapping is not supported"
    );
    assert!(edges[1]["to"].is_null());
    assert!(report.get("legacyBrowserPlatform").is_none());

    let output = fixture
        .command("tsconfig.json")
        .args(["--legacy-browser-platform", "node"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{:?}", output);
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    let edges = report["dependencies"].as_array().unwrap();
    assert_eq!(edges[0]["to"], "node_modules/library/types.d.mts");
    assert_eq!(edges[1]["to"], "node_modules/library/runtime.mts");
    assert_eq!(report["legacyBrowserPlatform"], "node");
}

#[test]
fn node_free_type_imports_use_legacy_typings_and_installed_package_declarations() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["types.ts","runtime.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "types.ts",
            r#"import type { Key } from "legacy"; import type { Kind } from "precedence"; import type { Plan } from "engine/plan"; import type { Gauge } from "@supply/probe"; import type { Secret } from "engine/hidden";"#,
        ),
        (
            "runtime.ts",
            r#"import "engine/plan"; import "@supply/probe";"#,
        ),
        (
            "node_modules/legacy/package.json",
            r#"{"typings":"./custom.d.ts","main":"./index.js"}"#,
        ),
        (
            "node_modules/legacy/custom.d.ts",
            "export type Key = 'custom';",
        ),
        (
            "node_modules/legacy/index.d.ts",
            "export type Key = 'unselected directory index';",
        ),
        (
            "node_modules/precedence/package.json",
            r#"{"typings":"./legacy.d.ts","types":"./modern.d.ts"}"#,
        ),
        (
            "node_modules/precedence/legacy.d.ts",
            "export type Kind = 'legacy';",
        ),
        (
            "node_modules/precedence/modern.d.ts",
            "export type Kind = 'modern';",
        ),
        (
            "node_modules/engine/package.json",
            r#"{"exports":{"./plan":{"import":"./dist/plan.mjs"},"./hidden":null}}"#,
        ),
        (
            "node_modules/engine/dist/plan.mjs",
            "export const ready = true;",
        ),
        (
            "node_modules/@types/engine/package.json",
            r#"{"exports":{"./plan":{"types":"./plan.d.ts"},"./hidden":{"types":"./hidden.d.ts"}}}"#,
        ),
        (
            "node_modules/@types/engine/plan.d.ts",
            "export type Plan = 'survey';",
        ),
        (
            "node_modules/@types/engine/hidden.d.ts",
            "export type Secret = 'not public';",
        ),
        (
            "node_modules/@types/supply__probe/package.json",
            r#"{"types":"index.d.ts"}"#,
        ),
        (
            "node_modules/@types/supply__probe/index.d.ts",
            "export type Gauge = 'temperature';",
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    for (name, path) in [
        ("legacy", "node_modules/legacy/custom.d.ts"),
        ("precedence", "node_modules/precedence/legacy.d.ts"),
        ("engine/plan", "node_modules/@types/engine/plan.d.ts"),
        (
            "@supply/probe",
            "node_modules/@types/supply__probe/index.d.ts",
        ),
    ] {
        let resolved = edge(&report, "types.ts", name);
        assert_eq!(resolved["status"], "resolved", "{resolved}");
        assert_eq!(resolved["to"], path);
    }
    assert_eq!(
        edge(&report, "types.ts", "engine/hidden")["diagnostic"],
        "package subpath explicitly blocked by metadata"
    );
    for name in ["engine/plan", "@supply/probe"] {
        assert_eq!(edge(&report, "runtime.ts", name)["status"], "unresolved");
    }
}

#[test]
fn contextual_keywords_discover_dependencies_without_turning_modifiers_into_names() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"
import type { Shape } from './shape';
import { create, label } from './value';
export abstract class Base { abstract draw(): Shape; }
export class Derived extends Base { override draw(): Shape { return create(); } }
export function decide(): number {
    let abstract = create();
    const override: Record<string, number> = {};
    abstract = create();
    if (label) abstract.count = 2;
    override[label] = abstract.count;
    return override[label];
}
"#,
        ),
        (
            "shape.d.ts",
            r#"
import type { Count } from './count';
export interface Shape { abstract?: boolean; count: Count; }
"#,
        ),
        ("count.d.ts", "export type Count = number;"),
        (
            "value.ts",
            "export const label: string = 'abstract?:'; export function create() { return { count: 1 }; }",
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 0);
    assert!(report["diagnostics"].as_array().unwrap().is_empty());
    assert_eq!(edge(&report, "entry.ts", "./shape")["kind"], "type");
    assert_eq!(edge(&report, "entry.ts", "./value")["kind"], "import");
    assert_eq!(edge(&report, "shape.d.ts", "./count")["to"], "count.d.ts");
}

#[test]
fn contextual_keyword_recovery_still_reports_an_independent_syntax_error() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["entry.ts"]}"#),
        (
            "entry.ts",
            "export interface Shape { abstract?: boolean; }\nexport const broken: = ;\n",
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let diagnostics = report["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), 1);
    assert!(
        diagnostics[0]["message"]
            .as_str()
            .unwrap()
            .contains("at 2:"),
        "{diagnostics:?}"
    );
}

#[test]
fn discovery_keeps_dependencies_around_raw_nul_literal_content() {
    let entry = "import { value } from './value.js';\n\
        export const single = 'before\0after';\n\
        export const double = \"\0\";\n\
        export const message = `start\0${value}\0end`;\n\
        export { next } from './next.js';\n";
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts","view.tsx"],"compilerOptions":{"moduleResolution":"Bundler","jsx":"preserve"}}"#,
        ),
        ("entry.ts", entry),
        (
            "view.tsx",
            "import { value } from './value.js';\n\
            export const view = <main>{['\0', value].join('\0')}</main>;\n",
        ),
        ("value.ts", "export const value = 12;"),
        ("next.ts", "export const next = 34;"),
    ]);
    let (report, output) = fixture.graph("tsconfig.json", 0);
    assert_eq!(report["diagnostics"], serde_json::json!([]));
    assert_eq!(edge(&report, "entry.ts", "./value.js")["line"], 1);
    assert_eq!(edge(&report, "entry.ts", "./next.js")["line"], 5);
    assert_eq!(edge(&report, "view.tsx", "./value.js")["to"], "value.ts");
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, output.stdout);
}

#[test]
fn discovery_does_not_hide_nul_outside_literals_or_unterminated_literals() {
    for source in [
        "export const invalid = \0;\n",
        "export const invalid = 'after\0;\n",
        "export const invalid = '\\u12\0a';\n",
        "export const invalid = `before${\0}after`;\n",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["entry.ts"]}"#),
            ("entry.ts", source),
        ]);
        let (report, _) = fixture.graph("tsconfig.json", 1);
        assert_eq!(report["sources"][0]["status"], "syntax-error");
        assert_eq!(report["diagnostics"].as_array().unwrap().len(), 1);
    }
}

#[test]
fn raw_nul_discovery_does_not_change_module_specifiers() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        ("entry.ts", "export { value } from './v\0lue.js';"),
        ("v~lue.ts", "export const value = 12;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    assert_eq!(report["diagnostics"], serde_json::json!([]));
    let request = edge(&report, "entry.ts", "./v\0lue.js");
    assert_eq!(request["status"], "unresolved");
    assert!(request["to"].is_null());
}

#[test]
fn discovers_static_type_imports_in_zero_argument_generic_calls() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            "declare function load<T>(): T;\n\
             export const query = load<typeof import('./query.js')>();\n\
             export class Viewer { readonly result = load<import('./model.js').Result>(); }\n\
             export const deferred = async () => ({ ...(await load<typeof import('./query.js')>()) });\n\
             export const actual = import('./real.js');\n\
             export const compare = 't' < typeof import('./real.js');\n",
        ),
        ("query.d.ts", "export declare const ready: boolean;"),
        ("model.d.ts", "export interface Result { count: number }"),
        ("real.ts", "export const ready = true;"),
    ]);
    let (report, output) = fixture.graph("tsconfig.json", 0);
    let dependencies = report["dependencies"].as_array().unwrap();
    let signatures: Vec<_> = dependencies
        .iter()
        .map(|dep| (&dep["line"], &dep["specifier"], &dep["kind"], &dep["to"]))
        .collect();
    assert_eq!(
        signatures,
        [
            (
                &Value::from(2),
                &Value::from("./query.js"),
                &Value::from("type"),
                &Value::from("query.d.ts")
            ),
            (
                &Value::from(3),
                &Value::from("./model.js"),
                &Value::from("type"),
                &Value::from("model.d.ts")
            ),
            (
                &Value::from(4),
                &Value::from("./query.js"),
                &Value::from("type"),
                &Value::from("query.d.ts")
            ),
            (
                &Value::from(5),
                &Value::from("./real.js"),
                &Value::from("dynamic"),
                &Value::from("real.ts")
            ),
            (
                &Value::from(6),
                &Value::from("./real.js"),
                &Value::from("dynamic"),
                &Value::from("real.ts")
            ),
        ]
    );
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, output.stdout);
}

#[test]
fn refuses_malformed_nonliteral_or_attributed_generic_call_type_imports() {
    for source in [
        "const result = load<import('./model.js').Result |>();",
        "const result = load<typeof import(target)>();",
        "const result = load<import('./model.js', {}) .Result>();",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["entry.ts"]}"#),
            ("entry.ts", source),
            ("model.d.ts", "export interface Result { count: number }"),
        ]);
        let (report, _) = fixture.graph("tsconfig.json", 1);
        assert!(!report["diagnostics"].as_array().unwrap().is_empty());
        assert!(
            !report["dependencies"]
                .as_array()
                .unwrap()
                .iter()
                .any(|dep| dep["kind"] == "type" && dep["status"] == "resolved"),
            "{source}"
        );
    }
}

#[test]
fn discovers_type_imports_in_assertions_without_erasing_value_operands() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"const record = { count: 1 };
export const offered = record satisfies /* hint */ import('./model.js').Result;
export const entries = [record] as import('./array.js').Entry[];
export const shaped = ([record] satisfies import('./checked.js').Check[]);
export const pending = (import('./live.js') as unknown) as import('./opaque.js').Opaque;
export const runtime = typeof import('./live.js');
"#,
        ),
        ("model.d.ts", "export interface Result { count: number }"),
        ("array.d.ts", "export interface Entry { count: number }"),
        ("checked.d.ts", "export interface Check { count: number }"),
        ("opaque.d.ts", "export interface Opaque { ready: boolean }"),
        ("live.ts", "export const ready = true;"),
    ]);
    let (report, output) = fixture.graph("tsconfig.json", 0);
    let deps = report["dependencies"].as_array().unwrap();
    assert_eq!(deps.len(), 6);
    for (line, specifier, to) in [
        (2, "./model.js", "model.d.ts"),
        (3, "./array.js", "array.d.ts"),
        (4, "./checked.js", "checked.d.ts"),
        (5, "./opaque.js", "opaque.d.ts"),
    ] {
        let dep = edge(&report, "entry.ts", specifier);
        assert_eq!(dep["kind"], "type", "{specifier}");
        assert_eq!(dep["line"], line, "{specifier}");
        assert_eq!(dep["to"], to, "{specifier}");
    }
    let live: Vec<_> = deps
        .iter()
        .filter(|dep| dep["specifier"] == "./live.js")
        .collect();
    assert_eq!(live.len(), 2);
    assert_eq!(live[0]["line"], 5);
    assert_eq!(live[1]["line"], 6);
    assert!(
        live.iter()
            .all(|dep| dep["kind"] == "dynamic" && dep["to"] == "live.ts")
    );
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, output.stdout);
}

#[test]
fn explicit_resolution_and_nonliteral_assertion_imports_stay_blocked() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"const record = { count: 1 };
export const offered = record satisfies import('./model.js', { with: { 'resolution-mode': 'import' } }).Result;
export const nonliteral = record as import(target).Result;
"#,
        ),
        ("model.d.ts", "export interface Result { count: number }"),
        ("model.ts", "export interface Result { count: number }"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let imports = report["dependencies"].as_array().unwrap();
    assert_eq!(imports.len(), 2);
    assert!(imports.iter().all(|request| request["kind"] == "type"
        && request["status"] != "resolved"
        && request["specifier"].is_null()
        && request["to"].is_null()));
}

#[test]
fn graph_recovers_grouped_type_unions_without_changing_runtime_bitwise_imports() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"export interface Row {
  id: string;
  edges?: {
    first: (import("./traits-a.js").Left | undefined)[];
    last: (/* detail */ import("./traits-b.js").Right | null)[];
  };
}
export async function runtime() {
  return (((await import("./runtime.js")).bit | 4) >>> 0);
}
"#,
        ),
        ("traits-a.d.ts", "export interface Left { name: string }"),
        ("traits-b.d.ts", "export interface Right { name: string }"),
        ("runtime.ts", "export const bit = 1;"),
    ]);
    let (report, output) = fixture.graph("tsconfig.json", 0);
    let deps = report["dependencies"].as_array().unwrap();
    assert_eq!(deps.len(), 3);
    for (line, specifier, to, kind) in [
        (4, "./traits-a.js", "traits-a.d.ts", "type"),
        (5, "./traits-b.js", "traits-b.d.ts", "type"),
        (9, "./runtime.js", "runtime.ts", "dynamic"),
    ] {
        let dep = edge(&report, "entry.ts", specifier);
        assert_eq!(dep["line"], line, "{specifier}");
        assert_eq!(dep["to"], to, "{specifier}");
        assert_eq!(dep["kind"], kind, "{specifier}");
    }
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, output.stdout);
}

#[test]
fn graph_preserves_malformed_runtime_grouped_subscript() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"export const invalid = (import("./runtime.js").bit | 4)[];
"#,
        ),
        ("runtime.ts", "export const bit = 1;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    assert_eq!(edge(&report, "entry.ts", "./runtime.js")["kind"], "dynamic");
    assert!(
        report["sources"]
            .as_array()
            .unwrap()
            .iter()
            .any(|source| { source["path"] == "entry.ts" && source["status"] == "syntax-error" })
    );
}

#[test]
fn discovers_semicolon_free_generic_interface_overloads() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"export interface Lookup {
  <Eager extends boolean, Value = string>(
    enabled: Eager,
  ): (Eager extends true ? true : false) extends true
    ? Record<string, import("./value.js").Mode & Value>
    : Record<string, () => Promise<Value>>
  /** An overload without a semicolon on the previous signature. */
  <T>(enabled: T, extra: import("./options.js").Flags): Record<string, T>
  <K>(key: K): Record<string, import("./outcome.js").Reply>
}
export const runtime = import("./operation.js");
"#,
        ),
        ("value.d.ts", "export type Mode = string;"),
        ("options.d.ts", "export interface Flags { active: boolean }"),
        ("outcome.d.ts", "export interface Reply { count: number }"),
        ("operation.ts", "export const run = 4;"),
    ]);
    let (report, output) = fixture.graph("tsconfig.json", 0);
    assert_eq!(report["dependencies"].as_array().unwrap().len(), 4);
    for (specifier, kind, line) in [
        ("./value.js", "type", 5),
        ("./options.js", "type", 8),
        ("./outcome.js", "type", 9),
        ("./operation.js", "dynamic", 11),
    ] {
        let dependency = edge(&report, "entry.ts", specifier);
        assert_eq!(dependency["kind"], kind, "{specifier}");
        assert_eq!(dependency["line"], line, "{specifier}");
        assert_eq!(dependency["status"], "resolved", "{specifier}");
    }
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, output.stdout);
}

#[test]
fn overload_recovery_preserves_malformed_signatures_and_runtime_generics() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts","bad.d.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "bad.d.ts",
            r#"export interface Invalid {
  <T>(value: T): T extends boolean ? Record<string, T> : Record<string, () => Promise<T>>
  <U>(value:): U
}
"#,
        ),
        (
            "entry.ts",
            r#"function choose<T>(value: T): T { return value; }
export const retained = choose
  <Promise<unknown>>(import("./runtime.js"));
"#,
        ),
        ("runtime.ts", "export const loaded = true;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    assert_eq!(edge(&report, "entry.ts", "./runtime.js")["kind"], "dynamic");
    assert!(
        report["sources"]
            .as_array()
            .unwrap()
            .iter()
            .any(|source| { source["path"] == "bad.d.ts" && source["status"] == "syntax-error" })
    );
}

#[test]
fn graph_preserves_tagged_template_substitutions_with_raw_invalid_escapes() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.ts",
            r#"declare const tag: (parts: TemplateStringsArray, ...args: unknown[]) => number;
export const output = tag`α \u-nope import("./only-text.js")
${import("./first.js")} tail \xG8 ${import("./second.js")} \u{110000}`;
export const following = import("./third.js");
"#,
        ),
        ("first.ts", "export const n = 1;"),
        ("second.ts", "export const n = 2;"),
        ("third.ts", "export const n = 3;"),
    ]);
    let (report, output) = fixture.graph("tsconfig.json", 0);
    assert_eq!(report["dependencies"].as_array().unwrap().len(), 3);
    for (specifier, line) in [("./first.js", 3), ("./second.js", 3), ("./third.js", 4)] {
        let dependency = edge(&report, "entry.ts", specifier);
        assert_eq!(dependency["kind"], "dynamic", "{specifier}");
        assert_eq!(dependency["status"], "resolved", "{specifier}");
        assert_eq!(dependency["line"], line, "{specifier}");
    }
    assert_eq!(fixture.graph("tsconfig.json", 0).1.stdout, output.stdout);
}

#[test]
fn tagged_template_recovery_does_not_accept_bad_untagged_or_substitution_escapes() {
    for source in [
        r#"export const untagged = `\u-nope`;"#,
        r#"export const outside = "\xG8";"#,
        r#"export const inside = tag`okay ${"\u-nope"}`;"#,
        r#"export const optional = target?.tag.member`\xG8`;"#,
        r#"export const incomplete = tag`\u-nope;"#,
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["entry.ts"]}"#),
            ("entry.ts", source),
        ]);
        let (report, _) = fixture.graph("tsconfig.json", 1);
        assert!(
            report["sources"]
                .as_array()
                .unwrap()
                .iter()
                .any(|source| source["path"] == "entry.ts" && source["status"] == "syntax-error")
        );
    }
}

#[test]
fn tagged_template_recovery_leaves_independent_syntax_errors_visible() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["entry.ts"]}"#),
        (
            "entry.ts",
            r#"// A literal \u-comment is not a template segment.
export const original = (target?.tag)`\xZZ ${import("./step.js")}`;
export const wrong = `\u-nope`;
"#,
        ),
        ("step.ts", "export const n = 1;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    let dep = edge(&report, "entry.ts", "./step.js");
    assert_eq!(dep["kind"], "dynamic");
    assert_eq!(dep["status"], "resolved");
    assert_eq!(dep["line"], 2);
    let diagnostics = report["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0]["path"], "entry.ts");
    assert!(
        diagnostics[0]["message"]
            .as_str()
            .unwrap()
            .contains("at 3:")
    );
}

#[test]
fn declared_package_exports_do_not_hide_the_selected_runtime_artifact() {
    let fixture = Fixture::create(&[
        (
            "with-js.json",
            r#"{"files":["entry.mts","old.cts"],"compilerOptions":{"moduleResolution":"Bundler","allowJs":true}}"#,
        ),
        (
            "no-js.json",
            r#"{"files":["entry.mts","old.cts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "entry.mts",
            "import type { Shape } from 'dual/api'; export { answer } from 'dual/api';",
        ),
        (
            "old.cts",
            "import value = require('dual/api'); export = value;",
        ),
        (
            "node_modules/dual/package.json",
            r#"{"exports":{"./api":{"import":{"types":"./out.d.mts","default":"./out.mjs"},"require":{"types":"./out.d.cts","default":"./out.cjs"}}}}"#,
        ),
        ("node_modules/dual/out.mjs", "export const answer = 12;"),
        ("node_modules/dual/out.cjs", "module.exports = 21;"),
        (
            "node_modules/dual/out.d.mts",
            "export interface Shape { answer: number }; export declare const answer: number;",
        ),
        (
            "node_modules/dual/out.d.cts",
            "declare const answer: number; export = answer;",
        ),
    ]);
    let (report, output) = fixture.graph("with-js.json", 0);
    let edges = report["dependencies"].as_array().unwrap();
    assert!(
        edges
            .iter()
            .any(|edge| edge["kind"] == "type" && edge["to"] == "node_modules/dual/out.d.mts")
    );
    for target in ["node_modules/dual/out.mjs", "node_modules/dual/out.cjs"] {
        assert!(
            edges
                .iter()
                .any(|edge| edge["status"] == "resolved" && edge["to"] == target)
        );
    }
    assert_eq!(fixture.graph("with-js.json", 0).1.stdout, output.stdout);

    let (excluded, _) = fixture.graph("no-js.json", 1);
    let excluded_edges = excluded["dependencies"].as_array().unwrap();
    assert_eq!(
        excluded_edges
            .iter()
            .filter(|edge| edge["diagnostic"]
                == "package JavaScript implementation exists but allowJs is disabled")
            .count(),
        2
    );
    assert!(
        excluded_edges
            .iter()
            .any(|edge| edge["kind"] == "type" && edge["to"] == "node_modules/dual/out.d.mts")
    );
}

#[test]
fn types_versions_resolves_first_matching_declaration_and_keeps_runtime_artifacts() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["src/index.ts"],"compilerOptions":{"moduleResolution":"Bundler","allowJs":true}}"#,
        ),
        (
            "src/index.ts",
            r#"import type { Typing } from "pkg"; import type { Branch } from "pkg/sub"; import type { Tied } from "pkg/tie-long"; import { value } from "pkg"; import type { Api } from "exported"; export type Result = [Typing, Branch, Api, Tied]; export const data = value;"#,
        ),
        (
            "node_modules/pkg/package.json",
            r#"{"types":"./lib/legacy.d.ts","main":"./runtime.js","typesVersions":{"<=5.7":{"*":["old.d.ts"]},">=4.1":{"lib/legacy.d.ts":["missing.d.ts","modern.d.ts"],"tie-*":["first/*"],"tie-*long":["second/*"],"*":["wild/*"]},"*":{"*":["old.d.ts"]}}}"#,
        ),
        (
            "node_modules/pkg/lib/legacy.d.ts",
            "export type Typing = 1;",
        ),
        ("node_modules/pkg/old.d.ts", "export type Typing = 2;"),
        ("node_modules/pkg/modern.d.ts", "export type Typing = 3;"),
        ("node_modules/pkg/wild/sub.d.ts", "export type Branch = 4;"),
        ("node_modules/pkg/first/long.d.ts", "export type Tied = 8;"),
        (
            "node_modules/pkg/second/index.d.ts",
            "export type Tied = 9;",
        ),
        ("node_modules/pkg/runtime.js", "export const value = 5;"),
        (
            "node_modules/exported/package.json",
            r#"{"exports":{".":{"types":"./selected.d.ts"}},"typesVersions":{"*":{"*":["wrong.d.ts"]}}}"#,
        ),
        (
            "node_modules/exported/selected.d.ts",
            "export type Api = 6;",
        ),
        ("node_modules/exported/wrong.d.ts", "export type Api = 7;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 0);
    let edges = report["dependencies"].as_array().unwrap();
    for (specifier, destination) in [
        ("pkg", "node_modules/pkg/modern.d.ts"),
        ("pkg", "node_modules/pkg/runtime.js"),
        ("pkg/sub", "node_modules/pkg/wild/sub.d.ts"),
        ("pkg/tie-long", "node_modules/pkg/first/long.d.ts"),
        ("exported", "node_modules/exported/selected.d.ts"),
    ] {
        assert!(
            edges
                .iter()
                .any(|e| e["specifier"] == specifier && e["to"] == destination),
            "{destination}: {edges:?}"
        );
    }
}

#[test]
fn types_versions_no_matching_range_uses_types_and_blocks_missing_mapped_files() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["src/index.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "src/index.ts",
            r#"import type { Plain } from "plain"; import type { Lost } from "lost"; export type Result = [Plain, Lost];"#,
        ),
        (
            "node_modules/plain/package.json",
            r#"{"types":"index.d.ts","typesVersions":{"<=5.7":{"*":["old/*"]}}}"#,
        ),
        ("node_modules/plain/index.d.ts", "export type Plain = 1;"),
        (
            "node_modules/lost/package.json",
            r#"{"types":"index.d.ts","typesVersions":{"*":{"*":["missing/*"]},">=4.1":{"*":["index.d.ts"]}}}"#,
        ),
        ("node_modules/lost/index.d.ts", "export type Lost = 2;"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    assert_eq!(
        edge(&report, "src/index.ts", "plain")["to"],
        "node_modules/plain/index.d.ts"
    );
    assert_eq!(
        edge(&report, "src/index.ts", "lost")["status"],
        "unresolved"
    );
}

#[test]
fn dot_directory_imports_use_indexes_without_sibling_file_shadowing() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"compilerOptions":{"moduleResolution":"Bundler"},"files":["src/sub/entry.ts"]}"#,
        ),
        ("src.ts", "export const wrong = 1;"),
        ("src/sub.ts", "export const wrong = 1;"),
        ("src/index.ts", "export const parent = 1;"),
        ("src/sub/index.ts", "export const current = 1;"),
        (
            "src/sub/entry.ts",
            "import '.'; import '..'; import './'; import '../';",
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 0);
    for (specifier, target) in [
        (".", "src/sub/index.ts"),
        ("./", "src/sub/index.ts"),
        ("..", "src/index.ts"),
        ("../", "src/index.ts"),
    ] {
        assert_eq!(edge(&report, "src/sub/entry.ts", specifier)["to"], target);
    }
}

#[test]
fn dot_directory_imports_obey_node_esm_and_declaration_boundaries() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"compilerOptions":{"moduleResolution":"NodeNext"},"files":["src/entry.mts","src/entry.cts","lib/entry.cts"]}"#,
        ),
        ("src/index.ts", "export const current = 1;"),
        ("src/entry.mts", "import '.';"),
        ("src/entry.cts", "import '.';"),
        ("lib/index.d.ts", "export interface Value { label: string }"),
        (
            "lib/entry.cts",
            "import type {Value} from '.'; export type Result = Value;",
        ),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 1);
    assert_eq!(edge(&report, "src/entry.mts", ".")["status"], "unresolved");
    assert_eq!(edge(&report, "src/entry.cts", ".")["to"], "src/index.ts");
    assert_eq!(edge(&report, "lib/entry.cts", ".")["to"], "lib/index.d.ts");
}

#[test]
fn an_explicit_node_legacy_policy_is_independent_of_typescript_bundler_mode() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler","allowJs":true}}"#,
        ),
        ("entry.ts", "import 'dual';"),
        (
            "node_modules/dual/package.json",
            r#"{"main":"index.js","browser":"web.js"}"#,
        ),
        ("node_modules/dual/index.js", "export const version = 1;"),
        ("node_modules/dual/web.js", "export const version = 2;"),
    ]);
    let (default, _) = fixture.graph("tsconfig.json", 1);
    assert!(edge(&default, "entry.ts", "dual")["to"].is_null());

    let output = fixture
        .command("tsconfig.json")
        .args(["--legacy-browser-platform", "node"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{:?}", output);
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        edge(&report, "entry.ts", "dual")["to"],
        "node_modules/dual/index.js"
    );

    for args in [
        &["--legacy-browser-platform", "browser"][..],
        &["--legacy-browser-platform", "node", "--entry", "entry.ts"][..],
    ] {
        let output = fixture
            .command("tsconfig.json")
            .args(args)
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(2));
        assert!(output.stdout.is_empty());
    }
}

#[test]
fn explicitly_projects_only_selected_workspace_export_artifacts() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"compilerOptions":{"moduleResolution":"Bundler"},"files":["entry.ts"]}"#,
        ),
        (
            "entry.ts",
            r#"import { a } from "local"; import { b } from "local/tools/b"; import cjs = require("local"); import type { T } from "local"; import { c } from "local/missing"; import { d } from "local/shadow";"#,
        ),
        (
            "node_modules/local/package.json",
            r#"{"name":"local","exports":{".":"./dist/main.js"}}"#,
        ),
        (
            "package.json",
            r#"{"name":"local","exports":{".":{"types":"./dist/main.d.ts","import":"./dist/main.js","require":"./dist/main.cjs"},"./tools/*":"./dist/tool-*.mjs","./missing":null,"./shadow":"./dist/shadow.js"}}"#,
        ),
        ("dist/main.d.ts", "export type T = number;"),
        ("dist/shadow.ts", "export const d = 4;"),
        ("nested/entry.ts", "export const a = 1;"),
        ("nested/bee.mts", "export const b = 2;"),
        ("nested/wrong.cts", "export const a = 3;"),
        ("map.json", r#"[]"#),
    ]);
    // Use a workspace self-reference without replacing normal package selection.
    // The root-scope package itself is not a projected target: place the same exact
    // package under a canonical workspace directory and run its own project.
    let package = fixture.0.join("workspace/toolkit");
    fs::create_dir_all(&package).unwrap();
    for name in [
        "package.json",
        "tsconfig.json",
        "entry.ts",
        "dist",
        "nested",
    ] {
        fs::rename(fixture.0.join(name), package.join(name)).unwrap();
    }
    fs::write(
        fixture.0.join("map.json"),
        r#"[
      {"package":"workspace/toolkit","artifact":"dist/main.js","source":"nested/entry.ts"},
      {"package":"workspace/toolkit","artifact":"dist/tool-b.mjs","source":"nested/bee.mts"},
      {"package":"workspace/toolkit","artifact":"dist/main.cjs","source":"nested/wrong.cts"},
      {"package":"workspace/toolkit","artifact":"dist/shadow.js","source":"nested/entry.ts"}
    ]"#,
    )
    .unwrap();
    let project = "workspace/toolkit/tsconfig.json";
    let (baseline, original) = fixture.graph(project, 1);
    let source = "workspace/toolkit/entry.ts";
    let local_edge = |report: &Value, kind: &str, property: &str| {
        report["dependencies"]
            .as_array()
            .unwrap()
            .iter()
            .find(|edge| {
                edge["from"] == source && edge["specifier"] == "local" && edge["kind"] == kind
            })
            .unwrap()[property]
            .clone()
    };
    assert_eq!(local_edge(&baseline, "import", "status"), "unresolved");
    assert!(baseline.get("workspaceSources").is_none());
    assert_eq!(
        fixture.command(project).output().unwrap().stdout,
        original.stdout
    );
    let result = fixture
        .command(project)
        .args(["--workspace-source-map", "map.json"])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(1));
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(
        local_edge(&report, "import", "to"),
        "workspace/toolkit/nested/entry.ts"
    );
    assert_eq!(
        local_edge(&report, "type", "to"),
        "workspace/toolkit/dist/main.d.ts"
    );
    assert_eq!(
        local_edge(&report, "require", "to"),
        "workspace/toolkit/nested/wrong.cts"
    );
    assert_eq!(
        edge(&report, source, "local/tools/b")["to"],
        "workspace/toolkit/nested/bee.mts"
    );
    assert_eq!(
        edge(&report, source, "local/shadow")["to"],
        "workspace/toolkit/dist/shadow.ts"
    );
    assert_eq!(
        edge(&report, source, "local/missing")["status"],
        "unresolved"
    );
    assert_eq!(report["workspaceSources"].as_array().unwrap().len(), 4);
}

#[test]
fn rejects_ambiguous_or_untrusted_workspace_source_map_entries() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["entry.ts"]}"#),
        ("entry.ts", "export const x = 1;"),
        ("packages/local/package.json", r#"{"name":"local"}"#),
        ("packages/local/source.ts", "export const x = 2;"),
        (
            "packages/local/source.d.ts",
            "export declare const x: number;",
        ),
        ("map.json", "[]"),
    ]);
    let valid =
        serde_json::json!({"package":"packages/local","artifact":"dist/a.js","source":"source.ts"});
    for bad in [
        serde_json::json!([valid, valid]),
        serde_json::json!([{"package":"packages/local","artifact":"dist/a.js","source":"../../entry.ts"}]),
        serde_json::json!([{"package":"packages/local","artifact":"dist/a.js","source":"source.d.ts"}]),
        serde_json::json!([{"package":"node_modules/foo","artifact":"dist/a.js","source":"source.ts"}]),
        serde_json::json!([{"package":"packages/local","artifact":"dist/*.js","source":"source.ts"}]),
    ] {
        fs::write(
            fixture.0.join("map.json"),
            serde_json::to_vec(&bad).unwrap(),
        )
        .unwrap();
        let result = fixture
            .command("tsconfig.json")
            .args(["--workspace-source-map", "map.json"])
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(2));
        assert!(String::from_utf8_lossy(&result.stderr).contains("workspace source map"));
        assert!(result.stdout.is_empty());
    }
}

#[test]
fn legacy_package_entries_distinguish_disabled_javascript_from_missing_files() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["entry.ts"],"compilerOptions":{"moduleResolution":"Bundler"}}"#,
        ),
        (
            "jsconfig.json",
            r#"{"extends":"./tsconfig.json","compilerOptions":{"allowJs":true}}"#,
        ),
        (
            "entry.ts",
            "import 'present'; import 'present/extra'; import 'missing';",
        ),
        (
            "node_modules/present/package.json",
            r#"{"main":"./lib/entry","types":"index.d.ts"}"#,
        ),
        (
            "node_modules/present/index.d.ts",
            "export declare const value: number;",
        ),
        (
            "node_modules/present/lib/entry.js",
            "export const value = 1;",
        ),
        (
            "node_modules/present/extra.js",
            "export const otherValue = 2;",
        ),
        (
            "node_modules/missing/package.json",
            r#"{"main":"./not-there"}"#,
        ),
    ]);
    let (blocked, _) = fixture.graph("tsconfig.json", 1);
    for specifier in ["present", "present/extra"] {
        let entry = edge(&blocked, "entry.ts", specifier);
        assert_eq!(entry["status"], "unresolved");
        assert_eq!(
            entry["diagnostic"],
            "package JavaScript implementation exists but allowJs is disabled"
        );
    }
    assert_eq!(
        edge(&blocked, "entry.ts", "missing")["diagnostic"],
        "module has no supported source target"
    );
    let (allowed, _) = fixture.graph("jsconfig.json", 1);
    assert_eq!(
        edge(&allowed, "entry.ts", "present")["to"],
        "node_modules/present/lib/entry.js"
    );
    assert_eq!(
        edge(&allowed, "entry.ts", "present/extra")["to"],
        "node_modules/present/extra.js"
    );
}

#[test]
fn ambient_module_global_blocks_retain_dependency_edges() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["types.d.ts"]}"#),
        (
            "types.d.ts",
            r#"
                declare module "example-host" {
                    global {
                        namespace Plain {
                            type Value = import("./plain.js").Value;
                        }
                    }
                    global /* scope augmentation */ {
                        namespace Example {
                            type Value = import("./value.js").Value;
                        }
                    }
                }
            "#,
        ),
        ("value.d.ts", "export interface Value { value: number; }"),
        ("plain.d.ts", "export interface Value { plain: number; }"),
    ]);
    let (report, _) = fixture.graph("tsconfig.json", 0);
    assert_eq!(
        edge(&report, "types.d.ts", "./value.js")["to"],
        "value.d.ts"
    );
    assert_eq!(edge(&report, "types.d.ts", "./value.js")["kind"], "type");
    assert_eq!(
        edge(&report, "types.d.ts", "./plain.js")["to"],
        "plain.d.ts"
    );
}

#[test]
fn global_recovery_does_not_hide_unrelated_syntax_errors() {
    for (name, source) in [
        ("types.d.ts", "global { namespace Example {} }"),
        (
            "types.d.ts",
            r#"declare module "host" { globals { namespace Example {} } }"#,
        ),
        (
            "types.d.ts",
            r#"declare module "host" { global { type Broken = ; } }"#,
        ),
        (
            "value.ts",
            r#"declare module "host" { global { namespace Example {} } }"#,
        ),
    ] {
        let config = format!(r#"{{"files":["{name}"]}}"#);
        let fixture = Fixture::create(&[("tsconfig.json", &config), (name, source)]);
        let (report, _) = fixture.graph("tsconfig.json", 1);
        assert_eq!(report["sources"][0]["status"], "syntax-error", "{source}");
    }
}

#[test]
fn native_literal_string_result_checks_branches_and_emits_utf16() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function classify(tag: number): 'left' | 'A𝄞Z' | '\uD800' {
                if (tag === 0) return 'left';
                return tag === 1 ? 'A𝄞Z' : '\uD800';
            }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            assert_eq!(classify(0.0), [108, 101, 102, 116]);
            assert_eq!(classify(1.0), [65, 0xd834, 0xdd1e, 90]);
            assert_eq!(classify(2.0), [0xd800]);
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_literal_string_result_does_not_widen_unproven_returns() {
    for (annotation, expression, diagnostic) in [
        ("'yes' | 'no'", "'maybe'", "return is not proven"),
        (
            "'yes' | 'no'",
            "flag ? 'yes' : 'maybe'",
            "return is not proven",
        ),
        ("'yes' | 'no'", "value", "return is not proven"),
        ("'yes' | 42", "'yes'", "string literal"),
        ("'yes' | string", "'yes'", "string literal"),
    ] {
        let source = format!(
            "export function f(flag: boolean, value: string): {annotation} {{ return {expression}; }}"
        );
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", &source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(diagnostic),
            "{source}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn native_string_regex_replacement_preserves_ecmascript_utf16() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function once(s: string, replacement: string): string { return s.replace(/([ab])\1/i, replacement); }
            export function all(s: string): string { return s.replace(/(.)/gu, '$1$&$$'); }
            export function empty(s: string): string { return s.replace(/(?:)/gu, '-'); }
            export function slash(s: string): string { return s.replace(/a\/b/, '!'); }
        "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(r#"
        fn main() {
            let units = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(once(units("aA bb"), units("[$1][$&]")), units("[a][aA] bb"));
            assert_eq!(once(units("zabb"), units("$1$$")), units("zab$"));
            assert_eq!(all(vec![0xD83D, 0xDE42, 0xD800]), vec![0xD83D, 0xDE42, 0xD83D, 0xDE42, 36, 0xD800, 0xD800, 36]);
            assert_eq!(empty(vec![0xD83D, 0xDE42, 0xD800]), vec![45, 0xD83D, 0xDE42, 45, 0xD800, 45]);
            assert_eq!(slash(units("aa/b")), units("a!"));
        }
    "#);
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_regex_arrows_receive_the_full_utf16_match() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function wrap(s: string, label: string): string {
                return s.replace(/(.)/gu, label => '[' + label + '$&]');
            }
            export function capture(s: string, prefix: string): string {
                return s.replace(/a/g, (matched: string): string => { return prefix + matched; });
            }
            export function constant(s: string): string {
                return s.replace(/x/g, () => '$1');
            }
        "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(
        r#"
        fn main() {
            let u = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            assert_eq!(wrap(vec![0xD83D, 0xDE42, 0xD800], u("ignored")),
                vec![91, 0xD83D, 0xDE42, 36, 38, 93, 91, 0xD800, 36, 38, 93]);
            assert_eq!(capture(u("aba"), u("!")), u("!ab!a"));
            assert_eq!(constant(u("xox")), u("$1o$1"));
            assert_eq!(constant(u("unchanged")), u("unchanged"));
        }
    "#,
    );
    run_rust_probe(&fixture, &generated);
}

#[test]
fn native_string_regex_replacement_rejects_invalid_literals_and_unsupported_shapes() {
    for source in [
        "export function f(s: string): string { return s.replace(/x/ii, ''); }",
        "export function f(s: string): string { return s.replace(/(/u, ''); }",
        "export function f(s: string): string { return s.replace(/x/, 1); }",
        "export function f(s: string): string { return s.replace(/x/, () => 1); }",
        "export function f(s: string): string { return s.replace(/x/, async () => ''); }",
        "export function f(s: string): string { return s.replace(/x/, (m: number) => ''); }",
        "export function f(s: string): string { return s.replace(/x/, (m, offset) => m); }",
        "export function f(s: string): string { return s.replace(/x/, (m = '') => m); }",
        "export function f(s: string): string { return s.replace?.(/x/, ''); }",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
    }
}

#[test]
fn native_concatenates_checked_utf16_strings_without_coercion() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function concatenate(a: string, b: string): string { return a + b; }
            export function repeated(s: string): string { return s + "/" + s; }
        "#,
        ),
    ]);
    let output = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let mut generated = String::from_utf8(output.stdout).unwrap();
    generated.push_str(r#"
        fn main() {
            assert_eq!(concatenate(vec![0xD83D], vec![0xDE42, 0, 0xD800]), vec![0xD83D, 0xDE42, 0, 0xD800]);
            assert_eq!(concatenate(vec![0xE9], vec![0x65, 0x301]), vec![0xE9, 0x65, 0x301]);
            assert_eq!(repeated(vec![0xD800]), vec![0xD800, 47, 0xD800]);
            assert_eq!(concatenate(vec![], vec![]), vec![]);
        }
    "#);
    run_rust_probe(&fixture, &generated);
    let invalid = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            "export function mixed(a: string): string { return a + 1; }",
        ),
    ]);
    let output = invalid
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
}

#[test]
fn native_literal_regex_test_has_utf16_and_fresh_match_state() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export function testOnce(value: string): boolean { return /a/gi.test(value); }
            export function sticky(value: string): boolean { return /a/y.test(value); }
            export function utf16(value: string): boolean { return /^(.)$/.test(value); }
            export function unicode(value: string): boolean { return /^(.)$/u.test(value); }
            export function folding(value: string): boolean { return /^[ks]$/iu.test(value); }
        "#,
        ),
    ]);
    let compile = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = compile();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, compile().stdout);
    let mut result = String::from_utf8(output.stdout).unwrap();
    result.push_str(
        r#"
        fn main() {
            let units = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            for _ in 0..3 {
                assert!(test_once(units("xA")));
                assert!(sticky(units("aA")));
                assert!(!sticky(units("xa")));
            }
            assert!(!utf16(vec![0xD83D, 0xDE42]));
            assert!(unicode(vec![0xD83D, 0xDE42]));
            assert!(utf16(vec![0xD800]));
            assert!(unicode(vec![0xD800]));
            assert!(folding(vec![0x212A]));
            assert!(folding(vec![0x017F]));
            assert!(!folding(units("KS")));
        }
    "#,
    );
    run_rust_probe(&fixture, &result);
}

#[test]
fn native_literal_regex_test_rejects_unsupported_operands() {
    for source in [
        "export function f(s: string): boolean { return /x/ii.test(s); }",
        "export function f(s: string): boolean { return /(/u.test(s); }",
        "export function f(s: string): boolean { return /x/.test(1); }",
        "export function f(s: string): boolean { return /x/.test(s, s); }",
        "export function f(s: string): boolean { return /x/.test?.(s); }",
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
    }
}

#[test]
fn native_defaults_positional_boolean_parameters() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["main.ts"],"compilerOptions":{"strict":true}}"#,
        ),
        (
            "main.ts",
            r#"
            export function choose(n: number, flip = true): number {
                return flip ? -n : n;
            }
            export function keep(n: number, flip: boolean = false): number {
                return choose(n, flip);
            }
            export function check(n: number): number {
                return choose(n) + choose(n, false) + choose(n, n < 0) + keep(n);
            }
        "#,
        ),
    ]);
    let result = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let rust = String::from_utf8(result.stdout).unwrap();
    run_rust_probe(
        &fixture,
        &(rust
            + r#"
        fn main() {
            assert_eq!(choose(5.0, None), -5.0);
            assert_eq!(choose(5.0, Some(false)), 5.0);
            assert_eq!(keep(5.0, None), 5.0);
            assert_eq!(check(-2.0), 0.0);
            assert_eq!(check(2.0), 4.0);
            assert!(choose(0.0, None).is_sign_negative());
        }
    "#),
    );
}

#[test]
fn native_projects_private_stateless_module_regex_tests() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            const PREFIX = /^(?:[A-Z]|\u{1D11E})/u;
            const SUFFIX = /end$/i;
            export function sample(text: string): boolean {
                return PREFIX.test(text) && SUFFIX.test(text);
            }
        "#,
        ),
    ]);
    let result = fixture
        .command("tsconfig.json")
        .args(["--entry", "main.ts"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let rust = String::from_utf8(result.stdout).unwrap();
    run_rust_probe(
        &fixture,
        &(rust
            + r#"
        fn main() {
            for _ in 0..2 {
                assert!(sample(vec![65, 101, 78, 100]));
                assert!(sample(vec![0xd834, 0xdd1e, 101, 110, 100]));
                assert!(!sample(vec![97, 101, 110, 100]));
                assert!(!sample(vec![0xd834, 101, 110, 100]));
            }
        }
    "#),
    );
    for (source, message) in [
        (
            "const R = /a/g; export function check(v: string): boolean { return R.test(v); }",
            "global or sticky",
        ),
        (
            "const R = /a/y; export function check(v: string): boolean { return R.test(v); }",
            "global or sticky",
        ),
        ("export const R = /a/;", "private and inferred"),
        ("const R = /a/; export { R };", "cannot be exported"),
        (
            "const R = /a/; export function check(R: string): boolean { return R.test('a'); }",
            "only direct calls",
        ),
        (
            "const R = /a/; export function check(v: number): boolean { return R.test(v); }",
            "requires a typed string",
        ),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let result = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!result.status.success(), "{source}");
        assert!(result.stdout.is_empty(), "{source}");
        assert!(
            String::from_utf8_lossy(&result.stderr).contains(message),
            "{source}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn native_owned_maps_preserve_utf16_keys_insertion_order_and_undefined() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            type Texts = Map<string, string>;
            export function collected(input: string): Texts {
                const entries = new Map<string, string>();
                for (const match of input.matchAll(/([ab])(?::([0-9]+))?/g)) {
                    entries.set(match[1] ?? 'unreachable', match[2] ?? '');
                }
                entries.set('\uD800', '');
                return entries;
            }
            export function inspect(key: string): number {
                const numbers = new Map<string, number>();
                numbers.set('x', 10);
                numbers.set('', 0);
                if (numbers.has(key)) numbers.set(key, (numbers.get(key) ?? 0) + 1);
                numbers.delete('x');
                return (numbers.get(key) ?? 20) + numbers.size;
            }
            export function missing_capture(s: string): string {
                for (const m of s.matchAll(/a/g)) {
                    return m[31] ?? 'missing';
                }
                return 'no match';
            }
            export function label(k: string): string {
                const labels = new Map<string, string>();
                labels.set('defined', '');
                return labels.get(k) ?? 'missing';
            }
            export function empty(): number {
                const numbers = new Map<string, number>();
                numbers.set('x', 1);
                numbers.clear();
                return numbers.size;
            }
            export function fresh(): Map<string, string> {
                const out = new Map<string, string>();
                return out;
            }
            export function discarded(): number {
                const local = new Map<string, string>();
                local.set('discarded', 'value');
                return 7;
            }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let rust = String::from_utf8(output.stdout).unwrap();
    run_rust_probe(
        &fixture,
        &(rust
            + r#"
        fn main() {
            let text = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            let m = collected(text("b a:12 b:05 a")).unwrap();
            assert_eq!(m.keys().cloned().collect::<Vec<_>>(), [text("b"), text("a"), vec![0xd800]]);
            assert_eq!(m.get(&text("b")), Some(text("05")));
            assert_eq!(m.get(&text("a")), Some(text("")));
            assert_eq!(m.get(&[0xd800]), Some(text("")));
            assert_eq!(m.get(&[0xfffd]), None);
            assert_eq!(inspect(text("")), 2.0);
            assert_eq!(inspect(text("x")), 21.0);
            assert_eq!(inspect(text("missing")), 21.0);
            assert_eq!(missing_capture(text("a")).unwrap(), text("missing"));
            assert_eq!(missing_capture(text("b")).unwrap(), text("no match"));
            assert_eq!(label(text("defined")), text(""));
            assert_eq!(label(text("other")), text("missing"));
            assert_eq!(empty(), 0.0);
            assert_eq!(fresh().size(), 0.0);
            assert_eq!(discarded(), 7.0);
        }
    "#),
    );
}

#[test]
fn native_maps_and_match_captures_reject_unproved_identity_and_dynamic_operations() {
    for (source, message) in [
        (
            "export function f(m: Map<string, string>): number { return m.size; }",
            "shared identity",
        ),
        (
            "export function f(): Map<string, number> { const a = new Map<string, number>(); const b = a; return b; }",
            "not aliases",
        ),
        (
            "export function f(): Map<string, number> { const a = new Map<string, number>(); a.set('x', 'y'); return a; }",
            "does not match its type",
        ),
        (
            "export function f(): Map<string, number> { const a = new Map<string, number>(); a.set?.('x', 1); return a; }",
            "direct standalone",
        ),
        (
            "export function f(): Map<string, string> { return new Map<string, string>([['k', 'v']]); }",
            "fresh, unshadowed",
        ),
        (
            "export function f(Map: number): Map<string, string> { return new Map<string, string>(); }",
            "fresh, unshadowed",
        ),
        (
            "export function f(): Map<number, string> { return new Map<number, string>(); }",
            "string keys",
        ),
        (
            "export function f(s: string, i: number): string { for (const m of s.matchAll(/a/g)) { return m[i] ?? ''; } return ''; }",
            "constant numeric index",
        ),
        (
            "export function f(s: string): string { for (const m of s.matchAll(/(a)?b/g)) { return m[1]; } return ''; }",
            "return expression",
        ),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(message),
            "{source}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn native_plain_records_and_record_maps_preserve_fields_order_and_missing_values() {
    let fixture = Fixture::create(&[
        ("tsconfig.json", r#"{"files":["main.ts"]}"#),
        (
            "main.ts",
            r#"
            export interface Point { label: string; count: number; visible: boolean; }
            type Label = string;
            type Pair = { left: Label; right: string };
            export function point(label: string, count: number): Point {
                return { label, count, visible: count > 0 };
            }
            export function pair(left: string, right: string): Pair {
                return { left, right };
            }
            export function entries(label: string): Map<string, Point> {
                const records = new Map<string, Point>();
                const first: Point = { label, count: 5, visible: true };
                records.set('a', first);
                records.set('b', { label: first.label, count: first.count + 1, visible: false });
                records.set('a', { label: 'replaced', count: 0, visible: first.visible });
                return records;
            }
            function visibleAt(point: Point): boolean { return point.visible; }
            export function testLiteral(): boolean {
                return visibleAt({label: 'dot', count: 1, visible: true});
            }
            export function read(key: string): Point | undefined {
                const records = new Map<string, Point>();
                records.set('present', point('', 2));
                return records.get(key);
            }
            export function useOrDefault(key: string): number {
                const records = new Map<string, Point>();
                records.set('present', point('ready', 9));
                const selected = records.get(key) ?? point('fallback', -1);
                return selected.count;
            }
            export function maybe(show: boolean): Point | undefined {
                if (show) return { label: '', count: 0, visible: false };
                return undefined;
            }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let rust = String::from_utf8(output.stdout).unwrap();
    run_rust_probe(
        &fixture,
        &(rust
            + r#"
        fn main() {
            let text = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            let literals = point(vec![0xd800], -0.0);
            assert_eq!(literals.label, vec![0xd800]);
            assert!(literals.count.is_sign_negative());
            assert!(!literals.visible);
            let pair = pair(text("a"), text("b"));
            assert_eq!((pair.left, pair.right), (text("a"), text("b")));
            let entries = entries(text("β"));
            assert_eq!(entries.keys().cloned().collect::<Vec<_>>(), [text("a"), text("b")]);
            let first = entries.get(&text("a")).unwrap();
            let second = entries.get(&text("b")).unwrap();
            assert_eq!((first.label, first.count, first.visible), (text("replaced"), 0.0, true));
            assert_eq!((second.label, second.count, second.visible), (text("β"), 6.0, false));
            assert!(test_literal());
            assert!(read(text("missing")).is_none());
            assert_eq!(read(text("present")).unwrap().count, 2.0);
            assert_eq!(use_or_default(text("present")), 9.0);
            assert_eq!(use_or_default(text("missing")), -1.0);
            assert!(maybe(true).is_some());
            assert!(maybe(false).is_none());
        }
    "#),
    );
}

#[test]
fn native_plain_records_reject_identity_mutation_extra_fields_and_unchecked_shapes() {
    for (source, message) in [
        (
            "export function f(): { a: number; b: number } { return { b: 1, a: 2 }; }",
            "declaration order",
        ),
        (
            "export function f(): { a: number } { return { a: 1, b: 2 }; }",
            "every declared field",
        ),
        (
            "export function f(): { a: number } { return { a: 'one' }; }",
            "property type differs",
        ),
        (
            "export function f(): { a?: number[] } { return {}; }",
            "native record fields must be",
        ),
        (
            "interface A {a: number} interface B extends A {b: number} export function f(): B { return {a: 1, b: 2}; }",
            "generics or extends",
        ),
        (
            "interface A<T> {a: T} export function f(): A<number> { return {a: 1}; }",
            "expected an explicit",
        ),
        (
            "interface R {a: number} export function f(r: R): number { r.a = 1; return r.a; }",
            "standalone",
        ),
        (
            "interface R {a: number} export function f(a: R,b: R): boolean { return a === b; }",
            "mismatched scalar operands",
        ),
        (
            "interface R {a: number} export function f(): boolean { const m = new Map<string, R>(); const r: R = {a: 1}; return m.get('key') === r; }",
            "mismatched scalar operands",
        ),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(message),
            "{source}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn native_checked_optional_records_distinguish_omitted_and_defined_fields() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["main.ts"],"compilerOptions":{"strict":true}}"#,
        ),
        (
            "main.ts",
            r#"
            interface Report { text?: string; count?: number; open?: boolean; items: number }
            export function summary(label: string | undefined): Report {
                if (label === undefined) return { items: 0 };
                const text = label.trim();
                return text === '' ? { text, count: 0, items: 1 } : { text, open: false, items: 2 };
            }
            export function computed(label: string | undefined): number {
                if (undefined !== label) {
                    return label.trimStart().length + label.trimEnd().length;
                }
                return 7;
            }
            export function logical(label: string | undefined, stop: boolean): number {
                if (label === undefined || stop) return 0;
                if (label.trim().length > 2) return 1;
                return 2;
            }
            export function shortCircuit(label: string | undefined): boolean {
                return label !== undefined && label.trim().length > 0;
            }
            export function constants(): Report {
                return { text: '\uD800', count: -0, open: false, items: 3 };
            }
            export function optionalArgs(value: boolean | undefined): boolean | undefined {
                if (value === undefined) return undefined;
                return value;
            }
            export function mapValues(key: string): Report {
                const options = new Map<string, Report>();
                options.set('a', { count: -0, items: 0 });
                const defaultRecord: Report = { items: 1 };
                return options.get(key) ?? defaultRecord;
            }
            export function readFields(open: boolean, key: number | undefined): number {
                const r: Report = open ? { items: 3 } : { open: false, items: 4 };
                if (r.open !== undefined) return r.open ?? true ? 44 : r.items;
                const total = r.count ?? key;
                return total ?? r.items;
            }
            export function boxed(n: number): number | undefined {
                const result: number | undefined = n;
                return result;
            }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let rust = String::from_utf8(output.stdout).unwrap();
    run_rust_probe(
        &fixture,
        &(rust
            + r#"
        fn main() {
            let text = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            let empty = summary(None);
            assert_eq!((empty.text, empty.count, empty.open, empty.items), (None, None, None, 0.0));
            let blank = summary(Some(text("\u{FEFF} \t")));
            assert_eq!((blank.text, blank.count, blank.open, blank.items), (Some(vec![]), Some(0.0), None, 1.0));
            let present = summary(Some(vec![0x20, 0xd800, 0x20]));
            assert_eq!((present.text, present.count, present.open, present.items), (Some(vec![0xd800]), None, Some(false), 2.0));
            assert_eq!(computed(Some(text(" x  "))), 5.0);
            assert_eq!(computed(None), 7.0);
            assert_eq!(logical(None, false), 0.0);
            assert_eq!(logical(Some(text("long")), true), 0.0);
            assert_eq!(logical(Some(text("long")), false), 1.0);
            assert_eq!(logical(Some(text(" x ")), false), 2.0);
            assert!(!short_circuit(None));
            assert!(!short_circuit(Some(text(" "))));
            assert!(short_circuit(Some(text(" a "))));
            let fixed = constants();
            assert_eq!(fixed.text, Some(vec![0xd800]));
            assert!(fixed.count.unwrap().is_sign_negative());
            assert_eq!(fixed.open, Some(false));
            assert_eq!(optional_args(None), None);
            assert_eq!(optional_args(Some(false)), Some(false));
            assert!(map_values(text("a")).count.unwrap().is_sign_negative());
            assert_eq!(map_values(text("missing")).count, None);
            assert_eq!(read_fields(true, None), 3.0);
            assert_eq!(read_fields(true, Some(0.0)), 0.0);
            assert_eq!(read_fields(false, None), 4.0);
            assert_eq!(boxed(2.0), Some(2.0));
        }
    "#),
    );
}

#[test]
fn native_optional_shape_and_flow_reject_unproven_presence_and_unsafe_narrowing() {
    for (source, message) in [
        (
            "interface R { count?: number } export function f(x: number | undefined): R { return { count: x }; }",
            "present fields need a defined value",
        ),
        (
            "interface R { count?: number } export function f(): R { return { count: undefined }; }",
            "unsupported",
        ),
        (
            "interface R { count: number } export function f(): R { return {}; }",
            "provide required fields",
        ),
        (
            "export function f(x: string | undefined): number { if (x !== undefined) { const unused = x.trim(); } return x.length; }",
            "length requires",
        ),
        (
            "export function f(x: string | undefined): number { if (x === undefined) { const unchanged = 0; } return x.length; }",
            "length requires",
        ),
        (
            "export function f(x: string | undefined, other: boolean): number { if (x === undefined && other) return 0; return x.length; }",
            "length requires",
        ),
        (
            "export function f(x: string): string { return x.trim('a'); }",
            "zero-argument",
        ),
        (
            "export function f(x: number): string { return x.trim(); }",
            "zero-argument",
        ),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{source}");
        assert!(output.stdout.is_empty(), "{source}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(message),
            "{source}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn native_declared_type_imports_project_before_validating_fields() {
    let fixture = Fixture::create(&[
        (
            "tsconfig.json",
            r#"{"files":["main.ts"],"compilerOptions":{"strict":true,"exactOptionalPropertyTypes":true}}"#,
        ),
        (
            "types.ts",
            r#"
            type Measure = number;
            export interface Settings {
                limit?: Measure;
                label?: string;
                ignored?: (n: number) => string;
                enabled?: boolean;
                extra?: { nested: number };
            }
            export type Name = { text: string };
            throw new Error('type-only module must not run');
        "#,
        ),
        (
            "main.ts",
            r#"
            type Keys = 'enabled' | 'limit';
            type Options = Required<Pick<Settings, Keys>> & { ratio?: number };
            export function defaults(n: number, flag: boolean): Options {
                if (flag) return { limit: n, enabled: true, ratio: 2 };
                return { limit: n, enabled: false };
            }
            export function apply(options: Options): number {
                return options.enabled ? options.limit * (options.ratio ?? 1) : options.limit;
            }
            export function named(label: string): NameAlias {
                return { text: label };
            }
            import type {Settings, Name as NameAlias} from './types.js';
            export function forwarded(label: string): NameAlias {
                return named(label);
            }
        "#,
        ),
    ]);
    let run = || {
        fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap()
    };
    let output = run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout, run().stdout);
    let generated = String::from_utf8(output.stdout).unwrap();
    assert!(!generated.contains("type-only module must not run"));
    run_rust_probe(
        &fixture,
        &(generated
            + r#"
        fn main() {
            let active = defaults(5.0, true);
            assert_eq!((active.limit,active.enabled,active.ratio),(5.0,true,Some(2.0)));
            assert_eq!(apply(&active),10.0);
            let idle = defaults(0.0, false);
            assert_eq!((idle.limit,idle.enabled,idle.ratio),(0.0,false,None));
            assert_eq!(apply(&idle),0.0);
            assert_eq!(forwarded(vec![0xd800]).text,vec![0xd800]);
        }
    "#),
    );
}

#[test]
fn native_mapped_records_reject_unknown_members_conflicts_and_unproved_imports() {
    for (main, source, message) in [
        (
            "import type { R } from './types.js'; export function f(): Pick<R,'absent'> { return {}; }",
            "export interface R { value?: number }",
            "unknown record field",
        ),
        (
            "import type { R } from './types.js'; export function f(): Pick<R,'nested'> { return {}; }",
            "export interface R { value?: number; nested: { width: number } }",
            "native record fields must be",
        ),
        (
            "import type { R } from './types.js'; export function f(): Required<Pick<R,'value'>> { return {}; }",
            "export interface R { value?: number }",
            "provide required fields",
        ),
        (
            "import type { R } from './types.js'; export function f(): Pick<R,'value'> & { value: number } { return {value:1}; }",
            "export interface R { value?: number }",
            "disjoint known fields",
        ),
        (
            "import type { R } from './types.js'; export function f(): R { return {value:1}; }",
            "interface R { value: number }",
            "directly exported declaration",
        ),
        (
            "import type { R } from './types.js'; export function f(): R { return {value:1}; }",
            "export interface R { value: number } export interface R { label: string }",
            "exactly one directly",
        ),
        (
            "import type { R } from './types.js'; export function f(): Required<Pick<R,'value'>> { return {value:1}; }",
            "export interface R<T = number> { value?: T }",
            "cannot use generics or extends",
        ),
        (
            "import type { R } from './types.js'; export function f(): Pick<R, string> { return {}; }",
            "export interface R { value: number }",
            "needs string literal keys",
        ),
        (
            "import type Pick from './types.js'; export function f(): Pick<{ value:number },'value'> { return {value:1}; }",
            "export default interface Substitute { ignored: string }",
            "expected an explicit",
        ),
        (
            "type Loop = Required<Loop>; export function f(): Loop { return {}; }",
            "export const nothing = 0;",
            "mapped record nesting limit",
        ),
    ] {
        let fixture = Fixture::create(&[
            ("tsconfig.json", r#"{"files":["main.ts"]}"#),
            ("main.ts", main),
            ("types.ts", source),
        ]);
        let output = fixture
            .command("tsconfig.json")
            .args(["--entry", "main.ts"])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{main}");
        assert!(output.stdout.is_empty(), "{main}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(message),
            "{main}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
