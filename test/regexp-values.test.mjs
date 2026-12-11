import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// RegExp objects as run-time values: shared handles with a lastIndex, compiled at run time
// from computed patterns by the same engine as literals.
const VALUES = String.raw`
const WORD = /\w+/g;
const STICKY = /a/y;
let counter = /x/g;

function matches(m: RegExpMatchArray | null): string {
  if (m === null) return 'null';
  const part = (value: string | undefined) => value === undefined ? 'u' : value;
  return m.length + ':' + part(m[0]) + '|' + part(m[1]) + '|' + part(m[2]);
}

export function execLoop(): string {
  const out: string[] = [];
  for (;;) {
    const m = WORD.exec('ab cd  ef');
    if (m === null) break;
    out.push(m[0] + '@' + m.index + '/' + WORD.lastIndex);
  }
  out.push(String(WORD.lastIndex));
  return out.join(',');
}

export function testAdvances(): string {
  const re = /o/g;
  const out: string[] = [];
  for (let i = 0; i < 4; i++) out.push(re.test('foo') + ':' + re.lastIndex);
  re.lastIndex = 10;
  out.push(re.test('foo') + ':' + re.lastIndex);
  re.lastIndex = -3;
  out.push(re.test('foo') + ':' + re.lastIndex);
  return out.join(',');
}

export function sticky(): string {
  const out: string[] = [];
  STICKY.lastIndex = 0;
  out.push(String(STICKY.test('aab')), String(STICKY.lastIndex));
  out.push(String(STICKY.test('aab')), String(STICKY.lastIndex));
  out.push(String(STICKY.test('aab')), String(STICKY.lastIndex));
  const y = /b/y;
  out.push(String('ab'.search(y)), String(y.lastIndex));
  y.lastIndex = 1;
  out.push(matches('ab'.match(y)), String(y.lastIndex));
  out.push('aba'.replace(/a/y, 'X'), 'baa'.replace(/a/y, 'X'));
  const gy = /a/gy;
  out.push('aaba'.replace(gy, 'X'), String('aaba'.match(gy)?.length));
  out.push('a,b,,c'.split(/,/y).join('|'));
  return out.join(' ');
}

export function shared(): string {
  const a = /x/g;
  const b = a;
  const other = /x/g;
  a.test('xx');
  const holder = { re: a };
  const out = [String(b.lastIndex), String(holder.re.lastIndex), String(a === b), String(a === other)];
  holder.re.lastIndex = 0;
  out.push(String(a.lastIndex));
  counter.test('x');
  out.push(String(counter.lastIndex));
  counter = /y/;
  out.push(counter.source);
  return out.join(',');
}

function first(re: RegExp, s: string): string {
  const m = re.exec(s);
  return m ? m[0] + ':' + re.lastIndex : 'none:' + re.lastIndex;
}

export function passed(): string {
  const re = /\d+/g;
  return [first(re, 'a1 b22 c333'), first(re, 'a1 b22 c333'), first(re, 'a1 b22 c333'), first(re, 'a1 b22 c333')].join(',');
}

export function properties(): string {
  const res = [/a/, /a/gimsuyd, new RegExp('a/b\nc', 'gi'), new RegExp(''), new RegExp('[/]'), /\//, new RegExp('\\/')];
  return res.map(re => re.source + ' ' + re.flags + ' ' + re.global + re.ignoreCase + re.multiline + re.dotAll
    + re.unicode + re.sticky + re.hasIndices + ' ' + re.lastIndex + ' ' + String(re) + ' ' + re.toString() + ' ' + re).join('\n');
}

export function computed(): string {
  const out: string[] = [];
  const cases: [string, string][] = [['a+', 'g'], ['(?<y>\\d{4})-(?<m>\\d\\d)', ''], ['\\p{L}+', 'u'], ['^b', 'mi'], ['.', 's']];
  for (const [pattern, flags] of cases) {
    const re = new RegExp(pattern, flags);
    out.push(re.source + '/' + re.flags + ':' + matches('xaa 2024-05 Ünï\nB\n'.match(re)));
  }
  const copy = new RegExp(WORD);
  const again = new RegExp(/b+/gi, 'y');
  out.push(copy.source + copy.flags + (copy === WORD) + again.flags + again.source);
  const named = new RegExp('(?<y>\\d{4})-(?<m>\\d\\d)').exec('on 2024-05');
  if (named) out.push(named.groups?.y + '/' + named.groups?.m + '/' + named.index);
  return out.join(' ');
}

export function stringMethods(): string {
  const out: string[] = [];
  const global = new RegExp('(a)(x)?', 'g');
  out.push(matches('banana'.match(global)), String(global.lastIndex));
  out.push(matches('banana'.match(new RegExp('(a)(x)?'))));
  out.push('banana'.search(new RegExp('n')) + '' + 'banana'.search(new RegExp('z')));
  out.push('banana'.replace(global, '[$1$2$&]'), 'banana'.replaceAll(global, "$'"));
  out.push('banana'.replace(new RegExp('(?<n>n)a'), '<$<n>>'));
  out.push('a1b22c'.replace(new RegExp('\\d+', 'g'), (m: string, offset: number, all: string) => m.length + '@' + offset + all.length));
  out.push('x-1 y-22'.replace(new RegExp('(\\w)-(\\d+)', 'g'), (m: string, w: string, d: string, at: number) => d + w + at));
  out.push('ab'.replace(new RegExp('(z)?b'), (m: string, z: string | undefined) => String(z)));
  out.push('a,b;c'.split(new RegExp('[,;]')).join('|'), 'a,b;c'.split(new RegExp('([,;])'), 3).join('|'));
  out.push('abc'.split(new RegExp('')).join('|'), ''.split(new RegExp('x')).length + '' + ''.split(new RegExp('')).length);
  const all: string[] = [];
  for (const m of 'a1b2c3'.matchAll(new RegExp('[a-z](\\d)', 'g'))) all.push(m[1] + '@' + m.index);
  out.push(all.join(','));
  const found = 'aXbX'.match('X');
  out.push(found ? found[0] + found.length : 'none', String('a.b'.search('.')));
  return out.join(' ');
}

export function unicodeAdvance(): string {
  const out: string[] = [];
  out.push('😀😀'.replace(/(?:)/gu, '-'), String('😀😀'.replace(/(?:)/g, '-').length));
  out.push('😀x'.split(/(?:)/u).length + ',' + '😀x'.split(/(?:)/).length);
  const re = /(?:)/gu;
  re.lastIndex = 1;
  const m = re.exec('😀');
  out.push((m ? m.index : -1) + ':' + re.lastIndex);
  const v = new RegExp('', 'gu');
  const indexes: number[] = [];
  for (const item of 'a😀b'.matchAll(v)) indexes.push(item.index);
  out.push(indexes.join(','));
  const big = /a/g;
  big.lastIndex = 2 ** 53;
  out.push(String(big.test('aaa')) + big.lastIndex);
  return out.join(' ');
}
`;

test('RegExp values match JavaScript', async t => {
  await compareStrings(t, VALUES, ['execLoop', 'testAdvances', 'sticky', 'shared', 'passed', 'properties', 'computed',
    'stringMethods', 'unicodeAdvance']);
});
