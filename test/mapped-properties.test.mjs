// Object.fromEntries(Object.entries(o).map(...)) as the type of o: a copy whose own properties are changed in order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, workspace } from './support/compare.mjs';

test('a generic helper used for several types', t => compareStrings(t, `
interface C { blocks: string[]; note?: string }
interface Slots { default?: C; first?: C; even?: C }
type Kind = 'sep' | 'cont';
interface M { headers?: Slots; seps?: Record<string, { blocks: string[]; k: number }>; part?: Partial<Record<Kind, { blocks: string[] }>> }
function mapDoc(m: M, f: (b: string[]) => string[]): M {
  const slots = <T extends object>(value: T): T =>
    Object.fromEntries(Object.entries(value as Record<string, { blocks: string[] } | undefined>).map(([key, content]) => [key, content ? { ...content, blocks: f(content.blocks) } : content])) as T;
  return { ...m, ...(m.headers ? { headers: slots(m.headers) } : {}), ...(m.seps ? { seps: Object.fromEntries(Object.entries(m.seps).map(([kind, note]) => [kind, { ...note, blocks: f(note.blocks) }])) } : {}) };
}
export function main(): string {
  const m: M = { headers: { even: { blocks: ['e'] }, default: { note: 'n', blocks: ['d'] } }, seps: { b: { blocks: ['1'], k: 1 }, a: { k: 2, blocks: [] } } };
  const r = mapDoc(m, b => b.map(x => x + '!'));
  r.headers!.even!.blocks.push('late');
  return JSON.stringify(r) + JSON.stringify(m) + JSON.stringify(mapDoc({}, b => [...b])) + Object.keys(mapDoc({ headers: {} }, b => [...b]).headers!).length;
}
`, ['main']));

test('copies of properties in literals, results and conditional spreads', t => compareStrings(t, `
interface C { blocks: string[]; note?: string }
interface Slots { default?: C; first?: C; even?: C }
interface M { id: string; seps?: { a?: C; b?: C }; sizes: { w: number; h: number } }
let n = 0;
const bump = (m: M, f: (b: string[]) => string[]): M => ({ ...m,
  ...(m.seps ? { seps: Object.fromEntries(Object.entries(m.seps).map(([k, c]) => [k, { ...c, blocks: f(c.blocks) }])) } : {}),
  sizes: Object.fromEntries(Object.entries(m.sizes).map(([k, v]) => [k, v * 2 + ++n])) as M['sizes'] });
function change(s: Slots): Slots { const extra = 'x'; return Object.fromEntries(Object.entries(s).map(([name, c]) => [name, { ...c, note: name + extra }])) as Slots; }
export function main(): string {
  const m: M = { sizes: { h: 1, w: 2 }, id: 'i', seps: { b: { blocks: ['1'] }, a: { note: 'q', blocks: [] } } };
  const r = bump(m, b => b.map(x => x + '!' + ++n)), e = bump({ id: 'e', sizes: { w: 0, h: 0 } }, b => [...b]);
  
  r.seps!.b!.blocks.push('late');
  return JSON.stringify([r, m, e]) + n + JSON.stringify(change({ first: { blocks: [] }, default: { blocks: [], note: 'n' } })) + JSON.stringify(change({}));
}
`, ['main']));

test('values are read before the callback changes the object', t => compareStrings(t, `
interface C { n: number; tag?: string }
interface S { a?: C; b?: C; c?: C }
interface Holder { s: S }
export function main(): string {
  const h: Holder = { s: { c: { n: 1 }, a: { n: 2 }, b: { n: 3 } } }; const seen: string[] = [];
  const out: S = Object.fromEntries(Object.entries(h.s).map(([k, v]) => [k, (h.s.b = { n: 100 }, h.s.a = { n: 50 }, seen.push(k), { ...v, tag: k + seen.length })])) as S;
  const same = Object.fromEntries(Object.entries(h.s).map(([k, v]) => [k, v])) as S; same.b!.n++;
  const fns: (() => string)[] = [];
  const again = Object.fromEntries(Object.entries(h.s).map(([k, v]) => [k, (fns.push(() => k + v.n), v)])) as S; again.a!.n = 7;
  return JSON.stringify([out, h, same, again]) + seen.join() + fns.map(f => f()).join() + (same.b === h.s.b);
}
`, ['main']));

test('in switch clauses, branches and loops, with names that shadow others', t => compareStrings(t, `
interface C { n: number; tag?: string }
interface S { a?: C; b?: C }
const tag = 'outer', x = 'X';
function pick(kind: number, s: S): S {
  switch (kind) {
    case 1: { return s; }
    case 2: const tag = 'inner'; return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v, tag }])) as S;
    default: if (kind > 5) return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v, tag: tag2() + k }])) as S;
  }
  return Object.fromEntries(Object.entries(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v, n: v.n * 10 }])) as S).map(([k, v]) => [k, { ...v, n: v.n + 1 }])) as S;
}
function tag2(): string { return tag; }
export function main(): string {
  const s: S = { b: { n: 1 }, a: { n: 2, tag: 't' } };
  const out = [1, 2, 9, 3].map(kind => pick(kind, s));
  for (const x of ['p', 'q']) { out.push(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v, tag: x }])) as S); }
  return JSON.stringify(out) + (out[0] === s) + x;
}
`, ['main']));

test('as the only statement of a loop', t => compareStrings(t, `
interface C { n: number; tag?: string }
interface S { a?: C; b?: C }
const x = 'X';
export function main(): string {
  const s: S = { b: { n: 1 }, a: { n: 2, tag: 't' } }; const out: S[] = [];
  for (const x of ['p', 'q']) out.push(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v, tag: x }])) as S);
  return JSON.stringify(out) + x;
}
`, ['main']));

test('an object with properties its type does not declare is refused', t => {
  const { write, compile } = workspace(t);
  write('entry.ts', `interface Item { n: number }
interface Slots { a?: Item; b?: Item }
const change = (s: Slots): Slots => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v, n: 1 }])) as Slots;
export function main(): string {
  const wide = { a: { n: 2 }, other: { n: 3 } };
  return JSON.stringify(change(wide));
}`);
  const { status } = compile();
  assert.notEqual(status, 0);
});
