import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A nested function declaration that changes a Uint8Array, array or Map parameter: the
// argument is lent to it (`&mut`), so each call changes the caller's collection in place, as
// JavaScript shares it (ole2's `copySector(sector, target, at, want)` inside its parser).
test('nested functions that change their parameters match JavaScript', async t => {
  await compareStrings(t, `
export function main(): string {
  const data = Uint8Array.of(1, 2, 3, 4, 5, 6);
  const seen: number[] = [];
  function copyPart(start: number, target: Uint8Array, at: number, want: number): void {
    if (start + want > data.length) throw new Error('part ' + start + ' past ' + data.length);
    target.set(data.subarray(start, start + want), at);
  }
  function note(list: number[], value: number): void {
    list.push(value);
    list[0] = list.length;
  }
  function count(counts: Map<string, number>, key: string): void {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const out = new Uint8Array(4);
  copyPart(2, out, 1, 2);
  copyPart(0, out, 0, 1);
  note(seen, 7);
  note(seen, 8);
  const counts = new Map<string, number>();
  count(counts, 'a');
  count(counts, 'a');
  count(counts, 'b');
  let error = '';
  try {
    copyPart(5, out, 0, 3);
  } catch (e) {
    error = (e as Error).message;
  }
  return [out.join(','), seen.join(','), [...counts.values()].join(','), error].join('|');
}
`, ['main']);
});

test('nested functions given the collection they also read match JavaScript', async t => {
  await compareStrings(t, `
export function bytes(): string {
  const data = Uint8Array.of(1, 2, 3);
  function bump(target: Uint8Array): void {
    target[0] = data[1]! + 1;
    data[1] = target[0]! + data[2]!;
  }
  bump(data);
  const other = new Uint8Array(2);
  bump(other);
  return data.join(',') + '|' + other.join(',');
}
export function lists(): string {
  const xs: number[] = [1, 2];
  const add = (ys: number[]): void => { ys.push(xs.length); xs.push(9); };
  add(xs);
  const other: number[] = [];
  add(other);
  xs.push(4);
  add(xs);
  return xs.join() + '|' + other.join();
}
`, ['bytes', 'lists']);
});

test('nested functions that change their parameters fail closed', t => {
  rejects(t, [
    ['used as a value', `export function main(): number {
  function grow(list: number[]): void { list.push(1); }
  const fns = [grow];
  const xs: number[] = [];
  fns[0]!(xs);
  return xs.length;
}`, /a closure for a function type whose functions change a parameter is unsupported/u],
  ]);
});
