// Constants naming generic functions, with or without type arguments.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('a constant naming a generic function is instantiated where it is used', t => compareStrings(t, `
const identity = <T>(x: T): T => x;
function uniq<T>(items: T[]): T[] { return [...new Set(items)]; }
function wrap<T>(value: T): T[] { return [value]; }
const same = identity;
const toNumber = identity<number>;
export function demo(): string {
  const u = uniq;
  const numbers = wrap<number>;
  const ops: { u: (items: string[]) => string[]; numbers: (value: number) => number[] } = { u, numbers };
  const lifted = [1, 2, 3].map(numbers);
  const kept: (items: number[]) => number[] = uniq;
  const inner = (identity: string) => same(identity + '!');
  return [same('x'), toNumber(3), u([1, 1, 2]).join(), u(['a', 'a', 'b']).join(), ops.numbers(4).join(),
    ops.u(['z', 'z']).join(), lifted.length, kept([5, 5]).join(), inner('s')].join('|');
}
`, ['demo']));

test('a constant a hoisted function reads before it is declared stays refused', t => rejects(t, [
  ['called early', `function uniq<T>(items: T[]): T[] { return [...new Set(items)]; }
const first = early();
const u = uniq;
function early(): string { return u([1, 1]).join(); }
export function f(): string { return first + early(); }`, /Cannot access 'u' before initialization/u],
]));
