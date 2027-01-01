import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Forms met in outlines of shapes: arrays and Sets that several objects hold, and lists of them that change.

test('a method takes the arrays of a union member that its class shares before the union is known', async t => {
  await compareStrings(t, String.raw`
interface Edge { start: number; end: number; owners: Map<number, number>; }
interface Half { edge: Edge; of?: Edge; }
const backwards = (edge: Edge): Edge => ({ start: edge.end, end: edge.start, owners: edge.owners });
function walk(halves: readonly Half[]): Half[][] {
  const at = new Map<number, Half[]>();
  for (const half of halves) {
    const list = at.get(half.edge.start);
    if (list) list.push(half);
    else at.set(half.edge.start, [half]);
  }
  const next = new Map<Half, Half>();
  for (const half of halves) { const to = at.get(half.edge.end)?.[0]; if (to) next.set(half, to); }
  const loops: Half[][] = [];
  const seen = new Set<Half>();
  for (const half of halves) {
    const loop: Half[] = [];
    for (let h: Half | undefined = half; h && !seen.has(h); h = next.get(h)) { seen.add(h); loop.push(h); }
    if (loop.length) loops.push(loop);
  }
  return loops;
}
class Faces {
  constructor(private edges: Edge[]) {}
  private encloses(loop: readonly Half[], x: number): boolean {
    for (const { edge } of loop) if (edge.start > x) return true;
    return false;
  }
  faces(): number[][] {
    const loops = walk(this.edges.flatMap(edge => [{ edge }, { edge: backwards(edge), of: edge }]));
    const outer: { loop: Half[]; holes: Half[][] }[] = [], inner: Half[][] = [];
    for (const loop of loops) if (loop.length > 1) outer.push({ loop, holes: [] }); else inner.push(loop);
    for (const hole of inner) {
      const around = outer.find(({ loop }) => this.encloses(loop, hole[0]!.edge.start));
      around?.holes.push(hole);
    }
    return outer.map(({ loop, holes }) => [loop, ...holes].map(part => part.length)) as number[][];
  }
}
export function outlines(): string {
  const o = new Map<number, number>();
  return JSON.stringify(new Faces([{ start: 0, end: 1, owners: o }, { start: 1, end: 2, owners: o }, { start: 2, end: 0, owners: o }, { start: 7, end: 8, owners: o }]).faces());
}
`, ['outlines']);
});

test('an array made of one popped from a shared list and of its first', async t => {
  await compareStrings(t, String.raw`
interface Cut { start: number; end: number; }
export function joined(): string {
  const parts: Cut[] = [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 0 }];
  const runs: Cut[][] = [[]];
  for (const part of parts) { runs.at(-1)!.push(part); if (part.end > 0) runs.push([]); }
  if (runs.length > 1) runs[0] = [...runs.pop()!, ...runs[0]!];
  const first = runs[0]!;
  first[0]!.start = 9;
  return runs.map(r => r.map(c => c.start + '-' + c.end).join()).join('|') + parts[2]!.start;
}
`, ['joined']);
});

test('a shared Set taken apart, then emptied', async t => {
  await compareStrings(t, String.raw`
interface Edge { start: number; end: number; }
export function strands(): string {
  const at = new Map<number, Set<Edge>>();
  const edges: Edge[] = [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 0 }, { start: 2, end: 5 }];
  for (const edge of edges) for (const node of [edge.start, edge.end]) {
    const set = at.get(node);
    if (set) set.add(edge); else at.set(node, new Set([edge]));
  }
  const gone = new Set<Edge>();
  const ends = [...at].filter(([, set]) => set.size === 1).map(([node]) => node);
  while (ends.length) {
    const node = ends.pop()!;
    const list = at.get(node)!;
    if (list.size !== 1) continue;
    const [edge] = list;
    gone.add(edge!);
    list.clear();
    const other = edge!.start === node ? edge!.end : edge!.start;
    at.get(other)!.delete(edge!);
    if (at.get(other)!.size === 1) ends.push(other);
  }
  return [...gone].map(e => e.start + '-' + e.end).join() + ' ' + [...at.values()].map(s => s.size).join();
}
`, ['strands']);
});

test('lists of a union and of one of its members are one kind of list', async t => {
  await compareStrings(t, String.raw`
interface Paragraph { type: 'paragraph'; id: string; text: string; }
interface Table { type: 'table'; id: string; rows: Cell[][]; }
type Block = Paragraph | Table;
interface Cell { paragraphs: Paragraph[]; sourceBlocks?: Block[]; }
function mapCell(cell: Cell, map: (p: Paragraph) => Paragraph): Cell {
  const paragraphs = cell.paragraphs.map(map);
  if (!cell.sourceBlocks) return { ...cell, paragraphs };
  const byId = new Map(cell.paragraphs.map((item, index) => [item.id, paragraphs[index]!]));
  const sourceBlocks = cell.sourceBlocks.map(item => item.type === 'paragraph' ? (byId.get(item.id) ?? item) : item);
  return { ...cell, paragraphs, sourceBlocks };
}
export function cells(): string {
  const a: Paragraph = { type: 'paragraph', id: 'a', text: 'one' };
  const b: Paragraph = { type: 'paragraph', id: 'b', text: 'two' };
  const inner: Table = { type: 'table', id: 't', rows: [[{ paragraphs: [b] }]] };
  const out = mapCell({ paragraphs: [a, b], sourceBlocks: [a, inner, b] }, p => ({ ...p, text: p.text + '!' }));
  for (const block of out.sourceBlocks!) if (block.type === 'paragraph') block.text += '?'; else block.id += '?';
  const texts = out.sourceBlocks!.map(block => block.type === 'paragraph' ? block.text : block.id).join();
  return [texts, out.paragraphs.map(p => p.text).join(), inner.id, out.sourceBlocks![0] === out.paragraphs[0], out.sourceBlocks![1] === inner, mapCell({ paragraphs: [a] }, p => p).paragraphs[0] === a].join(' ');
}
`, ['cells']);
});
