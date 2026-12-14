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
function make(n: number): Uint8Array { const out = new Uint8Array(n); out.fill(n); return out; }
export function chosen(): string {
  const out: string[] = [];
  for (const n of [0, 3]) {
    const prefix = n > 1 ? make(n) : new Uint8Array();
    const names: string[] = n > 1 ? ['x', 'y'] : [];
    prefix[0] = 9;
    names.push('z');
    out.push(Array.from(prefix).join('.') + '/' + names.join('.'));
  }
  return out.join(';');
}
export function main(): string {
  return Array.from(build(0)).join(',') + ';' + Array.from(build(3)).join(',');
}
`;

test('collections assigned again match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['main', 'chosen']);
});

test('a closure sees the latest array assigned to a captured variable', async t => {
  await compareStrings(t, `
export function read(): string {
  let a = [1];
  const g = (): number => a.length;
  const before = g();
  a = [2, 3];
  return before + '/' + g();
}
`, ['read']);
});

test('assigning a collection that something still refers to fails closed', async t => {
  await rejects(t, [
    ['an alias', 'export function f(): number { let a = [1]; const b = a; a = [2, 3]; return b.length; }', /alias/u],
    ['a view', 'export function f(): number { let a = new Uint8Array(4); const w = a.subarray(1); a = new Uint8Array(2); return w.length; }', /view of a typed array/u],
  ]);
});

// A conditional alias of an array the program then changes shares the array (see
// docs/language/sharing.md), so the change shows through the original.
const CONDITIONAL_ALIAS = `
function f(b: boolean): number { const a = [1]; const c = b ? a : [2]; c.push(3); return a.length; }
export function main(): string { return f(true) + ' ' + f(false); }
`;

test('a conditional alias of an array changes the array it names', async t => {
  await compareStrings(t, CONDITIONAL_ALIAS, ['main']);
});
