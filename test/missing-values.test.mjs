import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, workspace } from './support/compare.mjs';

// Values that may be missing or null, and constant arrays, where real programs give them.

const C0 = `
interface S { b?: number | null | undefined; }
interface T { b: number | null | undefined; c: string }
function mix(s: S): T { return { b: 6, c: 'x', ...s }; }
export function f(): string { return JSON.stringify([mix({}), mix({ b: null }), mix({ b: undefined }), mix({ b: 2 })]) + String(mix({}).b) + String(mix({ b: undefined }).b); }
interface S2 { a?: number | null; b?: string; l?: 'r' | 't' | null }
interface T2 { a: number | null; b: string; l: 'r' | 't' | null }
let calls = 0;
const next = (): number | null => { calls++; return calls; };
const mix2 = (s: S2): T2 => ({ a: next(), b: 'x' + next(), l: null, ...s });
const both = (s: S2, t: S2): S2 => ({ ...s, ...t });
export function g(): string {
  return JSON.stringify([mix2({}), mix2({ a: null, b: 'q' }), mix2({ a: 7, l: 't' }), both({ a: 1, l: 'r' }, { a: null }), both({ a: null }, { b: 'z' }), both({}, {})]) + calls;
}
`;

const C1 = `
interface S2 { a?: number | null; }
const mix = (s: S2): { a: number | null } => ({ a: 5, ...s });
export function f(): string {
  const n: number | null = Math.max(1, 2) > 5 ? 3 : null;
  return JSON.stringify([mix({ a: n }), mix({ a: null }), mix({}), mix({ a: 2 })]);
}
`;

const C2 = `
interface L { n: number; title: boolean; legend: 'r' | 't' | null; g?: number; w: number }
const L = (n: number, flags: Partial<L>, w: number): L => ({ n, title: false, legend: null, ...flags, w });
const all: readonly L[] = [L(1, { title: true, legend: 'r' }, 150), L(2, {}, 3), L(3, { legend: null, n: 9, g: 1 }, 3)];
export function f(): string { return all.map(l => [l.n, l.title, l.legend, l.g, l.w].map(String).join()).join(";"); }
`;

const C3 = `
export function blocked(url: string, protocol: string | undefined = (globalThis as { location?: { protocol?: string } }).location?.protocol): boolean {
  return protocol === 'https:' && url.startsWith('ws:');
}
export function f(): string { return String(blocked('ws://a')) + blocked('ws://a', 'https:') + blocked('ws://b', undefined); }
function join(a: string, sep: string | undefined = undefined, n: number | undefined = undefined): string { if (n === undefined) n = 2; return a + sep + n; }
export function g(): string { return join('x') + join('x', undefined) + join('y', '-', 1); }
`;

const C4 = `
type F = 'isol' | 'fina' | 'medi' | 'init';
function shape(text: string): (F | undefined)[] {
  const chars = [...text];
  const forms: (F | undefined)[] = chars.map(() => undefined);
  let at: number | undefined;
  for (const [i, c] of chars.entries()) if (c !== ' ') { forms[i] = i ? 'medi' : 'init'; if (at !== undefined) forms[at] = forms[at] === 'medi' ? 'fina' : 'isol'; at = i; }
  return forms;
}
export function f(): string { const s = shape('a b cd'); return s.map(String).join() + s.length + JSON.stringify(s); }
export function g(): string {
  const n: (number | undefined)[] = [1, 2].map(() => undefined);
  const o: (number | null)[] = [1, 2].map(x => null);
  n[1] = 4; o[0] = 2;
  n.push(3);
  return String(n[0]) + n.length + JSON.stringify([n, o]);
}
`;

const C5 = `
export const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const isEmf = (bytes: Uint8Array): boolean => bytes.length >= 4 && viewOf(bytes).getUint32(0, true) === 1;
function size(bytes: Uint8Array): number { const v = viewOf(bytes); return v.getInt16(1) + v.byteLength; }
export function f(): string { return String(isEmf(new Uint8Array([1, 0, 0, 0]))) + size(new Uint8Array([9, 1, 0, 7]).subarray(1)) + isEmf(new Uint8Array(2)); }
class Reader { readonly view: DataView; pos = 0; constructor(bytes: Uint8Array) { this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); } u8(): number { return this.view.getUint8(this.pos++); } }
export function g(): string {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const r = new Reader(bytes.subarray(1)), v = viewOf(bytes);
  const first = r.u8();
  bytes[2] = 9; v.setUint8(3, 8);
  return [first, r.u8(), r.u8(), v.getUint8(2), bytes.join()].join();
}
`;

const C6 = `
function name(base: string, taken?: Iterable<string>): string {
  const used = new Set<string>();
  for (const t of taken ?? []) used.add(t.toUpperCase());
  let n = base, i = 1;
  while (used.has(n.toUpperCase())) n = base + '_' + i++;
  return n;
}
export function f(): string {
  const taken: string[] = [];
  for (const n of ['a', 'b', 'A', 'a']) taken.push(name(n, taken));
  return taken.join() + name('q') + name('x', new Set(['x', 'x_1']));
}
function total(xs?: Iterable<number>): number { let n = 0; for (const x of xs ?? []) n += x; return n; }
const pass = (xs?: number[]): number => total(xs) + total(xs);
export function g(): string { return [total(), total([1, 2]), pass(), pass([3, 4]), total(new Set([5])), total(new Map([['a', 6]]).values())].join(); }
export function h(): string {
  const list: string[] = [];
  const held: { list?: string[] } = { list };
  const read = (xs?: Iterable<string>): string => [...xs ?? ['none']].join('-');
  const a = read(held.list);
  list.push('p');
  const m: Map<string, string[]> = new Map([['k', list]]);
  const s: Set<string> | undefined = list.length ? new Set(list) : undefined;
  return a + read(held.list) + read(m.get('k')) + read(m.get('z')) + read(s);
}
`;

const C7 = `
function type(part: string): string {
  const ext = part.split('.').pop()?.toLowerCase();
  const known: Record<string, string> = { png: 'image/png', none: '' };
  return (ext && known[ext]) || 'other';
}
function raw(s: string | undefined, m: Record<string, string>): string { const x = s && m[s]; return String(x) + typeof x; }
export function f(): string { return [type('a.PNG'), type('b.none'), type(''), type('zz'), raw(undefined, {}), raw('', { '': 'q' }), raw('k', { k: 'v' }), raw('z', {})].join(); }
interface O { on?: boolean; n?: number | null; s: string | null }
let reads = 0;
function at(o: O): O { reads++; return o; }
export function g(): string {
  const all: O[] = [{ s: null }, { on: true, n: 0, s: '' }, { on: false, n: null, s: 'x' }, { on: true, n: 3, s: 'y' }];
  const out: string[] = [];
  for (const o of all) {
    const a = o.n && at(o).n, b = at(o).s && o.s, c = reads > 2 && o.on, d = o.on && reads > 1, e = o.s && o.s.length > 0, x = o.on && at(o).on;
    const q = o.n && 7, r = at(o).n && o.n;
    out.push([String(a), String(b), String(c), String(d), String(e), String(x), String(q), String(r)].join());
    if (o.on && at(o).on) out.push('both');
  }
  return out.join(';') + reads;
}
`;

const C8 = `
function names(cell: string, ix?: string, named?: string): string[] {
  return [
    ...(ix !== undefined ? [\`\${cell}\${ix}\`] : []),
    ...(named !== undefined ? cell === 'X' ? [named, \`\${named}.X\`] : [\`\${named}.\${cell}\`] : []),
  ];
}
export function f(): string { return names('X', '1', 'n').join() + '|' + names('Y', undefined, 'n').join() + '|' + names('Z').length; }
export function g(): string {
  const on = names('A').length === 0;
  const n = [1, ...(on ? [2, 3] : []), ...(!on ? [] : on ? [] : [4]), ...((on ? [{ x: 1 }] : []).map(o => o.x))];
  const total = Math.max(0, ...(on ? [] : [9]), ...(on ? [n.length] : []));
  return n.join() + total;
}
`;

const C9 = `
const B: Readonly<Record<string, readonly number[]>> = { dbl: [1 / 3, 1 / 3, 1 / 3], tri: [0.5, 0.5] };
function strands(line: string | undefined): Array<[number, number]> | undefined {
  const bands = line ? B[line] : undefined;
  if (!Array.isArray(bands)) return undefined;
  const out: Array<[number, number]> = [];
  let edge = -0.5;
  bands.forEach((band, index) => { if (index % 2 === 0) out.push([edge + band / 2, band]); edge += band; });
  return out;
}
export function f(): string { return JSON.stringify([strands('dbl'), strands('tri')]) + String(strands('x')) + strands(undefined); }
export function g(): string {
  const ps: { list?: readonly number[]; words?: readonly string[]; mixed: string | readonly number[] } = { list: [1, 2], mixed: [3, 4] };
  const out: string[] = [];
  if (Array.isArray(ps.list)) {
    ps.list.forEach((n, i) => { out.push(String(n + i)); });
    for (const n of ps.list) out.push(String(n));
    out.push(String(ps.list.some(n => n > 1)), String(ps.list.length), ps.list.map(n => n * 2).join());
  }
  if (Array.isArray(ps.words)) out.push('never');
  const { mixed } = ps;
  if (Array.isArray(mixed)) out.push(mixed.map(x => x * 3).join());
  return out.join(';');
}
`;

const C10 = `
const STYLES = [{ id: 'solid', label: 'Solid' }, { id: 'air', label: 'Air', extra: 2 }, { id: 'up', label: 'Up', size: { w: 1 } }] as const;
export function f(): string {
  const pick = (name: string) => STYLES.find(item => name === \`Background \${item.label}\`);
  const b = pick('Background Air');
  return String(b?.id) + String(pick('zz')?.id) + STYLES.filter(s => 'extra' in s).map(s => s.id).join() + STYLES.some(s => s.id === 'up');
}
`;

const C11 = `
const BACK = Object.freeze([Object.freeze({ id: 'solid', label: 'Solid', color: '#D' }), Object.freeze({ id: 'band', label: 'Band', color: '#E' })] as const);
const BORDER = [{ id: 'simple', label: 'Simple' }, { id: 'banner', label: 'Banner' }] as const;
type Style = (typeof BACK)[number]['id'];
function look(name: string): { kind: 'b'; style?: Style } | { kind: 'o'; style: string } | undefined {
  const b = BACK.find(item => name === \`Background \${item.label}\`);
  if (b) return { kind: 'b', style: b.id };
  const o = BORDER.find(item => name === \`Border \${item.label}\`);
  return o ? { kind: 'o', style: o.id } : undefined;
}
export function f(): string {
  const [first] = BORDER;
  let out = first.label + BORDER[1].id + BACK[0].color + BORDER.length;
  for (const { id, label } of BORDER) out += id + label;
  return out + JSON.stringify([look('Background Band'), look('Border Banner'), look('x')]) + JSON.stringify(BORDER) + BACK.map(b => b.color).join() + BORDER.some(b => b.id === 'banner');
}
`;

const C12 = `
interface Item { readonly id: string; readonly label: string }
const BORDER = [{ id: 'simple', label: 'Simple' }, { id: 'banner', label: 'Banner' }] as const;
const PAIR = [{ a: 1 }, { b: 'x' }] as const;
function show(i: Item): string { return i.id + i.label; }
export function f(): string {
  let out = show(BORDER[1]);
  for (const b of BORDER) out += show(b);
  const all: readonly Item[] = BORDER;
  return out + all.map(show).join() + BORDER.map(b => show(b)).join() + PAIR[0].a + PAIR[1].b;
}
export function g(): string { const [x, y] = BORDER; const [p, q] = PAIR; return x.id + show(y) + p.a + q.b + JSON.stringify([x, q]); }
`;

const C13 = `
class Host {
  n = 0;
  settle?: (later?: boolean) => void;
  run?: (a: string, b?: number, c?: string) => string;
  take(answered = false): number { if (answered) this.settle?.(); return this.n; }
  call(): string { return (this.run?.('x') ?? 'none') + (this.run?.('y', 2) ?? ''); }
}
export function f(): string {
  const h = new Host();
  const a = h.take(true) + h.call();
  h.settle = later => { h.n += later === undefined ? 1 : 10; };
  h.run = (a, b, c) => a + String(b) + String(c);
  h.settle(true);
  return a + '|' + h.take(true) + h.call();
}
`;

const C14 = `
const PAGES: Record<number, string> = { 1000: 'mac', 65001: 'utf-8' };
const NAMED: Record<string, string> = { red: 'F00' };
function label(page: number): string | undefined { if (Object.hasOwn(PAGES, page)) return PAGES[page]; return undefined; }
export function f(): string { return [label(1000), label(5), label(65001.5), Object.hasOwn(NAMED, 'constructor'), Object.hasOwn(NAMED, 'red'), label(NaN), label(-1)].map(String).join(); }
`;

const PICKED_CLASS = `
class Scheduler {
  private left = 2;
  readonly log: string[] = [];
  get dirty(): boolean { return this.left > 0; }
  flush(): number { this.left--; this.log.push('f' + this.left); return this.left; }
  other(): void {}
}
type Port = Pick<Scheduler, 'flush' | 'dirty'>;
function onClose(s: Pick<Scheduler, 'flush' | 'dirty'>, seen: Port[]): () => number {
  seen.push(s);
  return () => s.dirty ? s.flush() : -1;
}
export function f(): string {
  const s = new Scheduler();
  const seen: Port[] = [];
  const go = onClose(s, seen);
  return [go(), go(), go(), s.log.join(), seen[0] === s, seen.length, seen[0]?.dirty].join();
}
`;

const PICKED = `
interface Scheduler { readonly dirty: boolean; flush(): number; log: string[]; other(n: number): void }
function create(): Scheduler {
  let left = 2;
  const log: string[] = [];
  return { get dirty() { return left > 0; }, flush() { left--; log.push('f' + left); return left; }, log, other() {} };
}
interface Plain { flush(): number; name: string; extra?: number }
function use(s: Pick<Scheduler, 'flush' | 'dirty'>): () => number { return () => s.dirty ? s.flush() : -1; }
function run(p: Pick<Plain, 'flush' | 'name'>): string { return p.name + p.flush(); }
export function f(): string { const s = create(); const go = use(s); return [go(), go(), go(), s.log.join()].join(); }
export function g(): string { let n = 1; const p: Plain = { flush: () => ++n, name: 'p' }; return run(p) + run(p) + run({ name: 'q', flush: () => 0 }); }
`;

test('a spread keeps earlier values where the object leaves them out, not where they are null', t => compareStrings(t, C0, ['f', 'g']));
test('a spread of a field that may be null', t => compareStrings(t, C1, ['f']));
test('a literal with nullable fields takes a partial object', t => compareStrings(t, C2, ['f']));
test('parameters default to undefined', t => compareStrings(t, C3, ['f', 'g']));
test('arrays made of undefined take values of their declared type', t => compareStrings(t, C4, ['f', 'g']));
test('a DataView is returned and stored', t => compareStrings(t, C5, ['f', 'g']));
test('optional iterable parameters take arrays, Sets, Maps and iterators', t => compareStrings(t, C6, ['f', 'g', 'h']));
test('&& of two values of one primitive type', t => compareStrings(t, C7, ['f', 'g']));
test('empty arrays in the arms of a spread conditional', t => compareStrings(t, C8, ['f', 'g']));
test('Array.isArray narrows read-only arrays that may be missing', t => compareStrings(t, C9, ['f', 'g']));
test('callbacks over constant arrays of different object types', t => compareStrings(t, C10, ['f']));
test('constant arrays of objects are read by index, pattern and callback', t => compareStrings(t, C11, ['f']));
test('objects of constant arrays are passed as an interface', t => compareStrings(t, C12, ['f', 'g']));
test('function values leave out optional arguments', t => compareStrings(t, C13, ['f']));
test('Object.hasOwn with a number key', t => compareStrings(t, C14, ['f']));
test('Pick of a class is an instance of it', t => compareStrings(t, PICKED_CLASS, ['f']));
test('Pick of an interface keeps its methods', t => compareStrings(t, PICKED, ['f', 'g']));

// A property that is `null` is there; one that is missing is not.
const NULL_IS_THERE = `
interface User { name: string; email: string | null; age?: number; nick?: string | null }
const users: User[] = [{ name: 'a', email: null }, { name: 'b', email: 'e', age: 2, nick: null }];
const find = (name: string) => users.find(user => user.name === name);
const show = (value: string | null | undefined): string => value === null ? 'null' : value === undefined ? 'undefined' : value;
export function f(): string {
  return users.map(user => Object.keys(user).join('/') + ['email' in user, Object.hasOwn(user, 'email'), 'nick' in user, 'age' in user].join()
    + Object.keys({ ...user, age: 1 }).join('/')).join(';');
}
export function g(): string {
  return [show(find('a')?.email), show(find('z')?.email), show(find('b')?.email), show(users[1]?.nick), show(users[5]?.nick),
    String(find('a')?.email === null), String(find('z')?.email === null), String(find('b')?.email?.length)].join();
}
`;
const NULL_IN_VARIANTS = `
type Reply = { Ok: string | null } | { Err: string };
const replies: Reply[] = [{ Ok: null }, { Err: 'bad' }, { Ok: 'x' }];
type Event = { type: 'A'; s: string | null; n?: number | null } | { type: 'B' } | { type: 'C'; s: string };
const events: Event[] = [{ type: 'A', s: null }, { type: 'A', s: 'x', n: null }, { type: 'B' }, { type: 'C', s: 'c' }, { type: 'A', s: 'y', n: 3 }];
export function f(): string { return replies.map(reply => 'Ok' in reply ? 'ok ' + reply.Ok : 'err ' + reply.Err).join(); }
export function g(): string { return JSON.stringify(events) + events.map(event => Object.keys(event).join('/') + ('s' in event) + ('n' in event)).join(); }
export function h(): string {
  return events.filter(event => event.type === 'A').map(event => (event.s === null ? 'null' : event.s) + (event.n === null ? 'N' : event.n === undefined ? 'U' : event.n)).join()
    + events.filter(event => event.type !== 'B').map(event => event.s ?? '-').join();
}
`;
const FILTERED_UNIONS = `
const STYLES = [{ id: 'solid', label: 'Solid' }, { id: 'air', label: 'Air', extra: 2 }, { id: 'up', label: 'Up', size: { w: 1 } }] as const;
type Result = { ok: true; v: number } | { ok: false; e: string };
const results: Result[] = [{ ok: true, v: 1 }, { ok: false, e: 'x' }];
export function f(): string {
  return STYLES.filter(s => 'extra' in s).map(s => s.extra + 1).join() + STYLES.filter(s => 'size' in s).map(s => s.size.w).join()
    + STYLES.filter(s => s.id !== 'up').find(s => s.label === 'Air')?.id + STYLES.filter(s => 'extra' in s).reduce((sum, s) => sum + s.extra, 0);
}
export function g(): string { return results.filter(r => r.ok).map(r => r.v).join() + results.filter(r => !r.ok).map(r => r.e).join(); }
`;
test('a property that is null is there, and an optional chain tells it from a missing object', t => compareStrings(t, NULL_IS_THERE, ['f', 'g']));
test('null in a property of some members of a union', t => compareStrings(t, NULL_IN_VARIANTS, ['f', 'g', 'h']));
test('filter narrows a union of object types to some of its members', t => compareStrings(t, FILTERED_UNIONS, ['f', 'g']));

const LISTED_NULLS = `
interface User { name: string; email: string | null; nick?: string | null; age?: number }
const users: User[] = [{ name: 'a', email: null }, { name: 'b', email: 'e', nick: null, age: 3 }, { name: 'c', email: 'x', nick: 'n' }];
interface Opts { a?: string | null; b?: string | null }
const opts: Opts[] = [{ a: null }, { a: 'x', b: 'y' }, {}];
export function f(): string { return users.map(user => Object.entries(user).map(([key, value]) => key + '=' + value).join('&')).join(';'); }
export function g(): string { return opts.map(own => Object.entries(own).map(([key, value]) => key + (value === null ? 'null' : value)).join()).join(';')
  + users.map(user => Object.values(user).filter(value => value === null).length).join(); }
`;
const ODD_KEYS = `
type Timing = { 'started-time': string; n: number; '2d'?: boolean; 'a b'?: string | null };
const first: Timing = { 'started-time': 't', n: 1 };
const second: Timing = { ...first, '2d': true, 'a b': null, n: 2 };
type Tagged = { k: 'a'; 'x-id': number } | { k: 'b'; 'y-id': string };
const tagged: Tagged[] = [{ k: 'a', 'x-id': 3 }, { k: 'b', 'y-id': 'q' }];
export function f(): string {
  const { 'started-time': at, n } = second;
  return [first, second].map(own => JSON.stringify(own) + Object.keys(own).join('/') + own['2d'] + ('a b' in own)).join() + at + n + tagged.map(own => own.k === 'a' ? own['x-id'] + 1 : own['y-id'].length).join();
}
export function g(): string { const own: Timing = { ...first }; own['started-time'] = 'later'; own.n++; return own['started-time'] + own.n + JSON.stringify(own); }
`;
const DECLARED_KEYS = `
const lists: Record<'up' | 'down', string[]> = { up: ['a'], down: [] };
type Titles = { en?: string | undefined; 'pt-BR'?: string };
const titles: Titles[] = [{ 'pt-BR': 'x' }, { en: undefined, 'pt-BR': 'y' }, {}];
const nulls: { 'a-b': number | null; 'c-d': number | null } = { 'a-b': null, 'c-d': 2 };
const headers: { 'content-type': 'json'; accept: string } = { 'content-type': 'json', accept: '*' };
export function f(): string { return JSON.stringify(lists) + JSON.stringify(titles) + JSON.stringify(nulls) + JSON.stringify(headers, null, 2); }
`;
test('Object.entries and Object.values give null and not undefined for a property that is null', t => compareStrings(t, LISTED_NULLS, ['f', 'g']));
test('objects with keys that are no identifiers', t => compareStrings(t, ODD_KEYS, ['f', 'g']));
test('JSON.stringify of dictionaries with declared keys', t => compareStrings(t, DECLARED_KEYS, ['f']));

const NAMED_ENTRIES = `
interface Totals { [key: string]: number; total: number }
type Counts = { c: number } & { [key in string]: number };
const totals: Totals = { total: 0, a: 1 };
const counts: Counts = { c: 1, extra: 2 };
export function f(): string {
  totals.b = 2; for (const key of Object.keys(totals)) if (key !== 'total') totals.total += totals[key]!;
  const { total, ...rest } = totals; counts['more'] = 4;
  return total + JSON.stringify(rest) + JSON.stringify(totals) + ('a' in totals) + counts.c + Object.keys(counts).join();
}
`;
const DICTIONARY_PATTERNS = `
interface State { items: Record<string, number>; n: number }
function without(state: State, item: { id: string }): State { const { [item.id]: gone, ...items } = state.items; return { ...state, items, n: state.n + (gone ?? 0) }; }
const words: Record<string, string> = { x: '1', y: '2' };
const both = ({ x, q }: Record<string, string>): string => x + '/' + q;
export function f(): string {
  const state: State = { items: { a: 1, b: 2, c: 3 }, n: 0 }; const next = without(state, { id: 'b' });
  const { x, w = 'none' } = words; let out = x + w + both(words);
  for (const { y } of [words, {} as Record<string, string>]) out += y ?? 'no';
  return JSON.stringify([state, next, without(next, { id: 'zz' })]) + out;
}
`;
test('an index signature with named properties of its type is a dictionary', t => compareStrings(t, NAMED_ENTRIES, ['f']));
test('patterns take dictionaries apart, with computed keys, defaults and the rest', t => compareStrings(t, DICTIONARY_PATTERNS, ['f']));

const SPREAD_COLLECTIONS = `
interface Item { id: number; tags: string[] }
interface Noted { id: number; tags: string[]; note?: string }
interface Table { rows: number[][]; n: number }
interface Wide { rows: number[][]; n: number; seen: Map<string, number>; k?: number }
interface Config { opts: Record<string, number>; n: number }
interface Full { opts: Record<string, number>; n: number; seen?: boolean }
const full = (config: Config): Full => ({ ...config, n: config.n + 1 });
export function f(): string {
  const it: Item = { id: 1, tags: ['a'] }; const two: Noted = { ...it, id: 2 }; two.note = 'n'; two.tags.push('b');
  const { id, ...rest } = it; rest.tags.push('c');
  const table: Table = { rows: [[1]], n: id }; const wide: Wide = { ...table, seen: new Map() }; wide.rows[0]!.push(2); wide.k = 1;
  const wider: Wide & { z: number } = { ...wide, z: 1 }; wider.seen.set('a', 1);
  const config: Config = { opts: { a: 1 }, n: 1 }; const made = full(config); made.opts.b = 2; made.seen = true;
  return JSON.stringify([it, two, rest, table, wide, config, made]) + wide.seen.size;
}
interface Third { id: number; tags: string[]; z?: number }
class Box { item: Noted; constructor(it: Item) { this.item = { ...it, note: 'n' }; } add(s: string): void { this.item.tags.push(s); } }
export function h(): string {
  const it: Item = { id: 1, tags: ['a'] }; const two: Noted = { ...it, id: 2 }; const three: Third = { ...two, id: 3 }; three.tags.push('b'); three.z = 1;
  const box = new Box(it); box.add('k'); const held = two.tags; held.push('v');
  const nodes = [{ id: 'a' }, { id: 'b' }]; const out: Map<string, string[]> = new Map(nodes.map(node => [node.id, []])); out.get('a')!.push('z');
  return JSON.stringify([it, two, three, box.item]) + out.get('a')!.length + out.get('b')!.length;
}
export function g(): string {
  const it: Item = { id: 1, tags: ['a'] }; const assigned: Noted = Object.assign({}, it, { note: 'n' }); assigned.tags.push('b');
  return it.tags.join() + assigned.tags.join();
}
`;
const UNION_RESTS = `
type Ev = { type: 'add'; item: string; at: number | null } | { type: 'del'; id: number } | { type: 'clear' };
const evs: Ev[] = [{ type: 'add', item: 'a', at: null }, { type: 'del', id: 3 }, { type: 'clear' }];
function log(ev: Ev): string { const { type, ...data } = ev; return type + JSON.stringify(data) + Object.keys(data).join(); }
export function f(): string {
  let keys = ''; for (const ev of evs) for (const key in ev) keys += key + ' ';
  return evs.map(log).join() + keys;
}
`;
test('objects made by spreads and rest share the collections of what they copy', t => compareStrings(t, SPREAD_COLLECTIONS, ['f', 'g', 'h']));
test('unions are taken apart with rest and for...in', t => compareStrings(t, UNION_RESTS, ['f']));

test('forms whose missing values could not be told are refused', async t => {
  const REFUSED = [
    ['a slice of a match whose groups may be missing', "export function f(s: string): string { const m = /(a)?(b)?/.exec(s)!; return m.slice(1).map(x => String(x)).join(); }", /expected a string and supported numeric arguments/u],
    ['a required argument left out through a cast', "export function f(g: (n: number) => void): void { (g as () => void)(); }", /./u],
  ];
  for (const [name, source, message] of REFUSED) {
    await t.test(name, t => {
      const { write, compile } = workspace(t);
      write('entry.ts', source);
      const result = compile();
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
    });
  }
});
