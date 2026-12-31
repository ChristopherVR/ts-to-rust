// Programs compiled to wasm32 behave as Node.js runs them, in Node.js and in a browser: the event
// loop yields to the host while it waits, timers and the clock come from the host, and console
// output goes to the host console (see docs/generated-code.md#webassembly).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { httpFixture, workspace } from './support/host.mjs';
import { compareWasm } from './support/wasm.mjs';

test('wasm32: generated integer, byte and UTF-16 loops match Node in both hosts', async t => {
  const loops = readFileSync(new URL('../scripts/bench/loops.ts', import.meta.url), 'utf8');
  await compareWasm(t, loops.replace(/^export /gmu, '') + `
const scratch = new Uint32Array(8);
function rotate(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}
function mixed(seed: number): number {
  for (let i = 0; i < 4; i++) scratch[i] = seed + i;
  for (let i = 4; i < 8; i++) scratch[i] = rotate(scratch[i - 4]!, i);
  return scratch[7]!;
}
export async function main(): Promise<string> {
  const text = '\\n<文\\n\\n😀\\ud800\\n<\\n';
  const data = new Uint8Array(70000).fill(255);
  data[0] = 0;
  data[65536] = 128;
  return [byteSum(data), squareSum(data), differences(data), highBytes(data),
    histogram(data), hash(data), rolling(data), textHash(text), lineCount(text),
    lineStarts(text), mixed(-1), mixed(4294967295)].join(',');
}
`, 'main');
});

test('wasm32: promise jobs, microtasks and timers run in Node.js order', async t => {
  await compareWasm(t, `
const sleep = (ms: number): Promise<void> => new Promise<void>(resolve => { setTimeout(resolve, ms); });

async function worker(name: string, delay: number): Promise<string> {
  console.log(\`start \${name}\`);
  await sleep(delay);
  console.log(\`after sleep \${name}\`);
  await Promise.resolve();
  return \`\${name}:\${delay}\`;
}

export async function main(): Promise<string> {
  const started = Date.now();
  const t0 = performance.now();
  setTimeout(() => console.log('timeout 0'), 0);
  setTimeout(() => console.log('timeout 5'), 5);
  queueMicrotask(() => console.log('microtask'));
  Promise.resolve().then(() => console.log('then 1')).then(() => console.log('then 2'));
  console.log('sync');
  const results = await Promise.all([worker('a', 20), worker('b', 10)]);
  console.log(results.join(','));
  const elapsed = performance.now() - t0;
  console.log(elapsed >= 19 ? 'waited' : \`too fast \${elapsed}\`);
  console.log(Date.now() - started >= 19 ? 'clock ok' : 'clock wrong');
  const r = Math.random();
  console.log(r >= 0 && r < 1 ? 'random ok' : 'random wrong');
  return 'done';
}
`, 'main');
});

test('wasm32: intervals, cleared timers and console.error keep their order', async t => {
  await compareWasm(t, `
class Counter {
  count = 0;
  interval = 0;
}

export async function ticks(): Promise<string> {
  const counter = new Counter();
  console.group('timers');
  const args: (string | symbol | number)[] = ['job %s %d', Symbol('ticks'), 4];
  console.log(...args);
  console.log('start %i %j', counter.count, false, ...['ready', 'now']);
  const cancelled = setTimeout(() => console.log('never'), 3);
  clearTimeout(cancelled);
  await new Promise<void>(resolve => {
    counter.interval = setInterval(() => {
      counter.count += 1;
      console.log(\`tick \${counter.count}\`);
      if (counter.count === 2) console.error('halfway');
      if (counter.count === 4) {
        clearInterval(counter.interval);
        resolve();
      }
    }, 4);
  });
  console.groupEnd();
  setTimeout(() => console.log('after the interval'), 1);
  return \`ticks \${counter.count}\`;
}
`, 'ticks');
});

test('wasm32: an async export that rejects returns its error', async t => {
  await compareWasm(t, `
export async function fails(): Promise<string> {
  await new Promise<void>(resolve => { setTimeout(resolve, 2); });
  console.log('about to throw');
  throw new RangeError('out of range after a timer');
}
`, 'fails');
});

test('wasm32: a synchronous export returns, and the host runs the work it started', async t => {
  await compareWasm(t, `
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
async function work(name: string): Promise<string> { console.log('begin', name); await wait(5); return name.toUpperCase(); }
export function run(): string {
  work('a').then(name => { console.log('then', name); setTimeout(() => console.log('last'), 5); });
  Promise.reject(new Error('handled')).catch((error: Error) => console.log('caught', error.message));
  console.log('body');
  if (Date.now() < 0) throw new Error('never');
  return 'sync';
}
`, 'run', { sync: true });
});

test('wasm32: the async pipeline example', async t => {
  const source = readFileSync(new URL('../examples/async-pipeline/ts/pipeline.ts', import.meta.url), 'utf8');
  await compareWasm(t, source, 'runPipeline');
});

// The wasm32 build calls the host's own fetch: Node.js's undici, then Chromium's (cross-origin, so
// the results compared are those CORS lets a page see).
test('wasm32: fetch, Response and Headers use the host fetch', async t => {
  const base = await httpFixture(t);
  await compareWasm(t, `const BASE = ${JSON.stringify(base)};
async function failure(run: () => Promise<Response>): Promise<string> {
  try {
    const response = await run();
    return 'status ' + String(response.status);
  } catch (error) {
    return String(error);
  }
}
export async function main(): Promise<string> {
  const text = await fetch(BASE + '/text');
  const copy = text.clone();
  console.log(String(copy.type === text.type), String(copy.bodyUsed), await copy.text(), String(text.bodyUsed), Response.error().type);
  const made = Response.json({ok: true, id: 7}, {status: 201});
  console.log(String(made.status), String(made.headers.get('content-type')), await made.text());
  console.log(String(text.status), String(text.ok), String(text.redirected), String(text.headers.get('x-a')),
    String(text.headers.has('x-missing')), String(text.bodyUsed));
  console.log('[' + await text.text() + ']', String(text.bodyUsed));
  const redirected = await fetch(new URL('/redirect', BASE));
  console.log(String(redirected.redirected), String(redirected.url === BASE + '/text'));
  const missing = await fetch(BASE + '/missing');
  console.log(String(missing.status), String(missing.ok), await missing.text());
  console.log(Array.from(new Uint8Array(await (await fetch(BASE + '/bytes')).arrayBuffer())).join(','));
  const compressed = await (await fetch(BASE + '/gzip')).text();
  console.log(String(compressed.length));
  const headers = new Headers({ 'x-custom': 'one' });
  headers.append('X-Custom', 'two');
  console.log(await (await fetch(BASE + '/echo', { method: 'POST', headers, body: 'h\\u00e9llo' })).text());
  console.log(await (await fetch(BASE + '/echo', { method: 'PUT', body: new Uint8Array([1, 2, 255]) })).text());
  console.log(await (await fetch(BASE + '/echo', { method: 'POST', body: new URLSearchParams('a=1&b=x y') })).text());
  console.log(await failure(() => fetch('http://127.0.0.1:9/')));
  console.log(await failure(() => fetch(BASE + '/echo', { body: 'x' })));
  const controller = new AbortController();
  const pending = fetch(BASE + '/slow', { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  console.log(await failure(() => pending));
  const doFetch: typeof fetch = globalThis.fetch.bind(globalThis);
  const data = await (await doFetch(BASE + '/json', { credentials: 'omit', referrerPolicy: 'no-referrer' })).json() as { name: string; items: number[] };
  console.log(data.name, data.items.join('|'));
  const reader = (await fetch(BASE + '/bytes')).body?.getReader();
  if (reader) {
    const { done, value } = await reader.read();
    console.log(String(done), done ? '-' : Array.from(value).join(','));
  }
  const blob = await (await fetch(BASE + '/text')).blob();
  console.log(blob.type, String(blob.size));
  return 'done';
}
`, 'main');
});

// Web Crypto's random source on wasm32 is the host's `crypto.getRandomValues`.
test('wasm32: getRandomValues, randomUUID and generated keys use the host random source', async t => {
  await compareWasm(t, `
export async function main(): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(65536));
  const words = new Uint32Array(64);
  crypto.getRandomValues(words);
  const seen = new Uint8Array(256);
  let distinct = 0;
  for (const b of bytes) {
    if (seen[b] === 0) distinct += 1;
    seen[b] = 1;
  }
  console.log(String(bytes.length), distinct > 200 ? 'bytes vary' : 'bytes repeat', words.some(w => w !== 0) ? 'words set' : 'words zero');
  try {
    const large = new Uint8Array(65537);
    crypto.getRandomValues(large);
  } catch (error) {
    console.log((error as Error).name);
  }
  const ids: string[] = [crypto.randomUUID(), crypto.randomUUID()];
  const shape = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  console.log(String(ids.every(id => shape.test(id))), String(ids[0] !== ids[1]));
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const other = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  const otherRaw = new Uint8Array(await crypto.subtle.exportKey('raw', other));
  console.log(String(raw.length), String(raw.some((b, i) => b !== otherRaw[i])));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('secret'));
  const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed);
  return new TextDecoder().decode(opened);
}
`, 'main');
});

// node:crypto's randomBytes and randomUUID on wasm32 also draw from the host's
// `crypto.getRandomValues` (chunked past its 65,536-byte limit).
test('wasm32: node:crypto randomBytes and randomUUID use the host random source', async t => {
  await compareWasm(t, `
import { randomBytes, randomUUID } from 'node:crypto';

export async function main(): Promise<string> {
  const big = randomBytes(70000);
  const seen = new Uint8Array(256);
  let distinct = 0;
  let tailSet = false;
  for (let i = 0; i < big.length; i++) {
    const b = big[i]!;
    if (seen[b] === 0) distinct += 1;
    seen[b] = 1;
    if (i >= 65536 && b !== 0) tailSet = true;
  }
  console.log(String(big.length), distinct > 200 ? 'bytes vary' : 'bytes repeat', tailSet ? 'tail set' : 'tail zero');
  console.log(String(randomBytes(0).length));
  const ids: string[] = [randomUUID(), randomUUID()];
  const shape = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  return String(ids.every(id => shape.test(id))) + ' ' + String(ids[0] !== ids[1]);
}
`, 'main');
});

// File I/O on wasm32 is Node.js's own node:fs (process.getBuiltinModule), so results and error
// messages are Node.js's. A page has no file system: --target browser rejects node:fs.
test('wasm32: node:fs and node:fs/promises use the Node.js host', async t => {
  await compareWasm(t, `
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync, renameSync } from 'node:fs';
import { readFile, writeFile, stat } from 'node:fs/promises';

function failure(run: () => void): string {
  try {
    run();
    return 'no error';
  } catch (error) {
    return (error as Error).name + ': ' + (error as Error).message;
  }
}

export async function main(): Promise<string> {
  rmSync('wasm-files', { recursive: true, force: true });
  console.log(String(existsSync('wasm-files')));
  mkdirSync('wasm-files/nested', { recursive: true });
  writeFileSync('wasm-files/a.txt', 'h\\u00e9llo');
  appendFileSync('wasm-files/a.txt', ' world');
  writeFileSync('wasm-files/b.bin', new Uint8Array([0, 1, 255]));
  console.log(readFileSync('wasm-files/a.txt', 'utf8'), readFileSync('wasm-files/b.bin').join(','));
  console.log(readdirSync('wasm-files').sort().join(','));
  const info = statSync('wasm-files/a.txt');
  console.log(String(info.isFile()), String(info.isDirectory()), String(info.size));
  renameSync('wasm-files/b.bin', 'wasm-files/c.bin');
  console.log(String(existsSync('wasm-files/b.bin')), String(existsSync('wasm-files/c.bin')));
  console.log(failure(() => { readFileSync('wasm-files/missing.txt'); }));
  console.log(failure(() => mkdirSync('wasm-files/nested')));
  await writeFile('wasm-files/p.txt', 'promised');
  console.log(await readFile('wasm-files/p.txt', 'utf8'), String((await stat('wasm-files/nested')).isDirectory()));
  try {
    await readFile('wasm-files/none.txt');
  } catch (error) {
    console.log((error as Error).message);
  }
  rmSync('wasm-files', { recursive: true });
  return String(existsSync('wasm-files'));
}
`, 'main', { browser: false });
});

// Zstandard on wasm32 is Node.js's own node:zlib (zstd is C, which the wasm32 build does not
// compile), so bytes, errors and parameter checks are Node.js's.
test('wasm32: node:zlib Zstandard uses the Node.js host', async t => {
  await compareWasm(t, `
import { zstdCompressSync, zstdDecompressSync, zstdCompress, zstdDecompress, constants } from 'node:zlib';

export async function main(): Promise<string> {
  const packed = zstdCompressSync('hello hello hello', { params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_checksumFlag]: true } });
  console.log(packed.toString('hex'), zstdDecompressSync(packed).toString());
  try {
    zstdDecompressSync(Buffer.from('not zstd'));
  } catch (e: any) {
    console.log(String(e.name), String(e.message), String(e.code), String(e.errno));
  }
  try {
    zstdCompressSync('x', { params: { [constants.ZSTD_c_windowLog]: 5 } });
  } catch (e: any) {
    console.log(String(e.name), String(e.message), String(e.code));
  }
  const streamed = await new Promise<string>(resolve => zstdCompress('hello hello hello', (error, result) => {
    resolve(error === null ? result.toString('hex') : error.message);
  }));
  const failed = await new Promise<string>(resolve => zstdDecompress(Buffer.from('nope nope'), (error, result?: Buffer) => {
    resolve(error ? error.message + ' ' + String(result === undefined) : 'none');
  }));
  return streamed + ' ' + failed;
}
`, 'main', { browser: false });
});

// A Zstandard stream on wasm32 runs on the handle of a stream of Node.js's own node:zlib, pass
// for pass, so its chunks, events and errors are Node.js's.
test('wasm32: node:zlib Zstandard streams use the Node.js host', async t => {
  await compareWasm(t, `
import { createZstdCompress, createZstdDecompress, constants } from 'node:zlib';
import { pipeline } from 'node:stream/promises';

export async function main(): Promise<string> {
  const log: string[] = [];
  const a = createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: 19 } });
  const b = createZstdDecompress();
  const parts: Buffer[] = [];
  a.on('data', (chunk: Buffer) => log.push('a data ' + chunk.toString('hex')));
  b.on('data', (chunk: Buffer) => parts.push(chunk));
  b.on('end', () => log.push('b end'));
  const done = pipeline(a, b);
  a.write('hello ');
  a.end('hello hello');
  await done;
  log.push(Buffer.concat(parts).toString());
  const bad = createZstdDecompress();
  bad.on('error', (e: Error) => log.push(e.message + ' ' + String((e as { code?: unknown }).code)));
  bad.end('not zstd');
  await new Promise<void>(resolve => bad.on('close', () => resolve()));
  try {
    createZstdCompress({ params: { [constants.ZSTD_c_windowLog]: 5 } });
  } catch (e) {
    log.push((e as Error).message);
  }
  return log.join('|');
}
`, 'main', { browser: false });
});

test('wasm32: --target browser rejects node:fs, since a page has no file system', t => {
  const space = workspace(t, ['--target', 'browser']);
  space.write('entry.ts', `import { readFileSync } from 'node:fs';
export function read(): string { return readFileSync('a.txt', 'utf8'); }`);
  const result = space.compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /node:fs is not available with --target browser, which has no file system/u);
});

test('wasm32: array buffers, their views and random bytes', async t => {
  await compareWasm(t, `/// <reference lib="es2024" />
function failure(run: () => number): string {
  try { run(); return 'none'; } catch (error) { return error instanceof Error ? error.name + ': ' + error.message : 'other'; }
}
export async function run(): Promise<string> {
  const buffer = new ArrayBuffer(8, { maxByteLength: 16 });
  const bytes = new Uint8Array(buffer);
  new DataView(buffer).setUint32(2, 0x01020304);
  buffer.resize(12);
  const random = crypto.getRandomValues(new Uint8Array(buffer, 8, 4));
  return [bytes.subarray(0, 8).join(), bytes.length, buffer.maxByteLength, random.length,
    failure(() => new ArrayBuffer(2 ** 50).byteLength), failure(() => new ArrayBuffer(0, { maxByteLength: 2 ** 50 }).byteLength)].join(' ');
}
`, 'run');
});
