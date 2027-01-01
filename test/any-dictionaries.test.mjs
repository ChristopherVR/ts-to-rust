// Objects whose values are `any` (`Record<string, any>`, `{ [key: string]: any }`): dynamic values,
// as those of `unknown` are, read and changed without narrowing.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a dictionary of any is read, changed, listed and serialized as in Node', async t => {
  await compareStrings(t, `
type Bag = Record<string, any>;
interface Options { [key: string]: any }
interface Row { id: number; meta: Bag }
function total(x: Bag): number {
  const n: number = x.count;
  let sum = n * 2;
  for (const k in x) if (typeof x[k] === 'number') sum += x[k];
  return sum;
}
function pick(source: Bag, keys: string[]): Bag {
  const out: Bag = {};
  for (const k of keys) if (k in source) out[k] = source[k];
  return out;
}
export function reads(): string {
  return [total({ count: 4, b: 3, c: 'no' }), JSON.stringify(pick({ a: 1, b: { c: [true] }, d: 'x' }, ['b', 'd', 'q']))].join(' ');
}
export function changes(): string {
  const cfg: Options = { name: 'app', tags: ['x', 'y'], nested: { deep: { v: 1 } } };
  cfg.extra = [1, 2, 3];
  cfg.nested.deep.v++;
  cfg['tags'].push('z');
  const same = cfg.nested;
  same.more = null;
  delete cfg.name;
  const doubled = cfg.extra.map((n: number) => n * 2).join();
  return [JSON.stringify(cfg), cfg.tags.length, cfg.nested.deep.v, cfg.missing === undefined, doubled, same === cfg.nested].join(' ');
}
export function patterns(): string {
  const rows: Row[] = [{ id: 1, meta: { a: 1 } }, { id: 2, meta: { a: 'two', b: null } }];
  const show = (r: Row): string => {
    const { a, b = 'none' } = r.meta;
    return \`\${r.id}:\${a}:\${b}\`;
  };
  const merged: Bag = { ...rows[0]!.meta, ...rows[1]!.meta, last: true };
  return [rows.map(show).join('|'), Object.keys(merged).join(), Object.entries(merged).map(([k, v]) => k + '=' + v).join('&')].join(' ');
}
export function spreads(): string {
  const make = (feed?: { id: number }, n?: number, s?: string): Options =>
    ({ a: '1', o: { c: 1, ...(feed && { b: { id: feed.id } }) }, ...(n && { n }), ...(s && { s }), ...(feed ? { k: 1 } : {}) });
  return JSON.stringify([make(), make({ id: 1 }, 0, ''), make({ id: 2 }, 2, 'k')]);
}
export function missing(): string {
  const cfg: Options = { a: {} };
  try {
    return cfg.b.c.d;
  } catch (error) {
    return (error as Error).message;
  }
}
`, ['reads', 'changes', 'patterns', 'spreads', 'missing']);
});
