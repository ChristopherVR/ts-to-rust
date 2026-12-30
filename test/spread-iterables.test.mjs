// Iterables spread and taken apart in everyday ways, compared with Node.js: matches of a pattern held in
// a variable, character codes from bytes and lists, patterns in the head of a loop over entries(), and
// patterns over a list written out whose values may be undefined.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test('matchAll of any pattern spreads', t => programs(t, {
  ma: `
    function smallCaps(text: string, pattern: RegExp) { return [...text.matchAll(pattern)].map((m) => m[0]); }
    function loop(text: string, pattern: RegExp) { const o: string[] = []; for (const m of text.matchAll(pattern)) o.push(m[0]); return o; }
    function from(text: string, pattern: RegExp) { return Array.from(text.matchAll(pattern), m => m[0]); }
    function lit(text: string) { return [...text.matchAll(/a/g)].map((m) => m[0]); }
    export function run(): string { return JSON.stringify([smallCaps('Hello World', /[a-z]/g),loop('Hello World', /[a-z]/g), from('Hello World', /[a-z]/g), lit('aba')]); }
  `,
  iterspread: `
    function smallCaps(text: string, pattern = /(?<small>[a-z ]+)|[^a-z ]+/gu) {
      return [...text.matchAll(pattern)].map((m) => ({ t: m[0].toUpperCase(), s: m.groups!.small !== undefined, from: m.index }));
    }
    function ids(s: string) { return [...s.matchAll(/D\\((\\d+)((?:,S\\d)*)\\)/gi)].map((c) => ({ k: Number(c[1]), ids: [...c[2]!.matchAll(/S(\\d)/gi)].map((r) => r[1]!) })); }
    export function run(): string { return JSON.stringify([smallCaps('Hello World'), ids('D(1,S2,S3)d(2)')]); }
  `,
}));

test('String.fromCharCode and String.fromCodePoint take spread bytes and lists', t => programs(t, {
  fromchar: `
    export function run(): string {
      const d = new Uint8Array([71, 73, 70, 56, 57]);
      return String.fromCharCode(...d.subarray(0, 3)) + String.fromCharCode(...d) + String.fromCharCode(...d.subarray(9)) + String.fromCharCode(...[65, 66]) + String.fromCharCode(64, ...d.slice(1, 2), 65) + String.fromCodePoint(...[128512, 65]);
    }
  `,
  fromchar2: `
    const log: string[] = [];
    function codes(s: string, ...n: number[]): number[] { log.push(s); return n; }
    class H { constructor(readonly b: Uint8Array, readonly list: number[]) {} text(): string { return String.fromCharCode(...this.b.subarray(1)) + String.fromCharCode(...this.list); } }
    function pt(xs: number[]): string { try { return String.fromCodePoint(...xs); } catch (e) { return (e as Error).name + (e as Error).message; } }
    function bpt(xs: Uint8Array): string { try { return String.fromCodePoint(...xs); } catch (e) { return 'x' + (e as Error).message; } }
    export function run(): string {
      const xs = [72, 105]; xs.push(33);
      const f = new Float64Array([65.9, 66]); const u16 = new Uint16Array([0x263a, 65]);
      let out = ''; const big = new Uint8Array(70000).fill(97); for (let i = 0; i < big.length; i += 0x8000) out += String.fromCharCode(...big.subarray(i, i + 0x8000));
      const r = String.fromCharCode(...codes('a', 65), 66, ...codes('b', 67, 65536 + 68, -1, NaN));
      return [new H(new Uint8Array([1, 66, 67]), xs).text(), pt([128512, 65]), pt([1, -1]), pt([1.5]), bpt(new Uint8Array([200])), String.fromCharCode(...f), String.fromCodePoint(...u16), String.fromCharCode(...new Set([80, 81])), out.length, r.length, r.slice(0, 4), String.fromCharCode(...'12'.split('').map(Number)).length, log.join()].join('|');
    }
  `,
}));

test('loops over entries() take pairs apart', t => programs(t, {
  entries: `
    type Pt = [number, number];
    export function run(): string {
      const polygon: Pt[] = [[0, 0], [2, 0], [2, 3]]; let area = 0; const seen: string[] = [];
      for (const [index, [ax, ay]] of polygon.entries()) { const [bx, by] = polygon[(index + 1) % polygon.length]!; area += ax * by - bx * ay; }
      for (const [i, { a, b = 4 }] of [{ a: 1, b: 2 }, { a: 3 } as { a: number; b?: number }].entries()) seen.push(\`\${i}\${a}\${b}\`);
      for (const [, v] of polygon.entries()) seen.push(v.join());
      return area + seen.join('|');
    }
  `,
  entries2: `
    export function run(): string {
      const xs: { a: number; b?: number }[] = [{ a: 1 }, { a: 2, b: 3 }, { a: 5 }]; const seen: string[] = []; const fns: (() => string)[] = [];
      outer: for (const [i, { a, b = i }] of xs.entries()) { if (a === 5) break outer; if (i === 0) { xs.push({ a: 9 }); xs[1] = { a: 7 }; continue; } const c = a; seen.push(\`\${i}\${c}\${b}\`); fns.push(() => \`\${a}/\${b}\`); }
      for (let [, [p, q]] of ([[1, 2], [3, 4]] as [number, number][]).entries()) { p += q; seen.push(String(p)); }
      for (const [i, [p, q]] of [...new Map([["a", 1]]).entries()].entries()) seen.push(i + p + q);
      let [m, n]: [number | undefined, string] = [xs.at(9)?.a, 'k']; seen.push(String(m) + n); m = 3; n += m; seen.push(n);
      let [u, v] = [xs.find(x => x.a > 8), 4]; u ??= xs[0]; v++; seen.push(String(u?.a) + v);
      for (let [i, w] = [0, xs[0]]; w; w = xs[++i]) seen.push('w' + w.a);
      return seen.join('|') + fns.map(f => f()).join();
    }
  `,
}));

test('a pattern over a list of values that may be undefined', t => programs(t, {
  destopt: `
    export function run(): string {
      const m = new Map([['a', 'x'], ['b', 'y']]); const out: string[] = [];
      for (const k of ['a', 'z']) { const [p, w] = [m.get(k), m.get('b')]; if (!p || !w) { out.push('none'); continue; } out.push(p + w); }
      for (const pts of [[], [{ x: 1 }], [{ x: 1 }, { x: 2 }]] as { x: number }[][]) { const [first, last] = [pts[0], pts[pts.length - 1]]; if (!first || !last || pts.length < 2) continue; if (first.x < 2) pts.pop(); out.push(String(first.x + last.x)); }
      return out.join();
    }
  `,
}));
