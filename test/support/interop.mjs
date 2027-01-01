// Harness for interop mode (--interop-package): the generated Rust needs the `rquickjs` crate, so
// it builds with Cargo in target/interop-tests, whose dependencies build once.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildFolder } from './build-folder.mjs';
import { frontEnd } from './front-end.mjs';
import { writeGenerated } from './host.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = join(repository, 'test', 'fixtures', 'interop');
// One crate per test process (test files may run at once), in a build folder that it may share with
// others (build-folder.mjs).
const app = `interop-app-${process.pid}`;
const crate = join(repository, 'target', 'interop-tests', app);
let taken;
const targetDir = () => taken ??= buildFolder(join(repository, 'target', 'interop-tests'));
process.on('exit', () => rmSync(crate, { recursive: true, force: true }));
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 600_000, windowsHide: true, ...options });
  assert.ifError(result.error);
  return result;
}

export function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout;
}

// A project with installed packages: fixture names from test/fixtures/interop, `[name, directory]`
// pairs for packages installed elsewhere (copied), or `{ name: { path: text } }` written inline.
export function workspace(t, packages) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-interop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const item of packages) {
    if (typeof item === 'string' || Array.isArray(item)) {
      const [name, source] = typeof item === 'string' ? [item, join(fixtures, item)] : item;
      cpSync(source, join(root, 'node_modules', ...name.split('/')), { recursive: true });
      continue;
    }
    for (const [name, files] of Object.entries(item)) {
      for (const [path, text] of Object.entries(files)) write(join('node_modules', name, path), text);
    }
  }
  write('tsconfig.json', TSCONFIG);
  const compile = names => frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts',
    '--output', 'generated.rs', ...names.flatMap(name => ['--interop-package', name]),
    ...(process.env.TS_TO_RUST_TEST_EMITTER ? ['--emitter', process.env.TS_TO_RUST_TEST_EMITTER] : [])]);
  return { root, write, compile, read: path => readFileSync(join(root, path), 'utf8') };
}

// The printed results of each named zero-argument export: a string, number or boolean result
// (of its promise, for an async export), or the error it throws.
// An export returning a promise is awaited (the Rust export runs the event loop until it is
// done). Each export is called from a macrotask of its own, as the Rust program starts each run.
const SHOW_JS = names => `const app = require('./bundle.cjs');
const names = ${JSON.stringify(names)};
let index = 0;
function next() {
  if (index === names.length) return;
  const name = names[index++];
  const print = line => {
    console.log(name + ': ' + line);
    setImmediate(next);
  };
  const fail = error => print('<' + error.name + ': ' + error.message + '>');
  let result;
  try {
    result = app[name]();
  } catch (error) {
    fail(error);
    return;
  }
  if (result instanceof Promise) result.then(value => print(String(value)), fail);
  else print(String(result));
}
next();
`;

function mainRust(names, more = '') {
  return [
    '#![deny(warnings)]',
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16_lossy(&self) } }',
    'impl Show for f64 { fn show(self) -> String { format!("{self}") } }',
    'impl Show for bool { fn show(self) -> String { format!("{self}") } }',
    'impl<T: Show> Show for Result<T, generated::__tsr_error::Error> { fn show(self) -> String { match self { Ok(value) => value.show(), Err(error) => format!("<{error}>") } } }',
    'fn main() {',
    ...names.map(name => `    println!("${name}: {}", generated::${name}().show());`),
    more,
    '}',
    '',
  ].join('\n');
}

// Builds the generated module with Cargo (warnings are errors, and Clippy must pass) and runs it:
// each named export, then the Rust statements `more`.
export function runRust(rust, names, more) {
  mkdirSync(join(crate, 'src'), { recursive: true });
  const manifest = join(crate, 'Cargo.toml');
  const dependency = /^\/\/ Cargo dependency: (.*)$/mu.exec(rust)?.[1];
  assert.ok(dependency, 'interop output names its Cargo dependency');
  const toml = `[package]\nname = "${app}"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n\n[dependencies]\n${dependency}\n\n[workspace]\n`;
  if (!existsSync(manifest) || readFileSync(manifest, 'utf8') !== toml) writeFileSync(manifest, toml);
  writeGenerated(join(crate, 'src'), rust);
  writeFileSync(join(crate, 'src', 'main.rs'), mainRust(names, more));
  const cargo = (command, ...rest) => success(run('cargo', [command, '--quiet', '--manifest-path', manifest,
    '--target-dir', targetDir(), ...rest]));
  cargo('clippy', '--', '-D', 'warnings');
  cargo('build');
  const executable = join(targetDir(), 'debug', process.platform === 'win32' ? `${app}.exe` : app);
  return run(executable, []);
}

// Compiles `source` with the given interop packages, and compares the Rust binary's output with
// Node running the same program (bundled with esbuild, the packages loaded by Node).
// With `atExit`, what Node prints after the last result (its 'beforeExit' and 'exit' listeners)
// is expected before that result: the Rust program's run of the last export ends there.
export async function matchesNode(t, packages, names, source, expected, { atExit = false } = {}) {
  const space = workspace(t, packages);
  space.write('entry.ts', source);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true,
    platform: 'node', format: 'cjs', logLevel: 'silent' });
  const exports = Object.keys(await import('node:module').then(({ createRequire }) =>
    createRequire(join(space.root, 'entry.ts'))('./bundle.cjs')));
  space.write('show.cjs', SHOW_JS(exports));
  let node = success(run(process.execPath, ['show.cjs'], { cwd: space.root }));
  if (atExit) {
    const lines = node.replace(/\r\n/gu, '\n').split('\n');
    const last = lines.findLastIndex(line => line.startsWith(exports.at(-1) + ': '));
    node = [...lines.slice(0, last), ...lines.slice(last + 1, -1), lines[last], ''].join('\n');
  }
  success(space.compile(names));
  const rust = success(runRust(space.read('generated.rs'), exports));
  assert.equal(atExit ? rust.replace(/\r\n/gu, '\n') : rust, node);
  if (expected) assert.equal(rust.replace(/\r\n/gu, '\n'), expected);
  return space;
}
