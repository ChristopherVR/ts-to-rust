// Math.random: V8's xorshift128+ seeded per thread from the OS. Its sequence cannot match
// Node's, so the test compares properties that hold for every run.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function samples(): string {
  const seen = new Set<number>();
  let inRange = true;
  let integral = true;
  let low = 0;
  for (let i = 0; i < 4000; i++) {
    const r = Math.random();
    if (r < 0) inRange = false;
    if (r >= 1) inRange = false;
    if (r * 2 ** 53 !== Math.floor(r * 2 ** 53)) integral = false;
    if (r < 0.5) low += 1;
    seen.add(r);
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  let bytesOk = true;
  for (const b of bytes) if (b > 255) bytesOk = false;
  return [inRange, integral, seen.size > 3990, Math.abs(low - 2000) < 300, bytesOk].join(' ');
}
`;

test('Math.random gives distinct doubles in [0, 1) with 53 random bits', async t => {
  await compareStrings(t, SOURCE, ['samples']);
});

test('Math.random as a mapper samples separately for each element', async t => {
  await compareStrings(t, `
export function mapped(): string {
  const xs = Array.from({ length: 32 }, Math.random);
  const ys = xs.map(Math.random);
  const zs = new Float64Array(32).map(Math.random);
  const seen = new Set<number>();
  for (const value of [...xs, ...ys, ...zs]) {
    if (value < 0 || value >= 1) return 'out of range';
    seen.add(value);
  }
  return String(seen.size > 90);
}
`, ['mapped']);
});

test('Math.random at load time is drawn once, by init()', async t => {
  await compareStrings(t, `const R = Math.random();
export const atLoad = Math.random();
const first: number[] = [R, atLoad];
export function f(): string { return [R >= 0 && R < 1, atLoad < 1, R === first[0], atLoad === first[1], R !== atLoad].join(); }
`, ['f', 'f']);
});
