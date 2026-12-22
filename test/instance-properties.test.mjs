import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

// The own properties of class instances: JSON.stringify, Object.keys, values and entries, `in`.

const CLASSES = `
class Base { kind = 'base'; protected hidden = 1; }
class P extends Base {
  #secret = 2;
  count?: number;
  note: string | undefined;
  nothing: null = null;
  fn = () => 1;
  static s = 5;
  constructor(public name: string, private readonly id: number, public at = new Date(0)) { super(); }
  method() { return this.#secret; }
  get twice() { return this.id * 2; }
}
class Q extends Base { items: number[] = [1, 2]; tags = new Set<string>(); table: Record<string, number> = { a: 1 }; }
class Box<T> { constructor(public value: T) {} }
class AppError extends Error { code = 42; override name = 'AppError'; }
class Other extends Error { constructor(m: string) { super(m); this.name = 'Other'; } }
export function written(): string {
  const p = new P('x', 7);
  const list: Base[] = [p, new Q(), new Base()];
  return [JSON.stringify(p), JSON.stringify(list), JSON.stringify(new Q(), null, 2), JSON.stringify({ p, q: [new Q()] })].join('\\n');
}
export function union(): string {
  const r: { z: number | Q } = { z: new Q() };
  const s: { z: number | Q } = { z: 4 };
  return JSON.stringify([r, s]);
}
export function generic(): string {
  return [JSON.stringify(new Box(1)), JSON.stringify(new Box('s')), JSON.stringify(new Box([{ a: 1 }]))].join('\\n');
}
export function errors(): string {
  return [JSON.stringify(new AppError('boom')), JSON.stringify(new Other('x')), Object.keys(new AppError('q')).join()].join('\\n');
}
class A { a = 1; constructor(public b: string) {} hello() { return 'h'; } }
class B extends A { c = true; }
class N { one = 1; two = 2.5; }
class M { name = 'n'; size = 3; done: boolean | undefined; }
export function listed(): string {
  const p: A = new B('x');
  const q = new A('y');
  let total = 0;
  for (const v of Object.values(new N())) total += v;
  for (const [k, v] of Object.entries(new M())) total += k.length + String(v).length;
  return [Object.keys(p).join(), Object.keys(q).join(), Object.entries(p).map(([k, v]) => \`\${k}=\${v}\`).join(),
    Object.values(q).join(), Object.keys(new B('z')).length, Object.entries(new M()).map(([k, v]) => \`\${k}=\${v}\`).join(), total].join('|');
}
class Circle { constructor(public radius: number) {} area() { return this.radius; } get d() { return 2; } }
class Sq extends Circle { w = 1; side?: number; }
export function contains(): string {
  const list: Circle[] = [new Circle(1), new Sq(2)];
  return list.map(c => ['radius' in c, 'area' in c, 'd' in c, 'w' in c, 'side' in c, 'nope' in c, 'toString' in c].join()).join(';');
}
`;

test('JSON.stringify and enumeration of class instances match Node', t =>
  compareStrings(t, CLASSES, ['written', 'union', 'generic', 'errors', 'listed', 'contains']));

const METHODS = `
class Money { constructor(public cents: number, public code: string) {} toJSON(): string { return \`\${this.cents / 100} \${this.code}\`; } }
class Item { constructor(public name: string, public price: Money) {} }
class Special extends Item { toJSON() { const out: string[] = []; out.push(this.name); return { special: out, price: this.price }; } }
export function custom(): string {
  const items: Item[] = [new Item('a', new Money(150, 'EUR')), new Special('b', new Money(5, 'USD'))];
  return JSON.stringify(items) + JSON.stringify(new Money(1, 'GBP'), null, 1);
}
class Node { next: Node | undefined; children: Node[] = []; constructor(public v: number) {} }
export function cycles(): string {
  const a = new Node(1); a.next = new Node(2); a.children.push(new Node(3));
  const out = [JSON.stringify(a)];
  a.next.next = a;
  try { out.push(JSON.stringify(a)); } catch (e) { out.push((e as Error).message); }
  a.next.next = undefined;
  a.children.push(a);
  try { out.push(JSON.stringify([a])); } catch (e) { out.push((e as Error).message); }
  return out.join('\\n');
}
class Tree { kids: { label: string; node: Tree }[] = []; }
export function throughRecords(): string {
  const root = new Tree();
  root.kids.push({ label: 'self', node: root });
  try { return JSON.stringify({ root }); } catch (e) { return (e as Error).message; }
}
`;

test('toJSON and circular class instances are written as Node writes them', t =>
  compareStrings(t, METHODS, ['custom', 'cycles', 'throughRecords']));

test('class instances whose properties could not be written exactly are refused', async t => {
  await rejects(t, [
    ['a toJSON that changes state', 'class A { n = 0; toJSON() { this.n++; return this.n; } }\nexport function f(): string { return JSON.stringify(new A()); }', /toJSON changes this\.n/u],
    ['a toJSON with a key', 'class A { n = 0; toJSON(key: string) { return key; } }\nexport function f(): string { return JSON.stringify(new A()); }', /toJSON takes parameters/u],
    ['a toJSON returning an instance', 'class B { x = 1; } class A { toJSON() { return new B(); } }\nexport function f(): string { return JSON.stringify(new A()); }', /toJSON may return/u],
    ['values holding arrays', 'class A { xs = [1]; }\nexport function f(): string { return String(Object.values(new A()).length); }', /JavaScript would share it/u],
  ]);
});

test('Response.json writes class instances as JSON.stringify does', t => compareAwaited(t, `
class Item { id = 1; private hidden = 'h'; get label() { return 'L'; } }
class Other { n = 2; toJSON() { return { m: this.n }; } }
export async function responded(): Promise<string> {
  const a = Response.json(new Item());
  const b = Response.json([new Other()], { status: 201 });
  return [a.status, await a.text(), b.status, await b.text(), a.headers.get('content-type')].join(' ');
}
`, ['responded']));
