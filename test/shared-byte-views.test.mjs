// Programs where the owned model of typed arrays cannot follow JavaScript's sharing of bytes
// are lowered again with those kinds as views of shared buffers (`views.otherwise` in
// src/buffer-views.mjs); each is compared with Node.js.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('a DataView write through a parameter reaches the caller', async t => {
  await compareStrings(t, `
function write(view: DataView, at: number): void { view.setUint16(at, 0x1234); view.setFloat32(at + 2, 1.5, true); }
export function run(): string { const b = new Uint8Array(8); write(new DataView(b.buffer), 1); return b.join(); }
`, ['run']);
});

test('a DataView over a window of a parameter writes the bytes the window views', async t => {
  await compareStrings(t, `
function write(b: Uint8Array): void { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); v.setUint32(0, 0xdeadbeef); }
export function run(): string { const b = new Uint8Array(8); write(b.subarray(2)); return b.join(); }
`, ['run']);
});

test('a DataView write over the bytes of a shared typed array reaches every holder', async t => {
  await compareStrings(t, `
class H { data = new Uint8Array(4); poke() { this.data[0] = 1; } }
function w(b: Uint8Array): void { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); v.setUint8(0, 5); }
export function run(): string { const h = new H(); const d = h.data; h.poke(); w(d.subarray(2)); return d.join() + h.data.join(); }
`, ['run']);
});

test('unsigned DataView setters count as writes of stored views', async t => {
  await compareStrings(t, `
export function run(): string { const b = new Uint8Array(4); const kept = [b.subarray(0, 2)]; new DataView(b.buffer).setUint8(0, 7); return kept[0]!.join() + ' ' + b.join(); }
`, ['run']);
});

test('a subarray of a parameter shares the bytes a function writes through it', async t => {
  await compareStrings(t, `
function w(b: Uint8Array): void { b.subarray(1)[0] = 5; }
export function run(): string { const x = new Uint8Array(6); w(x.subarray(2)); w(x); return x.join(); }
`, ['run']);
});

test('set through a view of a parameter writes the caller array', async t => {
  await compareStrings(t, `
function w(b: Uint8Array): void { const v = b.subarray(1); v.set([7]); }
export function run(): string { const x = new Uint8Array(6); w(x.subarray(2)); w(x); return x.join(); }
`, ['run']);
});

test('a window of a typed array another value holds is written through', async t => {
  await compareStrings(t, `
export function run(): string { const rows = [new Uint8Array(4)]; const b = rows[0]!; rows[0]![1] = 2; const v = b.subarray(1); v[0] = 8; return b.join() + rows[0]!.join(); }
`, ['run']);
});

test('a window of a local read from an array is written by a callee', async t => {
  await compareStrings(t, `
function w(b: Uint8Array): void { b[0] = 5; }
export function run(): string { const rows = [new Uint8Array(6)]; const x = rows[0]!; x[1] = 1; const y = x.subarray(2); w(y); return x.join() + y.join(); }
`, ['run']);
});

test('typed array parameters a function changes and returns are the caller array', async t => {
  await compareStrings(t, `
function fill(x: Uint8Array): Uint8Array { x[0] = 9; return x; }
export function ret(): string { const a = new Uint8Array(2); const b = fill(a); b[1] = 4; return a.join() + ' ' + b.join(); }
`, ['ret']);
});

test('typed arrays and their aliases compare by identity', async t => {
  await compareStrings(t, `
export function same(): string { const a = new Uint8Array(2); const b = a; const c = new Uint8Array(2); return String(a === b) + String(a === c); }
`, ['same']);
});

test('Web Crypto and ArrayBuffer views of the same bytes', async t => {
  await matchesNode(t, `
export function a(): number { const a = new Uint8Array([1]); const b = a.buffer; a[0] = 2; return new Uint8Array(b)[0] ?? 0; }
export function b(): number { const b = new ArrayBuffer(2); const u = [new Uint8Array(b)]; new Uint8Array(b)[0] = 1; return b.byteLength + (u[0]?.[0] ?? 0); }
export function c(): number { const b = new ArrayBuffer(4); const v = new DataView(b); v.setUint8(1, 7); return new Uint8Array(b, 1, 2)[0] ?? 0; }
export async function e(): Promise<number> { const buffer = await crypto.subtle.digest('SHA-1', new Uint8Array(1)); const a = new Uint8Array(buffer); const b = new Uint8Array(buffer); a[0] = 1; return b[0] ?? 0; }
export async function d(): Promise<string> { const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('x')); const a = new Uint8Array(h, 0, 4); const b = new Uint8Array(h, 4, 4); return a.join() + ';' + b.join() + ';' + h.byteLength; }
`);
});

test('getRandomValues fills the view it is given', async t => {
  await compareStrings(t, `
function fill(x: Uint8Array): Uint8Array { crypto.getRandomValues(x.subarray(2)); return x; }
export function a(): string { const x = new Uint8Array(40); fill(x); return String(x[0]) + String(x[1]) + String(x.subarray(2).some(v => v !== 0)); }
export function b(): string { const buf = new ArrayBuffer(36); const w = new Uint32Array(buf); const part = new Uint8Array(buf, 4, 32); const r = crypto.getRandomValues(part); return String(r === part) + String(w[0]) + String(w.slice(1).some(v => v !== 0)); }
export function c(): string { const big = new Uint8Array(new ArrayBuffer(70000), 0); try { crypto.getRandomValues(big); } catch (e) { return (e as Error).name + ' ' + (e as Error).message; } return 'no'; }
`, ['a', 'b', 'c']);
});

test('programs that once needed a rejection share their views as Node.js does', async t => {
  await matchesNode(t, `
function dvWrite(): number { const b = new Uint8Array(4); new DataView(b.buffer, 1, 2).setUint8(0, 1); return b[1] ?? 0; }
function dvRead(b: Uint8Array): number { return new DataView(b.buffer, 1, 2).getUint8(0); }
function backing(v: DataView): number { return v.buffer.byteLength; }
function otherWindow(bytes: Uint8Array, other: Uint8Array): number { return new DataView(bytes.buffer, other.byteOffset, other.byteLength).getUint32(0); }
function viewIdentity(bytes: Uint8Array): number { const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); return view === view ? 1 : 0; }
function identity(bytes: Uint8Array): number { if (bytes === bytes) return 1; return 0; }
function whole(bytes: Uint8Array): number { return new DataView(bytes.buffer).getUint32(0); }
function partWrite(bytes: Uint8Array): number { const part = bytes.subarray(1); part[0] = 5; return 1; }
function selfFill(bytes: Uint8Array): number { bytes.fill(1, bytes.indexOf(2)); return 1; }
function keep(src: Uint8Array): Uint8Array { return src.subarray(1); }
function kept(): number { const b = new Uint8Array(3); const k = keep(b); b.fill(4); return k[0] ?? 0; }
interface Box { d: Uint8Array }
function box(src: Uint8Array): Box { return { d: src.subarray(0, 2) }; }
function boxed(): number { const src = Uint8Array.of(1, 2, 3); const r = box(src); r.d[0] = 5; return src[0] ?? 0; }
function poke(x: Uint8Array): void { x[0] = 1; }
function keep2(src: Uint8Array): Uint8Array { return src.subarray(0, 2); }
function poked(): number { const b = new Uint8Array(3); const k = keep2(b); poke(b); return k[0] ?? 0; }
function touch(a: Uint8Array): void { a[1] = 4; }
function rolling(a: Uint8Array, b: Uint8Array): number { const w = a.subarray(0, 2); touch(a); b.set(w); return b[1]!; }
function rolling2(a: Uint8Array, b: Uint8Array): number { const w = a.subarray(0, 2); a[0] = 9; b.set(w); return b[0]!; }
function rolling3(a: Uint8Array): number { const w = a.subarray(0, 2); a.set(w, 1); return w[1]!; }
function arr(): Uint8Array[] { const o = new Uint8Array(4); const w = o.subarray(1); w[0] = 5; return [w]; }
function sorts(): string { const t = new Uint8Array([2, 1]); t.sort((a, b) => b - a); return t.join(); }
function fsorts(): number { const f = new Float32Array(new ArrayBuffer(8)); f[1] = 2; f.sort((a, b) => b - a); return f[0] ?? 0; }
function rowsView(): number { const x = new Int16Array(4); const v = x.subarray(1); const rows = [x]; v[0] = 1; return rows.length * 100 + x[1]!; }
function closureView(): number { const x = new Int16Array(4); const v = x.subarray(1); const read = (): number => v[0] ?? 0; x[1] = 2; return read(); }
function selfOffsets(): string { const x = new Uint8Array(4); x[0] = 3; x.fill(x[0] ?? 0, x.subarray(1).length); x.set([1], x.subarray(1).length); return x.join(); }
export function a(): string {
  const b = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const out: (string | number)[] = [dvWrite(), dvRead(b), backing(new DataView(b.buffer, 2)), otherWindow(b, b.subarray(2)), viewIdentity(b), identity(b), whole(b)];
  out.push(partWrite(b), b.join());
  out.push(selfFill(b), b.join());
  return out.join(' ');
}
export function b(): string { return [kept(), boxed(), poked()].join(' '); }
export function c(): string {
  const a = new Uint8Array([1, 2, 3]); const t = new Uint8Array(3);
  const r: (string | number)[] = [rolling(a, t), t.join(), rolling2(a, t), t.join(), rolling3(a), a.join()];
  const rows = arr();
  r.push(rows[0]!.join(), sorts(), fsorts(), rowsView(), closureView(), selfOffsets());
  return r.join(' ');
}
export async function d(): Promise<string> {
  const o = new Uint8Array(4); const w = o.subarray(1); w[0] = 5; await Promise.resolve(); w[1] = 6; return o.join();
}
`);
});

test('typed array sort and toSorted with a comparator call it as V8 does', async t => {
  await compareStrings(t, `
export function desc(): string {
  const log: string[] = [];
  const a = new Uint32Array([5, 2, 9, 1, 7, 3, 8, 4, 6, 0, 11, 10]);
  a.sort((x, y) => { log.push(x + ':' + y); return y - x; });
  return a.join() + ' ' + log.join(' ');
}
export function used(): string {
  const a = new Int8Array([3, -1, 4, 1, -5]);
  const b = a.sort((x, y) => x - y);
  b[0] = 100;
  return b.join() + ' ' + a.join() + ' ' + String(a === b);
}
export function throws(): string {
  const a = new Float64Array([3, 1, 2, NaN]);
  try { a.sort((x, y) => { if (x === 1) throw new Error('boom'); return x - y; }); } catch (e) { return (e as Error).message + ' ' + a.join(); }
  return a.join();
}
export function views(): string {
  const buf = new ArrayBuffer(8);
  const a = new Uint16Array(buf);
  a.set([4, 2, 9, 1]);
  const calls: number[] = [];
  const same = a.sort((x, y) => { calls.push(x, y); return y - x; }) === a;
  return a.join() + ' ' + new Uint8Array(buf).join() + ' ' + String(same) + calls.join('.');
}
export function sorted(): string {
  const log: string[] = [];
  const a = new Int32Array([5, 2, 9, 1, 7]);
  const b = a.toSorted((x, y) => { log.push(x + ':' + y); return x % 3 - y % 3; });
  return a.join() + ' ' + b.join() + ' ' + log.join(' ');
}
export function big(): string {
  const a = new BigInt64Array([5n, -2n, 9n]);
  const b = a.toSorted((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  a.sort((x, y) => (x < y ? 1 : -1));
  return a.join() + ' ' + b.join();
}
export function held(): string {
  const rows = [new Uint8Array([3, 1, 2])];
  const log: string[] = [];
  rows[0]!.sort((x, y) => { log.push(x + ':' + y); return x - y; });
  return rows[0]!.join() + log.join(' ');
}
function sortIn(x: Uint8Array): void { x.sort((a, b) => b - a); }
export function param(): string { const a = new Uint8Array([1, 3, 2]); sortIn(a); return a.join(); }
export function writes(): string {
  const a = new Uint8Array([3, 1, 2]);
  a.sort((x, y) => { a[0] = 99; return x - y; });
  return a.join();
}
export function empty(): string { const a = new Uint8Array(1); let n = 0; a.sort(() => { n++; return 0; }); return a.join() + n; }
`, ['desc', 'used', 'throws', 'views', 'sorted', 'big', 'held', 'param', 'writes', 'empty'], {}, false, { lib: ['ES2023', 'DOM'] });
});

test('a view of the buffer of bytes written afterwards shows the write', async t => {
  await matchesNode(t, `
export function case0(): number { const a = new Uint8Array([1]); const b = a.buffer; a[0] = 2; return new Uint8Array(b)[0] ?? 0; }
`);
});

test('a stored view of a buffer shows a later write', async t => {
  await matchesNode(t, `
export function case1(): number { const b = new ArrayBuffer(2); const u = [new Uint8Array(b)]; new Uint8Array(b)[0] = 1; return b.byteLength + (u[0]?.[0] ?? 0); }
`);
});

test('two views of one buffer, one at an offset', async t => {
  await matchesNode(t, `
export function case2(): number { const b = new ArrayBuffer(4); const v = new DataView(b); v.setUint8(1, 7); return new Uint8Array(b, 1, 2)[0] ?? 0; }
`);
});

test('the buffer of a returned window read through the bytes it came from', async t => {
  await matchesNode(t, `
function grow(buf: Uint8Array, n: number): Uint8Array { return buf.subarray(0, n); }

export function case3(): number { const dt = grow(new Uint8Array(4), 2); const all = new Uint8Array(dt.buffer, dt.byteOffset); all[0] = 1; return dt[0]!; }
`);
});

test('the returned window written before its buffer is taken', async t => {
  await matchesNode(t, `
function grow(buf: Uint8Array, n: number): Uint8Array { return buf.subarray(0, n); }

export function case4(): number { const dt = grow(new Uint8Array(4), 2); dt[1] = 3; return new Uint8Array(dt.buffer, dt.byteOffset).length; }
`);
});

test('the returned window viewed again', async t => {
  await matchesNode(t, `
function grow(buf: Uint8Array, n: number): Uint8Array { return buf.subarray(0, n); }

export function case5(): number { const dt = grow(new Uint8Array(4), 2); const v = dt.subarray(1); return new Uint8Array(dt.buffer, dt.byteOffset).length + v.length; }
`);
});

test('the buffer of a window taken in a loop', async t => {
  await matchesNode(t, `
function grow(buf: Uint8Array, n: number): Uint8Array { return buf.subarray(0, n); }

export function case6(): number { const dt = grow(new Uint8Array(4), 2); let n = 0; for (let i = 0; i < 2; i++) { n += dt[0]!; const all = new Uint8Array(dt.buffer, dt.byteOffset); all[0] = 5; } return n; }
`);
});

test('another offset into the buffer of a window', async t => {
  await matchesNode(t, `
function grow(buf: Uint8Array, n: number): Uint8Array { return buf.subarray(0, n); }

export function case7(): number { const dt = grow(new Uint8Array(4), 2); return new Uint8Array(dt.buffer, 1).length; }
`);
});

test('a stored view shows later writes of the source', async t => {
  await matchesNode(t, `
export function case8(): number {
  const b = new Uint8Array(4); const keep: Uint8Array[] = [];
  keep.push(b.subarray(1, 3)); b[1] = 9; return keep[0]?.[0] ?? 0;
}
`);
});

test('a fill after a view in the same loop', async t => {
  await matchesNode(t, `
function parts(): Uint8Array[] {
  const out = new Uint8Array(4); const keep: Uint8Array[] = [];
  for (let i = 0; i < 2; i++) { out[0] = i; keep.push(out.subarray(0, 2)); }
  return keep;
}
export function case9(): number { return parts()[0]?.[0] ?? 0; }
`);
});

test('getRandomValues fills an element of an array of typed arrays', async t => {
  await matchesNode(t, `
function f(rows: Uint8Array[]): number { return crypto.getRandomValues(rows[0]!).length; }
export function run(): string { const rows = [new Uint8Array(32)]; const n = f(rows); return n + ':' + rows[0]!.length; }
`);
});

test('callback methods read a view held by an element, live where the callback writes', async t => {
  await matchesNode(t, `
function f(rows: Uint8Array[]): string { rows[0]![1] = 5; return String(rows[0]!.some(v => v === 5)) + rows[0]!.map(v => v * 2).join() + rows[0]!.reduce((a, v) => { rows[0]![2] = 9; return a + v; }, 0); }
export function run(): string { const a = new Uint8Array([1, 2, 3]); const rows = [a]; const n = f(rows); return n + ':' + a.join(); }
`);
});

test('BigInt typed arrays and views of shared buffers as Blob parts', async t => {
  await matchesNode(t, `
export async function parts(): Promise<string> {
  const a = new BigInt64Array([1n, -1n]);
  const u = new BigUint64Array([1n << 63n]);
  const b = new Blob([a, u]);
  const c = new Blob([a.subarray(1)]);
  a[0] = 5n;
  return (await b.bytes()).join() + ';' + (await c.bytes()).join() + ';' + b.size;
}
export async function list(): Promise<string> {
  const xs = [new BigInt64Array([2n]), new BigInt64Array([3n])];
  const b = new Blob(xs);
  return (await b.bytes()).join();
}
`);
});

test('views of one buffer as Blob parts', async t => {
  await matchesNode(t, `
export async function parts(): Promise<string> {
  const a = new Float32Array([1, 2]);
  const x = new Uint32Array(a.buffer);
  const b = new Blob([a, x]);
  a[0] = 5;
  return (await b.bytes()).join() + x.join();
}
`);
});

test('getRandomValues fills a BigInt array held by an array', async t => {
  await matchesNode(t, `
export function run(): string { const rows = [new BigInt64Array(4)]; const n = crypto.getRandomValues(rows[0]!).length; return n + ':' + rows[0]!.some(v => v !== 0n); }
`);
});

test('a BigInt array alias that changes the array shares it', async t => {
  await matchesNode(t, `
export function big(): string { const a = new BigInt64Array(2); const b = a; b[0] = 1n; return a.join(); }
`);
});

test('a view outlives the reassignment of the array it views', async t => {
  await matchesNode(t, `
export function f(): string { let a = new Uint8Array(4); const w = a.subarray(1); a = new Uint8Array(2); return w.length + ':' + a.length; }
export function g(): string { let a = new Uint8Array([1, 2, 3, 4]); const w = a.subarray(1); w[0] = 9; const old = a; a = new Uint8Array(2); a[0] = 7; w[1] = 8; return w.join() + '|' + a.join() + '|' + old.join(); }
`);
});

test('a subarray of bytes the program shares and writes shows the writes', async t => {
  await matchesNode(t, `
export function f(): number { const a = new Uint8Array(3); const b = a; b[0] = 1; const v = a.subarray(1); a[1] = 5; return v[0]!; }
`);
});

test('windows kept by an object show writes of the bytes and their offset', async t => {
  await matchesNode(t, `
class Kept { w: Uint8Array; constructor(b: Uint8Array) { this.w = b.subarray(1, 3); } }
class Both { w: Uint8Array; constructor(public b: Uint8Array) { this.w = b.subarray(1, 3); } }
class Numbers { w: Float64Array; constructor(b: Float64Array) { this.w = b.subarray(1, 3); } }
export function offset(): string { const b = new Uint8Array([1, 2, 3, 4]); const h = new Kept(b); return b.join() + h.w.byteOffset; }
export function property(): string { const b = new Uint8Array([1, 2, 3, 4]); const h = new Both(b); b[1] = 9; h.w[1] = 7; return b.join() + h.w.join() + h.b.join(); }
export function doubles(): string { const b = new Float64Array([1, 2, 3, 4]); const h = new Numbers(b); b[1] = 9; return b.join() + h.w.join(); }
export async function awaited(): Promise<string> { const z = new Uint8Array(2); const w = z.subarray(1); w[0] = 4; const v = await new Blob(['xy']).bytes(); const u = v.subarray(1); u[0] = 5; return v.join() + z.join(); }
`);
});

test('bytes of a promise awaited twice are not copied', async t => {
  await rejects(t, [
    ['identity', "export async function f(): Promise<boolean> { const p = new Blob(['xy']).bytes(); const a = await p; const b = await p; return a === b; }", /every await|identity/u],
    ['a change', "export async function f(): Promise<number> { const p = new Blob(['xy']).bytes(); const a = await p; a[0] = 1; return (await p)[0] ?? 0; }", /every await/u],
  ]);
});
