// Destructured callback parameters: tuple, array and record patterns unpacked at the start of
// the callback body, compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
interface Point { x: number; y: number; tags: string[] }

export function callbacks(): string {
  const pairs: [string, number][] = [['b', 1], ['a', 2], ['c', 0]];
  const out: string[] = [];
  pairs.forEach(([a, b], i) => { out.push(a + b + i); });
  const points: Point[] = [{ x: 1, y: 2, tags: ['q', 'r'] }, { x: 3, y: 4, tags: [] }];
  const sums = points.map(({ x, y: why }) => x + why);
  const tagged = points.filter(({ tags }) => tags.length > 0).map(({ tags }) => tags.join('+'));
  const sorted = pairs.slice().sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => k + v);
  const grid: number[][] = [[1, 2, 3], [4, 5], []];
  const firsts = grid.map(([head, ...rest]) => (head ?? -1) + rest.length);
  const total = pairs.reduce((sum, [, n]) => sum + n, 0);
  const found = pairs.find(([, n]) => n === 2);
  const index = pairs.findIndex(([name]) => name === 'c');
  const some = points.some(({ x }) => x > 2);
  const every = pairs.every(([name, n]) => name.length === 1 && n >= 0);
  const nested = points.map(({ tags: [first = '-'] }) => first).join();
  const defaulted = pairs.map(([a, b = 1]) => a + b).join();
  return [out.join(), sums.join(), tagged.join(), sorted.join(), firsts.join(), String(total), found ? found[0] : '-', String(index), String(some), String(every), nested, defaulted].join(' ');
}
`;

test('destructured callback parameters match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['callbacks']);
});

test('unsupported destructured callback parameters fail at conversion', async t => {
  await rejects(t, [
    ['accumulator pattern', 'export function f(ps: number[]): number { return ps.reduce(([a], n) => a + n, 0); }\n', /./u],
  ]);
});

const DEFAULTS = `
function excerpts(texts: readonly (string | undefined)[], from: number): { text: string; cut: boolean }[] {
  return texts.map((text = '') => {
    let to = Math.min(text.length, from + 4);
    if (to > 2) to--;
    return { text: text.slice(from, to), cut: to < text.length };
  });
}
interface Row { id: number; tags?: string[] }
let calls = 0;
const fallback = (): number => { calls++; return calls * 10; };
export function main(): string {
  const out: (string | number | boolean)[] = [JSON.stringify(excerpts(['abcdefgh', undefined, 'x'], 1))];
  const numbers: (number | undefined)[] = [1, undefined, 3, undefined];
  out.push(numbers.map((n = fallback()) => n + 1).join(), calls);
  out.push(numbers.map((n = fallback(), i) => n + i).join(), calls);
  out.push(numbers.filter((n = 0) => n > 0).length, numbers.some((n = 7) => n === 7), numbers.findIndex((n = -1) => n < 0));
  numbers.forEach((n = 5, i) => { n += i; out.push(n); });
  out.push([1, 2].map((n = 9) => n * 2).join(), numbers.join());
  const rows: (Row | undefined)[] = [{ id: 1 }, undefined];
  out.push(rows.map(({ id } = { id: 42 }) => id).join());
  const spare: Row = { id: 43 };
  rows.forEach((row = spare) => { row.id += 100; });
  out.push(spare.id, rows[0]!.id, rows.map((row = spare) => row.id).join());
  const lists: (string[] | undefined)[] = [['a', 'b'], undefined];
  out.push(lists.map(([first = '?'] = ['z']) => first).join());
  out.push(lists.map((list = []) => list.length).join());
  const given: string[] = [];
  lists.forEach((list = given) => { list.push('new'); });
  out.push(given.length, lists[0]!.join());
  const nulls: (string | null | undefined)[] = ['a', null, undefined];
  out.push(nulls.map((v = 'd') => v === null ? 'null' : v).join());
  const mixed: (string | number | undefined)[] = ['a', 1, undefined];
  out.push(mixed.map((v = 'd') => typeof v + v).join());
  out.push([3, undefined, 1].map((v: number | undefined = 2) => v).sort((a = 0, b = 0) => a - b).join());
  return out.join('|');
}
`;

test('callback parameters with default values match JavaScript', async t => {
  await compareStrings(t, DEFAULTS, ['main']);
});

test('a default value leaves null of a parameter that may be null or undefined', async t => {
  await compareStrings(t, `
function named(v: string | null | undefined = 'd'): string { return v === null ? 'null' : v; }
export function main(): string {
  const f = (v: string | null | undefined = 'd'): string => v === null ? 'null' : v + (v === 'd');
  const g = ({ v = 'e' }: { v?: string | null }): string => v === null ? 'null' : v;
  return [f(null), f(undefined), f("x"), named(null), named(), named('q'), g({}), g({ v: null }), g({ v: 'a' })].join();
}
`, ['main']);
});

test('unsupported default values of callback parameters fail at conversion', async t => {
  await rejects(t, [
    ['accumulator', 'export function f(ps: (number | undefined)[]): number | undefined { return ps.reduce((a: number | undefined = 1, b = 2) => a + b, 0); }\n', /this callback parameter cannot have a default value/u],
    ['assigned', 'export function f(ps: (string | null | undefined)[]): string { return ps.map((v: string | null | undefined = "d") => { if (v) v = undefined; return String(v); }).join(); }\n', /assigning a parameter that may be null and has a default value is unsupported/u],
  ]);
});
