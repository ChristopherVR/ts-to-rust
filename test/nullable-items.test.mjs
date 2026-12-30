// Items that may be null or undefined given to arrays of wider types, constant pairs given where a
// read-only array is expected, and assignments as the whole body of a `forEach` callback.
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesNode, workspace } from './support/packages.mjs';

test('nullable items of mixed arrays and constant pairs match Node.js', async t => {
  await matchesNode(t, [], `
interface Pair { name: string; value: string | null | undefined; count: number | null | undefined }
const pairs: Pair[] = [{ name: 'a', value: 'v', count: 1.5 }, { name: 'b', value: null, count: null },
  { name: 'c', value: undefined, count: undefined }, { name: '', value: '', count: -0 }];
const show = (value: string | number | null | undefined): string => value === null ? 'null' : value === undefined ? 'undefined' : typeof value + value;
const all = (values: readonly (string | number | null | undefined)[]): string => values.map(show).join('/') + values.length;

export function mixed(): string {
  const out: string[] = [];
  for (const { name, value, count } of pairs) {
    out.push([value, 'x', 3].join(), [count, name, value].join('-'), String([value, count, true]));
    out.push(all([value, count, 7]));
    const kept: (string | number | null | undefined)[] = [];
    kept.push(value);
    kept.push(count);
    out.push(all(kept));
  }
  return out.join('\\n');
}

export function constants(): string {
  const out: string[] = [];
  for (const { name, value, count } of pairs) {
    const both = [name, value] as const;
    const mixed = [name, count, value, 4] as const;
    out.push(all(both), all(mixed), both[0] + show(mixed[1]) + mixed.length);
  }
  return out.join('\\n');
}

export function bodies(): string {
  const out: (number | undefined)[] = [5, 6, 7].map(() => undefined);
  [2, 0].forEach((index, i) => (out[index] = i));
  const seen: Record<string, number> = {};
  ['a', 'b', 'a'].forEach(key => (seen[key] = (seen[key] ?? 0) + 1));
  let total = 0;
  [1, 2, 3].forEach(value => (total += value));
  [1, 2, 3].forEach(() => total++);
  return out.map(value => show(value)).join() + JSON.stringify(seen) + total;
}
`, []);
});

// fflate's `unzipSync`: a dictionary returned early and again after a loop fills it is held by one
// reference, and has the values written where the package never reads it by key.
test('a dictionary a package only fills and returns has its declared type', async t => {
  await matchesNode(t, [{ filled: {
    'package.json': JSON.stringify({ name: 'filled', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function split(text: string): Record<string, string>; export function counts(text: string): Record<string, number>;',
    'index.js': `
      exports.split = function (text) {
        var parts = Object.create(null);
        if (!text) return parts;
        var items = text.split(';');
        for (var i = 0; i < items.length; ++i) {
          var at = items[i].indexOf('=');
          parts[items[i].slice(0, at)] = items[i].slice(at + 1);
        }
        return parts;
      };
      exports.counts = function (text) {
        var found = Object.create(null);
        for (var i = 0; i < text.length; ++i) found[text[i]] = (found[text[i]] || 0) + 1;
        return found;
      };`,
  } }], `
import { counts, split } from 'filled';
const parts = (text: string): Record<string, string> => split(text);
export function main(): string {
  const values: Record<string, string> = parts('a=1;b=2;a=3');
  const empty = parts('');
  return Object.keys(values).join() + Object.values(values).join() + (values['z'] ?? 'none') + Object.keys(empty).length;
}
export function counted(): string { return JSON.stringify(counts('hello')); }
`, ['--compile-package', 'filled']);
});

// xmldom's live lists: `for...in` over an array copied into an array-like instance, and own-key
// tests of an array's indexes.
test('array indexes copied into an array-like instance and tested match Node.js', async t => {
  await matchesNode(t, [{ live: {
    'package.json': JSON.stringify({ name: 'live', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function names(text: string): string; export function owns(text: string, index: number): boolean;',
    'index.js': `
      function hasOwn(object, key) { return Object.prototype.hasOwnProperty.call(object, key); }
      function Item(name) { this.name = name; }
      function List(refresh) { this._refresh = refresh; this.size = 0; }
      List.prototype.item = function (i) { return this[i] || null; };
      function copy(from, into) {
        for (var p in from) {
          if (hasOwn(from, p)) {
            into[p] = from[p];
          }
        }
      }
      function update(list, text) {
        var found = list._refresh(text);
        for (var i = found.length; i in list; i++) { if (hasOwn(list, i)) delete list[i]; }
        copy(found, list);
        list.size = found.length;
      }
      function items(text) {
        var out = [];
        var parts = text.split(',');
        for (var i = 0; i < parts.length; i++) if (parts[i]) out.push(new Item(parts[i]));
        return out;
      }
      exports.names = function (text) {
        var list = new List(items);
        var out = [];
        update(list, text);
        for (var i = 0; i <= list.size; i++) { var item = list.item(i); out.push(item ? item.name : '-'); }
        update(list, 'z');
        out.push(String(list.size), list.item(0).name, String(list.item(1) === null));
        return out.join(' ');
      };
      exports.owns = function (text, index) { return hasOwn(items(text), index); };`,
  } }], `
import { names, owns } from 'live';
export function main(): string { return [names('a,b,,c'), names(''), names('q')].join('|'); }
export function own(): string { return [0, -0, 1, 2, -1, 0.5, NaN, Infinity].map(index => String(owns('a,b', index))).join(); }
`, ['--compile-package', 'live']);
});

test('names taken off built-in objects and instances of unrelated classes match Node.js', async t => {
  await matchesNode(t, [], `
const { raw } = String;
const { floor, PI: pi, max } = Math;
const { stringify } = JSON;
const DIGITS = raw\`\\p{Nd}\`;
const NUMBER = new RegExp(raw\`^\${DIGITS}+(?:\\.\${DIGITS}+)?$\`, 'u');
class Animal { constructor(readonly name: string) {} }
class Dog extends Animal {}
class Rock { constructor(readonly weight: number) {} weigh(): string { return 'rock' + this.weight; } }
const describe = (value: Animal | undefined): string => {
  if ((value as unknown) instanceof Rock) return 'rock';
  return value instanceof Dog ? 'dog ' + value.name : value instanceof Animal ? 'animal' : 'none';
};
export function taken(): string {
  const { keys } = Object;
  return [NUMBER.test('12.5'), NUMBER.test('x'), floor(pi), max(1, 7), stringify({ floor: floor(2.5) }), keys({ a: 1, b: 2 }).join()].join();
}
export function unrelated(): string {
  return [describe(new Dog('d')), describe(new Animal('a')), describe(undefined), new Rock(2).weigh()].join();
}
`, []);
});

// A class of the program (or of a package's typed source) named as the compiler names its own
// handle of a shared array.
test('a class named like a shared collection keeps its own members', async t => {
  await matchesNode(t, [], `
class SharedArray1 { items: string[] = []; add(text: string): this { this.items.push(text); return this; } }
class Holder { list: number[] = []; }
export function main(): string {
  const holder = new Holder();
  const list = holder.list;
  list.push(1);
  holder.list.push(2);
  const other = [holder.list, list];
  other[0]!.push(3);
  return new SharedArray1().add('a').add('b').items.join() + list.join() + String(holder.list === list);
}
`, []);
});

test('searches of arrays holding objects among strings and numbers match Node.js', async t => {
  await matchesNode(t, [], `
class Item { readonly nested: (Item | string | number)[] = []; constructor(readonly name: string) {} }
class Leaf extends Item { get place(): number { return holder.nested.indexOf(this); } }
const holder = new Item('holder');
export function main(): string {
  const [one, two, leaf] = [new Item('1'), new Item('1'), new Leaf('leaf')];
  const list: (Item | string | number)[] = [one, 'a', NaN, 3, one, leaf, 'a'];
  const maybe: (Item | string | null)[] = [null, one, 'b', null];
  const open: (Item | number | undefined)[] = [undefined, NaN, two];
  holder.nested.push('x', 2, leaf);
  return [list.indexOf(one), list.lastIndexOf(one), list.indexOf(two), list.includes(leaf), list.indexOf('a', 2), list.includes(NaN), list.indexOf(NaN),
    list.indexOf(3), maybe.indexOf(null), maybe.lastIndexOf(null), maybe.indexOf(one), maybe.includes(two), maybe.indexOf('b'),
    open.includes(undefined), open.includes(NaN), open.indexOf(two), open.includes(one), leaf.place, holder.nested.includes(2)].join();
}
`, []);
});

// A method no code of the program can call does not stop it; one a caller can reach does.
const DUCK = `
class Other { constructor(readonly size: number) {} }
class Kept {
  constructor(readonly size: number) {}
  asOther(): Other { return this as unknown as Other; }
  twice(): number { return this.asOther().size * 2; }
  double(): number { return this.size * 2; }
}`;
test('a method nothing can call is left out where it cannot be converted', async t => {
  await matchesNode(t, [], `${DUCK}
const sizeOf = (value: Other | undefined): number => {
  if (value instanceof Kept) { return value.asOther().size; } else if (value) return value.size;
  return -1;
};
export function main(): string { return [new Kept(4).double(), sizeOf(new Other(1)), sizeOf(undefined)].join(); }
`, []);
});

test('a method a caller can reach still fails with its reason', t => {
  for (const reached of ['export function main(): number { return new Kept(4).twice(); }', 'export function main(): Kept { return new Kept(4); }',
    "export function main(key: 'asOther'): number { return new Kept(4)[key]().size; }"]) {
    const { write, compile } = workspace(t, []);
    write('entry.ts', `${DUCK}\n${reached}\n`);
    const result = compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /a cast through unknown to another type is unsupported|computed|key/u);
  }
});

// A shared array given where a read-only array of a wider type is expected is copied only where
// no code could tell the copy from the array.
test('shared arrays read as arrays of a wider type match Node.js', async t => {
  await matchesNode(t, [], `
class Item { readonly kids: (Item | string)[] = []; constructor(readonly name: string) {} }
function collect(nodes: readonly (Item | string)[], out: Item[] = []): Item[] {
  for (const node of nodes) { if (typeof node === 'string') continue; out.push(node); collect(node.kids, out); }
  return out;
}
class Doc { readonly nodes: readonly Item[]; constructor(readonly root: Item) { this.nodes = [root]; }
  all(): Item[] { return collect(this.nodes); } }
const size = (list: readonly (number | undefined)[]): number => list.filter(item => item !== undefined).length;
export function main(): string {
  const root = new Item('a'); root.kids.push('t', new Item('b')); 
  const kids = root.kids; kids.push(new Item('c'));
  const doc = new Doc(root); const seen = doc.all(); const same = seen; same.push(root);
  const numbers = [1, 2, 3]; const total = size(numbers);
  return doc.all().map(item => item.name).join() + root.kids.length + seen.length + total + numbers.join();
}
`, []);
});

test('an array changed while it is read as a wider type is refused', t => {
  const { write, compile } = workspace(t, []);
  write('entry.ts', `
const numbers: number[] = [1];
function grow(list: readonly (number | string)[]): number { numbers.push(2); return list.length; }
export function main(): number { return grow(numbers); }
`);
  const result = compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /expected array<union<f64;text>>/u);
});

test('own keys of shared dictionaries and arrays match Node.js', async t => {
  await matchesNode(t, [], `
interface Holder { table: Record<string, number>; list: number[] }
export function main(): string {
  const holder: Holder = { table: { a: 1 }, list: [5] };
  const table = holder.table;
  const list = holder.list;
  table.b = 2;
  list.push(6);
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(holder.table, key);
  const at = (index: number): boolean => Object.prototype.hasOwnProperty.call(holder.list, index);
  delete holder.table.a;
  return [has('a'), has('b'), has('toString'), at(1), at(2), at(0.5), table === holder.table, list === holder.list].join();
}
`, []);
});

test('methods of a class nothing makes an object of never run', async t => {
  const source = made => `
class Base { size = 1; twice(): number { return this.size * 2; } }
class Real extends Base { extra = 3; }
class Unmade extends Base { other(): Date { return this as unknown as Date; } more(): number { return this.other().getTime(); } }
const read = (value: Base): number => value instanceof Unmade ? value.more() : value.twice();
export function main(): string { return [read(new Base()), read(new Real())${made}].join(); }
`;
  await matchesNode(t, [], source(''), []);
  // (Naming the class makes no object of it.)
  await matchesNode(t, [], source(', [Unmade].length'), []);
  for (const made of [', read(new Unmade())', ', read(new (class extends Unmade {})())']) {
    const { write, compile } = workspace(t, []);
    write('entry.ts', source(made));
    const result = compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /a cast through unknown to another type is unsupported|unsupported/u);
  }
});

test('literals indexed where they are written match Node.js when their kind is shared', async t => {
  await matchesNode(t, [], `
class Box { list: string[] = []; }
export function main(): string {
  const box = new Box(); const list = box.list; list.push('a'); box.list.push('b');
  const at = list.length - 1;
  const end = 'x-->y'.indexOf(['?>', '-->', ']]>'][at]!, 0 + [2, 4, 9][0]!);
  const made = (): string[] => [String(at), 'z'];
  return [end, ['p', 'q'][at]!, ['p', 'q'][5] ?? 'none', made()[1]!, ['r', 's'].concat(list)[2]!, (['m', 'n'] as const)[0], String(list === box.list)].join();
}
`, []);
});

test('functions nothing reaches are left out through the modules that name them', async t => {
  const modules = {
    'fast.ts': `
export class Declined extends Error {}
export class Fast { constructor(readonly name: string) {} asSlow(): Slow { return this as unknown as Slow; } }
export class Slow { constructor(readonly name: string) {} shout(): string { return this.name.toUpperCase(); } }
const wrap = (text: string) => new Fast(text);
export function fast(text: string): Slow { return wrap(text).asSlow(); }
export function plain(text: string): string { return text.trim(); }
`,
    'native.ts': `
import { Declined, plain, Slow } from './fast';
export { Fast, fast } from './fast';
export const quick = (text: string): Slow => { if (plain(text) !== text) return new Slow(plain(text)); throw new Declined('no'); };
`,
  };
  await matchesNode(t, [], `
import { Fast, quick, fast } from './native';
import { Declined, Slow } from './fast';
const unused = (): string => fast('x').name;
const describe = (value: Slow): string => { if (value instanceof Fast) return value.asSlow().name; return value.shout(); };
export function main(): string {
  try { return describe(quick(' a ')) + describe(quick('b')); } catch (error) { return error instanceof Declined ? describe(new Slow('c')) : 'other'; }
}
`, [], modules);
});

test('shorthand properties hold the value TypeScript narrowed a nullable local to', async t => {
  await matchesNode(t, [], `
const find = (list: string[], at: number): string | null | undefined => at < 0 ? null : list[at];
const show = (value: { id: string; n?: number | null }): string => \`\${value.id}:\${String(value.n)}\`;
const num = (at: number): number | null | undefined => at < 0 ? null : at > 1 ? undefined : at;
export function main(): string {
  const out: string[] = [];
  for (let at = -1; at < 3; at++) {
    const id = find(['a', ''], at);
    const n = num(at);
    if (id == null) { out.push(String(id) + JSON.stringify({ n })); continue; }
    out.push(show({ id, n }), JSON.stringify({ id }));
    const held: Record<string, unknown> = { id };
    out.push(String(held.id));
    if (n !== null && n !== undefined) out.push(show({ id, n }));
    if (n !== null) out.push(JSON.stringify({ n }));
    if (n !== undefined) out.push(JSON.stringify({ n }));
  }
  return out.join('|');
}
`, []);
});

test('a Map of a wider value type is made from mapped pairs', async t => {
  await matchesNode(t, [], `
interface Rel { id: string; type: string; mode: 'Internal' | 'External' }
type Input = Omit<Rel, 'id'> & { id?: string };
const build = (map: ReadonlyMap<string, Input>): string => Array.from(map).map(([id, rel]) => \`\${id}=\${rel.type}/\${rel.mode}/\${rel.id ?? '-'}\`).join();
const parse = (text: string): Rel[] => text.split(' ').map(id => ({ id, type: id.toUpperCase(), mode: id === 'a' ? 'External' : 'Internal' }));
export function main(): string {
  const rels = parse('a b a');
  return build(new Map(rels.map(item => [item.id, item]))) + build(new Map([['x', { type: 'T', mode: 'Internal' }]])) + build(new Map(rels.map(item => [item.id, item] as const)));
}
`, []);
});

test('a rewritten class in one module keeps what other rewrites made of the others', async t => {
  await matchesNode(t, [], `
import { Counted } from './counted';
import { pattern } from './words';
export function main(): string {
  const map = new Counted();
  map.set('a', '1').set('b', '2');
  return [map.size, map.changes, pattern.source, pattern.test('x-y')].join();
}
`, [], {
    'counted.ts': `
export class Counted extends Map<string, string> {
  changes = 0;
  override set(key: string, value: string): this { this.changes = (this.changes ?? 0) + 1; return super.set(key, value); }
}
`,
    'words.ts': `
const { raw } = String;
const { PI, floor } = Math;
const SIGN = raw\`[\\-\\u2212]\`;
export const pattern = new RegExp(\`x\${SIGN}y|\${floor(PI)}\`, 'u');
`,
  });
});
