import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { success, workspace } from './support/compare.mjs';

// Module namespace objects passed around and inspected, `import.meta.main`, and import cycles
// that read bindings Node.js has initialized. Each program runs as ES modules in Node (the
// JavaScript TypeScript emits, so namespaces, `import.meta` and the evaluation order are Node's
// own, not a bundler's), and its exported functions (sync or async, returning strings) must
// give the same results compiled to Rust.
async function compareModules(t, modules, names) {
  const { root, run, write, compile } = workspace(t, 'ts-rust-namespace-');
  mkdirSync(join(root, 'js'));
  write('js/package.json', '{ "type": "module" }');
  for (const [path, text] of Object.entries(modules)) {
    write(path, text);
    const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
    writeFileSync(join(root, 'js', path.replace(/\.ts$/u, '.js')), js.outputText);
  }
  const program = await import(pathToFileURL(join(root, 'js', 'entry.js')).href);
  const expected = [];
  for (const name of names) expected.push(JSON.stringify(await program[name]()));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    // A fallible export returns a Result.
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { format!("{:?}", String::from_utf16_lossy(&self)) } }',
    'impl<E> Show for Result<Vec<u16>, E> { fn show(self) -> String { match self { Ok(units) => units.show(), Err(_) => String::from("<error>") } } }',
    'fn main() {',
    ...names.map(name => `    println!("{}", generated::${name}().show());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
}

function rejectsModules(t, cases) {
  return Promise.all(cases.map(([label, modules, expected]) => t.test(label, child => {
    const { write, read, compile } = workspace(child, 'ts-rust-namespace-');
    for (const [path, text] of Object.entries(modules)) write(path, text);
    write('generated.rs', 'previous output');
    const result = compile();
    assert.notEqual(result.status, 0, 'expected a conversion error');
    assert.match(result.stderr, expected);
    assert.equal(read('generated.rs'), 'previous output');
  })));
}

const LIB = `export const label: string = 'lib';
export let count = 0;
export function bump(): void { count++; }
export default function (n: number): number { return n + count; }
export const title: string = 'L';
`;
const OTHER = `export const label: string = 'other';
export let count = 5;
export function bump(): void { count += 10; }
export default function (n: number): number { return n * 100; }
export const title: string = 'O';
`;

test('namespaces passed to functions keep live bindings, identity and the module passed', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
import * as root from './root.js';
import { describe } from './helpers.js';
function same(m: typeof lib): boolean { return m === lib; }
function read(m: typeof lib): string {
  const { label, count: before } = m;
  m.bump();
  return label + before + ':' + m.count + ':' + m.default(2) + ':' + typeof m + ':' + same(m) + ':' + (m !== other);
}
function twice(m: typeof lib, n: number): string { return read(m) + '/' + n + '/' + describe(m); }
function sum(m: typeof lib): string {
  const add = (x: number): number => m.count + x;
  function inner(n: number): number { return m.default(n); }
  return [1, 2].map(x => add(x) + m.count).join(',') + ':' + inner(3) + ':' + m['label'];
}
async function later(m: typeof lib): Promise<string> { await Promise.resolve(); return m.label + m.count; }
function size(m: { count: number }): number { return m.count; }
export function main(): string {
  const alias = lib;
  return [twice(lib, 1), twice(other, 2), read(alias), read(root.nested), twice(root['nested'], 3), sum(lib), sum(other)].join(' | ');
}
export async function selected(): Promise<string> {
  const path: './lib.js' | './other.js' = Math.max(1, 2) > 1 ? './other.js' : './lib.js';
  const m = await import(path);
  const fixed = await import('./lib.js');
  return (await later(lib)) + (await later(m)) + read(m) + size(fixed) + size(m);
}
`,
  'lib.ts': LIB,
  'other.ts': OTHER,
  'root.ts': "export * as nested from './lib.js';\n",
  // A function of another module, with a structural parameter type.
  'helpers.ts': 'export function describe(m: { label: string; count: number }): string { return m.label.toUpperCase() + m.count; }\n',
}, ['main', 'selected']));

test('runtime namespace keys select one export, evaluated once', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
const log: string[] = [];
function pick(k: 'label'): 'label' { log.push('key'); return k; }
function show(m: typeof lib, k: 'count' | 'label'): string { return String(m[k]); }
function run(m: typeof lib, which: 'bump' | 'none'): number {
  const f: 'bump' = 'bump';
  if (which === 'bump') m[f]();
  return m.count;
}
export function main(): string {
  const k: 'count' = 'count';
  const keys: Array<'count' | 'label'> = ['count', 'label'];
  const parts = keys.map(key => String(lib[key]));
  return parts.join(',') + ':' + lib[k] + ':' + lib[pick('label')] + ':' + show(other, 'label') + show(lib, 'count') + ':'
    + run(other, 'bump') + log.join();
}
export async function selected(): Promise<string> {
  const path: './lib.js' | './other.js' = Math.max(1, 2) > 1 ? './other.js' : './lib.js';
  const m = await import(path);
  const fns: Array<'bump' | 'default'> = ['bump', 'default'];
  const names: Array<'label' | 'title'> = ['title', 'label'];
  const k: 'default' = 'default';
  return names.map((n): string => m[n]).join(',') + fns.map(f => String(m[f === 'bump' ? k : f](3) as number)).join(',') + m.count;
}
`,
  'lib.ts': LIB,
  'other.ts': OTHER,
}, ['main', 'selected']));

test('Object.keys and in list the value exports of a namespace in code unit order', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
import * as extra from './extra.js';
function names(m: typeof other): string { return Object.keys(m).join(',') + ':' + ('label' in m) + ('Box' in m); }
export function main(): string {
  const key: string = ['count', 'Shape', 'Box', 'nope'][Math.min(3, 2)]!;
  const keys = Object.keys(lib);
  return keys.join(',') + '|' + Object.keys(extra).length + '|' + ('Shape' in lib) + (key in lib) + ('default' in extra)
    + '|' + names(other) + names(lib);
}
export async function selected(): Promise<string> {
  const path: './lib.js' | './other.js' = Math.max(1, 2) > 1 ? './other.js' : './lib.js';
  const m = await import(path);
  return Object.keys(m).join() + ('nested' in m);
}
`,
  'lib.ts': LIB + `export interface Shape { n: number }
export type Alias = string;
export class Box { n = 1; }
export * from './extra.js';
export * as nested from './extra.js';
`,
  'other.ts': OTHER,
  'extra.ts': 'export const Zed = 1; export const _under = 2; export const aaa = 3; export type Hidden = number;\n',
}, ['main', 'selected']));

test('import.meta.main is false in the modules the entry module imports', t => compareModules(t, {
  'entry.ts': "import { isMain, MAIN, negated, LABEL } from './lib.js';\nexport function main(): string { return isMain() + ',' + MAIN + ',' + negated() + ',' + LABEL; }\n",
  'lib.ts': `export function isMain(): string { return String(import.meta.main) + typeof import.meta.main + (import.meta['main'] ? 'y' : 'n'); }
export const MAIN = import.meta.main;
export const LABEL = import.meta.main ? 'main' : 'module';
export function negated(): boolean { const m = import.meta.main; return !m; }
`,
}, ['main']));

// Node evaluates entry → a → b: b runs first (a is still loading when b imports it), so a may
// read b's bindings as it loads, and either may call the other's function declarations.
test('import cycles may read bindings of a module Node.js evaluates first', t => compareModules(t, {
  'entry.ts': "import { A, describeA, Sub, viaB, Z } from './a.js';\nexport function main(): string { return A + ':' + describeA() + ':' + new Sub().total() + ':' + viaB + ':' + Z; }\n",
  'a.ts': `import { B, twiceB, Base, odd, Z } from './b.js';
export const A = B + 1;
export const viaB = twiceB() + 1;
export function even(n: number): boolean { return n === 0 ? true : odd(n - 1); }
export function plain(): number { return 7; }
export function describeA(): string { return 'a' + A + even(4); }
export class Sub extends Base { total(): number { return this.n + A; } }
export { Z };
`,
  'b.ts': `import { even, plain } from './a.js';
export const B = 10;
export function twiceB(): number { return B * 2; }
export class Base { n = 1; }
export function odd(n: number): boolean { return n === 0 ? false : even(n - 1); }
export const Z = plain() + 1;
`,
}, ['main']));

test('namespace values and cycles that cannot be compiled exactly fail at conversion', t => {
  const lib = { 'lib.ts': LIB };
  const cycle = line => ({
    'entry.ts': "import { A0 } from './a.js';\nexport function main(): string { return String(A0); }\n",
    'a.ts': "import { B } from './b.js';\nexport const A0 = 5;\nexport function helper(): number { return A0 + B; }\nexport class ABase {}\n",
    'b.ts': `import { A0, helper, ABase } from './a.js';\nexport const B = 1;\n${line}\n`,
  });
  return rejectsModules(t, [
    ['a namespace and a plain object for one parameter', { ...lib, 'entry.ts': `import * as lib from './lib.js';
function f(m: { label: string }): string { return m.label; }
export function main(): string { return f(lib) + f({ label: 'x' }); }` }, /this parameter takes a module namespace at another call/u],
    ['an exported entry function taking a namespace', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function f(m: typeof lib): string { return m.label; }
export function main(): string { return f(lib); }` }, /an entry-point function cannot take a module namespace/u],
    ['a namespace function used as a value', { ...lib, 'entry.ts': `import * as lib from './lib.js';
function f(m: typeof lib): string { return m.label; }
export function main(): string { const g = [f][0]!; return f(lib) + g(lib); }` }, /must be called directly, not used as a value/u],
    ['a reassigned namespace parameter', { ...lib, 'entry.ts': `import * as lib from './lib.js';
function f(m: typeof lib): string { m = lib; return m.label; }
export function main(): string { return f(lib); }` }, /cannot be reassigned/u],
    ['a namespace parameter returned', { ...lib, 'entry.ts': `import * as lib from './lib.js';
function f(m: typeof lib): typeof lib { return m; }
export function main(): string { return f(lib).label; }` }, /selected module namespace object used as a value/u],
    ['a runtime key selecting exports of different types', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export async function main(path: './lib.js', key: 'label' | 'count'): Promise<string> { const m = await import(path); return String(m[key]); }` },
    /must have matching types/u],
    ['import.meta.main in the entry module', { 'entry.ts': 'export function main(): string { return String(import.meta.main); }' },
      /import\.meta\.main in the entry module depends on how the program starts/u],
    ['a cycle reading a binding evaluated later', cycle('export const X = A0 + 1;'), /may not be initialized yet \(a TDZ ReferenceError/u],
    ['a cycle calling a function that reads a binding evaluated later', cycle('export const Y = helper();'), /reads A0 from a\.ts/u],
    ['a cycle extending a class evaluated later', cycle('export class C extends ABase {}'), /reads ABase from a\.ts/u],
  ]);
});
