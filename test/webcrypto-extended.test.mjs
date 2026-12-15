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
`);
});
