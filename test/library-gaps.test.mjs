import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Smaller library methods: Object.is, read-only callbacks over typed arrays, `fill` of a new
// typed array, locale case mapping, `Array.prototype.at` and string-pattern `replace`.
const SOURCE = `
export function same(): string {
  const values = [0, -0, NaN, 1, Infinity];
  const out: string[] = [];
  for (const a of values) for (const b of values) out.push(Object.is(a, b) ? '1' : '0');
  return out.join('') + ':' + Object.is('a', 'a') + Object.is('a', 'b') + Object.is(true, false);
}
export function typed(): string {
  const bytes = new Uint8Array([0, 0, 3, 0, 250]);
  const words = new Int16Array([5, -2, 7]);
  const tail = bytes.subarray(3);
  let seen = 0;
  words.forEach((w, i) => { seen += w * (i + 1); });
  return [String(bytes.every(b => b === 0)), String(bytes.subarray(0, 2).every(b => b === 0)),
    String(bytes.some(b => b > 200)), String(tail.find(b => b > 0)), String(bytes.findIndex(b => b === 3)),
    String(words.reduce((sum, w) => sum + w, 0)), String(seen), String(words.every((w, i) => i < 3 && w !== 0))].join(',');
}
export function filled(): string {
  const a = new Int32Array(3).fill(-1);
  const b = new Uint8Array(2).fill(-1);
  const c = new Uint16Array(2).fill(1.9);
  const n = 4;
  const d = new Int8Array(n).fill(200);
  return [String(a[0]) + '|' + a[2], String(b[0]), String(c[1]), String(d[3]), String(d.length)].join(',');
}
export function locale(): string {
  const names = ['Root Entry', 'WORDdocument', 'Déjà Vu', 'straße'];
  return names.map(name => name.toLocaleLowerCase() + '/' + name.toLocaleUpperCase('en-US')).join(';')
    + ';' + 'TITLE'.toLocaleLowerCase('en') + ';' + 'istanbul'.toLocaleUpperCase('de-DE');
}
class Stack { items: number[] = [4, 5, 6]; top(): number | undefined { return this.items.at(-1); } }
export function at(): string {
  const xs = [10, 20, 30];
  const words = ['a', 'b'];
  return [xs.at(0), xs.at(-1), xs.at(-3), xs.at(-4), xs.at(3), xs.at(1.7), xs.at(-0.5), xs.at(NaN),
    words.at(-1), new Stack().top()].map(x => String(x)).join(',');
}
export function replaced(): string {
  const n = 1e21;
  return [String(n).replace('e', 'E'), 'a.b.c'.replace('.', '[$&]'), 'a.b.c'.replaceAll('.', '$$'),
    'abc'.replace('', '-'), 'abc'.replaceAll('', '-'), 'x-y'.replace('-', "$'$\`"), 'aaa'.replace('a', '$1'),
    'none'.replace('z', 'q')].join(' ');
}
`;

test('library gaps match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['same', 'typed', 'filled', 'locale', 'at', 'replaced']);
});

test('library gaps that cannot be exact fail closed', async t => {
  await rejects(t, [
    ['a Turkish locale', 'export function f(s: string): string { return s.toLocaleLowerCase("tr"); }', /"tr" locale is unsupported/u],
    ['a locale that is not a literal', 'export function f(s: string, l: string): string { return s.toLocaleLowerCase(l); }', /string literal locale/u],
    ['a typed callback using its array', 'export function f(b: Uint8Array): boolean { return b.every((x, i) => b[i] === x); }', /cannot use the array it iterates/u],
    ['Object.is of arrays', 'export function f(a: number[], b: number[]): boolean { return Object.is(a, b); }', /Object.is requires numbers, strings or booleans/u],
  ]);
});
