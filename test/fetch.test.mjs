// fetch, Response and Headers compiled natively (ureq on a host thread) match Node.js's undici
// against a local server (test/support/http-fixture.mjs). Their wasm32 build, which calls the
// host's own fetch, is tested in test/wasm.test.mjs.
import { test } from 'node:test';
import { httpFixture as fixture, matchesNode } from './support/host.mjs';

const program = (base, body) => `const BASE = ${JSON.stringify(base)};\n${body}`;

test('fetch reads responses like Node', async t => {
  const base = await fixture(t);
  await matchesNode(t, program(base, `
export async function text(): Promise<string> {
  const response = await fetch(BASE + '/text');
  const facts = [String(response.status), String(response.ok), response.statusText, String(response.url === BASE + '/text'),
    String(response.redirected), String(response.headers.get('x-a')), String(response.headers.get('X-B')),
    String(response.headers.get('x-missing')), String(response.headers.has('Content-Type')),
    response.headers.getSetCookie().join('|'), String(response.headers.get('set-cookie')), String(response.bodyUsed)];
  const body = await response.text();
  return facts.join(' ') + ' [' + body + '] ' + String(response.bodyUsed);
}
export async function redirected(): Promise<string> {
  const response = await fetch(new URL('/redirect', BASE));
  return String(response.status) + ' ' + String(response.redirected) + ' ' + String(response.url === BASE + '/text');
}
export async function missing(): Promise<string> {
  const response = await fetch(BASE + '/missing');
  return String(response.status) + ' ' + String(response.ok) + ' ' + response.statusText + ' ' + await response.text();
}
export async function bytes(): Promise<string> {
  const response = await fetch(BASE + '/bytes');
  const data = new Uint8Array(await response.arrayBuffer());
  return Array.from(data).join(',');
}
export async function compressed(): Promise<string> {
  const response = await fetch(BASE + '/gzip');
  const body = await response.text();
  return String(body.length) + ' ' + body.slice(0, 22);
}
export async function readTwice(): Promise<string> {
  const response = await fetch(BASE + '/missing');
  await response.text();
  try {
    await response.text();
    return 'read twice';
  } catch (error) {
    return String(error);
  }
}
`));
});

test('fetch sends methods, headers and bodies like Node', async t => {
  const base = await fixture(t);
  await matchesNode(t, program(base, `
export async function plain(): Promise<string> {
  return await (await fetch(BASE + '/echo')).text();
}
export async function text(): Promise<string> {
  return await (await fetch(BASE + '/echo', { method: 'post', headers: { 'X-Custom': 'one' }, body: 'h\\u00e9llo' })).text();
}
export async function bytes(): Promise<string> {
  return await (await fetch(BASE + '/echo', { method: 'PUT', body: new Uint8Array([1, 2, 255]) })).text();
}
export async function form(): Promise<string> {
  return await (await fetch(BASE + '/echo', { method: 'POST', body: new URLSearchParams('a=1&b=x y') })).text();
}
export async function blob(): Promise<string> {
  return await (await fetch(BASE + '/echo', { method: 'POST', body: new Blob(['a,b'], { type: 'text/csv' }) })).text();
}
export async function untypedBlob(): Promise<string> {
  return await (await fetch(BASE + '/echo', { method: 'POST', body: new Blob(['raw']) })).text();
}
export async function headerObject(): Promise<string> {
  const headers = new Headers();
  headers.append('x-custom', 'a');
  headers.append('X-Custom', 'b');
  headers.set('Accept', 'text/plain');
  headers.set('content-type', 'application/json');
  return await (await fetch(BASE + '/echo', { method: 'PATCH', headers, body: '{}' })).text();
}
export async function headerPairs(): Promise<string> {
  return await (await fetch(BASE + '/echo', { headers: [['x-custom', 'p'], ['accept', 'a/b']] })).text();
}
export async function deleted(): Promise<string> {
  const headers = new Headers({ 'x-custom': 'gone', accept: 'kept' });
  headers.delete('X-CUSTOM');
  return String(headers.has('x-custom')) + ' ' + String(headers.get('ACCEPT')) + ' '
    + await (await fetch(BASE + '/echo', { headers })).text();
}
`));
});

test('fetch fails like Node', async t => {
  const base = await fixture(t);
  await matchesNode(t, program(base, `
async function failure(run: () => Promise<Response>): Promise<string> {
  try {
    const response = await run();
    return 'status ' + String(response.status);
  } catch (error) {
    return String(error);
  }
}
export async function refused(): Promise<string> {
  return await failure(() => fetch('http://127.0.0.1:9/'));
}
export async function badUrl(): Promise<string> {
  return await failure(() => fetch('not a url'));
}
export async function bodyOnGet(): Promise<string> {
  return await failure(() => fetch(BASE + '/echo', { body: 'x' }));
}
export async function badMethod(): Promise<string> {
  return await failure(() => fetch(BASE + '/echo', { method: 'bad method' }));
}
export async function forbiddenMethod(): Promise<string> {
  return await failure(() => fetch(BASE + '/echo', { method: 'connect' }));
}
export async function badHeader(): Promise<string> {
  try {
    const headers = new Headers({ 'bad name': 'x' });
    return 'accepted ' + String(headers.has('bad name'));
  } catch (error) {
    return String(error);
  }
}
export async function abortedBefore(): Promise<string> {
  const controller = new AbortController();
  controller.abort();
  return await failure(() => fetch(BASE + '/slow', { signal: controller.signal }));
}
export async function abortedDuring(): Promise<string> {
  const controller = new AbortController();
  const pending = fetch(BASE + '/slow', { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  return await failure(() => pending);
}
`));
});
