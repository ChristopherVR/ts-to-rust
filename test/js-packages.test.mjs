import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { nativeDependencies, runRust } from './support/host.mjs';
import { frontEnd } from './support/front-end.mjs';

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
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...flags, ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

const wideCodec = {
  codec: {
    'package.json': JSON.stringify({ name: 'codec', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      type Input = string | number[] | Uint8Array;
      export function size(data: Input): number;
      export function width(this: void, data: Input): number;
      export function bytes(data: Uint8Array | Uint16Array): number;
    `,
    'index.js': `
      function size(data) { return data.length; }
      function width(data) { return data.length; }
      function bytes(data) { return data.byteLength; }
      exports.bytes = bytes;
      exports.size = size;
      exports.width = width;
    `,
  },
};

test('package input unions specialize independently from checked callers', async t => {
  await matchesNode(t, [wideCodec], `
    import { size as count, width, bytes as byteCount } from 'codec';
    export function bytes(): number { return count(new Uint8Array([1, 2, 3])); }
    export function text(): number { return width('test'); }
    export function words(): number { return byteCount(new Uint16Array([1, 2])); }
  `, ['--compile-package', 'codec']);
});

// The program resolves the package's ESM declarations under bundler conditions while the package
// is typed from its CommonJS ones: the program's calls are evidence for the same declarations, so
// callbacks it passes (an option, an argument) seed their declared types, and only the overload
// it calls seeds the constructor.
const dualDeclarations = `
  export interface FormatOptions { digits?: number; decorate?: (text: string) => string }
  export declare function format(value: number, options?: FormatOptions): string;
  export declare function each(values: number[], visit: (value: number, index: number) => void): void;
  export declare class Counter {
    constructor(start?: number);
    constructor(onChange: (count: number) => void);
    add(step: number): number;
  }
`;
const dual = {
  dual: {
    'package.json': JSON.stringify({ name: 'dual', main: 'lib/index.cjs', exports: { '.': {
      import: { types: './esm/index.d.ts', default: './lib/index.cjs' },
      require: { types: './lib/index.d.cts', default: './lib/index.cjs' } } } }),
    'esm/index.d.ts': dualDeclarations,
    'lib/index.d.cts': dualDeclarations,
    'lib/index.cjs': `
      function format(value, options) {
        var text = String(value * ((options && options.digits) || 1));
        var decorate = options && options.decorate;
        return decorate ? decorate(text) : text;
      }
      function each(values, visit) { for (var i = 0; i < values.length; i++) visit(values[i], i); }
      function Counter(start) { this.count = start || 0; }
      Counter.prototype.add = function (step) { this.count += step; return this.count; };
      exports.format = format;
      exports.each = each;
      exports.Counter = Counter;
    `,
  },
};

test('packages with CommonJS and ESM declarations take the program calls as evidence', async t => {
  await matchesNode(t, [dual], `
    import { Counter, each, format } from 'dual';
    export function money(): string { return format(3.14159, { digits: 2, decorate: text => text + ' USD' }); }
    export function plain(): string { return format(2.5); }
    export function visited(): string {
      const seen: string[] = [];
      each([4, 5], (value, index) => { seen.push(index + ':' + value); });
      return seen.join(',');
    }
    export function counted(): number { const counter = new Counter(3); counter.add(2); return counter.add(1); }
  `, ['--compile-package', 'dual']);
});

// fflate's overloaded constructors shuffle their arguments in an opening `if`:
// `if (typeof opts == 'function') cb = opts, opts = {};` retypes `opts` from the callback to an
// options object. The argument and the local after the prologue are typed separately.
const shuffle = {
  shuffle: {
    'package.json': JSON.stringify({ name: 'shuffle', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export interface StreamOptions { level?: number }
      export type Handler = (chunk: number, final: boolean) => void;
      export declare class Stream {
        constructor(opts: StreamOptions, cb?: Handler);
        constructor(cb?: Handler);
        ondata: Handler;
        push(n: number, final: boolean): void;
      }
      export declare function scale(data: number[], opts?: StreamOptions): number[];
      export declare function label(name: string, prefix?: string | number): string;
      export declare function wrapped(): string;
    `,
    'index.js': `
      var Stream = /*#__PURE__*/ (function () {
        function Stream(opts, cb) {
          // no StrmOpt here
          if (typeof opts == 'function')
            cb = opts, opts = {};
          this.ondata = cb;
          this.level = opts ? opts.level || 2 : 1;
        }
        Stream.prototype.push = function (n, final) { this.ondata(n * this.level, final); };
        return Stream;
      }());
      exports.Stream = Stream;
      function scale(data, opts) {
        if (typeof opts != 'object') { opts = { level: 3 }; }
        return data.map(function (n) { return n * opts.level; });
      }
      exports.scale = scale;
      function label(name, prefix) {
        if (typeof prefix === 'number') prefix = '#' + prefix;
        return (prefix || '') + name;
      }
      exports.label = label;
      // Each call of a module function has its own copy: one passes a callback, one options.
      function wrap(opts, cb) {
        if (typeof opts == 'function') {
          cb = opts;
          opts = { n: 7 };
        }
        return cb(opts.n);
      }
      function twice(n) { return n * 2; }
      exports.wrapped = function () { return wrap(twice) + ',' + wrap({ n: 5 }, twice); };
    `,
  },
};

test('package parameters retyped by an argument-shuffling prologue match JavaScript', async t => {
  await matchesNode(t, [shuffle], `
    import { Stream, label, scale, wrapped } from 'shuffle';
    export function streamed(): string {
      let out = '';
      const s = new Stream((chunk, final) => { out += chunk + ':' + final + ' '; });
      s.push(3, false);
      s.push(4, true);
      const t = new Stream();
      t.ondata = chunk => { out += '[' + chunk + ']'; };
      t.push(5, true);
      return out;
    }
    export function scaled(): string { return scale([1, 2]).join(',') + '/' + scale([1, 2], { level: 5 }).join(','); }
    export function labels(): string { return label('a') + label('b', 7) + label('c', 'x:'); }
    export function wraps(): string { return wrapped(); }
  `, ['--compile-package', 'shuffle']);
});

test('argument-shuffling prologues fail closed on arguments of both kinds and outside the pattern', t => {
  const cases = [
    // One constructor takes a callback from one call and options from another.
    ["import { Stream } from 'shuffle';\nexport function g(): number { new Stream(() => {}); new Stream({ level: 2 }); return 1; }\n",
      undefined, /index\.js:\d+:\d+: cannot infer the type of parameter opts: conflicting types: fn \| record \(the calls pass it values the opening typeof test tells apart/u],
    // `arguments` aliases the parameters of a sloppy-mode function: no split.
    ["import { Stream } from 'shuffle';\nexport function g(): number { new Stream(() => {}); return 1; }\n",
      text => text.replace('this.ondata = cb;', 'this.ondata = cb; this.n = arguments.length;'),
      /index\.js:\d+:\d+: cannot infer the type of parameter opts: conflicting types: fn \| record$/mu],
    // A read of the parameter after its write in the prologue: no split.
    ["import { Stream } from 'shuffle';\nexport function g(): number { new Stream(() => {}); return 1; }\n",
      text => text.replace('cb = opts, opts = {};', 'cb = opts, opts = {}, cb = opts.f || cb;'),
      /index\.js:\d+:\d+: cannot infer the type of parameter opts: conflicting types: fn \| record$/mu],
  ];
  for (const [entry, change, message] of cases) {
    const files = { ...shuffle.shuffle };
    if (change) files['index.js'] = change(files['index.js']);
    const { write, compile } = workspace(t, [{ shuffle: files }]);
    write('entry.ts', entry);
    const result = compile('--compile-package', 'shuffle');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});

test('package inference preserves multiple typed array kinds in fields and returned values', async t => {
  await matchesNode(t, [{ samples: {
    'package.json': JSON.stringify({ name: 'samples', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(mode: number): string;',
    'index.js': `
      function select(mode) {
        if (mode === 0) return new Uint16Array([65537, 65535]);
        if (mode === 1) return new Int8Array([128, 255]);
        return new Float32Array([0.1, -0]);
      }
      function Reader(data) { this.data = data; }
      Reader.prototype.describe = function () {
        return [Object.prototype.toString.call(this.data), String(this.data.length),
          String(this.data.byteLength), String(this.data[0]), String(this.data[8])].join('/');
      };
      exports.run = function (mode) { return new Reader(select(mode)).describe(); };`,
  } }], "import { run } from 'samples'; export function main(): string { return [run(0), run(1), run(2)].join('|'); }",
  ['--compile-package', 'samples']);
});

test('package inference distinguishes typed arrays from ordinary arrays and Buffers in a single reader', async t => {
  await matchesNode(t, [{ reader: {
    'package.json': JSON.stringify({ name: 'reader', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.inspect = function () {
        return [String(Array.isArray(this.data)), String(Buffer.isBuffer(this.data)),
          String(this.data instanceof Uint8Array), String(this.data instanceof Uint16Array),
          String(this.data.byteLength), String(this.data[1])].join(',');
      };
      exports.run = function () {
        return [new Reader([3, 7]).inspect(), new Reader(Buffer.from([3, 8])).inspect(),
          new Reader(new Uint8Array([3, 260])).inspect(), new Reader(new Uint16Array([3, 260])).inspect()].join('|');
      };`,
  } }], "import { run } from 'reader'; export function main(): string { return run(); }",
  ['--compile-package', 'reader']);
});

test('package methods use later overload parameters and allow shorter calls', async t => {
  await matchesNode(t, [{ counter: {
    'package.json': JSON.stringify({ name: 'counter', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export class Counter {
        count(): number;
        count(step: number): number;
        static scale(): number;
        static scale(by: number): number;
      }
    `,
    'index.js': `
      function Counter() { this.total = 0; }
      Counter.prototype.count = function (step) {
        if (step !== undefined) this.total += step;
        return this.total;
      };
      Counter.scale = function (by) { return by === undefined ? 1 : by * 2; };
      exports.Counter = Counter;
    `,
  } }], `
    import { Counter } from 'counter';
    export function read(): number {
      const c = new Counter();
      c.count(Counter.scale(4));
      return c.count() + Counter.scale();
    }
  `, ['--compile-package', 'counter']);
});

test('default-imported CommonJS constructors take input evidence from new expressions', async t => {
  await matchesNode(t, [{ counter: {
    'package.json': JSON.stringify({ name: 'counter', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      declare class Counter {
        constructor(data: string | number[] | Uint8Array);
        read(): number;
      }
      export = Counter;
    `,
    'index.js': `
      function Counter(data) { this.total = data.length; }
      Counter.prototype.read = function () { return this.total; };
      module.exports = Counter;
    `,
  } }], `
    import Counter from 'counter';
    export function read(): number {
      const data: number[] = [10, 20, 30];
      return new Counter(data).read();
    }
  `, ['--compile-package', 'counter']);
});

test('consumer input evidence preserves specialized calls inside the package', async t => {
  await matchesNode(t, [{ codec: {
    ...wideCodec.codec,
    'index.d.ts': wideCodec.codec['index.d.ts'] + 'export function internal(): number;',
    'index.js': wideCodec.codec['index.js'] + "function internal() { return size('x'); } exports.internal = internal;",
  } }], `
    import { size, internal } from 'codec';
    export function read(): number { return size([1, 2]) + internal(); }
  `, ['--compile-package', 'codec']);
});

test('package input unions preserve length across consumer modules', async t => {
  await matchesNode(t, [wideCodec], `
    import { size, width } from 'codec';
    import { helper } from './helper';
    export function value(): number { return helper() + size(new Uint8Array(2)) + width('x'); }
  `, ['--compile-package', 'codec'], {
    'helper.ts': "import { size } from 'codec'; export function helper(): number { return size('test'); }",
  });
});

// Run every exported zero-argument function in Node (bundled with the real package) and in
// Rust (compiled from the same package source), and compare the printed results.
async function matchesNode(t, packages, source, flags, modules = {}, external = []) {
  const { root, run, write, compile } = workspace(t, packages);
  for (const [path, text] of Object.entries(modules)) write(path, text);
  write('entry.ts', source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', external, logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const names = Object.keys(js);
  const lines = [];
  for (const name of names) lines.push(String(await js[name]()));
  success(compile(...flags));
  // A program that needs host crates (local time, for one) builds with Cargo.
  const deps = join(root, 'generated.deps.toml');
  const crates = existsSync(deps) ? nativeDependencies(readFileSync(deps, 'utf8')) : [];
  if (crates.length) {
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
  // A result can contain its own newlines (serialized XML). Compare the
  // complete stream, including the newline printed after every result.
  const output = run(executable, []);
  success(output);
  assert.equal(output.stdout, lines.map(line => line + '\n').join(''));
  return readFileSync(join(root, 'generated.rs'), 'utf8');
}

// xpath's `nodeAt(this.nodes, this.iteratorIndex)`: fields a constructor sets only for some
// kinds of result, so both the array and the index may be undefined.
test('an element read of a maybe-undefined array at a maybe-undefined index matches Node', async t => {
  await matchesNode(t, [{ results: {
    'package.json': JSON.stringify({ name: 'results', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      var nodeAt = function (nodes, index) {
        var node = nodes[index];
        return node === undefined ? null : node;
      };
      function Result(kind, v) {
        if (kind !== 2) this.nodes = v;
        if (kind === 1) this.i = 0;
      }
      Result.prototype.size = function () { return this.nodes === undefined ? -1 : this.nodes.length; };
      Result.prototype.next = function () {
        var node = nodeAt(this.nodes, this.i);
        if (node !== null) this.i++;
        return node;
      };
      exports.run = function () {
        var r = new Result(1, ['a', 'b']);
        var out = [r.next(), r.next(), r.next()].join(',') + ':' + new Result(2, []).size();
        return out + ':' + new Result(3, ['x']).next();
      };`,
  } }], `import { run } from 'results'; export function main(): string { return run(); }`,
  ['--compile-package', 'results']);
});

// xmldom's ElementAttributes.getLocalName(i), which nothing calls, while the program has a
// function and a record field named getLocalName: the method is left out.
test('a method only a program name of the same name keeps, and nothing calls, is left out', async t => {
  await matchesNode(t, [{ attrs: {
    'package.json': JSON.stringify({ name: 'attrs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function names(list: string[]): string;',
    'index.js': `
      function Attrs() {}
      Attrs.prototype = {
        add: function (q) { this[this.length++] = { qName: q }; },
        length: 0,
        getLocalName: function (i) { return this[i].localName; },
        getQName: function (i) { return this[i].qName; },
      };
      exports.names = function (list) {
        var a = new Attrs();
        for (var i = 0; i < list.length; i++) a.add(list[i]);
        var out = '';
        for (var j = 0; j < a.length; j++) out += a.getQName(j) + ';';
        return out;
      };`,
  } }], `import { names } from 'attrs';
function getLocalName(name: string): string { return name.slice(name.indexOf(':') + 1); }
const deps = { getLocalName };
export function main(): string { return names(['a:x', 'b:y']).split(';').map(name => deps.getLocalName(name)).join(','); }`,
  ['--compile-package', 'attrs']);
});

test('package locals can change between instances and primitives and update missing counters', async t => {
  await matchesNode(t, [{ values: {
    'package.json': JSON.stringify({ name: 'values', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(useText: boolean): string;',
    'index.js': `
      function Box(n) { this.n = n; }
      function describe(data) {
        if (data instanceof Box) return 'box' + data.n;
        return data.toUpperCase();
      }
      exports.run = function(useText) {
        var value = new Box(7), i, count;
        if (useText) { value = 'word'; count = 4; }
        count++;
        --count;
        for (i = 0; i < 3; i++) count++;
        return describe(value) + ':' + count + ':' + i;
      };`,
  } }], `import { run } from 'values'; export function main(): string { return run(true) + '/' + run(false); }`,
  ['--compile-package', 'values']);
});

test('variadic defaults keep the first defined field and independent call shapes', async t => {
  await matchesNode(t, [{ options: {
    'package.json': JSON.stringify({ name: 'options', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'codec.js': "exports.decode = function decode(value) { return value.toUpperCase(); };",
    'settings.js': "exports.enabled = false; exports.size = 7; exports.tag = 'default';",
    'defaults.js': `
      exports.fill = function() {
        var out = {}, i, k;
        for (i = 0; i < arguments.length; i++) {
          for (k in arguments[i]) {
            if (Object.prototype.hasOwnProperty.call(arguments[i], k) && typeof out[k] === 'undefined') {
              out[k] = arguments[i][k];
            }
          }
        }
        return out;
      };`,
    'index.js': `
      var util = require('./defaults');
      var codec = require('./codec');
      var settings = require('./settings');
      function make(n) { return { count: n, enabled: false, label: '' }; }
      function pick(flag) {
        var patch = flag ? { count: 0 } : {};
        return util.fill(patch, { count: 5 }).count;
      }
      exports.run = function() {
        var a = util.fill(make(0), { count: 3, enabled: true, label: 'fallback' });
        var b = util.fill({ count: 'x', payload: null }, { payload: 'fallback', width: 4 });
        var c = util.fill({ width: undefined }, { width: 6 }, { width: 8 });
        var handlers = util.fill({ enabled: true }, { decode: codec.decode });
        var config = util.fill({ enabled: true }, settings);
        return a.count + ':' + a.enabled + ':' + a.label + ':' + b.count + ':' + b.payload + ':' + b.width + ':' + c.width
          + ':' + pick(true) + ':' + pick(false) + ':' + handlers.decode('ok')
          + ':' + config.enabled + ':' + (config.size + 1) + ':' + config.tag.toUpperCase();
      };`,
  } }], `import { run } from 'options'; export function main(): string { return run(); }`,
  ['--compile-package', 'options']);
});

test('absent browser globals throw at the first read and respect typeof and shadowing', async t => {
  await matchesNode(t, [{ browser: {
    'package.json': JSON.stringify({ name: 'browser', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `export function fallback(): string;
      export function local(self: number): number;
      export function detect(): string;`,
    'index.js': `
      exports.fallback = function() {
        var trace = 'enter';
        try {
          try {
            trace += ':probe';
            var Builder = self.BlobBuilder || self.WebKitBlobBuilder;
            var builder = new Builder();
            return builder.finish();
          } finally {
            trace += ':finally';
          }
        } catch (error) {
          return trace + ':' + (error instanceof ReferenceError) + ':' + error.message;
        }
      };
      exports.local = function(self) { return self + 1; };
      exports.detect = function() {
        if (typeof window !== 'undefined') return window.location.href;
        return typeof document;
      };`,
  } }], `import { fallback, local, detect } from 'browser';
    export function main(): string { return fallback() + '/' + local(4) + '/' + detect(); }`,
  ['--compile-package', 'browser']);
});

test('compiled packages retain installed Node declarations after replacing their public types', async t => {
  await matchesNode(t, [{
    '@types/node': {
      'package.json': JSON.stringify({ name: '@types/node', types: 'index.d.ts' }),
      'index.d.ts': `
        interface Buffer extends Uint8Array { toString(encoding?: string): string; }
        declare const Buffer: { from(text: string): Buffer; };
      `,
    },
    encode: {
      'package.json': JSON.stringify({ name: 'encode', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': '/// <reference types="node" />\nexport function encode(text: string): Buffer;',
      'index.js': 'function encode(text) { return Buffer.from(text); } exports.encode = encode;',
    },
  }], `
    import { encode } from 'encode';
    export function main(): string { return encode('café').toString('hex'); }
  `, ['--compile-package', 'encode']);
});

test('nested private factory methods receive declared inputs through recursive interfaces', async t => {
  await matchesNode(t, [{ tree: {
    'package.json': JSON.stringify({ name: 'tree', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      interface Leaf { label(prefix: string, suffix?: string): string; }
      interface Branch { step(delta: number): Branch; leaf(): Leaf; }
      export function tree(): Branch;
    `,
    'index.js': `
      function Label(value) { this.value = value; }
      Label.prototype.label = function(prefix, suffix) { return prefix + this.value + (suffix || ""); };
      function Node() { this.n = 0; }
      Node.prototype.step = function(delta) { this.n += delta; return this; };
      Node.prototype.leaf = function() { return new Label(this.n); };
      function tree() { return new Node(); }
      exports.tree = tree;
    `,
  } }], `
    import { tree } from 'tree';
    export function main(): string {
      const root = tree();
      const a = root.step(3).leaf().label('a');
      return a + root.step(4).leaf().label('b', '!');
    }
  `, ['--compile-package', 'tree']);
});

test('returned interfaces seed optional callback omissions and constrained arguments on private classes', async t => {
  await matchesNode(t, [{ archive: {
    'package.json': JSON.stringify({ name: 'archive', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      interface Entry { read<T extends 'text' | 'bytes'>(format: T, progress?: (n: number) => void): string; }
      export class Archive { file(found: boolean): Entry | null; }
    `,
    'index.js': `
      function EntryImpl() {}
      EntryImpl.prototype.read = function(format, progress) {
        if (progress) progress(1);
        return format === "text" ? "plain" : "binary";
      };
      function Archive() {}
      Archive.prototype.file = function(found) {
        if (found) return new EntryImpl();
        return null;
      };
      exports.Archive = Archive;
    `,
  } }], `
    import { Archive } from 'archive';
    export function main(): string {
      const archive = new Archive();
      const entry = archive.file(true)!;
      return entry.read('text') + '/' + entry.read('bytes', undefined) + '/' + String(archive.file(false) === null);
    }
  `, ['--compile-package', 'archive']);
});

test('literal format arguments specialize generic package method results and keep promise order', async t => {
  await matchesNode(t, [{ archive: {
    'package.json': JSON.stringify({ name: 'archive', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      interface Formats { text: string; bytes: Uint8Array }
      interface Entry { read<T extends keyof Formats>(format: T): Promise<Formats[T]> }
      export class Archive { file(): Entry; }
    `,
    'index.js': `
      function Entry() {}
      Entry.prototype.read = function(format) {
        if (format === "text") return Promise.resolve("hello");
        return Promise.resolve(new Uint8Array([65, 66]));
      };
      function Archive() {}
      Archive.prototype.file = function() { return new Entry(); };
      exports.Archive = Archive;
    `,
  } }], `
    import { Archive } from 'archive';
    export async function main(): Promise<string> {
      const entry = new Archive().file();
      const log: string[] = [];
      const text = entry.read("text").then(value => { log.push(value.toUpperCase()); });
      const bytes = entry.read("bytes").then(value => { log.push(value.join(",")); });
      log.push("sync");
      await bytes;
      await text;
      return log.join("/");
    }
  `, ['--compile-package', 'archive']);
});

test('a single caller selects the other arm of a literal format comparison', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      interface Result { text: string; count: number }
      export class Reader { get<T extends keyof Result>(kind: T): Result[T] }
    `,
    'index.js': `
      function Reader() {}
      Reader.prototype.get = function(kind) { return "text" !== kind ? 41 : "x"; };
      exports.Reader = Reader;
    `,
  } }], `
    import { Reader } from 'data';
    export function main(): string { return String(new Reader().get("count") + 1); }
  `, ['--compile-package', 'data']);
});

test('format methods retain dynamic callers, omitted arguments and existing method names', async t => {
  await matchesNode(t, [{ archive: {
    'package.json': JSON.stringify({ name: 'archive', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export class Archive {
        read<T extends 'text' | 'bytes'>(format: T, suffix?: string): string;
        readAtTag0(): string;
        other(): string;
      }
    `,
    'index.js': `
      function Archive() {}
      Archive.prototype.read = function(format, suffix) {
        if (format === "text") return "t" + (suffix || "!");
        return "b" + (suffix || "?");
      };
      Archive.prototype.readAtTag0 = function() { return "existing"; };
      Archive.prototype.other = function() { return this.read("bytes", "."); };
      exports.Archive = Archive;
    `,
  } }], `
    import { Archive } from 'archive';
    function call(archive: Archive, format: 'bytes' | 'text'): string {
      return archive.read(format);
    }
    export function main(): string {
      const archive = new Archive();
      return [archive.read("text"), archive.read("text", "+"), archive.read("bytes"),
        call(archive, "bytes"), call(archive, "text"), archive.other(), archive.readAtTag0()].join("/");
    }
  `, ['--compile-package', 'archive']);
});

test('declared dictionary interfaces can hold instances of a private class', async t => {
  await matchesNode(t, [{ store: {
    'package.json': JSON.stringify({ name: 'store', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `interface Item { value: number; read(): number; }
      export declare class Store { items: { [name: string]: Item }; get(name: string): number; }`,
    'index.js': `'use strict';
      function Entry(n) { this.value = n; }
      Entry.prototype.read = function() { return this.value; };
      function Store() { this.items = Object.create(null); this.items['abc'] = new Entry(7); }
      Store.prototype.get = function(name) { var item = this.items[name]; return item ? item.read() : -1; };
      exports.Store = Store;`,
  } }], `import { Store } from 'store';
    export function main(): string {
      const store = new Store();
      return store.get('abc') + ':' + store.get('missing');
    }`, ['--compile-package', 'store']);
});

test('a for-in key supplies a present entry to the first dictionary read', async t => {
  await matchesNode(t, [{ store: {
    'package.json': JSON.stringify({ name: 'store', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `interface Entry { value: number }
      export declare class Store { count(): number; forEach(cb: (key: string, item: Entry) => void): void; }`,
    'index.js': `
      function Entry(value) { this.value = value; }
      function Store() {
        this.files = Object.create(null);
        this.files["a"] = new Entry(2);
        this.files["b"] = new Entry(5);
      }
      Store.prototype.count = function() {
        var n = 0;
        this.forEach(function(name, item) { if (name && item) n++; });
        return n;
      };
      Store.prototype.forEach = function(cb) {
        var key, item;
        for (key in this.files) {
          item = this.files[key];
          cb(key, item);
        }
      };
      exports.Store = Store;`,
  } }], `import { Store } from 'store';
    export function main(): string {
      const out: string[] = [];
      const store = new Store();
      out.push(String(store.count()));
      store.forEach((name, entry) => { out.push(name + ':' + entry.value); });
      return out.join(',');
    }`, ['--compile-package', 'store']);
});

test('for-in preserves stored undefined and reads after deleting a dictionary entry', async t => {
  await matchesNode(t, [{ store: {
    'package.json': JSON.stringify({ name: 'store', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      exports.run = function() {
        var d = Object.create(null);
        d["one"] = 1;
        d["two"] = undefined;
        var out = "";
        for (var key in d) {
          var first = d[key];
          delete d[key];
          out += key + ":" + String(first) + "/" + String(d[key]) + ";";
        }
        return out;
      };`,
  } }], "import { run } from 'store'; export function main(): string { return run(); }", ['--compile-package', 'store']);
});

test('a directly exported anonymous function receives default import declaration evidence', async t => {
  await matchesNode(t, [{ decorate: {
    'package.json': JSON.stringify({ name: 'decorate', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'declare function decorate(n: number): string; export = decorate;',
    'index.js': "var prefix = 'value'; module.exports = function(n) { return prefix + (n + 1); };",
  } }], `import decorate from 'decorate'; export function trace(): string { return decorate(6); }`,
  ['--compile-package', 'decorate']);
});

test('directly required CommonJS functions preserve lexical scope, aliases and call shapes', async t => {
  await matchesNode(t, [{ loaders: {
    'package.json': JSON.stringify({ name: 'loaders', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'codec.js': `
      var tsrDefault = 3;
      module.exports = function(value) {
        if (typeof value === 'string') return value.toUpperCase();
        return value + tsrDefault;
      };`,
    'label.js': "var prefix = 'id'; module.exports = n => prefix + n;",
    'step.js': 'function advance(n) { return n + 1; } module.exports = advance;',
    'index.js': `
      var decode = require('./codec');
      var label = require('./label');
      var next = require('./step');
      var tsrDefault = 100;
      exports.run = function() {
        return label(next(decode(4))) + ':' + decode('abc') + ':' + tsrDefault;
      };`,
  } }], `import { run } from 'loaders'; export function trace(): string { return run(); }`,
  ['--compile-package', 'loaders']);
});

test('prototype methods from another module keep their receiver and lexical bindings', async t => {
  await matchesNode(t, [{ counter: {
    'package.json': JSON.stringify({ name: 'counter', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare class Counter { constructor(n: number); add(n: number): number; }',
    'index.js': `'use strict';
      var factor = 100;
      var tsrPrototypeMethod0 = 1;
      function Counter(n) { this.n = n + factor; }
      Counter.external = { Promise: Promise };
      Counter.prototype.add = require('./add');
      exports.Counter = Counter;`,
    'add.js': `'use strict';
      var factor = 2;
      var tsrPrototypeMethod0 = 5;
      function step(n) { return n * factor + tsrPrototypeMethod0; }
      module.exports = function(n) { this.n += step(n); return this.n; };`,
  } }], `import { Counter } from 'counter';
    export function main(): string {
      const c = new Counter(1);
      return c.add(2) + ':' + c.add(3);
    }`, ['--compile-package', 'counter']);
});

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

test('package locals reassigned from numbers to arrays retain their array values', async t => {
  await matchesNode(t, [{ reassigned: {
    'package.json': JSON.stringify({ name: 'reassigned', main: 'index.js' }),
    'index.js': 'function h() { var x = 1; x = [1]; return x; }\nexports.h = h;\n',
  } }], `
    import { h } from 'reassigned';
    export function run(): string { const x = h(); return Array.isArray(x) ? x.join(',') : String(x); }
  `, ['--compile-package', 'reassigned']);
});

test('a package local can switch from a number to a returned record', async t => {
  await matchesNode(t, [{ changing: {
    'package.json': JSON.stringify({ name: 'changing', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function h(): number | { n: number };',
    'index.js': 'function h() { var x = 1; x = { n: 1 }; return x; }\nexports.h = h;\n',
  } }], `import { h } from 'changing';
    export function trace(): string {
      const x = h();
      return typeof x === 'number' ? 'number' : 'record:' + x.n;
    }`, ['--compile-package', 'changing']);
});

test('JavaScript packages fail closed at their JavaScript source position', t => {
  const cases = [
    [{ 'index.js': 'function h() { var x = [1]; x = { n: 1 }; return x; }\nexports.h = h;\n' }, 'h',
      /index\.js:1:1: cannot infer the type of the result: conflicting types: /u],
    [{ 'index.js': 'function f() { return arguments[0] ? 1 : 2; }\nexports.f = f;\n' }, 'f', /index\.js:1:23: `arguments` is unsupported/u],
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

test('an ES module package without declarations compiles from its source', t => matchesNode(t, [{ esm: {
  'package.json': JSON.stringify({ name: 'esm', type: 'module', main: 'index.js' }), 'index.js': 'export const x = 1;\n' } }],
"import { x } from 'esm';\nexport function main(): number { return x; }\n", ['--compile-package', 'esm']));

test('missing packages are rejected', t => {
  const { write, compile } = workspace(t, []);
  write('entry.ts', "export function g(): number { return 1; }\n");
  assert.match(compile('--compile-package', 'absent').stderr, /--compile-package absent: package is not installed/u);
});

test('inference coverage reports resolved slots and failure kinds', t => {
  const { root, run } = workspace(t, ['shapes']);
  const report = JSON.parse(success(frontEnd(root, ['infer', '--package', 'shapes', '--from', root])));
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
    '\treturn arguments[0];',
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

test('xmldom compiles a DOMParser entry and reports coverage', t => {
  const { root, run, write, compile } = workspace(t, []);
  const installed = fileURLToPath(new URL('../node_modules/@xmldom/xmldom', import.meta.url));
  cpSync(installed, join(root, 'node_modules', '@xmldom', 'xmldom'), { recursive: true });
  write('entry.ts', "import { DOMParser } from '@xmldom/xmldom';\n"
    + "export function f(): string { return new DOMParser().parseFromString('<a/>', 'text/xml').documentElement?.nodeName ?? ''; }\n");
  success(compile('--compile-package', '@xmldom/xmldom'));
  const report = JSON.parse(success(frontEnd(root, ['infer', '--package', '@xmldom/xmldom', '--from', root])));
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

test('constructor-assigned receiver methods preserve per-instance state', async t => {
  await matchesNode(t, [{ counter: {
    'package.json': JSON.stringify({ name: 'counter', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(n: number): string;',
    'index.js': `
      function Counter() {
        if (arguments.length) throw new Error('no arguments');
        this.total = 0;
        this.advance = function (step) {
          this.total += step;
          return this.total;
        };
      }
      Counter.prototype.read = function () { return this.total; };
      function run(n) {
        var a = new Counter(), b = new Counter();
        a.advance(n); b.advance(1);
        return a.advance(2) + ':' + b.advance(3) + ':' + a.advance(4) + ':' + b.read();
      }
      exports.run = run;
    `,
  } }], "import { run } from 'counter'; export function trace(): string { return run(5); }", ['--compile-package', 'counter']);
});

test('instance copy loops preserve shared fields and skip enumerable methods', async t => {
  await matchesNode(t, [{ copies: {
    'package.json': JSON.stringify({ name: 'copies', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Cell() { this.value = 0; }
      function Box() {
        this.cell = new Cell();
        this.values = [];
        this.label = "initial";
        this.clone = function() {
          var other = new Box();
          for (var key in this) {
            if (typeof this[key] !== "function") other[key] = this[key];
          }
          return other;
        };
      }
      Box.prototype.describe = function() { return this.label + this.cell.value; };
      exports.run = function() {
        var first = new Box();
        first.label = "source";
        var second = first.clone();
        second.cell.value = 9;
        second.values.push(3);
        var before = second.describe();
        second.label = "copy";
        return before + ":" + first.describe() + ":" + second.clone().describe() + ":" + first.values.length;
      };`,
  } }], "import { run } from 'copies'; export function main(): string { return run(); }", ['--compile-package', 'copies']);
});

test('constructor method lowering rejects captures and early reads', t => {
  for (const [prefix, body] of [
    ['var initial = 1;', 'return this.n + initial;'],
    ['this.seen = typeof this.next;', 'return this.n;'],
  ]) {
    const { write, compile } = workspace(t, [{ counter: {
      'package.json': JSON.stringify({ name: 'counter', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(): number;',
      'index.js': [
        'function Counter() {', prefix, 'this.n = 1;',
        'this.next = function () {', body, '}; }',
        'function run() { return new Counter().next(); }',
        'exports.run = run;',
      ].join('\n'),
    } }]);
    write('entry.ts', "import { run } from 'counter'; export function read(): number { return run(); }");
    const result = compile('--compile-package', 'counter');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /function value using|unsupported|cannot infer/u);
  }
});

test('Node Buffer feature checks in CommonJS select the modern allocation and conversion paths', async t => {
  await matchesNode(t, [{ binary: {
    'package.json': JSON.stringify({ name: 'binary', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function convert(text: string): string;',
    'utils.js': `
      module.exports = {
        alloc: function(size) {
          if (Buffer.alloc) return Buffer.alloc(size);
          var legacy = new Buffer(size);
          legacy.fill(0);
          return legacy;
        },
        from: function(data, encoding) {
          if (Buffer.from && Buffer.from !== Uint8Array.from) return Buffer.from(data, encoding);
          return new Buffer(data, encoding);
        }
      };
    `,
    'index.js': `
      var utils = require('./utils');
      exports.convert = function(text) {
        var bytes = utils.alloc(3);
        var encoded = utils.from(text, 'utf-8');
        var copied = utils.from(new Uint8Array([65, 66]));
        bytes[1] = 255;
        if (!Buffer.isBuffer(bytes)) return 'wrong type';
        return encoded.toString('hex') + '/' + bytes.slice(1).toString('hex') + '/' + copied.toString();
      };
    `,
  } }], `
    import { convert } from 'binary';
    export function run(): string { return convert('aΩ🙂'); }
  `, ['--compile-package', 'binary']);
});

test('typed array constructors dispatch primitive lengths and mixed array copies once', async t => {
  await matchesNode(t, [{ binary: {
    'package.json': JSON.stringify({ name: 'binary', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(input) { this.input = input; this.calls = 0; }
      Reader.prototype.take = function() { this.calls++; return this.input; };
      Reader.prototype.read = function() {
        try {
          var bytes = new Uint8Array(this.take());
          return bytes.length + ':' + bytes.join(',') + ':' + this.calls;
        } catch (e) { return e.name + ':' + e.message + ':' + this.calls; }
      };
      exports.run = function() {
        var a = [4, -1, 258];
        var r = new Reader(a);
        a[0] = 9;
        return [r.read(), new Reader(new Uint8Array([3,4])).read(), new Reader(Buffer.from('AB')).read(),
          new Reader('2.9').read(), new Reader('abc').read(), new Reader('-01').read(),
          new Reader(true).read(), new Reader(2).read(), new Reader('-0.5').read(),
          new Reader(null).read(), new Reader(undefined).read()].join('|');
      };`,
  } }], "import { run } from 'binary'; export function main(): string { return run(); }",
  ['--compile-package', 'binary']);
});

test('typed array set copies string code units or byte views at the requested offset', async t => {
  await matchesNode(t, [{ chunks: {
    'package.json': JSON.stringify({ name: 'chunks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function direct(flag) {
        var result = new Uint8Array(3);
        var chunk = flag === 1 ? "42" : flag === 2 ? null : new Uint8Array([7, 255]);
        try { result.set(chunk); } catch (e) { return String(e.name); }
        return result.join(",");
      }
      function Reader(chunk) { this.chunk = chunk; }
      Reader.prototype.put = function(pos) {
        var result = new Uint8Array(6);
        var chunk = this.chunk;
        try { result.set(chunk, pos); }
        catch (e) { return e.name + ":" + result.join(","); }
        return result.join(",");
      };
      exports.run = function() {
        var text = new Reader("1x\\ud83d\\ude008");
        var empty = new Reader(null);
        return [text.put(1), new Reader(new Uint8Array([7, 255])).put(3), text.put(2),
          direct(0), direct(1), direct(2), empty.put(-1), empty.put(0), empty.put(9)].join("|");
      };`,
  } }], "import { run } from 'chunks'; export function main(): string { return run(); }",
  ['--compile-package', 'chunks']);
});

test('typed array fields accept mixed set inputs with literal and local offsets', async t => {
  await matchesNode(t, [{ chunks: {
    'package.json': JSON.stringify({ name: 'chunks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader() { this.dst = new Uint8Array(4); }
      Reader.prototype.put = function(chunk, pos) {
        this.dst.set("12", 0);
        try { this.dst.set(chunk, pos); } catch (e) { return String(e.name); }
        return this.dst.join(",");
      };
      exports.run = function() {
        var r = new Reader();
        return [r.put("34", 2), r.put(null, -1), r.put(null, 1)].join("|");
      };`,
  } }], "import { run } from 'chunks'; export function main(): string { return run(); }",
  ['--compile-package', 'chunks']);
});

test('typed array set evaluates an offset once before copying a shared source', async t => {
  await matchesNode(t, [{ chunks: {
    'package.json': JSON.stringify({ name: 'chunks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data, bytes) { this.data = data; this.bytes = bytes; this.calls = 0; }
      Reader.prototype.offset = function() { this.calls++; this.bytes[0] = 9; return 1; };
      Reader.prototype.put = function() {
        var result = new Uint8Array(4);
        try { result.set(this.data, this.offset()); }
        catch (e) { return e.name + ":" + this.calls; }
        return result.join(",") + ":" + this.calls;
      };
      exports.run = function() {
        var bytes = [1, 2];
        return [new Reader(bytes, bytes).put(), new Reader("42", bytes).put(), new Reader(null, bytes).put()].join("|");
      };`,
  } }], "import { run } from 'chunks'; export function main(): string { return run(); }",
  ['--compile-package', 'chunks']);
});

test('a nullish typed array set receiver throws before arguments run', async t => {
  await matchesNode(t, [{ chunks: {
    'package.json': JSON.stringify({ name: 'chunks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Worker() { this.calls = 0; }
      Worker.prototype.offset = function() { this.calls++; return 1; };
      Worker.prototype.write = function(flag) {
        var output = flag ? new Uint8Array(3) : null;
        try {
          output.set("12", this.offset());
          return output.join(",") + ":" + this.calls;
        } catch (e) { return e.name + ":" + e.message + ":" + this.calls; }
      };
      exports.run = function() { return new Worker().write(false) + "|" + new Worker().write(true); };`,
  } }], "import { run } from 'chunks'; export function main(): string { return run(); }",
  ['--compile-package', 'chunks']);
});

test('String.fromCharCode.apply accepts mixed arrays, byte views and empty argument lists', async t => {
  await matchesNode(t, [{ units: {
    'package.json': JSON.stringify({ name: 'units', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.read = function() {
        try { return String.fromCharCode.apply(null, this.data); }
        catch (e) { return e.name + ":" + e.message; }
      };
      exports.run = function() {
        var a = [65, 65536 + 66, 0xd83d, 0xde00];
        var r = new Reader(a);
        a[0] = 67;
        return [r.read(), new Reader(new Uint8Array([90])).read(), new Reader(Buffer.from('XY')).read(),
          new Reader(null).read(), new Reader(undefined).read(), new Reader("bad").read()].join("|");
      };`,
  } }], "import { run } from 'units'; export function main(): string { return run(); }",
  ['--compile-package', 'units']);
});

test('Buffer.from dispatches mixed shared bytes and strings after evaluating encoding', async t => {
  await matchesNode(t, [{ binary: {
    'package.json': JSON.stringify({ name: 'binary', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.encoding = function() { this.calls++; return "hex"; };
      Reader.prototype.read = function() {
        try { return Buffer.from(this.data, this.encoding()).toString('hex') + ':' + this.calls; }
        catch (e) { return e.name + ':' + e.message + ':' + this.calls; }
      };
      exports.run = function() {
        var bytes = [1, 300, -1];
        var reader = new Reader(bytes);
        bytes[0] = 9;
        return [reader.read(), new Reader("cafe").read(), new Reader(Buffer.from("ab")).read(),
          new Reader(new Uint8Array([2, 7])).read(), new Reader(null).read(), new Reader(undefined).read()].join('|');
      };`,
  } }], "import { run } from 'binary'; export function main(): string { return run(); }",
  ['--compile-package', 'binary']);
});

test('Buffer.from converts primitive array elements and reports invalid string encodings', async t => {
  await matchesNode(t, [{ binary: {
    'package.json': JSON.stringify({ name: 'binary', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.read = function() {
        try { return Buffer.from(this.data, 'invalid').toString('hex'); }
        catch (e) { return e.name + ':' + e.message; }
      };
      exports.run = function() {
        return new Reader([1, 300, -1, "42", undefined]).read() + "/" + new Reader('x').read();
      };`,
  } }], "import { run } from 'binary'; export function main(): string { return run(); }",
  ['--compile-package', 'binary']);
});

test('CommonJS function assignments specialize by argument at internal calls', async t => {
  await matchesNode(t, [{ poly: {
    'package.json': JSON.stringify({ name: 'poly', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function read(value: number): string;',
    'ops.js': 'module.exports = { identity: function(value) { return value; } };',
    'index.js': `
      var ops = require('./ops');
      exports.read = function(value) {
        return ops.identity("item") + (ops.identity(value) + 1);
      };
    `,
  } }], `
    import { read } from 'poly';
    export function trace(): string { return read(6); }
  `, ['--compile-package', 'poly']);
});

test('CommonJS function assignments propagate through imports and promise callbacks', async t => {
  await matchesNode(t, [{ flow: {
    'package.json': JSON.stringify({ name: 'flow', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function read(value: number): Promise<number>;',
    'ops.js': 'var offset = 10; module.exports = { bump: function(n) { return n + offset; } };',
    'utils.js': `
      var ops = require('./ops');
      exports.prepare = function(value) {
        return Promise.resolve(value).then(function(n) { return ops.bump(n); });
      };
    `,
    'index.js': `
      var utils = require('./utils');
      exports.read = value => utils.prepare(value).then(function(data) { return data * 2; });
    `,
  } }], `
    import { read } from 'flow';
    export async function trace(): Promise<number> { return await read(6); }
  `, ['--compile-package', 'flow']);
});

test('JavaScript package promises preserve string, byte and array alternatives', async t => {
  await matchesNode(t, [{ chunks: {
    'package.json': JSON.stringify({ name: 'chunks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function read(kind: number): Promise<string | Buffer | Uint8Array | number[]>;',
    'index.js': `
      exports.read = async function(kind) {
        if (kind === 0) return 'abc';
        if (kind === 1) return Buffer.from('AZ');
        if (kind === 2) return new Uint8Array([1, 2, 3]);
        return [4, 5];
      };
    `,
  } }], `
    import { read } from 'chunks';
    async function show(kind: number): Promise<string> {
      const value = await read(kind);
      if (typeof value === 'string') return value;
      if (Array.isArray(value)) return value.join(',');
      if (Buffer.isBuffer(value)) return value.toString('hex');
      return String(value.length);
    }
    export async function trace(): Promise<string> {
      return [await show(0), await show(1), await show(2), await show(3)].join('/');
    }
  `, ['--compile-package', 'chunks']);
});

test('JavaScript arrays infer their elements from fills and full writes', async t => {
  await matchesNode(t, [{ allocate: {
    'package.json': JSON.stringify({ name: 'allocate', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(text: string): string;',
    'index.js': `
      function run(text) {
        var letters = new Array(text.length).fill('x');
        var output = new Array(text.length);
        for (var i = 0; i < text.length; i++) output[i] = text.charCodeAt(i);
        return letters.join('') + ':' + output.join('/');
      }
      exports.run = run;
    `,
  } }], `
    import { run } from 'allocate';
    export function trace(): string { return run('A🙂') + ';' + run(''); }
  `, ['--compile-package', 'allocate']);
});

test('local handler tables reject runtime writes through a row alias', t => {
  const { write, compile } = workspace(t, [{ matrix: {
    'package.json': JSON.stringify({ name: 'matrix', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(key: string, n: number): number;',
    'index.js': `
      var handlers = {};
      handlers["row"] = { inc: function(x) { return x + 1; } };
      exports.run = function(key, n) {
        var row = handlers[key];
        if (!row) return -1;
        row.inc = function(x) { return x + 10; };
        return row.inc(n);
      };
    `,
  } }]);
  write('entry.ts', "import { run } from 'matrix'; export function read(): number { return run('row', 2); }");
  const result = compile('--compile-package', 'matrix');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /table through an alias/u);
});

test('local handler tables support direct nested calls and literal lookups', async t => {
  await matchesNode(t, [{ matrix: {
    'package.json': JSON.stringify({ name: 'matrix', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function convert(row: string, column: string, input: number): number;',
    'index.js': `
      var transform = {};
      transform["first"] = {
        inc: function(n) { return n + 1; },
        twice: function(n) { return transform["first"]["inc"](n) * 2; }
      };
      transform["second"] = {
        inc: function(n) { return n - 1; },
        twice: function(n) { return n * 2; }
      };
      exports.convert = function(row, column, input) {
        return transform[row][column](input);
      };
    `,
  } }], `
    import { convert } from 'matrix';
    export function run(): string {
      return [convert('first','twice',3), convert('second','inc',3)].join('/');
    }
    function missing(row: string, column: string): string {
      try { return String(convert(row, column, 4)); }
      catch (e) { return e instanceof TypeError ? e.message : 'unexpected'; }
    }
    export function errors(): string { return missing('first','absent') + '/' + missing('absent','inc'); }
  `, ['--compile-package', 'matrix']);
});

test('local handler tables built at load time dispatch by two runtime keys', async t => {
  await matchesNode(t, [{ matrix: {
    'package.json': JSON.stringify({ name: 'matrix', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function convert(row: string, column: string, input: number): number;',
    'index.js': `
      var delta = 4;
      function identity(x) { return x; }
      var transform = {};
      transform['a'] = { one: identity, two: function(x) { return x + delta; } };
      transform['b'] = { one: function(x) { return x * x; }, two: identity };
      function convert(row, column, input) {
        var choices = transform[row];
        if (!choices) return -1;
        var handler = choices[column];
        if (!handler) return -2;
        return handler(input);
      }
      exports.convert = convert;
    `,
  } }], `
    import { convert } from 'matrix';
    export function run(): string {
      return [convert('a','one',3), convert('a','two',3), convert('b','one',3), convert('b','two',3),
        convert('bad','one',3), convert('b','bad',3)].join('/');
    }
  `, ['--compile-package', 'matrix']);
});

test('CommonJS export tables preserve key order, own checks and missing entries', async t => {
  await matchesNode(t, [{ lookup: {
    'package.json': JSON.stringify({ name: 'lookup', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function read(key: string): string;',
    'values.js': "module.exports = { first: 'one', '12': 'twelve', '3': 'three', last: 'end' };",
    'index.js': `
      var values = require('./values');
      function read(key) {
        var result = "";
        for (var k in values) {
          if (!Object.prototype.hasOwnProperty.call(values, k)) continue;
          result += k + values[k];
        }
        return result + '/' + Object.keys(values).join(',') + '/' + (values[key] || 'missing');
      }
      exports.read = read;
    `,
  } }], `
    import { read } from 'lookup';
    export function trace(): string { return read("last") + "/" + read("unknown"); }
  `, ['--compile-package', 'lookup']);
});

test('CommonJS export tables reject writes and mutable aliases', t => {
  for (const mutation of ['values[key] = "new";', 'delete (values[key]);', 'var alias = values; alias.first = "new";']) {
    const { write, compile } = workspace(t, [{ lookup: {
      'package.json': JSON.stringify({ name: 'lookup', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function read(key: string): string;',
      'values.js': "exports.first = 'old';",
      'index.js': `
        var values = require('./values');
        function read(key) { ${mutation} return values[key] || 'missing'; }
        exports.read = read;
      `,
    } }]);
    write('entry.ts', "import { read } from 'lookup'; export function run(): string { return read('first'); }");
    const result = compile('--compile-package', 'lookup');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CommonJS export table/u);
  }
});

test('CommonJS export tables dispatch record handlers with their defining imports', async t => {
  await matchesNode(t, [{ lookup: {
    'package.json': JSON.stringify({ name: 'lookup', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function read(key: string, value: number): number;',
    'offset.js': 'exports.offset = 10;',
    'other.js': `
      var options = require('./offset');
      exports.magic = 'b';
      exports.run = value => value + options.offset;
    `,
    'values.js': `
      exports.FIRST = { magic: 'a', run: function(value) { return value * 2; } };
      exports.SECOND = require('./other');
    `,
    'index.js': `
      var values = require('./values');
      function find(key) {
        for (var k in values) {
          if (!Object.prototype.hasOwnProperty.call(values, k)) continue;
          if (values[k].magic === key) return values[k];
        }
        return null;
      }
      function read(key, value) {
        var handler = find(key);
        if (!handler) return -1;
        return handler.run(value);
      }
      exports.read = read;
    `,
  } }], `
    import { read } from 'lookup';
    export function trace(): string { return read('a', 4) + "/" + read('b', 2) + "/" + read('x', 5); }
  `, ['--compile-package', 'lookup']);
});

test('package class or promise fields preserve narrowing, rejection and job order', async t => {
  await matchesNode(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function start(n: number): Promise<number>;',
    'index.js': `
      function Item(n) { this.n = n; }
      function Job(value) { this.value = value; }
      Job.prototype.read = function() {
        if (this.value instanceof Item) return Promise.resolve(this.value.n);
        return this.value;
      };
      function start(n) {
        if (n === 0) return new Job(new Item(7)).read();
        return new Job(new Promise(function(resolve, reject) {
          if (n < 0) reject("negative");
          else resolve(n);
        })).read();
      }
      exports.start = start;
    `,
  } }], `
    import { start } from 'jobs';
    class Log { text = ""; }
    export async function trace(): Promise<string> {
      const log = new Log();
      const first = start(0).then(n => { log.text += "item" + n; });
      const second = start(3).then(n => { log.text += "done" + n; });
      queueMicrotask(() => { log.text += "tick"; });
      try { await start(-1); } catch (e) { log.text += String(e); }
      await first;
      await second;
      return log.text;
    }
  `, ['--compile-package', 'jobs']);
});

test('package promises preserve settlement, adoption and reaction order', async t => {
  await matchesNode(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function start(n: number): Promise<number>;',
    'index.js': `
      function start(n) {
        return new Promise(function(resolve, reject) {
          if (n < 0) { reject('negative'); return; }
          resolve(n + 1);
          reject('late');
        }).then(function(x) { return Promise.resolve(x * 2); });
      }
      exports.start = start;
    `,
  } }], `
    import { start } from 'jobs';
    class Log { text = ""; }
    export async function trace(): Promise<string> {
      const log = new Log();
      const result = start(4).then(n => { log.text += "done" + n; });
      queueMicrotask(() => { log.text += "tick"; });
      try { await start(-1); } catch (e) { log.text += String(e); }
      await result;
      return log.text;
    }
  `, ['--compile-package', 'jobs']);
});

test('package promises follow a built-in constructor selected in a required module', async t => {
  await matchesNode(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function later(n: number): Promise<number>;',
    'external.js': `
      var Chosen = null;
      if (typeof Promise !== 'undefined') Chosen = Promise;
      module.exports = { Promise: Chosen };
    `,
    'index.js': `
      var external = require('./external');
      function later(n) {
        return new external.Promise(function(resolve) {
          resolve(external.Promise.resolve(n));
        });
      }
      exports.later = later;
    `,
  } }], `
    import { later } from 'jobs';
    export async function trace(): Promise<number> { return await later(12); }
  `, ['--compile-package', 'jobs']);
});

test('load-time configuration arrays dispatch own callbacks on constructed rows', async t => {
  await matchesNode(t, [{ levels: {
    'package.json': JSON.stringify({ name: 'levels', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Config(n, f) { this.size = n; this.fn = f; }
      function double(n) { return n * 2; }
      function plus(n) { return n + 3; }
      var rows;
      rows = [new Config(5, double), new Config(2, plus), new Config(7, double)];
      exports.run = function() {
        var text = '';
        for (var i = 0; i < 3; i++) text += '/' + rows[i].fn(rows[i].size);
        return text;
      };`,
  } }], "import { run } from 'levels'; export function trace(): string { return run(); }",
  ['--compile-package', 'levels']);
});

test('successful numeric comparisons narrow hoisted indexes only on the true path', async t => {
  await matchesNode(t, [{ ranges: {
    'package.json': JSON.stringify({ name: 'ranges', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function lookup(a, index) { var item = a[index]; return String(item); }
      function probe(flag) {
        var a = new Uint16Array([20, 30, 40]);
        var index;
        if (flag) index = 1;
        var text = index < 2 ? lookup(a, index) : String(index);
        if (0 <= index) text += ':' + lookup(a, index);
        for (index = 2; index >= 0; index--) text += '/' + lookup(a, index);
        return text;
      }
      exports.run = function() { return probe(false) + ',' + probe(true); };`,
  } }], "import { run } from 'ranges'; export function trace(): string { return run(); }",
  ['--compile-package', 'ranges']);
});

test('materialized module arrays with aliases retain mutations across helper calls', async t => {
  await matchesNode(t, [{ counts: {
    'package.json': JSON.stringify({ name: 'counts', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function zero(a) { for(var i=0; i<a.length; i++) a[i] = 0; }
      var table = new Array(4);
      zero(table);
      var alias = table;
      function bump(a) { a[1]++; }
      exports.run = function() { bump(table); return alias.join('/'); };`,
  } }], "import { run } from 'counts'; export function trace(): string { return run() + ',' + run(); }",
  ['--compile-package', 'counts']);
});

test('a disjunction passes only the matching class instances to a helper', async t => {
  await matchesNode(t, [{ pick: {
    'package.json': JSON.stringify({ name: 'pick', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Item(n) { this.n = n; }
      function Other(n) { this.n = n; }
      function read(item) { return item.n; }
      function choose(item) {
        if (item instanceof Item || item instanceof Other) return String(read(item));
        return 'none';
      }
      exports.run = function() {
        return choose(new Item(1)) + choose(new Other(2)) + choose('missing');
      };`,
  } }], "import { run } from 'pick'; export function trace(): string { return run(); }",
  ['--compile-package', 'pick']);
});

test('internal constructor calls supply the actual data behind a broad JSDoc union', async t => {
  await matchesNode(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): Promise<string>;',
    'index.js': `
      /** @param {string|Uint8Array} input */
      function Task(input) { this.input = input; }
      Task.prototype.start = function() {
        return this.input.then(function (value) { return value + '!'; });
      };
      exports.run = function() {
        var task = new Task(Promise.resolve("done"));
        return task.start();
      };`,
  } }], "import { run } from 'jobs'; export function trace(): Promise<string> { return run(); }",
  ['--compile-package', 'jobs']);
});

test('a later short-circuit read cannot disprove an earlier matching branch', async t => {
  await matchesNode(t, [{ guards: {
    'package.json': JSON.stringify({ name: 'guards', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function show(flag) {
        var value = flag ? null : 'ok';
        if (value === null || value === undefined) return 'empty';
        return value;
      }
      exports.run = function() { return show(true) + '/' + show(false); };`,
  } }], "import { run } from 'guards'; export function trace(): string { return run(); }",
  ['--compile-package', 'guards']);
});

test('reader subclasses take byte windows from constructor data', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.index = 0; }
      function ByteReader(data) { Reader.call(this, data); }
      ByteReader.prototype = Object.create(Reader.prototype);
      ByteReader.prototype.constructor = ByteReader;
      ByteReader.prototype.read = function (size) {
        var bytes = this.data.subarray(this.index, this.index + size);
        this.index += size;
        return bytes;
      };
      exports.run = function() {
        var reader = new ByteReader(new Uint8Array([1,2,3,4]));
        var first = reader.read(2);
        var second = reader.read(2);
        return first[0] + '/' + second[1];
      };`,
  } }], "import { run } from 'readers'; export function trace(): string { return run(); }",
  ['--compile-package', 'readers']);
});

test('array tests narrow plain arrays away from typed windows in package code', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function instance(flag) {
        var values = flag ? [10, 20] : new Uint8Array([30, 40]);
        if (!(values instanceof Uint8Array)) return values.join(',');
        var bytes = values.subarray(1);
        return String(bytes[0]);
      }
      function read(flag) {
        var data = flag ? [10,20] : new Uint8Array([30,40]);
        if (Array.isArray(data)) return data.join(':');
        var window = data.subarray(1);
        return String(window[0]);
      }
      exports.run = function() { return read(false) + '/' + read(true) + instance(true) + instance(false); };`,
  } }], "import { run } from 'readers'; export function trace(): string { return run(); }",
  ['--compile-package', 'readers']);
});

test('aliased package tag tests distinguish strings and byte inputs across loops', async t => {
  await matchesNode(t, [{ tags: {
    'package.json': JSON.stringify({ name: 'tags', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function codes(input: string | Uint8Array | Buffer): string;',
    'types.js': `
      var count = 0;
      exports.calls = function() { return count; };
      exports.kind = function(x) {
        if (typeof x === 'string') return 'text';
        count++;
        return 'bytes';
      };
    `,
    'index.js': `
      var types = require('./types');
      function codes(input) {
        var binary = types.kind(input) !== 'text';
        var i = 0, output = "";
        while (i < input.length) {
          if (!binary) output += input.charCodeAt(i++) + "/";
          else output += input[i++] + "/";
        }
        return output + ":" + types.calls();
      }
      exports.codes = codes;
    `,
  } }], `
    import { codes } from 'tags';
    export function main(): string {
      return codes("Āa") + codes(new Uint8Array([0, 255, 8])) + codes(Buffer.from("Hi")) + codes("");
    }
  `, ['--compile-package', 'tags']);
});

test('package arithmetic dispatches primitive unions after evaluating both operands once', async t => {
  await matchesNode(t, [{ combine: {
    'package.json': JSON.stringify({ name: 'combine', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(a: number | string | boolean | undefined | null, b: number | string | boolean | undefined | null): string;',
    'index.js': `
      function State(value) { this.value = value; this.calls = 0; this.order = ''; }
      State.prototype.take = function(x) {
        this.calls++;
        this.order += ":" + x;
        if (this.calls === 3) this.value = "changed";
        return x;
      };
      State.prototype.update = function(x) {
        this.value += this.take(x);
        return this.value;
      };
      exports.run = function(a, b) {
        var s = new State(a);
        var sum = s.take(a) + s.take(b);
        var n = a;
        n += b;
        return typeof sum + ":" + sum + "/" + n + "/" + s.update(b) + "/" + s.calls + "/" + s.order
          + "/" + (a < b) + "/" + (a >= b) + "/" + (a + 1 + b) + "/" + (a < 10);
      };
    `,
  } }], `
    import { run } from 'combine';
    export function main(): string {
      return run(2, 10) + "|" + run("2", "10") + "|" + run(2, "10") + "|" + run("x", 4) + "|" + run(null, 5) + "|" + run("hi", undefined) + "|" + run(true, false) + "|" + run(undefined, null);
    }
  `, ['--compile-package', 'combine']);
});

test('nullable subarray tests throw only on an evaluated missing receiver', async t => {
  await matchesNode(t, [{ checks: {
    'package.json': JSON.stringify({ name: 'checks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function ordinary(flag) {
        var dst = flag ? [1] : null;
        try {
          if (dst.subarray) return "bad";
          return "array";
        } catch (e) { return e.name + ":" + e.message; }
      }
      function check(flag, other) {
        var src = flag === 0 ? null : flag === 1 ? [2] : new Uint8Array([3]);
        var dest = other ? new Uint8Array([4]) : undefined;
        try {
          if (src.subarray && dest.subarray) return "view";
          return "copy";
        } catch (e) { return e.name + ":" + e.message; }
      }
      exports.run = function() {
        return ordinary(true) + "/" + ordinary(false) + "/" + check(0, true) + "/" + check(1, false) + "/" + check(2, false) + "/" + check(2, true);
      };`,
  } }], "import { run } from 'checks'; export function main(): string { return run(); }",
  ['--compile-package', 'checks']);
});

test('subarray feature tests select typed windows and ordinary array fallbacks', async t => {
  await matchesNode(t, [{ windows: {
    'package.json': JSON.stringify({ name: 'windows', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function read(src, dst) {
        if (src.subarray && dst.subarray) {
          dst.set(src.subarray(1, 3), 0);
          return "view" + dst[0];
        }
        dst[0] = src[1];
        return "copy" + dst[0];
      }
      function missing(data) {
        return data[5];
      }
      function probe(flag) {
        var data = flag ? new Uint8Array([1, 2, 3]) : [4, 5, 6];
        if (data.subarray) return data.subarray(1)[0];
        return data[0];
      }
      function tail(src) {
        if (!src.subarray) return src.slice(1)[0];
        return src.subarray(1)[0];
      }
      exports.run = function() {
        var bytes = new Uint8Array([1, 2, 3]), other = new Uint8Array(2);
        var list = [4, 5, 6], target = [0, 0];
        return read(bytes, other) + ":" + read(bytes, target) + ":" + read(list, other)
          + ":" + tail(list) + ":" + tail(bytes) + ":" + probe(true) + ":" + probe(false) + ":" + (missing(bytes) === undefined);
      };
    `,
  } }], `
    import { run } from 'windows';
    export function main(): string { return run(); }
  `, ['--compile-package', 'windows']);
});

test('virtual calls pass arguments through shorter base and sibling methods', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Base() { this.count = 0; }
      Base.prototype.read = function() { return -1; };
      Base.prototype.next = function() { return this.read(++this.count, ++this.count); };
      function First() { Base.call(this); }
      First.prototype = Object.create(Base.prototype);
      First.prototype.constructor = First;
      First.prototype.read = function(i) { return i; };
      function Pair() { Base.call(this); }
      Pair.prototype = Object.create(Base.prototype);
      Pair.prototype.constructor = Pair;
      Pair.prototype.read = function(i, j) { return i * 10 + (j === undefined ? 9 : j); };
      exports.run = function() {
        var base = new Base(), first = new First(), pair = new Pair();
        return base.next() + ":" + base.count + "/" + first.next() + ":" + first.count + "/" + pair.next() + "/" + pair.read(5) + "/" + first.read(3);
      };
    `,
  } }], `
    import { run } from 'readers';
    export function main(): string { return run(); }
  `, ['--compile-package', 'readers']);
});

test('load-time helper selection preserves lexical constants and distinct call types', async t => {
  await matchesNode(t, [{ selected: {
    'package.json': JSON.stringify({ name: 'selected', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'helpers.js': `
      var suffix = "!";
      var fast = { convert: function(x) { return x + x; }, label: function(x) { return x + suffix; } };
      var slow = { convert: function(x) { return x; } };
      exports.install = function(useFast) {
        var source = useFast ? fast : slow;
        for (var key in source) exports[key] = source[key];
      };
      exports.install(true);
    `,
    'index.js': `
      var helpers = require('./helpers');
      exports.run = function() {
        return helpers.label(helpers.convert("a")) + helpers.convert(3);
      };
    `,
  } }], `
    import { run } from 'selected';
    export function main(): string { return run(); }
  `, ['--compile-package', 'selected']);
});

test('uninitialized locals distinguish dominating assignments from observable undefined', async t => {
  await matchesNode(t, [{ counters: {
    'package.json': JSON.stringify({ name: 'counters', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(n: number): string;',
    'index.js': `
      function Counter() { this.bits = 1; }
      exports.run = function(n) {
        var counter = new Counter();
        var bits, maybe;
        if (n > 0) maybe = n;
        bits = counter.bits;
        while (bits < n) { bits += 2; }
        counter.bits = bits;
        return counter.bits + ":" + (maybe === undefined ? "empty" : String(maybe));
      };
    `,
  } }], `
    import { run } from 'counters';
    export function main(): string { return run(0) + "/" + run(4); }
  `, ['--compile-package', 'counters']);
});

test('independent private state containers keep their payload types across modules', async t => {
  const side = (name, property, n) => `
    var Stream = require('./stream');
    function ${name}State() { this.${property} = ${n}; }
    function prepare(s) { s.state = new ${name}State(); }
    function read(s) {
      if (s.state === null) return -1;
      return s.state.${property} + s.count;
    }
    function run() {
      var stream = new Stream();
      var before = read(stream);
      prepare(stream);
      stream.count++;
      return before + "/" + read(stream);
    }
    exports.run = run;
  `;
  await matchesNode(t, [{ streams: {
    'package.json': JSON.stringify({ name: 'streams', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'stream.js': 'function Stream() { this.state = null; this.count = 0; } module.exports = Stream;',
    'encode.js': side('Encode', 'offset', 5),
    'decode.js': side('Decode', 'remaining', 9),
    'index.js': `
      var enc = require('./encode');
      var dec = require('./decode');
      exports.run = function() { return enc.run() + ":" + dec.run(); };
    `,
  } }], `
    import { run } from 'streams';
    export function main(): string { return run(); }
  `, ['--compile-package', 'streams']);
});

test('a shared constructor tested with instanceof retains cross-module identity', async t => {
  await matchesNode(t, [{ streams: {
    'package.json': JSON.stringify({ name: 'streams', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): boolean;',
    'stream.js': 'function Stream() { this.state = null; this.count = 0; } module.exports = Stream;',
    'producer.js': "var Stream = require('./stream'); exports.create = function() { return new Stream(); };",
    'index.js': `
      var Stream = require('./stream');
      var producer = require('./producer');
      exports.run = function() { return producer.create() instanceof Stream
        && new Stream() instanceof Stream && producer.create() instanceof require('./stream'); };
    `,
  } }], `
    import { run } from 'streams';
    export function main(): boolean { return run(); }
  `, ['--compile-package', 'streams']);
});

test('cross-module prototype inheritance imports constructors as values under fresh names', async t => {
  await matchesNode(t, [{ workers: {
    'package.json': JSON.stringify({ name: 'workers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(n: number): number;',
    'base.js': `
      function Worker(n) { this.n = n; }
      Worker.prototype.read = function() { return this.n; };
      module.exports = Worker;
    `,
    'child.js': `
      var Base = require('./base');
      var Worker = 10;
      var tsrClass_Worker = 1;
      function Child(n) { Base.call(this, n + Worker); }
      Child.prototype = Object.create(Base.prototype);
      Child.prototype.constructor = Child;
      Child.prototype.total = function() { return this.read() + tsrClass_Worker; };
      module.exports = Child;
    `,
    'index.js': `
      var Child = require('./child');
      function run(n) { var child = new Child(n); return child.total() + child.read(); }
      exports.run = run;
    `,
  } }], `
    import { run } from 'workers';
    export function main(): number { return run(3); }
  `, ['--compile-package', 'workers']);
});

test('package labels narrow inputs before reassignment on separate paths', async t => {
  await matchesNode(t, [{ labels: {
    'package.json': JSON.stringify({ name: 'labels', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function decode(input: string | Uint8Array, kind: number): number;',
    'index.js': `
      exports.kind = function(value) {
        if (typeof value === "string") return "text";
        return "bytes";
      };
      function decode(input, kind) {
        var label = exports.kind(input);
        if (label === "bytes") {
          input = new Uint8Array(7);
        } else if ("text" === label) {
          input = input.slice(0, input.charCodeAt(0) - 64);
        }
        return input.length + kind;
      }
      exports.decode = decode;
    `,
  } }], `
    import { decode } from 'labels';
    export function main(): string {
      return decode("Cobalt", 1) + "/" + decode(new Uint8Array([1, 2]), 2);
    }
  `, ['--compile-package', 'labels']);
});

test('load-time package feature flags select ordinary and typed output arrays', async t => {
  await matchesNode(t, [{ encoder: {
    'package.json': JSON.stringify({ name: 'encoder', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function encode(n: number): string;',
    'flags.js': `
      exports.typed = typeof Uint8Array !== 'undefined';
      exports.fallback = typeof Uint8Array === 'undefined';
    `,
    'index.js': `
      var flags = require('./flags');
      function encode(n) {
        var a, b;
        if (flags.typed) a = new Uint8Array(2);
        else a = [0, 0];
        if (flags.fallback) b = new Uint8Array(2);
        else b = [0, 0];
        var i = 0;
        a[i++] = n;
        b[i++] = n;
        return a[0] + "/" + b[1] + "/" + i;
      }
      exports.encode = encode;
    `,
  } }], `
    import { encode } from 'encoder';
    export function main(): string { return encode(257) + ":" + encode(-1); }
  `, ['--compile-package', 'encoder']);
});

function* staleTags(read) {
  for (const [update, fallback, label] of [
    ['text = true;', 'bytes'], ['input = new Uint8Array(2);', 'bytes'], ['', 'text'],
    ['input = new Uint8Array(2);', 'bytes', true], ['text = "text";', 'bytes', true],
  ]) {
    yield [{ tags: {
      'package.json': JSON.stringify({ name: 'tags', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function first(input: string | Uint8Array): number;',
      'index.js': `
        function kind(x) {
          if (typeof x === 'string') return 'text';
          return '${fallback}';
        }
        function first(input) {
          var text = kind(input)${label ? '' : " === 'text'"};
          ${update}
          if (text${label ? " === 'text'" : ''}) return ${read};
          return 0;
        }
        exports.first = first;
      `,
    } }];
  }
}

test('package tag guards dispatch stale flags, changed inputs and ambiguous labels at runtime', async t => {
  for (const packages of staleTags('input.charCodeAt(0)')) {
    await matchesNode(t, packages, `import { first } from 'tags';
      function read(input: string | Uint8Array): string {
        try { return String(first(input)); }
        catch (e) { return e instanceof Error ? e.name + ':' + e.message : "unknown"; }
      }
      export function main(): string { return read('abc') + "|" + read(new Uint8Array(4)); }
    `, ['--compile-package', 'tags']);
  }
});

test('stale or ambiguous tag guards cannot narrow unsupported methods', t => {
  for (const packages of staleTags('input.codePointAt(0) || 0')) {
    const { write, compile } = workspace(t, packages);
    write('entry.ts', `import { first } from 'tags';
      export function main(): number { return first('abc') + first(new Uint8Array(4)); }`);
    const result = compile('--compile-package', 'tags');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Property 'codePointAt' does not exist/u);
  }
});

test('package method guards short circuit for non-streams and preserve earlier calls', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function read(x: string | null | undefined): number; export function bytes(x: Uint8Array): number;',
    'guards.js': `
      module.exports = {
        isStream: function(x) {
          return x && typeof x.on === 'function' && typeof x.pause === 'function';
        }
      };
    `,
    'index.js': `
      var guards = require('./guards');
      var calls = 0;
      function count() { calls++; return true; }
      function read(x) {
        if (count() && guards.isStream(x)) return x.pause();
        return calls;
      }
      function bytes(x) {
        if (guards.isStream(x)) return x.pause();
        return x.length;
      }
      exports.read = read;
      exports.bytes = bytes;
    `,
  } }], `
    import { read, bytes } from 'readers';
    export function trace(): string {
      return [read(null), read(undefined), read(''), read('abc'), bytes(new Uint8Array(7))].join(',');
    }
  `, ['--compile-package', 'readers']);
});

test('shared numeric arrays and byte views preserve indexed reads, bounds and alias mutations', async t => {
  await matchesNode(t, [{ checksum: {
    'package.json': JSON.stringify({ name: 'checksum', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.read = function() {
        var i = 0;
        var result = this.data.length + "/";
        while (i < this.data.length) {
          result += (this.data[i++] ^ 255) + ",";
        }
        return result + (this.data[i++] === undefined) + "/" + i;
      };
      function run() {
        var list = [1, 256];
        var a = new Reader(list);
        var b = new Reader(new Uint8Array([0, 255]));
        var c = new Reader(Buffer.from("ab"));
        var first = a.read();
        list.push(5);
        return first + a.read() + b.read() + c.read();
      }
      exports.run = run;
    `,
  } }], `
    import { run } from 'checksum';
    export function main(): string { return run(); }
  `, ['--compile-package', 'checksum']);
});

test('package checksum reads narrow shared arrays and convert string elements for bitwise math', async t => {
  await matchesNode(t, [{ lookup: {
    'package.json': JSON.stringify({ name: 'lookup', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function kind(x) {
        if (typeof x === "string") return "text";
        return "bytes";
      }
      function sum(bytes) {
        var crc = 255;
        for (var i = 0; i < bytes.length; i++) crc = crc ^ bytes[i];
        return crc;
      }
      function Reader(data) { this.data = data; }
      Reader.prototype.check = function() {
        var input = this.data;
        var binary = kind(input) !== "text";
        if (binary) return sum(input);
        return input.charCodeAt(0);
      };
      function run() {
        var list = [12, "5"];
        var a = new Reader(list);
        list.push("bad");
        return [a.check(), new Reader("x").check(), new Reader(Buffer.from("6")).check(),
          new Reader(new Uint8Array([4])).check()].join("|");
      }
      exports.run = run;
    `,
  } }], `
    import { run } from 'lookup';
    export function main(): string { return run(); }
  `, ['--compile-package', 'lookup']);
});

test('mixed shared reads evaluate the index before a nullish receiver throws', async t => {
  await matchesNode(t, [{ lookup: {
    'package.json': JSON.stringify({ name: 'lookup', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.lookup = function() {
        var i = 0;
        try {
          var item = this.data[i++];
          return String(item) + "/" + this.data.length;
        } catch (err) {
          return String(err) + "/" + i;
        }
      };
      function run() {
        var list = [22];
        var a = new Reader(list);
        list.push(23);
        return [a.lookup(), new Reader(new Uint8Array([9])).lookup(),
          new Reader("hi").lookup(), new Reader(null).lookup(), new Reader(undefined).lookup()].join("|");
      }
      exports.run = run;
    `,
  } }], `
    import { run } from 'lookup';
    export function main(): string { return run(); }
  `, ['--compile-package', 'lookup']);
});

test('CommonJS exports select ordered arrays and the most specific wildcard', async t => {
  await matchesNode(t, [{ entry: {
    'package.json': JSON.stringify({ name: 'entry', exports: [
      { browser: './browser.js' }, { types: './index.d.ts', default: './index.js' },
    ] }),
    'index.d.ts': 'export function run(n: number): number;',
    'index.js': "var helper = require('helpers/math/add'); exports.run = function(n) { return helper.add(n); };",
  }, helpers: {
    'package.json': JSON.stringify({ name: 'helpers', exports: {
      './*': './wrong.js',
      './math/*': [{ browser: './wrong.js' }, { require: ['./lib/*.cjs', './wrong.js'] }],
    } }),
    'wrong.js': 'exports.add = function() { return 0; };',
    'lib/add.cjs': 'exports.add = function(n) { return n + 2; };',
  } }], "import { run } from 'entry'; export function main(): number { return run(40); }",
  ['--compile-package', 'entry']);
});

test('CommonJS export arrays skip invalid targets but never retry missing files', t => {
  for (const [first, expected] of [['../invalid.js', 42], ['./absent.js', undefined], ['./alias', undefined]]) {
    const { root, write, compile } = workspace(t, [{ entry: {
      'package.json': JSON.stringify({ name: 'entry', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(): number;',
      'index.js': "var helper = require('helpers'); exports.run = function() { return helper.value(); };",
    }, helpers: {
      'package.json': JSON.stringify({ name: 'helpers', exports: [first, './real.js'] }),
      'real.js': 'exports.value = function() { return 42; };',
      'alias.js': 'exports.value = function() { return 1; };',
    } }]);
    write('entry.ts', "import { run } from 'entry'; export function main(): number { return run(); }");
    const resolve = createRequire(join(root, 'entry.ts'));
    const result = compile('--compile-package', 'entry');
    if (expected === undefined) {
      assert.throws(() => resolve('entry'), { code: 'MODULE_NOT_FOUND' });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /cannot resolve require/u);
    } else {
      assert.equal(resolve('entry').run(), expected);
      success(result);
    }
  }
});

test('numeric record conversions do not discard custom valueOf or toString hooks', t => {
  for (const hook of ['valueOf', 'toString']) {
    const { write, compile } = workspace(t, [{ custom: {
      'package.json': JSON.stringify({ name: 'custom', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(): number;',
      'index.js': `exports.run = function() {
        var item = { ${hook}: function() { return 17; } };
        return item * 2;
      };`,
    } }]);
    write('entry.ts', "import { run } from 'custom'; export function main(): number { return run(); }");
    const result = compile('--compile-package', 'custom');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /TS2362/u);
  }
});

test('numeric operations on mixed metadata convert plain records without replaying reads', async t => {
  await matchesNode(t, [{ metadata: {
    'package.json': JSON.stringify({ name: 'metadata', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.next = function() { this.calls++; return this.data; };
      Reader.prototype.read = function() {
        var i = this.next() | 0;
        var n = this.next() * 2;
        var b = this.data >>> 8;
        var plus = this.next() + 2;
        var less = this.next() < "22";
        return [i, n, b, this.calls].join(":") + "/" + String(plus) + "/" + String(less);
      };
      exports.run = function() {
        return [new Reader({ name: "entry" }).read(), new Reader("0x1234").read(), new Reader(-1).read(),
          new Reader(true).read(), new Reader(null).read(), new Reader(undefined).read()].join("|");
      };`,
  } }], "import { run } from 'metadata'; export function main(): string { return run(); }",
  ['--compile-package', 'metadata']);
});

test('mixed record reads distinguish absent primitive fields from nullish receiver errors', async t => {
  await matchesNode(t, [{ metadata: {
    'package.json': JSON.stringify({ name: 'metadata', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.next = function() { this.calls++; return this.data; };
      Reader.prototype.read = function() {
        try {
          var name = this.next().name;
          var flag = this.data.flag;
          return String(name) + ":" + String(flag) + ":" + this.calls;
        } catch (e) { return e.name + ":" + e.message + ":" + this.calls; }
      };
      exports.run = function() {
        return [new Reader({ name: "archive", flag: false }).read(), new Reader("").read(),
          new Reader(42).read(), new Reader(true).read(), new Reader(null).read(), new Reader(undefined).read()].join("|");
      };`,
  } }], "import { run } from 'metadata'; export function main(): string { return run(); }",
  ['--compile-package', 'metadata']);
});

test('mixed string and class inputs keep missing length distinct from zero and narrow chained class tests', async t => {
  await matchesNode(t, [{ content: {
    'package.json': JSON.stringify({ name: 'content', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Packed(size) { this.size = size; }
      function Worker() { this.active = true; }
      Worker.prototype.ready = function() { return this.active; };
      function describe(flag, text) {
        var data = flag ? new Packed(4) : text;
        var length = data.length;
        if (data.length === 0) return "empty";
        if (data instanceof Packed || data instanceof Worker) return "packed/" + length;
        return "text/" + length;
      }
      exports.run = function() {
        return new Worker().ready() + ":" + describe(true, "") + ":" + describe(false, "") + ":" + describe(false, "abc");
      };`,
  } }], "import { run } from 'content'; export function main(): string { return run(); }",
  ['--compile-package', 'content']);
});

test('primitive instanceof checks recognize built-ins and keep shadowed constructors', async t => {
  await matchesNode(t, [{ checks: {
    'package.json': JSON.stringify({ name: 'checks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function check(value) {
        return value instanceof Blob || value instanceof Array || value instanceof Uint8Array
          || value instanceof ArrayBuffer || value instanceof RegExp || value instanceof Error
          || value instanceof String || value instanceof Object;
      }
      function Date() { this.value = 7; }
      Date.prototype.get = function() { return this.value; };
      function local() {
        var instance = new Date();
        return instance instanceof Date && instance.get() === 7;
      }
      exports.run = function() {
        return "" + check("x") + ":" + check(2) + ":" + check(false) + ":" + local();
      };`,
  } }], "import { run } from 'checks'; export function main(): string { return run(); }",
  ['--compile-package', 'checks']);
});

test('CommonJS exports can shadow private helpers called with surplus arguments', async t => {
  await matchesNode(t, [{ codec: {
    'package.json': JSON.stringify({ name: 'codec', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function encode(input: string): string;',
    'index.js': `
      function mode(flag) { return flag === ~~flag ? "integer" : (flag ? "yes" : "no"); }
      function encode(value, size) { return value + ":" + size; }
      function Writer() { this.prefix = "text"; }
      Writer.prototype.tag = function() { return this.prefix; };
      exports.encode = function(input) {
        var writer = new Writer();
        return writer.tag(input) + "/" + encode(input, input.length, true) + "/" + mode(true) + "/" + mode(false);
      };`,
  } }], "import { encode } from 'codec'; export function main(): string { return encode('abc'); }",
  ['--compile-package', 'codec']);
});

test('nullable function calls evaluate arguments before reporting a missing callee', async t => {
  await matchesNode(t, [{ callbacks: {
    'package.json': JSON.stringify({ name: 'callbacks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function twice(n) { return n * 2; }
      function greeting() { return "hello"; }
      function read(enabled) {
        var options = { greet: enabled ? greeting : null };
        try { return options.greet(); }
        catch (e) { return e.name + ":" + e.message; }
      }
      function argument(state, fail) {
        state.count++;
        if (fail) throw new Error("argument");
        return state.count;
      }
      function invoke(enabled, fail) {
        var state = { count: 0 };
        var fn = enabled ? twice : undefined;
        try { return "ok:" + fn(argument(state, fail)); }
        catch (e) { return e.name + ":" + e.message + "/" + state.count; }
      }
      exports.run = function() {
        return invoke(true, false) + ":" + invoke(false, false) + ":" + invoke(false, true) + ':' + read(true) + ':' + read(false);
      };`,
  } }], "import { run } from 'callbacks'; export function main(): string { return run(); }",
  ['--compile-package', 'callbacks']);
});

test('nullish property conditions evaluate the receiver and throw before either branch', async t => {
  await matchesNode(t, [{ headers: {
    'package.json': JSON.stringify({ name: 'headers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader() { this.header = null; this.count = 0; }
      Reader.prototype.next = function() { this.count++; return this.header; };
      Reader.prototype.read = function() {
        if (this.next().extra && this.next().other) {
          return this.header.extra.length;
        } else { return 0; }
      };
      exports.run = function() {
        var reader = new Reader();
        try { reader.read(); }
        catch (e) { return e.name + ":" + e.message + "/" + reader.count; }
        return "miss";
      };`,
  } }], "import { run } from 'headers'; export function main(): string { return run(); }",
  ['--compile-package', 'headers']);
});

test('mixed reader toString preserves Buffer decoding, ordinary joins and argument order', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.encoding = function(label) { this.calls++; return label; };
      Reader.prototype.read = function(label) {
        try {
          return this.data.toString(this.encoding(label), 1, 3) + "/" + this.data.toString() + "/" + this.calls;
        } catch (e) { return e.name + ":" + e.message + "/" + this.calls; }
      };
      exports.run = function() {
        var a = [10, 20];
        var r = new Reader(a);
        a[0] = 4;
        return [r.read("invalid"), new Reader("text").read("hex"),
          new Reader(new Int16Array([65535, 1024])).read("hex"), new Reader(new Float32Array([0.5, -0, NaN])).read("invalid"),
          new Reader(new Uint8Array([65, 66])).read("invalid"), new Reader(Buffer.from("ABCD")).read("hex"),
          new Reader(Buffer.from("x")).read("invalid"), new Reader(null).read("hex"),
          new Reader(undefined).read("utf8")].join("|");
      };`,
  } }], "import { run } from 'readers'; export function trace(): string { return run(); }",
  ['--compile-package', 'readers']);
});

test('mixed reader searches distinguish text, byte offsets and ordinary array elements', async t => {
  await matchesNode(t, [{ searches: {
    'package.json': JSON.stringify({ name: 'searches', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.key = function() { this.calls++; return "x"; };
      Reader.prototype.search = function() {
        return this.data.indexOf(this.key()) + "/" + this.data.lastIndexOf(this.key())
          + "/" + this.data.includes(this.key()) + "/" + this.calls;
      };
      exports.run = function() {
        return [new Reader("éxx").search(), new Reader(Buffer.from("éxx")).search(),
          new Reader(new Uint16Array([120])).search(), new Reader(new Float64Array([120.5])).search(),
          new Reader(new Uint8Array([120, 120])).search(), new Reader(["x", "b", "x"]).search()].join("|");
      };`,
  } }], "import { run } from 'searches'; export function main(): string { return run(); }",
  ['--compile-package', 'searches']);
});

test('character code calls convert mixed primitives and missing typed elements in argument order', async t => {
  await matchesNode(t, [{ chars: {
    'package.json': JSON.stringify({ name: 'chars', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function invalid(known) {
        var value = known ? "65" : undefined;
        try { return String.fromCodePoint(value); }
        catch (e) { return e.name + ":" + e.message; }
      }
      function code(state, flag) {
        state.count++;
        return flag ? "65" : 65 + state.count;
      }
      function read(index) {
        var data = new Uint8Array([97]);
        return String.fromCharCode(data[index]).charCodeAt(0);
      }
      exports.run = function() {
        var state = { count: 0 };
        var text = String.fromCharCode(code(state, true), code(state, false));
        return text + ":" + state.count + ":" + read(0) + ":" + read(2) + ":" + String.fromCodePoint("128578") + invalid(false) + invalid(true);
      };`,
  } }], "import { run } from 'chars'; export function main(): string { return run(); }",
  ['--compile-package', 'chars']);
});

test('typed stores preserve the assigned value and evaluate the key and value before a missing receiver throws', async t => {
  await matchesNode(t, [{ stores: {
    'package.json': JSON.stringify({ name: 'stores', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function key(state) { state.trace += "k"; return 0; }
      function value(state, fail) {
        state.trace += "v";
        if (fail) throw new Error("stop");
        return 65538;
      }
      function write(mode, fail) {
        var state = { trace: "" };
        var list = mode === 0 ? null : mode === 1 ? undefined : new Uint16Array(1);
        var result = 0;
        try { result = list[key(state)] = value(state, fail); }
        catch (e) { return state.trace + "/" + e.name + "/" + e.message; }
        return state.trace + "/" + result + "/" + list[0];
      }
      function mixed(flag) {
        var data = new Uint8Array(1);
        var value = flag ? "260" : -1;
        var saved = data[0] = value;
        return typeof saved + "/" + saved + "/" + data[0];
      }
      function copy(index) {
        var source = new Uint16Array([17]);
        var dest = new Uint16Array([9]);
        var result = dest[0] = source[index];
        return String(result) + "/" + dest[0];
      }
      exports.run = function() {
        return write(0, false) + ":" + write(1, false) + ":" + write(2, false) + ":" + write(0, true)
          + ":" + copy(0) + ":" + copy(1) + ":" + mixed(true) + ":" + mixed(false);
      };`,
  } }], "import { run } from 'stores'; export function main(): string { return run(); }",
  ['--compile-package', 'stores']);
});

test('typed updates evaluate computed indices once and return untruncated values', async t => {
  await matchesNode(t, [{ counters: {
    'package.json': JSON.stringify({ name: 'counters', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function index(state) { return state.next++; }
      function change(list) { list[1] = 99; return 3; }
      exports.run = function() {
        var list = new Uint16Array([65535, 0, 65535, 0]);
        var state = { next: 0 };
        list[index(state)]++;
        --list[index(state)];
        var more = ++list[index(state)];
        var less = list[index(state)]--;
        list[index(state)]++;
        state.next = 0;
        var total = list[index(state)] += index(state) + 65535;
        list[index(state)] >>= 1;
        list[1] += change(list);
        var missing = list[9] *= 4;
        return list.join("/") + ":" + more + ":" + less + ":" + state.next + ":" + total + ":" + missing;
      };`,
  } }], "import { run } from 'counters'; export function main(): string { return run(); }",
  ['--compile-package', 'counters'], {
    'tsconfig.json': JSON.stringify({ compilerOptions: { ...JSON.parse(TSCONFIG).compilerOptions, noUncheckedIndexedAccess: true },
      include: ['*.ts'] }),
  });
});

test('optional updates preserve old and new values, signed zero and loop exit tests', async t => {
  await matchesNode(t, [{ steps: {
    'package.json': JSON.stringify({ name: 'steps', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function report(has, value) {
        var n = has ? value : undefined;
        var old = n++;
        var next = --n;
        return String(1 / old) + "/" + String(old) + "/" + String(next) + "/" + String(n);
      }
      function repeat(has) {
        var remaining = has ? 5 : undefined;
        if (remaining < 10) remaining -= 2;
        var count = 0;
        do { count++; } while (--remaining > 0);
        return count + "/" + remaining;
      }
      exports.run = function() {
        return report(false, 0) + ":" + report(true, -0) + ":" + report(true, 9007199254740992)
          + ":" + repeat(false) + ":" + repeat(true);
      };`,
  } }], "import { run } from 'steps'; export function main(): string { return run(); }",
  ['--compile-package', 'steps']);
});

test('mixed compound updates capture the receiver and old field before running the right operand', async t => {
  await matchesNode(t, [{ arithmetic: {
    'package.json': JSON.stringify({ name: 'arithmetic', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(n) { this.index = n; }
      function Cursor(n) { this.reader = new Reader(n); this.calls = 0; }
      Cursor.prototype.get = function() { this.calls++; return this.reader; };
      Cursor.prototype.move = function(delta) {
        this.reader.index = 90;
        this.reader = new Reader(44);
        return delta;
      };
      Cursor.prototype.read = function(delta) {
        var original = this.reader;
        this.get().index -= this.move(delta);
        this.reader.index *= 2;
        this.reader.index += delta;
        var n = delta;
        n -= 1;
        return String(original.index) + "/" + this.reader.index + "/" + this.calls + "/" + n;
      };
      exports.run = function() {
        return [new Cursor("12").read(4), new Cursor(2).read("3"), new Cursor(undefined).read(2),
          new Cursor("x").read(3)].join("|");
      };`,
  } }], "import { run } from 'arithmetic'; export function main(): string { return run(); }",
  ['--compile-package', 'arithmetic']);
});

test('optional compound arithmetic reads the target before the right operand and preserves NaN', async t => {
  await matchesNode(t, [{ arithmetic: {
    'package.json': JSON.stringify({ name: 'arithmetic', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function replace(o, delta) {
        o.value = 80;
        return delta;
      }
      function calculate(present, known) {
        var o = { value: present ? 10 : undefined };
        var n = known ? 3 : undefined;
        var neg = -n;
        o.value += replace(o, n);
        var first = o.value;
        o.value |= 4;
        n -= present ? 1 : 2;
        return first + "/" + o.value + "/" + n + "/" + neg;
      }
      exports.run = function() {
        return calculate(true, true) + ":" + calculate(false, true) + ":" + calculate(true, false);
      };`,
  } }], "import { run } from 'arithmetic'; export function main(): string { return run(); }",
  ['--compile-package', 'arithmetic']);
});

test('a package method can return a value or the result of a void method', async t => {
  await matchesNode(t, [{ worker: {
    'package.json': JSON.stringify({ name: 'worker', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Worker() { this.n = 0; }
      Worker.prototype.push = function() { this.n++; };
      Worker.prototype.step = function(done) {
        if (done) return true;
        return this.push();
      };
      exports.run = function() {
        var w = new Worker();
        return String(w.step(false)) + ":" + w.n + ":" + String(w.step(true));
      };`,
  } }], "import { run } from 'worker'; export function main(): string { return run(); }",
  ['--compile-package', 'worker']);
});

test('mixed array lookup keys use canonical numeric strings and evaluate once', async t => {
  await matchesNode(t, [{ tables: {
    'package.json': JSON.stringify({ name: 'tables', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.key = function() { this.calls++; return 0; };
      Reader.prototype.read = function() {
        var table = [10, 20];
        return String(table[this.data[this.key()]]) + ":" + this.calls;
      };
      exports.run = function() {
        return [new Reader("1").read(), new Reader(" ").read(), new Reader("").read(),
          new Reader([0]).read(), new Reader(new Uint8Array([1])).read()].join("|");
      };`,
  } }], "import { run } from 'tables'; export function main(): string { return run(); }",
  ['--compile-package', 'tables']);
});

test('optional numeric writes and updates distinguish the undefined property from elements', async t => {
  await matchesNode(t, [{ tables: {
    'package.json': JSON.stringify({ name: 'tables', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(index?: number): string;',
    'index.js': `
      exports.run = function(index) {
        var plain = [3, 9];
        var bytes = new Uint8Array([1, 2]);
        var first = plain[index]++;
        var assigned = bytes[index] = 256;
        var before = bytes[index]++;
        var after = --bytes[index];
        return [String(first), String(plain[index]), String(plain.length), String(assigned),
          String(before), String(after), String(bytes[index]), String(bytes[0])].join("/");
      };`,
  } }], `
    import { run } from 'tables';
    export function main(): string { return [run(), run(0), run(1), run(2), run(5), run(-1), run(1.5), run(NaN)].join('|'); }
  `, ['--compile-package', 'tables']);
});

test('optional numeric writes keep sparse holes, non-index properties and length limits', async t => {
  await matchesNode(t, [{ holes: {
    'package.json': JSON.stringify({ name: 'holes', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(size: number, key?: number): string;',
    'index.js': `
      exports.run = function(size, key) {
        try {
          var cells = new Array(size);
          cells[key] = 10;
          var old = cells[key]++;
          return [String(old), String(cells[key]), String(cells.length), String(cells[0]), String(cells[1])].join("/");
        } catch (e) { return e.name + ":" + e.message; }
      };`,
  } }], `
    import { run } from 'holes';
    export function main(): string {
      return [run(1), run(1, -0), run(1, 1), run(1, 9), run(1, -5), run(1, 0.25),
        run(1, 4294967294), run(1, 4294967295), run(1, Infinity), run(-1), run(3.5)].join('|');
    }
  `, ['--compile-package', 'holes']);
});

test('optional nested index writes evaluate the key and value once before the store', async t => {
  await matchesNode(t, [{ tables: {
    'package.json': JSON.stringify({ name: 'tables', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      exports.run = function() {
        var order = [1];
        var bytes = new Uint16Array(2);
        var codes = [4, 6];
        var i = 0;
        bytes[order[i++]] = i + 7;
        bytes[order[i++]] = i + 7;
        var old = bytes[order[i++]]++;
        var after = --bytes[order[i++]];
        var next = codes[i++ - 4]++;
        return [String(bytes[1]), String(old), String(after), String(bytes[order[i]]),
          String(next), String(codes[0]), String(i)].join("/");
      };`,
  } }], "import { run } from 'tables'; export function main(): string { return run(); }", ['--compile-package', 'tables']);
});

test('optional nested keys on typed fields keep separate properties per instance', async t => {
  await matchesNode(t, [{ tables: {
    'package.json': JSON.stringify({ name: 'tables', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Table() { this.data = new Uint16Array(2); }
      function assign(t, order, key) { t.data[order[key]] = 65536; }
      Table.prototype.at = function(key) { return this.data[key]; };
      Table.prototype.next = function(key) { return ++this.data[key]; };
      exports.run = function() {
        var a = new Table(), b = new Table();
        var order = [1];
        assign(a, order, 0);
        assign(b, order, 2);
        return [String(a.at(order[0])), String(a.at(order[2])), String(b.next(order[3])),
          String(b.at(order[2])), String(a.next(order[0]))].join("/");
      };`,
  } }], "import { run } from 'tables'; export function main(): string { return run(); }", ['--compile-package', 'tables']);
});

test('optional numeric indexes preserve missing reads, nested lookups and index effects', async t => {
  await matchesNode(t, [{ tables: {
    'package.json': JSON.stringify({ name: 'tables', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(index?: number): string;',
    'index.js': `
      function Lookup() {
        this.calls = 0;
        this.bytes = new Uint8Array([42, 18]);
        this.order = [1, 0, 7];
      }
      Lookup.prototype.key = function(index) { this.calls++; return index; };
      Lookup.prototype.read = function(index) {
        var first = this.order[this.key(index)];
        var next = this.bytes[this.order[this.key(index)]];
        return String(first) + ":" + String(next) + "/" + String(this.bytes[this.key(index)])
          + "/" + String("ab"[this.key(index)]) + "/" + this.calls;
      };
      exports.run = function(index) { return new Lookup().read(index); };`,
  } }], `
    import { run } from 'tables';
    export function main(): string {
      return [run(), run(0), run(1), run(2), run(9), run(-1), run(0.5), run(NaN)].join('|');
    }
  `, ['--compile-package', 'tables']);
});

test('Buffer.concat checks mixed chunks in Node order with and without a length', async t => {
  await matchesNode(t, [{ chunks: {
    'package.json': JSON.stringify({ name: 'chunks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Chunks() { this.items = []; }
      Chunks.prototype.join = function(limit) {
        try { return Buffer.concat(this.items, limit).toString("hex"); }
        catch (e) { return e.name + ":" + e.message; }
      };
      exports.run = function() {
        var c = new Chunks(), d = new Chunks();
        c.items.push(-0);
        d.items.push(true);
        var b = new Chunks();
        b.items.push([1, 2]);
        var a = new Chunks();
        a.items.push(Buffer.from("a"));
        a.items.push(new Uint8Array([98]));
        var valid = a.join(3);
        a.items.push("can't");
        var invalid = a.join(undefined);
        a.items.push(null);
        return c.join(1) + d.join(1) + b.join(2) + "/" + valid + "/" + invalid + "/" + a.join(undefined) + "/" + a.join(0);
      };`,
  } }], "import { run } from 'chunks'; export function main(): string { return run(); }", ['--compile-package', 'chunks']);
});

test('Buffer.concat uses a mutated homogeneous list after the length argument', async t => {
  await matchesNode(t, [{ pieces: {
    'package.json': JSON.stringify({ name: 'pieces', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function append(list) { list.push(Buffer.from("b")); return list.length; }
      exports.run = function() {
        var parts = [Buffer.from("a")];
        return Buffer.concat(parts, append(parts)).toString("hex");
      };`,
  } }], "import { run } from 'pieces'; export function main(): string { return run(); }", ['--compile-package', 'pieces']);
});

test('Buffer.concat validates shared lists after totalLength runs', async t => {
  await matchesNode(t, [{ pieces: {
    'package.json': JSON.stringify({ name: 'pieces', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function append(list) {
        list.push(new Uint8Array([66]));
        return 2;
      }
      function read(list) {
        try { return Buffer.concat(list).toString("hex"); }
        catch (error) { return error.name + ":" + error.message; }
      }
      exports.run = function() {
        var parts = [new Uint8Array([65])];
        var first = Buffer.concat(parts, append(parts)).toString("hex");
        var second = read(parts);
        parts.push("not bytes");
        return first + ":" + second + ":" + read(parts);
      };`,
  } }], "import { run } from 'pieces'; export function main(): string { return run(); }", ['--compile-package', 'pieces']);
});

test('mixed readers keep typed views and nullable values stored in ordinary arrays', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.next = function() { return this.calls++; };
      Reader.prototype.read = function() {
        var item = this.data[this.next()];
        if (item instanceof Uint16Array) return "words/" + item.length;
        if (Buffer.isBuffer(item)) return "bytes/" + item.toString("hex");
        if (typeof item === "number") return "number/" + item;
        return Object.prototype.toString.call(item);
      };
      exports.run = function() {
        var list = [new Uint16Array([258]), null, false, "str", Buffer.from("ab")];
        var r = new Reader(list);
        list.push(true);
        var b = new Reader(new Uint8Array([41]));
        return [r.read(), r.read(), r.read(), r.read(), r.read(), r.read(), r.read(),
          b.read(), b.read(), String(r.calls)].join("|");
      };`,
  } }], "import { run } from 'data'; export function main(): string { return run(); }", ['--compile-package', 'data']);
});

test('concat.apply flattens ordinary rows once into independent storage', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function describe(): string;',
    'index.js': `
      function flatten(rows) { return Array.prototype.concat.apply([], rows); }
      function mixed(rows) { return Array.prototype.concat.apply([], rows).join("-"); }
      exports.describe = function() {
        var row = [1, 2];
        var rows = [row, [3], row];
        var result = flatten(rows);
        row.push(4);
        result.push(5);
        return result.join(",") + "/" + flatten(rows).join(",") + "/" + mixed([[1], 2, [], 3]);
      };`,
  } }], "import { describe } from 'data'; export function main(): string { return describe(); }",
  ['--compile-package', 'data']);
});

test('concat.apply keeps typed arrays and Buffers as single entries alongside ordinary rows', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'flatten.js': 'exports.flatten = function(rows) { return Array.prototype.concat.apply([], rows); };',
    'index.js': `
      var flatten = require("./flatten").flatten;
      exports.run = function() {
        var row = [3, 4];
        var rows = [row, new Uint16Array([512, 7]), [], Buffer.from([65, 66]), "text", new Int8Array(0)];
        var result = flatten(rows);
        row.push(5);
        var text = "";
        for (var i = 0; i < result.length; i++) {
          var part = result[i];
          text += Object.prototype.toString.call(part);
          if (Buffer.isBuffer(part)) text += part.toString("hex");
          else if (part instanceof Uint16Array) text += String(part[0]);
          else if (part instanceof Int8Array) text += String(part.length);
          else if (typeof part === "string") text += part;
          else if (typeof part === "number") text += String(part);
        }
        return text;
      };`,
  } }], "import { run } from 'data'; export function main(): string { return run(); }", ['--compile-package', 'data']);
});

test('concat.apply preserves aliased view storage and allocates a fresh outer list', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function flatten(rows) { return Array.prototype.concat.apply([], rows); }
      exports.run = function() {
        var view = new Uint16Array([10, 20]);
        var rows = [view, view];
        var result = flatten(rows);
        result.push(new Uint16Array(1));
        view[0] = 513;
        return [String(result[0][0]), String(result[1][0]), String(rows.length), String(result.length)].join("/");
      };`,
  } }], "import { run } from 'data'; export function main(): string { return run(); }", ['--compile-package', 'data']);
});

test('concat.apply rejects typed arrays with custom spreadability', t => {
  const { write, compile } = workspace(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): number;',
    'index.js': `
      exports.run = function() {
        var view = new Uint8Array([1, 2]);
        view[Symbol.isConcatSpreadable] = true;
        return Array.prototype.concat.apply([], [view]).length;
      };`,
  } }]);
  write('entry.ts', "import { run } from 'data'; export function main(): number { return run(); }");
  const result = compile('--compile-package', 'data');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unsupported|isConcatSpreadable/u);
});

test('package Blob snapshots views and exposes independent binary results', async t => {
  await matchesNode(t, [{ chunks: {
    'package.json': JSON.stringify({ name: 'chunks', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function trace(): Promise<string>;',
    'index.js': `
      function Source(input) { this.input = input; }
      Source.prototype.make = function() {
        var type = "Application/Test";
          var endings = "transparent";
          return new Blob([this.input, 42, true], { type, endings });
      };
      exports.trace = async function() {
        var buf = Buffer.from("xyz");
        var blob = new Source(buf).make();
        buf[0] = 65;
        var bytes = await blob.bytes();
        bytes[0] = 66;
        var copy = await blob.arrayBuffer();
        var slice = blob.slice(1, 3);
        var more = new Source("str").make();
        return [blob.type, String(copy.byteLength), String(bytes[0]), await slice.text(),
          await blob.text(), await more.text()].join("|");
      };`,
  } }], "import { trace } from 'chunks'; export async function main(): Promise<string> { return await trace(); }",
  ['--compile-package', 'chunks']);
});

test('package Blob construction converts mixed inputs after options and preserves bytes', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function describe(): Promise<string>;',
    'index.js': `
      function Source(part, data) { this.part = part; this.data = data; }
      Source.prototype.mime = function() { this.data[0] = 7; return "TEXT/PLAIN"; };
      Source.prototype.make = function() {
        return new Blob(["<", this.part, ">"], { type: this.mime() });
      };
      exports.describe = async function() {
        var a = [1, 2];
        var bytes = new Uint8Array([65, 66]);
        var first = new Source(a, a).make();
        var second = new Source(bytes, a).make();
        var third = new Source("hi", a).make();
        var empty = new Source(null, a).make();
        var last = new Source(undefined, a).make();
        return [first.type, String(first.size), await first.text(), await second.text(),
          await third.text(), await empty.text(), await last.text()].join("|");
      };`,
  } }], "import { describe } from 'data'; export async function main(): Promise<string> { return await describe(); }",
  ['--compile-package', 'data']);
});

test('package fresh byte storage flows through a helper as an ArrayBuffer', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function describe(): string;',
    'index.js': `
      function encode(input) { return new Uint8Array(input).buffer; }
      function encodeView(input) { const bytes = new Uint8Array(input); return bytes.buffer; }
      exports.describe = function() {
        var raw = encode([11, 22, -1]);
        var copy = encodeView(new Uint8Array([4, 5]));
        return String(raw.byteLength) + "/" + new Uint8Array(raw).join(",") + "/" + new Uint8Array(copy).join(",");
      };`,
  } }], "import { describe } from 'data'; export function main(): string { return describe(); }",
  ['--compile-package', 'data']);
});

test('package Blob parts retain raw buffers, views and strings in the same field', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function describe(): Promise<string>;',
    'index.js': `
      function Source(part) { this.part = part; }
      Source.prototype.make = function() {
        return new Blob(["<", this.part, ">"]);
      };
      exports.describe = async function() {
        var first = new Source(new ArrayBuffer(2)).make();
        var second = new Source(new Uint8Array([65, 66])).make();
        var third = new Source("hi").make();
        return [String(first.size), await first.text(), await second.text(), await third.text()].join("|");
      };`,
  } }], "import { describe } from 'data'; export async function main(): Promise<string> { return await describe(); }",
  ['--compile-package', 'data']);
});

test('package Blob option conversion preserves null and throws for invalid endings', async t => {
  await matchesNode(t, [{ options: {
    'package.json': JSON.stringify({ name: 'options', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function describe(): string;',
    'index.js': `
      exports.describe = function() {
        var blob = new Blob([42], { type: null });
        try {
          return new Blob([true], { endings: "invalid" }).type;
        } catch (error) {
          return blob.type + ":" + error.name;
        }
      };`,
  } }], "import { describe } from 'options'; export function main(): string { return describe(); }",
  ['--compile-package', 'options']);
});

test('package tag lists narrow immutable flags for primitive and byte inputs', async t => {
  await matchesNode(t, [{ tags: {
    'package.json': JSON.stringify({ name: 'tags', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function describe(): string;',
    'index.js': `
      function inspect(input) {
        var binary = input instanceof Blob || ["[object File]", "[object Blob]"].indexOf(Object.prototype.toString.call(input)) !== -1;
        if (binary) return input.type;
        return Object.prototype.toString.call(input);
      }
      exports.describe = function() {
        var text = "abc";
        var matches = ["[object String]"].indexOf(Object.prototype.toString.call(text)) !== -1;
        matches = false;
        return inspect("hello") + inspect(new Uint8Array(1)) + inspect(null) + (matches ? "yes" : "no");
      };`,
  } }], "import { describe } from 'tags'; export function main(): string { return describe(); }",
  ['--compile-package', 'tags']);
});

test('CommonJS initialization can add primitive exports beside static exports', async t => {
  await matchesNode(t, [{ features: {
    'package.json': JSON.stringify({ name: 'features', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function describe(): string;',
    'support.js': `
      exports.base = "start";
      var count = 3;
      if (typeof Uint8Array !== "undefined") {
        exports.count = count + 1;
        exports["na" + "me"] = "enabled";
      }
      try {
        exports.blob = new Blob([new ArrayBuffer(0)]).size === 0;
      } catch (error) { exports.blob = false; }
      exports.end = count;`,
    'extra.js': `
      if (typeof Blob === "function") {
        exports.first = "a";
        exports.second = "b";
      }`,
    'index.js': `
      var flags = require("./support");
      var extra = require("./extra");
      exports.describe = function() {
        return extra.first + extra.second + flags.base + ":" + flags.count + ":" + flags.name + ":" + flags.blob + ":" + flags.end;
      };`,
  } }], "import { describe } from 'features'; export function main(): string { return describe(); }",
  ['--compile-package', 'features']);
});

test('sloppy string writes are ignored while strict functions throw on the same input', async t => {
  await matchesNode(t, [{ writers: {
    'package.json': JSON.stringify({ name: 'writers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Writer(data) { this.data = data; }
      Writer.prototype.loose = function() {
        this.data[0] = 17;
        return String(this.data[0]);
      };
      Writer.prototype.strict = function() {
        "use strict";
        try { this.data[0] = 8; }
        catch (e) { return String(e.name); }
        return String(this.data[0]);
      };
      exports.run = function() {
        var text = new Writer("abc");
        var numbers = new Writer([1]);
        return [text.loose(), text.strict(), numbers.loose(), numbers.strict()].join("|");
      };`,
  } }], "import { run } from 'writers'; export function main(): string { return run(); }",
  // Bundling the package into the strict entry would change loose().
  ['--compile-package', 'writers'], {}, ['writers']);
});

test('mixed byteLength reads preserve missing properties and nullish errors', async t => {
  await matchesNode(t, [{ data: {
    'package.json': JSON.stringify({ name: 'data', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.inspect = function() {
        try { return String(this.data.byteLength); }
        catch (e) { return e.name + ":" + e.message; }
      };
      exports.run = function() {
        return [new Reader([1, 2]).inspect(), new Reader("hi").inspect(), new Reader(Buffer.alloc(3)).inspect(),
          new Reader(new Uint8Array(4)).inspect(), new Reader(null).inspect(), new Reader(undefined).inspect()].join("|");
      };`,
  } }], "import { run } from 'data'; export function main(): string { return run(); }",
  ['--compile-package', 'data']);
});

test('mixed indexed assignments preserve aliases, the unconverted value and operand order', async t => {
  await matchesNode(t, [{ writers: {
    'package.json': JSON.stringify({ name: 'writers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      "use strict";
      function Writer(data) { this.data = data; this.log = ""; }
      Writer.prototype.key = function(i) { this.log += "k"; return i; };
      Writer.prototype.value = function() { this.log += "v"; return 258; };
      Writer.prototype.put = function(i) {
        try {
          var result = (this.data[this.key(i)] = this.value());
          return result + ":" + this.data[i] + ":" + this.log;
        } catch (e) { return e.name + ":" + e.message + ":" + this.log; }
      };
      exports.run = function() {
        var a = [0, 1];
        var bytes = new Uint8Array(2);
        var b = Buffer.alloc(2);
        return [new Writer(a).put(1), String(a[1]), new Writer(b).put(0), String(b[0]),
          new Writer(bytes).put(1), String(bytes[1]), new Writer("xy").put(1), new Writer("").put(2),
          new Writer(null).put(1), new Writer(undefined).put(0)].join("|");
      };`,
  } }], "import { run } from 'writers'; export function main(): string { return run(); }",
  ['--compile-package', 'writers']);
});

test('mixed readers dispatch string methods and preserve failures before or after argument effects', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.bound = function(n) { this.calls++; return n; };
      Reader.prototype.read = function() {
        var code = this.data.charCodeAt(this.bound(1));
        return code + ":" + this.data.substring(this.bound(3), this.bound(0));
      };
      function read(reader) {
        try { return reader.read() + ':' + reader.calls; }
        catch (e) { return e.name + ':' + e.message + ':' + reader.calls; }
      }
      exports.run = function() {
        return [read(new Reader('abcd')), read(new Reader('')), read(new Reader([1, 2])),
          read(new Reader(new Uint8Array(2))), read(new Reader(Buffer.from('a'))),
          read(new Reader(null)), read(new Reader(undefined))].join('|');
      };`,
  } }], "import { run } from 'readers'; export function trace(): string { return run(); }",
  ['--compile-package', 'readers']);
});

test('plain array slices and byte windows retain their distinct tags and indexed reads', async t => {
  await matchesNode(t, [{ windows: {
    'package.json': JSON.stringify({ name: 'windows', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.read = function() {
        var part = this.data.slice(1);
        return typeof part + ':' + Buffer.isBuffer(part) + ':' + String(part[0]) + '/' + part.length;
      };
      exports.run = function() {
        return [new Reader('abcd').read(), new Reader([7, 8, 9]).read(),
          new Reader(new Uint8Array([4, 5, 6])).read(), new Reader(Buffer.from('abc')).read()].join('|');
      };`,
  } }], "import { run } from 'windows'; export function trace(): string { return run(); }",
  ['--compile-package', 'windows']);
});

test('mixed reader slices preserve string, array, typed array and Buffer results', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.read = function(end) {
        var part = this.data.slice("-3", end);
        return typeof part + ':' + Buffer.isBuffer(part) + ':' + (part instanceof Int16Array) + ':' + String(part[0]) + '/' + part.length;
      };
      exports.run = function() {
        var list = [7, 8, 9];
        var reader = new Reader(list);
        list[0] = 17;
        return [new Reader('abcd').read(-1), reader.read(undefined),
          new Reader(new Int16Array([300, -5, 9])).read(-1), new Reader(new Float64Array([1.25, 2.5])).read(),
          new Reader(new Uint8Array([4, 5, 6])).read(), new Reader(Buffer.from('abc')).read("-1"),
          new Reader('abcd').read(null), new Reader('abcd').read(false)].join('|');
      };`,
  } }], "import { run } from 'readers'; export function trace(): string { return run(); }",
  ['--compile-package', 'readers']);
});

test('mixed byte reader windows preserve method errors and bound evaluation order', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; this.calls = 0; }
      Reader.prototype.bound = function(n) { this.calls++; return n; };
      Reader.prototype.read = function() {
        var bytes = this.data.subarray(this.bound(-2), this.bound(4));
        return String(Buffer.isBuffer(bytes)) + ':' + String(bytes[0]) + '/' + bytes.length;
      };
      function read(reader) {
        try { return reader.read() + ':' + reader.calls; }
        catch (e) { return e.name + ':' + e.message + ':' + reader.calls; }
      }
      exports.run = function() {
        return [read(new Reader(new Uint8Array([4, 5, 6]))), read(new Reader(Buffer.from('abc'))), read(new Reader([4, 5])),
          read(new Reader(new Uint16Array([1, 512, 3]))), read(new Reader(new Float32Array([1.25, 2.5]))),
          read(new Reader('hello')), read(new Reader(null)), read(new Reader(undefined))].join('|');
      };`,
  } }], "import { run } from 'readers'; export function trace(): string { return run(); }",
  ['--compile-package', 'readers']);
});

test('byte-only reader dispatch preserves Buffer windows with omitted bounds', async t => {
  await matchesNode(t, [{ readers: {
    'package.json': JSON.stringify({ name: 'readers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Reader(data) { this.data = data; }
      Reader.prototype.read = function() {
        var bytes = this.data.subarray();
        return String(Buffer.isBuffer(bytes)) + String(bytes[0]) + '/' + bytes.length;
      };
      function read(reader) {
        return reader.read();
      }
      exports.run = function() {
        return [read(new Reader(new Uint8Array([4, 5, 6]))), read(new Reader(Buffer.from('xy')))].join('|');
      };`,
  } }], "import { run } from 'readers'; export function trace(): string { return run(); }",
  ['--compile-package', 'readers']);
});

const copyOptions = `
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  exports.merge = function(target) {
    var rest = Array.prototype.slice.call(arguments, 1);
    while (rest.length) {
      var from = rest.shift();
      if (!from) continue;
      if (typeof from !== 'object') throw new TypeError('object required');
      for (var key in from) {
        if (own(from, key)) target[key] = from[key];
      }
    }
    return target;
  };`;

test('variadic assignment copies own fields in order and keeps explicit undefined', async t => {
  await matchesNode(t, [{ settings: {
    'package.json': JSON.stringify({ name: 'settings', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'merge.js': copyOptions,
    'index.js': `
      var tools = require('./merge');
      function apply(flag) {
        var change = flag ? { size: 0 } : {};
        return tools.merge({ size: 5, label: 'original' }, change).size;
      }
      exports.run = function() {
        var n = 0;
        var a = tools.merge({ size: ++n, label: 'x' }, { size: ++n, active: false }, { size: ++n, label: '' });
        var b = tools.merge({ size: 7 }, { size: undefined });
        var c = tools.merge({}, { size: 2 }, {});
        return n + '/' + a.size + '/' + a.active + '/' + a.label + '/' + typeof b.size
          + '/' + Object.prototype.hasOwnProperty.call(b, 'size') + '/' + apply(true) + '/' + apply(false) + '/' + c.size;
      };`,
  } }], "import { run } from 'settings'; export function trace(): string { return run(); }",
  ['--compile-package', 'settings']);
});

test('variadic assignment rejects a shared destination and non-record sources', t => {
  for (const [args, message] of [['target, { n: 2 }', /fresh object literal/u], ['{ n: 2 }, 1', /plain record/u]]) {
    const { write, compile } = workspace(t, [{ settings: {
      'package.json': JSON.stringify({ name: 'settings', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(): number;',
      'merge.js': copyOptions,
      'index.js': `var tools = require('./merge');
        exports.run = function() { var target = { n: 1 }; return tools.merge(${args}).n; };`,
    } }]);
    write('entry.ts', "import { run } from 'settings'; export function trace(): number { return run(); }");
    const result = compile('--compile-package', 'settings');
    assert.notEqual(result.status, 0, args);
    assert.match(result.stderr, message, args);
  }
});

test('constructed rows reject identity escapes, writes and inherited reads', t => {
  for (const body of ['var alias = rows[i]; return alias.n;', 'rows[i].n++; return rows[i].n;', 'return rows[i].other;']) {
    const { write, compile } = workspace(t, [{ levels: {
      'package.json': JSON.stringify({ name: 'levels', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(i: number): number;',
      'index.js': `function double(n) { return n * 2; }
        function Config(n, f) { this.n = n; this.fn = f; }
        Config.prototype.other = 1;
        var rows;
        rows = [new Config(5, double), new Config(2, double)];
        exports.run = function(i) { ${body} };`,
    } }]);
    write('entry.ts', "import { run } from 'levels'; export function trace(): number { return run(0); }");
    const result = compile('--compile-package', 'levels');
    assert.notEqual(result.status, 0, body);
    assert.match(result.stderr, /prototype|instance|mutable|load time|class/u, body);
  }
});

test('package array counters and numeric lookup tables preserve missing reads', async t => {
  await matchesNode(t, [{ counts: {
    'package.json': JSON.stringify({ name: 'counts', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function read(flag, i) {
        var a = flag ? [20, 10] : new Uint16Array([65535, 1]);
        return String(a[i]);
      }
      exports.run = function() {
        var counts = [2, 3];
        counts[0]++;
        --counts[1];
        counts[2]++;
        return counts.join('/') + '/' + read(true, 1) + '/' + read(false, 0) + '/' + read(false, 5);
      };`,
  } }], "import { run } from 'counts'; export function trace(): string { return run(); }",
  ['--compile-package', 'counts']);
});

const byteConstructors = `
  exports.setTyped = function (on) {
    exports.Bytes = on ? Uint8Array : Array;
    exports.Words = on ? Uint16Array : Array;
    exports.Signed = on ? Int32Array : Array;
  };
  exports.setTyped(typeof Uint8Array !== 'undefined');`;

test('package constructors selected during initialization retain typed array semantics', async t => {
  await matchesNode(t, [{ packed: {
    'package.json': JSON.stringify({ name: 'packed', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'types.js': byteConstructors,
    'index.js': `
      var types = require('./types');
      exports.run = function() {
        var size = 1;
        var a = new types.Bytes(++size);
        var b = new types.Words(size);
        var c = new types.Signed(size);
        a[1] = -3;
        b[1] = 65538;
        c[1] = 4294967295;
        return size + '/' + a.length + '/' + a[0] + '/' + a[1] + '/' + b[1] + '/' + c[1];
      };`,
  } }], "import { run } from 'packed'; export function trace(): string { return run(); }",
  ['--compile-package', 'packed']);
});

test('package constructors reject reachable switches, alias escapes and shadowing', t => {
  for (const body of ['types.setTyped(false);', 'types.Bytes = Array;', 'var x = types; x.Bytes = Array;',
    'var Uint8Array = Array;']) {
    const { write, compile } = workspace(t, [{ packed: {
      'package.json': JSON.stringify({ name: 'packed', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(): number;',
      'types.js': byteConstructors,
      'index.js': `var types = require('./types');
        exports.run = function() { ${body} return new types.Bytes(2).length; };`,
    } }]);
    write('entry.ts', "import { run } from 'packed'; export function trace(): number { return run(); }");
    const result = compile('--compile-package', 'packed');
    assert.notEqual(result.status, 0, body);
    assert.match(result.stderr, /can change its Uint8Array constructor|Uint8Array is shadowed/u, body);
  }
});

test('package promises do not rewrite a mutable constructor binding', t => {
  const { write, compile } = workspace(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function start(n: number): Promise<number>;',
    'external.js': 'module.exports = { Promise: Promise };',
    'index.js': `
      var external = require('./external');
      function start(n) {
        external.Promise = function Fake() {};
        return new external.Promise(function(resolve) { resolve(n); });
      }
      exports.start = start;
    `,
  } }]);
  write('entry.ts', "import { start } from 'jobs'; export async function run(): Promise<number> { return await start(2); }");
  const result = compile('--compile-package', 'jobs');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /can change its Promise constructor/u);
});

test('package promises preserve async function and method suspension and rejection', async t => {
  await matchesNode(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export class Counter { value: number; run(n: number): Promise<number>; }
      export function fetchValue(n: number): Promise<number>;
    `,
    'index.js': `
      async function fetchValue(n) {
        if (n < 0) throw 'negative';
        var x = await Promise.resolve(n);
        return x * 2;
      }
      function Counter() { this.value = 0; }
      Counter.prototype.run = async function(n) {
        this.value += 1;
        var result = await fetchValue(n);
        this.value += result;
        return this.value;
      };
      exports.Counter = Counter;
      exports.fetchValue = fetchValue;
    `,
  } }], `
    import { Counter, fetchValue } from 'jobs';
    export async function trace(): Promise<string> {
      const c = new Counter();
      const pending = c.run(5);
      const before = c.value;
      const after = await pending;
      try { await fetchValue(-1); } catch (e) { return before + "/" + after + "/" + String(e); }
      return 'missed';
    }
  `, ['--compile-package', 'jobs']);
});

test('package promise executors can omit a value when other resolutions supply one', async t => {
  await matchesNode(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(n: number): Promise<number | undefined>;',
    'index.js': `
      function run(n) {
        var undefined = 17;
        return new Promise(function(resolve, reject) {
          if (n < 0) {
            resolve();
            resolve(99);
          } else {
            queueMicrotask(function() {
              if (n === 0) resolve();
              else if (n === 1) reject("bad");
              else resolve(n);
            });
          }
        });
      }
      exports.run = run;
    `,
  } }], `
    import { run } from 'jobs';
    export async function trace(): Promise<string> {
      const a = await run(-1);
      const b = await run(0);
      const c = await run(2);
      try { await run(1); } catch (e) { return [String(a), String(b), String(c), String(e)].join('/'); }
      return "missed";
    }
  `, ['--compile-package', 'jobs']);
});

test('package promises handle deferred resolution, executor throws and void fulfillment', async t => {
  await matchesNode(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(n: number): Promise<void>; export function choose(n: number): Promise<number>;',
    'index.js': `
      function run(n) {
        return new Promise((resolve, reject) => {
          if (n === 0) throw 'early';
          queueMicrotask(function() {
            if (n < 0) reject('later');
            else resolve();
          });
        });
      }
      function choose(n) {
        return Promise.any([Promise.reject('skip'), Promise.resolve(n)]);
      }
      exports.run = run;
      exports.choose = choose;
    `,
  } }], `
    import { run, choose } from 'jobs';
    export async function trace(): Promise<string> {
      let value = "";
      try { await run(0); } catch (e) { value += String(e); }
      try { await run(-3); } catch (e) { value += String(e); }
      await run(1);
      return value + String(await choose(7));
    }
  `, ['--compile-package', 'jobs']);
});

test('package promises settle through all, race, catch and finally', async t => {
  await matchesNode(t, [{ jobs: {
    'package.json': JSON.stringify({ name: 'jobs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(n: number): Promise<number>;',
    'index.js': `
      function run(n) {
        var recovered = Promise.reject("bad").catch(function() { return n; });
        var first = Promise.race([Promise.resolve(2), Promise.resolve(3)]);
        return Promise.all([recovered, first]).then(function(values) {
          return values[0] + values[1];
        }).finally(function() { return 99; });
      }
      exports.run = run;
    `,
  } }], `
    import { run } from 'jobs';
    export async function trace(): Promise<number> { return await run(8); }
  `, ['--compile-package', 'jobs']);
});

test('arity overloads separate collection and receiver results inside and outside a package', async t => {
  await matchesNode(t, [{ shelf: {
    'package.json': JSON.stringify({ name: 'shelf', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export class Shelf {
        item(name: string): number[];
        item(name: string, value: number): this;
        read(): number;
      }
    `,
    'index.js': `
      function Shelf() { this.value = 0; }
      function readItem(value, name) { return [value, name.length]; }
      var adjust = function(value) { return value + 1; };
      Shelf.prototype.item = function(name, value) {
        if (arguments.length === 1) return readItem(this.value, name);
        this.value = adjust(value);
        return this;
      };
      Shelf.prototype.read = function() { return this.item("key").length; };
      exports.Shelf = Shelf;
    `,
  } }], `
    import { Shelf } from 'shelf';
    export function trace(): string {
      const shelf = new Shelf();
      return shelf.item("a", 7).item("long").join(",") + "/" + shelf.read();
    }
  `, ['--compile-package', 'shelf']);
});

test('arity overloads across modules preserve receiver identity and primitive tag tests', async t => {
  await matchesNode(t, [{ book: {
    'package.json': JSON.stringify({ name: 'book', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      interface Entry { read(): number }
      export class Book {
        lookup(key: string): Entry | null;
        lookup(key: RegExp): Entry[];
        lookup(key: string, value: number, extra?: number): this;
      }
    `,
    'index.js': `
      function Book() { this.value = 0; }
      Book.prototype = require('./methods');
      exports.Book = Book;
    `,
    'methods.js': `
      function Entry(n) { this.n = n; }
      Entry.prototype.read = function() { return this.n; };
      function pattern(x) { return Object.prototype.toString.call(x) === '[object RegExp]'; }
      module.exports = {
        lookup: function(key, value, extra) {
          if (arguments.length === 1) {
            if (pattern(key)) return [new Entry(99)];
            if (!key) return null;
            return new Entry(this.value);
          } else {
            this.value = value + (extra === undefined ? 0 : extra);
          }
          return this;
        }
      };
    `,
  } }], `
    import { Book } from 'book';
    export function trace(): string {
      const b = new Book();
      const first = b.lookup("a", 4).lookup("a")!;
      b.lookup("b", 5, 3);
      return first.read() + "/" + b.lookup("b")!.read() + "/" + String(b.lookup("") === null);
    }
  `, ['--compile-package', 'book']);
});

test('arity overloads keep static declarations distinct despite name collisions', async t => {
  await matchesNode(t, [{ convert: {
    'package.json': JSON.stringify({ name: 'convert', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      interface Convert { read(): number; }
      declare const Convert: {
        new (n: number): Convert;
        make(): number[];
        make(n: number): Convert;
        makeAtArity0(): number;
      };
      export = Convert;
    `,
    'index.js': `
      function Convert(n) { this.n = n; }
      Convert.prototype.read = function() { return this.n; };
      Convert.makeAtArity0 = function() { return 42; };
      Convert.make = function(n) {
        if (arguments.length > 0) return new Convert(n);
        return [7, 8];
      };
      module.exports = Convert;
    `,
  } }], `
    import Convert from 'convert';
    class Other { make(): number { return 17; } }
    export function trace(): string {
      return Convert.make().join(",") + "/" + Convert.make(11).read() + "/" +
        Convert.makeAtArity0() + "/" + new Other().make();
    }
  `, ['--compile-package', 'convert']);
});

test('arity overloads keep conflicting results at the same count visible', t => {
  const { write, compile } = workspace(t, [{ indexer: {
    'package.json': JSON.stringify({ name: 'indexer', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export class Indexer {
        find(): number;
        find(key: string): this;
        find(key: number): number[];
      }
    `,
    'index.js': `
      function Indexer() { this.value = 1; }
      Indexer.prototype.find = function(key) {
        if (arguments.length === 0) return this.value;
        if (typeof key === 'string') return this;
        return [key];
      };
      exports.Indexer = Indexer;
    `,
  } }]);
  write('entry.ts', `
    import { Indexer } from 'indexer';
    export function trace(): number {
      const store = new Indexer();
      return store.find('name').find() + store.find(1).length;
    }
  `);
  const result = compile('--compile-package', 'indexer');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /result: conflicting types: array \| class/u);
});

test('hoisted counters carry element types through class array loops', async t => {
  await matchesNode(t, [{ rows: {
    'package.json': JSON.stringify({ name: 'rows', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Row(n) { this.n = n; }
      Row.prototype.format = function(prefix) { return prefix + this.n; };
      function Rows() { this.items = []; }
      Rows.prototype.show = function() {
        var i, row;
        var result = '';
        for (i = 0; i < this.items.length; i++) {
          row = this.items[i];
          result += row.format('row');
        }
        return result + ':' + i;
      };
      exports.run = function() {
        var rows = new Rows();
        var empty = rows.show();
        rows.items.push(new Row(1), new Row(2));
        return empty + '/' + rows.show();
      };`,
  } }], `import { run } from 'rows'; export function trace(): string { return run(); }`,
  ['--compile-package', 'rows']);
});

test('numeric package dictionary keys use the same property names as Node', async t => {
  await matchesNode(t, [{ metadata: {
    'package.json': JSON.stringify({ name: 'metadata', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Fields() { this.values = {}; }
      Fields.prototype.put = function(id, text) { this.values[id] = { id: id, text: text }; };
      Fields.prototype.read = function(id) {
        var entry = this.values[id];
        if (!entry) return '-';
        return entry.text;
      };
      exports.run = function() {
        var table = new Fields();
        table.put(-0, 'zero');
        table.put(2.5, 'fraction');
        table.put(NaN, 'nan');
        var keys = Object.create(null);
        var i = 1;
        keys[i++] = 'one';
        keys[true] = 'yes';
        return table.read(0) + ':' + table.read(2.5) + ':' + table.read(NaN) + ':' + table.read(42)
          + ':' + keys['1'] + ':' + keys['true'] + ':' + i + ':' + Object.prototype.hasOwnProperty.call(keys, 1);
      };`,
  } }], `import { run } from 'metadata'; export function trace(): string { return run(); }`,
  ['--compile-package', 'metadata']);
});

test('a nullable package field holds unrelated state classes and preserves aliases', async t => {
  await matchesNode(t, [{ states: {
    'package.json': JSON.stringify({ name: 'states', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Writer() { this.position = 2; }
      Writer.prototype.show = function() { return 'w' + this.position; };
      function Reader() { this.position = 5; }
      Reader.prototype.show = function() { return 'r' + this.position; };
      function Stream() { this.state = null; }
      Stream.prototype.show = function() {
        var s = this.state;
        if (s === null) return '-';
        s.position++;
        return s.show();
      };
      exports.run = function() {
        var stream = new Stream();
        var writer = new Writer();
        var empty = stream.show();
        stream.state = writer;
        var first = stream.show();
        stream.state = new Reader();
        return empty + '/' + first + '/' + stream.show() + '/' + writer.position;
      };`,
  } }], `import { run } from 'states'; export function trace(): string { return run(); }`,
  ['--compile-package', 'states']);
});

test('direct require identifies constructors with only instance fields across modules', async t => {
  await matchesNode(t, [{ headers: {
    'package.json': JSON.stringify({ name: 'headers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'header.js': `function Header(label) { this.name = label; this.done = false; }
      module.exports = Header;`,
    'index.js': `
      var Entry = require('./header');
      exports.run = function() {
        var a = new Entry('first');
        var b = new Entry('other');
        a.done = true;
        return a.name + '/' + a.done + '/' + b.name + '/' + b.done;
      };`,
  } }], `import { run } from 'headers'; export function trace(): string { return run(); }`,
  ['--compile-package', 'headers']);
});

test('CommonJS aliases of Object.prototype.toString distinguish byte inputs', async t => {
  await matchesNode(t, [{ tags: {
    'package.json': JSON.stringify({ name: 'tags', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      var tag = Object.prototype.toString;
      exports.run = function() {
        var data = new Uint8Array(2);
        if (tag.call(data) === '[object ArrayBuffer]') return 'raw';
        return tag.call(data) + '/' + tag.call([3]) + '/' + tag.call('hello');
      };`,
  } }], `import { run } from 'tags'; export function trace(): string { return run(); }`,
  ['--compile-package', 'tags']);
});

test('private package state starts after initialization and is shared across callers', async t => {
  await matchesNode(t, [{ stateful: {
    'package.json': JSON.stringify({ name: 'stateful', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function step(): string; export function read(): string;',
    'index.js': `
      var n = 1, label = 'initial', last;
      function step() {
        n += 2;
        last = label;
        label = 'v' + n;
        return last + ':' + label;
      }
      step();
      exports.step = step;
      exports.read = function() { return label + '/' + n; };`,
  } }], `import { step, read } from 'stateful';
    export function trace(): string { return read() + ':' + step() + ':' + step() + ':' + read(); }`,
  ['--compile-package', 'stateful']);
});

test('instance callbacks shadow prototype methods and are selected before argument evaluation', async t => {
  await matchesNode(t, [{ codec: {
    'package.json': JSON.stringify({ name: 'codec', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Codec(base) { this.base = base; }
      Codec.prototype.onData = function(data) { return this.base + data; };
      Codec.prototype.push = function(n) { return this.onData(n); };
      Codec.prototype.install = function(delta) { this.onData = data => delta - data; };
      function replace(codec, delta) {
        codec.onData = function(data) { return data + delta; };
        return 4;
      }
      exports.run = function() {
        var a = new Codec(10);
        var b = new Codec(20);
        var alias = a;
        var first = a.onData(replace(alias, 30));
        var second = a.onData(replace(alias, 40));
        var before = b.push(5);
        b.install(100);
        return first + '/' + second + '/' + a.push(5) + '/' + before + '/' + b.push(6);
      };`,
  } }], `import { run } from 'codec'; export function trace(): string { return run(); }`,
  ['--compile-package', 'codec']);
});

test('computed CommonJS constructors preserve dispatch, options and callback replacement', async t => {
  await matchesNode(t, [{ workers: {
    'package.json': JSON.stringify({ name: 'workers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'codecs.js': `
      function Encode(options) { this.level = options.level; }
      Encode.prototype.onData = function(data) { return data + 1; };
      Encode.prototype.push = function(n) { return this.onData(n + this.level); };
      function Decode(options) { this.level = options.level; }
      Decode.prototype.onData = function(data) { return data - 1; };
      Decode.prototype.push = function(n) { return this.onData(n - this.level); };
      exports.Encoder = Encode;
      exports.Decoder = Decode;`,
    'index.js': `
      var codecs = require('./codecs');
      function Base() { this.count = 0; }
      function Worker(action) { Base.call(this); this.action = action; }
      Worker.prototype = Object.create(Base.prototype);
      Worker.prototype.constructor = Worker;
      Worker.prototype.run = function() {
        var codec = new codecs[this.action]({level: ++this.count});
        var first = codec.push(4);
        codec.onData = function(data) { return data * 10; };
        return first + '/' + codec.push(4) + '/' + this.count;
      };
      exports.run = function() {
        var a = new Worker('Encoder');
        var b = new Worker('Decoder');
        return a.run() + ':' + b.run() + ':' + a.run();
      };`,
  } }], `import { run } from 'workers'; export function trace(): string { return run(); }`,
  ['--compile-package', 'workers']);
});

test('computed constructors reject unproven names and mutable CommonJS exports', t => {
  for (const [body, reason] of [
    ['return new codecs[key]().read();', /cannot prove that the computed name/u],
    ["return new codecs['missing']().read();", /cannot prove that the computed name/u],
    ["codecs.A = codecs.B; return new codecs['A']().read();", /constructor table may change/u],
  ]) {
    const { write, compile } = workspace(t, [{ choices: {
      'package.json': JSON.stringify({ name: 'choices', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(key: string): string;',
      'codecs.js': `
        function A() {}
        A.prototype.read = function() { return 'a'; };
        function B() {}
        B.prototype.read = function() { return 'b'; };
        exports.A = A;
        exports.B = B;`,
      'index.js': `var codecs = require('./codecs'); exports.run = function(key) { ${body} };`,
    } }]);
    write('entry.ts', "import { run } from 'choices'; export function trace(): string { return run('B'); }");
    const result = compile('--compile-package', 'choices');
    assert.notEqual(result.status, 0, body);
    assert.match(result.stderr, reason);
  }
});

test('installed stream callbacks capture their worker and propagate errors', async t => {
  await matchesNode(t, [{ streams: {
    'package.json': JSON.stringify({ name: 'streams', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Codec() { this.total = 0; }
      Codec.prototype.onData = function(data) { this.total += data[0]; };
      Codec.prototype.send = function(n) { this.onData(new Uint8Array([n])); };
      function Worker() { this.codec = new Codec(); this.log = ''; }
      Worker.prototype.install = function() {
        var self = this;
        this.codec.onData = function(data) {
          if (data[0] === 0) throw new Error('empty');
          self.log += '/' + data[0];
        };
      };
      exports.run = function() {
        var w = new Worker();
        w.codec.send(1);
        w.install();
        w.codec.send(2);
        try { w.codec.send(0); } catch (e) { w.log += '/caught'; }
        w.codec.send(3);
        return w.codec.total + w.log;
      };`,
  } }], `import { run } from 'streams'; export function trace(): string { return run(); }`,
  ['--compile-package', 'streams']);
});

test('event dictionaries reset to fresh empty arrays and retain their array tag', async t => {
  await matchesNode(t, [{ emitter: {
    'package.json': JSON.stringify({ name: 'emitter', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Events() { this.handlers = { data: 0, end: 2 }; }
      Events.prototype.read = function(name) { return this.handlers[name]; };
      Events.prototype.clear = function() { this.handlers = []; };
      Events.prototype.restore = function() { this.handlers = { data: 3, end: 4 }; };
      Events.prototype.snapshot = function() {
        return Array.isArray(this.handlers) + ':' + this.read('data') + ':' + this.read('end');
      };
      exports.run = function() {
        var a = new Events(), b = new Events();
        var first = a.snapshot();
        a.clear();
        var second = a.snapshot() + '/' + b.snapshot();
        a.restore();
        return first + '/' + second + '/' + a.snapshot();
      };`,
  } }], `import { run } from 'emitter'; export function trace(): string { return run(); }`,
  ['--compile-package', 'emitter']);
});

test('array resets reject observable inherited keys, unknown keys and escaping containers', t => {
  for (const read of ["this.handlers['push']", "this.handlers['length']", 'this.handlers[key]', 'this.handlers']) {
    const { write, compile } = workspace(t, [{ reset: {
      'package.json': JSON.stringify({ name: 'reset', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(key: string): string;',
      'index.js': `
        function Events() { this.handlers = { data: 1 }; }
        Events.prototype.clear = function() { this.handlers = []; };
        Events.prototype.get = function(key) { return ${read}; };
        exports.run = function(key) {
          var e = new Events();
          e.clear();
          return typeof e.get(key);
        };`,
    } }]);
    write('entry.ts', "import { run } from 'reset'; export function trace(): string { return run('push'); }");
    const result = compile('--compile-package', 'reset');
    assert.notEqual(result.status, 0, read);
    assert.match(result.stderr, /conflicting types: array \| record/u);
  }
});

test('package dictionaries can store numbers and record references together', async t => {
  await matchesNode(t, [{ fields: {
    'package.json': JSON.stringify({ name: 'fields', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(key: string): string;',
    'index.js': `
      function put(info, key, value) { info[key] = value; }
      function show(value) {
        if (typeof value === 'number') return 'n' + value;
        if (!value) return '-';
        value.size += 2;
        return 'f' + value.size;
      }
      exports.run = function(key) {
        var info = Object.create(null);
        var file = { size: 4 };
        put(info, 'count', 0);
        put(info, 'file', file);
        return show(info[key]) + ':' + file.size;
      };`,
  } }], `import { run } from 'fields';
    export function trace(): string { return run('count') + ',' + run('file') + ',' + run('missing'); }`,
  ['--compile-package', 'fields']);
});

test('listeners sharing a signature can read unnamed arguments in either order', async t => {
  await matchesNode(t, [{ listeners: {
    'package.json': JSON.stringify({ name: 'listeners', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(reverse: boolean): string;',
    'index.js': `
      'use strict';
      function relay(cb, args, self) { return cb.apply(self || null, args || []); }
      exports.run = function(reverse) {
        function send(listener, n) { return listener(n, 'event'); }
        function dispatch(listener, n) { return listener('evt', n); }
        var a = send(function(n, tag) { return tag + n; }, 1);
        var b = send(function() { return arguments[1] + arguments[0] + ':' + arguments.length; }, 2);
        var c = dispatch(function() { return arguments[0] + arguments[1]; }, 3);
        var d = dispatch(function(tag, n) { return tag + n; }, 4);
        var e = send(function() {
          return relay(function(value, name) { return name.toUpperCase() + (value + 1); }, arguments, null);
        }, 5);
        var f = dispatch(function() { return String(arguments.length); }, 6);
        return (reverse ? d + c + b + a : a + b + c + d) + e + f;
      };`,
  } }], `import { run } from 'listeners';
    export function trace(): string { return run(false) + ',' + run(true); }`,
  ['--compile-package', 'listeners']);
});

test('missing listener.call fails before arguments and present listeners share one receiver', async t => {
  await matchesNode(t, [{ listeners: {
    'package.json': JSON.stringify({ name: 'listeners', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Worker() { this.value = 1; this.calls = 0; }
      Worker.prototype.arg = function() { this.calls++; return 3; };
      Worker.prototype.run = function(i) {
        var listeners = [n => n, function(n) { this.value += n; return this.value; }];
        try { return String(listeners[i].call(this, this.arg())); }
        catch (e) { return String(e.name) + ":" + e.message; }
      };
      exports.run = function() {
        var w = new Worker();
        return [w.run(0), w.run(1), w.run(2), String(w.calls), String(w.value)].join("|");
      };`,
  } }], "import { run } from 'listeners'; export function main(): string { return run(); }",
  ['--compile-package', 'listeners']);
});

test('stored package callbacks take their receiver from each call and preserve argument positions', async t => {
  await matchesNode(t, [{ listeners: {
    'package.json': JSON.stringify({ name: 'listeners', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Worker(value) { this.value = value; }
      function fire(callback, worker, arg) {
        return callback.call(worker, arg);
      }
      exports.run = function() {
        var a = new Worker(3);
        var b = new Worker(7);
        var listener = function(n) {
          this.value += n;
          return String(this.value) + ":" + arguments.length;
        };
        return [fire(listener, a, 2), fire(listener, b, 1), String(a.value), String(b.value)].join("|");
      };`,
  } }], "import { run } from 'listeners'; export function main(): string { return run(); }",
  ['--compile-package', 'listeners']);
});

test('literal event methods preserve distinct callback signatures through deferred argument relays', async t => {
  await matchesNode(t, [{ 'channel-events': {
    'package.json': JSON.stringify({ name: 'channel-events', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): Promise<string>;',
    'index.js': `
      function delay(callback, args, self) {
        setImmediate(function() { callback.apply(self || null, args || []); });
      }
      function dispatch(listener) { listener(7); }
      function Channel() { this.prefix = "value"; }
      Channel.prototype.onAtTag1 = function() { return "other"; };
      Channel.prototype.on = function(event, fn) {
        var self = this;
        if (event === "data") {
          fn.call(self, self.prefix, 3);
        } else {
          dispatch(function() { delay(fn, arguments, self); });
        }
        return this;
      };
      exports.run = function() {
        return new Promise(function(resolve) {
          var channel = new Channel();
          var log = channel.onAtTag1();
          channel.on("data", function(name, n) { log += ":" + name + n; })
            .on("error", function(code) { log += ":error" + code; })
            .on("trace", function() { log += ":" + arguments.length + ":" + arguments[0]; })
            .on("end", function() { resolve(log + ":end"); });
          queueMicrotask(function() { log += ":micro"; });
        });
      };`,
  } }], "import { run } from 'channel-events'; export async function main(): Promise<string> { return await run(); }", ['--compile-package', 'channel-events']);
});

test('literal event methods keep runtime tests for reassigned and dynamic keys', async t => {
  await matchesNode(t, [{ channels: {
    'package.json': JSON.stringify({ name: 'channels', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(event: string): string;',
    'index.js': `
      function Channel() {}
      Channel.prototype.changed = function(event) {
        event = "error";
        if (event === "data") return "bad";
        return event;
      };
      Channel.prototype.choose = function(event) {
        if (event === "data") return "value";
        return event;
      };
      exports.run = function(key) {
        var c = new Channel();
        return [c.changed("data"), c.changed("end"), c.choose("data"), c.choose("end"), c.choose(key)].join(":");
      };`,
  } }], "import { run } from 'channels'; export function main(): string { return run('unknown'); }", ['--compile-package', 'channels']);
});

test('deferred listeners forward arguments after the current microtasks', async t => {
  await matchesNode(t, [{ 'deferred-listeners': {
    'package.json': JSON.stringify({ name: 'deferred-listeners', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(n: number): Promise<string>;',
    'index.js': `
      function dispatch(listener, n) { listener(n); }
      function delay(callback, args) {
        setImmediate(function() { callback.apply(null, args); });
      }
      exports.run = function(n) {
        return new Promise(function(resolve) {
          var log = 'start';
          dispatch(function() {
            delay(function(value) { resolve(log + ':' + value); }, arguments);
          }, n);
          queueMicrotask(function() { log += ':micro'; });
          log += ':sync';
        });
      };`,
  } }], `import { run } from 'deferred-listeners';
    export async function trace(): Promise<string> { return await run(7); }`,
  ['--compile-package', 'deferred-listeners']);
});

test('apply relays preserve the receiver and dispatch overrides', async t => {
  await matchesNode(t, [{ relay: {
    'package.json': JSON.stringify({ name: 'relay', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': `
      function Base() { this.n = 2; }
      Base.prototype.step = function() { this.n++; return this.n; };
      function Child() { Base.call(this); }
      Child.prototype = Object.create(Base.prototype);
      Child.prototype.step = function() { this.n += 4; return this.n; };
      function invoke(callback, args, self) { return callback.apply(self || null, args || []); }
      function runStep(obj) { return invoke(obj.step, [], obj); }
      function maybe(obj) {
        try { return String(invoke(obj.step, [], obj)); }
        catch (e) { return (e instanceof TypeError) + ':' + e.message; }
      }
      exports.run = function() {
        var a = new Base(), b = new Child();
        return runStep(a) + ':' + runStep(b) + ':' + a.n + ':' + b.n
          + ':' + maybe(a) + ':' + maybe(null) + ':' + maybe(undefined);
      };`,
  } }], `import { run } from 'relay'; export function trace(): string { return run(); }`,
  ['--compile-package', 'relay']);
});

test('fixed arguments positions preserve parameter types and omitted values', async t => {
  await matchesNode(t, [{ positions: {
    'package.json': JSON.stringify({ name: 'positions', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function read(a: string, b?: number): string;',
    'index.js': `
      'use strict';
      function read(a, b) {
        var first = arguments[0];
        var second = arguments[1];
        return first.toUpperCase() + ':' + second + ':' + arguments.length;
      }
      exports.read = read;`,
  } }], `import { read } from 'positions';
    export function trace(): string { return [read('a'), read('b', undefined), read('c', 0)].join(','); }`,
  ['--compile-package', 'positions']);
});

test('listener argument forwarding rejects mutation and observable arguments identity', t => {
  for (const body of [
    'args[0] = 7; return args[0];',
    'return Array.isArray(args) ? 1 : 0;',
    'return args === other ? 1 : 0;',
  ]) {
    const { write, compile } = workspace(t, [{ inspectargs: {
      'package.json': JSON.stringify({ name: 'inspectargs', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function run(): number;',
      'index.js': `
        function inspect(args, other) { ${body} }
        function dispatch(listener) { return listener(2); }
        exports.run = function() {
          return dispatch(function() { return inspect(arguments, arguments); });
        };`,
    } }]);
    write('entry.ts', "import { run } from 'inspectargs'; export function trace(): number { return run(); }");
    const result = compile('--compile-package', 'inspectargs');
    assert.notEqual(result.status, 0, body);
    assert.match(result.stderr, /`arguments` is unsupported|cannot infer the type of parameter (args|other): no evidence/u);
  }
});

test('fixed arguments reads reject unsafe parameter substitutions', t => {
  for (const body of [
    'a = 7; return arguments[0];',
    'arguments[0] = 7; return a;',
    '{ let a = 7; return arguments[0]; }',
  ]) {
    const { write, compile } = workspace(t, [{ unsafe: {
      'package.json': JSON.stringify({ name: 'unsafe', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': 'export function read(a: number): number;',
      'index.js': `'use strict'; function read(a) { ${body} } exports.read = read;`,
    } }]);
    write('entry.ts', "import { read } from 'unsafe'; export function run(): number { return read(2); }");
    const result = compile('--compile-package', 'unsafe');
    assert.notEqual(result.status, 0, body);
    assert.match(result.stderr, /arguments|unsupported|cannot infer/u);
  }
});

test('arguments.length survives package overloads and explicit undefined', async t => {
  await matchesNode(t, [{ arities: {
    'package.json': JSON.stringify({ name: 'arities', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function size(a?: number): number; export class Box { read(): number; read(x: number): number; }',
    'index.js': `
      function size(a) { return arguments.length; }
      function Box() {}
      Box.prototype.read = function (x) { return arguments.length; };
      exports.Box = Box;
      exports.size = size;
    `,
  } }], `
    import { size, Box } from 'arities';
    export function trace(): string {
      const b = new Box();
      return [size(), size(undefined), size(4), b.read(), b.read(3)].join(',');
    }
  `, ['--compile-package', 'arities']);
});

test('zero-parameter constructor arguments.length cannot silently discard extra arguments', t => {
  const { write, compile } = workspace(t, [{ noargs: {
    'package.json': JSON.stringify({ name: 'noargs', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): number;',
    'index.js': [
      'function Check() { this.count = arguments.length; }',
      'function run() { return new Check(1).count; }',
      'exports.run = run;',
    ].join('\n'),
  } }]);
  write('entry.ts', "import { run } from 'noargs'; export function read(): number { return run(); }");
  const result = compile('--compile-package', 'noargs');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /arguments|unsupported|cannot infer/u);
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

// Compile the installed package from source and compare both successful parses and a malformed document.
test('xmldom DOMParser parses and serializes OOXML parts like Node', async t => {
  const source = readFileSync(join(fixtures, '..', 'xmldom-parts', 'entry.ts'), 'utf8');
  await matchesNode(t, [{ installed: '@xmldom/xmldom' }], source, ['--compile-package', '@xmldom/xmldom']);
});

// A program typing xmldom's trees with lib.dom's interfaces (`Element`, `Document`, `Node`,
// `ParentNode`, `ChildNode`, `NodeListOf`, `Attr`), as code written for browsers and Node alike
// does: the types name the compiled xmldom classes.
const LIB_DOM_PROGRAM = `
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

type XmlDocument = Document;
type XmlElement = Element;
type XmlNode = Node;
type XmldomNode = Parameters<InstanceType<typeof XMLSerializer>['serializeToString']>[0];

const crlfDeclarations = new WeakSet<XmlNode>();

const normalizeXmlLineEndings = (text: string): string => text.replace(/\\r\\n?/g, '\\n');

function parseXml(xml: string, label = 'OOXML', warningsAsErrors = false, onWarning?: (message: string) => void): XmlDocument {
  let parseError = '';
  let parsed: XmlDocument;
  try {
    parsed = new DOMParser({
      locator: false,
      normalizeLineEndings: normalizeXmlLineEndings,
      onError: (level, message) => {
        if (level === 'warning') onWarning?.(message);
        if (level !== 'warning' || warningsAsErrors) parseError = message;
      },
    }).parseFromString(xml, 'application/xml') as unknown as XmlDocument;
  } catch (error) {
    throw new Error(\`Invalid \${label} XML: \${error instanceof Error ? error.message : String(error)}\`, { cause: error });
  }
  if (parseError || !parsed.documentElement) throw new Error(\`Invalid \${label} XML: \${parseError || 'missing root element'}\`);
  if (/^<\\?xml[^>]*\\?>\\r\\n/.test(xml)) crlfDeclarations.add(parsed);
  return parsed;
}

function buildXml(node: XmlNode): string {
  const xml = new XMLSerializer().serializeToString(node as unknown as XmldomNode);
  return crlfDeclarations.has(node) ? xml.replace(/^(<\\?xml[^>]*\\?>)\\n/, '$1\\r\\n') : xml;
}

const isElement = (node: Node): node is XmlElement => node.nodeType === 1;
function elements(parent: ParentNode): XmlElement[] {
  const result: XmlElement[] = [];
  const nodes = parent.childNodes;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node && isElement(node)) result.push(node);
  }
  return result;
}
const size = (nodes: NodeListOf<ChildNode> | null): number => nodes ? nodes.length : -1;
const textContent = (element: XmlElement): string => element.textContent ?? '';
function named(element: XmlElement | null | undefined, local: string, ns: string, lenient = true): boolean {
  if (!element || element.localName !== local) return false;
  return element.namespaceURI === ns || (lenient && !element.namespaceURI);
}
function first(parent: ParentNode | null | undefined, local: string, ns: string): XmlElement | undefined {
  if (!parent) return undefined;
  const nodes = parent.childNodes;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node && isElement(node) && named(node, local, ns)) return node;
  }
  return undefined;
}
function attr(element: XmlElement | null | undefined, local: string, ns: string, prefix: string): string | undefined {
  return element?.getAttributeNS(ns, local) ?? element?.getAttribute(\`\${prefix}:\${local}\`) ?? undefined;
}
function forEachDescendantNS(root: ParentNode, matches: (element: XmlElement) => boolean, visit: (element: XmlElement) => void): void {
  let node: Node | null = root.firstChild;
  while (node) {
    if (node.nodeType === 1 && matches(node as XmlElement)) visit(node as XmlElement);
    if (node.firstChild) node = node.firstChild;
    else {
      while (node && node !== (root as Node) && !node.nextSibling) node = node.parentNode;
      node = node && node !== (root as Node) ? node.nextSibling : null;
    }
  }
}

const PART = '<?xml version="1.0" encoding="UTF-8"?>\\r\\n<w:document xmlns:w="urn:w" xmlns:r="urn:r">'
  + '<w:body><w:p r:id="rId1" w:val="a &amp; b">Hello <w:r>wide</w:r> world</w:p><w:p/><x>plain</x></w:body></w:document>';

export function main(): string {
  const doc = parseXml(PART);
  const root = doc.documentElement;
  const body = first(root, 'body', 'urn:w');
  const out: string[] = [String(root.tagName), String(body?.nodeName), String(size(body?.childNodes ?? null))];
  for (const el of elements(body!)) {
    out.push([el.localName, String(el.prefix), String(named(el, 'p', 'urn:w')), String(attr(el, 'id', 'urn:r', 'r')),
      String(el.getAttribute('w:val')), textContent(el), String(el.attributes.length)].join(':'));
  }
  forEachDescendantNS(doc, element => element.localName === 'r', element => out.push('found ' + element.tagName));
  const added = doc.createElementNS('urn:w', 'w:tab');
  added.setAttribute('w:pos', '720');
  body!.appendChild(added);
  out.push(JSON.stringify(buildXml(doc)));
  out.push(JSON.stringify(buildXml(added)));
  return out.join('\\n');
}

export function malformed(): string {
  const out: string[] = [];
  for (const text of ['<a>x\\r\\ny</a>', '<a></b>', '<a x="1" x="2"/>', '', '<a>&nbsp;</a>', '<a x=1/>', '<?xml version="1.0"?><a/><b/>']) {
    let warnings = '';
    try {
      const xml = buildXml(parseXml(text, 'DOCX', false, message => { warnings += 'warning: ' + message; }));
      out.push(warnings + xml);
    } catch (error) {
      out.push(error instanceof Error ? error.message : 'not an Error');
    }
  }
  return out.join('\\n');
}
`;

test('lib.dom types name the compiled xmldom classes and match Node', async t => {
  await matchesNode(t, [{ installed: '@xmldom/xmldom' }], LIB_DOM_PROGRAM, ['--compile-package', '@xmldom/xmldom']);
});

// Only xmldom's objects have lib.dom's node types: another value cast to one, a DOM member
// xmldom lacks, and lib.dom node types without xmldom compiled from source fail at conversion.
test('lib.dom node types fail closed for values xmldom did not make', t => {
  const { write, compile } = workspace(t, [{ installed: '@xmldom/xmldom' }]);
  const failure = (source, flags) => {
    write('entry.ts', source);
    const result = compile(...flags);
    assert.notEqual(result.status, 0, result.stdout);
    return result.stderr;
  };
  const xmldom = ['--compile-package', '@xmldom/xmldom'];
  assert.match(failure(`
import { DOMParser } from '@xmldom/xmldom';
class Fake { localName = 'fake'; }
function root(text: string): Element {
  return text ? new DOMParser().parseFromString(text, 'text/xml').documentElement! as unknown as Element : new Fake() as unknown as Element;
}
export function main(): string { return String(root('<a/>').localName); }
`, xmldom), /entry\.ts:5:\d+: a cast through unknown to another type is unsupported: JavaScript would keep the Fake value/u);
  assert.match(failure(`
import { DOMParser } from '@xmldom/xmldom';
function first(element: Element): string { return String(element.querySelector('b')?.localName); }
export function main(): string { return first(new DOMParser().parseFromString('<a><b/></a>', 'text/xml').documentElement as unknown as Element); }
`, xmldom), /entry\.ts:3:\d+: TS2339: Property 'querySelector' does not exist on type 'Element'\. \(lib\.dom's node types name the @xmldom\/xmldom classes compiled from source/u);
  assert.match(failure(`
function name(element: Element): string { return element.localName; }
export function main(): string { return typeof name; }
`, []), /unsupported parameter type: Element \(lib\.dom's Element: Node\.js has no DOM, so its objects are those of @xmldom\/xmldom, which needs --compile-package @xmldom\/xmldom\)/u);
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

test('symbol sentinel unions in JS package callbacks infer and match JavaScript', async t => {
  await matchesNode(t, [{ sentinel: {
    'package.json': JSON.stringify({ name: 'sentinel', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export declare function scan(items: string[], target: string): number;\n',
    'index.js': [
      "'use strict';",
      "function walk(items, callbacks) {",
      "\tfor (var i = 0; i < items.length; i++) {",
      "\t\tvar res = callbacks.enter(items[i], i);",
      "\t\tif (res === walk.STOP) return i;",
      "\t}",
      "\treturn -1;",
      "}",
      "walk.STOP = Symbol('walk.STOP');",
      "function scan(items, target) {",
      "\treturn walk(items, {",
      "\t\tenter: function (item) { return item === target ? walk.STOP : true; },",
      "\t});",
      "}",
      "exports.scan = scan;",
    ].join('\n'),
  } }], `
import { scan } from 'sentinel';
export function main(): string {
  return String(scan(['a', 'b', 'c'], 'b')) + ',' + String(scan(['a', 'b'], 'z'));
}
`, ['--compile-package', 'sentinel']);
});

test('JS package initialization evaluates deterministic Date constants and rejects non-deterministic Date calls', async t => {
  await matchesNode(t, [{ calendar: {
    'package.json': JSON.stringify({ name: 'calendar', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export declare const EPOCH_MS: number;
      export declare const PARSED_MS: number;
      export declare const ISO_LABEL: string;
      export declare const UTC_LABEL: string;
      export declare function summary(offsetMs: number): string;
    `,
    'index.js': `
      'use strict';
      var base = new Date(Date.UTC(2024, 2, 10, 7, 30, 0, 0));
      var shifted = new Date(base);
      shifted.setUTCDate(shifted.getUTCDate() + 1);
      var parsed = new Date('2024-03-10T07:30:00Z');
      var EPOCH_MS = base.getTime();
      var PARSED_MS = Date.parse('2024-03-10');
      var ISO_LABEL = shifted.toISOString();
      var UTC_LABEL = base.toUTCString();
      var IS_DATE = base instanceof Date && parsed.getTime() === EPOCH_MS;
      exports.EPOCH_MS = EPOCH_MS;
      exports.PARSED_MS = PARSED_MS;
      exports.ISO_LABEL = ISO_LABEL;
      exports.UTC_LABEL = UTC_LABEL;
      exports.summary = function (offsetMs) {
        return String(EPOCH_MS + offsetMs) + '|' + String(PARSED_MS) + '|' + ISO_LABEL + '|' + UTC_LABEL + '|' + String(IS_DATE);
      };
    `,
  } }], `
    import { EPOCH_MS, PARSED_MS, ISO_LABEL, UTC_LABEL, summary } from 'calendar';
    export function main(): string {
      return [String(EPOCH_MS), String(PARSED_MS), ISO_LABEL, UTC_LABEL, summary(500)].join('::');
    }
  `, ['--compile-package', 'calendar']);

  for (const [label, body, dts] of [
    ['Date.now', 'exports.stamp = Date.now();', 'export declare const stamp: number;\n'],
    ['new Date()', 'exports.stamp = new Date().getTime();', 'export declare const stamp: number;\n'],
    ['local Date.parse', "exports.stamp = Date.parse('2024-03-10T02:30');", 'export declare const stamp: number;\n'],
    ['local getter', 'exports.stamp = new Date(0).getHours();', 'export declare const stamp: number;\n'],
    ['raw Date export', 'exports.stamp = new Date(0);', 'export declare const stamp: Date;\n'],
  ]) {
    const project = workspace(t, [{ 'bad-date': {
      'package.json': JSON.stringify({ name: 'bad-date', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
      'index.d.ts': dts,
      'index.js': `'use strict';\n${body}\n`,
    } }]);
    project.write('entry.ts', "import { stamp } from 'bad-date';\nexport function main(): string { return String(stamp); }\n");
    const result = project.compile('--compile-package', 'bad-date');
    assert.notEqual(result.status, 0, `${label} should fail closed at compile time`);
  }
});

// xmldom's DOMParser: `options.onError || options.errorHandler`, where no caller passes the
// deprecated `errorHandler`, so that option field only ever holds `undefined` and the fallback
// keeps the optional handler as it is. LiveNodeList's getter-only `length` overrides the
// NodeList data property: in strict code an assignment through the subclass throws.
test('fallbacks to unset option fields and getter-only accessor overrides match JavaScript', async t => {
  await matchesNode(t, [{ parsing: {
    'package.json': JSON.stringify({ name: 'parsing', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': [
      'export declare class Parser {',
      '\tconstructor(options?: { onError?: (message: string) => void; strictLists?: boolean });',
      '\tparse(text: string): number;',
      '}',
      'export declare function lists(): string;',
    ].join('\n'),
    'index.js': [
      "'use strict';",
      'function Parser(options) {',
      '\toptions = options || {};',
      '\tthis.onError = options.onError || options.errorHandler;',
      '\tthis.strictLists = !!options.strictLists;',
      '}',
      'Parser.prototype.parse = function (text) {',
      "\tif (text.indexOf('<') !== 0 && this.onError) this.onError('not markup: ' + text);",
      '\treturn text.length;',
      '};',
      'function List() {}',
      'List.prototype = { length: 0, size: function () { return this.length; } };',
      'function Live(source) { this.source = source; }',
      'Live.prototype = Object.create(List.prototype);',
      "Object.defineProperty(Live.prototype, 'length', { get: function () { return this.source.length * 2; } });",
      'function lists() {',
      '\tvar plain = new List();',
      '\tplain.length = 3;',
      "\tvar live = new Live('abc');",
      "\tvar out = plain.size() + ',' + live.size();",
      "\ttry { live.length = 1; out += ',set'; } catch (error) { out += ',' + (error instanceof TypeError); }",
      "\treturn out + ',' + live.length;",
      '}',
      'exports.Parser = Parser;',
      'exports.lists = lists;',
    ].join('\n'),
  } }], [
    "import { Parser, lists } from 'parsing';",
    'export function main(): string {',
    '\tconst seen: string[] = [];',
    '\tconst quiet = new Parser();',
    '\tconst loud = new Parser({ onError: message => { seen.push(message); } });',
    "\treturn quiet.parse('x') + ',' + loud.parse('y') + ',' + loud.parse('<a/>') + ',' + seen.join(';') + ',' + lists();",
    '}',
  ].join('\n') + '\n', ['--compile-package', 'parsing']);
});

test('a package requires JSON files', t => matchesNode(t, [{ kit: {
  'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': 'export function f(n: number): string; export function info(): string;',
  'index.js': `var data = require('./data.json');
    var table = require('./table');
    exports.f = function f(n) { return String(data.base + n + table.names.length); };
    exports.info = function info() { return data.label + '/' + data.list.join('-') + table.names[1]; };`,
  'data.json': '{"base": 10, "label": "lbl", "list": [1, 2, 3]}',
  'table/index.json': '{"names": ["a", "b"]}',
} }], `import { f, info } from 'kit';
export function main(): string { return f(3) + ':' + info(); }`, ['--compile-package', 'kit']));

// ES modules of a package are read as the CommonJS modules they behave as (src/js-esm.mjs).
const esmKit = (files, types, manifest = {}) => ({ kit: {
  'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', type: 'module', main: 'index.js', types: 'index.d.ts', ...manifest }),
  'index.d.ts': types, ...files,
} });

test('an ES module package loads its modules in import order', t => matchesNode(t, [esmKit({
  'index.js': `export { words } from './words.js';
import { log } from './log.js';
import twice, { K, scale } from './math.js';
log.push('index');
import './later.js';
import * as math from './math.js';
export const limit = K * 2;
export default function run(n) { return log.join(' ') + ' ' + twice(n) + ' ' + scale(n) + ' ' + math.K + ' ' + limit; }
let count = 0;
export function next() { count++; return count; }`,
  'log.js': 'export const log = [];',
  'words.js': `import { log } from './log.js';
log.push('words');
export function words() { return 'w'; }`,
  'math.js': `import { log } from './log.js';
log.push('math');
export const K = 3;
export const scale = (n) => n * K;
export default function twice(n) { return n * 2; }`,
  'later.js': `import { log } from './log.js';
log.push('later');`,
}, `declare function run(n: number): string;
export default run;
export declare const limit: number;
export declare function words(): string;
export declare function next(): number;`)], `import run, { limit, next, words } from 'kit';
export function main(): string { return run(2) + ' ' + run(3) + ' ' + next() + next() + limit + words(); }`, ['--compile-package', 'kit']));

test('an ES module package imports a CommonJS module, star exports and an .mjs entry', t => matchesNode(t, [{
  kit: {
    'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', exports: { '.': { types: './index.d.mts', import: './index.mjs' } } }),
    'index.d.mts': 'export declare function a(n: number): number; export declare function b(n: number): number; export declare function c(n: number): number;',
    'index.mjs': `export * from './a.mjs';
export { b, default as c } from './b.mjs';`,
    'a.mjs': `import add from './add.cjs';
export function a(n) { return add(n); }`,
    'b.mjs': 'export function b(n) { return n + 2; }\nexport default function (n) { return n + 3; }',
    'add.cjs': 'module.exports = function add(n) { return n + 9; };',
  },
}], `import { a, b, c } from 'kit';
export function main(): string { return [a(1), b(1), c(1)].join(); }`, ['--compile-package', 'kit']));

test('an ES module exports its final bindings and any default value', t => matchesNode(t, [esmKit({
  'index.js': `import text, { x, f } from './text.js';
import table from './table.js';
import count from './count.js';
export function show(n) { return text + x + f() + table.a + table.b.length + count + n; }`,
  'text.js': "export let x = 'a';\nexport default x + 'b';\nx = 'c';\nexport function f() { return 'first'; }\nf = function () { return 'second'; };",
  'table.js': 'export default { a: 1, b: [1, 2] };',
  'count.js': 'export default 42;',
}, 'export declare function show(n: number): string;')], `import { show } from 'kit';
export function main(): string { return show(3); }`, ['--compile-package', 'kit']));

test('ES modules that a require() cannot reproduce fail closed', async t => {
  const cases = [
    ['a reassigned export', { 'index.js': 'export let v = 1;\nexport function f(n) { v = n; return v; }' }, /exported binding v is reassigned by a function/u],
    ['a default export of a variable changed later', { 'index.js': "import d from './d.js';\nexport function f(n) { return d; }",
      'd.js': 'let x = 1;\nexport default x;\nx = 10;' }, /keeps the value x had before/u],
    ['an import cycle', { 'index.js': "import { g } from './g.js';\nexport function f(n) { return g(n); }",
      'g.js': "import { f } from './index.js';\nexport function g(n) { return n; }" }, /import cycle through an ES module/u],
    ['this at the top level', { 'index.js': 'export function f(n) { return n; }\nconst self = this;' }, /`this` is undefined at the top level/u],
    ['require in an ES module', { 'index.js': "const x = require('./x.js');\nexport function f(n) { return n; }" }, /require is not defined in an ES module/u],
    ['a named import of a CommonJS module', { 'index.js': "import { g } from './g.cjs';\nexport function f(n) { return g(n); }",
      'g.cjs': 'exports.g = function (n) { return n; };' }, /named import of the CommonJS module/u],
    ['top-level await', { 'index.js': 'await 0;\nexport function f(n) { return n; }' }, /top-level await is unsupported/u],
    ['an assigned import', { 'index.js': "import { K } from './k.js';\nexport function f(n) { K = n; return K; }",
      'k.js': 'export const K = 1;' }, /assignment to the import K/u],
  ];
  for (const [label, files, expected] of cases) {
    await t.test(label, child => {
      const { write, compile } = workspace(child, [esmKit(files, 'export declare function f(n: number): number;')]);
      write('entry.ts', "import { f } from 'kit';\nexport function main(): number { return f(1); }");
      const result = compile('--compile-package', 'kit');
      assert.notEqual(result.status, 0, 'expected a conversion error');
      assert.match(result.stderr, expected);
    });
  }
});

test('a package keeps an environment variable it read while loading in a constant', t => matchesNode(t, [{ kit: {
  'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': 'export function f(n: number): string;',
  'index.js': "const mode = process.env.TSR_TEST_UNSET_MODE; exports.f = function f(n) { return n + ':' + (mode === 'production'); };",
} }], `import { f } from 'kit';
export function main(): string { return f(1); }`, ['--compile-package', 'kit']));

// Classes of a package are read as constructor functions (src/js-classes.mjs).
const classKit = (source, types, extra = {}) => ({ kit: {
  'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', main: 'index.js', types: 'index.d.ts', ...extra }),
  'index.d.ts': types, 'index.js': source,
} });

test('class declarations in a package keep their fields, accessors, statics and inheritance', t => matchesNode(t, [classKit(`class A {
  count = 0;
  static made = 0;
  constructor(x) {
    this.x = x;
    A.made++;
  }
  get() { this.count++; return this.x + this.count; }
  get twice() { return this.x * 2; }
  set twice(v) { this.x = v / 2; }
  static make(n) { return new A(n); }
}
class B extends A {
  y = 2;
  constructor(x) {
    super(x);
    this.y = this.y + x;
  }
  get() { return this.x + this.y; }
}
class C extends B {}
exports.f = function f(n) {
  const a = A.make(n); const b = new B(n); const c = new C(n + 1);
  a.twice = 10;
  return [a.get(), a.twice, b.get(), c.get(), A.made, c instanceof A, b instanceof C].join();
};
`, 'export function f(n: number): string;')], `import { f } from 'kit';
export function main(): string { return f(1) + ' ' + f(4); }`, ['--compile-package', 'kit']));

test('exported classes of an ES module package', t => matchesNode(t, [classKit(`export class Counter {
  constructor(start) { this.value = start; }
  bump() { return ++this.value; }
  static zero() { return new Counter(0); }
}
export default class Box {
  static label = 'box';
  constructor(v) { this.v = v; }
  show() { return '[' + this.v + ']'; }
}
`, `export declare class Counter { constructor(start: number); value: number; bump(): number; static zero(): Counter; }
declare class Box { static label: string; v: string; constructor(v: string); show(): string; }
export default Box;`, { type: 'module' })], `import Box, { Counter } from 'kit';
export function main(): string {
  const counter = new Counter(5);
  counter.bump();
  const box = new Box('a');
  return counter.bump() + ':' + counter.value + ':' + Counter.zero().value + box.show() + Box.label;
}`, ['--compile-package', 'kit']));

test('classes a constructor function cannot reproduce fail closed', async t => {
  const cases = [
    ['a call without new', 'class A {}\nexports.f = function f(n) { A(); return n; };', /calling the class A without new/u],
    ['super.method', 'class A { m() { return 1; } }\nclass B extends A { m() { return super.m() + 1; } }\nexports.f = function f(n) { return new B().m(); };',
      /super\.member is unsupported/u],
    ['a static read through a subclass', 'class A { static s() { return 1; } }\nclass B extends A {}\nexports.f = function f(n) { return B.s(); };',
      /static member through the subclass B/u],
    ['a field with the name of an accessor', 'class A { set x(v) { this.y = v; } }\nclass B extends A { x = 1; }\nexports.f = function f(n) { return new B().x; };',
      /class field x .* has the name of an accessor/u],
    ['for...in', 'class A { m() {} }\nexports.f = function f(n) { var s = 0; for (var k in new A()) s++; return s; };', /for\.\.\.in in .* is unsupported in a package with classes/u],
    ['use before the declaration', 'var a = new A();\nclass A {}\nexports.f = function f(n) { return n; };', /class A is used before its declaration/u],
    ['extending a built-in', 'class E extends Map {}\nexports.f = function f(n) { return n; };', /extending Map, which is not a constructor of the package/u],
    ['other arguments of an error', 'class E extends Error { constructor(m, o) { super(m, o); } }\nexports.f = function f(n) { return n; };',
      /super\(\) of Error takes a message and an options object/u],
    ['a private member', 'class A { #x = 1; get() { return this.#x; } }\nexports.f = function f(n) { return new A().get(); };',
      /computed and private class members are unsupported/u],
    ['a field initializer reading a name the constructor declares', 'var limit = 5;\nclass A { v = limit; constructor() { this.w = 1; var limit = 3; this.w = limit; } }\nexports.f = function f(n) { return new A().v; };',
      /a name the constructor declares/u],
    ['an export the module changes later', 'var x = 1;\nexports.a = x;\nx = 10;\nexports.f = function f(n) { return n; };', /keeps the value x had before/u],
    ['a generator method', 'class A { *m() { yield 1; } }\nexports.f = function f(n) { return n; };', /generator, accessor and decorated class members/u],
  ];
  for (const [label, source, expected] of cases) {
    await t.test(label, child => {
      const { write, compile } = workspace(child, [classKit(source, 'export declare function f(n: number): number;')]);
      write('entry.ts', "import { f } from 'kit';\nexport function main(): number { return f(1); }");
      const result = compile('--compile-package', 'kit');
      assert.notEqual(result.status, 0, 'expected a conversion error');
      assert.match(result.stderr, expected);
    });
  }
});

// Parameter defaults, object patterns and inline exported functions of a package.
test('parameter defaults in a package apply when the argument is undefined', t => matchesNode(t, [classKit(`var count = 0;
function next() { count++; return count; }
function g(a, b = 3) { return a + ':' + b; }
function h(a = next()) { return a; }
class A { constructor(x = 2) { this.x = x; } get(y = this.x + 1) { return this.x * 10 + y; } }
exports.g = g;
exports.f = function f(n) {
  return [g(n), g(n, undefined), g(n, 1), h(), h(10), h(), new A().get(), new A(n).get(7),
    new A(undefined).get(undefined)].join();
};
`, 'export function f(n: number): string; export function g(a: number, b?: number): string;')], `import { f, g } from 'kit';
export function main(): string { const u: number | undefined = undefined; return f(1) + ' ' + g(1, u) + g(2, 5) + g(3); }`,
['--compile-package', 'kit']));

test('object patterns and inline exported functions in a package', t => matchesNode(t, [{ kit: {
  'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': `export declare function a(o: { a: number; b?: number }): number;
export declare function b(o: { a: number; b?: string }, c: number): string;
export declare function c(n: number): string;
export declare function d(n: number): string;`,
  'index.js': `const { twice, K } = require('./u');
function mk() { return { p: { q: 'x', r: 2 }, s: 3 }; }
class P { constructor({ x, y = 1 }) { this.x = x; this.y = y; } sum({ z } = { z: 3 }) { return this.x + this.y + z; } }
module.exports = {
  a(o) { var { a, b = 2 } = o; return twice(a) + b + K; },
  b({ a, b = 'z' }, c) { return a + b + c; },
  c: function (n) { const { p: { q, r }, s: t } = mk(); return [{ v: n }].map(({ v }) => v + 1).join() + q + r + t; },
  d: (n) => { var p = new P({ x: n }); return p.sum() + ',' + p.sum({ z: 1 }); },
};`,
  'u.js': 'exports.twice = function twice(n) { return n * 2; };\nexports.K = 5;',
} }], `import { a, b, c, d } from 'kit';
export function main(): string { return [a({ a: 1 }), a({ a: 3, b: 4 }), b({ a: 1 }, 2), b({ a: 1, b: 'q' }, 3), c(1), d(1)].join(' '); }`,
['--compile-package', 'kit']));

test('destructuring a value that may be undefined fails closed', t => {
  const { write, compile } = workspace(t, [classKit('function g({ a }) { return a; }\nexports.f = function f(o) { try { return g(o); } catch (e) { return String(e.message); } };',
    'export declare function f(o?: { a: string }): string;')]);
  write('entry.ts', "import { f } from 'kit';\nexport function main(): string { return f({ a: 'x' }) + f(); }");
  const result = compile('--compile-package', 'kit');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /destructuring a value that may be undefined or null is unsupported/u);
});

test('array patterns, and functions exported as constants, in a package', t => matchesNode(t, [{ kit: {
  'package.json': JSON.stringify({ name: 'kit', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': `export declare function pair(list: number[]): string;
export declare function swap(): string;
export declare function first(entry: string[]): string;
export declare function nested(rows: number[][]): string;
export declare const shout: (text: string) => string;`,
  'index.js': `function pair(list) { const [a, b = 7] = list; return a + ':' + b; }
function swap() { var x = 1, y = 2; var [p, , q = 9] = [y, 0]; return p + ',' + q + ',' + x; }
function first([k, v]) { return k + '=' + v; }
function nested(rows) { let [a, ...rest] = rows; return a.length + '/' + rest.length + '/' + rest.map(([b = 0]) => b).join(); }
exports.pair = pair;
exports.swap = swap;
exports.first = first;
exports.nested = nested;
exports.shout = (text) => text.toUpperCase() + '!';`,
} }], `import { pair, swap, first, nested, shout } from 'kit';
export function main(): string {
  return [pair([1, 2]), pair([3]), swap(), first(['n', 'v']), nested([[1], [2], [3]]), shout('hi')].join(' ');
}`, ['--compile-package', 'kit']));

test('a function exported as the default of an ES module package', t => matchesNode(t, [{ esm: {
  'package.json': JSON.stringify({ name: 'esm', version: '1.0.0', type: 'module', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': 'declare const shout: (text: string) => string;\nexport default shout;',
  'index.js': "const shout = (text) => text.toUpperCase() + '!';\nexport default shout;",
} }], `import shout from 'esm';
export function main(): string { return shout('hi'); }`, ['--compile-package', 'esm']));

test('an array pattern of a string fails closed', t => {
  const { write, compile } = workspace(t, [classKit('exports.f = function f(s) { const [a] = s; return a; };',
    'export declare function f(s: string): string;')]);
  write('entry.ts', "import { f } from 'kit';\nexport function main(): string { return f('ab'); }");
  const result = compile('--compile-package', 'kit');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /an array pattern of a value not proved to be an array is unsupported/u);
});

test('classes of a package extending Error match JavaScript', t => matchesNode(t, [classKit(`
class ParseError extends Error {
  constructor(message, line) { super(message); this.name = 'ParseError'; this.line = line; }
}
class Base extends Error {}
class Coded extends Base {
  constructor(code) { super('code ' + code); this.code = code; }
}
exports.ParseError = ParseError;
exports.parse = function parse(s) { if (s === '') throw new ParseError('empty input', 3); return s.length; };
exports.run = function run(n) {
  try { if (n === 0) throw new Base(); if (n === 1) throw new Coded(7); throw new Base('plain'); }
  catch (e) { return e.name + '|' + e.message + '|' + String(e) + '|' + (e instanceof Error) + '|' + (e instanceof Base) + (e instanceof Coded); }
};`, `export declare class ParseError extends Error { constructor(message: string, line: number); line: number; }
export declare function parse(s: string): number;
export declare function run(n: number): string;`)], `import { parse, ParseError, run } from 'kit';
export function main(): string {
  let out = run(0) + run(1) + run(2) + parse('abc');
  try { parse(''); } catch (e) { if (e instanceof ParseError) out += e.name + e.message + e.line + String(e instanceof Error); }
  return out;
}`, ['--compile-package', 'kit']));

// `const f = x => ..` and `module.exports = { f, g }`, typed by the `index.d.ts` beside the
// entry that no package.json field names.
test('arrow functions bound to constants and shorthand exports take declaration evidence', async t => {
  await matchesNode(t, [{ shorthand: {
    'package.json': JSON.stringify({ name: 'shorthand', main: 'index.js' }),
    'index.d.ts': `
      export declare function double(n: number): number;
      export declare function make(k?: number): number;
      export declare function label(s: string): string;
      export declare function countdown(n: number): number;
    `,
    'index.js': `
      let double = n => n * 2;
      const make = (k = 3) => double(k) + 1;
      const label = function (s) { return '<' + s + '>'; };
      function countdown(n) { return n > 0 ? countdown(n - 1) : n; }
      module.exports = { double, make, label, countdown };
    `,
  } }], `
    import { double, make, label, countdown } from 'shorthand';
    export function read(): string { return [double(2), make(), make(5), label('a'), countdown(3)].join(); }
  `, ['--compile-package', 'shorthand']);
});
