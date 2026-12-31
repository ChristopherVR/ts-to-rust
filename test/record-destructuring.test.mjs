import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Record destructuring, nested optional reads narrowed by a type predicate, and Math.min/max
// over a spread array (a fold with JavaScript's NaN and signed-zero rules).
const SOURCE = `
interface Size { width: number; height: number }
interface Options { size?: Size; label: string }
interface Box { x: number; y: number; width: number; tags: string[] }
interface Bounds { minX: number; maxX: number }

function sized(options: Options | undefined): options is Options & { size: Size } {
  return options?.size !== undefined;
}

function bounds(boxes: readonly Box[], options?: Options): Bounds | null {
  if (sized(options)) return { minX: 0, maxX: options.size.width };
  if (boxes.length < 2) return null;
  return { minX: Math.min(...boxes.map(b => b.x)), maxX: Math.max(...boxes.map(b => b.x + b.width)) };
}

function describe(boxes: readonly Box[], options?: Options): string {
  const found = bounds(boxes, options);
  if (!found) return 'none';
  const { minX, maxX: right } = found;
  return minX + '..' + right;
}

export function run(): string {
  const boxes: Box[] = [{ x: 3, y: 0, width: 2, tags: ['a'] }, { x: -0, y: 1, width: 4, tags: [] }, { x: 0, y: 2, width: 1, tags: ['b', 'c'] }];
  const { x, y: row } = boxes[2]!;
  const none: number[] = [];
  const extremes = [Math.min(...none), Math.max(...none), Math.min(...[0, -0]), Math.max(...[-0, 0]), Math.min(...[1, NaN, 0])];
  return [describe(boxes), describe(boxes.slice(0, 1)), describe(boxes, { size: { width: 9, height: 1 }, label: 'l' }),
    String(1 / Math.min(...boxes.map(b => b.x))), String(x), String(row), extremes.join(',')].join(' ');
}
`;

test('record destructuring and Math extrema over spreads match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['run']);
});

// The rest of an object whose fields change holds their values at that moment and shares its
// objects, as a spread of it does.
test('object rest of an object whose fields change: a nested object changed after the rest was taken', t => compareStrings(t, `
interface Edge { left: number; right: number }
interface Poly { points: readonly { x: number; y: number }[]; traced?: true }
interface Place { wrap: string; behind?: boolean; edge?: Edge; poly?: Poly; n?: number }
function bump(p: Place): void { p.n = (p.n ?? 0) + 1; }
function change(p: Place, wrap: string): Place {
  const { behind: _b, ...kept } = p;
  if (wrap === 'behind') return { ...kept, wrap: 'none', behind: true };
  return { ...kept, wrap };
}
function grow(e: Edge): void { e.left += 10; }
export function main(): string {
  const p: Place = { wrap: 'a', behind: true, edge: { left: 1, right: 2 }, poly: { points: [{ x: 1, y: 2 }] } };
  bump(p);
  const q = change(p, 'square');
  const r = change(p, 'behind');
  bump(q);
  if (p.edge) grow(p.edge);
  return JSON.stringify([p, q, r]) + (p.edge === q.edge) + (p.poly === r.poly);
}
`, ['main']));

test('object rest of an object whose fields change: a nested object replaced after the rest was taken', t => compareStrings(t, `
interface Edge { left: number; right: number }
interface Poly { points: readonly { x: number; y: number }[]; traced?: true }
interface Place { wrap: string; behind?: boolean; edge?: Edge; poly?: Poly; n?: number }
function bump(p: Place): void { p.n = (p.n ?? 0) + 1; }
function change(p: Place, wrap: string): Place {
  const { behind: _b, ...kept } = p;
  if (wrap === 'behind') return { ...kept, wrap: 'none', behind: true };
  return { ...kept, wrap };
}
export function main(): string {
  const p: Place = { wrap: 'a', behind: true, edge: { left: 1, right: 2 }, poly: { points: [{ x: 1, y: 2 }] } };
  bump(p);
  const q = change(p, 'square');
  bump(q);
  p.edge = { left: 5, right: 6 };
  return JSON.stringify([p, q, change(p, 'behind')]);
}
`, ['main']));

test('object rest of an object whose fields change: functions, nullable objects and arrays inside objects', t => compareStrings(t, `
interface Poly { points: number[]; at: { x: number } }
interface Place { wrap: string; poly?: Poly; near: Poly | null; run?: ((n: number) => number) | undefined; tag: string | number; n: number }
function bump(p: Place): void { p.n += 1; }
function keep(p: Place): Omit<Place, 'wrap'> { const { wrap: _w, ...kept } = p; return kept; }
function push(p: Poly | undefined): void { if (p) p.points.push(9); }
function stop(p: Place): void { p.run = undefined; }
function show(p: Poly | null | undefined): string { return p ? p.points.join('+') + '@' + p.at.x : p === null ? 'null' : 'undefined'; }
export function main(): string {
  let base = 1;
  const p: Place = { wrap: 'a', poly: { points: [1], at: { x: 1 } }, near: null, run: n => n + base, tag: 'k', n: 0 };
  bump(p);
  const k = keep(p);
  k.n += 5;
  push(p.poly);
  push(k.poly);
  base = 100;
  p.near = { points: [], at: { x: 3 } };
  const again = keep(p);
  p.near.at.x = 8;
  const { n, ...inner } = again;
  stop(p);
  return [show(p.poly), show(p.near), p.n, show(k.poly), show(k.near), k.n, show(again.poly), show(again.near), again.n, show(inner.poly), show(inner.near), inner.tag].join() + n + k.run?.(1) + p.run?.(1) + (k.poly === p.poly) + (again.near === p.near) + (k.near === null) + Object.keys(keep(p)).join();
}
`, ['main']));

test('object rest of an object whose fields change: arrays and dictionaries of objects, taken in a loop', t => compareStrings(t, `
interface Edge { left: number }
interface Place { wrap: string; edges: Edge[]; by: Record<string, Edge>; one: Edge; n: number }
function set(p: Place, n: number): void { p.n = n; }
export function main(): string {
  const shared: Edge = { left: 1 };
  const p: Place = { wrap: 'a', edges: [shared], by: { k: shared }, one: shared, n: 0 };
  const out: string[] = [];
  for (const wrap of ['x', 'y']) {
    const { wrap: old, ...rest } = p;
    set(p, p.n + 1);
    rest.n = 50;
    rest.edges.push({ left: p.n });
    rest.by[wrap] = { left: 7 };
    out.push(old + JSON.stringify(rest) + JSON.stringify(p) + (rest.one === shared) + (rest.edges === p.edges));
  }
  shared.left = 3;
  return out.join('|') + JSON.stringify(p);
}
`, ['main']));
