import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A closure that assigns a collection local of its function (`buf = nbuf`) takes it as a
// leading parameter it changes, lent at each call, so the closure and the function see one
// current array; `buf![i] = v` writes through an optional local; `return buf ?? fresh`; a
// returned window of a local typed array is a copy (nothing else sees the buffer).
const GROWN = `
function slc(v: Uint8Array | undefined, s: number, e: number): Uint8Array {
  const n: Uint8Array = new Uint8Array(e - s);
  n.set(v!.subarray(s, e));
  return n;
}
function inflt(dat: Uint8Array, buf?: Uint8Array): Uint8Array {
  const sl: number = dat.length;
  if (!sl) return buf ?? new Uint8Array(0);
  const noBuf: boolean = !buf;
  if (noBuf) buf = new Uint8Array(2);
  const cbuf = (l: number): void => {
    const bl: number = buf!.length;
    if (l > bl) {
      const nbuf: Uint8Array = new Uint8Array(Math.max(bl * 2, l));
      nbuf.set(buf!);
      buf = nbuf;
    }
  };
  let bt: number = 0;
  for (let i: number = 0; i < sl; i++) {
    if (noBuf) cbuf(bt + 2);
    buf![bt++] = dat[i]!;
    if (bt > 2) buf![bt] = buf![bt - 2]!;
  }
  return bt != buf!.length && noBuf ? slc(buf, 0, bt) : buf!.subarray(0, bt);
}
export function grown(): string {
  const a: Uint8Array = inflt(new Uint8Array([1, 2, 3, 4, 5]));
  const b: Uint8Array = inflt(new Uint8Array([7, 8]), new Uint8Array(4));
  return a.join(',') + ' ' + b.join(',') + ' ' + inflt(new Uint8Array(0)).length;
}
`;

// `let co: Uint16Array;` assigned on every path before it is read.
const DEFERRED = `
function make(mb: number, r: number): Uint16Array {
  let co: Uint16Array;
  let i: number = 0;
  if (r) {
    co = new Uint16Array(1 << mb);
    for (i = 0; i < 4; ++i) co[i >> 1] = i + 1;
  } else {
    co = new Uint16Array(3);
    co[i] = 5;
  }
  return co;
}
export function deferred(): string {
  const a: Uint16Array = make(3, 1);
  const b: Uint16Array = make(3, 0);
  return a.join(',') + ' ' + b.join(',');
}
`;

// A record whose fields hold records of its own type: shared objects (a Rust struct cannot
// hold itself), so a tree of them is built and walked as JavaScript does.
const TREE = `
interface Node { s: number; f: number; l?: Node; r?: Node }
function depth(n: Node, lengths: Uint16Array, d: number): number {
  if (n.s == -1) return Math.max(depth(n.l!, lengths, d + 1), depth(n.r!, lengths, d + 1));
  lengths[n.s] = d;
  return d;
}
function pack(d: number[]): { c: Uint16Array; n: number } {
  const c = new Uint16Array(d.length);
  let n = 0;
  for (const x of d) if (x > 2) c[n++] = x * 3;
  return { c: c.subarray(0, n), n };
}
export function tree(): string {
  const freq = [5, 0, 3, 9, 1, 7];
  let t: Node[] = [];
  for (let i = 0; i < freq.length; ++i) if (freq[i]) t.push({ s: i, f: freq[i]! });
  while (t.length > 1) {
    t.sort((a, b) => a.f - b.f);
    const l = t[0]!, r = t[1]!;
    t = t.slice(2);
    t.push({ s: -1, f: l.f + r.f, l, r });
  }
  const lengths = new Uint16Array(6);
  const max = depth(t[t.length - 1]!, lengths, 0);
  const packed = pack(freq);
  return max + ':' + lengths.join(',') + ' ' + packed.c.join(',') + '/' + packed.n;
}
`;

test('closures assigning collections, deferred lets and recursive records match JavaScript', async t => {
  await compareStrings(t, GROWN + DEFERRED + TREE, ['grown', 'deferred', 'tree']);
});

test('lent closure captures fail closed when the local escapes', async t => {
  await rejects(t, [
    ['the lent local in the call\'s arguments', `
export function main(): number {
  let buf = new Uint8Array(2);
  const grow = (other: Uint8Array): void => { buf = new Uint8Array(other.length + buf.length); };
  grow(buf);
  return buf.length;
}
`, /lent to the closure and cannot be used in its arguments|closure/u],
  ]);
});

test('a closure assigning a collection can be passed as a value', async t => {
  await compareStrings(t, `
function call(f: () => void): void { f(); }
function twice(f: () => void): () => void { f(); return f; }
export function main(): string {
  let buf = new Uint8Array(2);
  const grow = (): void => { buf = new Uint8Array(buf.length * 2); buf[0] = buf.length; };
  call(grow);
  const first = buf;
  const again = twice(grow);
  again();
  first[1] = 9;
  return [buf.length, buf[0]!, buf[1]!, first.length, first[0]!, first[1]!].map(String).join();
}
`, ['main']);
});

test('?? of a value that may be null or undefined matches JavaScript', async t => {
  await compareStrings(t, `
function pick(x?: string | null): string | null { return x ?? null; }
function count(x: number | null | undefined): number { return x ?? 7; }
export function main(): string {
  return [String(pick()), String(pick(null)), String(pick('a')), String(count(null)), String(count(undefined)), String(count(0))].join(',');
}
`, ['main']);
});

// `const w = o.subarray(a, b)` written through while `o` is unused is a `&mut o[a..b]` window;
// `m += n += v` runs the inner assignment first; `+flag` is 0 or 1; a Uint8Array parameter the
// body assigns owns a copy, so it can take a new array.
test('writable windows, nested compound assignments, unary plus and assigned byte parameters match JavaScript', async t => {
  await compareStrings(t, `${`
function put(d: Uint8Array, p: number, v: number): number {
  d[p] = v;
  d[p + 1] = v >> 8;
  return p + 2;
}
function fillFrom(out: Uint8Array, src: Uint8Array): void {
  out.set(src, 1);
}
function build(pre: number, post: number, n: number): Uint8Array {
  const o = new Uint8Array(pre + n * 2 + 3 + post);
  const w = o.subarray(pre, o.length - post);
  let pos = 0;
  if (n > 2) w[0] = 9;
  for (let i = 0; i < n; ++i) pos = put(w, pos, i * 300 + 7);
  fillFrom(w, new Uint8Array([1, 2]));
  w[w.length - 1] = w.length;
  return o.slice(0, pre + pos + post + 1);
}
export function windows(): string {
  return build(0, 0, 3).join(',') + ' ' + build(2, 4, 2).join(',') + ' ' + build(1, 1, 0).join(',');
}`}
function adler(d: Uint8Array): number {
  let n: number = 1, m: number = 0;
  for (let i: number = 0; i < d.length; ++i)
    m += n += d[i]!;
  return ((n % 65521) << 16 | (m % 65521)) >>> 0;
}
export function nested(): string {
  return String(adler(new Uint8Array([1, 2, 3, 200, 250])));
}
export function plus(): string {
  const flag: boolean = [1].length > 0;
  return String(+flag + +!flag * 10 + +(2.5));
}
function prefixed(dat: Uint8Array, dict?: Uint8Array): number {
  if (dict) {
    const next: Uint8Array = new Uint8Array(dict.length + dat.length);
    next.set(dict);
    next.set(dat, dict.length);
    dat = next;
  }
  let sum: number = 0;
  for (let i: number = 0; i < dat.length; ++i) sum = sum * 3 + dat[i]!;
  return sum;
}
export function assigned(): string {
  const data: Uint8Array = new Uint8Array([4, 5]);
  return prefixed(data) + ' ' + prefixed(data, new Uint8Array([1])) + ' ' + data.join(',');
}
`, ['windows', 'nested', 'plus', 'assigned']);
});
