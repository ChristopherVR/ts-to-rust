import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Host feature detection folds under the target assumption that `globalThis` holds only the
// ECMAScript built-ins (the compared globals are absent in Node too). Math constants are literals.
const SOURCE = `
function host(): string {
  if (typeof globalThis === 'undefined') return 'no global object';
  if (typeof globalThis.document !== 'undefined') return 'browser';
  if (typeof globalThis.window?.navigator === 'object') return 'window';
  return 'none';
}

export function detect(): string {
  return host() + ' ' + (typeof globalThis === 'object');
}

export function constants(): string {
  const tau = Math.PI * 2;
  return [tau, Math.E, Math.LN2, Math.LN10, Math.LOG2E, Math.LOG10E, Math.SQRT2, Math.SQRT1_2].join(',');
}
`;

test('host detection and Math constants match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['detect', 'constants']);
});

test('host reads that would throw, and ECMAScript globals, are not folded', async t => {
  await rejects(t, [
    ['a missing global read without ?.', "export function f(): boolean { return typeof globalThis.window.navigator === 'object'; }",
      /typeof|unsupported|expected/u],
    ['an ECMAScript global', "export function f(): boolean { return typeof globalThis.Math === 'object'; }", /typeof|unsupported|expected/u],
  ]);
});

// A built-in prototype member that the lib files lack, read through a cast to feature-detect it
// (Node.js 24 has no `Uint8Array.prototype.toBase64`): the read and the `const` holding it are
// `undefined`, so the portable branch runs.
const PROTOTYPE_SOURCE = `
const nativeToHex = (Uint8Array.prototype as Uint8Array & { toHexString?: (this: Uint8Array) => string }).toHexString;

export function hex(values: number[]): string {
  const bytes = new Uint8Array(values);
  if (nativeToHex) return nativeToHex.call(bytes);
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function probe(): string {
  const direct = typeof (Uint8Array.prototype as Uint8Array & { toHexString?: () => string }).toHexString;
  return direct + ' ' + (nativeToHex === undefined) + ' ' + hex([1, 171, 255]);
}
`;

test('undeclared built-in prototype members read undefined, as in Node.js', async t => {
  await compareStrings(t, PROTOTYPE_SOURCE, ['probe']);
});
