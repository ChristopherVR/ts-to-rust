import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// An array or typed array held by a record, bound to a const local (`const xs = r.xs`,
// `const { xs } = r`): records never change, and neither may the local, so the copy the local
// owns is indistinguishable from JavaScript's shared array.
test('const locals of record arrays match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/record-field-copies.ts', import.meta.url), 'utf8'), ['aliases']);
});

test('record arrays bound to locals cannot change', async t => {
  const R = 'interface R { xs: number[]; bytes: Uint8Array }\n';
  await rejects(t, [
    ['push', R + 'export function f(r: R): number { const a = r.xs; a.push(1); return r.xs.length; }', /cannot change/u],
    ['element write', R + 'export function f(r: R): number { const a = r.xs; a[0] = 1; return r.xs[0] ?? 0; }', /cannot change/u],
    ['typed write', R + 'export function f(r: R): number { const { bytes } = r; bytes[0] = 1; return r.bytes[0] ?? 0; }', /cannot change/u],
    ['fill', R + 'export function f(r: R): number { const a = r.bytes; a.fill(1); return r.bytes[0] ?? 0; }', /cannot change/u],
    ['a changing callee', R + 'function g(a: number[]): void { a.push(1); }\n'
      + 'export function f(r: R): number { const a = r.xs; g(a); return r.xs.length; }', /cannot change/u],
    ['let', R + 'export function f(r: R): number { let { xs } = r; xs = [1]; return xs.length; }', /destructuring a collection field/u],
  ]);
});
