import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function clamped(): string {
  return [sum(new Uint8Array([1, 2, 250])), sum(new Uint8Array(0)),
    sum(new Uint8ClampedArray([1.5, -1, 260]))].join(',');
}

function sum(bytes: Uint8Array | Uint8ClampedArray): string {
  let total = 0;
  for (let i = 0; i < bytes.length; i++) total += bytes[i]!;
  for (const byte of bytes) total += byte;
  return [String(bytes instanceof Uint8Array), String(bytes instanceof Uint8ClampedArray),
    Object.prototype.toString.call(bytes), String(total)].join('/');
}
`;

test('Uint8Array and Uint8ClampedArray keep distinct tags while iterating their bytes', async t => {
  await compareStrings(t, SOURCE, ['clamped']);
});

test('mixed numeric typed arrays preserve element widths, bounds, iteration and narrowing', async t => {
  await compareStrings(t, `/// <reference lib="esnext.float16" />
type Input = Uint16Array | Int8Array | Float32Array | Float16Array | Float64Array;
function observe(v: Input): string {
  let i = 0;
  const a = v[i++];
  const b = v[i++];
  let sum = 0;
  for (const n of v) sum += n;
  return [Object.prototype.toString.call(v), String(v instanceof Float16Array),
    String(v instanceof Float32Array), String(v instanceof Uint16Array),
    String(v.length), String(v.byteLength), String(a), String(b), String(i),
    String(sum), String(v[1.5]), String(v[-1]), String(v[99])].join('/');
}
function choose(n: number): Input {
  if (n === 0) return new Uint16Array([65537, -1]);
  if (n === 1) return new Int8Array([255]);
  if (n === 2) return new Float16Array([1.1, -1]);
  if (n === 3) return new Float32Array([1.1, -1]);
  return new Float64Array([1.1, -1]);
}
export function run(): string {
  return [observe(choose(0)), observe(choose(1)), observe(choose(2)), observe(choose(3)),
    observe(choose(4)), String(choose(0).byteLength)].join('|');
}
`, ['run']);
});

test('typed alternatives can coexist with primitive, array and class union members', async t => {
  await compareStrings(t, `
class Marker { value = 11; }
function label(v: string | Uint16Array | Int32Array | number[]): string {
  if (typeof v === 'string') return 's:' + v;
  if (Array.isArray(v)) return 'a:' + v.join(',');
  if (v instanceof Uint16Array) return 'u:' + v.join(',');
  return 'i:' + v.join(',');
}
function read(v?: Marker | Int16Array | Float32Array): string {
  if (v === undefined) return 'none';
  if (v instanceof Marker) return String(v.value);
  if (v instanceof Float32Array) return 'float:' + v[0];
  return 'int:' + v[0];
}
export function run(): string {
  return [label('ok'), label([2, 3]), label(new Uint16Array([65537])), label(new Int32Array([-2])),
    read(), read(new Marker()), read(new Int16Array([65535])), read(new Float32Array([0.5]))].join('|');
}
`, ['run']);
});

test('typed array union conversions visit the selected source once and preserve numeric values', t => compareStrings(t, `
type Samples = Int8Array | Uint16Array | Float64Array;
class Source {
  calls = 0;
  read(): Samples {
    this.calls++;
    if (this.calls === 1) return new Int8Array([-1, 127]);
    if (this.calls === 2) return new Float64Array([2.5, 3.5]);
    return new Uint16Array([0x1234, 0x7fff]);
  }
}
export function run(): string {
  const s = new Source();
  return [Array.from(s.read()).join(','), Uint8ClampedArray.from(s.read()).join(','),
    new Uint8Array(s.read()).join(','), [...s.read()].join(','), String(s.calls)].join('/');
}
`, ['run']));

test('typed array unions compare by identity, not contents', t => compareStrings(t, `
type A = Int16Array | Float32Array;
const same = (a: A, b: A): boolean => a === b;
export function f(): string {
  const a = new Int16Array([1]), b = new Float32Array([1]);
  return [same(a, a), same(a, new Int16Array([1])), same(a, b), same(b, b), same(a, new Int16Array(a.buffer))].join();
}
`, ['f']));

test('all ten numeric typed array tags can coexist with an ordinary array', t => {
  const kinds = ['Uint8', 'Uint8Clamped', 'Int8', 'Uint16', 'Int16', 'Uint32', 'Int32', 'Float16', 'Float32', 'Float64'];
  const types = kinds.map(kind => kind + 'Array');
  return compareStrings(t, `/// <reference lib="esnext.float16" />
type Table = number[] | ${types.join(' | ')};
function describe(value: Table): string {
  return Object.prototype.toString.call(value) + '/' + value.length + '/' + String(value[0]);
}
export function run(): string {
  return [describe([257.1]), ${types.map(type => 'describe(new ' + type + '([257.1]))').join(', ')}].join('|');
}
`, ['run']);
});
