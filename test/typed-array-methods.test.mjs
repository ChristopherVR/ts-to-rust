// Typed array join, indexOf, lastIndexOf, includes, reverse and sort compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('a guarded optional typed array lends its contents to a mutating function', async t => {
  await compareStrings(t, `
    function write(out: Uint8Array, start: number): void { out.set([42, 255], start); }
    function run(ok: boolean): string {
      const out = ok ? new Uint8Array(3) : null;
      if (out === null) return "none";
      write(out, 1);
      return out.join(",");
    }
    export function contents(): string { return run(false) + "/" + run(true); }
  `, ['contents']);
});

const SOURCE = `
export function reads(): string {
  const bytes = new Uint8Array([3, 1, 255, 0, 3, 128]);
  const shorts = new Int16Array([-5, 300, -32768, 0, 7]);
  const words = new Uint32Array([4294967295, 0, 17, 4294967295]);
  const signed = new Int8Array([-1, -128, 127, 0]);
  const needles = [3, 1, 255, 256, 0, -0, NaN, -5, 4294967295, -1, 128, 1.5, Infinity, -128];
  const out: string[] = [bytes.join(), bytes.join(' - '), shorts.join(''), words.join(';'), signed.join(), new Uint8Array(0).join('x')];
  for (const n of needles) {
    out.push(String(bytes.indexOf(n)), String(bytes.lastIndexOf(n)), String(bytes.includes(n)),
      String(shorts.indexOf(n)), String(words.lastIndexOf(n)), String(signed.includes(n)));
  }
  return out.join('|');
}

function sorted(input: Int16Array): string {
  const copy = input.slice();
  copy.sort();
  return copy.join();
}

function flip(values: Uint8Array): void {
  values.reverse();
}

export function reorders(): string {
  const bytes = new Uint8Array([3, 1, 255, 0, 3, 128, 10, 2]);
  const shorts = new Int16Array([-5, 300, -32768, 0, 7, 32767, -1]);
  const words = new Uint32Array([4294967295, 0, 17, 2147483648, 3]);
  bytes.sort();
  shorts.reverse();
  const before = shorts.join();
  shorts.sort();
  words.reverse();
  words.sort();
  const empty = new Int8Array(0);
  empty.sort();
  empty.reverse();
  flip(bytes);
  return [bytes.join(), before, shorts.join(), words.join(), empty.join(), sorted(new Int16Array([9, -9, 0, 100]))].join(' ');
}
`;

test('typed array reading and reordering methods match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['reads', 'reorders']);
});

test('typed array methods outside the supported forms fail at conversion', async t => {
  await rejects(t, [
    ['sort with a comparator', 'export function f(): string { const t = new Uint8Array([2, 1]); t.sort((a, b) => b - a); return t.join(); }\n', /typed array sort is unsupported/u],
  ]);
});

test('the typed array sort returns is the sorted one', async t => {
  await compareStrings(t, `
    export function f(): string {
      const t = new Uint8Array([2, 1]);
      const u = t.sort();
      u[0] = 9;
      return t.join() + '/' + u.join() + String(t === u);
    }
  `, ['f']);
});
