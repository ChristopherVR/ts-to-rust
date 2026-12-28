import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('unusual TypeScript source shapes pass clippy -D warnings and match Node.js', async t => {
  await compareStrings(t, `
const PI_APPROX = 3.14159265358979323846;

export function arithmeticShapes(x: number, y: number): string {
  const eq1 = x === x;
  const eq2 = x - x;
  const erase1 = x * 0;
  const erase2 = 0 / x;
  const zeroDiv = 0 / 0;
  const id1 = x + 0;
  const id2 = x * 1;
  const id3 = x / 1;
  const mod1 = x % 1;
  const neg = -1 * y;
  const approx = 2.718281828459045;
  const bitId = (x | 0) ^ 0;
  const bitMask = ((x | 0) & 1) === 2;
  const mid = (x + y) / 2;
  const mult = (x % 2) === 0;
  return [
    eq1, eq2, erase1, erase2, Number.isNaN(zeroDiv),
    id1, id2, id3, mod1, neg, approx.toFixed(4), PI_APPROX.toFixed(4),
    bitId, bitMask, mid, mult,
  ].join('|');
}

export function booleanAndBranchShapes(a: boolean, b: boolean, n: number): string {
  const cmpTrue = a === true;
  const cmpFalse = b !== false;
  const dblNeg = !(!a);
  const taut = a || true;
  const contr = a && false;
  const complex = (a && b) || (a && !b);
  const inRange = n >= 0 && n <= 10;

  let clamped = n;
  if (n < 0) {
    clamped = 0;
  } else if (n > 10) {
    clamped = 10;
  } else {
    clamped = n;
  }

  let nested = 0;
  if (a) {
    if (b) {
      nested = 1;
    }
  } else {
    if (n > 0) {
      nested = 2;
    }
  }

  let swappedA = 1;
  let swappedB = 2;
  swappedA = swappedB;
  swappedB = swappedA;

  let seq = 0;
  if (n > 5) {
    seq = 10;
  }

  const arr: number[] = [];
  arr.push(1);
  arr.push(1);

  let loopSum = 0;
  for (let i = 0; i < arr.length; i++) {
    loopSum += arr[i]!;
    continue;
  }

  const retVal = [
    cmpTrue, cmpFalse, dblNeg, taut, contr, complex, inRange,
    clamped, nested, swappedA, swappedB, seq, loopSum,
  ].join('|');
  return retVal;
}

export function run(): string {
  return arithmeticShapes(4, 3) + '||' + booleanAndBranchShapes(true, false, 7);
}
`, ['run']);
});
