import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

test('await using waits for asynchronous disposers in reverse order and propagates their failures', async t => {
  await compareAwaited(t, `/// <reference lib="esnext.disposable" />
class Log { text = ''; append(s: string): void { this.text += s; } }
class Handle {
  constructor(public log: Log, public key: string) {}
  [Symbol.dispose](): void { this.log.append('sync'); }
  async [Symbol.asyncDispose](): Promise<void> {
    this.log.append('start' + this.key);
    await Promise.resolve();
    this.log.append('end' + this.key);
    if (this.key === 'bad') throw new Error('cleanup');
  }
}
export async function clean(): Promise<string> {
  const log = new Log();
  {
    await using a = new Handle(log, 'A');
    await using b = new Handle(log, 'B');
    log.append('body');
  }
  try {
    await using c = new Handle(log, 'bad');
  } catch (e) { log.append(e instanceof Error ? e.message : '?'); }
  try {
    await using c = new Handle(log, 'bad');
    throw new Error('body');
  } catch (e) { log.append(e instanceof Error ? e.name : '?'); }
  const d = new Handle(log, 'D');
  await d[Symbol.asyncDispose]();
  return log.text;
}`, ['clean']);
});

test('using declarations acquire once and dispose in reverse order on every scope exit', async t => {
  await compareStrings(t, `/// <reference lib="esnext.disposable" />
class Log { text = ''; append(s: string): void { this.text += s; } }
class Resource {
  constructor(public log: Log, public id: string, public fails: boolean = false) {
    log.text += '+' + id;
  }
  [Symbol.dispose](): void {
    this.log.append('-' + this.id);
    if (this.fails) throw new Error('close ' + this.id);
  }
}
class Child extends Resource {
  [Symbol.dispose](): void { this.log.append('child'); super[Symbol.dispose](); }
}
function leave(log: Log): string {
  using a = new Resource(log, 'a'), b = new Resource(log, 'b');
  return log.text;
}
function maybe(log: Log, use: boolean): void {
  using resource = use ? new Resource(log, 'maybe') : null;
  log.text += '!';
}
function open(log: Log): Resource { log.text += '?'; throw new Error('open'); }
export function order(): string {
  const log = new Log();
  using nothing = null;
  using absent = undefined;
  const before = leave(log);
  maybe(log, false);
  maybe(log, true);
  { using child: Resource = new Child(log, 'sub'); }
  for (let i = 0; i < 3; i++) {
    using x = new Resource(log, String(i));
    if (i === 0) continue;
    break;
  }
  const explicit = new Resource(log, 'z');
  explicit[Symbol.dispose]();
  return before + ':' + log.text;
}
export function failure(): string {
  const log = new Log();
  try {
    using a = new Resource(log, 'a');
    using failed = open(log);
  } catch (e) { log.text += e instanceof Error ? e.message : '?'; }
  try {
    using b = new Resource(log, 'b', true);
  } catch (e) { log.text += e instanceof Error ? e.message : '?'; }
  try {
    using c = new Resource(log, 'c', true);
    throw new Error('body');
  } catch (e) { log.text += e instanceof Error ? e.name + ':' + e.message : '?'; }
  return log.text;
}`, ['order', 'failure']);
});

test('nullable await using and synchronous fallback match Node cleanup and microtask order', async t => {
  await compareAwaited(t, `/// <reference lib="esnext.disposable" />
class Log {
  text = '';
  append(s: string): void { this.text += s; }
}
function ticks(log: Log): void {
  queueMicrotask(() => {
    log.append('1');
    queueMicrotask(() => {
      log.append('2');
      queueMicrotask(() => { log.append('3'); });
    });
  });
}
class Sync {
  constructor(public log: Log, public id: string) {}
  [Symbol.dispose](): void {
    this.log.append(this.id);
    if (this.id === 'F') throw new Error('sync');
  }
}
class Inherited extends Sync {}
class Preferred extends Sync {
  async [Symbol.asyncDispose](): Promise<void> { this.log.append('preferred'); }
}
class EarlyThrow {
  [Symbol.asyncDispose](): Promise<void> { throw new Error('before promise'); }
}
class ReturnsPromise {
  constructor(public log: Log) {}
  async [Symbol.dispose](): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    this.log.append('late');
  }
}
function failAcquire(): Sync { throw new Error('acquire'); }
class Async {
  constructor(public log: Log) {}
  async [Symbol.asyncDispose](): Promise<void> {
    this.log.append('A');
    await Promise.resolve();
    this.log.append('B');
  }
}
async function maybe(log: Log, present: boolean): Promise<void> {
  {
    await using sync = present ? new Sync(log, 'S') : null;
    await using item = present ? new Async(log) : undefined;
    ticks(log);
  }
  log.append('!');
}
export async function nullable(): Promise<string> {
  const log = new Log();
  await maybe(log, false);
  await maybe(log, true);
  return log.text;
}
export async function empty(): Promise<string> {
  const log = new Log();
  {
    await using a = null;
    using b = new Sync(log, 'T');
    await using c = undefined;
    await using d = null;
    ticks(log);
  }
  return log.text;
}
export async function grouped(): Promise<string> {
  const log = new Log();
  {
    await using a = null;
    using b = new Sync(log, 'T');
    await using c = undefined;
    await using d = new Sync(log, 'S');
    ticks(log);
  }
  return log.text;
}
async function dynamic(log: Log, resource: Sync | null | undefined): Promise<void> {
  {
    await using value = resource;
    ticks(log);
  }
  log.append('!');
}
export async function dynamicCleanup(): Promise<string> {
  const log = new Log();
  await dynamic(log, new Preferred(log, 'wrong'));
  await dynamic(log, new Inherited(log, 'inherited'));
  await dynamic(log, null);
  await dynamic(log, undefined);
  return log.text;
}
export async function ignoredReturn(): Promise<string> {
  const log = new Log();
  {
    await using value = new ReturnsPromise(log);
    ticks(log);
  }
  log.append('!');
  await Promise.resolve();
  return log.text;
}
export async function failures(): Promise<string> {
  const log = new Log();
  try {
    await using a = new Sync(log, 'S');
    await using b = new Sync(log, 'F');
    ticks(log);
  } catch (e) { log.append(e instanceof Error ? e.message : '?'); }
  try {
    await using c = new Sync(log, 'F');
    ticks(log);
    throw new Error('body');
  } catch (e) { log.append(e instanceof Error ? e.name + ':' + e.message : '?'); }
  try {
    await using a = undefined;
    await using b = new EarlyThrow();
    ticks(log);
  } catch (e) { log.append(e instanceof Error ? e.message : '?'); }
  try {
    await using a = new Sync(log, 'F');
    ticks(log);
    await using b = failAcquire();
  } catch (e) { log.append(e instanceof Error ? e.name : '?'); }
  return log.text;
}`, ['nullable', 'empty', 'grouped', 'dynamicCleanup', 'ignoredReturn', 'failures']);
});

const DISPOSABLE = '/// <reference lib="esnext.disposable" />\n';

// Records and the library's Disposable interface can be resources: `using` calls their
// [Symbol.dispose] (or, for `await using`, [Symbol.asyncDispose]) function field.
test('a record disposer can be called directly', async t => {
  await compareStrings(t, DISPOSABLE + `
class Log { text = ''; }
function open(log: Log, label: string): Disposable {
  return { [Symbol.dispose]() { log.text += label; } };
}
export function direct(): string {
  const log = new Log();
  const r = open(log, 'a');
  r[Symbol.dispose]();
  return log.text;
}
`, ['direct']);
});

test('using disposes records in reverse order', async t => {
  await compareStrings(t, DISPOSABLE + `
class Log { text = ''; }
function open(log: Log, label: string): Disposable {
  return { [Symbol.dispose]: () => { log.text += label; } };
}
export function scoped(): string {
  const log = new Log();
  {
    using a = open(log, 'a');
    using b = { [Symbol.dispose]() { log.text += 'b'; } };
    log.text += '-';
  }
  return log.text;
}
`, ['scoped']);
});

test('record disposers read this, skip null resources and propagate failures', async t => {
  await compareStrings(t, DISPOSABLE + `
class Log { text = ''; }
export function hooks(): string {
  const log = new Log();
  try {
    using a = { label: 'a', [Symbol.dispose]() { log.text += this.label; } };
    using n = log.text.length > 10 ? { [Symbol.dispose]() { log.text += 'n'; } } : null;
    using b = { [Symbol.dispose]: () => { log.text += 'b'; if (log.text.length > 1) throw new Error('boom'); } };
    log.text += '-';
    return 'early';
  } catch (e) {
    log.text += '!' + (e instanceof Error ? e.message : '?');
  }
  return log.text;
}
`, ['hooks']);
});

test('await using waits for record async disposers and pauses after synchronous ones', async t => {
  await compareAwaited(t, DISPOSABLE + `
class Log { text = ''; }
function tick(log: Log, s: string): Promise<void> { return Promise.resolve().then(() => { log.text += s; }); }
export async function asyncHooks(): Promise<string> {
  const log = new Log();
  {
    await using a = { [Symbol.asyncDispose]: () => tick(log, 'a') };
    await using b = { [Symbol.dispose]() { log.text += 'b'; } };
    void Promise.resolve().then(() => { log.text += 'j'; });
    log.text += '-';
  }
  return log.text;
}
`, ['asyncHooks']);
});

test('a class instance passed as Disposable disposes the instance', async t => {
  await compareStrings(t, DISPOSABLE + `
class Log { text = ''; }
class Res { constructor(public log: Log, public id: string) {} [Symbol.dispose](): void { const log = this.log; log.text += this.id; this.id += '+'; } }
function scope(d: Disposable, log: Log): void { using x = d; log.text += '-'; }
export function cls(): string {
  const log = new Log();
  const r = new Res(log, 'r');
  scope(r, log);
  scope(r, log);
  return log.text + r.id;
}
`, ['cls']);
});

test('unsupported resource declarations fail before replacing generated output', async t => {
  await rejects(t, [
    ['static disposer', 'class File { static [Symbol.dispose](): void {} } export function f(): number { return 1; }',
      /\[Symbol.dispose\] must be an instance method/],
    ['static async disposer', 'class File { static async [Symbol.asyncDispose](): Promise<void> {} } export function f(): number { return 1; }',
      /\[Symbol.asyncDispose\] must be an instance method/],
    ['a record whose fields change', 'export function f(): number { const r = { n: 0, [Symbol.dispose]() {} }; r.n++; { using x = r; } return r.n; }',
      /using needs a record whose fields do not change/],
  ], '/// <reference lib="esnext.disposable" />\n');
});

test('Object.prototype.toString reads the tag once and bypasses primitive conversion', async t => {
  await compareStrings(t, `
class Tagged {
  calls = 0;
  get [Symbol.toStringTag](): string { this.calls++; return 'custom'; }
  [Symbol.toPrimitive](hint: string): string { return 'wrong'; }
  toString(): string { return 'wrong'; }
}
function which(value: number | string | boolean): string {
  return Object.prototype.toString.call(value);
}
function maybe(value: string | null | undefined): string {
  return Object.prototype.toString.call(value);
}
function buffer(value: ArrayBuffer): string { return Object.prototype.toString.call(value); }
function nullable(value: string | null): string { return Object.prototype.toString.call(value); }
export function tags(): string {
  const x = new Tagged();
  let n = 0;
  const out = [Object.prototype.toString.call(x), String(x.calls),
    Object.prototype.toString.call(++n), String(n), Object.prototype.toString.call(Symbol()),
    Object.prototype.toString.call([1]), Object.prototype.toString.call(new Date(0)),
    Object.prototype.toString.call(new Uint8Array(2)), Object.prototype.toString.call(new Uint16Array(3)),
    Object.prototype.toString.call(new Map<string, string>()), Object.prototype.toString.call(new Set<number>()),
    Object.prototype.toString.call(/ab/g), Object.prototype.toString.call(null), Object.prototype.toString.call(undefined),
    buffer(new ArrayBuffer(3)), which(false), which(3), which('s'), maybe('x'), maybe(null), maybe(undefined), nullable(null)];
  return out.join('/');
}`, ['tags']);
});

test('record tags and direct class conversion hooks match JavaScript', async t => {
  await compareStrings(t, `
type Tagged = { name: string, [Symbol.toStringTag]?: string };
function describe(item: Tagged): string {
  return [Object.prototype.toString.call(item), String(item), item[Symbol.toStringTag] ?? '-',
    String(Object.hasOwn(item, Symbol.toStringTag))].join('/');
}
let calls = 0;
function make(): Tagged { calls++; return { name: 'a', [Symbol.toStringTag]: 'one' }; }
function tag(value: number | string | null | undefined): string {
  return Object.prototype.toString.call({ [Symbol.toStringTag]: value });
}
export function records(): string {
  const item = make();
  const alias = item;
  const copy: Tagged = { ...item };
  alias[Symbol.toStringTag] = 'two';
  const OTHER = Symbol.for('Symbol.toStringTag');
  const mixed = { name: 'b', [OTHER]: 'other', [Symbol.toStringTag]: 'literal' };
  return [describe(item), describe(copy), describe({ name: 'missing' }), JSON.stringify(mixed),
    String(mixed), Object.prototype.toString.call(make()), String(calls), String(Symbol.toStringTag in mixed),
    tag('custom'), tag(42), tag(null), tag(undefined), String({ [Symbol.toStringTag]: false })].join('|');
}
class Base {
  get [Symbol.toStringTag](): string { return 'base'; }
  [Symbol.toPrimitive](hint: string): string { return hint + ':' + this[Symbol.toStringTag]; }
}
class Child extends Base {
  get [Symbol.toStringTag](): string { return 'child'; }
}
function direct(obj: Base): string { return obj[Symbol.toStringTag] + '/' + obj[Symbol.toPrimitive]('custom'); }
export function hooks(): string { return direct(new Base()) + '|' + direct(new Child()); }
`, ['records', 'hooks']);
});

test('nullable dictionary and Map entries distinguish null from absent keys', async t => {
  await compareStrings(t, `
export function lookups(): string {
  const k = Symbol();
  const missing = Symbol();
  const symbols: Record<symbol, string | null> = { [k]: null };
  const strings: Record<string, string | null> = { x: null, y: 'ok' };
  const map = new Map<symbol, string | null>();
  map.set(k, null);
  return String(symbols[k] === null) + String(symbols[missing] === null)
    + String(strings.x === undefined) + String(strings.z === undefined)
    + String(strings['y']) + String(strings['z']) + String(strings['x'])
    + String(map.get(k) === undefined) + String(map.get(missing) === null)
    + String(map.get(k)) + String(map.get(missing));
}
`, ['lookups']);
});

// Symbol descriptions and conversions, the global registry (`Symbol.for`, `Symbol.keyFor`), and
// symbols as values compared by identity.
const SOURCE = `
const EOF = Symbol('eof');
const PLAIN = Symbol();
const SHARED = Symbol.for('app.shared');
const ITERATOR = Symbol.iterator;
function tag(name: string): symbol {
  return Symbol(name);
}
export function descriptions(): string {
  const n = 12;
  const out = [EOF.description ?? '-', String(PLAIN.description), EOF.toString(), String(PLAIN), String(Symbol('')),
    String(Symbol(undefined).description), Symbol(n).toString(), tag('x').description ?? '-', String(EOF.valueOf() === EOF)];
  return out.join('|');
}
export function identity(): string {
  const a = tag('same');
  const b = tag('same');
  const c: symbol | undefined = a;
  return [a === b, a === a, c === a, c === undefined, EOF === EOF, Symbol.for('app.shared') === SHARED, Symbol.for('other') === SHARED]
    .map(x => String(x)).join(',');
}
export function registry(): string {
  const key = 'app.' + 'shared';
  return [Symbol.keyFor(SHARED) ?? '-', Symbol.keyFor(EOF) ?? '-', String(Symbol.keyFor(Symbol.for(key)) === key),
    Symbol.for('app.shared').description ?? '-', Symbol.for('late').toString(), String(Symbol.keyFor(Symbol('late')))].join('|');
}
export function wellknown(): string {
  const all: symbol[] = [Symbol.iterator, Symbol.asyncIterator, Symbol.hasInstance, Symbol.match, Symbol.matchAll,
    Symbol.isConcatSpreadable, Symbol.replace, Symbol.search, Symbol.species, Symbol.split, Symbol.toPrimitive,
    Symbol.toStringTag, Symbol.unscopables];
  const other = Symbol.for('Symbol.iterator');
  return [String(ITERATOR === Symbol.iterator), String(ITERATOR === other), String(ITERATOR === Symbol('Symbol.iterator')),
    String(Object.is(ITERATOR, Symbol.iterator)), String(Object.is(ITERATOR, other)),
    String(all.includes(ITERATOR)), String(all.indexOf(other)), String(all.lastIndexOf(Symbol.matchAll)),
    String(Symbol.keyFor(ITERATOR)), Symbol.asyncIterator.description ?? '-', all.map(s => String(s)).join(',')].join('|');
}
export function collections(): string {
  const one = Symbol('same');
  const two = Symbol('same');
  const ids = new Map<symbol, number>([[one, 1], [two, 2], [ITERATOR, 3], [SHARED, 4]]);
  ids.set(Symbol.iterator, 5);
  const unique = new Set<symbol>([one, two, one, Symbol.iterator, ITERATOR]);
  unique.add(Symbol.for('app.shared'));
  unique.delete(one);
  const out = [String(ids.size), String(ids.get(Symbol.for('app.shared'))), String(ids.get(ITERATOR)),
    String(ids.has(Symbol('same'))), String(unique.size), String(unique.has(one)), String(unique.has(two))];
  for (const [key, value] of ids) out.push(String(key) + ':' + value);
  for (const key of unique) out.push(String(key));
  return out.join('|');
}
`;

test('symbols match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['descriptions', 'identity', 'registry', 'wellknown', 'collections']);
});

const KEYS = `
import { EDGE, SHARED } from './keys';
const OTHER = Symbol('edge');
const registryKey = 'edge';
const AGAIN = Symbol.for(registryKey);
type Tagged = { label: string } & { [EDGE]?: string, [OTHER]: number };
export function records(): string {
  const a: Tagged = { label: 'a', [OTHER]: 7 };
  const b: Tagged = { ...a, [EDGE]: 'b' };
  return [a[EDGE] ?? '-', b[EDGE] ?? '-', String(b[OTHER]), JSON.stringify(b)].join('|');
}
export function updates(): string {
  const a = { [EDGE]: 1, [OTHER]: 2, __tsr_symbol_0: 'plain' };
  const alias = a;
  alias[EDGE]++;
  a[OTHER] += 4;
  return [String(a[EDGE]), String(alias[OTHER]), a.__tsr_symbol_0,
    String(Object.prototype.hasOwnProperty.call(a, OTHER))].join(':');
}
class Box {
  [EDGE]: number;
  constructor(n: number) { this[EDGE] = n; }
  static [EDGE](): number { return 1; }
  [OTHER](n: number): number { this[EDGE] += n; return this[EDGE]; }
}
export function classes(): string {
  const box = new Box(Box[EDGE]());
  box[EDGE]++;
  return String(box[OTHER](3)) + ':' + box[EDGE];
}
class Counter {
  [SHARED] = 0;
  bump(): void { this[SHARED]++; }
}
class Derived extends Counter {
  read(): number { return this[SHARED]; }
}
export function registered(): string {
  const local = Symbol.for('edge');
  const obj = { [SHARED]: 1, [AGAIN]: 2, [local]: 3, [EDGE]: 10 };
  obj[AGAIN]++;
  const counter = new Derived();
  counter.bump();
  return [obj[SHARED], obj[AGAIN], obj[local], obj[EDGE], counter.read()].join(':');
}
function makePair(n: number): string {
  const left = Symbol('edge');
  const right = Symbol('edge');
  const pair = { [left]: n, [right]: 2 };
  pair[left] += pair[right];
  return String(pair[left]) + ':' + pair[right];
}
export function fresh(): string {
  return makePair(1) + '|' + makePair(3);
}
`;

test('record membership evaluates dynamic symbol keys once and compares identity', async t => {
  await compareStrings(t, `
import { EDGE } from './keys';
const OTHER = Symbol('edge');
const SHARED = Symbol.for('edge');
type Item = { edge: string, [EDGE]?: string | undefined, [OTHER]: number, [SHARED]: number };
function check(item: Item, key: symbol): string {
  return [String(key in item), String(Object.hasOwn(item, key)),
    String(Object.prototype.hasOwnProperty.call(item, key))].join(',');
}
let trace = '';
function key(): symbol { trace += 'K'; return EDGE; }
function item(): Item { trace += 'I'; return { edge: 'plain', [OTHER]: 1, [SHARED]: 2 }; }
export function membership(): string {
  const a = item();
  const b: Item = { ...a, [EDGE]: undefined };
  const local = Symbol('edge');
  const pair = { [local]: 3, edge: 'plain' };
  const plain = { edge: 'plain' };
  return [check(a, EDGE), check(b, EDGE), check(a, OTHER), check(a, Symbol.for('edge')),
    check(a, Symbol('edge')), check(b, Symbol.iterator), String(local in pair), String(Object.hasOwn(pair, EDGE)),
    String(key() in plain), String(Object.hasOwn(plain, key())), String(Object.hasOwn(pair, 'edge')),
    String(key() in item()), String(Object.hasOwn(item(), key())), String(Object.prototype.hasOwnProperty.call(item(), key())),
    trace].join('|');
}`, ['membership'], { 'keys.ts': "export const EDGE = Symbol('edge');" });
});

test('Object.getOwnPropertySymbols preserves record identity, presence and insertion order', async t => {
  await compareStrings(t, `
import { A } from './keys';
const B = Symbol('edge');
const REG = Symbol.for('edge');
const ALIAS = Symbol.for('edge');
function label(key: symbol): string {
  return key === A ? 'a' : key === B ? 'b' : key === Symbol.toStringTag ? 'tag' : Symbol.keyFor(key) ?? '?';
}
type Row = { first: string, [A]: number, [B]: number, last: string };
function plain(row: Row): string {
  return Object.keys(row).join(',') + '/' + Object.getOwnPropertySymbols(row).map(label).join(',');
}
function stringsOnly(flip: boolean): string {
  const record = flip ? { x: 1, [A]: true, y: 2, [B]: false } : { [B]: false, x: 9, [A]: true, y: 2 };
  return Object.keys(record).join(',') + JSON.stringify(record);
}
let calls = 0;
function make(): Row { calls++; return { [B]: 1, first: 'x', [A]: 2, last: 'y' }; }
let trace = '';
function touch(letter: string): number { trace += letter; return 1; }
export function ordered(): string {
  const local = Symbol('edge');
  const own = { [local]: 1, name: 'a' };
  const mixed = { [REG]: true, [B]: 1, name: 'n', [ALIAS]: false, [Symbol.toStringTag]: 'tag' };
  const extra = { ...mixed, [A]: 4 };
  return [plain(make()), plain({ first: 'u', last: 'v', [B]: 3, [A]: 4 }),
    Object.getOwnPropertySymbols(extra).map(label).join(','),
    String(Object.getOwnPropertySymbols({ x: touch('z') }).length),
    Object.getOwnPropertySymbols({ [A]: touch('a'), x: touch('x'), [B]: touch('b') }).map(label).join(','),
    String(Object.getOwnPropertySymbols(own)[0] === local), String(calls), trace, stringsOnly(true), stringsOnly(false)].join('|');
}
type Mutable = { [A]?: number | undefined, id: number, [B]?: number, [REG]: string };
function show(row: Mutable): string {
  return Object.getOwnPropertySymbols(row).map(label).join(',');
}
function update(reverse: boolean): string {
  const row: Mutable = { id: 3, [REG]: 'initial' };
  const alias = row;
  const before = show(row);
  if (reverse) alias[B] = 1;
  row[A] = undefined;
  if (!reverse) alias[B] = 1;
  const copy = { ...row };
  row[B] = 2;
  row[A] = 5;
  return [before, show(alias), show(copy)].join('/');
}
export function presence(): string { return update(false) + '|' + update(true); }
`, ['ordered', 'presence'], { 'keys.ts': "export const A = Symbol('edge');" });
});

test('Object.getOwnPropertySymbols preserves per-instance order through calls, copies and updates', async t => {
  await compareStrings(t, `
const A = Symbol('same'), B = Symbol('same'), C = Symbol.for('C'), ALIAS = Symbol.for('C');
type Row = { [A]: number; [B]: number; name: string };
let trace = '';
function touch(s: string): number { trace += s; return s.length; }
function make(swap: boolean): Row {
  return swap ? { [A]: touch('a'), name: 'a', [B]: touch('b') }
    : { [B]: touch('b'), [A]: touch('a'), name: 'b' };
}
function label(key: symbol): string { return key === A ? 'A' : key === B ? 'B' : 'C'; }
function show(row: Row): string { return Object.getOwnPropertySymbols(row).map(label).join(''); }
function inspect(swap: boolean): string {
  const row = make(swap);
  const copy = { ...row, [A]: 7 };
  const extra = { ...row, [C]: 5, [ALIAS]: 6 };
  const { name, ...rest } = row;
  return [show(row), show(copy), Object.getOwnPropertySymbols(extra).map(label).join(''),
    Object.getOwnPropertySymbols(rest).map(label).join(''), name, Object.keys(row).join(','), JSON.stringify(row)].join('/');
}
type Mutable = { [A]?: number | undefined; [B]?: number | undefined; [C]?: number; id: number };
type Sparse = { [A]?: number | undefined; [B]?: number; name: string };
function sparse(swap: boolean, present: boolean): string {
  const row: Sparse = !present ? { [B]: 1, name: 'x' }
    : swap ? { [B]: 1, [A]: undefined, name: 'x' } : { [A]: undefined, name: 'x', [B]: 1 };
  const copy = { ...row };
  return Object.getOwnPropertySymbols(copy).map(label).join('') + ':' + String(Object.hasOwn(row, A));
}
function mutable(swap: boolean): string {
  const row: Mutable = swap ? { [B]: 2, id: 1, [A]: undefined } : { [A]: 1, [B]: 2, id: 1 };
  const alias = row;
  const first = Object.getOwnPropertySymbols(alias).map(label).join('');
  alias[A] = 9;
  row[C] = 3;
  const copy = { ...row };
  return first + '/' + Object.getOwnPropertySymbols(row).map(label).join('')
    + '/' + Object.getOwnPropertySymbols(copy).map(label).join('') + '/' + String(Object.hasOwn(row, A));
}
export function order(): string {
  return [inspect(true), inspect(false), trace, mutable(true), mutable(false),
    sparse(true, true), sparse(false, true), sparse(false, false)].join('|');
}`, ['order']);
});

test('Object.getOwnPropertySymbols lists instance fields in base-to-derived order', async t => {
  await compareStrings(t, `
const A = Symbol('a'), B = Symbol('b'), C = Symbol.for('c'), D = Symbol('d'), E = Symbol('e');
let calls = 0;
class Base {
  static [D] = 1;
  [A] = 1;
  [B](): string { return 'method'; }
  get [D](): string { calls++; return 'getter'; }
}
class Child extends Base {
  readonly [Symbol.toStringTag] = 'Child';
  [C] = 2;
}
class Leaf extends Child {
  [E]?: number;
}
function make(): Base { calls++; return new Child(); }
function show(item: Base): string {
  const symbols = Object.getOwnPropertySymbols(item);
  return symbols.map(s => String(s)).join(',');
}
export function run(): string {
  return [show(new Base()), show(new Child()), show(new Leaf()),
    String(Object.getOwnPropertySymbols(make())[0] === A), String(calls)].join('|');
}`, ['run']);
});

test('runtime choices among declared symbol fields preserve identity and evaluation order', async t => {
  await compareStrings(t, `
import { LEFT } from './keys';
const RIGHT = Symbol('edge');
const SHARED = Symbol.for('edge');
type Key = typeof LEFT | typeof RIGHT | typeof SHARED;
type Item = { label: string, [LEFT]: number, [RIGHT]: number, [SHARED]: number };
let trace = '';
function pick(n: number): Key { trace += 'K'; return n === 0 ? LEFT : n === 1 ? RIGHT : SHARED; }
function single(): typeof LEFT { trace += 'S'; return LEFT; }
function visit(item: Item): Item { trace += 'O'; return item; }
function change(item: Item): number { trace += 'V'; item[RIGHT] = 99; return 4; }
function bump(item: Item, key: Key): void { item[key]++; }
function read(item: Item, key: Key): number { return item[key]; }
type PartialItem = { label: string, [LEFT]?: string, [RIGHT]: string };
function optional(item: PartialItem, key: typeof LEFT | typeof RIGHT): string {
  return item[key] ?? '-';
}
export function selected(): string {
  const item: Item = { label: 'mixed', [LEFT]: 1, [RIGHT]: 2, [SHARED]: 3 };
  const alias = item;
  const first = visit(item)[pick(2)];
  visit(alias)[pick(1)] += change(item);
  bump(alias, LEFT);
  item[pick(2)] = read(item, RIGHT) + 5;
  item[single()]++;
  const other: PartialItem = { label: 'label', [RIGHT]: 'R' };
  return [item.label, String(first), String(alias[single()]), String(read(item, RIGHT)), String(read(alias, SHARED)),
    optional(other, LEFT), optional(other, RIGHT), trace].join('|');
}`, ['selected'], { 'keys.ts': "export const LEFT = Symbol('edge');" });
});

test('unique symbol properties match JavaScript', async t => {
  await compareStrings(t, KEYS, ['records', 'updates', 'classes', 'registered', 'fresh'], {
    'keys.ts': "export const EDGE = Symbol('edge'); export const SHARED = Symbol.for('edge');",
  });
});

const DYNAMIC = `
type Table = Record<symbol, string>;
function label(prefix: string, id: number): symbol {
  return Symbol.for(prefix + '.' + id);
}
export function dynamic(): string {
  const a = label('app', 1);
  const b = Symbol('app.1');
  const table: Table = { [a]: 'first', [b]: 'second', [Symbol.for('app.1')]: 'last' };
  table[Symbol.iterator] = 'iterator';
  table[label('app', 2)] = 'another';
  const out = [table[a] ?? '-', table[b] ?? '-', table[Symbol('app.1')] ?? '-', table[Symbol.iterator] ?? '-',
    String(a in table), String(Object.hasOwn(table, b)), String(Object.prototype.hasOwnProperty.call(table, Symbol.iterator)),
    String(Object.keys(table).length),
    Object.getOwnPropertySymbols(table).map(s => Symbol.keyFor(s) ?? String(s)).join(',')];
  delete table[Symbol.for('app.1')];
  return out.join('|') + ':' + String(a in table) + ':' + JSON.stringify(table);
}
class Cache {
  items: { [key: symbol]: number } = {};
  put(key: symbol, value: number): void { this.items[key] = value; }
  get(key: symbol): number { return this.items[key] ?? 0; }
}
export function fields(): string {
  const cache = new Cache();
  cache.put(label('a', 1), 12);
  return String(cache.get(Symbol.for('a.1')));
}
const store: Record<symbol, number> = {};
function write(table: Table, key: symbol): void {
  table[key] = 'changed';
}
export function aliases(): string {
  const table: Table = {};
  const other = table;
  const key = label('x', 3);
  other[key] = 'before';
  const before = table[key] ?? '-';
  write(other, key);
  store[key] = 9;
  return [before, table[key] ?? '-', String(key in other), String(store[key])].join('|');
}
export function inferred(): string {
  const table = { [Symbol.for('x')]: 'hi', [Symbol('x')]: 'private' };
  return table[Symbol.for('x')] ?? '-';
}
export function copies(): string {
  const table: Record<symbol, boolean> = Object.create(null);
  const key = label('flag', 1);
  table[key] = true;
  const copy = { ...table };
  delete table[key];
  return String(table[key]) + ':' + String(copy[key]);
}
`;

test('named records with an open symbol index preserve aliasing, order and key effects', async t => {
  await compareStrings(t, `
type Row = { title: string; tag: string; [key: symbol]: string };
const fixed = Symbol('same');
let trace = '';
function step(value: string): string { trace += value; return value; }
function key(value: string): symbol { return Symbol.for(step(value)); }
function set(row: Row, k: symbol): void { row[k] = 'updated'; }
function touch(row: Row): symbol { row[fixed] = 'late'; return fixed; }
function show(row: Row): string {
  return Object.getOwnPropertySymbols(row).map(s => s === fixed ? 'private' : Symbol.keyFor(s) ?? String(s)).join(',');
}
export function main(): string {
  const row: Row = { tag: step('a'), [key('b')]: step('c'), title: step('d'), [fixed]: step('e'), [key('b')]: step('f') };
  const alias = row;
  const b = Symbol.for('b');
  const out = [trace, row[b] ?? '-', row[fixed] ?? '-', row[Symbol('same')] ?? '-', show(row), Object.keys(row).join(),
    Object.values(row).join(), JSON.stringify(Object.entries(row)), JSON.stringify(row)];
  set(alias, fixed);
  alias[Symbol.iterator] = 'iterator';
  out.push(row[fixed] ?? '-', String(b in row), String(Object.hasOwn(row, fixed)),
    String(Object.prototype.hasOwnProperty.call(row, Symbol.iterator)), String('title' in row));
  const copy: Row = { ...row };
  delete row[b];
  out.push(String(Object.hasOwn(alias, b)), show(copy), show(row));
  row[b] = 'last';
  delete row[fixed];
  out.push(row[touch(row)] ?? '-', show(alias), copy[fixed] ?? '-', copy[b] ?? '-');
  return out.join('|');
}
`, ['main']);
});

test('open symbol index supports shared named writes, sparse keys and optional values', async t => {
  await compareStrings(t, `
type Mutable = { id: number; extra?: number } & Record<symbol, number | undefined>;
function update(item: Mutable, k: symbol): void {
  item.id++;
  item.extra = 3;
  item[k] = undefined;
}
export function main(): string {
  const row: Mutable = { id: 1 };
  const alias = row;
  const k = Symbol('name');
  update(alias, k);
  const out = [String(row.id), Object.keys(row).join(), String(k in row), String(row[k]),
    String(Object.getOwnPropertySymbols(row)[0] === k)];
  const copy: Mutable = { ...alias };
  const extended: Mutable = { ...alias, id: 11, [k]: 4 };
  alias[k] = 9;
  delete copy[k];
  out.push(String(row[k]), String(k in copy), String(k in alias), String(extended[k]), String(extended.id));
  return out.join('|');
}
`, ['main']);
});

test('open symbol index shares declared keys and copies rest and leading spread in JS order', async t => {
  await compareStrings(t, `
const fixed = Symbol.for('fixed');
const optional = Symbol('same');
const fresh = Symbol('same');
type Row = { title: string; id: string; [fixed]: string; [optional]?: string; [k: symbol]: string };
function label(k: symbol): string { return k === optional ? 'optional' : k === fresh ? 'fresh' : Symbol.keyFor(k) ?? '?'; }
function change(r: Row): string { delete r[optional]; r[fresh] = 'changed'; return 'after'; }
function remove(r: Row, key: symbol): void { delete r[key]; }
export function main(): string {
  const row: Row = { id: 'i', [fresh]: 'f', [fixed]: 'one', title: 't', [optional]: 'present' };
  const alias = row;
  const k = Symbol.for('fixed');
  alias[k] = 'two';
  const out = [row[fixed], row[optional] ?? 'missing', Object.keys(row).join()];
  const copy: Row = { ...row, title: change(row), [fixed]: 'copy', [Symbol.for('extra')]: 'last' };
  out.push(row[fresh] ?? '-', copy[fresh] ?? '-', copy[fixed], row[fixed], copy.title,
    Object.getOwnPropertySymbols(copy).map(label).join(), Object.getOwnPropertySymbols(row).map(label).join());
  const { [fixed]: value, title, ...rest } = copy;
  out.push(value, title, String(fixed in rest), rest.id, Object.getOwnPropertySymbols(rest).map(label).join());
  delete rest[optional];
  out.push(String(optional in copy), String(optional in rest), JSON.stringify(rest));
  remove(alias, k);
  out.push(row[fixed] ?? 'missing', String(Object.hasOwn(row, fixed)));
  row[fixed] = 'again';
  out.push(Object.getOwnPropertySymbols(alias).map(label).join(), copy[fixed]);
  return out.join('|');
}
`, ['main']);
});

test('open symbol index rest can produce a standalone dictionary', async t => {
  await compareStrings(t, `
type Row = { title: string; [k: symbol]: string };
const a = Symbol('a');
const b = Symbol('b');
let calls = 0;
function pick(): symbol { calls++; return a; }
export function main(): string {
  const row: Row = { title: 'one', [a]: 'A', [b]: 'B' };
  const { title, ...other } = row;
  const alias = other;
  alias[a] = 'changed';
  const { [pick()]: taken = 'none', title: first, ...rest } = row;
  delete rest[b];
  return [title, first, taken, String(calls), String(a in rest), String(b in row), other[a] ?? '-', row[a] ?? '-'].join('|');
}
`, ['main']);
});

test('open symbol index merges ordered spread snapshots and only selected branches', async t => {
  await compareStrings(t, `
type Row = { id: string; name: string; note?: string | undefined; [key: symbol]: string };
const a = Symbol('same'), b = Symbol('same'), c = Symbol.for('c');
let trace = '';
function mark(label: string, row: Row): Row { trace += label; return row; }
function change(row: Row): string {
  trace += '!';
  delete row[a];
  row[b] = 'changed';
  return 'marker';
}
function select(flag: boolean): boolean { trace += '?'; return flag; }
function show(row: Row): string {
  return [Object.keys(row).join(), JSON.stringify(row),
    Object.getOwnPropertySymbols(row).map(k => (k === a ? 'a' : k === b ? 'b' : 'c') + row[k]).join()].join('/');
}
function merge(flag: boolean): string {
  const p: Row = { name: 'p', [a]: 'first', note: 'keep', id: '1', [b]: '2' };
  const q: Row = { id: '2', [c]: '3', name: 'q', [b]: 'last' };
  const alias = p;
  const row: Row = { [b]: 'initial', ...mark('p', p), [c]: change(alias), ...mark('q', q),
    ...(select(flag) ? mark('y', alias) : {}), ...(flag ? { [a]: 'again', note: undefined } : { [c]: 'end' }) };
  delete row[b];
  row[b] = 'new';
  const chosen: Row = { ...(select(flag) ? mark('L', p) : mark('R', q)), ...q };
  return [show(row), show(chosen), show(q), show(alias)].join('|');
}
export function main(): string { return merge(false) + merge(true) + trace; }
`, ['main']);
});

test('open symbol index snapshots mutable named fields and standalone symbol dictionaries', async t => {
  await compareStrings(t, `
type Row = { n: number; marker?: number; [key: symbol]: number };
const a = Symbol('a'), b = Symbol('b');
function change(row: Row, dict: Record<symbol, number>): number {
  row.n++;
  row[a] = 8;
  dict[b] = 9;
  return 7;
}
export function main(): string {
  const row: Row = { n: 1, [a]: 2 };
  const dict: Record<symbol, number> = { [b]: 3 };
  const snapshot: Row = { ...dict, ...row, marker: change(row, dict) };
  const other: Row = { marker: 5, ...row, ...dict };
  return [String(snapshot.n), String(snapshot[a]), String(snapshot[b]), String(snapshot.marker),
    Object.keys(snapshot).join(), String(Object.getOwnPropertySymbols(snapshot)[0] === b),
    String(other.n), String(other[a]), String(other[b]), Object.keys(other).join()].join('|');
}
`, ['main']);
});

test('open symbol index spreads share collection contents but isolate property replacements', async t => {
  await compareStrings(t, `
const key = Symbol('k');
type Row = { title: string; list: number[]; [key]: number[]; [k: symbol]: number[] };
export function main(): string {
  const row: Row = { title: 'row', list: [1], [key]: [2] };
  const other = Symbol('other');
  row[other] = [3];
  const copy: Row = { ...row };
  const { title, ...rest } = row;
  copy.list.push(4);
  copy[key].push(5);
  const more = rest[other]!;
  more.push(6);
  const before = [row.list.join(), row[key].join(), row[other]!.join(), String(copy.list === row.list),
    String(copy[key] === row[key]), String(rest[other] === row[other])].join('|');
  row.list = [7];
  row[key] = [8];
  delete row[other];
  return [title, before, copy.list.join(), rest.list.join(), copy[key].join(), rest[key].join(),
    String(other in row), String(other in copy), copy[other]!.join()].join('/');
}
`, ['main']);
});

test('open symbol index copies standalone dictionaries of collections shallowly', async t => {
  await compareStrings(t, `
type Dict = Record<symbol, number[]>;
export function main(): string {
  const key = Symbol('k');
  const source: Dict = { [key]: [1] };
  const copy: Dict = { ...source };
  const old = copy[key]!;
  old.push(2);
  const before = source[key]!.join();
  source[key] = [3];
  return [before, copy[key]!.join(), source[key]!.join(), String(old === copy[key])].join('|');
}
`, ['main']);
});

test('open symbol index merges collection spreads in evaluation order and keeps identity through rest', async t => {
  await compareStrings(t, `
type Dict = Record<symbol, number[]>;
const a = Symbol('a'), b = Symbol('b'), c = Symbol('c');
function change(source: Dict): number[] {
  const out = source[a]!;
  out.push(4);
  source[a] = [5];
  delete source[b];
  return out;
}
export function main(): string {
  const first: Dict = { [a]: [1], [b]: [2] };
  const second: Dict = { [b]: [3] };
  const merged: Dict = { ...first, [c]: change(first), ...second };
  const row: { name: string; [k: symbol]: number[] } = { name: 'row', ...merged };
  const { name, ...rest } = row;
  const alias = rest[a]!;
  alias.push(6);
  delete merged[c];
  const keys = Object.getOwnPropertySymbols(rest).map(key => String(key)).join();
  return [name, keys, first[a]!.join(), merged[a]!.join(), merged[b]!.join(), rest[c]!.join(),
    String(rest[a] === rest[c]), String(merged[b] === second[b]), String(c in merged)].join('|');
}
`, ['main']);
});

test('open symbol index preserves optional collections, typed arrays, Maps and Sets across spreads', async t => {
  await compareStrings(t, `
type Row = { bytes: Uint8Array; seen?: Set<number>; [k: symbol]: Map<string, number> };
export function main(): string {
  const key = Symbol('map');
  const row: Row = { bytes: new Uint8Array([1, 2]), seen: new Set<number>(), [key]: new Map<string, number>() };
  const copy: Row = { ...row };
  const bytes = copy.bytes;
  bytes[0] = 7;
  const seen = copy.seen!;
  seen.add(1);
  const map = copy[key]!;
  map.set('x', 12);
  const before = [row.bytes.join(), String(row.seen!.has(1)), String(row[key]!.get('x'))].join('|');
  copy[key] = new Map<string, number>();
  copy.seen = new Set<number>();
  return [before, String(row[key]!.size), String(copy[key]!.size), String(row.seen!.size), String(copy.seen.size)].join('/');
}
`, ['main']);
});

// A declared symbol field may narrow the open index value type. It is stored in the index and
// read back as the declared member.
test('declared symbol fields narrower than the open symbol index', async t => {
  await compareStrings(t, `
const key = Symbol('key');
type Other = { title: string; [key]: number; [s: symbol]: number | string };
export function f(): string {
  const row: Other = { title: 'one', [key]: 1 };
  const other = Symbol('o');
  row[other] = 'x';
  const n: number = row[key] + 1;
  row[key] = 5;
  return [row.title, String(n), String(row[key]), String(row[other]), String(Object.getOwnPropertySymbols(row).length)].join('|');
}
`, ['f']);
});

test('narrower declared symbol fields through optional fields, copies, rest and dynamic keys', async t => {
  await compareStrings(t, `
const key = Symbol('key');
const opt = Symbol('opt');
const label = Symbol.for('label');
type Other = { title: string; [key]: number; [opt]?: string; [label]: boolean; [s: symbol]: number | string | boolean };
function bump(row: Other): number { row[key] = row[key] + 2; return row[key]; }
function describe(row: Other): string {
  const o = row[opt];
  return o === undefined ? 'none' : o.toUpperCase();
}
export function f(): string {
  const row: Other = { title: 'one', [key]: 1, [label]: true };
  const before = describe(row);
  row[opt] = 'yes';
  const dyn: symbol = opt;
  const copy: Other = { ...row, [key]: 10 };
  const { [key]: k, ...rest } = row;
  const viaDyn = row[dyn];
  delete row[opt];
  return [before, describe(row), describe(copy), String(bump(row)), String(k), String(rest[label]), String(viaDyn),
    String(opt in row), String(opt in copy), String(row[label] && !copy[label]), String(Object.getOwnPropertySymbols(copy).length)].join('|');
}
`, ['f']);
});

// A declared symbol field may also be a narrower union than the index value type: it is stored
// in the index and read back as that union.
test('declared symbol fields of a narrower union than the open symbol index', async t => {
  await compareStrings(t, `
const tag = Symbol('tag');
const other = Symbol('other');
type Row = { title: string; [tag]: number | boolean; [key: symbol]: number | string | boolean };
function flip(row: Row): string { const v = row[tag]; row[tag] = typeof v === 'number' ? v > 0 : 1; return typeof row[tag]; }
export function f(): string {
  const row: Row = { title: 'one', [tag]: 1, [other]: 'x' };
  const a = row[tag];
  row[tag] = true;
  const b = row[tag];
  const k: symbol = other;
  const copy: Row = { ...row, [tag]: 2 };
  return typeof a + a + typeof b + b + String(row[k]) + Object.getOwnPropertySymbols(row).length + (tag in row)
    + flip(copy) + flip(copy) + String(copy[tag]) + String(row[tag] === true);
}
`, ['f']);
});

test('open symbol index rejects copies that would share or lose symbol entries', async t => {
  await rejects(t, [
    ['named properties cannot disappear into a dictionary', `export function f(): number {
      const source: { items: number[]; [k: symbol]: number[] } = { items: [1] };
      const dict: Record<symbol, number[]> = { ...source };
      return Object.keys(dict).length;
    }`, /only symbol dictionaries can be copied/u],
    ['different index signatures', `export function f(): string {
      const numeric: { title: string; [k: symbol]: number } = { title: 'one' };
      const other: { title: string; [k: symbol]: number | string } = { ...numeric };
      return other.title;
    }`, /preserve its index signature/u],
  ], 'type Row = { title: string; [key: symbol]: string };\n');
});

test('dynamic boxing transfers symbol identity, order and sparse values to a shared object', async t => {
  await compareStrings(t, `
const a = Symbol('same'), b = Symbol('same'), c = Symbol.for('same');
type Row = { title: string; [k: symbol]: number | undefined };
type Data = Record<PropertyKey, unknown>;
function keys(data: Data): string {
  return Object.getOwnPropertySymbols(data).map(k => k === a ? 'a' : k === b ? 'b' : k === c ? 'c' : '?').join();
}
export function main(): string {
  const row: Row = { [a]: 1, title: 'one', [b]: undefined };
  row[c] = 3;
  const data: Data = row;
  const alias = data;
  const before = [keys(alias), String(data[a]), String(data[Symbol.for('same')]), String(b in alias),
    String(Object.hasOwn(data, b)), String(alias[b]), String(data[Symbol('same')])].join('|');
  alias[a] = 'changed';
  delete alias[b];
  data[b] = 4;
  alias.title = 'two';
  return [before, keys(data), String(data[a]), String(alias[b]), String(data === alias),
    Object.keys(data).join(), JSON.stringify(data)].join('/');
}
`, ['main']);
});

test('dynamic boxing keeps symbol keys separate from strings and runs computed operands once', async t => {
  await compareStrings(t, `
const key = Symbol('k');
let log = '';
type Data = Record<PropertyKey, unknown>;
type Row = { label: string; [k: symbol]: string | null };
function pick(): symbol { log += 'k'; return key; }
function text(): string { log += 'v'; return 'value'; }
function target(data: Data): Data { log += 'o'; return data; }
export function main(): string {
  const original: Row = { label: 'original', [key]: 'before' };
  const copy: Row = { ...original, [key]: null };
  const data: Data = copy;
  const literal: Data = { 'Symbol(k)': 1, [pick()]: text() };
  const before = String(data[key] === null);
  const own = pick() in target(literal);
  target(data)[pick()] = text();
  delete literal[key];
  return [log, before, String(own), String(data[key]), String(literal['Symbol(k)']),
    String(Object.getOwnPropertySymbols(literal).length), original[key] ?? '-'].join('|');
}
`, ['main']);
});

test('dynamic boxing shares symbol and named updates with live typed aliases', async t => {
  await compareStrings(t, `
type Row = { n: number; [k: symbol]: string | undefined };
type Data = Record<PropertyKey, unknown>;
const a = Symbol('same'), b = Symbol('same'), c = Symbol.for('same');
function keys(data: Data): string {
  return Object.getOwnPropertySymbols(data).map(k => k === a ? 'a' : k === b ? 'b' : 'c').join();
}
export function main(): string {
  const row: Row = { n: 1, [a]: 'initial', [b]: undefined };
  const first = row;
  first[c] = 'third';
  const data: Data = row;
  const second: Row = first;
  const out = [String(data === first), String(row === second), keys(data), String(b in first)];
  data.n = 4;
  data[a] = 'updated';
  out.push(String(row.n + 1), first[a] ?? '-', second[c] ?? '-');
  delete second[a];
  first.n = 5;
  out.push(String(Object.hasOwn(data, a)), String(data.n));
  row[a] = 'last';
  delete data[b];
  data[b] = 'new';
  out.push(keys(data), first[b] ?? '-', String(data[a]), String(Object.getOwnPropertySymbols(second)[1] === a),
    Object.keys(row).join(), JSON.stringify(data));
  return out.join('|');
}
export function viaAlias(): string {
  const row: Row = { n: 1 };
  const alias = row;
  const data: Data = alias;
  row[a] = 'through original';
  data[b] = 'through dynamic';
  return [String(data[a]), alias[b] ?? '-', keys(data)].join('|');
}
type Snapshot = { label: string; [k: symbol]: string | undefined };
export function copied(): string {
  const initial: Snapshot = { label: 'init', [b]: 'before' };
  const row: Snapshot = { ...initial, [a]: 'second' };
  const data: Data = row;
  data[b] = 'changed';
  row[c] = 'last';
  return [initial[b] ?? '-', row[b] ?? '-', keys(data), String(data[c])].join('|');
}
export function direct(): string {
  const row: Row = { n: 1 };
  const data: object = row;
  return String(row.n + Object.keys(data).length);
}
`, ['main', 'viaAlias', 'copied', 'direct']);
});

test('dynamic boxing preserves nested symbol indexes and shared child identity', async t => {
  await compareStrings(t, `
type Row = { name: string; [k: symbol]: number | undefined };
type Data = Record<PropertyKey, unknown>;
const a = Symbol('key'), b = Symbol('key'), c = Symbol.for('key');
function order(d: Data): string {
  return Object.getOwnPropertySymbols(d).map(k => k === a ? 'a' : k === b ? 'b' : 'c').join();
}
export function nested(): string {
  const row: Row = { name: 'first', [a]: undefined, [b]: 1 };
  const holder = { row, inner: { same: row } };
  const alias = holder;
  const data: Data = alias;
  const child = data.row as Data;
  const inner = data.inner as Data;
  const out = [String(child === inner.same), String(child === row), order(child), String(a in child),
    String(child[a] === undefined), JSON.stringify(data)];
  child.name = 'changed';
  holder.inner.same[c] = 3;
  delete child[b];
  row[b] = 4;
  out.push(order(child), String(child[b]), String(child[c]), alias.row.name, JSON.stringify(holder));
  return out.join('|');
}
export function inline(): string {
  const holder: { child: Row } = { child: { name: 'inline', [c]: 1, [a]: undefined } };
  const data: Data = holder;
  const row = data.child as Data;
  row[c] = 2;
  return [String(holder.child[c]), order(row), String(Object.hasOwn(row, a)), JSON.stringify(data)].join('|');
}
export function children(): string {
  const row: Row = { name: 'pair', [b]: undefined };
  const list: Row[] = [row, row, { name: 'separate', [a]: 2 }];
  const data: unknown[] = list;
  const first = data[0] as Data;
  const third = data[2] as Data;
  first[c] = 5;
  return [String(first === data[1]), String(first === third), String(row[c]), order(first), order(third),
    String(Object.hasOwn(first, b)), JSON.stringify(list)].join('|');
}
export function shorthand(): string {
  const row: Row = { name: 'only', [a]: 7 };
  const holder = { row };
  const data: Data = holder;
  const child = data.row as Data;
  return [order(child), String(child[a]), JSON.stringify(data)].join('|');
}
`, ['nested', 'inline', 'children', 'shorthand']);
});

// (The record is a dynamic value from the start, so nothing is copied.)
test('escaping parameters and nested collection-valued symbol tables become dynamic values', async t => {
  await compareStrings(t, `
type Row = { n: number; [k: symbol]: string };
const S = Symbol('s');
function size(row: Row): number { const data: object = row; return row.n + Object.keys(data).length; }
export function a(): string { return String(size({ n: 1 })); }
export function b(): string { const r: Row = { n: 2, [S]: 'x' }; const d: object = r; return Object.keys(d).join() + JSON.stringify(d) + String(r[S]) + Object.getOwnPropertySymbols(r).length; }
export function c(): string { const r: Row = { n: 2 }; r[S] = 'later'; return size(r) + String(r[S]) + r.n; }`, ['a', 'b', 'c']);
  await compareStrings(t, `
export function a(): string { const s = Symbol('q'); const row: { n: number; [key: symbol]: number[] } = { n: 1 }; const holder = { row }; const data: object = holder; row[s] = [1, 2]; row[s]!.push(3); return Object.keys(data).length + String(holder.row[s]?.length) + JSON.stringify(data) + (holder.row === row); }
export function b(): string { const row: { n: number; [key: symbol]: number[] } = { n: 1 }; const holder = { row }; const data: object = holder; return String(Object.keys(data).length); }`, ['a', 'b']);
});

test('dynamic symbol dictionaries match JavaScript', async t => {
  await compareStrings(t, DYNAMIC, ['dynamic', 'fields', 'aliases', 'inferred', 'copies']);
});

// Well-known symbol members of classes: `[Symbol.toPrimitive]`, `[Symbol.toStringTag]` (a getter or
// readonly field) and `static [Symbol.hasInstance]`, with JavaScript's ToPrimitive order (hints,
// `toString`/`valueOf` fallbacks, `[object Tag]`).
const MEMBERS = `
class Log { text = ''; put(s: string): void { this.text += s + ';'; } }
class Money {
  constructor(public cents: number, public log: Log) {}
  [Symbol.toPrimitive](hint: string): string | number {
    this.log.put('hint ' + hint);
    return hint === 'number' ? this.cents / 100 : '$' + (this.cents / 100).toFixed(2);
  }
}
class Point {
  constructor(public x: number, public y: number) {}
  toString(): string { return \`(\${this.x}, \${this.y})\`; }
  valueOf(): number { return this.x + this.y; }
}
class Plain { n = 1; }
class Tagged {
  get [Symbol.toStringTag](): string { return 'Tagged'; }
}
class Fixed {
  readonly [Symbol.toStringTag] = 'Fixed';
}
class Even {
  constructor(public n: number) {}
  static [Symbol.hasInstance](value: Even): boolean { return value.n % 2 === 0; }
}
class Counted {
  valueOf(): number { return 7; }
}
export function conversions(): string {
  const log = new Log();
  const m = new Money(1234, log);
  const p = new Point(1, 2);
  const out = [String(m), \`\${m}\`, 'x' + m, String(Number(m)), String(p), \`\${p}\`, 'p=' + p, String(Number(p)),
    String(new Plain()), \`\${new Tagged()}\`, 'f ' + new Fixed(), String(Number(new Counted())), 'c' + new Counted(),
    String(new Counted())];
  return out.join('|') + ' / ' + log.text;
}
export function instances(): string {
  return [new Even(2) instanceof Even, new Even(3) instanceof Even].map(b => String(b)).join(',');
}
`;

test('well-known symbol members of classes match JavaScript', async t => {
  await compareStrings(t, MEMBERS, ['conversions', 'instances']);
});

test('Symbol.toPrimitive accepts records, zero arguments and effectful operands', async t => {
  await compareStrings(t, `
let trace = '';
let current = 'first';
class Box {
  [Symbol.toPrimitive](hint: string): string { trace += 'convert:' + hint + ';'; return current; }
}
class Plain { n = 0; }
class Constant { [Symbol.toPrimitive](): number { trace += 'zero;'; return 9; } }
function left(): Box { trace += 'left;'; return new Box(); }
function right(): string { trace += 'right;'; current = 'second'; return '!'; }
function plain(): Plain { trace += 'plain;'; return new Plain(); }
export function main(): string {
  const row = { name: 'r', [Symbol.toStringTag]: 'Custom',
    [Symbol.toPrimitive](hint: string): string { trace += hint + ';'; return hint === 'number' ? '17' : hint; } };
  const constant = { [Symbol.toPrimitive]: () => false };
  return [left() + right(), String(new Constant()), String(plain()), String(row), String(Number(row)),
    \`\${row}\`, row + '!', row[Symbol.toPrimitive]('direct'), String(constant), Object.prototype.toString.call(row),
    String(Object.getOwnPropertySymbols(row)[1] === Symbol.toPrimitive), trace].join('|');
}
`, ['main']);
});

test('awaited import class tests and static calls suspend in operand order', async t => {
  await compareAwaited(t, `
import { Probe } from './match.js';
function left(p: Probe): Probe { p.put('left'); return p; }
function fail(p: Probe): Probe { p.put('fail'); throw new Error('left'); }
export async function ordered(): Promise<string> {
  const p = new Probe();
  queueMicrotask(() => p.put('tick'));
  const a = left(p) instanceof (await import('./match.js')).Match;
  p.put(String(a));
  const b = (await import('./match.js').finally(() => p.put('import'))).Match[Symbol.hasInstance](left(p));
  p.put(String(b));
  const c = left(p) instanceof (await import('./match.js').finally(() => p.put('plain'))).Probe;
  p.put(String(c));
  const d = (await import('./match.js').finally(() => p.put('static'))).Match.check(left(p));
  p.put(String(d));
  const probe = new (await import('./match.js').finally(() => p.put('construct'))).Probe();
  p.put(String(probe instanceof Probe));
  p.put((await import('./match.js').finally(() => p.put('read'))).Match.label);
  p.put((await import('./match.js').finally(() => p.put('get'))).Match.description);
  const result = ((await import('./match.js').finally(() => p.put('function'))).test)(left(p));
  p.put(String(result));
  return p.text;
}
export async function rejected(): Promise<string> {
  const p = new Probe();
  try {
    const a = left(p) instanceof (await import('./match.js').finally(() => { throw new Error('test'); })).Match;
    p.put(String(a));
  } catch (e) { p.put(String(e)); }
  try {
    const b = (await import('./match.js').finally(() => { throw new Error('call'); })).Match[Symbol.hasInstance](left(p));
    p.put(String(b));
  } catch (e) { p.put(String(e)); }
  try {
    const c = fail(p) instanceof (await import('./match.js').finally(() => p.put('unexpected'))).Match;
    p.put(String(c));
  } catch (e) {
    p.put(String(e));
    const custom = e instanceof (await import('./match.js').finally(() => p.put('error'))).Failure;
    p.put(String(custom));
  }
  await 0;
  return p.text;
}
`, ['ordered', 'rejected'], {
    'match.ts': `
export class Probe {
  text = '';
  put(s: string): void { this.text += s + ' '; }
}
export class Failure extends Error {}
export class Match {
  static readonly label = 'field';
  static get description(): string { return 'getter'; }
  static [Symbol.hasInstance](p: Probe): boolean { p.put('hook'); return true; }
  static check(p: Probe): boolean { p.put('method'); return true; }
}
export function test(p: Probe): boolean { p.put('test'); return true; }`,
  });
});

test('Symbol.hasInstance dispatches records and inherited statics in operand order', async t => {
  await compareStrings(t, `
let trace = '';
class Box { constructor(public n: number) {} }
class Match {
  static [Symbol.hasInstance](box: Box): boolean { trace += 'm'; return box.n > 0; }
}
class Derived extends Match {}
class Direct { static [Symbol.hasInstance](): string { trace += 'z'; return 'value'; } }
function left(n: number): Box { trace += 'l'; return new Box(n); }
function right() {
  trace += 'r';
  return { [Symbol.hasInstance](box: Box): boolean { trace += 'h'; return box.n > 0; } };
}
export function main(): string {
  const checks = [left(0) instanceof Match, left(1) instanceof Derived, left(NaN) instanceof Derived,
    left(3) instanceof right(), left(-1) instanceof right()];
  return checks.join(',') + '/' + Direct[Symbol.hasInstance]() + '/' + Derived[Symbol.hasInstance](left(5)) + '/' + right()[Symbol.hasInstance](left(4)) + '/' + trace;
}
`, ['main']);
});

test('record symbol receivers follow aliases, copies and direct calls', async t => {
  await compareStrings(t, `
interface Token {
  name: string;
  calls: number;
  [Symbol.toPrimitive](hint: string): string;
}
let trace = '';
function make(name: string): Token {
  return { name, calls: 0, [Symbol.toPrimitive](hint: string): string {
    this.calls++;
    trace += this.name + hint + this.calls + ';';
    return hint === 'number' ? String(this.calls) : this.name;
  } };
}
function touch(item: Token): Token { trace += 'receiver;'; return item; }
function arg(item: Token): string { trace += 'argument;'; item.name = 'after'; return 'direct'; }
class Box { constructor(public n: number) {} }
export function main(): string {
  const token = make('original');
  const alias = token;
  const out = [String(token), String(Number(alias)), alias + '!'];
  const copy: Token = { ...token, name: 'copy' };
  out.push(String(copy), touch(alias)[Symbol.toPrimitive](arg(token)), String(token.calls), String(copy.calls), trace);
  const matcher = { hits: 0, min: 3, [Symbol.hasInstance](value: Box): boolean {
    this.hits++;
    return value.n >= this.min;
  } };
  const second = matcher;
  out.push(String(new Box(2) instanceof matcher), String(second[Symbol.hasInstance](new Box(4))));
  const higher = { ...matcher, min: 6 };
  out.push(String(new Box(5) instanceof higher), String(second.hits), String(higher.hits));
  return out.join('|');
}
`, ['main']);
});

test('record symbol receivers can read immutable fields and captures', async t => {
  await compareStrings(t, `
export function main(): string {
  const prefix = 'hello';
  const item = { name: 'one', [Symbol.toPrimitive](): string { return prefix + this.name; } };
  const copy = { ...item, name: 'two' };
  return [String(item), String(copy), copy[Symbol.toPrimitive](), JSON.stringify(item)].join('/');
}
`, ['main']);
});

test('record symbol receivers share a shape with arrows and function properties', async t => {
  await compareStrings(t, `
type Amount = { n: number; [Symbol.toPrimitive](): number };
function display(a: Amount): string { return String(a) + ':' + a.n; }
class Source {
  n = 42;
  arrow(): Amount { return { n: 3, [Symbol.toPrimitive]: () => this.n }; }
}
export function main(): string {
  const arrow = new Source().arrow();
  const fn: Amount = { n: 1, [Symbol.toPrimitive]: function() { return ++this.n; } };
  const method: Amount = { n: 5, [Symbol.toPrimitive]() { return this.n; } };
  return [display(arrow), display(fn), display(method), display(fn)].join('|');
}
`, ['main']);
});

const PATTERNS = `
class Pattern {
  constructor(public prefix: string) {}
  [Symbol.search](text: string): number { return text.indexOf(this.prefix); }
  [Symbol.replace](text: string, replacement: string): string { return this.prefix + text + replacement; }
  [Symbol.split](text: string, limit?: number): string[] { return [this.prefix, text, String(limit)]; }
  [Symbol.match](text: string): RegExpMatchArray | null { return /[0-9]+/.exec(text); }
}
class Special extends Pattern {
  [Symbol.search](text: string): number { return text.length; }
}
class Ignore {
  [Symbol.replace](): string { return 'ignored'; }
  [Symbol.split](text: string): string[] { return [text]; }
}
class Custom {
  [Symbol.replace](text: string, callback: (s: string) => string): string { return callback('!' + text); }
}
function locate(p: Pattern): number { return 'abc'.search(p); }
export function patterns(): string {
  const p = new Pattern('b');
  return [String(locate(p)), String(locate(new Special('b'))), 'abc'.replace(p, '$&'),
    'abc'.split(p).join(','), 'abc'.split(p, 2).join(','), 'x123'.match(p)?.[0] ?? '-',
    'x'.match(p)?.[0] ?? '-', String(p[Symbol.search]('zbx')), 'abc'.replace(new Custom(), s => s.toUpperCase())].join('|');
}
class Events {
  log = '';
  value(s: string): string { this.log += s; return s; }
}
export function order(): string {
  const events = new Events();
  const result = events.value('a').replace(new Pattern(events.value('b')), events.value('c'));
  const ignored = events.value('d').replace(new Ignore(), events.value('e'));
  return events.log + ':' + result + ':' + ignored + ':' + 'x'.split(new Ignore(), 2).join(',');
}
`;

test('classes implement string pattern protocols in JavaScript evaluation order', async t => {
  await compareStrings(t, PATTERNS, ['patterns', 'order']);
});

test('static string patterns preserve inheritance, direct calls and argument effects', async t => {
  await compareStrings(t, `
class Pattern {
  static [Symbol.search](text: string): number { return text.length; }
  [Symbol.search](text: string): number { return text.indexOf('x'); }
  static [Symbol.replace](text: string, value: string): string { return value + text; }
  static [Symbol.split](text: string, limit?: number): string[] {
    return [text, String(limit), String(arguments.length)];
  }
  static [Symbol.match](text: string): RegExpMatchArray | null { return /[0-9]+/.exec(text); }
}
class Child extends Pattern {}
class Special extends Pattern {
  static [Symbol.search](text: string): number { return text.indexOf('!'); }
}
class Ignore {
  static [Symbol.replace](): string { return 'ok'; }
  static [Symbol.search](): number { throw new Error('bad pattern'); }
}
class Events {
  log = '';
  value(text: string): string { this.log += text; return text; }
}
export function patterns(): string {
  return [String('abx'.search(Pattern)), String('abx'.search(new Pattern())), String('abx'.search(Child)),
    String('a!'.search(Special)), String(Child[Symbol.search]('abcd')), 'x'.replace(Child, '$&'),
    'ab'.split(Child).join(','), 'ab'.split(Child, 1).join(','), Pattern[Symbol.split]('x').join(','),
    'a123'.match(Child)?.[0] ?? '-', 'a'.match(Pattern)?.[0] ?? '-'].join('|');
}
export function order(): string {
  const events = new Events();
  const result = events.value('a').replace(Ignore, events.value('b'));
  try { events.value('c').search(Ignore); }
  catch (e) { return events.log + result + (e instanceof Error ? e.message : 'wrong'); }
  return 'missed';
}
`, ['patterns', 'order']);
});

test('static string patterns await the class between the input and ignored replacement', async t => {
  await compareAwaited(t, `
class Events {
  log = '';
  add(text: string): void { this.log += text; }
  value(text: string): string { this.add(text); return text; }
}
export async function order(): Promise<string> {
  const e = new Events();
  const result = e.value('a').replace((await import('./pattern.js').finally(() => e.add('b'))).Pattern, e.value('c'));
  try {
    return e.value('d').replace((await import('./pattern.js').finally(() => { throw new Error('rejected'); })).Pattern, e.value('e'));
  } catch (error) { return e.log + result + String(error); }
}
`, ['order'], {
    'pattern.ts': `export class Pattern { static [Symbol.replace](text: string): string { return text + '!'; } }`,
  });
});

test('symbol features outside the supported subset fail at conversion', async t => {
  await rejects(t, [
    ['a detached record hook', 'export function f(): number { const value = { n: 2, [Symbol.toPrimitive]() { return this.n; } }; '
      + 'const hook = value[Symbol.toPrimitive]; return hook(); }', /must be called on its record/u],
    ['records whose symbol order depends on a later spread',
      "const A = Symbol('k'), B = Symbol('k'); type Row = { [A]: number, [B]: number }; "
      + "export function f(): number { const source: { [B]: number, [A]?: number } = { [B]: 2, [A]: 5 }; const r: Row = { [A]: 1, ...source }; return Object.getOwnPropertySymbols(r).length; }",
      /Object.getOwnPropertySymbols (?:needs the property|cannot track the symbol) order/u],
    ['symbol order created by conflicting conditional spreads',
      "const A = Symbol('k'), B = Symbol('k'); type Row = { [A]: number, [B]: number }; "
      + "export function f(swap: boolean): number { const r: Row = { ...(swap ? { [A]: 1, [B]: 2 } : { [B]: 2, [A]: 1 }) }; return Object.getOwnPropertySymbols(r).length; }",
      /Object.getOwnPropertySymbols cannot track the symbol order/u],
    ['a dynamic registry key on a class', "function key(): string { return 'key'; } const KEY = Symbol.for(key()); class A { [KEY] = 1; } export function f(): number { return new A()[KEY]; }",
      /computed member names are unsupported/u],
    ['conflicting registry fields', "const A = Symbol.for('key'), B = Symbol.for('key'); class Box { [A] = 1; [B] = 2; } export function f(): number { return new Box()[A]; }",
      /duplicate member/u],
    ['incompatible registry aliases', "const A = Symbol.for('key'), B = Symbol.for('key'); export function f(): number { const o = { [A]: 1, [B]: 'b' }; return o[A]; }",
      /aliases of one Symbol.for key need the same required field type/u],
    ['another well-known symbol as a member name', 'class A { static get [Symbol.species]() { return A; } }\nexport function f(): number { return 1; }',
      /the well-known symbol Symbol.species is unsupported as a member name/u],
    ['a string pattern field', 'class A { static [Symbol.search] = (s: string): number => s.length; }\nexport function f(): number { return 1; }',
      /\[Symbol.search\] must be a method/u],
    ['a toString only a subclass defines', 'class A { n = 1; }\nclass B extends A { toString(): string { return "b"; } }\n'
      + 'export function f(a: A): string { return String(a); }',
      /converting this A to a primitive needs toString\(\) on A or a base class/u],
    ['a static toStringTag', 'class A { static readonly [Symbol.toStringTag] = "A"; }\nexport function f(): number { return 1; }',
      /\[Symbol.toStringTag\] must be an instance getter or readonly field/u],
    ['an object-valued conversion', 'class A { [Symbol.toPrimitive](): A { return this; } }\n'
      + 'export function f(): string { return String(new A()); }', /must return a string, number or boolean/u],
    ['an incompatible conversion hint', 'class A { [Symbol.toPrimitive](hint: number): number { return hint; } }\n'
      + 'export function f(): string { return String(new A()); }', /one string hint/u],
  ]);
});

test('symbol keys keep the order spreads before and after them give', async t => {
  const row = "const A = Symbol('a'), B = Symbol('b'); type Row = { [A]: number, [B]: number };\n";
  const shown = "return Object.getOwnPropertySymbols(row).map(key => String(key.description)).join() + row[A] + row[B]; }";
  await compareStrings(t, `${row}export function main(): string { const source = { [B]: 2 }; const row: Row = { [A]: 1, ...source }; ${shown}`, ['main']);
  await compareStrings(t, `${row}export function main(): string { const source = { [B]: 2 }; const row: Row = { ...source, [A]: 1 }; ${shown}`, ['main']);
});
