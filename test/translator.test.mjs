import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
function scratch(t) {
  const root = resolve(tmpdir());
  const dir = resolve(mkdtempSync(join(root, 'ts-to-rust-test-')));
  t.after(() => {
    assert.equal(dirname(dir), root);
    assert.ok(dir.startsWith(root + sep + 'ts-to-rust-test-'));
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
function run(command, args, cwd) {
  const child = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 30_000 });
  if (child.error) throw child.error;
  return child;
}
function compile(dir, input, output = 'output.rs', ...options) {
  return run(process.execPath, [cli, '--input', input, '--output', output, ...options], dir);
}
function scaffold(dir) {
  for (const file of ['drawing.ts', 'constants.ts']) copyFileSync(join(fixtures, file), join(dir, file));
}
function successful(result) { assert.equal(result.status, 0, result.stderr); }
function f64Bits(value) {
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0, value);
  return '0x' + bytes.getBigUint64(0).toString(16);
}

test('emits byte-identical native modules from separate checkout paths', t => {
  const one = scratch(t);
  const two = scratch(t);
  for (const dir of [one, two]) {
    scaffold(dir);
    successful(compile(dir, 'drawing.ts'));
  }
  const rust = readFileSync(join(one, 'output.rs'), 'utf8');
  assert.equal(rust, readFileSync(join(two, 'output.rs'), 'utf8'));
  assert.match(rust, /pub fn wordShapeExtentPx\(px: f64\) -> f64/);
  assert.doesNotMatch(rust, /fixtures|\.ts|node_modules/);
});

test('native Rust round-tripping matches JavaScript on Word unit cases and scalar edges', t => {
  const dir = scratch(t);
  scaffold(dir);
  successful(compile(dir, 'drawing.ts', 'drawing.rs'));
  successful(compile(dir, 'constants.ts', 'scale.rs'));
  const cases = [-0, 0, 0.001, 0.06666666666666667, 0.13, 12.3456, 96, -1.33, Number.MAX_VALUE, -Infinity, Infinity, NaN];
  const extent = px => Math.floor(px * 15 + 1e-9) / 15;
  const assertions = cases.map(px => {
    const expr = 'drawing::wordShapeExtentPx(f64::from_bits(' + f64Bits(px) + '))';
    return Number.isNaN(extent(px)) ? 'assert!(' + expr + '.is_nan());'
      : 'assert_eq!(' + expr + '.to_bits(), ' + f64Bits(extent(px)) + ');';
  });
  writeFileSync(join(dir, 'test.rs'), [
    'mod drawing;', '#[allow(dead_code)] mod scale;',
    '#[test] fn matches_js() {',
    ...assertions,
    'assert_eq!(scale::TWIPS_PER_INCH, 1440.0);',
    'assert_eq!(drawing::smallerExtent(14.0, 1.0, true), 1.0);',
    'assert_eq!(drawing::smallerExtent(14.0, 1.0, false), 0.0);',
    'assert_eq!(drawing::smallerExtent(1.0, 14.0, true), 1.0);',
    'assert_eq!(drawing::remainder(-4.0, 2.0).to_bits(), 0x8000000000000000);',
    '}',
  ].join('\n'));
  const exe = join(dir, process.platform === 'win32' ? 'check.exe' : 'check');
  successful(run('rustc', ['--edition', '2021', '--test', 'test.rs', '-o', exe], dir));
  successful(run(exe, [], dir));
});

test('reports unsupported syntax and keeps the previous output untouched', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'output.rs'), 'previous output\n');
  writeFileSync(join(dir, 'unsupported.ts'), 'export function text(x: number): number { return [x].length; }\n');
  const result = compile(dir, 'unsupported.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unsupported\.ts:1:\d+: unsupported expression/);
  assert.equal(readFileSync(join(dir, 'output.rs'), 'utf8'), 'previous output\n');
});

test('rejects imported runtime side effects, TypeScript errors, and JS coercion', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'side.ts'), 'export const NUMBER = 1; console.log("not run");\n');
  writeFileSync(join(dir, 'source.ts'), "import { NUMBER } from './side';\nexport const n = 1;\n");
  let result = compile(dir, 'source.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /imported module must contain only scalar literal constants/);
  writeFileSync(join(dir, 'source.ts'), 'export function f(x: number): boolean { return x; }\n');
  result = compile(dir, 'source.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TS2322/);
  writeFileSync(join(dir, 'source.ts'), 'export function f(x: number, y: number): boolean { return x == y; }\n');
  result = compile(dir, 'source.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unsupported binary operator: ==/);
});

test('validates with a provided tsconfig without emitting JavaScript', t => {
  const dir = scratch(t);
  scaffold(dir);
  writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"noUnusedLocals":true},"include":["*.ts"]}\n');
  successful(compile(dir, 'drawing.ts', 'output.rs', '--project', 'tsconfig.json'));
});
