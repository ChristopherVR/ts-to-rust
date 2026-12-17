import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { compareStrings, rejects, success, workspace } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

// BigInt64Array and BigUint64Array are owned vectors of i64 and u64: a stored bigint keeps its
// low 64 bits (BigInt.asIntN / asUintN), reads are bigints (or undefined outside the array),
// and crypto.getRandomValues fills them (see docs/language/bytes.md).
const SOURCE = `function show(values: BigInt64Array): string {
  const parts: string[] = [];
  for (const value of values) parts.push(String(value));
  return parts.join(',');
}
function showU(values: BigUint64Array): string {
  const parts: string[] = [];
  for (const value of values) parts.push(value.toString(16));
  return parts.join(',');
}
export function basics(): string {
  const a = new BigInt64Array(4);
  a[0] = 1n;
  a[1] = -1n;
  a[2] = 2n ** 63n;
  a[3] = 2n ** 64n + 5n;
  const missing = a[9];
  a[9] = 7n;
  const first = a[0]!;
  return show(a) + '|' + a.length + '|' + a.byteLength + '|' + String(missing === undefined) + '|' + String(first * 3n);
}
export function unsigned(): string {
  const u = new BigUint64Array([1n, -1n, 2n ** 64n, 2n ** 70n + 3n, -(2n ** 63n)]);
  let sum = 0n;
  for (let i = 0; i < u.length; i++) sum += u[i]!;
  return showU(u) + '|' + sum + '|' + u.byteLength;
}
export function copies(): string {
  const a = new BigInt64Array([10n, -20n, 30n]);
  const b = new BigInt64Array(a);
  b[0] = 99n;
  const c = new BigInt64Array();
  const d = a.slice(1);
  d[0] = 7n;
  return show(a) + '|' + show(b) + '|' + c.length + '|' + show(new BigInt64Array(2)) + '|' + show(d) + '|' + show(a.slice(-2, -1));
}
function setFirst(x: BigInt64Array): void { x[0] = 42n; }
export function lent(): string {
  const a = new BigInt64Array(2);
  a[1] = 5n;
  setFirst(a);
  return String(a[0]!) + ',' + String(a[1]!);
}
export function clone(): string {
  const a = new BigUint64Array([3n]);
  const c = structuredClone(a);
  c[0] = 4n;
  return String(a[0]!) + String(c[0]!) + String(a instanceof BigUint64Array) + Object.prototype.toString.call(a);
}
export function record(): string {
  const r = { values: new BigInt64Array(1) };
  const rows = [new BigInt64Array(2)];
  return String(r.values.length) + String(rows[0]!.length) + String(rows[0]![1]!);
}
`;

test('BigInt64Array and BigUint64Array store, read, iterate and copy bigints as JavaScript does', async t => {
  await compareStrings(t, SOURCE, ['basics', 'unsigned', 'copies', 'lent', 'clone', 'record']);
});

test('crypto.getRandomValues fills BigInt64Arrays and BigUint64Arrays as Node.js does', async t => {
  await matchesNode(t, `
export function random(): string {
  const words = new BigUint64Array(4);
  crypto.getRandomValues(words);
  const signed = crypto.getRandomValues(new BigInt64Array(2));
  let nonzero = 0;
  for (const w of words) if (w !== 0n) nonzero++;
  let tooBig = '';
  try {
    tooBig = String(crypto.getRandomValues(new BigInt64Array(8193)).length);
  } catch (error) {
    tooBig = (error as Error).name;
  }
  return String(nonzero > 0) + '|' + String(signed.length) + '|' + tooBig + '|' + String(words[3]! < 2n ** 64n && words[3]! >= 0n);
}
`);
});

// The methods of the numeric typed arrays read and write bigints here: searching and joining,
// `fill`, `set`, `sort`, `reverse`, compound element assignment, the callback methods (`map` and
// `filter` make a new array of the same kind), `from`/`of` and string conversion.
const METHODS = `
export function methods(): string {
  const a = new BigInt64Array([3n, -1n, 2n, 2n ** 63n]);
  const u = BigUint64Array.of(5n, -1n, 7n);
  const parts: string[] = [];
  parts.push(a.join(), a.join(' | '), u.join(''), String(a.indexOf(2n)), String(a.includes(-1n)), String(u.lastIndexOf(7n)), String(u.indexOf(5n, 1)));
  parts.push(String(a.at(-1)), String(a.at(9)));
  return parts.join(';');
}
export function changes(): string {
  const a = new BigInt64Array(5);
  a.fill(4n);
  a.fill(-2n, 1, 3);
  a.set([10n, 11n], 3);
  const b = new BigUint64Array(3);
  b.set(new BigInt64Array([-1n, 2n]), 1);
  a[0]! += 5n;
  a[1]! *= -3n;
  a[2]! <<= 2n;
  a[3]!++;
  a[4]! -= 2n ** 64n;
  const r = new BigInt64Array([5n, -7n, 1n, 0n]);
  r.sort();
  const v = new BigUint64Array([1n, 2n, 3n]);
  v.reverse();
  return a.join() + ';' + b.join() + ';' + r.join() + ';' + v.join();
}
export function callbacks(): string {
  const a = new BigInt64Array([1n, 2n, 3n, 4n]);
  const doubled = a.map(x => x * 2n);
  const evens = a.filter(x => x % 2n === 0n);
  const sum = a.reduce((acc, x) => acc + x, 0n);
  const found = a.find(x => x > 2n);
  const idx = a.findIndex(x => x > 2n);
  const some = a.some(x => x < 0n);
  const huge = a.map((x, i) => x << BigInt(62 + i));
  return [doubled.join(), evens.join(), String(doubled instanceof BigInt64Array), String(sum), String(found), String(idx), String(some), huge.join(), String(evens.length)].join(';');
}
export function froms(): string {
  const a = BigInt64Array.from([1n, 2n ** 64n - 1n]);
  const b = BigUint64Array.from(a);
  const c = BigInt64Array.from([1, 2, 3], x => BigInt(x) * 10n);
  const d = BigUint64Array.from([9n, 8n].map(x => x + 1n));
  const e = BigInt64Array.of();
  return [a.join(), b.join(), c.join(), d.join(), String(e.length)].join(';');
}
export function strings(): string {
  const a = new BigInt64Array([1n, -2n]);
  const u = new BigUint64Array(0);
  return String(a) + '|' + \`\${a}\` + '|' + String(u) + '|' + a + '|' + String(new Int16Array([1, -2]));
}
`;

test('BigInt64Array and BigUint64Array methods, from/of, compound writes and strings match JavaScript', async t => {
  await compareStrings(t, METHODS, ['methods', 'changes', 'callbacks', 'froms', 'strings']);
});

test('console output and JSON.stringify of typed arrays match Node.js', async t => {
  await matchesNode(t, `
export function show(): string {
  console.log(new BigInt64Array([1n, -2n]));
  console.log(new BigUint64Array(0));
  console.log('values:', new BigUint64Array([2n ** 64n - 1n]), 3);
  const many = new BigInt64Array(30);
  for (let i = 0; i < many.length; i++) many[i] = BigInt(i) ** 9n;
  console.log(many);
  console.log(new BigInt64Array(150));
  console.log(new Uint8Array([1, 2, 3]));
  console.log(new Float64Array([-0, 0.5, NaN, Infinity]));
  const big = new Float32Array(40);
  for (let i = 0; i < big.length; i++) big[i] = i / 3;
  console.log(big);
  console.log(new Int16Array(7));
  console.log(new Uint16Array(26));
  const wide = new Int32Array(8);
  wide.fill(-2147483648);
  console.log(wide);
  console.error(new Int8Array([-1, 1]));
  let json = JSON.stringify(new BigInt64Array(0));
  try {
    json += JSON.stringify(new BigInt64Array(1));
  } catch (error) {
    json += (error as Error).name + ': ' + (error as Error).message;
  }
  return json;
}
`);
});

test('BigInt64Array and BigUint64Array forms the compiler does not model fail at conversion', async t => {
  await rejects(t, [
    ['an alias that changes the array', 'export function f(): number { const a = new BigInt64Array(1); const b = a; b[0] = 1n; return a.length; }', /an alias of an array/u],
    ['a number array source', 'export function f(): number { return new BigInt64Array([1, 2] as unknown as bigint[]).length; }', /./u],
    ['a DataView over its buffer', 'export function f(): bigint { const a = new BigInt64Array(1); return new DataView(a.buffer).getBigInt64(0); }', /other than a Uint8Array/u],
    ['a compound write a catch clause could observe', 'export function f(): number { const a = new BigInt64Array(1); try { a[3]! += 1n; } catch { return 1; } return 0; }', /try block/u],
    ['a format string before a typed array', 'export function f(s: string): void { console.log(s, new BigInt64Array(1)); }', /format string/u],
    ['a callback taking the array', 'export function f(): number { return new BigInt64Array(2).map((x, i, all) => x + all[0]!).length; }', /the array itself/u],
  ]);
});

// `a[i] += 1n` past the end reads `undefined`, which a bigint operator rejects: an uncaught
// TypeError ends the program as Node reports it (its first line, exit code 1).
test('a compound write of a missing bigint element ends the program with a TypeError', async t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-bigint-');
  write('entry.ts', 'export function add(i: number): string { const a = new BigInt64Array(2); a[i]! += 3n; return a.join(); }\n');
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn main() {',
    '    if std::env::args().nth(1).is_some() { generated::add(5.0); }',
    '    assert_eq!(String::from_utf16_lossy(&generated::add(1.0)), "0,3");',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  success(run(executable, []));
  const result = run(executable, ['missing']);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trimEnd(), 'TypeError: Cannot mix BigInt and other types, use explicit conversions');
});
