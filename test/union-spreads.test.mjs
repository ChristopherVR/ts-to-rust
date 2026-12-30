import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Arrays of several element types spread into one array of their union.
test('spreads of arrays into an array of a wider type match Node.js', t => compareStrings(t, `
interface W { phrase: string; n: number }
interface A { entry: string; words: string[] }
interface B { entry: W; words: string[] }
const as: A[] = [{ entry: 'x', words: ['p'] }];
const bs: B[] = [{ entry: { phrase: 'q', n: 2 }, words: ['r', 's'] }];
export function f(): string {
  const longest = Math.max(1, ...[...as, ...bs].map(({ words }) => words.length));
  const all = [...as, ...bs, ...as];
  return longest + all.map(x => typeof x.entry === 'string' ? x.entry : x.entry.phrase + x.entry.n).join() + all.length + JSON.stringify(all);
}
export function g(): string {
  const n: number[] = [1, 2], s = ['a', 'b'];
  const mixed: (number | string)[] = [...n, 'm', ...s, ...n];
  const opt: (number | undefined)[] = [undefined, ...n];
  const nul: (string | null)[] = [null, ...s];
  return mixed.map(x => typeof x + x).join() + opt.map(String).join() + nul.map(String).join();
}
`, ['f', 'g']));

// A flatMap callback giving an array the program shares.
test('flatMap over shared arrays matches Node.js', t => compareStrings(t, `
interface P { words: string[]; n: number }
export function f(): string {
  const ps: P[] = [{ words: ['a', 'b'], n: 1 }, { words: ['c'], n: 2 }];
  const w = ps[0]!.words;
  w.push('z');
  ps[1]!.words = w;
  const flat = ps.flatMap(({ words }) => words);
  const flat2 = ps.flatMap(p => p.words);
  const flat3 = ps.flatMap(p => { const x = p.words; return x; });
  flat.push('own');
  return flat.join() + flat2.join() + flat3.join() + w.length;
}
export function g(): string {
  const kept: string[] = [];
  const parts = (s: string): string[] => { const out = s.split(' '); kept.push(out[0]!); held.push(out); return out; };
  const held: string[][] = [];
  function named(s: string): string[] { return parts(s); }
  const a = ['x y', 'z'].flatMap(named);
  const b = ['q r', 'z'].flatMap(parts);
  held[0]!.push('late');
  return a.join() + b.join() + held.map(h => h.join('-')).join() + kept.join();
}
`, ['f', 'g']));
