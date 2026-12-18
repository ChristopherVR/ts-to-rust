// Module-level collections changed through a parameter, a loop or pattern binding, or a namespace
// value that may be one of several modules: the change reaches every other name, as in Node.js.
import test from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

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

test('module collections that still fail at conversion', t => rejects(t, [
  ['a tuple parameter', `const pair: [number, number] = [1, 2]; function g(x: [number, number]): void { x[0] = 5; }
export function f(): string { g(pair); return pair.join(); }
`, /tuple elements cannot change/u],
  ['an initializer that changes module data', `const names: string[] = [];
function reg(to: string[], n: string): number { to.push(n); return to.length; }
const ids = [reg(names, 'a'), reg(names, 'b')];
export function f(): string { return names.join() + ids.join(); }
`, /a module initializer that changes a collection of module data is unsupported/u],
  ['a scalar field of a record in module data', `const recs = [{ n: 1 }];
export function f(): string { recs[0]!.n = 2; return String(recs[0]!.n); }
`, /holds an object whose fields change/u],
]));
