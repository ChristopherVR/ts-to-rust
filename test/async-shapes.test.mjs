import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

// `const name: Type = async (...) => ...`: a module function with the signature of its annotation.
test('module arrows typed by their annotation match Node', t => matchesNode(t, `
interface Context { path: string; log: string[]; status: number }
type Next = () => Promise<void>;
type Middleware = (ctx: Context, next: Next) => Promise<void>;
type Format = (value: number, unit: string) => string;
const format: Format = (value, unit) => String(value) + unit;
const short: Format = value => String(value);
const loose: () => unknown = () => 5;
const count: (items: number[]) => void = items => { console.log(items.length); };
const handler: Middleware = async ctx => { ctx.status = 200; };
const logger: Middleware = async (ctx, next) => {
  ctx.log.push('> ' + ctx.path);
  await next();
  ctx.log.push('< ' + ctx.status);
};
function compose(stack: Middleware[]): (ctx: Context) => Promise<void> {
  return async ctx => {
    const dispatch = async (i: number): Promise<void> => {
      const layer = stack[i];
      if (layer) await layer(ctx, () => dispatch(i + 1));
    };
    await dispatch(0);
  };
}
function apply(f: Format): string { return f(2, 'ms'); }
export async function run(): Promise<string> {
  const app = compose([logger, handler]);
  const ctx: Context = { path: '/a', log: [], status: 0 };
  await app(ctx);
  count([1, 2]);
  return [format(1, 's'), short(3, 'x'), apply(short), apply(format), String(loose()), ctx.log.join(), String(ctx.status)].join(' ');
}
`));

// A callback stored for later captures a collection parameter its caller changes afterwards.
test('callbacks share the parameters they capture', t => compareStrings(t, `
const later: (() => void)[] = [];
function watch(items: string[], out: string[]): void {
  Promise.resolve().then(() => { out.push(items.join('+')); });
}
export async function run(): Promise<string> {
  const items = ['a'];
  const out: string[] = [];
  watch(items, out);
  items.push('b');
  await null;
  await null;
  return out.join() + later.length;
}
`, ['run'], {}, true));

test('arrows whose annotation gives another signature still fail', t => rejects(t, [
  ['a rest parameter', `const sum: (...values: number[]) => number = (...values) => values.length;
export function run(): number { return sum(1, 2); }`, /annotate the arrow parameters and return type directly/u],
  ['two signatures', `interface F { (value: string): string; (value: number): string }
const show: F = (value: string | number) => String(value);
export function run(): string { return show(1); }`, /annotate the arrow parameters and return type directly/u],
]));

test('function values passed to then, asserted settled reasons and never-returning work match Node', t => matchesNode(t, `
class Boom extends Error {}
class Queue {
  private tail: Promise<void> = Promise.resolve();
  log: string[] = [];
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(() => {}, () => {});
    return result;
  }
}
function tagged(tag: string): (v: string) => void { return v => console.log(tag, v); }
async function retry<T>(fn: () => Promise<T>, times: number): Promise<T> {
  let last: unknown;
  for (let i = 0; i < times; i++) {
    try { return await fn(); } catch (error) { last = error; console.log('attempt', i + 1); }
  }
  throw last;
}
export async function run(): Promise<string> {
  const q = new Queue();
  const a = q.run(async () => { q.log.push('a'); return 1; });
  const b = q.run(async () => { q.log.push('b'); return 2; });
  const out: string[] = [String(await a), String(await b), q.log.join()];
  const log = tagged('>');
  await Promise.resolve('x').then(log);
  await Promise.reject(new Error('boom')).catch(console.error);
  await Promise.resolve(5).then(console.log);
  const results = await Promise.allSettled([Promise.resolve(1), Promise.reject(new Error('nope')), Promise.reject(new Boom('bad'))]);
  for (const r of results) {
    if (r.status === 'fulfilled') out.push('ok ' + r.value);
    else out.push('failed ' + (r.reason as Error).message);
  }
  for (const r of results) {
    if (r.status === 'rejected') {
      const reason = r.reason;
      out.push(reason instanceof Error ? reason.message : String(reason));
      out.push(String(reason instanceof Boom) + String((r.reason as Error).name));
    }
  }
  out.push(String(await retry(async () => 5, 2)));
  try {
    await retry(async () => { throw new Error('missing'); }, 2);
  } catch (error) {
    out.push(error instanceof Error ? error.message : String(error));
  }
  await retry(async () => {}, 1);
  return out.join('|');
}
`));

test('Promise.resolve where a promise of a wider type is expected holds the wider type', async t => {
  await compareStrings(t, `
type Job = { name: string; run: () => Promise<unknown> };
export async function run(): Promise<string> {
  const jobs: Job[] = [
    { name: 'a', run: () => Promise.resolve([3]) },
    { name: 'b', run: () => Promise.resolve('two') },
  ];
  const either = (n: number): Promise<number | string> => Promise.resolve(n);
  const out: string[] = [];
  for (const job of jobs) out.push(job.name + JSON.stringify(await job.run()));
  out.push(String(await either(4)));
  return out.join();
}
`, ['run'], {}, true);
});

test('an unknown parameter given null or undefined can be awaited', t => compareStrings(t, `
async function load(value: unknown): Promise<string> {
  const x = await value;
  return String(x) + (x === null) + (x === undefined);
}
export async function run(): Promise<string> {
  return [await load(1), await load(null), await load(undefined), await load('s')].join();
}
`, ['run'], {}, true));
