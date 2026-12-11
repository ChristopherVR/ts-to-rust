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

test('module edges that cannot be compiled exactly fail at conversion', t => rejects(t, [
  ['a namespace object as a value', "import * as ns from './entry.js';\nexport const N = 1;\nexport function f(): number { const m = ns; return m.N; }",
    /module namespace object used as a value is unsupported/u],
  ['a namespace re-export', "export * as ns from './entry.js';\nexport const N = 1;",
    /exporting namespace objects or module attributes is unsupported/u],
  ['a default class expression', 'export default class {}\nexport const N = 1;', /anonymous default-exported classes are unsupported/u],
  ['a default export of a let binding', 'let count = 0;\nexport function bump(): number { count++; return count; }\nexport default count;',
    /export default count exports the value count has when the module loads/u],
  ['a default export reading module state', 'let count = 0;\nexport function bump(): number { count++; return count; }\nexport default count + 1;',
    /a module initializer that uses mutable module state/u],
  ['a side-effect import', "import './entry.js';\nexport const N = 1;", /side-effect-only imports are unsupported/u],
  ['import.meta', 'export function f(): boolean { return typeof import.meta === "object"; }', /import\.meta is unsupported here/u],
  ['top-level await as a statement', 'async function f(): Promise<void> {}\nawait f();\nexport const N = 1;',
    /top-level await is supported as `const name = await value;`/u],
]));
