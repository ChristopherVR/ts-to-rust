import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A string iterates its code points (`for...of`, spread, `Array.from`): a surrogate pair is one
// element and a lone surrogate another.
const SOURCE = `
function codes(text: string): string {
  const out: string[] = [];
  for (const char of text) out.push(char.length + ':' + char.charCodeAt(0).toString(16));
  return out.join(' ');
}

export function points(): string {
  const lone = String.fromCharCode(0xd800) + 'a' + String.fromCharCode(0xdc00) + String.fromCharCode(0xd83d, 0xde00);
  return [codes('héllo'), codes('a😀b'), codes(''), codes(lone), codes(String.fromCharCode(0xdbff))].join(' | ');
}

export function spreads(): string {
  const text = 'x😀y';
  const chars = [...text];
  const again = Array.from(text);
  let joined = '';
  for (let char of 'ab') {
    char += '!';
    joined += char;
  }
  return chars.length + ',' + again.length + ',' + chars.join('/') + ',' + again.join('') + ',' + joined;
}
`;

test('strings iterate by code point like JavaScript', async t => {
  await compareStrings(t, SOURCE, ['points', 'spreads']);
});
