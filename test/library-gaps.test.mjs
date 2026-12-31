import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Smaller library methods: Object.is, read-only callbacks over typed arrays, `fill` of a new
// typed array, locale case mapping, `Array.prototype.at` and string-pattern `replace`.
const SOURCE = `
class Table {
  items: Record<string, string> = {};
  put(key: string): void { this.items[key] = key; }
}
function submit(table: Table, key: string): void {
  if (key === 'a') return table.put(key);
  return table.put('other');
}
function keys(table: Table): string {
  let key: string | null = null;
  let all = '';
  for (key in table.items) all += key;
  return all + ':' + key;
}
export function writes(): string {
  const a = new Table();
  const b = new Table();
  const empty = keys(a);
  submit(a, 'a');
  submit(b, 'b');
  const key = 'both';
  a.items[key] = b.items[key] = 'saved';
  return [empty, keys(a), keys(b), a.items[key]!, b.items[key]!].join('|');
}
function useLocation(location: { line?: number }): string { return String(location.line); }
function locate(initial?: { line?: number }): string {
  let location: { line?: number } | undefined;
  function step(): void { location!.line = (location!.line ?? 0) + 1; }
  location = initial;
  if (location) {
    step();
    return useLocation(location);
  }
  return 'none';
}
export function locations(): string { return locate() + ':' + locate({ line: 3 }); }
function range(text: string, end?: number): string {
  return [text.substring(2, end), text.substr(-3, end), text.slice(undefined, end)].join('|');
}
export function ranges(): string {
  return [String(range('a😀bc').charCodeAt(0)), range('😀abc'), range('abcd', 0), range('abcd', NaN), range('abcdef', -1),
    range('abcdef', 3), 'abc'.substring(1, undefined)].join(',');
}
function parse(text: string, replace: (s: string) => string): string {
  function part(s: string): string { return s.replace('a', replace); }
  const again = (s: string): string => part(s);
  return again(text) + part(text);
}
export function borrowed(): string {
  const prefix = 'entity';
  function entity(s: string): string { return prefix + s; }
  return parse('ab', entity);
}
class Counter {
  n = 0;
  next(): number { return ++this.n; }
  text(): string { this.n *= 10; return String(this.n); }
}
function sameArray(a: number[], b: number[]): boolean { return Object.is(a, b); }
export function identity(): string {
  const a = [1];
  const b = [1];
  const counter = new Counter();
  const date = new Date(0);
  return [Object.is(1n, 1n), Object.is(1n, 1), Object.is(null, undefined), Object.is(null, null),
    Object.is(undefined, undefined), Object.is(counter.next(), counter.text()), counter.n === 10,
    Object.is(counter, counter), Object.is(counter, new Counter()), Object.is(date, new Date(0)),
    Object.is(date, date), sameArray(a, a), sameArray(a, b)].join(',');
}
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
  await compareStrings(t, SOURCE, ['writes', 'locations', 'ranges', 'borrowed', 'identity', 'same', 'typed', 'filled', 'locale', 'at', 'replaced']);
});

test('callbacks of typed arrays read and change the array they iterate', t => compareStrings(t, `
function same(b: Uint8Array): boolean { return b.every((x, i) => b[i] === x); }
function change(b: Uint8Array): string { const seen: number[] = []; const all = b.every((x, i) => { seen.push(x); if (i + 1 < b.length) b[i + 1] = x + 250; return x !== 7; }); return all + ':' + seen.join() + ':' + b.join(); }
function mapped(b: Int16Array): string { const m = b.map((x, i) => { b[b.length - 1 - i] = 9; return x * 2 + b[0]!; }); return m.join() + ';' + b.join(); }
function folded(b: Float64Array): number { return b.reduce((s, x, i) => { b[i] = 0; return s + x + b[0]!; }, 0.5); }
export function run(): string { const b = new Uint8Array([3, 1, 2]); const f = new Float64Array([1.5, 2, 3]); return [same(b), same(new Uint8Array()), change(b), mapped(new Int16Array([1, 2, 3, 4])), folded(f), f.join(), b.some((x, i) => b[i]! > x), b.findIndex((x, i) => { b[2] = 77; return x === 77; })].join('|'); }
`, ['run']));
