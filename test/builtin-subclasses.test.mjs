import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

// Classes extending Map and Set (src/builtin-subclasses.mjs): overriding, `super` calls,
// construction through an overridden `set`/`add`, live iteration while entries change,
// SameValueZero keys and compaction after many deletions.
test('classes extending Map and Set match JavaScript', async t => {
  await compareStrings(t, `class Counter extends Map<string, number> {
  total = 0;
  bump(word: string): this {
    this.total++;
    return this.set(word, (this.get(word) ?? 0) + 1);
  }
}
class Tags extends Set<string> {
  add(value: string): this { return super.add(value.toLowerCase()); }
}
class Ids extends Set<number> {}
class Logged extends Counter {
  log: string[] = [];
  set(key: string, value: number): this {
    this.log.push(\`\${key}<-\${value}\`);
    return super.set(key, value);
  }
}

export function basic(): string {
  const c = new Counter();
  c.bump('a').bump('b').bump('a');
  const out: string[] = [];
  for (const [k, v] of c) out.push(\`\${k}=\${v}\`);
  c.forEach((v, k, m) => out.push(\`\${k}:\${v}:\${m.size}\`));
  out.push(String(c.total), String(c.has('a')), String(c.delete('a')), String(c.delete('zz')), String(c.size));
  out.push([...c.keys()].join(','), String([...c].length), String(c), \`\${c instanceof Map} \${c instanceof Counter}\`);
  return out.join(' ');
}

export function live(): string {
  const c = new Counter([['x', 1], ['y', 2]]);
  const out: string[] = [];
  for (const [k] of c) {
    out.push(k);
    if (k === 'x') { c.delete('y'); c.set('z', 3); c.delete('x'); c.set('x', 9); }
    if (out.length > 10) break;
  }
  const s = new Ids([1, 2, 3]);
  s.forEach(v => { out.push(String(v)); if (v === 1) { s.delete(2); s.add(4); } if (v === 4) s.clear(); if (v === 3) s.add(5); });
  return out.join(',') + ' ' + s.size;
}

export function sets(): string {
  const t = new Tags(['A', 'b']);
  t.add('B').add('C');
  const ids = new Ids([-0, 0, NaN, NaN, 1]);
  const keys = [...ids.keys()].map(v => Object.is(v, -0) ? '-0' : String(v));
  return \`\${[...t].join('|')} \${t.size} \${t.has('c')} \${[...t.entries()].map(e => e.join('=')).join(';')} \${keys.join(',')} \${ids.size} \${ids.has(NaN)}\`;
}

export function overrides(): string {
  const l = new Logged();
  l.bump('q').bump('q');
  l.set('r', 5);
  return \`\${l.log.join(' ')} \${l.total} \${l.get('q')} \${l instanceof Counter} \${l instanceof Map} \${[...l.values()].join('+')}\`;
}

export function churn(): string {
  const c = new Counter();
  for (let i = 0; i < 100; i++) c.set('k' + i, i);
  for (let i = 0; i < 95; i++) c.delete('k' + i);
  c.set('k0', -1);
  let s = 0;
  for (const v of c.values()) s += v;
  const m = new Map(c);
  return \`\${c.size} \${s} \${[...c.keys()].join(',')} \${m.size} \${Array.from(c).length}\`;
}
`, ['basic', 'live', 'sets', 'overrides', 'churn']);
});

// Constructors taking entries, other iterables as entries, class expressions, classes in
// functions, stored iterators, -0 keys and `instanceof Map`.
test('classes extending Map and Set: constructors, iterators and instanceof match JavaScript', async t => {
  await compareStrings(t, `class Registry extends Map<string, number[]> {
  readonly label: string;
  constructor(label: string, entries?: [string, number[]][]) {
    super(entries);
    this.label = label;
  }
  add(key: string, n: number): void {
    const list = this.get(key);
    if (list) list.push(n); else this.set(key, [n]);
  }
  describe(): string {
    return \`\${this.label}:\` + [...this].map(([k, v]) => \`\${k}=\${v.join('/')}\`).join(',');
  }
}
const Bag = class extends Set<number> {
  sum(): number { let s = 0; for (const v of this) s += v; return s; }
};
class Grid extends Map<number, string> {}

export function ctor(): string {
  const r = new Registry('r', [['a', [1]]]);
  r.add('a', 2);
  r.add('b', 3);
  const fromMap = new Grid(new Map([[1, 'x'], [2, 'y']]));
  const fromGen = new Bag(new Set([3, 4, 3]));
  return \`\${r.describe()} \${r.size} \${fromMap.get(2)} \${fromGen.sum()} \${fromGen.size}\`;
}

export function local(): string {
  class Cache extends Map<string, string> {
    hits = 0;
    lookup(k: string): string { const v = this.get(k); if (v !== undefined) this.hits++; return v ?? '-'; }
  }
  const c = new Cache([['a', 'A']]);
  return \`\${c.lookup('a')} \${c.lookup('b')} \${c.hits} \${c instanceof Cache} \${c instanceof Map}\`;
}

export function iterators(): string {
  const g = new Grid([[1, 'a'], [2, 'b'], [3, 'c']]);
  const it = g.keys();
  const first = it.next();
  g.delete(2);
  g.set(4, 'd');
  const rest: number[] = [];
  for (let r = it.next(); !r.done; r = it.next()) rest.push(r.value);
  g.clear();
  const empty = [...g.entries()].length;
  g.set(-0, 'z');
  let only = 1; for (const k of g.keys()) only = k;
  return \`\${first.value} \${rest.join(',')} \${empty} \${Object.is(only, -0)} \${g.get(0)}\`;
}

function total(m: Grid): string {
  return m instanceof Map ? \`map\${m.size}\` : 'other';
}
export function tests(): string {
  const g = new Grid([[1, 'a']]);
  const plain = new Map<number, string>();
  return \`\${total(g)} \${plain instanceof Map} \${g instanceof Grid}\`;
}
`, ['ctor', 'local', 'iterators', 'tests']);
});

// An instance made while the modules load is rebuilt with its entries.
test('module constants holding instances of classes extending Map match JavaScript', async t => {
  await compareStrings(t, `class Counter extends Map<string, number> {
  bump(k: string): number { const n = (this.get(k) ?? 0) + 1; this.set(k, n); return n; }
}
const shared = new Counter();
const seeded = new Counter([['a', 1]]);
export function moduleLevel(): string {
  shared.bump('x'); shared.bump('x');
  seeded.bump('a');
  return \`\${shared.get('x')} \${seeded.get('a')} \${seeded.size}\`;
}
`, ['moduleLevel']);
});

test('classes extending Map and Set fail closed where they would differ', async t => {
  const bag = 'class Bag extends Map<string, number> {}\n';
  const tags = 'class Tags extends Set<string> { add(value: string): this { return super.add(value.toLowerCase()); } }\n';
  await rejects(t, [
    ['type arguments', 'class Bag extends Set {}\nexport function f(): number { return new Bag().size; }',
      /a class extending Set needs its type arguments/u],
    ['used as a Map', bag + 'export function f(): number { const all: Map<string, number>[] = [new Bag()]; return all.length; }',
      /cannot be used as a built-in Map/u],
    ['Object members', 'class Ids extends Set<number> {}\nexport function f(): boolean { return new Ids([1]).hasOwnProperty("size"); }',
      /hasOwnProperty of a class extending Set is unsupported/u],
    ['forEach thisArg', bag + 'export function f(): number { let n = 0; new Bag().forEach(function () { n++; }, {}); return n; }',
      /forEach of a class extending Map takes a thisArg only for an arrow function or a callback parameter/u],
    ['held as unknown', bag + 'export function f(): boolean { const x: unknown = new Bag(); return x instanceof Map; }',
      /a dynamic value cannot hold an object of a class with symbol-keyed members/u],
    ['a Map in a tuple', bag + 'export function f(): number { const all: [Map<string, number>, number] = [new Bag(), 1]; return all[0].size; }',
      /cannot be used as a built-in Map here: it may reach an element of/u],
    ['a type parameter of a class', bag + 'class Box<T> { constructor(public value: T) {} }\nexport function f(): number { const b = new Box<Map<string, number>>(new Bag()); return b.value.size; }',
      /cannot be used as a built-in Map/u],
    ['a Map of other types', bag + 'interface Holder { m: Map<string, number | string> }\nexport function f(): number { const h: Holder = { m: new Bag() }; return h.m.size; }',
      /cannot be used as a built-in Map here: it may be stored as Map<string, number \| string>, a Map of other types/u],
    ['printed', bag + 'export function f(): void { console.log(new Bag([["a", 1]])); }',
      /an object of a class extending Map/u],
    ['adder before fields', tags.replace('{ add', '{ seen = 0; add') + 'export function f(): number { return new Tags(["A"]).size; }',
      /would add these entries through the overridden add of Tags/u],
    ['adder from super', tags.replace('{ add', '{ constructor(xs: string[]) { super(xs); } add') + 'export function f(): number { return new Tags(["A"]).size; }',
      /would add these entries through the overridden add of Tags/u],
    ['local type arguments', 'export function f(): number { type Row = { n: number }; class Rows extends Set<Row> {} return new Rows().size; }',
      /must name module-level types/u],
    ['Promise', 'class P<K> extends Promise<number> { k?: K; }\nexport function f(): number { return 1; }',
      /P must be generic in its value, as class P<T> extends Promise<T>, or name one value type/u],
  ]);
});

// Generic subclasses, a `get` narrowing its result (a default map), the ES2025 Set methods,
// `forEach`'s thisArg for arrow functions, and `instanceof Map` of an instance of a class from
// another module.
test('generic classes extending Map and Set and default maps match JavaScript', async t => {
  await compareStrings(t, `import { Grid, make } from './grid';
class DefaultMap<K, V> extends Map<K, V> {
  constructor(private readonly make: (key: K) => V) { super(); }
  get(key: K): V {
    let v = super.get(key);
    if (v === undefined) { v = this.make(key); this.set(key, v); }
    return v;
  }
}
class Totals extends Map<string, number> {
  get(key: string): number { return super.get(key) ?? 0; }
}
class Bag<T> extends Set<T> {
  addAll(xs: T[]): this { for (const x of xs) this.add(x); return this; }
}
class Counter<K> extends Map<K, number> {
  bump(k: K): number { const n = (this.get(k) ?? 0) + 1; this.set(k, n); return n; }
}
class Words extends Counter<string> {}
const shared = new Counter<string>([['q', 1]]);

export function generic(): string {
  const m = new DefaultMap<string, number>(k => k.length);
  const sum = m.get('abc') + m.get('xy');
  m.set('xy', 10);
  const n = new DefaultMap<number, string>(() => 'x');
  n.get(-0); n.get(NaN); n.get(NaN);
  const keys = [...n.keys()].map(k => Object.is(k, -0) ? '-0' : String(k));
  const b = new Bag<string>().addAll(['a', 'b', 'a']);
  const nb = new Bag<number>([-0, 0, 1]);
  const w = new Words(); w.bump('x'); w.bump('x');
  const totals = new Totals();
  totals.set('a', totals.get('a') + 2);
  shared.bump('q');
  return \`\${sum} \${m.get('xy')} \${[...m].map(([k, v]) => k + v).join(',')} \${keys.join(',')} \${b.size} \${[...b].join('')} \${nb.size} \${w.get('x')} \${w instanceof Map} \${w instanceof Counter} \${totals.get('a')} \${totals.get('b')} \${shared.get('q')}\`;
}

function kind(m: Grid): string { return m instanceof Map ? 'map' : 'other'; }
export function modules(): string {
  const g = new Grid([[1, 'a']]);
  let n = 0;
  const self = { k: 2 };
  g.forEach((v, k) => { n += k; }, self);
  g.forEach(v => { n += v.length; }, undefined);
  const b = make();
  return \`\${kind(g)} \${b instanceof Set} \${n}\`;
}
`, ['generic', 'modules'], { 'grid.ts': `export class Grid extends Map<number, string> {}
export class Bag extends Set<number> {}
export function make(): Bag { return new Bag([1, 2]); }
` });
});

test('the ES2025 Set methods of a class extending Set match JavaScript', async t => {
  await compareStrings(t, `class Tags extends Set<string> { label = 'tags'; }
class Ids<T> extends Set<T> {}
export function operations(): string {
  const t = new Tags(['a', 'b', 'c', 'd']);
  const small = new Set(['c', 'a']);
  const big = new Set(['e', 'd', 'c', 'b', 'a', 'z']);
  const show = (s: Set<string>) => [...s].join('');
  return \`\${show(t.union(small))} \${show(t.intersection(small))} \${show(t.intersection(big))} \${show(t.difference(small))} \${show(t.symmetricDifference(new Set(['z', 'a'])))} \${t.isSubsetOf(big)} \${t.isSupersetOf(small)} \${t.isDisjointFrom(new Set(['q']))} \${t.isDisjointFrom(small)}\`;
}
export function generic(): string {
  const ids = new Ids<number>([3, 1, 2]);
  const u = ids.union(new Set([0, 4]));
  return \`\${[...u].join(',')} \${ids.isSubsetOf(new Set([1, 2, 3]))}\`;
}
`, ['operations', 'generic'], { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true, target: 'ESNext', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] }) });
});

test('classes extending WeakMap and WeakSet match JavaScript', async t => {
  await compareStrings(t, `class Node1 { constructor(public name: string) {} }
class Labels extends WeakMap<Node1, string> {
  count = 0;
  label(n: Node1): string { this.count++; return this.get(n) ?? \`?\${n.name}\`; }
}
class Seen extends WeakSet<Node1> {
  add(n: Node1): this { n.name += '!'; return super.add(n); }
}
class Cache<K extends object, V> extends WeakMap<K, V> {
  get(key: K): V | undefined { return super.get(key); }
}
export function weak(): string {
  const a = new Node1('a'), b = new Node1('b');
  const l = new Labels([[a, 'A']]);
  l.set(b, 'B').delete(a);
  const s = new Seen([a]);
  s.add(b);
  const c = new Cache<Node1, number>();
  c.set(a, 1);
  return \`\${l.label(a)} \${l.label(b)} \${l.count} \${l.has(b)} \${s.has(a)} \${s.has(b)} \${a.name} \${b.name} \${l instanceof WeakMap} \${s instanceof WeakSet} \${String(l)} \${c.get(a)} \${c.get(b)}\`;
}
`, ['weak']);
});

// Instances stored where a Map, Set or WeakMap type is declared, which also hold built-in ones:
// calls through the place run the overrides, and `instanceof` tells the classes apart
// (src/builtin-slots.mjs).
test('instances of classes extending Map stored in Map fields match JavaScript', async t => {
  await compareStrings(t, `class Idx extends Map<string, string> {
  #n: Map<string, string> | undefined; log = '';
  override set(k: string, v: string): this { this.#n = undefined; this.log += '+' + k; return super.set(k, v); }
  override delete(k: string): boolean { this.#n = undefined; return super.delete(k); }
  override clear(): void { this.#n = undefined; super.clear(); }
  look(p: string): string | undefined {
    let i = this.#n;
    if (!i) { i = new Map<string, string>(); for (const [n, c] of this) { const k = n.toLowerCase(); if (!i.has(k)) i.set(k, c); } this.#n = i; }
    return i.get(p.toLowerCase());
  }
}
interface Types { defaults: Map<string, string>; overrides: Map<string, string> }
function parse(x: string | undefined): Types {
  const defaults = new Map<string, string>(); const overrides = new Idx();
  if (!x) return { defaults, overrides };
  for (const p of x.split(',')) { overrides.set('/' + p, p.length + ''); defaults.set(p, '1'); }
  return { defaults, overrides };
}
function plain(): Types { const overrides = new Map([['/Q', 'q'], ['/r', 'r']]); return { defaults: new Map(), overrides }; }
function find(t: Types, p: string): string | undefined {
  const e = t.overrides.get(p); if (e) return 'e' + e;
  if (t.overrides instanceof Idx) return 'i' + t.overrides.look(p);
  for (const [n, c] of t.overrides) if (n.toLowerCase() === p.toLowerCase()) return 'p' + c;
  return undefined;
}
function build(t: Types): string { return Array.from(t.defaults).map(([a, b]) => a + b).join() + ';' + Array.from(t.overrides).map(([a, b]) => a + b).join(); }
export function f(): string {
  const t = parse('Ab,Cde'); const u = plain(); const out: string[] = [];
  for (const x of [t, u, parse(undefined)]) {
    out.push(String(find(x, '/ab')), String(find(x, '/Ab')), String(find(x, '/q')), build(x));
    x.overrides.set('/q', 'new'); out.push(String(find(x, '/Q')), String(x.overrides.size), String(x.overrides instanceof Map), String(x.overrides instanceof Idx), String(x.defaults instanceof Map));
    x.overrides.delete('/q'); out.push([...x.overrides.keys()].join('|'), [...x.overrides.values(), ...x.defaults.values()].join('|'));
    if (x.overrides instanceof Idx) out.push(x.overrides.log);
    x.overrides.clear(); out.push(String(x.overrides.size));
  }
  return out.join(' ');
}
`, ['f']);
});

test('instances stored as a Map across modules, classes and callbacks match JavaScript', async t => {
  const modules = {
    'm2lib.ts': `import { plainTypes } from './m2base';
import type { Types } from './m2base';
export class Idx extends Map<string, number> { sets = 0; override set(k: string, v: number): this { this.sets++; return super.set(k, v); } }
export async function load(n: number): Promise<Types> {
  if (n === 0) return plainTypes();
  const overrides = new Idx(); overrides.set('n', n);
  return { name: 'idx', overrides };
}
export function make(): Idx { const i = new Idx(); i.set('z', 26); return i; }
`,
    'm2base.ts': `export type Table = Map<string, number>;
export interface Types { name: string; overrides: Table; extra?: Map<string, number> | undefined }
export function plainTypes(): Types { return { name: 'plain', overrides: new Map<string, number>([['p', 1]]), extra: new Map(Object.entries({ q: 2 })) }; }
export function total(m: ReadonlyMap<string, number>): number { let s = 0; m.forEach(v => { s += v; }); for (const v of m.values()) s += v; return s; }
export class Holder { constructor(private readonly held: Map<string, number>, public last?: Map<string, number>) {} get map(): Map<string, number> { return this.held; } swap(m: Map<string, number>): void { this.last = m; } }
`,
  };
  await compareAwaited(t, `import { Idx, load, make } from './m2lib';
import { Holder, total, plainTypes, type Types } from './m2base';
function must<T>(x: T | undefined): T { if (x === undefined) throw new Error('none'); return x; }
interface Src { read(m: Map<string, number>): Map<string, number>; pick: (m: Map<string, number>) => number }
class S implements Src { read(m: Map<string, number>): Map<string, number> { m.set('read', 7); return m; } pick = (m: Map<string, number>): number => m.size; }
const shared: Types = { name: 's', overrides: make() };
const seeded: Types = { name: 's', overrides: new Map([['s', 3]]) };
export async function a(): Promise<string> {
  const out: string[] = [];
  for (const n of [0, 5]) {
    const t = await load(n);
    t.overrides.set('w', 1);
    out.push(t.name, String(total(t.overrides)), String(t.overrides instanceof Idx ? t.overrides.sets : -1), String(t.extra?.size));
  }
  return out.join();
}
export function b(): string {
  const p = plainTypes(); const i = make(); const out: string[] = [];
  const h = new Holder(i); const h2 = new Holder(p.overrides, must(p.extra));
  h.swap(h2.map); out.push(String(h.last === p.overrides), String(h.map === i), String(h.last === h.map), String(h2.last?.get('q')));
  h.map.set('zz', 1); out.push(String(i.sets), String(i.size));
  const s: Src = new S(); const r = s.read(h.map); out.push(String(r === i), String(i.sets), String(s.pick(r)));
  let cur: Map<string, number> = new Map(); cur.set('c', 1); out.push(String(cur.size)); cur = i; out.push(String(cur.size)); cur = new Map(cur); cur.set('d', 1); out.push(String(cur.size), String(i.size), String(cur instanceof Idx));
  const copy: Types = { ...p, overrides: new Map([...p.overrides, ...i]) }; out.push(String(copy.overrides.size), [...copy.overrides].join('|'));
  const { overrides, name } = copy; overrides.delete('z'); out.push(name, String(copy.overrides.size));
  const cb = [1, 2].map(k => { const m: Map<string, number> = k === 1 ? i : new Map(); m.set('cb', k); return m.size; }); out.push(cb.join('/'));
  shared.overrides.set('m', 1); seeded.overrides.set('m', 1); out.push(String(shared.overrides.size), String(seeded.overrides.size), String(shared.overrides instanceof Idx), String(seeded.overrides instanceof Idx));
  return out.join();
}
export function live(): string {
  const t: Types = { name: 'l', overrides: new Map([['a', 1], ['b', 2]]) }; const u: Types = { name: 'u', overrides: make() };
  const out: string[] = [];
  for (const x of [t, u]) for (const [k, v] of x.overrides) { out.push(k + v); if (k === 'a') { x.overrides.delete('b'); x.overrides.set('c', 3); } }
  return out.join() + u.name;
}
`, ['a', 'b', 'live'], modules);
});

// Fields of Set, ReadonlySet, WeakMap and optional Map types, and a generic class.
test('instances of classes extending Set and WeakMap stored as built-ins match JavaScript', async t => {
  await compareStrings(t, `class Tags extends Set<string> { override add(v: string): this { return super.add(v.toLowerCase()); } }
class Dflt<K, V> extends Map<K, V> { constructor(readonly mk: () => V) { super(); } need(k: K): V { let v = this.get(k); if (v === undefined) { v = this.mk(); this.set(k, v); } return v; } }
interface Node1 { id: number }
class Lab extends WeakMap<Node1, string> { n = 0; override set(k: Node1, v: string): this { this.n++; return super.set(k, v); } }
interface Doc { tags: Set<string>; ro: ReadonlySet<string>; by?: Map<string, number[]>; labels: WeakMap<Node1, string> }
function mk(k: number): Doc {
  const d: Doc = k ? { tags: new Tags(), ro: new Set(['r']), labels: new Lab() } : { tags: new Set(), ro: new Tags(['X']), labels: new WeakMap() };
  if (k) d.by = new Dflt<string, number[]>(() => []); else d.by = new Map([['z', [1]]]);
  return d;
}
function keep(s: Set<string>): Set<string> { return s; }
export function f(): string {
  const out: string[] = [];
  for (const k of [0, 1]) {
    const d = mk(k); d.tags.add('A').add('b'); const n = { id: 1 }; d.labels.set(n, 'L');
    out.push([...d.tags].join('|'), [...d.ro].join('|'), String(d.ro.has('x')), String(d.labels.get(n)), String(d.labels.has({ id: 1 })));
    d.by?.set('y', [2]); if (d.by instanceof Dflt) { d.by.need('q').push(1, 2); }
    d.by?.get('y')?.push(9);
    if (d.by) for (const [a, b] of d.by) out.push(a + b.join('+'));
    if (d.labels instanceof Lab) out.push(String(d.labels.n));
    const s = keep(d.tags); out.push(String(s === d.tags), String(s instanceof Tags), s instanceof Set ? 'set' : '');
    const it = d.tags.values(); out.push(String(it.next().value));
    out.push([...d.tags.entries()].map(e => e.join('=')).join(';'), String(d.tags.size));
  }
  return out.join();
}
`, ['f']);
});

// Several classes in one place, some of them generic, one narrowing the result of `get`.
test('instances of several classes extending Map stored in one field match JavaScript', async t => {
  await compareStrings(t, `class Bag extends Map<string, number> { extra = 1; }
class Other extends Map<string, number> { override set(k: string, v: number): this { return super.set(k + '!', v); } }
class Def<K, V> extends Map<K, V> { constructor(readonly d: V) { super(); } override get(k: K): V { const v = super.get(k); if (v === undefined) { this.set(k, this.d); return this.d; } return v; } twice(k: K): V[] { return [this.get(k), this.get(k)]; } }
class Def2 extends Def<string, number> { override get(k: string): number { return super.get(k) + 100; } }
interface A { m: Map<string, number>; id: number }
const mk = (n: number): A => ({ id: n, m: n === 0 ? new Bag() : n === 1 ? new Other() : n === 2 ? new Def<string, number>(42) : n === 3 ? new Def2(1) : new Map() });
export function f(): string { const out: string[] = []; for (let i = 0; i < 5; i++) { const a = mk(i); a.m.set('k', 2); out.push(String(a.m.get('k')), String(a.m.get('q')), [...a.m].join('|'), String(a.m.size));
 if (a.m instanceof Def) out.push('D' + a.m.twice('w').join('/') + a.m.get('v')); if (a.m instanceof Other || a.m instanceof Bag) out.push('OB'); }
 const p = new Def2(5); const n: number = p.get('x') + 1; out.push(String(n)); return out.join(); }

class Plain extends Map<string, string> { n = 0; }
function is<T>(x: T): boolean { return x instanceof Map; }
export function generic(): string { return \`\${is(new Plain())}\${is(new Map([['a', 1]]))}\${is(1)}\`; }
`, ['f', 'generic']);
});

// A Map whose values are made when first read: overriding iterators and `forEach`, which passes its
// thisArg on, as every reader of the Map sees them.
test('a class extending Map overrides its iterators and forEach', async t => {
  await compareStrings(t, `
class Parts extends Map<string, number> {
  private readonly pending = new Map<string, () => number>();
  log: string[] = [];
  defer(name: string, make: () => number): void { super.set(name, -1); this.pending.set(name, make); }
  override get(name: string): number | undefined { const d = this.pending.get(name); if (d) {
    super.set(name, d());
    this.pending.delete(name);
    this.log.push('+' + name);
  } return super.get(name); }
  override set(name: string, v: number): this { this.pending?.delete(name); return super.set(name, v); }
  override delete(name: string): boolean { this.pending.delete(name); return super.delete(name); }
  override clear(): void { this.pending.clear(); super.clear(); }
  private settle(): void { for (const name of [...this.pending.keys()])
    this.get(name); }
  override values(): MapIterator<number> { this.settle(); return super.values(); }
  override entries(): MapIterator<[
    string,
    number
  ]> { this.settle(); return super.entries(); }
  override [Symbol.iterator](): MapIterator<[
    string,
    number
  ]> { return this.entries(); }
  override forEach(callback: (value: number, key: string, map: Map<string, number>) => void, thisArg?: unknown): void { this.settle(); super.forEach(callback, thisArg); }
}
function total(m: Map<string, number>): number { let t = 0; for (const [, v] of m)
  t += v; return t; }
export function f(): string {
  const p = new Parts();
  p.set('z', 1);
  p.defer('a', () => 5);
  p.defer('b', () => 6);
  p.defer('c', () => 7);
  const out: string[] = [String(p.get('a')), p.log.join('')];
  p.delete('c');
  let s = '';
  p.forEach((v, k, m) => { s += k + v + m.size; });
  out.push(s, p.log.join(''));
  p.defer('d', () => 8);
  out.push([...p].join('/'));
  p.defer('e', () => 9);
  out.push([...p.values()].join('/'));
  p.defer('g', () => 10);
  out.push(String(total(p)), String(total(new Map([['q', 2]]))), [...p.keys()].join(''), p.log.join(''));
  const it = p.values();
  out.push(String(it.next().value), String(it.next().value));
  const c = new Map(p);
  out.push(String(c.size), String(c.get('g')), Array.from(p, ([k]) => k).join(''));
  p.clear();
  out.push(String(p.size), String(total(p)));
  return out.join(',');
}
`, ['f']);
});

test('the Map or Set a forEach callback is given is the instance', async t => {
  await compareStrings(t, `
class M extends Map<string, number> {
  extra = 7;
}
class S extends Set<number> {
  tag = 't';
  override forEach(cb: (v: number, w: number, s: Set<number>) => void, self?: unknown): void { super.forEach(cb, self); cb(-1, -1, this); }
  override *values(): SetIterator<number> { yield 0; yield* super.values(); }
}
function size(m: Map<string, number>): number { return m.size + (m instanceof M ? m.extra : 0); }
interface Box {
  all: Map<string, number>;
}
export function f(): string {
  const m = new M([['a', 1]]);
  const out: string[] = [];
  m.forEach((v, k, all) => { out.push(k + v + size(all) + (all === m)); });
  const boxes: Box[] = [];
  m.forEach((_v, _k, all: Map<string, number>) => { boxes.push({ all }); });
  out.push(String(boxes[0]!.all === m), String(size(new Map())));
  const plain = new Map([['q', 1]]);
  plain.forEach((v, k, all) => { out.push(k + v + all.size); });
  const s = new S([3, 4]);
  s.forEach((v, w, all) => { out.push(\`\${v}\${w}\${all.size}\${all.has(3)}\`); });
  out.push([...s.values()].join('+'), [...s].join('+'), s.tag);
  return out.join(',');
}
`, ['f']);
});

test('an overridden forEach takes a callback given the Map', async t => {
  await compareStrings(t, `
class M extends Map<string, number> {
  n = 0;
  override forEach(cb: (v: number, k: string, m: Map<string, number>) => void, thisArg?: unknown): void { this.n++; super.forEach(cb, thisArg); }
}
export function f(): string { const m = new M(); m.set('a', 1); let s = ''; m.forEach((v, k, all) => { s += k + v + all.size; }); return s + m.n; }
`, ['f']);
});
