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
    ['generic', 'class Bag<V> extends Map<string, V> {}\nexport function f(): number { return new Bag<number>().size; }',
      /a generic class extending Map is unsupported/u],
    ['type arguments', 'class Bag extends Set {}\nexport function f(): number { return new Bag().size; }',
      /a class extending Set needs its type arguments/u],
    ['used as a Map', bag + 'function size(m: Map<string, number>): number { return m.size; }\nexport function f(): number { return size(new Bag()); }',
      /cannot be used as a built-in Map/u],
    ['Object members', 'class Ids extends Set<number> {}\nexport function f(): boolean { return new Ids([1]).hasOwnProperty("size"); }',
      /hasOwnProperty of a class extending Set is unsupported/u],
    ['forEach thisArg', bag + 'export function f(): number { let n = 0; new Bag().forEach(() => { n++; }, {}); return n; }',
      /forEach of a class extending Map takes no thisArg/u],
    ['instanceof unknown', bag + 'export function f(x: unknown): boolean { return x instanceof Map; }',
      /instanceof Map of a value that may be an instance of a class extending Map is unsupported/u],
    ['adder before fields', tags.replace('{ add', '{ seen = 0; add') + 'export function f(): number { return new Tags(["A"]).size; }',
      /would add these entries through the overridden add of Tags/u],
    ['adder from super', tags.replace('{ add', '{ constructor(xs: string[]) { super(xs); } add') + 'export function f(): number { return new Tags(["A"]).size; }',
      /would add these entries through the overridden add of Tags/u],
    ['local type arguments', 'export function f(): number { type Row = { n: number }; class Rows extends Set<Row> {} return new Rows().size; }',
      /must name module-level types/u],
    ['WeakMap', 'class W extends WeakMap<object, number> {}\nexport function f(): number { return 1; }',
      /subclassing the built-in WeakMap is unsupported/u],
    ['Promise', 'class P extends Promise<number> {}\nexport function f(): number { return 1; }',
      /subclassing the built-in Promise is unsupported/u],
  ]);
});
