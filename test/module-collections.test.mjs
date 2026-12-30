// Module-level collections changed through a parameter, a loop or pattern binding, or a namespace
// value that may be one of several modules: the change reaches every other name, as in Node.js.
import test from 'node:test';
import { compareAwaited, compareStrings } from './support/compare.mjs';

const ES2023 = { target: 'ES2023' };
const compare = (t, source, modules = {}) => compareStrings(t, source, ['f'], modules, false, ES2023);

const DATA = `const list = [1]; const rows = [[1], [2]]; const state = { items: [1], n: 2 };
const map = new Map<string, number[]>([['k', [1]]]); const dict: Record<string, number[]> = { a: [1] };
function add(xs: number[]): void { xs.push(xs.length); }
function show(): string { return [list.join('.'), rows.map(r => r.join('.')).join(), state.items.join('.'), map.get('k')!.join('.'), dict['a']!.join('.')].join('|'); }
`;

// One change per program: no other line can make the kind shared for it.
for (const [name, body, top = ''] of [
  ['a parameter', 'add(list); list.push(5); add(list);'],
  ['an element, a field and entries as arguments', `add(rows[0]!); add(state.items); add(map.get('k')!); add(dict['a']!);`],
  ['nested calls and recursion', 'walk(list, 3);', 'function walk(xs: number[], n: number): void { if (n > 0) { xs.push(n); walk(xs, n - 1); } }'],
  ['a method and a generic function', 'new A().add(list); put(list, 4);',
    'class A { add(xs: number[]): void { xs.push(1); } } function put<T>(xs: T[], v: T): void { xs.push(v); }'],
  ['a callback parameter', 'apply(xs => { xs.push(1); }, list);', 'function apply(g: (xs: number[]) => void, xs: number[]): void { g(xs); }'],
  ['a function with a rest parameter', 'put(list, 3, 4); put(list);', 'function put(to: number[], ...vs: number[]): void { to.push(...vs, vs.length); }'],
  ['the same array in two parameters', 'both(list, list);', 'function both(a: number[], b: number[]): void { a.push(b.length); b.push(a.length); }'],
  ['a loop', 'for (const row of rows) row.push(0);'],
  ['an element write in a loop', 'for (const row of rows) row[0] = 5;'],
  ['a loop over entries', 'for (const [i, row] of rows.entries()) row.push(i); for (const [, v] of map) v.push(3);'],
  ['array destructuring', 'const [first] = rows; first!.push(1);'],
  ['object destructuring', 'const { items, n } = state; items.push(n);'],
  ['forEach', 'rows.forEach(row => { row.push(0); });'],
  ['a loop element kept in an object', 'for (const row of rows) { const o = { v: row }; o.v.push(1); }'],
  ['a destructured field kept in an object', 'const { items } = state; const o = { v: items }; o.v.push(2);'],
  ['a field of a parameter kept in an object', 'keep(state);', 'function keep(r: { items: number[]; n: number }): void { const o = { v: r.items }; o.v.push(9); }'],
  ['entries kept in an object', `const o = { v: map.get('k')!, w: dict['a']! }; o.v.push(2); o.w.push(3);`],
  ['an optional element kept in an object', 'const first = rows.at(0); if (first) { const o = { v: first }; o.v.push(2); }'],
]) {
  test(`module collection changed through ${name}`, t => compare(t, `${DATA}${top}\nexport function f(): string { ${body} return show(); }\n`));
}

for (const [name, source] of Object.entries({
  dictionary: `const d: Record<string, number> = { a: 1 }; function g(x: Record<string, number>): void { x['k'] = 1; delete x['a']; }
export function f(): string { g(d); return Object.keys(d).join() + d['k']; }`,
  map: `const d = new Map<string, number>(); function g(x: Map<string, number>): void { x.set('a', (x.get('a') ?? 0) + 1); }
export function f(): string { g(d); g(d); return String(d.get('a')) + d.size; }`,
  set: `const d = new Set<string>(); function g(x: Set<string>): void { x.add('a'); } export function f(): string { g(d); g(d); return [...d].join() + d.size; }`,
  'typed array': `const d = new Uint8Array(4); function g(x: Uint8Array): void { x[1] = 7; x.fill(3, 2); } export function f(): string { g(d); return d.join(); }`,
})) test(`module ${name} changed through a parameter`, t => compare(t, source));

test('module array changed by an async function', t => compareAwaited(t, `const list: number[] = [];
async function g(xs: number[]): Promise<void> { xs.push(1); await null; xs.push(2); }
export async function f(): Promise<string> { const p = g(list); const before = list.join(); await p; return before + '|' + list.join(); }
`, ['f']));

// Module data is built on first use, so what an initializer reads must not be what changed since.
test('module initializers read collections as the module loads', t => compare(t, `const list = [1];
const copy = [...list, 2]; const total = list.length; const holder = { list };
function add(xs: number[]): void { xs.push(7); }
export function f(): string { add(list); return list.join() + '|' + copy.join() + '|' + total + '|' + holder.list.join(); }
`));

const exportsOf = name => `export const list = ['${name}', 'q']; export const nums = [1, 2];
export const cfg = { name: '${name}', tags: ['t${name}'], deep: { xs: [1] } }; export const recs = [{ id: '${name}', xs: [1] }];
export const rows = [[1], [2]]; export const dict: Record<string, number> = { a: 1 }; export const set = new Set(['${name}']);
export function show(): string { return [list.join('.'), nums.join('.'), cfg.name, cfg.tags.join('.'), cfg.deep.xs.join('.'), recs.map(r => r.id + r.xs.join('.')).join(), rows.map(r => r.join('.')).join(), Object.keys(dict).map(k => k + dict[k]).join(), [...set].join('.')].join(';') + '#'; }
`;
const modules = { 'a.ts': exportsOf('a'), 'b.ts': exportsOf('b') };
for (const [name, body] of Object.entries({
  push: `n.list.push('x');`,
  'an element write': `n.list[0] = 'w';`,
  'dictionary and Set changes': `n.dict['t'] = i; n.dict.a = 9; delete n.dict['t']; n.set.add('s' + i);`,
  pop: `n.rows.pop();`,
  'destructuring and a change': `const { list, nums: ns, set } = n; list.push('k'); ns.push(i); set.add('s'); out += n.list.length;`,
  'destructuring and reads': `const { list, dict, set, cfg: { tags } } = n; out += list.join() + dict['a'] + set.size + tags.join();`,
  'records holding collections': `out += n.cfg.name + n.cfg.tags.join() + n.cfg.deep.xs[0] + n.recs[0]!.xs.length; const r = n.cfg; out += r.tags.length;`,
  'changes inside records': `n.cfg.tags.push('z' + i); n.cfg.deep.xs[0] = i; for (const r of n.recs) r.xs.push(i);`,
  'a nested pattern': `const { cfg: { tags, deep: { xs } }, rows: [first] } = n; tags.push('w'); xs.push(i); first!.push(i);`,
})) test(`through a namespace that may be several modules: ${name}`, t => compare(t, `import * as a from './a'; import * as b from './b';
function pick(i: number): typeof a | typeof b { return i % 2 === 0 ? a : b; }
export function f(): string { let out = ''; for (let i = 0; i < 3; i++) { const n = pick(i); ${body} } return out + a.show() + b.show(); }
`, modules));

// Forms that failed at conversion before their kind could be shared.
test('changed parameters, fields and temporaries', t => compareStrings(t, `interface R { xs: number[]; bytes: Uint8Array }
const rec = (): R => ({ xs: [1], bytes: new Uint8Array(2) });
const grow = (xs: number[]): void => { xs.push(1); };
function add(a: number[]): void { a.push(1); }
function set(d: Record<string, number>): void { d.a = 1; }
export function temporaries(): string { add([1]); set({}); const { xs } = rec(); xs.push(2); return String(xs.length); }
function pattern({ xs }: { xs: number[] }): number { xs.push(1); return xs.length; }
export function patterns(): string { const r = rec(); return pattern(r) + '' + pattern({ xs: [] }) + r.xs.length; }
function locals(r: R): string { const a = r.xs; a.push(1); a[0] = 5; add(a); grow(a); const { bytes } = r; bytes[0] = 1; const b = r.bytes; b.fill(3, 1); return r.xs.join() + r.bytes.join() + (a === r.xs); }
export function fields(): string { const r = rec(); return locals(r) + r.xs.length; }
function reassigned(r: R): string { let { xs } = r; xs = [7]; xs.push(8); return xs.join() + r.xs.join(); }
export function lets(): string { return reassigned(rec()); }
function rest(...xs: number[]): number { xs.push(1); return xs.length; }
export function rests(): string { const a = [4]; return rest(1) + '' + rest(...a) + a.length; }
function run(f: (xs: number[]) => void): string { const a = [1]; f(a); return a.join(); }
export function callback(): string { return run(xs => { xs.push(2); }); }
function each(xs: number[]): number { xs.forEach((x, i, all) => { all.push(x); }); return xs.length; }
export function third(): string { return String(each([1, 2])); }
class B { bump: ((xs: number[]) => void) | undefined; }
export function optional(): string { const b = new B(); const a: number[] = []; b.bump?.(a); b.bump = xs => { xs.push(1); }; b.bump?.(a); return String(a.length); }
interface Row { args: string[]; deep: number[][] }
export function flat(): string { const rows: Row[] = [{ args: ['a'], deep: [[1]] }]; const all = rows.flatMap(r => r.args); all.push('b'); const deep = rows.flatMap(r => r.deep); deep[0]!.push(2); return all.join() + rows[0]!.args.join() + rows[0]!.deep[0]!.join(); }
`, ['temporaries', 'patterns', 'fields', 'lets', 'rests', 'callback', 'third', 'optional', 'flat'], {}, false, ES2023));

test('loops over module collections that calls change', t => compareAwaited(t, `const events = ['b', 'a']; const xs = [1, 2, 3]; const log: string[] = ['x', 'y'];
function note(e: string): void { if (events.length < 6) events.push(e + '!'); }
function reorder(): void { log.sort((a, b) => a < b ? 1 : -1); }
function bump(): void { xs[1]!++; xs[2]! **= 2; }
export async function f(): Promise<string> {
  let s = ''; for (const e of events) { s += e; note(e); } for (const e of log) { s += e; reorder(); }
  for (const x of xs) { s += x; bump(); } for (const e of log) { s += e; await 0; if (log.length < 4) log.push('z'); }
  return s + events.join() + xs.join() + log.join();
}
`, ['f']));

test('a module tuple written through a parameter is shared', t => compareStrings(t, `const pair: [number, number] = [1, 2];
function g(x: [number, number]): void { x[0] = 5; }
export function f(): string { g(pair); return pair.join(); }
`, ['f']));

test('module constants hold instances of imported classes', async t => {
  await compareStrings(t, `
import Dflt, { Item, count } from './c2b';
import * as ns from './c2b';
const a = new Item('a');
const b = new ns.Item();
const d = new Dflt();
const before = count();
export function f(): string { const c = new Item('c'); a.bump('k'); a.bump('k'); return [a.id, b.id, d.id, c.id, before, count(), Item.all.join('+'), a.bump('k'), d.bump('init'), a.name, b.name, d.name, a === (a as Item)].join(); }
`, ['f'], { 'c2b.ts': `
let made = 0;
export const count = (): number => made;
export class Item {
  readonly id: number;
  static all: number[] = [];
  tags = new Map<string, number>();
  constructor(readonly name = 'x') { this.id = ++made; Item.all.push(this.id); }
  bump(k: string): number { const n = (this.tags.get(k) ?? 0) + 1; this.tags.set(k, n); return n; }
}
export default class Dflt extends Item {
  constructor() { super('dflt'); this.bump('init'); }
}
` });
});

// A snapshot of a collection is taken before the loop that changes the collection.
test('loops over spread copies of keys and values that change the collection', async t => {
  await compareStrings(t, `
class P {
  pending = new Map<string, number>();
  seen = new Set<number>([1, 2]);
  list = [5, 6];
  m2 = new Map<string, number[]>([['k', [1]]]);
  drop(k: string): void { this.pending.delete(k); this.pending.set('n' + k, 0); this.seen.add(this.seen.size + 1); this.list.push(9); for (const v of this.m2.values())
    v.push(3); }
  run(): string { let s = ''; for (const k of [...this.pending.keys()]) {
    this.drop(k);
    s += k;
  } for (const [k, v] of [...this.pending.entries()]) {
    this.drop(k);
    s += k + v;
  } for (const v of Array.from(this.seen)) {
    this.drop('q');
    s += v;
  } for (const v of Array.from(this.pending.values())) {
    this.drop('r');
    s += v;
  } for (const v of [...this.list]) {
    this.drop('t');
    s += v;
  } for (const l of [...this.m2.values()]) {
    s += l.length;
    this.drop('u');
    s += l.length;
  } return s; }
}
export function f(): string { const p = new P(); p.pending.set('a', 1).set('b', 2); const o = p.pending; return p.run() + p.pending.size + o.size; }
`, ['f']);
});

test('a loop over a spread copy of the keys calls a method deleting them', async t => {
  await compareStrings(t, `
class P {
  private readonly pending = new Map<string, () => number>();
  add(n: string, f: () => number): void { this.pending.set(n, f); }
  take(n: string): number { const d = this.pending.get(n); if (d) {
    const v = d();
    this.pending.delete(n);
    return v;
  } return -1; }
  all(): void { for (const n of [...this.pending.keys()])
    this.take(n); }
}
export function f(): string { const p = new P(); p.add('a', () => 3); const r = p.take('a'); p.add('b', () => 4); p.all(); return String(r) + p.take('b'); }
`, ['f']);
});

test('module constants made by Uint8Array.of, from and functions', async t => {
  await compareStrings(t, `
const APP14 = 0xee;
const HEAD = Uint8Array.of(0xff, APP14, 0x100);
const FROM = Uint8Array.from([1, 2, 3], x => x * 2);
const PART = FROM.slice(1);
function hex(text: string): Uint8Array { const out = new Uint8Array(text.length / 2); for (let i = 0; i < out.length; i++)
  out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16); return out; }
const MAGIC = hex('504b0304');
export function f(bytes: Uint8Array): number { let n = HEAD.length + MAGIC.length; for (let i = 0; i < MAGIC.length; i++)
  if (bytes[i] === MAGIC[i])
    n += 10; for (const b of PART)
  n += b; return n + HEAD[2]!; }
export function g(): string { return [f(new Uint8Array([0x50, 0x4b, 9])), HEAD.join('-'), FROM.join('-')].join(); }
`, ['g']);
});

test('Object.hasOwn takes a numeric key', async t => {
  await compareStrings(t, `
const P: Readonly<Record<number, string>> = { 437: 'ibm437', 65001: 'utf-8', 1.5: 'x' };
export function f(): string { const o: Record<string, number> = { a: 1, '7': 2 }; return [Object.hasOwn(P, 437), Object.hasOwn(P, 5), Object.hasOwn(P, 1.5), Object.hasOwn(o, 'a'), Object.hasOwn(o, 7), P[437]].join(); }
`, ['f']);
});
