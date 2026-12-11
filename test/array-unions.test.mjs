import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A union of primitives and one array type (`string | readonly string[]`) is an enum told
// apart by `typeof` and `Array.isArray`, as JavaScript tells the values apart.
const SOURCE = `
type Path = string | readonly string[];
interface Finder { find: (path: Path) => number; label: string | number[] }

function parts(path: Path): string[] {
  return typeof path === 'string' ? path.split('/').filter(part => part !== '') : [...path];
}
function size(path: Path): number {
  if (Array.isArray(path)) return path.length;
  return typeof path === 'string' ? path.length * 10 : -1;
}
function twice(path: Path): number {
  return size(path) + size(path);
}
function borrowed(xs: readonly string[]): number {
  return twice(xs) + xs.length;
}
function many(flag: boolean): string | string[] {
  return flag ? 'one' : ['a', 'b'];
}
function make(): Finder {
  return { find: (path: Path): number => twice(path) + 1, label: [1, 2] };
}

export function paths(): string {
  const r = many(false);
  const s = Array.isArray(r) ? r.join('+') : r;
  return parts('a/b//c').join(',') + ';' + parts(['x', 'y']).join(',') + ';' + s + ';' + size(many(true));
}

export function narrowing(): string {
  const local = ['a', 'b', 'c'];
  const k = local.length;
  const n = twice(local) + k + borrowed(['q']) + twice('xyz');
  const f = make();
  const u: string | string[] = n > 3 ? 'big' : [];
  const v: string | string[] = n > 1000 ? 'big' : [];
  const label = f.label;
  return [String(n), String(f.find(['z'])), u === 'big' ? 'eq' : 'ne', v !== 'big' ? 'ne' : 'eq', typeof u, typeof v,
    typeof label === 'object' ? label.join('-') : String(label), u ? 'T' : 'F', v ? 'T' : 'F',
    String(Array.isArray(f.label)), String(Array.isArray(k))].join(',');
}

export function numbers(): string {
  const values: (number | number[])[] = [1, [2, 3], 4];
  let total = 0;
  for (const value of values) {
    if (typeof value === 'number') total += value;
    else total += value.reduce((a, b) => a + b, 0) * 100;
  }
  return String(total);
}
`;

test('unions of primitives and an array match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['paths', 'narrowing', 'numbers']);
});

test('array unions fail closed where the enum cannot reproduce JavaScript', async t => {
  await rejects(t, [
    ['string conversion', "export function f(x: string | string[]): string { return String(x); }", /converting a union with an array member to a string is unsupported/u],
    ['identity of two unions', "export function f(x: string | string[], y: string | string[]): boolean { return x === y; }", /unsupported operand types for ===/u],
  ]);
});

// An array wrapped in a union and used again is a copy where nothing changes it (src/aliases.mjs).
// Where the program changes it, its kind would be shared, which unions do not support yet.
test('arrays used after they are wrapped match JavaScript', async t => {
  await compareStrings(t, `function g(x: string | string[]): number { return typeof x === 'string' ? 1 : x.length; }
export function kept(): string { const xs = ['a']; return String(g(xs) + xs.length); }`, ['kept']);
  await rejects(t, [
    ['an array changed after it is wrapped', "function g(x: string | string[]): number { return typeof x === 'string' ? 1 : 2; }\nexport function f(): number { const xs = ['a']; const n = g(xs); xs.push('b'); return n + xs.length; }", /unsupported parameter type: string \| string\[\]/u],
  ]);
});
