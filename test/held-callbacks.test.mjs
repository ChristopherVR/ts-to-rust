import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Function values that an expression computes, passed to the array methods: a record field, an
// array or dictionary entry, a conditional, a call that makes the function (run once, before
// the loop, even for an empty array, and after a receiver that runs code).
const HELD = `
let log = '';
type Opts = { pred: (x: number) => boolean; fmt: (x: number) => string; cmp: (a: number, b: number) => number };
function make(k: number): (x: number) => number { log += 'm' + k; return x => { log += 'c'; return x * k; }; }
function isBig(k: number): (x: number) => boolean { return x => x > k; }
function src(): number[] { log += 's'; return [3, 1, 2]; }
const orders: Record<string, (a: number, b: number) => number> = { up: (a, b) => a - b, down: (a, b) => b - a };
export function a(): string {
  log = '';
  const opts: Opts = { pred: x => x > 1, fmt: x => '#' + x, cmp: (a, b) => b - a };
  const xs = [1, 2, 3];
  const r = xs.filter(opts.pred).join() + xs.map(opts.fmt).join() + [...xs].sort(opts.cmp).join()
    + src().map(make(2)).join() + xs.map(make(3)).join() + [5, 4].map(make(1)).join();
  return r + log;
}
export function b(): string {
  const xs = [2, 3, 1];
  xs.sort(orders['down']!);
  const first = xs.join();
  xs.sort(orders.up!);
  return first + xs.join() + [...xs].sort(orders['down']!).join() + xs.join();
}
export function c(): string {
  const fns: ((x: number) => number)[] = [x => x * 2, x => x + 1];
  const useSecond = fns.length > 1;
  let out = '';
  [1, 2].forEach(n => { out += [n].map(fns[0]!).join(); });
  const printers: { print: (s: string) => void }[] = [{ print: s => { out += s; } }];
  ['p', 'q'].forEach(printers[0]!.print);
  out += [1, 2].map(useSecond ? fns[1]! : fns[0]!).join();
  out += [1, 2, 3].reduce((acc, x) => acc + x, 0);
  out += [1, 2, 3].some(printers.length > 0 ? isBig(1) : isBig(9)) ? 'y' : 'n';
  return out;
}
class Table { rows = ['b', 'a']; format: (row: string) => string = r => r.toUpperCase(); render(): string { const rows = [...this.rows]; return rows.map(this.format).join(); } }
export function d(): string { const t = new Table(); const before = t.render(); t.format = r => r + r; return before + t.render(); }
export function e(): string {
  const empty: number[] = [];
  log = '';
  return empty.map(make(9)).join() + log;
}
`;

test('computed function values are array callbacks', t => compareStrings(t, HELD, ['a', 'b', 'c', 'd', 'e']));

// A generic function as a value of a type with optional parameters.
const OPTIONAL = `
function wrap<T>(x: T, n = 1): string { return \`\${x}\`.repeat(n); }
function pick<T>(x: T, other?: T): T { return other ?? x; }
function apply(f: (x: number, n?: number) => string): string { return f(3) + f(4, 2) + f(5, undefined); }
function choose(f: (x: string, o?: string) => string): string { return f('a') + f('a', 'b'); }
export function a(): string { return apply(wrap) + choose(pick); }
export function b(): string { const g: (x: number, n?: number) => string = wrap; return g(1) + g(2, 3); }
`;

test('generic functions are values of types with optional parameters', t => compareStrings(t, OPTIONAL, ['a', 'b']));

// A bound method kept in a field, as React-style classes bind their handlers.
const BOUND = `
class C {
  name = 'n';
  onClick: (x: number) => string;
  constructor() { this.onClick = this.render.bind(this); }
  render(x: number): string { return this.name + x; }
}
export function a(): string { const c = new C(); const h = c.onClick; c.name = 'm'; return h(1) + [1, 2].map(c.onClick).join(); }
`;

test('a bound method kept in a field is an array callback', t => compareStrings(t, BOUND, ['a']));
