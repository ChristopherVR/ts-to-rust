// node:zlib compression and CompressionStream (native/src/host/zlib.rs, a port of the deflate of
// Node.js's bundled zlib, Chromium's fork): the compressed bytes must be Node.js's for every level,
// strategy, window and memory level, through the synchronous functions, the callback forms (whose
// callbacks must run when Node.js runs them) and CompressionStream (whose chunks must be Node.js's).
// Brotli compression (a port of the encoder of Node.js's bundled Brotli) must give Node.js's bytes
// for every quality and parameter, through brotliCompressSync, brotliCompress and
// CompressionStream('brotli'); scripts/brotli-compare.mjs checks far more inputs than these.
// Zstandard compression still fails at conversion; test/zlib-streams.test.mjs covers the stream
// classes.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

// Inputs the program generates itself (so neither side reads data files): random bytes, text from
// a small alphabet with runs, and repeated source text, sized from empty to past the window.
const INPUTS = `
let seed = 7;
function next(): number {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 4294967296;
}

function input(kind: number, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  if (kind === 0) {
    for (let i = 0; i < size; i++) bytes[i] = Math.floor(next() * 256);
  } else if (kind === 1) {
    const alphabet = 1 + Math.floor(next() * 20);
    let run = 0;
    let c = 0;
    for (let i = 0; i < size; i++) {
      if (run-- <= 0) {
        c = 97 + Math.floor(next() * alphabet);
        run = Math.floor(next() * 10);
      }
      bytes[i] = c;
    }
  } else {
    const words = ['export function ', 'const ', ' = ', 'return ', '(value: number)', ' {\\n', '}\\n', 'alpha', 'beta', '\\u00e9t\\u00e9 ', '; '];
    let at = 0;
    while (at < size) {
      const word = Buffer.from(words[Math.floor(next() * words.length)] ?? '', 'utf8');
      word.copy(bytes, at, 0, Math.min(word.length, size - at));
      at += word.length;
    }
  }
  return bytes;
}

const SIZES: number[] = [0, 1, 2, 3, 5, 100, 1000, 16383, 16384, 16385, 40000, 70000, 140000];
`;

// Option sets, each written as a literal in the program.
const OPTIONS = [
  '', '{ level: 0 }', '{ level: 1 }', '{ level: 2 }', '{ level: 3 }', '{ level: 4 }', '{ level: 5 }', '{ level: 7 }',
  '{ level: 8 }', '{ level: 9 }', '{ level: -1, memLevel: 9 }', '{ strategy: 1 }', '{ strategy: 2 }', '{ strategy: 3 }',
  '{ strategy: 4 }', '{ level: 0, memLevel: 1 }', '{ level: 9, windowBits: 9, memLevel: 1 }', '{ windowBits: 10, memLevel: 3 }',
  '{ level: 3, windowBits: 12 }', '{ level: 6, windowBits: 8 }', '{ level: constants.Z_BEST_COMPRESSION, strategy: constants.Z_FILTERED }',
];

test('node:zlib synchronous compression matches Node.js byte for byte', async t => {
  const calls = [];
  for (const [index, options] of OPTIONS.entries()) {
    const arg = options ? `, ${options}` : '';
    const fn = index % 3 === 0 ? 'deflateSync' : index % 3 === 1 ? 'deflateRawSync' : 'gzipSync';
    // gzip's smallest window is 9 bits.
    const safe = fn === 'gzipSync' && options.includes('windowBits: 8') ? 'deflateSync' : fn;
    calls.push(`    case ${index}: return ${safe}(data${arg});`);
    calls.push(`    case ${index + 100}: return ${safe === 'deflateSync' ? 'gzipSync' : 'deflateSync'}(data${arg.replace('windowBits: 8', 'windowBits: 9')});`);
  }
  await matchesNode(t, `
import { constants, crc32, deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
${INPUTS}
function compress(index: number, data: Buffer): Buffer {
  switch (index) {
${calls.join('\n')}
    default: return data;
  }
}

export function compressions(): string {
  const out: string[] = [];
  for (let option = 0; option < ${OPTIONS.length}; option++) {
    for (const extra of [0, 100]) {
      for (let kind = 0; kind < 3; kind++) {
        for (const size of SIZES) {
          const result = compress(option + extra, input(kind, size));
          out.push(result.length + ':' + crc32(result));
        }
      }
    }
  }
  return out.join(' ');
}

export function small(): string {
  return [deflateSync('hello hello hello').toString('base64'), gzipSync('').toString('base64'),
    deflateRawSync(new Uint8Array([1, 2, 3])).toString('base64'), gzipSync('x', { level: 9 }).toString('hex')].join(' ');
}
`);
});

test('node:zlib compression callbacks give Node.js bytes when Node.js runs them', async t => {
  await matchesNode(t, `
import { crc32, deflate, deflateRaw, gzip } from 'node:zlib';
${INPUTS}
class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}

export async function order(): Promise<string> {
  await Promise.resolve();
  const log = new Log();
  let finish = (): void => {};
  const finished = new Promise<void>(resolve => { finish = () => resolve(); });
  setImmediate(() => log.put('immediate'));
  deflate(Buffer.from('hello hello hello'), (error, result) => {
    if (error) throw error;
    log.put('deflate:' + result.toString('base64'));
    process.nextTick(() => log.put('tick-in'));
    Promise.resolve().then(() => log.put('micro-in'));
    gzip('nested', { level: 1 }, (error, result) => {
      if (error) throw error;
      log.put('nested:' + result.toString('hex'));
      // (Started last: Node.js's thread pool finishes two compressions at once in either order.)
      deflateRaw(input(0, 70000), { level: 0 }, (error, result) => {
        if (error === null) log.put('stored:' + result.length + ':' + crc32(result));
        finish();
      });
    });
  });
  Promise.resolve().then(() => log.put('micro'));
  process.nextTick(() => log.put('tick'));
  log.put('sync');
  await finished;
  return log.text;
}

export async function bytes(): Promise<string> {
  const out: string[] = [];
  for (let kind = 0; kind < 3; kind++) {
    for (const size of SIZES) {
      const data = input(kind, size);
      for (let level = 0; level < 3; level++) {
        const result = await new Promise<Buffer>((resolve, reject) => {
          if (level === 0) deflate(data, { level: 0 }, (error, result) => { if (error) reject(error); else resolve(result); });
          else if (level === 1) gzip(data, (error, result) => { if (error) reject(error); else resolve(result); });
          else deflateRaw(data, { level: 9, strategy: 3 }, (error, result) => { if (error) reject(error); else resolve(result); });
        });
        out.push(result.length + ':' + crc32(result));
      }
    }
  }
  return out.join(' ');
}
`);
});

test('CompressionStream gives Node.js chunks', async t => {
  await matchesNode(t, `
import { crc32 } from 'node:zlib';
${INPUTS}
type Format = 'gzip' | 'deflate' | 'deflate-raw';

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const sizes: string[] = [];
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    const value = result.value;
    const check = crc32(value);
    sizes.push(value.length + ':' + check);
  }
  return sizes.join(',');
}

function bytes(kind: number, size: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(input(kind, size));
}

async function compressed(format: Format, chunks: Uint8Array<ArrayBuffer>[], wait: boolean): Promise<string> {
  const stream = new CompressionStream(format);
  const writer = stream.writable.getWriter();
  const reading = drain(stream.readable);
  for (const chunk of chunks) {
    if (wait) await writer.write(chunk.slice());
    else writer.write(chunk.slice()).catch(() => {});
  }
  if (wait) await writer.close();
  else writer.close().catch(() => {});
  return await reading;
}

export async function streams(): Promise<string> {
  const out: string[] = [];
  const formats: Format[] = ['gzip', 'deflate', 'deflate-raw'];
  for (const format of formats) {
    for (let kind = 0; kind < 3; kind++) {
      out.push(await compressed(format, [bytes(kind, 5)], true));
      out.push(await compressed(format, [bytes(kind, 1000), bytes(kind, 20000), bytes(kind, 3)], true));
      out.push(await compressed(format, [bytes(kind, 1000), bytes(kind, 20000), bytes(kind, 3)], false));
      out.push(await compressed(format, [bytes(kind, 100000)], kind === 1));
      out.push(await compressed(format, [], true));
    }
  }
  return out.join(' | ');
}

export async function piped(): Promise<string> {
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('hello '.repeat(1000)));
      controller.enqueue(new TextEncoder().encode('world'));
      controller.close();
    },
  });
  const reader = source.pipeThrough(new CompressionStream('deflate')).pipeThrough(new DecompressionStream('deflate')).getReader();
  let text = '';
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    text += new TextDecoder().decode(result.value);
  }
  return text.length + ':' + text.slice(-11);
}
`);
});

// Brotli parameter sets, each written as a literal in the program: every quality (each picks its
// own hasher and block splitter), windows small enough for the other hashers, size hints that
// pick the large-input hashers, the modes, block sizes, literal context modeling off, distance
// parameters, values Node.js clamps or skips, and keys written as strings.
const BROTLI_PARAMS = [
  '', '{ params: {} }', ...Array.from({ length: 12 }, (_, quality) => `{ params: { [constants.BROTLI_PARAM_QUALITY]: ${quality} } }`),
  '{ params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_LGWIN]: 10 } }',
  '{ params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_LGWIN]: 16 } }',
  '{ params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: 2000000 } }',
  '{ params: { [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_SIZE_HINT]: 1048576 } }',
  '{ params: { [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_QUALITY]: 7 } }',
  '{ params: { [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_FONT, [constants.BROTLI_PARAM_QUALITY]: 10 } }',
  '{ params: { 1: 8, 3: 16, 4: true } }',
  '{ params: { 1: 8, 7: 2, 8: 24 } }',
  "{ params: { '1': 3, 2: -1, 5: 0 } }",
  '{ params: { 1: 2, 2: 30, 3: 99 } }',
  '{ params: { 1: 1, 2: 12 } }',
  '{ params: { 1: 99, 7: 3, 8: 4 } }',
  '{ params: { 1: 4.7, 4: false, 6: 0 } }',
  // Large windows: the window bits in the header, and the hashers H35, H55 and H65 past 24 bits.
  '{ params: { [constants.BROTLI_PARAM_LARGE_WINDOW]: true, [constants.BROTLI_PARAM_QUALITY]: 3, [constants.BROTLI_PARAM_LGWIN]: 30 } }',
  '{ params: { [constants.BROTLI_PARAM_LARGE_WINDOW]: 1, [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_LGWIN]: 26, [constants.BROTLI_PARAM_SIZE_HINT]: 2000000 } }',
  '{ params: { [constants.BROTLI_PARAM_LARGE_WINDOW]: true, [constants.BROTLI_PARAM_QUALITY]: 7, [constants.BROTLI_PARAM_LGWIN]: 28, [constants.BROTLI_PARAM_SIZE_HINT]: 1048576 } }',
  '{ params: { [constants.BROTLI_PARAM_LARGE_WINDOW]: true, [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_LGWIN]: 25 } }',
  '{ params: { 6: 1, 1: 11, 2: 20 } }',
  '{ params: { 6: 1, 1: 2, 2: 30 } }',
];

test('node:zlib synchronous Brotli compression matches Node.js byte for byte', async t => {
  const calls = BROTLI_PARAMS.map((options, index) => `    case ${index}: return brotliCompressSync(data${options ? `, ${options}` : ''});`);
  await matchesNode(t, `
import { brotliCompressSync, constants, crc32 } from 'node:zlib';
${INPUTS}
function compress(index: number, data: Buffer): Buffer {
  switch (index) {
${calls.join('\n')}
    default: return data;
  }
}

export function compressions(): string {
  const out: string[] = [];
  for (let option = 0; option < ${BROTLI_PARAMS.length}; option++) {
    for (let kind = 0; kind < 3; kind++) {
      for (const size of SIZES) {
        const result = compress(option, input(kind, size));
        out.push(result.length + ':' + crc32(result));
      }
    }
  }
  return out.join(' ');
}

export function small(): string {
  return [brotliCompressSync('hello hello hello').toString('base64'), brotliCompressSync('').toString('hex'), String(brotliCompressSync('x').length),
    brotliCompressSync(new Uint8Array([1, 2, 3]), { params: { [constants.BROTLI_PARAM_QUALITY]: 0 } }).toString('hex'),
    brotliCompressSync(Buffer.alloc(5), { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } }).toString('hex')].join(' ');
}
`);
});

test('node:zlib Brotli compression callbacks give Node.js bytes when Node.js runs them', async t => {
  await matchesNode(t, `
import { brotliCompress, constants, crc32 } from 'node:zlib';
${INPUTS}
class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}

export async function order(): Promise<string> {
  await Promise.resolve();
  const log = new Log();
  // (Its own log: Node.js's thread pool finishes operations running at once in any order.)
  const other = new Log();
  setImmediate(() => log.put('immediate'));
  brotliCompress(Buffer.from('hello hello hello'), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }, (error, result) => {
    if (error) throw error;
    log.put('brotli:' + result.toString('base64'));
    process.nextTick(() => log.put('tick-in'));
    Promise.resolve().then(() => log.put('micro-in'));
    brotliCompress('nested', { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } }, (error, result) => {
      if (error) throw error;
      log.put('nested:' + result.toString('hex'));
    });
  });
  brotliCompress(input(0, 300000), { params: { [constants.BROTLI_PARAM_QUALITY]: 2 } }, (error, result) => {
    if (error === null) other.put('random:' + result.length + ':' + crc32(result));
  });
  Promise.resolve().then(() => log.put('micro'));
  process.nextTick(() => log.put('tick'));
  log.put('sync');
  await new Promise<void>(resolve => setTimeout(resolve, 200));
  return log.text + '| ' + other.text;
}

export async function bytes(): Promise<string> {
  const out: string[] = [];
  for (let kind = 0; kind < 3; kind++) {
    for (const size of SIZES) {
      const data = input(kind, size);
      for (let variant = 0; variant < 3; variant++) {
        const result = await new Promise<Buffer>((resolve, reject) => {
          if (variant === 0) brotliCompress(data, (error, result) => { if (error) reject(error); else resolve(result); });
          else if (variant === 1) brotliCompress(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }, (error, result) => { if (error) reject(error); else resolve(result); });
          else brotliCompress(data, { params: { 1: 0, 2: 18 } }, (error, result) => { if (error) reject(error); else resolve(result); });
        });
        out.push(result.length + ':' + crc32(result));
      }
    }
  }
  return out.join(' ');
}
`);
});

test("CompressionStream('brotli') gives Node.js chunks", async t => {
  await matchesNode(t, `
import { crc32 } from 'node:zlib';
${INPUTS}
async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const sizes: string[] = [];
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    const value = result.value;
    sizes.push(value.length + ':' + crc32(value));
  }
  return sizes.join(',');
}

function bytes(kind: number, size: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(input(kind, size));
}

async function compressed(chunks: Uint8Array<ArrayBuffer>[], wait: boolean): Promise<string> {
  // @ts-ignore The DOM library's CompressionFormat leaves out 'brotli', which Node.js accepts.
  const stream = new CompressionStream('brotli');
  const writer = stream.writable.getWriter();
  const reading = drain(stream.readable);
  for (const chunk of chunks) {
    if (wait) await writer.write(chunk.slice());
    else writer.write(chunk.slice()).catch(() => {});
  }
  if (wait) await writer.close();
  else writer.close().catch(() => {});
  return await reading;
}

export async function streams(): Promise<string> {
  const out: string[] = [];
  for (let kind = 0; kind < 3; kind++) {
    out.push(await compressed([bytes(kind, 5)], true));
    out.push(await compressed([bytes(kind, 1000), bytes(kind, 70000), bytes(kind, 3)], true));
    out.push(await compressed([bytes(kind, 1000), bytes(kind, 20000), bytes(kind, 3)], false));
    out.push(await compressed([bytes(kind, 140000)], kind === 1));
    out.push(await compressed([], true));
  }
  return out.join(' | ');
}

export async function piped(): Promise<string> {
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('hello '.repeat(1000)));
      controller.enqueue(new TextEncoder().encode('world'));
      controller.close();
    },
  });
  // @ts-ignore The DOM library's CompressionFormat leaves out 'brotli', which Node.js accepts.
  const reader = source.pipeThrough(new CompressionStream('brotli')).pipeThrough(new DecompressionStream('deflate')).getReader();
  try {
    await reader.read();
    return 'read';
  } catch (error) {
    return error instanceof Error ? error.name + ':' + error.message : 'other';
  }
}
`);
});

test('compression forms that are not supported fail at conversion', async t => {
  await rejects(t, [
    ['a Brotli quality known at run time', "import { brotliCompressSync, constants } from 'node:zlib'; export function f(quality: number): number { return brotliCompressSync('x', { params: { [constants.BROTLI_PARAM_QUALITY]: quality } }).length; }",
      /Brotli parameter's value must be a number or boolean literal/u],
    ['a Brotli parameter Node.js does not know', "import { brotliCompressSync } from 'node:zlib'; export function f(): number { return brotliCompressSync('x', { params: { 9: 1 } }).length; }",
      /9 is not a valid Brotli parameter/u],
    ['a Brotli parameter given twice', "import { brotliCompressSync, constants } from 'node:zlib'; export function f(): number { return brotliCompressSync('x', { params: { [constants.BROTLI_PARAM_QUALITY]: 1, 1: 2 } }).length; }",
      /given twice/u],
    ['literal context modeling out of range', "import { brotliCompressSync } from 'node:zlib'; export function f(): number { return brotliCompressSync('x', { params: { 4: 2 } }).length; }",
      /must be 0 or 1/u],
    ['a Brotli option other than params', "import { brotliCompressSync } from 'node:zlib'; export function f(): number { return brotliCompressSync('x', { chunkSize: 1024 } as {}).length; }",
      /supports the params option/u],
    ['a level out of range', "import { deflateSync } from 'node:zlib'; export function f(): number { return deflateSync('x', { level: 10 }).length; }",
      /level option of deflateSync must be an integer from -1 to 9/u],
    ['a gzip window of 8 bits', "import { gzipSync } from 'node:zlib'; export function f(): number { return gzipSync('x', { windowBits: 8 }).length; }",
      /from 9 to 15/u],
    ['a level known at run time', "import { deflateSync } from 'node:zlib'; export function f(level: number): number { return deflateSync('x', { level }).length; }",
      /level, windowBits, memLevel and strategy|number literal/u],
    ['a dictionary', "import { deflateSync } from 'node:zlib'; export function f(): number { return deflateSync('x', { dictionary: Buffer.from('x') } as {}).length; }",
      /object literal|supports the options/u],
    ['a CompressionStream format outside the formats', "export function f(format: 'gzip' | 'zip'): void {\n  // @ts-ignore Node.js's format\n  new CompressionStream(format);\n}",
      /CompressionStream takes a format/u],
  ]);
});

// zlib's input may be a DataView (src/host-node.d.ts): Node.js compresses the bytes it views.
test('node:zlib takes a DataView as its data', async t => {
  await matchesNode(t, `
import { brotliCompressSync, brotliDecompressSync, crc32, deflate, deflateSync, gunzipSync, gzipSync, inflate, inflateSync } from 'node:zlib';
export function views(): string {
  const bytes = new Uint8Array([104, 101, 108, 108, 111, 32, 104, 101, 108, 108, 111, 33]);
  const view = new DataView(bytes.buffer, 2, 8);
  const packed = deflateSync(view);
  const copy = new Uint8Array(packed);
  const back = inflateSync(new DataView(copy.buffer));
  const g = gunzipSync(gzipSync(view));
  const b = brotliDecompressSync(brotliCompressSync(view));
  return [packed.toString('base64'), back.toString(), g.toString(), b.toString(), String(crc32(view)), String(crc32(new DataView(bytes.buffer)))].join(' ');
}
export async function callbacks(): Promise<string> {
  const bytes = new Uint8Array([104, 101, 108, 108, 111, 32, 104, 101, 108, 108, 111, 33]);
  const view = new DataView(bytes.buffer, 2, 8);
  const packed = await new Promise<Uint8Array>((resolve, reject) => deflate(view, (error, result) => { if (error) reject(error); else resolve(new Uint8Array(result)); }));
  const back = await new Promise<string>((resolve, reject) => inflate(new DataView(packed.buffer), (error, result) => { if (error) reject(error); else resolve(result.toString()); }));
  return back;
}
`);
});
