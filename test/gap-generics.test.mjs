// Generic functions and classes whose arrays are written at any index (src/gap-arrays.mjs), and
// programs mixing such arrays with accessor literals, tuples and cast actions.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('generic functions and classes leave gaps', t => compareStrings(t, `
function put<T>(xs: T[], i: number, v: T): void { xs[i] = v; }
class Grid<T> {
  private cells: T[] = [];
  constructor(readonly width: number) {}
  set(x: number, y: number, v: T): void { this.cells[y * this.width + x] = v; }
  get(x: number, y: number): T | undefined { return this.cells[y * this.width + x]; }
  get size(): number { return this.cells.length; }
  each(f: (v: T) => void): void { this.cells.forEach(f); }
}
export function run(): string {
  const xs = [1, 2]; put(xs, 4, 9);
  const names: string[] = []; put(names, 1, 'b');
  const g = new Grid<string>(3);
  g.set(1, 1, 'mid'); g.set(0, 0, 'top');
  const seen: string[] = []; g.each(v => { seen.push(v); });
  return [xs.length, xs.join(), names.join(), g.size, g.get(1, 1) ?? '-', g.get(2, 0) ?? '-', seen.join()].join('\\n');
}
`, ['run']));

test('one generic function used with several element types', t => compareStrings(t, `
import { inspect } from 'node:util';
interface Named { id: number }
function put<T>(xs: T[], i: number, v: T): T { return xs[i] = v; }
function last<T>(xs: readonly T[]): T | undefined { return xs[xs.length - 1]; }
class Sparse<T> {
  protected items: T[] = [];
  put(i: number, v: T): this { this.items[i] = v; return this; }
  at(i: number): T | undefined { return this.items[i]; }
  keys(): string[] { return Object.keys(this.items); }
  map<U>(f: (v: T, i: number) => U): U[] { const out: U[] = []; this.items.forEach((v, i) => { out.push(f(v, i)); }); return out; }
  has(i: number): boolean { return i in this.items; }
  compact(): T[] { return this.items.filter(() => true); }
  get length(): number { return this.items.length; }
}
class Slots extends Sparse<string> { label(i: number): string { return this.at(i) ?? 'free'; } }
class Stack<T> { private xs: T[] = []; push(v: T): void { this.xs[this.xs.length] = v; } pop(): T | undefined { return this.xs.pop(); } peek(): T | undefined { return last(this.xs); } }
export function run(): string {
  const n: number[] = []; const s: string[] = ['x']; const o: Named[] = [];
  const out = [put(n, 2, 5), put(s, 1, 'y'), put(o, 1, { id: 3 }).id, put(n, -1, 9)].join();
  const a = new Sparse<number>().put(3, 1).put(0, 2); const b = new Slots(); b.put(1, 'q');
  const st = new Stack<number>(); st.push(1); st.push(2); const top = st.pop();
  const c = new Sparse<Named>(); c.put(2, { id: 8 });
  return [out, inspect(n), inspect(s), inspect(o), last(n), last(s), a.keys().join(), b.keys().join(), a.map(x => x * 2).length, a.map((x, i) => x + i).join(), b.label(0) + b.label(1),
    a.has(0), a.has(1), a.compact().join(), c.length, c.at(2)?.id, c.at(0)?.id, top, st.peek()].join('\\n');
}
`, ['run']));

test('a generic grid of numbers, strings and objects', t => compareStrings(t, `
import { inspect } from 'node:util';
class Grid<T> {
  private cells: T[] = [];
  constructor(readonly width: number) {}
  set(x: number, y: number, v: T): this { this.cells[y * this.width + x] = v; return this; }
  get(x: number, y: number): T | undefined { return this.cells[y * this.width + x]; }
  size(): number { return this.cells.length; }
  all(): T[] { return this.cells; }
}
function put<T>(xs: T[], i: number, v: T): T[] { xs[i] = v; return xs; }
export function run(): string {
  const g = new Grid<number>(3); g.set(1, 1, 5).set(0, 0, 1);
  const w = new Grid<string>(2); w.set(1, 0, 'b');
  const o = new Grid<{ id: number }>(2); o.set(1, 1, { id: 4 });
  const p = put([1], 3, 2); const q = put(['a'], 1, 'b');
  let sum = 0; g.all().forEach(v => { sum += v; });
  return [g.get(1, 1), g.get(2, 0), g.size(), inspect(w.all()), o.get(1, 1)?.id, inspect(p), inspect(q), sum, g.all().map(x => x * 2).join()].join('\\n');
}
`, ['run']));

test('a generic record of arrays, made and filled by generic functions', t => compareStrings(t, `
import { inspect } from 'node:util';
interface Pool<T> { slots: T[]; free: number[] }
function make<T>(): Pool<T> { return { slots: [], free: [] }; }
function store<T>(p: Pool<T>, at: number, v: T): Pool<T> { p.slots[at] = v; return p; }
export function run(): string { const p = store(make<string>(), 2, 'c'); store(p, 0, 'a'); const q = store(make<{ k: number }>(), 1, { k: 1 }); return inspect(p) + JSON.stringify(q) + p.slots.length; }
`, ['run']));

test('gaps through generic functions that only read, and Map entries', t => compareStrings(t, `
function put<T>(xs: T[], i: number, v: T): void { xs[i] = v; }
function count<T>(xs: readonly T[]): number { let n = 0; xs.forEach(() => { n++; }); return n; }
function pick<K, V>(m: Map<K, V[]>, k: K): V[] { return m.get(k) ?? []; }
export function run(): string { const s: number[] = []; put(s, 3, 1); const m = new Map<string, number[]>([['a', s]]); return String(count(s)) + count(pick(m, 'a')) + count(pick(m, 'b')) + count([...s]); }
`, ['run']));

test('generic containers that stay inside their arrays', t => compareStrings(t, `
class Heap<T> {
  private items: T[] = [];
  constructor(private readonly less: (a: T, b: T) => boolean) {}
  push(v: T): void { this.items.push(v); let i = this.items.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (!this.less(this.items[i]!, this.items[p]!)) break; this.swap(i, p); i = p; } }
  pop(): T | undefined { const top = this.items[0]; const end = this.items.pop(); if (this.items.length > 0 && end !== undefined) { this.items[0] = end; let i = 0; for (;;) { let m = i; const l = 2 * i + 1; if (l < this.items.length && this.less(this.items[l]!, this.items[m]!)) m = l; if (l + 1 < this.items.length && this.less(this.items[l + 1]!, this.items[m]!)) m = l + 1; if (m === i) break; this.swap(i, m); i = m; } } return top; }
  private swap(a: number, b: number): void { const t = this.items[a]!; this.items[a] = this.items[b]!; this.items[b] = t; }
  get size(): number { return this.items.length; }
}
function shuffle<T>(xs: T[], seed: number): T[] { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { seed = seed * 48271 % 2147483647; const j = seed % (i + 1); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; }
export function run(): string {
  const h = new Heap<number>((a, b) => a < b); [5, 3, 8, 1].forEach(v => h.push(v)); const w = new Heap<{ p: number; n: string }>((a, b) => a.p < b.p); w.push({ p: 2, n: 'b' }); w.push({ p: 1, n: 'a' });
  return [h.pop(), h.pop(), h.size, w.pop()?.n, shuffle([1, 2, 3, 4, 5], 7).join()].join(' ');
}
`, ['run']));

test('generic ring buffers and matrices', t => compareStrings(t, `
class Ring<T> {
  private buf: (T | undefined)[]; private head = 0; private size = 0;
  constructor(readonly cap: number) { this.buf = new Array<T | undefined>(cap).fill(undefined); }
  push(v: T): void { this.buf[(this.head + this.size) % this.cap] = v; if (this.size < this.cap) this.size++; else this.head = (this.head + 1) % this.cap; }
  list(): T[] { const out: T[] = []; for (let i = 0; i < this.size; i++) { const v = this.buf[(this.head + i) % this.cap]; if (v !== undefined) out.push(v); } return out; }
}
class Matrix<T> {
  private rows: T[][];
  constructor(h: number, w: number, fill: T) { this.rows = Array.from({ length: h }, () => Array.from({ length: w }, () => fill)); }
  set(y: number, x: number, v: T): void { this.rows[y]![x] = v; }
  text(): string { return this.rows.map(r => r.join()).join('|'); }
}
export function run(): string {
  const r = new Ring<string>(3); for (const s of 'abcde') r.push(s);
  const m = new Matrix<number>(2, 2, 0); m.set(1, 0, 5);
  return r.list().join('') + m.text();
}
`, ['run']));

test('a generic list with its own bounds', t => compareStrings(t, `
class List<T> { private data: T[] = []; private count = 0; add(v: T): number { this.data[this.count] = v; return this.count++; } get(i: number): T { if (i < 0 || i >= this.count) throw new RangeError('i ' + i); return this.data[i]!; } set(i: number, v: T): void { if (i < 0 || i >= this.count) throw new RangeError('s ' + i); this.data[i] = v; } *[Symbol.iterator](): Generator<T> { for (let i = 0; i < this.count; i++) yield this.data[i]!; } }
export function run(): string { const l = new List<number>(); l.add(4); l.add(6); l.set(1, 7); let e = ''; try { l.set(5, 1); } catch (x) { e = (x as Error).message; } return [...l].join() + l.get(0) + e; }
`, ['run']));

test('a ring buffer kept dense beside a board with gaps', t => compareStrings(t, `
import { inspect } from 'node:util';
class Ring<T> {
  private buf: (T | undefined)[]; private head = 0; private size = 0;
  constructor(readonly cap: number) { this.buf = new Array<T | undefined>(cap).fill(undefined); }
  push(v: T): void { this.buf[(this.head + this.size) % this.cap] = v; if (this.size < this.cap) this.size++; else this.head = (this.head + 1) % this.cap; }
  put(i: number, v: T): void { this.buf[i] = v; }
  raw(): number { return this.buf.length; }
  list(): T[] { const out: T[] = []; for (let i = 0; i < this.size; i++) { const v = this.buf[(this.head + i) % this.cap]; if (v !== undefined) out.push(v); } return out; }
}
interface Board { cells: string[]; past: number[][] }
const set = (b: Board, i: number, v: string): Board => { const cells = b.cells.slice(); cells[i] = v; b.past[i] = [i]; return { ...b, cells }; };
export function run(): string {
  const r = new Ring<string>(2); r.push('a'); r.push('b'); r.push('c'); r.put(5, 'z'); r.put(-1, 'q');
  let b: Board = { cells: [], past: [] }; b = set(b, 2, 'x'); b = set(b, 0, 'y');
  return [r.list().join(''), r.raw(), inspect(b)].join('|');
}
`, ['run']));

test('accessors read when called, not when the module data is made', t => compareStrings(t, `
interface Shape { readonly area: number }
const sizes: number[] = [1];
const all: { s: Shape; n: number }[] = [{ s: { get area(): number { return sizes.length; } }, n: 1 }];
function put(xs: number[], i: number): void { xs[i] = 1; }
export function run(): string { put(sizes, 4); return [all[0]!.s.area, sizes.join()].join('|'); }
`, ['run']));

test('an accessor an initializer calls reads the data as it loads', t => compareStrings(t, `
interface Shape { readonly area: number }
const sizes: number[] = [1];
const read = (s: Shape): number => s.area;
const k = read({ get area(): number { return sizes.length * 100; } });
function put(xs: number[], i: number): void { xs[i] = 1; }
export function run(): string { put(sizes, 4); return [k, sizes.join()].join('|'); }
`, ['run']));

test('accessor literals in module data beside such arrays', t => compareStrings(t, `
interface Shape { readonly area: number; label: string }
const registry = { count: 0, get total(): number { return this.count * 2; }, set total(v: number) { this.count = v; } };
const sizes: number[] = [];
const pairs: [string, number][] = [['a', 1], ['b', 2]];
const shape: Shape = { get area() { return sizes.length; }, label: 'sz' };
interface Board { scores: number[] }
function put(b: Board, i: number, v: number): void { b.scores[i] = v; registry.count++; }
export function run(): string {
  registry.count = 0; sizes.length = 0;
  const b: Board = { scores: [] };
  for (const [name, n] of pairs) { put(b, n * 2, n); sizes[n * 3] = name.length; }
  registry.total = registry.total + 5;
  const [first, second] = pairs; const [k, v] = second!; const c = b.scores[2];
  let p = 1, q = 2; [p, q] = [q, p];
  return JSON.stringify(b) + registry.total + shape.area + shape.label + first![0] + k + v + c + p + q + sizes.join();
}
`, ['run']));

test('accessor literals, tuple parameters with defaults and such arrays', t => compareStrings(t, `
import { inspect } from 'node:util';
interface State { values: number[]; log: string[]; pos: [number, number] }
const config = { base: 10, get limit(): number { return this.base * 2; }, set limit(v: number) { this.base = v / 2; }, names: ['a', 'b'] };
const points: Array<[string, [number, number]]> = [['p', [1, 2]], ['q', [3, 4]]];
const lookup = new Map<string, [number, number]>(points);
function move([x, y]: [number, number], [dx = 0, dy = 0]: [number?, number?] = []): [number, number] { return [x + dx, y + dy]; }
function record(s: State, i: number, v: number): State { s.values[i] = v; s.log[i] = \`\${i}=\${v}\`; return s; }
export function run(): string {
  config.base = 10;
  const s: State = { values: [], log: [], pos: [0, 0] };
  for (const [name, [x, y]] of points) { const [nx, ny] = move([x, y], [x]); record(s, nx, ny); s.pos = [nx, ny]; config.limit += name.length; }
  const { pos, values } = s; const [px, py] = pos;
  const [, , third = -1] = values;
  const [lx, ly] = lookup.get('q') ?? [0, 0];
  return inspect(s) + config.limit + px + py + third + lx + ly + config.names.join() + values.length;
}
`, ['run']));

test('commands as tuples applied to an editor', t => compareStrings(t, `
const shape = { w: 2, get area(): number { return this.w * 2; }, label: 'sz', parts: [1, 2] };
type Cmd = [op: 'set', i: number, v: number] | [op: 'clear'];
interface Doc { rows: string[]; marks: number[] }
class Editor {
  doc: Doc = { rows: [], marks: [] };
  apply(c: Cmd): void {
    if (c[0] === 'clear') { this.doc.marks.length = 0; return; }
    const [, i, v] = c;
    this.doc.marks[i] = v; this.doc.rows[v] = 'r' + i; shape.w = v;
  }
}
export function run(): string {
  shape.w = 2;
  const e = new Editor(); const cmds: Cmd[] = [['set', 3, 1], ['set', 0, 4]];
  for (const c of cmds) e.apply(c);
  const [a, b = 7, , d] = e.doc.marks; const entries: [string, number][] = Object.entries(e.doc.marks);
  const totals = entries.map(([k, n]) => k + ':' + n).join();
  const { rows, marks } = e.doc; const [m0] = marks;
  const text = JSON.stringify(e.doc) + shape.area + a + b + d + totals + rows.length + m0;
  e.apply(['clear']);
  return text + e.doc.marks.length;
}
`, ['run']));

test('tuples with optional elements beside arrays of optional elements', t => compareStrings(t, `
interface B { v: number[] }
function add([dx = 0, dy = 0]: [number?, number?] = []): number { return dx * 10 + dy; }
export function run(): string { const b: B = { v: [] }; b.v[add([1])] = 1; return b.v.length + '|' + add() + add([2, 3]); }
`, ['run']));

test('a reducer whose action is cast in the callback', t => compareStrings(t, `
type A = { type: 'add'; v: number } | { type: 'set'; i: number; v: number };
interface S { items: number[] }
function reduce(s: S, a: A): S {
  switch (a.type) {
    case 'add': return { items: [...s.items, a.v] };
    case 'set': { const items = s.items.slice(); items[a.i] = a.v; return { items }; }
  }
}
export function run(): string {
  const init: S = { items: [] };
  const s = [{ type: 'add', v: 1 }, { type: 'set', i: 0, v: 3 }, { type: 'set', i: 3, v: 4 }].reduce((s, a) => reduce(s, a as A), init);
  return s.items.join() + s.items.length;
}
`, ['run']));

test('cast actions in a loop over a constant', t => compareStrings(t, `
type A = { type: 'add'; v: number } | { type: 'sub'; i: number; v: number };
interface S { n: number }
function reduce(s: S, a: A): S { switch (a.type) { case 'add': return { n: s.n + a.v }; case 'sub': return { n: s.n - a.v * a.i }; } }
const acts = [{ type: 'add', v: 1 }, { type: 'sub', i: 2, v: 3 }];
export function run(): string { let s: S = { n: 0 }; for (const a of acts) s = reduce(s, a as A); return String(s.n); }
`, ['run']));

test('cast actions in forEach', t => compareStrings(t, `
type A = { type: 'add'; v: number } | { type: 'sub'; i: number; v: number };
interface S { n: number }
function reduce(s: S, a: A): S { switch (a.type) { case 'add': return { n: s.n + a.v }; case 'sub': return { n: s.n - a.v * a.i }; } }
export function run(): string { const acts = [{ type: 'add', v: 1 }, { type: 'sub', i: 2, v: 3 }]; let s: S = { n: 0 }; acts.forEach(a => { s = reduce(s, a as A); }); return String(s.n); }
`, ['run']));


// Such arrays stay dense: a write inside the array or at its end is exact, and any other stops the program.
test('generic code given a type that may be undefined writes inside its arrays', t => compareStrings(t, `
function put<T>(xs: T[], i: number, v: T): void { xs[i] = v; }
class Sparse<T> { items: T[] = []; put(i: number, v: T): void { this.items[i] = v; } }
export function run(): string {
  const xs: (number | undefined)[] = [];
  put(xs, 0, undefined); put(xs, 1, 2); put(xs, 0, 1); put(xs, 2, undefined);
  const s = new Sparse<number | undefined>();
  s.put(0, 1); s.put(1, undefined);
  let seen = 0;
  xs.forEach(() => { seen++; }); s.items.forEach(() => { seen++; });
  return JSON.stringify([xs, s.items]) + seen;
}
`, ['run']));

