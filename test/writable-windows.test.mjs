import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// `const w = o.subarray(a, b)` written through while its owned source `o` is not used is a mutable
// borrow of `o`'s window: every write lands in `o`, as through a view.
test('writable windows of owned bytes match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/writable-windows.ts', import.meta.url), 'utf8'), ['main']);
});

// A source used while the window is in use: the window is a view sharing it (each use borrows
// the window afresh), so reads of the source see the writes through the window.
test('a window whose source is read meanwhile shares it as in JavaScript', async t => {
  await compareStrings(t, `
export function main(): string {
  const o = new Uint8Array(4); const w = o.subarray(1); w[0] = 5; const x = o[1] ?? 0; w[1] = 6; return x + ';' + o.join();
}
`, ['main']);
});

// A window that a continue leaves before its last use is not copied: it borrows the source
// (`&mut o[i..]`, see typedWindow), so every write lands in `o` as in JavaScript.
test('writable windows left early by a continue match JavaScript', async t => {
  await compareStrings(t, `
export function main(): string {
  const o = new Uint8Array(4);
  for (let i = 0; i < 3; i++) { const w = o.subarray(i); w[0] = i + 7; if (i) continue; w[1] = 1; }
  return o.join(',');
}
`, ['main']);
});
