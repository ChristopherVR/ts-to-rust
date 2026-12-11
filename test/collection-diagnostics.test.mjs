import { test } from 'node:test';
import { rejects } from './support/compare.mjs';

// An unsupported Map or Set names its unsupported key or value type rather than its first method.
test('unsupported Map and Set types name their key or value', async t => {
  await rejects(t, [
    ['a value', 'const M = new Map<number, TextDecoder>();\nexport function f(): number { return M.size; }',
      /Map<number, TextDecoder> \(value TextDecoder \(method decode\)\)/u],
    ['a key', 'export function f(s: Set<object>): number { return s.size; }',
      /Set<object> \(key object: only numbers, strings and booleans\)/u],
  ]);
});
