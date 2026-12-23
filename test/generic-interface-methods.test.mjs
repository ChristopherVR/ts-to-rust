// Generic methods that interfaces, object types and abstract classes declare (visitors).
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('a visitor over an interface implemented by classes', t => compareStrings(t, `
interface Visitor<R> {
  num(value: number): R;
  add(left: Expr, right: Expr): R;
  neg(inner: Expr): R;
}
interface Expr {
  accept<R>(visitor: Visitor<R>): R;
}
class Num implements Expr {
  constructor(readonly value: number) {}
  accept<R>(visitor: Visitor<R>): R { return visitor.num(this.value); }
}
class Add implements Expr {
  constructor(readonly l: Expr, readonly r: Expr) {}
  accept<R>(visitor: Visitor<R>): R { return visitor.add(this.l, this.r); }
}
class Neg implements Expr {
  constructor(readonly e: Expr) {}
  accept<R>(visitor: Visitor<R>): R { return visitor.neg(this.e); }
}
class Evaluate implements Visitor<number> {
  num(v: number): number { return v; }
  add(l: Expr, r: Expr): number { return l.accept(this) + r.accept(this); }
  neg(e: Expr): number { return -e.accept(this); }
}
class Print implements Visitor<string> {
  num(v: number): string { return String(v); }
  add(l: Expr, r: Expr): string { return \`(\${l.accept(this)} + \${r.accept(this)})\`; }
  neg(e: Expr): string { return \`-\${e.accept(this)}\`; }
}
export function demo(): string {
  const tree: Expr = new Add(new Num(2), new Neg(new Add(new Num(3), new Num(4))));
  return \`\${tree.accept(new Print())} = \${tree.accept(new Evaluate())}\`;
}
`, ['demo']));

test('an abstract generic method, and object literals', t => compareStrings(t, `
interface Shapes<R> { circle(r: number): R; square(s: number): R }
abstract class Shape {
  abstract match<R>(cases: Shapes<R>): R;
  describe(): string { return this.match<string>({ circle: r => 'circle ' + r, square: s => 'square ' + s }); }
}
class Circle extends Shape {
  constructor(private r: number) { super(); }
  match<R>(cases: Shapes<R>): R { return cases.circle(this.r); }
}
class Square extends Shape {
  constructor(private s: number) { super(); }
  match<R>(cases: Shapes<R>): R { return cases.square(this.s); }
}
type Maker = { make: <T>(value: T) => T[]; name: string };
const twice: Maker = { make: value => [value, value], name: 'twice' };
const once: Maker = { make: value => [value], name: 'once' };
export function demo(): string {
  const shapes: Shape[] = [new Circle(1), new Square(2)];
  const areas = shapes.map(s => s.match({ circle: r => 3 * r * r, square: x => x * x }));
  const made = [twice, once].map(m => m.name + ':' + m.make(1).join('+') + '/' + m.make('a').join('+'));
  return shapes.map(s => s.describe()).join() + areas.join() + made.join();
}
`, ['demo']));

test('generic methods with one list of type arguments, and classes as optional interfaces', t => compareStrings(t, `
interface Repo { find<T extends { id: number }>(items: T[], id: number): string }
class ByScan implements Repo {
  calls = 0;
  find<T extends { id: number }>(items: T[], id: number): string {
    this.calls++;
    return items.some(item => item.id === id) ? 'yes' : 'no';
  }
}
const use = (repo: Repo | undefined, id: number): string => repo ? repo.find([{ id: 1 }, { id: 2 }], id) : 'none';
export function demo(): string {
  const scan = new ByScan();
  const answers = [use(scan, 1), use(scan, 3), use(undefined, 1)];
  return answers.join() + scan.calls;
}
`, ['demo']));

test('a recursive interface of methods whose values are compared keeps its refusal', t => rejects(t, [
  ['identity', `interface Node { self(): Node }
class Leaf implements Node { self(): Node { return this; } }
export function f(): string { const a = new Leaf(); return String(a.self() === a.self()); }`, /its objects are compared/u],
  ['identity in generic code', `interface Node { self(): Node }
class Leaf implements Node { self(): Node { return this; } }
function same<T>(a: T, b: T): boolean { return a === b; }
export function f(): string { const a = new Leaf(); return String(same(a.self(), a.self())); }`, /its objects are compared/u],
  ['a Set of generic code', `interface Node { self(): Node }
class Leaf implements Node { self(): Node { return this; } }
function uniq<T>(items: T[]): T[] { return [...new Set(items)]; }
export function f(): string { const a = new Leaf(); return String(uniq([a.self(), a.self()]).length); }`, /its objects are compared/u],
]));

test('a run-time error names a generic member as written', t => compareStrings(t, `
interface V<R> { n(): R }
interface E { accept<R>(v: V<R>): R }
class Q implements E { accept<R>(v: V<R>): R { return v.n(); } }
export function demo(): string {
  const list: E[] = [];
  const ok: E = new Q();
  const a = String(ok.accept({ n: () => 1 })) + ok.accept({ n: () => 'x' });
  try { return String(list[0]!.accept({ n: () => 2 })) + a; } catch (e) { return (e as Error).message + a; }
}
`, ['demo']));
