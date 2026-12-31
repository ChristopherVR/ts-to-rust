// `for...in` and own-property tests of dynamic values, functions that copy the properties that are
// not `undefined` (src/defined-copies.mjs, src/single-overloads.mjs), and what they rest on.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const HELPER = `export function definedProps<T extends object>(
	source: T,
): { [K in keyof T]?: Exclude<T[K], undefined> };
export function definedProps(source: object): object {
	const result: Record<string, unknown> = {};
	const record = source as Record<string, unknown>;
	for (const key in record) {
		if (Object.prototype.hasOwnProperty.call(record, key)) {
			const value = record[key];
			if (value !== undefined) result[key] = value;
		}
	}
	return result;
}
`;

test('for...in over dynamic values matches Node', t => compareStrings(t, `
function list(v: unknown): string { const out: string[] = []; for (const k in v as Record<string, unknown>) out.push(k); return out.join(); }
export function run(): string {
  const o: Record<string, unknown> = { b: 1, 2: 'x', a: undefined, c: [1, 2] }; const out: string[] = [];
  for (const key in o) { if (key === 'b') { delete o['a']; o['z'] = 1; } if (Object.prototype.hasOwnProperty.call(o, key)) out.push(key + String(o[key])); }
  let k = 'none'; for (k in o) if (k === 'c') break; out.push(k);
  let cur: Record<string, unknown> = { p: 1, q: 2 }; for (const n in cur) { cur = {}; out.push(n); }
  const maybe = JSON.parse('{"m":{"x":1,"y":null},"n":null,"l":[5,6],"s":"hi"}') as Record<string, unknown>;
  out.push(list(maybe['m']), list(maybe['n']), list(maybe['l']), list(maybe['s']), list(undefined), list(maybe['nope']), list(7));
  for (const i in maybe['l'] as unknown[]) out.push(typeof i + i);
  return out.join('|');
}
`, ['run']));

test('hasOwnProperty.call of dynamic values matches Node', t => compareStrings(t, `
export function run(): string {
  const own = (v: unknown, k: string): string => { try { return String(Object.prototype.hasOwnProperty.call(v as Record<string, unknown>, k)); } catch (e) { return (e as Error).name + ':' + (e as Error).message; } };
  const d = JSON.parse('{"a":null,"l":[1],"s":"hey"}') as Record<string, unknown>;
  return [own(d, 'a'), own(d, 'toString'), own(d['l'], '0'), own(d['l'], 'length'), own(d['s'], '1'), own(d['s'], '9'), own(5, 'x'), own(null, 'x'), own(undefined, 'x')].join('|');
}
`, ['run']));

test('copies of the defined properties of literals share their values and match Node', t => compareStrings(t, `
import { definedProps } from './defined-props';
interface Dash { on: number; off?: number }
interface Style { color?: string; width?: number; dash?: Dash; stops?: { at: number }[]; wrap?: 'none' | 'tight'; label?: string | null }
interface P { size?: number; name?: string | null; flag?: boolean }
interface Indents { left?: number; right?: number }
function indents(p: Indents): Indents { const { left, right } = p; return definedProps({ left, right }); }
function style(s: Style | undefined, dash: Dash): Style {
  return { color: 'base', ...definedProps({ color: s?.color, width: s?.width, wrap: s?.wrap === 'none' ? ('none' as const) : undefined, label: s?.label }), ...definedProps({ dash, stops: [{ at: 1 }] }) };
}
export function run(): string {
  const dash: Dash = { on: 1 };
  const a = style(undefined, dash), b = style({ color: 'red', width: 2, wrap: 'none', label: null }, dash);
  a.dash!.on = 5;
  const p = definedProps({ size: undefined, name: null, flag: false } as P);
  const none = definedProps({ gone: undefined as string | undefined, here: 1 });
  const log: string[] = [];
  const order = definedProps({ x: (log.push('x'), 1), y: (log.push('y'), undefined as number | undefined), z: (log.push('z'), [dash]) });
  return JSON.stringify(a) + JSON.stringify(b) + JSON.stringify(indents({ left: 0 })) + JSON.stringify(indents({ left: undefined, right: 3 })) + JSON.stringify(p) + JSON.stringify(none) + JSON.stringify(order)
    + [a.dash === dash, b.dash === a.dash, dash.on, order.z![0] === dash, log.join(), Object.keys(b).join(), 'label' in a, 'label' in b, b.label === null, 'y' in order].join('|');
}
`, ['run'], { 'defined-props.ts': HELPER }, false, { exactOptionalPropertyTypes: false }));

test('copies of the defined properties of existing objects keep what the type leaves out', t => compareStrings(t, `
import { definedProps } from './defined-props';
interface Fonts { major?: string; minor?: string | null }
interface Theme { fonts: Fonts; size?: number }
function build(source: Theme): { fonts?: Fonts; size?: number } { return { fonts: definedProps(source.fonts), ...definedProps({ size: source.size }) }; }
export function run(): string {
  const wide = { major: 'A', minor: undefined, extra: 3 }; const f: Fonts = wide;
  return JSON.stringify([build({ fonts: { major: 'x', minor: null } }), build({ fonts: { major: undefined }, size: 2 }), build({ fonts: f })]);
}
`, ['run'], { 'defined-props.ts': HELPER }, false, { exactOptionalPropertyTypes: false }));

test('a copy of the defined properties lists its keys', t => compareStrings(t, `
import { definedProps } from './defined-props';
interface P { size?: number; name?: string | null; flag?: boolean }
export function run(): string {
  const p: P = { size: undefined, name: null, flag: false }; const d = definedProps(p);
  return JSON.stringify(d) + Object.keys(d).join() + ('size' in d) + d.name + d.flag;
}
`, ['run'], { 'defined-props.ts': HELPER }, false, { exactOptionalPropertyTypes: false }));

// Each way such a function is written, and near misses that keep doing what they do.
const FORMS = [
  'const out: Record<string, unknown> = {}; for (const key of Object.keys(source)) { const v = (source as Record<string, unknown>)[key]; if (v === undefined) continue; out[key] = v; } return out as Defined<T>;',
  'const out: Record<string, unknown> = {}; for (const [key, v] of Object.entries(source)) if (v !== undefined) out[key] = v; return out as Defined<T>;',
  'return Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined)) as Defined<T>;',
  'const out: Record<string, unknown> = {}; const from = source as Record<string, unknown>; for (const key in from) { if (Object.hasOwn(from, key) && from[key] !== undefined) out[key] = from[key]; } return out as Defined<T>;',
];
for (const [index, form] of FORMS.entries()) {
  test(`form ${index + 1} of a copy of the defined properties matches Node`, t => compareStrings(t, `
type Defined<T> = { [K in keyof T]?: Exclude<T[K], undefined> };
interface Box { at: number[]; note?: string | null; size?: number }
const defined = <T extends object>(source: T): Defined<T> => { ${form} };
export function run(): string {
  const at = [1]; const none = [1].find(x => x > 1);
  const box: Box = { at: [], ...defined({ at, note: null as string | null | undefined, size: none }) };
  at.push(2);
  return JSON.stringify(box) + Object.keys(box).join() + (box.at === at);
}`, ['run']));
}

test('a function that does more than copy is not taken for one that copies', t => compareStrings(t, `
function shout<T extends object>(source: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(source)) if (v !== undefined) out[key.toUpperCase()] = v;
  return out;
}
function kept<T extends object>(source: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(source)) if (v !== null) out[key] = v;
  return out;
}
export function run(): string {
  return JSON.stringify(shout({ a: 1, b: undefined })) + Object.keys(kept({ a: null, b: undefined, c: 2 })).join();
}`, ['run']));

test('null and undefined of generic fields stay apart through conditional spreads', t => compareStrings(t, `
type N = string | null;
function a<B>(s: { name?: B | undefined }): { name?: B } { const name = s.name; return { ...(name !== undefined && { name }) }; }
function b<B>(name: B | undefined): { name?: B } { return { ...(name !== undefined ? { name } : {}) }; }
function c<B>(name: B | undefined): { name?: B } { if (name === undefined) return {}; return { name }; }
function d<B>(name: B | null): { name?: B | null } { return { ...(name === null && { name }) }; }
function e<B>(x: B | undefined): { v: B | undefined } { return { v: x }; }
export function run(): string { const n: { name?: N } = { name: null }; const u: { name?: N } = {}; const x: { name?: N } = { name: 'x' };
  return JSON.stringify([n, u, x].map(o => [a(o), b(o.name), c(o.name)])) + JSON.stringify([d<string>(null), d('q')]) + [n, u, x].map(o => [a(o).name, b(o.name).name, c(o.name).name].map(String).join()).join('|'); }
`, ['run'], {}, false, { exactOptionalPropertyTypes: false }));

test('a conditional spread leaves a nullable field out', t => compareStrings(t, `
interface P { size?: number; name?: string | null; at?: { x: number } | null }
function own(s: P, on: boolean): P { return { ...(s.size !== undefined && { size: s.size }), ...(on ? { name: s.name } : {}), ...(s.at !== undefined && { at: s.at }) }; }
export function run(): string {
  const all = [own({ size: undefined, name: null, at: null }, true), own({ size: 1 }, false), own({ name: "x", at: { x: 1 } }, true), own({ name: undefined }, true), own({}, false)];
  return JSON.stringify(all) + all.map(p => ("name" in p) + ":" + ("at" in p) + ":" + (p.name === null) + (p.name === undefined) + Object.keys(p).join("/")).join();
}
`, ['run'], {}, false, { exactOptionalPropertyTypes: false }));

test('a null written by a conditional spread is an own null', t => compareStrings(t, `
function t1<B>(s: { name?: B | undefined }): { name?: B } { return { ...(s.name !== undefined && { name: s.name }) }; }
export function run(): string { const o: { name?: string | null } = { name: null }; const r = t1(o); return [JSON.stringify(r), String(r.name), r.name === null, 'name' in r].join('|'); }
`, ['run'], {}, false, { exactOptionalPropertyTypes: false }));

test('options spread over defaults keep the defaults in place', t => compareStrings(t, `
interface S { a?: number; b?: string; c?: number; d?: string }
interface A { a?: number; b?: string }
interface C { b?: string; c?: number }
const twice = (x: A, y: C): S => ({ a: 0, b: 'b', ...x, ...y });
export function run(): string {
  const all = [twice({ a: 5 }, { c: 3 }), twice({}, { b: 'q' })];
  return all.map(s => JSON.stringify(s) + Object.keys(s).join()).join(';');
}
interface Style { color?: string; width?: number; dash?: string }
interface Few { color?: string; width?: number }
function style(s: Few): Style { return { color: 'base', ...s }; }
export function brief(): string { return JSON.stringify(style({ width: 2 })); }
`, ['run', 'brief'], {}, false, { exactOptionalPropertyTypes: false }));
