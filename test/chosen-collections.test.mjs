// Arrays and other collections chosen by a condition, read through an optional record, or passed on
// from module data, compared with Node.js.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test("a returned array is a local, a constant or a new one", t => programs(t, {
  fallback: `
    const P: Readonly<Record<string, readonly number[]>> = { dash: [4, 3], dot: [1, 3] }; const F: readonly number[] = [3, 2];
    function units(t: string | undefined, seg?: ReadonlyArray<{ d: number }>): readonly number[] | undefined { if (!t) return undefined; if (t === 'c') { const p = (seg ?? []).flatMap(s => [s.d, 1]); return p.some(n => n > 1) ? p : F; } return Object.hasOwn(P, t) ? P[t] : undefined; }
    export function run(): string { return JSON.stringify([units('c'), units('c', [{ d: 4 }]), units('dash'), units('k')]); }
  `,
  pos: `
    const S = ['ctr', 'l'] as const; const B = ['ctr', 'in', 'out'] as const; const SB = ['ctr', 'in'] as const;
    function pos(e: string, g?: string): readonly string[] { switch (e) { case 'bar': return g === 's' ? SB : B; case 'line': return S; default: return []; } }
    export function run(): string { return pos('bar').join() + pos('bar', 's').join() + pos('line').join() + pos('x').length + pos('bar').includes('out'); }
  `,
  faces: `
    const TIMES = ['Times', 'Tinos']; const F: Readonly<Record<string, readonly string[]>> = { a: TIMES, b: TIMES, c: ['x'] }; const T = [1, 2, 3], H = [4, 5];
    function table(t: boolean, i: number): number | undefined { const x = t ? T : H; return x[i]; }
    export function faces(n: string): readonly string[] | undefined { return F[n]; }
    export function run(): string { return JSON.stringify([faces('a'), faces('q'), table(true, 1), table(false, 1), F.a === F.b]); }
  `,
}));

test("a collection of an optional record is iterated and returned", t => programs(t, {
  layrole: `
    interface Run { text: string; color?: string } interface Par { runs: readonly Run[]; level?: number }
    interface Shape { name: string; fill?: string; text?: { paragraphs: readonly Par[]; tag?: string } }
    function f(s: Shape, c: string): void { if (s.fill) s.fill = c; for (const p of s.text?.paragraphs ?? []) { for (const r of p.runs) if (!r.color) r.color = c; } }
    export function run(): string { const s: Shape = { name: 'q', text: { paragraphs: [{ runs: [{ text: 'a' }, { text: 'b', color: 'z' }] }, { runs: [] }] } }; f(s, 'red'); f({ name: '' }, 'k'); return JSON.stringify(s); }
  `,
  chainal2: `
    interface T { xs: readonly number[] } interface S { n: number; t?: T }
    function get(s: S): readonly number[] | undefined { return s.t?.xs; }
    export function run(): string { const xs = [1, 2]; const s: S = { n: 1, t: { xs } }; s.n++; const a = get(s), b = get(s); xs.push(7); let sum = 0; for (const x of s.t?.xs ?? []) { sum += x; if (x === 7 && xs.length < 5) xs.push(1); } return [a === b, a!.length, sum, s.t?.xs === xs, get({ n: 0 }) === undefined].join(); }
  `,
}));

test("a branch per receiver and a type for an empty arm", t => programs(t, {
  chosen: `
    let log = ''; const t = (s: string): string => { log += s; return s; };
    interface Q { a: number; b: string; c?: number }
    function terms(f: string | undefined): { k: number; ids: string[] }[] | undefined { return f === undefined ? undefined : f.split(',').map(s => ({ k: s.length, ids: [s] })); }
    function add(f: string | undefined): string { const ts = f === '' ? [] : terms(f); if (!ts) return 'none'; ts.push({ k: 9, ids: ['z'] }); return JSON.stringify(ts); }
    export function run(): string { const known = new Set(['a']), pairs = new Map([['b', 1]]); let n = ''; for (const i of [0, 1]) n += (i ? known : pairs).has(t('a')) + ' ' + (i ? known : pairs).size;
     const q: Q = { ...{ a: t('1').length, b: t('2') }, ...{ c: 4 } }; const r = { ...{ b: 'x', a: 1 }, z: 2, ...{ ...q, d: 1 } }; return [n, JSON.stringify(q), [r.b, r.a, r.z, r.c, r.d].join(), add(''), add('ab,c'), add(undefined), log].join('|'); }
  `,
}));

test("records that differ per arm", t => programs(t, {
  armrecords: `
    interface P { x: number; y: number } interface Side extends P { length: number }
    function join(a: Side, b: Side): P { return { x: a.x + b.x, y: a.length }; }
    export function run(): string { const out: P[] = []; for (const all of [[1, 2, 3], [4, 5]]) { const across = (n: number) => ({ from: { x: n, y: n }, to: { x: 1, y: 1 }, x: n, y: 1, length: 4 }); const start = across(3);
     const pieces = Array.from({ length: all.length }, (_, i) => ({ from: { x: i, y: 0 }, to: { x: 1, y: i }, length: i, x: 2, y: i }));
     const side = (turn: 1 | -1) => { const own = pieces.map(p => ({ ...p, x: turn * p.x, y: turn * p.y })); return own.map((piece, i) => { const nb = (s: number) => own[i + s] as (typeof own)[number] | undefined; return { piece, before: nb(-1), after: nb(1) }; }); };
     for (const turn of [1, -1] as const) for (const { piece, before } of side(turn)) { const inward = (p: P & { length: number }) => ({ ...p, x: -p.x, y: -p.y }); const own = inward(piece); out.push(join(own, before ? inward(before) : all.length > 2 ? own : start)); }
     for (const cap of [start, across(5)]) { out.push(cap.from); } } return JSON.stringify(out); }
  `,
}));

test("clones of narrowed values", t => programs(t, {
  at: `
    type C = { k: 's'; v: string } | { k: 't'; n: number };
    interface R { fill: { colors: readonly C[] }; line: { colors: readonly C[] } }
    function go(role: R | undefined, i: number): string { const at = (cs: readonly C[]) => cs[i % cs.length]; const f = role && at(role.fill.colors); const l = role && at(role.line.colors); return JSON.stringify([f && structuredClone(f), l]); }
    export function run(): string { const r: R = { fill: { colors: [{ k: 's', v: 'q' }, { k: 't', n: 2 }] }, line: { colors: [] } }; return go(r, 3) + go(undefined, 1); }
  `,
  at2: `
    interface C { n: number; s?: string }
    export function run(): string { const xs: C[] = [{ n: 1 }]; const f = xs[0], l = xs[3]; const c = { n: 5 } as C; return JSON.stringify([f && structuredClone(f), l]) + JSON.stringify([l, f]) + JSON.stringify([c, structuredClone(c)]); }
  `,
  cloneun: `
    interface C { v: string; k?: { n: number } } interface S { c?: C; d?: C }
    function go(r: S | undefined, s: S): void { const f = r && r.c; if (f && s.c) s.c = structuredClone(f); const g = r?.d; if (g) { s.d = structuredClone(g); s.d.v += '!'; } }
    export function run(): string { const c: C = { v: 'q', k: { n: 1 } }; const r: S = { c, d: c }; const s: S = { c: { v: 'o' } }; go(r, s); go(undefined, s); s.c!.k!.n = 5; c.v = 'z'; return JSON.stringify([r, s]) + (s.c === c); }
  `,
}));
