import { test } from 'node:test';
import { compareAwaited, compareStrings } from './support/compare.mjs';

// A collection parameter a function keeps in more than one place, or reads after keeping it, is
// one object in JavaScript: a change made through any of the places shows in all of them
// (src/parameter-stores.mjs). Each of these programs once kept separate copies.
const PROGRAMS = [
  ['a parameter property and a field', `
class H { ys: number[]; constructor(public xs: number[]) { this.ys = xs; } }
export function run(): string { const h = new H([1]); h.xs.push(2); h.ys.push(3); return h.xs.join() + '|' + h.ys.join(); }
`],
  ['the caller keeps its array', `
class H { ys: number[]; constructor(private readonly xs: number[]) { this.ys = xs; } go(): string { return this.xs.join() + this.ys.join(); } }
export function run(): string { const a = [1]; const h = new H(a); a.push(4); return h.go(); }
`],
  ['a local alias', `
const seen: number[][] = [];
class H { constructor(public xs: number[]) { const l = xs; l.push(5); seen.push(l); } }
export function run(): string { seen.length = 0; const h = new H([1]); h.xs.push(2); return h.xs.join() + '|' + seen[0]!.join(); }
`],
  ['a Map', `
class H { m2: Map<string, number>; constructor(public m: Map<string, number>) { this.m2 = m; } }
export function run(): string { const h = new H(new Map()); h.m.set('a', 1); return String(h.m2.size); }
`],
  ['a closure over a parameter property', `
class H { f: () => number; constructor(public xs: number[]) { this.f = () => xs.length; } }
export function run(): string { const h = new H([1]); h.xs.push(2); return String(h.f()); }
`],
  ['a record', `
interface R { n: number }
class H { r2: R; constructor(public r: R) { this.r2 = r; } }
export function run(): string { const h = new H({ n: 1 }); h.r.n = 4; return String(h.r2.n) + (h.r === h.r2); }
`],
  ['changed under both names', `
class H { constructor(public xs: number[]) { xs.push(9); this.xs.push(8); } }
export function run(): string { const a = [1]; const h = new H(a); return h.xs.join() + a.join(); }
`],
  ['changed, then read', `
class H { n: number; constructor(public xs: number[]) { xs.push(9); this.n = this.xs.length; } }
export function run(): string { const h = new H([1]); return h.xs.join() + h.n; }
`],
  ['two fields', `
class H { a: number[]; b: number[]; constructor(xs: number[]) { this.a = xs; this.b = xs; } }
export function run(): string { const h = new H([1]); h.a.push(2); h.b.push(3); return h.a.join() + '|' + h.b.join(); }
`],
  ['read after a change', `
class H { a: number[]; n: number; constructor(xs: number[]) { this.a = xs; this.a.push(1); this.n = xs.length; } }
export function run(): string { const h = new H([1]); return h.a.join() + '|' + h.n; }
`],
  ['a field and a closure', `
class H { a: number[]; f: () => number; constructor(xs: number[]) { this.a = xs; this.f = () => xs.length; } }
export function run(): string { const h = new H([1]); h.a.push(2); return String(h.f()); }
`],
  ['two properties of a literal', `
interface P { a: number[]; b: number[] }
function mk(xs: number[]): P { return { a: xs, b: xs }; }
export function run(): string { const h = mk([1]); h.a.push(2); return h.a.join() + '|' + h.b.join(); }
`],
  ['stored and returned', `
const all: number[][] = [];
function reg(xs: number[]): number[] { all.push(xs); return xs; }
export function run(): string { const h = reg([1]); h.push(2); return h.join() + '|' + all[all.length - 1]!.join(); }
`],
  ['two fields of a method', `
class H { a: number[] = []; b: number[] = []; set(xs: number[]): void { this.a = xs; this.b = xs; } }
export function run(): string { const h = new H(); h.set([1]); h.a.push(2); return h.a.join() + '|' + h.b.join(); }
`],
  ['a parameter property read by the parameter name', `
class H { n: number; constructor(public xs: number[]) { this.xs.push(1); this.n = xs.length; } }
export function run(): string { const h = new H([1]); return h.xs.join() + '|' + h.n; }
`],
  ['a base class and its subclass', `
class B { constructor(public xs: number[]) {} } class D extends B { ys: number[]; constructor(xs: number[]) { super(xs); this.ys = xs; } }
export function run(): string { const h = new D([1]); h.xs.push(2); return h.xs.join() + '|' + h.ys.join(); }
`],
  ['a private field', `
class H { #a: number[]; constructor(public xs: number[]) { this.#a = xs; } go(): string { this.#a.push(3); return this.xs.join(); } }
export function run(): string { return new H([1]).go(); }
`],
  ['default param', `
class H { a: number[]; b: number[]; constructor(xs: number[] = []) { this.a = xs; this.b = xs; } }
export function run(): string { const h = new H(); h.a.push(2); const g = new H([1]); g.b.push(3); return h.b.join() + '|' + g.a.join(); }
`],
  ['rest param', `
class H { a: number[]; b: number[]; constructor(...xs: number[]) { this.a = xs; this.b = xs; } }
export function run(): string { const g = new H(1, 2); g.b.push(3); return g.a.join(); }
`],
  ['arrow', `
const mk = (xs: number[]) => ({ a: xs, b: xs });
export function run(): string { const g = mk([1]); g.b.push(3); return g.a.join(); }
`],
  ['inner arrow', `
export function run(): string { const mk = (xs: number[]) => ({ a: xs, b: xs }); const g = mk([1]); g.b.push(3); return g.a.join(); }
`],
  ['set', `
function mk(xs: Set<number>): { a: Set<number>; b: Set<number> } { return { a: xs, b: xs }; }
export function run(): string { const g = mk(new Set([1])); g.b.add(3); return String(g.a.size); }
`],
  ['dict', `
function mk(xs: Record<string, number>): { a: Record<string, number>; b: Record<string, number> } { return { a: xs, b: xs }; }
export function run(): string { const g = mk({ x: 1 }); g.b['q'] = 3; return Object.keys(g.a).join(); }
`],
  ['nested', `
class H { a: number[][]; f: number[]; constructor(xs: number[][]) { this.a = xs; this.f = xs[0]!; } }
export function run(): string { const g = new H([[1]]); g.a[0]!.push(3); return g.f.join(); }
`],
  ['callback elements', `
class H { a: number[][] = []; b: number[][] = []; all(xs: number[][]): void { xs.forEach(x => { this.a.push(x); this.b.push(x); }); } }
export function run(): string { const g = new H(); g.all([[1]]); g.a[0]!.push(3); return g.b[0]!.join(); }
`],
  ['loop elements', `
class H { a: number[][] = []; b: number[][] = []; all(xs: number[][]): void { for (const x of xs) { this.a.push(x); this.b.push(x); } } }
export function run(): string { const g = new H(); g.all([[1]]); g.a[0]!.push(3); return g.b[0]!.join(); }
`],
  ['destructured param', `
class H { a: number[]; b: number[]; constructor({ xs }: { xs: number[] }) { this.a = xs; this.b = xs; } }
export function run(): string { const g = new H({ xs: [1] }); g.b.push(3); return g.a.join(); }
`],
  ['loop store', `
const all: number[][] = [];
function rep(xs: number[], n: number): void { for (let i = 0; i < n; i++) all.push(xs); }
export function run(): string { all.length = 0; rep([1], 2); all[0]!.push(5); return all.map(x => x.join()).join('|'); }
`],
  ['forward twice', `
class K { a: number[]; constructor(xs: number[]) { this.a = xs; } }
function two(xs: number[]): K[] { return [new K(xs), new K(xs)]; }
export function run(): string { const [p, q] = two([1]); p!.a.push(2); return q!.a.join(); }
`],
  ['forward bytes twice', `
class K { a: Uint8Array; constructor(xs: Uint8Array) { this.a = xs; } }
function two(xs: Uint8Array): K[] { return [new K(xs), new K(xs)]; }
export function run(): string { const [p, q] = two(new Uint8Array(2)); p!.a[0] = 7; return q!.a.join(); }
`],
  ['bytes twice', `
class K { a: Uint8Array; b: Uint8Array; constructor(xs: Uint8Array) { this.a = xs; this.b = xs; } }
export function run(): string { const p = new K(new Uint8Array(2)); p.a[0] = 7; return p.b.join(); }
`],
  ['common ok validations', `
class V { readonly items: number[]; readonly total: number; constructor(items: number[]) { if (items.length === 0) throw new Error('e'); this.items = items; this.total = items.reduce((a, b) => a + b, 0); } }
export function run(): string { const v = new V([1, 2]); v.items.push(4); return v.items.join() + v.total; }
`],
  ['common spread', `
class V { readonly items: number[]; copy: number[]; constructor(items: number[]) { this.items = items; this.copy = [...items]; } add(n: number): void { this.items.push(n); } }
export function run(): string { const v = new V([1, 2]); v.add(3); return v.items.join() + v.copy.join(); }
`],
  ['identity', `
class V { a: number[]; b: number[]; constructor(items: number[]) { this.a = items; this.b = items; } }
export function run(): string { const v = new V([1, 2]); return String(v.a === v.b); }
`],
  ['async param', `
class V { a: number[] = []; b: number[] = []; async go(items: number[]): Promise<void> { this.a = items; await null; this.b = items; } }
export async function run(): Promise<string> { const v = new V(); const p = v.go([1]); v.a.push(2); await p; return v.b.join(); }
`],
  ['dict a', `
function mk(xs: Record<string, number>): { a: Record<string, number>; b: Record<string, number> } { return { a: xs, b: xs }; }
export function run(): string { const g = mk({ x: 1 }); g.b.q = 3; return Object.keys(g.a).join(); }
`],
  ['dict b', `
class H { a: Record<string, number>; b: Record<string, number>; constructor(xs: Record<string, number>) { this.a = xs; this.b = xs; } }
export function run(): string { const g = new H({ x: 1 }); g.b['q'] = 3; return Object.keys(g.a).join(); }
`],
  ['dict c', `
function mk(xs: { [k: string]: number }): { a: { [k: string]: number }; b: { [k: string]: number } } { return { a: xs, b: xs }; }
export function run(): string { const g = mk({ x: 1 }); delete g.b['x']; return Object.keys(g.a).join(); }
`],
  ['dict local', `
export function run(): string { const xs: Record<string, number> = { x: 1 }; const g = { a: xs, b: xs }; g.b['q'] = 3; return Object.keys(g.a).join(); }
`],
];

for (const [name, code] of PROGRAMS) {
  test(`a kept parameter is shared: ${name}`, async t => {
    await (code.includes('async function run') ? compareAwaited : compareStrings)(t, code, ['run']);
  });
}
