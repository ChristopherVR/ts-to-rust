// `flatMap` callbacks that give one value, or sometimes one and sometimes an array.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('flatMap callbacks giving values or arrays match Node.js', t => compareStrings(t, `
interface P { text: string; details?: readonly string[] }
interface M { base: P | null; mine?: P | null; tags: (string | undefined)[] }
let calls = 0;
const made = (n: number): number | undefined => { calls++; return n > 1 ? n : undefined; };
export function main(): string {
  const members: M[] = [{ base: { text: 'a', details: ['x', 'y'] }, tags: ['q', undefined] }, { base: null, mine: { text: 'b' }, tags: [] }, { base: { text: 'c' }, mine: null, tags: [undefined] }];
  const shown = (['base', 'mine'] as const).map(side => members.flatMap(member => member[side] ?? []).map(p => p.text).join());
  const first = members.flatMap(member => member.base ?? [])[0]!; first.text = 'changed';
  const out: unknown[] = [shown.join('/'), members[0]!.base!.text, members.flatMap(({ base }) => base?.details ?? []).join()];
  out.push([1, 2, 3].flatMap(n => made(n) ?? []).join(), calls, [1, 2, 3].flatMap(n => n * 2).join(), [1, 2, 3].flatMap(n => n % 2 ? n : [n, n]).join());
  out.push([1, 2, 3].flatMap(n => { if (n === 1) return []; if (n === 2) return 'two'; return ['th', 'ree']; }).join());
  out.push(members.flatMap(m => m.tags).length, members.flatMap(m => m.tags[0]).length, members.flatMap(m => m.tags[0] ?? 'none').join());
  out.push(['a b', 'c'].flatMap(s => s.includes(' ') ? s.split(' ') : s).join('-'), [[1], [2]].flatMap(x => x.length ? [x] : []).length);
  return out.map(String).join('|');
}
`, ['main']));
