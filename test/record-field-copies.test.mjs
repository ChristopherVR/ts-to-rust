import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// An array or typed array held by a record, bound to a const local (`const xs = r.xs`,
// `const { xs } = r`): records never change, and neither may the local, so the copy the local
// owns is indistinguishable from JavaScript's shared array.
test('const locals of record arrays match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/record-field-copies.ts', import.meta.url), 'utf8'), ['aliases']);
});
