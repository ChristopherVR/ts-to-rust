// The order of keys where spreads bring keys that the types do not fix.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('conditional, optional and later spreads put each key where JavaScript first writes it', t => compareStrings(t, `
interface P { a?: number; b?: number; c?: number; d?: number }
interface M extends P { list?: number[] }
let calls = 0;
const flag = (n: number) => { calls++; return n % 2 === 1; };
function lit(n: number, p: P, q: P): P { return { ...p, ...(flag(n) ? { d: n } : {}), ...(n > 2 ? { b: 1, a: 2 } : { a: 3 }), c: 9, ...q }; }
function two(n: number, p: P, q: P, r?: P): P { return { ...(n % 2 ? p : q), ...r, ...(n > 3 ? { c: 5 } : {}) }; }
function opt(p: P | undefined, q: P): P { return { ...p, ...q, d: 1 }; }
function live(m: M, n: number): M { const back = { ...m, ...(touch(m) ? { b: n } : {}), c: n }; return back; }
function touch(m: M): boolean { m.d = 4; m.a = 1; return m.b === undefined; }
export function main(): string {
  const ps: P[] = [{}, { a: 1 }, { d: 1, a: 2 }, { b: 1, a: 2, d: 3 }, { c: 1, b: 2 }, { d: 9, c: 8, b: 7, a: 6 }];
  const out: string[] = [];
  for (const p of ps) for (const q of ps) { for (const n of [1, 2, 3, 4]) out.push(JSON.stringify(lit(n, p, q)) + Object.keys(two(n, p, q)).join() + JSON.stringify(two(n, q, p, ps[n]))); out.push(JSON.stringify(opt(p, q)) + JSON.stringify(opt(undefined, q))); }
  const ms: M[] = [{ list: [1] }, { b: 2, a: 1 }, { d: 3, list: [2], c: 1 }];
  for (const m of ms) out.push(JSON.stringify(live(m, 7)), JSON.stringify(m), JSON.stringify(live(m, 8)));
  let h = 0; for (const s of out) for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h + ' ' + calls + '\\n' + out.slice(0, 6).join('\\n') + '\\n' + out.slice(-9).join('\\n');
}
`, ['main']));

test('a key written over a spread that may lack it comes after the others', t => compareStrings(t, `
interface P { a?: number; b?: number; c?: number; z: number }
const put = (p: P): P => ({ ...p, b: 9 });
const put2 = (p: P): P => ({ ...p, c: 7, a: 8 } as P);
const less = (p: P): P => { const { b: _b, ...rest } = p; return rest; };
export function main(): string {
  const xs: P[] = [{ a: 1, z: 0 }, { z: 0, b: 2, a: 1 }, { b: 1, c: 2, z: 3 }, { z: 1 }];
  const out: string[] = [];
  for (const x of xs) { const y = put(x); out.push(JSON.stringify(y), JSON.stringify(put2(x)), JSON.stringify(put(less(x))), JSON.stringify(less(put(x))), JSON.stringify(less(x)), Object.keys(put(put2(x))).join()); }
  return out.join('\\n');
}
`, ['main']));

test('keys left out by object rest and written again come last', t => compareStrings(t, `
interface Spec { fill?: string; w: number; text?: string[]; kids?: Spec[] }
function f(s: Spec, c: { fill?: string | null; text?: string[] }): Spec {
  let spec: Spec = { ...s };
  if (c.fill !== undefined) { const { fill: _old, ...rest } = spec; spec = c.fill ? { ...rest, fill: c.fill } : rest; }
  if (c.text) { const { text: _old, ...rest } = spec; spec = c.text.some(Boolean) ? { ...rest, text: c.text } : rest; }
  return spec; }
export function main(): string { const s: Spec = { w: 3, fill: 'old', text: ['a'] }; return [f(s, { text: ['b'] }), f(s, { fill: 'r' }), f(s, { fill: null, text: ['c'] }), f(s, { fill: 'q', text: [] }), f({ w: 1 }, { text: ['q'], fill: 'a' })].map(x => JSON.stringify(x)).join('\\n'); }
`, ['main']));
