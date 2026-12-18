// Properties an object has beyond the type it is used as: JavaScript keeps them, so JSON.stringify,
// enumeration, spreads, object rest, `in` and console output see them through the narrower type.
import test from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('JSON.stringify writes properties the type does not declare', async t => {
  await compareStrings(t, `
type R = { a: number };
type Outer = { items: R[]; name: string };
const show = (r: R): string => JSON.stringify(r);
function returned(): R { const x = { a: 1, z: 2 }; return x; }
export function single(): string {
  const last = { a: 1, z: 2 };
  const first = { z: 'q', a: 1 };
  const local: R = last;
  return JSON.stringify(returned()) + show(last) + show(first) + JSON.stringify(local) + JSON.stringify(first) + show({ a: 7 });
}
export function nested(): string {
  const source = { name: 'o', items: [{ a: 1, x: 'a' }, { a: 2, x: 'b' }], extra: true };
  const o: Outer = source;
  return JSON.stringify(o) + JSON.stringify(o.items[1]!);
}
export function held(): string {
  const x = { a: 1, list: [1, 2], when: new Date(0), deep: { q: [true] } };
  const map = new Map<string, R>();
  map.set('k', x);
  const dict: Record<string, R> = { k: { a: 3 } };
  const list: R[] = [x, { a: 4 }];
  return JSON.stringify(map.get('k')!) + JSON.stringify(dict) + JSON.stringify(list, null, 1);
}
export function callbacks(): string {
  const mapped = [1, 2].map((n): R => { const x = { a: n, odd: n % 2 === 1 }; return x; });
  const kept = mapped.filter(r => r.a > 1);
  const folded = [1, 2].reduce<R[]>((all, n) => { const x = { a: n, s: 's' + n }; all.push(x); return all; }, []);
  return JSON.stringify(mapped) + JSON.stringify(kept) + JSON.stringify(folded);
}
let calls = 0;
function counted(): { a: number; z: number } { calls++; return { a: calls, z: calls * 10 }; }
export function once(): string { const r: R = counted(); return JSON.stringify(r) + String(calls); }
`, ['single', 'nested', 'held', 'callbacks', 'once']);
});

test('undeclared properties of several types, null, undefined and missing', async t => {
  await compareStrings(t, `
type R = { a: number };
const json = (r: R): string => JSON.stringify(r);
const keys = (r: R): string => Object.keys(r).join() + String('z' in r) + String(Object.hasOwn(r, 'z'));
export function types(): string {
  const none = { a: 1, z: null };
  const num = { a: 2, z: 5 };
  const text = { z: 'q', a: 3 };
  const maybe: { a: number; z: boolean | undefined } = { a: 4, z: undefined };
  return json(none) + json(num) + json(text) + json(maybe) + json({ a: 5 });
}
export function presence(): string {
  const set = { a: 1, w: undefined, z: undefined };
  const missing = { a: 2 };
  const first = { z: 1, a: 3 };
  return keys(set) + keys(missing) + keys(first);
}
`, ['types', 'presence']);
});

test('undeclared properties through spreads, rest and wider types', async t => {
  await compareStrings(t, `
type R = { a: number };
type Two = { a: number; c: number };
function without(r: Two): { c: number } { const { a, ...rest } = r; return a > 0 ? rest : { c: 0 }; }
export function spread(): string {
  const x = { a: 1, z: 2 };
  const y = { a: 3, w: 4 };
  const r: R = x;
  const q: R = y;
  const s = { ...r, b: 1 };
  const narrower: { b: number } = s;
  return JSON.stringify([s, { ...q, b: 2 }]) + JSON.stringify(narrower) + Object.keys({ ...r }).join();
}
export function rest(): string {
  const x = { z: 9, a: 1, c: 2 };
  return JSON.stringify(without(x)) + JSON.stringify(without({ a: 1, c: 3 }));
}
`, ['spread', 'rest']);
  await compareStrings(t, `
type R = { a: number };
type Optional = { a: number; b?: number };
export function read(): string {
  const x = { a: 1, b: 7 };
  const r: R = x;
  const direct: Optional = r;
  const copied: Optional = { ...r };
  const over = { b: 3, ...r };
  return [direct.b, copied.b, over.b].join();
}
`, ['read']);
});

test('undeclared properties of class fields, optional values and generic code', async t => {
  await compareStrings(t, `
type R = { a: number };
type Box<T> = { v: T };
class Holder { constructor(public r: R) {} show(): string { return JSON.stringify(this.r); } }
const boxed = <T,>(b: Box<T>): string => JSON.stringify(b);
function wrap<T>(v: T): { v: T } { return { v }; }
const bounded = <T extends R>(r: T): string => JSON.stringify(r);
export function kept(): string { const x = { a: 1, z: 'h' }; return new Holder(x).show(); }
export function optional(): string {
  const x = { a: 1, z: 2 };
  const pick = (c: boolean): R | undefined => c ? x : undefined;
  return JSON.stringify([pick(true), pick(false)]);
}
export function generic(): string {
  const n = { v: 1, w: 's' };
  const s = { v: 'q', w: 2 };
  const x = { a: 1, z: 2 };
  return boxed<number>(n) + boxed<string>(s) + JSON.stringify(wrap<R>(x)) + bounded({ a: 1, y: 2 });
}
`, ['kept', 'optional', 'generic']);
});

test('undeclared properties of awaited values', async t => {
  await compareAwaited(t, `
type R = { a: number };
async function load(): Promise<R> { const x = { a: 1, z: 2 }; return x; }
export const awaited = async (): Promise<string> => JSON.stringify(await load());
export const chained = async (): Promise<string> => load().then(r => Object.keys(r).join());
`, ['awaited', 'chained']);
});

test('undeclared properties in console output, dynamic values and module data', async t => {
  await matchesNode(t, `
type R = { a: number };
type P = { p: number };
const rows = [{ a: 1, z: 2 }, { a: 2, z: 3 }];
const data: readonly R[] = rows;
// The constant \`r\` and the type \`R\` have the same name in Rust.
const r: R = { a: 9 };
export const log = (): string => { const x = { p: 1, z: { k: 'v' } }; const n: P = x; console.log(n); return ''; };
export const dynamic = (): string => { const x = { a: 1, z: 2 }; const n: R = x; const u: unknown = n; return JSON.stringify(u); };
export const modules = (): string => JSON.stringify(data) + JSON.stringify(r);
export const entries = (): string => { const x = { z: 4, a: 1 }; const n: R = x; return Object.entries(n).map(([k, v]) => k + v).join(); };
`);
});

test('undeclared properties the compiled code cannot carry fail at conversion', t => rejects(t, [
  ['deep equality', `
export function f(): boolean { const x = { a: 1, z: 2 }; const r: R = x; return isDeepStrictEqual(r, { a: 1 }); }
`, /does not declare/u],
  ['a spread replacing a value of another type', `
export function f(): string { const x = { a: 1, b: 'yes' }; const r: R = x; const s = { b: 3, ...r }; return String(s.b) + isDeepStrictEqual(1, 2); }
`, /does not declare/u],
  ['one property of types no union holds', `
const show = (r: R): string => JSON.stringify(r);
export function f(): string { const x = { a: 1, z: 2 }; const y = { a: 1, z: [1] }; return show(x) + show(y) + isDeepStrictEqual(1, 2); }
`, /property z of different types/u],
], `import { isDeepStrictEqual } from 'node:util';
type R = { a: number };
`));
