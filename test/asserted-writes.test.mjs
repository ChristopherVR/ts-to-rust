// Element writes at an index a non-null assertion proved present (`const t = a[i]!; a[i] = a[j]!;
// a[j] = t`, `counts[d]!++`, `dp[i] = dp[i - 1]! + 1`): compiled code panics at a failed
// assertion, so the write after it stays inside the array or at its end (src/array-bounds.mjs).
// Compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const ALGORITHMS = `
export function bubble(): string {
  const a: number[] = [5, 2, 8, 1];
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < a.length - i - 1; j++) {
      if (a[j]! > a[j + 1]!) { const t = a[j]!; a[j] = a[j + 1]!; a[j + 1] = t; }
    }
  }
  return a.join();
}
function quick(a: number[], lo: number, hi: number): void {
  if (lo >= hi) return;
  const p = a[hi]!;
  let i = lo;
  for (let j = lo; j < hi; j++) {
    if (a[j]! < p) { [a[i], a[j]] = [a[j]!, a[i]!]; i++; }
  }
  [a[i], a[hi]] = [a[hi]!, a[i]!];
  quick(a, lo, i - 1);
  quick(a, i + 1, hi);
}
export function quicksort(): string { const a = [5, 2, 8, 1, 9, 3, 2]; quick(a, 0, a.length - 1); return a.join(); }
export function table(): string {
  const n = 10;
  const dp: number[] = new Array(n + 1).fill(0);
  dp[1] = 1;
  for (let i = 2; i <= n; i++) dp[i] = dp[i - 1]! + dp[i - 2]!;
  return String(dp[n]) + ':' + dp.join();
}
export function counted(): string {
  const counts: number[] = [0, 0, 0];
  const data = [1, 2, 1];
  for (const d of data) counts[d]!++;
  for (const d of data) counts[d]! += 10;
  return counts.join() + counts.length;
}
export function appended(): string {
  // A compound write one past the end appends NaN, as in JavaScript.
  const counts = [1];
  const at = [1];
  for (const d of at) counts[d]!++;
  return counts.join() + counts.length + String(Number.isNaN(counts[1]!));
}
class Board {
  cells: number[] = [1, 2, 3];
  bump(i: number): void { this.cells[i]! += 10; this.cells[i]!++; this.cells[i]! *= 2; }
  swap(i: number, j: number): void { const t = this.cells[i]!; this.cells[i] = this.cells[j]!; this.cells[j] = t; }
  all(): number[] { return this.cells; }
}
export function board(): string { const b = new Board(); b.bump(2); b.swap(0, 2); return b.all().join(); }
function shuffle<T>(a: T[], seed: number): void {
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 31 + 7) % 101;
    const j = s % (i + 1);
    const t = a[i]!; a[i] = a[j]!; a[j] = t;
  }
}
export function shuffled(): string { const a = ['a', 'b', 'c', 'd', 'e']; shuffle(a, 3); return a.join(); }
export function grid(): string {
  const g: number[][] = [[1, 2], [3, 4]];
  const at = (y: number, x: number): void => { g[y]![x] = g[y]![x]! * 10; };
  at(1, 0); at(0, 1);
  return JSON.stringify(g);
}
export function reversed(): string {
  const a = [1, 2, 3, 4, 5];
  for (let lo = 0, hi = a.length - 1; lo < hi; lo++, hi--) {
    const left = a[lo]!;
    const right = a[hi]!;
    a[lo] = right;
    a[hi] = left;
  }
  return a.join();
}
`;

test('writes after asserted reads match Node', t => compareStrings(t, ALGORITHMS,
  ['bubble', 'quicksort', 'table', 'counted', 'appended', 'board', 'shuffled', 'grid', 'reversed']));

const DENSE = 'class C { items: number[] = [1, 2, 3]; ';
const PAST_END = /an element write whose index may be past the end|a write past the end of an array|a field that may have holes/u;

test('writes an assertion does not prove fail', t => rejects(t, [
  ['two past the read', DENSE + 'f(i: number): void { const x = this.items[i]!; this.items[i + 2] = x; } }', PAST_END],
  ['before the read', DENSE + 'f(i: number): void { const x = this.items[i]!; this.items[i - 1] = x; } }', PAST_END],
  ['the index changed', DENSE + 'f(i: number): void { const x = this.items[i]!; i = i + 5; this.items[i] = x; } }', PAST_END],
  ['the array shortened', DENSE + 'f(i: number): void { const x = this.items[i]!; this.items.pop(); this.items[i] = x; } }', PAST_END],
  ['a read in one branch', DENSE + 'f(i: number, on: boolean): void { let x = 0; if (on) x = this.items[i]!; this.items[i] = x; } }', PAST_END],
  ['a read after a short circuit', DENSE + 'f(i: number, on: boolean): void { const x = on && this.items[i]! > 0; this.items[i] = x ? 1 : 0; } }', PAST_END],
  ['a read without an assertion', DENSE + 'f(i: number): void { const x = this.items[i] ?? 0; this.items[i] = x; } }', PAST_END],
  ['a read in a try block', DENSE + 'f(i: number): void { let x = 0; try { x = this.items[i]! - 1; } catch {} this.items[i] = x; } }', PAST_END],
  ['a read of another array', DENSE + 'other: number[] = [1]; f(i: number): void { const x = this.other[i]!; this.items[i] = x; } }', PAST_END],
]));
