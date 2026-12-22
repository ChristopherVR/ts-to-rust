// `(groups[key] ??= []).push(x)` and other logical assignments used as values, where the target
// is read without running code: the assignment runs as a statement, then the target is read
// (src/binding-rewrite.mjs). Compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const GROUPS = `
class Bus {
  private handlers: Record<string, string[]> = {};
  on(e: string, h: string): void { (this.handlers[e] ||= []).push(h); }
  emit(e: string): string { return (this.handlers[e] ?? []).join(); }
}
export function bus(): string { const b = new Bus(); b.on('a', '1'); b.on('a', '2'); return b.emit('a') + b.emit('b'); }
export function grouped(): string {
  const inventory: Record<string, string[]> = {};
  const add = (category: string, item: string) => { (inventory[category] ??= []).push(item); };
  add('fruit', 'apple'); add('veg', 'leek'); add('fruit', 'fig');
  return JSON.stringify(inventory) + Object.keys(inventory).length;
}
let seen = '';
function item(x: string): string { seen += x; return x; }
export function branch(): string {
  const lists: Record<string, string[]> = {};
  const key = 'k';
  if (seen === '') (lists[key] ??= []).push(item('a'), item('b'));
  if (seen === '') (lists[key] ??= []).push(item('c'));
  const list = (lists[key] ||= ['z']);
  list.push('d');
  return lists[key]!.join() + seen;
}
export function scalar(): string {
  const counts: Record<string, number> = { b: 0 };
  const a = (counts['a'] ??= 5);
  const b = (counts['b'] ||= 7);
  let list: number[] | undefined;
  (list ??= []).push(1);
  (list ??= [2]).push(3);
  return [a, b, counts['a'], counts['b'], list.join()].join(' ');
}
`;

test('logical assignments used as values match Node', t => compareStrings(t, GROUPS, ['bus', 'grouped', 'branch', 'scalar']));

// The value replaces what the target's path goes through: JavaScript assigns the old place.
const MOVED = `
class Node { next: Node | undefined; v = 0; constructor(v: number) { this.v = v; } }
export function path(): string {
  let cur = new Node(1);
  const first = cur;
  const mk = (): Node => { const n = new Node(2); cur = n; return n; };
  const r = (cur.next ??= mk());
  return [r.v, first.next?.v ?? -1, cur.next?.v ?? 0].join();
}
class Table {
  rows: Record<string, number[]> = {};
  row(k: string): number[] { return (this.rows[k] ??= this.fresh()); }
  private fresh(): number[] { this.rows['made'] = [1]; return []; }
}
export function table(): string {
  const t = new Table();
  t.row('a').push(4);
  t.row('a').push(5);
  const counts: Record<string, number> = {};
  const made = (k: string): number => { return (counts[k] ||= k.length); };
  return JSON.stringify(t.rows) + made('abc') + made('abc');
}
`;

test('a value that changes the path of its target matches Node', t => compareStrings(t, MOVED, ['path', 'table']));

test('logical assignments whose target cannot be read back fail', t => rejects(t, [
  ['a typed array converts the value', 'export function f(): number { const u = new Uint8Array(1); const r = (u[0] ||= 300); return r; }', /unsupported binary operator|assignment requires/u],
  ['a returned element of a typed array', 'export function f(): number { const u = new Float32Array(1); return (u[0] ||= 0.1); }', /unsupported binary operator|assignment requires/u],
]));
