import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('chained add and set on shared Sets and Maps match Node', t => compareStrings(t, `
interface Meeting { id: number; attendees: Set<string> }
export function chained(): string {
  const events: Meeting[] = [{ id: 1, attendees: new Set() }, { id: 2, attendees: new Set(['z']) }];
  let at = 1;
  events[at]!.attendees.add('ann').add('dan').add('ann').add(String(at++));
  const seen = events[0]!.attendees;
  seen.add('a').add('b');
  const byName = new Map<string, Map<string, number>>();
  byName.set('x', new Map());
  byName.get('x')!.set('k', 1).set('l', byName.get('x')!.size).set('k', 3);
  return [...events[1]!.attendees, '|', ...events[0]!.attendees, JSON.stringify([...byName.get('x')!]), String(at)].join();
}
`, ['chained']));

test('Array.from with a mapper over a field matches Node', t => compareStrings(t, `
class Book {
  private lines = new Map<string, number>();
  private tags = ['a', 'b'];
  add(sku: string, qty: number) { this.lines.set(sku, qty); return this; }
  describe(): string[] { return Array.from(this.lines, ([sku, qty]) => \`\${sku} x\${qty.toFixed(1)}\`); }
  index(): string[] { return Array.from(this.lines.keys(), (k, i) => \`\${i}:\${k.toUpperCase()}\`); }
  listed(): string[] { return Array.from(this.tags, tag => String(Math.max(tag.length, 0)) + tag); }
}
export function mapped(): string {
  const book = new Book().add('a', 1).add('b', 2);
  return [...book.describe(), ...book.index(), ...book.listed()].join();
}
`, ['mapped']));

test('instanceof in a copy of a function for primitive arguments matches Node', t => compareStrings(t, `
class Circle { constructor(public radius: number) {} }
function inspect(value: unknown): string {
  if (value instanceof Circle) return 'circle ' + value.radius;
  return typeof value;
}
export function inspected(): string {
  return [inspect(new Circle(2)), inspect(4), inspect('s'), inspect(true), inspect(undefined)].join();
}
`, ['inspected']));

test('generic fields are written with the type they are instantiated with', t => compareStrings(t, `
class Store<V> {
  private store = new Map<string, { value: V; hits: number }>();
  set(key: string, value: V): void { this.store.set(key, { value, hits: 0 }); }
  get(key: string): V | undefined { return this.store.get(key)?.value; }
  dump(): string { return JSON.stringify(Array.from(this.store)); }
}
export function dumped(): string {
  const store = new Store<number[]>();
  store.set('a', [1]);
  store.set('b', [2, 3]);
  return String(store.get('a')) + store.dump();
}
`, ['dumped']));

test('a mapper that could change the source is refused', t => rejects(t, [
  ['a mapper calling a method', `class A { private items = new Set<number>([1]);
  grow(x: number) { this.items.add(x + 1); return x; }
  run(): number[] { return Array.from(this.items, x => this.grow(x)); } }
export function f(): string { return String(new A().run()); }`, /held by a name|copies its collection/u],
]));

test('arrays of tuples and Array without new convert as in Node', t => compareStrings(t, `
export function tuples(): string {
  const rows: [number, string][] = [[1, 'a'], [2, 'b']];
  const nested: [string, number][][] = [[['x', 1]], []];
  const grid = Array<number>(3).fill(0);
  grid[1] = 5;
  return [rows.join(';'), String(rows), \`\${nested}\`, nested.join('|'), grid.join(), Array<string>(2).fill('-').join('')].join(' ');
}
`, ['tuples']));

test('a spread field that a later property replaces may change type', t => compareStrings(t, `
interface State { version: number; seen: Map<string, number>; items: string[]; at: string }
export function replaced(): string {
  const state: State = { version: 1, seen: new Map(), items: ['z'], at: 'x' };
  state.seen.set('a', 2);
  state.version++;
  const flat = { ...state, seen: [...state.seen], items: state.items.length };
  const next = { ...state, version: 'v' + state.version, at: state.at.length };
  state.seen.set('b', 3);
  state.items.push('y');
  return [JSON.stringify(flat), JSON.stringify(next.version), next.at, Object.keys(next).join(), Object.keys(flat).join(),
    next.seen.size, next.items.join()].join(' ');
}
`, ['replaced']));

test('spreading a class instance copies its own fields', t => compareStrings(t, `
class User {
  nickname?: string;
  tags: string[] = [];
  constructor(public id: number, public name: string) {}
  get label() { return this.name + this.id; }
  rename(n: string) { this.name = n; return this; }
}
class Point { x = 1; y = 2; }
let calls = 0;
function defaults() { calls++; return { a: 1, b: 'x', list: [calls] }; }
export function spread(): string {
  const u = new User(1, 'ann');
  const copy = { ...u, extra: true };
  const renamed = { ...u, name: 'bo' };
  u.rename('cy');
  u.tags.push('t');
  const point = new Point();
  const p = { z: 3, ...point };
  const q = { ...new Point(), y: 'why' };
  const one = { ...defaults(), b: 'y' };
  one.list.push(9);
  return [JSON.stringify(copy), Object.keys(copy).join(), JSON.stringify(renamed), JSON.stringify(p), Object.keys(p).join(),
    JSON.stringify(q), copy.name, u.name, JSON.stringify(one), calls].join(' ');
}
`, ['spread']));

test('a spread that would copy a field the type leaves out is refused', t => rejects(t, [
  ['a private field', `class A { private secret = 1; open = 2; get s() { return this.secret; } }
export function f(): string { return JSON.stringify({ ...new A() }); }`, /copies the field secret/u],
]));

test('assignments used as values keep the object and the type assigned', t => compareStrings(t, `
function take(v: number) { return v + 1; }
export function assigned(): string {
  let x: number | undefined;
  let s: string | null = null;
  const a = take(x = 2);
  const b = (s = 'q').length;
  const m = new Map<string, Set<string>>();
  let set = m.get('k');
  if (!set) m.set('k', set = new Set());
  set.add('z');
  return [a, b, x, s, [...m.get('k')!].join()].join();
}
`, ['assigned']));

test('a registry can hold an array the program keeps', t => compareStrings(t, `
class Widget { constructor(public id: number) {} }
export function registered(): string {
  const names = ['a'];
  const registry = new FinalizationRegistry<string[]>(held => { held.push('x'); });
  const widget = new Widget(1);
  registry.register(widget, names, widget);
  names.push('b');
  const removed = registry.unregister(widget);
  const silent = new FinalizationRegistry<number[]>(() => {});
  silent.register(widget, [1]);
  const maps = new FinalizationRegistry<Map<string, number>>(held => { held.set('k', 1); });
  const map = new Map<string, number>();
  maps.register(widget, map);
  map.set('a', 2);
  return [names.join(), removed, widget.id, map.size].join();
}
`, ['registered']));

test('forEach through an optional chain runs on the collection present', t => compareStrings(t, `
type Handler = (payload: string) => void;
class Emitter {
  private handlers = new Map<string, Set<Handler>>();
  on(name: string, h: Handler): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(h);
    return () => set!.delete(h);
  }
  emit(name: string, payload: string): number {
    const set = this.handlers.get(name);
    set?.forEach(h => h(payload));
    this.handlers.get(name)?.forEach(h => h(payload + '!'));
    return set?.size ?? 0;
  }
}
export function emitted(): string {
  const log: string[] = [];
  const e = new Emitter();
  const off = e.on('a', p => log.push('1' + p));
  e.on('a', p => log.push('2' + p));
  e.emit('a', 'x');
  off();
  const n = e.emit('a', 'y') + e.emit('b', 'z');
  return log.join() + n;
}
`, ['emitted']));

test('map and filter inside an optional chain match Node', t => compareStrings(t, `
export function chained(): string {
  const byTag = new Map<string, { id: string }[]>();
  byTag.set('vip', [{ id: 'c' }, { id: 'd' }]);
  const a = byTag.get('vip')?.map(o => o.id).join();
  const b = byTag.get('no')?.map(o => o.id).join();
  const c = byTag.get('vip')?.filter(o => o.id > 'c').length;
  const d = byTag.get('no')?.map(o => o.id);
  return [a, b, c, String(d)].join('|');
}
`, ['chained']));

test('Object.fromEntries with number keys matches Node', t => compareStrings(t, `
export function keyed(): string {
  const tasks = [{ id: 2, name: 'b' }, { id: 1, name: 'a' }, { id: 10, name: 'c' }];
  const byId = Object.fromEntries(tasks.map(t => [t.id, t.name]));
  const spread = Object.fromEntries([[1.5, true], [-1, false], [0, true]] as [number, boolean][]);
  return [JSON.stringify(byId), Object.keys(byId).join(), JSON.stringify(spread), Object.keys(spread).join()].join(' ');
}
`, ['keyed']));

test('spreads of shared dictionaries are copies', t => compareStrings(t, `
interface Doc { title: string; counts: Record<string, number> }
export function spreads(): string {
  const counts: Record<string, number> = { a: 1, '2': 2 };
  const alias = counts;
  alias.q = 3;
  const copy = { ...counts };
  copy.b = 2;
  const doc: Doc = { title: 't', counts };
  const other: Doc = { ...doc, counts: { ...doc.counts } };
  other.counts.z = 9;
  counts.a = 5;
  const merged: Record<string, number> = { ...doc.counts, ...other.counts, last: 1 };
  merged.extra = 1;
  return JSON.stringify(counts) + JSON.stringify(copy) + JSON.stringify(doc) + JSON.stringify(other) + JSON.stringify(merged) + JSON.stringify(alias);
}
`, ['spreads']));

test('a read a callback leaves unused still runs', t => compareStrings(t, `
class Box { reads = 0; items = [1, 2]; get size(): number { this.reads++; return this.items.length; } }
export function unused(): string {
  const box = new Box();
  const boxes = [box];
  boxes.forEach(b => b.size);
  boxes.forEach(b => b.items[0]);
  const names = new Set(['a']);
  names.forEach(n => n.length);
  let message = '';
  const none: { a?: { b: number } } = {};
  try { boxes.forEach(() => none.a!.b); } catch (e) { message = (e as Error).message; }
  box.size;
  return String(box.reads) + message;
}
`, ['unused']));
