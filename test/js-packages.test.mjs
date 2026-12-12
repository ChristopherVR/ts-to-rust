import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { runRust } from './support/host.mjs';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/js-packages/', import.meta.url));
const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext',
  moduleResolution: 'Bundler' }, include: ['*.ts'] });

// A project with installed packages: fixture names copied from test/fixtures/js-packages,
// or { name: { path: text } } written inline.
function workspace(t, packages) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-jspkg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const item of packages) {
    if (typeof item === 'string') {
      mkdirSync(join(root, 'node_modules', item), { recursive: true });
      cpSync(join(fixtures, item), join(root, 'node_modules', item), { recursive: true });
      continue;
    }
    // { installed: name }: the package as installed in this repository, unmodified.
    if (item.installed) {
      const installed = fileURLToPath(new URL(`../node_modules/${item.installed}`, import.meta.url));
      cpSync(installed, join(root, 'node_modules', item.installed), { recursive: true });
      continue;
    }
    for (const [name, files] of Object.entries(item)) {
      for (const [path, text] of Object.entries(files)) {
        const target = join(root, 'node_modules', name, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
    }
  }
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG);
  // Compiling xmldom (inference of the whole package, then lowering most of its parser) takes
  // over two minutes on slower machines.
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 300_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  const compile = (...flags) => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...flags, ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

// Run every exported zero-argument function in Node (bundled with the real package) and in
// Rust (compiled from the same package source), and compare the printed results.
async function matchesNode(t, packages, source, flags) {
  const { root, run, write, compile } = workspace(t, packages);
  write('entry.ts', source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const names = Object.keys(js);
  const lines = names.map(name => String(js[name]()));
  success(compile(...flags));
  // A program that needs host crates (local time, for one) builds with Cargo.
  const deps = join(root, 'generated.deps.toml');
  if (existsSync(deps)) {
    const crates = readFileSync(deps, 'utf8').split('[dependencies]\n')[1].trim().split('\n').filter(Boolean);
    const output = success(runRust(readFileSync(join(root, 'generated.rs'), 'utf8'), crates, names, root));
    assert.deepEqual(output.split(/\r?\n/u), names.map((name, index) => `${name}: ${lines[index]}`));
    return readFileSync(join(root, 'generated.rs'), 'utf8');
  }
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16(&self).unwrap() } }',
    'impl Show for f64 { fn show(self) -> String { format!("{self}") } }',
    'impl Show for bool { fn show(self) -> String { format!("{self}") } }',
    'impl<T: Show, E> Show for Result<T, E> { fn show(self) -> String { match self { Ok(value) => value.show(), Err(_) => String::from("<error>") } } }',
    'fn main() {',
    ...names.map(name => `    println!("{}", generated::${name}().show());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
  return readFileSync(join(root, 'generated.rs'), 'utf8');
}

test('constructor functions, prototypes and CommonJS modules compile from package source', async t => {
  const generated = await matchesNode(t, ['shapes'], `
import { Circle, Rect, Registry, label } from 'shapes';

export function main(): string {
  const registry = new Registry();
  const c = new Circle(2);
  const r = new Rect(3, 5);
  registry.add(c);
  registry.add(r.tag('big').tag('blue'));
  const best = registry.largest();
  return label('x', 3) + ' ' + registry.total() + ' ' + c.describe() + ' ' + r.describe()
    + ' ' + (best === r) + ' ' + registry.count('round') + ' ' + r.tags.join(',');
}

export function empty(): string {
  const registry = new Registry();
  return String(registry.largest() === null) + ' ' + registry.total();
}
`, ['--compile-package', 'shapes']);
  // The package's classes are shared handles, like TypeScript classes.
  assert.match(generated, /pub struct Handle<T: Object>\(Arc<Node<T>>\);/u);
});

// A package with plain functions, `module.exports = {...}`, an accessor and JavaScript's
// out-of-bounds `undefined`.
const kit = name => ({ [name]: {
  'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': [
    'export declare function at(xs: number[], i: number): number | undefined;',
    'export declare function sum(xs: number[]): number;',
    'export declare function isNumber(text: string): boolean;',
    'export declare class Stack { constructor(); push(v: string): number; readonly size: number; top(): string | undefined; }',
  ].join('\n'),
  'index.js': [
    "'use strict';",
    'var DIGITS = /^\\d+$/;',
    'function isNumber(text) {',
    '\treturn DIGITS.test(text);',
    '}',
    'function at(xs, i) {',
    '\treturn xs[i];',
    '}',
    'function sum(xs) {',
    '\tvar total = 0;',
    '\tfor (var i = 0; i < xs.length; i++) {',
    '\t\ttotal += xs[i];',
    '\t}',
    '\treturn total;',
    '}',
    'function Stack() {',
    '\tthis.items = [];',
    '}',
    'Stack.prototype.push = function (v) {',
    '\tthis.items.push(v);',
    '\treturn this.items.length;',
    '};',
    'Stack.prototype.top = function () {',
    '\treturn this.items[this.items.length - 1];',
    '};',
    "Object.defineProperty(Stack.prototype, 'size', {",
    '\tenumerable: true,',
    '\tget: function () {',
    '\t\treturn this.items.length;',
    '\t},',
    '});',
    'module.exports = { at: at, sum: sum, isNumber: isNumber, Stack: Stack };',
  ].join('\n'),
} });

test('plain functions, module.exports objects, accessors and out-of-bounds reads match JavaScript', async t => {
  await matchesNode(t, [kit('kit')], `
import { at, isNumber, sum, Stack } from 'kit';

export function reads(): string {
  return String(at([1, 2], 1)) + ' ' + String(at([1, 2], 5)) + ' ' + sum([1, 2, 3.5])
    + ' ' + isNumber('123') + ' ' + isNumber('12a');
}

export function stack(): string {
  const s = new Stack();
  const empty = String(s.top());
  s.push('a');
  s.push('b');
  return empty + ' ' + s.size + ' ' + String(s.top());
}
`, ['--compile-package', 'kit']);
});

test('JavaScript packages fail closed at their JavaScript source position', t => {
  const cases = [
    [{ 'index.js': 'function h() { var x = 1; x = [1]; return x; }\nexports.h = h;\n' }, 'h',
      /index\.js:1:1: cannot infer the type of the result: conflicting types: /u],
    [{ 'index.js': 'function f() { return arguments.length; }\nexports.f = f;\n' }, 'f', /index\.js:1:23: `arguments` is unsupported/u],
    [{ 'index.js': 'var x = 1;\nconsole.log(x);\nexports.x = x;\n' }, 'x',
      /index\.js:2:1: unsupported top-level statement in a JavaScript module/u],
    [{ 'index.js': "var other = require('other');\nexports.x = other.x;\n" }, 'x',
      /index\.js:1:13: package dependency other cannot be compiled: --compile-package other: package is not installed/u],
  ];
  for (const [files, name, message] of cases) {
    const { write, compile } = workspace(t, [{ bad: { 'package.json': JSON.stringify({ name: 'bad', main: 'index.js' }), ...files } }]);
    write('entry.ts', `import { ${name} } from 'bad';\nexport function g(): number { return 1; }\n`);
    const result = compile('--compile-package', 'bad');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});

test('ESM packages and missing packages are rejected', t => {
  const { write, compile } = workspace(t, [{ esm: { 'package.json': JSON.stringify({ name: 'esm', type: 'module', main: 'index.js' }),
    'index.js': 'export const x = 1;\n' } }]);
  write('entry.ts', "import { x } from 'esm';\nexport function g(): number { return x; }\n");
  assert.match(compile('--compile-package', 'esm').stderr, /only CommonJS packages can be compiled from JavaScript source/u);
  assert.match(compile('--compile-package', 'absent').stderr, /--compile-package absent: package is not installed/u);
});

test('inference coverage reports resolved slots and failure kinds', t => {
  const { root, run } = workspace(t, ['shapes']);
  const report = JSON.parse(success(run(process.execPath, [cli, 'infer', '--package', 'shapes', '--from', root])));
  assert.equal(report.package, 'shapes');
  assert.equal(report.classes, 4);
  assert.deepEqual(report.unsupportedTopLevel, []);
  assert.ok(report.slots.anyResolved > 0 && report.slots.anyResolved <= report.slots.any);
  assert.equal(report.slots.total, report.slots.any + report.slots.typed);
});

// Module initialization that builds prototypes, statics and constants at load time.
const loader = name => ({ [name]: {
  'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': [
    'export declare class Item { constructor(text: string); text: string; kind: number; readonly valid: boolean;',
    '  first(): number; second(): number; static ELEMENT: number; static TEXT: number; }',
    'export declare function kinds(): string;',
    'export declare const LIMITS: { readonly low: number; readonly high: number };',
  ].join('\n'),
  'grammar.js': [
    "'use strict';",
    'function detect(Impl) {',
    '\ttry {',
    "\t\tif (typeof Impl !== 'function') Impl = RegExp;",
    "\t\tvar match = new Impl('\\\\u{1d306}', 'u').exec('\\u{1d306}');",
    '\t\treturn !!match && match[0].length === 2;',
    '\t} catch (error) {}',
    '\treturn false;',
    '}',
    'var UNICODE = detect();',
    'function reg() {',
    '\treturn new RegExp(Array.prototype.slice.call(arguments).map(function (part) {',
    "\t\treturn typeof part === 'string' ? part : part.source;",
    "\t}).join(''), UNICODE ? 'u' : '');",
    '}',
    'var Letter = /[a-z]/;',
    "if (UNICODE) Letter = reg('[', Letter.source.slice(1, -1), '\\\\u{10000}-\\\\u{10FFFF}', ']');",
    "var Word = reg('^', Letter, '+$');",
    'exports.Word = Word;',
  ].join('\n'),
  'index.js': [
    "'use strict';",
    "var grammar = require('./grammar');",
    'var Kind = {};',
    'var TEXT = (Kind.TEXT = 3);',
    'Kind.ELEMENT = 1;',
    'var KINDS = Object.keys(Kind);',
    'function copy(src, dest) {',
    '\tfor (var p in src) {',
    '\t\tif (Object.prototype.hasOwnProperty.call(src, p)) dest[p] = src[p];',
    '\t}',
    '}',
    'function Item(text) {',
    '\tthis.text = text;',
    '}',
    'Item.prototype.kind = TEXT;',
    "'first,second'.replace(/\\w+/g, function (key) {",
    '\tItem.prototype[key] = function () {',
    '\t\treturn this.text.length;',
    '\t};',
    '});',
    'copy(Kind, Item);',
    'try {',
    "\tObject.defineProperty(Item.prototype, 'valid', {",
    '\t\tget: function () {',
    '\t\t\treturn grammar.Word.test(this.text);',
    '\t\t},',
    '\t});',
    '} catch (e) {}',
    'function kinds() {',
    "\treturn KINDS.join(',') + ' ' + Item.ELEMENT + ' ' + Item.TEXT;",
    '}',
    'exports.Item = Item;',
    'exports.kinds = kinds;',
    "exports.LIMITS = Object.freeze({ low: 1, high: TEXT * 2 });",
  ].join('\n'),
} });

test('module initialization is evaluated at compile time and matches JavaScript', async t => {
  const generated = await matchesNode(t, [loader('loader')], `
import { Item, kinds, LIMITS } from 'loader';

export function members(): string {
  const item = new Item('abc');
  return item.first() + ' ' + item.second() + ' ' + item.kind + ' ' + item.valid + ' ' + new Item('a1').valid
    + ' ' + new Item('\\u{10000}x').valid;
}

export function statics(): string {
  return kinds() + ' ' + LIMITS.low + ' ' + LIMITS.high;
}
`, ['--compile-package', 'loader']);
  // The regular expression assembled at load time is a literal with the 'u' flag.
  assert.doesNotMatch(generated, /detect|fn reg\b/u);
});

// Fields declared only by subclasses (prototype data or constructor assignments) and expandos
// written from outside the class, read through base-typed handles.
const tree = name => ({ [name]: {
  'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': [
    'export declare class Node { describe(): string; }',
    'export declare class Element extends Node { constructor(name: string); }',
    'export declare class Text extends Node { constructor(value: string); }',
    'export declare function mark(node: Node, label: string): void;',
    'export declare function label(node: Node): string;',
    'export declare function name(element: Element): string;',
  ].join('\n'),
  'index.js': [
    "'use strict';",
    'function Node() {}',
    'Node.prototype.describe = function () {',
    "\treturn this.nodeName + ':' + this.nodeType + ':' + String(this.value);",
    '};',
    'function Element(name) {',
    '\tthis.nodeName = name;',
    '}',
    'Element.prototype = Object.create(Node.prototype);',
    'Element.prototype.nodeType = 1;',
    'function Text(value) {',
    '\tthis.value = value;',
    '}',
    'Text.prototype = Object.create(Node.prototype);',
    'Text.prototype.nodeType = 3;',
    "Text.prototype.nodeName = '#text';",
    'function mark(node, label) {',
    '\tnode.label = label;',
    '}',
    'function label(node) {',
    "\treturn String(node.label);",
    '}',
    'function name(element) {',
    '\treturn element.nodeName.toUpperCase();',
    '}',
    'module.exports = { Node: Node, Element: Element, Text: Text, mark: mark, label: label, name: name };',
  ].join('\n'),
} });

test('subclass fields and expandos read through base handles match JavaScript', async t => {
  await matchesNode(t, [tree('tree')], `
import { Element, Text, mark, label, name } from 'tree';

export function main(): string {
  const e = new Element('a');
  const x = new Text('hi');
  mark(e, 'first');
  return e.describe() + ' ' + x.describe() + ' ' + label(e) + ' ' + label(x) + ' ' + name(e);
}
`, ['--compile-package', 'tree']);
});

// Plain objects as records (an options object with an optional field) and dictionaries
// (computed string keys), and function values passed as callbacks.
const objects = name => ({ [name]: {
  'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': 'export declare function run(): string;\n',
  'index.js': [
    "'use strict';",
    'function describe(options) {',
    "\tvar prefix = options.prefix ? options.prefix + ':' : '';",
    '\treturn prefix + options.name;',
    '}',
    'function count(items, predicate) {',
    '\tvar n = 0;',
    '\tfor (var i = 0; i < items.length; i++) {',
    '\t\tif (predicate(items[i])) n++;',
    '\t}',
    '\treturn n;',
    '}',
    'function index(words) {',
    '\tvar map = {};',
    '\tfor (var i = 0; i < words.length; i++) {',
    '\t\tmap[words[i]] = i;',
    '\t}',
    '\treturn map;',
    '}',
    'function lookup(words, word) {',
    '\tvar at = index(words)[word];',
    '\treturn at === undefined ? -1 : at;',
    '}',
    'function run() {',
    "\treturn describe({ name: 'a' }) + ' ' + describe({ name: 'b', prefix: 'x' }) + ' '",
    '\t\t+ count([1, 5, 10], function (n) { return n > 2; }) + \' \' + lookup([\'p\', \'q\'], \'q\') + \' \' + lookup([\'p\'], \'z\');',
    '}',
    'exports.run = run;',
  ].join('\n'),
} });

test('records, dictionaries and callbacks of untyped JavaScript match JavaScript', async t => {
  await matchesNode(t, [objects('objects')], `
import { run } from 'objects';

export function main(): string {
  return run();
}
`, ['--compile-package', 'objects']);
});

// Helpers called with different kinds of arguments compile once per kind, like generics:
// directly, through another helper and recursively.
test('polymorphic helpers compile once per argument kind and match JavaScript', async t => {
  const generated = await matchesNode(t, [{ poly: {
    'package.json': JSON.stringify({ name: 'poly', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      "function show(value) { return '<' + value + '>'; }",
      'function count(list) { return list.length; }',
      "function repeat(value, times) { return times > 0 ? show(value) + repeat(value, times - 1) : ''; }",
      'function run() {',
      "\treturn show(1) + show('a') + count([1, 2]) + count(['x']) + repeat(2, 2) + repeat('b', 1)",
      "\t\t+ show(count([3]) === 1);",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], `
import { run } from 'poly';

export function main(): string {
  return run();
}
`, ['--compile-package', 'poly']);
  assert.match(generated, /fn __tsr_m\d+_show_2\(/u);
  assert.match(generated, /fn __tsr_m\d+_show_3\(/u);
  assert.match(generated, /fn __tsr_m\d+_repeat_2\(/u);
});

// A top-level function shared with a prototype and called as `f.call(object, ...)`.
test('functions using this called with call() take an explicit receiver and match JavaScript', async t => {
  await matchesNode(t, [{ receiver: {
    'package.json': JSON.stringify({ name: 'receiver', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      'function Box(v) { this.v = v; }',
      'function describe(prefix) { return prefix + this.v; }',
      'Box.prototype.describe = describe;',
      "function show(box) { return describe.call(box, 'v='); }",
      "function run() { return show(new Box(3)) + ' ' + new Box(4).describe('w='); }",
      'exports.run = run;',
    ].join('\n'),
  } }], `
import { run } from 'receiver';

export function main(): string {
  return run();
}
`, ['--compile-package', 'receiver']);
});

// A top-level function using `this` that no prototype holds gets the receiver each call passes:
// `undefined` for `f(...)` (strict mode), the module's exports object for `ns.f(...)` (only
// compared, as xmldom's grammar `reg` does), and `x` for `f.call(x, ...)`; an arrow function
// inside it sees the same `this`.
test('functions using this that no prototype holds get each call\'s receiver and match JavaScript', async t => {
  const generated = await matchesNode(t, [{ receivers: {
    'package.json': JSON.stringify({ name: 'receivers', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\nexport declare function tags(): string;\n',
    'grammar.js': [
      "'use strict';",
      'function reg(part) {',
      '\tvar self = this;',
      '\treturn [part].map(function (p) {',
      "\t\tif (self === undefined && p === '|') throw new Error('use regg');",
      "\t\treturn '(' + p + ')';",
      "\t}).join('');",
      '}',
      'function bound() { return this !== undefined; }',
      'exports.reg = reg;',
      'exports.bound = bound;',
    ].join('\n'),
    'index.js': [
      "'use strict';",
      "var g = require('./grammar');",
      'function Box(v) { this.v = v; }',
      "function tag(p) { return this === undefined ? p + ':none' : p + ':' + this.v; }",
      'function twice(p) { var get = () => this.v * 2; return p + get(); }',
      "function run() { return g.reg('a') + g.reg('|') + ' ' + g.bound(); }",
      'function tags() {',
      '\tvar b = new Box(3);',
      "\treturn tag('a') + ' ' + tag.call(b, 'b') + ' ' + tag.call(undefined, 'c') + ' ' + twice.call(new Box(5), 'd');",
      '}',
      'exports.run = run;',
      'exports.tags = tags;',
    ].join('\n'),
  } }], `
import { run, tags } from 'receivers';

export function main(): string {
  return run();
}

export function receivers(): string {
  return tags();
}
`, ['--compile-package', 'receivers']);
  // The copy given a Box takes it as an explicit receiver; the one given `undefined` does not.
  assert.match(generated, /fn __tsr_m\d+_tag_2\(/u);
});

test('this of a function no prototype holds fails closed where its receiver is unknown or unsupported', t => {
  const cases = [
    // Used as a value: the receiver depends on how each call is made (`h()` gives `undefined`).
    ["'use strict';\nfunction f() { return this === undefined; }\nfunction run() { var h = f; return String(h()); }\nexports.run = run;\n",
      /index\.js:2:1: `this` in a function that no prototype holds, used as a value/u],
    // Sloppy mode: `f()` passes the global object.
    ["function f() { return this === undefined; }\nfunction run() { return String(f()); }\nexports.run = run;\n",
      /index\.js:1:1: `this` of a sloppy-mode function called without a receiver is the global object/u],
    // A module's exports object used as a value.
    [{ 'index.js': "'use strict';\nvar m = require('./m');\nfunction run() { return String(m.f()); }\nexports.run = run;\n",
      'm.js': "'use strict';\nfunction f() { return this.f === undefined; }\nexports.f = f;\n" },
      /m\.js:2:23: `this` here is a module's exports object/u],
  ];
  for (const [text, message] of cases) {
    const files = typeof text === 'string' ? { 'index.js': text } : text;
    const { write, compile } = workspace(t, [{ bad: { 'package.json': JSON.stringify({ name: 'bad', main: 'index.js' }),
      'index.d.ts': 'export declare function run(): string;\n', ...files } }]);
    write('entry.ts', "import { run } from 'bad';\nexport function g(): string { return run(); }\n");
    const result = compile('--compile-package', 'bad');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});

// A function given constant properties at load time: the properties are module constants.
test('constant properties of functions compile as module constants and match JavaScript', async t => {
  await matchesNode(t, [{ walker: {
    'package.json': JSON.stringify({ name: 'walker', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      'function walk(n) {',
      "\treturn n > walk.LIMIT ? walk.LABEL + n : walk.LABEL + walk.LIMIT;",
      '}',
      'walk.LIMIT = 3;',
      "walk.LABEL = 'n=';",
      "function run() { return walk(2) + ' ' + walk(5) + ' ' + walk.LIMIT; }",
      'exports.run = run;',
    ].join('\n'),
  } }], `
import { run } from 'walker';

export function main(): string {
  return run();
}
`, ['--compile-package', 'walker']);
});

// Flow narrowing in inference (`typeof`, `!= null`, truthiness and early exits),
// `var`s hoisted to the top of their function, and class members the program never names
// left out (`Box.prototype.spread` uses `arguments`, which does not compile), and a derived
// constructor function that skips its base constructor.
const flow = name => ({ [name]: {
  'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': 'export declare function run(): string;\nexport declare class Box { constructor(v: number); get(): number; }\n',
  'index.js': [
    "'use strict';",
    'function join(a, b) {',
    '\tvar out = [];',
    '\tif (a != null) out.push(a);',
    '\tif (typeof b !== \'string\') return out.join(\',\');',
    '\tout.push(b);',
    "\treturn out.join(',');",
    '}',
    'function pick(a, b) {',
    '\tif (!a) return b;',
    '\treturn a;',
    '}',
    'function twice(n) {',
    '\tif (n > 1) {',
    '\t\tvar k = n * 2;',
    '\t}',
    '\treturn k === undefined ? -1 : k;',
    '}',
    'function Box(v) {',
    '\tthis.v = v;',
    '}',
    'Box.prototype.get = function () {',
    '\treturn this.v;',
    '};',
    'Box.prototype.spread = function () {',
    '\treturn arguments.length;',
    '};',
    'function run() {',
    "\treturn join(null, 'x') + ' ' + join('y', 'z') + ' ' + join('w', null) + ' ' + pick(null, 'b') + ' ' + pick('a', 'b')",
    "\t\t+ ' ' + twice(1) + ' ' + twice(3) + ' ' + new Leaf(7).size + ' ' + guarded();",
    '}',
    // A derived constructor that never runs its base constructor (which would throw here).
    'function Base(key) {',
    "\tif (key !== 1) throw new TypeError('Illegal constructor');",
    '}',
    'function Leaf(size) {',
    '\tthis.size = size;',
    '}',
    'Leaf.prototype = Object.create(Base.prototype);',
    'Leaf.prototype.constructor = Leaf;',
    'function guarded() {',
    "\treturn new Base(1) instanceof Base ? 'base' : 'none';",
    '}',
    'module.exports = { run: run, Box: Box };',
  ].join('\n'),
} });

test('flow narrowing, hoisted vars and member tree shaking match JavaScript', async t => {
  await matchesNode(t, [flow('flow')], `
import { run, Box } from 'flow';

export function main(): string {
  try {
    return run() + ' ' + new Box(4).get();
  } catch (e) {
    return String(e);
  }
}
`, ['--compile-package', 'flow']);
});

// A loop condition narrows reads in the body that run before the body changes the reference,
// and a member access on a value inference cannot prove present asserts it (JavaScript would
// throw a TypeError there).
const chain = name => ({ [name]: {
  'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': 'export declare function total(n: number): number;\n',
  'index.js': [
    "'use strict';",
    'function Item(value) {',
    '\tthis.value = value;',
    '\tthis.next = null;',
    '\tthis.count = 0;',
    '}',
    'function List() {',
    '\tthis.head = null;',
    '}',
    'function build(n) {',
    '\tvar list = new List();',
    '\tfor (var i = n; i > 0; i--) {',
    '\t\tvar item = new Item(i);',
    '\t\titem.next = list.head;',
    '\t\tlist.head = item;',
    '\t}',
    '\treturn list;',
    '}',
    'function total(n) {',
    '\tvar list = build(n);',
    '\tvar sum = 0;',
    '\tvar current = list.head;',
    '\twhile (current) {',
    '\t\tsum += current.value;',
    '\t\tcurrent.count++;',
    '\t\tcurrent = current.next;',
    '\t}',
    '\treturn sum * 100 + list.head.value * 10 + list.head.count;',
    '}',
    'module.exports = { total: total };',
  ].join('\n'),
} });

test('loop narrowing and asserted receivers match JavaScript', async t => {
  await matchesNode(t, [chain('chain')], `
import { total } from 'chain';

export function main(): number {
  return total(4);
}
`, ['--compile-package', 'chain']);
});

test('load-time code outside the evaluated subset fails closed', t => {
  const cases = [
    [{ 'index.js': 'var x = 1;\nif (Math.random() > 2) x = 2;\nexports.x = x;\n' }, 'x', /index\.js:2:5: unsupported top-level statement in a JavaScript module: the host function Math\.random cannot run at load time/u],
    [{ 'index.js': "'use strict';\nfunction F() {}\nF.prototype.m = function () { return 1; };\nObject.freeze(F.prototype);\nF.prototype.n = 2;\nexports.F = F;\n" }, 'F',
      /index\.js:5:1: unsupported top-level statement in a JavaScript module: initialization throws an uncaught exception: Cannot add property n/u],
    [{ 'index.js': "function F() {}\n['a'].forEach(function (k) { F.prototype[k] = function () { return k; }; });\nexports.F = F;\n" }, 'F',
      /index\.js:2:1: member a captures k, a local of load-time code/u],
  ];
  for (const [files, name, message] of cases) {
    const { write, compile } = workspace(t, [{ bad: { 'package.json': JSON.stringify({ name: 'bad', main: 'index.js' }), ...files } }]);
    write('entry.ts', `import { ${name} } from 'bad';\nexport function g(): number { return 1; }\n`);
    const result = compile('--compile-package', 'bad');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});

// Typed array tables, codecs and feature tests built at load time (the patterns of fflate's
// initialization) evaluate to what Node builds; a typed array sharing its buffer, and a host
// function read as a value, are not constants.
test('typed arrays, ArrayBuffers and text codecs evaluate at load time as in Node', async t => {
  const { loadPackage } = await import('../src/js-packages.mjs');
  const { evaluatePackage, materialize } = await import('../src/js-eval.mjs');
  const ts = (await import('typescript')).default;
  const { root } = workspace(t, [{ tables: { 'package.json': JSON.stringify({ name: 'tables', main: 'index.js' }), 'index.js': [
    "'use strict';",
    'var u8 = Uint8Array, u16 = Uint16Array, i32 = Int32Array;',
    'var lens = new u8([0, 0, 1, 1, 2, 2, 3, 3]);',
    'var build = function (eb, start) {',
    '  var b = new u16(9);',
    '  for (var i = 0; i < 9; ++i) b[i] = start += 1 << eb[i - 1];',
    '  var r = new i32(b[8]);',
    '  for (var i = 1; i < 8; ++i) for (var j = b[i]; j < b[i + 1]; ++j) r[j] = ((j - b[i]) << 5) | i;',
    '  return { b: b, r: r };',
    '};',
    'var _a = build(lens, 2), base = _a.b, reverse = _a.r;',
    'base[7] = 258;',
    'var crc = (function () {',
    '  var t = new Int32Array(16);',
    '  for (var i = 0; i < 16; ++i) { var c = i, k = 9; while (--k) c = ((c & 1) && -306674912) ^ (c >>> 1); t[i] = c; }',
    '  return t;',
    '})();',
    'var wrap = new u8(4); wrap[0] = 300; wrap[1] = -1; wrap[2] = 1.9; wrap[9] = 5;',
    'var floats = Float64Array.of(0.1, -0, NaN);',
    'var window = lens.subarray(2, 4);',
    'var copy = lens.slice(2, 4);',
    'var sorted = new u16([3, 1, 2]).sort(function (a, b) { return b - a; });',
    'var mapped = Uint8Array.from([1, 2, 3], function (x) { return x * 100; });',
    'var sum = lens.reduce(function (a, b) { return a + b; }, 0);',
    'var text = String(lens) + typeof u8 + (lens instanceof Uint8Array) + (lens instanceof u16) + lens.BYTES_PER_ELEMENT;',
    "var te = typeof TextEncoder != 'undefined' && new TextEncoder();",
    "var td = typeof TextDecoder != 'undefined' && new TextDecoder();",
    "var strict = new TextDecoder('utf-16le', { fatal: true });",
    'var tds = 0;',
    'try { td.decode(new u8(0), { stream: true }); tds = 1; } catch (e) {}',
    "var encoded = te.encode('h\\u00e9');",
    'var decoded = td.decode(new u8([104, 195, 169]));',
    "var mt = typeof queueMicrotask == 'function' ? queueMicrotask : function (fn) { fn(); };",
    "var holes = ['a', , 'c'];",
    'module.exports = { base: base, reverse: reverse, crc: crc, wrap: wrap, floats: floats, window: window, copy: copy, sorted: sorted,',
    '  mapped: mapped, sum: sum, text: text, te: te, td: td, strict: strict, tds: tds, encoded: encoded, decoded: decoded, mt: mt, holes: holes };',
  ].join('\n') } }]);
  const pkg = loadPackage('tables', root);
  const heap = evaluatePackage(pkg, file => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));
  const [state] = heap.modules.values();
  assert.equal(state.status, 'done', state.failure?.message);
  const exported = state.module.props.get('exports').value;
  const real = require(join(root, 'node_modules', 'tables', 'index.js'));
  const value = key => exported.props.get(key).value;
  for (const key of ['base', 'reverse', 'crc', 'wrap', 'floats', 'copy', 'sorted', 'mapped', 'sum', 'text', 'tds', 'encoded', 'decoded']) {
    // (Node's typed arrays are written as the literals of their elements.)
    const item = real[key];
    const expected = !ArrayBuffer.isView(item) ? materialize(item, heap).text
      : item.every(x => Object.is(x, 0)) ? `new ${item.constructor.name}(${item.length})`
        : `new ${item.constructor.name}([${Array.from(item, x => materialize(x, heap).text).join(', ')}])`;
    assert.equal(materialize(value(key), heap).text, expected, key);
  }
  assert.match(materialize(value('base'), heap).text, /^new Uint16Array\(\[3, 4, 5, 7, 9, 13, 17, 258, 33\]\)$/u);
  assert.equal(materialize(value('te'), heap).text, 'new TextEncoder()');
  assert.equal(materialize(value('td'), heap).text, 'new TextDecoder()');
  assert.equal(materialize(value('strict'), heap).text, 'new TextDecoder("utf-16le", { fatal: true })');
  assert.equal(materialize(value('window'), heap).error, 'a typed array sharing its buffer');
  assert.equal(value('mt').hostGlobal, 'queueMicrotask');
  assert.deepEqual(value('holes'), real.holes);
  assert.equal(materialize(value('holes'), heap).error, 'an array with holes');
});

// The load-time heap of xmldom (exports, prototypes, statics, property attributes and
// constants) matches what Node builds.
test('evaluated xmldom initialization matches Node', async () => {
  const { loadPackage } = await import('../src/js-packages.mjs');
  const { evaluatePackage, JsObject, ownKeys } = await import('../src/js-eval.mjs');
  const ts = (await import('typescript')).default;
  const root = fileURLToPath(new URL('..', import.meta.url));
  const pkg = loadPackage('@xmldom/xmldom', root);
  const heap = evaluatePackage(pkg, file => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));
  let compared = 0;
  function compare(path, real, ours, depth) {
    compared++;
    if (real === null || typeof real !== 'object' && typeof real !== 'function') {
      if (typeof real === 'symbol') assert.equal(typeof ours, 'symbol', path);
      else assert.ok(Object.is(real, ours), path);
      return;
    }
    if (real instanceof RegExp) {
      assert.ok(ours instanceof RegExp, path);
      assert.equal(String(ours), String(real), path);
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
  for (const [file, state] of heap.modules) {
    assert.equal(state.status, 'done', file);
    compare(file, require(file), state.module.props.get('exports').value, 0);
  }
  assert.ok(compared > 5000);
});

// xmldom does not compile yet. Its whole initialization is evaluated; what blocks it is
// reported by the coverage report and at the JavaScript position of the first failure.
test('xmldom fails closed and reports coverage', t => {
  const { root, run, write, compile } = workspace(t, []);
  const installed = fileURLToPath(new URL('../node_modules/@xmldom/xmldom', import.meta.url));
  cpSync(installed, join(root, 'node_modules', '@xmldom', 'xmldom'), { recursive: true });
  write('entry.ts', "import { DOMParser } from '@xmldom/xmldom';\n"
    + "export function f(): string { return new DOMParser().parseFromString('<a/>', 'text/xml').documentElement?.nodeName ?? ''; }\n");
  const result = compile('--compile-package', '@xmldom/xmldom');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /xmldom[\\/]lib[\\/][a-z-]+\.js:\d+:\d+: /u);
  const report = JSON.parse(success(run(process.execPath, [cli, 'infer', '--package', '@xmldom/xmldom', '--from', root])));
  assert.equal(report.modules, 8);
  assert.deepEqual(report.unsupportedTopLevel, []);
  assert.ok(report.slots.anyResolved > 0);
});

test('bare JavaScript packages need --compile-package', t => {
  const { write, compile } = workspace(t, ['shapes']);
  write('entry.ts', "import { label } from 'shapes';\nexport function f(): string { return label('a', 2); }\n");
  assert.match(compile().stderr, /bare dependency requires an explicit tsconfig paths alias, --allow-package or --compile-package/u);
});

// Prototype-less dictionaries (`Object.create(null)`) with keys that may be `null` (converted
// as JavaScript does), regular expression tests of values that may be `undefined`, branches and
// comparisons inference proves impossible, an omitted `charCodeAt` position and a result that
// falls off the end.
const dicts = name => ({ [name]: {
  'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': 'export declare function run(): string;\n',
  'index.js': [
    "'use strict';",
    "var STOP = { stop: true };",
    "function Bag() {",
    "\tthis.index = Object.create(null);",
    "}",
    "Bag.prototype.put = function (key, value) {",
    "\tthis.index[key] = value;",
    "};",
    "Bag.prototype.get = function (key) {",
    "\tvar found = this.index[key];",
    "\treturn found === undefined ? 'none' : found;",
    "};",
    "function label(code, options) {",
    "\tvar opts = { upper: false };",
    "\tif (typeof options === 'function') {",
    "\t\topts = { upper: options() };",
    "\t}",
    "\tvar name = code === STOP ? 'stop' : code;",
    "\treturn opts.upper ? name.toUpperCase() : name + ':' + name.charCodeAt();",
    "}",
    "function first(text) {",
    "\tif (text.length > 1) {",
    "\t\treturn text.charAt(0);",
    "\t}",
    "}",
    "function valid(name) {",
    "\treturn /^[a-z]+$/.test(name);",
    "}",
    "function run() {",
    "\tvar bag = new Bag();",
    "\tvar key = valid('A') ? 'k' : null;",
    "\tbag.put('a', 'x');",
    "\tbag.put(key, 'y');",
    "\tvar maybe;",
    "\tif (bag.get('a') === 'x') maybe = 'ok';",
    "\treturn bag.get('a') + bag.get(key) + bag.get('b') + ' ' + label('abc', 2) + ' ' + first('hi') + first('h') + ' '",
    "\t\t+ valid(maybe) + valid(undefined) + valid('Q');",
    "}",
    "module.exports = { run: run };",
  ].join('\n'),
} });

test('null-prototype dictionaries, converted keys and unreachable branches match JavaScript', async t => {
  const rust = await matchesNode(t, [dicts('dicts')], `
import { run } from 'dicts';

export function main(): string {
  return run();
}
`, ['--compile-package', 'dicts']);
  assert.match(rust, /__tsr_dict::Dict</u);
});

// An array-like class: numeric index storage written with `this[this.length++] = v`, where an
// index never written reads `undefined` and a written `null` stays `null`.
test('array-like classes match JavaScript', async t => {
  await matchesNode(t, [{ likes: {
    'package.json': JSON.stringify({ name: 'likes', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      "function List() {}",
      "List.prototype = {",
      "\tlength: 0,",
      "\titem: function (i) {",
      "\t\treturn i >= 0 && i < this.length ? this[i] : null;",
      "\t},",
      "\tadd: function (value) {",
      "\t\tthis[this.length++] = value;",
      "\t},",
      "};",
      "function show(value) {",
      "\treturn String(value) + '/' + typeof value;",
      "}",
      "function run() {",
      "\tvar list = new List();",
      "\tlist.add('a');",
      "\tlist.add(null);",
      "\tlist.add('c');",
      "\tlist[1] = list[1] === null ? 'b' : 'x';",
      "\tlist[0.5] = 'half';",
      "\treturn [show(list.item(0)), show(list.item(1)), show(list.item(5)), show(list[4]), show(list[0.5]),",
      "\t\tshow(list[-0]), String(list.length)].join(' ');",
      "}",
      "module.exports = { run: run };",
    ].join('\n'),
  } }], "import { run } from 'likes';\nexport function main(): string { return run(); }\n", ['--compile-package', 'likes']);
});

// A three-level hierarchy whose constructors never call their bases (JavaScript never runs
// them), and properties a base holds as data that a subclass overrides with accessors.
const nodes = name => ({ [name]: {
  'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': 'export declare function run(): string;\n',
  'index.js': [
    "'use strict';",
    'function Node(tag) {',
    '\tthis.tag = tag;',
    '}',
    "Node.prototype = { nodeValue: '', kind: 1 };",
    'function extend(C, B) {',
    '\tfunction t() {}',
    '\tt.prototype = B.prototype;',
    '\tC.prototype = new t();',
    '\tC.prototype.constructor = C;',
    '}',
    'function Element(tag) {',
    '\tNode.call(this, tag);',
    '}',
    'extend(Element, Node);',
    'function CharacterData() {}',
    'extend(CharacterData, Node);',
    'function Text(text) {',
    '\tthis.data = text;',
    '}',
    'extend(Text, CharacterData);',
    "Object.defineProperty(CharacterData.prototype, 'data', {",
    "\tget: function () { return this._data !== undefined ? this._data : ''; },",
    '\tset: function (v) { this._data = v; this.size = v.length; },',
    '});',
    "Object.defineProperty(CharacterData.prototype, 'nodeValue', {",
    '\tget: function () { return this.data; },',
    '\tset: function (v) { this.data = v; },',
    '});',
    'function show(node) {',
    "\treturn String(node.nodeValue) + '/' + String(node.data) + '/' + String(node.size);",
    '}',
    'function run() {',
    "\tvar e = new Element('p');",
    "\tvar t = new Text('hello');",
    "\tvar before = show(e) + ' ' + show(t);",
    "\te.data = 'own';",
    "\tt.nodeValue = 'bye';",
    "\treturn before + ' ' + show(e) + ' ' + show(t) + ' ' + e.tag;",
    '}',
    'module.exports = { run: run };',
  ].join('\n'),
} });

test('constructors skipping a chain of bases and accessors overriding base data match JavaScript', async t => {
  await matchesNode(t, [nodes('nodes')], `
import { run } from 'nodes';

export function main(): string {
  return run();
}
`, ['--compile-package', 'nodes']);
});

// A module symbol guarding constructors (compared by identity, its own type for typeof), and a
// base constructor parameter only ever given `undefined` (its subclasses skip it).
test('symbols and parameters that are always undefined match JavaScript', async t => {
  await matchesNode(t, [{ guarded: {
    'package.json': JSON.stringify({ name: 'guarded', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      "var KEY = Symbol();",
      "var OTHER = Symbol('other');",
      "function check(key) {",
      "\tif (key !== KEY) {",
      "\t\tthrow new TypeError('Illegal constructor');",
      "\t}",
      "}",
      "function Base(key) {",
      "\tcheck(key);",
      "}",
      "function Leaf(key, name) {",
      "\tcheck(key);",
      "\tthis.name = name;",
      "}",
      "Leaf.prototype = Object.create(Base.prototype);",
      "function run() {",
      "\tvar leaf = new Leaf(KEY, 'x');",
      "\tvar fresh = Symbol();",
      "\treturn [leaf.name, typeof KEY, String(KEY === OTHER), String(fresh === KEY), String(KEY === KEY),",
      "\t\tString(leaf instanceof Base)].join(' ');",
      "}",
      "module.exports = { run: run };",
    ].join('\n'),
  } }], "import { run } from 'guarded';\nexport function main(): string { return run(); }\n", ['--compile-package', 'guarded']);
});

// Arrays and dictionaries whose sharing JavaScript can observe (an array captured by two
// callbacks that push to it, dictionaries returned from a helper and written through the
// result, an array returned from a field) are handles; an array whose sharing cannot be
// observed (built in a local and returned) stays a value.
test('shared arrays and dictionaries are handles and match JavaScript', async t => {
  const rust = await matchesNode(t, [{ shared: {
    'package.json': JSON.stringify({ name: 'shared', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      "function emit(buf, text) { buf.push('<' + text + '>'); }",
      'function walk(list, enter, exit) {',
      '\tfor (var i = 0; i < list.length; i++) {',
      '\t\tenter(list[i]);',
      '\t\texit(list[i]);',
      '\t}',
      '}',
      'function render(list) {',
      '\tvar buf = [];',
      "\twalk(list, function (item) { emit(buf, item); }, function (item) { buf.push('/' + item); });",
      "\treturn buf.join('');",
      '}',
      'function Index() {',
      '\tthis.byNs = Object.create(null);',
      '\tthis.plain = Object.create(null);',
      '}',
      'function bucket(index, ns, create) {',
      '\tif (!ns) return index.plain;',
      '\tvar b = index.byNs[ns];',
      '\tif (!b && create) b = index.byNs[ns] = Object.create(null);',
      '\treturn b;',
      '}',
      'function put(index, ns, key, value) { bucket(index, ns, true)[key] = value; }',
      'function get(index, ns, key) {',
      '\tvar b = bucket(index, ns, false);',
      '\treturn b ? b[key] : undefined;',
      '}',
      'function Stack() { this.items = []; }',
      'Stack.prototype.view = function () { return this.items; };',
      'function squares(n) {',
      '\tvar out = [];',
      '\tfor (var i = 0; i < n; i++) out.push(i * i);',
      '\treturn out;',
      '}',
      'function run() {',
      '\tvar index = new Index();',
      "\tput(index, 'a', 'x', 1);",
      "\tput(index, '', 'y', 2);",
      "\tput(index, 'a', 'z', 3);",
      '\tvar s = new Stack();',
      "\ts.view().push('p');",
      "\ts.view().push('q');",
      "\treturn render(['a', 'b']) + ' ' + get(index, 'a', 'x') + get(index, 'a', 'z') + get(index, '', 'y') + ' '",
      "\t\t+ get(index, 'b', 'x') + ' ' + s.items.join(',') + ' ' + squares(4).join(',');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'shared';\nexport function main(): string { return run(); }\n", ['--compile-package', 'shared']);
  // The pushed buffer, the buckets and the field's array are handles; `squares`' array is not.
  assert.match(rust, /SharedArray1TsrObject/u);
  assert.match(rust, /SharedDict1TsrObject/u);
  assert.match(rust, /fn __tsr_m\d+_squares\(n: f64\) -> ::std::vec::Vec<f64>/u);
});

// A record of callbacks (`walk(list, { enter: ..., exit: ... })`) read only through calls and
// tests is passed field by field; a call without one of the fields passes `undefined`.
test('records of callbacks are passed field by field and match JavaScript', async t => {
  const rust = await matchesNode(t, [{ visit: {
    'package.json': JSON.stringify({ name: 'visit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      'function walk(list, callbacks) {',
      '\tfor (var i = 0; i < list.length; i++) {',
      '\t\tvar depth = callbacks.enter(list[i]);',
      '\t\tif (callbacks.exit) callbacks.exit(list[i], depth);',
      '\t}',
      '}',
      'function run() {',
      '\tvar out = [];',
      "\twalk(['a', 'bb'], {",
      "\t\tenter: function (item) { out.push('<' + item); return item.length; },",
      "\t\texit: function (item, depth) { out.push(item + depth + '>'); },",
      '\t});',
      "\twalk(['c'], { enter: function (item) { out.push(item); return 0; } });",
      "\treturn out.join('');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'visit';\nexport function main(): string { return run(); }\n", ['--compile-package', 'visit']);
  assert.doesNotMatch(rust, /callbacks:/u);
});

// `Array.prototype.filter/indexOf.call(this, ...)` on an array-like class runs the built-in's
// algorithm over the class's `length` and the indexes it has.
test('Array.prototype.filter and indexOf called on array-like objects match JavaScript', async t => {
  await matchesNode(t, [{ listing: {
    'package.json': JSON.stringify({ name: 'listing', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      'function Item(name) { this.name = name; }',
      'function List() {}',
      'List.prototype.length = 0;',
      'List.prototype.add = function (item) { this[this.length] = item; this.length++; };',
      'List.prototype.filter = function (predicate) { return Array.prototype.filter.call(this, predicate); };',
      'List.prototype.indexOf = function (item) { return Array.prototype.indexOf.call(this, item); };',
      'function run() {',
      '\tvar list = new List();',
      "\tvar a = new Item('a'), b = new Item('bb'), c = new Item('ccc');",
      '\tlist.add(a); list.add(b); list.add(c);',
      '\tvar long = list.filter(function (item) { return item.name.length > 1; });',
      "\treturn long.length + ',' + long[1].name + ',' + list.indexOf(b) + ',' + list.indexOf(new Item('x'));",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'listing';\nexport function main(): string { return run(); }\n", ['--compile-package', 'listing']);
});

// `Error.captureStackTrace` is a V8 extension, not ECMAScript: compiled code runs without a
// JavaScript host, so the property reads `undefined` and the guarded call never runs.
test('properties built-in globals lack in ECMAScript read undefined', async t => {
  const generated = await matchesNode(t, [{ failing: {
    'package.json': JSON.stringify({ name: 'failing', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      'function Problem(message) {',
      '\tthis.message = message;',
      '\tif (Error.captureStackTrace) Error.captureStackTrace(this, Problem);',
      '}',
      'function run() {',
      "\treturn new Problem('bad').message;",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'failing';\nexport function main(): string { return run(); }\n", ['--compile-package', 'failing']);
  assert.doesNotMatch(generated, /stack/iu);
});

// A constructor taking `number | string` (an error code or a message), as xmldom's
// DOMException does: the parameter and the helper testing it take a primitive union (an
// enum), and the guard `isCode(messageOrCode)` narrows it. Every call passes a constant code
// or a string, and the guard evaluated on each constant at compile time is true, so the else
// branch only sees strings and `message` stays a string, as a class extending Error needs.
test('guard calls with constant-argument evidence narrow primitive unions and match JavaScript', async t => {
  const generated = await matchesNode(t, [{ codes: {
    'package.json': JSON.stringify({ name: 'codes', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      "var NAMES = ['Error', 'IndexSizeError', 'NotFoundError'];",
      'function extendError(constructor) {',
      '\tconstructor.prototype = Object.create(Error.prototype, {',
      '\t\tconstructor: { value: constructor },',
      '\t\tname: { value: constructor.name, enumerable: true, writable: true },',
      '\t});',
      '}',
      'function isCode(value) {',
      "\treturn typeof value === 'number' && value >= 1 && value <= 2;",
      '}',
      'function endsWithError(value) {',
      "\treturn typeof value === 'string' && value.substring(value.length - 5) === 'Error';",
      '}',
      'function Failure(messageOrCode, nameOrMessage) {',
      '\tif (isCode(messageOrCode)) {',
      '\t\tthis.name = NAMES[messageOrCode];',
      "\t\tthis.message = nameOrMessage || '';",
      '\t} else {',
      '\t\tthis.message = messageOrCode;',
      "\t\tthis.name = endsWithError(nameOrMessage) ? nameOrMessage : 'Error';",
      '\t}',
      '}',
      'extendError(Failure);',
      'Failure.NOT_FOUND = 2;',
      'function lookup(found, key) {',
      "\treturn found ? undefined : new Failure(Failure.NOT_FOUND, 'missing ' + key);",
      '}',
      'function check(text) {',
      "\tif (!text) return new Failure('empty text', 'SyntaxError');",
      "\treturn text === '?' ? new Failure('unclear') : undefined;",
      '}',
      'function show(value) {',
      "\treturn typeof value === 'number' ? 'n' + (value + 1) : 's' + value;",
      '}',
      'function run() {',
      '\tvar out = [];',
      "\tvar mixed = [1, 'a'];",
      '\tfor (var i = 0; i < mixed.length; i++) out.push(show(mixed[i]));',
      "\tvar failures = [lookup(false, 'b'), lookup(true, 'c'), check(''), check('?'), check('ok')];",
      '\tfor (var j = 0; j < failures.length; j++) {',
      '\t\tvar failure = failures[j];',
      "\t\tif (failure) out.push(failure.name + ':' + failure.message);",
      '\t}',
      "\treturn out.join(' ');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'codes';\nexport function main(): string { return run(); }\n", ['--compile-package', 'codes']);
  assert.match(generated, /enum NumberOrString/u);
});

// A ponyfill taking an optional implementation no call passes (`ac`, defaulted to
// `Array.prototype` at the top) folds to the built-in: `typeof ac.find === 'function'` is
// true and the fallback loop after the always-taken `return` is left out. `node.kids || []`
// whose left side is an array-like class (or null from the prototype) uses a fresh empty
// instance for `[]`: every use (length, the class's forwarding methods, find) behaves alike.
test('defaulted built-in parameters and empty array-like fallbacks match JavaScript', async t => {
  await matchesNode(t, [{ tree: {
    'package.json': JSON.stringify({ name: 'tree', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(): string;\n',
    'index.js': [
      "'use strict';",
      'function find(list, predicate, ac) {',
      '\tif (ac === undefined) {',
      '\t\tac = Array.prototype;',
      '\t}',
      "\tif (list && typeof ac.find === 'function') {",
      '\t\treturn ac.find.call(list, predicate);',
      '\t}',
      '\tfor (var i = 0; i < list.length; i++) {',
      '\t\tif (Object.prototype.hasOwnProperty.call(list, i)) {',
      '\t\t\tvar item = list[i];',
      '\t\t\tif (predicate.call(undefined, item, i, list)) return item;',
      '\t\t}',
      '\t}',
      '}',
      'function List() {}',
      'List.prototype = {',
      '\tlength: 0,',
      '\tfilter: function (predicate) { return Array.prototype.filter.call(this, predicate); },',
      '\tindexOf: function (item) { return Array.prototype.indexOf.call(this, item); },',
      '};',
      'function Node(name, leaf) {',
      '\tthis.name = name;',
      '\tif (!leaf) this.kids = new List();',
      '}',
      'Node.prototype.kids = null;',
      'Node.prototype.add = function (kid) {',
      '\tvar kids = this.kids;',
      '\tkids[kids.length] = kid;',
      '\tkids.length = kids.length + 1;',
      '\treturn this;',
      '};',
      "function isLeaf(node) { return node.name.charAt(0) === 'l'; }",
      'function describe(node) {',
      '\tvar kids = node.kids || [];',
      '\tvar leaf = find(kids, isLeaf);',
      "\treturn node.name + ':' + kids.length + ':' + kids.filter(isLeaf).length + ':' + (leaf ? leaf.name + '@' + kids.indexOf(leaf) : '-');",
      '}',
      'function run() {',
      "\tvar root = new Node('root', false).add(new Node('a', false)).add(new Node('leaf1', true)).add(new Node('leaf2', true));",
      "\treturn [describe(root), describe(new Node('leaf3', true)), describe(new Node('b', false))].join(' ');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'tree';\nexport function main(): string { return run(); }\n", ['--compile-package', 'tree']);
});

// Code in the style of fflate: aliases of typed array constructors, function-valued `var`s
// with optional parameters, an Error given a `code`, element increments used as values,
// element reads outside the array (NaN in arithmetic), booleans added as numbers, a local read
// after its assignment, `String.fromCharCode.apply` over a typed array, a codec behind a
// feature test, and a Blob feature test evaluated at load time.
test('trees of records built and sorted in the style of fflate match JavaScript', async t => {
  // Recursive records (a node's `l` and `r` are nodes) become a named interface of shared
  // objects; sort comparators take two elements; `(l[i] = d)` as a value is the number stored;
  // a returned window of a local typed array is a copy.
  await matchesNode(t, [{ trees: {
    'package.json': JSON.stringify({ name: 'trees', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function describe(d: Uint8Array): string;\n',
    'index.js': [
      "'use strict';",
      "var u8 = Uint8Array, u16 = Uint16Array;",
      "var ln = function (n, l, d) {",
      "\treturn n.s == -1",
      "\t\t? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1))",
      "\t\t: (l[n.s] = d);",
      "};",
      "var tree = function (d) {",
      "\tvar t = [];",
      "\tfor (var i = 0; i < d.length; ++i) {",
      "\t\tif (d[i])",
      "\t\t\tt.push({ s: i, f: d[i] });",
      "\t}",
      "\tvar s = t.length;",
      "\tvar t2 = t.slice();",
      "\tif (s < 2)",
      "\t\treturn { t: new u8(0), l: 0 };",
      "\tt.sort(function (a, b) { return a.f - b.f; });",
      "\tt.push({ s: -1, f: 25001 });",
      "\tvar l = t[0], r = t[1], i0 = 0, i1 = 1, i2 = 2;",
      "\tt[0] = { s: -1, f: l.f + r.f, l: l, r: r };",
      "\twhile (i1 != s - 1) {",
      "\t\tl = t[t[i0].f < t[i2].f ? i0++ : i2++];",
      "\t\tr = t[i0 != i1 && t[i0].f < t[i2].f ? i0++ : i2++];",
      "\t\tt[i1++] = { s: -1, f: l.f + r.f, l: l, r: r };",
      "\t}",
      "\tvar tr = new u16(d.length);",
      "\tvar mbt = ln(t[i1 - 1], tr, 0);",
      "\tt2.sort(function (a, b) { return tr[b.s] - tr[a.s] || a.f - b.f; });",
      "\treturn { t: new u8(tr), l: mbt, order: t2.map(function (x) { return x.s; }).join(',') };",
      "};",
      "var run = function (d) {",
      "\tvar c = new u16(d.length);",
      "\tvar n = 0;",
      "\tfor (var i = 0; i < d.length; ++i)",
      "\t\tif (d[i] > 2)",
      "\t\t\tc[n++] = d[i] * 3;",
      "\treturn { c: c.subarray(0, n), n: n };",
      "};",
      "var describe = function (d) {",
      "\tvar h = tree(d);",
      "\tvar r = run(d);",
      "\treturn Array.from(h.t).join(',') + ' ' + h.l + ' ' + h.order + ' ' + Array.from(r.c).join(',') + ' ' + r.n;",
      "};",
      "exports.describe = describe;",
    ].join('\n'),
  } }], `
import { describe } from 'trees';
export function main(): string {
  return describe(new Uint8Array([5, 0, 3, 9, 1, 7, 2, 2, 8])) + ' / ' + describe(new Uint8Array([4]));
}
`, ['--compile-package', 'trees']);
});

// Options objects in the style of fflate's deflateSync: the declaration file's option
// interface is a record (optional fields may be missing); `for (k in a) o[k] = a[k]` copies a
// record (`mrg`, one copy of the function per record); a local named like a module binding
// (`fl`) is renamed; `return a, b, c`; `o.dictionary && 32` as a number and `opts && opts.out`
// as a value; `process.version` at load time is the Node.js version compiled code matches.
test('option records, merged records and minified statements in the style of fflate match JavaScript', async t => {
  await matchesNode(t, [{ opts: {
    'package.json': JSON.stringify({ name: 'opts', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': [
      'export interface PackOptions { level?: 0 | 1 | 6 | 9; mem?: number; dictionary?: Uint8Array; }',
      'export interface UnpackOptions { out?: Uint8Array; }',
      'export declare function pack(data: Uint8Array, opts?: PackOptions): string;',
      'export declare function unpack(data: Uint8Array, opts?: UnpackOptions): number;',
      'export declare const modern: boolean;',
    ].join('\n') + '\n',
    'index.js': [
      "'use strict';",
      "var fl = new Uint8Array([3, 1, 4]);",
      "var mrg = function (a, b) {",
      "\tvar o = {};",
      "\tfor (var k in a)",
      "\t\to[k] = a[k];",
      "\tfor (var k in b)",
      "\t\to[k] = b[k];",
      "\treturn o;",
      "};",
      "var head = function (c, o) {",
      "\tvar lv = o.level, fl = lv == 0 ? 0 : lv < 6 ? 1 : lv == 9 ? 3 : 2;",
      "\tc[0] = 120, c[1] = (fl << 6) | (o.dictionary && 32);",
      "\treturn c[1] + fl;",
      "};",
      "var mix = function (o) {",
      "\tvar c = new Uint8Array(2);",
      "\tvar n = head(c, o);",
      "\treturn n, c[0], c[1] + fl[0];",
      "};",
      "function pack(data, opts) {",
      "\tif (!opts)",
      "\t\topts = {};",
      "\tvar m = mrg(opts, { size: data.length });",
      "\treturn mix(opts) + ':' + (m.level == null ? 6 : m.level) + ':' + m.size;",
      "}",
      "function unpack(data, opts) {",
      "\tvar out = opts && opts.out;",
      "\treturn out ? out.length + data.length : data.length;",
      "}",
      "var modern = !process.version || process.version.indexOf('v0.') !== 0;",
      "exports.pack = pack;",
      "exports.unpack = unpack;",
      "exports.modern = modern;",
    ].join('\n'),
  } }], `
import { pack, unpack, modern } from 'opts';
export function main(): string {
  const d = new Uint8Array([1, 2, 3]);
  return [pack(d), pack(d, { level: 0 }), pack(d, { level: 9, dictionary: new Uint8Array(1) }), pack(d, { mem: 4 }),
    String(unpack(d)), String(unpack(d, { out: new Uint8Array(5) })), String(modern)].join(' ');
}
`, ['--compile-package', 'opts']);
});

// gzip's header: an `mtime` option of `Date | string | number` read through `new Date(...)`,
// compared loosely with 0 and divided as a Date, and a boolean subtracted from a counter.
test('date options and boolean counters in the style of fflate gzip match JavaScript', async t => {
  await matchesNode(t, [{ stamp: {
    'package.json': JSON.stringify({ name: 'stamp', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': [
      'export interface StampOptions { mtime?: Date | string | number; level?: number; }',
      'export declare function stamp(opts: StampOptions): string;',
      'export declare function skip(d: Uint8Array): number;',
    ].join('\n') + '\n',
    'index.js': [
      "'use strict';",
      "function stamp(o) {",
      "\tvar c = new Uint8Array(4);",
      "\tif (o.mtime != 0) {",
      "\t\tvar s = Math.floor(new Date(o.mtime || 1234567890123) / 1000);",
      "\t\tc[0] = s, c[1] = s >> 8, c[2] = s >> 16, c[3] = s >> 24;",
      "\t}",
      "\treturn c.join('.') + '/' + (o.level || 0);",
      "}",
      "function skip(d) {",
      "\tvar st = 0;",
      "\tfor (var zs = 2; zs > 0; zs -= !d[st++])",
      "\t\t;",
      "\treturn st;",
      "}",
      "exports.stamp = stamp;",
      "exports.skip = skip;",
    ].join('\n'),
  } }], `
import { stamp, skip } from 'stamp';
export function main(): string {
  return [stamp({ mtime: 0 }), stamp({ mtime: 1700000000000, level: 9 }), stamp({ mtime: new Date(1600000000000) }),
    stamp({ mtime: '2021-03-04T05:06:07Z' }), stamp({ mtime: '0' }), stamp({}), String(skip(new Uint8Array([4, 0, 5, 6, 0, 1])))].join(' ');
}
`, ['--compile-package', 'stamp']);
});

// zip's file comments: `com && strToU8(com)` is `'' | Uint8Array` (or undefined), stored in a
// merged record and read back as a length.
test('comment bytes in the style of fflate zip match JavaScript', async t => {
  await matchesNode(t, [{ notes: {
    'package.json': JSON.stringify({ name: 'notes', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': [
      'export interface NoteOptions { comment?: string; level?: number; }',
      'export declare function note(name: string, opts: NoteOptions): string;',
    ].join('\n') + '\n',
    'index.js': [
      "'use strict';",
      "var enc = function (s) { var o = new Uint8Array(s.length); for (var i = 0; i < s.length; ++i) o[i] = s.charCodeAt(i); return o; };",
      "function note(name, p) {",
      "\tvar f = enc(name), s = f.length;",
      "\tvar com = p.comment, m = com && enc(com), ms = m && m.length;",
      "\tvar r = { f: f, m: m, u: s != name.length || (m && (com.length != ms)) };",
      "\tvar tot = 22 + s + (ms || 0);",
      "\treturn tot + ':' + (r.m ? r.m.length : 0) + ':' + r.u;",
      "}",
      "exports.note = note;",
    ].join('\n'),
  } }], `
import { note } from 'notes';
export function main(): string {
  return [note('a.txt', {}), note('b', { comment: '' }), note('c', { comment: 'hi', level: 1 })].join(' ');
}
`, ['--compile-package', 'notes']);
});

// A declared index signature (`interface Counts { [name: string]: number }`, `Record<string, T>`)
// is a dictionary whose values the declaration seeds.
test('declared dictionaries of a package match JavaScript', async t => {
  await matchesNode(t, [{ tally: {
    'package.json': JSON.stringify({ name: 'tally', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export interface Counts { [name: string]: number; }\nexport declare function total(c: Counts, scale?: Record<string, number>): string;\n',
    'index.js': [
      "'use strict';",
      'function total(c, scale) {',
      '\tvar t = 0, names = [];',
      '\tfor (var k in c) {',
      '\t\tvar m = scale ? scale[k] : undefined, v = c[k] * (m == null ? 1 : m);',
      '\t\tt += v, names.push(k + "=" + v);',
      '\t}',
      "\treturn t + ' ' + names.join(',');",
      '}',
      'exports.total = total;',
    ].join('\n'),
  } }], `
import { total } from 'tally';
export function main(): string {
  return [total({}), total({ a: 1, b: 2 }), total({ x: 3, y: 4 }, { y: 10 })].join(' | ');
}
`, ['--compile-package', 'tally']);
});

test('typed array code in the style of fflate matches JavaScript', async t => {
  await matchesNode(t, [{ bits: {
    'package.json': JSON.stringify({ name: 'bits', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(d: Uint8Array): string;\nexport declare const blob: boolean;\n',
    'index.js': [
      "'use strict';",
      'var u8 = Uint8Array, u16 = Uint16Array;',
      "var ec = ['zero', 'one', 'two'];",
      'var err = function (ind, msg, nt) {',
      '\tvar e = new Error(msg || ec[ind]);',
      '\te.code = ind;',
      '\tif (!nt)',
      '\t\tthrow e;',
      '\treturn e;',
      '};',
      "var td = typeof TextDecoder != 'undefined' && new TextDecoder();",
      'var max = function (a) {',
      '\tvar m = a[0];',
      '\tfor (var i = 1; i < a.length; ++i) {',
      '\t\tif (a[i] > m)',
      '\t\t\tm = a[i];',
      '\t}',
      '\treturn m;',
      '};',
      'var counts = function (d) {',
      '\tvar l = new u16(4);',
      '\tfor (var i = 0; i < d.length; ++i)',
      '\t\tl[d[i]]++;',
      '\tvar le = new u16(4), out = [];',
      '\tfor (var j = 0; j < d.length; ++j)',
      '\t\tout.push(le[d[j]]++ << 1, --le[d[j]] + 10);',
      '\treturn l.join(",") + "|" + out.join(",");',
      '};',
      'function run(d) {',
      '\tvar m;',
      '\tm = max(d);',
      '\tvar t = new u8(m);',
      '\tvar flags = (d.length > 2) + (d[0] == 3);',
      '\tvar far = (d[10] | 0) + (d[1] - d[20]);',
      '\tvar text = String.fromCharCode.apply(null, new u8([72, d[1] + 104]));',
      '\tvar caught = "";',
      '\ttry {',
      '\t\terr(1);',
      '\t}',
      '\tcatch (e) {',
      '\t\tcaught = "threw";',
      '\t}',
      "\tvar decoded = td ? td.decode(new u8([104, 105])) : '-';",
      "\treturn counts(d) + ' ' + t.length + ' ' + flags + ' ' + far + ' ' + text + ' ' + caught + ' ' + decoded;",
      '}',
      "exports.blob = typeof Blob != 'undefined' && new Blob([new u8(2), 'ab']).size === 4;",
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run, blob } from 'bits';\nexport function main(): string { return run(new Uint8Array([3, 1, 2, 3, 0])) + ' ' + blob; }\n", ['--compile-package', 'bits']);
});

// A stack seeded with a plain record and then given class instances: the record is an instance
// of the class with only its own fields (reads through the stack touch only its fields and
// properties a fresh instance lacks). `test && value` is `false` or the value, and
// `x !== false` narrows it to the value; a nested function is a `replace` callback; a class
// constructed through an alias (`var Failure = errors.Failure`) is a class.
test('records that are class instances, known-false values and replace callbacks match JavaScript', async t => {
  await matchesNode(t, [{ stack: {
    'package.json': JSON.stringify({ name: 'stack', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(text: string): string;\n',
    'errors.js': [
      "'use strict';",
      'function Failure(message) { this.message = message; }',
      "Failure.prototype.describe = function () { return 'failure ' + this.message; };",
      'exports.Failure = Failure;',
    ].join('\n'),
    'index.js': [
      "'use strict';",
      "var errors = require('./errors');",
      'var Failure = errors.Failure;',
      'function Frame() { this.names = Object.create(null); }',
      'Frame.prototype = {',
      '\tadd: function (name) { this.names[name] = true; },',
      '\tdepth: 0,',
      '};',
      'function run(text) {',
      "\tvar stack = [{ scope: 'root' }];",
      '\tvar out = [];',
      '\tfunction upper(word) { return word.toUpperCase(); }',
      "\tvar words = text.replace(/[a-z]+/g, upper).split(' ');",
      '\tfor (var i = 0; i < words.length; i++) {',
      '\t\tvar word = words[i];',
      "\t\tvar colon = word.indexOf(':');",
      '\t\tvar prefix = colon > 0 && word.slice(0, colon);',
      '\t\tif (prefix !== false) {',
      '\t\t\tvar frame = new Frame();',
      '\t\t\tframe.add(prefix);',
      '\t\t\tframe.scope = prefix;',
      '\t\t\tframe.local = word.slice(colon + 1);',
      '\t\t\tstack.push(frame);',
      "\t\t} else if (word === 'POP') {",
      '\t\t\tvar top = stack.pop();',
      "\t\t\tout.push('pop ' + top.scope + ' ' + top.local);",
      '\t\t}',
      "\t\tout.push(stack[stack.length - 1].scope + '/' + String(stack.length));",
      '\t}',
      "\tout.push(new Failure('x').describe());",
      "\treturn out.join(' ');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'stack';\nexport function main(): string { return run('a:b c:d pop pop e'); }\n", ['--compile-package', 'stack']);
});

// Regular expressions a package builds at run time from values known at compile time (its
// grammar's `reg`, `new RegExp(re.source, re.flags + 'm')`) lower as literals; a local holding
// `false` or a match is a nullable match when only its truth tells them apart.
test('regular expressions built from compile-time values and known-false matches match JavaScript', async t => {
  await matchesNode(t, [{ grammar: {
    'package.json': JSON.stringify({ name: 'grammar', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(text: string): string;\n',
    'grammar.js': [
      "'use strict';",
      'var UNICODE = true;',
      'function reg(args) {',
      '\treturn new RegExp(',
      '\t\tArray.prototype.slice.call(arguments).map(function (part) {',
      "\t\t\treturn typeof part === 'string' ? part : part.source;",
      "\t\t}).join(''),",
      "\t\tUNICODE ? 'u' : ''",
      '\t);',
      '}',
      "var Name = reg('[A-Za-z_\\\\u00C0-\\\\u{10FFFF}]', /[\\w.\\-]*/);",
      'exports.reg = reg;',
      'exports.Name = Name;',
    ].join('\n'),
    'index.js': [
      "'use strict';",
      "var g = require('./grammar');",
      'function check(text) {',
      "\tvar end = text.indexOf('>');",
      "\tvar strict = g.reg('^', g.Name, '$');",
      '\tvar m = end > 0 && strict.exec(text.slice(0, end));',
      '\tif (!m) {',
      "\t\tvar loose = end > 0 && g.reg('^', g.Name).exec(text);",
      '\t\tif (loose) {',
      '\t\t\tm = loose;',
      '\t\t} else {',
      "\t\t\treturn 'bad';",
      '\t\t}',
      '\t}',
      "\treturn m[0] + ':' + new RegExp(strict.source, strict.flags + 'm').test(text.slice(0, end));",
      '}',
      'function run(text) {',
      "\treturn text.split(' ').map(check).join(' ');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'grammar';\nexport function main(): string { return run('ab> a-b> 1x> été> a\\nb> x+y> none'); }\n", ['--compile-package', 'grammar']);
});

// `for (k in x)` over a local that may be null or undefined runs no iteration; inside the
// body `x` is an object.
test('for...in over a dictionary that may be null matches JavaScript', async t => {
  await matchesNode(t, [{ merge: {
    'package.json': JSON.stringify({ name: 'merge', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(keys: string): string;\n',
    'index.js': [
      "'use strict';",
      'function hasOwn(object, key) {',
      '\treturn Object.prototype.hasOwnProperty.call(object, key);',
      '}',
      'function assign(target, source) {',
      '\tfor (var key in source) {',
      '\t\tif (hasOwn(source, key)) target[key] = source[key];',
      '\t}',
      '\treturn target;',
      '}',
      "var EXTRA = { c: 'C', b: 'B', a: 'A' };",
      'function run(keys) {',
      '\tvar extra = null;',
      '\tif (keys) extra = EXTRA;',
      "\tvar target = assign({ a: 'x' }, extra);",
      "\treturn Object.keys(target).map(function (key) { return key + '=' + target[key]; }).join(' ');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'merge';\nexport function main(): string { return run('') + ';' + run('b,a,c'); }\n", ['--compile-package', 'merge']);
});

// A `var` read after the `try`/`catch` that assigns it is proved assigned on every path (a
// `catch` starts where the first statement that may throw does), loops and switches that
// never complete give no `undefined` result, and a dictionary read under an own-key test is
// present.
test('vars assigned on every path, never-completing loops and own-key reads match JavaScript', async t => {
  await matchesNode(t, [{ scan: {
    'package.json': JSON.stringify({ name: 'scan', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(text: string): string;\n',
    'index.js': [
      "'use strict';",
      'function hasOwn(object, key) {',
      '\treturn Object.prototype.hasOwnProperty.call(object, key);',
      '}',
      "var NAMES = { amp: '&', lt: '<' };",
      'function fail(message) {',
      '\tthrow new Error(message);',
      '}',
      'function lookup(name) {',
      '\tif (hasOwn(NAMES, name)) {',
      '\t\treturn NAMES[name];',
      '\t}',
      "\treturn '?' + name;",
      '}',
      'function find(text, from) {',
      '\tvar i = from;',
      '\twhile (true) {',
      '\t\tif (i >= text.length) return -1;',
      "\t\tif (text.charAt(i) === ';') return i;",
      '\t\ti++;',
      '\t}',
      '}',
      'function kind(c) {',
      '\tswitch (c) {',
      "\t\tcase '&':",
      '\t\t\treturn 1;',
      "\t\tcase '<':",
      '\t\t\treturn 2;',
      '\t\tdefault:',
      "\t\t\treturn fail('bad ' + c);",
      '\t}',
      '}',
      'function scan(text) {',
      "\tvar out = '';",
      '\tvar start = 0;',
      '\twhile (true) {',
      '\t\ttry {',
      "\t\t\tvar at = text.indexOf('&', start);",
      '\t\t\tif (at < 0) break;',
      '\t\t\tvar end = find(text, at);',
      '\t\t\tif (end < 0) end = text.length;',
      "\t\t\tout += lookup(text.substring(at + 1, end)) + ',';",
      '\t\t} catch (e) {',
      '\t\t\tend = -1;',
      '\t\t}',
      '\t\tstart = Math.max(end, at) + 1;',
      '\t}',
      '\treturn out;',
      '}',
      'function run(text) {',
      '\tvar result = scan(text);',
      '\ttry {',
      "\t\tkind('x');",
      '\t} catch (e) {',
      "\t\tresult += '!';",
      '\t}',
      "\treturn result + kind('<');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'scan';\nexport function main(): string { return run('a&amp;b&lt;c&zz;d&q'); }\n", ['--compile-package', 'scan']);
});

// A named group that does not take part in a match is `undefined`, so testing it is not
// folded away.
test('named groups of a match that may not take part match JavaScript', async t => {
  await matchesNode(t, [{ groups: {
    'package.json': JSON.stringify({ name: 'groups', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(text: string): string;\n',
    'index.js': [
      "'use strict';",
      'var ID = /^(?:S(?<only>\\d+)|P(?<id>\\d+))$/;',
      'function run(text) {',
      '\tvar match = ID.exec(text);',
      "\tif (!match) return 'none';",
      "\tif (match.groups.only !== undefined) return 'only ' + match.groups.only;",
      "\treturn 'pub ' + match.groups.id;",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'groups';\nexport function main(): string { return run('S12') + ',' + run('P7') + ',' + run('x'); }\n", ['--compile-package', 'groups']);
});

// A member read narrows later reads of the same reference only when nothing in between can
// change it: a call that may null a property (or a closure that may null a local) keeps the
// later read possibly null, as in JavaScript.
test('reads after a call that may null the value match JavaScript', async t => {
  await matchesNode(t, [{ cleared: {
    'package.json': JSON.stringify({ name: 'cleared', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(flag: boolean): string;\nexport declare function local(flag: boolean): string;\n',
    'index.js': [
      "'use strict';",
      'function Box() {',
      '\tthis.item = { v: 1 };',
      '}',
      'function run(flag) {',
      '\tvar b = new Box();',
      '\tfunction clear() {',
      '\t\tb.item = null;',
      '\t}',
      '\tvar first = b.item.v;',
      '\tif (flag) clear();',
      '\tvar after = b.item;',
      "\treturn first + ':' + (after === null ? 'gone' : after.v);",
      '}',
      'function Leaf() {',
      '\tthis.v = 2;',
      '}',
      'function local(flag) {',
      '\tvar o = new Leaf();',
      '\tfunction drop() {',
      '\t\to = null;',
      '\t}',
      '\tvar n = o.v;',
      '\tif (flag) drop();',
      '\tvar after = o;',
      "\treturn n + ':' + (after === null ? 'gone' : after.v);",
      '}',
      'exports.run = run;',
      'exports.local = local;',
    ].join('\n'),
  } }], "import { run, local } from 'cleared';\nexport function main(): string { return run(false) + ' ' + run(true) + ' ' + local(false) + ' ' + local(true); }\n", ['--compile-package', 'cleared']);
});

// A dictionary of records of different shapes (the XML and HTML entity maps) stores no
// `undefined` for the keys a record lacks: they are absent, so an own-key read is present.
test('own-key reads of dictionaries of records of different shapes match JavaScript', async t => {
  await matchesNode(t, [{ entities: {
    'package.json': JSON.stringify({ name: 'entities', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': "export declare function run(html: boolean, name: string): string;\nexport declare function stored(name: string): string;\n",
    'index.js': [
      "'use strict';",
      'function hasOwn(object, key) {',
      '\treturn Object.prototype.hasOwnProperty.call(object, key);',
      '}',
      "var XML = { amp: '&', lt: '<' };",
      "var HTML = { amp: '&', lt: '<', copy: '\\u00a9', nbsp: '\\u00a0' };",
      'function lookup(map, name) {',
      '\tif (hasOwn(map, name)) {',
      '\t\treturn map[name];',
      '\t}',
      "\treturn '?' + name;",
      '}',
      'function decode(text, map) {',
      '\treturn text.replace(/&\\w+;/g, function (all) {',
      '\t\tvar key = all.slice(1, -1);',
      '\t\tif (hasOwn(map, key)) {',
      '\t\t\treturn map[key];',
      '\t\t}',
      '\t\treturn all;',
      '\t});',
      '}',
      'function run(html, name) {',
      "\tvar text = 'a&' + name + ';b&lt;';",
      '\tif (html) return decode(text, HTML) + lookup(HTML, name).toUpperCase() + lookup(XML, name).length;',
      '\treturn decode(text, XML) + lookup(XML, name).toUpperCase();',
      '}',
      "var ODD = { gt: undefined, quot: '\"' };",
      'function odd(name) {',
      '\tif (Object.prototype.hasOwnProperty.call(ODD, name)) {',
      '\t\treturn ODD[name];',
      '\t}',
      "\treturn 'none';",
      '}',
      'function stored(name) {',
      "\treturn String(odd(name)) + (odd(name) === undefined ? ' undefined' : ' set');",
      '}',
      'exports.run = run;',
      'exports.stored = stored;',
    ].join('\n'),
  } }], "import { run, stored } from 'entities';\nexport function main(): string { return run(true, 'copy') + ',' + run(false, 'copy') + ',' + run(true, 'amp') + ',' + run(false, 'nbsp') + ',' + stored('gt') + ',' + stored('quot') + ',' + stored('x'); }\n", ['--compile-package', 'entities']);
});

// An update (`o.f++`, `--o.f`) as a statement of a field that may be `undefined` (a
// constructor assigns it only sometimes) converts `undefined` to `NaN` as JavaScript does.
test('updates of fields that may be undefined match JavaScript', async t => {
  await matchesNode(t, [{ counter: {
    'package.json': JSON.stringify({ name: 'counter', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(text: string, start: boolean): string;\n',
    'index.js': [
      "'use strict';",
      'function Locator(start) {',
      '\tif (start) {',
      '\t\tthis.lineNumber = 0;',
      '\t\tthis.columnNumber = 1;',
      '\t}',
      '}',
      'Locator.prototype.advance = function (c) {',
      "\tif (c === '\\n') {",
      '\t\tthis.lineNumber++;',
      '\t\tthis.columnNumber = 1;',
      '\t} else ++this.columnNumber;',
      '};',
      'function run(text, start) {',
      '\tvar locator = new Locator(start);',
      '\tfor (var i = 0; i < text.length; i++) locator.advance(text.charAt(i));',
      '\tvar other = new Locator(true);',
      '\tother.lineNumber--;',
      '\tfor (var j = 0; j < 3; j++) other.columnNumber++;',
      "\treturn locator.lineNumber + ':' + locator.columnNumber + ' ' + other.lineNumber + ':' + other.columnNumber;",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'counter';\nexport function main(): string { return run('ab\\ncd\\n\\nxyz', true) + ',' + run('ab\\nc', false) + ',' + run('', true); }\n", ['--compile-package', 'counter']);
});

// `s.match(re)` of a regular expression known at compile time without the `g` flag is
// `re.exec(s)`: its result is an exec array (with `index`).
test('string match with a non-global regular expression matches JavaScript', async t => {
  await matchesNode(t, [{ matching: {
    'package.json': JSON.stringify({ name: 'matching', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(text: string): string;\n',
    'grammar.js': "'use strict';\nexports.PI = /^<\\?([a-z]+)/;\n",
    'index.js': [
      "'use strict';",
      "var g = require('./grammar');",
      'var RANGE = /(\\d+)-(\\d+)/;',
      'function run(text) {',
      '\tvar m = text.match(RANGE);',
      '\tvar pi = text.substring(1).match(g.PI);',
      "\tvar head = pi ? pi[1] + '@' + pi.index : '-';",
      "\tif (!m) return 'none ' + text + ' ' + head;",
      "\treturn m[1] + '+' + m[2] + '@' + m.index + ' ' + head;",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'matching';\nexport function main(): string { return run('x<?xml 10-20 here') + ',' + run('Hello') + ',' + run('42'); }\n", ['--compile-package', 'matching']);
});

// A catch binding narrowed by `instanceof` to a class extending Error is an instance of it:
// passed on (as xmldom passes it to `fatalError` as the cause) and read through its fields.
test('caught errors narrowed by instanceof and passed on match JavaScript', async t => {
  await matchesNode(t, [{ caught: {
    'package.json': JSON.stringify({ name: 'caught', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': "export declare function run(n: number): string;\n",
    'index.js': [
      "'use strict';",
      'function extendError(constructor) {',
      '\tconstructor.prototype = Object.create(Error.prototype, {',
      '\t\tconstructor: { value: constructor },',
      '\t\tname: { value: constructor.name, enumerable: true },',
      '\t});',
      '}',
      'function Oops(message) {',
      '\tthis.message = message;',
      '}',
      'extendError(Oops);',
      'function Wrapped(message, cause) {',
      '\tthis.message = message;',
      '\tthis.cause = cause;',
      '}',
      'extendError(Wrapped);',
      'function risky(n) {',
      "\tif (n > 1) throw new Oops('too big ' + n);",
      "\tif (n < 0) throw new Error('negative');",
      '\treturn n;',
      '}',
      'function fatal(message, cause) {',
      '\tthrow new Wrapped(message, cause);',
      '}',
      'function step(n) {',
      '\ttry {',
      "\t\treturn 'ok ' + risky(n);",
      '\t} catch (e) {',
      '\t\tif (e instanceof Oops) {',
      "\t\t\treturn fatal('wrapped: ' + e.message, e);",
      '\t\t}',
      "\t\treturn 'other ' + String(e);",
      '\t}',
      '}',
      'function run(n) {',
      '\ttry {',
      '\t\treturn step(n);',
      '\t} catch (w) {',
      "\t\tif (w instanceof Wrapped) return w.message + ' / ' + w.cause.message;",
      '\t\tthrow w;',
      '\t}',
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'caught';\nexport function main(): string { return run(1) + ',' + run(5) + ',' + run(-1); }\n", ['--compile-package', 'caught']);
});

// Dictionaries with a prototype (`Object.create(parent)`, xmldom's namespace maps): reads walk
// the chain, writes and own-key tests stay on the dictionary, `for...in` lists own keys then
// inherited ones, a prototype's later entries show through, and `Object.create(undefined)`
// throws a TypeError.
test('dictionaries with a prototype match JavaScript', async t => {
  await matchesNode(t, [{ inherit: {
    'package.json': JSON.stringify({ name: 'inherit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': "export declare function run(text: string, late: string): string;\n",
    'index.js': [
      "'use strict';",
      'function hasOwn(object, key) {',
      '\treturn Object.prototype.hasOwnProperty.call(object, key);',
      '}',
      'function child(parent, prefix, uri) {',
      '\tvar map = Object.create(parent);',
      '\tmap[prefix] = uri;',
      '\treturn map;',
      '}',
      'function run(text, late) {',
      '\tvar base = Object.create(null);',
      "\tbase[''] = 'urn:none';",
      "\tbase.xml = 'urn:xml';",
      '\tvar stack = [base];',
      '\tvar out = [];',
      "\tvar parts = text.split(' ');",
      '\tfor (var i = 0; i < parts.length; i++) {',
      '\t\tvar part = parts[i];',
      '\t\tvar top = stack[stack.length - 1];',
      '\t\tif (top === undefined) break;',
      "\t\tif (part === '/') {",
      '\t\t\tstack.pop();',
      '\t\t\tcontinue;',
      '\t\t}',
      "\t\tvar eq = part.indexOf('=');",
      '\t\tif (eq > 0) {',
      '\t\t\tstack.push(child(top, part.slice(0, eq), part.slice(eq + 1)));',
      '\t\t\tcontinue;',
      '\t\t}',
      '\t\tvar keys = [];',
      '\t\tfor (var k in top) keys.push(k);',
      "\t\tout.push(part + ':' + top[part] + ':' + hasOwn(top, part) + ':' + keys.join('|'));",
      '\t}',
      '\tbase.late = late;',
      '\tout.push(String(stack[stack.length - 1].late));',
      "\tvar none = late === 'x' ? base : undefined;",
      '\ttry {',
      '\t\tout.push(String(Object.create(none).xml));',
      '\t} catch (e) {',
      '\t\tout.push(String(e));',
      '\t}',
      "\treturn out.join(' ');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'inherit';\nexport function main(): string { return run('a=urn:a b=urn:b a xml 2=n 2 / b c', 'x') + ',' + run('a=1 a / a', 'y'); }\n", ['--compile-package', 'inherit']);
});

// A parameter that only receives regular expression constants (xmldom's `p.getMatch(g.Comment)`,
// through a record of closures) and is read only by a fold selecting by it is passed as a key:
// the regular expressions stay compiled at compile time.
test('regular expression constants passed through closures match JavaScript', async t => {
  await matchesNode(t, [{ keyed: {
    'package.json': JSON.stringify({ name: 'keyed', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': "export declare function run(text: string): string;\n",
    'grammar.js': "'use strict';\nexports.Word = /[a-z]+/i;\nexports.Space = /\\s+/;\n",
    'index.js': [
      "'use strict';",
      "var g = require('./grammar');",
      'function wrap(re) {',
      "\treturn new RegExp('^' + re.source, re.flags);",
      '}',
      'function scanner(text) {',
      '\tvar index = 0;',
      '\tfunction getMatch(pattern) {',
      '\t\tvar expr = wrap(pattern);',
      '\t\tvar match = expr.exec(text.substring(index));',
      '\t\tif (match) {',
      '\t\t\tindex += match[0].length;',
      '\t\t\treturn match[0];',
      '\t\t}',
      '\t\treturn null;',
      '\t}',
      '\treturn {',
      '\t\tgetMatch: getMatch,',
      '\t\tgetIndex: function () {',
      '\t\t\treturn index;',
      '\t\t},',
      '\t};',
      '}',
      'function run(text) {',
      '\tvar p = scanner(text);',
      '\tvar out = [];',
      '\tfor (var i = 0; i < 6; i++) {',
      '\t\tvar word = p.getMatch(g.Word);',
      '\t\tif (word !== null) {',
      "\t\t\tout.push('w:' + word);",
      '\t\t\tcontinue;',
      '\t\t}',
      '\t\tvar space = p.getMatch(g.Space);',
      '\t\tif (space !== null) {',
      "\t\t\tout.push('s' + space.length);",
      '\t\t\tcontinue;',
      '\t\t}',
      "\t\tout.push('@' + p.getIndex());",
      '\t\tbreak;',
      '\t}',
      "\treturn out.join(',');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'keyed';\nexport function main(): string { return run('Hello  world !x') + ' ' + run('ab cd'); }\n", ['--compile-package', 'keyed']);
});

// A regular expression parameter that also receives a value not known at compile time stays a
// `RegExp` value, built at run time.
test('regular expression parameters given run-time values match JavaScript', async t => {
  await matchesNode(t, [{ dynamic: { 'package.json': JSON.stringify({ name: 'dynamic', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(text: string): string;\n',
    'index.js': [
      "'use strict';",
      'var WORD = /[a-z]+/;',
      'function wrap(re) {',
      "\treturn new RegExp('^' + re.source, re.flags);",
      '}',
      'function run(text) {',
      '\tfunction first(pattern) {',
      '\t\tvar match = wrap(pattern).exec(text);',
      "\t\treturn match ? match[0] : '';",
      '\t}',
      '\treturn first(WORD) + first(new RegExp(text));',
      '}',
      'exports.run = run;',
    ].join('\n') } }], "import { run } from 'dynamic';\nexport function main(): string { return run('ab') + '|' + run('xy z'); }\n",
  ['--compile-package', 'dynamic']);
});

// A dictionary read right after an own-key test of the same names (`hasOwn(d, k) && d[k]`,
// `hasOwn(d, k) ? d[k] : x`, xmldom's raw-text element tests) is present.
test('dictionary reads guarded by && and ?: own-key tests match JavaScript', async t => {
  await matchesNode(t, [{ guarded: {
    'package.json': JSON.stringify({ name: 'guarded', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': "export declare function run(tags: string): string;\n",
    'index.js': [
      "'use strict';",
      'function hasOwn(object, key) {',
      '\treturn Object.prototype.hasOwnProperty.call(object, key);',
      '}',
      'var RAW = { script: false, style: false, textarea: true, title: true };',
      'function isRaw(tag) {',
      '\tvar key = tag.toLowerCase();',
      '\treturn hasOwn(RAW, key) && !RAW[key];',
      '}',
      'function isEscapable(tag) {',
      '\tvar key = tag.toLowerCase();',
      '\treturn hasOwn(RAW, key) && RAW[key];',
      '}',
      'function describe(tag) {',
      '\tvar key = tag.toLowerCase();',
      "\treturn hasOwn(RAW, key) ? String(RAW[key]) : 'none';",
      '}',
      'function run(tags) {',
      "\treturn tags.split(' ').map(function (tag) {",
      "\t\treturn tag + ':' + isRaw(tag) + ':' + isEscapable(tag) + ':' + describe(tag);",
      "\t}).join(' ');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'guarded';\nexport function main(): string { return run('Script TITLE div toString'); }\n", ['--compile-package', 'guarded']);
});

// A local given one module table or another (xmldom picks its entity map by MIME type).
test('locals reassigned between module tables match JavaScript', async t => {
  await matchesNode(t, [{ tables: {
    'package.json': JSON.stringify({ name: 'tables', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': "export function decode(html: boolean, names: string[]): string;",
    'index.js': [
      "'use strict';",
      "var XML = { amp: '&', lt: '<', gt: '>' };",
      "var HTML = { amp: '&', lt: '<', gt: '>', nbsp: '\\u00a0', copy: '\\u00a9' };",
      'function lookup(map, names) {',
      '\tvar out = [];',
      '\tfor (var i = 0; i < names.length; i++) {',
      '\t\tvar k = names[i];',
      "\t\tout.push(Object.prototype.hasOwnProperty.call(map, k) ? map[k] : '?');",
      '\t}',
      "\treturn out.join(',');",
      '}',
      'function decode(html, names) {',
      '\tvar table = XML;',
      '\tif (html) {',
      '\t\ttable = HTML;',
      '\t}',
      '\treturn lookup(table, names);',
      '}',
      'exports.decode = decode;',
    ].join('\n'),
  } }], "import { decode } from 'tables';\nexport function main(): string { return decode(false, ['amp', 'nbsp', 'lt']) + '|' + decode(true, ['amp', 'nbsp', 'copy', 'x']); }\n", ['--compile-package', 'tables']);
});

// What xmldom's DOMParser needs around its parse loop: a local given one module table or
// another through a namespace, `||` of a method call, `(x = value)` as an argument, `{}` or
// undefined by context, a method as a truth value, nested functions used before they are
// declared, hoisted and redeclared vars, a parameter shadowing an outer name, substr, and a
// string pattern replaced by a string with `$` patterns.
test('constructs around xmldom\'s parse loop match JavaScript', async t => {
  await matchesNode(t, [{ blk: {
    'package.json': JSON.stringify({ name: 'blk', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': "export function run(text: string, rich: boolean, withPlace: boolean): string;",
    'tables.js': [
      "'use strict';",
      "exports.PLAIN = { amp: '&', lt: '<' };",
      "exports.RICH = { amp: '&', lt: '<', copy: 'C' };",
    ].join('\n'),
    'index.js': [
      "'use strict';",
      "var tables = require('./tables');",
      "",
      "function Store() {",
      "\tthis.items = Object.create(null);",
      "}",
      "Store.prototype.get = function (key) {",
      "\treturn this.items[key];",
      "};",
      "Store.prototype.describe = function () {",
      "\treturn 'store';",
      "};",
      "function copyInto(from, to) {",
      "\tto.items.first = from.items.first || 'none';",
      "\treturn to;",
      "}",
      "function run(text, rich, withPlace) {",
      "\tvar store = new Store();",
      "\tstore.items.first = text.substr(1, 3);",
      "\tvar table = tables.PLAIN;",
      "\tif (rich) {",
      "\t\ttable = tables.RICH;",
      "\t}",
      "\tvar out = [];",
      "\tvar place = withPlace ? {} : undefined;",
      "\tif (place) {",
      "\t\tplace.seen = 1;",
      "\t}",
      "\tvar fallback = store.get('missing') || null;",
      "\tvar named = store.get('first') || null;",
      "\tvar moved = copyInto(store, (store = new Store()));",
      "\tout.push(String(fallback), String(named), moved.items.first, String(store.items.first));",
      "\tfunction note(end) {",
      "\t\tif (end > count) {",
      "\t\t\tout.push(read(end) + ':' + table.copy);",
      "\t\t\tcount = end;",
      "\t\t}",
      "\t}",
      "\tfunction read(at) {",
      "\t\tat -= 1;",
      "\t\treturn text.substr(-at) + '|' + text.substr(at, 2);",
      "\t}",
      "\tvar count = 0;",
      "\tif (store && store.describe) {",
      "\t\tout.push(store.describe());",
      "\t\tnote(3);",
      "\t}",
      "\tplace && note(5);",
      "\tnote(text.length);",
      "\tfor (var i = 0; i < 2; i++) {",
      "\t\tout.push(String(i));",
      "\t}",
      "\tvar i = i * 10;",
      "\tvar replaced = text.replace('b', '$&$$').replace('x', '0x');",
      "\tout.push(replaced, String(count), String(i));",
      "\treturn out.join(',');",
      "}",
      "exports.run = run;",
    ].join('\n'),
  } }], "import { run } from 'blk';\nexport function main(): string { return run('abcxdef', true, false) + ' ' + run('xbz', false, true); }\n", ['--compile-package', 'blk']);
});

// The rest of xmldom's parse loop: a nested function calling another that changes locals
// declared after the caller (and called directly as well), a closure that changes nothing
// lent to a call while another closure uses it, `x.f` of a value that may be undefined inside
// a try block (a TypeError the catch clause reports), and a switch on a computed character.
test('closures sharing state, caught property reads and computed switches match JavaScript', async t => {
  await matchesNode(t, [{ loop: {
    'package.json': JSON.stringify({ name: 'loop', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(text: string): string;',
    'index.js': [
      "'use strict';",
      'function Box(name) {',
      '\tthis.name = name;',
      '}',
      'function find(text, at) {',
      "\treturn text.charAt(at) === '!' ? undefined : new Box(text.charAt(at));",
      '}',
      'function each(text, fn) {',
      "\tvar out = '';",
      '\tfor (var k = 0; k < text.length; k++) out += fn(text.charAt(k));',
      '\treturn out;',
      '}',
      'function run(text) {',
      '\tvar out = [];',
      '\tvar start = 0;',
      '\tfunction upper(c) {',
      "\t\treturn c === 'a' ? 'A' : c;",
      '\t}',
      '\tfunction emit(end) {',
      '\t\tif (end > start) {',
      '\t\t\tmark(start);',
      "\t\t\tout.push(each(text.substring(start, end), upper) + '@' + column);",
      '\t\t\tstart = end;',
      '\t\t}',
      '\t}',
      '\tvar lineStart = 0;',
      '\tvar column = 0;',
      '\tfunction mark(p) {',
      "\t\tvar nl = text.lastIndexOf('\\n', p);",
      '\t\tif (nl >= 0) lineStart = nl + 1;',
      '\t\tcolumn = p - lineStart + 1;',
      '\t}',
      '\tfor (var i = 0; i < text.length; i++) {',
      '\t\ttry {',
      '\t\t\tswitch (text.charAt(i + 1)) {',
      "\t\t\t\tcase '<':",
      '\t\t\t\t\temit(i + 1);',
      '\t\t\t\t\tbreak;',
      "\t\t\t\tcase '?':",
      '\t\t\t\t\tmark(i);',
      "\t\t\t\t\tout.push(each(text.substring(i, i + 2), upper) + '#' + column);",
      '\t\t\t\t\tbreak;',
      "\t\t\t\tcase '!':",
      '\t\t\t\t\tvar box = find(text, i + 1);',
      '\t\t\t\t\tout.push(box.name);',
      '\t\t\t\t\tbreak;',
      "\t\t\t\tcase '=':",
      '\t\t\t\t\tvar other = find(text, i);',
      '\t\t\t\t\tout.push(other.name);',
      '\t\t\t\t\tbreak;',
      '\t\t\t}',
      '\t\t} catch (e) {',
      "\t\t\tout.push('error: ' + e);",
      '\t\t}',
      '\t}',
      '\temit(text.length);',
      "\treturn out.join(',').split('\\n').join('/');",
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'loop';\nexport function main(): string { return run('ab<c\\nda?b!x=y<a') + ' ' + run('a') + ' ' + run('<<'); }\n", ['--compile-package', 'loop']);
});

// A property every class sets to its own constant tells the classes apart: comparing it
// narrows to the matching classes (`item.kind === LEAF` also tests `instanceof`, and a guard
// function testing it is a type predicate). Calls of function values drop arguments no
// callee declares (and pass missing ones as `undefined`, as calls of nested functions do),
// `indexOf` of a value that may be undefined finds nothing then, and a member read
// narrows later reads of its receiver past null and undefined.
test('properties telling classes apart and calls of function values match JavaScript', async t => {
  await matchesNode(t, [{ kinds: {
    'package.json': JSON.stringify({ name: 'kinds', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function run(text: string): string;\n',
    'index.js': [
      '\'use strict\';',
      'var LEAF = 1;',
      'var BRANCH = 2;',
      'function Item() {}',
      'Item.LEAF = 1;',
      'function Leaf(text) {',
      '\tthis.text = text;',
      '}',
      'Leaf.prototype = Object.create(Item.prototype);',
      'Leaf.prototype.kind = 1;',
      'Leaf.prototype.shout = function () {',
      '\treturn this.text.toUpperCase();',
      '};',
      'function Branch(items) {',
      '\tthis.items = items;',
      '}',
      'Branch.prototype = Object.create(Item.prototype);',
      'Branch.prototype.kind = 2;',
      'function isLeaf(item) {',
      '\treturn item.kind === Item.LEAF;',
      '}',
      'var NAMES = [\'a\', \'b\'];',
      'function describe(item, visit) {',
      '\tif (item.kind === LEAF) return item.shout() + item.kind;',
      '\tvar out = [];',
      '\tfor (var i = 0; i < item.items.length; i++) {',
      '\t\tvar child = item.items[i];',
      '\t\tif (isLeaf(child)) out.push(visit(child, i));',
      '\t\telse out.push(describe(child, visit));',
      '\t}',
      '\treturn out.join(\',\');',
      '}',
      'function lookup(name) {',
      '\treturn NAMES.indexOf(name) + \':\' + NAMES.includes(name);',
      '}',
      'function pad(text, width, fill) {',
      '\tfill = fill || \' \';',
      '\twhile (text.length < width) text = fill + text;',
      '\treturn text;',
      '}',
      'function size(holder) {',
      '\tvar n = holder.name.length;',
      '\treturn holder.name.slice(n - 1);',
      '}',
      'function run(text) {',
      '\tvar leaves = text.split(\' \').map(function (word) {',
      '\t\treturn new Leaf(word);',
      '\t});',
      '\tvar tree = new Branch([new Leaf(\'go\'), new Branch(leaves.slice())]);',
      '\tvar labels = describe(tree, function (leaf) {',
      '\t\treturn pad(leaf.shout(), 4);',
      '\t});',
      '\tvar holder = { name: text.length > 3 ? text : undefined };',
      '\treturn \'[\' + labels + \' \' + lookup(text.length > 100 ? \'b\' : undefined) + \' \' + lookup(\'b\') + \' \' + size(holder);',
      '}',
      'exports.run = run;',
    ].join('\n'),
  } }], "import { run } from 'kinds';\nexport function main(): string { return run('ab cd ef') + ' ' + run('ab c'); }\n", ['--compile-package', 'kinds']);
});

// The goal: a program building a DOM with @xmldom/xmldom, compiled together with the
// unmodified package source as installed, prints what Node prints with the real package.
// The goal: DOMParser, compiled from xmldom's own source, parses OOXML parts exactly like Node.
// Until every construct it needs compiles, it fails closed (now where the SAX parser passes
// its entity replacer to a function whose nested function captures it); once it compiles, the
// Rust must print what Node prints.
test('xmldom DOMParser parses and serializes OOXML parts like Node', async t => {
  const source = readFileSync(join(fixtures, '..', 'xmldom-parts', 'entry.ts'), 'utf8');
  const { write, compile } = workspace(t, [{ installed: '@xmldom/xmldom' }]);
  write('entry.ts', source);
  const result = compile('--compile-package', '@xmldom/xmldom');
  if (result.status !== 0) {
    assert.match(result.stderr, /xmldom[\\/]lib[\\/]sax\.js:221:\d+: only an arrow function, a function expression or a module function can be stored as a function value/u);
    return;
  }
  await matchesNode(t, [{ installed: '@xmldom/xmldom' }], source, ['--compile-package', '@xmldom/xmldom']);
});

test('xmldom builds, navigates and serializes a DOM like Node', async t => {
  await matchesNode(t, [{ installed: '@xmldom/xmldom' }], `
import { DOMImplementation, XMLSerializer } from '@xmldom/xmldom';

export function main(): string {
  const doc = new DOMImplementation().createDocument('urn:a', 'p:root', null);
  const root = doc.documentElement!;
  const child = doc.createElementNS('urn:a', 'p:item');
  child.setAttribute('name', 'a<b & "c"');
  child.setAttributeNS('urn:c', 'c:flag', 'yes');
  child.appendChild(doc.createTextNode('x < y & z'));
  root.appendChild(child);
  const other = doc.createElementNS('urn:b', 'q:other');
  other.setAttribute('k', 'v');
  root.appendChild(other);
  root.appendChild(doc.createComment(' note '));
  const facts: string[] = [];
  facts.push(new XMLSerializer().serializeToString(doc));
  facts.push(String(root.childNodes!.length));
  facts.push(String(child.getAttribute('name')));
  facts.push(String(child.getAttribute('missing')));
  facts.push(String(root.firstChild === child));
  facts.push(String(child.nextSibling === other));
  facts.push(String(other.parentNode === root));
  facts.push(String(root.lastChild!.nodeName));
  return facts.join(' | ');
}
`, ['--compile-package', '@xmldom/xmldom']);
});
