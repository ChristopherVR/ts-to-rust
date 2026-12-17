import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('whole buffers and byte views keep distinct runtime tags', async t => {
  await compareStrings(t, `
    function inspect(input: ArrayBuffer | Uint8Array): string {
      const tag = Object.prototype.toString.call(input);
      const kind = input instanceof ArrayBuffer ? 'raw' : 'view';
      const data = input instanceof Uint8Array ? input : new Uint8Array(input);
      return [tag, kind, String(ArrayBuffer.isView(input)), String(input.byteLength), String(data[0])].join(':');
    }
    function choose(raw: boolean): ArrayBuffer | Uint8Array {
      return raw ? new ArrayBuffer(2) : new Uint8Array([65]);
    }
    export function run(): string {
      return inspect(choose(true)) + '/' + inspect(choose(false))
        + String(ArrayBuffer.isView(new DataView(new ArrayBuffer(4))))
        + String(ArrayBuffer.isView(new Int16Array(1))) + String(ArrayBuffer.isView(new ArrayBuffer(0)));
    }
  `, ['run']);
});

// Owned Uint8Arrays in class fields, records and arrays; `ArrayBuffer | Uint8Array` and
// optional Uint8Array parameters; typed arrays spread into number arrays.
const SOURCE = `
class ByteWriter {
  private chunks: Uint8Array[] = [];
  private length = 0;
  private last: Uint8Array | undefined;
  private push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.length += bytes.length;
  }
  u8(value: number): this {
    this.push(Uint8Array.of(value & 0xff, value));
    return this;
  }
  u16(value: number): this {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, value & 0xffff, true);
    this.push(b);
    return this;
  }
  bytes(data: Uint8Array): this {
    this.push(data);
    return this;
  }
  remember(data?: Uint8Array): void {
    this.last = data;
  }
  lastLength(): number {
    return this.last ? this.last.length : -1;
  }
  toBytes(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}
interface Part { name: string; data: Uint8Array }
function part(name: string, data: Uint8Array): Part {
  return { name, data };
}
function total(parts: readonly Uint8Array[]): number {
  let sum = 0;
  for (const p of parts) sum += p.length + (p[0] ?? 0);
  return sum;
}
function parse(buffer: ArrayBuffer | Uint8Array): number {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getUint16(0, true) + data.length;
}
export function writer(): string {
  const w = new ByteWriter();
  try {
    w.u16(258).u16(65535);
  } catch {
    return 'range error';
  }
  w.bytes(Uint8Array.from([7, 8, 9])).u8(300);
  const tail = new Uint8Array([4, 5]);
  w.bytes(tail);
  w.remember(new Uint8Array(4));
  const n = w.lastLength();
  w.remember();
  return Array.from(w.toBytes()).join(',') + ' ' + n + ' ' + w.lastLength();
}
export function records(): string {
  const p = part('a', new Uint8Array([1, 2, 3]));
  const list = [new Uint8Array([9]), p.data.slice(1), new Uint8Array(0)];
  return p.name + [...p.data].join('|') + ' ' + total(list) + ' ' + list.length;
}
export function buffers(): string {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  let parsed = '';
  try {
    parsed = parse(bytes) + ',' + parse(bytes.subarray(1)) + ',' + parse(bytes.subarray(3));
  } catch (e) {
    parsed += String(e);
  }
  return parsed + ',' + [...new Uint32Array([1, 4294967295])].join(';') + ',' + Array.from(Int32Array.of(-1, 2.5, 2 ** 31)).join(';');
}
`;

test('owned byte arrays in fields, records and arrays match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['writer', 'records', 'buffers']);
});

test('stored byte windows keep temporary receivers alive and evaluate them once', async t => {
  await compareStrings(t, `
class Source {
  calls = 0;
  next(): Uint8Array {
    this.calls++;
    return new Uint8Array([0, this.calls, 40, 50]);
  }
}
export function trace(): string {
  const source = new Source();
  const first = source.next().subarray(source.calls);
  const second = source.next().subarray(0, 3).subarray(1);
  const view = new DataView(new ArrayBuffer(4));
  const writable = new DataView(new ArrayBuffer(2));
  writable.setUint8(1, 9);
  return writable.getUint8(1) + '/' + source.calls + '/' + first[0] + '/' + second[0] + '/' + view.getUint8(1);
}`, ['trace']);
});

test('ordinary array fields support indexed replacement and append', async t => {
  const source = `
class Row {
  cells: number[] = [5, 7];
  change(i: number): void {
    if (Number.isInteger(i) && i >= 0 && i <= this.cells.length) this.cells[i] = (this.cells[i] ?? 0) + 1;
  }
  reset(): number { this.cells = [0]; return 1; }
}
`;
  await compareStrings(t, source + `
export function trace(): string {
  const row = new Row();
  row.change(1);
  row.change(2);
  if (row.cells.length > 0) row.cells[0] = 9;
  return row.cells.join('/');
}`, ['trace']);
  await rejects(t, [
    ['a value that replaces the array', 'export function f(): void { const r = new Row(); r.cells[0] = r.reset(); }',
      /cannot replace the array/u],
  ], source);
  // A write past the end of a field gives it holes, as in Node.js, inside a try block too.
  await compareStrings(t, source + `
export function caught(): string {
  const r = new Row();
  try { r.cells[5] = 1; } catch {}
  return JSON.stringify(r.cells) + ' ' + String(r.cells.length) + ' ' + String(3 in r.cells) + ' ' + String(5 in r.cells);
}`, ['caught']);
});

test('kept bytes share writes through locals, windows, DataViews and borrowed parameters', async t => {
  await compareStrings(t, `
class Keep {
  private chunks: Uint8Array[] = [];
  add(data: Uint8Array): void { this.chunks.push(data); }
  first(): number { return this.chunks[0]?.[0] ?? -1; }
}
function borrow(b: Uint8Array): number {
  const k = new Keep();
  k.add(b);
  return k.first();
}
export function kept(): string {
  const k = new Keep();
  const b = new Uint8Array(2);
  k.add(b);
  b[0] = 1;
  return String(k.first());
}
export function windowed(): string {
  const k = new Keep();
  const b = new Uint8Array([3, 4]);
  k.add(b.subarray(1, 2));
  return String(k.first());
}
export function viewed(): string {
  const k = new Keep();
  const b = new Uint8Array(2);
  const v = new DataView(b.buffer);
  k.add(b);
  v.setUint8(0, 9);
  return String(k.first());
}
export function iterated(): string {
  const k = new Keep();
  const list = [new Uint8Array([5])];
  for (const c of list) k.add(c);
  return String(k.first());
}
export function forwarded(): string {
  const b = new Uint8Array([7]);
  const r = borrow(b);
  b[0] = 2;
  return String(r) + '/' + b[0];
}
`, ['kept', 'windowed', 'viewed', 'iterated', 'forwarded']);
});
