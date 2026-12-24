import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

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

const SHARED = /a record that becomes a dynamically typed value cannot be used afterwards|cannot become a dynamically typed value/;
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

test('a record a function could keep, change or compare is still refused', t => rejects(t, [
  ['kept', `const kept: unknown[] = []; function f(x: unknown): void { kept.push(x); }`, SHARED],
  ['part kept', `const kept: unknown[] = []; function f(x: unknown): void { kept.push((x as { inner: unknown }).inner); }`, SHARED],
  ['changed', `function f(x: unknown): void { (x as { id: number }).id = 2; }`, SHARED],
  ['compared', `const seen: unknown = {}; function f(x: unknown): boolean { return x === seen; }`, SHARED],
  ['passed to one that keeps it', `const kept: unknown[] = []; function g(x: unknown): void { kept.push(x); } function f(x: unknown): void { g(x); }`, SHARED],
].map(([label, source, expected]) => [label, source + AFTER, expected])));
