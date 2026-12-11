// Packages compiled from source that import other packages compiled from source: TypeScript
// packages (--package-source) importing each other and JavaScript packages (--compile-package),
// and JavaScript packages requiring other installed packages. Each TypeScript package keeps its
// own compiler options and sees the others through their declaration surfaces.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const require = createRequire(import.meta.url);

const APP_OPTIONS = { strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true,
  target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' };
// Strict, without exactOptionalPropertyTypes and noUncheckedIndexedAccess, in Node's module mode.
const LENIENT = { strict: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
  rootDir: 'src', outDir: 'dist', declaration: true };
const STRICT = { ...APP_OPTIONS, rootDir: 'src', outDir: 'dist', declaration: true };

function workspace(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-graph-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text));
  };
  write('app/tsconfig.json', { compilerOptions: APP_OPTIONS, include: ['*.ts'] });
  for (const [path, text] of Object.entries(files)) write(path, text);
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const compile = flags => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return run(process.execPath, [cli, '--project', 'app/tsconfig.json', ...flags,
      '--input', 'app/entry.ts', '--output', 'app/generated.rs', ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, write, run, compile, read: path => readFileSync(join(root, path), 'utf8') };
}

// A TypeScript package `name` in `dir` with its own options, exporting its `src/index.ts`.
function tsPackage(dir, name, options, sources) {
  const files = {
    [`${dir}/tsconfig.json`]: { compilerOptions: options, include: ['src/**/*.ts'] },
    [`${dir}/package.json`]: { name, type: 'module', exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } } },
  };
  for (const [path, text] of Object.entries(sources)) files[`${dir}/src/${path}`] = text;
  return files;
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

// Runs each named `(): string` export of app/entry.ts with Node (TypeScript packages bundled
// from their sources, JavaScript packages as installed) and as compiled Rust, and compares.
async function compareWithNode(space, flags, names, alias = {}) {
  const { root, write, run, compile } = space;
  await build({ absWorkingDir: root, entryPoints: ['app/entry.ts'], outfile: 'bundle.cjs', bundle: true,
    platform: 'node', format: 'cjs', logLevel: 'silent',
    alias: Object.fromEntries(Object.entries(alias).map(([name, path]) => [name, join(root, path)])) });
  const js = require(join(root, 'bundle.cjs'));
  const expected = names.map(name => JSON.stringify(js[name]()));
  success(compile(flags));
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    '#[path = "app/generated.rs"]',
    'mod generated;',
    'fn show(units: Vec<u16>) -> String { format!("{:?}", String::from_utf16_lossy(&units)) }',
    'fn main() {',
    ...names.map(name => `    println!("{}", show(generated::${name}()));`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
}

// `@demo/base`: strict options, a class and a record type.
const BASE = {
  'shapes.ts': `
export interface Point { x: number; y: number; label?: string }
export function point(x: number, y: number): Point { return { x, y }; }
export function show(p: Point): string { return '(' + p.x + ',' + p.y + (p.label === undefined ? '' : ' ' + p.label) + ')'; }
export class Tally {
  private items: string[] = [];
  add(item: string): number { this.items.push(item); return this.items.length; }
  joined(): string { return this.items.join('+'); }
}
`,
  'index.ts': "export { point, show, Tally } from './shapes.js';\nexport type { Point } from './shapes.js';\n",
};

// `@demo/mid`: lenient options (an explicit undefined in an optional field, unchecked indexing),
// importing `@demo/base` by name.
const MID = {
  'index.ts': `import { point, show, Tally, type Point } from '@demo/base';
export function labelled(x: number, label: string | undefined): Point {
  const p = point(x, x * 2);
  return { x: p.x, y: p.y, label };
}
export function first(points: Point[]): string {
  const p = points.find(q => q.x > 0);
  return p ? show(p) : 'none';
}
export function tally(words: string[]): Tally {
  const t = new Tally();
  for (const word of words) t.add(word);
  return t;
}
export { show };
`,
};

test('a chain of TypeScript packages under their own options matches Node', async t => {
  const space = workspace(t, {
    ...tsPackage('base', '@demo/base', STRICT, BASE),
    ...tsPackage('mid', '@demo/mid', LENIENT, MID),
    'app/entry.ts': `import { first, labelled, show, tally } from '@demo/mid';
import { point, Tally } from '@demo/base';
export function shapes(): string {
  return show(labelled(3, 'p')) + ' ' + show(labelled(4, undefined)) + ' ' + first([point(1, 2)]) + ' ' + first([]);
}
export function counts(): string {
  const t: Tally = tally(['a', 'b']);
  return t.joined() + ':' + t.add('c') + ':' + t.joined();
}
`,
  });
  await compareWithNode(space, ['--package-source', '@demo/base=base', '--package-source', '@demo/mid=mid'], ['shapes', 'counts'],
    { '@demo/base': 'base/src/index.ts', '@demo/mid': 'mid/src/index.ts' });
});

// `kit`: an untyped CommonJS package that requires another installed package, `kit-core`,
// which requires `kit-util` from its own nested node_modules.
const KIT = {
  'kit/package.json': { name: 'kit', main: 'index.js', types: 'index.d.ts' },
  'kit/index.d.ts': `export declare class Stack { constructor(); push(item: string): number; top(): string | undefined; }
export declare function describe(text: string): string;
`,
  'kit/index.js': `'use strict';
var core = require('kit-core');
function Stack() { this.items = []; }
Stack.prototype.push = function (item) { this.items.push(core.wrap(item)); return this.items.length; };
Stack.prototype.top = function () { return this.items.length ? this.items[this.items.length - 1] : 'empty'; };
function describe(text) { return core.shout(text) + core.SEP + core.repeat(text, 2); }
exports.Stack = Stack;
exports.describe = describe;
`,
  'kit-core/package.json': { name: 'kit-core', main: 'lib/core.js' },
  'kit-core/lib/core.js': `'use strict';
var util = require('kit-util');
function wrap(text) { return '[' + text + ']'; }
function shout(text) { return util.upper(text) + '!'; }
function repeat(text, n) { var out = ''; for (var i = 0; i < n; i++) out += text; return out; }
exports.SEP = util.SEP;
exports.wrap = wrap;
exports.shout = shout;
exports.repeat = repeat;
`,
  'kit-core/node_modules/kit-util/package.json': { name: 'kit-util', exports: { '.': { require: './util.js' } } },
  'kit-core/node_modules/kit-util/util.js': `'use strict';
function upper(text) { return text.toUpperCase(); }
exports.SEP = ' / ';
exports.upper = upper;
`,
};
const installed = files => Object.fromEntries(Object.entries(files).map(([path, text]) => [`app/node_modules/${path}`, text]));

test('a JavaScript package requiring installed packages compiles with them from source', async t => {
  const space = workspace(t, {
    ...installed(KIT),
    'app/entry.ts': `import { describe, Stack } from 'kit';
export function stack(): string {
  const s = new Stack();
  const empty = s.top();
  s.push('a');
  return empty + ' ' + s.push('b') + ' ' + s.top();
}
export function text(): string { return describe('hey'); }
`,
  });
  await compareWithNode(space, ['--compile-package', 'kit'], ['stack', 'text']);
});

test('a TypeScript package importing a JavaScript package compiled from source matches Node', async t => {
  const space = workspace(t, {
    ...installed(KIT),
    ...tsPackage('app/mid', '@demo/mid', LENIENT, {
      'index.ts': `import { describe, Stack } from 'kit';
export function shout(words: string[]): string {
  const s = new Stack();
  for (const word of words) s.push(describe(word));
  return s.top() ?? '-';
}
`,
    }),
    'app/entry.ts': `import { shout } from '@demo/mid';
import { describe } from 'kit';
export function run(): string { return shout(['a', 'b']) + ' ' + describe('c'); }
`,
  });
  await compareWithNode(space, ['--package-source', '@demo/mid=app/mid', '--compile-package', 'kit'], ['run'],
    { '@demo/mid': 'app/mid/src/index.ts' });
});

test('package graphs that cannot compile fail closed', async t => {
  const cases = [
    ['packages importing each other in a cycle', {
      ...tsPackage('one', 'one', LENIENT, { 'index.ts': "import { b } from 'two';\nexport function a(): number { return b() + 1; }\n" }),
      ...tsPackage('two', 'two', LENIENT, { 'index.ts': "import { a } from 'one';\nexport function b(): number { return 1; }\nexport { a };\n" }),
      'app/entry.ts': "import { a } from 'one';\nexport function run(): number { return a(); }\n",
    }, ['--package-source', 'one=one', '--package-source', 'two=two'], /packages compiled from source import each other in a cycle: one -> two -> one/u],
    ['a package importing a package that is not compiled from source', {
      ...tsPackage('one', 'one', LENIENT, { 'index.ts': "import { b } from 'two';\nexport function a(): number { return b() + 1; }\n" }),
      ...tsPackage('two', 'two', LENIENT, { 'index.ts': 'export function b(): number { return 1; }\n' }),
      'app/entry.ts': "import { a } from 'one';\nexport function run(): number { return a(); }\n",
    }, ['--package-source', 'one=one'], /package one .* does not type-check under its own options:\n.*TS2307: Cannot find module 'two'/u],
    ['a JavaScript package requiring a package that is not installed', {
      'app/node_modules/lone/package.json': { name: 'lone', main: 'index.js' },
      'app/node_modules/lone/index.js': "var other = require('other');\nexports.x = function () { return other.x; };\n",
      'app/entry.ts': "import { x } from 'lone';\nexport function run(): number { return x(); }\n",
    }, ['--compile-package', 'lone'], /index\.js:1:13: package dependency other cannot be compiled: --compile-package other: package is not installed/u],
    ['packages selected together sharing a dependency', {
      ...installed(KIT),
      'app/entry.ts': "import { describe } from 'kit';\nimport { wrap } from 'kit-core';\nexport function run(): string { return wrap(describe('a')); }\n",
    }, ['--compile-package', 'kit', '--compile-package', 'kit-core'], /--compile-package kit-core: kit-core is also compiled with kit/u],
  ];
  await Promise.all(cases.map(([label, files, flags, expected]) => t.test(label, child => {
    const space = workspace(child, files);
    const result = space.compile(flags);
    assert.notEqual(result.status, 0, 'expected a conversion error');
    assert.match(result.stderr, expected);
  })));
});

// `dual`: a package with a browser build (the default `require` export and a legacy `browser`
// field) and a Node build that feature-tests `worker_threads` at load time, like fflate.
const DUAL = {
  'dual/package.json': { name: 'dual', main: './lib/browser.js', types: './index.d.ts', browser: { './lib/node.js': './lib/browser.js' },
    exports: { '.': { node: { require: { types: './index.d.ts', default: './lib/node.js' }, default: './lib/node.js' },
      default: './lib/browser.js' } } },
  'dual/index.d.ts': 'export declare function mode(): string;\nexport declare function spawn(code: string): number;\n',
  'dual/lib/browser.js': "exports.mode = function () { return 'browser'; };\n",
  'dual/lib/node.js': `"use strict";
var _a;
var Worker;
try {
    (_a = require('worker_threads'), Worker = _a.Worker);
}
catch (e) {
}
var missing = typeof document === 'undefined';
var hasWorkers = typeof Worker === 'function' && missing;
function run(code) {
    var w = new Worker(code, { eval: true });
    return 1;
}
function mode() { return hasWorkers ? 'node with workers' : 'node'; }
function spawn(code) { return run(code); }
exports.mode = mode;
exports.spawn = spawn;
`,
};

test('a JavaScript package compiles its Node build, and its worker path fails only where it is used', async t => {
  const space = workspace(t, {
    ...installed(DUAL),
    'app/entry.ts': "import { mode } from 'dual';\nexport function run(): string { return mode(); }\n",
  });
  await compareWithNode(space, ['--compile-package', 'dual'], ['run']);
  space.write('app/entry.ts', "import { spawn } from 'dual';\nexport function run(): number { return spawn('0'); }\n");
  const result = space.compile(['--compile-package', 'dual']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /dual[\\/]lib[\\/]node\.js:3:5: Worker holds the Node\.js built-in worker_threads\.Worker, which compiled code does not provide/u);
});

// Load-time feature tests of an environment see what Node.js has: a global Node.js does not
// define is missing (`typeof` gives 'undefined', a read throws a ReferenceError), and
// `new Object()` and `Boolean(x)` behave as in JavaScript.
test('load-time feature tests see the Node.js environment and match Node', async t => {
  const space = workspace(t, {
    ...installed({
      'probe/package.json': { name: 'probe', main: 'index.js', types: 'index.d.ts' },
      'probe/index.d.ts': 'export declare function report(): string;\n',
      'probe/index.js': `"use strict";
var hasDocument = typeof document !== 'undefined';
var installed = 'no';
try {
  if (window.navigator) installed = 'window';
} catch (e) {
  installed = e instanceof ReferenceError ? 'reference error' : 'other error';
}
function Base() {}
Base.prototype = new Object();
Base.prototype.kind = 'base';
var flags = [Boolean(''), Boolean('x'), Boolean(0), Boolean(new Object())];
function report() { return String(hasDocument) + ' ' + installed + ' ' + new Base().kind + ' ' + flags.join(','); }
exports.report = report;
`,
    }),
    'app/entry.ts': "import { report } from 'probe';\nexport function run(): string { return report(); }\n",
  });
  await compareWithNode(space, ['--compile-package', 'probe'], ['run']);
});

// `umd`: a module whose whole body is a function called once with its `exports` (xpath's
// "non-node wrapper"), building a sparse table at load time and keeping a warn-once flag.
const UMD = {
  'umd/package.json': { name: 'umd', main: 'umd.js', types: 'umd.d.ts' },
  'umd/umd.d.ts': `export declare class Parser { constructor(); run(op: number, a: number, b: number): number; }
export declare function evaluate(op: number, a: number, b: number): number;
export declare function legacy(): number;
`,
  'umd/umd.js': `// non-node wrapper
var umd = (typeof exports === 'undefined') ? {} : exports;

(function (exports) {
    "use strict";

    var warned = false;

    function Parser() {
        this.init();
    }
    Parser.prototype = new Object();
    Parser.prototype.constructor = Parser;
    Parser.prototype.init = function () {
        this.offset = 100;
    };
    Parser.prototype.run = function (op, a, b) {
        var name = NAMES[op];
        var offset = this.offset === undefined ? 0 : this.offset;
        return name === 'add' ? a + b + offset : name === 'mul' ? a * b + offset : -1;
    };

    // A sparse table built at load time, read back by load-time code.
    var table = [];
    table[3] = 'add';
    table[5] = 'mul';
    var NAMES = table.map(function (name) { return name; }).concat(['', '']).slice(0, 6).join(',').split(',');
    var known = table.length + (table[1] === undefined ? 10 : 0) + Object.keys(table).length;

    function evaluate(op, a, b) {
        return new Parser().run(op, a, b) + known;
    }
    function legacy() {
        if (!warned) {
            warned = true;
        }
        return 1;
    }

    exports.Parser = Parser;
    exports.evaluate = evaluate;
    exports.legacy = legacy;
})(umd);
`,
};

test('a module wrapped in a function called with its exports compiles as its body and matches Node', async t => {
  const space = workspace(t, {
    ...installed(UMD),
    'app/entry.ts': `import { evaluate, Parser } from 'umd';
export function run(): string {
  const p = new Parser();
  return evaluate(3, 2, 5) + ' ' + evaluate(5, 2, 5) + ' ' + evaluate(4, 2, 5) + ' ' + p.run(3, 1, 1);
}
`,
  });
  await compareWithNode(space, ['--compile-package', 'umd'], ['run']);
  // Mutable module state (the warn-once flag) fails only where the program reaches it.
  space.write('app/entry.ts', "import { legacy } from 'umd';\nexport function run(): number { return legacy(); }\n");
  const result = space.compile(['--compile-package', 'umd']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /umd\.js:7:9: mutable module state is unsupported: warned/u);
});
