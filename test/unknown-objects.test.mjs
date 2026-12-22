// Objects of classes, Errors and dates held as `unknown`, whichever way they came to be: given to a
// parameter, kept in a collection, thrown and caught again, or rejected.
import test from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

test('objects thrown as unknown are the same objects when caught', t => compareStrings(t, `
class C { constructor(public n: number) {} }
class D extends C { k = 'd'; }
function raise(v: unknown): never { throw v; }
export function run(): string {
  const out: string[] = [];
  const c = new C(1); const u: unknown = c;
  for (const v of [u, new D(2) as unknown, 'x' as unknown, new Error('e') as unknown]) {
    try { raise(v); } catch (e) {
      out.push(String(e instanceof C), String(e instanceof D), String(e instanceof Error), String(e === u), String(e === c));
      if (e instanceof C) out.push(String(e.n));
    }
  }
  return out.join();
}
`, ['run']));

test('a caught object and a kept one are the same', t => compareStrings(t, `
class C { constructor(public n: number) {} }
const held: unknown[] = [];
export function run(): string {
  const c = new C(1); held.push(c); const out: string[] = [];
  try { throw c; } catch (e) { held.push(e); }
  out.push(String(held[0] === held[1]), String(held.indexOf(c)), String(held.includes(c)));
  for (const h of held) if (h instanceof C) out.push(String(h.n), JSON.stringify(h), typeof h);
  return out.join('|');
}
`, ['run']));

test('a function telling apart errors, objects and other values', t => compareStrings(t, `
class AppError extends Error { constructor(m: string, public code: number) { super(m); this.name = 'AppError'; } }
class P { constructor(public x: number) {} }
function kind(v: unknown): string {
  if (v instanceof AppError) return 'app' + v.code + v.message;
  if (v instanceof TypeError) return 'type' + v.message;
  if (v instanceof Error) return 'err' + v.message;
  if (v instanceof P) return 'p' + v.x;
  if (v instanceof Date) return 'date' + v.getTime();
  if (v instanceof Map) return 'map';
  if (Array.isArray(v)) return 'arr' + v.length;
  return typeof v;
}
export function run(): string {
  return [kind(new AppError('a', 3)), kind(new TypeError('t')), kind(new Error('e')), kind(new P(4)), kind(new Date(5)), kind(new Map([[1, 2]])), kind([1, 2]), kind(null), kind(undefined), kind('s'), kind({ a: 1 })].join();
}
`, ['run']));

test('errors and objects in one list of unknown values', t => compareStrings(t, `
class AppError extends Error { constructor(m: string, public code: number) { super(m); this.name = 'AppError'; } }
class P { constructor(public x: number) {} }
export function run(): string {
  const e = new AppError('m', 2); const p = new P(1);
  const list: unknown[] = [e, p, 1, null];
  const out: string[] = [];
  for (const v of list) out.push(String(v instanceof AppError), String(v instanceof P), String(v instanceof Error), String(v === e), String(v === p));
  out.push(JSON.stringify(list), String(list.indexOf(e)), String(list.indexOf(p)));
  return out.join();
}
`, ['run']));

test('own properties of objects and errors', t => compareStrings(t, `
class A { a = 1; b = 'x'; m() { return 1; } get g() { return 2; } }
class B extends A { override a = 5; c = true; }
class E1 extends Error { code = 7; constructor(m: string) { super(m); this.name = 'E1'; } }
export function run(): string {
  const v: A = new B(); const e = new E1('q'); const err: Error = e;
  const k = ['a', 'c', 'm', 'g', 'zz', 'toString'];
  return [Object.keys(v).join(), JSON.stringify(Object.values(v)), JSON.stringify(Object.entries(v)), JSON.stringify(v), Object.keys(e).join(), Object.keys(err).join(), JSON.stringify(e), JSON.stringify(err), JSON.stringify({ e, v }),
    k.map(x => x in v).join(), k.map(x => Object.hasOwn(v, x)).join(), 'code' in e, 'message' in e, 'a' in v, 'm' in v, Object.hasOwn(e, 'message'), Object.hasOwn(e, 'code'), Object.hasOwn(e, 'stack')].join('|');
}
`, ['run']));

test('errors held as unknown compare by identity', t => compareStrings(t, `
class E1 extends Error { code = 7; }
export function run(): string {
  const e = new E1('a'); const b = new TypeError('t'); const c: Error = e;
  const u: unknown = e, v: unknown = b, w: unknown = c;
  return [u === e, u === c, u === w, v === b, v === e, u === v, u == e, u !== null, [u, v].includes(e), [u, v].indexOf(b)].join();
}
`, ['run']));

test('methods of kept errors', t => compareStrings(t, `
class E1 extends Error { constructor(m: string, readonly code: number) { super(m); } hi() { return 'hi' + this.code; } }
class Log { items: unknown[] = []; add(x: unknown) { this.items.push(x); } }
export function run(): string {
  const l = new Log(); const e = new E1('m', 4); l.add(e); l.add(new Error('plain')); l.add('s'); l.add(e);
  return l.items.map(x => x instanceof E1 ? x.hi() : x instanceof Error ? x.message : String(x)).join() + (l.items[0] === l.items[3]) + \`\${l.items[0]}\`;
}
`, ['run']));

test('objects tested for classes of other hierarchies', t => compareStrings(t, `
class P { constructor(public x: number) {} } class Q { y = 1; } class R extends P { z = 3; }
class E1 extends Error { code = 1; }
function k(v: unknown): string {
  if (v instanceof E1) return 'e' + v.code; if (v instanceof R) return 'r' + v.z + v.x; if (v instanceof P) { const q = v; q.x++; return 'p' + v.x; } if (v instanceof Q) return 'q' + v.y;
  if (v instanceof Set) return 'set'; if (v instanceof Error) return v.name; if (Array.isArray(v)) return 'a' + v.length;
  return typeof v + String(v);
}
export function run(): string {
  const p = new P(1); const xs = [1, 2]; const m: P | undefined = xs.length > 5 ? p : undefined; const s = new Set([1]);
  return [k(p), k(p), p.x, k(new Q()), k(new R(5)), k(new E1('m')), k(xs), k(m), k(s), k(new TypeError('z')), k(4), k(null), k('s')].join();
}
`, ['run']));

test('dates thrown as unknown', t => compareStrings(t, `
export function run(): string {
  const d = new Date(5); const out: string[] = [];
  for (const v of [d as unknown, new Error('x') as unknown]) try { throw v; } catch (e) { out.push(String(e instanceof Date), String(e instanceof Map)); if (e instanceof Date) out.push(String(e.getTime())); }
  return out.join();
}
`, ['run']));

test('objects rejected as unknown', t => compareAwaited(t, `
class C { constructor(public n: number) {} }
export async function run(): Promise<string> {
  const c = new C(3); const out: string[] = [];
  const u: unknown = c;
  await Promise.reject(u).catch((e: unknown) => { out.push(String(e === c), String(e instanceof C)); });
  const r = await Promise.allSettled([Promise.reject(u), Promise.reject(c)]);
  for (const x of r) if (x.status === 'rejected') { const y: unknown = x.reason; out.push(String(y === u), String(y instanceof C)); }
  return out.join();
}
`, ['run']));

test('fields declared unknown and left unset', t => compareStrings(t, `
class H { a: unknown; b!: unknown; c?: unknown; d: string | undefined; constructor() { this.d = 'd'; } }
export function run(): string { const h = new H(); const s = JSON.stringify(h) + String(h.a) + Object.keys(h).join() + ('a' in h); h.a = 1; return s + JSON.stringify(h); }
`, ['run']));

test('parameter properties that may be null', t => compareStrings(t, `
class P { constructor(public home: { c: string } | null = null, public z: string | null | undefined = undefined) {} }
export function run(): string { return JSON.stringify(new P()) + JSON.stringify(new P({ c: 'x' })) + JSON.stringify(new P().home) + JSON.stringify([new P(null, null).z ?? 'q']); }
`, ['run']));

test('a kept error whose message changes later fails at conversion', t => rejects(t, [
  ['the message', `
class E1 extends Error { code = 7; }
const keep: unknown[] = [];
export function run(): string {
  const e = new E1('a');
  try { throw e; } catch (x) { keep.push(x); }
  e.message = 'z'; e.name = 'N';
  const a = keep[0];
  return (a instanceof Error ? a.message + a.name + String(a) : 'no') + (keep[0] === keep[0]);
}
`, /would keep the old one/u],
]));
