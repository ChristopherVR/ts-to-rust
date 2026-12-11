import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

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

test('new RegExp of computed patterns fails at conversion', async t => {
  await rejects(t, [
    ['a computed pattern', 'export function f(p: string): boolean { return new RegExp(p).test("a"); }',
      /unsupported call/u],
  ]);
});
