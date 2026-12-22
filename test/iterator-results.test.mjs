import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

// `next()` gives a `{ value, done }` object: console output shows it, and destructuring reads it.
test('iterator results print and destructure as Node shows them', async t => {
  await matchesNode(t, `
function* count(): Generator<number, void, undefined> { yield 0; yield 1; }
function* named(): Generator<number, string, undefined> { yield 1; return 'end'; }
function* rows() { yield { id: 1 }; }
export function printed(): string {
  const it = count();
  console.log(it.next());
  console.log(it.next(), it.next());
  const other = named();
  console.log(other.next(), other.next(), other.next());
  const last = count().next();
  console.log({ step: last });
  console.log([last]);
  console.log(rows().next());
  const values = [1, 2].values();
  console.log(values.next(), values.next(), values.next());
  const list = ['a'];
  const listed = list[Symbol.iterator]();
  console.log(listed.next(), listed.next());
  return 'ok';
}
export function destructured(): string {
  const it = count();
  const { value, done } = it.next();
  const { value: second } = it.next();
  const { value: third, done: finished } = it.next();
  const out: string[] = [String(value), String(done), String(second), String(third), String(finished)];
  for (const v of [3, 4][Symbol.iterator]()) out.push(String(v));
  return out.join(' ');
}
`);
});

test('a module-level optional value prints', async t => {
  await matchesNode(t, `
function pick(n: number): number | undefined { return n > 0 ? n : undefined; }
const value = pick(1);
const other = pick(0);
export function run(): string {
  console.log(value, other);
  return String(value) + String(other);
}
`);
});

test('uses of an iterator result that would tell it from the value fail at conversion', t => rejects(t, [
  ['truthiness', `function* g() { yield 1; } export function f(): string { const r = g().next(); return r ? 'a' : 'b'; }`,
    /condition requires/u],
  ['JSON', `function* g() { yield 1; } export function f(): string { return JSON.stringify(g().next()); }`,
    /unsupported/u],
  ['a result literal writing done first', `
class C implements Iterable<number> {
  [Symbol.iterator](): Iterator<number> { return { next: (): IteratorResult<number> => ({ done: true, value: undefined }) }; }
}
export function f(): void { console.log(new C()[Symbol.iterator]().next()); }`, /does not write value, then done/u],
]));
