// Objects as Map keys and Set elements are compared by identity: records and arrays used that
// way become shared handles, and Dates are objects already.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('records as Map keys and Set elements match JavaScript', async t => {
  await compareStrings(t, `
type P = { x: number; y?: string };
export function grouping(): string {
  const points: P[] = [{ x: 1 }, { x: 1 }, { x: 2 }];
  const seen = new Set(points);
  const counts = new Map<P, number>();
  for (const p of points) counts.set(p, (counts.get(p) ?? 0) + p.x);
  return [seen.size, counts.size, counts.get(points[0]!)].join();
}
export function identity(): string {
  const visited = new Set<P>();
  const p: P = { x: 3 };
  visited.add(p); visited.add(p);
  const q: P = { x: 3 };
  const had = visited.has(q);
  const removed = visited.delete(p);
  return [had, removed, visited.has(p), visited.size].join();
}
function make(x: number): P { return { x }; }
export function graph(): string {
  const edges = new Map<P, P[]>();
  const root = make(0);
  edges.set(root, [make(1), make(2)]);
  edges.get(root)!.push(make(3));
  return edges.get(root)!.map(p => p.x).join() + [...edges.keys()].map(k => k.x).join();
}
export function changed(): string {
  const p: P = { x: 1 };
  const m = new Map<P, string>([[p, 'a']]);
  p.x = 5;
  const keys = [...m.keys()];
  return m.get(p)! + keys[0]!.x;
}
`, ['grouping', 'identity', 'graph', 'changed']);
});

test('arrays and Dates as Map keys and Set elements match JavaScript', async t => {
  await compareStrings(t, `
export function arrays(): string {
  const s = new Set<number[]>();
  const x = [1];
  s.add(x); s.add(x); s.add([1]);
  const m = new Map<string[], number>();
  const k = ['a'];
  m.set(k, 1); m.set(k, 2);
  k.push('b');
  return [s.size, s.has(x), s.has([1]), m.size, m.get(k)].join();
}
export function dates(): string {
  const d = new Date(0);
  const m = new Map<Date, number>();
  m.set(d, 1); m.set(new Date(0), 2);
  const s = new Set([d, d, new Date(0)]);
  return [m.size, m.get(d), m.has(new Date(0)), s.size].join();
}
`, ['arrays', 'dates']);
});
