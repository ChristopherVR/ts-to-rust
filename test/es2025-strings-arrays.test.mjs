import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function regexpEscape(): string {
  const samples = [
    '',
    'abc',
    '012',
    '_abc',
    'a.b*c+d?e^f$g(h)i[j]k{l}m|n\\\\o/p',
    'hello world, - = < > # & ! % : ; @ ~ \\' \\x60 "',
    '\\t\\n\\v\\f\\r\\u00a0\\u1680\\u2000\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff',
    '😀test',
    '\\ud800_\\udfff',
  ];
  const escaped = samples.map(s => RegExp.escape(s));
  const re = new RegExp('^' + RegExp.escape('price: $10.50 (USD)') + '$');
  const matched = re.test('price: $10.50 (USD)') && !re.test('price: $10X50 (USD)');
  return escaped.join('|') + '|' + String(matched);
}

export function stringConcatAndTrim(): string {
  const base = '  hello  ';
  const parts = ['-', 'world', '!'];
  return [
    base.trimLeft(),
    base.trimRight(),
    'a'.concat(),
    'a'.concat('b', 'c'),
    'start'.concat(...parts, '?'),
  ].join('|');
}

export function arrayFlat(): string {
  const a1: number[] = [1, 2, 3];
  const a2: number[][] = [[1, 2], [], [3, 4]];
  const a3: number[][][] = [[[1], [2, 3]], [[], [4]]];
  const s2: string[][] = [['a', 'b'], ['c']];
  const copy = a2.flat(0);
  const f1 = a2.flat();
  const f1u = a2.flat(undefined);
  const f2 = a3.flat(2);
  const finf = a3.flat(Infinity);
  const fneg = a1.flat(-1);
  return [
    String(copy.length),
    f1.join(','),
    f1u.join(','),
    f2.join(','),
    finf.join(','),
    fneg.join(','),
    s2.flat().join(','),
  ].join('|');
}
`;

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    target: 'ESNext',
    module: 'ESNext',
    moduleResolution: 'Bundler',
  },
  include: ['*.ts'],
});

test('RegExp.escape, String.concat/trimLeft/trimRight, and Array.flat match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['regexpEscape', 'stringConcatAndTrim', 'arrayFlat'], {
    'tsconfig.json': TSCONFIG,
  });
});
