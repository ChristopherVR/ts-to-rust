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
// A part of the locales at a time: Node.js holds some 150 KB for each format it made until it
// collects garbage, which the comparison does between the exports it calls. (One format serves
// all amounts for the same reason: one for each took 14 GB.)
function symbols(part: number): string {
  return ascii(LOCALES.filter((_, index) => index % 4 === part).map(locale => locale + ':' + digest(CODES.map(currency => {
    const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
    return AMOUNTS.map(amount => format.format(amount)).join(';') + (-98765.5).toLocaleString(locale, { style: 'currency', currency });
  }).join('|'))).join(' '));
}
export function symbols0(): string { return symbols(0); }
export function symbols1(): string { return symbols(1); }
export function symbols2(): string { return symbols(2); }
export function symbols3(): string { return symbols(3); }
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
`, ['symbols0', 'symbols1', 'symbols2', 'symbols3', 'narrow', 'samples']);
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

// Options given to functions of the program: src/intl-option-sets.mjs.
test('options given to a function format as the options of each call', async t => {
  await compareStrings(t, ASCII + `
type Width = 'long' | 'short';
const cache = new Map<string, Intl.DateTimeFormat>();
const WEEK: Intl.DateTimeFormatOptions = { weekday: 'short', timeZone: 'UTC' };
function formatterFor(locale: string, utc: boolean, options: Intl.DateTimeFormatOptions) {
  const key = \`\${locale}|\${utc}|\${options.month ?? ''}|\${options.weekday ?? ''}|\${options.day ?? ''}|\${options.hour12 ?? '-'}\`;
  let found = cache.get(key);
  if (found) return found;
  const all = utc ? { ...options, timeZone: 'UTC' } : options;
  found = new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', all);
  cache.set(key, found);
  return found;
}
function name(date: Date, locale: string, options: Intl.DateTimeFormatOptions, part?: 'month'): string {
  const formatter = formatterFor(locale, true, options);
  return part ? formatter.formatToParts(date).find(item => item.type === part)?.value ?? '' : formatter.format(date);
}
const money = (n: number, options: Intl.NumberFormatOptions = { maximumFractionDigits: 1 }): string => n.toLocaleString('en-US', options) + '/' + options.maximumFractionDigits;
const plain = (n: number, options?: Intl.NumberFormatOptions): string => n.toLocaleString('en-US', { ...options, minimumFractionDigits: 2 }) + options?.style;
function twice(n: number, options: Intl.NumberFormatOptions): string { return money(n, options) + plain(n, options) + plain(n, (options)); }
export function main(): string {
  const date = new Date(Date.UTC(2024, 2, 5, 14, 7, 9));
  const label = (options: Intl.DateTimeFormatOptions) => name(date, 'de', options);
  const month = (width: Width) => name(date, 'en', { month: width, day: 'numeric' }, 'month') + label({ month: width });
  const hour12: boolean = date.getTime() > 0;
  const out = [month('long'), month('short'), label(WEEK), label({ ...WEEK, weekday: 'long' }), name(date, 'en', { hour: 'numeric', hour12 })];
  out.push(money(1.256), money(1.256, undefined), money(1.256, { style: 'percent' }), money(1.256, hour12 ? { maximumFractionDigits: 2 } : {}));
  out.push(plain(3), plain(3, undefined), plain(3, { style: 'percent' }), twice(0.5, { style: 'percent' }), String(cache.size));
  return ascii(out.join(';'));
}
`, ['main']);
});

test('options given to a function format in a locale known only at run time', async t => {
  await compareStrings(t, ASCII + `
function name(date: Date, locale: string, options: Intl.DateTimeFormatOptions): string {
  try { return new Intl.DateTimeFormat([locale, 'en-US'], options).format(date); } catch (error) { return (error as Error).name; }
}
export function main(): string {
  const date = new Date(Date.UTC(2024, 2, 5, 14, 7, 9));
  return ascii(['de', 'ja-JP', 'pl', 'xx', 'not a tag'].map(locale => name(date, locale, { month: 'long', timeZone: 'UTC' })
    + name(date, locale, { weekday: 'short', timeZone: 'UTC' })).join('|'));
}
`, ['main']);
});

test('options a function keeps, changes or takes from anywhere fail at conversion', async t => {
  const call = "\nexport function main(): string { return f({ month: 'long' }); }\n";
  await rejects(t, [
    ['changed', `function f(options: Intl.DateTimeFormatOptions): string { options.timeZone = 'UTC'; return new Date(0).toLocaleDateString('en-US', options); }` + call, /DateTimeFormatOptions/],
    ['replaced', `function f(options: Intl.DateTimeFormatOptions): string { options = {}; return new Date(0).toLocaleDateString('en-US', options); }` + call, /DateTimeFormatOptions/],
    ['kept', `const all: object[] = [];\nfunction f(options: Intl.DateTimeFormatOptions): string { all.push(options); return new Date(0).toLocaleDateString('en-US', options) + all.length; }` + call, /DateTimeFormatOptions/],
    ['compared', `function f(options: Intl.DateTimeFormatOptions, other = options): string { return String(options === other); }` + call, /DateTimeFormatOptions/],
    ['of a caller outside', `export function f(options: Intl.DateTimeFormatOptions): string { return new Date(0).toLocaleDateString('en-US', options); }` + call, /DateTimeFormatOptions/],
    ['of any text', `function f(options: Intl.DateTimeFormatOptions): string { return new Date(0).toLocaleDateString('en-US', options); }\nexport function main(calendar: string): string { return f({ calendar }); }`, /DateTimeFormatOptions/],
    ['of a function held elsewhere', `function f(options: Intl.DateTimeFormatOptions): string { return new Date(0).toLocaleDateString('en-US', options); }\nexport function main(): string { return [{ month: 'long' } as const].map(f).join(); }`, /DateTimeFormatOptions/],
    ['perhaps undefined for a default', `function g(options: Intl.NumberFormatOptions = { style: 'percent' }): string { return (1).toLocaleString('en-US', options); }
function f(options?: Intl.NumberFormatOptions): string { return g(options); }\nexport function main(): string { return f() + f({ style: 'decimal' }); }`, /NumberFormatOptions/],
    ['of a module constant not made yet', `const first = f();\nconst OPTIONS: Intl.DateTimeFormatOptions = { month: 'long' };\nfunction g(options: Intl.DateTimeFormatOptions): string { return new Date(0).toLocaleDateString('en-US', options); }
function f(): string { return g(OPTIONS); }\nexport function main(): string { return first; }`, /./],
  ]);
});
