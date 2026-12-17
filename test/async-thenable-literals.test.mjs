// Stateful thenable literals at module level, in class field initializers, naming their own
// const, and spreads of module-level sources or of a function's returned literal.
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

const LOG = `
class Log { text = ''; put(s: string) { this.text += s + ';'; } }
`;

test('module-level stateful thenable literals keep one receiver', async t => {
  await compareAwaited(t, LOG + `
let calls = 0;
const counter = { n: 0, then(ok: (v: number) => void) { calls++; ok(++this.n); } };
export const ticket = { label: 'go', then(ok: (v: string) => void) { ok(this.label + calls); } };
const base = { n: 1, scale: 3, then(ok: (v: number) => void) { ok(this.n * this.scale + calls); } };
const loading = new Log();
function note(log: Log, s: string): string { log.put('init ' + s); return s; }
const tagged = { first: note(loading, 'a'), second: note(loading, 'b'), then(ok: (v: string) => void) { ok(this.first + this.second); } };
export async function loaded(): Promise<string> {
  loading.put('run');
  return loading.text + await tagged;
}
export async function counted(): Promise<string> {
  const a = await counter;
  const b = await Promise.resolve(counter);
  const all = await Promise.all([counter, ticket]);
  ticket.label = 'x';
  return a + '/' + b + '/' + all[0] + ',' + all[1] + '/' + await ticket + '/' + counter.n + '/' + calls;
}
export async function spread(): Promise<string> {
  const log = new Log();
  const copy = { ...base, n: 10 };
  base.n = 2;
  log.put(String(await copy));
  log.put(String(await base));
  for (let i = 0; i < 2; i++) log.put(String(await { ...base, scale: i }));
  return log.text + copy.n;
}
`, ['loaded', 'counted', 'spread']);
});

test('thenable literals in class field initializers', async t => {
  await compareAwaited(t, LOG + `
class Box {
  n = 4;
  ready = { then: (ok: (v: number) => void) => ok(this.n) };
  counter = { k: 0, then(ok: (v: number) => void) { ok(++this.k); } };
}
class Job {
  log: Log;
  done = { then: (ok: (v: string) => void) => { this.log.put('then'); ok('done' + this.id); } };
  constructor(log: Log, public id: number) {
    this.log = log;
    log.put('made' + id);
  }
}
export async function fields(): Promise<string> {
  const b = new Box();
  b.n = 9;
  const first = await b.ready;
  b.n = 11;
  const again = await Promise.resolve(b.ready);
  const counts = String(await b.counter) + String(await b.counter);
  const other = new Box();
  return first + '/' + again + '/' + counts + '/' + await other.ready + '/' + await other.counter;
}
export async function constructed(): Promise<string> {
  const log = new Log();
  const job = new Job(log, 3);
  const all = await Promise.all([job.done, new Job(log, 4).done]);
  return log.text + all.join(',');
}
`, ['fields', 'constructed']);
});

// The class may be generic, or derived without a constructor of its own (the implicit one
// passes its arguments on).
test('thenable field initializers in generic and derived classes', async t => {
  await compareAwaited(t, LOG + `
class Cell<T> {
  constructor(public value: T) {}
  ready = { then: (ok: (v: T) => void) => ok(this.value) };
}
class Base {
  constructor(public log: Log, public n: number, public tag = 'b') { log.put('base' + n + tag); }
}
class Derived extends Base {
  extra = 2;
  done = { then: (ok: (v: string) => void) => { this.log.put('then'); ok(this.tag + (this.n + this.extra)); } };
}
export async function main(): Promise<string> {
  const log = new Log();
  const c = new Cell<string>('x');
  c.value = 'y';
  const n = new Cell(5);
  const d = new Derived(log, 3);
  d.n = 7;
  const all = await Promise.all([d.done, new Derived(log, 1, 'q').done]);
  return (await c.ready) + (await n.ready) + log.text + all.join(',') + await Promise.resolve(d.done);
}
`, ['main']);
});

test('a then function naming its own const reads the receiver', async t => {
  await compareAwaited(t, `
const shared = { count: 2, then: (ok: (v: number) => void) => ok(shared.count * 10) };
export async function own(): Promise<string> {
  const t = { count: 1, then: (ok: (v: number) => void) => ok(t.count + 1) };
  t.count = 5;
  const m = { k: 1, bump() { return ++m.k; }, then(ok: (v: number) => void) { ok(m.bump() + this.k); } };
  const first = await t;
  const second = await m;
  shared.count = 3;
  return first + '/' + second + '/' + m.k + '/' + await shared;
}
`, ['own']);
});

test('spreads copy methods from the literal a function returns', async t => {
  await compareAwaited(t, `
let made = 0;
function make(start: number) {
  return { n: start, k: ++made, then(ok: (v: number) => void) { ok(this.n * 3 + this.k); } };
}
const twice = (n: number) => ({ n, then(ok: (v: number) => void) { ok(this.n * 2); } });
export async function made_(): Promise<string> {
  const a = await { ...make(2), n: 4 };
  const copy = { ...make(5) };
  copy.n = 1;
  const b = await copy;
  const c = await { ...twice(7) };
  return a + '/' + b + '/' + c + '/' + made + '/' + await make(1);
}
`, ['made_']);
});

// A const holding what such a call made is a source too: the spread reads its fields when it
// runs, so writes to the const's object before the spread show.
test('spreads copy methods from a const a literal-returning call made', async t => {
  await compareAwaited(t, `
let made = 0;
function make(start: number) {
  return { n: start, k: ++made, then(ok: (v: number) => void) { ok(this.n * 3 + this.k); } };
}
export async function held(): Promise<string> {
  const s = make(2);
  s.k = 10;
  const a = await { ...s, n: 4 };
  const copy = { ...s };
  s.n = 100;
  copy.n = 1;
  const b = await copy;
  return a + '/' + b + '/' + made + '/' + await s + '/' + s.n;
}
`, ['held']);
});

test('thenable literals that cannot be compiled exactly still fail at conversion', async t => {
  await rejects(t, [[
    'method using a parameter of the function that made it',
    `function make(step: number) {
  return { n: 1, then(ok: (v: number) => void) { ok(this.n + step); } };
}
export async function main(): Promise<string> { return String(await { ...make(2) }); }
`,
    /a method spread from a call result uses step, a name of the function that made it/u,
  ], [
    'direct call of a field thenable in its class',
    `class Box {
  n = 1;
  ready = { then: (ok: (v: number) => void) => ok(this.n) };
  constructor() { this.ready.then(() => undefined); }
}
export async function main(): Promise<string> { return String(await new Box().ready); }
`,
    /a thenable field initializer using this cannot be called directly in its class/u,
  ], [
    'method of a const a call made using a parameter of the function',
    `function make(step: number) {
  return { n: 1, then(ok: (v: number) => void) { ok(this.n + step); } };
}
export async function main(): Promise<string> { const s = make(2); return String(await { ...s }); }
`,
    /a method spread from a call result uses step, a name of the function that made it/u,
  ], [
    'methods spread from a parameter',
    `type T = { n: number; then(ok: (v: number) => void): void };
async function use(src: T): Promise<number> { return await { ...src, n: 3 }; }
export async function main(): Promise<string> {
  return String(await use({ n: 1, then(ok: (v: number) => void) { ok(this.n); } }));
}
`,
    /spreading methods from src into a thenable literal is unsupported/u,
  ], [
    'key computed at run time',
    `export async function main(key: string): Promise<number> {
  const item = { n: 1, [key]: 2, then(ok: (v: number) => void) { ok(this.n); } };
  return await item;
}
`,
    /a thenable object literal with a key computed at run time or of several possible names \(\[key\]\) is unsupported/u,
  ], [
    'accessor key of several names',
    `export async function main(flag: boolean): Promise<number> {
  const k: 'a' | 'b' = flag ? 'a' : 'b';
  const item = { n: 1, get [k]() { return 3; }, then(ok: (v: number) => void) { ok(this.n); } };
  return await item;
}
`,
    /a thenable object literal with a key computed at run time or of several possible names \(\[k\]\) is unsupported/u,
  ], [
    'thenable declared without an implementation',
    `interface Thenable { then(resolve: (value: number) => void): void }
declare const t: Thenable;
export async function main(): Promise<number> { return await t; }
`,
    /t is declared without an implementation \(declare or a .d.ts file\)/u,
  ]]);
});
