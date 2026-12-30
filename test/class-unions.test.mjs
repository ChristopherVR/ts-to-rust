import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A union of classes from different hierarchies is one handle type: `instanceof`, discriminant
// narrowing and identity work as in one hierarchy, and members every class of the union has are
// read and called by testing the class.
const SOURCE = `
export class Storage {
  readonly kind = 'storage';
  constructor(public name: string, private items: number[]) {}
  get size(): number { return this.items.length; }
  describe(prefix: string): string { return prefix + 'S:' + this.name; }
  add(n: number): void { this.items.push(n); }
}
export class Stream {
  readonly kind = 'stream';
  constructor(public name: string, private bytes: Uint8Array) {}
  get size(): number { return this.bytes.length; }
  describe(prefix: string): string { return prefix + 'T:' + this.name; }
}
class Pipe extends Stream { override describe(prefix: string): string { return prefix + 'P:' + this.name; } }
export type Entry = Storage | Stream;
function make(i: number): Entry {
  return i % 3 === 0 ? new Storage('s' + i, [1, 2, i]) : i % 3 === 1 ? new Stream('t' + i, new Uint8Array(i)) : new Pipe('p' + i, new Uint8Array(1));
}
function first(entries: readonly Entry[]): Entry | undefined { return entries[0]; }
export function main(): string {
  const out: string[] = [];
  const all: Entry[] = [];
  for (let i = 0; i < 6; i++) all.push(make(i));
  for (const e of all) {
    out.push(e.kind + ':' + e.name + ':' + e.size + ':' + e.describe('>') + ':' + (e instanceof Storage) + ':'
      + (e instanceof Pipe) + ':' + (e === first(all)));
    if (e.kind === 'storage') { e.add(9); out.push('storage ' + e.name + ' ' + e.size); }
    else if (e instanceof Stream) out.push('stream ' + e.name);
  }
  const chosen: Entry = all.length > 3 ? all[1]! : all[0]!;
  return out.join(' ') + ' | ' + chosen.describe('#');
}
`;

test('unions of classes match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['main']);
});

test('writes through class unions dispatch to the right field or setter and evaluate once', async t => {
  await compareStrings(t, `
class Counter {
  n = 1;
  set amount(x: number) { this.n = x; }
}
class Scale {
  n = 3;
  set amount(x: number) { this.n = x * 10; }
}
function change(item: Counter | Scale): string {
  let calls = 0;
  const alias = item;
  item.n++;
  item.n += ++calls;
  const first = alias.n;
  item.amount = ++calls;
  --item.n;
  return first + '/' + alias.n + '/' + calls;
}
export function run(): string {
  return change(new Counter()) + ':' + change(new Scale());
}`, ['run']);
});

const PREFIX = `class A { n = 1; m(): number { return 1; } t = 'a'; }
class B { n = 2; m(): number { return 2; } t = 3; }
type U = A | B;
`;
test('a member written through a computed object, and one of different types', async t => {
  await compareStrings(t, `${PREFIX}
let made = 0;
const kept: U[] = [new A(), new B()];
function get(): U { made++; return kept[made % 2]!; }
function read(u: U): string { return String(u.t) + typeof u.t; }
export function run(): string {
  get().n = 30;
  get().n += made;
  get().n++;
  return kept.map(u => u.n).join() + made + kept.map(read).join();
}`, ['run']);
});

// A record type in a union with a class: its objects are shared objects of a synthetic class
// under the union's root, so instanceof, a shared discriminant and `'key' in` narrow it, a change
// through one name shows through the union (objects have identity in JavaScript).
test('unions of a class and a record match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/class-record-unions.ts', import.meta.url), 'utf8'), ['main', 'plain']);
});

test('in of an optional field of a class and record union matches JavaScript', async t => {
  await compareStrings(t, `class A { constructor(public a: number) {} }
interface B { b?: number; n: number }
function f(x: A | B): string { return 'b' in x ? 'b' + x.b : 'a' in x ? 'a' + x.a : 'n' + x.n; }
export function run(): string {
  const late: B = { n: 3 };
  const first = f(late);
  late.b = 4;
  return first + f(late) + f(new A(1)) + f({ n: 1, b: 2 }) + f({ n: 5 });
}`, ['run']);
});
