import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Float32Array and Float64Array are owned vectors of f32 and f64 like the integer typed arrays:
// a Float64Array keeps every number (NaN, -0, infinities, subnormals) as it is, a Float32Array
// rounds to the nearest single (ties to even), and sort puts -0 before +0 and NaN last.
const SOURCE = `function show(values: Float64Array): string {
  const parts: string[] = [];
  for (const value of values) parts.push(Object.is(value, -0) ? '-0' : String(value));
  return parts.join(',');
}
function show32(values: Float32Array): string {
  const parts: string[] = [];
  for (const value of values) parts.push(Object.is(value, -0) ? '-0' : String(value));
  return parts.join(',');
}
export function f64Basics(): string {
  const a = new Float64Array(5);
  a[0] = 0.1; a[1] = -0; a[2] = NaN; a[3] = 1e308 * 10; a[4] = 2 ** -1074;
  a[9] = 7;
  const r = a[1];
  return show(a) + '|' + a.length + '|' + a.byteLength + '|' + Object.is(r ?? 1, -0) + '|' + a[9];
}
export function f32Basics(): string {
  const a = new Float32Array(6);
  a[0] = 0.1; a[1] = -0; a[2] = NaN; a[3] = 3.4e39; a[4] = 1e-46; a[5] = 16777217;
  return show32(a) + "|" + a.byteLength;
}
export function fromArrays(): string {
  const a = Float32Array.from([1.5, 0.1, -2]);
  const b = new Float64Array([0.1, 0.2, 0.3]);
  const c = new Float64Array(a);
  const d = new Float32Array(b);
  const e = new Int16Array(b);
  const f = new Float64Array(new Uint8Array([1, 255]));
  return [show32(a), show(b), show(c), show32(d), e.join(','), show(f)].join(' ');
}
export function methods(): string {
  const a = new Float64Array([3, NaN, -0, 0, -1, Infinity, NaN, 2.5]);
  const s = String(a.includes(NaN)) + a.indexOf(NaN) + ' ' + a.indexOf(0) + ' ' + a.lastIndexOf(0) + ' ' + a.join('/');
  a.sort();
  const b = new Float32Array([5, 1, 2]);
  b.reverse();
  b.fill(0.1, 1);
  let sum = 0;
  a.forEach(v => { if (!Number.isNaN(v)) sum += v; });
  const c = a.slice(1, 3);
  b.set([7.25, 1e40], 0);
  return s + ' | ' + show(a) + ' | ' + show32(b) + " | " + sum + ' | ' + show(c) + ' | ' + [...b].map(x => x * 2).join(',')
    + ' | ' + a.some(v => v > 2) + a.reduce((x, y) => x + (Number.isNaN(y) ? 0 : y), 0);
}
export function compound(): string {
  const a = new Float32Array(3);
  a[0] = a[0]! + 0.1; a[0] = a[0]! + 0.2; a[1] = 1; a[1] = a[1]! / 3; a[2] = a[2]! - 1;
  const b = new Float64Array(2);
  b[0] = b[0]! + 0.1; b[0] = b[0]! + 0.2; b[1] = b[1]! - 1;
  return show32(a) + " " + show(b) + " " + JSON.stringify(a) + JSON.stringify(new Float64Array([NaN, 1.5]));
}
const TABLE = new Float64Array(4);
for (let i = 0; i < 4; i++) TABLE[i] = i / 3;
export function state(): string {
  return show(TABLE) + ' ' + TABLE[2] + ' ' + TABLE[7];
}
`;

test('Float32Array and Float64Array match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['f64Basics', 'f32Basics', 'fromArrays', 'methods', 'compound', 'state']);
});

// A lookup table in module state, filled by a loop when the module is evaluated.
const COLOR = `
function clampUnit(value: number): number { return Math.min(1, Math.max(0, value)); }
const SRGB_TO_LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function toLinear(channel: number): number {
  if ((channel | 0) === channel && channel >= 0 && channel <= 255) return SRGB_TO_LINEAR[channel]!;
  const c = clampUnit(channel / 255);
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
export function linear(): string { return [0, 1, 128, 255, 300, 0.5, -3].map(toLinear).join(','); }
`;

test('a Float64Array table in module state matches JavaScript', async t => {
  await compareStrings(t, COLOR, ['linear']);
});

test('Float16Array rounds each write directly to binary16 and sorts like Node', { skip: !globalThis.Float16Array }, async t => {
  await compareStrings(t, `/// <reference lib="esnext.float16" />
const table = new Float16Array([1.1, 65519, -65520, 2 ** -25, -0]);
function show(values: Float16Array): string {
  const out: string[] = [];
  for (const n of values) out.push(Object.is(n, -0) ? '-0' : String(n));
  return out.join(',') + '/' + values.byteLength;
}
export function halves(): string {
  const a = Float16Array.from([0, -0, NaN, 1 + 2 ** -11 + 2 ** -52, 1 + 3 * 2 ** -11 - 2 ** -52, 65520]);
  a[0] = 3 * 2 ** -25;
  const b = new Float16Array(8).fill(-0.1);
  b.set(a, 1);
  const c = new Float16Array(new Float64Array([1.1, 1e30, -1e-30]));
  const before = show(b);
  b.sort();
  c.fill(3.14159, 0, 1);
  return show(table) + ':' + show(a) + ':' + before + ':' + show(b) + ':' + show(c)
    + ':' + b.includes(NaN) + ':' + new Float64Array(c).join(',') + ':' + show(b.slice(1, 4));
}
`, ['halves']);
});
