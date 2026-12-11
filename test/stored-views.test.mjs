import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A Uint8Array view (`subarray`) stored as owned bytes (returned, kept in a field or an array)
// is copied. The copy is exact when no code writes the bytes it views while both are in use,
// which a whole-program analysis of which byte values may share memory proves (see
// src/aliases.mjs); writes to other bytes (a fresh header) do not matter.
test('stored views of bytes nothing writes match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/stored-views.ts', import.meta.url), 'utf8'), ['main']);
});

// Where the program may write the viewed bytes, JavaScript would show the write through both the
// source and the stored view, which a copy cannot: conversion fails.
test('stored views of bytes the program writes fail at conversion', async t => {
  await rejects(t, [
    ['the source written afterwards', `export function f(): number {
  const b = new Uint8Array(4); const keep: Uint8Array[] = [];
  keep.push(b.subarray(1, 3)); b[1] = 9; return keep[0]?.[0] ?? 0;
}`, /program may write them/u],
    ['the stored view written', `interface Box { d: Uint8Array }
function box(src: Uint8Array): Box { return { d: src.subarray(0, 2) }; }
export function f(): number { const src = Uint8Array.of(1, 2, 3); const r = box(src); r.d[0] = 5; return src[0] ?? 0; }`, /program may write them/u],
    ['the source written by a callee', `function poke(x: Uint8Array): void { x[0] = 1; }
function keep(src: Uint8Array): Uint8Array { return src.subarray(0, 2); }
export function f(): number { const b = new Uint8Array(3); const k = keep(b); poke(b); return k[0] ?? 0; }`, /program may write them/u],
    ['a fill after a view in the same loop', `function parts(): Uint8Array[] {
  const out = new Uint8Array(4); const keep: Uint8Array[] = [];
  for (let i = 0; i < 2; i++) { out[0] = i; keep.push(out.subarray(0, 2)); }
  return keep;
}
export function f(): number { return parts()[0]?.[0] ?? 0; }`, /program may write them/u],
    ['the source filled', `function keep(src: Uint8Array): Uint8Array { return src.subarray(1); }
export function f(): number { const b = new Uint8Array(3); const k = keep(b); b.fill(4); return k[0] ?? 0; }`, /program may write them/u],
  ]);
});

// Owned bytes kept in an array and then written are shared (handles), so the kept bytes show
// the write, as in JavaScript.
test('owned bytes kept and then written match JavaScript', async t => {
  await compareStrings(t, `export function kept(): string {
  const b = Uint8Array.of(1, 2); const keep: Uint8Array[] = [b]; b[0] = 9; return String(keep[0]?.[0] ?? 0) + ' ' + b.join();
}`, ['kept']);
});
