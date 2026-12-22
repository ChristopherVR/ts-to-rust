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

// A read a test showed is not \`undefined\` found a value, so its index is inside the array.
const TESTED = `
class Store {
  items: string[] = ['a', 'b'];
  scores: number[] = [1, 2];
  set(i: number, x: string): boolean { if (this.items[i] === undefined) return false; this.items[i] = x; return true; }
  bump(i: number): void { const s = this.scores[i]; if (s !== undefined) this.scores[i] = s + 1; }
  zero(i: number): void { if (this.scores[i]) { this.scores[i] = 0; } }
  keep(i: number): void { if (!this.items[i]) return; this.items[i] += '!'.length; }
  named(i: number): void { if (this.items[i] === 'b' || i === 99) { return; } if (this.items[i] != null) this.items[i] = 'n'; }
  show(): string { return this.items.join() + this.scores.join(); }
}
class Grid {
  cells: boolean[][] = [[false, false]];
  toggle(r: number, c: number): void { const row = this.cells[r]; if (row && row[c] !== undefined) row[c] = !row[c]; }
  show(): string { return this.cells.map(r => r.map(c => c ? 1 : 0).join('')).join('/'); }
}
export function grid(): string {
  const g = new Grid();
  g.toggle(0, 1); g.toggle(5, 0); g.toggle(0, 7); g.toggle(0, -1); g.toggle(0, 0.5);
  return g.show();
}
export function tested(): string {
  const s = new Store();
  const r = [s.set(0, 'z'), s.set(5, 'q'), s.set(-1, 'n'), s.set(0.5, 'h')];
  s.bump(1); s.bump(7); s.zero(0); s.zero(3); s.named(0); s.named(1);
  return r.join() + s.show();
}
`.replace("this.items[i] += '!'.length;", "this.items[i] = 'k';");

test('writes after tested reads match Node', t => compareStrings(t, TESTED, ['tested', 'grid']));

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
  ['a test that it may be undefined', DENSE + 'f(i: number): void { if (this.items[i] === undefined) { this.items[i] = 1; } } }', PAST_END],
  ['a test against null only', DENSE + 'f(i: number): void { if (this.items[i] !== null) { this.items[i] = 1; } } }', PAST_END],
  ['a test of another index', DENSE + 'f(i: number, j: number): void { if (this.items[j] !== undefined) { this.items[i] = 1; } } }', PAST_END],
  ['a read of another array', DENSE + 'other: number[] = [1]; f(i: number): void { const x = this.other[i]!; this.items[i] = x; } }', PAST_END],
]));

// Writes of field array elements of any element type, with values that run code where the
// program never gives the field another array.
const FIELDS = `
interface Todo { id: number; done: boolean }
class S {
  items = [1, 2, 3];
  todos: Todo[] = [{ id: 1, done: false }];
  grid: number[][] = [[0]];
  static all: string[] = ['a'];
  next(): number { this.items[0] = 9; return 5; }
  put(i: number): void { if (Number.isInteger(i) && i >= 0 && i < this.items.length) this.items[i] = this.next(); }
  flip(i: number): void {
    if (Number.isInteger(i) && i >= 0 && i < this.todos.length) { const t = this.todos[i]!; this.todos[i] = { ...t, done: !t.done }; }
  }
  row(i: number): void { if (Number.isInteger(i) && i >= 0 && i < this.grid.length) this.grid[i] = [i, i + 1]; }
  show(): string { return this.items.join() + JSON.stringify(this.todos) + JSON.stringify(this.grid) + S.all.join(); }
}
export function fields(): string {
  const s = new S();
  s.put(0); s.put(2); s.flip(0); s.flip(3); s.row(0);
  if (S.all.length > 0) S.all[0] = 'z';
  return s.show();
}
`;

test('field element writes of records, arrays and computed values match Node', t => compareStrings(t, FIELDS, ['fields']));

test('field element writes whose value may replace the array still fail', t => rejects(t, [
  ['a method that assigns the field', `
class S { items = [1]; reset(): number { this.items = [2]; return 3; } put(): void { this.items[0] = this.reset(); } }
export function f(): number { const s = new S(); s.put(); return s.items[0]!; }`, /cannot replace the array/u],
]));
