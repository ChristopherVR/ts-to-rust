// `this` in static methods and accessors of class hierarchies is the class each call names,
// compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
class Base {
  static count = 0;
  static kind = 'base';
  static create(): Base { Base.count++; return new this(); }
  static describe(): string { return this.kind + this.count; }
  name() { return 'b'; }
}
class Child extends Base {
  static override kind = 'child';
  override name() { return 'c'; }
}
class Leaf extends Child {
  static override kind = 'leaf';
}
class Shape {
  static label(): string { return 'shape'; }
  static info(n = 2): string { return this.label() + n + this.make(n).area(); }
  static make(size: number): Shape { return new this(size); }
  constructor(readonly s: number) {}
  area(): number { return 0; }
}
class Square extends Shape {
  override area() { return this.s * this.s; }
  static override label() { return 'square'; }
}
class Circle extends Shape {
  override area() { return 3 * this.s * this.s; }
  static override info(n = 1): string { return 'circle:' + super.info(n); }
  static override label() { return 'circle'; }
}
class Registry {
  static items: string[] = [];
  static add(x: string): void { this.items.push(x); }
  static get size(): number { return this.items.length; }
  static sizes(): string { return String(this.size); }
}
class Users extends Registry {}
class Model {
  static table = 'models';
  static all: Model[] = [];
  static create(id: number): Model { const m = new this(id); this.all.push(m); return m; }
  static find(id: number): Model | undefined { return this.all.find(m => m.id === id); }
  constructor(public id: number) {}
  describe() { return 'model' + this.id; }
}
class User extends Model {
  static override table = 'users';
  override describe() { return 'user' + this.id; }
}
class Animal {
  static label(): string { return 'animal'; }
  static tag(): string { return '<' + this.label() + '>'; }
  static make(): Animal { return new this(); }
  say() { return 'x'; }
}
class Dog extends Animal {
  static override label() { return 'dog'; }
  override say() { return 'woof'; }
}
function use(kind: typeof Animal): string { return kind.tag() + kind.make().say(); }

export function values(): string {
  return use(Dog) + use(Animal);
}
export function creating(): string {
  const x = Base.create();
  const y = Child.create();
  const z = Leaf.create();
  return x.name() + y.name() + z.name() + Base.describe() + Child.describe() + Leaf.describe();
}
export function overriding(): string {
  return Square.info() + Circle.info() + Circle.info(5) + Square.make(3).area() + Shape.info();
}
export function registry(): string {
  Users.add('u');
  Registry.add('r');
  return Registry.items.join() + Users.size + Registry.size + Users.sizes();
}
export function models(): string {
  User.create(1);
  Model.create(2);
  return User.find(1)!.describe() + Model.find(2)!.describe() + User.table + Model.table + Model.all.length;
}
`;

test('static methods see the class each call names as this', async t => {
  await compareStrings(t, SOURCE, ['values', 'creating', 'overriding', 'registry', 'models']);
});

test('static this the compiler cannot reproduce still fails', async t => {
  await rejects(t, [
    // JavaScript gives Sub its own n.
    ['an inherited static field written through this', 'class Base { static n = 0; static bump(): number { this.n++; return this.n; } }\nclass Sub extends Base {}\nexport function f(): number { return Sub.bump() + Base.n; }', /`this` in static methods is unsupported/u],
  ]);
});

const THIS_PARAMETERS = `
class Animal {
  static count = 0;
  readonly id: number;
  constructor(public name: string) { this.id = ++Animal.count; }
  speak(): string { return this.name + " makes a sound"; }
  static create<T extends Animal>(this: new (name: string) => T, name: string): T { return new this(name); }
  static pair<T extends Animal>(this: new (name: string) => T, a: string, b: string): T[] { return [new this(a), new this(b)]; }
}
class Dog extends Animal {
  override speak(): string { return this.name + " barks"; }
  fetch(): string { return "ball"; }
}
class Registry {
  items: string[] = [];
  static make<R>(this: new () => R): R { return new this(); }
}
export function factories(): string {
  const rex = Dog.create("Rex");
  const list = [rex, Animal.create("Generic"), ...Dog.pair("a", "b")];
  return [rex.fetch(), list.map(a => a.speak()).join(), list.map(a => a.id).join(), Animal.count, Registry.make().items.length].join(" ");
}
`;

test('static methods with a this parameter run with the class each call names', async t => {
  await compareStrings(t, THIS_PARAMETERS, ['factories']);
});
