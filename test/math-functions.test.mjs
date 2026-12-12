// Math functions computed as V8 computes them (fdlibm ports and V8's hypot), compared with Node
// bit for bit over special values and a deterministic spread of arguments.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
const SPECIAL = [0, -0, 1, -1, 0.5, -0.5, 2, 1e-300, 5e-324, -5e-324, 2.2250738585072014e-308,
  1.7976931348623157e308, -1.7976931348623157e308, Infinity, -Infinity, NaN, Math.PI, Math.PI / 2,
  Math.PI / 4, -Math.PI, 3 * Math.PI / 4, 1e22, 1e300, 709.782712893384, 709.79, -745.1332191019411,
  -745.2, 710.4758600739439, 22, -22, 1e-8, 3.725290298461914e-9, 7.450580596923828e-9, 823549.6639677816, 0.6744, 0.4375,
  2.4375, 1.1875, 0.975, 3, 10, 100, 0.1, 1e15, 6.283185307179586, 8.98846567431158e307, -1152921504606846976];

// A deterministic spread of arguments: small, medium, huge, near multiples of pi/4 and near 1.
function args(): number[] {
  const out: number[] = [...SPECIAL];
  let seed = 12345;
  for (let i = 0; i < 400; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const r = seed / 2147483648;
    out.push((r * 2 - 1) * 4, (r * 2 - 1) * 1000, (r - 0.5) * 1e-6, Math.round((r * 2 - 1) * 100) * Math.PI / 4 + r * 1e-12,
      1 + (r - 0.5) * 1e-6, (r - 0.5) * 2 ** (Math.round(r * 2000) - 1000), Math.round((r - 0.5) * 2e6));
  }
  return out;
}

function show(values: number[]): string { return values.map(value => String(value)).join(' '); }

export function trigonometry(): string {
  const xs = args();
  return [show(xs.map(x => Math.sin(x))), show(xs.map(x => Math.cos(x))), show(xs.map(x => Math.tan(x))),
    show(xs.map(x => Math.asin(x))), show(xs.map(x => Math.acos(x))), show(xs.map(x => Math.atan(x)))].join('\\n');
}

export function hyperbolic(): string {
  const xs = args();
  return [show(xs.map(x => Math.sinh(x))), show(xs.map(x => Math.cosh(x))), show(xs.map(x => Math.tanh(x))),
    show(xs.map(x => Math.asinh(x))), show(xs.map(x => Math.acosh(x))), show(xs.map(x => Math.atanh(x)))].join('\\n');
}

export function exponentials(): string {
  const xs = args();
  return [show(xs.map(x => Math.exp(x))), show(xs.map(x => Math.expm1(x))), show(xs.map(x => Math.log(x))),
    show(xs.map(x => Math.log1p(x))), show(xs.map(x => Math.log2(x))), show(xs.map(x => Math.log10(x)))].join('\\n');
}

export function pairs(): string {
  const xs = [...SPECIAL, ...args().slice(0, 120)];
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const y = xs[i]!;
    const x = xs[(i * 7 + 3) % xs.length]!;
    out.push(Math.atan2(y, x), Math.atan2(x, y), Math.hypot(y, x), Math.hypot(x, y, y * 0.5));
  }
  for (const y of SPECIAL) {
    for (const x of [0, -0, Infinity, -Infinity, NaN, 1, -1]) out.push(Math.atan2(y, x), Math.hypot(y, x));
  }
  out.push(Math.hypot(), Math.hypot(-3), Math.hypot(3, 4), Math.hypot(NaN, Infinity), Math.hypot(1e300, 1e300),
    Math.hypot(1e-320, 1e-320, 1e-320), Math.exp(1), Math.E);
  return show(out);
}

// V8 multiplies for an exponent of 2 and takes the square root for 0.5.
export function powers(): string {
  const xs = SPECIAL;
  const out: number[] = [];
  for (const x of xs) out.push(x ** 2, Math.pow(x, 2), x ** 0.5, Math.pow(x, 0.5));
  return show(out);
}

// A Math function as a function-typed parameter's default.
function apply(x: number, f: (value: number) => number = Math.sin): number { return f(x); }

// Math.cbrt is V8's FreeBSD port; imul, clz32 and fround are exact integer and float32 conversions.
export function integers(): string {
  const xs = [...args(), 4294967295, 4294967296, 2147483648, -2147483649, 1e10, -1e10, 2 ** 53, -(2 ** 53), 3.4028235677973366e38,
    3.4028234663852886e38, 1.401298464324817e-45, 7e-46, 0.1, 16777217, 1e-40, 27, -8, 1000];
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i]!;
    out.push(Math.cbrt(x), Math.clz32(x), Math.fround(x), Math.imul(x, xs[(i * 13 + 5) % xs.length]!), Math.imul(x, 0x7fffffff));
  }
  return show(out);
}

function norm(xs: readonly number[]): number { return Math.hypot(...xs); }
function* terms(): Generator<number> { yield 3; yield 4; }
function pair(): readonly [number, number] { return [3, 4]; }
export function spreads(): string {
  const xs = [3, 4];
  const small = new Float64Array([1e-280, -0]);
  const values = new Set([3, 4]);
  return show([norm([]), norm(xs), Math.hypot(...xs), norm(SPECIAL), norm([NaN]), norm([1e308, 1e308]),
    norm([1e-320, 1e-320]), Math.hypot(...args()), Math.hypot(...terms()), Math.hypot(...values),
    Math.hypot(5, ...small, ...xs, 12), Math.hypot(NaN, ...xs, Infinity),
    Math.min(0, ...small, ...values), Math.max(...small, -2, ...terms()), Math.min(...small),
    Math.hypot(...pair()), Math.max(...[], ...pair(), 2), Math.min(...[]), Math.hypot(...[])]);
}

export function defaults(): string {
  return show([apply(1), apply(2, (v: number) => Math.cos(v)), apply(0.5, (v: number) => Math.log2(v))]);
}
`;

test('Math functions match V8 bit for bit', async t => {
  await compareStrings(t, SOURCE, ['trigonometry', 'hyperbolic', 'exponentials', 'pairs', 'powers', 'integers', 'spreads', 'defaults']);
});

test('Math.f16round matches Node at half-precision boundaries', { skip: !Math.f16round }, async t => {
  await compareStrings(t, `/// <reference lib="esnext.float16" />
${SOURCE}
export function halves(): string {
  const xs = [...args(), 65504, 65519, 65520, -65520, 2 ** -25, -(2 ** -25), 3 * 2 ** -25,
    2 ** -14 - 2 ** -25, 1 + 2 ** -11, 1 + 2 ** -11 + 2 ** -52, 1 + 3 * 2 ** -11 - 2 ** -52];
  return xs.map(x => Object.is(Math.f16round(x), -0) ? '-0' : String(Math.f16round(x))).join(' ');
}
`, ['halves']);
});

test('Math functions outside the supported set fail at conversion', async t => {
  await rejects(t, [
    ['imul of one argument', '// @ts-expect-error\nexport function f(x: number): number { return Math.imul(x); }\n', /unsupported call/u],
    ['atan2 of one argument', '// @ts-expect-error\nexport function f(x: number): number { return Math.atan2(x); }\n', /unsupported call/u],
    ['hypot of a nonnumeric spread', '// @ts-expect-error\nexport function f(xs: string[]): number { return Math.hypot(...xs); }\n', /spreads need a number array/u],
    ['sin of a string', '// @ts-expect-error\nexport function f(x: string): number { return Math.sin(x); }\n', /unsupported call/u],
  ]);
});
