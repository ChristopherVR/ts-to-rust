import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, rejects, workspace } from './support/compare.mjs';

test('record enumeration visits named fields in creation order and evaluates symbols once', async t => {
  await compareStrings(t, `
const key = Symbol('hidden');
type Row = { a: number; [key]: string; b: number };
class Counter {
  n = 0;
  next(): number { this.n++; return this.n; }
  row(): Row { return { b: this.next(), [key]: String(this.next()), a: this.next() }; }
}
export function effects(): string {
  const c = new Counter();
  const keys = Object.keys(c.row());
  const values = Object.values(c.row());
  const pairs = Object.entries(c.row());
  return [keys.join(','), values.join(','), JSON.stringify(pairs), String(c.n)].join(':');
}
export function literals(): string {
  const c = new Counter();
  const keys = Object.keys({ start: c.next(), [key]: c.next(), end: c.next() });
  const values = Object.values({ left: c.next(), [key]: c.next(), right: c.next() });
  const pairs = Object.entries({ z: 'last', [key]: c.next(), a: 'first' });
  return [keys.join(','), values.join(','), JSON.stringify(pairs), String(c.n)].join(':');
}
export function copies(): string {
  const row: Row = { b: 1, a: 2, [key]: 'hidden' };
  const extended = { ...row, b: 3, c: 4 };
  const changed = { two: 2, [key]: 'hidden', one: 1 };
  changed.one++;
  return JSON.stringify(Object.entries(extended)) + JSON.stringify(Object.entries(changed));
}
export function mixed(): string {
  const row = { label: 'name', [key]: false, index: 1 };
  return JSON.stringify(Object.values(row)) + JSON.stringify(Object.entries(row))
    + JSON.stringify(Object.entries({ label: 'name', [key]: true, index: 2 }));
}
export function omitted(): string {
  const row: { first: number; extra: number; last: number; [key]: boolean } =
    { last: 2, extra: 3, [key]: false, first: 1 };
  const { extra, ...rest } = row;
  const hidden = { [key]: extra };
  return Object.keys(rest).join() + JSON.stringify(Object.entries(rest))
    + JSON.stringify(Object.values(hidden)) + JSON.stringify(Object.entries(hidden));
}
`, ['effects', 'literals', 'copies', 'mixed', 'omitted']);
});

test('optional fields keep presence through merges, rest, enumeration and dynamic boxing', async t => {
  await compareStrings(t, `
interface P { a?: number | undefined }
function show(p: P): string {
  return [String('a' in p), String('toString' in p), String(Object.hasOwn(p, 'a')),
    String(Object.prototype.hasOwnProperty.call(p, 'a')), Object.keys(p).join(),
    JSON.stringify(Object.values(p)), JSON.stringify(Object.entries(p)), String(p.a)].join('/');
}
function merge(p: P, q: P): P { return { ...p, ...q }; }
function conditional(flag: boolean): P { return { ...(flag ? { a: undefined } : {}) }; }
function withDefault(patch: { count?: number }): number {
  const merged = { count: 7, ...patch };
  return merged.count;
}
function rest(input: { id: number; a?: number | undefined }): string {
  const { id, ...other } = input;
  return id + ':' + show(other);
}
export function main(): string {
  const p: P = {};
  const q: P = { a: undefined };
  const r: P = { a: 3 };
  return [show(p), show(q), show(merge(r, p)), show(merge(r, q)), show(merge(p, p)),
    show(merge(q, p)), show(conditional(false)), show(conditional(true)),
    rest({ id: 1 }), rest({ id: 2, a: undefined }), String(withDefault({})), String(withDefault({ count: 0 }))].join('|');
}
export function boxed(): string {
  const p: P = {};
  const q: P = { a: undefined };
  const x: unknown[] = [p, q];
  return [Object.keys(x[0] as object).join(), Object.keys(x[1] as object).join(), JSON.stringify(x)].join('/');
}
`, ['main', 'boxed']);
});

test('record enumeration follows each literal through calls, spread, rest and mutation', async t => {
  await compareStrings(t, `
const left = Symbol('tag');
const right = Symbol('tag');
type Row = { a: number; b: number; [left]: number; [right]: number };
function show(row: Row): string {
  const next = { ...row, b: 3, c: 4 };
  const { c, ...copy } = next;
  return [Object.keys(row).join(), Object.values(row).join(), JSON.stringify(Object.entries(row)),
    Object.keys(next).join(), Object.keys(copy).join(), String(Object.getOwnPropertySymbols(copy)[0] === left)].join('/');
}
export function main(): string {
  const p: Row = { a: 1, [left]: 11, [right]: 22, b: 2 };
  const q: Row = { b: 2, [right]: 22, a: 1, [left]: 11 };
  return show(p) + '|' + show(q);
}
type Sparse = { first: number; extra?: number | undefined; last: number; 2?: number; 10: number };
function add(x: Sparse): string {
  x.extra = 5;
  x[2] = 6;
  return Object.keys(x).join() + String(x[2]);
}
export function sparse(): string {
  const p: Sparse = { first: 1, last: 2, 10: 10 };
  const q: Sparse = { last: 2, extra: undefined, first: 1, 10: 10 };
  return add(p) + '|' + add(q);
}
type Base = { first?: number | undefined; last: number };
type Extended = Base & { other: number };
function extend(x: Base): string {
  const original = Object.keys(x).join();
  const y: Extended = { ...x, other: 3 };
  const z: Extended = { other: 3, first: 1, last: 2 };
  x.first = 7;
  return [original, Object.keys(y).join(), Object.keys(z).join(), Object.keys(x).join()].join('/');
}
export function shared(): string {
  return extend({ first: undefined, last: 2 }) + '|' + extend({ last: 2 });
}
`, ['main', 'sparse', 'shared']);
});

test('a later spread adds its keys in the order its one source has', async t => {
  await compareStrings(t, `export function main(): string {
  const p = { a: 1, b: 2 };
  const q = { c: 3, ...p };
  return Object.keys(q).join();
}
`, ['main']);
});

test('record enumeration rejects ambiguous order', async t => {
  await rejects(t, [
    ['later spread', `export function f(flip: boolean): string {
      const p: { a: number; b: number } = flip ? { b: 2, a: 1 } : { a: 1, b: 2 };
      const q = { c: 3, ...p };
      return Object.keys(q).join();
    }`, /needs the property order|cannot track the property order/u],
  ]);
});

test('record fields evaluate in source order regardless of the declared shape', async t => {
  await compareStrings(t, `
const key = Symbol('key');
type Pair = { x: number; y: number };
type Tagged = { x: number; [key]: number; label: string };
function step(part: { x: number }): number { part.x++; return part.x; }
class Counter {
  n = 0;
  next(): number { this.n++; return this.n; }
  get value(): number { return this.next(); }
}
export function order(): string {
  const c = new Counter();
  const pair: Pair = { y: c.next(), x: c.next() };
  const tagged: Tagged = { label: String(c.next()), [key]: c.value, x: c.next() };
  const part = { x: 0 };
  const copied: Pair = { y: step(part), ...part };
  return [pair.y, pair.x, tagged[key], tagged.x, copied.y, copied.x].join(',') + ':' + tagged.label;
}
`, ['order']);
});

test('checked dictionary reads narrow after a write or presence check', async t => {
  await compareStrings(t, `
export function reads(): string {
  const key = Symbol('k');
  const symbols: Record<symbol, string> = {};
  const strings: Record<string, string> = {};
  const numbers: Record<number, string> = {};
  symbols[key] = 'one';
  strings['key'] = 'two';
  numbers[7] = 'three';
  return [symbols[key].toUpperCase(), strings.key.toUpperCase(), numbers[7].toUpperCase()].join(',');
}
function checked(table: Record<symbol, string>, key: symbol): string {
  if (table[key] !== undefined) return table[key].toUpperCase();
  return '-';
}
export function guard(): string {
  const key = Symbol('k');
  const table: Record<symbol, string> = { [key]: 'four' };
  return checked(table, key) + checked(table, Symbol('k'));
}
export function removed(): string {
  const key = Symbol();
  const table: Record<symbol, string> = {};
  table[key] = 'gone';
  delete table[key];
  if (table[key]) return 'present';
  if (table[key] !== undefined) return table[key].toUpperCase();
  return String(table[key]) + ':' + (table[key] ?? 'missing');
}
`, ['reads', 'guard', 'removed']);
});

test('an unchecked index signature alone does not prove a key is present', t => {
  const { read, write, compile } = workspace(t);
  const config = JSON.parse(read('tsconfig.json'));
  config.compilerOptions.noUncheckedIndexedAccess = false;
  write('tsconfig.json', JSON.stringify(config));
  write('entry.ts', `
export function read(): number {
  const table: Record<symbol, number> = {};
  return table[Symbol()] + 1;
}
`);
  const result = compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /noUncheckedIndexedAccess is off/u);
});
