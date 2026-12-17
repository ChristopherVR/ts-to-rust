// WHATWG streams the program constructs (src/streams.mjs, src/streams-runtime.ts): readable,
// writable and transform streams, readers, writers, pipes and tees, whose callbacks and promises
// must settle in Node.js's job order (each case logs from callbacks and from a chain of
// microtasks running beside them), and DecompressionStream, whose chunks must be Node.js's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { matchesNode } from './support/host.mjs';
import { rejects, workspace } from './support/compare.mjs';

test('readable streams settle in Node.js job order', async t => {
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }

function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) {
    const k = i;
    p = p.then(() => { log.put('t' + String(k)); });
  }
}

export async function ordering(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream<string>({
    start(controller) { log.put('start'); controller.enqueue('a'); },
    async pull(controller) { log.put('pull'); await null; log.put('pulled'); controller.enqueue('b'); },
  });
  ticker(log, 8);
  const reader = stream.getReader();
  const first = reader.read();
  first.then(r => log.put('first ' + (r.done ? 'done' : r.value)));
  const second = reader.read();
  second.then(r => log.put('second ' + (r.done ? 'done' : r.value)));
  await second;
  await null; await null; await null; await null; await null;
  return log.text();
}

export async function asyncStart(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream<number>({
    async start(controller) { log.put('start'); await null; log.put('started'); controller.enqueue(1); controller.close(); },
    pull() { log.put('pull'); },
  });
  ticker(log, 10);
  const reader = stream.getReader();
  reader.closed.then(() => log.put('closed'));
  const a = await reader.read();
  log.put('a ' + String(a.value));
  const b = await reader.read();
  log.put('b ' + String(b.done));
  await null; await null;
  return log.text();
}

export async function errors(): Promise<string> {
  const log = new Log();
  try {
    new ReadableStream<number>({ start() { throw new Error('start failed'); } });
  } catch (error) {
    log.put('caught ' + (error instanceof Error ? error.message : '?'));
  }
  const rejecting = new ReadableStream<number>({ async start() { await null; throw new TypeError('async start'); } });
  try { await rejecting.getReader().read(); } catch (error) { log.put('read ' + String(error)); }
  let saved: ReadableStreamDefaultController<number> | undefined;
  const erroring = new ReadableStream<number>({ start(controller) { saved = controller; } });
  const reader = erroring.getReader();
  const pending = reader.read();
  reader.closed.catch((error: unknown) => log.put('closed ' + String(error)));
  saved?.error(new RangeError('boom'));
  try { await pending; } catch (error) { log.put('pending ' + String(error)); }
  log.put('desired ' + String(saved?.desiredSize));
  try { saved?.enqueue(1); } catch (error) { log.put('enqueue ' + String(error)); }
  return log.text();
}

export async function cancelAndRelease(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream<number>({
    start(controller) { controller.enqueue(1); },
    cancel(reason) { log.put('cancel ' + String(reason)); },
  });
  const reader = stream.getReader();
  log.put('locked ' + String(stream.locked));
  const read = await reader.read();
  log.put('read ' + String(read.value));
  const pending = reader.read();
  const cancelled = reader.cancel('stop');
  const after = await pending;
  log.put('after ' + String(after.done));
  await cancelled;
  log.put('cancelled');
  const other = new ReadableStream<number>();
  const r2 = other.getReader();
  const p = r2.read();
  r2.releaseLock();
  try { await p; } catch (error) { log.put('released ' + String(error)); }
  try { await r2.closed; } catch (error) { log.put('closed ' + String(error)); }
  log.put('locked ' + String(other.locked));
  try { other.getReader(); other.getReader(); } catch (error) { log.put('twice ' + String(error)); }
  try { await other.cancel(); } catch (error) { log.put('cancel locked ' + String(error)); }
  return log.text();
}

export async function strategies(): Promise<string> {
  const log = new Log();
  let saved: ReadableStreamDefaultController<string> | undefined;
  const stream = new ReadableStream<string>({
    start(controller) { saved = controller; log.put('d ' + String(controller.desiredSize)); },
    pull(controller) { log.put('pull ' + String(controller.desiredSize)); },
  }, { highWaterMark: 10, size: chunk => chunk.length });
  await null;
  saved?.enqueue('abcd');
  log.put('d ' + String(saved?.desiredSize));
  saved?.enqueue('abcdefgh');
  log.put('d ' + String(saved?.desiredSize));
  await null; await null;
  const reader = stream.getReader();
  const r = await reader.read();
  log.put('r ' + (r.done ? '' : r.value) + ' ' + String(saved?.desiredSize));
  try { new ReadableStream<number>({}, { highWaterMark: -1 }); } catch (error) { log.put(String(error)); }
  const counted = new ReadableStream<number>({ start(c) { log.put('count ' + String(c.desiredSize)); } }, new CountQueuingStrategy({ highWaterMark: 3 }));
  log.put(String(counted.locked));
  const bytes = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(5)); log.put('bytes ' + String(c.desiredSize)); } }, new ByteLengthQueuingStrategy({ highWaterMark: 16 }));
  log.put(String(bytes.locked));
  return log.text();
}

export async function iterate(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream<number>({
    start(controller) { controller.enqueue(1); controller.enqueue(2); controller.enqueue(3); },
    cancel(reason) { log.put('cancel ' + String(reason)); },
  });
  ticker(log, 12);
  for await (const chunk of stream) {
    log.put('chunk ' + String(chunk));
    if (chunk === 2) break;
  }
  log.put('locked ' + String(stream.locked));
  const done = new ReadableStream<string>({ start(c) { c.enqueue('x'); c.close(); } });
  for await (const chunk of done) log.put('x ' + chunk);
  log.put('end');
  return log.text();
}

export async function errorShape(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream<number>();
  stream.getReader();
  try { stream.getReader(); } catch (e) {
    log.put(String(e instanceof TypeError) + ' ' + String(e instanceof Error) + ' ' + (e instanceof Error ? e.name + '|' + e.message : '') + ' ' + \`\${e}\`);
  }
  try { await stream.cancel(); } catch (e) { log.put('cancel ' + String(e)); }
  return log.text();
}
`);
});

test('writable and transform streams, pipes and tees settle in Node.js job order', async t => {
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }

function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) {
    const k = i;
    p = p.then(() => { log.put('t' + String(k)); });
  }
}

export async function writable(): Promise<string> {
  const log = new Log();
  const stream = new WritableStream<string>({
    start() { log.put('start'); },
    write(chunk) { log.put('write ' + chunk); },
    close() { log.put('close'); },
  }, { highWaterMark: 2 });
  const writer = stream.getWriter();
  log.put('desired ' + String(writer.desiredSize));
  ticker(log, 10);
  const a = writer.write('a');
  const b = writer.write('b');
  log.put('desired ' + String(writer.desiredSize));
  a.then(() => log.put('a done'));
  b.then(() => log.put('b done'));
  writer.ready.then(() => log.put('ready'));
  await writer.close();
  log.put('closed');
  await writer.closed;
  log.put('end');
  return log.text();
}

export async function asyncSink(): Promise<string> {
  const log = new Log();
  const stream = new WritableStream<number>({
    async write(chunk) { log.put('w' + String(chunk)); await null; log.put('w' + String(chunk) + ' end'); },
    async close() { log.put('close'); },
  });
  const writer = stream.getWriter();
  ticker(log, 12);
  writer.write(1);
  writer.write(2);
  log.put('d ' + String(writer.desiredSize));
  await writer.ready;
  log.put('ready');
  await writer.close();
  log.put('end');
  return log.text();
}

export async function abortSink(): Promise<string> {
  const log = new Log();
  const stream = new WritableStream<number>({
    write(chunk) { log.put('w' + String(chunk)); return new Promise<void>((resolve) => { setTimeout(resolve, 5); }); },
    abort(reason) { log.put('abort ' + String(reason)); },
  });
  const writer = stream.getWriter();
  const w1 = writer.write(1).then(() => log.put('w1 ok'), (e) => log.put('w1 ' + String(e)));
  const w2 = writer.write(2).then(() => log.put('w2 ok'), (e) => log.put('w2 ' + String(e)));
  const ab = writer.abort('stop').then(() => log.put('aborted'));
  await w1; await w2; await ab;
  try { await writer.closed; } catch (e) { log.put('closed ' + String(e)); }
  return log.text();
}

export async function transform(): Promise<string> {
  const log = new Log();
  const upper = new TransformStream<string, string>({
    start() { log.put('tstart'); },
    transform(chunk, controller) { log.put('t ' + chunk); controller.enqueue(chunk.toUpperCase()); },
    flush(controller) { log.put('flush'); controller.enqueue('!'); },
  });
  const source = new ReadableStream<string>({
    start(controller) { controller.enqueue('a'); controller.enqueue('b'); controller.close(); },
  });
  ticker(log, 20);
  const out = source.pipeThrough(upper);
  const reader = out.getReader();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    log.put('got ' + r.value);
  }
  log.put('end');
  return log.text();
}

export async function pipe(): Promise<string> {
  const log = new Log();
  const source = new ReadableStream<number>({
    start(controller) { controller.enqueue(1); controller.enqueue(2); controller.enqueue(3); controller.close(); },
  });
  const sink = new WritableStream<number>({
    write(chunk) { log.put('w' + String(chunk)); },
    close() { log.put('sink close'); },
  });
  ticker(log, 25);
  await source.pipeTo(sink);
  log.put('piped ' + String(source.locked) + ' ' + String(sink.locked));
  return log.text();
}

export async function pipeError(): Promise<string> {
  const log = new Log();
  const source = new ReadableStream<number>({
    pull(controller) { controller.error(new Error('src fail')); },
  });
  const sink = new WritableStream<number>({
    abort(reason) { log.put('abort ' + String(reason)); },
  });
  try { await source.pipeTo(sink); } catch (e) { log.put('pipe ' + String(e)); }
  const s2 = new ReadableStream<number>({ start(c) { c.enqueue(1); } , cancel(r) { log.put('cancel ' + String(r)); } });
  const k2 = new WritableStream<number>({ write() { throw new RangeError('sink fail'); } });
  try { await s2.pipeTo(k2); } catch (e) { log.put('pipe2 ' + String(e)); }
  const s3 = new ReadableStream<number>({ start(c) { c.enqueue(1); c.close(); } });
  const k3 = new WritableStream<number>({ close() { log.put('k3 close'); } });
  await s3.pipeTo(k3, { preventClose: true });
  log.put('k3 locked ' + String(k3.locked));
  return log.text();
}

export async function tee(): Promise<string> {
  const log = new Log();
  const source = new ReadableStream<string>({
    start(controller) { controller.enqueue('x'); controller.enqueue('y'); controller.close(); },
  });
  const [left, right] = source.tee();
  ticker(log, 15);
  const l = left.getReader();
  const r = right.getReader();
  const a = await l.read();
  log.put('l ' + String(a.value));
  const b = await r.read();
  log.put('r ' + String(b.value));
  const c = await l.read();
  log.put('l ' + String(c.value));
  await l.cancel('done');
  const d = await r.read();
  log.put('r ' + String(d.value));
  const e = await r.read();
  log.put('r done ' + String(e.done));
  return log.text();
}

`);
});

test('DecompressionStream gives Node.js chunks and errors', async t => {
  const text = Array.from({ length: 3000 }, (_, i) => `line ${i} ${'x'.repeat(i % 17)}\n`).join('');
  const lit = b => `new Uint8Array([${[...b].join(',')}])`;
  const gz = zlib.gzipSync(text), df = zlib.deflateSync(text), raw = zlib.deflateRawSync('hello hello hello');
  const multi = Buffer.concat([zlib.gzipSync('first '), zlib.gzipSync('second')]);
  const junk = Buffer.concat([zlib.deflateSync('abc'), Buffer.from([1, 2])]);
  const trunc = gz.subarray(0, 100);
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
async function drain(stream: ReadableStream<Uint8Array>, log: Log): Promise<void> {
  const reader = stream.getReader();
  let total = 0;
  const sizes: number[] = [];
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      sizes.push(r.value.byteLength);
      total += r.value.byteLength;
    }
    log.put('sizes ' + sizes.join('/') + ' total ' + String(total));
  } catch (e) {
    log.put('error ' + String(e) + ' after ' + sizes.join('/'));
  }
}
async function run(ds: DecompressionStream, data: Uint8Array<ArrayBuffer>, split: number, log: Log): Promise<void> {
  const writer = ds.writable.getWriter();
  const done = drain(ds.readable, log);
  for (let i = 0; i < data.length; i += split) writer.write(data.slice(i, Math.min(data.length, i + split))).catch(() => {});
  writer.close().catch(() => {});
  await done;
}
export async function gzipWhole(): Promise<string> { const log = new Log(); await run(new DecompressionStream('gzip'), ${lit(gz)}, 1 << 30, log); return log.text(); }
export async function gzipSplit(): Promise<string> { const log = new Log(); await run(new DecompressionStream('gzip'), ${lit(gz)}, 1000, log); return log.text(); }
export async function deflateSplit(): Promise<string> { const log = new Log(); await run(new DecompressionStream('deflate'), ${lit(df)}, 777, log); return log.text(); }
export async function raw(): Promise<string> { const log = new Log(); await run(new DecompressionStream('deflate-raw'), ${lit(raw)}, 5, log); return log.text(); }
export async function multi(): Promise<string> { const log = new Log(); await run(new DecompressionStream('gzip'), ${lit(multi)}, 1 << 30, log); return log.text(); }
export async function junk(): Promise<string> { const log = new Log(); await run(new DecompressionStream('deflate'), ${lit(junk)}, 1 << 30, log); return log.text(); }
export async function truncated(): Promise<string> { const log = new Log(); await run(new DecompressionStream('gzip'), ${lit(trunc)}, 1 << 30, log); return log.text(); }
export async function bad(): Promise<string> { const log = new Log(); await run(new DecompressionStream('deflate'), new Uint8Array([1, 2, 3, 4]), 1 << 30, log); return log.text(); }
export async function piped(): Promise<string> {
  const log = new Log();
  const data = ${lit(df)};
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { c.enqueue(data.slice(0, 500)); c.enqueue(data.slice(500)); c.close(); } });
  await drain(source.pipeThrough(new DecompressionStream('deflate')), log);
  return log.text();
}
`);
});

test("DecompressionStream('brotli') gives Node.js chunks and errors", async t => {
  const text = Array.from({ length: 3000 }, (_, i) => `line ${i} ${'x'.repeat(i % 17)}\n`).join('');
  const big = Buffer.alloc(100000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 7 + (i >> 5)) & 255;
  const lit = b => `new Uint8Array([${[...b].join(',')}])`;
  const br = zlib.brotliCompressSync(text), wide = zlib.brotliCompressSync(big);
  const corrupt = Buffer.from(wide);
  corrupt[20] ^= 0xff;
  const junk = Buffer.concat([wide, Buffer.from([1, 2, 3])]);
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
async function drain(stream: ReadableStream<Uint8Array>, log: Log): Promise<void> {
  const reader = stream.getReader();
  const sizes: number[] = [];
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      sizes.push(r.value.byteLength);
    }
    log.put('sizes ' + sizes.join('/'));
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    const cause = e instanceof Error ? e.cause : undefined;
    const causeText = cause instanceof Error ? cause.message + ' ' + String((cause as { code?: unknown }).code) : String(cause);
    log.put('error ' + String(e) + ' code ' + String(code) + ' cause ' + causeText + ' after ' + sizes.join('/'));
  }
}
async function run(format: 'brotli' | 'gzip', data: Uint8Array<ArrayBuffer>, split: number, log: Log): Promise<void> {
  // @ts-ignore The DOM library's CompressionFormat leaves out 'brotli', which Node.js accepts.
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const done = drain(ds.readable, log);
  for (let i = 0; i < data.length; i += split) {
    writer.write(data.slice(i, Math.min(data.length, i + split))).then(() => log.put('w'), (e) => log.put('w ' + String(e)));
  }
  writer.close().then(() => log.put('closed'), (e) => log.put('close ' + String(e)));
  await done;
  await new Promise<void>((resolve) => { setTimeout(() => resolve(), 5); });
}
export async function whole(): Promise<string> { const log = new Log(); await run('brotli', ${lit(br)}, 1 << 30, log); return log.text(); }
export async function split(): Promise<string> { const log = new Log(); await run('brotli', ${lit(wide)}, 180, log); return log.text(); }
export async function truncated(): Promise<string> { const log = new Log(); await run('brotli', ${lit(wide.subarray(0, wide.length - 10))}, 1 << 30, log); return log.text(); }
export async function trailing(): Promise<string> { const log = new Log(); await run('brotli', ${lit(junk)}, 1 << 30, log); return log.text(); }
export async function bad(): Promise<string> { const log = new Log(); await run('brotli', new Uint8Array([1, 2, 3, 4, 5, 6]), 1 << 30, log); return log.text(); }
export async function damaged(): Promise<string> { const log = new Log(); await run('brotli', ${lit(corrupt)}, 1 << 30, log); return log.text(); }
export async function gzipCode(): Promise<string> { const log = new Log(); await run('gzip', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 1 << 30, log); return log.text(); }
export async function piped(): Promise<string> {
  const log = new Log();
  const data = ${lit(br)};
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { c.enqueue(data.slice(0, 500)); c.enqueue(data.slice(500)); c.close(); } });
  // @ts-ignore The DOM library's CompressionFormat leaves out 'brotli', which Node.js accepts.
  await drain(source.pipeThrough(new DecompressionStream('brotli')), log);
  return log.text();
}
export async function roundTrip(): Promise<string> {
  const log = new Log();
  const formats: ('brotli' | 'deflate')[] = ['brotli', 'deflate'];
  for (const format of formats) {
    const source = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { c.enqueue(new TextEncoder().encode('round trip '.repeat(5000))); c.close(); } });
    // @ts-ignore The DOM library's CompressionFormat leaves out 'brotli', which Node.js accepts.
    await drain(source.pipeThrough(new CompressionStream(format)).pipeThrough(new DecompressionStream(format)), log);
  }
  return log.text();
}
`);
});

// CompressionStream and DecompressionStream are Node.js's zlib streams behind its webstreams
// adapters: a write resolves when the zlib stream takes the chunk, the last chunk before close()
// gets the finishing flush, and errors reach the writer and the reader in Node.js's order.
test('CompressionStream and DecompressionStream interleave writes, reads and errors as in Node.js', async t => {
  const text = Array.from({ length: 2000 }, (_, i) => `row ${i} ${'y'.repeat(i % 13)}\n`).join('');
  const lit = b => `new Uint8Array([${[...b].join(',')}])`;
  const gz = zlib.gzipSync(text), df = zlib.deflateSync(text);
  const damaged = Buffer.from(df);
  damaged[200] ^= 0x55;
  const trailing = Buffer.concat([zlib.deflateSync('abc'), Buffer.from('junk')]);
  const gzTrailing = Buffer.concat([zlib.gzipSync('abc'), Buffer.from('junk!junk!')]);
  // A caught error shown with its code and cause (what the compiler supports of a caught value).
  const show = e => `(String(${e}) + ' code ' + String((${e} as { code?: unknown }).code) + (${e} instanceof Error && ${e}.cause instanceof Error ? ' cause ' + String(${e}.cause) : ''))`;
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join('\\n'); } }
function tick(log: Log, n: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(() => { log.put('tick ' + String(n)); resolve(); }, 0); });
}
async function chunks(format: 'gzip' | 'deflate' | 'deflate-raw', data: Uint8Array<ArrayBuffer>, split: number): Promise<string> {
  const log = new Log();
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  let n = 0;
  for (let i = 0; i < data.length; i += split) {
    const k = n++;
    log.put('desired ' + String(writer.desiredSize));
    writer.write(data.slice(i, Math.min(data.length, i + split))).then(() => log.put('w' + String(k)), (e) => log.put('w' + String(k) + ' ' + ${show('e')}));
    void Promise.resolve().then(() => log.put('job after w' + String(k)));
  }
  writer.close().then(() => log.put('closed'), (e) => log.put('close ' + ${show('e')}));
  writer.closed.then(() => log.put('writer closed'), (e) => log.put('writer closed ' + ${show('e')}));
  let total = 0;
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) { log.put('done ' + String(total)); break; }
      total += r.value.byteLength;
      log.put('r ' + String(r.value.byteLength));
    }
  } catch (e) {
    log.put('read ' + ${show('e')} + ' after ' + String(total));
  }
  await tick(log, 1);
  await tick(log, 2);
  return log.text();
}
export async function gzipChunks(): Promise<string> { return chunks('gzip', ${lit(gz)}, 3000); }
export async function deflateChunks(): Promise<string> { return chunks('deflate', ${lit(df)}, 1500); }
export async function damagedChunks(): Promise<string> { return chunks('deflate', ${lit(damaged)}, 300); }
export async function truncatedChunks(): Promise<string> { return chunks('gzip', ${lit(gz.subarray(0, gz.length - 30))}, 700); }
export async function trailingChunks(): Promise<string> { return chunks('deflate', ${lit(trailing)}, 4); }
export async function gzipTrailingChunks(): Promise<string> { return chunks('gzip', ${lit(gzTrailing)}, 9); }
export async function rawTrailing(): Promise<string> { return chunks('deflate-raw', ${lit(zlib.deflateRawSync('abc'))}, 2); }
export async function badFirst(): Promise<string> { return chunks('gzip', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 4); }
export async function readBeforeWrite(): Promise<string> {
  const log = new Log();
  const cs = new CompressionStream('gzip');
  const reader = cs.readable.getReader();
  const read = reader.read().then((r) => log.put('first read ' + String(r.done) + ' ' + String(r.value?.byteLength)));
  const writer = cs.writable.getWriter();
  const data = new TextEncoder().encode('interleaved '.repeat(4000));
  writer.write(data).then(() => log.put('w0'));
  log.put('ready ' + String(writer.desiredSize));
  await read;
  writer.write(data.slice(0, 100)).then(() => log.put('w1'));
  writer.close().then(() => log.put('closed'));
  let sizes: number[] = [];
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    sizes.push(r.value.byteLength);
  }
  log.put('sizes ' + sizes.join('/'));
  return log.text();
}
export async function backpressure(): Promise<string> {
  const log = new Log();
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  // Data that does not compress, so the zlib stream's readable side fills up.
  const data = new Uint8Array(70000);
  let x = 12345;
  for (let i = 0; i < data.length; i++) { x = (x * 1103515245 + 12345) % 2147483648; data[i] = x & 255; }
  for (let i = 0; i < 4; i++) {
    const k = i;
    writer.write(data.slice(k * 17500, (k + 1) * 17500)).then(() => log.put('w' + String(k) + ' desired ' + String(writer.desiredSize)));
  }
  // (No timer here: Node.js runs zlib's passes on its thread pool, which a timer would race.)
  await Promise.resolve();
  log.put('desired ' + String(writer.desiredSize));
  const reader = cs.readable.getReader();
  void writer.close().then(() => log.put('closed'));
  let total = 0;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    total += r.value.byteLength;
  }
  log.put('total ' + String(total > 60000));
  return log.text();
}
export async function cancelled(): Promise<string> {
  const log = new Log();
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  writer.write(${lit(df.subarray(0, 600))}).then(() => log.put('w'), (e) => log.put('w ' + ${show('e')}));
  writer.closed.then(() => log.put('writer closed'), (e) => log.put('writer closed ' + ${show('e')}));
  const reader = ds.readable.getReader();
  const r = await reader.read();
  log.put('r ' + String(r.done));
  await reader.cancel(new Error('enough'));
  log.put('cancelled');
  writer.write(new Uint8Array([1])).then(() => log.put('w2'), (e) => log.put('w2 ' + ${show('e')}));
  await tick(log, 1);
  return log.text();
}
export async function aborted(): Promise<string> {
  const log = new Log();
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();
  writer.write(new TextEncoder().encode('abort me')).then(() => log.put('w'), (e) => log.put('w ' + ${show('e')}));
  await writer.abort(new RangeError('stop'));
  log.put('aborted');
  try { await reader.read(); log.put('read ok'); } catch (e) { log.put('read ' + ${show('e')}); }
  const cs2 = new CompressionStream('gzip');
  const writer2 = cs2.writable.getWriter();
  const reader2 = cs2.readable.getReader();
  await writer2.abort();
  try { await reader2.read(); log.put('read2 ok'); } catch (e) { log.put('read2 ' + ${show('e')}); }
  return log.text();
}
`);
});

// A program with node:zlib streams and DecompressionStream shares one zlib stream runtime.
test('node:zlib streams and DecompressionStream in one program as in Node.js', async t => {
  await matchesNode(t, `import { createGzip } from 'node:zlib';
export async function both(): Promise<string> {
  const log: string[] = [];
  const gzip = createGzip();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  gzip.on('data', (chunk: Buffer) => { parts.push(new Uint8Array(chunk)); });
  await new Promise<void>((resolve) => { gzip.on('end', () => resolve()); gzip.end('shared runtime '.repeat(50)); });
  log.push('gzip parts ' + String(parts.length));
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  for (const part of parts) writer.write(part).then(() => log.push('w'), () => log.push('w failed'));
  writer.close().then(() => log.push('closed'), () => log.push('close failed'));
  const reader = ds.readable.getReader();
  let text = '';
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    text += new TextDecoder().decode(r.value);
    log.push('r ' + String(r.value.byteLength));
  }
  log.push(String(text === 'shared runtime '.repeat(50)));
  return log.join(',');
}
`);
});

test('stream forms that are not supported fail at conversion', async t => {
  await rejects(t, [
    ['a BYOB read into a view of a kind known only at run time', "export async function f(v: ArrayBufferView<ArrayBuffer>): Promise<number> { const s = new ReadableStream({ type: 'bytes' }); const r = await s.getReader({ mode: 'byob' }).read(v); return r.done ? 0 : 1; }",
      /read takes a typed array \(not a Buffer\) or a DataView: views of other kinds \(ArrayBufferView/u],
    ['respondWithNewView of a DataView', "export function f(): ReadableStream<Uint8Array> { return new ReadableStream({ type: 'bytes', pull(c) { const r = c.byobRequest; if (r) r.respondWithNewView(new DataView(new ArrayBuffer(1))); } }); }",
      /respondWithNewView takes a Uint8Array/u],
    ['getReader with a computed mode', "export function f(mode: 'byob'): boolean { const s = new ReadableStream({ type: 'bytes' }); return s.getReader({ mode }) !== null; }",
      /getReader takes no options or the object literal \{ mode: 'byob' \}/u],
    ['a byte chunk used after enqueue', "export function f(): ReadableStream<Uint8Array> { return new ReadableStream({ type: 'bytes', start(c) { const b = new Uint8Array(2); c.enqueue(b); console.log(b.length); } }); }",
      /enqueue transfers the chunk's buffer/u],
    ['a view enqueued in a byte stream', "export function f(data: Uint8Array<ArrayBuffer>): ReadableStream<Uint8Array> { return new ReadableStream({ type: 'bytes', start(c) { c.enqueue(data.subarray(1)); } }); }",
      /enqueue transfers the chunk's buffer/u],
    ['a source of the standard library type', "const source: UnderlyingDefaultSource<number> = {};\nexport function f(): ReadableStream<number> { return new ReadableStream<number>(source); }",
      /UnderlyingDefaultSource type does not say which callbacks return promises/u],
    ['an optional method of a source built elsewhere', "interface S { pull?(c: ReadableStreamDefaultController<number>): void; }\nexport function f(s: S): ReadableStream<number> { return new ReadableStream<number>(s); }",
      /is an optional method/u],
    ['a source of a union of object types', "type S = { pull: (c: ReadableStreamDefaultController<number>) => void } | { start: (c: ReadableStreamDefaultController<number>) => void };\nexport function f(s: S): ReadableStream<number> { return new ReadableStream<number>(s); }",
      /or a union of classes/u],
    ['a stream of any', "export function f(): ReadableStream { return new ReadableStream(); }", /a stream of any is unsupported/u],
    ['a callback using this', "export function f(): ReadableStream<number> { return new ReadableStream<number>({ start() { console.log(this); } }); }",
      /cannot use this/u],
    ['an optional response before body', "export async function f(r: Response | undefined): Promise<number> { const s = new ReadableStream<number>(); return (r?.body === null ? 0 : 1) + (s.locked ? 1 : 0); }",
      /response\?\.body is unsupported/u],
    ['a response body member read by element access', "export async function f(r: Response): Promise<number> { const s = new ReadableStream<number>(); return (r['body'] === null ? 0 : 1) + (r.body === null ? 0 : 1) + (s.locked ? 1 : 0); }",
      /write response\.body as a property access/u],
    ['a response body member destructured', "export async function f(r: Response): Promise<number> { const s = new ReadableStream<number>(); const { bodyUsed } = r; return (bodyUsed ? 0 : 1) + (r.body === null ? 0 : 1) + (s.locked ? 1 : 0); }",
      /destructuring a response's body members is unsupported/u],
    ['a response method read as a value', "export async function f(r: Response): Promise<number> { const s = new ReadableStream<number>(); const read: () => Promise<string> = r.text; return (await read()).length + (r.body === null ? 0 : 1) + (s.locked ? 1 : 0); }",
      /response\.text must be called where it is read/u],
    ['a request body beside constructed streams', "export function f(r: Request): number { const s = new ReadableStream<number>(); return (r.body === null ? 0 : 1) + (s.locked ? 1 : 0); }",
      /cannot also read a request body as a stream/u],
  ]);
});

test('streams used in several modules share one runtime', async t => {
  await matchesNode(t, `import { numbers, collect } from './source';
import { doubler } from './transform';
export async function piped(): Promise<string> {
  const out = await collect(numbers(4).pipeThrough(doubler()));
  return out.join(',');
}
`, undefined, {
    'source.ts': `export function numbers(n: number): ReadableStream<number> {
  let i = 0;
  return new ReadableStream<number>({ pull(controller) { if (i < n) controller.enqueue(i++); else controller.close(); } });
}
export async function collect(stream: ReadableStream<number>): Promise<number[]> {
  const out: number[] = [];
  const reader = stream.getReader();
  for (;;) { const r = await reader.read(); if (r.done) break; out.push(r.value); }
  return out;
}
`,
    'transform.ts': `export function doubler(): TransformStream<number, number> {
  return new TransformStream<number, number>({ transform(chunk, controller) { controller.enqueue(chunk * 2); } });
}
`,
  });
});

test('sources, sinks, transformers and strategies built elsewhere settle in Node.js job order', async t => {
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.put('t' + String(k)); }); }
}
class Counter implements UnderlyingDefaultSource<number> {
  n = 0;
  constructor(private log: Log, private limit: number) {}
  start(controller: ReadableStreamDefaultController<number>): void { this.log.put('start'); controller.enqueue(this.n++); }
  async pull(controller: ReadableStreamDefaultController<number>): Promise<void> {
    this.log.put('pull ' + String(this.n));
    await null;
    if (this.n >= this.limit) controller.close(); else controller.enqueue(this.n++);
  }
  cancel(reason: unknown): void { this.log.put('cancel'); }
}
class Collect {
  seen: number[] = [];
  constructor(private log: Log) {}
  write(chunk: number): void { this.log.put('write ' + String(chunk)); this.seen.push(chunk); }
  close(): void { this.log.put('close'); }
}
class Scale {
  constructor(readonly factor: number) {}
  transform(chunk: number, controller: TransformStreamDefaultController<number>): void { controller.enqueue(chunk * this.factor); }
  flush(controller: TransformStreamDefaultController<number>): void { controller.enqueue(0); }
}
function makeSink(log: Log) {
  return { write(chunk: number): Promise<void> { log.put('w' + String(chunk)); return Promise.resolve(); } };
}
export async function adapted(): Promise<string> {
  const log = new Log();
  const sink = new Collect(log);
  ticker(log, 30);
  await new ReadableStream<number>(new Counter(log, 3)).pipeThrough(new TransformStream<number, number>(new Scale(10)))
    .pipeTo(new WritableStream<number>(sink));
  const strategy = { highWaterMark: 2 };
  await new ReadableStream<number>(new Counter(log, 2), strategy).pipeTo(new WritableStream<number>(makeSink(log)));
  return log.text() + ' | ' + sink.seen.join(',');
}
export async function cancelled(): Promise<string> {
  const log = new Log();
  const reader = new ReadableStream<number>(new Counter(log, 5)).getReader();
  await reader.read();
  await reader.cancel('enough');
  return log.text();
}
`);
});

test('pipe signals and the writable controller signal settle in Node.js job order', async t => {
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.put('t' + String(k)); }); }
}
export async function pipeSignal(): Promise<string> {
  const log = new Log();
  const controller = new AbortController();
  let n = 0;
  const source = new ReadableStream<number>({ pull(c) { log.put('pull'); c.enqueue(n++); }, cancel(reason) { log.put('cancel ' + String(reason)); } });
  const dest = new WritableStream<number>({
    write(chunk) { log.put('w' + String(chunk)); if (chunk === 2) controller.abort(); },
    abort(reason) { log.put('abort ' + String(reason)); },
  });
  ticker(log, 20);
  try { await source.pipeTo(dest, { signal: controller.signal }); } catch (e) { log.put('rejected ' + (e instanceof DOMException ? e.name : '?')); }
  return log.text() + ' ' + String(source.locked) + ' ' + String(dest.locked);
}
export async function preAborted(): Promise<string> {
  const log = new Log();
  const source = new ReadableStream<number>({ cancel(reason) { log.put('cancel ' + String(reason)); } });
  const dest = new WritableStream<number>({ abort(reason) { log.put('abort ' + String(reason)); } });
  ticker(log, 10);
  try { await source.pipeTo(dest, { signal: AbortSignal.abort('why'), preventCancel: true }); } catch (e) { log.put('rejected ' + String(e)); }
  return log.text() + ' ' + String(source.locked);
}
export async function throughSignal(): Promise<string> {
  const log = new Log();
  const controller = new AbortController();
  let n = 0;
  const source = new ReadableStream<number>({ pull(c) { c.enqueue(n++); if (n === 2) controller.abort('halt'); }, cancel(reason) { log.put('cancel ' + String(reason)); } });
  const out = source.pipeThrough(new TransformStream<number, number>(), { signal: controller.signal, preventAbort: true });
  const reader = out.getReader();
  ticker(log, 12);
  const r = await reader.read();
  log.put(r.done ? 'done' : 'v' + String(r.value));
  await new Promise<void>(resolve => setTimeout(resolve, 5));
  return log.text();
}
export async function controllerSignal(): Promise<string> {
  const log = new Log();
  const stream = new WritableStream<number>({
    start(c) { const signal = c.signal; signal.addEventListener('abort', () => log.put('aborted ' + String(signal.reason?.message))); },
    write(chunk, c) { log.put('write ' + String(c.signal.aborted)); return new Promise<void>(resolve => setTimeout(resolve, 5)); },
  });
  const writer = stream.getWriter();
  const w = writer.write(1);
  ticker(log, 6);
  await writer.abort(new Error('stop'));
  try { await w; } catch (e) { log.put('write rejected ' + (e instanceof Error ? e.message : '?')); }
  return log.text();
}
`);
});

test('chunk types of any come from the callbacks, and DecompressionStream takes a format of a union', async t => {
  const df = [...zlib.deflateSync(Buffer.from('computed format'))];
  await matchesNode(t, `export async function inferred(): Promise<string> {
  const source = new ReadableStream({ start(c) { c.enqueue(1); c.enqueue(2); c.close(); } });
  const out: string[] = [];
  const sink = new WritableStream({ write(chunk: number) { out.push(String(chunk * 3)); } });
  await source.pipeThrough(new TransformStream({ transform(chunk: number, c) { c.enqueue('n' + String(chunk)); } }))
    .pipeTo(new WritableStream({ write(chunk: string) { out.push(chunk); } }));
  await new ReadableStream({ start(c) { c.enqueue(4); c.close(); } }).pipeTo(sink);
  return out.join(',');
}
async function inflate(format: 'deflate' | 'gzip', data: Uint8Array<ArrayBuffer>): Promise<string> {
  const stream = new DecompressionStream(format);
  const writer = stream.writable.getWriter();
  void writer.write(data);
  void writer.close();
  const reader = stream.readable.getReader();
  let text = '';
  for (;;) { const r = await reader.read(); if (r.done) break; text += new TextDecoder().decode(r.value); }
  return text;
}
export async function computed(): Promise<string> {
  const formats: ('deflate' | 'gzip')[] = ['deflate'];
  return inflate(formats[0] ?? 'gzip', new Uint8Array(${JSON.stringify(df)}));
}
`);
});

// A format cast from a string that is not one of the formats fails as in Node.js: a TypeError
// whose code (ERR_INVALID_ARG_VALUE) its string does not show.
test('a compression format outside the formats at run time throws Node.js\'s TypeError', async t => {
  await matchesNode(t, `function make(kind: string, format: string): string {
  try {
    const stream = kind === 'd' ? new DecompressionStream(format as CompressionFormat) : new CompressionStream(format as CompressionFormat);
    return 'ok ' + typeof stream.readable;
  } catch (e) {
    if (e instanceof TypeError) {
      const code = (e as { code?: unknown }).code;
      return [String(e), e.name, e.message, String(code)].join(' / ');
    }
    return 'other ' + String(e);
  }
}
export async function formats(): Promise<string> {
  const out: string[] = [];
  for (const kind of ['d', 'c']) for (const f of ['zip', 'GZIP', '', 'gzip', 'deflate', 'deflate-raw']) out.push(make(kind, f));
  return out.join('\\n');
}
`);
});

test('ReadableStream.from of an async generator settles in Node.js job order', async t => {
  // TypeScript's DOM library does not declare ReadableStream.from; @types/node does.
  const typeRoots = fileURLToPath(new URL('../node_modules/@types', import.meta.url));
  const tsconfig = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true,
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022'], types: ['node'], typeRoots: [typeRoots] }, include: ['*.ts'] });
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.put('t' + String(k)); }); }
}
async function* numbers(log: Log): AsyncGenerator<number, void, undefined> {
  try { log.put('g0'); yield 1; log.put('g1'); await null; yield 2; log.put('g2'); } finally { log.put('finally'); }
}
export async function drained(): Promise<string> {
  const log = new Log();
  const stream = ReadableStream.from(numbers(log));
  ticker(log, 14);
  for await (const value of stream) log.put('v' + String(value));
  return log.text();
}
export async function cancelled(): Promise<string> {
  const log = new Log();
  const reader = ReadableStream.from(numbers(log)).getReader();
  ticker(log, 8);
  await reader.read();
  await reader.cancel('stop');
  return log.text();
}
`, undefined, { 'tsconfig.json': tsconfig });
});

test('ReadableStream.from of arrays, strings, Sets, Maps and sync generators settles in Node.js job order', async t => {
  // Node.js wraps them in an async generator returning `yield* iterable`.
  const typeRoots = fileURLToPath(new URL('../node_modules/@types', import.meta.url));
  const tsconfig = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true,
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022'], types: ['node'], typeRoots: [typeRoots] }, include: ['*.ts'] });
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.put('t' + String(k)); }); }
}
function* numbers(log: Log): Generator<number, void, undefined> {
  try { log.put('g0'); yield 1; log.put('g1'); yield 2; log.put('g2'); } finally { log.put('finally'); }
}
export async function array(): Promise<string> {
  const log = new Log();
  const stream = ReadableStream.from([1, 2, 3]);
  ticker(log, 24);
  for await (const value of stream) log.put('v' + String(value));
  return log.text();
}
export async function reads(): Promise<string> {
  const log = new Log();
  const values: string[] = ['a', 'b'];
  const reader = ReadableStream.from(values).getReader();
  ticker(log, 20);
  reader.read().then(r => log.put('r1 ' + String(r.value)));
  reader.read().then(r => log.put('r2 ' + String(r.value)));
  reader.read().then(r => log.put('r3 ' + String(r.done)));
  reader.closed.then(() => log.put('closed'));
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  return log.text();
}
export async function generator(): Promise<string> {
  const log = new Log();
  const stream = ReadableStream.from(numbers(log));
  ticker(log, 24);
  for await (const value of stream) log.put('v' + String(value));
  return log.text();
}
export async function returning(): Promise<string> {
  const log = new Log();
  function* g(): Generator<number, string, undefined> { yield 7; return 'r'; }
  ticker(log, 10);
  for await (const v of ReadableStream.from(g())) log.put('v' + String(v));
  return log.text();
}
export async function cancelled(): Promise<string> {
  const log = new Log();
  const reader = ReadableStream.from(numbers(log)).getReader();
  ticker(log, 12);
  await reader.read();
  await reader.cancel('stop');
  log.put('after');
  return log.text();
}
export async function cancelledArray(): Promise<string> {
  const log = new Log();
  const reader = ReadableStream.from([5, 6]).getReader();
  ticker(log, 12);
  await reader.read();
  await reader.cancel('stop');
  log.put('after');
  return log.text();
}
export async function others(): Promise<string> {
  const out: string[] = [];
  for await (const c of ReadableStream.from('h\\u{1F600}i')) out.push(c);
  for await (const n of ReadableStream.from(new Set<number>([3, 4]))) out.push(String(n));
  for await (const [k, v] of ReadableStream.from(new Map<string, number>([['k', 1]]))) out.push(k + v);
  const empty: number[] = [];
  for await (const n of ReadableStream.from(empty)) out.push(String(n));
  return out.join(' ');
}
export async function iterators(): Promise<string> {
  const log = new Log();
  const list = [1, 2, 3];
  const values = list.values();
  const stream = ReadableStream.from(values);
  ticker(log, 24);
  for await (const value of stream) log.put('v' + String(value));
  const map = new Map<string, number>([['a', 1], ['b', 2]]);
  for await (const k of ReadableStream.from(map.keys())) log.put('k' + k);
  for await (const [k, v] of ReadableStream.from(map.entries())) log.put(k + String(v));
  for await (const v of ReadableStream.from(map.values())) log.put('m' + String(v));
  for await (const [i, v] of ReadableStream.from(['x', 'y'].entries())) log.put(String(i) + v);
  for await (const k of ReadableStream.from([5, 6].keys())) log.put('i' + String(k));
  const set = new Set<string>(['s', 't']);
  const reader = ReadableStream.from(set.values()).getReader();
  reader.read().then(r => log.put('r1 ' + String(r.value)));
  await reader.cancel('stop');
  log.put('cancelled');
  return log.text();
}
`, undefined, { 'tsconfig.json': tsconfig });
  // Iterables whose iterator Node.js gets by running program code, and generators returning
  // promises, fail at conversion.
  for (const [label, source, expected] of [
    ['a class iterable giving its own sync iterator', `class It { next(): IteratorResult<number, undefined> { return { done: true, value: undefined }; } }
class Bag { [Symbol.iterator](): It { return new It(); } }
export async function f(): Promise<number> { let n = 0; for await (const v of ReadableStream.from<number>(new Bag() as unknown as Iterable<number>)) n += v; return n; }`, /ReadableStream.from of this iterable is unsupported/u],
    ['a class whose iterator method gives its own sync iterator', `class It { next(): IteratorResult<number, undefined> { return { done: true, value: undefined }; } [Symbol.iterator](): It { return this; } }
class Bag { [Symbol.iterator](): It { return new It(); } }
export async function f(): Promise<number> { let n = 0; for await (const v of ReadableStream.from<number>(new Bag())) n += v; return n; }`, /must give a generator/u],
    ['a class generator that may return anything', `class Bag { *[Symbol.iterator](): Generator<number> { yield 1; } }
export async function f(): Promise<number> { let n = 0; for await (const v of ReadableStream.from(new Bag())) n += v; return n; }`, /may return a promise/u],
    ['a generator returning a promise', `function* g(): Generator<number, Promise<number>, undefined> { yield 1; return Promise.resolve(2); }
export async function f(): Promise<number> { let n = 0; for await (const v of ReadableStream.from(g())) n += v; return n; }`, /may return a promise/u],
  ]) {
    await t.test(label, child => {
      const { write, compile } = workspace(child);
      write('tsconfig.json', tsconfig);
      write('entry.ts', source);
      const result = compile();
      assert.notEqual(result.status, 0, 'expected a conversion error');
      assert.match(result.stderr, expected);
    });
  }
});

// Byte streams read by default readers: the default controller's steps, or (in a program with
// the BYOB part) the runtime's port of Node.js's byte controller.
const DEFAULT_READERS = `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.put('t' + String(k)); }); }
}
function show(bytes: Uint8Array): string {
  return '[' + bytes.join(' ') + ']/' + String(bytes.byteOffset) + '/' + String(bytes.buffer.byteLength);
}
export async function started(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream({ type: 'bytes',
    start(c) { log.put('start ' + String(c.desiredSize)); c.enqueue(new Uint8Array([1, 2, 3])); log.put('ds ' + String(c.desiredSize)); c.enqueue(Uint8Array.of(4)); c.close(); },
    pull(c) { log.put('pull'); },
    cancel(reason) { log.put('cancel'); },
  });
  ticker(log, 12);
  const reader = stream.getReader();
  reader.closed.then(() => log.put('closed'));
  for (;;) {
    const r = await reader.read();
    log.put('read ' + (r.done ? 'done' : show(r.value)));
    if (r.done) break;
  }
  return log.text();
}
export async function pulled(): Promise<string> {
  const log = new Log();
  let n = 0;
  const stream = new ReadableStream({ type: 'bytes',
    async pull(c) { log.put('pull ' + String(c.desiredSize)); await null; n++; if (n > 3) c.close(); else c.enqueue(new Uint8Array(n).fill(n)); },
  });
  ticker(log, 30);
  for await (const chunk of stream) log.put('v ' + show(chunk));
  return log.text();
}
export async function watermark(): Promise<string> {
  const log = new Log();
  let n = 0;
  const stream = new ReadableStream({ type: 'bytes',
    pull(c) { n++; log.put('pull ' + String(c.desiredSize)); if (n > 4) c.close(); else { const chunk = new TextEncoder().encode('ab'.repeat(n)); c.enqueue(chunk); } },
  }, { highWaterMark: 5 });
  ticker(log, 10);
  await null; await null; await null;
  const reader = stream.getReader();
  const a = await reader.read();
  log.put('a ' + (a.done ? 'done' : show(a.value)));
  await reader.cancel('enough');
  log.put('cancelled');
  return log.text();
}
class Pusher {
  controller: ReadableByteStreamController | undefined = undefined;
  push(text: string): void { if (this.controller !== undefined) this.controller.enqueue(new TextEncoder().encode(text)); }
}
export async function pushed(): Promise<string> {
  const log = new Log();
  const pusher = new Pusher();
  const stream = new ReadableStream({ type: 'bytes', start(c) { pusher.controller = c; } });
  const reader = stream.getReader();
  const first = reader.read();
  first.then(r => log.put('first ' + (r.done ? 'done' : show(r.value))));
  ticker(log, 6);
  await null;
  pusher.push('hi');
  pusher.push('there');
  const second = await reader.read();
  log.put('second ' + (second.done ? 'done' : show(second.value)));
  return log.text();
}
export async function errors(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream({ type: 'bytes', start(c) {
    try { c.enqueue(new Uint8Array(0)); } catch (e) { log.put(String(e)); }
    c.close();
    try { c.enqueue(new Uint8Array(1)); } catch (e) { log.put(String(e)); }
    try { c.close(); } catch (e) { log.put(String(e)); }
  } });
  await stream.getReader().read();
  const other = new ReadableStream({ type: 'bytes', start(c) {
    c.error(new Error('broken'));
    try { c.enqueue(new Uint8Array(1)); } catch (e) { log.put(String(e)); }
    try { c.close(); } catch (e) { log.put(String(e)); }
    log.put('ds ' + String(c.desiredSize));
  } });
  try { await other.getReader().read(); } catch (e) { log.put('read ' + String(e)); }
  try { new ReadableStream({ type: 'bytes' }, { highWaterMark: -1 }); } catch (e) { log.put(String(e)); }
  const queued = new ReadableStream({ type: 'bytes', start(c) {
    c.enqueue(new Uint8Array([5]));
    c.close();
    try { c.enqueue(new Uint8Array(1)); } catch (e) { log.put(String(e)); }
    try { c.close(); } catch (e) { log.put(String(e)); }
  }, cancel(reason) { log.put('cancel ' + String(reason)); } });
  const reader = queued.getReader();
  const r = await reader.read();
  log.put('queued ' + (r.done ? 'done' : show(r.value)));
  log.put('then ' + String((await reader.read()).done));
  const cancelled = new ReadableStream({ type: 'bytes', start(c) { c.enqueue(new Uint8Array([1])); }, cancel(reason) { log.put('cancel ' + String(reason)); } });
  await cancelled.cancel('why');
  return log.text();
}
export async function piped(): Promise<string> {
  const log = new Log();
  const source = new ReadableStream({ type: 'bytes', start(c) { c.enqueue(new Uint8Array([7, 8])); c.enqueue(new Uint8Array([9])); c.close(); } });
  ticker(log, 20);
  await source.pipeTo(new WritableStream<Uint8Array>({ write(chunk) { log.put('w ' + show(chunk)); }, close() { log.put('close'); } }));
  const doubled = new ReadableStream({ type: 'bytes', start(c) { c.enqueue(new Uint8Array([1, 2])); c.close(); } })
    .pipeThrough(new TransformStream<Uint8Array, number>({ transform(chunk, c) { for (let i = 0; i < chunk.length; i++) c.enqueue(chunk[i]! * 2); } }));
  for await (const v of doubled) log.put('d' + String(v));
  return log.text();
}
`;

test('byte streams read by default readers settle in Node.js job order', async t => {
  await matchesNode(t, DEFAULT_READERS);
});

test('byte streams read by default readers settle in Node.js job order beside BYOB readers', async t => {
  await matchesNode(t, `${DEFAULT_READERS}
export async function byob(): Promise<string> {
  const stream = new ReadableStream({ type: 'bytes' });
  const reader = stream.getReader({ mode: 'byob' });
  reader.releaseLock();
  return String(stream.locked);
}
`);
});

// Cases from WPT's streams/readable-byte-streams/general.any.js (BSD-3-Clause), as traces
// compared with Node.js: BYOB reads fill the reader's buffer, which the read transfers into a
// pull-into descriptor and back, so the views and buffers each step sees are Node.js's.
// Cases from WPT's streams/readable-byte-streams/tee.any.js (BSD-3-Clause).
test('tees of byte streams settle in Node.js job order', async t => {
  await matchesNode(t, `class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }

function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) {
    const k = i;
    p = p.then(() => { log.put('t' + String(k)); });
  }
}

function show(bytes: Uint8Array | undefined): string {
  if (bytes === undefined) return 'none';
  return '[' + bytes.join(' ') + ']/' + String(bytes.byteOffset) + '/' + String(bytes.buffer.byteLength);
}

// WPT readable-byte-streams/tee.any.js: one branch read to the end; chunks cloned for each branch.
export async function teeDefault(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({
    type: 'bytes',
    start(c: ReadableByteStreamController) { saved = c; c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3])); },
    pull(c: ReadableByteStreamController) { log.put('pull ' + String(c.byobRequest !== null)); },
    cancel(reason: unknown) { log.put('cancel ' + String(reason)); },
  });
  ticker(log, 14);
  const [a, b] = stream.tee();
  const ra = a.getReader();
  const x = await ra.read();
  log.put('a ' + show(x.value));
  if (x.value !== undefined) x.value[0] = 99;
  const y = await ra.read();
  log.put('a ' + show(y.value));
  saved!.close();
  const z = await ra.read();
  log.put('a ' + String(z.done));
  for await (const chunk of b) log.put('b ' + show(chunk));
  return log.text();
}

// WPT: chunks for BYOB requests from branch 1 are cloned to branch 2; BYOB then default reader.
export async function teeByob(): Promise<string> {
  const log = new Log();
  let pulls = 0;
  const stream = new ReadableStream({
    type: 'bytes',
    pull(c: ReadableByteStreamController) {
      ++pulls;
      const request = c.byobRequest;
      log.put('pull ' + String(pulls) + ' ' + String(request !== null));
      if (request !== null) {
        const view = request.view as Uint8Array;
        view[0] = pulls;
        request.respond(1);
      } else {
        c.enqueue(new Uint8Array([pulls, pulls]));
      }
    },
  });
  ticker(log, 14);
  const [a, b] = stream.tee();
  const r1 = a.getReader({ mode: 'byob' });
  const r2 = b.getReader();
  const buffer = new Uint8Array([42, 42, 42]).buffer;
  const one = await r1.read(new Uint8Array(buffer, 0, 1));
  log.put('one ' + String(one.done) + ' ' + show(one.value));
  const two = await r2.read();
  log.put('two ' + String(two.done) + ' ' + show(two.value));
  r1.releaseLock();
  const r3 = a.getReader();
  const three = await r3.read();
  log.put('three ' + show(three.value));
  const four = await r2.read();
  log.put('four ' + show(four.value));
  return log.text();
}

// WPT: close when both branches have pending BYOB reads; errors reach both branches;
// cancelling both branches cancels the source with both reasons.
export async function teeCloseAndCancel(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; } });
  const [a, b] = stream.tee();
  const r1 = a.getReader({ mode: 'byob' });
  const r2 = b.getReader({ mode: 'byob' });
  await null; await null;
  const p2 = r2.read(new Uint8Array([0x22]));
  const p1 = r1.read(new Uint8Array([0x11]));
  await null; await null; await null;
  const request = saved!.byobRequest!;
  log.put('request ' + show(request.view as Uint8Array));
  saved!.close();
  request.respond(0);
  const x = await p1;
  log.put('p1 ' + String(x.done) + ' ' + show(x.value));
  const y = await p2;
  log.put('p2 ' + String(y.done) + ' ' + show(y.value));

  const errored = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { c.error(new TypeError('bad')); } });
  const [e1, e2] = errored.tee();
  try { await e1.getReader().read(); } catch (e) { log.put('e1 ' + String(e)); }
  try { await e2.getReader({ mode: 'byob' }).read(new Uint8Array(2)); } catch (e) { log.put('e2 ' + String(e)); }

  const cancelled = new ReadableStream({
    type: 'bytes',
    cancel(reason: unknown) { log.put('cancel ' + String(reason)); },
  });
  const [c1, c2] = cancelled.tee();
  const done1 = c1.cancel('one');
  done1.then(() => log.put('done1'));
  await null; await null;
  log.put('between');
  await c2.cancel('two');
  log.put('done2');
  return log.text();
}
`);
});

test('BYOB readers, BYOB requests and autoAllocateChunkSize settle in Node.js job order', async t => {
  await matchesNode(t, `/// <reference lib="es2024.arraybuffer" />
class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }

function ticker(log: Log, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) {
    const k = i;
    p = p.then(() => { log.put('t' + String(k)); });
  }
}

function show(bytes: Uint8Array | undefined): string {
  if (bytes === undefined) return 'none';
  return '[' + bytes.join(' ') + ']/' + String(bytes.byteOffset) + '/' + String(bytes.buffer.byteLength);
}

// WPT readable-byte-streams/general.any.js: autoAllocateChunkSize.
export async function autoAllocate(): Promise<string> {
  const log = new Log();
  let pulls = 0;
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({
    type: 'bytes',
    autoAllocateChunkSize: 16,
    start(c: ReadableByteStreamController) { saved = c; },
    pull() {
      const request = saved!.byobRequest!;
      const view = request.view as Uint8Array;
      log.put('pull ' + String(pulls) + ' ' + String(view.byteOffset) + ' ' + String(view.byteLength) + ' ' + String(view.buffer.byteLength));
      if (pulls === 0) { view[0] = 1; request.respond(1); }
      else if (pulls === 1) { view[0] = 2; view[1] = 3; request.respond(2); }
      pulls++;
    },
  }, { highWaterMark: 0 });
  ticker(log, 10);
  const reader = stream.getReader();
  const p0 = reader.read();
  const p1 = reader.read();
  log.put('pulls ' + String(pulls));
  const r0 = await p0;
  log.put('r0 ' + show(r0.value) + ' ' + String(pulls));
  const r1 = await p1;
  log.put('r1 ' + show(r1.value) + ' ' + String(pulls));
  return log.text();
}

// WPT: Mix of auto allocate and BYOB.
export async function mixAutoAndByob(): Promise<string> {
  const log = new Log();
  let pulls = 0;
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({
    type: 'bytes',
    autoAllocateChunkSize: 16,
    start(c: ReadableByteStreamController) { saved = c; },
    pull() {
      const request = saved!.byobRequest!;
      const view = request.view as Uint8Array;
      log.put('pull ' + String(view.byteLength) + ' ' + String(view.buffer.byteLength));
      if (pulls === 0) { view[0] = 1; request.respond(1); }
      else { view[0] = 2; view[1] = 3; request.respond(2); }
      pulls++;
    },
  });
  ticker(log, 8);
  const reader = stream.getReader();
  const r0 = await reader.read();
  log.put('r0 ' + show(r0.value));
  reader.releaseLock();
  const byob = stream.getReader({ mode: 'byob' });
  const r1 = await byob.read(new Uint8Array(32));
  log.put('r1 ' + show(r1.value) + ' ' + String(pulls));
  return log.text();
}

// WPT: enqueue(), read(view) partially, then read(); read(view) with a bigger view; smaller views.
export async function queueThenViews(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream({
    type: 'bytes',
    start(c: ReadableByteStreamController) {
      const first = new Uint8Array(16);
      first[0] = 1; first[8] = 2;
      c.enqueue(first);
      c.enqueue(new Uint8Array([7, 8, 9]));
    },
    pull(c: ReadableByteStreamController) { log.put('pull ' + String(c.byobRequest !== null)); c.enqueue(new Uint8Array([4, 5, 6])); },
  });
  ticker(log, 8);
  const reader = stream.getReader({ mode: 'byob' });
  const a = await reader.read(new Uint8Array(8));
  log.put('a ' + show(a.value));
  const b = await reader.read(new Uint8Array(new ArrayBuffer(20), 4, 12));
  log.put('b ' + show(b.value));
  const c = await reader.read(new Uint8Array(2));
  log.put('c ' + show(c.value));
  reader.releaseLock();
  const plain = stream.getReader();
  const d = await plain.read();
  log.put('d ' + show(d.value));
  return log.text();
}

// WPT: read(view), then respond(); then respondWithNewView() with a transferred buffer.
export async function respondAndNewView(): Promise<string> {
  const log = new Log();
  let pulls = 0;
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({
    type: 'bytes',
    start(c: ReadableByteStreamController) { saved = c; },
    pull(c: ReadableByteStreamController) {
      const request = c.byobRequest!;
      const view = request.view as Uint8Array;
      log.put('pull ' + String(view.byteOffset) + ' ' + String(view.byteLength));
      if (pulls++ === 0) {
        view[0] = 9; view[1] = 8;
        request.respond(2);
        try { request.respond(1); } catch (e) { log.put('twice ' + String(e)); }
        log.put('after ' + String(view.byteLength) + ' ' + String(c.byobRequest === null));
      } else {
        const moved = new Uint8Array((view.buffer as ArrayBuffer).transfer(), view.byteOffset, 3);
        moved[0] = 5; moved[1] = 6; moved[2] = 7;
        request.respondWithNewView(moved);
      }
    },
  });
  ticker(log, 10);
  const reader = stream.getReader({ mode: 'byob' });
  const a = await reader.read(new Uint8Array(4));
  log.put('a ' + show(a.value));
  const b = await reader.read(new Uint8Array(5));
  log.put('b ' + show(b.value) + ' ' + String(saved?.desiredSize));
  return log.text();
}

// respond() and respondWithNewView() errors, as Node.js gives them.
export async function respondErrors(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; } });
  const reader = stream.getReader({ mode: 'byob' });
  const pending = reader.read(new Uint8Array(4));
  pending.then(r => log.put('read ' + show(r.value)), (e: unknown) => log.put('read ' + String(e)));
  await null;
  const request = saved!.byobRequest!;
  try { request.respond(5); } catch (e) { log.put('big ' + String(e)); }
  try { request.respond(0); } catch (e) { log.put('zero ' + String(e)); }
  try { request.respondWithNewView(new Uint8Array(2)); } catch (e) { log.put('other buffer ' + String(e)); }
  try { request.respondWithNewView(new Uint8Array(20)); } catch (e) { log.put('long ' + String(e)); }
  try { request.respondWithNewView(new Uint8Array(new ArrayBuffer(4), 1, 1)); } catch (e) { log.put('offset ' + String(e)); }
  try { request.respondWithNewView(new Uint8Array(new ArrayBuffer(4), 0, 0)); } catch (e) { log.put('empty ' + String(e)); }
  try { request.respondWithNewView(new Uint8Array(new ArrayBuffer(5), 0, 2)); } catch (e) { log.put('size ' + String(e)); }
  const view = request.view as Uint8Array;
  view[0] = 4;
  request.respond(1);
  try { request.respond(1); } catch (e) { log.put('stale ' + String(e)); }
  log.put('view ' + String(request.view === null));
  await null; await null;
  return log.text();
}

// WPT: read(view) and errors: on errored stream, then error(), zero-length views, released readers.
export async function readErrors(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; } });
  const reader = stream.getReader({ mode: 'byob' });
  try { await reader.read(new Uint8Array(0)); } catch (e) { log.put('empty ' + String(e)); }
  try { await reader.read(new Uint8Array(new ArrayBuffer(0))); } catch (e) { log.put('empty buffer ' + String(e)); }
  const detached = new Uint8Array(4);
  detached.buffer.transfer();
  try { await reader.read(detached); } catch (e) { log.put('detached ' + String(e)); }
  const pending = reader.read(new Uint8Array(2));
  reader.closed.catch((e: unknown) => log.put('closed ' + String(e)));
  saved!.error(new RangeError('boom'));
  try { await pending; } catch (e) { log.put('pending ' + String(e)); }
  try { await reader.read(new Uint8Array(2)); } catch (e) { log.put('errored ' + String(e)); }
  log.put('desired ' + String(saved!.desiredSize));
  const other = new ReadableStream({ type: 'bytes' });
  const r2 = other.getReader({ mode: 'byob' });
  const p = r2.read(new Uint8Array(3));
  r2.releaseLock();
  try { await p; } catch (e) { log.put('released ' + String(e)); }
  try { await r2.read(new Uint8Array(3)); } catch (e) { log.put('detached reader ' + String(e)); }
  try { await r2.closed; } catch (e) { log.put('released closed ' + String(e)); }
  try { await r2.cancel(); } catch (e) { log.put('released cancel ' + String(e)); }
  r2.releaseLock();
  const plain = new ReadableStream<number>();
  try { plain.getReader({ mode: 'byob' }); } catch (e) { log.put('not bytes ' + String(e)); }
  const locked = new ReadableStream({ type: 'bytes' });
  locked.getReader();
  try { locked.getReader({ mode: 'byob' }); } catch (e) { log.put('locked ' + String(e)); }
  try { new ReadableStream({ type: 'bytes', autoAllocateChunkSize: 0 }); } catch (e) { log.put('zero size ' + String(e)); }
  return log.text();
}

// WPT: cancel with pending read(view); close() with pending read(view); closed stream reads.
export async function cancelAndClose(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({
    type: 'bytes',
    start(c: ReadableByteStreamController) { saved = c; },
    cancel(reason: unknown) { log.put('cancel ' + String(reason) + ' ' + String(saved!.byobRequest === null)); },
  });
  ticker(log, 8);
  const reader = stream.getReader({ mode: 'byob' });
  const pending = reader.read(new Uint8Array(4));
  pending.then(r => log.put('pending ' + String(r.done) + ' ' + show(r.value)));
  await null;
  const cancelled = reader.cancel('stop');
  cancelled.then(() => log.put('cancelled'));
  await cancelled;
  const after = await reader.read(new Uint8Array(3));
  log.put('after ' + String(after.done) + ' ' + show(after.value));
  let held: ReadableByteStreamController | undefined;
  const closing = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { held = c; } });
  const r2 = closing.getReader({ mode: 'byob' });
  const first = r2.read(new Uint8Array(4));
  const second = r2.read(new Uint8Array(6));
  await null;
  held!.close();
  held!.byobRequest!.respond(0);
  const f = await first;
  log.put('first ' + String(f.done) + ' ' + show(f.value));
  const s = await second;
  log.put('second ' + String(s.done) + ' ' + show(s.value));
  try { held!.close(); } catch (e) { log.put('close twice ' + String(e)); }
  try { held!.enqueue(new Uint8Array(1)); } catch (e) { log.put('enqueue closed ' + String(e)); }
  return log.text();
}

// DataView reads; enqueue() into a pending read(view) of a DataView.
export async function dataViews(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; c.enqueue(new Uint8Array([1, 2, 3])); } });
  ticker(log, 6);
  const reader = stream.getReader({ mode: 'byob' });
  const a = await reader.read(new DataView(new ArrayBuffer(8), 2, 4));
  const view = a.value!;
  log.put('a ' + String(view.byteOffset) + ' ' + String(view.byteLength) + ' ' + String(view.getUint16(0)) + ' ' + String(view.getUint8(2)));
  const pending = reader.read(new DataView(new ArrayBuffer(2)));
  saved!.enqueue(new Uint8Array([4, 5, 6]));
  const b = await pending;
  log.put('b ' + String(b.value!.byteLength) + ' ' + String(b.value!.getInt16(0, true)));
  saved!.close();
  const c = await reader.read(new DataView(new ArrayBuffer(4)));
  log.put('c ' + String(c.done) + ' ' + String(c.value!.byteLength));
  const d = await reader.read(new DataView(new ArrayBuffer(4)));
  log.put('d ' + String(d.done) + ' ' + String(d.value!.byteLength));
  return log.text();
}

// WPT: releaseLock() with pending read(view), read(view) on a second reader, respond().
export async function releaseWithPending(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; } });
  ticker(log, 8);
  const reader1 = stream.getReader({ mode: 'byob' });
  const p1 = reader1.read(new Uint8Array(16));
  p1.then(() => log.put('p1 ok'), (e: unknown) => log.put('p1 ' + String(e)));
  await null;
  const request = saved!.byobRequest!;
  reader1.releaseLock();
  const reader2 = stream.getReader({ mode: 'byob' });
  const p2 = reader2.read(new Uint8Array(4));
  const view = request.view as Uint8Array;
  view.set([1, 2, 3]);
  request.respond(3);
  log.put('request ' + String(saved!.byobRequest === null));
  const r = await p2;
  log.put('p2 ' + show(r.value));
  return log.text();
}

class Chunks { chunk = new Uint8Array([1, 2, 3]); }
// In a program with the BYOB part, enqueue transfers the chunk's buffer, as Node.js does.
export async function enqueueTransfers(): Promise<string> {
  const log = new Log();
  const held = new Chunks();
  const stream = new ReadableStream({
    type: 'bytes',
    start(c: ReadableByteStreamController) {
      c.enqueue(held.chunk);
      log.put('after ' + String(held.chunk.byteLength) + ' ' + String(held.chunk.buffer.detached));
      try { c.enqueue(held.chunk); } catch (e) { log.put('again ' + String(e)); }
      const whole = new Uint8Array(8);
      c.enqueue(whole.subarray(2, 4));
      log.put('whole ' + String(whole.byteLength));
    },
  });
  const reader = stream.getReader({ mode: 'byob' });
  const r = await reader.read(new Uint8Array(8));
  log.put('read ' + (r.value === undefined ? 'none' : r.value.join(' ') + '/' + String(r.value.buffer.byteLength)));
  return log.text();
}

// WPT: enqueue() discards the auto-allocated BYOB request; read() twice then enqueue() twice.
export async function enqueueDiscardsAuto(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({
    type: 'bytes',
    autoAllocateChunkSize: 8,
    start(c: ReadableByteStreamController) { saved = c; },
    pull(c: ReadableByteStreamController) { log.put('pull ' + String(c.byobRequest !== null)); },
  });
  ticker(log, 8);
  const reader = stream.getReader();
  const a = reader.read();
  const b = reader.read();
  await null; await null;
  const request = saved!.byobRequest!;
  saved!.enqueue(new Uint8Array([1, 2]));
  log.put('request ' + String(request.view === null) + ' ' + String(saved!.byobRequest === null));
  try { request.respond(1); } catch (e) { log.put('respond ' + String(e)); }
  saved!.enqueue(new Uint8Array([3]));
  log.put('a ' + show((await a).value));
  log.put('b ' + show((await b).value));
  return log.text();
}
`);
});

// Node.js fills whole elements: the bytes past the last whole one stay queued (or are queued),
// and closing in the middle of an element errors the stream.
test('BYOB reads into typed arrays of every kind settle in Node.js job order', async t => {
  await matchesNode(t, `/// <reference lib="es2024.arraybuffer" />
class Log { items: string[] = []; put(s: string): void { this.items.push(s); } text(): string { return this.items.join(','); } }
function attempt(log: Log, label: string, run: () => void): void {
  try { run(); } catch (e) { log.put(label + ' ' + String(e)); }
}

// Whole elements from enqueued chunks of odd sizes; the leftover bytes stay queued.
export async function typed(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; c.enqueue(new Uint8Array([1, 2, 3])); } });
  const reader = stream.getReader({ mode: 'byob' });
  const a = await reader.read(new Uint16Array(4));
  log.put('a ' + String(a.done) + ' ' + a.value!.join(' ') + ' ' + String(a.value!.length) + ' ' + String(a.value!.buffer.byteLength));
  const pending = reader.read(new Float64Array(new ArrayBuffer(24), 8, 2));
  pending.then(r => log.put('b ' + String(r.done) + ' ' + r.value!.join(' ') + ' ' + String(r.value!.byteOffset)));
  saved!.enqueue(new Uint8Array([0, 0, 0, 0, 0, 0, 0xf0, 0x3f, 0, 0, 0, 0]));
  await null;
  log.put('after 12');
  saved!.enqueue(new Uint8Array([0, 0, 0, 0x40, 9]));
  await pending;
  const c = await reader.read(new Int32Array(2));
  log.put('c ' + c.value!.join(' '));
  const big = reader.read(new BigInt64Array(1));
  saved!.enqueue(new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0x80]));
  const d = await big;
  log.put('d ' + d.value!.join(' '));
  const e = reader.read(new Int16Array(3));
  saved!.enqueue(new Uint8Array([0xff]));
  attempt(log, 'close', () => saved!.close());
  try { const r = await e; log.put('e ' + String(r.done) + ' ' + (r.value === undefined ? '-' : r.value.join(' '))); } catch (err) { log.put('e ' + String(err)); }
  return log.text();
}

// byobRequest views, respond with part of an element, and close at a whole element.
export async function requests(): Promise<string> {
  const log = new Log();
  let saved: ReadableByteStreamController | undefined;
  const stream = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; } });
  const reader = stream.getReader({ mode: 'byob' });
  const p = reader.read(new Uint32Array(new ArrayBuffer(16), 4, 3));
  await null;
  const request = saved!.byobRequest!;
  log.put('view ' + String(request.view!.byteOffset) + ' ' + String(request.view!.byteLength));
  (request.view as Uint8Array).set([1, 0, 0, 0, 2, 0]);
  request.respond(6);
  const r = await p;
  log.put('p ' + r.value!.join(' ') + ' ' + String(r.value!.length));
  const q = reader.read(new Uint32Array(2));
  await null;
  const second = saved!.byobRequest!;
  log.put('second ' + String(second.view!.byteLength) + ' ' + (second.view as Uint8Array).join(' '));
  (second.view as Uint8Array).set([3, 0]);
  second.respond(2);
  log.put('state ' + (saved!.byobRequest === null ? 'none' : 'some'));
  try { const s = await q; log.put('q ' + String(s.done) + ' ' + (s.value === undefined ? '-' : s.value.join(' '))); } catch (e) { log.put('q ' + String(e)); }
  const q2 = reader.read(new Uint32Array(2));
  await null;
  (saved!.byobRequest!.view as Uint8Array).set([4, 0]);
  saved!.byobRequest!.respond(2);
  (saved!.byobRequest!.view as Uint8Array).set([0, 0, 9]);
  saved!.byobRequest!.respond(3);
  attempt(log, 'close', () => saved!.close());
  log.put('third ' + (saved!.byobRequest === null ? 'none' : 'some'));
  try { const s = await q2; log.put('q2 ' + String(s.done) + ' ' + (s.value === undefined ? '-' : s.value.join(' ') + ' ' + String(s.value.length))); } catch (e) { log.put('q2 ' + String(e)); }
  try {
    const t = await reader.read(new Float32Array(3));
    log.put('t ' + String(t.done) + ' ' + (t.value === undefined ? '-' : String(t.value.length) + ' ' + String(t.value.buffer.byteLength)));
  } catch (e) { log.put('t ' + String(e)); }
  const u = reader.read(new Uint16Array(2));
  const partial = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; } });
  const r2 = partial.getReader({ mode: 'byob' });
  const v = r2.read(new Uint16Array(2));
  await null;
  (saved!.byobRequest!.view as Uint8Array).set([7]);
  saved!.byobRequest!.respond(1);
  attempt(log, 'partial close', () => saved!.close());
  try { const w = await v; log.put('v ' + String(w.done)); } catch (e) { log.put('v ' + String(e)); }
  try { const w = await u; log.put('u ' + String(w.done) + ' ' + (w.value === undefined ? '-' : String(w.value.length))); } catch (e) { log.put('u ' + String(e)); }
  return log.text();
}

// Errors before a read starts.
export async function errors(): Promise<string> {
  const log = new Log();
  const stream = new ReadableStream({ type: 'bytes' });
  const reader = stream.getReader({ mode: 'byob' });
  try { await reader.read(new Float64Array(0)); } catch (e) { log.put('zero ' + String(e)); }
  try { await reader.read(new Int8Array(new ArrayBuffer(0))); } catch (e) { log.put('empty buffer ' + String(e)); }
  const ok = reader.read(new Uint8ClampedArray(2));
  reader.releaseLock();
  try { await ok; } catch (e) { log.put('released ' + String(e)); }
  return log.text();
}
`);
});

test('random BYOB reads into typed arrays of every kind match Node.js', async t => {
  await matchesNode(t, `/// <reference lib="es2024.arraybuffer" />
// Random enqueues, responds and reads into views of every kind, against one byte stream at a time.
class Log { items: string[] = []; push(s: string): void { this.items.push(s); } }
let seed = 7;
function next(n: number): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor(seed / 65536) % n;
}
function bytes(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = next(256);
  return out;
}
function shown(done: boolean, kind: string, buffer: ArrayBufferLike, offset: number, length: number, text: string): string {
  return kind + ' ' + String(done) + ' ' + String(offset) + ' ' + String(length) + ' ' + String(buffer.byteLength) + ' ' + text;
}
async function read(reader: ReadableStreamBYOBReader, kind: number, log: Log): Promise<void> {
  const size = 1 + next(5);
  const lead = next(2);
  try {
    if (kind === 0) {
      const r = await reader.read(new Uint16Array(new ArrayBuffer(2 * (size + lead + 1)), 2 * lead, size));
      log.push(r.value === undefined ? 'u16 undefined' : shown(r.done, 'u16', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else if (kind === 1) {
      const r = await reader.read(new Int32Array(new ArrayBuffer(4 * (size + lead)), 4 * lead, size));
      log.push(r.value === undefined ? 'i32 undefined' : shown(r.done, 'i32', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else if (kind === 2) {
      const r = await reader.read(new Float64Array(size));
      log.push(r.value === undefined ? 'f64 undefined' : shown(r.done, 'f64', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else if (kind === 3) {
      const r = await reader.read(new BigUint64Array(size));
      log.push(r.value === undefined ? 'u64 undefined' : shown(r.done, 'u64', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else if (kind === 4) {
      const r = await reader.read(new Float32Array(new ArrayBuffer(4 * (size + lead)), 4 * lead));
      log.push(r.value === undefined ? 'f32 undefined' : shown(r.done, 'f32', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else if (kind === 5) {
      const r = await reader.read(new Int8Array(size));
      log.push(r.value === undefined ? 'i8 undefined' : shown(r.done, 'i8', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else if (kind === 6) {
      const r = await reader.read(new Uint8ClampedArray(size));
      log.push(r.value === undefined ? 'c8 undefined' : shown(r.done, 'c8', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else if (kind === 7) {
      const r = await reader.read(new Int16Array(size));
      log.push(r.value === undefined ? 'i16 undefined' : shown(r.done, 'i16', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else if (kind === 8) {
      const r = await reader.read(new Uint32Array(size));
      log.push(r.value === undefined ? 'u32 undefined' : shown(r.done, 'u32', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    } else {
      const r = await reader.read(new BigInt64Array(size));
      log.push(r.value === undefined ? 'i64 undefined' : shown(r.done, 'i64', r.value.buffer, r.value.byteOffset, r.value.length, r.value.join(' ')));
    }
  } catch (e) {
    log.push('error ' + String(e));
  }
}

export async function random(): Promise<string> {
  const log = new Log();
  for (let round = 0; round < 150; round++) {
    let saved: ReadableByteStreamController | undefined;
    const stream = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { saved = c; } });
    const reader = stream.getReader({ mode: 'byob' });
    const pending: Promise<void>[] = [];
    for (let step = 0; step < 12; step++) {
      const action = next(10);
      try {
        if (action < 3) {
          saved!.enqueue(bytes(1 + next(11)));
        } else if (action < 5) {
          const request = saved!.byobRequest;
          if (request !== null) {
            const view = request.view as Uint8Array;
            const n = Math.min(view.byteLength, 1 + next(6));
            view.set(bytes(n));
            request.respond(n);
            log.push('responded ' + String(n));
          }
        } else if (action < 8) {
          pending.push(read(reader, next(10), log));
        } else if (action === 8) {
          await null;
        } else if (next(4) === 0) {
          saved!.close();
          log.push('closed');
        }
      } catch (e) {
        log.push('threw ' + String(e));
      }
    }
    try {
      saved!.close();
    } catch (e) {
      log.push('end ' + String(e));
    }
    try {
      const request = saved!.byobRequest;
      if (request !== null) request.respond(0);
    } catch (e) {
      log.push('respond ' + String(e));
    }
    await Promise.all(pending);
    log.push('round ' + String(round));
  }
  let hash = 0;
  const text = log.items.join('\\n');
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) % 1000000007;
  return String(log.items.length) + ' ' + String(hash) + '\\n' + log.items.slice(0, 400).join('\\n');
}
`);
});

test('ReadableStream.from of class iterables and of streams settles in Node.js job order', async t => {
  // Node.js gets the iterator at once (running the class's method), then pulls with its next
  // and cancels with its return, given the reason.
  const typeRoots = fileURLToPath(new URL('../node_modules/@types', import.meta.url));
  const tsconfig = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true,
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022'], types: ['node'], typeRoots: [typeRoots] }, include: ['*.ts'] });
  await matchesNode(t, `const log: string[] = [];
function ticker(n: number): void { let p: Promise<void> = Promise.resolve(); for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.push('t' + String(k)); }); } }
class Countdown {
  constructor(private n: number) {}
  async *[Symbol.asyncIterator](): AsyncGenerator<number, void, undefined> {
    log.push('gen start');
    try { while (this.n > 0) yield this.n--; } finally { log.push('gen finally'); }
  }
}
class Letters {
  *[Symbol.iterator](): Generator<string, void, undefined> { log.push('letters start'); yield 'a'; yield 'b'; }
}
class Ticker {
  i = 0;
  async next(): Promise<IteratorResult<number, undefined>> {
    log.push('next ' + String(this.i));
    if (this.i < 3) return { done: false, value: this.i++ };
    return { done: true, value: undefined };
  }
  async return(value?: unknown): Promise<IteratorResult<number, undefined>> { log.push('return ' + String(value)); return { done: true, value: undefined }; }
}
class Ticks {
  [Symbol.asyncIterator](): Ticker { log.push('make ticker'); return new Ticker(); }
}
class Bare {
  async next(): Promise<IteratorResult<number, undefined>> { log.push('bare next'); return { done: false, value: 1 }; }
}
class BareTicks {
  [Symbol.asyncIterator](): Bare { return new Bare(); }
}
async function drain<T>(stream: ReadableStream<T>): Promise<string> {
  const out: string[] = [];
  const reader = stream.getReader();
  for (;;) { const r = await reader.read(); if (r.done) break; out.push(String(r.value)); }
  return out.join(',');
}
export async function run(): Promise<string> {
  const a = ReadableStream.from<number>(new Countdown(3));
  log.push('made a');
  const b = ReadableStream.from<string>(new Letters());
  log.push('made b');
  const c = ReadableStream.from<number>(new Ticks());
  log.push('made c');
  ticker(30);
  log.push(await drain(a), await drain(b), await drain(c));
  const d = ReadableStream.from<number>(new Ticks());
  const rd = d.getReader();
  log.push('first ' + String((await rd.read()).value));
  await rd.cancel('stop');
  log.push('cancelled');
  const e = ReadableStream.from<number>(new BareTicks()).getReader();
  log.push('bare ' + String((await e.read()).value));
  await e.cancel('x');
  log.push('bare cancelled');
  const inner = ReadableStream.from<number>(new Countdown(2));
  const outer = ReadableStream.from<number>(inner);
  log.push('inner locked ' + String(inner.locked));
  const ro = outer.getReader();
  log.push('outer ' + String((await ro.read()).value));
  ticker(10);
  await ro.cancel('why');
  log.push('done');
  return log.join('|');
}
`, undefined, { 'tsconfig.json': tsconfig });
});

test('sources, sinks and transformers with optional callbacks or of a union of classes', async t => {
  // An optional callback the object lacks is Node.js's no-op; one it has is read once.
  await matchesNode(t, `const log: string[] = [];
function ticker(n: number): void { let p: Promise<void> = Promise.resolve(); for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.push('t' + String(k)); }); } }
interface Source { start?: (c: ReadableStreamDefaultController<number>) => void; pull?: (c: ReadableStreamDefaultController<number>) => Promise<void>; }
function makeSource(n: number): Source {
  if (n === 0) return {};
  let i = 0;
  return { pull: async (c: ReadableStreamDefaultController<number>): Promise<void> => { log.push('pull ' + String(i)); if (i < n) c.enqueue(i++); else c.close(); } };
}
class Counter {
  i = 0;
  pull(c: ReadableStreamDefaultController<number>): void { log.push('counter pull'); if (this.i < 2) c.enqueue(this.i++); else c.close(); }
}
class Fixed {
  start(c: ReadableStreamDefaultController<number>): void { c.enqueue(7); c.close(); }
}
interface Sink { write?: (chunk: string) => void; close?: () => Promise<void>; }
interface Doubler { transform?: (chunk: number, c: TransformStreamDefaultController<number>) => void; }
async function drain(stream: ReadableStream<number>): Promise<void> {
  const reader = stream.getReader();
  for (;;) { const r = await reader.read(); if (r.done) break; log.push('v' + String(r.value)); }
}
export async function run(): Promise<string> {
  ticker(40);
  await drain(new ReadableStream<number>(makeSource(2)));
  const empty = new ReadableStream<number>(makeSource(0));
  empty.getReader().read().then(() => log.push('never'));
  await new Promise<void>(resolve => setTimeout(resolve, 1));
  log.push('empty waits');
  for (const n of [0, 1]) {
    const src: Counter | Fixed = n === 0 ? new Counter() : new Fixed();
    await drain(new ReadableStream<number>(src));
  }
  const sinks: Sink[] = [{ write: (chunk: string): void => { log.push('w ' + chunk); } }, { close: async (): Promise<void> => { log.push('closing'); } }];
  for (const sink of sinks) {
    const w = new WritableStream<string>(sink).getWriter();
    await w.write('a');
    await w.close();
  }
  const doublers: Doubler[] = [{ transform: (chunk: number, c: TransformStreamDefaultController<number>): void => { c.enqueue(chunk * 2); } }, {}];
  for (const d of doublers) {
    const t = new TransformStream<number, number>(d);
    const w = t.writable.getWriter();
    w.write(5);
    w.close();
    await drain(t.readable);
  }
  return log.join('|');
}
`);
});
