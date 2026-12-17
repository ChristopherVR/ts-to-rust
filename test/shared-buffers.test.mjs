import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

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

test('views of shared buffers the compiler cannot follow exactly fail at conversion', async t => {
  await rejects(t, [
    ['a loop over a view that writes its buffer', `export function f(): number {
  const b = new ArrayBuffer(4); const u = new Uint16Array(b, 2); const bytes = new Uint8Array(b);
  let n = 0; for (const x of u) { bytes[3] = 1; n += x; } return n;
}`, /may write them/u],
    ['a BigInt64Array over a buffer', 'export function f(): number { const b = new ArrayBuffer(8); const f = new Float64Array(b); f[0] = 1; return Number(new BigInt64Array(b)[0]); }', /BigInt64Array/u],
    ['a resizable ArrayBuffer', `/// <reference lib="es2024.arraybuffer" />
export function f(): number { const b = new ArrayBuffer(8, { maxByteLength: 16 }); return new Float32Array(b).length; }`, /resizable/u],
    ['an unsupported method', 'export function f(): number { const f = new Float32Array(new ArrayBuffer(8)); f.copyWithin(0, 1); return f[0] ?? 0; }', /copyWithin on a typed array that shares its ArrayBuffer is unsupported/u],
  ]);
});
