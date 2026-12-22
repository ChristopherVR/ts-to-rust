// Intl options chosen when the program runs (docs/language/numbers.md#options-known-only-at-run-time):
// digit options of any number, compared with Node, with their RangeErrors.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const ASCII = `/// <reference lib="es2023.intl" />
function ascii(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code < 0x7f && code >= 0x20 ? text.charAt(i) : '\\\\u' + code.toString(16).padStart(4, '0');
  }
  return out;
}
const VALUES = [0, -0, 1, -1.5, 2.5, 0.005, 1.005, 1234.5678, -98765.4321, 999999.5, 1e21, 5e-7, NaN, Infinity, 0.000123456];
`;

test('digit options of any number format as in Node.js', async t => {
  await compareStrings(t, ASCII + `
const DIGITS = [0, 1, 2, 3, 5, 10, 20, 100, 1.9, 101, -1, NaN];
function shown(format: () => string): string {
  try {
    return format();
  } catch (error) {
    return (error as RangeError).name + ': ' + (error as RangeError).message;
  }
}
export function fraction(): string {
  return ascii(DIGITS.map(digits => [
    shown(() => VALUES.map(n => n.toLocaleString('en', { minimumFractionDigits: digits })).join(';')),
    shown(() => VALUES.map(n => n.toLocaleString('de-DE', { maximumFractionDigits: digits })).join(';')),
    shown(() => VALUES.map(n => n.toLocaleString('en', { style: 'currency', currency: 'USD', maximumFractionDigits: digits })).join(';')),
    shown(() => VALUES.map(n => n.toLocaleString('en-IN', { style: 'percent', minimumFractionDigits: digits, maximumFractionDigits: 4 })).join(';')),
    shown(() => VALUES.map(n => n.toLocaleString('ja', { style: 'currency', currency: 'JPY', minimumFractionDigits: digits })).join(';')),
  ].join('|')).join('\\n'));
}
export function significant(): string {
  return ascii(DIGITS.map(digits => [
    shown(() => VALUES.map(n => n.toLocaleString('en', { minimumSignificantDigits: digits })).join(';')),
    shown(() => VALUES.map(n => n.toLocaleString('fr', { maximumSignificantDigits: digits })).join(';')),
    shown(() => VALUES.map(n => n.toLocaleString('en', { notation: 'compact', maximumFractionDigits: digits })).join(';')),
    shown(() => VALUES.map(n => n.toLocaleString('en', { maximumSignificantDigits: digits, maximumFractionDigits: 2, roundingPriority: 'morePrecision' })).join(';')),
    shown(() => VALUES.map(n => n.toLocaleString('en', { minimumIntegerDigits: digits })).join(';')),
  ].join('|')).join('\\n'));
}
function fixed(value: number, places: number, locale?: string): string {
  const format = new Intl.NumberFormat(locale, { minimumFractionDigits: places, maximumFractionDigits: places });
  return format.format(value) + ' ' + format.formatToParts(value).map(part => part.type).join(',');
}
interface Choice {
  low?: number;
  high?: number;
}
export function held(): string {
  const choices: Choice[] = [{}, { low: 2 }, { high: 0 }, { low: 1, high: 3 }, { low: 3, high: 1 }];
  return ascii(VALUES.map(n => fixed(n, 3) + ';' + fixed(n, 0, 'es') + ';' + choices.map(choice =>
    shown(() => n.toLocaleString('en', { minimumFractionDigits: choice.low, maximumFractionDigits: choice.high }))).join(';')).join('|'));
}
`, ['fraction', 'significant', 'held']);
});

test('digit options that cannot be applied at run time fail at conversion', async t => {
  await rejects(t, [
    ['rounding increment', '/// <reference lib="es2023.intl" />\nexport function f(x: number, d: number): string { return x.toLocaleString("en", { maximumFractionDigits: d, roundingIncrement: 5 }); }',
      /roundingIncrement needs literal digit options/],
  ]);
});

test('currency codes known only at run time format as in Node.js', async t => {
  await compareStrings(t, ASCII + `
const CODES: string[] = ['USD', 'eur', 'JPY', 'GbP', 'CHF', 'INR', 'BHD', 'CLF', 'XXX', 'XAU', 'DEM', 'ITL', 'VND', 'ABC', 'xqq', 'ZZZ', 'UYW', 'MRU'];
const BAD: string[] = ['', 'US', 'USDD', 'U1D', '\\u00e9\\u20aca', '\\ud83d\\ude00', 'a\\ud800b'];
function money(code: string, value: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(value);
}
function shown(format: () => string): string {
  try {
    return format();
  } catch (error) {
    return (error as RangeError).name + ': ' + (error as RangeError).message;
  }
}
export function symbols(): string {
  return ascii([...CODES, ...BAD].map(code => shown(() => VALUES.map(value => money(code, value)).join(';'))).join('|'));
}
export function displays(): string {
  const locale: 'de' | 'ja-JP' = CODES.length > 3 ? 'de' : 'ja-JP';
  return ascii(CODES.map(code => [
    (1234.5).toLocaleString(locale, { style: 'currency', currency: code, currencyDisplay: 'name' }),
    (-1).toLocaleString('fr-CH', { style: 'currency', currency: code, currencyDisplay: 'code' }),
    (2.5).toLocaleString('en-IN', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol', currencySign: 'accounting' }),
    (1e7).toLocaleString('en', { style: 'currency', currency: code, notation: 'compact' }),
    new Intl.NumberFormat('es', { style: 'currency', currency: code }).formatToParts(-1234.5).map(part => part.type + '=' + part.value).join(','),
  ].join(';')).join('|'));
}
`, ['symbols', 'displays']);
});

test('currency codes known only at run time need a literal locale', async t => {
  await rejects(t, [
    ['default locale', 'export function f(x: number, c: string): string { return x.toLocaleString(undefined, { style: "currency", currency: c }); }',
      /needs a literal locale/],
  ]);
});
