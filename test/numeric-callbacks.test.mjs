import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';

const source = `
function bytes(data: Uint8Array): number {
  const numbers: number[] = [];
  for (const x of data) numbers.push(x);
  return numbers.filter(x => x % 2 === 0).map(x => x * x).reduce((sum, x) => sum + x, 0);
}
function sub(values: number[]): number {
  return values.filter(v => v > -20).map(v => 2 - v).reduce((a, v) => a - v, 0);
}
function divide(values: number[]): number {
  return values.map(v => v / 3).reduce((a, n) => a + n, 0.125);
}
function indexed(values: number[]): number {
  return values.filter(v => v !== 0).map((v, i) => v * i).reduce((a, n) => a + n, 0);
}
function repeated(values: number[]): number {
  return values.map(v => v + 2).reduce((a, n) => a + n * n, 0);
}
function effects(values: number[]): number {
  let count = 0;
  return values.filter(v => { count++; return v > 0; })
    .map(v => v + count).reduce((a, n) => a + n, 0);
}
export function testArrays(): string {
  const v = [1, 3.25, 0, -2, 91, -70.5];
  return [bytes(new Uint8Array(0)), bytes(new Uint8Array([255, 12, 0, 39, 70])),
    bytes(new Uint8Array(70000).fill(254)), sub(v), divide(v), indexed(v), repeated(v), effects(v),
    divide([]), sub([])].join('|');
}
`;

test('numeric reductions preserve JS rounding, indexes and callback effects', async t => {
  await compareStrings(t, source, ['testArrays']);
});

test('only independent arithmetic callbacks run as a single loop', t => {
  const { write, read, compile } = workspace(t);
  write('entry.ts', source);
  success(compile());
  const rust = read('generated.rs');
  assert.equal(rust.match(/let mut (?:__tsr_)?total\b/gu)?.length, 3);
  assert.match(rust, /\.sum::<u32>\(\)/u);
});
