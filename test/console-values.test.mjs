import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

// A console call whose result is kept prints and gives `undefined`: a `catch` handler that
// only logs, the value of an arrow function, a variable.
test('console calls used as values match Node.js', t => matchesNode(t, `
async function load(ok: boolean): Promise<number> { if (!ok) throw new Error('missing'); return 1; }
export async function caught(): Promise<string> {
  const first = await load(false).catch(() => console.log('failed'));
  const second = await load(false).catch((error: Error) => console.error(error.message));
  const third = await load(true).catch(() => console.log('not reached'));
  return String(first) + String(second) + String(third);
}
export function kept(): string {
  const printed = console.log('printed');
  const show = (value: number) => console.info(value);
  const result = show(2);
  return String(printed) + String(result);
}
`));

test('console output and util.inspect of Promise.allSettled with undefined, null and void values match Node.js', t => matchesNode(t, `
import { inspect } from 'node:util';
async function maybeUndef(mode: number): Promise<number | undefined> {
  if (mode === 0) return undefined;
  if (mode === 1) return 42;
  throw 'boom-u';
}
async function maybeNull(mode: number): Promise<number | null> {
  if (mode === 0) return null;
  if (mode === 1) return 7;
  throw 'boom-n';
}
async function maybeNullish(mode: number): Promise<string | null | undefined> {
  if (mode === 0) return undefined;
  if (mode === 1) return null;
  if (mode === 2) return 'ok';
  throw 'boom-nu';
}
async function nothing(fail: boolean): Promise<void> {
  if (fail) throw 'boom-v';
}
export async function settled(): Promise<string> {
  const u = await Promise.allSettled([maybeUndef(0), maybeUndef(1), maybeUndef(2)]);
  const n = await Promise.allSettled([maybeNull(0), maybeNull(1), maybeNull(2)]);
  const nu = await Promise.allSettled([maybeNullish(0), maybeNullish(1), maybeNullish(2), maybeNullish(3)]);
  const v = await Promise.allSettled([nothing(false), nothing(true)]);
  console.log(u);
  console.log(n);
  console.log(nu);
  console.log(v);
  for (const item of u) {
    if (item.status === 'rejected') console.log(item);
  }
  return [inspect(u[0]), inspect(n[0]), inspect(nu[0]), inspect(nu[1]), inspect(v[0])].join(' | ');
}
`));

test('built-in void calls used where T | void is expected match Node.js', t => matchesNode(t, `
async function load(ok: boolean): Promise<number> {
  if (!ok) throw new Error('missing');
  return 7;
}
export async function run(): Promise<string> {
  const params = new URLSearchParams('a=1');
  const headers = new Headers();
  const ac = new AbortController();
  const id = setTimeout(() => {}, 100);
  const a = await load(false).catch(() => headers.set('x-test', '1'));
  const b = await load(false).catch(() => clearTimeout(id));
  const c = await load(false).catch(() => params.set('b', '2'));
  const d = await load(false).catch(() => ac.abort());
  const e = await load(true).catch(() => params.delete('a'));
  return [String(a), String(b), String(c), String(d), String(e), headers.get('x-test'), params.toString(), ac.signal.aborted].join('|');
}
`));
