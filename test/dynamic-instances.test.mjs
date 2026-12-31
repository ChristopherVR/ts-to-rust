import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { comparePrinted } from './support/error-output.mjs';

// Objects of the program (class instances, records whose fields change, Dates, Maps and Sets)
// held by `unknown` values: the value holds the object itself.
const classes = `
class Animal { constructor(public name: string) {} speak() { return this.name + '!'; } }
class Dog extends Animal { tricks = 2; }
class Cat extends Animal { lives = 9; }
`;

test('instanceof and identity of objects in unknown values match Node', t => compareStrings(t, `${classes}
function describe(value: unknown): string {
  if (value instanceof Dog) return 'dog ' + value.name + ' ' + value.tricks;
  if (value instanceof Cat) return 'cat ' + value.speak() + ' ' + value.lives;
  if (value instanceof Animal) return 'animal ' + value.name;
  if (value instanceof Date) return 'date ' + value.getTime();
  if (value instanceof Map) return 'map';
  if (value instanceof Set) return 'set';
  if (Array.isArray(value)) return 'array ' + value.length;
  return typeof value + ' ' + String(value);
}
export function described(): string {
  const items: unknown[] = [new Dog('rex'), new Cat('tom'), new Animal('a'), new Date(1000),
    new Map<string, number>(), new Set<number>(), [1], null, undefined, 3];
  return items.map(describe).join('\\n');
}
export function identity(): string {
  const dog = new Dog('rex');
  const held: unknown = dog;
  const list: unknown[] = [dog, new Dog('rex')];
  dog.name = 'renamed';
  const out = [describe(held), String(held === dog), String(list[0] === dog), String(list[1] === dog),
    String(list.includes(held)), String(list.indexOf(dog)), typeof list[0]];
  const first = list[0];
  if (first instanceof Animal) first.name = 'through';
  out.push(dog.name, JSON.stringify(list));
  return out.join();
}
`, ['described', 'identity']));

test('String, JSON.stringify and Object.keys of objects in unknown values match Node', t => compareStrings(t, `${classes}
class Money {
  constructor(public cents: number) {}
  toString() { return 'USD ' + this.cents / 100; }
  toJSON() { return { cents: this.cents, shown: this.toString() }; }
}
class Box<T> { constructor(public value: T) {} }
class Tagged { tags: string[] = ['a']; count = 1; }
export function converted(): string {
  const money: unknown = new Money(250);
  const out = [String(money), \`\${money}\`, JSON.stringify(money), JSON.stringify([money])];
  const list: unknown[] = [new Money(1), new Box(3), new Box('a'), new Date(0), new Map<string, number>(), new Tagged()];
  out.push(JSON.stringify(list));
  for (const item of list) out.push(String(item), typeof item);
  return out.join('\\n');
}
export function keys(): string {
  const dog: unknown = new Dog('rex');
  const holder: Record<string, unknown> = { dog, date: new Date(5) };
  return [Object.keys(dog as object).join(), JSON.stringify(Object.entries(dog as object)),
    JSON.stringify(holder), JSON.stringify(holder, null, 2), JSON.stringify(holder, ['dog', 'name', 'date']),
    JSON.stringify(holder, (key, value) => (key === 'tricks' ? (value as number) + 1 : value))].join('\\n');
}
`, ['converted', 'keys']));

test('a structure holding itself through unknown values is reported as Node reports it', t => compareStrings(t, `
class Link {
  next?: Link;
  extra: unknown = undefined;
  constructor(public id: number) {}
}
export function circular(): string {
  const a = new Link(1);
  const b = new Link(2);
  a.next = b;
  const holder: Record<string, unknown> = { a };
  const out = [JSON.stringify(holder)];
  b.extra = holder;
  try {
    out.push(JSON.stringify(holder));
  } catch (error) {
    out.push((error as Error).message);
  }
  return out.join('\\n');
}
`, ['circular']));

test('records whose fields change and shared Maps and Sets in unknown values match Node', t => compareStrings(t, `
function show(data: Record<string, unknown>): string {
  return JSON.stringify(data) + ' ' + Object.keys(data).join() + ' ' + String(data['config']);
}
export function changing(): string {
  const config = { retries: 1, name: 'n' };
  config.retries += 1;
  const tags = new Set<string>(['a']);
  const counts = new Map<string, number>([['a', 1]]);
  const data: Record<string, unknown> = { config, tags, counts };
  const before = show(data);
  config.retries += 1;
  tags.add('b');
  const held = data['config'];
  const set = data['tags'];
  return [before, show(data), String(held === config), String(set === tags), String(set instanceof Set),
    String(data['counts'] instanceof Map), String((data['tags'] as any).size), tags.size + ''].join('\\n');
}
`, ['changing']));

test('comparing, spreading and copying instances match Node', t => compareStrings(t, `
class C { a = 1; get b(): number { return 2; } }
export function compared(): string {
  const x: unknown = JSON.parse('1');
  const held: unknown = new C();
  return [String(x == new C()), String(held == '[object Object]'), JSON.stringify(held)].join();
}
export function spread(): string {
  const b: Record<string, unknown> = { ...new C(), z: 3 };
  return JSON.stringify(b) + Object.keys(b).join();
}
`, ['compared', 'spread']));

test('a promise of a class instance read as any matches Node', t => compareAwaited(t, `
class C { x = 1; label = 'c'; }
export async function fulfilled(): Promise<string> {
  return await Promise.resolve(new C()).then((v: any) => String(v.x) + String(v.label) + JSON.stringify(v));
}
`, ['fulfilled']));

test('console.log of objects in unknown values matches Node', t => comparePrinted(t, `${classes}
function show(label: string, data: unknown) {
  console.log(label, data);
}
export function printed() {
  const dog = new Dog('rex');
  const tags = new Set<string>(['a', 'b']);
  const counts = new Map<string, number>([['a', 1]]);
  const config = { retries: 1 };
  config.retries += 1;
  show('dog', dog);
  show('date', new Date(0));
  const data: Record<string, unknown> = { dog, tags, counts, config, when: new Date(1000), pair: [dog, dog] };
  dog.name = 'max';
  tags.add('c');
  show('data', data);
  console.log(data);
  console.log([data['dog'], data['tags']]);
}
`, ['printed']));

test('objects a dynamic value could not stand for are refused', t => rejects(t, [
  ['valueOf', `class A { valueOf() { return 1; } }
export function f(): string { const x: unknown = new A(); return String(x); }`, /valueOf/u],
  ['method call on unknown', `class A { go() { return 'a'; } }
export function f(): string { const x: unknown = new A(); return (x as any).go(); }`, /method|unsupported/u],
  ['a symbol-keyed field', `const key = Symbol('key');
class A { [key] = 1; }
export function f(): string { const x: unknown = new A(); return typeof x; }`, /symbol/u],
]));

test('array literals and arrays given where unknown goes match Node', t => compareStrings(t, `
function describe(value: unknown): string {
  if (Array.isArray(value)) return 'array ' + value.length;
  return typeof value;
}
export function described(): string {
  const list = [2, 3];
  return [describe([1]), describe(list), describe('s'), describe([['a']]), describe([])].join();
}
`, ['described']));

test('a recursive deep comparison of unknown values matches Node', t => compareStrings(t, `
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every(k => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
export function compared(): string {
  return [deepEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] }), deepEqual([1], [2]), deepEqual('x', 'x'), deepEqual(null, {}),
    deepEqual({}, {}), deepEqual({ a: {} }, { a: [] })].join();
}
`, ['compared']));

test('an object made as a dictionary of anything shares its arrays under the type it is given', t => compareStrings(t, `
interface Config { tags: string[]; name: string; next?: Config }
function make(n: number): Config { const out: Record<string, unknown> = { name: 'x' + n }; out['tags'] = ['a', 'b']; return out as unknown as Config; }
export function run(): string { const c = make(1); const t = c.tags; t.push('z'); return String(c.tags.length); }
`, ['run']));

test('such an object is spread, and changed afterwards', t => compareStrings(t, `
interface Config { tags: string[]; name: string; next?: Config }
function make(n: number): Config { const out: Record<string, unknown> = { name: 'x' + n }; out['tags'] = ['a', 'b']; return out as unknown as Config; }
export function run(): string { const c = make(1); const d: Config = { ...c, name: 'd' }; c.tags.push('z'); return JSON.stringify(d); }
`, ['run']));
