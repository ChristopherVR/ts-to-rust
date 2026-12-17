// Arrays with holes (src/holes.mjs): literals with elisions, `new Array(n)` without a fill,
// writes past the end, `length` assignments and `delete`, and the callback methods that skip
// holes; `map` and the find family over a shared array their callback changes, and callbacks
// that change it and take it as their third argument. Compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const HOLES = `
export function literal(): string {
  const a = [1, , 3];
  const parts: string[] = [];
  a.forEach((x, i) => { parts.push(i + ':' + x); });
  return [String(a.length), a.join(), parts.join(' '), String(1 in a), String(0 in a), String(Object.hasOwn(a, 2)), String(a[1] === undefined), JSON.stringify(a)].join('|');
}
export function grown(): string {
  const a: number[] = [];
  a[a.length + 2] = 5;
  a.push(7);
  const m = a.map(x => x * 2);
  let t = 0;
  for (const x of a) t += x ?? 100;
  return [String(a.length), a.join('-'), m.join('-'), String(0 in m), String(2 in m), String(t), a.filter(x => x > 0).join(), String(a.some(x => x === undefined)), String(a.every(x => x > 0)), String(a.reduce((acc, x) => acc + x, 0)), String(a.indexOf(7)), String(a.includes(5)), String(a.lastIndexOf(5))].join('|');
}
export function lengths(): string {
  const a = new Array<number>(4);
  a[1] = 10;
  const before = a.length;
  a.length = 2;
  const mid = a.join();
  a.length = 5;
  let r = '';
  try { a.length = -1; } catch (e) { r = (e as Error).name + ':' + (e as Error).message; }
  delete a[1];
  return [String(before), mid, String(a.length), a.join(), r, String(1 in a), JSON.stringify(a)].join('|');
}
export function sorted(): string {
  const a = [5, , 1, , 3];
  a.sort();
  const b = [5, , 1, , 30];
  b.sort((x, y) => y! - x!);
  return [String(a.length), JSON.stringify(a), String(3 in a), JSON.stringify(b)].join('|');
}
interface P { name: string; n: number }
export function strings(): string {
  const a = ['b', , 'a'];
  a[5] = 'c';
  const lens = a.map((x, i) => x!.length + i);
  const keys: string[] = [];
  for (const k of a.keys()) keys.push(String(k));
  const ents: string[] = [];
  for (const [i, v] of a.entries()) ents.push(i + '=' + (v ?? 'u'));
  const spread = [...a];
  const from = Array.from(a);
  a.sort();
  return [a.join('/'), lens.join('/'), keys.join(), ents.join(), String(spread.length), String(spread[1]), String(from.length), String(a.indexOf('c')), String(a.includes('z')), String(a.at(-1)), String(a.findIndex(x => x === undefined)), String(a.findIndex(x => x !== undefined)), JSON.stringify(a)].join('|');
}
export function records(): string {
  const ps = new Array<P>(3);
  ps[1] = { name: 'x', n: 2 };
  const names = ps.map(p => p.name + p.n);
  let count = 0;
  ps.forEach(p => { count += p.n; });
  const popped = ps.pop();
  return [String(names.length), names.join(), String(count), String(popped === undefined), String(ps.length), String(1 in names)].join('|');
}
export function chained(): string {
  const a = [1, , 3, , 5];
  const b = a.map(x => x! * 10);
  const c = b.map(x => x + 1);
  delete c[0];
  const r = c.reduceRight((acc, x, i) => acc + i + ':' + x + ' ', '');
  const nan = [NaN, , 0];
  return [c.join(), r, String(c.filter(x => x > 0).length), String(nan.includes(NaN)), String(nan.indexOf(NaN)), String(nan.includes(-0)), String(nan.lastIndexOf(0))].join('|');
}
export function closures(): string {
  const a = [1, , 3];
  const read = (i: number): string => String(a[i]);
  const parts: string[] = [];
  for (let i = 0; i < a.length; i++) parts.push(read(i) + (i in a ? '+' : '-'));
  return parts.join();
}
export function skips(): string {
  const items: number[] = new Array(3);
  for (let i = 0; i < 3; i++) { if (i === 1) continue; items[i] = i; }
  return String(items.length) + '|' + items.join() + '|' + String(1 in items);
}
export function invalid(): string {
  let r = 'none';
  try {
    const n = -1;
    const a = new Array<number>(n);
    r = String(a.length);
  } catch (e) { r = (e as Error).name; }
  return r;
}
export function strs(): string {
  const words: string[] = [];
  words[3] = 'd';
  words[1] = 'b';
  const up = words.map(w => w.toUpperCase());
  const total = words.reduce((acc, w) => acc + w.length, 0);
  const joined = words.flatMap(w => [w, w]).join('');
  let visits = 0;
  words.forEach(() => { visits++; });
  return [up.join(), String(total), joined, String(visits), String(words.some(w => w === 'b')), String(words.every(w => w.length === 1)), JSON.stringify(up)].join('|');
}
export function truncate(): string {
  const a = [1, 2, 3, 4, 5];
  a.length = 2;
  a.push(9);
  a.length = 4;
  const f = a.filter(() => true);
  return a.join() + '|' + f.join() + '|' + String(a.at(3)) + '|' + String(a.pop()) + '|' + String(a.length);
}
`;

test('holes read as undefined, are not own elements and are skipped by the methods that skip them', async t => {
  await compareStrings(t, HOLES, ['literal', 'grown', 'lengths', 'sorted', 'strings', 'records', 'chained', 'closures', 'skips',
    'invalid', 'strs', 'truncate']);
});

const LIVE = `
export function liveMap(): string {
  const xs = [1, 2, 3, 4];
  const alias = xs;
  const m = xs.map((x, i) => { if (i === 0) alias.pop(); return x * 2; });
  return m.join() + '|' + String(m.length) + '|' + String(3 in m) + '|' + JSON.stringify(m);
}
export function liveFind(): string {
  const xs = [1, 2, 3, 4];
  const alias = xs;
  const seen: string[] = [];
  const found = xs.find((x: number | undefined, i) => { if (i === 0) alias.length = 2; seen.push(String(x)); return false; });
  const idx = xs.findIndex((x: number | undefined, i) => { alias.push(9); return x === undefined; });
  const last = xs.findIndex((x: number | undefined, i) => { alias.shift(); return x === undefined; });
  return seen.join() + '|' + String(found) + '|' + String(idx) + '|' + String(last) + '|' + xs.join();
}
export function third(): string {
  const xs = [1, 2, 3];
  const alias = xs;
  const seen: string[] = [];
  xs.forEach((x, i, all) => { if (i === 0) alias.pop(); seen.push(x + '/' + all.length); });
  const kept = xs.filter((x, i, all) => { alias.push(i); return all.length > 3; });
  return seen.join() + '|' + kept.join() + '|' + xs.join();
}
export function thirdMap(): string {
  const xs = [1, 2, 3];
  const alias = xs;
  const m = xs.map((x, i, all) => { alias.pop(); return x + all.length; });
  return m.join() + '|' + String(m.length);
}
function bump(xs: number[]): number { xs.forEach((x, i, all) => { all[i] = x + 1; }); return xs.length; }
export function bumped(): string {
  const a = [1, 2, 3];
  const n = bump(a);
  return a.join() + '|' + String(n);
}
`;

test('map and find over a shared array their callback changes, and callbacks taking it, follow the specification', async t => {
  await compareStrings(t, LIVE, ['liveMap', 'liveFind', 'third', 'thirdMap', 'bumped']);
});

test('arrays with holes outside the exact forms fail at conversion', async t => {
  const holey = 'const a: number[] = []; a[a.length + 1] = 2;';
  await rejects(t, [
    ['passed to a function', `function f(x: number[]): string { return x.join(); }\nexport function g(): string { ${holey} return f(a); }`,
      /an array that may have holes \(a write past the end\) can only be indexed/u],
    ['returned', `export function g(): number[] { ${holey} return a; }`, /cannot be passed, stored, returned/u],
    ['compound element write', `export function g(): string { ${holey} a[1]! += 1; return a.join(); }`, /cannot take a compound assignment/u],
    ['stored undefined', 'export function g(): string { const a = [1, , 2]; a.push(undefined); return a.join(); }', /cannot store undefined/u],
    ['find over defined elements', `export function g(): string { ${holey} return String(a.find((x) => x > 1)); }`,
      /find visits the holes of an array as undefined/u],
    ['array argument', `export function g(): string { ${holey} return a.map((x, i, all) => all.length).join(); }`,
      /cannot take the array as an argument/u],
    ['sorted as a value', 'export function g(): string { const a = [3, , 1]; return a.sort().join(); }', /can be sorted only as a statement/u],
    ['assigned again', 'export function g(): string { let a = [3, , 1]; a = [1]; return a.join(); }', /cannot be assigned again/u],
    ['spread into a dense array', `export function g(): string { ${holey} const b: number[] = [...a]; return b.join(); }`, /unsupported/u],
  ]);
});
