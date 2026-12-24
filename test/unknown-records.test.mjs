import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A record passed to an `unknown` parameter that only reads it stays usable.
const READS = `
const out: string[] = [];
function log(msg: string, data: unknown): void { out.push(msg + JSON.stringify(data)); }
function describe(x: unknown): string {
  if (typeof x === 'object' && x !== null && 'name' in x) return 'named ' + String((x as { name: unknown }).name);
  if (Array.isArray(x)) return 'list ' + x.length + x.map(item => typeof item).join();
  return typeof x;
}
function nested(x: unknown): string { const copy = x; return describe(copy) + keys(copy); }
function keys(x: unknown): string { return typeof x === 'object' && x ? Object.keys(x).join() : ''; }
const CONFIG = { name: 'cfg', depth: 2 };
export function a(): string {

  const user = { id: 1, name: 'ann', tags: ['a', 'b'] };
  log('u', user);
  log('u again', user);
  return out.join(';') + user.id + user.name + user.tags.join();
}
export function b(): string {
  const users = [{ name: 'x' }, { name: 'y' }];
  return describe(users[0]) + describe(users) + describe(users) + users.length + nested(users[1]);
}
export function c(): string { return describe(CONFIG) + nested(CONFIG) + CONFIG.name; }
export function d(): string {
  const boxes = [{ v: { w: 1 } }];
  let s = '';
  for (const box of boxes) { s += nested(box) + nested(box.v); }
  return s + boxes.length;
}
`;

// Tuples become arrays and dictionaries become objects, in property order.
const TUPLES = `
function show(x: unknown): string { return typeof x === 'object' && x ? JSON.stringify(x) + Object.keys(x).join() : String(x); }
export function a(): string {
  const r: { pair: [number, string]; d: Record<string, number>; o?: [boolean, number[]] } = { pair: [1, 'a'], d: { z: 1, '2': 3, '1': 4 } };
  return show(r) + r.pair[0];
}
export function b(): string {
  const r: { pair: [number, string]; d: Record<string, number[]>; o?: [boolean, number[]] } = { pair: [1, 'a'], d: { x: [2] }, o: [true, [1]] };

  return show(r);
}
`;

const AFTER = `
const record = { id: 1, inner: { n: 2 } };
export function a(): string {
  const user = { id: 1, inner: { n: 2 } };
  f(user);
  return String(user.id);
}
`;

test('a record stays usable after a function that only reads it', t => compareStrings(t, READS, ['a', 'b', 'c', 'd']));

test('tuples and dictionaries of a record become arrays and objects', t => compareStrings(t, TUPLES, ['a', 'b']));

test('a record a function only gives back stays usable', t => compareStrings(t, 'function f(x: unknown): unknown { return x; }' + AFTER, ['a']));

// The record then has identity: the kept value is the object itself.
const KEPT = `
const kept: unknown[] = [];
function f(x: unknown): void { kept.push(x); }
function via(x: unknown): void { f(x); }
function same(x: unknown): boolean { return kept[kept.length - 1] === x; }
export function a(): string {
  const user = { id: 1, inner: { n: 2 }, tags: ['a'] };
  f(user); user.id = 5; user.inner.n = 7; user.tags.push('b'); via(user);
  const back = kept[0] as { id: number };
  back.id++;
  return String(user.id) + JSON.stringify(kept) + (kept[0] === kept[1]) + same(user);
}
export function b(): string {
  const user = { id: 1, name: 'x' };
  const out: boolean[] = [];
  for (const value of [user, user]) { out.push(same(value)); f(value); }
  out.push(same({ id: 1, name: 'x' }));
  f({ id: 3, name: 'z' });
  out.push(same({ ...user }));
  f({ ...user, id: 4 });
  user.name = 'y';
  return out.join() + JSON.stringify(kept.slice(-4));
}
`;
test('a record a function keeps or compares is the same object', t => compareStrings(t, KEPT, ['a', 'b']));

// The record is a dynamic value from the start, so both names are one object.
test('a record a function keeps, changes or compares is the same object afterwards', async t => {
  for (const [label, source] of [
    ['kept', `const kept: unknown[] = []; function f(x: unknown): void { kept.push(x); }`],
    ['part kept', `const kept: unknown[] = []; function f(x: unknown): void { kept.push((x as { inner: unknown }).inner); }`],
    ['changed', `function f(x: unknown): void { (x as { id: number }).id = 2; }`],
    ['returned', `function f(x: unknown): unknown { return x; }`],
    ['compared', `const seen: unknown = {}; function f(x: unknown): boolean { return x === seen; }`],
    ['passed to one that keeps it', `const kept: unknown[] = []; function g(x: unknown): void { kept.push(x); } function f(x: unknown): void { g(x); }`],
  ]) await t.test(label, child => compareStrings(child, source + AFTER, ['a']));
});
