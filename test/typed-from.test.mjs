// `Uint8Array.from` (and `Uint32Array.from`, `Int32Array.from`) compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
function show(bytes: Uint8Array): string { const out: number[] = []; for (const b of bytes) out.push(b); return out.join(','); }
function words(xs: Uint32Array): string { const out: number[] = []; for (let i = 0; i < xs.length; i++) out.push(xs[i]!); return out.join(','); }
function ints(xs: Int32Array): string { const out: number[] = []; for (let i = 0; i < xs.length; i++) out.push(xs[i]!); return out.join(','); }

export function plain(): string {
  const numbers = [1, 255, 256, -1, 1.9, -0, NaN, Infinity, 300.5];
  const copy = Uint8Array.from(new Uint8Array([7, 8, 9]));
  return show(Uint8Array.from(numbers)) + ' ' + show(copy) + ' ' + Uint8Array.from([] as number[]).length;
}

export function mapped(): string {
  const octets = 'e2%82%ac'.split('%');
  const bytes = Uint8Array.from(octets, (octet) => Number.parseInt(octet, 16));
  const indexed = Uint8Array.from([10, 20, 30], (value, index) => value * index + 250);
  const unsigned = Uint32Array.from([1, -1, 2 ** 32 + 5], (value) => value * 3);
  const signed = Int32Array.from([2 ** 31, -(2 ** 31) - 1]);
  const local = new Uint8Array([104, 105]);
  return show(bytes) + ' ' + show(indexed) + ' ' + words(unsigned) + ' ' + ints(signed) + ' '
    + new TextDecoder().decode(bytes) + new TextDecoder().decode(Uint8Array.from(octets, (octet) => Number.parseInt(octet, 16))) + new TextDecoder().decode(local);
}
`;

test('typed array from() matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['plain', 'mapped']);
});

test('typed array from() outside the supported forms fails at conversion', async t => {
  await rejects(t, [
    ['thisArg', 'export function f(): number { return Uint8Array.from([1], (v) => v, undefined).length; }\n', /takes a source and an optional mapping function/u],
    ['string source', 'export function f(): number { return Uint8Array.from(\'ab\', (c) => c.charCodeAt(0)).length; }\n', /needs an array source/u],
    ['set source', 'export function f(): number { return Uint8Array.from(new Set([1, 2])).length; }\n', /needs a number array or a typed array/u],
  ]);
});
