// Map<object, V> and Set<object>: keys of any kind of object, each found by its identity.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('records, arrays and equal objects as keys, copied and restored', t => compareStrings(t, `
interface Ink { d: string } interface Img { src: string; ink?: Ink }
class Alloc {
  readonly kept = new Map<object, string>(); private used = new Set<number>();
  checkpoint(): () => void { const used = new Set(this.used); const kept = new Map(this.kept); return () => { this.used = used; this.kept.clear(); for (const [ink, part] of kept) this.kept.set(ink, part); }; }
  use(n: number): number { this.used.add(n); return this.used.size; }
}
const moved = new WeakMap<Alloc, (i: Img) => string | undefined>();
export function main(): string {
  const a = new Alloc(); const i: Ink = { d: '1' }, j: Ink = { d: '1' }, img: Img = { src: 's', ink: i }, arr = [1];
  a.kept.set(i, 'i'); a.kept.set(img, 'img'); a.kept.set(arr, 'arr'); a.use(1);
  moved.set(a, x => a.kept.get(x));
  const back = a.checkpoint();
  const out = [a.kept.get(img.ink!), a.kept.has(j), a.kept.size, moved.get(a)?.(img), a.kept.get(arr)].map(String);
  a.kept.set(j, 'j'); a.kept.delete(i); a.kept.set(img, 'again'); out.push([...a.kept.values()].join(), String(a.use(2)));
  back(); out.push([...a.kept.values()].join(), String(a.kept.has(i)), String(a.kept.has(j)), String(a.use(3)));
  let same = ''; for (const [key, value] of a.kept) same += (key === i ? 'I' : key === img ? 'M' : '?') + value; out.push(same);
  a.kept.forEach((v, k) => out.push(v + (k === arr)));
  return out.join('|');
}
`, ['main']));

test('instances, members of a recursive union and collections in one Set', t => compareStrings(t, `
class Node1 { constructor(readonly id: number) {} }
interface Rec { a: number; next?: Rec }
type Shape = { kind: 'sq'; n: number; kids: Shape[] } | { kind: 'ci'; r: number; kids: Shape[] };
const seen = new Set<object>(); const names = new Map<object, { n: number }>();
function mark(o: object): number { seen.add(o); return seen.size; }
function nameOf(o: object): string { const known = names.get(o); if (known) { known.n++; return 'n' + known.n; } names.set(o, { n: names.size }); return 'new'; }
export function main(): string {
  const n = new Node1(1), m = new Node1(1); const r: Rec = { a: 1 }; const s: Shape = { kind: 'sq', n: 1, kids: [] }; const l = [1, 2], d: Record<string, number> = { q: 1 }, mp = new Map([[1, 2]]);
  const out: (string | number | boolean)[] = [mark(n), mark(m), mark(n), mark(r), mark(s), mark(l), mark(l)]; seen.add(d); seen.add(mp); seen.add(mp); out.push(seen.size);
  const gone = seen.delete(n), again = seen.delete(n); out.push(seen.has(r), seen.has({ a: 1 }), gone, again, seen.size);
  r.next = r; out.push(seen.has(r.next!), nameOf(r), nameOf(r), nameOf(n), nameOf(m), nameOf(r.next!), names.get(r)!.n);
  for (const key of seen) out.push(key === m, key === r, key === l, n === key);
  const big = new Map<object, number>([[n, 1], [r, 2], [n, 3]]); out.push(big.size, big.get(n) ?? -1, big.has(l));
  for (const k of big.keys()) out.push(typeof k); for (const [k, v] of big) { if (k === n) big.delete(k); out.push(v); } out.push(big.size);
  const copy = new Set(seen); copy.add({}); out.push(copy.size, seen.size); 
  l.push(3); out.push(seen.has(l)); d.z = 1; out.push(seen.has(d)); s.kids.push(s); out.push(seen.has(s.kids[0]!));
  return out.join();
}
`, ['main']));

test('keys given as object, errors and dates, and a shared map', t => compareStrings(t, `
class Reg { private m: Map<object, number> = new Map(); private last: object = []; put(o: object): number { this.last = o; const n = (this.m.get(o) ?? 0) + 1; this.m.set(o, n); return n; } drop(o: object): boolean { return this.m.delete(o); } lastKnown(): boolean { return this.m.has(this.last); } readonlyView(): ReadonlyMap<object, number> { return this.m; } }
interface P { x: number }
export function main(): string { const r = new Reg(); const a: P = { x: 1 }, b: P = { x: 1 }; const e = new Error('q'), d = new Date(5);
  const out = [r.put(a), r.put(b), r.put(a), r.put(r), r.put(e), r.put(e), r.put(d), r.put(d)].map(String); a.x = 3; out.push(String(r.put(a)), String(r.drop(b)), String(r.drop(b)), String(r.lastKnown()), String(r.readonlyView().get(a)), String(r.readonlyView().size)); return out.join(); }
`, ['main']));

test('a key kept as a plain object value is refused', t => rejects(t, [
  ['in an array', `
const names = new Map<object, string>();
export function main(): string { names.set({ a: 1 }, 'x'); const all = [...names.keys()]; return String(all.length); }`, /cannot become a dynamically typed value/u],
]));
