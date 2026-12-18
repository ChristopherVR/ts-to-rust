// `promise.catch(() => {})`, a `Promise<T | void>`, of fetch. Each form is compared with Node.js
// for a fetch that succeeds and one that is refused. Other promises: test/async-values.test.mjs.
import { test } from 'node:test';
import { httpFixture, matchesNode } from './support/host.mjs';

// (Not a port such as 9, which fetch blocks without connecting.)
const REFUSED = 'http://127.0.0.1:49151/';

// Every form takes the URL, and is run with the fixture's and with one nothing listens on.
const forms = {
  awaited: `await fetch(url).catch(() => {}); log.push('done');`,
  chained: `await fetch(url).catch(() => {}).then(() => { log.push('then'); });`,
  settled: `await fetch(url).catch(() => {}).finally(() => { log.push('finally'); });`,
  passed: `await fetch(url).catch(() => {}).then(undefined, () => {}).catch(() => {}); log.push('done');`,
  effects: `await fetch(url).catch(e => { if (e instanceof TypeError) { log.push(e.message); return; } log.push('other'); });`,
  text: `await fetch(url).then(r => r.text()).then(text => { log.push(text); return text; }).catch(() => {}); log.push('done');`,
  read: `const r = await fetch(url).catch(() => {}); if (r) log.push(String(r.status), await r.text()); else log.push('none');`,
  stored: `const p = fetch(url).catch(() => {}); log.push('after'); const r = await p; log.push(typeof r, String(r === undefined));`,
  reacted: `await fetch(url).catch(async () => {}).then(r => { log.push(r ? String(r.ok) : 'none'); });`,
  all: `const r = (await Promise.all([fetch(url).catch(() => {})]))[0]; log.push(r ? String(r.status) : 'none');`,
  // A refused connection can take seconds to fail, so wait for the reaction, not for a time.
  discarded: `fetch(url).catch(() => { log.push('caught'); }).finally(() => { log.push('finally'); }); void fetch(url).catch(() => {});
  log.push('after');
  while (!log.includes('finally')) await new Promise<void>(resolve => setTimeout(resolve, 5));`,
};

const program = (base, prefix, suffix) => Object.entries(forms).map(([name, body]) => `
async function ${name}(url: string): Promise<string> {
  const log: string[] = [];
  ${prefix}${body}
  return log.join()${suffix};
}
export async function ${name}Fulfilled(): Promise<string> { return await ${name}(${JSON.stringify(base + '/text')}); }
export async function ${name}Refused(): Promise<string> { return await ${name}(${JSON.stringify(REFUSED)}); }
`).join('');

test('fetch(x).catch(() => {}) beside streams matches Node.js', async t => {
  await matchesNode(t, program(await httpFixture(t),
    `const s = new ReadableStream<string>({ start(c) { c.enqueue('a'); c.close(); } });
  const first = await s.getReader().read();
  `, ' + String(first.value)'));
});

test('fetch(x).catch(() => {}) without streams matches Node.js', async t => {
  await matchesNode(t, program(await httpFixture(t), '', ''));
});

// The same reactions on promises that settle at once, against a chain of microtasks.
test('catch handlers returning nothing settle in Node.js job order', async t => {
  const order = (name, body) => `
export async function ${name}(): Promise<string> {
  const log: string[] = [];
  let chain = Promise.resolve();
  for (let i = 0; i < 8; i++) chain = chain.then(() => { log.push(String(i)); });
  ${body}
  await chain;
  return log.join();
}`;
  await matchesNode(t, `
async function load(fails: boolean): Promise<number> { if (fails) throw new Error('no'); return 1; }
async function nullable(fails: boolean): Promise<string | null> { if (fails) throw new Error('no'); return null; }
${[true, false].map(fails => [
    order('awaited' + fails, `await load(${fails}).catch(() => {}); log.push('done');`),
    order('chained' + fails, `await load(${fails}).catch(() => {}).then(() => { log.push('then'); }); log.push('done');`),
    order('discarded' + fails, `load(${fails}).catch(() => { log.push('caught'); }).finally(() => { log.push('finally'); }); log.push('after');`),
    order('nullable' + fails, `await nullable(${fails}).catch(() => {}); log.push('done');`),
  ].join('')).join('')}
`);
});
