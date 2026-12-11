// Code the compiler emits for speed (collections read in place under a field's lock, integer
// arithmetic, string building) must stay exact: each case runs in Node and as Rust and the
// results must match.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('Map and Set fields are read in place, with the key evaluated before the lock', async t => {
  await compareStrings(t, `
class Counter {
  private readonly counts = new Map<string, number>();
  private readonly ids = new Map<number, string>();
  readonly seen = new Set<string>();
  add(word: string): number {
    this.counts.set(word, (this.counts.get(word) ?? 0) + 1);
    return this.counts.get(word) ?? -1;
  }
  // The key's evaluation changes the same map: JavaScript looks up after it ran.
  bump(word: string): string {
    this.counts.set(word, 100);
    return word;
  }
  reentrant(word: string): string {
    return String(this.counts.get(this.bump(word))) + ':' + String(this.counts.has(this.bump(word + '!')));
  }
  label(id: number): string {
    this.ids.set(id, 'id' + id);
    return (this.ids.get(id) ?? '-') + (this.ids.get(-0) ?? '-') + (this.ids.get(NaN) ?? '-') + String(this.ids.has(0));
  }
  mark(word: string): boolean {
    const fresh = !this.seen.has(word);
    this.seen.add(word);
    return fresh;
  }
}

export function counted(): string {
  const counter = new Counter();
  const out: number[] = [];
  for (const word of ['a', 'b', 'a', 'c', 'a', 'b']) out.push(counter.add(word));
  return out.join(',') + ' ' + counter.reentrant('z') + ' ' + counter.reentrant('a');
}

export function numbered(): string {
  const counter = new Counter();
  return [counter.label(0), counter.label(NaN), counter.label(1.5)].join(' ');
}

export function marked(): string {
  const counter = new Counter();
  return ['x', 'y', 'x'].map(word => String(counter.mark(word))).join(',');
}
`, ['counted', 'numbered', 'marked']);
});

// Numbers proved integral are computed with Rust integers; every result must still be the
// double JavaScript computes: sums beyond int32, `-0`, NaN operands, shift counts, wrapping.
test('integer arithmetic matches JavaScript at the edges', async t => {
  await compareStrings(t, `
const VALUES = [0, -0, 1, -1, 1.5, -1.5, 255, 256, 2147483647, -2147483648, 2147483648, 4294967295, 4294967296,
  9007199254740991, -9007199254740992, 1e21, NaN, Infinity, -Infinity];

function show(values: number[]): string {
  return values.map(v => (v === 0 && 1 / v < 0 ? '-0' : String(v))).join(',');
}

export function conversions(): string {
  const out: number[] = [];
  for (const v of VALUES) {
    const x = v | 0;
    const y = v >>> 0;
    const s = x + x;
    const d = y + y;
    const m = x - y;
    const p = y * 2;
    const n = ~x;
    const z = x - x;
    const e = x ^ x;
    const r = y % 7;
    out.push(x, y, s, d, m, p, n, z, e, r, x & -1, x | 0, x ^ 0, y >>> 0, x & 0, Math.max(x, y), Math.min(x, -3));
  }
  return show(out);
}

export function shifts(): string {
  const out: number[] = [];
  const counts = [0, 1, 7, 8, 16, 24, 31, 32, 33, -1, 1.5, NaN];
  for (const v of VALUES) {
    const x = v | 0;
    for (const c of counts) out.push(x << c, x >> c, x >>> c, (x << 24) >> 24, (x << 8) >>> 8);
    out.push(x << 31, x >> 33, x >>> 32, 1 << 32, -1 >>> 31, x << 0, x >> 0);
  }
  return show(out);
}

export function negativeZero(): string {
  let k = 0;
  const minus = -1;
  k *= minus;
  let r = -5 | 0;
  const q = r % 5;
  const w = -0 | 0;
  let t = 0;
  t -= 0;
  return show([1 / k, 1 / q, 1 / w, 1 / t, 1 / (r - r), 1 / Math.min(0, -0)]);
}

export function counters(): string {
  const bytes = new Uint8Array(10);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i * 37 + 3;
  let up = 0;
  for (let i = 0; i < bytes.length; i++) up = (up << 1) ^ bytes[i]!;
  let down = 0;
  for (let i = bytes.length - 1; i >= 0; i--) down = down * 3 + bytes[i]!;
  let i = 0;
  let triples = 0;
  for (; i + 2 < bytes.length; i += 3) triples += (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
  let skipped = 0;
  for (let j = 0; j <= 20; j += 4) {
    if (j % 8 === 0) continue;
    skipped += j;
  }
  let big = 2147483647;
  big += 1;
  big += 2147483647;
  return show([up, down, triples, i, skipped, big, big | 0, big >>> 0]);
}

export function wraps(): string {
  let h = 0;
  const text = 'The quick brown fox jumps over the lazy dog';
  for (let i = 0; i < text.length; i++) h = ((h << 5) - h + text.charCodeAt(i)) | 0;
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i);
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  let x = 0x7fffffff;
  x += 1;
  let y = 0;
  y -= 1;
  y >>>= 0;
  let z = 5;
  z <<= 30;
  z >>= 2;
  return show([h, (crc ^ 0xffffffff) >>> 0, x, y, z]);
}

export function typedReads(): string {
  const bytes = new Uint8Array([0, 1, 127, 128, 255]);
  const signed = new Int8Array([0, 1, 127, -128, -1]);
  const words = new Uint32Array([0, 1, 0x7fffffff, 0x80000000, 0xffffffff]);
  const ints = new Int32Array([0, -1, 0x7fffffff, -0x80000000, 5]);
  const halves = new Uint16Array([0, 65535, 32768]);
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    out.push(bytes[i]! << 24, signed[i]! >>> 0, words[i]! | 0, words[i]! + words[i]!, ints[i]! - 1, ints[i]! >>> 1);
  }
  for (let i = 0; i < halves.length; i++) out.push(halves[i]! * halves[i]!, halves[i]! ^ 0xffff);
  for (const index of [-1, -0, 0, 1.5, 4, 5, 2 ** 32, 2 ** 40, NaN]) {
    out.push(bytes[index] ?? -1, words[index | 0] ?? -1, bytes[index >>> 0] ?? -1);
  }
  let total = 0;
  for (let i = -2; i < bytes.length + 2; i++) total += (bytes[i] ?? 1000) + (words[i] ?? 0);
  out.push(total);
  return show(out);
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function appends(): string {
  let out = '';
  for (let i = 0; i < 70; i += 7) {
    const n = (i * 2654435761) >>> 0;
    out += ALPHABET[n & 63]! + ALPHABET[(n >> 6) & 63]! + '=' + (n % 1000) + '|';
  }
  let twice = 'ab';
  twice += twice;
  twice += 'x' + twice;
  const chars = ['p', 'q'];
  for (const c of chars) out += c + ALPHABET[c.length]!;
  return out + ' ' + twice + ' ' + (ALPHABET[64] ?? 'none') + (ALPHABET[-1] ?? 'none');
}

export function conditionals(): string {
  const out: number[] = [];
  for (const v of VALUES) {
    const a = v | 0;
    const b = v >>> 0;
    const pick = a < 0 ? a & 0xff : b >>> 24;
    out.push(pick, a === b ? 1 : 0, a < b ? 1 : 0, a !== -1 ? 1 : 0, (a & 1) === 1 ? 1 : 0);
  }
  return show(out);
}
`, ['conversions', 'shifts', 'negativeZero', 'counters', 'wraps', 'typedReads', 'appends', 'conditionals']);
});

// Sorting merges sorted runs; the order must stay stable for every length, with NaN and
// mixed comparator results.
test('sorting long arrays is stable and matches JavaScript', async t => {
  await compareStrings(t, `
interface Entry {
  word: string;
  count: number;
}

function entries(length: number): Entry[] {
  const out: Entry[] = [];
  let seed = 7;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    out.push({ word: 'w' + String(i), count: seed % 13 });
  }
  return out;
}

export function sorted(): string {
  const parts: string[] = [];
  for (const length of [0, 1, 2, 31, 32, 33, 63, 64, 65, 100, 257, 1000]) {
    const list = entries(length);
    list.sort((a, b) => b.count - a.count);
    parts.push(list.map(entry => entry.word).join(' '));
    const numbers = list.map(entry => entry.count * 1.5 - 4);
    numbers.sort((a, b) => (a === 2 ? NaN : a - b));
    parts.push(numbers.join(','));
    const words = list.map(entry => entry.word);
    words.sort();
    parts.push(words.slice(0, 5).join(','));
  }
  return parts.join('|');
}

export function ties(): string {
  const list = entries(500);
  list.sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : 1));
  return list.slice(0, 40).map(entry => entry.word + ':' + String(entry.count)).join(',');
}
`, ['sorted', 'ties']);
});
