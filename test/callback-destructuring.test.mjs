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
  return [out.join(), sums.join(), tagged.join(), sorted.join(), firsts.join(), String(total), found ? found[0] : '-', String(index), String(some), String(every)].join(' ');
}
`;

test('destructured callback parameters match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['callbacks']);
});

test('unsupported destructured callback parameters fail at conversion', async t => {
  await rejects(t, [
    ['nested pattern', 'interface P { tags: string[] }\nexport function f(ps: P[]): string[] { return ps.map(({ tags: [first] }) => first ?? ""); }\n', /record destructuring supports plain names only/u],
    ['default in a pattern', 'export function f(ps: [string, number][]): number[] { return ps.map(([a, b = 1]) => b); }\n', /tuple destructuring supports plain names only/u],
    ['accumulator pattern', 'export function f(ps: number[]): number { return ps.reduce(([a], n) => a + n, 0); }\n', /./u],
  ]);
});
