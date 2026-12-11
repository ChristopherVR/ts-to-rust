import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// `bigint` values are exact integers of any size (native/src/bigint.rs), compared with Node.
const SOURCE = `
function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let factor = base % modulus;
  for (let rest = exponent; rest > 0n; rest >>= 1n) {
    if (rest & 1n) result = (result * factor) % modulus;
    factor = (factor * factor) % modulus;
  }
  return result;
}
const WORD_MASK = (1n << 64n) - 1n;
function rotate(value: bigint, bytes: number): bigint {
  const bits = BigInt(bytes) * 8n;
  return ((value >> bits) | (value << (64n - bits))) & WORD_MASK;
}
export function arith(): string {
  const a = 123456789012345678901234567890n;
  const b = -987654321098765432109876543210n;
  const parts = [a + b, a - b, a * b, b / a, b % a, a / 7n, -a % 7n, a ** 3n, -b, ~a, ~b, a & b, a | b, a ^ b, b >> 3n, b << 70n, a >> 200n, b >> 200n,
    BigInt.asUintN(64, b), BigInt.asIntN(64, b), BigInt.asIntN(8, 255n), BigInt.asUintN(0, a), 0n ** 0n, (-2n) ** 63n];
  return parts.map(p => String(p)).join(',');
}
export function text(): string {
  const a = 255n;
  const huge = 2n ** 200n - 1n;
  return [a.toString(16), a.toString(2), huge.toString(36), (-huge).toString(), \`\${a}\`, String(-0n), String(BigInt('0x1f')), String(BigInt('  -42 ')), String(BigInt('')), String(BigInt(true)), String(BigInt(2 ** 60)), String(BigInt(-1e21))].join(' ');
}
export function compare(): string {
  const a = 2n ** 64n;
  const out: boolean[] = [a > 1e19, a < 1.9e19, a == a, a === 2n ** 64n, a !== 1n, 5n > 4.5, 5n < 5.5, 5n >= 5, 4.9 < 5n, 3n > NaN, a > Infinity, -a > -Infinity];
  const nums = [Number(a), Number(2n ** 1100n), Number(-(2n ** 53n + 1n)), Number(2n ** 53n + 3n), Number(12345678901234567891n)];
  return out.join(',') + ' ' + nums.join(',');
}
export function crypto(): string {
  const m = 2n ** 521n - 1n;
  const r = modPow(0x123456789abcdefn, 65537n, m);
  return r.toString(16) + ' ' + rotate(0x0101040108050209n, 3).toString(16) + ' ' + modPow(4n, 13n, 497n);
}
export function truthy(): string {
  let n = 10n;
  let count = 0;
  while (n) { n -= 1n; count++; }
  const opt: bigint | undefined = count > 5 ? 0n : undefined;
  return String(count) + (opt ? 'yes' : 'no') + (n ? 'a' : 'b') + typeof n;
}
const ROUNDS: readonly bigint[] = [0x1823c6e887b8014fn, 0x36a6d2f5796f9152n, 2n ** 70n];
const LIMIT = 2n ** 32n;
interface Wire { readonly tag: string; readonly value: bigint }
function wire(tag: string, value: bigint): Wire { return { tag, value }; }
export function data(): string {
  const hi = ROUNDS.map(c => Number(c >> 32n));
  const lo = Uint32Array.from(ROUNDS, c => Number(c & 0xffffffffn));
  const big = [wire('a', LIMIT), wire('b', -LIMIT * LIMIT)];
  let total = 0n;
  for (const w of big) total += w.value;
  let n = 3n;
  n++;
  n *= 5n;
  n <<= 2n;
  return hi.join(',') + ' ' + Array.from(lo).join(',') + ' ' + total + ' ' + big.map(w => w.tag + w.value).join(';') + ' ' + n + ' ' + (ROUNDS[2]! > LIMIT);
}
`;

test('bigint arithmetic, bitwise operators, conversions and comparisons match JavaScript exactly', async t => {
  await compareStrings(t, SOURCE, ['arith', 'text', 'compare', 'crypto', 'truthy', 'data']);
});

// RangeErrors and SyntaxErrors of bigint operations are errors a catch observes, with
// JavaScript's names and messages.
const ERRORS = `
function divide(a: bigint, b: bigint): bigint { return a / b; }
function unsigned<T extends bigint>(a: T, b: T): number { return a >>> b; }
function attempt(f: () => string): string {
  try { return f(); } catch (e) { return (e as Error).name + ':' + (e as Error).message; }
}
export function errors(): string {
  const zero = BigInt(0);
  const out: string[] = [];
  out.push(attempt(() => String(divide(7n, zero))));
  out.push(attempt(() => String(7n % zero)));
  out.push(attempt(() => String(2n ** (zero - 1n))));
  out.push(attempt(() => String(BigInt(1.5))));
  out.push(attempt(() => String(BigInt('12x'))));
  out.push(attempt(() => (5n).toString(zero > 0n ? 10 : 40)));
  out.push(attempt(() => String(BigInt.asUintN(-1, 5n))));
  let n = 10n;
  try { n /= zero; } catch (e) { out.push(String(e)); }
  try { n **= -1n; } catch (e) { out.push(e instanceof RangeError ? 'range' : 'other'); }
  out.push(String(n));
  out.push(attempt(() => String(unsigned(8n, 1n))));
  try { unsigned(1n, 1n); } catch (e) { out.push(e instanceof TypeError ? 'type' : 'other'); }
  out.push(attempt(() => String(BigInt(' 0b101 ') + BigInt(2 ** 53))));
  return out.join('|');
}
`;

test('bigint RangeErrors and SyntaxErrors are catchable errors', async t => {
  await compareStrings(t, ERRORS, ['errors']);
});

test('the unsigned right shift of a bigint TypeScript rejects fails closed', async t => {
  await rejects(t, [
    ['unsigned shift', 'export function f(a: bigint): bigint { return a >>> 1n; }', /TS2365|unsupported bigint operator/u],
  ]);
});
