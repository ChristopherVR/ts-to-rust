//! The `ts-to-rust` command: the JavaScript front end, bundled into this binary, runs on the
//! user's Node.js and calls back into this binary (`ts-to-rust emit`) for the native emitter.
//!
//! The bundle is written once per content hash to a cache directory, because Node.js loads ES
//! modules from files. TypeScript itself is not bundled: the front end loads the user's copy.

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::{env, fs};
use ts_to_rust::{MAX_INPUT_BYTES, emit};

/// `native/frontend/ts-to-rust.mjs`, generated from `bin/` and `src/` by `npm run bundle`.
const FRONT_END: &str = include_str!("../frontend/ts-to-rust.mjs");
/// The declarations of the host platform layer the front end adds to programs (src/host.mjs
/// finds them next to itself).
const DECLARATIONS: [(&str, &str); 3] = [
    ("host-date.d.ts", include_str!("../../src/host-date.d.ts")),
    ("host-node.d.ts", include_str!("../../src/host-node.d.ts")),
    ("host-url.d.ts", include_str!("../../src/host-url.d.ts")),
];

/// The oldest Node.js major version the front end supports (`engines` in package.json).
const NODE_MAJOR: u32 = 22;

/// Run by `node -e` before the bundle loads, in syntax any Node.js parses, so an old Node.js
/// fails with a clear message instead of a syntax error from the bundle. `process.argv` is then
/// what `node bundle.mjs ...` would see; the front end reads its arguments from
/// `process.argv.slice(2)`.
const BOOTSTRAP: &str = r"
var version = process.versions.node;
if (Number(version.split('.')[0]) < MINIMUM) {
  console.error('ts-to-rust: Node.js MINIMUM or later is needed to convert TypeScript; ' + process.execPath + ' is v' + version + '. Install a newer Node.js or point TS_TO_RUST_NODE at one.');
  process.exit(1);
}
import(require('node:url').pathToFileURL(process.argv[1]).href).catch(function (error) {
  console.error(error && error.stack || error);
  process.exit(1);
});
";

const USAGE: &str = "\
ts-to-rust converts TypeScript to Rust. Converting needs Node.js 22 or later and
TypeScript 5.9 installed in the project; the generated code needs neither.

Usage:
  ts-to-rust [--project tsconfig.json] --input file.ts --output file.rs [options]
  ts-to-rust batch --output-dir dir [--project tsconfig.json] [options] file.ts|dir...
  ts-to-rust project --project tsconfig.json [--project ...] --report report.json [options]
  ts-to-rust infer --package name [--from dir] [--report report.json]
  ts-to-rust emit < module.ir.json > module.rs
  ts-to-rust --version

Conversion options:
  --project tsconfig.json   compiler options and module resolution
  --allow-package name      compile an installed TypeScript package with the program
  --package-source name=dir compile a TypeScript package under its own tsconfig.json
  --compile-package name    compile an untyped CommonJS package from its JavaScript
  --interop-package name    keep a package as JavaScript, run by embedded QuickJS
  --emitter path            use another native emitter
  --single-file             write everything into the output, not into files beside it
  --no-format               leave the lines as they are written, without rustfmt
  --virtual-clock           run timers on a virtual clock (deterministic tests)

Environment: TS_TO_RUST_NODE (Node.js executable), TS_TO_RUST_TYPESCRIPT (typescript
package directory), TS_TO_RUST_CACHE_DIR (where the front end is unpacked).
Documentation: https://christophervr.github.io/ts-to-rust/configuration";

fn emit_stdio() -> Result<(), String> {
    let mut input = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_INPUT_BYTES as u64 + 1)
        .read_to_end(&mut input)
        .map_err(|error| format!("reading standard input: {error}"))?;
    let input = String::from_utf8(input).map_err(|_| "the IR is not UTF-8 text".to_string())?;
    let rust = emit(&input).map_err(|error| error.to_string())?;
    io::stdout()
        .lock()
        .write_all(rust.as_bytes())
        .map_err(|error| format!("writing standard output: {error}"))
}

/// FNV-1a: names the cached bundle after its content, so builds never share a stale file.
fn content_hash(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

fn non_empty(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// The per-user cache directory: `TS_TO_RUST_CACHE_DIR`, else the platform's cache location.
fn cache_dir() -> Result<PathBuf, String> {
    if let Some(dir) = non_empty("TS_TO_RUST_CACHE_DIR") {
        return Ok(dir);
    }
    let base = if cfg!(windows) {
        non_empty("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        non_empty("HOME").map(|home| home.join("Library").join("Caches"))
    } else {
        non_empty("XDG_CACHE_HOME").or_else(|| non_empty("HOME").map(|home| home.join(".cache")))
    };
    base.map(|base| base.join("ts-to-rust")).ok_or_else(|| {
        "no cache directory for the front end; set TS_TO_RUST_CACHE_DIR to a writable directory"
            .into()
    })
}

/// Writes the bundle and its declarations into a directory of `dir` named after their content,
/// each file unless an identical copy is there, atomically (a temporary file renamed into
/// place), so concurrent runs never see a partial file.
fn install_front_end(dir: &Path) -> Result<PathBuf, String> {
    let hash = DECLARATIONS
        .iter()
        .fold(content_hash(FRONT_END), |hash, (_, text)| {
            hash.rotate_left(5) ^ content_hash(text)
        });
    let home = dir.join(format!(
        "front-end-{}-{hash:016x}",
        env!("CARGO_PKG_VERSION")
    ));
    let failed = |error: io::Error| format!("writing the front end to {}: {error}", home.display());
    let files = [("ts-to-rust.mjs", FRONT_END)]
        .into_iter()
        .chain(DECLARATIONS);
    for (name, text) in files {
        let path = home.join(name);
        if fs::read_to_string(&path).is_ok_and(|existing| existing == text) {
            continue;
        }
        fs::create_dir_all(&home).map_err(failed)?;
        let temp = home.join(format!(".{name}-{}.tmp", std::process::id()));
        fs::write(&temp, text).map_err(failed)?;
        if let Err(error) = fs::rename(&temp, &path) {
            let _ = fs::remove_file(&temp);
            // Another run may hold the file open while installing the same content.
            if !fs::read_to_string(&path).is_ok_and(|existing| existing == text) {
                return Err(failed(error));
            }
        }
    }
    Ok(home.join("ts-to-rust.mjs"))
}

fn convert(arguments: Vec<OsString>) -> Result<ExitCode, String> {
    let front_end = install_front_end(&cache_dir()?)?;
    let emitter = env::current_exe()
        .map_err(|error| format!("locating the ts-to-rust executable: {error}"))?;
    let node = env::var_os("TS_TO_RUST_NODE")
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "node".into());
    let status = Command::new(&node)
        .arg("-e")
        .arg(BOOTSTRAP.replace("MINIMUM", &NODE_MAJOR.to_string()))
        .arg(&front_end)
        .args(arguments)
        .env("TS_TO_RUST_EMITTER", emitter)
        // (Beside the front end, whose folder is named after its content.)
        .env("TS_TO_RUST_PACKAGE_DIR", front_end.with_file_name("packages"))
        .status()
        .map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                format!(
                    "Node.js {NODE_MAJOR} or later is needed to convert TypeScript, but `{}` was not found; install Node.js or set TS_TO_RUST_NODE to its executable",
                    node.to_string_lossy()
                )
            } else {
                format!("starting `{}`: {error}", node.to_string_lossy())
            }
        })?;
    Ok(match status.code() {
        Some(0) => ExitCode::SUCCESS,
        Some(code) => ExitCode::from(u8::try_from(code).unwrap_or(1)),
        None => ExitCode::FAILURE,
    })
}

fn main() -> ExitCode {
    let arguments: Vec<OsString> = env::args_os().skip(1).collect();
    let first = arguments.first().and_then(|argument| argument.to_str());
    let outcome = match first {
        Some("--version" | "-V") => {
            println!("ts-to-rust {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        None | Some("--help" | "-h") => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Some("emit") => emit_stdio().map(|()| ExitCode::SUCCESS),
        _ => convert(arguments),
    };
    outcome.unwrap_or_else(|error| {
        eprintln!("ts-to-rust: {error}");
        ExitCode::FAILURE
    })
}
