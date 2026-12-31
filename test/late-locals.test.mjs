import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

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

test('a local holds functions assigned after its declaration', t => compareStrings(t, `
function pick(kind: number): string { let g: (x: number) => number; const seen: number[] = [];
  if (kind > 1) g = x => { seen.push(x); return x * kind; }; else g = x => x + 1; const first = g(3); const old = g; g = x => old(x) + 100; return first + ',' + g(4) + ',' + seen.join('/'); }
function loop(): string { const all: (() => number)[] = []; for (let i = 0; i < 3; i++) { let h: () => number; h = () => i; if (i === 1) h = () => -1; all.push(h); } return all.map(f => f()).join(); }
export function run(): string { let g: () => number; g = () => 1; return [g(), pick(1), pick(2), loop()].join('|'); }
`, ['run']));
