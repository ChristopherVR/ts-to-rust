// `fetch` of `data:` URLs (and of schemes Node.js refuses), which a compiled program answers
// itself as undici does, timing included; each export is compared with Node.js.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('fetch reads data: URLs and rejects what Node.js rejects, in the same jobs', async t => {
  await matchesNode(t, `
const URLS = ['data:text/plain;charset=utf-8,hello%20world', 'data:,A', 'data:;base64,SGVsbG8=', 'data:text/html;base64,PGI+aGk8L2I+',
  'data:application/json,{"a":1}#frag', 'DATA:Text/Plain;Charset=UTF-8,x', 'data:image/png;base64,AAAA', 'data:text/plain;base64,!!!', 'data:abc',
  'data:;charset=US-ASCII,x', 'data: ,x', 'data:text/plain ; base64 ,SGk=', 'data:;BASE64,SGk=', 'data:text/plain;base64 ,SGk',
  'data:x/y;a="q;r",z', 'data:,%zz%41', 'data:,a?b=c#d', 'data:text/plain,é', 'data:text/plain;a="x\\\\"y";a=2,q', 'ftp://example.com/', 'file:///etc/x', 'about:blank'];
export async function all(): Promise<string> {
  const out: string[] = [];
  for (const u of URLS) {
    try {
      const r = await fetch(u);
      const blob = await r.clone().blob();
      out.push([r.status, r.statusText, r.headers.get('content-type'), r.url, r.redirected, r.ok, r.type, await r.text(), blob.type, blob.size].join('|'));
    } catch (e) { out.push((e as Error).name + ' ' + (e as Error).message); }
  }
  return out.join('\\n');
}
export async function methods(): Promise<string> {
  const a = await fetch('data:,hi', { method: 'POST', body: 'x' });
  const b = await fetch('data:,hi', { method: 'HEAD' });
  const c = await fetch(new Request('data:,q'), { redirect: 'manual' });
  let set = '';
  try { a.headers.set('a', 'b'); } catch (e) { set = (e as Error).message; }
  return [a.status, await a.text(), await b.text(), b.body === null, a.body === null, await c.text(), set].join();
}
async function ticks(label: string, make: () => Promise<Response>): Promise<string> {
  const log: string[] = [];
  const done = make().then(() => { log.push('at'); }, () => { log.push('fail'); });
  let q = Promise.resolve();
  for (let i = 0; i < 6; i++) q = q.then(() => { log.push('t'); });
  await done; await q;
  return label + ':' + log.join('');
}
export async function timing(): Promise<string> {
  const c = new AbortController();
  return [await ticks('a', () => fetch('data:,x')), await ticks('bad', () => fetch('data:abc')), await ticks('ftp', () => fetch('ftp://x/')),
    await ticks('url', () => fetch('nonsense')), await ticks('aborted', () => fetch('data:,x', { signal: AbortSignal.abort() })),
    await ticks('signal', () => fetch('data:,x', { signal: c.signal })), await ticks('badhdr', () => fetch('data:,x', { method: 'GET', body: 'q' }))].join();
}
export async function aborts(): Promise<string> {
  const out: string[] = [];
  for (const after of [0]) {
    const c = new AbortController();
    const p = fetch('data:,x', { signal: c.signal }).then(() => 'ok', e => String(e));
    let q = Promise.resolve();
    for (let i = 0; i < after; i++) q = q.then(() => {});
    if (after === 0) c.abort(); else void q.then(() => c.abort());
    out.push(after + '=' + await p);
  }
  return out.join();
}
export function order(): Promise<string> {
  const log: string[] = [];
  return new Promise(done => {
    setImmediate(() => { log.push('immediate'); setTimeout(() => { log.push('timeout'); done(log.join()); }, 1); });
    process.nextTick(() => log.push('tick'));
    void fetch('data:,x').then(() => log.push('fetch'));
    Promise.resolve().then(() => log.push('m1')).then(() => log.push('m2')).then(() => log.push('m3')).then(() => log.push('m4'));
  });
}
`);
});
