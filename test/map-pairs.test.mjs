import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
const NAMES = ['Rect', 'roundRect', 'Ellipse', 'rect'] as const;
const BY_LOWER: ReadonlyMap<string, string> = new Map(NAMES.map((name) => [name.toLowerCase(), name]));
const WEIGHTS = new Map<string, number>([['a', 1], ['b', 2]]);

export function pairs(): string {
  const parts: string[] = [];
  for (const [k, v] of BY_LOWER) parts.push(k + '=' + v);
  const counted: [string, number][] = [['x', 1], ['y', 2], ['x', 3]];
  const map = new Map(counted);
  for (const [k, v] of map) parts.push(k + v);
  const squares: [number, number][] = [1, 2, -0, NaN].map((n) => [n, n * n]);
  const byNumber = new Map(squares);
  parts.push(String(byNumber.get(0)) + String(byNumber.get(NaN)) + byNumber.size + String(WEIGHTS.get('b')));
  return parts.join(' ');
}
`;

test('new Map from arrays of [key, value] tuples, in functions and module data', async t => {
  await compareStrings(t, SOURCE, ['pairs']);
});

test('Map snapshots and whole pair loops preserve order, tuple types and independent entries', async t => {
  await compareStrings(t, SOURCE + `
export function snapshots(): string {
  const m = new Map<string, number>([['x', 1], ['y', 2], ['x', 3]]);
  const initial = [...m];
  m.delete('x');
  m.set('x', 4);
  const copy = new Map([...m]);
  const entries = Array.from(m.entries());
  const mapped = Array.from(m, ([key, value], i) => key + (value + i));
  const fresh = Array.from(new Map(m), ([key, value]) => key + value);
  let out = '';
  for (const pair of m) out += pair[0] + pair[1];
  m.clear();
  for (const pair of copy.entries()) out += pair[0] + pair[1];
  return out + '|' + initial.map(([k,v]) => k+v).join() + '|' + entries.map(p => p[0]+p[1]).join()
    + '|' + mapped.join() + '|' + fresh.join() + '|' + Array.from(m).length;
}
export function homogeneous(): string {
  const words = Array.from(BY_LOWER);
  let result = words.map(pair => pair.join(':')).join(',');
  for (const pair of BY_LOWER) result += pair.join('/');
  const numbers = new Map<number, number>([[-0, 2], [NaN, 4], [NaN, 7]]);
  return result + Array.from(numbers, pair => String(1 / pair[0]) + '=' + pair[1]).join();
}
`, ['snapshots', 'homogeneous']);
});

test('Map and Set default iterators support explicit steps, delegation and async iteration', async t => {
  await compareAwaited(t, SOURCE + `
function* pairsOf(): Generator<[string, number]> { yield* WEIGHTS; }
const SET = new Set<string>(['x', 'y', 'x']);
function* valuesOf(): Generator<string> { yield* SET; }
function list(pairs: Iterable<[string, number]>, values: Iterable<string>): string {
  return Array.from(pairs, ([k,v]) => k+v).join() + [...values].join();
}
export async function iterators(): Promise<string> {
  const it = WEIGHTS[Symbol.iterator]();
  const first = it.next();
  let result = first.done ? '' : first.value[0];
  for (const pair of it) result += pair[1];
  for await (const [key, value] of WEIGHTS) result += key + value;
  for await (const item of SET) result += item;
  return result + [...pairsOf()].map(p => p[0] + p[1]).join() + [...SET[Symbol.iterator]()].join() + [...valuesOf()].join() + list(WEIGHTS, SET);
}
`, ['iterators']);
});

test('new Map from pairs of the wrong shape fails closed', async t => {
  await rejects(t, [
    ['pairs of a different value type', "export function f(): number { const p: [string, string][] = [['a', 'b']]; const m: Map<string, number> = new Map(p as never); return m.size; }",
      /new Map|unsupported/u],
  ]);
});

test('pairs whose value is a member of a union held as objects make a Map of that member', async t => {
  await compareStrings(t, `
interface Paragraph { type: 'paragraph'; id: string; text: string; }
interface Table { type: 'table'; id: string; rows: number; }
type Block = Paragraph | Table;
export function replaced(): string {
  const first: Paragraph = { type: 'paragraph', id: 'a', text: 'one' };
  const table: Table = { type: 'table', id: 't', rows: 2 };
  const old: Paragraph[] = [first, { type: 'paragraph', id: 'b', text: 'two' }];
  const blocks: Block[] = [...old, table];
  const changed: Paragraph[] = old.map(item => ({ ...item, text: item.text + '!' }));
  const byId = new Map(old.map((item, index) => [item.id, changed[index]!]));
  const next = blocks.map(block => block.type === 'paragraph' ? (byId.get(block.id) ?? block) : block);
  for (const block of next) if (block.type === 'paragraph') block.text += '?'; else block.rows++;
  return [next.map(block => block.type === 'paragraph' ? block.text : block.rows).join(), changed[0]!.text, first.text, table.rows,
    next[0] === changed[0], next[2] === table].join(' ');
}
`, ['replaced']);
});
