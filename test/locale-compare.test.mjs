// String.prototype.localeCompare without locales or options, and collators and segmenters
// without a locale (the default locale's, which has no rules of its own on the en-US test
// hosts), compared with Node, including random cross-checks. With locales it is Intl.Collator's
// compare (test/intl-icu.test.mjs).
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

const UNICODE_SOURCE = `
const PIECES = ['a', 'A', 'e', 'é', 'E', 'É', 'ë', 'o', 'ö', 'Ö', 'ø', 'z', 'ae', 'æ', 'ß', 'ss', 'ǅ', 'ﬁ', 'fi', 'i', 'İ', 'ı',
  'e\\u0301', '\\u0301', 'ñ', 'n', 'α', 'ά', 'Ω', 'а', 'я', 'ё', 'א', 'ا', 'क', 'ก', 'เ', '한', '中', 'あ', 'ア', 'ー', '１', '1', '2', '10', '٣',
  ' ', '\\u00a0', '-', '\\u2014', '_', '.', ',', "'", '\\u2019', '!', '?', '$', '€', '😀', '👍🏽', '\\u200d', '\\u00ad', '\\u0000'];
let state = 11;
function random(n: number): number {
  state = (Math.imul(state, 1103515245) + 12345) | 0;
  return (state >>> 8) % n;
}
function word(): string {
  let out = '';
  const length = random(5);
  for (let i = 0; i < length; i++) out += PIECES[random(PIECES.length)] ?? '';
  return out;
}

export function pairs(): string {
  const out: number[] = [];
  for (let i = 0; i < 6000; i++) {
    const a = word();
    out.push(a.localeCompare(random(3) === 0 ? a.toUpperCase() : word()));
  }
  return out.join('');
}

export function defaults(): string {
  const words = ['résumé', 'resume', 'Resume', 'résume', 'item 10', 'item 9', 'Zoë', 'zoe', 'Åse', 'Ase'];
  const collator = new Intl.Collator();
  const sorted = [
    words.slice().sort((a, b) => a.localeCompare(b)),
    words.slice().sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    words.slice().sort((a, b) => a.localeCompare(b, [], { numeric: true })),
    words.slice().sort(collator.compare),
    words.slice().sort(new Intl.Collator(undefined, { caseFirst: 'upper' }).compare),
  ];
  const segments = [...new Intl.Segmenter().segment('e\\u0301👩‍👩‍👦x!')].map(part => String(part.index)).join(' ');
  return sorted.map(list => list.join('<')).join(';') + ';' + segments;
}
`;

test('localeCompare, collators and segmenters without a locale match JavaScript', async t => {
  await compareStrings(t, UNICODE_SOURCE, ['pairs', 'defaults']);
});
