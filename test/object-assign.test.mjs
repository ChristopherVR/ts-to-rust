// Object.assign of an object literal as a statement, also with a key that names one of several
// properties, compared with Node.js.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test("properties are evaluated first and assigned in order", t => programs(t, {
  oa1: `
    interface P { a?: number; b?: string; c: boolean; d?: { x: number }; e?: string | null }
    let log = ''; function say<T>(t: string, v: T): T { log += t; return v; }
    const KEYS = ['a', 'b', 'd'] as const;
    function copy(p: P, q: P): P { const out = { ...q }; for (const k of KEYS) { delete out[k]; const v = p[k]; if (v !== undefined) Object.assign(out, { [k]: v }); } return out; }
    function some(p: P, q: P): void { for (const k of ['a', 'b', 'e'] as const) if (p[k] !== undefined) Object.assign(q, { [k]: p[k] }); else delete q[k]; }
    function all(p: P, q: P): void { for (const k of Object.keys(p) as (keyof P)[]) { if (k === 'c' || p[k] === undefined) continue; Object.assign(q, { [k]: structuredClone(p[k]) }); } }
    export function run(): string { const p: P = { c: true }; const q = p; Object.assign(p, { b: 'x' }); Object.assign(p, { a: 1, c: false });
     if (p.d === undefined) { Object.assign(p, { d: { x: say('d', 1) }, b: say('b', 'y') }); } Object.assign(say('t', p), { c: say('c', true), a: (p.a ?? 0) + 1 });
     const h = { p }; Object.assign(h.p, { e: null, a: h.p.a! + (h.p.b?.length ?? 0) });
     const r: P = { c: false, a: 5 }; some(p, r); const s: P = { c: true, e: 'k' }; all(p, s); p.d!.x = 9;
     return [JSON.stringify(q), JSON.stringify(copy(p, { c: false, b: 'z' })), JSON.stringify(r), JSON.stringify(s), log].join('|'); }
  `,
  delprop: `
    interface E { size?: number; bold?: boolean; name: string; font?: string }
    const KEYS = ['size', 'bold'] as const;
    function inherit(e: E, root: E): E { const out = { ...e }; for (const k of KEYS) { delete out[k]; const v = root[k]; if (v !== undefined) Object.assign(out, { [k]: v }); } return out; }
    export function run(): string { const n: E = { size: 1, name: 'n' }; const c = structuredClone(n); delete c.size; c.font = 'f'; const had = 'size' in c;
     return JSON.stringify([inherit({ size: 3, name: 'q', bold: true }, { name: 'r', size: 9 }), n, c, had, Object.keys(c)]); }
  `,
}));

test("setters, dictionaries and registries take the assigned values", t => programs(t, {
  oa2: `
    class T { n = 0; private m = 1; get twice(): number { return this.m * 2; } set twice(v: number) { this.m = v / 2; this.n += 100; } }
    export function run(): string { const t = new T(); let cur: T | undefined = t; Object.assign(cur, { twice: 8, n: 1 }); Object.assign(t, { n: t.n + 5, twice: t.n });
     const d: Record<string, number> = { z: 1 }; for (const k of ['q', 'z', 'a']) Object.assign(d, { [k]: k.length + 1 }); Object.assign(d, { w: 4, 'x-y': 5 }); cur = undefined;
     return JSON.stringify([t.n, t.twice]) + JSON.stringify(d) + (cur === undefined); }
  `,
  oa3: `
    export function run(): string { const d: Record<string, number> = { z: 1 }; const k = 'q' + d.z; Object.assign(d, { [k]: 3 }); return JSON.stringify(d); }
  `,
  regassign: `
    class M { x = 1; hi(): string { return 'm' + this.x; } } class Sub extends M { override hi(): string { return 'sub' + this.x; } }
    const registry = { M };
    function f(): string { Object.assign(registry, { M: Sub }); return new registry.M().hi(); }
    export function run(): string { const a = new registry.M().hi(); return a + f() + new registry.M().hi(); }
  `,
}));

test("a comparison with undefined runs its operand", t => programs(t, {
  undefinedcompare: `
    let n = 0; function f(): number { n++; return n; } function g(): string { n += 10; return 'x'; }
    export function run(): string { const a = f() === undefined, b = g() !== null, c = undefined == (f() > 1); return [a, b, c, n].join(); }
  `,
}));

test('other sources of Object.assign into a record are refused', t => rejects(t, [
  ['another record', 'interface P { a?: number }\nexport function f(): number { const p: P = {}, q: P = { a: 1 }; Object.assign(p, q); return p.a ?? 0; }',
    /unsupported call.*Object\.assign/u],
  ['its value used', 'interface P { a?: number }\nexport function f(): number { const p: P = {}; return Object.assign(p, { a: 1 }).a; }', /unsupported call.*Object\.assign/u],
]));
