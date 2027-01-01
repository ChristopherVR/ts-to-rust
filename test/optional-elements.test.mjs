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

const ASSERTED = `
interface P { text: string }
interface Three { base: P | null; mine?: P | null; theirs: P | undefined; n: number | null }
function pick(list: (P | null)[]): Three { const [base, mine, theirs] = list; const last = list[3];
  return { base: base!, mine: mine!, theirs: last === null ? undefined : last!, n: theirs ? 1 : null }; }
function first(x: P | null): P | null { return x!; }
function or(x: P | null | undefined, y: P | null): string { const z = first(x!) ?? y; return z === null ? 'null' : z.text; }
function opt(x?: number): string { return x === undefined ? 'none' : String(x); }
function pass(x: number | undefined): string { return opt(x!) + opt((x)!); }
function many(x: P | null, y: P | null): number { const all: (P | null)[] = [x!, y!]; return all.filter(p => p === null).length; }
function caught(x: string | null): string | null { try { return x!; } catch { return 'caught'; } }
const arrow = (x: number | null): number | null => x!;
function dflt(x: number = 4): number { return x; }
function defaulted(x: number | undefined): number { return dflt(x!); }
export function main(): string {
  return [JSON.stringify(pick([{ text: 'a' }, null])), JSON.stringify(pick([null, { text: 'b' }, { text: 'c' }, null])), or(null, { text: 'q' }), or({ text: 'r' }, null), or(null, null),
    pass(undefined), pass(2), many(null, { text: 't' }), String(caught(null)), caught('k'), String(arrow(null)), arrow(3), defaulted(undefined), defaulted(1)].join('|');
}
`;

test('an asserted value keeps null and undefined where its place takes them', async t => {
  await compareStrings(t, ASSERTED, ['main']);
  await compareStrings(t, ASSERTED, ['main'], {}, false, { exactOptionalPropertyTypes: true });
});
