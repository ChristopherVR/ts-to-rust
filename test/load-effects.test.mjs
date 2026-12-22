// Static fields and module data that code running while the modules load changes, through the
// functions, constructors and methods it runs, compared with Node.js.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
class R {
  static all: string[] = [];
  static last?: string;
  static kept: string[] = [];
}
function add(x: string): number { R.all.push(x); R.last = x; return R.all.length; }
const first = add('x');
const second = add('y');
class Service {
  static instances: Service[] = [];
  static count = 0;
  calls = 0;
  constructor(readonly name: string) {
    Service.instances.push(this);
    Service.count++;
  }
  hit() { this.calls++; return this.calls; }
}
const service = new Service('a');
const other = new Service('b');
const registry: string[] = [];
function register(list: string[], name: string) { list.push(name); return name.length; }
const length = register(registry, 'abc');
const names: string[] = [];
const holder = { names };
function reg(to: string[], name: string): number { to.push(name); R.kept = to; return to.length; }
const ids = [reg(holder.names, 'a'), reg(names, 'b')];
class Item {
  static seen: Item[] = [];
  hits = 0;
  constructor() { Item.seen.push(this); }
}
const item = new Item();
class Commands {
  static all: string[] = [];
  static count = 0;
  static handlers = new Map<string, Item>();
  static add(name: string) { Commands.all.push(name); Commands.count++; }
}
Commands.all.push('top');
Commands.add('call');
Commands.handlers.set('h', new Item());
class Ticks { static count = 0; }
function bump(): number { return ++Ticks.count; }
const table = { bump };
interface Runner { run(): number; }
class Impl implements Runner { run(): number { Ticks.count += 10; return 1; } }
function start(runner: Runner): number { return runner.run(); }
class Walker { go(): number { return 0; } }
class Sprinter extends Walker { override go(): number { Ticks.count += 100; return 2; } }
function drive(walker: Walker): number { return walker.go(); }
const bumped = table.bump();
const started = start(new Impl());
const driven = drive(new Sprinter());
class Seen { static names: string[] = []; }
class Log {
  static lines: string[] = [];
  static { Seen.names.push('from Log'); Log.lines.push('own'); }
}

export function statics(): string {
  return R.all.join() + ':' + R.all.length + R.last + first + second;
}
export function later(): string {
  R.all.push('z');
  return String(add('w')) + R.all.join();
}
export function aliases(): string {
  names.push('z');
  item.hits++;
  Item.seen[0]!.hits++;
  return names.join() + holder.names.join() + R.kept.join() + ids.join() + item.hits + Item.seen[0]!.hits + Item.seen.length;
}
export function members(): string {
  return String(Ticks.count) + bumped + started + driven;
}
export function topLevel(): string {
  Commands.add('run');
  return Commands.all.join() + Commands.count + Commands.handlers.size + Seen.names.join() + Log.lines.join();
}
export function instances(): string {
  service.hit();
  return Service.instances.map(item => item.name + item.calls).join() + Service.count + other.name
    + registry.join() + length + (Service.instances[0] === service);
}
`;

test('changes made while the modules load are in place when the program runs', async t => {
  await compareStrings(t, SOURCE, ['statics', 'later', 'aliases', 'members', 'topLevel', 'instances']);
});

test('load-time changes that cannot be computed at compile time are made by init()', async t => {
  await compareStrings(t, `class R { static at: number[] = []; }
function stamp(): number { R.at.push(Date.now()); return 1; }
const id = stamp();
export function f(): string { return R.at.length + ':' + id + ':' + (R.at[0]! > 0); }`, ['f']);
});

test('writes through function values called while the modules load', async t => {
  await compareStrings(t, `const stored: number[] = [];
function push(to: number[]): number { to.push(1); return to.length; }
const fs = [push];
const fromElement = [fs[0]!(stored)];
const passed: number[] = [];
function apply(f: (a: number[]) => number): number { return f(passed); }
const fromParameter = [apply(push)];
const made: number[] = [];
const pick = (): ((a: number[]) => number) => a => a.push(9);
const fromResult = [pick()(made)];
let h = (a: number[]) => a.push(10);
const fromLet = [h(made)];
const held: number[] = [];
class Runner {
  constructor(private readonly op: (a: number[]) => number) {}
  go(to: number[]): number { return this.op(to); }
}
const fromField = [new Runner(push).go(held)];
export function run(): string {
  return [stored.join(), fromElement.join(), passed.join(), fromParameter.join(), made.join(), fromResult.join(), fromLet.join(),
    held.join(), fromField.join()].join('|');
}`, ['run', 'run']);
});
