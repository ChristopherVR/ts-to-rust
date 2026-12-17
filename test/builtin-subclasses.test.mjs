import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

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
      /forEach of a class extending Map takes a thisArg only for an arrow function callback/u],
    ['instanceof unknown', bag + 'export function f(x: unknown): boolean { return x instanceof Map; }',
      /instanceof Map of a value that may be an instance of a class extending Map is unsupported/u],
    ['adder before fields', tags.replace('{ add', '{ seen = 0; add') + 'export function f(): number { return new Tags(["A"]).size; }',
      /would add these entries through the overridden add of Tags/u],
    ['adder from super', tags.replace('{ add', '{ constructor(xs: string[]) { super(xs); } add') + 'export function f(): number { return new Tags(["A"]).size; }',
      /would add these entries through the overridden add of Tags/u],
    ['local type arguments', 'export function f(): number { type Row = { n: number }; class Rows extends Set<Row> {} return new Rows().size; }',
      /must name module-level types/u],
    ['WeakMap as a WeakMap', 'class W extends WeakMap<object, number> {}\nfunction g(m: WeakMap<object, number>): boolean { return m.has({}); }\nexport function f(): boolean { return g(new W()); }',
      /cannot be used as a built-in WeakMap$/mu],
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
