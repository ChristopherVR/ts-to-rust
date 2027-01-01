// What a program may do with the objects of a JavaScript package compiled from source beyond what
// the package's declarations say, and how it may load the package. (jszip: test/jszip.test.mjs.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { analyzeFile } from '../src/transpile.mjs';
import { withFilesUnchanged } from '../src/lib-cache.mjs';
import { matchesNode, refuses, workspace } from './support/packages.mjs';

// A CommonJS package: a class with a table of functions, module data its code changes while
// loading, and a static whose value cannot be a constant.
const SHELF = { shelf: {
  'package.json': JSON.stringify({ name: 'shelf', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': `declare class Shelf {
  items: { [name: string]: Shelf.Item };
  add(name: string, value: string): this;
  item(name: string): Shelf.Item | null;
  item(pattern: RegExp): Shelf.Item[];
  item(name: string, value: string): this;
  static external: { warn: (text: string) => string };
}
declare namespace Shelf { interface Item { name: string; read(kind: string): string } }
export = Shelf;
`,
  'index.js': `'use strict';
var Item = require('./item');
var external = require('./external');
function isRegExp(object) { return Object.prototype.toString.call(object) === '[object RegExp]'; }
function Shelf() { this.items = Object.create(null); }
Shelf.prototype = {
  add: function (name, value) { this.item(name, value); return this; },
  item: function (name, value) {
    if (arguments.length === 1) {
      if (isRegExp(name)) {
        var found = [];
        for (var key in this.items) if (name.test(key)) found.push(this.items[key]);
        return found;
      }
      return this.items[name] || null;
    }
    this.items[name] = new Item(name, value);
    return this;
  }
};
Shelf.external = external;
module.exports = Shelf;
`,
  'external.js': "'use strict';\nmodule.exports = { warn: function (text) { return 'warned ' + text; } };\n",
  'item.js': `'use strict';
var formats = require('./formats');
var codes = require('./codes');
function Item(name, value) { this.name = name; this.value = value; }
Item.prototype = { read: function (kind) { return formats[kind].convert(this.value) + codes.item(this.value.length); } };
module.exports = Item;
`,
  'formats.js': `'use strict';
exports.upper = { convert: function (text) { return text.toUpperCase(); } };
exports.plain = { convert: function (text) { return text; } };
`,
  'codes.js': `'use strict';
var codes = new Array(8);
function fill() { for (var i = 0; i < 8; i++) codes[i] = i * 7 % 5; }
fill();
exports.item = function (index) { codes[index] = codes[index] + 1; return codes[index]; };
`,
} };

test('a package reached only through import() runs its modules as Node.js does', t => matchesNode(t, [SHELF], `
import type Shelf from 'shelf';
const started = Date.now();
// (A member of the program's own, not the package's.)
interface Link { target: string; external?: boolean }
export async function read(): Promise<string> {
  const { default: Store } = await import('shelf');
  const shelf: Shelf = new Store();
  shelf.add('a', 'one').add('b', 'three');
  const link: Link = { target: 'b', external: true };
  const item = shelf.item(link.target);
  return (item ? item.read('upper') : 'none') + String(link.external) + (started > 0);
}
`, ['--compile-package', 'shelf']));

test('a method whose overloads the program never calls takes what the package passes', t => matchesNode(t, [SHELF], `
import Shelf from 'shelf';
export function names(): string {
  return Object.keys(new Shelf().add('a', 'one').add('b', 'two').items).join();
}
`, ['--compile-package', 'shelf']));

// A CommonJS package whose declarations leave out much of what its objects have: a property that
// is an object of a class, text, bytes or a promise, another that is set for some objects only,
// and a method that gives a stream. (jszip is made so.)
const SPOOL = { spool: {
  'package.json': JSON.stringify({ name: 'spool', main: 'index.js', types: 'index.d.ts' }),
  'index.d.ts': `declare class Spool {
  entries: { [name: string]: Spool.Entry };
  put(name: string, data: string | Uint8Array): this;
  pack(name: string, text: string, size: number): this;
  get(name: string): Spool.Entry | null;
  lengths(): Promise<string>;
}
declare namespace Spool {
  interface Kinds { text: string; bytes: Uint8Array; length: number }
  interface Entry { name: string; read<T extends keyof Kinds>(kind: T, note?: (text: string) => void): Promise<Kinds[T]> }
  interface Source<T> {
    on(event: 'data', callback: (chunk: T, at: number) => void): this;
    on(event: 'end', callback: () => void): this;
    on(event: 'error', callback: (error: Error) => void): this;
    pause(): this;
    resume(): this;
  }
}
export = Spool;
`,
  'index.js': `'use strict';
var Entry = require('./entry');
var Packed = require('./packed');
function Spool() { this.entries = Object.create(null); }
Spool.prototype = {
  put: function (name, data) { this.entries[name] = new Entry(name, data); return this; },
  pack: function (name, text, size) {
    var entry = new Entry(name, new Packed(text, size));
    entry.rawName = '/' + name;
    this.entries[name] = entry;
    return this;
  },
  get: function (name) { return this.entries[name] || null; },
  lengths: function () {
    var entries = this.entries;
    return Promise.all(Object.keys(entries).map(function (name) { return entries[name].read('length'); })).then(function (list) { return list.join('+'); });
  }
};
module.exports = Spool;
`,
  'packed.js': `'use strict';
function Packed(text, size) { this.text = text; this.size = size; }
Packed.prototype = { open: function () { if (this.size < 0) throw new RangeError('bad size'); return this.text; } };
module.exports = Packed;
`,
  'entry.js': `'use strict';
var Packed = require('./packed');
var Source = require('./source');
function Entry(name, data) { this.name = name; this._data = data; }
Entry.prototype = {
  chunks: function (kind) {
    if (!kind) throw new Error('no kind');
    var data = this._data instanceof Packed ? null : this._data, packed = this._data instanceof Packed ? this._data : null;
    return new Source(function () {
      var value = packed ? packed.open() : data;
      return typeof value === 'string' ? new Uint8Array(Buffer.from(value)) : value;
    });
  },
  read: function (kind, note) {
    var self = this;
    return new Promise(function (resolve, reject) {
      var parts = [];
      if (note) note(self.name);
      self.chunks(kind).on('data', function (chunk) { parts.push(chunk); }).on('error', function (error) { reject(error); }).on('end', function () {
        var whole = Buffer.concat(parts);
        resolve(kind === 'text' ? whole.toString() : kind === 'length' ? whole.length : new Uint8Array(whole));
      }).resume();
    });
  }
};
module.exports = Entry;
`,
  'source.js': `'use strict';
function Source(open) {
  this.open = open; this.bytes = null; this.at = 0; this.paused = true; this.done = false;
  this.listeners = { data: [], end: [], error: [] };
}
Source.prototype = {
  on: function (event, callback) { this.listeners[event].push(callback); return this; },
  emit: function (event, value, at) {
    for (var i = 0; i < this.listeners[event].length; i++) this.listeners[event][i].call(this, value, at);
  },
  pause: function () { this.paused = true; return this; },
  resume: function () {
    var self = this;
    this.paused = false;
    setTimeout(function () { self.step(); }, 0);
    return this;
  },
  step: function () {
    if (this.paused || this.done) return;
    try { if (!this.bytes) this.bytes = this.open(); } catch (error) { this.done = true; this.emit('error', error); return; }
    if (this.at >= this.bytes.length) { this.done = true; this.emit('end'); return; }
    var chunk = this.bytes.subarray(this.at, this.at + 4), at = this.at;
    this.at += 4;
    this.emit('data', chunk, at);
    if (!this.paused) this.resume();
  }
};
module.exports = Source;
`,
} };

test('members the declarations leave out are read as JavaScript reads them', t => matchesNode(t, [SPOOL], `
import Spool from 'spool';
function sizeOf(entry: Spool.Entry): number {
  const data = (entry as unknown as { _data?: { size?: unknown } })._data;
  const size = Number(data?.size ?? -1);
  return Number.isFinite(size) ? size : 0;
}
export function sizes(): string {
  const spool = new Spool().put('a', 'text').put('b', new Uint8Array([1, 2])).pack('c', 'packed', 6).pack('d', '', 0);
  const out: string[] = [];
  for (const entry of Object.values(spool.entries)) {
    const raw = (entry as unknown as { rawName?: string }).rawName;
    out.push(entry.name + sizeOf(entry) + (raw === undefined ? 'none' : raw)
      + String((entry as unknown as { _data?: { size?: number } })._data?.size));
  }
  return out.join();
}
`, ['--compile-package', 'spool']));

test('a method the declarations leave out gives a stream of events', t => matchesNode(t, [SPOOL], `
import Spool from 'spool';
interface Chunks { chunks(kind: 'bytes'): Spool.Source<Uint8Array> }
function collect(entry: Spool.Entry, limit: number): Promise<Uint8Array> {
  const source = (entry as unknown as Chunks).chunks('bytes');
  return new Promise((resolve, reject) => {
    const parts: Uint8Array[] = [];
    let size = 0;
    let stopped = false;
    const fail = (error: Error): void => { stopped = true; source.pause(); reject(error); };
    source.on('data', (chunk, at) => {
      if (stopped) return;
      size += chunk.byteLength;
      if (size > limit) { fail(new RangeError(entry.name + ' passes ' + limit + ' at ' + at)); return; }
      parts.push(chunk);
    });
    source.on('error', error => fail(error));
    source.on('end', () => {
      const out = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) { out.set(part, offset); offset += part.byteLength; }
      resolve(out);
    });
    source.resume();
  });
}
export async function read(): Promise<string> {
  const spool = new Spool().put('a', 'some text').put('b', new Uint8Array([1, 2, 3, 4, 5])).pack('c', 'packed', 6).pack('d', '', -1);
  const out: string[] = [];
  for (const [name, limit] of [['a', 100], ['b', 100], ['c', 5], ['d', 100]] as [string, number][]) {
    const entry = spool.get(name);
    if (!entry) continue;
    try { out.push((await collect(entry, limit)).join('+')); }
    catch (error) { out.push((error as Error).name + ':' + (error as Error).message + String(error instanceof RangeError)); }
  }
  return out.join();
}
`, ['--compile-package', 'spool']));

const REPLACED = `
import Spool from 'spool';
function guard(entry: Spool.Entry, seen: string[]): void {
  const original = entry.read.bind(entry) as (kind: string, note?: unknown) => Promise<unknown>;
  (entry as unknown as { read: unknown }).read = async (kind: string, note?: unknown) => {
    seen.push(entry.name + kind);
    if (kind === 'text') return 'guarded ' + entry.name;
    return original(kind, note);
  };
}
export async function read(): Promise<string> {
  const spool = new Spool().put('a', 'one').put('b', 'three').pack('c', 'seven', 5);
  const seen: string[] = [];
  guard(spool.get('a')!, seen);
  const before = await spool.lengths();
  guard(spool.get('b')!, seen);
  guard(spool.get('b')!, seen);
  const out = [before, await spool.lengths()];
  for (const name of ['a', 'b', 'c']) out.push(await spool.get(name)!.read('text'));
  out.push((await spool.get('b')!.read('bytes')).join('+'));
  return out.concat(seen).join();
}
`;
test('a method replaced on one object runs for it alone, also when the package calls it', t => matchesNode(t, [SPOOL], REPLACED, ['--compile-package', 'spool']));

// (The package's own text is changed for the one that replaces it.)
test('a program that replaces a method shares no typing with one that does not', async t => {
  const { root, write } = workspace(t, [SPOOL]);
  write('replaced.ts', REPLACED);
  // (The same calls, with nothing replaced.)
  write('plain.ts', REPLACED.replace(/function guard[^]*?\n\}\n/u, '').replace(/^ *guard\(.*\n/gmu, ''));
  const convert = name => JSON.stringify(analyzeFile(join(root, name), undefined, { compilePackages: ['spool'] }));
  const alone = new Map(['plain.ts', 'replaced.ts'].map(name => [name, convert(name)]));
  for (const order of [['plain.ts', 'replaced.ts'], ['replaced.ts', 'plain.ts']]) {
    await withFilesUnchanged(async () => {
      for (const name of order) assert.equal(convert(name), alone.get(name), order.join());
    });
  }
});

test('a program that loads the package on demand replaces methods and copies the object', t => matchesNode(t, [SPOOL], `
import type Spool from 'spool';
export async function read(): Promise<string> {
  const { default: Store } = await import('spool');
  const spool: Spool = new Store().put('a', 'one').pack('b', 'two', 3);
  const entry = spool.get('a')!;
  const original = entry.read.bind(entry) as (kind: string) => Promise<unknown>;
  (entry as unknown as { read: unknown }).read = async (kind: string) => kind === 'text' ? 'mine' : original(kind);
  const copy: Spool.Entry = Object.assign(Object.create(Object.getPrototypeOf(entry) as object), entry, { name: 'copy' });
  return [copy.name, await copy.read('text'), entry.name, await entry.read('text'), await spool.get('b')!.read('text'), await spool.lengths()].join();
}
`, ['--compile-package', 'spool']));

test('what is not known of a member the declarations leave out is refused', t => {
  const program = body => `
import Spool from 'spool';
export async function read(): Promise<string> {
  const spool = new Spool().put('a', 'one').pack('b', 'two', 3);
  const a = spool.get('a')!;
  ${body}
}
`;
  const replaced = "(a as unknown as { read: unknown }).read = async (kind: string) => kind;";
  refuses(t, [SPOOL], ['--compile-package', 'spool'], [
    // A string has a length of its own, and a method is no data.
    [program("return String((a as unknown as { _data?: { length?: number } })._data?.length);"), /_data can hold a string, which has a length of its own/u],
    [program("return String((a as unknown as { _data?: { open?: unknown } })._data?.open);"), /open of the Packed that _data can hold is out of reach/u],
    // The value itself, whose kind the declarations do not say.
    [program("const data = (a as unknown as { _data?: { size?: number } })._data; return data ? 'some' : 'none';"), /cast through unknown/u],
    [program("return String((a as unknown as { missing?: string }).missing);"), /Property 'missing' does not exist/u],
    // A replaced method is a property of its own of that object only.
    [program(replaced + " return Object.keys(a).join();"), /the own properties of a Entry of a compiled package are unsupported: read is one/u],
    [program("return Object.keys(a).join();"), /the own properties of a Entry of a compiled package are unsupported: rawName is one/u],
    [program("(a as unknown as { read: unknown }).read = async function (this: Spool.Entry) { return this.name; }; return a.read('text');"), /cast through unknown|unsupported/u],
  ]);
});

const EMITTER = { emitter: {
  'package.json': JSON.stringify({ name: 'emitter', main: 'index.js', types: 'index.d.ts' }),
  'index.js': `function Emitter() { this.listeners = { data: [] }; }
Emitter.prototype.on = function (name, fn) { this.listeners.data.push(fn); return this; };
Emitter.prototype.emit = function (name, value) {
  if (this.listeners.data) { for (var i = 0; i < this.listeners.data.length; i++) { this.listeners.data[i].call(this, value); } }
};
Emitter.prototype.clear = function () { this.listeners = {}; };
Emitter.prototype.send = function (value) { try { this.emit('data', value); return 'sent'; } catch (e) { return name(e) + ''; } };
function name(e) { return e instanceof TypeError ? e.message : 'other'; }
module.exports = Emitter;
`,
  'index.d.ts': `declare class Emitter { on(name: 'data', fn: (value: string) => void): this; clear(): void; send(value: string): string; }
export = Emitter;
`,
} };

test('a listener that takes the list away ends the loop as in Node.js', t => matchesNode(t, [EMITTER], `
import Emitter from 'emitter';
export function run(): string {
  const out: string[] = [];
  const emitter = new Emitter();
  emitter.on('data', value => { out.push(value); if (value === 'two') emitter.clear(); });
  for (const value of ['one', 'two', 'three']) out.push(emitter.send(value));
  return out.join();
}
`, ['--compile-package', 'emitter']));

const DEPOT = { depot: {
  'package.json': JSON.stringify({ name: 'depot', main: 'index.js', types: 'index.d.ts' }),
  'index.js': `function Block(text) { this.text = text; }
function kindOf(data) {
  if (typeof data === 'string') return 'string';
  var tag = Object.prototype.toString.call(data);
  if (tag === '[object Uint8Array]') return 'bytes';
}
function prepare(name, data) {
  return Promise.resolve(data).then(function (value) {
    var kind = kindOf(value);
    if (!kind) return Promise.reject(new Error('cannot read ' + name));
    return kind === 'string' ? value : 'bytes ' + value.length;
  });
}
function Depot() { this.items = {}; }
Depot.prototype.put = function (name, data) {
  var kind = kindOf(data);
  this.items[name] = { kind: kind || 'later', content: data instanceof Block || !data || data.length === 0 ? Promise.resolve('none') : prepare(name, data) };
  return this;
};
Depot.prototype.kind = function (name) { return this.items[name].kind; };
Depot.prototype.read = function (name) { return this.items[name].content; };
Depot.prototype.find = function (key) { var items = this.items; return key instanceof RegExp ? Object.keys(items).filter(function (name) { return key.test(name); }) : items[key] ? this : null; };
Depot.prototype.block = function (name) { return this.put(name, new Block('b')); };
module.exports = Depot;
`,
  'index.d.ts': `declare class Depot {
  put(name: string, data: string | Uint8Array | Promise<string | Uint8Array>): this;
  block(name: string): this;
  find(key: string): Depot | null;
  find(key: RegExp): string[];
  kind(name: string): string;
  read(name: string): Promise<string>;
}
export = Depot;
`,
} };

test('a method of a package takes a value or a promise of one', t => matchesNode(t, [DEPOT], `
import Depot from 'depot';
async function bytes(size: number): Promise<Uint8Array> { await 0; return new Uint8Array(size); }
// (The name of a method of the package that nothing calls, whose overloads differ in a RegExp.)
export function find(): number { const find = 1; return find; }
export async function read(): Promise<string> {
  const depot = new Depot().put('a', 'text').put('b', new Uint8Array(2)).put('c', bytes(3)).put('d', '').block('e');
  depot.put('f', Promise.reject<Uint8Array>(new Error('gone')));
  const out: string[] = [];
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
    try { out.push(depot.kind(name) + ':' + (await depot.read(name))); } catch (error) { out.push(error instanceof Error ? error.message : 'other'); }
  }
  return out.join();
}
`, ['--compile-package', 'depot']));

// (`external`: a static of the package no constant can be, which only a read of it needs.)
test('a string of the program that names a static of a package does not read it', t => matchesNode(t, [SHELF], `
import Shelf from 'shelf';
const kinds = ['external', 'own'];
export function run(): string {
  const made = new Shelf().add('a', 'x');
  return kinds.filter(kind => kind === 'external').join() + Object.keys(made.items).join() + told('external');
}
type Reason = 'limit' | 'external';
const REASONS: Record<Reason, string> = { limit: 'too large', external: 'outside' };
function told(reason: Reason): string { return REASONS[reason]; }
`, ['--compile-package', 'shelf']));

test('a string that is a key of a package class reads the static', t => refuses(t, [SHELF], ['--compile-package', 'shelf'], [
  "'external' in Shelf", "typeof Shelf['external']", "Object.hasOwn(Shelf, key)", "typeof pick(Shelf, 'external')",
].map(read => [`import Shelf from 'shelf';
function pick<T, K extends keyof T>(from: T, name: K): T[K] { return from[name]; }
const key = 'external';
export function run(): string { return key + pick({ a: 1 }, 'a') + String(${read}); }
`, /member external holds a function value/u])));

test('the objects of a package are taken apart in loops and callbacks', t => matchesNode(t, [SPOOL], `
import Spool from 'spool';
export function run(): string {
  const spool = new Spool().put('a', 'one').put('b', 'two');
  const out: string[] = [];
  for (const { name } of Object.values(spool.entries)) { const upper = name.toUpperCase(); out.push(upper); }
  for (const [key, { name }] of Object.entries(spool.entries)) if (key !== 'a') out.push(key + name);
  out.push(...Object.values(spool.entries).filter(({ name }) => name > 'a').map(({ name: own }) => { const name = own + own; return name; }));
  return out.join();
}
`, ['--compile-package', 'spool']));

test('results of these forms are returned from async functions and then handlers as in Node.js', t => matchesNode(t, [SPOOL], `
import type Spool from 'spool';
type Lengths = Pick<Spool, 'lengths'>;
const named = (item: Spool.Entry, name: string): Spool.Entry =>
  Object.assign(Object.create(Object.getPrototypeOf(item) as object), item, { name });
async function copied(item: Spool.Entry): Promise<Spool.Entry> { return named(item, item.name + '2'); }
async function size(item: Spool.Entry): Promise<unknown> { return (item as unknown as { _data?: { size?: number } })._data?.size; }
async function raw(item: Spool.Entry): Promise<string | undefined> { return (item as unknown as { rawName?: string }).rawName; }
async function text(item: Spool.Entry): Promise<string> { return item.read('text'); }
async function lengths(spool: Lengths): Promise<string> { return spool.lengths(); }
export async function run(): Promise<string> {
  const { default: Store } = await import('spool');
  const spool = new Store().put('a', 'one').pack('b', 'three', 5);
  const a = spool.get('a')!;
  const b = spool.get('b')!;
  const out: string[] = [];
  out.push((await copied(a)).name, await Promise.resolve(b).then(item => named(item, 'c')).then(item => item.read('text')));
  out.push(String(await size(a)), String(await size(b)), String(await raw(a)), String(await raw(b)));
  out.push(await Promise.resolve(b).then(item => (item as unknown as { rawName?: string }).rawName ?? 'none'));
  out.push(String(await Promise.resolve(b).then(item => (item as unknown as { _data?: { size?: number } })._data?.size)));
  const original = a.read.bind(a) as (kind: string) => Promise<unknown>;
  let count = 0;
  (a as unknown as { read: unknown }).read = async (kind: string) => { count++; return kind === 'text' ? 'new' : original(kind); };
  out.push(await text(a), await Promise.resolve(a).then(item => item.read('text')), await lengths(spool), String(count));
  return out.join();
}
`, ['--compile-package', 'spool']));
