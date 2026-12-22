// Base class constructors that use `this` while a subclass is being constructed: methods it
// calls (overrides included) and places it stores itself, compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
class Base {
  items: string[] = ['a'];
  constructor() { this.init(); }
  init(): void { this.items.push('base'); }
}
class Child extends Base {
  override init(): void { this.items.push('child'); }
}
const all: Shape[] = [];
class Shape {
  id: number;
  constructor(readonly name: string) { this.id = all.length; all.push(this); }
  describe(): string { return this.name + this.id; }
}
class Circle extends Shape {
  constructor() { super('circle'); }
  override describe() { return 'O' + super.describe(); }
}
class Loader {
  ready = 'base';
  log: string[] = [];
  constructor() { this.setup(); }
  setup(): void { this.log.push(this.ready); }
}
class Specialised extends Loader {
  extra = 'e';
  count = 3;
  opt?: number;
  override setup(): void { this.log.push('child' + this.ready); }
  show() { return this.extra + this.count + this.opt; }
}
class Widget {
  log: string[] = [];
  constructor() { this.setup(); }
  setup(): void {}
}
class Button extends Widget {
  n: number;
  names: string[] = ['x'];
  label?: string;
  constructor() { super(); this.n = 2; }
  override setup(): void { this.log.push('set'); this.label = 'from base'; this.n = 9; }
  show() { return this.n + this.names.join() + this.label; }
}

export function overrides(): string { return new Base().items.join() + '|' + new Child().items.join(); }
export function registered(): string {
  new Circle();
  new Shape('s');
  new Circle();
  return all.map(shape => shape.describe()).join();
}
export function readsBaseFields(): string {
  const item = new Specialised();
  return item.log.join() + item.show() + new Loader().log.join();
}
export function overwritten(): string {
  const button = new Button();
  return button.log.join() + button.show();
}
`;

test('a base constructor may use this where nothing sees a subclass field before it is set', async t => {
  await compareStrings(t, SOURCE, ['overrides', 'registered', 'readsBaseFields', 'overwritten']);
});

test('a base constructor use that would see a subclass field fails', async t => {
  await rejects(t, [
    // Node.js prints `undefined`: the field is not defined yet.
    ['an override reading a subclass field', 'class A { log: string[] = []; constructor() { this.run(); } run(): void {} }\nclass B extends A { name = "b"; override run(): void { this.log.push(this.name); } }\nexport function f(): string { return new B().log.join(); }', /could see fields its subclasses have not set yet/u],
    ['the object handed out while a subclass has fields', 'const seen: A[] = [];\nclass A { constructor() { seen.push(this); } }\nclass B extends A { x = 1; }\nexport function f(): number { return new B().x; }', /could see fields its subclasses have not set yet/u],
    ['a field initializer that reads a later field', 'class A { constructor() { this.run(); } run(): void {} }\nclass B extends A { a = this.peek(); b = 1; peek(): number { return this.b; } }\nexport function f(): number { return new B().a; }', /could see fields that have not been set yet/u],
    ['a function field called before the field it reads is set', 'class C { get: () => number; first: number; n: number; constructor() { this.get = () => this.n; this.first = this.get(); this.n = 1; } }\nexport function f(): number { return new C().first; }', /before every field is assigned/u],
  ]);
});
