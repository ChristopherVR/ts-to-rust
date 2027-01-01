// Objects of several types held as one (src/transpile.mjs, `unionRoots`): properties deleted from them,
// written by key and spread, and the properties of theirs that a type does not declare.
import { test } from 'node:test';
import { script } from './support/script.mjs';

// An optional property may be given `undefined`, as most projects have it.
const LOOSE = { exactOptionalPropertyTypes: false };

test('properties are deleted from an object of one of several types', t => script(t, `
interface F { color?: string; size?: number; theme?: { a?: string } }
interface R extends F { text: string; id?: number }
function clean(result: F, next: F): void { if (next.size !== undefined) delete result.color; result.size = next.size; if (result.theme) delete result.theme.a; }
const f: F = { color: 'a', theme: { a: 'x' } }; const r: R = { text: 't', color: 'b', id: 4, size: 2 }; const all: F[] = [f, r];
clean(r, f); clean(f, r); clean(r, r); r.text += '!'; console.log(JSON.stringify(all), 'color' in f, 'color' in r, all[1] === r);
`, LOOSE));

test('several objects of several types are spread, one of them maybe missing', t => script(t, `
interface F { color?: string; size?: number }
interface R extends F { text: string; id?: number }
function merged(a: F, b: F | undefined): F { const m: F = { ...a, ...b }; m.size = 1 + (m.size ?? 0); return m; }
const f: F = { color: 'a' }; const r: R = { text: 't', color: 'b', id: 4, size: 2 }; const all: F[] = [f, r]; r.text += '!'; f.size = 5; all[0]!.color = 'z';
console.log(JSON.stringify(merged(f, r)), JSON.stringify(merged(r, f)), JSON.stringify(merged(r, undefined)), JSON.stringify(all), Object.keys(merged(f, r)).join());
`, LOOSE));

test('a key names the property written in an object of one of several types', t => script(t, `
interface F { bold?: boolean; italic?: boolean; color?: string; theme?: { a?: string } }
interface R extends F { text: string }
const KEYS = ['bold', 'italic'] as const;
function toggle(result: F, from: F, other: F | undefined): void { for (let i = 0; i < KEYS.length; i++) { const key = KEYS[i]!; const direct = from[key]; if (direct !== undefined ? !direct : Boolean(other?.[key])) result[key] = true; } }
const f: F = { bold: false }; const r: R = { text: 't', italic: false, theme: { a: 'q' } }; const all: F[] = [f, r]; r.text += '!';
toggle(r, f, undefined); toggle(f, r, r); toggle(f, {}, r); for (const k of KEYS) all[1]![k] = all[0]![k];
function theme(x: F, y: F | undefined): string { const t = { ...x.theme, ...y?.theme }; return JSON.stringify(t); }
console.log(JSON.stringify(all), Object.keys(r).join(), theme(r, undefined), theme(f, r), theme(f, f)); for (const k in r) console.log(k);
`, LOOSE));

test('an undeclared property of a declared union is kept', t => script(t, `
interface F { bold?: boolean }
interface R { bold?: boolean; soft?: true | readonly number[]; text: string }
function copy(f: F): F { return { ...f }; }
const r: R = { text: 'a', soft: [1, 2] }; const q: R = { text: 'b', soft: true, bold: true };
console.log(JSON.stringify([copy(r), copy(q), copy({ bold: false })]));
`, LOOSE));

test('literals spread into another make part of the object', t => script(t, `
interface T { a: number; b?: string; c: number[] }
function make(n: number): T { return { ...{ a: n, c: [n] }, ...{ b: 'x' + n } }; }
const t: T = { ...({ a: 1, b: 'q' }), c: [2], ...{ a: 5 } }; const u = { ...{ k: 1 }, ...{ l: 'z', k: 2 } };
console.log(JSON.stringify([make(3), t, u]));
`, LOOSE));

test('spreading an object or no properties copies what there is', t => script(t, `
interface T { level: number; name: string; note?: string }
function all(given?: { level?: number }): T { return { ...{ level: 6, name: 'none' }, ...(given || {}) }; }
function more(given: { note?: string } | undefined): T { const r: T = { level: 1, name: 'n', ...(given ?? {}) }; return r; }
console.log(JSON.stringify([all(), all({ level: 2 }), all({}), more(undefined), more({ note: 'x' })]));
`, LOOSE));
