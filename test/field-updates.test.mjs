// Updates of a field of a computed object (`m.get(k)!.n += v`, `rows[i()].n++`, `f().n ??= v`) and
// writes through missing entries, compared with Node.js: the object and any key run once, the old
// value is read before the right side runs, and a missing entry throws what JavaScript throws.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

const prelude = `
class P { n = 1; s = 'a'; b = true; o: number | undefined = undefined; next: P | undefined = undefined; constructor(n = 1) { this.n = n; } }
interface R { n: number; s: string; tags: string[]; o?: number | null }
let log = '';
const sym = Symbol('s');
const r = (v = 2): number => { log += 'R'; return v; };
const key = (): string => { log += 'K'; return 'a'; };
const at = (i: number): number => { log += 'I'; return i; };
`;

test('compound assignments and updates evaluate the object and key once', t => compareStrings(t, prelude + `
export function maps(): string {
  log = '';
  const m = new Map<string, P>([['a', new P()]]);
  m.get(key())!.n += r(); m.get(key())!.n++; --m.get(key())!.n; m.get(key())!.s += r();
  m.get(key())!.n **= r(); m.get(key())!.n <<= 3; m.get(key())!.b &&= false;
  const q = new Map<string, R>([['a', { n: 10, s: '', tags: [] }]]);
  q.get(key())!.n += r(); q.get(key())!['n']++; q.get(key())!.o ??= r(); q.get(key())!.o &&= null; q.get(key())!.o ||= 7;
  const a = m.get('a')!, b = q.get('a')!;
  return log + a.n + a.s + a.b + b.n + b.o;
}
export function arrays(): string {
  log = '';
  const rows: R[] = [{ n: 1, s: 'x', tags: [] }, { n: 2, s: 'y', tags: [] }];
  rows[at(0)]!.n *= 2; rows[at(1)]!.n++; rows.find(x => x.s === 'y')!.n += 10; rows.filter(x => x.n > 5)[0]!.s += 'q'; rows.at(-1)!.n--;
  let k = 0;
  while (k < 2) rows[k++]!.n++;
  return log + rows.map(x => x.n + x.s).join();
}
export function calls(): string {
  log = '';
  const p = new P(), q = new P(5);
  const g = (): P => { log += 'G'; return p; };
  g().n -= r(); g().n++; g().o ??= r(); g().o ??= r(); g().o!++; g().o! += 2;
  for (const c of [true, false]) (c ? p : q).n += r();
  return log + p.n + p.o + q.n;
}
export function symbols(): string {
  log = '';
  const row: Record<symbol, P> = {};
  row[sym] = new P(5);
  row[sym].n += r(); row[sym].n--; row[sym].o ??= r();
  return log + row[sym].n + row[sym].o;
}
export function bigints(): string {
  class B { b = 5n; }
  const b = new B(); const g = (): B => b;
  g().b += 2n; g().b *= 3n; const z = g().b -= 1n; g().b **= 2n;
  return String(b.b) + z;
}
export function unions(): string {
  log = '';
  class A { n = 1; a = 1; } class B { n = 2; b = 's'; }
  const xs: (A | B)[] = [new A(), new B()];
  xs[at(0)]!.n += 5; xs[at(1)]!.n++;
  for (const u of xs) log += u.n;
  return log;
}
class S { static p = new P(); }
export function statics(): string { S.p.n += 2; S.p.n++; return String(S.p.n); }
`, ['maps', 'arrays', 'calls', 'symbols', 'bigints', 'unions', 'statics']));

test('the old value is read before the right side, and the object stays the one first evaluated', t => compareStrings(t, prelude + `
export function oldValue(): string {
  const p = new P(); const m = new Map([['a', p]]);
  const g = (): number => { p.n = 100; return 5; }; const h = (): string => { p.s = 'zzz'; return 'b'; };
  m.get('a')!.n += g(); m.get('a')!.s += h();
  return p.n + p.s;
}
export function replacedEntry(): string {
  const p = new P(); const m = new Map([['a', p]]);
  const g = (): number => { m.set('a', new P(70)); return 5; };
  m.get('a')!.n += g();
  return p.n + ' ' + m.get('a')!.n;
}
export function replacedField(): string {
  class O { p = new P(); q = new P(8); constructor() { this.p.n += 2; } go(): void { this.p.n += this.swap(); this.p.n++; } swap(): number { this.p = this.q; return 5; } }
  const o = new O(), old = o.p;
  o.go();
  return old.n + ' ' + o.p.n;
}
export function getter(): string {
  log = '';
  const p = new P(); class H { get p(): P { log += 'g'; return p; } } const h = new H();
  h.p.n += 3; h.p.n++; h.p.o ??= 4; h.p.o ??= 5;
  return log + p.n + p.o;
}
export function replacedLocal(): string {
  let o = new P(); const old = o, b = new P(10), c = new P(20);
  o.n += (o = b, 5); o.n = (o = c, 6); o.o ??= (o = old, 7); const z = o.n += (o = b, 8);
  return old.n + ' ' + b.n + ' ' + c.n + c.o + z;
}
`, ['oldValue', 'replacedEntry', 'replacedField', 'getter', 'replacedLocal']));

test('chained assignments keep the objects and values first read', t => compareStrings(t, prelude + `
export function list(): string {
  const first = new P(0); let tail = first;
  for (let i = 1; i < 4; i++) tail.next = tail = new P(i);
  let out = '';
  for (let x: P | undefined = first; x; x = x.next) out += x.n;
  return out;
}
export function captured(): string {
  let a = new P(1); const was = a, c = new P(3);
  const g = (): number => { a = new P(50); return 9; };
  a.n = c.n = g();
  const then = a; const z = a.n = g();
  return was.n + ' ' + then.n + ' ' + a.n + ' ' + c.n + z;
}
let cur = new P(3);
export function state(): string {
  const was = cur, c = new P(); const g = (): number => { cur = new P(50); return 9; };
  cur.n = c.n = g();
  return was.n + ' ' + cur.n + ' ' + c.n;
}
export function compound(): string {
  let n = 1; n += n += 5;
  let m = 1; const g = (): number => { m = 100; return 1; }; m += n += g();
  const p = new P(); const h = (): number => { p.n = 100; return 1; }; p.n += n += h();
  const a = [1, 2, 3, 4]; let j = 1; a[j]! += j += 1;
  return [n, m, p.n, j].join() + a.join();
}
`, ['list', 'captured', 'state', 'compound']));

test('updates as values, in loops and in function bodies', t => compareStrings(t, prelude + `
export function values(): string {
  log = '';
  const p = new P(); const g = (): P => { log += 'G'; return p; };
  const a = g().n -= r(), b = g().n++, c = ++g().n, d = g().n **= r();
  const e = g().o ??= r(), f = g().o ??= r(5), h = g().n ||= r(7), i = g().n &&= r(9), j = g().s ||= 'x', k = g().b &&= false;
  const l = (g().next ??= new P(7)).n, m = (g().next ??= new P(8)).n;
  return log + [a, b, c, d, e, f, h, i, j, k, l, m, p.n, p.o].join();
}
export function positions(): string {
  log = '';
  const m = new Map([['a', new P(0)]]); const c = m.size > 0;
  c && (m.get(key())!.n += r()); c || (m.get(key())!.n += r()); c ? m.get(key())!.n++ : m.get(key())!.n--;
  r(), m.get(key())!.n += r();
  for (; m.get('a')!.n < 12; m.get('a')!.n += 2) { if (m.get('a')!.n === 7) continue; log += m.get('a')!.n; }
  [1, 2].forEach(x => m.get('a')!.n += x); const h = (x: number): void => { m.get('a')!.n += x; }; h(9);
  if ((m.get('a')!.n -= 2) > 2) log += 'y';
  return log + [1, 2].map(x => m.get('a')!.n += x).join() + \`\${m.get('a')!.n *= 2}\`;
}
`, ['values', 'positions']));

const missing = `
  try { m.get(key())!.n = r(); } catch (e) { log += (e as Error).message; }
  try { m.get(key())!.n += r(); } catch (e) { log += (e as Error).message; }
  try { m.get(key())!.n++; } catch (e) { log += (e as Error).message; }
  try { m.get(key())!.o ??= r(); } catch (e) { log += (e as Error).message; }
  try { const z = m.get(key())!.n += r(); log += z; } catch (e) { log += (e as Error).message; }
  try { d[key()]!.n = r(); } catch (e) { log += (e as Error).message; }
  try { d[key()]!.n -= r(); } catch (e) { log += (e as Error).message; }
  try { d[key()]!.tags = ['x'].map(x => x + r()); } catch (e) { log += (e as Error).message; }
  try { a[r()]!.n = r(); } catch (e) { log += (e as Error).message; }
  try { a[r()]!.n -= r(); } catch (e) { log += (e as Error).message; }
  try { try { d['q']!.n = r(); } finally { log += 'F'; } } catch (e) { log += (e as Error).message; }
`;

test('writes through a missing entry evaluate the value, then throw', t => compareStrings(t, prelude + `
export function asserted(): string {
  log = '';
  const m = new Map<string, P>(), d: Record<string, R> = {}, a: P[] = [];
  ${missing}
  return log;
}
export function deleted(): string {
  log = '';
  const row: Record<symbol, P> = {}, d: Record<string, P> = {};
  row[sym] = new P(); d['a'] = new P();
  try { delete row[sym]; row[sym].n = r(); } catch (e) { log += (e as Error).message; }
  try { const z = row[sym]!.n = r(); log += z; } catch (e) { log += (e as Error).message; }
  try { row[sym]!.next = new P(r()); } catch (e) { log += (e as Error).message; }
  try { row[sym]!.n += r(); } catch (e) { log += (e as Error).message; }
  try { delete d['a']; d['a'].n = r(); } catch (e) { log += (e as Error).message; }
  d['a'] = new P(4);
  try { delete d['a']; d['a']!.n = r(); } catch (e) { log += (e as Error).message; }
  row[sym] = new P(4);
  try { row[sym].n = r(); row[sym].n *= r(8); } catch (e) { log += (e as Error).message; }
  return log + row[sym].n;
}
export function throwing(): string {
  log = '';
  const m = new Map([['a', new P()]]); const bad = (): number => { throw new Error('bad'); };
  try { m.get('a')!.n += bad(); } catch (e) { log += (e as Error).message; }
  try { m.get('b')!.n = bad(); } catch (e) { log += (e as Error).message; }
  try { m.get('a')!.o ??= bad(); } catch (e) { log += (e as Error).message; }
  return log + m.get('a')!.n + m.get('a')!.o;
}
`, ['asserted', 'deleted', 'throwing']));

test('entries read without noUncheckedIndexedAccess', t => compareStrings(t, prelude + `
export function unchecked(): string {
  log = '';
  const d: Record<string, P> = {}, a: P[] = [], row: Record<symbol, P> = {}, n: Record<string, P | null> = { a: null };
  try { d[key()].n -= r(); } catch (e) { log += (e as Error).message; }
  try { d.x.n--; } catch (e) { log += (e as Error).message; }
  try { d.x.n = r(); } catch (e) { log += (e as Error).message; }
  try { const z = d.x.n = r(); log += z; } catch (e) { log += (e as Error).message; }
  try { d.x.o ||= r(); } catch (e) { log += (e as Error).message; }
  try { log += d.x.s.length; } catch (e) { log += (e as Error).message; }
  try { a[r()].n -= r(); } catch (e) { log += (e as Error).message; }
  try { a[r()].n = r(); } catch (e) { log += (e as Error).message; }
  try { log += a[r()].n; } catch (e) { log += (e as Error).message; }
  try { row[sym].n -= r(); } catch (e) { log += (e as Error).message; }
  try { row[sym].n = r(); } catch (e) { log += (e as Error).message; }
  try { n['a']!.n = r(); } catch (e) { log += (e as Error).message; }
  a.push(new P()); d.x = new P();
  try { a[0].n++; a[0].n -= r(); d.x.s += r(); d.x.n = r(); } catch (e) { log += (e as Error).message; }
  return log + a[0].n + d.x.s + d.x.n;
}
`, ['unchecked'], {}, false, { noUncheckedIndexedAccess: false }));

test('awaited and yielded right sides', t => compareAwaited(t, `
class P { n = 1; s = 'a'; o: number | undefined = undefined; constructor(n = 1) { this.n = n; } }
let log = '';
const sym = Symbol('s');
const r = async (v = 2): Promise<number> => { log += 'R'; await Promise.resolve(); log += 'r'; return v; };
const key = (): string => { log += 'K'; return 'a'; };
export async function awaited(): Promise<string> {
  log = '';
  const m = new Map([['a', new P()]]); const old = m.get('a')!;
  void Promise.resolve().then(() => { old.n = 50; m.set('a', new P(9)); });
  m.get(key())!.n += await r();
  m.get(key())!.o ??= await r(); m.get(key())!.o ??= await r(5); m.get(key())!.s += await r();
  const z = m.get(key())!.n += await r(), y = m.get(key())!.o ??= await r(6);
  return log + old.n + ' ' + m.get('a')!.n + m.get('a')!.s + z + y;
}
export async function missing(): Promise<string> {
  log = '';
  const row: Record<symbol, P> = {}, d: Record<string, P> = {};
  row[sym] = new P(); delete row[sym];
  try { row[sym].n = await r(); } catch (x) { log += (x as Error).message; }
  try { d['q']!.n = await r(); } catch (x) { log += (x as Error).message; }
  try { d['q']!.n += await r(); } catch (x) { log += (x as Error).message; }
  return log;
}
function* gen(m: Map<string, P>): Generator<number, void, number> { m.get(key())!.n += yield 1; m.get(key())!.n++; yield m.get('a')!.n; }
export async function yielded(): Promise<string> {
  log = '';
  const m = new Map([['a', new P()]]); const g = gen(m);
  g.next(); m.get('a')!.n = 100;
  return log + g.next(5).value;
}
`, ['awaited', 'missing', 'yielded']));

test('forms that still fail', t => rejects(t, [
  ['an accessor', `
export function f(): number { class H { v = 1; get p(): number { return this.v; } set p(x: number) { this.v = x; } } const h = [new H()]; h[0]!.p += 3; return h[0]!.v; }`,
  /compound assignment through an accessor is unsupported/u],
  ['a field the assertion may find missing, inside try', `
export function f(): number { const m = new Map([['a', new P()]]); try { m.get('a')!.o! += 2; } catch { return 1; } return 2; }`,
  /a non-null assertion inside a try block with a catch clause is unsupported/u],
], prelude));
