// util.inspect of records whose fields change (objects with identity), including ones
// that hold themselves, and of the shared collections they hold.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
import { inspect } from 'node:util';
type P = { n: number; name: string; note?: string; tags: string[]; extra?: number | null; seen: Set<number>; by: Map<string, number> };
export function changed(): string {
  const p: P = { name: 'a', n: 1, tags: [], seen: new Set(), by: new Map() };
  p.n++;
  p.tags.push('t');
  p.seen.add(3);
  p.by.set('k', 4);
  return inspect(p) + inspect([p, p]);
}
export function added(): string {
  const p: P = { n: 1, name: 'b', tags: ['q'], seen: new Set(), by: new Map() };
  const before = inspect(p);
  p.extra = null;
  p.note = 'later';
  return before + inspect(p);
}
type Node = { value: number; next?: Node; all: Node[] };
export function cycle(): string {
  const a: Node = { value: 1, all: [] };
  const b: Node = { value: 2, all: [] };
  a.next = b;
  const before = inspect(a);
  b.next = a;
  a.all.push(a, b);
  return before + inspect(a) + inspect([a, b]);
}
export function deep(): string {
  const root: Node = { value: 0, all: [] };
  let tail = root;
  for (let i = 1; i < 6; i++) { const next: Node = { value: i, all: [] }; tail.next = next; tail = next; }
  return inspect(root) + inspect(root, { depth: null });
}
export function main(): string { return [changed(), added(), cycle(), deep()].join('\\n'); }
`;

test('util.inspect of records whose fields change matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['main']);
});

test('optional fields of changed records, set to undefined, show as JavaScript does', async t => {
  await compareStrings(t, `
import { inspect } from 'node:util';
type P = { a?: number | undefined; b?: string | undefined; c: number; m?: { x: number } };
export function a(): string { const p: P = { a: 1, c: 2 }; p.b = 'b'; p.a = undefined; const s1 = JSON.stringify(p) + inspect(p); const s2 = JSON.stringify(p) + inspect(p); p.a = 5; return s1 + s2 + JSON.stringify(p) + inspect(p); }
export function b(): string { const p: P = { c: 1 }; p.m = { x: 1 }; p.c++; const q = { ...p }; p.m.x = 9; return JSON.stringify(q) + inspect(q) + JSON.stringify([p]); }
`, ['a', 'b']);
});
