// Compound assignments, increments and logical assignments of dictionary entries and of array
// elements held in class fields (src/keyed-updates.mjs). Compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const UPDATES = `
export function locals(): string {
  const o: Record<string, number> = { h: 1 };
  o['h']! += 2; o.h! += 1; o['h']!++; o.missing!++; o.n! -= 1;
  return JSON.stringify(o);
}
export function logical(): string {
  const o: Record<string, number> = {};
  for (const c of 'hello') { o[c] ??= 0; o[c]!++; }
  const k = 'l';
  o[k] ||= 9; o['z'] ||= 9; o['e'] &&= 100; o['q'] &&= 5;
  return JSON.stringify(o);
}
export function strings(): string {
  const s: Record<string, string> = {};
  s.a! += 'x'; s.a! += 1; s['b'] ??= 'y'; s['b']! += 'z';
  return JSON.stringify(s);
}
class Tally {
  counts: Record<string, number> = {};
  cells: number[] = [1, 2, 3];
  names: string[] = ['a'];
  add(w: string): void { this.counts[w] ??= 0; this.counts[w]!++; this.counts['all'] = (this.counts['all'] ?? 0) + 1; }
  bump(i: number): void { this.cells[i]! += 10; this.cells[0]!++; this.cells[i]! **= 3; this.names[0]! += 'b'; }
}
export function fields(): string {
  const t = new Tally();
  t.add('a'); t.add('b'); t.add('a'); t.bump(2);
  return JSON.stringify(t.counts) + t.cells.join() + t.names.join();
}
const CACHE: Record<string, number> = {};
export function state(): string {
  CACHE['q'] ??= 1; CACHE['q']! += 5; CACHE.r ||= 2; CACHE.r!++;
  return JSON.stringify(CACHE);
}
export function numbered(): string {
  const o: Record<number, number> = {};
  let n = 0;
  o[n++] ??= 5;
  o[n++]! += 1;
  o[1]! **= 2;
  return Object.keys(o).join() + ';' + Object.values(o).join() + ';' + n + JSON.stringify(o);
}
export function order(): string {
  // The key runs once, then the entry is read, then the value runs.
  const log: string[] = [];
  const o: Record<string, number> = { a: 1 };
  const key = (): string => { log.push('key'); return 'a'; };
  const value = (): number => { log.push('value'); return 2; };
  o[key()]! += value();
  o[key()] ??= value();
  o[key()] ||= value();
  o[key()] &&= value();
  return log.join() + JSON.stringify(o);
}
`;

test('entry updates match Node', t => compareStrings(t, UPDATES,
  ['locals', 'logical', 'strings', 'fields', 'state', 'numbered', 'order']));

const SHARED = `
export function aliased(): string {
  const m: Record<string, number> = {};
  const alias = m;
  alias.y ??= 4; alias['y']! *= 3; m['x'] ??= 1; m['x']!++;
  return JSON.stringify(m) + String(alias['x']);
}
`;

test('shared dictionary entry updates match Node', t => compareStrings(t, SHARED, ['aliased']));

test('entry updates that may lose the dictionary fail', t => rejects(t, [
  ['a value that replaces the field', 'class C { d: Record<string, number> = {}; reset(): number { this.d = {}; return 1; } f(): void { this.d.a! += this.reset(); } }'
    + ' export function g(): string { new C().f(); return \'\'; }', /cannot replace the collection that holds it/u],
]));
