import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('Buffer views copy only their range into typed arrays and decode as UTF-8', async t => {
  await matchesNode(t, `
    export function run(): string {
      const b = Buffer.from('-ok-').slice(1, 3);
      const first = new Uint8Array(b);
      const second = Uint8Array.from(b);
      b[0] = 65;
      return [String(b), new TextDecoder().decode(b), String(first[0] ?? 0), String(second.length)].join('/');
    }
  `);
});

test('Buffer, Uint8Array and array union members narrow independently', async t => {
  await matchesNode(t, `
    type Chunk = string | Buffer | Uint8Array | number[];
    async function read(n: number): Promise<Chunk> {
      if (n === 0) return 'text😀';
      if (n === 1) return Buffer.from('abc');
      if (n === 2) return [3, 4, 5];
      return new Uint8Array([70, 71]);
    }
    function show(value: Chunk): string {
      if (typeof value !== 'object') return value;
      if (Array.isArray(value)) return value.join('-');
      if (Buffer.isBuffer(value)) return value.toString('hex');
      return String(value.length);
    }
    function pair(input: Uint8Array | string[]): string {
      return Array.isArray(input) ? input.join(':') : String(input.length);
    }
    function other(input: Buffer | number[]): string {
      return Buffer.isBuffer(input) ? input.toString('ascii') : input.join(',');
    }
    class ChunkList {
      items: number[] = [4, 5];
    }
    function shared(input: Buffer | Uint8Array | ChunkList): string {
      if (input instanceof ChunkList) return input.items.join('/');
      if (Buffer.isBuffer(input)) return input.toString('hex');
      return String(input.length);
    }
    export async function run(): Promise<string> {
      return [String((await read(0)).length), String((await read(1)).length),
        String((await read(2)).length), String((await read(3)).length),
        show(await read(0)), show(await read(1)), show(await read(2)), show(await read(3)),
        pair(['x','y']), pair(new Uint8Array([1])), other(Buffer.from('abc')), other([9,8]),
        shared(new ChunkList()), shared(Buffer.from('A')), shared(new Uint8Array([1, 2]))].join('/');
    }
  `);
});

test('Buffer unions keep byte views distinct through promises and narrowing', async t => {
  await matchesNode(t, `
    async function read(n: number): Promise<string | Buffer | Uint8Array> {
      if (n === 0) return 'text';
      if (n === 1) return Buffer.from('abc');
      return new Uint8Array([70, 71]);
    }
    function show(value: string | Buffer | Uint8Array): string {
      if (typeof value === 'string') return value;
      if (Buffer.isBuffer(value)) return value.toString('hex');
      return String(value.length);
    }
    export async function run(): Promise<string> {
      return show(await read(0)) + '/' + show(await read(1)) + '/' + show(await read(2));
    }
  `);
});

test('Buffer concatenation, byte lengths and repeated fill patterns match Node', async t => {
  await matchesNode(t, `
    export function run(): string {
      const a = Buffer.alloc(3, 257);
      const b = Buffer.alloc(5, 'abcd', 'hex');
      const c = Buffer.alloc(4, a);
      const parts = [a, b, c];
      const both = Buffer.concat(parts);
      a[0] = 255;
      return [both.toString('hex'), Buffer.concat(parts, 4).toString('hex'),
        Buffer.concat([b], 7).toString('hex'), String(Buffer.concat([], 7).length),
        String(Buffer.byteLength('x🙂')), String(Buffer.byteLength('abc?', 'hex')),
        String(Buffer.byteLength('AA==', 'base64')), String(Buffer.byteLength(b))].join('/');
    }
  `);
});

test('Buffer copies input and shares slice storage while preserving view identities', async t => {
  await matchesNode(t, `
    import { Buffer as B } from 'node:buffer';
    export function run(): string {
      const a = B.from([256, -1, 2.9, 3]);
      const copy = Buffer.from(a);
      const view = a.slice(-3).subarray(0, 2);
      view[0] = 258;
      a[2] = -2;
      a[99] = 1;
      const plain = new Uint8Array([65, 66]);
      const b = Buffer.from(plain);
      plain[0] = 0;
      return [a.toString('hex'), copy.toString('hex'), view.toString('hex'), b.toString(),
        String(view.length), String(a.byteLength), String(view[1] ?? 0), String(a[99] ?? -1),
        String(Buffer.isBuffer(view)), String(B.isBuffer(plain)), String(view === a),
        Buffer.alloc(3.9).toString('hex')].join('/');
    }
  `);
});

test('Buffer encoding and partial decoding match Node on invalid input and Unicode', async t => {
  await matchesNode(t, `
    function convert(value: string, enc: string): string {
      const b = Buffer.from(value, enc);
      return b.toString('hex') + ':' + b.toString(enc) + ':' + b.toString('base64url', 1, 4);
    }
    export function run(): string {
      return [convert('aΩ🙂\\ud800', 'UTF-8'), convert('aΩ🙂', 'ucs-2'), convert('aΩ🙂', 'ascii'),
        convert('aΩ🙂', 'binary'), convert('fafa0xz', 'hex'), convert('!Z g==', 'base64'),
        convert('-_8', 'base64url'), String(Buffer.isEncoding('bogus')),
        Buffer.from([0xef,0xbb,0xbf,0xe1,0x80,0x61]).toString('utf8')].join('/');
    }
  `);
});

test('Buffer allocation and encoding errors are catchable', async t => {
  await matchesNode(t, `
    export function badLength(): string { return Buffer.concat([Buffer.from('')], 1.25).toString(); }
    export function badFill(): string { return Buffer.alloc(1, 'zz', 'hex').toString(); }
    export function badEncoding(): string { return Buffer.from('abc', 'bogus').toString(); }
    function check(n: number, encoding: string): string {
      try { return Buffer.alloc(n).toString(encoding); }
      catch (e) { return e instanceof Error ? e.name + '/' + e.message : 'bad'; }
    }
    export function run(): string {
      return [check(-1,'hex'), check(NaN,'utf8'), check(2,'unknown'), check(0,'unknown')].join('/');
    }
  `);
});
