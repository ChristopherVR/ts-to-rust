// Code the compiler emits for speed (collections read in place under a field's lock, integer
// arithmetic, string building) must stay exact: each case runs in Node and as Rust and the
// results must match.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareStrings, success, workspace } from './support/compare.mjs';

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

// Consecutive writes to fields of one object run under one lock; a write whose value calls a
// method (which may touch the same object) is emitted on its own, so the call sees every
// earlier write. `map.set(k, f(map.get(k)))` updates the entry with one lookup.
const predicates = `
class Shape {
  static square = 2;
  static enabled = true;
  width = 2;
  height = 3;
  get changed(): boolean { this.width++; return true; }
  grow(): boolean { this.height++; return true; }
}
class Square extends Shape {}
function fits(shape: Shape): boolean {
  return (shape.width === Shape.square && shape instanceof Square)
    || (shape.width === shape.height && Shape.enabled);
}
function compare(shape: Shape, o: number): boolean {
  return shape.width === o && shape.height === o;
}
function base(shape: Shape): boolean {
  return shape instanceof Shape && shape.width > 0;
}
function both(shape: Shape, other: Shape): boolean {
  return shape.width < 3 && other.changed && shape.width === 3
    && shape.grow() && shape.height === 4;
}
export function predicates(): string {
  const a = new Shape();
  const b = new Square();
  const initial = String(fits(a)) + String(fits(b)) + String(base(b));
  Shape.square++;
  const changed = String(fits(b)) + String(both(a, a));
  a.width = 4;
  return initial + changed + String(fits(a)) + String(compare(a, 4)) + String(compare(a, 5));
}
`;

test('field tests preserve short circuiting, variant checks, aliasing and reentrant getters', async t => {
  await compareStrings(t, predicates, ['predicates']);
});

test('pure tests of one object and immutable statics use a single read lock', t => {
  const { write, read, compile } = workspace(t);
  write('entry.ts', predicates.replace('Shape.square++;', ''));
  success(compile());
  const rust = read('generated.rs');
  const fits = /fn fits\([\s\S]*?\n\}/u.exec(rust)?.[0];
  assert.ok(fits);
  assert.equal(fits.match(/\.with\(/gu)?.length, 1, fits);
  assert.match(fits, /matches!\(o,/u);
  assert.doesNotMatch(fits, /\.with_mut\(/u);
});

test('field writes under one lock match JavaScript, including re-entrant calls', async t => {
  await compareStrings(t, `
class Tally {
  private readonly counts = new Map<string, number>();
  private readonly order: string[] = [];
  total = 0;
  scaled = 1;
  last = '';
  zero = 0;
  add(word: string): void {
    this.total++;
    this.scaled = this.scaled * -0.5 + this.total;
    this.last = word;
    this.counts.set(word, (this.counts.get(word) ?? 0) + 1);
    this.order.push(word);
  }
  // The second write reads a method result that changes the same object.
  bump(): number {
    this.total += 10;
    return this.total;
  }
  reentrant(): string {
    this.total = 1;
    this.scaled = this.bump() + this.total;
    this.zero = -0;
    this.zero = this.zero * 1;
    return String(this.total) + ',' + String(this.scaled) + ',' + String(1 / this.zero);
  }
  nan(): string {
    this.scaled = NaN;
    this.scaled = this.scaled + 1;
    this.total = this.total - this.total;
    return String(this.scaled) + ',' + String(this.total);
  }
  // A set whose value reads another key, or two reads of the same key, is not one lookup.
  mixed(a: string, b: string): string {
    this.counts.set(a, (this.counts.get(b) ?? 100) + 1);
    this.counts.set(b, (this.counts.get(b) ?? 0) + (this.counts.get(b) ?? 0) + 2);
    this.counts.set(a, this.counts.has(a) ? 7 : 8);
    return this.dump();
  }
  dump(): string {
    const parts: string[] = [];
    for (const [word, count] of this.counts) parts.push(word + '=' + String(count));
    return parts.join(' ') + ' | ' + this.order.join(',') + ' | ' + String(this.total) + ' ' + String(this.scaled) + ' ' + this.last;
  }
}

export function tallied(): string {
  const tally = new Tally();
  for (const word of 'the cat and the hat and the bat'.split(' ')) tally.add(word);
  return tally.dump();
}

export function reentered(): string {
  const tally = new Tally();
  return tally.reentrant() + ' ' + tally.nan() + ' ' + tally.mixed('x', 'y') + ' ' + tally.mixed('y', 'x');
}
`, ['tallied', 'reentered']);
});

// A trimmed string compared or measured is read in place; the whitespace set is ECMAScript's,
// and surrogates (paired or lone) are never trimmed.
test('trim comparisons and case mapping handle every whitespace and surrogates', async t => {
  await compareStrings(t, `
const SAMPLES = ['', ' ', '\\t\\n\\v\\f\\r ', '\\u00a0\\u1680\\u2000\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff',
  ' a ', '\\u200b', '\\ud83d\\ude00 ', ' \\ud800', '\\udc00 ', 'x\\u3000y', '\\u180e'];

export function trims(): string {
  const out: string[] = [];
  for (const sample of SAMPLES) {
    out.push(String(sample.trim() === ''), String(sample.trimStart().length), String(sample.trimEnd().length),
      String(sample.trim() === sample), String(sample.trim() < 'b'));
  }
  return out.join(',');
}

export function cases(): string {
  const words = ['\\ud801\\udc00\\ud801\\udc28', 'ΣΑΣ', 'İstanbul', 'straße', '\\ud800A\\udc00b', 'ǅ'];
  const units = (text: string): string => {
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
    return out.join('.');
  };
  return words.map(word => units(word.toLowerCase()) + '/' + units(word.toUpperCase())).join(' ');
}
`, ['trims', 'cases']);
});

// A fresh array's strings are moved into the call or array that takes them last; earlier
// uses still see the string.
test('loops over fresh arrays move their strings only at the last use', async t => {
  await compareStrings(t, `
function shout(text: string): string {
  return text.toUpperCase() + '!';
}

export function moved(): string {
  const out: string[] = [];
  const lengths: number[] = [];
  for (const part of 'a,bb,,ccc'.split(',')) {
    lengths.push(part.length);
    out.push(shout(part));
  }
  for (const part of 'x y'.split(' ')) out.push(part);
  for (const part of ['p', 'q'].map(item => item + item)) {
    const kept = part;
    out.push(kept + part);
  }
  return out.join('|') + ' ' + lengths.join(',');
}
`, ['moved']);
});

// matchAll iterated in place: captures, index and length of each match, empty matches,
// surrogate pairs in unicode mode, non-ASCII first characters, and captures kept in a Map.
test('matchAll loops read matches in place and match JavaScript', async t => {
  await compareStrings(t, `
export function captures(): string {
  const out: string[] = [];
  for (const match of 'k1=v1; k2=v2;k3='.matchAll(/(\\w+)=(\\w*)/g)) {
    out.push(String(match.index) + ':' + (match[1] ?? '-') + '>' + (match[2] ?? '-') + '#' + String(match.length));
  }
  for (const match of 'aXbXX'.matchAll(/X*/g)) out.push(String(match.index) + '[' + (match[0] ?? '') + ']');
  for (const match of 'a\\ud83d\\ude00b\\ud800c'.matchAll(/./gu)) out.push(String(match.index) + '=' + String(match[0]?.length));
  for (const match of 'a\\ud83d\\ude00b'.matchAll(/[^a]/gu)) out.push('u' + String(match.index));
  for (const match of 'café naïve über'.matchAll(/[à-ü]+/g)) out.push(match[0] ?? '');
  for (const match of 'One two THREE'.matchAll(/t[a-z]+/gi)) out.push(match[0] ?? '');
  return out.join(' ');
}

export function counted(): string {
  const counts = new Map<string, number>();
  for (const match of 'the cat, the hat; the end'.matchAll(/[a-z]+/g)) {
    const word = match[0]!;
    counts.set(word, (counts.get(word) ?? 0) + word.length);
  }
  const parts: string[] = [];
  for (const [word, count] of counts) parts.push(word + count);
  return parts.join(',') + ' ' + 'a\\ud83d\\ude00b\\ud83d\\ude00'.split(/(?:)/u).length + ' ' + 'x1y22z'.split(/\\d+/).join('|');
}
`, ['captures', 'counted']);
});

// Integer ranges are planned per declaration: a binding that leaves the integers (a fraction,
// a sum that keeps growing) does not keep another binding of the same name in f64.
test('integer planning is per binding and stays exact', async t => {
  await compareStrings(t, `
export function shadowed(): string {
  const bytes = new Uint8Array([3, 1, 4, 1, 5, 9, 2, 6]);
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]! << 1);
  for (let i = 0.5; i < 3; i += 0.75) out.push(i);
  let total = 0;
  for (let i = bytes.length - 1; i >= 0; i--) total += bytes[i]! * i;
  if (bytes.length > 0) {
    let k = 1;
    for (let j = 0; j < 40; j++) k *= 3;
    out.push(k);
  }
  if (bytes.length > 1) {
    let k = 2147483647;
    k += 1;
    out.push(k, k | 0);
  }
  let i = -0;
  out.push(1 / i);
  i = 2 ** 53;
  out.push(i + 1, total);
  return out.join(',');
}
`, ['shadowed']);
});

// Optional fields under one lock, read in place by optional chains and truthiness tests.
test('optional fields of objects read in place match JavaScript', async t => {
  await compareStrings(t, `
class Item {
  inc?: number;
  prefix: string | null = null;
  next: Item | null = null;
  name?: string;
  touch(): void {
    this.inc = (this.inc ?? 0) + 1;
    this.inc = this.inc! + 1;
    this.prefix = this.prefix === null ? '' : this.prefix + 'p';
  }
}

export function fields(): string {
  const item = new Item();
  const out: string[] = [];
  for (let round = 0; round < 3; round++) {
    out.push(String(!!item.prefix), String(item.prefix?.length), String(item.name?.length), String(!!item.next));
    item.touch();
    if (round === 1) {
      item.next = new Item();
      item.name = '\\ud83d\\ude00';
    }
  }
  const empty: string | undefined = '';
  out.push(String(item.inc), String(item.prefix === 'pp'), String(item.prefix !== 'p'), String(item.name === '\\ud83d\\ude00'), String(empty === undefined));
  return out.join(',');
}
`, ['fields']);
});

// Array-index keys of a dictionary or an array-like class are held as integers (no text
// formatting), while property order stays ECMAScript's: indexes ascending, then other keys in
// insertion order.
test('integer-keyed properties keep JavaScript key order and values', async t => {
  await compareStrings(t, `
class List {
  [index: number]: string | undefined;
  length = 0;
  put(i: number, value: string): void {
    this[i] = value;
    if (i >= this.length) this.length = i + 1;
  }
  read(i: number): string {
    return this[i] ?? '-';
  }
}

export function arrayLike(): string {
  const list = new List();
  list.put(2, 'two');
  list.put(0, 'zero');
  list.put(-0, 'negzero');
  list.put(4294967294, 'max');
  list.put(4294967295, 'over');
  list.put(1.5, 'half');
  list.put(-1, 'neg');
  list.put(NaN, 'nan');
  list.put(1e21, 'big');
  return [0, -0, 2, 1, 4294967294, 4294967295, 1.5, -1, NaN, 1e21, 0.1 + 0.2].map(i => list.read(i)).join(',');
}

export function recordOrder(): string {
  const record: Record<string, number> = {};
  const keys = ['10', 'b', '2', '01', 'a', '4294967295', '4294967294', '-1', '0', '1.5', '2'];
  keys.forEach((key, i) => { record[key] = i; });
  delete record['10'];
  record['10'] = 99;
  delete record['b'];
  record['b'] = 98;
  return Object.keys(record).join(',') + ' ' + Object.values(record).join(',') + ' ' + String(record['01']) + String(record['1']);
}
`, ['arrayLike', 'recordOrder']);
});

// A `while` loop's counter is an integer when the loop's test bounds it and one top-level
// update is its only change; the values JavaScript sees stay the same.
test('while-loop counters stay exact', async t => {
  await compareStrings(t, `
export function counters(): string {
  const items = [5, 3, 8, 1];
  const out: number[] = [];
  let i = items.length - 1;
  while (i >= 0) {
    out.push(items[i]! * i);
    i--;
  }
  out.push(i);
  let j = 0;
  while (j < items.length) {
    j += 2;
    if (j === 2) continue;
    out.push(j);
  }
  let k = 10;
  while (k > 0.5) {
    out.push(k);
    k -= 3;
  }
  let m = -5;
  while (m <= 2) {
    m += 1;
    if (m === 0) break;
  }
  out.push(k, m, 1 / (m - m));
  // Locals of a callback are planned in the callback; one shared with an inner closure is not.
  const sums = items.map(value => {
    let n = value;
    let total = 0;
    while (n > 0) {
      total += n;
      n -= 2;
    }
    let shared = 0;
    [1, 2].forEach(step => { shared += step * n; });
    return total * 1000 + shared + n;
  });
  return out.join(',') + ' ' + sums.join(',');
}
`, ['counters']);
});

// Comparisons and fallbacks that read one object field together with locals and literals run
// under the object's lock, reading the field in place; returned locals are moved out.
test('in-place field comparisons, ?? views and returned moves match JavaScript', async t => {
  await compareStrings(t, `
interface Entry { prefix: string | null; namespace: string | null }

class Element {
  prefix: string | null = null;
  namespaceURI: string | null = null;
  name?: string;
  constructor(prefix: string | null, namespaceURI: string | null) {
    this.prefix = prefix;
    this.namespaceURI = namespaceURI;
  }
}

function matches(element: Element | null, entry: Entry, label: string | undefined): string {
  const out: string[] = [];
  out.push(String(entry.namespace === element!.namespaceURI));
  out.push(String(entry.prefix === '' && entry.namespace === element!.namespaceURI));
  out.push(String(element!.prefix !== entry.prefix));
  out.push(String(!!element!.name), String(element!.name === label));
  const text = label ?? 'fallback';
  out.push(text, String((label ?? 'x').length), /^[a-z]+$/.test(label ?? 'undefined') ? 'word' : 'other');
  return out.join(',');
}

function pair(a: string, b: string | undefined): string[] {
  let first = a;
  first = first + '!';
  const second = b ?? '';
  const both = first + second;
  if (both.length > 100) {
    return [both, both];
  }
  return [first, second, both];
}

function kept(value: string): string {
  const copies: string[] = [];
  const result = value + '?';
  copies.push(result);
  try {
    return result;
  } finally {
    copies.push(result);
  }
}

export function run(): string {
  const element = new Element('w', 'urn:x');
  const entries: Entry[] = [
    { prefix: '', namespace: 'urn:x' },
    { prefix: 'w', namespace: null },
    { prefix: null, namespace: 'urn:y' },
  ];
  const out: string[] = [];
  for (const entry of entries) {
    out.push(matches(element, entry, undefined), matches(element, entry, 'word'));
  }
  element.name = '';
  out.push(matches(element, entries[0]!, ''));
  element.name = 'w\\ud83d\\ude00';
  out.push(matches(new Element(null, null), entries[2]!, 'w\\ud83d\\ude00'));
  out.push(pair('a', undefined).join('|'), pair('b', 'c').join('|'), kept('k'));
  return out.join(' ');
}
`, ['run']);
});

// An array element bound and then only read for its fields, by statements that run no code
// and write nothing, is read in place under the array's lock; anything else copies it out.
test('array elements read in place match JavaScript', async t => {
  await compareStrings(t, `
interface Ns { prefix: string | null; namespace: string | null; depth: number }

class Scope {
  items: Ns[] = [];
  label = 'scope';
  add(prefix: string | null, namespace: string | null, depth: number): void {
    this.items.push({ prefix, namespace, depth });
  }
  reset(): void {
    this.items = [{ prefix: 'replaced', namespace: 'x', depth: 9 }];
  }
  touch(): string {
    this.items.push({ prefix: 'late', namespace: null, depth: -0 });
    return this.label;
  }
}

function lookup(scope: Scope, prefix: string): string | null {
  let i = scope.items.length;
  while (i--) {
    const ns = scope.items[i];
    if (ns!.prefix === prefix) {
      return ns!.namespace;
    }
  }
  return 'none';
}

function describe(scope: Scope, at: number): string {
  const ns = scope.items[at];
  let text = ns!.prefix ? ns!.prefix + ':' + (ns!.namespace ?? 'null') : '(default)';
  if (ns!.depth === 0 && 1 / ns!.depth < 0) {
    text = text + ' -0';
  }
  if (ns!.namespace === scope.label || ns!.depth > 1) {
    text = text + ' deep';
  }
  return text + ' ' + String(ns!.depth) + ' ' + String((ns!.prefix ?? '').length);
}

function counted(scope: Scope): string {
  let total = '';
  for (let ns = scope.items[0], n = 0; n < 2; n++) {
    total = total + String(ns!.prefix) + String(ns!.depth);
  }
  return total;
}

function changed(scope: Scope): string {
  const ns = scope.items[0];
  const before = ns!.prefix;
  const label = scope.touch();
  scope.reset();
  return String(before) + ' ' + label + ' ' + String(ns!.prefix) + ' ' + String(ns!.depth) + ' ' + String(scope.items.length);
}

export function run(): string {
  const scope = new Scope();
  scope.add('', 'urn:default', 0);
  scope.add('w', 'urn:w', 1);
  scope.add('w', 'urn:w2', 2);
  scope.add(null, null, -0);
  scope.add('\\ud83d\\ude00', 'scope', NaN);
  const out: string[] = [];
  for (const prefix of ['', 'w', 'x', '\\ud83d\\ude00']) out.push(String(lookup(scope, prefix)));
  for (let at = 0; at < 5; at++) out.push(describe(scope, at));
  out.push(scope.touch(), describe(scope, 5), String(lookup(scope, 'late')), counted(scope));
  out.push(changed(scope), describe(scope, 0), String(lookup(scope, 'replaced')));
  return out.join(' | ');
}
`, ['run']);
});

// String parameters of private functions are lent to the callee instead of copied; values
// the callee keeps, returns or passes on are still copies.
test('strings lent to private functions match JavaScript', async t => {
  await compareStrings(t, `
class Holder {
  name: string | null = null;
  tag: string | undefined = undefined;
  kept: string[] = [];
}

function measure(text: string, label: string | undefined, prefix: string | null | undefined): string {
  const parts: string[] = [];
  parts.push(String(text.length), label ?? 'U', prefix === null ? 'N' : prefix === undefined ? 'U' : prefix);
  if (text === label) parts.push('same');
  if (prefix) parts.push(prefix + ':' + text);
  return parts.join(',');
}

function echo(text: string): string {
  return text;
}

function nest(text: string, depth: number): string {
  if (depth <= 0) return measure(text, text, text);
  return nest(text, depth - 1) + '/' + echo(text);
}

function keep(holder: Holder, text: string, tag: string | undefined): void {
  holder.kept.push(text);
  holder.tag = tag;
  holder.name = text + '!';
}

export function run(): string {
  const out: string[] = [];
  const holder = new Holder();
  const local = 'w\\ud83d\\ude00';
  out.push(measure('abc', undefined, null), measure(local, local, undefined), measure('', '', ''));
  out.push(measure(local + 'x', holder.tag, holder.name), nest(local, 2), echo(local.slice(1)));
  keep(holder, local, 'T');
  out.push(measure(holder.kept[0]!, holder.tag, holder.name), String(holder.name), holder.kept.join('|'));
  let moving = 'm';
  for (let i = 0; i < 3; i++) {
    moving = echo(moving + String(i));
    out.push(measure(moving, moving, moving));
  }
  return out.join(' ; ');
}
`, ['run']);
});
