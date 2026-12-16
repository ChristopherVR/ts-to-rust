// node:crypto (native/src/host/node_crypto.rs): hashes and HMACs of every supported digest and
// its OpenSSL aliases, chained and stored hash objects, `copy`, the errors after `digest`,
// string encodings, `hash`, `randomBytes`, `randomUUID` and `timingSafeEqual`, compared with
// Node.js; and the forms that still fail at conversion.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

test('node:crypto hashes, HMACs and helpers match Node.js', async t => {
  await matchesNode(t, `
import { createHash, createHmac, hash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

function long(): string {
  return 'The quick brown fox jumps over the lazy dog. '.repeat(40);
}

export function digests(): string {
  return [
    createHash('md5').update('abc').digest('hex'),
    createHash('sha1').update('abc').digest('hex'),
    createHash('sha224').update('abc').digest('hex'),
    createHash('sha256').update('abc').digest('hex'),
    createHash('sha384').update('abc').digest('hex'),
    createHash('sha512').update('abc').digest('hex'),
    createHash('sha512-224').update('abc').digest('hex'),
    createHash('sha512-256').update('abc').digest('hex'),
    createHash('sha3-224').update('abc').digest('hex'),
    createHash('sha3-256').update('abc').digest('hex'),
    createHash('sha3-384').update('abc').digest('hex'),
    createHash('sha3-512').update('abc').digest('hex'),
    createHash('ripemd160').update('abc').digest('hex'),
    createHash('sha256').update(long()).digest('hex'),
    createHash('sha256').digest('hex'),
  ].join(' ');
}

export function aliases(): string {
  return [
    createHash('SHA256').update('x').digest('base64'),
    createHash('Sha-256').update('x').digest('base64'),
    createHash('RSA-SHA256').update('x').digest('base64'),
    createHash('sha256WithRSAEncryption').update('x').digest('base64'),
    createHash('SHA-1').update('x').digest('base64'),
    createHash('MD5').update('x').digest('base64'),
    createHash('sha-512/256').update('x').digest('base64'),
    createHash('SHA3-256').update('x').digest('base64'),
    createHash('rmd160').update('x').digest('base64'),
    createHash('RIPEMD').update('x').digest('base64'),
  ].join(' ');
}

export function hmacs(): string {
  return [
    createHmac('sha256', 'key').update('The quick brown fox').digest('hex'),
    createHmac('sha1', '').update('').digest('hex'),
    createHmac('md5', long()).update('data').digest('hex'),
    createHmac('sha512', new Uint8Array([1, 2, 3, 255])).update(new Uint8Array([9, 8, 7])).digest('base64url'),
    createHmac('sha3-256', 'k').update('a').update('b').digest('hex'),
    createHmac('ripemd160', 'k').update('a').digest('hex'),
    createHmac('sha384', Buffer.from('6b6579', 'hex')).update('x').digest('latin1').length + '',
  ].join(' ');
}

export function stored(): string {
  const h = createHash('sha256');
  h.update('a');
  const same = h.update('b') === h;
  const copy = h.copy();
  copy.update('c');
  const first = h.digest('hex');
  const second = copy.digest('hex');
  return same + ' ' + first + ' ' + second + ' ' + createHash('sha256').update('abc').digest('hex');
}

export function finalized(): string {
  const out: string[] = [];
  const h = createHash('sha1');
  h.digest();
  try { h.digest('hex'); } catch (error) { out.push(error instanceof Error ? error.name + ': ' + error.message : 'other'); }
  try { h.update('x'); } catch (error) { out.push(error instanceof Error ? error.message : 'other'); }
  try { h.copy(); } catch (error) { out.push(error instanceof Error ? error.message : 'other'); }
  const m = createHmac('sha256', 'k');
  out.push(m.digest('hex'));
  out.push('[' + m.digest('hex') + ']');
  out.push(String(m.digest().length));
  try { m.update('x'); } catch (error) { out.push(error instanceof Error ? error.message : 'other'); }
  return out.join(' | ');
}

export function encodings(): string {
  const bytes = createHash('md5').update('abc').digest();
  const out: string[] = [bytes.length + ' ' + bytes.toString('hex')];
  out.push(createHash('sha256').update('616263', 'hex').digest('hex'));
  out.push(createHash('sha256').update('YWJj', 'base64').digest('hex'));
  out.push(createHash('sha256').update('\\u00e9\\u00ff', 'latin1').digest('hex'));
  out.push(createHash('sha256').update('\\u00e9\\ud800x').digest('hex'));
  out.push(createHash('sha256').update('hi', 'utf16le').digest('hex'));
  out.push(createHash('md5').update('abc').digest('base64'));
  out.push(createHash('md5').update('abc').digest('base64url'));
  out.push(createHash('md5').update('abc').digest('binary').length + '');
  out.push(JSON.stringify(createHash('md5').update('abc').digest('latin1')));
  out.push(JSON.stringify(createHash('md5').update('abc').digest('utf8')));
  out.push(JSON.stringify(createHash('md5').update('abc').digest('ascii')));
  out.push(JSON.stringify(createHash('md5').update('abc').digest('utf16le')));
  out.push(createHash('sha1').update(Buffer.from('abc')).digest('hex'));
  return out.join(' ');
}

export function oneShot(): string {
  return [
    hash('sha1', 'abc'),
    hash('md5', 'abc', 'base64'),
    hash('sha256', new Uint8Array([1, 2, 3])),
    hash('sha1', 'abc', 'buffer').toString('hex'),
  ].join(' ');
}

export function random(): string {
  const out: string[] = [];
  out.push(String(randomBytes(16).length));
  out.push(String(randomBytes(0).length));
  out.push(String(randomBytes(2.7).length));
  for (const size of [-1, 2147483648, NaN, Infinity, 8589934592, -0.5]) {
    try { out.push(String(randomBytes(size).length)); } catch (error) { out.push(error instanceof RangeError ? error.message : 'other'); }
  }
  const id = randomUUID();
  out.push(String(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)));
  out.push(String(randomUUID() !== id));
  return out.join(' | ');
}

export function builtin(): string {
  const crypto = process.getBuiltinModule('node:crypto');
  const zlib = process.getBuiltinModule('zlib');
  return crypto.createHash('sha1').update('abc').digest('hex') + ' ' + zlib.crc32('abc');
}

export function timing(): string {
  const out: string[] = [];
  out.push(String(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))));
  out.push(String(timingSafeEqual(Buffer.from('abd'), Buffer.from('abc'))));
  out.push(String(timingSafeEqual(new Uint8Array(0), new Uint8Array(0))));
  try { timingSafeEqual(new Uint8Array(1), new Uint8Array(2)); } catch (error) { out.push(error instanceof RangeError ? error.name + ': ' + error.message : 'other'); }
  return out.join(' ');
}
`);
});

test('node:crypto forms the host layer cannot reproduce fail at conversion', async t => {
  await rejects(t, [
    ['computed algorithm', "import { createHash } from 'node:crypto'; export function f(a: string): string { return createHash(a).digest('hex'); }",
      /createHash takes a literal algorithm name/u],
    ['unknown digest', "import { createHash } from 'node:crypto'; export function f(): string { return createHash('blake2b512').digest('hex'); }",
      /the blake2b512 digest is not supported/u],
    ['computed encoding', "import { createHash } from 'node:crypto'; export function f(e: 'hex' | 'base64'): string { return createHash('sha1').digest(e); }",
      /must be a literal encoding/u],
    ['random callback', "import { randomBytes } from 'node:crypto'; export function f(): void { randomBytes(4, () => {}); }",
      /randomBytes takes a size/u],
    ['other function', "import { pbkdf2Sync } from 'node:crypto'; export function f(): number { return pbkdf2Sync('a', 'b', 1, 8, 'sha1').length; }",
      /pbkdf2Sync/u],
  ]);
});
