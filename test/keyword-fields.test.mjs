import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Fields named by Rust keywords (`type`, `self`) are records' struct fields with a trailing `_`.
test('record fields named by Rust keywords match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/keyword-fields.ts', import.meta.url), 'utf8'), ['keywords', 'unions']);
});

// Functions, constants and locals named by Rust keywords get a trailing `_` too, also where exported.
test('names that are Rust keywords match JavaScript', t => compareStrings(t, `
export function unsafe(message: string): string { return 'u' + message; }
export const box = (n: number): number => n * 2;
export const type = 'T';
export class Final { constructor(public abstract: number) {} get dyn(): number { return this.abstract; } }
const move = [1, 2];
export { move as match, unsafe as dyn };
export function keywords(): string {
  const box_ = 1;
  const box = (type: string, impl: number): string => type + impl + box_;
  let count = 0;
  const yields = () => { count++; return count; };
  const loop = (mod: number): number => mod <= 0 ? 0 : 1 + loop(mod - 1);
  function trait(where: string): string { return where + box('x', 2); }
  return unsafe('a') + box('b', 1) + trait('w') + loop(3) + yields() + new Final(4).dyn + type + move.length + "f";
}
export function shorthand(): string {
  const impl = 1, ref = 'r', mut = true;
  const o = { impl, ref, mut };
  const { impl: a, ref: use } = o;
  return JSON.stringify(o) + a + use;
}
`, ['keywords', 'shorthand']));

test('two exports with one Rust name fail closed', async t => {
  await rejects(t, [['a keyword and its Rust name', `export function unsafe(): number { return 1; }
export function unsafe_(): number { return 2; }`, /the exports unsafe and unsafe_ have one Rust name/u]]);
});
