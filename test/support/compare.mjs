// Shared harness: compile a TypeScript module with Node (esbuild) and with ts-to-rust, run each
// named zero-argument export that returns a string, and compare the outputs line by line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { frontEnd } from './front-end.mjs';
import { nativeDependencies, runRustMain, writeGenerated } from './host.mjs';

const require = createRequire(import.meta.url);
// Collects garbage: Node.js does not count what `Intl` objects hold outside its heap, so a program
// that makes thousands of them would take gigabytes.
setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc');
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

export function workspace(t, prefix = 'ts-rust-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  // Windows can briefly retain an executable handle after the child exits.
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  const read = path => readFileSync(join(root, path), 'utf8');
  write('tsconfig.json', TSCONFIG);
  // `options` are further command line options (`--target browser`).
  const compile = (options = []) => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : []), ...options]);
  };
  return { root, run, write, read, compile };
}

export function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

// Each name is an exported `(): string` function. Results must match Node's exactly, and the
// generated Rust must build warning-free under strict Clippy.
// `modules` maps further file names to their source, for programs of several modules.
// `compilerOptions` override the strict defaults in tsconfig.json (`{ noUncheckedIndexedAccess: false }`).
export async function compareStrings(t, source, names, modules = {}, awaited = false, compilerOptions = {}) {
  const { root, run, write, read, compile } = workspace(t);
  if (Object.keys(compilerOptions).length) {
    const config = JSON.parse(read('tsconfig.json'));
    Object.assign(config.compilerOptions, compilerOptions);
    write('tsconfig.json', JSON.stringify(config));
  }
  write('entry.ts', source);
  for (const [path, text] of Object.entries(modules)) write(path, text);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const expected = [];
  for (const name of names) {
    expected.push(JSON.stringify(awaited ? await js[name]() : js[name]()));
    if (source.includes('Intl.') || source.includes('toLocale')) collect();
  }
  success(compile());
  const rust = read('generated.rs');
  writeGenerated(root, rust);
  const main = [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    // A function calling owned function values is fallible: it returns a Result.
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { format!("{:?}", String::from_utf16_lossy(&self)) } }',
    'impl<E> Show for Result<Vec<u16>, E> { fn show(self) -> String { match self { Ok(units) => units.show(), Err(_) => String::from("<error>") } } }',
    'fn show(value: impl Show) -> String { value.show() }',
    'fn main() {',
    ...names.map(name => `    println!("{}", show(generated::${name}()));`),
    '}',
  ].join('\n');
  // A module that uses crates (the `// Cargo dependency:` lines the command line writes to
  // `generated.deps.toml`, such as jiff for the host's time zone) builds with Cargo.
  const deps = existsSync(join(root, 'generated.deps.toml')) ? nativeDependencies(read('generated.deps.toml')) : [];
  if (deps.length) {
    assert.deepEqual(success(runRustMain(rust, deps, `#![deny(warnings)]\n${main}\n`)).trim().split(/\r?\n/u), expected);
    return;
  }
  write('main.rs', main);
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
}

// As `compareStrings`, where exports may also be async functions resolving to a string: Node
// awaits each in turn; the compiled export runs the event loop until its promise settles.
export function compareAwaited(t, source, names, modules = {}) {
  return compareStrings(t, source, names, modules, true);
}

// Each case must fail to compile with the given message and leave earlier output in place.
export function rejects(t, cases, prefix = '', compilerOptions = {}) {
  return Promise.all(cases.map(([label, source, expected, modules = {}]) => t.test(label, child => {
    const { write, read, compile } = workspace(child);
    const config = JSON.parse(read('tsconfig.json'));
    Object.assign(config.compilerOptions, compilerOptions);
    write('tsconfig.json', JSON.stringify(config));
    write('entry.ts', prefix + source);
    for (const [path, text] of Object.entries(modules)) write(path, text);
    write('generated.rs', 'previous output');
    const result = compile();
    assert.notEqual(result.status, 0, 'expected a conversion error');
    assert.match(result.stderr, expected);
    assert.equal(read('generated.rs'), 'previous output');
  })));
}
