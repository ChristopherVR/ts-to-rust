import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { compareStrings, success, workspace } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

const require = createRequire(import.meta.url);

// A byte permutation for the MD2-style digest below (the shape of RFC 1319's PI_SUBST table).
const TABLE = Array.from({ length: 256 }, (_, index) => (index * 167 + 13) & 255);

const SOURCE = `
const S: readonly number[] = [${TABLE.join(', ')}];

function fill(out: Uint8Array, value: number): void {
  for (let i = 0; i < out.length; i++) out[i] = value + i;
}
export function build(n: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(n);
  fill(bytes, seed);
  bytes[1] = (bytes[1] ?? 0) + 300;
  bytes[n] = 9;
  bytes[-1] = 9;
  bytes[0.5] = 9;
  return bytes;
}
export function words(values: number[]): Uint32Array {
  const out = new Uint32Array(values);
  out[0] = -1;
  out[1] = (out[1] ?? 0) ^ 0xffff;
  return out;
}
export function signed(values: number[]): number {
  const out = new Int32Array(values);
  let sum = 0;
  for (const v of out) sum += v;
  return sum + out.length + out.byteLength;
}
export function copy(input: Uint8Array, offset: number): Uint8Array {
  const out = new Uint8Array(input.length + offset + 2);
  out.set(input, offset);
  out.fill(7, -2);
  const part = out.slice(1, -1);
  return part;
}
export function squares(n: number): string {
  const xs: number[] = [];
  for (let i = 0; i < n; i++) xs[i] = i * i;
  xs[0] = (xs[0] ?? 0) + 1;
  const names = ['a', 'b'];
  names[1] = names[0] + 'c';
  return xs.join(',') + names.join(',');
}
export function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
export function window(input: Uint8Array): number {
  const tail = input.subarray(1);
  return tail.length + (tail[0] ?? -1);
}
export function padded(input: Uint8Array): DataView {
  const bytes = new Uint8Array(input.length + 8);
  bytes.set(input);
  const view = new DataView(bytes.buffer);
  view.setUint32(input.length, 0xdeadbeef, true);
  view.setUint16(input.length + 4, 0x1234);
  bytes[input.length + 6] = view.getUint8(input.length) + 1;
  view.setBigUint64(0, BigInt(input.length) * 8n, true);
  return view;
}
export function readBack(input: Uint8Array): number {
  const view = padded(input);
  return view.getUint32(view.byteLength - 8, true) + view.getUint8(0);
}

function transform(state: Uint8Array, checksum: Uint8Array, block: Uint8Array): void {
  const x = new Uint8Array(48);
  x.set(state, 0);
  x.set(block, 16);
  for (let k = 0; k < 16; k++) x[32 + k] = state[k]! ^ block[k]!;
  let t = 0;
  for (let round = 0; round < 18; round++) {
    for (let k = 0; k < 48; k++) {
      x[k] = x[k]! ^ S[t]!;
      t = x[k]!;
    }
    t = (t + round) & 0xff;
  }
  state.set(x.subarray(0, 16));
  t = checksum[15]!;
  for (let k = 0; k < 16; k++) {
    checksum[k] = checksum[k]! ^ S[block[k]! ^ t]!;
    t = checksum[k]!;
  }
}
export function digest(message: Uint8Array): Uint8Array {
  const padLength = 16 - (message.length % 16);
  const blocks = new Uint8Array(message.length + padLength);
  blocks.set(message);
  blocks.fill(padLength, message.length);
  const state = new Uint8Array(16);
  const checksum = new Uint8Array(16);
  for (let offset = 0; offset < blocks.length; offset += 16) {
    transform(state, checksum, blocks.subarray(offset, offset + 16));
  }
  transform(state, checksum, checksum.slice());
  return state;
}
`;

test('owned typed arrays, TextEncoder, DataView writes and bigint match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-typed-');
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const show = items => Array.from(items).join(',');
  const text = 'hé😀\ud800x\udc00';
  const expected = [
    ...[[3, 250], [5, 1.7], [2, -3]].map(([n, seed]) => show(js.build(n, seed))),
    show(js.words([1, 2, -3, 4294967297.5, NaN])),
    String(js.signed([1, 2, -3, 4294967297.5, NaN, 2147483648, -2147483649])),
    show(js.copy(Uint8Array.of(1, 2, 3), 2)),
    js.squares(4),
    show(js.encode(text)),
    `${js.window(Uint8Array.of(5, 6, 7))} ${js.window(Uint8Array.of(5))}`,
    show(new Uint8Array(js.padded(Uint8Array.of(1, 2, 3)).buffer)),
    String(js.readBack(Uint8Array.of(9, 9))),
    ...[0, 1, 15, 16, 17, 40].map(n => show(js.digest(Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 255)))),
  ];
  success(compile());
  const units = [...text].flatMap(c => [...Array(c.length).keys()].map(i => c.charCodeAt(i)));
  write('main.rs', [
    'mod generated;',
    'fn show<T: std::fmt::Display>(items: &[T]) -> String {',
    '    items.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(",")',
    '}',
    'fn main() {',
    '    for (n, seed) in [(3.0, 250.0), (5.0, 1.7), (2.0, -3.0)] {',
    '        println!("{}", show(&generated::build(n, seed)));',
    '    }',
    '    println!("{}", show(&generated::words(&[1.0, 2.0, -3.0, 4294967297.5, f64::NAN])));',
    '    println!("{}", generated::signed(&[1.0, 2.0, -3.0, 4294967297.5, f64::NAN, 2147483648.0, -2147483649.0]));',
    '    println!("{}", show(&generated::copy(&[1, 2, 3], 2.0)));',
    '    println!("{}", String::from_utf16_lossy(&generated::squares(4.0)));',
    `    println!("{}", show(&generated::encode(vec![${units.join(', ')}])));`,
    '    println!("{} {}", generated::window(&[5, 6, 7]), generated::window(&[5]));',
    '    println!("{}", show(&generated::padded(&[1, 2, 3]).unwrap()));',
    '    println!("{}", generated::readBack(&[9, 9]).unwrap());',
    '    for n in [0usize, 1, 15, 16, 17, 40] {',
    '        let input: Vec<u8> = (0..n).map(|i| ((i * 31 + n) & 255) as u8).collect();',
    '        println!("{}", show(&generated::digest(&input)));',
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
});

// A program without a `try` statement or async code: nothing can catch these RangeErrors, so
// each ends the program as Node reports an uncaught error (its first line, exit code 1).
test('typed array range errors end the program like uncaught JavaScript throws', async t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-typed-');
  write('entry.ts', [
    'export function length(n: number): number { return new Uint8Array(n).length; }',
    'export function place(offset: number): number { const out = new Uint8Array(4); out.set([1, 2], offset); return out[3] ?? 0; }',
    'export function big(n: number): number { const out = new Uint8Array(8); new DataView(out.buffer).setBigUint64(0, BigInt(n)); return out[7] ?? 0; }',
  ].join('\n'));
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn main() {',
    '    match std::env::args().nth(1).as_deref() {',
    '        Some("length") => { generated::length(-1.0); }',
    '        Some("after") => { generated::place(3.0); }',
    '        Some("before") => { generated::place(-1.0); }',
    '        Some("fraction") => { let _ = generated::big(0.5); }',
    '        _ => {',
    '            assert_eq!(generated::length(3.0), 3.0);',
    '            assert_eq!(generated::length(1.5), 1.0);',
    '            assert_eq!(generated::place(2.0), 2.0);',
    '            assert_eq!(generated::big(258.0).unwrap(), 2.0);',
    '        }',
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  success(run(executable, []));
  const end = process.platform === 'win32' ? '\r\n' : '\n';
  for (const [arg, line] of [['length', 'RangeError: Invalid typed array length: -1'],
    ['after', 'RangeError: offset is out of bounds'], ['before', 'RangeError: offset is out of bounds'],
    ['fraction', 'RangeError: The number 0.5 cannot be converted to a BigInt because it is not an integer']]) {
    const result = run(executable, [arg]);
    assert.equal(result.status, 1, arg);
    assert.equal(result.stderr, line + end, arg);
  }
});

test('a Uint8Array over a borrowed buffer reads its bytes', async t => {
  await compareStrings(t, `
function first(bytes: Uint8Array): number { const x = new Uint8Array(bytes.buffer); return x[0] ?? 0; }
export function read(): string {
  return String(first(new Uint8Array([81, 3]))) + '/' + first(new Uint8Array(0));
}
`, ['read']);
});

test('read-only typed subarrays clamp relative element bounds and retain the selected kind', async t => {
  await compareStrings(t, `
function read(input: Int16Array, start: number, end: number): string {
  const part = input.subarray(start, end);
  return [Object.prototype.toString.call(part), String(part.byteLength), part.join('/')].join(':');
}
export function windows(): string {
  const a = new Int16Array([1024, 65535, 301, 511]);
  const b = new Float32Array([0.25, -1.5, 2.75]);
  return [read(a, -3, -1), read(a, 3, 1), read(a, -20, 5.5),
    b.subarray(0.5).subarray(-2).join('/'), b.subarray().join('/')].join('|');
}
`, ['windows']);
});

test('owned typed copyWithin handles overlaps, optional bounds and argument order', async t => {
  await compareStrings(t, `
function copy(end?: number): string {
  const a = new Uint32Array([1, 2, 3, 4, 5]);
  a.copyWithin(1, 0, end);
  const first = a.join(',');
  a.copyWithin(-5, 1.9, -1);
  return first + ':' + a.join(',');
}
export function copies(): string {
  const f = new Float64Array([0, -0, NaN, 0.125, Infinity]);
  f.copyWithin(NaN, 1, Infinity);
  f.copyWithin(3, 4, 2);
  f.copyWithin(Infinity, 0);
  const empty = new Uint8Array(0);
  empty.copyWithin(0, 0);
  const b = new Int16Array([10, 20, 30, 40, 50]);
  let i = 0;
  b.copyWithin(i++, i++, b.length - i++);
  return [copy(), copy(2), copy(0), String(1 / f[0]!), f.join('/'), b.join('/'),
    String(i), String(empty.length)].join('|');
}
`, ['copies']);
});

test('copyWithin as a typed array value preserves its receiver', async t => {
  await compareStrings(t, `
export function result(): string {
  const a = new Uint8ClampedArray([256, 4, 5, 6]);
  const same = a.copyWithin(1, 0) === a;
  const fresh = new Float32Array([-2.5, 0, 1]).copyWithin(-1, 0, 1);
  return String(same) + ':' + a.join('/') + ':' + fresh.join(',');
}
`, ['result']);
});

test('typed copyWithin writes through fields and parameters and captures the receiver before arguments', async t => {
  await compareStrings(t, `
class Reader {
  data = new Int16Array([1, 2, 3, 4]);
  constructor() { this.data.copyWithin(2, 1, 2); }
  next(): number { this.data = new Int16Array([11, 22, 33]); return 1; }
  shift(): string {
    this.data.copyWithin(0, 1);
    const old = this.data;
    this.data.copyWithin(this.next(), 0);
    return old.join(',') + ':' + this.data.join(',');
  }
}
function move(a: Uint8Array): void { a.copyWithin(1, 0, a.length - 1); }
export function fields(): string {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  move(bytes);
  return new Reader().shift() + ':' + bytes.join('/');
}
`, ['fields']);
});

// `x.set(x.subarray(...))` reads the source in full before writing, and `for...of` over a typed
// array the body changes reads the current element at each step (its length is fixed).
test('a typed array set from itself and iterated while changing matches JavaScript', async t => {
  await compareStrings(t, `
export function overlap(): string {
  const x = new Int16Array([1, 2, 3, 4]);
  x.set(x.subarray(1));
  const y = new Uint8Array([1, 2, 3, 4, 5]);
  y.set(y.subarray(0, 3), 2);
  const w = new Float32Array([1, 2]);
  w.set(w);
  return x.join() + ';' + y.join() + ';' + w.join();
}
export function iterate(): string {
  const x = new Uint8Array([1, 2, 3, 4]);
  const seen: number[] = [];
  for (const b of x) {
    x[3] = b + 10;
    seen.push(b);
  }
  const big = new BigInt64Array([1n, 2n]);
  let s = 0n;
  for (const v of big) {
    big[1] = v * 5n;
    s += v;
  }
  const f = new Float64Array([0.5, 1.5, 2.5]);
  for (const v of f) {
    if (v > 1) continue;
    f.reverse();
  }
  return seen.join() + ';' + x.join() + ';' + s + ';' + big.join() + ';' + f.join();
}
`, ['overlap', 'iterate']);
});

// A view `x.subarray(...)` of a typed array local that stays in use shares its elements: each
// use of the view borrows its window of `x` afresh, so writes through either show through the
// other, and `byteOffset` and `buffer.byteLength` are those of the window in `x`.
test('subarray views share their typed array as in JavaScript', async t => {
  await compareStrings(t, `
export function later(): string {
  const x = new Int16Array(4);
  const v = x.subarray(1);
  x[1] = 3;
  const first = v[0] ?? 0;
  v[2] = -7;
  x.fill(9, 0, 1);
  return first + ';' + v.join() + ';' + x.join() + ';' + v.length + ';' + v.byteLength;
}
export function storage(): string {
  const x = new Int16Array(6);
  const v = x.subarray(1, -1);
  const f = new Float32Array(4);
  const w = f.subarray(-3);
  const b = new Uint8Array(8);
  const u = b.subarray(2, 5);
  return [v.byteOffset, v.buffer.byteLength, w.byteOffset, w.buffer.byteLength, u.byteOffset, u.buffer.byteLength, u.length].join();
}
export function bytes(): string {
  const x = new Uint8Array(4);
  const v = x.subarray(0, 2);
  x[0] = 1;
  const seen = v[0] ?? 0;
  x.reverse();
  v.set([5, 6]);
  for (const e of v) x[3] = e;
  return seen + ';' + v.join() + ';' + x.join();
}
export function bigints(): string {
  const a = new BigInt64Array([1n, 2n, 3n, 4n]);
  const tail = a.subarray(2);
  tail[0] = 30n;
  a[3] = -1n;
  const view = new BigUint64Array(3);
  const mid = view.subarray(1, 2);
  mid.fill(2n ** 64n - 1n);
  return a.join() + ';' + tail.join() + ';' + String(tail) + ';' + view.join() + ';' + mid.byteOffset;
}
function change(a: Uint8Array): void { a[0] = 1; }
export function lent(): string {
  const x = new Uint8Array(4);
  const t = x.subarray(1);
  change(x);
  change(t);
  return t.length + ';' + x.join() + ';' + t.join();
}
export function copies(): string {
  const x = new Uint16Array([1, 2, 3, 4, 5]);
  const v = x.subarray(1, 4);
  x.set(v);
  v.set(x.subarray(3));
  const sum = v.reduce((acc, e) => acc + e, 0);
  return x.join() + ';' + v.join() + ';' + sum + ';' + v.indexOf(5) + ';' + String(v.includes(4));
}
`, ['later', 'storage', 'bytes', 'bigints', 'lent', 'copies']);
});

test('crypto.getRandomValues fills a view of a typed array the function keeps using', async t => {
  await matchesNode(t, `
export function view(): string {
  const x = new Uint8Array(64);
  const v = x.subarray(16, 48);
  crypto.getRandomValues(v);
  x[0] = 1;
  let outside = 0;
  for (let i = 1; i < 16; i++) outside += x[i]!;
  for (let i = 48; i < 64; i++) outside += x[i]!;
  let inside = 0;
  for (const b of v) if (b !== 0) inside++;
  return outside + ' ' + String(inside > 10) + ' ' + v.length;
}
`);
});

test('typed array changes that JavaScript would share fail closed', async t => {
  for (const [body, expected] of [
    ['const x = [1, 2]; try { x[5] = 1; } catch { return 1; } return 0;', /try block/u],
    ['const x = new Uint8Array(4); change2(x, x); return 0;', /cannot also be used in another argument/u],
    ['const x = new Uint8Array(4); x.fill(x[0] ?? 0, x.subarray(1).length); x.set([1], x.subarray(1).length); return 0;', /only be read by copying/u],
    ['bytes[0] = 1; return 0;', /needs a local/u],
    ['const x = new Int16Array(4); const v = x.subarray(1); const rows = [x]; v[0] = 1; return rows.length;', /./u],
    ['const x = new Int16Array(4); const v = x.subarray(1); const read = (): number => v[0] ?? 0; x[1] = 2; return read();', /./u],
  ]) await t.test(body, child => {
    const { write, read, compile } = workspace(child, 'ts-rust-typed-');
    write('entry.ts', 'function change(a: Uint8Array): void { a[0] = 1; }\n'
      + 'function change2(a: Uint8Array, b: Uint8Array): void { a[0] = b[0] ?? 0; }\n'
      + 'export function f(bytes: Uint8Array): number { ' + body + ' }\n'
      + 'export function g(): number { return f(new Uint8Array(1)); }\n');
    write('generated.rs', 'previous output');
    const result = compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(read('generated.rs'), 'previous output');
  });
});

// An element of a typed array read from an array (`rows[0]![i] = v`) is the array the outer
// array holds, as in JavaScript: the typed array kind becomes a shared handle.
test('element writes into typed arrays held by an array', async t => {
  await compareStrings(t, `
export function rows(): string {
  const rows = [new Uint8Array(4), new Uint8Array(2)];
  const first = rows[0]!;
  rows[0]![1] = 7;
  rows[0]![2]! += 300;
  rows[1]![0]!++;
  rows[1]!.fill(3, 1);
  return rows.map(row => row.join(',')).join(';') + ' ' + first.join(',');
}

export function grid(): string {
  const grid: Float32Array[] = [];
  for (let i = 0; i < 3; i++) grid.push(new Float32Array(3));
  for (let i = 0; i < 3; i++) grid[i]![i] = 1.5 * (i + 1);
  grid[2]![0]! -= 0.25;
  return grid.map(row => row.join('/')).join(' ');
}
`, ['rows', 'grid']);
});
