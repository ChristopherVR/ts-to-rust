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
    ['may be undefined', "export function f(x: number | undefined): string { return JSON.stringify(x); }\n", /may be undefined/u],
    ['optional field spread', "interface P { a: number; b?: number }\nexport function f(p: P): string { const q: P = { ...p, b: 1 }; return JSON.stringify(q); }\n", /property order of/u],
    ['class instance', "class C { a = 1; }\nexport function f(): string { return JSON.stringify(new C()); }\n", /JSON.stringify of/u],
  ]);
});
