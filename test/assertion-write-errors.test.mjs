// Writes through a failed non-null assertion inside a `try` block with a `catch` clause, compared
// with Node.js: `x!.f = value` evaluates the value, then throws "Cannot set properties of ...";
// compound assignments read first.
import { test } from 'node:test';
import { compareAwaited, compareStrings } from './support/compare.mjs';

test('a class field', t => compareStrings(t, `
class P { v = 1; s = 'a'; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { m.get('x')!.v = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('null and undefined', t => compareStrings(t, `
class P { v = 1; s = 'a'; n: P | null = null; w: P | null | undefined = null; }
export function f(): string {
  const p = new P(); let log = ''; const r = (): number => { log += 'R'; return 0; };
  try { p.n!.v = r(); } catch (e) { log += (e as Error).message; }
  try { p.w!.v = 3; } catch (e) { log += (e as Error).message; }
  try { p.w = undefined; p.w!.v = 3; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a record field', t => compareStrings(t, `
interface P { v: number; n?: P }
export function f(): string {
  const p: P = { v: 1 }; let log = ''; const r = (): number => { log += 'R'; return 0; };
  try { p.n!.v = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a setter', t => compareStrings(t, `
class P { _v = 1; set v(x: number) { this._v = x; } get v(): number { return this._v; } }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 0; };
  try { m.get('q')!.v = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a string literal key', t => compareStrings(t, `
interface P { v: number; n?: P }
export function f(): string {
  const p: P = { v: 1 }; let log = ''; const r = (): number => { log += 'R'; return 0; };
  try { p.n!['v'] = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('an assignment used as a value', t => compareStrings(t, `
class P { v = 1; s = 'a'; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; }; let y = 0;
  try { y = m.get('x')!.v = r(); } catch (e) { log += (e as Error).message; }
  return log + y;
}
`, ['f']));

test('a property of a property is read', t => compareStrings(t, `
class Q { v = 1; } class P { q = new Q(); }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { m.get('x')!.q.v = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a destructuring target', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; let w = 1;
  try { [m.get('x')!.v, w] = [4, 5]; } catch (e) { log += (e as Error).message; }
  return log + w;
}
`, ['f']));

test('an assigned value that throws', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { throw new Error('rhs'); };
  try { m.get('x')!.v = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a for...of target', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = '';
  try { for (m.get('x')!.v of [1]) log += 'b'; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('the body of an arrow function', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { [1].forEach(() => m.get('x')!.v = r()); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a loop update', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { for (let i = 0; i < 2; m.get('x')!.v = r()) i += 5; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('an argument', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { log += String(m.get('x')!.v = r()); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a condition', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { if ((m.get('x')!.v = r()) > 1) log += 'y'; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a returned assignment', t => compareStrings(t, `
class P { v = 1; }
function g(m: Map<string, P>, r: () => number): number { try { return m.get('x')!.v = r(); } catch (e) { return (e as Error).message.length; } }
export function f(): string { let log = ''; return String(g(new Map<string, P>(), () => { log += 'R'; return 2; })) + log; }
`, ['f']));

test('after &&', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; }; const t = log === '';
  try { t && (m.get('x')!.v = r()); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('after a comma', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { r(), m.get('x')!.v = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('an initializer', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { const z = m.get('x')!.v = r(); log += z; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('an element of a typed array', t => compareStrings(t, `
export function f(): string {
  const m = new Map<string, Float64Array>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { m.get('x')![0] = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('the length of an array', t => compareStrings(t, `
export function f(): string {
  const m = new Map<string, number[]>(); const s = [1]; m.set('a', s); s.push(1); let log = ''; const x = m.get('q');
  try { x!.length = 0; } catch (e) { log += (e as Error).message; }
  try { m.get('q')!.length = 0; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('lastIndex', t => compareStrings(t, `
export function f(): string {
  const m = new Map<string, RegExp>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { m.get('q')!.lastIndex = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('parentheses', t => compareStrings(t, `
class P { v = 1; }
export function f(): string {
  const m = new Map<string, P>(); let log = '';
  try { ((m.get('q'))!).v = 3; } catch (e) { log += (e as Error).message; }
  try { (m.get('q')!.v) = 3; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('compound assignments read first', t => compareStrings(t, `
export function f(): string {
  const m = new Map<string, Float64Array>(); let log = ''; const r = (): number => { log += 'R'; return 2; };
  try { m.get('x')![0]! += r(); } catch (e) { log += (e as Error).message; }
  try { m.get('x')![0]!++; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('null and undefined', t => compareStrings(t, `
class P { v = 1; q: string[] = []; n: P | null = null; w: P | null | undefined = null; }
export function f(): string {
  const p = new P(); let log = ''; const r = (): number => { log += 'R'; return 0; };
  try { p.n!.v = r(); } catch (e) { log += (e as Error).message; }
  try { log += p.n!.v; } catch (e) { log += (e as Error).message; }
  try { p.n!.q.push('a'); } catch (e) { log += (e as Error).message; }
  try { p.n!.q = ['a', String(r())]; } catch (e) { log += (e as Error).message; }
  try { p.w!.v = r(); } catch (e) { log += (e as Error).message; }
  try { p.w = undefined; p.w!.v = r(); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('a missing symbol entry TypeScript holds present', t => compareStrings(t, `
class P { v = 1; }
const sym = Symbol('s');
export function f(): string {
  const m: Record<symbol, P> = {}; const l: Record<symbol, number[]> = {}; l[sym] = []; m[sym] = new P(); let log = '';
  try { delete m[sym]; m[sym].v = 3; } catch (e) { log += (e as Error).message; }
  try { delete l[sym]; l[sym].length = 0; } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['f']));

test('kinds of assigned values, assigned or not', t => compareStrings(t, `
interface Q { a: number; l: number[] }
class P { q: Q = { a: 1, l: [] }; f: (x: number) => number = x => x; s = ''; l: number[] = []; o: P | undefined = undefined; }
export function f(): string {
  const m = new Map<string, P>(); m.set('a', new P()); let log = ''; const r = (): number => { log += 'R'; return 2; };
  for (const k of ['a', 'x']) {
    const list = [1, 2];
    try { m.get(k)!.q = { a: r(), l: [r()] }; } catch (e) { log += (e as Error).message; }
    try { m.get(k)!.f = x => x + 1; } catch (e) { log += (e as Error).message; }
    try { m.get(k)!.s = 't' + r() + k; } catch (e) { log += (e as Error).message; }
    try { m.get(k)!.l = list; } catch (e) { log += (e as Error).message; }
    try { m.get(k)!.l = [1, 2].map(x => x + r()); } catch (e) { log += (e as Error).message; }
    try { m.get(k)!.o = m.get('a'); } catch (e) { log += (e as Error).message; }
    try { m.get(k)!.o = new P(); } catch (e) { log += (e as Error).message; }
    try { m.get(k)!.s = m.get('zz')!.s; } catch (e) { log += (e as Error).message; }
    try { m.get(k)!.s = r() > 1 ? 'b' : 'c'; } catch (e) { log += (e as Error).message; }
  }
  const a = m.get('a')!;
  return log + a.q.a + a.f(1) + a.s + a.l.join() + String(a.o !== undefined);
}
`, ['f']));

test('an awaited value', t => compareAwaited(t, `
class P { v = 1; }
export async function f(): Promise<string> {
  const m = new Map<string, P>();
  let log = '';
  const r = async (): Promise<number> => { await Promise.resolve(); return 2; };
  try { m.get('x')!.v = await r(); } catch (e) { log += (e as Error).message; }
  m.set('x', new P());
  try { m.get('x')!.v = await r(); } catch (e) { log += (e as Error).message; }
  return log + m.get('x')!.v;
}
`, ['f']));

// A `try` block that calls a function value may run any function the program uses as a value.
const HELD = `
function first(xs: string[]): number { return xs[0]!.length; }
function safe<T>(run: () => T, other: T): T { try { return run(); } catch { return other; } }
class Runner {
  constructor(private step: (xs: string[]) => number) {}
  run(): string { try { return String(this.step([])); } catch (e) { return (e as Error).message; } }
}
export function values(): string {
  const table: Record<string, { n: number }> = {};
  const out: string[] = [];
  for (const run of [() => first([]), () => table['q']!.n]) {
    try { out.push(String(run())); } catch (e) { out.push((e as Error).name + ': ' + (e as Error).message); }
  }
  return out.join('|') + safe(() => table['q']!.n, -1) + new Runner(first).run();
}
`;

test('failed assertions in functions a try block calls as values throw', t => compareStrings(t, HELD, ['values']));
