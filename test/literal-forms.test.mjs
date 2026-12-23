import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

// Literals with getters and setters that spread, compute a key, are written in generic
// functions, or are typed by generic or extended interfaces and inline object types
// (src/literal-classes.mjs, src/literal-shapes.mjs).

test('spreads and computed keys in objects with accessors keep the keys in Node order', async t => {
  await compareStrings(t, `
const defaults = { retries: 3, timeout: 100, label: 'x' };
const KEY = 'total';
function create(name: string) {
  return { ...defaults, name, timeout: 500, attempts: 0,
    get summary(): string { return \`\${this.name}:\${this.retries}/\${this.timeout}\${this.label}\${this.attempts}\`; },
    attempt(): boolean { this.attempts++; return this.attempts < this.retries; } };
}
export function factory(): string {
  const c = create('a');
  while (c.attempt());
  defaults.retries = 9;
  return c.summary + JSON.stringify(c) + Object.keys(c).join();
}
export function ordering(): string {
  const base = { id: 1, kind: 'base' };
  const item = { ...base, kind: 'item', get title(): string { return \`\${this.kind}#\${this.id}\`; }, seen: 0 };
  const late = { first: 0, get doubled(): number { return this.first * 2; }, ...base, last: true };
  base.id = 2;
  return item.title + Object.keys(item).join() + Object.keys(late).join() + JSON.stringify(item) + JSON.stringify(late) + JSON.stringify([base]);
}
interface Props { width: number; height: number }
function rect(props: Props) {
  return { ...props, get area(): number { return this.width * this.height; }, grow(): void { this.width++; } };
}
export function parameters(): string {
  const input = { width: 2, height: 3 };
  const a = rect(input);
  const b = rect({ width: 1, height: 1 });
  a.grow();
  return \`\${a.area},\${b.area},\${input.width}\` + JSON.stringify(a) + Object.keys(b).join();
}
const cart = { items: [1, 2], [KEY]: 0, get size(): number { return this.items.length; }, bump(): void { this.total += 1; } };
export function computed(): string {
  cart.bump();
  return \`\${cart.total}\${cart.size}\` + JSON.stringify(cart);
}
export function keys(): string {
  const cfg = { name: 'n', port: 80, get url(): string { return \`\${this.name}:\${this.port}\`; } };
  const found: string[] = [];
  for (const k in cfg) { if (k === 'port') continue; found.push(k); }
  return found.join() + cfg.url;
}
`, ['factory', 'ordering', 'parameters', 'computed', 'keys']);
});

test('generic factories are generic classes, with the closure state their object owns', async t => {
  await compareStrings(t, `
interface Stack<T> { push(item: T): void; pop(): T | undefined; peek(): T | undefined; readonly size: number; isEmpty(): boolean }
function createStack<T>(): Stack<T> {
  const items: T[] = [];
  return {
    push(item) { items.push(item); },
    pop() { return items.pop(); },
    peek() { return items[items.length - 1]; },
    get size() { return items.length; },
    isEmpty() { return items.length === 0; },
  };
}
export function stacks(): string {
  const s = createStack<number>(); s.push(1); s.push(2);
  const t = createStack<string>(); t.push('x');
  return \`\${s.peek()}\${s.pop()}\${s.size}\${s.isEmpty()}\${t.pop()}\${t.isEmpty()}\`;
}
function createQueue<T>(initial: T[] = []) {
  return {
    items: [...initial],
    enqueue(x: T) { this.items.push(x); return this; },
    dequeue() { return this.items.shift(); },
    get length(): number { return this.items.length; },
  };
}
export function queues(): string {
  const q = createQueue<string>(['a']);
  q.enqueue('b').enqueue('c');
  const first = q.dequeue();
  const n = createQueue<number>();
  n.enqueue(5);
  return \`\${first}\${q.length}\${n.length}\` + JSON.stringify(q) + Object.keys(n).join();
}
function createSignal<T>(initial: T) {
  let value = initial;
  let writes = 0;
  return {
    get value(): T { return value; },
    set value(v: T) { value = v; writes++; },
    update(fn: (v: T) => T) { value = fn(value); writes += 1; },
    get writes(): number { return writes; },
  };
}
export function signals(): string {
  const a = createSignal(1);
  const b = createSignal('x');
  a.value = 5; a.update(v => v * 2); b.value += 'y';
  return \`\${a.value}\${a.writes}\${b.value}\${b.writes}\`;
}
interface Entity { id: number }
interface Repo<T extends Entity> { add(e: T): void; find(id: number): T | undefined; readonly count: number }
function createRepo<T extends Entity>(): Repo<T> {
  const byId = new Map<number, T>();
  return {
    add(e) { byId.set(e.id, e); },
    find(id) { return byId.get(id); },
    get count() { return byId.size; },
  };
}
interface User extends Entity { name: string }
export function repos(): string {
  const repo = createRepo<User>();
  repo.add({ id: 1, name: 'ann' }); repo.add({ id: 2, name: 'bo' });
  return \`\${repo.find(2)?.name}\${repo.count}\${repo.find(9)?.name ?? '-'}\`;
}
interface Counter<K> { inc(k: K): void; readonly total: number }
function counter<K>(): Counter<K> {
  const m = new Map<K, number>();
  return { inc(k) { m.set(k, (m.get(k) ?? 0) + 1); }, get total() { let n = 0; for (const v of m.values()) n += v; return n; } };
}
function feed(c: Counter<string>, words: string[]): void { for (const w of words) c.inc(w); }
export function counters(): string {
  const c = counter<string>();
  feed(c, ['a', 'b', 'a']);
  const list: Counter<string>[] = [c, counter<string>()];
  return list.map(x => x.total).join();
}
interface Bag<T> { items: T[]; add(x: T): void; count(): number }
function bag<T>(): Bag<T> { return { items: [], add(x) { this.items.push(x); }, count() { return this.items.length; } }; }
function chained<T>() {
  return { items: [] as T[], push(x: T) { this.items.push(x); return this; }, pop(): T | undefined { return this.items.pop(); } };
}
export function methodsOnly(): string {
  const b = bag<number>();
  b.add(1); b.add(2);
  const s = chained<number>().push(1).push(2);
  const t = chained<string>();
  t.push('a');
  return \`\${b.count()}\${b.items.join()}\${s.pop()}\${s.items.length}\${t.pop()}\`;
}
`, ['stacks', 'queues', 'signals', 'repos', 'counters', 'methodsOnly']);
});

test('interfaces with extends, assertions and inline object types name objects with accessors', async t => {
  await compareStrings(t, `
interface Named { name: string }
interface Person extends Named { age: number; readonly tag: string; birthday(): void }
function person(name: string): Person {
  return { name, age: 1, get tag() { return this.name + this.age; }, birthday() { this.age++; } };
}
function greet(n: Named): string { return 'hi ' + n.name; }
export function extended(): string {
  const p = person('bo');
  p.birthday();
  return p.tag + greet(p);
}
interface Cart { items: number[]; readonly total: number }
export function asserted(): string {
  const c = { items: [1, 2], get total(): number { return this.items.length; } } as Cart;
  c.items.push(3);
  return \`\${c.total}\${JSON.stringify(c)}\`;
}
type Printable = { readonly title: string };
function print(items: Printable[]): string { return items.map(i => i.title).join(); }
function rename(item: { readonly title: string; rename(n: string): void }): void { item.rename('z'); }
function make(t: string) {
  return { t, get title(): string { return this.t.toUpperCase(); }, rename(n: string) { this.t = n; } };
}
export function inline(): string {
  const a = make('a');
  const b = make('b');
  rename(a);
  return print([a, b]);
}
function show(o: { total: number; readonly label: string }): string { return o.label + o.total; }
export function direct(): string {
  const acc = { total: 1, get label(): string { return 'n' + this.total; }, inc() { this.total++; } };
  acc.inc();
  const r = show(acc);
  acc.inc();
  return r + show(acc);
}
`, ['extended', 'asserted', 'inline', 'direct']);
});

test('written object types, and methods without this passed as callbacks', async t => {
  await compareStrings(t, `
export function written(): string {
  const a = { n: 1, get d(): number { return this.n * 2; } };
  const b: { n: number } = a;
  a.n = 5;
  return \`\${b.n}\${a.d}\${a === b}\${JSON.stringify(b)}\`;
}
function make(): { n: number; readonly d: number; inc(): void } {
  return { n: 1, get d() { return this.n * 2; }, inc() { this.n++; } };
}
export function result(): string {
  const a: { n: number; readonly d: number; inc(): void } = make();
  a.inc();
  return \`\${a.d}\${JSON.stringify(a)}\`;
}
export function callbacks(): string {
  const handler = { seen: 0, pure(x: number) { return x * 2; }, track(x: number) { this.seen += x; return x; } };
  const doubled = [1, 2].map(handler.pure);
  handler.track(3);
  return doubled.join() + handler.seen;
}
`, ['written', 'result', 'callbacks']);
});

test('messages name what the program wrote, not the classes written for literals', async t => {
  await rejects(t, [
    ['a plain object beside an accessor object', `export function f(): string {
  const a = { n: 1, get d(): number { return this.n; } };
  return JSON.stringify([a, { n: 2, d: 3 }]); }`, /^(?!.*(?:__tsr|TsrObject)).*an object literal written as a class/u],
    ['deep equality', `import { isDeepStrictEqual } from 'node:util';
export function f(): string { const make = () => ({ n: 1, get d(): number { return this.n; } }); return String(isDeepStrictEqual(make(), make())); }`,
      /^(?!.*(?:__tsr|TsrObject)).*accessors or methods of their own/u],
  ]);
});

test('generic accessor objects in async functions and closures', async t => {
  await compareAwaited(t, `
function createLog<T>() {
  const seen: T[] = [];
  return { async add(x: T) { await Promise.resolve(); seen.push(x); }, get size(): number { return seen.length; },
    all(): T[] { return seen; } };
}
export async function run(): Promise<string> {
  const log = createLog<string>();
  const add = async (x: string): Promise<void> => { await log.add(x); };
  await Promise.all([add('a'), add('b')]);
  const numbers = createLog<number>();
  await numbers.add(1);
  return \`\${log.size}\${log.all().join()}\${numbers.size}\`;
}
`, ['run']);
});

test('spreads and generic state a class could not reproduce still fail at conversion', async t => {
  const get = 'get area(): number { return this.width; }';
  await rejects(t, [
    ['a spread of an object with its keys in another order', `interface Props { width: number; height: number }
function rect(props: Props) { return { ...props, ${get} }; }
export function f(): string { const input = { height: 3, width: 2 }; return JSON.stringify(rect(input)) + JSON.stringify(rect({ width: 1, height: 1 })); }`,
      /spread/u],
    ['a spread of a wider object', `const big = { width: 1, height: 2, depth: 3 };
interface Props { width: number; height: number }
const props: Props = big;
export function f(): string { return JSON.stringify({ ...props, ${get} }); }`, /spread/u],
    ['a local two generic objects share', `function pair<T>(x: T) {
  let n = 0;
  return { a: { get v(): T { return x; }, bump() { n++; } }, b: { get count(): number { return n; }, x } };
}
export function f(): number { const p = pair(1); p.a.bump(); return p.b.count; }`, /accessor/u],
  ]);
});
