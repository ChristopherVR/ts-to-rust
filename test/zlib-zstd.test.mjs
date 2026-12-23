// node:zlib Zstandard (native/src/host/zlib.rs): Node.js's bundled zstd 1.5.7, the C library
// built by zstd-sys as Node.js builds it and driven as Node.js drives it, so zstdCompressSync,
// zstdCompress, zstdDecompressSync and zstdDecompress give Node.js's bytes, errors and callback
// timing. scripts/zstd-compare.mjs checks far more inputs and parameters than these.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesNode, workspace } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

// Inputs the program generates itself, from a fixed seed: random bytes, text from a small
// alphabet with runs, and repeated source text, sized from empty to past several output chunks.
const INPUTS = `
let seed = 11;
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

const SIZES: number[] = [0, 1, 3, 100, 1000, 16383, 16384, 16385, 40000, 140000, 300000];
`;

// An error as the program sees it: name, message, code, errno, string and own keys.
const SHOW = "[String(e.name), String(e.message), String(e.code), String(e.errno), String(e), JSON.stringify(Object.keys(e))].join('/')";
// The same for the error of a callback (\`error\`), with whether a result came with it.
const SHOW_CALLBACK = "[error.name, error.message, String((error as NodeJS.ErrnoException).code), String((error as NodeJS.ErrnoException).errno), String(error), result === undefined ? 'no result' : 'a result'].join('/')";

// Option sets, each written as a literal in the program.
const OPTIONS = [
  '', '{}', '{ params: {} }', '{ params: { [constants.ZSTD_c_compressionLevel]: 1 } }',
  '{ params: { [constants.ZSTD_c_compressionLevel]: -5 } }', '{ params: { [constants.ZSTD_c_compressionLevel]: -1 } }',
  '{ params: { [constants.ZSTD_c_compressionLevel]: 9, [constants.ZSTD_c_checksumFlag]: true } }',
  '{ params: { [constants.ZSTD_c_compressionLevel]: 19 } }', '{ params: { 100: 22, 101: 20 } }',
  '{ params: { [constants.ZSTD_c_compressionLevel]: 40 } }',
  '{ params: { [constants.ZSTD_c_strategy]: constants.ZSTD_btultra2, [constants.ZSTD_c_windowLog]: 17 } }',
  '{ params: { [constants.ZSTD_c_strategy]: constants.ZSTD_lazy, [constants.ZSTD_c_contentSizeFlag]: false } }',
  '{ params: { [constants.ZSTD_c_nbWorkers]: 2, [constants.ZSTD_c_compressionLevel]: 5 } }',
  '{ params: { [constants.ZSTD_c_enableLongDistanceMatching]: 1, [constants.ZSTD_c_windowLog]: 24 } }',
  "{ params: { '160': 0, [constants.ZSTD_c_minMatch]: 6, [constants.ZSTD_c_hashLog]: 12, [constants.ZSTD_c_chainLog]: 14, [constants.ZSTD_c_searchLog]: 3 } }",
  '{ params: { 10: 1 } }', '{ params: { 130: 2000 } }', '{ pledgedSrcSize: 5 }',
];

test('zstdCompressSync matches Node.js byte for byte', async t => {
  const calls = OPTIONS.map((options, index) => `    case ${index}: return zstdCompressSync(data${options ? `, ${options}` : ''});`);
  await matchesNode(t, `
import { zstdCompressSync, zstdDecompressSync, constants, crc32 } from 'node:zlib';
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
    for (let kind = 0; kind < 3; kind++) {
      for (const size of SIZES) {
        const data = input(kind, size);
        const result = compress(option, data);
        out.push(result.length + ':' + crc32(result));
        // Magicless frames (ZSTD_c_format 1) do not decompress.
        if (option !== 15 && !zstdDecompressSync(result).equals(data)) out.push('round trip failed');
      }
    }
  }
  return out.join(' ');
}

export function small(): string {
  return [zstdCompressSync('hello hello hello').toString('base64'), zstdCompressSync('').toString('hex'),
    zstdCompressSync(new Uint8Array([1, 2, 3]), { params: { [constants.ZSTD_c_checksumFlag]: 1 } }).toString('hex'),
    zstdCompressSync(new Uint8Array(new ArrayBuffer(4)), { params: { [constants.ZSTD_c_compressionLevel]: constants.ZSTD_CLEVEL_DEFAULT } }).toString('hex'),
    zstdCompressSync(Buffer.alloc(70000, 'ab'), { params: { [constants.ZSTD_c_dictIDFlag]: 0, 200: 0 } }).toString('hex')].join(' ');
}
`);
});

test('zstdCompress callbacks give Node.js bytes when Node.js runs them', async t => {
  await matchesNode(t, `
import { zstdCompress, zstdDecompressSync, constants, crc32 } from 'node:zlib';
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
  zstdCompress(Buffer.from('hello hello hello'), { params: { [constants.ZSTD_c_compressionLevel]: 5 } }, (error, result) => {
    if (error) throw error;
    log.put('zstd:' + result.toString('base64'));
    process.nextTick(() => log.put('tick-in'));
    Promise.resolve().then(() => log.put('micro-in'));
    zstdCompress('nested', (error, result) => {
      if (error) throw error;
      log.put('nested:' + result.toString('hex'));
    });
  });
  zstdCompress(input(0, 300000), { params: { [constants.ZSTD_c_compressionLevel]: 1 } }, (error, result) => {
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
      for (let variant = 0; variant < 4; variant++) {
        const result = await new Promise<Buffer>((resolve, reject) => {
          if (variant === 0) zstdCompress(data, (error, result) => { if (error) reject(error); else resolve(result); });
          else if (variant === 1) zstdCompress(data, { params: { [constants.ZSTD_c_compressionLevel]: 12, [constants.ZSTD_c_checksumFlag]: true } }, (error, result) => { if (error) reject(error); else resolve(result); });
          else if (variant === 2) zstdCompress(data, { params: { 100: -3 } }, (error, result) => { if (error) reject(error); else resolve(result); });
          else zstdCompress(data, { params: { [constants.ZSTD_c_nbWorkers]: 2, [constants.ZSTD_c_jobSize]: 524288 } }, (error, result) => { if (error) reject(error); else resolve(result); });
        });
        out.push(result.length + ':' + crc32(result));
        if (!zstdDecompressSync(result).equals(data)) out.push('round trip failed');
      }
    }
  }
  return out.join(' ');
}

// A pledged size the input does not have fails the stream, through the callback.
export async function pledged(): Promise<string> {
  const data = input(1, 17);
  const out: string[] = [];
${[['data', 0], ['data', 3], ['data', 17], ['data', 18.7], ['input(0, 100000)', 100000]].map(([data, size]) => `  out.push(await new Promise<string>(resolve => zstdCompress(${data}, { pledgedSrcSize: ${size} }, (error, result?: Buffer) => {
    if (error) resolve(${SHOW_CALLBACK});
    else resolve(result === undefined ? 'none' : result.length + ':' + crc32(result));
  })));`).join('\n')}
  return out.join(' | ');
}
`);
});

test('zstd decompression matches Node.js, errors included', async t => {
  await matchesNode(t, `
import { zstdCompressSync, zstdDecompressSync, zstdDecompress, constants, crc32 } from 'node:zlib';
${INPUTS}
function inputs(): Buffer[] {
  const frame = zstdCompressSync(input(2, 50000), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  const small = zstdCompressSync('hello hello hello');
  const damaged = Buffer.from(frame);
  damaged[damaged.length - 2] = (damaged[damaged.length - 2] ?? 0) ^ 0xff;
  const body = Buffer.from(frame);
  body[200] = (body[200] ?? 0) ^ 0x55;
  const skippable = Buffer.from('502a4d1804000000abcdef01', 'hex');
  return [frame, small, frame.subarray(0, frame.length - 1), frame.subarray(0, 30), damaged, body,
    Buffer.concat([small, Buffer.from('xyz')]), Buffer.concat([small, Buffer.from('garbage garbage')]),
    Buffer.concat([small, small]), Buffer.concat([skippable, small]), Buffer.from('not zstd at all'), Buffer.alloc(0),
    zstdCompressSync(input(0, 40000)), zstdCompressSync(input(1, 200000), { params: { [constants.ZSTD_c_windowLog]: 20 } }),
    Buffer.concat([zstdCompressSync(input(1, 16384)), small]), zstdCompressSync('x', { params: { 10: 1 } })];
}

function describe(result: Buffer): string {
  return result.length + ':' + crc32(result);
}

export function sync(): string {
  const out: string[] = [];
  for (const data of inputs()) {
    try { out.push(describe(zstdDecompressSync(data))); } catch (e: any) { out.push(${SHOW}); }
    try { out.push(describe(zstdDecompressSync(data, { params: { [constants.ZSTD_d_windowLogMax]: 10 } }))); } catch (e: any) { out.push(${SHOW}); }
  }
  try { zstdDecompressSync('abc'); } catch (e: any) { out.push(${SHOW}); }
  return out.join(' ');
}

export async function callbacks(): Promise<string> {
  const out: string[] = [];
  for (const data of inputs()) {
    out.push(await new Promise<string>(resolve => zstdDecompress(data, (error, result?: Buffer) => {
      if (error) resolve(${SHOW_CALLBACK});
      else resolve(result === undefined ? 'none' : describe(result));
    })));
  }
  return out.join(' ');
}

class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}

export async function order(): Promise<string> {
  await Promise.resolve();
  const log = new Log();
  // (Their own logs: Node.js's thread pool finishes operations running at once in any order.)
  const failed = new Log();
  const small = new Log();
  const big = zstdCompressSync(input(1, 200000));
  zstdDecompress(big, (error, result) => {
    log.put(error === null ? 'big:' + result.length : error.message);
    process.nextTick(() => log.put('tick-in'));
  });
  zstdDecompress(Buffer.from('nope nope nope'), (error, result) => {
    if (error) failed.put('error:' + error.message);
    else failed.put('result:' + result.length);
  });
  zstdDecompress(zstdCompressSync('small'), { params: { [constants.ZSTD_d_windowLogMax]: 12 } }, (error, result) => {
    if (!error) small.put('small:' + result.toString());
  });
  Promise.resolve().then(() => log.put('micro'));
  process.nextTick(() => log.put('tick'));
  log.put('sync');
  await new Promise<void>(resolve => setTimeout(resolve, 200));
  return log.text + '| ' + failed.text + '| ' + small.text;
}
`);
});

test('zstd parameters the library refuses throw as in Node.js', async t => {
  await matchesNode(t, `
import { zstdCompressSync, zstdCompress, zstdDecompressSync, zstdDecompress, constants } from 'node:zlib';
${INPUTS}
export function sync(): string {
  const out: string[] = [];
  const attempts: (() => Buffer)[] = [
    () => zstdCompressSync('x', { params: { [constants.ZSTD_c_windowLog]: 5 } }),
    () => zstdCompressSync('x', { params: { [constants.ZSTD_c_windowLog]: 32 } }),
    () => zstdCompressSync('x', { params: { [constants.ZSTD_c_strategy]: 10 } }),
    () => zstdCompressSync('x', { params: { [constants.ZSTD_c_strategy]: 0 } }),
    () => zstdCompressSync('x', { params: { 99: 1 } }),
    () => zstdCompressSync('x', { params: { [constants.ZSTD_c_nbWorkers]: 1000 } }),
    () => zstdCompressSync('x', { params: { [constants.ZSTD_c_enableLongDistanceMatching]: 3 } }),
    () => zstdCompressSync('x', { params: { 10: 2 } }),
    () => zstdCompressSync('x', { params: { [constants.ZSTD_c_compressionLevel]: -200000 } }),
    () => zstdCompressSync('x', { params: { [constants.ZSTD_c_minMatch]: 2.9 } }),
    () => zstdDecompressSync(zstdCompressSync('x'), { params: { [constants.ZSTD_d_windowLogMax]: 5 } }),
    () => zstdDecompressSync(zstdCompressSync('x'), { params: { 0: 1 } }),
  ];
  for (const attempt of attempts) {
    try { out.push(attempt().toString('hex')); } catch (e: any) { out.push(${SHOW}); }
  }
  return out.join(' | ');
}

// The callback forms throw at once, without calling back.
export async function callbacks(): Promise<string> {
  const out: string[] = [];
  try {
    zstdCompress('x', { params: { [constants.ZSTD_c_hashLog]: 1 } }, () => out.push('called back'));
  } catch (e: any) {
    out.push(${SHOW});
  }
  try {
    zstdDecompress('x', { params: { 50: 1 } }, () => out.push('called back'));
  } catch (e: any) {
    out.push(${SHOW});
  }
  await new Promise<void>(resolve => setTimeout(resolve, 50));
  return out.join(' | ');
}
`);
});

test('zstd forms that are not supported fail at conversion', async t => {
  await rejects(t, [
    // (The stream classes compile: see test/zlib-streams.test.mjs.)
    ['a zstd stream class with a level known at run time', "import { createZstdCompress, constants } from 'node:zlib'; export function f(level: number): boolean { return createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: level } }).write('x'); }",
      /zstd parameter's value must be/u],
    ['a zstd decompression stream class with chunkSize', "import { createZstdDecompress } from 'node:zlib'; export function f(): boolean { return createZstdDecompress({ chunkSize: 1024 } as never).write('x'); }",
      /supports the options params and pledgedSrcSize/u],
    ['a level known at run time', "import { zstdCompressSync, constants } from 'node:zlib'; export function f(level: number): number { return zstdCompressSync('x', { params: { [constants.ZSTD_c_compressionLevel]: level } }).length; }",
      /zstd parameter's value must be a number or boolean literal/u],
    ['a parameter Node.js does not know', "import { zstdCompressSync } from 'node:zlib'; export function f(): number { return zstdCompressSync('x', { params: { 1000: 1 } }).length; }",
      /1000 is not a valid zstd parameter/u],
    ['a decompression parameter past ZSTD_d_windowLogMax', "import { zstdDecompressSync } from 'node:zlib'; export function f(data: Buffer): number { return zstdDecompressSync(data, { params: { 101: 1 } }).length; }",
      /101 is not a valid zstd parameter/u],
    ['a parameter key that is not an integer', "import { zstdCompressSync } from 'node:zlib'; export function f(): number { return zstdCompressSync('x', { params: { '100.5': 1 } }).length; }",
      /100.5 is not a valid zstd parameter/u],
    ['a string parameter value', "import { zstdCompressSync } from 'node:zlib'; export function f(): number { return zstdCompressSync('x', { params: { 100: '3' as unknown as number } }).length; }",
      /zstd parameter's value must be a number or boolean literal/u],
    ['a negative pledged size', "import { zstdCompressSync } from 'node:zlib'; export function f(): number { return zstdCompressSync('x', { pledgedSrcSize: -1 }).length; }",
      /may not be negative/u],
    ['long distance matching turned off', "import { zstdCompressSync, constants } from 'node:zlib'; export function f(): number { return zstdCompressSync('x', { params: { [constants.ZSTD_c_enableLongDistanceMatching]: 2 } }).length; }",
      /ZSTD_c_enableLongDistanceMatching 2/u],
    ['a stream option', "import { zstdCompressSync } from 'node:zlib'; export function f(): number { return zstdCompressSync('x', { chunkSize: 1024 } as {}).length; }",
      /supports the options params and pledgedSrcSize/u],
    ['a zstd CompressionStream', "export function f(): void {\n  // @ts-ignore Not a format Node.js 24 knows\n  new CompressionStream('zstd');\n}",
      /CompressionStream takes a format/u],
    ['a zstd DecompressionStream', "export function f(): void {\n  // @ts-ignore Not a format Node.js 24 knows\n  new DecompressionStream('zstd');\n}",
      /DecompressionStream takes a format/u],
  ]);
});

test('--target browser rejects Zstandard, which on wasm32 needs Node.js', t => {
  const space = workspace(t, ['--target', 'browser']);
  space.write('entry.ts', `import { zstdCompressSync } from 'node:zlib';
export function pack(): number { return zstdCompressSync('x').length; }`);
  const result = space.compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /zstdCompressSync of node:zlib is not available with --target browser/u);
});

test('--target browser rejects the Zstandard stream classes too', t => {
  const space = workspace(t, ['--target', 'browser']);
  space.write('entry.ts', `import { createZstdCompress } from 'node:zlib';
export function pack(): boolean { return createZstdCompress().write('x'); }`);
  const result = space.compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /createZstdCompress of node:zlib is not available with --target browser/u);
});
