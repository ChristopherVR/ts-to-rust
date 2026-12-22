// Resolving functions used as values: stored, collected and passed on, they settle their promise
// with the same job order as in Node.js.
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

test('resolving functions are stored and called later', async t => {
  await compareAwaited(t, `
export async function released(): Promise<string> {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let out = '';
  const w = (async () => { await gate; out += 'w'; })();
  out += 'm';
  release();
  await w;
  return out;
}
export async function queued(): Promise<string> {
  const waiting: (() => void)[] = [];
  let out = '';
  const gate = () => new Promise<void>(resolve => { waiting.push(resolve); });
  const a = gate().then(() => { out += 'a'; });
  const b = gate().then(() => { out += 'b'; });
  out += 'm';
  for (const release of waiting) release();
  await a; await b;
  return out + waiting.length;
}
export async function keyed(): Promise<string> {
  const pending = new Map<number, (v: string) => void>();
  const ask = (id: number) => new Promise<string>(resolve => pending.set(id, resolve));
  const a = ask(1), b = ask(2);
  setTimeout(() => { pending.get(2)?.('two'); pending.get(1)?.('one'); }, 1);
  return (await a) + (await b);
}
export async function taken(): Promise<string> {
  const waiting: ((v: string) => void)[] = [];
  const p = new Promise<string>(resolve => { waiting.push(resolve); });
  waiting.shift()!('x');
  return await p;
}
export async function rejectedLater(): Promise<string> {
  let fail: (e: Error) => void = () => {};
  const p = new Promise<number>((resolve, reject) => { fail = reject; setTimeout(resolve, 20, 1); });
  fail(new Error('boom'));
  try { await p; } catch (e) { return e instanceof Error ? e.message : ''; }
  return 'no';
}
function source(n: number): Promise<string> { return n ? Promise.resolve('s') : Promise.reject(new TypeError('bad')); }
export async function forwarded(): Promise<string> {
  let out = '';
  for (const n of [1, 0]) {
    const p = new Promise<string>((resolve, reject) => { source(n).then(resolve, reject); });
    p.then(() => { out += '1'; }, () => { out += '2'; });
    Promise.resolve().then(() => { out += 'a'; }).then(() => { out += 'b'; }).then(() => { out += 'c'; })
      .then(() => { out += 'd'; });
    try { out += await p; } catch (e) { out += String(e); }
    await null; await null; await null;
    await new Promise<string>((resolve, reject) => { source(n).then(resolve).catch(reject); })
      .catch(e => { out += String(e); });
  }
  return out;
}
`, ['released', 'queued', 'keyed', 'taken', 'rejectedLater', 'forwarded']);
});

test('a resolving function stored as two function types fails', async t => {
  await rejects(t, [
    ['two types', `
export async function run(): Promise<string> {
  const none: (() => void)[] = [];
  const some: ((v: number) => void)[] = [];
  const p = new Promise<number>(resolve => { some.push(resolve); none.push(() => resolve(1)); none.push(resolve as () => void); });
  some[0]!(1);
  await p;
  return String(none.length);
}`, /two different function types|stored as a function|needs a Promise<void>/u],
  ]);
});
