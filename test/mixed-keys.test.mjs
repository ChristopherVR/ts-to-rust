// Maps and Sets whose keys are objects or primitives, `x ?? {}` of a value that may be
// missing, record literals with a computed key of known names, and conditionals of empty values.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a Set of records or strings compares the records by identity', t => compareStrings(t, `
interface Part { partName?: string; blocks: string[] }
export function main(): string {
  const a: Part = { blocks: ['a'] }; const b: Part = { partName: 'p', blocks: ['b'] }; const c: Part = { partName: 'p', blocks: ['b'] };
  const seen = new Set<Part | string>(); const out: string[] = [];
  for (const part of [a, b, a, c, b]) {
    if (seen.has(part) || (part.partName && seen.has(part.partName))) { out.push('-'); continue; }
    seen.add(part); if (part.partName) seen.add(part.partName); out.push(part.blocks.join());
  }
  return out.join() + seen.size;
}
`, ['main']));

test('a Map keyed by objects, strings or numbers compares as Node.js does', t => compareStrings(t, `
class Part { name: string; constructor(name: string) { this.name = name; } }
export function main(): string {
  const a = new Part('a'); const b = new Part('a');
  const seen = new Map<Part | string | number, number>(); const out: string[] = [];
  for (const key of [a, 'a', b, 0, -0, NaN, NaN, '0', a, 'a']) { const n = seen.get(key) ?? 0; seen.set(key, n + 1); out.push(String(n)); }
  seen.delete(b); out.push(String(seen.has(b)), String(seen.has('a')));
  return out.join() + '|' + [...seen.keys()].map(k => typeof k === 'object' ? k.name : typeof k + String(k)).join() + seen.size;
}
`, ['main']));

test('Object.keys and Object.entries of a missing record list nothing', t => compareStrings(t, `
interface C { n: number } type Slots = { [K in 'a' | 'b']?: C };
export function main(): string { const f = (s: Slots | undefined): string => Object.keys(s ?? {}).join() + Object.entries(s ?? {}).map(([k, v]) => k + (v ? v.n : 0)).join(); return f({ b: { n: 2 } }) + f(undefined).length; }
`, ['main']));

test('lists over missing records and dictionaries are empty', t => compareStrings(t, `
interface Content { blocks: string[] } type Slots = { [K in 'first' | 'even' | 'default']?: Content };
interface Section { headers?: Slots; footers?: Slots }
interface Doc { blocks: string[]; sections?: Section[]; separators?: Record<string, Content> }
export function lists(model: Doc): string[][] {
  return [model.blocks, ...(model.sections ?? []).flatMap(section => [section.headers, section.footers].flatMap(slots => Object.values(slots ?? {}).flatMap(content => (content ? [content.blocks] : [])))),
    ...Object.values(model.separators ?? {}).map(note => note.blocks)];
}
export function main(): string { return JSON.stringify([lists({ blocks: ['a'] }), lists({ blocks: [], sections: [{ headers: { first: { blocks: ['h'] } } }, { footers: { default: { blocks: ['f'] }, even: { blocks: ['e'] } } }], separators: { s: { blocks: ['s'] } } })]); }
`, ['main']));

test('record literals with a key of several known names set that property', t => compareStrings(t, `
interface Note { id: string } interface Doc { title: string; footnotes?: Note[]; endnotes?: Note[]; size: number }
const KEYS = { footnote: 'footnotes', endnote: 'endnotes' } as const;
function add(model: Doc, extra: string): Doc {
  let result = model;
  for (const kind of ['footnote', 'endnote'] as const) { const key = KEYS[kind]; if (extra.startsWith(kind)) continue; result = { ...result, [key]: [...(result[key] ?? []), { id: kind + extra }] }; }
  return result;
}
const ids = (notes?: Note[]): string => notes ? notes.map(n => n.id).join('+') : '-';
const side = (b: Box): string => [b.name, b.left ?? '-', b.right ?? '-', b.top ?? '-'].join('/');
export function main(): string {
  const base: Doc = { title: 't', endnotes: [{ id: 'e' }], size: 1 };
  return [add(base, 'x'), add(base, 'endnote'), add({ title: 'u', size: 2 }, 'footnote'), base].map(d => [d.title, d.size, ids(d.footnotes), ids(d.endnotes)].join()).join('|') + [setSide({ name: 'a' }, 'top', n => n * 2), put({ name: 'b', right: 3 }, 'right'), put({ name: 'c', top: 1 }, 'left')].map(side).join('|') + calls + [nest('a', 'top'), nest('b', 'left')].map(o => (o.a ? side(o.a) : '-') + (o.b ? side(o.b) : '-')).join();
}
type Side = 'left' | 'right' | 'top';
interface Box { left?: number; right?: number; top?: number; name: string }
let calls = 0; const next = (): number => ++calls;
export function setSide(box: Box, side: Side, by: (n: number) => number): Box { return { [side]: by(next()), name: box.name + side }; }
export function put(box: Box, side: Side): Box { return { ...box, [side]: [1, 2].map(n => n + (box[side] ?? 0)).reduce((a, b) => a + b) }; }
interface Outer { a?: Box; b?: Box }
export function nest(which: 'a' | 'b', side: Side): Outer { return { [which]: { name: which, [side]: 5 } }; }
`, ['main']));

test('a quoted computed key is the property it names', t => compareStrings(t, `
type Side = 'left' | 'right' | 'top';
interface Box { left?: number; right?: number; top?: number; name: string }
let calls = 0; const next = (): number => ++calls;
function setSide(box: Box, side: Side, by: (n: number) => number): Box { return { ["left"]: by(next()), name: box.name + side }; }
export function main(): string { return JSON.stringify(setSide({ name: 'a' }, 'top', n => n * 2)); }
`, ['main']));

test('conditionals of null and undefined convert to wider types', t => compareStrings(t, `
let calls = 0; const count = (): number => ++calls;
function nullable(n: number): string | null | undefined { if (n > 0) return 'text'; return n === 0 ? null : undefined; }
function deep(n: number): number | null | undefined { return n > 5 ? n : n === 0 ? null : n < -5 ? undefined : count() > 1 ? null : undefined; }
function held(n: number): string[] | null | undefined { const e = n === 0 ? null : undefined; return n > 1 ? ['a'] : e; }
export function main(): string { return [nullable(1), nullable(0), nullable(-1), deep(9), deep(0), deep(-9), deep(1), deep(2)].map(x => x === null ? 'null' : x === undefined ? 'undef' : String(x)).join() + [held(0), held(1), held(2)].map(x => x === null ? 'N' : x ? 'A' : 'U').join() + calls; }
`, ['main']));

test('a record read by a conditional key and then by a key of known names', t => compareStrings(t, `
type Slot = 'first' | 'even' | 'default'; interface Content { part?: string; blocks: string[] }
interface Slots { first?: Content; even?: Content; default?: Content } interface Section { headers?: Slots; footers?: Slots; name: string }
const ORDER: readonly (readonly ['header' | 'footer', Slot])[] = [['header', 'default'], ['footer', 'even'], ['header', 'first']];
export function main(): string {
  const shared: Content = { blocks: ['h'] };
  const sections: Section[] = [{ name: 'a', headers: { default: shared }, footers: { even: { blocks: ['f', 'g'], part: 'p' } } }, { name: 'b', headers: { default: shared, first: { blocks: ['h'] } } }];
  const seen = new Set<Content | string>(); const out: string[] = [];
  for (const [kind, slot] of ORDER) sections.forEach((section, i) => {
    const content = section[kind === 'header' ? 'headers' : 'footers']?.[slot];
    if (!content || seen.has(content) || (content.part && seen.has(content.part))) return;
    seen.add(content); if (content.part) seen.add(content.part); out.push(kind + slot + i + content.blocks.join(''));
  });
  return out.join();
}
`, ['main']));

test('the object and the key of a keyed read run once, in order', t => compareStrings(t, `
interface Sizes { w: number; h: number; tags: string[] } let made = 0; const log: string[] = [];
const make = (n: number): Sizes => { made++; log.push('m' + n); return { w: n, h: n * 2, tags: ['t' + n] }; };
const boxes: { sizes: Sizes }[] = [{ sizes: make(1) }, { sizes: make(2) }];
const pick = (i: number): { sizes: Sizes } => { log.push('p' + i); return boxes[i]!; };
export function main(): string {
  const out: (string | number)[] = [];
  for (const key of ['w', 'h'] as const) { out.push(make(3)[key]); out.push(pick(1).sizes[key]); const s = pick(0).sizes; s[key] += 10; out.push(pick(0).sizes[key]); }
  const which = (): 'w' | 'h' => { log.push('k'); return made % 2 ? 'w' : 'h'; }; out.push(make(7)[which()], pick(1).sizes[which()], boxes[0]!.sizes[which()]);
  for (const key of ['tags'] as const) out.push(pick(1).sizes[key].join());
  return out.join() + '|' + log.join() + made;
}
`, ['main']));
