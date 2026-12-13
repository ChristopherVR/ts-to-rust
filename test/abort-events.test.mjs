// `abort` event listeners on an AbortSignal (native/src/host/abort.rs): the order they run in,
// `once`, removal by function identity, dependent signals of `AbortSignal.any`, and the shapes
// upstream code uses them in (racing a task against a signal), compared with Node.js.
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

test('abort event listeners run in order, once, and are removed by identity, as in Node', async t => {
  await compareAwaited(t, `
export function order(): string {
  const log: string[] = [];
  const controller = new AbortController();
  const first = () => { log.push('first ' + controller.signal.aborted); };
  const second = () => { log.push('second'); };
  const removed = () => { log.push('removed'); };
  controller.signal.addEventListener('abort', first);
  controller.signal.addEventListener('abort', first);
  controller.signal.addEventListener('abort', second, { once: true });
  controller.signal.addEventListener('abort', removed);
  controller.signal.removeEventListener('abort', removed);
  controller.signal.addEventListener('abort', () => {
    log.push('inline');
    controller.signal.removeEventListener('abort', second);
  });
  log.push('before');
  controller.abort();
  log.push('after');
  controller.abort();
  controller.signal.addEventListener('abort', () => { log.push('late'); });
  return log.join(', ');
}

export function dependents(): string {
  const log: string[] = [];
  const source = new AbortController();
  const other = new AbortController();
  const combined = AbortSignal.any([source.signal, other.signal]);
  combined.addEventListener('abort', () => { log.push('combined ' + combined.aborted + ' ' + source.signal.aborted); });
  source.signal.addEventListener('abort', () => { log.push('source ' + combined.aborted); });
  source.abort();
  other.abort();
  return log.join(', ');
}

// AbortSignal.timeout's timer does not keep the event loop running (in Node.js either), so
// another timer does.
export async function timeout(): Promise<string> {
  const signal = AbortSignal.timeout(5);
  const alive = setTimeout(() => {}, 1000);
  const name = await new Promise<string>(resolve => {
    signal.addEventListener('abort', () => resolve(String(signal.reason)), { once: true });
  });
  clearTimeout(alive);
  return name;
}

// As upstream's storage merge: race a task against the signal, then remove the listener.
async function merge(work: Promise<string>, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (!signal) return work;
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export async function raced(): Promise<string> {
  const done = await merge(Promise.resolve('merged'), new AbortController().signal);
  const controller = new AbortController();
  const pending = merge(new Promise<string>(resolve => setTimeout(() => resolve('late'), 50)), controller.signal);
  controller.abort(new Error('stopped'));
  let failed = 'none';
  try { await pending; } catch (error) { failed = (error as Error).message; }
  return done + ' ' + failed;
}

// As upstream's file transfer: a listener that removes itself and rejects.
function withAbort(task: () => Promise<string>, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal?.removeEventListener('abort', abort);
      reject(new DOMException('File sharing canceled', 'AbortError'));
    };
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    task().then(
      value => { signal?.removeEventListener('abort', abort); resolve(value); },
      (error: unknown) => { signal?.removeEventListener('abort', abort); reject(error); },
    );
  });
}

export async function transfer(): Promise<string> {
  const ok = await withAbort(() => Promise.resolve('sent'));
  const controller = new AbortController();
  const pending = withAbort(() => new Promise<string>(resolve => setTimeout(() => resolve('late'), 50)), controller.signal);
  controller.abort();
  let failed = 'none';
  try { await pending; } catch (error) { failed = String(error); }
  return ok + ' ' + failed;
}
`, ['order', 'dependents', 'timeout', 'raced', 'transfer']);
});

// A local closure that refers to itself holds itself as a function value (weakly, so it does not
// keep itself alive): it can call itself and pass itself on.
test('local closures that refer to themselves recurse, as in JavaScript', async t => {
  await compareAwaited(t, `
export function recursion(): string {
  const factorial = (n: number): number => n <= 1 ? 1 : n * factorial(n - 1);
  let calls = 0;
  const countdown = (n: number): void => {
    calls++;
    if (n > 0) countdown(n - 1);
  };
  countdown(4);
  return factorial(10) + ' ' + calls;
}
`, ['recursion']);
});
