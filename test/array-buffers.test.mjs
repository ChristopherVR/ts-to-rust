import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('DataView parameters report their visible byteLength in numbers and integer loops', async t => {
  await compareStrings(t, `
function describe(view: DataView): string {
  const count = view.byteLength;
  let sum = 0;
  for (let i = 0; i < count; i++) sum += view.getUint8(i);
  return view.byteLength + '/' + sum;
}
export function sizes(): string {
  const data = Uint8Array.of(1, 2, 3, 4, 5);
  return [describe(new DataView(data.buffer, 1, 3)), describe(new DataView(data.buffer, 3)),
    describe(new DataView(data.buffer, 5, 0)), describe(new DataView(new ArrayBuffer(2)))].join(',');
}
`, ['sizes']);
});

test('ArrayBuffer and typed array lengths throw catchable RangeErrors before fill', async t => {
  await compareStrings(t, `
function make(n: number): Uint8Array { return new Uint8Array(n); }
class Calls {
  count = 0;
  next(): number { this.count++; return this.count; }
}
export function lengths(): string {
  const calls = new Calls();
  let log = '';
  for (const n of [0, -0.75, 2.8, -1.5, NaN, Infinity, -Infinity, 1e25]) {
    try { log += ':' + make(n).length; } catch (e) { log += String(e instanceof RangeError) + String(e); }
    try { log += ':' + new ArrayBuffer(n).byteLength; } catch (e) { log += String(e); }
    try { log += ':' + new Float64Array(n).fill(calls.next()).join(','); } catch (e) { log += String(e); }
  }
  return log + '/' + calls.count;
}
`, ['lengths']);
});

test('typed array set checks bounds before changing any elements', async t => {
  await compareStrings(t, `
class Store {
  values = new Int16Array([1, 2, 3, 4]);
  update(offset: number): string {
    try { this.values.set([8, 9], offset); }
    catch (e) { return String(e) + ':' + this.values.join(','); }
    return this.values.join(',');
  }
}
function write(bytes: Uint8Array, offset: number): string {
  const x = new Uint8Array(4);
  x[0] = 7;
  try { x.set(bytes, offset); } catch (e) { return String(e instanceof RangeError) + String(e) + x.join(','); }
  return x.join(',');
}
export function bounds(): string {
  let log = '';
  for (const offset of [NaN, 2, 2.8, -0.25, -1, 3, Infinity, -Infinity]) {
    log += write(new Uint8Array([8, 9]), offset);
    log += new Store().update(offset);
  }
  return log;
}
`, ['bounds']);
});

test('DataView window validation distinguishes offset, length and read errors', async t => {
  await compareStrings(t, `
function read(buffer: ArrayBuffer, offset: number, length: number): number {
  const view = new DataView(buffer, offset, length);
  return view.getUint8(0);
}
export function windows(): string {
  const bytes = new Uint8Array([10, 20, 30, 40]);
  const buffer = new ArrayBuffer(4);
  let log = '';
  for (const n of [-1.5, -0.5, 0, 1.9, 3, 4, 5.5, NaN, Infinity, -Infinity, 1e25]) {
    try { log += ':' + new DataView(bytes.buffer, n).getUint8(0); }
    catch (e) { log += String(e instanceof RangeError) + String(e); }
    try { log += ':' + new DataView(bytes.buffer, 1, n).byteLength; }
    catch (e) { log += String(e); }
    try { log += ':' + read(buffer, n, n); }
    catch (e) { log += String(e); }
  }
  return log;
}
`, ['windows']);
});

// An ArrayBuffer is its bytes: `new ArrayBuffer(n)`, `byteLength`, `slice`, and Uint8Array and
// DataView views over a whole buffer that share its bytes (writes through one show through
// the others), as in JavaScript; and DataViews over a window of a Uint8Array's bytes.
test('ArrayBuffers and views over them match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/array-buffers.ts', import.meta.url), 'utf8'), ['scratch', 'views', 'windows']);
});

test('fresh whole byte views transfer their backing store at last use', async t => {
  await compareStrings(t, `
    function build(): ArrayBuffer {
      const a = new Uint8Array([0, 255, 256]);
      a[0] = 65;
      return a.buffer;
    }
    export function run(): string {
      const b = build();
      const c = new Uint8Array(new Uint8Array([11, 22]).buffer);
      return [Object.prototype.toString.call(b), new Uint8Array(b).join(","),
        c.join(","), String(Uint8Array.of(1, 2).buffer.byteLength),
        String(new Uint8Array().buffer.byteLength)].join("/");
    }
  `, ['run']);
});

test('DataView bigint reads preserve every bit on owned and borrowed windows', async t => {
  await compareStrings(t, `
function both(bytes: Uint8Array, little: boolean): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getBigUint64(1, little).toString(16) + '/' + String(view.getBigInt64(1, little));
}
export function wide(): string {
  const data = new Uint8Array(9);
  const v = new DataView(data.buffer);
  let log = '';
  for (const n of [-1n, 0n, 1n, 0x8000000000000000n, 0xfedcba9876543210n]) {
    v.setBigInt64(1, n, true);
    log += ':' + both(data, true) + ':' + both(data, false) + ':' + String(v.getBigUint64(1));
  }
  try { return log + String(v.getBigInt64(2)); } catch (e) { return log + String(e); }
}
`, ['wide']);
});

test('DataView Float16 reads and writes cover every encoding and rounding boundaries', { skip: !DataView.prototype.getFloat16 }, async t => {
  await compareStrings(t, `/// <reference lib="esnext.float16" />
export function halves(): string {
  const v = new DataView(new ArrayBuffer(8));
  let digest = 0;
  for (let i = 0; i < 65536; i++) {
    v.setUint16(0, i, true);
    const n = v.getFloat16(0, true);
    v.setFloat64(0, n);
    digest = Math.imul(digest, 31) + v.getUint32(0);
    digest = Math.imul(digest, 31) + v.getUint32(4);
    // V8 sometimes elides a direct getFloat16/setFloat16 round trip, keeping
    // the original NaN payload. Check narrowing of a fresh NaN here instead.
    v.setFloat16(2, Number.isNaN(n) ? NaN : n);
    digest = Math.imul(digest, 31) + v.getUint16(2);
  }
  let out = String(digest);
  for (const n of [0, -0, 65519, 65520, -65520, 2 ** -25, -(2 ** -25), 3 * 2 ** -25,
    2 ** -14 - 2 ** -25, 1 + 2 ** -11, 1 + 2 ** -11 + 2 ** -52, 1 + 3 * 2 ** -11 - 2 ** -52]) {
    v.setFloat16(1, n, true);
    out += ':' + v.getUint16(1, true) + '/' + v.getFloat16(1, true);
  }
  for (const bits of [0x7ff8040000000000n, 0xfff8440000000000n]) {
    v.setBigUint64(0, bits);
    v.setFloat16(0, v.getFloat64(0));
    out += ':' + v.getUint16(0);
  }
  return out;
}
`, ['halves']);
});

test('subarray.buffer.byteLength reads the full backing length', async t => {
  await compareStrings(t, `
function size(a: Uint8Array): number { return a.subarray(1).buffer.byteLength; }
let trace = '';
function make(): Uint8Array { trace += 'a'; return new Uint8Array(7); }
function bound(n: number): number { trace += n; return n; }
export function lengths(): string {
  const nested = make().subarray(bound(1), bound(4)).subarray(bound(2)).buffer.byteLength;
  const part = make().subarray(bound(3));
  const tail = part.subarray(bound(1), bound(2));
  const justLength = new Uint8Array(8).subarray(4);
  return [size(new Uint8Array(5)), size(new Uint8Array(0)), nested,
    part.byteLength, part.buffer.byteLength, tail.byteLength, tail.buffer.byteLength,
    justLength.buffer.byteLength].join('/') + trace;
}
`, ['lengths']);
});

test('ArrayBuffer sharing the compiled code cannot reproduce fails closed', async t => {
  await rejects(t, [
    ['an unknown backing size behind a borrowed DataView', 'export function f(v: DataView): number { return v.buffer.byteLength; }', /backing buffer length/u],
    ['a live view after extracting its buffer', 'export function f(): number { const a = new Uint8Array([1]); const b = a.buffer; a[0] = 2; return new Uint8Array(b)[0] ?? 0; }', /share|read more than once|used again/u],
    ['a Uint32Array over a buffer', 'export function f(): number { return new Uint32Array(new ArrayBuffer(8)).length; }', /only a Uint8Array can view an ArrayBuffer/u],
    // Stored and used again, a buffer nothing writes is stored as a copy (src/aliases.mjs);
    // one written afterwards would show the write through the stored view.
    ['a view of a buffer used again and written', 'export function f(): number { const b = new ArrayBuffer(2); const u = [new Uint8Array(b)]; new Uint8Array(b)[0] = 1; return b.byteLength + (u[0]?.[0] ?? 0); }', /cannot be used afterwards/u],
    ['a DataView write through a window', 'export function f(): number { const b = new Uint8Array(4); new DataView(b.buffer, 1, 2).setUint8(0, 1); return b[1] ?? 0; }', /writes through a window of the bytes are unsupported/u],
    ['a window of a borrowed array without its byteOffset', 'export function f(b: Uint8Array): number { return new DataView(b.buffer, 1, 2).getUint8(0); }', /must add its byteOffset/u],
    ['a view with an offset of a buffer used twice', 'export function f(): number { const b = new ArrayBuffer(4); const v = new DataView(b); v.setUint8(1, 7); return new Uint8Array(b, 1, 2)[0] ?? 0; }', /read more than once/u],
  ]);
});
