import assert from 'node:assert/strict';
import { test } from 'node:test';
import { certainGroups } from '../src/regex-groups.mjs';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/packages.mjs';

// Without noUncheckedIndexedAccess, `c ? null : xs[i]` is typed `T | null` and may be undefined.

test('a missing element beside null stays undefined', async t => {
  await matchesNode(t, [], `
const item = (list: string[], at: number): string | null | undefined => at < 0 ? null : list[at];
const branch = (map: Record<string, number>, key: string): number | null | undefined => key === '' ? null : map[key];
const nested = (list: string[], at: number): string | null | undefined => at < 0 ? null : at === 0 ? 'first' : list[at];
function strict(list: string[], at: number): string {
  const v = at < 0 ? null : list[at];
  if (v === null) return 'null!';
  return String(v) + typeof v;
}
function loose(list: string[], at: number): string {
  const v = at < 0 ? null : list[at];
  if (v == null) return 'none ' + String(v);
  return v.toUpperCase();
}
function truthy(list: string[], at: number): number {
  const v = at < 0 ? null : list[at];
  return v ? v.length : -1;
}
function fallback(list: string[], at: number): string | null {
  const v = at < 0 ? null : list[at];
  return v ?? null;
}
function bounded(list: string[]): (string | null)[] {
  const out: (string | null)[] = [];
  for (let i = 0; i < list.length; i++) out.push(i === 1 ? null : list[i]);
  return out;
}
const group = (text: string): string | null => { const m = /^(a+)/u.exec(text); return m ? m[1] : null; };
export function main(): string {
  const list = ['x', 'y'];
  return [-1, 0, 1, 5].map(at => [String(item(list, at)), String(nested(list, at)), strict(list, at), loose(list, at), String(truthy(list, at)), String(fallback(list, at))].join()).join('|')
    + ['', 'a', 'b'].map(key => String(branch({ a: 1 }, key))).join() + JSON.stringify(bounded(list)) + String(group('aab')) + String(group('b'));
}
`, []);
});

test('missing elements and keys beside null, returned and stored', async t => {
  await matchesNode(t, [], `
const a = (map: Record<string, number>, key: string): number | null | undefined => key === '' ? null : map[key];
const b = (map: Record<string, number>, key: string, on: boolean): number | null | undefined => on ? map[key] : null;
const c = (list: string[], at: number): string | null | undefined => { const v = at < 0 ? null : list[at]; return v; };
export function main(): string { return ['', 'a', 'b'].map(key => String(a({ a: 1 }, key)) + String(b({ a: 1 }, key, true))).join('|') + [-1, 0, 5].map(at => String(c(['x'], at))).join('|'); }
`, []);
});

test('a missing element is not taken for the null of a declared type', async t => {
  await rejects(t, [
    ['returned', `export function f(list: string[], at: number): string | null { return list[at]; }`, /may be undefined is used where the type has null/u],
    ['conditional', `export function f(list: string[], at: number): string | null { return at < 0 ? null : list[at]; }`, /may be undefined is used where the type has null/u],
    ['optional group', `export function f(text: string): string | null { const m = /a|(b)/u.exec(text); return m ? m[1] : null; }`, /may be undefined is used where the type has null/u],
  ], '', { noUncheckedIndexedAccess: false });
});

test('capture groups that take part in every match', () => {
  const certain = (literal, groups) => assert.deepEqual([...certainGroups(literal)].sort(), [0, ...groups], literal);
  certain('/(a)(b)?(?<c>c)+/', [1, 3]);
  certain('/(a|(b))(?:(c)|d)/', [1]);
  certain('/(a)|b/', []);
  certain('/(?=(a))(?!(b))(?<=(c))(?<!(d))/', [1, 3]);
  certain('/[(](a)\\((b){0,2}(c){1,2}((d)*)/', [1, 3, 4]);
});
