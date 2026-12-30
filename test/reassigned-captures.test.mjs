// Arrays and other collections assigned again while closures use them, and functions a closure and the
// code around it both call, compared with Node.js.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test("a callback's own array is assigned again", t => programs(t, {
  groups: `
    export function run(): string {
      const cats = ['a', 'b', 'a', 'c', 'b'];
      const uniq: string[] = [];
      const byCat = new Map<string, number[]>();
      cats.forEach((raw, i) => {
        let rows = byCat.get(raw);
        if (!rows) { rows = []; byCat.set(raw, rows); uniq.push(raw); }
        rows.push(i);
      });
      return uniq.join() + JSON.stringify([...byCat]);
    }
  `,
  groups2: `
    export function run(): string {
      const out: string[] = []; const kept: number[][] = [];
      [1, 2, 3].forEach(n => { let xs: number[] = []; for (let i = 0; i < 4; i++) { if (xs.length === n) { out.push(xs.join('')); xs = []; } xs.push(i); } kept.push(xs); xs = [9]; xs.push(n); out.push(xs.join('')); });
      const pick = (a: number[], b: number[]) => { let best = a; if (b.length > a.length) best = b; best.push(0); return best.length; };
      const p = [1], q = [1, 2]; out.push(String(pick(p, q)), q.join(), p.join());
      const m = new Map<string, Set<string>>(); ['ab', 'ac', 'b'].forEach(w => { let s = m.get(w[0]!); if (!s) m.set(w[0]!, s = new Set()); s.add(w); });
      return out.join() + JSON.stringify(kept) + [...m].map(([k, s]) => k + [...s].join('')).join();
    }
  `,
}));

test('closures read and assign the arrays around them', t => programs(t, {
  closurearr: `
    type P = readonly [number, number];
    export function run(): string {
      const same = (a: P, b: P) => a[0] === b[0] && a[1] === b[1];
      let corners: P[] = [];
      const out: string[] = [];
      const finish = () => { if (corners.length > 1) out.push(corners.map(c => c.join(' ')).join('L')); corners = []; };
      for (const [x, y, end] of [[1, 2, 0], [1, 2, 0], [3, 4, 1], [5, 6, 0], [7, 8, 0]] as const) {
        const start: P = [x, y];
        if (end) { finish(); corners = [start]; continue; }
        if (!corners.some((corner) => same(corner, start))) corners.push(start);
      }
      finish();
      return out.join('|');
    }
  `,
  re1: `
    type P = readonly [number, number];
    export function run(): string {
      const out: string[] = []; let start: P = [0, 0]; let cur: number[] = [1]; let last: number[] = []; let m = new Map<string, number>(); let o: Record<string, number> = {}; let u8 = new Uint8Array(2);
      const ps: P[] = [[1, 2], [3, 4]];
      for (const p of ps) { start = p; if (ps.some(q => q[0] === start[0])) out.push('in'); start = [p[0] + 1, 0]; if (!ps.some(q => q[0] === start[0])) out.push('no'); }
      [1, 2, 3].forEach(n => { if (n === 2) cur = [n, n]; else cur.push(n); last = cur; });
      out.push(cur.join(''), last.join('')); last.push(7); out.push(cur.join(''));
      ['a', 'b'].forEach(k => { m = new Map([[k, m.size]]); o = { ...o }; o[k] = 1; u8 = new Uint8Array(u8.length + 1); u8[0] = 5; });
      out.push([...m].join(), Object.keys(o).join(), u8.join());
      let a = [1]; a = [2, 3]; const f = () => a.length; out.push(String(f())); a = [4]; out.push(a.join());
      let b = [1]; const g = () => { b = [...b, b.length]; }; g(); g(); 
      let c = [1]; const h = [1, 2].map(x => { c = c.concat(x); return c; }); out.push(h.map(z => z.join('')).join('/'));
      let d = ['x']; const made = () => d.join(''); const kept = [made]; d = ['y']; d.push('z'); out.push(kept.map(z => z()).join());
      return out.join('|') + b.join();
    }
  `,
  re2: `
    export function run(): string { const out: string[] = []; let xs = [1, 2, 3]; xs.forEach(x => { xs = [x]; out.push(xs.join()); }); let ys = [3, 1, 2]; const zs = ys.map(y => { ys = ys.concat(y); return ys.length; }); let q = [5]; q.push([1, 2].reduce((n, v) => { q = [n + v]; return q[0]!; }, 0));
    let w = [1, 2]; const r = w.filter(v => { if (v === 1) { w.push(9); w = [0]; } return true; }); out.push(r.join(), w.join());
    return out.join('|') + xs.join() + zs.join() + ys.join() + q.join(); }
  `,
  re3: `
    export function f(): string { let xs = [1, 2, 3]; xs.forEach(x => { xs = [x]; }); return xs.join(); }
    export function run(): string { return f(); }
  `,
}));

test('a call keeps the array it read when an argument assigns the variable', t => programs(t, {
  ord: `
    export function run(): string { let q = [5]; const p = q; p.push(1); q.push([1, 2].reduce((n, v) => { q = [n + v]; return q[0]!; }, 0)); return q.join() + '|' + p.join(); }
  `,
  ord2: `
    class B { xs: number[] = [1]; next(): number { this.xs = [7]; return 3; } go(): string { const old = this.xs; this.xs.push(this.next()); return old.join() + '|' + this.xs.join(); } }
    export function run(): string { let q = [5]; const p = q; p.push(1); const f = () => { q = [9]; return 2; }; q.push(f()); return q.join() + '|' + p.join() + new B().go(); }
  `,
  ord3: `
    export function run(): string { let q = [5]; const p = q; q.push((q = [1]).length); let m = new Map([['a', 1]]); const n = m; m.set('b', ['x'].map(k => { m = new Map([[k, 2]]); return m.size; })[0]!); let z = [1, 2]; const w = [...z, ...[3].map(v => { z = [v]; return z.length; }), z.length]; return [q.join(), p.join(), [...m].join(), [...n].join(), w.join(), z.join()].join('|'); }
  `,
}));

test('a closure and the code around it call one function that changes what it captures', t => programs(t, {
  fnshare: `
    type Color = { hex: string } | undefined;
    function resolveAll(items: Color[], resolve: (c: { hex: string }) => string | undefined): string[] {
      const out: string[] = [];
      const fill = (c: Color) => c ? resolve(c) : 'none';
      for (const item of items) { const f = fill(item); const d = item && resolve(item); out.push(\`\${f}/\${d}\`); }
      return out;
    }
    function twice(n: number, f: (n: number) => number): number { const g = (x: number) => f(x) + 1; return g(n) + f(n) + g(n); }
    class K { seen = 0; go(f: (s: string) => void): void { const both = (s: string) => { f(s); f(s + '!'); }; both('a'); f('b'); both('c'); this.seen++; } }
    export function run(): string {
      let calls = 0; const seen: string[] = [];
      const r = resolveAll([{ hex: 'a' }, undefined, { hex: 'b' }], c => { calls++; seen.push(c.hex); return calls > 3 ? undefined : c.hex + calls; });
      let total = 0; const t = twice(5, n => { total += n; return total; });
      const k = new K(); const log: string[] = []; k.go(s => log.push(s));
      const places = new Map<string, number>(); let reads = 0;
      const place = (m: string, from: number): number => { let at = places.get(m) ?? -1; if (at < from) { at = 'a"b"c'.indexOf(m, from); reads++; if (at < 0) at = 99; places.set(m, at); } return at; };
      const end = (q: string, from: number, marks: readonly string[]): number => { const e = place(q, from); return marks.some(m => place(m, from) < e) ? -1 : e + 1; };
      const address = (from: number): number => { let e = from; if (e > 0) e = end('"', e, ['c']); return e; };
      const got = [address(1), end('b', 0, ['a']), address(3), end('c', 2, []), address(0), places.size, reads];
      return [r.join(), calls, seen.join(''), t, total, log.join(''), k.seen, got.join()].join('|');
    }
  `,
}));
