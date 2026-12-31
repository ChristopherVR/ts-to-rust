// A program that takes its types from a large project keeps the modules that only give types as
// their declarations (src/type-only-modules.mjs): it converts and runs as with their source.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { compareStrings, workspace } from './support/compare.mjs';
import { typeOnlySurfaces } from '../src/type-only-modules.mjs';

// Code this compiler does not take, which the program must never need to compile.
const BULK = Array.from({ length: 900 }, (_, i) => `
export function helper${i}(input: number): { value: number; label: string } {
  const made = Function('return ' + input) as () => number;
  return { value: made() + ${i}, label: 'helper number ${i} of a module the program only takes types of' };
}`).join('\n');
const MODULES = {
  'model.ts': `import { helper1, type Extra } from './bulk.js';
import type { Shape } from './shape.js';
export const SIZES = { small: 1, large: 2 } as const;
export type Size = keyof typeof SIZES;
export interface Item { name: string; size: Size; extra?: Extra; made: ReturnType<typeof helper1>; shape: Shape }
export const first = helper1(1);
`,
  'bulk.ts': `export interface Extra { note: string }\n${BULK}\n`,
  'shape.ts': `import { AREA } from './area.js';
export class Shape { constructor(readonly side: number) {} area(): number { return this.side * this.side * AREA; } }
`,
  'area.ts': 'export const AREA = 3;\n',
};
const ENTRY = `import type { Item } from './model.js';
import { Shape } from './shape.js';
function describe(item: Item): string { return [item.name, item.size, item.extra?.note ?? '-', item.made.value, item.made.label, item.shape.area()].join(); }
export function main(): string {
  const shape = new Shape(4);
  return describe({ name: 'a', size: 'large', made: { value: 1, label: 'l' }, shape })
    + describe({ name: 'b', size: 'small', extra: { note: 'n' }, made: { value: 2, label: 'm' }, shape });
}
`;

test('a program with large type-only modules matches Node.js', t => compareStrings(t, ENTRY, ['main'], MODULES));

test('only modules that do not run and hold no class the types name are replaced', t => {
  const space = workspace(t);
  const make = (entry, modules) => {
    space.write('entry.ts', entry);
    for (const [path, text] of Object.entries(modules)) space.write(path, text);
    const options = { ...ts.parseJsonConfigFileContent(JSON.parse(space.read('tsconfig.json')), ts.sys, space.root).options, noEmit: true };
    const program = ts.createProgram({ rootNames: [join(space.root, 'entry.ts')], options });
    const errorsOf = checked => ts.getPreEmitDiagnostics(checked);
    assert.deepEqual(errorsOf(program).map(item => item.messageText), []);
    const { program: next } = typeOnlySurfaces(program, ts.createCompilerHost(options), program.getSourceFile(join(space.root, 'entry.ts')), errorsOf);
    const kept = name => next.getSourceFile(join(space.root, name)).text === program.getSourceFile(join(space.root, name)).text;
    return { same: next === program, kept };
  };
  const { same, kept } = make(ENTRY, MODULES);
  assert.equal(same, false);
  assert.deepEqual(['entry.ts', 'shape.ts', 'area.ts', 'model.ts', 'bulk.ts'].map(kept), [true, true, true, false, false]);
  // A class only the types name is compiled when a value of it comes from the host.
  const typed = make("import type { Item } from './model.js';\nexport function side(item: Item): number { return item.shape.area(); }\n", MODULES);
  assert.deepEqual(['shape.ts', 'area.ts', 'model.ts', 'bulk.ts'].map(typed.kept), [true, true, false, false]);
  // Small programs are left alone, and so are modules that run.
  assert.equal(make(ENTRY, { ...MODULES, 'bulk.ts': 'export interface Extra { note: string }\nexport const helper1 = (n: number) => ({ value: n, label: "x" });\n' }).same, true);
  assert.equal(make(ENTRY.replace('import type { Item }', 'import { first, type Item }').replace('const shape', 'void first; const shape'), MODULES).same, true);
});
