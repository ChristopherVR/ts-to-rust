import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// `||`, `&&` and `??` whose operands have different kinds give a union value.
const PRIMITIVES = `
let calls = 0;
const next = (v: number) => { calls++; return v; };
function or(count: number): string { return String(count || 'none') + typeof (count || 'none'); }
function or2(s: string, n: number): string { const x = s || n; return typeof x === 'number' ? 'n' + x : 's' + x; }
function and(s: string, n: number): string { return \`\${s && n}|\${n && s}\`; }
function andb(b: boolean, n: number): string { return String(b && n); }
function nq(n: number | undefined): string { return \`\${n ?? 'unset'}\`; }
function nb(n: number, b: boolean): string { return String(n || b); }
function called(v: number): string { const x = next(v) || 'zero'; return \`\${x}:\${calls}\`; }
function calledAnd(v: number): string { const x = next(v) && 'yes'; return \`\${x}:\${calls}\`; }
function calledNq(v: number): string { const get = (): number | undefined => (calls++, v > 0 ? v : undefined); return \`\${get() ?? 'u'}:\${calls}\`; }
function chain(a: number, b: string, c: boolean): string { return String(a || b || c); }
function opt(s: string | undefined): string { return String(s || 0); }
function optAnd(n: number | undefined): string { return String(n && 'has'); }
function len(items: string[]): string { return \`\${items.length || 'no'} items\`; }
function nul(s: string): string { const v = s || null; return String(v); }
function und(n: number): string { const v = n || undefined; return String(v); }
export function a(): string {
  return [or(0), or(3), or2('', 0), or2('a', 1), and('', 2), and('q', 0), andb(true, 5), andb(false, 5),
    nq(undefined), nq(0), nb(0, true), nb(0, false), nb(NaN, false), nb(-0, true), called(0), called(2), calledAnd(0),
    calledAnd(1), calledNq(0), calledNq(4), chain(0, '', false), chain(0, 'b', true), chain(1, 'b', true),
    opt(undefined), opt(''), opt('z'), optAnd(undefined), optAnd(0), optAnd(NaN), optAnd(3), len([]), len(['a']),
    nul(''), nul('k'), und(0), und(7)].join(';');
}
`;

const OBJECTS = `
class P { constructor(public n: number) {} }
type R = { x: number };
function obj(p: P | undefined): string { const v = p || 'none'; return typeof v === 'string' ? v : 'P' + v.n; }
function obj2(p: P | undefined): string { const v = p ?? 'none'; if (typeof v !== 'string') v.n++; return typeof v === 'string' ? v : 'P' + v.n + p?.n; }
function arr(xs: string[] | undefined): string { const v = xs || 'none'; return typeof v === 'string' ? v : 'A' + v.length; }
function rec(r: R | undefined): string { const v = r ?? 0; return typeof v === 'number' ? 'n' : 'r' + v.x; }
function guard(p: P | undefined, s: string): string { const v = p && s; return String(v); }
function num(s: string): string { const v: number | string = Number(s) || s; return typeof v + v; }
export function a(): string { return [obj(undefined), obj(new P(1)), obj2(new P(2)), guard(undefined, 'q'), guard(new P(1), 'q'), num('0'), num('12'), num('x')].join(); }
export function b(): string { return arr(undefined) + arr(['q']); }
export function c(): string { return rec(undefined) + rec({ x: 1 }); }
`;

const LENGTH_OR_ARRAY = `
function arr(xs: string[]): string { const v = xs.length && xs; return typeof v === 'number' ? 'n' + v : 'A' + v.length; }
export function a(): string { return arr([]) + arr(['q']); }
`;

// Arrays, byte views and objects are truthy, whether read or made by a call.
const CONDITIONS = `
function mk(): string[] { return []; }
function f(xs: string[], b: Uint8Array): string { let s = ''; if (xs) s += 'a'; if (!xs) s += 'b'; if (b) s += 'c'; s += xs ? 'd' : 'e'; s += b && b.length ? 'f' : 'g'; if (mk()) s += 'h'; return s + String(Boolean(xs)) + String(!!b); }
export function a(): string { return f([], new Uint8Array()); }
`;

test('mixed-kind logical operators of primitives match Node', t => compareStrings(t, PRIMITIVES, ['a']));
test('mixed-kind logical operators of objects match Node', t => compareStrings(t, OBJECTS, ['a', 'b', 'c']));
test('a length or the array itself matches Node', t => compareStrings(t, LENGTH_OR_ARRAY, ['a']));
test('objects are truthy as conditions', t => compareStrings(t, CONDITIONS, ['a']));

// A byte array is an object: truthy, also when empty.
const BYTES = `
function f(b: Uint8Array): number { while (b) { break; } return b.length; }
function g(b: Uint8Array): string { let n = 0; while (b && n < 2) n++; return \`\${n}\${!b}\${b ? 'y' : 'n'}\`; }
export function a(): string { const b = new Uint8Array(0); return \`\${f(b)}\${g(b)}\${g(new Uint8Array(3))}\`; }
`;

test('byte arrays are truthy conditions', t => compareStrings(t, BYTES, ['a']));
