import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Unions of object types are one record holding every variant's fields, also when no literal
// property tells the variants apart. A field of another variant is missing, not \`undefined\`.

const KEYS = `
type S = { k: 'c'; radius: number } | { k: 'r'; w: number; h: number };
export function a(): string {
  const list: S[] = [{ k: 'c', radius: 1 }, { w: 2, h: 3, k: 'r' }];
  return list.map(s => Object.keys(s).join()).join(';');
}
export function b(): string {
  const list: S[] = [{ k: 'c', radius: 1 }, { k: 'r', w: 2, h: 3 }];
  return list.map(s => \`\${'w' in s}\${'radius' in s}\${Object.values(s).join()}\${Object.entries(s).map(e => e[0] + e[1]).join()}\${Object.hasOwn(s, 'h')}\`).join(';');
}
export function c(): string {
  const list: S[] = [{ k: 'c', radius: 1 }, { w: 2, h: 3, k: 'r' }];
  return list.map(s => s.k === 'c' ? Object.keys(s).join() : JSON.stringify(s)).join(';');
}
export function d(): string {
  const list: S[] = [{ k: 'c', radius: 1 }];
  
  const first = list[0]!; const copy = { ...first };
  return JSON.stringify(copy) + Object.keys(copy).join();
}
`;

const JSON_UNION = `
type S = { k: 'c'; radius: number } | { k: 'r'; w: number; h: number };
export function a(): string {
  const list: S[] = [{ k: 'c', radius: 1 }, { w: 2, h: 3, k: 'r' }];
  return JSON.stringify(list) + list.map(s => Object.keys(s).join()).join(';');
}
`;

const SHAPES = `
type Shape = { radius: number } | { w: number; h: number };
function area(s: Shape): number { return 'radius' in s ? 3 * s.radius * s.radius : s.w * s.h; }
function has(s: Shape): string { return \`\${'radius' in s}\${'w' in s}\${Object.keys(s)}\${JSON.stringify(s)}\`; }
export function a(): string {
  const list: Shape[] = [{ radius: 1 }, { w: 2, h: 3 }, { radius: 2, w: 1, h: 1 }];
  return list.map(area).join() + list.map(has).join(';');
}
`;

const RESULTS = `
type Result = { data: string[] } | { error: string };
function load(ok: boolean): Result { return ok ? { data: ['a'] } : { error: 'bad' }; }
function show(r: Result): string { if ('error' in r) return 'E:' + r.error; return 'D:' + r.data.join(); }
export function a(): string { return show(load(true)) + show(load(false)); }
`;

const OPTIONALS = `
type M = { id: number; name?: string } | { id: number; code: number };
function f(m: M): string { return \`\${m.id}\${'name' in m}\${'code' in m ? m.code : 'n'}\`; }
export function a(): string { return f({ id: 1 }) + f({ id: 2, name: 'n' }) + f({ id: 3, code: 4 }); }
`;

const NAMED = `
interface A { x: number } interface B { y: string }
function f(v: A | B): string { return 'x' in v ? 'x' + v.x : 'y' + v.y; }
export function a(): string { const a: A = { x: 1 }; const b = { y: 'q' }; return f(a) + f(b); }
`;

const NAMED_DISCRIMINATED = `
interface A { k: 'a'; x: number } interface B { k: 'b'; y: string }
function f(v: A | B): string { return v.k === 'a' ? 'x' + v.x : 'y' + v.y; }
export function a(): string { const a: A = { k: 'a', x: 1 }; return f(a); }
`;

const INTERFACES = `
interface A { x: number; z: string } interface B { y: string }
function f(v: A | B): string { return 'x' in v ? String(v.x) + v.z : v.y; }
export function a(): string { return f({ x: 1, z: 'q' }) + f({ y: 'b' }); }
`;

const ALIASES = `
interface A { x?: number; y?: string }
type B = { x: number } | { y: string };
function f(v: B): string { if ('x' in v) return String(v.x); return v.y; }
export function a(): string { return f({ x: 1 }) + f({ y: 'b' }); }
`;

const ONE_OR_MANY = `
type R = { x: number };
function f(v: R | R[]): string { return Array.isArray(v) ? v.map(r => r.x).join() : String(v.x); }
function g(v: R | R[] | string): string { if (typeof v === 'string') return v; return Array.isArray(v) ? 'L' + v.length : 'O' + v.x; }
function h(v: R | R[]): string { const all = Array.isArray(v) ? v.length : [v].length; return String(all); }
export function a(): string { return f({x:1}) + f([{x:2}, {x:3}]) + g('s') + g({x:4}) + g([{x:5}]); }
export function b(): string { const one: R = { x: 7 }; return h(one) + h([one, { x: 8 }]) + one.x; }
`;

test('enumerating a union record lists only the variant it holds', t => compareStrings(t, KEYS, ['a', 'b', 'c', 'd']));
test('JSON.stringify writes only the variant a union record holds', t => compareStrings(t, JSON_UNION, ['a']));
test("'in' tells variants without a literal apart", t => compareStrings(t, SHAPES, ['a']));
test('a result that is data or an error', t => compareStrings(t, RESULTS, ['a']));
test('variants sharing a field', t => compareStrings(t, OPTIONALS, ['a']));
test('a named variant passed as the union', t => compareStrings(t, NAMED, ['a']));
test('a named variant of a discriminated union passed as the union', t => compareStrings(t, NAMED_DISCRIMINATED, ['a']));
test('interfaces told apart by a property', t => compareStrings(t, INTERFACES, ['a']));
test('type aliases of variants', t => compareStrings(t, ALIASES, ['a']));
test('one object or many of them', t => compareStrings(t, ONE_OR_MANY, ['a', 'b']));
