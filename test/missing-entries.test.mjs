// Entries of arrays and dictionaries that are not there, whatever their types say: a test or a fallback
// sees that (`if (!groups[key]) groups[key] = []`).
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
type Day = 'mon' | 'tue' | 'wed';
const DAYS: Day[] = ['mon', 'tue', 'wed'];
interface Bucket { items: string[]; n: number }
function groupBy<T, K extends string>(items: T[], key: (item: T) => K): Record<K, T[]> {
  return items.reduce((groups, item) => { const k = key(item); (groups[k] = groups[k] || []).push(item); return groups; }, {} as Record<K, T[]>);
}
export function grouped(): string {
  const groups = groupBy([{ n: 'a', d: 'x' }, { n: 'b', d: 'y' }, { n: 'c', d: 'x' }], item => item.d);
  return Object.keys(groups).map(k => k + groups[k]!.map(item => item.n).join('')).join();
}
export function counted(): string {
  const n = {} as Record<Day, number>, label = {} as Record<Day, string>, buckets = {} as Record<Day, Bucket>;
  for (const day of ['mon', 'tue', 'mon'] as Day[]) {
    n[day] = (n[day] || 0) + 1;
    if (label[day] === undefined) label[day] = 'new'; else label[day] += '+';
    buckets[day] = buckets[day] || { items: [], n: 0 };
    buckets[day].items.push('i');
    buckets[day].n++;
  }
  return DAYS.map(day => [n[day] ?? -1, label[day] ? label[day] : '-', String(n[day]), buckets[day] ? buckets[day].items.length : 'none', typeof buckets[day]].join(':')).join(' ');
}
export function tested(): string {
  const groups = {} as Record<Day, string[]>, open: Record<string, string[]> = {}, fns: Record<string, () => string> = { a: () => 'A' };
  const list: Bucket[] = [{ items: [], n: 4 }];
  for (const day of ['tue', 'tue'] as Day[]) { if (!groups[day]) groups[day] = []; groups[day].push(day); }
  for (const word of ['ab', 'ac', 'b']) { const k = word.charAt(0); if (!open[k]) open[k] = []; open[k]!.push(word); }
  const call = (k: string): string => fns[k] ? fns[k]!() : 'no fn';
  return [groups.tue.length, groups.mon ? 'mon' : 'no mon', JSON.stringify(open), call('a'), call('b'), list[3] ? 'far' : 'near', list[0] ? list[0].n : 0].join(' ');
}
export function full(): string {
  const all: Record<Day, number> = { mon: 0, tue: 2, wed: 3 };
  return DAYS.map(day => (all[day] || 9) + (all[day] ? 'y' : 'n')).join();
}
`;
for (const noUncheckedIndexedAccess of [true, false]) {
  test(`missing entries are seen by tests and fallbacks (noUncheckedIndexedAccess ${noUncheckedIndexedAccess})`, async t => {
    await compareStrings(t, SOURCE, ['grouped', 'counted', 'tested', 'full'], {}, false, { noUncheckedIndexedAccess });
  });
}
