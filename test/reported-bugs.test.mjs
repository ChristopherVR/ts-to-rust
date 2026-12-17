// Programs earlier work found converting to code that differed from Node, failing inside the
// compiler, or failing at conversion although they are valid: compared with Node, or rejected
// with a message that says why.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('a conditional of an Error and null is an optional Error, and a thrown or reason one keeps the null', async t => {
  await compareStrings(t, `
class Holder { err: Error | null = null; flag = 0; }
function check(h: Holder, err: Error | null): void {
  if (err !== null) { h.err = err; h.flag = 1; }
}
function sink(e: Error | null): string { return e === null ? 'null' : e.message; }
function optional(e?: Error): string { return e === undefined ? 'undefined' : e.message; }
function destroy(error?: Error): string {
  const h = new Holder();
  check(h, error === undefined ? null : error);
  const held = h.err;
  const r = error === undefined ? null : error;
  const s: Error | undefined = error !== undefined ? error : undefined;
  let out = String(h.flag) + ':' + (held === null ? 'none' : held.message) + '/' + sink(error === undefined ? null : error)
    + '/' + (r === null ? 'none' : r.message) + '/' + optional(s);
  try { throw error === undefined ? null : error; } catch (e) { out += '/' + String(e); }
  try { throw error !== undefined ? error : 'text'; } catch (e) { out += '/' + String(e); }
  const wrapped = new Error('wrap', { cause: error === undefined ? null : error });
  return out + '/' + String(wrapped.cause);
}
export function errorOrNull(): string { return destroy() + ' ' + destroy(new Error('boom')); }
`, ['errorOrNull']);
});

test('String of a conditional array or undefined, and of a number array', async t => {
  await compareStrings(t, `
function show(c: boolean): string {
  const names = ['a', 'b'];
  const nums = [1, 2.5, -3];
  const once = [7, 8];
  let out = String(c ? names : undefined) + '|' + String(c ? nums : undefined) + '|' + \`\${!c ? nums : null}\`;
  const l: number[] | undefined = c ? nums : undefined;
  out += '|' + String(l) + '|' + String(c ? once : undefined) + '|' + String(nums);
  return out + '|' + names.length + nums.join('+');
}
export function conditionalArrays(): string { return show(true) + ' ' + show(false); }
`, ['conditionalArrays']);
});

test('an array of class values passed to console.log prints them as Node does', async t => {
  await matchesNode(t, `
class Animal { constructor(public name: string) {} }
class Dog extends Animal {}
class Cat { lives = 9; }
type Ctor = new (name: string) => Animal;
function kennel(suffix: string): Ctor {
  return class extends Animal { speak(): string { return this.name + suffix; } };
}
export function classValues(): string {
  console.log([kennel('!'), Dog]);
  const k = kennel('?');
  console.log([k, Dog], [Dog]);
  console.log([Dog, Cat]);
  return '';
}
`);
});

test('keys(), values() and entries() of typed arrays spread, convert and iterate', async t => {
  await compareStrings(t, `
export function typedIterators(): string {
  const ta = new Uint8Array([5, 6, 7]);
  const fl = new Float64Array([1.5, -2]);
  const big = new BigInt64Array([3n, -4n]);
  let out = String([...ta.keys()]) + '|' + String(Array.from(fl.keys())) + '|' + String([...fl.values()]);
  let s = 0;
  for (const i of ta.keys()) s += i;
  for (const v of fl.values()) s += v;
  out += '|' + s + '|' + String([...big.keys()]) + '|' + String([...big.values()]);
  for (const [i, v] of ta.entries()) out += ';' + i + '=' + v;
  for (const [i, v] of big.entries()) out += ';' + i + '=' + v;
  out += '|' + [...fl.entries()].map(([i, v]) => i + ':' + v).join(',');
  const it = ta.keys();
  return out + '|' + String(it.next().value) + String(it.next().value);
}
`, ['typedIterators']);
});

test('a generic class extending Promise holds arrays', async t => {
  await compareAwaited(t, `
class Task<T> extends Promise<T> {}
const table = [7, 8];
function later(a: number[]): Task<number[]> {
  return new Task<number[]>((resolve) => { resolve(a); });
}
function run(r: (v: number[]) => void): void { r([1]); }
export async function arrayTasks(): Promise<string> {
  const t = new Task<number[]>((resolve) => resolve([1, 2]));
  const u = new Task<string[]>(resolve => { setTimeout(() => resolve(['x', 'y']), 0); });
  const w = new Task<number[]>(resolve => resolve(table));
  const v = await t;
  const s = await u.then(xs => xs.join('+'));
  return [v.join(','), s, (await w).length, String(t instanceof Task), (await later([5])).join()].join('|');
}
export async function changedAfterResolve(): Promise<string> {
  const a = [1, 2];
  const t = new Task<number[]>((resolve) => { resolve(a); });
  a.push(3);
  const passed = new Task<number[]>((resolve) => run(resolve));
  return String((await t).length) + String((await passed).length);
}
`, ['arrayTasks', 'changedAfterResolve']);
});

test('typeof of a class expression bound to a constant names its type', async t => {
  await compareStrings(t, `
const Named = class Foo { x = 1; static tag = 't'; };
function count<T>(items: T[]): number { return items.length; }
function make<T>(c: new () => T): T { return new c(); }
export function classExpressionType(): string {
  const list: Array<typeof Named> = [Named];
  const made = make(Named);
  return [count<typeof Named>(list), new Named().x, made.x, Named.name, list[0] === Named, Named.tag].join(',');
}
`, ['classExpressionType']);
});

test('a method passed as a value to a program function, its object made once where it is passed', async t => {
  await compareStrings(t, `
class Greeter { constructor(readonly tag: string) {} greet(n: string): string { return 'hi ' + n; } }
function report(cmp: (a: string, b: string) => number): string { return ['b', 'a', 'C', 'ä'].sort(cmp).join(','); }
function fmt(f: (n: number) => string): string { return f(1234.5); }
function call(f: (s: string) => string): string { return f('x'); }
function mk(k: number): (a: string, b: string) => number { return (a, b) => (a < b ? -1 : 1) * k; }
let made = 0;
function greeter(): Greeter { made++; return new Greeter('t'); }
export function methodValues(): string {
  const l = made > 3 ? 'en' : 'de';
  const nl: 'en-US' | 'de-DE' = made > 3 ? 'en-US' : 'de-DE';
  return [report(new Intl.Collator(l).compare), report(new Intl.Collator(l, { sensitivity: 'base' }).compare),
    fmt(new Intl.NumberFormat(nl).format), call(greeter().greet), call(greeter().greet), String(made), report(mk(-1))].join('|');
}
`, ['methodValues']);
});

test('Atomics.isLockFree in a program with no typed array views', async t => {
  await compareStrings(t, `
export function lockFree(): string {
  const sizes = [1, 2, 3, 4, 8, 16, 4.5, -0, NaN];
  return sizes.map(n => String(Atomics.isLockFree(n))).join(',') + '|' + String(Atomics.isLockFree(4));
}
`, ['lockFree']);
});

test('=== and !== of names of functions the program declares', async t => {
  await compareStrings(t, `
function f(x: number): number { return x + 1; }
function g(x: number): number { return x + 2; }
const k = (x: number) => x * 2;
export function functionIdentity(): string {
  const a = (x: number) => x;
  return [f === g, f !== g, f === f, k === k, a === a, k !== a].map(String).join(',');
}
`, ['functionIdentity']);
});

test('forEach over a local array or a parameter its callback changes', async t => {
  await matchesNode(t, `
function bump(xs: number[]): void { xs.forEach((x, i) => { xs[i] = x * 2; }); }
function grow(xs: string[]): void { xs.forEach((x, i) => { if (i < 3) xs.push(x + '!'); xs[i] = x.toUpperCase(); }); }
export function main(): string {
  const xs = [1, 2, 3];
  xs.forEach((x, i) => { xs[i] = x + 1; });
  bump(xs);
  const ys = [4, 5, 6, 7];
  const seen: number[] = [];
  ys.forEach(y => { seen.push(y); if (y === 4) ys.pop(); });
  const zs = ['a', 'b'];
  grow(zs);
  const ws = [1];
  ws.forEach(w => { ws.push(w); });
  return xs.join(',') + '|' + ys.join(',') + '|' + seen.join(',') + '|' + zs.join(',') + '|' + ws.join(',');
}
`);
});

test('what stays unsupported fails at conversion with a reason', async t => {
  await rejects(t, [
    ['an array of arrays chosen into an optional and changed afterwards', `
export function f(): string {
  const grid = [[1, 2], [3]];
  const r = String(grid.length > 1 ? grid : undefined);
  grid[0]!.push(9);
  return r + String(grid);
}`, /an array stored in a value cannot be used afterwards/u],
    ['an instance and a class in one array', `
class Dog { name = 'rex'; }
function kennel() { return new Dog(); }
export function f(): string { console.log([kennel(), Dog]); return ''; }`, /a union of a class value and other values is unsupported/u],
    ['a write of an Error\'s message, which a copy of it would not see', `
export function f(): string {
  const a = new Error('x');
  const b = a;
  b.message = 'y';
  return a.message;
}`, /writing an Error's message is unsupported/u],
    ['map whose callback changes the array it maps', `
export function f(): string {
  const xs = [1, 2, 3];
  return xs.map((x, i) => { xs[i] = 0; return x; }).join(',');
}`, /an array cannot change while for...of iterates it/u],
    ['forEach whose callback changes an array of arrays it iterates', `
export function f(): string {
  const xs = [[1], [2]];
  xs.forEach((x, i) => { xs[i] = [0]; });
  return String(xs.length);
}`, /an array cannot change while for...of iterates it/u],
    ['comparing a function value chosen at run time', `
function f(x: number): number { return x + 1; }
function g(x: number): number { return x + 2; }
export function h(): string {
  const chosen = Date.now() > 0 ? f : g;
  return String(chosen === f);
}`, /comparing function values is unsupported, other than two names/u],
  ]);
});

test('instanceof Error of an optional Error is false when it is missing', async t => {
  await compareStrings(t, `
function pick(n: number): Error | undefined {
  return n === 0 ? undefined : n === 1 ? new TypeError('t') : new Error('m');
}
function nul(n: number): Error | null { return n === 0 ? null : new RangeError('x'); }
export function optionalInstanceof(): string {
  const out: string[] = [];
  for (let n = 0; n < 3; n++) {
    const e = pick(n);
    const f = nul(n);
    out.push(String(e instanceof Error) + String(e instanceof TypeError) + String(f instanceof Error) + String(f instanceof RangeError));
  }
  return out.join(' ');
}
`, ['optionalInstanceof']);
});

test('isDeepStrictEqual of an invalid Date with itself is true, as Node.js checks identity first', async t => {
  await matchesNode(t, `import { isDeepStrictEqual } from 'node:util';
export function plain(): string {
  const d = new Date(NaN);
  return [isDeepStrictEqual(d, d), isDeepStrictEqual([d], [d]), isDeepStrictEqual(d, new Date(NaN))].join();
}
`);
  // A program comparing objects that refer to themselves takes the memo path.
  await matchesNode(t, `import { isDeepStrictEqual } from 'node:util';
class N { next: N | null = null; when = new Date(NaN); }
export function memo(): string {
  const d = new Date(NaN);
  const a = new N(); a.next = a;
  return [isDeepStrictEqual(a, a), isDeepStrictEqual(d, d), isDeepStrictEqual([d], [d]), isDeepStrictEqual(d, new Date(NaN))].join();
}
`);
});

test('a named function passed to then, catch or finally, and function expressions called where they are written', async t => {
  await matchesNode(t, `function show(v: number): string { return 'v' + v; }
async function later(v: string): Promise<string> { await null; return v + '!'; }
function reason(e: Error): string { return 'caught ' + e.message; }
function done(): void { console.log('done'); }
const twice = (v: number) => v * 2;
export async function thens(): Promise<string> {
  const s = await Promise.resolve(2).then(show).then(later);
  const c = await Promise.reject(new Error('no')).catch(reason);
  const f = await Promise.resolve(3).then(twice).finally(done);
  return s + c + f;
}
export function sync(): string { const r = (() => { return 'x'; })(); let n = 1; (() => { n++; })(); return r + n; }
export async function iife(): Promise<string> {
  const r = await (async () => { await null; return 'iife'; })();
  (async () => { console.log('side'); await null; console.log('after'); })();
  console.log('sync');
  let n = 0;
  const both = (() => { n++; return n; })() + (() => { n += 10; return n; })();
  const nested = await (async () => {
    const inner = (() => 'in')();
    return inner + await Promise.resolve(1).then(show);
  })();
  return r + both + nested + n;
}
`);
});

test('an Error field TypeScript proved set reads its message and name', async t => {
  await matchesNode(t, `type H = { err: Error | null; opt?: Error; inner: { e: Error | undefined } };
class Holder { err: Error | null = null; read(): string { if (this.err) return this.err.name + ':' + this.err.message; return 'none'; } }
export function narrowed(): string {
  const h: H = { err: new Error('boom'), inner: { e: new TypeError('t') } };
  const out: string[] = [];
  if (h.err) out.push(h.err.message, h.err.name);
  if (h.opt) out.push(h.opt.message); else out.push('no opt');
  if (h.inner.e) out.push(h.inner.e.message + h.inner.e.name);
  h.err = null;
  if (h.err) out.push('never'); else out.push('cleared');
  const k = new Holder(); out.push(k.read()); k.err = new RangeError('r'); out.push(k.read());
  return out.join('|');
}
export function assigned(): string { const h: H = { err: null, inner: { e: undefined } }; h.err = new Error('b2'); return h.err.message; }
`);
});

test('optional chains through a BYOB request and over optional typed arrays', async t => {
  await matchesNode(t, `export async function byob(): Promise<string> {
  let saved: ReadableByteStreamController | undefined;
  const s = new ReadableStream({ type: 'bytes', start(c) { saved = c; } });
  const reader = s.getReader({ mode: 'byob' });
  const p = reader.read(new Uint8Array(4));
  const n = saved!.byobRequest?.view?.byteLength;
  const req = saved!.byobRequest;
  const view = req?.view;
  console.log(String(view?.byteLength));
  saved!.close();
  saved!.byobRequest?.respond(0);
  const r = await p;
  return String(n) + ' ' + String(r.value?.length) + ' ' + String(r.done);
}
`);
});

test('a find whose predicate proves never runs its callback and gives undefined', async t => {
  await matchesNode(t, `export function never(): string {
  const r = [true, false].find((x): x is never => false);
  const s = [1, 2].find((x): x is never => { console.log(x); return false; });
  return String(r) + String(s);
}
`);
});

test('a class in a function keeps the arrays, records and Maps of the function it uses', async t => {
  await matchesNode(t, `export function captured(): string { const xs = [1]; class P { n() { xs.push(5); return xs.length; } } const p = new P(); p.n(); return String(p.n()) + xs.join(); }
type R = { n: number; tags: string[] };
export function shared(): string {
  const xs: number[] = [1];
  const rec: R = { n: 1, tags: ['a'] };
  const m = new Map<string, number>([['k', 1]]);
  class P { add(v: number) { xs.push(v); rec.n = rec.n + v; rec.tags.push('t' + v); m.set('k' + v, v); return xs.length; } read() { return xs.join() + '/' + rec.n + rec.tags.join() + m.size; } }
  const p = new P(); const q = new P();
  p.add(2); xs.push(3); rec.n = 10; q.add(4);
  if (xs.length > 0) xs[0] = 9;
  return p.read() + '|' + q.read() + '|' + xs.join() + '|' + rec.tags.join();
}
function make(seed: number[]): string { class C { get first(): number { return seed[0] ?? -1; } grow() { seed.push(seed.length); return seed.length; } } const c = new C(); c.grow(); seed.push(5); return String(c.first) + c.grow() + seed.join(); }
export function perRun(): string { const a = [1]; const b = [7]; return make(a) + make(b) + make(a) + a.join() + b.join(); }
`);
});

test('types declared in a function, also in the helpers isDeepStrictEqual generates', async t => {
  await matchesNode(t, `import { isDeepStrictEqual } from 'node:util';
export function localAlias(): string { type R = { a: number }; const x: R = { a: 1 }; const y: R = { a: 1 }; return String(isDeepStrictEqual(x, y)); }
export function other(): string {
  type R = { a: string; b: boolean };
  interface Box { r: R; n: number }
  const box: Box = { r: { a: 'x', b: true }, n: 2 };
  const copy: Box = { r: { a: 'x', b: true }, n: 2 };
  return JSON.stringify(box) + String(isDeepStrictEqual(box, copy)) + box.r.a;
}
export function third(): string { type Pair = [number, string]; const p: Pair = [1, 'a']; const list: Pair[] = [p, [2, 'b']]; return list.map(([n, s]) => s + n).join(); }
`);
});

test('forEach whose callback assigns the array it iterates again, held by a module, field or record', async t => {
  await matchesNode(t, `let xs = [1, 2, 3];
export function moduleArray(): string { const seen: number[] = []; xs.forEach(x => { seen.push(x); xs = [9]; }); return seen.join() + '|' + xs.join(); }
let ys = [1, 2, 3];
export function moduleSpread(): string { ys.forEach(x => { ys = [...ys, x * 10]; }); return ys.join(); }
class K { xs = [1, 2, 3]; run(): string { const seen: number[] = []; this.xs.forEach(x => { seen.push(x); this.xs = [9]; }); return seen.join() + '|' + this.xs.join(); } }
export function field(): string { return new K().run(); }
export function record(): string { const o = { xs: [1, 2, 3] }; const seen: number[] = []; o.xs.forEach(x => { seen.push(x); o.xs = [9]; }); return seen.join() + '|' + o.xs.join(); }
`);
});

test('promises of a wider type: an async function compiles, a narrower promise fails at conversion', async t => {
  await matchesNode(t, `export async function tuples(): Promise<string> {
  const steps: [string, () => Promise<unknown>][] = [['a', async () => 1], ['b', () => Promise.resolve<unknown>('x')], ['c', async () => 'y']];
  const out: string[] = [];
  for (const [name, run] of steps) { const v = await run(); out.push(name + String(v)); }
  return out.join();
}
`);
});

test('round 8: what stays unsupported fails at conversion with a reason', async t => {
  await rejects(t, [
    ['a promise of a narrower type where a wider one is expected', `
export async function f(): Promise<string> {
  const steps: [string, () => Promise<unknown>][] = [['b', () => Promise.resolve('x')]];
  return String(steps.length);
}`, /a Promise<string> used where a promise of a wider type is expected .* one job later/u],
    ['a field initializer of a class extending Promise reading a name its constructor declares', `
const prefix = 'outer';
class P<T> extends Promise<T> { tag = prefix; constructor(e: (r: (v: T) => void) => void) { const prefix = 'inner'; console.log(prefix); super(e); } }
export async function f(): Promise<string> { const p = new P<number>(r => r(1)); return p.tag + String(await p); }`,
    /P: the field initializer reads prefix, a name the constructor of P also declares/u],
    ['a module constant holding a thenable a call made', `
function outer() { return { n: 1, then(ok: (v: number) => void) { this.n++; ok(this.n); } }; }
const shared = outer();
export async function f(): Promise<string> { return String(await shared); }`,
    /a module constant holding the thenable object a call made \(outer\(\)\) is unsupported/u],
    ['a class a function made, in an array with another class', `
class Dog { static sound = 'woof'; }
function kennel(s: string) { return class extends Dog { static tag = s; }; }
export function f(): string { return String([kennel('!'), Dog].length); }`,
    /a class in a function used as a value can only be constructed/u],
    ['forEach whose callback assigns its local array again', `
export function f(): string { let xs = [1, 2, 3]; xs.forEach(x => { xs = [x]; }); return xs.join(); }`,
    /an array assigned again cannot be used by a closure/u],
  ]);
});
