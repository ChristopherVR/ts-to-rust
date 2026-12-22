// Spreads, object rest and destructuring of records whose fields change: the copies share
// their arrays, dictionaries, Maps and Sets, as in JavaScript.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
interface G { name: string; titles: string[]; seen: Set<string>; meta: Map<string, number>; byId: Record<string, number>; note?: string }
function create(): G { return { name: 'a', titles: ['t'], seen: new Set(), meta: new Map(), byId: {} }; }
function show(g: G): string {
  return [g.name, g.titles.join('/'), g.seen.size, [...g.meta.values()].join('/'), Object.keys(g.byId).join('/'), g.note].join(';');
}
export function spread(): string {
  const g = create();
  g.name = 'b';
  const copy = { ...g, name: 'c' };
  copy.titles.push('copy');
  g.titles.push('source');
  copy.seen.add('s');
  g.meta.set('m', 1);
  copy.byId['k'] = 2;
  const before = show(g) + show(copy);
  g.titles = ['replaced'];
  copy.seen = new Set(['x', 'y']);
  g.note = 'n';
  return before + '|' + show(g) + show(copy) + show({ ...g });
}
export function destructured(): string {
  const g = create();
  g.name = 'x';
  const { titles, seen, byId } = g;
  g.titles.push('u');
  g.seen.add('v');
  g.byId['w'] = 1;
  const before = [titles.join(), seen.has('v'), Object.keys(byId).join()].join(';');
  g.titles = [];
  titles.push('z');
  return before + '|' + titles.join() + g.titles.length;
}
export function rest(): string {
  const g = create();
  g.name = 'y';
  const { name, ...others } = g;
  others.titles.push('r');
  g.name = 'changed';
  return name + g.titles.join() + others.titles.join() + others.seen.size;
}
export function looped(): number {
  const list = [create(), create()];
  let n = 0;
  for (const { titles } of list) {
    list[0]!.titles.push('more');
    n = n * 10 + titles.length;
  }
  return n;
}
export function main(): string { return [spread(), destructured(), rest(), looped()].join('\\n'); }
`;

test('copies of records whose fields change share their collections', async t => {
  await compareStrings(t, SOURCE, ['main']);
});
