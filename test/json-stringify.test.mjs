// JSON.stringify of records, arrays, dictionaries, strings, numbers, dates and collections,
// with and without a space, compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
interface Point { x: number; y: number; label?: string; tags: string[] }
interface Doc {
  title: string;
  points: Point[];
  meta: Record<string, number | null>;
  when: Date;
  flag: boolean | undefined;
  nested: Point | null;
  pair: [number, string | undefined];
  mixed: (string | number)[];
}
interface Base { id: number; name: string }
interface Named { id: number; name: string; extra: boolean; more: string }

function doc(): Doc {
  const p: Point = { y: 2, x: 1, tags: ['a', 'b"c\\n\\\\', '\\t\\b\\f\\r'] };
  const q: Point = { y: 4.5, x: -0, label: 'hi\\u0001\\u001f\\ud800 \\udc00x \\ud83d\\ude00 ~', tags: [] };
  const meta: Record<string, number | null> = {};
  meta['b'] = 1;
  meta['a'] = NaN;
  meta['2'] = null;
  meta['1'] = -Infinity;
  meta['01'] = 1e21;
  meta['x'] = 1.5e-7;
  return { title: 't', points: [p, q], meta, when: new Date(0), flag: undefined, nested: null, pair: [1, undefined], mixed: ['a', 2] };
}

export function compact(): string {
  const d = doc();
  const e: Doc = { ...d, title: 'e', when: new Date(NaN), flag: true, nested: d.points[1] ?? null, meta: {} };
  const base: Base = { id: 1, name: 'b' };
  const named: Named = { ...base, extra: false, more: 'two' };
  const map = new Map<string, number>();
  map.set('a', 1);
  const set = new Set<number>();
  set.add(1);
  const bytes = new Uint8Array([1, 2]);
  const floats = new Int16Array([-1, 300, 0]);
  const nest: number[][] = [[], [1], [2, 3]];
  return [JSON.stringify(d), JSON.stringify(e), JSON.stringify(named), JSON.stringify(base),
    JSON.stringify([1, 'x', true]), JSON.stringify('s"\\u0000'), JSON.stringify(-0), JSON.stringify(NaN),
    JSON.stringify(map), JSON.stringify(set),
    JSON.stringify(bytes), JSON.stringify(floats),
    JSON.stringify(new Date(Date.UTC(2020, 1, 29, 1, 2, 3, 4))), JSON.stringify(nest),
    JSON.stringify([undefined, 1] as (number | undefined)[]), JSON.stringify(false),
    JSON.stringify([]), JSON.stringify({empty: [], nested: {a: null, b: undefined}})].join('\\n');
}

export function spaced(): string {
  const d = doc();
  const out: string[] = [];
  for (const space of [2, 0, -1, 1.9, 12, Infinity, NaN]) out.push(JSON.stringify(d, undefined, space));
  for (const space of ['', '\\t', '--', 'abcdefghijklmnop']) out.push(JSON.stringify(d, null, space));
  const nest: number[][][] = [[], [[]], [[1], [2, 3]]];
  out.push(JSON.stringify(nest, undefined, 1));
  const nothing = new Map<string, string>();
  out.push(JSON.stringify({ empty: [] as number[], nothing }, undefined, 4));
  return out.join('\\n');
}
`;

test('JSON.stringify matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['compact', 'spaced']);
});

test('JSON.stringify preserves per-instance field order and sorts only canonical indices', async t => {
  await compareStrings(t, `
type P = { a: number; b: number; 2: number; 10: number; '01': number; '4294967295': number; c?: number | undefined };
export function main(): string {
  const p: P = { a: 1, 10: 10, '01': 0, b: 2, 2: 2, '4294967295': 5 };
  const q: P = { '4294967295': 5, 2: 2, b: 2, c: undefined, '01': 0, 10: 10, a: 1 };
  const direct = [JSON.stringify([p, q]), JSON.stringify([q, p], null, 2), Object.keys(p).join(), Object.keys(q).join()].join('|');
  const boxed: unknown[] = [p, q];
  return [direct, JSON.stringify(boxed),
    Object.keys(boxed[0] as object).join(), Object.keys(boxed[1] as object).join()].join('|');
}
`, ['main']);
});

test('JSON.stringify outside the exact forms fails at conversion', async t => {
  await rejects(t, [
    ['may be undefined or null', "export function f(x: number | null | undefined): string { return JSON.stringify(x); }\n", /may be undefined/u],
  ]);
});

test('JSON.stringify writes a key set over a spread that may lack it in its place', t => compareStrings(t, `
interface P { a: number; b?: number }
function f(p: P): string { const q: P = { ...p, b: 1 }; return JSON.stringify(q); }
export function main(): string { return f({ a: 1 }) + f({ b: 3, a: 2 }) + f({ a: 2, b: 3 }); }
`, ['main']));

test('JSON.stringify of a class instance writes its own fields', async t => {
  await compareStrings(t, `
class C { a = 1; #hidden = 2; b = 'x'; get c(): number { return this.#hidden; } m(): number { return this.a; } }
export function main(): string { return JSON.stringify(new C()) + JSON.stringify([new C()], null, 2) + JSON.stringify(new C().c); }
`, ['main']);
});

test('JSON.stringify writes each member of a union holding objects by its own shape', async t => {
  await compareStrings(t, `
type Cell = { z: number | string | number[]; y?: boolean | number[] | null; w: (string | number)[] | string };
type Item = { a: number; u?: string };
export function records(): string {
  const r: Cell = { z: [1, NaN], y: [-0], w: 'q' };
  const s: Cell = { z: 3, y: null, w: [1, 'b'] };
  const t: Cell = { z: '"\\n', w: '' };
  return JSON.stringify(r) + JSON.stringify(s) + JSON.stringify([t, r]) + JSON.stringify(s, null, 2);
}
export function values(): string {
  const d: Date | string = new Date(0);
  const o: { at: Date | number; t: Uint8Array | string } = { at: d, t: new Uint8Array([1, 2]) };
  const rows: (number | string | number[])[] = [1, 'a', [2, Infinity]];
  return JSON.stringify(o) + JSON.stringify([d]) + JSON.stringify(rows) + JSON.stringify(rows[2] ?? 0);
}
export function nested(): string {
  const list: Item[] = [{ a: 1 }, { a: 2, u: 'k' }];
  const r: { z: number | Item[]; m: Record<string, number | string[]> } = { z: list, m: { a: 1, b: ['c'] } };
  const s: typeof r = { z: 4, m: {} };
  return JSON.stringify([r, s]);
}
export function boxed(): string {
  const r: { z: number | number[] } = { z: [1, 2] };
  const u: unknown = r;
  return JSON.stringify(u);
}
`, ['records', 'values', 'nested', 'boxed']);
});

test('JSON.stringify of class instances, also as members of unions', async t => {
  await compareStrings(t, `
class C { a = 1; }
class D { constructor(public b: string, private c = 2) {} }
export function instance(): string { return JSON.stringify(new C()) + JSON.stringify(new D('x')); }
export function member(): string {
  const r: { z: number | C } = { z: new C() };
  const s: { z: number | C } = { z: 3 };
  return JSON.stringify(r) + JSON.stringify(s) + JSON.stringify([new D('y')], null, 1);
}
`, ['instance', 'member']);
});

test('JSON.stringify of a union member JSON cannot write fails at conversion', async t => {
  await rejects(t, [
    ['bigint', "export function f(): string { const r: { z: number | bigint } = { z: 3 }; return JSON.stringify(r); }\n", /union holding a bigint/u],
  ]);
});
