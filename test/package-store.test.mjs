// The typings of packages kept on disk for the next run (src/package-store.mjs): a program comes out
// as it does without them, and one made from other files or other uses is not taken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { analyzeFile } from '../src/transpile.mjs';

const FILES = {
  'tsconfig.json': '{ "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "strict": true, "types": [] } }',
  'node_modules/kit/package.json': '{ "name": "kit", "version": "1.0.0", "main": "index.js", "types": "index.d.ts" }',
  'node_modules/kit/index.js': `
var lines = require('./lines');
function Box(size) { this.size = size; this.label = ''; this.notes = []; }
Box.prototype.grow = function (by) { this.size += by; return this; };
Box.prototype.name = function (label) { this.label = String(label); this.notes.push(this.label); return lines.mark(this.label); };
Box.prototype.fail = function (handler) { return handler.missing(this.size); };
exports.make = function (size) { return new Box(size); };
`,
  'node_modules/kit/lines.js': "exports.mark = function (text) { return '<' + text + '>'; };\n",
  'node_modules/kit/index.d.ts': `import type { Label } from './label';
export class Box { private constructor(); size: number; notes: string[]; grow(by: number): this; name(label: Label): string; fail(handler: unknown): number }
export function make(size: number): Box;
`,
  'node_modules/kit/label.d.ts': 'export type Label = string | number;\n',
  'grow.ts': "import { make } from 'kit';\nexport function f(): number { return make(1).grow(2).size; }\n",
  'again.ts': "import { make } from 'kit';\n// Other places.\nexport function g(by: number): number { const made = make(3); made.grow(by); return made.size * 2; }\n",
  'text.ts': "import { make } from 'kit';\nexport function f(): string { const box = make(1); return box.name('a') + box.notes.join(); }\n",
  'number.ts': "import { make } from 'kit';\nexport function f(): string { return make(1).name(7); }\n",
  'fail.ts': "import { make } from 'kit';\nexport function f(): number { return make(1).fail({}); }\n",
};
const PROGRAMS = Object.keys(FILES).filter(name => /^[^/]*\.ts$/u.test(name));

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-store-'));
  const before = process.env.TS_TO_RUST_PACKAGE_DIR;
  const folder = join(root, 'kept', 'packages');
  const use = on => { if (on) process.env.TS_TO_RUST_PACKAGE_DIR = folder; else delete process.env.TS_TO_RUST_PACKAGE_DIR; };
  t.after(() => {
    if (before === undefined) delete process.env.TS_TO_RUST_PACKAGE_DIR; else process.env.TS_TO_RUST_PACKAGE_DIR = before;
    rmSync(root, { recursive: true, force: true });
  });
  const write = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  for (const [name, text] of Object.entries(FILES)) write(name, text);
  const convert = (name, kept = true) => {
    use(kept);
    try {
      return JSON.stringify(analyzeFile(join(root, name), join(root, 'tsconfig.json'), { compilePackages: ['kit'] }));
    } catch (error) {
      return 'refused: ' + error.message;
    }
  };
  const entries = () => readdirSync(folder).map(name => join(folder, name));
  // How many typings are kept, and when they were last written.
  const typings = () => entries().reduce((sum, entry) => sum + JSON.parse(readFileSync(entry, 'utf8')).kept.length, 0);
  return { root, write, convert, entries, typings };
}

test('programs come out as they do without kept typings', t => {
  const { convert, typings } = project(t);
  const plain = new Map(PROGRAMS.map(name => [name, convert(name, false)]));
  for (const name of ['grow.ts', 'again.ts', 'text.ts', 'number.ts']) assert.doesNotMatch(plain.get(name), /^refused/u, name);
  // (A place in the package's JavaScript.)
  assert.match(plain.get('fail.ts'), /^refused: .*index\.js:\d+/u);
  for (const order of [PROGRAMS, PROGRAMS, [...PROGRAMS].reverse()]) for (const name of order) assert.equal(convert(name), plain.get(name), name);
  // (`again.ts` takes that of `grow.ts`.)
  assert.equal(typings(), 3);
});

test('a typing is for the files it was made from', t => {
  const { write, convert, typings, entries } = project(t);
  convert('text.ts');
  const same = (what, change) => {
    change();
    const kept = convert('text.ts');
    assert.equal(kept, convert('text.ts', false), what);
    return kept;
  };
  const first = same('nothing changed', () => {});
  assert.equal(typings(), 1);
  assert.notEqual(same('a module of the package', () => write('node_modules/kit/lines.js', "exports.mark = function (text) { return '[' + text + ']'; };\n")), first);
  // (A declaration file the package's own names.)
  write('node_modules/kit/label.d.ts', 'export type Label = string;\n');
  same('declarations', () => {});
  assert.match(same('declarations the program does not fit', () => write('node_modules/kit/label.d.ts', 'export type Label = number;\n')), /^refused/u);
  assert.ok(entries().length > 1);
});

test('what cannot be read is done without', t => {
  const { root, convert, entries } = project(t);
  const plain = convert('grow.ts', false);
  convert('grow.ts');
  const [entry] = entries();
  for (const text of ['', '{', '{}', '{"read":[],"kept":[{}]}']) {
    writeFileSync(entry, text);
    assert.equal(convert('grow.ts'), plain, text);
  }
  // A file where the folder would be.
  rmSync(join(root, 'kept'), { recursive: true });
  writeFileSync(join(root, 'kept'), 'a file');
  assert.equal(convert('grow.ts'), plain);
});

test('the oldest entries go first', t => {
  const { convert, entries } = project(t);
  convert('grow.ts');
  const [entry] = entries();
  for (let i = 0; i < 70; i++) {
    const old = join(dirname(entry), `old-${i}.json`);
    writeFileSync(old, '{}');
    utimesSync(old, 1000 + i, 1000 + i);
  }
  rmSync(entry);
  convert('grow.ts');
  assert.equal(entries().length, 64);
  assert.ok(statSync(entry).isFile());
  assert.ok(!entries().some(name => name.endsWith('old-0.json')) && entries().some(name => name.endsWith('old-69.json')));
});
