// Programs converted in one run share the typing of a package where they give it the same facts
// (src/package-memo.mjs). Each must come out as it does converted alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { analyzeFile } from '../src/transpile.mjs';
import { rememberedPackages, withFilesUnchanged } from '../src/lib-cache.mjs';

const FILES = {
  'tsconfig.json': '{ "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "strict": true, "types": [] } }',
  'node_modules/kit/package.json': '{ "name": "kit", "version": "1.0.0", "main": "index.js", "types": "index.d.ts" }',
  'node_modules/kit/index.js': `
function Box(size) { this.size = size; this.label = ''; }
Box.prototype.grow = function (by) { this.size += by; return this; };
Box.prototype.name = function (label) { this.label = String(label); return this.label; };
Box.prototype.read = function (format) { if (format === 'text') { return 'box ' + this.size; } return this.size; };
Box.prototype.spare = function (other) { return other.size; };
exports.Box = Box;
exports.make = function (size) { return new Box(size); };
`,
  'node_modules/kit/index.d.ts': `
export class Box {
  constructor(size: number);
  size: number;
  label: string;
  grow(by: number): this;
  name(label: string | number): string;
  read<K extends 'text' | 'size'>(format: K): K extends 'text' ? string : number;
  spare(other: Box): number;
}
export function make(size: number): Box;
`,
  'grow.ts': "import { make } from 'kit';\nexport function f(): number { return make(1).grow(2).size; }\n",
  // (The same facts under other names, and at other places.)
  'again.ts': "import { make } from 'kit';\n// Another program.\nexport function g(by: number): number { const made = make(3); made.grow(by); return made.size * 2; }\n",
  'text.ts': "import { make } from 'kit';\nexport function f(): string { return make(1).name('a'); }\n",
  'number.ts': "import { make } from 'kit';\nexport function f(): string { return make(1).name(7); }\n",
  'read.ts': "import { make } from 'kit';\nexport function f(): string { return make(4).read('text'); }\n",
  'read-again.ts': "import { make } from 'kit';\nexport const size = 2;\nexport function h(): string { const made = make(size); return '<' + made.read('text') + '>'; }\n",
  'size.ts': "import { make } from 'kit';\nexport function f(): number { return make(4).read('size'); }\n",
  'spare.ts': "import { Box, make } from 'kit';\nexport function f(): number { return make(4).spare(new Box(5)); }\n",
};
const PROGRAMS = Object.keys(FILES).filter(name => /^[^/]*\.ts$/u.test(name));

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-memo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return name => {
    try {
      return JSON.stringify(analyzeFile(join(root, name), join(root, 'tsconfig.json'), { compilePackages: ['kit'] }));
    } catch (error) {
      return 'refused: ' + error.message;
    }
  };
}
const typings = () => [...rememberedPackages().values()].reduce((sum, kept) => sum + kept.length, 0);

test('programs converted together come out as they do alone, in any order', async t => {
  const convert = project(t);
  const alone = new Map(PROGRAMS.map(name => [name, convert(name)]));
  // (At least those this compares for their calls convert.)
  for (const name of ['grow.ts', 'again.ts', 'text.ts', 'number.ts', 'spare.ts']) assert.doesNotMatch(alone.get(name), /^refused/u, name);
  for (const order of [PROGRAMS, [...PROGRAMS].reverse(), [...PROGRAMS, ...PROGRAMS]]) {
    await withFilesUnchanged(async () => {
      for (const name of order) assert.equal(convert(name), alone.get(name), name);
    });
  }
});

test('a typing is used again where the facts are the same, and only there', async t => {
  const convert = project(t);
  await withFilesUnchanged(async () => {
    convert('grow.ts');
    assert.equal(typings(), 1);
    convert('again.ts');
    assert.equal(typings(), 1);
    convert('text.ts');
    assert.equal(typings(), 2);
    // (Another kind of argument.)
    convert('number.ts');
    assert.equal(typings(), 3);
    convert('grow.ts');
    assert.equal(typings(), 3);
  });
  assert.equal(rememberedPackages(), undefined);
});

test('nothing is kept outside such a run', t => {
  const convert = project(t);
  convert('grow.ts');
  assert.equal(rememberedPackages(), undefined);
});
