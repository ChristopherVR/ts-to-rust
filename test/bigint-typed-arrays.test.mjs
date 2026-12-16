import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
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

test('BigInt64Array and BigUint64Array forms the compiler does not model fail at conversion', async t => {
  await rejects(t, [
    ['an alias that changes the array', 'export function f(): number { const a = new BigInt64Array(1); const b = a; b[0] = 1n; return a.length; }', /an alias of an array/u],
    ['string conversion', 'export function f(): string { return `${new BigInt64Array(1)}`; }', /./u],
    ['a method', 'export function f(): string { return new BigInt64Array(2).join(","); }', /./u],
    ['BigInt64Array.from', 'export function f(): number { return BigInt64Array.from([1n]).length; }', /BigInt64Array.from is unsupported/u],
    ['JSON.stringify', 'export function f(): string { return JSON.stringify(new BigInt64Array(1)); }', /./u],
    ['console.log', 'export function f(): void { console.log(new BigUint64Array(1)); }', /./u],
    ['a number array source', 'export function f(): number { return new BigInt64Array([1, 2] as unknown as bigint[]).length; }', /./u],
  ]);
});
