// JSON.stringify of records whose fields change (objects with identity) and of the shared
// collections they hold.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('JSON.stringify of records whose fields change matches JavaScript', async t => {
  await compareStrings(t, `
type P = { n: number; name: string; note?: string; tags: string[]; extra?: number | null };
export function changed(): string {
  const p: P = { name: 'a', n: 1, tags: [] };
  p.n++;
  p.tags.push('t');
  return JSON.stringify(p) + JSON.stringify([p, p]) + JSON.stringify(p, null, 2);
}
export function added(): string {
  const p: P = { n: 1, name: 'b', tags: ['q'] };
  const before = JSON.stringify(p);
  p.extra = null;
  p.note = 'later';
  const list = [p];
  for (const item of list) item.n += 10;
  return before + JSON.stringify({ items: list, count: list.length }) + JSON.stringify(p);
}
`, ['changed', 'added']);
});

test('JSON.stringify of recursive records whose fields change matches JavaScript', async t => {
  await compareStrings(t, `
type Node = { value: number; children: Node[] };
export function nodes(): string {
  const root: Node = { value: 1, children: [] };
  const kid: Node = { value: 2, children: [] };
  root.children.push(kid);
  kid.children.push({ value: 3, children: [] });
  kid.value = 20;
  return JSON.stringify(root) + JSON.stringify([kid, root]);
}
type Tree = { left?: Tree; right?: Tree; v: number };
function insert(t: Tree, v: number): void {
  if (v < t.v) { if (t.left) insert(t.left, v); else t.left = { v }; }
  else { if (t.right) insert(t.right, v); else t.right = { v }; }
}
export function tree(): string {
  const t: Tree = { v: 5 };
  for (const v of [3, 8, 1]) insert(t, v);
  return JSON.stringify(t);
}
`, ['nodes', 'tree']);
});

const AS_UNKNOWN = `
function show(x: unknown): string { return JSON.stringify(x); }
export function argument(): string {
  const r = { n: 1 };
  r.n++;
  return show(r) + r.n;
}
`;

test('a changing record passed as unknown is written without a warning', t => compareStrings(t, AS_UNKNOWN, ['argument']));
