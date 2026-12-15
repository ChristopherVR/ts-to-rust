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

test('Array.from maps one iterator step at a time and closes only on mapper failure', async t => {
  await compareStrings(t, `
let trace = '';
let offset = 0;
function* numbers(badClose: boolean): Generator<number> {
  try {
    for (let i = 0; i < 3; i++) {
      trace += 'y' + i;
      yield i + offset;
    }
  } finally {
    trace += 'close';
    if (badClose) throw new Error('cleanup');
  }
}
export function ordered(): string {
  trace = '';
  offset = 0;
  const source = numbers(false);
  const result = Array.from(source, (n, i) => {
    trace += 'm' + n;
    offset += 10;
    return n + i;
  });
  return trace + ':' + result.join(',') + ':' + source.next().done;
}
export function interrupted(): string {
  trace = '';
  offset = 0;
  const source = numbers(true);
  try {
    Array.from(source, (n, index) => {
      if (index === 1) throw new Error('mapper');
      return n;
    });
  } catch (e) { trace += ':' + String(e); }
  return trace + ':' + source.next().done;
}
function* words(): Generator<string> { yield 'a'; yield 'b'; }
export function text(): string {
  return Array.from(words(), (word, i) => word + i).join(',');
}
`, ['ordered', 'interrupted', 'text']);
});

test('Array.from closes a custom iterator on mapper errors and skips return on next errors', async t => {
  await compareStrings(t, `
class Input implements IterableIterator<number> {
  count = 0;
  trace = '';
  next(): IteratorResult<number> {
    this.trace += 'n';
    this.count++;
    if (this.count === 3) throw new Error('step');
    return { done: false, value: this.count };
  }
  return(): IteratorResult<number> {
    this.trace += 'r';
    return { done: true, value: undefined };
  }
  [Symbol.iterator](): IterableIterator<number> { return this; }
}
function run(stop: boolean): string {
  const input = new Input();
  try {
    const list = Array.from(input, n => {
      input.trace += 'm' + n;
      if (stop) throw new Error('mapper');
      return n;
    });
    return list.join(',');
  } catch (e) { return input.trace + ':' + String(e); }
}
export function main(): string { return run(false) + '/' + run(true); }
`, ['main']);
});

test('Array.from with a mapping function fails closed', t => {
  rejects(t, [
    ['a mapper that reads the Set', `export function f(): number {
  const s = new Set<number>([1, 2]);
  return Array.from(s, x => x + s.size).length;
}`, /an Array\.from mapping function cannot use the collection it reads/u],
    ['a generator with a thisArg', `function* g(): Generator<number> { yield 1; }
export function f(): number { return Array.from(g(), x => x + 1, {}).length; }`,
    /Array\.from takes an iterable and an optional mapping function/u],
    ['a thisArg', `export function f(xs: number[]): number { return Array.from(xs, x => x, undefined).length; }`,
    /Array\.from takes an iterable and an optional mapping function/u],
  ]);
});
