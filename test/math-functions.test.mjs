// Math functions computed as V8 computes them (fdlibm ports and V8's hypot), compared with Node
// bit for bit over special values and a deterministic spread of arguments.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('private Math aliases keep their method and lexical scope in calls and callbacks', async t => {
  await compareStrings(t, `
const trunc = Math.trunc;
const power = Math.pow;
const largest = Math.max;
const cut = trunc;
function pixels(width: number, digit = 7): number {
  return trunc(((256 * width + trunc(128 / digit)) / 256) * digit);
}
function shadow(trunc: number): number { return trunc + 0.75; }
function local(Math: number): number { return cut(Math); }
export function widths(): string {
  const inputs = [0, -0.5, 8.43, 9.140625, 12.75, NaN, Infinity];
  return [inputs.map(trunc).join('/'), inputs.map(x => pixels(x)).join('/'),
    1 / trunc(-0.3), power(2, 10), largest(3, 1, 7), largest(2, ...[3, 9]), shadow(2), local(-2.4)].join('|');
}
`, ['widths']);
});

test('Number constants match Node at module scope and in functions', async t => {
  await compareStrings(t, `
const nan = Number.NaN;
const low = Number.NEGATIVE_INFINITY;
const high = Number.POSITIVE_INFINITY;
const above = 1 + Number.EPSILON;
function shadow(Number: { EPSILON: number }): number { return Number.EPSILON; }
export function constants(): string {
  return [nan, low, high, above, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, Number.MAX_VALUE, Number.MIN_VALUE,
    Number.EPSILON, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, shadow({ EPSILON: 3 })].join('|');
}
`, ['constants']);
});

test('Number distinguishes omitted and undefined inputs and valueOf preserves signed zero', async t => {
  await compareStrings(t, `
export function conversions(): string {
  const out = [Number(), Number(undefined), Number(null), 1 / Number(), 1 / Number(null)];
  for (const n of [-0, 0, NaN, Infinity, -42]) out.push(n.valueOf(), 1 / n.valueOf());
  return out.join('|');
}
`, ['conversions']);
});

test('global numeric tests and unary plus use the same conversions as Number', async t => {
  await compareStrings(t, `
function check(value: string | boolean | number | null | undefined): string {
  // @ts-expect-error The TypeScript globals only declare a number parameter.
  return Number(value) + ':' + (1 / Number(value)) + ':' + isFinite(value) + ':' + isNaN(value);
}
function plus(value: string | boolean | number): number { return +value; }
function timestamp(value: Date | string | number): number { return Number(value); }
function nullable(value: string | null): number { return Number(value); }
function optional(value?: string): number { return Number(value); }
class Counter {
  count = 0;
  valueOf(): string { this.count++; return this.count === 1 ? '1' : 'bad'; }
}
export function converted(): string {
  const out = [check(null), check(undefined), check(false), check(true), check(-0), check(NaN), check(-Infinity)];
  for (const text of [' ', '  3.5e1', '0b101', '0x2a', '1_2', '-0', 'NaN', 'Infinity', '42px']) {
    out.push(check(text), String(1 / +text), String(plus(text)));
  }
  const empty: number[] = [];
  const counter = new Counter();
  out.push(String(timestamp('42')), String(timestamp(-1)), String(timestamp(new Date(123))), String(timestamp(new Date(NaN))));
  out.push(String(nullable(null)), String(optional()), String(+empty), String(Number([1, 2])), String(+['42']));
  // @ts-expect-error The runtime converts each object once with the number hint.
  out.push(String(isFinite(counter)), String(isNaN(counter)), String(counter.count));
  // @ts-expect-error JavaScript uses the date's time value.
  out.push(String(isFinite(new Date(0))), String(isNaN(new Date(NaN))));
  for (const text of ['null', 'true', '"NaN"', '"1.5"', '[2]', '{}']) {
    const value = JSON.parse(text);
    out.push(String(isNaN(value)), String(isFinite(value)), String(+value));
  }
  return out.join('|');
}
`, ['converted']);
});

test('Number predicates check the held type without coercion and evaluate arguments once', async t => {
  await compareStrings(t, `
function check(value: string | number | boolean | undefined): string {
  return String(Number.isNaN(value)) + Number.isFinite(value) + Number.isInteger(value) + Number.isSafeInteger(value);
}
function optional(value: number | null | undefined): string {
  return String(Number.isNaN(value)) + Number.isFinite(value) + Number.isInteger(value) + Number.isSafeInteger(value);
}
export function predicates(): string {
  const out = [check('0'), check('NaN'), check(false), check(undefined), check(NaN), check(Infinity),
    check(1.25), check(-0), check(Number.MAX_SAFE_INTEGER + 1), optional(null), optional(undefined), optional(NaN), optional(0)];
  out.push(String(Number.isFinite(null)), String(Number.isNaN(undefined)), String(Number.isInteger('1')),
    String(Number.isSafeInteger(true)), String(Number.isFinite([1])));
  let calls = 0;
  const text = (): string => { calls++; return '1'; };
  const mixed = (): string | number => { calls++; return calls === 2 ? 42 : '42'; };
  out.push(String(Number.isNaN(text())), String(Number.isSafeInteger(mixed())), String(Number.isInteger(mixed())), String(calls));
  return out.join('|');
}
`, ['predicates']);
});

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

test('Math defaults accept binary methods and fixed numeric signatures for variadic methods', async t => {
  await compareStrings(t, `
type Pair = (x: number, y: number) => number;
type Triple = (x: number, y: number, z: number) => number;
function power(x: number, y: number, op: Pair = (Math.pow)): number { return op(x, y); }
function product(op: Pair = Math.imul): number { return op(2147483647, 3); }
function angle(op: Pair = Math.atan2): number { return op(-0, -0); }
function smallest(op: Pair = Math.min): number { return 1 / op(0, -0); }
function largest(op: Triple = Math.max): number { return op(4, NaN, Infinity); }
function norm(op: Triple = Math.hypot): number { return op(3, 4, 12); }
function empty(lo: () => number = Math.min, hi: () => number = Math.max, dist: () => number = Math.hypot): string {
  return [lo(), hi(), dist()].join(',');
}
export function defaults(): string {
  return [power(2, 3), power(2, 3, (a, b) => a + b), 1 / power(-0, 3), power(NaN, 0),
    product(), angle(), smallest(), largest(), norm(), norm((x, y, z) => x + y + z)].join('|') + ':' + empty();
}
`, ['defaults']);
});

test('Math defaults preserve the full rest argument sequence', async t => {
  await compareStrings(t, `
function low(op: (...values: number[]) => number = Math.min): string {
  return [op(), op(4), 1 / op(0, 0, -0), op(-Infinity, NaN)].join(',');
}
function high(op = Math.max): string {
  return [op(), op(3, 20, -4), 1 / op(-0, 0)].join(',');
}
function norm(op: (first: number, ...others: number[]) => number = Math.hypot): string {
  return [op(-3), op(3, 4, 12), op(NaN, Infinity), op(1e308, 1e308)].join(',');
}
export function defaults(): string { return low() + ':' + high() + ':' + norm(); }
`, ['defaults']);
});

test('Math defaults reject mismatched arity and array parameters without a rest declaration', async t => {
  await rejects(t, [
    ['binary default with extra argument', 'function f(op: (a: number, b: number, c: number) => number = Math.imul): number { return op(2, 3, 4); }\n'
      + 'export function run(): number { return f(); }', /does not match the parameter/u],
    ['array as one argument', '// @ts-expect-error\nfunction f(op: (a: number[]) => number = Math.max): number { return op([1, 2]); }\n'
      + 'export function run(): number { return f(); }', /does not match the parameter/u],
  ]);
});

test('unary Math methods map numbers directly in arrays and from calls', async t => {
  const unary = ['abs', 'ceil', 'floor', 'round', 'sign', 'sqrt', 'trunc', 'clz32', 'fround',
    'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh',
    'exp', 'expm1', 'log', 'log1p', 'log2', 'log10', 'cbrt'];
  await compareStrings(t, `
function show(values: readonly number[]): string {
  return values.map(x => Object.is(x, -0) ? '-0' : String(x)).join(',');
}
export function mapped(): string {
  const xs = [-Infinity, -2.5, -0.1, -0, 0, 0.5, 1.5, 255.5, 4294967297, Infinity, NaN];
  const empty: number[] = [];
  const set = new Set<number>([-1.5, 2, 0.5]);
  const bytes = Uint8Array.from(xs, Math.round);
  return [${unary.map(name => `show(xs.map(Math.${name}))`).join(',\n    ')},
    show(empty.map(Math.floor)), show(Array.from(xs, (Math.abs))), show(Array.from(set, Math.ceil)),
    show(Array.from(bytes, Math.sqrt)), show(Array.from(bytes))].join('|');
}
`, ['mapped']);
});

test('Math callbacks use the index in maps and the accumulator in reductions', async t => {
  await compareStrings(t, `
function show(xs: readonly number[]): string {
  return xs.map(x => Object.is(x, -0) ? '-0' : String(x)).join(',');
}
export function mapped(): string {
  const xs = [NaN, -0, -2, 0.5, -Infinity, 4294967295, Infinity, NaN];
  const pairs = new Set<number>([-5, 0, 2, -3]);
  return [show(xs.map(Math.pow)), show(xs.map(Math.imul)), show(xs.map(Math.atan2)),
    show(Array.from(pairs, Math.pow)), show(Array.from(xs, Math.min)), show(Array.from(xs, Math.max)),
    show(Array.from(xs, Math.hypot)), show(Array.from(Int8Array.from(xs, Math.imul))),
    show(Array.from(Float64Array.from([-0, -1, 3, NaN], Math.min)))].join('|');
}
export function reduced(): string {
  const empty: number[] = [];
  const bytes = new Uint8Array([3, 2]);
  const xs = [3, 2];
  return show([xs.reduce(Math.pow, 2), xs.reduce(Math.atan2, -0), xs.reduce(Math.imul, 2147483647),
    xs.reduce(Math.sqrt, 16), xs.reduce(Math.round, -0.5), xs.reduce(Math.abs, -3),
    empty.reduce(Math.pow, -0), empty.reduce(Math.abs, -3), bytes.reduce(Math.pow, 2),
    bytes.reduce(Math.sqrt, 16), [0].reduce(Math.pow, NaN), [-0].reduce(Math.atan2, -0)]);
}
`, ['mapped', 'reduced']);
});

test('variadic Math callbacks convert the source and receive every positional argument', async t => {
  await compareStrings(t, `
const events: string[] = [];
function source(x: number): number[] { events.push('source'); return [x]; }
function seed(): number { events.push('seed'); return 4; }
function show(values: number[]): string {
  return values.map(x => Object.is(x, -0) ? '-0' : String(x)).join(',');
}
function check(xs: number[]): string {
  // @ts-expect-error map supplies an array as the third argument
  const hi = xs.map(Math.max);
  // @ts-expect-error reduce supplies an array as the fourth argument
  const lo = xs.reduce(Math.min, 2);
  return [show(hi), show(xs.map(Math.min as (x: number) => number)), show(xs.map(Math.hypot as (x: number) => number)),
    show([lo, xs.reduce(Math.max as (a: number, b: number) => number, -3),
      xs.reduce(Math.hypot as (a: number, b: number) => number, 4)])].join('/');
}
export function mapped(): string {
  const single = source(3).reduce(Math.hypot as (a: number, b: number) => number, seed());
  return [check([]), check([3]), check([-3]), check([-0]), check([NaN]), check([2, 3]),
    check([Infinity, NaN]), String(single), events.join(',')].join('|');
}
`, ['mapped']);
});

test('typed arrays store Math mapper results and reducers see the original numeric view', async t => {
  await compareStrings(t, `
export function mapped(): string {
  const xs = new Uint8Array([1, 2, 20, 40]);
  const view = xs.subarray(1, 4);
  const rounded = new Float32Array([2.5, -1.5, -0.25, NaN]).map(Math.round);
  const ys = view.map(Math.pow);
  const zs = view.map(Math.max as (x: number) => number);
  const one = xs.subarray(2, 3);
  return [Array.from(ys).join(','), Array.from(zs).join(','), Array.from(xs).join(','),
    Array.from(Uint16Array.from(view, Math.pow)).join(','), Array.from(Float64Array.from(view, Math.max)).join(','),
    Array.from(rounded).join(','), String(1 / (rounded[2] ?? 1)),
    String(one.reduce(Math.hypot as (a: number, b: number) => number, 2)),
    String(view.reduce(Math.min as (a: number, b: number) => number, 2))].join('|');
}
`, ['mapped']);
});

test('Math predicates and length-only Array.from use JavaScript truthiness and missing elements', async t => {
  await compareStrings(t, `
export function mapped(): string {
  const xs = [0, -0, NaN, -2, Infinity];
  return [xs.filter(Math.abs).join(','), String(xs.some(Math.sign)), String(xs.every(Math.floor)),
    String(xs.findIndex(Math.abs)), String(xs.find(Math.abs)), xs.filter(Math.pow).join(','),
    Array.from({ length: 3 }, Math.abs).join(','), Array.from({ length: 3 }, Math.pow).join(','),
    Array.from({ length: 3 }, Math.imul).join(','), Array.from({ length: 3 }, Math.hypot).join(',')].join('|');
}
`, ['mapped']);
});

test('Math mapper recognition keeps shadowed methods and other callback signatures separate', async t => {
  // A shadowed Math is the program's object: its method is called, not Math.round.
  await compareStrings(t, `
class Ops { round(n: number): number { return n + 1; } }
function f(Math: Ops): number[] { return [1.4, 2].map(Math.round); }
export function shadowed(): string { return f(new Ops()).join(); }
`, ['shadowed']);
  await rejects(t, [
    ['a string element', '// @ts-expect-error Math.abs expects a number\n'
      + 'export function f(): number[] { return ["2"].map(Math.abs); }', /a callback must be/u],
  ]);
});

test('Math.f16round matches Node at half-precision boundaries', { skip: !Math.f16round }, async t => {
  await compareStrings(t, `/// <reference lib="esnext.float16" />
${SOURCE}
export function halves(): string {
  const xs = [...args(), 65504, 65519, 65520, -65520, 2 ** -25, -(2 ** -25), 3 * 2 ** -25,
    2 ** -14 - 2 ** -25, 1 + 2 ** -11, 1 + 2 ** -11 + 2 ** -52, 1 + 3 * 2 ** -11 - 2 ** -52];
  const mapped = xs.map(Math.f16round).map(x => Object.is(x, -0) ? '-0' : String(x)).join(' ');
  return mapped + '|' + xs.map(x => Object.is(Math.f16round(x), -0) ? '-0' : String(Math.f16round(x))).join(' ');
}
`, ['halves']);
});

test('Math converts values after argument evaluation and converts primitive spreads in order', async t => {
  await compareStrings(t, `
class Log {
  trace = '';
  n = 1;
  next(): number { this.trace += 'n'; this.n = 4; return 3; }
  valueOf(): number { this.trace += 'v'; return this.n; }
}
function* terms(): Generator<string> { yield '3'; yield '4'; }
export function math(): string {
  const log = new Log();
  const date = new Date(0);
  // @ts-expect-error Math declares only number arguments.
  const calls = [Math.hypot(log, log.next()), Math.max(NaN, log), Math.min(date, date.setTime(23))];
  const n = JSON.parse('"3"');
  calls.push(Math.sin(n), Math.pow(n, 2), Math.imul(2, n), Math.atan2(n, 4), Math.abs(JSON.parse('null')));
  const texts = ['0', '-0'];
  const flags = new Set([false, true]);
  const mixed: (number | string | boolean)[] = [false, 2, '10'];
  // @ts-expect-error JavaScript converts each string, boolean or number.
  calls.push(Math.hypot(...terms()), Math.max(...flags, '2', ...mixed), Math.min(...'72', 4), Math.max(...mixed));
  // @ts-expect-error Numeric conversion preserves negative zero and hypot prioritizes infinity.
  calls.push(1 / Math.min(...texts), 1 / Math.max(...texts), Math.hypot(...['bad', 'Infinity']), Math.sin('1'));
  return log.trace + ':' + calls.join('|');
}
`, ['math']);
});

test('Math exhausts spreads before converting dates and objects in argument order', async t => {
  await compareStrings(t, `
class Trace {
  text = '';
  item(name: string, n: number): Item { this.text += name; return new Item(this, name, n); }
}
class Item {
  constructor(public trace: Trace, public name: string, public n: number) {}
  valueOf(): number {
    const trace = this.trace;
    trace.text += ':' + this.name;
    if (this.n < 0) throw new RangeError(this.name);
    return this.n;
  }
}
function* later(trace: Trace): Generator<number> { trace.text += 'g'; yield 2; trace.text += 'G'; }
function* dates(d: Date): Generator<Date> { yield d; d.setTime(4); yield new Date(3); }
function min(values: readonly Date[], date: Date): number {
  // @ts-expect-error The date changes after its handle is copied from the array.
  return Math.min(...values, date.setTime(8));
}
export function delayed(): string {
  const d = new Date(1);
  const values = [d, new Date(10)];
  const mixed: (number | Date | string)[] = [d, '2', 3];
  const nullable: (string | null)[] = ['4', null];
  const optional: (string | undefined)[] = ['4', undefined];
  // @ts-expect-error The runtime converts dates and primitive unions.
  const numbers = [min(values, d), Math.hypot(...dates(d)), Math.max(...mixed, d.setTime(7)), Math.min(...values)];
  const changing = [1, 9];
  numbers.push(Math.max(...changing, changing.pop()! - 1));
  // @ts-expect-error Empty members convert to 0 for null and NaN for undefined.
  numbers.push(Math.min(...nullable), Math.min(...optional));
  const trace = new Trace();
  const first = trace.item('a', 5);
  const group = [trace.item('b', 6), first];
  // @ts-expect-error Object conversions run after later arguments and generators.
  numbers.push(Math.max(first, ...group, ...later(trace), trace.item('c', 9)), Math.hypot(...group));
  const failing = [trace.item('bad', -1), first];
  try {
    // @ts-expect-error The throw should skip later conversions but still evaluate every argument.
    numbers.push(Math.min(...failing, ...later(trace), trace.item('last', 1)));
  } catch (e) { trace.text += '/' + String(e); }
  return trace.text + '|' + numbers.join('|');
}
`, ['delayed']);
});

test('Math functions outside the supported set fail at conversion', async t => {
  await rejects(t, [
    ['imul of one argument', '// @ts-expect-error\nexport function f(x: number): number { return Math.imul(x); }\n', /unsupported call/u],
    ['atan2 of one argument', '// @ts-expect-error\nexport function f(x: number): number { return Math.atan2(x); }\n', /unsupported call/u],
    ['hypot of bigints', '// @ts-expect-error\nexport function f(xs: bigint[]): number { return Math.hypot(...xs); }\n', /unsupported numeric conversion/u],
    ['sin of a bigint', '// @ts-expect-error\nexport function f(x: bigint): number { return Math.sin(x); }\n', /unsupported numeric conversion/u],
  ]);
});
