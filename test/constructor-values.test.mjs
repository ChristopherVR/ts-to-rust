import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Classes as constructor values (src/constructor-values.mjs): a class passed for a constructor
// type (`new (name: string) => T`, `typeof Animal`) is an object of a generated class standing
// for it, so construction, instanceof, `name`, static members and identity behave as in
// JavaScript.
test('classes passed, stored and constructed as values match JavaScript', async t => {
  await compareStrings(t, `let made = 0;
class Animal { static kind = 'animal'; constructor(public name: string) { made++; } speak(): string { return this.name; }
  static describe(prefix: string): string { return prefix + 'described'; } }
class Dog extends Animal { speak(): string { return 'woof ' + this.name; } }
class Cat extends Animal { static kind = 'cat'; }
abstract class Shape { abstract area(): number; }
class Square extends Shape { constructor(public s: number = 2) { super(); } area(): number { return this.s * this.s; } }

type AnimalCtor = new (name: string) => Animal;
function make<T>(ctor: new (name: string) => T, n: string): T { return new ctor(n); }
function isA(x: Animal, ctor: AnimalCtor): boolean { return x instanceof ctor; }
function kindOf(c: typeof Animal): string { return c.kind + ':' + c.name + ':' + c.describe('>'); }
function build(c: abstract new () => Shape, d: new () => Shape): number { return new d().area() + (c === d ? 1 : 0); }

export function f(): string {
  const list: AnimalCtor[] = [Dog, Cat, Animal];
  const out: string[] = [];
  for (const c of list) { const a = new c('x'); out.push(a.speak(), c.name, String(a instanceof c)); }
  const d = make(Dog, 'rex');
  out.push(d.speak(), String(isA(d, Cat)), String(isA(d, Dog)), String(isA(d, Animal)));
  const registry = new Map<string, AnimalCtor>([['dog', Dog], ['cat', Cat]]);
  const r = registry.get('cat');
  if (r) out.push(new r('tom').speak(), String(r === Cat), String(r === Dog), String(r === list[1]));
  out.push(kindOf(Animal), kindOf(Cat), kindOf(Dog));
  const factories: Record<string, AnimalCtor> = { dog: Dog, cat: Cat };
  out.push(new factories['dog']!('fido').speak());
  out.push(String(build(Square, Square)), String(made));
  const C = Cat;
  out.push(new C('kit').speak(), C.kind, typeof C);
  return out.join(' ');
}
`, ['f']);
});

test('classes in fields, records, returns and optional parameters match JavaScript', async t => {
  await compareStrings(t, `class Animal { static total = 0; constructor(public name: string) {} speak(): string { return this.name; }
  static create(n: string): Animal { return new Animal(n); } }
class Dog extends Animal { speak(): string { return 'woof ' + this.name; } static create(n: string): Animal { return new Dog(n + '!'); } }
class Cat extends Animal { }
abstract class Shape { abstract area(): number; static unit = 'cm'; }
class Square extends Shape { constructor(public s: number = 2) { super(); } area(): number { return this.s * this.s; } }
class Circle extends Shape { area(): number { return 3; } }

interface Plugin { label: string; ctor: new (name: string) => Animal }
const plugins: Plugin[] = [{ label: 'd', ctor: Dog }, { label: 'c', ctor: Cat }];
const shapes: (new () => Shape)[] = [Square, Circle];
const Default = Dog;

class Zoo {
  kinds: Array<new (name: string) => Animal> = [];
  preferred: (new (name: string) => Animal) | undefined;
  add(k: new (name: string) => Animal): this { this.kinds.push(k); return this; }
  build(): string { return this.kinds.map(k => new k('z').speak()).join('/'); }
}
function pick(flag: boolean): new (name: string) => Animal { return flag ? Dog : Cat; }
function unitOf(c: typeof Shape): string { return c.unit; }
function viaStatic(c: typeof Animal): string { return c.create('s').speak(); }
function opt(c?: new (name: string) => Animal): string { return c ? new c('o').speak() : 'none'; }
function forward(c: new (name: string) => Animal): string { return opt(c); }

export function f(): string {
  const out: string[] = [];
  for (const p of plugins) out.push(p.label, new p.ctor('p').speak());
  out.push(shapes.map(s => new s().area()).join('+'));
  out.push(new Default('def').speak());
  const zoo = new Zoo().add(Dog).add(Cat);
  zoo.preferred = Cat;
  out.push(zoo.build(), String(zoo.preferred === Cat), String(zoo.kinds[0] === Dog));
  out.push(new (pick(true))('a').speak(), new (pick(false))('b').speak());

  out.push(unitOf(Square), unitOf(Circle));
  out.push(viaStatic(Animal), viaStatic(Dog), viaStatic(Cat));
  out.push(opt(), opt(Dog), forward(Cat));
  return out.join(' ');
}
`, ['f']);
});

test('module-level registries of classes and explicit type arguments match JavaScript', async t => {
  await compareStrings(t, `class Animal { constructor(public name: string) {} speak(): string { return this.name; } }
class Dog extends Animal { speak(): string { return 'woof ' + this.name; } }
class Cat extends Animal { speak(): string { return 'meow ' + this.name; } }
type Ctor = new (name: string) => Animal;
const factories: Record<string, Ctor> = { dog: Dog, cat: Cat };
class Shelter { static kinds: Ctor[] = [Dog, Cat]; static first: Ctor = Cat; }
function make<T>(ctor: new (name: string) => T, n: string): T { return new ctor(n); }
function check<T extends Animal>(a: Animal, ctor: new (name: string) => T): boolean { return a instanceof ctor; }
export function f(): string {
  const out: string[] = [];
  for (const key of Object.keys(factories)) out.push(new factories[key]!(key).speak());
  out.push(Shelter.kinds.map(k => k.name).join('+'), new Shelter.first('s').speak());
  const a = make<Animal>(Dog, 'x');
  out.push(a.speak(), String(check(a, Dog)), String(check(a, Cat)), String(check(new Cat('c'), Cat)));
  return out.join(' ');
}
`, ['f']);
});

test('static fields written through a typeof value match JavaScript', async t => {
  await compareStrings(t, `class Config { static unit = 'cm'; static scale = 1; }
function setUnit(c: typeof Config, u: string): string { c.unit = u; c.unit += '!'; c.scale += 2; return c.unit + c.scale; }
export function statics(): string { return setUnit(Config, 'mm') + ' ' + Config.unit + ' ' + String(Config.scale); }
`, ['statics']);
});

// Classes in functions passed for a constructor type, or returned from a function declared to
// return one: each run of the declaration has its own object, as each run makes a new class.
test('classes in functions as constructor values match JavaScript', async t => {
  await compareStrings(t, `class Animal { constructor(public name: string) {} speak(): string { return this.name; } }
type Ctor = new (name: string) => Animal;
function kennel(suffix: string): Ctor {
  return class extends Animal { speak(): string { return this.name + suffix; } };
}
const loud = (s: string): Ctor => class Loud extends Animal { speak(): string { return s + this.name.toUpperCase(); } };
function named(tag: string): Ctor {
  class Tagged extends Animal { speak(): string { return tag + ':' + this.name; } }
  return Tagged;
}
function register(list: Ctor[], c: Ctor): Ctor[] { list.push(c); return list; }
export function f(): string {
  const A = kennel('!');
  const B = kennel('?');
  const a = new A('rex');
  const L = loud('>');
  const T = named('t');
  const list = register(register(register([], A), L), T);
  return [a.speak(), new B('fido').speak(), String(a instanceof A), String(a instanceof B), String(A === B), String(A === A),
    JSON.stringify(A.name), L.name, T.name, list.map(c => new c('z').speak()).join(','), String(new L('q') instanceof L),
    String(named('x') === named('x'))].join(' ');
}
`, ['f']);
});

test('constructor values across modules match JavaScript', async t => {
  await compareStrings(t, `import { Dog, Cat, Animal } from './animals';
import { build, isA, type Ctor } from './registry';
function local(prefix: string): string {
  class Puppy extends Dog { speak(): string { return prefix + super.speak(); } }
  const list: Ctor[] = [Puppy, Cat];
  const p = new Puppy('p');
  return build(list, 'l') + ' ' + String(isA(p, list[0]!)) + ' ' + String(isA(new Dog('d'), list[0]!));
}
export function f(): string {
  return build([Dog, Cat, Animal], 'x') + ' ' + String(isA(new Dog('a'), Cat)) + ' ' + local('>') + ' ' + local('<');
}
`, ['f'], {
    'animals.ts': `export class Animal { constructor(public name: string) {} speak(): string { return this.name; } }
export class Dog extends Animal { speak(): string { return 'woof ' + this.name; } }
export class Cat extends Animal { }
`,
    'registry.ts': `import { Animal } from './animals';
export type Ctor = new (name: string) => Animal;
export function build(list: Ctor[], n: string): string { return list.map(c => new c(n).speak() + c.name).join(','); }
export function isA(a: Animal, c: Ctor): boolean { return a instanceof c; }
`,
  });
});

test('instances of classes extending Map and Set passed as Maps and Sets match JavaScript', async t => {
  await compareStrings(t, `class Registry extends Map<string, number> {
  log: string[] = [];
  set(key: string, value: number): this { this.log.push(key); return super.set(key, value * 10); }
}
class Tags extends Set<string> { label = 'tags'; }
class Totals extends Map<string, number> {
  get(key: string): number { return super.get(key) ?? 0; }
}
function fill(m: Map<string, number>, k: string): number { m.set(k, 1); return m.size; }
function total(m: ReadonlyMap<string, number>): number { let n = 0; for (const [, v] of m) n += v; return n + m.size; }
function tagAll(s: Set<string>, xs: string[]): string { for (const x of xs) s.add(x); return [...s].join(','); }
function read(m: Map<string, number>, k: string): string { return String(m.get(k)); }
export function f(): string {
  const r = new Registry();
  const plain = new Map<string, number>();
  const t = new Tags(['a']);
  const plainSet = new Set(['z']);
  const out: string[] = [String(fill(r, 'a')), String(fill(plain, 'b')), String(fill(r, 'c') + total(r)), String(total(plain)), String(r.get('a')), r.log.join(''),
    tagAll(t, ['b', 'a']), t.label, String(t.size), tagAll(plainSet, ['y'])];
  const totals = new Totals([['x', 2]]);
  out.push(read(totals, 'x'), read(totals, 'missing'), read(plain, 'missing'));
  return out.join(' ');
}
`, ['f']);
});

// A function returning a class extending a module-level class, used only as the base of
// module-level classes: each application is a class of its own (src/mixins.mjs).
test('classes extending a factory call match JavaScript', async t => {
  await compareStrings(t, `class Animal { constructor(public name: string) {} speak(): string { return this.name; } }
function make(suffix: string, times: number) {
  return class extends Animal { static made = 0; speak(): string { return (this.name + suffix).repeat(times); } };
}
class Loud extends make('!', 2) { shout(): string { return this.speak().toUpperCase(); } }
class Quiet extends make('.', 1) { }
export function f(): string {
  const l = new Loud('rex');
  const q = new Quiet('fido');
  return [l.shout(), q.speak(), String(l instanceof Animal), String(q instanceof Loud), String(Loud.made), String(Quiet.made)].join(' ');
}
`, ['f']);
});

test('constructor values fail closed where they would differ', async t => {
  await rejects(t, [
    ['unannotated array of classes', 'class A {}\nclass B {}\nexport function f(): number { const list = [A, B]; return list.length; }',
      /unsupported expression/u],
    ['class given to a built-in', 'class A {}\nexport function f(): string { return String(A); }',
      /unsupported expression/u],
    ['rest any constructor type', 'class A {}\ntype C = new (...args: any[]) => A;\nfunction make(c: C): A { return new c(); }\nexport function f(): boolean { return make(A) instanceof A; }',
      /\.\.\.args: any\[\]/u],
    ['inherited static written', 'class A { static n = 1; }\nclass B extends A {}\nfunction bump(c: typeof A): number { c.n = 5; return c.n; }\nexport function f(): number { return bump(A) + bump(B); }',
      /assigning the static n through a class value that may be B, which inherits it, is unsupported/u],
    ['generic class as a value', 'class Box<T> { v: T[] = []; }\nfunction make(c: new () => Box<number>): number { return new c().v.length; }\nexport function f(): number { return make(Box); }',
      /a generic class as a value/u],
    ['instanceof of a call', 'class A {}\nfunction pick(): new () => A { return A; }\nexport function f(): boolean { return new A() instanceof pick(); }',
      /instanceof of a class value needs a variable/u],
    ['class value given to a built-in', 'class A {}\nexport function f(c: new () => A): string { return String(c); }\nexport function g(): string { return f(A); }',
      /a class value cannot be passed to a built-in function/u],
    ['Map instance kept', 'class R extends Map<string, number> {}\nconst kept: Map<string, number>[] = [];\nfunction keep(m: Map<string, number>): void { kept.push(m); }\nexport function f(): number { keep(new R()); return kept.length; }',
      /keep is given an instance of R for m, which it may only use for its members, iteration and spreading/u],
  ]);
});
