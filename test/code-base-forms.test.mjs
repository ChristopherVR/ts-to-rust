// Forms met in a large code base, each a small program printing what it prints in Node.js.
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { script } from './support/script.mjs';

test('dynamic values are Map keys and Set elements by value or identity', t => { script(t, `
type Xml = { [key: string]: unknown };
const one: Xml = { id: 1 }, two: Xml = { id: 1 }, list: unknown[] = [1];
const any = new Set<unknown>([1, '1', NaN, 0, -0, NaN, null, undefined, true, one, two, one, list]);
console.log(any.size, any.has(NaN), any.has(-0), any.has('1'), any.has(one), any.has({ id: 1 }), any.has(list), any.has(one), any.size);
const gone = any.delete(one); console.log(gone, any.has(one), any.size);
const names = new Map<Xml, string>(); names.set(one, 'one'); names.set(two, 'two'); names.set(one, 'uno');
console.log(names.size, names.get(one), names.get(two), [...names].map(([k, v]) => String(k['id']) + v).join());
for (const [key, value] of names) key['name'] = value;
console.log(JSON.stringify([one, two]), [...names.keys()].length);
const counts = new Map<unknown, number>();
for (const v of ['a', 1, 'a', 1, null, { a: 1 }] as unknown[]) counts.set(v, (counts.get(v) ?? 0) + 1);
console.log([...counts.values()].join(), [...counts.keys()].map(k => typeof k).join());
class Node1 { kids = new Set<Xml>(); add(x: Xml): this { this.kids.add(x); return this; } }
const parsed = JSON.parse('[{"a":[1]},{"a":[2]}]') as Xml[]; const seen = new Set<Xml>(parsed.slice(0, 1));
console.log(parsed.map(p => seen.has(p)).join(), new Node1().add(one).add(one).add(two).kids.size);
function unique(values: unknown[]): unknown[] { return [...new Set(values)]; }
console.log(JSON.stringify(unique([1, 1, 'x', null, null, 'x', one, one])));
`); });

test('a set of objects with no fixed shape that may be missing', t => { script(t, `
type Xml = { [key: string]: unknown };
function count(nodes: Xml[], skip?: ReadonlySet<Xml>): number { let n = 0; for (const x of nodes) if (!skip?.has(x)) n++; return n; }
const a: Xml = { id: 1 }, b: Xml = { id: 1 }; const s = new Set<Xml>([a]); const m = new Map<Xml, string>([[b, 'bee']]);
console.log(count([a, b]), count([a, b], s), m.get(b), m.get(a), s.size, [...s].map(x => x['id']).join());
`); });

test('a class picked for a parameter, and function fields that never return', t => { script(t, `
class Budget { used = 0; constructor(readonly limit: number) {} refuse(): never { throw new RangeError('over ' + this.limit); } add(n: number): void { this.used += n; if (this.used > this.limit) this.refuse(); } }
function charge(n: number, memory?: Pick<Budget, 'used' | 'limit' | 'refuse'>): number { if (!memory) return n; if (memory.used + n > memory.limit) memory.refuse(); memory.used += n; return memory.used; }
interface Fail { stop: (why: string) => never; n: number }
function pick(f: Fail, n: number): string { if (n > f.n) return f.stop('big' + n); return 'ok' + n; }
const b = new Budget(5);
console.log(charge(3), charge(3, b), b.used);
try { charge(3, b); } catch (e) { console.log((e as Error).name, (e as Error).message, b.used); }
const f: Fail = { stop: why => { throw new Error(why); }, n: 2 };
try { console.log(pick(f, 1)); console.log(pick(f, 3)); } catch (e) { console.log((e as Error).message); }
`); });

test('objects with no fixed shape made in map, and an empty one beside another', t => { script(t, `
export interface XmlObject { [attr: \`@_\${string}\`]: string | undefined; '#text'?: string; [tag: string]: any; }
const LEVELS = ['one', 'two'];
const isXmlObject = (v: unknown): v is XmlObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const ensureArray = (v: unknown): XmlObject[] => v === undefined ? [] : (Array.isArray(v) ? v : [v]) as XmlObject[];
function xml(body: boolean): XmlObject | XmlObject[] { if (body) return LEVELS.map((text, level) => ({ 'a:pPr': { '@_lvl': String(level) }, 'a:t': text })); return { 'a:end': { '@_lang': 'en' } }; }
function append(effect: XmlObject, addition: XmlObject): void {
	const sub = isXmlObject(effect['p:subTnLst']) ? (effect['p:subTnLst'] as XmlObject) : {};
	for (const [key, value] of Object.entries(addition)) {
		const nodes = [...ensureArray(sub[key]), ...ensureArray(value)];
		sub[key] = nodes.length === 1 ? nodes[0] : nodes;
	}
	effect['p:subTnLst'] = sub;
}
const e: XmlObject = {}; append(e, { a: { n: 1 } }); append(e, { a: { n: 2 }, b: { '#text': 'x' } });
const cols: XmlObject[] = LEVELS.map((w, i) => ({ '@_w': w, 'a:ext': { '@_v': ['p', ''][i] || 'q' + i } }));
console.log(JSON.stringify([xml(true), xml(false), e, cols]));
function parseBoolean(value: unknown): boolean | undefined {
	if (value === '1' || value === 'true' || value === true) return true;
	return undefined;
}
console.log(parseBoolean(e['x']), parseBoolean('1'));
`); });

test('comparisons of a value with one of another type', t => { script(t, `
function b(value: unknown): boolean | undefined { if (value === '1' || value === true || value === 1) return true; if (value !== null && value !== undefined) return false; return undefined; }
console.log(b('1'), b('x'), b(''), String(b(undefined)));
function c(value: unknown): string { return value === true ? 'yes' : value === 'a' ? 'A' : typeof value; }
console.log(c(3), c(true));
`); });

test('a parameter whose default function a call makes', t => { script(t, `
let made = 0;
function ids(seed = 1): (index: number) => string { made++; return index => 'c' + (seed + index); }
function build(rows: number, next: (index: number) => string = ids()): string { let out = ''; for (let i = 0; i < rows; i++) out += next(i); return out; }
console.log(build(2), build(2, i => 'x' + i), build(1, ids(5)), made);
`); });

test('callbacks that take less of an element, or an optional index', t => { script(t, `
interface Up { name: string; size: number }
interface Full extends Up { type: string; tags?: string[] }
function label(file: Up, index?: number): string { return file.name + (index ?? '-'); }
function big(file: Up): boolean { return file.size > 2; }
function grow(file: Up): void { file.size += 10; }
const order = (a: Up, b: Up): number => b.size - a.size;
const list: Full[] = [{ name: 'a', size: 1, type: 't' }, { name: 'b', size: 3, type: 'u', tags: ['x'] }];
console.log(list.map(label).join(), list.filter(big).map(f => f.type).join(), list.some(big), list.find(big)?.tags?.join(), [...list].sort(order).map(f => f.name).join());
function half(n: number, by = 2): number { return n / by; }
console.log([10, 20, 30].map(half).join());
`); });

test('a set used as what add returns, and an empty array for a missing one', t => { script(t, `
class Sheet { constructor(readonly name: string) {} }
interface View { move(n: number): void; id: number }
const views = new WeakMap<Sheet, Set<View>>();
function addView(sheet: Sheet, view: View): () => void {
  const known = views.get(sheet) ?? new Set();
  views.set(sheet, known.add(view));
  return () => known.delete(view);
}
const viewsOf = (sheet: Sheet): Iterable<View> => views.get(sheet) ?? [];
const s = new Sheet('a'); let moved = 0; const end = addView(s, { id: 1, move: n => { moved += n; } }); addView(s, { id: 2, move: n => { moved += n * 10; } });
for (const v of viewsOf(s)) v.move(1); end(); for (const v of viewsOf(s)) v.move(1); console.log(moved, [...viewsOf(new Sheet('b'))].length);
`); });

test('calls made only for what their callback does', t => { script(t, `
interface Doc { title: string; tags: string[]; at?: { x: number } }
const doc: Doc = { title: 'a', tags: ['p', 'q'], at: { x: 2 } };
const seen: string[] = [];
JSON.stringify(doc, (key, value: unknown) => { seen.push(key + ':' + typeof value); return value; });
console.log(seen.join(), JSON.stringify(doc, (key, value: unknown) => typeof value === 'number' ? value * 2 : value));
['b', 'a'].map(x => { seen.push(x); return x; });
console.log(seen.length);
`); });

test('pairs holding an array, a Map or a missing value are taken apart', t => {
  script(t, `
const LINES: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [['l', ['b', 'e']], ['r', ['f']]];
function a(): string { let s = ''; for (const [key, fields] of LINES) s += key + fields.length; return s; }
function b(list: [string, string[]][]): string { let s = ''; for (const [key, fields] of list) s += key + fields.join('-'); return s; }
function c(list: [string, string[]][]): string { let s = ''; for (const [key, fields] of list) { if (fields.length) s += key; } const [k, f] = list[0]!; return s + k + f.length; }
console.log(a(), b([['x', ['1', '2']]]), c([['y', ['3']]]));
`);
  script(t, `
type Row = [string, string[]];
function f(rows: Row[]): string[] { const keep: string[][] = []; let s = ''; for (const [k, list] of rows) { s += k; keep.push(list); } keep[0]!.push('new'); return [s, keep.map(x => x.join('+')).join(), rows[0]![1].join()]; }
console.log(f([['a', ['1', '2']], ['b', []]]).join(' | '));
function g(pair: [string, number[]]): number { const [name, nums] = pair; nums.push(name.length); return pair[1].length; }
console.log(g(['abc', [1, 2]]));
`);
  script(t, `
const table: [string, Map<string, number>][] = [['m', new Map([['x', 1]])]];
for (const [n, m] of table) { m.set(n, 5); } console.log([...table[0]![1]].join(';'));
`);
  script(t, `
const rows: [string, number[]?][] = [['a', [1]], ['b']]; for (const [k, n] of rows) console.log(k, n?.length ?? 'none');
`);
});

test('loops over one of two arrays, which the body may change', t => {
  script(t, `
interface Move { readonly n: { v: number }; readonly before: number }
function move(list: readonly Move[], back: boolean): string { const out: number[] = []; for (const m of back ? [...list].reverse() : list) out.push(m.n.v); return out.join(); }
const ms: Move[] = [{ n: { v: 1 }, before: 2 }, { n: { v: 2 }, before: 3 }]; console.log(move(ms, true), move(ms, false));
`);
  script(t, `
function f(back: boolean): string { const a = [1, 2], b = [3]; let s = ''; for (const m of back ? a : b) { s += m; if (a.length < 5) a.push(m + 10); } return s; }
console.log(f(true), f(false));
`);
  script(t, `
function f(back: boolean): string { const a = [1, 2]; let s = ''; for (const m of back ? a : [7]) { s += m; if (a.length < 5) a.push(m + 10); } return s + a.length; }
console.log(f(true), f(false));
`);
  script(t, `
interface R { n: number }
function f(list: R[] | undefined, back: boolean): string { let s = ''; for (const m of back ? list ?? [] : [{ n: 9 }]) s += m.n; for (const m of list ?? []) s += m.n; return s; }
console.log(f(undefined, true), f([{ n: 1 }], true), f([{ n: 1 }], false));
`);
});

test('properties chosen by a key and tested for being there', t => {
  script(t, `
interface Style { a?: string; b?: number; c?: boolean; d?: string[]; e?: { x: number }[]; f?: { k: string } }
const FIELDS: ReadonlyArray<keyof Style> = ['a', 'd'];
const LINES: ReadonlyArray<readonly [string, ReadonlyArray<keyof Style>]> = [['l', ['b', 'e']], ['r', ['f']]];
const hasAny = (style: Style | undefined, keys: ReadonlyArray<keyof Style>) => keys.some(key => style?.[key] !== undefined);
function run(style: Style | undefined): string { const out: string[] = []; if (hasAny(style, FIELDS)) out.push('F'); for (const [key, fields] of LINES) if (!hasAny(style, fields)) out.push(key); return out.join(); }
console.log(run(undefined), run({ a: '' }), run({ d: [], b: 0 }), run({ e: [], f: { k: 'x' } }));
`);
  script(t, `
interface Style { a: string; d: string[]; n?: number; o?: { k: number } }
function show(s: Style, key: keyof Style): string { const v = s[key]; return v === undefined ? 'none' : Array.isArray(v) ? 'arr' + v.length : typeof v === 'object' ? 'obj' + v.k : String(v); }
function any(s: Style | undefined, keys: readonly (keyof Style)[]): string { return keys.filter(k => s?.[k] != null).join(); }
const st: Style = { a: 'x', d: ['p', 'q'], o: { k: 4 } };
console.log(show(st, 'a'), show(st, 'd'), show(st, 'n'), show(st, 'o'), any(st, ['a', 'n', 'o', 'd']), any(undefined, ['a']));
`);
  script(t, `
interface Style { a?: string; d?: string[]; o?: { k: number } }
function show(s: Style | undefined, key: keyof Style): string { const v = s?.[key]; return v === undefined ? 'none' : Array.isArray(v) ? 'arr' + v.length : typeof v === 'object' ? 'obj' + v.k : String(v); }
const st: Style = { a: 'x', d: ['p', 'q'] }; console.log(show(st, 'a'), show(st, 'd'), show(st, 'o'), show(undefined, 'o'));
`);
  script(t, `
interface Style { a?: string; d?: string[] }
const st: Style = { a: 'x', d: ['p'] }; const key: keyof Style = (['d', 'a'] as const)[st.d!.length - 1]!;
const v = st[key]; if (Array.isArray(v)) v.push('more'); console.log(st.d!.join(), JSON.stringify(v));
const w: string | string[] | undefined = st.d; st.d!.push('z'); console.log(JSON.stringify(w));
`);
});

test('the undo of a pane, moved back and forth', t => {
  script(t, `
interface Pane { rows: number; cols: number; start?: { row: number }; label?: string | null }
interface Win { view: { freeze?: Pane } }
interface Move { readonly window: Win; readonly before: Pane | undefined; readonly after: Pane | undefined }
function panesOf(list: Win[]): Map<Win, Pane | undefined> { const panes = new Map<Win, Pane | undefined>(); for (const w of list) panes.set(w, w.view.freeze); return panes; }
const moves = (panes: ReadonlyMap<Win, Pane | undefined>): Move[] => [...panes].flatMap(([window, before]) => { const after = window.view.freeze; return after === before ? [] : [{ window, before, after }]; });
function move(list: readonly Move[], to: 'before' | 'after'): void {
  const from = to === 'before' ? 'after' : 'before';
  for (const m of to === 'before' ? [...list].reverse() : list) { const { view } = m.window; if (JSON.stringify(view.freeze) !== JSON.stringify(m[from])) continue; if (m[to]) view.freeze = m[to]; else delete view.freeze; }
}
const ws: Win[] = [{ view: { freeze: { rows: 1, cols: 0 } } }, { view: {} }];
const before = panesOf(ws); ws[0]!.view.freeze = { rows: 2, cols: 1, start: { row: 3 } }; ws[1]!.view.freeze = { rows: 5, cols: 5 };
const ms = moves(before); console.log(ms.length, JSON.stringify(ws)); move(ms, 'before'); console.log(JSON.stringify(ws)); move(ms, 'after'); console.log(JSON.stringify(ws));
`);
});

test('objects of a generic class known by instanceof', t => {
  script(t, `
class Base { id = 1; }
class Box<T> extends Base { constructor(readonly v: T) { super(); } twice(): T[] { return [this.v, this.v]; } }
const mk = (n: number): Base => n === 1 ? new Box<string>('s') : new Base();
for (let i = 0; i < 2; i++) { const b = mk(i); if (b instanceof Box) console.log(b.twice().length, b.v); else console.log('base'); }
`);
  script(t, `
class Base { id = 1; }
class Box<T> extends Base { constructor(readonly v: T) { super(); } twice(): T[] { return [this.v, this.v]; } }
const mk = (n: number): Base => n === 1 ? new Box<string>('s') : n === 2 ? new Box<number>(7) : new Base();
for (let i = 0; i < 3; i++) { const b = mk(i); if (b instanceof Box) console.log(b.twice().length, b.v, b.id); else console.log('base', b.id); }
`);
  script(t, `
class Def<K, V> extends Map<K, V> { constructor(readonly d: V) { super(); } override get(k: K): V { const v = super.get(k); if (v === undefined) { this.set(k, this.d); return this.d; } return v; } twice(k: K): V[] { return [this.get(k), this.get(k)]; } }
class Def2 extends Def<string, number> { override get(k: string): number { return super.get(k) + 100; } }
interface A { m: Map<string, number>; id: number }
const mk = (n: number): A => ({ id: n, m: n === 2 ? new Def<string, number>(42) : n === 3 ? new Def2(1) : new Map() });
for (let i = 1; i < 4; i++) { const a = mk(i); a.m.set('k', 2); if (a.m instanceof Def) console.log(a.m.twice('w').join('/'), a.m.get('v')); console.log(a.m.size); }
`);
});

test('what set and add return is the collection', t => { script(t, `
function f(): string { const m = new Map<string, number>([["a", 1]]); const r = m.set("b", 2); r.set('c', 3); m.delete('a'); return r.size + [...m.keys()].join() + [...r.keys()].join() + (r === m); }
console.log(f()); function g(): number { const s = new Set<number>(); const t = s.add(1).add(2); s.add(3); return t.size; } console.log(g());
`); });

test('a set made for no type holds any value', t => { script(t, `
function make<T>(): Set<T> { return new Set(); }
const made = make(); made.add(1); made.add('1'); made.add(1); console.log(made.size);`); });

test('what would give a copy is refused', t => rejects(t, [
  ['a callback that changes an element of a wider type', `interface Up { size: number }
interface Full extends Up { type: string }
function grow(file: Up): void { file.size += 10; }
export function run(list: Full[]): number { list.forEach(grow); return list[0]!.size; }`, /callback parameter type does not match the collection/u],
  ['a replacer reading the arrays of a shared object', `interface Box { text: string; kids?: Box[]; n: number }
export function texts(box: Box | undefined, other?: Box): string { const parts: string[] = []; JSON.stringify([box, other], (key, value: unknown) => { if (key === 'text' && typeof value === 'string') parts.push(value); return value; }); return parts.join(); }
`,
    /JSON\.stringify with a replacer function cannot read/u],
]));
