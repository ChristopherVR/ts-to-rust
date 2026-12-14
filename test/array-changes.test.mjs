// Array.prototype.splice, `new Array(n)` filled in order by a loop, `||` over values that may
// be undefined, and Object.entries of dictionaries, compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('an error from a comparator call reaches catch and finally without writing back the sort', async t => {
  await compareStrings(t, `
function compare(a: number, b: number): number {
  if (a === 2) throw new Error('stop');
  return a - b;
}
export function run(): string {
  const items = [4, 3, 2, 1];
  let trace = '';
  try {
    items.sort((a, b) => compare(a, b));
    trace += 'sorted';
  } catch (err) {
    if (err instanceof Error) trace += err.message;
  } finally {
    trace += '/' + items.join();
  }
  return trace;
}
`, ['run']);
});

const SOURCE = `function show(items: readonly number[]): string {
  return '[' + items.join(',') + ']';
}

function words(items: readonly string[]): string {
  return '[' + items.join(',') + ']';
}

function change(items: number[], at: number): number[] {
  return items.splice(at, 1, 9, 9);
}

export function splicing(): string {
  const out: string[] = [];
  const cases: [number, number, number][] = [[1, 2, 0], [-2, 1, 1], [10, 1, 0], [-10, 2, 2], [0, 0, 0], [2, -1, 0],
    [1.7, 1.2, 1], [NaN, 1, 0], [1, NaN, 0], [Infinity, 1, 0], [-Infinity, 1, 0], [1, Infinity, 1]];
  for (const [start, count, extra] of cases) {
    const items = [1, 2, 3, 4, 5];
    if (extra) {
      const removed = items.splice(start, count, 7, extra);
      out.push(show(removed) + show(items));
    } else {
      const removed = items.splice(start, count);
      out.push(show(removed) + show(items));
    }
  }
  const letters = ['a', 'b', 'c'];
  out.push(words(letters.splice(1)) + words(letters));
  const more = ['a', 'b', 'c'];
  out.push(words(more.splice(1, 0, 'x', 'y')) + words(more));
  const last = [1, 2, 3];
  last.splice(-1, 1);
  out.push(show(last));
  const param = [1, 2, 3];
  out.push(show(change(param, 1)) + show(param));
  const undef = [1, 2, 3];
  out.push(show(undef.splice(1, undefined)) + show(undef));
  return out.join('|');
}

interface Guide { name: string; value: number }

export function filling(): string {
  const names: readonly string[] = ['a', 'b', 'c'];
  const out: Guide[] = new Array(names.length);
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!;
    out[i] = { name, value: i * 2 };
  }
  const count = 4;
  const squares: number[] = Array(count);
  for (let k = 0; k < count; k += 1) {
    squares[k] = k * k;
  }
  const empty: string[] = new Array(0);
  for (let j = 0; j < 0; ++j) {
    empty[j] = 'x';
  }
  const made = Array.from({ length: 3 }, (_, i) => i + 1);
  return JSON.stringify(out) + '|' + squares.join(',') + '|' + String(empty.length) + '|' + made.join(',');
}

interface Ref { uri?: string; method?: string; count?: number; flag?: boolean }

function lower(ref: Ref): string {
  return ref.method?.toLowerCase() || '';
}

export function choosing(): string {
  const refs: Ref[] = [{ uri: 'a', method: 'SHA1', count: 0, flag: false }, { uri: '', count: NaN }, {}, { count: 3, flag: true, method: '' }];
  return refs.map(ref => [ref.uri || 'none', lower(ref), String(ref.count || -1), String(ref.flag || 'no'), String(ref.uri || ref.method),
    String(ref.count || undefined)].join(':')).join('|');
}

export function dictionaries(): string {
  const avLst: Record<string, number> = { b: 1, 10: 2, a: 3, 2: 4 };
  const out: string[] = [];
  for (const [name, value] of Object.entries(avLst)) out.push(name + '=' + String(value));
  const words: Record<string, string> = {};
  words['x'] = 'y';
  words['1'] = 'one';
  const pairs = Object.entries(words);
  out.push(JSON.stringify(pairs), String(pairs.length), Object.keys(words).join(), Object.values(avLst).join());
  return out.join('|');
}
`;

test('splice, filled arrays, || and Object.entries match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['splicing', 'filling', 'choosing', 'dictionaries']);
});

test('array changes outside the exact forms fail at conversion', async t => {
  await rejects(t, [
    ['holes read', "export function f(): number { const items: number[] = new Array(3); return items.length; }\n", /unsupported/u],
    ['fill loop that skips', "export function f(): number { const items: number[] = new Array(3); for (let i = 0; i < 3; i++) { if (i === 1) continue; items[i] = i; } return items.length; }\n", /unsupported/u],
  ]);
});
