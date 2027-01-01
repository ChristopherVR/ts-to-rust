// Arrays with holes (src/holes.mjs): literals with elisions, `new Array(n)` without a fill,
// writes past the end, `length` assignments and `delete`, and the callback methods that skip
// holes; `map` and the find family over a shared array their callback changes, and callbacks
// that change it and take it as their third argument. Compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

const HOLES = `
export function literal(): string {
  const a = [1, , 3];
  const parts: string[] = [];
  a.forEach((x, i) => { parts.push(i + ':' + x); });
  return [String(a.length), a.join(), parts.join(' '), String(1 in a), String(0 in a), String(Object.hasOwn(a, 2)), String(a[1] === undefined), JSON.stringify(a)].join('|');
}
export function grown(): string {
  const a: number[] = [];
  a[a.length + 2] = 5;
  a.push(7);
  const m = a.map(x => x * 2);
  let t = 0;
  for (const x of a) t += x ?? 100;
  return [String(a.length), a.join('-'), m.join('-'), String(0 in m), String(2 in m), String(t), a.filter(x => x > 0).join(), String(a.some(x => x === undefined)), String(a.every(x => x > 0)), String(a.reduce((acc, x) => acc + x, 0)), String(a.indexOf(7)), String(a.includes(5)), String(a.lastIndexOf(5))].join('|');
}
export function lengths(): string {
  const a = new Array<number>(4);
  a[1] = 10;
  const before = a.length;
  a.length = 2;
  const mid = a.join();
  a.length = 5;
  let r = '';
  try { a.length = -1; } catch (e) { r = (e as Error).name + ':' + (e as Error).message; }
  delete a[1];
  return [String(before), mid, String(a.length), a.join(), r, String(1 in a), JSON.stringify(a)].join('|');
}
export function sorted(): string {
  const a = [5, , 1, , 3];
  a.sort();
  const b = [5, , 1, , 30];
  b.sort((x, y) => y! - x!);
  return [String(a.length), JSON.stringify(a), String(3 in a), JSON.stringify(b)].join('|');
}
interface P { name: string; n: number }
export function strings(): string {
  const a = ['b', , 'a'];
  a[5] = 'c';
  const lens = a.map((x, i) => x!.length + i);
  const keys: string[] = [];
  for (const k of a.keys()) keys.push(String(k));
  const ents: string[] = [];
  for (const [i, v] of a.entries()) ents.push(i + '=' + (v ?? 'u'));
  const spread = [...a];
  const from = Array.from(a);
  a.sort();
  return [a.join('/'), lens.join('/'), keys.join(), ents.join(), String(spread.length), String(spread[1]), String(from.length), String(a.indexOf('c')), String(a.includes('z')), String(a.at(-1)), String(a.findIndex(x => x === undefined)), String(a.findIndex(x => x !== undefined)), JSON.stringify(a)].join('|');
}
export function records(): string {
  const ps = new Array<P>(3);
  ps[1] = { name: 'x', n: 2 };
  const names = ps.map(p => p.name + p.n);
  let count = 0;
  ps.forEach(p => { count += p.n; });
  const popped = ps.pop();
  return [String(names.length), names.join(), String(count), String(popped === undefined), String(ps.length), String(1 in names)].join('|');
}
export function chained(): string {
  const a = [1, , 3, , 5];
  const b = a.map(x => x! * 10);
  const c = b.map(x => x + 1);
  delete c[0];
  const r = c.reduceRight((acc, x, i) => acc + i + ':' + x + ' ', '');
  const nan = [NaN, , 0];
  return [c.join(), r, String(c.filter(x => x > 0).length), String(nan.includes(NaN)), String(nan.indexOf(NaN)), String(nan.includes(-0)), String(nan.lastIndexOf(0))].join('|');
}
export function closures(): string {
  const a = [1, , 3];
  const read = (i: number): string => String(a[i]);
  const parts: string[] = [];
  for (let i = 0; i < a.length; i++) parts.push(read(i) + (i in a ? '+' : '-'));
  return parts.join();
}
export function skips(): string {
  const items: number[] = new Array(3);
  for (let i = 0; i < 3; i++) { if (i === 1) continue; items[i] = i; }
  return String(items.length) + '|' + items.join() + '|' + String(1 in items);
}
export function invalid(): string {
  let r = 'none';
  try {
    const n = -1;
    const a = new Array<number>(n);
    r = String(a.length);
  } catch (e) { r = (e as Error).name; }
  return r;
}
export function strs(): string {
  const words: string[] = [];
  words[3] = 'd';
  words[1] = 'b';
  const up = words.map(w => w.toUpperCase());
  const total = words.reduce((acc, w) => acc + w.length, 0);
  const joined = words.flatMap(w => [w, w]).join('');
  let visits = 0;
  words.forEach(() => { visits++; });
  return [up.join(), String(total), joined, String(visits), String(words.some(w => w === 'b')), String(words.every(w => w.length === 1)), JSON.stringify(up)].join('|');
}
export function truncate(): string {
  const a = [1, 2, 3, 4, 5];
  a.length = 2;
  a.push(9);
  a.length = 4;
  const f = a.filter(() => true);
  return a.join() + '|' + f.join() + '|' + String(a.at(3)) + '|' + String(a.pop()) + '|' + String(a.length);
}
`;

test('holes read as undefined, are not own elements and are skipped by the methods that skip them', async t => {
  await compareStrings(t, HOLES, ['literal', 'grown', 'lengths', 'sorted', 'strings', 'records', 'chained', 'closures', 'skips',
    'invalid', 'strs', 'truncate']);
});

const LIVE = `
export function liveMap(): string {
  const xs = [1, 2, 3, 4];
  const alias = xs;
  const m = xs.map((x, i) => { if (i === 0) alias.pop(); return x * 2; });
  return m.join() + '|' + String(m.length) + '|' + String(3 in m) + '|' + JSON.stringify(m);
}
export function liveFind(): string {
  const xs = [1, 2, 3, 4];
  const alias = xs;
  const seen: string[] = [];
  const found = xs.find((x: number | undefined, i) => { if (i === 0) alias.length = Math.min(alias.length, 2); seen.push(String(x)); return false; });
  const idx = xs.findIndex((x: number | undefined, i) => { alias.push(9); return x === undefined; });
  const last = xs.findIndex((x: number | undefined, i) => { alias.shift(); return x === undefined; });
  return seen.join() + '|' + String(found) + '|' + String(idx) + '|' + String(last) + '|' + xs.join();
}
export function third(): string {
  const xs = [1, 2, 3];
  const alias = xs;
  const seen: string[] = [];
  xs.forEach((x, i, all) => { if (i === 0) alias.pop(); seen.push(x + '/' + all.length); });
  const kept = xs.filter((x, i, all) => { alias.push(i); return all.length > 3; });
  return seen.join() + '|' + kept.join() + '|' + xs.join();
}
export function thirdMap(): string {
  const xs = [1, 2, 3];
  const alias = xs;
  const m = xs.map((x, i, all) => { alias.pop(); return x + all.length; });
  return m.join() + '|' + String(m.length);
}
function bump(xs: number[]): number { xs.forEach((x, i, all) => { all[i] = x + 1; }); return xs.length; }
export function bumped(): string {
  const a = [1, 2, 3];
  const n = bump(a);
  return a.join() + '|' + String(n);
}
`;

const COMPOUND = `
export function compound(): string {
  const a = [1, , 3];
  a[0]! += 10;
  a[1]! += 1;
  a[2]! *= 2;
  a[2]! |= 1;
  a[4]! -= 1;
  a[0]!++;
  a[1]!--;
  --a[2]!;
  a[0]! >>>= 1;
  a[1]! |= 0;
  return [String(a.length), a.join(), String(3 in a), String(4 in a), JSON.stringify(a)].join('|');
}
export function lengthChanges(): string {
  const a = [1, 2, 3];
  a.length++;
  const grown = a.join() + ':' + String(3 in a);
  a.length += 2;
  a.length--;
  a.length -= 3;
  const cut = a.join();
  a.length *= 3;
  let r = 'none';
  try { a.length -= 10; } catch (e) { r = (e as Error).name + ':' + (e as Error).message; }
  a[0]! += 1;
  return [grown, cut, String(a.length), a.join(), r, String(1 in a)].join('|');
}
export function orderOf(): string {
  const a: number[] = [];
  a.length = 2;
  const seen: string[] = [];
  const at = (i: number): number => { seen.push('i' + i); return i; };
  const by = (n: number): number => { seen.push('v' + n); return n; };
  a[at(1) >>> 0]! += by(4);
  a.length += by(1);
  return seen.join() + '|' + a.join() + '|' + String(a.length);
}
`;

const SEARCH = `
export function starts(): string {
  const a = [1, , 3, 1, , 3];
  const s = ['x', , 'y', 'x'];
  const r: string[] = [];
  for (const from of [-10, -4, -1, 0, 1, 2.7, 3, 5, 6, 100, NaN, -Infinity, Infinity, -0]) {
    r.push([a.indexOf(1, from), a.lastIndexOf(3, from), a.indexOf(3, from), a.lastIndexOf(1, from), a.includes(3, from) ? 1 : 0, s.indexOf('x', from), s.lastIndexOf('x', from)].join(' '));
  }
  r.push(String(a.lastIndexOf(1, undefined)) + ' ' + String(a.indexOf(1, undefined)));
  return r.join(';');
}
export function argument(): string {
  const a = [1, , 3];
  a[5] = 6;
  const seen: string[] = [];
  a.forEach((x, i, all) => { seen.push(i + ':' + x + '/' + all.length + '/' + String(i + 1 in all) + '/' + all.indexOf(6)); });
  const m = a.map((x, i, all) => x! + all.length + (all[i + 1] ?? 100));
  const f = a.filter((x, i, all) => all.lastIndexOf(x!) === i);
  const total = a.reduce((acc: number, x, i, all) => acc + x! * all.length, 0);
  const found = a.findIndex((x: number | undefined, i, all) => x === undefined && !(i in all) && all.length > 3);
  const some = a.some((x, i, all) => { let n = 0; all.forEach(() => { n++; }); return n === 3 && x === 6; });
  return [seen.join(' '), m.join(), JSON.stringify(m), f.join(), String(total), String(found), String(some)].join('|');
}
`;

test('searches with a start index and callbacks that read the array itself skip its holes', async t => {
  await compareStrings(t, SEARCH, ['starts', 'argument']);
});

test('compound writes of elements and the length of an array with holes read a hole as NaN', async t => {
  await compareStrings(t, COMPOUND, ['compound', 'lengthChanges', 'orderOf']);
});

test('map and find over a shared array their callback changes, and callbacks taking it, follow the specification', async t => {
  await compareStrings(t, LIVE, ['liveMap', 'liveFind', 'third', 'thirdMap', 'bumped']);
});

// Holes passed to and returned from functions of the program (a parameter only reads them),
// and sort or reverse used as a value that is read at once.
const ACROSS = `
function show(a: number[]): string {
  const parts: string[] = [];
  a.forEach((x, i) => { parts.push(i + ':' + x); });
  return [String(a.length), a.join(), parts.join(' '), String(1 in a), JSON.stringify(a), String(a.indexOf(3)), a.map(x => x * 2).join('/'), relay(a)].join('|');
}
function relay(b: number[]): string { return String(b.filter(x => x > 1).length) + String(Object.hasOwn(b, 1)); }
function make(n: number): number[] {
  const a: number[] = new Array(n);
  a[1] = 7;
  return a;
}
function pass(n: number): number[] { return n > 2 ? make(n) : [1, 2]; }
function view(a: string[]): string {
  let s = '';
  for (const x of a) s += x ?? '-';
  a.forEach((x, i, all) => { s += i + (all.length + x); });
  return s + Array.from(a).join('.') + a.at(-1) + a.findIndex((x: string | undefined) => x === undefined) + a.slice(1).length;
}
function sparse(): string[] {
  const out: string[] = [];
  out[3] = 'd';
  out[1] = 'b';
  delete out[3];
  out.length = 5;
  return out;
}
export function passed(): string {
  const a: number[] = [1];
  a[2] = 3;
  const b = make(4);
  const c = pass(1);
  const d = pass(3);
  const r = sparse();
  r.push('e');
  r[7] = 'h';
  return [show(a), show(b), show([5, 6]), show(c), show(d), show(make(2)), view(r), view(sparse()), view(['x', 'y'])].join(' ; ');
}
export function sortedValues(): string {
  const a = [5, , 1, , 3];
  const s1 = a.sort().join();
  const r1 = a.reverse().join('-');
  a.reverse();
  const b: string[] = ['b'];
  b[4] = 'a';
  const j = JSON.stringify(b.sort());
  const n = b.reverse().indexOf('a') + ',' + b.sort((x, y) => (x! < y! ? 1 : -1)).includes('b') + ',' + b.reverse().length + ',' + b.sort().at(-1);
  b.reverse();
  return [s1, r1, a.join(), j, n, b.join(), String(3 in a), String(0 in b)].join('|');
}
`;

test('arrays with holes pass to and return from functions, and sort or reverse as values read at once', async t => {
  await compareStrings(t, ACROSS, ['passed', 'sortedValues']);
});

// Arrays that store `undefined` alongside holes (`Vec<Option<Option<T>>>`): every read where
// the two agree flattens both layers; `in`, the methods that skip holes, `includes` and
// `indexOf`, `sort` and console output tell them apart.
const BOTH = `
export function reads(): string {
  const a: (number | undefined)[] = [1, , undefined, 4];
  a[6] = undefined;
  a.push(undefined, 7);
  const r: string[] = [];
  r.push(String(a.length), String(a[1]), String(a[2]), String(a[3]), String(a.at(-1)), String(a.at(6)), String(a[5]));
  r.push(String(1 in a), String(2 in a), String(5 in a), String(6 in a), String(Object.hasOwn(a, 2)));
  return r.join(' ');
}
export function iterate(): string {
  const a: (string | undefined)[] = ['a', , undefined, 'd'];
  a[5] = undefined;
  let s = '';
  for (const x of a) s += String(x) + ',';
  const keys: number[] = [];
  for (const k of a.keys()) keys.push(k);
  const ents: string[] = [];
  for (const [i, v] of a.entries()) ents.push(i + '=' + v);
  const vals: string[] = [];
  for (const v of a.values()) vals.push(String(v));
  const spread = [...a];
  const from = Array.from(a);
  return [s, keys.join(), ents.join(), vals.join(), String(spread.length), String(spread[1]), String(from[2])].join(' ');
}
export function finds(): string {
  const a: (number | undefined)[] = [5, , undefined, 4, , 9];
  return [String(a.find(x => x === undefined)), String(a.findIndex(x => x === undefined)),
    String(a.find(x => (x ?? 0) > 4)),
    String(a.includes(undefined)), String(a.indexOf(undefined)), String(a.lastIndexOf(undefined)), String(a.indexOf(4)), String(a.includes(9)), String(a.lastIndexOf(5, -2))].join(' ');
}
export function holesOnlySearch(): string {
  const a = [1, , 3];
  return [String(a.includes(undefined)), String(a.indexOf(undefined)), String(a.lastIndexOf(undefined))].join(' ');
}
export function texts(): string {
  const a: (number | undefined)[] = [1, , undefined, 4];
  a.length = 6;
  const s = a.slice(1, 5);
  return [a.join('-'), JSON.stringify(a), s.join('|'), String(s.length)].join(' ');
}
export function skipping(): string {
  const a: (number | undefined)[] = [1, , undefined, 4];
  let visits = 0;
  a.forEach(() => { visits++; });
  const m = a.map(x => x === undefined ? 'u' : 'd');
  return [String(visits), m.join(), String(m.length), String(1 in m), String(2 in m),
    String(a.filter(x => x === undefined).length), String(a.some(x => x === undefined)), String(a.every(x => x !== undefined)),
    String(a.reduce((acc: number, x) => acc + (x ?? 100), 0)), a.flatMap(x => [x ?? 0]).join()].join(' ');
}
export function removes(): string {
  const a: (number | undefined)[] = [undefined, , 3, undefined];
  a.length = 6;
  a.push(undefined);
  const r: string[] = [];
  r.push(String(a.pop()), String(a.length), String(a.pop()), String(a.length), String(a.pop()), String(a.length), String(a.pop()));
  r.push(String(a.shift()), String(a.length), String(a.shift()), String(0 in a), String(a.shift()), JSON.stringify(a));
  const b = [1, , 3];
  r.push(String(b.shift()), String(b.shift()), String(0 in b), String(b.shift()), String(b.shift()), String(b.length));
  return r.join(' ');
}
export function sorts(): string {
  const a: (string | undefined)[] = ['b', , undefined, 'a', , undefined, 'c'];
  a.sort();
  const b: (number | undefined)[] = [3, undefined, , 1, 2];
  b.sort((x, y) => x! - y!);
  const c: (number | undefined)[] = [3, undefined, , 1];
  const j = c.sort().join('/');
  return [JSON.stringify(a), String(a.length), String(4 in a), String(5 in a), String(a[4]), JSON.stringify(b), String(3 in b), String(4 in b), j, String(2 in c), String(3 in c)].join(' ');
}
export function compound(): string {
  const a: (number | undefined)[] = [1, , undefined];
  a[0]! += 1;
  a[1]! += 1;
  a[2]! += 1;
  a[4]! += 1;
  return [a.join(), String(3 in a)].join(' ');
}
export function mapped(): string {
  const a = [1, , 3, 4];
  const m = a.map(x => x! > 2 ? undefined : x);
  return [String(m.length), JSON.stringify(m), String(1 in m), String(2 in m), m.join('-'), String(m.indexOf(undefined)), String(m.includes(undefined))].join(' ');
}
`;

test('arrays that store undefined alongside holes read each path as Node does', async t => {
  await compareStrings(t, BOTH, ['reads', 'iterate', 'finds', 'holesOnlySearch', 'texts', 'skipping', 'removes', 'sorts', 'compound', 'mapped']);
});

const BOTH_ACROSS = `
function show(a: (number | undefined)[]): string {
  const parts: string[] = [];
  a.forEach((x, i) => { parts.push(i + ':' + x); });
  return [String(a.length), a.join(), parts.join(' '), String(1 in a), String(2 in a), JSON.stringify(a), String(a.indexOf(undefined)), String(a.includes(undefined)), String(a[2])].join('|');
}
function make(n: number): (number | undefined)[] {
  const a: (number | undefined)[] = new Array(n);
  a[1] = undefined;
  a[2] = 3;
  return a;
}
function single(): (number | undefined)[] {
  const a = [1, , 3];
  return a;
}
function pick(n: number): (number | undefined)[] { return n > 2 ? make(n) : single(); }
export function passed(): string {
  const a: (number | undefined)[] = [1, , undefined];
  const b = make(4);
  b.push(undefined);
  const c = pick(1);
  const d = pick(5);
  return [show(a), show(b), show([5, undefined]), show(c), show(d), show(make(3)), show(single())].join(' ; ');
}
`;

test('arrays that store undefined alongside holes pass to and return from functions', async t => {
  await compareStrings(t, BOTH_ACROSS, ['passed']);
});

// `sort` and `reverse` of an array with holes as values kept by a local (the array used no
// more), iterated by a loop that leaves the array alone, spread or given to `Array.from`.
const SORTED = `
export function kept(): string {
  const a = [5, , 1, , 3];
  const b = a.sort();
  b.push(9);
  const c: (string | undefined)[] = ['b', , undefined, 'a'];
  const d = c.reverse();
  return [b.join(), String(b.length), String(4 in b), String(3 in b), JSON.stringify(d), String(1 in d), String(2 in d), String(d.indexOf(undefined))].join(' ');
}
export function iterated(): string {
  const a = [5, , 1, , 3];
  let s = '';
  for (const x of a.reverse()) s += String(x) + ',';
  for (const x of a.sort((p, q) => q! - p!)) s += String(x) + ';';
  const c: (number | undefined)[] = [2, undefined, , 1];
  for (const x of c.sort()) s += String(x) + '/';
  const spread = [...c.reverse()];
  const from = Array.from(a.sort());
  return [s, a.join(), String(1 in a), c.join(), String(spread.length), String(spread[0]), from.join()].join(' ');
}
`;

test('sort and reverse of an array with holes kept or iterated as values', async t => {
  await compareStrings(t, SORTED, ['kept', 'iterated']);
});

// Parameters that leave holes in the arrays their callers lend, or change or return arrays with
// holes they are given: the callers' locals hold holes too.
const CHANGED = `
function grow(a: number[], n: number): void {
  if (!Number.isInteger(n) || n < 0) return;
  a[a.length + n] = n;
  a.length += 1;
}
function clear(a: number[], i: number): void { delete a[i]; }
function bump(xs: number[]): void { xs[0] = (xs[0] ?? 0) + 1; xs.push(7); }
function relay(a: number[]): void { grow(a, 1); }
export function changed(): string {
  const a = [1, 2, 3];
  grow(a, 2);
  clear(a, 0);
  relay(a);
  const b: number[] = [];
  bump(b);
  const c: number[] = new Array(3);
  c[2] = 3;
  bump(c);
  return [a.join(), String(a.length), String(0 in a), String(4 in a), JSON.stringify(a), b.join(), c.join(), String(1 in c), String(c.length)].join(' ');
}
function same(a: number[]): number[] { return a; }
function either(a: number[], b: number[], first: boolean): number[] { return first ? a : b; }
export function returned(): string {
  const a: number[] = [1];
  a[2] = 3;
  const b = same(a);
  b.push(4);
  const c = same([7, 8]);
  const d: number[] = new Array(2);
  d[1] = 5;
  const d2: number[] = [];
  d2.length = 1;
  const e = either(d, d2, true);
  return [b.join(), String(1 in b), String(b.length), c.join(), e.join(), String(0 in e)].join(' ');
}
`;

test('functions change, leave holes in and return the arrays with holes they are given', async t => {
  await compareStrings(t, CHANGED, ['changed', 'returned']);
});

// Arrays with holes in class fields, static fields and module data: changed in place through
// their field, read where they are.
const FIELDS = `
class Grid {
  cells: number[] = new Array<number>(3);
  static shared: string[] = [];
  names: string[];
  constructor() {
    this.names = new Array<string>(2);
    this.cells[0] = 1;
    this.cells[2] = 3;
    this.names[3] = 'd';
  }
  put(i: number, v: number): void { if (Number.isInteger(i) && i >= 0) this.cells[i] = v; }
  bump(i: number): void { if (Number.isInteger(i) && i >= 0) { this.cells[i]! += 2; this.cells[i]!++; } }
  cut(n: number): void { this.cells.length = n; }
  drop(i: number): void { delete this.cells[i]; }
  show(): string {
    const parts: string[] = [];
    this.cells.forEach((x, i) => { parts.push(i + ':' + x); });
    let t = 0;
    for (const x of this.cells) t += x ?? 100;
    const m = this.cells.map(x => x * 2);
    return [this.cells.length, this.cells.join('-'), JSON.stringify(this.cells), parts.join(' '), String(t), String(0 in this.cells),
      String(1 in this.cells), String(Object.hasOwn(this.cells, 2)), m.length, String(this.cells.indexOf(3)), String(this.cells.includes(7)),
      String(this.cells.some(x => x > 2)), String(this.cells.every(x => x > 0)), String(this.cells.reduce((a, x) => a + x, 0)),
      String(this.cells[1]), String(this.cells.at(-1)), this.cells.filter(x => x > 1).join()].join('|');
  }
}
export function fields(): string {
  const k = new Grid();
  const out: string[] = [k.show()];
  k.put(6, 7);
  out.push(k.show());
  k.bump(1);
  k.bump(0);
  out.push(k.show());
  k.drop(2);
  k.cut(9);
  out.push(k.show());
  k.cells.sort((a, b) => b - a);
  out.push(k.show());
  k.cells.reverse();
  out.push(k.show());
  k.cells.push(4);
  const p = k.cells.pop();
  const s = k.cells.shift();
  out.push(String(p) + String(s) + k.show());
  k.cells.length += 2;
  k.cells.length--;
  out.push(k.show());
  try { k.cut(-1); } catch (e) { out.push((e as Error).name + ': ' + (e as Error).message); }
  out.push(k.names.join('/') + k.names.length + JSON.stringify(k.names));
  Grid.shared[2] = 'x';
  Grid.shared.sort();
  out.push(JSON.stringify(Grid.shared) + String(0 in Grid.shared));
  k.cells = new Array<number>(2);
  k.cells[2] = 6;
  out.push(k.show());
  return out.join('\\n');
}

class Log {
  lines: string[] = [];
  private marks = new Array<boolean>(2);
  add(i: number, s: string): void { if (Number.isInteger(i) && i >= 0) this.lines[i] = s; }
  mark(i: number): void { if (Number.isInteger(i) && i >= 0) this.marks[i] = true; }
  dump(): string {
    const r = this.lines.map((s, i, all) => s + i + all.length + String(0 in all));
    const keys: string[] = [];
    for (let k = 0; k < this.lines.length; k++) keys.push(String(k in this.lines));
    const e: string[] = [];
    for (const [i, v] of this.lines.entries()) e.push(i + '=' + (v ?? '-'));
    return [r.join(), JSON.stringify(r), keys.join(), e.join(), this.lines.slice(1).length, this.marks.join(), String(this.marks.indexOf(true)),
      this.lines.find((x: string | undefined) => x !== undefined), Array.from(this.lines).length, this.lines.flatMap(x => [x, x]).join()].join('|');
  }
}
export function strings(): string {
  const l = new Log();
  l.add(2, 'b');
  l.add(0, 'a');
  l.mark(4);
  const one = l.dump();
  l.lines.sort();
  l.add(5, 'z');
  l.lines.reverse();
  return one + '\\n' + l.dump();
}

class Guarded {
  xs = [1, 2];
  f(): void { this.xs = []; }
  put(i: number): void { if (Number.isInteger(i) && i >= 0 && i < this.xs.length) { this.f(); this.xs[i] = 1; } }
  size(n: number): void { this.xs.length = n; }
  grow(): void { this.xs[this.xs.length + 1] = 2; }
}
export function guarded(): string {
  const k = new Guarded();
  k.put(1);
  const one = JSON.stringify(k.xs);
  k.size(3);
  const two = JSON.stringify(k.xs) + String(0 in k.xs);
  k.grow();
  return [one, two, JSON.stringify(k.xs), String(k.xs.length)].join(' ');
}
`;

test('fields and static fields with holes change in place and read as Node reads them', async t => {
  await compareStrings(t, FIELDS, ['fields', 'strings', 'guarded']);
});

const DATA = `
const M: number[] = [];
let L: string[] = ['a', 'b'];
const T = [1, , 3];
function put(i: number, v: number): void { if (Number.isInteger(i) && i >= 0) M[i] = v; }
export function data(): string {
  put(3, 1);
  put(1, 2);
  M.push(9);
  const parts: string[] = [];
  M.forEach((x, i) => { parts.push(i + '=' + x); });
  L.length = 4;
  L[6] = 'z';
  delete L[0];
  L.sort();
  T.reverse();
  const a = [M.length, M.join(), JSON.stringify(M), parts.join(' '), String(0 in M), String(M.indexOf(9)), L.join('/'), JSON.stringify(L), String(1 in L), T.join(), String(1 in T)].join('|');
  L = ['q'];
  L[2] = 'r';
  M.length = 1;
  return a + '|' + L.join() + JSON.stringify(L) + M.join();
}
`;

const DATA_TOP = `
const M: number[] = [1];
M[3] = 4;
M.length = 6;
function put(i: number, v: number): void { if (Number.isInteger(i) && i >= 0) M[i] = v; }
export function g(): string {
  const before = JSON.stringify(M) + String(1 in M) + M.length;
  put(7, 2);
  return before + JSON.stringify(M) + String(5 in M) + M.filter(x => x > 0).length;
}
`;

test('module data with holes changes in place, also from top-level code', async t => {
  await compareStrings(t, DATA, ['data']);
  await compareStrings(t, DATA_TOP, ['g']);
});

test('console output shows the holes of fields and static fields', async t => {
  await matchesNode(t, `
import { inspect } from 'node:util';
class Log {
  lines: string[] = [];
  static nums: number[] = [];
  add(i: number, s: string): void { if (Number.isInteger(i) && i >= 0) this.lines[i] = s; }
}
export function g(): string {
  const l = new Log();
  l.add(2, 'b');
  l.add(5, 'a');
  console.log(l.lines);
  Log.nums[3] = 1;
  Log.nums.push(4);
  console.log(Log.nums, l.lines.length);
  return inspect(l.lines) + inspect(Log.nums);
}
`);
});

// Parameters given holes that sort, reverse or shift them, or return them after changing them;
// sorted and reversed values kept while the array is still read.
const PARAMS = `
function srt(x: number[]): void { x.sort(); }
function rev(x: number[]): void { x.reverse(); }
function sh(x: number[]): number | undefined { return x.shift(); }
function mk(): number[] { const a = new Array<number>(5); a[0] = 3; a[2] = 1; a[4] = 2; return a; }
export function params(): string {
  const a = mk();
  srt(a);
  const b = mk();
  rev(b);
  const c = mk();
  const s = sh(c);
  return JSON.stringify(a) + JSON.stringify(b) + JSON.stringify(c) + String(s) + c.length + String(0 in c) + String(1 in c);
}

function lengthen(x: number[]): number[] { x.length = 5; x[1] = 9; return x; }
export function returnedChanged(): string {
  const a = [1, 2];
  const b = lengthen(a);
  return JSON.stringify(b) + b.length + String(3 in b);
}

export function keptSorted(): string {
  const a = [3, , 1];
  const b = a.sort();
  return b.join() + a.length + JSON.stringify(a) + String(1 in b) + String(2 in a);
}
export function keptReversed(): string {
  const a = [3, , 1, , 7];
  let s = '';
  for (const x of a.reverse()) s += String(x) + a.length + String(a[0]) + ';';
  const c = [5, , 2];
  const d = c.reverse();
  c.forEach(x => { s += x; });
  return s + d.join('/') + c.indexOf(2);
}
`;

test('parameters with holes sort, reverse, shift and return the arrays they change', async t => {
  await compareStrings(t, PARAMS, ['params', 'returnedChanged', 'keptSorted', 'keptReversed']);
});

// Random sequences of changes and reads of an array with holes in a field, a static field,
// module data, a local and a local lent to a function that changes it, compared with Node.
function sequences(seed, count) {
  const random = n => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const change = a => {
    const i = random(9);
    const v = random(50) - 10;
    return [
      `${a}[${i}] = ${v};`, `delete ${a}[${i}];`, `${a}.length = ${random(10)};`, `${a}.push(${v});`, `${a}.pop();`, `${a}.shift();`,
      `${a}.sort((x, y) => x - y);`, `${a}.sort();`, `${a}.reverse();`, `${a}[${i}]! += ${v};`, `${a}.length++;`,
      `${a}.length += ${random(3)};`, `if (${a}.length > 0) ${a}.length--;`,
    ][random(13)];
  };
  const read = a => [`out.push(String(${a}.length), JSON.stringify(${a}), ${a}.join());`,
    `for (let i = 0; i < 9; i++) out.push(String(i in ${a}));`, `${a}.forEach((x, i) => { out.push(i + '=' + x); });`,
    `out.push(${a}.map(x => x * 2).join(), ${a}.filter(x => x > 5).join());`,
    `out.push(String(${a}.indexOf(${random(40)})), String(${a}.lastIndexOf(${random(40)})), String(${a}.includes(${random(40)})));`,
    `out.push(String(${a}.some(x => x > 20)), String(${a}.every(x => x > 0)), String(${a}.reduce((s, x) => s + x, 0)));`,
    `out.push(String(${a}[${random(9)}]), String(${a}.at(-1)), String(${a}.findIndex((x: number | undefined) => x === undefined)));`,
    `for (const x of ${a}) out.push(String(x));`].join('\n  ');
  let source = 'class Box {\n  items: number[] = new Array<number>(3);\n  static all: number[] = [];\n}\nconst DATA: number[] = [];\n';
  source += `function change(p: number[]): void {\n  ${Array.from({ length: 5 }, () => change('p')).join('\n  ')}\n}\n`;
  const names = [];
  for (let n = 0; n < count; n++) {
    const kind = n % 5;
    const a = ['box.items', 'Box.all', 'DATA', 'a', 'a'][kind];
    names.push(`s${n}`);
    source += `export function s${n}(): string {\n  const out: string[] = [];\n`;
    source += ['  const box = new Box();\n', '  Box.all.length = 0;\n', '  DATA.length = 0;\n', `  const a = new Array<number>(${random(5)});\n`,
      `  const a = new Array<number>(${random(5)});\n`][kind];
    source += `  ${a}[1] = 4;\n`;
    for (let k = 0; k < 12; k++) {
      source += kind === 4 && k === 6 ? '  change(a);\n' : `  ${change(a)}\n`;
      if (k % 4 === 3) source += `  ${read(a)}\n`;
    }
    source += `  ${read(a)}\n  return out.join('\\n');\n}\n`;
  }
  return { source, names };
}

test('random changes of arrays with holes in fields, module data, locals and parameters match Node', async t => {
  for (const seed of [3, 17, 2024]) {
    const { source, names } = sequences(seed, 10);
    await compareStrings(t, source, names);
  }
});

test('arrays with holes outside the exact forms fail at conversion', async t => {
  const holey = 'const a: number[] = []; a[a.length + 1] = 2;';
  await rejects(t, [
    ['returned when it stores undefined alongside holes', 'function f(x: (number | undefined)[]): (number | undefined)[] { return x; }\nexport function g(): string { const a = [1, , undefined]; const b = f(a); return b.join(); }',
      /cannot be returned when it stores undefined alongside holes/u],
    ['find taking an array that stores both', 'export function g(): string { const a = [1, , 2]; a.push(undefined); return String(a.find((x, i, all) => all.length > i)); }',
      /find of an array that stores both holes and undefined cannot take the array as an argument/u],
    ['sorted as a value kept while the array still changes', 'export function g(): string { const a = [3, , 1]; const b = a.sort(); a.push(1); return b.join() + a.length; }', /can be sorted as a value only to read the result at once/u],
    ['sorted as a value kept while the result changes', 'export function g(): string { const a = [3, , 1]; const b = a.sort(); b.push(1); return b.join() + a.length; }', /can be sorted as a value only to read the result at once/u],
    ['sorted as a value kept in a loop', 'export function g(): string { const a = [3, , 1]; let s = \'\'; for (let i = 0; i < 2; i++) { const b = a.sort(); s += b.join(); } return s; }', /can be sorted as a value only/u],
    ['reversed as a value iterated by a loop that changes it', 'export function g(): string { const a = [3, , 1]; let s = \'\'; for (const x of a.reverse()) { s += String(x); a.push(1); } return s; }', /can be reversed as a value only to read the result at once/u],
    ['assigned again', 'export function g(): string { let a = [3, , 1]; a = [1]; return a.join(); }', /cannot be assigned again/u],
  ]);
});

// A write that always goes past the end of an array that cannot hold holes fails at conversion
// (it would otherwise panic where JavaScript leaves holes).
// Element writes the program shows land inside the array or at its end keep the dense array.
const INSIDE = `
const TABLE = [0, 0, 0];
function slot(): number { return 1; }
class Grid {
  cells: number[] = [0, 0, 0];
  #live: boolean[] = [true, true];
  clear(): void { for (let i = 0; i < this.cells.length; i++) this.cells[i] = 0; }
  set(i: number, v: number): void { if (Number.isInteger(i) && i >= 0 && i <= this.cells.length) this.cells[i] = v; }
  negate(v: number): void { const k = this.cells.indexOf(v); if (k !== -1) this.cells[k] = -v; }
  count(): void { for (let i = this.cells.length - 1; i >= 0; i--) this.cells[i] = i * 10; }
  drop(at: number): void { if (!Number.isInteger(at) || at < 0 || at >= this.#live.length) return; this.#live[at] = false; }
  live(): string { return this.#live.join(); }
  trim(): void { this.cells.length = Math.min(this.cells.length, 2); }
}
function doubled(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) { const v = i * 2; out[i] = v; }
  return out;
}
function bump(xs: number[]): void { for (let i = 0; i < xs.length; i++) { const x = xs[i]!; if (x > 1) xs[i] = x + 100; } }
export function inside(): string {
  const g = new Grid();
  g.set(1, 5); g.set(3, 7); g.set(9, 1); g.set(-1, 1); g.set(0.5, 1);
  const before = g.cells.join();
  g.negate(7); g.clear(); g.count(); g.drop(1); g.drop(5); g.trim();
  const a = doubled(4);
  bump(a);
  const list: number[] = [];
  list.push(3, 4);
  list[1] = 9;
  list[list.length] = 10;
  const mark = list.length;
  list.push(11, 12);
  list.length = mark;
  TABLE[slot()] = 5;
  TABLE[3] = 6;
  const grid = new Array<number>(3).fill(0);
  for (let i = 0; i < 3; i++) grid[i] = i + 1;
  return [before, g.cells.join(), g.live(), a.join(), list.join(), TABLE.join(), grid.join()].join(' ');
}
// A write the program does not show stays inside makes a local an array with holes.
export function sparse(): string {
  const xs: number[] = [];
  for (let k = 0; k < 6; k += 2) xs[k] = k;
  const ys = [1, 2];
  let n = 0;
  for (const s of ['a', 'bb', 'ccc']) n += s.length;
  ys[n] = 9;
  ys[Math.floor(n / 2)] = 4;
  return [xs.length, xs.join(), String(1 in xs), JSON.stringify(ys), ys.length].join(' ');
}
`;

test('element writes shown to stay inside the array keep it dense, and other writes give a local holes', async t => {
  await compareStrings(t, INSIDE, ['inside', 'sparse']);
});

// (Element writes that nothing shows in bounds are tested when they run: see unproven-writes.test.mjs.)
test('length changes that may grow arrays that cannot hold holes fail at conversion', async t => {
  await rejects(t, [
    ['a length that may grow a value read from another collection', 'export function g(rows: number[][], n: number): string { const row = rows[0]; if (row) row.length = n; return rows.join(); }',
      /a length change that may grow the array or set an invalid length is unsupported/u],
  ]);
});

// Writes counted from the end of an array known not to be empty, remainders by its length, and
// length decrements of an array known long enough keep it dense.
const FROM_END = `
function lastAfterPush(): string {
  const a: number[] = [];
  a.push(1);
  a[a.length - 1] = 5;
  a.push(2, 3);
  a[a.length - 3] = 7;
  return a.join();
}
function lastGuarded(a: number[]): string {
  if (a.length > 0) a[a.length - 1] = 5;
  if (a.length) a[a.length - 1]! += 1;
  if (a.length >= 2) a[a.length - 2] = 9;
  return a.join();
}
function lastAfterExit(a: number[]): string {
  if (a.length === 0) return 'empty';
  a[a.length - 1] = 5;
  return a.join();
}
function mirrored(a: number[]): string {
  for (let i = 0; i < a.length; i++) a[a.length - 1 - i] = i * 10;
  return a.join();
}
function ring(): string {
  const buf = [0, 0, 0];
  for (let i = 0; i < 10; i++) buf[i % buf.length] = i;
  const next = [0, 0, 0, 0];
  let head = 0;
  for (let i = 0; i < 10; i++) {
    next[(head + 1) % next.length] = i;
    head = (head + 1) % next.length;
  }
  return buf.join() + ' ' + next.join() + ' ' + head;
}
class Ring {
  #buf: number[];
  #head = 0;
  constructor(n: number) { this.#buf = new Array<number>(n).fill(0); }
  push(x: number): void {
    if (this.#buf.length === 0) return;
    this.#buf[this.#head % this.#buf.length] = x;
    this.#head++;
  }
  all(): string { return this.#buf.join(); }
}
class Queue {
  private items: number[];
  private head = 0;
  private count = 0;
  constructor(n: number) { this.items = new Array<number>(n).fill(0); }
  add(x: number): void {
    if (this.items.length > 0) {
      this.items[(this.head + this.count) % this.items.length] = x;
      this.count++;
    }
  }
  all(): string { return this.items.join(); }
}
function rings(): string {
  const r = new Ring(3);
  for (let i = 0; i < 7; i++) r.push(i);
  const empty = new Ring(0);
  empty.push(1);
  const q = new Queue(4);
  for (let i = 0; i < 6; i++) q.add(i * 2);
  return r.all() + '|' + empty.all() + '|' + q.all();
}
class Stack {
  xs = [1, 2, 3];
  drop(): void { if (this.xs.length > 0) this.xs.length--; }
  cut(): void { if (this.xs.length >= 2) this.xs.length -= 2; }
  top(v: number): void { if (this.xs.length !== 0) this.xs[this.xs.length - 1] = v; }
}
function lengths(a: number[]): string {
  const s = new Stack();
  s.drop();
  s.top(8);
  const one = s.xs.join();
  s.cut();
  s.drop();
  s.top(4);
  if (a.length > 0) a.length = a.length - 1;
  return one + '/' + s.xs.join() + '/' + a.join();
}
function truncated(a: number[], n: number): string {
  if (Number.isInteger(n) && n >= 0 && n < a.length) a.length = n;
  return a.join();
}
// Every call passes an integer from 0, so the test against the length suffices.
function set(xs: number[], i: number): void { if (i < xs.length) xs[i] = 1; }
function params(): string {
  const a = [0, 0, 0];
  set(a, 1);
  set(a, 5);
  set(a, 3);
  for (let k = 0; k < 2; k++) set(a, k * 2);
  return a.join();
}
function nullish(): string {
  const a: (number | undefined)[] = [1, undefined];
  if (a.length > 0) a[a.length - 1] ??= 3;
  return a.join();
}
function grid(): string {
  const g = [[0, 0], [0, 0, 0]];
  for (let y = 0; y < g.length; y++) for (let x = 0; x < g[y]!.length; x++) g[y]![x] = x + y * 10;
  return g.map(row => row.join()).join('|');
}
function ensure(a: number[], i: number): string {
  if (!Number.isInteger(i) || i < 0) return '';
  while (a.length <= i) a.push(0);
  a[i] = 1;
  return a.join();
}
export function fromEnd(): string {
  return [lastAfterPush(), lastGuarded([1, 2, 3]), lastGuarded([4]), lastGuarded([]), lastAfterExit([]), lastAfterExit([1, 2]),
    mirrored([1, 2, 3, 4]), ring(), rings(), lengths([1, 2]), lengths([]), truncated([1, 2, 3], 1), truncated([1], 4), params(),
    nullish(), grid(), ensure([1], 3), ensure([1, 2], 0)].join(' ; ');
}
`;

test('writes from the end, remainders by the length and length decrements shown in bounds keep arrays dense', async t => {
  await compareStrings(t, FROM_END, ['fromEnd']);
});

// A literal index counted from the pushes before it, where the test around the write pops:
// the local takes holes.
test('a pop in the test around a write undoes the length counted before it', async t => {
  await compareStrings(t, `export function poppedInTest(): string {
  const a: number[] = [5];
  a.push(1);
  if (a.pop()! > 0 && a.pop()! > 0) a[1] = 2;
  return JSON.stringify(a) + ' ' + a.length;
}`, ['poppedInTest']);
});

// Writes at an index not shown to be an array index set an element or a plain property, as
// in JavaScript (src/index-writes.mjs).
const ANY_INDEX = `
class K { xs: number[] = []; put(i: number): void { this.xs[i] = 1; } }
class U { xs: (number | undefined)[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = undefined; } }
export function field(): string { const k = new K(); k.put(3); k.put(-1); k.put(1.5); return k.xs.join() + k.xs.length; }
export function stored(): string { const k = new U(); k.put(3); return k.xs.join() + JSON.stringify(k.xs) + k.xs.length; }
export function negative(): string { const a: number[] = []; for (let i = 0; i < 3; i++) a[i - 1] = i; return a.join() + a.length; }
function at(i: number): string { const a: number[] = []; a[i] = 1; return a.join() + a.length; }
export function parameter(): string { return [at(2), at(-2), at(0.5), at(NaN)].join(' '); }
const M: number[] = [];
function set(i: number): string { M[i] = 1; return M.join() + M.length; }
export function moduleData(): string { return [set(1), set(-1), set(3)].join(' '); }
`;

test('element writes at any index match Node', t => compareStrings(t, ANY_INDEX, ['field', 'stored', 'negative', 'parameter', 'moduleData']));

// Arrays with holes that are passed, returned, copied and stored where an array without holes was expected.
const HANDED = `
export function f(x: number[]): string { return x.join(); }
export function g(): string { const a: number[] = []; a[a.length + 1] = 2; return f(a); }
export function passedEntryPointFunction(): string { return [String(f([1, 2, 3])), String(f([])), String(f([7])), String(g())].join(' ; '); }
export function returnedEntryPointFunctionG(): number[] { const a: number[] = []; a[a.length + 1] = 2; return a; }
export function returnedEntryPointFunction(): string { return [String(returnedEntryPointFunctionG())].join(' ; '); }
function returnedFunctionPassedAndReadDirectlyF(x: number[]): number[] { return x; }
export function returnedFunctionPassedAndReadDirectlyG(): string { const a: number[] = []; a[a.length + 1] = 2; return returnedFunctionPassedAndReadDirectlyF(a).join(); }
export function returnedFunctionPassedAndReadDirectly(): string { return [String(returnedFunctionPassedAndReadDirectlyG())].join(' ; '); }
function returnedFunctionPassedWhileStillUsedF(x: number[]): number[] { return x; }
export function returnedFunctionPassedWhileStillUsedG(): string { const a: number[] = []; a[a.length + 1] = 2; const b = returnedFunctionPassedWhileStillUsedF(a); return b.join() + a.length; }
export function returnedFunctionPassedWhileStillUsed(): string { return [String(returnedFunctionPassedWhileStillUsedG())].join(' ; '); }
function returnedFunctionChangesWhileStillUsedF(x: number[]): number[] { x[0] = 1; return x; }
export function returnedFunctionChangesWhileStillUsedG(): string { const a: number[] = []; a[a.length + 1] = 2; const b = returnedFunctionChangesWhileStillUsedF(a); return b.join() + a.length; }
export function returnedFunctionChangesWhileStillUsed(): string { return [String(returnedFunctionChangesWhileStillUsedG())].join(' ; '); }
function sortedAsValueFunctionPassedF(x: number[]): string { return x.sort().join(); }
export function sortedAsValueFunctionPassedG(): string { const a: number[] = []; a[a.length + 1] = 2; return sortedAsValueFunctionPassedF(a) + a.join(); }
export function sortedAsValueFunctionPassed(): string { return [String(sortedAsValueFunctionPassedG())].join(' ; '); }
function passedFunctionUsedAsValueF(x: number[]): string { return x.join(); }
export function passedFunctionUsedAsValueG(): string { const a: number[] = []; a[a.length + 1] = 2; const h = passedFunctionUsedAsValueF; return passedFunctionUsedAsValueF(a) + h([1]); }
export function passedFunctionUsedAsValue(): string { return [String(passedFunctionUsedAsValueG())].join(' ; '); }
function passedGenericFunctionF<T>(x: T[]): number { return x.length; }
export function passedGenericFunctionG(): string { const a: number[] = []; a[a.length + 1] = 2; return String(passedGenericFunctionF(a)); }
export function passedGenericFunction(): string { return [String(passedGenericFunctionG())].join(' ; '); }
class K { xs: number[] = []; }
export function storedInFieldG(): string { const a: number[] = []; a[a.length + 1] = 2; const k = new K(); k.xs = a; return k.xs.join(); }
export function storedInField(): string { return [String(storedInFieldG())].join(' ; '); }
function functionResultReadDirectlyF(): number[] { const a: number[] = []; a[a.length + 1] = 2; return a; }
export function functionResultReadDirectlyG(): string { return functionResultReadDirectlyF().join(); }
export function functionResultReadDirectly(): string { return [String(functionResultReadDirectlyG())].join(' ; '); }
function functionResultHeldInModuleDataF(): number[] { const a: number[] = []; a[a.length + 1] = 2; return a; }
const top = functionResultHeldInModuleDataF();
export function functionResultHeldInModuleDataG(): string { return top.join(); }
export function functionResultHeldInModuleData(): string { return [String(functionResultHeldInModuleDataG())].join(' ; '); }
export function compoundExponentiationG(): string { const a: number[] = []; a[a.length + 1] = 2; a[1]! **= 2; return a.join(); }
export function compoundExponentiation(): string { return [String(compoundExponentiationG())].join(' ; '); }
export function storedNullG(): string { const a: (number | null)[] = [1, null]; a[3] = 2; return a.join(); }
export function storedNull(): string { return [String(storedNullG())].join(' ; '); }
export function findOverDefinedElementsG(): string { const a: number[] = []; a[a.length + 1] = 2; return String(a.find((x) => x > 1)); }
export function findOverDefinedElements(): string { return [String(findOverDefinedElementsG())].join(' ; '); }
class StoredNullInFieldK { xs: (number | null)[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = null; } }
export function storedNullInFieldG(): string { const k = new StoredNullInFieldK(); k.put(3); return k.xs.join(); }
export function storedNullInField(): string { return [String(storedNullInFieldG())].join(' ; '); }
export function run(): string { return [passedEntryPointFunction(), returnedEntryPointFunction(), returnedFunctionPassedAndReadDirectly(), returnedFunctionPassedWhileStillUsed(), returnedFunctionChangesWhileStillUsed(), sortedAsValueFunctionPassed(), passedFunctionUsedAsValue(), passedGenericFunction(), storedInField(), functionResultReadDirectly(), functionResultHeldInModuleData(), compoundExponentiation(), storedNull(), findOverDefinedElements(), storedNullInField()].join('\\n@@'); }
`;
const STORED = `
class K { xs: number[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = 1; } }
export function g(): string { const k = new K(); k.put(3); const c = k.xs; return c.join(); }
export function fieldAliased(): string { return [String(g())].join(' ; '); }
class FieldPassedFunctionK { xs: number[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = 1; } }
function f(a: number[]): string { return a.join(); }
export function fieldPassedFunctionG(): string { const k = new FieldPassedFunctionK(); k.put(3); return f(k.xs); }
export function fieldPassedFunction(): string { return [String(fieldPassedFunctionG())].join(' ; '); }
class FieldReturnedK { xs: number[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = 1; } all(): number[] { return this.xs; } }
export function fieldReturnedG(): string { const k = new FieldReturnedK(); k.put(3); return k.all().join(); }
export function fieldReturned(): string { return [String(fieldReturnedG())].join(' ; '); }
class FieldDestructuredK { xs: number[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = 1; } }
export function fieldDestructuredG(): string { const k = new FieldDestructuredK(); k.put(3); const { xs } = k; return xs.join(); }
export function fieldDestructured(): string { return [String(fieldDestructuredG())].join(' ; '); }
class FieldReadThroughOptionalChainingK { xs: number[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = 1; } }
export function fieldReadThroughOptionalChainingG(): string { const k: FieldReadThroughOptionalChainingK | undefined = new FieldReadThroughOptionalChainingK(); k.put(3); return String(k?.xs.length); }
export function fieldReadThroughOptionalChaining(): string { return [String(fieldReadThroughOptionalChainingG())].join(' ; '); }
class FieldSortedAsValueK { xs: number[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = 1; } }
export function fieldSortedAsValueG(): string { const k = new FieldSortedAsValueK(); k.put(3); return k.xs.sort().join(); }
export function fieldSortedAsValue(): string { return [String(fieldSortedAsValueG())].join(' ; '); }
class FieldSplicedK { xs: number[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = 1; } }
export function fieldSplicedG(): string { const k = new FieldSplicedK(); k.put(3); k.xs.splice(0, 1); return k.xs.join(); }
export function fieldSpliced(): string { return [String(fieldSplicedG())].join(' ; '); }
class FieldGivenSpreadK { xs: number[] = []; put(i: number): void { if (Number.isInteger(i) && i >= 0) this.xs[i] = 1; } fill(ys: number[]): void { this.xs = [...ys]; } }
export function fieldGivenSpreadG(): string { const k = new FieldGivenSpreadK(); k.put(3); k.fill([1]); return k.xs.join(); }
export function fieldGivenSpread(): string { return [String(fieldGivenSpreadG())].join(' ; '); }
const M: number[] = [];
function put(i: number): void { if (Number.isInteger(i) && i >= 0) M[i] = 1; }
export function moduleDataCopiedG(): string { put(2); const c = M; return c.join(); }
export function moduleDataCopied(): string { return [String(moduleDataCopiedG())].join(' ; '); }
export function spreadIntoDenseArrayG(): string { const a: number[] = []; a[a.length + 1] = 2; const b: number[] = [...a]; return b.join(); }
export function spreadIntoDenseArray(): string { return [String(spreadIntoDenseArrayG())].join(' ; '); }
const ParameterGivenModuleDataM = [1];
function parameterGivenModuleDataF(a: number[]): void { a[a.length + 2] = 1; }
export function parameterGivenModuleDataG(): string { parameterGivenModuleDataF(ParameterGivenModuleDataM); return ParameterGivenModuleDataM.join(); }
export function parameterGivenModuleData(): string { return [String(parameterGivenModuleDataG())].join(' ; '); }
function parameterFunctionUsedAsValueF(a: number[]): void { a[a.length + 2] = 1; }
export function parameterFunctionUsedAsValueG(): string { const h = parameterFunctionUsedAsValueF; const a = [1]; h(a); return a.join(); }
export function parameterFunctionUsedAsValue(): string { return [String(parameterFunctionUsedAsValueG())].join(' ; '); }
const ModuleDataMadeAnotherWayM: number[] = new Array<number>(1).fill(0);
export function moduleDataMadeAnotherWayG(): string { ModuleDataMadeAnotherWayM[ModuleDataMadeAnotherWayM.length + 1] = 1; return ModuleDataMadeAnotherWayM.join(); }
export function moduleDataMadeAnotherWay(): string { return [String(moduleDataMadeAnotherWayG())].join(' ; '); }
class LengthIncrementParameterGivenFieldK { xs: string[] = []; }
function lengthIncrementParameterGivenFieldF(a: string[]): void { a.length++; }
export function lengthIncrementParameterGivenFieldG(): string { const k = new LengthIncrementParameterGivenFieldK(); lengthIncrementParameterGivenFieldF(k.xs); return k.xs.join(); }
export function lengthIncrementParameterGivenField(): string { return [String(lengthIncrementParameterGivenFieldG())].join(' ; '); }
export function incrementAsValueG(): string { const a: number[] = []; a[a.length + 1] = 2; const x = a[1]!++; return a.join() + x; }
export function incrementAsValue(): string { return [String(incrementAsValueG())].join(' ; '); }
function h(): number[] { return [1]; }
export function lengthGrowthCallResultG(): string { const a = h(); a.length += 2; return a.join(); }
export function lengthGrowthCallResult(): string { return [String(lengthGrowthCallResultG())].join(' ; '); }
export function run(): string { return [fieldAliased(), fieldPassedFunction(), fieldReturned(), fieldDestructured(), fieldReadThroughOptionalChaining(), fieldSortedAsValue(), fieldSpliced(), fieldGivenSpread(), moduleDataCopied(), spreadIntoDenseArray(), parameterGivenModuleData(), parameterFunctionUsedAsValue(), moduleDataMadeAnotherWay(), lengthIncrementParameterGivenField(), lengthGrowthCallResult(), incrementAsValue()].join('\\n@@'); }
`;
test('arrays with holes handed to other code match Node', t => compareStrings(t, HANDED, ['run']));
test('arrays with holes stored and aliased match Node', t => compareStrings(t, STORED, ['run']));

// Indexes computed from a length that may be too small, remainders and lengths callers pass.
const UNSHOWN = `
class K { xs?: number[] = []; put(i: number): void { if (this.xs && Number.isInteger(i) && i >= 0) this.xs[i] = 1; } }
export function g(): string { const k = new K(); k.put(3); return String(k.xs?.join()); }
export function fieldMadeAnotherWay(): string { return [String(g())].join(' ; '); }
export function guardedWriteAfterPopG(a: number[]): string { for (let i = 0; i < a.length; i++) { a.pop(); a[i] = 1; } return a.join(); }
export function guardedWriteAfterPop(): string { return [String(guardedWriteAfterPopG([1, 2, 3])), String(guardedWriteAfterPopG([])), String(guardedWriteAfterPopG([7]))].join(' ; '); }
export function fractionG(a: number[]): string { const i = a.length / 2; if (i < a.length) a[i] = 1; return a.join(); }
export function fraction(): string { return [String(fractionG([1, 2, 3])), String(fractionG([])), String(fractionG([7]))].join(' ; '); }
export function fromEndArrayTooShortG(a: number[]): string { if (a.length >= 1) a[a.length - 2] = 5; return a.join(); }
export function fromEndArrayTooShort(): string { return [String(fromEndArrayTooShortG([1, 2, 3])), String(fromEndArrayTooShortG([])), String(fromEndArrayTooShortG([7]))].join(' ; '); }
export function fromEndArrayEmptyG(a: number[]): string { a[a.length - 1] = 5; return a.join(); }
export function fromEndArrayEmpty(): string { return [String(fromEndArrayEmptyG([1, 2, 3])), String(fromEndArrayEmptyG([])), String(fromEndArrayEmptyG([7]))].join(' ; '); }
export function fromEndAfterPopG(a: number[]): string { if (a.length > 0) { a.pop(); a[a.length - 1] = 5; } return a.join(); }
export function fromEndAfterPop(): string { return [String(fromEndAfterPopG([1, 2, 3])), String(fromEndAfterPopG([])), String(fromEndAfterPopG([7]))].join(' ; '); }
export function remainderLengthArrayEmptyG(buf: number[]): string { for (let i = 0; i < 10; i++) buf[i % buf.length] = i; return buf.join(); }
export function remainderLengthArrayEmpty(): string { return [String(remainderLengthArrayEmptyG([1, 2, 3])), String(remainderLengthArrayEmptyG([])), String(remainderLengthArrayEmptyG([7]))].join(' ; '); }
export function remainderValueNegativeG(buf: number[], i: number): string { if (buf.length > 0 && Number.isInteger(i)) buf[i % buf.length] = 1; return buf.join(); }
export function remainderValueNegative(): string { return [String(remainderValueNegativeG([1, 2, 3], 0)), String(remainderValueNegativeG([1, 2, 3], 1)), String(remainderValueNegativeG([1, 2, 3], -1)), String(remainderValueNegativeG([1, 2, 3], 4)), String(remainderValueNegativeG([1, 2, 3], 0.5)), String(remainderValueNegativeG([], 0)), String(remainderValueNegativeG([], 1)), String(remainderValueNegativeG([], -1)), String(remainderValueNegativeG([], 4)), String(remainderValueNegativeG([], 0.5)), String(remainderValueNegativeG([7], 0)), String(remainderValueNegativeG([7], 1))].join(' ; '); }
// array-holes: a decrement of an array that may be empty
export function decrementArrayEmptyG(a: number[]): string { a.length--; return a.join(); }
const attempt = (what: () => string): string => { try { return what(); } catch (e) { return (e as Error).name; } };
export function decrementArrayEmpty(): string { return [attempt(() => decrementArrayEmptyG([1, 2, 3])), attempt(() => decrementArrayEmptyG([])), attempt(() => decrementArrayEmptyG([7]))].join(' ; '); }
// array-holes: a subtraction larger than the length shown
export function subtractionLargerThanLengthShownG(a: number[]): string { if (a.length > 0) a.length -= 2; return a.join(); }
const subtractionLargerThanLengthShownAttempt = (what: () => string): string => { try { return what(); } catch (e) { return (e as Error).name; } };
export function subtractionLargerThanLengthShown(): string { return [subtractionLargerThanLengthShownAttempt(() => subtractionLargerThanLengthShownG([1, 2, 3])), subtractionLargerThanLengthShownAttempt(() => subtractionLargerThanLengthShownG([])), subtractionLargerThanLengthShownAttempt(() => subtractionLargerThanLengthShownG([7]))].join(' ; '); }
function set(xs: number[], i: number): void { if (i < xs.length) xs[i] = 1; }
export function fractionCallerPassesG(): string { const a = [1, 2, 3]; set(a, 1.5); return a.join(); }
export function fractionCallerPasses(): string { return [String(fractionCallerPassesG())].join(' ; '); }
export function indexExportedFunctionTakesSet(xs: number[], i: number): void { if (i < xs.length) xs[i] = 1; }
export function indexExportedFunctionTakes(): string { return [(() => { const z: number[] = [1, 2, 3]; indexExportedFunctionTakesSet(z, 0); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = [1, 2, 3]; indexExportedFunctionTakesSet(z, 1); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = [1, 2, 3]; indexExportedFunctionTakesSet(z, -1); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = [1, 2, 3]; indexExportedFunctionTakesSet(z, 4); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = [1, 2, 3]; indexExportedFunctionTakesSet(z, 0.5); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = []; indexExportedFunctionTakesSet(z, 0); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = []; indexExportedFunctionTakesSet(z, 1); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = []; indexExportedFunctionTakesSet(z, -1); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = []; indexExportedFunctionTakesSet(z, 4); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = []; indexExportedFunctionTakesSet(z, 0.5); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = [7]; indexExportedFunctionTakesSet(z, 0); return JSON.stringify(z) + z.length; })(), (() => { const z: number[] = [7]; indexExportedFunctionTakesSet(z, 1); return JSON.stringify(z) + z.length; })()].join(' ; '); }
export function rowGridLoopReordersG(grid: number[][]): string { for (let y = 0; y < grid.length; y++) for (let x = 0; x < grid[y]!.length; x++) { grid.reverse(); grid[y]![x] = 1; } return String(grid.length); }
export function rowGridLoopReorders(): string { return [String(rowGridLoopReordersG([[1, 2], [3]])), String(rowGridLoopReordersG([])), String(rowGridLoopReordersG([[]]))].join(' ; '); }
export function run(): string { return [fieldMadeAnotherWay(), guardedWriteAfterPop(), fraction(), fromEndArrayTooShort(), fromEndArrayEmpty(), fromEndAfterPop(), remainderLengthArrayEmpty(), remainderValueNegative(), decrementArrayEmpty(), subtractionLargerThanLengthShown(), fractionCallerPasses(), indexExportedFunctionTakes(), rowGridLoopReorders()].join('\\n@@'); }
`;
test('writes and lengths not shown in bounds match Node', t => compareStrings(t, UNSHOWN, ['run']));

// `Math.floor(x)` may be infinite or NaN: a test against the length rules both out.
const SHORTENED = `
const LIMITS = [2.7, 0, -3, 9, NaN, Infinity, -Infinity, 1];
function rows(): (string | undefined)[] { return ['a', 'b', 'c', 'd']; }
function floored(list: (string | undefined)[], room: number): string { const count = Math.max(1, Math.floor((room + 0.5) / 1)); if (list.length > count) { list.length = count; } return list.join() + list.length; }
function rounded(list: (string | undefined)[], room: number): string { const count = Math.max(0, Math.round(room)); if (list.length > count) list.length = count; return list.join() + list.length; }
function least(list: (string | undefined)[], room: number): string { const count = Math.min(Math.ceil(Math.abs(room)), 3); if (count < list.length) list.length = count; return list.join() + list.length; }
export function run(): string { return LIMITS.map(room => [floored(rows(), room), rounded(rows(), room), least(rows(), room)].join(' ')).join('|'); }
`;
test('a rounded number tested against the length shortens the array', t => compareStrings(t, SHORTENED, ['run']));
test('a length that the test does not show to be whole is refused', t => rejects(t, [
  ['a number that may have a fraction', 'export function g(rows: number[][], n: number): string { const row = rows[0]!; const m = Math.max(0, n); if (row.length > m) row.length = m; return rows.join(); }',
    /a length change that may grow the array or set an invalid length is unsupported/u],
  ['a number assigned after the test', 'export function g(rows: number[][], n: number): string { const row = rows[0]!; let m = Math.max(0, Math.floor(n)); if (row.length > m) { m = n; row.length = m; } return rows.join(); }',
    /a length change that may grow the array or set an invalid length is unsupported/u],
]));

const RENAMED = `
interface P { x: number }
function mk(x: number): P { return { x }; }
export function passes(): string {
  let output = [1, 2, 3, 4, 5]; const log: string[] = [];
  for (let i = 0; i < 3; i++) { const input = output; output = []; for (const n of input) if (n > i + 1) output.push(n * 2); input.push(i); log.push(input.join('-')); }
  return log.join('|') + output.join();
}
export function objects(): string {
  let output = [mk(1), mk(2), mk(3)]; const first = output[0]!;
  for (let i = 0; i < 2; i++) { const input = output; output = []; for (let j = 0; j < input.length; j++) { const p = input[j]!; p.x += 1; if (p.x > 2) output.push(p); } }
  first.x = 50; return JSON.stringify(output) + first.x;
}
`;
const CHAINED = `
export function chained(): string {
  const a = [1, 2, 3], b = [4, 5, 6]; const out: string[] = [];
  for (let i = 0; i < a.length; i++) { const j = (i + 1) % a.length; a[i] = b[j] = a[i]! + b[j]!; out.push(a.join() + b.join()); }
  return out.join('|');
}
`;
const SHARED = `
interface P { x: number }
function mk(x: number): P { return { x }; }
export function sharedChain(): string {
  const a = [mk(1), mk(2), mk(3)], b = [mk(4), mk(5), mk(6)];
  for (let i = 0; i < a.length; i++) { const j = (i + 1) % a.length; if (i === 1) { a[i] = b[j] = mk(9); a[i]!.x = 7; } }
  return JSON.stringify([a, b]) + (a[1] === b[2]);
}
export function fromSet(): string { const s = new Set(['q', 'r', 's']); s.delete('q'); const [one, , three] = s; const [all] = new Set<number>(); return String(one) + three + all; }
export function mapPairs(): string { const m = new Map([[1, 2], [3, 4]]); const pairs = [...m]; const kept = pairs[0]!; kept[1] = 9; return JSON.stringify(pairs) + m.get(1); }
`;
test('an array handed to another name matches Node', t => compareStrings(t, RENAMED, ['passes', 'objects']));
test('chained element writes match Node', t => compareStrings(t, CHAINED, ['chained']));
test('chained writes of one object, destructured sets and spread maps match Node', t => compareStrings(t, SHARED, ['sharedChain', 'fromSet', 'mapPairs']));

const SEARCHED = `
class E { readonly cuts: { n: number }[] = [{ n: 1 }, { n: 2 }, { n: 3 }]; readonly seen: number[] = [];
  note(n: number): void { this.seen.push(n); this.cuts.push({ n: n + 10 }); }
  search(): string { const hit = this.cuts.find(item => { this.note(item.n); return item.n === 9; }); const at = this.cuts.findIndex(item => { if (item.n === 2) this.cuts.pop(); return item.n === 12; });
    return this.seen.join() + String(hit?.n) + at + this.cuts.length; } }
export function run(): string { return new E().search(); }
`;
test('a callback of find that changes the shared array it reads matches Node', t => compareStrings(t, SEARCHED, ['run']));
