// Functions that run later (async functions, promise and timer callbacks, generators) share the
// variables they capture, as in Node.js.
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('async functions and callbacks share the locals that change', async t => {
  await compareAwaited(t, `
export async function counters(): Promise<string> {
  let count = 0;
  const seen: number[] = [];
  await Promise.all([1, 2, 3].map(async i => { await Promise.resolve(); count++; seen.push(i); }));
  return count + ' ' + seen.join(',');
}
export async function order(): Promise<string> {
  let out = '';
  const p = Promise.resolve(1).then(v => { out += 'a' + v; });
  out += 'b';
  await p;
  return out;
}
export async function readsLaterWrites(): Promise<string> {
  let x = 1;
  const p = Promise.resolve().then(() => String(x));
  x = 2;
  let y = 3;
  y = 4;
  return (await p) + (await Promise.resolve().then(() => String(y)));
}
export async function workers(): Promise<string> {
  let log = '';
  let active = 0, peak = 0;
  const worker = async (id: number) => {
    active++; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 160 - id * 50));
    log += id; active--;
  };
  await Promise.all([1, 2, 3].map(worker));
  return log + ' ' + peak + ' ' + active;
}
export async function compound(): Promise<string> {
  let n = 0;
  const inc = async () => { n += await Promise.resolve(1); };
  await Promise.all([inc(), inc(), inc()]);
  return String(n);
}
async function change(n: number, s: string): Promise<string> {
  const p = Promise.resolve().then(() => { n++; s += '!'; });
  const before = n + s;
  await p;
  return before + n + s;
}
export async function parameters(): Promise<string> { return change(1, 'a'); }
export async function reassigned(): Promise<string> {
  let items: number[] = [];
  const add = async (n: number) => { await Promise.resolve(); items = [...items, n]; };
  await Promise.all([add(1), add(2)]);
  return items.join();
}
export async function values(): Promise<string> {
  let pending: Promise<number> | undefined;
  let tag: 'a' | 'b' = 'a';
  let count: number | null = null;
  let big = 1n;
  let found: number | undefined;
  await Promise.resolve().then(() => {
    pending = Promise.resolve(7); tag = 'b'; count = 2; big += 2n; found = 5;
  });
  const n = await pending;
  return n + ' ' + tag + ' ' + count + ' ' + big + ' ' + found;
}
export async function errors(): Promise<string> {
  let last: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    await Promise.reject(new Error('n' + attempt)).catch((e: Error) => { last = e; });
  }
  const got = last as Error | null;
  return got ? got.message : 'none';
}
export async function timers(): Promise<string> {
  let count = 0;
  await new Promise<void>(resolve => {
    let runs = 0;
    setTimeout(() => { runs++; count += runs; resolve(); }, 1);
  });
  queueMicrotask(() => { count += 10; });
  process.nextTick(() => { count += 100; });
  await new Promise(r => setTimeout(r, 2));
  return String(count);
}
export async function executor(): Promise<string> {
  let settled = false;
  let value = 0;
  const p = new Promise<number>(async resolve => { await null; value = 5; resolve(value); });
  p.then(() => { settled = true; });
  const v = await p;
  await null;
  return v + ' ' + settled + ' ' + value;
}
class Totals {
  total = 0;
  async add(xs: number[]): Promise<string> {
    let done = 0; let err = '';
    await Promise.all(xs.map(async x => { await null; this.total += x; done++; }));
    await Promise.reject(new Error('z')).catch(e => { err = String(e); });
    await Promise.resolve().finally(() => { done *= 2; });
    return this.total + ' ' + done + ' ' + err;
  }
}
export async function methods(): Promise<string> { return new Totals().add([1, 2]); }
`, ['counters', 'order', 'readsLaterWrites', 'workers', 'compound', 'parameters', 'reassigned', 'values', 'errors',
    'timers', 'executor', 'methods']);
});

test('functions that run later capture function values', async t => {
  await compareAwaited(t, `
export async function helpers(): Promise<string> {
  const double = (x: number) => x * 2;
  function label(n: number): string { return '<' + n + '>'; }
  let calls = 0;
  const counted = (x: number) => { calls++; return x + 1; };
  const a = await Promise.resolve(3).then(v => label(double(v)));
  const b = await Promise.all([1, 2].map(async v => { await null; return counted(double(v)); }));
  return a + ' ' + b.join() + ' ' + calls;
}
export function generators(): string {
  const double = (x: number) => x * 2;
  let n = 0;
  const next = () => ++n;
  function* g() { yield double(next()); yield double(next()); }
  return [...g()].join() + ':' + n;
}
async function retry(op: () => Promise<number>, times: number, log: (s: string) => void): Promise<number> {
  for (let i = 0; i < times; i++) {
    try { return await op(); } catch (e) { log('retry ' + i); }
  }
  return -1;
}
export async function retries(): Promise<string> {
  let attempts = 0;
  const messages: string[] = [];
  const r = await retry(async () => { attempts++; if (attempts < 3) throw new Error('no'); return attempts * 10; },
    5, s => messages.push(s));
  return r + ' ' + attempts + ' ' + messages.join();
}
function later(cb: () => void): Promise<void> { return Promise.resolve().then(() => cb()); }
export async function stored(): Promise<string> {
  let hits = 0;
  await later(() => { hits += 1; });
  const p = later(() => { hits *= 10; });
  hits += 5;
  await p;
  return String(hits);
}
export async function localAsync(): Promise<string> {
  const cache = new Map<string, number>();
  const pending = new Set<string>();
  let order = '';
  async function load(key: string): Promise<number> {
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    pending.add(key);
    await null;
    pending.delete(key);
    cache.set(key, key.length);
    order += key;
    return key.length;
  }
  const r = await Promise.all([load('a'), load('bb'), load('a')]);
  return r.join() + ' ' + cache.size + ' ' + pending.size + ' ' + order;
}
`, ['helpers', 'generators', 'retries', 'stored', 'localAsync']);
});

test('each iteration of a for loop has its own binding', async t => {
  await compareAwaited(t, `
export async function callbacks(): Promise<string> {
  const ps: Promise<string>[] = [];
  const fns: (() => number)[] = [];
  for (let i = 0; i < 6; i++) {
    ps.push(Promise.resolve().then(() => '' + i));
    fns.push(() => i);
    if (i === 1) { i++; continue; }
    const later = async () => { await null; return i * 100; };
    ps.push(later().then(v => '' + v));
    if (i === 4) break;
  }
  let out = (await Promise.all(ps)).join();
  for (const f of fns) out += f();
  return out;
}
export function generated(): string {
  const gens: Generator<number>[] = [];
  const fns: (() => number)[] = [];
  for (let i = 0; i < 6; i += 2) {
    gens.push((function* () { yield i; yield i; })());
    fns.push(() => i);
  }
  let out = '';
  for (const g of gens) for (const v of g) out += v;
  for (const f of fns) out += f();
  return out;
}
export async function changedInCallbacks(): Promise<string> {
  let n = 0;
  for (let i = 0; i < 3; i++) { void Promise.resolve(0).then(() => { n += i; }); i++; }
  await 0;
  let out = '';
  for (let i = 0; i < 4; i++) { setTimeout(() => { out += i; i += 10; }, 0); setTimeout(() => { out += ':' + i + ';'; }, 1); }
  await new Promise(r => setTimeout(r, 3));
  let late = 0;
  let text = '';
  setTimeout(() => { text += String(late); }, 0);
  late = 1;
  await new Promise(r => setTimeout(r, 2));
  return n + ' ' + out + ' ' + text;
}
export function changedInBody(): string {
  const fns: (() => number)[] = [];
  const gens: Generator<number>[] = [];
  for (let i = 0; i < 8; i++) {
    fns.push(() => i);
    gens.push((function* () { yield i; })());
    i += 1;
  }
  let out = '';
  for (const f of fns) out += f() + ';';
  for (const g of gens) for (const v of g) out += v;
  return out;
}
`, ['callbacks', 'generated', 'changedInCallbacks', 'changedInBody']);
});

// JavaScript passes an async call the very array, record or collection: a change on either side
// shows on the other.
test('async calls share the collections they are passed', async t => {
  await compareAwaited(t, `
async function fill(xs: number[]): Promise<void> { await Promise.resolve(); xs.push(1); }
export async function filled(): Promise<string> {
  const xs: number[] = [];
  await fill(xs);
  xs.push(2);
  return xs.join();
}
class Store {
  rows: number[] = [1, 2];
  async total(xs: number[]): Promise<number> { await Promise.resolve(); return xs.length; }
  async go(): Promise<string> { const p = this.total(this.rows); this.rows.push(3); return String(await p) + this.rows.join(); }
}
export async function fields(): Promise<string> { return await new Store().go(); }
async function record(m: Map<string, number>, k: string): Promise<void> { await null; m.set(k, (m.get(k) ?? 0) + 1); }
export async function counted(): Promise<string> {
  const counts = new Map<string, number>();
  await Promise.all(['a', 'b', 'a'].map(k => record(counts, k)));
  return counts.get('a') + ' ' + counts.get('b') + ' ' + counts.size;
}
async function push(log: string[], s: string): Promise<void> { log.push(s + '1'); await null; log.push(s + '2'); }
function relay(log: string[]): Promise<void> { return push(log, 'b'); }
export async function parameters(): Promise<string> {
  const log: string[] = [];
  const a = push(log, 'a');
  const b = relay(log);
  log.push('mid');
  await Promise.all([a, b]);
  return log.join();
}
async function load(): Promise<number[]> { return [1, 2]; }
export async function awaited(): Promise<string> {
  const p = load();
  const first = await p;
  first.push(3);
  const second = await p;
  return second.join();
}
`, ['filled', 'fields', 'counted', 'parameters', 'awaited']);
});

test('captured bytes and timer handles are shared', async t => {
  await compareAwaited(t, `
function size(data: Uint8Array): Promise<number> { return Promise.resolve().then(() => data.length + data[0]!); }
export async function parameter(): Promise<string> {
  const bytes = new Uint8Array([5, 6]);
  const p = size(bytes);
  bytes[0] = 9;
  return String(await p);
}
export async function iterated(): Promise<string> {
  const bytes = new Uint8Array([1, 2, 3]);
  function* g() { for (let i = 0; i < 3; i++) yield bytes[i]!; }
  let out = '';
  for (const v of g()) { out += v; bytes[2] = 7; }
  return out;
}
export async function handles(): Promise<string> {
  const id = setInterval(() => { clearInterval(id); }, 1);
  let n = 0;
  await new Promise<void>(resolve => { const t = setInterval(() => { if (++n === 3) { clearInterval(t); resolve(); } }, 1); });
  const once = setTimeout(() => { clearTimeout(once); n += 10; }, 1);
  await new Promise(r => setTimeout(r, 4));
  return 'ok' + n;
}
`, ['parameter', 'iterated', 'handles']);
});

test('bytes an async function shares with its caller are seen changed', async t => {
  await compareAwaited(t, `
async function first(data: Uint8Array): Promise<number> {
  await null;
  return data[0] ?? -1;
}
function passed(data: Uint8Array): Promise<number> { return first(data); }
export async function f(): Promise<string> {
  const data = new Uint8Array([7]);
  const p = passed(data);
  data[0] = 9;
  return String(await p);
}
`, ['f']);
});

test('changed union and dynamic locals are shared with the functions that capture them', async t => {
  await compareAwaited(t, `
export async function run(): Promise<string> {
  let result: string | number = 'none';
  const p = new Promise<void>(resolve => { setTimeout(() => { result = 5; resolve(); }, 1); });
  await p;
  return String(result) + typeof result;
}
export async function dynamic(): Promise<string> {
  let data: unknown = 1;
  const set = async () => { await Promise.resolve(); data = 'set'; };
  const read = async () => { await Promise.resolve(); await Promise.resolve(); return String(data); };
  const [, b] = await Promise.all([set(), read()]);
  return b + String(data);
}
export async function assignedAfter(): Promise<string> {
  let value: string | number = 1;
  const show = async () => { await Promise.resolve(); return String(value); };
  const p = show();
  value = 'two';
  return await p;
}
type Shape = { kind: 'a'; n: number } | { kind: 'b'; s: string };
export async function records(): Promise<string> {
  let current = null as Shape | null;
  const set = async (n: number) => { await Promise.resolve(); current = n > 0 ? { kind: 'a', n } : { kind: 'b', s: 'x' }; };
  await set(1);
  let out = current === null ? 'null' : current.kind === 'a' ? 'a' + current.n : 'b' + current.s;
  await set(-1);
  return out + (current === null ? 'null' : current.kind === 'a' ? 'a' + current.n : 'b' + current.s);
}
export async function optionalUnion(): Promise<string> {
  let value: number | string | undefined;
  const log: string[] = [];
  const show = () => { log.push(value === undefined ? 'u' : typeof value === 'number' ? 'n' + value : 's' + value); };
  setTimeout(() => { value = 3; show(); value = 'z'; }, 1);
  await new Promise<void>(resolve => setTimeout(resolve, 5));
  show();
  return log.join(',');
}
export async function sharedDynamic(): Promise<string> {
  let data: unknown = { items: [1, 2] };
  const holder = data;
  const change = async () => { await Promise.resolve(); if (data && typeof data === 'object') (data as Record<string, unknown>)['extra'] = 5; data = [3]; };
  await change();
  return String(JSON.stringify(holder)) + String(JSON.stringify(data));
}
export async function narrowedUnion(): Promise<string> {
  let value = 'abc' as string | number;
  const bump = async () => { await Promise.resolve(); value = typeof value === 'string' ? value.length : value + 1; };
  let out = '';
  if (typeof value === 'string') out += value.toUpperCase() + value.length;
  await bump();
  if (typeof value === 'number') out += value * 2;
  await bump();
  const copy = value as string | number;
  if (typeof copy === 'number') out += copy.toFixed(1);
  return out;
}
export async function dynNarrow(): Promise<string> {
  let data = 'abc' as unknown;
  const set = async (v: unknown) => { await Promise.resolve(); data = v; };
  let out = '';
  if (typeof data === 'string') out += data.length;
  await set(42);
  if (typeof data === 'number') out += data + 1;
  await set({ a: 1 });
  if (data && typeof data === 'object' && 'a' in data) out += String(data.a);
  await set([1, 2]);
  if (Array.isArray(data)) out += data.length + data.join('-');
  await set(null);
  out += data === null ? 'null' : 'other';
  await set(undefined);
  return out + String(data ?? 'none');
}
export async function reassigned(): Promise<string> {
  let list: number[] = [];
  const add = async () => { await Promise.resolve(); list = [...list, list.length]; };
  await add();
  await add();
  return list.join(',') + list.length;
}
export function syncClosures(): string {
  let v: string | number = 1;
  let d: unknown = 0;
  const set = () => { v = 'two'; d = { x: 1 }; };
  const before = String(v) + String(d);
  set();
  const u = v as string | number;
  return before + String(u) + (typeof u === 'string' ? u.length : u) + JSON.stringify(d);
}
`, ['run', 'dynamic', 'assignedAfter', 'records', 'optionalUnion', 'sharedDynamic', 'narrowedUnion', 'dynNarrow', 'reassigned', 'syncClosures']);
});

test('captures that cannot be shared still fail', async t => {
  await rejects(t, [
    ['a union local holding an array', `
export async function run(): Promise<string> {
  let x: number[] | string = [1];
  await Promise.resolve().then(() => { x = 'b'; });
  return String(x);
}`, /changes it cannot hold this collection|cannot capture x/u],
  ]);
});

test('async callbacks share the objects they change in place', t => matchesNode(t, `
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
export async function run(): Promise<string> {
  const results: Record<string, unknown> = {};
  const counts: Record<string, number> = {};
  const seen = new Map<string, number>();
  const stats = { done: 0, names: [] as string[] };
  let total = 0;
  const names = ['b', 'a', 'c'];
  const before = Object.keys(results).length;
  await Promise.all(names.map(async (name, i) => {
    await sleep(60 * (3 - i));
    results[name] = i;
    counts[name] = (counts[name] ?? 0) + i;
    seen.set(name, i);
    stats.done++;
    stats.names.push(name);
    total += i;
  }));
  console.log(results, counts, seen);
  return [before, stats.done, stats.names.join(), total, Object.keys(results).join(), counts['c'] ?? -1].join(' ');
}
`));
