import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

// The job order of Promise.all, Promise.race and Promise.any against interleaved `then`
// callbacks and microtasks, empty inputs, and the AggregateError of Promise.any.
const SOURCE = `
class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}
function later(log: Log, name: string, value: number, ticks: number): Promise<number> {
  let p = Promise.resolve(value);
  for (let i = 0; i < ticks; i++) p = p.then(v => v);
  return p.then(v => { log.put(name + v); return v; });
}
function failing(log: Log, name: string, ticks: number): Promise<number> {
  let p = Promise.resolve(0);
  for (let i = 0; i < ticks; i++) p = p.then(v => v);
  return p.then(() => { log.put(name); throw new Error(name); });
}
export async function alls(): Promise<string> {
  const log = new Log();
  queueMicrotask(() => log.put('m1'));
  const all = Promise.all([later(log, 'a', 1, 2), later(log, 'b', 2, 0), Promise.resolve(3)]);
  all.then(values => log.put('all=' + values.join('+')));
  Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2')).then(() => log.put('t3')).then(() => log.put('t4'));
  const none: Promise<number>[] = [];
  const empty = Promise.all(none);
  empty.then(values => log.put('empty=' + values.length));
  await all;
  log.put('after');
  return log.text;
}
export async function races(): Promise<string> {
  const log = new Log();
  const winner = Promise.race([later(log, 'slow', 1, 3), later(log, 'fast', 2, 1)]);
  winner.then(v => log.put('race=' + v));
  Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2')).then(() => log.put('t3'));
  const settled = Promise.race([Promise.resolve(7), later(log, 'x', 8, 0)]);
  settled.then(v => log.put('settled=' + v));
  try {
    await Promise.race([failing(log, 'boom', 1), later(log, 'y', 9, 2)]);
  } catch (e) {
    log.put('caught ' + String(e));
  }
  await winner;
  return log.text;
}
export async function anys(): Promise<string> {
  const log = new Log();
  const first = Promise.any([failing(log, 'f1', 0), later(log, 'ok', 5, 1), failing(log, 'f2', 3)]);
  first.then(v => log.put('any=' + v));
  Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2')).then(() => log.put('t3'));
  try {
    await Promise.any([failing(log, 'g1', 1), failing(log, 'g2', 0)]);
  } catch (e) {
    log.put('caught ' + String(e) + ' ' + (e instanceof Error ? e.name + ':' + e.message : '?'));
  }
  try {
    const none: Promise<number>[] = [];
    await Promise.any(none);
  } catch (e) {
    log.put('empty ' + String(e));
  }
  await first;
  return log.text;
}
`;

test('Promise combinators run their jobs in Node order', async t => {
  await compareAwaited(t, SOURCE, ['alls', 'races', 'anys']);
});

test('Promise.allSettled preserves order and observes each rejection in the input reaction', async t => {
  await compareAwaited(t, SOURCE + `
export async function settled(): Promise<string> {
  const log = new Log();
  const pending = [later(log, 'last', 3, 2), failing(log, 'first', 0), Promise.resolve(8)];
  const all = Promise.allSettled(pending);
  all.then(results => log.put('done' + results.length));
  Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2')).then(() => log.put('t3'))
    .then(() => log.put('t4')).then(() => log.put('t5'));
  for (const result of await all) {
    log.put(result.status);
    if (result.status === 'fulfilled') log.put(String(result.value));
    else log.put(String(result.reason) + '/' + result.reason.name + '/' + result.reason.message);
  }
  const empty: Promise<number>[] = [];
  log.put(String((await Promise.allSettled(empty)).length));
  log.put(String((await Promise.allSettled([])).length));
  return log.text;
}
export async function tuple(): Promise<string> {
  const [n, s, e] = await Promise.allSettled([42, Promise.resolve('ok'), Promise.reject(new TypeError('bad'))]);
  return (n.status === 'fulfilled' ? String(n.value) : '-') +
    (s.status === 'fulfilled' ? s.value : '-') + (e.status === 'rejected' ? String(e.reason) : '-');
}
export async function literal(): Promise<string> {
  const results = await Promise.allSettled([Promise.resolve(1), Promise.reject(new Error('oops')), 3]);
  let text = String(results.length);
  for (const r of results) text += r.status === 'fulfilled' ? String(r.value) : String(r.reason);
  const plain = [1, 2];
  const more = await Promise.allSettled(plain);
  const jobs = [Promise.resolve(), Promise.reject<void>(new Error('failed'))];
  const statuses = await Promise.allSettled(jobs);
  return text + more.map(r => r.status).join() + statuses.map(r => r.status).join();
}
`, ['settled', 'tuple', 'literal']);
});

test('Promise.allSettled keeps optional fulfillments distinct from rejections in input and job order', async t => {
  await compareAwaited(t, SOURCE + `
export async function optionals(): Promise<string> {
  const log = new Log();
  const jobs: Promise<number | null | undefined>[] = [
    new Promise<number | null | undefined>(resolve => queueMicrotask(() => resolve(null))),
    Promise.resolve<number | null | undefined>(undefined),
    Promise.reject<number | null | undefined>(null),
    Promise.resolve<number | null | undefined>(0),
    Promise.reject<number | null | undefined>(),
  ];
  const results = Promise.allSettled(jobs);
  results.then(list => log.put('done' + list.length));
  Promise.resolve().then(() => log.put('tick1')).then(() => log.put('tick2')).then(() => log.put('tick3'));
  for (const item of await results) {
    if (item.status === 'fulfilled') {
      log.put('ok:' + String(item.value));
      if (item.value === undefined) log.put('undefined');
      else if (item.value === null) log.put('null');
      else log.put(String(item.value + 1));
    } else log.put('failed:' + String(item.reason));
  }
  return log.text;
}
export async function optionalTuple(): Promise<string> {
  const [a, b, c, d, e, f] = await Promise.allSettled([
    Promise.resolve<string | undefined>(undefined), Promise.resolve<string | null>(null),
    Promise.resolve<string | undefined>('ok'), Promise.reject<number | null>('failed'), null, undefined
  ]);
  let text = '';
  if (a.status === 'fulfilled') text += String(a.value) + ':' + (a.value === undefined);
  if (b.status === 'fulfilled') text += String(b.value) + ':' + (b.value === null);
  if (c.status === 'fulfilled' && c.value !== undefined) text += c.value.toUpperCase();
  if (d.status === 'rejected') text += String(d.reason);
  if (e.status === 'fulfilled') text += String(e.value);
  if (f.status === 'fulfilled') text += String(f.value);
  return text;
}
export async function optionalValues(): Promise<string> {
  const plain: (number | undefined)[] = [0, undefined, 2];
  const numbers = await Promise.allSettled(plain);
  let text = '';
  for (const item of numbers) {
    if (item.status === 'fulfilled') text += String(item.value ?? -1);
  }
  const [n, u] = await Promise.allSettled([Promise.resolve(null), Promise.resolve(undefined)]);
  if (n.status === 'fulfilled' && u.status === 'fulfilled') text += String(n.value) + String(u.value);
  for (const item of await Promise.allSettled([undefined, Promise.resolve()])) {
    if (item.status === 'fulfilled') text += String(item.value);
  }
  for (const item of await Promise.allSettled([Promise.resolve<number | null>(null), Promise.reject('x')])) {
    text += item.status === 'fulfilled' ? String(item.value) : String(item.reason);
  }
  return text;
}
`, ['optionals', 'optionalTuple', 'optionalValues']);
});

test('primitive rejection reasons keep their values and types through reactions and combinators', async t => {
  await compareAwaited(t, SOURCE + `
export async function reasons(): Promise<string> {
  const log = new Log();
  const jobs = [Promise.reject<number>('42'), Promise.reject<number>(42), Promise.reject<number>(false),
    Promise.reject<number>(null), Promise.reject<number>(), Promise.reject<number>(undefined),
    Promise.reject<number>(new Error('bad')), new Promise<number>((resolve, reject) => reject(-0))];
  for (const r of await Promise.allSettled(jobs)) {
    if (r.status === 'rejected') {
      log.put(typeof r.reason + ':' + String(r.reason) + ':' + (r.reason instanceof Error));
      if (r.reason === null) log.put('null');
      if (r.reason === undefined) log.put('undefined');
      if (r.reason === 42) log.put('number');
      if (r.reason === '42') log.put('string');
      if (typeof r.reason === 'number') log.put(String(1 / r.reason));
    }
  }
  try { await Promise.all(jobs); } catch (e) {
    if (typeof e === 'string') log.put(e.toUpperCase() + e.length);
  }
  try { await Promise.race([Promise.reject<number>(17)]); } catch (e) {
    if (typeof e === 'number') log.put(String(e + 1));
  }
  const rejected = Promise.reject<number>(false).catch(e => { throw e; }).finally(() => log.put('finally'));
  try { await rejected; } catch (e) {
    if (typeof e === 'boolean') log.put(e ? 'true' : 'false');
  }
  await Promise.reject<number>('retry').catch(e => Promise.reject<number>(e))
    .then(undefined, e => { log.put(typeof e + ':' + String(e)); return 0; });
  await new Promise<void>((resolve, reject) => reject()).catch(e => log.put(String(e === undefined)));
  await new Promise<void>((resolve, reject) => setTimeout(reject, 1, 'later')).catch(e => log.put(String(e === 'later')));
  const [one] = await Promise.allSettled([Promise.reject<number>(-8)]);
  if (one.status === 'rejected') {
    await Promise.reject<void>(one.reason).catch(e => log.put(typeof e + String(e)));
  }
  return log.text;
}
`, ['reasons']);
});

test('unguarded error properties distinguish missing fields from nullish receivers', async t => {
  await compareAwaited(t, SOURCE + `
export async function properties(): Promise<string> {
  const log = new Log();
  try { throw 'oops'; } catch (e: any) {
    log.put(String(e.message) + '/' + String(e.name));
  }
  await Promise.reject<void>(false).catch(e => log.put(String(e.message)));
  const jobs = [Promise.reject<number>(42), Promise.reject<number>(null),
    Promise.reject<number>(), Promise.reject<number>(new TypeError('bad'))];
  for (const r of await Promise.allSettled(jobs)) {
    if (r.status === 'rejected') {
      log.put(String(r.reason?.name));
      try { log.put(String(r.reason.message)); } catch (e) { log.put(String(e)); }
    }
  }
  return log.text;
}
`, ['properties']);
});

test('primitive throws in async functions and callbacks preserve the rejection reason', async t => {
  await compareAwaited(t, SOURCE + `
function syncFail(): number { throw 'sync'; }
async function fail(n: number): Promise<number> {
  if (n === 0) return syncFail();
  await Promise.resolve();
  if (n === 1) throw n + 8;
  throw null;
}
export async function thrown(): Promise<string> {
  const log = new Log();
  const results = await Promise.allSettled([fail(0), fail(1), fail(2),
    Promise.resolve(1).then(x => { if (x > 0) throw false; return x; })]);
  for (const item of results) {
    if (item.status === 'rejected') {
      try { throw item.reason; } catch (e) { log.put(typeof e + ':' + String(e)); }
    }
  }
  await fail(1).catch(e => { if (typeof e === 'number') throw e + 1; return 0; })
    .catch(e => { log.put(String(e === 10)); return 0; });
  return log.text;
}
`, ['thrown']);
});

test('rejected data preserves identity and property reads across handlers and allSettled', async t => {
  await compareAwaited(t, `
export async function run(): Promise<string> {
  const payload = { code: 7, detail: 'old' };
  const pending = Promise.reject(payload);
  payload.detail = 'new';
  const forwarded = pending.catch(e => { e.code = 12; throw e; });
  const results = await Promise.allSettled([forwarded, Promise.reject({ code: 3, message: 'oops' })]);
  const a = results[0];
  const b = results[1];
  if (a.status === 'rejected' && b.status === 'rejected') {
    return [String(a.reason === payload), String(payload.code), String(a.reason.detail),
      String(b.reason.code), String(b.reason.message), String(b.reason.name), JSON.stringify(b.reason)].join('/');
  }
  return 'none';
}
export async function fields(): Promise<string> {
  try {
    await new Promise<number>((resolve, reject) => reject({ message: 42, name: false, detail: 'test' }));
  } catch (e: any) {
    if (e instanceof Error) return 'error';
    return [typeof e.message, String(e.message), String(e.name), (e as { detail: string }).detail].join(',');
  }
  return 'fulfilled';
}
`, ['run', 'fields']);
});

test('Promise.allSettled rejects unsupported inputs at conversion', async t => {
  await rejects(t, [
    ['optional function fulfillment', 'export async function f(): Promise<number> { const r = await Promise.allSettled([Promise.resolve<(() => number) | undefined>(undefined)]); return r.length; }',
      /unsupported promise type/u],
  ]);
});

// Each element is resolved, then subscribed, before the next is read: a settled promise's
// reaction and a thenable's NewPromiseResolveThenableJob interleave in input order. The thenables
// are literals and class instances that log when their `then` is called (and settle at once or a
// job later), beside settled, pending and rejected promises.
test('combinators over settled promises and literal and class thenables run jobs in Node order', async t => {
  await compareAwaited(t, `
class Log { text = ''; put(s: string): void { this.text += s + ' '; } }
const log = new Log();
class Task {
  name: string;
  value: number;
  fail: boolean;
  constructor(name: string, value: number, fail: boolean) { this.name = name; this.value = value; this.fail = fail; }
  then(ok: (v: number) => void, bad: (e: string) => void): void {
    log.put('then ' + this.name);
    if (this.fail) bad('no ' + this.name);
    else ok(this.value);
  }
}
function seen(name: string, value: number): Promise<number> {
  return Promise.resolve(value).then(v => { log.put('settle ' + name); return v; });
}
function ticks(): void {
  Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2')).then(() => log.put('t3')).then(() => log.put('t4'))
    .then(() => log.put('t5'));
}
export async function all(): Promise<string> {
  log.text = '';
  const now = { then(ok: (v: number) => void) { log.put('then now'); ok(7); } };
  const soon = { then(ok: (v: number) => void) { log.put('then soon'); queueMicrotask(() => { log.put('soon done'); ok(8); }); } };
  const p = Promise.all([seen('a', 1), new Task('b', 2, false), Promise.resolve(3), now, soon, new Task('c', 4, false)]);
  ticks();
  p.then(values => log.put('all ' + values.join(',')));
  log.put('sync');
  await p;
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  return log.text;
}
export async function allRejected(): Promise<string> {
  log.text = '';
  const now = { then(ok: (v: number) => void) { log.put('then now'); ok(7); } };
  const soon = { then(ok: (v: number) => void) { log.put('then soon'); queueMicrotask(() => { log.put('soon done'); ok(8); }); } };
  const p = Promise.all([Promise.resolve(1), new Task('b', 2, true), now, new Task('c', 3, true)]);
  ticks();
  p.then(() => log.put('ok'), (e: unknown) => log.put('all ' + String(e)));
  log.put('sync');
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  return log.text;
}
export async function allSettled(): Promise<string> {
  log.text = '';
  const now = { then(ok: (v: number) => void) { log.put('then now'); ok(7); } };
  const soon = { then(ok: (v: number) => void) { log.put('then soon'); queueMicrotask(() => { log.put('soon done'); ok(8); }); } };
  const p = Promise.allSettled([new Task('b', 2, true), seen('a', 1), soon, Promise.reject(new Error('x')), now]);
  ticks();
  p.then(results => log.put('settled ' + results.map(r => r.status).join(',')));
  log.put('sync');
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  return log.text;
}
export async function race(): Promise<string> {
  log.text = '';
  const now = { then(ok: (v: number) => void) { log.put('then now'); ok(7); } };
  const soon = { then(ok: (v: number) => void) { log.put('then soon'); queueMicrotask(() => { log.put('soon done'); ok(8); }); } };
  const first = Promise.race([new Task('b', 2, false), now, Promise.resolve(3)]);
  const second = Promise.race([Promise.resolve(1), new Task('c', 4, false), soon]);
  const third = Promise.race([soon, new Task('d', 5, true)]);
  ticks();
  first.then(v => log.put('first ' + v));
  second.then(v => log.put('second ' + v));
  third.then(v => log.put('third ' + v), (e: unknown) => log.put('third ' + String(e)));
  log.put('sync');
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  return log.text;
}
export async function any(): Promise<string> {
  log.text = '';
  const now = { then(ok: (v: number) => void) { log.put('then now'); ok(7); } };
  const soon = { then(ok: (v: number) => void) { log.put('then soon'); queueMicrotask(() => { log.put('soon done'); ok(8); }); } };
  const first = Promise.any([new Task('b', 2, true), Promise.reject(new Error('x')), now, seen('a', 1)]);
  const none = Promise.any([new Task('c', 3, true), Promise.reject(new Error('y'))]);
  ticks();
  first.then(v => log.put('first ' + v));
  none.then(v => log.put('none ' + v), (e: unknown) => log.put('none ' + String(e)));
  log.put('sync');
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  return log.text;
}
`, ['all', 'allRejected', 'allSettled', 'race', 'any']);
});

test('the AggregateError of Promise.any lists every reason, in the order of the promises', async t => {
  await compareAwaited(t, `
const later = (ms: number, m: string): Promise<number> => new Promise((_, no) => { setTimeout(() => { no(new RangeError(m)); }, ms); });
export async function reasons(): Promise<string> {
  try { await Promise.any([later(9, 'a'), Promise.reject(new Error('b')), later(1, 'c')]); } catch (e) {
    if (e instanceof AggregateError) return e.errors.map((x: Error) => x.name + x.message).join() + e.errors.length + String(e);
  }
  return 'none';
}
export async function empty(): Promise<string> {
  try { await Promise.any<number>([]); } catch (e) { if (e instanceof AggregateError) return e.errors.length + e.message; }
  return 'none';
}
`, ['reasons', 'empty']);
});
