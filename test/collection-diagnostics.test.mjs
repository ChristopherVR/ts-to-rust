import { test } from 'node:test';
import { rejects } from './support/compare.mjs';

// An unsupported Map or Set names its unsupported key or value type rather than its first method.
test('unsupported Map and Set types name their key or value', async t => {
  await rejects(t, [
    ['a value', 'const M = new Map<number, TextEncoder>();\nexport function f(): number { return M.size; }',
      /Map<number, TextEncoder> \(value TextEncoder \(method encodeInto: .*\(result TextEncoderEncodeIntoResult\)/u],
    ['a key', 'export function f(s: Set<TextEncoder>): number { return s.size; }',
      /Set<TextEncoder> \(key TextEncoder: only numbers, strings, booleans, symbols and class instances, and unions of numbers, strings and booleans\)/u],
  ]);
});

// An unsupported object type names the member that fails and why, down to the parameter or
// result of a method.
test('unsupported object types name the failing member', async t => {
  await rejects(t, [
    ['a method parameter', 'export interface Store { size: number; find(path: Set<TextEncoder>): number }\n'
      + 'export function f(s: Store): number { return s.size; }',
      /Store \(method find: \(path: Set<TextEncoder>\) => number \(parameter path: Set<TextEncoder>/u],
    ['a method result', 'export interface Store { size: number; open(): WeakMap<object, number[]> }\n'
      + 'export function f(s: Store): number { return s.size; }',
      /Store \(method open: \(\) => WeakMap<object, number\[\]> \(result WeakMap<object, number\[\]>/u],
    ['an accessor', 'export interface Store { get size(): number }\nexport function f(s: Store): number { return s.size; }',
      /Store \(accessor size\)/u],
  ]);
});
