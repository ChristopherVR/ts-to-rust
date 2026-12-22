import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { evaluatePackage, materialize } from '../src/js-eval.mjs';
import { compareStrings, rejects } from './support/compare.mjs';
import { dependencies, matchesNodeIn, runRust } from './support/host.mjs';

// Date objects are shared handles to a mutable time value: identity, copies, records holding
// them, UTC fields and setters, Date.UTC, Date.parse of the ISO format and toISOString, as V8
// computes them.
test('Date values and ISO parsing match Node across time zones', async t => {
  const source = readFileSync(new URL('./fixtures/dates/dates.ts', import.meta.url), 'utf8');
  await matchesNodeIn(t, source, ['UTC', 'America/New_York', 'Australia/Lord_Howe', 'Asia/Kolkata'].map(TZ => ({ TZ })));
});

test('UTC formatting and Date truthiness need no host dependencies', async t => {
  await compareStrings(t, `
export function formatted(): string {
  const out: string[] = [];
  for (const time of [NaN, 0, -1, 8.64e15, -8.64e15, Date.UTC(-1, 0), Date.UTC(10000, 0)]) {
    const d = new Date(time);
    const gmt: string = d.toGMTString();
    out.push(d ? d.toUTCString() + '/' + gmt : 'false');
  }
  const d = new Date(0);
  if (new Date(d.setTime(123))) out.push(String(d.getTime()));
  return out.join('|');
}`, ['formatted']);
});

test('invalid Date.toISOString throws a catchable RangeError directly and through calls', async t => {
  await compareStrings(t, `
const trace: string[] = [];
function receiver(d: Date): Date { trace.push('receiver'); return d; }
function iso(d: Date): string { return receiver(d).toISOString(); }
function through(d: Date): string { return 'value:' + iso(d); }
export function formatted(): string {
  for (const time of [NaN, Infinity, -Infinity, 8640000000000001, -8640000000000001, 0, -8.64e15, 8.64e15]) {
    const d = new Date(time);
    try {
      trace.push(through(d));
    } catch (e) {
      trace.push(e instanceof RangeError ? 'range' : 'other', String(e), d.toJSON() ?? 'null');
    }
    try {
      receiver(d).toISOString();
      trace.push('valid');
    } catch (e) {
      trace.push(e instanceof RangeError ? e.name + ':' + e.message : 'other');
      d.setTime(123);
      trace.push(iso(d));
    }
  }
  return trace.join('|');
}
`, ['formatted']);
});

test('Date.toJSON returns an ISO string or null, including in nested JSON', async t => {
  await compareStrings(t, `
function serialize(date: Date): string | null {
  return date.toJSON();
}
export function json(): string {
  const out: string[] = [];
  for (const time of [NaN, 0, -1, 8.64e15, -8.64e15, Date.UTC(-1, 0), Date.UTC(10000, 0)]) {
    const d = new Date(time);
    const value = d.toJSON('key');
    out.push(serialize(d) ?? 'null', JSON.stringify(d.toJSON()), JSON.stringify({ value, dates: [d] }));
    out.push(d.toJSON(d.setTime(123)) ?? 'null');
  }
  return out.join('|');
}`, ['json']);
});

test('Date formatting with an explicit UTC zone needs no host dependencies', async t => {
  await compareStrings(t, `
export function utc(): string {
  const out: string[] = [];
  for (const t of [0, 43200000, -1, Date.UTC(-1, 0), -8.64e15, 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(d.toLocaleString('en-US', { timeZone: 'UTC' }), d.toLocaleString('en-GB', { timeZone: 'UTC' }),
      d.toLocaleDateString('en-gb', { timeZone: 'UTC' }), d.toLocaleTimeString('en-us', { timeZone: 'utc' }));
  }
  return out.join('|');
}`, ['utc']);
});

test('Date styles, component widths and clock cycles match Node in UTC', async t => {
  const cases = [
    ['Date', { dateStyle: 'full' }],
    ['Date', { dateStyle: 'short' }],
    ['Date', { weekday: 'short', month: 'short', day: '2-digit', year: '2-digit', era: 'long' }],
    ['Date', { weekday: 'narrow', month: 'narrow', hour: '2-digit' }],
    ['Date', { hour: 'numeric' }],
    ['Time', { timeStyle: 'full' }],
    ['Time', { timeStyle: 'short', hour12: true }],
    ['Time', { timeStyle: 'medium', hour12: false }],
    ['Time', { hour: '2-digit', minute: 'numeric', hourCycle: 'h11' }],
    ['Time', { hour: 'numeric', minute: '2-digit', hourCycle: 'h24' }],
    ['Time', { day: 'numeric' }],
    ['', { dateStyle: 'medium', timeStyle: 'long' }],
    ['', { dateStyle: 'long', timeStyle: 'short' }],
    ['', { era: 'short', timeZoneName: 'long' }],
    ['', { second: 'numeric', fractionalSecondDigits: 1 }],
    ['', { fractionalSecondDigits: 2 }],
    ['', { hour: 'numeric', minute: 'numeric', second: 'numeric', fractionalSecondDigits: 3 }],
  ];
  const locales = ['en-US', 'en-GB', 'en-AU', 'en-CA', 'de-DE', 'fr-FR', 'es-ES', 'it-IT', 'pt-BR',
    'nl-NL', 'sv-SE', 'pl-PL', 'ru-RU', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW'];
  const calls = locales.flatMap(locale => cases.map(([method, options]) =>
    `d.toLocale${method}String('${locale}', ${JSON.stringify({ ...options, timeZone: 'UTC' })})`));
  await compareStrings(t, `
export function styles(): string {
  const out: string[] = [];
  for (const t of [0, 43200007, -1, Date.UTC(2024, 8, 3, 15, 4, 5, 678), Date.UTC(-1, 0), -62167219200000, -8.64e15, 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(${calls.join(',\n      ')});
  }
  // Rust debug strings escape the thin space used by zh-TW, while JSON leaves it intact.
  return out.join('|').replaceAll('\\u2009', '<thin>');
}`, ['styles']);
});

test('Date patterns follow ICU across languages, regions, scripts and Gregorian overrides', async t => {
  const locales = ['af-ZA', 'am-ET', 'ar-SA', 'az-Latn-AZ', 'bg-BG', 'ca-ES', 'cs-CZ', 'cy-GB', 'da-DK',
    'de-CH', 'el-GR', 'en-NZ', 'es-MX', 'et-EE', 'eu-ES', 'fa-IR', 'fi-FI', 'fr-CA', 'ga-IE', 'he-IL',
    'hr-HR', 'hu-HU', 'id-ID', 'is-IS', 'ka-GE', 'lt-LT', 'lv-LV', 'ms-MY', 'nb-NO', 'ne-NP', 'pt-PT',
    'ro-RO', 'sk-SK', 'sl-SI', 'sr-Cyrl-RS', 'sr-Latn-RS', 'sw-KE', 'ta-IN', 'th-TH', 'tr-TR', 'uk-UA',
    'ur-PK', 'vi-VN', 'zh-Hant-HK', 'zu-ZA'];
  const calls = locales.flatMap(locale => [
    `d.toLocaleString('${locale}', { calendar: 'gregory', timeZone: 'UTC', dateStyle: 'full', timeStyle: 'short' })`,
    `d.toLocaleDateString('${locale}', { calendar: 'gregory', timeZone: 'UTC', dateStyle: 'short' })`,
    `d.toLocaleTimeString('${locale}', { calendar: 'gregory', timeZone: 'UTC', hour12: true, hour: 'numeric',
      minute: 'numeric', dayPeriod: 'long' })`,
  ]);
  await matchesNodeIn(t, `
export function regional(): string {
  const out: string[] = [];
  for (const t of [0, Date.UTC(2024, 3, 2, 3, 4), Date.UTC(2024, 10, 30, 12), Date.UTC(2024, 11, 31, 19, 30),
    -62167219200000, Date.UTC(-1, 7, 11), -8.64e15, 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(${calls.join(',\n      ')});
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Buddhist, ROC and Japanese calendar dates match Node across the Julian cutover and eras', async t => {
  const boundaries = ['-000543-01-01', '0000-03-01', '0645-04-01', '0650-02-18', '1500-03-10',
    '1582-10-15', '1868-10-23', '1912-01-01', '1912-07-30', '1926-12-25', '1989-01-08', '2019-05-01'];
  const instants = boundaries.flatMap(date => [Date.parse(date) - 1, Date.parse(date)]);
  await matchesNodeIn(t, `
export function eras(): string {
  const out: string[] = [];
  for (const t of [-8.64e15, ${instants.join(', ')}, 0, Date.UTC(2024, 1, 29), Date.UTC(2118, 0), 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(d.toLocaleDateString('th-TH', { timeZone: 'UTC', dateStyle: 'full' }),
      d.toLocaleString('th-TH-u-nu-thai', { timeZone: 'UTC', dateStyle: 'short', timeStyle: 'short' }),
      d.toLocaleDateString('ar-EG', { calendar: 'buddhist', timeZone: 'UTC', year: '2-digit', era: 'short' }),
      d.toLocaleDateString('zh-TW-u-ca-roc', { timeZone: 'UTC', dateStyle: 'long' }),
      d.toLocaleDateString('en', { calendar: 'roc', timeZone: 'UTC', year: '2-digit', era: 'short' }),
      d.toLocaleDateString('ja-JP-u-ca-japanese', { timeZone: 'UTC', dateStyle: 'long' }),
      d.toLocaleDateString('ja-JP', { calendar: 'japanese', timeZone: 'UTC' }),
      d.toLocaleDateString('en-US-u-ca-japanese', { timeZone: 'UTC', dateStyle: 'full' }));
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Hebrew dates match Node for common and leap years, signed years and extreme days', async t => {
  await compareStrings(t, `
export function hebrew(): string {
  const out: string[] = [];
  // Hebrew years 0 and 1, whole millennia, special letter combinations,
  // and the exceptional year lengths at 88369 and 193151.
  for (const day of [-100000000, -2092973, -2092592, -2092591, -2092590, -2092589, -2092588,
      -1727710, -1362476, -266742, -266359, -261250, -260895, -237508, -200977, -157892, -155708,
      -141090, 0, 4998, 98137, 98522, 98875, 30183905, 30183906, 34432090, 68455171, 68455172,
      68455173, 68455174, 70956769, 100000000, NaN]) {
    const d = new Date(day * 86400000);
    out.push(d.toLocaleDateString('en-u-ca-hebrew', { timeZone: 'UTC' }),
      d.toLocaleDateString('he-IL', { calendar: 'hebrew', timeZone: 'UTC', dateStyle: 'full' }),
      d.toLocaleString('fr', { calendar: 'hebrew', timeZone: 'UTC' }),
      d.toLocaleTimeString('fa-IR', { calendar: 'hebrew', timeZone: 'UTC' }));
  }
  return out.join('|');
}
export function months(): string {
  const out: string[] = [];
  // A full nineteen-year cycle covers each leap position and year length.
  for (let i = 0; i < 6940; i++) {
    const d = new Date(Date.UTC(2010, 8, 9 + i));
    out.push(d.toLocaleDateString('en', { calendar: 'hebrew', timeZone: 'UTC', dateStyle: 'long' }),
      d.toLocaleDateString('fr-u-ca-hebrew', { timeZone: 'UTC' }));
  }
  return out.join('|');
}
`, ['hebrew', 'months']);
});

test('Hebrew Adar and New Year transitions follow local midnight', async t => {
  await matchesNodeIn(t, `
export function transitions(): string {
  const out: string[] = [];
  for (const t of [Date.UTC(2023, 8, 15, 21), Date.UTC(2024, 1, 9, 22), Date.UTC(2024, 2, 10, 22),
      Date.UTC(2024, 3, 8, 21), Date.UTC(2024, 9, 2, 21)]) {
    for (const delta of [-1, 0]) {
      const d = new Date(t + delta);
      out.push(d.toLocaleString('he-u-ca-hebrew', { timeZone: 'Asia/Jerusalem', dateStyle: 'long', timeStyle: 'short' }),
        d.toLocaleDateString('ja-JP', { calendar: 'hebrew', timeZone: 'Asia/Jerusalem' }),
        d.toLocaleDateString('ar-EG', { calendar: 'hebrew', month: 'long', day: 'numeric' }));
    }
  }
  return out.join('|');
}
`, [{ TZ: 'UTC' }, { TZ: 'Asia/Jerusalem' }]);
});

test('Persian calendar matches Node on local Nowruz, month boundaries and signed years', async t => {
  const instants = ['0622-03-22', '2024-03-20', '2024-09-22', '2025-03-20', '2025-03-21']
    .flatMap(date => [Date.parse(date), Date.parse(date) - 12600000]).flatMap(t => [t - 1, t]);
  await matchesNodeIn(t, `
export function persian(): string {
  const out: string[] = [];
  for (const t of [-8.64e15, -62167219200000, ${instants.join(', ')}, 0, 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(d.toLocaleDateString('fa-IR', { timeZone: 'UTC' }),
      d.toLocaleString('fa-IR', { timeZone: 'Asia/Tehran', dateStyle: 'full', timeStyle: 'medium' }),
      d.toLocaleTimeString('fa-IR'),
      d.toLocaleDateString('en-u-ca-persian', { timeZone: 'UTC', dateStyle: 'long' }),
      d.toLocaleDateString('fa-AF', { calendar: 'persian', timeZone: '+03:30', month: 'long', day: 'numeric' }),
      d.toLocaleDateString('fr', { timeZone: 'UTC', calendar: 'persian', year: '2-digit', month: '2-digit',
        day: '2-digit', era: 'narrow' }));
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Persian leap corrections match Node on both sides of Nowruz', async t => {
  // Probe every year around the corrected cycles. Let ICU supply the expected
  // dates even when the nominal 33-year cycle misses the start by a day.
  await matchesNodeIn(t, `
export function newYears(): string {
  const out: string[] = [];
  for (let year = 1390; year <= 3020; year++) {
    const start = 365 * (year - 1) + Math.floor((8 * year + 21) / 33) - 492268;
    for (const delta of [-2, -1, 0]) {
      const d = new Date((start + delta) * 86400000);
      out.push(d.toLocaleDateString('en-u-ca-persian', { timeZone: 'UTC' }));
    }
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Tabular Islamic, Indian, Coptic and Ethiopic calendars match Node across eras and leap days', async t => {
  const calendars = [['islamic-civil', 'ar-EG'], ['islamic-tbla', 'fr'], ['indian', 'hi-IN'],
    ['coptic', 'ar-EG'], ['ethiopic', 'am-ET'], ['ethioaa', 'am-ET']];
  const calls = calendars.flatMap(([calendar, locale]) => [
    `d.toLocaleDateString('en-u-ca-${calendar}', { timeZone: 'UTC', dateStyle: 'full' })`,
    `d.toLocaleDateString('${locale}', { timeZone: 'UTC', calendar: '${calendar}', dateStyle: 'long' })`,
    `d.toLocaleDateString('${locale}', { timeZone: 'UTC', calendar: '${calendar}', era: 'narrow',
      year: '2-digit', month: '2-digit', day: '2-digit' })`,
    `d.toLocaleString('en', { timeZone: 'UTC', calendar: '${calendar}', dateStyle: 'short', timeStyle: 'short' })`,
  ]);
  const instants = ['0008-08-27', '0284-08-29', '0622-07-18', '0622-07-19', '1582-10-15',
    '1900-03-22', '2000-03-21', '2023-09-06', '2023-09-11', '2023-09-12', '2024-09-11',
    '2024-03-21', '2024-04-21', '2024-09-23', '2100-03-22'].flatMap(date => [Date.parse(date) - 1, Date.parse(date)]);
  await matchesNodeIn(t, `
export function calendars(): string {
  const out: string[] = [];
  for (const t of [-8.64e15, -62167219200000, ${instants.join(', ')}, 0, 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(${calls.join(',\n      ')});
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }]);
});

// The astronomical Islamic calendar and the Chinese and Dangi calendars run a port of ICU's
// astronomy; scripts/calendar-check.mjs compares every day of several thousand years.
test('Astronomical Islamic, Chinese and Dangi calendars match Node', async t => {
  await compareStrings(t, `
export function islamic(): string {
  const out: string[] = [];
  const civil = new Intl.DateTimeFormat('en-u-ca-islamic', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' });
  const rgsa = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-rgsa', { timeZone: 'Asia/Riyadh', dateStyle: 'full' });
  for (let t = Date.UTC(1890, 0, 1, 5); t < Date.UTC(2110, 0, 1); t += 86400000 * 29 + 3600000 * 7) {
    out.push(civil.format(t), rgsa.format(t));
  }
  for (const t of [-8.64e15, -62167219200000, -42521587200000, 0, 8.64e15]) {
    const d = new Date(t);
    out.push(civil.format(t), d.toLocaleDateString('fr', { calendar: 'islamic', timeZone: '+14:00', era: 'short', year: 'numeric', month: 'long', day: 'numeric' }));
  }
  return out.join('|');
}

function show(format: Intl.DateTimeFormat, t: number): string {
  try {
    return format.formatToParts(t).map(part => part.type + '=' + part.value).join(',');
  } catch (error) {
    return error instanceof TypeError ? 'TypeError: ' + error.message : 'other';
  }
}

export function chinese(): string {
  const out: string[] = [];
  const formats = [
    new Intl.DateTimeFormat('en-u-ca-chinese', { timeZone: 'UTC', dateStyle: 'full' }),
    new Intl.DateTimeFormat('zh-u-ca-chinese', { timeZone: 'Asia/Shanghai', dateStyle: 'long' }),
    new Intl.DateTimeFormat('zh-Hant', { calendar: 'chinese', timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }),
    new Intl.DateTimeFormat('ja-u-ca-chinese', { timeZone: 'Asia/Tokyo', dateStyle: 'full' }),
    new Intl.DateTimeFormat('ko-u-ca-dangi', { timeZone: 'Asia/Seoul', dateStyle: 'full' }),
    new Intl.DateTimeFormat('ko-u-ca-dangi', { timeZone: 'UTC', dateStyle: 'medium' }),
    new Intl.DateTimeFormat('vi-u-ca-chinese', { timeZone: 'UTC', dateStyle: 'short' }),
    new Intl.DateTimeFormat('de-u-ca-dangi', { timeZone: 'UTC', month: 'narrow', year: '2-digit' }),
    new Intl.DateTimeFormat('es-u-ca-chinese', { timeZone: 'UTC', dateStyle: 'full', timeStyle: 'short' }),
  ];
  for (let t = Date.UTC(1890, 0, 1, 2); t < Date.UTC(2110, 0, 1); t += 86400000 * 113 + 3600000 * 5) {
    for (const format of formats) out.push(format.format(t));
  }
  // Far from the present ICU fails on some days, by the locale's week data.
  for (let t = -8.64e15; t <= 8.64e15; t += 86400000 * 1999993 + 3600000 * 5) {
    for (const format of formats) out.push(format.format(t), show(format, t));
  }
  for (const t of [-8.64e15, -62167219200000, Date.UTC(1897, 0, 1), Date.UTC(1912, 0, 1), Date.UTC(2023, 2, 25), Date.UTC(2033, 11, 25), 0, 8.64e15]) {
    for (const format of formats) out.push(format.format(t), show(format, t));
    const d = new Date(t);
    out.push(d.toLocaleDateString('zh-u-ca-chinese', { timeZone: 'UTC' }), d.toLocaleString('en', { calendar: 'dangi', timeZone: '-12:00' }));
  }
  return out.join('|');
}
`, ['islamic', 'chinese']);
});

test('Astronomical calendars format in the host time zone', async t => {
  await matchesNodeIn(t, `
export function local(): string {
  const out: string[] = [];
  for (const t of [0, Date.UTC(2023, 2, 21, 12), Date.UTC(2024, 1, 9, 20), Date.UTC(2033, 11, 22, 3)]) {
    const d = new Date(t);
    out.push(d.toLocaleTimeString('fa-IR', { calendar: 'dangi' }), d.toLocaleDateString('en-u-ca-chinese'),
      d.toLocaleDateString('en-u-ca-islamic'), d.toLocaleString('ja-JP', { calendar: 'chinese' }));
  }
  return out.join('|');
}`, ['UTC', 'America/New_York', 'Asia/Shanghai'].map(TZ => ({ TZ })));
});

test('Umm al-Qura dates match Node inside and around ICU\'s table', async t => {
  await compareStrings(t, `
export function umalqura(): string {
  const out: string[] = [];
  const short = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { timeZone: 'UTC', dateStyle: 'short' });
  const long = new Intl.DateTimeFormat('ar-SA', { timeZone: '+03:00', dateStyle: 'full', timeStyle: 'short' });
  for (let day = -31900; day < 74900; day += 13) out.push(short.format(day * 86400000));
  for (const day of [-31827, -31826, -31825, -31472, 74808, 74838, 74839, 74840, -8.64e15 / 86400000, 0, 8.64e15 / 86400000]) {
    out.push(short.format(day * 86400000), long.format(Math.min(day * 86400000 + 3600000, 8.64e15)),
      new Date(day * 86400000).toLocaleDateString('fr', { calendar: 'islamic-umalqura', timeZone: 'UTC', era: 'short', year: 'numeric', month: 'long', day: 'numeric' }));
  }
  return out.join('|');
}
`, ['umalqura']);
});

test('formatToParts of Hebrew dates and Coptic eras matches Node', async t => {
  await compareStrings(t, `
function show(parts: Intl.DateTimeFormatPart[]): string {
  let out = '';
  for (const part of parts) {
    out += part.type + '=';
    for (let i = 0; i < part.value.length; i++) {
      const code = part.value.charCodeAt(i);
      out += code < 0x7f ? part.value.charAt(i) : '\\\\u' + code.toString(16).padStart(4, '0');
    }
    out += ',';
  }
  return out;
}
const hebrew = new Intl.DateTimeFormat('he-u-ca-hebrew', { timeZone: 'UTC', dateStyle: 'full' });
const english = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', weekday: 'short', year: 'numeric', month: 'short', day: '2-digit' });
export function parts(): string {
  const held: Intl.DateTimeFormat[] = [new Intl.DateTimeFormat('fr', { calendar: 'hebrew', timeZone: '+02:00', year: 'numeric', month: 'long', day: 'numeric' })];
  const out: string[] = [];
  for (const day of [0, 19802, 19803, 19804, 68455170, 68455171, 68455172, 68455173, 68455174, -100000000, 100000000, -719000, -615559, -615558]) {
    const t = day * 86400000;
    for (const format of [hebrew, english, held[0]!]) {
      try {
        out.push(show(format.formatToParts(t)));
      } catch (error) {
        out.push(String(error));
      }
    }
    out.push(show(new Intl.DateTimeFormat('en-u-ca-coptic', { timeZone: 'UTC', era: 'short', year: 'numeric', month: 'long', day: 'numeric' }).formatToParts(t)),
      show(new Intl.DateTimeFormat('ar-EG', { calendar: 'coptic', timeZone: 'UTC', dateStyle: 'full' }).formatToParts(t)));
  }
  return out.join('|');
}
`, ['parts']);
});

test('options built at run time from spreads and conditionals match Node', async t => {
  await compareStrings(t, `
const base = { timeZone: 'UTC', year: 'numeric' } as const;
const yearOnly = { year: '2-digit' } as const;
type Extra = { month?: 'long' | 'short'; weekday?: 'narrow' };
let calls = 0;
function zone(): 'UTC' | '+05:30' { calls++; return calls % 2 ? 'UTC' : '+05:30'; }
export function built(): string {
  const out: string[] = [];
  const extras: Extra[] = [{}, { month: 'long' }, { month: 'short', weekday: 'narrow' }];
  for (const t of [0, 951782400000, -62198755200000, 1719000000123]) {
    const d = new Date(t);
    for (const long of [true, false]) {
      for (const extra of extras) {
        out.push(d.toLocaleDateString('en-US', { ...base, ...extra, day: long ? 'numeric' : '2-digit' }));
        out.push(new Intl.DateTimeFormat('de', { ...extra, timeZone: zone(), hour: 'numeric', ...yearOnly }).format(d));
      }
      out.push(d.toLocaleString('fr', long ? { dateStyle: 'full', timeZone: 'UTC' } : { month: 'short', day: 'numeric', hour12: true, hour: 'numeric', timeZone: '+01:00' }));
      out.push(d.toLocaleDateString('ja', long ? { timeZone: 'UTC' } : { era: 'long', timeZone: 'UTC' }));
      out.push((t / 7).toLocaleString('en', long ? { style: 'percent', maximumFractionDigits: 1 } : { notation: 'compact' }));
    }
  }
  return out.join('|') + calls;
}
`, ['built']);
});

test('Islamic cycle boundaries and a thirteenth month follow the selected local day', async t => {
  // Find each New Year using ICU, independently of the runtime's cycle formula.
  const format = new Intl.DateTimeFormat('en-u-ca-islamic-civil', { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  const starts = [];
  for (let day = 0; day < 10631; day++) {
    const parts = format.formatToParts(day * 86400000);
    if (['month', 'day'].every(type => parts.find(p => p.type === type)?.value === '1')) starts.push(day);
  }
  assert.equal(starts.length, 30);
  await matchesNodeIn(t, `
export function cycles(): string {
  const out: string[] = [];
  for (const day of [${starts.join(', ')}, 19611, 19612]) {
    for (const delta of [-86400001, -86400000, -1, 0, 1]) {
      const d = new Date(day * 86400000 - 10800000 + delta);
      out.push(d.toLocaleString('en-u-ca-islamic-civil', { timeZone: '+03', dateStyle: 'long', timeStyle: 'medium' }),
        d.toLocaleDateString('en-u-ca-islamic-tbla', { timeZone: 'Asia/Riyadh' }),
        d.toLocaleDateString('am-ET-u-ca-ethiopic', { timeZone: 'Africa/Addis_Ababa', dateStyle: 'full' }));
    }
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Japanese and ROC era transitions follow local midnight in the requested zone', async t => {
  await matchesNodeIn(t, `
export function midnight(): string {
  const out: string[] = [];
  for (const t of [Date.UTC(1911, 11, 31, 16), Date.UTC(1989, 0, 7, 15), Date.UTC(2019, 3, 30, 15), Date.UTC(2019, 4, 1, 4)]) {
    for (const delta of [-1, 0]) {
      const d = new Date(t + delta);
      out.push(d.toLocaleString('ja-JP-u-ca-japanese', { timeZone: 'Asia/Tokyo', dateStyle: 'full', timeStyle: 'medium' }),
        d.toLocaleDateString('en', { calendar: 'japanese', dateStyle: 'short' }),
        d.toLocaleString('zh-TW', { calendar: 'roc', timeZone: '+08', dateStyle: 'short', timeStyle: 'short' }));
    }
  }
  return out.join('|');
}`, [{ TZ: 'Asia/Tokyo' }, { TZ: 'America/New_York' }]);
});

test('Date numbering systems preserve native digits, localized text, widths and era years', async t => {
  const locales = ['ar', 'ar-AE', 'ar-EG', 'ar-MA', 'bn', 'bn-IN', 'bn-BD', 'hi', 'hi-IN', 'en-IN',
    'hi-IN-u-nu-deva', 'en-US-u-hc-h23-nu-arab', 'zh-CN-u-nu-hanidec', 'en-GB-u-nu-mathsans'];
  const cases = [
    ['', {}],
    ['Date', { dateStyle: 'short' }],
    ['', { dateStyle: 'full', timeStyle: 'short' }],
    ['Date', { year: 'numeric', month: '2-digit', day: 'numeric', era: 'long' }],
    ['Time', { hour: '2-digit', minute: '2-digit', second: 'numeric', fractionalSecondDigits: 3 }],
    ['Time', { hour: 'numeric', hour12: true, minute: 'numeric', dayPeriod: 'long' }],
  ];
  const calls = locales.flatMap(locale => cases.map(([method, options]) =>
    `d.toLocale${method}String('${locale}', ${JSON.stringify({ ...options, timeZone: 'UTC' })})`));
  await matchesNodeIn(t, `
export function digits(): string {
  const out: string[] = [];
  for (const t of [0, -1, 43200007, Date.UTC(2024, 8, 3, 15, 4, 5, 678), Date.UTC(-1, 0),
    -62167219200000, -8.64e15, 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(${calls.join(',\n      ')},
      d.toLocaleString('ar-EG', { timeZone: 'UTC', numberingSystem: 'latn' }),
      d.toLocaleString(['zz-ZZ', 'bn-IN-u-nu-latn'], { timeZone: '+05:45', numberingSystem: 'beng' }),
      d.toLocaleDateString('ja-JP-u-ca-japanese', { calendar: 'gregory', timeZone: 'UTC', dateStyle: 'full' }));
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Date numbering systems format regional offsets across daylight saving changes', async t => {
  await matchesNodeIn(t, `
export function offsets(): string {
  const out: string[] = [];
  for (const t of [Date.UTC(1880, 0), 0, Date.UTC(2024, 2, 10, 6, 59, 59), Date.UTC(2024, 2, 10, 7)]) {
    const d = new Date(t);
    out.push(d.toLocaleTimeString('ar-EG', { timeZoneName: 'longOffset' }),
      d.toLocaleTimeString('fi-FI', { timeZoneName: 'shortOffset' }),
      d.toLocaleTimeString('da-DK', { timeZoneName: 'longOffset' }),
      d.toLocaleTimeString('fa-IR-u-ca-gregory', { timeZoneName: 'longOffset' }),
      d.toLocaleTimeString('he-IL', { timeZoneName: 'shortOffset' }),
      d.toLocaleTimeString('bn-BD', { timeZone: 'Asia/Kathmandu', timeZoneName: 'shortOffset' }),
      d.toLocaleTimeString('en-GB', { timeZone: 'America/New_York', timeZoneName: 'longOffset', numberingSystem: 'mathbold' }));
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }, { TZ: 'America/New_York' }, { TZ: 'Asia/Kathmandu' }]);
});

test('Date numeric fields match Node across the installed ICU numbering systems', async t => {
  const calls = Intl.supportedValuesOf('numberingSystem').map(system =>
    `d.toLocaleString('en-GB', { numberingSystem: '${system}', timeZone: 'UTC', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 })`);
  await matchesNodeIn(t, `
export function systems(): string {
  const out: string[] = [];
  for (const t of [Date.UTC(1987, 5, 24, 3, 51, 0, 9), Date.UTC(2024, 11, 31, 23, 59, 59, 999)]) {
    const d = new Date(t);
    out.push(${calls.join(',\n      ')});
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Date day periods follow the local hour and the displayed precision around noon', async t => {
  await compareStrings(t, `
export function periods(): string {
  const out: string[] = [];
  for (let hour = 0; hour < 24; hour++) {
    for (const delta of [0, 999, 1000, 60000, 61000, 3599999]) {
      const d = new Date(hour * 3600000 + delta);
      out.push(d.toLocaleTimeString('en', { timeZone: 'UTC', dayPeriod: 'long' }),
        d.toLocaleString('es', { timeZone: 'UTC', hour12: true, hour: 'numeric', minute: 'numeric', dayPeriod: 'short' }),
        d.toLocaleTimeString('ja', { timeZone: '+09', hour12: true, hour: 'numeric', second: 'numeric', dayPeriod: 'narrow' }),
        d.toLocaleTimeString('ru', { timeZone: 'UTC', hour12: true, hour: 'numeric', minute: 'numeric',
          second: 'numeric', fractionalSecondDigits: 3, dayPeriod: 'long' }),
        d.toLocaleTimeString('zh-TW', { timeZone: 'UTC', timeStyle: 'full' }));
    }
  }
  return out.join('|');
}`, ['periods']);
});

test('Date locale lists use the first available locale and preserve localized period spacing', async t => {
  await compareStrings(t, `
export function localized(): string {
  const out: string[] = [];
  for (const t of [0, 43200000, -1, Date.UTC(2024, 7, 1), NaN]) {
    const d = new Date(t);
    out.push(d.toLocaleTimeString(['zz-ZZ', 'es', 'en'], { timeZone: 'UTC', hour12: true }),
      d.toLocaleDateString(['fr', 'de'], { timeZone: 'UTC', dateStyle: 'long' }),
      d.toLocaleString('PT-br', { timeZone: 'UTC', dateStyle: 'full', timeStyle: 'short' }));
  }
  return out.join('|');
}`, ['localized']);
});

test('module Dates use the runtime zone for local calendar inputs and preserve explicit offsets', async t => {
  await matchesNodeIn(t, `
const local = new Date(2024, 2, 10, 2, 30);
const iso = new Date('2024-03-10T02:30:00');
const fixed = new Date('2024-03-10T02:30:00-05:00');
const times = [Date.parse('2024-03-10T02:30:00'), Date.UTC(2024, 2, 10, 7, 30)];
export function calendar(): string {
  return [local.toISOString(), iso.toISOString(), fixed.toISOString(), times.join('/')].join('|');
}
`, [{ TZ: 'America/New_York' }, { TZ: 'Asia/Kolkata' }, { TZ: 'UTC' }]);
});

test('Date offset literals and labels match Node without host dependencies', async t => {
  await compareStrings(t, `
export function offsets(): string {
  const out: string[] = [];
  for (const t of [0, -1, 86399999, Date.UTC(2024, 1, 29, 20), -8.64e15, 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(d.toLocaleString('en-GB', { timeZone: '+0545' }),
      d.toLocaleDateString('en-US', { timeZone: '-03:30', dateStyle: 'full' }),
      d.toLocaleTimeString('en-US', { timeZone: '+09', timeStyle: 'short' }),
      d.toLocaleString('en-US', { timeZone: '-00:00' }),
      d.toLocaleString('en-GB', { timeZone: 'Etc/GMT+5' }),
      d.toLocaleString('en-GB', { timeZone: 'Etc/GMT-14' }),
      d.toLocaleTimeString('fr', { timeZone: '-03:30', timeStyle: 'full' }),
      d.toLocaleString('de', { timeZone: 'Etc/GMT+5', dateStyle: 'short', timeStyle: 'long' }),
      d.toLocaleTimeString('ja', { timeZone: '+0545', timeZoneName: 'longGeneric' }),
      d.toLocaleTimeString('en', { timeZone: '+09', timeZoneName: 'shortGeneric' }),
      d.toLocaleDateString('sv', { timeZone: '-00:30', timeZoneName: 'shortOffset' }),
      d.toLocaleString('en', { timeZone: '+00:00', timeZoneName: 'longOffset' }),
      d.toLocaleString('en-GB', { timeZone: 'GMT' }),
      d.toLocaleString('en-US', { timeZone: '-23:59' }),
      d.toLocaleString('en-US', { timeZone: '+23:59' }));
  }
  return out.join('|');
}`, ['offsets']);
});

test('Date zone offsets and labels match Node through DST gaps, folds and historical second offsets', async t => {
  await matchesNodeIn(t, `
export function zoned(): string {
  const out: string[] = [];
  const spring = Date.UTC(2024, 2, 10, 7);
  const fall = Date.UTC(2024, 10, 3, 6);
  const lordHowe = Date.UTC(2024, 9, 5, 15, 30);
  for (const t of [spring - 1, spring, fall - 1, fall, lordHowe - 1, lordHowe, Date.UTC(1900, 0),
    Date.UTC(2011, 11, 30, 10), -1, 0, -8.64e15, 8.64e15, NaN]) {
    const d = new Date(t);
    out.push(d.toLocaleString('en-GB', { timeZone: 'america/new_york', dateStyle: 'full', timeStyle: 'medium' }),
      d.toLocaleTimeString('en-US', { timeZone: 'US/Eastern', hour: 'numeric', minute: 'numeric', fractionalSecondDigits: 3 }),
      d.toLocaleString('en-GB', { timeZone: 'Australia/Lord_Howe' }),
      d.toLocaleTimeString('fr-FR', { timeZone: 'US/Eastern', timeZoneName: 'longOffset' }),
      d.toLocaleString('en', { timeZone: 'Australia/Lord_Howe', timeZoneName: 'shortOffset' }),
      d.toLocaleDateString('de', { timeZone: 'Europe/Paris', timeZoneName: 'shortOffset' }),
      d.toLocaleTimeString('es', { timeZoneName: 'longOffset' }),
      d.toLocaleString('en-GB', { timeZone: 'Asia/Kathmandu' }),
      d.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }),
      d.toLocaleDateString('en-US', { timeZone: 'Pacific/Apia', dateStyle: 'long' }),
      d.toLocaleTimeString('en-US', { timeZone: 'Asia/Tokyo' }));
  }
  return out.join('|');
}`, [{ TZ: 'UTC' }, { TZ: 'America/Los_Angeles' }]);
});

test('English Date component formats use local time across a DST jump', async t => {
  await matchesNodeIn(t, `
export function local(): string {
  const out: string[] = [];
  for (const t of [Date.UTC(2024, 2, 10, 6, 59, 59, 999), Date.UTC(2024, 2, 10, 7)]) {
    const d = new Date(t);
    out.push(d.toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'medium' }),
      d.toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', fractionalSecondDigits: 3 }));
  }
  return out.join('|');
}`, [{ TZ: 'America/New_York' }, { TZ: 'Asia/Kolkata' }]);
});

test('Date strings and implicit conversions match Node across zones and equivalent years', async t => {
  const source = `
function optional(d: Date | null): string { return String(d); }
export function strings(): string {
  const out: string[] = [optional(null)];
  for (const time of [NaN, 0, 1, -1, -8.64e15, 8.64e15, Date.UTC(-1, 0), Date.UTC(1880, 6), Date.UTC(1900, 0),
    Date.UTC(2024, 2, 10, 6, 59, 59), Date.UTC(2024, 2, 10, 7), Date.UTC(2024, 6, 1), Date.UTC(2024, 10, 3, 6),
    2147483647000, 2147483647001, Date.UTC(2400, 1), Date.UTC(2500, 6)]) {
    const d = new Date(time);
    out.push(d.toString(), d.toTimeString(), String(d), \`[\${d}]\`, 'x' + d, d + 'y', optional(d), [d, d].join('/'));
  }
  return out.join('|');
}
export function current(): boolean {
  const now = Date();
  return now.includes(' GMT') && now.endsWith(')');
}`;
  const zones = ['UTC', 'GMT', 'America/New_York', 'US/Eastern', 'Europe/London', 'Europe/Dublin', 'Asia/Kolkata',
    'Australia/Lord_Howe', 'Australia/Brisbane', 'Pacific/Chatham', 'Africa/Casablanca', 'Etc/GMT+5'];
  if (process.platform === 'win32') zones.push('PST', 'IST', 'GMT+05:30', 'GMT-0130', 'GMT+04:00:30', 'Invalid/Zone');
  const space = await matchesNodeIn(t, source, zones.map(TZ => ({ TZ, LC_ALL: 'en_US.UTF-8' })));
  if (process.platform !== 'win32') {
    const [result] = runRust(space.read('generated.rs'), dependencies(space), ['strings'], space.root,
      [{ TZ: 'UTC', LC_ALL: 'fr_FR.UTF-8' }]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /time zone names are unavailable for locale/u);
  }
});

test('Date comparisons, concatenation and joins evaluate operands before reading time', async t => {
  const source = `
function tick(d: Date): Date {
  d.setTime(d.getTime() + 1000);
  return d;
}
function suffix(d: Date): string {
  tick(d);
  return "|" + d.getTime();
}
function optional(d: Date | null | undefined, clock: Date): string {
  return d + suffix(clock);
}
class Clock {
  date = new Date(0);
  dates = [this.date, this.date];
  get next(): Date {
    this.date.setTime(3000);
    this.date = new Date(2000);
    return this.date;
  }
}
export function order(): string {
  const d = new Date(0);
  const alias = d;
  const out: string[] = [];
  out.push(String(d < tick(alias)), String(d >= tick(alias)));
  out.push(String(tick(d) > new Date(alias.setTime(-1))));
  out.push(String(d <= new Date(alias.setTime(NaN))));
  d.setTime(0);
  out.push(tick(d) + suffix(alias), optional(d, alias), optional(null, alias), optional(undefined, alias));
  const dates = [d, alias];
  out.push(dates.join(suffix(alias)), [tick(d), alias].join(suffix(d)));
  out.push(dates.join(String(dates.pop()!.setTime(9000))));
  out.push(String(d.getTime()));
  const clock = new Clock();
  out.push(String(clock.date > clock.next), String(clock.date.getTime()));
  out.push(clock.dates.join(suffix(clock.dates[0]!)));
  out.push(d + String(d.setTime(NaN)));
  return out.join("/");
}`;
  await matchesNodeIn(t, source, ['UTC', 'America/New_York'].map(TZ => ({ TZ, LC_ALL: 'en_US.UTF-8' })));
});

test('Date locale unions select regional patterns and fallback calendars at run time', async t => {
  await matchesNodeIn(t, `
function show(d: Date, locale: 'fr-CA' | 'ja-JP-u-ca-japanese' | 'fa-IR', first: 'zz-ZZ' | 'en-GB'): string {
  return [d.toLocaleDateString(locale, { dateStyle: 'full', timeZone: 'UTC' }),
    d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }),
    d.toLocaleString([first, locale], { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }),
    d.toLocaleDateString([first, 'en-GB'], { timeZone: 'UTC' })].join('|');
}
export function choices(): string {
  const out: string[] = [];
  for (const t of [0, Date.UTC(2019, 4, 1, 23, 4), NaN]) {
    const d = new Date(t);
    out.push(show(d, 'fr-CA', 'zz-ZZ'), show(d, 'ja-JP-u-ca-japanese', 'zz-ZZ'), show(d, 'fa-IR', 'en-GB'),
      d.toLocaleDateString(t === 0 ? 'de' : 'es', { timeZone: 'UTC' }));
  }
  return out.join('/');
}`, [{ TZ: 'UTC' }]);
});

test('Date locale choices evaluate once in order and validate later tags after a match', async t => {
  await matchesNodeIn(t, `
const trace: string[] = [];
function getDate(time: number): Date { trace.push('date'); return new Date(time); }
function first(): 'zz' | 'de' { trace.push('first'); return 'de'; }
function last(d: Date, invalid: boolean): 'bad_tag' | 'fr' {
  trace.push('last');
  if (d.getTime() === 0) d.setTime(86400000);
  return invalid ? 'bad_tag' : 'fr';
}
function choose(time: number, invalid: boolean): string {
  const d = getDate(time);
  try {
    return d.toLocaleDateString([first(), last(d, invalid), 'en'], { timeZone: 'UTC' });
  } catch (e) { return String(e); }
}
function asMessage(tag: 'en-u' | 'en-US'): string {
  try { return new Date(0).toLocaleTimeString(tag, { timeZone: 'UTC' }); }
  catch (e) { return (e instanceof RangeError ? 'range:' : 'other:') + String(e); }
}
export function checks(): string {
  return [choose(0, false), choose(0, true), choose(NaN, true), asMessage('en-u'), asMessage('en-US'), trace.join(',')].join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Date format options select runtime zones, styles, clocks, precision and calendars', async t => {
  await matchesNodeIn(t, `
function show(t: number, locale: 'fr' | 'en-GB', timeZone: 'America/New_York' | '+05:30',
    hour12: boolean, fractionalSecondDigits: 1 | 2 | 3,
    calendar: 'persian' | 'gregory', month: 'long' | '2-digit' | undefined): string {
  const d = new Date(t);
  return [d.toLocaleString(locale, { timeZone, dateStyle: hour12 ? 'short' : 'long', timeStyle: 'short', hour12 }),
    d.toLocaleDateString('en', { timeZone: 'UTC', calendar, year: 'numeric', month, day: '2-digit' }),
    d.toLocaleTimeString('en', { timeZone, hour: '2-digit', minute: 'numeric', second: '2-digit',
      fractionalSecondDigits, hour12 })].join('|');
}
export function choices(): string {
  const out: string[] = [];
  for (const t of [Date.UTC(2024, 2, 10, 6, 59, 59, 987), Date.UTC(2024, 2, 10, 7, 0, 0, 123), NaN]) {
    out.push(show(t, 'fr', 'America/New_York', false, 1, 'persian', 'long'),
      show(t, 'en-GB', '+05:30', true, 2, 'gregory', '2-digit'),
      show(t, 'en-GB', 'America/New_York', true, 3, 'gregory', undefined));
  }
  return out.join('/');
}`, [{ TZ: 'UTC' }]);
});

test('Date option expressions run in order even for invalid dates and invalid zone choices', async t => {
  await matchesNodeIn(t, `
const log: string[] = [];
function tag(): 'en-GB' | 'bad_tag' { log.push('locale'); return 'en-GB'; }
function zone(bad: boolean): 'UTC' | 'Asia/Unknown' { log.push('zone'); return bad ? 'Asia/Unknown' : 'UTC'; }
function style(d: Date): 'short' | 'long' {
  log.push('style');
  if (d.getTime() === 0) d.setTime(86400000);
  return 'long';
}
function format(t: number, bad: boolean): string {
  const d = new Date(t);
  try { return d.toLocaleDateString(tag(), { timeZone: zone(bad), dateStyle: style(d) }); }
  catch (e) { return (e instanceof RangeError ? 'range:' : 'other:') + String(e); }
}
function conflict(t: number, year: 'numeric' | undefined): string {
  const d = new Date(t);
  try { return d.toLocaleDateString('en', { dateStyle: 'medium', year, timeZone: 'UTC' }); }
  catch (e) { return (e instanceof TypeError ? 'type:' : 'other:') + String(e); }
}
export function checks(): string {
  return [format(0, false), format(0, true), format(NaN, true), log.join(','),
    conflict(0, undefined), conflict(0, 'numeric'), conflict(NaN, 'numeric')].join('|');
}`, [{ TZ: 'UTC' }]);
});

test('Date methods read stored option records, parameters, changed fields and omitted options', async t => {
  await matchesNodeIn(t, `
type Settings = { timeZone: 'UTC' | '+05:30'; dateStyle: 'short' | 'long'; timeStyle?: 'short'; hour12?: boolean };
const shared = { timeZone: 'UTC', year: 'numeric', month: 'long' } as const;
function display(d: Date, opts: Settings): string { return d.toLocaleString('en-GB', opts); }
function select(opts: Settings): 'fr' | 'en' { opts.hour12 = false; return 'fr'; }
function maybe(d: Date, opts?: { year: 'numeric' | '2-digit'; timeZone: 'UTC' }): string {
  return d.toLocaleDateString('fr', opts);
}
export function run(): string {
  const d = new Date(Date.UTC(2024, 8, 5, 23, 52));
  const stored = { timeStyle: 'medium', timeZone: 'UTC' } as const;
  const opts: Settings = { timeZone: 'UTC', dateStyle: 'short' };
  const out = [d.toLocaleTimeString('de', stored), d.toLocaleDateString('en', shared), display(d, opts), maybe(d)];
  opts.timeZone = '+05:30';
  opts.dateStyle = 'long';
  opts.timeStyle = 'short';
  opts.hour12 = true;
  out.push(display(d, opts), d.toLocaleString('en-GB', opts), d.toLocaleString(select(opts), opts),
    maybe(d, { year: '2-digit', timeZone: 'UTC' }), maybe(d, { year: 'numeric', timeZone: 'UTC' }));
  return out.join('|');
}`, [{ TZ: 'UTC' }, { TZ: 'America/New_York' }]);
});

test('Date option record factories evaluate once after locale expressions and before validation', async t => {
  await matchesNodeIn(t, `
type Settings = { timeZone: 'UTC' | 'Asia/Unknown'; month: 'long'; day: 'numeric' };
const trace: string[] = [];
function locale(bad: boolean): 'fr' | 'en-u' { trace.push('tag'); return bad ? 'en-u' : 'fr'; }
function options(d: Date, bad: boolean): Settings {
  trace.push('options');
  if (d.getTime() === 1) throw new Error('before validation');
  if (d.getTime() === 0) d.setTime(86400000);
  return { timeZone: bad ? 'Asia/Unknown' : 'UTC', month: 'long', day: 'numeric' };
}
function show(t: number, badTag: boolean, badZone: boolean): string {
  const d = new Date(t);
  try { return d.toLocaleDateString(locale(badTag), options(d, badZone)); }
  catch (e) { return String(e); }
}
export function run(): string {
  return [show(0, false, false), show(0, false, true), show(0, true, true), show(NaN, true, true),
    show(1, true, true), trace.join(',')].join('|');
}`, [{ TZ: 'UTC' }]);
});

// Without a locale (omitted, undefined or []) the methods use the host's default locale, one of
// every locale the program carries. Only Unix can change it here (Windows reads the user
// locale, not the environment).
const DEFAULT_LOCALE = `
export function defaults(): string {
  const out: string[] = [];
  for (const t of [0, Date.UTC(2024, 6, 4, 15, 5, 9), -1, NaN]) {
    const d = new Date(t);
    out.push(d.toLocaleString(), d.toLocaleDateString(), d.toLocaleTimeString(),
      d.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
      d.toLocaleString([], { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }),
      d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }));
  }
  return out.join('|');
}`;

test('Date locale methods without a locale use the default locale', async t => {
  await matchesNodeIn(t, DEFAULT_LOCALE, [{ TZ: 'UTC', LANG: 'en_US.UTF-8', LC_ALL: undefined, LC_MESSAGES: undefined },
    { TZ: 'America/New_York', LANG: 'C.UTF-8', LC_ALL: undefined, LC_MESSAGES: undefined },
    { TZ: 'Asia/Kolkata', LANG: undefined, LC_ALL: 'en', LC_MESSAGES: undefined },
    { TZ: 'Europe/Berlin', LANG: undefined, LC_ALL: 'de_DE.UTF-8', LC_MESSAGES: undefined },
    { TZ: 'Asia/Tokyo', LANG: undefined, LC_ALL: 'ja_JP.UTF-8', LC_MESSAGES: undefined }]);
});

// Intl.DateTimeFormat's format is the Date locale format of the same arguments, with
// toLocaleDateString's defaults, a number or Date argument and a RangeError for invalid times.
test('Intl.DateTimeFormat format matches Node for bound, chained and default-locale formats', async t => {
  await matchesNodeIn(t, `
const medium = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const plain = new Intl.DateTimeFormat();
export function formats(): string {
  const out: string[] = [];
  const german = new Intl.DateTimeFormat('de-DE', { weekday: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Tokyo' });
  const times = Intl.DateTimeFormat('en-GB', { timeStyle: 'short' });
  for (const t of [0, Date.UTC(2024, 1, 29, 23, 59, 30), -62198755200000, 8.64e15]) {
    const d = new Date(t);
    out.push(medium.format(d), german.format(t), plain.format(d), times.format(d),
      new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(d),
      new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(t));
  }
  out.push([0, 86400000].map(t => german.format(t)).join(','));
  for (const bad of [NaN, 8.64e15 + 1, Infinity]) {
    try { out.push(medium.format(bad)); } catch (e) { out.push(String(e)); }
    try { out.push(plain.format(new Date(bad))); } catch (e) { out.push(String(e)); }
  }
  return out.join('|');
}
function computed(zone: 'UTC' | '+05:30', style: 'short' | 'long'): string {
  const d = new Date(Date.UTC(2020, 6, 4, 12));
  return new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: style }).format(d);
}
export function choices(): string {
  return [computed('UTC', 'short'), computed('+05:30', 'long')].join('|');
}
`, [{ TZ: 'UTC' }, { TZ: 'America/New_York' }]);
});

test('Intl.DateTimeFormat outside format fails at conversion', async t => {
  await rejects(t, [
    ['resolved options of a value', 'export function g(z: "UTC" | "+01:00"): string { const f = new Intl.DateTimeFormat("en-US", { timeZone: z }); return f.resolvedOptions().timeZone; }', /needs a const formatter with literal locales/u],
    ['exported', 'export const f = new Intl.DateTimeFormat("en-US");', /cannot be exported/u],
    ['invalid option', 'const f = new Intl.DateTimeFormat("en-US", { timeZone: "Mars/Base" });\nexport function g(d: Date): string { return f.format(d); }', /Invalid Date locale options/u],
  ]);
});

test('Date operations requiring other locales or options fail at conversion', async t => {
  await rejects(t, [
    ['invalid numbering system', 'export function f(d: Date): string { return d.toLocaleDateString("en", { numberingSystem: "bad_tag" }); }', /Invalid Date locale options/u],
    ['unavailable locale', 'export function f(d: Date): string { return d.toLocaleString(["zz-ZZ"]); }', /Unsupported Date locale/u],
    ['null locale', 'export function f(d: Date): string { return d.toLocaleString(null as unknown as string); }', /locales chosen at run time are a string/u],
    ['invalid later tag', 'export function f(d: Date): string { return d.toLocaleString(["en", "bad_tag"]); }', /Invalid Date locale/u],
    ['missing fallback', 'export function f(d: Date, l: "de" | "zz-ZZ"): string { return d.toLocaleString(l); }', /available fallback/u],
    ['unknown zone', 'export function f(d: Date): string { return d.toLocaleString("en-GB", { timeZone: "Asia/Unknown" }); }', /Invalid Date locale options/u],
    ['invalid offset', 'export function f(d: Date): string { return d.toLocaleString("en-GB", { timeZone: "+24:00" }); }', /Invalid Date locale options/u],
    ['SystemV zone', 'export function f(d: Date): string { return d.toLocaleString("en-GB", { timeZone: "SystemV/PST8" }); }', /SystemV|Invalid Date locale options/u],
    ['generic zone name', 'export function f(d: Date): string { return d.toLocaleString("en-US", { timeZone: "Europe/Paris", timeZoneName: "shortGeneric" }); }', /time zone names require/u],
    ['local zone name', 'export function f(d: Date): string { return d.toLocaleTimeString("en-US", { timeStyle: "long" }); }', /time zone names require/u],
    ['invalid month', 'export function f(d: Date): string { return d.toLocaleString("en-US", { month: "bad" as "long" }); }', /Invalid Date locale options/u],
    ['invalid period', 'export function f(d: Date): string { return d.toLocaleString("en", { dayPeriod: "bad" as "long" }); }', /Invalid Date locale options/u],
    ['invalid precision', 'export function f(d: Date): string { return d.toLocaleString("en-US", { fractionalSecondDigits: 4 as 3 }); }', /Invalid Date locale options/u],
    ['mixed style', 'export function f(d: Date): string { return d.toLocaleString("en-US", { dateStyle: "full", year: "numeric" }); }', /Invalid Date locale options/u],
    ['unexpected time style', 'export function f(d: Date): string { return d.toLocaleDateString("en-US", { timeStyle: "short" }); }', /Invalid Date locale options/u],
    ['unexpected date style', 'export function f(d: Date): string { return d.toLocaleTimeString("en-US", { dateStyle: "short" }); }', /Invalid Date locale options/u],
  ]);
});

test('legacy date strings, ISO fallbacks and invalid inputs match Node', async t => {
  const cases = [
    '', ' ', 'not a date', '12:34', '2 January 2020', 'Jan 2 2020', 'Jan-02-20', 'jan2,2020', '2020 January 2',
    'Thu, 01 Jan 1970 00:00:00 GMT', 'Thu Jan 01 1970 10:00:00 GMT+1000 (Australian Eastern Standard Time)',
    'Sunday, 06-Nov-94 08:49:37 GMT', 'Sun Nov  6 08:49:37 1994', '04 DecFoo 1995', '04 De 1995', 'March 2024',
    '1/2/03', '31/12/2020', '2019/02/29', '1-2-49', '1-2-50', '1970,01,01', '2020.2.3', '2020-13-01',
    '2020-', '2020-01-', '-000000-01-02', '-000001-01-02 00:00', '0001-01-02 ', '2020-01-01Z',
    ' 2020-01-01T00:00Z', '2020-01-01T00:00Z ', '2020-01-01 24:00', '2020-01-01 24:00:00.001',
    '03/10/2024 02:30', '11/03/2024 1:30 AM', 'Oct 6 2024 02:15', 'Apr 7 2024 1:45',
    '2020-01-01\x00ignored', 'Jan\u00a02\u00a02020', 'Jan 2 2020 (a (nested) comment)', 'Jan 2 2020 (open',
    'Jan 2 2020)', 'Jan 2 2020 trailing', 'Jan 2 2020 12:34PM', '12::30 Jan 2 2020', 'Dec 1 1995 12:30.5',
    '1970-1-1 0:0:0.12345Z', 'Jan 2 2020 00:15 pm', 'Jan 2 2020 13:00 PM', 'Jan 2 2020 12:01 AM',
    'Jan 2 2020 12:01 PM', 'Jan 2 2020 1:02:03.004', 'Dec 31 1999 23:59:60', 'Nov 31 2000', 'Feb 32 2000',
    '2000-01-01 01:00 +400000:00', '2000-01-01 01:00 +700000:00', '99999999999999999999999999999999',
    ...['UT', 'UTC', 'GMT', 'Z', 'CDT', 'CST', 'EDT', 'EST', 'MDT', 'MST', 'PDT', 'PST', 'JST', 'GMT-5',
      '+0530', '-330', '-05:30', '+5:45', '+24:30', '+9999', '+12345', '+', '-'].map(zone => 'Jan 2 2020 03:04 ' + zone),
  ];
  for (const year of ['0', '1', '12', '13', '31', '32', '49', '50', '99', '100', '0001', '0000', '2024']) {
    cases.push(year, year + '/02/03', '02/03/' + year, 'Jan ' + year, year + '-02-03', year + '-02-03 ');
  }
  await matchesNodeIn(t, `
function iso(date: Date): string {
  return date.toISOString();
}
export function parsed(): string {
  const out: string[] = [];
  for (const text of ${JSON.stringify(cases)}) {
    const d = new Date(text);
    out.push(String(Date.parse(text)) + '/' + d.getTime());
    try { out.push(iso(d)); }
    catch (e) { out.push(e instanceof RangeError ? e.message : String(e)); }
  }
  return out.join('|');
}`, ['UTC', 'America/New_York', 'Australia/Lord_Howe', 'Asia/Kolkata'].map(TZ => ({ TZ })));
});

function evalJsModule(code) {
  const file = 'index.js';
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const pkg = { entry: file, modules: new Map([[file, { requires: new Map(), builtins: new Map() }]]) };
  const heap = evaluatePackage(pkg, () => source);
  const state = heap.modules.get(file);
  return { heap, state, exports: heap.exportsOf(file) };
}

test('compile-time JS evaluator supports deterministic Date APIs and UTC methods', () => {
  const { heap, state, exports } = evalJsModule(`
    'use strict';
    exports.typeOfDate = typeof Date;
    exports.globalSame = globalThis.Date === Date;
    exports.utcFull = Date.UTC(2024, 0, 15, 12, 30, 45, 500);
    exports.utcShortYear = Date.UTC(99, 0);
    exports.utcOneArg = Date.UTC(2024);
    exports.utcEmpty = Date.UTC();
    exports.parseDateOnly = Date.parse('2024-03-10');
    exports.parseZonedZ = Date.parse('2024-03-10T02:30:00Z');
    exports.parseOffsetColon = Date.parse('2024-03-10T02:30:00.123+05:30');
    exports.parseOffsetCompact = Date.parse('2024-03-10t02:30-0500');
    exports.parseExtendedPos = Date.parse('+010000-01-01');
    exports.parseExtendedNeg = Date.parse('-000001-01-01T00:00:00Z');

    const d = new Date(Date.UTC(2024, 2, 10, 7, 8, 9, 10));
    const copy = new Date(d);
    const fromIso = new Date('2024-03-10T07:08:09.010Z');
    const invalid = new Date(NaN);
    exports.isInstance = d instanceof Date && d instanceof Object && !(d instanceof Array);
    exports.distinctCopy = copy !== d && copy.getTime() === d.getTime() && fromIso.getTime() === d.getTime();
    exports.truthyInvalid = Boolean(invalid);
    exports.valueOfSame = d.valueOf() === d.getTime();
    exports.iso = d.toISOString();
    exports.utcStr = d.toUTCString();
    exports.gmtSame = d.toGMTString() === d.toUTCString();
    exports.jsonValid = d.toJSON();
    exports.jsonInvalid = invalid.toJSON();
    exports.invalidUtcStr = invalid.toUTCString();

    let invalidIsoError = '';
    try { invalid.toISOString(); } catch (e) { invalidIsoError = e instanceof RangeError ? e.name : 'other'; }
    exports.invalidIsoError = invalidIsoError;

    exports.utcParts = [
      d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCDay(),
      d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds(),
    ].join(',');

    copy.setUTCFullYear(2025, 11, 31);
    copy.setUTCHours(23, 59, 58, 999);
    exports.mutatedIso = copy.toISOString();
    exports.originalUnchanged = d.toISOString();

    const s = new Date(0);
    s.setUTCMonth(5, 20);
    s.setUTCDate(21);
    s.setUTCMinutes(15, 30, 45);
    s.setUTCSeconds(31, 46);
    s.setUTCMilliseconds(47);
    exports.setterIso = s.toISOString();
    exports.setTimeResult = s.setTime(123456);
    exports.setTimeUndefined = Number.isNaN(new Date(0).setUTCFullYear(2024, undefined));

    const earlier = new Date(1000);
    const later = new Date(5000);
    exports.numericOps = [+earlier, later - earlier, earlier < later, earlier <= later, later > earlier, later >= earlier, later / 1000, Number(earlier)].join('|');

    exports.rawDate = d;
  `);

  assert.equal(state.status, 'done', state.failure?.message);
  const read = key => exports.props.get(key).value;
  assert.equal(read('typeOfDate'), 'function');
  assert.equal(read('globalSame'), true);
  assert.equal(read('utcFull'), Date.UTC(2024, 0, 15, 12, 30, 45, 500));
  assert.equal(read('utcShortYear'), Date.UTC(99, 0));
  assert.equal(read('utcOneArg'), Date.UTC(2024));
  assert.ok(Number.isNaN(read('utcEmpty')));
  assert.equal(read('parseDateOnly'), Date.parse('2024-03-10'));
  assert.equal(read('parseZonedZ'), Date.parse('2024-03-10T02:30:00Z'));
  assert.equal(read('parseOffsetColon'), Date.parse('2024-03-10T02:30:00.123+05:30'));
  assert.equal(read('parseOffsetCompact'), Date.parse('2024-03-10t02:30-0500'));
  assert.equal(read('parseExtendedPos'), Date.parse('+010000-01-01'));
  assert.equal(read('parseExtendedNeg'), Date.parse('-000001-01-01T00:00:00Z'));
  assert.equal(read('isInstance'), true);
  assert.equal(read('distinctCopy'), true);
  assert.equal(read('truthyInvalid'), true);
  assert.equal(read('valueOfSame'), true);
  assert.equal(read('iso'), '2024-03-10T07:08:09.010Z');
  assert.equal(read('utcStr'), 'Sun, 10 Mar 2024 07:08:09 GMT');
  assert.equal(read('gmtSame'), true);
  assert.equal(read('jsonValid'), '2024-03-10T07:08:09.010Z');
  assert.equal(read('jsonInvalid'), null);
  assert.equal(read('invalidUtcStr'), 'Invalid Date');
  assert.equal(read('invalidIsoError'), 'RangeError');
  assert.equal(read('utcParts'), '2024,2,10,0,7,8,9,10');
  assert.equal(read('mutatedIso'), '2025-12-31T23:59:58.999Z');
  assert.equal(read('originalUnchanged'), '2024-03-10T07:08:09.010Z');
  assert.equal(read('setterIso'), '1970-06-21T00:15:31.047Z');
  assert.equal(read('setTimeResult'), 123456);
  assert.equal(read('setTimeUndefined'), true);
  assert.equal(read('numericOps'), '1000|4000|true|true|true|true|5|1000');

  assert.deepEqual(materialize(read('utcFull'), heap), { text: String(Date.UTC(2024, 0, 15, 12, 30, 45, 500)) });
  assert.deepEqual(materialize(read('iso'), heap), { text: '"2024-03-10T07:08:09.010Z"' });
  assert.deepEqual(materialize(read('rawDate'), heap), { error: 'a Date object' });
});

test('compile-time JS evaluator fails closed on non-deterministic and local-time Date operations', () => {
  const cases = [
    ['Date.now()', 'exports.x = Date.now();'],
    ['Date() without new', 'exports.x = Date();'],
    ['new Date() without arguments', 'exports.x = new Date().getTime();'],
    ['new Date(year, month)', 'exports.x = new Date(2024, 0, 1).getTime();'],
    ['Date.parse unzoned ISO datetime', "exports.x = Date.parse('2024-03-10T02:30:00');"],
    ['Date.parse local space datetime', "exports.x = Date.parse('2024-03-10 02:30');"],
    ['Date.parse legacy string', "exports.x = Date.parse('Jan 2 2020');"],
    ['Date.parse legacy GMT string', "exports.x = Date.parse('Thu, 01 Jan 1970 00:00:00 GMT');"],
    ['new Date unzoned ISO datetime', "exports.x = new Date('2024-03-10T02:30').getTime();"],
    ['new Date legacy string', "exports.x = new Date('Jan 2 2020').getTime();"],
    ['getFullYear', 'exports.x = new Date(0).getFullYear();'],
    ['getMonth', 'exports.x = new Date(0).getMonth();'],
    ['getDate', 'exports.x = new Date(0).getDate();'],
    ['getDay', 'exports.x = new Date(0).getDay();'],
    ['getHours', 'exports.x = new Date(0).getHours();'],
    ['getMinutes', 'exports.x = new Date(0).getMinutes();'],
    ['getSeconds', 'exports.x = new Date(0).getSeconds();'],
    ['getMilliseconds', 'exports.x = new Date(0).getMilliseconds();'],
    ['getTimezoneOffset', 'exports.x = new Date(0).getTimezoneOffset();'],
    ['setFullYear', 'exports.x = new Date(0).setFullYear(2025);'],
    ['setHours', 'exports.x = new Date(0).setHours(12);'],
    ['toString', 'exports.x = new Date(0).toString();'],
    ['toDateString', 'exports.x = new Date(0).toDateString();'],
    ['toTimeString', 'exports.x = new Date(0).toTimeString();'],
    ['toLocaleString', 'exports.x = new Date(0).toLocaleString();'],
    ['toLocaleDateString', 'exports.x = new Date(0).toLocaleDateString();'],
    ['toLocaleTimeString', 'exports.x = new Date(0).toLocaleTimeString();'],
    ['String(date)', 'exports.x = String(new Date(0));'],
    ['template stringification', 'exports.x = `${new Date(0)}`;'],
    ['plus stringification', "exports.x = new Date(0) + '';"],
  ];
  for (const [label, code] of cases) {
    const { state } = evalJsModule(code);
    assert.equal(state.status, 'failed', `${label} should fail closed`);
    assert.ok(state.failure?.message, `${label} should report a failure message`);
  }
});

// The host's time zone (no timeZone option) needs the jiff crate: the string comparison harness
// builds such a module with the Cargo dependencies its header lists, as the command line writes
// them to `generated.deps.toml`.
test('local-time date formatting through the string harness builds with its Cargo dependencies', async t => {
  await compareStrings(t, `
export function local(): string {
  const d = new Date(Date.UTC(2024, 0, 15, 12, 30));
  return [d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    d.toLocaleTimeString('en-GB'), d.getHours() >= 0 ? 'hours' : 'none'].join('|');
}`, ['local']);
});

test('short and long time zone names of named zones match Node through history', async t => {
  await matchesNodeIn(t, `
export function names(): string {
  const out: string[] = [];
  const times = [-7e12, -2.7e12, -1e12, -30000000000, 0, 57722400000, Date.UTC(2024, 0, 1), Date.UTC(2024, 6, 1),
    Date.UTC(2030, 10, 3, 5, 59, 59, 999), Date.UTC(2030, 10, 3, 6), Date.UTC(2040, 0), Date.UTC(2040, 6),
    Date.UTC(2087, 4), Date.UTC(2500, 6), NaN];
  const format = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', timeZoneName: 'short' });
  for (const t of times) {
    const d = new Date(t);
    if (isNaN(t)) {
      out.push(d.toLocaleString('en-US', { timeZone: 'Asia/Tokyo', timeZoneName: 'long' }));
      continue;
    }
    out.push(format.format(d));
    out.push(d.toLocaleString('en-US', { timeZone: 'America/New_York', timeZoneName: 'short' }));
    out.push(d.toLocaleTimeString('en-US', { timeZone: 'America/New_York', timeStyle: 'long' }));
    out.push(d.toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'full', timeStyle: 'full' }));
    out.push(d.toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin', timeZoneName: 'long' }));
    out.push(d.toLocaleString('de-DE', { timeZone: 'Australia/Lord_Howe', timeZoneName: 'long' }));
    out.push(d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', timeZoneName: 'long' }));
    out.push(d.toLocaleString('en-US', { timeZone: 'Africa/Casablanca', timeZoneName: 'long' }));
    out.push(d.toLocaleString('en-AU', { timeZone: 'Australia/Sydney', timeZoneName: 'short' }));
    out.push(d.toLocaleString('en-GB', { timeZone: '+00:00', timeStyle: 'full' }));
  }
  return out.join('\\n').replaceAll('\\u202f', ' ');
}
`, [{ TZ: 'Australia/Brisbane' }]);
});

// `TZ` values that are not IANA names as ICU matches them.
const UNNAMED = ['PST', 'Foo/Bar', 'asia/tokyo'];

test('the host time zone ID of resolvedOptions() matches Node', async t => {
  const space = await matchesNodeIn(t, `
export function zone(): string {
  const id: string = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  const options = Intl.DateTimeFormat('en-US').resolvedOptions();
  return [id, timeZone, options.timeZone, options.locale, new Date(0).getTimezoneOffset()].join(' ');
}
`, ['US/Pacific', 'Asia/Kolkata', 'Europe/Kyiv', 'Etc/UTC', 'GMT', 'UTC', 'EST', 'GMT+5:30', 'GMT-0330', undefined,
    ...(process.platform === 'win32' ? UNNAMED : [])].map(TZ => ({ TZ })));
  if (process.platform === 'win32') return;
  // Elsewhere ICU makes a zone of its own from the C library's offset for these, whose ID compiled
  // code does not know: reading it stops the program, and the offset alone still matches.
  const runs = runRust(space.read('generated.rs'), dependencies(space), ['zone'], space.root, UNNAMED.map(TZ => ({ TZ })));
  for (const [index, { status, stderr }] of runs.entries()) {
    assert.notEqual(status, 0, UNNAMED[index]);
    assert.match(stderr, /the ID of this host time zone is not known to compiled code; set TZ/u, UNNAMED[index]);
  }
  await matchesNodeIn(t, 'export const offset = (): number => new Date(0).getTimezoneOffset();', UNNAMED.map(TZ => ({ TZ })));
});

test('time zones given at run time are checked and formatted as in Node', async t => {
  await matchesNodeIn(t, `
const zones: string[] = ['America/New_York', 'europe/london', 'ASIA/KOLKATA', 'US/Pacific', '+05:30', '-0330', '+05', '−05:00', 'utc', 'GMT0', 'PST', 'pst',
  'US/Pacific-New', 'Etc/GMT+5', 'Europe/Kyiv', 'Asia/Calcutta', 'EST', 'GMT+5', 'Z', '05:30', '+24:00', '+5:30', '', 'UTC ', 'Factory', 'Etc/Unknown', 'Mars/Base', 'etc/gmt+05', 'Australia/Lord_Howe'];
interface User { zone?: string }
function show(d: Date, timeZone: string): string {
  try {
    return d.toLocaleString('en-US', { timeZone, timeZoneName: 'longOffset' });
  } catch (error) {
    return (error as Error).name + ': ' + (error as Error).message;
  }
}
function optional(d: Date, user: User): string {
  return d.toLocaleDateString('de-DE', { timeZone: user.zone, hour: 'numeric' });
}
let trace = '';
function pick(zone: string): string { trace += '<' + zone + '>'; return zone; }
export function main(): string {
  const out: string[] = [];
  for (const zone of zones) {
    for (const t of [0, Date.UTC(2024, 6, 1, 13), -5e12]) out.push(show(new Date(t), zone));
  }
  out.push(optional(new Date(0), {}), optional(new Date(0), { zone: 'Asia/Tokyo' }), optional(new Date(NaN), { zone: 'nope' }), show(new Date(NaN), 'nope'));
  const date = new Date(0);
  out.push(date.toLocaleTimeString('en-GB', { timeZone: pick('Asia/Tokyo') }), date.toLocaleString(undefined, { timeZone: pick('Europe/Paris') }), trace);
  const zone = zones[3];
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', timeZoneName: 'shortOffset' });
  out.push(format.format(date), format.format(1e12), format.formatToParts(0).map(p => p.value).join('|'));
  out.push(new Intl.DateTimeFormat('en-US', { timeZone: zone, day: 'numeric', month: 'short' }).formatRange(0, 1e9));
  try {
    const bad = new Intl.DateTimeFormat("en-US", { timeZone: pick("Nowhere"), dateStyle: "full" });
    out.push(bad.format(0));
  } catch (error) {
    out.push((error as Error).message);
  }
  for (const d of [new Date(0)]) out.push([...zones.slice(0, 3)].map(z => d.toLocaleDateString('en-US', { timeZone: z })).join(';'));
  return out.join('\\n').replaceAll('\\u202f', ' ').replaceAll('\\u2009', ' ');
}
export function inline(): string {
  const out: string[] = [];
  for (const zone of ['Asia/Tokyo', 'Nope', 'Europe/Paris']) {
    for (const t of [0, NaN]) {
      try {
        out.push(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit' }).format(t));
      } catch (error) {
        out.push((error as Error).message);
      }
    }
  }
  return out.join('\\n').replaceAll('\\u202f', ' ');
}
export function choice(): string {
  const out: string[] = [];
  const zones: ('UTC' | 'Mars/Base')[] = ['UTC', 'Mars/Base'];
  for (const z of zones) {
    try {
      out.push(new Intl.DateTimeFormat('en-US', { timeZone: z }).format(0));
    } catch (error) {
      out.push((error as Error).message);
    }
  }
  return out.join('\\n');
}
`, [{ TZ: 'Australia/Brisbane' }, { TZ: 'America/St_Johns' }]);
});

test('the iso8601 calendar matches Node', async t => {
  await matchesNodeIn(t, `
export function main(): string {
  const out: string[] = [];
  for (const t of [-8.64e15, -62198755200000, -14831769600000, -12219292800000, -1, 0, Date.UTC(2024, 8, 3, 13, 4, 5), 8.64e15]) {
    const d = new Date(t);
    out.push(d.toLocaleString('en-US', { calendar: 'iso8601', timeZone: 'UTC' }));
    out.push(d.toLocaleDateString('ja-JP', { calendar: 'iso8601', timeZone: 'UTC', dateStyle: 'full' }));
    out.push(d.toLocaleDateString('de', { calendar: 'iso8601', timeZone: 'Europe/Paris', dateStyle: 'medium' }));
    out.push(d.toLocaleDateString('sv-SE', { calendar: 'iso8601', timeZone: 'UTC' }));
  }
  return out.join('\\n');
}
`, [{ TZ: 'UTC' }]);
});

test('every zone of the bundled database has the offsets of Node.js’s ICU through history', async t => {
  // Factory is not a zone of ICU.
  const zones = Intl.supportedValuesOf('timeZone').concat('US/Eastern', 'Asia/Kolkata', 'Europe/Kyiv', 'America/Nuuk',
    'Europe/Amsterdam', 'Europe/Oslo', 'Atlantic/Reykjavik', 'America/Montreal', 'Asia/Rangoon', 'Pacific/Enderbury',
    'Europe/Belfast', 'Australia/LHI', 'Etc/GMT+12', 'Etc/GMT-14', 'EST', 'MST7MDT', 'US/Pacific-New', 'PST');
  await matchesNodeIn(t, `
const zones: string[] = ${JSON.stringify(zones)};
export function offsets(): string {
  const times: number[] = [-8.64e15, -5e13, 8e14, 8.64e15];
  for (let y = 1800; y < 2040; y += 2) times.push(Date.UTC(y, 3, 20), Date.UTC(y, 9, 20));
  const out: string[] = [];
  for (const timeZone of zones) {
    let hash = 0;
    for (const t of times) {
      const text = new Date(t).toLocaleString('en-US', { timeZone, timeZoneName: 'longOffset' });
      for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) % 1000000007;
    }
    out.push(timeZone + ' ' + String(hash));
  }
  return out.join(String.fromCharCode(10));
}
`, [{ TZ: 'UTC' }]);
});
