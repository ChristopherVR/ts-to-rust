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
      const first: Blob = new Blob([new DataView(data.buffer), 'B']);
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

test('Blob methods reject unsupported streams and mutation of reused promise results', t => {
  const space = workspace(t);
  for (const [code, reason] of [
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
