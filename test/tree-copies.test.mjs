// Functions that copy plain data with everything in it (src/tree-copies.mjs), and what
// `structuredClone` copies inside objects: dates, dynamic values and what is held twice.
import { test } from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

const CLONE = `export function clonePlain<T>(value: T): T {
	if (typeof value !== 'object' || value === null) return value;
	if (Array.isArray(value)) {
		const copy = new Array(value.length);
		for (let index = 0; index < value.length; index++) copy[index] = clonePlain(value[index]);
		return copy as T;
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return structuredClone(value);
	const copy: Record<string, unknown> = prototype === null ? Object.create(null) : {};
	for (const key of Object.keys(value))
		copy[key] = clonePlain((value as Record<string, unknown>)[key]);
	return copy as T;
}
`;

test('a deep copy of a document model shares nothing, not even with itself', async t => {
  await matchesNode(t, `
import { clonePlain } from './deep-clone';
interface Run { text: string; bold?: boolean; link: { url: string } | null }
interface Para { kind: 'p'; runs: Run[]; at?: Date; marks: Record<string, number[]> }
interface Table { kind: 't'; rows: Block[][]; pair: [number, string]; seen: Set<string>; parent?: Block | undefined }
type Block = Para | Table;
function para(b: Block | undefined): Para { if (b?.kind !== 'p') throw new Error('kind'); return b; }
export function run(): string {
  const link = { url: 'u' }; const shared: Run = { text: 'x', link };
  const p: Para = { kind: 'p', runs: [shared, shared, { text: 'y', bold: true, link: null }], at: new Date(5), marks: { a: [1], b: [] } };
  const t: Table = { kind: 't', rows: [[p, p], []], pair: [1, 'q'], seen: new Set(['s']), parent: undefined };
  const c = clonePlain(t); const q = para(c.rows[0]![0]); const q2 = para(c.rows[0]![1]);
  q.runs[0]!.text = 'changed'; q.runs[1]!.link!.url = 'v'; q.marks['a']!.push(2); c.pair[0] = 7; c.seen.add('z'); q.at!.setTime(9);
  const twice = structuredClone(t); para(twice.rows[0]![0]).runs[0]!.text = 'both';
  return [JSON.stringify(t), JSON.stringify(c), JSON.stringify(twice), q === q2, q2.runs[0]!.text, q.runs[0] === q.runs[1], t.seen.size, c.seen.size, p.at!.getTime(), 'parent' in c, clonePlain('s'), clonePlain([1, [2, 3]]).length].join('\\n');
}
`, undefined, { 'deep-clone.ts': CLONE });
});

test('a deep copy of recursive records, a date and a tuple', async t => {
  await matchesNode(t, `
import { clonePlain } from './deep-clone';
interface Node1 { name: string; kids: Node1[]; at?: Date; tags: Record<string, number>; pair: [number, string] | null }
export function run(): string {
  const n: Node1 = { name: 'r', kids: [{ name: 'k', kids: [], tags: {}, pair: [1, 'x'] }], at: new Date(5), tags: { a: 1 }, pair: null };
  const c = clonePlain(n); c.kids[0]!.name = 'changed'; c.tags['b'] = 2; c.kids[0]!.pair![0] = 9;
  return JSON.stringify(n) + JSON.stringify(c) + (c.at !== n.at) + (c.at instanceof Date) + clonePlain('s') + clonePlain([1, [2, 3]]).length;
}
`, undefined, { 'deep-clone.ts': CLONE });
});

test('a deep copy takes branded numbers, unknown values and Maps of objects', async t => {
  await matchesNode(t, `
import { clonePlain } from './deep-clone';
declare const unit: unique symbol; type Twips = number & { readonly [unit]: 'twips' };
interface Font { name: string; link: { n: number } }
interface M { width: Twips; props: Record<string, unknown>; fonts?: ReadonlyMap<string, Font>; list: unknown[]; any: unknown }
export function run(): string {
  const link = { n: 1 }; const f: Font = { name: 'a', link }; const inner: Record<string, unknown> = { deep: [1, { x: null }], text: 't', none: undefined };
  const m: M = { width: 12 as Twips, props: { b: true, inner, again: inner }, fonts: new Map([['p', f], ['q', f]]), list: [inner, 2, 'x'], any: inner };
  const c = clonePlain(m); const s = structuredClone(m);
  const cp = c.fonts!.get('p')!, cq = c.fonts!.get('q')!; cp.link.n = 5;
  (c.props['inner'] as Record<string, unknown>)['text'] = 'changed'; (s.props['inner'] as Record<string, unknown>)['text'] = 'both';
  return [JSON.stringify(m.props), JSON.stringify(c.props), JSON.stringify(s.props), String(JSON.stringify(m.any)), String(JSON.stringify(c.any)), String(JSON.stringify(s.any)), c.width, cp === cq, cp.link === cq.link, cq.link.n, link.n, c.list.length, JSON.stringify(c.list), Object.keys(c.props['inner'] as object).join()].join('\\n');
}
`, undefined, { 'deep-clone.ts': CLONE });
});

test('a deep copy written with map and Object.entries', async t => {
  await matchesNode(t, `
function tree<T>(v: T): T { if (v === null || typeof v !== 'object') return v; if (Array.isArray(v)) return v.map(x => tree(x)) as T; const o: Record<string, unknown> = {}; for (const [k, x] of Object.entries(v)) o[k] = tree(x); return o as T; }
interface N { name: string; kids: N[]; up?: N }
export function run(): string { const leaf: N = { name: 'l', kids: [] }; const n: N = { name: 'r', kids: [leaf, leaf] }; const c = tree(n); c.kids[0]!.name = 'z'; return JSON.stringify([n, c]) + (c.kids[0] === c.kids[1]); }
`, undefined);
});

test('a deep copy written with loops', async t => {
  await matchesNode(t, `
function clone<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) { const copy = new Array(value.length); for (let i = 0; i < value.length; i++) copy[i] = clone(value[i]); return copy as T; }
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) copy[key] = clone((value as Record<string, unknown>)[key]);
  return copy as T;
}
interface N { name: string; kids: N[] }
export function run(): string { const n: N = { name: 'r', kids: [{ name: 'k', kids: [] }] }; const c = clone(n); c.kids[0]!.name = 'z'; return JSON.stringify([n, c]); }
`, undefined);
});

test('structuredClone copies the dates inside an object once each', async t => {
  await matchesNode(t, `
interface Log { at: Date; again: Date; maybe?: Date | null; all: Date[]; by: Map<string, Date>; n: number }
export function run(): string {
  const d = new Date(5); const log: Log = { at: d, again: d, maybe: null, all: [d, new Date(7)], by: new Map([['k', d]]), n: 1 };
  const c = structuredClone(log); c.at.setTime(50);
  const list = structuredClone([d, d]); list[0]!.setTime(8);
  return [log.at.getTime(), c.at.getTime(), c.again.getTime(), c.all.map(x => x.getTime()).join(), c.by.get('k')!.getTime(), c.at === c.again, c.at === log.at, String(c.maybe), list.map(x => x.getTime()).join(), d.getTime(), new Date(NaN).getTime(), structuredClone({ x: new Date(NaN) }).x.getTime()].join('|');
}
`, undefined);
});

test('a deep copy that makes an empty object of a date is refused', async t => {
  await rejects(t, [['date', `function tree<T>(v: T): T { if (v === null || typeof v !== 'object') return v; if (Array.isArray(v)) return v.map(x => tree(x)) as T; const o: Record<string, unknown> = {}; for (const [k, x] of Object.entries(v)) o[k] = tree(x); return o as T; }
export function run(): string { return JSON.stringify(tree({ at: new Date(5), n: 1 })); }
`, /cannot infer a supported type|unsupported/u]]);
});
