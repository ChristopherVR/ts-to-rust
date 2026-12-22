// `push(...xs)` and `unshift(...xs)` into array fields, as statements and as values, and
// arrays made by `Array(n).fill(v)`, compared with Node.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const INSERTIONS = `
class Log {
  lines: string[] = ['x'];
  nums: number[] = [];
  static all: number[] = [9];
  addAll(...more: string[]): void { this.lines.push(...more); }
  front(more: string[]): void { this.lines.unshift(...more); }
  twice(): void { this.lines.push(...this.lines); this.lines.unshift('<', ...this.lines, '>'); }
  nothing(): void { this.lines.push(...[]); this.nums.push(1, ...[2, 3], 4); }
}
class History {
  items: number[] = [];
  record(values: number[]): number { const n = this.items.push(...values); return n; }
  front(values: number[]): number { return this.items.unshift(0, ...values) * 1; }
}
export function statements(): string {
  const log = new Log();
  log.addAll('b', 'c');
  log.front(['a', 'z']);
  log.twice();
  log.nothing();
  return log.lines.join() + ' ' + log.nums.join();
}
export function values(): string {
  const h = new History();
  const a = h.record([1, 2, 3]);
  const b = h.front([7, 8]);
  Log.all.push(...h.items);
  return [a, b, h.items.join(), Log.all.join()].join(' ');
}
`;

const FILLED = `
const SIZE = 3;
class Board {
  cells: string[] = Array(SIZE * SIZE).fill(' ');
  render(): string { return this.cells.join('|'); }
}
export function filled(): string {
  const counts = Array<number>(4).fill(0);
  counts[1] = 2;
  const flags: boolean[] = Array(3).fill(true);
  const none: (string | null)[] = new Array(2).fill(null);
  none[1] = 'x';
  const missing: (number | undefined)[] = Array(2).fill(undefined);
  return new Board().render() + JSON.stringify([counts, flags, none, missing]);
}
export function invalid(): string {
  try {
    const made: number[] = Array(-1).fill(0);
    return made.join();
  } catch (error) {
    return error instanceof RangeError ? error.message : 'other';
  }
}
`;

test('push and unshift of spread arguments into fields match Node', t => compareStrings(t, INSERTIONS, ['statements', 'values']));
test('Array(n).fill without new matches Node', t => compareStrings(t, FILLED, ['filled', 'invalid']));
