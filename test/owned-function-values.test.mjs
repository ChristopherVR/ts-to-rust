import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('dictionary handlers retain captures and evaluate keys and arguments in order', async t => {
  await compareStrings(t, `
type Handler = (input: number) => number;
class Trace {
  log = '';
  key(label: string, value: string): string { this.log += label; return value; }
  input(): number { this.log += 'i'; return 3; }
}
function dispatch(row: string, column: string): string {
  const trace = new Trace();
  let offset = 2;
  const handlers: Record<string, Record<string, Handler>> = {
    math: { add: x => x + offset }
  };
  offset = 5;
  try {
    const result = handlers[trace.key('r', row)]![trace.key('c', column)]!(trace.input());
    return trace.log + result;
  } catch (e) {
    return trace.log + (e instanceof TypeError ? 'TypeError' : 'other');
  }
}
export function handlers(): string {
  return [dispatch('math', 'add'), dispatch('math', 'absent'), dispatch('absent', 'add')].join('/');
}
`, ['handlers']);
});

// Owned function values (`Arc<dyn Fn>`): stored in fields and records, returned, defaulted with
// `||`, lent to function-typed parameters, and called through `?.()`. Locals a closure shares
// with its function (changed by either while both can see it) live in shared cells.
test('function-valued fields, records and interfaces of methods match JavaScript', async t => {
  await compareStrings(t, `function add(a: number, b: number): number {
  return a + b;
}

class Parser {
  assign: (a: number, b: number) => number;
  normalize: (s: string) => string;
  onError?: (message: string) => void;
  constructor(assign?: (a: number, b: number) => number) {
    this.assign = assign || add;
    this.normalize = s => s + '!';
  }
  run(x: number): string {
    this.onError?.('never');
    return this.normalize(String(this.assign(x, 2)));
  }
}

interface Story {
  readonly base: number;
  pair(index: number): number;
  label: (name: string) => string;
}

function useStory(story: Story): string {
  return story.label('n') + story.pair(3);
}

function twice(f: (n: number) => number, n: number): number {
  return f(f(n));
}

interface ShapeIdAllocator {
  next(): number;
}

class Counter implements ShapeIdAllocator {
  private value = 0;
  constructor(start: number) {
    this.value = start;
  }
  next(): number {
    this.value += 1;
    return this.value;
  }
}

function allocate(ids: ShapeIdAllocator, count: number): string {
  let out = '';
  for (let i = 0; i < count; i++) out += ids.next() + ',';
  return out;
}

interface Options {
  transform?: (s: string) => string;
}

function apply(options: Options, s: string): string {
  const f = options.transform;
  if (typeof f === 'function') return f(s);
  return s;
}

export function fields(): string {
  const p = new Parser();
  const q = new Parser((a, b) => a * b);
  const offset = 10;
  const story: Story = { base: 1, pair: index => index + offset, label: name => name + ':' };
  return p.run(3) + ' ' + q.run(4) + ' ' + useStory(story);
}

export function lent(): string {
  const q = new Parser((a, b) => a - b);
  const f = q.assign;
  return String(twice(n => f(n, 1), 10) + twice(n => n * 2, 3));
}

export function instances(): string {
  const counter = new Counter(3);
  let base = 100;
  const literal: ShapeIdAllocator = { next: () => ++base };
  return allocate(counter, 2) + allocate(counter, 1) + allocate(literal, 2) + base;
}

export function options(): string {
  return apply({}, 'a') + apply({ transform: s => s + s }, 'b');
}
`, ['fields', 'lent', 'instances', 'options']);
});

test('returned closures and shared locals match JavaScript', async t => {
  await compareStrings(t, `type Op = (x: number) => number;
function adder(n: number): Op { return (x) => x + n; }
function same(f: Op): Op { return f; }
function inc(x: number): number { return x + 1; }

function counter(start: number): () => number {
  let count = start;
  return () => {
    count += 1;
    return count;
  };
}

// A drag handler: the returned arrow changes the locals it captures.
function drag(origin: number): (x: number) => string {
  let last = origin;
  let moves = 0;
  return x => {
    const delta = x - last;
    last = x;
    moves++;
    return \`\${moves}:\${delta}\`;
  };
}

export function returned(): string {
  return String(adder(2)(3)) + ',' + same(inc)(3) + ',' + same(adder(10))(1);
}

export function shared(): string {
  const next = counter(5);
  next();
  const move = drag(10);
  move(13);
  let total = 0;
  const add = (n: number) => { total += n; };
  add(2);
  add(3);
  const read = () => total;
  total += 10;
  return next() + ' ' + move(20) + ' ' + total + ' ' + read();
}

// A local changed by a closure and read between its calls, or changed while a closure reading
// it can still be called, is shared.
export function between(): string {
  let n = 0;
  const inc = () => { n++; };
  inc();
  const k = n;
  inc();
  let m = 0;
  const get = () => m;
  m = 2;
  return k + ',' + n + ',' + get();
}
`, ['returned', 'shared', 'between']);
});

test('interface properties read live callbacks and destructuring saves the selected function', async t => {
  await compareStrings(t, `
type Reader = (n:number)=>number;
interface Service { read: Reader }
class ServiceImpl {
  constructor(public n:number) {}
  get read():Reader { const seen = this.n++; return n => n + seen; }
}
class Wrapper { read: Reader = n => n * 3; }
function call(s: Service):string {
  const first = s.read;
  const { read } = s;
  return [first(3),read(3),s.read(3),first(3)].join(',');
}
export function main():string {
  const source = new ServiceImpl(7);
  return [call(source),call(new Wrapper()),call({read: n=>n+4}), String(source.n)].join(':');
}
`, ['main']);
});

test('local arrows return closures accepting callbacks', async t => {
  await compareStrings(t, `
export function main(): string {
  const f = (n: number) => (g: (x: number) => number) => g(n);
  const first = f(3);
  const second = f(8);
  return String(f(1)(x => x)) + '/' + first(x => x * 2) + '/' + second(x => x + 2);
}
`, ['main']);
});


test('closures pushed into an array keep the function parameter they call', t => compareStrings(t, `
class Bus { handlers: Array<() => number> = []; add(handler: (n: number) => number): void { this.handlers.push(() => handler(1)); } }
function add(list: Array<() => number>, f: (n: number) => number): void { list.push(() => f(2)); }
export function main(): string {
  const bus = new Bus();
  let factor = 10;
  bus.add(n => n + 1);
  bus.add(n => n * factor);
  factor = 20;
  const list: Array<() => number> = [];
  add(list, n => n + factor);
  factor = 30;
  return [bus.handlers[0]!(), bus.handlers[1]!(), list[0]!()].join();
}
`, ['main']));

test('a function parameter passed to an interface method that keeps it is kept', t => compareStrings(t, `
interface Sink { put(f: () => number): void }
class Box implements Sink { fs: Array<() => number> = []; put(f: () => number): void { this.fs.push(f); } }
function send(sink: Sink, f: () => number): void { sink.put(f); }
export function main(): string {
  const box = new Box();
  let k = 2;
  send(box, () => k);
  k = 3;
  return String(box.fs[0]!());
}
`, ['main']));

test('defaulted function parameters that are kept', t => compareStrings(t, `
const out: Array<() => string> = [];
function keep(f: () => string = () => 'none'): void { out.push(f); }
function noop(): string { return 'noop'; }
class Button {
  handler: () => string;
  constructor(h: () => string = noop) { this.handler = h; }
  click(cb: (s: string) => string = s => s + '!'): () => string { return () => cb(this.handler()); }
}
function format(n: number, f: (x: number) => number = Math.abs): () => number { return () => f(n); }
export function main(): string {
  out.length = 0;
  let k = 2;
  keep(() => 'k' + k);
  keep();
  k = 3;
  const b = new Button(() => 'h' + k);
  k = 4;
  return [out[0]!(), out[1]!(), new Button().handler(), b.click()(), b.click(s => '<' + s)(), format(-2)(), format(-3, x => x * 2)()].join();
}
`, ['main']));
