import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode, success, workspace } from './support/host.mjs';

// A program that views one ArrayBuffer through typed arrays of several kinds (or part of a
// buffer, or transfers one) makes those kinds views of shared buffers: elements are native-endian
// bytes at `byteOffset + i * size` of the buffer every view shares (src/buffer-views.mjs,
// native/src/host/views.rs). Programs that need none of this compile as before.

test('typed arrays of several kinds share one ArrayBuffer', async t => {
  await compareStrings(t, `
export function cross(): string {
  const buf = new ArrayBuffer(8);
  const f = new Float32Array(buf);
  f[0] = 1.5;
  f[1] = -2;
  const u = new Uint8Array(buf);
  const out: number[] = [];
  for (let i = 0; i < u.length; i++) out.push(u[i] ?? -1);
  u[3] = 0x40;
  return out.join(",") + " " + String(f[0]) + " " + f.length + " " + buf.byteLength + " " + String(f[2]);
}
export function offsets(): string {
  const buf = new ArrayBuffer(16);
  const part = new Uint16Array(buf, 4, 3);
  part[0] = 0xffff; part[2] = 258;
  const all = new Uint8Array(buf);
  return \`\${part.byteOffset} \${part.byteLength} \${part.length} \${all.join(",")} \${part.BYTES_PER_ELEMENT}\`;
}
export function updates(): string {
  const words = new Int16Array(new ArrayBuffer(6));
  words[0] = 40000;
  words[1]! += 7;
  const old = words[1]!++;
  words[2] = words[0]! * 2;
  const missing = (words[9] = 3);
  return [words.join(","), String(old), String(missing), String(words[9]), String(words[0]! -= 1)].join(" ");
}
export function whole(): string {
  return String(new Uint32Array(new ArrayBuffer(8)).length);
}
`, ['cross', 'offsets', 'updates', 'whole']);
});

test('views made from bytes, DataViews over them, windows and copies', async t => {
  await compareStrings(t, `
function show(label: string, f: Float32Array): string {
  return label + ":" + f.join("|");
}
export function fromBytes(): string {
  const u = new Uint8Array([0, 0, 128, 63, 0, 0, 0, 64]);
  const f = new Float32Array(u.buffer);
  const d = new DataView(f.buffer);
  d.setFloat32(4, 3.25, true);
  const s = f.subarray(1);
  s[0] = s[0]! * 2;
  return show("f", f) + " " + d.getUint32(0, true) + " " + d.getInt16(6) + " " + s.byteOffset + " " + (s.buffer === u.buffer);
}
export function loops(): string {
  const f = new Float64Array(new ArrayBuffer(24));
  f.fill(0.5);
  f[1] = NaN;
  let total = 0;
  for (const x of f) total += x > 0 ? x : 1;
  const c = f.slice(1);
  c[0] = 7;
  const parts: string[] = [];
  parts.push(String(total), String(f[1]), String(c[0]), String(c.length), String(c.buffer.byteLength));
  return parts.join(" ");
}
export function texts(): string {
  const f = new Float32Array(new ArrayBuffer(8));
  f[0] = 0.1; f[1] = 3;
  const u = new Int8Array(f.buffer, 4);
  const m = f.map(x => x * 2);
  m[1] = 1;
  return \`\${f} | \${String(u)} | \${Array.from(u).join(";")} | \${[...f].length} | \${m.join(",")} | \${m.byteLength} | \${u.indexOf(64)} | \${f.includes(3)}\`;
}
export function clamped(): string {
  const f = new Uint32Array(new ArrayBuffer(8), 4);
  f[0] = 4294967295;
  const c = new Uint8ClampedArray(f.buffer, 0, 3);
  c[0] = 300; c[1] = 1.5; c[2] = -4;
  const copy = new Int16Array(f);
  copy.set([1], 0);
  f.set(new Uint8Array([9]));
  return c.join(",") + " " + new Uint8Array(f.buffer).join(",") + " " + copy.join(",");
}
`, ['fromBytes', 'loops', 'texts', 'clamped']);
});

test('Float16Array views round each number to binary16 once', async t => {
  await compareStrings(t, `/// <reference lib="esnext.float16" />
export function halves(): string {
  const h = new Float16Array(new ArrayBuffer(16));
  const values = [NaN, -0, 65520, 1e-8, 65504, 0.1, 2.9802322387695312e-8, 65519.99];
  for (let i = 0; i < values.length; i++) h[i] = values[i]!;
  const bytes = new Uint8Array(h.buffer);
  const d = new DataView(h.buffer);
  d.setFloat16(0, 1 / 3, true);
  return [bytes.join(","), String(h[5]), String(h[2]), String(h[0]), String(d.getFloat16(0, true)), String(h[6])].join(" ");
}
`, ['halves']);
});

test('views kept in objects and arrays stay views of their buffer', async t => {
  await compareStrings(t, `
class Holder {
  views: Uint16Array[] = [];
  add(v: Uint16Array): void { this.views.push(v); }
}
function window(buffer: ArrayBuffer, at: number): Uint16Array {
  return new Uint16Array(buffer, at, 1);
}
export function stored(): string {
  const buf = new ArrayBuffer(8);
  const h = new Holder();
  h.add(new Uint16Array(buf, 2, 2));
  h.add(new Uint16Array(buf));
  const kept = window(buf, 6);
  const bytes = new Uint8Array(buf);
  bytes[2] = 1; bytes[3] = 2; bytes[6] = 5;
  const first = h.views[0]!;
  return String(first[0]) + " " + h.views[1]![1] + " " + (h.views[0]! === first) + " " + kept[0] + " " + kept.byteOffset;
}
`, ['stored']);
});

test('view constructors throw RangeErrors with Node.js messages', async t => {
  await compareStrings(t, `
export function errors(): string {
  const out: string[] = [];
  const b = new ArrayBuffer(8);
  const attempt = (run: () => void): void => {
    try { run(); out.push("ok"); } catch (e) { out.push((e as Error).name + ": " + (e as Error).message); }
  };
  attempt(() => { new Float32Array(b, 1); });
  attempt(() => { new Float32Array(b, 0, 3); });
  attempt(() => { new Float32Array(b, 12); });
  attempt(() => { new Float32Array(new ArrayBuffer(7)); });
  attempt(() => { new Uint16Array(b, 2, 4); });
  attempt(() => { new DataView(b, 9); });
  attempt(() => { new DataView(b, 2, 7); });
  attempt(() => { new DataView(b).getFloat64(1); });
  attempt(() => { new Uint8Array(b, -1); });
  attempt(() => { new ArrayBuffer(-1); });
  attempt(() => { new Float32Array(-1); });
  attempt(() => { new Float32Array(b, -1.5); });
  attempt(() => { new Float32Array(b, 0, 1e21); });
  attempt(() => { new DataView(b, 0, -1); });
  attempt(() => { new DataView(b).setInt16(7, 1); });
  attempt(() => { new Float32Array(b, 4, 1)[0] = 2; });
  return out.join("; ");
}
`, ['errors']);
});

test('transfer moves the bytes and detaches the buffer', async t => {
  await compareStrings(t, `/// <reference lib="es2024.arraybuffer" />
export function transfer(): string {
  const b = new ArrayBuffer(4);
  const u = new Uint8Array(b);
  u[0] = 9;
  const c = b.transfer(6);
  const v = new Uint8Array(c);
  const out = [String(b.byteLength), String(b.detached), String(u.length), String(u[0]), String(u.byteOffset),
    String(v.length), String(v[0]), String(c.byteLength), String(c.detached)];
  u[0] = 1;
  out.push(String(u[0]));
  try { b.slice(0); } catch (e) { out.push((e as Error).message); }
  try { new Uint8Array(b); } catch (e) { out.push((e as Error).message); }
  try { b.transfer(); } catch (e) { out.push((e as Error).message); }
  const d = new DataView(c);
  const fixed = c.transferToFixedLength(2);
  out.push(String(fixed.byteLength), String(v.byteLength));
  try { d.getInt8(0); } catch (e) { out.push((e as Error).message); }
  try { d.byteLength; } catch (e) { out.push((e as Error).message); }
  try { new DataView(c); } catch (e) { out.push((e as Error).message); }
  return out.join(" ");
}
`, ['transfer']);
});

test('host functions read the bytes a view or buffer covers', async t => {
  await compareStrings(t, `
export function decode(): string {
  const buf = new ArrayBuffer(8);
  const words = new Uint16Array(buf);
  words[0] = 0x6968; words[1] = 0x2121;
  const text = new TextDecoder().decode(new Uint8Array(buf, 0, 4));
  const all = new TextDecoder().decode(buf);
  return text + "|" + all.length + "|" + new TextDecoder().decode(words.subarray(0, 1));
}
`, ['decode']);
});

test('console output of views shows their elements', async t => {
  await matchesNode(t, `
export function show(): string {
  const f = new Uint32Array(new ArrayBuffer(8), 4);
  f[0] = 4294967295;
  console.log(f, new Int16Array(f.buffer));
  console.log(new Float64Array(f.buffer, 0, 1));
  return "";
}
`);
});

test('BigInt64Array and BigUint64Array views share their buffer', async t => {
  await compareStrings(t, `
export function big(): string {
  const r = new ArrayBuffer(16);
  const s = new BigInt64Array(r);
  const u = new BigUint64Array(r, 8);
  const d = new DataView(r);
  s[0] = -2n;
  u[0] = 2n ** 64n + 5n;
  d.setBigInt64(8, -3n, true);
  const out = [String(s[0]), String(u[0]), String(s[1]), String(d.getBigUint64(0, true)), String(d.getBigInt64(0)), String(s[5])];
  s[1]! += 4n;
  const old = s[0]!++;
  out.push(String(old), String(s[0]), String(s[1]), s.join("|"), String(u.length));
  s.fill(7n, 1);
  out.push(String(s), String(s.indexOf(7n)), String(s.includes(1n)), String(s.at(-1)));
  const t2 = new BigInt64Array([3n, -1n, 2n]);
  t2.sort();
  out.push(String(t2), String(new BigUint64Array(t2)));
  let sum = 0n;
  for (const x of t2) sum += x;
  out.push(String(sum), String(t2.map(x => x * 2n)), String(t2.reduce((a, b) => a + b, 0n)));
  u.set([1n]);
  out.push(String(new Uint8Array(r).join("")));
  return out.join(" ");
}
export function overOwned(): string {
  const a = new BigInt64Array(1);
  a[0] = -5n;
  return String(new DataView(a.buffer).getBigInt64(0, true));
}
`, ['big', 'overOwned']);
});

test('resizable buffers, views that track their length and views out of bounds', async t => {
  await compareStrings(t, `/// <reference lib="es2024.arraybuffer" />
function attempt(run: () => string): string {
  try { return run(); } catch (e) { return (e as Error).name + ": " + (e as Error).message; }
}
export function resizable(): string {
  const out: string[] = [];
  const b = new ArrayBuffer(8, { maxByteLength: 16 });
  const u = new Uint8Array(b);
  const w = new Uint16Array(b, 2, 2);
  const d = new DataView(b, 2);
  const d2 = new DataView(b, 2, 4);
  out.push(String(b.resizable), String(b.maxByteLength), String(u.length), String(w.length), String(d.byteLength));
  b.resize(4);
  out.push(String(u.length), String(w.length), String(w.byteLength), String(w.byteOffset), String(w[0]), String(u.byteLength));
  out.push(attempt(() => String(d.byteLength)));
  out.push(attempt(() => String(d2.byteLength)));
  out.push(attempt(() => String(d2.byteOffset)));
  out.push(attempt(() => String(d2.getInt8(0))));
  out.push(attempt(() => [...w].join()));
  out.push(attempt(() => String(w.fill(1))));
  out.push(attempt(() => w.join()));
  out.push(attempt(() => { let n = ""; for (const x of w) n += x; return "loop" + n; }));
  out.push(attempt(() => { b.resize(17); return ""; }));
  out.push(attempt(() => { b.resize(-1); return ""; }));
  b.resize(16);
  out.push(String(u.length), String(w.length), String(d.byteLength), String(d2.byteLength));
  out.push(attempt(() => String(new ArrayBuffer(8, { maxByteLength: 4 }).byteLength)));
  out.push(attempt(() => String(new Uint32Array(new ArrayBuffer(6, { maxByteLength: 16 })).length)));
  out.push(attempt(() => String(new Uint8Array(b, 17))));
  const fixed = new ArrayBuffer(4);
  out.push(String(fixed.resizable), String(fixed.maxByteLength));
  out.push(attempt(() => { fixed.resize(2); return ""; }));
  const r = new ArrayBuffer(4, { maxByteLength: 8 });
  const seen: number[] = [];
  for (const x of new Uint8Array(r)) { seen.push(x); if (seen.length === 2) r.resize(1); }
  out.push(seen.join(","));
  const tracking = new Uint8Array(r, 0).subarray(0);
  const shifted = new Uint8Array(r, 1).subarray(1);
  r.resize(6);
  out.push(String(tracking.length), String(shifted.length), String(shifted.byteOffset));
  const moved = r.transfer(7);
  out.push(String(moved.resizable), String(moved.maxByteLength), String(r.detached), String(r.maxByteLength), attempt(() => { r.resize(1); return ""; }));
  out.push(String(moved.transferToFixedLength().resizable), String(new ArrayBuffer(4, { maxByteLength: 8 }).slice(1).resizable));
  return out.join(" ");
}
`, ['resizable']);
});

test('copyWithin, sort, reverse and fill on views, and methods of views out of bounds', async t => {
  await compareStrings(t, `/// <reference lib="es2024.arraybuffer" />
/// <reference lib="es2023" />
function attempt(run: () => string): string {
  try { return run(); } catch (e) { return (e as Error).name + ": " + (e as Error).message; }
}
function show(f: Float64Array): string {
  const parts: string[] = [];
  for (let i = 0; i < f.length; i++) { const x = f[i] ?? 1; parts.push(Object.is(x, -0) ? "-0" : String(x)); }
  return parts.join(",");
}
export function methods(): string {
  const out: string[] = [];
  const buf = new ArrayBuffer(80);
  const f = new Float64Array(buf);
  f.set([3, NaN, -0, 0, -1, -NaN, Infinity, -Infinity, 0, -0]);
  f.sort();
  out.push(show(f));
  const u = new Uint8Array(buf, 0, 5);
  u.set([1, 2, 3, 4, 5]);
  u.copyWithin(0, 3);
  out.push(u.join());
  u.copyWithin(-2, 0, 2);
  out.push(u.join());
  out.push(String(u.reverse() === u), u.join());
  u.fill(9, 1, 3);
  out.push(u.join(), String(u.fill(7, -1).at(-1)));
  const s = new Int16Array(buf, 8, 4);
  s.set([5, -1, 4, -3]);
  s.sort();
  out.push(s.join(), s.toSorted().join(), s.toReversed().join(), s.with(0, 9).join(), s.lastIndexOf(4).toString());
  out.push(String(s.findLast(x => x < 0)), String(s.findLastIndex(x => x > 100)));
  const r = new ArrayBuffer(4);
  const v = new Uint8Array(r);
  r.transfer();
  out.push(attempt(() => String(v.copyWithin(0, 1).length)));
  out.push(attempt(() => String(v.sort().length)));
  out.push(attempt(() => String(v.reverse().length)));
  out.push(attempt(() => v.join()));
  out.push(attempt(() => String(v.at(0))));
  out.push(attempt(() => String(v.indexOf(0))));
  out.push(attempt(() => String(v.includes(0))));
  out.push(attempt(() => String(v.slice(0).length)));
  out.push(attempt(() => String(v.subarray(0).length)));
  out.push(attempt(() => String(v.fill(0).length)));
  out.push(attempt(() => { v.set([1]); return "set"; }));
  out.push(attempt(() => String(v.map(x => x).length)));
  out.push(attempt(() => String([...v].length)));
  out.push(attempt(() => \`\${v}\`));
  out.push(attempt(() => String(new Float32Array(v).length)));
  out.push(attempt(() => { new Uint8Array(4).set(v); return "set2"; }));
  out.push(attempt(() => String(Array.from(v).length)));
  out.push(new TextDecoder().decode(v) + "|");
  return out.join(" ");
}
`, ['methods']);
});

test('loops, callbacks and spreads read a view live while the statement writes it', async t => {
  await compareStrings(t, `
function bump(u: Uint8Array, i: number): void { u[i] = (u[i] ?? 0) + 10; }
export function live(): string {
  const out: string[] = [];
  const buf = new ArrayBuffer(4);
  const u = new Uint8Array(buf);
  const w = new Uint16Array(buf);
  u.set([1, 2, 3, 4]);
  const seen: number[] = [];
  for (const x of u) { seen.push(x); if (x < 3) u[x + 1] = 50; }
  out.push(seen.join());
  const sums: number[] = [];
  u.forEach((x, i) => { sums.push(x); if (i === 0) bump(u, 2); });
  out.push(sums.join());
  const mapped = u.map((x, i) => { if (i === 0) u[1] = 99; return x + 1; });
  out.push(mapped.join());
  const total = w.reduce((a, x) => { u[3] = 0; return a + x; }, 0);
  out.push(String(total));
  out.push(String(u.some(x => { u[2] = 7; return x === 7; })), String(u.findIndex(x => { u[3] = 5; return x === 5; })));
  const filtered = u.filter(x => { bump(u, 3); return x > 20; });
  out.push(filtered.join());
  const spread = [...u, (u[0] = 1)];
  out.push(spread.join(), \`\${u}|\${(u[1] = 2)}|\${u}\`);
  const big = new BigInt64Array(new ArrayBuffer(16));
  let sum = 0n;
  big.forEach((x, i) => { sum += x; if (i === 0) big[1] = 5n; });
  out.push(String(sum));
  return out.join(" ");
}
`, ['live']);
});

test('views compared with optional views, by identity', async t => {
  await compareStrings(t, `
class Holder {
  views: Uint16Array[] = [];
}
export function same(): string {
  const buf = new ArrayBuffer(8);
  const h = new Holder();
  const first = new Uint16Array(buf, 2, 2);
  h.views.push(first);
  const other = new Uint16Array(buf);
  return [h.views[0] === first, h.views[1] === first, first === h.views[0], h.views[0] !== other, h.views[0] === undefined].join();
}
`, ['same']);
});

test('SharedArrayBuffer and Atomics, with no other thread', async t => {
  await compareStrings(t, `/// <reference lib="es2024.sharedmemory" />
/// <reference lib="es2024.arraybuffer" />
function attempt(run: () => string): string {
  try { return run(); } catch (e) { return (e as Error).name + ": " + (e as Error).message; }
}
export function atomics(): string {
  const s = new SharedArrayBuffer(8);
  const i = new Int32Array(s);
  const out: string[] = [];
  Atomics.store(i, 1, 7);
  out.push(String(Atomics.load(i, 1)), String(Atomics.add(i, 1, 2)), String(Atomics.compareExchange(i, 1, 9, 1)), String(i[1]),
    String(Atomics.sub(i, 1, 1)), String(Atomics.exchange(i, 1, 3)), i.join());
  const b = new Uint8Array(4);
  out.push(String(Atomics.store(b, 0, 300)), String(Atomics.store(b, 1, -1.5)), String(Atomics.add(b, 0, 250)), b.join(),
    String(Atomics.or(b, 2, 6)), String(Atomics.and(b, 2, 3)), String(Atomics.xor(b, 2, 1)), b.join());
  out.push(attempt(() => String(Atomics.load(i, 2))), attempt(() => String(Atomics.load(i, -1))), String(Atomics.load(i, 1.5)));
  const g = new SharedArrayBuffer(4, { maxByteLength: 8 });
  const gu = new Uint8Array(g);
  g.grow(6);
  out.push(String(g.growable), String(g.maxByteLength), String(g.byteLength), String(gu.length), String(new SharedArrayBuffer(2).growable));
  out.push(attempt(() => { g.grow(2); return ""; }), attempt(() => { new SharedArrayBuffer(2).grow(3); return ""; }));
  const c = s.slice(4);
  out.push(String(c.byteLength), String(new Int32Array(c)[0]), Object.prototype.toString.call(c), Object.prototype.toString.call(new ArrayBuffer(1)));
  out.push(String(Atomics.notify(i, 0, 1)), String(Atomics.isLockFree(4)), String(Atomics.isLockFree(3)));
  const big = new BigInt64Array(2);
  out.push(String(Atomics.add(big, 0, 5n)), String(Atomics.store(big, 1, 2n ** 64n + 3n)), String(big[1]),
    String(Atomics.compareExchange(big, 0, 5n, -1n)), String(big[0]));
  const detached = new ArrayBuffer(4);
  const view = new Int32Array(detached);
  detached.transfer();
  out.push(attempt(() => String(Atomics.load(view, 0))));
  return out.join(" ");
}
`, ['atomics']);
});

// With no other thread, Atomics.wait answers "not-equal", or "timed-out" once its timeout has
// passed (blocking the thread, as in Node.js); notify wakes none.
test('Atomics.wait on the main thread, with no other thread', async t => {
  await matchesNode(t, `/// <reference lib="es2024.sharedmemory" />
function attempt(run: () => string): string {
  try { return run(); } catch (e) { return (e as Error).name + ': ' + (e as Error).message; }
}
export function waits(): string {
  const s = new SharedArrayBuffer(16);
  const i = new Int32Array(s);
  const big = new BigInt64Array(s);
  Atomics.store(i, 1, -1);
  const out: string[] = [Atomics.wait(i, 0, 1), Atomics.wait(i, 0, 0, 0), Atomics.wait(i, 0, 2 ** 32, -5),
    Atomics.wait(i, 1, 4294967295, 0), Atomics.wait(i, 1, -1, 1), Atomics.wait(big, 1, 0n, 1), Atomics.wait(big, 0, 2n ** 64n + 1n, 0),
    Atomics.wait(big, 1, 1n)];
  const start = performance.now();
  out.push(Atomics.wait(i, 2, 0, 30));
  out.push(String(performance.now() - start >= 29));
  out.push(attempt(() => Atomics.wait(new Int32Array(4), 0, 0, 0)), attempt(() => Atomics.wait(big, 2, 0n, 0)),
    attempt(() => Atomics.wait(i, -1, 0, 0)), attempt(() => Atomics.wait(new BigInt64Array(2), 0, 0n, 0)));
  out.push(String(Atomics.notify(i, 0)), String(Atomics.notify(i, 0, 1)), String(Atomics.notify(new Int32Array(4), 1)),
    attempt(() => String(Atomics.notify(i, 4))));
  return out.join(' ');
}
`);
});

test('views of shared buffers the compiler cannot follow exactly fail at conversion', async t => {
  await rejects(t, [
    ['a call that reads a view after a later argument writes it', `export function f(): string {
  const b = new ArrayBuffer(4); const u = new Uint16Array(b, 2); const bytes = new Uint8Array(b);
  return [u.join(), String(u), u.indexOf(0, bytes[3] = 1)].join();
}`, /may write them/u],
    ['a callback that writes, in a program that can shrink buffers', `/// <reference lib="es2024.arraybuffer" />
export function f(): number {
  const b = new ArrayBuffer(4); const u = new Uint8Array(b); b.transfer(8);
  const w = new Uint16Array(new ArrayBuffer(4)); let n = 0; w.forEach(x => { u[0] = 1; n += x; }); return n;
}`, /detach or shrink/u],
    ['Atomics.waitAsync', `/// <reference lib="es2024.sharedmemory" />
export function f(): boolean {
  const i = new Int32Array(new SharedArrayBuffer(4)); Atomics.waitAsync(i, 0, 1); return true;
}`, /Atomics.waitAsync is unsupported/u],
    ['structuredClone of a SharedArrayBuffer', `export function f(): number {
  const s = new SharedArrayBuffer(4); return structuredClone(s).byteLength;
}`, /shares its memory/u],
    ['a compound bigint write a catch clause could observe', `export function f(): number {
  const a = new BigInt64Array(new ArrayBuffer(8)); try { a[3]! += 1n; } catch { return 1; } return 0;
}`, /try block/u],
  ]);
});

// `this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)` in fields, which may be
// optional, sees and makes the changes of the bytes it is given.
test('a DataView of given bytes is kept in fields', async t => {
  await compareStrings(t, `
class Reader {
  #view: DataView;
  #at = 0;
  bytes: Uint8Array;
  constructor(bytes: Uint8Array) { this.bytes = bytes; this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  u16(): number { const v = this.#view.getUint16(this.#at, true); this.#at += 2; return v; }
  put(n: number): void { this.#view.setUint8(0, n); }
  get left(): number { return this.#view.byteLength - this.#at; }
}
interface Holder {
  view?: DataView;
  n: number;
}
function hold(b: Uint8Array): Holder { return { view: new DataView(b.buffer, b.byteOffset, b.byteLength), n: b.length }; }
export function f(): string { const all = new Uint8Array([9, 1, 2, 3, 4]); const b = all.subarray(1); const r = new Reader(b); const s = r.u16(); all[3] = 7; const t = r.u16(); r.put(42); const h = hold(b); all[2] = 5; let e = ''; try {
  r.u16();
}
catch (x) {
  e = (x as Error).name;
} return [s, t, all.join('-'), b[0], r.left, h.view?.getUint8(1), h.n, e].join(); }
`, ['f']);
});

test('an optional DataView field is read through optional chains', async t => {
  await compareStrings(t, `
class M {
  readonly #view: DataView | undefined;
  code: number | undefined;
  constructor(b: Uint8Array | undefined) { if (b) {
    this.#view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.code = this.#view.getUint16(0, true);
  } }
  at(i: number): number | undefined { return this.#view?.getUint8(i); }
  long(i: number): number { if (!this.#view)
    return -1; return this.#view.getUint16(i, true); }
}
export function f(): string { const m = new M(new Uint8Array([1, 2, 3])); const n = new M(undefined); return [m.code, m.at(1), m.long(1), n.code, n.at(0), n.long(0)].join(); }
`, ['f']);
});

// `Uint8Array | ArrayBuffer`: a union of handles, whose member `instanceof` tells apart.
test('a union of a Uint8Array and an ArrayBuffer views the buffer it is given', async t => {
  await compareStrings(t, `
const total = (data: Uint8Array): number => { let sum = 0; for (const byte of data) sum += byte; return sum; };
export function read(bytes: Uint8Array | ArrayBuffer): string {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return \`\${data.length}:\${total(data)}\`;
}
export function f(): string { const list = new Uint8Array([1, 2, 3]); return read(list) + read(list.buffer) + read(new Uint8Array(list.buffer, 1)); }
`, ['f']);
});

test('unions of a view and a buffer in locals, fields and results keep their identity', async t => {
  await compareStrings(t, `
type Input = Uint8Array | ArrayBuffer;
interface Held { source: Input; other?: Input; none: Input | null }
const tag = (value: unknown): string => Object.prototype.toString.call(value);
const kind = (value: Input): string => value instanceof ArrayBuffer ? 'buffer' : 'view';
function size(value: Input | undefined): number { return value?.byteLength ?? -1; }
function same(value: Input): Input { return value; }
class Box { constructor(public data: Input, private readonly last: Input | undefined) {} swap(next: Input): Input { const old = this.data; this.data = next; return old; } get end(): number { return this.last === undefined ? 0 : this.last.byteLength; } }
export function f(): string {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const buffer = bytes.buffer as ArrayBuffer;
  const out: unknown[] = [];
  let input: Input = bytes;
  out.push(kind(input), size(input), ArrayBuffer.isView(input), Object.prototype.toString.call(input), input === bytes);
  input = buffer;
  out.push(kind(input), size(input), ArrayBuffer.isView(input), Object.prototype.toString.call(input), input === buffer, size(undefined));
  const held: Held = { source: bytes, none: null };
  held.other = buffer;
  out.push(held.source === bytes, held.other === buffer, held.other === held.source, held.none === null, held.source === same(bytes));
  held.none = bytes.subarray(1);
  out.push(held.none instanceof Uint8Array ? held.none[0] : 'no', size(held.none));
  const box = new Box(bytes, buffer);
  const old = box.swap(buffer);
  out.push(old === bytes, box.data === buffer, box.end);
  const view = box.data instanceof Uint8Array ? box.data : new Uint8Array(box.data);
  view[0] = 9;
  out.push(bytes[0], old instanceof Uint8Array ? old[0] : -1);
  const copy = new Uint8Array(old); copy[0] = 5;
  out.push(bytes[0], copy[0]);
  const over = new Uint8Array(box.data as Input); over[1] = 8;
  out.push(bytes[1], typeof input, input ? 'yes' : 'no');
  const list: Input[] = [bytes, buffer];
  out.push(list.map(kind).join('/'), list[1] === buffer, list.length);
  return out.map(String).join();
}
`, ['f']);
});

test('unions with DataViews, other typed arrays and strings', async t => {
  await compareStrings(t, `
type Any = Uint8Array | DataView | ArrayBuffer | Float32Array;
function bytesOf(value: Any): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(value);
}
const text = (value: string | Uint8Array | ArrayBuffer): string => typeof value === 'string' ? 's' + value.length
  : value instanceof ArrayBuffer ? 'b' + value.byteLength : 'v' + value[0];
const lengthOf = (value: string | Uint8Array | number[]): number => value.length;
const first = (value: Uint8Array | Uint16Array): number | undefined => value[0];
export function f(): string {
  const store = new ArrayBuffer(16);
  const floats = new Float32Array(store, 4, 2);
  floats[0] = 1.5;
  const data = new DataView(store, 6, 4);
  const out: string[] = [];
  for (const value of [store, floats, data, new Uint8Array(store, 7, 1)] as Any[]) {
    const bytes = bytesOf(value);
    out.push(\`\${bytes.length}:\${bytes.byteOffset}:\${bytes.join(' ')}:\${bytes === value}:\${bytes.buffer === store}:\${value instanceof DataView}\`);
  }
  bytesOf(data)[0] = 65;
  out.push(String(floats[0]), text('abc'), text(store), text(new Uint8Array(store, 6)), String(lengthOf('ab')), String(lengthOf(new Uint8Array(store))), String(lengthOf([1])));
  out.push(String(first(new Uint16Array(store, 6))), String(first(new Uint8Array(0))));
  return out.join('|');
}
`, ['f']);
});

test('unions tell an ArrayBuffer, a SharedArrayBuffer and a view apart', async t => {
  await compareStrings(t, `
const isShared = (value: ArrayBufferLike | Uint8Array): string => value instanceof ArrayBuffer ? 'plain' : value instanceof SharedArrayBuffer ? 'shared' : 'view';
export function f(): string {
  const shared = new SharedArrayBuffer(4), plain = new ArrayBuffer(4);
  const view = new Uint8Array(shared);
  const map = new Map<string, Uint8Array | ArrayBuffer>([['a', view], ['b', plain]]);
  const got = map.get('b');
  return [isShared(shared), isShared(plain), isShared(view), isShared(view.buffer), plain instanceof ArrayBuffer, view instanceof Uint8Array, view.buffer instanceof ArrayBuffer,
    got === plain, map.get('a') === view, map.get('zz')?.byteLength, got && got.byteLength, view instanceof DataView].map(String).join();
}
`, ['f']);
});

test('unions of a view and a buffer that may be null or undefined', async t => {
  await compareStrings(t, `
interface Options { data?: ArrayBuffer | Uint8Array | null; name: string }
const measure = (value?: ArrayBuffer | Uint8Array | null): string => value === null ? 'null' : value === undefined ? 'none' : value instanceof ArrayBuffer ? 'b' + value.byteLength : 'v' + value.length;
const view = (value: ArrayBuffer | Uint8Array | null | undefined): Uint8Array => { if (!value) return new Uint8Array(0); return value instanceof Uint8Array ? value : new Uint8Array(value); };
const pick = (o: Options, fallback: ArrayBuffer): ArrayBuffer | Uint8Array => o.data ?? fallback;
export function f(): string {
  const buffer = new ArrayBuffer(3), bytes = new Uint8Array(buffer, 1);
  const { data, name } = { data: bytes, name: 'n' } as Options;
  const copy: Options = { ...{ data: buffer, name: 'c' }, name: 'd' };
  const seen: string[] = [];
  [buffer, bytes].forEach(value => { seen.push(measure(value)); });
  view(data)[0] = 4;
  return [measure(), measure(null), measure(data), name, measure(copy.data), pick({ name: '' }, buffer) === buffer, pick(copy, buffer) === copy.data, pick({ data: bytes, name: '' }, buffer) === bytes,
    seen.join('/'), new Uint8Array(buffer).join(''), view(null).length, view(buffer) === view(buffer), view(bytes) === bytes, data === bytes, data != null].map(String).join();
}
`, ['f']);
});

test('host functions, generators and closures take a union of a view and a buffer', async t => {
  await compareStrings(t, `
const tag = (value: Uint8Array | ArrayBuffer): string => Object.prototype.toString.call(value);
const same = (a: Uint8Array | ArrayBuffer, b: ArrayBufferLike | DataView): boolean => a === b;
const decode = (value: Uint8Array | ArrayBuffer): string => new TextDecoder().decode(value);
function* parts(value: Uint8Array | ArrayBuffer): Generator<Uint8Array | ArrayBuffer> { yield value; yield value instanceof ArrayBuffer ? value.slice(1) : value.subarray(1); }
export function f(): string {
  const bytes = new Uint8Array([104, 105, 33]);
  const out = [decode(bytes), decode(bytes.buffer)];
  for (const part of parts(bytes)) out.push(String(part.byteLength));
  for (const part of parts(bytes.buffer)) out.push(decode(part));
  const items = [...parts(bytes)];
  bytes[1] = 111;
  out.push(items.map(decode).join('+'), String(items[0] === bytes));
  let current: Uint8Array | ArrayBuffer = bytes;
  const change = (next: Uint8Array | ArrayBuffer): void => { current = next; };
  change(bytes.buffer);
  out.push(tag(current), String(same(current, bytes.buffer)));
  return out.join();
}

`, ['f']);
});

test('for...of over a union of a view and an array of numbers', async t => {
  await compareStrings(t, `
const sum = (value: Uint8Array | number[] | ArrayBuffer): number => { if (value instanceof ArrayBuffer) return value.byteLength; let s = 0; for (const x of value) s += x; return s; };
export function f(): string { const b = new Uint8Array([3, 4]); return [sum(b), sum([1, 2]), sum(b.buffer)].join(); }
`, ['f']);
});

test('unions of views and buffers in module data, unions of objects, rest parameters and getters', async t => {
  await compareStrings(t, `
const cache = new Map<string, Uint8Array | ArrayBuffer>();
type Source = { kind: 'bytes'; data: Uint8Array | ArrayBuffer } | { kind: 'text'; text: string };
const load = (source: Source): Uint8Array | ArrayBuffer => source.kind === 'text' ? new TextEncoder().encode(source.text) : source.data;
abstract class Part { abstract get body(): Uint8Array | ArrayBuffer; size(): number { return this.body.byteLength; } }
class Raw extends Part { constructor(private readonly given: Uint8Array | ArrayBuffer) { super(); } get body(): Uint8Array | ArrayBuffer { return this.given; } }
class Text extends Part { get body(): Uint8Array { return new Uint8Array([1, 2, 3]); } }
const all = (...parts: (Uint8Array | ArrayBuffer)[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0));
  let at = 0;
  for (const part of parts) { out.set(part instanceof Uint8Array ? part : new Uint8Array(part), at); at += part.byteLength; }
  return out;
};
const generic = <T extends Uint8Array | ArrayBuffer>(value: T): T => value;
export function f(): string {
  const bytes = new Uint8Array([1, 2, 3]);
  cache.set('a', bytes); cache.set('b', bytes.buffer);
  const latest = cache.get('b');
  const seen = [2, latest === bytes.buffer, cache.get('a') === bytes, load({ kind: 'text', text: 'héy' }).byteLength, load({ kind: 'bytes', data: bytes }) === bytes];
  const parts: Part[] = [new Raw(bytes), new Raw(new ArrayBuffer(9)), new Text()];
  const joined = all(bytes, bytes.buffer, new Uint8Array(bytes.buffer, 1));
  const g = generic(bytes), h = generic<Uint8Array | ArrayBuffer>(bytes.buffer);
  if (!(h instanceof Uint8Array)) new Uint8Array(h)[0] = 200;
  let tail: Uint8Array | ArrayBuffer | null = null;
  for (const item of [bytes, new ArrayBuffer(1)]) { if (tail === null || tail.byteLength > item.byteLength) tail = item; }
  return [...seen, parts.map(p => p.size()).join('/'), joined.join(''), g === bytes, g[0], tail && tail.byteLength].map(String).join();
}
`, ['f']);
});

test('Object.is, optional chains, destructuring and switches of unions of views and buffers', async t => {
  await compareStrings(t, `
type In = Uint8Array | ArrayBuffer | SharedArrayBuffer;
const either = (flag: boolean, a: Uint8Array, b: ArrayBuffer) => flag ? a : b;
const label = (v: In | null | undefined): string => v === null ? 'null' : v === undefined ? 'undefined' : v instanceof Uint8Array ? 'u8' : v instanceof ArrayBuffer ? 'ab' : 'sab';
const len = (v?: In | null): number | undefined => v?.byteLength;
export function f(): string {
  const s = new SharedArrayBuffer(4), a = new ArrayBuffer(4), u = new Uint8Array(a, 1, 2);
  const e = either(true, u, a), g = either(false, u, a);
  const pair: [In, string] = [u, 'x'];
  const [first] = pair;
  const { held, other = a }: { held: In; other?: In } = { held: s };
  let last: In | null = null;
  const out: unknown[] = [label(s), label(a), label(u), label(null), label(undefined), len(), len(null), len(u), e === u, g === a, Object.is(e, u), Object.is(g, e), first === u, held === s, other === a];
  last = u;
  while (last && last.byteLength > 1) last = last.byteLength === 2 ? new Uint8Array(1) : null;
  out.push(label(last), new Uint8Array(held).length, u.buffer === other, Object.is(u, u), Object.is(a, u.buffer), Object.is(a, new ArrayBuffer(4)));
  switch (true) { case e instanceof Uint8Array: out.push('sw'); }
  const o: Record<string, In> = { u, a }; out.push(o['u'] === u, Object.values(o).map(v => label(v)).join('+'), 'z' in o);
  
  return out.map(String).join();
}
`, ['f']);
});

test('a parameter holding a view that a closure replaces', async t => {
  await compareStrings(t, `
const fill = (buf: Uint8Array, n: number): Uint8Array => {
    const grow = (l: number): void => { if (l > buf.length) { const next = new Uint8Array(l); next.set(buf); buf = next; } };
    for (let i = 0; i < n; i++) { grow(i + 1); buf[i] = i + 1; }
    return buf;
  };
export function f(): string {
  const src = new ArrayBuffer(8);
  const a = new Uint8Array(src, 0, 2);
  const out = fill(a, 4), same = fill(a, 2);
  let view = new Uint8Array(src);
  const change = (): void => { view = new Uint8Array(src, 4); };
  const before = view; change(); view[0] = 6;
  return [out.join(''), a.join(''), out === a, same === a, before.join(''), view.byteOffset, before === view].join();
}
`, ['f']);
});

test('uses of a union of a view and a buffer that are not exact fail at conversion', async t => {
  await rejects(t, [
    ['a template', `const show = (v: Uint8Array | ArrayBuffer): string => \`\${v}\`; export function f(): string { const s = new ArrayBuffer(4); const u = new Uint8Array(s, 1); return show(s) + show(u); }`, /converting a union/u],
    ['console.log', `export function f(): number { const u = new Uint8Array(4); const v: { d: Uint8Array | ArrayBuffer } = { d: u }; console.log(v.d); return u.length; }`, /console output and util\.inspect of this/u],
    ['a write while iterating', `const sum = (value: Uint8Array | number[] | ArrayBuffer): number => { if (value instanceof ArrayBuffer) return 0; let s = 0; for (const x of value) { s += x; value[1] = 0; } return s; };
export function f(): string { return String(sum([1, 2])) + sum(new Uint8Array([1, 2])); }
`, /narrow it first|unsupported parameter type/u],
    ['a loop that yields while iterating', `function* g(v: Uint8Array | number[] | ArrayBuffer): Generator<number> { if (v instanceof ArrayBuffer) return; for (const x of v) yield x; }
export function f(): string { const s = new ArrayBuffer(4); const u = new Uint8Array(s); const out: number[] = []; for (const x of g(u)) { out.push(x); u.fill(x + 1); } return out.join() + [...g([1])].join() + [...g(s)].length; }
`, /narrow it first|unsupported parameter type/u],
    ['a Date in the union', `const w = (v: Uint8Array | ArrayBuffer | Date): number => v instanceof Date ? 0 : v.byteLength; export function f(): number { const s = new ArrayBuffer(4); const u = new Uint8Array(s, 1); return w(s) + w(u); }`, /unsupported parameter type/u],
    ['an element write', `const w = (v: Uint8Array | Uint16Array): void => { v[0] = 300; }; export function f(): number { const s = new ArrayBuffer(4); const a = new Uint8Array(s), b = new Uint16Array(s, 2); w(a); w(b); return a[0]!; }`, /assignment requires/u],
  ]);
});

test('tables filled while the modules load are computed at compile time in a program with views', async t => {
  const source = `const TABLE = new Uint8Array(6);
for (let i = 0; i < TABLE.length; i++) TABLE[i] = i * 3;
const WIDE = new Uint16Array(4);
for (let i = 0; i < 4; i++) WIDE[i] = 300 + i;
interface Part { raw: Uint8Array; at: number }
function words(bytes: Uint8Array): string {
  if ((bytes.byteOffset & 3) !== 0) return 'unaligned';
  return String(new Uint32Array(bytes.buffer, bytes.byteOffset, 1)[0]!);
}
export function main(): string {
  const parts = new Map<string, Part>();
  const all = new Uint8Array(12);
  for (let i = 0; i < 12; i++) all[i] = TABLE[i % 6]! + (WIDE[i & 3]! & 3);
  parts.set('a', { raw: all.subarray(4, 10), at: 1 });
  parts.set('b', { raw: all.subarray(1), at: 2 });
  all[4] = 77;
  return [all.join(), words(parts.get('a')!.raw), words(parts.get('b')!.raw), TABLE.join(), WIDE.join()].join('|');
}`;
  await compareStrings(t, source, ['main']);
  const space = workspace(t);
  space.write('entry.ts', source);
  success(space.compile());
  assert.doesNotMatch(space.read('generated.rs'), /pub fn init\(/u);
});
