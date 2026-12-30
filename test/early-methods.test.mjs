// Methods called in a constructor before it has assigned every field, and typed array fields filled
// while the object is made, compared with Node.js.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test("a method that sees no unassigned field runs in the constructor", t => programs(t, {
  ctorthis: `
    class D { private bp: number; private hi: number; private lo = 0; private ct = 0; private a: number;
     constructor(private readonly data: Uint8Array, start: number, private readonly end: number) { this.bp = start; this.hi = start < end ? data[start]! : 255; this.byteIn(); this.hi = this.hi << 7 | this.lo; this.ct -= 7; this.a = 0x8000; }
     private byte(at: number): number { return at < this.end ? this.data[at]! : 0xff; }
     private byteIn(): void { this.bp += 1; this.lo += this.byte(this.bp); this.ct = 8; }
     show(): string { return [this.bp, this.hi, this.lo, this.ct, this.a].join(); } }
    export function run(): string { return new D(new Uint8Array([1, 2, 3]), 0, 3).show(); }
  `,
  ctorthis2: `
    class R { private pos: number; readonly size: number; private seen: string[] = []; name: string; tail: number[];
     constructor(private readonly text: string) { this.pos = 0; const n = this.word(); this.size = this.next + n.length; this.name = n; for (let i = 0; i < 2; i++) this.word(); this.tail = this.seen.map(s => s.length); this.word(); }
     get next(): number { return this.pos; } private skip(): void { while (this.text[this.pos] === ' ') this.pos++; }
     private word(): string { this.skip(); const from = this.pos; while (this.pos < this.text.length && this.text[this.pos] !== ' ') this.pos++; const w = this.text.slice(from, this.pos); this.seen.push(w); return w; }
     show(): string { return JSON.stringify([this.pos, this.size]) + this.name + this.seen.join('/') + this.tail.join(); } }
    class S extends R { extra = 5; constructor(t: string) { super(t + ' end'); this.name += this.extra; } }
    export function run(): string { return new R('ab  cde f ghij').show() + new S('q').show(); }
  `,
}));

test("a typed array field is filled and set during construction", t => programs(t, {
  fieldfill: `
    class B { readonly data: Uint8Array; constructor(readonly w: number, fill = 0) { this.data = new Uint8Array(w); if (fill) this.data.fill(1); } clear(from: number): void { this.data.fill(0, from); } }
    export function run(): string { const b = new B(4, 1); b.clear(2); return b.data.join() + new B(2).data.join(); }
  `,
  fieldfill2: `
    class B { readonly d: Uint8Array; readonly f = new Float64Array(3); n: number; constructor(w: number, src: number[]) { this.d = new Uint8Array(w); this.d.fill(this.d.length + 250, 1, -1); this.f.fill(1.5, 1); this.f.set(this.d.subarray(0, 2), 1); this.d.set(src, this.d.length - src.length); this.n = this.d[1]!; this.d.fill(9, 3, 4); } }
    export function run(): string { const b = new B(5, [7, 300]); b.d.fill(1, 0, 1); let e = ''; try { new B(1, [1, 2]); } catch (x) { e = String(x instanceof RangeError); } return b.d.join() + '|' + b.f.join() + '|' + b.n + e; }
  `,
}));

test('a method that reads an unassigned field is refused', t => rejects(t, [
  ['read by the method', 'class A { a: number; b: number; constructor() { this.a = 1; this.m(); this.b = 2; } m(): void { this.a += this.b; } }\nexport function f(): number { return new A().b; }',
    /before field b is assigned/u],
  ['handed on by a method it calls', 'function keep(a: A): void { a.b++; }\nclass A { a: number; b: number; constructor() { this.a = 1; this.m(); this.b = 2; } m(): void { this.n(); } n(): void { keep(this); } }\nexport function f(): number { return new A().b; }',
    /before field b is assigned/u],
]));
