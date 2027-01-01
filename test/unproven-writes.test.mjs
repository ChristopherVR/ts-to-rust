// Element writes that nothing in the program shows to land inside the array or at its end, of
// arrays that cannot hold holes: exact where they do land there, and otherwise the program stops
// with a panic (docs/language/arrays.md#writes-past-the-end).
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';
import { dependencies, runRust, workspace } from './support/host.mjs';

const WRITES = `
interface Cell { v: number | null }
export function row(rows: number[][], at: number): string { const row = rows[0]; if (row) row[at] = 1; return JSON.stringify(rows); }
export function guarded(a: number[], o: { length: number }): string { const i = o.length; if (i >= a.length || i < 0) return ''; a[i] = 1; return a.join(); }
export function replaced(grid: number[][], y: number): string { if (Number.isInteger(y) && y >= 0 && y < grid.length && grid[y]!.length > 0) { grid[y] = [7]; grid[y]![grid[y]!.length - 1] = 1; } return JSON.stringify(grid); }
class C {
  items: number[] = [1, 2, 3, 4];
  other: number[] = [1];
  ahead(i: number): void { const x = this.items[i]!; this.items[i + 2] = x; }
  before(i: number): void { const x = this.items[i]!; this.items[i - 1] = x; }
  popped(i: number): void { const x = this.items[i]!; this.items.pop(); this.items[i] = x; }
  branch(i: number, on: boolean): void { let x = 0; if (on) x = this.items[i]!; this.items[i] = x; }
  defaulted(i: number): void { const x = this.items[i] ?? 0; this.items[i] = x; }
  tried(i: number): void { let x = 0; try { x = this.items[i]! - 1; } catch { x = 9; } this.items[i] = x; }
  crossed(i: number): void { const x = this.other[i]!; this.items[i] = x; }
}
function swap(cells: (Cell | null)[], a: number, b: number): void { const t = cells[a] ?? null; cells[a] = cells[b] ?? null; cells[b] = t; }
export function fields(): string {
  const c = new C();
  c.ahead(1); c.before(2); c.popped(0); c.branch(1, true); c.branch(2, false); c.defaulted(2); c.tried(0); c.crossed(0);
  const cells: (Cell | null)[] = [{ v: 1 }, null, { v: null }];
  swap(cells, 0, 1);
  return c.items.join() + JSON.stringify(cells);
}
export function lands(): string { return [row([[1, 2]], 1), row([[1, 2]], 2), guarded([1, 2], { length: 1 }), replaced([[1, 2], [3]], 0)].join(' '); }
`;

test('writes that land inside the array or at its end match Node.js', t => compareStrings(t, WRITES, ['fields', 'lands']));

// (The default that runs code in a parameter pattern keeps these arrays out of the forms with gaps.)
test('a write that would leave a hole stops the program', async t => {
  const space = workspace(t);
  space.write('entry.ts', `
interface Board { cells: number[] }
function put(b: Board, i: number, v: number): void { b.cells[i] = v; }
let made = 0;
const next = (): number => ++made;
function first({ cells: [a, b = next()] }: Board): number { return a! * 10 + b; }
function board(i: number): string { const b: Board = { cells: [1] }; put(b, i, 5); return first(b) + JSON.stringify(b); }
export function inside(): string { return board(0) + board(1); }
export function past(): string { return board(3); }
export function negative(): string { return board(-1); }
`);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = name => runRust(space.read('generated.rs'), dependencies(space), [name]);
  const inside = run('inside');
  assert.equal(inside.status, 0, inside.stderr);
  assert.match(inside.stdout, /51\{"cells":\[5\]\}15\{"cells":\[1,5\]\}/u);
  for (const name of ['past', 'negative']) {
    const stopped = run(name);
    assert.notEqual(stopped.status, 0, stopped.stdout);
    assert.match(stopped.stderr, /panicked/u);
  }
});

// (`new Array(n)` has holes: a write at any array index is exact, and another stops the program.)
test('a write of an array with holes at an index that is none stops the program', async t => {
  const space = workspace(t);
  space.write('entry.ts', `
interface Board { cells: number[] }
function put(b: Board, i: number, v: number): void { b.cells[i] = v; }
let made = 0;
const next = (): number => ++made;
function first({ cells: [a, b = next()] }: Board): number { return a! * 10 + b; }
function sums(at: number): string {
  const b: Board = { cells: [1] }; put(b, 1, 5);
  const out: number[] = new Array(2);
  for (const i of [at, 0]) out[i] = 7;
  let seen = ''; out.forEach((v, i) => { seen += i + ':' + v + ' '; });
  return seen + out.length + first(b);
}
export function inside(): string { return sums(1); }
export function past(): string { return sums(4); }
export function negative(): string { return sums(-1); }
export function fraction(): string { return sums(0.5); }
`);
  const result = space.compile();
  assert.equal(result.status, 0, result.stderr);
  const run = name => runRust(space.read('generated.rs'), dependencies(space), [name], space.directory);
  for (const [name, expected] of [['inside', '0:7 1:7 215'], ['past', '0:7 4:7 515']]) assert.match(run(name).stdout, new RegExp(expected, 'u'));
  for (const name of ['negative', 'fraction']) {
    const stopped = run(name);
    assert.notEqual(stopped.status, 0);
    assert.match(stopped.stderr, /panicked/u);
  }
});
