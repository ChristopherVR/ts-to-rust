import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dependencies, matchesNode, runRust, success, workspace } from './support/host.mjs';

test('global and node:buffer Blob declarations work without the DOM library', async t => {
  const space = workspace(t);
  const config = JSON.parse(space.read('tsconfig.json'));
  config.compilerOptions.lib = ['ES2022'];
  space.write('tsconfig.json', JSON.stringify(config));
  space.write('entry.ts', `
    import { Blob as NodeBlob } from 'node:buffer';
    export async function run(): Promise<string> {
      const data = new Uint8Array([65]);
      const first: Blob = new Blob([new DataView(data.buffer), new Int8Array([66])]);
      const next: NodeBlob = new NodeBlob([first, 'C'], { type: 'Text/Plain' });
      const bytes = await next.bytes();
      const raw = await next.arrayBuffer();
      return [next.type, String(next.size), String(bytes[0]), String(raw.byteLength), await next.slice(1).text()].join('/');
    }
  `);
  success(space.compile());
  const output = success(runRust(space.read('generated.rs'), dependencies(space), ['run'], space.root));
  const blob = new Blob([new Uint8Array([65]), 'B', 'C'], { type: 'Text/Plain' });
  assert.equal(output.trim(), 'run: ' + [blob.type, blob.size, (await blob.bytes())[0],
    (await blob.arrayBuffer()).byteLength, await blob.slice(1).text()].join('/'));
});

test('Blob snapshots a tagged union of raw buffers and byte views', async t => {
  await matchesNode(t, `
    function snapshot(data: ArrayBuffer | Uint8Array<ArrayBuffer>): Blob {
      return new Blob([data, "!"]);
    }
    export async function run(): Promise<string> {
      const first = snapshot(new ArrayBuffer(2));
      const second = snapshot(new Uint8Array([65, 66]));
      return [(await first.bytes()).join(","), await second.text()].join("/");
    }
  `);
});

test('Blob snapshots native-endian typed array bytes including binary16, signed zero and subnormal values', async t => {
  await matchesNode(t, `/// <reference lib="esnext.float16" />
    export async function run(): Promise<string> {
      const ints = new Blob([
        new Int8Array([-128, -1, 127]),
        new Uint16Array([0x1234, 65535]),
        new Int16Array([-32768, -2, 32767]),
        new Uint32Array([0xfedcba98, 0x12345678]),
        new Int32Array([-2147483648, -10, 2147483647])
      ]);
      const floats = new Blob([
        new Float16Array([1.125, -0, 65504, 2 ** -24, -Infinity, NaN]),
        new Float32Array([1.25, -0, 2 ** -149, Infinity, NaN]),
        new Float64Array([-3.125, -0, 5e-324, Infinity, NaN])
      ]);
      return [String(ints.size), (await ints.bytes()).join(','), String(floats.size),
        (await floats.bytes()).join(',')].join('/');
    }
  `);
});

test('Blob snapshots clamped bytes and subarrays after options without retaining live views', async t => {
  await matchesNode(t, `
    function change(a: Uint8ClampedArray<ArrayBuffer>): string {
      a[2] = 7.5;
      return 'BINARY/DATA';
    }
    export async function run(): Promise<string> {
      const data = new Uint8ClampedArray([-10, 1.5, 2.5, 128.5, 300, NaN]);
      const window = data.subarray(1, -1);
      const before = new Blob([data, window]);
      const after = new Blob([window, data.subarray(-5).subarray(1, 3),
        new Uint8ClampedArray([254.5, Infinity, -1]).subarray(0, 2), data.subarray(5, 2)],
        { type: change(data) });
      data.fill(42);
      const parts = [new Uint8ClampedArray([1.5]), new Uint8ClampedArray([3.5, 4.5])];
      const combined = new Blob([...parts, after, new Blob(parts)]);
      return [(await before.bytes()).join(','), (await after.bytes()).join(','), after.type,
        (await combined.bytes()).join(','), String(combined.size), data.join(',')].join('/');
    }
  `);
});

test('Blob captures typed subarray bounds once and reads the visible window after options', async t => {
  await matchesNode(t, `
    class Trace {
      log = '';
      bound(n: number): number { this.log += String(n); return n; }
    }
    function change(data: Int16Array<ArrayBuffer>): string {
      data[2] = -258;
      return 'X/T';
    }
    export async function run(): Promise<string> {
      const trace = new Trace();
      const data = new Int16Array([0, 0x1234, 2, 3, 4]);
      const part = data.subarray(trace.bound(1), trace.bound(-1));
      const first = new Blob([part]);
      data[1] = -100;
      const second = new Blob([part, data.subarray(trace.bound(2), 4).subarray(-1),
        data.subarray(4, 2), new Float32Array([1, 2, 3]).subarray(1, 2)], { type: change(data) });
      data[2] = 0;
      return [trace.log, (await first.bytes()).join(','), (await second.bytes()).join(','), second.type].join('/');
    }
  `);
});

test('Blob snapshots the visible bytes of owned, borrowed and inline DataView parts', async t => {
  await matchesNode(t, `
    function mixed(view: DataView<ArrayBuffer>): Blob {
      return new Blob(['[', view, Buffer.from(']')]);
    }
    function window(bytes: Uint8Array<ArrayBuffer>): Blob {
      return new Blob([new DataView(bytes.buffer, bytes.byteOffset + 1, 2), '!']);
    }
    export async function run(): Promise<string> {
      const bytes = new Uint8Array([33, 65, 66, 67, 68, 63]);
      const first = new DataView(bytes.buffer, 1, 3);
      const a = mixed(new DataView(bytes.buffer, 1, 3));
      const snapshot = new Blob([first]);
      const b = window(bytes.subarray(1, 5));
      const owner = new DataView(new ArrayBuffer(3));
      owner.setUint16(0, 0x5859);
      owner.setUint8(2, 90);
      const c = new Blob([a, owner, new DataView(bytes.buffer, 4)]);
      owner.setUint8(0, 97);
      bytes[2] = 122;
      const d = new Blob([new DataView(new ArrayBuffer(2)), new DataView(bytes.buffer, 4, 0)]);
      return [await a.text(), await snapshot.text(), await b.text(), await c.text(), String(c.size), String(d.size),
        (await d.bytes()).join(',')].join('/');
    }
  `);
});

test('Blob sizes, homogeneous arrays and spreads work in synchronous code', async t => {
  await matchesNode(t, `
    export function run(): string {
      const parts = ['a', 'b', 'é'];
      const first = new Blob(parts);
      const chunks = [first, first.slice(1)];
      const copy = new Blob([...chunks, ...parts], { type: ' Text/HTML ' });
      return [String(copy.size), copy.type, String(first.size), String(new Blob().size),
        String(new Blob(chunks).size)].join('/');
    }
  `);
});

test('DataView bounds are checked before Blob options and bytes are read afterwards', async t => {
  await matchesNode(t, `
    class Trace {
      log = '';
      offset(n: number): number {
        this.log += 'o';
        return n;
      }
    }
    function change(bytes: Uint8Array): string {
      bytes[1] = 90;
      return 'TEXT';
    }
    function invalid(bytes: Uint8Array<ArrayBuffer>): string {
      try {
        return new Blob([new DataView(bytes.buffer, bytes.byteOffset + 1, 20)], { type: change(bytes) }).type;
      } catch (e) { return e instanceof Error ? e.name + '/' + e.message : 'bad'; }
    }
    export async function run(): Promise<string> {
      const trace = new Trace();
      const bytes = new Uint8Array([65, 66, 67, 68]);
      const error = invalid(bytes);
      const before = bytes[1];
      const b = new Blob([new DataView(bytes.buffer, trace.offset(1), 2)], { type: change(bytes) });
      bytes[1] = 89;
      return [error, String(before), trace.log, b.type, await b.text()].join('/');
    }
  `);
});

test('DataView windows still reject backing writes before the final Blob snapshot', t => {
  const space = workspace(t);
  for (const code of [
    'data[0] = 42; return new Blob([view]).size;',
    'const a = new Blob([view]); data[0] = 42; return a.size + new Blob([view]).size;',
    'let n = 0; for (let i = 0; i < 2; i++) { n += new Blob([view]).size; data[0] = i; } return n;',
  ]) {
    space.write('entry.ts', `export function run(): number {
      const data = new Uint8Array([65, 66]);
      const view = new DataView(data.buffer, 0, 1);
      ${code}
    }`);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /a view of a typed array that changes later/u);
  }
});

test('Blob snapshots follow argument evaluation and promise jobs retain chunk order', async t => {
  await matchesNode(t, `
    class Log {
      text = '';
    }
    function change(b: Buffer): string {
      b[0] = 66;
      return 'TeXT';
    }
    export async function run(): Promise<string> {
      const log = new Log();
      const source = Buffer.from('A');
      const b = new Blob([source, 'x'], { type: change(source) });
      source[0] = 67;
      b.bytes().then(bytes => { log.text += 'b' + bytes[0]; });
      b.arrayBuffer().then(data => { log.text += 'a' + data.byteLength; });
      b.text().then(text => { log.text += 't' + text; });
      new Blob().text().then(() => { log.text += 'e'; });
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
        log.text += String(i);
      }
      return log.text;
    }
  `);
});

test('Blobs reject BigInt arrays, unsupported streams and mutation of reused promise results', t => {
  const space = workspace(t);
  for (const [code, reason] of [
    ['const b = new Blob([new BigInt64Array(1)]); await b.text();', /unsupported|BigInt64Array|Blob parts must be/u],
    ["const b = new Blob(['x']); b.stream();", /unsupported|not supported/u],
    ["const b = new Blob(['x']); const p = b.bytes(); const bytes = await p; bytes[0] = 9;", /every await/u],
  ]) {
    space.write('entry.ts', `export async function run(): Promise<void> { ${code} }`);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
  }
});

test('Blob constructors snapshot mixed parts, preserve identity and normalize media types', async t => {
  await matchesNode(t, `
    import { Blob as NodeBlob } from 'node:buffer';
    export async function run(): Promise<string> {
      const bytes = new Uint8Array([32, 65, 66, 33]);
      const data = Buffer.from('CD');
      const inner = new Blob(['x', bytes.subarray(1, 3)], { type: 'TEXT/Plain' });
      const b = new NodeBlob([inner, data, '🙂', new ArrayBuffer(1)], { type: 'ImAgE/pNG' });
      bytes[1] = 122;
      data[0] = 97;
      const copy = await b.bytes();
      copy[0] = 98;
      const array = new Uint8Array(await b.arrayBuffer());
      return [typeof Blob, typeof b.text, b.type, inner.type, String(b.size), String(b === b.slice()),
        String(b instanceof Blob), String(b instanceof NodeBlob), typeof NodeBlob, String(b),
        Object.prototype.toString.call(b), String(copy[0]), array.join(','),
        await b.text(), await b.slice(1, -5, 'TEXT/PLAIN').text()].join('/');
    }
  `);
});

test('Blob options preserve evaluation order with union parts, dynamic endings and catchable errors', async t => {
  await matchesNode(t, `
    function build(part: string | Uint8Array<ArrayBuffer>, endings: 'transparent' | 'native', type?: string): Blob {
      return new Blob([part, 'a\\nb'], { endings, type: type ?? '' });
    }
    function bad(endings: string): string {
      try { return new Blob([], { endings: endings as 'native' }).type; }
      catch (e) { return e instanceof Error ? e.name + '/' + e.message : 'bad'; }
    }
    export async function run(): Promise<string> {
      const a = build('x', 'native', 'X/Y');
      const b = build(new Uint8Array([65, 66]), 'transparent');
      return [a.type, await a.text(), b.type, await b.text(), bad('invalid'), bad('')].join('/');
    }
  `);
});

test('Blob slicing, native line endings and UTF-8 decoding match Node', async t => {
  await matchesNode(t, `
    export async function run(): Promise<string> {
      const blob = new Blob(['\\ufeffa\\nb\\r\\nc\\rd\\ud800'], { endings: 'native', type: 'badé' });
      const empty = new Blob();
      const bad = new Blob([new Uint8Array([239,187,191,65,224,128,128,254])]);
      return [blob.type, String(empty.size), await empty.text(), await blob.text(),
        await bad.text(), await blob.slice(-4).text(), String(blob.slice(3, 1).size),
        blob.slice(0, 1, 'A/B').type, blob.slice().type, String(blob.slice(1, Infinity).size)].join('/');
    }
  `);
});
