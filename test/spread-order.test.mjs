// Object literals evaluate their property values in source order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, workspace } from './support/compare.mjs';

test('values before a conditional spread are evaluated before it', t => compareStrings(t, `
interface D { a: string[]; notes?: string[]; k?: number }
const up = (xs: string[], f: (x: string) => string): string[] => xs.map(f);
function doc(m: D, f: (x: string) => string): D { return { ...m, a: up(m.a, f), ...(m.notes ? { notes: up(m.notes, f) } : {}) }; }
function doc2(m: D, f: (x: string) => string): D { return { ...m, a: up(m.a, f), ...(m.notes ? { notes: up(m.notes, f) } : {}), k: f('z').length }; }
export function main(): string {
  let n = 0; const next = (x: string): string => x + ++n; const m = { a: ['a'], notes: ['n'] };
  return JSON.stringify([doc(m, next), doc2(m, next)]) + n;
}
`, ['main']));

test('conditional spreads replacing and adding properties', t => compareStrings(t, `
interface D { a: string; b?: string; c?: string; k: number }
export function main(): string {
  let log = ''; const f = (x: string): string => { log += x; return x + log.length; };
  const m: D = { a: 'a', b: 'b', k: 1 }; const out: D[] = [];
  for (const on of [true, false]) {
    out.push({ ...m, k: f('k').length, ...(on ? { b: f('b') } : {}), c: f('c'), a: f('a') });
    out.push({ ...m, c: f('c'), ...(on ? { a: f('a'), b: f('b') } : { a: f('A') }), ...(m.b ? { k: f('k').length } : {}) });
    out.push({ a: f('1'), k: 2, ...(on && { c: f('3') }), ...(!on ? { b: f('4') } : { b: f('5'), c: f('6') }) });
    log += '|';
  }
  return JSON.stringify(out) + log;
}
`, ['main']));

test('the two literals of a conditional spread each in their own order', t => compareStrings(t, `
interface D { a?: string; b?: string; c?: string; k: number }
export function main(): string {
  let log = ''; const f = (x: string): string => { log += x; return x + log.length; };
  const out: string[] = [];
  for (const on of [true, false]) {
    const d: D = { k: 1, ...(on ? { a: f('a'), b: f('b') } : { b: f('B') }), c: f('c') };
    const e: D = { k: 1, ...(on ? { a: f('a'), c: f('c'), b: f('b') } : { c: f("C") }) };
    out.push([d.a, d.b, d.c, e.a, e.b, e.c].join());
  }
  return JSON.stringify(out) + log;
}
`, ['main']));

test('constants among them do not matter', t => compareStrings(t, `
interface D { a?: string; b?: string; c?: string; k: number }
export function main(): string {
  let log = ''; const f = (x: string): string => { log += x; return x + log.length; };
  const out: string[] = [];
  for (const on of [true, false]) {
    const d: D = { k: 1, ...(on ? { a: 'a', b: f('b') } : { b: f('B'), a: 'A' }), c: f('c') };
    const e: D = { k: 1, ...(on ? { a: f('a'), c: f('c') } : { b: f('B'), a: f('A') }) };
    out.push([d.a, d.b, d.c, e.a, e.b, e.c].join());
  }
  return JSON.stringify(out) + log;
}
`, ['main']));

test('two literals computing the same properties in different orders are refused', t => {
  const { write, compile } = workspace(t);
  write('entry.ts', `export function make(on: boolean, f: (x: string) => string): { a: string; b: string } {
  return { ...(on ? { a: f('a'), b: f('b') } : { b: f('b'), a: f('a') }) };
}`);
  const { status, stderr } = compile();
  assert.notEqual(status, 0);
  assert.match(stderr, /compute the same properties in another order/u);
});
