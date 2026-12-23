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
  ['a row method hands the row to its callback', MADE + 'g[0]!.forEach((v, i, row) => { row.pop(); }); g[0]![1] = 1; return g.length; }', PAST_END],
]));

// Rows shortened, replaced or handed out before a write that lands past their end.
const SHORT_ROWS = `
export function f(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); g[0]!.pop(); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function rowShortened(): string { return [String(f(0)), String(f(1)), String(f(-1)), String(f(4)), String(f(0.5))].join(' ; '); }
export function rowShortenedThroughNameF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); const row = g[1]!; row.length = 0; g[1]![1] = 1; return g.length + JSON.stringify(g); }
export function rowShortenedThroughName(): string { return [String(rowShortenedThroughNameF(0)), String(rowShortenedThroughNameF(1)), String(rowShortenedThroughNameF(-1)), String(rowShortenedThroughNameF(4)), String(rowShortenedThroughNameF(0.5))].join(' ; '); }
export function rowReplacedF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); g[0] = []; g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function rowReplaced(): string { return [String(rowReplacedF(0)), String(rowReplacedF(1)), String(rowReplacedF(-1)), String(rowReplacedF(4)), String(rowReplacedF(0.5))].join(' ; '); }
export function shortRowPushedF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); g.push([]); g[2]![1] = 1; return g.length + JSON.stringify(g); }
export function shortRowPushed(): string { return [String(shortRowPushedF(0)), String(shortRowPushedF(1)), String(shortRowPushedF(-1)), String(shortRowPushedF(4)), String(shortRowPushedF(0.5))].join(' ; '); }
export function callbackShortensItsRowF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); g.forEach(row => { row.pop(); }); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function callbackShortensItsRow(): string { return [String(callbackShortensItsRowF(0)), String(callbackShortensItsRowF(1)), String(callbackShortensItsRowF(-1)), String(callbackShortensItsRowF(4)), String(callbackShortensItsRowF(0.5))].join(' ; '); }
export function loopShortensItsRowF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); for (const row of g) row.shift(); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function loopShortensItsRow(): string { return [String(loopShortensItsRowF(0)), String(loopShortensItsRowF(1)), String(loopShortensItsRowF(-1)), String(loopShortensItsRowF(4)), String(loopShortensItsRowF(0.5))].join(' ; '); }
export function anotherNameForGridF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); const other = g; other[0]!.pop(); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function anotherNameForGrid(): string { return [String(anotherNameForGridF(0)), String(anotherNameForGridF(1)), String(anotherNameForGridF(-1)), String(anotherNameForGridF(4)), String(anotherNameForGridF(0.5))].join(' ; '); }
export function rowTakenOutF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); const rows = g.map(row => row); rows[0]!.pop(); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function rowTakenOut(): string { return [String(rowTakenOutF(0)), String(rowTakenOutF(1)), String(rowTakenOutF(-1)), String(rowTakenOutF(4)), String(rowTakenOutF(0.5))].join(' ; '); }
function cut(x: number[]): void { x.pop(); }
export function functionShortensRowGivenF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); cut(g[0]!); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function functionShortensRowGiven(): string { return [String(functionShortensRowGivenF(0)), String(functionShortensRowGivenF(1)), String(functionShortensRowGivenF(-1)), String(functionShortensRowGivenF(4)), String(functionShortensRowGivenF(0.5))].join(' ; '); }
function functionShortensRowCut(x: number[][]): void { x[0]!.pop(); }
export function functionShortensRowF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); functionShortensRowCut(g); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function functionShortensRow(): string { return [String(functionShortensRowF(0)), String(functionShortensRowF(1)), String(functionShortensRowF(-1)), String(functionShortensRowF(4)), String(functionShortensRowF(0.5))].join(' ; '); }
function sortedRowShortenedCut(x: number[]): void { x.pop(); }
export function sortedRowShortenedF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); sortedRowShortenedCut(g[0]!.sort()); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function sortedRowShortened(): string { return [String(sortedRowShortenedF(0)), String(sortedRowShortenedF(1)), String(sortedRowShortenedF(-1)), String(sortedRowShortenedF(4)), String(sortedRowShortenedF(0.5))].join(' ; '); }
export function reversedRowShortenedF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); const row = g[0]!.reverse(); row.pop(); g[0]![1] = 1; return g.length + JSON.stringify(g); }
export function reversedRowShortened(): string { return [String(reversedRowShortenedF(0)), String(reversedRowShortenedF(1)), String(reversedRowShortenedF(-1)), String(reversedRowShortenedF(4)), String(reversedRowShortenedF(0.5))].join(' ; '); }
function sortedArrayShortenedCut(x: number[]): void { x.pop(); }
export function sortedArrayShortenedF(n: number): string { const x = new Array<number>(3).fill(n); sortedArrayShortenedCut(x.sort()); x[2] = 1; return x.length + JSON.stringify(x); }
export function sortedArrayShortened(): string { return [String(sortedArrayShortenedF(0)), String(sortedArrayShortenedF(1)), String(sortedArrayShortenedF(-1)), String(sortedArrayShortenedF(4)), String(sortedArrayShortenedF(0.5))].join(' ; '); }
let later = (): void => {};
function made(): number[][] { const g = [[0, 0]]; later = () => { g[0]![1] = 1; }; return g; }
export function returnedGridClosureStillWritesF(): string { const g = made(); g[0]!.length = 0; later(); return JSON.stringify(g); }
export function returnedGridClosureStillWrites(): string { return [String(returnedGridClosureStillWritesF())].join(' ; '); }
export function indexPastRowF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); g[0]![3] = 1; return g.length + JSON.stringify(g); }
export function indexPastRow(): string { return [String(indexPastRowF(0)), String(indexPastRowF(1)), String(indexPastRowF(-1)), String(indexPastRowF(4)), String(indexPastRowF(0.5))].join(' ; '); }
export function columnFromParameterF(c: number): string { const g = Array.from({ length: 2 }, () => [0, 0]); g[0]![c] = 1; return g.length + JSON.stringify(g); }
export function columnFromParameter(): string { return [String(columnFromParameterF(0)), String(columnFromParameterF(1)), String(columnFromParameterF(-1)), String(columnFromParameterF(4)), String(columnFromParameterF(0.5))].join(' ; '); }
export function run(): string { return [rowShortened(), rowShortenedThroughName(), rowReplaced(), shortRowPushed(), callbackShortensItsRow(), loopShortensItsRow(), anotherNameForGrid(), rowTakenOut(), functionShortensRowGiven(), functionShortensRow(), sortedRowShortened(), reversedRowShortened(), sortedArrayShortened(), returnedGridClosureStillWrites(), indexPastRow(), columnFromParameter()].join('\\n@@'); }
`;
test('writes past the end of shorter rows match Node', t => compareStrings(t, SHORT_ROWS, ['run']));
