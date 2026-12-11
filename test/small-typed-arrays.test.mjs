import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Uint16Array, Int16Array and Int8Array are owned vectors like the other typed arrays: element
// writes convert with ToUint16, ToInt16 and ToInt8, reads past the end are undefined.
const SOURCE = `
interface Huffman { counts: Uint16Array; symbols: Uint16Array }

function build(lengths: readonly number[], n: number): Huffman {
  const counts = new Uint16Array(16), symbols = new Uint16Array(n);
  for (let i = 0; i < n; i++) counts[lengths[i]!]!++;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 15; i++) offs[i + 1] = offs[i]! + counts[i]!;
  for (let i = 0; i < n; i++) {
    if (!lengths[i]) continue;
    symbols[offs[lengths[i]!]!] = i;
    offs[lengths[i]!]!++;
  }
  return { counts, symbols };
}

export function huffman(): string {
  const h = build([2, 1, 3, 3, 0, 2], 6);
  return [...h.counts].join(',') + ' / ' + [...h.symbols].join(',');
}

export function conversions(): string {
  const values = [0, 1, -1, 255, 256, 32767, 32768, 65535, 65536, -32769, 1.9, -1.9, NaN, Infinity, -Infinity, 1e10];
  const u16 = new Uint16Array(values);
  const i16 = new Int16Array(values);
  const i8 = new Int8Array(values);
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) out.push(u16[i] + ':' + i16[i] + ':' + i8[i]);
  i16[0] = 40000;
  i16[3]!--;
  (u16[4]!)++;
  const plain = [1.5];
  plain[0]!++;
  plain[1]!--;
  out.push(String(plain[0]), String(plain.length), String(plain[1]));
  i8[1] = 200;
  u16[2] = -2;
  out.push(String(i16[0]), String(i8[1]), String(u16[2]), String(u16[99]), String(u16.length + i16.byteLength + i8.byteLength));
  return out.join(' ');
}

const TABLE = new Int16Array([1, 70000, -1, 40000]);

export function from(): string {
  const t = TABLE[1]! + TABLE[3]! + TABLE.length;
  const a = Uint16Array.from([70000, 3]);
  const b = Int16Array.of(-40000, 7);
  let sum = 0;
  for (const v of b) sum += v;
  return [...a].join('-') + ' ' + [...b].join('-') + ' ' + sum + ' ' + a.slice(1).length + ' ' + t;
}
`;

test('16-bit and signed 8-bit typed arrays match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['huffman', 'conversions', 'from']);
});

// Callbacks over arrays of owned bytes take a Uint8Array parameter (a borrowed view of the element).
const BYTE_CALLBACKS = `
export function main(): string {
  const chunks: Uint8Array[] = [new Uint8Array([1, 2, 3]), new Uint8Array(5)];
  const counts = chunks.map((payload) => Math.ceil(payload.length / 2));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length + (chunk[0] ?? 0), 0);
  const big = chunks.filter((c) => c.length > 3).length;
  chunks.forEach((c, i) => { counts.push(c.length * i); });
  return counts.join(',') + ' ' + total + ' ' + big;
}
`;

test('callbacks over arrays of Uint8Array match JavaScript', async t => {
  await compareStrings(t, BYTE_CALLBACKS, ['main']);
});
