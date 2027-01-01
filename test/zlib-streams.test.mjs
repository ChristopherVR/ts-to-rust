// node:zlib's stream classes (createGzip and the others) and node:stream's pipeline of them, which
// src/node-streams.mjs rewrites onto src/node-streams-runtime.ts, a port of the parts of Node.js's
// streams (lib/internal/streams) and of zlib.js's ZlibBase that these streams use. The events,
// the callbacks and their order must be Node.js's, with each pass of the handle completing when
// Node.js's thread pool completes it. What is not ported fails at conversion.
import { test } from 'node:test';
import zlib from 'node:zlib';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

const lit = b => `new Uint8Array([${[...b].join(',')}])`;

test('zlib streams write, end, emit their events and pipe as in Node.js', async t => {
  const text = Array.from({ length: 4000 }, (_, i) => `line ${i} ${'x'.repeat(i % 23)}\n`).join('');
  const big = Buffer.alloc(150000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 7 + (i >> 5) + (i * i >> 11)) & 255;
  const gz = zlib.gzipSync(big), df = zlib.deflateSync(text), raw = zlib.deflateRawSync(text), br = zlib.brotliCompressSync(big);
  const corrupt = Buffer.from(gz); corrupt[200] ^= 0xff;
  await matchesNode(t, `import { createGzip, createGunzip, createDeflate, createInflate, createDeflateRaw, createInflateRaw, createUnzip, createBrotliCompress, createBrotliDecompress, constants } from 'node:zlib';
import type { Gzip } from 'node:zlib';
class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
function settle(): Promise<void> { return new Promise<void>((resolve) => { setTimeout(() => resolve(), 400); }); }
class Chunks { items: Buffer[] = []; push(b: Buffer): void { this.items.push(b); } all(): Buffer { const items = this.items.slice(); return Buffer.concat(items); } }
function sum(chunks: Chunks): string {
  return String(chunks.all().length);
}
function watch(name: string, s: Gzip, log: Log, chunks: Chunks): void {
  s.on('data', (chunk: Buffer) => { log.put(name + ' data ' + chunk.length); chunks.push(chunk); });
  s.on('end', () => log.put(name + ' end'));
  // (In a chain of pipes, whether 'finish' or the last 'data' comes first is up to Node.js's threads.)
  if (!name.startsWith('pipe')) s.on('finish', () => log.put(name + ' finish'));
  s.on('close', () => log.put(name + ' close'));
  s.on('drain', () => log.put(name + ' drain ' + String(s.writableLength)));
  s.on('error', (err: Error) => log.put(name + ' error ' + err.message + ' ' + String((err as { code?: unknown }).code)));
}
export async function gzipText(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const s = createGzip({ level: 9 });
  watch('gz', s, log, chunks);
  // (No immediates here: whether Node.js's thread pool finishes a pass before the loop's check
  // phase depends on the machine's load.)
  log.put('w1 ' + s.write('hello ', (err) => log.put('cb1 ' + (err === null || err === undefined ? 'none' : err.message))));
  log.put('w2 ' + s.write(Buffer.from('world')));
  s.end(() => log.put('end cb'));
  process.nextTick(() => log.put('tick'));
  await settle();
  log.put(chunks.all().toString('base64'));
  return log.text();
}
export async function inflateBig(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const s = createGunzip();
  watch('gunzip', s, log, chunks);
  const data = ${lit(gz)};
  for (let i = 0; i < data.length; i += 20000) log.put('w ' + s.write(data.slice(i, Math.min(data.length, i + 20000))));
  s.end();
  await settle();
  log.put('total ' + sum(chunks) + ' ' + String(s.bytesWritten));
  return log.text();
}
export async function corruptGunzip(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const s = createGunzip();
  watch('gunzip', s, log, chunks);
  s.end(${lit(corrupt)});
  await settle();
  log.put('total ' + sum(chunks) + ' destroyed ' + String(s.destroyed));
  return log.text();
}
export async function truncated(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const s = createInflate();
  watch('inflate', s, log, chunks);
  s.write(${lit(df.subarray(0, 500))});
  s.end();
  await settle();
  return log.text();
}
export async function piped(): Promise<string> {
  await settle();
  const log = new Log();
  const a = new Chunks();
  const b = new Chunks();
  const c = new Chunks();
  const d = createDeflateRaw();
  const i = createInflateRaw();
  const u = createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
  const v = createBrotliDecompress();
  watch('pipe d', d, log, a);
  watch('pipe u', u, log, b);
  watch('pipe v', v, log, c);
  i.on('end', () => log.put('i end'));
  d.pipe(i).pipe(u).pipe(v);
  d.end(${lit(Buffer.from(text.slice(0, 60000)))});
  await settle();
  log.put(sum(a) + ' ' + sum(b) + ' ' + sum(c));
  return log.text();
}
export async function unzipBoth(): Promise<string> {
  await settle();
  const log = new Log();
  for (const data of [${lit(zlib.gzipSync('gzip data'))}, ${lit(zlib.deflateSync('zlib data'))}]) {
    const s = createUnzip();
    const chunks = new Chunks();
    s.on('data', (chunk: Buffer) => chunks.push(chunk));
    s.on('end', () => log.put(chunks.all().toString()));
    s.write(data.slice(0, 1));
    s.end(data.slice(1));
    // One at a time: two streams' thread-pool passes finish in either order in Node.js.
    await settle();
  }
  const deflate = createDeflate();
  const parts = new Chunks();
  deflate.on('data', (chunk: Buffer) => parts.push(chunk));
  deflate.on('end', () => log.put(parts.all().toString('hex')));
  deflate.end('abcabcabc');
  await settle();
  return log.text();
}
`);
});

test('pipeline of zlib streams, errors and the stream state as in Node.js', async t => {
  const text = Array.from({ length: 3000 }, (_, i) => `line ${i} ${'y'.repeat(i % 17)}\n`).join('');
  const br = zlib.brotliCompressSync(text);
  const badBr = Buffer.from(br); badBr[40] ^= 0x55;
  await matchesNode(t, `import { createGzip, createGunzip, createDeflate, createInflate, createBrotliCompress, createBrotliDecompress } from 'node:zlib';
import type { Gzip } from 'node:zlib';
import { pipeline } from 'node:stream';
import { pipeline as pipelinePromise } from 'node:stream/promises';
class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
class Chunks { items: Buffer[] = []; push(b: Buffer): void { this.items.push(b); } all(): Buffer { const items = this.items.slice(); return Buffer.concat(items); } }
function settle(): Promise<void> { return new Promise<void>((resolve) => { setTimeout(() => resolve(), 400); }); }
function watch(name: string, s: Gzip, log: Log, chunks: Chunks): void {
  s.on('data', (chunk: Buffer) => { log.put(name + ' data ' + chunk.length); chunks.push(chunk); });
  s.on('end', () => log.put(name + ' end'));
  s.on('finish', () => log.put(name + ' finish'));
  s.on('close', () => log.put(name + ' close'));
  s.on('drain', () => log.put(name + ' drain ' + String(s.writableLength)));
  s.on('error', (err: Error) => log.put(name + ' error ' + err.message + ' ' + String((err as { code?: unknown }).code)));
}
const TEXT = ${JSON.stringify(text.slice(0, 30000))};
export async function pipelineOk(): Promise<string> {
  await settle();
  const log = new Log();
  const out = new Chunks();
  const a = createGzip();
  const b = createGunzip();
  const c = createDeflate();
  const d = createInflate();
  d.on('data', (chunk: Buffer) => out.push(chunk));
  const result = pipeline(a, b, c, d, (err) => log.put('done ' + (err ? err.message : 'ok')));
  log.put('same ' + String(result === d));
  a.write(TEXT.slice(0, 10000));
  a.end(TEXT.slice(10000));
  await settle();
  log.put('out ' + String(out.all().toString() === TEXT));
  return log.text();
}
export async function pipelineError(): Promise<string> {
  await settle();
  const log = new Log();
  const a = createBrotliDecompress();
  const b = createGzip();
  const chunks = new Chunks();
  watch('a', a, log, chunks);
  watch('b', b, log, chunks);
  pipeline(a, b, (err) => log.put('done ' + (err ? err.message : 'ok')));
  a.end(${lit(badBr)});
  await settle();
  log.put('destroyed ' + String(a.destroyed) + ' ' + String(b.destroyed));
  return log.text();
}
export async function pipelineAwait(): Promise<string> {
  await settle();
  const log = new Log();
  const a = createBrotliCompress();
  const b = createBrotliDecompress();
  const out = new Chunks();
  b.on('data', (chunk: Buffer) => out.push(chunk));
  const done = pipelinePromise(a, b);
  a.end(TEXT);
  setImmediate(() => log.put('imm'));
  await done;
  log.put('resolved ' + String(out.all().length));
  const c = createGunzip();
  const d = createGzip();
  const failed = pipelinePromise(c, d);
  c.end('not gzip');
  try {
    await failed;
  } catch (err) {
    log.put('rejected ' + (err as Error).message);
  }
  return log.text();
}
export async function misuse(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const a = createGzip();
  watch('a', a, log, chunks);
  a.end('x');
  log.put('after end ' + String(a.write('y', (err) => log.put('write cb ' + (err ? err.message : 'none')))));
  await settle();
  const b = createDeflate();
  watch('b', b, log, chunks);
  b.write('abc');
  b.destroy();
  log.put('destroyed ' + String(b.destroyed));
  await settle();
  const c = createInflate();
  watch('c', c, log, chunks);
  c.once('data', (chunk: Buffer) => log.put('once ' + chunk.length));
  c.pause();
  log.put('paused ' + String(c.isPaused()));
  c.end(${lit(zlib.deflateSync('hello there'))});
  await settle();
  log.put('flowing');
  c.resume();
  await settle();
  log.put('ended ' + String(c.readableEnded) + ' ' + String(c.writableFinished));
  return log.text();
}
`);
});

test('the unprefixed module name and a stream passed around', async t => {
  await matchesNode(t, `import { createGzip, createGunzip } from 'zlib';
import type { Gzip } from 'zlib';
import { pipeline } from 'stream';
class Sink { parts: Buffer[] = []; add(b: Buffer): void { this.parts.push(b); } text(): string { const parts = this.parts.slice(); return Buffer.concat(parts).toString(); } }
function settle(): Promise<void> { return new Promise<void>((resolve) => { setTimeout(() => resolve(), 400); }); }
function feed(target: Gzip, text: string): boolean {
  return target.write(text);
}
export async function roundTrip(): Promise<string> {
  await settle();
  const sink = new Sink();
  const log: string[] = [];
  const gzip = createGzip();
  const gunzip = createGunzip();
  gunzip.on('data', (chunk: Buffer) => sink.add(chunk));
  pipeline(gzip, gunzip, (err) => log.push(err ? err.message : 'done'));
  log.push(String(feed(gzip, 'round ')));
  gzip.end('trip');
  await settle();
  log.push(sink.text());
  return log.join(' ');
}
`);
});

test('Zstandard stream classes as in Node.js', async t => {
  const text = Array.from({ length: 5000 }, (_, i) => `row ${i} ${'z'.repeat(i % 29)}\n`).join('');
  const packed = zlib.zstdCompressSync(text);
  const bad = Buffer.from(packed); bad[30] ^= 0x5a;
  await matchesNode(t, `import { createZstdCompress, createZstdDecompress, createGzip, createGunzip, constants } from 'node:zlib';
import type { ZstdCompress } from 'node:zlib';
import { pipeline } from 'node:stream';
import { pipeline as pipelinePromise } from 'node:stream/promises';
class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
class Chunks { items: Buffer[] = []; push(b: Buffer): void { this.items.push(b); } all(): Buffer { const items = this.items.slice(); return Buffer.concat(items); } }
function settle(): Promise<void> { return new Promise<void>((resolve) => { setTimeout(() => resolve(), 400); }); }
function watch(name: string, s: ZstdCompress, log: Log, chunks: Chunks): void {
  s.on('data', (chunk: Buffer) => { log.put(name + ' data ' + chunk.length); chunks.push(chunk); });
  s.on('end', () => log.put(name + ' end'));
  s.on('finish', () => log.put(name + ' finish'));
  s.on('close', () => log.put(name + ' close'));
  s.on('error', (err: Error) => log.put(name + ' error ' + err.message + ' ' + String((err as { code?: unknown }).code) + ' ' + String((err as { errno?: unknown }).errno)));
}
const TEXT = ${JSON.stringify(text)};
export async function compressText(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const s = createZstdCompress();
  watch('c', s, log, chunks);
  log.put('w1 ' + s.write('hello ', (err) => log.put('cb1 ' + (err ? err.message : 'none'))));
  log.put('w2 ' + s.write(Buffer.from('world')));
  s.end(() => log.put('end cb'));
  process.nextTick(() => log.put('tick'));
  await settle();
  log.put(chunks.all().toString('hex'));
  return log.text();
}
export async function levels(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const s = createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_checksumFlag]: true }, pledgedSrcSize: 40000 });
  watch('c', s, log, chunks);
  s.end(TEXT.slice(0, 40000));
  await settle();
  log.put(chunks.all().toString('base64'));
  const wrong = new Chunks();
  const w = createZstdCompress({ pledgedSrcSize: 3 });
  watch('w', w, log, wrong);
  w.end('more than three');
  await settle();
  try {
    createZstdCompress({ params: { [constants.ZSTD_c_windowLog]: 5 } });
  } catch (err) {
    log.put('threw ' + (err as Error).message + ' ' + String((err as { code?: unknown }).code));
  }
  return log.text();
}
export async function roundTrip(): Promise<string> {
  await settle();
  const log = new Log();
  const out = new Chunks();
  const a = createZstdCompress();
  const b = createZstdDecompress({ params: { [constants.ZSTD_d_windowLogMax]: 27 } });
  const c = createGzip();
  const d = createGunzip();
  d.on('data', (chunk: Buffer) => out.push(chunk));
  pipeline(a, b, c, d, (err) => log.put('done ' + (err ? err.message : 'ok')));
  for (let i = 0; i < TEXT.length; i += 30000) log.put('w ' + a.write(TEXT.slice(i, i + 30000)));
  a.end();
  await settle();
  log.put('same ' + String(out.all().toString() === TEXT) + ' ' + String(a.bytesWritten) + ' ' + String(b.bytesWritten));
  return log.text();
}
export async function decompressBig(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const s = createZstdDecompress();
  watch('d', s, log, chunks);
  const data = ${lit(packed)};
  for (let i = 0; i < data.length; i += 3000) log.put('w ' + s.write(data.slice(i, Math.min(data.length, i + 3000))));
  s.end();
  await settle();
  log.put('total ' + String(chunks.all().length));
  return log.text();
}
export async function damaged(): Promise<string> {
  await settle();
  const log = new Log();
  const chunks = new Chunks();
  const s = createZstdDecompress();
  watch('d', s, log, chunks);
  s.end(${lit(bad)});
  await settle();
  const n = createZstdDecompress();
  watch('n', n, log, chunks);
  n.end('not zstd at all');
  await settle();
  const p = createZstdDecompress();
  const q = createZstdCompress();
  try {
    const done = pipelinePromise(p, q);
    p.end('nope');
    await done;
  } catch (err) {
    log.put('rejected ' + (err as Error).message);
  }
  log.put('destroyed ' + String(s.destroyed) + ' ' + String(p.destroyed) + ' ' + String(q.destroyed));
  return log.text();
}
`);
});

test('finished of zlib streams, and the callbacks without an error, as in Node.js', async t => {
  await matchesNode(t, `import { createGzip, createGunzip, createDeflate, createInflate } from 'node:zlib';
import { pipeline, finished } from 'node:stream';
import * as stream from 'node:stream';
import { finished as finishedPromise } from 'node:stream/promises';
class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
function show(err: Error | undefined): string { return err === undefined ? 'undefined' : err.message; }
function settle(): Promise<void> { return new Promise<void>((resolve) => { setTimeout(() => resolve(), 400); }); }
export async function callbacks(): Promise<string> {
  await settle();
  const log = new Log();
  const a = createGzip();
  const b = createGunzip();
  b.on('data', (chunk: Buffer) => log.put('data ' + chunk.toString()));
  pipeline(a, b, (err) => log.put('pipeline ' + show(err) + ' ' + String(err === undefined)));
  finished(b, (err) => log.put('finished b ' + show(err)));
  stream.finished(a, (err: Error | undefined) => log.put('finished a ' + show(err)));
  a.end('hello');
  await settle();
  const c = createDeflate();
  c.resume();
  c.close((err) => log.put('close ' + show(err)));
  await settle();
  const d = createInflate();
  d.on('error', (err: Error) => log.put('error ' + err.message));
  const stop = finished(d, (err) => log.put('finished d ' + show(err)));
  const e = createInflate();
  e.on('error', (err: Error) => log.put('error e ' + err.message));
  finished(e, (err) => log.put('finished e ' + show(err)));
  stop();
  // (One at a time: which of two streams Node.js's thread pool finishes first depends on the
  // machine's load.)
  d.end('not deflate');
  await settle();
  e.end('not deflate either');
  await settle();
  const f = createGzip();
  f.on('error', () => log.put('f error'));
  setImmediate(() => log.put('immediate'));
  const done = finishedPromise(f);
  f.resume();
  f.end('x');
  await done;
  log.put('awaited');
  const g = createGzip();
  const failed = finishedPromise(g);
  g.destroy(new Error('boom'));
  try {
    await failed;
  } catch (err) {
    log.put('rejected ' + (err as Error).message);
  }
  const h = createGzip();
  h.resume();
  h.end();
  await settle();
  finished(h, (err) => log.put('late ' + show(err)));
  await settle();
  return log.text();
}
`);
});

test('zlib stream forms that are not supported fail at conversion', async t => {
  await rejects(t, [
    ['another event', "import { createGzip } from 'node:zlib'; export function f(): void { createGzip().on('readable', () => {}); }",
      /No overload matches this call/u],
    ['read', "import { createGzip } from 'node:zlib'; export function f(): void { createGzip().read(); }",
      /Property 'read' does not exist on type 'Gzip'/u],
    ['an encoding', "import { createGzip } from 'node:zlib'; export function f(): void { createGzip().write('x', 'latin1'); }",
      /not assignable to parameter/u],
    ['a method read as a value', "import { createGzip } from 'node:zlib'; export function f(): void { const s = createGzip(); const write = s.write; }",
      /write of a node:zlib stream must be called/u],
    // (Readable.from compiles: see test/node-streams.test.mjs.)
    ['Duplex.from', "import { Duplex } from 'node:stream'; export function f(): void { Duplex.from([1, 2]); }",
      /Duplex.from is not supported/u],
    ['options of a decompressor', "import { createGunzip } from 'node:zlib'; export function f(): void { createGunzip({ chunkSize: 1024 }); }",
      /Expected 0 arguments/u],
    ['a pipeline callback that cannot take undefined', "import { createGzip, createGunzip } from 'node:zlib'; import { pipeline } from 'node:stream'; export function f(): void { pipeline(createGzip(), createGunzip(), (err: Error | null) => {}); }",
      /not assignable|calls pipeline's callback with undefined/u],
    ['finished of two streams', "import { createGzip } from 'node:zlib'; import { finished } from 'node:stream/promises'; export async function f(): Promise<void> { await finished(createGzip(), { error: false }); }",
      /Expected 1 arguments|finished takes a stream/u],
    ['pipeline options', "import { createGzip, createGunzip } from 'node:zlib'; import { pipeline } from 'node:stream/promises'; export async function f(): Promise<void> { await pipeline(createGzip(), createGunzip(), { end: false }); }",
      /not assignable/u],
  ]);
});
