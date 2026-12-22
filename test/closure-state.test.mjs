import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

// Stored and returned functions that change objects: records they capture (objects with
// identity, so every reference sees each change) and `this` in arrow class fields, which
// exist before the constructor has finished.
const RECORDS = `
interface State { count: number; items: string[]; label: string }
function make(): () => number { const state = { count: 0 }; return () => ++state.count; }
export function counters(): string { const a = make(), b = make(); a(); return String(a()) + ':' + String(b()); }
export function store(): string {
  function open(): { add: (s: string) => void; get: () => State } {
    const state: State = { count: 0, items: [], label: '' };
    return { add: s => { state.items.push(s); state.count++; state.label += s; }, get: () => state };
  }
  const first = open(), second = open();
  first.add('a'); first.add('b'); second.add('z');
  const state = first.get();
  state.count *= 10;
  first.add('c');
  return [state.count, state.items.join(), state.label, second.get().label, state === first.get()].join(' ');
}
export function shared(): string {
  const st: State = { count: 0, items: [], label: '' };
  const alias = st;
  const fs: Array<() => void> = [() => { st.count += 2; }, () => { st.label += 'x'; alias.count++; }];
  for (const f of fs) f();
  st.count *= 10;
  fs[0]!();
  return [st.count, alias.label, st === alias].join();
}
export function reassigned(): string {
  let st = { n: 1 };
  const fs = [() => st.n++];
  fs[0]!();
  const old = st;
  st = { n: 100 };
  fs[0]!();
  return old.n + ':' + st.n;
}
`;

const FIELDS = `
class Counter { private n: number; constructor(n: number) { this.n = n; } inc = (): number => ++this.n; read = () => this.n; }
export function fields(): string { const c = new Counter(1); const inc = c.inc; inc(); return inc() + ':' + c.read(); }
class Queue {
  private items: number[] = [];
  add = (x: number): number => { this.items.push(x); return this.items.length; };
  constructor(public name: string) {}
  who = () => this.name + this.items.join();
}
export function passed(): string { const q = new Queue('q'); [4, 5].forEach(q.add); return q.add(1) + q.who(); }
class Button { label = 'x'; handlers: Array<() => string> = []; constructor() { this.handlers.push(() => this.label); } }
export function constructorArrows(): string { const b = new Button(); b.label = 'y'; return b.handlers[0]!(); }
class Base { log: string[] = []; add = (s: string): void => { this.log.push(s); }; }
class Sub extends Base {
  tag = 't';
  show = (): string => this.tag + this.log.join();
  constructor() { super(); this.add('ctor'); this.tag = 'u'; }
}
export function inherited(): string { const s = new Sub(); const t = new Sub(); s.add('z'); return s.show() + ' ' + t.show(); }
class Lazy { handler?: () => number = () => this.v; v = 3; }
export function optional(): string { const p = new Lazy(); p.v = 8; return String(p.handler?.()); }
class Bag<T> { items: T[] = []; add = (x: T): number => this.items.push(x); }
export function generic(): string { const b = new Bag<string>(); b.add('q'); return b.add('r') + b.items.join(); }
class Failure extends Error { code = 4; describe = (): string => this.message + this.code; }
export function errorClass(): string {
  try { throw new Failure('bad'); } catch (e) { return e instanceof Failure ? e.describe() : 'no'; }
}
class Nested { v = 1; make = () => () => this.v; run = () => [1, 2].map(x => x + this.v); total = 0; done: (v: number) => void;
  constructor() { this.done = v => { this.total += v; }; } }
export function nested(): string { const m = new Nested(); const g = m.make(); m.v = 10; m.done(5); return g() + ':' + m.run().join() + ':' + m.total; }
`;

test('closures that change the records they capture match Node.js', t => compareStrings(t, RECORDS,
  ['counters', 'store', 'shared', 'reassigned']));

test('arrow class fields and constructor closures that use this match Node.js', t => compareStrings(t, FIELDS,
  ['fields', 'passed', 'constructorArrows', 'inherited', 'optional', 'generic', 'errorClass', 'nested']));

test('async arrow class fields match Node.js', t => compareAwaited(t, `
class Service { private hits = 0; load = async (key: string): Promise<string> => { await Promise.resolve(); this.hits++; return key + this.hits; }; }
export async function loads(): Promise<string> { const s = new Service(); const first = s.load('x'); const second = await s.load('y'); return (await first) + second; }
`, ['loads']));

test('arrow class fields that cannot be assigned late fail', t => rejects(t, [
  ['read by a later field', 'class A { n = 1; f = () => this.n; g = this.f(); }\nexport function f(): number { return new A().g; }',
    /a field initializer cannot read a field holding an arrow function/u],
  ['called before every field is assigned', 'class A { n: number; f = () => this.n; constructor() { this.f(); this.n = 1; } }\nexport function f(): number { return new A().n; }',
    /before every field is assigned/u],
]));
