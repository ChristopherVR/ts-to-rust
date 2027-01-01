// `Record<string, T>` given where `Record<string, T | undefined>` is expected: one dictionary, which
// both change.
import assert from 'node:assert/strict';
import test from 'node:test';
import { script } from './support/script.mjs';

test('a dictionary is read where its values may be missing', t => {
  const rust = script(t, `
    function count(d: Record<string, number | undefined>): string {
      let out = '';
      for (const [k, v] of Object.entries(d)) out += k + (v === undefined ? '?' : v) + ',';
      for (const k in d) out += k + d[k];
      return out + Object.keys(d).length + ('z' in d) + d['q'];
    }
    const totals: Record<string, number> = { a: 1 };
    totals['z'] = 2;
    console.log(count(totals), count({ q: 4 }));
  `);
  assert.match(rust, /fn count\(d: &Dict<f64>\)/u);
});

test('arrays and objects of such a dictionary stay shared', t => {
  script(t, `
    interface Row { n: number }
    function grow(d: Record<string, number[] | undefined>): string {
      let s = '';
      for (const k in d) { d[k]!.push(7); s += k + d[k]!; }
      return s;
    }
    const shared = [1];
    const lists: Record<string, number[]> = {};
    lists['a'] = shared;
    shared.push(2);
    console.log(grow(lists), shared.join());
    function sum(d: Record<string, Row | undefined>): number {
      let total = 0;
      for (const row of Object.values(d)) total += row ? row.n : 0;
      for (const [, row] of Object.entries(d)) { if (!row) continue; row.n++; total += row.n; }
      return total;
    }
    const rows: Record<string, Row> = {};
    rows['x'] = { n: 1 };
    const x = rows['x']!;
    x.n = 5;
    console.log(sum(rows), x.n, rows['x']!.n);
    const more: Record<string, Row | undefined> = rows;
    console.log(more['none'] === undefined, more['x'] === x, delete more['x'], Object.keys(rows).length);
  `);
});

test('views of one buffer in such a dictionary stay views', t => {
  script(t, `
    function sizes(d: Record<string, Uint8Array | undefined>): string { let s = ''; for (const k in d) s += k + d[k]!.length; return s; }
    const files: Record<string, Uint8Array> = {};
    const all = new Uint8Array([1, 2, 3]);
    files['a'] = all.subarray(1);
    files['a']![0] = 9;
    files['b'] = new Uint8Array(new ArrayBuffer(8), 2);
    console.log(sizes(files), all.join());
  `);
});

test('delete takes every kind of key of a dictionary, and gives true', t => {
  script(t, `
    const d: Record<string, number> = { a: 1, b: 2 };
    console.log(delete d['a'], delete d['zz'], Object.keys(d).join());
    class Box { held: Record<string, number> = { x: 1 }; drop(k: string): boolean { return k in this.held && delete this.held[k]; } }
    const box = new Box();
    console.log(box.drop('x'), box.drop('x'), Object.keys(box.held).length);
    const un: Record<string, unknown> = { q: 1 };
    console.log(delete un['q'], JSON.stringify(un));
    const drop = (k: string): boolean => delete d[k];
    console.log(drop('b'), JSON.stringify(d));
    const nums: Record<number, string> = { 1: 'a', 2: 'b' };
    delete nums[1];
    console.log(JSON.stringify(nums), delete nums[2]);
    const env: { [k: string]: number } = { one: 1, two: 2 };
    delete env.one;
    console.log(JSON.stringify(env));
  `, { noPropertyAccessFromIndexSignature: false });
});
