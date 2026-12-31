// Object spreads of any source at any place in a literal, compared with Node.js: calls among the
// other properties, sources that may be undefined, and conditional spreads of records.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test('a spread whose source has effects runs in its place', t => programs(t, {
  spreadcall: `
    const log: string[] = [];
    interface L { lx: number; ly?: number }
    function place(a: number): L { log.push('p' + a); return a > 1 ? { lx: a, ly: 2 } : { lx: a }; }
    function n(s: string): string { log.push(s); return s; }
    export function run(): string {
      const out: { d: string; k: number; lx: number; ly?: number; z: string }[] = [];
      for (let i = 0; i < 3; i++) out.push({ d: n('d'), k: i, ...place(i), z: n('z') });
      const open = { x: 1, y: 2 };
      const s = { ...{ a: open.x, b: open.y }, ...{ c: n('c') } };
      return JSON.stringify(out) + JSON.stringify(s) + log.join();
    }
  `,
  overw: `
    let calls = 0; const log: string[] = [];
    const n = (s: string): number => { log.push(s); return ++calls; };
    function a(c: boolean): { w: number; v: number } { return { w: n('w'), v: n('v'), ...(c ? { w: 0 } : {}) }; }
    function b(o: { w?: number }): { w: number; v: number } { return { w: n('w2'), v: 5, ...o }; }
    function d(o: { w: number }): { w: number; v: number } { return { w: n('w3'), v: n("v3"), ...(o as { w?: number }) } as { w: number; v: number }; }
    function e(o: { w: number } | undefined): { w: number; v: number } { return { w: n('w4'), v: n('v4'), ...o, ...(log.length ? { v: n("v5") } : {}) }; }
    export function run(): string { return [a(true), a(false), b({}), b({ w: 3 }), d({ w: 1 }), e(undefined), e({ w: 7 })].map(x => x.w + '/' + x.v).join() + log.join() + calls; }
  `,
}));

test('sources that may be undefined, and conditional ones, copy what JavaScript copies', t => programs(t, {
  spreadany: `
    export interface M { family?: string; sub?: string; asc?: number }
    function f(m: M | undefined, fam: string | undefined): M | undefined {
      if (!fam) return m;
      return { ...m, ...(fam ? { family: fam } : {}), ...(fam === 'x' ? { sub: 'q' } : {}) };
    }
    export function run(): string { return [f(undefined, 'x'), f({ asc: 1, family: 'k' }, 'b'), f({ family: 'k' }, undefined), f(undefined, undefined)].map(m => m ? [m.family, m.sub, m.asc, 'asc' in m].join() : 'none').join('|'); }
  `,
  spreadmore: `
    interface M { family?: string; sub?: string; asc?: number }
    interface P { x: number; y: number; name?: string | undefined }
    interface Q { x: number; y: number }
    const log: string[] = [];
    const t = <T>(s: string, v: T): T => { log.push(s); return v; };
    function opt(p: P | undefined, base: P): P { return { ...base, ...p }; }
    function first(p: P | undefined): P { return { x: 0, y: 0, ...p }; }
    function nul(p: P | null, k: string): { k: string; x?: number; y?: number; name?: string | undefined } { return { k, ...p }; }
    function mk(n: number): P | undefined { log.push('mk' + n); return n > 1 ? { x: n, y: n } : n > 0 ? { x: 1, y: 1, name: undefined } : undefined; }
    function calls(n: number): P & { z: number } { return { z: 1, x: 2, y: 3, ...mk(n) }; }
    function cond(c: boolean, p: P): { a: number; x?: number; y?: number; name?: string | undefined } { return { a: 1, ...(c ? p : {}) }; }
    function cond2(c: boolean, p: Q): Q { return { ...p, ...(t('c', c) ? { x: 9 } : {}), ...(c ? {} : { ...p, y: 7 }) }; }
    function and(f: string | undefined, n: number): M { return { ...(f && { family: f }), ...(n && { asc: n }), ...(n > 3 && { sub: 'big' }) }; }
    interface R { p: number; q: number }
    function mq(n: number): R { return { p: n, q: n }; }
    function order(n: number): string { const o = { b: 1, ...mq(2), a: n }; return JSON.stringify(o) + Object.keys(o).join(); }
    function self(p: P): string { let q: P = p; const o = { z: q.x, ...(q = { x: 5, y: 6 }, q), w: q.y }; return [o.z, o.x, o.y, o.w].join(); }
    export function run(): string {
      const p: P = { x: 1, y: 2, name: 'n' };
      const s = (q: P) => [q.x, q.y, q.name, 'name' in q].join();
      return [s(opt(undefined, p)), s(opt({ x: 5, y: 6 }, p)), s(opt({ x: 5, y: 6, name: undefined }, p)), s(first(undefined)), s(first(p)),
        nul(null, 'k').x, nul(p, 'k').x, 'x' in nul(null, 'k'), s(calls(0)), s(calls(1)), s(calls(2)), 'a' + cond(true, p).x, 'x' in cond(false, p), JSON.stringify(cond2(true, { x: 1, y: 2 })), JSON.stringify(cond2(false, { x: 1, y: 2 })),
        and('f', 0).family, and('', 2).asc, 'asc' in and('', 0), and('', 5).sub, order(4), self(p), log.join()].join(';');
    }
  `,
  ctx: `
    class Point { constructor(readonly x: number, readonly y: number) {} }
    interface Style { color?: string; width?: number; tags?: string[] }
    let calls = 0;
    function style(n: number): Style { calls++; return n ? { color: 'c' + n, tags: ['t' + n] } : {}; }
    function merge(a: Style | undefined, b: Style | null, wide: boolean): Style { return { width: 1, ...a, ...b, ...(wide && style(1)), ...(wide ? style(2) : {}) }; }
    function named(p: Point | undefined, s: string): { s: string; w: number } { return { ...(p && { s: 'point' }), s, w: calls++, ...(s.length > 2 ? { w: p ? p.x : -1 } : undefined) }; }
    function pick(c: number, a: Style, b: { width: number; extra?: string }): Style & { extra?: string } { return { color: "d", ...(calls++ < c ? a : b), ...(c > 100 ? a : { width: 9 }) }; }
    function same(c: boolean, a: Style, b: Style): Style { return { ...(c ? a : b), width: 7 }; }
    export function run(): string {
      const show = (s: Style) => [s.color, s.width, s.tags?.join('+')].join('/');
      const kept: Style = { tags: ['k'] }; const copy = merge(kept, null, false); copy.tags?.push('z');
      return [show(merge(undefined, null, false)), show(merge({ width: 4 }, { color: 'b' }, false)), show(merge({ width: 4 }, null, true)), show(copy), show(kept), named(undefined, 'ab').s, named(new Point(3, 4), 'abc').w, named(undefined, 'abc').w, show(pick(0, {}, { width: 5 })), show(pick(99, { color: "q" }, { width: 5 })), show(pick(101, { color: "q" }, { width: 5 })), show(same(true, { color: "x" }, {})), show(same(false, { color: "x" }, {})), calls].join(' ');
    }
  `,
  certain: `
    export function run(): string { const out: string[] = []; for (const c of [true, false]) { const o = { ...(c ? { a: 1 } : {}), ...(!c ? { a: 3 } : {}), b: 1, d: 4, ...(c && { b: 2 }) }; out.push(JSON.stringify(o)); } return out.join(); }
  `,
}));

test('a key whose position depends on a conditional spread is printed where the object has it', t => compareStrings(t, `
interface M { a?: number; b?: number }
function before(c: boolean): string { const o = { ...(c ? { a: 1 } : {}), b: 1, a: 2 }; return JSON.stringify(o); }
function source(m: M | undefined): string { const o: M = { ...m, a: 1 }; return JSON.stringify(o); }
export function main(): string { return before(true) + before(false) + source(undefined) + source({ b: 2 }) + source({ a: 0, b: 3 }) + source({ b: 3, a: 0 }); }
`, ['main']));
