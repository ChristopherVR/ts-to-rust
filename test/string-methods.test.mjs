import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// at, String.raw, normalize and toLocale*Case with a locale-independent mapping.
const BT = '`';
const RAW = [
  'export function raw(): string {',
  '  const n = 3;',
  `  return String.raw${BT}a\\n\${n}\\u{41}${BT} + String.raw${BT}x\\${BT}${BT} + String.raw${BT}\${n}\${'q'}\${n / 2}${BT}`,
  `    + String.raw${BT}\r\ny\\\r\nz\${true}\\\\${BT};`,
  '}',
].join('\n');
const SOURCE = String.raw`
function codes(s: string): string {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i).toString(16));
  return out.join(' ');
}

export function at(): string {
  const s = 'a😀b';
  const parts = [s.at(0), s.at(-1), s.at(1), s.at(9), s.at(-9), s.at(1.7), s.at(-0.5), s.at(NaN), s.at(-4), ''.at(0)];
  return parts.map(part => part === undefined ? 'u' : codes(part)).join(',');
}

${RAW}

const SAMPLE = 'ÅÅ ȩ́ ẛ̣ ﬁ ① 각 가 ﷺ ො x̴ͅ Ḉ̀';

export function normalize(): string {
  const forms = ['NFC', 'NFD', 'NFKC', 'NFKD'];
  const dyn = forms.map(form => codes(SAMPLE.normalize(form)));
  const opt = (f?: string): string => codes(SAMPLE.normalize(f));
  let caught = '';
  for (const bad of ['NFX', '', 'nfc']) {
    try {
      caught += SAMPLE.normalize(bad) + ';';
    } catch (e) {
      caught += (e instanceof RangeError ? 'R:' : 'E:') + (e instanceof Error ? e.message : String(e)) + ';';
    }
  }
  return [SAMPLE.normalize(), SAMPLE.normalize('NFD'), SAMPLE.normalize('NFKC'), SAMPLE.normalize('NFKD'),
    SAMPLE.normalize(undefined), 'a\ud800́'.normalize('NFC'), ''.normalize('NFKD')].map(codes).join('\n')
    + '\n' + dyn.join('\n') + '\n' + opt() + '\n' + opt('NFD') + '\n' + caught;
}

export function localeCase(): string {
  return [codes('İSTANBUL ß Σ ΆΣ'.toLocaleLowerCase('en-US')), 'ß ﬃ ŉ ά'.toLocaleUpperCase(['de', 'tr']),
    'ABC'.toLocaleLowerCase('EN'), 'ı'.toLocaleUpperCase('fr')].join(',');
}
`;

const WELL_FORMED_SOURCE = String.raw`
function codes(s: string): string {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i).toString(16));
  return out.join(' ');
}

export function wellFormed(): string {
  const samples = ['', 'abc', 'a😀b', '\ud800', '\udfff', 'a\ud800b', 'a\udc00b', '\udc00\ud800', '\ud83d\ude00\ud83d'];
  return samples.map(s => String(s.isWellFormed()) + ':' + codes(s.toWellFormed())).join('|');
}
`;

test('at, String.raw, normalize and locale case mapping match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['at', 'raw', 'normalize', 'localeCase']);
});

test('isWellFormed and toWellFormed match JavaScript', async t => {
  const tsconfig = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true, target: 'ES2024', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });
  await compareStrings(t, WELL_FORMED_SOURCE, ['wellFormed'], { 'tsconfig.json': tsconfig });
});

// toLocale*Case with the rules of the locale's language (Turkish, Azerbaijani, Lithuanian and
// Greek), chosen at conversion, at run time or by the host's default locale.
const LOCALE_PIECES = ['i', 'I', 'j', 'J', 'į', 'Į', 'Ì', 'Í', 'Ĩ', 'İ', 'ı', '\u0307', '\u0301', '\u0300', '\u0323', '\u0308',
  '\u0344', '\u0342', '\u0345', '\u0313', 'a', 'A', 'α', 'ά', 'Α', 'η', 'ή', 'ἤ', 'ι', 'ί', 'ϊ', 'ΐ', 'υ', 'ύ', 'ῃ', 'ῇ', 'ᾴ', 'ο', 'ό',
  'ω', 'ώ', 'σ', 'ς', 'Σ', 'β', 'ρ', 'ῥ', ' ', '.', "'", '\u00ad', 'ß', 'ﬁ', '😀', '\ud800', '\u0f73', '\u1e2d'];
const LOCALE_SOURCE = String.raw`
function codes(s: string): string {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i).toString(16));
  return out.join(' ');
}
const PIECES = ${JSON.stringify(LOCALE_PIECES)};
let state = 5;
function random(n: number): number {
  state = (Math.imul(state, 1103515245) + 12345) | 0;
  return (state >>> 8) % n;
}
function text(): string {
  let out = '';
  const length = 1 + random(8);
  for (let i = 0; i < length; i++) out += PIECES[random(PIECES.length)] ?? '';
  return out;
}

export function fuzz(): string {
  const lines: string[] = [];
  for (let i = 0; i < 400; i++) {
    const s = text();
    lines.push([s.toLocaleUpperCase('tr'), s.toLocaleLowerCase('tr-TR'), s.toLocaleUpperCase('lt'), s.toLocaleLowerCase(['lt-LT', 'en']),
      s.toLocaleUpperCase('el'), s.toLocaleLowerCase('el'), s.toLocaleUpperCase('az'), s.toLocaleLowerCase('en-GB')].map(codes).join('|'));
  }
  return lines.join('\n');
}

export function byDefault(): string {
  const s = 'hi IJ İstanbul ǰ ß ά ΟΔΟΣ';
  return [s.toLocaleUpperCase(), s.toLocaleLowerCase(), s.toLocaleUpperCase(undefined), s.toLocaleLowerCase([])].map(codes).join('\n');
}

function upper(s: string, locale: string): string {
  try {
    return codes(s.toLocaleUpperCase(locale));
  } catch (error) {
    return error instanceof RangeError ? 'RangeError: ' + error.message : 'other';
  }
}
function lower(s: string, locales: string[]): string {
  try {
    return codes(s.toLocaleLowerCase(locales));
  } catch (error) {
    return error instanceof RangeError ? 'RangeError: ' + error.message : 'other';
  }
}
function optional(s: string, locale?: string): string {
  return s.toLocaleUpperCase(locale);
}

const TAGS = ['tr', 'TR', 'tr-TR', 'tur', 'aze', 'az-Latn-AZ', 'azj', 'lit', 'lt-u-ca-gregory', 'el', 'ell', 'gre-GR', 'en', 'de-CH',
  'und', 'zh-Hant-TW', 'sl-rozaj', 'en-u-ab-a1', 'en-u-ca-ca-a1', 'en-u-1a', 'x', '', 'en_US', 'é', 'en-é', 'en-x-é', 'abcd', 'root', 'en-',
  'en--US', 'en-a', 'en-a-bb', 'en-a-bb-a-cc', 'en-x-a', 'en-t-h0', 'en-t-en', 'en-t-h0-hybrid', 'sl-rozaj-rozaj', 'en-US-US', 'en-12',
  'en-123', 'x-private', 'i-klingon', 'art-lojban', 'en-u-attr-attr', 'tr-u-co-x', 'de-DE-1901', 'en-GB-oed', 'lt-x-a-b'];

export function runtime(): string {
  const lines = TAGS.map(tag => upper('iI\u0307ά ß', tag) + ' / ' + lower('IÌΣ', [tag]));
  lines.push(lower('I', ['tr', 'en']), lower('I', ['en', 'tr']), lower('I', ['en', 'x']), lower('I', []), upper('x', 'tr'));
  lines.push(codes(optional('i')), codes(optional('i', undefined)), codes(optional('i', 'tr')));
  return lines.join('\n');
}
`;

test('locale case mapping with Turkish, Lithuanian, Greek, runtime and default locales', async t => {
  await compareStrings(t, LOCALE_SOURCE, ['fuzz', 'byDefault', 'runtime']);
});

const METHOD_SOURCE = String.raw`
let order = '';
function note(value: string): string { order += value; return value; }

export function identity(): string {
  const s = 'a\ud800b';
  const same = [s.toString(), s.valueOf(), s.toLocaleString()].map(text => [text === s, text.length, text.charCodeAt(1)].join(' '));
  return [...same, String(), 'x'.toString()].join(',');
}

export function html(): string {
  order = '';
  const parts = [note('t').anchor(note('n"a"<>&')), 'x'.big(), 'x'.blink(), 'x'.bold(), 'x'.fixed(), 'x'.fontcolor('"red"'),
    'x'.fontsize(7), 'x'.italics(), 'x'.link('http://a?b="c"'), 'x'.small(), 'x'.strike(), 'x'.sub(), 'x'.sup()];
  return parts.join('') + order;
}

export function omitted(): string {
  const s = 'hello world';
  return [s.indexOf('o', undefined), s.lastIndexOf('o', undefined), s.includes('h', undefined), s.startsWith('h', undefined),
    s.endsWith('d', undefined), s.split('o', undefined).join('|'), s.padStart(14, undefined), s.padEnd(13, undefined)].join(',');
}
`;

test('identity, HTML and omitted-argument string methods match JavaScript', async t => {
  await compareStrings(t, METHOD_SOURCE, ['identity', 'html', 'omitted']);
});

// The case runtime is the only user of the text helpers here.
test('locale case mapping alone, with no locales or an invalid one', async t => {
  await compareStrings(t, "export function run(): string { return 'I'.toLocaleLowerCase([]); }", ['run']);
  await compareStrings(t, "export function run(): string { try { return 'I'.toLocaleLowerCase('x_'); } catch (e) { return (e as Error).message; } }", ['run']);
});
