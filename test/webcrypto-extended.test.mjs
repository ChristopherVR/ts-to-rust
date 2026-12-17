import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('Web Crypto AES-CTR, PBKDF2, HKDF, generateKey, exportKey, and CryptoKey properties match Node.js', async t => {
  await matchesNode(t, `
function hex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

export async function aesCtrAndExport(): Promise<string> {
  const raw = new Uint8Array(16);
  for (let i = 0; i < 16; i++) raw[i] = i + 1;
  const key = await crypto.subtle.importKey('raw', raw, 'AES-CTR', true, ['encrypt', 'decrypt']);
  const counter = new Uint8Array(16);
  counter[15] = 0xfe;
  const plain = new TextEncoder().encode('Hello AES-CTR multi-block payload across 32+ bytes!!');
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CTR', counter, length: 8 }, key, plain));
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CTR', counter, length: 8 }, key, ct));
  const exported = new Uint8Array(await crypto.subtle.exportKey('raw', key));

  const locked = await crypto.subtle.importKey('raw', raw, 'AES-CTR', false, ['encrypt']);
  let exportErr = '';
  try {
    await crypto.subtle.exportKey('raw', locked);
  } catch (e) {
    exportErr = e instanceof DOMException ? e.name + ':' + e.message : String(e);
  }
  return [
    key.type,
    String(key.extractable),
    key.usages.join(','),
    hex(ct),
    new TextDecoder().decode(pt),
    hex(exported),
    String(locked.extractable),
    exportErr,
  ].join('|');
}

export async function pbkdf2AndHkdf(): Promise<string> {
  const enc = new TextEncoder();
  const pw = await crypto.subtle.importKey('raw', enc.encode('correct horse battery staple'), 'PBKDF2', false, ['deriveBits', 'deriveKey']);
  const salt = enc.encode('salty-salt');
  const bits1 = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 120, hash: 'SHA-256' }, pw, 320));
  const bits2 = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 50, hash: 'SHA-1' }, pw, 160));
  const derivedAes = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100, hash: 'SHA-256' },
    pw,
    { name: 'AES-CTR', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const derivedRaw = new Uint8Array(await crypto.subtle.exportKey('raw', derivedAes));

  const ikm = await crypto.subtle.importKey('raw', enc.encode('input-key-material'), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const hk1 = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('ctx-1') }, ikm, 336));
  const hk2 = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-512', salt: new Uint8Array(0), info: new Uint8Array(0) }, ikm, 256));
  const hkKey = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('aes-key') },
    ikm,
    { name: 'AES-CBC', length: 128 },
    true,
    ['encrypt', 'decrypt'],
  );
  const hkRaw = new Uint8Array(await crypto.subtle.exportKey('raw', hkKey));

  return [
    hex(bits1),
    hex(bits2),
    hex(derivedRaw),
    hex(hk1),
    hex(hk2),
    hex(hkRaw),
  ].join('|');
}

export async function generateKeys(): Promise<string> {
  const aes = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, true, ['encrypt', 'decrypt']);
  const rawAes = new Uint8Array(await crypto.subtle.exportKey('raw', aes));
  const counter = new Uint8Array(16);
  const msg = new TextEncoder().encode('round-trip');
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CTR', counter, length: 64 }, aes, msg));
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CTR', counter, length: 64 }, aes, ct));

  const hmac = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign', 'verify']);
  const rawHmac = new Uint8Array(await crypto.subtle.exportKey('raw', hmac));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', hmac, msg));
  const ok = await crypto.subtle.verify('HMAC', hmac, sig, msg);

  return [
    aes.type,
    String(aes.extractable),
    String(rawAes.length),
    new TextDecoder().decode(pt),
    hmac.type,
    String(rawHmac.length),
    String(ok),
  ].join('|');
}

export async function aesGcm(): Promise<string> {
  const raw = new Uint8Array(32);
  for (let i = 0; i < 32; i++) raw[i] = i * 7 + 3;
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', true, ['encrypt', 'decrypt']);
  const iv12 = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const iv16 = new Uint8Array(16);
  for (let i = 0; i < 16; i++) iv16[i] = 0xa0 + i;
  const aad = new TextEncoder().encode('associated-header-data');
  const plain = new TextEncoder().encode('Hello AES-GCM authenticated encryption across multiple blocks!!');

  const ct1 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv12 }, key, plain));
  const pt1 = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv12 }, key, ct1));

  const ct2 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv16, additionalData: aad, tagLength: 96 }, key, plain));
  const pt2 = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv16, additionalData: aad, tagLength: 96 }, key, ct2));

  // Tampered ciphertext must reject
  const badCt = ct2.slice();
  badCt[0] = (badCt[0]! ^ 0xff) & 0xff;
  let tamperErr = '';
  try {
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv16, additionalData: aad, tagLength: 96 }, key, badCt);
  } catch (e) {
    tamperErr = e instanceof DOMException ? e.name + ':' + e.message : String(e);
  }

  let tagErr = '';
  try {
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv12, tagLength: 50 }, key, plain);
  } catch (e) {
    tagErr = e instanceof DOMException ? e.name + ':' + e.message : String(e);
  }

  const gen = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt', 'decrypt']);
  const ct3 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv12 }, gen, plain));
  const pt3 = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv12 }, gen, ct3));

  return [
    key.algorithm.name,
    hex(ct1),
    new TextDecoder().decode(pt1),
    hex(ct2),
    new TextDecoder().decode(pt2),
    tamperErr,
    tagErr,
    gen.algorithm.name,
    new TextDecoder().decode(pt3),
  ].join('|');
}

export async function aesKwAndDeriveHmac(): Promise<string> {
  const kekRaw = new Uint8Array(16);
  for (let i = 0; i < 16; i++) kekRaw[i] = i;
  const kek = await crypto.subtle.importKey('raw', kekRaw, 'AES-KW', true, ['wrapKey', 'unwrapKey']);

  const innerRaw = new Uint8Array(24);
  for (let i = 0; i < 24; i++) innerRaw[i] = 0x10 + i;
  const inner = await crypto.subtle.importKey('raw', innerRaw, 'AES-GCM', true, ['encrypt', 'decrypt']);

  const wrapped = new Uint8Array(await crypto.subtle.wrapKey('raw', inner, kek, 'AES-KW'));
  const unwrapped = await crypto.subtle.unwrapKey('raw', wrapped, kek, 'AES-KW', 'AES-GCM', true, ['encrypt', 'decrypt']);
  const exported = new Uint8Array(await crypto.subtle.exportKey('raw', unwrapped));

  // Derive HMAC and AES-GCM keys via PBKDF2 and HKDF
  const enc = new TextEncoder();
  const pw = await crypto.subtle.importKey('raw', enc.encode('pw'), 'PBKDF2', false, ['deriveKey']);
  const derivedHmac = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('s'), iterations: 10, hash: 'SHA-256' },
    pw,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    true,
    ['sign', 'verify'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', derivedHmac, enc.encode('msg')));

  const ikm = await crypto.subtle.importKey('raw', enc.encode('ikm'), 'HKDF', false, ['deriveKey']);
  const derivedGcm = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('s'), info: enc.encode('i') },
    ikm,
    { name: 'AES-GCM', length: 128 },
    true,
    ['encrypt', 'decrypt'],
  );
  const derivedGcmRaw = new Uint8Array(await crypto.subtle.exportKey('raw', derivedGcm));

  return [
    kek.algorithm.name,
    hex(wrapped),
    unwrapped.algorithm.name,
    hex(exported),
    derivedHmac.algorithm.name,
    hex(sig),
    derivedGcm.algorithm.name,
    hex(derivedGcmRaw),
  ].join('|');
}
`);
});

// Algorithm names and key formats chosen at run time (a const local or an unchanged parameter
// of string literal types), and a key's algorithm held as a value.
test('Web Crypto algorithm names and formats chosen at run time, and key.algorithm as a value, match Node.js', async t => {
  await matchesNode(t, `
function hex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

type AesName = 'AES-GCM' | 'AES-CBC' | 'AES-CTR' | 'AES-KW';

async function aesKey(name: AesName, raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name }, true, ['wrapKey']);
}

async function seal(name: 'AES-GCM' | 'AES-CBC', key: CryptoKey, data: Uint8Array<ArrayBuffer>): Promise<string> {
  const iv = new Uint8Array(16);
  for (let i = 0; i < 16; i++) iv[i] = i;
  return hex(new Uint8Array(await crypto.subtle.encrypt({ name, iv }, key, data)));
}

async function exported(format: 'spki' | 'pkcs8' | 'raw', key: CryptoKey): Promise<string> {
  try {
    return String((await crypto.subtle.exportKey(format, key)).byteLength);
  } catch (error) {
    return (error as Error).name + ': ' + (error as Error).message;
  }
}

function describe(key: CryptoKey): string {
  const algorithm = key.algorithm as AesKeyAlgorithm;
  return algorithm.name + '/' + String(algorithm.length);
}

function curveOf(algorithm: EcKeyAlgorithm): string {
  return algorithm.namedCurve;
}

export async function runtime(): Promise<string> {
  const subtle = crypto.subtle;
  const out: string[] = [];
  const raw = new Uint8Array([1, 4, 7, 10, 13, 16, 19, 22, 25, 28, 31, 34, 37, 40, 43, 46]);
  for (const name of ['AES-GCM', 'AES-CBC', 'AES-CTR', 'AES-KW'] as const) {
    out.push(describe(await aesKey(name, raw)));
  }
  const data = new TextEncoder().encode('chosen at run time');
  for (const name of ['AES-GCM', 'AES-CBC'] as const) {
    const key = await subtle.importKey('raw', raw, name, false, ['encrypt']);
    out.push(await seal(name, key, data));
  }
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, ['sign', 'verify']);
  for (const format of ['spki', 'pkcs8', 'raw'] as const) {
    out.push(format + ' ' + await exported(format, pair.publicKey) + ' ' + await exported(format, pair.privateKey));
  }
  const algorithm = pair.publicKey.algorithm as EcKeyAlgorithm;
  out.push(algorithm.name, algorithm.namedCurve, curveOf(algorithm), curveOf(pair.privateKey.algorithm as EcKeyAlgorithm));
  out.push(String(algorithm === pair.publicKey.algorithm), String(algorithm === pair.privateKey.algorithm));
  const hmac = await subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-384' }, true, ['sign']);
  const hmacAlgorithm: KeyAlgorithm = hmac.algorithm;
  const detailed = hmacAlgorithm as HmacKeyAlgorithm;
  out.push(hmacAlgorithm.name, detailed.hash.name, String(detailed.length));
  return out.join('\\n');
}
`);
});

// Node.js's experimental SHA3 hashes as the hash of HMAC, PBKDF2, HKDF, ECDSA and RSA keys,
// literal and computed at run time: one ExperimentalWarning per name, HMAC keys that need an
// explicit length, and JSON Web Keys without an `alg` (whose `alg` is then not checked).
test('SHA3 hashes in HMAC, PBKDF2, HKDF, ECDSA and RSA match Node.js, warnings included', async t => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 1024,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  const { key_ops: _ops, ext: _ext, alg: _alg, ...rsaJwk } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const { stderr, nodeStderr } = await matchesNode(t, `
const enc = new TextEncoder();
function hex(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i++) out += (view[i]! < 16 ? '0' : '') + view[i]!.toString(16);
  return out;
}
async function hmac(hash: string): Promise<string> {
  const out: string[] = [hash];
  try {
    const key = await crypto.subtle.importKey('raw', enc.encode('secret key'), { name: 'HMAC', hash }, true, ['sign', 'verify']);
    const signature = await crypto.subtle.sign('HMAC', key, enc.encode('data'));
    out.push(hex(signature), String(await crypto.subtle.verify('HMAC', key, signature, enc.encode('data'))));
    const algorithm = key.algorithm as HmacKeyAlgorithm;
    out.push(algorithm.hash.name, String(algorithm.length), JSON.stringify(await crypto.subtle.exportKey('jwk', key)));
  } catch (e) { out.push('error ' + String(e)); }
  try { await crypto.subtle.generateKey({ name: 'HMAC', hash }, true, ['sign']); out.push('generated'); } catch (e) { out.push('error ' + String(e)); }
  try {
    const key = await crypto.subtle.generateKey({ name: 'HMAC', hash, length: 200 }, true, ['sign']);
    out.push(String((key.algorithm as HmacKeyAlgorithm).length), String((await crypto.subtle.exportKey('raw', key)).byteLength));
  } catch (e) { out.push('error ' + String(e)); }
  return out.join(' ');
}
async function kdf(hash: string): Promise<string> {
  const out: string[] = [hash];
  try {
    const pbkdf2 = await crypto.subtle.importKey('raw', enc.encode('password'), 'PBKDF2', false, ['deriveBits']);
    out.push(hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash, salt: enc.encode('salt'), iterations: 3 }, pbkdf2, 256)));
    const hkdf = await crypto.subtle.importKey('raw', enc.encode('input key'), 'HKDF', false, ['deriveBits']);
    out.push(hex(await crypto.subtle.deriveBits({ name: 'HKDF', hash, salt: enc.encode('salt'), info: enc.encode('info') }, hkdf, 384)));
  } catch (e) { out.push('error ' + String(e)); }
  return out.join(' ');
}
async function ecdsa(hash: string): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, ['sign', 'verify']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash }, pair.privateKey, enc.encode('message'));
  return [hash, String(signature.byteLength),
    String(await crypto.subtle.verify({ name: 'ECDSA', hash }, pair.publicKey, signature, enc.encode('message'))),
    String(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-384' }, pair.publicKey, signature, enc.encode('message')))].join(' ');
}
async function rsa(hash: string): Promise<string> {
  const out: string[] = [hash];
  const pkcs1 = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash }, true, ['sign', 'verify']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pkcs1.privateKey, enc.encode('message'));
  out.push(String(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pkcs1.publicKey, signature, enc.encode('message'))));
  const jwk = await crypto.subtle.exportKey('jwk', pkcs1.publicKey);
  out.push(String(jwk.alg), (pkcs1.publicKey.algorithm as RsaHashedKeyAlgorithm).hash.name);
  const pss = await crypto.subtle.generateKey({ name: 'RSA-PSS', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash }, false, ['sign', 'verify']);
  const salted = await crypto.subtle.sign({ name: 'RSA-PSS', saltLength: 20 }, pss.privateKey, enc.encode('message'));
  out.push(String(await crypto.subtle.verify({ name: 'RSA-PSS', saltLength: 20 }, pss.publicKey, salted, enc.encode('message'))));
  const oaep = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash }, false, ['encrypt', 'decrypt']);
  try {
    const sealed = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, oaep.publicKey, enc.encode('plain text'));
    out.push(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, oaep.privateKey, sealed)));
  } catch (e) { out.push('error ' + String(e)); }
  return out.join(' ');
}
export async function hashes(): Promise<string> {
  const out: string[] = [];
  for (const hash of ['SHA3-256', 'sha3-384', 'SHA3-512', 'SHA-256']) {
    out.push(await hmac(hash), await kdf(hash), await ecdsa(hash), await rsa(hash));
  }
  return out.join('\\n');
}
// PKCS#1 v1.5 signatures are deterministic: with a fixed key they show the DigestInfo
// prefixes of the SHA3 hashes.
export async function pkcs1(): Promise<string> {
  const out: string[] = [];
  for (const hash of ['SHA3-256', 'SHA3-384', 'SHA3-512']) {
    const key = await crypto.subtle.importKey('jwk', ${JSON.stringify(rsaJwk)}, { name: 'RSASSA-PKCS1-v1_5', hash }, false, ['sign']);
    out.push(hash + ' ' + hex(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode('fixed'))));
  }
  return out.join('\\n');
}
// Literal SHA3 hashes, and a JSON Web Key whose alg names another hash.
export async function literals(): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode('k'), { name: 'HMAC', hash: 'SHA3-256' }, false, ['sign']);
  const generated = await crypto.subtle.generateKey({ name: 'HMAC', hash: { name: 'SHA3-512' }, length: 64 }, false, ['sign']);
  const imported = await crypto.subtle.importKey('jwk', { kty: 'oct', k: 'c2VjcmV0', alg: 'HS256' }, { name: 'HMAC', hash: 'SHA3-384' }, false, ['sign']);
  let other = '';
  try { await crypto.subtle.importKey('jwk', { kty: 'oct', k: 'c2VjcmV0', alg: 'HS3-256' }, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); }
  catch (e) { other = String(e); }
  return [hex(await crypto.subtle.sign('HMAC', key, enc.encode('x'))), (generated.algorithm as HmacKeyAlgorithm).hash.name,
    (imported.algorithm as HmacKeyAlgorithm).hash.name, other].join(' ');
}
`);
  const warnings = text => text.split(/\r?\n/u).filter(line => line && !line.startsWith('(Use `node --trace-warnings'))
    .map(line => line.replace(/^\([^:]+:\d+\) /u, '(pid) '));
  assert.deepEqual(warnings(stderr), warnings(nodeStderr));
  assert.equal(warnings(nodeStderr).length, 3);
});

// digest's name is matched at run time, including Node.js's experimental SHA3 digests (with
// its ExperimentalWarning, once per process for each) and the cSHAKE names, which need a length.
test('digest of an algorithm name typed string matches Node.js, SHA3 and its warnings included', async t => {
  const { stderr, nodeStderr } = await matchesNode(t, `
function hex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += (bytes[i]! < 16 ? '0' : '') + bytes[i]!.toString(16);
  return out;
}
async function hash(name: string, data: Uint8Array): Promise<string> {
  try {
    return name + ' ' + hex(new Uint8Array(await crypto.subtle.digest(name, data as BufferSource)));
  } catch (e) {
    return name + ' ' + (e as Error).name + ': ' + (e as Error).message + ' ' + String((e as { code?: unknown }).code);
  }
}
export async function digests(): Promise<string> {
  const data = new TextEncoder().encode('digest me');
  const out: string[] = [];
  for (const name of ['SHA-256', 'sha-1', 'SHA3-256', 'sha3-384', 'SHA3-512', 'Sha3-256', 'cSHAKE128', 'cshake256', 'MD5', 'SHA-224', 'HMAC', '']) {
    out.push(await hash(name, data));
  }
  out.push(hex(new Uint8Array(await crypto.subtle.digest({ name: 'SHA3-384' }, data))));
  return out.join('\\n');
}
`);
  const warnings = text => text.split(/\r?\n/u).filter(line => line && !line.startsWith('(Use `node --trace-warnings'))
    .map(line => line.replace(/^\([^:]+:\d+\) /u, '(pid) '));
  assert.deepEqual(warnings(stderr), warnings(nodeStderr));
  assert.equal(warnings(nodeStderr).length, 5);
});
