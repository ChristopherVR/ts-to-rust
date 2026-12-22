import { test } from 'node:test';
import { compareStrings, compareAwaited, rejects } from './support/compare.mjs';

// Methods of object literals: in module data, `async`, and using `this`.
const MODULE_METHODS = `
let hits = 0;
const math = { double(x: number) { hits++; return x * 2; }, half: (x: number) => x / 2 };
const nested = { ops: { inc(n: number): number { return n + 1; } } };
export function direct(): string { return [math.double(4), math.half(4), nested.ops.inc(1), hits].join(); }
export function passed(): string { return [1, 2].map(math.half).join() + [1, 2].map(math.double).join() + hits; }
export function destructured(): string { const { double } = math; return [double(1), math.double.name, math.double.length].join(); }
`;

const ASYNC_METHODS = `
async function num(n: number): Promise<number> { return n; }
export async function methods(): Promise<string> {
  const base = 10;
  const order: string[] = [];
  const api = {
    async twice(x: number) { order.push('before'); const v = await num(x); order.push('after'); return v * 2 + base; },
    async boom(): Promise<string> { throw new Error('bang'); },
  };
  const pending = api.twice(4);
  order.push('outside');
  const message = await api.boom().catch((error: Error) => error.message);
  return String(await pending) + message + order.join();
}
`;

test('object literal methods in module data match Node.js', t => compareStrings(t, MODULE_METHODS, ['direct', 'passed', 'destructured']));

test('async object literal methods match Node.js', t => compareAwaited(t, ASYNC_METHODS, ['methods']));

// Methods using `this`, called only on their object: the object's identity, aliases and
// arrows inside the methods behave as in JavaScript.
const RECEIVER_METHODS = `
interface Stack { items: number[]; push(x: number): number; top(): number | undefined }
function make(): Stack {
  return { items: [], push(x) { this.items.push(x); return this.items.length; }, top() { return this.items[this.items.length - 1]; } };
}
export function aliases(): string {
  const stack = make();
  const same = stack;
  stack.push(1);
  same.push(2);
  const other = make();
  other.push(7);
  return [stack.top(), other.top(), same.items.join('+')].join();
}
export function counter(): string {
  const counter = {
    n: 0,
    step: 2,
    inc() { this.n += this.step; return this.n; },
    reset: function (): void { this.n = 0; },
  };
  counter.inc();
  const second = counter.inc();
  counter.reset();
  counter.inc();
  return [second, counter.n, Object.keys(counter).join('/')].join();
}
class Owner { constructor(public name: string) {}
  log(): string {
    const log = {
      owner: this.name,
      lines: [] as string[],
      add(s: string): void { this.lines.push(this.owner + s); [1, 2].forEach(i => this.lines.push(s + i)); },
    };
    log.add('a');
    log.add('b');
    return log.lines.join();
  }
}
export function nested(): string { return new Owner('o').log(); }
export async function later(): Promise<string> {
  const queue = {
    done: [] as number[],
    async add(n: number): Promise<number> { await Promise.resolve(); this.done.push(n); return this.done.length; },
  };
  const first = queue.add(1);
  const second = queue.add(2);
  return [await first, await second, queue.done.join('+')].join();
}
`;

test('object literal methods using this match Node.js', t => compareAwaited(t, RECEIVER_METHODS, ['aliases', 'counter', 'nested', 'later']));

test('module-level object literals with methods using this match Node.js', t => compareAwaited(t, `
import registry, { counter } from './registry.js';
const store = {
  data: {} as Record<string, number>,
  set(k: string, v: number) { this.data[k] = v; },
  get(k: string) { return this.data[k] ?? 0; },
};
const api = { user: { name: 'x', visits: 0, visit() { this.visits++; return this.visits; } }, ping() { return this.user.visit(); } };
interface Cart { items: string[]; add(item: string): void; total(): number }
const cart: Cart = { items: [], add(item) { this.items.push(item); }, total() { return this.items.length; } };
store.set('loaded', counter.inc());
export function run(): string {
  api.user.visit();
  cart.add('p'); cart.add('q');
  registry.add('a'); registry.add('b');
  store.set('a', store.get('loaded') + counter.inc());
  return [store.get('a'), store.get('loaded'), api.ping(), api.user.visits, cart.total(), cart.items.join(), registry.all().join(),
    registry.count, counter.n, counter.value()].join(' ');
}`, ['run', 'run'], {
  'registry.ts': `const step = 2;
    export const counter = { n: 0, inc() { this.n += step; return this.n; }, value(): number { return this.n * 10; } };
    export default { list: [] as string[], count: 0, add(s: string): void { this.list.push(s); this.count++; }, all(): string[] { return this.list; } };`,
}));

test('object literal methods that another receiver could reach fail closed', async t => {
  const prefix = 'interface C { n: number; read(): number }\nfunction make(): C { return { n: 1, read() { return this.n; } }; }\n';
  await rejects(t, [
    ['read as a value', 'export function f(): number { const c = make(); const read = c.read; return read(); }', /`this`/u],
    ['destructured', 'export function f(): number { const { read } = make(); return read(); }', /`this`/u],
    ['spread', 'export function f(): number { const c = make(); const d = { ...c, n: 2 }; return d.read(); }', /`this`/u],
    ['copied', 'export function f(): number { const d = Object.assign({ n: 2 }, make()); return d.read(); }', /`this`/u],
    ['bound', 'export function f(): number { const c = make(); return c.read.call({ n: 3, read: () => 0 }); }', /`this`/u],
  ], prefix);
  await rejects(t, [
    ['a module object method read as a value',
      'const o = { n: 1, inc() { return ++this.n; } };\nconst f = o.inc;\nexport function g(): number { return f.call({ n: 10, inc: o.inc }); }',
      /`this`|scalar literals/u],
  ]);
});
