// Strings appended to array elements, searches of module state and filled lists, compared with Node.js.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test("a string is appended to an element read first", t => programs(t, {
  strappend: `
    export function run(): string { const r: string[] = ['a', 'b']; r[r.length - 1] += 'z'; let i = 0; r[i++] += 'q' + i; const r2 = r.map(() => ''); r2[1] += 'k'; return r.join() + r2.join() + i; }
  `,
  strappend2: `
    let log = ''; function at(i: number): number { log += 'i'; return i; } function txt(s: string): string { log += s; return s; }
    function dist(olds: readonly string[], t: string): string[] { const r: string[] = new Array(olds.length).fill(''); let i = 0; while (i < olds.length) { r[i] = olds[i] ?? ''; i++; } r[r.length - 1] += t.slice(1); r[at(0)] += txt('q') + 5; r[at(1)]! += 7; return r; }
    export function run(): string { const a = dist(['x', 'y', 'z'], '-end'); const h = { l: a }; h.l[at(2)] += txt('w'); const b = h.l; b[0] += b.length + 'k'; h.l.push('n'); b[at(3)]! += true;
     const g = [['a'], ['b', 'c']]; g[at(1)]![at(0)] += txt('G'); const f = Array.from<number>({ length: 3 }).fill(4); const e = Array.from<string>({ length: -2 }).fill('x'); f[1]! += 2; return [a.join(), g.map(x => x.join()).join('/'), f.join(), e.length, log].join('|'); }
  `,
}));

test("a narrowed module array is searched", t => programs(t, {
  incl: `
    let sink: string[] | undefined;
    export function withSink<T>(w: string[] | undefined, fn: () => T): T { const p = sink; sink = w; try { return fn(); } finally { sink = p; } }
    export function report(m: string): void { if (sink && !sink.includes(m)) sink.push(m); }
    export function run(): string { const a: string[] = []; const b: string[] = []; withSink(a, () => { report('x'); withSink(b, () => { report('y'); report('y'); return 0; }); report('x'); report('z'); return 1; }); report('n'); return a.join() + '|' + b.join(); }
  `,
}));
