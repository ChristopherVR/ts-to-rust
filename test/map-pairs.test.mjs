import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
const NAMES = ['Rect', 'roundRect', 'Ellipse', 'rect'] as const;
const BY_LOWER: ReadonlyMap<string, string> = new Map(NAMES.map((name) => [name.toLowerCase(), name]));
const WEIGHTS = new Map<string, number>([['a', 1], ['b', 2]]);

export function pairs(): string {
  const parts: string[] = [];
  for (const [k, v] of BY_LOWER) parts.push(k + '=' + v);
  const counted: [string, number][] = [['x', 1], ['y', 2], ['x', 3]];
  const map = new Map(counted);
  for (const [k, v] of map) parts.push(k + v);
  const squares: [number, number][] = [1, 2, -0, NaN].map((n) => [n, n * n]);
  const byNumber = new Map(squares);
  parts.push(String(byNumber.get(0)) + String(byNumber.get(NaN)) + byNumber.size + String(WEIGHTS.get('b')));
  return parts.join(' ');
}
`;

test('new Map from arrays of [key, value] tuples, in functions and module data', async t => {
  await compareStrings(t, SOURCE, ['pairs']);
});

test('new Map from pairs of the wrong shape fails closed', async t => {
  await rejects(t, [
    ['pairs of a different value type', "export function f(): number { const p: [string, string][] = [['a', 'b']]; const m: Map<string, number> = new Map(p as never); return m.size; }",
      /new Map|unsupported/u],
  ]);
});
