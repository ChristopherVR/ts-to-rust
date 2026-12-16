// Classes implementing PromiseLike with a generic then forwarding to a promise (query builders):
// awaited, resolved, combined, returned and called directly, with Node's job order.
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

const QUERY = `
class Log { text = ''; put(s: string) { this.text += s + ';'; } }
class Query implements PromiseLike<number[]> {
  constructor(private log: Log, private rows: number[], private fails = false) {}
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

test('promise-forwarding thens that cannot be compiled exactly fail at conversion', async t => {
  await rejects(t, [['effectful argument', `
export async function f(): Promise<string> {
  const q = new Query(new Log(), [1]);
  const n = await q.then(make());
  return String(n);
}
function make(): (rows: number[]) => number { return rows => rows.length; }
`, /a promise-forwarding then call needs function, name or null arguments/u], ['overriding subclass', `
class Other extends Query {
  override then<R1 = number[], R2 = never>(
    onfulfilled?: ((value: number[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> { return super.then(onfulfilled, onrejected); }
}
export async function f(): Promise<string> { return String((await new Other(new Log(), [1])).length); }
`, /a subclass cannot override a promise-forwarding then method/u]], QUERY);
});
