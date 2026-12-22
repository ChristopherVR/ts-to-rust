import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// `String()`, templates and `+` of a union with an array, class or Date member convert the member
// held: an array joins, an object calls its `toString`, a Date prints its local time.
const TEXTS = `
function f(x: string | string[]): string { return \`v=\${x}|\` + String(x) + x; }
function n(x: number | number[] | undefined): string { return \`\${x}\`; }
class P { constructor(public n: number) {} toString() { return 'P' + this.n; } }
class Q { constructor(public n: number) {} }
function g(x: P | string): string { return \`v=\${x}|\` + String(x) + x; }
function q(x: Q | number): string { return String(x); }
function d(x: Date | string): string { return \`v=\${x}|\`; }
export function a(): string { return f('s') + f(['a', 'b']) + f([]); }
export function b(): string { return n(1) + n([2, 3]) + n(undefined); }
export function c(): string { return g(new P(1)) + g('q') + q(new Q(1)) + q(5); }
export function e(): string { return d('s') + d(new Date(0)); }
`;

// A class without a conversion of its own is `[object Object]`.
const PLAIN = `
class E { t = 1; }
type N = E | string;
function g(n: N): string { return String(n); }
export function a(): string { return g(new E()) + g('s'); }
`;

test('a union holding an object of a class without toString converts to strings', t => compareStrings(t, PLAIN, ['a']));
test('unions with arrays, objects and Dates convert to strings', t => compareStrings(t, TEXTS, ['a', 'b', 'c', 'e']));
