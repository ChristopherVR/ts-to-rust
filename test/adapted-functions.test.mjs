import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Generic functions and functions with a rest parameter as values of function types that fix
// their parameters: the value calls the function with every argument the caller passes.
const SOURCE = `
function identity<T>(x: T): T { return x; }
function pair<A, B>(a: A, b: B): string { return String(a) + ':' + String(b); }
export function mapped(): string { return [1, 2, 3].map(identity).join() + ['a', 'b'].map(pair).join(); }
export function annotated(): string { const f: (s: string) => string = identity; return f('q'); }
function apply(f: (n: number) => number): number { return f(2); }
export function passed(): string { return String(apply(identity)) + ['z'].map(identity).join(); }
const table: Array<(n: number) => number> = [identity, identity];
export function held(): string { return table.map(f => f(5)).join(); }
function sum(...xs: number[]): number { return xs.reduce((a, b) => a + b, 0); }
function count(...xs: number[]): number { return xs.length; }
function app(f: (a: number, b: number) => number): number { return f(1, 2); }
function one(f: (a: number) => number): number { return f(7); }
export function gathered(): string { const g: (x: number) => number = sum; return [app(sum), app(count), one(sum), one(count), g(4)].join(); }
`;

test('generic and rest functions as function values match Node.js', t => compareStrings(t, SOURCE,
  ['mapped', 'annotated', 'passed', 'held', 'gathered']));
