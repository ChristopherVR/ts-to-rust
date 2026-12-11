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
