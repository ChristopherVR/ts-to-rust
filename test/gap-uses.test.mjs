// Uses that show the gaps and plain properties of arrays written at any index and held by objects
// (src/gap-arrays.mjs, src/gap-helpers.mjs, src/gap-extras.mjs), as an application writes them:
// output, copies, keys, destructuring and writes used as values. Each program is compared with Node.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('the array and its holders are printed as Node prints them', t => matchesNode(t, `
import { inspect } from 'node:util';
interface Board { name: string; scores: number[] }
function setScore(b: Board, i: number, v: number): void { b.scores[i] = v; }
export function run(): string {
  const b: Board = { name: 'main', scores: [1, 2] };
  const out: string[] = [];
  out.push(inspect(b));
  setScore(b, 3, 9);
  out.push(inspect(b), inspect(b.scores), String(b.scores), \`\${b.scores}\`, b.scores.toString());
  setScore(b, -1, 5);
  setScore(b, 1.5, 6);
  out.push(inspect(b), inspect(b.scores));
  const m = new Map<string, Board>([['x', b]]);
  out.push(inspect(m), inspect([b.scores]), inspect({ rows: [b.scores, [1]] }));
  console.log(b, b.scores);
  return out.join('\\n');
}
`));

test('console methods and formats show the gaps and properties', t => matchesNode(t, `
import { inspect, format } from 'node:util';
type Row = { id: number; tags: string[] };
function tag(r: Row, i: number, t: string) { r.tags[i] = t; }
export function run(): string {
  const rows: Row[] = [{ id: 1, tags: ['a'] }, { id: 2, tags: [] }];
  tag(rows[0]!, 2, 'c'); tag(rows[1]!, NaN, 'n'); tag(rows[1]!, 1, 'k');
  console.log(rows); console.log('%o', 1, rows[0]!.tags); console.error(rows[1]!.tags); console.table(rows[1]!.tags);
  console.log('%j|%s|%d', rows[1]!.tags, rows[0]!.tags, 3);
  const o = { ...rows[0]!, extra: true };
  return [inspect(rows), format('%s', rows[1]!.tags), inspect(o), inspect(new Set([rows[1]!.tags])), inspect(rows, { depth: 0 }), inspect(rows, { compact: false }),
    inspect([rows[0]!.tags.concat(rows[1]!.tags)]), rows[0]!.tags.concat('z', ['y']).join()].join('\\n');
}
`));

test('a class instance holding the arrays is inspected', t => compareStrings(t, `
import { inspect } from 'node:util';
class Inventory {
  readonly slots: string[] = [];
  owner = 'me';
  put(i: number, item: string): void { this.slots[i] = item; }
  get(i: number): string { return this.slots[i] ?? 'empty'; }
}
interface Save { inv: Inventory; when: number }
export function run(): string {
  const inv = new Inventory();
  inv.put(0, 'sword'); inv.put(4, 'shield');
  const save: Save = { inv, when: 3 };
  const a = inspect(inv);
  inv.put(-2, 'hidden');
  return a + '\\n' + inspect(save) + '\\n' + inv.get(-2) + inv.get(2) + '\\n' + inspect([...inv.slots]);
}
`, ['run']));

test('keys, values, entries, membership and for...in list what is there', t => compareStrings(t, `
import { inspect } from 'node:util';
interface Sheet { cells: string[]; sizes: number[] }
function set(s: Sheet, i: number, v: string): string { return s.cells[i] = v; }
class Doc { sheets = new Map<string, Sheet>(); of(k: string): Sheet { let s = this.sheets.get(k); if (!s) { s = { cells: [], sizes: [] }; this.sheets.set(k, s); } return s; } }
export function run(): string {
  const d = new Doc(); const out: string[] = [];
  out.push(set(d.of('a'), 3, 'x'), set(d.of('a'), -2, 'neg'), set(d.of('b'), 0, 'y'));
  const s = d.of('a');
  out.push(Object.keys(s.cells).join(), Object.values(s.cells).join(), JSON.stringify(Object.entries(s.cells)));
  for (const i of [0, 3, 4, -2, 2.5]) out.push(String(i in s.cells), String(Object.hasOwn(s.cells, i)));
  for (const k in s.cells) out.push(k + '=' + s.cells[Number(k)]);
  for (const k in s.cells) { if (k === '3') continue; out.push(k); }
  out.push(inspect(d), inspect(d.sheets), String(s.cells), \`<\${s.cells}>\`, '' + s.cells);
  const [a, , , b = 'dflt', c = 'none', ...rest] = s.cells;
  out.push(String(a), b, c, inspect(rest));
  s.cells.length = 6;
  out.push(inspect(s), String(s.cells.length), s.cells.join('|'));
  delete s.cells[3];
  out.push(inspect(s.cells), JSON.stringify(s));
  return out.join('\\n');
}
`, ['run']));

test('concat keeps the gaps of the receiver and of each argument', t => compareStrings(t, `
import { inspect } from 'node:util';
interface Log { lines: string[] }
function write(l: Log, i: number, s: string): void { l.lines[i] = s; }
function merge(a: Log, b: Log): Log { return { lines: a.lines.concat(b.lines) }; }
export function run(): string {
  const a: Log = { lines: ['a'] };
  const b: Log = { lines: ['b', 'c'] };
  write(a, 2, 'z'); write(b, 4, 'y');
  const m = merge(a, b);
  const more = m.lines.concat('one', ['two', 'three']);
  const plain = ['p'].concat(a.lines);
  let n = 0; m.lines.forEach(() => n++);
  return [m.lines.join(), m.lines.length, n, more.length, more.join('-'), plain.join(), inspect(m), inspect(plain)].join('\\n');
}
`, ['run']));

test('writes are values', t => compareStrings(t, `
interface Row { country: string; year: number; amount: number }
interface Memo { cache: number[] }
function fib(m: Memo, n: number): number {
  const hit = m.cache[n];
  if (hit !== undefined) return hit;
  if (n < 2) return m.cache[n] = n;
  return m.cache[n] = fib(m, n - 1) + fib(m, n - 2);
}
function bucket(rows: Row[]): Map<number, Row[]> {
  const byYear = new Map<number, Row[]>();
  for (const r of rows) { const list = byYear.get(r.year) ?? []; list.push(r); byYear.set(r.year, list); }
  return byYear;
}
function groupByMod(xs: number[], k: number): number[][] {
  const groups: number[][] = [];
  for (const x of xs) { const g = groups[x % k] ?? (groups[x % k] = []); g.push(x); }
  return groups;
}
export function run(): string {
  const m: Memo = { cache: [] };
  const a = fib(m, 20);
  const g = groupByMod([1, 2, 4, 5, 7, 8], 3);
  let last = 0;
  const box = { xs: [1, 2, 3] };
  const put = (i: number, v: number) => { last = box.xs[i] = v; };
  put(5, 8);
  return [a, m.cache.length, bucket([{ country: 'x', year: 3, amount: 1 }]).size, g.map(r => r.join()).join('|'), g.length, last, box.xs.join()].join('\\n');
}
`, ['run']));

test('writes used as values evaluate and throw in order', t => compareStrings(t, `
import { inspect } from 'node:util';
interface B { v: number[] }
const log: string[] = [];
function box(b: B, name: string): B { log.push(name); return b; }
function at(i: number): number { log.push('i' + i); return i; }
function val(n: number): number { log.push('v' + n); if (n > 90) throw new RangeError('too big'); return n; }
export function run(): string {
  log.length = 0;
  const b: B = { v: [1] };
  const r: number[] = [];
  r.push(box(b, 'a').v[at(3)] = val(4));
  try { r.push(box(b, 'b').v[at(5)] = val(99)); } catch (e) { r.push(-1); log.push((e as Error).message); }
  let k = 0; const s = b.v[k++] = b.v[k + 2] = val(7);
  const more = b.v.concat(val(5), [val(6)]);
  const c = b.v; const d = [s, c === b.v ? 1 : 0, more.length];
  try { log.push(String(b.v.concat([1]).length), inspect(b.v.toString())); } finally { log.push('end'); }
  return [log.join(' '), inspect(b), inspect(more), r.join(), d.join(), k].join('\\n');
}
`, ['run']));

test('logical assignments store and give values', t => compareStrings(t, `
interface Counts { n: number[]; names: string[] }
function touch(c: Counts, i: number, s: string): void {
  c.n[i] ||= 10;
  c.n[i] += 1;
  c.names[i] ||= s;
  c.names[i] &&= c.names[i] + '!';
  c.n[i] &&= 5;
  c.names[i] ??= 'never';
}
export function run(): string {
  const c: Counts = { n: [], names: [] };
  touch(c, 0, 'a'); touch(c, 2, 'b'); touch(c, 2, 'c');
  return c.n.join() + '|' + c.names.join();
}
`, ['run']));

test('writes as values and groups in async functions and closures', t => compareAwaited(t, `
interface Cache { memo: number[]; groups: string[][] }
const wait = (): Promise<void> => new Promise(r => setTimeout(r, 0));
async function fill(c: Cache, i: number): Promise<number> { await wait(); return c.memo[i] ??= i * 2; }
function group(c: Cache, k: number): string[] { return c.groups[k] ?? (c.groups[k] = []); }
export async function run(): Promise<string> {
  const c: Cache = { memo: [], groups: [] };
  const a = await fill(c, 4); const b = await fill(c, 4); const d = await fill(c, 1);
  group(c, 2).push('x'); group(c, 2).push('y'); group(c, 0).push('z');
  let n = 0; const next = (): number => ++n;
  c.memo[next()] ||= 50; c.memo[2] ||= next(); c.memo[4] &&= 9; c.memo[3] &&= next();
  const seen: number[] = []; const each = () => { for (const [i, v] of c.memo.entries()) seen.push(i + (v ?? 100)); }; each();
  const r = (c.memo[7] ||= 3);
  await Promise.all([fill(c, 9), fill(c, 10)]);
  return JSON.stringify(c) + a + b + d + n + seen.join() + r;
}
`, ['run']));

test('increments used as values', t => compareStrings(t, `
import { inspect } from 'node:util';
interface C { memo: number[] }
export function run(): string {
  const c: C = { memo: [] }; const i = [1, 5]; for (const k of i) c.memo[k] = k;
  const x = c.memo[1]!++; const y = --c.memo[5]!; const z = (c.memo[9] ??= 4);
  return [x, y, z, inspect(c), JSON.stringify(c)].join(' ');
}
`, ['run']));

test('destructuring by position reads gaps as undefined', t => compareStrings(t, `
interface Grid { cells: number[] }
function put(g: Grid, i: number, v: number): void { g.cells[i] = v; }
export function run(): string {
  const g: Grid = { cells: [] };
  put(g, 1, 4); put(g, 3, 5);
  const [a, b, c = 7, ...rest] = g.cells;
  const [first] = g.cells;
  const [, second] = g.cells;
  const head = first === undefined ? 'none' : first.toFixed(1);
  return [String(a), String(b), String(c), rest.length, rest.join(), head, \`\${second}\`, (second ?? 0) + 1].join('\\n');
}
`, ['run']));

test('patterns in parameters, loops and other patterns', t => compareStrings(t, `
interface B { rows: number[][]; m: Map<string, number[]> }
function put(b: B, y: number, x: number, v: number): void { const row = b.rows[y] ?? (b.rows[y] = []); row[x] = v; }
const first = ([a, b = 8]: number[]): number => (a ?? 0) * 10 + b;
export function run(): string {
  const b: B = { rows: [], m: new Map() }; put(b, 0, 2, 5); put(b, 1, 0, 6); put(b, 1, 1, 7);
  b.m.set('x', b.rows[0]!); b.m.set('y', [4]);
  const out: string[] = [];
  for (const [p, q, r = -1] of b.rows) out.push([p, q, r].join('/'));
  for (const [k, [p, ...rest]] of b.m) out.push(k + p + rest.length);
  out.push(b.rows.map(([p]) => String(p)).join(), b.rows.map(first).join(), String(first(b.rows[0]!)));
  return out.join(' ');
}
`, ['run']));

test('patterns of a record field and of a parameter', t => compareStrings(t, `
interface B { v: number[]; name: string }
function f({ v: [a, , c = 9, ...rest], name }: B): string { return [a, c, rest.length, name].join(); }
function g([a, b = 3]: number[]): string { return a + '/' + b; }
export function run(): string { const b: B = { v: [], name: 'n' }; b.v[3] = 1; const alias = b.v; const out = [f(b), g(b.v)]; alias.push(4); alias[0] = 6; const { v: [p, q = 2] } = b; return out.join('|') + f(b) + g(alias) + p + q; }
`, ['run']));

test('stored undefined elements are not gaps', t => compareStrings(t, `
import { inspect } from 'node:util';
interface B { v: number[] }
function put(b: B, i: number, v: number): void { b.v[i] = v; }
export function run(): string {
  const b: B = { v: [1] }; put(b, 3, 4); put(b, -1, 0);
  const s: B = { v: [...b.v] }; put(s, 6, 1);
  const out: string[] = [inspect(b.v), inspect(s.v), inspect(b.v.toString()), inspect(s.v.concat(b.v)), inspect(s.v.slice(1)), inspect([...s.v])];
  out.push(Object.keys(s.v).join(), Object.keys(b.v).join(), inspect(Object.values(s.v)), JSON.stringify(Object.entries(s.v)), String(1 in s.v) + String(1 in b.v) + String(5 in s.v));
  let n = 0; for (const k in s.v) n += Number(k); out.push(String(n));
  out.push(inspect(structuredClone(s.v)), inspect(s.v.flat()), String(s.v.flat().length));
  s.v.copyWithin(4, 0, 2); out.push(inspect(s.v)); s.v.reverse(); out.push(inspect(s.v)); s.v.fill(0, 5); out.push(inspect(s.v));
  const m = Array.from(b.v); out.push(inspect(m)); const [p, q, ...rest] = s.v; out.push(inspect([p, q]), inspect(rest));
  delete s.v[0]; out.push(inspect(s)); s.v.length = 2; out.push(inspect(s));
  return out.join('\\n');
}
`, ['run']));

test('the copying methods of ES2023', t => compareStrings(t, `
import { inspect } from 'node:util';
interface Track { marks: number[] }
const set = (t: Track, i: number, v: number): void => { t.marks[i] = v; };
export function run(): string {
  const t: Track = { marks: [5, 1] };
  set(t, 4, 3);
  const r = t.marks.toReversed();
  const s = t.marks.toSorted((a, b) => a - b);
  const w = t.marks.with(0, 7);
  const f = [t.marks, [8]].flat();
  const cp = t.marks.slice().copyWithin(0, 3);
  let err = '';
  try { t.marks.with(9, 1); } catch (e) { err = (e as Error).name; }
  return [r, s, w, f, cp].map(x => inspect(x)).join('\\n') + err + t.marks.toString();
}
`, ['run'], {}, false, { lib: ['ES2023', 'DOM'], target: 'ES2022' }));

test('flat leaves the gaps out', t => compareStrings(t, `
import { inspect } from 'node:util';
interface B { xs: number[]; g: number[][] }
function put(b: B, i: number, v: number): void { b.xs[i] = v; const row = b.g[0]; if (row) row[i] = v; }
export function run(): string {
  const b: B = { xs: [], g: [[1], [2]] }; put(b, 3, 4);
  const s = [...b.xs]; b.g.push(s); s[7] = 1;
  return [inspect(b), inspect(b.xs.flat()), inspect(b.g.flat()), inspect(s), inspect(s.flat()), inspect(s.concat(b.xs, 9))].join('\\n') + b.g.flat().length;
}
`, ['run']));

test('structuredClone copies gaps, properties and shared arrays', t => compareStrings(t, `
import { inspect } from 'node:util';
interface Node { name: string; tags: string[]; meta?: { sizes: number[] } }
interface Doc { rows: number[][]; first: number[]; nodes: Node[]; size: [number, number] }
function put(d: Doc, y: number, x: number, v: number): void { const r = d.rows[y]; if (r) r[x] = v; }
export function run(): string {
  const row = [1]; const d: Doc = { rows: [row, [2], row], first: row, nodes: [{ name: 'a', tags: ['t'], meta: { sizes: [1] } }, { name: 'b', tags: [] }], size: [1, 2] };
  put(d, 0, 3, 7); put(d, 1, -1, 5); const spread = [...row]; d.rows.push(spread);
  const c = structuredClone(d); const before = inspect(c);
  c.rows[0]![0] = 100; c.nodes[0]!.tags.push('u'); c.nodes[0]!.name = 'z'; c.nodes[0]!.meta!.sizes.push(4); put(c, 1, 5, 1); put(d, 0, 1, 8);
  const only = structuredClone(d.rows[1]!); only.push(3);
  return [before, inspect(c), inspect(d), inspect(only), c.first === c.rows[0], c.first === d.first, c.rows[2] === c.first].join('\\n');
}
`, ['run']));

test('an undo history of cloned states', t => compareStrings(t, `
import { inspect } from 'node:util';
interface S { xs: number[]; ys: string[]; undo: number[][] }
class Store {
  state: S = { xs: [], ys: [], undo: [] };
  private history: S[] = [];
  set(i: number, v: number): void { this.history.push(structuredClone(this.state)); this.state.xs[i] = v; this.state.ys[v] = \`#\${i}\`; }
  back(): void { const h = this.history.pop(); if (h) this.state = h; }
}
export function run(): string {
  const s = new Store(); s.set(2, 1); s.set(-1, 3); s.set(0, 0);
  const now = inspect(s.state); s.back(); const one = inspect(s.state); s.back();
  return [now, one, inspect(s.state), Object.keys(structuredClone(s.state).xs).join()].join('\\n');
}
`, ['run']));

test('a game with history, printed', t => matchesNode(t, `
import { inspect } from 'node:util';
type Cell = 'X' | 'O' | null;
interface Game { board: Cell[]; history: number[]; turn: 'X' | 'O' }
const start = (): Game => ({ board: Array<Cell>(9).fill(null), history: [], turn: 'X' });
function play(g: Game, i: number): Game {
  if (g.board[i]) return g;
  const board = [...g.board];
  board[i] = g.turn;
  return { board, history: g.history.concat(i), turn: g.turn === 'X' ? 'O' : 'X' };
}
export function run(): string {
  let g = start();
  for (const m of [4, 0, 4, 8, 11]) g = play(g, m);
  const [a, b, c] = g.board;
  console.log(g);
  return inspect(g) + JSON.stringify(g.board) + [a, b, c].join('/') + \`\${g.board}\`;
}
`));

test('elements of types declared in a function', t => compareStrings(t, `
function run1(): string {
  type Item = { n: number }; interface Box { items: Item[] }
  const put = (b: Box, i: number, v: Item): Item => b.items[i] = v;
  const b: Box = { items: [] }; const x = put(b, 2, { n: 1 }); x.n = 5; put(b, 0, x);
  return JSON.stringify(b) + b.items.filter(i => i.n > 1).length + b.items.length;
}
export function run(): string {
  const seen: string[] = [];
  class Slot { constructor(public name: string) {} }
  const reg: { slots: Slot[] } = { slots: [] };
  const add = (i: number, n: string) => { reg.slots[i] = new Slot(n); };
  add(3, 'c'); add(1, 'a');
  for (const s of reg.slots) seen.push(s ? s.name : '-');
  return run1() + seen.join() + Object.keys(reg.slots).join();
}
`, ['run']));

test('elements of a type declared in a function, read by index', t => compareStrings(t, `
export function run(): string {
  interface Cell { v: number; label: string }
  interface Sheet { cells: Cell[] }
  const sheet: Sheet = { cells: [] };
  const put = (i: number, c: Cell): void => { sheet.cells[i] = c; };
  put(0, { v: 1, label: 'a' }); put(2, { v: 2, label: 'b' });
  let sum = 0;
  for (const c of sheet.cells) if (c) sum += c.v;
  return sum + ' ' + sheet.cells.length + ' ' + JSON.stringify(sheet) + (sheet.cells[1]?.label ?? 'none');
}
`, ['run']));


const REFUSED = /an element write whose index|a write at an index that may be past the end|a length change that may grow/u;
const BOARD = 'interface B { v: number[] }\nfunction put(b: B, i: number): void { b.v[i] = i; }\n';
test('uses that are not written out stay refused', t => rejects(t, [
  ['a dynamic value', BOARD + 'export function f(i: number): unknown { const b: B = { v: [] }; put(b, i); const held: unknown = b.v; return held; }', REFUSED],
  ['spread arguments of concat', BOARD + 'export function f(i: number): number { const b: B = { v: [] }; put(b, i); return b.v.concat(...[[1], [2]]).length; }', REFUSED],
  ['a default that runs code in a parameter pattern', BOARD + 'let n = 0;\nconst next = (): number => ++n;\nfunction g({ v: [a, b = next()] }: B): number { return a! + b; }\nexport function f(i: number): number { const b: B = { v: [] }; put(b, i); return g(b); }', REFUSED],
]));
