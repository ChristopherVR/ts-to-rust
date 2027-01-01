// Harness for the host platform layer: generated Rust that uses host APIs needs the crates its
// header lists, so it builds with Cargo in a crate per test process (target/host-tests/app-<pid>)
// in one of a few shared build folders (build-folder.mjs), so the dependencies build once in each and
// test files can run in parallel; its output is compared with Node running the same program.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { splitProgram } from '../../src/layout.mjs';
import { buildFolder } from './build-folder.mjs';
import { frontEnd } from './front-end.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const here = fileURLToPath(new URL('.', import.meta.url));
const appName = `host-app-${process.pid}`;
const crate = join(repository, 'target', 'host-tests', appName);
let taken;
const targetDir = () => taken ??= buildFolder(join(repository, 'target', 'host-tests'));
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022', 'DOM', 'DOM.Iterable', 'DOM.AsyncIterable'] },
include: ['*.ts'] });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 900_000, windowsHide: true, ...options });
  assert.ifError(result.error);
  return result;
}

// The current environment variables with `env`'s (an undefined value removes one).
function withEnv(env) {
  const merged = { ...process.env, ...env };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return merged;
}

// The base URL of a local HTTP server for the test (test/support/http-fixture.mjs), stopped
// after it. It runs as a child process, because the programs under test run synchronously here.
export async function httpFixture(t) {
  const child = spawn(process.execPath, [join(here, 'http-fixture.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const [line] = await once(child.stdout, 'data');
  return String(line).trim();
}

export function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout;
}

// `options` are further command line options for the conversion (`--target browser`).
export function workspace(t, options = []) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-host-'));
  if (!process.env.TS_TO_RUST_KEEP) t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write('tsconfig.json', TSCONFIG);
  const compile = () => frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    ...(process.env.TS_TO_RUST_TEST_EMITTER ? ['--emitter', process.env.TS_TO_RUST_TEST_EMITTER] : []), ...options]);
  const read = path => readFileSync(join(root, path), 'utf8');
  return { root, write, compile, read, exists: path => existsSync(join(root, path)),
    run: (command, args) => run(command, args, { cwd: root }) };
}

// Each named export takes no arguments and returns (a promise of) a string, number or boolean;
// a thrown error or rejection prints as `<name: message>`.
// The script is an ES module, as `entry.ts` is when Node.js runs it (docs/language/async.md#built-ins):
// Node.js evaluates an ES module in a promise job, so the promise jobs the first call queues run
// before its `process.nextTick` callbacks, as in the compiled program. (A CommonJS script would
// run its ticks first.)
export const SHOW_JS = names => `import { createRequire } from 'node:module';
const app = createRequire(import.meta.url)('./bundle.cjs');
for (const name of ${JSON.stringify(names)}) {
  let line;
  try { line = String(await app[name]()); } catch (error) { line = '<' + error.name + ': ' + error.message + '>'; }
  console.log(name + ': ' + line);
}
`;

function mainRust(names) {
  return [
    '#![deny(warnings)]',
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16_lossy(&self) } }',
    'impl Show for f64 { fn show(self) -> String { format!("{self}") } }',
    'impl Show for bool { fn show(self) -> String { format!("{self}") } }',
    'impl<T: Show, E: std::fmt::Display> Show for Result<T, E> { fn show(self) -> String { match self { Ok(value) => value.show(), Err(error) => format!("<{error}>") } } }',
    'fn main() {',
    ...names.map(name => `    println!("${name}: {}", generated::${name}().show());`),
    '}',
    '',
  ].join('\n');
}

// The `[dependencies]` lines of the generated module's `.deps.toml` (none when it needs none;
// the wasm32-only section does not apply to these native builds).
export function dependencies(space) {
  if (!space.exists('generated.deps.toml')) return [];
  return nativeDependencies(space.read('generated.deps.toml'));
}

// The dependency lines of a `.deps.toml` a native build needs: `[dependencies]`, the section for
// targets other than wasm32 and the one for this operating system's family.
export function nativeDependencies(toml) {
  const family = process.platform === 'win32' ? 'windows' : 'unix';
  const sections = ['[dependencies]', `[target.'cfg(not(target_arch = "wasm32"))'.dependencies]`,
    `[target.'cfg(${family})'.dependencies]`];
  const lines = [];
  let taken = false;
  for (const line of toml.split(/\r?\n/u)) {
    if (line.startsWith('[')) taken = sections.includes(line);
    else if (taken && line.trim() && !line.startsWith('#')) lines.push(line);
  }
  return lines;
}

// Builds the generated module with Cargo (warnings are errors, and Clippy must pass) and runs it.
// It runs in `cwd` (by default the current directory), once for each of `envs` (environment
// variables added to the current ones); the result is the run's, or with `envs` the runs'.
export function runRust(rust, deps, names, cwd = undefined, envs = undefined) {
  return runRustMain(rust, deps, mainRust(names), cwd, envs);
}

// Writes the program to `generated.rs` in `directory`. TS_TO_RUST_TEST_SPLIT=1 writes it as the command
// line does by default, with its runtime in files of its own.
export function writeGenerated(directory, rust) {
  const { code, files } = process.env.TS_TO_RUST_TEST_SPLIT === '1' ? splitProgram(rust, 'generated') : { code: rust, files: [] };
  writeFileSync(join(directory, 'generated.rs'), code);
  for (const [path, text] of files) {
    const file = join(directory, 'generated', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

// Builds the program of `runRustMain` without running it: the path of its executable, which the
// next build replaces.
export function buildRustMain(rust, deps, main) {
  mkdirSync(join(crate, 'src'), { recursive: true });
  const manifest = join(crate, 'Cargo.toml');
  const toml = `[package]\nname = "${appName}"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n\n[dependencies]\n${deps.join('\n')}\n\n[workspace]\n`;
  if (!existsSync(manifest) || readFileSync(manifest, 'utf8') !== toml) writeFileSync(manifest, toml);
  writeGenerated(join(crate, 'src'), rust);
  writeFileSync(join(crate, 'src', 'main.rs'), main);
  const cargo = (command, ...rest) => success(run('cargo', [command, '--quiet', '--manifest-path', manifest,
    '--target-dir', targetDir(), ...rest]));
  cargo('clippy', '--', '-D', 'warnings');
  cargo('build');
  const executable = join(targetDir(), 'debug', process.platform === 'win32' ? `${appName}.exe` : appName);
  return executable;
}

// `runRust` with the crate's `main.rs` given (`mod generated;` and a `main` calling it).
export function runRustMain(rust, deps, main, cwd = undefined, envs = undefined) {
  const executable = buildRustMain(rust, deps, main);
  if (envs) return envs.map(env => run(executable, [], { cwd, env: withEnv(env) }));
  return run(executable, [], { cwd });
}

// Compiles `source` and compares the Rust binary's output with Node running the same program
// (bundled with esbuild). Returns the workspace and the printed lines. `modules` maps further
// file names to their source, for programs of several modules.
export async function matchesNode(t, source, expected, modules = {}) {
  const space = workspace(t);
  space.write('entry.ts', source);
  for (const [path, text] of Object.entries(modules)) space.write(path, text);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true,
    platform: 'node', format: 'cjs', logLevel: 'silent' });
  const exports = Object.keys(createRequire(join(space.root, 'entry.ts'))('./bundle.cjs'));
  space.write('show.mjs', SHOW_JS(exports));
  const nodeRun = run(process.execPath, ['show.mjs'], { cwd: space.root });
  const node = success(nodeRun);
  success(space.compile());
  // Both run in the workspace, so they see the same current directory.
  const rustRun = runRust(space.read('generated.rs'), dependencies(space), exports, space.root);
  const rust = success(rustRun);
  assert.equal(rust, node);
  if (expected) assert.equal(rust.replace(/\r\n/gu, '\n'), expected);
  return { space, lines: rust.replace(/\r\n/gu, '\n').trim().split('\n'),
    stderr: rustRun.stderr, nodeStderr: nodeRun.stderr };
}

// `matchesNode` with the programs run once for each of `envs` (environment variables such as
// `TZ`, added to the current ones).
export async function matchesNodeIn(t, source, envs) {
  const space = workspace(t);
  space.write('entry.ts', source);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true,
    platform: 'node', format: 'cjs', logLevel: 'silent' });
  const exports = Object.keys(createRequire(join(space.root, 'entry.ts'))('./bundle.cjs'));
  space.write('show.mjs', SHOW_JS(exports));
  success(space.compile());
  const runs = runRust(space.read('generated.rs'), dependencies(space), exports, space.root, envs);
  // Each run's stderr and Node.js's, for tests that compare them.
  space.stderrs = envs.map((env, index) => {
    const nodeRun = run(process.execPath, ['show.mjs'], { cwd: space.root, env: withEnv(env) });
    assert.equal(success(runs[index]), success(nodeRun), JSON.stringify(env));
    return { env, stderr: runs[index].stderr, nodeStderr: nodeRun.stderr };
  });
  return space;
}
