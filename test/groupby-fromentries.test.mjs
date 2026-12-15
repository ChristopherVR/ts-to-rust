import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function mapGroupBy(): string {
  const nums = [1, 2, 3, 4, 5, 6];
  const byParity = Map.groupBy(nums, (n, i) => (n + i) % 2 === 0 ? 'even' : 'odd');
  const byNum = Map.groupBy(['a', 'bb', 'c', 'ddd', 'ee'], s => s.length);
  const byZero = Map.groupBy([1, 2], n => n === 1 ? -0 : 0);
  const parts: string[] = [];
  for (const [k, v] of byParity) parts.push(k + ':' + v.join(','));
  for (const [k, v] of byNum) parts.push(String(k) + ':' + v.join(','));
  parts.push('z:' + String(byZero.size) + ':' + (byZero.get(0)?.join(',') ?? ''));
  return parts.join('|');
}

export function objectGroupBy(): string {
  const words = ['ant', 'bear', 'ape', 'bat', 'cat'];
  const grouped = Object.groupBy(words, (w): string => w.slice(0, 1));
  const indexed = Object.groupBy([10, 20, 30, 40], (_, i): string => i % 2 === 0 ? '2' : '1');
  const parts: string[] = [];
  for (const k of Object.keys(grouped)) {
    const list = grouped[k];
    parts.push(k + ':' + (list ? list.join(',') : ''));
  }
  for (const k of Object.keys(indexed)) {
    const list = indexed[k];
    parts.push(k + '=' + (list ? list.join(',') : ''));
  }
  return parts.join('|');
}

export function objectFromEntries(): string {
  const pairs: [string, number][] = [['b', 2], ['1', 10], ['a', 1], ['b', 20]];
  const obj = Object.fromEntries(pairs);
  const map = new Map<string, string>([['x', 'one'], ['y', 'two']]);
  const fromMap = Object.fromEntries(map);
  const roundtrip = Object.fromEntries(Object.entries(obj));
  return [
    Object.entries(obj).map(([k, v]) => k + ':' + String(v)).join(','),
    Object.entries(fromMap).map(([k, v]) => k + ':' + v).join(','),
    Object.entries(roundtrip).map(([k, v]) => k + ':' + String(v)).join(','),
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

test('Map.groupBy, Object.groupBy, and Object.fromEntries match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['mapGroupBy', 'objectGroupBy', 'objectFromEntries'], {
    'tsconfig.json': TSCONFIG,
  });
});
