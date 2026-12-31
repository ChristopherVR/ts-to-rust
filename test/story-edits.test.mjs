// Edits of a document that keep every object they do not change: records and collections compared by identity after functions, spreads and optional maps, and keyed counters.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('records holding members of a union compare by identity', t => compareStrings(t, `
interface Para { type: 'p'; t: string; borders?: { top: number } }
interface Tab { type: 't'; rows: Block[][]; borders?: { inside: string } }
type Block = Para | Tab;
interface Content { blocks: Block[]; note?: string }
interface Slots { default?: Content; first?: Content; even?: Content }
interface Doc { blocks: Block[]; sections?: { n: number; headers?: Slots; footers?: Slots }[] }
const SLOTS = ['default', 'first', 'even'] as const;
type Fn = (blocks: readonly Block[]) => Block[];
function apply(model: Doc, fn: Fn, body?: (b: Block[]) => Block[]): Doc {
  const content = (item: Content | undefined) => { if (!item) return item; const blocks = fn(item.blocks); return blocks === item.blocks ? item : { ...item, blocks }; };
  const slots = (item: Slots | undefined) => {
    if (!item) return item;
    let changed = false; const next: Slots = { ...item };
    for (const slot of SLOTS) { const r = content(item[slot]); if (r === item[slot]) continue; changed = true; next[slot] = r!; }
    return changed ? next : item;
  };
  let changed = false;
  const sections = model.sections?.map(section => {
    const headers = slots(section.headers); const footers = slots(section.footers);
    if (headers === section.headers && footers === section.footers) return section;
    changed = true;
    return { ...section, ...(headers ? { headers } : {}), ...(footers ? { footers } : {}) };
  });
  const blocks = body ? body(model.blocks) : model.blocks;
  if (!changed && blocks === model.blocks) return model;
  return { ...model, blocks, ...(sections ? { sections } : {}) };
}
const p = (t: string): Block => ({ type: 'p', t });
const has = (b: readonly Block[], t: string): boolean => b.some(x => x.type === 'p' && x.t === t);
export function main(): string {
  const m: Doc = { blocks: [p('b')], sections: [{ n: 1, headers: { even: { blocks: [p('e')] }, default: { note: 'n', blocks: [p('d'), p('x')] } } }, { n: 2 }, { footers: { first: { blocks: [{ type: 't', rows: [[p('f')]] }] } }, n: 3 }] };
  const keep = (b: readonly Block[]) => b as Block[];
  const same = apply(m, keep), some = apply(m, b => has(b, 'x') ? [...b, p('y')] : keep(b)), body = apply(m, keep, b => [...b]), all = apply(m, b => b.map(x => ({ ...x })));
  return [same === m, some === m, some.sections![1] === m.sections![1], some.sections![2] === m.sections![2], some.sections![0]!.headers!.even === m.sections![0]!.headers!.even, some.sections![0]!.headers!.default === m.sections![0]!.headers!.default, body === m, body.sections![0] === m.sections![0], all.sections![1] === m.sections![1]].join() + [m, some, body, all].map(x => '\\n' + JSON.stringify(x)).join('') + JSON.stringify(apply({ blocks: [] }, b => [...b]));
}
`, ['main']));

test('the same, whose lists change afterwards', t => compareStrings(t, `
interface Para { type: 'p'; t: string; borders?: { top: number } }
interface Tab { type: 't'; rows: Block[][]; borders?: { inside: string } }
type Block = Para | Tab;
interface Content { blocks: Block[]; note?: string }
interface Slots { default?: Content; first?: Content; even?: Content }
interface Doc { blocks: Block[]; sections?: { n: number; headers?: Slots; footers?: Slots }[] }
const SLOTS = ['default', 'first', 'even'] as const;
type Fn = (blocks: readonly Block[]) => Block[];
function apply(model: Doc, fn: Fn, body?: (b: Block[]) => Block[]): Doc {
  const content = (item: Content | undefined) => { if (!item) return item; const blocks = fn(item.blocks); return blocks === item.blocks ? item : { ...item, blocks }; };
  const slots = (item: Slots | undefined) => {
    if (!item) return item;
    let changed = false; const next: Slots = { ...item };
    for (const slot of SLOTS) { const r = content(item[slot]); if (r === item[slot]) continue; changed = true; next[slot] = r!; }
    return changed ? next : item;
  };
  let changed = false;
  const sections = model.sections?.map(section => {
    const headers = slots(section.headers); const footers = slots(section.footers);
    if (headers === section.headers && footers === section.footers) return section;
    changed = true;
    return { ...section, ...(headers ? { headers } : {}), ...(footers ? { footers } : {}) };
  });
  const blocks = body ? body(model.blocks) : model.blocks;
  if (!changed && blocks === model.blocks) return model;
  return { ...model, blocks, ...(sections ? { sections } : {}) };
}
const p = (t: string): Block => ({ type: 'p', t });
const has = (b: readonly Block[], t: string): boolean => b.some(x => x.type === 'p' && x.t === t);
export function main(): string {
  const m: Doc = { blocks: [p('b')], sections: [{ n: 1, headers: { even: { blocks: [p('e')] }, default: { note: 'n', blocks: [p('d'), p('x')] } } }, { n: 2 }, { footers: { first: { blocks: [{ type: 't', rows: [[p('f')]] }] } }, n: 3 }] };
  const keep = (b: readonly Block[]) => b as Block[];
  const same = apply(m, keep), some = apply(m, b => has(b, 'x') ? [...b, p('y')] : keep(b)), body = apply(m, keep, b => [...b]), all = apply(m, b => b.map(x => ({ ...x })));
  some.sections!.push({ n: 9 }); body.sections![0]!.n = 7;
  return [same === m, some === m, some.sections![1] === m.sections![1], some.sections![2] === m.sections![2], some.sections![0]!.headers!.even === m.sections![0]!.headers!.even, some.sections![0]!.headers!.default === m.sections![0]!.headers!.default, body === m, body.sections![0] === m.sections![0], all.sections![1] === m.sections![1]].join() + [m, some, body, all].map(x => '\\n' + JSON.stringify(x)).join('') + JSON.stringify(apply({ blocks: [] }, b => [...b]));
}
`, ['main']));

test('an optional map of a shared array is the shared array', t => compareStrings(t, `
interface Doc { t: string; sections?: { n: number }[] }
function apply(model: Doc, k: number): Doc {
  const sections = model.sections?.map(section => { if (section.n === 1) return section; return { ...section, n: section.n + k }; });
  return { ...model, ...(sections ? { sections } : {}) };
}
export function main(): string {
  const m: Doc = { t: 'x', sections: [{ n: 1 }, { n: 2 }] };
  const some = apply(m, 1); const s = some.sections!; s.push({ n: 9 }); m.sections!.push({ n: 4 });
  return JSON.stringify([m, some, apply({ t: 'y' }, 1)]);
}
`, ['main']));

test('optional new arrays that another value holds', t => compareStrings(t, `
interface Doc { t: string; sections?: { n: number }[]; ids?: Set<string>; by?: Map<string, number[]> }
export function main(): string {
  const m: Doc = { t: 'x', sections: [{ n: 1 }, { n: 2 }], by: new Map([['a', [1]]]) }, none: Doc = { t: 'y' };
  const out: string[] = [];
  for (const d of [m, none]) {
    const list = d.sections?.filter(s => s.n > 1); const held: { list?: { n: number }[]; nums?: number[] } = {};
    if (list) { held.list = list; list.push({ n: 5 }); }
    let nums = d.by?.get('a')?.map(x => x + 1); if (nums) held.nums = nums; nums?.push(8); nums = nums ?? [0]; nums.push(9);
    const same = d.by?.get('a'); same?.push(3);
    const slice = list?.slice(); slice?.pop();
    out.push(JSON.stringify(held) + JSON.stringify(list ?? null) + JSON.stringify(nums ?? null) + JSON.stringify(slice ?? null), String(held.list === list), String(slice === list));
  }
  d2(m); return out.join('\\n') + JSON.stringify(m);
}
function d2(d: Doc): void { const copy = d.sections?.slice(); d.sections = copy ?? []; copy?.push({ n: 7 }); d.sections![0]!.n = 10; }
`, ['main']));

test('a counter updated by a key of known names is used as a value', t => compareStrings(t, `
type Kind = 'foot' | 'end';
const OTHER = { foot: 'end', end: 'foot' } as const satisfies Record<Kind, Kind>;
const KEY = { foot: 'foots', end: 'ends' } as const;
interface Note { id: string; from?: { kind: Kind; id: string } }
interface Plan { foots: Note[]; ends: Note[]; moved: Map<string, { kind: Kind; id: string }>; skipped: { kind: Kind; id: string }[] }
export function plan(parts: { foots?: Note[]; ends?: Note[] }, newId?: () => string): Plan {
  const plan: Plan = { foots: [], ends: [], moved: new Map(), skipped: [] };
  const next = { foot: 3, end: 5 };
  const incoming: Record<Kind, Note[]> = { foot: [], end: [] };
  for (const from of ['foot', 'end'] as const) {
    for (const note of parts[KEY[from]] ?? []) {
      if (note.id === 'k') { plan[KEY[from]].push(note); plan.skipped.push({ kind: from, id: note.id }); continue; }
      const to = OTHER[from];
      const id = newId?.() ?? String(++next[to]);
      plan.moved.set(\`\${from}:\${note.id}\`, { kind: to, id });
      incoming[to].push({ ...note, id, from: { kind: from, id: note.id } });
    }
  }
  next.foot--; const k: Kind = parts.ends ? 'foot' : 'end'; const old = next[k]++; next[k] += 10; --next[k];
  for (const kind of ['foot', 'end'] as const) plan[KEY[kind]].push(...incoming[kind]);
  return { ...plan, skipped: [...plan.skipped, { kind: 'foot', id: String(old) + JSON.stringify(next) }] };
}
export function main(): string {
  const a = { foots: [{ id: '1' }, { id: 'k' }], ends: [{ id: '2' }] }; let n = 0;
  const p = plan(a), q = plan({ foots: a.foots }, () => 'n' + ++n);
  return JSON.stringify([p, q]) + [...p.moved].map(([k, v]) => k + v.kind + v.id).join() + (p.foots[0] === a.foots[1]);
}
`, ['main']));

test('new Set and new Map of a collection that may be missing', t => compareStrings(t, `
interface O { a?: string[]; m?: Map<string, number>; s?: Set<string>; n: string[] | null }
const make = (o: O): string => { const x = new Set(o.a), y = new Map(o.m), z = new Set(o.s), w = new Set(o.n); x.add('q'); z.add('z'); y.set('k', 1); return [...x, ...z, ...w].join() + [...y].join(); };
export function main(): string { return make({ n: null }) + make({ a: ['1', '1'], n: ['5'], m: new Map([['z', 2]]), s: new Set(['g']) }); }
`, ['main']));

test('an optional iterable', t => compareStrings(t, `
type Kind = 'foot' | 'end';
interface Note { id: string }
function maxId(notes: readonly Note[] | undefined, reserved: Iterable<string> = []): number {
  const ids = [...(notes ?? []).map((note) => note.id), ...reserved].map(Number);
  return Math.max(1, ...ids.filter(Number.isFinite));
}
export function plan(notes: Note[], reservedIds: Partial<Record<Kind, Iterable<string>>> = {}): string {
  const saved = { foot: new Set(reservedIds.foot), end: new Set(reservedIds.end) };
  const next = { foot: maxId(notes, saved.foot), end: maxId(undefined, saved.end) };
  return JSON.stringify(next) + saved.foot.has('9') + saved.end.size;
}
export function main(): string { return plan([{ id: '4' }, { id: 'x' }]) + plan([{ id: '4' }], { foot: ['9', '9'], end: new Set(['2', '3']) }) + maxId([{ id: '7' }]); }
`, ['main']));

test('structuredClone of properties that hold nothing', t => compareStrings(t, `
type Item = { id: string } & ({ shape: { w: number; kids?: Item[] }; pic?: never } | { pic: { src: string }; shape?: never });
interface Cell { items: Item[]; gone?: undefined; tag?: 'a' | undefined }
export function main(): string {
  const c: Cell = { items: [{ id: 'a', shape: { w: 1, kids: [{ id: 'k', pic: { src: 's' } }] } }], gone: undefined, tag: undefined };
  const d = structuredClone(c); const i = d.items[0]!; if (i.shape) i.shape.w = 9; i.id += '!';
  return JSON.stringify(c) + JSON.stringify(d) + Object.keys(d).join() + ('gone' in d) + Object.keys(i).join();
}
`, ['main']));

test('a document compared by identity and given as a Pick of itself', t => compareStrings(t, `
interface Style { name: string; based?: string }
interface Doc { blocks: string[]; notes?: { id: string }[]; styles?: { items: Style[] }; chars?: { items: Style[] } }
type Cat = Pick<Doc, 'styles' | 'chars'>;
function has(name: string, c: Cat): boolean { return [...(c.styles?.items ?? []), ...(c.chars?.items ?? [])].some(s => s.name === name); }
function conv(m: Doc, name: string): { model: Doc; ok: boolean } { return { model: { ...m, blocks: m.blocks.map(b => has(b, m) ? b + name : b) }, ok: has(name, m) }; }
export function main(): string {
  const m: Doc = { blocks: ['a', 'b'], notes: [{ id: '1' }] };
  const s: Doc = { blocks: ['a', 'b'], styles: { items: [{ name: 'a' }] } };
  const out: string[] = [];
  for (const d of [m, s]) { const { model, ok } = conv(d, 'x'); out.push(JSON.stringify(model) + ok + (model === d) + (conv(m, "y").model === m), String(has('a', d))); }
  return out.join() + has('b', m);
}
`, ['main']));

test('objects given as Omit, Partial and Pick of their type stay themselves', t => compareStrings(t, `
interface Doc { id: string; blocks: string[]; notes?: { id: string }[]; tag?: string }
type Part = Omit<Doc, 'notes'>; type Half = Partial<Doc>;
const named = (p: Part): Part => p; const keys = (h: Half): string => Object.keys(h).join('+');
function change(p: Pick<Doc, 'blocks' | 'tag'>): void { p.blocks.push('x'); p.tag = 'set'; }
export function main(): string {
  const d: Doc = { blocks: ['a'], id: '1', notes: [{ id: 'n' }] }, e: Doc = { id: '2', blocks: [] };
  const list = [d, e]; const back = named(d); change(d); change(e);
  return JSON.stringify(list) + (back === d) + (list[1] === e) + keys(d) + keys(e) + back.tag + JSON.stringify(back);
}
`, ['main']));
