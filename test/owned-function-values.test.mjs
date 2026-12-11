import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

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

test('function values fail closed where identity or ownership would differ', async t => {
  await rejects(t, [
    ['comparing function values', 'function inc(x: number): number { return x + 1; }\nclass A { f: (x: number) => number = inc; }\nexport function main(): string { const a = new A(); return String(a.f === inc); }\n',
      /comparing function values is unsupported/u],
    ['a returned closure taking a function', 'export function main(): string { const f = (n: number) => (g: (x: number) => number) => g(n); return String(f(1)(x => x)); }\n',
      /unsupported function type/u],
  ]);
});
