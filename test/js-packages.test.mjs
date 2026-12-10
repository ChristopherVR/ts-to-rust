import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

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
    for (const [name, files] of Object.entries(item)) {
      for (const [path, text] of Object.entries(files)) {
        const target = join(root, 'node_modules', name, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
    }
  }
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG);
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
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
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16(&self).unwrap() } }',
    'impl Show for f64 { fn show(self) -> String { format!("{self}") } }',
    'impl Show for bool { fn show(self) -> String { format!("{self}") } }',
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
  assert.match(generated, /Arc<::std::sync::RwLock<T>>/u);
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
    [{ 'index.js': "function f(x) { return x; }\nfunction g() { return f(1) + f('a'); }\nexports.g = g;\n" }, 'g',
      /index\.js:1:12: cannot infer the type of parameter x: conflicting types: number \| string/u],
    [{ 'index.js': 'function f() { return arguments.length; }\nexports.f = f;\n' }, 'f', /index\.js:1:23: `arguments` is unsupported/u],
    [{ 'index.js': 'function f(n) {\n  if (n > 1) { var k = n; }\n  return k;\n}\nfunction h() { return f(2); }\nexports.h = h;\n' }, 'h',
      /index\.js:3:10: var k is used outside the block that declares it/u],
    [{ 'index.js': 'var x = 1;\nconsole.log(x);\nexports.x = x;\n' }, 'x',
      /index\.js:2:1: unsupported top-level statement in a JavaScript module/u],
    [{ 'index.js': "var other = require('other');\nexports.x = other.x;\n" }, 'x',
      /index\.js:1:13: package dependency other is not compiled/u],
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

// xmldom does not compile yet; it must fail closed at the first statement the compiler cannot
// model, and the coverage report must name what blocks it.
test('xmldom fails closed at its module setup and reports coverage', t => {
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
  assert.ok(report.unsupportedTopLevel.some(entry => entry.startsWith('lib/dom.js:')));
  assert.ok(report.slots.anyResolved > 0);
});

test('bare JavaScript packages need --compile-package', t => {
  const { write, compile } = workspace(t, ['shapes']);
  write('entry.ts', "import { label } from 'shapes';\nexport function f(): string { return label('a', 2); }\n");
  assert.match(compile().stderr, /bare dependency requires an explicit tsconfig paths alias, --allow-package or --compile-package/u);
});
