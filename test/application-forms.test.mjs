// Forms common in application code: function values given to schedulers, sets of lists that may be
// missing, and dictionaries with computed keys.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('function values given to timers and microtasks run as in Node.js', t => compareStrings(t, `
const out: string[] = [];
const run = (task: () => void, how: number): void => {
  if (how === 0) queueMicrotask(task); else if (how === 1) setTimeout(task, 0); else if (how === 2) process.nextTick(task); else setImmediate(task);
};
const later = (async: boolean) => { const deliver = (task: () => void): void => { if (async) queueMicrotask(task); else task(); }; deliver(() => out.push('d' + async)); };
export async function main(): Promise<string> {
  for (const how of [3, 1, 0, 2]) run(() => { out.push('h' + how); }, how);
  later(true); later(false); out.push('sync');
  const push = (): number => out.push('p'); setTimeout(push);
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  return out.join();
}
`, ['main'], {}, true));

test('a Set of a list that may be missing is empty without it', t => compareStrings(t, `
interface Note { id: string } interface Doc { notes?: Note[]; tags?: string[] | null; nums?: readonly number[] }
export function main(): string {
  const a: Doc = { notes: [{ id: 'x' }, { id: 'y' }, { id: 'x' }], tags: ['t'], nums: [2, 1, 2] };
  const b: Doc = { tags: null };
  const f = (d: Doc): string => { const s = new Set(d.notes?.map(n => n.id)); const t = new Set(d.tags); const u = new Set(d.nums); s.add('z'); return [...s].join() + t.size + [...u].join(); };
  const all = f(a) + '|' + f(b); a.nums = [5]; return all + a.nums.length;
}
`, ['main']));

test('dictionary literals with computed keys keep their order', t => compareStrings(t, `
type Tree = { [name: string]: Tree | string };
const log: string[] = [];
const note = (text: string): string => { log.push(text); return text; };
function one(name: string, value: number): Record<string, number> { return { [name]: value }; }
function wrap(name: string, body: Tree | string): Tree { return { [name]: body }; }
export function main(): string {
  const name = ['a', 'b'].join('-');
  const mixed: Record<string, string> = { first: note('1'), [note('k')]: note('2'), ...{ x: 'y' }, [\`\${name}!\`]: note('3'), first2: 'z', ['k']: 'again' };
  const numbered: Record<number, string> = { [2 + 1]: 'c', 1: 'a', [2]: 'b' };
  return [JSON.stringify(one(name, 1)), JSON.stringify(mixed), JSON.stringify(numbered), log.join(), JSON.stringify(wrap('m', wrap('n', 'o'))), Object.keys(one('7', 1)).join()].join('|');
}
`, ['main']));
