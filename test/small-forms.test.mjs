import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// `cond && { ... }` where a `false | R` with nullable fields is expected.
const AND_LITERALS = `
interface R { a: number; b: string | null }
function f(c: boolean): false | R { return c && { a: 1, b: null }; }
function g(c: boolean): false | { a: number; b: number | null } { return c && { a: 1, b: null }; }
function show(value: false | R): string { return value ? value.a + ':' + value.b : String(value); }
export function returned(): string {
  const y = g(true);
  return show(f(true)) + show(f(false)) + (y ? y.a + ':' + y.b : String(y));
}
export function mapped(): string {
  const items = [true, false].map(v => v && { a: 2, b: null });
  return items.map(x => x ? x.a + String(x.b) : 'f').join();
}
`;

test('boolean && object literal results take the expected field types', t => compareStrings(t, AND_LITERALS, ['returned', 'mapped']));
