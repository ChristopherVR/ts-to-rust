// Web Crypto wrapKey and unwrapKey in every key format (raw, spki, pkcs8, jwk) with AES-KW,
// AES-GCM, AES-CBC, AES-CTR and RSA-OAEP, matching Node.js byte for byte where the cipher is
// deterministic, and Node.js's errors (see docs/language/host-apis.md#crypto-subtle).
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

const HELPERS = `
function hex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function filled(length: number, start: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = (start + i * 7) & 255;
  return bytes;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
`;

test('wrapKey and unwrapKey of secret keys with the AES ciphers match Node.js byte for byte', async t => {
  await matchesNode(t, HELPERS + `
export async function symmetric(): Promise<string> {
  const subtle = crypto.subtle;
  const hmac = await subtle.importKey('raw', filled(32, 1), { name: 'HMAC', hash: 'SHA-256' }, true, ['sign', 'verify']);
  const gcm = await subtle.importKey('raw', filled(32, 2), 'AES-GCM', true, ['wrapKey', 'unwrapKey']);
  const cbc = await subtle.importKey('raw', filled(16, 3), 'AES-CBC', true, ['wrapKey', 'unwrapKey']);
  const ctr = await subtle.importKey('raw', filled(24, 4), 'AES-CTR', true, ['wrapKey', 'unwrapKey']);
  const kw = await subtle.importKey('raw', filled(16, 5), 'AES-KW', true, ['wrapKey', 'unwrapKey']);
  const iv = filled(12, 6);
  const additionalData = filled(5, 7);
  const out: string[] = [];
  const byGcm = new Uint8Array(await subtle.wrapKey('raw', hmac, gcm, { name: 'AES-GCM', iv, additionalData, tagLength: 96 }));
  const byCbc = new Uint8Array(await subtle.wrapKey('raw', hmac, cbc, { name: 'AES-CBC', iv: filled(16, 8) }));
  const byCtr = new Uint8Array(await subtle.wrapKey('raw', hmac, ctr, { name: 'AES-CTR', counter: filled(16, 9), length: 32 }));
  const byKw = new Uint8Array(await subtle.wrapKey('raw', hmac, kw, 'AES-KW'));
  out.push(hex(byGcm), hex(byCbc), hex(byCtr), hex(byKw));
  const jwkGcm = new Uint8Array(await subtle.wrapKey('jwk', hmac, gcm, { name: 'AES-GCM', iv }));
  const jwkKw = new Uint8Array(await subtle.wrapKey('jwk', hmac, kw, 'AES-KW'));
  out.push(hex(jwkGcm), String(jwkKw.length));

  const back = [
    await subtle.unwrapKey('raw', byGcm, gcm, { name: 'AES-GCM', iv, additionalData, tagLength: 96 }, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']),
    await subtle.unwrapKey('raw', byCbc, cbc, { name: 'AES-CBC', iv: filled(16, 8) }, { name: 'HMAC', hash: 'SHA-256' }, true, ['verify']),
    await subtle.unwrapKey('raw', byCtr, ctr, { name: 'AES-CTR', counter: filled(16, 9), length: 32 }, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']),
    await subtle.unwrapKey('raw', byKw, kw, 'AES-KW', { name: 'HMAC', hash: 'SHA-1' }, true, ['sign']),
    await subtle.unwrapKey('jwk', jwkGcm, gcm, { name: 'AES-GCM', iv }, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']),
    await subtle.unwrapKey('jwk', jwkKw, kw, 'AES-KW', { name: 'HMAC', hash: 'SHA-256' }, true, ['verify']),
  ];
  for (const key of back) {
    out.push(key.algorithm.name + ' ' + (key.algorithm as HmacKeyAlgorithm).hash.name + ' ' + key.usages.join(',') + ' ' + String(key.extractable));
  }
  out.push(hex(new Uint8Array(await subtle.exportKey('raw', back[0]!))));
  out.push(hex(new Uint8Array(await subtle.exportKey('raw', back[5]!))));
  const aes = await subtle.unwrapKey('raw', await subtle.wrapKey('raw', cbc, kw, 'AES-KW'), kw, 'AES-KW', 'AES-CBC', true, ['encrypt']);
  out.push(aes.algorithm.name + ' ' + String((aes.algorithm as AesKeyAlgorithm).length) + ' ' + hex(new Uint8Array(await subtle.exportKey('raw', aes))));
  const aesJwk = await subtle.unwrapKey('jwk', await subtle.wrapKey('jwk', ctr, gcm, { name: 'AES-GCM', iv }), gcm, { name: 'AES-GCM', iv }, 'AES-CTR', true, ['wrapKey']);
  out.push(aesJwk.algorithm.name + ' ' + aesJwk.usages.join(','));
  return out.join('\\n');
}
`);
});

test('wrapKey and unwrapKey of asymmetric keys in the spki, pkcs8 and jwk formats, and with RSA-OAEP, round-trip as in Node.js', async t => {
  await matchesNode(t, HELPERS + `
export async function asymmetric(): Promise<string> {
  const subtle = crypto.subtle;
  const gcm = await subtle.importKey('raw', filled(16, 2), 'AES-GCM', true, ['wrapKey', 'unwrapKey']);
  const kw = await subtle.importKey('raw', filled(32, 5), 'AES-KW', true, ['wrapKey', 'unwrapKey']);
  const iv = filled(12, 6);
  const out: string[] = [];
  const ec = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', ec.privateKey));
  const wrappedPkcs8 = new Uint8Array(await subtle.wrapKey('pkcs8', ec.privateKey, gcm, { name: 'AES-GCM', iv }));
  out.push(String(wrappedPkcs8.length));
  const privateBack = await subtle.unwrapKey('pkcs8', wrappedPkcs8, gcm, { name: 'AES-GCM', iv }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  out.push(privateBack.type + ' ' + (privateBack.algorithm as EcKeyAlgorithm).namedCurve + ' ' + String(same(pkcs8, new Uint8Array(await subtle.exportKey('pkcs8', privateBack)))));
  const spki = new Uint8Array(await subtle.exportKey('spki', ec.publicKey));
  const wrappedSpki = new Uint8Array(await subtle.wrapKey('spki', ec.publicKey, gcm, { name: 'AES-GCM', iv }));
  const publicBack = await subtle.unwrapKey('spki', wrappedSpki, gcm, { name: 'AES-GCM', iv }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
  out.push(publicBack.type + ' ' + String(same(spki, new Uint8Array(await subtle.exportKey('spki', publicBack)))));
  const wrappedJwk = new Uint8Array(await subtle.wrapKey('jwk', ec.privateKey, kw, 'AES-KW'));
  out.push(String(wrappedJwk.length % 8));
  const jwkBack = await subtle.unwrapKey('jwk', wrappedJwk, kw, 'AES-KW', { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  out.push(jwkBack.type + ' ' + String(same(pkcs8, new Uint8Array(await subtle.exportKey('pkcs8', jwkBack)))));
  const signature = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, jwkBack, filled(10, 1));
  out.push(String(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicBack, signature, filled(10, 1))));
  const edRaw = await subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const edWrapped = await subtle.wrapKey('raw', edRaw.publicKey, gcm, { name: 'AES-GCM', iv });
  const edBack = await subtle.unwrapKey('raw', edWrapped, gcm, { name: 'AES-GCM', iv }, 'Ed25519', true, ['verify']);
  out.push(edBack.algorithm.name + ' ' + edBack.type);

  const rsa = await subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-1' }, true, ['wrapKey', 'unwrapKey']);
  const secret = await subtle.importKey('raw', filled(16, 11), 'AES-GCM', true, ['encrypt', 'decrypt']);
  const label = filled(3, 12);
  const sealed = new Uint8Array(await subtle.wrapKey('raw', secret, rsa.publicKey, { name: 'RSA-OAEP', label }));
  const opened = await subtle.unwrapKey('raw', sealed, rsa.privateKey, { name: 'RSA-OAEP', label }, 'AES-GCM', true, ['decrypt']);
  out.push(String(sealed.length) + ' ' + hex(new Uint8Array(await subtle.exportKey('raw', opened))) + ' ' + opened.usages.join(','));
  try {
    await subtle.wrapKey('jwk', await subtle.importKey('raw', filled(64, 1), { name: 'HMAC', hash: 'SHA-512' }, true, ['sign']), rsa.publicKey, { name: 'RSA-OAEP' });
  } catch (error) {
    out.push((error as Error).name + ': ' + (error as Error).message);
  }
  return out.join('\\n');
}
`);
});

test('wrapKey and unwrapKey reject as Node.js does', async t => {
  await matchesNode(t, HELPERS + `
async function wrapped(pending: Promise<ArrayBuffer>): Promise<string> {
  try {
    await pending;
    return 'ok';
  } catch (error) {
    return (error as Error).name + ': ' + (error as Error).message;
  }
}

async function unwrapped(pending: Promise<CryptoKey>): Promise<string> {
  try {
    await pending;
    return 'ok';
  } catch (error) {
    return (error as Error).name + ': ' + (error as Error).message;
  }
}

export async function errors(): Promise<string> {
  const subtle = crypto.subtle;
  const iv = filled(12, 6);
  const hmac = await subtle.importKey('raw', filled(20, 1), { name: 'HMAC', hash: 'SHA-1' }, true, ['sign']);
  const locked = await subtle.importKey('raw', filled(32, 1), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const encryptOnly = await subtle.importKey('raw', filled(16, 2), 'AES-GCM', true, ['encrypt', 'decrypt']);
  const both = await subtle.importKey('raw', filled(16, 2), 'AES-GCM', true, ['encrypt', 'unwrapKey']);
  const kw = await subtle.importKey('raw', filled(16, 5), 'AES-KW', true, ['wrapKey', 'unwrapKey']);
  const cbc = await subtle.importKey('raw', filled(16, 3), 'AES-CBC', true, ['wrapKey']);
  const out: string[] = [];
  out.push(await wrapped(subtle.wrapKey('raw', hmac, encryptOnly, { name: 'AES-GCM', iv })));
  out.push(await wrapped(subtle.wrapKey('raw', hmac, kw, { name: 'AES-GCM', iv })));
  out.push(await wrapped(subtle.wrapKey('raw', locked, encryptOnly, { name: 'AES-GCM', iv })));
  out.push(await wrapped(subtle.wrapKey('spki', hmac, kw, 'AES-KW')));
  out.push(await wrapped(subtle.wrapKey('raw', hmac, kw, 'AES-KW')));
  out.push(await wrapped(subtle.wrapKey('raw', hmac, cbc, { name: 'AES-CBC', iv })));
  for (const text of ['{"a":', 'null', '[]', '5', '{"kty":"oct","k":"AAAA"}']) {
    const data = await subtle.encrypt({ name: 'AES-GCM', iv }, both, new TextEncoder().encode(text));
    out.push(await unwrapped(subtle.unwrapKey('jwk', data, both, { name: 'AES-GCM', iv }, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign'])));
  }
  const sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, both, filled(16, 1)));
  out.push(await unwrapped(subtle.unwrapKey('raw', sealed, encryptOnly, { name: 'AES-GCM', iv }, 'AES-GCM', true, ['encrypt'])));
  out.push(await unwrapped(subtle.unwrapKey('raw', sealed, both, { name: 'AES-GCM', iv }, 'AES-GCM', true, ['sign'])));
  out.push(await unwrapped(subtle.unwrapKey('raw', sealed, both, { name: 'AES-GCM', iv }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify'])));
  sealed[0] = sealed[0]! ^ 1;
  out.push(await unwrapped(subtle.unwrapKey('raw', sealed, both, { name: 'AES-GCM', iv }, 'AES-GCM', true, ['encrypt'])));
  const order: string[] = [];
  const pending = subtle.wrapKey('raw', hmac, encryptOnly, { name: 'AES-GCM', iv }).then(() => { order.push('fulfilled'); }, () => { order.push('rejected'); });
  Promise.resolve().then(() => order.push('m1')).then(() => order.push('m2')).then(() => order.push('m3'));
  await pending;
  await Promise.resolve();
  out.push(order.join(','));
  const early: string[] = [];
  const exported = subtle.wrapKey('raw', locked, both, { name: 'AES-GCM', iv }).then(() => { early.push('fulfilled'); }, () => { early.push('rejected'); });
  Promise.resolve().then(() => early.push('m1')).then(() => early.push('m2')).then(() => early.push('m3'));
  await exported;
  await Promise.resolve();
  await Promise.resolve();
  out.push(early.join(','));
  return out.join('\\n');
}
`);
});

// Node.js neither wraps nor encrypts with HMAC, ECDSA, PBKDF2, ...: it rejects the call with
// NotSupportedError before it exports or decrypts anything, in the same job.
test('wrapKey and unwrapKey with an algorithm that cannot encrypt reject as Node.js does', async t => {
  await matchesNode(t, HELPERS + `
async function wrapped(label: string, run: () => Promise<ArrayBuffer>): Promise<string> {
  try { await run(); return label + ' ok'; } catch (e) { return label + ' ' + (e as Error).name + ': ' + (e as Error).message; }
}
async function unwrapped(label: string, run: () => Promise<CryptoKey>): Promise<string> {
  try { await run(); return label + ' ok'; } catch (e) { return label + ' ' + (e as Error).name + ': ' + (e as Error).message; }
}
export async function unencrypting(): Promise<string> {
  const subtle = crypto.subtle;
  const locked = await subtle.importKey('raw', filled(16, 1), 'AES-GCM', false, ['encrypt']);
  const hmac = await subtle.importKey('raw', filled(16, 2), { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
  const out = [
    await wrapped('hmac', () => subtle.wrapKey('raw', locked, hmac, 'HMAC')),
    await wrapped('ecdsa', () => subtle.wrapKey('jwk', hmac, locked, { name: 'ECDSA' })),
    await wrapped('pbkdf2', () => subtle.wrapKey('raw', hmac, locked, 'PBKDF2')),
    await wrapped('misspelt', () => subtle.wrapKey('raw', hmac, locked, 'AES-GMC')),
    await unwrapped('unwrap', () => subtle.unwrapKey('raw', filled(16, 3), hmac, 'HMAC', 'AES-GCM', true, ['encrypt'])),
    await unwrapped('unwrap jwk', () => subtle.unwrapKey('jwk', filled(16, 3), hmac, { name: 'Ed25519' }, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])),
  ];
  const order: string[] = [];
  const pending = subtle.wrapKey('raw', locked, hmac, 'X25519').then(() => { order.push('fulfilled'); }, () => { order.push('rejected'); });
  Promise.resolve().then(() => order.push('m1')).then(() => order.push('m2'));
  order.push('sync');
  await pending;
  await Promise.resolve();
  out.push(order.join(','));
  return out.join('\\n');
}
`);
});
