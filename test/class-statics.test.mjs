import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('static fields made by factory calls hold what they have once the modules load', async t => {
  await compareStrings(t, `
class Temp {
  constructor(readonly c: number) {}
  static of(c: number): Temp { return new Temp(c); }
  static sum(a: number[]) { return a.reduce((x, y) => x + y, 0); }
  static readonly ZERO = Temp.of(0);
  static readonly NAMES = names();
  static readonly TOTAL = Temp.sum([1, 2]);
}
function names(): string[] { return ['a', 'b'].map(s => s + '!'); }
export function run(): string { return [Temp.ZERO.c, Temp.NAMES.join(), Temp.TOTAL, Temp.of(2).c, Temp.ZERO === Temp.ZERO].join(' '); }
`, ['run']);
});

test('constructor.name and constructor comparisons of class instances', async t => {
  await compareStrings(t, `
class Base { who(): string { return this.constructor.name; } same(o: Base): boolean { return this.constructor === o.constructor; } }
class Impl extends Base {}
class More extends Impl {}
abstract class Shape { toString() { return this.constructor.name + '()'; } }
class Square extends Shape {}
class AppError extends Error { describe() { return this.constructor.name + ':' + this.message; } }
class NotFound extends AppError {}
class Box<T> { constructor(readonly v: T) {} kind() { return this.constructor.name; } }
const Named = class {};
function isBase(o: Base) { return o.constructor === Base; }
let made = 0;
function build(): Base { made++; return new Impl(); }
export function run(): string {
  const all: Base[] = [new Base(), new Impl(), new More()];
  return [all.map(i => i.who()).join(), all.map(isBase).join(), all[1]!.constructor === Impl, all[2]!.constructor !== Impl,
    Impl === all[1]!.constructor, all[0]!.same(all[1]!), all[1]!.same(new Impl()), String(new Square()), new NotFound('x').describe(),
    new AppError('y').describe(), new Box(1).kind() + new Box('s').constructor.name, new Named().constructor.name,
    build().constructor.name, made].join(' ');
}
`, ['run']);
});

test('callbacks over an element of a field of arrays compile', async t => {
  await compareStrings(t, `
class Matrix {
  constructor(readonly data: number[][]) {}
  sums(): string { return Array.from({ length: this.data.length }, (_, r) => this.data[r]!.reduce((s, v) => s + v, 0)).join(); }
  doubled(r: number): string { return this.data[r]!.map(v => v * 2).join(); }
}
export function run(): string { const m = new Matrix([[1, 2], [3]]); return m.sums() + ' ' + m.doubled(0) + ' ' + m.doubled(1); }
`, ['run']);
});
