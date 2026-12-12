import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A record whose fields code changes is an object with identity: every reference sees every
// change, as in JavaScript.
const SOURCE = `
interface Name { name: string; builtin: boolean; localSheet?: number }
interface Group { name: string; titles: string[]; count: number; tags: Map<string, number> }
interface Holder { group: Group; label: string }

function makeName(flags: number, itab: number): Name {
  const name: Name = { name: 'n' + flags, builtin: (flags & 1) !== 0 };
  if (itab > 0) name.localSheet = itab - 1;
  return name;
}

function bump(group: Group, title: string): void {
  group.count += 1;
  group.count++;
  group.titles.push(title);
}

export function names(): string {
  const a = makeName(3, 0), b = makeName(2, 5);
  const c = makeName(1, 2);
  c.localSheet!++;
  return [a.name, String(a.builtin), String(a.localSheet), b.name, String(b.localSheet), String(c.localSheet)].join(' ');
}

export function groups(): string {
  const list: Group[] = [{ name: 'x', titles: [], count: 0, tags: new Map() }, { name: 'y', titles: ['a'], count: 5, tags: new Map([['z', 2]]) }];
  const first = list[0]!;
  bump(first, 't1');
  bump(list[0]!, 't2');
  const target = list.find((entry) => entry.name === 'y');
  if (target) target.titles = [...target.titles, 'more'];
  const alias = first;
  alias.name = 'renamed';
  const holder: Holder = { group: first, label: 'h' };
  holder.group.count = 100;
  holder.group.tags.set('k', 1);
  const copies = list.map((group) => group);
  copies[1]!.count = -1;
  return [first.name, String(first.count), first.titles.join('/'), String(list[0]!.titles.length),
    String(alias === first), String(list[1]!.titles.length), String(list[1]!.count),
    String(first.tags.get('k')) + first.tags.size + list[1]!.tags.size, String(holder.group === list[0])].join(' ');
}

interface Point { x: number; y: number }
export function spreads(): string {
  const p: Point = { x: 1, y: 2 };
  const q = { ...p, y: 5 };
  p.x = 10;
  const { x, y } = p;
  q.x += 1;
  return [p.x, p.y, q.x, q.y, x, y].join(',');
}
`;

test('records whose fields change are shared objects', async t => {
  await compareStrings(t, SOURCE, ['names', 'groups', 'spreads']);
});

test('late optional fields retain insertion order through aliases and spread copies', async t => {
  await compareStrings(t, `
type Row = { n?: number | undefined; id: number; second?: number };
function show(row: Row): string {
  return [Object.keys(row).join(), JSON.stringify(Object.entries(row)),
    JSON.stringify(Object.values(row)), String(Object.hasOwn(row, 'n'))].join(':');
}
function run(reverse: boolean): string {
  const row: Row = { id: 3 };
  const alias = row;
  const old = show(row);
  if (reverse) alias.second = 2;
  alias.n = undefined;
  if (!reverse) alias.second = 2;
  const copy = { ...row };
  const changed = show(row);
  row.n = 3;
  row.second = 4;
  return [old, changed, show(copy), show(alias)].join('|');
}
export function main(): string { return run(false) + '/' + run(true); }
`, ['main']);
});

test('sharing that compiled objects cannot reproduce fails closed', async t => {
  const prefix = 'interface G { name: string; titles: string[]; note?: string }\n';
  await rejects(t, [
    ['a spread containing a collection',
      'export function f(g: G): string { g.name = "x"; const c = { ...g }; return c.name; }',
      /spreading an object whose fields change/u],
    ['a destructured collection',
      'export function f(g: G): number { g.name = "x"; const { titles } = g; g.titles.push("t"); return titles.length; }',
      /destructuring a collection field of an object whose fields change/u],
    ['iterating a field the loop changes',
      'export function f(g: G): number { for (const t of g.titles) g.titles.push(t); return g.titles.length; }',
      /reading field titles copies its array/u],
    ['module data',
      'const DEFAULT: G = { name: "d", titles: [] };\nexport function f(): string { DEFAULT.name = "x"; return DEFAULT.name; }',
      /module data|cannot change/u],
  ], prefix);
});

// A narrowed optional object: `previous && previous.items.push(x)`.
const NARROWED = `
interface Rec { id: number; items: number[] }
class Box { n = 0; }
export function main(): string {
  const records: Rec[] = [];
  const boxes: Box[] = [new Box()];
  for (let i = 0; i < 5; i++) {
    const previous = records[records.length - 1];
    if (i % 2 === 1 && previous) previous.items.push(i);
    else records.push({ id: i, items: [] });
    const box = boxes[0];
    if (box) box.n += i;
  }
  return records.map((r) => r.id + ':' + r.items.join('/')).join(' ') + ' ' + boxes[0]!.n;
}
`;

test('fields of narrowed optional objects change in place', async t => {
  await compareStrings(t, NARROWED, ['main']);
});
