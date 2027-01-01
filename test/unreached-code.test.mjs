// Code no run of a program reaches (src/unreached-code.mjs), in programs that load modules with
// import() and in programs refused for something else too.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { dependencies, runRustMain, workspace } from './support/host.mjs';
import * as packages from './support/packages.mjs';

const LIBRARY = `
type Source = ReadonlyMap<string, number> | { file(name: string): number; seen: WeakSet<object> } | symbol;
export const isArchive = (source: Source): boolean => typeof (source as { file: unknown }).file === 'function';
export async function open(source: Source): Promise<Source> { return isArchive(source) ? source : source; }
export const label = (n: number): string => 't' + n;
`;

const compare = (t, { 'entry.ts': entry, ...modules }, names) => compareStrings(t, entry, names, modules);

const LAZY_ENTRY = `
export async function named(): Promise<string> { const m = await import('./lazy'); return m.used(3) + m.again('next'); }
export async function made(): Promise<string> { const { default: Made } = await import('./lazy'); const c = new Made(); c.next(); return String(c.last); }
export async function chained(): Promise<string> { return import('./lazy').then(m => m.used(1)); }
`;

test('functions nothing calls are left out of a program that loads modules with import()', t => compareAwaited(t, LAZY_ENTRY, ['named', 'made', 'chained'], {
  'library.ts': LIBRARY,
  'lazy.ts': `
import { label, open } from './library';
type Odd = ReadonlyMap<string, number> | (() => symbol);
function never(odd: Odd): Odd { void open; return odd; }
function twice(n: number): number { return n * 2; }
export function used(n: number): string { return 'u' + twice(n) + label(n); }
export default class Counter {
  private n = 0;
  next(): number { return ++this.n; }
  get last(): number { return this.n; }
}
export const again = (key: 'next'): number => { const c = new Counter(); c[key](); return c[key](); };
`,
}));

// (The write is refused first, and only the forms with gaps take it; the function nothing calls is
// refused after that.)
test('functions nothing calls are left out of a program refused for something else first', t => compare(t, {
  'library.ts': LIBRARY,
  'entry.ts': `
import { label } from './library';
export { open } from './inner';
function put(held: { items: number[] }, at: number, item: number): void { held.items[at] = item; }
export function main(): string {
  const held = { items: [1] }; put(held, 3, 4);
  let seen = ''; held.items.forEach((n, i) => { seen += i + ':' + n + ' '; });
  return label(held.items.length) + seen;
}
`,
  'inner.ts': 'export const open = (n: number): number => n;\n',
}, ['main']));

test('the types of functions nothing calls are kept where a type names them', t => compare(t, {
  'entry.ts': `
function shape(n: number, text: string): { n: number; text: string } { return { n, text }; }
const joined = (n: number, text: string): string => n + text;
function held(source: ReadonlyMap<string, number> | (() => symbol)): void { void source; }
function put(items: { list: number[] }, at: number): void { items.list[at] = 1; }
export function main(): string {
  const value: ReturnType<typeof shape> = { n: 1, text: 'a' };
  const given: Parameters<typeof joined> = [2, 'b'];
  const items = { list: [1] }; put(items, 2);
  return value.n + value.text + given[0] + given[1] + items.list.length;
}
`,
}, ['main']));

const TYPES = { 'types.ts': 'export type Odd = ReadonlyMap<string, number> | { seen: WeakSet<object>; (): symbol };\n',
  'library.ts': `
import type { Odd } from './types';
export function size(odd: Odd): number { return odd instanceof Map ? odd.size : 0; }
` };

test('a function that runs is refused for its types however it is reached', t => rejects(t, [
  ['through import()', "export async function main(): Promise<number> { const m = await import('./library'); return m.size(new Map()); }\n",
    /library\.ts:3:\d+: unsupported parameter type/u, TYPES],
  ['through an export of the entry', "export { size } from './library';\n", /library\.ts:3:\d+: unsupported parameter type/u, TYPES],
]));

// Each program is refused for `dead` first, so that it converts only without the code that never
// runs; code wrongly taken for that would throw, or leave something out of the result. (An arrow
// function: a declaration nothing names is left out without this.)
const DEAD = `
const dead = (source: ReadonlyMap<string, number> | (() => symbol)): void => { void source; };
`;
const keeps = (name, source, names = ['main'], modules = {}) => test(`code that runs stays: ${name}`,
  t => compareAwaited(t, DEAD + source, names, modules));

keeps('members the language uses itself', `
class Money {
  constructor(readonly cents: number) {}
  toString(): string { return '$' + this.cents / 100; }
  toJSON(): string { return 'json:' + this.cents; }
}
class Count { constructor(private readonly n: number) {} valueOf(): number { return this.n; } }
class Range { constructor(readonly end: number) {} *[Symbol.iterator](): Generator<number> { for (let i = 0; i < this.end; i++) yield i; } }
export function main(): string {
  const count = new Count(4);
  return \`\${new Money(250)}\` + JSON.stringify({ m: new Money(5) }) + (Number(count) + 1) + [...new Range(3)].join();
}
`);

keeps('getters, setters and static members', `
const log: string[] = [];
class Box {
  private held = 1;
  static made = Box.note('field');
  static { log.push('block'); }
  static note(text: string): string { log.push('note ' + text); return text; }
  get size(): number { log.push('get'); return this.held; }
  set size(value: number) { log.push('set ' + value); this.held = value; }
}
export function main(): string {
  const box = new Box();
  box.size = 3;
  box.size += 2;
  const { size } = box;
  return [size, Box.made, ...log].join('|');
}
`);

keeps('members named by a key', `
class Tool {
  start(): string { return 'started'; }
  stop(): string { return 'stopped'; }
}
const KEY = 'start';
export function main(): string { const tool = new Tool(); return tool[KEY]() + tool['stop'](); }
`);

keeps('classes passed as values and made through a base class', `
abstract class Shape { abstract area(): number; describe(): string { return this.name() + ':' + this.area(); } name(): string { return 'shape'; } }
class Square extends Shape { constructor(private readonly side: number) { super(); } area(): number { return this.side ** 2; } override name(): string { return 'square'; } }
class Line extends Shape { constructor(private readonly length: number) { super(); } area(): number { return 0 * this.length; } }
const make = (Kind: new (n: number) => Shape, n: number): Shape => new Kind(n);
export function main(): string { return [make(Square, 3), make(Line, 2)].map(shape => shape.describe()).join(); }
`);

keeps('the members a caller can use of a class the entry shows', `
export class Counter {
  private n = 0;
  next(): number { return ++this.n; }
  get last(): number { return this.n; }
  reset(): void { this.n = 0; }
}
export function main(): string { const c = new Counter(); c.next(); return String(c.last); }
`);

keeps('a module used as an object', `
import * as tools from './tools';
const read = (t: typeof tools): string => t.first(2) + t.second(3);
export function main(): string { return read(tools); }
`, ['main'], { 'tools.ts': `
export const first = (n: number): string => 'f' + n;
export function second(n: number): string { return 's' + helper(n); }
function helper(n: number): number { return n * 2; }
` });

keeps('what the modules do as they load', `
import { seen } from './registry';
import './plugin';
export function main(): string { return seen.join(); }
`, ['main'], {
  'registry.ts': `
export const seen: string[] = [];
export function register(name: string, run: () => string): void { seen.push(name + run()); }
`,
  'plugin.ts': `
import { register } from './registry';
function first(): string { return '1'; }
const second = (): string => '2';
register('a', first);
for (const run of [second]) register('b', run);
`,
});

keeps('functions held in tables, defaults and closures', `
const double = (n: number): number => n * 2;
function triple(n: number): number { return n * 3; }
const half = (n: number): number => n / 2;
const table: Record<string, (n: number) => number> = { double, triple };
const apply = (n: number, f: (n: number) => number = half): number => f(n);
export function main(): string { return Object.values(table).map(f => f(5)).join() + apply(8) + apply(1, double); }
`);

keeps('functions import() gives, by every form of use', `
export async function main(): Promise<string> {
  const ns = await import('./lazy');
  const { second: taken } = await import('./lazy');
  const key = 'third';
  return ns.first() + taken() + ns[key]() + await import('./lazy').then(m => m.default());
}
`, ['main'], { 'lazy.ts': `
export const first = (): string => '1';
export function second(): string { return inner('2'); }
export const third = (): string => '3';
const inner = (text: string): string => '<' + text + '>';
export default function (): string { return 'd'; }
` });

keeps('conversions no code names', `
class Money { constructor(readonly cents: number) {} toString(): string { return '$' + this.cents / 100; } }
class Count { constructor(private readonly n: number) {} valueOf(): number { return this.n; } }
export function main(): string {
  const count = new Count(4);
  return \`\${new Money(250)}\` + (+count + 1);
}
`);

keeps('setters filled from data', `
class Settings {
  private held = 0;
  set level(value: number) { this.held = value * 2; }
  shown(): string { return 'level ' + this.held; }
}
export function main(): string {
  const settings = new Settings();
  Object.assign(settings, { level: 4 });
  return settings.shown();
}
`);

test('members only a Rust caller uses stay', t => {
  const space = workspace(t);
  space.write('entry.ts', `${DEAD}
export class Counter {
  private n = 0;
  next(): number { return ++this.n; }
  reset(): void { this.n = 10; }
}
export function counter(): Counter { return new Counter(); }
`);
  const result = space.compile();
  assert.equal(result.status, 0, result.stderr);
  const shown = runRustMain(space.read('generated.rs'), dependencies(space), `#[allow(dead_code, unused_imports)]
mod generated;
fn main() { let c = generated::counter(); generated::counter_reset(&c); println!("{}", generated::counter_next(&c)); }
`, space.directory);
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(shown.stdout.trim(), '11');
});

// (A package of several files is left as it is: its modules load each other.)
test('packages compiled from source stay whole', t => packages.matchesNode(t, [{ teller: {
  'package.json': JSON.stringify({ name: 'teller', version: '1.0.0', main: 'index.js', types: 'index.d.ts' }),
  'index.js': "'use strict';\nvar parts = require('./parts');\nexports.tell = function tell(text) { return parts.wrap('' + text); };\nexports.unused = function unused(n) { return parts.wrap(String(n)); };\n",
  'parts.js': "'use strict';\nexports.wrap = function wrap(text) { return '[' + text + ']'; };\n",
  'index.d.ts': 'export declare function tell(text: string): string;\nexport declare function unused(n: number): string;\n',
} }], `${DEAD}
import { tell } from 'teller';
export function main(): string { return tell('rain'); }
`, ['--compile-package', 'teller']));
