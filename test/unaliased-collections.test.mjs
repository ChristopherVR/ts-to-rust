import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';

// Where the value model would copy a collection JavaScript shares, the copy is exact when the
// whole-program alias analysis (src/aliases.mjs) proves that no code changes, or compares by
// identity, anything the collection may be: then the kind stays owned instead of becoming shared
// handles. Collections nothing changes, stored and still used, aliased by a choice, read from a
// field, or passed to a callee that keeps them.
const UNALIASED = `interface Group { ids: number[] }
function keep(list: number[], into: Group[]): void { into.push({ ids: list }); }
export function main(): string {
  const xs = [3, 1, 2];
  const groups: number[][] = [];
  const total = xs.length;
  groups.push(xs);
  const seen = new Set<string>(['a', 'b']);
  const sets: Set<string>[] = [seen, seen];
  const weights = new Map<string, number>([['x', 1]]);
  const tables = [weights];
  const kept: Group[] = [];
  const size = sets.length;
  keep(xs, kept);
  const ids = kept[0]!.ids;
  return groups[0]!.join(',') + '|' + total + '|' + size + '|' + seen.size + '|' + (tables[0]!.get('x') ?? 0)
    + '|' + weights.size + '|' + ids.join(',');
}
export function pick(): string {
  const out: string[] = [];
  for (const onA of [true, false]) {
    const augA = [1, 2];
    const augB = [3];
    const aug = onA ? augA : augB;
    out.push(aug.join(',') + ':' + augA.length);
  }
  return out.join(' ');
}`;

test('collections nothing changes or compares are copied and match JavaScript', async t => {
  await compareStrings(t, UNALIASED, ['main', 'pick']);
  // No kind is shared: every collection keeps the owned representation.
  const { write, compile, read } = workspace(t);
  write('entry.ts', UNALIASED);
  success(compile());
  assert.doesNotMatch(read('generated.rs'), /Shared(Array|Map|Set|Dict)\d/u);
});

// A collection changed through an alias, or compared by identity, is shared as JavaScript shares
// it (its kind becomes handles), and still matches JavaScript.
const ALIASED = `export function changed(): string {
  const augA = [1, 2];
  const augB = [3];
  const aug = augA.length > 1 ? augA : augB;
  aug.push(7);
  return aug.join(',') + '|' + augA.join(',');
}
export function compared(): string {
  const xs = [1, 2];
  const u = [xs];
  return String(u[0] === xs) + xs.length;
}`;

test('collections changed through an alias or compared by identity are shared and match JavaScript', async t => {
  await compareStrings(t, ALIASED, ['changed', 'compared']);
  const { write, compile, read } = workspace(t);
  write('entry.ts', ALIASED);
  success(compile());
  assert.match(read('generated.rs'), /SharedArray\d/u);
});
