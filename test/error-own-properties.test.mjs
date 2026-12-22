// The own properties of Errors and class instances, as Object.keys, values, entries, hasOwn and
// JSON.stringify list them, compared with Node.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('an Error has an own message only when its constructor is given one', t => compareStrings(t, `
  export function builtin(): string {
    const none = new Error();
    const empty = new Error('');
    const absent = new Error(undefined);
    const range = new RangeError('');
    const aggregate = new AggregateError([]);
    const named = new AggregateError([new Error('a')], '');
    const plain = Error('without new');
    return [Object.hasOwn(none, 'message'), Object.hasOwn(empty, 'message'), Object.hasOwn(absent, 'message'),
      Object.hasOwn(range, 'message'), Object.hasOwn(aggregate, 'message'), Object.hasOwn(named, 'message'),
      Object.hasOwn(plain, 'message'), plain.message, String(plain), Object.hasOwn(empty, 'stack'),
      Object.hasOwn(empty, 'errors'), Object.hasOwn(named, 'errors')].join();
  }
  function caught(value: unknown): string {
    try {
      throw value;
    } catch (e: any) {
      return [Object.hasOwn(e, 'message'), 'message' in e].join();
    }
  }
  export function thrown(): string {
    return [caught(new Error()), caught(new Error('')), caught(TypeError()), caught(SyntaxError(''))].join(' ');
  }
  function assigned(error: Error, text: string): string {
    try {
      throw error;
    } catch (e: any) {
      e.message = text;
      return Object.keys(e).join() + JSON.stringify(e);
    }
  }
  export function assignedLater(): string {
    return assigned(new Error(), 'x') + ' ' + assigned(new Error(''), 'y');
  }
`, ['builtin', 'thrown', 'assignedLater']));

test('the own properties of objects of classes, also behind a base type or an Error', t => compareStrings(t, `
  class Point {
    label?: string;
    private secret = 's';
    #hidden = 1;
    constructor(public x: number, public tags: string[]) {}
    get twice(): number { return this.x * 2 + this.#hidden; }
    move(): void { this.x += 1; }
  }
  class Pixel extends Point { color = 'red'; }
  class Money {
    constructor(readonly amount: number, readonly currency: string) {}
    toJSON(): string { return this.amount + ' ' + this.currency; }
  }
  class Note { constructor(public text: string) {} }
  class Line { constructor(public item: string, public price: Money, public notes: Note[], public extra?: Note) {} }
  export function instances(): string {
    const point = new Point(1, ['a']);
    const pixel: Point = new Pixel(2, []);
    point.move();
    return [Object.keys(point).join(), JSON.stringify(point), JSON.stringify([point, pixel]), JSON.stringify({ p: pixel }),
      Object.keys(pixel).join(), String(Object.hasOwn(pixel, 'color')), String(Object.hasOwn(pixel, 'move')),
      String(Object.hasOwn(pixel, 'twice')), JSON.stringify(pixel, null, 2)].join(' | ');
  }
  export function nested(): string {
    const lines = [new Line('pen', new Money(3, 'EUR'), [new Note('n')]), new Line('ink', new Money(1, 'USD'), [], new Note('e'))];
    return JSON.stringify(lines) + JSON.stringify(Object.values(new Note('z'))) + JSON.stringify(Object.entries(new Note('y')));
  }
  class Failure extends Error {
    constructor(public code: number, message: string) {
      super(message);
      this.name = 'Failure';
    }
  }
  class Retry extends Failure { attempts = 2; }
  export function errors(): string {
    const list: Error[] = [new Failure(1, 'a'), new Retry(2, 'b'), new Error('c'), new TypeError('')];
    const out: string[] = [];
    for (const error of list) {
      out.push(Object.keys(error).join(), JSON.stringify(error), String(Object.hasOwn(error, 'message')),
        String(Object.hasOwn(error, 'code')), String(Object.hasOwn(error, 'stack')), String(Object.hasOwn(error, 'attempts')));
    }
    out.push(JSON.stringify({ errors: list }), JSON.stringify(new Failure(3, 'd')), JSON.stringify([new Retry(4, 'e')]));
    return out.join(' ');
  }
  function fail(): never {
    throw new Failure(5, 'boom');
  }
  export function caught(): string {
    try {
      fail();
    } catch (error) {
      const held = error as Error;
      const narrowed = error instanceof Error ? Object.keys(error).join() + JSON.stringify(error) : '';
      return Object.keys(held).join() + JSON.stringify(held) + narrowed + Object.hasOwn(held, 'code');
    }
  }
`, ['instances', 'nested', 'errors', 'caught']));

test('refuses objects JSON.stringify would write differently', t => rejects(t, [
  ['values of an object holding an array', `class Box { constructor(public items: number[]) {} }
    export function run(): string { return JSON.stringify(Object.values(new Box([1]))); }`, /would share it/u],
  ['an error class holding its own kind', `class Node extends Error { next?: Node; }
    export function run(): string { return JSON.stringify(new Node('a')); }`, /may hold themselves/u],
]));

test('JSON.stringify of a class holding its own kind', t => compareStrings(t, `
class Node { constructor(public next?: Node) {} }
export function run(): string {
  const last = new Node(); const first = new Node(new Node(last)); const out = [JSON.stringify(first)];
  last.next = first;
  try { out.push(JSON.stringify(first)); } catch (e) { out.push(e instanceof TypeError ? e.message : ''); }
  return out.join('|');
}`, ['run']));
