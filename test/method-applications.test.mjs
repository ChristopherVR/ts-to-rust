// Methods called with `call` and `apply` on their own object, and `super` methods bound to
// `this`, compared with Node.js.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
class Counter {
  count = 0;
  increment(by: number): number { this.count += by; return this.count; }
  reset(): void { this.count = 0; }
}
class LoggedCounter extends Counter {
  log: string[] = [];
  override increment(by: number): number {
    const base = super.increment.bind(this);
    const result = base(by);
    this.log.push("inc " + result);
    return result;
  }
  override reset(): void {
    super.reset.call(this);
    const again = super.reset.bind(this);
    again();
    this.log.push("reset");
  }
}
class Formatter {
  constructor(private prefix: string) {}
  format(s: string): string { return this.prefix + s; }
}
function apply(items: string[], fn: (s: string) => string): string[] { return items.map(fn); }
export function counters(): string {
  const c = new LoggedCounter();
  c.increment(2); c.increment(3); c.reset(); c.increment(1);
  return c.log.join() + " " + c.count;
}
export function formatting(): string {
  const f = new Formatter("> ");
  const fmt = f.format.bind(f);
  const handlers: Array<(s: string) => string> = [fmt, (s) => f.format(s.toUpperCase())];
  return apply(["a", "b"], fmt).join() + " " + handlers.map(h => h("z")).join();
}
class Adder { total = 0; add(a: number, b = 1): number { this.total += a * b; return this.total; } }
export function applied(): string {
  const adder = new Adder();
  return [adder.add.call(adder, 2), adder.add.apply(adder, [3, 4]), adder.add.apply(adder, [1])].join() + adder.total;
}
`;

test('call, apply and bind of methods, and of super methods', async t => {
  await compareStrings(t, SOURCE, ['counters', 'formatting', 'applied']);
});

const EMITTER = `
type Events = { data: string; error: Error; close: undefined };
class Emitter {
  private handlers = new Map<string, Array<(arg: string) => void>>();
  on(event: string, handler: (arg: string) => void): this {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
    return this;
  }
  off(event: string, handler: (arg: string) => void): void {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter(h => h !== handler));
  }
  emit(event: string, arg: string): void {
    this.handlers.get(event)?.forEach(h => h(arg));
  }
}
class Recorder {
  seen: string[] = [];
  constructor(readonly name: string) {}
  handle = (arg: string): void => { this.seen.push(this.name + ":" + arg); };
  onClose(arg: string): void { this.seen.push("close " + arg); }
}
export function emitter(): string {
  const e = new Emitter();
  const r = new Recorder("r");
  e.on("data", r.handle).on("close", r.onClose.bind(r));
  e.emit("data", "1");
  e.emit("close", "now");
  e.off("data", r.handle);
  e.emit("data", "2");
  return r.seen.join();
}
export function subscribe(): string {
  const e = new Emitter();
  const log: string[] = [];
  const once = (x: string): void => { log.push(x); e.off("t", once); };
  e.on("t", once);
  e.emit("t", "a"); e.emit("t", "b");
  return log.join();
}
`;

test('a field arrow function passed to the program is the same function each time', async t => {
  await compareStrings(t, EMITTER, ['emitter', 'subscribe']);
});
