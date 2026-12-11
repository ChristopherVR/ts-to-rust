function rkToFloat(rk: number): number {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setUint32(0, rk & 0xfffffffc, false);
  view.setUint32(4, 0, false);
  return view.getFloat64(0, false);
}
function high(value: number): number {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value, false);
  return view.getUint32(0, false) & 0xfffffffc;
}
function low(value: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value, true);
  return view.getUint32(4, true);
}
function bytesOf(value: number): number[] {
  const buffer = new ArrayBuffer(8);
  new DataView(buffer).setFloat64(0, value, true);
  return Array.from(new Uint8Array(buffer));
}
function build(n: number): ArrayBuffer {
  const output = new ArrayBuffer(n);
  const view = new DataView(output);
  view.setUint16(0, 0xabcd, true);
  return output;
}
function sum(input: Uint8Array | ArrayBuffer): number {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let total = 0;
  for (const b of bytes) total += b;
  return total;
}
function copyOf(bytes: Uint8Array): number {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return sum(buffer) + buffer.byteLength;
}
export function scratch(): string {
  const made = new Uint8Array(build(4));
  return rkToFloat(0x3ff00000) + ',' + high(1.5) + ',' + low(-2) + ',' + bytesOf(0.1).join(' ') + ',' + Array.from(made).join(' ') + ',' + sum(build(3)) + ',' + copyOf(new Uint8Array([1, 2, 3]));
}
function both(n: number): ArrayBuffer {
  const output = new ArrayBuffer(n);
  const view = new DataView(output);
  const bytes = new Uint8Array(output);
  bytes[0] = 7;
  view.setUint8(1, bytes[0]! + 1);
  bytes.set([9], 2);
  return output;
}
function fill(out: Uint8Array): void { out[0] = 5; }
export function views(): string {
  const raw = new Uint8Array(both(4));
  const buffer = new ArrayBuffer(3);
  const view = new Uint8Array(buffer);
  fill(view);
  return Array.from(raw).join(' ') + '|' + Array.from(new Uint8Array(buffer)).join(' ');
}
function slot(dir: Uint8Array, id: number): number {
  const view = new DataView(dir.buffer, dir.byteOffset + id * 4, 4);
  return view.getUint16(0, true) + view.getUint8(3) * 100000;
}
function rest(bytes: Uint8Array, at: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset + at);
  return view.getUint8(0);
}
function owned(): number {
  const data = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const view = new DataView(data.buffer, 2, 2);
  return view.getUint16(0, false);
}
export function windows(): string {
  const bytes = new Uint8Array([1, 0, 0, 9, 2, 0, 0, 8, 3, 0, 0, 7]);
  return [slot(bytes, 0), slot(bytes, 2), slot(bytes.subarray(4), 1), rest(bytes, 3), owned()].join(',');
}
