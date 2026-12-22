// Intl options chosen when the program runs (docs/language/numbers.md#options-known-only-at-run-time):
// digit options of any number, compared with Node, with their RangeErrors.
import { test } from 'node:test';
import { availableLocales } from '../src/intl-locales.mjs';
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

test('currency codes format in every locale known only at run time as Node.js formats them', async t => {
  const tags = JSON.stringify([...availableLocales('NumberFormat'), 'de-XX', 'ar-EG-u-nu-latn', 'en-u-nu-arab', 'fa-u-nu-latn', 'xx-YY', 'und']);
  await compareStrings(t, ASCII + `
function digest(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  return hash;
}
const LOCALES: string[] = ${tags};
const CODES: string[] = ['USD', 'eur', 'JPY', 'CHF', 'ATS', 'ADP', 'BHD', 'ILS', 'INR', 'CNY', 'BYB', 'VEF', 'XXX', 'XQQ', 'abc'];
const AMOUNTS = [-1234567.5, 1, 0, -0, 0.005, NaN, 1e21, 21];
export function symbols(): string {
  return ascii(LOCALES.map(locale => locale + ':' + digest(CODES.map(currency =>
    AMOUNTS.map(amount => amount.toLocaleString(locale, { style: 'currency', currency })).join(';')).join('|'))).join(' '));
}
export function narrow(): string {
  return ascii(LOCALES.map(locale => locale + ':' + digest(CODES.map(currency => {
    const format = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol',
      currencySign: 'accounting', signDisplay: 'always' });
    return format.format(-12.5) + format.format(3) + format.formatToParts(-1234.5).map(part => part.type + '=' + part.value).join(',');
  }).join('|'))).join(' '));
}
export function sample(locale: string, currency: string): string {
  return ascii((-1234567.5).toLocaleString(locale, { style: 'currency', currency }) + ' '
    + (5).toLocaleString(undefined, { style: 'currency', currency }));
}
export function samples(): string {
  return ['de-CH', 'ja', 'ar-EG'].map(locale => CODES.map(currency => sample(locale, currency)).join(';')).join('|');
}
`, ['symbols', 'narrow', 'samples']);
});

test('currency names and compact notation need a literal locale for a code known only at run time', async t => {
  await rejects(t, [
    ['names', 'export function f(x: number, c: string): string { return x.toLocaleString(undefined, { style: "currency", currency: c, currencyDisplay: "name" }); }',
      /need a literal currency code or a literal locale/],
    ['compact', 'export function f(x: number, c: string, l: string): string { return x.toLocaleString(l, { style: "currency", currency: c, notation: "compact" }); }',
      /need a literal currency code or a literal locale/],
  ]);
});

test('options held in a variable format as the options written in the call', async t => {
  await compareStrings(t, ASCII + `
const base: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', timeZone: 'UTC' };
const long: Intl.DateTimeFormatOptions = { ...base, month: 'long', weekday: 'short' };
const money: Intl.NumberFormatOptions = { style: 'currency', currency: 'EUR' };
const sorter: Intl.CollatorOptions = { sensitivity: 'base', numeric: true };
export function dates(): string {
  const local: Intl.DateTimeFormatOptions = { hour: 'numeric' };
  return ascii([new Date(0).toLocaleDateString('en-US', base), new Date(0).toLocaleDateString('en-US', long),
    new Date(0).toLocaleDateString('en-US', { ...base, ...local, day: 'numeric' }),
    new Intl.DateTimeFormat('de', long).format(new Date(0))].join('|'));
}
export function numbers(): string {
  return ascii((5).toLocaleString('de-DE', money) + '|' + new Intl.NumberFormat('en', money).format(1234.5));
}
export function sorted(): string {
  return ['b', 'a10', 'a2'].sort((x, y) => x.localeCompare(y, 'en', sorter)).join() + ' '
    + ['b', 'a10', 'a2'].sort(new Intl.Collator('en', sorter).compare).join();
}
`, ['dates', 'numbers', 'sorted']);
});

test('an options variable that changes or is read some other way fails at conversion', async t => {
  await rejects(t, [
    ['changed', `export function f(long: boolean): string {
  const options: Intl.DateTimeFormatOptions = { timeZone: 'UTC' };
  if (long) options.month = 'long';
  return new Date(0).toLocaleDateString('en-US', options);
}`, /DateTimeFormatOptions/],
  ]);
});
