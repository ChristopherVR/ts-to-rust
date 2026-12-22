import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('supported values and locale lists of literals match Node', async t => {
  await compareStrings(t, `
export function lists(): string {
  const out: string[] = [];
  const zones = Intl.supportedValuesOf('timeZone');
  zones.push('changed');
  out.push(String(zones.length), zones.slice(0, 3).join(), Intl.supportedValuesOf('timeZone').length.toString());
  for (const list of [Intl.supportedValuesOf('calendar'), Intl.supportedValuesOf('collation'), Intl.supportedValuesOf('currency'),
    Intl.supportedValuesOf('numberingSystem'), Intl.supportedValuesOf('unit'),
    Intl.getCanonicalLocales(['EN-us', 'zh-hant-tw', 'en-US', 'iw']), Intl.getCanonicalLocales('de-de'), Intl.getCanonicalLocales(),
    Intl.DateTimeFormat.supportedLocalesOf(['de-DE', 'zz', 'fr-ca']), Intl.NumberFormat.supportedLocalesOf('en-US'),
    Intl.Collator.supportedLocalesOf(['sv', 'qq']), Intl.Segmenter.supportedLocalesOf([]), Intl.PluralRules.supportedLocalesOf('pl'),
    Intl.ListFormat.supportedLocalesOf(['ja-u-ca-japanese']), Intl.RelativeTimeFormat.supportedLocalesOf(['ar-EG']),
    Intl.DisplayNames.supportedLocalesOf(['th'])]) {
    out.push(list.join());
  }
  return out.join(';');
}
`, ['lists']);
});

test('Intl lists of computed arguments fail at conversion', async t => {
  await rejects(t, [
    ['runtime tag', 'export function f(tag: string): string { return Intl.getCanonicalLocales(tag).join(); }', /literal strings/u],
    ['invalid tag', 'export function f(): string { return Intl.getCanonicalLocales("a_b").join(); }', /Invalid Intl getCanonicalLocales/u],
    ['runtime key', 'export function f(key: "calendar" | "unit"): string { return Intl.supportedValuesOf(key).join(); }', /literal strings/u],
    ['options', 'export function f(): string { return Intl.DateTimeFormat.supportedLocalesOf("de", { localeMatcher: "lookup" }).join(); }', /one literal argument/u],
  ]);
});
