// Object destructuring of class instances, Map entry patterns, tuple rest and tuple length.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('object destructuring of class instances reads each property in order', t => compareStrings(t, `
class Point { constructor(readonly x: number, readonly y: number) {} }
class Box {
  reads = 0;
  log: string[] = [];
  constructor(readonly name: string, public count: number | undefined, readonly pos: Point) {}
  get label(): string { this.reads++; this.log.push('label'); return 'L' + this.name; }
  get size(): number { this.log.push('size'); return 3; }
  format = (s: string) => this.name + s;
}
function fallback(box: Box, value: number): number { box.log.push('default'); return value; }
function describe({ name, pos }: Box): string { return name + pos.x; }
export function read(): string {
  const box = new Box('b', undefined, new Point(3, 4));
  const { name, format } = box;
  const { label, count: total = fallback(box, 5), size, pos: { x, y } } = box;
  let { count = 2 } = box;
  count += 1;
  return [name, format('!'), label, total, size, x, y, count, box.log.join(), box.reads, describe(box)].join('|');
}
export function loops(): string {
  const points = [new Point(1, 2), new Point(5, 6)];
  let out = '';
  for (const { x: px, y: py } of points) out += \`\${px}-\${py};\`;
  for (const { x } of points) { out += x; }
  out += points.map(({ x }) => x * 2).join();
  out += points.filter(({ x, y }) => { return x + y > 3; }).length;
  return out;
}
`, ['read', 'loops']));

test('Map entry patterns, tuple rest and tuple length', t => compareStrings(t, `
export function entries(): string {
  const out: string[] = [];
  const map = new Map([['k', { v: 1, w: 'x' }], ['l', { v: 2, w: 'y' }]]);
  for (const [key, { v, w }] of map) out.push(key + v + w);
  for (const [a, [b, c]] of new Map<string, [number, number]>([['q', [1, 2]]])) out.push(a + (b + c));
  for (const [a, n = 7] of new Map<string, number | undefined>([['p', undefined], ['r', 2]]).entries()) {
    out.push(a + n);
  }
  return out.join();
}
export function rest(): string {
  const t: [string, number, boolean] = ['a', 1, true];
  const [s, ...others] = t;
  const [first, , third = 'none', ...more] = ['q', 'r', undefined, 's', 't'];
  return [s, others.length, others[0], others[1], t.length, first, third, more.join(), more.length].join('|');
}
`, ['entries', 'rest']));

test('parameter patterns whose reads could not move into the body fail at conversion', t => rejects(t, [
  ['a later default', `const log: string[] = [];
class P { get a(): number { log.push('a'); return 1; } }
function next(): number { log.push('default'); return 2; }
function f({ a }: P, b = next()): number { return a + b; }
export function run(): string { return f(new P()) + log.join(); }`, /object destructuring requires a record value/u],
  ['a generator', `class P { n = 1; }
function* f({ n }: P): Generator<number> { yield n; }
export function run(): string { const p = new P(); const g = f(p); p.n = 9; return [...g].join(); }`, /object destructuring requires a record value/u],
]));
