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
