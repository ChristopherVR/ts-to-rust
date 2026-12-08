import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { analyzeFile } from '../src/transpile.mjs';

function fixture(t) {
  const tmp = resolve(tmpdir());
  const dir = mkdtempSync(join(tmp, 'ts-to-rust-resolver-'));
  t.after(() => {
    assert.equal(dirname(dir), tmp);
    assert.match(dir, /ts-to-rust-resolver-[A-Za-z0-9]+$/u);
    rmSync(dir, { recursive: true, force: true });
  });
  function write(name, value) {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  }
  const project = write('tsconfig.json', {
    compilerOptions: { moduleResolution: 'Bundler', customConditions: ['browser'] }, include: ['entry.ts'],
  });
  const pkg = 'node_modules/@fixtures/metrics/';
  function descriptor(exports, extra = {}) {
    write(pkg + 'package.json', { name: '@fixtures/metrics', type: 'module', exports, ...extra });
  }
  descriptor({ './rates': { browser: './browser.ts', default: './fallback.ts' } });
  write(pkg + 'browser.ts', "import { SEVEN } from './data';\nexport function rate(): number { return SEVEN; }\n");
  write(pkg + 'data.ts', 'export const SEVEN = 7;\n');
  write(pkg + 'fallback.ts', 'export function rate(): number { return 11; }\n');
  const input = write('entry.ts', "export { rate } from '@fixtures/metrics/rates';\n");
  const run = (allowed = true) => analyzeFile(input, project, { allowPackages: allowed ? ['@fixtures/metrics'] : [] });
  return { write, descriptor, pkg, run };
}

test('finds named exports with an exact ESM condition and validates the transitive package source', t => {
  const { run } = fixture(t);
  assert.throws(() => run(false), /bare dependency.*--allow-package/);
  const ir = run();
  assert.equal(ir.items.find(item => !item.exported).body[0].value.value.value, '7');
  assert.ok(ir.items.some(item => item.name === 'rate' && item.exported));
});

test('rejects a checker-only conditional source and a runtime JS branch', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({ './rates': { types: './only-types.d.ts', browser: './browser.ts' } });
  write(pkg + 'only-types.d.ts', 'export declare function rate(): number;\n');
  assert.throws(run, /checker and runtime package targets differ/);
  descriptor({ './rates': { browser: './browser.js' } });
  assert.throws(run, /not an explicit TypeScript source target/);
});

test('resolves exact project imports metadata, without trusting package side effects', t => {
  const { run, write } = fixture(t);
  write('package.json', { name: 'sandbox', type: 'module', imports: { '#private': { browser: './chosen.ts', default: './other.ts' } } });
  write('chosen.ts', 'export const limit = 15;\n');
  write('other.ts', 'export const limit = 29;\n');
  write('entry.ts', "export { limit } from '#private';\n");
  assert.deepEqual(run(false).items[0].value, { kind: 'literal', type: 'f64', value: '15' });
  write('chosen.ts', 'export const limit = 15;\nconsole.log("side effect");\n');
  assert.throws(() => run(false), /unsupported top-level syntax or module side effect/);
});

test('rejects ESM into CommonJS metadata and legacy browser remapping', t => {
  const { run, descriptor } = fixture(t);
  descriptor({ './rates': './browser.ts' }, { type: 'commonjs' });
  assert.throws(run, /must declare an ESM type/);
  descriptor({ './rates': './browser.ts' }, { browser: { './browser.ts': './fallback.ts' } });
  assert.throws(run, /legacy browser remapping/);
});

test('does not rely on bundler extension ordering for internal package dependencies', t => {
  const { run, write, pkg } = fixture(t);
  write(pkg + 'data.js', 'export const SEVEN = 100;\n');
  assert.throws(run, /ambiguous extensionless package dependency/);
});

test('rejects directory export targets even when TypeScript accepts declarations', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({ './rates': { types: './only-types.d.ts', browser: './directory.ts' } });
  write(pkg + 'only-types.d.ts', 'export declare function rate(): number;\n');
  write(pkg + 'directory.ts/contents.txt', 'not an implementation');
  assert.throws(run, /selected package target source must be a regular file/);
});

test('does not follow package metadata symlinks outside package scope', t => {
  const { run, write, pkg } = fixture(t);
  const data = { name: '@fixtures/metrics', type: 'module', exports: { './rates': './browser.ts' } };
  const manifest = write(pkg + 'package.json', data);
  const foreign = write('foreign-package.json', data);
  unlinkSync(manifest);
  try {
    symlinkSync(foreign, manifest, 'file');
  } catch (error) {
    if (error.code === 'EPERM' && process.platform === 'win32') {
      t.skip('Windows symlink creation is not enabled');
      return;
    }
    throw error;
  }
  assert.throws(run, /package metadata escapes its package directory/);
});

test('selects exact entries, longest prefixes, then longest suffixes in export patterns', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({
    './*': './missing/*.ts',
    './api/*': './missing/*.ts',
    './api/*.js': { browser: './src/*/rate*.ts', default: './missing/*.ts' },
    './api/literal.js': './exact.ts',
  });
  write(pkg + 'src/zone/north/ratezone/north.ts', 'export const rate = 19;');
  write(pkg + 'exact.ts', 'export const rate = 37;');
  write('entry.ts', "export { rate } from '@fixtures/metrics/api/zone/north.js';");
  assert.equal(run().items[0].value.value, '19');
  write('entry.ts', "export { rate } from '@fixtures/metrics/api/literal.js';");
  assert.equal(run().items[0].value.value, '37');
});

test('a null pattern or exact entry blocks wider patterns', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({ './*': './browser.ts', './private/*': null, './forbidden': null });
  write(pkg + 'private/secret.ts', 'export const rate = 25;');
  write('entry.ts', "export { rate } from '@fixtures/metrics/private/secret';");
  assert.throws(run, /cannot find module|package map blocks this subpath/i);
  write('entry.ts', "export { rate } from '@fixtures/metrics/forbidden';");
  assert.throws(run, /cannot find module|package map blocks this subpath/i);
});

test('rejects wildcard targets when TypeScript and the runtime select different implementations', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({ './*': { types: './types/*.d.ts', browser: './src/*.ts' } });
  write(pkg + 'types/rates.d.ts', 'export declare const rate: number;');
  write(pkg + 'src/rates.ts', 'export const rate = 19;');
  assert.throws(run, /checker and runtime package targets differ/);
});
