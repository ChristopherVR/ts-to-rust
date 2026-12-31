// Arrays and typed arrays as `T | null | undefined`, and `===` of unions of different width.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('arrays and typed arrays that may be null or undefined keep the two apart and stay shared', async t => {
  await matchesNode(t, `
    function kind(a: Uint8Array | null | undefined): string {
      if (a === null) return 'null';
      if (a === undefined) return 'undef';
      return a.length + ':' + a[0]!;
    }
    function count(a: number[] | null | undefined): number { return a ? a.length : a === null ? -1 : -2; }
    function fill(a: Int32Array | null | undefined): void { if (a !== undefined && a !== null) a[0] = a[0]! + 5; }
    class State {
      table: Int32Array | null | undefined = undefined;
      set(table: Int32Array | null | undefined): void { this.table = table; }
      read(): string { return this.table === undefined ? 'undef' : this.table === null ? 'null' : this.table.join('-'); }
    }
    let built: Int32Array | undefined;
    function fixed(): Int32Array {
      if (!built) { built = new Int32Array(3); built[1] = 7; }
      return built;
    }
    export function run(): string {
      const out: string[] = [];
      const bytes = new Uint8Array([4, 5]);
      out.push(kind(bytes), kind(null), kind(undefined), bytes.join());
      const list = [1, 2, 3];
      out.push(String(count(list)), String(count(null)), String(count(undefined)), String(list.length));
      const ints = new Int32Array(2);
      fill(ints); fill(null); fill(undefined); fill(ints);
      out.push(ints.join());
      const state = new State();
      const seen = [state.read()];
      state.set(null); seen.push(state.read());
      state.set(ints); ints[1] = 9; seen.push(state.read());
      state.set(fixed()); fixed()[0] = 2; seen.push(state.read(), fixed().join());
      return [...out, ...seen].join(' ');
    }
  `);
});

test('=== of two unions where one has more members matches Node', async t => {
  await matchesNode(t, `
    interface Point { x: number }
    function same(a: number | string | undefined, b: number | string | Point | undefined): string {
      return [a === b, a !== b, b === a].join();
    }
    function other(a: number | string, b: number | string | Point | boolean): string { return String(a === b) + (b !== a); }
    export function run(): string {
      const out: string[] = [];
      const p: Point = { x: 1 };
      for (const a of [1, '1', undefined, NaN]) for (const b of [1, '1', p, undefined, NaN]) out.push(same(a, b));
      for (const a of [1, 'x']) for (const b of [1, 'x', p, false]) out.push(other(a, b));
      return out.join(' ');
    }
  `);
});

test('choices between calls that never return, and reads through true assertions, match Node', async t => {
  await matchesNode(t, `
    function bad(m: string): never { throw new TypeError(m); }
    function pick(a: number): string { return a === 1 ? bad('one') : a === 2 ? bad('two') : bad('many'); }
    function part(a: number): string | number { const x: string | number = a > 1 ? bad('b') : a === 1 ? 5 : bad('z'); return x; }
    function stop(a: number): void { a > 1 ? bad('s1') : bad('s2'); }
    export function choices(): string {
      const out: string[] = [];
      for (const n of [1, 2, 3, 0]) for (const k of [0, 1, 2]) {
        try { out.push(k === 0 ? pick(n) : k === 1 ? String(part(n)) : String(stop(n))); } catch (e) { out.push((e as Error).message); }
      }
      return out.join();
    }
    function fill(out: Uint8Array): Uint8Array { out[0] = 1; return out; }
    function read(input: string | Uint8Array): string {
      if (Array.isArray(input as Uint8Array)) return 'array';
      if (typeof input === 'string') return 's';
      const kept = input as Uint8Array;
      kept[2] = 8;
      return (input as Uint8Array).length + (input as Uint8Array).join('-') + (input as Uint8Array)[1] + ((input as Uint8Array) === kept);
    }
    export function assertions(): string {
      const bytes = new Uint8Array(3);
      const same = fill(bytes);
      same[1] = 2;
      return read(bytes) + read('x') + bytes.join() + (same === bytes);
    }
  `);
});
