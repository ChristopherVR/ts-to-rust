// Generic overload signatures and overloads of an implementation returning `unknown`: calls run
// the implementation and take the type TypeScript gives the call, compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
class Box {
  wrap<T>(x: T): T[];
  wrap<T>(x: T, n: number): T[];
  wrap<T>(x: T, n = 1): T[] { return Array.from({ length: n }, () => x); }
  static pick<T>(xs: T[]): T | undefined;
  static pick<T>(xs: T[], fallback: T): T;
  static pick<T>(xs: T[], fallback?: T): T | undefined { return xs[0] ?? fallback; }
}
function first<T>(xs: T[]): T | undefined;
function first<T>(xs: T[], d: T): T;
function first<T>(xs: T[], d?: T): T | undefined { return xs[0] ?? d; }
function parse(x: string): number;
function parse(x: number): string;
function parse(x: string | number): unknown { return typeof x === 'string' ? x.length : 'n' + x; }

export function methods(): string {
  const box = new Box();
  return box.wrap('a', 2).join() + box.wrap(3).join() + String(Box.pick([1, 2])) + Box.pick([] as string[], 'none');
}
export function functions(): string {
  const empty: string[] = [];
  return String(first([1, 2])) + first(empty, 'd') + String(first(empty));
}
export function unknowns(): string {
  const s: string = parse(3);
  const n: number = parse('abcd');
  return s + (n + 1);
}
`;

test('generic and unknown-returning overloads run the implementation', async t => {
  await compareStrings(t, SOURCE, ['methods', 'functions', 'unknowns']);
});

test('an overload returning a type the implementation cannot narrow to fails', async t => {
  await rejects(t, [
    ['another type', 'function f(x: string): boolean; function f(x: string): number | string { return x.length; }\nexport function g(): boolean { return f("a"); }', /overload|TS2394/u],
  ]);
});
