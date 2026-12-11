import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
// Compiled code only makes Uint8Arrays, so 'Uint8Array | Uint8ClampedArray' is the Uint8Array.
export function clamped(): string {
  return sum(new Uint8Array([1, 2, 250])) + ',' + sum(new Uint8Array(0));
}

function sum(bytes: Uint8Array | Uint8ClampedArray): number {
  let total = 0;
  for (let i = 0; i < bytes.length; i++) total += bytes[i]!;
  for (const byte of bytes) total += byte;
  return total;
}
`;

test('a Uint8Array | Uint8ClampedArray parameter reads as a Uint8Array', async t => {
  await compareStrings(t, SOURCE, ['clamped']);
});
