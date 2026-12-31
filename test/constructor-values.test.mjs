import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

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

test('classes in holders TypeScript types by inference match JavaScript', async t => {
  await compareStrings(t, `class Animal { constructor(public name: string) {} speak(): string { return this.name; } }
class Dog extends Animal { speak(): string { return 'woof ' + this.name; } fetch(): number { return 1; } }
class Cat extends Animal { purr(): string { return 'purr'; } }
class Tag { constructor(public label: string) {} t = 0; }
class Num { constructor(public n: number) {} u = 0; }
class Either { constructor(public v: number | string) {} w = 0; }
export function f(): string {
  const list = [Dog, Cat];
  const out: string[] = [];
  for (const c of list) { const a = new c('x'); out.push(a.speak(), c.name, String(a instanceof c), String(c === Dog)); }
  const pick = list.length > 1 ? Cat : Dog;
  out.push(pick.name, new pick('p').speak(), String(pick === list[1]));
  for (const k of [Cat, Dog]) out.push(k.name);
  const maybe = list.length > 5 ? Dog : undefined;
  out.push(String(maybe === undefined), Dog.name, list[0]?.name ?? '');
  const mixed = [Tag, Num];
  for (const k of mixed) out.push(k.name);
  const shared = [Num, Either];
  for (const k of shared) { const o = new k(4); out.push(k.name, String(o instanceof k), String(o instanceof Num)); }
  out.push(String(mixed[0] === Tag), String(shared[1] === Either));
  return out.join(' ');
}
`, ['f']);
});

test('generic classes, any rest parameters and overloads as constructor values match JavaScript', async t => {
  await compareStrings(t, `class Box<T> { v: T[] = []; constructor(public label: string) {} }
class Pair<A, B> { constructor(public a: A, public b: B) {} }
function make(c: new (label: string) => Box<number>): number { const b = new c('n'); b.v.push(1, 2); return b.v.length; }
function makeS(c: new (label: string) => Box<string>): string { const b = new c('s'); b.v.push('a'); return b.label + b.v.join(','); }
function pair(c: new (a: number, b: string) => Pair<number, string>): string { const p = new c(1, 'x'); return p.b + p.a + c.name; }
class A { constructor(public n: number, public s: string = 'd') {} show(): string { return this.s + this.n; } }
class B extends A { constructor(n: number) { super(n * 2, 'b'); } }
class C extends A { constructor(...xs: number[]) { super(xs.length, 'c'); } }
type Any = new (...args: any[]) => A;
function build(c: Any, n: number): string { return new c(n).show() + c.name; }
type Over = { new (): A; new (n: number): A };
class D extends A { constructor(n?: number) { super(n ?? 7, 'o'); } }
function over(c: Over): string { return new c().show() + new c(3).show(); }
export function f(): string {
  const b = new Box<number>('q');
  const k: new (label: string) => Box<number> = Box;
  return [String(make(Box)), makeS(Box), pair(Pair), String(b instanceof k), k.name, String(k === Box),
    build(A, 1), build(B, 2), build(C, 3), over(D)].join(' ');
}
`, ['f']);
});

test('classes as WeakMap keys and WeakSet elements match JavaScript', async t => {
  await compareStrings(t, `class Animal { constructor(public name: string) {} }
class Dog extends Animal { bark = 1; }
class Cat extends Animal { purr = 2; }
type Ctor = new (name: string) => Animal;
const counts = new WeakMap<Ctor, number>();
const seen = new WeakSet<Ctor>();
function count(c: Ctor): number { const n = (counts.get(c) ?? 0) + 1; counts.set(c, n); seen.add(c); return n; }
export function f(): string {
  return [String(count(Dog)), String(count(Cat)), String(count(Dog)), String(seen.has(Dog)), String(counts.has(Animal))].join(' ');
}
`, ['f']);
});

test('classes as Map keys and Set elements match JavaScript', async t => {
  await compareStrings(t, `class Animal { constructor(public name: string) {} }
class Dog extends Animal { bark = 1; }
class Cat extends Animal { purr = 2; }
class A { a = 1; }
class B { b = 1; }
type Kind = new (name: string) => Animal;
class Census {
  counts = new Map<Kind, number>();
  count(c: Kind): number { const n = (this.counts.get(c) ?? 0) + 1; this.counts.set(c, n); return n; }
}
export function f(): string {
  const m = new Map<Kind, number>();
  m.set(Dog, 1); m.set(Cat, 2); m.set(Dog, 3);
  const out: string[] = [];
  for (const [k, v] of m) out.push(k.name + '=' + v + ':' + new k('x').name);
  m.delete(Dog);
  m.set(Dog, 9);
  out.push([...m.keys()].map(k => k.name).join('+'), String(m.get(Cat)), String(m.has(Animal)));
  const census = new Census();
  census.count(Cat); census.count(Dog); census.count(Cat);
  census.counts.forEach((n, k) => out.push(k.name + n));
  return out.join(' ');
}
export function g(): string {
  const s = new Set([A, B, A]);
  const names: string[] = [];
  for (const c of s) names.push(c.name);
  const typed = new Set<typeof A | typeof B>([B]);
  const both: (typeof A | typeof B)[] = [A, B];
  return [String(s.size), String(s.has(A)), names.join(','), String(typed.has(A)), String(typed.has(B)), both[1]!.name].join(' ');
}
`, ['f', 'g']);
});

test('class instances as Map keys and Set elements match JavaScript', async t => {
  await compareStrings(t, `class Point { constructor(public x: number) {} }
class Graph {
  edges = new Map<Point, Point[]>();
  seen = new Set<Point>();
  link(a: Point, b: Point): void {
    const list = this.edges.get(a) ?? [];
    list.push(b);
    this.edges.set(a, list);
    this.seen.add(a); this.seen.add(b);
  }
}
export function f(): string {
  const a = new Point(1), b = new Point(2), twin = new Point(1);
  const g = new Graph();
  g.link(a, b); g.link(b, a); g.link(a, twin);
  const out: string[] = [];
  for (const [from, to] of g.edges) out.push(from.x + '>' + to.map(p => p.x).join(','));
  out.push(String(g.seen.size), String(g.edges.has(twin)), String(g.seen.has(twin)));
  const m = new Map<Point, string>([[a, 'a'], [b, 'b']]);
  const got = m.get(b);
  b.x = 20;
  out.push(got ?? '?', [...m.keys()].map(p => p.x).join(','), Array.from(new Set([a, b, a])).map(p => p.x).join(','));
  const copy = new Map(m);
  copy.delete(a);
  out.push(String(m.size), String(copy.size));
  return out.join(' ');
}
`, ['f']);
});

test('constructor values in modules that import each other match JavaScript', async t => {
  const modules = {
    'a.ts': `import { make, B } from './b';
export class A { tag(): string { return 'a'; } only = 'a'; }
export function useA(): string { return make(A) + make(B); }
`,
    'b.ts': `import { A } from './a';
export class B { tag(): string { return 'b'; } extra = 1; }
export function make(c: new () => A | B): string { const o = new c(); return o.tag() + c.name; }
export function useB(): string { return make(B) + make(A) + String([A, B].length) + [B, A].map(c => c.name).join(''); }
`,
  };
  await compareStrings(t, `import { useA } from './a';
import { useB } from './b';
export function f(): string { return useA() + ' ' + useB(); }
`, ['f'], modules);
  await compareStrings(t, `import { useB } from './b';
import { useA } from './a';
export function f(): string { return useB() + ' ' + useA(); }
`, ['f'], modules);
});

test('printing classes matches Node.js', async t => {
  await matchesNode(t, `class Animal { constructor(public name: string) {} }
class Dog extends Animal {}
const Named = class Inner {};
class Oops extends Error {}
export function f(): string {
  console.log(Dog);
  console.log(Animal, 1, Dog.name);
  console.log('x', Named, Oops);
  console.log(Named.name);
  return '';
}
`);
});

// A class inside an array or a Map prints as Node.js's util.inspect shows it (`getClassBase`).
test('printing classes inside arrays and Maps matches Node.js', async t => {
  await matchesNode(t, `class Animal { constructor(public name: string) {} }
class Dog extends Animal {}
class Base {}
class Leaf extends Base {}
type Ctor = new (name: string) => Animal;
function kennel(): new (name: string) => Animal { return class extends Animal {}; }
export function f(): string {
  const list: Ctor[] = [Dog, Animal];
  console.log(list);
  const m = new Map<new (n: string) => Animal, number>([[Dog, 1], [Animal, 2]]);
  console.log(m);
  const made: Ctor[] = [kennel(), Dog];
  console.log(made);
  const leaves: (new () => Base)[] = [Leaf];
  const nested: Ctor[][] = [[Dog], []];
  console.log(leaves, nested);
  const c: Ctor = Dog;
  console.log(c);
  console.log('%j %O', list, list);
  const many: Ctor[] = [Dog, Dog, Dog, Animal, Animal, Animal, Dog, Dog, Dog, Dog, Animal];
  console.log(many);
  return '';
}
`);
});

// node:util in the module: the modules loading at compile time run the rewritten text, which
// makes the objects standing for classes.
test('classes inspected with node:util match Node.js', async t => {
  await matchesNode(t, `import { inspect } from 'node:util';
class Animal { constructor(public name: string) {} }
class Dog extends Animal {}
type Ctor = new (name: string) => Animal;
export function f(): string {
  const list: Ctor[] = [Dog, Animal];
  console.log(list.length, inspect(list), inspect({ k: list }, { depth: 0 }));
  return '';
}
`);
});

// A module-level mixin application is a class once src/mixins.mjs has written it: the classes as
// values are made after that.
test('mixin applications passed and stored as class values match Node.js', async t => {
  await matchesNode(t, `type C = new (...args: any[]) => object;
function M<B extends C>(Base: B) { return class extends Base { m = 1; }; }
function Named<B extends C>(Base: B) { return class Labelled extends Base { l = 2; }; }
class U { u = 1; }
const A = M(U);
const L = Named(A);
function make(c: new () => U): U { return new c(); }
export function f(): string {
  const list: (new () => U)[] = [A, U, L];
  console.log(list);
  const made = make(A);
  console.log(made instanceof A, made instanceof L, make(L) instanceof A);
  const names = list.map(c => c.name);
  const registry = new Map<string, new () => U>([['a', A], ['l', L]]);
  const same = registry.get('l') === L;
  const flags = [list[0] === A, list[2] === L, same];
  console.log(names, flags);
  return '';
}
`);
});

test('printing objects of mixin applications matches Node.js', async t => {
  await matchesNode(t, `type Ctor<T = {}> = new (...args: any[]) => T;
function Tagged<B extends Ctor>(Base: B) { return class extends Base { tag = 't'; }; }
function Named<B extends Ctor>(Base: B) { return class Labelled extends Base { label = 'l'; }; }
class User { id = 1; }
const A = Tagged(User);
const L = Named(A);
export function f(): string {
  const a = new A();
  const l = new L();
  console.log(a);
  console.log(l);
  console.log([A.name, L.name]);
  return '';
}
`);
});

test('constructor values fail closed where they would differ', async t => {
  await rejects(t, [
    ['classes TypeScript types as one another', 'class A {}\nclass B {}\nexport function f(): number { const list: (typeof A)[] = [A, B]; return list.length; }',
      /B is not A or a class extending it \(TypeScript can type classes that look alike as one another/u],
    ['class given to a built-in', 'class A {}\nexport function f(): string { return String(A); }',
      /converting the class A to a string gives its source text/u],
    ['class in a template', 'class A {}\nexport function f(): string { return `${A}`; }',
      /converting the class A to a string gives its source text/u],
    ['class printed after a format string', 'class A {}\nexport function f(s: string): void { console.log(s, A); }',
      /printing the class A after a string that may be a format string/u],
    ['class with static fields printed', 'class A { static n = 1; }\nexport function f(): void { console.log(A); }',
      /printing the class A, which has static fields/u],
    ['rest any constructor type given the wrong arguments', 'class A { constructor(public n: number) {} }\ntype C = new (...args: any[]) => A;\nfunction make(c: C): A { return new c("x"); }\nexport function f(): number { return make(A).n; }',
      /A does not take the arguments \(string\)/u],
    ['rest any constructor type constructed two ways', 'class A { constructor(public n?: number) {} }\ntype C = new (...args: any[]) => A;\nfunction make(c: C): A { return new c(1); }\nfunction make2(c: C): A { return new c(); }\nexport function f(): number { return make(A).n! + make2(A).n!; }',
      /constructed with \(\) here and with \(number\) elsewhere/u],
    ['typeof a generic class', 'class Box<T> { v: T[] = []; }\nfunction make(c: typeof Box): number { return new c<number>().v.length; }\nexport function f(): number { return make(Box); }',
      /a generic class as a value of its own type \(typeof Box\)/u],
    ['class with static fields in an array printed', 'class A { static n = 1; }\nexport function f(): void { const l: (new () => A)[] = [A]; console.log(l); }',
      /console output and util.inspect of a class which has static fields are unsupported/u],
    ['class value printed with %s', 'class A {}\nexport function f(c: new () => A): void { console.log("%s", c); }\nexport function g(): void { f(A); }',
      /a class \(its source text\) after a format string that may convert it with %s/u],
    ['classes printed with %o', 'class A {}\nexport function f(): void { const l: (new () => A)[] = [A]; console.log("%o", l); }',
      /a class after a format string that may convert it with %o/u],
    ['classes inspected with showHidden', 'class A {}\nexport function f(): void { const l: (new () => A)[] = [A]; console.dir(l, { showHidden: true }); }',
      /console.dir of a class with the showHidden option is unsupported/u],
    ['static read through a union', 'class A { static k = 1; a = 1; }\nclass B { static k = 2; b = 1; }\nexport function f(): number { let t = 0; for (const c of [A, B]) t += c.k; return t; }',
      /has no member k/u],
    ['inherited static written', 'class A { static n = 1; }\nclass B extends A {}\nfunction bump(c: typeof A): number { c.n = 5; return c.n; }\nexport function f(): number { return bump(A) + bump(B); }',
      /assigning the static n through a class value that may be B, which inherits it, is unsupported/u],
    ['instanceof of a call', 'class A {}\nfunction pick(): new () => A { return A; }\nexport function f(): boolean { return new A() instanceof pick(); }',
      /instanceof of a class value needs a variable/u],
    ['class value given to a built-in', 'class A {}\nexport function f(c: new () => A): string { return String(c); }\nexport function g(): string { return f(A); }',
      /a class value cannot be passed to a built-in function/u],
    ['Map instance used after it is kept as a Map', 'class R extends Map<string, number> {}\nconst kept: Map<string, number>[] = [];\nfunction keep(m: Map<string, number>): void { kept.push(m); }\nexport function f(): boolean { const r = new R(); keep(r); return kept[0] === r; }',
      /an instance of a class extending Map cannot be used as a built-in Map here/u],
  ]);
});

// `instanceof` of a generic class with static members (the test of a class value) reads its
// statics' hooks; node:util calls rewritten first leave the generated class values compiling.
test('class values of generic classes with statics, and beside node:util calls, match Node', async t => {
  await compareStrings(t, `
class Box<T> {
  constructor(readonly v: T) {}
  static of<U>(v: U): Box<U> { return new Box<U>(v); }
}
type Maker = new (v: number) => Box<number>;
const M: Maker = Box;
export function generic(): string { return String(new M(3).v + Box.of(2).v); }
`, ['generic']);
  await compareStrings(t, `
import { inspect } from 'node:util';
// comment line

class Box {
  constructor(readonly v: number) {}
}
function make(C: typeof Box): Box { return new C(1); }
export function a(): string {
  const xs: number[] = [];
  return inspect(make(Box).v) + xs[0];
}
`, ['a']);
});

test('a constructor type taking an object of an object type matches Node', t => compareStrings(t, `
interface Link { readonly name: string; describe(): string }
type Make = new (room: string, options: { signaling?: string[]; password?: string; level: number }) => Link;
class Web implements Link {
  readonly name: string; private text: string;
  constructor(room: string, options: { signaling?: string[]; password?: string; level: number }) {
    this.name = room; this.text = [options.signaling?.join('+') ?? 'none', options.password ?? 'open', 'password' in options, options.level].join();
  }
  describe(): string { return this.name + ':' + this.text; }
}
class Other implements Link {
  readonly name = 'other';
  constructor(private room: string, private options: { password?: string; level: number }) {}
  describe(): string { this.options.level++; return this.room + this.options.level; }
}
interface Options { Link: Make; signaling?: string[]; password?: string }
function start(o: Options): (room: string) => Link {
  return room => new o.Link(room, { level: 2, ...(o.signaling ? { signaling: o.signaling } : {}), ...(o.password ? { password: o.password } : {}) });
}
export function main(): string {
  const shared = { level: 5 };
  const C: Make = Other;
  const x = new C('q', shared), y = new C('q', shared);
  return [start({ Link: Web })('a').describe(), start({ Link: Web, signaling: ['s', 't'], password: 'p' })('b').describe(), start({ Link: Other })('c').describe(), x.describe(), y.describe(), shared.level, C === Other, C.name].join('|');
}
`, ['main']));

test('a constructor type taking a class named through a namespace import matches Node', t => compareStrings(t, `
import type * as Y from './doc';
import { Doc, type Words } from './doc';
import { Web } from './web';
type Maker = new (doc: Y.Doc, options: { doc?: Y.Doc }) => Words;
export function main(): string {
  const M: Maker = Web;
  const d = new Doc(1);
  const w = new M(d, { doc: d });
  d.n = 5;
  return w.text() + new M(d, {}).text();
}
`, ['main'], {
  'doc.ts': 'export class Doc { constructor(public n: number) {} } export interface Words { text(): string }',
  'web.ts': `import type { Doc, Words } from './doc';
export class Web implements Words { constructor(private doc: Doc, private options: { doc?: Doc }) {} text(): string { return this.doc.n + ':' + (this.options.doc?.n ?? '-') + (this.options.doc === this.doc); } }`,
}));
