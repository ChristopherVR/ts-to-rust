// Intl.Collator, localeCompare with locales or options, and Intl.Segmenter with grapheme and
// sentence granularity (ICU4X, native/src/host/icu.rs), compared with Node.js on random text
// with a fixed seed. scripts/icu-check.mjs runs the same programs over many more strings and
// every locale.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rejects } from './support/compare.mjs';
import { dependencies, matchesNode, runRust, workspace } from './support/host.mjs';
import { collationProgram, segmentationProgram } from './support/icu.mjs';

const OPTIONS = ['{}', "{ sensitivity: 'base' }", "{ sensitivity: 'accent' }", "{ sensitivity: 'case' }",
  "{ caseFirst: 'upper' }", "{ caseFirst: 'lower', usage: 'sort' }", '{ numeric: true }'];

test('Intl.Collator and localeCompare compare random strings as Node.js does', async t => {
  await matchesNode(t, collationProgram({ seed: 20261217, pairs: 300, options: OPTIONS,
    locales: ['en', 'de', 'de-u-co-phonebk', 'sv', 'da', 'es-u-co-trad', 'fr-CA', 'pl', 'tr', 'ru', 'zh', 'zh-u-co-stroke', 'ja', 'ko', 'ar', 'hi'] }));
});

test('Intl.Segmenter splits random text as Node.js does', async t => {
  await matchesNode(t, segmentationProgram({ seed: 20261217, texts: 250, locales: ['en', 'el', 'ja', 'de-CH'] }));
});

test('collators and segmenters as values, with resolvedOptions', async t => {
  await matchesNode(t, `
function order(collator: Intl.Collator, words: string[]): string {
  return [...words].sort(collator.compare).join(' ');
}
function pieces(segmenter: Intl.Segmenter, text: string): string {
  return Array.from(segmenter.segment(text), part => part.index + ':' + part.segment + ':' + part.input.length).join(' ');
}
const WORDS = ['résumé', 'resume', 'Resume', 'résume', 'RESUME', 'a', 'A', 'b', 'é', 'e', 'E', 'ä', 'z', 'ö', 'ß', 'ss', 'a10', 'a9'];
const de = new Intl.Collator('de-AT-u-co-phonebk', { caseFirst: 'lower' });
const sentences = new Intl.Segmenter('el', { granularity: 'sentence' });

export function collators(): string {
  const list = [new Intl.Collator('en'), new Intl.Collator('fr', { sensitivity: 'accent' }), new Intl.Collator(undefined, { sensitivity: 'case' }),
    new Intl.Collator('sv'), de, new Intl.Collator('en', { numeric: true }), new Intl.Collator('da')];
  return list.map(collator => order(collator, WORDS)).join('|') + '|' + [...WORDS].sort(new Intl.Collator('de').compare).join(' ');
}
export function chosen(): string {
  const out: string[] = [];
  for (const locale of ['de', 'sv', 'en-u-kf-upper'] as const) {
    for (const sensitivity of ['base', 'variant'] as const) {
      out.push(String(new Intl.Collator(locale, { sensitivity }).compare('ä', 'a')), String('ö'.localeCompare('z', locale, { sensitivity })));
    }
  }
  return out.join(',');
}
export function resolved(): string {
  return JSON.stringify(de.resolvedOptions()) + JSON.stringify(new Intl.Collator('zh-u-co-pinyin', { numeric: true }).resolvedOptions())
    + JSON.stringify(sentences.resolvedOptions()) + JSON.stringify(new Intl.Segmenter('el-GR').resolvedOptions())
    + new Intl.Collator('da').resolvedOptions().caseFirst;
}
export function segments(): string {
  const all = sentences.segment('Γεια σου; Τι κάνεις; Καλά. Mr. Smith left!  "OK." Yes');
  const out = [pieces(sentences, 'Γεια σου; Τι κάνεις; Καλά.'), pieces(new Intl.Segmenter('en'), 'e\\u0301👨‍👩‍👧🇿🇦x\\r\\n')];
  for (const at of [-1, 0, 3.7, 9, 10, 26, 100, NaN, Infinity, -Infinity]) out.push(at + '=' + (all.containing(at)?.segment ?? 'none'));
  out.push(String(all.containing()?.index), String([...new Intl.Segmenter('en').segment('')].length));
  for (const { segment, index } of all) out.push(index + segment);
  return out.join('|');
}
`);
});

test('segments hold no copy of the text in a program that never reads their input', async t => {
  const { space } = await matchesNode(t, `
function texts(segments: Intl.Segments): string[] {
  return Array.from(segments, part => part.segment);
}
export function long(): string {
  const segmenter = new Intl.Segmenter('en');
  const text = 'ab\u0301'.repeat(20000);
  let total = 0;
  for (const { index } of segmenter.segment(text)) total += index;
  const found = segmenter.segment(text).containing(7);
  return total + ' ' + texts(segmenter.segment('xyz')).join('-') + ' ' + found?.index + ' ' + found?.segment;
}
`);
  assert.doesNotMatch(space.read('generated.rs'), /input: __tsr_segment_input/u);
});

test('a numeric collator stops on digits other than ASCII, and a collator on unpaired surrogates', async t => {
  for (const [label, call, message] of [
    ['digits', "new Intl.Collator('en', { numeric: true }).compare(a, '\\u0661')", /numeric: true only compares text whose decimal digits are ASCII/u],
    ['surrogates', "a.localeCompare('\\ud800', 'en')", /does not compare text with unpaired surrogates/u],
  ]) {
    await t.test(label, () => {
      const space = workspace(t);
      space.write('entry.ts', `export function main(): string { const a = String(1); return String(${call}); }\n`);
      const converted = space.compile();
      assert.equal(converted.status, 0, converted.stderr);
      const result = runRust(space.read('generated.rs'), dependencies(space), ['main'], space.root);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
    });
  }
});

test('collations and segmentations ICU4X does not match fail at conversion', async t => {
  await rejects(t, [
    ['word', "export function f(a: string): number { return [...new Intl.Segmenter('en', { granularity: 'word' }).segment(a)].length; }\n",
      /word segmentation is not supported: ICU4X finds different word boundaries/u],
    ['search', "export function f(a: string, b: string): number { return new Intl.Collator('en', { usage: 'search' }).compare(a, b); }\n",
      /usage: 'search' is not supported: ICU4X orders Hangul jamo differently/u],
    ['ignorePunctuation', "export function f(a: string, b: string): number { return new Intl.Collator('en', { ignorePunctuation: true }).compare(a, b); }\n",
      /ignorePunctuation \(the default for Thai\) is not supported/u],
    ['Thai', "export function f(a: string, b: string): number { return a.localeCompare(b, 'th'); }\n", /ignorePunctuation \(the default for Thai\)/u],
    ['Marathi', "export function f(a: string, b: string): number { return a.localeCompare(b, 'mr-IN'); }\n",
      /ICU4X does not apply this language's tailoring of the conjunct ksha/u],
    ['emoji', "export function f(a: string, b: string): number { return new Intl.Collator('en-u-co-emoji').compare(a, b); }\n",
      /the emoji collation is not supported/u],
    ['segments as an array', "export function f(a: string): boolean { return Array.isArray(new Intl.Segmenter('en').segment(a)); }\n",
      /the segments of Intl.Segmenter.segment\(text\) can only be iterated/u],
  ]);
});
