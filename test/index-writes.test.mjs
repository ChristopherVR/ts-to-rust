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
  ['the array is handed out', SLOTS + 'all(): number[] { return this.items; } }', REFUSED],
  ['the keys are listed', SLOTS + 'keys(): string { return Object.keys(this.items).join(); } }', REFUSED],
  ['membership is tested', SLOTS + 'has(i: number): boolean { return i in this.items; } }', REFUSED],
]));
