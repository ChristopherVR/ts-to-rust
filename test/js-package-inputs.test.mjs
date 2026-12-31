// What a compiled package's functions are given: the kinds a generic declaration takes from the
// program's calls, options left out, and code of the package that the program never reaches.
import test from 'node:test';
import { matchesNode } from './support/packages.mjs';

const pack = (js, types, files = {}) => [{ pack: {
  ...files,
  'package.json': JSON.stringify({ name: 'pack', main: 'index.js', types: 'index.d.ts' }),
  'index.js': js,
  'index.d.ts': types,
} }];
const same = (t, js, types, entry, files) => matchesNode(t, pack(js, types, files), entry, ['--compile-package', 'pack']);

test('the kinds a type parameter stands for are those the program passes', t => same(t, `
function kindOf(x) {
  if (typeof x === 'string') return 'string';
  if (Array.isArray(x)) return 'array';
  if (x instanceof Uint8Array) return 'uint8array';
  return 'other';
}
function Loader(source) { this.source = source; }
Loader.prototype.pull = function () { return this.source; };
function Box() { this.log = [new Loader('first').pull()]; }
Box.prototype.put = function (name, data, options) {
  var kind = kindOf(data);
  if (data instanceof Loader) data = data.pull();
  var isText = kindOf(data) === 'string';
  var size;
  if (isText) size = data.indexOf('t'); else size = data.length ? data[0] : -1;
  this.log.push(name + ':' + kind + ':' + data.length + ':' + size + (options && options.tag ? options.tag : ''));
  return this;
};
module.exports = Box;
`, `
interface Inputs { string: string; array: number[]; uint8array: Uint8Array; blob: Blob; stream: NodeJS.ReadableStream }
declare class Box {
  constructor();
  log: string[];
  put<T extends keyof Inputs>(name: string, data: Inputs[T], options?: { tag?: string }): this;
}
export = Box;
`, `
import Box from 'pack';
export function main(): string {
  const box = new Box();
  box.put('a', 'text').put('b', new Uint8Array([7, 8])).put('c', new Uint8Array(0), { tag: '!' }).put('d', '');
  return box.log.join('|');
}
`));

test('the strings an option of a generic type can be, declared by several signatures', t => same(t, `
var convert = {
  string: { array: function (s) { return s.split(''); }, string: function (s) { return s; } },
  array: { string: function (a) { return a.join('+'); }, array: function (a) { return a; } }
};
function extend() {
  var result = {}, i, attr;
  for (i = 0; i < arguments.length; i++) {
    for (attr in arguments[i]) {
      if (Object.prototype.hasOwnProperty.call(arguments[i], attr) && typeof result[attr] === 'undefined') result[attr] = arguments[i][attr];
    }
  }
  return result;
}
function Maker(text) { this.text = text; }
Maker.prototype.make = function (options) {
  var opts = extend(options || {}, { type: '', upper: false });
  if (!opts.type) throw new Error('No output type specified.');
  var type = opts.type.toLowerCase();
  var text = opts.upper ? this.text.toUpperCase() : this.text;
  return convert.string[type](text);
};
Maker.prototype.count = function (options) { return this.make(options).length; };
exports.Maker = Maker;
`, `
interface Outputs { string: string; array: string[] }
interface Options<T extends keyof Outputs> { type?: T; upper?: boolean }
export class Maker {
  constructor(text: string);
  make<T extends keyof Outputs>(options?: Options<T>): Outputs[T];
  count<T extends keyof Outputs>(options?: Options<T>): number;
}
`, `
import { Maker } from 'pack';
export function main(): string {
  const maker = new Maker('abc');
  return maker.make({ type: 'string', upper: true }) + maker.count({ type: 'string' });
}
`));

test('a copy of options no call gives, and functions of tables nothing calls', t => same(t, `
var defaults = require('./defaults');
var codecs = require('./codecs');
function extend() {
  var result = {}, i, attr;
  for (i = 0; i < arguments.length; i++) {
    for (attr in arguments[i]) {
      if (Object.prototype.hasOwnProperty.call(arguments[i], attr) && typeof result[attr] === 'undefined') result[attr] = arguments[i][attr];
    }
  }
  return result;
}
function File(name, options) { this.name = name; this.options = extend(options || {}, defaults); }
File.prototype.label = function () { return this.name + this.options.level + this.options.dir; };
File.prototype.read = function (codec, text) { return codecs[codec].decode(text); };
File.prototype.write = function (codec, text, options) { return codecs[codec].encode(text, options); };
exports.File = File;
exports.open = function (name) { return new File(name); };
`, `
export class File { name: string; label(): string; read(codec: string, text: string): string; write(codec: string, text: string, options: { level: number }): string }
export function open(name: string): File;
`, `
import { open } from 'pack';
export function main(): string {
  const file = open('n');
  return file.label() + file.read('plain', 'ab') + file.read('twice', 'ab');
}
`, {
  'defaults.js': 'exports.level = 1; exports.dir = false; exports.comment = null;',
  'codecs.js': `
exports.plain = { magic: '0', encode: function () { return ''; }, decode: function (text) { return text; } };
exports.twice = require('./twice');
`,
  'twice.js': `
function Encoder(options) { this.level = options.level; }
exports.magic = '2';
exports.encode = function (text, options) { return new Encoder(options).level + text; };
exports.decode = function (text) { return text + text; };
`,
}));

test('bytes of several kinds gathered into one array, and lengths of what may be an object', t => same(t, `
function Part(size) { this.size = size; }
function lengthOf(i, text, bytes) { var x = i === 0 ? text : i === 1 ? bytes : new Part(3); var n = x.length; return n === undefined ? 'none' : n; }
function join(parts, total) {
  var out = new Uint8Array(total), at = 0, i;
  for (i = 0; i < parts.length; i++) { out.set(parts[i], at); at += parts[i].length; }
  return out;
}
exports.run = function (text, bytes) {
  var joined = join([Buffer.from(text), bytes], text.length + bytes.length);
  return [lengthOf(0, text, bytes), lengthOf(1, text, bytes), lengthOf(2, text, bytes), joined.join('+')].join();
};
`, 'export function run(text: string, bytes: Uint8Array): string;', `
import { run } from 'pack';
export function main(): string { return run('abc', new Uint8Array([1, 2])) + run('', new Uint8Array(0)); }
`));

test('a local a switch replaces, the buffers of views and helpers that give back what they are given', t => same(t, `
function fill(text, bytes) {
  for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}
var from = {
  bytes: function (text) { return fill(text, new Uint8Array(text.length)); },
  node: function (text) { return fill(text, Buffer.alloc(text.length)); },
  buffer: function (text) { return from.bytes(text).buffer; }
};
function kept(type) {
  var inner = type;
  switch (type) { case 'blob': case 'buffer': inner = 'bytes'; break; case 'base64': inner = 'text'; case 'twice': inner = 'last'; break; }
  var get = function () { return inner; };
  if (inner === 'buffer') throw new Error('never');
  return get() + (inner === 'last' ? '!' : '');
}
function early(type) {
  var inner = type, seen = inner;
  switch (type) { case 'buffer': inner = 'bytes'; break; }
  return seen + inner;
}
exports.kept = kept;
exports.early = early;
exports.buffer = function (text) { return from.buffer(text); };
exports.node = function (text) { return from.node(text).toString('hex'); };
`, `
export function kept(type: 'blob' | 'buffer' | 'base64' | 'twice' | 'text'): string;
export function early(type: 'buffer' | 'text'): string;
export function buffer(text: string): ArrayBuffer;
export function node(text: string): string;
`, `
import { buffer, early, kept, node } from 'pack';
export function main(): string {
  const shared = buffer('abc');
  new Uint8Array(shared)[1] = 7;
  return [kept('blob'), kept('buffer'), kept('base64'), kept('twice'), kept('text'), early('buffer'), early('text'),
    shared.byteLength, new Uint8Array(shared).join('+'), node('hi')].join();
}
`));
