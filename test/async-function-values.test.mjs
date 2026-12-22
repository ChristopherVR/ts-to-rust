// Async functions where a function returning nothing is expected: the promise is discarded, and
// their code runs in the same jobs as in Node.js.
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

test('async functions stand where a function returning nothing is expected', async t => {
  await compareAwaited(t, `
function call(cb: () => void): void { cb(); }
async function save(): Promise<number> { return 1; }
let total = 0;
async function bump(): Promise<void> { await null; total++; }
export async function values(): Promise<string> {
  let out = '';
  call(async () => { await null; out += 'c'; });
  const h: () => void = async () => { await null; out += 'h'; };
  h();
  out += 'a';
  call(save);
  call(bump);
  const list: (() => void)[] = [bump, async () => { out += 'L'; await null; out += 'l'; }];
  for (const f of list) f();
  setTimeout(bump, 0);
  setTimeout(async () => { await null; out += 't'; }, 0);
  queueMicrotask(async () => { out += 'q'; });
  await new Promise(r => setTimeout(r, 2));
  return out + total;
}
class Button { onClick: (n: number) => void = () => {}; click(n: number): void { this.onClick(n); } }
export async function fields(): Promise<string> {
  let out = '';
  const b = new Button();
  b.onClick = async n => { await null; out += n; };
  b.click(1);
  out += 'a';
  await null; await null;
  return out;
}
export async function handled(): Promise<string> {
  let out = '';
  const fail = async (): Promise<void> => { throw new Error('inside'); };
  const safe: () => void = async () => { try { await fail(); } catch (e) { out += String(e); } };
  safe();
  [1, 2].forEach(async n => { await null; out += n; });
  await null; await null; await null;
  return out;
}
export async function scheduled(): Promise<string> {
  let ticks = 0;
  const tick = () => { ticks++; };
  setTimeout(tick, 1);
  setImmediate(tick);
  queueMicrotask(tick);
  process.nextTick(tick);
  await new Promise(r => setTimeout(r, 3));
  return String(ticks);
}
`, ['values', 'fields', 'handled', 'scheduled']);
});

// The type parameters of generic async helpers come from the function, promise and iterator
// types of their arguments.
test('generic helpers infer type parameters from functions and iterators', async t => {
  await compareAwaited(t, `
class Mutex {
  private tail: Promise<void> = Promise.resolve();
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => task());
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}
export async function locked(): Promise<string> {
  const m = new Mutex();
  let out = '';
  await Promise.all([m.run(async () => { await new Promise(r => setTimeout(r, 2)); out += 'a'; return 1; }),
    m.run(async () => { out += 'b'; return 2; })]);
  return out;
}
function* take<T>(n: number, it: Iterable<T>): Generator<T> { let i = 0; for (const x of it) { if (i++ >= n) return; yield x; } }
function* naturals(): Generator<number> { let n = 0; while (true) yield n++; }
export function taken(): string { return [...take(4, naturals())].join(); }
`, ['locked', 'taken']);
});

// `void | Promise<void>` handlers: an async function returns its promise, a synchronous one
// nothing.
test('async functions stand where a function returning maybe a promise is expected', async t => {
  await compareAwaited(t, `
type Handler = () => void | Promise<void>;
export async function handlers(): Promise<string> {
  let out = '';
  const handlers: Handler[] = [() => { out += 's'; }, async () => { await null; out += 'a'; }];
  for (const h of handlers) await h();
  return out;
}
type Saver = (s: string) => void | Promise<void>;
async function save(s: string): Promise<void> { await null; }
export async function optionalResults(): Promise<string> {
  let out = '';
  const handlers: Saver[] = [s => { out += s; }, async s => { await null; out += s + 'a'; }];
  handlers.push(save);
  for (const h of handlers) { const r = h('x'); out += r === undefined ? 'u' : 'p'; await r; out += '.'; }
  let order = '';
  const p = (async () => { for (const h of handlers) await h('y'); order += 'done'; })();
  queueMicrotask(() => order += '1');
  await p;
  return out + order;
}
`, ['handlers', 'optionalResults']);
});
