import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Match results: optional chains, computed indexes, named groups objects (also as the
// replacement function's last argument), match.indices with the d flag, global matches of
// static programs where a match is expected; assignments used as values (exec loops).
const MATCHES = String.raw`
export function chains(): string {
  const s = 'a1b22';
  const m = s.match(/(\d)(\d)?/);
  const re = new RegExp('(?<d>\\d)');
  return [String(s.match(/\d+/)?.index), m?.[1] ?? 'n', m?.[2] ?? 'n', String('x'.match(/y/)?.index), s.match(/(?<d>\d)/)?.groups?.d ?? 'n',
    String(s.match(re)?.index), s.match(re)?.[0] ?? 'n', re.exec('zz')?.[0] ?? 'none', String(m?.length)].join(',');
}
export function dynamicIndex(): string {
  const m = /(a)(b)?(c)/.exec('xac');
  const out: string[] = [];
  if (m) for (let i = -1; i <= m.length; i += 0.5) out.push(m[i] ?? 'u');
  const g = 'a1b2'.match(new RegExp('\\d', 'g'));
  if (g) for (let i = 0; i < g.length; i++) out.push(g[i] ?? 'u');
  return out.join(',');
}
export function groups(): string {
  const m = /(?<y>\d{4})-(?<m>\d\d)(?<x>z)?/.exec('on 2024-05');
  const g = /(?<y>\d{4})-(?<m>\d\d)/.exec('2024-05')?.groups;
  const r = new RegExp('(?<a>.)(?<b>.)').exec('xy')!.groups!;
  return [m?.groups?.y ?? 'u', m?.groups?.x ?? 'u', g ? (g['y'] ?? '') + g['m'] : 'none', (r['a'] ?? '') + r['b'] + Object.keys(r).join('')].join(',');
}
export function namedArg(): string {
  const swap = (all: string, y: string, mo: string, at: number, s: string, gs: Record<string, string>) => gs['m'] + '/' + gs['y'] + at + s.length + all.length + y + mo;
  const tag = (x: string) => '<' + x + '>';
  return ['2024-05 1999-12'.replace(/(?<y>\d+)-(?<m>\d+)/g, swap), '2024-05'.replace(new RegExp('(?<y>\\d+)-(?<m>\\d+)'), swap),
    'abc'.replace(/b/g, tag), 'abc'.replace(new RegExp('c'), tag), '2024-05'.replace(/(?<y>\d+)-(?<m>\d+)/, (a: string, b: string, c: string, d: number, e: string, f: Record<string, string>) => f['y'] ?? '?')].join('|');
}
export function indices(): string {
  const m = /(?<w>b)(x)?/d.exec('abc');
  const v = new RegExp('(?<w>c)', 'dg').exec('abc');
  if (!m || !v) return 'none';
  return [m.indices![0]!.join('-'), String(m.indices?.[1]?.[1]), String(m.indices![2] === undefined), String(m.indices?.groups?.w?.[0]), String(m.indices!.length),
    String(v.indices?.[1]?.[0]), String(v.indices!.groups!.w![1])].join(',');
}
`;

test('match reads, groups and indices match JavaScript', async t => {
  await compareStrings(t, MATCHES, ['chains', 'dynamicIndex', 'groups', 'namedArg', 'indices']);
});

const ASSIGNMENTS = String.raw`
export function execLoop(): string {
  const re = /\d+/g;
  const s = 'a1 b22 c333';
  let m: RegExpExecArray | null;
  const out: string[] = [];
  while ((m = re.exec(s)) !== null) out.push(m[0] + '@' + m.index + '/' + re.lastIndex);
  let n = 0;
  let k: number;
  while ((k = n++) < 3) out.push(String(k));
  let t = '';
  if ((t = s.slice(0, 2)) === 'a1') out.push(t);
  return out.join(',');
}
export function lastIndexExpr(): string {
  const re = /a/g;
  re.test('aa');
  const n = re.lastIndex * 10;
  return String(n) + String(re.lastIndex = 5) + re.lastIndex + (re.lastIndex = -1) + re.test('a') + re.lastIndex;
}
`;

test('assignments used as values and lastIndex writes match JavaScript', async t => {
  await compareStrings(t, ASSIGNMENTS, ['execLoop', 'lastIndexExpr']);
});

test('an array assigned and kept is the same array', t => compareStrings(t, `
export function kept(): string { let a: number[] = []; const b = (a = [1]); b.push(2); return String(a.length); }
export function chained(): string {
  let a: number[] = [], c: number[] = [];
  const b = (a = c = [1]);
  b.push(2);
  a.push(3);
  return [a.join(), b.join(), c.join(), String(a === c), String(b === a)].join('|');
}
`, ['kept', 'chained']));

test('assignments of function locals kept as values fail at conversion', t => {
  rejects(t, [
    ['a function local', 'export function f(): number { let g = (x: number) => x; const h = (x: number) => x + 1; return (g = h)(1); }',
      /function/u],
  ]);
});

// The v flag needs ES2024 (TypeScript rejects it for older targets).
const ES2024 = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2024', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

// Set operations, nested classes and strings, in literals and patterns compiled at run time
// (with V8's SyntaxErrors); under i a single character of \q{..} is kept case-folded, as V8 does.
const SETS = String.raw`
const INPUTS = ['abc', 'ABC', 'Kk\u212a', 'σΣς', 'xyz 123', '😀a', 'ab-AB', 'é', '', 'bcBC'];
function show(re: RegExp): string {
  const out: string[] = [];
  for (const s of INPUTS) {
    out.push(s.replace(re, '[$&]'));
    out.push(String(s.split(re).length));
    out.push(String(s.search(re)));
  }
  return out.join('|');
}
export function literals(): string {
  return [
    show(/[\p{L}--[a-z]]/gv),
    show(/[[a-z]&&[^aeiou]]/gv),
    show(/[\q{abc|ab|a}x]/gv),
    show(/[\q{ab|AB}]/giv),
    show(/[\q{K}]/giv),
    show(/[^\q{a}]/giv),
    show(/[\P{Ll}]/giv),
    show(/[^\P{Ll}]/gv),
    show(/[\w--\d]+/gv),
    show(/[\q{}a]/gv),
    show(/[[\q{bc}]&&[\q{bc|c}]]/giv),
    show(/^[\d\-\&]+$/v),
    show(/\P{Lu}/giv),
    show(/./gv),
  ].join('\n');
}
export function dynamic(): string {
  const patterns = ['[\\p{L}--[a-z]]', '[\\q{abc|ab|a}x]', '[\\q{K}]', '[^\\P{Ll}]', '[a&&&b]', '[^\\q{ab}]', '[a-z--b-c]'];
  const out: string[] = [];
  for (const p of patterns) {
    for (const f of ['gv', 'giv']) {
      try {
        out.push(show(new RegExp(p, f)));
      } catch (e) {
        out.push(e instanceof SyntaxError ? e.message : 'other');
      }
    }
  }
  return out.join('\n');
}
export function flagsOf(): string {
  const re = /[a]/v;
  return re.flags + re.unicodeSets + re.unicode + re.source;
}
`;

test('the v flag matches JavaScript', async t => {
  await compareStrings(t, SETS, ['literals', 'dynamic', 'flagsOf'], { 'tsconfig.json': ES2024 });
});


// The array a global match of a literal returns, passed where a match is expected.
const INTEROP = String.raw`
function first(m: RegExpMatchArray | null): string { return m ? m[0] + ':' + m.length : 'none'; }
export function interop(): string {
  const s = 'a1b22c333';
  const all = s.match(/\d+/g);
  const one = s.match(/\d+/);
  return [first(all), first(one), first(s.match(/x/g)), String(all?.length), (all ?? ['-']).join('+')].join(',');
}
`;

test('global literal matches pass as matches', async t => {
  await compareStrings(t, INTEROP, ['interop']);
});

// Groups and indices that are undefined: a group that did not take part, the list of a global
// match, indices without the d flag; duplicate names in different alternatives (ES2025).
const UNDEFINED = String.raw`
export function groupsUndefined(): string {
  const m = 'b'.match(/(?<a>a)?(?<b>b)/);
  const g = m?.groups;
  const out: string[] = [];
  if (g) {
    out.push(String(g['a']), String(g['b']), String('a' in g), Object.keys(g).join(','), String(g.a === undefined));
  }
  const re = new RegExp('(?<x>x)|(?<y>y)', 'g');
  for (const mm of 'xy'.matchAll(re)) {
    const gg = mm.groups;
    out.push(gg ? (gg['x'] ?? '-') + (gg['y'] ?? '-') : 'none');
  }
  return out.join('|');
}
export function groupsArgument(): string {
  const a = 'ab'.replace(/(?<p>a)|(?<q>b)/g, (all: string, p: string | undefined, q: string | undefined, at: number, s: string, gs: Record<string, string | undefined>) => '[' + (gs['p'] ?? '-') + (gs['q'] ?? '-') + ']');
  const re = new RegExp('(?<p>a)|(?<q>b)', 'g');
  const b = 'ab'.replace(re, (all: string, p: string | undefined, q: string | undefined, at: number, s: string, gs: Record<string, string | undefined>) => '<' + (gs['p'] ?? '-') + (gs['q'] ?? '-') + '>');
  return a + b;
}
export function listUndefined(): string {
  const re = new RegExp('a', 'g');
  const m = 'aXa'.match(re);
  return [String(m?.index), String(m?.groups === undefined), String(m?.length)].join(',');
}
export function indicesWithout(): string {
  const m = /(a)(b)?/.exec('xa');
  const d = /(a)(b)?/d.exec('xa');
  return [String(m?.indices?.[0]?.join('-')), String(m?.indices?.length), String(d?.indices?.[1]?.join('-')), String(d?.indices?.[2] === undefined), String(d?.indices?.length), String(m?.indices?.groups?.x === undefined)].join(';');
}
export function duplicateNames(): string {
  const r1 = /(?<n>a)|(?<n>b)/;
  const r2 = new RegExp('(?:(?<n>c)|d)(?:e|(?<n>f))\\k<n>');
  const out = [String('b'.match(r1)?.groups?.['n']), String('a'.match(r1)?.groups?.n), String(r2.exec('dff')?.groups?.['n']), String(r2.test('dfe'))];
  out.push('xb'.replace(/(?<n>a)|(?<n>b)/, '[$<n>]'), String(/(?:(?<n>a)|(?<n>b))\k<n>/.test('bb')));
  return out.join(',');
}
`;

test('undefined groups, indices and indexes and duplicate group names match JavaScript', async t => {
  await compareStrings(t, UNDEFINED, ['groupsUndefined', 'groupsArgument', 'listUndefined', 'indicesWithout', 'duplicateNames']);
});

// The properties of strings of the v flag, in literals (compiled at run time) and patterns.
const EMOJI = String.raw`
function at(text: string, marker: string): string {
  return text.indexOf(marker) + ':' + text.lastIndexOf(marker) + ':' + text.length;
}
const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
const SAMPLE = 'a' + FAMILY + 'b\u{1F1FA}\u{1F1F8}c#\uFE0F\u20E3d\u{1F44D}\u{1F3FD}e\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}f\u2764\uFE0Fg\u263Ah\u{1F600}';
export function literals(): string {
  const all: string[] = [];
  for (const m of SAMPLE.matchAll(/\p{RGI_Emoji}/gv)) all.push(m[0]);
  const parts = [String(all.length), at(SAMPLE.replace(/\p{RGI_Emoji_Flag_Sequence}/gv, '<F>'), '<F>'), at(SAMPLE.replace(/[\p{Emoji_Keycap_Sequence}\p{RGI_Emoji_Tag_Sequence}]/gv, '<K>'), '<K>'),
    String(SAMPLE.split(/\p{RGI_Emoji_ZWJ_Sequence}/v).length), String(/^\p{Basic_Emoji}$/v.test('\u263A')), String(/^\p{Basic_Emoji}$/v.test('\u2764\uFE0F')),
    String(SAMPLE.replace(/\p{RGI_Emoji_Modifier_Sequence}/gv, '<M>').length), String(/^[\p{RGI_Emoji}--\q{\u{1F600}}]$/v.test('\u{1F600}'))];
  return parts.join('|') + all.map(e => e.length).join(',');
}
export function dynamic(name: string, flags: string): string {
  const re = new RegExp('\\p{' + name + '}', flags);
  const found: string[] = [];
  for (const m of SAMPLE.matchAll(re)) found.push(m.index + ':' + m[0].length);
  return found.join(',');
}
export function dynamicAll(): string {
  return ['RGI_Emoji', 'Basic_Emoji', 'Emoji_Keycap_Sequence', 'RGI_Emoji_Modifier_Sequence', 'RGI_Emoji_Flag_Sequence', 'RGI_Emoji_Tag_Sequence', 'RGI_Emoji_ZWJ_Sequence']
    .map(name => dynamic(name, 'gv') + '/' + dynamic(name, 'gvi')).join(' ');
}
export function errors(): string {
  const out: string[] = [];
  for (const p of ['\\P{RGI_Emoji}', '[^\\p{RGI_Emoji}]', '\\p{RGI_Emoji}', '[\\p{RGI_Emoji}&&\\p{Basic_Emoji}]', '\\p{rgi_emoji}', '[^[\\p{RGI_Emoji}--\\q{x}]]']) {
    for (const f of ['v', 'u']) {
      try {
        const re = new RegExp(p, f);
        out.push('ok' + re.source.length);
      } catch (e) {
        out.push(e instanceof Error ? e.name + ':' + e.message : 'x');
      }
    }
  }
  return out.join('\n');
}
`;

test('properties of strings match JavaScript', async t => {
  await compareStrings(t, EMOJI, ['literals', 'dynamicAll', 'errors'], { 'tsconfig.json': ES2024 });
});

// Assignments as values of collections and shared cells; function parameters and throwing
// functions as replacements; regex errors caught in a caller, without a try where they occur.
const VALUES = String.raw`
export function collections(): string {
  const source: number[][] = [[1, 2], [3], [], [4, 5, 6]];
  let row: number[] = [];
  let i = 0;
  const out: number[] = [];
  while ((row = source[i++] ?? []).length > 0) out.push(row.length);
  let set = new Set<number>();
  if ((set = new Set([1, 2, 2])).size > 1) out.push(set.size);
  if ((set = new Set<number>()).has(1)) out.push(-1);
  let names: string[] = [];
  const first = (names = ['x', 'y'])[0] ?? '';
  return out.join(',') + first + names.length;
}
export function cells(): string {
  let count = 0;
  let label = 'a';
  const bump = () => { count += 1; label += '!'; };
  bump();
  const seen = (count = 10) + 1;
  const text = (label = 'z') + label;
  bump();
  return [String(seen), String(count), text, label].join(',');
}
function shout(s: string): string { return s.toUpperCase(); }
function guarded(s: string): string {
  if (s === 'x') throw new Error('no x');
  return '[' + s + ']';
}
export function viaParam(f: (s: string) => string, input: string): string {
  return input.replace(/[a-z]/g, f) + input.replace(new RegExp('b', 'g'), f);
}
export function params(): string {
  return viaParam(shout, 'abc') + viaParam(s => s + s, 'ab');
}
export function throwing(input: string): string {
  try {
    return input.replace(/[a-z]/g, guarded) + input.replace(new RegExp('[a-z]', 'g'), (s: string) => { if (s === 'y') throw new RangeError('y!'); return s; });
  } catch (e) {
    return e instanceof Error ? e.name + ':' + e.message : 'other';
  }
}
export function throwingAll(): string {
  return [throwing('ab'), throwing('axb'), throwing('ayb')].join('|');
}
export function uncaught(input: string): string {
  return input.replace(/q/g, guarded);
}
export function syntax(p: string): string {
  try {
    return new RegExp(p).source;
  } catch (e) {
    return e instanceof SyntaxError ? 'SyntaxError:' + e.message : 'other';
  }
}
function compile(p: string): RegExp {
  return new RegExp(p, 'g');
}
export function outside(): string {
  try {
    return compile('(').source;
  } catch (e) {
    return e instanceof Error ? e.name + ':' + e.message : 'other';
  }
}
export function errorsAll(): string {
  return [syntax('a('), syntax('[b-a]'), syntax('ok'), outside(), uncaught('qq')].join('|');
}
`;

test('assignments, replacement functions and regex errors match JavaScript', async t => {
  await compareStrings(t, VALUES, ['collections', 'cells', 'params', 'throwingAll', 'errorsAll']);
});
