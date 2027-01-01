// JavaScript packages on a Node.js host: load-time evaluation of the host's globals
// (`process`, host functions and constructors), require cycles, Node.js built-in modules
// compiled from npm packages (the built-in map), and module shapes found in the evaluated
// heap (exports assembled at load time, the guard for calls without `new`).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';
import { build } from 'esbuild';
import { builtinPackageMap, loadPackage } from '../src/js-packages.mjs';
import { evaluatePackage, JsHost, JsObject, NODE_VERSION, ownKeys } from '../src/js-eval.mjs';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const repository = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);

// A project whose node_modules holds the given packages ({ name: { path: text } }).
function project(t, packages) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-nodehost-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, files] of Object.entries(packages)) {
    for (const [path, text] of Object.entries(files)) {
      const target = join(root, 'node_modules', name, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
  }
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext',
    moduleResolution: 'Bundler' }, include: ['*.ts'] }));
  return root;
}

const manifest = name => JSON.stringify({ name, version: '1.0.0', main: 'index.js' });

function evaluate(root, name, overrides) {
  const pkg = loadPackage(name, root, undefined, { builtinPackages: builtinPackageMap(overrides) });
  const heap = evaluatePackage(pkg, file => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));
  return { pkg, heap, exports: file => heap.modules.get(file).module.props.get('exports').value };
}

const failure = (heap, file) => heap.modules.get(file).failure?.message;

test('load time sees a Node.js host: process, host functions and host constructors', t => {
  const root = project(t, { host: {
    'package.json': manifest('host'),
    'index.js': [
      "'use strict';",
      "exports.kinds = [typeof process, typeof Buffer, typeof Promise, typeof setImmediate, typeof Reflect, typeof self, typeof global].join(',');",
      'exports.version = process.version;',
      'exports.node = process.versions.node;',
      "exports.old = process.version.indexOf('v0.') === 0;",
      'exports.browser = process.browser;',
      'exports.tick = typeof process.nextTick;',
      'var P = typeof Promise !== "undefined" ? Promise : null;',
      'exports.hasPromise = !!P && typeof P.resolve === "function" && P.missing === undefined;',
      'exports.sameBuffer = require("buffer").Buffer === Buffer && global.Buffer === Buffer && globalThis.Promise === P;',
      'exports.immediate = !!global.setImmediate;',
      'var buffer = new ArrayBuffer(0);',
      'exports.blob = new Blob([buffer], { type: "application/zip" }).size === 0;',
      'var table = new Uint8Array(4);',
      'for (var i = 0; i < 4; i++) table[i] = i * 70;',
      'exports.table = [table[0], table[3], table.length, Uint8Array.BYTES_PER_ELEMENT];',
      'exports.holes = Array(3).length + new Array(2).length + Array(1, 2).length;',
      'exports.alloc = String.fromCharCode.apply(null, Buffer.alloc(2)).length + "," + Buffer.isBuffer(Buffer.from([1])) + "," + ArrayBuffer.isView(table);',
      'exports.registered = Symbol.for("a.b") === Symbol.for("a.b");',
      'var toString = {}.toString;',
      'exports.opaque = typeof toString;',
      'function Writable() {}',
      'var realHasInstance = Function.prototype[Symbol.hasInstance];',
      'exports.real = typeof realHasInstance;',
      'Object.defineProperty(Writable, Symbol.hasInstance, { value: function (object) { return object === 1; } });',
      'exports.custom = [1 instanceof Writable, new Writable() instanceof Writable].join(",");',
    ].join('\n'),
  } });
  // `buffer` is Node.js's own module by default (the npm `buffer` package's load-time feature
  // test makes a Uint8Array subclass, which fails closed).
  const { heap, exports, pkg } = evaluate(root, 'host');
  assert.equal(failure(heap, pkg.entry), undefined);
  const value = exports(pkg.entry);
  const read = key => value.props.get(key).value;
  const node = require(join(root, 'node_modules', 'host'));
  // What Node.js gives, the Node.js version aside (the compiled program's is NODE_VERSION).
  for (const key of ['kinds', 'old', 'browser', 'tick', 'hasPromise', 'sameBuffer', 'immediate', 'blob', 'holes', 'alloc', 'registered', 'opaque', 'real', 'custom']) {
    assert.deepEqual(read(key), node[key], key);
  }
  assert.deepEqual(read('table'), node.table);
  assert.equal(read('version'), NODE_VERSION);
  assert.equal(read('node'), NODE_VERSION.slice(1));
});

test('host state of the machine that runs the program fails closed at load time', t => {
  const cases = [
    ['exports.x = Object.keys(process.env);', /enumerating process\.env at load time is unsupported/u],
    ["process.env.FOO = 'x';", /writing process\.env at load time is unsupported/u],
    ['exports.x = process.platform;', /process\.platform is state of the machine the program runs on/u],
    ['exports.x = Promise.resolve(1);', /the host function Promise\.resolve cannot run at load time/u],
    ['exports.x = new Map();', /the host function Map cannot run at load time/u],
    ['exports.x = Function("return this")();', /Function\(\) compiles source text at run time/u],
    ['exports.x = new DataView(new ArrayBuffer(2)).getUint8;', /the member getUint8 of a host DataView is unsupported/u],
  ];
  for (const [line, message] of cases) {
    const root = project(t, { bad: { 'package.json': manifest('bad'), 'index.js': `'use strict';\n${line}\n` } });
    const { heap, pkg } = evaluate(root, 'bad');
    assert.match(failure(heap, pkg.entry) ?? '', message, line);
  }
});

test('a require cycle gives the exports a module has so far, as Node.js does', t => {
  const root = project(t, { cycle: {
    'package.json': manifest('cycle'),
    'index.js': "'use strict';\nexports.early = 1;\nvar other = require('./other');\nexports.late = 2;\nexports.seen = other.seen;\nexports.call = function () { return other.read(); };\n",
    'other.js': "'use strict';\nvar index = require('./index');\nexports.seen = Object.keys(index).join(',');\nexports.read = function () { return index.late; };\n",
  } });
  const { heap, pkg, exports } = evaluate(root, 'cycle');
  assert.equal(failure(heap, pkg.entry), undefined);
  assert.equal(exports(pkg.entry).props.get('seen').value, require(join(root, 'node_modules', 'cycle')).seen);
  assert.equal(exports(pkg.entry).props.get('seen').value, 'early');
});

test('environment variables read while loading are read as unset and recorded where they were read', t => {
  const root = project(t, { env: { 'package.json': manifest('env'), 'index.js': [
    "'use strict';",
    "exports.disabled = process.env.READABLE_STREAM === 'disable';",
    "exports.debug = process.env['NODE_DEBUG'] || '';",
    "exports.has = 'HOME_X' in process.env || Object.prototype.hasOwnProperty.call(process.env, 'OTHER_X');",
  ].join('\n') } });
  const { heap, pkg, exports } = evaluate(root, 'env');
  assert.equal(failure(heap, pkg.entry), undefined);
  const read = key => exports(pkg.entry).props.get(key).value;
  assert.deepEqual([read('disabled'), read('debug'), read('has')], [false, '', false]);
  assert.deepEqual([...new Set(heap.environment.map(({ name }) => name))], ['READABLE_STREAM', 'NODE_DEBUG', 'HOME_X', 'OTHER_X']);
});

// The evaluated heap of a whole package against what Node.js builds: own keys, attributes and
// values; host functions stored at load time are the host's own.
function compareHeap(heap, files) {
  let compared = 0;
  function compare(path, real, ours, depth) {
    compared++;
    if (real === null || typeof real !== 'object' && typeof real !== 'function') {
      if (typeof real === 'symbol') assert.equal(typeof ours, 'symbol', path);
      else assert.ok(Object.is(real, ours), path);
      return;
    }
    if (ours?.opaque) {
      assert.equal(ours.opaque, real, path);
      return;
    }
    if (ours instanceof JsHost) {
      assert.deepEqual(ours.host, real, path);
      return;
    }
    if (Array.isArray(real)) {
      assert.ok(Array.isArray(ours), path);
      assert.equal(ours.length, real.length, path);
      real.forEach((item, index) => compare(`${path}[${index}]`, item, ours[index], depth + 1));
      return;
    }
    assert.ok(ours instanceof JsObject, path);
    if (depth > 4) return;
    const hidden = typeof real === 'function' ? ['length', 'name', 'prototype', 'arguments', 'caller'] : [];
    const keys = Reflect.ownKeys(real).filter(key => !hidden.includes(key));
    assert.deepEqual(ownKeys(ours).filter(key => !hidden.includes(key)).map(String), keys.map(String), path);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(real, key);
      const prop = ours.props.get(key);
      assert.deepEqual([prop.enumerable, prop.configurable, prop.writable], [descriptor.enumerable, descriptor.configurable, descriptor.writable],
        `${path}.${String(key)}`);
      if ('value' in descriptor) compare(`${path}.${String(key)}`, descriptor.value, prop.value, depth + 1);
    }
    if (typeof real === 'function' && real.prototype) compare(path + '.prototype', real.prototype, ours.props.get('prototype').value, depth + 1);
  }
  for (const file of files) {
    const state = heap.modules.get(file);
    assert.equal(state.status, 'done', file);
    compare(file, require(file), state.module.props.get('exports').value, 0);
  }
  return compared;
}

test('evaluated initialization of pako and events matches Node', () => {
  // pako (installed with jszip): typed-array tables, `Array(n)` filled at load time, exports
  // assembled with `assign`; events: feature tests of `Reflect`, `Number.isNaN` and `Symbol`.
  for (const name of ['pako', 'events']) {
    const pkg = loadPackage(name, repository);
    const heap = evaluatePackage(pkg, file => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));
    assert.ok(compareHeap(heap, [...pkg.modules.keys()]) > 50, name);
  }
});

test('Node.js built-in modules compile from the npm packages of the built-in map', t => {
  const root = project(t, { uses: {
    'package.json': manifest('uses'),
    'index.js': "'use strict';\nvar EventEmitter = require('events').EventEmitter;\nvar fs = require('node:fs');\nexports.E = EventEmitter;\n",
  } });
  const pinned = realpath => realpath.split(/[\\/]node_modules[\\/]/u).at(-1).split(/[\\/]/u)[0];
  const loaded = loadPackage('uses', root);
  const entry = loaded.modules.get(loaded.entry);
  // `events` is the pinned npm package (compiled from source); `fs` stays Node.js's own.
  assert.equal(pinned(entry.requires.get('events')), 'events');
  assert.equal(entry.builtins.get('node:fs'), 'fs');
  assert.ok([...loaded.packages.values()].includes('events'));
  // `--builtin-package events=` keeps the built-in; `NAME=PACKAGE` replaces an entry.
  const kept = loadPackage('uses', root, undefined, { builtinPackages: builtinPackageMap(['events=']) });
  assert.equal(kept.modules.get(kept.entry).builtins.get('events'), 'events');
  assert.deepEqual([...builtinPackageMap().entries()].sort(),
    [['events', 'events'], ['stream', 'stream-browserify'], ['string_decoder', 'string_decoder'], ['util', 'util']]);
  assert.deepEqual([...builtinPackageMap(['node:util=util', 'stream=readable-stream', 'buffer=buffer']).entries()].sort(),
    [['buffer', 'buffer'], ['events', 'events'], ['stream', 'readable-stream'], ['string_decoder', 'string_decoder'], ['util', 'util']]);
  assert.throws(() => builtinPackageMap(['left-pad=x']), /Node\.js built-in module NAME/u);
  assert.throws(() => builtinPackageMap(['events']), /NAME=PACKAGE/u);
  // A mapped package requiring the built-in it stands for has no module to load: with
  // stream=readable-stream, the pinned readable-stream requires `stream`, which maps to it.
  const wants = project(t, { wants: { 'package.json': manifest('wants'), 'index.js': "module.exports = require('stream');\n" } });
  assert.throws(() => loadPackage('wants', wants, wants, { builtinPackages: builtinPackageMap(['stream=readable-stream']) }),
    /readable\.js:1:14: require\('stream'\) is the Node\.js built-in stream, which compiles from the package readable-stream \(see --builtin-package\); readable-stream requires it itself/u);
});

test('exports assembled at load time and constructors callable without new match JavaScript', async t => {
  const root = project(t, { kit: {
    'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function twice(v: number): number;\nexport declare const LIMIT: number;\n'
      + 'export declare class Weird { constructor(v: number); get(): number; }\n',
    'common.js': [
      "'use strict';",
      'exports.assign = function (target) {',
      '\tfor (var i = 1; i < arguments.length; i++) {',
      '\t\tvar source = arguments[i];',
      '\t\tfor (var key in source) target[key] = source[key];',
      '\t}',
      '\treturn target;',
      '};',
    ].join('\n'),
    'box.js': [
      "'use strict';",
      'function Box(value) {',
      '\tif (!(this instanceof Box)) return new Box(value);',
      '\tthis.value = value;',
      '}',
      'Box.prototype.twice = function () { return this.value * 2; };',
      'function twice(value) { return new Box(value).twice(); }',
      'exports.twice = twice;',
      // A constructor returning a value: it fails only where the program reaches it.
      'function Weird(v) {',
      '\tif (v > 1) return { v: v };',
      '\tthis.v = v;',
      '}',
      'Weird.prototype.get = function () { return this.v; };',
      'exports.Weird = Weird;',
    ].join('\n'),
    'index.js': [
      "'use strict';",
      "var assign = require('./common').assign;",
      "var box = require('./box');",
      'var kit = {};',
      'assign(kit, box, { LIMIT: 7 });',
      'module.exports = kit;',
    ].join('\n'),
  } });
  assert.equal(await matchesNode(root, "import { twice, LIMIT } from 'kit';\nexport function main(): string { return twice(21) + ' ' + LIMIT; }\n",
    'kit'), '42 7');
  writeFileSync(join(root, 'entry.ts'), "import { Weird } from 'kit';\nexport function main(): number { return new Weird(1).get(); }\n");
  const reached = spawnSync(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    '--compile-package', 'kit'], { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
  assert.notEqual(reached.status, 0);
  assert.match(reached.stderr, /box\.js:\d+:\d+: a constructor function that returns a value is unsupported/u);
});

test('a module that is one constructor function (module.exports = F) is its default export and matches JavaScript', async t => {
  const root = project(t, { counter: {
    'package.json': JSON.stringify({ name: 'counter', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': [
      'declare class Counter {',
      '	constructor(start?: number);',
      '	add(n: number): Counter;',
      '	value(): number;',
      '	static make(start: number): Counter;',
      '	static version: string;',
      '}',
      'export = Counter;',
    ].join('\n'),
    'index.js': [
      "'use strict';",
      'function Counter(start) {',
      '	if (!(this instanceof Counter)) return new Counter(start);',
      '	this.count = start || 0;',
      '}',
      'Counter.prototype.add = function (n) { this.count += n; return this; };',
      'Counter.prototype.value = function () { return this.count; };',
      'Counter.make = function (start) { return new Counter(start); };',
      "Counter.version = '1.2.3';",
      'module.exports = Counter;',
    ].join('\n'),
  } });
  // The `export =` declarations seed the default export (constructor, methods and statics).
  assert.equal(await matchesNode(root, [
    "import { default as Counter } from 'counter';",
    "import type CounterType from 'counter';",
    'function read(c: CounterType): number { return c.value(); }',
    'export function main(): string {',
    '\tconst c = new Counter(2).add(3);',
    "\treturn read(c) + ' ' + Counter.make(5).add(1).value() + ' ' + Counter.version + ' ' + new Counter().value();",
    '}',
  ].join('\n'), 'counter'), '5 6 1.2.3 0');
});

// Compile entry.ts (with the package compiled from source), run it in Rust and in Node (bundled
// with the real package); both print `main()`. Returns what Node printed.
async function matchesNode(root, source, name) {
  writeFileSync(join(root, 'entry.ts'), source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = String(require(join(root, 'bundle.cjs')).main());
  const run = (command, args) => spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  const compiled = run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    '--single-file', '--compile-package', name, ...(emitter ? ['--emitter', emitter] : [])]);
  assert.equal(compiled.status, 0, compiled.stderr);
  writeFileSync(join(root, 'main.rs'), '#[allow(dead_code)]\nmod generated;\nfn main() { println!("{}", String::from_utf16(&generated::main()).unwrap()); }\n');
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  const built = run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]);
  assert.equal(built.status, 0, built.stderr);
  assert.equal(run(executable, []).stdout.trim(), expected);
  return expected;
}

// Methods that all call each other (by name) from inside a bounds-checked loop: what each may
// change is found over the call graph once, not once per path through it (which took minutes).
test('inference over a densely cyclic call graph ends, and a time budget fails closed naming the function', t => {
  const names = Array.from({ length: 14 }, (_, i) => 'm' + i);
  const methods = names.map(name => [
    `Ring.prototype.${name} = function (n) {`,
    '  if (n <= 0) return 0;',
    '  var total = 0;',
    '  for (var i = 0; i < this.items.length; i++) {',
    `    total += this.items[i] + ${names.map(other => `this.${other}(n - 1)`).join(' + ')};`,
    '  }',
    '  return total;',
    '};',
  ].join('\n'));
  const root = project(t, { ring: {
    'package.json': manifest('ring'),
    'index.js': ["'use strict';", 'function Ring() { this.items = [1, 2]; }', ...methods, 'exports.Ring = Ring;'].join('\n'),
  } });
  const infer = env => spawnSync(process.execPath, [cli, 'infer', '--package', 'ring', '--from', root],
    { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true, env: { ...process.env, ...env } });
  const done = infer({});
  assert.ifError(done.error);
  assert.equal(done.status, 0, done.stderr);
  const stuck = infer({ TSR_INFER_BUDGET_MS: '1' });
  assert.notEqual(stuck.status, 0);
  assert.match(stuck.stderr, /type inference exceeds its time budget \(1 ms, round \d+\) in [\w$.]+ \(ring\/index\.js:\d+\)/u);
});

// A package that picks its output prefix from the environment while loading: compiled with
// the variable unset, the program runs as Node.js does without it and fails when it is set.
test('a package compiled with an environment variable unset checks it when the program starts', async t => {
  const root = project(t, { logkit: {
    'package.json': JSON.stringify({ name: 'logkit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function twice(n: number): string;\n',
    'index.js': [
    "'use strict';",
    "var prefix = process.env.LOGKIT_DEBUG ? 'debug ' : '';",
    'function twice(n) { return prefix + n * 2; }',
    'exports.twice = twice;',
  ].join('\n') } });
  const source = "import { twice } from 'logkit';\nexport function main(): string { return twice(21); }\n";
  delete process.env.LOGKIT_DEBUG;
  assert.equal(await matchesNode(root, source, 'logkit'), '42');
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  const set = spawnSync(executable, [], { encoding: 'utf8', windowsHide: true, env: { ...process.env, LOGKIT_DEBUG: '1' } });
  assert.notEqual(set.status, 0);
  assert.match(set.stderr, /logkit[\\/]index\.js:2:\d+: the package read the environment variable LOGKIT_DEBUG while loading and was compiled with it unset; it is set/u);
});
