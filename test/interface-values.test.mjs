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
