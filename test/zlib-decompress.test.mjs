// node:zlib decompression (native/src/host/zlib.rs, flate2 on zlib-rs): zlib, raw deflate, gzip
// (several members, header fields, padding) and unzip streams, and corrupted and truncated copies
// of them, whose errors must be Node.js's; `crc32`; and compression, which still fails closed.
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
  const all = [...valid];
  // Corrupted copies: flipped bytes and truncations of the smaller streams.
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

test('node:zlib compression still fails at conversion', async t => {
  await rejects(t, [
    ['deflateSync', "import { deflateSync } from 'node:zlib'; export function f(): number { return deflateSync('x').length; }",
      /deflateSync/u],
    ['namespace import', "import * as zlib from 'node:zlib'; export function f(): number { return zlib.crc32('x'); }",
      /import named functions of node:zlib/u],
    ['brotli', "import { brotliDecompressSync } from 'node:zlib'; export function f(): number { return brotliDecompressSync(new Uint8Array(0)).length; }",
      /brotliDecompressSync/u],
  ]);
});
