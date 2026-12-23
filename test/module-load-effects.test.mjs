// Code that runs while the modules load and changes mutable module state or static fields: what it
// leaves is what the program starts with, as in Node.js.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { compareStrings, rejects, success, workspace } from './support/compare.mjs';

// Each program is a module of its own, so that state does not carry between them.
const programs = {
  'a constructor counting instances': `let id = 0;
    class Item { id: number; constructor() { this.id = ++id; } }
    const a = new Item();
    const b = new Item();
    export function run(): string { return a.id + ',' + b.id + ',' + new Item().id + ',' + id; }`,
  'a static counter': `class A { static n = 0; id: number; constructor() { this.id = ++A.n; } }
    const a = new A();
    export function run(): string { return a.id + ',' + new A().id + ',' + A.n; }`,
  'a static method counting': `class Ids { static n = 0; static next(): number { return ++Ids.n; } }
    const first = Ids.next();
    export function run(): string { return first + ',' + Ids.next() + ',' + Ids.n; }`,
  'a base class and field initializers': `let id = 0;
    class Base { n: number; constructor() { this.n = ++id; } }
    class Derived extends Base { m = ++id; }
    const d = new Derived();
    export function run(): string { return d.n + ',' + d.m + ',' + new Derived().m + ',' + id; }`,
  'calls through an interface and an override': `let id = 0;
    interface Source { next(): number }
    class Counting implements Source { next(): number { return ++id; } }
    class Still { take(): number { return 0; } }
    class Moving extends Still { override take(): number { return ++id; } }
    const source: Source = new Counting();
    const still: Still = new Moving();
    const first = source.next();
    const second = still.take();
    export function run(): string { return [first, second, id].join(); }`,
  'function values in a record': `let id = 0;
    const gen = { next: (): number => ++id };
    const first = gen.next();
    export function run(): string { return first + ',' + gen.next() + ',' + id; }`,
  'a mapped function list': `let id = 0;
    function next(): number { return ++id; }
    const all = [next, next];
    const out = all.map(f => f());
    export function run(): string { return out.join() + ',' + id; }`,
  'module collections filled by initializers': `const seen = new Set<string>();
    const all: number[] = [];
    function register(name: string): string { seen.add(name); return name; }
    function keep(n: number): number { all.push(n); return n; }
    const a = register('a');
    const x = keep(1);
    const y = keep(2);
    export function run(): string {
      const before = [...seen].join() + ':' + all.join();
      register('b');
      keep(3);
      return a + x + y + ' ' + before + ' ' + [...seen].join() + ':' + all.join();
    }`,
  'another name for a collection the program changes': `const all: number[] = [];
    function add(n: number): number { all.push(n); return n; }
    const x = add(5);
    const view = all;
    export function run(): string { add(1); return view.join() + x + ',' + all.length; }`,
  'an argument the callee changes': `class Reg { n = 0; }
    function bump(r: Reg): number { return ++r.n; }
    const reg = new Reg();
    const first = bump(reg);
    const list: number[] = [];
    function add(target: number[], n: number): number { target.push(n); return target.length; }
    const length = add(list, 4);
    export function run(): string { return [first, reg.n, bump(reg), length, list.join(), add(list, 5)].join(); }`,
  'a method of a module object': `class Registry { n = 0; add(): number { return ++this.n; } }
    const registry = new Registry();
    const first = registry.add();
    export function run(): string { return first + ',' + registry.add(); }`,
  'a let set by a call, with no initializer': `let cache: string | undefined;
    function init(): number { cache = 'on'; return 1; }
    const r = init();
    export function run(): string { return r + (cache ?? 'off'); }`,
  'constants computed from state that later changes': `let base = 2;
    const derived = base * 3;
    const list = [base, derived];
    export function run(): string { base = 10; return list.join() + ',' + derived + ',' + base; }`,
  'a chain of constants through a call': `let n = 0;
    function next(): number { return ++n; }
    const first = next();
    const second = next();
    export function run(): string { return [first, second, next()].join(); }`,
  'a default export computed from state': `let count = 2;
    export function bump(): number { count++; return count; }
    const value = count + 1;
    export function run(): string { return value + ',' + bump() + ',' + value; }`,
  'data built from a call that changes state': `let n = 0;
    function next(): number { n += 1; return n; }
    const A = [next()];
    export function run(): string { return A[0]! + n + ',' + next(); }`,
  'top-level statements': `const all: number[] = [];
    function add(n: number): void { all.push(n); }
    for (let i = 0; i < 3; i++) add(i);
    if (all.length > 1) add(100);
    export function run(): string { add(9); return all.join(); }`,
};

for (const [name, source] of Object.entries(programs)) {
  test(`load effects: ${name}`, t => compareStrings(t, source, ['run']));
}

test('load effects of a top-level await', async t => {
  const { root, write, run, compile } = workspace(t);
  const source = `let n = 0;
    async function f(): Promise<void> { n++; }
    await f();
    export function read(): string { return String(n++); }`;
  write('entry.ts', source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true, format: 'esm', logLevel: 'silent' });
  const js = await import(pathToFileURL(join(root, 'bundle.mjs')).href);
  const expected = [js.read(), js.read()];
  success(compile());
  write('main.rs', '#[allow(dead_code)]\nmod generated;\nfn main() { for _ in 0..2 { println!("{}", String::from_utf16_lossy(&generated::read())); } }\n');
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
});

test('load effects across modules', t => compareStrings(t, `import { add, dump, n, bump } from './m.js';
  add('boot');
  const started = bump();
  export function run(): string { add('run'); return dump() + ' ' + n + ',' + started + ',' + bump(); }`, ['run'],
{ 'm.ts': `const items: string[] = [];
  export function add(x: string): void { items.push(x); }
  export function dump(): string { return items.join(); }
  export let n = 0;
  export function bump(): number { return ++n; }
  bump();` }));

test('load effects that cannot be reproduced fail conversion', t => rejects(t, [
  ['an async function called while loading', `let v = 0;
    async function start(): Promise<void> { v = 1; }
    start();
    export function run(): string { return String(v); }`, /calls an async function is unsupported/u],
  ['a rejected async call while loading', `async function main(): Promise<void> { throw new Error('x'); }
    main();
    export function run(): string { return 'a'; }`, /calls an async function is unsupported/u],
]));

test('state holding functions built at load is filled by init()', t => compareStrings(t, `
const handlers: Array<(x: number) => number> = [];
handlers.push(x => x + 1);
export function run(): string { let s = ''; for (const h of handlers) s += h(2); return s; }`, ['run']));

test('numbers and booleans module code sets are used as values anywhere', t => compareStrings(t, `
  const port = Number(process.env.TS_TO_RUST_NOT_SET ?? '8080');
  const debug = process.env.TS_TO_RUST_NOT_SET === '1';
  const workers = Number(process.env.TS_TO_RUST_NOT_SET ?? '4');
  if (Number.isNaN(port) || !Number.isInteger(port) || port <= 0) throw new Error(\`bad port \${port}\`);
  const half = Math.floor(workers / 2);
  export function run(): string {
    return [port, debug, -workers, !debug, workers ** 2, half, Number.isFinite(workers), Math.abs(-port), port % 7,
      debug ? 'd' : 'p', Math.max(workers, 2), Math.sqrt(workers), workers.toFixed(2), String(port), port.toString(16)].join();
  }
`, ['run']));
