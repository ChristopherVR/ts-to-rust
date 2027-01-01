// `const [a, b] = list` of arrays whose elements may be undefined or null, and `x!` given to a place
// that takes what `x` may be empty with.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const PATTERNS = `
interface P { text: string }
const show = (x: P | string | number | boolean | null | undefined): string => x === undefined ? 'undefined' : x === null ? 'null' : typeof x === 'object' ? x.text : typeof x + x;
function rows(list: (P | null)[]): string { const [a, b, c] = list; return [a, b, c].map(x => x === undefined ? 'undefined' : x === null ? 'null' : x.text).join('/'); }
function texts(list: readonly (string | undefined)[]): string { const [a, , b, c = 'dflt'] = list; return show(a) + show(b) + c; }
function numbers(list: (number | null)[]): string { const [a = 7, b = 8, c = 9] = list; return show(a) + show(b) + show(c); }
function all(list: (number | null | undefined)[]): string { let [a, b, c, d] = list; if (a) a = a + 1; d = null; return show(a) + show(b) + show(c) + show(d); }
function shared(list: (P | null)[]): string { const [a] = list; if (a) a.text += '!'; return rows(list); }
function count(): number { calls++; return calls; }
let calls = 0;
function lazy(list: (number | undefined)[]): string { const [a = count(), b = count()] = list; return show(a) + show(b) + calls; }
export function main(): string {
  return [rows([{ text: 'a' }, null]), rows([]), texts(['q', 'r', undefined]), texts([undefined]), numbers([null, 1]), all([1, null, undefined]), all([undefined, 2, 3, 4]), shared([{ text: 'z' }]), lazy([5]), lazy([undefined, 6])].join('|');
}
`;

test('destructured elements that may be undefined or null match Node.js', t => compareStrings(t, PATTERNS, ['main']));

test('a destructured element that may be missing needs a type that admits it', async t => {
  await rejects(t, [
    ['nested', 'interface P { text: string }\nexport function f(ps: (P | undefined)[]): string { const [{ text }] = ps as P[]; return text; }\n', /./u],
  ]);
});
