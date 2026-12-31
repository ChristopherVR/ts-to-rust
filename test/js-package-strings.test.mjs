// What a JavaScript package's functions are given decides what they are compiled for: known
// strings (format names, tags), the kinds behind a tag, tables of functions by two keys, and
// results a declaration selects by a type parameter.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesNode, workspace } from './support/packages.mjs';

const pkg = (name, types, files) => ({ [name]: {
  'package.json': JSON.stringify({ name, main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': types,
  ...typeof files === 'string' ? { 'index.js': files } : files,
} });

// A function per pair of kinds, picked by the names of the kinds.
const convert = pkg('convert', `
  export function to(kind: string, input: string | Uint8Array): string;
`, `
  function same(input) { return input; }
  function fill(text, list) {
    for (var i = 0; i < text.length; i++) list[i] = text.charCodeAt(i) & 255;
    return list;
  }
  function chars(list) {
    var out = '';
    for (var i = 0; i < list.length; i++) out += String.fromCharCode(list[i]);
    return out;
  }
  var table = {};
  table["string"] = {
    "string": same,
    "uint8array": function(input) { return fill(input, new Uint8Array(input.length)); },
    "twice": function(input) { var both = input + input; return table["string"]["uint8array"](both); }
  };
  table["uint8array"] = {
    "string": chars,
    "uint8array": same,
    "twice": function(input) { var text = table["uint8array"]["string"](input); return table["string"]["twice"](text); }
  };
  function typeOf(input) {
    if (typeof input === 'string') return 'string';
    if (Array.isArray(input)) return 'array';
    if (input instanceof Uint8Array) return 'uint8array';
  }
  function transform(kind, input) {
    if (!input) input = '';
    if (!kind) return input;
    var from = typeOf(input);
    return table[from][kind](input);
  }
  function show(value) {
    if (typeof value === 'string') return 's:' + value;
    return 'u:' + value.length + ':' + value.join('-');
  }
  exports.to = function(kind, input) {
    if (kind === 'string') return show(transform('string', input));
    if (kind === 'none') return show(transform('none', input));
    if (kind === 'twice') return show(transform('twice', input));
    return show(transform('uint8array', input));
  };
`);

test('a table of functions by two kinds converts every pair as Node does', async t => {
  await matchesNode(t, [convert], `
    import { to } from 'convert';
    export function run(): string {
      const out: string[] = [];
      for (const kind of ['string', 'uint8array', 'twice']) {
        out.push(to(kind, 'Az~'), to(kind, ''), to(kind, new Uint8Array([7, 66])));
      }
      return out.join(';');
    }
    function caught(input: string | Uint8Array): string {
      try { return to('none', input); } catch (e) { return e instanceof TypeError ? e.message : 'other'; }
    }
    export function errors(): string { return caught('x') + ';' + caught(new Uint8Array(1)); }
  `, ['--compile-package', 'convert']);
});

test('results a declaration selects by a type parameter have the selected type', async t => {
  await matchesNode(t, [pkg('reader', `
    export interface Results { text: string; bytes: Uint8Array; size: number }
    export class Entry {
      constructor(text: string);
      read<K extends keyof Results>(kind: K): Promise<Results[K]>;
    }
  `, `
    function Entry(text) { this.text = text; this.kept = null; }
    Entry.prototype.read = function(kind) {
      var text = this.text, self = this;
      return new Promise(function(resolve, reject) {
        if (kind === 'text') resolve(text);
        else if (kind === 'bytes' && self.kept) resolve(self.kept);
        else if (kind === 'bytes') {
          var out = new Uint8Array(text.length);
          for (var i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
          self.kept = out;
          resolve(out);
        } else if (kind === 'size') resolve(text.length);
        else reject(new Error('unknown kind ' + kind));
      });
    };
    exports.Entry = Entry;
  `)], `
    import { Entry } from 'reader';
    export async function run(): Promise<string> {
      const entry = new Entry('abc');
      const order: string[] = [];
      const other = Promise.resolve().then(() => { order.push('job'); });
      const text = await entry.read('text')
      order.push('text')
      const bytes = await entry.read('bytes');
      const size = await entry.read('size');
      bytes[0] = 9;
      const again = await entry.read("bytes");
      await other;
      return text.toUpperCase() + bytes.join() + again.join() + (size + 1) + order.join();
    }
  `, ['--compile-package', 'reader']);
});

test('known format names leave the branches of other formats out', async t => {
  await matchesNode(t, [pkg('format', `
    export function write(value: number, options: { as: 'hex' | 'text' }): string;
  `, `
    function output(kind, value) {
      switch (kind) {
        case 'hex': return value.toString(16);
        case 'text': return 't' + value;
        case 'blob': return new Blob([value], { type: missingName.type });
        default: throw new Error('unsupported ' + kind);
      }
    }
    exports.write = function(value, options) { return output(options.as, value); };
  `)], `
    import { write } from 'format';
    export function run(): string { return write(255, { as: 'hex' }) + write(7, { as: 'text' }); }
  `, ['--compile-package', 'format']);
});

test('a JSDoc union of results is read as the kinds the function returns', async t => {
  await matchesNode(t, [pkg('doc', `
    export function lengths(text: string): number;
  `, `
    /**
     * @param {string} text
     * @return {String|Uint8Array|Buffer} the prepared content
     */
    function prepare(text) {
      var out = new Uint8Array(text.length + 1);
      out[0] = text.length;
      return out;
    }
    exports.lengths = function(text) { var bytes = prepare(text); return bytes[0] + bytes.length * 10; };
  `)], `
    import { lengths } from 'doc';
    export function run(): string { return lengths('abc') + '/' + lengths(''); }
  `, ['--compile-package', 'doc']);
});

test('tables of functions whose rows are changed or passed on are still refused', t => {
  const { write, compile } = workspace(t, [pkg('open', 'export function run(key: string, n: number): number;', `
    var table = {};
    table["a"] = { inc: function(x) { return x + 1; } };
    exports.add = function(key) { table[key] = null; };
    exports.run = function(key, n) { exports.add('b'); return table[key]['inc'](n); };
  `)]);
  write('entry.ts', "import { run } from 'open'; export function read(): number { return run('a', 2); }");
  assert.notEqual(compile('--compile-package', 'open').status, 0);
});
