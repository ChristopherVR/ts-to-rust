// Arrays whose elements may be undefined themselves (`(Cell | undefined)[]`), written past their end
// (src/gap-arrays.mjs): an `undefined` the program stores is an element, a gap is not.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a row filled by column and span match Node', t => compareStrings(t, `
interface Cell { col: number; span: number }
interface Grid { columns: number; readonly cover: (Cell | undefined)[][]; notes: (string | undefined)[] }
function make(rows: Cell[][], columns: number): Grid {
  const cover = rows.map(cells => {
    const line: (Cell | undefined)[] = new Array(columns);
    for (const entry of cells) for (let k = 0; k < entry.span; k++) line[entry.col + k] = entry;
    return line;
  });
  return { columns, cover, notes: ['a', undefined, 'c'] };
}
const at = (grid: Grid, r: number, c: number): Cell | undefined => grid.cover[r]?.[c];
function put(xs: (number | undefined)[], i: number, v: number | undefined): void { xs[i] = v; }
function seen(xs: readonly (number | undefined)[]): string {
  const out: string[] = [];
  xs.forEach((x, i) => { out.push(i + '=' + x); });
  return out.join() + ';' + xs.map(x => x ?? -1).join() + ';' + JSON.stringify(xs) + ';' + (2 in xs) + ';' + xs.length + ';' + xs.includes(undefined) + ';' + Object.keys(xs).join();
}
export function run(): string {
  const g = make([[{ col: 0, span: 2 }, { col: 3, span: 1 }], [{ col: 1, span: 1 }], [{ col: 2, span: 4 }]], 4);
  const out: string[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) out.push(String(at(g, r, c)?.col));
  out.push(String(g.cover === g.cover), g.cover.map(line => line.length + ':' + line.filter(x => x).length + ':' + [...line].map(x => typeof x).join('')).join('|'));
  const xs: (number | undefined)[] = [1, undefined];
  put(xs, 4, 5); put(xs, 2, undefined); put(xs, -1, 9);
  out.push(seen(xs), String(xs[-1]), String(xs[3]));
  xs.push(undefined); xs[xs.length + 1] = 7;
  out.push(seen(xs), seen(xs.slice(1)), seen([...xs]), seen([3, 4].map(x => x > 3 ? x : undefined)));
  const v = xs[0]; const w = xs[3];
  out.push(v === undefined ? 'none' : v.toFixed(1), String(w === undefined), String((w ?? 0) + 1));
  for (const x of xs) out.push(x === undefined ? '_' : String(x));
  g.notes[5] = 'z';
  out.push(g.notes.map(n => n?.length ?? 'gap').join('/'), g.notes.join('-'));
  return out.join('\\n');
}
`, ['run']));

test('aliases, inferred arrays, copies and results of library calls match Node', t => compareStrings(t, `
type Slot = number | undefined;
interface Row { slots: Slot[]; name: string }
const pick = (xs: readonly Slot[]): string => xs.map((x, i) => x === undefined ? 'u' + i : 'n' + x).join();
function fill(row: Row, i: number, v: Slot): void { row.slots[i] = v; }
function rowOf(name: string, slots: Slot[] = [undefined]): Row { return { name, slots }; }
function* each(row: Row): Generator<Slot> { for (const s of [...row.slots]) yield s; }
export function run(): string {
  const out: string[] = [];
  const inferred = [1, undefined, 3];
  const a = rowOf('a', inferred);
  const b = rowOf('b');
  const c: Row = { name: 'c', slots: [4, 5].map(x => x > 4 ? undefined : x) };
  for (const row of [a, b, c]) { fill(row, 5, 6); fill(row, 7, undefined); out.push(row.name + ':' + pick(row.slots) + ':' + row.slots.length); }
  out.push(inferred.length + '/' + inferred.map(x => x ?? 0).join());
  const copy = a.slots.slice(); copy.pop(); copy.reverse();
  out.push(pick(copy), pick(a.slots.filter(x => x !== 3)), String(a.slots.some(x => x === undefined)), String(a.slots.every(x => x !== undefined)));
  let n = 0; a.slots.forEach(() => { n++; }); out.push(String(n));
  const spare = { ...a, slots: [...a.slots] }; let m = 0; spare.slots.forEach(() => { m++; }); out.push(String(m));
  out.push([...each(a)].map(x => String(x)).join(), JSON.stringify(a), JSON.stringify([b, c]));
  out.push(String(a.slots.findIndex(x => x === undefined)), String(a.slots.indexOf(3)), String(a.slots.at(-1)));
  return out.join('\\n');
}
`, ['run']));

test('rest parameters match Node', t => compareStrings(t, `
type Slot = number | undefined;
function put(xs: Slot[], i: number, v: Slot): Slot[] { xs[i] = v; return xs; }
const count = (xs: readonly Slot[]): string => { let n = 0; xs.forEach(() => { n++; }); return n + '/' + xs.length; };
function rest(...xs: Slot[]): string { return count(xs) + count(put(xs, 4, 1)); }
export function run(): string {
  const out: string[] = [];
  out.push(rest(1, undefined), rest());
  return out.join('\\n');
}
`, ['run']));

test('casts, conditionals, Maps, rows and later assignments match Node', t => compareStrings(t, `
type Slot = number | undefined;
function put(xs: Slot[], i: number, v: Slot): Slot[] { xs[i] = v; return xs; }
const count = (xs: readonly Slot[]): string => { let n = 0; xs.forEach(() => { n++; }); return n + '/' + xs.length; };
export function run(): string {
  const out: string[] = [];
  const cast = [undefined, 1] as Slot[]; out.push(count(put(cast, 3, 1)));
  for (const yes of [true, false]) { const xs: Slot[] = yes ? [undefined] : [1, undefined]; out.push(count(put(xs, 5, undefined))); }
  const m = new Map<string, Slot[]>(); m.set('a', [undefined, 3]); put(m.get('a')!, 6, 2); out.push(count(m.get('a')!));
  const n = new Map<string, Slot[]>([['b', [undefined]]]); put(n.get('b')!, 2, 2); out.push(count(n.get('b')!));
  let later: Slot[] = []; later = [undefined, undefined]; put(later, 3, 3); out.push(count(later));
  out.push(count(put(Array.from({ length: 3 }, (_, i) => i > 1 ? i : undefined), 5, 1)));
  const nested: Slot[][] = [[undefined], [1]]; for (const row of nested) put(row, 3, 0); out.push(nested.map(count).join());
  nested.push([undefined, undefined]); out.push(count(nested[2]!));
  return out.join('\\n');
}
`, ['run']));

test('elements that may also be null match Node', t => compareStrings(t, `
interface Item { n: number }
type Cell = Item | null | undefined;
class Grid { cells: Cell[] = [null, undefined]; set(i: number, v: Cell): void { this.cells[i] = v; } get(i: number): Cell { return this.cells[i]; } }
export function run(): string {
  const g = new Grid(); g.set(4, { n: 4 }); g.set(6, null); g.set(7, undefined);
  const out: string[] = [];
  g.cells.forEach((c, i) => { out.push(i + ':' + (c === null ? 'null' : c === undefined ? 'undef' : c.n)); });
  for (let i = -1; i < 9; i++) { const c = g.get(i); out.push(c === null ? 'N' : c === undefined ? 'U' : String(c.n)); }
  out.push(JSON.stringify(g.cells), String(3 in g.cells), String(1 in g.cells), g.cells.filter(c => c === undefined).length + '');
  const it: Item = { n: 1 }; g.set(5, it); it.n = 9; out.push(String(g.get(5)?.n), String(g.cells.includes(it)), String(g.cells[5] === it));
  return out.join('\\n');
}
`, ['run']));

test('output and concat match Node', t => compareStrings(t, `
import { inspect } from 'node:util';
interface Rec { flags: (boolean | undefined)[]; tags: Array<string | undefined> }
function edit(r: Rec, i: number): Rec { r.flags[i] = true; r.tags[i] = 'x'; return r; }
export function run(): string {
  const r = edit({ flags: [false, undefined], tags: ['a', undefined] }, 4);
  const s = { ...r, flags: r.flags.concat([undefined]) };
  return [inspect(r), inspect(s), JSON.stringify(s), r.tags.join('|')].join('\\n');
}
`, ['run']));

test('a generic class match Node', t => compareStrings(t, `
class Table<T> { rows: (T | undefined)[] = []; put(i: number, v: T | undefined): void { this.rows[i] = v; } seen(): number { let n = 0; this.rows.forEach(() => { n++; }); return n; } }
export function run(): string {
  const t = new Table<string>(); t.put(2, 'a'); t.put(4, undefined); const u = new Table<number>(); u.put(1, 1);
  return [t.seen(), t.rows.length, u.seen(), String(t.rows[1]), t.rows.join('-')].join('|');
}
`, ['run']));
