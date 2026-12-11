import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// `Array.from(iterable, mapper)`: the mapper sees each iterated value and its index, as `map`
// over an array, a string's code points, a Set, Map keys or values, or a typed array.
test('Array.from with a mapping function matches JavaScript', async t => {
  await compareStrings(t, `function codes(text: string): string {
  return Array.from(text, ch => ch.codePointAt(0) ?? -1).join(',');
}
export function main(): string {
  const xs = [3, 1, 2];
  const doubled = Array.from(xs, (x, i) => x * 2 + i);
  const seen = new Set<string>(['b', 'a', 'b', 'c']);
  const upper = Array.from(seen, (s, i) => s.toUpperCase() + i);
  const scores = new Map<string, number>([['x', 1], ['y', 5]]);
  const keys = Array.from(scores.keys(), key => key + '!');
  const values = Array.from(scores.values(), value => value / 2);
  const bytes = Uint8Array.of(250, 7, 0);
  const shifted = Array.from(bytes, b => b + 1);
  const empty = Array.from([] as number[], x => x + 1);
  return [doubled.join(','), upper.join(','), keys.join(','), values.join(','), shifted.join(','),
    String(empty.length), codes('h\\u00e9\\u{1F600}!')].join('|');
}`, ['main']);
});

test('Array.from with a mapping function fails closed', t => {
  rejects(t, [
    ['a mapper that reads the Set', `export function f(): number {
  const s = new Set<number>([1, 2]);
  return Array.from(s, x => x + s.size).length;
}`, /an Array\.from mapping function cannot use the collection it reads/u],
    ['a generator source', `function* g(): Generator<number> { yield 1; }
export function f(): number { return Array.from(g(), x => x + 1).length; }`,
    /Array\.from of an iterator with a mapping function is unsupported/u],
    ['a thisArg', `export function f(xs: number[]): number { return Array.from(xs, x => x, undefined).length; }`,
    /Array\.from takes an iterable and an optional mapping function/u],
  ]);
});
