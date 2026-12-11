import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A `let` array, typed array, dictionary, Map or Set assigned again takes the new value whole.
const SOURCE = `
function build(n: number): Uint8Array {
  let container = new Uint8Array(0);
  let names: string[] = [];
  if (n > 0) {
    container = new Uint8Array(n);
    container[0] = 7;
    names = ['a'];
    names.push('b');
  }
  let total = 0;
  for (const b of container) total += b;
  container = new Uint8Array([total, names.length, container.length]);
  return container;
}
export function main(): string {
  return Array.from(build(0)).join(',') + ';' + Array.from(build(3)).join(',');
}
`;

test('collections assigned again match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['main']);
});

test('assigning a collection that something still refers to fails closed', async t => {
  await rejects(t, [
    ['an alias', 'export function f(): number { let a = [1]; const b = a; a = [2, 3]; return b.length; }', /alias/u],
    ['a closure', 'export function f(): number { let a = [1]; const g = (): number => a.length; a = [2, 3]; return g(); }', /closure/u],
    ['a view', 'export function f(): number { let a = new Uint8Array(4); const w = a.subarray(1); a = new Uint8Array(2); return w.length; }', /view of a typed array/u],
  ]);
});
