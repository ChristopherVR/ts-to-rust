// `signal.onabort` (native/src/host/abort.rs): the handler takes its place among the `abort`
// listeners when it is first set (even to null) and keeps it when replaced or cleared, as in
// Node.js; reading it and compound assignments fail at conversion.
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

test('onabort handlers run in their place among the listeners, as in Node', async t => {
  await compareAwaited(t, `
export function order(): string {
  const log: string[] = [];
  const controller = new AbortController();
  const signal = controller.signal;
  signal.addEventListener('abort', () => { log.push('first'); });
  signal.onabort = () => { log.push('handler one'); };
  signal.addEventListener('abort', () => { log.push('second'); });
  signal.onabort = null;
  signal.onabort = () => { log.push('handler two ' + signal.aborted); };
  controller.abort();
  return log.join(', ');
}

export function cleared(): string {
  const log: string[] = [];
  const controller = new AbortController();
  controller.signal.onabort = null;
  controller.signal.addEventListener('abort', () => { log.push('listener'); });
  controller.signal.onabort = () => { log.push('handler'); };
  const other = new AbortController();
  other.signal.onabort = () => { log.push('never'); };
  other.signal.onabort = null;
  controller.abort();
  other.abort();
  return log.join(', ');
}

export async function timeout(): Promise<string> {
  const signal = AbortSignal.timeout(5);
  const alive = setTimeout(() => {}, 1000);
  const name = await new Promise<string>(resolve => {
    signal.onabort = () => { resolve(String(signal.reason)); };
  });
  clearTimeout(alive);
  return name;
}
`, ['order', 'cleared', 'timeout']);
});

test('other uses of onabort fail at conversion', async t => {
  await rejects(t, [
    ['read', 'export function f(): boolean { return new AbortController().signal.onabort === null; }', /onabort/u],
    ['event argument', "export function f(): void { new AbortController().signal.onabort = (event: Event) => { void event; }; }",
      /closure takes more parameters than its function type/u],
  ]);
});
