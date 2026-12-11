import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A collection local owns a value chosen by a conditional or `??` when every operand is fresh;
// a reassigned defaulted parameter is a mutable local, as JavaScript parameters are.
const SOURCE = `
function group(n: number): Uint8Array { const out = new Uint8Array(n); out[0] = 7; return out; }
function pick(xs: readonly number[]): number[] | undefined { return xs.length ? [...xs] : undefined; }
function fail(message: string): never { throw new Error(message); }

function sizes(packed: boolean): string {
  const prefix = packed ? group(3) : new Uint8Array();
  const suffix = !packed ? group(1) : new Uint8Array([1, 2]);
  return prefix.length + '/' + suffix.length + '/' + (prefix[0] ?? -1);
}

function lists(xs: readonly number[]): string {
  const list = pick(xs) ?? [];
  list.push(9);
  return list.join(',');
}

function required(xs: readonly number[]): string {
  try {
    const list = pick(xs) ?? fail('empty');
    list.push(1);
    return String(list.length);
  } catch (error) {
    return String(error);
  }
}

function flatten(n: number, segments = 16): number {
  if (!Number.isFinite(segments) || segments < 1) segments = 16;
  segments = Math.min(4096, Math.floor(segments));
  segments += 0.5;
  return n * segments;
}

export function main(): string {
  return [sizes(true), sizes(false), lists([]), lists([4, 5]), required([]), required([3]),
    String(flatten(1)), String(flatten(2, 0)), String(flatten(3, 2.5)), String(flatten(1, 1e9)), String(flatten(1, NaN))].join(' ');
}
`;

test('fresh conditional locals and reassigned defaulted parameters match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['main']);
});
