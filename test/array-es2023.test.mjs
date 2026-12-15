import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function arraySearchAndReduce(): string {
  const xs = [10, 20, 30, 20, 10];
  const lastVal = xs.findLast((x, i, all) => x === 20 && all[i] === 20);
  const lastIdx = xs.findLastIndex((x, i) => x === 20 && i < 3);
  const missVal = xs.findLast(x => x > 100);
  const missIdx = xs.findLastIndex(x => x > 100);
  const reduced = xs.reduceRight((acc, x, i, all) => acc + i + ':' + x + '/' + all.length + ';', '');
  const words = ['a', 'bb', 'ccc', 'dd'];
  const lastWord = words.findLast(w => w.length === 2);
  const lastWordIdx = words.findLastIndex(w => w.length === 2);
  return [String(lastVal), String(lastIdx), String(missVal), String(missIdx), reduced, String(lastWord), String(lastWordIdx)].join('|');
}

export function arrayCopyMethods(): string {
  const orig = [3, 1, 4, 1, 5];
  const rev = orig.toReversed();
  const sorted = orig.toSorted();
  const desc = orig.toSorted((a, b) => b - a);
  const sp0 = orig.toSpliced(0, 0);
  const sp1 = orig.toSpliced(2);
  const sp2 = orig.toSpliced(1, 2, 9, 8);
  const extra = [7, 6];
  const sp3 = orig.toSpliced(-1, 1, ...extra);
  const w1 = orig.with(1, 99);
  const w2 = orig.with(-1, 88);
  const w3 = orig.with(NaN, 77);
  const w4 = orig.with(1.9, 66);
  let errs = '';
  for (const idx of [5, -6, Infinity, -Infinity]) {
    try {
      errs += orig.with(idx, 0).join(',') + ';';
    } catch (e) {
      errs += (e instanceof RangeError ? 'R:' : 'E:') + (e instanceof Error ? e.message : String(e)) + ';';
    }
  }
  return [orig.join(','), rev.join(','), sorted.join(','), desc.join(','), sp0.join(','), sp1.join(','),
    sp2.join(','), sp3.join(','), w1.join(','), w2.join(','), w3.join(','), w4.join(','), errs].join('|');
}

function borrowedBytes(b: Uint8Array): string {
  return [
    String(b.at(0)),
    String(b.at(-1)),
    String(b.at(9)),
    b.toReversed().join(','),
    b.toSorted().join(','),
    b.with(-1, 42).join(','),
  ].join('/');
}

export function typedArrayMethods(): string {
  const bytes = new Uint8Array([30, 10, 20, 10]);
  const floats = new Float64Array([NaN, 0, -0, 2.5, -1.5]);
  const rev = bytes.toReversed();
  const sorted = bytes.toSorted();
  const desc = bytes.toSorted((a, b) => b - a);
  const fSorted = floats.toSorted();
  const w1 = bytes.with(1, 255);
  const w2 = bytes.with(-1, 260);
  let errs = '';
  for (const idx of [4, -5, Infinity]) {
    try {
      errs += bytes.with(idx, 1).join(',') + ';';
    } catch (e) {
      errs += (e instanceof RangeError ? 'R:' : 'E:') + (e instanceof Error ? e.message : String(e)) + ';';
    }
  }
  const fSign = Array.from(fSorted, x => Object.is(x, -0) ? '-0' : String(x)).join(',');
  return [
    bytes.join(','),
    String(bytes.at(0)),
    String(bytes.at(-1)),
    String(bytes.at(-5)),
    String(bytes.findLast(x => x === 10)),
    String(bytes.findLastIndex(x => x === 10)),
    bytes.reduceRight((acc, x, i) => acc + i + ':' + x + ';', ''),
    rev.join(','),
    sorted.join(','),
    desc.join(','),
    fSign,
    w1.join(','),
    w2.join(','),
    errs,
    borrowedBytes(bytes),
  ].join('|');
}
`;

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    target: 'ES2023',
    module: 'ESNext',
    moduleResolution: 'Bundler',
  },
  include: ['*.ts'],
});

test('ES2023 array and typed-array methods match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['arraySearchAndReduce', 'arrayCopyMethods', 'typedArrayMethods'], {
    'tsconfig.json': TSCONFIG,
  });
});
