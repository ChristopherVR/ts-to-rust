// Callbacks that change their parameters, keep what they are given or fail, and the functions of
// module data.
import test from 'node:test';
import { matchesNode } from './support/host.mjs';

// Each program's `run`, all in one crate.
function sameAsNode(t, programs) {
  const names = Object.keys(programs);
  const entry = names.map(name => `import { run as ${name}_ } from './${name}'; export const ${name} = async (): Promise<string> => ${name}_();`).join('\n');
  return matchesNode(t, entry, undefined, Object.fromEntries(names.map(name => [name + '.ts', programs[name]])));
}

test('promise callbacks that assign their parameter', t => sameAsNode(t, {
  text: `export function run(): Promise<string> { return Promise.resolve('a').then(function (data) { if (data === 'a') { data = data + 'b'; } return data; }); }`,
  nullable: `export function run(): Promise<string> { return Promise.resolve<string | null | undefined>('a').then(function (data) { if (data === 'a') { data = data + 'b'; } return data; }).then(d => String(d)); }`,
  bytes: `export function run(): Promise<string> { return Promise.resolve<string | Uint8Array | null | undefined>('a').then(function (data) { if (typeof data === 'string') { data = new Uint8Array(3); } return data; }).then(d => d === null ? 'n' : d === undefined ? 'u' : typeof d === 'string' ? 's' : 'b' + d.length); }`,
  union: `export function run(): Promise<string> { return Promise.resolve<string | Uint8Array>('a').then(function (data) { if (typeof data === 'string') { data = new Uint8Array(3); } return data; }).then(d => typeof d === 'string' ? 's' : 'b' + d.length); }`,
  shared: `export async function run(): Promise<string> {
  const log: string[] = [];
  const shared = Promise.resolve(3);
  const a = await shared.then(n => { n += 4; const add = () => { n *= 2; }; add(); return n; });
  const b = await shared.then(async n => { n++; await null; n++; return n; });
  const c = await shared.then(n => { for (; n > 0; n--) log.push(String(n)); return log.join(); });
  await new Promise<void>(done => { setTimeout(() => done(), 1); });
  return a + '|' + b + '|' + c + '|' + await shared;
}`,
}));

test('caught errors given to functions taking unknown', t => sameAsNode(t, {
  rejected: `function go(f: () => void): Promise<string> { return new Promise<string>((resolve, reject) => { const fail = (e: unknown) => { reject(e); }; try { f(); } catch (e) { fail(e); } resolve('ok'); }); }
export async function run(): Promise<string> { const err = new RangeError('b'); try { return await go(() => { throw err; }); } catch (e) { return String(e === err); } }`,
  listeners: `class L { last: unknown = null; seen: string[] = []; on: ((e: unknown) => void)[] = [];
  error(e: unknown): boolean { this.last = e; for (const f of this.on) f(e); return true; }
  go(f: () => void): void { try { f(); } catch (e) { this.error(e); } } }
export async function run(): Promise<string> { const l = new L(); l.on.push(e => { l.seen.push(e instanceof Error ? 'E:' + e.message : 'V:' + String(e)); }); const err = new TypeError('q');
  l.go(() => { throw err; }); const one = l.last === err; l.go(() => { throw 'text'; }); const two = l.last === 'text'; l.go(() => { throw null; }); return l.seen.join() + one + two + (l.last === null); }`,
  workers: `class W { err: unknown = undefined; fail: ((e: unknown) => void) | undefined = undefined;
  error(e?: unknown): void { this.err = e; if (this.fail) this.fail(e); }
  run(f: () => void): void { try { f(); } catch (e: unknown) { this.error(e); } } }
function go(f: () => void): Promise<string> { return new Promise<string>((resolve, reject) => { const w = new W(); w.fail = (e: unknown) => { reject(e); }; w.run(f); resolve('ok'); }); }
export async function run(): Promise<string> {
  const o: string[] = [];
  const err = new RangeError('boom');
  for (const f of [() => { throw err; }, () => {}, () => { throw 'text'; }, () => { throw 3; }]) {
    try { o.push(await go(f)); } catch (e) { o.push(e instanceof RangeError ? e.message + String(e === err) : String(e)); }
  }
  return o.join();
}`,
}));

test('functions kept by the functions they are given to', t => sameAsNode(t, {
  kept: `class W { l: ((n: number) => void)[] = []; on(e: string, f: (n: number) => void): W { this.l.push(f); return this; } fire(n: number): void { for (const f of this.l) f(n); } }
class H { w: W | null = new W(); on(e: string, fn: (a: number, b: string) => void): H { this.w!.on(e, function (c: number) { fn(c, 'x' + c); }); return this; } }
export function run(): string { const h = new H(); let o = ''; h.on('d', (a, b) => { o += a + b; }); h.on('d', function (a: number) { o += a; }); h.w!.fire(1); h.w!.fire(2); return o; }`,
  later: `function later(cb: (e: unknown) => void, args: [unknown], self: object): void { setImmediate(function () { cb(args[0]); }); }
class W { l: ((n: unknown) => void)[] = []; on(e: string, f: (n: unknown) => void): W { this.l.push(f); return this; } fire(n: number): void { for (const f of this.l) f(n); } }
class H { w: W | null = new W(); on(e: string, fn: (a: unknown) => void): H { const self: H = this; this.w!.on(e, function (c: unknown) { later(fn, [c], self); }); return this; } }
export async function run(): Promise<string> { const h = new H(); let o = ''; h.on('d', (a) => { o += String(a); }); h.w!.fire(1); await new Promise<void>(r => setTimeout(r, 5)); return o; }`,
  named: `function call(fn: ((n: number) => string) | undefined, n: number): string { if (fn === undefined) throw new TypeError('no'); return fn(n); }
class W { l: ((n: number) => void)[] = []; on(f: (n: number) => void): void { this.l.push(f); } }
class H { w = new W(); on(fn: (n: number) => void): void { this.w.on(function (c: number) { fn(c + 1); }); } }
export function run(): string { let o = call(n => 'n' + n, 2); const h = new H(); h.on(n => { o += n; }); for (const f of h.w.l) f(4); return o; }`,
}));

test('functions of module data that change their own arrays', t => sameAsNode(t, {
  pushed: `const h: { f: (n: number) => string; g: (n: number) => string } = {
  f: function (n: number): string { let result: string[] = [], k: number = 0; while (k < n) { if (k % 2) { result.push('o' + k); } else { result.push('e' + k); } k += 1; } return result.join(''); },
  g: function (n) { const r: number[] = []; r.push(n); return r.join(); },
};
export function run(): string { return h.f(3) + h.g(4); }`,
  beside: `const on: boolean = Number('1') === 1;
const h: { f: (n: number) => string; can: boolean } = {
  f: function (n: number): string { let result: string[] = [], k: number = 0; if (n < 0) { return 'neg'; } while (k < n) { if (k % 2) { result.push('o' + k); } else { result.push('e' + k); } k += 1; } return result.join(''); },
  can: true,
};
export function run(): string { return h.f(3) + on; }`,
  called: `const on: boolean = true;
const h: { f: (n: number) => string; a: boolean } = {
  f: function (n: number) { return 'x' + n; },
  a: (function () { return on; })(),
};
export function run(): string { return h.f(1) + h.a; }`,
  loaded: `const on: boolean = true;
const h: { f: (n: number) => string; can: { a: boolean; b: boolean } } = {
  f: function (n: number) { return 'x' + n; },
  can: {
    a: (function () { try { return on && String.fromCharCode(...new Uint8Array(1)).length === 1; } catch (e: any) { return false; } })(),
    b: (function () { return on; })(),
  },
};
export function run(): string { return h.f(1) + h.can.a + h.can.b; }`,
}));

test('a function called where it is written', t => sameAsNode(t, {
  called: `export function run(): string { const on = Number('1') === 1; const a = (function () { try { return on && String.fromCharCode(...new Uint8Array(1)).length === 1; } catch (e: any) { return false; } })(); return String(a); }`,
}));

test('this converted to a string, and read through a local while the constructor runs', t => sameAsNode(t, {
  own: `class G { n = 1; show(): string { return 'x' + this; } toString(): string { return 'G' + this.n; } }
export function run(): string { return new G().show(); }`,
  field: `class G { n = 1; p: G | null = null; show(): string { if (this.p) { return this.p + '->'; } return 'none'; } toString(): string { return 'G' + this.n; } }
export function run(): string { const g = new G(); g.p = new G(); return g.show(); }`,
  inherited: `class G { n = 1; show(): string { return 'x' + this + 'y'; } toString(): string { return 'G' + this.n; } }
class H extends G { m = 2; }
export function run(): string { return new H().show(); }`,
  error: `class G { name: string; previous: G | null = null; constructor(n: string) { this.name = n; }
  use(): void { throw new Error("The stream '" + this + "' has already been used."); }
  toString(): string { const me = 'Worker ' + this.name; if (this.previous) { return this.previous + ' -> ' + me; } else { return me; } } }
class H extends G { constructor() { super('h'); } }
export function run(): string { const a = new G('a'); const b = new H(); b.previous = a; let out = '' + b; try { b.use(); } catch (e) { out += (e as Error).message; } return out; }`,
  constructing: `class B { log: string[] = []; }
class A extends B { n: number; m: string; constructor(k: number) { super(); const self = this; this.n = k; this.m = 'm' + this.n; self.n++; this.log.push(self.m); } }
class C { n: number; m: string; constructor(k: number) { const self = this; this.n = k; this.m = 'm' + this.n; self.n++; } }
export function run(): string { const c = new C(1); return new A(3).log.join() + c.n + c.m; }`,
}));

test('comparisons written as statements', t => sameAsNode(t, {
  statements: `let n = 0; function tick(): number { return ++n; }
function f(x: Uint8Array | string[] | null): number { (x !== null && x instanceof Uint8Array); tick() === 1; n > 1 && tick() < 9; return n; }
export function run(): string { return [f(null), f([]), f(new Uint8Array(1)), n].join(); }`,
}));

test('an optional function passed on to a function that calls it', t => sameAsNode(t, {
  passed: `function apply(f: ((s?: string) => string) | undefined, s: string): string { return f ? f(s) : 'no ' + s; }
function outer(s: string, f?: (s?: string) => string): string { return apply(f, s) + '|' + apply(f, s + '!'); }
function strict(s?: string): string { if (!s) throw new Error('empty'); return s.toUpperCase(); }
export function run(): string {
  const out: string[] = [outer('a'), outer('b', strict)];
  try { out.push(outer('', strict)); } catch (e) { out.push((e as Error).message); }
  let n = 0;
  out.push(outer('c', s => { n++; if (n > 9) throw new Error('many'); return String(s) + n; }), String(n));
  return out.join();
}`,
}));

test('callbacks of map, filter and forEach over the list another call has just made', t => sameAsNode(t, {
  fresh: `class Entry { constructor(public name: string) {} }
class Zip {
  files: Entry[] = []; log: Entry[][] = [];
  add(n: string): this { this.files.push(new Entry(n)); return this; }
  filter(test: (e: Entry) => boolean): Entry[] { const out: Entry[] = []; for (const f of this.files) if (test(f)) out.push(f); this.log.push(out); return out; }
}
class List { items: Entry[]; constructor(items: Entry[]) { this.items = items; } }
function pick(zip: Zip, n: string): List { const l = new List(zip.filter(e => e.name >= n)); l.items.push(new Entry('z')); return l; }
export function run(): string {
  const zip = new Zip().add('a').add('b').add('c');
  const out: string[] = [];
  out.push(zip.filter(e => e.name !== 'b').map(e => e.name).join('+'));
  out.push(pick(zip, 'b').items.map(e => e.name + '!').join('+'));
  out.push(String(pick(zip, 'c').items.filter(function (e) { return e.name !== 'z'; }).length + pick(zip, 'a').items.findIndex(e => e.name === 'c')));
  const seen = pick(zip, 'a');
  const names = seen.items.map(e => { if (e.name === 'a') zip.add('d'); return e.name; });
  out.push(names.join('+') + zip.files.length);
  let total = 0;
  pick(zip, 'b').items.forEach(e => { total += e.name.length; });
  return out.join('|') + total + zip.log.length;
}`,
}));
