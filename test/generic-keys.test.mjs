// Generic functions and methods over keys of a type: `T[K]`, `Record<K, V>` in generic code.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a key parameter reads and writes the field each call names', t => compareStrings(t, `
function sortBy<T, K extends keyof T>(items: T[], key: K): T[] {
  return [...items].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0));
}
function pluck<T, K extends keyof T>(items: T[], key: K): T[K][] { return items.map(i => i[key]); }
class Store<T extends { id: string }> {
  private items = new Map<string, T>();
  add(item: T): this { this.items.set(item.id, item); return this; }
  get<K extends keyof T>(id: string, key: K): T[K] | undefined { return this.items.get(id)?.[key]; }
}
class Settings {
  private values = { theme: 'dark', size: 12, debug: false };
  get<K extends keyof Settings['values']>(key: K): Settings['values'][K] { return this.values[key]; }
  set<K extends keyof Settings['values']>(key: K, value: Settings['values'][K]): void { this.values[key] = value; }
}
export function demo(): string {
  const items = [{ id: 'b', value: 2 }, { id: 'a', value: 3 }];
  const store = new Store<{ id: string; score: number; name: string }>();
  store.add({ id: 'a', score: 1, name: 'A' });
  const settings = new Settings();
  settings.set('size', 14);
  settings.set('theme', 'light');
  return [pluck(sortBy(items, 'id'), 'value').join(), pluck(sortBy(items, 'value'), 'id').join(),
    store.get('a', 'score'), store.get('a', 'name'), store.get('c', 'name'),
    settings.get('theme'), settings.get('size').toFixed(1), settings.get('debug')].join('|');
}
`, ['demo']));

test('Record<K, V> of a string key parameter, and ??= in several instances', t => compareStrings(t, `
function groupBy<T, K extends string>(items: readonly T[], key: (item: T) => K): Record<K, T[]> {
  const out = {} as Record<K, T[]>;
  for (const item of items) (out[key(item)] ??= []).push(item);
  return out;
}
interface Event { kind: string; n: number }
function group<T>(items: T[], key: (item: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const item of items) (out[key(item)] ??= []).push(item);
  return out;
}
export function demo(): string {
  const grouped = groupBy(['apple', 'banana', 'avocado', 'cherry'], s => s.charAt(0));
  const events: Event[] = [{ kind: 'on', n: 1 }, { kind: 'off', n: 2 }, { kind: 'on', n: 3 }];
  const byKind = groupBy(events, x => x.kind);
  return [JSON.stringify(grouped), byKind['on']!.length, Object.keys(byKind).join(), JSON.stringify(byKind),
    JSON.stringify(group(['ab', 'ac'], s => s.charAt(0))), JSON.stringify(group([1, 2, 3], n => String(n % 2)))].join('|');
}
`, ['demo']));

test('generic classes keep one field per key', t => compareStrings(t, `
interface O { a: number; b: number; c: string }
class Accessor<T, K extends keyof T> {
  constructor(protected object: T, protected key: K) {}
  get(): T[K] { return this.object[this.key]; }
}
class Twice<T, K extends keyof T> extends Accessor<T, K> { both(): T[K][] { return [this.get(), this.object[this.key]]; } }
class Fixed extends Accessor<O, 'b'> { constructor(object: O) { super(object, 'b'); } }
function read<K extends keyof O>(object: O, key: K): O[K] { return new Accessor(object, key).get(); }
export function demo(): string {
  const o: O = { a: 1, b: 2, c: 'z' };
  const all = [new Accessor(o, 'a').get(), new Accessor(o, 'b').get(), new Accessor(o, 'c').get(), new Fixed(o).get(), read(o, 'a'), read(o, 'b')];
  return all.join() + new Twice(o, 'a').both().join() + new Twice(o, 'b').both().join();
}
`, ['demo']));
