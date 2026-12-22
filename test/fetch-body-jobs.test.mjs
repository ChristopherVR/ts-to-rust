// Reading a `Response` or `Request` body in a program that builds no streams settles in the
// microtasks undici's body stream takes: each case logs where the read settles among other jobs,
// and is compared with Node.js.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('body reads settle among other promise jobs as in Node.js', async t => {
  await matchesNode(t, `
export async function constructed(): Promise<string> {
  const out: string[] = [];
  {
    const log: string[] = [];
    const done = new Response('abc').text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('0:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response('{}').json().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('1:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response('abc').arrayBuffer().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('2:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response('abc').bytes().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('3:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response('abc').blob().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('4:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response().text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('5:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response().blob().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('6:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response().json().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('7:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response().arrayBuffer().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('8:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response('').text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('9:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response(new Uint8Array(3)).text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('10:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response(new URLSearchParams({ a: '1' })).text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('12:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Response('x').json().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('13:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Request('http://x/', { method: 'POST', body: 'abc' }).text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('14:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Request('http://x/').text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('15:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Request('http://x/', { method: 'POST', body: 'abc' }).blob().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('16:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = new Request('http://x/', { method: 'POST', body: 'abc' }).arrayBuffer().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('17:' + log.join(''));
  }
  return out.join('\\n');
}
export async function used(): Promise<string> {
  const out: string[] = [];
  const r = new Response('abc');
  await r.text();
  const n = new Response();
  await n.text();
  {
    const log: string[] = [];
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('0:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = n.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('1:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = r.blob().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('2:' + log.join(''));
  }
  return out.join('\\n');
}
export async function fetched(): Promise<string> {
  const out: string[] = [];
  const a = await fetch('data:,abc');
  const b = await fetch('data:,abc');
  const h = await fetch('data:,abc', { method: 'HEAD' });
  const c = a.clone();
  const d = await fetch('data:,abc');
  {
    const log: string[] = [];
    const done = a.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('0:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = b.arrayBuffer().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('1:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = h.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('2:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = c.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('3:' + log.join(''));
  }
  {
    const log: string[] = [];
    const done = d.blob().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push('4:' + log.join(''));
  }
  return out.join('\\n');
}
export async function clones(): Promise<string> {
  const out: string[] = [];
  const r = new Response('abc'); const c = r.clone(); const cc = c.clone();
  const r2 = new Response('abc'); const c2 = r2.clone(); const d2 = r2.clone();
  const q = new Request('http://x/', { method: 'POST', body: 'abc' }); const q2 = q.clone(); const q3 = q.clone();
  const e = new Response(''); const e2 = e.clone();
  const f = await fetch('data:,abc'); const g = f.clone();
  const h = await fetch('data:,');
  const i = new Response('abc'); const j = i.clone();
  for (const read of [() => r.text(), () => c.text(), () => cc.text(), () => c2.text(), () => d2.text(), () => r2.text(), () => q.text(), () => q2.text(), () => q3.text(),
    () => e.text(), () => e2.text(), () => g.text(), () => f.text(), () => h.text(), () => j.text(), () => i.text()]) {
    const log: string[] = [];
    const done = read().then(() => { log.push('!'); }, () => { log.push('x'); });
    let s = Promise.resolve();
    for (let n = 0; n < 9; n++) s = s.then(() => { log.push('t'); });
    await done; await s;
    out.push(log.join('') + c.bodyUsed);
  }
  return out.join('\\n');
}
export async function early(): Promise<string> {
  const out: string[] = [];
  {
    const log: string[] = [];
    const r = new Response('abc');
    let c = r.clone();
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('abc');
    let c = r.clone();
    const done = c.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('abc');
    const b0 = r.clone();
    const c = r.clone();
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed + b0.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('abc');
    const b0 = r.clone();
    const c = r.clone();
    const done = c.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed + b0.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('abc');
    const b0 = r.clone();
    const b1 = r.clone();
    const c = r.clone();
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed + b0.bodyUsed + b1.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('abc');
    const b0 = r.clone();
    const b1 = r.clone();
    const c = r.clone();
    const done = c.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed + b0.bodyUsed + b1.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('');
    let c = r.clone();
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('');
    let c = r.clone();
    const done = c.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('');
    const b0 = r.clone();
    const c = r.clone();
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed + b0.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('');
    const b0 = r.clone();
    const c = r.clone();
    const done = c.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed + b0.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('');
    const b0 = r.clone();
    const b1 = r.clone();
    const c = r.clone();
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed + b0.bodyUsed + b1.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('');
    const b0 = r.clone();
    const b1 = r.clone();
    const c = r.clone();
    const done = c.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed + b0.bodyUsed + b1.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('abc');
    const c = r.clone();
    const d = c.clone();
    await r.text();
    const done = d.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Request('http://x/', { method: 'POST', body: 'abc' });
    const c = r.clone();
    const done = c.arrayBuffer().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = await fetch('data:,abc');
    const c = r.clone();
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed);
  }
  {
    const log: string[] = [];
    const r = new Response('abc');
    const c = r.clone();
    await Promise.resolve();
    const done = r.text().then(() => { log.push('!'); }, () => { log.push('x'); });
    let q = Promise.resolve();
    for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); });
    await done; await q;
    out.push(log.join('') + c.bodyUsed);
  }
  return out.join();
}
`);
});

test('clones read at the same time settle together, the original first', async t => {
  await matchesNode(t, `
async function go(order: string, warm: number, delay: number, body: string): Promise<string> {
  const r = new Response(body); const c = r.clone(); const log: string[] = []; let t = 0;
  for (let i = 0; i < warm; i++) await null;
  const start = (k: string): Promise<void> => k === 'r' ? r.text().then(() => { log.push('r' + t); }) : c.text().then(() => { log.push('c' + t); });
  void start(order[0]!);
  const tick = (): void => { queueMicrotask(() => { t++; if (t < 30) tick(); }); }; tick();
  for (let i = 0; i < delay; i++) await null;
  void start(order[1]!);
  await new Promise<void>(r => setTimeout(r, 1)); return log.join(' ');
}
export async function two(): Promise<string> { const out: string[] = []; for (const body of ['abc', '']) for (const warm of [0, 1, 4]) for (const o of ['rc', 'cr']) for (let d = 0; d < 5; d++) out.push(await go(o, warm, d, body)); return out.join('|'); }
export async function three(): Promise<string> { const out: string[] = []; for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]]) { const r = new Response('abc'); const a = r.clone(); const b = r.clone(); const all = [r, a, b]; const log: string[] = []; for (const i of order) void all[i]!.text().then(() => { log.push(String(i)); }); let q = Promise.resolve(); for (let i = 0; i < 9; i++) q = q.then(() => { log.push('t'); }); await q; await null; await null; out.push(log.join('')); } return out.join(); }
`);
});

// A Blob body (and a FormData body's Blobs) is read from the Blob's stream, which yields to the
// event loop between its parts.
test('reads of Blob and FormData bodies settle in the turns of the event loop Node.js takes', async t => {
  await matchesNode(t, `
class Log {
  items: string[] = [];
  push(item: string): void { this.items.push(item); }
  join(separator: string): string { return this.items.join(separator); }
}
function turns(log: Log, name: string, left: number): void {
  setImmediate(() => {
    log.push(name);
    if (left > 1) turns(log, name, left - 1);
  });
}
function wait(left: number, done: () => void): void {
  setImmediate(() => {
    if (left > 1) wait(left - 1, done);
    else done();
  });
}
async function noted(response: Response, name: string, log: Log): Promise<void> {
  const text = await response.text();
  log.push(name + text);
}
async function both(first: Response, a: string, second: Response, b: string, log: Log): Promise<void> {
  await Promise.all([noted(first, a, log), noted(second, b, log)]);
}
async function logged(log: Log, read: (into: Log) => Promise<void>): Promise<void> {
  turns(log, 'i', 16);
  const done = read(log).then(() => { log.push('!'); }, () => { log.push('x'); });
  setImmediate(() => log.push('after'));
  let q = Promise.resolve();
  for (let i = 0; i < 3; i++) q = q.then(() => { log.push('t'); setImmediate(() => log.push('j')); });
  await done;
  // Past the last of the logged turns (a timer could fire before them on a slow run).
  await new Promise<void>(resolve => wait(20, resolve));
}
export async function blobs(): Promise<string> {
  const out: string[] = [];
  const cases: Blob[] = [new Blob([]), new Blob(['ab']), new Blob(['ab', 'cd']), new Blob(['a', 'b', 'c']), new Blob(['']), new Blob(['', '']),
    new Blob(['', 'ab', '']), new Blob([new Blob(['ab', 'cd']), 'e']), new Blob(['abcd', 'efgh']).slice(2, 6), new Blob(['ab', '', 'cd']).slice(2, 4),
    new Blob(['abcd']).slice(2, 2), new Blob([new Uint8Array(0), new Uint8Array(3)])];
  for (const blob of cases) {
    const log = new Log();
    await logged(log, async (_: Log) => { await new Response(blob).text(); });
    out.push(String(blob.size) + ':' + log.join(''));
  }
  return out.join('\\n');
}
export async function reads(): Promise<string> {
  const out: string[] = [];
  const two = new Blob(['[1', ']'], { type: 'application/json' });
  const reading: ((into: Log) => Promise<void>)[] = [async (_: Log) => { await new Response(two).arrayBuffer(); }, async (_: Log) => { await new Response(two).bytes(); },
    async (_: Log) => { await new Response(two).json(); }, async (_: Log) => { await new Response(two).blob(); }, async (_: Log) => { await new Response(two, { status: 201 }).text(); },
    async (_: Log) => { await new Request('http://x/', { method: 'POST', body: two }).text(); }, async (_: Log) => { await new Request('http://x/', { method: 'PUT', body: two }).blob(); },
    async (_: Log) => { await new Request(new Request('http://x/', { method: 'POST', body: two })).text(); }, async (_: Log) => { await new Response(two).clone().text(); }];
  for (const read of reading) {
    const log = new Log();
    await logged(log, read);
    out.push(log.join(''));
  }
  const init: RequestInit = { method: 'POST', body: two };
  const log = new Log();
  await logged(log, async (_: Log) => { await new Request('http://x/', init).arrayBuffer(); });
  out.push(log.join(''));
  return out.join('\\n');
}
export async function clones(): Promise<string> {
  const out: string[] = [];
  const blob = new Blob(['ab', 'cd', 'ef']);
  {
    const r = new Response(blob);
    const c = r.clone();
    const log = new Log();
    await logged(log, (into: Log) => both(c, 'c', r, 'r', into));
    out.push(log.join(''));
  }
  for (const first of ['r', 'c']) {
    const r = new Response(blob);
    const c = r.clone();
    const log = new Log();
    await logged(log, async (_: Log) => { await (first === 'r' ? r : c).text(); });
    log.push('|');
    await logged(log, async (_: Log) => { await (first === 'r' ? c : r).text(); });
    out.push(log.join(''));
  }
  {
    const r = new Response(blob);
    const s = new Response(new Blob(['x']));
    const log = new Log();
    await logged(log, (into: Log) => both(r, '', s, '', into));
    out.push(log.join(''));
  }
  return out.join('\\n');
}
export async function forms(): Promise<string> {
  const out: string[] = [];
  const text = new FormData();
  text.append('a', 'x');
  const mixed = new FormData();
  mixed.append('a', new Blob(['12']));
  mixed.append('c', 'z');
  mixed.set('d', new Blob(['1', '2', '3']), 'three.txt');
  for (const form of [new FormData(), text, mixed]) {
    const log = new Log();
    await logged(log, async (_: Log) => { await new Response(form).text(); });
    await logged(log, async (_: Log) => { await new Request('http://x/', { method: 'POST', body: form }).arrayBuffer(); });
    out.push(log.join(''));
  }
  return out.join('\\n');
}
`);
});
