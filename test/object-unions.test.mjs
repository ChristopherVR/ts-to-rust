import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';
import { dependencies, runRustMain, workspace as hostWorkspace } from './support/host.mjs';

// Unions of object types whose objects the program changes, or whose members' fields do not fit one
// record: each member is an object of a class of its own, under one root.

const U5 = `
interface Run { text: string; bold?: boolean; revision?: { author: string; id: string } }
interface Control { tag: string; blocks?: Block[] }
interface Paragraph { type: 'paragraph'; id: string; runs: Run[]; align?: 'left' | 'right'; contentControl?: Control }
interface Cell { blocks: Block[]; width?: number }
interface Table { type: 'table'; id: string; rows: Cell[][]; look?: { first: boolean }; contentControl?: Control }
type Block = Paragraph | Table;
interface Doc { blocks: Block[]; warnings: string[] }
function text(blocks: readonly Block[]): string {
  let out = '';
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'table') {
      out += '[' + block.rows.map(row => row.map(cell => text(cell.blocks)).join('|')).join('/') + ']';
      continue;
    }
    out += index + ':' + block.runs.map(run => run.text + (run.bold ? '*' : '')).join('') + ';';
  }
  return out;
}
function rename(blocks: Block[], prefix: string): void {
  blocks.forEach(block => {
    block.id = prefix + block.id;
    if (block.type === 'paragraph') { block.runs.push({ text: '+' }); block.align = 'left'; }
    else for (const row of block.rows) for (const cell of row) rename(cell.blocks, prefix + '.');
  });
}
function copyBlock(block: Block): Block {
  if (block.type === 'paragraph') return { ...block, runs: block.runs.map(run => ({ ...run })) };
  return { ...block, rows: block.rows.map(row => row.map(cell => ({ ...cell, blocks: cell.blocks.map(copyBlock) }))) };
}
function find(blocks: Block[], id: string): Block | undefined { return blocks.find(b => b.id === id); }
function paragraph(id: string, t: string): Paragraph { return { type: 'paragraph', id, runs: [{ text: t }] }; }
export function t1(): string {
  const doc: Doc = { blocks: [paragraph('p1', 'one'), { type: 'table', id: 't1', rows: [[{ blocks: [paragraph('p2', 'cell')] }]] }], warnings: [] };
  const copy = doc.blocks.map(copyBlock);
  rename(doc.blocks, 'x');
  const t = find(doc.blocks, 'xt1');
  if (t?.type === 'table') t.look = { first: true };
  const same = find(doc.blocks, 'xt1') === t;
  return text(doc.blocks) + '#' + text(copy) + JSON.stringify(doc) + JSON.stringify(copy) + same + (find(copy, 'nope')?.type ?? 'none');
}
export function t2(): string {
  const p = paragraph('p', 'a');
  const list: Block[] = [p];
  p.runs[0]!.text = 'b';
  p.id = 'q';
  const first = list[0]!;
  const { id, type } = first;
  const ids = new Map<string, Block>(list.map(b => [b.id, b]));
  const got = ids.get('q');
  return id + type + text(list) + (first === p) + (got === first) + list.includes(p) + list.indexOf(p) + list.filter(b => b.type === 'paragraph').length
    + ('rows' in first) + ('runs' in first);
}
export function t3(): string {
  const list: Block[] = [paragraph('p', 'a'), { type: 'table', id: 't', rows: [] }];
  const moved = list.map(b => b.type === 'paragraph' ? { ...b, id: b.id + '2' } : b);
  const wide = list.map((b): Block => ({ ...b, id: 'n' + b.id }));
  return JSON.stringify(moved) + JSON.stringify(wide) + (moved[1] === list[1]);
}
`;

const U6 = `
interface P { type: 'p'; id: string; runs: string[] }
interface T { type: 't'; id: string; rows: number[]; }
type B = P | T;
export function t3(): string {
  const list: B[] = [{ type: 'p', id: 'a', runs: ['x'] }, { type: 't', id: 't', rows: [] }];
  list[0]!.id = 'z';
  const wide = list.map((b): B => ({ ...b, id: 'n' + b.id }));
  return JSON.stringify(wide) + JSON.stringify(list);
}
export function t4(): string {
  const list: B[] = [{ type: 'p', id: 'a', runs: ['x'] }, { type: 't', id: 't', rows: [] }];
  list[0]!.id = 'z';
  const moved = list.map(b => b.type === 'p' ? { ...b, id: b.id + '2' } : b);
  return JSON.stringify(moved) + (moved[1] === list[1]);
}
export function t5(): string {
  const list: B[] = [{ type: 'p', id: 'a', runs: ['x'] }, { type: 't', id: 't', rows: [] }];
  list[0]!.id = 'z';
  const moved = list.map(b => ({ ...b, id: b.id + '2' }));
  return JSON.stringify(moved);
}
`;

const U7 = `
type Shape = { kind: 'circle'; r: number; label?: string } | { kind: 'rect'; w: number; h: number; label: string } | { kind: 'group'; items: Shape[] };
interface Err { error: string } interface Blank { blank: true }
type Value = number | string | boolean | null | Err | Blank | Value[];
function area(s: Shape): number {
  switch (s.kind) {
    case 'circle': return 3 * s.r * s.r;
    case 'rect': return s.w * s.h;
    case 'group': return s.items.reduce((sum, item) => sum + area(item), 0);
  }
}
function grow(s: Shape, by: number): void {
  if (s.kind === 'circle') s.r += by;
  else if (s.kind === 'rect') { s.w += by; s.h++; }
  else s.items.forEach(item => grow(item, by));
}
function show(v: Value): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return '[' + v.map(show).join() + ']';
  if (typeof v === 'object') return 'error' in v ? '#' + v.error : 'blank';
  return typeof v + ':' + v;
}
export function t1(): string {
  const shapes: Shape[] = [{ kind: 'circle', r: 1 }, { kind: 'group', items: [{ kind: 'rect', w: 2, h: 3, label: 'x' }] }];
  const before = shapes.map(area).join();
  grow({ kind: 'group', items: shapes }, 2);
  const labels = shapes.map(s => s.kind === 'group' ? 'g' : s.label ?? 'none').join();
  return before + '|' + shapes.map(area).join() + labels + JSON.stringify(shapes);
}
export function t2(): string {
  const list: Value[] = [1, 'a', true, null, { error: 'REF' }, { blank: true }, [2, { error: 'x' }]];
  return list.map(show).join(' ') + JSON.stringify(list);
}
export function t3(): string {
  const s: Shape = { kind: 'circle', r: 1 };
  const all = new Set<Shape>([s]);
  const byKind = new Map<string, Shape[]>();
  for (const { kind } of all) byKind.set(kind, [...all]);
  grow(s, 1);
  const { r } = s;
  return r + ':' + all.has(s) + byKind.get('circle')!.length + (byKind.get('circle')![0] === s) + typeof s;
}
export function t4(): string {
  const opt = (n: number): Shape | undefined => n > 0 ? { kind: 'circle', r: n } : undefined;
  const a = opt(1), b = opt(-1);
  if (a) grow(a, 1);
  return \`\${a?.kind}\${b?.kind}\${JSON.stringify({ a, b })}\`;
}
`;

const U9 = `
interface Base { id: string; hidden?: boolean }
interface TextEl extends Base { type: 'text'; text: string; style?: { size: number } }
interface GroupEl extends Base { type: 'group'; children: El[] }
interface ImageEl extends Base { type: 'image'; src: string; crop?: number[] }
type El = TextEl | GroupEl | ImageEl;
type Mark = { t: 'a'; n: number } | { t: 'b'; s: string };
const isText = (el: El): el is TextEl => el.type === 'text';
function visit(els: readonly El[], fn: (el: El, depth: number) => void, depth = 0): void {
  for (const el of els) { fn(el, depth); if (el.type === 'group') visit(el.children, fn, depth + 1); }
}
function make(): El[] {
  return [{ type: 'text', id: '1', text: 'hi' }, { type: 'group', id: '2', children: [{ type: 'image', id: '3', src: 's', crop: [1, 2] }, { type: 'text', id: '4', text: 'yo', style: { size: 2 } }] }];
}
export function t1(): string {
  const els = make();
  const out: string[] = [];
  visit(els, (el, depth) => { out.push(depth + el.id + (el.hidden ?? '-')); el.hidden = depth > 0; });
  visit(els, el => { if (isText(el)) el.text += '!'; if ('src' in el) el.src = 'z' + el.src; });
  const texts = els.filter(isText);
  texts.push({ type: 'text', id: '9', text: 'new' });
  texts[0]!.text += '?';
  return out.join() + JSON.stringify(els) + JSON.stringify(texts) + texts.map(t => t.text).join();
}
export function t2(): string {
  const els = make();
  const found = els.find((el): el is GroupEl => el.type === 'group');
  if (!found) return 'none';
  found.children.push(...make());
  found.children.splice(0, 1);
  const byId = new Map<string, El>();
  visit(els, el => byId.set(el.id, el));
  const third = byId.get('3');
  const img = byId.get('4');
  if (img && img.type === 'text' && img.style) img.style.size *= 2;
  return \`\${third?.id}\${third?.type === 'image' ? third.crop?.join('/') : ''}\${byId.size}\` + JSON.stringify(found);
}
export function t3(): string {
  const marks: Mark[] = [{ t: 'a', n: 1 }, { t: 'b', s: 'x' }];
  const undo: Mark[] = [];
  const top = marks.pop();
  if (top) undo.push(top);
  for (const m of marks) { if (m.t === 'a') m.n++; else m.s = ''; }
  const state: { current: Mark | null; all: Record<string, Mark> } = { current: null, all: {} };
  state.current = marks[0] ?? null;
  state.all['k'] = undo[0]!;
  if (state.current?.t === 'a') state.current.n *= 10;
  const k = state.all['k'];
  return JSON.stringify(state) + (k === top) + (state.current === marks[0]) + JSON.stringify(k);
}
export function t4(): string {
  const els = make();
  const copy = structuredClone(els);
  const first = els[0]!;
  first.id = 'changed';
  const sorted = [...els].sort((a, b) => a.id < b.id ? -1 : 1);
  const [head, ...rest] = sorted;
  return copy.map(el => el.id).join() + sorted.map(el => el.id).join() + head!.id + rest.length + els.some(el => el === head) + els.concat(copy).length;
}
`;

const A1 = `
type ErrorCode = '#A' | '#B';
interface Corner { row: number; col: number }
interface RefSpec { kind: 'cell' | 'area'; start: Corner; end: Corner }
interface StructuredRef { table?: string; specials: string[]; column?: string }
type Const = number | string | boolean | { error: ErrorCode };
export type Ast =
  | { type: 'number'; value: number }
  | { type: 'string'; value: string }
  | { type: 'error'; code: ErrorCode }
  | { type: 'ref'; ref?: RefSpec; spill?: boolean }
  | { type: 'structured'; ref: StructuredRef; text: string }
  | { type: 'array'; rows: Const[][] }
  | { type: 'unary'; op: '-' | '+'; operand: Ast }
  | { type: 'call'; name: string; args: Ast[] };
function show(a: Ast): string {
  switch (a.type) {
    case 'number': return String(a.value);
    case 'string': return JSON.stringify(a.value);
    case 'error': return a.code;
    case 'ref': return a.ref ? a.ref.kind + a.ref.start.row + ',' + a.ref.end.col : '#REF';
    case 'structured': { const r = a.ref; return (r.table ?? '-') + r.specials.join('|') + (r.column ?? '') + a.text; }
    case 'array': return a.rows.map(r => r.map(c => typeof c === 'object' ? c.error : String(c)).join(',')).join(';');
    case 'unary': return a.op + show(a.operand);
    case 'call': return a.name + '(' + a.args.map(show).join(',') + ')';
  }
}
export function t1(): string {
  const start: Corner = { row: 1, col: 2 };
  const spec: RefSpec = { kind: 'cell', start, end: start };
  const r: Ast = { type: 'ref', ref: spec };
  spec.start.row = 9;
  const list: Ast[] = [r, { type: 'ref', spill: true }, { type: 'structured', ref: { specials: ['a', 'b'], table: 'T' }, text: 'x' },
    { type: 'number', value: 1 }, { type: 'string', value: 's' }, { type: 'array', rows: [[1, 'a', { error: '#A' }], [true]] }];
  return show({ type: 'call', name: 'F', args: list }) + (r.type === 'ref' && r.ref === spec);
}
`;

const K1 = `
interface Node { name: string; parent?: Node; children: Node[]; meta: Record<string, Node>; seen: Map<string, Node>; group: Set<Node> }
type Leaf = { kind: 'leaf'; tags: string[] }; type Branch = { kind: 'branch'; left: Tree; right: Tree | null; note?: string };
type Tree = Leaf | Branch; type Cell = string | number | Leaf | Branch | (string | Leaf)[];
function node(name: string): Node { return { name, children: [], meta: {}, seen: new Map(), group: new Set() }; }
export function t1(): string {
  const root = node('root'), child = node('child');
  child.parent = root; root.children.push(child); root.meta['c'] = child; root.seen.set('r', root); root.group.add(child);
  const copy = structuredClone(root);
  child.name = 'changed'; root.children.push(node('late'));
  const c = copy.children[0]!;
  c.name += '!';
  return \`\${copy.children.length}\${c.name}\${c.parent === copy}\${copy.meta['c'] === c}\${copy.seen.get('r') === copy}\${copy.group.has(c)}\${copy.group.has(child)}\${root.children[0]!.name}\${copy === root}\`;
}
export function t2(): string {
  const leaf: Leaf = { kind: 'leaf', tags: ['a'] };
  const tree: Tree = { kind: 'branch', left: leaf, right: leaf };
  const copy = structuredClone<Tree>(tree);
  leaf.tags.push('b');
  tree.note = 'n';
  if (copy.kind === 'branch') { const l = copy.left; if (l.kind === 'leaf') l.tags.push('z'); return JSON.stringify(copy) + (copy.left === copy.right) + ('note' in copy) + Object.keys(copy).join() + JSON.stringify(tree); }
  return 'no';
}
export function t3(): string {
  const leaf: Leaf = { kind: 'leaf', tags: [] };
  const cells: Cell[] = [1, 'x', leaf, { kind: 'branch', left: leaf, right: null }];
  const copy = structuredClone(cells);
  leaf.tags.push('q');
  const third = copy[2];
  return JSON.stringify(copy) + JSON.stringify(cells) + (typeof third === 'object' && !Array.isArray(third) ? third === leaf : 0);
}
`;

const O1 = `
interface Item { id: string; note?: string | undefined; tags: string[]; extra?: number }
function strip(item: Item): string[] { item.extra = 5; item.note = undefined; return item.tags.map(t => t + '!'); }
export function t1(): string {
  const a: Item = { id: 'a', note: 'n', tags: ['x'] };
  const b = { ...a, tags: strip(a) };
  const c = { ...a, tags: strip(a) };
  return JSON.stringify(a) + JSON.stringify(b) + JSON.stringify(c) + Object.keys(b).join() + ('note' in b) + ('extra' in b) + ('note' in c);
}
export function t2(): string {
  const a: Item = { id: 'a', tags: ['x'] };
  a.extra = 1; a.note = 'z';
  const b = { ...a, tags: a.tags.map(t => t + '1') };
  const c = { ...b, id: 'c' };
  return JSON.stringify(b) + JSON.stringify(c);
}
`;

const INS = `
import { format, inspect } from 'node:util';
type S = { k: 'a'; n: number; id: string } | { k: 'b'; s: string; id: string; deep?: { list: S[] } };
export function f(): string {
  const list: S[] = [{ k: 'a', n: 1, id: 'x' }, { k: 'b', s: 'q', id: 'y' }];
  for (const x of list) { x.id += '!'; if (x.k === 'b') x.deep = { list: [{ k: 'a', n: 9, id: 'z' }] }; }
  return inspect(list) + format('%o|%j', list[0], list[1]) + inspect(list[1], { depth: 0 });
}
`;

const GUARDS = `
interface Limits { maxDepth?: number; maxNodes?: number }
interface Options { label?: string; limits?: Limits; onWarning?: (message: string) => void }
interface More extends Options { spans?: boolean }
const isLimits = (options: More | Limits): options is Limits => 'maxDepth' in options || 'maxNodes' in options;
function read(options?: More | Limits): string {
  const resolved: More = options ? isLimits(options) ? { limits: options } : options : {};
  resolved.onWarning?.('w');
  return \`\${resolved.label ?? 'none'} \${resolved.limits?.maxDepth ?? 'no'} \${resolved.limits?.maxNodes ?? 'no'} \${String(resolved.spans)}\`;
}
export function main(): string {
  const seen: string[] = [];
  return [read(), read({}), read({ label: 'a' }), read({ maxNodes: 4 }), read({ maxDepth: 1, maxNodes: 2 }), read({ limits: { maxDepth: 9 }, spans: true, onWarning: text => { seen.push(text); } }), seen.join()].join('|');
}
`;

const EMPTY = `
interface Limits { maxDepth?: number; maxNodes?: number }
interface Opts { label?: string; count?: number; tags?: string[] }
type U = Limits | Opts;
const isLimits = (o: U): o is Limits => 'maxDepth' in o || 'maxNodes' in o;
const isOpts = (o: U): o is Opts => !('maxDepth' in o);
function build(label?: string, depth?: number): U[] {
  const out: U[] = [{}, { maxDepth: 1 }, { label: 'x' }, { maxNodes: 2 }, { count: 3, tags: ['a'] }];
  if (label !== undefined) out.push({ label });
  if (depth !== undefined) out.push({ maxDepth: depth });
  return out;
}
export function reads(): string {
  return build('q', 7).map(o => isLimits(o) ? \`L\${o.maxDepth}\${o.maxNodes}\` : \`O\${o.label}\${o.count}\${o.tags?.length}\`).join();
}
export function otherWay(): string {
  return build('q', 7).map(o => isOpts(o) ? \`O\${o.label}\${o.count}\${o.tags?.join()}\` : \`L\${o.maxDepth}\${o.maxNodes}\`).join();
}
export function writes(): string {
  const all = build('q', 7);
  for (const o of all) { if (isOpts(o)) { o.label = (o.label ?? '') + '!'; o.count = 1; } else { o.maxNodes = 5; } }
  return JSON.stringify(all) + all.map(o => Object.keys(o).join('+')).join();
}
export function spreads(): string {
  const out: string[] = [];
  for (const o of build('q', 7)) { if (isOpts(o)) { out.push(String(o.count)); } }
  return out.join();
}
export function keys(): string {
  const out: string[] = [];
  for (const o of build('q', 7)) if (isOpts(o)) out.push(Object.keys(o).join('+'), JSON.stringify(o), String('label' in o), String('maxNodes' in o));
  return out.join();
}
export function destructured(): string {
  const out: string[] = [];
  for (const o of build('q', 7)) if (isOpts(o)) { const { label = 'none', count } = o; out.push(label + count); }
  return out.join();
}
`;

const TAKEN = `
interface A { kind: 'a'; id: string; size?: number }
interface B { kind: 'b'; id: string; note?: string }
type U = A | B;
const lying = (u: U): u is B => u.id.startsWith('b');
export function guard(): string {
  const all: U[] = [{ kind: 'a', id: 'b1', size: 3 }, { kind: 'b', id: 'x', note: 'n' }, { kind: 'b', id: 'b2' }];
  return all.map(u => lying(u) ? \`B\${u.id}\${u.note}\${u.kind}\` : \`A\${u.id}\${u.size}\${u.kind}\`).join();
}
export function change(): string {
  const all: U[] = [{ kind: 'a', id: 'b1', size: 3 }, { kind: 'b', id: 'x', note: 'n' }];
  for (const u of all) { if (lying(u)) { u.note = 'w'; u.id += '+'; } else { u.size = 8; } }
  return JSON.stringify(all);
}
export function casts(): string {
  const all: U[] = [{ kind: 'a', id: 'b1', size: 3 }, { kind: 'b', id: 'x', note: 'n' }];
  const as = all[0]! as B;
  as.note = 'cast';
  const back = as as U as A;
  return \`\${as.note} \${back.size} \${JSON.stringify(all)} \${all[0] === as} \${Object.keys(as).join()}\`;
}
export function retag(): string {
  const all: U[] = [{ kind: 'a', id: 'b1', size: 3 }, { kind: 'b', id: 'x', note: 'n' }];
  for (const u of all) { u.kind = 'b'; if (u.kind === 'b') u.note = (u.note ?? '-') + 'z'; }
  return JSON.stringify(all) + all.map(u => u.kind === 'b' ? \`\${u.note}\` : \`\${u.size}\`).join();
}
`;

const HONEST = `
interface A { kind: 'a'; id: string; size: number }
interface B { kind: 'b'; id: string; note: string }
interface C { kind: 'c'; text: string }
type U = A | B | C;
const isB = (u: U): u is B => u.kind === 'b';
const isAB = (u: U): u is A | B => u.kind === 'a' || u.kind === 'b';
function isKind<K extends U['kind']>(u: U, kind: K): u is Extract<U, { kind: K }> { return u.kind === kind; }
export function honest(): string {
  const all: U[] = [{ kind: 'a', id: 'b1', size: 3 }, { kind: 'b', id: 'x', note: 'n' }, { kind: 'c', text: 't' }];
  for (const u of all) if (isB(u)) u.note += '!'; else if (isAB(u)) u.size++; else u.text += '?';
  return JSON.stringify(all) + all.map(u => isKind(u, 'c') ? u.text : u.id).join();
}
`;

const PASSED = `
interface Limits { maxDepth?: number }
interface Parse { label?: string; limits?: Limits; onWarning?: (message: string) => void }
interface More extends Parse { spans?: boolean }
const isLimits = (options: More | Limits): options is Limits => 'maxDepth' in options;
function parse(text: string, options: Parse): string { options.onWarning?.('w'); return \`\${text} \${options.label ?? 'none'} \${options.limits?.maxDepth ?? 'no'}\`; }
function read(options?: More | Limits): string {
  const resolved: More = options ? isLimits(options) ? { limits: options } : options : {};
  return parse('t', resolved);
}
export function main(): string {
  const seen: string[] = [];
  return [read(), read({}), read({ label: 'a' }), read({ maxDepth: 1 }), read({ limits: { maxDepth: 9 }, spans: true, onWarning: text => { seen.push(text); } }), seen.join()].join('|');
}
`;

const WIDER = `
interface Base { id: string; note?: string }
interface Para extends Base { type: 'p'; runs: string[] }
interface Table extends Base { type: 't'; rows: number }
type Block = Para | Table;
function bump(b: Block): void { b.id += '!'; if (b.type === 'p') b.runs.push('r'); else b.rows++; }
function label(b: Base, prefix = 'x'): string { return \`\${prefix}\${b.id}\${b.note ?? '-'}\`; }
function rename(b: Base): Base { b.note = 'n' + b.id; return b; }
function ids(all: readonly Base[]): string { return all.map(b => b.id).join(); }
function first(all: Base[]): Base | undefined { return all[0]; }
export function run(): string {
  const blocks: Block[] = [{ type: 'p', id: '1', runs: [] }, { type: 't', id: '2', rows: 1, note: 'q' }];
  blocks.forEach(bump);
  const out = blocks.map(b => label(b));
  const same = rename(blocks[0]!);
  out.push(String(same === blocks[0]), JSON.stringify(same), JSON.stringify(blocks), ids(blocks), String(first(blocks) === blocks[0]));
  const plain: Base = { id: 'own' };
  rename(plain);
  out.push(label(plain), JSON.stringify(plain), Object.keys(same).join('+'), Object.keys(plain).join('+'));
  const maybe: Base | undefined = blocks.find(b => b.id.startsWith('2'));
  out.push(maybe?.note ?? 'none', JSON.stringify(plain), String(ids([{ id: 'z' }])));
  return out.join('|');
}
`;

const ROUTES = `
interface A { kind: 'a'; id: string; size?: number }
interface B { kind: 'b'; id: string; note?: string }
type U = A | B;
const touch = (u: U) => { u.id += '.'; };
export function r1(): string {
 const bs: B[] = [{ kind: "b", id: "1" }]; const us: U[] = bs; const a: A = { kind: "a", id: "2", size: 4 }; us.push(a); touch(a); return bs.map(b => \`\${b.note}\${b.id}\${b.kind}\`).join() + JSON.stringify(bs);
}
function pick<T extends U>(u: U): T { return u as T; }
export function r2(): string {
 const a: U = { kind: "a", id: "2", size: 4 }; touch(a); const b = pick<B>(a); return \`\${b.note}\${b.id}\` + JSON.stringify(b);
}
export function r4(): string {
 const m = new Map<string, B>(); const us: Map<string, U> = m; const a: A = { kind: "a", id: "2", size: 4 }; us.set("k", a); touch(a); return \`\${m.get("k")?.note}\${m.get("k")?.id}\`;
}
interface H { on(b: U): string }
export function r5(): string {
 const h: H = { on(b: B) { return \`\${b.note}\${b.id}\`; } }; const a: A = { kind: "a", id: "2", size: 4 }; touch(a); return h.on(a);
}
export function r7(): string {
 const a: A = { kind: "a", id: "2", size: 4 }; touch(a); const m = new Map<string, U>([["k", a]]); const n = m as Map<string, B>; return \`\${n.get("k")?.note}\${n.get("k")?.id}\`;
}
function assertB(x: U): asserts x is B { if (x.id === "") throw new Error("no"); }
export function r10(): string {
 const a: U[] = [{ kind: "a", id: "2", size: 4 }]; a.forEach(touch); const u = a[0]!; assertB(u); return \`\${u.note}\${u.id}\`;
}
const f = (b: B): string => \`\${b.note}\${b.id}\`;
export function r11(): string {
 const g = f as (u: U) => string; const a: A = { kind: "a", id: "2", size: 4 }; touch(a); return g(a);
}
export function r12(): string {
 const a: U[] = [{ kind: "a", id: "2", size: 4 }, { kind: "b", id: "3" }]; a.forEach(touch); const bs = a.filter((u): u is B => u.id > "1"); return bs.map(b => \`\${b.note}\${b.id}\`).join();
}
`;

test('blocks of a document are changed, copied and compared as in JavaScript', t => compareStrings(t, U5, ['t1', 't2', 't3']));
test('a changed variant is spread into the variant it is of', t => compareStrings(t, U6, ['t3', 't4', 't5']));
test('shapes changed through a narrowed parameter, and values beside primitives', t => compareStrings(t, U7, ['t1', 't2', 't3', 't4']));
test('elements narrowed by predicates, held in Maps, popped and cloned', t => compareStrings(t, U9, ['t1', 't2', 't3', 't4']));
test('variants that give one field different object types', t => compareStrings(t, A1, ['t1']));
test('structuredClone copies objects that hold each other and variants', t => compareStrings(t, K1, ['t1', 't2', 't3']));
test('the presence and order of properties of a spread object are read before later initializers run', t => compareStrings(t, O1, ['t1', 't2']));
test('changed variants are printed as Node.js prints them', t => compareStrings(t, INS, ['f']));
test('an object a type guard takes for another member has the properties it was made with', t => compareStrings(t, GUARDS, ['main']));
test('objects that fit several members are read, changed and listed as either', t => compareStrings(t, EMPTY, ['reads', 'otherWay', 'writes', 'spreads', 'keys', 'destructured']));
test('guards that lie, assertions and changed discriminants give an object of another member', t => compareStrings(t, TAKEN, ['guard', 'change', 'casts', 'retag']));
test('guards that tell the members apart leave required properties required', t => compareStrings(t, HONEST, ['honest']));
test('containers, functions and type parameters give an object of another member', t => compareStrings(t, ROUTES, ['r1', 'r2', 'r4', 'r5', 'r7', 'r10', 'r11', 'r12']));
test('an object of a member is passed as an interface it extends', async t => {
  await t.test('required', t => compareStrings(t, PASSED, ['main']));
  await t.test('with a default', t => compareStrings(t, PASSED.replace('options: Parse)', 'options: Parse = {})'), ['main']));
  await t.test('changed, compared and in arrays', t => compareStrings(t, WIDER, ['run']));
});
test('an object of a member is seen as another object type', t => compareStrings(t, "type S = { k: 'a'; n: number; id: string } | { k: 'b'; s: string; id: string };\nfunction change(x: S): void { x.id += '!'; }\n"
  + "export function f(): string { const list: S[] = [{ k: 'a', n: 1, id: 'x' }]; const o: { id: string } = list[0]!; o.id = 'z'; list.forEach(change); return o.id + JSON.stringify(list); }", ['f']));

test('object rest of a changed union gives the other properties of the member', t => compareStrings(t, `
type S = { k: 'a'; n: number; id: string } | { k: 'b'; s: string; id: string };
function change(x: S): void { x.id += '!'; }
function f(x: S): string { change(x); const { id, ...rest } = x; change(x); return id + x.id + rest.k + JSON.stringify(rest) + (rest.k === 'a' ? rest.n : rest.s); }
export function main(): string { return f({ k: 'a', n: 1, id: 'x' }) + f({ id: 'y', s: 't', k: 'b' }); }
`, ['main']));

const PAIRS = `
type S = { k: 'a'; n: number; id: string } | { k: 'b'; s: string; id: string; list: string[] };
type B = Extract<S, { k: 'b' }>;
function change(x: S): void { x.id += '!'; }
function a(n: number): S { return { k: 'a', n, id: 'a' + n }; }
function b(s: string): S { return { k: 'b', s, id: s, list: [s, 'z'] }; }
function len(x: B): number { const { s, list } = x; return s.length + list.length; }
function both(x: S, y: S): string {
  change(x); if (x.k !== 'b' && y.k !== 'b') return 'none';
  const [one, other, swapped] = x.k === 'b' ? [x, y, false] : [y, x, true]; const held = one as B; held.s += 'z'; change(other);
  return len(held) + held.s + (other.k === 'a' ? other.n : other.s) + swapped + (held === one) + (one as B).list.join();
}
function pair(x: B, y: S): [B, S] { return [x, y]; }
function pairs(x: S, y: S): string {
  change(x); if (x.k !== 'b') return 'none'; const [one, other] = pair(x, y); one.s += '?';
  const mixed: [B, number] = [x, 3]; const [c, n] = mixed; const same: [B, B] = [x, x]; same[1].s += '+';
  const [p, q] = y.k === 'b' ? [y, x] : [x, y]; change(p);
  return one.s + c.s + n + other.id + p.id + q.id + (same[0] === x) + JSON.stringify(same);
}
function narrowed(x: S): string { const all = [x]; if (x.k !== 'b') { const { n } = x; return String(n + all.length); } const { s, list } = x; return s + list.length; }
export function main(): string {
  return [both(a(1), b('q')), both(b('q'), a(1)), both(b('q'), b('r')), both(a(1), a(2)), pairs(b('m'), a(4)), pairs(b('m'), b('o')), pairs(a(1), a(2)), narrowed(a(5)), narrowed(b('w'))].join('\\n');
}
`;
test('pairs of narrowed objects, and objects asserted to be of a member', t => compareStrings(t, PAIRS, ['main']));
test('an assertion of a member stops the program where the object is of another one', t => {
  const space = hostWorkspace(t);
  space.write('entry.ts', "type S = { k: 'a'; n: number; id: string } | { k: 'b'; s: string; id: string };\nfunction change(x: S): void { x.id += '!'; }\n"
    + "function f(x: S): string { change(x); return (x as Extract<S, { k: 'b' }>).s; }\n"
    + "export function right(): string { return f({ k: 'b', s: 'yes', id: 'i' }); }\nexport function wrong(): string { return f({ k: 'a', n: 1, id: 'i' }); }\n");
  success(space.compile());
  const run = runRustMain(space.read('generated.rs'), dependencies(space), `#[allow(dead_code, unused_imports)]
mod generated;
fn main() {
    println!("{}", String::from_utf16_lossy(&generated::right()));
    std::panic::set_hook(Box::new(|info| println!("{info}")));
    assert!(std::panic::catch_unwind(generated::wrong).is_err());
}
`);
  const [right, ...stopped] = success(run).split(/\r?\n/u);
  assert.equal(right, 'yes');
  assert.match(stopped.join(' '), /asserted to be .* is of another member of its union/u);
});

test('forms of changed unions that are not exact are refused', async t => {
  const S = "type S = { k: 'a'; n: number; id: string } | { k: 'b'; s: string; id: string };\nfunction change(x: S): void { x.id += '!'; }\n";
  const REFUSED = [
    ['a guard that takes a member for one with more required properties', `${S}const isB = (x: S): x is Extract<S, { k: 'b' }> => x.id > 'b';\nexport function f(x: S): string { change(x); return isB(x) ? x.s : ''; }`, /s may be missing here: the type guard on line 3/u],
    ['an assertion of a member with more required properties that a catch clause could see fail', `${S}export function f(x: S): string { change(x); try { return (x as Extract<S, { k: 'b' }>).s; } catch { return ''; } }`, /s may be missing here: the type assertion/u],
    ['a dynamic value', `${S}function show(x: unknown): string { return typeof x === 'object' && x !== null && 'item' in x ? JSON.stringify(x.item) : ''; }\nexport function f(x: Extract<S, { k: 'a' }>): string { change(x); return show({ item: x }); }`, /cannot become a dynamically typed value/u],
  ];
  for (const [name, source, message] of REFUSED) {
    await t.test(name, t => {
      const { write, compile } = workspace(t);
      write('entry.ts', source);
      const result = compile();
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
    });
  }
});
