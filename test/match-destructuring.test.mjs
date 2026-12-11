import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// `const [all, a, b] = match` and `for (const [, hex] of text.matchAll(re))`: each name reads one
// capture, `undefined` when its group did not take part.
test('destructured regular expression matches match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/match-destructuring.ts', import.meta.url), 'utf8'), ['matches']);
});

test('other destructuring of a match fails at conversion', async t => {
  await rejects(t, [
    ['a default', 'export function f(s: string): string { const m = /(a)?/.exec(s); if (!m) return ""; const [, a = "x"] = m; return a; }',
      /plain names only/u],
    ['a rest element', 'export function f(s: string): number { const m = /(a)?/.exec(s); if (!m) return 0; const [, ...rest] = m; return rest.length; }',
      /plain names only/u],
  ]);
});
