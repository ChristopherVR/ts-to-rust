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
