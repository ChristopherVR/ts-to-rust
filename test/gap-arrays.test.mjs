// Arrays written at any index, held in records and class fields, passed, returned and copied
// (src/gap-arrays.mjs): what the gaps and properties such writes leave do everywhere the array is
// used, compared with Node.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

// Application code whose writes stay inside the array when it runs.
const ALGORITHMS = `
interface Board { name: string; scores: number[]; }
function makeBoard(name: string, n: number): Board { return { name, scores: new Array<number>(n).fill(0) }; }
function setScore(b: Board, i: number, v: number): void { b.scores[i] = v; }
function getScore(b: Board, i: number): number { return b.scores[i] ?? -1; }
function total(b: Board): number { return b.scores.reduce((a, x) => a + x, 0); }
function best(b: Board): number { let m = -Infinity; for (const s of b.scores) if (s > m) m = s; return m; }
export function scores(): string {
  const b = makeBoard('main', 4);
  setScore(b, 0, 5); setScore(b, 3, 9); setScore(b, 1, 2);
  const out = [b.scores.join(','), getScore(b, 3), getScore(b, 9), total(b), best(b), JSON.stringify(b)];
  setScore(b, 6, 1); setScore(b, -1, 77); setScore(b, 1.5, 88);
  out.push(b.scores.join(','), getScore(b, 5), getScore(b, -1), getScore(b, 1.5), getScore(b, -2), total(b), best(b), JSON.stringify(b), b.scores.length);
  return out.join(' | ');
}
interface Item { id: number; label: string; done: boolean; }
interface State { items: number[]; count: number; }
type Action = { type: 'set'; i: number; v: number } | { type: 'add'; v: number } | { type: 'reset' };
function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'set': { const items = s.items.slice(); items[a.i] = a.v; return { ...s, items }; }
    case 'add': return { ...s, items: [...s.items, a.v], count: s.count + 1 };
    case 'reset': return { items: [], count: 0 };
  }
}
export function state(): string {
  let s: State = { items: [], count: 0 };
  const actions: Action[] = [{ type: 'add', v: 1 }, { type: 'add', v: 2 }, { type: 'set', i: 0, v: 10 }, { type: 'set', i: 2, v: 30 }, { type: 'set', i: 5, v: 60 }, { type: 'set', i: -1, v: 6 }];
  const log: string[] = [];
  for (const a of actions) { const next = reducer(s, a); log.push(JSON.stringify(next) + s.items.length); s = next; }
  log.push(s.items.map(x => x * 2).join('/'), s.items.filter(x => x > 5).length + '');
  s = reducer(s, { type: 'reset' });
  return log.join(' ') + s.items.length;
}
type Matrix = number[][];
function transpose(m: Matrix): Matrix {
  const n = m[0]?.length ?? 0;
  const out = Array.from({ length: n }, () => new Array<number>(m.length).fill(0));
  for (let i = 0; i < m.length; i++) for (let j = 0; j < n; j++) out[j]![i] = m[i]![j]!;
  return out;
}
function multiply(a: Matrix, b: Matrix): Matrix {
  const result: Matrix = [];
  for (let i = 0; i < a.length; i++) {
    result[i] = [];
    for (let j = 0; j < b[0]!.length; j++) {
      let sum = 0;
      for (let k = 0; k < b.length; k++) sum += a[i]![k]! * b[k]![j]!;
      result[i]![j] = sum;
    }
  }
  return result;
}
function identity(n: number): Matrix { const m = Array.from({ length: n }, () => new Array<number>(n).fill(0)); for (let i = 0; i < n; i++) m[i]![i] = 1; return m; }
export function matrices(): string {
  const m = [[1, 2, 3], [4, 5, 6]];
  return JSON.stringify([transpose(m), multiply(m, transpose(m)), identity(3), transpose([])]);
}
interface Edge { to: number; w: number; }
type Graph = Edge[][];
function dijkstra(g: Graph, start: number): { dist: number[]; prev: number[] } {
  const dist = new Array<number>(g.length).fill(Infinity);
  const prev = new Array<number>(g.length).fill(-1);
  const done = new Array<boolean>(g.length).fill(false);
  dist[start] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < g.length; i++) if (!done[i] && (u === -1 || dist[i]! < dist[u]!)) u = i;
    if (u === -1 || dist[u] === Infinity) break;
    done[u] = true;
    for (const e of g[u]!) {
      const d = dist[u]! + e.w;
      if (d < dist[e.to]!) { dist[e.to] = d; prev[e.to] = u; }
    }
  }
  return { dist, prev };
}
function pathTo(prev: number[], t: number): number[] { const p: number[] = []; for (let v = t; v !== -1; v = prev[v]!) p.unshift(v); return p; }
export function paths(): string {
  const g: Graph = [[{ to: 1, w: 4 }, { to: 2, w: 1 }], [{ to: 3, w: 1 }], [{ to: 1, w: 2 }, { to: 3, w: 5 }], [], []];
  const { dist, prev } = dijkstra(g, 0);
  return dist.join(',') + ' ' + prev.join(',') + ' ' + pathTo(prev, 3).join('>') + ' ' + dist.map(d => d === Infinity ? 'inf' : String(d)).join(' ');
}
class UnionFind {
  private parent: number[];
  private rank: number[];
  constructor(n: number) { this.parent = Array.from({ length: n }, (_, i) => i); this.rank = new Array<number>(n).fill(0); }
  find(x: number): number { while (this.parent[x] !== x) { this.parent[x] = this.parent[this.parent[x]!]!; x = this.parent[x]!; } return x; }
  union(a: number, b: number): boolean {
    const ra = this.find(a), rb = this.find(b);
    if (ra === rb) return false;
    if (this.rank[ra]! < this.rank[rb]!) this.parent[ra] = rb;
    else if (this.rank[ra]! > this.rank[rb]!) this.parent[rb] = ra;
    else { this.parent[rb] = ra; this.rank[ra]!++; }
    return true;
  }
}
function components(n: number, edges: [number, number][]): number {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => { let r = x; while (parent[r]! !== r) r = parent[r]!; return r; };
  let count = n;
  for (const [a, b] of edges) { const ra = find(a), rb = find(b); if (ra !== rb) { parent[ra] = rb; count--; } }
  return count;
}
export function sets(): string {
  const u = new UnionFind(6);
  const r = [u.union(0, 1), u.union(1, 2), u.union(0, 2), u.union(4, 5)];
  return r.join() + ' ' + [0, 1, 2, 3, 4, 5].map(x => u.find(x)).join() + ' ' + components(6, [[0, 1], [1, 2], [0, 2], [4, 5]]);
}
interface Layer { weights: number[]; bias: number; }
interface Net { layers: Layer[]; }
function train(net: Net, l: number, grads: number[], rate: number): void {
  const layer = net.layers[l]; if (!layer) return;
  for (let i = 0; i < grads.length; i++) layer.weights[i] = layer.weights[i]! - rate * grads[i]!;
  layer.bias -= rate;
}
function setLayer(net: Net, l: number, layer: Layer): Net { const layers = net.layers.slice(); layers[l] = layer; return { ...net, layers }; }
export function layers(): string {
  const net: Net = { layers: [{ weights: [1, 2], bias: 0 }] };
  train(net, 0, [1, 1], 0.5); const n2 = setLayer(net, 1, { weights: [9], bias: 1 });
  let s = 0; for (const l of n2.layers) for (const w of l.weights) s += w;
  return JSON.stringify(n2) + s + net.layers.length;
}
interface Stats { buckets: number[]; labels: string[]; }
function histogram(values: number[], size: number, count: number): Stats {
  const buckets = new Array<number>(count).fill(0);
  for (const v of values) { const b = Math.min(count - 1, Math.floor(v / size)); buckets[b] = (buckets[b] ?? 0) + 1; }
  return { buckets, labels: buckets.map((_, i) => \`\${i * size}-\${(i + 1) * size}\`) };
}
function counts(text: string): number[] {
  const freq = new Array<number>(26).fill(0);
  for (const ch of text) { const i = ch.charCodeAt(0) - 97; if (i >= 0 && i < 26) freq[i]!++; }
  return freq;
}
export function histograms(): string {
  const s = histogram([1, 5, 12, 33, 7, 99], 10, 4);
  return JSON.stringify(s) + Math.max(...s.buckets) + counts('hello world').join('');
}
function insertionSort(input: readonly number[]): number[] {
  const a = [...input];
  for (let i = 1; i < a.length; i++) { const x = a[i]!; let j = i - 1; while (j >= 0 && a[j]! > x) { a[j + 1] = a[j]!; j--; } a[j + 1] = x; }
  return a;
}
function shuffle<T>(xs: T[], rnd: () => number): T[] { const a = xs.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; }
function move<T>(xs: T[], from: number, to: number): T[] { const c = [...xs]; const [x] = c.splice(from, 1); c.splice(to, 0, x!); return c; }
export function sorted(): string {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return insertionSort([5, 2, 9, 1]).join() + shuffle([1, 2, 3, 4, 5], rnd).join() + move(['a', 'b', 'c'], 0, 2).join();
}
`;
test('state updates, matrices and graph algorithms match Node', t => compareStrings(t, ALGORITHMS, ['scores', 'state', 'matrices', 'paths', 'sets', 'layers', 'histograms', 'sorted']));

// Records, nullable cells and class fields.
const APPLICATIONS = `
type Cell = 'X' | 'O' | null;
interface Game { grid: Cell[][]; turn: 'X' | 'O'; moves: number; }
function newGame(size: number): Game { return { grid: Array.from({ length: size }, () => new Array<Cell>(size).fill(null)), turn: 'X', moves: 0 }; }
function play(g: Game, x: number, y: number): boolean {
  if (y < 0 || y >= g.grid.length || x < 0 || x >= g.grid[0]!.length) return false;
  if (g.grid[y]![x] !== null) return false;
  g.grid[y]![x] = g.turn;
  g.turn = g.turn === 'X' ? 'O' : 'X';
  g.moves++;
  return true;
}
function winner(g: Game): Cell {
  for (const row of g.grid) if (row[0] && row.every(c => c === row[0])) return row[0] ?? null;
  for (let x = 0; x < g.grid.length; x++) { const c = g.grid[0]![x]; if (c && g.grid.every(r => r[x] === c)) return c; }
  return null;
}
const show = (g: Game) => g.grid.map(row => row.map(c => c ?? '.').join('')).join('/');
export function board(): string {
  const g = newGame(3);
  const r = [play(g, 0, 0), play(g, 1, 1), play(g, 0, 0), play(g, 1, 0), play(g, 5, 0), play(g, 2, 2), play(g, 2, 0)];
  return r.join() + show(g) + winner(g) + g.moves;
}
class Seats {
  readonly seats: (string | null)[];
  constructor(readonly size: number) { this.seats = new Array<string | null>(size).fill(null); }
  book(i: number, who: string): boolean {
    if (i < 0 || i >= this.seats.length) return false;
    if (this.seats[i]) return false;
    this.seats[i] = who; return true;
  }
  free(): number { return this.seats.filter(s => s === null).length; }
  list(): readonly (string | null)[] { return this.seats; }
}
export function seats(): string {
  const s = new Seats(4);
  const r = [s.book(1, 'ann'), s.book(1, 'bob'), s.book(4, 'x'), s.book(-1, 'y'), s.book(3, 'cy')];
  return r.join() + s.free() + s.list().map(x => x ?? '-').join('') + JSON.stringify(s.list());
}
interface Slot { item: string; qty: number; }
interface Player { name: string; slots: (Slot | null)[]; }
function put(p: Player, i: number, slot: Slot | null): void { p.slots[i] = slot; }
function swapSlots(p: Player, a: number, b: number): void { const t = p.slots[a] ?? null; p.slots[a] = p.slots[b] ?? null; p.slots[b] = t; }
export function inventory(): string {
  const p: Player = { name: 'x', slots: [null, null, null] };
  put(p, 0, { item: 'sword', qty: 1 }); put(p, 2, { item: 'potion', qty: 3 }); swapSlots(p, 0, 1);
  const names = p.slots.map(s => s ? s.item : '-');
  return JSON.stringify(p) + names.join() + p.slots.filter(s => s !== null).length;
}
interface Todo { id: number; title: string; done: boolean; }
interface Store { todos: Todo[]; }
function update(store: Store, id: number, patch: Partial<Todo>): Store {
  const index = store.todos.findIndex(t => t.id === id);
  if (index === -1) return store;
  const todos = [...store.todos];
  todos[index] = { ...todos[index]!, ...patch };
  return { ...store, todos };
}
function replaceAt(store: Store, index: number, todo: Todo): Store { const todos = [...store.todos]; todos[index] = todo; return { ...store, todos }; }
export function todos(): string {
  let s: Store = { todos: [{ id: 1, title: 'a', done: false }, { id: 2, title: 'b', done: false }] };
  s = update(s, 2, { done: true }); s = update(s, 9, { done: true });
  s = replaceAt(s, 0, { id: 5, title: 'z', done: true });
  let n = 0; for (const t of s.todos) if (t.done) n++;
  return JSON.stringify(s) + n + s.todos.map(t => t.title).join() + s.todos.filter(t => t.done).length;
}
interface Doc { lines: string[]; }
interface Hist { past: Doc[]; now: Doc; }
function edit(h: Hist, line: number, text: string): Hist { const lines = h.now.lines.slice(); lines[line] = text; return { past: [...h.past, h.now], now: { lines } }; }
function undo(h: Hist): Hist { const prev = h.past[h.past.length - 1]; return prev ? { past: h.past.slice(0, -1), now: prev } : h; }
export function document(): string {
  let h: Hist = { past: [], now: { lines: ['a', 'b'] } };
  h = edit(h, 1, 'B'); h = edit(h, 3, 'D'); const s = h.now.lines.map((l, i) => \`\${i + 1}: \${l.padEnd(3)}|\`).join('\\n'); const long = h.now.lines.reduce((m, l) => Math.max(m, l.length), 0);
  h = undo(h); return s + long + JSON.stringify(h) + h.now.lines.join('\\n');
}
type PlayersPlayer = { hp: number; inv: string[]; pos: { x: number; y: number } };
type PlayersGame = { players: PlayersPlayer[]; turn: number; log: string[] };
export function damage(g: PlayersGame, i: number, d: number): PlayersGame { const players = g.players.slice(); const p = players[i]; if (!p) return g; players[i] = { ...p, hp: Math.max(0, p.hp - d) }; return { ...g, players, log: [...g.log, \`hit \${i}\`] }; }
export function give(g: PlayersGame, i: number, slot: number, item: string): void { const p = g.players[i]; if (p) p.inv[slot] = item; }
export function players(): string { let g: PlayersGame = { players: [{ hp: 10, inv: [], pos: { x: 0, y: 0 } }, { hp: 5, inv: ['a'], pos: { x: 1, y: 1 } }], turn: 0, log: [] }; g = damage(g, 1, 3); g = damage(g, 9, 3); give(g, 0, 0, 'sword'); give(g, 1, 2, 'bow'); return JSON.stringify(g) + g.players.map(p => p.inv.length).join() + g.players.filter(p => p.hp > 0).length; }
const W = 10, H = 6;
class Board {
  readonly grid: number[][];
  constructor() { this.grid = Array.from({ length: H }, () => Array(W).fill(0) as number[]); }
  collides(shape: number[][], x: number, y: number): boolean {
    for (let r = 0; r < shape.length; r++) for (let c = 0; c < shape[r]!.length; c++) {
      if (!shape[r]![c]) continue; const nx = x + c, ny = y + r;
      if (nx < 0 || nx >= W || ny >= H) return true;
      if (ny >= 0 && this.grid[ny]![nx]) return true;
    }
    return false;
  }
  merge(shape: number[][], x: number, y: number): void { shape.forEach((row, r) => row.forEach((v, c) => { if (v) this.grid[y + r]![x + c] = v; })); }
  clear(): number { let n = 0; for (let y = H - 1; y >= 0; y--) if (this.grid[y]!.every(v => v !== 0)) { this.grid.splice(y, 1); this.grid.unshift(Array(W).fill(0)); n++; y++; } return n; }
  show(): string { return this.grid.map(r => r.map(v => v ? '#' : '.').join('')).join('\\n'); }
}
export function blocks(): string {
  const b = new Board(); const s = [[1, 1], [1, 1]];
  for (let x = 0; x < W; x += 2) { let y = 0; while (!b.collides(s, x, y + 1)) y++; b.merge(s, x, y); }
  const a = b.show(); b.merge([[0, 2]], 3, 2); return a + b.clear() + b.show();
}
interface Node { key: number; pri: number; }
class Heap {
  private items: Node[] = [];
  push(n: Node): void { this.items.push(n); let i = this.items.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (this.items[p]!.pri <= this.items[i]!.pri) break; this.swap(i, p); i = p; } }
  pop(): Node | undefined { const top = this.items[0]; const last = this.items.pop(); if (this.items.length > 0 && last) { this.items[0] = last; this.down(0); } return top; }
  private down(i: number): void { for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < this.items.length && this.items[l]!.pri < this.items[m]!.pri) m = l; if (r < this.items.length && this.items[r]!.pri < this.items[m]!.pri) m = r; if (m === i) return; this.swap(i, m); i = m; } }
  private swap(a: number, b: number): void { const t = this.items[a]!; this.items[a] = this.items[b]!; this.items[b] = t; }
  get size(): number { return this.items.length; }
}
export function heap(): string { const h = new Heap(); [5, 3, 8, 1, 9, 2].forEach((p, i) => h.push({ key: i, pri: p })); const o: string[] = []; while (h.size) { const n = h.pop()!; o.push(n.key + ':' + n.pri); } return o.join(); }
interface Field { name: string; value: string; error?: string; }
interface Form { fields: Field[]; touched: boolean[]; }
function change(form: Form, index: number, value: string): Form {
  const fields = form.fields.map((f, i) => i === index ? { ...f, value } : f);
  const touched = [...form.touched]; touched[index] = true;
  return { fields, touched };
}
function validate(form: Form): Form { return { ...form, fields: form.fields.map((f, i) => form.touched[i] && !f.value ? { ...f, error: 'required' } : f) }; }
export function form(): string {
  let f: Form = { fields: [{ name: 'a', value: '' }, { name: 'b', value: 'x' }], touched: [] };
  f = change(f, 1, ''); f = validate(f); const t = f.touched.filter(Boolean).length; f = change(f, 0, 'q');
  return f.fields.map(x => x.name + x.value + (x.error ?? '-')).join() + JSON.stringify(f.touched) + t + f.touched.every(x => x);
}
`;
test('boards, inventories and documents match Node', t => compareStrings(t, APPLICATIONS, ['board', 'seats', 'inventory', 'todos', 'document', 'players', 'blocks', 'heap', 'form']));

// Appends, gaps, negative, fractional and NaN indexes, evaluation order, compound writes.
const USES = `
interface B { v: number[]; }
const log: string[] = [];
const t = <T>(name: string, x: T): T => { log.push(name); return x; };
function boom(): number { log.push('boom'); throw new Error('boom'); }
export function order(): string {
  const b: B = { v: [1, 2] };
  t('b', b).v[t('i', 4)] = t('v', 9);
  try { t('b', b).v[t('i', 7)] = boom(); } catch (e) { log.push((e as Error).message + b.v.length); }
  t('b', b).v[t('i', 1)]! += t('v', 5);
  let i = 0; b.v[i++] = i; b.v[i++] = i * 10; b.v[++i] = b.v.length;
  return log.join() + JSON.stringify(b) + i;
}
interface Box { v: number[]; }
const put = (b: Box, i: number, x: number): void => { b.v[i] = x; };
function sum(b: Box): number { let t = 0; for (const x of b.v) t += x; return t; }
function prod(b: Box): number { let t = 1; for (const x of b.v) t = t * x; return t; }
function low(b: Box): number { let m = Infinity; for (const x of b.v) { if (x < m) m = x; } return m; }
function minmax(b: Box): string { return Math.min(...b.v) + '/' + Math.max(...b.v); }
function text(b: Box): string { let s = ''; for (const x of b.v) s += x + ';'; for (const x of b.v) s += \`<\${x}>\`; return s; }
function neg(b: Box): string { return b.v.map(x => -x).join() + b.v.map((x, i) => x * i).join(); }
function cnt(b: Box): string { return [b.v.filter(x => x > 0).length, b.v.some(x => x === 0), b.v.every(x => x > -100), b.v.indexOf(5), b.v.lastIndexOf(5), b.v.includes(5), b.v.findIndex(x => x === 5), b.v.find(x => x > 1), b.v.at(-1), b.v.at(1)].join(' '); }
export function numbers(): string {
  const out: string[] = [];
  for (const at of [0, 2, 3, 6, -1, 0.5, NaN]) {
    const b: Box = { v: [4, 1] };
    put(b, at, 5);
    out.push([at, b.v.length, sum(b), prod(b), low(b), minmax(b), text(b), neg(b), cnt(b), JSON.stringify(b.v), b.v[at], b.v[1]].join(' | '));
  }
  return out.join('\\n');
}
interface C { n: number[]; s: string[]; }
function add(c: C, i: number, x: number): void { c.n[i]! += x; c.n[i]!++; c.n[i]! *= 2; --c.n[i]!; }
function app(c: C, i: number, x: string): void { c.s[i]! += x; }
function upd(c: C, i: number): void { c.n[i] = (c.n[i] ?? 0) + 1; c.s[i] = (c.s[i] ?? '') + 'z'; }
function dflt(c: C, i: number): void { c.n[i] ??= 7; c.s[i] ??= 'd'; }
export function compound(): string {
  const out: string[] = [];
  for (const at of [0, 1, 3, -2, 1.5]) {
    const c: C = { n: [1], s: ['a'] };
    add(c, at, 3); app(c, at, 'q');
    out.push(JSON.stringify(c) + c.n[at] + c.s[at]);
    upd(c, at); dflt(c, at + 1);
    out.push(JSON.stringify(c) + c.n[at] + c.s[at] + c.n[at + 1] + c.s[at + 1]);
  }
  return out.join('\\n');
}
interface Q { q: number[]; }
const mutatorsPut = (q: Q, i: number, v: number): void => { q.q[i] = v; };
const seen = (q: Q): string => { const s: string[] = []; q.q.forEach((x, i) => { s.push(i + ':' + x); }); return s.join() + '#' + q.q.length; };
export function mutators(): string {
  const out: string[] = [];
  const mk = (): Q => { const q: Q = { q: [3, 1, 2] }; mutatorsPut(q, 6, 9); mutatorsPut(q, 8, 0); return q; };
  let q = mk(); out.push(seen(q), String(q.q.shift()), seen(q), String(q.q.pop()), seen(q), String(q.q.unshift(5)), seen(q));
  q = mk(); out.push(JSON.stringify(q.q.splice(2, 3)), seen(q)); q.q.splice(1, 0, 7); out.push(seen(q));
  q = mk(); q.q.sort((a, b) => a - b); out.push(seen(q), q.q.join()); q.q.reverse(); out.push(seen(q));
  q = mk(); q.q.sort(); out.push(seen(q)); const c = q.q.slice(2, 7); out.push(JSON.stringify(c), c.map(x => x).join('/'));
  q = mk(); q.q.length = 5; out.push(seen(q)); q.q.length = 7; out.push(seen(q)); q.q.push(4); out.push(seen(q)); q.q.length = 0; out.push(seen(q));
  q = mk(); delete q.q[0]; out.push(seen(q)); 
  try { q.q.length = 1.5; } catch (e) { out.push((e as Error).message); }
  return out.join('\\n');
}
interface G { cells: string[][]; }
const cellsPut = (g: G, y: number, x: number, c: string): boolean => { const row = g.cells[y]; if (!row) return false; row[x] = c; return true; };
const get = (g: G, y: number, x: number): string => g.cells[y]?.[x] ?? '_';
const show = (g: G): string => g.cells.map(r => r.map(c => c.toUpperCase()).join('')).join('/') + g.cells.flat().length + g.cells.flatMap(r => r).join('');
export function cells(): string {
  const g: G = { cells: [['a', 'b'], ['c', 'd']] };
  const o = [cellsPut(g, 0, 1, 'x'), cellsPut(g, 1, 4, 'y'), cellsPut(g, 2, 0, 'z'), cellsPut(g, 0, -1, 'w'), cellsPut(g, -1, 0, 'v')];
  const r: string[] = [];
  for (let y = -1; y < 3; y++) for (let x = -1; x < 5; x++) r.push(get(g, y, x));
  const col = g.cells.map(row => row[0]).join();
  for (const [y, row] of g.cells.entries()) for (const [x, c] of row.entries()) r.push(\`\${y}\${x}\${c}\`);
  return o.join() + show(g) + r.join('') + col + JSON.stringify(g);
}
interface T { id: number; name: string; tags: string[]; done: boolean; }
interface S { items: T[]; sel: number; }
const mk = (id: number): T => ({ id, name: 'n' + id, tags: ['t' + id], done: id % 2 === 0 });
function set(s: S, i: number, t: T): void { s.items[i] = t; }
function names(s: S): string { return s.items.map(t => t.name).join(); }
function done(s: S): string { return s.items.filter(t => t.done).map(t => t.id).join(); }
function count(s: S): number { let n = 0; for (const t of s.items) if (t.done) n++; return n; }
function toggle(s: S, id: number): void { const t = s.items.find(x => x.id === id); if (t) t.done = !t.done; }
function byId(s: S): Map<number, T> { const m = new Map<number, T>(); s.items.forEach(t => m.set(t.id, t)); return m; }
function total(s: S): number { return s.items.reduce((a, t) => a + t.id, 0); }
const attempt = (f: () => unknown): string => { try { return String(f()); } catch (e) { return (e as Error).name + ':' + (e as Error).message; } };
export function records(): string {
  const out: string[] = [];
  for (const at of [1, 2, 4, -1]) {
    const s: S = { items: [mk(1), mk(2)], sel: 0 };
    set(s, at, mk(4));
    out.push([names(s), done(s), attempt(() => count(s)), attempt(() => { toggle(s, 99); return 'ok'; }), attempt(() => { toggle(s, 2); return 'ok'; }), [...byId(s).keys()].join(), total(s), JSON.stringify(s), s.items.length].join(' | '));
  }
  return out.join('\\n');
}
`;
test('every use of an array with gaps matches Node', t => compareStrings(t, USES, ['order', 'numbers', 'compound', 'mutators', 'cells', 'records']));

// A copy by spreading stores `undefined` where the array had a gap.
const STORED = `
interface S { items: number[]; }
const setAt = (s: S, i: number, v: number): S => { const items = [...s.items]; items[i] = v; return { ...s, items }; };
const add = (s: S, v: number): S => ({ ...s, items: [...s.items, v] });
const show = (s: S): string => [s.items.length, s.items.map(x => x + 1).join(), s.items.filter(x => x !== 3).length, s.items.reduce((a, x) => a + x, 0), s.items.some(x => x === undefined as unknown), JSON.stringify(s.items)].join(' ');
export function storedUndefined(): string {
  let s: S = { items: [1, 2] };
  const out: string[] = [show(s)];
  s = setAt(s, 5, 6); out.push(show(s));
  let calls = 0; s.items.forEach(() => { calls++; }); out.push('' + calls);
  s = add(s, 7); calls = 0; s.items.forEach(() => { calls++; }); out.push(calls + ' ' + show(s));
  s = setAt(s, 9, 1); calls = 0; s.items.forEach(() => { calls++; }); out.push(calls + ' ' + show(s));
  s = setAt(s, 3, 3); s = setAt(s, -1, 3); out.push(show(s));
  return out.join('\\n');
}
interface Q { q: number[]; }
const put = (q: Q, i: number, v: number): void => { q.q[i] = v; };
const seen = (q: Q): string => { const s: string[] = []; q.q.forEach((x, i) => { s.push(i + ':' + x); }); return s.join() + '#' + q.q.length; };
const copy = (q: Q): Q => ({ q: [...q.q] });
export function storedMutators(): string {
  const out: string[] = [];
  const mk = (): Q => { let q: Q = { q: [3, 1, 2] }; put(q, 5, 9); q = copy(q); put(q, 8, 0); return q; };
  let q = mk(); out.push(seen(q), String(q.q.shift()), seen(q), String(q.q.pop()), seen(q), String(q.q.unshift(5)), seen(q));
  q = mk(); const cut = q.q.splice(2, 3); out.push(seen({ q: cut }), seen(q)); q.q.splice(1, 0, 7); out.push(seen(q));
  q = mk(); q.q.sort((a, b) => a - b); out.push(seen(q), q.q.join());
  q = mk(); out.push(seen({ q: q.q.slice(2, 8) }), seen({ q: q.q.slice(-5) }), seen({ q: q.q.filter(x => x !== 1) }), seen(copy(q)), seen({ q: q.q.slice().sort((a, b) => b - a) }));
  put(q, 3, 33); put(q, 6, 66); out.push(seen(q));
  return out.join('\\n');
}
interface B { v: number[]; }
class Store { constructor(public b: B) {} at(i: number): number | undefined { return this.b.v[i]; } }
export function aliases(): string {
  const base = [1, 2, 3];
  const b1: B = { v: base }; const b2: B = { v: base }; const st = new Store(b1);
  const w = (b: B, i: number, x: number): void => { b.v[i] = x; };
  w(b1, 5, 50); w(b2, -1, 7); base.push(99);
  const cp: B = { ...b1 }; const sl: B = { v: b1.v.slice() };
  w(cp, 0, 100); w(sl, 0, 200);
  return [JSON.stringify(base) + JSON.stringify(b1) + JSON.stringify(b2) + JSON.stringify(cp) + JSON.stringify(sl), st.at(-1), st.at(5), st.at(0), sl.v[-1], cp.v[-1], b1.v === b2.v, b1.v === sl.v, base.length].join(' ');
}
interface Slot { item: string; qty: number }
interface P { slots: (Slot | null)[]; names: (string | null)[]; }
const nullablePut = (p: P, i: number, s: Slot | null): void => { p.slots[i] = s; p.names[i] = s ? s.item : null; };
export function nullable(): string {
  const p: P = { slots: new Array<Slot | null>(3).fill(null), names: [null, null, null] };
  nullablePut(p, 1, { item: 'x', qty: 2 }); nullablePut(p, 5, null); nullablePut(p, 7, { item: 'y', qty: 1 }); nullablePut(p, -1, { item: 'z', qty: 1 });
  let q = 0; for (const s of p.slots) if (s) q += s.qty;
  let e = 0; for (const s of p.slots) if (s === null) e++;
  const f = p.slots.filter(s => s === null).length, h = p.slots.filter((s): s is Slot => s !== null).map(s => s.item).join();
  return JSON.stringify(p) + q + e + f + h + p.names.map(n => n ?? '-').join() + p.names.map(n => n === null ? 0 : n.length).join() + p.slots.findIndex(s => s === null) + p.names.join('|') + p.names.indexOf(null);
}
`;
test('gaps and stored undefined elements are told apart as in Node', t => compareStrings(t, STORED, ['storedUndefined', 'storedMutators', 'aliases', 'nullable']));

// TypeErrors and RangeErrors the program catches.
const ERRORS = `
interface Person { name: string; age: number }
interface Team { people: Person[]; scores: number[] }
const put = (t: Team, i: number, p: Person): void => { t.people[i] = p; };
function total(t: Team): string { let s = 0; for (const p of t.people) s += p.age; return String(s); }
function joined(t: Team): string { let s = ''; for (const { name } of t.people) s += name; return s; }
function named(t: Team, age: number): string { return t.people.find(p => p.age === age)?.name ?? 'none'; }
function placed(t: Team): string { return String(t.people.findIndex(({ age }) => age === 1)) + t.people.findIndex(({ age }) => age === 3); }
function sized(t: Team, n: number): string { t.scores.length = n; return t.scores.length + JSON.stringify(t.scores); }
function names(t: Team): string { return t.people.map(p => p.name).join(); }
function ordered(t: Team): string { return [...t.people].sort((a, b) => b.age - a.age).map(p => p.name).join(); }
function second(t: Team): string { const p = t.people[1]; if (!p) return 'missing'; return p.name; }
function folded(t: Team): string { return t.people.reduce((a, p) => a + p.age, 0) + ' ' + t.scores.reduce((a, x) => a + x, 0); }
const attempt = (what: () => string): string => { try { return what(); } catch (e) { return (e as Error).name + ': ' + (e as Error).message; } };
export function run(): string {
  const t: Team = { people: [{ name: 'a', age: 1 }], scores: [1] };
  put(t, 2, { name: 'c', age: 3 });
  t.scores[t.people.length] = 4;
  const out: string[] = [];
  out.push(attempt(() => total(t)), attempt(() => joined(t)), attempt(() => named(t, 1)), attempt(() => named(t, 3)), attempt(() => placed(t)));
  out.push(attempt(() => sized(t, -1)), attempt(() => sized(t, 2.5)), attempt(() => sized(t, 5)), attempt(() => sized(t, 1)));
  out.push(attempt(() => names(t)), attempt(() => ordered(t)), attempt(() => second(t)), attempt(() => folded(t)));
  return out.join(' | ');
}
`;
test('a gap reaches code that expects an element as in Node', t => compareStrings(t, ERRORS, ['run']));

// `[...a].sort(...)`: every undefined of the copy is an element.
const COPIES = `
interface P { name: string; score: number }
interface Board { rows: P[]; best: number[] }
function put(b: Board, i: number, p: P): void { b.rows[i] = p; b.best[i] = p.score; }
const top3 = (b: Board): string => [...b.rows].sort((x, y) => y.score - x.score).slice(0, 3).map((p, i) => \`\${i + 1}. \${p.name} \${p.score}\`).join('\\n');
const nums = (b: Board): string => [...b.best].map(x => x * 2).join() + [...b.best].filter(x => x > 3).length + [...b.best, 5].reduce((a, x) => a + x, 0) + [...b.best].some(x => x === undefined) + [...b.best].filter(x => !(x > 3)).length;
const later = (b: Board): string => { const s = [...b.best].sort((x, y) => x - y); let n = 0; s.forEach(() => { n++; }); return n + '/' + s.length + s.filter(x => !(x > 3)).length; };
const attempt = (what: () => string): string => { try { return what(); } catch (e) { return (e as Error).name + ': ' + (e as Error).message; } };
export function run(): string {
  const b: Board = { rows: [{ name: 'a', score: 3 }, { name: 'b', score: 9 }], best: [] };
  put(b, 1, { name: 'c', score: 5 }); const one = attempt(() => top3(b)) + nums(b) + later(b);
  put(b, 4, { name: 'd', score: 7 }); return one + ' ' + attempt(() => top3(b)) + nums(b) + later(b);
}
`;
test('sorted and filtered copies match Node', t => compareStrings(t, COPIES, ['run']));

// Writes after an await, from closures and while an async generator reads.
const ASYNC = `
interface S { data: number[]; }
const wait = (n: number): Promise<number> => new Promise(resolve => setTimeout(() => resolve(n), 0));
async function fill(s: S, order: number[]): Promise<void> { for (const i of order) { const v = await wait(i); s.data[i] = v * 10; } }
async function* steps(s: S): AsyncGenerator<string> { for (const x of s.data) { await wait(0); yield x === undefined ? 'gap' : String(x + 1); } }
async function load(s: S): Promise<S> { const data = s.data.slice(); data[data.length + 1] = await wait(5); return { data }; }
export async function main(): Promise<string> {
  const s: S = { data: [] };
  const later: (() => void)[] = [];
  for (const k of [2, 0]) later.push(() => { s.data[k] = k; });
  await fill(s, [1, 4]);
  const before = JSON.stringify(s);
  later.forEach(f => f());
  const lengths: number[] = [];
  for (const i of [6, 5]) { s.data[i] = await wait(i); lengths.push(s.data.length); }
  const seen: string[] = [];
  for await (const x of steps(s)) seen.push(x);
  const t = await load(s);
  let error = '';
  try { await fill(s, [-1]); s.data.length = -1; } catch (e) { error = (e as Error).name + (e as Error).message; }
  return [before, JSON.stringify(s), lengths.join(), seen.join(), JSON.stringify(t), error, s.data[-1], t.data[-1]].join(' ');
}
`;
test('writes in async functions and closures match Node', t => compareAwaited(t, ASYNC, ['main']));

test('arrays shared between modules match Node', t => compareStrings(t, `
import { empty, place, without } from './table';
import type { Table } from './types';
const labels = (t: Table): string => t.rows.map(r => r.id + r.label).join() + '#' + t.rows.length + '/' + t.widths.map(w => w * 2).join();
export function run(): string {
  const t = empty(); place(t, 0, { id: 1, label: 'one' }); place(t, 3, { id: 2, label: 'three' }); place(t, -1, { id: 9, label: 'x' });
  return [labels(t), labels(without(t, 0)), JSON.stringify(t), String(t.widths[-1]), t.rows[1]?.label].join(' ');
}
`, ['run'], { 'types.ts': `
export interface Row { id: number; label: string }
export interface Table { rows: Row[]; widths: number[] }
`, 'table.ts': `
import type { Row, Table } from './types';
export const empty = (): Table => ({ rows: [], widths: [] });
export function place(t: Table, i: number, row: Row): void { t.rows[i] = row; t.widths[i] = Math.max(t.widths[i] ?? 0, row.label.length); }
export function without(t: Table, i: number): Table { const rows = t.rows.slice(); rows.splice(i, 1); return { ...t, rows }; }
` }));

// Without noUncheckedIndexedAccess an element read is typed as defined.
test('element reads typed as defined match Node', t => compareStrings(t, `
interface Meter { samples: number[]; labels: string[] }
function record(m: Meter, i: number, v: number): void { m.samples[i] = v; m.labels[i] = 's' + v; }
function average(m: Meter): number { let sum = 0; for (let i = 0; i < m.samples.length; i++) sum += m.samples[i]; return sum / m.samples.length; }
function scaled(m: Meter, by: number): Meter { const samples = m.samples.slice(); for (let i = 0; i < samples.length; i++) samples[i] = samples[i] * by; return { ...m, samples }; }
export function run(): string {
  const m: Meter = { samples: [1, 2], labels: ['a', 'b'] };
  record(m, 1, 4); record(m, 2, 6);
  const before = average(m) + JSON.stringify(scaled(m, 2));
  record(m, 5, 9);
  const text = '' + m.labels[4] + m.labels[5];
  return before + average(m) + JSON.stringify(scaled(m, 2)) + text + (m.samples[3] > 0) + (m.samples[0] > 0);
}
`, ['run'], {}, false, { noUncheckedIndexedAccess: false }));

// Uses that show the gaps or the properties (more in test/gap-uses.test.mjs).
const BOARD = 'interface B { v: number[] }\nfunction put(b: B, i: number): void { b.v[i] = 1; }\n';
test('uses that show the gaps match Node', t => compareStrings(t, BOARD + `
import { inspect } from 'node:util';
const board = (i: number): B => { const b: B = { v: [] }; put(b, i); return b; };
function keys(i: number): string { return Object.keys(board(i).v).join(); }
function member(i: number): boolean { const b = board(i); return i in b.v; }
function listed(i: number): number { const b = board(i); let n = 0; for (const k in b.v) n += k.length; return n; }
function cloned(i: number): number { return structuredClone(board(i)).v.length; }
function written(b: B, i: number): number { return (b.v[i] = 1); }
export function run(): string {
  return [0, 2, 11, -1, 1.5].map(i => [inspect(board(i)), keys(i), member(i), listed(i), cloned(i), written(board(i), i)].join()).join('\\n');
}
`, ['run']));

// (`current.map(() => undefined)` stores `undefined` at each index; `made[index] = i` may leave gaps.)
test('an array mapped to undefined and one made with new Array(n) in a program', t => compareStrings(t, `
function positions(from: readonly number[], to: readonly number[]): number[] | undefined {
  const out: number[] = [];
  for (const item of from) { const at = to.indexOf(item); if (at < 0) return undefined; out.push(at); }
  return out;
}
function kept(before: readonly number[], current: readonly number[]): (number | undefined)[] | string {
  if (before.length === current.length) return current.map((_, i) => i);
  const indices = positions(before, current);
  if (!indices) return 'moved';
  const made: (number | undefined)[] = current.map(() => undefined);
  indices.forEach((index, i) => (made[index] = i));
  return made;
}
interface Entry { col: number; span: number }
function cover(rows: Entry[][], columns: number): (Entry | undefined)[][] {
  return rows.map((cells) => {
    const line: (Entry | undefined)[] = new Array(columns);
    for (const entry of cells) for (let k = 0; k < entry.span; k++) line[entry.col + k] = entry;
    return line;
  });
}
function shown(a: number[], b: number[]): string {
  const made = kept(a, b);
  if (typeof made === 'string') return made;
  let n = 0;
  made.forEach(() => { n++; });
  return b.map((value, i) => value + ':' + String(made[i] ?? \`new-\${i}\`)).join() + made.length + Object.keys(made).join('+') + (0 in made) + JSON.stringify(made) + n;
}
export function main(): string {
  const out = [shown([1, 3], [1, 2, 3]), shown([1, 2], [2, 1]), shown([1], [2, 3]), shown([], [4])];
  for (const row of cover([[{ col: 1, span: 2 }], [{ col: 2, span: 4 }], []], 4)) out.push(String(row.length), String(row[2]?.col), row.findIndex(e => e === undefined).toString(), Object.keys(row).join('+'));
  return out.join();
}
`, ['main']));

const COUNT = `function count(xs: (number | undefined)[], i: number): string { xs[i] = 1; let n = 0; xs.forEach(() => { n++; }); return xs.length + ':' + n + (0 in xs) + (1 in xs); }
`;
test('mapping an array that has holes keeps them beside what the callback stores', t => compareStrings(t, COUNT + `
export function made(): string { const a: number[] = Array(3); a[1] = 4; const k: (number | undefined)[] = a.map(() => undefined); return count(k, 5); }
`, ['made']));
test('mapping to elements and undefined stores both', t => compareStrings(t, COUNT + `
export function either(): string { const f = (a: readonly number[], i: number): string => count(a.map((v): number | undefined => v > 1 ? v : undefined), i); return f([1, 2], 4) + f([], 2) + f([3], 0); }
`, ['either']));

// (Without holes in its arrays, which stops the program in such a `map`, it is refused for `in`.)
test('a callback that may leave holes in the array it maps to undefined fails at conversion', t => rejects(t, [
  ['by its length', COUNT + "export function f(): string { const a = [1, 2, 3]; const k: (number | undefined)[] = a.map(() => { a.length = 1; return undefined; }); return count(k, 5); }", /cannot change the array it iterates|may have holes/u],
  ['by a method', COUNT + "export function f(): string { const a = [1, 2, 3]; const k: (number | undefined)[] = a.map(() => { a.pop(); return undefined; }); return count(k, 5); }", /may have holes|unsupported binary operator: in/u],
  ['through a getter', COUNT + "class C { list = [1, 2, 3]; get n(): number { this.list.length = 1; return 1; } }\nexport function f(): string { const c = new C(); const k: (number | undefined)[] = c.list.map(() => c.n > 5 ? 1 : undefined); return count(k, 5); }", /may have holes|unsupported binary operator: in/u],
]));

// (`[{ ...baseRun, text: '' }]` has a type of its own beside `runs`.)
test('an array literal beside an array with gaps takes the type of their place', t => compareStrings(t, `
interface Ruby { base: string; size?: number }
interface Run { text: string; bold?: boolean; ruby?: Ruby; }
interface Paragraph { id: number; runs: Run[] }
function build(texts: readonly string[], base: Run): Paragraph[] {
  const { bold: _bold, ...baseRun } = base;
  const blocks: Paragraph[] = [];
  let runs: Run[] = [];
  const flush = (force: boolean) => {
    while (runs.at(-1)?.text.endsWith(' ')) {
      const last = runs.at(-1)!;
      const text = last.text.trimEnd();
      if (text) { runs[runs.length - 1] = { ...last, text }; break; }
      runs.pop();
    }
    if (!runs.length && !force) return;
    const paragraph: Paragraph = { id: blocks.length, runs: runs.length ? runs : [{ ...baseRun, text: '' }] };
    runs = [];
    blocks.push(paragraph);
  };
  for (const text of texts) { if (text === '|') flush(false); else if (text === '!') flush(true); else runs.push({ ...baseRun, text }); }
  flush(false);
  return blocks;
}
function put(runs: Run[], at: number): void { runs[at] = { text: 'far' }; }
export function main(): string {
  const made = build(['a', 'b ', '|', ' ', '|', '!', 'c', ' ', ' '], { text: 'z', bold: true, ruby: { base: 'r' } });
  put(made[0]!.runs, 4);
  let n = 0; made[0]!.runs.forEach(() => { n++; });
  return made.map(p => p.id + ':' + p.runs.map(r => r?.text + String(r?.bold) + String(r?.ruby?.base)).join('+') + p.runs.length).join('/') + n;
}
`, ['main']));

// (The type of the new objects names one no module of theirs imports: it has no text there.)
test('arrays with gaps in the arguments a function passes on, and beside mapped objects', t => compareAwaited(t, `
import type { Paragraph, Run } from './run';
interface Seen { id: number; count: number }
function put(runs: Run[], at: number): void { runs[at] = { text: 'far' }; }
function mark(p: Paragraph, base: Run): void {
  const { sizes: _s, ...rest } = base;
  p.runs = p.runs.map((run) => ({ ...run, ...rest, text: run.text + '!' }));
}
function fill(p: Paragraph, at: number, seen?: Seen): Paragraph { put(p.runs, at); if (seen) seen.count++; return p; }
async function later(...args: Parameters<typeof fill>): Promise<Paragraph> { await 0; return fill(...args); }
export async function main(): Promise<string> {
  const p: Paragraph = { id: 1, runs: [{ text: 'a' }, { text: 'b', bold: false }] };
  mark(p, { text: 'z', bold: true, sizes: [1] });
  const seen: Seen = { id: 2, count: 0 };
  const q = await later(p, 5, seen);
  let n = 0; q.runs.forEach(() => { n++; });
  return q.runs.map(r => r ? r.text + String(r.bold) : '-').join('/') + q.runs.length + n + seen.count + (await later(p, 6)).runs.length;
}
`, ['main'], { 'ruby.ts': 'export interface Ruby { base: string; size?: number }\n', 'run.ts': `
import type { Ruby } from './ruby';
export interface Run { text: string; bold?: boolean; ruby?: Ruby; sizes?: readonly number[] }
export interface Paragraph { id: number; runs: Run[] }
` }));

test('callbacks give arrays with gaps where a type of the program writes their result', t => compareAwaited(t, `
interface Block { id: number; text: string }
interface Model { blocks: Block[]; notes?: { blocks: Block[] }[] }
type Mapper = (blocks: Block[], story: string) => Block[];
interface Later { map(blocks: Block[]): Promise<Block[]>; pick?: (blocks: Block[]) => Block[] | undefined }
function mapAll(model: Model, fn: Mapper): Model {
  const blocks = fn(model.blocks, 'body');
  const notes = model.notes?.map(n => { const b = fn(n.blocks, 'note'); return b === n.blocks ? n : { ...n, blocks: b }; });
  return blocks === model.blocks && !notes ? model : { ...model, blocks, ...(notes && { notes }) };
}
function put(blocks: Block[], at: number, text: string): void { blocks[at] = { id: at, text }; }
function join(model: Model, ids: Set<number>): Model {
  return mapAll(model, (blocks) => {
    if (!blocks.some((block) => ids.has(block.id))) return blocks;
    const result: Block[] = [];
    for (const block of blocks) if (block && !ids.has(block.id)) result.push(block);
    return result;
  });
}
const show = (m: Model): string => JSON.stringify(m) + m.blocks.length;
async function run(l: Later, blocks: Block[]): Promise<string> { const r = await l.map(blocks); const p = l.pick ? l.pick(blocks) : undefined; const n = p ? p.length : -1; return JSON.stringify(r) + n; }
export async function main(): Promise<string> {
  const m: Model = { blocks: [{ id: 0, text: 'a' }], notes: [{ blocks: [{ id: 7, text: 'n' }] }] };
  put(m.blocks, 1, 'b');
  const out = [show(join(m, new Set([1]))), show(join(m, new Set([9])))];
  const same = mapAll({ blocks: m.blocks }, (b) => b); out.push(String(same.blocks === m.blocks));
  put(m.blocks, 4, 'far');
  out.push(show(mapAll(m, (b, s) => s === 'body' ? b : b.slice(1))));
  out.push(await run({ map: async (b) => b, pick: (b) => b.length > 3 ? b : undefined }, m.blocks));
  out.push(await run({ map: async (b) => b.slice(0, 1) }, m.blocks));
  try { join(m, new Set([4])); } catch (e) { out.push(String(e)); }
  return out.join('\\n');
}
`, ['main']));

// (What is read off an element, `run.image`, has no type until the reads are written.)
test('objects made from what the elements of an array with gaps hold match Node', t => compareStrings(t, `
interface Text { text: string; image?: Image }
interface Image { name: string; size?: number; content?: { blocks: Block[]; wrap?: string }; shape?: Shape }
interface Shape { kind: string; text?: string[]; children?: { shape?: Shape; content?: { blocks: Block[] } }[] }
interface Block { id: number; runs: Text[] }
type Story = (blocks: Block[]) => Block[];
const lines = (blocks: Block[]): string[] => blocks.flatMap((block) => [block.runs.map((run) => run.text).join('')]);
function members(shape: Shape, map: Story): Shape {
  if (!shape.children) return shape;
  let changed = false;
  const children = shape.children.map((member) => {
    if (!member.shape) return member;
    const next = members(member.shape, map);
    const content = member.content;
    const blocks = content?.blocks.length ? map(content.blocks) : undefined;
    if (content && blocks && blocks !== content.blocks) { changed = true; return { ...member, shape: { ...next, ...(next.text && { text: lines(blocks) }) }, content: { ...content, blocks } }; }
    if (next === member.shape) return member;
    changed = true;
    return { ...member, shape: next };
  });
  return changed ? { ...shape, children } : shape;
}
function boxes(p: Block, map: Story): Block {
  let changed = false;
  const runs = p.runs.map((run) => {
    const image = run.image;
    if (!image) return run;
    const shape = image.shape && members(image.shape, map);
    const content = image.content;
    const blocks = content?.blocks.length ? map(content.blocks) : undefined;
    if (content && blocks && blocks !== content.blocks) { changed = true; return { ...run, image: { ...image, ...(shape && { shape }), content: { ...content, blocks } } }; }
    if (!shape || shape === image.shape) return run;
    changed = true;
    return { ...run, image: { ...image, shape } };
  });
  return changed ? { ...p, runs } : p;
}
function put(p: Block, at: number, text: string): void { p.runs[at] = { text }; }
export function main(): string {
  const inner: Block = { id: 2, runs: [{ text: 'x' }] };
  const p: Block = { id: 1, runs: [{ text: 'a' }, { text: 'b', image: { name: 'i', content: { blocks: [inner], wrap: 'w' } } },
    { text: 'c', image: { name: 'j', shape: { kind: 'group', children: [{ shape: { kind: 's', text: ['old'] }, content: { blocks: [inner] } }, {}] } } }] };
  put(p, 5, 'far'); put(inner, 2, 'deep');
  const same = boxes(p, (blocks) => blocks);
  const next = boxes(p, (blocks) => blocks.map((b) => ({ ...b, id: b.id + 10 })));
  let seen = 0; next.runs.forEach(() => { seen++; });
  return [same === p, JSON.stringify(same), JSON.stringify(next), next.runs.length, seen, 3 in next.runs].join('\\n');
}
`, ['main']));

test('types that name a property of an array with gaps match Node', t => compareStrings(t, `
interface Run { text: string; bold?: boolean }
interface Para { id: number; runs: Run[]; rows: { cells: Run[] }[] }
type Rows = Run[][];
function kept(p: Para, change: (runs: Para['runs']) => Para['runs']): Para {
  const runs: Para['runs'] = change(p.runs);
  return { ...p, runs };
}
function put(p: Para, at: number): void { p.runs[at] = { text: 'far' }; }
function place(rows: Rows, i: number, at: number): void { const row: Rows[number] = rows[i]!; row[at] = { text: 'cell' }; }
function made(at: number): Para {
  const runs: Para['runs'] = [];
  runs[at] = { text: 'made' };
  const p: Para = { id: 2, runs: [], rows: [] };
  if (runs.length !== p.runs.length) p.runs = runs;
  return p;
}
const count = (rows: Rows[number]): number => { let n = 0; rows.forEach(() => { n++; }); return n; };
export function main(): string {
  const p: Para = { id: 1, runs: [{ text: 'a' }], rows: [{ cells: [{ text: 'q' }] }] };
  put(p, 3);
  const rows: Rows = [[{ text: 'r' }], []];
  place(rows, 1, 2);
  const q = kept(p, (runs) => runs.slice(1));
  const cells: Para['rows'][number]['cells'] = p.rows[0]!.cells;
  return [JSON.stringify(q), JSON.stringify(rows), count(rows[1]!), count(q.runs), q.runs.length, cells.length, JSON.stringify(made(2))].join(' ');
}
`, ['main']));

test('a variable typed by the property it fills can have gaps', t => compareStrings(t, `
interface Run { text: string }
interface Para { id: number; runs: Run[] }
export function main(): string {
  const runs: Para['runs'] = [];
  const at = (n: number): void => { runs[n] = { text: 'made' + n }; };
  at(2);
  const p: Para = { id: 2, runs };
  return JSON.stringify(p) + p.runs.length;
}
`, ['main']));

test('named callbacks, and the array a callback is given, match Node where undefined is stored beside gaps', t => compareStrings(t, `
const rowsOf = new Map<string, { row: number }>([['a', { row: 1 }], ['c', { row: 2 }]]);
function put(list: (number | undefined)[], at: number, v: number | undefined): void { list[at] = v; }
function copied(list: (number | undefined)[], at: number): (number | undefined)[] { const out = list.slice(); put(out, at, 9); return out; }
const keysOf = (list: (number | undefined)[]): string => { const seen: string[] = []; list.forEach((v, i) => { seen.push(i + ':' + v); }); return seen.join(); };
function near(placed: (number | undefined)[][], other: number): boolean {
  return placed[other]!.some((position, at, list) => { const n = position ?? list[at - 1]; return n === undefined ? false : n > 8; });
}
function counted(placed: (number | undefined)[][], other: number): string {
  let out = ''; const all = { placed };
  all.placed[other]!.forEach((position, at, list) => { if (at === 0) all.placed = [[], []]; out += \`\${at}=\${position}/\${list.length} \`; });
  return out;
}
export function main(): string {
  const first = (row: string[]): number | undefined => { for (const cell of row) { const s = rowsOf.get(cell); if (s) return s.row; } return undefined; };
  const rows: string[][] = [['x', 'a'], ['y'], ['c'], []];
  const found = rows.map(first);
  const far = copied(found, 6);
  const placed = [far, copied([], 2)];
  const out = [keysOf(rows.map(first))];
  out.push(keysOf(far)); out.push(JSON.stringify(far));
  out.push(String(near(placed, 0))); out.push(String(near([found, far], 0)));
  out.push(counted([far, far], 0)); out.push(keysOf(copied(found, 5)));
  return out.join(' | ');
}
export function more(): string {
  const far = copied([7], 2); const placed = [far, far]; let log = '';
  if (!placed[1]!.every((v, i) => { log += i + ':' + v + ' '; return i === 0 || v === 9; })) log += 'no';
  const total = placed[0]!.map((v, i) => (v ?? 0) + i).join() + placed.length;
  return log + total;
}
`, ['main', 'more']));

test('what new arrays and objects read from gaps is undefined they store', t => compareStrings(t, `
interface Props { height: number; note?: string }
interface Table { rows: string[]; props?: Props[] }
function put(t: Table, at: number, p: Props): void { t.props ??= []; t.props[at] = p; }
function place(items: readonly (Props | undefined)[], skip: number | null): string {
  let out = ''; items.forEach((p, i) => { if (i !== skip) out += i + ':' + (p === undefined ? 'none' : p.height) + ' '; });
  return out + items.length;
}
interface Row { cell: string; props: Props | undefined; list?: (Props | undefined)[] }
const rowsOf = (t: Table): Row[] => t.rows.map((cell, i) => ({ cell, props: t.props?.[i] }));
const pairs = (t: Table): Row[] => t.rows.map((cell, i): Row => {
  const own = t.props?.[i];
  if (i === 1) return { cell, props: own, list: [t.props?.[i], t.props?.[2]] };
  return i > 1 ? { cell, props: t.props?.[i] } : { cell: cell + '!', props: undefined };
});
const shown = (rows: readonly Row[]): string => rows.map(r => r.cell + (r.props === undefined ? '-' : r.props.height) + (r.list ? place(r.list, null) : '')).join();
const back = (rows: readonly Row[]): Table => ({ rows: rows.map(r => r.cell), props: rows.map(r => r.props ?? { height: 0 }) });
function one(t: Table, i: number): Row { const row = { cell: 'z', props: t.props?.[i] }; return row; }
export function rows(): string {
  const t: Table = { rows: ['a', 'b', 'c', 'd'] }; const none = shown(rowsOf(t));
  put(t, 2, { height: 5 });
  return [none, shown(rowsOf(t)), shown(pairs(t)), JSON.stringify(back(rowsOf(t))), JSON.stringify(pairs(t)), shown([one(t, 0), one(t, 2), { cell: 'n', props: t.props?.[1] }])].join(' | ');
}
export function main(): string {
  const t: Table = { rows: ['a', 'b', 'c', 'd'] };
  const none = place(t.rows.map((_, i) => t.props?.[i]), null);
  put(t, 2, { height: 5 });
  const some = place(t.rows.map((_, i) => t.props?.[i]), 0);
  const more = place(t.rows.map((_, i) => t.props![i]), 9);
  const holders = t.rows.map((_, i) => t.props?.[i]);
  const held = place(holders, null) + holders.length + holders.filter(h => h === undefined).length;
  let n = 0; t.props!.forEach(() => { n++; });
  return [none, some, more, held, n, JSON.stringify(t)].join(' | ');
}
`, ['main', 'rows']));

test('flat of rows whose elements hold arrays with gaps matches Node', t => compareStrings(t, `
interface Run { text: string }
interface Cell { paragraphs: { runs: Run[] }[] }
function put(runs: Run[], at: number): void { runs[at] = { text: 'far' }; }
export function main(): string {
  const rows: Cell[][] = [[{ paragraphs: [{ runs: [{ text: 'a' }] }] }], [], [{ paragraphs: [] }, { paragraphs: [{ runs: [] }, { runs: [{ text: 'z' }] }] }]];
  put(rows[0]![0]!.paragraphs[0]!.runs, 2);
  const all = rows.flat().flatMap((cell) => cell.paragraphs);
  let n = 0; for (const p of all) p.runs.forEach(() => { n++; });
  return [all.length, n, rows.flat().length, JSON.stringify(all), all.every((p) => p.runs.every((r) => r.text !== ''))].join(' ');
}
`, ['main']));

test('arrays with gaps in a spread object whose property is written again match Node', t => compareStrings(t, `
interface Props { height: number; note?: string }
interface Table { id: string; rows: string[]; props?: Props[] }
function put(t: Table, at: number, p: Props): void { t.props ??= []; t.props[at] = p; }
const copy = <T extends object>(item: T): T => ({ ...item });
function taller(t: Table, by: number): Table {
  return { ...t, rows: t.rows.map((r) => r + '!'), ...(t.props && { props: t.props.map((p) => copy({ ...p, height: p.height + by })) }) };
}
function only(t: Table): Table { return { ...t, ...(t.rows.length > 1 && { props: [{ height: 9 }] }) }; }
export function main(): string {
  const t: Table = { id: 't', rows: ['a', 'b'] };
  const none = JSON.stringify(taller(t, 1));
  put(t, 2, { height: 5, note: 'n' });
  const more = taller(t, 2); let n = 0; more.props!.forEach(() => { n++; });
  const last = only(t); put(last, 3, { height: 1 });
  return [none, JSON.stringify(more), n, JSON.stringify(last), JSON.stringify(t)].join(' | ');
}
`, ['main']));

test('rows a flatMap joins, and new objects beside them, match Node where gaps are told from undefined', t => compareStrings(t, `
import type { Paragraph, Run } from './run';
interface Filled { runs: Run[]; empty: boolean }
function put(runs: Run[], at: number): void { runs[at] = { text: 'far' }; }
function fill(host: Paragraph, blocks: Paragraph[], empty: boolean): Filled {
  const { sizes: _s, ...base } = host.runs[0]!;
  const runs = empty
    ? [{ ...base }]
    : blocks.flatMap((block, index) => {
        const lines = block.id > 0 ? block.runs : [];
        return index ? [{ ...base, text: '\\n' }, ...lines] : lines;
      });
  return { runs, empty };
}
function either(host: Paragraph, other: Run[], at: number): Filled {
  const { sizes: _s, ...base } = host.runs[0]!;
  const runs = at > 0 ? other : [{ ...base, text: 'x' }, { ...base, text: 'y' + at }];
  const more = other.length > 5 ? other : null;
  return { runs: more ?? runs, empty: false };
}
export function main(): string {
  const p: Paragraph = { id: 1, runs: [{ text: 'a', bold: true, sizes: [1] }] };
  const q: Paragraph = { id: 2, runs: [{ text: 'b' }] };
  put(q.runs, 2);
  const one = fill(p, [q], true); const two = fill(p, [p, q], false);
  put(one.runs, 2);
  let n = 0; two.runs.forEach(() => { n++; });
  return [JSON.stringify(one), JSON.stringify(two), two.runs.length, n, JSON.stringify(either(p, q.runs, 0)), JSON.stringify(either(p, q.runs, 1))].join(' | ');
}
`, ['main'], { 'ruby.ts': 'export interface Ruby { base: string; size?: number }\n', 'run.ts': `
import type { Ruby } from './ruby';
export interface Run { text: string; bold?: boolean; ruby?: Ruby; sizes?: readonly number[] }
export interface Paragraph { id: number; runs: Run[] }
` }));

test('callback parameters typed by a function type of the program can hold gaps', t => compareStrings(t, `
interface Run { text: string; tag?: string }
interface Para { id: number; runs: Run[] }
function each(runs: readonly Run[], visit: (tag: string, runs: Run[]) => void): void {
  for (const tag of ['x', 'y']) visit(tag, runs.filter((r) => r.tag === tag));
}
function put(runs: Run[], at: number): void { runs[at] = { text: 'far' }; }
export function main(): string {
  const p: Para = { id: 1, runs: [{ text: 'a', tag: 'x' }, { text: 'b', tag: 'x' }, { text: 'c' }, { text: 'd', tag: 'y' }] };
  const kept: Para[] = [];
  each(p.runs, (tag, runs) => { kept.push({ ...p, id: tag.length, runs }); });
  put(kept[1]!.runs, 3);
  let n = 0; for (const k of kept) k.runs.forEach(() => { n++; });
  return JSON.stringify(kept) + n;
}
`, ['main']));

// (The promise keeps the program from giving all its arrays gaps: those of cells alone have them.)
test('only the arrays that need gaps have them where the program cannot hold gaps in others', t => compareAwaited(t, `
interface Cell { id: number; col: number; span: number }
interface Box { label: string; cells: Cell[]; cover: (Cell | undefined)[][] }
// (A promise of an array keeps the program from giving its arrays gaps: they stay dense.)
interface Held { items: number[] }
function put(held: Held, at: number, item: number): void { held.items[at] = item; }
const later = (held: Held): Promise<number[]> => Promise.resolve(held.items);
function grid(cells: Cell[][], columns: number): Box {
  const cover = cells.map((row) => {
    const line: (Cell | undefined)[] = new Array(columns);
    for (const entry of row) for (let k = 0; k < entry.span; k++) line[entry.col + k] = entry;
    return line;
  });
  return { label: 'g' + columns, cells: cells.flat(), cover };
}
function sums(steps: readonly { at: number; by: number }[], n: number): string {
  const out: number[] = new Array(n);
  for (const { at, by } of steps) out[at] = by;
  let seen = ''; out.forEach((v, i) => { seen += i + ':' + v + ' '; });
  return seen + out.length;
}
const shown = (b: Box): string => b.cover.map((line) => line.map((c) => c ? c.id : '-').join('')).join('/') + b.cover.map((l) => l.length).join();
export async function main(): Promise<string> {
  const b = grid([[{ id: 1, col: 1, span: 2 }], [{ id: 2, col: 0, span: 1 }, { id: 3, col: 3, span: 2 }]], 4);
  const held: Held = { items: [1, 2] }; put(held, 2, 3);
  return [shown(b), sums([{ at: 2, by: 5 }, { at: 0, by: 1 }], 4), sums([{ at: 6, by: 5 }], 3), (await later(held)).join()].join(' | ');
}

`, ['main']));

test('arrays with gaps given by (test && f()) || g()', t => compareStrings(t, `
interface Block { id: string }
function group(blocks: readonly Block[], value: string): Block[] | undefined {
  if (value === 'skip') return undefined;
  return blocks.map(block => ({ id: block.id + value }));
}
function plain(blocks: readonly Block[], at: number): Block[] {
  const output: Block[] = [];
  let i = at;
  for (const block of blocks) { output[i] = block; i += 1; }
  return output;
}
function fill(blocks: Block[], value: string | undefined, at: number): Block[] {
  const output = (value !== undefined && group(blocks, value)) || plain(blocks, at);
  return output;
}
function length(blocks: Block[], on: boolean): number { const all = (on && plain(blocks, 2)) || blocks; return all.length; }
function describe(blocks: Block[]): string { let out = ''; blocks.forEach((b, i) => { out += i + b.id; }); return out + blocks.length + (1 in blocks); }
export function main(): string {
  const blocks = [{ id: 'a' }, { id: 'b' }];
  return [describe(fill(blocks, 'x', 0)), describe(fill(blocks, 'skip', 2)), describe(fill(blocks, undefined, 0)), length(blocks, true), length(blocks, false)].join('|');
}
`, ['main']));
