import { test } from "node:test";
import { compareStrings, rejects } from "./support/compare.mjs";

// Array includes (SameValueZero) / indexOf / lastIndexOf (===), Number(x) (StringToNumber) and
// String.fromCodePoint.
test("array searches, Number() and String.fromCodePoint match JavaScript", async t => {
  await compareStrings(t, "const KNOWN: readonly number[] = [0x0201, 0x00be, NaN, -0];\nconst WORDS = ['a', 'bb', 'a'];\nexport function main(): string {\n  const found = [0x0201, 7, NaN, 0, -0].map(n => `${KNOWN.includes(n)}:${KNOWN.indexOf(n)}:${[1, 2, 1].lastIndexOf(n % 3)}`);\n  const words = ['a', 'c', 'bb'].map(w => WORDS.includes(w) + '/' + WORDS.indexOf(w) + '/' + WORDS.lastIndexOf(w));\n  const flags = [true, false].includes(false);\n  const numbers = ['', '  12  ', '0x1F', '0X1f', '0o17', '0b101', '-0', '+1.5e3', '.5', '5.', 'Infinity', '-Infinity',\n    '+Infinity', 'infinity', '1_000', '0x', '-0x10', '1e', '1e+', ' \\n\\t42 ', '0x1fffffffffffff1', '0x20000000000001', '0x20000000000003', '0o' + '7'.repeat(30), '0b' + '1'.repeat(70),\n    '12abc', 'NaN', '1.7976931348623159e308', ' -3 '].map(s => String(Number(s)) + (1 / Number(s) < 0 ? '-' : '+'));\n  const points = String.fromCodePoint(65, 0x1f600, 0xe9, 0x1d11e) + String.fromCodePoint();\n  return found.join(',') + ' ' + words.join(',') + ' ' + flags + ' ' + numbers.join(',') + ' ' + points.length + points\n    + ' ' + Number(true) + Number(false) + Number(3.5);\n}\n", ["main"]);
});

test('String.fromCodePoint throws a catchable RangeError after evaluating every argument', async t => {
  await compareStrings(t, `
function point(n: number): string { return String.fromCodePoint(n); }
class Log {
  text = '';
  take(n: number): number { this.text += n + ','; return n; }
}
export function errors(): string {
  const log = new Log();
  for (const n of [-1, 1.5, 0x110000, Infinity, -Infinity, NaN, 1e25, -0, 0xd800, 0x10ffff]) {
    try { log.text += point(n).length; }
    catch (e) { log.text += String(e instanceof RangeError) + String(e); }
  }
  try { return String.fromCodePoint(log.take(-2), log.take(-3)); }
  catch (e) { return log.text + String(e); }
}
`, ['errors']);
});

test('array and typed array search start indices match Node', async t => {
  await compareStrings(t, `
class State {
  items: number[] = [1, 2, NaN, 1];
  log = '';
  next(n: number): number { this.log += n + ','; return n; }
  check(): string { return this.items.indexOf(this.next(1), this.next(-2)) + ':' + this.log; }
}
function backwards(start?: number): number { return [1, 1].lastIndexOf(1, start); }
export function search(): string {
  const state = new State();
  const words = ['a', 'b', 'a'];
  const bytes = new Uint8Array([3, 2, 3]);
  let result = state.check() + backwards() + backwards(1) + words.lastIndexOf('a', undefined);
  for (const start of [-Infinity, -5, -4, -3.8, -1, -0.5, 0, 1.9, 2, 3, 4, Infinity, NaN]) {
    result += ':' + words.indexOf('a', start) + words.lastIndexOf('a', start)
      + bytes.includes(3, start) + bytes.lastIndexOf(3, start) + bytes.indexOf(2, start)
      + state.items.includes(NaN, start) + state.items.lastIndexOf(NaN, start);
  }
  return result;
}
`, ['search']);
});

test('array length errors precede fill arguments and mapping callbacks', async t => {
  await compareStrings(t, `
class Log {
  count = 0;
  value(): number { this.count++; return this.count; }
}
function filled(n: number, log: Log): number[] { return new Array<number>(n).fill(log.value()); }
export function lengths(): string {
  const log = new Log();
  let out = '';
  for (const n of [-1, NaN, Infinity, -Infinity, 3.5, 4294967296, -0, 2]) {
    try { out += filled(n, log).join(','); } catch (e) { out += String(e); }
    try { out += Array.from({length: n}, (_, i) => i + log.value()).join(','); }
    catch (e) { out += String(e instanceof RangeError) + String(e); }
    out += ':' + log.count;
  }
  return out;
}
`, ['lengths']);
});

test("unsupported searches fail closed", async t => {
  await rejects(t, [
    ["a search of a union of record types", "interface A { kind: 'a' } interface B { kind: 'b' } export function f(xs: (A | B)[], x: A): boolean { return xs.includes(x); }", /searches arrays of numbers, strings, booleans, bigints, symbols, functions or objects/u],
  ]);
});
