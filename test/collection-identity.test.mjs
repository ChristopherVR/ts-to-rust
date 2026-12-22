import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Arrays, dictionaries, Maps and Sets compare by identity: a program that compares them holds
// that kind in shared handles, also where a union holds the array.

const COLLECTIONS = `
class Store { items: string[] = []; snapshot(): string[] { return this.items; } add(x: string) { this.items.push(x); } }
function same(a: string[], b: string[]): boolean { return a === b; }
function opt(a: number[] | undefined, b: number[]): boolean { return a !== b; }
export function a(): string {
  const arr = ['a'];
  const other = ['a'];
  const alias = arr;
  return \`\${same(arr, arr)}\${same(arr, other)}\${arr === alias}\${arr === other}\`;
}
export function b(): string {
  const s = new Store();
  const before = s.snapshot();
  s.add('x');
  return \`\${before === s.snapshot()}\${before === s.items}\${before.length}\`;
}
export function c(): string {
  const n = [1, 2];
  return \`\${opt(undefined, n)}\${opt(n, n)}\${opt([1, 2], n)}\`;
}
export function d(): string {
  const m = new Map<string, number>();
  const o = m;
  const s = new Set<number>([1]);
  const r: Record<string, number> = { a: 1 };
  const r2 = r;
  return \`\${m === o}\${m === new Map<string, number>()}\${s === new Set<number>([1])}\${s !== s}\${r === r2}\`;
}
`;

const IN_UNIONS = `
type U = string | string[];
function eq(a: U, b: U): boolean { return a === b; }
function ne(a: U | undefined, b: U): boolean { return a !== b; }
function isArr(v: U, arr: string[]): string { return \`\${v === arr}\${arr !== v}\`; }
export function a(): string {
  const arr = ['a'];
  const other = ['a'];
  return \`\${eq(arr, arr)}\${eq(arr, other)}\${eq(arr, 'a')}\${eq('a', 'a')}\${ne(undefined, arr)}\${ne(arr, arr)}\${isArr(arr, arr)}\${isArr('x', arr)}\`;
}
`;

test('collections compare by identity', t => compareStrings(t, COLLECTIONS, ['a', 'b', 'c', 'd']));
test('arrays in unions compare by identity', t => compareStrings(t, IN_UNIONS, ['a']));
