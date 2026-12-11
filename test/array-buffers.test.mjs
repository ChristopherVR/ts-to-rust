import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// An ArrayBuffer is its bytes: `new ArrayBuffer(n)`, `byteLength`, `slice`, and Uint8Array and
// DataView views over a whole buffer that share its bytes (writes through one show through
// the others), as in JavaScript; and DataViews over a window of a Uint8Array's bytes.
test('ArrayBuffers and views over them match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/array-buffers.ts', import.meta.url), 'utf8'), ['scratch', 'views', 'windows']);
});

test('ArrayBuffer sharing the compiled code cannot reproduce fails closed', async t => {
  await rejects(t, [
    ['a Uint32Array over a buffer', 'export function f(): number { return new Uint32Array(new ArrayBuffer(8)).length; }', /only a Uint8Array can view an ArrayBuffer/u],
    // Stored and used again, a buffer nothing writes is stored as a copy (src/byte-aliases.mjs);
    // one written afterwards would show the write through the stored view.
    ['a view of a buffer used again and written', 'export function f(): number { const b = new ArrayBuffer(2); const u = [new Uint8Array(b)]; new Uint8Array(b)[0] = 1; return b.byteLength + (u[0]?.[0] ?? 0); }', /cannot be used afterwards/u],
    ['a DataView write through a window', 'export function f(): number { const b = new Uint8Array(4); new DataView(b.buffer, 1, 2).setUint8(0, 1); return b[1] ?? 0; }', /writes through a window of the bytes are unsupported/u],
    ['a window of a borrowed array without its byteOffset', 'export function f(b: Uint8Array): number { return new DataView(b.buffer, 1, 2).getUint8(0); }', /must add its byteOffset/u],
    ['a view with an offset of a buffer used twice', 'export function f(): number { const b = new ArrayBuffer(4); const v = new DataView(b); v.setUint8(1, 7); return new Uint8Array(b, 1, 2)[0] ?? 0; }', /read more than once/u],
  ]);
});
