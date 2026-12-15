import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function numberSets(): string {
  const a = new Set<number>([1, 2, 3, NaN, -0]);
  const b = new Set<number>([3, 4, 0, NaN]);
  const small = new Set<number>([3, 1]);
  const empty = new Set<number>();

  const u = a.union(b);
  const i1 = a.intersection(small);
  const i2 = small.intersection(a);
  const d = a.difference(b);
  const sd = a.symmetricDifference(b);

  const fmt = (s: ReadonlySet<number>) => [...s].map(x => Object.is(x, -0) ? '-0' : String(x)).join(',');

  return [
    fmt(u),
    fmt(i1),
    fmt(i2),
    fmt(d),
    fmt(sd),
    String(small.isSubsetOf(a)),
    String(a.isSubsetOf(small)),
    String(a.isSupersetOf(small)),
    String(small.isSupersetOf(a)),
    String(a.isDisjointFrom(b)),
    String(small.isDisjointFrom(new Set([4, 5]))),
    String(empty.isSubsetOf(a)),
    String(empty.isDisjointFrom(empty)),
    fmt(a.union(a)),
    fmt(a.difference(a)),
    fmt(a.symmetricDifference(a)),
  ].join('|');
}

export function stringAndSymbolSets(): string {
  const s1 = new Set<string>(['b', 'a', 'c']);
  const s2 = new Set<string>(['c', 'd', 'a']);
  const k1 = Symbol('x');
  const k2 = Symbol('y');
  const k3 = Symbol('z');
  const sy1 = new Set<symbol>([k1, k2]);
  const sy2 = new Set<symbol>([k2, k3]);
  const syU = sy1.union(sy2);
  const syI = sy1.intersection(sy2);
  const syD = sy1.difference(sy2);
  const sySD = sy1.symmetricDifference(sy2);

  return [
    [...s1.union(s2)].join(','),
    [...s1.intersection(s2)].join(','),
    [...s1.difference(s2)].join(','),
    [...s1.symmetricDifference(s2)].join(','),
    String(syU.size),
    String(syU.has(k1) && syU.has(k2) && syU.has(k3)),
    String(syI.size === 1 && syI.has(k2)),
    String(syD.size === 1 && syD.has(k1)),
    String(sySD.size === 2 && sySD.has(k1) && sySD.has(k3) && !sySD.has(k2)),
    String(syI.isSubsetOf(sy1) && sy1.isSupersetOf(syI) && syD.isDisjointFrom(syI)),
  ].join('|');
}

export function sharedSets(): string {
  const a = new Set<string>(['x', 'y']);
  const alias = a;
  alias.add('z');
  const b = new Set<string>(['y', 'w']);
  const u = a.union(b);
  u.add('extra');
  return [
    [...a].join(','),
    [...u].join(','),
    [...a.intersection(b)].join(','),
    [...a.difference(b)].join(','),
    [...a.symmetricDifference(b)].join(','),
    String(a.isDisjointFrom(b)),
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

test('ES2025 Set methods match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['numberSets', 'stringAndSymbolSets', 'sharedSets'], {
    'tsconfig.json': TSCONFIG,
  });
});
