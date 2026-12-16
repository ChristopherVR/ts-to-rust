import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dependencies, matchesNode, runRust, success, workspace } from './support/host.mjs';

// Keys, signatures and ciphertexts below were made by Node.js 24 (`crypto.subtle`), so the
// compiled program cross-checks against Node.js's own output: randomized ECDSA and RSA-PSS
// signatures and RSA-OAEP ciphertexts verify and decrypt both ways, and deterministic results
// (Ed25519 and RSASSA-PKCS1-v1_5 signatures, key agreement, key encodings) are compared exactly.
test('Web Crypto ECDSA, ECDH, Ed25519, X25519, RSA and the spki, pkcs8 and jwk formats match Node.js', async t => {
  await matchesNode(t, `
const ed25519Pkcs8 = '302e020100300506032b65700422042047f9ca48213a51ab683b2ce8bc7f277308257be632eb373d2695cafc995c2571';
const ec256Pkcs8 = '308187020100301306072a8648ce3d020106082a8648ce3d030107046d306b0201010420d851007cc9eb6daa1e6523a654dc7d272ed0575a8dae443f4f8847bffa360c7da144034200040acfbe85f586e459102b152ce1d6559b10f4c859a2084940415df95dc562f767f7b135cc274c914b38ee71e4d1335f7e2dd40c79563c77a31dc7914828675a9d';
const ec256Spki = '3059301306072a8648ce3d020106082a8648ce3d030107034200040acfbe85f586e459102b152ce1d6559b10f4c859a2084940415df95dc562f767f7b135cc274c914b38ee71e4d1335f7e2dd40c79563c77a31dc7914828675a9d';
const ec256Sig = '79165e325dd5fa3bb55c174e40926e6f6b8f73bb0134bd210bc0071b45ed0cddd3482ea90e619bdd3ba5bba3c5ec26648cfb06133d061144066ca6a6e4bc82a4';
const ecdh256Pkcs8 = '308187020100301306072a8648ce3d020106082a8648ce3d030107046d306b02010104209a6415ba408b1edbe433e76553916c194cfc9d5f408d3364454a20e626c30206a1440342000480e5759bae13e3ad6500bec0b9ad997c73b86495cf0891fb77d6cc98d59c0cd3880e3e8f91fd166ceec9370151f34efd6ed3f476cfbf96a9f9c4abae9f061403';
const ecdh256Raw = '0480e5759bae13e3ad6500bec0b9ad997c73b86495cf0891fb77d6cc98d59c0cd3880e3e8f91fd166ceec9370151f34efd6ed3f476cfbf96a9f9c4abae9f061403';
const ec384Pkcs8 = '3081b6020100301006072a8648ce3d020106052b8104002204819e30819b0201010430339e32870a0eaf92456ba53bc2e5cb90929596c5194e350b28b1cca496def8ca59d243c9596994e0a30319f175658e2fa164036200043a8f2be4a74d69202b0aaa08d10318c59e7e50e3ddf7671390ebd88267646b3495a360bc56c64d57fb51d01983542ef5ee7793c711f61ddfe358f241726e51ba1e9683dee72125f8bd7cdba0bec0d0d262866b454e6ee6722d269ece560c9bfc';
const ec384Spki = '3076301006072a8648ce3d020106052b81040022036200043a8f2be4a74d69202b0aaa08d10318c59e7e50e3ddf7671390ebd88267646b3495a360bc56c64d57fb51d01983542ef5ee7793c711f61ddfe358f241726e51ba1e9683dee72125f8bd7cdba0bec0d0d262866b454e6ee6722d269ece560c9bfc';
const ec384Sig = '388e06bae35fd55ceca595246fd8fc5256785e2d91730730805f630a30b0d3cc14221ad60c1f25a19baf15d228262c02df9f714624ef1bc6a54268656bead1cea52cb592fc775054898b053a2f57910c738938a94393d242e026a91cedb09064';
const ecdh384Pkcs8 = '3081b6020100301006072a8648ce3d020106052b8104002204819e30819b0201010430e3f5badca7bd6fa85be0ff584c63b74afd9dd7596bd96274afeb73265da9ee9088a54f051f12b0a0024f5271404f3d6aa16403620004b66f9de9f1ace717492b06d0bdb82e179de23d0f1ad4e70d0da25122823f27aee2ac560b44f2f339142de607264648631950e6459c39c85838e2b18905be7d7867bfe02017520bd5bf3af75e57d683e6fda562c4d47f3ad046ba7df94f1de0c9';
const ecdh384Raw = '04b66f9de9f1ace717492b06d0bdb82e179de23d0f1ad4e70d0da25122823f27aee2ac560b44f2f339142de607264648631950e6459c39c85838e2b18905be7d7867bfe02017520bd5bf3af75e57d683e6fda562c4d47f3ad046ba7df94f1de0c9';
const ec521Pkcs8 = '3081ee020100301006072a8648ce3d020106052b810400230481d63081d30201010442013b37239c9bbe172704245d971d035511705a742a5b453333603a15691046d3b6988d3abba36537841e765876e97e2c91c29497d2cfdd37aff4f95b821ad4e04866a18189038186000401f14d72fb1d7aea9f2cd027d1cc710fb68e6bfb78c211d3620aa5762cd64fd005659be14d26bb6d63208be1a8f4f216a2997ce0234cc35d57465600ba3d38eb073300f594f579d28df5ae23f3299eb228d158bd6a6543872fc2ce0c91ab97e466297e2cf9cfe072e0b00f7fef61eb9b8e653dc591f87e73d9ba425729e9ac916d1cfb4f';
const ec521Spki = '30819b301006072a8648ce3d020106052b81040023038186000401f14d72fb1d7aea9f2cd027d1cc710fb68e6bfb78c211d3620aa5762cd64fd005659be14d26bb6d63208be1a8f4f216a2997ce0234cc35d57465600ba3d38eb073300f594f579d28df5ae23f3299eb228d158bd6a6543872fc2ce0c91ab97e466297e2cf9cfe072e0b00f7fef61eb9b8e653dc591f87e73d9ba425729e9ac916d1cfb4f';
const ec521Sig = '01546af6cf0d9d5afe2872b31749299b6f6b103589922c90c2f71cd6741df4bac70e5201d54edefdfda6d61ea078acca295b66f6348a1d5914929423fb552aa7b50d014a51379eebbd54fe2e5ba20672ab9005ef6cba793d68e2f8f6900adaa3c01a2f4d667ac59c052ce933e704a63a9900031d79880e42e9d78a047ab2b7c55bfb1e8a';
const ecdh521Pkcs8 = '3081ee020100301006072a8648ce3d020106052b810400230481d63081d302010104420166147d6aeaf88ff4085c2b8e6e7ef961dd73a80307fa7e373c2bf0a1f3fe2a6a6c7874243fd1c151a4ac83783e53a0356ed511c6da1cf5bc18852864f8fc172110a181890381860004015569bec00d1188d32706460983454528df61292bf2eb615426277187bf16c7c4c27f2d2aa999355efaac373d82572efd73ae2e53cbd9ad7efff5d5cd73220c16560047e160aa584f19b87367e4ce5a641bb005de65a95094f29de192b087c67c3d49730f30854542336b2e0939d35b7aa72c44f16585bdfb6777304a26488610e27373';
const ecdh521Raw = '04015569bec00d1188d32706460983454528df61292bf2eb615426277187bf16c7c4c27f2d2aa999355efaac373d82572efd73ae2e53cbd9ad7efff5d5cd73220c16560047e160aa584f19b87367e4ce5a641bb005de65a95094f29de192b087c67c3d49730f30854542336b2e0939d35b7aa72c44f16585bdfb6777304a26488610e27373';
const x25519Pkcs8 = '302e020100300506032b656e04220420f816caf75fd1a5561c0514005c91b18a2e4938873aa26d2c749180cbfc569140';
const x25519Raw = '19b01facd870c3ca0b9f79f8d3c6fafe1aa41b4d269ccb72fbf946e13ea81c38';
const rsaPkcs8 = '30820277020100300d06092a864886f70d0101010500048202613082025d02010002818100d230a9849dbcec8d420f205e98404ac45299ee4f4cf49ed0cff4c23fea18bfc5499453bf0e0b699fd2cc8210396e56da65a4a60bf98fb587dffa282b7668328e0cc4f3c854ded886965f47a6b8bc843f1bd70cced16abd55bab5bcae570aff322e73a3076d1f0e8162b699e77bcb68ea1e953d3f31fb6c562774aac3819f0c0102030100010281810088941842d52082f15300733f245d7a77d158b6b28ec5d140cc3035dcc427aaccee7fd45f2c281c4d3ef3a67c16656d48628db75bc6a12c0b0b6e08961d4d9db2e47040051cc38731b6ef8ca83da27ffbe84a59da71ff9e3856b61441a667637812655b9b82819a34a45c059ed7ec7e1020846a0bf461cc03c56b393024325635024100ecd79c608b8df3102b2634fba62b18a6f8bc70230b84acecdc587fd15a2e9869aa97f705d5058ea0a3ecdbeeb1fb8802e19d3b627d9deedd0c55047a1deab283024100e331278baeb1759c6c3cbf972aab73d0c9b48dc50a50b4f80875d4bd53c1cd24f90cc17dfd53a1ecf50e524b66b44dc7ab1280aaa7fba4fbb8aace67c053b02b02405d62d2ad1ab9b8da6a3921710c5f37d436858eadb2cff8a3586aa8d3727ca6ea1b32da5af958bc9948a98f3aba0114eb15ecba4aa67f4c7cea6ce75c0349d463024100cb84b8fc341ddc51a7d4337ce3487b93495d68b25e2f362e0ac6233106dad13e91ab8f99a1594df0cb056d4b0651f66b2b20840a5c38dcee71daf0d398425fc9024076325e5710c02931a93a963cf53963c3f8581d1748823c82af072c83edf0adbd6d976a2e6b47eedfb5ed4557aa5127ddca8abe19dfa09f7b15b15f4e7d84261a';
const rsaSpki = '30819f300d06092a864886f70d010101050003818d0030818902818100d230a9849dbcec8d420f205e98404ac45299ee4f4cf49ed0cff4c23fea18bfc5499453bf0e0b699fd2cc8210396e56da65a4a60bf98fb587dffa282b7668328e0cc4f3c854ded886965f47a6b8bc843f1bd70cced16abd55bab5bcae570aff322e73a3076d1f0e8162b699e77bcb68ea1e953d3f31fb6c562774aac3819f0c010203010001';
const rsaPssSig = '2cc9e6ab97688ec520c98f5cb1588ae2555c158ca6514a65d7d926faeda10ab77a99613e2a64dc5df66cc95fbdce24f67e04f1d0eafb8c6b3e82304a561b8d20707e36992323b0842c1f817d79451ac0eacdab0ebddbceeb946dd390d5510780882c258590c148a55d4188a3d92e8ac21cea6294cc2fd484b48eb9e5177a76e6';
const rsaOaepCt = 'ac977bd64b22ead64b6d41eae62b7c4f4928f8dc822142aba9de040b01484d4c0306080e5dd5b6a813cf437035f8ed3bb173d563727993effa54273e64b4e75f3be78bd7547d5744b72295cd8086c33c353029742f70c0d0015ef3ea0ce83299075db4b7c156922b02c7ccc18f5731abb786d9ded083953612c14b8f12dabe5a';

function hex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += (bytes[i]! < 16 ? '0' : '') + bytes[i]!.toString(16);
  return out;
}
function fromHex(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(2 * i, 2 * i + 2), 16);
  return out;
}
function msg(): Uint8Array<ArrayBuffer> { return new TextEncoder().encode('cross-checked message') as Uint8Array<ArrayBuffer>; }

export async function ed25519(): Promise<string> {
  const key = await crypto.subtle.importKey('pkcs8', fromHex(ed25519Pkcs8), 'Ed25519', true, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', key, msg()));
  const jwk = await crypto.subtle.exportKey('jwk', key);
  const publicKey = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x ?? "" }, { name: 'Ed25519' }, true, ['verify']);
  const valid = await crypto.subtle.verify('Ed25519', publicKey, signature, msg());
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', publicKey));
  return [key.type, key.algorithm.name, key.usages.join(), hex(signature), String(valid), hex(spki), JSON.stringify(jwk)].join('|');
}

export async function ecdsa(): Promise<string> {
  const out: string[] = [];
  for (const [pkcs8, spki, sig, curve] of [[ec256Pkcs8, ec256Spki, ec256Sig, 'P-256'], [ec384Pkcs8, ec384Spki, ec384Sig, 'P-384'], [ec521Pkcs8, ec521Spki, ec521Sig, 'P-521']] as const) {
    const privateKey = await crypto.subtle.importKey('pkcs8', fromHex(pkcs8), { name: 'ECDSA', namedCurve: curve }, true, ['sign']);
    const publicKey = await crypto.subtle.importKey('spki', fromHex(spki), { name: 'ECDSA', namedCurve: curve }, true, ['verify']);
    const nodeValid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, fromHex(sig), msg());
    const own = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: { name: 'SHA-384' } }, privateKey, msg()));
    const ownValid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-384' }, publicKey, own, msg());
    const tampered = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, fromHex(sig), new Uint8Array(3));
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey));
    const reexported = hex(new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey))) === pkcs8;
    const jwk = await crypto.subtle.exportKey('jwk', privateKey);
    out.push([String(nodeValid), String(own.length), String(ownValid), String(tampered), hex(raw), String(reexported),
      JSON.stringify(jwk), (publicKey.algorithm as EcKeyAlgorithm).namedCurve, String(publicKey.extractable), publicKey.type].join(','));
  }
  return out.join('|');
}

export async function generated(): Promise<string> {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify', 'sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-512' }, privateKey, msg());
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const edSig = await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, msg());
  return [publicKey.usages.join(), privateKey.usages.join(), String(privateKey.extractable), String(publicKey.extractable),
    String(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-512' }, publicKey, signature, msg())),
    String(await crypto.subtle.verify({ name: 'Ed25519' }, pair.publicKey, edSig, msg())),
    pair.privateKey.algorithm.name].join('|');
}

export async function rsa(): Promise<string> {
  const pss = await crypto.subtle.importKey('spki', fromHex(rsaSpki), { name: 'RSA-PSS', hash: 'SHA-256' }, true, ['verify']);
  const pssPrivate = await crypto.subtle.importKey('pkcs8', fromHex(rsaPkcs8), { name: 'RSA-PSS', hash: 'SHA-256' }, true, ['sign']);
  const nodeValid = await crypto.subtle.verify({ name: 'RSA-PSS', saltLength: 32 }, pss, fromHex(rsaPssSig), msg());
  const own = await crypto.subtle.sign({ name: 'RSA-PSS', saltLength: 20 }, pssPrivate, msg());
  const ownValid = await crypto.subtle.verify({ name: 'RSA-PSS', saltLength: 20 }, pss, own, msg());
  const pkcs1 = await crypto.subtle.importKey('pkcs8', fromHex(rsaPkcs8), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' }, true, ['sign']);
  const pkcs1Sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pkcs1, msg()));
  const oaep = await crypto.subtle.importKey('pkcs8', fromHex(rsaPkcs8), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);
  const plain = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'RSA-OAEP', label: new Uint8Array([9, 255]) }, oaep, fromHex(rsaOaepCt)));
  const oaepPublic = await crypto.subtle.importKey('spki', fromHex(rsaSpki), { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['encrypt']);
  const ct = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, oaepPublic, new Uint8Array([1, 2, 3]));
  const back = new Uint8Array(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, oaep, ct));
  const jwk = await crypto.subtle.exportKey('jwk', pkcs1);
  return [String(nodeValid), String(new Uint8Array(own).length), String(ownValid), hex(pkcs1Sig), plain, hex(back),
    JSON.stringify(jwk), pkcs1.algorithm.name, String((pkcs1.algorithm as RsaHashedKeyAlgorithm).modulusLength), hex((pkcs1.algorithm as RsaHashedKeyAlgorithm).publicExponent), (pkcs1.algorithm as RsaHashedKeyAlgorithm).hash.name,
    hex(new Uint8Array(await crypto.subtle.exportKey('spki', oaepPublic)))].join('|');
}

export async function rsaGenerated(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-1' }, true, ['encrypt', 'decrypt', 'wrapKey']);
  const ct = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pair.publicKey, msg());
  const pt = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, pair.privateKey, ct));
  return [pt, pair.publicKey.usages.join(), pair.privateKey.usages.join(), String((pair.privateKey.algorithm as RsaHashedKeyAlgorithm).modulusLength)].join('|');
}

export async function ecdh(): Promise<string> {
  const out: string[] = [];
  for (const [pkcs8, raw, curve] of [[ecdh256Pkcs8, ecdh256Raw, 'P-256'], [ecdh384Pkcs8, ecdh384Raw, 'P-384'], [ecdh521Pkcs8, ecdh521Raw, 'P-521']] as const) {
    const privateKey = await crypto.subtle.importKey('pkcs8', fromHex(pkcs8), { name: 'ECDH', namedCurve: curve }, true, ['deriveBits', 'deriveKey']);
    const publicKey = await crypto.subtle.importKey('raw', fromHex(raw), { name: 'ECDH', namedCurve: curve }, true, []);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 100));
    const all = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, null));
    const aes = await crypto.subtle.deriveKey({ name: 'ECDH', public: publicKey }, privateKey, { name: 'AES-GCM', length: 128 }, true, ['encrypt']);
    out.push([hex(bits), hex(all), hex(new Uint8Array(await crypto.subtle.exportKey('raw', aes)))].join(','));
  }
  const x = await crypto.subtle.importKey('pkcs8', fromHex(x25519Pkcs8), 'X25519', false, ['deriveKey', 'deriveBits']);
  const y = await crypto.subtle.importKey('raw', fromHex(x25519Raw), { name: 'X25519' }, true, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: y }, x, 256));
  const hmac = await crypto.subtle.deriveKey({ name: 'X25519', public: y }, x, { name: 'HMAC', hash: 'SHA-1', length: 160 }, true, ['sign']);
  out.push(hex(shared), hex(new Uint8Array(await crypto.subtle.exportKey('raw', hmac))), JSON.stringify(await crypto.subtle.exportKey('jwk', y)));
  return out.join('|');
}

export async function jwk(): Promise<string> {
  const aes = await crypto.subtle.importKey('raw', fromHex('000102030405060708090a0b0c0d0e0f'), 'AES-GCM', true, ['encrypt', 'decrypt']);
  const exported = await crypto.subtle.exportKey('jwk', aes);
  const back = await crypto.subtle.importKey('jwk', exported, 'AES-GCM', true, ['encrypt']);
  const hmac = await crypto.subtle.importKey('jwk', { kty: 'oct', k: 'c2VjcmV0', alg: 'HS256' }, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
  const params = { name: 'HMAC', hash: 'SHA-256' };
  const sig = new Uint8Array(await crypto.subtle.sign(params, hmac, msg()));
  return [JSON.stringify(exported), hex(new Uint8Array(await crypto.subtle.exportKey('raw', back))), JSON.stringify(await crypto.subtle.exportKey('jwk', hmac)),
    hex(sig), String((hmac.algorithm as HmacKeyAlgorithm).length), (hmac.algorithm as HmacKeyAlgorithm).hash.name, String((aes.algorithm as AesKeyAlgorithm).length)].join('|');
}

function describe(error: unknown): string {
  return error instanceof Error ? \`\${error.name}: \${error.message}\` : "other";
}

export async function errors(): Promise<string> {
  const out: string[] = [];
  try { await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-192' }, true, ['sign']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['encrypt']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['verify']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.importKey('raw', new Uint8Array(31), 'Ed25519', true, ['verify']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.importKey('pkcs8', fromHex(ed25519Pkcs8), 'Ed25519', true, []); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.importKey('spki', fromHex(ec256Spki), { name: 'ECDSA', namedCurve: 'P-384' }, true, ['verify']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.importKey('jwk', { kty: 'oct', k: 'AAAA', ext: false }, 'AES-CBC', true, ['encrypt']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' }, { name: 'ECDSA', namedCurve: 'P-384' }, true, ['verify']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  try { await crypto.subtle.exportKey('pkcs8', pair.privateKey); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.exportKey('raw', pair.privateKey); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, msg()); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.sign({ name: 'ECDSA', hash: 'MD5' }, pair.privateKey, msg()); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.generateKey({ name: 'RSA-PSS', modulusLength: 256, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  try { await crypto.subtle.generateKey({ name: 'RSA-PSS', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 0, 0, 1]), hash: 'SHA-256' }, true, ['sign']); out.push("ok"); } catch (error) { out.push(error instanceof Error ? \`\${error.name}: \${error.message}\` : "other"); }
  return out.join('\\n');
}

export function clone(): string {
  const values = structuredClone([1, 2, 3], { transfer: [] });
  const other = structuredClone({ a: 'x' }, {});
  return \`\${values.join()}|\${other.a}\`;
}

export function floatRandom(): string {
  const floats = new Float64Array(2);
  try { crypto.getRandomValues(floats); return 'filled'; } catch (error) {
    return error instanceof DOMException ? \`\${error.name}: \${error.message}: \${error.code}\` : 'other';
  }
}

export async function runtimeParameters(): Promise<string> {
  const out: string[] = [];
  for (const hash of ['SHA-1', 'sha-384']) {
    for (const curve of ['P-256', 'P-521']) {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: curve }, true, ['sign', 'verify']);
      const signature = await crypto.subtle.sign({ name: 'ECDSA', hash }, pair.privateKey, msg());
      out.push(\`\${(pair.publicKey.algorithm as EcKeyAlgorithm).namedCurve}:\${await crypto.subtle.verify({ name: 'ECDSA', hash: { name: hash } }, pair.publicKey, signature, msg())}\`);
    }
  }
  const gcm = { name: 'AES-GCM', length: 256 };
  const key = await crypto.subtle.generateKey(gcm, false, ['encrypt']);
  out.push(String((key.algorithm as AesKeyAlgorithm).length));
  return out.join(',');
}
`);
});

// The other direction: randomized signatures and ciphertexts the compiled program makes (with
// keys it generates) verify and decrypt in Node.js.
test('ECDSA and RSA-PSS signatures and RSA-OAEP ciphertexts made by the compiled program verify and decrypt in Node.js', async t => {
  const space = workspace(t);
  space.write('entry.ts', `
function hex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

export async function made(): Promise<string> {
  const subtle = crypto.subtle;
  const message = new TextEncoder().encode('signed by Rust, checked by Node.js');
  const out: string[] = [];
  for (const namedCurve of ['P-256', 'P-384', 'P-521']) {
    const ec = await subtle.generateKey({ name: 'ECDSA', namedCurve }, true, ['sign', 'verify']);
    out.push(hex(new Uint8Array(await subtle.exportKey('spki', ec.publicKey))));
    out.push(hex(new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-384' }, ec.privateKey, message))));
  }
  const pss = await subtle.generateKey({ name: 'RSA-PSS', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  out.push(hex(new Uint8Array(await subtle.exportKey('spki', pss.publicKey))));
  out.push(hex(new Uint8Array(await subtle.sign({ name: 'RSA-PSS', saltLength: 32 }, pss.privateKey, message))));
  const oaep = await subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
  out.push(hex(new Uint8Array(await subtle.exportKey('pkcs8', oaep.privateKey))));
  out.push(hex(new Uint8Array(await subtle.encrypt({ name: 'RSA-OAEP', label: new Uint8Array([1, 2, 3]) }, oaep.publicKey, message))));
  return out.join(' ');
}
`);
  success(space.compile());
  const output = success(runRust(space.read('generated.rs'), dependencies(space), ['made'], space.root));
  const parts = output.trim().replace(/^made: /u, '').split(' ').map(text => Buffer.from(text, 'hex'));
  const message = new TextEncoder().encode('signed by Rust, checked by Node.js');
  const subtle = globalThis.crypto.subtle;
  for (const [index, namedCurve] of ['P-256', 'P-384', 'P-521'].entries()) {
    const key = await subtle.importKey('spki', parts[index * 2], { name: 'ECDSA', namedCurve }, false, ['verify']);
    assert.equal(await subtle.verify({ name: 'ECDSA', hash: 'SHA-384' }, key, parts[index * 2 + 1], message), true, namedCurve);
  }
  const pss = await subtle.importKey('spki', parts[6], { name: 'RSA-PSS', hash: 'SHA-256' }, false, ['verify']);
  assert.equal(await subtle.verify({ name: 'RSA-PSS', saltLength: 32 }, pss, parts[7], message), true, 'RSA-PSS');
  const oaep = await subtle.importKey('pkcs8', parts[8], { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);
  const opened = await subtle.decrypt({ name: 'RSA-OAEP', label: new Uint8Array([1, 2, 3]) }, oaep, parts[9]);
  assert.equal(new TextDecoder().decode(opened), 'signed by Rust, checked by Node.js');
});
