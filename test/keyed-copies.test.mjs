// Properties copied from one object to another by key (src/defined-copies.mjs), `for...in` over objects
// and the rest of an object given as the wider type (src/everyday-forms.mjs).
import { test } from 'node:test';
import { script } from './support/script.mjs';

// An optional property may be given `undefined`, as most projects have it.
const LOOSE = { exactOptionalPropertyTypes: false };

test('for...in goes over the properties an object has', t => script(t, `
interface L { color?: string; size?: number; 2?: string; tags?: string[] }
function keys(l: L | undefined): string { const out: string[] = []; for (const k in l) out.push(k); return out.join(); }
function over(result: L, level: L): void { for (const key in level) { if (key === 'size') continue; const value = (level as Record<string, unknown>)[key]; if (value !== undefined) (result as Record<string, unknown>)[key] = value; } }
function drop(l: L): string { let s = ''; for (const k in l) { s += k; delete l.tags; } return s; }
const a: L = { size: 1, color: 'x', 2: 'two', tags: ['t'] };
console.log(keys(a), '|', keys(undefined), '|', keys({}), drop({ size: 1, tags: [] }), drop({ tags: [], size: 1 }));
const r: L = { size: 9 }; over(r, a); console.log(JSON.stringify(r)); over(r, { color: undefined, 2: 'b' }); console.log(JSON.stringify(r)); for (let k in r) { k += '!'; console.log(k); }
`, LOOSE));

test('the defined properties of an object are copied one key at a time', t => script(t, `
interface L { color?: string; size?: number; 2?: string; tags?: string[]; inner?: { a: number } }
const KEYS = ['size', 'color'] as const;
function merge(base: L, own: L | undefined): L { if (!own) return base; const out: L = { ...base }; for (const [key, value] of Object.entries(own) as [keyof L, L[keyof L]][]) if (value !== undefined) (out as Record<string, unknown>)[key] = value; return out; }
function some(from: L): { size?: number; color?: string; z: number } { const o: { size?: number; color?: string; z: number } = { z: 1 }; for (const key of KEYS) { const v = from[key]; if (v !== undefined) { (o as Record<string, unknown>)[key] = v; } } return o; }
function two(o: L, patch: L): void { for (const key of KEYS) if (patch[key] !== undefined) (o as unknown as Record<string, unknown>)[key] = patch[key]; }
const a: L = { tags: ['x'], size: 1, color: undefined }; const b = merge({ color: 'c', inner: { a: 1 } }, a); b.tags!.push('y');
console.log(JSON.stringify(b), JSON.stringify(a), Object.keys(b).join()); console.log(JSON.stringify(some(b)), JSON.stringify(some({ color: 'q', size: 2 }))); two(a, { color: 'new' }); console.log(JSON.stringify(a), merge(a, undefined) === a);
`, LOOSE));

test('a function merges the defined properties of objects of a type', t => script(t, `
function mergeDefined<R extends object>(resolved: R, contribution: R): R {
  const next = { ...resolved } as Record<string, unknown>;
  for (const [key, value] of Object.entries(contribution)) if (value !== undefined) next[key] = value;
  return next as R;
}
interface P { bold?: boolean; size?: number; font?: string; tags?: string[] }
type Q = { n: number; label?: string | null };
const fold = (list: P[], merge: (a: P, b: P) => P): P => list.reduce((a, b) => merge(a, b), {} as P);
console.log(JSON.stringify(mergeDefined<P>({ font: 'x' }, { size: 5, bold: false, font: undefined })), Object.keys(mergeDefined<P>({}, { size: 5, bold: false })).join());
console.log(JSON.stringify(fold([{ size: 1 }, { bold: true, size: 2 }, { font: 'f', tags: ['t'] }], mergeDefined)));
const q: Q = { n: 1, label: 'l' }; const r = mergeDefined(q, { n: 2, label: null }); r.n++; console.log(JSON.stringify([q, r, mergeDefined(q, { n: 5 })]));
`, LOOSE));

test('a merge reads the other object first', t => script(t, `
interface P { bold?: boolean; size?: number; font?: string }
function under(own: P, base: P): P { const next: Record<string, unknown> = { ...base }; for (const key of Object.keys(own)) { const value = (own as Record<string, unknown>)[key]; if (value === undefined) continue; next[key] = value; } return next as P; }
const a = under({ size: 5, bold: false }, {}), b = under({ size: 5, bold: false }, { font: 'x', bold: true }), c = under({ bold: true, font: undefined }, { size: 1 });
console.log(JSON.stringify([a, b, c]), Object.keys(a).join(), Object.keys(b).join(), 'font' in c);
`, LOOSE));

test('the rest of an object is given as the wider type', t => script(t, `
type Script = 'ascii' | 'hAnsi' | 'eastAsia' | 'cs';
interface RF { fontTheme?: Partial<Record<Script, 'major' | 'minor'>>; east?: string; fam?: string }
function fix(result: RF, next: RF, prior: RF['fontTheme']): void {
  if (prior && (next.fontTheme || next.east)) {
    const theme = { ...prior, ...next.fontTheme };
    if (next.east && !next.fontTheme?.eastAsia) delete theme.eastAsia;
    if (Object.keys(theme).length) result.fontTheme = theme; else delete result.fontTheme;
  }
  if (next.fam !== undefined) {
    const { ascii: _a, hAnsi: _h, ...scripts } = result.fontTheme ?? {};
    if (Object.keys(scripts).length) result.fontTheme = scripts; else delete result.fontTheme;
  }
}
const r: RF = { fontTheme: { ascii: 'major' } };
fix(r, { east: 'e' }, { eastAsia: 'minor', cs: 'major' }); console.log(JSON.stringify(r));
fix(r, { fontTheme: { ascii: 'minor' }, fam: 'z' }, { cs: 'minor' }); console.log(JSON.stringify(r)); fix(r, { fam: 'z' }, undefined); console.log(JSON.stringify(r)); fix(r, { east: 'z' }, { eastAsia: 'major' }); console.log(JSON.stringify(r));
`, LOOSE));

test('styles are merged through their chain', t => script(t, `
// Canonical modern DOCX implementation; legacy CFB codecs live in ole2.
// Style inheritance (\`w:basedOn\`). A chain can be thousands of styles long and can loop, so each
// catalog's chains are resolved once, in time linear in the catalog, never walked again per
// paragraph or run. Catalogs are immutable values (an edit builds a new \`styles\` record), which is
// what makes keeping the results by catalog safe.

/** A style that may be based on another. */
export interface Inheriting {
	readonly basedOn?: string | undefined;
}

export type StyleRecord<T extends Inheriting> = Readonly<Record<string, T>>;

const parentOf = <T extends Inheriting>(styles: StyleRecord<T>, id: string): string | undefined => {
	const parent = styles[id]?.basedOn;
	return parent !== undefined && Object.hasOwn(styles, parent) ? parent : undefined;
};

/**
 * Where each style's chain first reaches a style it already passed, in catalog order: the style
 * itself when it lies on a cycle, else the cycle member its chain enters. Styles whose chain ends
 * are left out, and each entry is listed once.
 */
export function inheritanceCycleEntries<T extends Inheriting>(styles: StyleRecord<T>): string[] {
	const entry = new Map<string, string | undefined>();
	for (const id of Object.keys(styles)) {
		const path: string[] = [];
		const onPath = new Map<string, number>();
		let current: string | undefined = id;
		while (current !== undefined && !entry.has(current) && !onPath.has(current)) {
			onPath.set(current, path.length);
			path.push(current);
			current = parentOf(styles, current);
		}
		const start = current === undefined ? undefined : onPath.get(current);
		if (start === undefined) {
			const reached = current === undefined ? undefined : entry.get(current);
			for (const step of path) entry.set(step, reached);
		} else {
			// \`path[start..]\` is a cycle; the styles before it lead into it at \`current\`.
			path.forEach((step, index) => entry.set(step, index >= start ? step : current));
		}
	}
	const entries = new Set<string>();
	for (const id of Object.keys(styles)) {
		const reached = entry.get(id);
		if (reached !== undefined) entries.add(reached);
	}
	return [...entries];
}

/**
 * Resolves a property set along each style's chain, nearest style last applied (so it wins), as
 * \`merge(merge(merge(initial, root), ...), style)\`. \`own\` is a style's contribution, \`merge\` adds a
 * contribution to a copy of the result so far. A style on a cycle takes every style of its cycle,
 * from the one after it round to itself, as a walk that stops at the first repeat does.
 */
export function chainResolver<T extends Inheriting, R extends object>(
	styles: StyleRecord<T>,
	own: (style: T, id: string) => R | undefined,
	merge: (resolved: R, contribution: R) => R,
	initial: R,
): (id: string | undefined) => R | undefined {
	const resolved = new Map<string, R>();
	const add = (base: R, id: string): R => {
		const contribution = own(styles[id]!, id);
		return contribution ? merge(base, contribution) : base;
	};
	const resolveCycle = (members: string[]): void => {
		// Two laps backwards: member i ends with every member from i + c - 1 down to i applied.
		let acc = initial;
		for (let lap = 0; lap < 2; lap++)
			for (let index = members.length - 1; index >= 0; index--) {
				const id = members[index]!;
				acc = add(acc, id);
				if (lap === 1) resolved.set(id, acc);
			}
	};
	const resolve = (id: string): R => {
		const path: string[] = [];
		const onPath = new Map<string, number>();
		let current: string | undefined = id;
		while (current !== undefined && !resolved.has(current) && !onPath.has(current)) {
			onPath.set(current, path.length);
			path.push(current);
			current = parentOf(styles, current);
		}
		let end = path.length;
		const cycleStart = current === undefined ? undefined : onPath.get(current);
		if (cycleStart !== undefined) {
			resolveCycle(path.slice(cycleStart));
			end = cycleStart;
		}
		let acc = current === undefined ? initial : resolved.get(current)!;
		for (let index = end - 1; index >= 0; index--) {
			const step = path[index]!;
			acc = add(acc, step);
			resolved.set(step, acc);
		}
		return resolved.get(id)!;
	};
	return (id) => (id !== undefined && Object.hasOwn(styles, id) ? resolve(id) : undefined);
}

/** \`chainResolver\`s kept per catalog \`styles\` record and per \`kind\` of resolution. */
export function cachedResolver<T extends Inheriting, R extends object>(
	cache: WeakMap<object, (id: string | undefined) => R | undefined>,
	styles: StyleRecord<T>,
	create: () => (id: string | undefined) => R | undefined,
): (id: string | undefined) => R | undefined {
	let resolver = cache.get(styles);
	if (!resolver) {
		resolver = create();
		cache.set(styles, resolver);
	}
	return resolver;
}

const defaults = new WeakMap<object, string | undefined>();

/** The last style marked \`w:default="1"\` in the catalog wins. */
export function defaultStyleId<T extends { readonly id: string; readonly isDefault?: boolean }>(
	styles: Readonly<Record<string, T>>,
): string | undefined {
	if (!defaults.has(styles))
		defaults.set(
			styles,
			Object.values(styles)
				.reverse()
				.find((style) => style.isDefault)?.id,
		);
	return defaults.get(styles);
}

/**
 * The style a paragraph's \`w:pStyle\` applies: the named paragraph style, or the default style when
 * it names none in \`styles\` (a missing id or a character style's id), as Word applies it.
 */
export function appliedStyleId<T extends { readonly id: string; readonly isDefault?: boolean }>(
	styleId: string | undefined,
	styles: Readonly<Record<string, T>>,
): string | undefined {
	// A co-author's editor can have put something else in the attribute that this comes from.
	return typeof styleId === 'string' && styleId && Object.hasOwn(styles, styleId)
		? styleId
		: defaultStyleId(styles);
}

/** Copies the properties \`contribution\` defines over \`resolved\` (an explicit \`undefined\` is skipped). */
export function mergeDefined<R extends object>(resolved: R, contribution: R): R {
	const next = { ...resolved } as Record<string, unknown>;
	for (const [key, value] of Object.entries(contribution))
		if (value !== undefined) next[key] = value;
	return next as R;
}
interface Cell { fill?: string; bold?: boolean }
interface Def { id: string; basedOn?: string; isDefault?: boolean; cell?: Cell }
interface Catalog { styles: Record<string, Def> }
const cache = new WeakMap<object, (id: string | undefined) => Cell | undefined>();
const resolver = (catalog: Catalog) => cachedResolver(cache, catalog.styles, () => chainResolver(catalog.styles, (style) => style.cell, mergeDefined, {} as Cell));
const catalog: Catalog = { styles: { a: { id: 'a', isDefault: true, cell: { fill: 'red', bold: true } }, b: { id: 'b', basedOn: 'a', cell: { fill: 'blue' } }, c: { id: 'c', basedOn: 'd' }, d: { id: 'd', basedOn: 'c', cell: { bold: false } } } };
for (const id of ['a', 'b', 'c', 'd', 'zz', undefined]) console.log(String(id), JSON.stringify(resolver(catalog)(id)));
console.log(resolver(catalog) === resolver(catalog), defaultStyleId(catalog.styles));
`, LOOSE));

test('margins fall back side by side', t => script(t, `
// Canonical modern DOCX implementation; legacy CFB codecs live in ole2.
// Style inheritance (\`w:basedOn\`). A chain can be thousands of styles long and can loop, so each
// catalog's chains are resolved once, in time linear in the catalog, never walked again per
// paragraph or run. Catalogs are immutable values (an edit builds a new \`styles\` record), which is
// what makes keeping the results by catalog safe.

/** A style that may be based on another. */
export interface Inheriting {
	readonly basedOn?: string | undefined;
}

export type StyleRecord<T extends Inheriting> = Readonly<Record<string, T>>;

const parentOf = <T extends Inheriting>(styles: StyleRecord<T>, id: string): string | undefined => {
	const parent = styles[id]?.basedOn;
	return parent !== undefined && Object.hasOwn(styles, parent) ? parent : undefined;
};

/**
 * Where each style's chain first reaches a style it already passed, in catalog order: the style
 * itself when it lies on a cycle, else the cycle member its chain enters. Styles whose chain ends
 * are left out, and each entry is listed once.
 */
export function inheritanceCycleEntries<T extends Inheriting>(styles: StyleRecord<T>): string[] {
	const entry = new Map<string, string | undefined>();
	for (const id of Object.keys(styles)) {
		const path: string[] = [];
		const onPath = new Map<string, number>();
		let current: string | undefined = id;
		while (current !== undefined && !entry.has(current) && !onPath.has(current)) {
			onPath.set(current, path.length);
			path.push(current);
			current = parentOf(styles, current);
		}
		const start = current === undefined ? undefined : onPath.get(current);
		if (start === undefined) {
			const reached = current === undefined ? undefined : entry.get(current);
			for (const step of path) entry.set(step, reached);
		} else {
			// \`path[start..]\` is a cycle; the styles before it lead into it at \`current\`.
			path.forEach((step, index) => entry.set(step, index >= start ? step : current));
		}
	}
	const entries = new Set<string>();
	for (const id of Object.keys(styles)) {
		const reached = entry.get(id);
		if (reached !== undefined) entries.add(reached);
	}
	return [...entries];
}

/**
 * Resolves a property set along each style's chain, nearest style last applied (so it wins), as
 * \`merge(merge(merge(initial, root), ...), style)\`. \`own\` is a style's contribution, \`merge\` adds a
 * contribution to a copy of the result so far. A style on a cycle takes every style of its cycle,
 * from the one after it round to itself, as a walk that stops at the first repeat does.
 */
export function chainResolver<T extends Inheriting, R extends object>(
	styles: StyleRecord<T>,
	own: (style: T, id: string) => R | undefined,
	merge: (resolved: R, contribution: R) => R,
	initial: R,
): (id: string | undefined) => R | undefined {
	const resolved = new Map<string, R>();
	const add = (base: R, id: string): R => {
		const contribution = own(styles[id]!, id);
		return contribution ? merge(base, contribution) : base;
	};
	const resolveCycle = (members: string[]): void => {
		// Two laps backwards: member i ends with every member from i + c - 1 down to i applied.
		let acc = initial;
		for (let lap = 0; lap < 2; lap++)
			for (let index = members.length - 1; index >= 0; index--) {
				const id = members[index]!;
				acc = add(acc, id);
				if (lap === 1) resolved.set(id, acc);
			}
	};
	const resolve = (id: string): R => {
		const path: string[] = [];
		const onPath = new Map<string, number>();
		let current: string | undefined = id;
		while (current !== undefined && !resolved.has(current) && !onPath.has(current)) {
			onPath.set(current, path.length);
			path.push(current);
			current = parentOf(styles, current);
		}
		let end = path.length;
		const cycleStart = current === undefined ? undefined : onPath.get(current);
		if (cycleStart !== undefined) {
			resolveCycle(path.slice(cycleStart));
			end = cycleStart;
		}
		let acc = current === undefined ? initial : resolved.get(current)!;
		for (let index = end - 1; index >= 0; index--) {
			const step = path[index]!;
			acc = add(acc, step);
			resolved.set(step, acc);
		}
		return resolved.get(id)!;
	};
	return (id) => (id !== undefined && Object.hasOwn(styles, id) ? resolve(id) : undefined);
}

/** \`chainResolver\`s kept per catalog \`styles\` record and per \`kind\` of resolution. */
export function cachedResolver<T extends Inheriting, R extends object>(
	cache: WeakMap<object, (id: string | undefined) => R | undefined>,
	styles: StyleRecord<T>,
	create: () => (id: string | undefined) => R | undefined,
): (id: string | undefined) => R | undefined {
	let resolver = cache.get(styles);
	if (!resolver) {
		resolver = create();
		cache.set(styles, resolver);
	}
	return resolver;
}

const defaults = new WeakMap<object, string | undefined>();

/** The last style marked \`w:default="1"\` in the catalog wins. */
export function defaultStyleId<T extends { readonly id: string; readonly isDefault?: boolean }>(
	styles: Readonly<Record<string, T>>,
): string | undefined {
	if (!defaults.has(styles))
		defaults.set(
			styles,
			Object.values(styles)
				.reverse()
				.find((style) => style.isDefault)?.id,
		);
	return defaults.get(styles);
}

/**
 * The style a paragraph's \`w:pStyle\` applies: the named paragraph style, or the default style when
 * it names none in \`styles\` (a missing id or a character style's id), as Word applies it.
 */
export function appliedStyleId<T extends { readonly id: string; readonly isDefault?: boolean }>(
	styleId: string | undefined,
	styles: Readonly<Record<string, T>>,
): string | undefined {
	// A co-author's editor can have put something else in the attribute that this comes from.
	return typeof styleId === 'string' && styleId && Object.hasOwn(styles, styleId)
		? styleId
		: defaultStyleId(styles);
}

/** Copies the properties \`contribution\` defines over \`resolved\` (an explicit \`undefined\` is skipped). */
export function mergeDefined<R extends object>(resolved: R, contribution: R): R {
	const next = { ...resolved } as Record<string, unknown>;
	for (const [key, value] of Object.entries(contribution))
		if (value !== undefined) next[key] = value;
	return next as R;
}
type S = number & { readonly __s: 'twips' };
const tw = (n: number): S => n as S;
interface C { top?: S; right?: S; bottom?: S; left?: S }
interface D { id: string; basedOn?: string; isDefault?: boolean; cellMargins?: C }
interface Cat { styles: Record<string, D> }
interface T { cellMargins?: C; style?: string }
const cache = new WeakMap<object, (id: string | undefined) => C | undefined>();
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
type M = Record<(typeof SIDES)[number], S>;
const BUILT: M = { top: tw(0), right: tw(108), bottom: tw(0), left: tw(108) };
export function parse(s: string): C | undefined { const p: C = {}; for (const [side, x] of [['top', 't'], ['left', 'l']] as const) { if (s.includes(x)) p[side] = tw(s.length); } return Object.keys(p).length ? p : undefined; }
export function resolve(table: Pick<T, 'cellMargins' | 'style'>, catalog: Cat | undefined): M {
  if (!catalog) return { ...BUILT, ...table.cellMargins };
  const chain = cachedResolver(cache, catalog.styles, () => chainResolver(catalog.styles, (style) => style.cellMargins, mergeDefined, {}));
  const named = chain(table.style || undefined);
  const defaults = chain(defaultStyleId(catalog.styles));
  const layers = [table.cellMargins, named, defaults];
  const h = tw(named || defaults ? 0 : 10);
  const result: M = { top: tw(0), right: h, bottom: tw(0), left: h };
  for (const side of SIDES) { const value = layers.find((layer) => layer?.[side] !== undefined)?.[side]; if (value !== undefined) result[side] = value; }
  return result;
}
const cat: Cat = { styles: { a: { id: 'a', isDefault: true, cellMargins: { top: tw(3), left: tw(8) } }, b: { id: 'b', basedOn: 'a', cellMargins: { top: tw(5) } } } };
console.log(JSON.stringify([resolve({}, undefined), resolve({ cellMargins: parse('tl') }, undefined), resolve({ style: 'b' }, cat), resolve({ cellMargins: parse('l'), style: 'zz' }, cat), resolve({}, { styles: {} })]));
`, LOOSE));
