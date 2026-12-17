// Classes implementing PromiseLike with a generic then forwarding to a promise (query builders):
// awaited, resolved, combined, returned and called directly, with Node's job order.
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

const QUERY = `
class Log { text = ''; put(s: string) { this.text += s + ';'; } }
class Query implements PromiseLike<number[]> {
  constructor(protected log: Log, private rows: number[], private fails = false) {}
  where(f: (n: number) => boolean): Query { return new Query(this.log, this.rows.filter(f), this.fails); }
  failing(): Query { return new Query(this.log, this.rows, true); }
  private execute(): Promise<number[]> {
    this.log.put('execute' + this.rows.length);
    if (this.fails) return Promise.reject(new Error('query failed'));
    return Promise.resolve(this.rows);
  }
  then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> {
    this.log.put('then');
    return this.execute().then(onfulfilled, onrejected);
  }
}
`;

test('awaiting a promise-forwarding class runs its then in a job', async t => {
  await compareAwaited(t, QUERY + `
export async function awaited(): Promise<string> {
  const log = new Log();
  const q = new Query(log, [1, 2, 3, 4]);
  log.put('start');
  const rows = await q.where(n => n > 1);
  log.put('rows' + rows.join(','));
  return log.text;
}
async function consume(log: Log, q: Query): Promise<void> {
  const r = await q;
  log.put('got' + r.length);
}
export async function ordered(): Promise<string> {
  const log = new Log();
  const q = new Query(log, [5, 6]);
  const tick = (k: number): Promise<void> => Promise.resolve().then(() => log.put('tick' + k));
  const pending = consume(log, q);
  log.put('sync');
  void tick(1);
  await Promise.resolve();
  void tick(2);
  await Promise.resolve();
  void tick(3);
  await pending;
  return log.text;
}
export async function resolved(): Promise<string> {
  const log = new Log();
  const q = new Query(log, [7]);
  const p: Promise<number[]> = Promise.resolve(q);
  log.put('after');
  const all = await Promise.all([q.where(n => n > 0), new Query(log, [8, 9])]);
  return log.text + (await p).join(',') + '/' + all.map(r => r.join('+')).join(',');
}
async function load(log: Log): Promise<number[]> {
  return new Query(log, [3, 2, 1]).where(n => n !== 2);
}
export async function returned(): Promise<string> {
  const log = new Log();
  const rows = await load(log);
  return log.text + rows.join(',');
}
`, ['awaited', 'ordered', 'resolved', 'returned']);
});

test('a promise-forwarding then can be called directly and rejects through its promise', async t => {
  await compareAwaited(t, QUERY + `
export async function direct(): Promise<string> {
  const log = new Log();
  const q = new Query(log, [1, 2, 3]);
  const count = await q.then(rows => rows.length);
  const text = await q.where(n => n > 1).then(rows => rows.join('-'), () => 'none');
  const chained = await q.then(rows => rows[0] ?? 0).then(n => n * 10);
  return log.text + count + '/' + text + '/' + chained;
}
export async function failed(): Promise<string> {
  const log = new Log();
  const q = new Query(log, [1]).failing();
  let out = '';
  try {
    await q;
  } catch (e) {
    out += e instanceof Error ? e.message : 'other';
  }
  const recovered = await q.then(rows => rows.length, (e: unknown) => e instanceof Error ? e.message.length : -1);
  const fallback = await q.then(null, () => [0, 0]);
  return log.text + out + '/' + recovered + '/' + fallback.join(',');
}
`, ['direct', 'failed']);
});

test('a generic builder class forwards each instance type', async t => {
  await compareAwaited(t, `
class Builder<T> implements PromiseLike<T[]> {
  private limit = -1;
  constructor(private source: T[]) {}
  take(n: number): this { this.limit = n; return this; }
  then<R1 = T[], R2 = never>(
    onfulfilled?: ((value: T[]) => R1 | PromiseLike<R1>) | null | undefined,
    onrejected?: ((reason: any) => R2 | PromiseLike<R2>) | null | undefined
  ): PromiseLike<R1 | R2> {
    const rows = this.limit < 0 ? this.source.slice() : this.source.slice(0, this.limit);
    return new Promise<T[]>(resolve => setTimeout(() => resolve(rows), 1)).then(onfulfilled, onrejected);
  }
}
interface User { name: string; age: number }
export async function main(): Promise<string> {
  const users = new Builder<User>([{ name: 'a', age: 3 }, { name: 'b', age: 30 }]);
  const first = await users.take(1);
  const names = await new Builder([1, 2, 3]).take(2).then(ns => ns.map(String).join('|'));
  const both = await Promise.all([new Builder(['x', 'y']), users.take(2)]);
  return first.map(u => u.name).join(',') + names + both[0].join('') + both[1].length;
}
`, ['main']);
});

// Subclasses override a forwarding then with another one (forwarding to super.then or to a
// promise); await, combinators and direct calls run the override.
test('a subclass overrides a promise-forwarding then with another one', async t => {
  await compareAwaited(t, QUERY + `
class Logged extends Query {
  override then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { this.log.put('logged'); return super.then(onfulfilled, onrejected); }
}
class Twice extends Logged {
  override then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { this.log.put('twice'); return super.then(onfulfilled, onrejected); }
}
class Fixed extends Query {
  override then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { this.log.put('fixed'); return Promise.resolve([9, 9]).then(onfulfilled, onrejected); }
}
export async function main(): Promise<string> {
  const log = new Log();
  const qs: Query[] = [new Query(log, [1]), new Logged(log, [1, 2]), new Twice(log, [3]), new Fixed(log, [])];
  const a = await qs[1]!;
  const b = await qs[3]!;
  const c = await new Twice(log, [4, 5]).then(rows => rows.length);
  const all = await Promise.all(qs);
  const d = await Promise.resolve(new Logged(log, [6]));
  return log.text + a.join() + '/' + b.join() + '/' + c + '/' + all.map(r => r.join('+')).join() + '/' + d.join();
}
`, ['main']);
});

// A then that is not generic, and one that tests its callbacks before forwarding them: await
// passes functions, a direct call what it is given.
test('promise-forwarding thens may be non-generic and test their callbacks', async t => {
  await compareAwaited(t, `
class Log { text = ''; put(s: string) { this.text += s + ';'; } }
class Plain implements PromiseLike<number> {
  constructor(private log: Log, private n: number) {}
  then(onfulfilled?: ((value: number) => any) | null, onrejected?: ((reason: any) => any) | null): Promise<any> {
    this.log.put('plain' + this.n);
    return Promise.resolve(this.n).then(onfulfilled, onrejected);
  }
}
class Probe implements PromiseLike<number> {
  constructor(private log: Log, private n: number) {}
  then<R1 = number, R2 = never>(
    onfulfilled?: ((value: number) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> {
    let text = onfulfilled ? 'f' : '-';
    if (!onrejected) text += 'R';
    text += typeof onfulfilled + (onrejected === null) + (onrejected === undefined) + (onfulfilled != null);
    this.log.put(text);
    return Promise.resolve(this.n).then(onfulfilled, onrejected);
  }
}
export async function main(): Promise<string> {
  const log = new Log();
  const a = await new Plain(log, 3);
  const b: number = await Promise.resolve(new Plain(log, 4));
  const c = await new Probe(log, 5);
  const d = await new Probe(log, 6).then(n => 'n' + n);
  const e = await new Probe(log, 7).then(null, () => 0);
  const f = await new Probe(log, 8).then(undefined);
  const g = await new Plain(log, 9).then(n => n * 2);
  return log.text + a + b + c + d + e + f + g;
}
`, ['main']);
});

test('promise-forwarding thens that cannot be compiled exactly fail at conversion', async t => {
  await rejects(t, [['effectful argument', `
export async function f(): Promise<string> {
  const q = new Query(new Log(), [1]);
  const n = await q.then(make());
  return String(n);
}
function make(): (rows: number[]) => number { return rows => rows.length; }
`, /a promise-forwarding then call needs function, name or null arguments/u], ['overriding subclass that does not forward', `
class Other extends Query {
  override then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { const p = super.then(onfulfilled, onrejected); return p; }
}
export async function f(): Promise<string> { return String((await new Other(new Log(), [1])).length); }
`, /a subclass can override a promise-forwarding then method only with another one/u], ['callback called in the body', `
class Eager implements PromiseLike<number> {
  then<R1 = number, R2 = never>(
    onfulfilled?: ((value: number) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { if (onfulfilled) onfulfilled(1); return Promise.resolve(2).then(onfulfilled, onrejected); }
}
export async function f(): Promise<string> { return String(await new Eager()); }
`, /awaiting a thenable that is not a Promise is unsupported|unsupported/u]], QUERY);
});

// A value typed only as PromiseLike<T> holds a promise or an instance of the program's thenable
// classes (here Query and its subclass): await dispatches at run time, calling the instance's
// then (its override) in a job, or awaiting the promise.
test('awaiting PromiseLike values dispatches over the program thenable classes', async t => {
  await compareAwaited(t, QUERY + `
class Logged extends Query {
  override then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { this.log.put('logged'); return super.then(onfulfilled, onrejected); }
}
async function count(rows: PromiseLike<number[]>): Promise<number> { return (await rows).length; }
async function either(rows: Promise<number[]> | Query): Promise<string> { return (await rows).join('+'); }
export async function main(): Promise<string> {
  const log = new Log();
  const tick = Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2')).then(() => log.put('t3')).then(() => log.put('t4'));
  const all: PromiseLike<number[]>[] = [new Query(log, [1, 2]), new Logged(log, [3]), Promise.resolve([4, 5, 6])];
  const counted = count(all[1]!).then(n => log.put('count' + n));
  const direct = count(Promise.resolve([7])).then(n => log.put('direct' + n));
  let out = '';
  for (const rows of all) out += (await rows).join(',') + ';';
  out += await either(new Query(log, [8, 9])) + await either(Promise.resolve([10]));
  await counted;
  await direct;
  await tick;
  return log.text + out;
}
`, ['main']);
});

// PromiseResolve of a PromiseLike value (Promise.resolve, the combinators, an async function's
// return, a promise's resolving function) keeps a promise and adopts an instance through a
// NewPromiseResolveThenableJob: the instance's then runs one job later, where Node runs it.
// The classes need not share a root: the value holds a promise or an instance of one of them.
const LIKE = QUERY + `
class Logged extends Query {
  override then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { this.log.put('logged'); return super.then(onfulfilled, onrejected); }
}
class Other implements PromiseLike<number[]> {
  constructor(private log: Log, private n: number) {}
  then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { this.log.put('other' + this.n); return Promise.resolve([this.n, this.n]).then(onfulfilled, onrejected); }
}
const ticks = (log: Log): Promise<void> => Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2'))
  .then(() => log.put('t3')).then(() => log.put('t4')).then(() => log.put('t5')).then(() => log.put('t6'));
`;

test('PromiseLike values can be resolved, combined, returned and adopted', async t => {
  await compareAwaited(t, LIKE + `
async function adopt(rows: PromiseLike<number[]>): Promise<number[]> { return rows; }
function wrap(rows: PromiseLike<number[]>): Promise<number[]> { return new Promise(resolve => resolve(rows)); }
async function count(rows: PromiseLike<number[]>): Promise<number> { return (await rows).length; }
export async function resolved(): Promise<string> {
  const log = new Log();
  const tick = ticks(log);
  const all: PromiseLike<number[]>[] = [new Query(log, [1, 2]), new Logged(log, [3]), Promise.resolve([4, 5, 6]), new Other(log, 7)];
  const a = Promise.resolve(all[0]!).then(r => log.put('a' + r.join()));
  const b = Promise.resolve(all[2]!).then(r => log.put('b' + r.join()));
  const c = Promise.resolve(all[3]!).then(r => log.put('c' + r.join()));
  log.put('sync');
  await a; await b; await c;
  let out = '';
  for (const q of all) out += await count(q) + ',';
  await tick;
  return log.text + out;
}
export async function combined(): Promise<string> {
  const log = new Log();
  const tick = ticks(log);
  const all: PromiseLike<number[]>[] = [Promise.resolve([4, 5, 6]), new Query(log, [1, 2]), new Other(log, 3), new Logged(log, [3])];
  const x = Promise.all(all).then(r => log.put('all' + r.map(x => x.join('+')).join()));
  const y = Promise.race(all).then(r => log.put('race' + r.join()));
  const z = Promise.allSettled(all).then(r => log.put('settled' + r.length));
  const w = Promise.any(all).then(r => log.put('any' + r.join()));
  const v = Promise.all([all[1]!, all[0]!]).then(r => log.put('literal' + r.length));
  log.put('sync');
  await x; await y; await z; await w; await v;
  await tick;
  return log.text;
}
export async function adopted(): Promise<string> {
  const log = new Log();
  const tick = ticks(log);
  const a = adopt(new Query(log, [1])).then(r => log.put('a' + r.join()));
  const b = adopt(Promise.resolve([2])).then(r => log.put('b' + r.join()));
  const c = wrap(new Logged(log, [3])).then(r => log.put('c' + r.join()));
  const d = wrap(Promise.resolve([4])).then(r => log.put('d' + r.join()));
  const e = adopt(new Other(log, 5)).then(r => log.put('e' + r.join()));
  log.put('sync');
  await a; await b; await c; await d; await e;
  await tick;
  return log.text;
}
export async function rejected(): Promise<string> {
  const log = new Log();
  const tick = ticks(log);
  const bad: PromiseLike<number[]> = new Query(log, [1], true);
  const p = Promise.resolve([9]);
  const same: PromiseLike<number[]> = p;
  log.put(String(Promise.resolve(same) === p));
  const all: PromiseLike<number[]>[] = [new Other(log, 2), bad];
  const r1 = Promise.all(all).then(() => 'ok', (e: unknown) => 'all:' + (e as Error).message);
  const r2 = Promise.allSettled(all).then(rs => rs.map(r => r.status).join('+'));
  const r3 = Promise.any([bad, bad]).then(() => 'ok', (e: unknown) => 'any:' + (e as Error).name);
  const r4 = Promise.race([bad, same]).then(v => 'race' + v.join(), (e: unknown) => 'race:' + (e as Error).message);
  const r5 = adopt(bad).then(() => 'ok', (e: unknown) => 'adopt:' + (e as Error).message);
  const r6 = new Promise<number[]>(resolve => resolve(bad)).then(() => 'ok', (e: unknown) => 'new:' + (e as Error).message);
  const out = [await r1, await r2, await r3, await r4, await r5, await r6].join(' ');
  await tick;
  return log.text + out;
}
`, ['resolved', 'combined', 'adopted', 'rejected']);
});

// A direct then call on a PromiseLike value calls the instance's then now (its body runs up to
// the promise it forwards to) or the promise's then.
test('then can be called directly on PromiseLike values', async t => {
  await compareAwaited(t, LIKE + `
export async function main(): Promise<string> {
  const log = new Log();
  const tick = ticks(log);
  const all: PromiseLike<number[]>[] = [new Query(log, [1, 2]), new Logged(log, [3]), Promise.resolve([4, 5, 6]), new Other(log, 7)];
  let n = 0;
  for (const q of all) {
    const o = q.then(r => { log.put('got' + r.length); return r.length; });
    log.put('sync');
    n += await o;
  }
  const first = all[0]!;
  const m = await first.then(r => r.length * 10, () => 0);
  const failed: PromiseLike<number[]> = new Query(log, [1], true);
  const f = await failed.then(null, (e: unknown) => [(e as Error).message.length]);
  await tick;
  return log.text + n + m + f.join();
}
`, ['main']);
});

test('PromiseLike values that cannot be compiled exactly fail at conversion', async t => {
  await rejects(t, [['no class of the program implements it', `
async function count(rows: PromiseLike<string>): Promise<number> { return (await rows).length; }
export async function f(): Promise<string> { return String(await count(Promise.resolve('x'))); }
`, /no class of the program implements it/u], ['a then call on a PromiseLike value that is not a name', `
function pick(): PromiseLike<number[]> { return new Query(new Log(), [1]); }
export async function f(): Promise<string> { return String(await pick().then(r => r.length)); }
`, /name the PromiseLike receiver of a then call first/u]], QUERY);
});
