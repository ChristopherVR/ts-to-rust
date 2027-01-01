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

// `{ ...rest, lock }`, where a test before it took a value off the type of `lock`.
test('a spread with a narrowed variable matches Node.js', t => compareStrings(t, `
type Lock = 'sdtLocked' | 'contentLocked';
interface Control { id: string; alias?: string; tag?: string; lock?: Lock; checked?: boolean }
const LOCKS: Readonly<Record<string, Lock | 'none'>> = { a: 'none', b: 'contentLocked' };
function relock(list: Control[]): Control[] {
  const lockOf = (control: Control): Control => {
    if (control.tag === undefined) return control;
    const lock = LOCKS[control.tag];
    const { lock: _lock, ...rest } = control;
    return lock === 'none' || lock === undefined ? rest : { ...rest, lock };
  };
  return list.map(lockOf);
}
export function f(): string {
  const list: Control[] = [{ id: '1' }, { id: '2', tag: 'a', lock: 'sdtLocked', checked: true },
    { tag: 'b', id: '3', alias: 'x' }, { id: '4', tag: 'c', lock: 'sdtLocked' }];
  const made = relock(list);
  return JSON.stringify(made) + JSON.stringify(list) + (made[0] === list[0]) + (made[1] === list[1]);
}
type Shape = { kind: 'box'; id: number; width: number } | { kind: 'dot'; id: number };
export function g(): string {
  const out: Shape[] = [];
  const shapes: Shape[] = [{ kind: 'box', id: 1, width: 4 }, { kind: 'dot', id: 2 }];
  for (const shape of shapes) {
    const kind = 'dot';
    const id = shape.id > 1 ? 10 : 20;
    out.push({ ...shape, id });
    if (shape.kind === 'dot') out.push({ ...shape, kind });
  }
  return JSON.stringify(out);
}
`, ['f', 'g']));
