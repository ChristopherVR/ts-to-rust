// Modules the program only takes types from: a class of one may come from a caller, so its code is
// compiled, and what the module computes as it loads is there too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, workspace } from './support/compare.mjs';

const TABLE = `
export const table = new Map<string, number>();
export const log: string[] = [];
function fill(): void { for (const name of ['a', 'b']) table.set(name, table.size + 1); }
fill();
`;
const ALLOCATOR = `
import { table } from './table';
const START = Symbol('start');
export class Allocator {
  kept = new Map<object, string>();
  reserve(name: string): number { return (table.get(name) ?? 0) + (typeof START === 'symbol' ? 1 : 0); }
}
`;
// (The clock makes the modules run in \`init()\`.)
const ENTRY = `
import type { Allocator } from './allocator';
const LOADED = Date.now();
const used = new WeakMap<Allocator, string>();
export function reserve(allocator: Allocator | undefined, name: string): number { if (allocator) used.set(allocator, name); return allocator ? allocator.reserve(name) : -1; }
export function main(): string { return String(reserve(undefined, 'a')) + (LOADED > 0); }
`;

test('the data of a module that only a caller loads is computed in init()', t => compareStrings(t, ENTRY, ['main'],
  { 'table.ts': TABLE, 'allocator.ts': ALLOCATOR }));

for (const [title, modules] of [
  ['writes to the console', { 'table.ts': TABLE + "console.log('loaded');\n", 'allocator.ts': ALLOCATOR }],
  ['changes data of a module that runs', { 'table.ts': TABLE + "import { seen } from './seen';\nseen.push('table');\n",
    'allocator.ts': ALLOCATOR, 'seen.ts': 'export const seen: string[] = [];\n' }],
]) {
  test(`a module that only a caller loads and that ${title} is refused`, t => {
    const { write, compile } = workspace(t);
    write('entry.ts', title.startsWith('changes') ? ENTRY.replace('(LOADED > 0)', '(LOADED > 0) + seen.join()').replace('\n', "\nimport { seen } from './seen';\n") : ENTRY);
    for (const [path, text] of Object.entries(modules)) write(path, text);
    const { status, stderr } = compile();
    assert.notEqual(status, 0);
    assert.match(stderr, /init\(\) cannot run its code|could not be computed|modules load/u);
  });
}
