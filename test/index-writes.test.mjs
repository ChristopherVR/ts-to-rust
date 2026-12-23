// Element writes at an index not shown to be an array index (src/index-writes.mjs): appends,
// holes, negative, fractional and NaN indexes, compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SETTERS = `
class Inventory {
  private items: string[] = [];
  private counts: number[] = [];
  add(name: string, count: number): void { this.items.push(name); this.counts.push(count); }
  setCount(index: number, count: number): void { this.counts[index] = count; }
  describe(): string { return this.items.map((name, i) => name + ':' + this.counts[i]).join(', ') + ' ' + JSON.stringify(this.counts); }
}
class Slots {
  private items: number[] = [];
  set(i: number, v: number): void { this.items[i] = v; }
  get(i: number): number | undefined { return this.items[i]; }
  reset(): void { this.items = []; }
  show(): string { return this.items.length + ' ' + JSON.stringify(this.items) + ' ' + this.items.join('|'); }
}
export function appendAndHoles(): string {
  const inventory = new Inventory();
  inventory.add('apple', 3);
  inventory.setCount(0, 10);
  inventory.setCount(1, 4);
  inventory.setCount(5, 7);
  inventory.setCount(-1, 9);
  inventory.setCount(0.5, 9);
  return inventory.describe();
}
export function properties(): string {
  const slots = new Slots();
  const keys = [0, 1, 4, -1, 1.5, NaN, -0, Infinity, 3.0000000001];
  keys.forEach((key, at) => slots.set(key, at + 1));
  const read = () => [...keys, 2, -2].map(key => String(slots.get(key))).join(',');
  const before = read() + ' ' + slots.show();
  slots.reset();
  slots.set(1, 5);
  return before + ' / ' + read() + ' ' + slots.show();
}
export function locals(): string {
  const names: string[] = [];
  const put = [2, 0, -1];
  for (const i of put) names[i] = 'n' + i;
  return names.length + ' ' + names.join() + ' ' + JSON.stringify(names);
}
`;

const OPTIONAL = `
class RingBuffer {
  private buf: (number | undefined)[];
  private head = 0;
  private tail = 0;
  private count = 0;
  constructor(private readonly capacity: number) { this.buf = new Array<number | undefined>(capacity); }
  push(x: number): void {
    this.buf[this.tail] = x;
    this.tail = (this.tail + 1) % this.capacity;
    if (this.count === this.capacity) this.head = (this.head + 1) % this.capacity;
    else this.count++;
  }
  shift(): number | undefined {
    if (this.count === 0) return undefined;
    const value = this.buf[this.head];
    this.buf[this.head] = undefined;
    this.head = (this.head + 1) % this.capacity;
    this.count--;
    return value;
  }
  dump(): string { return this.buf.join() + ' ' + this.buf.length + ' ' + JSON.stringify(this.buf); }
}
class Cache {
  private values: (string | undefined)[] = [];
  put(key: number, value: string): void { this.values[key] = value; }
  find(key: number): string { return this.values[key] ?? 'none'; }
  size(): number { return this.values.length; }
}
export function ring(): string {
  const results: string[] = [];
  for (const capacity of [3, 1, 0]) {
    const r = new RingBuffer(capacity);
    for (let i = 1; i <= 5; i++) r.push(i);
    results.push(r.dump(), String(r.shift()), String(r.shift()), r.dump());
  }
  try { new RingBuffer(-1); } catch (error) { results.push(error instanceof RangeError ? error.message : 'other'); }
  return results.join(';');
}
export function cache(): string {
  const c = new Cache();
  c.put(3, 'c');
  c.put(1, 'a');
  c.put(-1, 'z');
  c.put(2.5, 'h');
  return [c.find(0), c.find(1), c.find(3), c.find(-1), c.find(2.5), c.find(7), c.size()].join(' ');
}
`;

test('public indexes append, leave holes and set properties as in Node', t => compareStrings(t, SETTERS, ['appendAndHoles', 'properties', 'locals']));
test('arrays of optional elements fill gaps as in Node', t => compareStrings(t, OPTIONAL, ['ring', 'cache']));

const SLOTS = 'export class S { private items: number[] = []; set(i: number, v: number): void { this.items[i] = v; } ';
const REFUSED = /an element write whose index|a write past the end|a field that may have holes/u;
test('writes whose properties something else could see still fail', t => rejects(t, [
  ['the array is printed', SLOTS + 'show(): void { console.log(this.items); } }', REFUSED],
  ['the object is printed', SLOTS + '}\nexport function f(): void { const s = new S(); s.set(-1, 1); console.log(s); }', REFUSED],
  ['the keys are listed', SLOTS + 'keys(): string { return Object.keys(this.items).join(); } }', REFUSED],
  ['membership is tested', SLOTS + 'has(i: number): boolean { return i in this.items; } }', REFUSED],
]));

// Writes bounded by the sum a filled array is made with, typed by the fill value where needed.
const LENGTHS = `
function sieve(n: number): string {
  const composite: boolean[] = new Array(n + 1).fill(false);
  const primes: number[] = [];
  for (let i = 2; i <= n; i++) {
    if (!composite[i]) {
      primes.push(i);
      for (let j = i * i; j <= n; j += i) composite[j] = true;
    }
  }
  return primes.join() + ' ' + composite.length;
}
function lcs(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
    }
  }
  return dp[a.length]![b.length]!;
}
function knapsack(cap: number): string {
  const weights = [2, 3, 4, 5];
  const dp = new Array<number>(cap + 1).fill(0);
  for (const weight of weights) {
    for (let w = cap; w >= weight; w--) dp[w] = Math.max(dp[w]!, dp[w - weight]! + weight + 1);
  }
  return dp.join();
}
function paths(n: number): string {
  const memo = new Array<number>(n + 2).fill(0);
  memo[1] = 1;
  for (let i = 0; i <= n; i++) memo[i + 1] = memo[i]! + memo[i + 1]! + 1;
  return memo.join();
}
function past(n: number): string {
  const xs = new Array<number>(n).fill(0);
  for (let i = 0; i <= n; i++) xs[i] = i;
  return xs.join() + ' ' + xs.length;
}
export function lengths(): string {
  let fail = '';
  try { sieve(-3); } catch (error) { fail = error instanceof RangeError ? error.message : 'other'; }
  return [sieve(30), sieve(0), fail, lcs('kitten', 'sitting'), lcs('', ''), knapsack(9), knapsack(0), paths(5), paths(0), past(3), past(0)].join(';');
}
`;

test('filled arrays written up to the length they were made with match Node', t => compareStrings(t, LENGTHS, ['lengths']));

// A count that is only decremented after a test that it is not 0 stays an array index.
const STACKS = `
class Stack {
  private data: number[] = [];
  private top = 0;
  push(x: number): void { this.data[this.top++] = x; }
  pop(): number | undefined {
    if (this.top === 0) return undefined;
    return this.data[--this.top];
  }
  peek(): number | undefined { return this.data[this.top - 1]; }
  drop(): void { while (this.top > 0) this.top--; }
  get size(): number { return this.top; }
}
// Nothing tests the count here, and the reset between the test and the decrement there.
class Loose {
  private data: number[] = [];
  private top = 0;
  push(x: number): void { this.data[this.top++] = x; }
  unpush(): void { this.top--; }
  show(): string { return this.data.join() + ' ' + this.data.length + ' ' + this.top + ' ' + this.data[this.top]; }
}
class Reset {
  private data: number[] = [];
  private top = 0;
  push(x: number): void { this.data[this.top++] = x; }
  clear(): void { this.top = 0; }
  shrink(): void {
    if (this.top === 0) return;
    this.clear();
    this.top--;
  }
  show(): string { return this.data.join() + ' ' + this.data.length + ' ' + this.top; }
}
export function stacks(): string {
  const s = new Stack();
  const out: string[] = [String(s.pop()), String(s.peek())];
  s.push(1); s.push(2); s.push(3);
  out.push(String(s.pop()));
  s.push(4);
  out.push(String(s.peek()), String(s.size));
  s.drop();
  out.push(String(s.size), String(s.peek()));
  const loose = new Loose();
  loose.unpush(); loose.push(1); loose.push(2); loose.unpush(); loose.unpush();
  out.push(loose.show());
  const reset = new Reset();
  reset.push(5); reset.shrink(); reset.push(6); reset.push(7);
  out.push(reset.show());
  return out.join(',');
}
`;

test('stacks whose count is decremented match Node', t => compareStrings(t, STACKS, ['stacks']));

// Loops that append from an index inside the array or at its end.
const APPENDS = `
function prefix(values: number[]): string {
  const sums: number[] = [];
  sums[0] = 0;
  for (let i = 0; i < values.length; i++) sums[i + 1] = sums[i]! + values[i]!;
  return sums.join();
}
function labels(n: number): string {
  const out: string[] = [];
  for (let i = 1; i <= n; i++) out[i - 1] = i % 3 === 0 ? 'fizz' : String(i);
  return out.join() + out.length;
}
function steps(n: number): string {
  const ways = [1, 1];
  ways.push(2);
  for (let i = 3; i <= n; i++) ways[i] = ways[i - 1]! + ways[i - 2]! + ways[i - 3]!;
  return ways.join();
}
function gap(n: number): string {
  const xs: number[] = [7];
  for (let i = 3; i < n; i++) xs[i] = i;
  return xs.join() + xs.length;
}
function identity(n: number): string {
  const id: number[][] = [];
  for (let i = 0; i < n; i++) {
    id[i] = [];
    for (let j = 0; j < n; j++) id[i]![j] = i === j ? 1 : 0;
  }
  return JSON.stringify(id);
}
function table(n: number): string {
  const box: { rows: number[] } = { rows: [] };
  for (let i = 0; i < n; i++) box.rows[i] = i * i;
  return box.rows.join();
}
export function run(): string {
  return [prefix([1, 2, 3]), prefix([]), labels(6), labels(0), steps(8), steps(1), gap(6), identity(3), identity(0), table(4)].join(';');
}
`;

test('loops appending from an offset or to a row match Node', t => compareStrings(t, APPENDS, ['run']));

// Module data written at any index keeps its properties beside it.
const MODULE = `
const table: number[] = [];
const names: (string | undefined)[] = [];
let next = 0;
function put(i: number, v: number): void { table[i] = v; }
function name(n: string): void { names[next++] = n; }
for (const key of [0, -1, 1.5]) put(key, key + 10);
const xs = [1];
function guarded(i: number): string { try { xs[i] = 2; } catch { return 'caught'; } return xs.join(); }
export function attempts(): string { return [guarded(3), guarded(-1), guarded(0)].join(' ') + xs.length; }
export function run(): string {
  put(1, 4); put(4, 2); put(NaN, 1);
  name('a'); name('b');
  return [table.join(), table.length, table[-1], table[1.5], table[NaN], table[9], table[1], names.join(), next].map(String).join(' ');
}
`;

test('module data written at any index matches Node', t => compareStrings(t, MODULE, ['run', 'attempts']));

test('gaps are filled after the value is evaluated, and loop headers prove no count', t => compareStrings(t, `
class Ring {
  private b: (number | undefined)[] = [];
  put(i: number): void { this.b[i] = this.b.length; }
  spread(i: number): void { this.b[i] = [...this.b].length; }
  at(i: number): string { return String(this.b[i]) + '/' + this.b.length; }
}
export function gaps(): string {
  const r = new Ring();
  r.put(3); r.put(5); r.put(-1); r.spread(9);
  return [r.at(0), r.at(3), r.at(5), r.at(-1), r.at(9)].join();
}
function drop(k: number): string {
  const data: number[] = [1, 2];
  let top = 2;
  if (top === 0) return '';
  for (; k > 0; top--) { k--; }
  data[top] = 3;
  return data.join() + top + String(data[-2]);
}
export function headers(): string { return drop(1) + ' ' + drop(2) + ' ' + drop(4); }
`, ['gaps', 'headers']));

test('an array another name holds is not written at any index', t => rejects(t, [
  ['a local naming another local', `export function f(i: number): string { const a: (number | undefined)[] = [1]; const b = a; b[i] = 5; return String(a[i]); }`, /may be past the end|holes/u],
  ['a local naming a field', `class B { items: (number | undefined)[] = [1, 2]; put(i: number): void { const xs = this.items; xs[i] = 5; } get(i: number): string { return String(this.items[i]); } }
export function f(i: number): string { const b = new B(); b.put(i); return b.get(i); }`, /may be past the end|holes/u],
  ['a local given what a call returns', `const D: (number | undefined)[] = [1, 2]; function d(): (number | undefined)[] { return D; }
export function f(i: number): string { const b = d(); b[i] = 5; return String(d()[i]); }`, /may be past the end|holes/u],
]));

// Arrays something else sees, or whose bounds the program changes, written past their end.
const SEEN = `
class S { private items: number[] = []; set(i: number, v: number): void { this.items[i] = v; } all(): number[] { return this.items; } }
export function arrayHandedOut(): string { return [(() => { const s = new S(); s.set(3, 1); s.set(-1, 2); return JSON.stringify(s.all()) + s.all()[-1] + s.all()[3]; })()].join(' ; '); }
const M: number[] = [];
export function f(i: number): void { M[i] = 1; }
export function exported(): string { return [(() => { f(0); return ''; })(), (() => { f(1); return ''; })(), (() => { f(-1); return ''; })(), (() => { f(4); return ''; })(), (() => { f(0.5); return ''; })()].join(' ; '); }
function offsetIndexF(n: number): string { const a = new Array<number>(n + 2).fill(0); let i = 0; while (i <= n) { i += 5; a[i + 1] = i; } return a.join(); }
export function g(): string { return offsetIndexF(3); }
export function offsetIndex(): string { return [String(g())].join(' ; '); }
class K { private a = new Array<number>(4).fill(0); private top = 0; push(x: number): void { if (this.top < 4) this.a[this.top++] = x; } clear(): void { this.top = 0; } pop(): string { if (this.top === 0) return ""; this.clear(); this.a[--this.top] = 0; return this.a.join(); } }
export function countResetBeforeDecrementG(): string { const k = new K(); k.push(1); return k.pop(); }
export function countResetBeforeDecrement(): string { return [String(countResetBeforeDecrementG())].join(' ; '); }
function wideningRowsF(): string { const grid: number[][] = []; for (let i = 0; i < 3; i++) { const w = 2 * i + 1; grid.push(new Array<number>(w).fill(0)); for (let j = w - 1; j >= 0; j--) grid[0]![j] = w; } return JSON.stringify(grid); }
export function wideningRowsG(): string { return wideningRowsF(); }
export function wideningRows(): string { return [String(wideningRowsG())].join(' ; '); }
export function run(): string { return [arrayHandedOut(), exported(), offsetIndex(), countResetBeforeDecrement(), wideningRows()].join('\\n@@'); }
`;
test('arrays other code sees keep writes at any index as in Node', t => compareStrings(t, SEEN, ['run']));
test('exported module data written at any index matches Node', t => compareStrings(t, `
const M: number[] = [];
export { M };
export function f(i: number): void { M[i] = 1; }
export function run(): string { return [(() => { f(0); return ''; })(), (() => { f(1); return ''; })(), (() => { f(-1); return ''; })(), (() => { f(4); return ''; })(), (() => { f(0.5); return ''; })()].join(' ; '); }
`, ['run']));
