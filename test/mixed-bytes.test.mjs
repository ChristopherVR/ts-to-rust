// Values that are one of several kinds of bytes, text or arrays: views of shared memory, Buffers,
// strings, null.
import test from 'node:test';
import { matchesNode } from './support/host.mjs';

// Each program's `run`, all in one crate.
function sameAsNode(t, programs) {
  const names = Object.keys(programs);
  const entry = names.map(name => `import { run as ${name}_ } from './${name}'; export const ${name} = async (): Promise<string> => ${name}_();`).join('\n');
  return matchesNode(t, entry, undefined, Object.fromEntries(names.map(name => [name + '.ts', programs[name]])));
}

test('elements, lengths and tests of a value that is a view, a Buffer or an array', t => sameAsNode(t, {
  elements: `function keep(a: Uint8Array): Uint8Array { a[0] = 1; return a; }
function at(value: Uint8Array | Buffer, index: number): number | undefined { if (Buffer.isBuffer(value)) return value[index]; return value[index]; }
function put(value: Uint8Array | Buffer, index: number, item: number): number { if (Buffer.isBuffer(value)) { value[index] = item; return item; } value[index] = item; return item; }
export function run(): string { const u = keep(new Uint8Array(3)); const b = Buffer.alloc(3); put(u, 1, 7); put(b, 2, 300); put(u, 9, 1); return u.join() + b.join() + at(u, 1) + at(b, 2) + at(b, 5) + at(u, -1); }`,
  wrapped: `class S { items: number[]; constructor(items: number[]) { this.items = items; } }
function keep(a: Uint8Array): Uint8Array { a[0] = 1; return a; }
function at(value: S | Uint8Array | Buffer, index: number): number | undefined { if (Buffer.isBuffer(value)) return value[index]; if (value instanceof Uint8Array) return value[index]; return value.items[index]; }
function copy(from: Uint8Array | Buffer | S, to: Uint8Array): Uint8Array { for (let i = 0; i < 3; i++) { to[i] = at(from, i)!; } return to; }
export function run(): string { const u = keep(new Uint8Array(3)); const b = Buffer.alloc(3); return at(u, 0) + '' + at(b, 2) + at(new S([4, 5]), 1) + copy(new S([4, 5, 6]), u).join() + copy(b, u).join(); }`,
  copied: `function keep(a: Uint8Array): Uint8Array { a[0] = 1; return a; }
function at(value: Uint8Array | Buffer, index: number): number | undefined { if (Buffer.isBuffer(value)) return value[index]; return value[index]; }
function copy(from: Uint8Array | Buffer, to: Uint8Array): Uint8Array { for (let i = 0; i < from.length; i++) { to[i] = at(from, i)!; } return to; }
export function run(): string { const u = keep(new Uint8Array(3)); const b = Buffer.alloc(3);  return copy(u, new Uint8Array(3)).join() + copy(b, u).join(); }`,
  lengths: `function keep(a: Uint8Array): Uint8Array { a[0] = 1; return a; }
function grow(a: number[]): number[] { a.push(1); return a; }
function len(from: Uint8Array | Buffer): number { return from.length; }
function all(from: Uint8Array | number[] | string | undefined): number { return from ? from.length : -1; }
export function run(): string { const u = keep(new Uint8Array(3)); const b = Buffer.alloc(4); const n = [1]; const m = grow(n); m.push(7);  return [len(u), len(b), all(u), all(n), all('ab'), all('')].join(); }`,
  narrowed: `interface P { a: number }
function rest(x: number | P | null | undefined): string { return x === null ? 'null' : x === undefined ? 'undef' : typeof x === 'number' ? 'n' + x : 'p' + x.a; }
function f(x: number | string | P | null | undefined): string { if (typeof x === 'string') return 's' + x; return rest(x); }
function grow(a: Uint8Array): Uint8Array { a[0] = 9; return a; }
function g(x: string | Uint8Array | Buffer | null | undefined): string { if (typeof x === 'string') return 's' + x; return h(x); }
function h(x: Uint8Array | Buffer | null | undefined): string { return x ? Buffer.isBuffer(x) ? 'b' + x.length : 'u' + x.length : x === null ? "N" : "U"; }
export function run(): string { return [f(1), f('q'), f({ a: 3 }), f(null), f(undefined), g('z'), g(grow(new Uint8Array(2))), g(Buffer.alloc(5)), g(null), g(undefined)].join(); }`,
  fields: `class W { left: Uint8Array | Buffer | null = null; word: string | number | undefined;
  size(): number { if (this.left && this.left.length) { return len(this.left); } return -1; }
  text(): string { if (this.word !== undefined) { return show(this.word); } return 'none'; }
  both(): string { return this.word ? show(this.word) + (typeof this.word === 'string' ? this.word.length : this.word + 1) : 'falsy'; } }
function len(a: Uint8Array | Buffer): number { return a.length; }
function show(a: string | number): string { return 'v' + a; }
export function run(): string { const k = new W(); let out = '' + k.size() + k.text() + k.both(); k.left = new Uint8Array(3); k.word = 'ab'; out += k.size() + k.text() + k.both(); k.word = 5; out += k.text() + k.both(); k.word = 0; return out + k.text() + k.both(); }`,
}));

test('views of shared memory held as members of unions', t => sameAsNode(t, {
  withBuffers: `type D = { data: string | Uint8Array | Buffer };
function len(d: D): number { return d.data.length; }
export function run(): string { const u = new Uint8Array(6); const w = u.subarray(2); w[0] = 5; const f = new Uint16Array(u.buffer); return u.join() + f.join() + len({ data: w }) + len({ data: 'ab' }) + len({ data: Buffer.alloc(3) }); }`,
  withNull: `type D = { data: string | Uint8Array | null };
function len(d: D): number { return d.data === null ? -1 : d.data.length; }
export function run(): string { const u = new Uint8Array(6); const w = u.subarray(2); w[0] = 5; const f = new Uint16Array(u.buffer); return u.join() + f.join() + len({ data: w }) + len({ data: 'ab' }) + len({ data: null }); }`,
  listeners: `type D = { data?: ((chunk: { data: string | Uint8Array | Buffer | null | undefined }) => void)[] };
class W { l: D = {}; on(f: (chunk: { data: string | Uint8Array | Buffer | null | undefined }) => void) { this.l.data = [f]; } emit(d: string | Uint8Array | Buffer) { for (const f of this.l.data ?? []) f({ data: d }); } }
export function run(): string { const u = new Uint8Array(6); const w = u.subarray(2); w[0] = 5; const f = new Uint16Array(u.buffer); let out = ''; const k = new W(); k.on(c => { out += c.data ? c.data.length : 'none'; }); k.emit(w); k.emit('abc'); k.emit(Buffer.alloc(7)); return u.join() + f.join() + out; }`,
  kinds: `type V = string | Uint8Array | Buffer | ArrayBuffer | null | undefined;
class Box { constructor(public n: number) {} }
function kind(v: V): string { return v === null ? 'null' : v === undefined ? 'undefined' : typeof v === 'string' ? 'string' : Buffer.isBuffer(v) ? 'buffer' : v instanceof Uint8Array ? 'bytes' + v.length : 'ab' + v.byteLength; }
function tag(v: V): string { return Object.prototype.toString.call(v) + typeof v + (v ? 't' : 'f'); }
function same(a: string | Uint8Array | null, b: Uint8Array): boolean { return a === b; }
function set(v: Uint8Array | string): number { if (typeof v === 'string') return v.length; v[0] = 77; return v[0]! + (v[9] ?? 1000); }
function box(v: Box | Uint8Array | string): number { return v instanceof Box ? v.n : v.length; }
function list(v: number[] | Uint8Array): number { let s = 0; for (let i = 0; i < v.length; i++) s += v[i]!; return s * 2 + (Array.isArray(v) ? 1 : 0); }
export function run(): string {
  const u = new Uint8Array(6); const w = u.subarray(2); w[0] = 5; const f = new Uint16Array(u.buffer);
  const out = [kind(null), kind(undefined), kind('q'), kind(Buffer.alloc(2)), kind(w), kind(u.buffer)];
  out.push(tag(null), tag(undefined), tag(''), tag('q'), tag(Buffer.alloc(2)), tag(w), tag(u.buffer));
  const v: Uint8Array | string = w;
  out.push(String(same(w, w)), String(same(u, w)), String(same(null, w)), String(same('a', w)), String(set(v)), String(set('abc')), String(box(w)), String(box(new Box(9))), String(list(w)), String(list([1, 2])));
  return out.join() + '|' + u.join() + f.join();
}`,
  nullableField: `class W { left: Uint8Array | Buffer | null = null; 
  size(): number { if (this.left && this.left.length) { return this.left.length; } return -1; }
  eat(d: Uint8Array | string): number { if (this.left && this.left.length) { const r = new Uint8Array(d.length + this.left.length); r.set(this.left, 0); this.left = null; return r[0]!; } return 0; } }
export function run(): string { const u = new Uint8Array(6); const w = u.subarray(2); w[0] = 5; const f = new Uint16Array(u.buffer); const k = new W(); let out = '' + k.size(); k.left = w; out += k.size(); out += k.eat(u); k.left = Buffer.from('abc'); out += k.size(); out += k.eat('a'); return out + f.join() + (k.left === null); }`,
}));

test('copies and text of a value that is one of several kinds of bytes', t => sameAsNode(t, {
  copies: `class H { b = new Uint8Array(8); put(s: Uint8Array | Buffer | number[], at: number) { this.b.set(s, at); } }
function fill(t: Uint8Array, s: Uint8Array | Buffer | null): void { if (s) t.set(s, 1); }
export function run(): string { const h = new H(); h.put([1, 2], 0); h.put(Buffer.from([3, 4]), 2); h.put(new Uint8Array([5, 6]), 4); const t = new Uint8Array(5); fill(t, Buffer.from([7, 8])); fill(t, null); t.set(Buffer.from([9]), 4);
  const pick = (n: number): Uint8Array | Buffer | number[] => n === 0 ? new Uint8Array([1]) : n === 1 ? Buffer.from([2]) : [300]; let out = ''; for (const n of [0, 1, 2]) { out += new Uint8Array(pick(n)).join(); out += new Uint16Array(pick(n)).join(); } return h.b.join() + '|' + t.join() + '|' + out; }`,
  text: `class S { constructor(public parts: (string | number[] | Uint8Array | Buffer | null)[], public nums: number[]) {} }
function show(x: string | number[] | Uint8Array | Buffer): string { return \`<\${x}>\` + String(x); }
export function run(): string {
  const nums = [1, 2]; const s = new S(['a', nums, new Uint8Array([3, 4]), Buffer.from('hé'), null], nums); s.nums.push(5);
  const o: string[] = [s.parts.join(''), s.parts.join('-'), [new Uint8Array([1, 2]), new Uint8Array(0)].join('/')];
  for (const p of s.parts) if (p !== null) o.push(show(p));
  return o.join('|');
}`,
  views: `class S { constructor(public parts: (string | Uint8Array | Buffer | null)[]) {} }
export function run(): string {
  const u = new Uint8Array([3, 4]); const v = u.subarray(1); const s = new S(['a', u, v, Buffer.from('hé'), null]); u[1] = 9;
  return s.parts.join('') + s.parts.join('-');
}`,
  concat: `export function run(): string { const u = new Uint8Array([65, 66, 67]); const v = u.subarray(1); v[0] = 90; const l: (Buffer | Uint8Array)[] = [Buffer.from('hé'), u, v]; const w: Uint8Array[] = [v, u.subarray(0, 1)]; u[2] = 88; return Buffer.concat(l).toString() + Buffer.concat(w).toString() + Buffer.concat([v, u]).length; }`,
}));
