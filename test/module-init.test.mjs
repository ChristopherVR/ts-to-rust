// Module code with load-time effects runs in the generated `init()`, once and in Node.js's order:
// the output of Node.js running the program, then calling its exports, is the compiled program's.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { build } from 'esbuild';
import { compareStrings, rejects } from './support/compare.mjs';
import { frontEnd } from './support/front-end.mjs';
import { dependencies, runRust, runRustMain, SHOW_JS, success, workspace } from './support/host.mjs';
import { compareWasm } from './support/wasm.mjs';

// The program (an ES module, so it may use top-level `await`) run by Node.js, importing it and
// calling each export of `names` in turn, and the compiled program calling the same ones.
async function loadMatches(t, files, names) {
  const space = workspace(t);
  for (const [path, text] of Object.entries(files)) space.write(path, text);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true,
    platform: 'node', format: 'esm', logLevel: 'silent' });
  space.write('show.mjs', SHOW_JS(names)
    .replace("const app = createRequire(import.meta.url)('./bundle.cjs');", "const app = await import('./bundle.mjs');"));
  const node = spawnSync(process.execPath, ['show.mjs'], { cwd: space.root, encoding: 'utf8', timeout: 60_000 });
  success(space.compile());
  const rust = runRust(space.read('generated.rs'), dependencies(space), names, space.root);
  assert.equal(success(rust), success(node));
  return space;
}

test('console output, the clock, process.env, URL, node:fs, loops and closures run in order', t => loadMatches(t, {
  'entry.ts': `import { readFileSync, writeFileSync } from 'node:fs';
    import { register, names, count } from './registry.js';
    console.log('loading entry');
    const started = Date.now();
    const flag = process.env.TS_TO_RUST_NOT_SET ?? 'unset';
    const url = new URL('https://example.com/a/b?q=1');
    const random = Math.random();
    let total = 0;
    for (let i = 0; i < 5; i++) total += i;
    function makeCounter(): () => number { let n = 0; return () => ++n; }
    const counter = makeCounter();
    counter();
    writeFileSync('probe.txt', 'hello');
    const text = readFileSync('probe.txt', 'utf8');
    const list: string[] = [];
    list.push('a', flag);
    register('entry');
    let cache: string;
    cache = url.pathname + url.search;
    export function run(): string {
      return [total, counter(), random < 1, started > 1000, text, list.join('|'), names(), count, cache].join(' ');
    }
    console.log('loaded', total);`,
  'registry.ts': `const all: string[] = [];
    export let count = 0;
    export function register(name: string): void { all.push(name); count++; }
    export function names(): string { return all.join(); }
    console.log('loading registry');
    register('registry');`,
}, ['run', 'run']));

test('module code calls generic functions, functions of unknown parameters and generic classes', t => loadMatches(t, {
  'entry.ts': `const describe = (x: unknown): string => typeof x + String(x);
    function twice<T>(x: T): T[] { return [same(x), same(x)]; }
    function same<T>(x: T): T { return x; }
    class Box<T> { constructor(readonly value: T) {} get(): T { return this.value; } }
    class Animal { sound(): string { return '-'; } }
    class Dog extends Animal { override sound(): string { return 'woof'; } }
    function timed<T>(name: string, run: () => T): T { console.log('start', name); const r = run(); console.log('end', name); return r; }
    async function later(x: unknown): Promise<string> { return String(await x) + '!'; }
    console.log(describe(3), describe('s'), twice(1).length, twice('t').join());
    const box = new Box(4);
    console.log(box.get(), new Box('b').get());
    for (const animal of [new Animal(), new Dog()]) console.log(animal.sound());
    const five = timed('five', () => 5);
    const held = timed('held', () => ({ five }));
    console.log(await later(7), await later('z'));
    export function run(): string { return describe(true) + twice(five).join() + held.five + box.value; }`,
}, ['run']));

test('modules run depth first in import order, each once', t => loadMatches(t, {
  'entry.ts': `import digits from './d.js';
    import { b } from './b.js';
    console.log('entry', digits, b);
    export function run(): string { return digits + b; }`,
  'b.ts': `import digits from './d.js';
    export const b = 'b' + digits;
    console.log('b');`,
  'd.ts': `console.log('d');
    export default String(1 + 1);`,
}, ['run']));

test('classes, static fields and blocks, default and destructured constants run at load', t => loadMatches(t, {
  'entry.ts': `class Registry {
      static instances: Registry[] = [];
      static id = Math.floor(Math.random() * 0) + 7;
      static #hidden = 'h';
      static ready: boolean;
      static { Registry.ready = true; console.log('static block', Registry.id); }
      constructor(readonly name: string) { Registry.instances.push(this); console.log('made', name); }
      static hidden(): string { return Registry.#hidden; }
    }
    const a = new Registry('a');
    export class Public {
      static count = Date.now() > 0 ? 1 : 0;
      value = 2;
      constructor() { console.log('public'); }
      static peek(): number { return Public.count; }
    }
    const { x, y } = { x: Date.now() > 0, y: [1, 2].map(v => v * Date.now() / Date.now()) };
    export function run(): string {
      new Registry('b');
      return [Registry.instances.map(r => r.name).join(), Registry.id, Registry.hidden(), Registry.ready, x, y.join(),
        a.name, Public.peek(), new Public().value].join(' ');
    }`,
}, ['run', 'run']));

test('a static block changing a module let', t => loadMatches(t, {
  'entry.ts': `let seen = 0;
    class A { static n = 0; static { seen++; A.n = 1; } }
    class B { static n = 0; static { seen++; B.n = seen; } }
    export function run(): string { return [A.n, B.n, seen].join(':'); }`,
}, ['run']));

test('import.meta.main is false in an entry module with exports, which Rust imports', t => loadMatches(t, {
  'entry.ts': `export const atLoad = import.meta.main;
    if (import.meta.main) console.log('run as a program');
    export function run(): string { return String(import.meta.main) + atLoad; }`,
}, ['run']));

test('import.meta.main is true in an entry module without exports, which runs as a program', async t => {
  const space = workspace(t);
  space.write('entry.ts', `import { label } from './lib.js';
    function main(): void { console.log('main', label()); }
    if (import.meta.main) main();
    export {};`);
  space.write('lib.ts', 'export function label(): string { return String(import.meta.main); }');
  success(space.compile());
  const main = '#![deny(warnings)]\nmod generated;\nfn main() { generated::init(); }\n';
  // As `node entry.ts` prints it: the entry is the main module, the one it imports is not.
  assert.equal(success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root)), 'main false\n');
});

test('a cycle of objects made by a static block', t => loadMatches(t, {
  'entry.ts': `class P {
      next: P | undefined = undefined;
      static root: P | undefined;
      static { const p = new P(); p.next = p; P.root = p; }
    }
    export function run(): string { return String(P.root?.next === P.root) + String(P.root?.next?.next === P.root); }`,
}, ['run', 'run']));

test('statements of every kind at the top level', t => loadMatches(t, {
  'entry.ts': `console.log('start');
    const items = new Map<string, number>();
    items.set('a', 1);
    const set = new Set<number>();
    for (const v of [1, 2, 2]) set.add(v);
    let n = 0;
    while (n < 3) { n++; }
    do n++; while (n < 5);
    switch (n) { case 5: console.log('five'); break; default: console.log('other'); }
    try { JSON.parse('{'); } catch (e) { console.log('caught', e instanceof SyntaxError); }
    outer: for (const i of [1, 2]) { if (i === 2) break outer; console.log('i', i); }
    const record: Record<string, number> = {};
    const source: Record<string, number> = { p: 1, q: 2 };
    for (const key in source) record[key] = key.length;
    export function run(): string { items.set('b', 2); return [[...items.keys()].join(), set.size, n, Object.keys(record).join()].join(' '); }`,
}, ['run']));

test('an error thrown while loading ends the import', t => loadMatches(t, {
  'entry.ts': `let step = 0;
    function next(): number { return ++step; }
    console.log('a', next());
    if (next() > 1) throw new Error('boom ' + next());
    console.log('never');
    export function run(): string { return 'x' + step; }`,
}, ['run']).catch(error => {
  // Node.js fails to import the module; the compiled export returns the error.
  assert.match(String(error), /boom 3/u);
}));

test('a module that failed to load fails every call with its error', async t => {
  const space = workspace(t);
  space.write('entry.ts', `let n = 0;
    console.log('loading', ++n);
    if (n === 1) throw new TypeError('broken ' + n);
    export function run(): string { return 'ran'; }`);
  success(space.compile());
  const main = [
    '#![deny(warnings)]',
    '#[allow(dead_code)]',
    'mod generated;',
    'fn show(result: Result<Vec<u16>, impl std::fmt::Display>) -> String {',
    '    match result { Ok(units) => String::from_utf16_lossy(&units), Err(error) => format!("<{error}>") }',
    '}',
    'fn main() {',
    '    println!("{}", show(generated::run()));',
    '    println!("{}", generated::init().map_or_else(|error| error.to_string(), |()| String::new()));',
    '    println!("{}", show(generated::run()));',
    '}',
  ].join('\n');
  const output = success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root));
  assert.equal(output, 'loading 1\n<TypeError: broken 1>\nTypeError: broken 1\n<TypeError: broken 1>\n');
});

test('init() runs the module code before any export is called', async t => {
  const space = workspace(t);
  space.write('entry.ts', `console.log('loaded');
    export function run(): string { return 'ran'; }`);
  success(space.compile());
  const main = [
    '#![deny(warnings)]',
    'mod generated;',
    'fn main() {',
    '    generated::init();',
    '    println!("imported");',
    '    generated::init();',
    '    println!("{}", String::from_utf16_lossy(&generated::run()));',
    '}',
  ].join('\n');
  assert.equal(success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root)), 'loaded\nimported\nran\n');
});

test('a program that is a script with no exports runs from init()', async t => {
  const space = workspace(t);
  space.write('entry.ts', `const names = ['b', 'a'];
    for (const name of [...names].sort()) console.log('hello', name, process.pid > 0);
    export {};`);
  success(space.compile());
  const main = '#![deny(warnings)]\nmod generated;\nfn main() { generated::init(); }\n';
  assert.equal(success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root)),
    'hello a true\nhello b true\n');
});

test('awaited async work of module code', t => loadMatches(t, {
  'entry.ts': `let count = 0;
    async function work(n: number): Promise<void> { await Promise.resolve(); count += n; console.log('work', n); }
    const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
    await work(1);
    await Promise.all([work(2), sleep(2)]);
    await Promise.all([3, 4].map(n => work(n)));
    await work(5).then(() => console.log('then', count));
    async function twice(job: (n: number) => Promise<void>): Promise<void> { await job(6); await job(7); }
    await twice(n => work(n));
    await (count > 0 ? work(8) : sleep(1));
    console.log('sync', count);
    export function run(): string { return String(count); }
    export async function later(): Promise<string> { await null; return 'later ' + count; }`,
}, ['run', 'later']));

test('a script without exports runs the work its module code leaves pending', async t => {
  const space = workspace(t);
  space.write('entry.ts', `let count = 0;
    async function work(n: number): Promise<void> { await Promise.resolve(); count += n; console.log('work', n); }
    void work(1);
    work(2).then(() => console.log('then', count));
    // (Long enough that the immediate runs first even on a busy machine.)
    setTimeout(() => console.log('late', count), 200);
    queueMicrotask(() => console.log('micro', count));
    setImmediate(() => console.log('immediate'));
    console.log('sync', count);
    export {};`);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true, format: 'esm',
    platform: 'node', logLevel: 'silent' });
  const node = spawnSync(process.execPath, ['bundle.mjs'], { cwd: space.root, encoding: 'utf8' });
  success(space.compile());
  const main = '#![deny(warnings)]\nmod generated;\nfn main() { generated::init(); }\n';
  assert.equal(success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root)), success(node));
});

test('a script clears the interval or timeout whose own callback names it', async t => {
  const space = workspace(t);
  space.write('entry.ts', `let ticks = 0;
    const timer = setInterval(() => {
      ticks++;
      console.log('tick', ticks);
      if (ticks === 3) clearInterval(timer);
    }, 2);
    const guard = setTimeout(() => console.log('never'), 5000);
    const done = new Promise<string>(resolve => setTimeout(() => resolve('ok'), 400));
    done.then(value => { clearTimeout(guard); console.log(value); });
    console.log('scheduled');
    export {};`);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true, format: 'esm',
    platform: 'node', logLevel: 'silent' });
  const node = spawnSync(process.execPath, ['bundle.mjs'], { cwd: space.root, encoding: 'utf8' });
  success(space.compile());
  const main = '#![deny(warnings)]\nmod generated;\nfn main() { generated::init(); }\n';
  assert.equal(success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root)), success(node));
});

test('top-level await on I/O and timers', t => loadMatches(t, {
  'entry.ts': `import { readFile, writeFile } from 'node:fs/promises';
    import { value } from './dependency.js';
    await writeFile('waited.txt', 'data');
    const text = await readFile('waited.txt', 'utf8');
    console.log('read', text, value);
    await new Promise<void>(resolve => setTimeout(resolve, 10));
    console.log('after');
    export function run(): string { return text + value; }
    export async function later(): Promise<string> { await null; return text + '!'; }`,
  'dependency.ts': `export const value: string = await Promise.resolve('v');
    console.log('dependency');`,
}, ['run', 'later']));

test('a top-level rejection without an Error keeps its reason', async t => {
  for (const [source, output] of [
    ['await Promise.reject();', 'run: <undefined>\n'],
    ["await Promise.reject('no name');", 'run: <no name>\n'],
  ]) {
    const space = workspace(t);
    space.write('entry.ts', `${source} export function run(): string { return 'a'; }`);
    success(space.compile());
    assert.equal(success(runRust(space.read('generated.rs'), dependencies(space), ['run'], space.root)), output);
  }
});

test('a rejected top-level await fails the import', async t => {
  const space = workspace(t);
  space.write('entry.ts', `console.log('x');
    await Promise.reject(new Error('nope'));
    export function run(): string { return 'a'; }`);
  success(space.compile());
  assert.equal(success(runRust(space.read('generated.rs'), dependencies(space), ['run'], space.root)), 'x\nrun: <Error: nope>\n');
});

test('exported lets are read through getters', async t => {
  const space = workspace(t);
  space.write('entry.ts', `export { total, bump } from './s.js';
    import { names, add } from './s.js';
    export let count = 0;
    let title = 'a';
    export { title, names };
    export let cell: { v: number } = { v: 1 };
    export const events: number[] = [];
    export function step(): string { count++; title += '!'; add('n'); cell = { v: cell.v + 1 }; events.push(count); return 'ok'; }`);
  space.write('s.ts', `export let total = 10;
    export const names: string[] = [];
    export function bump(): void { total += 5; }
    export function add(n: string): void { names.push(n); bump(); }`);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true, format: 'esm', logLevel: 'silent' });
  space.write('show.mjs', `const app = await import('./bundle.mjs');
    const show = () => console.log([app.count, app.title, app.total, app.names.join(), app.cell.v, app.events.join()].join(' '));
    show(); app.step(); show(); app.bump(); show();`);
  const node = spawnSync(process.execPath, ['show.mjs'], { cwd: space.root, encoding: 'utf8' });
  success(space.compile());
  const main = [
    '#![deny(warnings)]',
    '#[allow(dead_code)]',
    'mod generated;',
    'fn text(units: &[u16]) -> String { String::from_utf16_lossy(units) }',
    'fn show() {',
    '    let names: Vec<String> = generated::names().iter().map(|name| text(name)).collect();',
    '    let events: Vec<String> = generated::events().iter().map(|n| format!("{n}")).collect();',
    '    println!("{} {} {} {} {} {}", generated::count(), text(&generated::title()), generated::total(), names.join(","),',
    '        generated::cell().v, events.join(","));',
    '}',
    'fn main() { show(); generated::step(); show(); generated::bump(); show(); }',
  ].join('\n');
  assert.equal(success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root)), success(node));
});

test('a CommonJS entry runs what it requires where the require stands', async t => {
  const space = workspace(t);
  space.write('package.json', '{"type":"commonjs"}');
  space.write('tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2022', strict: true, module: 'NodeNext',
    moduleResolution: 'NodeNext', types: [] } }));
  space.write('entry.cts', `import nested = require('./nested.cjs');
    console.log('entry', nested.value);
    export function get(): number { return nested.value; }`);
  space.write('nested.cts', "export const value = 7; console.log('nested');");
  success(frontEnd(space.root, ['--project', 'tsconfig.json', '--input', 'entry.cts', '--output', 'generated.rs',
    ...(process.env.TS_TO_RUST_TEST_EMITTER ? ['--emitter', process.env.TS_TO_RUST_TEST_EMITTER] : [])]));
  assert.equal(success(runRust(space.read('generated.rs'), dependencies(space), ['get'], space.root)), 'nested\nentry 7\nget: 7\n');
});

test('a promise kept in a constant and awaited by a later statement of the module', t => loadMatches(t, {
  'entry.ts': `const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
    async function load(name: string, ms: number): Promise<string> {
      console.log('start', name);
      await sleep(ms);
      console.log('end', name);
      return name.toUpperCase();
    }
    async function fail(): Promise<string> { await null; throw new Error('nope'); }
    const users = load('users', 20);
    const posts = load('posts', 5);
    console.log('both started');
    const u = await users;
    const p = await posts;
    const third = load('x', 1), fourth = load('y', 2);
    const [a, b] = await Promise.all([third, fourth]);
    const later = load('z', 1).then(v => v + '!');
    console.log(await later);
    const job = fail();
    let message = 'ok';
    try { await job; } catch (e) { message = (e as Error).message; }
    export function run(): string { return [u, p, a, b, message].join(); }`,
}, ['run']));

test('forEach of a host collection runs its callback while the module loads', t => loadMatches(t, {
  'entry.ts': `const keys: string[] = [];
    new URLSearchParams('a=1&b=2').forEach((value, key) => keys.push(key + value));
    console.log(keys.join());
    export function run(): string { return keys.join(); }`,
}, ['run']));

test('module code that init() cannot reproduce fails conversion', t => rejects(t, [
  ['an unawaited promise', `async function work(): Promise<void> { console.log('w'); }
    void work();
    export function run(): string { return 'r'; }`, /this promise is not awaited/u],
  ['a promise a later statement only awaits in a branch', `async function work(): Promise<void> { console.log('w'); }
    const job = work();
    if (Date.now() > 0) await job;
    export function run(): string { return 'r'; }`, /this promise is not awaited/u],
  ['a promise awaited only by a function', `async function work(): Promise<void> { console.log('w'); }
    const job = work();
    export async function run(): Promise<string> { await job; return 'r'; }`, /this promise is not awaited/u],
  ['a promise dropped by a function returning nothing', `async function work(): Promise<void> { console.log('w'); }
    function start(job: () => void): void { job(); }
    console.log('a');
    start(() => work());
    export function run(): string { return 'r'; }`, /this promise is not awaited/u],
  ['a timer left pending', `setTimeout(() => console.log('t'), 5);
    export function run(): string { return 'r'; }`, /this setTimeout is not one an awaited promise settles from/u],
  ['an interval', `const id = setInterval(() => console.log('t'), 5);
    clearInterval(id);
    export function run(): string { return 'r'; }`, /setInterval leaves work pending/u],
  ['an async callback run unawaited', `console.log('a');
    [1].forEach(async n => { await null; console.log(n); });
    export function run(): string { return 'r'; }`, /runs an async function without awaiting it/u],
  ['a callback of I/O', `import { readFile } from 'node:fs';
    readFile('x', () => console.log('read'));
    export function run(): string { return 'r'; }`, /the host may call this after the modules have loaded/u],
  ['a race', `console.log('a');
    await Promise.race([Promise.resolve(1), Promise.resolve(2)]);
    export function run(): string { return 'r'; }`, /leaves the promises that lose pending/u],
  ['a module running while another awaits', `import './a.js';
    console.log('entry');
    export function run(): string { return 'r'; }
    await Promise.resolve();
    import './a.js';`, /./u],
  ['a let read before the code assigns it', `let value: string;
    console.log(String(1));
    function read(): string { return value; }
    console.log(read());
    value = 'x';
    export function run(): string { return value; }`, /assign it first/u],
]));

test('wasm32: module code runs in init() before the export', t => compareWasm(t, `
const names: string[] = [];
function register(name: string): number { names.push(name); return names.length; }
const first = register('a' + (Date.now() > 0));
console.log('loading', first, Math.random() < 1);
export async function main(): Promise<string> {
  register('b');
  await Promise.resolve();
  return names.join() + first;
}
`, 'main'));

test('destructuring with rest and defaults in module code that runs at load', t => loadMatches(t, {
  'entry.ts': `const merged = { host: 'h', port: 1, debug: true, name: 'n' };
    const { debug, name, ...connection } = merged;
    const [primary = 'none', ...others] = ['a', 'b', 'c'];
    const [x, y] = [1, 2];
    const sum = x + y;
    const { a, ...tail } = { a: 1, b: [1, 2], c: 'c' };
    const [{ n }, { m }] = [{ n: 3 }, { m: 5 }];
    console.log('starting', name, debug, connection, others, sum, tail, n, m);
    export function run(): string {
      return JSON.stringify(connection) + String(debug) + primary + others.join() + sum + JSON.stringify(tail) + a + n + m;
    }`,
}, ['run']));

test('a constant set while loading is exported again by another module, and reading it loads the program', async t => {
  const space = workspace(t);
  space.write('table.ts', `export const COUNT = Math.floor(performance.now() * 0) + 3;
    export const LIST: readonly number[] = [COUNT, 2];`);
  space.write('entry.ts', `import { LIST } from './table.js';
    export * from './table.js';
    export { COUNT as total } from './table.js';
    export function sum(): number { return LIST.reduce((sum, value) => sum + value, 0); }`);
  success(space.compile());
  const main = [
    '#![deny(warnings)]',
    'mod generated;',
    'fn main() {',
    '    println!("{} {} {}", *generated::COUNT, *generated::total, generated::LIST.len());',
    '    println!("{}", generated::sum());',
    '}',
  ].join('\n');
  assert.equal(success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root)), '3 3 2\n5\n');
});

// A Rust function holds stack for the temporaries of all its statements at once.
test('many large tables made while loading fit the stack of a small thread', async t => {
  const space = workspace(t);
  const table = index => `export const TABLE${index} = { ${Array.from({ length: 40 }, (_, key) =>
    `k${key}: point('${index}.${key}', ${index} * offset, [${key}, ${key + 1}])`).join(', ')} };`;
  space.write('entry.ts', `interface Point { name: string; at: number; list: number[] }
    const offset = Math.floor(performance.now() * 0) + 2;
    function point(name: string, at: number, list: number[]): Point { return { name, at, list }; }
    ${Array.from({ length: 40 }, (_, index) => table(index)).join('\n')}
    export function run(): string { return [TABLE0.k0.at, TABLE39.k39.at, TABLE39.k39.name, TABLE7.k3.list.length].join(' '); }`);
  success(space.compile());
  const main = [
    '#![deny(warnings)]',
    'mod generated;',
    'fn main() {',
    '    let run = || println!("{}", String::from_utf16_lossy(&generated::run()));',
    '    std::thread::Builder::new().stack_size(512 * 1024).spawn(run).unwrap().join().unwrap();',
    '}',
  ].join('\n');
  assert.equal(success(runRustMain(space.read('generated.rs'), dependencies(space), main, space.root)), '0 78 39.39 2\n');
});

// (`Date.now()` makes the module code run in `init()`.)
test('tables of functions in module code that runs in init() match Node.js', t => compareStrings(t, `
const started = Date.now();
function f(x: number, y: number, z: number): number { return (x & y) | (~x & z); }
function g(x: number, y: number, z: number): number { return x ^ y ^ z; }
const FNS = [f, g] as const;
const INDEX: readonly ((i: number) => number)[] = [(i) => i, (i) => (5 * i + 1) % 16];
const ROUNDS = [0, 1].map(build);
function build(round: number): readonly (readonly [number, number])[] { const at = INDEX[round]!; return Array.from({ length: 3 }, (_, i) => [at(i), round] as const); }
function apply(ops: readonly (readonly [number, number])[], mix: (x: number, y: number, z: number) => number): number { let r = 1; for (const [a, b] of ops) r = mix(r, a, b); return r; }
export function main(): string { if (started < 0) return ''; let o = ''; for (let i = 0; i < 2; i++) o += apply(ROUNDS[i]!, FNS[i]!) + ','; return o + (FNS[0] === f) + (FNS[1] === FNS[0]) + FNS.length; }
`, ['main']));
