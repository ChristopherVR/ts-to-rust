import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareStrings, workspace } from './support/compare.mjs';

// `new RegExp(pattern, flags)` of string literals is the regular expression literal with that
// pattern and those flags (the pattern is the string's value, so `/` needs no escape).
const SOURCE = `
const CONTROL = new RegExp('[\\\\u0000-\\\\u001f\\\\u007f]', 'u');
const SLASH = new RegExp('^a/b$');

export function constructed(): string {
  const words = new RegExp(\`(\\\\w+)-(\\\\d+)\`, 'g');
  return [CONTROL.test('ok'), CONTROL.test('a\\\\u0001'), SLASH.test('a/b'), SLASH.test('A/B'),
    new RegExp('a/b', 'i').test('xA/Bx')].join(',') + ' ' + 'x-1 y-22'.replace(words, '$2$1');
}
`;

test('new RegExp of string literals matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['constructed']);
});

test('module RegExp folds raw and cooked template fragments and preserves global state', async t => {
  const source = [
    "import { spaces, mode } from './fragments';",
    "const separators = new RegExp(`[^\\\\S${spaces}]+`, mode);",
    "const joiners = new RegExp(String.raw`[${spaces}\\t]`, 'g' + 'u');",
    "const word = new RegExp(String.raw`\\w+`, mode);",
    "export function count(): string {",
    "  const text = 'A\\u2009B \\u00a0C\\t𝄞';",
    "  return [[...text.replace(separators, '')].length, text.replace(joiners, '-').replace(/\\u00a0/g, '_'),",
    "    word.test('one two'), word.lastIndex, word.test('one two'), word.lastIndex,",
    "    word.test('one two'), word.lastIndex, word.flags].join('/');",
    "}",
  ].join('\n');
  await compareStrings(t, source, ['count'], {
    'fragments.ts': "export const spaces = String.raw`\\u1680\\u2000-\\u2004\\u2006-\\u200a\\u202f\\u205f`; export const mode = 'gu';",
  });
});

test('a bad module pattern and a read before initialization are refused', t => {
  const { write, compile } = workspace(t);
  for (const [source, reason] of [
    ["const p = '('; const re = new RegExp(p);", /invalid module RegExp/],
    ["const p = 'g'; const re = new RegExp('a', p + p);", /invalid module RegExp/],
    ["const re = new RegExp(p); const p = 'a';", /before its declaration|before being assigned|before its initialization/],
  ]) {
    write('entry.ts', source + " export function check(): boolean { return re.test('abc'); }");
    const result = compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
  }
});

// Computed patterns compile at run time; an invalid one throws V8's SyntaxError.
const COMPUTED = String.raw`
function attempt(pattern: string, flags: string): string {
  try {
    const re = new RegExp(pattern, flags);
    return re.source + '/' + re.flags;
  } catch (e) {
    return e instanceof Error ? e.name + ': ' + e.message : 'other';
  }
}

const CASES: [string, string][] = [
  ['(', ''], ['a)', ''], ['[b-a]', ''], ['a{2,1}', ''], ['\\', ''], ['*', ''], ['a**', ''], ['+a', 'u'],
  ['(?<n>a)(?<n>b)', ''], ['(?<n>a)|(?<n>b)', ''], ['\\k<x>(?<y>.)', ''], ['\\k<x>', ''], ['\\k<x>', 'u'],
  ['\\p{Foo}', 'u'], ['\\p{Foo}', ''], ['\\u{110000}', 'u'], ['a', 'gg'], ['a', 'x'], ['a', 'uv'], ['(?<a', ''],
  ['\\1(a)', 'u'], ['\\2(a)', 'u'], ['\\2(a)', ''], ['{', 'u'], ['{', ''], ['a{', ''], ['}', 'u'], [']', 'u'], [']', ''],
  ['(?i-i:a)', ''], ['(?ii:a)', ''], ['(?-:a)', ''], ['(?i:a)', 'i'], ['[\\d-z]', 'u'], ['[\\d-z]', ''], ['\\c', 'u'],
  ['\\c', ''], ['(?=a)*', 'u'], ['(?=a)*', ''], ['(?<=a)+', ''], ['a/b', ''], ['\n', ''], ['[/]', ''], ['', ''],
  ['\\-', 'u'], ['\\-', ''], ['\\q', 'u'], ['(?<𝒜>.)\\k<𝒜>', ''], ['(?<\\u0041>.)', 'u'], ['(?<a\\uD835\\uDC9C>.)', ''],
  ['[z-a]', 'i'], ['x{99999999999}', ''], ['x{2,99999999999}', ''], ['\\b+', ''], ['^*', ''], ['$+', 'u'],
  ['(?:a', ''], ['(?', ''], ['(?x)', ''], ['\\00', 'u'], ['\\01', ''], ['\\8', ''], ['\\8', 'u'], ['[\\8]', 'u'],
  ['\\p{Script=Greek}+', 'u'], ['\\p{General_Category=Lu}', 'u'], ['\\p{Lu', 'u'], ['\\P{RGI_Emoji}', 'u'],
];

export function syntaxErrors(): string {
  const out: string[] = [];
  for (const [pattern, flags] of CASES) out.push(attempt(pattern, flags));
  return out.join('\n');
}
`;

test('new RegExp of computed patterns matches JavaScript, including SyntaxErrors', async t => {
  await compareStrings(t, COMPUTED, ['syntaxErrors']);
});
