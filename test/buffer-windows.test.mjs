import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A streaming output buffer, as fflate's Inflate keeps one: `grow` writes into the buffer it is
// given (or a larger copy of it) and returns a prefix window; the caller widens the window back
// to the whole buffer with `new Uint8Array(dt.buffer, dt.byteOffset)`.
const STREAM = `
class State { b = 0; }
function slc(v: Uint8Array, s: number, e?: number): Uint8Array {
  if (e == null || e > v.length) e = v.length;
  return new Uint8Array(v.subarray(s, e));
}
function grow(dat: Uint8Array, st: State, buf: Uint8Array): Uint8Array {
  const need = st.b + dat.length;
  const cbuf = function (l: number) {
    if (l > buf.length) { const nbuf = new Uint8Array(Math.max(buf.length * 2, l)); nbuf.set(buf); buf = nbuf; }
  };
  if (!dat.length) return buf.subarray(0, st.b);
  cbuf(need);
  buf.set(dat, st.b);
  st.b = need;
  return need > 9 ? slc(buf, 0, need) : buf.subarray(0, need);
}
class Stream {
  o: Uint8Array;
  s: State;
  out: string[] = [];
  constructor() { this.o = new Uint8Array(4); this.s = new State(); }
  push(chunk: Uint8Array): void {
    const bts = this.s.b;
    const dt = grow(chunk, this.s, this.o);
    this.out.push(slc(dt, bts, this.s.b).join('.') + '/' + dt.length + '/' + dt.byteOffset);
    this.o = new Uint8Array(dt.buffer, dt.byteOffset);
    if (this.s.b > 6) {
      const w = this.o.subarray(this.s.b - 2, this.s.b);
      if (this.o.length > 8) this.o = new Uint8Array(4);
      this.o.set(w), this.s.b = 2;
    }
  }
}
function feed(stream: Stream, sizes: number[]): string {
  let next = 1;
  for (const size of sizes) {
    const chunk = new Uint8Array(size);
    for (let i = 0; i < size; i++) chunk[i] = next++;
    stream.push(chunk);
    stream.out.push(stream.o.length + ':' + stream.o.join(','));
  }
  return stream.out.join(' ');
}
`;

test('a Uint8Array over the buffer of a returned prefix window is that whole buffer', async t => {
  // Two names for one array make every Uint8Array a shared handle, as in fflate's programs.
  await compareStrings(t, `
export function shared(): string {
  const x = new Uint8Array([1, 2, 3]);
  const alias = x;
  alias[0] = 9;
  return feed(new Stream(), [1, 3, 2, 6, 1]) + ' ' + x.join();
}
export function run(): string {
  return feed(new Stream(), [3, 0, 2, 1, 4, 0, 5]);
}
` + STREAM, ['run', 'shared']);
});

test('the buffer of a window of bytes a function made and returns', async t => {
  await compareStrings(t, `
function fresh(n: number, k: number, flag: boolean): Uint8Array {
  const buf = new Uint8Array(n);
  for (let i = 0; i < n; i++) buf[i] = i * 3;
  return flag ? new Uint8Array(0) : buf.subarray(0, k);
}
export function run(): string {
  const dt = fresh(5, 2, false);
  const seen = dt.join() + '/' + dt.byteLength;
  let text = '';
  if (dt.length > 1) {
    const all = new Uint8Array(dt.buffer, dt.byteOffset);
    all[4] = 99;
    text = all.join();
  }
  const empty = fresh(3, 1, true);
  return seen + '|' + text + '|' + new Uint8Array(empty.buffer).length + '|' + fresh(6, -1, false).join();
}
`, ['run']);
});

test('uninitialized scratch arrays do not alias retained byte windows', async t => {
  await compareStrings(t, `
function read(input: Uint8Array): string {
  const pieces = [input.subarray(1)];
  let scratch: Uint16Array | undefined = undefined;
  scratch = new Uint16Array(4);
  const list = scratch;
  list[0] = 123;
  return pieces[0]!.join('.') + ':' + scratch[0];
}
export function run(): string {
  const input = new Uint8Array([1, 2, 3]);
  return read(input);
}
`, ['run']);
});

test('a callback can clear a captured dense array and append fresh chunks', async t => {
  await compareStrings(t, `
class Stream {
  receive: (chunk: Uint8Array) => void = () => {};
}
export function run(): string {
  const parts: Uint8Array[] = [];
  const stream = new Stream();
  stream.receive = chunk => {
    if (!chunk.length) parts.length = 0;
    else parts.push(chunk);
  };
  stream.receive(new Uint8Array([1, 2, 3]));
  stream.receive(new Uint8Array(0));
  stream.receive(new Uint8Array([4, 5]));
  return parts.length + ':' + parts[0]!.join('.');
}
`, ['run']);
});

test('window ends resolve as subarray does, and other calls copy the window', async t => {
  await compareStrings(t, `
function window(buf: Uint8Array, end: number, all: boolean): Uint8Array {
  return all ? buf.subarray() : buf.subarray(0, end);
}
function view(n: number, end: number, all = false): string {
  const buf = new Uint8Array(n);
  for (let i = 0; i < n; i++) buf[i] = i + 1;
  const dt = window(buf, end, all);
  const seen = dt.length + ':' + dt.join(',') + ':' + dt.byteOffset;
  const whole = new Uint8Array(dt.buffer, dt.byteOffset);
  whole[0] = 42;
  return seen + '|' + whole.length + ':' + whole.join(',') + '|' + buf[0];
}
function copied(): string {
  const buf = new Uint8Array([5, 6, 7]);
  const part = window(buf, 2, false);
  return part.join(',') + ';' + window(buf, -1, false).length;
}
export function run(): string {
  return [view(5, 3), view(5, -2), view(5, -9), view(5, NaN), view(5, 2.9), view(5, Infinity), view(5, -Infinity),
    view(4, 0, true), view(0, 3), copied()].join(' ');
}
`, ['run']);
});

test('buffers of windows that may not start their buffer, or bytes that change under the window, fail at conversion', async t => {
  const window = `
function grow(buf: Uint8Array, n: number): Uint8Array { return buf.subarray(0, n); }
`;
  await rejects(t, [
    ['a window that does not start at 0', `
function tail(buf: Uint8Array, n: number): Uint8Array { return buf.subarray(1, n); }
export function f(): number { const dt = tail(new Uint8Array(4), 3); return new Uint8Array(dt.buffer, dt.byteOffset).length; }`,
      /new Uint8Array\(x\.buffer, x\.byteOffset\) needs x to be a const local/u],
    ['bytes that are a window of a larger buffer', window + `
export function f(): number { const all = new Uint8Array(8); const dt = grow(all.subarray(2), 3); return new Uint8Array(dt.buffer, dt.byteOffset).length; }`,
      /new Uint8Array\(x\.buffer, x\.byteOffset\) needs x to be a const local/u],
    ['a field that may hold a window of a larger buffer', window + `
class Holder {
  o: Uint8Array = new Uint8Array(8);
  skip(): void { this.o = this.o.subarray(2); }
  take(): number { const dt = grow(this.o, 3); this.o = new Uint8Array(dt.buffer, dt.byteOffset); return this.o.length; }
}
export function f(): number { const h = new Holder(); h.skip(); return h.take(); }`,
      /new Uint8Array\(x\.buffer, x\.byteOffset\) needs x to be a const local/u],
    ['a window read after its buffer is taken', window + `
export function f(): number { const dt = grow(new Uint8Array(4), 2); const all = new Uint8Array(dt.buffer, dt.byteOffset); all[0] = 1; return dt[0]!; }`,
      /not after that constructor/u],
    ['a window written', window + `
export function f(): number { const dt = grow(new Uint8Array(4), 2); dt[1] = 3; return new Uint8Array(dt.buffer, dt.byteOffset).length; }`,
      /is only read/u],
    ['a window viewed again', window + `
export function f(): number { const dt = grow(new Uint8Array(4), 2); const v = dt.subarray(1); return new Uint8Array(dt.buffer, dt.byteOffset).length + v.length; }`,
      /is only read/u],
    ['a buffer taken in a loop', window + `
export function f(): number { const dt = grow(new Uint8Array(4), 2); let n = 0; for (let i = 0; i < 2; i++) { n += dt[0]!; const all = new Uint8Array(dt.buffer, dt.byteOffset); all[0] = 5; } return n; }`,
      /outside loops and functions within it/u],
    ['another offset into the buffer', window + `
export function f(): number { const dt = grow(new Uint8Array(4), 2); return new Uint8Array(dt.buffer, 1).length; }`,
      /its buffer is read only by new Uint8Array\(x\.buffer, x\.byteOffset\)/u],
  ]);
});

test('a subarray of shared bytes that something may write before the set that reads it fails at conversion', async t => {
  const shared = 'export function g(): number { const x = new Uint8Array(2); const alias = x; alias[0] = 1; return x[0]!; }\n';
  await rejects(t, [
    ['an element write before the set', `
export function f(a: Uint8Array, b: Uint8Array): number { const w = a.subarray(0, 2); a[0] = 9; b.set(w); return b[0]!; }`,
      /a subarray of a Uint8Array the program shares and writes is unsupported/u],
    ['a call before the set', `
function touch(a: Uint8Array): void { a[1] = 4; }
export function f(a: Uint8Array, b: Uint8Array): number { const w = a.subarray(0, 2); touch(a); b.set(w); return b[1]!; }`,
      /a subarray of a Uint8Array the program shares and writes is unsupported/u],
    ['a read after the set', `
export function f(a: Uint8Array): number { const w = a.subarray(0, 2); a.set(w, 1); return w[1]!; }`,
      /a subarray of a Uint8Array the program shares and writes is unsupported/u],
  ], shared);
});

test('a DataView field reader sees writes through a second handle', async t => {
  await compareStrings(t, `
function word(v: DataView, offset: number): number { return v.getUint16(offset, true); }
function read(data: Uint8Array, start: number): string {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const n = word(view, start);
  const end = start + 2;
  const slice = new Uint8Array(data.subarray(start, end));
  return n + ':' + slice.join(',');
}
export function run(): string {
  const x = new Uint8Array([10, 20, 30, 40]);
  const alias = x;
  alias[1] = 77;
  return read(x, 1) + '/' + read(x, 0);
}
`, ['run']);
});
