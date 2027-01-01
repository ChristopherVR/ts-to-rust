// Modules that only give a program types are declarations before its JavaScript packages are typed
// (`prepareProgram`): a package is typed for the calls that run, and what the others hold is not read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { analyzeFile } from '../src/transpile.mjs';
import { matchesNode, workspace } from './support/packages.mjs';

const KIT = { kit: {
  'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': `export interface Options { onWrite?: (text: string) => void; upper?: boolean }
export class Pen { constructor(options?: Options); lines: string[]; write(text: string | number): this; text(): string; rare(list: string[]): string }
`,
  'index.js': `'use strict';
function Pen(options) { this.options = options || {}; this.lines = []; }
Pen.prototype.write = function (text) {
  var line = this.options.upper ? String(text).toUpperCase() : String(text);
  this.lines.push(line);
  if (this.options.onWrite) this.options.onWrite(line);
  return this;
};
Pen.prototype.text = function () { return this.lines.join('|'); };
Pen.prototype.rare = function (list) { return 'rarely used ' + list.join(); };
exports.Pen = Pen;
`,
} };
const FLAGS = ['--compile-package', 'kit'];
// A large module whose code this compiler does not take, and one only that code names.
const BULK = Array.from({ length: 900 }, (_, i) => `
export function helper${i}(input: number): { value: number; label: string } {
  const made = Function('return ' + input) as () => number;
  return { value: made() + ${i}, label: 'helper number ${i} of a module the program only takes types of' };
}`).join('\n');
const MODULES = {
  'bulk.ts': `import { Pen } from 'kit';
import { scribble } from './gone';
export interface Row { name: string; pen: Pen; size?: number }
export const noted = (): string => scribble() + new Pen().write(5).rare(['a']);
${BULK}
`,
  'gone.ts': "import { Pen } from 'kit';\nexport const scribble = (): string => new Pen({ upper: true }).write(7).rare(['b']);\n",
};
const ENTRY = `import { Pen } from 'kit';
import type { Row } from './bulk';
const show = (row: Row): string => row.name + ':' + row.pen.text() + (row.size ?? '-');
export function main(): string {
  const seen: string[] = [];
  const pen = new Pen({ onWrite: text => { seen.push(text + '!'); } });
  pen.write('one').write('two');
  return show({ name: 'a', pen }) + show({ name: 'b', pen: new Pen().write('x'), size: 2 }) + seen.join();
}
`;

test('a package used beside large modules of types matches Node.js', t => matchesNode(t, [KIT], ENTRY, FLAGS, MODULES));

test('a package is typed for the calls that run', t => {
  const space = workspace(t, [KIT]);
  for (const [name, text] of Object.entries({ ...MODULES, 'entry.ts': ENTRY })) space.write(name, text);
  const text = JSON.stringify(analyzeFile(join(space.root, 'entry.ts'), join(space.root, 'tsconfig.json'), { compilePackages: ['kit'] }));
  const chars = value => [...value].map(char => char.charCodeAt(0)).join();
  assert.ok(!text.includes(chars('rarely used')) && !text.includes('rarely used'));
});

test('errors are those of the modules as written', t => {
  const wrong = [
    // (One in a module that runs, and one in the code of a module that does not.)
    [{}, ENTRY.replace("row.name + ':'", 'row.nam'), /entry\.ts:3:\d+: TS2551: Property 'nam' does not exist/u],
    [{ 'gone.ts': MODULES['gone.ts'].replace('upper: true', 'upper: 1') }, ENTRY, /gone\.ts:2:\d+: TS2322: Type 'number' is not assignable/u],
    [{}, ENTRY.replace("return show", "Function('x'); return show"), /entry\.ts:8:\d+: unsupported call/u],
  ];
  for (const [modules, entry, message] of wrong) {
    const space = workspace(t, [KIT]);
    for (const [name, text] of Object.entries({ ...MODULES, ...modules, 'entry.ts': entry })) space.write(name, text);
    assert.throws(() => analyzeFile(join(space.root, 'entry.ts'), join(space.root, 'tsconfig.json'), { compilePackages: ['kit'] }), error => message.test(error.message) || assert.fail(error.message));
  }
});
