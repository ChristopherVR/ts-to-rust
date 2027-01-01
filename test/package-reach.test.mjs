// Which packages the code that runs can depend on (src/package-reach.mjs). One that is left out
// wrongly would be typed by its declarations alone, so each way to one is listed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { packagesReached } from '../src/package-reach.mjs';

const PACKAGE = {
  'node_modules/kit/package.json': '{ "name": "kit", "version": "1.0.0", "main": "index.js", "types": "index.d.ts" }',
  'node_modules/kit/index.js': 'exports.Box = class Box {}; exports.make = () => new exports.Box();',
  'node_modules/kit/index.d.ts': 'export class Box { size: number }\nexport function make(): Box;\n',
};

function reached(t, files, names = ['kit']) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-reach-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries({ ...PACKAGE, ...files })) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true,
    types: [], lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'] };
  const program = ts.createProgram([join(root, 'entry.ts')], options);
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, ' ')), []);
  return packagesReached(program, program.getSourceFile(join(root, 'entry.ts')), names);
}

const MODEL = "import type { Box } from 'kit';\nexport interface Plain { a: number }\nexport interface Held { box: Box }\n";
const USES = {
  'a value imported': { 'entry.ts': "import { make } from 'kit';\nexport const size = (): number => make().size;" },
  'a module imported for its effects': { 'entry.ts': "import 'kit';\nexport const a = 1;" },
  'a type of a parameter': { 'entry.ts': "import type { Box } from 'kit';\nexport function f(box: Box): number { return box.size; }" },
  'an interface of a module imported for its types': { 'model.ts': MODEL, 'entry.ts': "import type { Held } from './model';\nexport const f = (held: Held): number => held.box.size;" },
  'an alias of an interface that extends one': { 'model.ts': MODEL, 'more.ts': "import type { Held } from './model';\ninterface More extends Held { b: number }\nexport type Either = More | undefined;",
    'entry.ts': "import type { Either } from './more';\nexport const f = (held: Either): number => held?.box.size ?? 0;" },
  'a type exported again': { 'model.ts': "export type { Box as Crate } from 'kit';", 'entry.ts': "import type { Crate } from './model';\nexport const f = (box: Crate): number => box.size;" },
  'a type exported again with all others': { 'model.ts': "export * from 'kit';", 'entry.ts': "import type { Box } from './model';\nexport const f = (box: Box): number => box.size;" },
  'a module as an object of types': { 'model.ts': MODEL, 'entry.ts': "import type * as model from './model';\nexport const f = (held: model.Held): number => held.box.size;" },
  'the type of a module by import()': { 'model.ts': MODEL, 'entry.ts': "export const f = (held: import('./model').Held): number => held.box.size;" },
  'the type of a function of a module that does not load': { 'model.ts': "import { make } from 'kit';\nexport const one = () => make();",
    'entry.ts': "import type { one } from './model';\nexport const f = (make: typeof one): number => make().size;" },
  'a member taken from a type': { 'model.ts': MODEL, 'entry.ts': "import type { Held } from './model';\nexport const f = (box: Held['box']): number => box.size;" },
  'a module that loads': { 'use.ts': "import { make } from 'kit';\nexport const size = make().size;", 'entry.ts': "export { size } from './use';" },
  'a module that loads, which loads another': { 'use.ts': "import { make } from 'kit';\nexport const size = make().size;", 'on.ts': "import { size } from './use';\nexport const twice = size * 2;",
    'entry.ts': "import { twice } from './on';\nexport const f = (): number => twice;" },
  'a module import() loads': { 'use.ts': "import { make } from 'kit';\nexport const size = make().size;", 'entry.ts': "export const f = async (): Promise<number> => (await import('./use')).size;" },
  'import() of a computed path': { 'entry.ts': 'export const f = (path: string): Promise<unknown> => import(path);' },
  'a declaration added to a type of the program': { 'model.ts': 'export interface Plain { a: number }', 'more.ts': "import type { Box } from 'kit';\ndeclare module './model' { interface Plain { box?: Box } }",
    'entry.ts': "import type {} from './more';\nimport type { Plain } from './model';\nexport const f = (plain: Plain): number => plain.box?.size ?? 0;" },
};
for (const [name, files] of Object.entries(USES)) test(`uses the package: ${name}`, t => assert.deepEqual(reached(t, files), ['kit']));

const LEAVES = {
  'another type of a module that names it': { 'model.ts': MODEL, 'entry.ts': "import type { Plain } from './model';\nexport const f = (plain: Plain): number => plain.a;" },
  'types the entry declares and no code uses': { 'model.ts': MODEL, 'entry.ts': "import type { Held } from './model';\nexport interface Row { held: Held }\nexport const a = 1;" },
  'types the entry exports again': { 'model.ts': MODEL, 'entry.ts': "export type { Held } from './model';\nexport const a = 1;" },
};
for (const [name, files] of Object.entries(LEAVES)) test(`leaves the package out: ${name}`, t => assert.deepEqual(reached(t, files), []));

const XMLDOM = '@xmldom/xmldom';
const DOM = {
  'a node type': [true, 'export const f = (node: Element): string => node.tagName;'],
  'a type made of nodes': [true, 'export const f = (range: Range): string => range.startContainer.nodeName;'],
  'a global': [true, "export const f = (): string => document.nodeName;"],
  'a member of globalThis': [true, 'export const f = (): string => globalThis.document.nodeName;'],
  'no nodes': [false, "export const f = (text: string): number => new TextEncoder().encode(text).length + Math.abs(-1);"],
};
for (const [name, [used, text]] of Object.entries(DOM)) {
  test(`the DOM's types: ${name}`, t => assert.deepEqual(reached(t, { 'entry.ts': text }, [XMLDOM]), used ? [XMLDOM] : []));
}
