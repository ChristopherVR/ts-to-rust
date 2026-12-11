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

test('Promise.allSettled fails at conversion', async t => {
  await rejects(t, [
    ['allSettled', 'export async function f(): Promise<number> { const r = await Promise.allSettled([Promise.resolve(1)]); return r.length; }',
      /Promise.allSettled is unsupported/u],
  ]);
});
