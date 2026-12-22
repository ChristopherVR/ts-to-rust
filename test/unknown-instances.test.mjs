// Class instances passed to `unknown` parameters (`equals(other: unknown)`, type guards, error
// descriptions), compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
class Point {
  moves = 0;
  constructor(public x: number, public y: number) {}
  describe(): string { return this.x + "," + this.y; }
  equals(o: unknown): boolean {
    return o instanceof Point && o.x === this.x && o.y === this.y;
  }
}
class Pixel extends Point {
  constructor(x: number, y: number, readonly color: string) { super(x, y); }
  override equals(o: unknown): boolean {
    if (o === this) return true;
    if (!(o instanceof Pixel)) return false;
    return super.equals(o) && o.color === this.color;
  }
}
class Money {
  constructor(private readonly cents: number) {}
  total(): number { return this.cents; }
  equals(other: unknown): boolean {
    if (this === other) return true;
    if (!(other instanceof Money)) return false;
    return this.cents === other.cents;
  }
}
interface Equatable { equals(other: unknown): boolean; }
class Name implements Equatable {
  constructor(readonly first: string) {}
  equals(other: unknown): boolean { return other instanceof Name && other.first === this.first; }
}
class ParseError extends Error {
  constructor(message: string, readonly line: number) { super(message); this.name = 'ParseError'; }
}
class Fatal extends ParseError {}

function isPoint(o: unknown): o is Point { return o instanceof Point; }
function kind(o: unknown): string {
  if (o instanceof Pixel) return 'pixel ' + o.color;
  if (isPoint(o)) return 'point ' + o.x + ',' + o.y;
  if (o instanceof Money) return 'money';
  if (o === null) return 'null';
  if (typeof o === 'object') return 'object';
  return typeof o;
}
function describe(e: unknown): string {
  if (e instanceof Fatal) return 'fatal ' + e.line;
  if (e instanceof ParseError) return 'parse ' + e.line + ' ' + e.message;
  if (e instanceof RangeError) return 'range ' + e.message;
  if (e instanceof TypeError) return 'type';
  if (e instanceof Error) return e.name + ':' + e.message;
  return 'value ' + String(e);
}
function move(o: unknown): void {
  if (o instanceof Point) { o.x += 1; o.moves++; }
}
function contains(items: Equatable[], wanted: unknown): boolean {
  return items.some(item => item.equals(wanted));
}
function same(a: unknown, b: unknown): boolean { return a === b; }

export function equality(): string {
  const p = new Point(1, 2);
  const q = new Pixel(1, 2, 'red');
  const out = [p.equals(new Point(1, 2)), p.equals(q), q.equals(p), q.equals(new Pixel(1, 2, 'red')), q.equals(q),
    p.equals('x'), p.equals(null), p.equals(undefined), p.equals({ x: 1, y: 2 }), p.equals(3)];
  const m = new Money(5);
  out.push(m.equals(m), m.equals(new Money(5)), m.equals(new Money(6)), m.equals(p));
  return out.join();
}
export function guards(): string {
  const maybe = (n: number): Point | undefined => n > 0 ? new Point(n, n) : undefined;
  return [kind(new Point(3, 4)), kind(new Pixel(0, 0, 'blue')), kind(new Money(1)), kind(null), kind(undefined), kind(1), kind('s'), kind({ a: 1 }),
    kind(maybe(1)), kind(maybe(0))].join(';');
}
export function errors(): string {
  const thrown = [describe(new Fatal('f', 1)), describe(new ParseError('p', 2)), describe(new RangeError('r')),
    describe(new TypeError('t')), describe(new Error('e'))];
  try { throw new Fatal('g', 3); } catch (error) { thrown.push(describe(error)); }
  try { throw new ParseError('q', 4); } catch (error) { thrown.push(describe(error)); }
  thrown.push(describe('text'), describe(7), describe(undefined));
  return thrown.join('|');
}
export function identity(): string {
  const p = new Point(0, 0);
  const alias = p;
  move(p);
  move(alias);
  return [p.x, p.moves, same(p, alias), same(p, new Point(2, 0)), same(1, 1)].join();
}
export function dispatch(): string {
  const names: Equatable[] = [new Name('a'), new Name('b')];
  return [contains(names, new Name('b')), contains(names, new Name('c')), contains(names, 'b')].join();
}
function act(o: unknown): string {
  if (o instanceof Money) return 'money ' + o.total();
  return o instanceof Point ? o.describe() : 'other';
}
export function calls(): string {
  return [act(new Money(3)), act(new Point(1, 2)), act(new Pixel(1, 2, 'red')), act(4)].join(';');
}
`;

test('class instances passed to unknown parameters', async t => {
  await compareStrings(t, SOURCE, ['equality', 'guards', 'errors', 'identity', 'dispatch', 'calls']);
});

test('an unknown parameter that needs more of the object than its class and identity', t => compareStrings(t, `
class C { x = 1; toString() { return "c"; } }
class Holder { item: unknown; set(o: unknown): void { this.item = o; } }
const kept: unknown[] = [];
function keep(o: unknown): void { kept.push(o); }
function has(o: unknown): boolean { return typeof o === 'object' && o !== null && 'x' in o; }
export function g(): string {
  const c = new C(); const holder = new Holder();
  holder.set(c); keep(c); keep('s');
  return [holder.item === c, kept[0] === holder.item, kept.length, \`\${kept[0]}\`, has(c), has('x'), has(new Holder())].join();
}
`, ['g']));

test('an object converted or compared loosely as it was given', async t => {
  const prefix = 'class C { x = 1; toString() { return "c"; } }\n';
  await rejects(t, [
    ['converted', 'function f(o: unknown): string { return "v " + o; }\nexport function g(): string { return f(new C()); }', /only strings, numbers and booleans convert to strings/u],
    ['loose equality', 'function f(o: unknown): boolean { return o == "c"; }\nexport function g(): string { return String(f(new C())); }', /unsupported binary operator: ==/u],
  ], prefix);
});
