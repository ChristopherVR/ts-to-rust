import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A union of records told apart by a boolean or number literal property (`ok: true`), like one
// told apart by a string literal, is one record whose other fields are optional.
test('boolean and number discriminated unions match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/literal-discriminants.ts', import.meta.url), 'utf8'), ['discriminants']);
});
