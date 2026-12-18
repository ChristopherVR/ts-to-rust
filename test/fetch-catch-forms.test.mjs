// `promise.catch(() => {})`, a `Promise<T | void>`, where nothing reads the value. Each form is
// compared with Node.js for a fetch that succeeds and one that is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { httpFixture, matchesNode, workspace } from './support/host.mjs';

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

test('a void result that is read or comes from another promise fails at conversion', async t => {
  const rejected = (body, message) => {
    const space = workspace(t);
    space.write('entry.ts', `async function nothing(): Promise<void> {}
export async function f(): Promise<string> { const url = '${REFUSED}'; ${body} return url; }`);
    const { status, stderr } = space.compile();
    assert.equal(status, 1, body);
    assert.match(stderr, message);
  };
  rejected('await fetch(url).catch(async () => {});', /a catch callback result type does not match/u);
  rejected('await fetch(url).catch(() => nothing());', /Promise<void> used where a promise of a wider type is expected/u);
  const unsupported = /unsupported promise type: Promise<void \| Response>/u;
  rejected('const r = await fetch(url).catch(() => {}); if (r) return String(r.status);', unsupported);
  rejected('const p = fetch(url).catch(() => {}); await p;', unsupported);
  rejected('return await fetch(url).catch(() => {}).then(r => String(r === undefined));', unsupported);
  rejected('return await fetch(url).catch(() => {}).then(function () { return String(arguments[0]); });', unsupported);
  rejected('await Promise.all([fetch(url).catch(() => {})]);', /unsupported promise type: Promise<\[void \| Response\]>/u);
});
