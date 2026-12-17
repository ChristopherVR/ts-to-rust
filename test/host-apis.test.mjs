import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rejects } from './support/compare.mjs';
import { dependencies, matchesNode, workspace, success } from './support/host.mjs';

// A deterministic pseudo-random source for generated inputs (mulberry32).
function random(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HEX = `
function hex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}
function fromHex(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}
`;

test('atob and btoa match Node, including every error', async t => {
  const next = random(7);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const odd = ['=', '=', ' ', '\n', '\t', '\r', '\f', '\v', '-', '_', '!', 'é', 'Ā'];
  const decodeInputs = ['', 'YQ', 'YQ=', 'YQ==', 'YQ===', 'Y', 'YR==', 'Y===', '=YQ', 'YQ==x', ' YW Jj\n', 'Y Q = =', 'YW=J',
    'YWJjZA', 'YWJjZA==', '////', '++++', 'YWJjY', 'YWJjY='];
  for (let i = 0; i < 300; i++) {
    let text = '';
    const length = Math.floor(next() * 14);
    for (let j = 0; j < length; j++) text += next() < 0.85 ? alphabet[Math.floor(next() * 64)] : odd[Math.floor(next() * odd.length)];
    decodeInputs.push(text);
  }
  const encodeInputs = ['', 'a', 'ab', 'abc', 'abcd', 'ÿ\u0000\u0080', 'café', 'Ā', 'ok😀'];
  for (let i = 0; i < 200; i++) {
    let text = '';
    const length = Math.floor(next() * 10);
    for (let j = 0; j < length; j++) text += String.fromCharCode(next() < 0.97 ? Math.floor(next() * 256) : 256 + Math.floor(next() * 1000));
    encodeInputs.push(text);
  }
  const source = `
const DECODE: readonly string[] = ${JSON.stringify(decodeInputs)};
const ENCODE: readonly string[] = ${JSON.stringify(encodeInputs)};

function codes(text: string): string {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
  return out.join('.');
}

export function decode(): string {
  const out: string[] = [];
  for (const input of DECODE) {
    try {
      out.push(codes(atob(input)));
    } catch (error) {
      out.push('<' + (error as Error).name + ': ' + (error as Error).message + '>');
    }
  }
  return out.join('|');
}

export function encode(): string {
  const out: string[] = [];
  for (const input of ENCODE) {
    try {
      out.push(btoa(input));
    } catch (error) {
      out.push('<' + (error as Error).name + ': ' + (error as Error).message + '>');
    }
  }
  return out.join('|');
}

export function roundTrip(): string {
  return atob(btoa('any carnal pleasure.')) + ' ' + btoa(atob('YW55IGNhcm5hbCBwbGVhcw'));
}

export function uncaught(): string {
  return atob('%');
}
`;
  const { space } = await matchesNode(t, source);
  // Base64 needs no crate.
  assert.deepEqual(dependencies(space), []);
  assert.equal(space.exists('generated.deps.toml'), false);
});

// console.log and console.error write what Node's util.format makes of strings and undefined.
test('console output formats strings and undefined like Node', async t => {
  await matchesNode(t, `
function maybe(flag: boolean): string | undefined {
  return flag ? 'set' : undefined;
}
export function main(): string {
  const long = 'x'.repeat(90) + '\\n' + 'y'.repeat(10);
  console.log('plain %s text');
  console.log('%s and %s', 'one', maybe(false), 'extra', maybe(true));
  console.log('%d|%i|%f|%j|%c|%%|%z', '-0', '12.5px', '1e3x', 'q"\\u0001', 'css');
  console.log('%o %O', "it's", 'both \\' and "');
  console.log('%O', long);
  console.log('%O', 'a\\'b"c\`\\ud800\\u007f');
  console.info('no specifiers', 'here', undefined);
  console.debug('100%% %s', 'sure', 'and %s left');
  console.log('%s');
  console.error('to stderr %s', 'only');
  console.warn('also stderr');
  return 'done';
}
`);
});

test('console preserves primitive types, spreads and assertion arguments on both streams', async t => {
  const { stderr, nodeStderr } = await matchesNode(t, `
let calls = 0;
function counted(): number { return ++calls; }
function numberOrNull(yes: boolean): number | null { return yes ? -0 : null; }
function optional(yes: boolean): boolean | undefined { return yes ? false : undefined; }
function nullable(n: number): string | null | undefined {
  if (n > 0) return 'text';
  return n === 0 ? null : undefined;
}
export function main(): string {
  console.log();
  console.log(undefined, null, false, true, -0, 0, 1e22, NaN, Infinity, -Infinity);
  console.info(false, '%s', 'literal');
  console.log('%s %d %i %f %j %O %o', -0, -0, -0, -0, -0, -0, -0);
  console.log('%s %d %i %f %j %O %o', true, false, true, false, true, false, true);
  console.log('%s %d %i %f %j %O %o', null, null, null, null, null, null, null);
  console.log('%i %i %f %d %j %j', 1e22, 1e-7, -2.5, '0x2a', NaN, -Infinity);
  console.log(numberOrNull(false), optional(false), optional(true), numberOrNull(true));
  console.log(nullable(1), nullable(0), nullable(-1));
  const values = [1, 2, 3];
  const empty: string[] = [];
  console.log(...empty);
  console.log(...['%d %s %j'], ...values, ...[true, false], ...'𠮷a');
  console.debug(counted(), ...[counted(), counted()], counted());
  console.assert(true, 'skipped %s', counted());
  console.assert(false, 'number %d', counted());
  console.assert(false, false, 123);
  console.assert(false, ...empty);
  console.assert();
  console.warn('count %i', calls);
  console.error(null);
  return String(calls);
}
`);
  assert.equal(stderr, nodeStderr);
});

test('console snapshots numeric spreads and finds assertion conditions after empty spreads', async t => {
  const { stderr, nodeStderr } = await matchesNode(t, `
import { Buffer } from 'node:buffer';
function change(bytes: Buffer): string { bytes[0] = bytes[0]! + 1; return 'changed'; }
function show(input: Int16Array | Float32Array): void { console.log('%d %s', ...input); }
export function main(): string {
  const bytes = Buffer.from([1, 2, 3]);
  console.log(...bytes, change(bytes), ...bytes);
  show(new Int16Array([65535, 1025]));
  show(new Float32Array([1.25, -0]));
  const empty: boolean[] = [];
  const flags = [false, true];
  console.assert(...empty);
  console.assert(...empty, false, '%s', 'failed');
  console.assert(...flags, 'extra');
  console.assert(...[true], 'hidden', change(bytes));
  console.assert(...empty, false, ...new Float64Array([NaN, -1]));
  return String(bytes[0]);
}
`);
  assert.equal(stderr, nodeStderr);
});

test('console formatting keeps symbol and primitive union tags through nulls and spreads', async t => {
  const { stderr, nodeStderr } = await matchesNode(t, `
type Value = string | number | boolean | symbol;
function show(item: Value, maybe?: Value): void {
  console.log(item, '%s', maybe);
  console.log('%s/%d/%i/%f/%o/%O/%j/%c', item, item, item, item, item, item, item, item);
  console.dir(maybe);
}
function nullable(value: symbol | null | undefined): void {
  console.warn('%o %j', value, value);
}
export function main(): string {
  const key = Symbol('key');
  show(key, false);
  show('%d', 3);
  show(-0, Symbol.for('named'));
  show(true);
  nullable(key);
  nullable(null);
  nullable(undefined);
  console.log(Symbol('%d'), 10);
  console.assert(false, key);
  const symbols: symbol[] = [key, Symbol(), Symbol.iterator];
  const values: Value[] = ['%s %d %j', key, true, key, false, -0];
  console.log(...symbols);
  console.log(...values);
  return 'ok';
}
`);
  assert.equal(stderr, nodeStderr);
});

test('console groups indent both streams across calls and preserve empty and multiline labels', async t => {
  const { stderr, nodeStderr } = await matchesNode(t, `
function nested(): void {
  console.log();
  console.groupCollapsed('child %d\\nline', 2);
  console.log('one\\n\\ntwo\\n');
  console.error('error\\n%d', 3);
  console.assert(false, 'failure\\ndetail');
  console.groupEnd();
  console.warn('back');
}
export function main(): string {
  console.groupEnd();
  console.group('outer %s', 'label');
  nested();
  const empty: string[] = [];
  console.group(...empty);
  console.info('unlabelled');
  console.groupEnd();
  console.group('');
  console.debug('empty label');
  console.groupEnd();
  console.groupEnd();
  console.groupEnd();
  console.log('done');
  return 'ok';
}
`);
  assert.equal(stderr, nodeStderr);
});

test('console.dir quotes primitive strings while dirxml formats the argument list', async t => {
  await matchesNode(t, `
export function main(): string {
  console.dir();
  console.dir('a\\nb');
  console.dir(-0);
  console.group();
  console.dir(false);
  console.dir(null);
  console.dir(undefined);
  console.dirxml('value %d %o', 42, 'ok');
  console.groupEnd();
  return 'ok';
}
`);
});

test('structuredClone copies clonable values exactly', async t => {
  await matchesNode(t, `
interface Point { readonly x: number; readonly y: number; readonly tags: readonly string[] }
interface Shape { readonly name: string; readonly points: readonly Point[]; readonly scale?: number }

function make(): Shape {
  return { name: 'tri', points: [{ x: 1, y: -0, tags: ['a'] }, { x: NaN, y: 2, tags: [] }] };
}

export function cloned(): string {
  const copy = structuredClone(make());
  const first = copy.points[0];
  const second = copy.points[1];
  return \`\${copy.name} \${copy.points.length} \${first ? 1 / first.y === -Infinity : false} \${second ? Number.isNaN(second.x) : false} \${copy.scale === undefined} \${first?.tags.join('+')}\`;
}

export function clonedMap(): string {
  const meta = new Map<string, number>([['k', 1]]);
  const copy = structuredClone(meta);
  copy.set('k', 2);
  return \`\${meta.get('k')} \${copy.get('k')} \${copy.size}\`;
}

export function clonedBytes(): string {
  const bytes = new Uint8Array([1, 2, 3]);
  const copy = structuredClone(bytes);
  copy[0] = 9;
  return \`\${bytes[0]} \${copy[0]} \${copy.length}\`;
}

export function clonedArray(): string {
  const rows = [[1, 2], [3]];
  const copy = structuredClone(rows);
  copy.push([9]);
  return rows.map(row => row.join('+')).join(' ') + ' / ' + copy.map(row => row.join('+')).join(' ');
}

export function clonedText(): string {
  return structuredClone('text') + structuredClone(4) + String(structuredClone(true));
}

export function clonedDate(): string {
  const original = new Date(1_700_000_000_000);
  const copy = structuredClone(original);
  copy.setTime(0);
  const invalid = structuredClone(new Date(NaN));
  return [String(original !== copy), String(original.getTime()), String(copy.getTime()), String(Number.isNaN(invalid.getTime()))].join(',');
}
`);
});

test('crypto.getRandomValues and crypto.randomUUID', async t => {
  const { space } = await matchesNode(t, `
function fill(bytes: Uint8Array): void {
  crypto.getRandomValues(bytes);
}

export function lengths(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  const words = new Uint32Array(4);
  crypto.getRandomValues(words);
  const signed = new Int32Array(3);
  crypto.getRandomValues(signed);
  const more = new Uint8Array(65536);
  fill(more);
  let nonZero = 0;
  for (const byte of more) if (byte !== 0) nonZero++;
  return \`\${bytes.length},\${words.length},\${signed.length},\${more.length},\${nonZero > 60000}\`;
}

export function fresh(): string {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] ?? -1;
  const i8 = crypto.getRandomValues(new Int8Array(4));
  const u8c = crypto.getRandomValues(new Uint8ClampedArray(4));
  const i16 = crypto.getRandomValues(new Int16Array(4));
  const u16 = crypto.getRandomValues(new Uint16Array(4));
  const local16 = new Uint16Array(3);
  crypto.getRandomValues(local16);
  return String(Math.floor(value / 4294967296) === 0 && Number.isInteger(value)) + ':'
    + [i8.length, u8c.length, i16.length, u16.length, local16.length].join(',');
}

export function quota(): string {
  const bytes = new Uint8Array(65537);
  try {
    crypto.getRandomValues(bytes);
    return 'filled';
  } catch (error) {
    return (error as Error).name + ': ' + (error as Error).message;
  }
}

export function quotaWords(): string {
  const words = new Uint32Array(16385);
  try {
    crypto.getRandomValues(words);
    return 'filled';
  } catch (error) {
    return (error as Error).name + ': ' + (error as Error).message;
  }
}

export function uuids(): string {
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  return \`\${/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(a)},\${a !== b}\`;
}

export function detection(): string {
  const crypto = globalThis.crypto;
  const present = typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function';
  const local = typeof crypto?.getRandomValues === 'function' && typeof crypto.subtle === 'object' ? 'local' : 'none';
  return String(present) + ' ' + local + ' ' + (typeof atob === 'function') + ' ' + (typeof structuredClone === 'function');
}
`);
  // Only the operating system's random source is needed.
  assert.deepEqual(dependencies(space), ['getrandom = "=0.3.4"']);
});

// Typed arrays held by other values: the element of an array (its kind becomes a shared handle,
// so the array JavaScript fills is the one read later) and a class field (filled under the
// object's lock).
test('crypto.getRandomValues of typed arrays held in arrays and fields', async t => {
  await matchesNode(t, `
class Pool {
  words = new Uint32Array(4);
  floats = new Float64Array(2);
  constructor() {
    crypto.getRandomValues(this.words);
  }
  refill(): number {
    const before = this.words[0]! + this.words[1]! + this.words[2]! + this.words[3]!;
    crypto.getRandomValues(this.words);
    const after = this.words[0]! + this.words[1]! + this.words[2]! + this.words[3]!;
    return before === after ? 0 : this.words.length;
  }
  floatsError(): string {
    try {
      crypto.getRandomValues(this.floats);
      return 'filled';
    } catch (error) {
      return (error as Error).name;
    }
  }
}

function fillAll(rows: Uint16Array[]): void {
  for (const row of rows) crypto.getRandomValues(row);
}

export function rows(): string {
  const rows = [new Uint8Array(64), new Uint8Array(64)];
  const first = rows[0]!;
  crypto.getRandomValues(rows[0]!);
  let nonZero = 0;
  for (const byte of first) if (byte !== 0) nonZero++;
  const words = [new Uint16Array(3), new Uint16Array(2)];
  fillAll(words);
  const big = [new Uint8Array(65537)];
  const held = big[0]!;
  let quota = '';
  try {
    crypto.getRandomValues(held);
  } catch (error) {
    quota = (error as Error).name;
  }
  return \`\${nonZero > 40} \${words.map(row => row.length).join(',')} \${quota}\`;
}

export function fields(): string {
  const pool = new Pool();
  return \`\${pool.refill()} \${pool.floatsError()}\`;
}
`);
});

// structuredClone transferring a typed array's buffer: the clone takes the elements and the
// source is detached (empty), as in Node.js.
test('structuredClone transferring the buffer of a typed array local', async t => {
  await matchesNode(t, `
export function transfer(): string {
  const bytes = new Uint8Array([1, 2, 3]);
  bytes[0] = 7;
  const total = bytes.reduce((sum, byte) => sum + byte, 0);
  const moved = structuredClone(bytes, { transfer: [bytes.buffer] });
  bytes[1] = 9;
  return \`\${moved.join(',')} \${moved.byteLength} \${total} \${bytes.length} \${bytes.byteLength} \${bytes.byteOffset} \${bytes.buffer.byteLength} \${String(bytes[0])}\`;
}

export function perPass(): string {
  const out: string[] = [];
  for (let i = 0; i < 3; i++) {
    const values = Float64Array.of(i, i / 2);
    const moved = structuredClone(values, { transfer: [values.buffer] });
    out.push(\`\${moved.join('/')}:\${values.length}\`);
  }
  const big = BigInt64Array.from([1n, -2n]);
  const bigMoved = structuredClone(big, { transfer: [big.buffer] });
  out.push(\`\${bigMoved.join('/')}:\${big.length}\`);
  return out.join(' ');
}
`);
});

test('crypto.subtle digests match Node byte for byte', async t => {
  const next = random(11);
  const messages = ['', 'abc', 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', 'a'.repeat(1000)];
  for (let i = 0; i < 40; i++) {
    const length = Math.floor(next() * 300);
    messages.push(Array.from({ length }, () => Math.floor(next() * 256).toString(16).padStart(2, '0')).join(''));
  }
  await matchesNode(t, `${HEX}
const MESSAGES: readonly string[] = ${JSON.stringify(messages)};

function encode(message: string): Uint8Array<ArrayBuffer> {
  if (/^[0-9a-f]*$/.test(message) && message.length % 2 === 0 && message !== 'abc') return fromHex(message);
  return new TextEncoder().encode(message);
}

export async function digests(): Promise<string> {
  const out: string[] = [];
  for (const algorithm of ['SHA-1', 'SHA-256', 'sha-384', 'SHA-512']) {
    for (const message of MESSAGES) {
      out.push(hex(new Uint8Array(await crypto.subtle.digest(algorithm, encode(message)))));
    }
  }
  return out.join(',');
}

function sha1(data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-1', data);
}

// A digest copies its input when it is called.
export async function copiedInput(): Promise<string> {
  const data = new Uint8Array(3);
  const pending = crypto.subtle.digest('SHA-256', data);
  data[0] = 1;
  const forwarded = sha1(new Uint8Array(2));
  return hex(new Uint8Array(await pending)) + ' ' + hex(new Uint8Array(await forwarded)) + ' ' + data[0];
}

export async function objectAlgorithm(): Promise<string> {
  const digest = await crypto.subtle.digest({ name: 'SHA-256' }, new Uint8Array([1, 2, 3]));
  return hex(new Uint8Array(digest));
}

export async function unknownAlgorithm(): Promise<string> {
  try {
    await crypto.subtle.digest('MD5', new Uint8Array(1));
    return 'digested';
  } catch (error) {
    if (error instanceof DOMException) return error.name + ':' + error.code + ':' + error.message;
    return (error as Error).name + ': ' + (error as Error).message;
  }
}
`);
});

test('AES-CBC and HMAC match Node, with their errors', async t => {
  const next = random(5);
  const cases = [];
  for (let i = 0; i < 24; i++) {
    const bytes = n => Array.from({ length: n }, () => Math.floor(next() * 256).toString(16).padStart(2, '0')).join('');
    cases.push({ key: bytes([16, 24, 32][i % 3]), iv: bytes(16), data: bytes(Math.floor(next() * 70)) });
  }
  await matchesNode(t, `${HEX}
interface Case { readonly key: string; readonly iv: string; readonly data: string }
const CASES: readonly Case[] = ${JSON.stringify(cases)};

async function aesKey(raw: Uint8Array<ArrayBuffer>, usages: 'both' | 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  if (usages === 'both') return crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
  if (usages === 'encrypt') return crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['encrypt']);
  return crypto.subtle.importKey('raw', raw, 'aes-cbc', true, ['decrypt']);
}

export async function cbc(): Promise<string> {
  const out: string[] = [];
  for (const item of CASES) {
    const key = await aesKey(fromHex(item.key), 'both');
    const iv = fromHex(item.iv);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, fromHex(item.data)));
    const opened = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, sealed));
    out.push(hex(sealed) + ':' + String(hex(opened) === item.data));
  }
  return out.join(',');
}

// NIST SP 800-38A F.2.1, without the padding block Web Crypto adds.
export async function nist(): Promise<string> {
  const key = await aesKey(fromHex('2b7e151628aed2a6abf7158809cf4f3c'), 'encrypt');
  const iv = fromHex('000102030405060708090a0b0c0d0e0f');
  const sealed = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, fromHex('6bc1bee22e409f96e93d7e117393172a'));
  return hex(new Uint8Array(sealed, 0, 16));
}


export async function errors(): Promise<string> {
  const key = await aesKey(new Uint8Array(16), 'both');
  const encryptOnly = await aesKey(new Uint8Array(16), 'encrypt');
  const hmac = await crypto.subtle.importKey('raw', new Uint8Array(8), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [
    await crypto.subtle.importKey('raw', new Uint8Array(15), { name: 'AES-CBC' }, false, ['encrypt']).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.importKey('raw', new Uint8Array(15), { name: 'AES-CBC' }, false, ['sign']).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.importKey('raw', new Uint8Array(15), { name: 'AES-CBC' }, false, []).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.importKey('raw', new Uint8Array(16), { name: 'AES-CBC' }, false, []).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.importKey('raw', new Uint8Array(0), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.importKey('raw', new Uint8Array(0), { name: 'HMAC', hash: 'SHA-1' }, false, []).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.importKey('raw', new Uint8Array(0), { name: 'HMAC', hash: 'SHA-1' }, false, ['encrypt']).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.importKey('raw', new Uint8Array(4), { name: 'HMAC', hash: 'SHA-3' }, false, ['sign']).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.importKey('raw', new Uint8Array(4), { name: 'HMAC', hash: { name: 'sha-1' } }, false, ['verify']).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(15) }, key, new Uint8Array(1)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(15) }, encryptOnly, new Uint8Array(16)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, encryptOnly, new Uint8Array(16)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, hmac, new Uint8Array(1)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, new Uint8Array(16)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, new Uint8Array(15)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, new Uint8Array(0)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.sign('HMAC', key, new Uint8Array(1)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
    await crypto.subtle.verify({ name: 'HMAC' }, hmac, new Uint8Array(32), new Uint8Array(1)).then(() => 'ok', error => (error as Error).name + ': ' + (error as Error).message),
  ].join('\\n');
}

// RFC 4231 test cases 1, 2 and 6 (HMAC-SHA-224 is not in Web Crypto).
export async function hmacVectors(): Promise<string> {
  const out: string[] = [];
  const vectors: readonly (readonly [string, string])[] = [
    ['0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b', '4869205468657265'],
    ['4a656665', '7768617420646f2079612077616e7420666f72206e6f7468696e673f'],
    ['aa'.repeat(131), '54657374205573696e67204c6172676572205468616e20426c6f636b2d53697a65204b6579202d2048617368204b6579204669727374'],
  ];
  for (const hash of ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']) {
    for (const [key, data] of vectors) {
      const imported = await crypto.subtle.importKey('raw', fromHex(key), { name: 'HMAC', hash }, false, ['sign', 'verify']);
      const signature = new Uint8Array(await crypto.subtle.sign('HMAC', imported, fromHex(data)));
      const valid = await crypto.subtle.verify('HMAC', imported, signature, fromHex(data));
      const tampered = signature.slice();
      tampered[0] = tampered[0]! ^ 1;
      const invalid = await crypto.subtle.verify('HMAC', imported, tampered, fromHex(data));
      const short = await crypto.subtle.verify('HMAC', imported, signature.subarray(1), fromHex(data));
      out.push(hex(signature) + ':' + valid + ':' + invalid + ':' + short);
    }
  }
  return out.join(',');
}
`);
});

test('host operations settle in Node order: argument errors at once, results as host tasks', async t => {
  await matchesNode(t, `
let log = '';

export async function order(): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new Uint8Array(16), { name: 'AES-CBC' }, false, ['encrypt']);
  queueMicrotask(() => { log += 'micro 1, '; });
  // Each host operation observes the preceding microtasks. The worker pool
  // can finish these operations in either order and may take longer than 5 ms.
  const digest = crypto.subtle.digest('SHA-256', new Uint8Array(4)).then(() => log + 'digest');
  crypto.subtle.digest('SHA-0', new Uint8Array(4)).then(() => { log += 'digest?, '; }, () => { log += 'unknown digest, '; });
  crypto.subtle.importKey('raw', new Uint8Array(16), { name: 'AES-CBC' }, false, ['decrypt']).then(() => { log += 'import, '; });
  const encrypt = crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, new Uint8Array(4)).then(() => log + 'encrypt');
  crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, new Uint8Array(16)).then(() => { log += 'decrypted?, '; }, () => { log += 'usage, '; });
  crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(1) }, key, new Uint8Array(4)).then(() => { log += 'encrypted?, '; }, () => { log += 'iv, '; });
  queueMicrotask(() => { log += 'micro 2, '; });
  Promise.resolve().then(() => { log += 'then 1, '; }).then(() => { log += 'then 2, '; }).then(() => { log += 'then 3, '; });
  const digestTrace = await digest;
  const encryptTrace = await encrypt;
  return digestTrace + ' | ' + encryptTrace;
}
`);
});

test('the Office encryption primitives of @christophervr/ole2 compile and match Node', async t => {
  // The raw AES-CBC decryption trick, AES-ECB over CBC and HMAC, as upstream writes them.
  await matchesNode(t, `${HEX}
function getSubtle(): SubtleCrypto {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    return globalThis.crypto.subtle;
  }
  throw new Error('Web Crypto API (crypto.subtle) is not available in this environment.');
}

function getCrypto(): Crypto {
  if (typeof globalThis.crypto !== 'undefined') return globalThis.crypto;
  throw new Error('crypto API is not available in this environment.');
}

async function hash(algorithm: string, data: Uint8Array): Promise<Uint8Array> {
  const subtle = getSubtle();
  const result = await subtle.digest(algorithm, data as unknown as BufferSource);
  return new Uint8Array(result);
}

async function aesCbcDecryptRaw(key: Uint8Array, iv: Uint8Array, input: Uint8Array): Promise<Uint8Array> {
  const subtle = getSubtle();
  const blockSize = 16;
  const data = new Uint8Array(Math.ceil(input.length / blockSize) * blockSize);
  data.set(input);
  if (data.length === 0) return new Uint8Array(0);
  const cryptoKey = await subtle.importKey('raw', key as unknown as BufferSource, { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
  const lastCiphertextBlock = data.slice(data.length - blockSize);
  const paddingPlaintext = new Uint8Array(blockSize);
  paddingPlaintext.fill(blockSize);
  const encryptedPadding = await subtle.encrypt({ name: 'AES-CBC', iv: lastCiphertextBlock as unknown as BufferSource },
    cryptoKey, paddingPlaintext as unknown as BufferSource);
  const encPadBlock = new Uint8Array(encryptedPadding).slice(0, blockSize);
  const paddedData = new Uint8Array(data.length + blockSize);
  paddedData.set(data);
  paddedData.set(encPadBlock, data.length);
  const result = await subtle.decrypt({ name: 'AES-CBC', iv: iv as unknown as BufferSource }, cryptoKey, paddedData);
  return new Uint8Array(result).slice(0, data.length);
}

async function aesEcbEncrypt(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const padded = new Uint8Array(Math.ceil(data.length / 16) * 16);
  padded.set(data);
  const subtle = getSubtle();
  const cryptoKey = await subtle.importKey('raw', key as BufferSource, { name: 'AES-CBC' }, false, ['encrypt']);
  const iv = new Uint8Array(16);
  const out = new Uint8Array(padded.length);
  for (let at = 0; at < padded.length; at += 16) {
    const block = padded.slice(at, at + 16);
    const result = await subtle.encrypt({ name: 'AES-CBC', iv }, cryptoKey, block);
    out.set(new Uint8Array(result, 0, 16), at);
  }
  return out;
}

async function hmac(algorithm: string, key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const subtle = getSubtle();
  const cryptoKey = await subtle.importKey('raw', key as unknown as BufferSource, { name: 'HMAC', hash: algorithm }, false, ['sign']);
  const result = await subtle.sign('HMAC', cryptoKey, data as unknown as BufferSource);
  return new Uint8Array(result);
}

function randomBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  getCrypto().getRandomValues(bytes);
  return bytes;
}

export async function office(): Promise<string> {
  const key = fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
  const plain = new TextEncoder().encode('Office documents encrypt with AES in ECB and CBC modes.');
  const ecb = await aesEcbEncrypt(key, plain);
  const raw = await aesCbcDecryptRaw(key, new Uint8Array(16), ecb);
  const salt = randomBytes(16);
  const mac = await hmac('SHA512', key, plain);
  return \`\${hex(ecb)} \${hex(raw)} \${hex(await hash('SHA-512', plain))} \${hex(mac).length} \${salt.length}\`;
}
`);
});

test('unsupported host API forms fail closed', async t => {
  await rejects(t, [
    ['console object inspection', 'export function f(): void { console.log({ name: "x" }); }',
      /console output supports strings/u],
    ['console dir options', 'export function f(): void { console.dir("test", { colors: true }); }',
      /console.dir.*options/u],
    ['console object spread', 'export function f(): void { console.log(...[{ name: "x" }]); }',
      /console spread requires/u],
    ['console mixed collection', 'export function f(value: string | number[]): void { console.log(value); }',
      /console output supports strings/u],
    ['AES-OCB key wrapping (Node.js has it)', `export async function f(k: CryptoKey, w: CryptoKey): Promise<number> {
  return (await crypto.subtle.wrapKey('raw', k, w, { name: 'AES-OCB', iv: new Uint8Array(12) })).byteLength;
}`, /AES-OCB algorithm is not supported by the host layer/u],
    ['an unencrypting wrap algorithm with parameters that run code', `function iv(): Uint8Array { return new Uint8Array(1); }
export async function f(k: CryptoKey, w: CryptoKey): Promise<number> {
  return (await crypto.subtle.wrapKey('raw', k, w, { name: 'HMAC', iv: iv() } as Algorithm)).byteLength;
}`, /Node.js cannot wrap keys with HMAC and rejects the call; its parameters must be literals or names/u],
    ['an encrypt algorithm name typed string', `export async function f(name: string, k: CryptoKey): Promise<number> {
  return (await crypto.subtle.encrypt({ name, iv: new Uint8Array(16) }, k, new Uint8Array(1))).byteLength;
}`, /a string could name an algorithm Node.js supports and compiled code does not/u],
    ['an experimental SHA3 hash outside digest', `export async function f(): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new Uint8Array(16), { name: 'HMAC', hash: 'SHA3-256' }, false, ['sign']);
}`, /experimental SHA3-256 hash is supported only by digest/u],
    ['a runtime wrapping format', `export async function f(format: string, k: CryptoKey, w: CryptoKey): Promise<number> {
  return (await crypto.subtle.wrapKey(format as KeyFormat, k, w, 'AES-KW')).byteLength;
}`, /the format must be 'raw', 'spki', 'pkcs8', 'jwk'/u],
    ['a runtime format', `export async function f(format: string, k: CryptoKey): Promise<number> {
  return (await crypto.subtle.exportKey(format as 'raw', k)).byteLength;
}`, /the format must be/u],
    ['runtime formats with results of different types', `export async function f(format: 'raw' | 'jwk', k: CryptoKey): Promise<void> {
  await crypto.subtle.exportKey(format, k);
}`, /give results of different types/u],
    ['a changeable algorithm object', `export async function f(k: CryptoKey): Promise<number> {
  const params = { name: 'ECDSA', hash: 'SHA-256' };
  params.hash = 'SHA-1';
  return (await crypto.subtle.sign(params, k, new Uint8Array(1))).byteLength;
}`, /algorithm name must be a string literal/u],
    ['a transferred array used after the transfer', `export function f(): string {
  const bytes = new Uint8Array(2);
  const copy = structuredClone(bytes, { transfer: [bytes.buffer] });
  return bytes.join(',') + copy.join(',');
}`, /line 4 uses it after the transfer, where Node.js detached it/u],
    ['a transferred array another value holds', `export function f(rows: Uint8Array[]): number {
  const bytes = new Uint8Array(2);
  rows.push(bytes);
  return structuredClone(bytes, { transfer: [bytes.buffer] }).length;
}`, /line 3 lets another value see it/u],
    ['a transferred parameter', `export function f(bytes: Uint8Array): number {
  return structuredClone(bytes, { transfer: [bytes.buffer] }).length;
}`, /structuredClone cannot transfer bytes's buffer: it must be a typed array local this function owns/u],
    ['a transfer in a loop outside the declaration', `export function f(): number {
  const bytes = new Uint8Array(2);
  let n = 0;
  for (let i = 0; i < 2; i++) n += structuredClone(bytes, { transfer: [bytes.buffer] }).length;
  return n;
}`, /a second pass would clone a detached array/u],
    ['a transfer of another buffer', `export function f(): number {
  const a = new Uint8Array(2);
  const b = new Uint8Array(2);
  return structuredClone(a, { transfer: [b.buffer] }).length;
}`, /structuredClone transfers only the buffer of the typed array local it clones/u],
    ['a runtime algorithm object for importKey', `export async function f(name: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new Uint8Array(16), { name }, false, ['encrypt']);
}`, /algorithm name must be a string literal/u],
    ['an array that is neither fresh nor a local', `export function f(rows: Uint8Array[]): number {
  return crypto.getRandomValues(rows[0]!).length;
}`, /needs a fresh typed array/u],
    ['a class instance', `class Box { value = 1; }
export function f(): number { return structuredClone(new Box()).value; }`, /structuredClone cannot copy/u],
    ['two views of one buffer', `export async function f(): Promise<number> {
  const buffer = await crypto.subtle.digest('SHA-1', new Uint8Array(1));
  const a = new Uint8Array(buffer);
  const b = new Uint8Array(buffer);
  a[0] = 1;
  return b[0] ?? 0;
}`, /cannot change/u],
    ['the hash of a key algorithm as a value', `export function f(k: CryptoKey): KeyAlgorithm { return (k.algorithm as HmacKeyAlgorithm).hash; }`,
      /a key's algorithm supports name, length, namedCurve, modulusLength, publicExponent and hash.name, not hash/u],
    ['bytes an async function shares with its caller', `async function first(data: Uint8Array): Promise<number> {
  await null;
  return data[0] ?? -1;
}
export function f(data: Uint8Array): Promise<number> {
  return first(data);
}`, /async call copies this parameter/u],
  ]);
});

test('generated modules list exactly the crates their host APIs need', async t => {
  const space = workspace(t);
  space.write('entry.ts', `export async function f(): Promise<number> {
  return (await crypto.subtle.digest('SHA-1', new Uint8Array(1))).byteLength;
}`);
  success(space.compile());
  const header = space.read('generated.rs').split('\n').slice(0, 8);
  assert.deepEqual(header.slice(1, 7), ['aes = "=0.8.4"', 'cbc = { version = "=0.1.2", features = ["alloc"] }', 'hmac = "=0.12.1"',
    'sha1 = "=0.10.7"', 'sha2 = "=0.10.9"', 'sha3 = "=0.10.8"'].map(line => `// Cargo dependency: ${line}`));
  assert.equal(space.read('generated.deps.toml'), `# Cargo dependencies of generated.rs.
[dependencies]
aes = "=0.8.4"
cbc = { version = "=0.1.2", features = ["alloc"] }
hmac = "=0.12.1"
sha1 = "=0.10.7"
sha2 = "=0.10.9"
sha3 = "=0.10.8"

[target.'cfg(target_arch = "wasm32")'.dependencies]
wasm-bindgen = "=0.2.130"
`);
  // A later output without host APIs removes the stale file.
  space.write('entry.ts', 'export function g(): number { return 1; }');
  success(space.compile());
  assert.equal(space.exists('generated.deps.toml'), false);
});
