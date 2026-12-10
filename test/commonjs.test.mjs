import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
const require = createRequire(import.meta.url);

function fixture(t, files, compilerOptions = { module: 'NodeNext', moduleResolution: 'NodeNext' }) {
  const parent = resolve(tmpdir());
  const root = resolve(mkdtempSync(join(parent, 'ts-rust-cjs-')));
  t.after(() => {
    assert.equal(dirname(root), parent);
    rmSync(root, { recursive: true, force: true });
  });
  for (const [name, source] of Object.entries(files)) writeFileSync(join(root, name), source);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { target: 'ES2022', strict: true, ...compilerOptions },
  }));
  return root;
}

function run(root, command, args) {
  const child = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
  if (child.error) throw child.error;
  return child;
}

function succeeded(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function compile(root, input) {
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  return run(root, process.execPath, [cli, '--project', 'tsconfig.json', '--input', input,
    '--output', 'generated.rs', ...(emitter ? ['--emitter', emitter] : [])]);
}

test('checked CommonJS imports match the same sources emitted by TypeScript and bundled by esbuild', async t => {
  const root = fixture(t, {
    'entry.cts': "import units = require('./units.cjs');\n"
      + "import adjust = require('./adjust.cjs');\n"
      + "import scale = require('./scale.cjs');\n"
      + 'export function compute(x: number): number { return units.add(x) + adjust(scale); }\n',
    'units.cts': 'const delta = 3; export { delta };\n'
      + 'export function add(x: number): number { return x + delta; }\n',
    'adjust.cts': 'function doubleIt(x: number): number { return x * 2; } export = doubleIt;\n',
    'scale.cts': 'const factor = 10; export = factor;\n',
  });
  succeeded(run(root, process.execPath, [tsc, '--outDir', 'js']));
  const expected = require(join(root, 'js/entry.cjs')).compute(7);
  assert.equal(expected, 30);
  await build({ absWorkingDir: root, entryPoints: ['entry.cts'], outfile: 'esbuild.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  assert.equal(require(join(root, 'esbuild.cjs')).compute(7), expected);
  succeeded(compile(root, 'entry.cts'));
  writeFileSync(join(root, 'main.rs'), 'mod generated; fn main() { println!("{}", generated::compute(7.0)); }\n');
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  succeeded(run(root, 'rustc', ['--edition=2024', 'main.rs', '-o', executable]));
  assert.equal(Number(succeeded(run(root, executable, []))), expected);
});

test('an ESM entry can opt into a checked CommonJS dependency with an explicit require', t => {
  const root = fixture(t, {
    'entry.mts': "import scale = require('./scale.cjs');\nexport function scaleUp(x: number): number { return x * scale; }",
    'scale.cts': 'const scale = 10; export = scale;',
  });
  succeeded(run(root, process.execPath, [tsc, '--outDir', 'js']));
  const expected = succeeded(run(root, process.execPath, ['--input-type=module', '-e',
    "import { scaleUp } from './js/entry.mjs'; console.log(scaleUp(3));"]));
  succeeded(compile(root, 'entry.mts'));
  writeFileSync(join(root, 'main.rs'), 'mod generated; fn main() { println!("{}", generated::scaleUp(3.0)); }\n');
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  succeeded(run(root, 'rustc', ['--edition=2024', 'main.rs', '-o', executable]));
  assert.equal(succeeded(run(root, executable, [])), expected);
});

test('CommonJS scalar entry exports are emitted as public Rust declarations', t => {
  const root = fixture(t, { 'entry.cts': 'const value: number = 42; export = value;' });
  succeeded(compile(root, 'entry.cts'));
  const generated = readFileSync(join(root, 'generated.rs'), 'utf8');
  assert.match(generated, /pub const VALUE: f64 = 42_f64;/u);
  assert.match(generated, /pub use self::VALUE as value;/u);
  writeFileSync(join(root, 'main.rs'), 'mod generated; fn main() { assert_eq!(generated::VALUE, generated::value); println!("{}", generated::value); }\n');
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  succeeded(run(root, 'rustc', ['--edition=2024', 'main.rs', '-o', executable]));
  assert.equal(succeeded(run(root, executable, [])), '42');
});

test('unsupported CommonJS initialization and ESM interop fail without overwriting output', async t => {
  const cases = [
    { root: 'entry.cts', files: { 'entry.cts': 'let live = 7; export = live;' }, error: /exporting mutable module state/u },
    { root: 'entry.cts', files: { 'entry.cts': 'export = { value: 7 };' }, error: /static CommonJS export =/u },
    { root: 'entry.cts', files: { 'entry.cts': 'const module = 42; export = module;' }, error: /CommonJS module wrapper/u },
    { root: 'entry.cts', files: { 'entry.cts': 'const Object = 42; export { Object };' }, error: /CommonJS module wrapper/u },
    { root: 'entry.cts', files: { 'entry.cts': 'const flag = true; export { flag as __esModule };' }, error: /reserved CommonJS export name/u },
    { root: 'entry.cts', files: { 'entry.cts': 'export const __proto__ = 9;' }, error: /reserved CommonJS export name/u },
    { root: 'entry.cts', files: {
      'entry.cts': "import nested = require('./nested.cjs'); export const ok = 1;",
      'nested.cts': "export const value = 7; console.log(value);",
    }, error: /module side effect/u },
    { root: 'entry.mts', files: {
      'entry.mts': "import { value } from './nested.cjs'; export function get(): number { return value; }",
      'nested.cts': 'export const value = 7;',
    }, error: /ESM loading of CommonJS/u },
    { root: 'entry.cts', files: {
      'entry.cts': "import nested = require('./nested.cjs'); export const ok = 1;",
      'nested.cts': "import entry = require('./entry.cjs'); export const value = 7;",
    }, error: /cyclic value imports through CommonJS/u },
  ];
  for (const [index, { root: entry, files, error }] of cases.entries()) {
    await t.test(String(index + 1), child => {
      const root = fixture(child, files);
      writeFileSync(join(root, 'generated.rs'), 'previous output');
      const result = compile(root, entry);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, error);
      assert.equal(readFileSync(join(root, 'generated.rs'), 'utf8'), 'previous output');
    });
  }
});
