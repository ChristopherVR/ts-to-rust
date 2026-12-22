// Methods changing their array, dictionary, Map and Set parameters change what their callers
// hold, compared with Node.js.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
class Base {
  fill(out: string[]): void { out.push('a'); }
  tally(seen: Set<string>): void { seen.add('x'); }
  count(map: Map<string, number>, row: Record<string, number>): void { map.set('a', 1); row['b'] = 2; }
}
class Derived extends Base {
  override fill(out: string[]): void { out.push('b'); super.fill(out); }
}
class Generic {
  static put<T>(map: Map<string, T>, key: string, value: T): void { map.set(key, value); }
  add<T>(out: T[], value: T): void { out.push(value); }
}

export function overrides(): string {
  const out: string[] = [];
  const object: Base = new Derived();
  object.fill(out);
  new Base().fill(out);
  return out.join();
}
export function collections(): string {
  const seen = new Set<string>();
  const map = new Map<string, number>();
  const row: Record<string, number> = {};
  const base = new Base();
  base.tally(seen);
  base.count(map, row);
  return seen.size + ':' + map.size + JSON.stringify(row);
}
export function generic(): string {
  const map = new Map<string, number>();
  Generic.put(map, 'a', 1);
  const names: string[] = [];
  const numbers: number[] = [];
  new Generic().add(names, 'z');
  new Generic().add(numbers, 2);
  return map.size + ':' + names.join() + numbers.join();
}
`;

test('methods change the collections their callers pass', async t => {
  await compareStrings(t, SOURCE, ['overrides', 'collections', 'generic']);
});
