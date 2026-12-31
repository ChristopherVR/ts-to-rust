// A module that names a class only through a type it imports (an alias, an interface's property):
// values of the type come from a caller, and the class compiles with it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspace } from './support/compare.mjs';
import { success } from './support/packages.mjs';

test('classes behind imported aliases and interfaces compile', t => {
  const { write, read, compile } = workspace(t);
  write('shape.ts', 'export class Shape { constructor(readonly side: number) {} area(): number { return this.side * this.side; } }\n');
  write('model.ts', `import type { Shape } from './shape.js';
export type Item = Shape | undefined;
export interface Named { name: string }
export interface Entry extends Named { shape: Shape; more?: readonly Item[] }
`);
  write('entry.ts', `import type { Item, Entry } from './model.js';
export const area = (item: Item): number => item?.area() ?? 0;
export const all = (entry: Entry): number => entry.shape.area() + (entry.more ?? []).reduce((sum, item) => sum + area(item), 0);
`);
  success(compile());
  assert.match(read('generated.rs'), /fn area\(/u);
  assert.match(read('generated.rs'), /struct Shape|type Shape/u);
});
