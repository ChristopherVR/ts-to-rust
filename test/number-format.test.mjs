// Number.prototype.toFixed, toExponential, toPrecision and toString(radix) compared with Node
// over special values and a deterministic random spread (exact decimal rounding, ties to the
// larger result, large values, negative zero).
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
const SPECIAL = [0, -0, 1, -1, 0.5, -0.5, 1.5, 2.5, -2.5, 1.005, 1.25, 1.35, 0.045, 1.45, 8.345, 0.000001, 1e-7,
  123.456, -123.456, 999.995, 9.995, 0.95, 0.0095, 99.5, 5e-324, -5e-324, 2.2250738585072014e-308,
  1.7976931348623157e308, 1e21, 999999999999999900000, 1e20, 123456789012345680000, -1e21, 0.1, 0.2, 0.3,
  1 / 3, 2 / 3, Math.PI, Math.E, 9007199254740992, 9007199254740994, 1e15, 1e16, 1e-6, 1e-5, 4.35, 0.5e-6, 1.0000000000000002,
  Infinity, -Infinity, NaN, 25, 255, 1e100, 12345.6789, -0.0000001];

function values(): number[] {
  const out: number[] = [...SPECIAL];
  let seed = 987654321;
  for (let i = 0; i < 300; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const r = seed / 2147483648;
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const s = seed / 2147483648;
    out.push((r - 0.5) * 10 ** Math.round(s * 40 - 20), Math.round(r * 1e6) / 1000, Math.round((s - 0.5) * 1e4) / 8 + 0.0625,
      (r - 0.5) * 2 ** Math.round(s * 200 - 100), Math.round(r * 100) + 0.5, -(Math.round(s * 1000) / 100 + 0.005));
  }
  return out;
}

export function fixed(): string {
  const out: string[] = [];
  for (const x of values()) {
    out.push(x.toFixed(), x.toFixed(0), x.toFixed(1), x.toFixed(2), x.toFixed(3), x.toFixed(7), x.toFixed(20));
  }
  out.push((0.5).toFixed(100), (1e20).toFixed(100), (-1.5e-10).toFixed(100), (123.456).toFixed(2.9), (2.5).toFixed(NaN));
  return out.join(' ');
}

export function exponential(): string {
  const out: string[] = [];
  for (const x of values()) {
    out.push(x.toExponential(), x.toExponential(0), x.toExponential(1), x.toExponential(4), x.toExponential(16), x.toExponential(25));
  }
  out.push((1).toExponential(100), (5e-324).toExponential(100), (-0).toExponential(3), NaN.toExponential(200));
  return out.join(' ');
}

export function precision(): string {
  const out: string[] = [];
  for (const x of values()) {
    out.push(x.toPrecision(), x.toPrecision(1), x.toPrecision(2), x.toPrecision(5), x.toPrecision(17), x.toPrecision(21), x.toPrecision(30));
  }
  out.push((123.456).toPrecision(100), (0.000001234).toPrecision(2), (0.0000001234).toPrecision(2), (1e21).toPrecision(22),
    (-0).toPrecision(4), Infinity.toPrecision(0));
  return out.join(' ');
}

// Digits computed at run time.
export function computed(): string {
  const out: string[] = [];
  const xs = values().slice(0, 120);
  for (let d = 0; d <= 21; d++) {
    for (const x of xs) out.push(x.toFixed(d), x.toExponential(d), x.toPrecision(d + 1));
  }
  return out.join(' ');
}

export function radix(): string {
  const out: string[] = [];
  const xs = values().slice(0, 150);
  for (let r = 2; r <= 36; r++) {
    for (const x of xs) out.push(x.toString(r));
  }
  const ten = 10;
  out.push((255).toString(16), (255).toString(10.7), (0.1).toString(ten), (-255).toString(2.5), (1e21).toString(36));
  return out.join(' ');
}
`;

test('Number formatting methods match V8', async t => {
  await compareStrings(t, SOURCE, ['fixed', 'exponential', 'precision', 'computed', 'radix']);
});

test('computed number formatting errors propagate through calls like Node', async t => {
  await compareStrings(t, `
function radix(n: number, d: number): string { return n.toString(d); }
function fixed(n: number, d: number): string { return n.toFixed(d); }
export function errors(): string {
  let out = '';
  for (const n of [12.375, NaN, Infinity, -Infinity]) {
    for (const d of [-Infinity, -1, -0.75, NaN, 0, 1, 2.9, 10.5, 36.8, 37, 100, 101, Infinity]) {
      try { out += radix(n, d); } catch (e) { out += String(e instanceof RangeError) + String(e); }
      try { out += fixed(n, d); } catch (e) { out += String(e); }
      try { out += n.toExponential(d); } catch (e) { out += String(e); }
      try { out += n.toPrecision(d); } catch (e) { out += String(e); }
    }
    try { out += n.toPrecision(0); } catch (e) { out += String(e); }
    out += n.toString(undefined);
  }
  return out;
}
`, ['errors']);
});

test('number formatting rejects nonnumeric arguments', async t => {
  await rejects(t, [
    ['toFixed of a string', '// @ts-expect-error\nexport function f(x: number): string { return x.toFixed("2"); }\n', /toFixed requires a numeric argument/u],
  ]);
});
