// Static fields and module data that code running while the modules load changes, through the
// functions, constructors and methods it runs, compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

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
  await compareStrings(t, SOURCE, ['statics', 'later', 'aliases', 'topLevel', 'instances']);
});

test('load-time changes that cannot be computed at compile time fail', async t => {
  await rejects(t, [
    ['a clock read while loading', 'class R { static at: number[] = []; }\nfunction stamp(): number { R.at.push(Date.now()); return 1; }\nconst id = stamp();\nexport function f(): number { return R.at.length + id; }', /while the modules load|compile time/u],
  ]);
});
