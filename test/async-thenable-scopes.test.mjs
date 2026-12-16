// Stateful thenable literals outside a single block: spreads of a source from an enclosing block
// or function, literals in concise arrow bodies, and `then` arrows using the lexical `this`.
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

const LOG = `
class Log { text = ''; put(s: string) { this.text += s + ';'; } }
function mark(log: Log, k: number): string { log.put('init' + k); return 'x'; }
`;

test('thenable spreads copy methods from a source in an enclosing block or function', async t => {
  await compareAwaited(t, LOG + `
import * as util from './util';
export async function looped(): Promise<string> {
  const log = new Log();
  const step = 2;
  const base = { n: 1, then(ok: (v: number) => void) { log.put('then' + this.n); ok(this.n + step); } };
  let out = '';
  for (let i = 0; i < 3; i++) {
    out += String(await { ...base, n: i * 10 }) + ',';
  }
  if (out.length > 0) {
    const copy = { ...base };
    base.n = 7;
    out += String(await copy) + ',' + String(await base);
  }
  return log.text + out;
}
export async function nested(): Promise<string> {
  const base = { n: 5, read() { return util.twice(this.n); }, then(ok: (v: number) => void) { ok(this.read()); } };
  const results: Promise<number>[] = [];
  [1, 2].forEach(k => { results.push(Promise.resolve({ ...base, n: k })); });
  const all = await Promise.all(results);
  return all.join('/') + '/' + await base;
}
`, ['looped', 'nested'], { 'util.ts': 'export function twice(n: number): number { return n * 2; }\n' });
});

test('stateful thenable literals in concise arrow bodies evaluate once per call', async t => {
  await compareAwaited(t, LOG + `
const make = (start: number) => ({ n: start, then(ok: (v: number) => void) { ok(this.n++); } });
export async function factory(): Promise<string> {
  const c = make(2);
  const a = await c;
  const b = await c;
  const d = await make(10);
  return a + '/' + b + '/' + c.n + '/' + d;
}
export async function mapped(): Promise<string> {
  const log = new Log();
  const tasks = [1, 2, 3].map(k => ({
    k,
    label: mark(log, k),
    then(ok: (v: string) => void) { log.put('then' + this.k); ok(this.label + this.k); }
  }));
  const out = await Promise.all(tasks);
  return log.text + out.join(',');
}
export async function pair(): Promise<string> {
  const both = (n: number) => [
    { n, then(ok: (v: number) => void) { ok(this.n); } },
    { m: n + 1, then(ok: (v: number) => void) { ok(this.m); } }
  ] as const;
  const [x, y] = both(4);
  return String(await x) + String(await y);
}
`, ['factory', 'mapped', 'pair']);
});

test('a then arrow in a stateful literal reads the lexical this when it runs', async t => {
  await compareAwaited(t, `
class Store {
  value = 5;
  async get(): Promise<string> {
    const t = {
      extra: 1,
      bump() { return ++this.extra; },
      then: (ok: (n: number) => void) => {
        const inner = () => this.value;
        ok(inner() * 100);
      }
    };
    const pending = Promise.resolve(t);
    this.value = 7;
    const a = await pending;
    this.value = 10;
    const b = await t;
    return a + '/' + b + '/' + t.bump() + '/' + t.extra;
  }
}
export async function main(): Promise<string> {
  return await new Store().get();
}
`, ['main']);
});

test('a spread method whose captured name is shadowed at the spread still fails', async t => {
  await rejects(t, [[
    'shadowed capture',
    `export async function main(): Promise<string> {
  const step = 1;
  const base = { n: 1, then(ok: (v: number) => void) { ok(this.n + step); } };
  {
    const step = 5;
    return String(await { ...base, n: step });
  }
}
`,
    /a spread method uses step, which a nearer declaration shadows at the spread/u,
  ]]);
});
