import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
type Pt = readonly [number, number];
type Op = readonly [wordIndex: number, shift: number, addConst: number];
const OPS: readonly Op[] = [[0, 3, 7], [1, 7, 11], [2, 0, -1]];

function show(p: Pt): string { return p[0] + ',' + p[1]; }

export function tuples(): string {
  const pts: Pt[] = [[1, 2], [3, 4], [-0.5, 8]];
  let total = 0;
  for (const [k, s, c] of OPS) total += k * 100 + s * 10 + c;
  for (const [x, y] of pts) total += x * y;
  const [a, b] = pts[1]!;
  const [, last] = OPS[2]!;
  const first = OPS[0]![2];
  return pts.map(show).join(' ') + ' ' + total + ' ' + (a + b) + ' ' + last + ' ' + first;
}

const SITES: readonly (readonly [string, number])[] = [['top', 0], ['right', 90], ['left', -90]];
type Entry = [name: string, weight: number, keep: boolean];

function weigh(entry: Entry): string { return entry[0] + '=' + (entry[2] ? entry[1] * 2 : 0); }

function make(name: string, weight: number): Entry { return [name, weight, weight > 0]; }

export function mixed(): string {
  const parts: string[] = [];
  for (const [name, angle] of SITES) parts.push(name + '@' + angle);
  const entries: Entry[] = [make('a', 2), make('b', -1), ['c', 0.5, true]];
  parts.push(entries.map(weigh).join(','));
  const [label, , flag] = entries[2]!;
  const pair = ['x', 1] as const;
  parts.push(label + flag + pair[0] + pair[1] + SITES[1]![1]);
  const sorted = [...SITES].sort((p, q) => p[1] - q[1]).map(site => site[0]);
  parts.push(sorted.join(''));
  return parts.join(' ');
}

// Two tuple types with the same length.
function flip(pair: readonly [string, number]): [number, string] { return [pair[1], pair[0]]; }

export function flipped(): string {
  const [n, s] = flip(['k', 3]);
  return s + n + SITES[2]![0];
}
`;


test('tuple element reads by literal index, and destructuring in declarations and for...of', async t => {
  await compareStrings(t, SOURCE, ['tuples', 'mixed', 'flipped']);
});

test('tuple pop and mutable tuple destructuring fail closed', async t => {
  await rejects(t, [
    ['pop of a tuple', 'export function f(): number { const p: [number, number] = [1, 2]; p.pop(); return p[1]; }',
      /pop of a tuple is unsupported/u],
    ['let destructuring in for...of', 'export function f(): number { let t = 0; const pairs: [number, number][] = [[1, 2]]; for (let [a] of pairs) { a += 1; t += a; } return t; }',
      /must be const/u],
  ]);
});
