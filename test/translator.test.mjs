import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeFile } from '../src/transpile.mjs';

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
  for (const file of ['signals.ts', 'constants.ts', 'finance.ts', 'policy.ts']) copyFileSync(join(fixtures, file), join(dir, file));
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
    successful(compile(dir, 'signals.ts'));
  }
  const rust = readFileSync(join(one, 'output.rs'), 'utf8');
  assert.equal(rust, readFileSync(join(two, 'output.rs'), 'utf8'));
  assert.match(rust, /pub fn quantize_signal\(reading: f64\) -> f64/);
  assert.doesNotMatch(rust, /fixtures|\.ts|node_modules/);
});

test('native Rust round-tripping matches JavaScript on signal quantization boundaries and scalar edges', t => {
  const dir = scratch(t);
  scaffold(dir);
  successful(compile(dir, 'signals.ts', 'signals.rs'));
  successful(compile(dir, 'constants.ts', 'scale.rs'));
  const cases = [-0, 0, 0.001, 0.06666666666666667, 0.13, 12.3456, 96, -1.33, Number.MAX_VALUE, -Infinity, Infinity, NaN];
  const extent = px => Math.floor(px * 15 + 1e-9) / 15;
  const assertions = cases.map(px => {
    const expr = 'signals::quantizeSignal(f64::from_bits(' + f64Bits(px) + '))';
    return Number.isNaN(extent(px)) ? 'assert!(' + expr + '.is_nan());'
      : 'assert_eq!(' + expr + '.to_bits(), ' + f64Bits(extent(px)) + ');';
  });
  writeFileSync(join(dir, 'test.rs'), [
    'mod signals;', '#[allow(dead_code)] mod scale;',
    '#[test] fn matches_js() {',
    ...assertions,
    'assert_eq!(scale::SIGNAL_STEPS, 240.0);',
    'assert_eq!(signals::remainder(-4.0, 2.0).to_bits(), 0x8000000000000000);',
    '}',
  ].join('\n'));
  const exe = join(dir, process.platform === 'win32' ? 'check.exe' : 'check');
  successful(run('rustc', ['--edition', '2021', '--test', 'test.rs', '-o', exe], dir));
  successful(run(exe, [], dir));
});

test('reports unsupported syntax and keeps the previous output untouched', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'output.rs'), 'previous output\n');
  writeFileSync(join(dir, 'unsupported.ts'), 'function tag(parts: TemplateStringsArray, ...values: number[]): string { return parts[0] ?? ""; }\nexport function text(x: number): number { return tag`a${x}`.length; }\n');
  const result = compile(dir, 'unsupported.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unsupported\.ts:\d+:\d+: unsupported/);
  assert.equal(readFileSync(join(dir, 'output.rs'), 'utf8'), 'previous output\n');
});

test('rejects imported runtime side effects, TypeScript errors, and JS coercion', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'side.ts'), 'export const NUMBER = 1; console.log("not run");\n');
  writeFileSync(join(dir, 'source.ts'), "import { NUMBER } from './side';\nexport const n = 1;\n");
  let result = compile(dir, 'source.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unsupported top-level syntax or module side effect/);
  writeFileSync(join(dir, 'source.ts'), 'export function f(x: number): boolean { return x; }\n');
  result = compile(dir, 'source.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TS2322/);
  writeFileSync(join(dir, 'source.ts'), 'export function f(x: number | undefined, y: number | null): boolean { return x == y; }\n');
  result = compile(dir, 'source.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unsupported binary operator: ==/);
});

test('validates with a provided tsconfig without emitting JavaScript', t => {
  const dir = scratch(t);
  scaffold(dir);
  writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"noUnusedLocals":true},"include":["*.ts"]}\n');
  successful(compile(dir, 'signals.ts', 'output.rs', '--project', 'tsconfig.json'));
});

test('native finance calculations and decision rules agree with the JavaScript reference', t => {
  const dir = scratch(t);
  scaffold(dir);
  successful(compile(dir, 'finance.ts', 'finance.rs'));
  successful(compile(dir, 'policy.ts', 'policy.rs'));
  function reference(principal, rate, periods, cap) {
    let balance = principal;
    let elapsed = 0;
    while (elapsed < periods) {
      elapsed += 1;
      if (balance >= cap) break;
      if (rate === 0) continue;
      balance *= 1 + rate;
    }
    return balance;
  }
  const number = value => 'f64::from_bits(' + f64Bits(value) + ')';
  const cases = [[100, 0.04, 5, 1000], [100, 0, 4, 1000], [100, 0.04, 6, 101], [-1, -0.1, 12, 100], [2, 0.1, 0, 10]];
  const assertions = cases.map(args => 'assert_eq!(finance::compoundBalance(' + args.map(number).join(', ')
    + ').to_bits(), ' + f64Bits(reference(...args)) + ');');
  writeFileSync(join(dir, 'families.rs'), [
    'mod finance; mod policy;',
    '#[test] fn matches_js() {',
    ...assertions,
    'assert!(policy::qualifies(10.0, 10.0, true));',
    'assert!(!policy::qualifies(10.0, 10.0, false));',
    'assert!(!policy::qualifies(f64::NAN, 10.0, true));',
    '}',
  ].join('\n'));
  const exe = join(dir, process.platform === 'win32' ? 'families.exe' : 'families');
  successful(run('rustc', ['--edition', '2021', '--test', 'families.rs', '-o', exe], dir));
  successful(run(exe, [], dir));
});

test('rejects byte-view truthiness and module mutations', t => {
  const dir = scratch(t);
  for (const [typeScript, diagnostic] of [
    ['export function f(b: Uint8Array): number { while (b) { break; } return 0; }', /condition requires a boolean, number, bigint or string/],
    ['export let global = 1;', /exporting mutable module state/],
  ]) {
    writeFileSync(join(dir, 'source.ts'), typeScript);
    const result = compile(dir, 'source.ts');
    assert.equal(result.status, 1);
    assert.match(result.stderr, diagnostic);
  }
});

test('resolves configured aliases, namespace references and nested re-exports to native functions', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"baseUrl":".","paths":{"@calc/*":["./*"]}},"include":["*.ts"]}\n');
  writeFileSync(join(dir, 'values.ts'), 'export const MULTIPLIER = 2.5;\nexport interface Context { name: string }\n');
  writeFileSync(join(dir, 'helpers.ts'), "import { MULTIPLIER } from '@calc/values';\nexport function doubleScale(value: number): number { return value * MULTIPLIER; }\n");
  writeFileSync(join(dir, 'barrel.ts'), "export * from './helpers';\nexport { MULTIPLIER as RATE } from './values';\nexport type { Context } from './values';\n");
  writeFileSync(join(dir, 'entry.ts'), "import * as Rates from '@calc/barrel';\nimport type { Context } from './values';\nexport { doubleScale as scale } from './barrel';\nexport function convert(input: number): number { return Rates.doubleScale(input) + Rates.RATE; }\n");
  successful(compile(dir, 'entry.ts', 'native.rs', '--project', 'tsconfig.json'));
  writeFileSync(join(dir, 'check.rs'), 'mod native; #[test] fn aliases() { assert_eq!(native::scale(4.0), 10.0); assert_eq!(native::convert(4.0), 12.5); }');
  const exe = join(dir, process.platform === 'win32' ? 'check.exe' : 'check');
  successful(run('rustc', ['--edition', '2021', '--test', 'check.rs', '-o', exe], dir));
  successful(run(exe, [], dir));
});

test('rejects side effects on requested barrels, effects-only imports and value import cycles', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'leaf.ts'), 'export const LEAF = 5;\n');
  writeFileSync(join(dir, 'barrel.ts'), "export { LEAF } from './leaf';\nconsole.log('effect that must not be dropped');\n");
  writeFileSync(join(dir, 'entry.ts'), "import { LEAF } from './barrel';\nexport function f(): number { return LEAF; }\n");
  let result = compile(dir, 'entry.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /barrel\.ts:2:1: unsupported top-level syntax or module side effect/);
  writeFileSync(join(dir, 'entry.ts'), "import './barrel';\nexport const FLAG = true;\n");
  result = compile(dir, 'entry.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /barrel\.ts:2:1: unsupported top-level syntax or module side effect/);
  // A cycle whose module reads another's binding while loading (a TDZ error in JavaScript).
  writeFileSync(join(dir, 'entry.ts'), "import { next } from './cycle';\nexport const BASE = 1;\nexport function origin(): number { return next(); }\n");
  writeFileSync(join(dir, 'cycle.ts'), "import { BASE } from './entry';\nconst START = BASE + 1;\nexport function next(): number { return START; }\n");
  result = compile(dir, 'entry.ts');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /part of an import cycle/);
});

test('analyzer directly validates the resolved graph and omits explicit type-only exports from IR', t => {
  const dir = scratch(t);
  const source = join(dir, 'entry.ts');
  const tsconfig = join(dir, 'tsconfig.json');
  writeFileSync(tsconfig, '{"compilerOptions":{"paths":{"@local/*":["./*"]}},"include":["*.ts"]}\n');
  writeFileSync(join(dir, 'leaf.ts'), 'export const Scalar = 2;\nexport function floorValue(value: number): number { return Math.floor(value); }\n');
  writeFileSync(join(dir, 'barrel.ts'), "export * from './leaf';\n");
  writeFileSync(source, "import * as lib from '@local/barrel';\nexport { floorValue as floor } from './barrel';\nexport type { Scalar } from './barrel';\nexport function evaluate(input: number): number { return lib.floorValue(input) + lib.Scalar; }\n");
  const ir = analyzeFile(source, tsconfig);
  assert.equal(ir.version, 1);
  assert.deepEqual(ir.items.filter(item => item.exported).map(item => item.name).sort(), ['evaluate', 'floor']);
  const call = ir.items.find(item => item.name === 'floor').body[0].value;
  assert.equal(call.kind, 'call');
  assert.match(call.name, /^__tsr_m\d+_floorValue$/);
  writeFileSync(source, "export type * from './leaf';\nexport const enabled = true;\n");
  assert.deepEqual(analyzeFile(source, tsconfig).items.map(item => item.name), ['enabled']);
  writeFileSync(join(dir, 'barrel.ts'), "export { Scalar } from './leaf';\nconsole.log('unexpected runtime effect');\n");
  writeFileSync(source, "import { Scalar } from './barrel';\nexport function evaluate(): number { return Scalar; }\n");
  assert.throws(() => analyzeFile(source, tsconfig), /barrel\.ts:2:1: unsupported top-level syntax or module side effect/);
});

test('native Rust matches JavaScript Math.min/max for all scalar arities and edge values', t => {
  const dir = scratch(t);
  const source = `
export const __tsr_extremum_accumulator = 11;
export const __tsr_extremum_next = 23;
export function lower(a: number, b: number, c: number): number { return Math.min(a, b, c); }
export function upper(a: number, b: number, c: number): number { return Math.max(a, b, c); }
export function singleton(a: number): number { return Math.min(a); }
export function emptyMin(): number { return Math.min(); }
export function emptyMax(): number { return Math.max(); }
export function nested(a: number, b: number): number { return Math.min(Math.max(a, -0), b); }
`;
  writeFileSync(join(dir, 'extrema.ts'), source);
  successful(compile(dir, 'extrema.ts'));
  const generated = readFileSync(join(dir, 'output.rs'), 'utf8');
  assert.match(generated, /\|__tsr_extremum_accumulator_, __tsr_extremum_next_\|/);

  const args = [
    [-0, 0, -0], [0, -0, 0], [0, 0, 0], [-0, -0, -0],
    [1, -2, 3], [3, 1, -2], [Number.MAX_VALUE, Number.MIN_VALUE, -Number.MIN_VALUE],
    [-Infinity, Infinity, 0], [-Infinity, -Infinity, -Infinity], [Infinity, Infinity, Infinity],
    [NaN, 1, 2], [1, NaN, 2], [1, 2, NaN],
  ];
  const number = value => 'f64::from_bits(' + f64Bits(value) + ')';
  const check = (functionName, values, expected) => {
    const rust = 'output::' + functionName + '(' + values.map(number).join(', ') + ')';
    return Number.isNaN(expected) ? 'assert!(' + rust + '.is_nan());'
      : 'assert_eq!(' + rust + '.to_bits(), ' + f64Bits(expected) + ');';
  };
  const checks = args.flatMap(values => [
    check('lower', values, Math.min(...values)),
    check('upper', values, Math.max(...values)),
    check('nested', values.slice(0, 2), Math.min(Math.max(values[0], -0), values[1])),
  ]);
  for (const value of [-0, 0, -Infinity, Infinity, NaN]) {
    checks.push(check('singleton', [value], Math.min(value)));
  }
  checks.push(check('emptyMin', [], Math.min()), check('emptyMax', [], Math.max()));
  writeFileSync(join(dir, 'test.rs'), [
    '#[allow(dead_code)] mod output;', '#[test] fn extrema() {', ...checks, '}',
  ].join('\n'));
  const exe = join(dir, process.platform === 'win32' ? 'check.exe' : 'check');
  successful(run('rustc', ['--edition', '2021', '--test', 'test.rs', '-o', exe], dir));
  successful(run(exe, [], dir));
});

test('wrapper re-exports compile when public constants use ordinary argument names', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'lib.ts'), 'export function add(n: number): number { return n + 5; }\n');
  writeFileSync(join(dir, 'main.ts'), "export { add } from './lib';\nexport const arg0 = 14;\n");
  successful(compile(dir, 'main.ts'));
  writeFileSync(join(dir, 'test.rs'), [
    'mod output;', 'fn main() { assert_eq!(output::add(7.0), 12.0); assert_eq!(output::arg0, 14.0); }',
  ].join('\n'));
  const exe = join(dir, process.platform === 'win32' ? 'check.exe' : 'check');
  successful(run('rustc', ['--edition', '2021', 'test.rs', '-o', exe], dir));
  successful(run(exe, [], dir));
});

test('native rounding matches Math.round around half ties and the precision boundary', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'round.ts'), [
    'export const __tsr_round_number = 4;',
    'export const __tsr_round_floor = 7;',
    'export function round(x: number): number { return Math.round(x); }',
    'export function shifted(x: number): number { return Math.round(x * 0.5); }',
  ].join('\n'));
  successful(compile(dir, 'round.ts'));

  const cell = new DataView(new ArrayBuffer(8));
  const adjacent = (value, offset) => {
    cell.setFloat64(0, value);
    cell.setBigUint64(0, cell.getBigUint64(0) + BigInt(offset));
    return cell.getFloat64(0);
  };
  const cases = [
    -0, 0, -Number.MIN_VALUE, Number.MIN_VALUE,
    -Number.MAX_VALUE, Number.MAX_VALUE, -Infinity, Infinity, NaN,
    ...[-4503599627370495.5, -1000.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 1000.5, 4503599627370495.5]
      .flatMap(x => [-1, 0, 1].map(offset => adjacent(x, offset))),
  ];
  const checks = cases.flatMap(x => [
    ['round', Math.round(x)], ['shifted', Math.round(x * 0.5)],
  ].map(([name, expected]) => {
    const rust = 'output::' + name + '(f64::from_bits(' + f64Bits(x) + '))';
    return Number.isNaN(expected) ? 'assert!(' + rust + '.is_nan());'
      : 'assert_eq!(' + rust + '.to_bits(), ' + f64Bits(expected) + ');';
  }));
  writeFileSync(join(dir, 'test.rs'), [
    '#[allow(dead_code)] mod output;', '#[test] fn round_parity() {', ...checks, '}',
  ].join('\n'));
  const exe = join(dir, process.platform === 'win32' ? 'check.exe' : 'check');
  successful(run('rustc', ['--edition', '2021', '--test', 'test.rs', '-o', exe], dir));
  successful(run(exe, [], dir));
});
