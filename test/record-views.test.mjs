// `const view = item as unknown as Record<string, unknown>` read and written by declared names, and copies of the dynamic values objects hold.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a view of an object of a union reads and writes the object', t => compareStrings(t, `
interface Para { type: 'p'; id: string; runs: { text: string }[]; style?: string; align?: 'l' | 'r'; before?: number; box?: { n: number }; keep?: boolean; borders?: { top: number } }
interface Tab { type: 't'; id: string; rows: { cells: Block[] }[]; style?: string; borders?: { inside: string } }
type Block = Para | Tab;
const KEYS = ['style', 'align', 'before', 'box', 'keep', 'borders'] as const;
function empty(id: string, like?: Para): Para {
  const p: Para = { type: 'p', id, runs: [{ text: '' }] };
  if (like) {
    const source = like as unknown as Record<string, unknown>;
    const target = p as unknown as Record<string, unknown>;
    for (const key of KEYS) if (source[key] !== undefined) target[key] = source[key];
  }
  return p;
}
function rename(blocks: Block[]): void { for (const b of blocks) { b.id += '+'; if (b.type === 't') for (const r of b.rows) rename(r.cells); } }
export function main(): string {
  const a: Para = { type: 'p', id: 'a', keep: false, runs: [], before: 0, box: { n: 1 }, align: 'r', borders: { top: 4 } };
  const t: Tab = { type: 't', id: 't', rows: [{ cells: [a] }] };
  const list: Block[] = [a, t, empty('e'), empty('f', a), empty('g', { type: 'p', id: '', runs: [], style: 's' })];
  rename(list);
  const f = list[3] as Para; f.box!.n = 9;
  return list.map(b => JSON.stringify(b)).join('\\n') + (f.box === a.box) + Object.keys(f).join();
}
`, ['main']));

test('views in a loop with several statements, aliasing and key order', t => compareStrings(t, `
interface Base { id: string; note?: string; size?: number; box?: { n: number }; list?: number[] }
type Item = Base & ({ kind: 'a'; a?: string; kids: Item[] } | { kind: 'b'; b: number; kids: Item[] });
const NAMES = ['note', 'size', 'box', 'list'] as const;
function copy(from: Item, to: Item, skip?: string): string {
  const source = from as unknown as Record<string, unknown>, target = to as unknown as Record<string, unknown>;
  const seen: string[] = [];
  for (const name of NAMES) {
    if (name === skip) continue;
    if (source[name] === undefined) { seen.push('-' + name); continue; }
    target[name] = source[name]; seen.push(name + typeof target[name] + (target[name] === source[name]));
  }
  target['id'] = String(source.id) + '2';
  return seen.join();
}
const pick = (item: Item, name: 'note' | 'size' | 'id'): string => { const view = item as unknown as Record<string, unknown>; return typeof view[name] + String(view[name]); };
export function main(): string {
  const a: Item = { list: [1], kind: 'a', id: 'x', box: { n: 1 }, kids: [], size: 0 }, b: Item = { note: 'old', id: 'y', kind: 'b', b: 1, kids: [a] };
  const out = [copy(a, b), JSON.stringify(b), String(a.box === b.box), pick(b, 'size'), pick(b, 'note'), pick(b, 'id')];
  b.list!.push(2); a.note = 'n'; out.push(copy(a, b, 'size'), Object.keys(b).join(), JSON.stringify(b), JSON.stringify(a.list));
  return out.join('\\n');
}
`, ['main']));

test('a view read by a key the program computes stays the object', t => compareStrings(t, `
interface Para { id: string; style?: string; box?: { n: number }; keep?: boolean }
const show = (o: Record<string, unknown>): string => JSON.stringify(o) + Object.keys(o).join();
export function main(): string {
  const p: Para = { id: 'a' }; const o = p as unknown as Record<string, unknown>;
  const k = p.id === 'a' ? 'sty' + 'le' : 'x';
  o['keep'] = false; p.id = 'b'; o[k] = 's'; const r = show(o) + JSON.stringify(p); delete p.style; o[k] = 't';
  return r + show(o) + JSON.stringify(p) + typeof p.id + p.style;
}
`, ['main']));

test('a test of a value whose type each member of a union gives', t => compareStrings(t, `
interface PStyle { name: string; align?: string } interface RStyle { name: string; bold?: boolean }
interface PCat { styles: Record<string, PStyle>; order?: string[] } interface RCat { styles: Record<string, RStyle>; count: number }
interface Model { paragraphStyles?: PCat; characterStyles?: RCat; other: number }
type Cats = Pick<Model, 'paragraphStyles' | 'characterStyles'>;
export function styleIn(style: string | undefined, type: 'text' | 'mark', styles: Cats): string | undefined {
  const catalog = type === 'text' ? styles.paragraphStyles : styles.characterStyles;
  return catalog?.styles['x'] ? 'x' : style;
}
export function main(): string {
  const m: Model = { other: 1, paragraphStyles: { styles: { x: { name: 'X' } } }, characterStyles: { styles: { y: { name: 'Y', bold: true } }, count: 2 } };
  return [styleIn('q', 'text', m), styleIn('q', 'mark', m), styleIn(undefined, 'mark', { }), styleIn(undefined, 'mark', m)].map(String).join() + JSON.stringify(m);
}
`, ['main']));

test('structuredClone copies the dynamic values an object holds, with their sharing', t => compareStrings(t, `
interface Rev { id: string; previous?: Record<string, unknown> }
interface Cell { rev?: Rev; kids: Cell[] }
export function main(): string {
  const shared = { n: 1, list: [1, , 'x'] as unknown[] };
  const rev: Rev = { id: 'a', previous: { z: shared, a: shared, n: null, u: undefined, 2: true } };
  const cell: Cell = { rev, kids: [{ kids: [], rev }] };
  const copy = structuredClone(cell);
  (shared.list as unknown[]).push('late'); shared.n = 5; rev.previous!['new'] = 1;
  const p = copy.rev!.previous!;
  const z = p['z'] as { n: number; list: unknown[] };
  z.n = 7;
  const plain = structuredClone(rev.previous) as Record<string, unknown>;
  const any: unknown = [shared, shared, 'x', 4]; const c2 = structuredClone(any) as unknown[];
  let e = ''; 
  return [JSON.stringify(copy), JSON.stringify(cell), Object.keys(p).join(), String(p['z'] === p['a']), String(p['z'] === shared),
    String(1 in z.list), String(copy.rev === copy.kids[0]!.rev), String(copy.rev!.previous === copy.kids[0]!.rev!.previous), JSON.stringify(plain), String(plain === rev.previous), String(c2[0] === c2[1]) + String(c2[0] === shared) + typeof c2[3] + e].join('\\n');
}
`, ['main']));

test('structuredClone of an object rest, and of rows whose properties one union holds', t => compareStrings(t, `
interface Rev { id: string; prev?: Record<string, unknown> }
interface RowProps { header?: boolean; before?: number; control?: { tag: string }; revision?: Rev; edges?: { first?: boolean } }
interface Para { type: 'p'; id: string } interface Table { type: 't'; rows: Block[][]; rowProps?: RowProps[] } type Block = Para | Table;
function copied(t: Table, from: number): RowProps { const { control: _c, revision: _r, ...properties } = t.rowProps?.[from] ?? {}; return structuredClone(properties); }
function padded(t: Table): RowProps[] { return Array.from({ length: t.rows.length }, (_, i) => t.rowProps?.[i] ?? {}); }
function store(t: Table, p: RowProps[]): void { if (p.some(e => Object.keys(e).length)) t.rowProps = p; else delete t.rowProps; }
export function main(): string {
  const t: Table = { type: 't', rows: [[{ type: 'p', id: '1' }], []] };
  const deep = structuredClone(t); deep.rows.push([]);
  store(t, [{ header: true, revision: { id: 'r' }, edges: { first: true } }, {}]);
  const c = copied(t, 0); c.edges!.first = false; const same = padded(t)[0] === t.rowProps![0];
  const out = JSON.stringify([c, copied(t, 9), padded(deep), padded(t)]) + JSON.stringify(t) + JSON.stringify(deep) + same;
  store(t, [{}]); return out + Object.keys(t).join();
}
`, ['main']));

test('structuredClone of a list that the call it is passed to changes', t => compareStrings(t, `
interface Para { type: 'p'; id: string; runs: { t: string }[] } interface Tab { type: 't'; rows: Block[][] } type Block = Para | Tab;
interface Note { id: string; blocks: Block[] }
function map(blocks: Block[], f: (p: Para) => Para): Block[] { return blocks.map(b => b.type === 'p' ? f(b) : { ...b, rows: b.rows.map(r => map(r, f)) }); }
function first(copy: Block[], n: number): string { return JSON.stringify(copy) + n; }
export function main(): string {
  const note: Note = { id: 'n', blocks: [{ type: 'p', id: 'a', runs: [{ t: 'x' }] }, { type: 't', rows: [[{ type: 'p', id: 'b', runs: [] }]] }] };
  const alias = note.blocks; const kept = alias[0] as Para;
  const out = map(structuredClone(note.blocks), p => { alias.push({ type: 'p', id: p.id + '!', runs: p.runs }); p.runs.push({ t: 'new' }); kept.id += '+'; return p; });
  const seen = first(structuredClone(note.blocks), note.blocks.push({ type: 'p', id: 'late', runs: [] }));
  return JSON.stringify(out) + JSON.stringify(note) + seen + (out[0] === kept) + (note.blocks === alias);
}
`, ['main']));

test('members of a union read by a key that names one of several properties', t => compareStrings(t, `
interface Para { type: 'p'; id: string; before?: number; after?: number } interface Tab { type: 't'; id: string; rows: Block[][]; before?: number; after?: number } type Block = Para | Tab;
const SIDE = { top: 'before', bottom: 'after' } as const; let log = '';
const get = (b: Block, s: 'top' | 'bottom'): number | undefined => b[SIDE[s]];
const para = (p: Para, k: 'before' | 'after'): number => p[k] ?? -1;
function next(list: Block[]): Block { log += 'o'; const b = list.shift()!; list.push(b); return b; }
function name(): 'id' | 'type' { log += 'k'; return log.length % 3 ? 'id' : 'type'; }
export function main(): string {
  const blocks: Block[] = [{ type: 'p', id: 'a', after: 2 }, { type: 't', id: 'b', rows: [], before: 5 }];
  const alias = blocks[0]!; alias.before = 9; const out: (string | number | undefined)[] = [];
  for (const b of blocks) { for (const s of ['top', 'bottom'] as const) out.push(get(b, s)); if (b.type === 'p') out.push(para(b, 'after')); else b.rows.push([alias]); }
  for (let i = 0; i < 4; i++) out.push(next(blocks)[name()]);
  return JSON.stringify(out) + log + JSON.stringify(blocks);
}
`, ['main']));

test('arrays read by such a key are the ones the objects hold', t => compareStrings(t, `
interface Para { type: 'p'; a: number[]; b: number[] } interface Tab { type: 't'; a: number[]; b: number[]; rows: Block[] } type Block = Para | Tab;
const add = (b: Block, k: 'a' | 'b', n: number): number => { b[k].push(n); return b[k].length; };
const sum = (b: Block, k: 'a' | 'b'): number => b[k].reduce((x, y) => x + y, 0);
export function main(): string {
  const p: Para = { type: 'p', a: [1], b: [] }; const t: Block = { type: 't', a: [], b: [4], rows: [p] }; const held = p.b;
  const n = [add(p, 'a', 2), add(p, 'b', 3), add(t, 'b', 5), sum(p, 'a'), sum(t, 'b')]; p.a = []; const list: Block[] = [p, t];
  return JSON.stringify([n]) + JSON.stringify(list) + held.length + (held === list[0]!.b);
}
`, ['main']));

test('parts of a document read by key', t => compareStrings(t, `
interface Note { id: string; blocks: string[] }
interface Doc { blocks: string[]; styles?: { a: string }; content?: { story: string }[]; footnotes?: Note[]; endnotes?: Note[]; tag?: string }
type Parts = Pick<Doc, 'footnotes' | 'endnotes'>;
const KEY = { footnote: 'footnotes', endnote: 'endnotes' } as const;
interface Plan { footnotes: Note[]; endnotes: Note[]; moved: Map<string, string> }
type Styles = Pick<Doc, 'styles'>;
function plan(p: Parts, st: Styles & Pick<Doc, 'content'> = {}): Plan { const out: Plan = { footnotes: [], endnotes: [], moved: new Map() };
  for (const from of ['footnote', 'endnote'] as const) for (const note of p[KEY[from]] ?? []) { if (note.id === '2' || st.content?.some(({ story }) => story === from + note.id) || st.styles?.a === note.id) { out.moved.set(from, note.id); continue; } out[KEY[from]].push(note); } return out; }
function convert(m: Doc): { model: Doc; plan: Plan } { const p = plan(m, m); if (!p.moved.size) return { model: m, plan: p }; return { model: { ...m, footnotes: p.footnotes, endnotes: p.endnotes }, plan: p }; }
export function main(): string {
  const a: Doc = { blocks: ['a'], footnotes: [{ id: '1', blocks: [] }, { id: '2', blocks: [] }] }, b: Doc = { blocks: [], endnotes: [{ id: '3', blocks: [] }] };
  return [a, b].map(d => { const { model, plan: p } = convert(d); model.tag = 'x'; return JSON.stringify(model) + (model === d) + p.moved.size + (p.endnotes[0] === b.endnotes![0]); }).join() + JSON.stringify([a, b]);
}
`, ['main']));

test('members of a union written by such a key', t => compareStrings(t, `
interface Para { type: 'p'; a: number; b: number } interface Tab { type: 't'; a: number; b: number; rows: Block[] } type Block = Para | Tab;
const put = (b: Block, k: 'a' | 'b', n: number): void => { b[k] = n; };
export function main(): string { const p: Para = { type: 'p', a: 1, b: 2 }; const t: Block = { type: 't', a: 3, b: 4, rows: [p] }; put(p, 'a', 9); put(t, 'b', 8); return JSON.stringify(t); }
`, ['main']));
