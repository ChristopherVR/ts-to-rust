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

test('supported values and locale lists of computed arguments match Node', async t => {
  await compareStrings(t, `
function values(key: 'calendar' | 'collation' | 'currency' | 'numberingSystem' | 'timeZone' | 'unit'): string {
  const list = Intl.supportedValuesOf(key);
  list.push('changed');
  return list.length + ':' + list.slice(0, 40).join() + ':' + Intl.supportedValuesOf(key).length;
}
function shown(list: () => string[]): string {
  try {
    return '[' + list().join() + ']';
  } catch (error) {
    return (error as RangeError).name + ': ' + (error as RangeError).message;
  }
}
let order = '';
function noted(tags: string[]): string[] {
  order += tags.length;
  return tags;
}
export function keys(): string {
  return (['calendar', 'collation', 'currency', 'numberingSystem', 'timeZone', 'unit'] as const).map(values).join(';')
    + ';' + shown(() => { const bad: string = 'nope'; return Intl.supportedValuesOf(bad as 'unit'); });
}
export function canonical(): string {
  const tags = ['EN-us', 'zh-hant-tw', 'en-US', 'iw', 'und-x-a', 'cmn-hans-cn', 'sr-latn-rs-u-nu-latn-ca-gregory', 'i-klingon', 'art-lojban'];
  const listed = tags.map(tag => shown(() => Intl.getCanonicalLocales(tag)));
  for (const bad of ['', 'a_b', 'en-', 'x-private', 'de-DE-u', '123']) listed.push(shown(() => Intl.getCanonicalLocales(bad)));
  const none: string[] | undefined = tags.length > 99 ? tags : undefined;
  listed.push(shown(() => Intl.getCanonicalLocales(tags)), shown(() => Intl.getCanonicalLocales(none)),
    shown(() => { const mixed: string[] = ['de', 'bad tag', 'fr']; return Intl.getCanonicalLocales(mixed); }), shown(() => Intl.getCanonicalLocales(noted(['de-de']))), order);
  return listed.join(';');
}
export function supported(): string {
  const asked: string[] = ['de-DE', 'zz', 'FR-ca', 'en-US', 'qq', 'tlh', 'sv', 'ja-u-ca-japanese', 'ar-EG', 'zh-TW', 'sr-Cyrl-RS', 'de-DE'];
  const one: string = asked[0]!;
  return [
    shown(() => Intl.DateTimeFormat.supportedLocalesOf(asked)), shown(() => Intl.NumberFormat.supportedLocalesOf(one)),
    shown(() => Intl.Collator.supportedLocalesOf(asked)), shown(() => Intl.Segmenter.supportedLocalesOf(asked)),
    shown(() => Intl.PluralRules.supportedLocalesOf(asked)), shown(() => Intl.ListFormat.supportedLocalesOf(asked)),
    shown(() => Intl.RelativeTimeFormat.supportedLocalesOf(asked)), shown(() => Intl.DisplayNames.supportedLocalesOf(asked)),
    shown(() => Intl.NumberFormat.supportedLocalesOf(noted(['a_b']))), order,
  ].join(';');
}
`, ['keys', 'canonical', 'supported']);
});

test('Intl lists that cannot be computed fail at conversion', async t => {
  await rejects(t, [
    ['invalid tag', 'export function f(): string { return Intl.getCanonicalLocales("a_b").join(); }', /Invalid Intl getCanonicalLocales/u],
    ['spread tags', 'export function f(tags: string[]): string { return Intl.getCanonicalLocales([...tags]).join(); }', /locales chosen at run time/u],
    ['options', 'export function f(): string { return Intl.DateTimeFormat.supportedLocalesOf("de", { localeMatcher: "lookup" }).join(); }', /one literal argument/u],
  ]);
});
