// Copies of an instance that keep its class: `Object.assign(Object.create(Object.getPrototypeOf(x)), x, { ... })`.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('a copy has the fields of the object and the methods of its class', t => compareStrings(t, `
class Shape {
  tags: string[] = ['new'];
  note?: string;
  constructor(public name: string, protected size: number) {}
  area(): number { return this.size; }
  grow(by: number): this { this.size += by; return this; }
  describe(): string { return this.name + ':' + this.area() + ':' + this.tags.join('+') + ':' + String(this.note); }
}
class Square extends Shape {
  corners = 4;
  override area(): number { return this.size * this.size; }
  get label(): string { return 'square ' + this.name; }
}
const renamed = (item: Shape, name: string): Shape =>
  Object.assign(Object.create(Object.getPrototypeOf(item) as object), item, { name });
export function base(): string {
  const a = new Shape('a', 3);
  const b = renamed(a, 'b');
  b.grow(2); a.note = 'later';
  return [a.describe(), b.describe(), b === a, b instanceof Shape, b instanceof Square].join(' ');
}
export function derived(): string {
  const a = new Square('a', 3);
  a.note = 'set';
  const b = renamed(a, 'b');
  b.tags.push('shared');
  return [a.describe(), b.describe(), b instanceof Square, b instanceof Square ? b.label + b.corners : '', a.tags === b.tags].join(' ');
}
let log = '';
const next = (text: string): string => { log += text; return text; };
export function order(): string {
  const a = new Square('a', 2);
  const b: Square = Object.assign(Object.create(Object.getPrototypeOf(a)), a, { note: next('1'), name: next('2') });
  return log + b.describe() + a.describe();
}
`, ['base', 'derived', 'order']));

test('a class clones itself, and a setter sees a given property', t => compareStrings(t, `
class Point {
  private seen = 0;
  constructor(public x: number, public y: number) {}
  set both(value: number) { this.x = value; this.y = value; this.seen++; }
  get both(): number { return this.x + this.y; }
  clone(): Point { return Object.assign(Object.create(Object.getPrototypeOf(this)), this); }
  at(value: number): Point { return Object.assign(Object.create(Object.getPrototypeOf(this)), this, { both: value }); }
  text(): string { return this.x + ',' + this.y + ',' + this.seen; }
}
export function clones(): string {
  const p = new Point(1, 2);
  const q = p.clone(), r = p.at(5);
  q.x = 9;
  return [p.text(), q.text(), r.text(), r.both, q === p].join(' ');
}
`, ['clones']));

test('copies the compiler cannot make fail at conversion', t => rejects(t, [
  ['private names', `class A { #n = 1; name = 'a'; read(): number { return this.#n; } }
export function run(): string { const a = new A(); const b: A = Object.assign(Object.create(Object.getPrototypeOf(a)), a); return b.name; }`,
  /leaves out its private name #n/u],
  ['built-in base', `class A extends Error { extra = 1; }
export function run(): string { const a = new A('m'); const b: A = Object.assign(Object.create(Object.getPrototypeOf(a)), a); return String(b.extra); }`,
  /copying an instance of A, whose base is not a class of the program/u],
]));
