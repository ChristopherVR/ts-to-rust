// Arrays with holes (src/holes.mjs): literals with elisions, `new Array(n)` without a fill,
// writes past the end, `length` assignments and `delete`, and the callback methods that skip
// holes; `map` and the find family over a shared array their callback changes, and callbacks
// that change it and take it as their third argument. Compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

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

test('arrays with holes outside the exact forms fail at conversion', async t => {
  const holey = 'const a: number[] = []; a[a.length + 1] = 2;';
  await rejects(t, [
    ['passed to an entry-point function', `export function f(x: number[]): string { return x.join(); }\nexport function g(): string { ${holey} return f(a); }`,
      /an array that may have holes \(a write past the end\) cannot be passed here: an entry-point function cannot take or return an array with holes/u],
    ['returned by an entry-point function', `export function g(): number[] { ${holey} return a; }`, /cannot be returned here: an entry-point function/u],
    ['returned by the function it is passed to and read directly', `function f(x: number[]): number[] { return x; }\nexport function g(): string { ${holey} return f(a).join(); }`,
      /the result of f may have holes: it can only initialize/u],
    ['returned by the function it is passed to while still used', `function f(x: number[]): number[] { return x; }\nexport function g(): string { ${holey} const b = f(a); return b.join() + a.length; }`,
      /f returns its parameter x, which may hold holes, as a copy: pass a new array or a local of the calling function used no more/u],
    ['returned by a function that changes it', `function f(x: number[]): number[] { x[0] = 1; return x; }\nexport function g(): string { ${holey} const b = f(a); return b.join(); }`,
      /cannot be returned by a function that changes it/u],
    ['sorted by the function it is passed to', `function f(x: number[]): void { x.sort(); }\nexport function g(): string { ${holey} f(a); return a.join(); }`,
      /cannot use sort in a function it is passed to/u],
    ['passed to a function used as a value', `function f(x: number[]): string { return x.join(); }\nexport function g(): string { ${holey} const h = f; return f(a) + h([1]); }`,
      /f takes or returns an array that may have holes, so it must be called directly/u],
    ['passed to a generic function', `function f<T>(x: T[]): number { return x.length; }\nexport function g(): string { ${holey} return String(f(a)); }`,
      /a generic, async or generator function cannot take or return an array with holes/u],
    ['stored in a field', `class K { xs: number[] = []; }\nexport function g(): string { ${holey} const k = new K(); k.xs = a; return k.xs.join(); }`,
      /it cannot be stored or captured by value/u],
    ['a function result read directly', `function f(): number[] { ${holey} return a; }\nexport function g(): string { return f().join(); }`,
      /the result of f may have holes: it can only initialize a const or let local of a function/u],
    ['a function result held in module data', `function f(): number[] { ${holey} return a; }\nconst top = f();\nexport function g(): string { return top.join(); }`,
      /the result of f may have holes: it can only initialize/u],
    ['compound exponentiation', `export function g(): string { ${holey} a[1]! **= 2; return a.join(); }`, /other than \*\*=/u],
    ['element increment as a value', `export function g(): string { ${holey} const x = a[1]!++; return a.join() + x; }`, /element increments only as statements/u],
    ['stored null', 'export function g(): string { const a: (number | null)[] = [1, null]; a[3] = 2; return a.join(); }', /needs an array of defined elements/u],
    ['find taking an array that stores both', 'export function g(): string { const a = [1, , 2]; a.push(undefined); return String(a.find((x, i, all) => all.length > i)); }',
      /find of an array that stores both holes and undefined cannot take the array as an argument/u],
    ['find over defined elements', `export function g(): string { ${holey} return String(a.find((x) => x > 1)); }`,
      /find visits the holes of an array as undefined/u],
    ['sorted as a value kept while the array is still used', 'export function g(): string { const a = [3, , 1]; const b = a.sort(); return b.join() + a.length; }', /can be sorted as a value only to read the result at once/u],
    ['sorted as a value kept in a loop', 'export function g(): string { const a = [3, , 1]; let s = \'\'; for (let i = 0; i < 2; i++) { const b = a.sort(); s += b.join(); } return s; }', /can be sorted as a value only/u],
    ['reversed as a value iterated by a loop that uses it', 'export function g(): string { const a = [3, , 1]; let s = \'\'; for (const x of a.reverse()) s += String(x) + a.length; return s; }', /can be reversed as a value only to read the result at once/u],
    ['assigned again', 'export function g(): string { let a = [3, , 1]; a = [1]; return a.join(); }', /cannot be assigned again/u],
    ['spread into a dense array', `export function g(): string { ${holey} const b: number[] = [...a]; return b.join(); }`, /unsupported/u],
  ]);
});

// A write that always goes past the end of an array that cannot hold holes fails at conversion
// (it would otherwise panic where JavaScript leaves holes).
test('writes past the end of arrays that cannot hold holes fail at conversion', async t => {
  const message = /a write past the end of an array would leave holes, and this array cannot hold them/u;
  await rejects(t, [
    ['a parameter given module data', 'const M = [1];\nfunction f(a: number[]): void { a[a.length + 2] = 1; }\nexport function g(): string { f(M); return M.join(); }',
      /f may leave holes in the array it changes \(its parameter a\), so it needs a const or let local that can hold them/u],
    ['a parameter of a function used as a value', 'function f(a: number[]): void { a[a.length + 2] = 1; }\nexport function g(): string { const h = f; const a = [1]; h(a); return a.join(); }',
      /f takes or returns an array that may have holes, so it must be called directly/u],
    ['a field', 'class K { xs: number[] = []; grow(): void { this.xs[this.xs.length + 1] = 2; } }\nexport function g(): string { const k = new K(); k.grow(); return k.xs.join(); }', message],
    ['module data', 'const M: number[] = [];\nexport function g(): string { M[M.length + 1] = 1; return M.join(); }', message],
    ['a length increment of a parameter given a field', 'class K { xs: string[] = []; }\nfunction f(a: string[]): void { a.length++; }\nexport function g(): string { const k = new K(); f(k.xs); return k.xs.join(); }',
      /f may leave holes in the array it changes/u],
    ['a length growth of a call result', 'function h(): number[] { return [1]; }\nexport function g(): string { const a = h(); a.length += 2; return a.join(); }', message],
  ]);
});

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

// A write that may land past the end of an array that cannot hold holes fails at conversion
// (the dense array would otherwise panic where JavaScript leaves holes or sets a property).
test('writes that may land past the end of arrays that cannot hold holes fail at conversion', async t => {
  const message = /an element write whose index may be past the end of the array is unsupported/u;
  await rejects(t, [
    ['a field at a parameter index', 'class K { xs: number[] = []; put(i: number): void { this.xs[i] = 1; } }\nexport function g(): string { const k = new K(); k.put(3); return k.xs.join(); }', message],
    ['module data at a parameter index', 'const M: number[] = [];\nexport function g(i: number): string { M[i] = 1; return M.join(); }', message],
    ['a guarded field write after a call of the program', 'class K { xs = [1, 2]; f(): void { this.xs = []; } put(i: number): void { if (Number.isInteger(i) && i >= 0 && i < this.xs.length) { this.f(); this.xs[i] = 1; } } }\nexport function g(): string { const k = new K(); k.put(1); return k.xs.join(); }', message],
    ['a guarded write after a pop', 'export function g(a: number[]): string { for (let i = 0; i < a.length; i++) { a.pop(); a[i] = 1; } return a.join(); }', message],
    ['a fraction', 'export function g(a: number[]): string { const i = a.length / 2; if (i < a.length) a[i] = 1; return a.join(); }', message],
    ['a value read from another collection', 'export function g(rows: number[][]): string { const row = rows[0]; if (row) row[2] = 1; return rows.join(); }', message],
    ['a length that may grow a field', 'class K { xs: number[] = []; size(n: number): void { this.xs.length = n; } }\nexport function g(): string { const k = new K(); k.size(3); return k.xs.join(); }',
      /a length change that may grow the array or set an invalid length is unsupported/u],
    ['a negative index of an array with holes', 'export function g(): string { const a: number[] = []; for (let i = 0; i < 3; i++) a[i - 1] = i; return a.join(); }',
      /needs an element write whose index is an integer from 0/u],
    ['a parameter index of an array with holes', 'export function g(i: number): string { const a: number[] = []; a[i] = 1; return a.join(); }',
      /needs an element write whose index is an integer from 0/u],
  ]);
});
