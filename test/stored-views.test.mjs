import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A Uint8Array view (`subarray`) stored as owned bytes (returned, kept in a field or an array)
// is copied. The copy is exact when no code writes the bytes it views while both are in use,
// which a whole-program analysis of which byte values may share memory proves (see
// src/aliases.mjs); writes to other bytes (a fresh header) do not matter.
test('stored views of bytes nothing writes match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/stored-views.ts', import.meta.url), 'utf8'), ['main']);
});

// Owned bytes kept in an array and then written are shared (handles), so the kept bytes show
// the write, as in JavaScript.
test('owned bytes kept and then written match JavaScript', async t => {
  await compareStrings(t, `export function kept(): string {
  const b = Uint8Array.of(1, 2); const keep: Uint8Array[] = [b]; b[0] = 9; return String(keep[0]?.[0] ?? 0) + ' ' + b.join();
}`, ['kept']);
});
