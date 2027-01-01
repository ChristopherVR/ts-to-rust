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
import { createCompilerHost, preEmitDiagnostics, rememberedModules, withFilesUnchanged } from '../src/lib-cache.mjs';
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
      const remembered = rememberedModules(program)('calls');
      const names = files.map(file => file.fileName);
      const first = facts(callerArguments(program, names, remembered));
      assert.deepEqual(first, facts(callerArguments(program, names)), name);
      assert.ok(files.every(file => remembered.has(file)), name);
      assert.deepEqual(facts(callerArguments(program, names, remembered)), first, name);
    }
  });
});

test('the errors of a module are found once, and are what TypeScript lists', async t => {
  const { root } = project(t);
  const write = (name, text) => writeFileSync(join(root, name), text);
  write('lib/bad.ts', "import { rows } from './rows';\nimport { missing } from './rows';\nexport const first: string = rows[0].id;\nexport const other = missing;\n");
  // (Modules importing each other.)
  write('lib/even.ts', "import { odd } from './odd';\nexport const even = (n: number): boolean => n ? odd(n - 1) : true;\n");
  write('lib/odd.ts', "import { even } from './even';\nexport const odd = (n: number): boolean => n ? even(n - 1) : 0;\n");
  write('first.ts', "import { first } from './lib/bad';\nimport { even } from './lib/even';\nexport const a: number = first;\nexport const b = even(2);\n");
  write('second.ts', "import { odd } from './lib/odd';\nimport { other } from './lib/bad';\nexport const c: string = odd(1);\nexport const d = other;\n");
  // (Declares a name for every module, which changes the types of theirs.)
  write('third.ts', "import { first } from './lib/bad';\ndeclare global { interface Array<T> { extra?: T } }\nexport const e: number = [1].extra;\nexport const f = first;\n");
  const { options } = ts.parseJsonConfigFileContent(JSON.parse(config({ declaration: true })), { ...ts.sys, readDirectory: () => [] }, root);
  const make = (name, edit) => {
    const host = createCompilerHost(options);
    const read = host.getSourceFile;
    if (edit) host.getSourceFile = (file, ...rest) => file.endsWith(edit.file) ? ts.createSourceFile(file, edit.text, rest[0], true) : read(file, ...rest);
    return ts.createProgram({ rootNames: [join(root, name)], options, host });
  };
  const listed = errors => errors.map(({ code, file, start, length, messageText }) => [code, file?.fileName, start, length, ts.flattenDiagnosticMessageText(messageText, ' ')]);
  await withFilesUnchanged(async () => {
    for (const [name, edit] of [['first.ts'], ['second.ts'], ['third.ts'], ['first.ts'],
      // (One module written another way: those importing it have other errors.)
      ['first.ts', { file: 'lib/rows.ts', text: FILES['lib/rows.ts'].replace('id: number', 'id: string') + 'export const missing = 1;\n' }],
      ['second.ts', { file: 'lib/even.ts', text: "export const even = (n: number): number => n;\n" }], ['second.ts'], ['reads.ts']]) {
      const program = make(name, edit);
      const found = preEmitDiagnostics(program);
      assert.deepEqual(listed(found), listed(ts.getPreEmitDiagnostics(make(name, edit))), name + (edit?.file ?? ''));
      assert.ok(found.every(({ file }) => !file || program.getSourceFile(file.fileName) === file), name);
      assert.equal(found.length > 0, name !== 'reads.ts');
    }
  });
});

test('a module checked for an earlier program leaves the order of the types of the next as it is', async t => {
  const { root, convert } = project(t);
  const write = (name, text) => writeFileSync(join(root, name), text);
  // TypeScript lists the members of a union in the order it first met them: here another one in the
  // module than in the program using it, which asks for `Late` first.
  write('lib/styles.ts', `
export interface Early { kind: 'early'; bold?: boolean; size?: number }
export interface Late { kind: 'late'; size?: number; color?: string }
export type Style = Late | Early;
export const PARTS = { bold: true, size: 12, color: 'red' } as const;
export type Part = keyof typeof PARTS;
export function early(size: number): Early { return { kind: 'early', size }; }
export function late(color: string): Late { return { kind: 'late', color }; }
export function pick(first: boolean): Style { return first ? early(1) : late('red'); }
export function change(style: Style, part: 'size' | 'kind'): string { return part + String(style[part]); }
export function named(part: 'color' | 'bold' | 'size'): string { return part === 'bold' ? 'b' : part; }
`);
  write('one.ts', "import { late, pick, change } from './lib/styles';\nexport function main(): string { return late('x').kind + change(pick(true), 'size'); }\n");
  write('two.ts', "import { type Late, type Style, change, named, pick } from './lib/styles';\nexport function main(): string { const parts: ('size' | 'color' | 'bold')[] = ['size', 'bold']; const last: Late = { kind: 'late', size: 3 }; const all: Style[] = [last, pick(true)]; return all.map(one => change(one, 'kind')).join() + parts.map(named).join(); }\n");
  const names = ['one.ts', 'two.ts'];
  const alone = names.map(name => convert(name));
  for (const text of alone) assert.doesNotMatch(text, /^refused/u);
  for (const order of [[0, 1, 0], [1, 0, 1]]) {
    await withFilesUnchanged(async () => {
      for (const index of order) assert.equal(convert(names[index]), alone[index], names[index]);
    });
  }
});
