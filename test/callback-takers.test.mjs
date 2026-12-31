// Functions that take callbacks, used as values themselves.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('callback takers in tables, results and arguments', t => compareStrings(t, `
type F = (x: number) => number;
type Walk = (xs: number[], f: F, g?: (n: number, i: number) => string) => string[];
const run = (xs: number[], f: F): string[] => xs.map(x => String(f(x)));
function each(xs: number[], f: F, g?: (n: number, i: number) => string): string[] { return xs.map((x, i) => g ? g(f(x), i) : f(x) + ':' + i); }
function guard(xs: number[], f: F): string[] { if (!xs.length) throw new RangeError('empty'); return xs.map(x => { if (x > 8) throw new Error('big ' + x); return '' + f(x); }); }
const TABLE: Record<string, (xs: number[], f: F) => string[]> = { run, guard };
function use(w: Walk, xs: number[], f: F): string { try { return w(xs, f).join() + w(xs, f, n => 'g' + n).join(); } catch (e) { return String(e); } }
function pick(k: string): (xs: number[], f: F) => string[] { return TABLE[k] ?? run; }
export function main(): string {
  let total = 0; const add: F = x => { total += x; if (total > 1000) throw new Error('total'); return total; };
  const out = [use(run, [1, 2], add), use(each, [3], add), use(guard, [], add), use(guard, [9], add), use(guard, [4], add), pick('guard')([5], add).join(), pick('?')([6], add).join()];
  out.push(use(each, [900], add), String(total));
  return out.join('\\n');
}
`, ['main']));

test('a callback taker as a default and an argument', t => compareStrings(t, `
interface P { type: 'p'; id: string }
export function mapB(blocks: P[], map: (p: P) => P): P[] { return blocks.map(b => b.id === 'x' ? b : map(b)); }
export function mapDeep(blocks: P[], map: (p: P) => P): P[] { return [...blocks].reverse().map(map); }
export function mapDoc(m: { blocks: P[]; notes?: { blocks: P[] }[] }, map: (p: P) => P, mapBlocks: typeof mapB = mapB) {
  return { ...m, blocks: mapBlocks(m.blocks, map), ...(m.notes ? { notes: m.notes.map(n => ({ ...n, blocks: mapBlocks(n.blocks, map) })) } : {}) };
}
export function main(): string {
  const m = { blocks: [{ type: 'p' as const, id: 'a' }, { type: 'p' as const, id: 'x' }], notes: [{ blocks: [{ type: 'p' as const, id: 'n' }] }] };
  let n = 0; const up = (p: P): P => ({ ...p, id: p.id + ++n });
  return JSON.stringify(mapDoc(m, up)) + JSON.stringify(mapDoc(m, up, mapDeep)) + JSON.stringify(m);
}
`, ['main']));

test('callbacks passed on through function values', t => compareStrings(t, `
interface P { type: 'p'; id: string }
export function mapB(blocks: P[], map: (p: P) => P): P[] { return blocks.map(b => b.id === 'x' ? b : map(b)); }
export function mapDeep(blocks: P[], map: (p: P) => P): P[] { return [...blocks].reverse().map(map); }
export function mapDoc(m: { blocks: P[]; notes?: { blocks: P[] }[] }, map: (p: P) => P, mapBlocks: typeof mapB = (b, f) => mapB(b, f)) {
  return { ...m, blocks: mapBlocks(m.blocks, map), ...(m.notes ? { notes: m.notes.map(n => ({ ...n, blocks: mapBlocks(n.blocks, map) })) } : {}) };
}
export function main(): string {
  const m = { blocks: [{ type: 'p' as const, id: 'a' }, { type: 'p' as const, id: 'x' }], notes: [{ blocks: [{ type: 'p' as const, id: 'n' }] }] };
  let n = 0; const up = (p: P): P => ({ ...p, id: p.id + ++n });
  return JSON.stringify(mapDoc(m, up)) + JSON.stringify(mapDoc(m, up, (b, f) => mapDeep(b, f))) + JSON.stringify(m);
}
`, ['main']));

test('callbacks that throw through a default', t => compareStrings(t, `
type P = { id: string };
function mapB(blocks: P[], map: (p: P) => P): P[] { return blocks.map(b => map(b)); }
function mapDeep(blocks: P[], map: (p: P) => P): P[] { return [...blocks].reverse().map(map); }
function mapDoc(m: P[], map: (p: P) => P, mapBlocks: typeof mapB = (b, f) => mapB(b, f)): P[] { return mapBlocks(m, map); }
export function main(): string { let n = 0; const up = (p: P): P => ({ ...p, id: p.id + ++n }); return JSON.stringify(mapDoc([{ id: 'a' }], up)); }
`, ['main']));

test('callbacks kept by function values', t => compareStrings(t, `
type P = { id: string };
function mapB(blocks: P[], map: (p: P) => P): P[] { return blocks.map(b => map(b)); }
function mapDoc(m: P[], map: (p: P) => P, mapBlocks: (b: P[], map: (p: P) => P) => P[]): P[] { return mapBlocks(m, map); }
export function main(): string {
  let n = 0; const up = (p: P): P => ({ ...p, id: p.id + ++n });
  return JSON.stringify(mapDoc([{ id: 'a' }], up, (b, f) => mapB(b, f)));
}
`, ['main']));
