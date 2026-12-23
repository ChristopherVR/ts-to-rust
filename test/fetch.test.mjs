// fetch, Response and Headers compiled natively (ureq on a host thread) match Node.js's undici
// against a local server (test/support/http-fixture.mjs). Their wasm32 build, which calls the
// host's own fetch, is tested in test/wasm.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { httpFixture as fixture, matchesNode, workspace } from './support/host.mjs';

const program = (base, body) => `const BASE = ${JSON.stringify(base)};\n${body}`;

test('Response clones isolate headers and stream state and preserve immutable responses', async t => {
  const base = await fixture(t);
  await matchesNode(t, program(base, `
let cancelled = false;
function cloneStatus(response: Response): string {
  try { return response.clone().type; } catch (e) { return String(e); }
}
function guarded(h: Headers): string {
  let result = '';
  try { h.set('x-test', 'yes'); } catch (e) { result += String(e); }
  try { h.append('x-test', 'no'); } catch (e) { result += String(e); }
  try { h.delete('x-test'); } catch (e) { result += String(e); }
  return result + h.has('x-test');
}
export async function clones(): Promise<string> {
  const r = new Response('café', {status: 201, statusText: 'Created', headers: { 'X-A': 'a' }});
  const previous = r.body;
  const copy = r.clone();
  copy.headers.set('x-a', 'b');
  const facts = [r.type, copy.type, String(copy.status), copy.statusText, String(r === copy),
    String(r.body === previous), String(previous?.locked), String(r.body?.locked),
    String(r.headers.get('x-a')), String(copy.headers.get('x-a')), String(r.bodyUsed)];
  const third = copy.clone();
  const original = await r.text();
  facts.push(original, String(r.bodyUsed), String(r.body?.locked), cloneStatus(r), String(copy.bodyUsed));
  cancelled = false;
  const pending = third.body!.cancel().then(() => { cancelled = true; });
  await Promise.resolve();
  facts.push(String(cancelled), String(third.bodyUsed), cloneStatus(third), await copy.text());
  await pending;
  facts.push(String(cancelled));
  return facts.join('|');
}
export async function readers(): Promise<string> {
  const r = new Response('hello');
  const reader = r.body!.getReader();
  const facts = [cloneStatus(r), String(r.bodyUsed)];
  reader.releaseLock();
  const copy = r.clone();
  const again = r.body!.getReader();
  await again.read();
  await again.read();
  again.releaseLock();
  facts.push(String(r.bodyUsed), String(r.body?.locked), cloneStatus(r));
  try { await r.text(); } catch (e) { facts.push(String(e)); }
  const last = copy.body!.getReader();
  await last.cancel();
  facts.push(String(copy.body?.locked), String(copy.bodyUsed));
  last.releaseLock();
  facts.push(String(copy.body?.locked), cloneStatus(copy));
  return facts.join('|');
}
export async function empty(): Promise<string> {
  const error = Response.error();
  const other = error.clone();
  const headers = new Headers(other.headers);
  headers.append('x-own', 'yes');
  const none = new Response(null, {status: 204});
  return [error.type, other.type, String(other.status), String(other.ok), String(other.body === null),
    guarded(error.headers), guarded(other.headers), String(error.headers.has('x-own')), String(headers.has('x-own')),
    await error.text(), await error.text(), String(error.bodyUsed), await none.text(), cloneStatus(none),
    String(none.bodyUsed), String(none.clone().body === null)].join('|');
}
export async function network(): Promise<string> {
  const original = await fetch(BASE + '/redirect');
  const copy = original.clone();
  const head = await fetch(BASE + '/text', { method: 'HEAD' });
  return [copy.type, String(copy.redirected), String(copy.url === original.url), String(copy.status),
    guarded(copy.headers), String((await copy.text()) === (await original.text())),
    String(head.body === null), await head.text(), String(head.bodyUsed)].join('|');
}
`));
});

test('Response.redirect and response status conversions match Node', async t => {
  await matchesNode(t, `
export function redirects(): string {
  const url = new URL('https://EXAMPLE.org:443/a b?q=1#part');
  const first = Response.redirect(url);
  const facts = [first.type, String(first.status), String(first.headers.get('location')),
    first.url, String(first.redirected), String(first.body === null)];
  try { first.headers.delete('location'); } catch (e) { facts.push(String(e)); }
  for (const code of [301, 302, 303, 307, 308, 301.9, 65536 + 307, 300, 304, -1, NaN]) {
    try { facts.push(String(Response.redirect('https://example.org', code).status)); }
    catch (e) { facts.push(String(e)); }
  }
  try { facts.push(String(Response.redirect('relative', 400).status)); }
  catch (e) { facts.push(String(e)); }
  return facts.join('|');
}
export function statusLine(): string {
  const out: string[] = [];
  for (const code of [199, 200.9, 65536 + 201, 599, 600, Infinity]) {
    try { out.push(String(new Response(null, {status: code}).status)); }
    catch (e) { out.push(String(e)); }
  }
  for (const text of ['OK', 'a\\tb', 'café', 'bad\\r', 'a\\u007f', 'a\\u0100']) {
    try { out.push(new Response(null, {statusText: text}).statusText); }
    catch (e) { out.push(String(e)); }
  }
  return out.join('|');
}
`);
});

test('Response.json serializes once with the specified headers, status and evaluation order', async t => {
  await matchesNode(t, `
let trace = '';
function mark(value: string): string { trace += value; return value; }
function statusCode(): number { trace += 's'; return 201; }
function makeBlob(): Blob { trace += 'b'; return new Blob(['x'], {type: 'text/html'}); }
export async function data(): Promise<string> {
  const r = Response.json({z: mark('d'), a: [1, NaN, Infinity, -0], nested: {ok: true}}, {
    headers: {'x-trace': mark('h')}, statusText: mark('t'), status: statusCode()
  });
  const copy = r.clone();
  const body = await r.text();
  const parsed = await copy.json() as {z: string};
  return [trace, r.type, String(r.status), r.statusText, String(r.headers.get('content-type')),
    String(r.headers.get('x-trace')), body, parsed.z, String(r.bodyUsed)].join('|');
}
export async function custom(): Promise<string> {
  const headers = new Headers({'Content-Type': 'application/problem+json'});
  const statusText = 'Conflict';
  const status = 409;
  const r = globalThis.Response.json(JSON.parse('{"msg":"café","n":3}'), {headers, statusText, status});
  headers.set('content-type', 'text/plain');
  return String(r.status) + r.statusText + r.headers.get('Content-Type') + '|' + await r.text();
}
export async function primitives(): Promise<string> {
  return [await Response.json(null).text(), await Response.json(false).text(),
    await Response.json('café\\ud800').text(), await Response.json(NaN).text(),
    await Response.json({}).text(), await Response.json([1, 2]).text(),
    await Response.json([]).text(), await Response.json({value: null, absent: undefined}).text(),
    await Response.json([null, true, 'x', undefined]).text()].join('|');
}
async function optional(n: number | undefined): Promise<string> {
  try { return await Response.json(n).text(); } catch (e) { return String(e); }
}
export async function errors(): Promise<string> {
  const result: string[] = [];
  try { result.push(await Response.json(undefined).text()); } catch (e) { result.push(String(e)); }
  try { result.push(await Response.json(Symbol('test')).text()); } catch (e) { result.push(String(e)); }
  try { result.push(await Response.json(3n).text()); } catch (e) { result.push(String(e)); }
  try { result.push(await Response.json('body', {status: 204}).text()); } catch (e) { result.push(String(e)); }
  return result.join('|') + '|' + await optional(1) + '|' + await optional(undefined);
}
export async function constructed(): Promise<string> {
  trace = '';
  const r = new Response(makeBlob(), {statusText: mark('t'), headers: {x: mark('h')}, status: statusCode()});
  return trace + '|' + r.headers.get('content-type') + '|' + await r.text();
}
`);
});

test('Response.json rejects unsupported serialization and init shapes at conversion', t => {
  const { write, compile } = workspace(t);
  for (const [body, expected] of [
    ['const options = {status: 202}; return Response.json(1, options).status;', /ResponseInit must be an object literal/u],
  ]) {
    write('entry.ts', 'class Item { id = 1; }\nexport function run(): number { ' + body + ' }');
    const result = compile();
    assert.notEqual(result.status, 0, body);
    assert.match(result.stderr, expected);
  }
});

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
export async function requestBodiesAndHeaders(): Promise<string> {
  const req = new Request(BASE + '/echo', {
    method: 'POST',
    body: '{"ok":true}',
    headers: [['x-b', '2'], ['x-a', '1'], ['x-b', '3'], ['content-type', 'application/json']],
  });
  const clone1 = req.clone();
  const clone2 = req.clone();
  const clone3 = req.clone();
  const clone4 = req.clone();
  const before = String(req.bodyUsed);
  const asText = await req.text();
  const after = String(req.bodyUsed);
  let cloneErr = '';
  try {
    req.clone();
  } catch (error) {
    cloneErr = String(error);
  }
  let readErr = '';
  try {
    await req.text();
  } catch (error) {
    readErr = String(error);
  }
  const asBytes = (await clone1.bytes()).join(',');
  const asBuf = new Uint8Array(await clone2.arrayBuffer()).byteLength;
  const asJson = JSON.stringify(await clone3.json());
  const asBlob = await clone4.blob();
  const empty = new Request(BASE + '/echo');
  const emptyRes = (await empty.text()) + ':' + String(empty.bodyUsed) + ':' + (await empty.text());
  const entriesOut: string[] = [];
  for (const [k, v] of req.headers) entriesOut.push(k + '=' + v);
  const entries2: string[] = [];
  for (const [k, v] of req.headers.entries()) entries2.push(k + ':' + v);
  const eachOut: string[] = [];
  req.headers.forEach((v, k, parent) => { eachOut.push(k + '>' + v + '(' + String(parent.has(k)) + ')'); });
  return [before, asText, after, cloneErr, readErr, asBytes, String(asBuf), asJson, asBlob.type + '/' + asBlob.size,
    emptyRes, entriesOut.join(';'), entries2.join(';'), eachOut.join(';')].join('|');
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

// response.body in a program that constructs streams is a byte stream of the streams runtime,
// made as undici makes it. Chunk boundaries follow the network in Node.js, so these check the
// bytes, not the chunks (but for bodies small enough to arrive in one).
test('response.body beside constructed streams reads, locks, clones and cancels as undici does', async t => {
  const base = await fixture(t);
  await matchesNode(t, program(base, `
export async function basic(): Promise<string> {
  const out: string[] = [];
  const response = await fetch(BASE + '/bytes');
  const body = response.body!;
  out.push(String(body === response.body), String(body.locked), String(response.bodyUsed));
  const reader = body.getReader();
  out.push(String(body.locked), String(response.bodyUsed));
  const first = reader.read();
  out.push(String(response.bodyUsed));
  const r1 = await first;
  out.push(String(r1.done), String(r1.value?.join(',')));
  const last = await reader.read();
  out.push(String(last.done), String(last.value === undefined));
  try { await response.text(); } catch (e) { out.push(String(e)); }
  try { response.clone(); } catch (e) { out.push(String(e)); }
  const made = new ReadableStream<number>({ start(c) { c.enqueue(1); c.close(); } });
  out.push(String(made.locked));
  return out.join(' | ');
}
async function collect(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<number[]> {
  const reader = stream.getReader();
  const sizes: number[] = [];
  let total = 0;
  let sum = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    total += result.value.byteLength;
    for (const byte of result.value) sum += byte;
  }
  sizes.push(total, sum);
  return sizes;
}
export async function piped(): Promise<string> {
  const response = await fetch(BASE + '/gzip-file');
  const text = response.body!.pipeThrough(new DecompressionStream('gzip'));
  const reader = text.getReader();
  let out = '';
  const decoder = new TextDecoder();
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    out += decoder.decode(result.value, { stream: true });
  }
  return out.length + ' ' + out.slice(0, 18) + ' ' + String(response.bodyUsed) + ' ' + String(response.body!.locked);
}
export async function sink(): Promise<string> {
  const response = await fetch(BASE + '/large');
  let total = 0;
  let writes = 0;
  const log: string[] = [];
  await response.body!.pipeTo(new WritableStream<Uint8Array<ArrayBuffer>>({
    write(chunk) { total += chunk.byteLength; writes++; },
    close() { log.push('close'); },
  }));
  log.push(String(total), String(writes > 0), String(response.bodyUsed));
  return log.join(' ');
}
export async function large(): Promise<string> {
  const response = await fetch(BASE + '/large');
  return (await collect(response.body!)).join(' ');
}
export async function released(): Promise<string> {
  const response = await fetch(BASE + '/text');
  const reader = response.body!.getReader();
  const before = String(response.body!.locked);
  reader.releaseLock();
  const text = await response.text();
  let again = '';
  try { response.body!.getReader(); } catch (e) { again = String(e); }
  return before + ' ' + String(response.body!.locked) + ' ' + text + ' ' + String(response.bodyUsed) + ' ' + again;
}
export async function textFirst(): Promise<string> {
  const response = await fetch(BASE + '/text');
  const text = await response.text();
  const body = response.body!;
  let error = '';
  try { await body.cancel(); } catch (e) { error = String(e); }
  return text + ' ' + String(body.locked) + ' ' + String(response.bodyUsed) + ' ' + error;
}
export async function cloned(): Promise<string> {
  const response = await fetch(BASE + '/text');
  const before = response.body!;
  const copy = response.clone();
  const out = [String(before.locked), String(response.body === before), String(response.body!.locked)];
  out.push(await response.text(), await copy.text(), String(response.bodyUsed), String(copy.bodyUsed));
  let error = '';
  try { await before.cancel(); } catch (e) { error = String(e); }
  out.push(error);
  return out.join(' | ');
}
export async function cancelled(): Promise<string> {
  const response = await fetch(BASE + '/text');
  const body = response.body!;
  const log: string[] = [];
  const done = body.cancel('stop').then(() => log.push('cancelled'));
  log.push(String(response.bodyUsed));
  await done;
  let error = '';
  try { await response.text(); } catch (e) { error = String(e); }
  const reader = body.getReader();
  const result = await reader.read();
  log.push(error, String(result.done));
  return log.join(' ');
}
export async function order(): Promise<string> {
  const response = await fetch(BASE + '/bytes');
  const reader = response.body!.getReader();
  const log: string[] = [];
  reader.closed.then(() => log.push('closed'));
  const first = reader.read().then(result => { log.push('first ' + String(result.done)); });
  const second = reader.read().then(result => { log.push('second ' + String(result.done)); });
  const third = reader.read().then(result => { log.push('third ' + String(result.done)); });
  await Promise.all([first, second, third]);
  await reader.closed;
  return log.join(', ');
}
export async function iterated(): Promise<string> {
  const response = await fetch(BASE + '/bytes');
  let count = 0;
  for await (const chunk of response.body!) count += chunk.byteLength;
  return String(count) + ' ' + String(response.bodyUsed);
}
export async function made(): Promise<string> {
  const response = new Response('made here');
  const stream = response.body!.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, number>({
    transform(chunk, controller) { controller.enqueue(chunk.byteLength); },
  }));
  const reader = stream.getReader();
  const sizes: number[] = [];
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    sizes.push(result.value);
  }
  return sizes.join(',') + ' ' + String(Response.error().body === null);
}
`));
});

// Node.js tees response.body as any byte stream (readableByteStreamTee): each branch gets its own
// copy of the chunks, and the body is cancelled once both branches are. Only totals are compared:
// chunk boundaries follow the network.
test('response.body.tee() gives both branches the body as Node.js does', async t => {
  const base = await fixture(t);
  await matchesNode(t, program(base, `
async function totals(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<string> {
  const reader = stream.getReader();
  let total = 0;
  let sum = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    total += result.value.byteLength;
    for (const byte of result.value) sum += byte;
  }
  return String(total) + '/' + String(sum);
}
async function byobTotals(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<string> {
  const reader = stream.getReader({ mode: 'byob' });
  let total = 0;
  let sum = 0;
  let buffer = new ArrayBuffer(4096);
  for (;;) {
    const result = await reader.read(new Uint8Array(buffer));
    if (result.done) break;
    const view = result.value;
    total += view.byteLength;
    for (let i = 0; i < view.length; i++) sum += view[i]!;
    buffer = view.buffer;
  }
  return String(total) + '/' + String(sum);
}
export async function teeBoth(): Promise<string> {
  const out: string[] = [];
  const response = await fetch(BASE + '/large');
  const body = response.body!;
  const [a, b] = body.tee();
  out.push(String(body.locked), String(response.bodyUsed), String(a.locked));
  const both = await Promise.all([totals(a), totals(b)]);
  out.push(both[0]!, both[1]!, String(response.bodyUsed));
  try { await response.text(); } catch (e) { out.push(String(e)); }
  return out.join(' | ');
}
export async function teeByobBranch(): Promise<string> {
  const response = await fetch(BASE + '/large');
  const [a, b] = response.body!.tee();
  const both = await Promise.all([byobTotals(a), totals(b)]);
  return both.join(' ');
}
export async function teeSmall(): Promise<string> {
  const response = await fetch(BASE + '/bytes');
  const [a, b] = response.body!.tee();
  const ra = a.getReader();
  const x = await ra.read();
  let shown = 'done';
  if (!x.done) {
    shown = x.value.join(',');
    x.value[0] = 9;
  }
  const rb = b.getReader();
  const y = await rb.read();
  if (!y.done) shown += ' ' + y.value.join(',');
  return shown + ' ' + String((await ra.read()).done) + ' ' + String((await rb.read()).done);
}
export async function teeCancel(): Promise<string> {
  const out: string[] = [];
  const response = await fetch(BASE + '/large');
  const [a, b] = response.body!.tee();
  const cancelled = a.cancel('first');
  out.push(await totals(b));
  await cancelled;
  out.push('one cancelled', String(response.bodyUsed));
  const again = await fetch(BASE + '/large');
  const [c, d] = again.body!.tee();
  await Promise.all([c.cancel('x'), d.cancel('y')]);
  out.push('both cancelled', String(again.bodyUsed));
  return out.join(' | ');
}
export async function teeBeside(): Promise<string> {
  const made = new ReadableStream({ type: 'bytes', start(c: ReadableByteStreamController) { c.enqueue(new Uint8Array([5, 6])); c.close(); } });
  const [m1, m2] = made.tee();
  return (await totals(m1)) + ' ' + (await totals(m2));
}
`));
});

test('response.body read in a module apart from the streams it is piped into', async t => {
  const base = await fixture(t);
  await matchesNode(t, program(base, `import { lengths } from './lengths';
export async function sizes(): Promise<string> {
  const response = await fetch(BASE + '/large');
  const total = await lengths(response.body!);
  return String(total) + ' ' + String(response.bodyUsed) + ' ' + String((await fetch(BASE + '/text')).bodyUsed);
}
`), undefined, {
    'lengths.ts': `export async function lengths(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<number> {
  let total = 0;
  await stream.pipeTo(new WritableStream<Uint8Array<ArrayBuffer>>({ write(chunk) { total += chunk.byteLength; } }));
  return total;
}
`,
  });
});

test('a synchronous export starts a fetch that a later export reads', async t => {
  const base = await fixture(t);
  await matchesNode(t, program(base, `
const lines: string[] = [];
let work: Promise<void> | undefined;
async function load(path: string): Promise<string> {
  const response = await fetch(BASE + path);
  if (!response.ok) throw new Error(path + ' ' + response.status);
  return response.text();
}
export function start(): string {
  work = Promise.all([load('/text'), load('/missing').catch((error: Error) => error.message)])
    .then(texts => { lines.push(...texts); });
  return 'started ' + lines.length;
}
export async function result(): Promise<string> {
  await work;
  return lines.join('|');
}
`));
});
