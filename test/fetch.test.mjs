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
export async function phrase(): Promise<string> {
  const response = await fetch(BASE + '/phrase');
  return [String(response.status), '[' + response.statusText + ']', '[' + String(response.headers.get('x-a')) + ']',
    '[' + String(response.headers.get('x-b')) + ']', await response.text()].join(' ');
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
interface Summary { name: string; count: number; items: number[]; nested: { ok: boolean; none: null } }
export async function typedJson(): Promise<string> {
  const data = await (await fetch(BASE + '/json')).json() as Summary;
  return data.name + ' ' + String(data.count) + ' ' + data.items.join('|') + ' ' + String(data.nested.ok)
    + ' ' + String(data.nested.none);
}
export async function dynamicJson(): Promise<string> {
  const data = await (await fetch(BASE + '/json')).json();
  return JSON.stringify(data) + ' ' + typeof data.name + ' ' + String(data.items.length);
}
export async function brokenJson(): Promise<string> {
  try {
    await (await fetch(BASE + '/broken-json')).json();
    return 'parsed';
  } catch (error) {
    return (error as Error).name;
  }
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

test('fetch as a value, Request, Response and RequestInit members match Node', async t => {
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
async function load(fetcher: typeof fetch, url: string): Promise<string> {
  const response = await fetcher(url, { method: 'GET', redirect: 'follow', credentials: 'omit', referrerPolicy: 'no-referrer' });
  return String(response.status) + ' ' + await response.text();
}
interface Options { fetch?: typeof fetch; signal?: AbortSignal }
export async function asValue(): Promise<string> {
  return await load(globalThis.fetch.bind(globalThis), BASE + '/missing') + ' | ' + await load(fetch, BASE + '/missing');
}
export async function fromOptions(): Promise<string> {
  const options: Options = {};
  const doFetch = options.fetch ?? globalThis.fetch;
  return String((await doFetch(BASE + '/missing')).status) + ' ' + typeof globalThis.fetch;
}
export async function spreadSignal(): Promise<string> {
  const options: Options = { signal: new AbortController().signal };
  const signal = options.signal;
  const plain: Options = {};
  const first = await fetch(BASE + '/text', { redirect: 'error', ...(signal ? { signal } : {}) });
  const second = await fetch(BASE + '/text', { ...(plain.signal ? { signal: plain.signal } : {}) });
  return String(first.status) + ' ' + String(second.status);
}
export async function redirectModes(): Promise<string> {
  const manual = await fetch(BASE + '/redirect', { redirect: 'manual' });
  return await failure(() => fetch(BASE + '/redirect', { redirect: 'error' })) + ' | ' + String(manual.status) + ' '
    + String(manual.redirected) + ' ' + String(manual.headers.get('location'));
}
export async function requests(): Promise<string> {
  const request = new Request(BASE + '/echo', { method: 'post', body: 'r', headers: { 'x-custom': 'req' } });
  const facts = request.method + ' ' + String(request.url === BASE + '/echo') + ' ' + String(request.headers.get('x-custom'));
  const sent = await (await fetch(request)).text();
  const plain = new Request(new URL('/echo', BASE));
  const overridden = await (await fetch(plain, { method: 'PUT', body: new Uint8Array([7]) })).text();
  let invalid = '';
  try {
    invalid = new Request('not a url').url;
  } catch (error) {
    invalid = String(error);
  }
  return facts + ' | ' + sent + ' | ' + overridden + ' | ' + invalid;
}
export async function responses(): Promise<string> {
  const made = new Response('h\\u00e9', { status: 201, statusText: 'Made', headers: { 'x-a': 'b' } });
  const facts = [String(made.status), made.statusText, String(made.ok), String(made.headers.get('x-a')),
    String(made.headers.get('content-type')), String(made.body === null)].join(' ');
  const empty = new Response(null, { status: 204 });
  let invalid = '';
  try {
    invalid = String(new Response('x', { status: 99 }).status);
  } catch (error) {
    invalid = String(error);
  }
  return facts + ' ' + await made.text() + ' | ' + String(empty.body === null) + ' ' + JSON.stringify(await empty.text())
    + ' | ' + invalid;
}
export async function blobs(): Promise<string> {
  const blob = await (await fetch(BASE + '/text')).blob();
  const bytes = await (await fetch(BASE + '/bytes')).blob();
  return blob.type + ' ' + String(blob.size) + ' ' + bytes.type + ' ' + String(bytes.size);
}
async function readLimited(response: Response, limit: number): Promise<Uint8Array | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  let bytes = new Uint8Array(0);
  let size = 0;
  for (let chunks = 0; chunks < 100; chunks++) {
    const { done, value } = await reader.read();
    if (done) return bytes.slice(0, size);
    const next = size + value.byteLength;
    if (next > limit) return undefined;
    if (next > bytes.byteLength) {
      const grown = new Uint8Array(Math.max(next, 16, bytes.byteLength * 2));
      grown.set(bytes);
      bytes = grown;
    }
    bytes.set(value, size);
    size = next;
  }
  return undefined;
}
export async function streams(): Promise<string> {
  const whole = await readLimited(await fetch(BASE + '/bytes'), 100);
  const tooBig = await readLimited(await fetch(BASE + '/gzip'), 10);
  const response = await fetch(BASE + '/text');
  const reader = response.body?.getReader();
  const locked = String(response.body?.locked) + ' ' + String(response.bodyUsed);
  let unusable = '';
  try {
    await response.text();
  } catch (error) {
    unusable = String(error);
  }
  await reader?.cancel();
  const cancelled = await fetch(BASE + '/text');
  await cancelled.body?.cancel();
  return String(whole?.join(',')) + ' ' + String(tooBig === undefined) + ' ' + locked + ' ' + unusable + ' ' + String(cancelled.bodyUsed);
}
`));
});
