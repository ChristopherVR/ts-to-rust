// Generated code keeps the shape of its source, and builds under Clippy with `-D warnings`
// (compareStrings builds with it) whatever that shape is.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('programs with dead stores, redundant conditions and self assignments build without warnings', async t => {
  await compareStrings(t, `
function isNan(x: number): boolean { return x !== x; }
function isEven(n: number): boolean { if (n % 2 === 0) { return true; } return false; }
function ignores(a: number, unused: string): number { return a; }
export function stores(): string {
  let flag = false;
  let value = 1;
  value = value;
  let neverRead = 0;
  neverRead = 5;
  const unusedThing = 2;
  if (value > 0) { flag = true; } else { flag = false; }
  const same = value === 1 || value === 1;
  return String(isNan(NaN)) + value + flag + same + ignores(2, 'q');
}
export function loops(): string {
  let count = 0;
  while (true) { count++; break; }
  for (;;) { count++; if (count > 3) break; }
  if (true) { count += 0; }
  let a = 1;
  let b = 2;
  const t = a;
  a = b;
  b = t;
  return String(count) + a + b + isEven(4);
}
export function conditions(): string {
  const xs = [1, 2, 3];
  let found = false;
  for (let i = 0; i < xs.length; i++) { if (xs[i] === 2) { found = true; break; } }
  const y = found === true ? true : false;
  if (found == true) return 'y' + y + !(y === false);
  else if (found === false) { return 'n'; }
  return 'z';
}
class Account {
  private total = 0;
  equals(other: Account): boolean { if (this.total === other.total) { return true; } else { return false; } }
}
export function methods(): string { const a = new Account(); return String(a.equals(a)); }
`, ['stores', 'loops', 'conditions', 'methods']);
});

test('programs with negated comparisons, identical branches and long parameter lists build without warnings', async t => {
  await compareStrings(t, `
function sum(a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number): number { return a + b + c + d + e + f + g + h; }
export function negated(): string {
  let t = 3;
  t = 1 + t;
  let total = 0;
  for (const price of [1, 2]) total = total + price * 2;
  return String(!(t < NaN)) + String(!(t >= 2)) + t + total;
}
export function branches(): string {
  const n = 3;
  let r = '';
  if (n > 1) { r = 'a'; } else { r = 'a'; }
  if (n > 0) { r += 'x'; } else if (n > 0) { r += 'y'; }
  return r + sum(1, 2, 3, 4, 5, 6, 7, 8);
}
`, ['negated', 'branches']);
});
