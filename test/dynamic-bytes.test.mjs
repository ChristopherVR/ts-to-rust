// Typed arrays held by values of no known type (`unknown`, `any`, `Record<string, unknown>`).
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const same = (name, source) => test(name, t => compareStrings(t, source, ['main']));

same('a predicate for a string or bytes, whose value is kept and copied', `
type Payload = string | Uint8Array;
const isPayload = (value: unknown): value is Payload =>
  (typeof value === 'string' || value instanceof Uint8Array) && value.length > 0;
const copy = (value: Payload): Payload => typeof value === 'string' ? value : value.slice();
export function main(): string {
  const record: Record<string, unknown> = { a: 'text', b: new Uint8Array([1, 2]), c: 5, d: '', e: new Uint8Array(0) };
  const store = new Map<string, unknown>();
  const out: string[] = [];
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (!isPayload(value)) { out.push('skip ' + key); continue; }
    const copied = copy(value);
    store.set(key, copied);
    out.push(key + ':' + (typeof copied === 'string' ? copied : copied.join('-')) + (copied === value));
  }
  const b = record.b;
  if (b instanceof Uint8Array) b[0] = 9;
  const held = store.get('b');
  out.push(held instanceof Uint8Array ? held.join('+') : 'none');
  return out.join();
}
`);
same('the bytes keep their identity', `
const isBytes = (value: unknown): value is Uint8Array => value instanceof Uint8Array && value.length > 0;
export function main(): string {
  const record: Record<string, unknown> = { a: 'text', b: new Uint8Array([1, 2]) };
  const store = new Map<string, unknown>();
  const b = record.b;
  if (isBytes(b)) { const c = b.slice(); store.set('b', c); store.set('same', b); b[0] = 9; c[1] = 7; }
  const g = store.get('b'), h = store.get('same');
  return [g instanceof Uint8Array ? g.join('-') : 'no', h instanceof Uint8Array ? h.join('-') : 'no', h === b, typeof g].join();
}
`);
same('properties, conversions, comparison and JSON of typed arrays', `
const show = (v: unknown): string => JSON.stringify(v) + '|' + String(v) + '|' + typeof v + '|' + Array.isArray(v);
const same = (a: unknown, b: string | Uint8Array): boolean => a === b || (a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]));
export function main(): string {
  const r: Record<string, unknown> = { f: new Float32Array([1.5, 2]), u: new Uint8Array([3, 4]), e: new Int16Array(0), d: new Date(5), s: 'x', n: null };
  const out: string[] = [];
  for (const [k, v] of Object.entries(r)) {
    out.push(k + show(v));
    if (v instanceof Float32Array) out.push('float' + v[0]);
    else if (v instanceof Uint8Array) out.push('bytes' + v.byteLength);
    else if (v instanceof Date) out.push('date');
    if (typeof v === 'string' || v instanceof Uint8Array) { const w = v; out.push(typeof w === 'string' ? w : 'U' + w.join('')); }
  }
  const any = r as Record<string, any>;
  out.push(String(any.u[0]), String(any.u.length), String(any.u[9]), String('1' in any.u), String('2' in any.u), String('map' in any.u), Object.keys(any.u).join('/'), String(any.u.zip), String(any.u['01']));
  any.u[1] = 260; any.u[7] = 1; any.f[0] = '2.25';
  out.push(show(r.u), show(r.f), String(any.u == '3,4'), JSON.stringify(r));
  const b = new Uint8Array(new ArrayBuffer(4), 1, 2); const c = b.subarray(1);
  const list: unknown[] = [b, c, new Uint8Array([0, 0])]; b[1] = 5;
  out.push(list.map(show).join(';'), String(list[0] === b), String(list[2] === b), String(same(list[0], b)), String(same(list[1], new Uint8Array([5]))), String(same('a', 'a')), String(same('a', b)));
  out.push(\`\${any.f} \${[1, any.u]}\`, String(Number(any.e)));
  return out.join('\\n');
}
`);
same('payloads synchronised between maps', `
interface MapLike { get: (key: string) => unknown; set: (key: string, value: unknown) => void; delete: (key: string) => void }
type Payload = string | Uint8Array;
const isPayload = (value: unknown): value is Payload => (typeof value === 'string' || value instanceof Uint8Array) && value.length > 0;
const copyOf = (value: Payload): Payload => typeof value === 'string' ? value : value.slice();
const equal = (a: unknown, b: Payload): boolean =>
  a === b || (a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((byte, index) => byte === b[index]));
function sync(fields: Record<string, string>) {
  return {
    write(id: string, record: Record<string, unknown>, owner: MapLike, assets: MapLike): string[] {
      const done: string[] = [];
      for (const field of Object.keys(fields)) {
        const value = record[field];
        if (!isPayload(value)) { done.push('-' + field); continue; }
        const key = id + ':' + field;
        if (!equal(assets.get(key), value)) { assets.set(key, copyOf(value)); done.push('+' + field); }
        owner.set(fields[field]!, key);
      }
      return done;
    },
    read(owner: MapLike, assets: MapLike, target: Record<string, unknown>): void {
      for (const [field, ref] of Object.entries(fields)) {
        const key = owner.get(ref);
        if (typeof key !== 'string') continue;
        const value = assets.get(key);
        if (typeof value === 'string' || value instanceof Uint8Array) target[field] = copyOf(value);
      }
    },
  };
}
export function main(): string {
  const s = sync({ image: '_i', text: '_t', none: '_n' });
  const store = (): MapLike => { const m = new Map<string, unknown>(); return { get: k => m.get(k), set: (k, v) => { m.set(k, v); }, delete: k => { m.delete(k); } }; };
  const owner = store(), assets = store();
  const image = new Uint8Array([1, 2, 3]);
  const record: Record<string, unknown> = { image, text: 'words', none: new Uint8Array(0) };
  const log = [s.write('a', record, owner, assets), s.write('a', record, owner, assets)];
  image[1] = 9;
  log.push(s.write('a', record, owner, assets));
  const target: Record<string, unknown> = {};
  s.read(owner, assets, target);
  image[0] = 7;
  return log.map(l => l.join(' ')).join('|') + JSON.stringify(target) + String(target.image) + (target.image === image);
}
`);
same('typed arrays of every kind told apart', `
export function main(): string {
  const all: unknown[] = [new Uint8Array(1), new Uint8ClampedArray([300]), new Int8Array([200]), new Uint16Array(1), new Int16Array(1),
    new Uint32Array([-1]), new Int32Array(1), new Float32Array([0.1]), new Float64Array([0.1, NaN]), 'x', [1]];
  const kind = (v: unknown): string => v instanceof Uint8Array ? 'u8' : v instanceof Uint8ClampedArray ? 'u8c' + v[0] : v instanceof Int8Array ? 'i8' + v[0]
    : v instanceof Uint16Array ? 'u16' : v instanceof Int16Array ? 'i16' : v instanceof Uint32Array ? 'u32' + v[0] : v instanceof Int32Array ? 'i32'
    : v instanceof Float32Array ? 'f32' + v[0] : v instanceof Float64Array ? 'f64' + v.join() : 'other';
  return all.map(kind).join() + JSON.stringify(all);
}
`);
test('typed arrays a dynamic value cannot be known to hold', t => rejects(t, [
  ['a predicate that tests something else', `
const isBytes = (v: unknown): v is Uint8Array => typeof v === 'object';
export function f(): number { const r: Record<string, unknown> = { a: new Uint8Array(2), b: [1] }; const v = r.b; return isBytes(v) ? v.length : 0; }`,
    /must be a view, got dyn/],
  ['the bytes of a file', `
import { readFileSync } from 'node:fs';
export function f(): string { const r: Record<string, unknown> = { a: 1 }; r.a = readFileSync('x'); return String(r.a); }`,
    /Buffer in Node\.js|unsupported|cannot become/],
]));
