import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';

const loops = readFileSync(new URL('../scripts/bench/loops.ts', import.meta.url), 'utf8');

const recurrences = `
function unsigned(bytes: Uint8Array): number {
  let h = 4294967295;
  for (let i = 0; i < bytes.length; i++) h = (h * 257 + bytes[i]!) >>> 0;
  return h;
}
function signed(bytes: Uint8Array): number {
  let h = -13;
  for (let i = 0; i < bytes.length; i++) h = (Math.imul(h, 2654435761) + bytes[i]!) | 0;
  return h;
}
function shifted(text: string): number {
  let h = -1;
  for (let i = 0; i < text.length; i++) h = ((h << 35) + h + text.charCodeAt(i)) | 0;
  return h;
}
function rounded(text: string): number {
  let h = 2147483647;
  for (let i = 0; i < text.length; i++) h = (h * 2654435761 + text.charCodeAt(i)) | 0;
  return h;
}
function short(text: string): number {
  let h = 1;
  for (let i = 0; i + 1 < text.length; i++) h = (h * 3 + text.charCodeAt(i)) | 0;
  return h;
}
function unchecked(text: string): number {
  let h = 4;
  for (let i = 0; i < text.length; i++) h = (h * 17 + text.charCodeAt(i + 1)) | 0;
  return h;
}
export function recurrences(): string {
  const source = new Uint8Array([255, 0, 3, 66, 9, 8, 64, 2, 127, 253, 1, 42, 7, 0, 0, 0, 12, 9]);
  let s = '';
  for (let i = 0; i <= source.length; i++) {
    const data = source.slice(0, i);
    const text = '😀\\ud800abcdefghijk123456'.slice(0, i);
    s += [unsigned(data), signed(data), shifted(text), rounded(text), short(text), unchecked(text)].join(',') + '|';
  }
  return s;
}
`;

test('grouped recurrences preserve remainders, shifts, seeds, wraparound and double rounding', async t => {
  await compareStrings(t, recurrences, ['recurrences']);
});

test('only exact whole-input recurrences can be regrouped', t => {
  const { write, read, compile } = workspace(t);
  write('entry.ts', recurrences);
  success(compile());
  const rust = read('generated.rs');
  assert.match(rust, /::polynomial::<257, _>/u);
  assert.match(rust, /::polynomial::<2654435761, _>/u);
  assert.match(rust, /::polynomial::<9, _>/u);
  assert.equal(rust.match(/::polynomial::/gu)?.length, 3);
});

test('strided records and partial final groups keep their original index bounds', async t => {
  await compareStrings(t, `
function records(data: Uint8Array): string {
  let pairs = 0;
  for (let i = 0; i + 2 <= data.length; i += 2) pairs += data[i]! + data[i + 1]!;
  let padded = 0;
  for (let i = 1; i + 1 < data.length; i += 3) padded += data[i - 1]! + data[i + 1]! + (data[i + 2] ?? 37);
  let count = 0;
  for (let i = 0; i + 3 < data.length; i += 4) if (data[i]! > 0) count += i;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += data[i]!;
  return [pairs, padded, count, sum].join(',');
}
export function strides(): string {
  const all = new Uint8Array([0, 12, 8, 157, 2, 92, 255, 6, 99, 0, 1, 1, 8, 9, 7, 3, 4]);
  let result = '';
  for (let n = 0; n <= all.length; n++) result += records(all.slice(0, n)) + '|';
  return result;
}
`, ['strides']);
});

test('consecutive numeric writers keep captured arrays, local scopes and argument evaluation', async t => {
  const source = `
function pairs(words: Uint32Array): number {
  const __tsr_word0 = 12;
  const write = (i: number, value: number) => {
    const lo = (words[i + 1]! >>> 0) + (value >>> 0);
    words[i] = (words[i]! + Math.floor(lo / 4294967296)) >>> 0;
    words[i + 1] = lo >>> 0;
  };
  write(0, __tsr_word0);
  write(2, 17);
  return __tsr_word0;
}
export function writers(): string {
  const first = new Uint32Array([100, 4294967295, 3, 25]);
  const __tsr_word0 = pairs(first);
  const words = new Uint16Array([100, 5, 3, 25]);
  const update = (i: number, value: number) => { words[i] = value + value; };
  let n = 0;
  update(2, ++n);
  const late = (i: number) => { words[i] = words[i]! + 1; };
  late(3);
  const saved = words[3]!;
  late(3);
  return [first[0]!, first[1]!, first[2]!, first[3]!, words[2]!, words[3]!, n, saved, __tsr_word0].join(',');
}
`;
  await compareStrings(t, source, ['writers']);
  const { write, read, compile } = workspace(t);
  write('entry.ts', source);
  success(compile());
  const rust = read('generated.rs');
  assert.doesNotMatch(rust, /let (?:mut )?write = \|/u);
  assert.match(rust, /let (?:mut )?late = \|/u);
});

test('table recurrences check linearity, retain seeds and process every remainder', async t => {
  const source = `
function make(change: boolean): Uint32Array {
  const items = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    items[i] = ((i << 24) ^ (i << 8) ^ i) >>> 0;
  }
  if (change) items[3] = 5;
  return items;
}
const good = make(false);
const nonlinear = make(true);
const tiny = new Uint32Array([0, 1]);
function fold(input: Uint8Array): number {
  let state = 4294967295;
  for (let i = 0; i < input.length; i++) state = good[(state ^ input[i]!) & 255]! ^ (state >>> 8);
  return state;
}
function separate(input: Uint8Array): number {
  let state = 0;
  for (let i = 0; i < input.length; i++) state = nonlinear[(state ^ input[i]!) & 255]! ^ (state >>> 8);
  return state;
}
function small(input: Uint8Array): number {
  let state = 0;
  for (let i = 0; i < input.length; i++) state = tiny[(state ^ input[i]!) & 255]! ^ (state >>> 8);
  return state;
}
function different(input: Uint8Array): number {
  let state = 1;
  for (let i = 0; i < input.length; i++) state = good[(state ^ input[i]!) & 255]! ^ (state >>> 7);
  return state;
}
export function tables(): string {
  const bytes = new Uint8Array(4112);
  let out = String(fold(new Uint8Array(0))) + ':' + String(small(bytes));
  for (let i = 0; i < bytes.length; i++) bytes[i] = i * 97 + 3;
  for (let n = 4095; n <= bytes.length; n++) {
    const slice = bytes.slice(0, n);
    out += '|' + [fold(slice), separate(slice), different(slice)].join(',');
  }
  return out;
}
`;
  await compareStrings(t, source, ['tables']);
  const { write, read, compile } = workspace(t);
  write('entry.ts', source);
  success(compile());
  assert.equal(read('generated.rs').match(/::xor_table\(/gu)?.length, 3);
});

test('prefix sums preserve tails, partial ranges, fractional seeds and double rounding', async t => {
  const source = `
function totals(bytes: Uint8Array, a: number, b: number): string {
  for (let i = 0; i < bytes.length; i++) {
    a += bytes[i]!;
    b += a;
  }
  return [a, b].join(',');
}
function blocks(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let start = 0; start < bytes.length; start += 27) {
    const end = Math.min(bytes.length, start + 27);
    for (let i = start; i < end; i++) {
      a += bytes[i]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}
function changing(bytes: Uint8Array): number {
  let a = 5;
  let b = 4;
  for (let i = 0; i < a; i++) {
    a += bytes[i]!;
    b += a;
  }
  return b;
}
export function sums(): string {
  const small = new Uint8Array([3,0,0,1,0,0,0,0,0,43,255,0,2,1,9,4,7,2,1,3]);
  let text = '';
  for (let size = 0; size <= small.length; size++) text += totals(small.slice(0, size), -7, 40) + '/';
  const big = new Uint8Array(131079).fill(255);
  return text + [totals(big, 4294967295, 1), totals(small, .1, .2), totals(small, 9007199254740992, 0),
    totals(small, 0, 9007199254740992), totals(big, -4294967295, -200), String(blocks(big)), String(changing(small))].join('|');
}
`;
  await compareStrings(t, source, ['sums']);
  const { write, read, compile } = workspace(t);
  write('entry.ts', source);
  success(compile());
  assert.equal(read('generated.rs').match(/::prefix_sums\(/gu)?.length, 2);
});

test('integer reductions, hashes and split iterators match Node on short and long inputs', async t => {
  await compareStrings(t, loops + `
function bytes(data: Uint8Array): string {
  return [byteSum(data), squareSum(data), differences(data), highBytes(data),
    histogram(data), hash(data), rolling(data)].join(',');
}
function lines(text: string): string {
  let out = '';
  for (const line of text.split('\\n')) {
    out += String(line.length) + '/' + String(line.charCodeAt(0)) + ',';
  }
  return out + ':' + lineCount(text) + ':' + textHash(text) + ':' + lineStarts(text);
}
export function measure(): string {
  const full = new Uint8Array(70000).fill(255);
  return bytes(new Uint8Array(0)) + '|' + bytes(new Uint8Array([2, 255, 128, 0, 3, 129]))
    + '|' + bytes(full) + '|' + lines('') + '|' + lines('\\n<文\\n\\n😀\\ud800\\n<\\n');
}
`, ['measure']);
});

test('counted loops preserve effects, rounding, missing characters and split snapshots', async t => {
  await compareStrings(t, `
function selected(text: string): string {
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    total += code * code;
  }
  let missing = 0;
  for (let i = 0; i < text.length; i++) missing += text.charCodeAt(i + 1);
  let skipped = 0;
  for (let i = 0; i < text.length; i++) {
    i++;
    skipped += text.charCodeAt(i);
  }
  let snapshot = text;
  let size = 0;
  for (const line of snapshot.split(',')) {
    snapshot = 'z';
    size += line.length;
  }
  let shortened = text;
  let tail = 0;
  for (let i = 0; i < shortened.length; i++) {
    shortened = '';
    tail += shortened.charCodeAt(i);
  }
  return [total, missing, skipped, size, tail].join(',') + snapshot;
}
function totals(data: Uint8Array): string {
  let rounded = 0;
  for (let i = 0; i < data.length; i++) rounded += data[i]! === 0 ? 1 : 9007199254740992;
  let previous = 0;
  for (let i = 0; i < data.length; i++) previous += previous + data[i]!;
  let calls = 0;
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[calls++]!;
  let half = 0.5;
  for (let i = 0; i < data.length; i++) half += data[i]!;
  return [rounded, previous, calls, sum, half].join(',');
}
export function run(): string {
  return totals(new Uint8Array([1, 0, 0, 0, 0])) + '/' + selected(',a,,b,c') + '/' + selected('');
}
`, ['run']);
});

test('module arrays keep state on early reads, partial fills, shared and reentrant uses', async t => {
  await compareStrings(t, `
const early = new Uint32Array(4);
const partial = new Uint32Array(4);
const shared = new Uint32Array(4);
const recursive = new Uint32Array(4);
function restore(n: number): number {
  for (let i = 0; i < 4; i++) recursive[i] = n + i;
  if (n > 1) restore(n - 1);
  return recursive[0]!;
}
function observe(): number { return shared[3]!; }
export function run(): string {
  for (let i = 0; i < 4; i++) early[i] = early[i]! + i + 1;
  for (let i = 0; i < 3; i++) partial[i] = i;
  partial[3] = partial[3]! + 1;
  for (let i = 0; i < 4; i++) shared[i] = i + 4;
  return [early[1]!, partial[3]!, observe(), restore(3)].join(',');
}
`, ['run', 'run', 'run']);
});

test('bit helpers evaluate their arguments once and fixed tables keep integer conversions', async t => {
  await compareStrings(t, `
const table = new Uint32Array([4294967296, -1, 2147483648, 7]);
function rotate(x: number, n: number): number { return (x << n) | (x >>> (32 - n)); }
function mix(x: number, y: number): number { return (y + x + y) | 0; }
function read(i: number): number { return table[i]!; }
export function run(): string {
  let n = 0;
  const first = mix(n++, n++);
  const second = rotate(read(n++), 3);
  let i = 0;
  const next = () => ++i;
  const result = mix(next(), next());
  return [first, second, n, result, i, read(0), read(1), read(2)].join(',');
}
`, ['run']);
});

test('private scratch arrays, integer sums and literal lookups avoid shared cells and temporary vectors', t => {
  const { write, read, compile } = workspace(t);
  write('entry.ts', loops + `
import { alphabet } from './chars';
// Same local name as histogram. Only this function needs a dynamic array.
export function dynamic(): Uint32Array {
  const counts = new Uint32Array(256);
  return counts;
}
const scratch = new Uint32Array(8);
const table = new Uint32Array([1, 3, 5, 7]);
function turn(x: number, n: number): number { return (x >>> n) | (x << (32 - n)); }
export function encode(seed: number): string {
  for (let i = 0; i < 4; i++) scratch[i] = seed + table[i]!;
  for (let i = 4; i < 8; i++) scratch[i] = turn(scratch[i - 4]!, 1);
  let text = '';
  for (let i = 0; i < 8; i++) text += alphabet[scratch[i]! & 3]!;
  return text;
}
`);
  write('chars.ts', "export const alphabet = 'abcd';");
  success(compile());
  const rust = read('generated.rs');
  assert.match(rust, /let mut scratch: \[u32; 8\]/u);
  assert.match(rust, /let mut counts: \[u32; 256\]/u);
  assert.match(rust, /static TABLE: \[u32; 4\]/u);
  assert.match(rust, /text\.push\(/u);
  assert.match(rust, /\.sum::<u32>\(\)/u);
  assert.match(rust, /\.split\(\|&unit\|/u);
  assert.doesNotMatch(rust, /fn turn\(|::char_code_at\(|::int32_value\(/u);
  success(compile(['--target', 'browser']));
});
