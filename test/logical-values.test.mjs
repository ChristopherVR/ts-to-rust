// `(groups[key] ??= []).push(x)` and other logical assignments used as values, where the target
// is read without running code: the assignment runs as a statement, then the target is read
// (`settleLogical` in src/transpile.mjs,
// src/dict-logical.mjs, src/reads-back.mjs). Compared with Node.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

const GROUPS = `
class Bus {
  private handlers: Record<string, string[]> = {};
  on(e: string, h: string): void { (this.handlers[e] ||= []).push(h); }
  emit(e: string): string { return (this.handlers[e] ?? []).join(); }
}
export function bus(): string { const b = new Bus(); b.on('a', '1'); b.on('a', '2'); return b.emit('a') + b.emit('b'); }
export function grouped(): string {
  const inventory: Record<string, string[]> = {};
  const add = (category: string, item: string) => { (inventory[category] ??= []).push(item); };
  add('fruit', 'apple'); add('veg', 'leek'); add('fruit', 'fig');
  return JSON.stringify(inventory) + Object.keys(inventory).length;
}
let seen = '';
function item(x: string): string { seen += x; return x; }
export function branch(): string {
  const lists: Record<string, string[]> = {};
  const key = 'k';
  if (seen === '') (lists[key] ??= []).push(item('a'), item('b'));
  if (seen === '') (lists[key] ??= []).push(item('c'));
  const list = (lists[key] ||= ['z']);
  list.push('d');
  return lists[key]!.join() + seen;
}
export function scalar(): string {
  const counts: Record<string, number> = { b: 0 };
  const a = (counts['a'] ??= 5);
  const b = (counts['b'] ||= 7);
  let list: number[] | undefined;
  (list ??= []).push(1);
  (list ??= [2]).push(3);
  return [a, b, counts['a'], counts['b'], list.join()].join(' ');
}
`;

test('logical assignments used as values match Node', t => compareStrings(t, GROUPS, ['bus', 'grouped', 'branch', 'scalar']));

// The value replaces what the target's path goes through: JavaScript assigns the old place.
const MOVED = `
class Node { next: Node | undefined; v = 0; constructor(v: number) { this.v = v; } }
export function path(): string {
  let cur = new Node(1);
  const first = cur;
  const mk = (): Node => { const n = new Node(2); cur = n; return n; };
  const r = (cur.next ??= mk());
  return [r.v, first.next?.v ?? -1, cur.next?.v ?? 0].join();
}
class Table {
  rows: Record<string, number[]> = {};
  row(k: string): number[] { return (this.rows[k] ??= this.fresh()); }
  private fresh(): number[] { this.rows['made'] = [1]; return []; }
}
export function table(): string {
  const t = new Table();
  t.row('a').push(4);
  t.row('a').push(5);
  const counts: Record<string, number> = {};
  const made = (k: string): number => { return (counts[k] ||= k.length); };
  return JSON.stringify(t.rows) + made('abc') + made('abc');
}
`;

test('a value that changes the path of its target matches Node', t => compareStrings(t, MOVED, ['path', 'table']));

test('logical assignments whose target cannot be read back fail', t => rejects(t, [
  ['a typed array converts the value', 'export function f(): number { const u = new Uint8Array(1); const r = (u[0] ||= 300); return r; }', /unsupported binary operator|assignment requires/u],
  ['a returned element of a typed array', 'export function f(): number { const u = new Float32Array(1); return (u[0] ||= 0.1); }', /unsupported binary operator|assignment requires/u],
]));

// Memos of promises, and dictionary entries whose key runs code.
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

test('a logical assignment that is the first thing an expression evaluates runs first', t => matchesNode(t, `
const memo: Record<string, number> = {};
function f(k: string): string {
  if (k.length > 2) return String(memo[k] ||= 7);
  return String(memo[k] ??= k.length);
}
const groups: Record<string, string[]> = {};
for (const w of ['aa', 'b', 'cc']) (groups[w.length] ??= []).push(w);
const a = f('abc'), b = f('ab');
console.log(Math.max(1, memo['z'] ??= 5), a, b, groups);
function g(): void {
  const m: { v?: number } = {};
  console.log((m.v ??= 3) + 1, m.v);
  console.log(String(memo['q'] ||= 9) + '!');
  console.log(\`\${memo['r'] ??= 2}\`);
}
g();
export function done(): string { return 'ok'; }
`));

test('a logical assignment stays in place where something else is evaluated first', t => rejects(t, [
  ['the receiver of the call', `interface State { log: number[] }
const state: State = { log: [] };
const memo: Record<string, number> = {};
function reset(): number { state.log = [100]; return 7; }
export function f(): string { state.log.push(memo['k'] ??= reset()); return state.log.join(); }`, /unsupported binary operator/u],
]));
