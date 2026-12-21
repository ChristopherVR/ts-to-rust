import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('conditional insertion into sparse nested arrays uses present slots, including repeated keys', async t => {
  await compareStrings(t, `
    export function layers(): string {
      const rank = new Map<string, number>();
      rank.set('a', 0);
      rank.set('b', rank.get('a')! + 3);
      const groups: string[][] = [];
      for (const id of ['b', 'a', 'b']) {
        const level = rank.get(id) ?? 0;
        (groups[level] ??= []).push(id);
      }
      return groups.map(row => row.join('')).join('/') + ':' + groups.length;
    }
  `, ['layers']);
});

test('counted updates of fresh, shared, spread and parameter arrays preserve density', async t => {
  await compareStrings(t, `
    function plus(...ns: number[]): number {
      let n = 0;
      for (const v of ns) n += v;
      return n;
    }
    function step(state: number[], pos: number): number {
      const temp = [...state];
      for (let i = 0; i < 4; i++) state[i] = plus(temp[i] ?? 0, 2);
      let next = pos; next = (next + 1) % 4; return next;
    }
    function fill(src: number[]): number[] {
      const out: number[] = new Array(src.length);
      for (let i = 0; i < src.length; i++) out[i] = src[i]! + 1;
      return out;
    }
    export function result(): string {
      const a = [...fill([1, 2, 3])];
      const slots: number[] = [];
      let pos = 0;
      for (let i = 0; i < 6; i++) { pos = step(a, pos); slots[pos] = i; }
      const out = [...a];
      out[8] = 10;
      return a.join(',') + '/' + slots.join(',') + '/' + out.map(n => n + 1).join(',');
    }
  `, ['result']);
});

test('a local optional set is initialized lazily and changes remain visible across iterations', async t => {
  await compareStrings(t, `
    export function result(): string {
      let seen: Set<string> | undefined;
      let out = '';
      for (const v of ['a', 'b', 'a']) {
        seen ??= new Set();
        if (seen.has(v)) out += v;
        seen.add(v);
      }
      return out;
    }
  `, ['result']);
});

test('module-local builders create independent arrays per instance', async t => {
  await compareStrings(t, `
    class Builder {
      private readonly rows: string[] = [];
      add(line: string): void { const [key, ...rest] = line.split(' '); this.rows.push(key! + ':' + rest.join('-')); }
      finish(): string[] { return this.rows; }
    }
    function build(line: string): string[] { const out = new Builder(); out.add(line); return out.finish(); }
    const first = build('a b c');
    const second = build('c d');
    export function result(): string { return first.join(',') + '/' + second.join(','); }
  `, ['result']);
});
