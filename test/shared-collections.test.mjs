import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('shared array insertions evaluate spread arguments once and before any insertion', async t => {
  await compareStrings(t, `
function fail(): number { throw new Error('stop'); }
function append(xs: number[]): number { xs.push(9); return xs.length; }
export function run(): string {
  const xs = [1, 2];
  const alias = xs;
  alias.push(3, ...xs, xs.length);
  const before = xs.join();
  try { alias.push(0, ...xs, fail()); } catch {}
  const after = xs.join();
  const size = alias.push(...xs, append(xs));
  const front = alias.unshift(0, ...xs.slice(0, 2));
  alias.unshift(...[6, 7]);
  return [before, after, String(size), String(front), xs.join(), String(alias === xs)].join('/');
}
`, ['run']);
});

test('splice accepts spread insertions on shared arrays and array subclasses', async t => {
  await compareStrings(t, `
class List extends Array<number> {}
export function run(): string {
  const xs = [1, 2, 3];
  const alias = xs;
  const removed = alias.splice(-2, 1, 7, ...xs, 8);
  const list = new List();
  list.push(1, 2);
  list.splice(0, 1, ...[3, 4]);
  const other = list.splice(1, 2, ...list, ...[]);
  return [removed.join(), xs.join(), other.join(), list.join()].join('/');
}
`, ['run']);
});

// `sort` and `reverse` change the array in place and return it: as the last use of an owned
// local, the result is the local's own array.
const SORT_RESULTS = `
export function main(): string {
  const groups: number[][] = [];
  for (let n = 0; n < 3; n++) {
    const ids = [5 - n, 1, 9, n];
    groups.push(ids.sort((a, b) => b - a));
  }
  const names = ['b', 'c', 'a'];
  const reversed = names.reverse();
  return groups.map((g) => g.join(',')).join(' ') + ' ' + reversed.join('');
}
`;

test('sort and reverse of a local used no more return its array', async t => {
  await compareStrings(t, SORT_RESULTS, ['main']);
});

// Values JavaScript shares that compiled code copies where no program can tell the difference.
const COPIES = `
interface Group { name: string; titles: string[] }
interface Report { details?: string[] }
interface Token { kind: string; values: number[] }
interface Point { x: number; y: number }
const TABLE: Record<string, number[]> = { a: [1, 2, 3], b: [4, 5] };
const NAMES = ['x', 'y'];

export function moduleData(): string {
  const parts: string[] = [];
  for (const flag of [true, false]) {
    const row = flag ? TABLE['a']! : TABLE['b']!;
    parts.push(row.join('-'));
  }
  return parts.join(' ');
}

export function fallbacks(): string {
  const reports: Report[] = [{ details: ['p', 'q'] }, {}];
  return reports.map((report) => { const details = report.details ?? []; return details.length + details.join(''); }).join(' ');
}

export function flatMapped(): string {
  const groups: Group[] = [{ name: 'a', titles: ['1', '2'] }, { name: 'b', titles: ['3'] }];
  groups[0]!.titles.push('x');
  return groups.flatMap((group) => group.titles).join(',') + groups.flatMap((group) => { return group.titles; }).length;
}

function labels(names: readonly (string | undefined)[] = NAMES): string {
  return names.map((name) => name ?? '?').join('');
}
export function widened(): string {
  return labels() + labels(['a', undefined]);
}

export function destructured(): string {
  const pairs: Record<string, [number, number]> = { k: [1, 2] };
  const [x, y] = (Object.hasOwn(pairs, 'k') ? pairs['k'] : undefined) ?? [0, 0];
  const [z = 7, w = 8] = pairs['missing'] ?? [];
  return [x, y, z, w].join(',');
}

function same(values: number[]): number[] { return values; }
function ordered(values: number[]): number[] { return values[0]! > values[1]! ? [...values].reverse() : values; }
export function returnedParameters(): string {
  const a = same([1, 2]);
  a.push(3);
  return a.join() + ' ' + ordered([2, 1]).join() + ' ' + ordered([1, 2]).join();
}

export function recordCells(): string {
  let cur: Point = { x: 0, y: 0 };
  const shifted = (dx: number): Point => ({ x: cur.x + dx, y: cur.y + 1 });
  const out: Point[] = [];
  for (let i = 0; i < 3; i++) { cur = shifted(i); out.push(cur); }
  return out.map((p) => p.x + ':' + p.y).join(' ');
}

function tokens(): Token[] {
  const list: Token[] = [];
  let current: Token | undefined;
  for (const n of [1, 2, 3, 4, 5]) {
    if (n % 2 === 1) { current = { kind: 'k' + n, values: [] }; list.push(current); }
    current!.values.push(n * 10);
  }
  return list;
}
function encoded(n: number): Uint8Array | undefined {
  if (n < 0) return undefined;
  const out = new Uint8Array(n);
  out[0] = 7;
  return out;
}
export function optionalBytes(): string {
  return (encoded(3)?.join() ?? 'none') + ' ' + (encoded(-1)?.join() ?? 'none');
}

export function fieldCopies(): string {
  const out: string[] = [];
  const scale = (v: number): number => v / 10;
  for (const { kind, values } of tokens()) out.push(kind + '=' + values.map((v) => scale(v)).join('/') + '#' + values.length);
  return out.join(' ');
}
`;

test('copies of shared values where the sharing cannot be observed', async t => {
  await compareStrings(t, COPIES, ['moduleData', 'fallbacks', 'flatMapped', 'widened', 'destructured',
    'returnedParameters', 'recordCells', 'optionalBytes', 'fieldCopies']);
});

test('copies the program could tell apart are shared', async t => {
  await compareStrings(t, `
interface T { kind: string; values: number[] }
export function destructuredFieldLoop(): string {
  const ts: T[] = [{ kind: 'a', values: [1] }, { kind: 'b', values: [2, 3] }];
  let n = '';
  for (const { values } of ts) { ts[0]!.values.push(1); n += values.length + ','; }
  return n + ts[0]!.values.join();
}
export function writtenView(): string {
  const a = new Uint8Array(3); const b = a; b[0] = 1;
  const v = a.subarray(1); a[1] = 5; v[1] = 9;
  return v[0] + ',' + b.join();
}
export async function changedLoopVariable(): Promise<string> {
  let n = '';
  for (let i = 0; i < 6; i++) { void Promise.resolve(0).then(() => { n += i + ','; }); i++; }
  await 0; await 0;
  return n;
}
`, ['destructuredFieldLoop', 'writtenView', 'changedLoopVariable'], {}, true);
});

// Collections two references hold at once: every reference sees every change and `===`
// compares identity, as in JavaScript.
const SHARED = `
interface Entry { pt: number; t: number }
export function mapValues(): string {
  const intersections = [{ edge: 0, t: 0.5, pt: 1 }, { edge: 0, t: 0.25, pt: 2 }, { edge: 2, t: 0.1, pt: 3 }];
  const byEdge = new Map<number, Entry[]>();
  for (const inter of intersections) {
    const list = byEdge.get(inter.edge) ?? [];
    list.push({ pt: inter.pt, t: inter.t });
    byEdge.set(inter.edge, list);
  }
  const result: number[] = [];
  for (let i = 0; i < 3; i++) {
    result.push(i * 10);
    const edgeInters = byEdge.get(i);
    if (edgeInters) {
      edgeInters.sort((a, b) => a.t - b.t);
      for (const ei of edgeInters) result.push(ei.pt);
    }
  }
  const again = byEdge.get(0)!;
  const popped = again.pop();
  if (again.length > 0) again[0] = { pt: 9, t: 9 };
  return [result.join(','), byEdge.get(0)!.map((e) => e.pt + '@' + e.t).join('/'), String(popped?.pt),
    String(again === byEdge.get(0)), String(byEdge.get(2) === byEdge.get(0))].join(' ');
}

interface Pt { x: number; y: number }
function at(points: Pt[], i: number): Pt { return points[i]!; }
export function aliases(): string {
  const a: Pt[] = [{ x: 1, y: 1 }];
  const b: Pt[] = [{ x: 2, y: 2 }, { x: 3, y: 3 }];
  const log: string[] = [];
  for (const first of [true, false]) {
    const chosen = first ? a : b;
    chosen.push({ x: chosen.length, y: 0 });
    log.push(String(chosen === a) + at(chosen, 0).x);
  }
  const sorted = [...b].sort((p, q) => q.x - p.x);
  return log.join(',') + ' ' + a.length + b.length + ' ' + sorted.map((p) => p.x).join('');
}
`;

test('collections shared by several references change through each of them', async t => {
  await compareStrings(t, SHARED, ['mapValues', 'aliases']);
});

// Programs whose sharing the value model used to reject: each is now exact through handles.
const ALIASED = `
class Builder {
  private readonly lines: string[] = [];
  add(line: string): void { this.lines.push(line); }
  guides(): string[] { return this.lines; }
}
export function fieldReturns(): string {
  const b = new Builder();
  const g = b.guides();
  b.add('x');
  const all: Builder[] = [b];
  let s = '';
  for (let i = 0; i < 2; i++) { b.add('y' + i); s += b.guides().join(); }
  const more = (): void => b.add('z');
  const h = b.guides();
  more();
  g.push('w');
  return [g.join(), s, h.join(), String(g === h), String(all[0]!.guides().length)].join(' ');
}

export function localAliases(): string {
  const xs = [1];
  const a = [1];
  const b = a;
  b.push(2);
  const points: number[] = [];
  let total = 0;
  for (let i = 0; i < 2; i++) { const p: { points: number[] } = { points: points }; p.points.push(i); total += p.points.length; }
  const ys = xs;
  ys.push(2);
  const all = [ys];
  all[0]!.push(3);
  return xs.join() + ' ' + String(all[0] === xs) + ' ' + a.length + ' ' + total;
}

function entries(k0: string, kind: number): string {
  const m = new Map<string, number[]>();
  let k = k0;
  k += '';
  const list = m.get(k) ?? [];
  if (kind === 0) { list.push(1); return String(m.get(k)?.length ?? 0); }
  list.push(m.size);
  m.set(k, list);
  if (kind === 1) return String(list.length) + m.size;
  k = 'b';
  m.set(k, list);
  list.push(2);
  return [...m.keys()].join() + ':' + m.get('a')!.join('/') + ':' + String(m.get('a') === m.get('b'));
}
function grow(xs: number[]): void { xs.push(xs.length); }
export function mapEntries(): string {
  const m = new Map<string, number[]>();
  const list = m.get('a') ?? [];
  grow(list);
  m.set('a', list);
  grow(list);
  return entries('a', 0) + ' ' + entries('a', 1) + ' ' + entries('a', 2) + ' ' + m.get('a')!.join();
}

class Counter { items: number[] = []; count = 0; add(n: number): void { this.items.push(n); } }
function grab(c: Counter): number[] { return c.items; }
export function classFields(): string {
  const c = new Counter();
  const items = grab(c);
  c.add(4);
  const all = [c.items];
  items.push(5);
  return items.join() + ' ' + all[0]!.join() + ' ' + c.items.length;
}

interface Box { items: number[] }
function run(f: () => Box): number { return f().items.length; }
function keep(items: number[]): Box { return { items }; }
export function stored(): string {
  const out: number[] = [1];
  const n = run(() => ({ items: out }));
  const a: number[] = [];
  const p: Box = { items: a };
  a.push(1);
  const q = keep(a);
  q.items.push(2);
  const boxes: Box[] = [];
  for (let i = 0; i < 2; i++) boxes.push({ items: a });
  boxes[0]!.items.push(3);
  return [n, p.items.length, a.length, boxes[1]!.items.length].join(' ') + ' ' + String(q.items === p.items);
}

export function nestedMaps(): string {
  const o = new Map<string, Map<string, number>>();
  o.set('a', new Map());
  const i = o.get('a');
  if (i) i.set('x', 1);
  for (const [, inner] of o) inner.set('y', 2);
  const m = new Map<string, number>([['a', 1]]);
  const n = m;
  n.set('b', 2);
  const s = new Set<string>(['a']);
  const t = s;
  t.add('b');
  t.delete('a');
  return [...o.get('a')!.keys()].join() + o.get('a')!.size + ' ' + m.size + String(m === n) + ' ' + [...s].join();
}

interface T { kind: string; values: number[] }
function same(values: number[]): number[] { return values; }
export function returnedAliases(): string {
  const d = [1];
  const a = same(d);
  a.push(2);
  const ts: T[] = [{ kind: 'k', values: [7] }];
  ts[0]!.kind = 'x';
  const { values } = ts[0]!;
  const kept = [values];
  kept[0]!.push(8);
  return d.join() + ' ' + ts[0]!.values.join();
}
`;

test('aliased collections a program changes behave as in JavaScript', async t => {
  await compareStrings(t, ALIASED, ['fieldReturns', 'localAliases', 'mapEntries', 'classFields', 'stored', 'nestedMaps',
    'returnedAliases']);
});

// An exported function returning its parameter: callers outside the program pass their own
// array, so the kind is shared and the result is the argument itself.
const EXPORTED = `
export function ensureOrder(poly: number[]): number[] {
  return poly.length > 1 && poly[0]! > poly[1]! ? [...poly].reverse() : poly;
}
export function exported(): string {
  const a = [1, 2];
  const b = ensureOrder(a);
  b.push(3);
  const c = [2, 1];
  const d = ensureOrder(c);
  d.push(0);
  return a.join() + ' ' + c.join() + ' ' + d.join() + ' ' + String(a === b) + String(c === d);
}
`;

const CHANGED = `
function sortIn(xs: number[]): void { xs.sort(); }
interface Kept { items: number[] }
function keep(xs: number[]): Kept { xs.push(1); return { items: xs }; }
export function changedParameters(): string {
  const xs = [2, 1, 3];
  sortIn(xs);
  const ys = [5];
  const k = keep(ys);
  k.items.push(2);
  const d: Record<string, number> = {};
  const e = d;
  e['a'] = 1;
  const zs = ['c', 'a'];
  const sorted = zs.sort();
  const ws = ['x', 'y'];
  return xs.join() + ' ' + ys.join() + ' ' + String(d['a'] ?? 0) + ' ' + sorted.join() + ' ' + ws.reverse().join();
}
`;

test('collections changed through parameters and aliases match JavaScript', async t => {
  await compareStrings(t, CHANGED, ['changedParameters']);
});

test('an exported function returning its parameter returns the same array', async t => {
  await compareStrings(t, EXPORTED, ['exported']);
});

// Typed arrays share their elements in JavaScript: aliases, parameters that write elements, and
// typed fields of objects whose fields change (written with `set`, `fill` and element writes).
const TYPED = `
function scale(values: Uint32Array, by: number): void {
  for (let i = 0; i < values.length; i++) values[i] = values[i]! * by;
}
export function typedAliases(): string {
  const a = new Uint8Array(3);
  const b = a;
  b[0] = 5;
  b[3] = 9;
  const c = new Uint32Array([1, 2, 3]);
  const d = c;
  scale(d, 2);
  d.set([7], 2);
  const e = new Uint8Array(4);
  const f = e;
  f.fill(3, 1, 3);
  f.set(e.slice(1, 3), 0);
  return a.join() + ' ' + a.length + ' ' + String(a === b) + ' ' + c.join() + ' ' + e.join();
}

interface Words { hi: Uint32Array; lo: Uint32Array }
const words = (): Words => ({ hi: new Uint32Array(4), lo: new Uint32Array(4) });
function mix(src: Words, column: number, out: Words): void {
  const { hi: h, lo: l } = src;
  const x = h[column]! ^ l[(column + 1) & 3]!;
  out.hi[column] = x + 1;
  out.lo[column] = h[column]! + 300;
}
export function typedFields(): string {
  const a = words();
  const b = words();
  a.hi.set([1, 2, 3, 4]);
  a.lo.fill(7);
  for (let j = 0; j < 4; j++) mix(a, j, b);
  mix(b, 0, b);
  b.lo.set(b.hi, 0);
  a.hi.fill(9, 2);
  b.hi[0] = 256;
  return [...a.hi].join() + ' ' + [...a.lo].join() + ' ' + [...b.hi].join() + ' ' + [...b.lo].join();
}

function prefixSum(head: Uint8Array, more: boolean): number {
  let prefix = head;
  if (more) prefix = new Uint8Array([...head, 4, 5]);
  let n = 0;
  for (const byte of prefix) n += byte;
  return n * 100 + prefix.length;
}
export function copiedBytes(): string {
  const bytes = new Uint8Array([1, 2, 3]);
  return prefixSum(bytes, false) + ' ' + prefixSum(bytes.subarray(1), true);
}
`;

test('typed arrays shared by several references, and typed fields, match JavaScript', async t => {
  await compareStrings(t, TYPED, ['typedAliases', 'typedFields', 'copiedBytes']);
});

// Module data of a kind the program shares holds handles: changes through any reference are
// changes of the module's collection.
const MODULE_DATA = `
const DATA = [1, 2];
const TABLE: Record<string, number[]> = { a: [3] };
const ALSO = DATA;
function same(values: number[]): number[] { return values; }
function grow(): number { DATA.push(DATA.length); return DATA.length; }
export function moduleHandles(): string {
  const a = same(DATA);
  a.push(1);
  const row = TABLE['a']!;
  row.push(4);
  const n = grow();
  return DATA.join() + ' ' + String(a === DATA) + String(ALSO === DATA) + ' ' + TABLE['a']!.join() + ' ' + n;
}
`;

test('module data of a shared kind changes through every reference', async t => {
  await compareStrings(t, MODULE_DATA, ['moduleHandles']);
});

// Every way of changing a shared array in place, through one alias and read through another;
// `sort`, `reverse` and `fill` as values are the same array.
const ARRAY_CHANGES = `
class Holder { constructor(public items: number[]) {} }

export function removals(): string {
  const xs = [1, 2, 3, 4, 5, 6, 7];
  const ys = xs;
  const parts: string[] = [];
  parts.push(String(ys.shift()));
  parts.push(String(ys.unshift(10, 11)));
  parts.push(ys.splice(2, 2).join(','));
  parts.push(ys.splice(-2).join(','));
  parts.push(ys.splice(1, 0, 20, 21).length + '');
  parts.push(ys.splice(NaN, 1).join(','));
  parts.push(ys.splice(1, -3).join(','));
  parts.push(ys.splice(1, 1, 99).join(','));
  const empty: number[] = [];
  const other = empty;
  parts.push(String(other.shift()));
  return parts.join(' ') + ' | ' + xs.join(',') + ' ' + (xs === ys) + ' ' + empty.length;
}

export function fills(): string {
  const xs = [1, 2, 3, 4, 5];
  const ys = xs;
  ys.fill(0, 1, 3);
  const same = ys.fill(7, -1) === xs;
  ys.fill(9, 10);
  xs.fill(8, NaN, -4);
  return xs.join(',') + ' ' + same;
}

export function compound(): string {
  const xs = [1, 2, 3];
  const ys = xs;
  let i = 0;
  if (i < ys.length) ys[i++]! += 10;
  ys[2]! *= 3;
  ys[3]! -= 1;
  xs[1]! %= 5;
  ys[0]! /= 4;
  return xs.map((x) => String(x)).join(',') + ' ' + i + ' ' + ys.length;
}

export function reorders(): string {
  const xs = [3, 1, 2];
  const ys = xs;
  const sorted = ys.sort((a, b) => a - b);
  sorted.push(4);
  const reversed = xs.reverse();
  const names = ['b', 'a', 'c'];
  const alias = names;
  return xs.join(',') + ' ' + (sorted === xs) + ' ' + (reversed === ys) + ' ' + alias.sort().join('') + (alias.sort() === names);
}

export function sortedAgain(): string {
  const a = [3, 1];
  const b = a.sort();
  b.push(0);
  return a.join() + ' ' + b.join() + ' ' + (a === b);
}

export function fields(): string {
  const holder = new Holder([5, 3, 9, 1]);
  const view = holder.items;
  holder.items.unshift(0);
  view.splice(1, 1);
  holder.items[0]! += 4;
  const out = holder.items.sort((a, b) => b - a) === view;
  return view.join(',') + ' ' + out + ' ' + holder.items.shift();
}

export function owned(): string {
  const xs = [5, 1, 4];
  xs.unshift(0);
  const first = xs.shift();
  const removed = xs.splice(1, 1, 7, 7);
  xs.fill(2, 3);
  const words = ['b', 'a'];
  words.splice(1, 0, 'c');
  return String(first) + ' ' + removed.join(',') + ' ' + xs.sort((p, q) => q - p).join(',') + ' ' + words.join('');
}

// The comparator changes the array it sorts: V8 sorts a copy and writes it back over the first
// positions, so elements it appends stay and a write it makes is overwritten.
export function changingComparator(): string {
  const results: string[] = [];
  for (const size of [3, 8, 40, 100]) {
    const xs: number[] = [];
    for (let k = 0; k < size; k++) xs.push((k * 37) % size);
    const ys = xs;
    let calls = 0;
    ys.sort((a, b) => {
      calls++;
      if (calls % 7 === 0) xs.push(calls);
      if (calls % 11 === 0) xs[0] = -calls;
      if (calls === 13) xs.pop();
      return calls % 3 === 0 ? b - a : a - b;
    });
    results.push(calls + ':' + xs.length + ':' + xs.slice(0, 6).join(',') + ':' + xs.slice(-3).join(','));
  }
  return results.join(' ');
}
`;

test('shift, unshift, splice, fill, compound writes and reordering of shared arrays match JavaScript', async t => {
  await compareStrings(t, ARRAY_CHANGES, ['removals', 'fills', 'compound', 'reorders', 'sortedAgain', 'fields', 'owned', 'changingComparator']);
});

// Module data and typed arrays reached through another name: one collection, as in JavaScript.
const MODULE_ALIASES = `
const TABLE: number[][] = [[1]];
const events: string[] = [];
function log(e: string): void { events.push(e); }
function all(): string[] { log('a'); return events; }

export function tableRow(): string {
  const row = TABLE[0]!;
  row.push(2);
  return row.length + ' ' + TABLE[0]!.join(',');
}

export function moduleAliases(): string {
  const got = all();
  const alias = events;
  log('b');
  return got.join(',') + ' ' + alias.length + ' ' + (got === events);
}

export function typedAlias(): string {
  const x = new Uint8Array(4);
  const y = x;
  y[0] = 1;
  return String(x[0] ?? 0);
}
`;

test('module collections and typed arrays changed through another name match JavaScript', async t => {
  await compareStrings(t, MODULE_ALIASES, ['tableRow', 'moduleAliases', 'typedAlias']);
});

// A parameter's array changed in place is the caller's array, and an array wrapped in a union
// argument is still the caller's to use: the kind is shared.
const PASSED_ON = `
function removeFirst(items: readonly number[]): number { return (items as number[]).splice(0, 1).length; }
function g(x: string | string[]): number { return typeof x === 'string' ? 1 : 2; }

export function spliced(): string {
  const xs = [4, 5, 6];
  const removed = removeFirst(xs);
  return removed + ' ' + xs.join(',');
}

export function wrapped(): string {
  const xs = ['a'];
  return String(g(xs) + xs.length);
}
`;

test('arrays changed by a callee or wrapped in a union argument match JavaScript', async t => {
  await compareStrings(t, PASSED_ON, ['spliced', 'wrapped']);
});

// Shared array copyWithin: statement & expression forms, aliasing, negative/overlapping/edge bounds,
// non-numeric elements, owned arrays triggering sharing, and fresh slice().copyWithin().
const ARRAY_COPY_WITHIN = `
export function copyWithinNumbers(): string {
  const xs = [1, 2, 3, 4, 5];
  const ys = xs;
  // Forward overlapping (target > start): [1, 2, 3, 4, 5] -> [1, 1, 2, 3, 5]
  ys.copyWithin(1, 0, 3);
  const a1 = xs.join(',');
  // Backward overlapping (target < start) in expression position + identity check
  const ret = ys.copyWithin(0, 2);
  const a2 = xs.join(',') + ':' + (ret === xs);
  // Negative indices and end omitted / undefined
  const zs = [10, 20, 30, 40, 50];
  const ws = zs;
  const same = ws.copyWithin(-2, -4, -1) === zs;
  const a3 = zs.join(',') + ':' + same;
  ws.copyWithin(0, 3, undefined);
  const a4 = zs.join(',');
  // Edge cases: NaN, Infinity, -Infinity, fractional, start >= end, target >= len, empty
  const es = [1, 2, 3, 4];
  const ea = es;
  ea.copyWithin(NaN, 2.9, Infinity);
  const a5 = es.join(',');
  ea.copyWithin(1, 3, 1);
  ea.copyWithin(10, 0, 2);
  ea.copyWithin(-10, -1, 4);
  const a6 = es.join(',');
  const empty: number[] = [];
  const e2 = empty;
  e2.copyWithin(0, 0);
  // Fresh slice().copyWithin() when number[] is shared
  const sliced = xs.slice().copyWithin(0, 3).join(',');
  return [a1, a2, a3, a4, a5, a6, String(empty.length), sliced].join(' | ');
}

export function copyWithinStringsAndOwned(): string {
  const words = ['a', 'b', 'c', 'd', 'e'];
  const alias = words;
  const chained = alias.copyWithin(2, 0, 2).copyWithin(0, -2);
  // Owned array (no alias) calling copyWithin shares its kind automatically
  const solo = [100, 200, 300, 400];
  solo.copyWithin(1, 2);
  return words.join('') + ':' + (chained === words) + ' ' + solo.join(',');
}
`;

test('copyWithin on shared arrays matches JavaScript', async t => {
  await compareStrings(t, ARRAY_COPY_WITHIN, ['copyWithinNumbers', 'copyWithinStringsAndOwned']);
});

// Shared array & typed array compound element writes with bitwise operators and **=.
const COMPOUND_BITWISE_POW = `
export function bitwiseAndPowArrays(): string {
  const xs = [0b1101, 0b1010, 0b0110, 1, -8, -1, 2, 3];
  const ys = xs;
  let i = 0;
  if (i < ys.length) ys[i++]! &= 0b0111;       // 0b0101 = 5
  if (i < ys.length) ys[i++]! |= 0b0101;       // 0b1111 = 15
  if (i < ys.length) ys[i++]! ^= 0b1111;       // 0b1001 = 9
  if (i < ys.length) ys[i++]! <<= 35;          // 1 << (35 & 31) = 8
  if (i < ys.length) ys[i++]! >>= 1;           // -4
  if (i < ys.length) ys[i++]! >>>= 1;          // 2147483647
  if (i < ys.length) ys[i++]! **= 10;          // 1024
  if (i < ys.length) ys[i++]! **= 0.5;         // sqrt(3)
  // Out-of-bounds at end (reads undefined -> NaN)
  const zs = [5];
  const ws = zs;
  ws[1]! |= 7;              // NaN | 7 = 7
  ws[2]! **= 0;             // NaN ** 0 = 1
  ws[3]! **= 2;             // NaN ** 2 = NaN
  // Evaluation order: old value is read before right-hand side mutates the array
  const ev = [4, 2];
  const evAlias = ev;
  const bump = (): number => { evAlias[0] = 99; return 3; };
  ev[0]! **= bump();        // 4 ** 3 = 64 (not 99 ** 3)
  const flip = (): number => { evAlias[1] = 100; return 1; };
  ev[1]! |= flip();         // 2 | 1 = 3 (not 100 | 1)
  return [
    xs.map((x) => String(x)).join(','),
    String(i),
    zs.map((x) => String(x)).join(','),
    ev.join(','),
  ].join(' | ');
}

export function bitwiseAndPowTyped(): string {
  const u8 = new Uint8Array([0b1101, 0b1010, 2, 200]);
  const u8a = u8;
  u8a[0]! &= 0b0111;
  u8a[1]! |= 0b0101;
  u8a[2]! **= 3;
  u8a[3]! <<= 1;            // wraps mod 256
  u8a[99]! |= 5;            // out-of-bounds ignored
  const i32 = new Int32Array([-8, -1, 5]);
  const i32a = i32;
  i32a[0]! >>= 1;
  i32a[1]! >>>= 1;
  i32a[2]! ^= 0b1111;
  const u32 = new Uint32Array([-1, 3]);
  const u32a = u32;
  u32a[0]! >>>= 1;
  u32a[1]! **= 4;
  return [u8.join(','), i32.join(','), u32.join(',')].join(' | ');
}
`;

test('compound bitwise and exponentiation element writes on shared arrays and typed arrays match JavaScript', async t => {
  await compareStrings(t, COMPOUND_BITWISE_POW, ['bitwiseAndPowArrays', 'bitwiseAndPowTyped']);
});

// Shared typed array sort(compare?), reverse(), copyWithin(target, start, end?), and fill() as value.
const SHARED_TYPED_METHODS = `
export function typedSortAndReverse(): string {
  // Default numeric sort (10 > 2, unlike Array.prototype.sort)
  const u8 = new Uint8Array([10, 2, 255, 0, 100, 1]);
  const u8a = u8;
  const s1 = u8a.sort();
  const r1 = u8.reverse();
  // Signed integer sort & custom comparator
  const i16 = new Int16Array([300, -5, -32768, 0, 32767, -1]);
  const i16a = i16;
  i16a.sort();
  const afterDefault = i16.join(',');
  const s2 = i16a.sort((a, b) => b - a);
  // Float64Array: -0 before +0, NaN last, -Infinity / +Infinity
  const f64 = new Float64Array([0, NaN, -0, Infinity, -Infinity, 2.5, -1.5, NaN]);
  const f64a = f64;
  f64a.sort();
  const f64Info = [...f64].map((v) => Object.is(v, -0) ? '-0' : String(v)).join(',');
  f64a.reverse();
  const f64Rev = [...f64].map((v) => Object.is(v, -0) ? '-0' : String(v)).join(',');
  // Comparator mutating the shared typed array (V8 snapshot + writeback)
  const mut = new Uint32Array([40, 10, 30, 20]);
  const mutA = mut;
  let calls = 0;
  mutA.sort((a, b) => {
    calls++;
    mut[0] = 999;
    return a - b;
  });
  // Fresh slice().sort() when typed<u8> is shared
  const sliced = u8.slice().sort().join(',');
  // Empty typed array
  const empty = new Uint8Array(0);
  const emptyA = empty;
  emptyA.sort();
  emptyA.reverse();
  return [
    u8.join(','),
    String(s1 === u8) + String(r1 === u8),
    afterDefault,
    i16.join(','),
    String(s2 === i16),
    f64Info,
    f64Rev,
    mut.join(',') + ':' + (calls > 0),
    sliced,
    String(empty.length),
  ].join(' | ');
}

export function typedCopyWithinAndChain(): string {
  const u8 = new Uint8Array([1, 2, 3, 4, 5]);
  const u8a = u8;
  // Forward overlap
  u8a.copyWithin(1, 0, 3);
  const a1 = u8.join(',');
  // Backward overlap + return identity
  const ret = u8a.copyWithin(0, 2);
  const a2 = u8.join(',') + ':' + (ret === u8);
  // Negative indices & undefined end & chaining with reverse/fill/sort
  const i32 = new Int32Array([10, 20, 30, 40, 50]);
  const i32a = i32;
  const same = i32a.copyWithin(-2, -4, -1) === i32;
  const a3 = i32.join(',') + ':' + same;
  i32a.copyWithin(0, 3, undefined);
  const a4 = i32.join(',');
  // Edge cases: NaN, Infinity, -Infinity, start >= end, target >= len, empty
  const f32 = new Float32Array([1, 2, 3, 4]);
  const f32a = f32;
  f32a.copyWithin(NaN, 2.7, Infinity);
  const a5 = f32.join(',');
  f32a.copyWithin(1, 3, 1);
  f32a.copyWithin(10, 0, 2);
  f32a.copyWithin(-10, -1, 4);
  const a6 = f32.join(',');
  // Chaining reverse -> copyWithin -> fill -> sort
  const ch = new Uint8Array([5, 4, 3, 2, 1]);
  const cha = ch;
  const chSame = cha.reverse().copyWithin(0, 2, 4).fill(9, 4).sort((a, b) => b - a) === ch;
  // Empty typed array copyWithin
  const empty = new Uint8Array(0);
  const emptyA = empty;
  emptyA.copyWithin(0, 0);
  // Argument evaluation order
  const ord = new Uint8Array([1, 2, 3, 4]);
  const ordA = ord;
  let step = 0;
  const next = (v: number): number => { step = step * 10 + v; return v; };
  ordA.copyWithin(next(1), next(2), next(4));
  return [a1, a2, a3, a4, a5, a6, ch.join(',') + ':' + chSame, String(empty.length), ord.join(',') + ':' + step].join(' | ');
}

function sortThrowing(u: Uint8Array): void {
  u.sort((a, b) => {
    if (a === 1 || b === 1) throw new Error('stop');
    return a - b;
  });
}

export function typedSortThrow(): string {
  const u8 = new Uint8Array([3, 1, 2]);
  const u8a = u8;
  let caught = 'none';
  try {
    sortThrowing(u8a);
  } catch (e) {
    caught = (e as Error).message;
  }
  return caught + ':' + u8.join(',');
}
`;

test('sort, reverse and copyWithin on shared typed arrays match JavaScript', async t => {
  await compareStrings(t, SHARED_TYPED_METHODS, ['typedSortAndReverse', 'typedCopyWithinAndChain', 'typedSortThrow']);
});

// `for...of` over a shared array whose body changes arrays of its kind reads the array live,
// as JavaScript's array iterator does: the current length and element at each step.
const LIVE = `
function record(log: number[], x: number): void { log.push(x); }
interface P { x: number; y: number }
export function grows(): string {
  const a = [1, 2, 3];
  const b = a;
  b.push(4);
  const out: number[] = [];
  for (const x of a) { if (x < 3) record(b, x + 10); out.push(x * 2); if (x === 11) a.shift(); }
  return out.join(',') + ' ' + a.join(',') + String(a === b);
}
export function shrinks(): string {
  const a = [5, 6, 7, 8, 9];
  const b = a;
  const seen: number[] = [];
  for (let x of a) { x += 1; seen.push(x); b.splice(0, 1); a[0] = a[0]! * 10; }
  return seen.join(',') + ' ' + a.join(',');
}
export function labelled(): string {
  const a = [1, 2, 3, 4];
  const alias = a;
  alias.push(5);
  const ps: P[] = [{ x: 1, y: 2 }, { x: 3, y: 1 }];
  const qs = ps;
  const log: string[] = [];
  outer: for (const { x, y } of ps) {
    for (const z of a) {
      if (z === x + 2) continue outer;
      if (z > 4) break outer;
      log.push(x + '/' + z);
    }
    if (x < 4) qs.push({ x: x + y, y });
  }
  return log.join(',') + ' ' + ps.map((p) => p.x + ':' + p.y).join(',');
}
`;

test('for...of over a shared array the loop changes reads it live', async t => {
  await compareStrings(t, LIVE, ['grows', 'shrinks', 'labelled']);
});

// A shared Map, Set or array that a loop or callback may change is read live, as JavaScript
// reads it: Map and Set entries through a cursor (entries added are visited, deleted ones
// skipped, `clear` restarts with the entries added next), array iterators and callback
// methods at the current length and element (callback methods read the length once).
const LIVE_COLLECTIONS = `
function addTo(s: Set<number>, x: number): void { s.add(x); }
export function mapLive(): string {
  const m = new Map<string, number[]>([['a', [1]], ['b', [2]]]);
  const alias = m;
  const log: string[] = [];
  for (const [k, v] of m) {
    log.push(k + v.join());
    if (k === 'a') { alias.set('c', [3]); alias.delete('b'); }
  }
  return log.join(',');
}
export function setLive(): string {
  const s = new Set<number>([1, 2, 3]);
  const t = s;
  const log: number[] = [];
  for (const x of s) { log.push(x); if (x < 3) addTo(t, x + 10); if (x === 1) t.delete(2); }
  return log.join(',');
}
export function keysLive(): string {
  const m = new Map<string, number>([['a', 1]]);
  const n = m;
  const log: string[] = [];
  for (const k of m.keys()) { log.push(k); if (log.length < 4) n.set(k + 'x', 1); }
  return log.join(',');
}
export function arrEntries(): string {
  const a = [1, 2];
  const b = a;
  const log: string[] = [];
  for (const [i, x] of a.entries()) { log.push(i + ':' + x); if (i < 2) b.push(x * 10); }
  return log.join(',');
}
export function arrFE(): string {
  const a = [1, 2, 3];
  const b = a;
  const log: string[] = [];
  a.forEach((x, i) => { log.push(i + ':' + x); if (i === 0) { b.push(9); if (b.length > 2) b[2] = 7; } });
  return log.join(',') + ' ' + a.join();
}
function grow(m: Map<number, string>, k: number): void { m.set(k, 'n' + k); }
export function clears(): string {
  const m = new Map<number, string>([[1, 'a'], [2, 'b'], [3, 'c']]);
  const alias = m;
  const log: string[] = [];
  for (const [k, v] of m) {
    log.push(k + v);
    if (k === 2) { alias.clear(); grow(alias, 10); grow(alias, 11); }
    if (k === 10) alias.set(11, 'changed');
  }
  return log.join(',') + ' ' + [...m.keys()].join(',');
}
export function compacts(): string {
  const m = new Map<number, number>();
  for (let i = 0; i < 40; i++) m.set(i, i * 2);
  const alias = m;
  const log: number[] = [];
  for (const [k, v] of m) {
    if (k === 0) for (let i = 1; i < 35; i++) alias.delete(i);
    if (k === 36) { alias.delete(37); alias.set(1, 100); }
    log.push(k + v);
  }
  let early = 0;
  for (const k of m.keys()) { early += k; alias.delete(k); if (early > 30) break; }
  for (let i = 0; i < 20; i++) alias.delete(200 + i);
  const parts: string[] = [];
  for (const [a, b] of m) parts.push(a + ':' + b);
  return log.join(',') + ' ' + early + ' ' + m.size + ' ' + parts.join(',');
}
export function nested(): string {
  const s = new Set<string>(['x', 'y']);
  const t = s;
  const log: string[] = [];
  outer: for (const a of s) {
    for (const b of t.values()) {
      if (b.length > 3) continue outer;
      log.push(a + b);
      if (log.length < 6) t.add(b + a);
      if (log.length > 12) break outer;
    }
  }
  return log.join(',') + ' ' + s.size;
}
export function reduces(): string {
  const a = [1, 2, 3, 4];
  const b = a;
  const total = a.reduce((acc, x, i) => { if (i === 0) { b.pop(); b.push(10, 20); } return acc + x; }, 0);
  const kept = a.filter((x) => { if (x === 2) b.splice(0, 1); return x > 1; });
  const some = a.some((x) => { b.push(x); return x > 100; });
  const right = a.reduceRight((acc, x) => { if (b.length > 3) b.shift(); return acc + ',' + x; }, '');
  const flat = a.flatMap((x) => { if (x === 2) b.length = Math.min(b.length, 1); return [x, x]; });
  return [String(total), kept.join(), String(some), right, flat.join(), a.join()].join(" ");
}
export function stringsLive(): string {
  const a = ['p', 'q'];
  const b = a;
  const out: string[] = [];
  a.forEach((x) => { out.push(x); if (x.length < 3) b.push(x + x); });
  for (const [i, x] of a.entries()) { out.push(i + x); if (i === 0) b.splice(1, 2); }
  for (const i of a.keys()) { out.push(String(i)); if (i === 0) b.pop(); }
  return out.join(',') + ' ' + a.join();
}
export function mapEach(): string {
  const m = new Map<string, number>([['a', 1], ['b', 2]]);
  const alias = m;
  const log: string[] = [];
  m.forEach((v, k) => {
    if (k === 'b') return;
    log.push(k + v);
    if (k.length < 3) alias.set(k + k, v + 1);
    alias.delete('b');
  });
  return log.join(',') + ' ' + m.size;
}
export function setEach(): string {
  const s = new Set<number>([1, 2]);
  const t = s;
  const log: string[] = [];
  s.forEach((v, k) => { log.push(v + '/' + k); if (v < 5) t.add(v * 3); });
  s.forEach((v) => { if (v === 3) t.clear(); log.push(String(v)); });
  return log.join(',') + ' ' + s.size;
}
const REG = new Map<string, number[]>();
function other(): Map<string, number[]> { return REG; }
export function moduleLive(): string {
  REG.set('a', [1]);
  const log: string[] = [];
  for (const [k, v] of REG) { log.push(k + v.length); if (k.length < 3) other().set(k + 'z', [2, 3]); }
  return log.join(',');
}
class Bag { items: number[] = [1, 2]; }
export function fieldLive(): string {
  const b = new Bag();
  const alias = b.items;
  const out: number[] = [];
  for (const x of b.items) { out.push(x); if (x < 3) alias.push(x + 2); }
  b.items.forEach((x) => { if (x === 1) alias.push(9); out.push(x); });
  return out.join(',');
}
`;

test('shared Maps, Sets and arrays a loop or callback changes are read live', async t => {
  await compareStrings(t, LIVE_COLLECTIONS, ['mapLive', 'setLive', 'keysLive', 'arrEntries', 'arrFE', 'clears', 'compacts', 'nested', 'reduces', 'stringsLive', 'mapEach', 'setEach', 'moduleLive', 'fieldLive']);
});

test('callback methods that cannot read a changing shared array live fail closed', async t => {
  await rejects(t, [
    ['find', 'export function f(): string { const a = [1, 2]; const b = a; return String(a.find((x) => { b.pop(); return x > 5; })); }',
      /find of a shared array its callback may change cannot read it live/u],
    ['find through length', 'export function f(): string { const a = [1, 2]; const b = a; return String(a.find((x) => { b.length = 0; return x > 5; })); }',
      /find of a shared array its callback may change cannot read it live/u],
  ]);
});

test('a find whose callback adds or replaces elements of the shared array reads them live', t => compareStrings(t, `
export function grows(): string {
  const a = [1, 2]; const b = a; const seen: string[] = [];
  const found = a.find((x, i) => { seen.push(x + '@' + i); if (b.length < 6) b.push(x + 10); return x > 10; });
  return found + ':' + seen.join() + ':' + a.join();
}
export function replaced(): string {
  const a = [1, 2, 3]; const b = a;
  const found = a.find((x, i) => { b[i + 1] = 50; return x > 40; });
  return found + ':' + b.join();
}
`, ['grows', 'replaced']));

test('a shared collection a new Set, Map or array takes at once may change later in the statement', t => compareStrings(t, `
interface Data { html?: string[]; list: string[]; pairs: [string, number][] }
function change(data: Data): number { data.list.push('x'); data.html?.push('h'); data.pairs.push(['z', 9]); return data.list.length; }
function build(data: Data) {
  return { before: new Set(data.html ?? []), named: new Set(data.list), n: change(data), pairs: new Map(data.pairs),
    after: new Set((data.html) ?? []), m: change(data), copy: [...(data.html ?? []), 'end'], from: Array.from(data.html ?? ['none']), k: change(data) };
}
function show(data: Data): string {
  const b = build(data);
  return [[...b.before].join(), [...b.named].join(), b.n, [...b.pairs].join(), [...b.after].join(), b.m, b.copy.join(), b.from.join(), b.k, data.list.join(), data.html?.join()].join(';');
}
export function main(): string {
  const html = ['a']; const data: Data = { html, list: ['l'], pairs: [['p', 1]] }; const alias = data.list; alias.push('m');
  return show(data) + '|' + show({ list: [], pairs: [] }) + html.join() + alias.join();
}
`, ['main']));

test('a collection destructured from an object whose fields change can be stored', t => compareStrings(t, `
interface Item { id: number }
interface Group { place: string; members: Item[] }
function groups(items: readonly Item[], size: number): Group[] {
  const all: Group[] = [];
  for (const item of items) {
    const group = all.at(-1);
    if (group && group.members.length < size) { group.place += item.id; group.members.push(item); }
    else all.push({ place: '#', members: [item] });
  }
  return all;
}
function shown(all: Group[]): { first: Item; members: readonly Item[] }[] {
  return all.map(({ place, members }) => { if (members.length < 2) return { first: members[0]!, members }; return { members, first: { id: place.length } }; });
}
export function main(): string {
  const all = groups([{ id: 1 }, { id: 2 }, { id: 3 }], 2);
  const out = shown(all);
  all[0]!.members.push({ id: 9 });
  all[1]!.members[0]!.id = 7;
  return JSON.stringify(out) + (out[0]!.members === all[0]!.members);
}
`, ['main']));
