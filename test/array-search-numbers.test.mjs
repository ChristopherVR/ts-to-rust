import { test } from "node:test";
import { compareStrings, rejects } from "./support/compare.mjs";

// Array includes (SameValueZero) / indexOf / lastIndexOf (===), Number(x) (StringToNumber) and
// String.fromCodePoint.
test("array searches, Number() and String.fromCodePoint match JavaScript", async t => {
  await compareStrings(t, "const KNOWN: readonly number[] = [0x0201, 0x00be, NaN, -0];\nconst WORDS = ['a', 'bb', 'a'];\nexport function main(): string {\n  const found = [0x0201, 7, NaN, 0, -0].map(n => `${KNOWN.includes(n)}:${KNOWN.indexOf(n)}:${[1, 2, 1].lastIndexOf(n % 3)}`);\n  const words = ['a', 'c', 'bb'].map(w => WORDS.includes(w) + '/' + WORDS.indexOf(w) + '/' + WORDS.lastIndexOf(w));\n  const flags = [true, false].includes(false);\n  const numbers = ['', '  12  ', '0x1F', '0X1f', '0o17', '0b101', '-0', '+1.5e3', '.5', '5.', 'Infinity', '-Infinity',\n    '+Infinity', 'infinity', '1_000', '0x', '-0x10', '1e', '1e+', ' \\n\\t42 ', '0x1fffffffffffff1', '0x20000000000001', '0x20000000000003', '0o' + '7'.repeat(30), '0b' + '1'.repeat(70),\n    '12abc', 'NaN', '1.7976931348623159e308', ' -3 '].map(s => String(Number(s)) + (1 / Number(s) < 0 ? '-' : '+'));\n  const points = String.fromCodePoint(65, 0x1f600, 0xe9, 0x1d11e) + String.fromCodePoint();\n  return found.join(',') + ' ' + words.join(',') + ' ' + flags + ' ' + numbers.join(',') + ' ' + points.length + points\n    + ' ' + Number(true) + Number(false) + Number(3.5);\n}\n", ["main"]);
});

test("unsupported searches and caught code point errors fail closed", async t => {
  await rejects(t, [
    ["a search of records", "export function f(): boolean { const xs = [{ a: 1 }]; return xs.includes({ a: 1 }); }", /searches arrays of numbers, strings or booleans/u],
    ["a search with a start index", "export function f(): boolean { return [1, 2].includes(1, 1); }", /unsupported call/u],
    ["fromCodePoint in a try block", "export function f(n: number): string { try { return String.fromCodePoint(n); } catch { return ''; } }", /fromCodePoint inside a try block/u],
  ]);
});
