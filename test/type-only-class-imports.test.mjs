import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A class imported as a type only (`import type { C }`) still compiles its module: values of the
// type are instances whose methods and accessors live there.
const ALLOCATOR = `
export class Allocator {
  private current: number;
  constructor(start: number) { this.current = start - 1; }
  next(): number { this.current += 1; return this.current; }
  get lastIssued(): number { return this.current; }
}
`;

const WRITER = `
import type { Allocator } from './allocator';
export function take(allocator: Allocator, count: number): string {
  const ids: number[] = [];
  for (let i = 0; i < count; i++) ids.push(allocator.next());
  return ids.join(',') + ' last ' + allocator.lastIssued;
}
`;

const SOURCE = `
import { Allocator } from './allocator';
import { take } from './writer';
export function main(): string {
  const allocator = new Allocator(1024);
  return take(allocator, 3) + ' | ' + take(allocator, 2);
}
`;

test('a class imported as a type only compiles with its module', async t => {
  await compareStrings(t, SOURCE, ['main'], { 'allocator.ts': ALLOCATOR, 'writer.ts': WRITER });
});
