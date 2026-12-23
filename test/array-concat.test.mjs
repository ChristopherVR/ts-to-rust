// `concat` of arrays (src/array-concat.mjs): arrays and single items, shared elements, and
// arguments that run code.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('arrays and items are joined into a new array', t => compareStrings(t, `
interface G { h: number[] }
export function run(): string {
  const g: G = { h: [1] }; const s = g.h; s.push(3); const t = { h: g.h.concat(5) }; const w = g.h.concat([4], 6);
  const names: string[] = ['a']; const more = names.concat('b', ['c', 'd'], names); const none = names.concat();
  none.push('z'); let acc: string[] = []; for (const n of names) acc = acc.concat(n + '!'); acc = acc.concat(names.map(x => x + '?'));
  const o: (number | undefined)[] = [undefined]; const j = o.concat(w, [undefined]);
  return JSON.stringify(g) + JSON.stringify(t) + JSON.stringify(w) + JSON.stringify(names) + JSON.stringify(more) + JSON.stringify(none) + JSON.stringify(acc) + JSON.stringify(j) + ([] as number[]).concat(1, 2).length;
}
`, ['run']));

test('elements stay shared with the arrays they come from', t => compareStrings(t, `
interface P { n: number }
export function run(): string {
  const a: P[] = [{ n: 1 }]; const b = a.concat({ n: 2 }, [{ n: 3 }]); b[0]!.n = 9;
  const rows = [[1], [2]]; const c = rows.concat([[3]]); c[0]!.push(7);
  const flat = [[1, 2], [3]].reduce((x, y) => x.concat(y), [] as number[]);
  const d = 1;
  return JSON.stringify(a) + ';' + JSON.stringify(b) + ';' + JSON.stringify(rows) + ';' + JSON.stringify(c) + ';' + JSON.stringify(flat) + ';' + JSON.stringify(d);
}
`, ['run']));

test('arguments run once, in order', t => compareStrings(t, `
let n = 0; const next = () => ++n;
export function run(): string { n = 0; const a = [5]; return a.concat(next(), [next()], next()).join(); }
`, ['run']));

test('an array changed through another name by a later argument is read after it', t => compareStrings(t, `
const add = (xs: number[]): number => { xs.push(7); return 1; };
const cut = (xs: string[]): string => { xs.length = 0; return 'e'; };
export function run(): string {
  const xs = [1]; const h = { xs }; const r = xs.concat(add(h.xs)); const again = xs.concat([add(h.xs)], 5);
  const names = ['a', 'b']; const held = { names }; const more = ['q'].concat(names, cut(held.names));
  return [r.join(), again.join(), xs.join(), more.join(), names.length].join(';');
}
`, ['run']));

test('structuredClone of shared arrays copies each once', t => compareStrings(t, `
interface State { cells: number[]; tag: string }
export function run(): string {
  const s0: State = { cells: [1], tag: 'x' }; const a = s0.cells; a.push(2);
  const s1 = structuredClone(s0); a.push(3); s1.cells.push(9);
  return JSON.stringify(s0) + JSON.stringify(s1);
}
`, ['run']));


test('concat that would read an array after it changed, or of an unknown value, is refused', t => rejects(t, [
  ['an argument that changes the array', `
function add(a: number[]): number[] { a.push(1); return [a.length]; }
export function run(): string { const a = [5]; return a.concat(add(a)).join(); }`, /concat with an argument that may change the array is unsupported/u],
  ['a value that may be an array', 'export function add(a: number[], v: number | number[]): number[] { return a.concat(v); }', /concat of a value that may or may not be an array is unsupported/u],
  ['spread arguments', 'export function add(a: number[], rows: number[][]): number[] { return a.concat(...rows); }', /concat of spread arguments is unsupported/u],
  ['a clone of instances', `
class P { constructor(public x: number) {} }
export function run(): string { const a = [new P(1)]; const b = a; b.push(new P(2)); return String(structuredClone(a).length); }`, /structuredClone cannot copy/u],
]));
