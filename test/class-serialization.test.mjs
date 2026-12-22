// JSON.stringify, Object.keys, Object.values and Object.entries of class instances, compared
// with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
class Address { constructor(public city: string, public zip?: string) {} }
class Person {
  #secret = 's';
  nickname?: string;
  private visits = 0;
  greet = (): string => 'hi ' + this.name;
  constructor(public name: string, public age: number, public tags: string[] = [], public home: Address | null = null) {}
  get adult(): boolean { return this.age >= 18; }
  visit(): void { this.visits++; }
  reveal(): string { return this.#secret; }
}
class Temperature {
  constructor(readonly celsius: number) {}
  toJSON() { return { celsius: this.celsius, fahrenheit: this.celsius * 9 / 5 + 32 }; }
}
class Money { constructor(readonly amount: number) {} toJSON(): string { return this.amount.toFixed(2); } }
class Shape { id = 1; kind = 'shape'; }
class Circle extends Shape { override kind = 'circle'; radius = 2; }
class Square extends Shape { side: number; constructor(side: number) { super(); this.side = side; } }
class Order { total = new Money(3.5); lines: Address[] = []; when = 0 / 0; flags: boolean[] = [true, false]; }
class Counter { a = 1; b = 'two'; c: number | null = null; d: string | undefined; }

export function people(): string {
  const ann = new Person('Ann', 30, ['x', 'y'], new Address('Oslo'));
  ann.visit();
  const kid = new Person('Kid', 5);
  kid.nickname = 'k';
  return JSON.stringify(ann) + JSON.stringify([ann, kid]) + ann.reveal() + JSON.stringify(ann.home);
}
export function custom(): string {
  const temps = [new Temperature(0), new Temperature(100)];
  return JSON.stringify(temps) + JSON.stringify(new Money(1)) + JSON.stringify(temps[0], null, 2);
}
export function shapes(): string {
  const all: Shape[] = [new Shape(), new Circle(), new Square(4)];
  return all.map(shape => JSON.stringify(shape)).join('') + JSON.stringify(all)
    + all.map(shape => Object.keys(shape).join(',')).join(';') + JSON.stringify(all, ['kind', 'side']);
}
export function orders(): string {
  const order = new Order();
  order.lines.push(new Address('Bergen', '5003'));
  return JSON.stringify(order, undefined, 1);
}
export function listing(): string {
  const counter = new Counter();
  return Object.keys(counter).join() + JSON.stringify(Object.values(counter)) + JSON.stringify(Object.entries(counter))
    + Object.keys(new Person('P', 1)).join() + JSON.stringify(counter);
}
`;

test('JSON and keys of class instances', async t => {
  await compareStrings(t, SOURCE, ['people', 'custom', 'shapes', 'orders', 'listing']);
});

test('serialization the copy would not reproduce', async t => {
  await rejects(t, [
    ['a possible circle', 'class Node { next: Node | null = null; }\nexport function f(): string { return JSON.stringify(new Node()); }', /could be a circle/u],
    ['a replacer function', 'class C { x = 1; }\nexport function f(): string { return JSON.stringify(new C(), (_k, v) => v); }', /replacer function for class instances/u],
    ['values of objects', 'class C { list = [1]; }\nexport function f(): string { return String(Object.values(new C()).length); }', /holds an object/u],
    ['an Error subclass', 'class E extends Error {}\nexport function f(): string { return JSON.stringify(new E("x")); }', /unsupported/u],
  ]);
});

const TEXTS = `
class Temperature {
  constructor(private celsius: number) {}
  valueOf(): number { return this.celsius; }
  toString(): string { return this.celsius + 'C'; }
}
class Tagged { constructor(readonly tag: string) {} toString(): string { return '#' + this.tag; } }
class Loud extends Tagged { override toString(): string { return super.toString().toUpperCase(); } }
class Plain {}

export function joined(): string {
  const temps = [new Temperature(20), new Temperature(-5)];
  const tags: Tagged[] = [new Tagged('a'), new Loud('b')];
  return temps.join(' ') + '|' + tags.join() + '|' + \`\${temps}\` + '|' + [new Plain()].join();
}
export function mapped(): string {
  const temps = [new Temperature(20), new Temperature(-5), new Temperature(31)];
  const tags: Tagged[] = [new Tagged('x'), new Loud('y')];
  return String(Math.max(...temps.map(Number))) + ' ' + temps.map(String).join(';') + tags.map(String).join(';');
}
export function maybe(): string {
  const tags: Array<Tagged | undefined> = [new Tagged('a'), undefined, new Loud('z')];
  return tags.join(',');
}
`;

test('class instances converted to strings and numbers', async t => {
  await compareStrings(t, TEXTS, ['joined', 'mapped', 'maybe']);
});
