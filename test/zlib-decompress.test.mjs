// node:zlib decompression (native/src/host/zlib.rs, flate2 on zlib-rs, brotli-decompressor): zlib,
// raw deflate, gzip (several members, header fields, padding), unzip and Brotli streams, and
// corrupted and truncated copies of them, whose errors must be Node.js's, synchronously and through
// the callback forms (whose callbacks must run when Node.js runs them); `crc32`; and compression,
// which still fails closed.
import { test } from 'node:test';
import zlib from 'node:zlib';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

// A deterministic generator, so the cases are the same on every run.
let seed = 2024;
const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;

function text(length) {
  const words = ['alpha', 'beta', 'gamma', 'delta', '\u00e9t\u00e9', '\u{1f600}', '0123456789', ' ', '\n'];
  let out = '';
  while (out.length < length) out += words[Math.floor(next() * words.length)];
  return out;
}

// A gzip member with FEXTRA, FNAME, FCOMMENT and FHCRC set.
function gzipWithFields(data) {
  const header = Buffer.from([0x1f, 0x8b, 8, 0x1e, 0, 0, 0, 0, 0, 3, 4, 0, 0xaa, 0xbb, 0xcc, 0xdd]);
  const fields = Buffer.concat([header, Buffer.from('name.txt\0comment\0', 'latin1')]);
  const crc = zlib.crc32(fields) & 0xffff;
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(zlib.crc32(data), 0);
  trailer.writeUInt32LE(data.length >>> 0, 4);
  return Buffer.concat([fields, Buffer.from([crc & 0xff, crc >> 8]), zlib.deflateRawSync(data), trailer]);
}

// Corrupted copies of the smaller streams: flipped bytes and truncations.
function damaged(valid) {
  const all = [];
  for (const [name, data] of valid.filter(([, data]) => data.length < 4000)) {
    for (let k = 0; k < 6; k++) {
      const copy = Buffer.from(data);
      if (!copy.length) continue;
      const flips = 1 + Math.floor(next() * 3);
      for (let f = 0; f < flips; f++) copy[Math.floor(next() * copy.length)] ^= 1 << Math.floor(next() * 8);
      all.push([name, copy]);
    }
    if (data.length > 2) all.push([name, data.subarray(0, Math.floor(next() * data.length))]);
  }
  return all;
}

function brotliCases() {
  const { BROTLI_PARAM_QUALITY: QUALITY, BROTLI_PARAM_LGWIN: LGWIN, BROTLI_PARAM_LARGE_WINDOW: LARGE } = zlib.constants;
  const inputs = [Buffer.alloc(0), Buffer.from('hello'), Buffer.from(text(3000)), Buffer.alloc(70000, 7), Buffer.from(text(40000))];
  const valid = [];
  for (const input of inputs) {
    for (const quality of [0, 5, 11]) {
      valid.push(['brotliDecompressSync', zlib.brotliCompressSync(input, { params: { [QUALITY]: quality, [LGWIN]: quality ? 22 : 10 } })]);
    }
  }
  const hello = zlib.brotliCompressSync('hello');
  valid.push(['brotliDecompressSync', Buffer.concat([hello, Buffer.from('trailing')])]);
  valid.push(['brotliDecompressSync', Buffer.concat([hello, hello])]);
  // A large window stream, which Node.js's decoder (without the large window option) rejects.
  valid.push(['brotliDecompressSync', zlib.brotliCompressSync(text(500), { params: { [LARGE]: 1, [LGWIN]: 25 } })]);
  valid.push(['brotliDecompressSync', Buffer.from('garbage!!')]);
  valid.push(['brotliDecompressSync', Buffer.from([0x3b])]);
  return [...valid, ...damaged(valid)];
}

function cases() {
  const inputs = [Buffer.alloc(0), Buffer.from('hello'), Buffer.from(text(3000)), Buffer.alloc(70000, 7)];
  const valid = [];
  for (const input of inputs) {
    valid.push(['inflateSync', zlib.deflateSync(input)]);
    valid.push(['inflateSync', zlib.deflateSync(input, { level: 0 })]);
    valid.push(['inflateRawSync', zlib.deflateRawSync(input, { strategy: zlib.constants.Z_FIXED })]);
    valid.push(['gunzipSync', zlib.gzipSync(input)]);
    valid.push(['unzipSync', zlib.gzipSync(input, { level: 1 })]);
    valid.push(['unzipSync', zlib.deflateSync(input, { level: 9 })]);
  }
  const hello = zlib.gzipSync('hello');
  valid.push(['gunzipSync', Buffer.concat([hello, zlib.gzipSync(' world')])]);
  valid.push(['gunzipSync', Buffer.concat([hello, Buffer.from('\0garbage')])]);
  valid.push(['gunzipSync', Buffer.concat([hello, Buffer.from('garbage')])]);
  valid.push(['unzipSync', Buffer.concat([hello, hello])]);
  valid.push(['inflateSync', Buffer.concat([zlib.deflateSync('hello'), Buffer.from('trailing')])]);
  valid.push(['inflateRawSync', Buffer.concat([zlib.deflateRawSync('hello'), Buffer.from('zz')])]);
  valid.push(['gunzipSync', gzipWithFields(Buffer.from(text(500)))]);
  valid.push(['inflateSync', zlib.deflateSync('hello', { dictionary: Buffer.from('hel') })]);
  valid.push(['gunzipSync', zlib.deflateSync('hello')]);
  valid.push(['inflateSync', zlib.gzipSync('hello')]);
  valid.push(['unzipSync', Buffer.from([0x1f])]);
  valid.push(['unzipSync', Buffer.from([0x1f, 0x8b])]);
  return [...valid, ...damaged(valid)];
}

test('node:zlib decompression matches Node.js, errors included', async t => {
  const list = cases();
  const names = JSON.stringify(list.map(([name]) => name));
  const data = JSON.stringify(list.map(([, data]) => data.toString('base64')));
  await matchesNode(t, `
import { crc32, gunzipSync, inflateRawSync, inflateSync, unzipSync } from 'node:zlib';

const NAMES: string[] = ${names};
const DATA: string[] = ${data};

function run(name: string, input: Buffer): Buffer {
  if (name === 'inflateSync') return inflateSync(input);
  if (name === 'inflateRawSync') return inflateRawSync(input);
  if (name === 'gunzipSync') return gunzipSync(input);
  return unzipSync(input);
}

export function decompressions(): string {
  const out: string[] = [];
  for (let i = 0; i < NAMES.length; i++) {
    const input = Buffer.from(DATA[i] ?? '', 'base64');
    try {
      const result = run(NAMES[i] ?? '', input);
      out.push(result.length + ':' + crc32(result));
    } catch (error) {
      out.push(error instanceof Error ? error.name + ': ' + error.message : 'other');
    }
  }
  return out.join('\\n');
}

export function strings(): string {
  const out: string[] = [];
  try { inflateSync('abc'); } catch (error) { out.push(error instanceof Error ? error.message : 'other'); }
  out.push(inflateSync(new Uint8Array(Buffer.from('eJzLSM3JyQcABiwCFQ==', 'base64'))).toString('utf8'));
  return out.join(' | ');
}

export function checksums(): string {
  const out: string[] = [String(crc32('hello')), String(crc32('world', 123)), String(crc32(new Uint8Array([1, 2, 3])))];
  out.push(String(crc32('', 4294967295)));
  out.push(String(crc32('\\u00e9\\ud800')));
  for (const value of [-1, 1.5, 4294967296, NaN]) {
    try { out.push(String(crc32('x', value))); } catch (error) { out.push(error instanceof RangeError ? error.message : 'other'); }
  }
  return out.join(' | ');
}
`);
});

test('node:zlib Brotli decompression matches Node.js, errors included', async t => {
  const list = brotliCases();
  const data = JSON.stringify(list.map(([, data]) => data.toString('base64')));
  await matchesNode(t, `
import { brotliDecompressSync, crc32 } from 'node:zlib';

const DATA: string[] = ${data};

export function decompressions(): string {
  const out: string[] = [];
  for (const text of DATA) {
    try {
      const result = brotliDecompressSync(Buffer.from(text, 'base64'));
      out.push(result.length + ':' + crc32(result));
    } catch (error) {
      out.push(error instanceof Error ? error.name + ': ' + error.message : 'other');
    }
  }
  return out.join('\\n');
}

export function strings(): string {
  const out: string[] = [brotliDecompressSync(new Uint8Array(Buffer.from('CwKAaGVsbG8D', 'base64'))).toString('utf8')];
  try { brotliDecompressSync('abc'); } catch (error) { out.push(error instanceof Error ? error.message : 'other'); }
  return out.join(' | ');
}
`);
});

test('node:zlib callback forms decompress as the synchronous ones, errors included', async t => {
  const list = [...cases().filter((_, index) => index % 2 === 0), ...brotliCases().filter((_, index) => index % 3 === 0)]
    .map(([name, data]) => [name.replace(/Sync$/u, ''), data]);
  const names = JSON.stringify(list.map(([name]) => name));
  const data = JSON.stringify(list.map(([, data]) => data.toString('base64')));
  await matchesNode(t, `
import { brotliDecompress, crc32, gunzip, inflate, inflateRaw, unzip } from 'node:zlib';

const NAMES: string[] = ${names};
const DATA: string[] = ${data};

function show(error: Error | null, result: Buffer | undefined): string {
  if (error) return error.name + ': ' + error.message + (result === undefined ? '' : ' with a result');
  return result === undefined ? 'no result' : result.length + ':' + crc32(result);
}

function run(name: string, input: Buffer): Promise<string> {
  return new Promise<string>(resolve => {
    if (name === 'inflate') inflate(input, (error, result?: Buffer) => resolve(show(error, result)));
    else if (name === 'inflateRaw') inflateRaw(input, (error, result?: Buffer) => resolve(show(error, result)));
    else if (name === 'gunzip') gunzip(input, (error, result?: Buffer) => resolve(show(error, result)));
    else if (name === 'unzip') unzip(input, (error, result?: Buffer) => resolve(show(error, result)));
    else brotliDecompress(input, (error, result?: Buffer) => resolve(show(error, result)));
  });
}

export async function decompressions(): Promise<string> {
  const out: string[] = [];
  for (let i = 0; i < NAMES.length; i++) out.push(await run(NAMES[i] ?? '', Buffer.from(DATA[i] ?? '', 'base64')));
  return out.join('\\n');
}

// A result declared \`Buffer\` is read where the error is known to be null.
export async function guarded(): Promise<string> {
  const out: string[] = [];
  await new Promise<void>(resolve => inflate('not zlib', (error, result) => {
    if (error) {
      out.push(error.message);
      resolve();
      return;
    }
    out.push(result.toString('utf8'));
    resolve();
  }));
  await new Promise<void>(resolve => gunzip(Buffer.from('H4sIAAAAAAAAA8tIzcnJBwCGphA2BQAAAA==', 'base64'), (error, result) => {
    out.push(error === null ? result.toString('utf8') : error.message);
    resolve();
  }));
  await new Promise<void>(resolve => brotliDecompress(Buffer.from('CwKAaGVsbG8D', 'base64'), function (error, result) {
    if (!error) out.push(result.toString('hex'));
    resolve();
  }));
  return out.join(' | ');
}
`);
});

test('node:zlib callbacks run when Node.js runs them', async t => {
  // Only orders Node.js fixes: a callback runs after the synchronous code, the ticks and the
  // microtasks; ticks and microtasks it queues run before any other callback; an immediate set
  // first runs before a callback whose stream takes more than one pass of the thread pool (here
  // all but the damaged stream, which fails in its first pass and races the immediate in Node.js).
  await matchesNode(t, `
import { brotliDecompress, gunzip, inflate } from 'node:zlib';

class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}

export async function order(): Promise<string> {
  // In a promise job, where Node.js runs this whether it is the first export run or not.
  await Promise.resolve();
  const log = new Log();
  const failed = new Log();
  setImmediate(() => log.put('immediate'));
  inflate(Buffer.from('eJzLSM3JyQcABiwCFQ==', 'base64'), (error, result) => {
    if (error) throw error;
    log.put('inflate:' + result.toString('utf8'));
    process.nextTick(() => log.put('tick-in'));
    Promise.resolve().then(() => log.put('micro-in'));
    gunzip(Buffer.from('H4sIAAAAAAAAA8tIzcnJBwCGphA2BQAAAA==', 'base64'), (error, result) => {
      if (error) throw error;
      log.put('nested:' + result.toString('utf8'));
    });
  });
  inflate(Buffer.from('damaged'), error => {
    if (error) failed.put('damaged:' + error.message + ':' + log.text.includes('sync micro tick'));
  });
  brotliDecompress(Buffer.from('CwKAaGVsbG8D', 'base64'), (error, result) => {
    if (error === null) failed.put('brotli:' + result.toString('utf8') + ':' + log.text.includes('immediate'));
  });
  Promise.resolve().then(() => log.put('micro'));
  process.nextTick(() => log.put('tick'));
  log.put('sync');
  await new Promise<void>(resolve => setTimeout(resolve, 100));
  return log.text + '| ' + failed.text;
}
`);
});

test('node:zlib forms that are not supported fail at conversion', async t => {
  await rejects(t, [
    ['deflateSync', "import { deflateSync } from 'node:zlib'; export function f(): number { return deflateSync('x').length; }",
      /deflateSync/u],
    ['namespace import', "import * as zlib from 'node:zlib'; export function f(): number { return zlib.crc32('x'); }",
      /import named functions of node:zlib/u],
    ['brotli compression', "import { brotliCompressSync } from 'node:zlib'; export function f(): number { return brotliCompressSync('x').length; }",
      /brotliCompressSync/u],
    ['inflate with options', "import { inflate } from 'node:zlib'; export function f(): void { inflate('x', {}, () => {}); }",
      /TS2769|TS2554|options/u],
    ['a callback that is not inline', "import { inflate } from 'node:zlib';\nfunction done(error: Error | null, result?: Buffer): void {}\nexport function f(): void { inflate('x', done); }",
      /must be an inline function/u],
    ['an unguarded result', "import { inflate } from 'node:zlib'; export function f(): void { inflate('x', (error, result) => { console.log(result.length); }); }",
      /undefined in Node.js when the error is set/u],
    ['a result read before the test', "import { inflate } from 'node:zlib'; export function f(): void { inflate('x', (error, result) => { const n = result.length; if (error) throw error; console.log(n); }); }",
      /undefined in Node.js when the error is set/u],
    ['brotliDecompressSync with options', "import { brotliDecompressSync } from 'node:zlib'; export function f(): number { return brotliDecompressSync('x', {}).length; }",
      /TS2554|options/u],
  ]);
});
