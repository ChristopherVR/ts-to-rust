// Values that can be null, undefined or one of several types.
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesNode, workspace } from './support/host.mjs';

// Each program's `run`, all in one crate.
function sameAsNode(t, programs) {
  const names = Object.keys(programs);
  const entry = names.map(name => `import { run as ${name}_ } from './${name}'; export const ${name} = async (): Promise<string> => ${name}_();`).join('\n');
  return matchesNode(t, entry, undefined, Object.fromEntries(names.map(name => [name + '.ts', programs[name]])));
}

test('narrowing, truthiness and defaults of nullable unions', t => sameAsNode(t, {
  narrowed: `class P { constructor(public a: number) {} }
function rest(x: P | null | undefined): string { return x === null ? 'null' : x === undefined ? 'undef' : 'p' + x.a; }
function f(x: string | P | null | undefined): string { if (typeof x === 'string') return 's' + x; return rest(x); }
function num(x: number | null | undefined): string { return String(x); }
function g(x: string | number | null | undefined): string { if (typeof x === 'string') return 's' + x; return num(x); }
export function run(): string { return [f('q'), f(new P(3)), f(null), f(undefined), g(1), g(null), g(undefined), g('')].join(); }`,
  functions: `type B = string | Uint8Array | null;
function ext(a: { n?: boolean | undefined; f?: ((b: B) => string) | undefined }, b: { n: boolean; f: (b: B) => string }): { n?: boolean | undefined; f?: ((b: B) => string) | undefined } { return { n: a.n !== undefined ? a.n : b.n, f: a.f !== undefined ? a.f : b.f }; }
function use(o: { f?: ((b: B) => string) | undefined }): string { return o.f ? o.f('x') : 'none'; }
export function run(): string { return use(ext({}, { n: true, f: b => 'd' + (b === null) })) + use(ext({ f: b => 'own' + (b === null) }, { n: true, f: () => 'd' })); }`,
  required: `function ext(a: { f?: ((b: string) => string) | undefined }, b: { f: (b: string) => string }): { f?: ((b: string) => string) | undefined } { return { f: a.f !== undefined ? a.f : b.f }; }
function ext2(a: { f?: ((b: string) => string) | undefined }, b: { f: (b: string) => string }): { f: ((b: string) => string) } { return { f: a.f !== undefined ? a.f : b.f }; }
function use(o: { f?: ((b: string) => string) | undefined }): string { return o.f ? o.f('x') : 'none'; }
export function run(): string { return use(ext({}, { f: b => 'd' + b })) + use(ext({ f: b => 'own' + b }, { f: () => 'd' })) + ext2({}, {f: b => b + b }).f('q'); }`,
  defaults: `interface C { level?: number | undefined }
type A = { c?: C | null | undefined; s?: string | null | undefined; p?: number | string | null | undefined };
function ext(a: A, b: { c: null; s: null; p: null }): { c: C | null; s: string | null; p: number | string | null } { return { c: a.c !== undefined ? a.c : b.c, s: a.s !== undefined ? a.s : b.s, p: a.p !== undefined ? a.p : b.p }; }
function show(a: A): string { const r = ext(a, { c: null, s: null, p: null }); return (r.c ? 'c' + r.c.level : 'null') + '/' + r.s + '/' + r.p; }
export function run(): string { return [show({}), show({ c: null, s: null, p: null }), show({ c: { level: 3 }, s: 'q', p: 5 }), show({ c: {}, s: '', p: 'r' }), show({ c: undefined })].join(); }`,
  truth: `class P { constructor(public a: number) {} }
function a(v: string | P | null | undefined): string { return v ? 't' : 'f'; }
function b(v: string | P | null): string { return v ? 't' : 'f'; }
function c(v: string | number | null | undefined): string { return v ? 't' : 'f'; }
function d(v: string | Uint8Array | null | undefined): string { return v ? 't' : 'f'; }
function e(v: string | Uint8Array | null): string { return !v ? 't' : 'f'; }
export function run(): string { return a('') + a('q') + a(null) + a(undefined) + b('') + b('q') + b(null) + c('') + c(0) + c(1) + c(null) + d('') + d(new Uint8Array(0)) + e('') + e(new Uint8Array(0)); }`,
  declared: `interface C { n: number }
function f(c: boolean): C | null | undefined { return c ? { n: 1 } : null; }
export function run(): string { let x: C | null | undefined; let y: number | null | undefined; const a = x === undefined; const b = y === null; x = f(true); const n = x ? x.n : -1; x = f(false); y = null; return [a, b, n, x === null, y === null, y === undefined].join(); }`,
  widened: `class W { constructor(public n: number) {} }
function show(x?: string | W | null): string { return x === null ? 'null' : x === undefined ? 'undef' : typeof x === 'string' ? x : "w" + x.n; }
function f(w?: W | null): string { return show(w); }
export function run(): string { return f() + f(null) + f(new W(2)); }`,
  settled: `class W { constructor(public n: number) {} }
class D { v: string | Buffer | W | null | undefined = null; ready = ''; constructor(p?: Promise<string | Buffer | W | null | undefined>) { if (p) p.then(x => { this.v = x; this.ready = x === null ? 'null' : x === undefined ? 'undef' : typeof x === 'string' ? x : x instanceof W ? 'w' + x.n : 'b' + x.length; }); } }
export async function run(): Promise<string> { const c: string | Buffer | W | undefined = new W(4) as string | Buffer | W | undefined; const p = Promise.resolve(c); const a = new D(p); const u: string | Buffer | W | undefined = undefined as string | Buffer | W | undefined; const b = new D(Promise.resolve(u)); const e = new D(); await p; await null; return a.ready + b.ready + e.ready; }`,
  chosen: `let n = 0;
function f(d: string | number[] | null | undefined): number { return d && d.length || 0; }
function g(d: { a: number; s: string } | undefined): string { return (d && d.s || 'none') + (d && d.a || -1); }
function tick(): number { return n++; }
function h(d: { a: number } | null): number { return d && tick() || 7; }
function k(s: string): number { return s && s.length || 0; }
export function run(): string { const all: (string | number)[] = [f(null), f(undefined), f(""), f("abc"), f([]), f([1]), g(undefined), g({ a: 0, s: "" }), g({ a: 2, s: "q" }), h(null), h({ a: 1 }), h({ a: 1 }), n, k(""), k("zz")]; return all.join(); }`,
}));

test('text appended to a missing string, and errors with a missing message', t => sameAsNode(t, {
  appended: `class H { a: string | null = null; b?: string; c: string | null | undefined = undefined; }
export function run(): string { const h = new H(); h.a += 'x'; h.b += 'y'; h.c += 'z'; h.a += 'w'; let s = (h.b === "" ? "" : null) as string | null; let u = (h.b === "" ? "" : undefined) as string | undefined; for (const k of ['p', 'q']) { s += k; u += k; } const r: { t: string | null } = { t: null }; r.t += '1'; r.t += '2'; return [h.a, h.b, h.c, s, u, r.t].join(); }`,
  message: `const table: Record<string, string> = { a: 'first', b: '' };
function make(k: string): Error { return new TypeError(table[k]); }
function own(e: Error): string { return e.name + ':' + e.message + ':' + Object.hasOwn(e, 'message') + ':' + String(e); }
function opt(m?: string): string { try { throw new Error(m); } catch (e) { return own(e as Error); } }
export function run(): string { return [own(make('a')), own(make('b')), opt(), opt('x'), opt(''), opt(undefined)].join('|'); }`,
  record: `interface O { a?: number; b?: string }
function f(o: O): string { const p = o || {}; p.a = 3; return JSON.stringify(o); }
function g(o?: O): string { const p = o || {}; return JSON.stringify(p); }
export function run(): string { return f({ b: 'x' }) + g() + g({ a: 1 }); }`,
}));

test('for...in over dictionaries that are missing or replaced in the loop', t => sameAsNode(t, {
  replaced: `class S { d: Record<string, number> = { a: 1, b: 2 }; seen: string[] = []; go(): void { for (const k in this.d) { this.seen.push(k); this.swap(); } } swap(): void { this.d = { b: 5 }; } go2(): void { for (const k in this.d) { this.seen.push(k); this.d = {}; } } }
export function run(): string { const s = new S(); s.go(); const t = new S(); t.go2(); return s.seen.join() + '|' + t.seen.join(); }`,
  nullable: `class S { d: Record<string, number> | null = { a: 1, b: 2 }; out: Record<string, number> | null = {}; e: Record<string, number> | null | undefined; seen: string[] = [];
  go(): void { for (const k in this.d) { if (!Object.prototype.hasOwnProperty.call(this.d, k)) continue; this.out![k] = this.d![k]!; } } 
  go2(): void { for (const k in this.d) { this.seen.push(k); this.stop(); } } stop(): void { this.d = null; }
  go3(): void { for (const k in this.e) this.seen.push(k); } }
function keys(d: Record<string, number> | undefined): string { let s = ''; for (const k in d) s += k; return s; }
export function run(): string { const s = new S(); s.go(); s.go2(); s.go2(); s.go3(); s.e = null; s.go3(); s.e = { z: 1 }; s.go3(); return s.seen.join() + '|' + Object.keys(s.out!).join() + '|' + keys(undefined) + keys({ q: 1, r: 2 }); }`,
}));

test('values that are only null or undefined', t => sameAsNode(t, {
  parameters: `function a(x: null): string { return String(x); }
function b(x: undefined): string { return String(x); }
function c(x: null | undefined): string { return x === null ? 'null' : 'undefined'; }
function d(x?: null): boolean { return x === undefined; }
export function run(): string { let v: null | undefined = null; const s = c(v); v = undefined; return [a(null), b(undefined), s, c(v), d(), d(null)].join(); }`,
  records: `type Empty = null | undefined;
interface Holder { value: Empty; other?: null }
function pick(n: number): Empty { return n ? null : undefined; }
function and(x: Empty): string { return String(x && 'a') + String(x || 'b') + String(x ?? 'c') + typeof x + \`\${x}\` + (x == null) + (x ? 1 : 2) + (!x); }
export function run(): string {
  const list: Empty[] = [null, undefined, pick(1), pick(0)];
  const h: Holder = { value: pick(1) };
  const out: string[] = [];
  for (const v of list) out.push(and(v));
  out.push(String(h.value), JSON.stringify(h), JSON.stringify({ value: pick(0), n: 1 }));
  h.value = undefined; out.push(String(h.value === undefined), String(h.value === null));
  out.push(String(list.length), list.join('-'));
  const wide: string | null | undefined = pick(1); out.push(String(wide));
  const m = new Map<string, Empty>([['a', null], ['b', undefined]]);
  out.push(String(m.get('a')), String(m.get('b')), String(m.get('c')));
  return out.join();
}`,
  unions: `function empty(x: null | undefined): string { return x === null ? 'N' : 'U'; }
function tag(input: string | null | undefined): string {
  if (typeof input === 'string') return 'string';
  return empty(input);
}
function tag2(input: number | null | undefined): string {
  if (typeof input === 'number') return 'number';
  const kept: null | undefined = input;
  return empty(kept) + String(kept);
}
function tag3(input: string | undefined): string { return typeof input === 'string' ? 's' : empty(input); }
function tag4(input: string | null): string { return typeof input === 'string' ? 's' : empty(input); }
function tag5(input: Uint8Array | null | undefined): string { return input ? 'b' : empty(input); }
function tag6(input: Uint8Array | string | null | undefined): string { return typeof input === 'string' ? 't' : input ? 'b' : empty(input); }
export function run(): string {
  return [tag('a'), tag(null), tag(undefined), tag2(1), tag2(null), tag2(undefined), tag3('a'), tag3(undefined), tag4('a'), tag4(null),
    tag5(null), tag5(undefined), tag5(new Uint8Array(1)), tag6('a'), tag6(null), tag6(undefined), tag6(new Uint8Array(1))].join();
}`,
}));

test('Object.prototype.toString of class instances in unions', t => sameAsNode(t, {
  tags: `class Box { constructor(public n: number) {} }
class Sub extends Box { extra = 1; }
class Tagged { get [Symbol.toStringTag](): string { return 'T'; } }
function tag(x: string | Uint8Array | Box | null): string { return Object.prototype.toString.call(x); }
function only(x: Box | number[]): string { return Object.prototype.toString.call(x); }
function maybe(x?: Box): string { return Object.prototype.toString.call(x); }
function made(n: number): Box | string { return n > 1 ? new Box(n) : 'a'; }
export function run(): string {
  return [tag('a'), tag(new Uint8Array(1)), tag(new Box(1)), tag(new Sub(2)), tag(null), only(new Sub(1)), only([1]),
    maybe(), maybe(new Box(2)), Object.prototype.toString.call(made(2)), Object.prototype.toString.call(made(1)),
    Object.prototype.toString.call(new Tagged())].join();
}`,
}));

test('?? of an optional value and one that may be null or undefined', t => sameAsNode(t, {
  chosen: `interface Opt { level?: number }
interface File { opts: Opt | null }
interface Options { opts?: Opt | null | undefined; name?: string | null | undefined; n?: number | null | undefined }
class Box { constructor(public n: number) {} }
interface Boxes { box: Box | null; other?: Box | null | undefined }
function level(o: Opt): string { return String(o.level); }
function pick(file: File, options: Options): string {
  const chosen: Opt = (file.opts ?? options.opts) ?? {};
  const direct: Opt = options.opts ?? {};
  const either: Opt | null | undefined = file.opts ?? options.opts;
  const text: string = (options.name ?? null) ?? 'none';
  return [level(chosen), level(direct), either === null ? 'null' : either === undefined ? 'undefined' : level(either), text, String((options.n ?? null) ?? 7)].join('/');
}
function boxed(b: Boxes): number { return ((b.box ?? b.other) ?? new Box(9)).n; }
export function run(): string {
  const a = new Box(1), c = new Box(2);
  return [pick({ opts: null }, {}), pick({ opts: null }, { opts: null, name: null, n: null }), pick({ opts: { level: 1 } }, { opts: { level: 2 }, name: 'x', n: 0 }),
    pick({ opts: null }, { opts: { level: 2 }, name: '' }), pick({ opts: {} }, { opts: undefined }), boxed({ box: a }), boxed({ box: null, other: c }), boxed({ box: null, other: null }), boxed({ box: null })].join();
}`,
}));

test('a value that may be a string is refused where only null or undefined fits', t => {
  const refused = (source, message) => {
    const space = workspace(t);
    space.write('entry.ts', source);
    const result = space.compile();
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  };
  refused(`function empty(x: null | undefined): string { return String(x); }
export function run(): string {
  let s: string | null | undefined = undefined;
  const set = (): void => { s = 'a'; };
  set();
  return empty(s);
}`, /expected nullish<bool>, got nullish<text>/u);
});

test('the tag of an instance whose subclass has its own is refused in a union', t => {
  const refused = (source, message) => {
    const space = workspace(t);
    space.write('entry.ts', source);
    const result = space.compile();
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  };
  refused(`class Box { constructor(public n: number) {} }
class Tagged extends Box { get [Symbol.toStringTag](): string { return 'T'; } }
function tag(x: string | Box): string { return Object.prototype.toString.call(x); }
export function run(): string { return tag('a') + tag(new Box(1)) + tag(new Tagged(2)); }`, /unsupported Object.prototype.toString receiver/u);
});
