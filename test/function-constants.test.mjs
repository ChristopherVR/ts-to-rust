// Module constants holding function values that calls make.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('module constants holding function values a call makes', t => compareStrings(t, `
const not = <T>(p: (x: T) => boolean) => (x: T) => !p(x);
const isEven = (n: number) => n % 2 === 0;
const isOdd = not(isEven);
function make(prefix: string): (s: string) => string { return s => prefix + s; }
const tag = make('#');
export const bang = make('!');
function counter(): () => number { let n = 0; return () => ++n; }
const next = counter();
const other = counter();
function apply(f: (s: string) => string, s: string): string { return f(s); }
export function demo(): string {
  return [[1, 2, 3].filter(isOdd).join(), tag('a'), ['b', 'c'].map(tag).join(), apply(tag, 'd'), bang('e')].join('|');
}
export function counters(): string {
  return [next(), next(), other(), [0, 0].map(() => next()).join()].join('|');
}
`, ['demo', 'counters']));
