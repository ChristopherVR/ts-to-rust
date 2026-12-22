// Writes `grid[r]![c] = v` into an array of arrays whose rows are all made with a known length
// that nothing shortens (src/row-lengths.mjs): the write stays inside its row. Compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const GRIDS = `
export function filled(): string {
  const grid: number[][] = Array.from({ length: 3 }, () => new Array<number>(3).fill(0));
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) grid[r]![c] = r + c;
  grid[0]![0] = 9;
  grid[2]![2]! += 1;
  return JSON.stringify(grid);
}
export function pushed(): string {
  const rows = 2, cols = 3;
  const grid: number[][] = [];
  for (let r = 0; r < rows; r++) grid.push(new Array<number>(cols).fill(0));
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) grid[r]![c] = r * cols + c;
  let sum = 0;
  for (const row of grid) for (const v of row) sum += v;
  return grid.map(row => row.join('')).join('|') + sum;
}
function neighbours(board: string[][], r: number): string { return board[r - 1]!.join('') + board[r + 1]!.join(''); }
function count(row: string[]): number { let n = 0; for (const cell of row) if (cell !== '.') n++; return n; }
export function board(): string {
  const size = 3;
  const cells = Array.from({ length: size }, () => ['.', '.', '.']);
  cells[1]![1] = 'X';
  cells[0]![2] = 'O';
  const first = cells[0]!;
  first[0] = 'Y';
  cells[2]!.fill('-');
  const last = cells[2]!.reverse().length;
  cells[2]![1] = String(last);
  return cells.map(row => row.join('')).join('/') + neighbours(cells, 1) + first.length + count(cells[1]!);
}
export function table(): string {
  const n = 5;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= n; j++) dp[i]![j] = Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!) + 1;
  }
  return String(dp[n]![n]!);
}
`;

test('writes into rows of a fixed length match Node', t => compareStrings(t, GRIDS, ['filled', 'pushed', 'board', 'table']));

const MADE = 'export function f(c: number): number { const g = Array.from({ length: 2 }, () => [0, 0]); ';
const PAST_END = /an element write whose index may be past the end|an array that may have holes/u;

test('writes into rows that may be shorter still fail', t => rejects(t, [
  ['a row is shortened', MADE + 'g[0]!.pop(); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a row is shortened through a name', MADE + 'const row = g[1]!; row.length = 0; g[1]![1] = 1; return g.length; }', PAST_END],
  ['a row is replaced', MADE + 'g[0] = []; g[0]![1] = 1; return g.length; }', PAST_END],
  ['a short row is pushed', MADE + 'g.push([]); g[2]![1] = 1; return g.length; }', PAST_END],
  ['a callback shortens its row', MADE + 'g.forEach(row => { row.pop(); }); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a loop shortens its row', MADE + 'for (const row of g) row.shift(); g[0]![1] = 1; return g.length; }', PAST_END],
  ['another name for the grid', MADE + 'const other = g; other[0]!.pop(); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a row is taken out', MADE + 'const rows = g.map(row => row); rows[0]!.pop(); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a function shortens a row it is given', 'function cut(x: number[]): void { x.pop(); }\n' + MADE + 'cut(g[0]!); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a function shortens a row', 'function cut(x: number[][]): void { x[0]!.pop(); }\n' + MADE + 'cut(g); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a row method hands the row to its callback', MADE + 'g[0]!.forEach((v, i, row) => { row.pop(); }); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a sorted row is shortened', 'function cut(x: number[]): void { x.pop(); }\n' + MADE + 'cut(g[0]!.sort()); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a reversed row is shortened', MADE + 'const row = g[0]!.reverse(); row.pop(); g[0]![1] = 1; return g.length; }', PAST_END],
  ['a sorted array is shortened', 'function cut(x: number[]): void { x.pop(); }\n'
    + 'export function f(n: number): number { const x = new Array<number>(3).fill(n); cut(x.sort()); x[2] = 1; return x.length; }', PAST_END],
  ['a returned grid a closure still writes', 'let later = (): void => {};\nfunction made(): number[][] { const g = [[0, 0]]; later = () => { g[0]![1] = 1; }; return g; }\n'
    + 'export function f(): number { const g = made(); g[0]!.length = 0; later(); return g[0]!.length; }', PAST_END],
  ['an index past the row', MADE + 'g[0]![3] = 1; return g.length; }', PAST_END],
  ['a column from a parameter', MADE + 'g[0]![c] = 1; return g.length; }', PAST_END],
]));
