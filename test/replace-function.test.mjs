import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// `replace` with a replacement function: JavaScript calls it with the match, the captures
// (undefined when a group did not take part), the offset and the whole string.
const SOURCE = `
export function escape(text: string): string {
  return text.replace(/[<>&]/g, ch => ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&amp;');
}

export function swap(text: string): string {
  return text.replace(/(\\w+)=(\\d*)(!)?/g, (whole: string, key: string, value: string, bang: string | undefined, offset: number, all: string) =>
    value + ':' + key + (bang === undefined ? '' : 'BANG') + '@' + offset + '/' + all.length + '[' + whole + ']');
}

export function first(text: string): string {
  return text.replace(/o/, (m: string, at: number) => '(' + m + at + ')');
}

export function literal(text: string): string {
  return text.replace('a.b', m => m.toUpperCase()) + '|' + text.replaceAll('a.b', (m: string, at: number) => '' + at)
    + '|' + 'xyz'.replaceAll('', (m: string, at: number) => '<' + at + '>');
}

export function counted(text: string): string {
  let calls = 0;
  const out = text.replace(/\\d/g, d => {
    calls++;
    return String(parseInt(d, 10) * 2);
  });
  return out + ' ' + calls;
}

export function dynamicString(text: string, pat: string, rep: string): string {
  return [
    text.replace(pat, rep),
    text.replaceAll(pat, rep),
    text.replace(pat, (m: string, at: number, whole: string) => '[' + m + '@' + at + '/' + whole.length + ']'),
    text.replaceAll(pat, (m: string, at: number) => '(' + m.toUpperCase() + '@' + at + ')'),
  ].join('|');
}

export function dynamicThrowing(text: string, pat: string): string {
  try {
    return text.replaceAll(pat, (m: string, at: number) => {
      if (at > 2) throw new Error('stop:' + m + ':' + at);
      return m.toUpperCase();
    });
  } catch (e) {
    return 'caught:' + (e instanceof Error ? e.message : String(e));
  }
}

export function run(): string {
  return escape('a<b>&c') + '\\n' + swap('x=1 y= zz=42! q') + '\\n' + first('foo boo') + '\\n' + first('nothing')
    + '\\n' + literal('a.b axb a.b') + '\\n' + literal('') + '\\n' + counted('a1b22c') + '\\n' + counted('none')
    + '\\n' + dynamicString('a.b axb a.b', 'a.b', '<$&|$\\x60|$\\x27|$$|$1>')
    + '\\n' + dynamicString('xyz', '', '-')
    + '\\n' + dynamicThrowing('ab ab ab', 'ab');
}
`;

test('replace with a function matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['run']);
});

// A group that takes no part is `undefined` whatever its parameter's type says.
test('captures typed string that take no part match JavaScript', t => compareStrings(t, `
export function run(): string { return 'xaxb'.replace(/(a)|b/g, (m: string, g: string) => g) + 'b'.replace(/(a)|b/g, (m: string, g: string) => g + '!') + 'b'.replace(/(a)|b/, (m: string, g: string) => g ? 'y' : 'n'); }
`, ['run']));

test('replace with a function fails closed', async t => {
  await rejects(t, [
    ['named groups argument',
      'export function f(s: string): string { return s.replace(/a/g, (m: string, at: number, all: string, groups: unknown) => m); }',
      /replacement function|unsupported/u],
  ]);
});
