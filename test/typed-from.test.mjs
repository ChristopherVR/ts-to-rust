// `Uint8Array.from` (and `Uint32Array.from`, `Int32Array.from`) compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
function show(bytes: Uint8Array): string { const out: number[] = []; for (const b of bytes) out.push(b); return out.join(','); }
function words(xs: Uint32Array): string { const out: number[] = []; for (let i = 0; i < xs.length; i++) out.push(xs[i]!); return out.join(','); }
function ints(xs: Int32Array): string { const out: number[] = []; for (let i = 0; i < xs.length; i++) out.push(xs[i]!); return out.join(','); }

export function plain(): string {
  const numbers = [1, 255, 256, -1, 1.9, -0, NaN, Infinity, 300.5];
  const copy = Uint8Array.from(new Uint8Array([7, 8, 9]));
  return show(Uint8Array.from(numbers)) + ' ' + show(copy) + ' ' + Uint8Array.from([] as number[]).length;
}

export function mapped(): string {
  const octets = 'e2%82%ac'.split('%');
  const bytes = Uint8Array.from(octets, (octet) => Number.parseInt(octet, 16));
  const indexed = Uint8Array.from([10, 20, 30], (value, index) => value * index + 250);
  const unsigned = Uint32Array.from([1, -1, 2 ** 32 + 5], (value) => value * 3);
  const signed = Int32Array.from([2 ** 31, -(2 ** 31) - 1]);
  const local = new Uint8Array([104, 105]);
  return show(bytes) + ' ' + show(indexed) + ' ' + words(unsigned) + ' ' + ints(signed) + ' '
    + new TextDecoder().decode(bytes) + new TextDecoder().decode(Uint8Array.from(octets, (octet) => Number.parseInt(octet, 16))) + new TextDecoder().decode(local);
}
`;

test('typed array from() matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['plain', 'mapped']);
});

test('typed array from collects iterables before mapping, including strings and typed sources', async t => {
  await compareStrings(t, `
let trace = '';
function* values(): Generator<number> { trace += 'a'; yield -1; trace += 'b'; yield 257; trace += 'c'; }
export function run(): string {
  const text = Uint32Array.from('a😀b', (c, i) => c.codePointAt(0)! + i);
  const unique = Uint8Array.from(new Set([1, 258, 1, -1]));
  const scores = new Set(['a', 'bc']);
  const lengths = Uint8Array.from(scores, (word, pos) => word.length + pos);
  const input = new Uint8Array([10, 20, 30]);
  const mapped = Int16Array.from(input, (n, i) => n - i);
  const generated = Uint8Array.from(values(), (v, i) => { trace += String(i); return v; });
  const map = new Map<string, number>([['x', -1], ['y', 300]]);
  const nums = Uint8ClampedArray.from(map.values());
  return [text.join(), unique.join(), lengths.join(), mapped.join(), generated.join(), trace, nums.join()].join('/');
}
`, ['run']);
});

test('Array.of and typed array of handle mixed spreads and convert after evaluation', async t => {
  await compareStrings(t, `
export function make(): string {
  const source = [1, 256, -1];
  const a = Uint8Array.of(511, ...source, source.pop()!, ...source);
  const b = Int8Array.of(...a, ...new Set([129, -129]), ...[]);
  const c = Float32Array.of(0.1, ...source, NaN, Infinity);
  const d = Array.of('start', ...'ab😀', 'end');
  const e = Array.of<number>();
  e.push(...a);
  return [a.join(), b.join(), c.join(), d.join(), e.join()].join('/');
}
`, ['make']);
});

test('TypedArray.from snapshots the original elements when the mapper changes the source', async t => {
  await compareStrings(t, `
export function snapshot(): string {
  const xs = [1, 2, 3];
  const words = new Uint8Array([4, 5, 6]);
  const first = Uint8Array.from(xs, (x, i) => {
    if (i === 0) xs.pop();
    return x;
  });
  const second = Uint16Array.from(words, (x, i) => {
    if (i === 0) words[2] = 99;
    return x;
  });
  return [first.join(), xs.join(), second.join(), words.join()].join('/');
}
`, ['snapshot']);
});

test('Array.of preserves collection identity and respects a shadowed Array', async t => {
  await compareStrings(t, `
function shadow(): number {
  const Array = { of: (n: number): number => n * 2 };
  return Array.of(8);
}
export function run(): string {
  const inner = [1, 2];
  const outer = Array.of(inner, inner);
  inner.push(3);
  return [outer[0]!.join(), String(outer[1] === inner), String(shadow())].join('/');
}
`, ['run']);
});

test('typed array from() outside the supported forms fails at conversion', async t => {
  await rejects(t, [
    ['thisArg', 'export function f(): number { return Uint8Array.from([1], (v) => v, undefined).length; }\n', /takes a source and an optional mapping function/u],
  ]);
});
