import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';
import { dependencies, runRust, workspace } from './support/host.mjs';

// Classes of a hierarchy share one compiled type: a method of a class the program only claims an
// object to have (`animal as Dog`) must not run for an object of another.
test('methods of a claimed class stop the program on an object of another class', t => {
  const space = workspace(t);
  space.write('entry.ts', `
class Animal { name = 'x'; } class Cat extends Animal {}
class Dog extends Animal { bark(): string { return 'woof ' + this.name; } get age(): number { return 4; } }
class HttpError extends Error { describe(): string { return 'd' + this.message; } } class Other extends Error {}
const named = (a: Animal): a is Dog => a.name === 'x';
const pets = (): Animal[] => [new Dog(), new Cat()];
export function valid(): string { return (pets()[0] as Dog).bark() + (pets()[0] as Dog).age + (pets()[1] as Dog).name; }
export function method(): string { return (pets()[1] as Dog).bark(); }
export function getter(): string { return String((pets()[1] as Dog).age); }
export function list(): string { return (pets() as Dog[]).map(dog => dog.bark()).join(); }
export function predicate(): string { return pets().filter(named).map(dog => dog.bark()).join(); }
export function caught(): string { try { throw new Other('z'); } catch (e) { return (e as HttpError).describe(); } }
`);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = name => runRust(space.read('generated.rs'), dependencies(space), [name]);
  const valid = run('valid');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /woof x4x/u);
  for (const name of ['method', 'getter', 'list', 'predicate', 'caught']) {
    const stopped = run(name);
    assert.notEqual(stopped.status, 0, `${name}: ${stopped.stdout}`);
    assert.match(stopped.stderr, /was used on an object of another class/u);
  }
});

test('methods of a claimed class match JavaScript on its own objects', t => compareStrings(t, `
abstract class Shape { constructor(readonly id: string) { this.init(); } log: string[] = []; init(): void {} abstract area(): number; }
abstract class Round extends Shape { round(): string { return 'r' + this.area(); } }
class Circle extends Round { r = 2; init(): void { this.log = ['c']; } area(): number { return this.r * 3; } set<K extends 'a' | 'b'>(k: K): string { return k + this.r; } }
class Box<T> extends Shape { constructor(readonly v: T) { super('b'); this.go(); } go(): void { this.log.push('go'); } area(): number { return 1; } get(): T { return this.v; } }
class HttpError extends Error { constructor(readonly status: number) { super('h' + status); } describe(): string { return this.message + this.status; } }
export function shapes(): string {
  const all: Shape[] = [new Circle('q'), new Box<number>(5)]; const c = all[0] as Circle; let out = c.round() + c.set('a') + c.log.join();
  const b = all[1] as Box<number>; out += b.get() + b.log.join();
  try { throw new HttpError(4); } catch (e) { out += (e as HttpError).describe(); }
  return out;
}
class Animal { name = 'x'; kids: Animal[] = []; hi(): string { return 'hi'; } } class Dog extends Animal { #n = 1; bark(): string { this.#n++; return 'w' + this.#n + super.hi(); } get age(): number { return 4; } set age(v: number) { this.name = 'n' + v; } } class Pup extends Dog { yip(): string { return this.bark() + '!'; } async later(): Promise<string> { return this.bark(); } *each(): Generator<string> { yield this.bark(); } } class Cat extends Animal { }
const isDog = (a: Animal): a is Dog => a instanceof Dog;
export function animals(): string { const all: Animal[] = [new Dog(), new Cat(), new Pup()]; return all.map(a => { const p = a as Pup; if (isDog(a)) { a.age = 7; } return p.name + p.hi() + (a instanceof Pup ? p.yip() + [...p.each()].join() : ''); }).join() + (all[0] as Dog).bark() + (all[2] as Dog).age; }
`, ['shapes', 'animals']));
