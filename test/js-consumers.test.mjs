// What a program may do with the objects of a JavaScript package compiled from source beyond what
// the package's declarations say, and how it may load the package. (jszip: test/jszip.test.mjs.)
import test from 'node:test';
import { matchesNode } from './support/packages.mjs';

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
