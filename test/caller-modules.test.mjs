// Modules the program only takes types from: a class of one may come from a caller, so its code is
// compiled, and what the module computes as it loads is there too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareAwaited, compareStrings, workspace } from './support/compare.mjs';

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

// (A program that loads other modules with import().) The name `both` is not used, so Node.js runs no code of it.
const KINDS = {
  'kinds.ts': "import { TYPES } from './types';\nimport { sign } from './sign';\nexport const both = (n: number): string => sign(n) + TYPES.project;\n",
  'types.ts': "import { TYPE } from './sign';\nexport const TYPES = { project: TYPE, other: 'o' } as const;\nexport interface Info { type: string }\n",
  'sign.ts': "import type { Info } from './types';\nexport const TYPE = 'vnd.x';\nexport const sign = (n: number, info?: Info): string => TYPE + n + (info?.type ?? '');\n",
  'nine.ts': 'export const nine = (): number => 9;\n',
};
const LATE = `
import { both } from './kinds';
const LOADED = Date.now();
export async function main(): Promise<string> { const { nine } = await import('./nine'); return String(LOADED > 0) + nine(); }
`;
test('a module no code uses, in a program that loads others with import()', t => compareAwaited(t, LATE, ['main'], KINDS));
test('a module of types that the program loads later with import()', t => compareAwaited(t, `
import type { Info } from './types';
import { both } from './kinds';
const LOADED = Date.now();
export async function main(): Promise<string> {
  const { TYPES } = await import('./types');
  const info: Info = { type: TYPES.project };
  return info.type + (LOADED > 0);
}
`, ['main'], KINDS));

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

test('a module no code uses that writes to the console is refused in a program with import() too', t => {
  const { write, compile } = workspace(t);
  write('entry.ts', LATE);
  for (const [path, text] of Object.entries(KINDS)) write(path, path === 'sign.ts' ? text + "console.log('loaded');\n" : text);
  const { status, stderr } = compile();
  assert.notEqual(status, 0);
  assert.match(stderr, /init\(\) cannot run its code|before its declaration has run/u);
});

// Nothing calls `describe`, and without it nothing names the class.
test('a class only code that never runs takes does not bring its module', t => compareAwaited(t, `
import { used } from './copies';
const LOADED = Date.now();
export async function main(): Promise<string> { const { nine } = await import('./nine'); return used(2) + nine() + (LOADED > 0); }
`, ['main'], {
  'nine.ts': KINDS['nine.ts'],
  'copies.ts': `
import type { Allocator } from './allocator';
export function describe(allocator: Allocator | undefined): string { return allocator ? allocator.reserve('a') + '' : 'none'; }
export const used = (n: number): string => 'u' + n;
`,
  'table.ts': TABLE + "console.log('loaded');\n",
  'allocator.ts': ALLOCATOR,
}));

// The module of the class calls a function of a module that runs, and makes functions that would
// change data of it.
const SHARED = `
const seen: string[] = [];
export function squash(name: string): string { let out = ''; for (let i = 0; i < name.length; i++) out += name[i] === ' ' ? '' : name[i]; return out; }
export function keep(name: string): number { return seen.push(name); }
`;
const USES = `
import { keep, squash } from './shared';
const KEY = squash('a b');
function keeper(prefix: string): (name: string) => number { return name => keep(prefix + name); }
const KEEPERS = new Map<string, (name: string) => number>([['keep', keeper(KEY)]]);
export class Allocator { reserve(name: string): number { return KEEPERS.get('keep')!(name); } }
`;
test('the load code of a class only a caller makes may call functions of the program', t => compareStrings(t, `
import { keep, squash } from './shared';
${ENTRY}
export function other(): string { return squash('x y') + keep('first') + main(); }
`, ['main', 'other'], { 'shared.ts': SHARED, 'allocator.ts': USES }));
test('the same, where its load code changes their data', t => {
  const { write, compile } = workspace(t);
  write('entry.ts', `import { keep } from './shared';\n${ENTRY}\nexport function other(): string { return keep('first') + main(); }\n`);
  write('shared.ts', SHARED);
  write('allocator.ts', USES + "export const FIRST = KEEPERS.get('keep')!('now');\n");
  const { status, stderr } = compile();
  assert.notEqual(status, 0);
  assert.match(stderr, /init\(\) cannot run its code|could not be computed|modules load/u);
});
