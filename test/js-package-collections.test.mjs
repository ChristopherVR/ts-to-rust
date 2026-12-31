// Arrays and dictionaries a compiled package shares, read by the program that uses the package.
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesNode, workspace } from './support/packages.mjs';

const store = {
  'package.json': JSON.stringify({ name: 'store', main: 'index.js', types: 'index.d.ts' }),
  'index.js': `
function Item(name) { this.name = name; this.size = name.length; }
Item.prototype.label = function () { return this.name + '#' + this.size; };
function Store() {
  if (!(this instanceof Store)) return new Store();
  this.files = Object.create(null);
  this.order = [];
  this.sizes = [];
}
Store.prototype.add = function (name) {
  var item = new Item(name);
  this.files[name] = item;
  this.order.push(name);
  this.sizes.push(item.size);
  return this;
};
Store.prototype.list = function () { return this.order; };
Store.prototype.same = function (other) { return other === this.order; };
Store.prototype.each = function (callback) { for (var name in this.files) callback(name, this.files[name]); };
module.exports = Store;
`,
  'index.d.ts': `
interface Item { name: string; size: number; label(): string }
declare class Store {
  constructor();
  files: { [name: string]: Item };
  order: string[];
  sizes: number[];
  add(name: string): this;
  list(): string[];
  same(other: string[]): boolean;
  each(callback: (name: string, item: Item) => void): void;
}
export = Store;
`,
};

test('a program reads the arrays and dictionaries a package shares', async t => {
  await matchesNode(t, [{ store }], `
import Store from 'store';
const filled = (): Store => new Store().add('a').add('bcd').add('items');
export function main(): string {
  const s = filled();
  const out: string[] = [];
  out.push(Object.keys(s.files).join());
  for (const [name, item] of Object.entries(s.files)) out.push(name + '=' + item.label());
  for (const item of Object.values(s.files)) out.push(String(item.size));
  for (const name in s.files) out.push(name + (name in s.files));
  out.push(String(s.files['bcd']?.name), String(s.files['none'] === undefined), s.files['items']!.label());
  const { order } = s;
  const kept = s.list();
  s.add('later');
  out.push(String(order.length), kept.join('+'), String(kept === order), String(s.same(kept)), order[3] ?? 'none', String(kept));
  kept.push('mine');
  out.push(String(s.order.length), [...s.order, 'x'].join('/'), \`\${s.sizes}\`, String(Array.isArray(kept)));
  let total = 0;
  for (const size of s.sizes) total += size;
  out.push(String(total), String(s.sizes.map(size => size * 2)), String(new Set(kept).size), String(Math.max(...s.sizes)));
  delete s.files['a'];
  s.files['new'] = s.files['items']!;
  out.push(JSON.stringify(Object.keys(s.files)), String(s.files['new'] === s.files['items']), String(kept instanceof Array));
  return out.join(' ');
}
`, ['--compile-package', 'store']);
});

test('a shared collection of a package kept as another type is refused', t => {
  const refused = (body, message) => {
    const { write, compile } = workspace(t, [{ store }]);
    write('entry.ts', `import Store from 'store';\n${body}\n`);
    const result = compile('--compile-package', 'store');
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  };
  refused("export function main(): string { const keep: unknown = new Store().add('a').list(); return typeof keep; }", /cannot be used as unknown/u);
  refused("export function main(): number { const keep: string[] = new Store().add('a').list(); return keep.length; }", /cannot be used as string\[\]/u);
});
