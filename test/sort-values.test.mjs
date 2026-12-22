import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('sort and reverse used as values keep the one array', t => compareStrings(t, `
interface Item { name: string; score: number }
class Board {
  items: Item[] = [{ name: 'b', score: 2 }, { name: 'a', score: 5 }];
  private nums = [3, 1, 2];
  top() { return this.items.sort((a, b) => b.score - a.score)[0]!.name; }
  ordered() { return this.nums.sort().join(); }
  all() { return this.nums.reverse(); }
  chain() { return this.items.sort((a, b) => a.name.localeCompare(b.name)).map(i => i.name).join(); }
  labels() { return this.items.reverse().map(i => i.name + i.score).join(); }
}
function sorted(xs: number[]) { return xs.sort((a, b) => a - b); }
export function values(): string {
  const b = new Board();
  const words = ['c', 'a', 'b'];
  const s = words.sort();
  words.push('d');
  const n = [5, 4, 6];
  const m = sorted(n);
  const r = [...n].reverse().map(x => x * 2);
  return [b.top(), b.ordered(), b.all().join(), b.chain(), b.labels(), s.join(), m === n, m.join(), n.join(), r.join(),
    s.reverse().join(), words.join()].join(' ');
}
`, ['values']));
