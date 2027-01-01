// Programs converted in one run share the modules they have in common: each is parsed once
// (src/lib-cache.mjs) and what it calls of a package is found once (`callerArguments`). What one
// conversion notes about a module must not reach the next (src/conversion-state.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { callerArguments } from '../src/infer.mjs';
import { createCompilerHost, rememberedModules, withFilesUnchanged } from '../src/lib-cache.mjs';
import { analyzeFile } from '../src/transpile.mjs';

const config = options => JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, types: [], ...options } });
const FILES = {
  'tsconfig.json': config(),
  'loose.json': config({ strictNullChecks: false }),
  'node_modules/kit/package.json': '{ "name": "kit", "version": "1.0.0", "main": "index.js", "types": "index.d.ts" }',
  'node_modules/kit/index.js': `
function Box(size) { this.size = size; this.notes = []; }
Box.prototype.grow = function (by) { this.size += by; return this; };
Box.prototype.note = function (text, options) { this.notes.push(options && options.loud ? text + '!' : String(text)); return this.notes.length; };
Box.prototype.each = function (callback) { for (var i = 0; i < this.notes.length; i++) callback(this.notes[i], i); };
exports.Box = Box;
exports.make = function (size) { return new Box(size); };
`,
  'node_modules/kit/index.d.ts': `
export class Box {
  constructor(size: number);
  size: number;
  grow(by: number): this;
  note(text: string | number, options?: { loud?: boolean }): number;
  each(callback: (text: string, index: number) => void): void;
}
export function make(size: number): Box;
`,
  // Modules the programs have in common, which each uses another way.
  'lib/rows.ts': `
export interface Row { id: number; tags: string[]; note?: string }
export const rows: Row[] = [{ id: 1, tags: ['a'] }, { id: 2, tags: [], note: 'two' }];
export function find(id: number): Row | undefined { return rows.find(row => row.id === id); }
export function tagsOf(row: Row | undefined): string[] { return row?.tags ?? []; }
export function labels(list: readonly Row[]): string[] { return list.map(row => row.note ? row.note : row.tags.length ? row.tags.join() : 'row ' + row.id); }
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const price = (value: number): string => money.format(value);
`,
  'lib/boxes.ts': `
import { make, type Box } from 'kit';
export function boxed(texts: string[]): Box { const box = make(texts.length); for (const text of texts) box.note(text, { loud: text.length > 1 }); return box; }
export function texts(box: Box): string { const out: string[] = []; box.each((text, index) => { out.push(index + text); }); return out.join(); }
`,
  'reads.ts': "import { find, labels, rows } from './lib/rows';\nexport function main(): string { return labels(rows).join() + String(find(2)?.note); }\n",
  // (Here the lists of the rows are changed through other names: they are shared.)
  'changes.ts': "import { find, labels, rows, tagsOf } from './lib/rows';\nexport function main(): string { const row = find(1)!; const tags = row.tags; tags.push('b'); tagsOf(find(1)).push('c'); rows.push({ id: 3, tags }); return labels(rows).join(';'); }\n",
  'prices.ts': "import { price } from './lib/rows';\nexport function main(): string { return price(1234.5); }\n",
  'boxes.ts': "import { boxed, texts } from './lib/boxes';\nimport { labels, rows } from './lib/rows';\nexport function main(): string { return texts(boxed(labels(rows)).grow(1)); }\n",
  'numbers.ts': "import { boxed, texts } from './lib/boxes';\nexport function main(): string { const box = boxed(['x']); box.note(7); return texts(box) + box.size; }\n",
  'types.ts': "import type { Row } from './lib/rows';\nexport type Rows = Row[];\n",
};
const PROGRAMS = ['reads.ts', 'changes.ts', 'prices.ts', 'boxes.ts', 'numbers.ts', 'types.ts'];

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-shared-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const convert = (name, configuration = 'tsconfig.json') => {
    try {
      return JSON.stringify(analyzeFile(join(root, name), join(root, configuration), { compilePackages: ['kit'] }));
    } catch (error) {
      return 'refused: ' + error.message;
    }
  };
  return { root, convert };
}

test('programs with modules in common come out as they do alone, in any order', async t => {
  const { convert } = project(t);
  const alone = new Map(PROGRAMS.map(name => [name, convert(name)]));
  for (const [name, text] of alone) assert.doesNotMatch(text, /^refused/u, name);
  for (const order of [PROGRAMS, [...PROGRAMS].reverse(), ['changes.ts', 'reads.ts', 'changes.ts', 'numbers.ts', 'boxes.ts', 'numbers.ts']]) {
    await withFilesUnchanged(async () => {
      for (const name of order) assert.equal(convert(name), alone.get(name), name + ' in ' + order);
    });
  }
});

test('a module is shared only under the same options', async t => {
  const { convert } = project(t);
  const alone = ['tsconfig.json', 'loose.json'].map(configuration => convert('reads.ts', configuration));
  await withFilesUnchanged(async () => {
    for (const index of [0, 1, 0]) assert.equal(convert('reads.ts', ['tsconfig.json', 'loose.json'][index]), alone[index]);
  });
});

test('what a module calls of a package is found once, and is what a fresh look finds', async t => {
  const { root } = project(t);
  const { options } = ts.parseJsonConfigFileContent(JSON.parse(FILES['tsconfig.json']), { ...ts.sys, readDirectory: () => [] }, root);
  // (Nodes by their place.)
  const plain = value => value instanceof Map ? [...value].map(([key, item]) => [key, plain(item)]) : value instanceof Set ? [...value]
    : Array.isArray(value) ? value.map(plain) : value?.kind && value.getSourceFile ? value.getSourceFile().fileName + value.pos
    : value && typeof value === 'object' ? Object.entries(value).map(([key, item]) => [key, plain(item)]) : String(value);
  const facts = calls => [plain(new Map(calls)), ...['valueNames', 'memberNames', 'selected', 'selectedParameters'].map(list => plain(calls[list]))];
  await withFilesUnchanged(async () => {
    for (const name of ['boxes.ts', 'numbers.ts', 'boxes.ts']) {
      const program = ts.createProgram({ rootNames: [join(root, name)], options, host: createCompilerHost(options) });
      const files = program.getSourceFiles().filter(file => !file.isDeclarationFile);
      const remembered = rememberedModules(program);
      const names = files.map(file => file.fileName);
      const first = facts(callerArguments(program, names, remembered));
      assert.deepEqual(first, facts(callerArguments(program, names)), name);
      assert.ok(files.every(file => remembered.has(file)), name);
      assert.deepEqual(facts(callerArguments(program, names, remembered)), first, name);
    }
  });
});
