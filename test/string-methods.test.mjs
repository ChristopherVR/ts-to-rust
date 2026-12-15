import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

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

test('locale-dependent case mapping fails at conversion', t => {
  rejects(t, [
    ['Turkish', 'export function f(s: string): string { return s.toLocaleUpperCase("tr"); }', /language-sensitive/u],
    ['Greek uppercase', 'export function f(s: string): string { return s.toLocaleUpperCase("el"); }', /language-sensitive/u],
    ['a computed locale', 'export function f(s: string, l: string): string { return s.toLocaleLowerCase(l); }', /string literal locale/u],
  ]);
});
