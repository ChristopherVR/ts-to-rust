// `(groups[key] ??= []).push(x)` and other logical assignments used as values, where the target
// is read without running code: the assignment runs as a statement, then the target is read
// (src/binding-rewrite.mjs). Compared with Node.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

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
