import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Default exports and imports across modules, in every form ECMAScript has: declarations
// (named and anonymous), names, other expressions, and re-exports.
test('default imports and exports match JavaScript', t => compareStrings(t, [
  "import twice, { K } from './twice.js';",
  "import Box from './box.js';",
  "import limit, * as limits from './limit.js';",
  "import half, { twice2 } from './half.js';",
  "import { default as limit2, WORDS } from './barrel.js';",
  "import plus from './plus.js';",
  "import shout from './shout.js';",
  "import table from './table.js';",
  "import label from './label.js';",
  "import type Shape from './shape.js';",
  "import { type Point, origin } from './point.js';",
  "import { WORDS as W3 } from './stars.js';",
  "export default function root(n: number): number { return twice(n) + 1; }",
  "export { twice as dbl };",
  "function area(shape: Shape): number { return shape.w * shape.h; }",
  "function norm(p: Point): number { return Math.abs(p.x) + Math.abs(p.y); }",
  "export function declarations(): string {",
  "  return twice(K) + ' ' + new Box(5).get() + ' ' + plus(1) + ' ' + shout('hi') + ' ' + root(2);",
  "}",
  "export function names(): string {",
  "  return limit + ' ' + half(9) + ' ' + twice2(4) + ' ' + limit2 + ' ' + limits.WORDS.join('+') + ' ' + WORDS.length + W3.length;",
  "}",
  "export function expressions(): string {",
  "  return table.join('/') + ' ' + label + ' ' + area({ w: 2, h: 3 }) + ' ' + norm(origin);",
  "}",
].join('\n'), ['declarations', 'names', 'expressions'], {
  'twice.ts': 'export default function twice(n: number): number { return n * 2; }\nexport const K = 3;\n',
  'box.ts': 'export default class Box { constructor(public v: number) {} get(): number { return this.v * 10; } }\n',
  'limit.ts': "const LIMIT = 7;\nexport default LIMIT;\nexport const WORDS: readonly string[] = ['x', 'y'];\n",
  'half.ts': "function half(n: number): number { return n / 2; }\nexport { half as default };\nexport { default as twice2, K } from './twice.js';\n",
  'barrel.ts': "export { default } from './limit.js';\nexport * from './limit.js';\n",
  'plus.ts': 'export default function (n: number): number { return n + 100; }\n',
  'shout.ts': "export default (s: string): string => s.toUpperCase() + '!';\n",
  'table.ts': 'export default [1, 2, 3].map(n => n * 3);\n',
  'label.ts': "const BASE = 7;\nexport default 'label-' + (BASE * 2 + 1);\n",
  'shape.ts': 'export default interface Shape { w: number; h: number }\n',
  // The same binding through two stars is one export; `export *` leaves `default` out.
  'stars.ts': "export * from './limit.js';\nexport * from './barrel.js';\n",
  'point.ts': 'export interface Point { x: number; y: number }\nexport const origin: Point = { x: -1, y: 2 };\n',
}));

test('anonymous default classes retain their own constructors, statics and generic arguments', t => compareStrings(t, `
  import Box from './box.js';
  import Cell from './cell.js';
  import { Other } from './barrel.js';
  class Child extends Box { twice(): number { return this.get() * 2; } }
  export function classes(): string {
    const box = new Child(4);
    const other = new Other(9);
    const cell = new Cell<string>('value');
    return box.twice() + ':' + Box.label() + ':' + other.get() + ':' + cell.get() + ':' + (box instanceof Box);
  }`, ['classes'], {
  'box.ts': "export default class { constructor(public n: number) {} get(): number { return this.n; } static label(): string { return 'box'; } }",
  'cell.ts': 'export default class<T> { constructor(public v: T) {} get(): T { return this.v; } }',
  'other.ts': 'export default class { constructor(public n: number) {} get(): number { return this.n + 1; } }',
  'barrel.ts': "export { default as Other } from './other.js';",
}));

test('namespace re-exports and aliases keep live bindings and module identity', t => compareStrings(t, `
  import './checked.js';
  import * as root from './root.js';
  import { tools as named } from './barrel.js';
  import * as direct from './tools.js';
  import * as separate from './other.js';
  const top = root.nested.tools;
  export function read(): string {
    const alias = named;
    const { count: before, default: add } = alias;
    root['nested'].tools['bump']();
    return before + ':' + top['count'] + ':' + named.default(4) + ':' + (alias === direct) + ':' + (alias !== separate) + ':' + add(5);
  }`, ['read'], {
  'checked.ts': 'export const checked = 1;',
  'root.ts': "export * as nested from './barrel.js';",
  'barrel.ts': "export * as tools from './tools.js';",
  'tools.ts': 'export let count = 0; export function bump(): void { count++; } export default function f(n: number): number { return n + count; }',
  'other.ts': "export { count, bump, default } from './tools.js';",
}));

test('module edges that cannot be compiled exactly fail at conversion', t => rejects(t, [
  ['a namespace object converted to a string', "import * as ns from './entry.js';\nexport const N = 1;\nexport function f(): string { return String(ns); }",
    /converting a module namespace object to a string throws a TypeError/u],
  ['a default export of a let binding', 'let count = 0;\nexport function bump(): number { count++; return count; }\nexport default count;',
    /export default count exports the value count has when the module loads/u],
  ['a default export reading module state', 'let count = 0;\nexport function bump(): number { count++; return count; }\nexport default count + 1;',
    /a module initializer that uses mutable module state/u],
  ['escaping import.meta', 'export function f(): string { return String(import.meta); }', /import\.meta is unsupported here/u],
  ['top-level promise rejected without a reason', 'await Promise.reject(); export const N = 1;',
    /cannot load at compile time: undefined/u],
  ['top-level rejection matching a diagnostic', "await Promise.reject('no name'); export const N = 1;",
    /cannot load at compile time: no name/u],
  ['top-level promise that never settles', 'await new Promise<void>(() => {}); export const N = 1;',
    /top-level await waits for something other than promise jobs/u],
  ['escaping resolver', 'export function f(): unknown { const find = import.meta.resolve; return { find }; }',
    /import\.meta\.resolve alias/u],
  ['escaping copied resolver', 'export function f(): unknown { const { url, resolve } = import.meta; const find = resolve; return { url, find }; }',
    /import\.meta\.resolve alias cannot escape/u],
  ['rest of import.meta', 'export function f(): string { const { url, ...rest } = import.meta; return url + rest.dirname; }',
    /import\.meta is unsupported here/u],
  ['effectful import.meta key', "function key(): 'url' { throw 'stop'; } export function f(): string { const { [key()]: url } = import.meta; return url; }",
    /import\.meta is unsupported here/u],
  ['early resolver call', "function early(): string { return find('fs'); } export const x = early(); const find = import.meta.resolve;",
    /import\.meta\.resolve alias used before its declaration/u],
  ['runtime alias resolve', 'export function f(name: string): string { const find = import.meta.resolve; return find(name); }',
    /import\.meta\.resolve needs one constant string/u],
  ['runtime resolve', 'export function f(name: string): string { return import.meta.resolve(name); }',
    /import\.meta\.resolve needs one constant string/u],
  ['missing package resolve', "export function f(): string { return import.meta.resolve('my-package'); }",
    /import\.meta\.resolve would throw for this specifier .*ERR_MODULE_NOT_FOUND/u],
  ['invalid file URL', "export function f(): string { return import.meta.resolve('./encoded%2fseparator'); }",
    /would throw for this specifier/u],
  ['await mutating module state', 'let n = 0; async function f(): Promise<void> { n++; }\nawait f();\nexport function read(): number { return n; }',
    /module initializer that uses mutable module state/u],
]));
