// Properties and fields of type `T | null | undefined`: reads TypeScript narrowed, spreads that may
// lack them, and class fields that start without a value.
import test from 'node:test';
import { matchesNode } from './support/packages.mjs';

test('a spread keeps earlier values where a field that may be null is missing', async t => {
  await matchesNode(t, [], `
type N = { b?: number | null; c?: string | null };
type R = { b: number | null; c: string | null };
type W = { b?: number | null | undefined; c?: string | null };
const show = (v: { b?: number | null; c?: string | null }) => \`\${v.b === null ? 'null' : v.b} \${v.c === null ? 'null' : v.c} \${v.c ? v.c.length : 'none'} \${v.b != null ? v.b.toFixed(1) : '-'}\`;
const opt = (n: number): N | undefined => n === 0 ? undefined : n === 1 ? {} : n === 2 ? { b: null } : { b: 7, c: 'x' };
const def = (n: number): N => opt(n) ?? {};
function sure(s: N): R { return { b: 6, c: 'k', ...s } as R; }
function sureW(s: N): W { return { b: 6, c: 'k', ...s }; }
function maybe(s: N | undefined): W { return { b: 6, c: 'k', ...s }; }
function maybeNew(s: N | undefined): W { return { c: null, ...s }; }
function maybeR(s: N | undefined): R { return { b: 6, c: 'k', ...s }; }
export function main(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3]) out.push(show(sure(def(n))), show(sureW(def(n))), show(maybe(opt(n))), show(maybeNew(opt(n))), show(maybeR(opt(n))));
  return out.join('\\n');
}
`, []);
});

test('properties that may be null or missing narrow as they are tested', async t => {
  await matchesNode(t, [], `
interface Box { u?: string | number | null; list?: string[] | null; o?: { n: number } | null; k?: 'a' | 'b' | null }
class Held { u?: string | number | null; c?: string | null; constructor(u?: string | number | null, c?: string | null) { this.u = u; this.c = c; } }
const text = (b: Box): string => [
  b.u === null ? 'null' : b.u === undefined ? 'undef' : typeof b.u === 'string' ? b.u.toUpperCase() : b.u.toFixed(2),
  typeof b.u === 'number' ? b.u + 1 : 'nan',
  b.list === null ? 'null' : b.list === undefined ? 'undef' : b.list.join('+'),
  b.list ? b.list.length : -1, b.list?.length ?? 'none',
  b.o === undefined ? 'undef' : b.o === null ? 'null' : b.o.n, b.o && b.o.n,
  b.k === null ? 'null' : b.k ?? 'dflt', b.k === undefined ? 'u' : b.k === 'a' ? 'A' : String(b.k),
].join();
const held = (h: Held): string => \`\${h.c === null ? 'null' : h.c === undefined ? 'undef' : h.c + h.c.length} \${
  h.u === null ? 'null' : h.u === undefined ? 'undef' : typeof h.u === 'string' ? h.u.length : h.u * 2}\`;
export function main(): string {
  const all: Box[] = [{}, { u: null, list: null, o: null, k: null }, { u: 'x', list: ['p', 'q'], o: { n: 3 }, k: 'a' }, { u: 5, list: [], o: { n: 0 }, k: 'b' },
    { u: undefined, list: undefined, o: undefined, k: undefined }];
  return [...all.map(text), held(new Held()), held(new Held(null, null)), held(new Held('abc', '')), held(new Held(4, 'zz'))].join('\\n');
}
`, []);
});

test('class fields that may be null start undefined and take every value', async t => {
  await matchesNode(t, [], `
class Held {
  u?: string | number | null; c?: string | null; n: number | null | undefined; #p?: boolean | null;
  constructor(u?: string | number | null, c?: string | null, p?: boolean | null) { this.u = u; this.c = c; this.#p = p; }
  static s?: string | number | null;
  set(u?: string | number | null): this { this.u = u; return this; }
  get p(): string { return this.#p === null ? 'null' : this.#p === undefined ? 'undef' : String(!this.#p); }
}
const held = (h: Held): string => \`\${h.c === null ? 'null' : h.c === undefined ? 'undef' : h.c + h.c.length} \${
  h.u === null ? 'null' : h.u === undefined ? 'undef' : typeof h.u === 'string' ? h.u.length : h.u * 2} \${h.p} \${h.n === undefined}\`;
export function main(): string {
  const a = Held.s === undefined; Held.s = null; const b = Held.s === null; Held.s = 'q';
  const made = new Held(null, null, null);
  return [String(a), String(b), String(Held.s), held(new Held()), held(made), held(new Held('abc', '', true)), held(new Held(4, 'zz', false)), held(made.set('four')), held(made.set()), held(made.set(null))].join('\\n');
}
`, []);
});
