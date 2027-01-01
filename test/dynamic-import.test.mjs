import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { compareAwaited, rejects, success, workspace } from './support/compare.mjs';

// `import('...')` settles when Node.js 24 settles it: 8 jobs after the call for a module the
// program already loaded, `11 + 2 * height` for a module's first load. Each trace interleaves a
// counter of promise jobs with what the imports give, so any other count shows. The expected
// traces are Node 24's; on Node 24 the test also runs the program as ES modules to check them.
const LOG = `class Log { text = ''; put(entry: string): void { this.text += entry + ' '; } }
function ticks(log: Log, steps: number): Promise<void> {
  let chain = Promise.resolve();
  for (let i = 1; i <= steps; i++) { const k = i; chain = chain.then(() => { log.put('' + k); }); }
  return chain;
}
`;

const ENTRY = LOG + `import { LOADED } from './loaded.js';
export const K = 7;
async function deep(log: Log): Promise<void> { const { T } = await import('./t.js'); log.put('T' + T); }
async function diamond(log: Log): Promise<void> { const { T2, double: twice } = await import('./t2.js'); log.put('T2' + T2 + twice(2)); }
async function cycle(log: Log): Promise<void> { const c = await import('./cy1.js'); log.put('C' + c.C1 + c.c1()); }
async function loaded(log: Log): Promise<void> { log.put('L' + (await import('./loaded.js')).LOADED); }
async function self(log: Log): Promise<void> { const e = await import('./entry.js'); log.put('E' + e.K); }
async function loadP(log: Log, label: string): Promise<void> { const { P } = await import('./p.js'); log.put(label + P); }
async function counter(log: Log): Promise<void> {
  const c = await import('./counter.js');
  c.bump();
  log.put('n' + c.count);
}
export async function first(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 30);
  const a = deep(log);
  const b = diamond(log);
  const c = cycle(log);
  const d = loaded(log);
  const e = self(log);
  await a; await b; await c; await d; await e;
  await chain;
  return log.text + LOADED;
}
export async function joined(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 40);
  const a = loadP(log, 'P');
  await Promise.resolve();
  await Promise.resolve();
  const b = loadP(log, 'P2');
  await a;
  const c = loadP(log, 'P3');
  await b; await c;
  await chain;
  return log.text;
}
export async function again(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 30);
  await deep(log);
  log.put('|');
  await cycle(log);
  await import('./t2.js');
  log.put('t2');
  await counter(log);
  await counter(log);
  await chain;
  return log.text;
}
`;

const MODULES = {
  'loaded.ts': "export const LOADED = 'yes';\n",
  'z.ts': 'export const Z = 1;\n',
  'y.ts': "import { Z } from './z.js';\nexport const Y = Z + 1;\n",
  'x.ts': "import { Y } from './y.js';\nexport const X = Y + 1;\n",
  // The loader walks t → x → y → z depth first: height 3, though y is also imported directly.
  't.ts': "import { X } from './x.js';\nimport { Y } from './y.js';\nexport const T = X + Y;\n",
  'z2.ts': 'export const Z2 = 1;\n',
  'y2.ts': "import { Z2 } from './z2.js';\nexport const Y2 = Z2 + 1;\n",
  'x2.ts': "import { Y2 } from './y2.js';\nexport const X2 = Y2 + 1;\n",
  // The same graph with the imports the other way round: height 2.
  't2.ts': "import { Y2 } from './y2.js';\nimport { X2 } from './x2.js';\nimport type { Shape } from './shape.js';\n"
    + 'export const T2 = X2 + Y2;\nexport default function double(n: number): number { return n * 2; }\n'
    + 'export { double };\nexport function area(s: Shape): number { return s.w * s.h; }\n',
  'shape.ts': "import { Z } from './z.js';\nexport interface Shape { w: number; h: number }\nexport const UNIT = Z;\n",
  'cy1.ts': "import { c2 } from './cy2.js';\nexport const C1 = 5;\nexport function c1(): number { return c2(); }\n",
  'cy2.ts': "import { c1 } from './cy1.js';\nexport function c2(): number { return 1; }\nexport function c3(): number { return c1(); }\n",
  'p.ts': "import { LOADED } from './loaded.js';\nexport const P = LOADED + '!';\n",
  'counter.ts': 'export let count = 0;\nexport function bump(): void { count++; }\n',
};

const EXPECTED = [
  'first: 1 2 3 4 5 6 7 8 Lyes E7 9 10 11 12 13 C51 14 15 T254 16 17 T5 18 19 20 21 22 23 24 25 26 27 28 29 30 yes',
  'joined: 1 2 3 4 5 6 7 8 9 10 11 12 13 Pyes! P2yes! 14 15 16 17 18 19 20 21 22 P3yes! 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40',
  'again: 1 2 3 4 5 6 7 8 T5 9 | 10 11 12 13 14 15 16 17 C51 18 19 20 21 22 23 24 25 26 t2 27 28 29 30 n1 n2',
];

// Runs `names` of the program (entry.ts and `modules`) as ES modules on Node 24, when this is
// Node 24, and compiled; both must give `expected`. `nodeNext` compiles under NodeNext (for .cts).
// (Without `expected`, what Node.js gives: its timing is that of version 24.)
async function traces(t, entry, modules, names, expected, nodeNext = false) {
  if (!expected && process.versions.node.split('.')[0] !== '24') return t.skip('times import() as Node.js 24 does');
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', entry);
  for (const [path, text] of Object.entries(modules)) write(path, text);
  const options = nodeNext ? { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext }
    : { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  if (nodeNext) {
    write('package.json', '{"type":"module"}');
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext' },
    include: ['*.ts', '*.cts'] }));
  }
  if (process.versions.node.split('.')[0] === '24') {
    // The program as ES modules, the JavaScript TypeScript emits for it.
    const out = join(root, 'esm');
    mkdirSync(out);
    writeFileSync(join(out, 'package.json'), '{"type":"module"}');
    const files = ['entry.ts', ...Object.keys(modules)].map(file => join(root, file));
    ts.createProgram(files, { target: ts.ScriptTarget.ES2022, ...options, strict: true, outDir: out }).emit();
    const program = await import(pathToFileURL(join(out, 'entry.js')).href);
    const actual = [];
    for (const name of names) actual.push(`${name}: ${(await program[name]()).trimEnd()}`);
    expected ??= actual;
    assert.deepEqual(actual, expected);
  }
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    ...names.map(name => `    println!("${name}: {}", String::from_utf16_lossy(&generated::${name}().unwrap()).trim_end());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
}

test('import() settles when Node 24 settles it', t => traces(t, ENTRY, MODULES, ['first', 'joined', 'again'], EXPECTED));

test('finite import retains the concrete functions called through its namespace', t => traces(t, `
type Path = './left.js' | './right.js';
function pick(right: boolean): Path { return right ? './right.js' : './left.js'; }
async function read(right: boolean, shift: number): Promise<string> {
  const pending = import(pick(right));
  const selected = await pending;
  return selected.VALUE + ':' + selected.readValue(shift);
}
export async function run(): Promise<string> {
  return (await read(false, 3)) + '/' + (await read(true, 4));
}
`, {
  'left.ts': 'export const VALUE = 42; export function readValue(n: number): number { return VALUE + n; }',
  'right.ts': 'export const VALUE = 77; export function readValue(n: number): number { return VALUE + n * 2; }',
}, ['run'], ['run: 42:45/77:85']));

test('immutable copies retain the functions of the selected import namespace', t => traces(t, `
type Path = './left.js' | './right.js';
function pick(right: boolean): Path { return right ? './right.js' : './left.js'; }
async function read(right: boolean, shift: number): Promise<string> {
  const pending = import(pick(right));
  const selected = await pending;
  const alias = selected;
  const copied = (alias);
  return copied.VALUE + ':' + copied.readValue(shift);
}
export async function run(): Promise<string> {
  return (await read(false, 3)) + '/' + (await read(true, 4));
}
`, {
  'left.ts': 'export const VALUE = 42; export function readValue(n: number): number { return VALUE + n; }',
  'right.ts': 'export const VALUE = 77; export function readValue(n: number): number { return VALUE + n * 2; }',
}, ['run'], ['run: 42:45/77:85']));

test('finite import paths evaluate once and retain the selected live namespace', t => traces(t, LOG + `
import * as loaded from './loaded.js';
type Path = './loaded.js' | './lazy.js' | './other.js';
function pick(path: Path, log: Log): Path { log.put('pick'); return path; }
async function use(path: Path, log: Log): Promise<void> {
  const pending = import(pick(path, log));
  const m = await pending;
  m.bump();
  const again = await pending;
  log.put(m.label + m.count + '/' + (m === again) + '/' + (m === loaded));
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 30);
  const a = use('./lazy.js', log);
  const b = use('./loaded.js', log);
  const c = use('./lazy.js', log);
  await a; await b; await c;
  await use('./lazy.js', log);
  await clock;
  return log.text;
}
async function fail(path: Path, log: Log): Promise<void> {
  const p = import(path);
  try {
    const m = await p.finally(() => { log.put('cleanup'); throw new Error('lost'); });
    log.put('wrong' + m.label);
  } catch (e) { log.put(String(e)); }
  await p.then(m => { log.put('retry' + m.label + m.count); });
  log.put('read' + (await import(path)).count);
}
export async function errors(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 27);
  await fail('./other.js', log);
  await clock;
  return log.text;
}
`, {
  'loaded.ts': "export const label = 'L'; export let count = 0; export function bump(): void { count++; }",
  'lazy.ts': "export const label = 'A'; export let count = 1; export function bump(): void { count++; }",
  'other.ts': "export const label = 'B'; export let count = 9; export function bump(): void { count++; }",
}, ['run', 'errors'], [
  'run: pick pick pick 1 2 3 4 5 6 7 8 9 L1/true/true 10 11 12 A3/true/false A3/true/false 13 14 15 pick 16 17 18 19 20 21 22 23 24 A4/true/false 25 26 27 28 29 30',
  'errors: 1 2 3 4 5 6 7 8 9 10 11 cleanup 12 Error: lost 13 retryB9 14 15 16 17 18 19 20 21 22 read9 23 24 25 26 27',
]));

test('selected namespace aliases stay live while defaults and destructured exports run in order', t => traces(t, LOG + `
type Path = './one.js' | './two.js';
function fallback(log: Log, fail: boolean): number {
  log.put('fallback');
  if (fail) throw new Error('missing');
  return 17;
}
async function use(path: Path, log: Log): Promise<void> {
  const pending = import(path);
  const ns = await pending;
  const alias = ns;
  const another = (alias);
  const { count: before, extra = another.bump(), count: after } = alias;
  const { default: label, bump, count: snapshot } = await pending;
  bump();
  log.put(label + before + '/' + extra + '/' + after + '/' + snapshot + '/' + another.count);
  const group = await Promise.all([pending, import(path)]);
  const first = group[0];
  const { count: old } = group[1];
  first.bump();
  log.put('same' + (first === another) + '/' + (ns === group[1]) + '/' + old + '/' + alias.count);
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 29);
  await use('./two.js', log);
  await use('./one.js', log);
  await clock;
  return log.text;
}
async function missing(path: Path, log: Log): Promise<number> {
  const { extra = fallback(log, true), absent = fallback(log, false) } = await import(path);
  log.put('absent' + absent);
  return extra;
}
export async function errors(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 22);
  try { await missing('./two.js', log); } catch (error) { log.put(String(error)); }
  log.put('extra' + await missing('./one.js', log));
  await clock;
  return log.text;
}
`, {
  'one.ts': "export default 'A'; export const extra = 0; export let count = 10; export function bump(): number { count++; return 7; }",
  'two.ts': "export default 'B'; export let count = 20; export function bump(): number { count++; return 7; }",
}, ['run', 'errors'], [
  'run: 1 2 3 4 5 6 7 8 9 10 11 12 B20/7/21/21/22 13 14 15 16 17 18 19 20 21 sametrue/true/22/23 22 23 24 25 26 27 28 29 A10/0/10/10/11 sametrue/true/11/12',
  'errors: 1 2 3 4 5 6 7 8 fallback 9 Error: missing 10 11 12 13 14 15 16 17 fallback absent17 18 extra0 19 20 21 22',
]));

test('constant namespace access preserves calls, nested imports and live exports', t => traces(t, `
import * as local from './a.js';
const COUNT = 'count';
const BUMP = 'bump';
async function read(path: './a.js' | './b.js'): Promise<string> {
  const key = COUNT;
  const method = BUMP;
  const chosen = await import(path);
  const before = chosen[key];
  const n = chosen[method](2);
  const now = (await import(path))[key];
  return before + '/' + n + '/' + now;
}
export async function run(): Promise<string> {
  const name = 'load';
  const bridge = await import('./bridge.js');
  const label = await bridge[name]();
  const n = (await import('./a.js'))[BUMP](1);
  const first = await read('./a.js');
  const second = await read('./b.js');
  return label + '/' + n + ' ' + first + ' ' + second + ' ' + local[COUNT];
}
`, {
  'a.ts': 'export let count = 10; export function bump(n: number): number { count += n; return count; }',
  'b.ts': 'export let count = 20; export function bump(n: number): number { count += n * 2; return count; }',
  'bridge.ts': "export async function load(): Promise<string> { const m = await import('./value.js'); return m.label; }",
  'value.ts': "export const label = 'linked';",
}, ['run'], ['run: linked/11 11/13/13 20/24/24 13']));

test('computed namespace bindings use constant export keys and preserve snapshot order', t => traces(t, `
import * as first from './one.js';
const COUNT = 'count';
async function read(path: './one.js' | './two.js'): Promise<string> {
  const key = COUNT;
  const ns = await import(path);
  const { [key]: before, ['extra']: amount = ns.bump(), [COUNT]: after } = ns;
  const { ['default']: label, [key]: copy } = await import(path);
  ns.bump();
  return label + before + '/' + amount + '/' + after + '/' + copy + '/' + ns.count;
}
export async function run(): Promise<string> {
  const { [COUNT]: old } = first;
  const { ['bump']: advance, [COUNT]: snapshot } = await import('./one.js');
  advance();
  return old + '/' + snapshot + '/' + first.count + ' ' + await read('./one.js') + ' ' + await read('./two.js');
}
`, {
  'one.ts': "export default 'A'; export let count = 10; export const extra = 0; export function bump(): number { count++; return 7; }",
  'two.ts': "export default 'B'; export let count = 20; export function bump(): number { count++; return 7; }",
}, ['run'], ['run: 10/10/11 A11/0/11/11/12 B20/7/21/21/22']));

test('computed namespace aliases retain functions that load a second module', t => traces(t, `
const KEY = 'read';
async function select(path: './a.js' | './b.js'): Promise<string> {
  const ns = await import(path);
  const copied = ns;
  return await copied[KEY]();
}
export async function run(): Promise<string> {
  const { [KEY]: read } = await import('./bridge.js');
  return await read() + await select('./b.js') + await select('./a.js');
}
`, {
  'bridge.ts': "export async function read(): Promise<string> { return (await import('./value.js')).label; }",
  'a.ts': "export async function read(): Promise<string> { return 'a' + (await import('./value.js')).label; }",
  'b.ts': "export async function read(): Promise<string> { return 'b' + (await import('./value.js')).label; }",
  'value.ts': "export const label = 'X';",
}, ['run'], ['run: XbXaX']));

test('selected namespace defaults await only undefined exports', t => traces(t, LOG + `
async function fallback(log: Log): Promise<number> {
  log.put('begin');
  await 0;
  log.put('end');
  return 42;
}
async function read(path: './one.js' | './two.js', log: Log): Promise<number> {
  const { value = await fallback(log) } = await import(path);
  return value;
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 18);
  const a = read('./one.js', log);
  const b = read('./two.js', log);
  log.put('b' + await b);
  log.put('a' + await a);
  await clock;
  return log.text;
}
`, {
  'one.ts': 'export let value: number | undefined = undefined;',
  'two.ts': 'export let value: number | undefined = 0;',
}, ['run'], ['run: 1 2 3 4 5 6 7 8 9 10 11 begin 12 end b0 13 14 a42 15 16 17 18']));

test('finite import paths retain the original choice through mutations and throws', t => traces(t, LOG + `
type Path = './one.js' | './two.js';
async function label(path: Path): Promise<string> {
  const selected = await import(path);
  return selected.name;
}
function bad(log: Log): Path { log.put('choose'); throw new Error('path'); }
async function read(path: Path, log: Log): Promise<void> {
  let mutable = path;
  const request = import(mutable);
  mutable = './two.js';
  const other = import(mutable);
  try {
    const invalid = import(bad(log));
    log.put('unexpected');
    await invalid;
  } catch (error) { log.put(String(error)); }
  const a = await request;
  const b = await other;
  log.put(a.name + b.name + '/' + (a !== b));
  try { await request.then(m => { log.put(m.name); throw new Error('handler'); }); }
  catch (error) { log.put(String(error)); }
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 17);
  await read('./one.js', log);
  await clock;
  log.put(await label('./two.js'));
  return log.text;
}
`, {
  'one.ts': "export const name = 'first';",
  'two.ts': "export const name = 'second';",
}, ['run'], ['run: choose Error: path 1 2 3 4 5 6 7 8 9 10 11 12 firstsecond/true 13 first 14 Error: handler 15 16 17 second']));

// A CommonJS module is one module of the ES module graph (its requires are not): 11 jobs for
// its first import, 8 after. Its namespace's `default` is its module.exports.
test('import() of CommonJS settles when Node 24 settles it', t => traces(t, LOG + `
async function zip(log: Log, label: string): Promise<void> { const { default: z } = await import('./zip.cjs'); log.put(label + z(3)); }
export async function run(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 30);
  const a = zip(log, 'a');
  const b = zip(log, 'b');
  await a; await b;
  const { default: c } = await import('./zip.cjs');
  log.put('c' + c(4));
  await import('./zip.cjs');
  log.put('d');
  await chain;
  return log.text;
}
`, {
  'zip.cts': "import helper = require('./helper.cjs');\nfunction zip(n: number): number { return helper(n) * 10; }\nexport = zip;\n",
  'helper.cts': 'function helper(n: number): number { return n + 1; }\nexport = helper;\n',
}, ['run'], ['run: 1 2 3 4 5 6 7 8 9 10 11 a40 b40 12 13 14 15 16 17 18 19 20 21 c50 22 23 24 25 26 27 28 29 d 30'], true));

// `const name = await value;` at the top level: module data, computed at compile time by loading
// the modules as Node does (a module after the async modules it imports).
test('top-level await computes module data as Node does', t => traces(t, `import { TABLE, SCALE } from './table.js';
async function compute(n: number): Promise<number> { await 0; return n * 3; }
export const BASE = await compute(5);
const WORDS: string[] = await words();
async function words(): Promise<string[]> { const w = ['a', 'b']; await 0; w.push('c' + SCALE); return w; }
export async function run(): Promise<string> {
  return BASE + ' ' + WORDS.join(',') + ' ' + TABLE.join(',') + ' ' + SCALE;
}
`, {
  'table.ts': 'async function build(): Promise<number[]> { const t: number[] = []; for (let i = 0; i < 4; i++) { await i; t.push(i * i); } return t; }\n'
    + 'export const TABLE: readonly number[] = await build();\nexport const SCALE = TABLE.length * 2;\n',
}, ['run'], ['run: 15 a,b,c8 0,1,4,9 8']));

test('namespace callbacks, direct calls and mutable snapshots preserve import order', t => traces(t, LOG + `
import './counter.js';
export async function run(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 12);
  const pending = import('./counter.js');
  const first = pending.then(m => { m.bump(); log.put('count' + m.count); return m.count; });
  const { count: before, bump } = await pending;
  bump();
  const fn = (await pending).add;
  const result = (await pending)['add'](await first) + fn(0);
  const current = await import('./counter.js').then(async m => m.count);
  await chain;
  const m = await pending;
  return log.text + before + ':' + result + ':' + current + ':' + (await pending)['count'] + ':' + m.count;
}
`, {
  'counter.ts': 'export let count = 0; export function bump(): void { count++; } export function add(n: number): number { return count + n; }',
}, ['run'], ['run: 1 2 3 4 5 6 7 8 count1 9 10 11 12 1:5:2:2:2']));

test('Promise.all starts imports concurrently and binds each live namespace in input order', t => traces(t, LOG + `
export async function run(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 15);
  const pending = import('./counter.js');
  const [a, b, again] = await Promise.all([pending, import('./other.js'), pending]);
  a.bump();
  log.put(b.then + again.count + (a === again));
  await chain;
  return log.text;
}
`, {
  'counter.ts': 'export let count = 0; export function bump(): void { count++; }',
  'other.ts': "export const then = 'B';",
}, ['run'], ['run: 1 2 3 4 5 6 7 8 9 10 11 12 B1true 13 14 15']));

test('import promise aliases and finally chains keep namespace identity and job order', t => traces(t, LOG + `
import * as live from './counter.js';
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 17);
  const pending = import('./counter.js');
  const alias = pending;
  const same = Promise.resolve(alias);
  const next = same.finally(async () => {
    log.put('cleanup');
    live.bump();
    await 0;
    log.put('end');
  });
  log.put('identity' + (same === pending) + '/' + (next === pending));
  const viewed = next.then(m => { m.bump(); log.put('view' + m.count); });
  const before = await pending;
  log.put('before' + before.count);
  const current = await next.then();
  log.put('same' + (current === before) + '/' + (current === live));
  const copied = await pending.then(m => m).catch(e => { throw e; });
  log.put('copy' + (copied === current));
  await viewed;
  await clock;
  return log.text;
}
export async function errors(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 16);
  const pending = import('./counter.js');
  const failed = pending.finally(() => { log.put('cleanup'); throw new Error('lost'); });
  try {
    const m = await failed.catch(e => { log.put('rethrow'); throw e; });
    log.put('wrong' + m.count);
  }
  catch (e) { log.put(String(e)); }
  const ok = await pending;
  log.put('retry' + ok.count);
  try {
    const n = await pending.finally(() => Promise.reject('later'));
    log.put('wrong' + n.count);
  } catch (e) { log.put(String(e)); }
  await clock;
  return log.text;
}
`, {
  'counter.ts': 'export let count = 0; export function bump(): void { count++; }',
}, ['run', 'errors'], [
  'run: identitytrue/false 1 2 3 4 5 6 7 8 cleanup before1 9 end 10 11 12 view2 13 sametrue/true 14 15 16 copytrue 17',
  'errors: 1 2 3 4 5 6 7 8 cleanup 9 rethrow 10 Error: lost 11 retry2 12 13 14 15 later 16',
]));

test('typed import aliases preserve the actual namespace, exports and live state', t => traces(t, `
import * as a from './a.js';
import * as b from './b.js';
export async function run(): Promise<string> {
  const p = import('./a.js');
  const q: Promise<typeof b> = p;
  const m = await q;
  const n: typeof b = await p;
  const alias: typeof b = a;
  const same = Promise.resolve<typeof b>(p);
  const [first, num, last]: [typeof b, number, typeof a] = await Promise.all([q, 3, import('./b.js')]);
  const { x: before } = m;
  const fromCallback = await q.then(view => view.x);
  const fromTyped = await p.then((view: typeof b) => view.child.label);
  const child: typeof b.child = m.child;
  const direct = (await same).x;
  const { x: snapshot } = await q;
  m.bump();
  return [String(m === a), String(m === b), String(n === a), String(first === a), String(last === b),
    String(q === p), String(same === p), String(before), String(fromCallback), String(direct), String(snapshot),
    String(m.x), String(alias.x), String(n['x']), String(first.x), String(last.x), String(num), String(b.x),
    fromTyped, String(child === a.child), String(child === b.child), child.label, m.child.label].join('/');
}
`, {
  'a.ts': "export let x = 1; export function bump(): void { x++; } export * as child from './child-a.js';",
  'b.ts': "export let x = 7; export function bump(): void { x += 5; } export * as child from './child-b.js';",
  'child-a.ts': "export const label: string = 'A';",
  'child-b.ts': "export const label: string = 'B';",
}, ['run'], ['run: true/false/true/true/true/true/true/1/1/1/1/2/2/2/2/7/3/7/A/true/false/A/A']));

test('mixed import groups await values and promises in order and keep live namespaces', t => traces(t, LOG + `
async function work(log: Log): Promise<number> {
  log.put('start');
  await 0;
  log.put('end');
  return 4;
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 18);
  const pending = import('./counter.js');
  const [a, n, b, text, again, x] = await Promise.all([
    pending, work(log), import('./other.js'), Promise.resolve('ok'), pending, 3
  ]);
  a.bump();
  log.put('result' + n + b.name + text + again.count + '/' + x + '/' + (a === again));
  await clock;
  return log.text;
}
export async function errors(): Promise<string> {
  const log = new Log();
  const pending = import('./counter.js');
  const clock = ticks(log, 14);
  try {
    const [m, n] = await Promise.all([pending, Promise.reject<number>('early')]);
    log.put('wrong' + m.count + n);
  } catch (e) { log.put(String(e)); }
  const after = await pending;
  log.put('after' + after.count);
  await clock;
  return log.text;
}
`, {
  'counter.ts': 'export let count = 0; export function bump(): void { count++; }',
  'other.ts': "export const name = 'B';",
}, ['run', 'errors'], [
  'run: start 1 end 2 3 4 5 6 7 8 9 10 11 12 result4Bok1/3/true 13 14 15 16 17 18',
  'errors: 1 2 early 3 4 5 6 7 after1 8 9 10 11 12 13 14',
]));

test('import groups take exports of a module by name', t => traces(t, LOG + `
import * as live from './counter.js';
function next(): number { live.bump(); return live.count * 10; }
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 16);
  const [{ label, twice: double }, other, n] = await Promise.all([import('./names.js'), import('./other.js'), 3]);
  log.put(label + double(n) + other.name);
  await clock;
  return log.text;
}
export async function held(): Promise<string> {
  const absent: number | undefined = live.count > 100 ? 1 : undefined;
  const [{ count, bump }, first = next(), { count: later }] = await Promise.all([import('./counter.js'), Promise.resolve(absent), import('./counter.js')]);
  bump();
  return [count, first, later, live.count].join('/');
}
export async function chained(): Promise<string> {
  return Promise.all([import('./names.js'), import('./other.js')]).then(([{ twice, Box }, { name: called }]) => called + twice(4) + new Box('b').text);
}
`, {
  'names.ts': "export const label = 'L'; export function twice(n: number): number { return n * 2; } export class Box { constructor(readonly text: string) {} }",
  'other.ts': "export const name = 'B';",
  'counter.ts': 'export let count = 0; export function bump(): void { count++; }',
}, ['run', 'held', 'chained'], [
  'run: 1 2 3 4 5 6 7 8 9 10 11 12 L6B 13 14 15 16',
  'held: 0/10/1/2',
  'chained: B8b',
]));

test('literal spreads in import groups preserve order, holes and namespace positions', t => traces(t, LOG + `
type Path = './a.js' | './b.js';
function mark(log: Log, n: number): number { log.put('start' + n); return n; }
async function load(path: Path, log: Log): Promise<void> {
  const pending = import('./a.js');
  const group = Promise.all(([
    ...([mark(log, 1), ...[pending, , import(path)] as const] as const),
    ...[], Promise.resolve(mark(log, 2)), ...[import('./b.js'), pending] as const
  ] as const));
  const result = group.then(([n, a, hole = 8, chosen, k, b, again]): number => {
    chosen.bump();
    log.put('same' + (a === again) + '/' + (chosen === b) + '/' + hole);
    return n + k + b.count;
  });
  const values = await group;
  log.put('index' + values[1].count + '/' + values[3].count + '/' + values[5].count);
  log.put('result' + await result);
  const [m, n] = await Promise.all([import('./a.js'), ...[2]]);
  log.put('direct' + (m.count + n!));
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 15);
  await load('./b.js', log);
  await clock;
  return log.text;
}
`, {
  'a.ts': 'export let count = 10; export function bump(): void { count++; }',
  'b.ts': 'export let count = 20; export function bump(): void { count++; }',
}, ['run'], [
  'run: start1 start2 1 2 3 4 5 6 7 8 9 10 11 12 sametrue/true/8 index10/21/21 13 result24 14 15 direct12',
]));

test('stored import groups keep live namespaces through reactions, cleanup and repeated awaits', t => traces(t, LOG + `
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 21);
  const pending = import('./counter.js');
  const group = Promise.all([pending, Promise.resolve(7), import('./other.js'), pending]);
  const alias = Promise.resolve(group);
  log.put('same' + (group === alias));
  const chain = alias.then(x => x).finally(() => log.put('cleanup'));
  const result = group.then(([a, n, b, again]) => {
    a.bump();
    log.put('handler' + n + b.label + again.count + '/' + (again === a));
    return n + a.count;
  });
  const [a, n, b, same] = await group;
  log.put('first' + n + b.label + same.count);
  a.bump();
  const [later, , , repeated] = await chain;
  log.put('later' + repeated.count + '/' + (later === a));
  const [last] = await alias;
  log.put('last' + last.count);
  log.put('result' + await result);
  await clock;
  return log.text;
}
export async function errors(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 16);
  const pending = import('./counter.js');
  const group = Promise.all([pending, Promise.reject<number>('early')]);
  const propagated = group.catch(e => { log.put('catch' + String(e)); throw e; });
  const recovered = group.then(([a, n]) => a.count + n, e => { log.put('recover' + String(e)); return 5; });
  try {
    const [a] = await propagated;
    log.put('unexpected' + a.count);
  } catch (e) { log.put('failed' + String(e)); }
  log.put('result' + await recovered);
  const after = await pending;
  log.put('after' + after.count);
  await clock;
  return log.text;
}
`, {
  'counter.ts': 'export let count = 0; export function bump(): void { count++; }',
  'other.ts': "export const label = 'B';",
}, ['run', 'errors'], [
  'run: sametrue 1 2 3 4 5 6 7 8 9 10 11 12 handler7B1/true first7B1 13 cleanup 14 15 16 later2/true 17 last2 18 result8 19 20 21',
  'errors: 1 2 catchearly recoverearly 3 failedearly 4 result5 5 6 7 8 after2 9 10 11 12 13 14 15 16',
]));

test('selected import groups preserve positions, pending loads and rejection order', t => traces(t, LOG + `
type Path = './first.js' | './second.js';
function choose(path: Path, log: Log): Path { log.put(path); return path; }
async function load(left: Path, right: Path, log: Log): Promise<void> {
  const pending = import(choose(left, log));
  const group = Promise.all([pending, 4, import(choose(right, log)), pending, import('./first.js')]);
  const handler = group.then(([a, n, b, again, fixed]): number => {
    a.bump();
    log.put('handler' + again.count + '/' + (a === again) + '/' + (b === fixed));
    return b.count + n;
  }).then(n => { log.put('immediate' + n); return n; });
  const values = await group;
  values[2].bump();
  log.put('index' + values[0].count + '/' + values[2].count + '/' + (values[0] === values[4]));
  const [first, , second] = values;
  const [copy] = await group;
  log.put('again' + first.count + '/' + second.count + '/' + (copy === values[3]));
  log.put('result' + await handler);
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 31);
  await load('./second.js', './first.js', log);
  await load('./first.js', './second.js', log);
  await clock;
  return log.text;
}
async function fail(path: Path, log: Log): Promise<void> {
  const pending = import(path);
  const group = Promise.all([pending, Promise.reject<number>('early')]);
  const recovery = group.then(values => { log.put('wrong' + values[0].count); return 0; },
    e => { log.put('recover' + String(e)); return 7; });
  try { await group; } catch (e) { log.put('caught' + String(e)); }
  log.put('result' + await recovery);
  const retry = Promise.all([pending, import(path)]);
  await retry.then(values => log.put('late' + values[1].count + '/' + (values[0] === values[1])));
}
export async function errors(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 16);
  await fail('./second.js', log);
  await clock;
  return log.text;
}
`, {
  'first.ts': 'export let count = 10; export function bump(): void { count++; }',
  'second.ts': 'export let count = 20; export function bump(): void { count++; }',
}, ['run', 'errors'], [
  'run: ./second.js ./first.js 1 2 3 4 5 6 7 8 9 10 11 12 handler21/true/true index21/11/false 13 immediate14 again21/11/true 14 result14 15 ./first.js ./second.js 16 17 18 19 20 21 22 23 24 handler12/true/false index12/22/true 25 immediate25 again12/22/true 26 result25 27 28 29 30 31',
  'errors: 1 2 recoverearly caughtearly 3 result7 4 5 6 7 8 9 10 11 12 late22/true 13 14 15 16',
]));

test('named import group results support indexed namespace reads and async handlers', t => traces(t, LOG + `
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 18);
  const group = Promise.all([import('./counter.js'), 4]);
  const callback = group.then(async values => {
    log.put('begin' + values[0].count);
    await 0;
    values[0].bump();
    log.put('end' + values[0].count);
    return values[1] + values[0].count;
  });
  const data = await group;
  const [ns, n] = data;
  ns.bump();
  log.put('read' + data[0].count + '/' + (data[0] === ns) + '/' + n);
  log.put('answer' + await callback);
  const only = Promise.all([import('./counter.js')]);
  const same = await only.then(([m]) => m === ns);
  log.put('same' + same);
  await clock;
  return log.text;
}
`, {
  'counter.ts': 'export let count = 0; export function bump(): void { count++; }',
}, ['run'], [
  'run: 1 2 3 4 5 6 7 8 9 10 11 12 begin0 read1/true/4 13 end2 14 15 answer6 16 17 18 sametrue',
]));

test('import group result aliases keep constant keys and length through callbacks', t => traces(t, `
async function read(path: './a.js' | './b.js'): Promise<string> {
  const selected = 0;
  const fixed = ('2' as const);
  const group = Promise.all([import(path), 4, import('./a.js')]);
  const reaction = group.then(values => {
    const alias = values;
    const index = selected;
    alias[index].bump();
    return alias.length + '/' + alias[fixed].count + '/' + (alias[index] === alias[fixed]);
  });
  const values = await group;
  const copy = (values);
  const ordinary = 1;
  const [m] = copy;
  return await reaction + '/' + copy['length'] + '/' + copy[ordinary] + '/' + copy[selected].count + '/' + (copy['0'] === m);
}
export async function run(): Promise<string> {
  return await read('./b.js') + ' ' + await read('./a.js');
}
`, {
  'a.ts': 'export let count = 10; export function bump(): void { count++; }',
  'b.ts': 'export let count = 20; export function bump(): void { count++; }',
}, ['run'], ['run: 3/10/false/3/4/21/true 3/11/true/3/4/11/true']));

test('stored import groups evaluate defaults for undefined tuple slots on each binding', t => traces(t, LOG + `
function choose(log: Log, label: string): number | undefined {
  log.put(label);
  return 7;
}
function skipped(log: Log): number { log.put('unexpected'); return 9; }
export async function run(): Promise<string> {
  const log = new Log();
  const group = Promise.all([import('./m.js'), undefined, 4]);
  const [m, n = 7] = await group;
  log.put('literal' + (m.N + n));
  const [again, a = choose(log, 'await'), b = skipped(log)] = await group;
  log.put('repeat' + (again.N + (a ?? 0) + b));
  const answer = await group.then(([ns, x = choose(log, 'then')]) => ns.N + (x ?? 0));
  log.put('answer' + answer);
  return log.text;
}
`, { 'm.ts': 'export const N = 1;' }, ['run'], [
  'run: literal8 await repeat12 then answer8',
]));

test('a literal second hop links through a called dynamic namespace export', t => traces(t, `
export async function run(): Promise<string> {
  const bridge = await import('./bridge.js');
  return await bridge.read();
}
`, {
  'bridge.ts': "export async function read(): Promise<string> { const m = await import('./value.js'); return m.label; }",
  'value.ts': "export const label = 'linked';",
}, ['run'], ['run: linked']));

test('computed constant imports link and type-check newly discovered dependencies', t => traces(t, `
const DIR = './';
export async function run(): Promise<string> {
  const leaf = 'first';
  const m = await import(\`\${DIR}\${leaf}.js\`);
  return await m.read();
}
`, {
  'first.ts': "const path = './' + 'next.js'; export async function read(): Promise<string> { const m = await import(path); return m.name; }",
  'next.ts': "export const name = 'linked';",
}, ['run'], ['run: linked']));

test('top-level statements await deterministic module data in source order', t => traces(t, `
import { rows } from './rows.js';
const data: number[] = [];
async function step(n: number): Promise<number> { await 0; return n + 1; }
await Promise.resolve(step(1));
const offset = 2 + (await Promise.all([step(2), Promise.resolve(1)]))[0];
await Promise.reject('caught').catch(reason => data.push(String(reason).length));
for await (const n of rows) data.push(n + offset);
export async function run(): Promise<string> { return typeof import.meta + ':' + data.join(','); }
`, {
  'rows.ts': 'export const rows: number[] = []; for await (const n of [1, 2, 3]) rows.push(n * 2);',
}, ['run'], ['run: object:6,7,9,11']));

const USE = "export async function f(): Promise<number> {\n";
// A path built from a template or `+` whose parts are finite unions of literals is one of the
// strings they make, though TypeScript types it as `string`.
test('import paths built from templates of finite unions select their module', t => traces(t, LOG + `
type Name = 'lazy' | 'other';
async function load(name: Name, n: 1 | 2, log: Log): Promise<void> {
  const m = await import(\`./\${name}.js\`);
  const prefix = './' + name;
  const b = await import(prefix + '.js');
  const c = await import(\`./part\${n}\${'.js'}\`);
  log.put(m.label + b.label + c.label + (m === b));
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 70);
  await load('lazy', 2, log);
  await load('other', 1, log);
  await clock;
  return log.text;
}
`, {
  'lazy.ts': "export const label = 'A';",
  'other.ts': "export const label = 'B';",
  'part1.ts': "export const label = 'P1';",
  'part2.ts': "export const label = 'P2';",
}, ['run'], [
  'run: 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 AAP2true 31 32 33 34 35 36 37 38 39 40 41 42 43 44 45 46 47 48 49 50 51 52 53 54 55 56 57 58 59 60 61 BBP1true 62 63 64 65 66 67 68 69 70',
]));

// An alternative that names no file rejects with Node's ERR_MODULE_NOT_FOUND, five jobs after
// the call, each time; the message names the absolute paths.
test('import path alternatives that name no file reject with ERR_MODULE_NOT_FOUND', t => traces(t, LOG + `
type Path = './lazy.js' | './missing.js' | './gone/x.js';
async function load(path: Path, log: Log): Promise<void> {
  try {
    const m = await import(path);
    log.put(m.label);
  } catch (e) {
    const error = e as NodeJS.ErrnoException;
    log.put(error.code + ':' + error.name + ':' + (e instanceof Error) + ':' + String(e).slice(0, 49)
      + ':' + error.message.includes(path.includes('gone') ? 'x.js' : 'missing.js')
      + ':' + error.message.includes(' imported from '));
  }
}
export async function run(): Promise<string> {
  const log = new Log();
  const clock = ticks(log, 30);
  const a = load('./missing.js', log);
  const b = load('./lazy.js', log);
  const c = load('./gone/x.js', log);
  await a; await b; await c;
  await load('./missing.js', log);
  await clock;
  return log.text;
}
`, {
  'lazy.ts': "export const label = 'A';",
}, ['run'], [
  'run: 1 2 3 4 5 ERR_MODULE_NOT_FOUND:Error:true:Error [ERR_MODULE_NOT_FOUND]: Cannot find module :true:true'
    + ' ERR_MODULE_NOT_FOUND:Error:true:Error [ERR_MODULE_NOT_FOUND]: Cannot find module :true:true 6 7 8 9 10 11 A 12 13 14 15 16 17 18'
    + ' ERR_MODULE_NOT_FOUND:Error:true:Error [ERR_MODULE_NOT_FOUND]: Cannot find module :true:true 19 20 21 22 23 24 25 26 27 28 29 30',
]));

test('import() that cannot settle exactly fails at conversion', t => rejects(t, [
  ['a runtime specifier', 'export async function f(path: string): Promise<number> { const m = await import(path); return m.N; }',
    /dynamic import\(\) needs one string literal specifier/u],
  ['a missing package alternative', "export async function f(path: './entry.js' | 'missing-package'): Promise<void> { await import(path); }",
    /Cannot find module 'missing-package'/u],
  ['only missing import alternatives', "export async function f(path: './missing.js' | './gone.js'): Promise<void> { await import(path); }",
    /every alternative of this import\(\) names a missing module/u],
  ['a template hole of any string', "export async function f(name: string): Promise<void> { await import(`./${name}.js`); }",
    /dynamic import\(\) needs one string literal specifier/u],
  ['a thenable import alternative', "export function then(): void {} export async function f(path: './entry.js'): Promise<void> { await import(path); }",
    /import\(\) of a module that exports then is unsupported/u],
  ['a missing selected member', "export async function f(path: './entry.js'): Promise<number> { const m = await import(path); return m.N; }",
    /missing export in dynamic import alternative/u],
  ['a missing selected binding without a default', "export async function f(path: './entry.js'): Promise<number> { const { N } = await import(path); return N; }",
    /missing export in dynamic import alternative/u],
  ['a rest binding from a selected namespace', "export async function f(path: './entry.js'): Promise<number> { const { ...rest } = await import(path); return rest.N; }",
    /selected namespace destructuring needs plain export names/u],
  ['a runtime namespace binding key', "export async function f(path: './entry.js', key: 'N'): Promise<number> { const { [key]: n } = await import(path); return n; }\nexport const N = 1;",
    /namespace binding needs a constant export key/u],
  ['an effectful namespace member key', `${USE}return (await import('./entry.js'))[key()]; }\nfunction key(): 'N' { throw 'key'; } export const N = 1;`,
    /namespace read needs a constant export key/u],
  ['an effectful namespace binding key', `${USE}const { [key()]: n } = await import('./entry.js'); return n; }\nfunction key(): 'N' { throw 'key'; } export const N = 1;`,
    /namespace binding needs a constant export key/u],
  ['a mutable selected alias', "export async function f(path: './entry.js'): Promise<number> { const m = await import(path); let alias = m; return alias.N; }\nexport const N = 1;",
    /selected module namespace object used as a value/u],
  ['an escaping selected alias', "export async function f(path: './entry.js'): Promise<number> { const m = await import(path); const alias = m; return alias; }",
    /selected module namespace object used as a value/u],
  ['an escaping selected namespace', "export async function f(path: './entry.js'): Promise<number> { const m = await import(path); return m; }",
    /selected module namespace object used as a value/u],
  ['an escaping selected namespace in a group', "export async function f(path: './entry.js'): Promise<number> { const [m] = await Promise.all([import(path)]); return m; }",
    /selected module namespace object used as a value/u],
  ['a runtime selected group index', "export async function f(path: './entry.js', i: 0): Promise<number> { const values = await Promise.all([import(path)]); return values[i].N; }",
    /import group result supports destructuring, length and constant index reads only/u],
  ['a top-level import inside an expression', "export const x = (await import('./entry.js')).N; export const N = 1;",
    /import\(\) at the top level/u],
  ['variable-length spread in an import group', `${USE}const ns: number[] = [2]; const [m, n] = await Promise.all([import('./entry.js'), ...[...ns]]); return m.N + n!; }\nexport const N = 1;`,
    /an import group needs a fixed list of values/u],
  ['mutating a group result', `${USE}const values = await Promise.all([import('./entry.js'), 4]); values[1] = 2; return values[1]; }\nexport const N = 1;`,
    /import group result supports destructuring, length and constant index reads only/u],
  ['effectful group index', `${USE}const group = Promise.all([import('./entry.js')]); return group.then(values => values[index()].N); }\nfunction index(): 0 { throw 'bad key'; } export const N = 1;`,
    /import group result supports destructuring, length and constant index reads only/u],
  ['mutating a result alias', `${USE}const values = await Promise.all([import('./entry.js'), 4]); const alias = values; alias[1] = 2; return values[1]; }\nexport const N = 1;`,
    /import group result supports destructuring, length and constant index reads only/u],
  ['group recovery that replaces a namespace', `${USE}const group = Promise.all([import('./entry.js')]); const [m] = await group.catch(() => [{ N: 7 }] as const); return m.N; }\nexport const N = 1;`,
    /an import catch callback must throw/u],
  ['a promise converted to a string', `${USE}const p = import('./entry.js'); return String(p).length; }\nexport const N = 1;`,
    /only strings, numbers and booleans convert to strings here/u],
  ['a catch returning a substitute namespace', `${USE}const m = await import('./entry.js').catch(() => ({ N: 2 })); return m.N; }\nexport const N = 1;`,
    /an import catch callback must throw/u],
  ['a namespace that is a thenable', `export function then(): void {}\n${USE}await import('./entry.js'); return 1; }`,
    /import\(\) of a module that exports then is unsupported/u],
]));

test('a selected export snapshot must have one compatible type', t => {
  const { write, compile } = workspace(t);
  write('entry.ts', "export async function f(path: './one.js' | './two.js'): Promise<number> { const { value } = await import(path); return value; }");
  write('one.ts', 'export const value = 1;');
  write('two.ts', "export const value = 'two';");
  const result = compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /dynamic import alternatives must give matching binding types/u);
});

test('top-level await that changes when an import settles fails at conversion', async t => {
  const { write, compile } = workspace(t);
  write('entry.ts', "export async function f(): Promise<number> { const { A } = await import('./a.js'); return A; }\n");
  write('a.ts', 'async function g(): Promise<number> { return 1; }\nexport const A = await g();\n');
  const result = compile();
  assert.notEqual(result.status, 0, 'expected a conversion error');
  assert.match(result.stderr, /top-level await in a module that import\(\) loads is unsupported/u);
});

// b and c are loaded by import('./a.js') too: once that has instantiated them, their own import()
// settles as that of a loaded module does, and before that it takes its own walk.
test('import() of modules another import() also loads settles when Node 24 settles it', t => traces(t, LOG + `
async function load(log: Log, name: 'a' | 'b' | 'c' | 'x' | 'y' | 'z', after: number): Promise<void> {
  for (let i = 0; i < after; i++) await null;
  if (name === 'a') { const { A } = await import('./a.js'); log.put('a' + A); }
  else if (name === 'b') { const { B } = await import('./b.js'); log.put('b' + B); }
  else if (name === 'c') { const { C } = await import('./c.js'); log.put('c' + C); }
  else if (name === 'x') { const { X } = await import('./x.js'); log.put('x' + X); }
  else if (name === 'y') { const { Y } = await import('./y.js'); log.put('y' + Y); }
  else { const { Z } = await import('./z.js'); log.put('z' + Z); }
}
export async function outerFirst(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 30);
  await Promise.all([load(log, 'a', 0), load(log, 'b', 6), load(log, 'b', 7), load(log, 'c', 9)]);
  await chain;
  return log.text;
}
export async function innerFirst(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 40);
  await Promise.all([load(log, 'z', 0), load(log, 'x', 3), load(log, 'y', 9), load(log, 'z', 11), load(log, 'y', 12)]);
  await chain;
  return log.text;
}
`, {
  'a.ts': "import { B } from './b.js';\nexport const A = B + 1;\n",
  'b.ts': "import { C } from './c.js';\nexport const B = C + 1;\n",
  'c.ts': 'export const C = 1;\n',
  'x.ts': "import { Y } from './y.js';\nexport const X = Y + 1;\n",
  'y.ts': "import { Z } from './z.js';\nexport const Y = Z + 1;\n",
  'z.ts': 'export const Z = 1;\n',
}, ['outerFirst', 'innerFirst'], [
  'outerFirst: 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 a3 b2 16 17 c1 18 19 b2 20 21 22 23 24 25 26 27 28 29 30',
  'innerFirst: 1 2 3 4 5 6 7 8 9 10 11 z1 12 13 14 15 16 17 18 x3 19 z1 20 y2 21 22 y2 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40',
]));

test('a loop that fills the array of a module only import() loads matches Node', async t => {
  await compareAwaited(t, "export async function run(): Promise<string> { const { A } = await import('./a.js'); A.push(9); return A.join(); }\n",
    ['run'], { 'a.ts': 'export const A: number[] = [];\nfor (let i = 0; i < 3; i++) A.push(i);\n' });
});

// In a program whose modules run in init(), a module only import() loads runs there too where
// nothing can tell: its code only makes values of its own modules.
test('modules only import() loads fill their data in init()', t => traces(t, LOG + `
const started = Date.now();
async function load(log: Log, label: string): Promise<void> {
  const { Square, count, name } = await import('./square.js');
  const square = new Square(3);
  log.put(label + square.area() + name + square.rows[2]!.label + count());
}
export async function run(): Promise<string> {
  const log = new Log();
  const chain = ticks(log, 22);
  await load(log, 'a');
  await load(log, 'b');
  await chain;
  return log.text + (started > 0);
}
`, {
  'shape.ts': 'export interface Row { label: string; used: number }\n'
    + 'export class Shape { rows = TABLE; area(): number { return TABLE.length; } }\n'
    + "const TABLE: Row[] = [];\nfor (let i = 0; i < 4; i++) TABLE.push({ label: 'r' + i, used: 0 });\n",
  // (The class it extends is all it needs of the other module.)
  'square.ts': "import { Shape } from './shape.js';\nexport const name = 'sq'.toUpperCase();\nlet made = 0;\n"
    + 'export class Square extends Shape { constructor(readonly side: number) { super(); made++; this.rows[2]!.used++; } override area(): number { return this.side ** 2 + super.area(); } }\n'
    + 'export function count(): number { return made * 10 + new Square(1).rows[2]!.used; }\n',
}, ['run'], ['run: 1 2 3 4 5 6 7 8 9 10 11 12 13 a13SQr212 14 15 16 17 18 19 20 21 22 b13SQr234 true']));

// The same where no other code runs while the program loads.
test('a module only import() loads whose code only fills its own data loads as in Node.js', t => traces(t, `
export async function run(): Promise<string> {
  const { A } = await import('./a.js');
  return A.join('') + A.length;
}
`, { 'a.ts': 'export const A: number[] = [];\nfor (let i = 0; i < 3; i++) A.push(i);\n' }, ['run'], ['run: 0123']));

// (Making a Row may run its toString, which is not that of every class that has one.)
test('making an object while an import() loads runs only the methods of its own class', t => traces(t, `
export const started = Date.now();
export async function run(): Promise<string> {
  const { ROW, Clock } = await import('./lazy.js');
  return ROW + String(started > 0) + String(new Clock(started).toString().length > 0) + new Clock(started).size;
}
`, { 'lazy.ts': `
class Row {
  constructor(readonly cells: string[]) {}
  get size(): number { return this.cells.length; }
  toString(): string { return this.cells.join('|'); }
}
export class Clock {
  constructor(readonly at: number) {}
  get size(): number { return Math.min(1, Date.now()); }
  now(): number { return Date.now(); }
  toString(): string { return String(Date.now() - this.at); }
}
const row = new Row(['a', 'b']);
const names = Object.freeze({ now: 'c' });
const place: { at: number; now: number } = row.cells.length > 1 ? { at: 1, now: 2 } : { at: 2, now: 1 };
export const ROW = String(place.now) + names.now + row.cells.map(cell => cell + '!').join('');
` }, ['run'], ['run: 2ca!b!truetrue1']));

test('modules only import() loads get the rewrites those imported statically get', t => traces(t, `
export async function run(): Promise<string> {
  const { Registry, count } = await import('./lazy.js');
  const registry = new Registry();
  registry.set('a', 1).set('b', 2);
  registry.set('a', 3);
  return registry.lookup('A') + ':' + [...registry.keys()].join('') + registry.size + count(registry) + (registry instanceof Registry);
}
`, { 'lazy.ts': `
import { total } from './deep.js';
export class Registry extends Map<string, number> {
  #folded: Map<string, number> | undefined;
  override set(key: string, value: number): this { this.#folded = undefined; return super.set(key, value); }
  lookup(key: string): number | undefined {
    let folded = this.#folded;
    if (!folded) {
      folded = new Map<string, number>();
      for (const [name, value] of this) folded.set(name.toUpperCase(), value);
      this.#folded = folded;
    }
    return folded.get(key);
  }
}
export const count = (items: Map<string, number>): number => total([...items.values()]);
`, 'deep.ts': `
export const total = (values: number[]): number => { const step = { at: 0, get next() { return this.at++; } }; for (const _ of values) step.next; return step.at; };
` }, ['run'], ['run: 3:ab22true']));

// kinds.ts is loaded by either import(): what nothing changes is the same whichever ran first.
const KINDS = `
export const KINDS: ReadonlyMap<string, string> = new Map([['a', 'x'], ['b', 'y']]);
export const LIMITS = { depth: 3, names: ['p', 'q'] };
export const POWERS = new Uint32Array([1, 2, 4]);
export const WORD = /^[a-z]+$/;
export const isKind = (name: string): boolean => WORD.test(name) && KINDS.has(name);
export function sum(): number { let total = 0; for (const power of POWERS) total += power; return total; }
`;
test('what an import() loads may use constants of a module another import() loads', t => traces(t, `
export const started = Date.now();
export async function run(): Promise<string> {
  const second = await import('./second.js');
  const first = await import('./first.js');
  return first.FIRST.join() + first.TEXT + '/' + second.SECOND;
}
`, {
  'kinds.ts': KINDS,
  'first.ts': `import { isKind, KINDS, LIMITS, POWERS, sum } from './kinds.js';
export const FIRST: string[] = [...KINDS.keys(), ...LIMITS.names, String(isKind('a')), String(isKind('c'))].filter(name => name !== 'q');
export const TEXT = [...FIRST].length + ':' + sum() + ':' + new Uint8Array(POWERS).join('-') + LIMITS.depth;
`,
  'second.ts': "import { KINDS } from './kinds.js';\nexport const SECOND = [...KINDS.values()].map(value => value + '!').join('');\n",
}, ['run'], ['run: a,b,p,true,false5:7:1-2-43/x!y!']));

// (`unfrozen` asserts that something read-only may change, which could have been `CODES`.)
test('a constant read under an asserted read-only type is the same whenever it is read', t => traces(t, `
export const started = Date.now();
const frozen: readonly number[] = [1, 2];
const unfrozen = (): number => (frozen as number[]).length;
export async function run(): Promise<string> {
  const { BY_LENGTH, isCode } = await import('./lexemes.js');
  const { check } = await import('./other.js');
  return BY_LENGTH.join() + isCode('#N/A') + check('x') + unfrozen();
}
`, {
  'model.ts': "export const CODES = ['#N/A', '#REF!', '#SPILL!'] as const;\nexport const isCode = (value: string): boolean => (CODES as readonly string[]).includes(value);\n",
  'lexemes.ts': "import { CODES, isCode } from './model.js';\nexport const BY_LENGTH = [...CODES].sort((a, b) => b.length - a.length);\nexport { isCode };\n",
  'other.ts': "import { isCode } from './model.js';\nexport const check = (value: string): boolean => isCode(value);\n",
}, ['run'], ['run: #SPILL!,#REF!,#N/Atruefalse2']));

// (Making the Map calls `by`, but none of the functions it returns: `sum` runs after the load.)
const METHODS = `import { sum } from './sum.js';
type Check = (values: readonly number[]) => string;
const by = (name: string) => (key: string): Check | undefined => key ? values => name + key + sum(values) : undefined;
export const METHODS: ReadonlyMap<string, (key: string) => Check | undefined> = new Map([['a', by('A')], ['b', by('B')]]);
`;
const SUM = `const W = new Uint32Array(4);
export function sum(values: readonly number[]): number { W.fill(0); values.forEach((value, at) => { W[at] = value; }); return W[0]! + W[1]! * 10; }
`;
const CHECKS = `
export const started = Date.now();
export async function run(): Promise<string> {
  const { sum } = await import('./sum.js');
  const { METHODS, FIRST } = await import('./methods.js');
  return sum([1, 2]) + '/' + METHODS.get('b')!('xy')!([3, 4]) + FIRST;
}
`;
test('a function that the code an import() loads only makes may use state of another module', t => traces(t, CHECKS, {
  'sum.ts': SUM, 'methods.ts': METHODS + "export const FIRST = [...METHODS.keys()].join('');\n",
}, ['run'], ['run: 21/Bxy43ab']));

// A class with a private member is what it says: a class that only names its methods alike is not run.
const NOISY = "export class Noisy { put(text: string): string { console.log(text); return text; } }\n";
const glyph = hidden => `export class Glyph { ${hidden} lines: string[] = []; put(text: string): string { this.lines.push(text); return this.lines.join('-'); } }\n`;
const SAYS = `
export const started = Date.now();
export async function run(): Promise<string> {
  const { TABLE, say } = await import('./table.js');
  return TABLE.join() + (started < 0 ? say('!') : '');
}
`;
const tableOf = (type, made) => "import { Glyph } from './glyph.js';\nimport { Noisy } from './noisy.js';\n"
  + `const build = (glyph: ${type}, text: string): string => glyph.put(text) + glyph.put(text);\n`
  + `export const TABLE = ['a', 'b'].map(text => build(${made}, text));\n`
  + 'export function say(text: string): string { return new Noisy().put(text) + new Glyph().put(text); }\n';
test('the code an import() loads runs the methods of the classes it names alone', t => traces(t, SAYS, {
  'noisy.ts': NOISY, 'glyph.ts': glyph('private'), 'table.ts': tableOf('Glyph', 'new Glyph()'),
}, ['run'], ['run: aa-a,bb-b']));
for (const [label, type, modules] of [
  ['a class that fits', '{ put(text: string): string }', { 'noisy.ts': NOISY, 'glyph.ts': glyph('private') }],
  ['a class extending it', 'Glyph', {
    'noisy.ts': "import { Glyph } from './glyph.js';\nexport class Noisy extends Glyph { override put(text: string): string { console.log(text); return super.put(text); } }\n",
    'glyph.ts': glyph('private') }],
]) {
  const logged = Object.fromEntries(Object.entries(modules).map(([path, text]) => [path, text.includes('console.log')
    ? "import { said } from './said.js';\n" + text.replace('console.log(text)', 'said.push(text)') : text]));
  test('the code an import() loads may run the methods of any class that fits: ' + label, t => traces(t, `import { said } from './said.js';
${SAYS.replace("  const { TABLE", "  said.push('first');\n  const { TABLE").replace('TABLE.join()', "TABLE.join() + ' ' + said.join()")}`, {
    ...logged, 'said.ts': 'export const said: string[] = [];\n', 'table.ts': tableOf(type, 'new Noisy()') }, ['run']));
}


// A module whose code something else can see runs when Node.js runs it: when an import() loads it.
const RAN = "export const log: string[] = [];\nexport function ticks(n: number): Promise<void> {\n  let chain = Promise.resolve();\n"
  + "  for (let i = 1; i <= n; i++) { const k = i; chain = chain.then(() => { log.push('' + k); }); }\n  return chain;\n}\n"
  + "export const message = (error: unknown): string => error instanceof Error ? error.message : 'other';\n";
const says = (name, imports = [], after = '') => "import { log } from './log.js';\n" + imports.map(path => `import './${path}.js';\n`).join('')
  + `log.push('${name} runs');\n${after}export const ${name} = '${name}'.toUpperCase();\n`;
const GRAPH = {
  'log.ts': RAN, 'dep.ts': says('dep'), 'middle.ts': says('middle', ['dep']), 'top.ts': says('top', ['middle']),
  'bad.ts': "import { log } from './log.js';\nlog.push('bad runs');\nif (log.length > 0) throw new Error('bad ' + log.length);\nexport const bad = 1;\n",
  'after.ts': says('after'), 'failing.ts': says('failing', ['bad', 'after']),
  'busy.ts': says('busy', ['dep'], "queueMicrotask(() => { log.push('microtask'); });\nvoid Promise.resolve().then(() => { log.push('job'); });\n"),
};
const loads = (names, after = {}) => `import { log, message, ticks } from './log.js';
export const started = Date.now();
${names.map(name => `async function ${name}(): Promise<void> { try { log.push((await import('./${name}.js')).${name} + ''); } catch (error) { log.push('${name} threw ' + message(error)); } }`).join('\n')}
async function later(n: number, load: () => Promise<void>): Promise<void> { let chain = Promise.resolve(); for (let i = 0; i < n; i++) chain = chain.then(() => {}); await chain; await load(); }
export async function run(): Promise<string> {
  const chain = ticks(40);
  await Promise.all([${names.map(name => after[name] ? `later(${after[name]}, ${name})` : `${name}()`).join(', ')}]);
  await chain;
  log.push('again');
  const second = ticks(20);
${names.map(name => `  await ${name}();\n`).join('')}  await second;
  return log.join(' ');
}
`;
for (const [label, names, after] of [['one', ['dep']], ['a graph', ['top']], ['one and its dependency', ['middle', 'dep']], ['a dependency and two above it', ['dep', 'top', 'middle']],
  ['one that throws', ['bad']], ['one whose dependency throws', ['failing', 'after', 'bad']], ['one whose dependency throws, then the rest', ['failing', 'bad', 'after'], { bad: 9, after: 25 }],
  ['one that leaves jobs', ['busy']], ['a graph while it loads', ['top', 'dep', 'middle'], { dep: 3, middle: 6 }], ['a graph once it is loaded', ['top', 'dep'], { dep: 20 }]]) {
  test('code that an import() runs: ' + label, t => traces(t, loads(names, after), GRAPH, ['run']));
}

const LAZY = 'export const started = Date.now();\nexport async function f(): Promise<number> { return (await import(\'./lazy.js\')).N; }\n';
const CHANGES = `export const started = Date.now();
export async function run(): Promise<string> {
  (await import('./other.js')).change();
  const { N } = await import('./lazy.js');
  (await import('./other.js')).change();
  return N + ' ' + (await import('./lazy.js')).N;
}
`;
const USES = "import { list } from './data.js';\n";
for (const [label, entry, modules] of [
  ['the clock', "export const started = Date.now();\nexport async function run(): Promise<string> {\n  const before = Date.now();\n  while (Date.now() < before + 3) { /* wait */ }\n"
    + "  const { N } = await import('./lazy.js');\n  return String(N >= before + 3);\n}\n", { 'lazy.ts': 'export const N = Date.now();' }],
  ['state of a loaded module', "import { log } from './log.js';\n" + LAZY + "export async function run(): Promise<string> { log.push('a'); const n = await f(); log.push('b'); return n + ' ' + log.join() + ' ' + await f(); }\n",
    { 'log.ts': 'export const log: string[] = [];', 'lazy.ts': "import { log } from './log.js';\nlog.push('x');\nexport const N = log.length;" }],
  ['a list that changes', CHANGES, { 'data.ts': 'export const list: number[] = [1];', 'other.ts': USES + 'export function change(): void { list.push(2); }',
    'lazy.ts': USES + 'export const N = [...list].length;' }],
  ['a list a function changes', CHANGES, { 'data.ts': 'export const list: number[] = [1];',
    'other.ts': USES + 'export function change(): void { ((items: number[]) => { items[0] = items[0]! + 5; })(list); }', 'lazy.ts': USES + 'export const N = [...list].join();' }],
  ['a read-only list asserted to change', CHANGES, { 'data.ts': 'export const list: readonly number[] = [1];',
    'other.ts': USES + 'export function change(): void { (list as number[]).push(2); }', 'lazy.ts': USES + 'export const N = [...list].length;' }],
  ['a list asserted to be another and kept', CHANGES, { 'data.ts': 'export const list: readonly number[] = [1];',
    'other.ts': USES + 'export function change(): void { const items = list as number[]; items.push(2); }', 'lazy.ts': USES + 'export const N = [...list].length;' }],
  ['a list that changes, taken from an object', CHANGES, { 'data.ts': 'export const { list }: { list: number[] } = { list: [1] };',
    'other.ts': USES + 'export function change(): void { list.push(2); }', 'lazy.ts': USES + 'export const N = [...list].length;' }],
  ['objects that change in a list', CHANGES, { 'data.ts': 'export const list = [{ n: 1 }];',
    'other.ts': USES + 'export function change(): void { for (const item of list) item.n++; }', 'lazy.ts': USES + 'export const N = list[0]!.n;' }],
  ['state a made function uses, called as the module loads', CHECKS, { 'sum.ts': SUM, 'methods.ts': METHODS + "export const FIRST = METHODS.get('a')!('k')!([5, 6]);\n" }],
  ['an error', "export const started = Date.now();\nconst load = async (): Promise<string> => { try { return 'loaded ' + (await import('./lazy.js')).N; } catch (error) { return error instanceof Error ? error.message : 'other'; } };\n"
    + "export async function run(): Promise<string> { return await load() + ' ' + await load(); }\n",
  { 'lazy.ts': "function check(n: number): number { if (n > 1) throw new Error('no'); return n; }\nconst seen: number[] = [];\nseen.push(check(2));\nexport const N = seen.length;" }],
  ['a function registered with a loaded module', `import { prepare } from './model.js';
export const started = Date.now();
export async function run(): Promise<string> {
  const before = await prepare();
  const { count } = await import('./engine.js');
  const after = await prepare();
  return before + ' ' + after + ' ' + count();
}
`, { 'model.ts': `const state = { prepare: undefined as (() => Promise<void>) | undefined };
export function register(load: () => Promise<void>): void { state.prepare = load; }
export async function prepare(): Promise<boolean> { await state.prepare?.(); return state.prepare !== undefined; }
`, 'engine.ts': `import { register } from './model.js';
let loaded = 0;
export async function load(): Promise<void> { loaded++; }
register(load);
export const count = (): number => loaded;
` }],
]) test('code that an import() runs uses ' + label, t => traces(t, entry, modules, ['run']));

// `export *` of a module that only has types is one the JavaScript TypeScript emits does not have.
test('code an import() loads may export all of a module of types', t => traces(t, LAZY.replace('f()', 'run()').replace('number', 'string').replace(').N;', ').N.join();'), {
  'lazy.ts': "export * from './model.js';\nimport type { Entry } from './model.js';\nconst entries: Entry[] = [{ id: 'a' }, { id: 'b' }];\nexport const N = entries.map(entry => entry.id);\n",
  'model.ts': 'export interface Entry { id: string }\n' }, ['run']));

// Code that nothing outside can see may run first, unless other code of that load changes what it uses.
const MIXED = `import { log } from './log.js';
export const started = Date.now();
export async function run(): Promise<string> {
  log.push('a');
  const { SUMMARY } = await import('./entry-of.js');
  return SUMMARY + ' ' + log.join();
}
`;
const LIST = "export const list: string[] = ['one'];\nexport const SIZES = new Map([['a', 1], ['b', 2]]);\n";
for (const [label, modules] of [
  ['a table beside it', { 'entry-of.ts': "import './late.js';\nimport { SIZES } from './list.js';\nimport { KEYS } from './keys.js';\nexport const SUMMARY = KEYS + SIZES.size;\n",
    'keys.ts': "import { SIZES } from './list.js';\nexport const KEYS = [...SIZES.keys()].join('');\n" }],
  ['a list it changes before another module reads it', {
    'entry-of.ts': "import './late.js';\nimport { COUNT } from './count.js';\nexport const SUMMARY = 'count ' + COUNT;\n",
    'count.ts': "import { list } from './list.js';\nexport const COUNT = list.length;\n" }],
  ['a list another module changes after it reads it', {
    'entry-of.ts': "import { SEEN } from './late.js';\nimport { COUNT } from './count.js';\nexport const SUMMARY = SEEN + ' ' + COUNT;\n",
    'count.ts': "import { list } from './list.js';\nlist.push('three', 'four');\nexport const COUNT = list.length;\n" }],
  ['a module that imports it', {
    'entry-of.ts': "import { TWICE } from './twice.js';\nexport const SUMMARY = TWICE.join();\n",
    'twice.ts': "import { SEEN } from './late.js';\nexport const TWICE = [SEEN, SEEN].map(text => text + '!');\n" }],
]) {
  test('code that an import() runs, with ' + label, t => traces(t, MIXED, { 'log.ts': 'export const log: string[] = [];', 'list.ts': LIST,
    'late.ts': "import { log } from './log.js';\nimport { list } from './list.js';\nlog.push('late');\nexport const SEEN = 'seen ' + list.length;\nlist.push('two');\n", ...modules }, ['run']));
}
test('a list, a Map and a dictionary of what an import() gives are read at once', t => traces(t, `
export async function run(): Promise<string> {
  const joined = (await import('./lazy.js')).NAMES.join('-');
  const sizes = (await import('./lazy.js')).NAMES.map(name => name.length).join();
  const first = (await import('./lazy.js')).NAMES[0];
  const found = (await import('./lazy.js')).NAMES.includes('cd');
  const size = (await import('./lazy.js')).SIZES.get('a') ?? 0;
  const price = (await import('./lazy.js')).PRICES['x'] ?? 0;
  let all = '';
  for (const name of (await import('./lazy.js')).NAMES) all += name;
  return [joined, sizes, first, String(found), String(size), String(price), all, String((await import('./lazy.js')).NAMES.length)].join(' ');
}
`, { 'lazy.ts': "export const NAMES: readonly string[] = ['ab', 'cd'];\nexport const SIZES: ReadonlyMap<string, number> = new Map([['a', 1]]);\nexport const PRICES: Readonly<Record<string, number>> = { x: 4 };\n" }, ['run']));

test('a constant function reads what an import() gives', t => traces(t, `import { log } from './log.js';
export const started = Date.now();
const direct = async (): Promise<number> => (await import('./lazy.js')).N;
const named = async (): Promise<number> => { const lazy = await import('./lazy.js'); return lazy.N + lazy.twice(); };
const chained = (): Promise<number> => import('./lazy.js').then(lazy => lazy.N + lazy.twice());
export async function run(): Promise<string> { return [await chained(), await named(), await direct(), log.join()].join(' '); }
`, { 'log.ts': 'export const log: string[] = [];', 'lazy.ts': "import { log } from './log.js';\nlog.push('x');\nexport const N = log.length;\nexport function twice(): number { return N * 2; }" }, ['run']));

test('a call of what an import() gives, as a statement', t => traces(t, `export async function run(): Promise<string> {
  (await import('./other.js')).change();
  (await import('./other.js')).size();
  return String((await import('./other.js')).size());
}
`, { 'other.ts': 'const list: number[] = [1];\nexport function change(): void { list.push(2); }\nexport function size(): number { return list.length; }\n' }, ['run']));

test('CommonJS code that only an import() loads fails at conversion when something outside can see it', t => rejects(t, [
  ['output', LAZY.replace('lazy.js', 'lazy.cjs'), /does something the outside can see/u, { 'lazy.cts': "console.log('loaded');\nexport const N = [1].length;" }],
]));
