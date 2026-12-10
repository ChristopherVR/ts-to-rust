import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, files: ['entry.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-arrays-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function run(command, args) {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  }
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('tsconfig.json', TSCONFIG);
  return {
    root, run, write,
    compile: () => {
      const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
      return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
        ...(emitter ? ['--emitter', emitter] : [])]);
    },
  };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

function bits(value) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigUint64(0).toString();
}

const rustNumber = value => Number.isNaN(value) ? 'f64::NAN'
  : value === Infinity ? 'f64::INFINITY' : value === -Infinity ? 'f64::NEG_INFINITY'
  : 'f64::from_bits(' + bits(value) + ')';
const rustText = text => `t(${JSON.stringify(text)})`;

const SOURCE = `
export function sum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

export function doubled(values: number[], index: number): number {
  const value = values[index];
  if (value === undefined) return -1;
  return value * 2;
}

export function range(count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(i, i * 0.5);
  return out;
}

export function evens(values: readonly number[]): number[] {
  const out: number[] = [];
  for (const value of values) {
    if (value % 2 !== 0) continue;
    if (out.length >= 3) break;
    out.push(value);
  }
  return out;
}

export function sumRange(count: number): number {
  return sum(range(count)) + sum([1, 2]) + range(count).length;
}

export function literal(): number[] {
  return [1, -0, 2.5];
}

export function lookup(names: readonly string[], index: number): string {
  return names[index] ?? 'missing';
}

export function joinNames(names: string[]): string {
  let text = '';
  for (const name of names) {
    if (text) text += ',';
    text += name;
  }
  return text;
}

export function firstNonEmpty(names: readonly string[]): string {
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (name) return name;
  }
  return '';
}

export function asserted(values: readonly number[]): number {
  return values[0]! + values.length;
}

export function byteHash(bytes: Uint8Array): number {
  let hash = 0;
  for (const byte of bytes) hash = (hash * 31 + byte) >>> 0;
  return hash;
}

export function countTrue(values: readonly boolean[]): number {
  let count = 0;
  for (const value of values) if (value) count++;
  return count;
}

export function letters(): string[] {
  const out = ['a', 'b'];
  out.push('c');
  return out;
}

export function missing(values: readonly number[], index: number): boolean {
  return values[index] !== undefined && undefined !== values[index + 1];
}
`;

test('arrays, optional element reads and for...of match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const lines = [];
  const rust = [];
  const numbers = (values) => values.map(bits).join(' ');
  const numberArrays = [[], [3], [1, 2, 3, 4, 6, 8, 10], [-0, NaN, 2.5, Infinity, 4]];
  const indices = [-1, -0, 0, 1, 2, 1.5, 6, NaN, Infinity, 2 ** 32];
  for (const values of numberArrays) {
    const literal = `&[${values.map(rustNumber).join(', ')}]`;
    lines.push(bits(js.sum(values)), numbers(js.evens(values)),
      js.missing(values, 0) + ' ' + js.missing(values, 1));
    rust.push(`n(g::sum(${literal}));`, `a(&g::evens(${literal}));`,
      `println!("{} {}", g::missing(${literal}, 0.0), g::missing(${literal}, 1.0));`);
    for (const index of indices) {
      lines.push(bits(js.doubled(values, index)));
      rust.push(`n(g::doubled(${literal}, ${rustNumber(index)}));`);
    }
    if (values.length) {
      lines.push(bits(js.asserted(values)));
      rust.push(`n(g::asserted(${literal}));`);
    }
  }
  for (const count of [0, 1, 4, 2.5, NaN, -1]) {
    lines.push(numbers(js.range(count)), bits(js.sumRange(count)));
    rust.push(`a(&g::range(${rustNumber(count)}));`, `n(g::sum_range(${rustNumber(count)}));`);
  }
  lines.push(numbers(js.literal()), js.letters().join('|'));
  rust.push('a(&g::literal());', 'println!("{}", g::letters().iter().map(|x| String::from_utf16(x).unwrap()).collect::<Vec<_>>().join("|"));');
  for (const names of [[], [''], ['', 'x', 'y'], ['é', 'b'], ['a', '', 'c']]) {
    const literal = `&[${names.map(rustText).join(', ')}]`;
    lines.push([js.joinNames(names), js.firstNonEmpty(names), ...indices.map(i => js.lookup(names, i))].join('|'));
    rust.push(`println!("{}", [g::join_names(${literal}), g::first_non_empty(${literal}), ${indices.map(i => `g::lookup(${literal}, ${rustNumber(i)})`).join(', ')}].iter().map(|x| String::from_utf16(x).unwrap()).collect::<Vec<_>>().join("|"));`);
  }
  for (const bytes of [[], [0], [255, 1, 2], Array.from({ length: 50 }, (_, i) => i * 7 & 255)]) {
    lines.push(bits(js.byteHash(Uint8Array.from(bytes))));
    rust.push(`n(g::byte_hash(&[${bytes.join(', ')}]));`);
  }
  for (const flags of [[], [true], [true, false, true]]) {
    lines.push(bits(js.countTrue(flags)));
    rust.push(`n(g::count_true(&[${flags.join(', ')}]));`);
  }

  success(compile());
  write('main.rs', [
    '#[allow(unused_imports)]',
    'mod generated;',
    'use generated as g;',
    'fn t(text: &str) -> Vec<u16> { text.encode_utf16().collect() }',
    'fn n(value: f64) { println!("{}", value.to_bits()); }',
    'fn a(values: &[f64]) { println!("{}", values.iter().map(|v| v.to_bits().to_string()).collect::<Vec<_>>().join(" ")); }',
    'fn main() {',
    ...rust.map(line => '    ' + line),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const actual = success(run(executable, [])).split(/\r?\n/u);
  assert.equal(actual.length, lines.length);
  for (let index = 0; index < lines.length; index++) {
    assert.equal(actual[index], lines[index], `line ${index}: ${rust[index]}`);
  }
});

test('arrays fail closed where JavaScript reference identity would be observable', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['function add(a: number[]): void { a.push(1); }\nexport function f(): number { add([1]); return 0; }', /needs a local/u],
    ['export function f(): number { const a = [1]; const b = a; b.push(2); return a.length; }', /aliasing is unsupported|alias of an array/u],
    ['export function f(): number { const a = [1]; for (const x of a) { a.push(x); } return a.length; }', /cannot change while for\.\.\.of iterates/u],
    ['export function f(a: number[]): number[] { return a; }', /fresh array or an owned local/u],
    ['export function f(a: number[]): number { return a[0] + 1; }', /TS2532|TS18048|unsupported operand/u],
    ['export function f(): number { const a = []; return a.length; }', /annotate it|implicitly has type|TS7034|TS7005/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
