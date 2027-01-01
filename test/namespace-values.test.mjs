import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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

// A namespace held in a variable, a field, an array, a Set or a class, returned or passed to an
// arrow function, a method or a generic function, is its module: reads stay live, and it is the
// same object each time (`===`).
test('namespaces are runtime values: stored, returned, passed and compared', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
import * as root from './root.js';
import * as self from './entry.js';
type NS = typeof lib;
function pick(n: number): NS { return n > 0 ? lib : other; }
class Holder {
  constructor(public ns: NS) {}
  read(): string { return this.ns.label + this.ns.count; }
  swap(next: NS): void { this.ns = next; }
}
function generic<T extends { label: string }>(m: T): string { return m.label; }
function reassigned(m: NS, flip: boolean): string { if (flip) m = other; return m.label; }
function used(m: NS): string { return m.title; }
export function main(): string {
  let m: NS = lib;
  const before = m.label;
  m = other;
  const list = [lib, other];
  const box = { ns: lib };
  const got = pick(0);
  lib.bump();
  return before + m.label + list[1]!.count + box.ns.count + got.label + (list[0] === lib) + (got === other) + (pick(1) === box.ns)
    + (pick(1) !== pick(0));
}
export function more(): string {
  const show = (m: NS): string => m.label + ':' + m.count;
  const h = new Holder(lib);
  const first = h.read();
  h.swap(other);
  const all: NS[] = [lib, other, root.nested];
  const g = [used][0]!;
  const { label, count } = all[1]!;
  const maybe: NS | undefined = all.length > 5 ? lib : undefined;
  return first + h.read() + all.map(show).join(',') + generic(lib) + generic(other) + reassigned(lib, true) + reassigned(lib, false)
    + g(other) + label + count + typeof all[0] + (maybe?.label ?? 'none') + (all[2] === lib);
}
export function keyed(): string {
  const set = new Set<NS>([lib, other, lib]);
  const chosen: NS = set.size > 1 ? other : lib;
  const key: 'label' | 'title' = set.size > 1 ? 'title' : 'label';
  chosen.bump();
  return set.size + ':' + set.has(other) + ':' + Object.keys(chosen).join() + ':' + ('bump' in chosen) + ':' + chosen[key] + ':'
    + chosen.default(3) + ':' + other.count;
}
// The entry module's own namespace (module number 0) is an object, so truthy.
export function truthy(): string {
  let calls = 0;
  const choose = (n: number): NS => { calls++; return n > 0 ? lib : other; };
  const all = [self, lib];
  const first = all[0];
  const maybe: typeof self | undefined = all.length > 9 ? self : undefined;
  return String(!!first) + [first, maybe].filter(Boolean).length + (first ? 'y' : 'n') + (!first) + (maybe ? 'y' : 'n') + (all[0]! === self) + typeof choose(1)
    + (choose(0) ? 'y' : 'n') + calls;
}
`,
  'lib.ts': LIB,
  'other.ts': OTHER,
  'root.ts': "export * as nested from './lib.js';\nexport const tag = 'root';\n",
}, ['main', 'more', 'keyed', 'truthy']));

// JSON.stringify writes the exports in property order (live values, without functions and
// classes); Object.prototype.toString gives the Module tag.
test('JSON.stringify, Object.values, Object.entries and the tag of a namespace', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
import * as data from './data.js';
import * as strs from './strs.js';
export function main(): string {
  const all = [lib, other];
  const m = all[1]!;
  const maybe = all.length > 3 ? lib : undefined;
  return Object.prototype.toString.call(m) + Object.prototype.toString.call(lib) + Object.prototype.toString.call(maybe)
    + Object.prototype.toString.call(maybe ?? m);
}
export function written(): string {
  const before = JSON.stringify(data);
  data.inc();
  const both = [strs, strs];
  const s = both[0]!;
  return before + JSON.stringify(data) + JSON.stringify(lib) + JSON.stringify(s) + Object.values(s).join()
    + Object.entries(strs).map(([k, v]) => k + '=' + v).join('&') + Object.values(data.sub).length;
}
`,
  'lib.ts': LIB,
  'other.ts': OTHER,
  'data.ts': "export const b = 'bee';\nexport let a = 1;\nexport function inc(): void { a++; }\nexport const list: number[] = [1, 2];\nexport * as sub from './sub.js';\nexport const z: boolean = true;\n",
  'sub.ts': "export const x = 'X';\nexport const n: number = 4;\n",
  'strs.ts': "export const one: string = '1';\nexport const two: string = '2';\nexport const sub2: string = 's';\n",
}, ['main', 'written']));

// Any consumer of an import() promise: it fulfills with the namespace when Node's loader
// settles it, and the namespace is the one static imports see.
test('import() promises are ordinary values that fulfill with the namespace', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
type Dyn = typeof import('./dyn.js');
function show(m: Dyn): string { return m.label + m.hit(); }
function later(): Promise<Dyn> { return import('./dyn.js'); }
async function load(): Promise<typeof lib> { return import('./lib.js'); }
export async function main(): Promise<string> {
  const log: string[] = [];
  const tick = (n: number): Promise<void> => n > 0 ? Promise.resolve().then(() => { log.push('t' + n); return tick(n - 1); }) : Promise.resolve();
  const ticking = tick(14);
  const loads = [import('./lib.js'), later()];
  const chained = later().then(m => show(m)).then(text => { log.push('chain:' + text); return text; });
  later().then(m => log.push('direct:' + m.hits));
  const [a, d] = await Promise.all(loads);
  log.push('all:' + a!.label + (a === lib));
  const again = await later();
  log.push('same:' + (again === d) + show(again));
  const m = await load();
  log.push('load:' + (m === lib) + [m, await import('./lib.js')].length);
  await chained;
  await ticking;
  return log.join(' ');
}
`,
  'lib.ts': LIB,
  'dyn.ts': "import { label as l } from './lib.js';\nexport const label: string = 'dyn' + l.length;\nexport let hits = 0;\nexport function hit(): number { return ++hits; }\n",
}, ['main']));

// Top-level await on timers: sibling async modules run while one waits, and timers fire in
// Node's order (b's promise job first, then c's 3 ms timer, a's 5 ms timer, c's second timer).
test('top-level await can wait for timers whose order Node.js fixes', t => compareModules(t, {
  'log.ts': 'export const order: string[] = [];\n',
  'a.ts': "import { order } from './log.js';\norder.push('a1');\nawait new Promise<void>(resolve => setTimeout(resolve, 5));\norder.push('a2');\nexport const A: number = order.length;\n",
  'b.ts': "import { order } from './log.js';\norder.push('b');\nawait Promise.resolve();\norder.push('b2');\nexport const B: number = order.length;\n",
  'c.ts': "import { order } from './log.js';\nconst delay = (ms: number): Promise<number> => new Promise<number>(resolve => setTimeout(() => resolve(ms), ms));\n"
    + "order.push('c' + await delay(3));\norder.push('c' + await delay(5));\nexport const C: string = order.join();\n",
  'entry.ts': `import { A } from './a.js';
import { B } from './b.js';
import { C } from './c.js';
import { order } from './log.js';
await new Promise<void>(resolve => { const cleared = setTimeout(() => order.push('never'), 1); clearTimeout(cleared); resolve(); });
export const V: number = await new Promise<number>(resolve => setTimeout(() => resolve(order.length), 2));
export function main(): string { return A + ' | ' + B + ' | ' + C + ' | ' + V + ' | ' + order.join(); }
`,
}, ['main']));

// With a key list or indentation, JSON.stringify writes the same live exports.
test('JSON.stringify of a namespace with a key list or indentation', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
import * as data from './data.js';
export function main(): string {
  const keys = ['b', 'sub', 'x', 'a'];
  const both = [lib, data];
  const before = JSON.stringify(data, keys, 1);
  data.inc();
  return JSON.stringify(lib, null, 2) + before + JSON.stringify(data, ['b', 'sub', 'x', 'a']) + JSON.stringify(data, undefined, '--')
    + JSON.stringify(both[1]!, null, 0);
}
`,
  'lib.ts': LIB,
  'data.ts': "export const b = 'bee';\nexport let a = 1;\nexport function inc(): void { a++; }\nexport const list: number[] = [1, 2];\nexport * as sub from './sub.js';\nexport const z: boolean = true;\n",
  'sub.ts': "export const x = 'X';\nexport const n: number = 4;\n",
}, ['main']));

// A stored import promise used any way (passed, raced, kept, aliased, grouped) is the one
// promise of the import, fulfilling with the namespace when Node's loader settles it.
test('stored import promises are values that fulfill with the namespace', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
async function use(p: Promise<typeof lib>): Promise<string> { const m = await p; return m.label + (m === lib); }
function keep(p: Promise<typeof import('./dyn.js')>, into: Promise<typeof import('./dyn.js')>[]): void { into.push(p); }
export async function main(): Promise<string> {
  const log: string[] = [];
  const tick = (n: number): Promise<void> => n > 0 ? Promise.resolve().then(() => { log.push('t' + n); return tick(n - 1); }) : Promise.resolve();
  const ticking = tick(16);
  const pending = import('./dyn.js');
  const kept: Promise<typeof import('./dyn.js')>[] = [];
  keep(pending, kept);
  pending.then(m => log.push('then:' + m.label));
  const alias = Promise.resolve(pending);
  const raced = Promise.race([pending, new Promise<never>(() => {})]).then(m => log.push('race:' + m.hits));
  const m = await pending;
  log.push('await:' + m.label + (alias === pending) + kept.length);
  const [a, n] = await Promise.all([pending, 4]);
  log.push('all:' + a.hit() + n + (await kept[0]!).hits);
  const p = import('./lib.js');
  const held = { p };
  log.push(await use(p) + (await held.p).count);
  await raced;
  await ticking;
  return log.join(' ');
}
`,
  'lib.ts': LIB,
  'dyn.ts': "export const label: string = 'dyn';\nexport let hits = 0;\nexport function hit(): number { return ++hits; }\n",
}, ['main']));

// What import(path) gives for a runtime path is the selected module's namespace: it can be
// stored and returned, and so can the import's promise, typed as the candidate namespaces.
test('import(path) namespaces and promises can be stored and returned', t => compareModules(t, {
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
type NS = typeof lib | typeof other;
type Path = './lib.js' | './other.js';
async function load(path: Path): Promise<NS> { const m = await import(path); return m; }
function start(path: Path): Promise<NS> { return import(path); }
async function pick(path: Path): Promise<string> {
  const p = import(path);
  const held: Promise<NS>[] = [p];
  const m = await p;
  const again = await held[0]!;
  return \`\${m.label}\${again.count}\${again === m}\`;
}
export async function main(): Promise<string> {
  const a = await load('./other.js');
  const b = await load('./lib.js');
  const all: NS[] = [a, b];
  const started = await Promise.all([start('./other.js'), start('./lib.js')]);
  return all.map(m => m.label).join() + (a === other) + (b === lib) + started.map(m => m.title).join() + (started[0] === a)
    + await pick('./other.js') + await pick('./lib.js');
}
`,
  'lib.ts': LIB,
  'other.ts': OTHER,
}, ['main']));

// setInterval, setImmediate and queueMicrotask at load time, in Node's order: the interval
// fires on the virtual clock, the microtask among b's promise jobs, the immediates in turn.
test('top-level await can wait for intervals, immediates and microtasks', t => compareModules(t, {
  'log.ts': 'export const order: string[] = [];\n',
  'a.ts': `import { order } from './log.js';
order.push('a1');
await new Promise<void>(resolve => { let n = 0; const id = setInterval(() => { order.push('i' + ++n); if (n === 3) { clearInterval(id); resolve(); } }, 2); });
order.push('a2');
export const A: number = order.length;
`,
  'b.ts': `import { order } from './log.js';
order.push('b');
queueMicrotask(() => order.push('micro'));
await Promise.resolve();
order.push('b2');
export const B: number = order.length;
`,
  'entry.ts': `import { A } from './a.js';
import { B } from './b.js';
import { order } from './log.js';
await new Promise<void>(resolve => setImmediate(() => {
  order.push('imm1');
  queueMicrotask(() => order.push('m2'));
  setImmediate(() => { order.push('imm2'); resolve(); });
}));
export function main(): string { return A + ' | ' + B + ' | ' + order.join(); }
`,
}, ['main']));

// Object.values of a namespace lists its function exports as the functions themselves (when
// they share one signature); JSON.stringify skips an export that holds undefined, and with indentation keeps
// array index exports that already come first in numeric order.
test('namespace lists with functions and JSON of optional or index exports', t => compareModules(t, {
  'entry.ts': `import * as ops from './ops.js';
import * as opt from './opt.js';
import * as idx from './idx.js';
export function main(): string {
  const fns = Object.values(ops);
  let out = String(fns.length);
  for (const f of fns) out += ',' + f(2);
  const before = JSON.stringify(opt) + JSON.stringify(opt, null, 2);
  opt.set(4);
  return out + '|' + before + JSON.stringify(opt) + JSON.stringify(opt, ['a', 'b', 'c']) + '|' + JSON.stringify(idx, null, 1);
}
`,
  'ops.ts': 'export function double(n: number): number { return n * 2; }\nexport function square(n: number): number { return n * n; }\nexport const inc = (n: number): number => n + 1;\n',
  'opt.ts': "export let a: number | undefined;\nexport const b: string = 'bee';\nexport let c: string | undefined = 'see';\nexport function set(n: number): void { a = n; c = undefined; }\n",
  'idx.ts': "const zero = 0, one = 1;\nexport { zero as '0', one as '1' };\nexport const x: string = 'x';\n",
}, ['main']));

// A namespace in a union with numbers, strings or booleans is the union's own namespace member,
// told apart from a number by typeof, ===, truthiness and narrowing.
test('namespaces in unions with other values', t => compareModules(t, {
  'lib.ts': "export const label: string = 'lib';\nexport function f(n: number): number { return n + 1; }\n",
  'other.ts': "export const label: string = 'other';\nexport function f(n: number): number { return n * 10; }\n",
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
type NS = typeof lib | typeof other;
class Holder { value: NS | string | null = null; }
function show(x: NS | number): string {
  if (typeof x === 'number') return 'n' + x;
  return x.label + x.f(2);
}
function maybe(x: NS | string | undefined): string {
  if (x === undefined) return 'u';
  if (typeof x === 'object') return 'o:' + x.label;
  return 's:' + x;
}
function pick(n: number): NS | boolean | undefined {
  return n === 0 ? lib : n === 1 ? other : n === 2 ? true : n === 3 ? false : undefined;
}
export function main(): string {
  const all: Array<NS | number> = [lib, 1, other, 2.5, 0];
  let out = all.map(show).join() + all.filter(x => typeof x === 'number').length;
  out += maybe(lib) + maybe('q') + maybe(undefined) + maybe(other);
  const y: NS | number = all[0]!;
  out += (y === lib) + ',' + (y === other) + ',' + (y === 1) + ',' + typeof y;
  for (const z of all) out += z ? 'T' : 'F';
  for (let i = 0; i < 5; i++) {
    const v = pick(i);
    out += (v ? 'T' : 'F') + (v === undefined ? 'u' : typeof v) + (v === lib ? 'L' : '') + (v === true ? '!' : '');
    if (typeof v === 'object') out += v.f(i);
  }
  const h = new Holder();
  out += h.value === null ? 'null' : 'x';
  h.value = other;
  if (h.value !== null && typeof h.value !== 'string') out += h.value.label;
  h.value = 'str';
  if (typeof h.value === 'string') out += h.value.length;
  return out;
}
`,
}, ['main']));

// A namespace can also share a union with one class or array type: instanceof, Array.isArray,
// typeof and === tell the members apart.
test('namespaces in unions with class instances and arrays', t => compareModules(t, {
  'lib.ts': "export const label: string = 'lib';\nexport function twice(n: number): number { return n * 2; }\n",
  'entry.ts': `import * as lib from './lib.js';
class Box { constructor(public v: number) {} }
type Held = typeof lib | Box;
function show(x: Held): string { return x instanceof Box ? 'box' + x.v : 'lib ' + x.label + x.twice(2); }
function arr(x: typeof lib | number[] | string): string {
  return Array.isArray(x) ? 'arr' + x.length : typeof x === 'string' ? x : typeof x + x.label;
}
export function main(): string {
  const items: Held[] = [lib, new Box(2)];
  let h: Held = lib;
  const same = h === lib;
  h = new Box(3);
  const maybe: Held | undefined = items[1];
  return items.map(show).join() + arr([1, 2]) + arr(lib) + arr('s') + same + show(h) + typeof h + (items[1] === lib)
    + (maybe ? show(maybe) : 'none') + items.filter(x => x === lib).length;
}
`,
}, ['main']));

// Object.entries lists function exports as [name, function] pairs, and Object.values of
// functions of one signature beside numbers, strings and booleans is a list of their union.
test('namespace lists of functions beside other values', t => compareModules(t, {
  'ops.ts': 'export function double(n: number): number { return n * 2; }\nexport function square(n: number): number { return n * n; }\nexport const inc = (n: number): number => n + 1;\n',
  'lib.ts': "export const label: string = 'lib';\nexport function f(n: number): number { return n + 1; }\nexport const g = (n: number): number => n * 3;\nexport let count = 2;\nexport function bump(n: number): number { count += n; return count; }\n",
  'entry.ts': `import * as ops from './ops.js';
import * as lib from './lib.js';
type Fn = (n: number) => number;
function apply(v: string | number | Fn): string { return typeof v === 'function' ? 'fn' + v(2) : typeof v + v; }
export function main(): string {
  let out = '';
  for (const [name, f] of Object.entries(ops)) out += name + '=' + f(3) + ';';
  const pairs = Object.entries(ops);
  out += pairs.length + pairs[1]![0] + pairs[2]![1](4);
  const vs = Object.values(lib);
  out += '|' + vs.length;
  for (const v of vs) out += ',' + (typeof v === 'function' ? 'fn' + v(2) : typeof v + v);
  for (const [k, v] of Object.entries(lib)) out += ';' + k + (typeof v === 'function' ? v(1) : v);
  for (const v of vs) { if (typeof v !== 'function') out += v; }
  return out + vs.map(apply).join('|') + apply(lib.f) + apply('s');
}
`,
}, ['main']));

// An immediate and a timer pending at once, where Node's loop fixes their order: set in a timer
// callback (or the jobs after it), the immediate runs in the check phase that follows, after
// the timers due in that phase and before the new timer; the immediates a check phase began
// with run before a timer set in that phase.
test('top-level await can wait for immediates and timers in an order Node.js fixes', t => compareModules(t, {
  'log.ts': 'export const order: string[] = [];\n',
  'entry.ts': `import { order } from './log.js';
await new Promise<void>(resolve => setTimeout(() => { setTimeout(() => order.push('t'), 0); setImmediate(() => order.push('i')); resolve(); }, 2));
await new Promise<void>(resolve => setTimeout(resolve, 2));
setTimeout(() => order.push('t2'), 0);
setImmediate(() => order.push('i2'));
await new Promise<void>(resolve => setTimeout(resolve, 5));
await new Promise<void>(resolve => {
  setTimeout(() => order.push('p1'), 3);
  setTimeout(() => { order.push('p2'); setImmediate(() => order.push('i3')); setTimeout(() => order.push('t3'), 1); resolve(); }, 3);
});
await new Promise<void>(resolve => setTimeout(resolve, 5));
await new Promise<void>(resolve => setImmediate(() => {
  setImmediate(() => order.push('i4'));
  resolve();
}));
await new Promise<void>(resolve => {
  setImmediate(() => { order.push('i5'); setTimeout(() => { order.push('t5'); resolve(); }, 1); });
  setImmediate(() => order.push('i6'));
});
export function main(): string { return order.join(); }
`,
}, ['main']));

// A namespace has a null prototype and no toString, valueOf or Symbol.toPrimitive: converting
// one to a string or a number, or comparing it loosely with a number, throws a TypeError, after
// both operands of `+` are evaluated.
test('converting a namespace to a primitive throws a TypeError', t => compareModules(t, {
  'lib.ts': "export const label: string = 'lib';\n",
  'entry.ts': `import * as lib from './lib.js';
type NS = typeof lib;
function pick(n: number): NS | number | string | undefined { return n === 0 ? lib : n === 1 ? 2 : n === 2 ? 's' : undefined; }
function attempt(f: () => string): string {
  try { return f(); } catch (e) { return e instanceof TypeError ? '[' + e.name + ': ' + e.message + ']' : '[other]'; }
}
let calls = 0;
function side(): string { calls++; return 'x'; }
export function main(): string {
  const all: NS[] = [lib];
  let out = attempt(() => 'is ' + all[0]!) + attempt(() => \`t\${all[0]!}\`) + attempt(() => String(all[0]!)) + attempt(() => String(lib));
  for (let i = 0; i < 4; i++) {
    const u = pick(i);
    out += attempt(() => 'u' + u) + attempt(() => String(Number(u))) + attempt(() => \`\${u}\`);
  }
  const v: NS | number = [lib, 1][0]!;
  const w: NS | number = [lib, 1][1]!;
  out += attempt(() => String(v == 1)) + attempt(() => String(w == 1)) + attempt(() => String(+v)) + attempt(() => String(w != 2));
  out += attempt(() => all[0]! + side()) + calls;
  return out;
}
`,
}, ['main']));

// A namespace that may be both null and undefined converts to "undefined", "null" or throws.
test('converting a namespace that may be null or undefined', t => compareModules(t, {
  'lib.ts': "export const label: string = 'lib';\n",
  'entry.ts': `import * as lib from './lib.js';
type NS = typeof lib;
function pick(n: number): NS | number | null | undefined { if (n === 0) return lib; if (n === 1) return 2; if (n === 2) return null; return undefined; }
function only(n: number): NS | null | undefined { if (n === 0) return lib; if (n === 2) return null; return undefined; }
function attempt(f: () => string): string {
  try { return f(); } catch (e) { return e instanceof TypeError ? '[' + e.name + ': ' + e.message + ']' : '[other]'; }
}
export function main(): string {
  let out = '';
  for (let i = 0; i < 4; i++) {
    const u = pick(i);
    const o = only(i);
    out += attempt(() => 'u' + u) + attempt(() => String(Number(u))) + attempt(() => \`\${u}\`);
    out += attempt(() => 'o' + o) + attempt(() => String(Number(o))) + attempt(() => \`\${o}|\`);
  }
  return out;
}
`,
}, ['main']));

// Each namespace in a value is written by a generated function from its module's number; with
// a key list or indentation the compact text is read back and written again.
test('JSON.stringify of values holding namespaces', t => compareModules(t, {
  'lib.ts': "export const label: string = 'lib';\nexport let count = 0;\nexport function bump(): void { count++; }\n",
  'other.ts': `export const label: string = 'other';
export let count = 5;
export const list: number[] = [1, 2];
export let maybe: string | undefined;
export function setMaybe(): void { maybe = 'm'; }
export * as inner from './lib.js';
`,
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
type NS = typeof lib | typeof other;
function pick(n: number): NS | number | string { if (n === 0) return lib; if (n === 1) return 2; if (n === 2) return other; return 's'; }
export function main(): string {
  let out = '';
  for (let i = 0; i < 4; i++) {
    const u = pick(i);
    out += JSON.stringify(u) + '|' + JSON.stringify([u, 1]) + '|' + JSON.stringify({ u, k: i }) + '\\n';
  }
  const all: NS[] = [lib, other];
  lib.bump();
  out += JSON.stringify(all) + JSON.stringify(all, null, 2) + JSON.stringify({ all, n: 1 }, ['all', 'label', 'count']);
  other.setMaybe();
  const keys = ['label'];
  out += JSON.stringify(pick(0), keys, '--') + JSON.stringify(pick(1), null, 1) + JSON.stringify([pick(2), pick(3)], null, '\\t');
  const maybe: NS | undefined = [lib, undefined][0];
  return out + JSON.stringify([maybe, other.inner]);
}
`,
}, ['main']));

test('namespaces in unions with Dates, bigints and several classes', t => compareModules(t, {
  'lib.ts': LIB,
  'other.ts': OTHER,
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
type NS = typeof lib | typeof other;
class A { constructor(public n: number) {} }
class B { constructor(public s: string) {} }
function kind(v: NS | A | B | number): string {
  if (typeof v === 'number') return 'num' + v;
  if (v instanceof A) return 'A' + v.n;
  if (v instanceof B) return 'B' + v.s;
  return 'ns:' + v.label + (v === lib) + typeof v;
}
function dated(v: NS | Date | string): string {
  if (v instanceof Date) return 'date' + v.getTime();
  if (typeof v === 'string') return 'str' + v;
  return 'ns' + v.label + typeof v;
}
function big(v: NS | bigint | boolean): string {
  if (typeof v === 'bigint') return 'big' + v + typeof v;
  if (typeof v === 'boolean') return 'bool' + v;
  return 'ns' + v.label;
}
export function main(): string {
  const a = new A(1);
  const xs: Array<NS | A | B | number> = [lib, a, new B('b'), 3, other];
  const ds: Array<NS | Date | string> = [new Date(5), 's', other];
  const bs: Array<NS | bigint | boolean> = [10n, true, lib];
  let out = xs.map(kind).join() + '|' + ds.map(dated).join() + '|' + bs.map(big).join();
  out += '|' + (xs[0] === lib) + (xs[1] === a) + (xs[1] === xs[1]) + (xs[4] === other) + (xs[0] === xs[4]) + (bs[0] === 10n) + (ds[2] === other);
  return out + '|' + xs.filter(x => x).length + typeof xs[2] + typeof bs[0] + typeof ds[0];
}
`,
}, ['main']));

// Entry-point functions take and return namespaces as the generated `Namespace` enum. Each
// call is a JavaScript function given the program and its namespaces (by variant name), and the
// Rust expression (a `String`) that makes the same call; both print the same line.
async function compareEntry(t, modules, calls) {
  const { root, run, write, compile } = workspace(t, 'ts-rust-namespace-');
  mkdirSync(join(root, 'js'));
  write('js/package.json', '{ "type": "module" }');
  for (const [path, text] of Object.entries(modules)) {
    mkdirSync(dirname(join(root, 'js', path)), { recursive: true });
    mkdirSync(dirname(join(root, path)), { recursive: true });
    write(path, text);
    const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
    writeFileSync(join(root, 'js', path.replace(/\.ts$/u, '.js')), js.outputText);
  }
  const load = path => import(pathToFileURL(join(root, 'js', path)).href);
  const program = await load('entry.js');
  const namespaces = {};
  for (const path of Object.keys(modules)) {
    const name = path.replace(/\.ts$/u, '').split(/[^A-Za-z0-9]+/u).map(word => word[0].toUpperCase() + word.slice(1)).join('');
    namespaces[name] = await load(path.replace(/\.ts$/u, '.js'));
  }
  const nameOf = ns => ns === undefined ? 'None' : Object.keys(namespaces).find(name => namespaces[name] === ns);
  const expected = [];
  for (const [js] of calls) {
    try {
      expected.push(js(program, namespaces, nameOf));
    } catch (error) {
      expected.push('throws ' + error);
    }
  }
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'use generated::Namespace;',
    'fn text(units: Vec<u16>) -> String { String::from_utf16_lossy(&units) }',
    'fn name(ns: Option<Namespace>) -> String { ns.map_or(String::from("None"), |ns| format!("{ns:?}")) }',
    'fn main() {',
    ...calls.map(([, rust]) => `    println!("{}", ${rust});`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
}

test('entry-point functions take and return namespaces as the Namespace enum', t => compareEntry(t, {
  'lib.ts': LIB,
  'other.ts': OTHER,
  'util/extra-tools.ts': "export const label: string = 'extra';\nexport const size: number = 3;\n",
  'entry.ts': `import * as lib from './lib.js';
import * as other from './other.js';
import * as extra from './util/extra-tools.js';
type NS = typeof lib | typeof other;
export function describe(m: NS, n: number): string { m.bump(); return m.label + m.count + ':' + m.default(n) + ':' + (m === lib); }
export function pick(n: number): NS { return n === 0 ? lib : other; }
export function maybe(m: NS | undefined, n: number): NS | undefined { return m ?? (n > 0 ? lib : undefined); }
export function optional(n: number, m?: typeof extra): string { return m ? m.label + m.size * n : 'none'; }
export function all(): Array<NS | typeof extra> { return [other, extra, lib]; }
export function checked(m: typeof lib): string { if (m.count > 3) throw new Error('too many: ' + m.count); return m.title; }
`,
}, [
  [(p, ns) => p.describe(ns.Lib, 2), 'text(generated::describe(Namespace::Lib, 2.0))'],
  [(p, ns) => p.describe(ns.Other, 2), 'text(generated::describe(Namespace::Other, 2.0))'],
  [(p, ns, name) => name(p.pick(0)) + name(p.pick(1)), 'name(Some(generated::pick(0.0))) + &name(Some(generated::pick(1.0)))'],
  [(p, ns, name) => name(p.maybe(undefined, 1)) + name(p.maybe(undefined, 0)) + name(p.maybe(ns.Other, 0)),
    'name(generated::maybe(None, 1.0)) + &name(generated::maybe(None, 0.0)) + &name(generated::maybe(Some(Namespace::Other), 0.0))'],
  [(p, ns) => p.optional(2, ns.UtilExtraTools) + p.optional(2), 'text(generated::optional(2.0, Some(Namespace::UtilExtraTools))) + &text(generated::optional(2.0, None))'],
  [(p, ns, name) => p.all().map(name).join(), 'generated::all().iter().map(|ns| format!("{ns:?}")).collect::<Vec<_>>().join(",")'],
  [(p, ns) => p.checked(ns.Lib), 'generated::checked(Namespace::Lib).map_or_else(|error| format!("throws {error}"), text)'],
  [(p, ns) => p.checked(ns.Other), 'generated::checked(Namespace::Other).map_or_else(|error| format!("throws {error}"), text)'],
]));

// A module given where an object of some of its exports is expected is an object of those.
const PARTS = `import type { Layout, Shape } from './types.js';
export const SIZE = 7;
let calls = 0;
export function adapt(size: number, note: (text: string) => void = () => {}): number { calls++; note('n' + size); return size * 10 + calls; }
export function measure(shape: Shape): string { return shape.name + shape.sides.length; }
export function other(): number { return calls; }
export const held: Layout | undefined = undefined;
`;
const PARTS_TYPES = `export interface Shape { name: string; sides: number[] }
export interface Layout { adapt: (size: number, note?: (text: string) => void) => number; SIZE: number; missing?: () => void }
export type Picked = Pick<typeof import('./parts.js'), 'adapt' | 'measure'>;
export type One = Pick<typeof import('./parts.js'), 'measure'>;
`;
test('a module given where an object of some of its exports is expected', t => compareModules(t, {
  'parts.ts': PARTS, 'types.ts': PARTS_TYPES,
  'entry.ts': `import * as parts from './parts.js';
import * as lib from './lib.js';
import type { Layout, One, Picked } from './types.js';
const noted: string[] = [];
class Checker {
  constructor(private readonly layout: Picked, private readonly one?: One) {}
  run(): string { return this.layout.adapt(1) + this.layout.measure({ name: 'sq', sides: [1, 2] }) + (this.one?.measure({ name: 'o', sides: [] }) ?? '-'); }
}
function total(layout: Layout, note: (text: string) => void): string {
  layout.missing?.();
  return layout.adapt(2, note) + ':' + layout.adapt(layout.SIZE) + ('missing' in layout) + ('SIZE' in layout) + Object.hasOwn(layout, 'SIZE') + typeof layout;
}
export async function awaited(): Promise<string> {
  const start = parts.other();
  const text = new Checker(await import('./parts.js')).run() + new Checker(await import('./parts.js'), await import('./parts.js')).run();
  return text.length + ' ' + (parts.other() - start);
}
export async function passed(): Promise<string> {
  const start = parts.other();
  const loaded = await import('./parts.js');
  const all: Layout[] = [loaded, parts, { adapt: size => size, SIZE: 1 }];
  const text = all.map(layout => total(layout, note => { noted.push(note); })).join(' ');
  return text.length + noted.join() + (parts.other() - start);
}
function show(m: { label: string }): string { return m.label; }
function swap(m: { label: string }): string { const old = m.label; m = { label: 'new' }; return old + m.label; }
export function listed(): string { const objs: { label: string }[] = [lib, { label: 'x' }]; return objs.map(item => item.label).join(); }
export function structural(): string { const g = [show][0]!; return show(lib) + show({ label: 'x' }) + g(lib) + swap(lib); }
`, 'lib.ts': LIB,
}, ['awaited', 'passed', 'listed', 'structural']));

test('namespace values and cycles that cannot be compiled exactly fail at conversion', t => {
  const given = (fields, body) => ({ ...lib, 'entry.ts': `import * as lib from './lib.js';
interface M { ${fields} }
class Held { constructor(readonly m: M) {} }
export function main(): string { const { m } = new Held(lib); ${body} }` });
  const lib = { 'lib.ts': LIB };
  const cycle = line => ({
    'entry.ts': "import { A0 } from './a.js';\nexport function main(): string { return String(A0); }\n",
    'a.ts': "import { B } from './b.js';\nexport const A0 = 5;\nexport function helper(): number { return A0 + B; }\nexport class ABase {}\n",
    'b.ts': `import { A0, helper, ABase } from './a.js';\nexport const B = 1;\n${line}\n`,
  });
  return rejectsModules(t, [
    ['the keys of a module given as an object', given('label: string', 'return Object.keys(m).join();'), /needs the property order of M objects/u],
    ['a module given as an object written as JSON', given('label: string', 'return JSON.stringify(m);'), /needs the property order of M objects/u],
    ['a key the type of a module given as an object lacks', given('label: string', "return String('title' in m);"), /may be a module given where a M is expected/u],
    ['an own key the type of a module given as an object lacks', given('label: string', "return String(Object.hasOwn(m, 'title'));"), /may be a module given where a M is expected/u],
    ['the tag of a module given as an object', given('label: string', 'return Object.prototype.toString.call(m);'), /may be a module given where a M is expected/u],
    ['modules given as objects and compared', given('label: string', 'return String(m === new Held(lib).m);'), /its objects are compared/u],
    ['a module given as an object of an export that changes', given('count: number', 'return String(m.count);'), /count is no function or constant of the module/u],
    ['an exported async function returning a namespace', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export async function get(): Promise<typeof lib> { return lib; }` }, /an exported async function cannot take or return a module namespace/u],
    ['an exported function taking an array of namespaces', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function count(all: readonly (typeof lib)[]): number { return all.length; }
export function main(): string { return String(count([lib])); }` }, /an entry-point function parameter can hold a module namespace only as a namespace type or an optional one/u],
    ['an entry function returning a record holding a namespace', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function main(): string { return lib.label; }
export function get(): { m: typeof lib } { return { m: lib }; }` }, /an entry-point function can return a module namespace only as a namespace type/u],
    ['a namespace or a Date converted to a string', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function main(): string { const all: Array<typeof lib | Date> = [lib, new Date(0)]; return 'is ' + all[1]!; }` },
    /converting a union of a module namespace and a class instance, array, Date or bigint to a primitive is unsupported/u],
    ['JSON.stringify of a namespace or a Date', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function main(): string { const all: Array<typeof lib | Date> = [lib, new Date(0)]; return JSON.stringify(all); }` },
    /JSON\.stringify of a module namespace in a union with a class instance, array, Date or bigint is unsupported/u],
    ['a namespace or a record in one value', { ...lib, 'entry.ts': `import * as lib from './lib.js';
function count(all: Array<typeof lib | { n: number }>): number { return all.length; }
export function main(): string { return count([lib, { n: 1 }]) + ''; }` },
    /a module namespace and other values in one union/u],
    ['JSON.stringify of a namespace or a number with a replacer function', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function main(): string { const u: typeof lib | number = [lib, 1][0]!; return JSON.stringify([u], (k, v) => v); }` },
    /JSON\.stringify of a value holding a module namespace with a replacer function is unsupported/u],
    ['a namespace or a class instance converted to a string', { ...lib, 'entry.ts': `import * as lib from './lib.js';
class Box { toString(): string { return 'box'; } }
export function main(): string { const all: Array<typeof lib | Box> = [lib, new Box()]; return 'is ' + all[1]!; }` },
    /converting a union of a module namespace and a class instance, array, Date or bigint to a primitive is unsupported/u],
    ['a plain object where a namespace is expected', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function main(): string {
  const all = [lib];
  const x: typeof lib = { label: 'x', count: 0, bump(): void {}, default: (n: number): number => n, title: 't' };
  return x.label + all.length;
}` }, /expected module, got record/u],
    ['Object.values of a namespace with functions of several signatures and other values', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function main(): string { return String(Object.values(lib).length); }` }, /Object\.values of this module namespace needs exports of a supported common type/u],
    ['Object.values of a namespace with a class export', { 'shapes.ts': 'export class Box {}\nexport const n: number = 1;\n', 'entry.ts': `import * as shapes from './shapes.js';
export function main(): string { return String(Object.values(shapes).length); }` }, /Object\.values of a module namespace with class exports/u],
    ['JSON.stringify with indentation of array index exports a plain object reorders', { 'idx.ts': "const a = 1, b = 2;\nexport { a as '10', b as '9' };\n", 'entry.ts': `import * as idx from './idx.js';
export function main(): string { return JSON.stringify(idx, null, 2); }` }, /array index export 10 and indentation is unsupported/u],
    ['JSON.stringify of a namespace with a replacer function', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export function main(): string { return JSON.stringify(lib, (k, v) => v, 2); }` }, /JSON\.stringify of a module namespace with a replacer function is unsupported/u],
    ['JSON.stringify of a namespace with an indentation that runs code', { ...lib, 'entry.ts': `import * as lib from './lib.js';
function gap(): number { lib.bump(); return 2; }
export function main(): string { return JSON.stringify(lib, null, gap()); }` }, /must be a literal or a name: store it in a local first/u],
    ['a top-level immediate and timer pending at once', {
      'entry.ts': "await new Promise<void>(resolve => { setTimeout(resolve, 5); setImmediate(() => {}); });\nexport function main(): string { return 'x'; }\n",
    }, /a timer and a setImmediate callback pending at once/u],
    ['a top-level interval still running when the modules load', {
      'entry.ts': "await new Promise<void>(resolve => { setInterval(() => {}, 5); resolve(); });\nexport function main(): string { return 'x'; }\n",
    }, /a timer is still pending when the modules finish loading/u],
    ['top-level timers of different tasks in an order that depends on timing', {
      'a.ts': 'await new Promise<void>(resolve => setTimeout(resolve, 5));\nexport const A: number = 1;\n',
      'c.ts': 'await new Promise<void>(resolve => setTimeout(resolve, 3));\nawait new Promise<void>(resolve => setTimeout(resolve, 1));\nexport const C: number = 2;\n',
      'entry.ts': "import { A } from './a.js';\nimport { C } from './c.js';\nexport function main(): string { return String(A + C); }\n",
    }, /a timer set while a longer timer of an earlier task is pending/u],
    ['a top-level immediate set in a timer callback while a later timer of an earlier task is pending', {
      'entry.ts': "await new Promise<void>(resolve => { setTimeout(() => setImmediate(resolve), 1); setTimeout(() => {}, 3); });\nexport function main(): string { return 'x'; }\n",
    }, /a timer and a setImmediate callback pending at once/u],
    ['a top-level timer and an immediate both set in an immediate callback', {
      'entry.ts': "await new Promise<void>(resolve => setImmediate(() => { setTimeout(() => {}, 1); setImmediate(resolve); }));\nexport function main(): string { return 'x'; }\n",
    }, /a timer and a setImmediate callback pending at once/u],
    ['a top-level timer still pending when the modules load', {
      'entry.ts': "await new Promise<void>(resolve => { setTimeout(() => {}, 5); resolve(); });\nexport function main(): string { return 'x'; }\n",
    }, /a timer is still pending when the modules finish loading/u],
    ['a runtime key selecting exports of different types', { ...lib, 'entry.ts': `import * as lib from './lib.js';
export async function main(path: './lib.js', key: 'label' | 'count'): Promise<string> { const m = await import(path); return String(m[key]); }` },
    /must have matching types/u],
    ['a cycle reading a binding evaluated later', cycle('export const X = A0 + 1;'), /may not be initialized yet \(a TDZ ReferenceError/u],
    ['a cycle calling a function that reads a binding evaluated later', cycle('export const Y = helper();'), /reads A0 from a\.ts/u],
    ['a cycle extending a class evaluated later', cycle('export class C extends ABase {}'), /reads ABase from a\.ts/u],
  ]);
});
