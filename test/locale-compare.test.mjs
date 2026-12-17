// String.prototype.localeCompare without locales or options (ICU root collation) on ASCII
// strings compared with Node, including random cross-checks. With locales or options it is
// Intl.Collator's compare (test/intl-icu.test.mjs).
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function fixed(): string {
  const words = ['banana', 'Apple', 'apple', 'APPLE', 'a-b', 'ab', 'a b', 'a_b', 'a.b', 'a1', 'a10', 'a2', '',
    'Zebra', 'zebra', '_x', '-x', ' x', '\\tx', 'x\\u0001', 'x', 'résumé'.slice(0, 1), '#', '$', '~', '9', 'a\\'b', 'a"b',
    'co-op', 'coop', 'Co-op', 'b', 'B', 'aB', 'Ab', 'AB'];
  const sorted = words.slice().sort((a, b) => a.localeCompare(b));
  const out: string[] = [sorted.join('|').split('\\u0001').join('^A')];
  for (let i = 0; i < words.length; i++) {
    for (let j = 0; j < words.length; j++) out.push(String(words[i]!.localeCompare(words[j]!)));
  }
  return out.join(',');
}

export function random(): string {
  let seed = 7;
  const next = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed;
  };
  const pool = ' \\t\\u0001-_.,aAbBzZ09:/\\\\"\\'\\u007f';
  const word = (): string => {
    let text = '';
    const length = next() % 6;
    for (let i = 0; i < length; i++) {
      text += next() % 2 === 0 ? pool.charAt(next() % pool.length) : String.fromCharCode(next() % 128);
    }
    return text;
  };
  const out: string[] = [];
  for (let i = 0; i < 4000; i++) out.push(String(word().localeCompare(word())));
  return out.join('');
}
`;

test('localeCompare on ASCII strings matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['fixed', 'random']);
});
