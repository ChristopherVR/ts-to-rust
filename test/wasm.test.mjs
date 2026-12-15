// Programs compiled to wasm32 behave as Node.js runs them, in Node.js and in a browser: the event
// loop yields to the host while it waits, timers and the clock come from the host, and console
// output goes to the host console (see docs/generated-code.md#webassembly).
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { httpFixture } from './support/host.mjs';
import { compareWasm } from './support/wasm.mjs';

test('wasm32: generated integer, byte and UTF-16 loops match Node in both hosts', async t => {
  const loops = readFileSync(new URL('../scripts/bench/loops.ts', import.meta.url), 'utf8');
  await compareWasm(t, loops.replace(/^export /gmu, '') + `
const scratch = new Uint32Array(8);
function rotate(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}
function mixed(seed: number): number {
  for (let i = 0; i < 4; i++) scratch[i] = seed + i;
  for (let i = 4; i < 8; i++) scratch[i] = rotate(scratch[i - 4]!, i);
  return scratch[7]!;
}
export async function main(): Promise<string> {
  const text = '\\n<文\\n\\n😀\\ud800\\n<\\n';
  const data = new Uint8Array(70000).fill(255);
  data[0] = 0;
  data[65536] = 128;
  return [byteSum(data), squareSum(data), differences(data), highBytes(data),
    histogram(data), hash(data), rolling(data), textHash(text), lineCount(text),
    lineStarts(text), mixed(-1), mixed(4294967295)].join(',');
}
`, 'main');
});

test('wasm32: promise jobs, microtasks and timers run in Node.js order', async t => {
  await compareWasm(t, `
const sleep = (ms: number): Promise<void> => new Promise<void>(resolve => { setTimeout(resolve, ms); });

async function worker(name: string, delay: number): Promise<string> {
  console.log(\`start \${name}\`);
  await sleep(delay);
  console.log(\`after sleep \${name}\`);
  await Promise.resolve();
  return \`\${name}:\${delay}\`;
}

export async function main(): Promise<string> {
  const started = Date.now();
  const t0 = performance.now();
  setTimeout(() => console.log('timeout 0'), 0);
  setTimeout(() => console.log('timeout 5'), 5);
  queueMicrotask(() => console.log('microtask'));
  Promise.resolve().then(() => console.log('then 1')).then(() => console.log('then 2'));
  console.log('sync');
  const results = await Promise.all([worker('a', 20), worker('b', 10)]);
  console.log(results.join(','));
  const elapsed = performance.now() - t0;
  console.log(elapsed >= 19 ? 'waited' : \`too fast \${elapsed}\`);
  console.log(Date.now() - started >= 19 ? 'clock ok' : 'clock wrong');
  const r = Math.random();
  console.log(r >= 0 && r < 1 ? 'random ok' : 'random wrong');
  return 'done';
}
`, 'main');
});

test('wasm32: intervals, cleared timers and console.error keep their order', async t => {
  await compareWasm(t, `
class Counter {
  count = 0;
  interval = 0;
}

export async function ticks(): Promise<string> {
  const counter = new Counter();
  console.group('timers');
  const args: (string | symbol | number)[] = ['job %s %d', Symbol('ticks'), 4];
  console.log(...args);
  console.log('start %i %j', counter.count, false, ...['ready', 'now']);
  const cancelled = setTimeout(() => console.log('never'), 3);
  clearTimeout(cancelled);
  await new Promise<void>(resolve => {
    counter.interval = setInterval(() => {
      counter.count += 1;
      console.log(\`tick \${counter.count}\`);
      if (counter.count === 2) console.error('halfway');
      if (counter.count === 4) {
        clearInterval(counter.interval);
        resolve();
      }
    }, 4);
  });
  console.groupEnd();
  setTimeout(() => console.log('after the interval'), 1);
  return \`ticks \${counter.count}\`;
}
`, 'ticks');
});

test('wasm32: an async export that rejects returns its error', async t => {
  await compareWasm(t, `
export async function fails(): Promise<string> {
  await new Promise<void>(resolve => { setTimeout(resolve, 2); });
  console.log('about to throw');
  throw new RangeError('out of range after a timer');
}
`, 'fails');
});

test('wasm32: the async pipeline example', async t => {
  const source = readFileSync(new URL('../examples/async-pipeline/ts/pipeline.ts', import.meta.url), 'utf8');
  await compareWasm(t, source, 'runPipeline');
});

// The wasm32 build calls the host's own fetch: Node.js's undici, then Chromium's (cross-origin, so
// the results compared are those CORS lets a page see).
test('wasm32: fetch, Response and Headers use the host fetch', async t => {
  const base = await httpFixture(t);
  await compareWasm(t, `const BASE = ${JSON.stringify(base)};
async function failure(run: () => Promise<Response>): Promise<string> {
  try {
    const response = await run();
    return 'status ' + String(response.status);
  } catch (error) {
    return String(error);
  }
}
export async function main(): Promise<string> {
  const text = await fetch(BASE + '/text');
  const copy = text.clone();
  console.log(String(copy.type === text.type), String(copy.bodyUsed), await copy.text(), String(text.bodyUsed), Response.error().type);
  const made = Response.json({ok: true, id: 7}, {status: 201});
  console.log(String(made.status), String(made.headers.get('content-type')), await made.text());
  console.log(String(text.status), String(text.ok), String(text.redirected), String(text.headers.get('x-a')),
    String(text.headers.has('x-missing')), String(text.bodyUsed));
  console.log('[' + await text.text() + ']', String(text.bodyUsed));
  const redirected = await fetch(new URL('/redirect', BASE));
  console.log(String(redirected.redirected), String(redirected.url === BASE + '/text'));
  const missing = await fetch(BASE + '/missing');
  console.log(String(missing.status), String(missing.ok), await missing.text());
  console.log(Array.from(new Uint8Array(await (await fetch(BASE + '/bytes')).arrayBuffer())).join(','));
  const compressed = await (await fetch(BASE + '/gzip')).text();
  console.log(String(compressed.length));
  const headers = new Headers({ 'x-custom': 'one' });
  headers.append('X-Custom', 'two');
  console.log(await (await fetch(BASE + '/echo', { method: 'POST', headers, body: 'h\\u00e9llo' })).text());
  console.log(await (await fetch(BASE + '/echo', { method: 'PUT', body: new Uint8Array([1, 2, 255]) })).text());
  console.log(await (await fetch(BASE + '/echo', { method: 'POST', body: new URLSearchParams('a=1&b=x y') })).text());
  console.log(await failure(() => fetch('http://127.0.0.1:9/')));
  console.log(await failure(() => fetch(BASE + '/echo', { body: 'x' })));
  const controller = new AbortController();
  const pending = fetch(BASE + '/slow', { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  console.log(await failure(() => pending));
  const doFetch: typeof fetch = globalThis.fetch.bind(globalThis);
  const data = await (await doFetch(BASE + '/json', { credentials: 'omit', referrerPolicy: 'no-referrer' })).json() as { name: string; items: number[] };
  console.log(data.name, data.items.join('|'));
  const reader = (await fetch(BASE + '/bytes')).body?.getReader();
  if (reader) {
    const { done, value } = await reader.read();
    console.log(String(done), done ? '-' : Array.from(value).join(','));
  }
  const blob = await (await fetch(BASE + '/text')).blob();
  console.log(blob.type, String(blob.size));
  return 'done';
}
`, 'main');
});
