// `??=`, `||=` and `&&=` as values, as memos of promises use them.
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

test('logical assignments of locals, module state and fields give the value kept', async t => {
  await compareAwaited(t, `
class Loader {
  cache: Promise<string> | undefined;
  calls = 0;
  load(): Promise<string> {
    return this.cache ??= this.fetch();
  }
  async fetch(): Promise<string> { this.calls++; return 'data' + this.calls; }
}
export async function fieldMemo(): Promise<string> {
  const l = new Loader();
  const a = l.load();
  const b = l.load();
  return (await a) + (await b) + String(a === b) + l.calls;
}
let pending: Promise<number> | undefined;
let calls = 0;
async function compute(): Promise<number> { calls++; return 4; }
export async function moduleLevel(): Promise<string> {
  const x = await (pending ??= compute());
  const y = await (pending ??= compute());
  return String(x + y) + calls;
}
let name: string | null = null;
let count = 0;
export function scalars(): string {
  const a = name ??= 'first';
  const b = name ??= 'second';
  const c = count ||= 5;
  const d = count &&= count + 1;
  const e = count ||= 100;
  return [a, b, c, d, e].join();
}
export async function closureMemo(): Promise<string> {
  let p: Promise<number> | undefined;
  let calls = 0;
  const compute = async () => { calls++; return 4; };
  const get = () => p ||= compute();
  return String((await get()) + (await get())) + calls;
}
export function locals(): string {
  let a: number | undefined;
  let s = '';
  let flag = true;
  const x = a ??= 3;
  const y = s ||= 'q';
  const z = flag &&= false;
  const w = (a ??= 10) + 1;
  return [x, y, z, w, a, s, flag].join();
}
export function maps(): string {
  const memo: Record<string, number> = {};
  const v = memo['a'] ??= 5;
  const u = memo['a'] ??= 6;
  return String(v) + u;
}
class Holder { items: number[] | undefined; value: string | undefined; }
export function fields(): string {
  const h = new Holder();
  const v = h.value ??= 'x';
  const items = h.items ??= [];
  items.push(1);
  (h.items ??= []).push(2);
  return v + h.items.join();
}
`, ['fieldMemo', 'moduleLevel', 'scalars', 'closureMemo', 'locals', 'maps', 'fields']);
});

test('logical assignments of dictionary entries run their key once and their value only to assign', async t => {
  await compareAwaited(t, `
class Cache {
  private entries: Record<string, Promise<string>> = {};
  private byKey = new Map<string, Promise<string>>();
  calls = 0;
  async fetch(k: string): Promise<string> { this.calls++; return k + this.calls; }
  get(k: string): Promise<string> { return this.entries[k] ??= this.fetch(k); }
  lookup(k: string): Promise<string> {
    let p = this.byKey.get(k);
    p ??= this.fetch(k);
    this.byKey.set(k, p);
    return p;
  }
}
export async function recordMemo(): Promise<string> {
  const c = new Cache();
  const a = c.get('a'); const b = c.get('a');
  return (await a) + (await b) + String(a === b) + (await c.lookup('x')) + (await c.lookup('x')) + c.calls;
}
const promises: Record<string, Promise<number>> = {};
async function compute(n: number): Promise<number> { return n * 2; }
export async function moduleDict(): Promise<string> {
  const a = await (promises['k'] ??= compute(1));
  const b = await (promises['k'] ??= compute(2));
  return String(a) + b;
}
export async function localDict(): Promise<string> {
  const memo: Record<string, Promise<number>> = {};
  const load = (k: string, n: number) => memo[k] ??= compute(n);
  return String(await load('a', 3)) + (await load('a', 4)) + (await load('b', 5));
}
export function numbers(): string {
  const counts: Record<string, number> = {};
  const a = counts['a'] ||= 2;
  const b = counts['a'] ||= 3;
  const arr: (string | undefined)[] = [undefined, 'y'];
  const c = arr[0] ??= 'z';
  return [a, b, c, arr.join()].join();
}
class Log { text = ''; put(s: string): string { this.text += s; return s; } }
export function order(): string {
  const log = new Log();
  const memo: Record<string, number> = {};
  const key = (k: string) => { log.put('k' + k); return k; };
  const value = (n: number) => { log.put('v' + n); return n; };
  const a = memo[key('a')] ||= value(0);
  const b = memo[key('a')] ||= value(2);
  const c = memo[key('a')] ||= value(3);
  return [a, b, c, log.text].join();
}
export function ands(): string {
  const flags: Record<string, string> = { on: 'x', off: '' };
  const x = flags['on'] &&= 'y';
  const y = flags['off'] &&= 'z';
  const z = flags['none'] &&= 'w';
  return [String(x), String(y), String(z), Object.keys(flags).join('+')].join();
}
export function localsAnd(): string {
  const list: (number | undefined)[] = [undefined, 1];
  let a = list[0];
  let b = list[1];
  const x = a &&= 5;
  const y = b &&= 5;
  return [String(x), String(y), String(a), String(b)].join();
}
export function thrown(): string {
  const memo: Record<string, number> = {};
  const fail = (): number => { throw new Error('no'); };
  let message = '';
  try { memo['a'] ??= fail(); } catch (e) { message = (e as Error).message; }
  const size = Object.keys(memo).length;
  const after = memo['a'] ??= 4;
  return message + size + after;
}
export function numberKeys(): string {
  const memo: Record<number, string> = {};
  const get = (n: number) => memo[n] ??= 'n' + n;
  return get(2) + get(2) + get(1) + Object.keys(memo).join();
}
`, ['recordMemo', 'moduleDict', 'localDict', 'numbers', 'order', 'ands', 'localsAnd', 'thrown', 'numberKeys']);
});
