import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Fields named by Rust keywords (`type`, `self`) are records' struct fields with a trailing `_`.
test('record fields named by Rust keywords match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/keyword-fields.ts', import.meta.url), 'utf8'), ['keywords', 'unions']);
});
