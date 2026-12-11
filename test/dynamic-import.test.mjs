import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { rejects, success, workspace } from './support/compare.mjs';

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

test('import() settles when Node 24 settles it', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', ENTRY);
  for (const [path, text] of Object.entries(MODULES)) write(path, text);
  const names = ['first', 'joined', 'again'];
  if (process.versions.node.split('.')[0] === '24') {
    // The program as ES modules, the JavaScript TypeScript emits for it.
    const out = join(root, 'esm');
    mkdirSync(out);
    writeFileSync(join(out, 'package.json'), '{"type":"module"}');
    const files = ['entry.ts', ...Object.keys(MODULES)].map(file => join(root, file));
    ts.createProgram(files, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, outDir: out }).emit();
    const entry = await import(pathToFileURL(join(out, 'entry.js')).href);
    const traces = [];
    for (const name of names) traces.push(`${name}: ${(await entry[name]()).trimEnd()}`);
    assert.deepEqual(traces, EXPECTED);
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
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), EXPECTED);
});

const USE = "export async function f(): Promise<number> {\n";
test('import() that cannot settle exactly fails at conversion', t => rejects(t, [
  ['a computed specifier', `const P = './entry.js';\n${USE}const m = await import(P); return m.N; }\nexport const N = 1;`,
    /dynamic import\(\) needs one string literal specifier/u],
  ['a promise used as a value', `${USE}return import('./entry.js').then(m => m.N); }\nexport const N = 1;`,
    /import\(\) is supported as `const m = await import\(\.\.\.\)`/u],
  ['a namespace as a value', `function g(m: { N: number }): number { return m.N; }\n${USE}const m = await import('./entry.js'); return g(m); }\nexport const N = 1;`,
    /module namespace object used as a value is unsupported/u],
  ['a direct member call', `export function g(): number { return 1; }\n${USE}return (await import('./entry.js')).g(); }`,
    /calling a member of an import\(\) result directly is unsupported/u],
  ['a destructured mutable export', `export let n = 1;\n${USE}const { n: v } = await import('./entry.js'); return v; }`,
    /destructuring takes the value the mutable export n has at that time/u],
  ['a namespace that is a thenable', `export function then(): void {}\n${USE}await import('./entry.js'); return 1; }`,
    /import\(\) of a module that exports then is unsupported/u],
]));

test('import() of modules whose loading order is unknown fails at conversion', async t => {
  const { write, compile } = workspace(t);
  const check = (modules, pattern) => {
    for (const [path, text] of Object.entries(modules)) write(path, text);
    const result = compile();
    assert.notEqual(result.status, 0, 'expected a conversion error');
    assert.match(result.stderr, pattern);
  };
  // b.ts is loaded by import('./a.js') too: which import runs first decides when b's settles.
  check({
    'entry.ts': "export async function f(): Promise<number> { const { A } = await import('./a.js'); const { B } = await import('./b.js'); return A + B; }\n",
    'a.ts': "import { B } from './b.js';\nexport const A = B + 1;\n",
    'b.ts': 'export const B = 1;\n',
  }, /import\(\) of b\.ts, which import\(\) of a\.ts also loads, is unsupported/u);
  // Top-level code runs when the import loads the module.
  check({
    'entry.ts': "export async function f(): Promise<number> { const { A } = await import('./a.js'); return A.length; }\n",
    'a.ts': 'export const A: number[] = [];\nfor (let i = 0; i < 3; i++) A.push(i);\n',
    'b.ts': '',
  }, /top-level code of a module that import\(\) loads is unsupported/u);
});
