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

const HELD = String.raw`
interface Rule { name: string; re: RegExp }
class Lexer {
  private re: RegExp;
  constructor(source: string) { this.re = new RegExp(source, 'y'); }
  next(s: string, at: number): string {
    this.re.lastIndex = at;
    const m = this.re.exec(s);
    return m ? m[0] : '';
  }
}
const RULES: Rule[] = [{ name: 'num', re: /\d+/y }, { name: 'id', re: /[a-z]+/y }];

export function rules(): string {
  const s = 'ab12cd';
  let at = 0;
  const out: string[] = [];
  while (at < s.length) {
    let matched = false;
    for (const rule of RULES) {
      rule.re.lastIndex = at;
      const m = rule.re.exec(s);
      if (m) { out.push(rule.name + ':' + m[0]); at = rule.re.lastIndex; matched = true; break; }
    }
    if (!matched) break;
  }
  const lexer = new Lexer('[a-z]+');
  out.push(lexer.next('xy12ab', 0), lexer.next('xy12ab', 4), lexer.next('xy12ab', 2) || '-');
  return out.join(' ');
}

export function typeErrors(): string {
  const out: string[] = [];
  const plain = new RegExp('a');
  try { out.push('aa'.replaceAll(plain, 'b')); } catch (e) { out.push(e instanceof TypeError ? 'TypeError: ' + e.message : 'x'); }
  try { let n = 0; for (const m of 'aa'.matchAll(plain)) n += m.length; out.push(String(n)); } catch (e) { out.push(e instanceof Error ? e.name + ': ' + e.message : 'x'); }
  try { out.push('aa'.replaceAll(plain, (m: string) => m + m)); } catch (e) { out.push(e instanceof Error ? e.name + ': ' + e.message : 'x'); }
  try { out.push(String(new RegExp('(', 'g').test('a'))); } catch (e) { out.push(e instanceof SyntaxError ? 'SE ' + e.message : 'x'); }
  return out.join(' | ');
}

function same(a: RegExp, b: RegExp): boolean { return a === b; }
export function identity(): string {
  const r = /q/;
  const o = { r };
  return [same(r, r), same(r, /q/), same(o.r, r), r !== new RegExp(r)].join(',');
}
`;

test('RegExp values held in records, classes and module data, and their TypeErrors, match JavaScript', async t => {
  await compareStrings(t, HELD, ['rules', 'typeErrors', 'identity']);
});

const RETURNED = String.raw`
export function noTry(): string { const p = '(' + ''; try { return 'x'; } finally { } }
function make(p: string): RegExp { return new RegExp(p, 'g'); }
export function viaFn(): string {
  try { return make('a').source + make('[').source; } catch (e) { return e instanceof Error ? e.message : '?'; }
}
export function mixed(): string {
  const parts: string[] = [];
  for (const p of ['a|b', '\\d+', '(?<x>z)']) { const re = make(p); parts.push(String('zab12'.replace(re, '_'))); }
  return parts.join(',');
}
`;

test('a RegExp compiled at run time and returned by a fallible function matches JavaScript', async t => {
  await compareStrings(t, RETURNED, ['noTry', 'viaFn', 'mixed']);
});

const CHOSEN = String.raw`
const ENCODE = /[\0-\x08]|_(?=x[\dA-Fa-f]{4}_)/gu;
const ENCODE_CR = /[\0-\x08\r]|_(?=x[\dA-Fa-f]{4}_)/gu;
const hex = (ch: string) => '_x' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '_';
function at(m: string, offset: number): string { return m + offset; }
const encode = (text: string, cr: boolean): string => text.replace(cr ? ENCODE_CR : ENCODE, hex);
export function xs(): string { return encode('a\u0001_x0041_\r', true) + '|' + encode('a\u0001\r', false) + '|' + 'abcb'.replace(new RegExp('b', 'g'), at); }
`;

test('a RegExp chosen at run time with a module function replacement matches JavaScript', async t => {
  await compareStrings(t, CHOSEN, ['xs']);
});

// `c ? /a/g : /b/` as a RegExp object: passed to string methods, with a lastIndex an `exec` loop
// reads and sets, and chosen by a condition that has effects or changes later.
const CHOICES = String.raw`
export const seg = (path: string, p: string): string[] => path.split(p === 'win32' ? /[\\/]/ : /\//);
const MODE = [1].length === 1; const M = MODE ? /q/g : /r/;
function pick(c: boolean): RegExp { return c ? /b+/g : /a/; }
export function f(): string {
  const s = 'a/b\\c/bb'; let n = 0; const c = (): boolean => { n++; return n % 2 === 0; };
  const m = s.match(c() ? /[ab]/g : /(c)/); const m2 = s.match(c() ? /[ab]/g : /(c)/);
  const show = (x: RegExpMatchArray | null): string => x ? x.length + (x[0] ?? '') + (x.index ?? 'u') : 'n';
  const all = [...s.matchAll(c() ? /b/g : /a|b/g)].map(x => x.index + x[0]).join('+');
  let flip = true; const late = flip ? /a/ : /b/; flip = false;
  const t = (c() ? /B/i : /z/).test(s); const e = (c() ? /B/ : /B/gi).exec(s);
  const g = n > 2 ? /b/g : /c/g; const seen: number[] = []; while (g.exec(s)) seen.push(g.lastIndex);
  return [seg(s, 'win32').join('|'), seg(s, 'x').join('|'), s.replace(c() ? /a/ : /b/, 'Z'), s.replace(c() ? /a/ : /b/g, x => x + '!'), show(m), show(m2),
    'aXbX'.replaceAll(c() ? /X/g : /b/g, 'm'), s.search(c() ? /b/ : /c/), n, all, late.test('a'), t, e?.index, seen.join('.'),
    M.test('q'), M.lastIndex, M.test('q'), pick(true).source, s.replace(pick(false), '-'), late.source].join(' ');
}
function qualifiers(k: string): string { const t = k === 'P' ? /"|\bPages\b/gi : /"|\bMasters\b/gi; const out: string[] = []; const s = 'a "q" pages x Masters PAGES';
 for (let m = t.exec(s); m; m = t.exec(s)) { if (m[0] === '"') { const e = s.indexOf('"', t.lastIndex); if (e === -1) break; t.lastIndex = e + 1; continue; } out.push(m[0] + m.index + ':' + t.lastIndex); } return out.join(); }
export function g(): string { return qualifiers('P') + ';' + qualifiers('M'); }
const G = /b/g; export function h(): string { const out: string[] = []; for (let i = 0; i < 4; i++) { const m = G.exec('abab'); out.push(m ? String(m.index) + G.lastIndex : 'n' + G.lastIndex); } G.lastIndex = 2; out.push(String(G.test('abab')), String(G.lastIndex)); return out.join(); }
export function spread(): string { const g: RegExp = new RegExp('b|c', 'g'); const s = 'abcb'; const o: string[] = []; for (const m of s.matchAll(g)) o.push(m[0] + m.index); return o.join() + [...s.matchAll(g)].length + Array.from(s.matchAll(g), m => m[0]).join(''); }
`;

test('a RegExp chosen among literals works wherever a RegExp does', async t => {
  await compareStrings(t, CHOICES, ['f', 'g', 'h', 'spread']);
});

// Module constants made from the source or flags of others, or by an expression of constants.
const MADE = String.raw`
const RTL = /([\u0590-\u060b]+)/u;
const ANY = new RegExp(RTL.source, 'u');
const J = new RegExp('^' + RTL.source + '|x$', 'i');
const W = new RegExp([RTL.source, 'x'].join('|'), RTL.flags + 'gy');
export const X = new RegExp(RTL);
export function f(): string {
  return [ANY.test('\u0591'), ANY.test('a'), J.test('X'), W.flags, W.exec('x')?.index, W.lastIndex, X.source.length, X.flags].join(' ');
}
`;

test('module RegExp constants made from other constants match JavaScript', async t => {
  await compareStrings(t, MADE, ['f']);
});
