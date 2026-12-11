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

test('assignments to collections and function locals used as values fail at conversion', t => {
  rejects(t, [
    ['an array local', 'export function f(): number { let a: number[] = []; let n = 0; if ((a = [1]).length > 0) n = 1; return n + a.length; }',
      /assignment used as a value/u],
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

test('properties of strings fail at conversion', t => {
  rejects(t, [
    ['RGI_Emoji', 'export function f(s: string): boolean { return new RegExp("\\\\p{RGI_Emoji}", "v").test(s); }', /property of strings/u],
  ]);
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
