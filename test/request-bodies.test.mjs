// Bodies of requests and responses the program makes: undici's body streams (extractBody), as
// the streams runtime's fetch part makes them (src/streams-runtime.ts, after @fetch-bodies).
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

const REQUESTS = `const log: string[] = [];
function ticker(n: number): void { let p: Promise<void> = Promise.resolve(); for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.push('t' + String(k)); }); } }
function show(bytes: Uint8Array | undefined): string { return bytes === undefined ? 'undefined' : '[' + Array.from(bytes).join(' ') + ']'; }
function settle(): Promise<void> { return new Promise<void>((resolve) => setTimeout(resolve, 0)); }

async function readAll(label: string, stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<void> {
  const reader = stream.getReader();
  reader.closed.then(() => { log.push(label + ' closed'); });
  for (;;) {
    const result = await reader.read();
    log.push(label + ' ' + String(result.done) + ' ' + show(result.value));
    if (result.done) break;
  }
}

export async function requestReads(): Promise<string> {
  log.length = 0;
  const text = new Request('http://example.com/', { method: 'POST', body: 'h\\u00e9' });
  const bytes = new Request('http://example.com/', { method: 'PUT', body: new Uint8Array([1, 2, 3]) });
  const params = new Request('http://example.com/', { method: 'POST', body: new URLSearchParams('a=1&b=2') });
  const empty = new Request('http://example.com/', { method: 'POST', body: '' });
  const none = new Request('http://example.com/');
  log.push(String(none.body === null), String(text.body === text.body), String(text.bodyUsed), String(text.body!.locked));
  ticker(10);
  const done = Promise.all([readAll('text', text.body!), readAll('bytes', bytes.body!), readAll('params', params.body!), readAll('empty', empty.body!)]);
  log.push(String(text.bodyUsed), String(text.body!.locked));
  await done;
  log.push(String(text.bodyUsed), String(empty.bodyUsed), String(none.bodyUsed));
  await settle();
  return log.join(',');
}

export async function requestMethods(): Promise<string> {
  log.length = 0;
  ticker(16);
  const a = new Request('http://example.com/', { method: 'POST', body: 'abc' });
  const b = new Request('http://example.com/', { method: 'POST', body: '{"x":[1,2]}' });
  const c = new Request('http://example.com/', { method: 'POST', body: new Uint8Array([104, 105]) });
  const d = new Request('http://example.com/', { method: 'POST', body: 'xyz', headers: { 'content-type': 'Text/Plain; Charset=UTF-8' } });
  const e = new Request('http://example.com/', { method: 'POST', body: new Uint8Array([7, 8, 9]) });
  const none = new Request('http://example.com/');
  a.text().then((s) => { log.push('text ' + s); });
  b.json().then((v: unknown) => { log.push('json ' + JSON.stringify(v)); });
  c.arrayBuffer().then((buffer) => { log.push('arrayBuffer ' + String(buffer.byteLength)); });
  d.blob().then((blob) => { log.push('blob ' + blob.type + ' ' + String(blob.size)); });
  e.bytes().then((v) => { log.push('bytes ' + show(v)); });
  none.text().then((s) => { log.push('none [' + s + ']'); });
  a.text().then(() => { log.push('again'); }, (error: unknown) => { log.push('again ' + String(error)); });
  log.push(String(a.bodyUsed), String(a.body!.locked));
  await settle();
  log.push(String(a.bodyUsed), String(none.bodyUsed));
  return log.join(',');
}

export async function requestClones(): Promise<string> {
  log.length = 0;
  const a = new Request('http://example.com/', { method: 'POST', body: 'clone me' });
  const first = a.body!;
  const b = a.clone();
  log.push(String(first.locked), String(a.body === first), String(a.body!.locked), String(b.body!.locked));
  ticker(16);
  const both = Promise.all([a.text(), b.text()]).then((texts) => { log.push('texts ' + texts.join('|')); });
  await both;
  try { a.clone(); } catch (error) { log.push(String(error)); }
  const c = new Request('http://example.com/', { method: 'POST', body: 'x' });
  const reader = c.body!.getReader();
  try { c.clone(); } catch (error) { log.push(String(error)); }
  reader.releaseLock();
  const d = c.clone();
  log.push(String(c.bodyUsed), String(d.bodyUsed));
  log.push(await d.text(), await c.text());
  await settle();
  return log.join(',');
}

export async function requestStreams(): Promise<string> {
  log.length = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) { controller.enqueue(new Uint8Array([1, 2])); controller.enqueue(new Uint8Array([3])); controller.close(); },
  });
  try { new Request('http://example.com/', { method: 'POST', body: source }); } catch (error) { log.push(String(error)); }
  try { new Request('http://example.com/', { body: source, duplex: 'half' } as RequestInit); } catch (error) { log.push(String(error)); }
  const request = new Request('http://example.com/', { method: 'POST', body: source, duplex: 'half' } as RequestInit);
  log.push(String(request.body === source));
  const locked = new ReadableStream<Uint8Array<ArrayBuffer>>();
  locked.getReader();
  try { new Request('http://example.com/', { method: 'POST', body: locked, duplex: 'half' } as RequestInit); } catch (error) { log.push(String(error)); }
  ticker(12);
  const bytes = await request.bytes();
  log.push(show(bytes), String(request.bodyUsed));
  await settle();
  return log.join(',');
}
`;

test('request bodies read, clone and consume in Node.js job order', async t => {
  await matchesNode(t, REQUESTS);
});

const RESPONSES = `const log: string[] = [];
function ticker(n: number): void { let p: Promise<void> = Promise.resolve(); for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.push('t' + String(k)); }); } }
function show(bytes: Uint8Array | undefined): string { return bytes === undefined ? 'undefined' : '[' + Array.from(bytes).join(' ') + ']'; }
function settle(): Promise<void> { return new Promise<void>((resolve) => setTimeout(resolve, 0)); }

export async function responseReads(): Promise<string> {
  log.length = 0;
  const text = new Response('abc');
  const json = Response.json({ a: 1 });
  const none = new Response(null, { status: 204 });
  log.push(String(none.body === null), String(text.body === text.body), String(json.headers.get('content-type')));
  ticker(10);
  const reader = text.body!.getReader();
  reader.closed.then(() => { log.push('closed'); });
  reader.read().then((r) => { log.push('read ' + String(r.done) + ' ' + show(r.value)); });
  reader.read().then((r) => { log.push('read2 ' + String(r.done)); });
  json.text().then((s) => { log.push('json ' + s); });
  none.text().then((s) => { log.push('none [' + s + ']'); });
  log.push(String(text.bodyUsed), String(json.bodyUsed), String(none.bodyUsed));
  await settle();
  log.push(String(text.bodyUsed), String(json.bodyUsed));
  return log.join(',');
}

export async function responseLater(): Promise<string> {
  log.length = 0;
  const later = new Response('later');
  await Promise.resolve();
  ticker(10);
  const reader = later.body!.getReader();
  reader.read().then((r) => { log.push('read ' + String(r.done) + ' ' + show(r.value)); });
  reader.read().then((r) => { log.push('read2 ' + String(r.done)); });
  const cancelled = new Response('gone');
  cancelled.body!.cancel('why').then(() => { log.push('cancelled'); });
  log.push(String(cancelled.bodyUsed));
  try { await cancelled.text(); } catch (error) { log.push(String(error)); }
  await settle();
  return log.join(',');
}

export async function responseStreams(): Promise<string> {
  log.length = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) { log.push('pull'); controller.enqueue(new Uint8Array([5, 6])); controller.close(); },
  });
  const response = new Response(source, { status: 201, headers: { 'x-a': 'b' } });
  log.push(String(response.body === source), String(response.headers.get('content-type')), String(response.status));
  try { new Response(source); } catch (error) { log.push(String(error)); }
  const other = new ReadableStream<Uint8Array<ArrayBuffer>>();
  try { new Response(other, { status: 204 }); } catch (error) { log.push(String(error)); }
  ticker(14);
  response.arrayBuffer().then((buffer) => { log.push('arrayBuffer ' + show(new Uint8Array(buffer))); });
  log.push(String(response.bodyUsed), String(source.locked));
  await settle();
  return log.join(',');
}

export async function responseClones(): Promise<string> {
  log.length = 0;
  const response = new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/x-thing' } });
  const copy = response.clone();
  ticker(16);
  const [a, b] = [response.body!.getReader(), copy.body!.getReader()];
  a.read().then((r) => { log.push('a ' + show(r.value)); });
  b.read().then((r) => { log.push('b ' + show(r.value)); });
  a.read().then((r) => { log.push('a2 ' + String(r.done)); });
  b.read().then((r) => { log.push('b2 ' + String(r.done)); });
  await settle();
  try { response.clone(); } catch (error) { log.push(String(error)); }
  const blobbed = new Response('blob body', { headers: { 'content-type': 'text/plain; charset=UTF-8' } });
  const twin = blobbed.clone();
  log.push((await blobbed.blob()).type, String((await twin.bytes()).length));
  try { await blobbed.bytes(); } catch (error) { log.push(String(error)); }
  const bad = new Response('{"a":', {});
  try { await bad.json(); } catch (error) { log.push(String((error as Error).name)); }
  await settle();
  return log.join(',');
}

export async function teedBodies(): Promise<string> {
  log.length = 0;
  const request = new Request('http://example.com/', { method: 'POST', body: 'tee' });
  const [left, right] = request.body!.tee();
  log.push(String(request.bodyUsed), String(request.body!.locked));
  ticker(12);
  const l = left.getReader();
  const r = right.getReader();
  l.read().then((x) => { log.push('l ' + show(x.value)); });
  r.read().then((x) => { log.push('r ' + show(x.value)); });
  l.read().then((x) => { log.push('l2 ' + String(x.done)); });
  r.read().then((x) => { log.push('r2 ' + String(x.done)); });
  await settle();
  log.push(String(request.bodyUsed));
  try { await request.text(); } catch (error) { log.push(String(error)); }
  return log.join(',');
}

export async function badStatus(): Promise<string> {
  log.length = 0;
  ticker(6);
  try { new Response('x', { status: 99 }); } catch (error) { log.push(String(error)); }
  const r = new Response('y');
  r.text().then((s) => { log.push('text ' + s); });
  await settle();
  return log.join(',');
}
`;

test('bodies of responses the program makes read, clone and consume in Node.js job order', async t => {
  await matchesNode(t, RESPONSES);
});

// A program that constructs no stream: reading a body as a stream brings the runtime.
test('a body read as a stream in a program that constructs none', async t => {
  await matchesNode(t, `const log: string[] = [];
function ticker(n: number): void { let p: Promise<void> = Promise.resolve(); for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.push('t' + String(k)); }); } }
function settle(): Promise<void> { return new Promise<void>((resolve) => setTimeout(resolve, 0)); }

export async function plain(): Promise<string> {
  log.length = 0;
  const request = new Request('http://example.com/', { method: 'POST', body: 'plain' });
  ticker(8);
  const reader = request.body!.getReader();
  const first = await reader.read();
  log.push('first ' + String(first.done) + ' ' + String(first.value?.length));
  const second = await reader.read();
  log.push('second ' + String(second.done));
  let total = 0;
  for await (const chunk of new Response('for await').body!) total += chunk.length;
  log.push(String(total));
  await settle();
  return log.join(',');
}

`);
});

// undici's close answers a BYOB read waiting on the body (\`byobRequest?.respond(0)\`).
test('BYOB readers of bodies the program makes', async t => {
  await matchesNode(t, `const log: string[] = [];
function ticker(n: number): void { let p: Promise<void> = Promise.resolve(); for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.push('t' + String(k)); }); } }
function settle(): Promise<void> { return new Promise<void>((resolve) => setTimeout(resolve, 0)); }

export async function byob(): Promise<string> {
  log.length = 0;
  const request = new Request('http://example.com/', { method: 'POST', body: 'abcdef' });
  ticker(10);
  const reader = request.body!.getReader({ mode: 'byob' });
  reader.read(new Uint8Array(4)).then((r) => { log.push('a ' + String(r.done) + ' ' + String(r.value === undefined ? -1 : r.value.length)); });
  reader.read(new Uint8Array(4)).then((r) => { log.push('b ' + String(r.done) + ' ' + String(r.value === undefined ? -1 : r.value.length)); });
  reader.read(new Uint8Array(4)).then((r) => { log.push('c ' + String(r.done) + ' ' + String(r.value === undefined ? -1 : r.value.length)); });
  const late = new Response('xy');
  await Promise.resolve();
  const lateReader = late.body!.getReader({ mode: 'byob' });
  lateReader.read(new Uint8Array(8)).then((r) => { log.push('late ' + String(r.done) + ' ' + String(r.value === undefined ? -1 : r.value.length)); });
  lateReader.read(new Uint8Array(8)).then((r) => { log.push('late2 ' + String(r.done) + ' ' + String(r.value === undefined ? -1 : r.value.length)); });
  const empty = new Response('');
  const emptyReader = empty.body!.getReader({ mode: 'byob' });
  emptyReader.read(new Uint8Array(8)).then((r) => { log.push('empty ' + String(r.done) + ' ' + String(r.value === undefined ? -1 : r.value.length)); });
  await settle();
  return log.join(',');
}
`);
});

// fetch(request) runs undici's Request constructor: an unusable body rejects (two jobs later),
// a usable one is piped through an identity TransformStream, locked and disturbed at once.
test('fetch of a request the program made checks and pipes its body as undici does', async t => {
  await matchesNode(t, `const log: string[] = [];
function ticker(n: number): void { let p: Promise<void> = Promise.resolve(); for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.push('t' + String(k)); }); } }
export async function fetched(): Promise<string> {
  const used = new Request('http://127.0.0.1:1/', { method: 'POST', body: 'x' });
  await used.text();
  ticker(6);
  fetch(used).then(() => { log.push('sent'); }, (error: unknown) => { log.push('rejected ' + String(error)); });
  const fresh = new Request('http://127.0.0.1:1/', { method: 'POST', body: 'y' });
  fetch(fresh).then(() => {}, () => {});
  log.push(String(fresh.bodyUsed), String(fresh.body!.locked));
  const replaced = new Request('http://127.0.0.1:1/', { method: 'POST', body: 'z' });
  fetch(replaced, { method: 'PUT', body: 'w' }).then(() => {}, () => {});
  log.push(String(replaced.bodyUsed), String(replaced.body!.locked));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return log.join(',');
}
`);
});

test('bodies the runtime cannot build as undici does fail at conversion', async t => {
  const url = "'http://example.com/'";
  await rejects(t, [
    ['a Blob body', `export function f(): boolean { return new Request(${url}, { method: 'POST', body: new Blob(['x']) }).body === null; }`,
      /a Blob body is unsupported in a program that reads bodies as streams: undici reads it through the Blob's own stream/u],
    ['a FormData body', `export function f(form: FormData): boolean { return new Response(form).body === null; }`,
      /a FormData body is unsupported in a program that reads bodies as streams/u],
    ['a body that may be a stream', `export function f(b: ReadableStream<Uint8Array<ArrayBuffer>> | string): boolean { return new Response(b).body === null; }`,
      /a body that may be a stream or something else is unsupported/u],
    ['a stream of another chunk type', `export function f(s: ReadableStream<Uint8Array>): boolean { return new Response(s).body === null; }`,
      /a stream body must be a stream of Uint8Array<ArrayBuffer>/u],
    ['a stream body beside an init that runs code', `function status(): number { return 201; }\nexport function f(s: ReadableStream<Uint8Array<ArrayBuffer>>): boolean { return new Response(s, { status: status() }).body === null; }`,
      /the init of a Response with a stream body must not run code/u],
    ['a duplex other than the literal', `export function f(s: ReadableStream<Uint8Array<ArrayBuffer>>, d: 'half'): boolean { return new Request(${url}, { method: 'POST', body: s, duplex: d } as RequestInit).body === null; }`,
      /RequestInit\.duplex must be the literal 'half'/u],
    ['fetch of a request beside a request with a stream body', `export async function f(s: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<boolean> { const r = new Request(${url}, { method: 'POST', body: 'x' }); const q = new Request(${url}, { method: 'POST', body: s, duplex: 'half' } as RequestInit); await fetch(r); return q.body === null; }`,
      /fetch\(request\) is unsupported in a program that makes a request with a stream body/u],
    ['a request made from a request', `export function f(): boolean { const r = new Request(${url}, { method: 'POST', body: 'x' }); return new Request(r).body === null; }`,
      /new Request\(request\) is unsupported in a program that reads bodies as streams/u],
    ['a Blob body in an init made apart', `const init: RequestInit = { method: 'POST', body: new Blob(['x']) };\nexport function f(): boolean { return new Request(${url}, init).body === null; }`,
      /a Blob or FormData body in a RequestInit made apart from its request is unsupported/u],
    ['an optional request before body', `export function f(r: Request | undefined): boolean { return r?.body === null; }`,
      /request\?\.body is unsupported in a program that reads bodies as streams; test the request first/u],
  ]);
});
