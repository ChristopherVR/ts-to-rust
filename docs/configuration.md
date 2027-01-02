---
title: Configuration reference
---

# Configuration reference

The compiler is configured entirely by command-line flags and by the project's `tsconfig.json`. There is no configuration file of its own. Every command prints its usage with `--help`.

## `ts-to-rust` (convert one entry)

```text
node bin/ts-to-rust.mjs [--project tsconfig.json] [--emitter path] [--allow-package name]...
  [--compile-package name]... [--package-source name=dir]... [--interop-package name]...
  [--builtin-package builtin=package]... [--virtual-clock] [--single-file] [--no-format] [--target node|browser] --input file.ts|file.mts|file.cts --output file.rs
```

The synopses on this page run the front end from a checkout (`node bin/ts-to-rust.mjs`); the [installed binary](#the-installed-binary) takes the same arguments as `ts-to-rust ...`.

| Flag | Value | Repeatable | Meaning |
|---|---|---|---|
| `--input` | `.ts`, `.mts` or `.cts` file (not `.d.ts`) | no | Required. The entry module. |
| `--output` | `.rs` file | no | Required. The Rust module to write. Its parent directory must exist. |
| `--project` | path to `tsconfig.json` | no | Compiler options and module resolution context. Without it, the defaults below apply and bare package imports cannot be resolved through package metadata. |
| `--emitter` | path to a `ts-to-rust-emit` executable | no | Use this native emitter instead of the one built into the installed binary (or, from a checkout, `cargo run`). |
| `--allow-package` | exact package name | yes | Include an installed package's TypeScript source, resolved under the program's own options. See [Module resolution](modules/resolution.md). |
| `--package-source` | `NAME=DIR` | yes | Compile a TypeScript package from `DIR` under its own `DIR/tsconfig.json`. `DIR/package.json`'s `name` must be `NAME`; a name may be given once. See [TypeScript packages](modules/typescript-packages.md). |
| `--compile-package` | exact package name | yes | Compile an untyped CommonJS or ES module package from its JavaScript with inferred types. See [JavaScript packages](modules/javascript-packages.md). |
| `--builtin-package` | `builtin=package` or `builtin=` | yes | Change the built-in map of `--compile-package`: compile the Node.js built-in module `builtin`, when a compiled package requires it, from the npm package `package`; `builtin=` keeps Node.js's own module (not compiled). See [Node.js built-in modules](modules/javascript-packages.md#node-js-built-in-modules). |
| `--interop-package` | exact package name | yes | Keep the package as JavaScript, run by embedded QuickJS. Cannot be combined with `--compile-package` for the same package. See [Interop mode](modules/interop.md). |
| `--single-file` | | no | Write everything into the output itself, instead of a file for each source file and the runtime beside it (`entry/**/*.rs`). See [Generated code](generated-code.md#what-the-output-is). |
| `--no-format` | | no | Leave the lines as the compiler writes them. Without it, `rustfmt` sets the lines of every file written, under the project's `rustfmt.toml`, if `rustfmt` is installed (`rustup component add rustfmt`). |
| `--isolated-exports` | | no | For a library whose exports stand alone: convert only the declarations the entry's exports need (`export { read } from "./library"`), and check the reduced program again. Use it only where that code works without other top-level initialization or side-effect imports. |
| `--virtual-clock` | | no | Run timers on a virtual clock instead of the wall clock, for deterministic tests: a program never waits for a timer. See [Timers](language/async.md#timers). |
| `--target` | `node` (default) or `browser` | no | The JavaScript host the program is written for. `node` has Node.js's globals; `browser` adds `document`, `window`, `OffscreenCanvas`, `Path2D` and `ImageData` for [Canvas 2D](language/host-apis.md#canvas), drawn natively with tiny-skia and on `wasm32` with the page's canvas. |
| `--help` | | | Print usage and exit. |

Package names must be exact names (`name` or `@scope/name`), not import subpaths.

**Output.** On success the Rust module is written atomically (to a temporary file beside it, then renamed). When the generated module needs crates (host APIs such as Web Crypto, or `rquickjs` in interop mode), the compiler also writes `<output>.deps.toml` (for `entry.rs`, `entry.deps.toml`) listing them with exact versions; when it does not, a stale `.deps.toml` beside the output is removed. See [Cargo dependencies](generated-code.md#cargo-dependencies).

**Errors.** Any failure (bad arguments, a TypeScript diagnostic, an unsupported construct, an emitter error) prints the message to standard error and exits with status 1. Previous output is left unchanged.

**Limits.** The IR passed to the emitter may be at most 16 MiB, and the emitter has 120 seconds.

## `ts-to-rust batch` (convert many files)

```text
node bin/ts-to-rust.mjs batch --output-dir dir [--root dir] [--jobs n] [--report report.json]
  [the options of a single conversion] file.ts|dir...
```

Converts each file as an entry of its own, on several threads, and writes what converting it alone with `--single-file` would. Most of the time a small file takes alone goes to starting, reading the language's and packages' declarations and looking up files. A batch does that once per thread, parses a module that several files load once, and types a package from `--compile-package` once for all files that use it alike, so use it for more than a few files. Files are taken not to change while it runs.

A directory stands for the sources under it, except `.d.ts` files, tests (`*.test.ts`, `*.spec.ts`), `node_modules` and directories whose names start with a dot.

| Flag | Value | Repeatable | Meaning |
|---|---|---|---|
| `--output-dir` | directory | no | Required. `<root>/a/b.ts` is written to `<output-dir>/a/b.rs`. |
| `--root` | directory | no | The directory output paths follow. Default: the deepest one that holds every file. |
| `--jobs` | number | no | Threads. Default: one per processor, fewer where less than 1.5 GB of memory is free for each. |
| `--report` | `.json` file | no | The files in order, each with `input`, `status` (`converted` or `refused`), `output` or `error`, and the milliseconds it took. |

The options of a single conversion apply to every file. A file that is refused does not stop the others: its message goes to standard error, and the exit status is 1.

## `ts-to-rust project` (audit)

```text
node bin/ts-to-rust.mjs project --project tsconfig.json [--project ...] --report report.json
  [--root dir --inventory sources.json] [--emitter path] [--allow-package name]... [--target node|browser]
  [--entry file.ts]... [--entries-only] [--compile-package name]... [--package-source name=dir]...
  [--interop-package name]... [--builtin-package builtin=package]...
```

| Flag | Value | Repeatable | Meaning |
|---|---|---|---|
| `--project` | path to `tsconfig.json` | yes | Required (at least one). Configurations to audit; project references are followed. |
| `--report` | `.json` file | no | Required. Where the versioned report is written. |
| `--root` | directory | no | Repository root that inventory paths are relative to. |
| `--inventory` | JSON file | no | A JSON array of repository-relative tracked source paths. Requires `--root`. |
| `--emitter` | path | no | Prebuilt `ts-to-rust-emit`. |
| `--allow-package` | exact package name | yes | As for conversion. |
| `--target` | `node` or `browser` | no | As for conversion. |
| `--entry` | `.ts`, `.mts` or `.cts` file | yes | A package entry point to convert as `--input` would, with the first `--project`'s configuration. See [Package entry points](project-audit.md#package-entry-points). |
| `--entries-only` | | no | Convert only the entries, skipping the per-source sweep. Requires `--entry`. |
| `--compile-package`, `--package-source`, `--interop-package`, `--builtin-package` | as for conversion | yes | Used for the entries only. |
| `--help` | | | Print usage. |

Exit status 0 means the audit passed; 1 means it was blocked or an operational error occurred. See [Project audit](project-audit.md).

## `ts-to-rust infer` (inference coverage)

```text
node bin/ts-to-rust.mjs infer --package name [--from dir] [--report report.json] [--builtin-package builtin=package]...
```

| Flag | Value | Meaning |
|---|---|---|
| `--package` | exact package name | Required. The installed JavaScript package to analyse. |
| `--from` | directory | Where to look for `node_modules` (default: the current directory). |
| `--report` | file | Write the JSON report there instead of standard output. |
| `--help` | | Print usage. |

The report lists slots the checker leaves `any` and how many inference resolves, slots it types, failure kinds with counts, unsupported top-level statements, unresolved expression kinds, and how many declarations lower and type-check. See [JavaScript packages](modules/javascript-packages.md#checking-and-diagnostics).

## The installed binary

`cargo install ts-to-rust` installs a `ts-to-rust` executable with the emitter linked in and the JavaScript front end (`bin/` and `src/`, bundled into one file) built in. Converting runs that front end with Node.js; generated code needs neither Node.js nor TypeScript.

```text
ts-to-rust [--project ...] --input file.ts --output file.rs [flags]   convert, as above
ts-to-rust batch ...                                                    many files, as above
ts-to-rust project ...                                                  audit, as above
ts-to-rust infer ...                                                    inference coverage, as above
ts-to-rust emit < module.ir.json > module.rs                            the native emitter alone
ts-to-rust --version
```

Each run writes the front end to `front-end-<version>-<hash>.mjs` in a cache directory (once per build; the file is reused while it is unchanged), starts Node.js on it with the given arguments, and serves its emitter requests itself (`ts-to-rust emit`). The front end loads TypeScript from the converted project: from the directory of the first `--project` (or of `--input`, or `--from` for `infer`, or the working directory) upward through `node_modules`, as Node.js resolves any import. The TypeScript version must be 5.9.x, the minor version the compiler is tested with (5.9.3); another version, or none, stops with a message saying what to install.

| Environment variable | Meaning |
|---|---|
| `TS_TO_RUST_NODE` | The Node.js executable (default: `node` on the `PATH`). It must be version 22 or newer. |
| `TS_TO_RUST_TYPESCRIPT` | A `typescript` package directory to use instead of searching from the project, for example a global install (`npm root -g` + `/typescript`). The version check still applies. |
| `TS_TO_RUST_CACHE_DIR` | Where the front end file is written (default: `%LOCALAPPDATA%\ts-to-rust` on Windows, `~/Library/Caches/ts-to-rust` on macOS, `$XDG_CACHE_HOME/ts-to-rust` or `~/.cache/ts-to-rust` elsewhere). Files of older versions can be deleted at any time. What each `--compile-package` package was typed as is kept in `packages` beside the front end (at most 64 files), so the next program using it the same way converts faster; it is typed again when a file of the package, its declarations or the TypeScript version changes. |

Errors of the binary itself (no Node.js, an old Node.js, no TypeScript, an unwritable cache directory) are prefixed with `ts-to-rust:` and exit with status 1; otherwise the exit status is the front end's.

## `ts-to-rust-emit` (native emitter)

```sh
cargo build --locked --release --bin ts-to-rust-emit
```

The emitter takes no flags: it reads the JSON IR (at most 16 MiB) on standard input and writes Rust source to standard output. It rejects IR of another version (the current version is 1) with `unsupported compiler IR version`. Errors go to standard error prefixed with `ts-to-rust-emit:`, with exit status 1. It runs on a thread with a 256 MiB stack, because expressions nest as deeply as the source does. You normally do not run it directly; pass it to `--emitter`.

## `ts-to-rust-graph`

```text
ts-to-rust-graph --root <dir> --project <tsconfig> [--project ...] [--report <new.json>] [--legacy-browser-platform node] [--workspace-source-map <json>]
ts-to-rust-graph --root <dir> --project <tsconfig> --entry <file.ts|file.mts> [--output <new.rs>]
```

In graph discovery, select `--legacy-browser-platform node` to ignore the legacy package
`browser` field for an explicitly Node-targeted graph. This does not change your
TypeScript resolution mode, custom conditions, or JavaScript source setting. Omit
it for the strict default: runtime imports from packages with this field remain
unresolved. The option does not apply to scalar compilation, and resolving a file
path does not establish that the compiler can emit its runtime behavior.

| Flag | Value | Meaning |
|---|---|---|
| `--root` | directory | Required. The repository root; sources and manifests must resolve inside it. |
| `--project` | tsconfig path (absolute or relative to `--root`) | Required; repeatable for discovery, exactly one with `--entry`. |
| `--report` | new file | Discovery report; must not already exist. Without it, JSON goes to standard output. Not allowed with `--entry`. |
| `--entry` | `.ts` or `.mts` file | Scalar compilation of this entry instead of discovery. |
| `--output` | new `.rs` file | Rust output of `--entry`; must not already exist. Without it, Rust goes to standard output. Requires `--entry`. |
| `--help` | | Print usage. |

Every flag other than `--project` may be given once. Exit status: 0 when discovery completed (or compilation succeeded), 1 when discovery was blocked, 2 for a CLI, file or processing error. See [Native frontend and discovery](native-frontend.md).

## Compiler options

With `--project`, the compiler reads the tsconfig with TypeScript's own parser (`extends`, `paths`, `customConditions` and the rest apply) and then forces the options lowering needs:

| Option | Value used | Why |
|---|---|---|
| `strict`, `strictNullChecks`, `noImplicitAny` | `true` | Types must be precise for exact lowering. |
| `types` | `[]` | No ambient type packages. |
| `noCheck` | `false` | The program is always type-checked. |
| `noUnusedLocals`, `noUnusedParameters` | `false` | Not relevant to conversion. |
| `allowJs` | `false` | JavaScript enters only through `--compile-package` or `--interop-package`. |
| `noEmit` | `true` | The compiler never emits JavaScript, and never loads plugins. |

Without a tsconfig (or where it does not set them), `target` defaults to `ES2022`, `module` to `ESNext` and `moduleResolution` to `Bundler`. The same rules apply to each `--package-source` unit with its own tsconfig. The project audit additionally sets `noImplicitReturns`.

Options that change what the compiled code accepts:

| Option | Effect |
|---|---|
| `noUncheckedIndexedAccess` | On: element reads are typed `T \| undefined`, matching the compiled code. Off: reads are typed as defined, but the compiled read still yields `undefined` past the end and is never unwrapped on the strength of its type; using it where a defined value is needed fails at conversion. See [Arrays](language/arrays.md#element-reads). |
| `exactOptionalPropertyTypes` | Off: an optional field may hold an explicit `undefined`. Spreads of optional fields are decided from the whole program's records either way. See [Records](language/records.md#optional-fields-and-spreads). |
| `moduleResolution`, `module` | Package `exports`/`imports` through `--allow-package` require `Bundler` resolution with `resolvePackageJsonExports`/`resolvePackageJsonImports` not disabled. Static `require` of `.cts` packages uses `module: Preserve`. See [Module resolution](modules/resolution.md). |
| `customConditions` | Active export-map conditions, in addition to `import` or `require`. Conditions must be plain names; `types`, `typings` and `require` are rejected as custom runtime conditions. |
| `paths` | Path aliases resolve to checked source. |

## Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `TSR_TRACE` | `--compile-package`, `infer` | A regular expression of inference slot labels; prints to standard error where facts enter matching slots (debugging). |
| `TSR_STACK` | with `TSR_TRACE` | Also print a short stack for each traced fact. |
| `TS_TO_RUST_DUMP_PACKAGE` | `--compile-package` | Any value prints the typed TypeScript modules lowered from each JavaScript package to standard error (debugging). |
| `TS_TO_RUST_TEST_EMITTER` | the test suite | Path to a prebuilt emitter, passed as `--emitter` by the tests. |

The compiler reads no other environment variables. The Rust toolchain itself is selected by `rust-toolchain.toml`.

### Project checked-in workspace source in a graph report

By default, discovery uses the selected package export and does not guess the source
behind a JavaScript distribution file. For a workspace build with known source entry
points, pass `--workspace-source-map` with a JSON file inside `--root`:

```json
[
  {
    "package": "packages/calculator",
    "artifact": "dist/calculator.mjs",
    "source": "src/calculator.ts"
  }
]
```

`package` is the canonical workspace package directory relative to `--root`, not the
installation alias in `node_modules`. `artifact` and `source` are exact paths inside
that package. Match each artifact to the package's real build entry rather than
inferring a name from its extension. The mapping applies only after selecting a
runtime package export. It cannot expose private subpaths, select different
conditions, replace an ordinary TypeScript source target, or change type-only
resolution. A published JS artifact need not be built first. Supply separate
entries if import and require select different artifact files.

The report records the configured map as `workspaceSources` for auditing.
This opt-in is specific to graph discovery. It does not change Node, TypeScript,
bundler package resolution or enable these exports for scalar Rust compilation.