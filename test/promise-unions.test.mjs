// Unions of values and promises of them (`string | Uint8Array | Promise<Uint8Array>`).
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

test('a value or a promise of one is stored, told apart, compared and awaited', t => compareAwaited(t, `
class Packed { constructor(public size: number) {} }
type Data = string | Uint8Array | Packed | Promise<string | Uint8Array>;
const out: string[] = [];
function kind(data: Data): string { if (typeof data === 'string') return 'text'; if (data instanceof Uint8Array) return 'bytes' + data.length; if (data instanceof Packed) return 'packed' + data.size; return 'promise'; }
async function text(data: Data): Promise<string> { if (data instanceof Packed) return 'packed'; const value = await data; return typeof value === 'string' ? value : 'n' + value.length; }
class Item { constructor(public data: Data, public extra?: number | Promise<number>) {} }
export async function run(): Promise<string> {
  const shared = Promise.resolve<string | Uint8Array>('later');
  const items = [new Item('a'), new Item(new Uint8Array(3), 4), new Item(new Packed(7), Promise.resolve(5)), new Item(shared, Promise.reject(new Error('no')))];
  for (const item of items) {
    out.push(kind(item.data), await text(item.data), String(typeof item.data), String(item.data === shared), String(item.data instanceof Promise));
    try { const extra = item.extra; out.push(String(extra === undefined ? 'none' : await extra)); } catch (e) { out.push((e as Error).message); }
  }
  return out.join();
}
`, ['run']));

test("awaiting a value or a promise settles in JavaScript's order", t => compareAwaited(t, `
type Late<T> = T | Promise<T>;
const log: string[] = [];
function pick(n: number): Late<number> { return n % 2 ? n : new Promise(resolve => setTimeout(() => resolve(n * 10), 1)); }
async function step(name: string, value: Late<number>): Promise<number> { log.push(name + '>'); const got = await value; log.push(name + got); return got; }
async function flag(value: boolean | Promise<boolean>): Promise<string> { return (await value) ? 'yes' : 'no'; }
export async function run(): Promise<string> {
  const a = step('a', 1); const b = step('b', Promise.resolve(2)); const c = step('c', pick(3)); const d = step('d', pick(4));
  Promise.resolve().then(() => log.push('t1')).then(() => log.push('t2'));
  log.push('sync');
  await Promise.all([a, b, c, d]);
  const table: Record<string, Late<number>> = { x: 1, y: pick(2) };
  let sum = 0; for (const key of Object.keys(table)) sum += await table[key]!;
  const settled = [1];
  const one = pick(5); const kind = typeof one === 'number' ? 'n' + (one + 1) : 'p';
  const p = pick(6); if (p instanceof Promise) log.push('then' + await p.then(v => v + 1));
  return log.join() + sum + settled.join() + kind + await flag(true) + await flag(Promise.resolve(false)) + String(await Promise.resolve(pick(8)));
}
`, ['run']));

test('Promise.resolve keeps the promise a union holds', t => compareAwaited(t, `
type Data = string | Uint8Array | Promise<Uint8Array>;
const log: string[] = [];
function load(name: string, data: Data): Promise<string> {
  const settled = Promise.resolve(data);
  log.push(name + (settled instanceof Promise));
  return settled.then(v => { log.push(name); return typeof v === 'string' ? v : 'n' + v.length; });
}
export async function run(): Promise<string> {
  const b = new Uint8Array(4); const v = new Uint8Array(b.buffer, 1);
  const all = [load('a', 'x'), load('b', Promise.resolve(v)), load('c', v), load('d', new Promise(ok => setTimeout(() => ok(b), 1)))];
  Promise.resolve().then(() => log.push('1')).then(() => log.push('2'));
  const bad = load('e', Promise.reject<Uint8Array>(new Error('no'))).catch(e => (e as Error).message);
  return (await Promise.all(all)).join() + await bad + log.join();
}
`, ['run']));

test('Object.prototype.toString names a promise', t => compareAwaited(t, `
function tag(v: string | Promise<string>): string { return Object.prototype.toString.call(v); }
export async function run(): Promise<string> { return tag('a') + tag(Promise.resolve('b')) + Object.prototype.toString.call(Promise.resolve(1)); }
`, ['run']));

test('results that may be promises are passed on, kept and tested', t => compareAwaited(t, `
type M<T> = T | Promise<T>;
const log: string[] = [];
function pick(n: number): M<number> { return n % 2 ? n : Promise.resolve(n * 10); }
function name(n: number): M<string | null> { return n > 2 ? null : n % 2 ? 'n' + n : new Promise(ok => setTimeout(() => ok(n ? 'late' : null), 1)); }
function pass(n: number): M<number> { return pick(n); }
async function adopt(n: number): Promise<number> { log.push('in' + n); return pick(n); }
function list(n: number): M<string[]> { const a = ['x' + n]; kept.push(a); return n % 2 ? a : Promise.resolve(a); }
const kept: string[][] = [];
function kind(v: M<number>): string { return typeof v === 'number' ? 'v' + v : v instanceof Promise ? 'p' : '?'; }
async function ticks(tag: string, n: number): Promise<void> { for (let i = 0; i < n; i++) { log.push(tag + i); await null; } }
export async function main(): Promise<string> {
  const out: string[] = [kind(pick(1)), kind(pick(2)), kind(pass(3)), kind(pass(4))]; const held = pick(5); const late = pick(6);
  out.push(typeof held, typeof late, String((await held) + (await late)));
  const t = ticks('t', 6); const a = adopt(1).then(v => { log.push('a' + v); }); const b = adopt(2).then(v => { log.push('b' + v); }); await Promise.all([t, a, b]);
  for (const n of [0, 1, 2, 3]) { const r = name(n); out.push(r === null ? 'null' : typeof r === 'string' ? r : 'P' + await r); }
  const l1 = list(1); if (!(l1 instanceof Promise)) l1.push('more'); const l2 = list(2); if (l2 instanceof Promise) (await l2).push('later'); out.push(JSON.stringify(kept));
  const box = { v: pick(8), w: pick(9) }; out.push(kind(box.v) + kind(box.w)); pick(10); const arr = [pick(1), pick(2)]; out.push(arr.map(kind).join('/'));
  return out.join() + '|' + log.join();
}
`, ['main']));

test('async functions and handlers return values that may be promises', t => compareAwaited(t, `
type M<T> = T | Promise<T>;
const log: string[] = [];
class Item { constructor(public n: number) {} }
function pick(n: number): M<number> { return n % 2 ? n : Promise.resolve(n * 10); }
function name(n: number): M<string | null> { return n > 2 ? null : n % 2 ? 'n' + n : new Promise(ok => setTimeout(() => ok(n ? 'late' : null), 1)); }
function item(n: number): M<Item> { const i = new Item(n); return n % 2 ? i : Promise.resolve(i); }
async function adopt(n: number): Promise<number> { log.push('in' + n); return pick(n); }
async function adoptName(n: number): Promise<string | null> { return name(n); }
async function adoptItem(n: number): Promise<Item> { return item(n); }
async function mixed(n: number): Promise<number> { if (n > 5) return n; if (n > 3) return pick(n); return Promise.resolve(-n); }
const arrow = async (n: number): Promise<number> => pick(n);
async function ticks(tag: string, n: number): Promise<void> { for (let i = 0; i < n; i++) { log.push(tag + i); await null; } }
async function fails(n: number): Promise<number> { const no = (): M<number> => { if (n % 2) throw new Error('now'); return Promise.reject(new Error('later')); }; return no(); }
export async function main(): Promise<string> {
  const note = (tag: string, p: Promise<unknown>): Promise<void> => p.then(v => { log.push(tag + (v instanceof Item ? 'i' + v.n : String(v))); }, (e: Error) => { log.push(tag + e.message); });
  await Promise.all([ticks('t', 8), note('a', adopt(1)), note('b', adopt(2)), note('c', arrow(3)), note('d', arrow(4)), note('e', mixed(6)), note('f', mixed(4)), note('g', mixed(5)), note('h', mixed(1))]);
  log.push('|'); await Promise.all([ticks('u', 8), note('i', adoptItem(1)), note('j', adoptItem(2)), note('k', fails(1)), note('l', fails(2)),
    note('m', Promise.resolve(1).then(v => pick(v))), note('n', Promise.resolve(2).then(v => pick(v))), note('o', Promise.reject<number>(new Error('x')).catch(() => pick(2)))]);
  for (const n of [0, 1, 2, 3]) log.push(String(await adoptName(n)));
  return log.join();
}
`, ['main']));

test('typeof of a result that may be a promise', t => compareAwaited(t, `
export async function f(g: () => number | Promise<number>): Promise<string> { const r = g(); return typeof r; }
async function h(g: () => string | Promise<string>): Promise<string> { const r = g(); const t = typeof r; const v = await r; return t + v; }
export async function main(): Promise<string> { return [await f(() => 1), await f(async () => 2), await h(() => 'a'), await h(() => Promise.resolve('b'))].join(); }
`, ['main']));
