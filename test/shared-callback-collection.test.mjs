// The collection argument of a callback over a shared array, Map or Set is the collection
// itself: changes through it are seen by the iteration and by every other name.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
export function mapEntries(): string {
  const m = new Map<number, number>([[1, 2], [3, 4]]);
  let out = '';
  m.forEach((v, k, map) => { if (k === 1) map.set(5, 6); if (k === 3) map.delete(1); out += k + ':' + v + ','; });
  return out + m.size;
}
export function mapAlias(): string {
  const m = new Map<number, number>([[1, 2], [3, 4]]);
  const n = m;
  let out = '';
  n.forEach((v, k, map) => { out += k + ':' + v + ':' + map.size + ','; });
  return out + m.size;
}
export function setGrows(): string {
  const s = new Set<number>([1]);
  const t = s;
  let out = '';
  t.forEach((v, k, set) => { if (v < 4) set.add(v + 1); out += v + '/' + k + ':' + set.size + ','; });
  return out + s.size;
}
export function arrayAlias(): string {
  const xs = [1, 2];
  const ys = xs;
  let out = '';
  ys.forEach((v, i, arr) => { out += v + ':' + arr.length + ','; if (i === 1) arr[0] = 9; });
  ys.push(3);
  const some = ys.some((v, i, arr) => v === arr.length);
  return out + xs.join() + some;
}
export function arrayReads(): string {
  const xs = [1, 2, 1];
  const ys = xs;
  ys.push(2);
  const unique = ys.filter((v, i, arr) => arr.indexOf(v) === i).join();
  const total = ys.reduce((sum, v, i, arr) => sum + arr[i]!, 0);
  return unique + total + xs.length;
}
export function main(): string { return [mapEntries(), mapAlias(), setGrows(), arrayAlias(), arrayReads()].join('|'); }
`;

test('the collection argument of a callback over a shared collection is that collection', async t => {
  await compareStrings(t, SOURCE, ['main']);
});

test('deleting through the collection argument of an unshared Map matches JavaScript', async t => {
  await compareStrings(t, `
export function main(): string {
  const m = new Map<string, number>([['a', 1], ['b', 2], ['c', 3]]);
  let seen = '';
  m.forEach((v, k, all) => { seen += k; all.delete(k === 'a' ? 'b' : k); });
  const s = new Set<string>(["a"]);
  s.forEach((v, again, all) => { all.add(again); seen += v; });
  return seen + m.size + s.size;
}
`, ['main']);
});
