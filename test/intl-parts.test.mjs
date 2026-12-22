// Intl formatters' formatToParts, formatRange and formatRangeToParts, formatters held as values,
// and whole resolvedOptions() records (src/intl.mjs and the date formats in src/transpile.mjs
// resolve each with the compiler's ICU), compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const ASCII = `/// <reference lib="es2023.intl" />
// Non-ASCII characters as \\u escapes, so both sides print them alike.
function ascii(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code < 0x7f ? text.charAt(i) : '\\\\u' + code.toString(16).padStart(4, '0');
  }
  return out;
}
const NUMBERS = [0, -0, 1, -1, 0.5, 1.005, -1234.5678, 1e21, 999999.5, 12345678.9, NaN, Infinity, -Infinity, 0.001, 1500, 2e6];
`;

test('Intl.NumberFormat formatToParts gives Node.js parts', async t => {
  await compareStrings(t, ASCII + `
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', currencySign: 'accounting' });

function show(parts: Intl.NumberFormatPart[]): string {
  return parts.map(p => p.type + '=' + p.value).join(',');
}

export function parts(): string {
  return ascii(NUMBERS.map(x => show(money.formatToParts(x))
    + ' ' + show(new Intl.NumberFormat('de-DE', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'always' }).formatToParts(x))
    + ' ' + show(new Intl.NumberFormat('en', { notation: 'compact' }).formatToParts(x))
    + ' ' + show(Intl.NumberFormat('ru', { style: 'unit', unit: 'kilometer', unitDisplay: 'long' }).formatToParts(x))
    + ' ' + show(new Intl.NumberFormat('ar-EG').formatToParts(x))
    + ' ' + show(new Intl.NumberFormat('en-IN').formatToParts(x))).join('|'));
}

export function chosen(): string {
  const out: string[] = [];
  for (const locale of ['en', 'fr', 'de-CH'] as const) {
    for (const style of ['decimal', 'percent'] as const) {
      out.push(show(new Intl.NumberFormat(locale, { style }).formatToParts(-12345.678)));
    }
  }
  return ascii(out.join('|'));
}
`, ['parts', 'chosen']);
});

test('Intl.DateTimeFormat formatToParts gives Node.js parts', async t => {
  await compareStrings(t, ASCII + `
const TIMES = [0, -1, 951782400000, 1709251199999, -62198755200000, 8.64e15, -8.64e15, 1719000000123];
const long = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeStyle: 'long', timeZone: 'UTC' });

function show(parts: Intl.DateTimeFormatPart[]): string {
  return parts.map(p => p.type + '=' + p.value).join(',');
}

export function parts(): string {
  return ascii(TIMES.map(t => show(long.formatToParts(t))
    + ' ' + show(new Intl.DateTimeFormat('en-US', { timeStyle: 'short', timeZone: '-05:00' }).formatToParts(new Date(t)))
    + ' ' + show(new Intl.DateTimeFormat('ja-JP-u-ca-japanese', { dateStyle: 'long', timeZone: 'UTC' }).formatToParts(t))
    + ' ' + show(new Intl.DateTimeFormat('de', { weekday: 'short', hour: 'numeric', minute: '2-digit', fractionalSecondDigits: 2, timeZone: '+05:30', timeZoneName: 'shortOffset' }).formatToParts(t))
    + ' ' + show(new Intl.DateTimeFormat('ar-EG', { timeZone: 'UTC' }).formatToParts(t))).join('|'));
}

export function invalid(): string {
  try {
    return show(long.formatToParts(NaN));
  } catch (error) {
    return String(error);
  }
}

export function chosen(): string {
  const out: string[] = [];
  for (const locale of ['en-GB', 'fr', 'ko'] as const) {
    for (const hour12 of [true, false]) {
      out.push(show(new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: 'numeric', hour12, timeZone: 'UTC' }).formatToParts(45296789)));
    }
  }
  return ascii(out.join('|'));
}
`, ['parts', 'invalid', 'chosen']);
});

test('resolvedOptions() as a whole is a record of Node.js values', async t => {
  await compareStrings(t, ASCII + `
const money = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const date = new Intl.DateTimeFormat('ja-JP-u-ca-japanese', { dateStyle: 'long', timeZone: 'UTC' });

export function number(): string {
  const options = money.resolvedOptions();
  return options.locale + ' ' + options.style + ' ' + (options.currency ?? '-') + ' ' + (options.minimumFractionDigits ?? -1) + ' ' + (options.maximumFractionDigits ?? -1)
    + ' ' + String(options.useGrouping) + ' ' + options.notation + ' ' + options.signDisplay + ' ' + options.numberingSystem;
}

export function dates(): string {
  const options = date.resolvedOptions();
  const plural = new Intl.PluralRules('cy', { type: 'ordinal' }).resolvedOptions();
  return options.locale + ' ' + options.calendar + ' ' + options.timeZone + ' ' + (options.dateStyle ?? '-') + ' ' + options.numberingSystem
    + ' ' + plural.locale + ' ' + plural.type + ' ' + plural.pluralCategories.join('/') + ' ' + plural.minimumIntegerDigits;
}
`, ['number', 'dates']);
});

test('Intl formatters are values', async t => {
  await compareStrings(t, ASCII + `
type Locale = 'en-US' | 'de-DE' | 'fr';

class Price {
  private readonly format: Intl.NumberFormat;
  constructor(locale: Locale, currency: 'USD' | 'EUR') {
    this.format = new Intl.NumberFormat(locale, { style: 'currency', currency });
  }
  label(amount: number): string {
    return this.format.format(amount);
  }
}

function formatter(compact: boolean): Intl.NumberFormat {
  return compact ? new Intl.NumberFormat('en', { notation: 'compact' }) : new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
}

function apply(format: Intl.NumberFormat, values: number[]): string {
  return values.map(x => format.format(x)).join(' ');
}

export function numbers(): string {
  const fmt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });
  const byLocale = new Map<string, Intl.NumberFormat>();
  for (const locale of ['en-US', 'de-DE', 'fr'] as const) byLocale.set(locale, new Intl.NumberFormat(locale));
  const out: string[] = [apply(fmt, NUMBERS), apply(formatter(true), NUMBERS), apply(formatter(false), NUMBERS)];
  for (const [locale, format] of byLocale) out.push(locale + ': ' + format.format(-1234567.891));
  out.push(new Price('de-DE', 'EUR').label(1234.5), new Price('en-US', 'USD').label(-0.5));
  out.push(fmt.formatToParts(-1234.5).map(p => p.type).join('/'));
  return ascii(out.join('|'));
}

export function plurals(): string {
  const rules = [new Intl.PluralRules('en'), new Intl.PluralRules('cy', { type: 'ordinal' })];
  return rules.map(r => [0, 1, 2, 3, 6, 11].map(n => r.select(n)).join(',')).join('|');
}

export function dates(): string {
  const formats: Intl.DateTimeFormat[] = [];
  for (const locale of ['en-US', 'ja-JP', 'de-DE'] as const) {
    formats.push(new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }));
  }
  const out = formats.map(f => f.format(1719000000123) + ' ' + f.formatToParts(0).map(p => p.value).join(''));
  try {
    out.push(formats[0]!.format(NaN));
  } catch (error) {
    out.push(String(error));
  }
  return ascii(out.join('|'));
}
`, ['numbers', 'plurals', 'dates']);
});

test('Intl.NumberFormat formatRange and formatRangeToParts give Node.js ranges', async t => {
  await compareStrings(t, ASCII + `
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });

function show(parts: Intl.NumberRangeFormatPart[]): string {
  return parts.map(p => p.type + ':' + p.source + '=' + p.value).join(',');
}

export function ranges(): string {
  const out: string[] = [];
  for (let i = 0; i < NUMBERS.length; i++) {
    const a = NUMBERS[i]!;
    const b = NUMBERS[(i * 5 + 3) % NUMBERS.length]!;
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    out.push(money.formatRange(a, b) + ' ' + euro.formatRange(a, a) + ' '
      + new Intl.NumberFormat('de', { notation: 'compact', compactDisplay: 'long' }).formatRange(a, b * 3) + ' '
      + new Intl.NumberFormat('en', { style: 'unit', unit: 'kilometer', unitDisplay: 'long' }).formatRange(a, b) + ' '
      + show(new Intl.NumberFormat('ja', { style: 'percent' }).formatRangeToParts(a, b)));
  }
  return ascii(out.join('|'));
}

export function values(): string {
  const formats = [money, euro, new Intl.NumberFormat('fr', { maximumFractionDigits: 0 })];
  const out = formats.map(f => f.formatRange(3, 5) + ' ' + f.formatRange(2.9, 3.1) + ' ' + show(f.formatRangeToParts(-1, 1)));
  try {
    out.push(money.formatRange(1, NaN));
  } catch (error) {
    out.push(String(error));
  }
  return ascii(out.join('|'));
}
`, ['ranges', 'values']);
});

test('Intl.DateTimeFormat formatRange and formatRangeToParts give Node.js ranges', async t => {
  await compareStrings(t, ASCII + `
const BASE = [Date.UTC(2024, 8, 3, 3, 4, 5, 678), 0, Date.UTC(-5, 0, 1), Date.UTC(2001, 11, 31, 23, 59, 59, 999)];
const STEPS = [0, 1, 999, 1000, 61000, 3600000, 43200000, 86400000, 2678400000, 31622400000, 1e14];
const medium = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

function show(parts: Intl.DateTimeRangeFormatPart[]): string {
  return parts.map(p => p.type + ':' + p.source + '=' + p.value).join(',');
}

export function ranges(): string {
  const out: string[] = [];
  for (const a of BASE) {
    for (const step of STEPS) {
      const b = a + step;
      out.push(medium.formatRange(a, b) + ' '
        + new Intl.DateTimeFormat('de-DE', { dateStyle: 'full', timeStyle: 'short', timeZone: '+05:30' }).formatRange(new Date(a), new Date(b)) + ' '
        + new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).formatRange(a, b) + ' '
        + show(new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).formatRangeToParts(a, b)));
    }
  }
  return ascii(out.join('|'));
}

export function values(): string {
  const formats = [medium, new Intl.DateTimeFormat('en-US', { timeStyle: 'short', timeZone: 'UTC' })];
  const out = formats.map(f => f.formatRange(0, 3600000) + ' ' + show(f.formatRangeToParts(0, 86400000 * 3)));
  try {
    out.push(medium.formatRange(NaN, 0));
  } catch (error) {
    out.push(String(error));
  }
  return ascii(out.join('|'));
}
`, ['ranges', 'values']);
});

test('Intl.RelativeTimeFormat formatToParts and formatter values match Node.js', async t => {
  await compareStrings(t, ASCII + `
const VALUES = [0, -0, 1, -1, 2, -2, 1.004, -1.5, 1234.5, -1e21, 0.0049, 3];
const auto = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
type Unit = 'day' | 'weeks' | 'quarter';

function show(parts: Intl.RelativeTimeFormatPart[]): string {
  return parts.map(p => p.type + '=' + p.value + ('unit' in p ? '@' + p.unit : '')).join(',');
}

export function parts(): string {
  const out: string[] = [];
  for (const x of VALUES) {
    out.push(show(auto.formatToParts(x, 'day')), show(new Intl.RelativeTimeFormat('de', { style: 'short' }).formatToParts(x, 'months')));
  }
  return ascii(out.join('|'));
}

function make(locale: 'en' | 'fr' | 'ja', numeric: 'auto' | 'always'): Intl.RelativeTimeFormat {
  return new Intl.RelativeTimeFormat(locale, { numeric });
}

export function values(): string {
  const formats = [make('en', 'auto'), make('fr', 'always'), make('ja', 'always'), auto];
  const units: string[] = ['second', 'minutes', 'hour', 'days', 'week', 'month', 'quarters', 'year', 'fortnight', 'Day', 's'];
  const out: string[] = [];
  for (const format of formats) {
    for (const unit of units) {
      for (const x of [-1, 2.5, NaN]) {
        try {
          out.push(format.format(x, unit as Intl.RelativeTimeFormatUnit), show(format.formatToParts(x, unit as Intl.RelativeTimeFormatUnit)));
        } catch (error) {
          out.push(String(error));
        }
      }
    }
  }
  out.push(auto.resolvedOptions().numeric);
  return ascii(out.join('|'));
}

const short = new Intl.RelativeTimeFormat('es', { style: 'narrow' });
export function chosen(unit: Unit): string {
  const held = [short];
  return ascii(held[0]!.format(-3, unit) + ' ' + show(short.formatToParts(1, unit)));
}
export function units(): string {
  return ['day', 'weeks', 'quarter'].map(u => chosen(u as Unit)).join('|');
}
`, ['parts', 'values', 'units']);
});

test('Intl.ListFormat gives Node.js lists', async t => {
  await compareStrings(t, ASCII + `
const WORDS = ['', 'i', 'Ignacio', 'hielo', 'hia', 'o', 'Hola', '8', '11', '110', 'apple', '\\u05e9\\u05dc\\u05d5\\u05dd', '1', 'b'];
type Kind = 'conjunction' | 'disjunction' | 'unit';
const KINDS: Kind[] = ['conjunction', 'disjunction', 'unit'];

function lists(): string[][] {
  const out: string[][] = [[], ['a']];
  for (const word of WORDS) out.push(['A', word], ['A', 'b', word], ['A', word, 'c', 'd', word]);
  return out;
}

export function inline(): string {
  const out: string[] = [];
  for (const items of lists()) {
    for (const type of KINDS) {
      out.push(new Intl.ListFormat('en', { type }).format(items) + '|' + new Intl.ListFormat('es', { type, style: 'short' }).format(items)
        + '|' + new Intl.ListFormat('he', { type }).formatToParts(items).map(p => p.type + '=' + p.value).join(','));
    }
  }
  return ascii(out.join(';'));
}


function joined(format: Intl.ListFormat, items: string[]): string {
  return format.format(items) + '/' + format.formatToParts(items).length;
}

export function values(): string {
  const formats = new Map<string, Intl.ListFormat>();
  formats.set('de', new Intl.ListFormat('de-DE'));
  formats.set('ja', new Intl.ListFormat('ja', { type: 'disjunction' }));
  const out: string[] = [];
  for (const [name, format] of formats) for (const items of lists()) out.push(name + ':' + joined(format, items));
  const zh = new Intl.ListFormat('zh', { type: 'unit', style: 'narrow' });
  out.push(lists().map(items => zh.format(items)).join(','));
  return ascii(out.join(';'));
}
`, ['inline', 'values']);
});

test('Intl.DisplayNames gives Node.js names', async t => {
  await compareStrings(t, ASCII + `
type Region = 'US' | 'DE' | 'JP' | 'ZZ' | '419';
const REGIONS: Region[] = ['US', 'DE', 'JP', 'ZZ', '419'];
type Locale = 'en' | 'fr' | 'ja';
const LOCALES: Locale[] = ['en', 'fr', 'ja'];

export function names(): string {
  const out: string[] = [];
  for (const locale of LOCALES) {
    for (const region of REGIONS) out.push(new Intl.DisplayNames(locale, { type: 'region' }).of(region) ?? '-');
    out.push(new Intl.DisplayNames([locale, 'en'], { type: 'language' }).of('en-US') ?? '-');
    out.push(new Intl.DisplayNames(locale, { type: 'language', languageDisplay: 'standard' }).of('en-US') ?? '-');
    out.push(new Intl.DisplayNames(locale, { type: 'currency', style: 'short' }).of('EUR') ?? '-');
    out.push(new Intl.DisplayNames(locale, { type: 'script' }).of('Latn') ?? '-');
    out.push(new Intl.DisplayNames(locale, { type: 'dateTimeField' }).of('weekOfYear') ?? '-');
  }
  const regions = new Intl.DisplayNames('de', { type: 'region', fallback: 'none' });
  for (const region of REGIONS) out.push(regions.of(region) ?? '-');
  out.push(regions.resolvedOptions().fallback);
  return ascii(out.join('|'));
}
`, ['names']);
});

test('Intl.DisplayNames of codes known at run time and as values match Node.js', async t => {
  await compareStrings(t, ASCII + `
const CODES: string[] = ['US', 'us', 'Us', 'DE', 'ZZ', 'QQ', '419', '999', '001', 'USA', 'U1', '', 'Latn', 'latn', 'LATN', 'Cyrl',
  'Zzzz', 'Qaaa', 'Lat', 'EUR', 'eur', 'uSd', 'XXX', 'QQQ', 'EU', 'year', 'weekOfYear', 'Year', 'week', 'dayPeriod', 'timeZoneName'];
type Kind = 'region' | 'script' | 'currency' | 'dateTimeField';
const regions = new Intl.DisplayNames('fr', { type: 'region' });

function names(locale: 'en' | 'ja', type: Kind, fallback: 'code' | 'none'): Intl.DisplayNames {
  return new Intl.DisplayNames(locale, { type, fallback });
}

export function looked(): string {
  const out: string[] = [];
  const held = [names('en', 'region', 'code'), names('ja', 'script', 'none'), names('en', 'currency', 'code'),
    names('ja', 'dateTimeField', 'none'), names('en', 'region', 'none')];
  for (const code of CODES) {
    for (const format of held) {
      try {
        out.push(format.of(code) ?? '-');
      } catch (error) {
        out.push(String(error));
      }
    }
    try {
      out.push(regions.of(code) ?? '-', new Intl.DisplayNames('de', { type: 'currency', style: 'narrow' }).of(code) ?? '-');
    } catch (error) {
      out.push(String(error));
    }
  }
  return ascii(out.join('|'));
}
export function calendars(): string {
  const codes: string[] = ['gregory', 'GREGORY', 'Gregory', 'gregorian', 'japanese', 'buddhist', 'roc', 'persian', 'hebrew', 'chinese',
    'dangi', 'coptic', 'ethiopic', 'ethioaa', 'ethiopic-amete-alem', 'indian', 'iso8601', 'islamic', 'islamicc', 'islamic-civil',
    'islamic-rgsa', 'islamic-tbla', 'islamic-umalqura', 'abc', 'abc-def', 'ab', 'abcdefghi', 'abc_def', 'true', 'a-b', '', 'abc-', 'é12'];
  const out: string[] = [];
  const formats = [new Intl.DisplayNames('en', { type: 'calendar' }), new Intl.DisplayNames(['de'], { type: 'calendar', fallback: 'none' }),
    new Intl.DisplayNames('ja', { type: 'calendar', style: 'short' })];
  for (const code of codes) {
    for (const format of formats) {
      try {
        out.push(format.of(code) ?? '-');
      } catch (error) {
        out.push(String(error));
      }
    }
  }
  return ascii(out.join('|'));
}
`, ['looked', 'calendars']);
});

// Zone names in ranges are those of each time (and a range shown as one time is format's text).
test('date ranges with time zone names match Node.js across clock changes', async t => {
  await compareStrings(t, `
const zoned = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: 'America/New_York' });
const long = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'long', timeZone: 'Europe/London' });
const host = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'long', timeZone: 'Europe/Dublin' });
const offset = new Intl.DateTimeFormat('fr-FR', { timeStyle: 'short', timeZoneName: undefined, timeZone: 'Australia/Lord_Howe' });
const ja = new Intl.DateTimeFormat('zh-CN', { hour: 'numeric', timeZoneName: 'shortOffset', timeZone: 'America/New_York' });
export function ranges(): string {
  const times: number[] = [Date.UTC(2024, 2, 10, 6, 30), Date.UTC(2024, 2, 10, 7, 30), Date.UTC(2024, 10, 3, 5, 30), Date.UTC(2024, 10, 3, 6, 30),
    Date.UTC(2024, 0, 1), Date.UTC(2024, 6, 1), Date.UTC(1800, 5, 5), Date.UTC(2024, 2, 31, 0, 30), Date.UTC(2024, 2, 31, 2, 30), Date.UTC(2024, 3, 6, 14), Date.UTC(2024, 3, 6, 16)];
  const out: string[] = [];
  for (const a of times) for (const b of times) {
    for (const f of [zoned, long, host, offset, ja]) out.push(f.formatRange(a, b));
    out.push(zoned.formatRangeToParts(a, b).map(p => p.type + ':' + p.value + ':' + p.source).join());
  }
  return out.join('|').replace(/[^ -~]/g, c => '#' + c.charCodeAt(0));
}
const plain = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
export function single(): string {
  return [plain.formatRange(0, 0), plain.formatRange(0, 1), plain.formatRange(0, 3600000), plain.formatRange(0, 60000),
    new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }).formatRange(0, 1000)].join('|').replace(/[^ -~]/g, c => '#' + c.charCodeAt(0));
}
`, ['ranges', 'single']);
});

test('Intl formats that cannot match ICU fail at conversion', async t => {
  await rejects(t, [
    ['display language code', "export function f(a: string): string { return new Intl.DisplayNames('en', { type: 'language' }).of(a) ?? ''; }\n",
      /the names of language codes known only at run time are unbounded/u],
    ['date range calendar', "export function f(a: number, b: number): string { return new Intl.DateTimeFormat('en-u-ca-japanese', { timeZone: 'UTC' }).formatRange(a, b); }\n", /ranges need the Gregorian calendar/u],
  ]);
});

test('Intl formatters cached in module collections', async t => {
  await compareStrings(t, ASCII + `
const cache = new Map<string, Intl.NumberFormat>();
const dates: Intl.DateTimeFormat[] = [];
type Currency = 'USD' | 'EUR' | 'JPY';

function money(currency: Currency): Intl.NumberFormat {
  let format = cache.get(currency);
  if (!format) {
    format = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    cache.set(currency, format);
  }
  return format;
}

export function cached(): string {
  const out: string[] = [];
  for (const currency of ['USD', 'EUR', 'JPY', 'USD'] as Currency[]) out.push(money(currency).format(1234.5));
  if (!dates.length) dates.push(new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }));
  out.push(dates[0]!.format(0), String(cache.size));
  return ascii(out.join('|'));
}
`, ['cached']);
});
