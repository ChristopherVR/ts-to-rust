import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A function that only serializes or tests an `unknown` parameter takes a record as it is,
// with the Dates, Maps, Sets, tuples and dictionaries it holds.
const SERIALIZED = `
interface R { when: Date; tags: Set<string>; m: Map<string, number>; pair: [number, string]; d: Record<string, number> }
const out: string[] = [];
function log(msg: string, data: unknown): void { out.push(msg + JSON.stringify(data) + typeof data); }
function show(x: unknown): string { return JSON.stringify(x); }
function wrap(x: unknown): string { return show(x); }
export function a(): string {
  const r: R = { when: new Date(0), tags: new Set(['a']), m: new Map([['k', 1]]), pair: [1, 'p'], d: { z: 2 } };
  log('r', r);
  log('again', r);
  return out.join(';') + r.tags.size + r.when.getTime();
}
export function b(): string {
  const r = { when: new Date(86400000), name: 'n' };
  return wrap({ name: r.name }) + show(r) + r.name + show(r);
}
export function c(): string {
  const r = { when: new Date(5), items: [{ at: new Date(6) }], missing: undefined as string | undefined, none: null as number | null };
  return show(r) + r.items.length;
}
`;

test('records with Dates, Maps and Sets are serialized through unknown parameters', t =>
  compareStrings(t, SERIALIZED, ['a', 'b', 'c']));
