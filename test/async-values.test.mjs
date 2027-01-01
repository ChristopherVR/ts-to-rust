// Values async functions return (`return c ? null : { a: 1, b: null }`) and promises of
// `T | void` (`load().catch(() => {})`) whose value is read or stored.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';
import { matchesNode, workspace } from './support/host.mjs';

function rejected(t, source, message) {
  const space = workspace(t);
  space.write('entry.ts', source);
  const { status, stderr } = space.compile();
  assert.equal(status, 1, source);
  assert.match(stderr, message, source);
}

const RECORDS = `
interface R { a: number; b: string | null }
interface O { a: number; b?: string | null; c?: number }
const show = (r: R | null | undefined) => r === undefined ? 'U' : r === null ? 'N' : r.a + ':' + String(r.b) + ';';
const showO = (r: O | null) => r === null ? 'N' : r.a + ':' + String(r.b) + String(r.c) + ';';
async function num(n: number): Promise<number> { return n; }
async function make(): Promise<R> { return { a: 3, b: null }; }
async function maybe(c: boolean): Promise<R | null> { if (c) return null; return { a: 2, b: null }; }
`;
// Each takes a number and is called with 0, 1 and 2.
const bodies = {
  plain: ['R | null', `return n ? null : { a: 1, b: null };`],
  flipped: ['R | null', `return n ? { a: 1, b: 'x' } : null;`],
  nested: ['R | null', `return n === 0 ? null : n === 1 ? { a: 1, b: null } : { a: 2, b: 'q' };`],
  inner: ['R | null', `return n > 0 ? (n === 1 ? { a: 1, b: null } : null) : ({ a: 2, b: 'q' });`],
  undef: ['R | undefined', `return n ? undefined : { a: 1, b: null };`],
  both: ['R | null | undefined', `return n === 0 ? undefined : n === 1 ? null : { a: 1, b: null };`],
  awaitedField: ['R | null', `return n ? null : { a: await num(4), b: null };`],
  awaitedArm: ['R | null', `return n ? await maybe(n === 1) : { a: 1, b: null };`],
  awaitedRecord: ['R | null', `return n ? null : await make();`],
  awaitedTest: ['R | null', `return (await num(n)) ? null : { a: 1, b: null };`],
  promiseArm: ['R | null', `return n === 0 ? maybe(false) : n === 1 ? { a: 1, b: null } : Promise.resolve(null);`],
  fallback: ['R | null', `const r = await maybe(n > 0); return r ?? { a: 1, b: null };`],
  statement: ['R', `return { a: n, b: null };`],
};

test('a conditional an async function returns holds the fields its result type declares', async t => {
  await matchesNode(t, RECORDS + Object.entries(bodies).map(([name, [type, body]]) => `
async function ${name}Of(n: number): Promise<${type}> { ${body} }
export async function ${name}(): Promise<string> { return show(await ${name}Of(0)) + show(await ${name}Of(1)) + show(await ${name}Of(2)); }
`).join('') + `
const arrowOf = async (c: boolean): Promise<R | null> => c ? null : ({ a: 1, b: null });
export async function arrow(): Promise<string> {
  const local = async (c: boolean): Promise<R | null> => (c ? null : { a: 2, b: null });
  return show(await arrowOf(true)) + show(await arrowOf(false)) + show(await local(true)) + show(await local(false));
}
class M { async get(c: boolean): Promise<R | null> { return c ? null : { a: 1, b: null }; } }
export async function method(): Promise<string> { const m = new M(); return show(await m.get(true)) + show(await m.get(false)); }
async function optionalOf(n: number): Promise<O | null> { return n === 0 ? null : n === 1 ? { a: 1, b: null } : { a: 1, c: 4 }; }
export async function optional(): Promise<string> { return showO(await optionalOf(0)) + showO(await optionalOf(1)) + showO(await optionalOf(2)); }
export async function callback(): Promise<string> {
  return show(await num(1).then((v): R | null => v ? { a: v, b: null } : null))
    + show(await num(1).then(async (v): Promise<R | null> => v ? { a: v, b: null } : null));
}
async function listOf(c: boolean): Promise<R[] | null> { return c ? null : [{ a: 1, b: null }, { a: 2, b: 'x' }]; }
export async function list(): Promise<string> { const x = await listOf(false); return (await listOf(true) ? 'A' : 'N') + (x ? x.map(r => show(r)).join() : ''); }
function syncOf(c: boolean): R | null { return c ? null : { a: 1, b: null }; }
export function sync(): string { return show(syncOf(true)) + show(syncOf(false)); }
// The record of an arm that names one is that object.
async function pick(c: boolean, r: R): Promise<R | null> { return c ? r : { a: 1, b: null }; }
export async function shared(): Promise<string> { const r: R = { a: 5, b: 'k' }; const x = await pick(true, r); if (x) x.a++; return show(x) + r.a + String(x === r); }
// A promise arm is adopted, a value arm is not.
export async function order(): Promise<string> {
  const log: string[] = [];
  let chain = Promise.resolve();
  for (let i = 0; i < 10; i++) chain = chain.then(() => { log.push(String(i)); });
  for (const n of [0, 1, 2]) promiseArmOf(n).then(v => { log.push('p' + show(v)); });
  await chain;
  return log.join();
}
`);
});

test('a null field stays null in a dynamic value', async t => {
  await matchesNode(t, `
interface R { a: number; b: string | null }
const text = (v: unknown) => JSON.stringify(v) ?? 'undefined';
function make(c: boolean): R | null { return c ? null : { a: 1, b: null }; }
export function record(): string { return text(make(true)) + text(make(false)); }
`);
});

const LOADS = `
const str = (r: number | void): string => r === undefined ? 'U' : 'v' + String(r);
async function load(f: boolean): Promise<number> { if (f) throw new Error('no'); return 7; }
async function none(): Promise<void> {}
`;

test('the value of a promise of T | void', async t => {
  await matchesNode(t, LOADS + `
interface Rec { n: number; s: string | null }
async function rec(f: boolean): Promise<Rec> { if (f) throw new Error('no'); return { n: 1, s: null }; }
async function nullable(k: number): Promise<string | null> { if (k === 0) throw new Error('no'); return k === 1 ? null : 'str'; }
async function mixed(k: number): Promise<string | number | null> { if (k === 0) throw new Error('no'); return k === 1 ? null : k === 2 ? 'str' : 3; }
async function undef(k: number): Promise<string | undefined> { if (k === 0) throw new Error('no'); return k === 1 ? undefined : 'str'; }
const REFUSED = 'http://127.0.0.1:49151/';
export async function read(): Promise<string> { let o = ''; for (const f of [true, false]) { const r = await load(f).catch(() => {}); if (r) o += r + 1; else o += 'none'; } return o; }
export async function fetched(): Promise<string> { const r = await fetch(REFUSED).catch(() => {}); if (r) return String(r.status); return 'none'; }
export async function stored(): Promise<string> { const p = fetch(REFUSED).catch(() => {}); const q = load(false).catch(() => {}); return String(await p === undefined) + str(await q) + str(await q); }
export async function narrowed(): Promise<string> {
  let o = '';
  for (const f of [true, false]) {
    const r = await load(f).catch(() => {});
    if (r === undefined) o += 'u' + String(r); else o += r * 2;
    o += typeof r + String(r ?? 9) + (r ? 't' : 'f') + String(!r) + \`\${r}\`;
  }
  return o;
}
export async function records(): Promise<string> { let o = ''; for (const f of [true, false]) { const r = await rec(f).catch(() => {}); if (!r) { o += 'missing'; continue; } r.n++; o += r.n + String(r.s); } return o; }
// null is not undefined.
export async function empties(): Promise<string> {
  let o = '';
  for (const k of [0, 1, 2]) {
    const r = await nullable(k).catch(() => {}); o += r === undefined ? 'U' : r === null ? 'N' : r;
    const q = await undef(k).catch(() => null); o += q === undefined ? 'U' : q === null ? 'N' : q;
    const s = await undef(k).catch(() => nullable(1)); o += s === undefined ? 'U' : s === null ? 'N' : s;
  }
  for (const k of [0, 1, 2, 3]) { const r = await mixed(k).catch(() => {}); o += r === undefined ? 'U' : r === null ? 'N' : String(r); }
  return o;
}
export async function bodies(): Promise<string> {
  const log: string[] = [];
  const a = await load(true).catch(e => { log.push(String(e)); });
  const b = await load(true).catch(e => { if (log.length > 5) return 3; });
  const c = await load(true).catch(e => { if (log.length === 1) return 3; return; });
  const d = await load(false).then(v => { if (v > 9) return v; });
  const e = await load(true).then(v => v * 2, () => {});
  const f = await load(true).catch(() => void log.push('x'));
  return [a, b, c, d, e, f].map(x => str(x)).join() + log.join();
}
export async function rethrown(): Promise<string> {
  try { return str(await load(true).catch(e => { if (e instanceof Error) throw new TypeError('t' + e.message); })); } catch (e) { return String(e); }
}
function ignore(): void {}
const noop = () => {};
class Log { n = 0; hit(): void { this.n++; } async later(): Promise<void> { this.n++; } }
export async function handlers(): Promise<string> {
  const log = new Log();
  return str(await load(true).catch(ignore)) + str(await load(false).catch(noop)) + str(await load(true).catch(() => log.hit()))
    + str(await load(true).catch(() => log.later())) + str(await load(true).catch(() => none())) + str(await load(true).catch(async () => {})) + log.n;
}
export async function combined(): Promise<string> {
  const all = await Promise.all([load(true).catch(() => {}), load(false).catch(() => {})]);
  const settled = await Promise.allSettled([true, false].map(f => load(f).catch(() => {})));
  return all.map(x => str(x)).join() + settled.map(x => x.status === 'fulfilled' ? str(x.value) : 'rejected').join();
}
async function use(p: Promise<number | void>): Promise<string> { return str(await p); }
async function declared(f: boolean): Promise<number | void> { try { return await load(f); } catch {} }
function inferred(f: boolean) { return load(f).catch(() => {}); }
class Holder { p: Promise<number | void>; constructor(f: boolean) { this.p = load(f).catch(() => {}); } }
export async function passed(): Promise<string> {
  const waiting = new Map<string, Promise<number | void>>([['a', load(false).catch(() => {})]]);
  const held = waiting.get('a');
  return await use(load(true).catch(() => {})) + str(await declared(true)) + str(await declared(false)) + str(await inferred(true)) + str(await inferred(false))
    + str(await new Holder(true).p) + str(await new Holder(false).p) + (held ? str(await held) : 'none');
}
function half(c: boolean): number | void { if (c) return 4; }
export function sync(): string { const x = half(false); return str(half(true)) + str(x) + typeof x; }
export async function voids(): Promise<string> { return str(await none().catch(() => 5)); }
`);
});

test('the jobs of promises of T | void', async t => {
  await matchesNode(t, LOADS + `
export async function order(): Promise<string> {
  const log: string[] = [];
  let chain = Promise.resolve();
  for (let i = 0; i < 14; i++) chain = chain.then(() => { log.push(String(i)); });
  load(true).catch(() => {}).then(v => { log.push('a' + str(v)); });
  load(true).catch(async () => {}).then(v => { log.push('b' + str(v)); });
  load(false).catch(async () => {}).then(v => { log.push('c' + str(v)); });
  load(true).catch(() => none()).then(v => { log.push('d' + str(v)); });
  load(false).catch(() => none()).then(v => { log.push('e' + str(v)); });
  none().catch(() => 5).then(v => { log.push('f' + str(v)); });
  load(false).then(v => { if (v > 9) return v; }).then(v => { log.push('g' + str(v)); });
  load(true).catch(() => {}).finally(() => { log.push('h'); }).then(v => { log.push('i' + str(v)); });
  const r = await load(true).catch(async () => {});
  log.push('j' + str(r));
  await chain;
  return log.join();
}
`);
});

// A function typed `() => void` may return anything.
test('a value typed void that may be something else fails at conversion', t => {
  const unknown = /a value typed void that may not be undefined/u;
  const f = (body, call = 'cb()') => LOADS + `
async function run(cb: () => void): Promise<string> { ${body.replaceAll('CALL', call)} }
export async function f(): Promise<string> { return await run(() => 5); }`;
  rejected(t, f('return String(await load(true).catch(() => CALL));'), unknown);
  rejected(t, f('return String(await load(true).catch(async () => CALL));'), unknown);
  rejected(t, f(`return String(await load(false).then(() => CALL).catch(() => 'x'));`), unknown);
  rejected(t, f('const r: number | void = CALL; return String(r);'), unknown);
  rejected(t, f('const r: { x: number | void } = { x: CALL }; return String(r.x);'), unknown);
  rejected(t, f('const r = await new Promise<number | void>(resolve => { resolve(CALL); }); return String(r);'), unknown);
  rejected(t, LOADS + `
async function later(p: Promise<void>): Promise<string> { return String(await p.catch(() => 3)); }
export async function f(): Promise<string> { return await later(none()); }`, unknown);
  rejected(t, LOADS + `
interface I { m(): void }
class A implements I { m() { return 5; } }
export async function f(): Promise<string> { const a: I = new A(); return String(await load(true).catch(() => a.m())); }`, unknown);
  // An optional call, whose result may be anything too, has no value to read.
  rejected(t, LOADS + `
async function run(cb?: () => void): Promise<string> { return String(await load(true).catch(() => cb?.())); }
export async function f(): Promise<string> { return await run(() => 5); }`, /unsupported optional chain result/u);
});

// A dynamic value is data, so awaiting one gives it after a job; a body typed to return
// `unknown` returns `undefined` where control reaches its end.
test('awaiting a dynamic value matches Node', async t => {
  await compareAwaited(t, `
function parse(s: string): unknown { return JSON.parse(s); }
async function kind(x: unknown): Promise<string> { const v = await x; return typeof v + JSON.stringify(v); }
export async function given(): Promise<string> {
  let out = '';
  Promise.resolve().then(() => { out += '1'; }).then(() => { out += '2'; }).then(() => { out += '3'; });
  out += await kind(1);
  out += await kind('s') + await kind(true) + await kind({ a: [1] }) + await kind(parse('null'));
  return out;
}
export async function values(): Promise<string> {
  let out = '';
  Promise.resolve().then(() => { out += '1'; }).then(() => { out += '2'; }).then(() => { out += '3'; });
  const a: unknown = await parse('[1,2]');
  out += 'a' + JSON.stringify(a);
  const b: unknown = await parse('{"then":1}');
  out += 'b' + JSON.stringify(b);
  const c: unknown = 5;
  await c;
  out += 'c' + String(await c);
  return out;
}
async function measure(task: () => unknown): Promise<string> {
  const r = await task();
  return 'done:' + String(r);
}
export async function tasks(): Promise<string> {
  let log = '';
  const b = await measure(() => { log += 'y'; });
  const c = await measure(() => 4);
  return b + c + log;
}
`, ['given', 'values', 'tasks']);
});

// An object no code of the program changes may be copied into the promise; the others are shared.
const GIVEN = {
  'options and fields of a caller': `
interface Limits { max: number; names?: readonly string[] }
interface Opts { level?: number; choices?: Record<string, string>; limits: Limits }
interface Ctx { limits: Limits; n: number; opts: Opts; live: { count: number } }
async function merge(o: Opts, l: Limits, live: { count: number }): Promise<string> { await null; return [o.level ?? 0, o.choices?.['a'] ?? '-', o.limits.max, l.max, l.names?.join('+') ?? '', live.count].join(); }
function run(o: Opts, c: Ctx): Promise<string> { return merge(o, c.limits, c.live); }
export async function main(): Promise<string> {
  const o: Opts = { level: 2, choices: { a: 'x' }, limits: { max: 4 } };
  const c: Ctx = { limits: { max: 7, names: ['p', 'q'] }, n: 1, opts: o, live: { count: 1 } };
  const p = run(o, c);
  o.choices!['a'] = 'y';
  c.limits = { max: 100 };
  c.live.count = 5;
  const q = run({ limits: c.limits }, c);
  return (await p) + ';' + (await q);
}
`,
  'changed fields and lists': `
interface O { level?: number; deep: { n: number; tags: string[] } }
async function f(o: O): Promise<string> { await null; return \`\${o.level}|\${o.deep.n}|\${o.deep.tags.join()}\`; }
function run(o: O): Promise<string> { return f(o); }
export async function main(): Promise<string> { const o: O = { level: 1, deep: { n: 1, tags: ['a'] } }; const p = run(o); Object.assign(o, { level: 2 }); o.deep.n++; o.deep.tags.push('b'); return p; }
`,
  'objects of a field': `
interface In { n: number } interface O { deep: In; list: readonly In[] }
async function f(o: O, i: In): Promise<string> { await null; return \`\${o.deep.n}|\${o.list[0]!.n}|\${i.n}|\${o.deep === i}\`; }
function run(o: O): Promise<string> { return f(o, o.deep); }
function bump(i: In): void { i.n += 10; }
export async function main(): Promise<string> { const i: In = { n: 1 }; const o: O = { deep: i, list: [i] }; const p = run(o); bump(i); o.deep = { n: 50 }; return p; }
`,
  'a field the caller sets again': `
interface O { level?: number; m?: Map<string, number> }
async function f(o: O, a: readonly O[]): Promise<string> { await null; return \`\${o.level ?? 'none'}|\${o.m?.get('k')}|\${a.length}\`; }
class H { opts: O = { level: 1 }; all: O[] = []; run(o: O): Promise<string> { this.opts = o; return f(this.opts, this.all); } }
export async function main(): Promise<string> { const h = new H(); const o: O = { level: 3, m: new Map() }; const p = h.run(o); delete o.level; o.m!.set('k', 4); h.all.push(o); h.opts = {}; return p; }
`,
  'a union of objects': `
type V = { kind: 'a'; xs: number[] } | { kind: 'b'; s: string };
async function f(v: V): Promise<string> { await null; return v.kind === 'a' ? v.xs.join() : v.s; }
function run(v: V): Promise<string> { return f(v); }
export async function main(): Promise<string> { const v: V = { kind: 'a', xs: [1] }; const p = run(v); v.xs.push(2); const q = run({ kind: 'b', s: 'z' }); return await p + await q; }
`,
};
for (const [label, source] of Object.entries(GIVEN)) {
  test(`parameters and fields given to an async call: ${label}`, t => compareAwaited(t, source, ['main']));
}
