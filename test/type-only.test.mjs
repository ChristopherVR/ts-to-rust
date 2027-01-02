import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rejects, success, workspace } from './support/compare.mjs';

// TypeScript erases a module that only declares and exports types: it compiles to an empty
// Rust module.
test('a module of types only compiles to an empty module', t => {
  const { write, read, compile } = workspace(t, 'ts-rust-types-');
  write('shapes.ts', 'export interface Shape { readonly sides: number }\nexport const SIDES = 3;\n');
  write('entry.ts', [
    "import type { Shape } from './shapes';",
    'export interface Named { readonly name: string; readonly shape: Shape }',
    'export type MaybeNamed = Named | undefined;',
    "export type { Shape } from './shapes';",
  ].join('\n'));
  success(compile());
  assert.equal(read('generated.rs'), '// Converted from TypeScript by ts-to-rust.\n');
});

// (`import type` loads nothing: the code beside those types is not the program's, and may be code that
// would not convert.)
test('types taken from modules with code of their own bring none of it', t => {
  const { write, read, compile } = workspace(t, 'ts-rust-types-');
  write('store.ts', "export class Store { constructor(readonly size: number) {} }\nexport enum Color { Red, Green = 'g' }\nconsole.log('loaded');\nexport const made = eval('1');\n");
  write('entry.ts', "import type { Color, Store } from './store';\nexport interface Held { store: Store; color: Color }\nexport type Sizes = Store['size'][];\n");
  success(compile());
  assert.equal(read('generated.rs'), '// Converted from TypeScript by ts-to-rust.\n');
});

test('a module with run-time code still needs a supported export', async t => {
  await rejects(t, [
    ['an unexported function', 'export interface A { n: number }\nfunction f(): number { return 1; }\n',
      /at least one supported export/u],
    ['an unexported arrow function', 'export interface A { n: number }\nconst f = (): number => 1;\n', /at least one supported export/u],
    ['only generic exports', 'export function same<T>(value: T): T { return value; }\nexport class Box<T> { constructor(readonly value: T) {} }\n',
      /at least one supported export.*\(same, Box: generic code is compiled for the types a program uses it with/u],
    ['no exports', 'interface A { n: number }\n', /at least one supported export/u],
    ['an enum', 'export interface A { n: number }\nexport const enum E { X }\n', /EnumDeclaration|at least one supported export/u],
  ]);
});
