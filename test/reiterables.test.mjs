// An `Iterable<T>` that is not an iterator itself (an array, a Set, a Map, an object with a
// `[Symbol.iterator]()` method) starts again each time it is iterated, as in JavaScript.
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

test('every iteration of an iterable passed around starts from the beginning', async t => {
  await compareAwaited(t, `
class Logged { calls = 0; constructor(private items: number[]) {}
  *[Symbol.iterator](): Generator<number> { this.calls++; yield* this.items; } }
function twice(it: Iterable<number>): string { let out = ''; for (const v of it) out += v; return out + [...it].join('') + Array.from(it, x => x * 2).join(''); }
export function classes(): string { const l = new Logged([1, 2]); const out = twice(l); return out + ':' + l.calls; }
export function lazy(): string { const l = new Logged([1]); const it: Iterable<number> = l; const before = l.calls; for (const v of it) {} return before + ':' + l.calls; }
export function nested(): string { const it: Iterable<number> = [1, 2]; let out = ''; for (const a of it) for (const b of it) out += a * 10 + b + ','; return out; }
function pairs(m: Iterable<[string, number]>): string { let out = ''; for (const [k, v] of m) out += k + v; for (const p of m) out += p[0]; return out; }
export function maps(): string { return pairs(new Map([['a', 1], ['b', 2]])); }
export function explicit(): string { const it: Iterable<number> = [3, 4]; const a = it[Symbol.iterator](), b = it[Symbol.iterator](); return '' + a.next().value + a.next().value + b.next().value; }
export function generators(): string { function* g() { yield 1; yield 2; } const it: Iterable<number> = g(); let out = ''; for (const v of it) { out += v; break; } for (const v of it) out += v; return out; }
export async function awaited(): Promise<string> { const it: Iterable<number> = [5, 6]; let out = ''; for await (const v of it) out += v; for await (const v of it) out += v; return out; }
export function sized(): string { const it: Iterable<number> = [4, 4, 5]; return '' + new Set(it).size + new Set(it).size + Array.from(it).length; }
function again(it: Iterable<number>): string { let out = ''; for (const v of it) out += v; for (const v of it) out += v; return out; }
export function delegated(): string { function* g(it: Iterable<number>) { yield* it; yield* it; } return [...g([7, 8])].join(); }
export function kinds(): string { function* g() { yield 7; } return again([1, 2]) + '|' + again(new Set([4, 5])) + '|' + again(g()); }
export function unread(): string { let n = 0; for (const _ of [1, 2].values()) n++; return String(n); }
`, ['classes', 'lazy', 'nested', 'maps', 'explicit', 'generators', 'awaited', 'sized', 'delegated', 'kinds', 'unread']);
});

test('a class instance is an async iterable wherever one is expected', async t => {
  await compareAwaited(t, `
class Numbers { constructor(private n: number) {} async *[Symbol.asyncIterator](): AsyncGenerator<number> { for (let i = 0; i < this.n; i++) yield i; } }
async function sum(source: AsyncIterable<number>): Promise<number> { let t = 0; for await (const v of source) t += v; for await (const v of source) t += v * 100; return t; }
export async function methods(): Promise<string> { return String(await sum(new Numbers(4))); }
export async function generators(): Promise<string> { async function* g() { yield 1; yield 2; } return String(await sum(g())); }
class Counter { i = 0; async next(): Promise<IteratorResult<number>> { if (this.i < 3) return { value: this.i++, done: false }; return { value: undefined, done: true }; } [Symbol.asyncIterator]() { return this; } }
export async function own(): Promise<string> { const c = new Counter(); return String(await sum(c)) + c.i; }
class Pages { opened = 0; [Symbol.asyncIterator](): AsyncIterator<number> { this.opened++; let n = 0; return { next: async (): Promise<IteratorResult<number>> => { if (n < 3) return { value: n++, done: false }; return { value: undefined, done: true }; } }; } }
export async function factory(): Promise<string> { const p = new Pages(); const out = await sum(p); return out + ':' + p.opened; }
export async function delegated(): Promise<string> {
  async function* twice(source: AsyncIterable<number>) { yield* source; yield* source; }
  let out = '';
  for await (const v of twice(new Numbers(2))) out += v;
  return out;
}
export async function explicit(): Promise<string> {
  async function first(source: AsyncIterable<number>): Promise<string> { const it = source[Symbol.asyncIterator](); const a = await it.next(); const b = await it.next(); return '' + a.value + b.value; }
  return await first(new Numbers(3)) + await first(new Numbers(3));
}
`, ['methods', 'generators', 'own', 'factory', 'delegated', 'explicit']);
});
