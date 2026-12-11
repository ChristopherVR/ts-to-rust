import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// `record[key]` with a key typed as a union of the record's field names reads the field the key
// names (`INDEX[key]` of an `as const` table).
test('record reads by a key of its field names match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/record-key-reads.ts', import.meta.url), 'utf8'), ['keyed']);
});

test('record reads by other keys fail at conversion', async t => {
  const R = 'interface R { readonly a: number; readonly b: number }\n';
  await rejects(t, [
    ['an impure key', R + 'function k(): "a" | "b" { return "a"; }\nexport function f(r: R): number { return r[k()]; }',
      /expected a Uint8Array and a numeric index/u],
  ]);
});
