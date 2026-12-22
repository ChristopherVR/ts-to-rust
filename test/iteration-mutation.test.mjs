// Changing a collection while a loop or callback method iterates it: JavaScript's iterators
// read the collection live, so compiled code shares such collections (docs/language/sharing.md).
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('for...of over an array the loop changes matches JavaScript', async t => {
  await compareStrings(t, `
type N = { id: number };
export function pushes(): string { const q = [1]; for (const x of q) { if (x < 5) q.push(x + 1); } return q.join(); }
export function removes(): string { const q = [1, 2, 3, 4]; for (const x of q) { if (x === 2) q.splice(0, 1); } return q.join(); }
export function popsAndShifts(): string {
  const q = [1, 2, 3];
  const seen: number[] = [];
  for (const x of q) { seen.push(x); q.pop(); q.push(x * 10); if (q.length > 3) break; q.shift(); }
  const xs = [1, 2];
  for (const x of xs) { if (x > 0) xs.pop(); }
  return q.join() + '|' + seen.join() + '|' + xs.join();
}
export function nested(): string { const q = [[1]]; for (const x of q) { if (q.length < 4) q.push([x.length, 2]); } return q.map(x => x.join()).join('|'); }
export function records(): string { const q: N[] = [{ id: 1 }]; for (const x of q) { if (x.id < 5) q.push({ id: x.id + 1 }); } return q.map(n => n.id).join(); }
export function reassigned(): string { let a = [1, 2]; const seen: number[] = []; for (const x of a) { seen.push(x); a = [9]; } return seen.join() + '|' + a.join(); }
export function fields(): string { const o = { items: [1, 2] }; for (const x of o.items) { if (o.items.length < 5) o.items.push(x); } return o.items.join(); }
export function dictionaryEntry(): string {
  const d: Record<string, number[]> = { a: [1] };
  const list = d['a']!;
  for (const v of list) { if (v < 3) list.push(v + 1); }
  return list.join() + d['a']!.length;
}
export function forEachArrays(): string {
  const xs = [[1], [2]];
  const seen: string[] = [];
  xs.forEach((x, i) => { seen.push(x.join()); xs[i] = [0]; });
  return seen.join() + '|' + xs.map(x => x.join()).join('|');
}
function grow(a: number[], limit: number): void { if (a.length < limit) a.push(a.length); }
export function throughCalls(): string { const a = [0]; let total = 0; for (const x of a) { total += x; grow(a, 6); } return a.join() + ':' + total; }
`, ['pushes', 'removes', 'popsAndShifts', 'nested', 'records', 'reassigned', 'fields', 'dictionaryEntry', 'forEachArrays', 'throughCalls']);
});

test('loops over a Map or Set the loop changes match JavaScript', async t => {
  await compareStrings(t, `
export function set(): string { const s = new Set([1]); for (const x of s) { if (x < 5) s.add(x + 1); } return [...s].join(); }
export function map(): string {
  const m = new Map([[1, 'a']]);
  for (const [k, v] of m) { if (k < 3) m.set(k + 1, v + 'a'); else m.delete(1); }
  return [...m].map(([k, v]) => k + v).join();
}
export function keys(): string {
  const m = new Map([['a', 1]]);
  for (const k of m.keys()) { if (k.length < 4) m.set(k + 'a', k.length); }
  const n = new Map([['a', 1], ['b', 2]]);
  for (const k of n.keys()) n.delete(k);
  return [...m].map(([k, v]) => k + v).join() + n.size;
}
export function deletes(): string {
  const s = new Set(['x']);
  for (const v of s) { s.delete(v); if (s.size < 1 && v.length < 3) s.add(v + 'y'); }
  return [...s].join();
}
export function forEach(): string {
  const m = new Map<string, number>([['a', 1]]);
  m.forEach((v, k) => { m.set(k, v + 1); });
  return [...m].map(([k, v]) => k + v).join();
}
function empty(x: Map<string, number>): void { x.clear(); }
export function cleared(): string {
  const m = new Map<string, number>([['a', 1], ['b', 2]]);
  const seen: string[] = [];
  for (const [k] of m) { seen.push(k); if (k) empty(m); }
  return seen.join() + m.size;
}
export function pairs(): string {
  const m = new Map<string, number>([['a', 1], ['b', 2]]);
  for (const pair of m) { m.forEach(() => {}); m.delete(pair[0]); }
  return String(m.size);
}
`, ['set', 'map', 'keys', 'deletes', 'forEach', 'cleared', 'pairs']);
});

test('a whole entry of a Map or Set the loop changes matches JavaScript', async t => {
  await compareStrings(t, `
export function map(): string {
  const m = new Map<string, number>([['a', 1]]);
  const seen: string[] = [];
  for (const entry of m) { seen.push(entry[0] + entry[1]); if (entry[1] < 4) m.set(entry[0] + 'a', entry[1] + 1); }
  return seen.join();
}
export function entries(): string {
  const s = new Set(['x']);
  const seen: string[] = [];
  for (const entry of s.entries()) { seen.push(entry[0] + entry[1]); s.delete(entry[0]); if (entry[1].length < 3) s.add(entry[0] + 'y'); }
  return seen.join() + s.size;
}
export function alias(): string { const m = new Map<string, number>([["a", 1]]); const n = m; const log: string[] = []; for (const e of m) { log.push(e[0]); if (m.size < 4) n.set(e[0] + "x", 1); } return log.join(); }
`, ['map', 'entries', 'alias']);
});

test('a loop over sort, reverse or fill of an array its body changes reads the array itself', async t => {
  await compareStrings(t, `
export function reversed(): string {
  const x = [3, 1, 2];
  let out = '';
  for (const v of x.reverse()) { out += v; if (x.length < 5) x.push(v); }
  return out + x.join();
}
export function sorted(): string {
  const x = [3, 1, 2];
  let out = '';
  for (const v of (x.sort().reverse())) { out += v; if (x.length < 5) x.push(v); }
  return out + x.join();
}
export function filled(): string {
  const x = [3, 1, 2];
  let out = '';
  for (const v of x.fill(0, 2)) { out += v; if (x.length < 5) x.push(v + 1); }
  return out + x.join();
}
export function callbacks(): string {
  const x = [3, 1, 2];
  let out = '';
  x.reverse().forEach(v => { out += v; if (x.length < 5) x.push(v); });
  const kept = x.sort().filter(v => { x[0] = x[0]! + 1; return v > 1; }).join();
  return out + kept + x.join();
}
`, ['reversed', 'sorted', 'filled', 'callbacks']);
});

test('a function changing an array its caller iterates matches JavaScript', async t => {
  await compareStrings(t, `
function add(xs: number[]): void { xs.push(xs.length); }
export function grown(): string {
  const xs = [1];
  let seen = '';
  for (const x of xs) { seen += x + ','; if (xs.length < 4) add(xs); }
  return seen + xs.join();
}
`, ['grown']);
});
