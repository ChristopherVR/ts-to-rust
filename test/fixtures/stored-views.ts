interface Rec { opcode: number; data: Uint8Array; continues: Uint8Array[] }
function records(bytes: Uint8Array): Rec[] {
  const out: Rec[] = [];
  let at = 0;
  while (at + 2 <= bytes.length) {
    const length = bytes[at + 1]!;
    const data = bytes.subarray(at + 2, at + 2 + length);
    const previous = out[out.length - 1];
    if (bytes[at] === 0 && previous) previous.continues.push(data);
    else out.push({ opcode: bytes[at]!, data, continues: [] });
    at += 2 + length;
  }
  return out;
}
function sector(data: Uint8Array, n: number): Uint8Array { return data.subarray(n * 2, n * 2 + 2); }
function blocks(data: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let offset = 0; offset < data.length; offset += 3) {
    const header = new Uint8Array(2);
    header[0] = offset;
    header[1] = data.length;
    out.push(header, data.subarray(offset, offset + 3));
  }
  return out;
}
// Filled before anything else can see it, then viewed: the fills are not writes to watch.
function joined(first: Uint8Array, rest: Uint8Array[]): Uint8Array {
  const total = rest.reduce((sum, part) => sum + part.length, first.length);
  const out = new Uint8Array(total);
  out.set(first, 0);
  let at = first.length;
  for (const part of rest) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
function tail(rec: Rec): Uint8Array {
  const data = joined(rec.data, rec.continues);
  return data.subarray(1);
}
function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
function checksum(bytes: Uint8Array): number {
  let c = 0;
  for (const b of bytes) c = (c * 31 + b) >>> 0;
  return c;
}
// Owned bytes kept in an array and used again (png-encoder's buildChunk): stored as a copy.
function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array(4);
  for (let i = 0; i < 4; i++) typeBytes[i] = type.charCodeAt(i);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, data.length, false);
  const sum = new Uint8Array(4);
  new DataView(sum.buffer).setUint32(0, checksum(concatBytes([typeBytes, data])), false);
  return concatBytes([length, typeBytes, data, sum]);
}
function repeated(): Uint8Array[] {
  const mark = Uint8Array.of(7, 7);
  const out: Uint8Array[] = [];
  for (let i = 0; i < 3; i++) out.push(mark);
  return out;
}
export function main(): string {
  const input = Uint8Array.of(1, 2, 7, 8, 0, 1, 9, 3, 3, 4, 5, 6);
  const list = records(input);
  const parts = list.map(r => r.opcode + ':' + Array.from(r.data).join(',') + '/' + r.continues.map(c => Array.from(c).join(',')).join(';'));
  const s = sector(input, 1);
  const b = blocks(Uint8Array.of(10, 11, 12, 13, 14));
  const tails = list.map(r => Array.from(tail(r)).join(',')).join(' ');
  const png = Array.from(chunk('IHDR', Uint8Array.of(1, 2, 3))).join(',') + ' ' + repeated().map(x => x.join(',')).join(';');
  return png + ' | ' + tails + ' | ' + parts.join(' ') + ' | ' + Array.from(s).join(',') + ' | ' + b.map(x => Array.from(x).join(',')).join(' ');
}
