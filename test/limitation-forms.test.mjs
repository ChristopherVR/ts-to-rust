// Smaller forms that once failed at conversion or produced Rust that strict Clippy rejected, each
// compared with Node.js.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';
import { compareAwaited, compareStrings } from './support/compare.mjs';

test('pop, shift, unshift and splice of array fields as statements', async t => {
  await compareStrings(t, `
class Queue {
  items: number[] = [];
  names: string[] = ['a', 'b', 'c', 'd'];
  static all: string[] = ['s', 't'];
  add(n: number): void { this.items.push(n); }
  drop(): void { this.items.shift(); }
  last(): void { this.items.pop(); }
  front(n: number): void { this.items.unshift(n, n + 1); }
  cut(i: number): void { this.names.splice(i, 1); }
  put(i: number): void { this.names.splice(i, 1, 'x', 'y'); }
  tail(i: number): void { this.names.splice(i); }
  static drop(): void { Queue.all.shift(); }
}
export function queue(): string {
  const q = new Queue();
  const seen: string[] = [];
  q.drop();
  q.last();
  seen.push(String(q.items.length));
  q.add(1);
  q.add(2);
  q.add(3);
  q.drop();
  q.last();
  seen.push(q.items.join('-'));
  q.front(7);
  seen.push(q.items.join('-'));
  q.items.shift();
  q.cut(1);
  seen.push(q.items.join('-') + q.names.join(''));
  q.put(-1);
  seen.push(q.names.join(''));
  q.tail(1);
  Queue.drop();
  seen.push(q.names.join('') + Queue.all.join(''));
  return seen.join();
}
class Holes {
  a: (number | undefined)[] = [1, 2, 3];
  b: number[] = [1, 2];
  make(): void { delete this.a[1]; this.b[4] = 9; }
  go(): string {
    this.make();
    this.a.shift();
    this.b.shift();
    this.b.pop();
    return [0 in this.a, 1 in this.a, this.a.length, this.b.length, 0 in this.b, 1 in this.b].join();
  }
}
export function holes(): string { return new Holes().go(); }
`, ['queue', 'holes']);
});

test('for...of over keys() of a field and of a call', async t => {
  await compareStrings(t, `
class Table {
  rows: string[] = ['x', 'y', 'z'];
  made = 0;
  make(): number[] { this.made++; return [4, 5, 6]; }
  field(): string { let out = ''; for (const k of this.rows.keys()) { if (k > 1) break; out += k; } return out; }
  call(): string { let out = ''; for (const k of this.make().keys()) out += k; return out + ':' + this.made; }
}
export function keys(): string { const table = new Table(); return table.field() + ' ' + table.call(); }
`, ['keys']);
});

test('nested conditionals ending in null and undefined', async t => {
  await compareStrings(t, `
interface Point { x: number }
function optional(a: number, p: Point | undefined): number | null | undefined { return p ? (a > 1 ? p.x : null) : undefined; }
function made(a: number): Point | null | undefined { const r = a > 2 ? { x: a } : a > 1 ? null : undefined; return r; }
function deep(a: number): string {
  const r = a > 3 ? 'x' + a : a > 2 ? null : a > 1 ? undefined : null;
  return r === null ? 'N' : r === undefined ? 'U' : r;
}
const show = (v: number | null | undefined): string => v === null ? 'N' : v === undefined ? 'U' : String(v);
export function nested(): string {
  return [show(optional(3, { x: 4 })), show(optional(0, { x: 4 })), show(optional(1, undefined)), String(made(3)?.x),
    String(made(2) === null), String(made(1) === undefined), deep(4), deep(3), deep(2), deep(1)].join();
}
`, ['nested']);
});

test('the length of an array export read through a namespace value', async t => {
  await compareStrings(t, `
import * as a from './a';
import * as b from './b';
function pick(first: boolean): typeof a | typeof b { return first ? a : b; }
export function lengths(): string { const n = pick(true); const m = pick(false); return String(n.list.length) + m.list.length; }
`, ['lengths'], { 'a.ts': "export const list = ['a', 'b', 'c'];\n", 'b.ts': "export const list = ['z'];\n" });
});

test('then callbacks with a parameter typed any', async t => {
  await compareAwaited(t, `
async function text(): Promise<string> { return 'abc'; }
async function count(): Promise<number> { return 4; }
export async function any(): Promise<string> {
  return await text().then((v: any) => String(v) + typeof v) + await count().then((v: any) => String(v === 4));
}
`, ['any']);
});

test('records and tuples hold Intl formatters', async t => {
  await matchesNode(t, `
interface Formats { name: string; date: Intl.DateTimeFormat; number: Intl.NumberFormat; list: Intl.ListFormat;
  plural: Intl.PluralRules; relative: Intl.RelativeTimeFormat; names: Intl.DisplayNames; collator: Intl.Collator }
export function formats(): string {
  const f: Formats = { name: 'a', date: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }), number: new Intl.NumberFormat('de-DE'),
    list: new Intl.ListFormat('en-US'), plural: new Intl.PluralRules('en-US'), relative: new Intl.RelativeTimeFormat('en-US'),
    names: new Intl.DisplayNames('en-US', { type: 'region' }), collator: new Intl.Collator('en-US') };
  const pair: [string, Intl.DateTimeFormat] = ['b', f.date];
  return [f.name, f.date.format(new Date(0)), pair[0], pair[1].format(new Date(86400000)), f.number.format(1234.5),
    f.list.format(['x', 'y']), f.plural.select(1), f.relative.format(-1, 'day'), f.names.of('US'), String(f.collator.compare('a', 'b'))].join('|');
}
`);
});

// compareStrings builds with Clippy's lints denied.
test('comparisons that decide each other, and pushes after an empty array, pass strict Clippy', async t => {
  await compareStrings(t, `
const LIMIT = 3;
class Counter { n = 4; ok(): boolean { return this.n > 1 && this.n > 2; } }
function redundant(a: number): boolean { return a > 0 && a > -1; }
function swapped(a: number): boolean { return a < 5 && 7 > a; }
function impossible(a: number): boolean { return a < 1 && a > 4; }
function exact(a: number): boolean { return a <= 1 && a >= 1; }
function touching(a: number): boolean { return a < 1 && a >= 1; }
function named(a: number): boolean { return a > LIMIT && a > 1; }
export function comparisons(): string {
  const inner = (q: number): boolean => q >= 1 && q >= 0 && q < 9;
  return [redundant(1), redundant(0), swapped(5), swapped(1), impossible(2), exact(1), touching(1), named(2), named(4), inner(1),
    new Counter().ok()].join();
}
export function pushes(): string {
  let text = '';
  for (let i = 0; i < 2; i++) { const row: string[] = []; row.push('k' + i); for (const cell of row) text += cell; }
  const pair = (x: number): string[] => { const out: string[] = []; out.push(String(x)); out.push(String(x + 1)); return out; };
  return text + pair(1).join();
}
`, ['comparisons', 'pushes']);
});
