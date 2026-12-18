// `row[key]!.push(x)` on entries of symbol index signatures, compared with Node.js. The entry's
// array is shared with every other reference to it.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('push on symbol entries shares the array with every alias', async t => {
  await compareStrings(t, `
interface D { [key: symbol]: number[]; }
interface Row { n: number; [key: symbol]: number | number[]; }
interface R { title: string; [key: symbol]: string[] | string; }
interface Rec { list: number[]; [key: symbol]: number[]; }
const sym = Symbol('s');
const other = Symbol('o');
export function f(): string {
  const row: D = {}; row[sym] = [1];
  row[sym]!.push(2);
  row[sym]!.push(3, 4);
  row[sym]!.push(...[5, 6]);
  row[sym]!.push();
  return row[sym]!.join(',');
  }
export function alias(): string {
  const row: D = {};
  const s = [1]; row[sym] = s;
  row[sym]!.push(2);
  const a = row[sym]!; a.push(3); s.push(4);
  const r2 = row; r2[sym]!.push(5);
  return s.join() + a.join() + row[sym]!.join() + String(a === s) ;
  }
export function two(): string {
  const row: D = {};
  const s = [1]; row[sym] = s; row[other] = row[sym]!;
  row[sym]!.push(2); row[sym] = [7];
  row[sym]!.push(8);
  return row[other]!.join() + '|' + s.join() + '|' + row[sym]!.join();
  }
export function rec(): string {
  const row: Rec = { list: [0] }; row[sym] = row.list;
  row[sym]!.push(2); row.list.push(3);
  const c = { ...row }; c[sym]!.push(4);
  return row.list.join();
  }
function add(d: D, r: Rec, k: symbol, x: number): void { d[k]!.push(x); r[k]!.push(x); }
export function param(): string {
  const s = [1];
  const d: D = { [sym]: s };
  const r: Rec = { list: [], [sym]: s }; add(d, r, sym, 5);
  return d[sym]!.join() + r[sym]!.join();
  }
`, ['f', 'alias', 'two', 'rec', 'param']);
});

test('the receiver, the key and the entry are read before the arguments run', async t => {
  await compareStrings(t, `
interface Rec { list: number[]; [key: symbol]: number[]; }
interface D { [key: symbol]: number[]; }
const sym = Symbol('s');
const other = Symbol('o');
export function f(): string { const s = [1]; const row: Rec = {list: s}; row[sym] = s;
  const replace = (): number => { row[sym] = [9]; return 2; };
  row[sym]!.push(replace()); return row[sym]!.join(',') + '|' + s.join(','); }
export function f1(): string { const s = [1]; const row: D = {}; row[sym] = s;
  const replace = (): number => { row[sym] = [9]; return 2; };
  row[sym]!.push(replace()); return row[sym]!.join(',') + '|' + s.join(','); }
export function f2(): string { const s = [1]; const row: Rec = {list: s}; row[sym] = s;
  const drop = (): number => { delete row[sym]; return 2; };
  row[sym]!.push(drop(), drop()); return String(sym in row) + '|' + s.join(','); }
class Seen { log = ''; }
const seen = new Seen();
export function k(): string { const row: Rec = {list: []}; row[other] = []; 
  const key = (): symbol => { seen.log += 'k'; return other; }; const get = (): Rec => { seen.log += 'r'; return row; };
  const a = (): number => { seen.log += 'a'; return row[other]!.length; };
  get()[key()]!.push(a(), a()); get()[key()]!.push(a()); return row[other]!.join(',') + seen.log; }
export function keychange(): string {
  const row: D = {}; row[sym] = [1]; row[other] = [2]; class Key { k: symbol = sym;
  } const key = new Key();
  const turn = (): number => { key.k = other;
  return 3;
  };
  row[key.k]!.push(turn()); row[key.k]!.push(4); return row[sym]!.join() + '|' + row[other]!.join(); }
export function own(): string {
  const s = [1];
  const row: D = {}; row[sym] = s;
  row[sym]!.push(row[sym]!.length, ...row[sym]!);
  row[sym]!.push(row[sym]!.length);
  return s.join();
  }
`, ['f', 'f1', 'f2', 'k', 'keychange', 'own']);
});

test('push on a missing symbol entry throws before its arguments run', async t => {
  await compareStrings(t, `
interface Rec { list: number[]; [key: symbol]: number[]; }
interface D { [key: symbol]: number[]; }
const sym = Symbol('s');
export function f(): string { const row: Rec = {list: [1]}; let log = '';
  const arg = (): number => { log += 'arg'; return 1; };
  try { row[sym]!.push(arg()); } catch (e) { log += (e as Error).message; }
  return log + row.list.join(','); }
export function g(): string { const row: D = {}; let log = '';
  const arg = (): number => { log += 'arg'; return 1; };
  try { row[sym]!.push(arg()); } catch (e) { log += (e as Error).message; }
  try { row[sym]!.push(...[arg()]); } catch (e) { log += (e as Error).message; }
  try { row[sym]!.push(); } catch (e) { log += (e as Error).message; }
  return log + String(sym in row); }
`, ['f', 'g']);
});

test('a missing entry TypeScript holds present throws inside try', async t => {
  await compareStrings(t, `
interface D { [key: symbol]: number[]; }
const sym = Symbol('s');
export function g(): string { const row: D = {}; let log = ''; row[sym] = [1];
  const arg = (): number => { log += 'arg'; return 1; };
  try { delete row[sym]; row[sym].push(arg()); } catch (e) { log += (e as Error).message; }
  return log; }
`, ['g']);
});

test('symbol entries of module state, class fields and static fields', async t => {
  await compareStrings(t, `
interface D { [key: symbol]: string[]; }
interface Rec { list: string[]; [key: symbol]: string[]; }
const sym = Symbol('s');
const table: D = {};
const recs: Rec = { list: [] };
let later: D = {};
class Box { d: D = {}; r: Rec = { list: ['l'] }; static all: D = {};
  init(): void { this.d[sym] = ['c']; this.d[sym]!.push('c2'); this.r[sym] = ['r']; this.r[sym]!.push('r2'); }
  add(k: symbol, x: string): void { this.d[k]!.push(x); this.r[k]!.push(x); (Box.all[k] ??= []).push(x); Box.all[k]!.push('!');
  } }
export function state(): string { table[sym] = ['a']; table[sym]!.push('b'); recs[sym] = recs.list; recs[sym]!.push('z'); later[sym] = table[sym]!; later[sym]!.push('q'); later = {};
  return table[sym]!.join() + recs.list.join();
  }
export function field(): string {
  const b = new Box(); b.init(); b.add(sym, 'x'); b.d[sym]!.push('y');
  return b.d[sym]!.join() + b.r[sym]!.join() + Box.all[sym]!.join();
  }
`, ['state', 'field']);
});

test('push and pop of symbol entries as values', async t => {
  await compareStrings(t, `
interface D { [key: symbol]: number[]; }
const sym = Symbol('s');
export function v(): string {
  const row: D = { [sym]: [3, 1] };
  const n = row[sym]!.push(2);
  const p = row[sym]!.pop(); row[sym]!.pop(); row[sym]!.unshift(8);
  return [n, p, row[sym]!.push(4, 5)].join() + row[sym]!.join();
  }
`, ['v']);
});

test('shift, unshift and splice of symbol entries', async t => {
  await compareStrings(t, `
const sym = Symbol('s');
export function change(): string {
  const shared = [1, 2, 3, 4, 5];
  const row: Record<symbol, number[]> = {};
  row[sym] = shared;
  row[sym]!.shift();
  const first = row[sym]!.shift();
  row[sym]!.splice(0, 1);
  const cut = row[sym]!.splice(1, 1, 8, 9);
  row[sym]!.unshift(7);
  return [first, cut.join('-'), shared.join('-')].join();
}
`, ['change']);
});

test('symbol entries holding arrays of records and of arrays', async t => {
  await compareStrings(t, `
interface P { x: number; }
interface D { [key: symbol]: P[]; }
interface Nest { [key: symbol]: number[][]; }
const sym = Symbol('s');
export function r(): string {
  const p: P = { x: 1 };
  const row: D = { [sym]: [] };
  row[sym]!.push(p); p.x = 5;
  const q0 = row[sym]![0]!; q0.x++;
  return String(p.x) + row[sym]!.map(q => q.x).join();
  }
export function n(): string {
  const i = [1];
  const row: Nest = { [sym]: [] };
  row[sym]!.push(i); i.push(2); row[sym]![0]!.push(3);
  return i.join() + row[sym]!.length;
  }
`, ['r', 'n']);
});

test('narrowed and optional entries, and a push while iterating', async t => {
  await compareStrings(t, `
const sym = Symbol('s');
export function v(): string {
  const row: Record<symbol, number[]> = { [sym]: [3, 1] }; if (row[sym]) row[sym].push(1); row[sym]?.push(2); for (const x of row[sym]!) if (x === 3) row[sym]!.push(7);
  return row[sym]!.join();
  }
`, ['v']);
});

test('other reads of a narrowed entry inside try', async t => {
  await compareStrings(t, `
interface Rec { list: number[]; [key: symbol]: number[]; }
interface D { [key: symbol]: number[]; }
const sym = Symbol('s');
export function a(): string { const row: Rec = { list: [1] }; let log = ''; row[sym] = [1];
  try { delete row[sym]; row[sym].push(1); } catch (e) { log += (e as Error).message; }
  try { row[sym] = [2]; delete row[sym]; log += row[sym].length; } catch (e) { log += (e as Error).message; }
  return log; }
export function b(): string {
  const row: D = { [sym]: [1] }; try { if (row[sym]) row[sym].push(2);
  row[sym]!.push(3);
  } finally { row[sym]!.push(4);
  } return row[sym]!.join();
  }
`, ['a', 'b']);
});

test('grouping into symbol entries, copies and callbacks', async t => {
  await compareStrings(t, `
interface D { [key: symbol]: string[]; }
const a = Symbol('a');
const b = Symbol('b');
function group(words: string[]): D { const out: D = {}; for (const w of words) { const k = w.startsWith('a') ? a : b; if (!out[k]) out[k] = []; out[k]!.push(w);
  } return out;
  }
export function g(): string {
  const d = group(['ax', 'b', 'ay', 'c']);
  const copy: D = { ...d }; copy[a]!.push('n'); copy[b] = []; copy[b]!.push('only');
  return d[a]!.join() + '|' + d[b]!.join() + '|' + copy[b]!.join();
  }
export function h(): string {
  const d: D = { [a]: [] }; ['x', 'y'].forEach(w => { d[a]!.push(w);
  }); ['z'].forEach(w => d[a]!.push(w));
  return d[a]!.join();
  }
`, ['g', 'h']);
});

test('entries read without an assertion where index reads are unchecked', async t => {
  await compareStrings(t, `
interface Row { list: number[]; [key: symbol]: number[]; }
const sym = Symbol('s');
export function present(): string {
  const row: Row = { list: [] };
  row[sym] = row.list;
  row[sym].push(1);
  row[sym].push(2, 3);
  return row.list.join();
}
export function missing(): string {
  const row: Row = { list: [] };
  const dict: Record<symbol, number[]> = {};
  let log = '';
  const arg = (): number => { log += 'arg'; return 1; };
  try { row[sym].push(arg()); } catch (e) { log += (e as Error).message; }
  try { dict[sym].push(arg()); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['present', 'missing'], {}, false, { noUncheckedIndexedAccess: false });
});

test('forms that still fail at conversion', t => rejects(t, [
  ['a symbol dictionary field changed in its constructor', `
const sym = Symbol('s');
class Box {
  d: Record<symbol, number[]> = {};
  constructor() { this.d[sym] = [1]; this.d[sym]!.push(2); }
}
export function f(): string { return new Box().d[sym]!.join(); }
`, /changing this symbol dictionary needs a local or an initialized field/],
]));
