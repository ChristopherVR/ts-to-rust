import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dependencies, matchesNode, runRust, success, workspace } from './support/host.mjs';

test('Buffer.isBuffer reads optional and nullable unions once and rejects missing alternatives', async t => {
  await matchesNode(t, `
    import { Buffer } from 'node:buffer';
    type Input = string | Buffer | Uint16Array | null | undefined;
    let calls = 0;
    function value(x: Input): Input { calls++; return x; }
    function check(x: Input): boolean { return Buffer.isBuffer(value(x)); }
    function optional(b?: Buffer): boolean { return Buffer.isBuffer(b); }
    function nullable(b: Buffer | null): boolean { return Buffer.isBuffer(b); }
    export function run(): string {
      const b = Buffer.alloc(0);
      return [check(undefined), check(null), check(''), check(b), check(new Uint16Array(0)),
        optional(), optional(b), nullable(null), nullable(b)].join('/') + ':' + calls;
    }
  `);
});

test('Buffer byte assignments and updates evaluate the receiver and index once before the RHS', async t => {
  await matchesNode(t, `
    import { Buffer as B } from 'node:buffer';
    let trace = '';
    function view(b: B): B { trace += 'v'; return b.slice(1); }
    function index(): number { trace += 'i'; return 0; }
    function change(b: B): number { trace += 'r'; b[1] = 80; return 3; }
    function fail(b: B): number { trace += 'f'; b[1] = 44; throw new Error('stop'); }
    export function run(): string {
      const b = B.from([11, 255, 8]);
      const a = (view(b)[index()]! += change(b));
      const first = b[1]!;
      const c = view(b)[index()]!++;
      const d = --view(b)[index()]!;
      const e = (view(b)[index()] = 511);
      const f = ++b[1]!;
      b[1]!--;
      const g = (b[1]! >>>= 2);
      b[2]! **= 3;
      b[2]! ^= 11;
      const before = b.toString('hex');
      try { view(b)[index()]! *= fail(b); } catch { trace += 'c'; }
      const h = (b[8] = -4);
      const i = b[-1]!++;
      const j = (b[NaN]! += 3);
      const k = (b[1.5]! |= 7);
      return [trace, [a, first, c, d, e, f, g, h, i, j, k].join(','), before, b.toString('hex')].join('/');
    }
  `);
});

test('Buffer logical byte assignments distinguish missing and zero and skip unused operands', async t => {
  await matchesNode(t, `
    let calls = 0;
    function next(): number { return 255 + ++calls; }
    export function run(): string {
      const b = Buffer.from([0, 2]);
      const a = (b[0] ??= next());
      const c = (b[0] &&= next());
      const d = (b[0] ||= next());
      const e = (b[1] ||= next());
      const f = (b[1] &&= next());
      const g = (b[9] ??= next());
      const h = (b[9] &&= next());
      b[9] ||= next();
      return [String(a), String(c), String(d), String(e), String(f), String(g), String(h),
        String(calls), b.toString('hex')].join('/');
    }
  `);
});

test('Buffer.at and join respect slice boundaries and argument side effects', async t => {
  await matchesNode(t, `
    function separator(b: Buffer): string { b[0] = 56; return '🦉'; }
    function joined(b: Buffer, sep?: string): string { return b.join(sep); }
    export function run(): string {
      const b = Buffer.from([0, 1, 2, 255, 0]).slice(1, -1);
      const out: string[] = [];
      for (const i of [0, -1, 1.9, -1.9, -0.5, -3, -4, 3, NaN, Infinity, -Infinity]) {
        out.push(String(b.at(i)));
      }
      const empty = Buffer.alloc(0);
      return [out.join(','), b.join(), b.join(separator(b)), joined(b), joined(b, ''),
        empty.join('x'), String(empty.at(NaN)), Buffer.from([0, 9, 10, 99, 100, 101, 255]).join()].join('/');
    }
  `);
});

test('Buffer byte reordering mutates only the visible view and returns its original identity', async t => {
  await matchesNode(t, `
    function offset(b: Buffer): number { b[0] = 90; return -3; }
    export function run(): string {
      const b = Buffer.from([77, 8, 9, 6, 50, 4, 100, 2, 1, 88]);
      const view = b.subarray(1, -1);
      const out: string[] = [];
      out.push(String(view.reverse() === view), b.toString('hex'));
      out.push(String(view.copyWithin(1, 0, 5) === view), b.toString('hex'));
      view.copyWithin(offset(view), -Infinity, Infinity);
      out.push(b.toString('hex'));
      view.copyWithin(-6, -4, -1);
      view.copyWithin(NaN, 7, 1);
      out.push(b.toString('hex'), String(view.sort() === view), b.toString('hex'));
      out.push(String(view.swap16() === view), b.toString('hex'));
      out.push(String(view.swap32() === view), b.toString('hex'));
      out.push(String(view.swap64() === view), b.toString('hex'));
      out.push(view.sort(undefined).reverse().swap16().toString('hex'));
      return out.join('/');
    }
  `);
});

test('Buffer swaps validate the entire view before changing any bytes', async t => {
  await matchesNode(t, `
    function swap(size: number, width: number): string {
      const b = Buffer.from('abcdefghijk').slice(1, 1 + size);
      try {
        if (width === 2) b.swap16();
        else if (width === 4) b.swap32();
        else b.swap64();
        return b.toString();
      } catch (error) {
        return error instanceof Error ? [error.name, error.message, b.toString()].join('/') : 'unexpected';
      }
    }
    export function run(): string {
      const results: string[] = [];
      for (const size of [0, 1, 2, 4, 6, 8, 9]) {
        for (const width of [2, 4, 8]) results.push(swap(size, width));
      }
      return results.join('|');
    }
  `);
});

test('Buffer.copyBytesFrom snapshots native bytes at typed element boundaries', async t => {
  await matchesNode(t, `/// <reference lib="esnext.float16" />
    import { Buffer as B } from 'node:buffer';
    function bytes(data: Uint8Array): string {
      return B.copyBytesFrom(data.subarray(1, 4), 1).toString('hex');
    }
    export function run(): string {
      const words = new Uint16Array([0x1234, 0xffee, 0x3300, 0x789a]);
      const all = B.copyBytesFrom(words);
      const window = B.copyBytesFrom(words.subarray(1, 4), 1, 8);
      const single = B.copyBytesFrom(words, 1, 1);
      words[1] = 0;
      const b = B.from('abcdef');
      const part = Buffer.copyBytesFrom(b.slice(1, -1), 1, 2);
      b.fill(0);
      return [all.toString('hex'), window.toString('hex'), single.toString('hex'), part.toString(),
        bytes(Uint8Array.of(0, 1, 2, 3, 4)), B.copyBytesFrom(new Uint8ClampedArray([1.5, 256])).toString('hex'),
        B.copyBytesFrom(new Int32Array([0, -3, 1]), 1).toString('hex'),
        B.copyBytesFrom(new Float16Array([-0, 1.125, 2 ** -24])).toString('hex'),
        B.copyBytesFrom(new Float32Array([-0, 1, Infinity]), 0, 2).toString('hex'),
        B.copyBytesFrom(new Float64Array([0, Math.PI]), 1).toString('hex')].join('/');
    }
  `);
});

test('Buffer.copyBytesFrom evaluates bounds before reading elements and matches empty-range validation', async t => {
  await matchesNode(t, `
    let trace = '';
    function bound(words: Int16Array, n: number): number { trace += n; words[1] = n; return n; }
    function check(size: number, offset?: number, length?: number): string {
      try { return String(Buffer.copyBytesFrom(new Uint32Array(size), offset, length).length); }
      catch (e) { return e instanceof Error ? e.name + ':' + e.message : 'bad'; }
    }
    export function run(): string {
      const words = new Int16Array([0, 5, 6, 7]);
      const result = Buffer.copyBytesFrom(words.subarray(bound(words, 1)), bound(words, 0), bound(words, 2));
      return [trace, result.toString('hex'), check(0, -1, -2), check(2, 2, -1), check(3, 0, 0),
        check(3, undefined, 2), check(3, 1, 9), check(3, 1, -1), check(2, -1), check(2, 0.5),
        check(2, NaN), check(2, 0, Infinity), check(2, 2 ** 53), check(2, 1, 2 ** 53)].join('|');
    }
  `);
});

test('Buffer.copyBytesFrom dispatches on a union and captures each argument once', async t => {
  await matchesNode(t, `
    let trace = '';
    type View = Buffer | Uint8Array | Uint16Array | Float32Array;
    function input(value: View): View { trace += 'v'; return value; }
    function bound(n: number): number { trace += n; return n; }
    function copy(value: View): string {
      return Buffer.copyBytesFrom(input(value), bound(1), bound(2)).toString('hex');
    }
    export function run(): string {
      const views = [copy(new Uint16Array([1, 255, 256])), copy(Buffer.from('xyz')),
        copy(new Float32Array([0, 1.5, -0])), copy(new Uint8Array([0, 1, 2]))];
      return trace + '/' + views.join(',');
    }
  `);
});

test('Buffer.copyBytesFrom rejects raw buffers, DataViews and ordinary arrays', t => {
  const space = workspace(t);
  for (const value of ['new ArrayBuffer(5)', 'new DataView(new ArrayBuffer(2))', '[3, 4]']) {
    space.write('entry.ts', `export function run(): number { return Buffer.copyBytesFrom(${value}).length; }`);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /TS2345/u);
  }
});

test('Buffer.copy handles overlap, clips to both views and returns the actual byte count', async t => {
  await matchesNode(t, `
    import { Buffer as B } from 'node:buffer';
    export function run(): string {
      const value = B.from('ABCDEFGHIJ');
      const left = value.slice(1, 7);
      const right = value.subarray(3, 9);
      const a = left.copy(right, 0, 0, 10);
      const one = value.toString();
      const b = right.copy(left, 1, 2);
      const two = value.toString();
      const c = value.copy(value, 2, 0, 8);
      const out = B.alloc(10, 95);
      const d = left.copy(out.slice(2, 6));
      right.copy(out, 7, 3, 22);
      return [one, two, value.toString(), out.toString(), [a,b,c,d,left.copy(out, 20),
        left.copy(out, 0, 4, 3), value.copy(B.alloc(0)), B.alloc(0).copy(value)].join(',')].join('/');
    }
  `);
});

test('Buffer.copy to owned and borrowed Uint8Arrays mutates the caller and respects argument order', async t => {
  await matchesNode(t, `
    let trace = '';
    function view(b: Buffer): Buffer { trace += 'b'; return b.slice(1); }
    function write(target: Uint8Array, source: Buffer): number { return source.copy(target, 1, 2, 7); }
    function mark(b: Buffer, n: number): number { trace += n; b[1] = 49 + n; return n; }
    export function run(): string {
      const b = Buffer.from('ABCDE');
      const bytes = Uint8Array.of(0, 1, 2, 3, 4);
      const n = view(b).copy(bytes, mark(b, 1), mark(b, 0), mark(b, 3));
      const first = bytes.join(',');
      const m = write(bytes, b);
      const plain = new Uint8Array(2);
      b.copy(plain);
      const target = Buffer.from('xyz');
      try { view(b).copy(view(target), mark(b, -1), mark(b, 0), mark(b, 4)); } catch { trace += '!'; }
      return [trace, String(n), first, String(m), bytes.join(','), plain.join(','), target.toString()].join('/');
    }
  `);
});

test('Buffer.copy borrows named and inline Uint8Array windows after evaluating all bounds', async t => {
  await matchesNode(t, `
    let trace = '';
    function index(n: number): number { trace += String(n); return n; }
    function mark(data: Uint8Array): number { data[0] = 97; trace += 'm'; return 1; }
    function nested(bytes: Uint8Array): number {
      return Buffer.from('ABCD').copy(bytes.subarray(index(1), index(-1)).subarray(index(1)), mark(bytes));
    }
    export function run(): string {
      const plain = new Uint8Array(7);
      const n = nested(plain);
      const other = new Uint8Array(5);
      const part = other.subarray(1, 4);
      const m = Buffer.from('1234').copy(part, 0, 1);
      return [trace, String(n), plain.join(','), String(m), other.join(',')].join('/');
    }
  `);
});

test('Buffer.copy rejects unsupported targets instead of silently writing to a temporary copy', t => {
  const space = workspace(t);
  for (const [target, reason] of [
    ['new Uint16Array(2)', /TS2345/u],
    ['holder.items', /Buffer.copy needs a Buffer or a stable writable Uint8Array/u],
  ]) {
    space.write('entry.ts', `export function run(): number {
      const holder = { items: new Uint8Array(2) };
      return Buffer.alloc(3).copy(${target});
    }`);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
  }
});

test('Buffer.copy normalizes fractional and non-finite offsets and checks all bounds before writing', async t => {
  await matchesNode(t, `
    function check(t?: number, s?: number, e?: number): string {
      const source = Buffer.from('abcdefg').slice(1, -1);
      const target = Buffer.alloc(4, 95);
      try { return String(source.copy(target, t, s, e)) + ':' + target.toString(); }
      catch (err) { return (err instanceof Error ? err.name + '/' + err.message : 'bad') + ':' + target.toString(); }
    }
    export function run(): string {
      return [check(), check(2.1, 1.8, 3.4), check(-0.1), check(0, -1.1), check(0, 0, -1),
        check(9,6,-1), check(2,5), check(1,0,10), check(NaN, Infinity), check(Infinity),
        check(0,0,Infinity), check(-Infinity,0,NaN), check(2 ** 53), check(0,2 ** 53),
        check(0,0,2 ** 53), check(-1,9,-1), check(0,0,-0.01)].join('|');
    }
  `);
});

test('Buffer.write counts encoded bytes, honors every overload and writes into the selected view', async t => {
  await matchesNode(t, `
    import { Buffer as B } from 'node:buffer';
    function write(text: string, encoding?: string): string {
      const data = B.alloc(10, 255);
      const view = data.slice(1, -1);
      const n = view.write(text, encoding);
      return String(n) + ':' + data.toString('hex');
    }
    export function run(): string {
      const b = B.alloc(12, 95);
      const counts = [b.write('hi'), b.write('123', 2), b.write('abcd', 5, 'hex'),
        b.write('xyz', 7, 1), b.write('00ff', 8, 3, 'hex'), b.write('!!!', 10, 12, 'ascii')];
      return [counts.join(','), b.toString('hex'), write('hé🙂'), write('a😀', 'ucs-2'),
        write('f09F8C8Dffezz', 'hex'), write('abc', 'hex'), write(' /v8= ', 'base64'),
        write('4pyT', 'base64url'), write('αÀ', 'binary'), write('Àÿ', 'ascii'),
        write('é', ''), write('', 'utf-8')].join('|');
    }
  `);
});

test('Buffer.write truncates UTF-8 at scalar boundaries and UTF-16LE at code units', async t => {
  await matchesNode(t, `
    function clipped(text: string, encoding: string): string {
      let out = '';
      for (let n = 0; n <= 9; n++) {
        const b = Buffer.alloc(10, 95);
        const count = b.write(text, 1, n, encoding);
        out += String(count) + ':' + b.toString('hex') + '/';
      }
      return out;
    }
    export function run(): string {
      const text = 'a🙂éZ';
      return [clipped(text, 'utf8'), clipped(text, 'utf-16le'), clipped('a\\ud800x\\udfff', 'UTF-8'),
        clipped('AAECAwQFBgcICQ==', 'base64'), clipped('0102030405060708090a', 'hex')].join('|');
    }
  `);
});

test('Buffer.write rejects byte arrays and obsolete encoding-before-offset argument order', t => {
  const space = workspace(t);
  for (const args of ['new Uint8Array(1)', "'x', 'utf8', 1", "'x', 1, false"]) {
    space.write('entry.ts', `export function run(): number { return Buffer.alloc(3).write(${args}); }`);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /TS(?:2345|2769)/u);
  }
});

test('Buffer.write evaluates arguments in order and validates offsets before encoding and mutation', async t => {
  await matchesNode(t, `
    let trace = '';
    function view(b: Buffer): Buffer { trace += 'v'; return b.slice(1, 4); }
    function text(): string { trace += 't'; return 'abcd'; }
    function offset(n: number): number { trace += 'o'; return n; }
    function length(): number { trace += 'l'; return 3; }
    function name(b: Buffer): string { trace += 'n'; b[2] = 99; return 'hex'; }
    function attempt(o?: number, n?: number, e?: string): string {
      const b = Buffer.alloc(5, 33);
      try { return String(b.slice(1, 4).write('abcd', o, n, e)) + ':' + b.toString('hex'); }
      catch (err) { return (err instanceof Error ? err.name + '/' + err.message : 'bad') + ':' + b.toString('hex'); }
    }
    export function run(): string {
      const b = Buffer.alloc(5, 33);
      const n = view(b).write(text(), offset(1), length(), name(b));
      const first = b.toString('hex');
      try { view(b).write(text(), offset(-1), length(), name(b)); } catch { trace += '!'; }
      return [trace, String(n), first, b.toString('hex'), attempt(), attempt(undefined, 1, 'bad'),
        attempt(-1), attempt(4), attempt(NaN), attempt(1.5), attempt(0, 4, 'bad'), attempt(1, -1),
        attempt(2, 1.5), attempt(2, 3), attempt(3, 3), attempt(0, 0, 'bad'), attempt(2, undefined, 'hex'),
        attempt(Infinity), attempt(0, 2 ** 53), attempt(2, 2, 'bad')].join('|');
    }
  `);
});

test('Buffer constructors copy Uint8ClampedArray bytes and byteLength measures clamped windows', async t => {
  await matchesNode(t, `
    export function run(): string {
      const input = new Uint8ClampedArray([-1, 1.5, 2.5, 300]);
      const count = Buffer.byteLength(input.subarray(1, -1));
      const copy = Buffer.from(input);
      const part = Buffer.from(input.subarray(2));
      const legacy = new Buffer(input);
      input.fill(7);
      return [String(count), copy.toString('hex'), part.toString('hex'), legacy.toString('hex'), input.join(',')].join('/');
    }
  `);
});

test('Buffer.from copies elements after ignored encodings and converts wider windows one element at a time', async t => {
  await matchesNode(t, `
    let trace = '';
    function first(): number { trace += 's'; return 1; }
    function change(a: Uint16Array): string { trace += 'i'; a[1] = 0x345; return 'bad'; }
    function clamp(a: Uint8ClampedArray): string { trace += 'c'; a[1] = 3.5; return 'bad'; }
    function bytes(a: Uint8Array): string { trace += 'a'; a[0] = 20; return 'utf8'; }
    function buffer(b: Buffer): string { trace += 'b'; b[1] = 65; return 'hex'; }
    export function run(): string {
      const data = new Uint16Array([0, 258, 511, 17]);
      const wide = Buffer.from(data.subarray(first(), 3), change(data));
      const limited = new Uint8ClampedArray([1, 256, 3]);
      const fromClamped = Buffer.from(limited, clamp(limited));
      const a = new Uint8Array([5, 6]);
      const fromBytes = Buffer.from(a, bytes(a));
      const b = Buffer.from('hi');
      const fromBuffer = Buffer.from(b, buffer(b));
      b[1] = 67;
      return [trace, wide.toString('hex'), fromClamped.toString('hex'),
        fromBytes.toString('hex'), fromBuffer.toString(), b.toString()].join('/');
    }
  `);
});

test('Buffer.byteLength counts visible bytes for typed arrays, DataViews and raw buffers', async t => {
  await matchesNode(t, `
    import { Buffer as B } from 'node:buffer';
    let trace = '';
    function encoding(): string { trace += 'e'; return 'hex'; }
    function start(): number { trace += 's'; return 1; }
    function length(view: DataView): number { return B.byteLength(view, encoding()); }
    function lengthOf(value: string | Buffer | Uint8Array): number {
      return B.byteLength(value, encoding());
    }
    export function run(): string {
      const bytes = Uint8Array.of(1, 2, 3, 4, 5);
      const numbers = new Int16Array([1, 2, 3, 4, 5]);
      const counts = [B.byteLength(bytes.subarray(start(), 4), encoding()), Buffer.byteLength(numbers),
        B.byteLength(numbers.subarray(1, 3)), B.byteLength(new Float64Array(4)), B.byteLength(new Uint8ClampedArray(3)),
        B.byteLength(new ArrayBuffer(19)), B.byteLength(new DataView(new ArrayBuffer(10))),
        B.byteLength(new DataView(bytes.buffer, start(), 2), encoding()),
        length(new DataView(bytes.buffer, 3)), B.byteLength(B.alloc(5), encoding()),
        lengthOf('abcd'), lengthOf(B.from('hello')), lengthOf(bytes)];
      return counts.join(',') + '/' + trace;
    }
  `);
});

test('Buffer.byteLength keeps raw backing sizes distinct and checks windows before encoding', async t => {
  await matchesNode(t, `
    let trace = '';
    function encoding(): string { trace += 'e'; return 'bad'; }
    function raw(value: ArrayBuffer | Uint8Array): number { return Buffer.byteLength(value); }
    export function run(): string {
      const backing = new ArrayBuffer(11);
      const view = Buffer.from(backing, 2, 3);
      const bytes = Uint8Array.of(1, 2, 3);
      try { Buffer.byteLength(new DataView(bytes.buffer, 4), encoding()); }
      catch (e) { trace += e instanceof RangeError ? 'range' : 'other'; }
      const lengths = [Buffer.byteLength(backing), Buffer.byteLength(view), raw(new ArrayBuffer(7)),
        raw(bytes), Buffer.byteLength(new DataView(bytes.buffer, 3), encoding())];
      return lengths.join(',') + '/' + trace;
    }
  `);
});

test('Buffer.byteLength rejects ordinary array inputs', t => {
  const space = workspace(t);
  space.write('entry.ts', 'export function run(): number { return Buffer.byteLength([1, 2]); }');
  const result = space.compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /TS2345/u);
});

test('Buffer.fill and Buffer.alloc preserve union patterns and evaluate ignored encodings', async t => {
  await matchesNode(t, `
    function show(size: number, pattern?: string | number | Buffer | Uint8Array): string {
      try { return Buffer.alloc(size, pattern, 'hex').toString('hex'); }
      catch (e) { return e instanceof Error ? e.message : 'bad'; }
    }
    let trace = '';
    function mutate(data: Uint8Array): string { trace += 'm'; data[0] = data[0]! + 1; return 'bad'; }
    export function run(): string {
      const data = Uint8Array.of(3, 4);
      const b = Buffer.alloc(3, data, mutate(data));
      const a = Buffer.alloc(3, undefined, mutate(data));
      a.fill(12, 0, 2, mutate(data));
      return [trace, a.toString('hex'), b.toString('hex'), show(2), show(4, 'abcd'), show(3, -1), show(3, data),
        show(3, Buffer.from('hi')), show(0, 'xx'), show(0, new Uint8Array(0)), show(2, new Uint8Array(0)),
        show(2, Buffer.alloc(0)), Buffer.alloc(3, Uint8Array.of(1, 4).subarray(1)).toString('hex')].join('/');
    }
  `);
});

test('Buffer.fill rejects unsupported patterns', t => {
  const space = workspace(t);
  for (const pattern of ['new Uint16Array(1)', 'false', '[1, 2]']) {
    space.write('entry.ts', `export function run(): number { return Buffer.alloc(1).fill(${pattern}).length; }`);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /TS(?:2345|2769)/u);
  }
});

test('Buffer.fill repeats patterns in a view, returns that view and handles overlapping sources', async t => {
  await matchesNode(t, `
    import { Buffer as B } from 'node:buffer';
    export function run(): string {
      const b = B.from('0123456789');
      const v = b.subarray(1, 9);
      const result = [String(v.fill(b.subarray(0, 3)) === v), b.toString()];
      v.fill(v.subarray(2, 5), 1, 8);
      result.push(b.toString());
      v.fill(-1.2, 0, 2).fill(260, 5, 8);
      result.push(b.toString('hex'));
      v.fill('abcd', 'hex').fill('XY', 5, 'latin1');
      result.push(b.toString('hex'));
      v.fill('α🙂', 1, 4, 'utf8');
      result.push(b.toString('hex'));
      v.fill('ab', 0, 5, 'ucs2').fill('', 2, 4);
      result.push(b.toString('hex'));
      v.fill(new Uint8Array([0, 8, 9, 0]).subarray(1, 3), 2);
      result.push(b.toString('hex'));
      v.fill(NaN, 2, 5).fill(Infinity, 6).fill(125, 10);
      return result.join('/') + '/' + b.toString('hex');
    }
  `);
});

test('Buffer.fill evaluates arguments in order and reads patterns after range arguments', async t => {
  await matchesNode(t, `
    let trace = '';
    function target(b: Buffer): Buffer { trace += 't'; return b; }
    function byte(b: Buffer): Buffer { trace += 'b'; return b.slice(1, 3); }
    function start(b: Buffer): number { trace += 's'; b[1] = 8; return 0; }
    function end(d: Uint8Array): number { trace += 'e'; d[0] = 7; return 4; }
    function pattern(b: Buffer, p: number | string | Uint8Array | Buffer): string {
      return b.fill(p, 1, 4).toString('hex');
    }
    export function run(): string {
      const b = Buffer.from([1,2,3,4,5]);
      const data = new Uint8Array([9, 4]);
      target(b).fill(byte(b), start(b), end(data));
      const one = b.toString('hex');
      data[0] = 1;
      target(b).fill(data, start(b), end(data));
      return [trace, one, b.toString('hex'), pattern(b, data), pattern(b, 258), pattern(b, 'a'),
        pattern(b, b.slice(0, 2))].join('/');
    }
  `);
});

test('Buffer.fill validates encodings, offsets and empty patterns before changing bytes', async t => {
  await matchesNode(t, `
    function check(p: string | number | Buffer | Uint8Array, offset?: number, end?: number, encoding?: string): string {
      const b = Buffer.alloc(4, 55);
      try { return b.fill(p, offset, end, encoding).toString('hex'); }
      catch (e) { return (e instanceof Error ? e.name + '/' + e.message : 'error') + b.toString('hex'); }
    }
    export function run(): string {
      return [check('ab', undefined, 2, 'hex'), check(1, undefined, 2), check('x', 0, 2, 'hex'),
        check('x', 2, 1, 'hex'), check('a', -1, 2, 'bad'), check('', 3, 0, 'bad'), check(1, 2, 3, 'bad'),
        check(1, -1), check(1, NaN), check(1, Infinity), check(1, 2 ** 53), check('ab', 2 ** 32),
        check(1, 2, 1.5), check(1, 6, 5), check(1, 1, -1), check('a', 3, 1),
        check(Buffer.alloc(0)), check(new Uint8Array(0)), check(Buffer.alloc(0), 4),
        check('aGk=', 1, 4, 'base64'), check('f', 0, 0, 'hex')].join('|');
    }
  `);
});

test('Buffer.compare and equals compare unsigned bytes across views and plain Uint8Arrays', async t => {
  await matchesNode(t, `
    import { Buffer as B } from 'node:buffer';
    export function run(): string {
      const all = B.from([99, 255, 1, 255, 1, 2]);
      const left = all.subarray(1, 3);
      const right = all.subarray(3);
      const same = new Uint8Array([0, 255, 1, 0]).subarray(1, 3);
      const short = new Uint8Array([255]);
      const empty = B.alloc(0);
      return [String(left.equals(same)), String(left.equals(right)), String(left.equals(left)),
        String(left.equals(right.slice(0, 2))), String(left === right), String(left.compare(left)),
        [B.compare(short, left), Buffer.compare(same, left), B.compare(right, same), B.compare(left, short),
          B.compare(left, B.from([1])), B.compare(short, same), empty.compare(left), left.compare(empty),
          empty.compare(empty), left.compare(right, 0, 2), right.compare(left, 0, 2, 0, 2),
          all.compare(all, 3, 5, 1, 3), left.compare(right, 5), left.compare(right, 2, 1, 10, 1)].join(',')].join('/');
    }
  `);
});

test('Buffer.compare reads Uint8Array and union inputs after later arguments run', async t => {
  await matchesNode(t, `
    function update(data: Uint8Array): Buffer {
      data[0] = 9;
      return Buffer.from([9, 8]);
    }
    function start(data: Uint8Array): number { data[0] = 7; return 0; }
    function check(value: Buffer | Uint8Array, reference: Buffer): string {
      return String(Buffer.compare(value, reference)) + String(reference.equals(value));
    }
    export function run(): string {
      const data = new Uint8Array([1, 8]);
      const b = Buffer.from([7, 8]);
      const first = Buffer.compare(data, update(data));
      const second = b.compare(data, start(data), undefined, undefined, 2);
      return [String(first), String(second), check(data, b), check(b, b), check(Buffer.from([7]), b)].join('/');
    }
  `);
});

test('Buffer.compare rejects arrays and non-byte typed arrays', t => {
  const space = workspace(t);
  for (const code of ['Buffer.compare([1], Buffer.alloc(1))', 'Buffer.alloc(2).compare(new Uint16Array(2))',
    'Number(Buffer.alloc(1).equals(new ArrayBuffer(1)))']) {
    space.write('entry.ts', `export function run(): number { return ${code}; }`);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /TS2345/u);
  }
});

test('Buffer.compare validates ranges after arguments run and reports Node errors', async t => {
  await matchesNode(t, `
    function check(a: number, b?: number, c?: number, d?: number): string {
      const x = Buffer.from([5, 6, 7]);
      const y = Buffer.from([8, 9]);
      try { return String(x.compare(y, a, b, c, d)); }
      catch (error) { return error instanceof Error ? error.name + '/' + error.message : 'bad'; }
    }
    let trace = '';
    function mark(b: Buffer, n: number): number { trace += n; b[0] = 10; return n; }
    export function run(): string {
      const x = Buffer.from([1, 2]);
      const y = Buffer.from([3, 4]);
      const cmp = x.compare(y, mark(x, 0), mark(y, 2), mark(x, 0), mark(y, 2));
      try { x.compare(y, mark(y, -1), mark(y, 5)); } catch { trace += '!'; }
      return [trace, String(cmp), check(0), check(-1), check(1, 3), check(1, -1),
        check(0, 2, -2), check(0, 2, 0, 4), check(0, 2, 3), check(1.5), check(Infinity),
        check(NaN), check(2 ** 53), check(2 ** 32), check(0, undefined, 0, 1.5)].join('|');
    }
  `);
});

test('legacy Buffer calls and constructors copy bytes and validate numeric sizes', async t => {
  await matchesNode(t, `
    import { Buffer as B } from 'node:buffer';
    function size(n: number): string {
      try { return new B(n).toString('hex'); }
      catch (e) { return e instanceof Error ? e.name + '/' + e.message : 'bad'; }
    }
    export function run(): string {
      const a = new B('4142', 'hex');
      const b = B(a);
      a[0] = 67;
      const c = new B(new Uint16Array([258, 513]));
      return [a.toString(), b.toString(), c.toString('hex'), B([255, 256]).toString('hex'),
        size(-1), size(NaN), size(3.8), B(2).toString('hex')].join('/');
    }
  `);
});

test('Buffer wrapping shares ArrayBuffer bytes across offsets, slices and constructors', async t => {
  await matchesNode(t, `
    export function run(): string {
      const data = new ArrayBuffer(6);
      const first = Buffer.from(data, 1, 3);
      const second = new Buffer(data, 2, 4);
      const whole = Buffer(data);
      const window = Buffer.from(first.buffer, first.byteOffset, first.byteLength);
      first[1] = 255;
      const copy = Buffer.from(second);
      second.writeUInt16BE(258, 0);
      window[0] = 4;
      return [first.toString('hex'), second.toString('hex'), whole.toString('hex'),
        copy.toString('hex'), String(whole === Buffer.from(data)), String(data.byteLength),
        String(window === first), window.toString('hex')].join('/');
    }
  `);
});

test('Buffer wrapping rejects mixed consumers and unbounded pooled backing stores', t => {
  const space = workspace(t);
  for (const [code, reason] of [
    ['const data = new ArrayBuffer(4); const view = new Uint8Array(data); return Buffer.from(data).length + view.length;',
      /cannot be shared with other kinds of views/u],
    ["const data = Buffer.from('abc'); return Buffer.from(data.buffer).length;", /byteOffset and byteLength/u],
    ["const a = Buffer.from('abc'); const b = Buffer.alloc(2); return Buffer.from(a.buffer, b.byteOffset, a.length).length;",
      /byteOffset and byteLength/u],
  ]) {
    space.write('entry.ts', `export function run(): number { ${code} }`);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
  }
});

test('Buffer wrapping checks raw offsets and lengths and exposes catchable range errors', async t => {
  await matchesNode(t, `
    function check(o: number, n?: number): string {
      try { return String(Buffer.from(new ArrayBuffer(4), o, n).length); }
      catch (e) { return e instanceof Error ? e.name + '/' + e.message : 'bad'; }
    }
    export function run(): string {
      return [check(1.9), check(1.9, 2.2), check(1.9, 1.8), check(-0.5, 2), check(-1), check(5),
        check(-0.9999999999999999, 5), check(3, 2), check(1, -2), check(1, NaN), check(NaN),
        check(0, Infinity), check(4)].join('/');
    }
  `);
});

test('Buffer numeric methods and aliases preserve endianness, view offsets and adjacent bytes', async t => {
  const calls = [];
  const check = (name, value, width) => {
    const args = width ? '1, ' + width : '1';
    const reverse = name.endsWith('LE') ? name.slice(0, -2) + 'BE' : name;
    calls.push(`out.push(String(b.write${name}(${value}, ${args})), String(b.read${name}(${args})),
      String(b.read${reverse}(${args})), data.toString('hex'));`);
  };
  for (const type of ['Int', 'UInt', 'Uint']) {
    const value = type === 'Int' ? -57 : 201;
    check(type + '8', value);
    for (const endian of ['LE', 'BE']) {
      for (const bits of [16, 32]) check(type + bits + endian, value * 201);
      for (let width = 1; width <= 6; width++) check(type + endian, value * 256 ** (width - 1) + 0.5, width);
      check('Big' + type + '64' + endian, type === 'Int' ? '-9223372036854775808n' : '18446744073709551615n');
    }
  }
  for (const type of ['Float', 'Double']) {
    for (const endian of ['LE', 'BE']) {
      for (const value of ['-12.75', '-0', 'NaN', 'Infinity', '-Infinity', '1e-40']) check(type + endian, value);
    }
  }
  await matchesNode(t, `
    export function run(): string {
      const data = Buffer.alloc(12, 170);
      const b = data.subarray(1, -1);
      const out: string[] = [data.toString('hex')];
      ${calls.join('\n')}
      b.writeUInt16LE(513);
      b.writeInt8(-1, 2);
      out.push(String(b.readUInt16BE()), String(b.readInt8(2)), data.toString('hex'));
      return out.join('/');
    }
  `);
});

test('Buffer numeric reads may be discarded while preserving errors', async t => {
  await matchesNode(t, `
    function validate(b: Buffer, offset?: number): void { b.readBigInt64LE(offset); }
    export function run(): string {
      const b = Buffer.alloc(8);
      validate(b);
      try { validate(b, 1); return 'unexpected'; }
      catch (e) { return e instanceof Error ? e.message : 'bad'; }
    }
  `);
});

test('Buffer numeric range errors leave views unchanged and match Node', async t => {
  await matchesNode(t, `
    function check(b: Buffer, which: number, n: number): string {
      try {
        if (which === 0) return String(b.readInt32LE(n));
        if (which === 1) return String(b.writeUInt16BE(5, n));
        if (which === 2) return String(b.readUIntBE(0, n));
        if (which === 3) return String(b.writeIntLE(-1, 0, n));
        if (which === 4) return String(b.writeUInt8(n));
        if (which === 5) return String(b.writeIntBE(n, 0, 5));
        if (which === 6) return String(b.writeUintLE(n, 0, 6));
        if (which === 7) return String(b.readDoubleBE(n));
        if (which === 8) return String(b.writeBigInt64BE(9223372036854775808n));
        if (which === 9) return String(b.writeBigUint64LE(-1n));
        return String(b.readBigUInt64LE(n));
      } catch (e) { return e instanceof Error ? e.name + '/' + e.message : 'bad'; }
    }
    export function run(): string {
      const root = Buffer.alloc(12, 255);
      const b = root.slice(3, 9);
      const out: string[] = [];
      for (let which = 0; which <= 10; which++) {
        for (const n of [-Infinity, -1, -0.9, -0, 0, 1.5, 3, 6, 7, 256, 2 ** 48, Infinity, NaN]) {
          out.push(check(b, which, n), root.toString('hex'));
        }
      }
      return out.join('/');
    }
  `);
});

test('Buffer searches encode unpaired surrogates like Buffer.from', t => {
  // Use Node's byte search as the oracle. Direct string search for an
  // unpaired surrogate can abort the Node process on some releases.
  const space = workspace(t);
  const calls = [], expected = [];
  for (const needle of ['\ud800', '\udfff', 'a\ud800b', '\udfff😀']) {
    for (const encoding of ['utf8', 'utf16le', 'latin1', 'ascii']) {
      const bytes = Buffer.from(needle, encoding);
      const input = Buffer.concat([Buffer.alloc(2, 33), bytes, Buffer.alloc(2, 33), bytes]);
      calls.push(`find('${input.toString('hex')}', ${JSON.stringify(needle)}, '${encoding}')`);
      expected.push([input.indexOf(bytes), input.lastIndexOf(bytes)].join(','));
    }
  }
  space.write('entry.ts', `
    function find(hex: string, needle: string, encoding: string): string {
      const input = Buffer.from(hex, 'hex');
      return [input.indexOf(needle, encoding), input.lastIndexOf(needle, encoding)].join(',');
    }
    export function run(): string { return [${calls.join(',')}].join('/'); }
  `);
  success(space.compile());
  const output = success(runRust(space.read('generated.rs'), dependencies(space), ['run'], space.root));
  assert.equal(output.trim(), 'run: ' + expected.join('/'));
});

test('Buffer searches dispatch union needles and optional offsets in evaluation order', async t => {
  await matchesNode(t, `
    type Needle = string | number | Buffer | Uint8Array;
    function find(b: Buffer, needle: Needle, offset?: number | string): string {
      return [b.indexOf(needle, offset), b.lastIndexOf(needle, offset),
        b.lastIndexOf(needle, offset, 'hex')].join(',') + String(b.includes(needle, offset));
    }
    function fallback(b: Buffer, name?: string): number { return b.indexOf('62', name, 'hex'); }
    function binary(b: Buffer, pattern: Uint8Array, offset: string | number): number {
      return b.lastIndexOf(pattern, offset);
    }
    class Trace {
      log = '';
      b = Buffer.from('abcdabc');
      receiver(): Buffer { this.log += 'r'; return this.b; }
      needle(): Needle { this.log += 'n'; return this.b.slice(0, 2); }
      offset(): number | string { this.log += 'o'; this.b[0] = 120; return 1; }
      encoding(): string { this.log += 'e'; return 'utf8'; }
    }
    export function run(): string {
      const b = Buffer.from('abab');
      const trace = new Trace();
      return [find(b, 'ab'), find(b, '6162', 'hex'), find(b, 97, 1),
        find(b, b.slice(0, 1), -2), find(b, new Uint8Array([98, 97])),
        String(trace.receiver().indexOf(trace.needle(), trace.offset(), trace.encoding())),
        String(trace.receiver().indexOf('62', 'hex', trace.encoding())), trace.log,
        String(fallback(b)), String(fallback(b, 'utf8')),
        String(binary(b, new Uint8Array([98]), 'utf8'))].join('/');
    }
  `);
});

test('Buffer searches use byte offsets, overlapping matches and shared views', async t => {
  await matchesNode(t, `
    function find(b: Buffer, offset?: number): string {
      const pattern = b.subarray(0, 3);
      const bytes = new Uint8Array([98, 97]);
      return [b.indexOf(pattern, offset), b.lastIndexOf(pattern, offset),
        b.indexOf(bytes, offset), b.lastIndexOf(bytes, offset),
        b.indexOf('aba', offset), b.lastIndexOf('aba', offset),
        b.indexOf(353.5, offset), b.lastIndexOf(-159, offset),
        b.indexOf('', offset), b.lastIndexOf('', offset),
        b.indexOf('missing', offset), b.lastIndexOf('missing', offset)].join(',');
    }
    export function run(): string {
      const b = Buffer.from('xababax').slice(1, -1);
      const out = [find(b), find(Buffer.alloc(0))];
      for (const offset of [-Infinity, -20, -5, -4, -2.9, -0.5, 0, 1, 2, 3, 4, 5, 6, Infinity, NaN]) {
        out.push(find(b, offset));
      }
      const signature = Buffer.from('PK\\x05\\x06');
      const zip = Buffer.concat([signature, b, signature]);
      out.push(String(zip.lastIndexOf(signature)), String(zip.includes(signature, 5)),
        String(b.includes(120)), String(b.includes('aba', 3)), String(b.includes('')));
      return out.join('/');
    }
  `);
});

test('Buffer search encodings, UTF-16 alignment and errors match Node', async t => {
  await matchesNode(t, `
    function encoded(b: Buffer, needle: string, encoding: string): string {
      try {
        return [b.indexOf(needle, encoding), b.lastIndexOf(needle, undefined, encoding),
          b.indexOf(needle, 1, encoding), b.lastIndexOf(needle, -1, encoding)].join(',');
      } catch (e) { return e instanceof Error ? e.name + '/' + e.message : 'bad'; }
    }
    export function run(): string {
      const b = Buffer.from('😀ab😀ab');
      const out = [encoded(b, '😀', 'utf8'), encoded(b, '6162', 'hex'), encoded(b, 'zz', 'hex'),
        encoded(b, 'YWI=', 'base64'), encoded(b, 'YWI', 'base64url'), encoded(b, 'ð', 'binary'),
        encoded(b, 'ð', 'ascii'), encoded(b, '', 'bad'), encoded(b, 'x', ''),
        String(b.indexOf(240, 'bad')), String(b.includes('6162', 'hex'))];
      const wide = Buffer.from('abab', 'utf16le');
      for (const view of [wide, wide.slice(0, -1)]) {
        for (const offset of [-9, -2, -1, 0, 1, 2, 3, 5, 7, 9]) {
          out.push([view.indexOf('a', offset, 'ucs2'), view.lastIndexOf('a', offset, 'ucs-2'),
            view.indexOf('', offset, 'utf16le'), view.lastIndexOf('', offset, 'utf-16le'),
            view.indexOf(Buffer.from('xx'), offset, 'ucs2'),
            view.lastIndexOf(Buffer.from('a'), offset, 'ucs2')].join(','));
        }
      }
      return out.join('/');
    }
  `);
});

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

test('Buffer.concat copies mixed lists, spreads and byte windows with optional lengths', async t => {
  await matchesNode(t, `
    type Chunk = Buffer | Uint8Array;
    function merge(parts: readonly Chunk[], length?: number): string {
      try { return Buffer.concat(parts, length).toString('hex'); }
      catch (e) { return e instanceof Error ? e.name + '/' + e.message : 'bad'; }
    }
    function bytes(parts: Uint8Array[]): string { return Buffer.concat(parts).toString('hex'); }
    export function run(): string {
      const plain = new Uint8Array([0, 1, 2, 3]);
      const b = Buffer.from('xabcx');
      const parts: Chunk[] = [b.slice(1, -1), plain.subarray(1, 3), Buffer.alloc(0)];
      const mixed = [Buffer.from('A'), new Uint8Array([66])];
      const copy = Buffer.concat([b.subarray(2, 3), ...parts, ...mixed, plain.subarray(2)]);
      b[1] = 90;
      return [copy.toString('hex'), merge(parts), merge(parts, 0), merge(parts, 4),
        merge(parts, 9), merge(parts, -1), merge(parts, 1.25), merge([], -2),
        Buffer.concat(mixed, undefined).toString(), bytes([plain.subarray(2), new Uint8Array(0)])].join('/');
    }
  `);
});

test('Buffer.concat evaluates each item and the length before copying bytes', async t => {
  await matchesNode(t, `
    class Trace {
      log = '';
      data = Buffer.from('abc');
      first(): Buffer { this.log += 'a'; return this.data.slice(0, 2); }
      next(): Uint8Array { this.log += 'b'; this.data[0] = 88; return new Uint8Array([67]); }
      size(): number { this.log += 'c'; this.data[1] = 89; return 5; }
    }
    export function run(): string {
      const t = new Trace();
      const result = Buffer.concat([t.first(), t.next(), t.data], t.size());
      t.data[0] = 1;
      const direct = [Buffer.from('A'), Buffer.from('B')];
      const spread = [Buffer.from('A'), Buffer.from('B')];
      return [result.toString(), t.log,
        Buffer.concat(direct, direct.pop()!.length + 1).toString('hex'),
        Buffer.concat([...spread], spread.pop()!.length + 1).toString('hex'),
        Buffer.concat([new Uint8Array([1, 2]).subarray(1)]).toString('hex')].join('/');
    }
  `);
});

test('Buffer.concat sees writes through an earlier Uint8Array and preserves copy independence', async t => {
  await matchesNode(t, `
    function change(bytes: Uint8Array): number {
      bytes[0] = 67;
      return 4;
    }
    export function run(): string {
      const bytes = Uint8Array.of(65, 66);
      const parts = [bytes, Buffer.from('!')];
      bytes[1] = 88;
      const copy = Buffer.concat(parts, change(bytes));
      bytes[0] = 65;
      const spread = Buffer.concat([...parts], change(bytes));
      const repeated = Buffer.concat([bytes, bytes], change(bytes));
      bytes[0] = 90;
      return [copy.toString('hex'), spread.toString('hex'), repeated.toString('hex'), Buffer.concat(parts).toString('hex')].join('/');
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
