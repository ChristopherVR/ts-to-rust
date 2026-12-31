// Records, symbols and resource disposal: calls of never-returning function values, changes
// through optional chains, compound updates of symbol index entries, `using` in loop heads and
// at module level, async disposers, `SuppressedError` and `DisposableStack`.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

const DISPOSABLE = '/// <reference lib="esnext.disposable" />\n';

test('a never-returning function value ends its path, as a statement too', async t => {
  await compareStrings(t, `
function pick(b: boolean): () => never { return () => { throw new Error(b ? 'a' : 'b'); }; }
function after(f: () => never): number { f(); return 1; }
function voidy(f: () => never, log: string[]): void { log.push('x'); f(); }
export function direct(): string {
  try { return String(after(pick(false))); } catch (e) { return e instanceof Error ? e.message : '?'; }
}
export function logged(): string {
  const log: string[] = [];
  try { voidy(pick(true), log); return 'no'; } catch (e) { return log.join() + (e instanceof Error ? e.message : '?'); }
}
export function stored(): string {
  const fs: Array<() => never> = [pick(true)];
  const g = fs[0]!;
  try { g(); return 'x'; } catch (e) { return e instanceof Error ? e.message : '?'; }
}
`, ['direct', 'logged', 'stored']);
});

test('collections change through optional chains as statements and values', async t => {
  await compareStrings(t, `
class Owner { items: string[] = []; tags = new Set<string>(); }
class Key { constructor(public id: number) {} }
type Holder = { list?: number[]; name: string };
function find(owners: Owner[], i: number): Owner | undefined { return owners[i]; }
export function chains(): string {
  const wm = new WeakMap<Key, number[]>();
  const n = new Key(1), m = new Key(2);
  wm.set(n, []);
  wm.get(n)?.push(5);
  wm.get(m)?.push(6);
  const outer = new Map<string, Map<string, number>>();
  outer.set('x', new Map());
  outer.get('x')?.set('a', 1);
  outer.get('y')?.set('b', 2);
  const owners = [new Owner()];
  find(owners, 0)?.items.push('x');
  find(owners, 1)?.items.push('y');
  find(owners, 0)?.tags.add('t');
  let count = 0;
  const groups = new Map<string, Set<number>>([['a', new Set([1])]]);
  groups.get('a')?.add(count++);
  groups.get('z')?.add(count++);
  return [String(wm.get(n)?.join()), String(wm.get(m) === undefined), String(outer.get('x')?.get('a')), String(outer.has('y')),
    owners[0]!.items.join(), String(owners[0]!.tags.size), String(groups.get('a')?.size), String(count)].join('|');
}
export function fields(): string {
  const h: Holder = { list: [1], name: 'h' };
  const g: Holder = { name: 'g' };
  h.list?.push(2);
  g.list?.push(3);
  const length = h.list?.push(4);
  let xs: number[] | undefined;
  xs?.push(1);
  xs = [];
  const alias = xs;
  xs?.push(2);
  return String(h.list?.join()) + '|' + String(g.list === undefined) + '|' + String(length) + '|' + alias.join();
}
`, ['chains', 'fields']);
});

test('compound updates of symbol index entries evaluate the receiver and key once', async t => {
  await compareStrings(t, `
type Row = { title: string; [key: symbol]: number };
type Opt = { title: string; [key: symbol]: number | undefined };
type Labels = { id: number; [key: symbol]: string };
class Holder { tags: Record<symbol, string> = {}; }
export function arithmetic(): string {
  const k = Symbol('k');
  const row: Row = { title: 't', [k]: 1 };
  row[k]! += 2;
  row[k]!++;
  ++row[k]!;
  row[k]! *= 3;
  const alias = row;
  alias[k]! -= 1;
  const counts: Record<symbol, number> = {};
  const a = Symbol('a');
  counts[a]! += 1;
  const missing = String(counts[a]);
  counts[a] = 0;
  counts[a]++;
  counts[a]! <<= 3;
  return [String(row[k]), String(Object.getOwnPropertySymbols(row).length), missing, String(counts[a])].join('|');
}
export function logical(): string {
  const k = Symbol('k'), j = Symbol('j');
  const row: Opt = { title: 't' };
  row[k] ??= 5;
  row[k] ??= 6;
  row[j] = undefined;
  row[j] ??= 7;
  row[k] ||= 9;
  row[k] &&= 4;
  const labels: Labels = { id: 1, [k]: 'a' };
  labels[k] += 'b';
  labels[j]! += 'c';
  const h = new Holder();
  h.tags[k] ??= 'x';
  h.tags[k] += 'y';
  return [String(row[k]), String(row[j]), Object.getOwnPropertySymbols(row).map(s => s.description).join(),
    String(labels[k]), String(labels[j]), String(h.tags[k])].join('|');
}
export function order(): string {
  const k = Symbol('k'), m = Symbol('m');
  const row: Row = { title: 't', [k]: 1 };
  const keys = [k, m];
  let i = 0;
  const log: string[] = [];
  const pick = (): Row => { log.push('row'); return row; };
  const key = (): symbol => { log.push('key'); return keys[i++]!; };
  pick()[key()]! += 10;
  pick()[key()]! ??= 3;
  return [String(row[k]), String(row[m]), log.join()].join('|');
}
`, ['arithmetic', 'logical', 'order']);
});

test('using declarations in loop heads dispose each value or the whole loop', async t => {
  await compareAwaited(t, DISPOSABLE + `
class Log { text = ''; }
class Res {
  constructor(public log: Log, public id: string) {}
  [Symbol.dispose](): void { const l = this.log; l.text += '~' + this.id; }
}
class ARes {
  constructor(public log: Log, public id: string) {}
  async [Symbol.asyncDispose](): Promise<void> { await null; const l = this.log; l.text += '@' + this.id; }
}
function* opened(log: Log): Generator<Res> { yield new Res(log, 'g1'); yield new Res(log, 'g2'); }
export async function loops(): Promise<string> {
  const log = new Log();
  const items = [new Res(log, '1'), new Res(log, '2'), new Res(log, '3')];
  for (using r of items) {
    if (r.id === '2') continue;
    log.text += r.id;
  }
  for (using r of opened(log)) {
    log.text += r.id;
    if (r.id === 'g1') break;
  }
  try {
    for (using r of items) { log.text += r.id; if (r.id === '2') throw new Error('x'); }
  } catch { log.text += '!'; }
  for (await using r of [new ARes(log, 'a'), new ARes(log, 'b')]) log.text += r.id;
  const maybe: (ARes | null)[] = [null, new ARes(log, 'm')];
  for (await using r of maybe) log.text += r ? r.id : 'n';
  let i = 0;
  outer: for (using r = new Res(log, 'L'), s = new Res(log, 'S'); i < 3; i++) {
    for (using q of [new Res(log, 'q' + String(i))]) {
      if (i === 1) continue outer;
      if (i === 2) break outer;
      log.text += r.id + s.id + q.id;
    }
  }
  return log.text;
}
`, ['loops']);
});

test('a module-level using declaration is disposed when the module loads', async t => {
  await compareStrings(t, DISPOSABLE + `
const events: string[] = [];
function note(s: string): void { events.push(s); }
using first = { [Symbol.dispose]() { note('closed first'); } };
using second = { name: 'second', [Symbol.dispose]() { events.push('closed ' + this.name); } };
events.push('loaded');
export function loaded(): string { return events.join(); }
`, ['loaded']);
});

test('AsyncDisposable values, async disposer methods and async function values', async t => {
  await compareAwaited(t, DISPOSABLE + `
class Log { text = ''; }
const shared = new Log();
async function closeAll(): Promise<void> { await null; shared.text += 'C'; }
class Conn implements AsyncDisposable {
  constructor(public log: Log, public id: string) {}
  async [Symbol.asyncDispose](): Promise<void> { await null; const l = this.log; l.text += 'conn' + this.id; }
}
function wrap(d: AsyncDisposable): AsyncDisposable { return d; }
function open(log: Log, label: string): AsyncDisposable {
  return { async [Symbol.asyncDispose]() { await Promise.resolve(); log.text += label; } };
}
export async function disposers(): Promise<string> {
  const log = new Log();
  {
    await using c = wrap(new Conn(log, '1'));
    await using o = open(log, 'o');
    await using t = { label: 'T', async [Symbol.asyncDispose]() { await null; log.text += this.label; } };
    await using f = { [Symbol.asyncDispose]: closeAll };
    await using y = { [Symbol.asyncDispose]: async () => { log.text += 'y'; } };
    log.text += '-';
  }
  return log.text + shared.text;
}
export async function failures(): Promise<string> {
  const log = new Log();
  try {
    await using x = { async [Symbol.asyncDispose]() { log.text += 'x'; throw new Error('dx'); } };
    await using y = { [Symbol.asyncDispose]: async () => { await null; log.text += 'y'; throw new Error('dy'); } };
    throw new Error('body');
  } catch (e) {
    if (e instanceof SuppressedError) {
      const inner = e.suppressed;
      log.text += ':' + String(e.error) + ':' + (inner instanceof SuppressedError ? String(inner.error) + '/' + String(inner.suppressed) : '?');
    }
  }
  return log.text;
}
`, ['disposers', 'failures']);
});

test('SuppressedError keeps its error and suppressed values', async t => {
  await compareStrings(t, DISPOSABLE + `
export function disposal(): string {
  try {
    using x = { [Symbol.dispose]() { throw new Error('dx'); } };
    using y = { [Symbol.dispose]() { throw new Error('dy'); } };
    throw new Error('body');
  } catch (e) {
    if (!(e instanceof SuppressedError)) return 'plain';
    const inner = e.suppressed;
    const text = e.error instanceof Error ? e.error.message : '?';
    if (inner instanceof SuppressedError) {
      return text + '/' + String(inner.error) + '/' + (inner.suppressed instanceof Error ? inner.suppressed.message : '?') + '/' + e.message;
    }
    return text;
  }
}
export function constructed(): string {
  const made = new SuppressedError(new Error('one'), new TypeError('two'), 'custom');
  try { throw made; } catch (e) {
    if (e instanceof SuppressedError) return String(e.error) + String(e.suppressed) + e.message + e.name + String(e instanceof Error);
  }
  return '';
}
`, ['disposal', 'constructed']);
});

test('DisposableStack uses, adopts, defers, moves and aggregates failures', async t => {
  await compareStrings(t, DISPOSABLE + `
class Log { text = ''; }
class Res {
  constructor(public log: Log, public id: string) {}
  [Symbol.dispose](): void { const l = this.log; l.text += '~' + this.id; }
}
function openAll(log: Log, fail: boolean): DisposableStack {
  using stack = new DisposableStack();
  stack.use(new Res(log, 'a'));
  stack.use(new Res(log, 'b'));
  if (fail) throw new Error('open failed');
  return stack.move();
}
export function members(): string {
  const log = new Log();
  {
    using stack = new DisposableStack();
    const r = stack.use(new Res(log, 'r'));
    stack.defer(() => { log.text += '~d'; });
    const n = stack.adopt(5, v => { log.text += '~a' + String(v); });
    stack.use(null);
    log.text += r.id + String(n) + String(stack.disposed);
  }
  return log.text;
}
export function errors(): string {
  const log = new Log();
  const s = new DisposableStack();
  s.defer(() => { log.text += '1'; throw new Error('one'); });
  s.defer(() => { log.text += '2'; throw new Error('two'); });
  s.defer(() => { log.text += '3'; throw new Error('three'); });
  try { s.dispose(); } catch (e) {
    if (e instanceof SuppressedError) {
      const inner = e.suppressed;
      log.text += '|' + String(e.error) + '|' + (inner instanceof SuppressedError ? String(inner.error) + '|' + String(inner.suppressed) : '?');
    }
  }
  s.dispose();
  log.text += String(s.disposed);
  try { s.defer(() => {}); } catch (e) { log.text += '|' + (e instanceof Error ? e.name + ': ' + e.message : '?'); }
  try { s.move(); } catch (e) { log.text += '|' + (e instanceof Error ? e.message : '?'); }
  return log.text;
}
export function moved(): string {
  const log = new Log();
  try { openAll(log, true); } catch (e) { log.text += '!' + (e instanceof Error ? e.message : ''); }
  const all = openAll(log, false);
  log.text += '-';
  all[Symbol.dispose]();
  log.text += String(all.disposed);
  try {
    using t = new DisposableStack();
    t.defer(() => { throw new Error('d'); });
    throw new Error('body');
  } catch (e) {
    if (e instanceof SuppressedError) log.text += '|' + String(e.error) + '/' + String(e.suppressed);
  }
  return log.text;
}
`, ['members', 'errors', 'moved']);
});

test("AsyncDisposableStack awaits its disposers in order with Node's job timing", async t => {
  await compareAwaited(t, DISPOSABLE + `
class Log { text = ''; }
class Res {
  constructor(public log: Log, public id: string) {}
  [Symbol.dispose](): void { const l = this.log; l.text += '~' + this.id; }
}
class ARes {
  constructor(public log: Log, public id: string) {}
  async [Symbol.asyncDispose](): Promise<void> { await null; const l = this.log; l.text += '@' + this.id; }
}
function ticker(log: Log, n: number): void {
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.text += String(k); }); }
}
export async function scoped(): Promise<string> {
  const log = new Log();
  {
    await using stack = new AsyncDisposableStack();
    stack.use(new ARes(log, 'x'));
    stack.use(new Res(log, 's'));
    stack.defer(async () => { await null; log.text += '@d'; });
    stack.defer(() => { log.text += '~e'; });
    stack.adopt(7, async v => { log.text += '@a' + String(v); });
    void Promise.resolve().then(() => { log.text += 'J'; });
    log.text += '-';
  }
  {
    await using t = new DisposableStack();
    t.defer(() => { log.text += 'y'; });
    ticker(log, 4);
  }
  return log.text;
}
export async function order(): Promise<string> {
  const log = new Log();
  const s = new AsyncDisposableStack();
  s.use(new Res(log, 'a'));
  s.defer(() => { log.text += '~b'; });
  s.defer(async () => { log.text += '@c'; });
  s.use(new Res(log, 'd'));
  ticker(log, 8);
  await s.disposeAsync();
  log.text += '|';
  const failing = new AsyncDisposableStack();
  failing.defer(async () => { throw new Error('one'); });
  failing.defer(() => { throw new Error('two'); });
  try { await failing.disposeAsync(); } catch (e) {
    if (e instanceof SuppressedError) log.text += String(e.error) + '/' + String(e.suppressed);
  }
  const m = new AsyncDisposableStack();
  m.use(new ARes(log, 'm'));
  const n = m.move();
  log.text += String(m.disposed);
  await n[Symbol.asyncDispose]();
  return log.text + String(n.disposed);
}
`, ['scoped', 'order']);
});

test('resource and symbol entry forms outside the exact subset fail at conversion', async t => {
  await rejects(t, [
    ['a module-level resource used by a function', 'using r = { [Symbol.dispose]() {} };\nexport function f(): number { return r ? 1 : 0; }',
      /a module-level using resource is disposed when the modules load at compile time/],
  ], DISPOSABLE);
});

test('disposable stacks call functions held in parameters', t => compareStrings(t, `${DISPOSABLE}
function held(g: () => void, log: string[]): number { const s = new DisposableStack(); s.defer(g); s.defer(() => { log.push('own'); }); log.push('body'); s.dispose(); s.dispose(); return log.length; }
function thrown(g: () => void, log: string[]): string { try { using s = new DisposableStack(); s.defer(g); s.defer(() => { log.push('last'); }); throw new Error('body'); } catch (e) { return e instanceof Error ? e.name + ':' + e.message : '?'; } }
export function run(): string { const log: string[] = []; let n = 0; const count = () => { n++; log.push('g' + n); };
  const a = held(count, log); const b = held(count, log); const c = thrown(count, log); const d = thrown(() => { throw new RangeError('g'); }, log); return [a, b, c, d, n, log.join()].join('|'); }
`, ['run']));
