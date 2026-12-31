// Object.values and entries of an object of an interface, whose values TypeScript types any.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('the values of optional properties, shared with the object and in the order they were made', t => compareStrings(t, `
interface Content { blocks: string[] }
interface Slots { default?: Content; first?: Content; even?: Content }
interface Doc { blocks: string[]; sections?: { headers?: Slots; footers?: Slots }[]; seps?: { separator?: Content; continuation?: Content } }
function lists(model: Doc): string[][] {
  return [model.blocks, ...(model.sections ?? []).flatMap(section => [section.headers, section.footers].flatMap(slots => Object.values(slots ?? {}).flatMap(content => (content ? [content.blocks] : [])))),
    ...Object.values(model.seps ?? {}).map(note => note.blocks)];
}
export function main(): string {
  const m: Doc = { blocks: ['b'], sections: [{ headers: { even: { blocks: ['e'] }, default: { blocks: ['d'] } } }, {}, { footers: { first: { blocks: ['f'] } }, headers: {} }], seps: { continuation: { blocks: ['c'] }, separator: { blocks: ['s'] } } };
  m.sections![1]!.footers = { default: { blocks: ['late'] } }; m.sections![0]!.headers!.first = { blocks: ['added'] };
  const all = lists(m); for (const l of all) l.push('!');
  return JSON.stringify(all) + JSON.stringify(m) + all.length;
}
`, ['main']));

test('values of several types, of required properties, and of an interface another module does not export', t => compareStrings(t, `
import type { Slots, Model } from './slots';
import { seps } from './slots';
interface Mixed { a?: number; b: string; c?: boolean }
interface Same { x: number[]; y?: number[] }
const names = (s: Slots | undefined): string => Object.values(s ?? {}).map(c => c.blocks.join('+')).join() + Object.entries(s ?? {}).map(([k, v]) => k + v.blocks.length).join();
export function main(): string {
  const m: Mixed = { c: false, b: 'b' }; const n: Mixed = { b: 'q', a: 1, c: true }; const s: Same = { y: [1], x: [2, 3] };
  for (const list of Object.values(s)) list.push(9);
  const model: Model = { slots: { even: { blocks: ['e'] }, first: { blocks: [] } } };
  model.slots!.other = { blocks: ['late', 'x'] };
  return [Object.values(m).map(v => typeof v + String(v)).join(), Object.values(n).map(v => typeof v + String(v)).join(), Object.entries(n).map(([k, v]) => k + v).join(), JSON.stringify(s), names(model.slots), names(undefined), seps(model).join()].join('|');
}
`, ['main'], { 'slots.ts': `
interface Content { blocks: string[] }
export interface Slots { first?: Content; other?: Content; even?: Content }
export interface Model { slots?: Slots }
export function seps(m: Model): number[] { return Object.values(m.slots ?? {}).flatMap(c => (c ? [c.blocks.length] : [])); }
` }));

test('lists of values where the program shares arrays of them', t => compareStrings(t, `
interface Note { id: string; blocks: string[] }
interface Slots { x?: Note; y?: Note }
interface Doc { notes?: Note[]; seps?: { a?: Note; b?: Note }; slots?: Slots }
export function main(): string {
  const m: Doc = { notes: [{ id: 'n', blocks: [] }], seps: { b: { id: 's', blocks: ['q'] }, a: { id: 't', blocks: [] } }, slots: { y: { id: 'y', blocks: [] } } };
  const alias = m.notes!; alias.push({ id: 'n2', blocks: ['z'] });
  const all = Object.values(m.seps ?? {}).map(note => note.blocks); all[0]!.push('late');
  const kept: Note[] = Object.values(m.seps ?? {}); const same = kept; same.push(alias[0]!); kept[0]!.id += '!';
  m.notes = Object.values(m.slots ?? {}); m.notes!.push(kept[1]!); const pairs = Object.entries(m.slots ?? {}).map(([k, v]) => k + v.id);
  return JSON.stringify(m) + JSON.stringify(all) + JSON.stringify(kept) + JSON.stringify(alias) + pairs + (kept === same) + kept.length + Object.values(m.seps!).filter(n => n.blocks.length).length;
}
`, ['main']));

test('stories, separators and generic helpers of one document', t => compareStrings(t, `
interface Note { id: string; blocks: string[] }
interface Content { blocks: string[]; part?: string }
interface Slots { default?: Content; even?: Content }
interface Doc { id: string; blocks: string[]; sections?: { n: number; headers?: Slots }[]; seps?: { a?: Note; b?: Note; c?: Note } }
function lists(m: Doc): string[][] { return [m.blocks, ...(m.sections ?? []).flatMap(s => [s.headers].flatMap(h => Object.values(h ?? {}).flatMap(c => c ? [c.blocks] : []))), ...Object.values(m.seps ?? {}).map((note) => note.blocks)]; }
function mapDoc(m: Doc, f: (b: string) => string): Doc {
  const slots = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value as Record<string, { blocks: string[] } | undefined>).map(([key, content]) => [key, content ? { ...content, blocks: content.blocks.map(f) } : content])) as T;
  return { ...m, ...(m.sections ? { sections: m.sections.map(s => ({ ...s, ...(s.headers ? { headers: slots(s.headers) } : {}) })) } : {}),
    ...(m.seps ? { seps: Object.fromEntries(Object.entries(m.seps).map(([kind, note]) => [kind, { ...note, blocks: note.blocks.map(f) }])) } : {}) };
}
const SLOTS = ['default', 'even'] as const;
function story(m: Doc, f: (b: readonly string[]) => string[]): Doc {
  const content = (item: Content | undefined) => { if (!item) return item; const blocks = f(item.blocks); return blocks === item.blocks ? item : { ...item, blocks }; };
  const slots = (item: Slots | undefined) => { if (!item) return item; let changed = false; const next: Slots = { ...item };
    for (const slot of SLOTS) { const r = content(item[slot]); if (r === item[slot]) continue; changed = true; next[slot] = r!; } return changed ? next : item; };
  let changed = false;
  const sections = m.sections?.map(s => { const headers = slots(s.headers); if (headers === s.headers) return s; changed = true; return { ...s, ...(headers ? { headers } : {}) }; });
  if (!changed) return m; return { ...m, ...(sections ? { sections } : {}) };
}
export function main(): string {
  const m: Doc = { id: 'x', blocks: ['b'], sections: [{ n: 1, headers: { even: { blocks: ['h'] } } }], seps: { b: { id: 's', blocks: ['q'] }, a: { id: 't', blocks: [] } } };
  const r = lists(m); r[1]!.push('late');
  const same = story(m, b => b as string[]), other = story(m, b => [...b, 'add']);
  return JSON.stringify([r, m, mapDoc(m, b => b + '!'), other]) + (same === m) + (other === m) + (other.seps === m.seps);
}
`, ['main']));
