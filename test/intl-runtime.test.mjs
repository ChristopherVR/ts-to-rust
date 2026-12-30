// Locales chosen when the program runs (src/intl-runtime.mjs): numbers, plural forms, lists,
// relative times and display names in every locale Node.js has, the default locale, the forms of
// the locales argument, and the errors of tags that are not well formed, compared with Node.
import { test } from 'node:test';
import { availableLocales } from '../src/intl-locales.mjs';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

// Non-ASCII characters as \u escapes, so both sides print them alike.
const ASCII = `/// <reference lib="es2023.intl" />
function ascii(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code < 0x7f && code >= 0x20 ? text.charAt(i) : '\\\\u' + code.toString(16).padStart(4, '0');
  }
  return out;
}
// A locale's formats as one number, where all of them would be too much output.
function digest(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  return hash;
}
`;

// Every locale of a constructor, then tags it falls back from and extensions it reads.
function locales(kind, without = []) {
  return JSON.stringify([...availableLocales(kind).filter(tag => !without.includes(tag)), 'de-XX', 'en-Latn-DE', 'zh-TW', 'zh-Hant-TW-u-co-stroke', 'AR-eg',
    'ar-EG-u-nu-latn', 'en-u-nu-arab', 'fa-u-nu-latn', 'bn-u-nu-arabext', 'iw', 'in-ID', 'mo', 'sh-Cyrl', 'cmn', 'xx-YY',
    'und', 'no-NO', 'en-US-u-va-posix']);
}

test('numbers format in every locale known only at run time as Node.js formats them', async t => {
  await compareStrings(t, ASCII + `
const LOCALES: string[] = ${locales('NumberFormat')};
const VALUES = [0, -0, 1, -1, 2, 5, 1234.5678, -9876543.21, 1e6, 21, 101, 0.125, 1e21, NaN, -Infinity, 123456789012];
export function decimal(): string {
  return ascii(LOCALES.map(locale => locale + ':' + VALUES.map(value => value.toLocaleString(locale)).join(';')).join('|'));
}
export function styles(): string {
  return ascii(LOCALES.map(locale => {
    const percent = new Intl.NumberFormat(locale, { style: 'percent' });
    const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
    const compact = new Intl.NumberFormat(locale, { notation: 'compact', compactDisplay: 'long' });
    return [percent.format(10), percent.format(-0.5), money.format(1), money.format(-1234567.5), compact.format(1000),
      compact.format(1234567), compact.format(2e9), compact.format(-48806)].join(';');
  }).join('|'));
}
export function units(): string {
  return ascii(LOCALES.map(locale => [1, 2, 3.5, 1000].map(value =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: 'kilometer-per-hour', unitDisplay: 'long' }).format(value)).join(';')).join('|'));
}
`, ['decimal', 'styles', 'units']);
});

test('plural rules, lists, relative times and display names take locales known only at run time', async t => {
  await compareStrings(t, ASCII + `
const PLURAL: string[] = ${locales('PluralRules')};
const LIST: string[] = ${locales('ListFormat')};
const RELATIVE: string[] = ${locales('RelativeTimeFormat')};
const NAMES: string[] = ${locales('DisplayNames')};
export function plurals(): string {
  return PLURAL.map(locale => {
    const cardinal = new Intl.PluralRules(locale);
    const ordinal = new Intl.PluralRules(locale, { type: 'ordinal' });
    return locale + ':' + [0, 1, 2, 3, 4, 5, 11, 21, 22, 23, 100, 101, 1000000, 0.5, 1.5].map(n => cardinal.select(n) + ',' + ordinal.select(n)).join(';');
  }).join('|');
}
export function lists(): string {
  return ascii(LIST.map(locale => {
    const and = new Intl.ListFormat(locale);
    const or = new Intl.ListFormat(locale, { type: 'disjunction', style: 'short' });
    const inputs: string[][] = [[], ['a'], ['a', 'b'], ['a', 'i', 'o'], ['x', 'y', 'z', 'iq']];
    return inputs.map(items => and.format(items) + ';' + or.format(items)).join(';');
  }).join('|'));
}
export function relative(): string {
  return ascii(RELATIVE.map(locale => {
    const auto = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    return [-2, -1, -0.1, 0, 1, 2, 5, 1234.5].map(n => auto.format(n, 'day') + ';' + auto.format(n, 'second') + ';' + auto.format(n, 'year')).join(';');
  }).join('|'));
}
export function names(): string {
  return ascii(NAMES.map(locale => {
    const region = new Intl.DisplayNames(locale, { type: 'region' });
    const currency = new Intl.DisplayNames(locale, { type: 'currency' });
    return ['DE', 'US', 'JP', '001', 'ZZ'].map(code => region.of(code)).join(';') + ';' + ['EUR', 'usd', 'XYZ'].map(code => currency.of(code)).join(';');
  }).join('|'));
}
`, ['plurals', 'lists', 'relative', 'names']);
});

test('the default locale, the forms of a locales argument and invalid tags behave as in Node.js', async t => {
  await compareStrings(t, ASCII + `
function shown(locale: string): string {
  try {
    return (1234567.891).toLocaleString(locale);
  } catch (error) {
    return error instanceof RangeError ? error.message : 'other';
  }
}
export function tags(): string {
  return ascii(['de', '', 'en_US', 'e', 'en-', 'toolongtag123', 'de-DE-u-nu-latn-x-a', 'DE-ch', 'i-klingon', 'x-a',
    'en-u', 'de-1901-1901', 'zh-hans-CN', 'aa-BB-cc'].map(shown).join('|'));
}
function any(n: number, locales?: string | string[]): string {
  return n.toLocaleString(locales);
}
let calls = 0;
function next(): string {
  calls++;
  return calls > 1 ? 'fr' : 'de';
}
export function forms(): string {
  const list: string[] = ['zz', 'pl'];
  const out = [any(1.5), any(1.5, 'de'), any(1.5, []), any(1.5, ['qq', 'fr']), any(1.5, list)];
  out.push((2.5).toLocaleString([next(), next()]), String(calls), (1234).toLocaleString(), (0.25).toLocaleString(undefined, { style: 'percent' }));
  try {
    any(1, ['de', 'bad tag', 'also bad']);
  } catch (error) {
    out.push((error as RangeError).name, (error as RangeError).message);
  }
  return ascii(out.join('|'));
}
// A clock cycle the program names in a string literal.
export function clocks(): string {
  const locales: string[] = ['en-u-hc-h23', 'en-US', 'de-u-hc-h12', 'fr'];
  return ascii(locales.map(locale => new Date(Date.UTC(2024, 1, 29, 13, 5)).toLocaleString(locale, { timeZone: 'UTC' })).join('|'));
}
`, ['tags', 'forms', 'clocks']);
});

// (Dzongkha's medium date mixes two numbering systems, which stops a program that asks for it.)
test('dates format in every locale known only at run time as Node.js formats them', async t => {
  await compareStrings(t, ASCII + `
const LOCALES: string[] = ${locales('DateTimeFormat', ['dz', 'dz-BT'])};
const TIMES = [0, Date.UTC(2024, 8, 3, 3, 4, 5, 678), Date.UTC(2023, 11, 31, 23, 59, 59), Date.UTC(1969, 6, 20, 12, 0), -62198755200000];
export function methods(): string {
  return LOCALES.map(locale => locale + ':' + digest(TIMES.map(time => {
    const date = new Date(time);
    return [date.toLocaleString(locale, { timeZone: 'UTC' }), date.toLocaleDateString(locale, { timeZone: 'UTC' }),
      date.toLocaleTimeString(locale, { timeZone: 'UTC' })].join(';');
  }).join(';'))).join('|');
}
export function styles(): string {
  return LOCALES.map(locale => locale + ':' + digest(TIMES.map(time => [
    new Date(time).toLocaleString(locale, { dateStyle: 'full', timeStyle: 'long', timeZone: 'UTC' }),
    new Date(time).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'America/New_York' }),
    new Date(time).toLocaleString(locale, { weekday: 'short', month: 'short', hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }),
  ].join(';')).join(';'))).join('|');
}
export function formatters(): string {
  return LOCALES.map(locale => {
    const format = new Intl.DateTimeFormat(locale, { era: 'short', month: 'long', day: '2-digit', dayPeriod: 'short', hour: '2-digit', timeZone: 'UTC' });
    return locale + ':' + digest(TIMES.map(time => format.format(time) + ';'
      + format.formatToParts(time).map(part => part.type + '=' + part.value).join(',')).join(';'));
  }).join('|');
}
`, ['methods', 'styles', 'formatters']);
});

test('the default locale and invalid tags of dates behave as in Node.js', async t => {
  await compareStrings(t, ASCII + `
function shown(locale: string | undefined, time: number): string {
  try {
    return new Date(time).toLocaleDateString(locale, { timeZone: 'UTC' });
  } catch (error) {
    return error instanceof RangeError ? error.message : 'other';
  }
}
export function tags(): string {
  return ascii([undefined, 'de', 'en_US', 'bad tag', 'ja-JP-u-ca-japanese', 'th', 'fa-IR', 'ar-SA', 'de-u-ca-buddhist']
    .map(locale => shown(locale, 0) + ';' + shown(locale, NaN)).join('|'));
}
export function defaults(): string {
  const d = new Date(1234567890000);
  return ascii([d.toLocaleString(undefined, { timeZone: 'UTC' }), d.toLocaleDateString([], { timeZone: 'UTC' }),
    new Intl.DateTimeFormat(undefined, { timeZone: 'UTC' }).format(d)].join('|'));
}
`, ['tags', 'defaults']);
});

test('locales argument forms that are not supported fail at conversion', async t => {
  await rejects(t, [
    ['a list of optional strings', 'export function f(a: (string | undefined)[]): string { return (1).toLocaleString(a as never); }',
      /locales chosen at run time are a string, an array of strings or undefined/],
    ['a spread list', 'export function f(a: string[]): string { return (1).toLocaleString([...a]); }',
      /locales chosen at run time are a string, an array of strings or undefined/],
  ]);
});

test('collators and segmenters take locales known only at run time', async t => {
  await compareStrings(t, `
const WORDS = ['a', 'A', 'ä', 'z', 'Z', 'ö', 'o', 'oe', 'ae', 'æ', 'ø', 'å', 'aa', 'ch', 'c', 'h', 'i', 'I', 'ı', 'İ', 'ž', 'z2', 'z10',
  'é', 'e', 'f', 'll', 'ly', 'n', 'ñ', 'š', 's', 'x', 'đ', 'd', 'ng', 'co-op', 'coop', 'co op', '2', '10', 'ά', 'α', 'б', 'я', 'і', 'ь', 'あ', 'ア', '一', '中', '한', 'ก', 'เก'];
const LOCALES = ['en', 'de', 'de-u-co-phonebk', 'sv', 'da', 'nb', 'fi', 'es', 'es-u-co-trad', 'lt', 'lv', 'et', 'pl', 'cs', 'sk', 'hu', 'ro',
  'tr', 'az', 'hr', 'sr', 'uk', 'ru', 'bg', 'el', 'he', 'ar', 'fa', 'hi', 'bn', 'ja', 'ko', 'zh', 'zh-Hant', 'zh-u-co-stroke', 'zh-TW', 'vi',
  'is', 'fo', 'mt', 'cy', 'ga', 'fil', 'haw', 'yo', 'ig', 'ha', 'af', 'sq', 'mk', 'kk', 'ky', 'ta', 'te', 'ml', 'kn', 'gu', 'pa', 'ne', 'si',
  'ka', 'hy', 'am', 'my', 'km', 'lo', 'de-AT', 'de-XX', 'fr-CA', 'zh-HK', 'nb-NO', 'sr-RS', 'pa-IN', 'he-IL', 'DE-u-kn', 'en-u-kf-upper', 'da-u-kf-false',
  'de-u-co-nope', 'en-u-co-phonebk', 'sv-u-co-search', 'en-u-kn-false', 'zz', 'x-none'.slice(0, 0) + 'und'];
function sorted(locale: string): string {
  return WORDS.slice().sort((a, b) => a.localeCompare(b, locale)).join(' ');
}
function shown(run: () => string): string {
  try {
    return run();
  } catch (error) {
    return (error as RangeError).name + ': ' + (error as RangeError).message;
  }
}
export function compared(): string {
  return LOCALES.map(sorted).join('|');
}
export function options(): string {
  return LOCALES.filter((_, i) => i % 3 === 0).map(locale => {
    const base = new Intl.Collator(locale, { sensitivity: 'base' });
    const numeric = new Intl.Collator([locale, 'en'], { numeric: true, caseFirst: 'lower' });
    return WORDS.slice().sort(numeric.compare).join(' ') + ' ' + WORDS.filter(word => base.compare(word, 'A') === 0 || word.localeCompare('O', locale, { sensitivity: 'accent' }) === 0).join(' ');
  }).join('|');
}
export function defaults(): string {
  const collator = new Intl.Collator();
  return [WORDS.slice().sort((a, b) => a.localeCompare(b)).join(' '), WORDS.slice().sort(collator.compare).join(' '),
    String('a'.localeCompare('B', undefined, { sensitivity: 'base' })), String('a'.localeCompare('B', []))].join('|');
}
export function invalid(): string {
  return ['e', 'en_US', 'de-', 'de'].map(tag => shown(() => String('a'.localeCompare('b', tag)))).join('|') + ';'
    + ['', 'x-a'].map(tag => shown(() => String(new Intl.Collator(tag).compare('a', 'b')))).join('|');
}
export function segments(): string {
  const ascii = (part: string): string => part.replace(/[^ -~]/g, c => '#' + c.charCodeAt(0));
  const text = 'Hello, world! Dr. Smith went to Washington; he said: "No." Γεια σου; τι κάνεις? e.g. a.b 👨‍👩‍👧 é.';
  return ['en', 'de', 'el', 'ja', 'fi', 'sv', 'fr', 'en-US-u-va-posix', 'zz', 'th', 'zh-Hant'].map((locale: string) =>
    (['grapheme', 'word', 'sentence'] as const).map(granularity =>
      Array.from(new Intl.Segmenter(locale, { granularity }).segment(text), part => ascii(part.segment)).join('/')).join(';')).join('|');
}
`, ['compared', 'options', 'defaults', 'invalid', 'segments']);
});

// The objects of host APIs as conditions, and a cache of formatters by time zone.
test('Intl objects are truthy as conditions', async t => {
  await matchesNode(t, `const formatters = new Map<string, Intl.DateTimeFormat>();
let made = 0;
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    made++;
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' });
    formatters.set(zone, f);
  }
  return f;
}
function valid(zone: string): boolean {
  try { return Boolean(formatter(zone)); } catch { return false; }
}
class Key { id = 1; }
export function f(): string {
  const count = (): RegExp => { made += 10; return /a/; };
  const seen = [valid('UTC'), valid('Mars/Base'), valid('UTC'), !formatter('Asia/Tokyo'), made];
  if (count()) seen.push(made);
  return seen.join() + (new WeakMap<Key, string>() ? 'w' : '') + formatter('Asia/Tokyo').format(new Date(0));
}
`);
});

// Formatters and segmenters exported by a module, one chosen by whether the host has it and typed
// by what the program uses of it.
test('Intl objects exported between modules match JavaScript', async t => {
  await matchesNode(t, `import { seg, graphemes, count, plural, fallback } from './texts';
import * as text from './texts';
export function f(): string { let s = ''; for (const { segment, index } of seg.segment('ae\\u0301b')) s += segment.length + ':' + index + ','; return s + graphemes('xe\\u0301').length + count.format(1234.5) + text.count.format(1) + plural(1) + [...text.seg.segment('e\\u0301')].length + fallback('e\\u0301').length + (typeof Intl.Segmenter === 'function') + (typeof Intl.DateTimeFormat !== 'undefined' ? 'y' : 'n'); }
`, undefined, { 'texts.ts': `export const seg: { segment(text: string): Iterable<{ segment: string; index: number }> } =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : { segment: fallback };
export function fallback(text: string): { segment: string; index: number }[] { return Array.from(text.matchAll(/[^]/gu), m => ({ segment: m[0], index: m.index })); }
export function graphemes(text: string): string[] { return Array.from(seg.segment(text), p => p.segment); }
export const count = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2 });
const own = new Intl.PluralRules('en');
export function plural(n: number): string { return own.select(n); }
` });
});

// A formatter of a module is made anew where it is used as a value, which a comparison would tell.
test('comparing a formatter that a module holds fails at conversion', t => {
  const message = /comparing Intl formatters is unsupported where one is a constant of a module/u;
  return rejects(t, [
    ['strict equality', `export function f(): boolean { const o = { c: count }; return o.c === count; }`, message],
    ['Object.is', `export function f(): boolean { const o = { c: count }; return Object.is(o.c, count); }`, message],
    ['a type parameter', `const same = <T>(a: T, b: T): boolean => a === b;
export function f(): boolean { const o = { c: count }; return same(o.c, count); }`, message],
    ['a value that may be undefined', `const day = new Intl.DateTimeFormat('en-US');
export function f(): boolean { const o: { c?: Intl.DateTimeFormat } = { c: day }; return o.c !== day; }`, message],
  ], "const count = new Intl.NumberFormat('en-US');\n");
});
