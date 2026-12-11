import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function points(): string {
  const text = 'a\\u00e9\\ud83d\\ude00z\\ud800x\\udc00';
  const out: string[] = [];
  for (let i = -1; i <= text.length + 1; i++) out.push(String(text.codePointAt(i)));
  out.push(String(text.codePointAt(NaN)), String(text.codePointAt(2.9)), String(text.codePointAt(Infinity)));
  const first = text.codePointAt(2)!;
  out.push(first.toString(16), String(String.fromCodePoint(first) === '\\ud83d\\ude00'));
  for (const char of text) out.push(String(char.codePointAt(0)!));
  return out.join(' ');
}
`;

test('String.prototype.codePointAt matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['points']);
});
