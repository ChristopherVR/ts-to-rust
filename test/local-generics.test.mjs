import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A generic arrow or function of a function is written out for the types its calls give it; a branch
// for another type has nothing left to read from there.
test('generic local functions match Node.js', t => compareStrings(t, `
function outer(value: (n: string) => unknown): string {
  let calls = 0;
  const pick = <T extends string>(name: string, values: readonly T[]): T | undefined => {
    calls++;
    const raw = value(name);
    return values.includes(raw as T) ? (raw as T) : undefined;
  };
  const a = pick('a', ['x', 'y']);
  const b = pick('b', ['p', 'q']);
  return String(a) + String(b) + calls;
}
export function f(): string { return outer(n => n === 'a' ? 'x' : 'z'); }
interface W { phrase: string; n: number }
export function g(): string {
  const wrap = <T extends string | W>(items: readonly T[]) => {
    const seen = new Set<string>();
    return items.flatMap(item => {
      const phrase: unknown = typeof item === 'string' ? item : item?.phrase;
      if (typeof phrase !== 'string' || seen.has(phrase)) return [];
      seen.add(phrase);
      return [{ item, phrase }];
    });
  };
  const id = <T,>(x: T): T => x;
  const s = wrap(['a', 'b', 'a']), w = wrap([{ phrase: 'q', n: 1 }]);
  return s.map(x => x.item + x.phrase).join() + w.map(x => x.item.n + x.phrase).join() + id(1) + id('z');
}
`, ['f', 'g']));

// A callback parameter several local functions call is an owned function value.
test('a callback parameter several closures call matches Node.js', t => compareStrings(t, `
function outer(value: (n: string) => unknown): string {
  const pick = (name: string): string => typeof value(name);
  const pick2 = (name: string): string => typeof value(name) + '2';
  const a = pick('a');
  const c = value('z');
  const b = pick2('b');
  return String(a) + String(b) + pick('q') + typeof c;
}
export function f(): string {
  let log = '';
  const r = outer(n => { log += n; return n === 'a' ? 'x' : 1; });
  return r + log;
}
function twice(run: (n: number) => number, again: (n: number) => number): number { return run(1) + again(2); }
function both(run: (n: number) => number): number { return twice(run, run) + twice(run, n => run(n) * 10); }
export function g(): string { let sum = 0; const r = both(n => { sum += n; return sum; }); return r + ',' + sum; }
function maybe(run?: (n: number) => string): string {
  const one = (): string => run?.(1) ?? 'none';
  const two = (): string => run ? run(2) : 'nothing';
  return one() + two() + one();
}
export function h(): string { return maybe() + maybe(n => 'n' + n); }
`, ['f', 'g', 'h']));

test('results of a generic local function joined in one array match Node.js', t => compareStrings(t, `
interface W { readonly phrase: string; readonly id: string; readonly not?: readonly string[] }
export function outer(a: readonly string[], b: readonly W[]): string {
  const split = (s: string): string[] => s.split(' ');
  const patternsOf = <T extends string | W>(entries: readonly T[]) => {
    const known = new Set<string>();
    return entries.flatMap((entry) => {
      const phrase: unknown = typeof entry === 'string' ? entry : entry?.phrase;
      if (typeof phrase !== 'string') return [];
      const words = split(phrase);
      const key = words.join(' ');
      if (key === '' || known.has(key)) return [];
      known.add(key);
      return [{ entry, phrase, words }];
    });
  };
  const fillers = patternsOf([...a]);
  const wording = patternsOf([...b]);
  const longest = Math.max(1, ...[...fillers, ...wording].map(({ words }) => words.length));
  const ordinary = new Set([...a, ...fillers.flatMap(({ words }) => words)]);
  return longest + [...ordinary].join() + wording.map(w => w.entry.id + w.phrase).join();
}
export function f(): string { return outer(['a b', 'c', 'a b'], [{ phrase: 'x y z', id: '1' }, { phrase: 'q', id: '2', not: ['r'] }]); }
type One = { kind: 'a'; v: number }; type Two = { kind: 'b'; v: string; w?: string };
const ones = [{ kind: 'a' as const, v: 1 }];
function read(x: One | Two): string { return x.kind === 'a' ? 'n' + x.v.toFixed(1) : x.v + ('w' in x); }
export function g(): string {
  const one = ones[0]!;
  const two = { kind: 'b' as const, v: 'q', w: 'e' };
  const all: (One | Two)[] = [one, two, ...ones];
  return read(one) + read(two) + all.map(read).join() + JSON.stringify(all);
}
`, ['f', 'g']));
