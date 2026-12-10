import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
function pick(n: number): string {
  let label: string;
  let size: number;
  let odd: boolean;
  let last: number | undefined;
  if (n > 10) {
    label = 'big';
    size = n * 2;
  } else {
    label = 'small';
    size = n;
  }
  const parity = n % 2;
  switch (parity) {
    case 0: odd = n > 100; break;
    default: odd = true;
  }
  for (let i = 0; i < n; i++) if (i % 3 === 0) last = i;
  return label + size + odd + (last ?? -1);
}

export function late(): string {
  return [0, 4, 11, 12].map(pick).join(',');
}
`;

test('let declarations without an initializer match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['late']);
});

test('let declarations without an initializer fail closed on unsupported types', async t => {
  await rejects(t, [
    ['array', 'export function f(): number { let xs: number[]; xs = [1]; return xs.length; }', /without an initializer/u],
    ['function', 'export function f(): number { let g: () => number; g = () => 1; return g(); }', /without an initializer/u],
  ]);
});
