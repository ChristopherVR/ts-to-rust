import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

test('Node timer handles retain identity, reference state and callback arguments across refresh', async t => {
  await matchesNode(t, `
class Counter {
  n = 0;
}
function sleep(ms: number): Promise<void> {
  return new Promise<void>(resolve => { setTimeout(resolve, ms); });
}
export async function handles(): Promise<string> {
  const counter = new Counter();
  const timeout = setTimeout((n: number) => { counter.n += n; }, 10, 2);
  const alias = timeout;
  let out = typeof alias + ' ' + timeout.hasRef() + ' ' + (alias.unref() === timeout) + ' ' + timeout.hasRef();
  out += ' ' + (timeout.refresh() === alias) + ' ' + alias.hasRef() + ' ' + alias.ref().hasRef();
  const immediate = setImmediate(() => { counter.n += 1; });
  out += ' ' + immediate.unref().hasRef() + ' ' + (immediate.ref() === immediate);
  await sleep(50);
  out += ' ' + counter.n + ' ' + immediate.ref().hasRef() + ' ' + timeout.hasRef();
  timeout.refresh().refresh();
  await sleep(50);
  out += ' ' + counter.n;
  clearTimeout(timeout);
  alias.refresh();
  await sleep(20);
  return out + ' ' + counter.n + ' ' + timeout.hasRef();
}
`, 'handles: object true true false true false true false true 3 false true 5 5 true\n');
});

test('unreferenced timers, intervals and immediates alone do not keep Node running', async t => {
  await matchesNode(t, `
export async function exit(): Promise<string> {
  setTimeout(() => { throw new Error('timeout'); }, 5).unref();
  setInterval(() => { throw new Error('interval'); }, 5).unref();
  setImmediate(() => { throw new Error('immediate'); }).unref();
  return 'done';
}
`, 'exit: done\n');
});

test('unref survives interval rescheduling and the final timer cannot keep an unrefed immediate alive', async t => {
  await matchesNode(t, `
class Log {
  text = '';
}
export async function ticks(): Promise<string> {
  const log = new Log();
  const timer = setInterval(() => {
    if (log.text === 'done') throw new Error('interval kept running');
    log.text += 'tick';
  }, 10).unref();
  const cancelled = setImmediate(() => { throw new Error('cancelled'); });
  clearImmediate(cancelled);
  const seen = setImmediate(() => { log.text += 'immediate'; }).unref();
  await new Promise<void>(resolve => { setTimeout(resolve, 55); });
  const out = String(log.text.includes('tick')) + ' ' + log.text.includes('immediate');
  log.text = 'done';
  timer.refresh();
  setImmediate(() => { throw new Error('late immediate'); }).unref();
  return out + ' ' + timer.hasRef() + ' ' + seen.hasRef() + ' ' + cancelled.ref().hasRef();
}
`, 'ticks: true true false false false\n');
});

test('refresh moves a pending timer to the back of its list and preserves its handle', async t => {
  await matchesNode(t, `
class Log {
  text = '';
}
function restart(handle: ReturnType<typeof setTimeout>): void {
  handle.refresh().ref();
}
export async function order(): Promise<string> {
  const log = new Log();
  const first = setTimeout(() => { log.text += 'a'; }, 20).unref();
  const cancel = new Cancel();
  setTimeout(() => {
    log.text += 'b';
    queueMicrotask(() => { clearTimeout(cancel.id); });
  }, 20);
  cancel.id = setTimeout(() => { log.text += 'cancelled'; }, 20);
  restart(first);
  await new Promise<void>(resolve => { setTimeout(resolve, 60); });
  return log.text + ' ' + first.hasRef();
}
class Cancel {
  id: number | undefined;
}
`, 'order: ba true\n');
});

test('timer handles held by fields, module bindings and annotated locals', async t => {
  await matchesNode(t, `
class Debouncer {
  private timer: NodeJS.Timeout | null = null;
  calls: string[] = [];
  run(v: string): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.calls.push(v), 3);
  }
}
let pending: ReturnType<typeof setTimeout> | undefined;
let handle: NodeJS.Timeout | null = null;
const seen: string[] = [];
function debounce(v: string): void {
  clearTimeout(pending);
  pending = setTimeout(() => seen.push(v), 3);
}
export async function held(): Promise<string> {
  const d = new Debouncer();
  d.run('a'); d.run('b');
  debounce('c'); debounce('d');
  let ticks = 0;
  await new Promise<void>(resolve => {
    handle = setInterval(() => { if (++ticks === 3) { clearInterval(handle!); handle = null; resolve(); } }, 2);
  });
  await new Promise<void>(resolve => { setTimeout(resolve, 20); });
  let local: NodeJS.Timeout | undefined;
  local = setTimeout(() => seen.push('never'), 1);
  clearTimeout(local);
  return [d.calls.join(), seen.join(), ticks, handle === null].join(' ');
}
`, 'held: b d 3 true\n');
});

test('printing a timer handle fails at conversion', t => rejects(t, [
  ['console.log', 'export function f(): void { const t = setTimeout(() => {}, 1); console.log(t); }', /timer handle/u],
  ['a record holding one', 'export function f(): void { const t = setTimeout(() => {}, 1); console.log({ t }); }', /timer handle/u],
  ['a template', 'export function f(): string { const t = setTimeout(() => {}, 1); return `${t}`; }', /timer handle/u],
  ['JSON.stringify', 'export function f(): string { return JSON.stringify([setTimeout(() => {}, 1)]); }', /timer handle/u],
  ['an unknown parameter', 'function kind(x: unknown): string { return typeof x; }\nexport function f(): string { const t = setTimeout(() => {}, 1); return kind(t); }', /timer handle/u],
  ['a generic parameter', 'function show<T>(x: T): void { console.log(x); }\nexport function f(): void { const t = setTimeout(() => {}, 1); show(t); }', /timer handle/u],
  ['an unknown local', 'export function f(): void { const t: unknown = setTimeout(() => {}, 1); console.log(t); }', /timer handle/u],
]));
