// Values of generic code seen through a wider type (src/widening.mjs): what a program casts back
// to a type the value does not have stops it, and is never read as something else. (Programs that
// match Node.js are in test/scenarios/forms.)
import assert from 'node:assert/strict';
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { dependencies, runRustMain, success, workspace } from './support/host.mjs';

const REGISTRY = `class Animal { constructor(public name: string) {} }
class Dog extends Animal { bark(): string { return this.name + '!'; } }
class Cat extends Animal { meow(): string { return this.name + '?'; } }
class Registry {
  private values = new Map<string, unknown>();
  set(key: string, value: unknown): void { this.values.set(key, value); }
  get<T>(key: string): T { return this.values.get(key) as T; }
}
`;

test('a dynamic value read as a type it does not have stops the program', t => {
  const space = workspace(t);
  space.write('entry.ts', REGISTRY + `
type Fn = (value: any) => any;
class Box<T> { constructor(public value: T) {} }
function call(f: Fn, value: unknown): unknown { return f(value); }
function reset(box: Box<unknown>, value: unknown): void { box.value = value; }
function pick(values: Map<string, unknown>): Dog { return values.get('a') as Dog; }
export function sibling(): string { const r = new Registry(); r.set('a', new Cat('c')); return r.get<Dog>('a').bark(); }
export function missing(): string { return new Registry().get<Dog>('a').bark(); }
export function picked(): string { return pick(new Map<string, unknown>([['a', new Cat('c')]])).bark(); }
export function argument(): string { return String(call((dog: Dog) => dog.bark(), new Cat('c'))); }
export function primitive(): string { return String(call((n: number) => n * 2, '5')); }
export function field(): string { const box = new Box(new Dog('d')); reset(box, new Cat('c')); return box.value.bark(); }
export function digits(): string { const box = new Box(3); reset(box, 'x'); return String(box.value + 1); }
export function empty(): string { const r = new Registry(); r.set('a', undefined); return String(r.get<number | null>('a') === null); }
export function array(): string { return String(call((xs: number[]) => call((ys: number[]) => ys.length, xs), 'abc')); }
export function twice(): string { const r = new Registry(); r.set('a', [1]); return String(r.get<number[]>('a').length); }
`);
  success(space.compile());
  const names = [...space.read('entry.ts').matchAll(/export function (\w+)/gu)].map(match => match[1]);
  const run = runRustMain(space.read('generated.rs'), dependencies(space), `#[allow(dead_code, unused_imports)]
mod generated;
fn main() {
    std::panic::set_hook(Box::new(|_| {}));
${names.map(name => `    println!("${name}: {}", if std::panic::catch_unwind(generated::${name}).is_err() { "stopped" } else { "went on" });`).join('\n')}
}
`);
  assert.deepEqual(success(run).trim().split(/\r?\n/u), names.map(name => `${name}: stopped`));
});

test('types compiled alike that a cast could mix up are refused', t => rejects(t, [
  ['functions of sibling classes', `export function run(): string { const r = new Registry(); r.set('f', () => new Cat('c')); return r.get<() => Dog>('f')().bark(); }`,
    /the program also holds values of another type there that is compiled the same/u],
  ['Maps of sibling classes', `export function run(): string { const r = new Registry(); const m = new Map<string, Cat>(); r.set('m', m); m.set('c', new Cat('c')); return r.get<Map<string, Dog>>('m').get('c')!.bark(); }`,
    /the program also holds values of another type there that is compiled the same/u],
], REGISTRY));
