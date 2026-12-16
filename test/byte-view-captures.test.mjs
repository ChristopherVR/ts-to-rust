import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A function value returned from a function that takes a byte view (`DataView`, `Uint8Array`)
// reads the view after the call returns: it owns a copy of the bytes, as it does of an array.
const SOURCE = `
type Lookup = (code: number) => number;

function table(view: DataView, at: number): Lookup {
  const count = view.getUint16(at);
  return code => (code < count ? view.getUint16(at + 2 + code * 2) : -1);
}

function sum(bytes: Uint8Array): () => number {
  return () => {
    let total = 0;
    for (const byte of bytes) total += byte;
    return total;
  };
}

export function lookups(): string {
  const bytes = new Uint8Array([0, 3, 0, 10, 1, 0, 255, 255]);
  const find = table(new DataView(bytes.buffer), 0);
  const total = sum(new Uint8Array([7, 8, 9]));
  return [find(0), find(1), find(2), find(3), total()].join(',');
}
`;

test('function values capturing byte views match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['lookups']);
});
