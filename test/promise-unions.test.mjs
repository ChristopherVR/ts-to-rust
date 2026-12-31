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
