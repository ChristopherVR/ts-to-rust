import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { compareStrings } from './support/compare.mjs';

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
      return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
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
    ['export function f(): number { const a = [1]; for (const x of a) { a.push(x); } return a.length; }', /cannot change while for\.\.\.of iterates/u],
    ['export function f(a: number[]): number { return a[0] + 1; }', /TS2532|TS18048|unsupported operand/u],
    ['export function f(): number { const a = []; return a.length; }', /annotate it|implicitly has type|TS7034|TS7005/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});

// With noUncheckedIndexedAccess off, TypeScript narrows `u` to `number` after `u = v[5]`, but the
// read is `undefined` past the end: the compiled reads of `u` keep it (a guard still narrows).
test('an unchecked element read stored in an optional stays undefined past the end', async t => {
  await compareStrings(t, `
const v: number[] = [1, 2, 3];
const names: string[] = ['a'];
const table: Record<string, number> = { a: 1 };
function pick(i: number): number | undefined { return v[i]; }
function show(n: number | undefined): string { return String(n); }
function first(xs: string[]): string | undefined { const s: string | undefined = xs[3]; return s; }
class Box {
  f: number | undefined = 0;
  load(i: number): string { this.f = v[i]; return String(this.f); }
}
export function past(): string {
  let u: number | undefined = 0;
  u = v[5];
  const i = 7;
  const x: number | undefined = v[i];
  let t: number | undefined = table['zz'];
  const out = [String(u), String(x), String(t), show(v[9]), String(pick(9)), String(pick(1)), String(first(names)), new Box().load(4), new Box().load(1)];
  u = v[1];
  out.push(String(u));
  if (x === undefined) out.push('x is undefined');
  out.push(\`\${u} \${x}\`, typeof x, String(x ?? -1));
  return out.join(',');
}
export function guarded(): string {
  const out: string[] = [];
  for (const i of [0, 2, 5]) {
    const x: number | undefined = v[i];
    if (x === undefined) { out.push('none'); continue; }
    out.push(String(x + 1));
    let y: number | undefined = v[i + 1];
    out.push(y !== undefined ? String(y * 2) : 'no y');
    y = v[i + 2] ?? 0;
    out.push(String(y));
  }
  return out.join(',');
}
`, ['past', 'guarded'], {}, false, { noUncheckedIndexedAccess: false });
});

// A type predicate, written or inferred (`x => typeof x !== 'number'`), narrows what find and
// filter return of a union array: the elements found are read as the member it proved.
test('find and filter with type predicates over a union array match Node', async t => {
  await compareStrings(t, `
function isText(x: string | number): x is string { return typeof x === 'string'; }
export function finds(): string {
  const arr: (string | number)[] = [1, 'a', 2, 'b'];
  const s = arr.find(x => typeof x !== 'number');
  const n = arr.find(x => typeof x === "number");
  const none = arr.find(x => typeof x === 'string' && x.length > 5);
  const f = arr.filter(x => typeof x === 'string');
  const g = arr.filter(x => typeof x === 'number');
  const h = arr.filter(isText);
  const k = arr.find(isText);
  const lengths = f.map(t => t.length);
  return [String(s), String(n), String(none), f.join('|'), String(g.reduce((a, b) => a + b, 0)), h.join('/'), String(k), lengths.join(':'),
    s === undefined ? 'none' : s.toUpperCase()].join(' ');
}
`, ['finds']);
});

// A predicate proving several members of a union array's element type (`x is string | number`
// of a `(string | number | boolean)[]`, written or inferred) gives the smaller union.
test('find and filter with a predicate proving several union members', async t => {
  await compareStrings(t, `
class Box { constructor(public n: number) {} }
type V = string | number | boolean;
type W = string | number | Box | boolean;
function notBool(x: V): x is string | number { return typeof x !== 'boolean'; }
function scalar(x: W): x is string | number | boolean { return !(x instanceof Box); }
const show = (x: string | number): string => typeof x === 'string' ? x : String(x + 1);
export function several(): string {
  const xs: V[] = ['a', 1, true, 'b', 2, false];
  const ys = xs.filter(notBool);
  const zs = xs.filter(x => typeof x !== 'boolean');
  const f = xs.find((x): x is string | number => typeof x !== 'boolean');
  const g = [...xs].reverse().find((x): x is string | number => typeof x !== 'boolean');
  const v: V = xs[2]!;
  let s = '';
  if (notBool(v)) s += typeof v; else s += 'bool';
  for (const x of xs) if (notBool(x)) s += show(x);
  const ws: W[] = [new Box(3), 'q', 4, true, new Box(5)];
  const scalars = ws.filter(scalar);
  const boxes = ws.filter((w): w is Box | number => w instanceof Box || typeof w === 'number');
  return ys.map(show).join(',') + '|' + zs.map(show).join(',') + '|' + (f === undefined ? 'none' : show(f)) + '|'
    + (g === undefined ? 'none' : show(g)) + '|' + s + '|' + scalars.map(String).join(',')
    + '|' + boxes.map(b => typeof b === 'number' ? 'n' + b : 'box' + b.n).join(',');
}
`, ['several']);
});

// `x => x instanceof Box` over a `(string | Box)[]`: find gives `Box | undefined`, stored back into the union.
test('find and filter with an inferred instanceof predicate over a class union array match Node', async t => {
  await compareStrings(t, `
class Box { constructor(readonly n: number) {} }
type Held = string | Box;
function describe(h: Held | undefined): string { return h === undefined ? 'none' : typeof h === 'string' ? h : 'box' + h.n; }
export function boxes(): string {
  const items: Held[] = ['a', new Box(2), 'b', new Box(3)];
  const m: Held | undefined = items.find(x => x instanceof Box);
  const b = items.find(x => x instanceof Box);
  const none = items.find(x => x instanceof Box && x.n > 5);
  const all = items.filter(x => x instanceof Box);
  const texts = items.filter(x => typeof x === 'string');
  const held: Held[] = items.filter(x => x instanceof Box);
  return [describe(m), String(b ? b.n : -1), describe(none), all.map(x => x.n).join("+"), texts.join(""), String(held.length), describe(held[0])].join(" ");
}
`, ['boxes']);
});
