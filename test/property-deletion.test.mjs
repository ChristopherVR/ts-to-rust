// Deleting optional properties of records, compared with Node.js.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test("a deleted property is missing and a later write adds it last", t => programs(t, {
  del1: `
    interface E { size?: number; bold?: boolean; name: string; font?: string | undefined }
    let log = '';
    function mk(): E { log += 'm'; return { name: 'n', size: 4 }; }
    function drop(e: E, k: 'size' | 'bold' | 'font'): void { delete e[k]; }
    export function run(): string {
     const out: string[] = []; const show = (e: E): void => { out.push(JSON.stringify(e), Object.keys(e).join(), String('size' in e), String('font' in e), Object.keys({ ...e, z: 1 }).join()); };
     const a: E = { size: 1, name: 'x', bold: false, font: undefined }; const b = a; show(a);
     delete a.size; show(b); b.size = 2; show(a); delete a.font; show(a); a.font = undefined; show(a); a.font = 'f'; show(a);
     delete a.bold; delete a.bold; a.bold = true; show(a); drop(a, 'size'); drop(a, 'size'); show(a); drop(a, 'font'); a.size = 7; show(a);
     delete mk().size; delete a['bold']; show(a); const c = { ...a }; delete c.size; show(c); show(a); const s = structuredClone(a); delete s.size; s.bold = true; show(s);
     const { name, ...rest } = a; out.push(JSON.stringify(rest), name, log); return out.join('\\n'); }
  `,
}));

test("deletes through fields, elements and aliases", t => programs(t, {
  del2: `
    interface S { fill?: { c: string }; xs?: number[]; m?: Map<string, number>; f?: () => number; u?: string | null }
    interface H { sp: S; list: S[] }
    function lf(s: S): number { return s.f ? s.f() : -1; }
    function clear(h: H): void { delete h.sp.fill; for (const s of h.list) { delete s.xs; if (s.u === null) delete s.u; } }
    export function run(): string {
     const xs = [1, 2, 3]; const f = { c: 'r' }; const sp: S = { fill: f, xs, m: new Map([['a', 1]]), f: () => 5, u: null };
     const h: H = { sp, list: [sp, { xs: [4], u: 'k' }] }; let n = 0;
     for (const x of sp.xs!) { n += x; delete sp.xs; } const was = sp.xs === undefined; sp.xs = xs; xs.push(9); const same = sp.xs === xs;
     clear(h); const m = sp.m; delete sp.m; m!.set('b', 2); const g = sp.f; delete sp.f; const left = lf(sp);
     return [n, was, same, String(h.list.length), sp.m === undefined, m!.size, g!(), left, f.c, 'u' in sp, 'xs' in h.list[1]!].join('|'); }
  `,
}));

test("deletes seen through another type and while enumerating keys", t => programs(t, {
  del3: `
    interface A { p?: number | undefined; q?: string }
    interface B { p: number | undefined; q?: string }
    class K { o: A = { p: 1, q: 'z' }; clear(): A { delete this.o.p; return this.o; } }
    export function run(): string { const b: B = { p: 3, q: 'k' }; const a: A = b; delete a.p; const seen: string[] = []; const o: A = { q: 'w', p: 2 }; for (const k of Object.keys(o)) { seen.push(k); delete o.p; }
     return [Object.keys(b).join(), JSON.stringify(b), Object.values(b).length, 'p' in b, JSON.stringify(new K().clear()), seen.join()].join('|'); }
  `,
}));

test('a property deleted through another type is missing where its own type requires it', t => compareStrings(t, `
interface A { p?: number | undefined; q?: string }
interface B { p: number | undefined; q?: string }
export function run(): string { const b: B = { p: 3, q: 'k' }; const a: A = b; delete a.p; return [Object.keys(b).join(), 'p' in b].join('|'); }
`, ['run']));

test('spreads and rests of an object lack its deleted properties', t => compareStrings(t, `
interface A { p?: number | undefined; q?: string }
interface B { p: number | undefined; q?: string }
export function run(): string { const b: B = { p: 3, q: 'k' }; const a: A = b; delete a.p; const c = { ...b }; const d = { z: 1, ...b, r: 2 }; const { q, ...rest } = b; b.p = 4; return [Object.keys(c).join(), Object.keys(d).join(), Object.keys(rest).join(), Object.keys(b).join(), Object.hasOwn(b, 'p'), String(q), Object.entries(b).length, 'p' in c].join('|'); }
`, ['run']));

test('an object without a property its type requires lacks it', t => compareStrings(t, `
interface B { p: number | undefined; q?: string }
export function run(): string { const b = { q: 'k' } as B; const c: B = { p: undefined, q: 'z' }; return [Object.keys(b).join(), 'p' in b, Object.keys(c).join(), 'p' in c, JSON.stringify(Object.entries(c))].join('|'); }
`, ['run']));

test('a spread brings a property holding undefined', t => compareStrings(t, `
interface B { p: number | undefined; q?: string }
export function run(): string { const b: B = { p: undefined, q: 'k' }; const o: B = { p: 1, q: 'a' }; const c = { ...o, ...b }; const d = { ...b, p: 5 }; const e: B = { ...c, p: undefined };
  return [JSON.stringify(c), Object.keys(c).join(), String(c.p), Object.keys(d).join(), Object.keys(e).join(), 'p' in e].join('|'); }
`, ['run']));
