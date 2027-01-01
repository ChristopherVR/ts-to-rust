// map over a shared array its callback changes, where the result cannot hold holes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';
import { dependencies, runRust, workspace } from './support/host.mjs';

test('elements added and replaced by a function parameter, returned at once', t => compareStrings(t, `
class Box { items: string[] = ['a', 'b', 'c']; }
interface P { id: string; n?: number }
function each(box: Box, f: (s: string, i: number) => string): string[] { return box.items.map(f); }
const wrap = (box: Box, f: (s: string) => string | undefined): (string | undefined)[] => { const made = box.items.map(s => f(s)); return made; };
function twice(list: P[], f: (p: P) => P): { list: P[]; n: number } { return { list: list.map(p => f(f(p))), n: list.length }; }
export function main(): string {
  const b = new Box(); const alias = b.items; const out: string[] = [];
  out.push(each(b, (s, i) => { if (i === 0) { alias.push('late'); alias[1] = 'B'; } return s + i + alias.length; }).join());
  out.push(wrap(b, s => { alias.pop(); alias.push('p' + alias.length); return s === 'b' ? undefined : s; }).map(String).join());
  const all: { ps: P[] } = { ps: [{ id: 'x' }, { id: 'y', n: 1 }] }; const ps = all.ps;
  const made = twice(all.ps, p => { if (all.ps.length < 5) all.ps.push(p); p.id += '!'; return p; });
  out.push(JSON.stringify(made), JSON.stringify(ps), String(made.list[0] === ps[0]), String(made.list.length));
  out.push(each(b, s => s).length + alias.join());
  return out.join('\\n');
}
`, ['main']));

test('a function passed by name to map and filter that changes the array', t => compareStrings(t, `
class Bag { list: number[] = [3, 1, 2]; twice = (n: number): number => { this.list.push(n); return n * 2; }; grow(): number[] { return this.list.map(this.twice); } }
const store: { list: string[] } = { list: ['a', 'b'] };
function change(s: string): string { store.list[1] = 'z'; return s + '1'; }
const odd = (s: string): boolean => { store.list.push(s); return s !== 'z'; };
export function main(): string {
  const bag = new Bag(); const same = bag.list;
  const first = bag.grow();
  const got = store.list.map(s => change(s)); const held = store.list; const kept = store.list.filter(odd);
  return [first.join(), same.join(), got.join(), held.join(), kept.join()].join('|');
}
`, ['main']));

test('results stored in objects, looked up by identity', t => compareStrings(t, `
type Node = { kind: 'a'; id: string; kids: Node[] } | { kind: 'b'; n: number; kids: Node[] };
interface Cell { items: Node[]; source?: Node[] }
const change = (nodes: Node[], f: (n: Node) => Node): Node[] => {
  const cells: Cell[] = [{ items: nodes, source: [...nodes] }];
  const made = cells.map(cell => { const items = cell.items.map(f); if (!cell.source) return { ...cell, items };
    const byId = new Map(cell.items.map((item, i) => [item.kind === 'a' ? item.id : '', items[i]!])); const source = cell.source.map(n => n.kind === 'a' ? (byId.get(n.id) ?? n) : [n].map(f)[0]!); return { ...cell, items, source }; });
  return made.flatMap(c => [...c.items, ...(c.source ?? [])]);
};
export function main(): string {
  const root: Node = { kind: 'a', id: 'r', kids: [] }; const list: Node[] = [root, { kind: 'b', n: 1, kids: [root] }];
  let c = 0; const out = change(list, n => { if (c++ < 1) list[1] = { kind: 'b', n: 9, kids: [] }; n.kids.push(root); return n.kind === 'a' ? { ...n, id: n.id + '!' } : n; });
  return out.map(n => (n.kind === 'a' ? n.id : 'b' + n.n) + n.kids.length).join() + list.length + (out[1] === list[1]);
}
`, ['main']));

test('blocks of nested cells mapped with a function parameter', t => compareStrings(t, `
interface Run { text: string; mark?: string }
interface Para { type: 'p'; id: string; runs: Run[] }
interface Cell { paragraphs: Para[]; source?: Block[] }
interface Tab { type: 't'; rows: Cell[][] }
type Block = Para | Tab;
function mapP(blocks: Block[], map: (p: Para) => Para): Block[] {
  return blocks.map(block => block.type === 'p' ? map(block) : { ...block, rows: block.rows.map(row => row.map(cell => ({ ...cell, paragraphs: cell.paragraphs.map(map), ...(cell.source ? { source: mapP(cell.source, map) } : {}) }))) });
}
function eachRun(blocks: Block[], visit: (run: Run) => void): void { mapP(blocks, p => { p.runs.forEach(visit); return p; }); }
export function main(): string {
  const p: Para = { type: 'p', id: 'a', runs: [{ text: 'x' }] };
  const blocks: Block[] = [p, { type: 't', rows: [[{ paragraphs: [p, { type: 'p', id: 'b', runs: [] }], source: [p] }]] }];
  let n = 0; eachRun(blocks, r => { n++; r.mark = 'm' + n; });
  const copy = mapP(structuredClone(blocks), q => { n++; return { ...q, id: q.id + '2' }; });
  const same = mapP(blocks, q => q);
  return n + JSON.stringify(copy) + JSON.stringify(blocks) + (same[0] === blocks[0]);
}
`, ['main']));

test('a callback that removes elements map has yet to reach stops the program', t => {
  const space = workspace(t);
  space.write('entry.ts', `
class Box { items: string[] = ['a', 'b', 'c']; }
function each(box: Box, f: (s: string) => string): string[] { return box.items.map(f); }
export function main(): string { const b = new Box(); const alias = b.items; return each(b, s => { alias.pop(); return s; }).join() + alias.join(); }
`);
  const { status, stderr } = space.compile();
  assert.equal(status, 0, stderr);
  const stopped = runRust(space.read('generated.rs'), dependencies(space), ['main']);
  assert.notEqual(stopped.status, 0, stopped.stdout);
  assert.match(stopped.stderr, /the callback of map removed elements of the array it reads/u);
});

test('stored functions search a shared array they may change', t => compareStrings(t, `
interface Item { id: number; tags: string[] }
class Box {
  constructor(public list: Item[], readonly pick: (item: Item) => boolean, readonly maybe: (item: Item | undefined) => boolean) {}
  first(): Item | undefined { return this.list.find(this.pick); }
  at(): string { return [this.list.findIndex(this.pick), this.list.find(this.pick)?.id].join(); }
  loose(): number { return this.list.findIndex(this.maybe); }
}
export function run(): string {
  const items: Item[] = [{ id: 1, tags: [] }, { id: 2, tags: [] }, { id: 3, tags: [] }]; let seen = '';
  const b = new Box(items, i => { seen += i.id; if (i.id === 1 && items.length < 5) items.push({ id: 9, tags: [] }); return i.id > 1; }, i => { seen += i ? i.id : 'u'; if (i?.id === 1) { items.splice(1); } return false; });
  const f = b.first(); f!.tags.push('x'); return [f === items[1], items[1]!.tags.join(), b.at(), b.loose(), items.length, seen].join('|');
}
`, ['run']));

test('functions held by parameter properties are callbacks', t => compareStrings(t, `
class Rules { constructor(private readonly keep: (n: number) => boolean, readonly show: (n: number) => string) {} run(xs: number[]): string { return xs.filter(this.keep).map(this.show).join(); } }
export function run(): string { return new Rules(n => n > 1, n => \`<\${n}>\`).run([1, 2, 3]) + [5].map(new Rules(() => true, n => 'q' + n).show).join(); }
`, ['run']));

// The function gives back what it got, or what `map` made of it, and its caller compares the two.
const TREE = `
type Node = { id: string; kids: Node[] };
const all: Node[][] = [];
function grow(list: Node[], f: (n: Node) => Node): Node[] {
  const out = list.map((n): Node => { const k = grow(n.kids, f); return k === n.kids ? f(n) : { ...f(n), kids: k }; });
  return out.every((n, i) => n === list[i]) ? list : out;
}
`;
test('a function returning the array it read or the one map made', async t => {
  await t.test('of blocks', child => compareStrings(child, `
type Block = { type: 'p'; id: string; text: string } | { type: 't'; id: string; rows: Block[][] };
function mapAll(blocks: Block[], paragraph: (b: Extract<Block, { type: 'p' }>) => Block): Block[] {
  let changed = false;
  const updated = blocks.map((block): Block => {
    if (block.type === 'p') { const next = paragraph(block); changed ||= next !== block; return next; }
    let inner = false;
    const rows = block.rows.map(row => {
      const source = mapAll(row, paragraph);
      if (source === row) return row;
      inner = true;
      return source;
    });
    changed ||= inner;
    return inner ? { ...block, rows } : block;
  });
  return changed ? updated : blocks;
}
const kept: Block[][] = [];
function write(list: string[], i: number, v: string): string { list[i] = v; return list.join(); }
export function main(): string {
  const blocks: Block[] = [{ type: 'p', id: '1', text: 'a' }, { type: 't', id: '2', rows: [[{ type: 'p', id: '3', text: 'b' }], [{ type: 'p', id: '4', text: 'c' }]] }];
  kept.push(blocks);
  const same = mapAll(blocks, b => b);
  const up = mapAll(blocks, b => b.text === 'b' ? { ...b, text: 'B' } : b);
  blocks.push({ type: 'p', id: '5', text: 'd' });
  const names = ['x'];
  return String(same === blocks) + JSON.stringify(up) + JSON.stringify(kept) + write(names, 1, 'y');
}
`, ['main']));
  await t.test('of a tree whose callbacks add to the array', child => compareStrings(child, TREE + `
export function main(): string {
  const list: Node[] = [{ id: 'a', kids: [{ id: 'b', kids: [] }] }, { id: 'c', kids: [] }];
  all.push(list);
  const r = grow(list, n => { if (n.id === 'a') all[0]!.push({ id: 'z', kids: [] }); return n.id === 'c' ? { ...n, id: 'C' } : n; });
  const same = grow(list, n => n) === list;
  return JSON.stringify(r) + r.length + JSON.stringify(all) + same;
}
`, ['main']));
});
test('the same where the callback removes elements stops the program', t => {
  const space = workspace(t);
  space.write('entry.ts', TREE + `
export function main(): string {
  const list: Node[] = [{ id: 'a', kids: [] }, { id: 'c', kids: [] }];
  all.push(list);
  return String(grow(list, n => { all[0]!.pop(); return n; }).length);
}
`);
  const { status, stderr } = space.compile();
  assert.equal(status, 0, stderr);
  const stopped = runRust(space.read('generated.rs'), dependencies(space), ['main']);
  assert.notEqual(stopped.status, 0, stopped.stdout);
  assert.match(stopped.stderr, /the callback of map removed elements of the array it reads/u);
});
