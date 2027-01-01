// `ts-to-rust batch`: many files in one run (src/batch.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const emitter = process.env.TS_TO_RUST_TEST_EMITTER
  ?? fileURLToPath(new URL(`../target/release/ts-to-rust-emit${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));
const run = (folder, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd: folder, encoding: 'utf8' });
  return { status, stdout, stderr };
};
function project(t, files) {
  const folder = mkdtempSync(join(tmpdir(), 'ts-to-rust-batch-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  return folder;
}
const FILES = {
  'tsconfig.json': '{ "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "strict": true } }',
  'src/area.ts': 'import { scale } from "./units/scale";\nexport const area = (w: number, h: number): number => scale(w) * scale(h);\n',
  'src/units/scale.ts': 'export function scale(value: number): number { return value * 12700; }\n',
  'src/units/names.ts': 'const names = new Map([["pt", 1]]);\nexport function add(name: string): number { names.set(name, 2); return names.size; }\n',
  'src/units/scale.test.ts': 'import { test } from "vitest";\ntest("x", () => {});\n',
  'src/node_modules/other/index.ts': 'export const other: number = "no";\n',
  'src/types.d.ts': 'declare const given: number;\n',
};

test('a batch writes each file as converting it alone does', t => {
  const folder = project(t, FILES);
  const batch = run(folder, 'batch', '--project', 'tsconfig.json', '--emitter', emitter, '--output-dir', 'out', '--report', 'report.json', '--jobs', '2', 'src');
  assert.equal(batch.stderr, '');
  assert.match(batch.stdout, /^Converted 3 of 3 files in [\d.]+ s, leaving out 1 test files\.\n$/u);
  assert.equal(batch.status, 0);
  for (const name of ['area', 'units/scale', 'units/names']) {
    const alone = run(folder, '--project', 'tsconfig.json', '--emitter', emitter, '--input', `src/${name}.ts`, '--output', 'alone.rs', '--single-file');
    assert.equal(alone.status, 0, alone.stderr);
    assert.equal(readFileSync(join(folder, 'out', name + '.rs'), 'utf8'), readFileSync(join(folder, 'alone.rs'), 'utf8'), name);
  }
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'report.json'), 'utf8')).map(({ ms, ...rest }) => [typeof ms, rest]), [
    ['number', { input: 'area.ts', status: 'converted', output: 'area.rs' }],
    ['number', { input: 'units/names.ts', status: 'converted', output: 'units/names.rs' }],
    ['number', { input: 'units/scale.ts', status: 'converted', output: 'units/scale.rs' }],
  ]);
});

test('a batch goes on past a file it refuses, and says why', t => {
  const folder = project(t, { ...FILES, 'src/bad.ts': 'export const wrong: number = "text";\n' });
  const batch = run(folder, 'batch', '--project', 'tsconfig.json', '--emitter', emitter, '--output-dir', 'out', '--jobs', '1', 'src/bad.ts', 'src/units/scale.ts');
  assert.equal(batch.status, 1);
  assert.match(batch.stdout, /^Converted 1 of 2 files/u);
  assert.match(batch.stderr, /^bad\.ts: refused\n {2}.*bad\.ts:1:14: TS2322/u);
  assert.ok(existsSync(join(folder, 'out/units/scale.rs')));
  assert.ok(!existsSync(join(folder, 'out/bad.rs')));
});

test('a batch refuses what it cannot place', t => {
  const folder = project(t, { ...FILES, 'src/units/scale.mts': 'export const one = 1;\n' });
  const given = (...args) => run(folder, 'batch', '--emitter', emitter, '--output-dir', 'out', ...args).stderr;
  assert.match(given('src/units'), /would be written to the same file as/u);
  assert.match(given('--root', 'src/units', 'src/area.ts'), /area\.ts: not under/u);
  assert.match(given('src/none.ts'), /no such file or directory/u);
  assert.match(given('src/types.d.ts'), /not a \.ts, \.mts or \.cts file/u);
  assert.match(given(), /^Usage: ts-to-rust batch/u);
  assert.match(given('--jobs', '0', 'src/area.ts'), /^Usage: ts-to-rust batch/u);
  assert.ok(!existsSync(join(folder, 'out')));
});
