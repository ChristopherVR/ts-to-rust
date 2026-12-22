import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('module Dates retain identity and calendar values across calls', async t => {
  await compareStrings(t, `
const YEAR = 2000;
const EPOCH = Date.UTC(YEAR, 1, 29, 12, 34, 56, 789);
const ZONE = Date.parse('2000-02-29T13:34:56.789+01:00');
const birthday = new Date(EPOCH);
const alias = birthday;
const copy = new Date(alias);
const midnight = new Date(Date.UTC(2020, 1, 29));
const invalid = new Date(1e25);
const epochs = [Date.UTC(0, 0, 1), Date.UTC(2000, 1, 29)];
export function dates(): string {
  const first = birthday.toISOString();
  alias.setTime(123);
  return String(ZONE === EPOCH) + first + ':' + midnight.toISOString() + ':' + birthday.getTime()
    + ':' + String(alias === birthday) + ':' + copy.toISOString() + ':' + String(invalid.toJSON()) + ':' + epochs.join(',');
}
export function later(): string { return birthday.toISOString(); }
`, ['dates', 'later']);
});

const SOURCE = `
interface Point { x: number; label: string; tags: string[] }

const SINES: readonly number[] = Array.from({ length: 64 }, (_, index) =>
  Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32),
);
const ANGLES = [Math.cos(1), Math.atan2(1, 2), Math.log(10), -0 * Math.tan(0.5)];
const POINTS: Point[] = [1, 2].map(i => ({ x: Math.exp(i), label: \`p\${i}\`, tags: ['a', String(i)] }));
const PAIRS: readonly (readonly [number, string])[] = [3, 4].map(n => [Math.sqrt(n), 'n' + n] as const);
const BYTES = new Uint8Array([1, 2, 300].map(n => n + Math.round(Math.sin(n))));

export function data(): string {
  return SINES.join(',') + ';' + ANGLES.join(',') + ';' + (1 / ANGLES[3]!) + ';'
    + POINTS.map(p => p.label + p.x + p.tags.join('')).join(',') + ';'
    + PAIRS.map(pair => pair[1] + pair[0]).join(',') + ';' + BYTES[0]! + ',' + BYTES[2]! + ',' + BYTES.length;
}
`;

test('module data that Node computes at load time is emitted as literals', async t => {
  await compareStrings(t, SOURCE, ['data']);
});

const TABLE_SOURCE = `
const T = new Uint32Array(512);
for (let i = 0; i < 512; i++) {
  let c = i < 256 ? i : T[i - 256]!;
  if (i < 256) for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  else c = T[c & 0xff]! ^ (c >>> 8);
  T[i] = c;
}
const NAMES: string[] = [];
for (const n of [3, 1, 2]) NAMES.push('n' + n * Math.PI);
NAMES.sort();
const MASK = (1n << 64n) - 1n;
const HALF = Number(MASK >> 33n) + Math.hypot(3, 4);
const LOCAL_T = T;

export function table(): string {
  let sum = 0;
  for (let i = 0; i < LOCAL_T.length; i += 37) sum = (sum + (LOCAL_T[i] ?? 0)) >>> 0;
  return sum + ';' + T.length + ';' + NAMES.join(',') + ';' + HALF + ';' + Number(MASK % 1000n);
}
`;

// A table built by a function call becomes a lazily initialized static.
const BUILT_SOURCE = `
const TABLE: Uint32Array = makeTable();

function makeTable(): Uint32Array {
  const table = new Uint32Array(4);
  for (let n = 0; n < 4; n++) table[n] = (n * 0x9e3779b1) >>> 0;
  return table;
}

export function built(): string {
  let text = "";
  for (const value of TABLE) text += value + ",";
  return text;
}
`;

test('module data built by a function call initializes lazily and passes Clippy', async t => {
  await compareStrings(t, BUILT_SOURCE, ['built']);
});

test('top-level statements that fill module data run at compile time', async t => {
  await compareStrings(t, TABLE_SOURCE, ['table']);
});

test('module data that cannot be computed deterministically fails closed', async t => {
  await rejects(t, [
    ['random', 'const R = [Math.random()];\nexport function g(): number { return R[0] ?? 0; }', /module data|unsupported/u],
    ['clock', 'const D = [Date.now()];\nexport function g(): number { return D[0] ?? 0; }', /module data|unsupported/u],
    ['locale', 'const L = [(1234.5).toLocaleString()];\nexport function g(): string { return L[0] ?? ""; }', /module data|unsupported/u],
    ['top-level output', 'const A = [1];\nconsole.log(A);\nexport function g(): number { return A[0] ?? 0; }', /top-level syntax or module side effect/u],
    ['top-level Map', 'const M = new Map<string, number>();\nM.set("a", Math.sin(1));\nexport function g(): number { return M.get("a") ?? 0; }',
      /top-level statements|could not be computed/u],
    ['endless', 'function spin(): number[] { for (;;) {} }\nconst E = [Math.sin(1), ...spin()];\nexport function g(): number { return E[0] ?? 0; }',
      /module data|unsupported/u],
  ]);
});

const NULL_SOURCE = `
const MARKS: readonly (string | null)[] = ['x', null, 'z'];
const HOLES: readonly (number | null)[] = Array.from({ length: 4 }, (_, i) => i % 2 ? null : Math.sqrt(i + 1));
const ROWS: readonly { readonly name: string; readonly parent: string | null }[] = [{ name: 'root', parent: null }, { name: 'a', parent: 'root' }];

export function nulls(): string {
  return MARKS.map(mark => String(mark)).join(',') + ';' + HOLES.map(hole => hole === null ? 'null' : String(hole)).join(',') + ';'
    + ROWS.map(row => row.name + ':' + (row.parent ?? '-')).join(',');
}

export function ranges(): string {
  const out: string[] = [];
  for (const x of [-1, 0, 0.5, 9, 10, NaN]) {
    const low = 0;
    const high = 10;
    out.push(String(x >= low && x < high) + String(x >= 0 && x <= 9) + String(low <= x && high > x) + String(x < low || x >= high)
      + String(x > low && x < high));
  }
  return out.join(',');
}
`;

test('module data holding null and range tests compile and pass Clippy', async t => {
  await compareStrings(t, NULL_SOURCE, ['nulls', 'ranges']);
});

test('module constants holding undefined, null and optional values', async t => {
  await compareStrings(t, `
    const nothing = null;
    const missing: undefined = undefined;
    const fallback: string | undefined = undefined;
    const port: number | null = 80;
    const label: string | null = null;
    export const exportedEmpty: string | undefined = undefined;
    export function empty(): string { return String(nothing) + String(missing) + (nothing ?? 'd') + typeof missing; }
    export function optional(): string {
      return String(fallback ?? 'x') + String(port) + String(label) + String(exportedEmpty) + (label ?? 'y');
    }
  `, ['empty', 'optional']);
});
