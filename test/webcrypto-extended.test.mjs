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
